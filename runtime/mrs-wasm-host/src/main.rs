use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::{env, path::Path};
use wasmtime::{Config, Engine, ExternType, FuncType, Module, ValType};

const MAX_MODULE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_MEMORY_PAGES: u64 = 2048; // 128 MiB at 64 KiB/page
const MAX_TABLE_ELEMENTS: u64 = 100_000;

#[derive(Serialize)]
struct ValidationReport {
    valid: bool,
    abi: &'static str,
    imports: usize,
    exports: usize,
    memory_max_bytes: u64,
    message: String,
}

fn signature(function: &FuncType) -> (Vec<String>, Vec<String>) {
    (
        function.params().iter().map(|value| format!("{value:?}")).collect(),
        function.results().iter().map(|value| format!("{value:?}")).collect(),
    )
}

fn allowed_import(name: &str, function: &FuncType) -> bool {
    let (params, results) = signature(function);
    let i32s = |count: usize| vec!["I32".to_string(); count];
    match name {
        "log" => params == i32s(3) && results == ["I32"],
        "world_read" => params == i32s(2) && results == ["I64"],
        "world_command" | "event_publish" => params == i32s(2) && results == ["I32"],
        "storage_get" | "storage_set" => params == i32s(4) && results == ["I32"],
        _ => false,
    }
}

fn expected_export(name: &str, function: &FuncType) -> bool {
    let (params, results) = signature(function);
    match name {
        "mrs_abi_version" => params.is_empty() && results == ["I32"],
        "mrs_alloc" => params == ["I32"] && results == ["I32"],
        "mrs_free" => params == ["I32", "I32"] && results.is_empty(),
        "mrs_dispatch" => params == ["I32", "I32", "I32"] && results == ["I64"],
        _ => false,
    }
}

fn validate(path: &Path) -> Result<ValidationReport> {
    let metadata = std::fs::metadata(path).context("cannot read module metadata")?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_MODULE_BYTES {
        bail!("module file is empty, not regular, or exceeds 32 MiB");
    }

    let mut config = Config::new();
    config.consume_fuel(true);
    let engine = Engine::new(&config).context("cannot initialize Wasmtime engine")?;
    let module = Module::from_file(&engine, path).context("module failed WebAssembly validation/compilation")?;

    let mut import_count = 0usize;
    for import in module.imports() {
        import_count += 1;
        if import.module() != "mrs_host_v1" {
            bail!("forbidden import module: {}", import.module());
        }
        let ExternType::Func(function) = import.ty() else {
            bail!("only function imports are permitted");
        };
        if !allowed_import(import.name(), &function) {
            bail!("unknown import or signature: {}", import.name());
        }
    }

    let mut has_memory = false;
    let mut memory_max_bytes = 0u64;
    let mut seen_exports = std::collections::BTreeSet::new();
    let mut function_exports = std::collections::BTreeSet::new();

    for export in module.exports() {
        if !seen_exports.insert(export.name().to_string()) {
            bail!("duplicate export name");
        }
        match export.ty() {
            ExternType::Memory(memory) if export.name() == "memory" => {
                if has_memory {
                    bail!("multiple exported memories are not permitted");
                }
                has_memory = true;
                let maximum = memory.maximum().context("memory must declare a fixed maximum")?;
                if maximum > MAX_MEMORY_PAGES || memory.minimum() > maximum {
                    bail!("linear memory exceeds 128 MiB or has invalid bounds");
                }
                memory_max_bytes = maximum * 65_536;
            }
            ExternType::Func(function) => {
                if !expected_export(export.name(), &function) {
                    bail!("unknown function export or invalid signature: {}", export.name());
                }
                function_exports.insert(export.name().to_string());
            }
            ExternType::Table(table) => {
                let maximum = table.maximum().context("tables must declare a maximum")?;
                if maximum > MAX_TABLE_ELEMENTS || table.minimum() > maximum {
                    bail!("table exceeds configured element limit");
                }
            }
            _ => bail!("unsupported exported WebAssembly object: {}", export.name()),
        }
    }

    if !has_memory {
        bail!("required exported memory is missing");
    }
    for required in ["mrs_abi_version", "mrs_alloc", "mrs_free", "mrs_dispatch"] {
        if !function_exports.contains(required) {
            bail!("required ABI export is missing: {required}");
        }
    }

    Ok(ValidationReport {
        valid: true,
        abi: "mrs-wasm32-v1",
        imports: import_count,
        exports: seen_exports.len(),
        memory_max_bytes,
        message: "module structure and ABI signatures accepted; module was not executed".to_string(),
    })
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() != 3 || args[1] != "validate" {
        eprintln!("usage: mrs-wasm-host validate <module.wasm>");
        std::process::exit(2);
    }

    match validate(Path::new(&args[2])) {
        Ok(report) => {
            println!("{}", serde_json::to_string(&report).expect("report serializes"));
        }
        Err(error) => {
            let report = ValidationReport {
                valid: false,
                abi: "mrs-wasm32-v1",
                imports: 0,
                exports: 0,
                memory_max_bytes: 0,
                message: format!("{error:#}"),
            };
            println!("{}", serde_json::to_string(&report).expect("report serializes"));
            std::process::exit(1);
        }
    }
}
