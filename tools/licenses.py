#!/usr/bin/env python3
"""`make licenses`: the Licenses page's list (Settings, Licenses) and the
texts it opens, into ui/public/licenses/:

  components.json   every third-party component the app and libtacky ship,
                    with its version and licence (SPDX expression)
  <SPDX id>.txt     each licence's full text, from SPDX's licence list, without
                    the template's placeholder copyright line at its head
  NOTICES.txt       the components' own licence and notice files (their
                    copyright lines), identical texts given once
  tcl-terms.txt, tcllib-terms.txt, sqlcipher-LICENSE.txt, libwebrtc-NOTICE.txt
                    the native parts' own terms (tools/licenses/)

What ships, read from the build's own manifests:
  - the shell's Rust crates (src-tauri/Cargo.toml, feature desktop, every
    platform) and libtacky's (libtacky/tacky-*/Cargo.toml): the normal
    dependency graph by `cargo metadata`, without proc-macros (code that
    runs at build time and is not in the binary) and without the two
    projects' own crates;
  - the UI's npm packages (ui/package.json's dependencies and theirs);
  - the native parts, fonts, icons and data listed in NATIVE below, with
    the versions the build pins (libtacky/tcl.mk, libtacky/deps.mk,
    webrtc.mk).

Run in the build image (cargo, the network for SPDX's texts):
`docker/run.sh python3 tools/licenses.py`, or `make licenses`.
"""

import hashlib
import json
import pathlib
import re
import subprocess
import sys
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / 'ui/public/licenses'
SRC = ROOT / 'tools/licenses'
SPDX_TEXT = 'https://raw.githubusercontent.com/spdx/license-list-data/main/text/{}.txt'
LICENSE_FILE = re.compile(r'^(LICEN[CS]E|COPYING|COPYRIGHT|NOTICE|UNLICENSE)([-._].*)?$', re.I)
# The projects' own crates: the app and libtacky, listed as themselves.
OWN = re.compile(r'^(anotherim[-_]tauri|anotherim_tacky|tacky[-_].*)$')


# The native parts' own terms (tools/licenses/) by the name they ship under.
NATIVE_TEXTS = {'tcl.txt': 'tcl-terms.txt', 'tcllib.txt': 'tcllib-terms.txt', 'sqlcipher.txt': 'sqlcipher-LICENSE.txt', 'libwebrtc-NOTICE.txt': 'libwebrtc-NOTICE.txt'}


def pinned(path, var):
    """A make variable's value as a file pins it (`VAR := value`)."""
    m = re.search(rf'^{var}\s*[:?]?=\s*(\S+)', (ROOT / path).read_text(), re.M)
    if not m:
        sys.exit(f'licenses: no {var} in {path}')
    return m.group(1)


def native():
    """The parts that are no crate or npm package: what libtacky builds from
    pinned tarballs, the media library, the fonts, icons and data the UI
    carries, the web build's runtime and the AppImage's system libraries."""
    tcl = pinned('libtacky/tcl.mk', 'TCL_VER')
    return [
        {'name': 'Tcl', 'version': tcl, 'license': 'TCL', 'url': 'https://www.tcl-lang.org/', 'text': 'tcl-terms.txt'},
        {'name': 'Tcllib', 'version': pinned('libtacky/tcl.mk', 'TCLLIB_VER'), 'license': 'TCL', 'url': 'https://core.tcl-lang.org/tcllib', 'text': 'tcllib-terms.txt'},
        {'name': 'SQLCipher', 'version': pinned('libtacky/deps.mk', 'SQLCIPHER_VER'), 'license': 'BSD-3-Clause', 'url': 'https://www.zetetic.net/sqlcipher/', 'text': 'sqlcipher-LICENSE.txt',
         'note': 'with SQLite, in the public domain'},
        {'name': 'libwebrtc', 'version': pinned('webrtc.mk', 'WEBRTC_RELEASE'), 'license': 'BSD-3-Clause', 'url': 'https://webrtc.org/', 'text': 'libwebrtc-NOTICE.txt',
         'note': 'with the components its NOTICE lists (abseil, BoringSSL, dav1d, libaom, libvpx, Opus, libyuv, ...); not in the web app'},
        {'name': 'Emscripten runtime', 'version': re.search(r'EMSDK_VERSION=(\S+)', (ROOT / 'docker/web.Dockerfile').read_text()).group(1),
         'license': 'MIT OR NCSA', 'url': 'https://emscripten.org/', 'note': 'the web app only'},
        {'name': 'FFmpeg decoders', 'version': '7.1', 'license': 'LGPL-2.1-or-later', 'url': 'https://ffmpeg.org/',
         'note': 'the AppImage only, with WebKitGTK, GTK, GStreamer and the other system libraries it carries, each under its own licence'},
        {'name': 'Fira Sans, Fira Sans Condensed and Fira Mono (Latin, Latin Extended and Cyrillic subsets)', 'version': '', 'license': 'OFL-1.1', 'url': 'https://github.com/mozilla/Fira'},
        {'name': 'Noto Sans Symbols, Symbols 2 and Math (subsets)', 'version': '', 'license': 'OFL-1.1', 'url': 'https://github.com/notofonts/symbols'},
        {'name': 'Lucide icons', 'version': re.search(r'lucide-static (\S+)', (ROOT / 'ui/public/licenses/lucide.txt').read_text()).group(1).rstrip(','),
         'license': 'ISC', 'url': 'https://lucide.dev/', 'text': 'lucide.txt', 'note': 'some from Feather, MIT'},
        {'name': 'QR Code generator library', 'version': '', 'license': 'MIT', 'url': 'https://www.nayuki.io/page/qr-code-generator-library'},
        {'name': 'Unicode emoji data and CLDR annotations', 'version': json.loads((ROOT / 'ui/src/vendor/emoji/emoji.json').read_text())['version'],
         'license': 'Unicode-3.0', 'url': 'https://www.unicode.org/'},
    ]


