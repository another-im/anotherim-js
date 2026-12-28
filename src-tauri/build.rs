//! Find the backend and link its archive.
//!
//! `$TACKY_ROOT` when set (the Makefile sets it: `build/backend/root` for the
//! nested backend, whose `make backend` builds there), else `../libtacky`
//! beside this checkout (the two cloned side by side), else `../another-tacky`
//! (the superproject's layout, ROBOTS.md §10.20), else
//! this clone's own `build/backend/root`, else the nested submodule `./libtacky`
//! when its own make has left a `dist/` there. Nothing is vendored.

use std::path::{Path, PathBuf};

/// Every command of src/app.rs's `generate_handler!`.
#[cfg(feature = "desktop")]
const COMMANDS: &[&str] = &[
    "tacky_send",
    "tacky_ready",
    "file_put",
    "file_keep",
    "file_begin",
    "file_append",
    "file_end",
    "file_adopt",
    "file_adopt_photo",
    "file_photo_jpeg",
    "outbox_trim",
    "outbox_usage",
    "account_files_forget",
    "file_scratch",
    "file_take",
    "file_drop",
    "file_save",
    "file_save_from",
    "file_pick_folder",
    "file_open",
    "log_prune",
    "log_choice",
    "log_open",
    "log_files",
    "log_file_read",
    "file_dropped",
    "file_dropped_hold",
    "file_dropped_release",
    "window_drop_raise",
    "clipboard_image",
    "clipboard_put_image",
    "sticker_webp",
    "notify_show",
    "notify_withdraw",
    "notify_call",
    "notify_call_withdraw",
    "notify_context",
    "unifiedpush_status",
    "unifiedpush_register",
    "unifiedpush_choose",
    "unifiedpush_map",
    "unifiedpush_unregister",
    "push_forget",
    "push_mutes",
    "pushes_told",
    "pushes_told_drop",
    "notice_showing",
    "background_status",
    "background_set",
    "sso_listen",
    "sso_expect",
    "sso_wait",
    "sso_cancel",
    "sso_open",
    "device_key_probe",
    "device_key_create",
    "device_key_read",
    "device_key_delete",
    "presence_key_probe",
    "presence_key_create",
    "presence_key_read",
    "presence_key_delete",
    "presence_key_moved",
    "screen_protect",
    "device_screen_locked",
    "xml_console_window",
    "xml_console_attach",
    "xml_console_detach",
    "xml_console_close_all",
    "call_window_open",
    "call_window_rang",
    "call_window_raise",
    "call_window_close",
    "call_window_parent",
    "call_window_shown",
    "call_window_attach",
    "call_window_done",
    "call_window_mini",
    "call_window_pin",
    "call_window_fullscreen",
    "call_window_snap",
    "call_group",
    "tray_status",
    "tray_set",
    "tray_unread",
    "tray_labels",
    "app_quit",
    "unread_badge",
    "link_open",
    "deep_link_take",
    "telegram_links_available",
    "telegram_links_set",
    "build_kind",
    "build_target",
    "debug_given",
    "window_frame",
    "window_frame_set",
    "window_frame_desktop",
    "window_caption",
    "window_open",
    "window_close",
    "window_touch_move",
    "display_caps",
    "apphost_files",
    "apphost_open",
    "apphost_send",
    "apphost_close",
    "apphost_focus",
    "apphost_attach",
    "apphost_post",
    "apphost_window",
    "apphost_forget",
    "apphost_forget_all",
    "apphost_docks",
    "apphost_place",
    "apphost_detach",
    "apphost_reattach",
];

