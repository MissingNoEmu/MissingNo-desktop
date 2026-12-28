use std::fs;
use std::path::{Path, PathBuf};

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).expect("cannot create copied core directory");
    for entry in fs::read_dir(from).expect("cannot read core directory") {
        let entry = entry.unwrap();
        let path = entry.path();
        let dest = to.join(entry.file_name());
        if path.is_dir() {
            copy_dir(&path, &dest);
        } else {
            fs::copy(&path, &dest).expect("cannot copy core file");
        }
    }
}

fn main() {
    let core = Path::new("lib/MissingNo-core");
    assert!(
        core.join("src/MissingNo.c").exists(),
        "lib/MissingNo-core is empty, run: git submodule update --init --recursive"
    );

    // Compile a patched copy of the core so `mn_size` is `size_t` (matching
    // Rust's `usize` in src/shim.rs) without modifying the submodule.
    let out_dir = PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR is not set"));
    let copy = out_dir.join("MissingNo-core");
    if copy.exists() {
        fs::remove_dir_all(&copy).expect("cannot clean copied core");
    }
    copy_dir(&core.join("include"), &copy.join("include"));
    copy_dir(&core.join("src"), &copy.join("src"));

    let header = copy.join("include/MissingNo/MissingNo.h");
    let original = fs::read_to_string(&header).expect("cannot read copied MissingNo.h");
    let typedef = "typedef unsigned long long mn_size;";
    assert_eq!(
        original.matches(typedef).count(),
        1,
        "MissingNo.h does not define mn_size as expected"
    );
    let patched = original.replace(typedef, "#include <stddef.h>\ntypedef size_t mn_size;");
    fs::write(&header, patched).expect("cannot write patched MissingNo.h");

    let mut sources: Vec<_> = fs::read_dir(copy.join("src"))
        .expect("cannot read copied core sources")
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "c"))
        .collect();
    sources.sort();

    cc::Build::new()
        .files(sources)
        .include(copy.join("include"))
        .include(copy.join("src"))
        .include(copy.join("src/internal"))
        // A debug build of the core is too slow to be playable.
        .opt_level(3)
        .flag_if_supported("-std=gnu99")
        .warnings(false)
        .compile("missingno");

    println!("cargo:rerun-if-changed=lib/MissingNo-core/src");
    println!("cargo:rerun-if-changed=lib/MissingNo-core/include");

    tauri_build::build();
}