def cargo(manifest, features):
    """The crates `manifest` builds into its binary: the normal dependency
    graph from its root, every platform, no proc-macros, no own crates."""
    args = ['cargo', 'metadata', '--format-version', '1', '--locked', '--manifest-path', str(manifest)]
    if features:
        args += ['--features', features]
    meta = json.loads(subprocess.run(args, check=True, capture_output=True, text=True).stdout)
    pkgs = {p['id']: p for p in meta['packages']}
    nodes = {n['id']: n for n in meta['resolve']['nodes']}
    macro = {i for i, p in pkgs.items() if any('proc-macro' in t['kind'] for t in p['targets'])}
    seen, todo = set(), [meta['resolve']['root']]
    while todo:
        i = todo.pop()
        if i in seen or i in macro:
            continue
        seen.add(i)
        for d in nodes[i]['deps']:
            if any(k['kind'] is None for k in d['dep_kinds']):
                todo.append(d['pkg'])
    out = []
    for i in seen:
        p = pkgs[i]
        if OWN.match(p['name']) or p['source'] is None:
            continue
        out.append({'name': p['name'], 'version': p['version'], 'license': p['license'] or 'see its notice',
                    'url': p.get('repository') or f"https://crates.io/crates/{p['name']}",
                    'dir': str(pathlib.Path(p['manifest_path']).parent)})
    return out


def npm():
    """ui/package.json's dependencies and theirs, as installed (no type packages)."""
    out, todo, seen = [], list(json.loads((ROOT / 'ui/package.json').read_text()).get('dependencies', {})), set()
    while todo:
        name = todo.pop()
        if name in seen or name.startswith('@types/'):
            continue
        seen.add(name)
        d = ROOT / 'ui/node_modules' / name
        pkg = json.loads((d / 'package.json').read_text())
        lic = pkg.get('license')
        lic = lic.get('type') if isinstance(lic, dict) else lic
        repo = pkg.get('repository')
        repo = repo.get('url') if isinstance(repo, dict) else repo
        url = pkg.get('homepage') or (repo or '').removeprefix('git+').removesuffix('.git') or f'https://www.npmjs.com/package/{name}'
        out.append({'name': name, 'version': pkg['version'], 'license': lic or 'see its notice', 'url': url, 'dir': str(d)})
        todo += list(pkg.get('dependencies', {}))
    return out


def spdx_ids(expr):
    """The licence ids an SPDX expression names: "MIT OR Apache-2.0" -> MIT, Apache-2.0."""
    return [x for x in re.split(r'[\s()/]+', expr.replace(' WITH ', ' ')) if x and x not in ('AND', 'OR', 'WITH') and not x.startswith('LLVM-exception')]


