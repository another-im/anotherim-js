import type { Attachment } from './model.js';
import { readZip, type Inflate } from './zip.js';

/*
 * XEP-0491 WebXDC on the page's side (WEBXDC.md §4): recognising an app
 * attachment, reading what a `.xdc` says about itself, and turning it into
 * something a browser can run in a frame of its own.
 *
 * The frame is the hard part. A web page has one origin, and an app must not
 * have it: it would read this client's storage and talk to its worker. The
 * one way to another origin without a server of one's own is a sandboxed
 * document -- and a sandboxed document with an opaque origin is served by no
 * service worker and inherits the parent's Content-Security-Policy when it
 * comes from a blob: or data: URL. So the app is *bundled*: index.html with
 * every file it names inlined (scripts, styles, images as data: URIs), the
 * webxdc API inlined first, and `fetch`/`XMLHttpRequest` patched to answer
 * from the same bundle -- one document, served by the service worker under
 * this origin's `xdc/<id>/index.html` with a response CSP of its own that
 * sandboxes it (`sandbox allow-scripts …`, no `allow-same-origin`) and lets
 * it connect to nothing. The desktop shell has a scheme handler instead
 * (src-tauri/src/webxdc.rs) and serves the files as they are from an origin
 * per app instance (`webxdc://<id>.localhost/`), with the same sandbox
 * directive and the same API script; the bundle is the browser's answer to
 * having no server. Either way the frame element carries the sandbox as an
 * attribute too (`FRAME_SANDBOX`), and the app's storage is never the
 * engine's: the API stands a Storage in and the host keeps its contents,
 * keyed by account, chat and instance, so what one app persists no other
 * app can read whatever origin an engine gives the frame.
 *
 * The API talks to the host over postMessage: the frame has no other way out.
 */

export const WEBXDC_MIME = 'application/webxdc+zip';

/** An attachment that is a WebXDC app: tacky marked it with its instance id. */
export function isWebxdc(a: Pick<Attachment, 'webxdc' | 'mime' | 'name'>): boolean {
    return !!a.webxdc || a.mime === WEBXDC_MIME || /\.xdc$/i.test(a.name ?? '');
}

export interface XdcManifest {
    name: string;
    source_code_url: string;
}

export interface Xdc {
    files: Map<string, Uint8Array>;
    manifest: XdcManifest;
    /** `icon.png` or `icon.jpg` as a data: URI, '' when the app has none. */
    icon: string;
    hasIndex: boolean;
}

/**
 * The subset of TOML a manifest.toml uses: `key = "string"` at the top
 * level; the first table header ends the top level (webxdc.tcl's reader).
 */
export function parseToml(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        if (line.startsWith('[')) break;
        const m = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
        if (!m) continue;
        const rest = m[2]!.trim();
        let val: string | null = null;
        const basic = /^"((?:[^"\\]|\\.)*)"/.exec(rest);
        const literal = /^'([^']*)'/.exec(rest);
        const bool = /^(true|false)\b/.exec(rest);
        if (basic) {
            val = basic[1]!.replace(/\\(["\\nrt])/g, (_, c: string) =>
                c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c,
            );
        } else if (literal) val = literal[1]!;
        else if (bool) val = bool[1]!;
        if (val !== null) out[m[1]!] = val;
    }
    return out;
}

function toBase64(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
}

/** The bytes of a `.xdc`, read: every file, the manifest, the icon. */
export async function readXdc(bytes: Uint8Array, inflate?: Inflate): Promise<Xdc> {
    const files = new Map<string, Uint8Array>();
    for (const e of readZip(bytes, inflate)) {
        files.set(e.name.replace(/^\/+/, ''), await e.read());
    }
    const manifestText = files.get('manifest.toml');
    const manifest = manifestText ? parseToml(new TextDecoder().decode(manifestText)) : {};
    let icon = '';
    for (const [name, mime] of [
        ['icon.png', 'image/png'],
        ['icon.jpg', 'image/jpeg'],
    ] as const) {
        const b = files.get(name);
        if (b && b.length <= 512 * 1024) {
            icon = `data:${mime};base64,${toBase64(b)}`;
            break;
        }
    }
    return {
        files,
        manifest: { name: manifest.name ?? '', source_code_url: manifest.source_code_url ?? '' },
        icon,
        hasIndex: files.has('index.html'),
    };
}

