#!/usr/bin/env node
// The real app for `make apphost-seal`'s real-chrome run (tools/apphost-seal.sh,
// src-tauri/src/apphost_tests.rs apphost_real): the mock's Counter demo
// (ui/src/protocol/mock/webxdc-demo.ts) with the UI's own webxdc.js
// (ui/src/protocol/webxdc.ts webxdcScript), as the page hands them to the
// shell: {files: [{name, mime, data}], icon}. Bundled by the UI's esbuild.
//
//   node tools/apphost-real-app.mjs OUT.json
import { build } from '../ui/node_modules/esbuild/lib/main.js';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ui = resolve(here, '../ui/src');
const dir = mkdtempSync(join(tmpdir(), 'apphost-real-'));
const entry = join(dir, 'entry.ts');
writeFileSync(
    entry,
    `import { DEMO_ICON, demoFile, demoEntries } from ${JSON.stringify(join(ui, 'protocol/mock/webxdc-demo.ts'))};
import { webxdcScript } from ${JSON.stringify(join(ui, 'protocol/webxdc.ts'))};
export function app() {
    const b64 = (t: string) => Buffer.from(t, 'utf8').toString('base64');
    const files = demoEntries().map((e) => ({ name: e.name, mime: '', data: demoFile(e.name)! }));
    files.push({ name: 'webxdc.js', mime: 'text/javascript', data: b64(webxdcScript({ selfAddr: 'xmpp:ann@example.org', selfName: 'Ann', isAppSender: false })) });
    return { files, icon: 'data:image/png;base64,' + DEMO_ICON };
}
`,
);
const out = join(dir, 'entry.mjs');
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const { app } = await import(pathToFileURL(out).href);
writeFileSync(process.argv[2], JSON.stringify(app()));
rmSync(dir, { recursive: true, force: true });
