# Tests and figures

The suites run against a mock backend, not real servers; before a release the
app is also run by hand and by script against ejabberd, Prosody and Openfire.

## The code

| component | language | what it is | code | tests | coverage |
|---|---|---|---:|---:|---|
| `ui/` | TypeScript | the client: views (80,305), state (63,428), protocol and the mock backend (22,819), the rest (4,043) | 170,595 | 185,864 | 96.0% |
| | JS | two boot scripts that catch an old browser, the sign-in's callback page | 105 | -- | not measured |
| `src-tauri/` | Rust | the shell: libtacky binding, files, notices, push, tray, windows, the app host | 23,667 | 13,243 | 91.4% (all of `src-tauri/src` on Linux) |
| `src-tauri/gen/android/` | Kotlin | push, notifications, calls, files, share target, the app host, the PIN | 14,141 | 19,678 | 92.0% |
| `worker/` | JS | the worker, its OPFS store and file system | 1,158 | 2,650 | 98.3% |
| | C | the backend host compiled to wasm | 527 | -- | not measured |
| | Tcl | a package index for stubs | 4 | -- | not measured |
| **total** | TypeScript 170,595 · Rust 23,667 · Kotlin 14,141 · JS 1,263 · C 527 · Tcl 4 | | **210,197** | **221,435** | |
| everything else | make, sh, Python, JS, Tcl, Dockerfiles | `tools/` (the WebKit smoke 16,085 of it), `docker/`, `flatpak/`, the Makefiles; not in the total | 32,337 | -- | -- |

Counted on 2026-12-28 for 1.5.0-beta4 (libtacky 4e6f8bbe, 1.5-rc6). The coverages were measured on 2026-12-28, of its own code.

- *code*: non-blank, non-comment lines of the files git tracks, by the
  rules of libtacky's `tools/stats.py`. The generated wire API
  (`ui/src/protocol/generated/api.ts`, 22,487 lines), JSON, CSS, HTML and
  the language catalogues are not counted.
- *tests*: `ui/test/`, `src-tauri/tests/`, `src-tauri/src/*_tests.rs`, Rust `#[cfg(test)]` modules,
  Kotlin `src/test/`, `worker/test/`.
- *coverage*: line coverage. `make coverage-ui` runs the UI tests under V8
  over every `ui/src` file but the generated API: 132,529 of 138,009 lines,
  92.4% of branches. `make coverage-shell-all` (in the build image) runs all of
  `src-tauri/src` on Linux under LLVM, with libtacky faked (feature
  `fake-tacky`): 20,647 of 22,585 source lines (91.4%).
  `make coverage-android` runs the Kotlin unit tests under JaCoCo with
  Robolectric: 8,880 of 9,647 lines (92.0%). `make coverage-worker` runs the
  worker's node suites: 997 of 1,014 lines.

## The suites

| suite | command | files | cases | last run |
|---|---|---:|---:|---|
| UI (vitest, happy-dom) | `make test-ui` | 753 | 10,367 | 2026-12-28: 10,358 passed, 9 skipped |
| Types and catalogues | `make check` | -- | -- | 2026-12-28: passed, 3,592 strings in all five languages |
| Shell, plain-std modules | `make test-shell` | 72 | 641 | 2026-12-28: all passed |
| Shell, whole crate with `libtacky.a` | `make test-embed` | 41 | 263 | not run for this count |
| The session bus ended and restarted under the app | `make test-bus-restart` | 1 | 1 | -- |
| Android JVM unit tests | gradle in the android image (`make coverage-android`) | 99 | 1,300 | 2026-12-28: all passed (one build, one suite) |
| wasm worker under node | `make test-worker` | 7 | -- | 2026-12-28: all passed |
| WebKitGTK layout smoke | `make webkit-smoke` | 1 | 34,181 checks | 2026-12-28: all passed; 1 screen in a second run, by itself |
| Chromium smoke of `dist/web`, then `make xdc-seal` | `make web-smoke` | 1 | 1 | 2026-12-28: passed |
