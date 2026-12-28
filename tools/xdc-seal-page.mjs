#!/usr/bin/env node
// The page tools/xdc-seal.py opens (`make xdc-seal`): the UI's own loader
// and an app each of whose windows says what it has,
// as the UI's bundleXdc makes the one document of it.
//
//   node tools/xdc-seal-page.mjs OUTDIR
import { build } from '../ui/node_modules/esbuild/lib/main.js';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ui = resolve(dirname(fileURLToPath(import.meta.url)), '../ui');
const out = resolve(process.argv[2]);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(ui, 'public/xdc-frame.html'), join(out, 'xdc-frame.html'));
await build({ entryPoints: [join(ui, 'src/protocol/webxdc.ts')], bundle: true, format: 'esm', platform: 'node', outfile: join(out, 'webxdc.mjs'), logLevel: 'error' });
const { bundleXdc, webxdcScript } = await import(pathToFileURL(join(out, 'webxdc.mjs')).href);

const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
// Each window tells the top of the app, which passes it on.
const say = (name, up) => `<script>${up}.postMessage({ seal: '${name}', has: typeof RTCPeerConnection }, '*')</script>`;
const inner = `${say('window in a window', 'parent.parent')}`;
const index = `<!doctype html><html><head><script src="webxdc.js"></script><script>
addEventListener('message', (e) => { if (e.data && e.data.seal) parent.postMessage(e.data, '*'); });
parent.postMessage({ seal: 'page', has: typeof RTCPeerConnection }, '*');
</script></head><body>
<iframe srcdoc="${attr(say('window', 'parent') + `<iframe srcdoc="${attr(inner)}"></iframe>`)}"></iframe>
<script src="app.js"></script></body></html>`;
const app = `(() => {
  const add = (text) => { const f = document.createElement('iframe'); f.srcdoc = text; document.body.append(f); };
  const s = '<' + 'script>', e = '<' + '/script>';
  add(s + "parent.postMessage({ seal: 'window by script', has: typeof RTCPeerConnection }, '*')" + e);
  add(s + "const f = document.createElement('iframe'); f.srcdoc = '<' + 'script>parent.parent.postMessage({ seal: \\"window in a window by script\\", has: typeof RTCPeerConnection }, \\"*\\")<' + '/script>'; document.documentElement.append(f)" + e);
})();`;
const enc = (s) => new TextEncoder().encode(s);
const api = webxdcScript({ selfAddr: 'a', selfName: 'b', isAppSender: false });
writeFileSync(join(out, 'bundle.txt'), bundleXdc(new Map([['index.html', enc(index)], ['app.js', enc(app)]]), api));
writeFileSync(join(out, 'index.html'), '<!doctype html><meta charset="utf-8" /><body><script src="seal.js"></script></body>');
writeFileSync(join(out, 'seal.js'), `
const tell = (name, has) => fetch('/said?' + encodeURIComponent(JSON.stringify([name, has])));
const hear = (frame, fn) => addEventListener('message', (e) => { if (e.source === frame.contentWindow) fn(e.data); });
(async () => {
    await tell('this page', typeof RTCPeerConnection);
    const doc = await (await fetch('/bundle.txt')).text();
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
    hear(f, (m) => (m.xdcLoader ? f.contentWindow.postMessage({ xdcDocument: doc }, '*') : m.seal && tell(m.seal, m.has)));
    f.src = '/xdc-frame.html';
    document.body.append(f);
})();
`);
