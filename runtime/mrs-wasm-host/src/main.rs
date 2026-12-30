use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, env, fs::File, io::{self, Read, Write}, path::{Path, PathBuf}};
use wasmtime::{Config, Engine, ExternType, FuncType, Instance, Linker, Module, Store};

const MAX_MODULE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_MEMORY_PAGES: u64 = 2048;
const MAX_FRAME_BYTES: usize = 2 * 1024 * 1024;

#[derive(Serialize)]
struct ValidationReport {
    valid: bool, abi: &'static str, imports: usize, exports: usize,
    memory_max_bytes: u64, fuel_metering_enabled: bool, max_wasm_stack_bytes: u64,
    memory64_enabled: bool, multi_memory_enabled: bool, relaxed_simd_enabled: bool,
    message: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkerRequest {
    protocol: String,
    #[serde(rename="requestId")] request_id: String,
    operation: String,
    #[serde(rename="serverId")] server_id: String,
    #[serde(rename="modId")] mod_id: String,
    #[serde(rename="expectedModuleSha256")] expected_module_sha256: String,
    payload: serde_json::Value,
}
#[derive(Serialize)]
struct WorkerResponse {
    protocol: &'static str,
    #[serde(rename="requestId")] request_id: String,
    ok: bool,
    #[serde(skip_serializing_if="Option::is_none")] result: Option<serde_json::Value>,
    #[serde(skip_serializing_if="Option::is_none")] error: Option<WorkerError>,
}
#[derive(Serialize)]
struct WorkerError { code: &'static str, message: String }
struct WorkerState { module: Option<Module>, engine: Option<Engine>, hash: Option<String>, server: Option<String>, mod_id: Option<String> }

fn signature(f: &FuncType, params: &[&str], results: &[&str]) -> bool {
    let p: Vec<String> = f.params().iter().map(|v| format!("{v:?}")).collect();
    let r: Vec<String> = f.results().iter().map(|v| format!("{v:?}")).collect();
    p.iter().map(String::as_str).eq(params.iter().copied()) && r.iter().map(String::as_str).eq(results.iter().copied())
}
fn allowed_import(name: &str, f: &FuncType) -> bool {
    match name {
        "log" => signature(f, &["I32","I32","I32"], &["I32"]),
        "world_read" | "storage_get" | "storage_set" => signature(f, &["I32","I32","I32","I32"], &["I32"]),
        "world_command" | "event_publish" => signature(f, &["I32","I32"], &["I32"]),
        _ => false,
    }
}
fn allowed_export(name: &str, f: &FuncType) -> bool {
    match name {
        "mrs_abi_version" => signature(f, &[], &["I32"]),
        "mrs_alloc" => signature(f, &["I32"], &["I32"]),
        "mrs_free" => signature(f, &["I32","I32"], &[]),
        "mrs_dispatch" => signature(f, &["I32","I32","I32"], &["I64"]),
        _ => false,
    }
}
fn make_engine() -> Result<Engine> {
    let mut c = Config::new();
    c.consume_fuel(true).memory_init_cow(false).max_wasm_stack(512*1024)
        .wasm_memory64(false).wasm_multi_memory(false).wasm_relaxed_simd(false);
    Engine::new(&c).context("cannot initialize Wasmtime")
}
fn validate(path: &Path) -> Result<(ValidationReport, Module, Engine)> {
    let meta = std::fs::symlink_metadata(path)?;
    if !meta.file_type().is_file() || meta.file_type().is_symlink() || meta.len()==0 || meta.len()>MAX_MODULE_BYTES {
        bail!("module must be a regular non-empty file no larger than 32 MiB");
    }
    let engine = make_engine()?;
    let module = Module::from_file(&engine,path).context("invalid WebAssembly module")?;
    let mut imports=0usize; let mut import_names=BTreeSet::new();
    for i in module.imports() {
        imports+=1;
        if imports>64 || i.module()!="mrs_host_v1" || !import_names.insert((i.module().to_owned(),i.name().to_owned())) {
            bail!("forbidden or excessive import");
        }
        let ExternType::Func(f)=i.ty() else { bail!("only function imports are allowed"); };
        if !allowed_import(i.name(),&f) { bail!("unknown import/signature: {}",i.name()); }
    }
    let mut exports=BTreeSet::new(); let mut functions=BTreeSet::new(); let mut memory_max_bytes=0u64;
    for e in module.exports() {
        if exports.len()>=64 || !exports.insert(e.name().to_owned()) { bail!("duplicate/excessive export"); }
        match e.ty() {
            ExternType::Memory(m) if e.name()=="memory" => {
                let max=m.maximum().context("memory maximum is required")?;
                if max>MAX_MEMORY_PAGES || m.minimum()>max { bail!("memory exceeds 128 MiB"); }
                memory_max_bytes=max*65536;
            }
            ExternType::Func(f) => {
                if !allowed_export(e.name(),&f) { bail!("unknown export/signature: {}",e.name()); }
                functions.insert(e.name().to_owned());
            }
            _ => bail!("unsupported export: {}",e.name()),
        }
    }
    for required in ["memory","mrs_abi_version","mrs_alloc","mrs_free","mrs_dispatch"] {
        if !exports.contains(required) { bail!("missing required export: {required}"); }
    }
    Ok((ValidationReport { valid:true,abi:"mrs-wasm32-v1",imports,exports:exports.len(),memory_max_bytes,
        fuel_metering_enabled:true,max_wasm_stack_bytes:512*1024,memory64_enabled:false,
        multi_memory_enabled:false,relaxed_simd_enabled:false,
        message:"module structure accepted; guest code has not been executed".into() },module,engine))
}
fn resolve_module(root:&Path, raw:&str)->Result<PathBuf>{
    let root=root.canonicalize().context("module root unavailable")?;
    let requested=Path::new(raw);
    if !requested.is_absolute(){bail!("module path must be absolute");}
    let meta=std::fs::symlink_metadata(requested)?;
    if meta.file_type().is_symlink() || !meta.file_type().is_file(){bail!("module must be a regular non-symlink file");}
    let resolved=requested.canonicalize()?;
    if !resolved.starts_with(&root){bail!("module path escapes private module root");}
    Ok(resolved)
}
fn hash_file(path:&Path)->Result<String>{
    let mut file=File::open(path)?; let mut h=Sha256::new(); let mut buf=[0u8;65536]; let mut total=0u64;
    loop{let n=file.read(&mut buf)?;if n==0{break;}total+=n as u64;if total>MAX_MODULE_BYTES{bail!("module exceeds 32 MiB");}h.update(&buf[..n]);}
    Ok(format!("{:x}",h.finalize()))
}
fn reply(id:String,result:Result<serde_json::Value>)->WorkerResponse{
    match result{
        Ok(v)=>WorkerResponse{protocol:"mrs-worker-ipc-v1",request_id:id,ok:true,result:Some(v),error:None},
        Err(e)=>WorkerResponse{protocol:"mrs-worker-ipc-v1",request_id:id,ok:false,result:None,error:Some(WorkerError{code:"MRS_WORKER_OPERATION_FAILED",message:format!("{e:#}").chars().take(512).collect()})}
    }
}
fn create_guest(engine: &Engine, module: &Module) -> Result<(Store<()>, Instance)> {
    let mut linker = Linker::new(engine);
    linker.func_wrap("mrs_host_v1", "log", |_level: i32, _ptr: i32, _len: i32| -> i32 { 0 })?;
    linker.func_wrap("mrs_host_v1", "world_read", |_qp: i32, _ql: i32, _op: i32, _cap: i32| -> i32 { -6 })?;
    linker.func_wrap("mrs_host_v1", "world_command", |_ptr: i32, _len: i32| -> i32 { -6 })?;
    linker.func_wrap("mrs_host_v1", "event_publish", |_ptr: i32, _len: i32| -> i32 { -6 })?;
    linker.func_wrap("mrs_host_v1", "storage_get", |_kp: i32, _kl: i32, _op: i32, _cap: i32| -> i32 { -6 })?;
    linker.func_wrap("mrs_host_v1", "storage_set", |_kp: i32, _kl: i32, _vp: i32, _vl: i32| -> i32 { -6 })?;
    let mut store = Store::new(engine, ());
    store.set_fuel(2_000_000)?;
    let instance = linker.instantiate(&mut store, module).context("cannot instantiate MRS guest")?;
    let version = instance.get_typed_func::<(), i32>(&mut store, "mrs_abi_version")?;
    if version.call(&mut store)? != 1 { bail!("guest reports an unsupported MRS ABI version"); }
    Ok((store, instance))
}
fn execute_guest(store: &mut Store<()>, instance: &Instance, operation: i32, input: &[u8]) -> Result<serde_json::Value> {
    if input.len() > MAX_FRAME_BYTES { bail!("guest input exceeds 2 MiB"); }
    store.set_fuel(2_000_000)?;
    let memory = instance.get_memory(&mut *store, "memory").context("guest memory export missing")?;
    let alloc = instance.get_typed_func::<i32, i32>(&mut *store, "mrs_alloc")?;
    let free = instance.get_typed_func::<(i32, i32), ()>(&mut *store, "mrs_free")?;
    let dispatch = instance.get_typed_func::<(i32, i32, i32), i64>(&mut *store, "mrs_dispatch")?;
    let input_len = i32::try_from(input.len()).context("input length overflow")?;
    let input_ptr = alloc.call(&mut *store, input_len)?;
    if input_ptr < 0 { bail!("guest rejected input allocation"); }
    let input_start = input_ptr as usize;
    let input_end = input_start.checked_add(input.len()).context("input pointer overflow")?;
    if input_end > memory.data_size(&*store) { bail!("guest input allocation is outside linear memory"); }
    memory.write(&mut *store, input_start, input).context("cannot write guest input")?;
    let packed_result = dispatch.call(&mut *store, (operation, input_ptr, input_len));
    let input_free_result = free.call(&mut *store, (input_ptr, input_len));
    let packed = packed_result?;
    input_free_result?;
    let packed = packed as u64;
    let output_ptr = (packed >> 32) as u32 as usize;
    let output_len = packed as u32 as usize;
    if output_len == 0 { return Ok(serde_json::Value::Null); }
    if output_len > MAX_FRAME_BYTES { bail!("guest output exceeds 2 MiB"); }
    let output_end = output_ptr.checked_add(output_len).context("output pointer overflow")?;
    if output_end > memory.data_size(&*store) { bail!("guest output is outside linear memory"); }
    let mut bytes = vec![0u8; output_len];
    memory.read(&*store, output_ptr, &mut bytes).context("cannot read guest output")?;
    free.call(&mut *store, (output_ptr as i32, output_len as i32)).context("cannot free guest output")?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).context("guest output is not valid UTF-8 JSON")?;
    if !value.is_object() && !value.is_null() { bail!("guest output must be a JSON object or null"); }
    Ok(value)
}
fn handle(req:WorkerRequest,root:&Path,state:&mut WorkerState)->(WorkerResponse,bool){
    let id=req.request_id.clone();
    let result=(||->Result<serde_json::Value>{
        if req.protocol!="mrs-worker-ipc-v1" || req.server_id.len()>64 || req.mod_id.len()>96 ||
            req.expected_module_sha256.len()!=64 || !req.expected_module_sha256.chars().all(|c|c.is_ascii_hexdigit()) {bail!("invalid worker request identity/protocol");}
        match req.operation.as_str(){
            "validate"|"prepare"=>{
                let raw=req.payload.get("module_path").and_then(|v|v.as_str()).context("payload.module_path required")?;
                let path=resolve_module(root,raw)?;
                let hash=hash_file(&path)?;
                if !hash.eq_ignore_ascii_case(&req.expected_module_sha256){bail!("module SHA-256 mismatch");}
                let (report,module,engine)=validate(&path)?;
                let preparing=req.operation=="prepare";
                if preparing{state.module=Some(module);state.engine=Some(engine);state.hash=Some(hash.clone());state.server=Some(req.server_id);state.mod_id=Some(req.mod_id);}
                Ok(serde_json::json!({"valid":report.valid,"abi":report.abi,"imports":report.imports,
                    "exports":report.exports,"memory_max_bytes":report.memory_max_bytes,"module_sha256":hash,
                    "prepared":preparing,"execution_available":true,"message":report.message}))
            }
            "dispatch"=>{
                if state.module.is_none() || state.hash.as_deref()!=Some(req.expected_module_sha256.as_str()) ||
                    state.server.as_deref()!=Some(req.server_id.as_str()) || state.mod_id.as_deref()!=Some(req.mod_id.as_str()) {
                    bail!("matching prepared module not found");
                }
                let operation_id = req.payload.get("operation_id").and_then(|v| v.as_i64())
                    .and_then(|v| i32::try_from(v).ok()).context("payload.operation_id must be an i32")?;
                if !(1..=3).contains(&operation_id) { bail!("operation is not available in a live worker"); }
                let input = req.payload.get("input").cloned().unwrap_or_else(|| serde_json::json!({}));
                let bytes = serde_json::to_vec(&input)?;
                let engine = state.engine.as_ref().context("prepared Wasmtime engine missing")?;
                let module = state.module.as_ref().context("prepared Wasmtime module missing")?;
                execute_guest(engine, module, operation_id, &bytes)
            }
            "shutdown"=>Ok(serde_json::json!({"stopped":true})),
            _=>bail!("unknown worker operation")
        }
    })();
    let fatal_guest_fault = req.operation=="dispatch" && result.is_err();
    let stop=req.operation=="shutdown" || fatal_guest_fault;
    (reply(id,result),stop)
}
fn write_frame(out:&mut impl Write,r:&WorkerResponse)->Result<()>{
    let body=serde_json::to_vec(r)?;
    if body.is_empty()||body.len()>MAX_FRAME_BYTES{bail!("response frame too large");}
    out.write_all(&(body.len() as u32).to_be_bytes())?;out.write_all(&body)?;out.flush()?;Ok(())
}
fn worker(root:&Path)->Result<()>{
    let stdin=io::stdin();let mut input=stdin.lock();let stdout=io::stdout();let mut output=stdout.lock();
    let mut state=WorkerState{module:None,engine:None,hash:None,server:None,mod_id:None};
    loop{
        let mut header=[0u8;4];
        match input.read_exact(&mut header){Ok(())=>{},Err(e) if e.kind()==io::ErrorKind::UnexpectedEof=>return Ok(()),Err(e)=>return Err(e.into())}
        let len=u32::from_be_bytes(header) as usize;if len==0||len>MAX_FRAME_BYTES{bail!("invalid request frame length");}
        let mut body=vec![0u8;len];input.read_exact(&mut body).context("truncated request frame")?;
        let req:WorkerRequest=serde_json::from_slice(&body).context("invalid worker JSON")?;
        let (res,stop)=handle(req,root,&mut state);write_frame(&mut output,&res)?;if stop{return Ok(());}
    }
}
fn main(){
    let args:Vec<String>=env::args().collect();
    let result=match args.get(1).map(String::as_str){
        Some("validate") if args.len()==3=>validate(Path::new(&args[2])).map(|(r,_,_)|serde_json::to_string(&r).expect("serialize report")),
        Some("worker") if args.len()==3=>worker(Path::new(&args[2])).map(|_|String::new()),
        _=>bail!("usage: mrs-wasm-host validate <module.wasm> | worker <private-module-root>")
    };
    match result{Ok(out) if !out.is_empty()=>println!("{out}"),Ok(_)=>{},Err(e)=>{eprintln!("{e:#}");std::process::exit(1);}}
}
