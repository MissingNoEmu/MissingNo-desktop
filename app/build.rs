use std::path::Path;

fn main() {
    let core = Path::new("../lib/MissingNo-core");
    assert!(
        core.join("src/MissingNo.c").exists(),
        "lib/MissingNo-core is empty, run: git submodule update --init --recursive"
    );

    let mut sources: Vec<_> = std::fs::read_dir(core.join("src"))
        .expect("cannot read lib/MissingNo-core/src")
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "c"))
        .collect();
    sources.sort();

    cc::Build::new()
        .files(sources)
        .file("src/shim.c")
        .include(core.join("include"))
        .include(core.join("src"))
        .include(core.join("src/internal"))
        // A debug build of the core is too slow to be playable.
        .opt_level(3)
        .flag_if_supported("-std=gnu99")
        .warnings(false)
        .compile("missingno");

    println!("cargo:rerun-if-changed=src/shim.c");
    println!("cargo:rerun-if-changed=../lib/MissingNo-core/src");
    println!("cargo:rerun-if-changed=../lib/MissingNo-core/include");

    tauri_build::build();
}
