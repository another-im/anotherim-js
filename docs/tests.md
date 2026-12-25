# Tests and figures

The suites run against a mock backend, not real servers; before a release the
app is also run by hand and by script against ejabberd, Prosody and Openfire.

## The code

| component | language | what it is | code | tests | coverage |
|---|---|---|---:|---:|---|
| `ui/` | TypeScript | the client: views (78,939), state (58,909), protocol and the mock backend (21,757), the rest (3,859) | 163,464 | 174,940 | 95.9% |
| | JS | two boot scripts that catch an old browser, the sign-in's callback page | 105 | -- | not measured |
| `src-tauri/` | Rust | the shell: libtacky binding, files, notices, push, tray, windows, the app host | 22,529 | 12,932 | 91.2% (all of `src-tauri/src` on Linux) |
| `src-tauri/gen/android/` | Kotlin | push, notifications, calls, files, share target, the app host, the PIN | 13,041 | 18,167 | 91.6% |
| `worker/` | JS | the worker, its OPFS store and file system | 1,136 | 2,619 | 98.3% |
| | C | the backend host compiled to wasm | 527 | -- | not measured |
| | Tcl | a package index for stubs | 4 | -- | not measured |
| **total** | TypeScript 163,464 · Rust 22,529 · Kotlin 13,041 · JS 1,241 · C 527 · Tcl 4 | | **200,806** | **208,658** | |
| everything else | make, sh, Python, JS, Tcl, Dockerfiles | `tools/` (the WebKit smoke 15,727 of it), `docker/`, `flatpak/`, the Makefiles; not in the total | 31,269 | -- | -- |

Counted on 2026-12-25 for 0.11-rc2 (libtacky 2e482bd1, v1.5.0-rc2). The table's runs and the coverages are of 25084da42, before the last mends of this version, Android's coverage of bf78c9a96, all of 2026-12-25.

- *code*: non-blank, non-comment lines of the files git tracks, by the
  rules of libtacky's `tools/stats.py`. The generated wire API
  (`ui/src/protocol/generated/api.ts`, 22,340 lines), JSON, CSS, HTML and
  the language catalogues are not counted.
- *tests*: `ui/test/`, `src-tauri/tests/`, `src-tauri/src/*_tests.rs`, Rust `#[cfg(test)]` modules,
  Kotlin `src/test/`, `worker/test/`.
- *coverage*: line coverage. `make coverage-ui` runs the UI tests under V8
  over every `ui/src` file but the generated API: 125,547 of 130,911 lines,
  92.1% of branches. `make coverage-shell-all` (in the build image) runs all of
  `src-tauri/src` on Linux under LLVM, with libtacky faked (feature
  `fake-tacky`): 19,350 of 21,206 source lines (91.2%).
  `make coverage-android` runs the Kotlin unit tests under JaCoCo with
  Robolectric: 8,093 of 8,837 lines (91.6%). `make coverage-worker` runs the
  worker's node suites: 975 of 992 lines.

## The suites

| suite | command | files | cases | last run |
|---|---|---:|---:|---|
| UI (vitest, happy-dom) | `make test-ui` | 718 | 9,565 | 2026-12-25: 9,556 passed, 9 skipped |
| Types and catalogues | `make check` | -- | -- | 2026-12-25: passed, 3,491 strings in all five languages |
| Shell, plain-std modules | `make test-shell` | 70 | 628 | 2026-12-25: all passed |
| Shell, whole crate with `libtacky.a` | `make test-embed` | 41 | 263 | not run for this count |
| Android JVM unit tests | gradle in the android image (`make coverage-android`) | 91 | 1,198 | 2026-12-25: all passed (one build, one suite) |
| wasm worker under node | `make test-worker` | 7 | -- | 2026-12-25: all passed |
| WebKitGTK layout smoke | `make webkit-smoke` | 1 | 33,320 checks | 2026-12-25: all passed but one timing check, over its bound on a busy machine as 0.11-rc1 is there |
| Chromium smoke of `dist/web` | `make web-smoke` | 1 | 1 | 2026-12-25: passed |
