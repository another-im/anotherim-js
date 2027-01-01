# Tests and figures

The suites run against a mock backend, not real servers; before a release the
app is also run by hand and by script against ejabberd, Prosody and Openfire.

## The code

| component | language | what it is | code | tests | coverage |
|---|---|---|---:|---:|---|
| `ui/` | TypeScript | the client: views (81,174), state (64,677), protocol and the mock backend (23,499), the rest (4,048) | 173,398 | 189,950 | 96.1% |
| | JS | two boot scripts that catch an old browser, the sign-in's callback page | 105 | -- | not measured |
| `src-tauri/` | Rust | the shell: libtacky binding, files, notices, push, tray, windows, the app host | 24,904 | 13,765 | 91.3% (all of `src-tauri/src` on Linux) |
| `src-tauri/gen/android/` | Kotlin | push, notifications, calls, files, share target, the app host, the PIN | 15,073 | 21,197 | 92.5% |
| `worker/` | JS | the worker, its OPFS store and file system | 1,160 | 2,650 | 98.3% |
| | C | the backend host compiled to wasm | 527 | -- | not measured |
| | Tcl | a package index for stubs | 4 | -- | not measured |
| **total** | TypeScript 173,398 · Rust 24,904 · Kotlin 15,073 · JS 1,265 · C 527 · Tcl 4 | | **215,171** | **227,562** | |
| everything else | make, sh, Python, JS, Tcl, Dockerfiles | `tools/` (the WebKit smoke 16,387 of it), `docker/`, `flatpak/`, the Makefiles; not in the total | 32,724 | -- | -- |

Counted on 2027-01-02 for 1.5.0 (libtacky cf9d8771, 1.5). The UI suite, the shell, Kotlin, the audit, the check, the app host and the coverages of the shell and of Kotlin ran on this very code. The WebKit smoke and the coverage of the UI ran shortly before libtacky's last commits, the worker and the web smoke after them; only the shell's own code changed since. Four checks of the smoke were red for old words in the smoke itself; those screens ran again by themselves and passed. The coverages were measured on 2027-01-02, of its own code.

- *code*: non-blank, non-comment lines of the files git tracks, by the
  rules of libtacky's `tools/stats.py`. The generated wire API
  (`ui/src/protocol/generated/api.ts`, 22,625 lines), JSON, CSS, HTML and
  the language catalogues are not counted.
- *tests*: `ui/test/`, `src-tauri/tests/`, `src-tauri/src/*_tests.rs`, Rust `#[cfg(test)]` modules,
  Kotlin `src/test/`, `worker/test/`.
- *coverage*: line coverage. `make coverage-ui` runs the UI tests under V8
  over every `ui/src` file but the generated API: 134,828 of 140,322 lines,
  92.5% of branches. `make coverage-shell-all` (in the build image) runs all of
  `src-tauri/src` on Linux under LLVM, with libtacky faked (feature
  `fake-tacky`): 21,589 of 23,642 source lines (91.3%).
  `make coverage-android` runs the Kotlin unit tests under JaCoCo with
  Robolectric: 9,550 of 10,328 lines (92.5%). `make coverage-worker` runs the
  worker's node suites: 999 of 1,016 lines.

## The suites

| suite | command | files | cases | last run |
|---|---|---:|---:|---|
| UI (vitest, happy-dom) | `make test-ui` | 762 | 10,599 | 2027-01-02: 10,590 passed, 9 skipped |
| Types and catalogues | `make check` | -- | -- | 2027-01-02: passed, 3,645 strings in all five languages |
| Shell, plain-std modules | `make test-shell` | 74 | 658 | 2027-01-02: all passed |
| Shell, whole crate with `libtacky.a` | `make test-embed` | 41 | 263 | not run for this count |
| The session bus ended and restarted under the app | `make test-bus-restart` | 1 | 1 | -- |
| Android JVM unit tests | gradle in the android image (`make coverage-android`) | 101 | 1,380 | 2027-01-02: all passed (one build, one suite) |
| wasm worker under node | `make test-worker` | 7 | -- | 2027-01-02: all passed |
| WebKitGTK layout smoke | `make webkit-smoke` | 1 | 35,436 checks | 2027-01-02: all passed; 4 screens in a second run, by itself |
| Chromium smoke of `dist/web`, then `make xdc-seal` | `make web-smoke` | 1 | 1 | 2027-01-02: passed |
