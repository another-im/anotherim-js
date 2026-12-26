# Tests and figures

The suites run against a mock backend, not real servers; before a release the
app is also run by hand and by script against ejabberd, Prosody and Openfire.

## The code

| component | language | what it is | code | tests | coverage |
|---|---|---|---:|---:|---|
| `ui/` | TypeScript | the client: views (79,568), state (61,329), protocol and the mock backend (22,001), the rest (3,999) | 166,897 | 180,801 | 96.0% |
| | JS | two boot scripts that catch an old browser, the sign-in's callback page | 105 | -- | not measured |
| `src-tauri/` | Rust | the shell: libtacky binding, files, notices, push, tray, windows, the app host | 22,862 | 13,127 | 91.5% (all of `src-tauri/src` on Linux) |
| `src-tauri/gen/android/` | Kotlin | push, notifications, calls, files, share target, the app host, the PIN | 13,833 | 19,344 | 92.2% |
| `worker/` | JS | the worker, its OPFS store and file system | 1,136 | 2,619 | 98.3% |
| | C | the backend host compiled to wasm | 527 | -- | not measured |
| | Tcl | a package index for stubs | 4 | -- | not measured |
| **total** | TypeScript 166,897 · Rust 22,862 · Kotlin 13,833 · JS 1,241 · C 527 · Tcl 4 | | **205,364** | **215,891** | |
| everything else | make, sh, Python, JS, Tcl, Dockerfiles | `tools/` (the WebKit smoke 15,801 of it), `docker/`, `flatpak/`, the Makefiles; not in the total | 31,402 | -- | -- |

Counted on 2026-12-26 for 1.5.0-beta1 (libtacky ba76ec59, 1.5-rc3). The runs of the shell, the worker, Kotlin and the WebKit smoke are of the code before the last mends of the interface, which changed four files of `ui/src`; the smoke's screens of signing in, certificates, files and pictures ran again after them. The coverages were measured on 2026-12-26, of its own code.

- *code*: non-blank, non-comment lines of the files git tracks, by the
  rules of libtacky's `tools/stats.py`. The generated wire API
  (`ui/src/protocol/generated/api.ts`, 22,423 lines), JSON, CSS, HTML and
  the language catalogues are not counted.
- *tests*: `ui/test/`, `src-tauri/tests/`, `src-tauri/src/*_tests.rs`, Rust `#[cfg(test)]` modules,
  Kotlin `src/test/`, `worker/test/`.
- *coverage*: line coverage. `make coverage-ui` runs the UI tests under V8
  over every `ui/src` file but the generated API: 129,199 of 134,620 lines,
  92.2% of branches. `make coverage-shell-all` (in the build image) runs all of
  `src-tauri/src` on Linux under LLVM, with libtacky faked (feature
  `fake-tacky`): 20,026 of 21,888 source lines (91.5%),
  the tests of `presence_key.rs` in a process of their own (in one with the
  others five of them fail: they share one random source).
  `make coverage-android` runs the Kotlin unit tests under JaCoCo with
  Robolectric: 8,690 of 9,428 lines (92.2%). `make coverage-worker` runs the
  worker's node suites: 975 of 992 lines.

## The suites

| suite | command | files | cases | last run |
|---|---|---:|---:|---|
| UI (vitest, happy-dom) | `make test-ui` | 740 | 9,990 | 2026-12-26: 9,981 passed, 9 skipped |
| Types and catalogues | `make check` | -- | -- | 2026-12-26: passed, 3,552 strings in all five languages |
| Shell, plain-std modules | `make test-shell` | 72 | 636 | 2026-12-26: all passed |
| Shell, whole crate with `libtacky.a` | `make test-embed` | 41 | 263 | not run for this count |
| Android JVM unit tests | gradle in the android image (`make coverage-android`) | 98 | 1,277 | 2026-12-26: all passed (one build, one suite) |
| wasm worker under node | `make test-worker` | 7 | -- | 2026-12-26: all passed |
| WebKitGTK layout smoke | `make webkit-smoke` | 1 | 33,565 checks | 2026-12-26: all passed; 10 screens in a second run, after mends |
| Chromium smoke of `dist/web` | `make web-smoke` | 1 | 1 | 2026-12-26: passed |
