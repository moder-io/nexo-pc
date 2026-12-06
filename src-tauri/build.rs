fn main() {
    println!("cargo:rerun-if-changed=native/samba.c");
    let samba = pkg_config::Config::new()
        .cargo_metadata(false)
        .probe("smbclient")
        .expect("Se necesita libsmbclient-devel");
    cc::Build::new()
        .file("native/samba.c")
        .includes(samba.include_paths)
        .compile("nexo_samba");
    pkg_config::probe_library("smbclient").expect("Se necesita libsmbclient-devel");
    tauri_build::build();
}