fn main() {
    // Only when the app itself is being built; the library and its tests need
    // no webview, no config and no generated context.
    //
    // The app's own commands are named, so each is a permission
    // (`allow-tacky-send`, ...) a capability must grant: the main window's
    // (capabilities/default.json) grants them all, an XML console window's
    // (capabilities/xml-console.json) and a call window's (capabilities/call.json)
    // the few they need and nothing else. Without the
    // list every window could call every command. A command added to
    // `generate_handler!` in src/app.rs goes here and into default.json.
    #[cfg(feature = "desktop")]
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("tauri-build");

    println!("cargo:rerun-if-env-changed=TACKY_ROOT");

    // The tests' stand-in (src/fake_tacky.rs): no archive to find or link.
    if std::env::var_os("CARGO_FEATURE_FAKE_TACKY").is_some() {
        return;
    }

    // A prebuilt libtacky (LIBTACKY_PREBUILT, `prebuilt`) wins; else a root
    // with embed/ and dist/.
    println!("cargo:rerun-if-env-changed=LIBTACKY_PREBUILT");
    println!("cargo:rerun-if-env-changed=PKG_CONFIG");
    let archive = match prebuilt() {
        Some(dir) => dir,
        None => tacky_root()
            .unwrap_or_else(|| {
                panic!(
                    "the backend was not found (need embed/tacky.h and dist/libtacky.a).\n\
                     Build the nested one (./libtacky) into build/backend/root:\n    \
                     make libtacky                    (or make docker-build, in this clone's image)\n\
                     A checkout elsewhere is named with $TACKY_ROOT, a prebuilt libtacky with\n\
                     $LIBTACKY_PREBUILT (its prefix, or pkg-config)."
                )
            })
            .join("dist"),
    };

    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let lib_name = lib_name();
    let lib_file = format!("lib{lib_name}.a");
    println!("cargo:rerun-if-changed={}", archive.join(&lib_file).display());
    println!("cargo:rerun-if-env-changed=ANOTHERIM_KEEP_TACKY_RUST");
    // The archive as built, or a copy whose Rust half keeps to itself; see
    // `hide_rust`.
    let dir = hide_rust(&archive.join(&lib_file)).unwrap_or(archive);
    println!("cargo:rustc-link-search=native={}", dir.display());
    println!("cargo:rustc-link-lib=static={lib_name}");

    // What the archive itself reaches for, the same set anotherim-desktop's
    // CMakeLists links: dl and z for Tcl's loader and zlib, m for the maths
    // Tcl and OpenSSL use, rt and pthread for the notifier and the backend
    // thread. No C++ runtime: since libtacky 0.9.9-alpha6 the archive is C
    // and Rust alone (the in-process libdatachannel stack is the another-rtc
    // repository now, and this shell's media is the webrtc backend, a
    // library loaded at run time with its own runtime).
    if target_os == "windows" {
        // The MinGW archive, so the shell has to be Rust's x86_64-pc-windows-gnu
        // (the Makefile's bundle-windows says why). No libdl, no librt, and no
        // -lz: tcl.mk's merge folds zlib into the archive. What is left
        // is the import libraries anotherim-desktop's CMakeLists names for the
        // same archive (its WIN32 block, found by diffing the archive's
        // undefined symbols against each library): winsock and the crypto
        // and network APIs LibreSSL, libcurl and the Rust std reach for,
        // winpthread for the backend thread and ntdll for the Rust std's
        // direct Nt* calls.
        for lib in [
            "ws2_32", "advapi32", "crypt32", "netapi32", "userenv", "iphlpapi", "bcrypt", "ncrypt", "winpthread", "ssp",
            "ntdll",
        ] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
        // libgcc_eh, which the Rust std links at the end with its static
        // libpthread.a, wants pthread_mutex_init. Since libtacky 1.2.5 the
        // archive no longer asks for it, so nothing took it from the
        // winpthread import library above, the linker pulled libpthread.a's
        // mutex object for it, and that object's pthread_mutex_lock and
        // _unlock clashed with the import library's (multiple definition).
        // Asked for from the start, it comes from libwinpthread-1.dll, which
        // the installer ships, as every other pthread call does.
        println!("cargo:rustc-link-arg=-Wl,--undefined=pthread_mutex_init");
    } else if target_os == "macos" {
        // No libdl or librt there (both are in libSystem). The frameworks are
        // what anotherim-desktop names for the same
        // archive (its CMakeLists.txt APPLE block) and the TLS stacks need:
        // CoreFoundation for Tcl's CFRunLoop notifier, Security for the
        // system trust store, SystemConfiguration for the proxy settings
        // libcurl asks macOS about. The audio and video frameworks are the
        // webrtc library's, loaded with it, not linked here.
        //
        // Nothing like Linux's --exclude-libs below is needed: macOS resolves
        // symbols by two-level namespace, so WebKit's own libraries never bind
        // to the archive's expat or TLS copies.
        for lib in ["z", "m", "pthread"] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
        for fw in ["CoreFoundation", "Security", "SystemConfiguration"] {
            println!("cargo:rustc-link-lib=framework={fw}");
        }
    } else if target_os == "android" {
        // bionic: no librt or libpthread apart from libc. liblog is where
        // bionic puts __android_log_write, which the archive's SQLCipher logs
        // through (the Qt CMakeLists names it for the same reason).
        for lib in ["dl", "z", "m", "log"] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
        // The archive and this crate (`profile.release.debug = 1`) carry
        // debug information that made the library 230 MB; the apk wants
        // none of it, and gradle's own strip step does not run over a
        // library the rust plugin symlinks in. The dynamic symbols the
        // activity loads by name are not touched by --strip-all.
        println!("cargo:rustc-link-arg=-Wl,--strip-all");
    } else if target_os == "openbsd" {
        // No libdl or librt there: dlopen and the clock calls are libc's.
        for lib in ["z", "m", "pthread"] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
    } else {
        for lib in ["dl", "z", "m", "rt", "pthread"] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
    }

    if matches!(target_os.as_str(), "linux" | "android" | "openbsd") {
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
        // object", rebuild libtacky rather than reaching for -no-pie.
        //
        // `--exclude-libs` makes every symbol taken from the named archives
        // local. Nothing outside this binary is meant to call into libtacky --
        // the webview reaches it through `tacky_send`, not by linking -- so
        // there is nothing to lose.
        println!("cargo:rustc-link-arg=-Wl,--exclude-libs,ALL");
    }
}

