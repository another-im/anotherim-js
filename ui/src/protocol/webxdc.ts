import type { Attachment, Message } from './model.js';

/*
 * XEP-0491 WebXDC on the page's side (docs/webxdc.md): which attachment is
 * an app, the limits a host keeps, the instance id an app runs under, and
 * the two documents the host makes for a frame -- `webxdc.js`, the API an
 * app finds beside its index.html, and, for a browser tab only, the app
 * folded into one document (`bundleXdc`).
 *
 * The archive itself is libtacky's (`webxdc describe`, `webxdc file`): its
 * reader is the bounded one, and the page never unpacks a zip.
 */

export const WEBXDC_MIME = 'application/webxdc+zip';

/** The most an update's payload may be, serialised (the spec's `sendUpdateMaxSize`, libtacky's cap). */
export const MAX_PAYLOAD = 128_000;
/** The most one realtime message may carry (webxdc spec: 128000 bytes). */
export const MAX_REALTIME = 128_000;
/** What an app is told to keep between its updates (`sendUpdateInterval`, ms). */
export const SEND_UPDATE_INTERVAL = 10_000;
/** The words an update may carry beside its payload, in characters: longer ones are cut. */
export const MAX_INFO = 1_000;
export const MAX_DOCUMENT = 200;
export const MAX_SUMMARY = 500;
/** Where in the app an update leads (`href`), in characters: a longer one is no place at all (libtacky's bound). */
export const MAX_HREF = 2_048;
/** An update's `notify`: the dictionary as JSON text (libtacky's bound), and one text of it, in characters. */
export const MAX_NOTIFY = 16_384;
export const MAX_NOTICE = 200;
/** What `sendToChat` may put into the composer: its words, and a file's bytes. */
export const MAX_CHAT_TEXT = 16_000;
export const MAX_CHAT_FILE = 16 * 1024 * 1024;
/** The most of an app the host reads out of libtacky to run it: files and bytes. */
export const MAX_APP_FILES = 2_000;
export const MAX_APP_BYTES = 64 * 1024 * 1024;
/** What a browser tab keeps of an app's localStorage, per instance (serialised). */
export const MAX_STORAGE = 512 * 1024;

/**
 * Whether an attachment of a message is an app: a `.xdc` (by type or name)
 * on a message that carries the thread the instance is named by. A `.xdc`
 * without a thread is a file like any other: nothing to run it against.
 */
export function isWebxdc(m: Pick<Message, 'thread'> | null | undefined, a: Pick<Attachment, 'mime' | 'name'>): boolean {
    if (!m?.thread) return false;
    return isXdcFile(a);
}

/**
 * Whether a file is a .xdc (by type or name), in a thread or not. One
 * shared as a plain file is never handed to another app to open: it is
 * offered to the saved apps instead (chat-actions.ts `openOrSave`).
 */
export function isXdcFile(a: { mime?: string; name?: string }): boolean {
    return a.mime === WEBXDC_MIME || /\.xdc$/i.test(a.name ?? '');
}

/** The chat as the webxdc events name it, for comparing: a room's `?join` dropped. */
export function chatKey(jid: string): string {
    return jid.replace(/\?join$/, '');
}

/**
 * The instance an app runs under on this device: the first 32 hex digits
 * of SHA-256 over `acc|chat|app_id`, so the origin (and the storage behind
 * it) is one per app in one chat of one account, and the same each time.
 */
export async function instanceId(acc: string, chat: string, appId: string): Promise<string> {
    const bytes = new TextEncoder().encode(`${acc}|${chatKey(chat)}|${appId}`);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    let hex = '';
    for (const b of digest) hex += b.toString(16).padStart(2, '0');
    return hex.slice(0, 32);
}

/** An instance id as `instanceId` makes it. */
export function isInstance(id: string): boolean {
    return /^[0-9a-f]{32}$/.test(id);
}

/**
 * The instance a frame address belongs to, or null for any other address:
 * the desktop shell's `webxdc://<id>.localhost/` (Windows:
 * `http://webxdc.<id>.localhost/`), the Android shell's
 * `https://<id>.xdc.localhost/`, and a browser tab's loader page
 * `xdc-frame.html#<id>` beside the page (`XDC_FRAME_PAGE`; the id there is
 * of the one opening).
 */