/** The media type a file inside the app is served as, by its extension. */
export function mimeOf(name: string): string {
    const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
    const known: Record<string, string> = {
        html: 'text/html',
        htm: 'text/html',
        js: 'text/javascript',
        mjs: 'text/javascript',
        css: 'text/css',
        json: 'application/json',
        map: 'application/json',
        wasm: 'application/wasm',
        svg: 'image/svg+xml',
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
        ico: 'image/x-icon',
        mp3: 'audio/mpeg',
        ogg: 'audio/ogg',
        oga: 'audio/ogg',
        opus: 'audio/ogg',
        wav: 'audio/wav',
        mp4: 'video/mp4',
        webm: 'video/webm',
        woff: 'font/woff',
        woff2: 'font/woff2',
        ttf: 'font/ttf',
        otf: 'font/otf',
        txt: 'text/plain',
        md: 'text/markdown',
        xml: 'application/xml',
    };
    return known[ext] ?? 'application/octet-stream';
}

/**
 * A path inside the app as the archive names it, resolved from `base` (the
 * directory of the file naming it); null for a URL that leaves the app.
 */
export function resolveInApp(ref: string, base = ''): string | null {
    const trimmed = ref.trim();
    if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith('//') || trimmed.startsWith('#')) {
        return null;
    }
    const path = trimmed.split(/[?#]/)[0]!;
    const parts = (path.startsWith('/') ? [] : base.split('/').filter(Boolean)).concat(path.split('/'));
    const out: string[] = [];
    for (const p of parts) {
        if (!p || p === '.') continue;
        if (p === '..') {
            if (!out.length) return null;
            out.pop();
        } else out.push(p);
    }
    return out.join('/');
}

/**
 * The webxdc API a frame runs, over postMessage to its host. Served under
 * `webxdc.js` by every host of ours (inlined into the browser's bundle,
 * handed to the desktop shell's scheme handler), so an app finds it where
 * the WebXDC spec says it will.
 *
 * The protocol, frame → host (`{webxdc: kind, ...}`): `ready`;
 * `listen {serial}`; `sendUpdate {update}`; `sendToChat {text, name,
 * base64}`; `storage {data}` (the localStorage shim's contents; the shim
 * always stands in, the frame's origin being opaque or, at best, not one
 * the host wants state kept under). Host → frame: `init
 * {selfAddr, selfName, storage}`; `updates {list, max_serial}`; `error
 * {message}`.
 */
/**
 * What an app's frame may do (WEBXDC.md §4): scripts, forms and modal
 * dialogs, and nothing that would give it an origin, a popup or a
 * navigation of the top page. Stated as the frame element's `sandbox`
 * attribute and as the `sandbox` directive of every host's response policy.
 */
export const FRAME_SANDBOX = 'allow-scripts allow-forms allow-modals';

export const WEBXDC_API = String.raw`(function () {
  'use strict';
  var host = window.parent;
  var listener = null;
  var known = 0;
  var pendingFirst = null;
  var initResolve = null;
  var init = new Promise(function (res) { initResolve = res; });
  var self = { addr: '', name: '' };
  function post(msg) { host.postMessage(msg, '*'); }
  function parsePayload(text) {
    if (text === '' || text === undefined || text === null) return null;
    try { return JSON.parse(text); } catch (e) { return text; }
  }
  function deliver(u) {
    known = Math.max(known, u.serial);
    if (!listener) return;
    var out = { payload: parsePayload(u.payload), serial: u.serial, max_serial: u.max_serial };
    if (u.info) out.info = u.info;
    if (u.document) out.document = u.document;
    if (u.summary) out.summary = u.summary;
    try { listener(out); } catch (e) { console.error('webxdc listener failed', e); }
  }
  // Storage: a Storage-shaped object stands in for the engine's, always,
  // and its contents ride to the host, which keeps them per instance. A
  // sandboxed document has no origin to keep any under; a document the
  // engine did give an origin would keep it where the host cannot see it
  // and, were that origin ever shared, where another app could.
  var memory = {};
  var save = function () { post({ webxdc: 'storage', data: memory }); };
  var shim = {
    get length() { return Object.keys(memory).length; },
    key: function (i) { return Object.keys(memory)[i] === undefined ? null : Object.keys(memory)[i]; },
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(memory, k) ? memory[k] : null; },
    setItem: function (k, v) { memory[String(k)] = String(v); save(); },
    removeItem: function (k) { delete memory[k]; save(); },
    clear: function () { memory = {}; save(); }
  };
  try { Object.defineProperty(window, 'localStorage', { value: shim, configurable: true }); } catch (e) {}
  try { Object.defineProperty(window, 'sessionStorage', { value: shim, configurable: true }); } catch (e) {}
  window.addEventListener('message', function (ev) {
    if (ev.source !== host || !ev.data || typeof ev.data !== 'object') return;
    var m = ev.data;
    if (m.webxdc === 'init') {
      self.addr = m.selfAddr || ''; self.name = m.selfName || '';
      if (m.storage && typeof m.storage === 'object') memory = m.storage;
      if (initResolve) { initResolve(); initResolve = null; }
    } else if (m.webxdc === 'updates') {
      (m.list || []).forEach(deliver);
      if (pendingFirst) { pendingFirst(); pendingFirst = null; }
    } else if (m.webxdc === 'error') {
      console.error('webxdc host:', m.message);
    }
  });
  function toBase64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { rej(r.error); };
      r.readAsDataURL(blob);
    });
  }
  window.webxdc = {
    get selfAddr() { return self.addr; },
    get selfName() { return self.name; },
    sendUpdateInterval: 1000,
    sendUpdateMaxSize: 128000,
    sendUpdate: function (update, descr) {
      var body = { payload: update.payload === undefined ? null : update.payload };
      if (update.info) body.info = String(update.info);
      if (update.document) body.document = String(update.document);
      if (update.summary) body.summary = String(update.summary);
      post({ webxdc: 'sendUpdate', update: body });
    },
    setUpdateListener: function (cb, serial) {
      listener = cb;
      known = serial || 0;
      return init.then(function () {
        return new Promise(function (res) { pendingFirst = res; post({ webxdc: 'listen', serial: known }); });
      });
    },
    getAllUpdates: function () { return Promise.resolve([]); },
    sendToChat: function (message) {
      message = message || {};
      var out = { text: message.text ? String(message.text) : '' };
      var f = message.file;
      var ready = Promise.resolve();
      if (f) {
        if (!f.name) return Promise.reject(new Error('file.name is required'));
        out.name = String(f.name);
        if (f.blob) ready = toBase64(f.blob).then(function (b) { out.base64 = b; });
        else if (f.base64) out.base64 = String(f.base64);
        else if (f.plainText !== undefined) out.base64 = btoa(unescape(encodeURIComponent(String(f.plainText))));
        else return Promise.reject(new Error('file needs blob, base64 or plainText'));
      } else if (!out.text) {
        return Promise.reject(new Error('nothing to send'));
      }
      return ready.then(function () { post({ webxdc: 'sendToChat', text: out.text, name: out.name || '', base64: out.base64 || '' }); });
    },
    importFiles: function (filter) {
      filter = filter || {};
      return new Promise(function (res) {
        var input = document.createElement('input');
        input.type = 'file';
        if (filter.multiple) input.multiple = true;
        var accept = [].concat(filter.extensions || [], filter.mimeTypes || []);
        if (accept.length) input.accept = accept.join(',');
        input.style.display = 'none';
        input.onchange = function () { res(Array.prototype.slice.call(input.files)); input.remove(); };
        document.body.appendChild(input);
        input.click();
      });
    }
  };
  // A link out of the app is the host's to open, after asking: the sandbox
  // cannot leave, and a page it navigated itself to would.
  function external(href) {
    return /^[a-z][a-z0-9+.-]*:/i.test(href) && !/^(data|blob|about|javascript):/i.test(href);
  }
  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (!external(href)) return;
    ev.preventDefault();
    post({ webxdc: 'openLink', url: a.href });
  }, true);
  window.open = function (url) { if (url && external(String(url))) post({ webxdc: 'openLink', url: String(url) }); return null; };
  post({ webxdc: 'ready' });
})();
`;

/**
 * The response policy of the browser's bundle: a sandbox with scripts and
 * nothing that reaches out. Inline everything, because everything is inline;
 * data: and blob: for what the app draws itself; connect-src 'none', so the
 * patched fetch below is the only fetch that works.
 */
export const BUNDLE_CSP =
    "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' data: blob:; " +
    "style-src 'unsafe-inline' data:; img-src data: blob:; media-src data: blob:; font-src data:; " +
    "connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; " +
    `sandbox ${FRAME_SANDBOX}`;

/**
 * The instance an app url names, or null for a url that is not one of a
 * host's: `xdc/<id>/index.html` under the page (the browser),
 * `webxdc://<id>.localhost/…` (the shell), `http://webxdc.<id>.localhost/…`
 * (the shell on Windows and Android). What the controller checks a mount
 * against before the frame loads it: the frame's origin must be this
 * instance's and nobody else's.
 */
export function appIdOf(url: string): string | null {
    const shell = /^(?:webxdc:\/\/|https?:\/\/webxdc\.)([a-z0-9-]+)\.localhost(?:\/|$)/i.exec(url);
    if (shell) return shell[1]!.toLowerCase();
    const page = /(?:^|\/)xdc\/([A-Za-z0-9-]+)\/index\.html(?:[?#]|$)/.exec(url);
    return page ? page[1]! : null;
}

const dataUri = (bytes: Uint8Array, mime: string) => `data:${mime};base64,${toBase64(bytes)}`;

/**
 * Rewrite one CSS text: every `url(...)` that names a file of the app
 * becomes that file as a data: URI.
 */
function inlineCss(css: string, base: string, files: Map<string, Uint8Array>): string {
    return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (whole, q: string, ref: string) => {
        const rel = resolveInApp(ref, base);
        const bytes = rel ? files.get(rel) : undefined;
        if (!bytes || !rel) return whole;
        return `url(${q}${dataUri(bytes, mimeOf(rel))}${q})`;
    });
}

const escapeScript = (s: string) => s.replace(/<\/script/gi, '<\\/script');

/**
 * index.html as one self-contained document: the API script first, then
 * the page with its `<script src>`, `<link rel=stylesheet>` and every
 * `src=`/`href=` that names a file of the app inlined, and the virtual
 * filesystem the patched `fetch` answers from. What cannot be inlined -- an
 * ES module importing a sibling, a Worker -- stays as it was and fails
 * inside the sandbox, visibly, in the app's own console.
 */
export function bundleXdc(xdc: Xdc, api: string = WEBXDC_API): string {
    const files = xdc.files;
    const index = files.get('index.html');
    if (!index) throw new Error('the app has no index.html');
    let html = new TextDecoder().decode(index);
    const fileOf = (ref: string, base = ''): [string, Uint8Array] | null => {
        const rel = resolveInApp(ref, base);
        const bytes = rel ? files.get(rel) : undefined;
        return rel && bytes ? [rel, bytes] : null;
    };
    // The app's own webxdc.js, wherever it thought it was: ours.
    html = html.replace(/<script\b([^>]*)\ssrc\s*=\s*(['"])([^'"]*webxdc\.js)\2([^>]*)>\s*<\/script>/gi, () =>
        `<script>${escapeScript(api)}</script>`,
    );
    // Other scripts, by source.
    html = html.replace(/<script\b([^>]*)\ssrc\s*=\s*(['"])([^'"]+)\2([^>]*)>\s*<\/script>/gi, (whole, pre: string, _q, ref: string, post: string) => {
        const f = fileOf(ref);
        if (!f) return whole;
        const attrs = (pre + ' ' + post).replace(/\s(crossorigin|integrity)(=(['"])[^'"]*\3)?/gi, '').trim();
        return `<script${attrs ? ' ' + attrs : ''}>${escapeScript(new TextDecoder().decode(f[1]))}</script>`;
    });
    // Stylesheets, with their own url() references resolved from their directory.
    html = html.replace(/<link\b([^>]*)>/gi, (whole, attrs: string) => {
        if (!/rel\s*=\s*(['"])?stylesheet/i.test(attrs)) return whole;
        const m = /\shref\s*=\s*(['"])([^'"]+)\1/i.exec(attrs);
        const f = m ? fileOf(m[2]!) : null;
        if (!f) return whole;
        const dir = f[0].includes('/') ? f[0].slice(0, f[0].lastIndexOf('/')) : '';
        return `<style>${inlineCss(new TextDecoder().decode(f[1]), dir, files)}</style>`;
    });
    // Inline styles' url() too.
    html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (whole, css: string) => whole.replace(css, inlineCss(css, '', files)));
    // Everything else that points at a file: images, media, sources,
    // icons, in-app links. `href` of an anchor to another page of the app
    // becomes that page as a data: document (the sandbox keeps it).
    html = html.replace(/\s(src|href|poster)\s*=\s*(['"])([^'"]+)\2/gi, (whole, attr: string, q: string, ref: string) => {
        if (ref.startsWith('data:') || ref.startsWith('blob:')) return whole;
        const f = fileOf(ref);
        if (!f) return whole;
        return ` ${attr}=${q}${dataUri(f[1], mimeOf(f[0]))}${q}`;
    });
    // The API where the page never asked for it (a page without a
    // <script src="webxdc.js">), plus the virtual filesystem: every file the
    // app may fetch(), as base64, and fetch/XHR taught to answer from it.
    const vfs: Record<string, string> = {};
    for (const [name, bytes] of files) {
        if (name === 'index.html' || bytes.length > 4 * 1024 * 1024) continue;
        vfs[name] = toBase64(bytes);
    }
    const head =
        `<script>${escapeScript(api)}</script>` +
        `<script>${escapeScript(vfsShim(JSON.stringify(vfs)))}</script>`;
    if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (m) => m + head);
    else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
    else html = head + html;
    return html;
}

/** `fetch`, `XMLHttpRequest` and `Response` for app-relative paths, out of the bundle. */
function vfsShim(vfsJson: string): string {
    return String.raw`(function () {
  var VFS = ${vfsJson};
  var MIMES = ${JSON.stringify(Object.fromEntries(
      ['html', 'js', 'mjs', 'css', 'json', 'wasm', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'mp3', 'ogg', 'wav', 'mp4', 'webm', 'woff', 'woff2', 'ttf', 'txt', 'xml'].map((e) => [e, mimeOf('x.' + e)]),
  ))};
  function rel(url) {
    var s = String(url);
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.indexOf('//') === 0) return null;
    s = s.split(/[?#]/)[0].replace(/^\.?\//, '');
    var out = [];
    s.split('/').forEach(function (p) { if (!p || p === '.') return; if (p === '..') out.pop(); else out.push(p); });
    return out.join('/');
  }
  function bytes(b64) {
    var bin = atob(b64), arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }
  function mime(name) { var m = /\.([a-z0-9]+)$/i.exec(name); return (m && MIMES[m[1].toLowerCase()]) || 'application/octet-stream'; }
  var realFetch = window.fetch;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var r = rel(url);
    if (r !== null && Object.prototype.hasOwnProperty.call(VFS, r)) {
      return Promise.resolve(new Response(bytes(VFS[r]), { status: 200, headers: { 'Content-Type': mime(r) } }));
    }
    if (r !== null) return Promise.resolve(new Response('', { status: 404 }));
    return realFetch ? realFetch.call(window, input, init) : Promise.reject(new Error('no network in a webxdc app'));
  };
  var RealXHR = window.XMLHttpRequest;
  if (RealXHR) {
    var open = RealXHR.prototype.open, send = RealXHR.prototype.send;
    RealXHR.prototype.open = function (method, url) { this.__vfs = rel(url); return open.apply(this, arguments); };
    RealXHR.prototype.send = function (body) {
      var self = this, r = this.__vfs;
      if (r === null || r === undefined) return send.apply(this, arguments);
      var has = Object.prototype.hasOwnProperty.call(VFS, r);
      var text = has ? new TextDecoder().decode(bytes(VFS[r])) : '';
      Object.defineProperty(self, 'readyState', { value: 4, configurable: true });
      Object.defineProperty(self, 'status', { value: has ? 200 : 404, configurable: true });
      Object.defineProperty(self, 'responseText', { value: text, configurable: true });
      Object.defineProperty(self, 'response', { value: self.responseType === 'arraybuffer' && has ? bytes(VFS[r]).buffer : text, configurable: true });
      setTimeout(function () {
        if (typeof self.onreadystatechange === 'function') self.onreadystatechange(new Event('readystatechange'));
        if (typeof self.onload === 'function') self.onload(new Event('load'));
        self.dispatchEvent(new Event('load'));
        self.dispatchEvent(new Event('loadend'));
      }, 0);
    };
  }
})();
`;
}
