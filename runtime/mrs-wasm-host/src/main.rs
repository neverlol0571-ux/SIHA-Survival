use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::{env, path::Path};
use wasmtime::{Config, Engine, ExternType, FuncType, Module};

const MAX_MODULE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_MEMORY_PAGES: u64 = 2048; // 128 MiB at 64 KiB/page

#[derive(Serialize)]
struct ValidationReport {
    valid: bool,
    abi: &'static str,
    imports: usize,
    exports: usize,
    memory_max_bytes: u64,
    fuel_metering_enabled: bool,
    max_wasm_stack_bytes: u64,
    memory64_enabled: bool,
    multi_memory_enabled: bool,
    relaxed_simd_enabled: bool,
    message: String,
}

fn matches_signature(function: &FuncType, expected_params: &[&str], expected_results: &[&str]) -> bool {
    let params: Vec<String> = function.params().iter().map(|value| format!("{value:?}")).collect();
    let results: Vec<String> = function.results().iter().map(|value| format!("{value:?}")).collect();
    params.iter().map(String::as_str).eq(expected_params.iter().copied()) &&
        results.iter().map(String::as_str).eq(expected_results.iter().copied())
}

fn allowed_import(name: &str, function: &FuncType) -> bool {
    match name {
        "log" => matches_signature(function, &["I32", "I32", "I32"], &["I32"]),
        "world_read" => matches_signature(function, &["I32", "I32", "I32", "I32"], &["I32"]),
        "world_command" | "event_publish" => matches_signature(function, &["I32", "I32"], &["I32"]),
        "storage_get" | "storage_set" => matches_signature(function, &["I32", "I32", "I32", "I32"], &["I32"]),
        _ => false,
    }
}

fn expected_export(name: &str, function: &FuncType) -> bool {
    match name {
        "mrs_abi_version" => matches_signature(function, &[], &["I32"]),
        "mrs_alloc" => matches_signature(function, &["I32"], &["I32"]),
        "mrs_free" => matches_signature(function, &["I32", "I32"], &[]),
        "mrs_dispatch" => matches_signature(function, &["I32", "I32", "I32"], &["I64"]),
        _ => false,
    }
}

fn validate(path: &Path) -> Result<ValidationReport> {
    let metadata = std::fs::symlink_metadata(path).context("cannot read module metadata")?;
    if !metadata.file_type().is_file() || metadata.file_type().is_symlink() || metadata.len() == 0 || metadata.len() > MAX_MODULE_BYTES {
        bail!("module file is empty, not regular, or exceeds 32 MiB");
    }

    let mut config = Config::new();
    // Keep the accepted instruction set and fuel behavior stable across hosts.
    config
        .consume_fuel(true)
        .memory_init_cow(false)
        .max_wasm_stack(512 * 1024)
        .wasm_memory64(false)
        .wasm_multi_memory(false)
        .wasm_relaxed_simd(false);
    let engine = Engine::new(&config).context("cannot initialize Wasmtime engine")?;
    let module = Module::from_file(&engine, path).context("module failed WebAssembly validation/compilation")?;

    let mut import_count = 0usize;
    let mut seen_imports = std::collections::BTreeSet::new();
    for import in module.imports() {
        import_count += 1;
        if import_count > 64 {
            bail!("module exceeds the 64-import ABI limit");
        }
        if !seen_imports.insert((import.module().to_string(), import.name().to_string())) {
            bail!("duplicate imported function name");
        }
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
        if seen_exports.len() >= 64 {
            bail!("module exceeds the 64-export ABI limit");
        }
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
        fuel_metering_enabled: true,
        max_wasm_stack_bytes: 512 * 1024,
        memory64_enabled: false,
        multi_memory_enabled: false,
        relaxed_simd_enabled: false,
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
                fuel_metering_enabled: true,
                max_wasm_stack_bytes: 512 * 1024,
                memory64_enabled: false,
                multi_memory_enabled: false,
                relaxed_simd_enabled: false,
                message: format!("{error:#}"),
            };
            println!("{}", serde_json::to_string(&report).expect("report serializes"));
            std::process::exit(1);
        }
    }
}