export function frameInstance(url: string, page: string): string | null {
    let u: URL;
    try {
        u = new URL(url, page);
    } catch {
        return null;
    }
    const host = u.hostname.toLowerCase();
    let m: RegExpExecArray | null;
    if (u.protocol === 'webxdc:' && (m = /^([0-9a-f]{32})\.localhost$/.exec(host))) return m[1]!;
    if (u.protocol === 'http:' && (m = /^webxdc\.([0-9a-f]{32})\.localhost$/.exec(host))) return m[1]!;
    if (u.protocol === 'https:' && (m = /^([0-9a-f]{32})\.xdc\.localhost$/.exec(host))) return m[1]!;
    let base: URL;
    try {
        base = new URL(page);
    } catch {
        return null;
    }
    if (u.origin !== base.origin) return null;
    const dir = base.pathname.replace(/[^/]*$/, '');
    if (u.pathname !== `${dir}${XDC_FRAME_PAGE}` || u.search) return null;
    m = /^#([0-9a-f]{32})$/.exec(u.hash);
    return m ? m[1]! : null;
}

/**
 * A browser tab's frame (ui/public/xdc-frame.html): a loader the servers
 * answer with `XDC_FRAME_CSP`, into which the chrome writes the app's one
 * document (`bundleXdc`). A tab has no second origin and no service worker
 * reaches a sandboxed frame, so this is the one way to give the document a
 * policy of its own rather than the page's.
 */
export const XDC_FRAME_PAGE = 'xdc-frame.html';

/**
 * What an app's frame may do: scripts, forms and modal dialogs; no popup,
 * no navigation of the window around it. `allow-same-origin` is added only
 * where the frame's origin is a real one of its own (the shells), never
 * where it would be the page's.
 */
export const FRAME_SANDBOX = 'allow-scripts allow-forms allow-modals';

/**
 * The response policy every host gives an app's files (the de-facto webxdc
 * one, Delta Chat's and Cheogram's): its own files, inline code, data and
 * blob URLs, and nothing on the network.
 */
export const APP_CSP =
    "default-src 'self'; style-src 'self' 'unsafe-inline' blob:; font-src 'self' data: blob:; " +
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; connect-src 'self' data: blob:; " +
    "img-src 'self' data: blob:; media-src 'self' data: blob:; webrtc 'block'";

/**
 * The policy of a browser tab's single document (`bundleXdc`): the same,
 * with `'self'` gone (the page's origin is not the app's) and the sandbox in
 * the response itself, so the document is sandboxed whoever frames it.
 */
export const BUNDLE_CSP =
    "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' data: blob:; " +
    "style-src 'unsafe-inline' data: blob:; img-src data: blob:; media-src data: blob:; font-src data: blob:; " +
    "connect-src data: blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; webrtc 'block'; " +
    `sandbox ${FRAME_SANDBOX}`;

/**
 * The header the loader page is served with (tools/serve.py,
 * docker/web-image.nginx.conf, vite.config.ts and the smokes say the same):
 * the bundle's policy, framed by the site alone.
 */
export const XDC_FRAME_CSP = BUNDLE_CSP.replace('sandbox ', "frame-ancestors 'self'; sandbox ");

/** The media type a file of an app is served as, by its extension. */
export function mimeOf(name: string): string {
    const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
    return MIMES[ext] ?? 'application/octet-stream';
}

const MIMES: Record<string, string> = {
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
    toml: 'text/plain',
};

/**
 * A path inside the app as the archive names it, resolved from `base` (the
 * directory of the file naming it); null for a URL that leaves the app or
 * climbs out of it.
 */
export function resolveInApp(ref: string, base = ''): string | null {
    const trimmed = ref.trim();
    if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith('//') || trimmed.startsWith('#')) return null;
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
 * Where an app opened at an update's `href` starts, as a path under the
 * app's root: a file of the app (one of `files`, where they are given) with
 * its `?query` and `#hash`. '' (index.html) for none, and for anything that
 * is not a relative address inside the app. As libtacky takes it: nothing
 * absolute, no `..`, no blank, no longer than MAX_HREF.
 */
