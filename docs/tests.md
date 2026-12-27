# Tests and figures

The suites run against a mock backend, not real servers; before a release the
app is also run by hand and by script against ejabberd, Prosody and Openfire.

## The code

| component | language | what it is | code | tests | coverage |
|---|---|---|---:|---:|---|
| `ui/` | TypeScript | the client: views (80,010), state (62,748), protocol and the mock backend (22,555), the rest (4,016) | 169,329 | 183,918 | 96.0% |
| | JS | two boot scripts that catch an old browser, the sign-in's callback page | 105 | -- | not measured |
| `src-tauri/` | Rust | the shell: libtacky binding, files, notices, push, tray, windows, the app host | 23,659 | 13,220 | 91.5% (all of `src-tauri/src` on Linux) |
| `src-tauri/gen/android/` | Kotlin | push, notifications, calls, files, share target, the app host, the PIN | 14,124 | 19,662 | 92.0% |
| `worker/` | JS | the worker, its OPFS store and file system | 1,158 | 2,650 | 98.3% |
| | C | the backend host compiled to wasm | 527 | -- | not measured |
| | Tcl | a package index for stubs | 4 | -- | not measured |
| **total** | TypeScript 169,329 · Rust 23,659 · Kotlin 14,124 · JS 1,263 · C 527 · Tcl 4 | | **208,906** | **219,450** | |
| everything else | make, sh, Python, JS, Tcl, Dockerfiles | `tools/` (the WebKit smoke 15,920 of it), `docker/`, `flatpak/`, the Makefiles; not in the total | 31,521 | -- | -- |

Counted on 2026-12-27 for 1.5.0-beta2 (libtacky 725374e5, 1.5-rc4). The UI suite, Kotlin and the WebKit smoke ran just before libtacky's last change, which they do not touch: they run without the library. The coverages were measured on 2026-12-27, of its own code.

- *code*: non-blank, non-comment lines of the files git tracks, by the
  rules of libtacky's `tools/stats.py`. The generated wire API
  (`ui/src/protocol/generated/api.ts`, 22,455 lines), JSON, CSS, HTML and
  the language catalogues are not counted.
- *tests*: `ui/test/`, `src-tauri/tests/`, `src-tauri/src/*_tests.rs`, Rust `#[cfg(test)]` modules,
  Kotlin `src/test/`, `worker/test/`.
- *coverage*: line coverage. `make coverage-ui` runs the UI tests under V8
  over every `ui/src` file but the generated API: 131,412 of 136,905 lines,
  92.3% of branches. `make coverage-shell-all` (in the build image) runs all of
  `src-tauri/src` on Linux under LLVM, with libtacky faked (feature
  `fake-tacky`): 20,648 of 22,565 source lines (91.5%).
  `make coverage-android` runs the Kotlin unit tests under JaCoCo with
  Robolectric: 8,866 of 9,633 lines (92.0%). `make coverage-worker` runs the
  worker's node suites: 997 of 1,014 lines.

## The suites

| suite | command | files | cases | last run |
|---|---|---:|---:|---|
| UI (vitest, happy-dom) | `make test-ui` | 747 | 10,250 | 2026-12-27: 10,241 passed, 9 skipped |
| Types and catalogues | `make check` | -- | -- | 2026-12-27: passed, 3,569 strings in all five languages |
| Shell, plain-std modules | `make test-shell` | 72 | 641 | 2026-12-27: all passed |
| Shell, whole crate with `libtacky.a` | `make test-embed` | 41 | 263 | not run for this count |
| Android JVM unit tests | gradle in the android image (`make coverage-android`) | 99 | 1,299 | 2026-12-27: all passed (one build, one suite) |
| wasm worker under node | `make test-worker` | 7 | -- | 2026-12-27: all passed |
| WebKitGTK layout smoke | `make webkit-smoke` | 1 | 33,883 checks | 2026-12-27: all passed |
| Chromium smoke of `dist/web` | `make web-smoke` | 1 | 1 | 2026-12-27: passed |