/// A copy of libtacky.a whose Rust objects are one object with every symbol
/// local except those the archive's own C code calls.
///
/// The archive carries libtacky's Rust staticlibs, and a staticlib
/// carries a whole Rust std. This binary brings its own. When one toolchain
/// built both the link works by luck -- the archive's std objects satisfy the
/// binary's references and the second copy's twins are never pulled -- and
/// when two did (the archive from the build container, this crate from the
/// host), both copies are pulled and meet on the unmangled symbols:
/// `duplicate symbol: rust_eh_personality`. Allowing the duplicates would
/// leave two stds interposing on each other in one process, which is how a
/// process segfaults. Making the archive's Rust local does neither: each std
/// resolves to itself, and the one door between them stays what it was
/// meant to be, the C functions libtacky's Tcl extensions call.
///
/// `ld -r` first, so the Rust objects' references to one another are resolved
/// before they are made local; then `objcopy --keep-global-symbols` with the
/// set the C members leave undefined. ELF only: anywhere but Linux the archive
/// is linked as it is. On Linux a step that fails (a tool missing or refusing)
/// stops the build, since a link of the archive as it is would go on quietly
/// with two stds; `ANOTHERIM_KEEP_TACKY_RUST=1` skips the step on purpose. An
/// archive whose staticlibs were not built by one toolchain (see
/// `clashes`) is linked as it is, with a warning, and the linker has the
/// last word on it.
fn hide_rust(archive: &Path) -> Option<PathBuf> {
    use std::collections::BTreeSet;
    use std::process::Command;

    // Linux only: the tools below are the host's binutils, which will not
    // relink aarch64 objects. On Android both halves are built by the one
    // toolchain of docker/android.Dockerfile, the case the archive links as
    // it is.
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if os != "linux" || std::env::var_os("ANOTHERIM_KEEP_TACKY_RUST").is_some() {
        return None;
    }
    let fail = |what: String| -> ! {
        panic!(
            "hiding libtacky's Rust: {what}\n\
             (ANOTHERIM_KEEP_TACKY_RUST=1 links the archive as it is, which is safe only when this \
             shell and libtacky were built by the same rustc)"
        )
    };
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap_or_else(|_| fail("no OUT_DIR".into()))).join("tacky");
    let work = out.join("rust");
    let _ = std::fs::remove_dir_all(&out);
    std::fs::create_dir_all(&work).unwrap_or_else(|e| fail(format!("{}: {e}", work.display())));

    let run = |cmd: &mut Command| -> String {
        let o = cmd.output().unwrap_or_else(|e| fail(format!("{cmd:?} would not start: {e}")));
        if !o.status.success() {
            fail(format!("{cmd:?} failed: {}", String::from_utf8_lossy(&o.stderr).trim()));
        }
        String::from_utf8_lossy(&o.stdout).into_owned()
    };

    let members = run(Command::new("ar").arg("t").arg(archive));
    let rust: Vec<&str> = members.lines().filter(|m| m.ends_with(".rcgu.o")).collect();
    if rust.is_empty() {
        return None;
    }

    // What the C half calls: undefined in some member that is not Rust.
    let undefined = run(Command::new("nm").args(["-A", "-u", "--format=posix"]).arg(archive));
    let mut wanted = BTreeSet::new();
    for line in undefined.lines() {
        // "archive[member]: sym U" or "archive:member: sym U"
        let Some((who, rest)) = line.rsplit_once(": ") else { continue };
        if who.contains(".rcgu.o") {
            continue;
        }
        if let Some(sym) = rest.split_whitespace().next() {
            wanted.insert(sym.to_owned());
        }
    }

    // The archive is several Rust staticlibs merged (tacky-core, tacky-omemo
    // and the protocol crates), so a member name comes once per staticlib that
    // carries it -- the std's objects seven times in libtacky 1.3 -- and each
    // staticlib brings its own allocator shim. One toolchain built them all,
    // so members of one name are the same object and are linked once (`ar x`
    // leaves the last of them on disk). The shims are the one thing defined
    // more than once among those objects; `clashes` checks that, and that
    // they are equal, before `ld -r` is let keep one of each: which one is
    // then the first in this set's order (by name, not the archive's), and
    // it does not matter only because they are equal.
    let once: BTreeSet<&str> = rust.iter().copied().collect();
    run(Command::new("ar").arg("x").arg(archive).args(&once).current_dir(&work));
    let defined_by = run(Command::new("nm")
        .args(["-A", "-g", "--defined-only", "--format=posix"])
        .args(&once)
        .current_dir(&work));
    let undefined_by = run(Command::new("nm").args(["-A", "-u", "--format=posix"]).args(&once).current_dir(&work));
    if let Some(why) = clashes(&defined_by, &undefined_by) {
        println!(
            "cargo:warning=libtacky's Rust is linked as it is, not hidden: {why}. Its staticlibs look built by \
             more than one rustc; rebuild libtacky with one toolchain."
        );
        let _ = std::fs::remove_dir_all(&out);
        return None;
    }
    let joined = out.join("tacky-rust.o");
    run(Command::new("ld")
        .arg("-r")
        .arg("--allow-multiple-definition")
        .arg("-o")
        .arg(&joined)
        .args(&once)
        .current_dir(&work));

    let defined = run(Command::new("nm").args(["-g", "--defined-only", "--format=posix"]).arg(&joined));
    let keep: Vec<&str> = defined
        .lines()
        .filter_map(|l| l.split_whitespace().next())
        .filter(|s| wanted.contains(*s))
        .collect();
    let keep_file = out.join("keep.txt");
    std::fs::write(&keep_file, keep.join("\n")).unwrap_or_else(|e| fail(format!("{}: {e}", keep_file.display())));
    let hidden = out.join("tacky-rust-local.o");
    // And no COMDAT groups: the one there is (`DW.ref.rust_eh_personality`)
    // would be merged with the binary's same-named group and discarded,
    // leaving the now-local references pointing into nothing. A local
    // symbol has nothing to be merged with, so its section stays its own.
    run(Command::new("objcopy")
        .arg("--remove-section=.group")
        .arg(format!("--keep-global-symbols={}", keep_file.display()))
        .arg(&joined)
        .arg(&hidden));

    let copy = out.join("libtacky.a");
    // The bytes, not the mode with them: an archive in a read-only prefix
    // (a Nix store path) would give a copy `ar` cannot rewrite.
    std::fs::File::open(archive)
        .and_then(|mut from| std::io::copy(&mut from, &mut std::fs::File::create(&copy)?))
        .unwrap_or_else(|e| fail(format!("copying {} to {}: {e}", archive.display(), copy.display())));
    run(Command::new("ar").arg("d").arg(&copy).args(&rust));
    run(Command::new("ar").arg("rs").arg(&copy).arg(&hidden));
    let _ = std::fs::remove_dir_all(&work);
    Some(out)
}