export function appHref(href: string, files?: ReadonlySet<string>): string {
    if (!href || href.length > MAX_HREF || /[\\\u0000-\u001f\u007f]/.test(href)) return '';
    const at = href.search(/[?#]/);
    const path = at < 0 ? href : href.slice(0, at);
    let file: string | null;
    try {
        file = path ? resolveInApp(decodeURIComponent(path)) : 'index.html';
    } catch {
        return '';
    }
    if (!file || (files && !files.has(file))) return '';
    const place = file.split('/').map(encodeURIComponent).join('/') + (at < 0 ? '' : href.slice(at).replace(/ /g, '%20'));
    return place.length <= MAX_HREF ? place : '';
}

/** What `webxdc.js` is made with: who we are in the chat, and for a browser tab the app's storage. */
export interface WebxdcScriptConfig {
    selfAddr: string;
    selfName: string;
    /** Whether this account sent the app. */
    isAppSender: boolean;
    /**
     * A browser tab's frame has no origin and so no storage: a stand-in
     * with these contents, its changes posted to the host. Absent where the
     * frame's origin is its own (the shells): the engine's storage is used.
     */
    storage?: Record<string, string>;
    /**
     * A browser tab's app: the `?query#hash` its index.html is to find in
     * its address, an update's `href`'s or a bare `#`. The shells' frames load the
     * address itself (the chrome's init).
     */
    start?: string;
    /**
     * The app's log is watched (Settings › Advanced › Enable logging):
     * its console, uncaught errors and rejections go to the chrome as
     * `console {level, text}`, at most CONSOLE_POSTS of them
     * (state/webapp-log.ts).
     */
    log?: boolean;
}

/** Console lines webxdc.js posts at most, then it stops (the page's budget counts the rest anyway). */
export const CONSOLE_POSTS = 300;

/**
 * `webxdc.js` for one instance: the API over postMessage to the window
 * around the frame (the host's chrome), with who we are written in, so
 * `selfAddr` and `selfName` are there the moment the script has run, as
 * the spec has them.
 *
 * Frame → chrome (`{webxdc: kind, ...}`): `listen {serial}`; `update
 * {payload, info, href, document, summary, notify}` (the payload already
 * JSON text, `notify` an object of texts by address);
 * `realtime-join`, `realtime-leave`, `realtime {data}` (a Uint8Array);
 * `send-to-chat {id, text, name, base64}`; `link {url}`; `storage {data}`;
 * `console {level, text}` (the config's `log` alone).
 * Chrome → frame: `updates {list, backlog}` (each `{serial, max_serial,
 * payload, info, href, document, summary}`, the payload JSON text); `realtime
 * {data}`; `sent {id, ok, error}`.
 */
export function webxdcScript(cfg: WebxdcScriptConfig): string {
    const config = JSON.stringify({
        selfAddr: cfg.selfAddr,
        selfName: cfg.selfName,
        isAppSender: cfg.isAppSender,
        storage: cfg.storage ?? null,
        start: cfg.start ?? '',
        log: cfg.log === true,
        consolePosts: CONSOLE_POSTS,
        maxPayload: MAX_PAYLOAD,
        maxRealtime: MAX_REALTIME,
        interval: SEND_UPDATE_INTERVAL,
    })
        // Inside a <script> of the browser's bundle: no `</script` and no
        // line separators JSON allows and old JavaScript does not.
        .replace(/</g, '\\u003c')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
    return `(${WEBXDC_API})(window, ${config});\n`;
}

/**
 * The body of `webxdc.js`: a function of the window and the configuration
 * (`webxdcScript`), written in the syntax every engine an app may meet runs.
 * Exported for the tests, which run it against a window of their own.
 */
export const WEBXDC_API = String.raw`function (window, cfg) {
  'use strict';
  var host = window.parent;
  // Before anything of the app reads its address. An engine that lets a
  // sandboxed document change no more than its fragment gets that much.
  if (cfg.start) {
    try { window.history.replaceState(null, '', cfg.start); } catch (e) {
      var hash = cfg.start.indexOf('#');
      try { if (hash >= 0) window.location.hash = cfg.start.slice(hash); } catch (e2) {}
    }
  }
  var document = window.document;
  function post(msg) { host.postMessage(msg, '*'); }
  var listener = null;
  var known = 0;
  var backlogDone = null;
  var channel = null;
  var sends = {};
  var sendSerial = 0;
  function parse(text) {
    if (typeof text !== 'string' || text === '') return null;
    try { return JSON.parse(text); } catch (e) { return null; }
  }
  function deliver(u) {
    if (!u || typeof u.serial !== 'number' || u.serial <= known) return;
    known = u.serial;
    if (!listener) return;
    var out = { payload: parse(u.payload), serial: u.serial, max_serial: u.max_serial };
    if (u.info) out.info = String(u.info);
    if (u.href) out.href = String(u.href);
    if (u.document) out.document = String(u.document);
    if (u.summary) out.summary = String(u.summary);
    try { listener(out); } catch (e) { console.error('webxdc: the update listener failed', e); }
  }
  window.addEventListener('message', function (ev) {
    if (ev.source !== host) return;
    var m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (m.webxdc === 'updates') {
      var list = Object.prototype.toString.call(m.list) === '[object Array]' ? m.list : [];
      for (var i = 0; i < list.length; i++) deliver(list[i]);
      if (m.backlog && backlogDone) { var done = backlogDone; backlogDone = null; done(); }
    } else if (m.webxdc === 'realtime') {
      if (channel && channel.cb && m.data && typeof m.data.length === 'number') {
        try { channel.cb(new Uint8Array(m.data)); } catch (e) { console.error('webxdc: the realtime listener failed', e); }
      }
    } else if (m.webxdc === 'sent') {
      var s = sends[m.id];
      if (!s) return;
      delete sends[m.id];
      if (m.ok) s.resolve(); else s.reject(new Error(String(m.error || 'not sent')));
    }
  });
  function byteLength(text) {
    var n = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }
  // The app's console for the app's log, while it is watched: each call
  // still said as before, its words posted to the chrome, bounded.
  if (cfg.log) {
    var posts = 0;
    var words = function (args) {
      var out = [];
      for (var i = 0; i < args.length; i++) {
        var a = args[i];
        if (typeof a === 'string') out.push(a);
        else if (a && typeof a === 'object' && typeof a.message === 'string') out.push(String(a.name || 'Error') + ': ' + a.message);
        else { try { out.push(JSON.stringify(a)); } catch (e) { out.push(String(a)); } }
      }
      return out.join(' ').slice(0, 2000);
    };
    var tell = function (level, text) {
      if (posts >= cfg.consolePosts) return;
      posts++;
      try { post({ webxdc: 'console', level: level, text: String(text) }); } catch (e) {}
    };
    var con = window.console;
    if (con) {
      var levels = { log: 'log', info: 'info', warn: 'warning', error: 'error', debug: 'debug' };
      Object.keys(levels).forEach(function (name) {
        var orig = typeof con[name] === 'function' ? con[name].bind(con) : null;
        con[name] = function () {
          tell(levels[name], words(arguments));
          if (orig) return orig.apply(null, arguments);
        };
      });
    }
    window.addEventListener('error', function (ev) {
      tell('error', 'uncaught: ' + (ev && ev.message ? ev.message : 'error') + (ev && ev.filename ? ' at ' + ev.filename + ':' + ev.lineno : ''));
    });
    window.addEventListener('unhandledrejection', function (ev) {
      tell('error', 'unhandled rejection: ' + words([ev ? ev.reason : '']));
    });
  }
  // Storage where the frame has no origin of its own (a browser tab): a
  // stand-in with what the host kept, its changes posted back.
  if (cfg.storage) {
    var blocked = false;
    try { blocked = !window.localStorage; } catch (e) { blocked = true; }
    if (blocked) {
      var memory = {};
      for (var k in cfg.storage) if (Object.prototype.hasOwnProperty.call(cfg.storage, k)) memory[k] = String(cfg.storage[k]);
      var save = function () { post({ webxdc: 'storage', data: memory }); };
      var shim = {
        get length() { return Object.keys(memory).length; },
        key: function (i) { var ks = Object.keys(memory); return i >= 0 && i < ks.length ? ks[i] : null; },
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(memory, k) ? memory[k] : null; },
        setItem: function (k, v) { memory[String(k)] = String(v); save(); },
        removeItem: function (k) { delete memory[String(k)]; save(); },
        clear: function () { memory = {}; save(); }
      };
      var session = {};
      var sessionShim = {
        get length() { return Object.keys(session).length; },
        key: function (i) { var ks = Object.keys(session); return i >= 0 && i < ks.length ? ks[i] : null; },
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(session, k) ? session[k] : null; },
        setItem: function (k, v) { session[String(k)] = String(v); },
        removeItem: function (k) { delete session[String(k)]; },
        clear: function () { session = {}; }
      };
      try { Object.defineProperty(window, 'localStorage', { value: shim, configurable: true }); } catch (e) {}
      try { Object.defineProperty(window, 'sessionStorage', { value: sessionShim, configurable: true }); } catch (e) {}
    }
  }
  function toBase64(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { reject(r.error); };
      r.readAsDataURL(blob);
    });
  }
  window.webxdc = {
    selfAddr: String(cfg.selfAddr || ''),
    selfName: String(cfg.selfName || ''),
    isAppSender: !!cfg.isAppSender,
    isBroadcast: false,
    sendUpdateInterval: cfg.interval,
    sendUpdateMaxSize: cfg.maxPayload,
    sendUpdate: function (update) {
      update = update || {};
      var payload = JSON.stringify(update.payload === undefined ? null : update.payload);
      if (payload === undefined) payload = 'null';
      if (byteLength(payload) > cfg.maxPayload) throw new Error('webxdc: the update is larger than sendUpdateMaxSize');
      var msg = { webxdc: 'update', payload: payload };
      if (update.info) msg.info = String(update.info);
      if (update.href) msg.href = String(update.href);
      if (update.document) msg.document = String(update.document);
      if (update.summary) msg.summary = String(update.summary);
      if (update.notify && typeof update.notify === 'object') {
        msg.notify = {};
        Object.keys(update.notify).forEach(function (addr) {
          if (typeof update.notify[addr] === 'string') msg.notify[addr] = update.notify[addr];
        });
      }
      post(msg);
    },
    setUpdateListener: function (cb, serial) {
      listener = typeof cb === 'function' ? cb : null;
      known = typeof serial === 'number' && serial > 0 ? serial : 0;
      return new Promise(function (resolve) {
        backlogDone = resolve;
        post({ webxdc: 'listen', serial: known });
      });
    },
    getAllUpdates: function () { return Promise.resolve([]); },
    joinRealtimeChannel: function () {
      if (channel) throw new Error('webxdc: the realtime channel is joined already');
      var mine = { cb: null };
      channel = mine;
      post({ webxdc: 'realtime-join' });
      return {
        setListener: function (cb) { mine.cb = typeof cb === 'function' ? cb : null; },
        send: function (data) {
          if (channel !== mine) throw new Error('webxdc: the realtime channel was left');
          if (!data || Object.prototype.toString.call(data) !== '[object Uint8Array]') throw new TypeError('webxdc: realtime data is a Uint8Array');
          if (data.length > cfg.maxRealtime) throw new Error('webxdc: realtime data is larger than 128000 bytes');
          post({ webxdc: 'realtime', data: new Uint8Array(data) });
        },
        leave: function () {
          if (channel !== mine) return;
          channel = null;
          post({ webxdc: 'realtime-leave' });
        }
      };
    },
    sendToChat: function (message) {
      message = message || {};
      var text = message.text ? String(message.text) : '';
      var f = message.file;
      var ready = Promise.resolve({ name: '', base64: '' });
      if (f) {
        if (!f.name) return Promise.reject(new Error('webxdc: file.name is required'));
        if (f.blob) ready = toBase64(f.blob).then(function (b) { return { name: String(f.name), base64: b }; });
        else if (typeof f.base64 === 'string') ready = Promise.resolve({ name: String(f.name), base64: f.base64 });
        else if (f.plainText !== undefined) ready = Promise.resolve({ name: String(f.name), base64: btoa(unescape(encodeURIComponent(String(f.plainText)))) });
        else return Promise.reject(new Error('webxdc: the file needs blob, base64 or plainText'));
      } else if (!text) {
        return Promise.reject(new Error('webxdc: nothing to send'));
      }
      return ready.then(function (file) {
        return new Promise(function (resolve, reject) {
          var id = ++sendSerial;
          sends[id] = { resolve: resolve, reject: reject };
          post({ webxdc: 'send-to-chat', id: id, text: text, name: file.name, base64: file.base64 });
        });
      });
    },
    importFiles: function (filter) {
      filter = filter || {};
      return new Promise(function (resolve) {
        var input = document.createElement('input');
        input.type = 'file';
        if (filter.multiple) input.multiple = true;
        var accept = [].concat(filter.extensions || [], filter.mimeTypes || []);
        if (accept.length) input.accept = accept.join(',');
        input.style.display = 'none';
        input.onchange = function () { resolve(Array.prototype.slice.call(input.files || [])); input.remove(); };
        document.body.appendChild(input);
        input.click();
      });
    }
  };
  // A link out of the app is the host's to open, after asking: the frame
  // may not leave, and a page it loaded itself would.
  function outside(href) { return /^(https?|mailto|xmpp):/i.test(href); }
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    var a = t && t.closest ? t.closest('a[href]') : null;
    if (!a) return;
    var href = a.href || a.getAttribute('href') || '';
    if (!outside(href)) return;
    ev.preventDefault();
    post({ webxdc: 'link', url: String(href) });
  }, true);
  window.open = function (url) {
    if (url !== undefined && outside(String(url))) post({ webxdc: 'link', url: String(url) });
    return null;
  };
}`;

/**
 * Run before anything of the app in a browser tab's document: WebRTC's
 * constructors and the capture devices gone from the app's window, since not
 * every engine holds a peer connection to the policy (`webrtc 'block'`). The
 * shells run the same words in every frame (src-tauri/src/apphost_logic.rs
 * NO_RTC_SCRIPT).
 */
export const NO_RTC_SCRIPT = String.raw`(function () {
  var names = ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription",
    "RTCIceCandidate", "RTCRtpSender", "RTCRtpReceiver", "RTCRtpTransceiver", "RTCDtlsTransport",
    "RTCIceTransport", "RTCSctpTransport", "RTCCertificate", "RTCDTMFSender", "RTCPeerConnectionIceEvent",
    "RTCTrackEvent", "RTCDataChannelEvent", "RTCError", "RTCErrorEvent"];
  for (var i = 0; i < names.length; i++) {
    try { Object.defineProperty(window, names[i], { value: undefined, writable: false, configurable: false }); }
    catch (e) { try { delete window[names[i]]; } catch (e2) {} }
  }
  try { Object.defineProperty(Navigator.prototype, "mediaDevices", { get: function () { return undefined; }, configurable: false }); } catch (e) {}
})();`;

/**
 * What goes first in every page of an app in a browser tab
 * (docs/webxdc.md "A browser tab"): NO_RTC_SCRIPT, and cookies put out of
 * use (a host for apps has them for all its apps together), the same in each
 * window the page opens inside itself. The app's own origin has it in
 * ui/public/xdc-app/sw.js.
 */
export const SEAL_SCRIPT = String.raw`(function seal(window) {
  var Navigator = window.Navigator, document = window.document, own = document.currentScript;
  if (own) own.remove();
  ${NO_RTC_SCRIPT}
  try {
    document.cookie;
    Object.defineProperty(window.Document.prototype, "cookie", { get: function () { return ""; }, set: function () {}, configurable: false });
  } catch (e) {}
  // The natives as they are before the app can put its own in their place.
  var call = window.Reflect.apply, element = window.Element.prototype;
  var all = [document.querySelectorAll, window.DocumentFragment.prototype.querySelectorAll];
  var get = element.getAttribute, set = element.setAttribute, find = window.String.prototype.indexOf, attach = element.attachShadow;
  var win = Object.getOwnPropertyDescriptor(window.HTMLIFrameElement.prototype, "contentWindow").get;
  var first = "<script>(" + seal + ")(window)<" + "/script>";
  function frame(f) {
    var text = call(get, f, ["srcdoc"]);
    if (text !== null && call(find, text, [first]) !== 0) call(set, f, ["srcdoc", first + text]);
    try {
      var w = call(win, f, []);
      if (w && w.document && w.RTCPeerConnection) seal(w);
    } catch (e) {}
  }
  function watch(root) {
    var scan = function () {
      var list = call(all[root === document ? 0 : 1], root, ["iframe"]);
      for (var i = 0; i < list.length; i++) frame(list[i]);
    };
    new window.MutationObserver(scan).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["srcdoc"] });
  }
  watch(document);
  element.attachShadow = function () {
    var root = call(attach, this, arguments);
    watch(root);
    return root;
  };
  ["contentWindow", "contentDocument"].forEach(function (name) {
    var proto = window.HTMLIFrameElement.prototype, was = Object.getOwnPropertyDescriptor(proto, name).get;
    Object.defineProperty(proto, name, { get: function () { frame(this); return call(was, this, []); }, enumerable: true, configurable: false });
  });
})(window);`;

/**
 * A page with SEAL_SCRIPT at its very start: its
 * doctype again before the script (none, and it stays the quirks page it was).
 */
export function sealHtml(html: string): string {
    const doctype = /^(?:\s|<!--(?:(?!-->)[^])*-->)*(<!doctype[^>]*>)/i.exec(html)?.[1] ?? '';
    return `${doctype}<script>${SEAL_SCRIPT}</script>${html}`;
}


const toBase64 = (bytes: Uint8Array): string => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
};

const dataUri = (bytes: Uint8Array, mime: string) => `data:${mime};base64,${toBase64(bytes)}`;

/** Every `url(...)` of a CSS text that names a file of the app, as that file's data: URI. */
function inlineCss(css: string, base: string, files: ReadonlyMap<string, Uint8Array>): string {
    return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (whole, q: string, ref: string) => {
        const rel = resolveInApp(ref, base);
        const bytes = rel ? files.get(rel) : undefined;
        return bytes && rel ? `url(${q}${dataUri(bytes, mimeOf(rel))}${q})` : whole;
    });
}

