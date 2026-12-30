# Tests and figures

The suites run against a mock backend, not real servers; before a release the
app is also run by hand and by script against ejabberd, Prosody and Openfire.

## The code

| component | language | what it is | code | tests | coverage |
|---|---|---|---:|---:|---|
| `ui/` | TypeScript | the client: views (81,083), state (64,422), protocol and the mock backend (23,338), the rest (4,048) | 172,891 | 188,895 | 96.1% |
| | JS | two boot scripts that catch an old browser, the sign-in's callback page | 105 | -- | not measured |
| `src-tauri/` | Rust | the shell: libtacky binding, files, notices, push, tray, windows, the app host | 24,902 | 13,711 | 91.3% (all of `src-tauri/src` on Linux) |
| `src-tauri/gen/android/` | Kotlin | push, notifications, calls, files, share target, the app host, the PIN | 14,981 | 20,977 | 92.4% |
| `worker/` | JS | the worker, its OPFS store and file system | 1,158 | 2,650 | 98.3% |
| | C | the backend host compiled to wasm | 527 | -- | not measured |
| | Tcl | a package index for stubs | 4 | -- | not measured |
| **total** | TypeScript 172,891 · Rust 24,902 · Kotlin 14,981 · JS 1,263 · C 527 · Tcl 4 | | **214,568** | **226,233** | |
| everything else | make, sh, Python, JS, Tcl, Dockerfiles | `tools/` (the WebKit smoke 16,302 of it), `docker/`, `flatpak/`, the Makefiles; not in the total | 32,639 | -- | -- |

Counted on 2026-12-30 for 1.5.0-rc9 (libtacky a4329a61, 1.5-rc9). Every suite and every coverage ran on this code of the app and of libtacky; only libtacky's documents changed after some of them. The coverages were measured on 2026-12-30, of its own code.

- *code*: non-blank, non-comment lines of the files git tracks, by the
  rules of libtacky's `tools/stats.py`. The generated wire API
  (`ui/src/protocol/generated/api.ts`, 22,512 lines), JSON, CSS, HTML and
  the language catalogues are not counted.
- *tests*: `ui/test/`, `src-tauri/tests/`, `src-tauri/src/*_tests.rs`, Rust `#[cfg(test)]` modules,
  Kotlin `src/test/`, `worker/test/`.
- *coverage*: line coverage. `make coverage-ui` runs the UI tests under V8
  over every `ui/src` file but the generated API: 134,358 of 139,879 lines,
  92.5% of branches. `make coverage-shell-all` (in the build image) runs all of
  `src-tauri/src` on Linux under LLVM, with libtacky faked (feature
  `fake-tacky`): 21,541 of 23,594 source lines (91.3%).
  `make coverage-android` runs the Kotlin unit tests under JaCoCo with
  Robolectric: 9,477 of 10,253 lines (92.4%). `make coverage-worker` runs the
  worker's node suites: 997 of 1,014 lines.

## The suites

| suite | command | files | cases | last run |
|---|---|---:|---:|---|
| UI (vitest, happy-dom) | `make test-ui` | 761 | 10,527 | 2026-12-30: 10,518 passed, 9 skipped |
| Types and catalogues | `make check` | -- | -- | 2026-12-30: passed, 3,631 strings in all five languages |
| Shell, plain-std modules | `make test-shell` | 74 | 657 | 2026-12-30: all passed |
| Shell, whole crate with `libtacky.a` | `make test-embed` | 41 | 263 | not run for this count |
| The session bus ended and restarted under the app | `make test-bus-restart` | 1 | 1 | -- |
| Android JVM unit tests | gradle in the android image (`make coverage-android`) | 101 | 1,368 | 2026-12-30: all passed (one build, one suite) |
| wasm worker under node | `make test-worker` | 7 | -- | 2026-12-30: all passed |
| WebKitGTK layout smoke | `make webkit-smoke` | 1 | 35,084 checks | 2026-12-30: all passed |
| Chromium smoke of `dist/web`, then `make xdc-seal` | `make web-smoke` | 1 | 1 | 2026-12-30: passed |