/// The allocator shim's functions, which every Rust staticlib defines once
/// for itself: unmangled (older rustc) or under the v0 mangling of the
/// `__rustc` crate (`_RNvCs..._7___rustc12___rust_alloc`: the length, then
/// the `_` v0 puts before a name that starts with one).
const SHIM: &[&str] = &[
    "__rust_alloc",
    "__rust_dealloc",
    "__rust_realloc",
    "__rust_alloc_zeroed",
    "__rust_alloc_error_handler",
    "__rust_alloc_error_handler_should_panic",
    "__rust_alloc_error_handler_should_panic_v2",
    "__rust_no_alloc_shim_is_unstable",
    "__rust_no_alloc_shim_is_unstable_v2",
];

fn is_shim(sym: &str) -> bool {
    SHIM.iter().any(|base| {
        sym == *base
            || (sym.starts_with("_RNv") && sym.contains("7___rustc") && sym.ends_with(&format!("{}_{base}", base.len())))
    })
}

/// Why the Rust objects of a merged archive (one of each name) cannot be
/// joined into one, from `nm -A -g --defined-only` and `nm -A -u` over them
/// (POSIX format): a symbol other than the allocator shim's defined in two of
/// them (two stds: `rust_eh_personality`), or shims that differ -- told apart
/// by what they call, `__rdl_*` for the system allocator, `__rg_*` for a
/// `#[global_allocator]` -- of which `ld -r` would keep one for all. None when
/// they can be joined.
fn clashes(defined: &str, undefined: &str) -> Option<String> {
    use std::collections::{BTreeMap, BTreeSet};
    // "member: sym T value size" (several members) or "sym T value size"
    let split = |line: &str| -> Option<(String, String, char)> {
        let (who, rest) = line.rsplit_once(": ").unwrap_or(("", line));
        let mut f = rest.split_whitespace();
        let sym = f.next()?.to_owned();
        let kind = f.next()?.chars().next()?;
        Some((who.to_owned(), sym, kind))
    };
    let mut owners: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (who, sym, kind) in defined.lines().filter_map(split) {
        // Weak, unique and common definitions are the linker's to merge.
        if matches!(kind, 'W' | 'w' | 'V' | 'v' | 'u' | 'C') {
            continue;
        }
        owners.entry(sym).or_default().push(who);
    }
    let mut shim_objects = BTreeSet::new();
    for (sym, who) in &owners {
        if who.len() < 2 {
            continue;
        }
        if !is_shim(sym) {
            return Some(format!("{sym} is defined in {} and {}", who[0], who[1]));
        }
        shim_objects.extend(who.iter().cloned());
    }
    let mut calls: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for line in undefined.lines() {
        let (who, rest) = line.rsplit_once(": ").unwrap_or(("", line));
        if shim_objects.contains(who) {
            if let Some(sym) = rest.split_whitespace().next() {
                calls.entry(who).or_default().insert(sym);
            }
        }
    }
    let empty = BTreeSet::new();
    let mut first: Option<(&str, &BTreeSet<&str>)> = None;
    for who in &shim_objects {
        let mine = calls.get(who.as_str()).unwrap_or(&empty);
        match first {
            None => first = Some((who, mine)),
            Some((one, theirs)) if theirs != mine => {
                return Some(format!("the allocator shims of {one} and {who} differ (they call {theirs:?} and {mine:?})"));
            }
            Some(_) => {}
        }
    }
    None
}