const escapeScript = (s: string) => s.replace(/<\/script/gi, '<\\/script');

/**
 * A browser tab's app: index.html as one document, the API (`api`, the
 * instance's `webxdcScript`) first, the page's scripts, stylesheets and
 * every `src`/`href` that names a file of the app inlined, `fetch` and
 * `XMLHttpRequest` answering the app's own paths out of the bundle, and a
 * script, picture or style sheet the app adds itself (SystemJS's entry in
 * a Vite legacy build) loaded from its file as a blob: URL. A tab
 * has no second origin to serve the files from (docs/webxdc.md), so this is
 * what it can run: an ES module importing a sibling, a Worker and IndexedDB
 * do not work there.
 */
export function bundleXdc(files: ReadonlyMap<string, Uint8Array>, api: string): string {
    const index = files.get('index.html');
    if (!index) throw new Error('the app has no index.html');
    const text = (b: Uint8Array) => new TextDecoder().decode(b);
    let html = text(index);
    const fileOf = (ref: string, base = ''): [string, Uint8Array] | null => {
        const rel = resolveInApp(ref, base);
        const bytes = rel ? files.get(rel) : undefined;
        return rel && bytes ? [rel, bytes] : null;
    };
    // The app's own <script src="webxdc.js">: gone, ours goes first below.
    html = html.replace(/<script\b[^>]*\ssrc\s*=\s*(['"])[^'"]*webxdc\.js\1[^>]*>\s*<\/script>/gi, '');
    html = html.replace(/<script\b([^>]*)\ssrc\s*=\s*(['"])([^'"]+)\2([^>]*)>\s*<\/script>/gi, (whole, pre: string, _q, ref: string, post: string) => {
        const f = fileOf(ref);
        if (!f) return whole;
        const attrs = `${pre} ${post}`.replace(/\s(crossorigin|integrity|defer|async)(=(['"])[^'"]*\3)?/gi, '').trim();
        return `<script${attrs ? ` ${attrs}` : ''}>${escapeScript(text(f[1]))}</script>`;
    });
    html = html.replace(/<link\b([^>]*)>/gi, (whole, attrs: string) => {
        if (!/rel\s*=\s*(['"])?stylesheet/i.test(attrs)) return whole;
        const m = /\shref\s*=\s*(['"])([^'"]+)\1/i.exec(attrs);
        const f = m ? fileOf(m[2]!) : null;
        if (!f) return whole;
        const dir = f[0].includes('/') ? f[0].slice(0, f[0].lastIndexOf('/')) : '';
        return `<style>${inlineCss(text(f[1]), dir, files)}</style>`;
    });
    html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_w, open: string, css: string, close: string) => open + inlineCss(css, '', files) + close);
    html = html.replace(/\s(src|href|poster)\s*=\s*(['"])([^'"]+)\2/gi, (whole, attr: string, q: string, ref: string) => {
        if (/^(data|blob):/i.test(ref)) return whole;
        const f = fileOf(ref);
        return f ? ` ${attr}=${q}${dataUri(f[1], mimeOf(f[0]))}${q}` : whole;
    });
    const vfs: Record<string, string> = {};
    for (const [name, bytes] of files) {
        if (name === 'index.html' || name === 'webxdc.js' || bytes.length > 4 * 1024 * 1024) continue;
        vfs[name] = toBase64(bytes);
    }
    const head = `<script>${escapeScript(api)}</script><script>${escapeScript(vfsShim(JSON.stringify(vfs)))}</script>`;
    if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (m) => m + head);
    else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
    else html = head + html;
    return sealHtml(html);
}

/** `fetch` and `XMLHttpRequest` for the app's own paths, answered out of the bundle. */
function vfsShim(vfsJson: string): string {
    const mimes = JSON.stringify(MIMES);
    return String.raw`(function () {
  var VFS = ${vfsJson};
  var MIMES = ${mimes};
  // The loader page's own address stands for the app's root: an absolute
  // URL there (what a loader such as SystemJS makes of "/assets/x.js")
  // is the app's path, the loader page's directory taken off.
  var here = String(location.href).split(/[?#]/)[0];
  var origin = here.replace(/^([a-z][a-z0-9+.-]*:\/\/[^\/]*).*$/i, '$1');
  var dir = here.slice(origin.length).replace(/[^\/]*$/, '');
  function rel(url) {
    var s = String(url);
    if (origin && s.indexOf(origin + '/') === 0) {
      s = s.slice(origin.length);
      if (dir.length > 1 && s.indexOf(dir) === 0) s = s.slice(dir.length);
    }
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
  var has = function (r) { return r !== null && Object.prototype.hasOwnProperty.call(VFS, r); };
  var realFetch = window.fetch;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var r = rel(url);
    if (has(r)) return Promise.resolve(new Response(bytes(VFS[r]), { status: 200, headers: { 'Content-Type': mime(r) } }));
    if (r !== null) return Promise.resolve(new Response('', { status: 404 }));
    return realFetch ? realFetch.call(window, input, init) : Promise.reject(new Error('no network in a webxdc app'));
  };
  // A script, picture or style sheet the app adds itself (a module loader's
  // script element, SystemJS's above all): its own file as a blob: URL,
  // which the bundle's policy lets load, its crossorigin dropped (a blob
  // of this document needs none).
  var blobs = {};
  function blobOf(r) {
    if (!blobs[r]) blobs[r] = URL.createObjectURL(new Blob([bytes(VFS[r])], { type: mime(r) }));
    return blobs[r];
  }
  function mapped(el, url) {
    var r = rel(url);
    if (!has(r)) return null;
    if (el.tagName === 'SCRIPT') el.removeAttribute('crossorigin');
    return blobOf(r);
  }
  [[window.HTMLScriptElement, 'src'], [window.HTMLImageElement, 'src'], [window.HTMLLinkElement, 'href']].forEach(function (pair) {
    var C = pair[0], prop = pair[1];
    var d = C && Object.getOwnPropertyDescriptor(C.prototype, prop);
    if (!d || !d.set) return;
    Object.defineProperty(C.prototype, prop, {
      configurable: true, enumerable: d.enumerable,
      get: function () { return d.get.call(this); },
      set: function (v) { d.set.call(this, mapped(this, v) || v); }
    });
  });
  var setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    var n = String(name).toLowerCase(), t = this.tagName;
    if ((n === 'src' && (t === 'SCRIPT' || t === 'IMG')) || (n === 'href' && t === 'LINK')) {
      var b = mapped(this, value);
      if (b) return setAttr.call(this, name, b);
    }
    return setAttr.apply(this, arguments);
  };
  var X = window.XMLHttpRequest;
  if (X) {
    var open = X.prototype.open, send = X.prototype.send;
    X.prototype.open = function (method, url) { this.__vfs = rel(url); return open.apply(this, arguments); };
    X.prototype.send = function () {
      var self = this, r = this.__vfs;
      if (r === null || r === undefined) return send.apply(this, arguments);
      var ok = has(r);
      var raw = ok ? bytes(VFS[r]) : new Uint8Array(0);
      var text = new TextDecoder().decode(raw);
      var body = self.responseType === 'arraybuffer' ? raw.buffer : self.responseType === 'json' ? (function () { try { return JSON.parse(text); } catch (e) { return null; } })() : text;
      Object.defineProperty(self, 'readyState', { value: 4, configurable: true });
      Object.defineProperty(self, 'status', { value: ok ? 200 : 404, configurable: true });
      Object.defineProperty(self, 'responseText', { value: text, configurable: true });
      Object.defineProperty(self, 'response', { value: body, configurable: true });
      setTimeout(function () {
        if (typeof self.onreadystatechange === 'function') self.onreadystatechange(new Event('readystatechange'));
        if (typeof self.onload === 'function') self.onload(new Event('load'));
        self.dispatchEvent(new Event('load'));
        self.dispatchEvent(new Event('loadend'));
      }, 0);
    };
  }
})();`;
}
