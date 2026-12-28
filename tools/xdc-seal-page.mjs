#!/usr/bin/env node
// The page tools/xdc-seal.py opens (`make xdc-seal`): the UI's own loader,
// relay and worker files, and an app each of whose windows says what it has,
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
for (const f of ['xdc-app', 'xdc-relay.html', 'xdc-relay.js', 'xdc-frame.html']) cpSync(join(ui, 'public', f), join(out, f), { recursive: true });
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
writeFileSync(join(out, 'files.json'), JSON.stringify([['index.html', 'text/html', index], ['app.js', 'text/javascript', app], ['webxdc.js', 'text/javascript', api]]));
writeFileSync(join(out, 'index.html'), '<!doctype html><meta charset="utf-8" /><body><script src="seal.js"></script></body>');
writeFileSync(join(out, 'seal.js'), `
const tell = (mode, name, has) => fetch('/said?' + encodeURIComponent(JSON.stringify([mode, name, has])));
const hear = (frame, fn) => addEventListener('message', (e) => { if (e.source === frame.contentWindow) fn(e.data); });
function relay(boot, fn) {
    const f = document.createElement('iframe');
    const post = (m) => f.contentWindow.postMessage(m, location.origin);
    hear(f, (m) => (m.xdcRelay === 'ready' ? post({ xdcRelay: 'open', origin: 'http://' + 'a'.repeat(32) + '.apps.localhost:' + location.port, boot }) : fn(m.data, (data) => post({ xdcRelay: 'to', data }))));
    f.src = '/xdc-relay.html';
    document.body.append(f);
}
(async () => {
    await tell('control', 'this page', typeof RTCPeerConnection);
    const doc = await (await fetch('/bundle.txt')).text();
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
    hear(f, (m) => (m.xdcLoader ? f.contentWindow.postMessage({ xdcDocument: doc }, '*') : m.seal && tell('one document', m.seal, m.has)));
    f.src = '/xdc-frame.html';
    document.body.append(f);
    const files = (await (await fetch('/files.json')).json()).map(([name, mime, text]) => ({ name, mime, bytes: new TextEncoder().encode(text) }));
    relay(true, (m, to) => {
        if (m.xdcBoot === 'ready') to({ xdcBoot: 'install', files });
        else if (m.xdcBoot === 'done') relay(false, (d) => d.seal && tell('own origin', d.seal, d.has));
        else tell('own origin', 'install', m.error);
    });
})();
`);