/// `$LIBTACKY_PREBUILT`: a libtacky built apart, as libtacky's `make
/// release` packages it or its `make install` installs it -- its prefix, or
/// `pkg-config` for the one `$PKG_CONFIG --variable=manifest libtacky`
/// names. Its share/libtacky/manifest.json says where the archive and the
/// media library lie, and its version, abi and wire must be the ones
/// ../LIBTACKY_VERSION pins (the Makefile checks the same first, through
/// tools/libtacky-prebuilt.sh; a packager running cargo alone gets the
/// check here). The media library's installed path is baked in as the
/// last place the shell looks for it (app.rs, `webrtc_lib_path`), so a
/// distribution package need not copy it beside the executable. Returns the
/// directory holding the archive.
fn prebuilt() -> Option<PathBuf> {
    let spec = std::env::var("LIBTACKY_PREBUILT").ok().filter(|s| !s.is_empty())?;
    let manifest = if spec == "pkg-config" {
        let pc = std::env::var("PKG_CONFIG").unwrap_or_else(|_| "pkg-config".to_owned());
        let out = std::process::Command::new(&pc)
            .args(["--variable=manifest", "libtacky"])
            .output()
            .unwrap_or_else(|e| panic!("LIBTACKY_PREBUILT=pkg-config: cannot run {pc}: {e}"));
        let path = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        if !out.status.success() || path.is_empty() {
            panic!("LIBTACKY_PREBUILT=pkg-config: {pc} knows no libtacky (set PKG_CONFIG_PATH to its lib/pkgconfig)");
        }
        PathBuf::from(path)
    } else {
        Path::new(&spec).join("share").join("libtacky").join("manifest.json")
    };
    println!("cargo:rerun-if-changed={}", manifest.display());
    let text = std::fs::read_to_string(&manifest)
        .unwrap_or_else(|e| panic!("LIBTACKY_PREBUILT: cannot read {}: {e}", manifest.display()));
    let prefix = manifest.parent()?.parent()?.parent()?.to_path_buf();

    let pins_file = Path::new(&std::env::var("CARGO_MANIFEST_DIR").ok()?).join("..").join("LIBTACKY_VERSION");
    println!("cargo:rerun-if-changed={}", pins_file.display());
    let pins = std::fs::read_to_string(&pins_file).unwrap_or_default();
    let pin = |key: &str| {
        pins.lines()
            .find_map(|l| l.strip_prefix(key).and_then(|r| r.trim_start().strip_prefix('=')).map(|v| v.trim().to_owned()))
            .unwrap_or_default()
    };
    let (version, abi, wire) = (manifest_value(&text, "version"), manifest_value(&text, "abi"), manifest_value(&text, "wire"));
    let want = (pin("LIBTACKY_VERSION"), pin("LIBTACKY_ABI"), pin("LIBTACKY_WIRE"));
    if (&version, &abi, &wire) != (&want.0, &want.1, &want.2) {
        panic!(
            "LIBTACKY_PREBUILT: {} is libtacky {version} (abi {abi}, wire {wire}); this tree is written against \
             {} (abi {}, wire {}), LIBTACKY_VERSION",
            prefix.display(),
            want.0,
            want.1,
            want.2
        );
    }
    let archive = prefix.join(manifest_value(&text, "archive"));
    if !archive.is_file() {
        panic!("LIBTACKY_PREBUILT: no archive at {}", archive.display());
    }
    let media = manifest_value(&text, "media");
    if !media.is_empty() {
        println!("cargo:rustc-env=ANOTHERIM_PREBUILT_WEBRTC={}", prefix.join(media).display());
    }
    Some(archive.parent()?.to_path_buf())
}