# SPDX's text of a licence that opens with a notice (MIT, ISC, the BSDs, NCSA)
# has the notice's template there: "Copyright (c) <year> <copyright holders>".
PLACEHOLDER = re.compile(r'^Copyright\b[^\n]*<(year|owner|copyright holders?)>[^\n]*$', re.I)


def without_placeholder(text):
    """A licence's text without the template's copyright line at its head
    (issue #251): a placeholder is nobody's notice, and the components' real
    ones are in NOTICES.txt. Only the head: the "how to apply" appendix of
    Apache-2.0 or the GPL is the licence's own text and stays."""
    lines = text.split('\n')
    for i, line in enumerate(lines[:4]):
        if PLACEHOLDER.match(line.strip()):
            del lines[i]
            # One blank line where there were two around it, none at the very top.
            if i < len(lines) and not lines[i].strip() and (i == 0 or not lines[i - 1].strip()):
                del lines[i]
            break
    return '\n'.join(lines)


def fetch(lid):
    with urllib.request.urlopen(SPDX_TEXT.format(lid), timeout=30) as r:
        return without_placeholder(r.read().decode())


def main():
    crates = {}
    for manifest, features in [(ROOT / 'src-tauri/Cargo.toml', 'desktop'), *[(m, '') for m in sorted((ROOT / 'libtacky').glob('tacky-*/Cargo.toml'))]]:
        for c in cargo(manifest, features):
            crates[(c['name'], c['version'])] = c
    packages = npm()
    OUT.mkdir(parents=True, exist_ok=True)

    # The components' own licence files, each text once.
    texts = {}
    for c in sorted([*crates.values(), *packages], key=lambda c: (c['name'].lower(), c['version'])):
        d = pathlib.Path(c.pop('dir'))
        for f in sorted(x for x in d.iterdir() if x.is_file() and LICENSE_FILE.match(x.name)):
            body = f.read_text(errors='replace').strip()
            texts.setdefault(hashlib.sha256(body.encode()).hexdigest(), [body, []])[1].append(f"{c['name']} {c['version']}")
    notices = ['Third-party notices: the licence and notice files of the crates and npm packages in anotherim-js and libtacky.', '']
    for body, names in sorted(texts.values(), key=lambda t: t[1][0].lower()):
        notices += ['=' * 72, ', '.join(dict.fromkeys(names)), '=' * 72, '', body, '']
    (OUT / 'NOTICES.txt').write_text('\n'.join(notices))
    # Not tcl.txt beside SPDX's TCL.txt: one file on a case-blind disk (Windows, macOS).
    for src, f in NATIVE_TEXTS.items():
        (OUT / f).write_text((SRC / src).read_text())

    rust = [{**c, 'kind': 'rust'} for c in sorted(crates.values(), key=lambda c: (c['name'].lower(), c['version']))]
    js = [{**c, 'kind': 'npm'} for c in sorted(packages, key=lambda c: c['name'].lower())]
    components = [*[{**c, 'kind': 'native'} for c in native()], *rust, *js]

    ids = sorted({i for c in components for i in spdx_ids(c['license']) if c['license'] != 'see its notice'} | {'MPL-2.0', 'GPL-3.0-or-later'})
    for lid in ids:
        if lid == 'GPL-3.0-or-later':
            (OUT / f'{lid}.txt').write_text((ROOT / 'libtacky/LICENSE').read_text())
        elif lid == 'MPL-2.0':
            (OUT / f'{lid}.txt').write_text((ROOT / 'LICENSE').read_text())
        else:
            (OUT / f'{lid}.txt').write_text(fetch(lid))
    for stale in OUT.glob('*.txt'):
        if stale.stem not in ids and stale.name not in ('NOTICES.txt', 'lucide.txt', *NATIVE_TEXTS.values()):
            stale.unlink()

    doc = {
        'app': {'name': 'anotherim-js', 'license': 'MPL-2.0'},
        'libtacky': {'name': 'libtacky', 'license': 'GPL-3.0-or-later'},
        'texts': ids,
        'components': components,
    }
    (OUT / 'components.json').write_text(json.dumps(doc, indent=1, ensure_ascii=False) + '\n')
    print(f'licenses: {len(components)} components ({len(rust)} crates, {len(js)} npm packages), {len(ids)} licence texts, '
          f'{len(texts)} notice texts, NOTICES.txt {(OUT / "NOTICES.txt").stat().st_size // 1024} KiB')


main()
