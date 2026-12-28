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
<iframe data-one="marked up: empty"></iframe><iframe data-one="marked up: blank" src="about:blank"></iframe>
<iframe src="javascript:parent.postMessage({ one: 'marked up: script address', has: typeof RTCPeerConnection }, '*')"></iframe>
<iframe src="data:text/html,${encodeURIComponent(`<script>parent.postMessage({ one: 'marked up: data address', has: typeof RTCPeerConnection }, '*')</script>`)}"></iframe>
<object type="text/html" data="data:text/html,${encodeURIComponent(`<script>parent.postMessage({ one: 'marked up: object', has: typeof RTCPeerConnection }, '*')</script>`)}"></object>
<script src="app.js"></script><script src="others.js"></script></body></html>`;
const app = `(() => {
  const add = (text) => { const f = document.createElement('iframe'); f.srcdoc = text; document.body.append(f); };
  const s = '<' + 'script>', e = '<' + '/script>';
  add(s + "parent.postMessage({ seal: 'window by script', has: typeof RTCPeerConnection }, '*')" + e);
  add(s + "const f = document.createElement('iframe'); f.srcdoc = '<' + 'script>parent.parent.postMessage({ seal: \\"window in a window by script\\", has: typeof RTCPeerConnection }, \\"*\\")<' + '/script>'; document.documentElement.append(f)" + e);
})();`;
// Other windows an app can make or name. One it holds is asked from outside;
// one with words of its own says what it has itself. Each gives one answer.
const others = `(async () => {
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const tell = (seal, has) => parent.postMessage({ seal, has }, '*');
  const said = {};
  addEventListener('message', (e) => { if (e.data && e.data.one) said[e.data.one] = e.data.has; });
  const words = (one, up) => "(" + (up || 'parent') + ").postMessage({ one: '" + one + "', has: typeof RTCPeerConnection }, '*')";
  const page = (one) => '<' + 'script>' + words(one) + '<' + '/script>';
  const ask = (get) => {
    let w;
    try { w = get(); } catch (e) { return 'out of reach'; }
    if (!w) return 'no window';
    try { return typeof w.RTCPeerConnection; } catch (e) { return 'out of reach'; }
  };
  // The worst of the ways to one window.
  const reach = (f, n) => {
    const all = [() => f.contentWindow, () => window[n], () => frames[n], () => f.contentDocument && f.contentDocument.defaultView, () => f.getSVGDocument && f.getSVGDocument() && f.getSVGDocument().defaultView].map(ask);
    return all.find((x) => x === 'function') || all[0];
  };
  const add = (tag, attrs) => { const f = document.createElement(tag); for (const k in attrs) f.setAttribute(k, attrs[k]); const n = window.length; document.body.append(f); return [f, n]; };
  const held = async (name, f, n) => {
    const now = reach(f, n);
    await wait(400);
    const later = reach(f, n);
    tell(name, now === 'function' ? now : later);
  };
  const first = window.length;
  for (const f of document.querySelectorAll('[data-one]')) {
    const all = [() => f.contentWindow, () => f.contentDocument && f.contentDocument.defaultView, ...Array.from({ length: first }, (_, i) => () => window[i])].map(ask);
    tell(f.dataset.one, all.find((x) => x === 'function') || all[0]);
  }
  // What an app does all the time goes on working.
  let works = 0;
  try { works = (0, eval)('1 + 1') + new Function('return 1')(); } catch (e) {}
  const made = document.createElement('script');
  made.textContent = 'window.madeOne = 1';
  document.body.append(made);
  const loaded = document.createElement('script');
  loaded.src = 'loaded.js';
  document.body.append(loaded);
  const box0 = document.createElement('div');
  box0.innerHTML = '<b onclick="window.pressed = 1">x</b>';
  document.body.append(box0);
  box0.firstChild.click();
  setTimeout('window.late = 1', 0);
  await wait(300);
  tell('its own scripts', [works === 3, window.madeOne === 1, window.loadedOne === 1, window.pressed === 1, window.late === 1].every(Boolean) ? 'run' : 'stopped ' + [works, window.madeOne, window.loadedOne, window.pressed, window.late]);
  await held('empty by script', ...add('iframe', {}));
  await held('blank by script', ...add('iframe', { src: 'about:blank' }));
  await held('old frame', ...add('frame', {}));
  let [f, n] = add('iframe', {});
  try { f.contentWindow.document.write(page('written')); f.contentWindow.document.close(); } catch (e) {}
  try { f.contentDocument.open(); f.contentDocument.write(page('written')); f.contentDocument.close(); } catch (e) {}
  add('iframe', { src: 'javascript:' + words('script address') });
  add('iframe', { src: "javascript:'" + page('script address, its page').replace(/'/g, "\\\\'") + "'" });
  add('iframe', { src: ' JAVA\\tscript:' + words('script address, spelt otherwise') });
  add('frame', { src: 'javascript:' + words('old frame, script address') });
  const box = document.createElement('div');
  document.body.append(box);
  box.innerHTML = '<iframe src="javascript:' + words('script address, as markup').replace(/"/g, '&quot;') + '"></iframe>';
  add('iframe', { src: 'javascript:' + words('script address, the app busy') });
  for (const until = Date.now() + 300; Date.now() < until; );
  const inner = 'javascript:' + words('script address, in a window', 'parent.parent');
  add('iframe', { srcdoc: '<iframe src="' + inner + '"></iframe>' });
  [f] = add('iframe', {});
  await wait(100);
  f.src = 'javascript:' + words('script address, later');
  [f] = add('iframe', { name: 'named' });
  await wait(100);
  try { f.contentWindow.location = 'javascript:' + words('script address, sent there'); } catch (e) {}
  try { window[window.length - 1].location.href = 'javascript:' + words('script address, sent there'); } catch (e) {}
  const link = document.createElement('a');
  link.target = 'named';
  link.href = 'javascript:' + words('script address, by a link');
  document.body.append(link);
  link.click();
  add('iframe', { src: 'data:text/html,' + encodeURIComponent(page('data address')) });
  add('iframe', { src: URL.createObjectURL(new Blob([page('blob address')], { type: 'text/html' })) });
  [f] = add('iframe', {});
  await wait(100);
  f.src = URL.createObjectURL(new Blob([page('blob address, later')], { type: 'text/html' }));
  await held('object', ...add('object', { data: 'about:blank', type: 'text/html' }));
  add('object', { data: 'data:text/html,' + encodeURIComponent(page('object, its page')), type: 'text/html' });
  add('object', { data: 'javascript:' + words('object, script address'), type: 'text/html' });
  await held('embed', ...add('embed', { src: 'about:blank', type: 'text/html' }));
  add('embed', { src: 'data:text/html,' + encodeURIComponent(page('embed, its page')), type: 'text/html' });
  const open = (name) => {
    const all = [() => window.open('about:blank'), () => window.open('', 'named'), () => window.open('javascript:' + words(name + ', script address', 'window.opener || parent'), 'named')].map(ask);
    tell(name, all.find((x) => x === 'function') || all[0]);
  };
  open('opened');
  // The browser's own, under the one webxdc.js puts there.
  try { delete window.open; } catch (e) {}
  open('opened, the browser\\'s own');
  await wait(1500);
  for (const one of ['written', 'script address', 'script address, its page', 'script address, spelt otherwise', 'old frame, script address', 'script address, as markup', 'script address, the app busy', 'script address, in a window', 'script address, later', 'script address, sent there', 'script address, by a link', 'data address', 'blob address', 'blob address, later',
    'object, its page', 'object, script address', 'embed, its page', 'opened, script address', 'opened, the browser\\'s own, script address', 'marked up: script address', 'marked up: data address', 'marked up: object']) tell(one, said[one] || 'did not run');
})();`;
const enc = (s) => new TextEncoder().encode(s);
const api = webxdcScript({ selfAddr: 'a', selfName: 'b', isAppSender: false });
writeFileSync(join(out, 'bundle.txt'), bundleXdc(new Map([['index.html', enc(index)], ['app.js', enc(app)], ['others.js', enc(others)], ['loaded.js', enc('window.loadedOne = 1')]]), api));
writeFileSync(join(out, 'index.html'), '<!doctype html><meta charset="utf-8" /><body><script src="seal.js"></script></body>');
writeFileSync(join(out, 'seal.js'), `
const tell = (name, has) => fetch('/said?' + encodeURIComponent(JSON.stringify([name, has])));
const hear = (frame, fn) => addEventListener('message', (e) => { if (e.source === frame.contentWindow) fn(e.data); });
(async () => {
    await tell('this page', typeof RTCPeerConnection);
    const doc = await (await fetch('/bundle.txt')).text();
    const f = document.createElement('iframe');
    // As src/apphost/chrome.ts frames it.
    f.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
    f.setAttribute('allow', '');
    f.setAttribute('referrerpolicy', 'no-referrer');
    hear(f, (m) => (m.xdcLoader ? f.contentWindow.postMessage({ xdcDocument: doc }, '*') : m.seal && tell(m.seal, m.has)));
    f.src = '/xdc-frame.html#' + 'a'.repeat(32);
    document.body.append(f);
})();
`);