/// A value of libtacky's manifest.json, as a string: `"key": "value"` or
/// `"key": 1`, the first such key (the file is tools/release/stage.py's,
/// flat but for `build` and `files`, whose keys do not repeat the top
/// level's). "" when it is not there.
fn manifest_value(text: &str, key: &str) -> String {
    let needle = format!("\"{key}\":");
    let Some(at) = text.find(&needle) else { return String::new() };
    let rest = text[at + needle.len()..].trim_start();
    if let Some(quoted) = rest.strip_prefix('"') {
        quoted.split('"').next().unwrap_or_default().to_owned()
    } else {
        rest.split(|c: char| c == ',' || c == '\n' || c == '}').next().unwrap_or_default().trim().to_owned()
    }
}

fn tacky_root() -> Option<PathBuf> {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").ok()?);
    let candidates = [
        std::env::var("TACKY_ROOT").ok().map(PathBuf::from),
        // src-tauri/ -> anotherim-js/ -> the directory holding the siblings:
        // libtacky cloned beside this repository, or the superproject's
        // libtacky.
        Some(manifest.join("..").join("..").join("libtacky")),
        Some(manifest.join("..").join("..").join("another-tacky")),
        // src-tauri/ -> anotherim-js/build/backend/root, where `make backend`
        // puts the nested backend's archive beside a link to its embed/.
        Some(manifest.join("..").join("build").join("backend").join("root")),
        // src-tauri/ -> anotherim-js/libtacky, the nested submodule, when its
        // own `make` built dist/ in place.
        Some(manifest.join("..").join("libtacky")),
    ];
    candidates.into_iter().flatten().find(|p| complete(p))
}

/// The archive's name for the target platform. libtacky names the
/// Windows archive apart (`make win-lib` writes dist/libtacky-win.a,
/// cross-built with MinGW), as anotherim-desktop's CMakeLists reads it, and
/// the backend's platforms/android.mk cross-built one likewise (`make
/// libtacky-android`, arm64-v8a, API 30, the one the Qt apk links too);
/// every other platform's is dist/libtacky.a.
fn lib_name() -> &'static str {
    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("windows") => "tacky-win",
        Ok("android") => "tacky-android",
        _ => "tacky",
    }
}

/// The header and the archive for the target platform (`lib_name`): a
/// checkout with the header but a different platform's archive is not it,
/// so an apk build does not stop at a sibling that only built for Linux.
fn complete(root: &Path) -> bool {
    let lib = format!("lib{}.a", lib_name());
    root.join("embed").join("tacky.h").is_file() && root.join("dist").join(lib).is_file()
}
