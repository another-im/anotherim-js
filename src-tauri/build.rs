//! Find `another-tacky` and link its archive.
//!
//! The rule is the one both other clients already follow (PROJECT.md §10.20):
//! look for `../another-tacky` beside this checkout, overridable with
//! `$TACKY_ROOT`. Nothing is vendored.

use std::path::{Path, PathBuf};

fn main() {
    // Only when the app itself is being built; the library and its tests need
    // no webview, no config and no generated context.
    #[cfg(feature = "desktop")]
    tauri_build::build();

    println!("cargo:rerun-if-env-changed=TACKY_ROOT");

    let root = tacky_root().unwrap_or_else(|| {
        panic!(
            "another-tacky not found (need embed/tacky.h and dist/libtacky.a).\n\
             Clone and build it beside this repo:\n    \
             git clone --recursive https://dev.narayana.im/another-im/another-tacky.git\n    \
             make -C another-tacky lib\n\
             A checkout elsewhere is named with $TACKY_ROOT."
        )
    });

    let archive = root.join("dist");
    println!("cargo:rerun-if-changed={}", archive.join("libtacky.a").display());
    println!("cargo:rustc-link-search=native={}", archive.display());
    println!("cargo:rustc-link-lib=static=tacky");

    // What the archive itself reaches for, the same set anotherim-qt's
    // CMakeLists links: dl and z for Tcl's loader and zlib, m for the maths
    // Tcl and OpenSSL use, rt and pthread for the notifier and the backend
    // thread. libdatachannel is C++, so the archive also needs a C++ runtime
    // -- the Qt client gets that from its own link driver and a Rust binary
    // does not, which is why stdc++ is named here.
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "macos" {
        // No libdl or librt there (both are in libSystem), and the C++ runtime
        // is libc++. The frameworks are what another-im-qt names for the same
        // archive (its CMakeLists.txt APPLE block) and the TLS stacks need:
        // CoreFoundation for Tcl's CFRunLoop notifier, Security for the
        // system trust store, SystemConfiguration for the proxy settings
        // libcurl asks macOS about. miniaudio loads CoreAudio at run time
        // (rtc-ma), so the audio frameworks are not linked.
        //
        // Nothing like Linux's --exclude-libs below is needed: macOS resolves
        // symbols by two-level namespace, so WebKit's own libraries never bind
        // to the archive's expat or TLS copies.
        for lib in ["z", "m", "pthread", "c++"] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
        for fw in ["CoreFoundation", "Security", "SystemConfiguration"] {
            println!("cargo:rustc-link-lib=framework={fw}");
        }
    } else {
        for lib in ["dl", "z", "m", "rt", "pthread", "stdc++"] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
    }

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        // Keep the archive's C symbols out of the dynamic symbol table.
        //
        // Without this the process segfaults during GTK startup, before
        // `main`'s own setup runs, and the cause is not obvious: tdom bundles
        // expat, so the archive defines `XML_Parse`, `XML_ParserCreate_MM` and
        // sixty-odd more. A static archive's symbols are exported from the
        // executable, and the dynamic linker resolves a shared library's
        // undefined symbols against the executable *first* -- so
        // `libfontconfig.so.1`, loaded by GTK to enumerate fonts, calls the
        // archive's expat instead of `libexpat.so.1` and dies on the first
        // parser it creates.
        //
        // The same applies to the static OpenSSL the archive carries, which
        // libsoup and webkit would otherwise interpose on.
        //
        // Nothing is done about position independence here, deliberately. An
        // archive built without -fPIC cannot go into a PIE binary at all, and
        // Rust links PIE by default -- but the answer is to build the archive
        // with -fPIC (which `make lib` does), not to make every host that links
        // it non-PIE. If a link fails with "can not be used when making a PIE
        // object", rebuild another-tacky rather than reaching for -no-pie.
        //
        // `--exclude-libs` makes every symbol taken from the named archives
        // local. Nothing outside this binary is meant to call into libtacky --
        // the webview reaches it through `tacky_send`, not by linking -- so
        // there is nothing to lose.
        println!("cargo:rustc-link-arg=-Wl,--exclude-libs,ALL");
    }
}

fn tacky_root() -> Option<PathBuf> {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").ok()?);
    let candidates = [
        std::env::var("TACKY_ROOT").ok().map(PathBuf::from),
        // src-tauri/ -> another-im-js/ -> the workspace holding the siblings.
        Some(manifest.join("..").join("..").join("another-tacky")),
    ];
    candidates.into_iter().flatten().find(|p| complete(p))
}

fn complete(root: &Path) -> bool {
    root.join("embed").join("tacky.h").is_file() && root.join("dist").join("libtacky.a").is_file()
}
