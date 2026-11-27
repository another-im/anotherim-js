/*
 * browser.mjs -- the web half of tools/e2e-web-mls: juliet in the web build
 * (dist/web: the UI and the wasm libtacky) in a real headless Chromium makes
 * MLS channels in MUX rooms through the app's own dialogs and writes in
 * them, scenario after scenario, with NO reload between a channel's making
 * and her first line there. native.tcl (romeo, juliet's second device) is
 * driven from here: web.cmd.N written, native.res.N waited for.
 *
 *   node --experimental-websocket browser.mjs DIST STATE HOST:PORT
 *
 * HOST:PORT is the rig's wss endpoint; the page reaches it through a TCP
 * relay here, which can slow the link (WM_DELAY ms each chunk, both ways)
 * or drop it (the app reconnects). Every scenario's verdict goes to
 * STATE/results.txt, the UI's states on the way (the MLS composer gate,
 * the room gate, the composer, the header padlock, the row, libtacky's
 * channel state) to STATE/timeline-<scenario>.txt, a screenshot of each
 * failure to STATE/<scenario>.png. Chromium over the DevTools protocol, no
 * automation library, as tools/e2e-web-voice/browser.mjs.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile, rename, access, appendFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [dist = 'build/wm-e2e/web', state = 'build/wm-e2e/state', upstream = '127.0.0.1:55443'] = process.argv.slice(2);
const chrome = process.env.CHROME ?? 'chromium';
const only = (process.env.WM_ONLY ?? '').split(/\s+/).filter(Boolean);
const SLOW = Number(process.env.WM_DELAY || 400);
const ACC = 'juliet@example.local';
const MUXD = 'mux.example.local';
const log = join(state, 'browser.log');
const t0 = Date.now();
const sec = () => ((Date.now() - t0) / 1000).toFixed(1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// -- native.tcl, as a remote: one command at a time ------------------------
let cmdN = 0;
async function native(...argv) {
    const n = ++cmdN;
    await writeFile(join(state, `web.cmd.${n}.tmp`), JSON.stringify(argv.map(String)));
    await rename(join(state, `web.cmd.${n}.tmp`), join(state, `web.cmd.${n}`));
    const end = Date.now() + 240_000;
    for (;;) {
        try {
            const res = JSON.parse(await readFile(join(state, `native.res.${n}`), 'utf8'));
            if ('error' in res) throw new Error(`native ${argv[0]}: ${res.error}`);
            return res.ok;
        } catch (e) {
            if (!(e?.code === 'ENOENT')) throw e;
        }
        if (Date.now() > end) throw new Error(`native never answered ${argv.join(' ')}`);
        await sleep(200);
    }
}
async function nativeUp() {
    const end = Date.now() + 240_000;
    for (;;) {
        try {
            await access(join(state, 'native.up'));
            return;
        } catch {
            /* not yet */
        }
        if (Date.now() > end) throw new Error('native never came up');
        await sleep(250);
    }
}

// -- the relay between the page and the rig's wss endpoint ----------------
const [upHost, upPort] = upstream.split(':');
const relay = { delay: 0, conns: new Set(), opened: 0 };
const proxy = net.createServer((c) => {
    relay.opened++;
    const u = net.connect(Number(upPort), upHost);
    relay.conns.add(c);
    relay.conns.add(u);
    // In order whatever the delay does meanwhile: a chunk never overtakes an earlier one (TLS).
    const pipe = (a, b) => {
        const q = [];
        let timer = null;
        const flush = () => {
            timer = null;
            while (q.length && q[0].due <= Date.now()) if (!b.destroyed) b.write(q.shift().d); else q.shift();
            if (q.length) timer = setTimeout(flush, Math.max(0, q[0].due - Date.now()));
        };
        a.on('data', (d) => {
            q.push({ due: Date.now() + relay.delay, d });
            if (q.length === 1 && !timer) flush();
        });
    };
    pipe(c, u);
    pipe(u, c);
    const end = () => {
        c.destroy();
        u.destroy();
        relay.conns.delete(c);
        relay.conns.delete(u);
    };
    for (const s of [c, u]) {
        s.on('close', end);
        s.on('error', end);
    }
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const wss = `wss://127.0.0.1:${proxy.address().port}/ws`;
const dropLink = () => {
    for (const s of relay.conns) s.destroy();
};

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-wm-e2e-'));
function waitForLine(stream, re, ms) {
    return new Promise((resolve, reject) => {
        let buf = '';
        const timer = setTimeout(() => reject(new Error(`no match for ${re} in ${ms}ms:\n${buf}`)), ms);
        stream.setEncoding('utf8');
        stream.on('data', (chunk) => {
            buf += chunk;
            const m = buf.match(re);
            if (m) {
                clearTimeout(timer);
                resolve(m);
            }
        });
    });
}

/* Helpers the checks evaluate in the page. */
const HELPERS = `
const ACC = ${JSON.stringify(ACC)};
window.__deep = (sel, root = document) => {
    const hit = root.querySelector(sel);
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) { const h = window.__deep(sel, el.shadowRoot); if (h) return h; }
    }
    return null;
};
window.__store = () => document.querySelector('aim-app-shell').store;
window.__low = (j) => String(j || '').replace(/\\?.*$/, '').toLowerCase();
window.__until = async (fn, ms, what) => {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out: ' + (typeof what === 'function' ? what() : what));
        await new Promise((r) => setTimeout(r, 200));
    }
};
window.__text = (root) => {
    let s = '';
    const walk = (n) => {
        if (n.nodeType === 3) s += n.data + ' ';
        if (n.shadowRoot) walk(n.shadowRoot);
        for (const c of n.childNodes) walk(c);
    };
    if (root) walk(root);
    return s;
};
window.__set = (input, value) => {
    input.focus();
    input.value = value;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
};
window.__row = (k) => {
    const s = __store();
    return s.state.chats.find((c) => c.groupchat && __low(c.jid) === k) ?? null;
};
window.__listLi = (k) => {
    const list = __deep('aim-chat-list');
    return [...(list?.shadowRoot?.querySelectorAll('li[data-jid]') ?? [])].find((li) => __low(li.dataset.jid) === k) ?? null;
};
window.__ui = (ch) => {
    const s = __store(), k = __low(ch);
    const row = __row(k);
    const m = s.peekFeature('mlsChannels');
    const v = __deep('aim-chat-view'), r = v?.shadowRoot;
    const gate = r?.querySelector('.composer-gate');
    const comp = r?.querySelector('aim-composer');
    const ta = comp?.shadowRoot?.querySelector('textarea');
    const li = __listLi(k);
    const st = m ? m.status(ACC, k) : null;
    return {
        conn: s.state.connState[ACC],
        open: v?.chat ? __low(v.chat.jid) === k ? 'this' : __low(v.chat.jid) : '',
        view: m ? m.view(ACC, row ?? k) : null,
        st: st ? st.state + (st.error ? ':' + st.error : '') + '/e' + (st.epoch ?? '') + '/d' + (st.devices ?? '') : null,
        row: row ? [row.room_state ?? '', row.mux_mls ? 'mls' : '', (row.requires ?? []).length ? 'req' : '', row.room_error ?? '', row.jid].join('|') : null,
        gate: gate ? (gate.dataset.mls ?? gate.className) + ': ' + gate.textContent.replace(/\\s+/g, ' ').trim().slice(0, 80) : null,
        roomGate: r?.querySelector('aim-room-gate') ? __text(r.querySelector('aim-room-gate')).replace(/\\s+/g, ' ').trim().slice(0, 80) : null,
        composer: comp ? (ta?.disabled ? 'disabled' : 'ok') : 'none',
        lock: r?.querySelector('.mls-lock')?.dataset.mls ?? null,
        note: r?.querySelector('.mls-checking')?.textContent ?? null,
        li: li ? li.className.replace(/\\s+/g, ' ').trim() + (li.querySelector('.preview')?.textContent ? ' [' + li.querySelector('.preview').textContent.trim().slice(0, 40) + ']' : '') : null,
    };
};
window.__closeSheets = () => { for (const k of ['create-room', 'join-room', 'mux-room', 'mux-channel-new', 'delivery']) __store().ui.closeKind(k); };
window.__lobby = async () => {
    const end = Date.now() + 20000;
    while (Date.now() < end) {
        const l = __deep('aim-mux-lobby');
        if (l?.shadowRoot?.querySelector('ul.channels, .caption')) return l;
        const t = __deep('aim-chat-view')?.shadowRoot?.querySelector('.tool.lobby-channels[aria-pressed="false"]');
        if (t) t.click();
        await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error('timed out: the lobby panel');
};
window.__usable = (ch) => { const u = __ui(ch); return u.open === 'this' && !u.gate && !u.roomGate && u.composer === 'ok' ? u : null; };
`;

let failed = false;
let dumpLog = async () => undefined;
const results = [];
try {
    const server = spawn('python3', ['tools/serve.py', dist, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(server);
    const [, port] = await waitForLine(server.stdout, /serving .* at http:\/\/[^:]+:(\d+)\//, 10_000);
    const pageUrl = `http://localhost:${port}/`;
    const browser = spawn(chrome, [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        '--ignore-certificate-errors',
        '--window-size=1280,860',
        'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    children.push(browser);
    const [, wsUrl] = await waitForLine(browser.stderr, /DevTools listening on (ws:\S+)/, 30_000);
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', () => reject(new Error('could not attach to the browser')), { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    const listeners = [];
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === undefined) {
            for (const l of listeners) l(msg);
            return;
        }
        const w = pending.get(msg.id);
        if (!w) return;
        pending.delete(msg.id);
        if (msg.error) w.reject(new Error(msg.error.message));
        else w.resolve(msg.result);
    });
    const send = (method, params = {}, sessionId, ms = 60_000) =>
        new Promise((resolve, reject) => {
            const id = ++nextId;
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`${method} did not answer`));
            }, ms);
            pending.set(id, {
                resolve: (v) => (clearTimeout(timer), resolve(v)),
                reject: (e) => (clearTimeout(timer), reject(e)),
            });
            ws.send(JSON.stringify({ id, method, params, sessionId }));
        });

    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    listeners.push((msg) => {
        if (msg.method === 'Runtime.consoleAPICalled') {
            const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
            void appendFile(log, `${sec()} [${msg.params.type}] ${text}\n`);
        } else if (msg.method === 'Runtime.exceptionThrown') {
            void appendFile(log, `${sec()} [exception] ${JSON.stringify(msg.params.exceptionDetails).slice(0, 2000)}\n`);
        }
    });
    let loaded = null;
    const nextLoad = () => (loaded = new Promise((resolve) => listeners.push((m) => m.method === 'Page.loadEventFired' && resolve())));
    nextLoad();
    await send('Page.navigate', { url: pageUrl }, sessionId);
    await loaded;

    /** Evaluate BODY (an async function body) in the page; its value, or its error thrown here. */
    const page = async (body, { ms = 120_000 } = {}) => {
        const r = await send(
            'Runtime.evaluate',
            { awaitPromise: true, returnByValue: true, userGesture: true, expression: `(async () => { ${HELPERS}\n${body} })()` },
            sessionId,
            ms + 5000,
        );
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
    };
    const shot = async (name) => {
        const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
        await writeFile(join(state, `${name}.png`), Buffer.from(data, 'base64'));
    };
    const appUp = async () => {
        await page(`await __until(() => { const r = document.querySelector('aim-app-shell')?.shadowRoot; return r && !r.querySelector('.gate'); }, 180000, 'the app'); return 1;`, { ms: 180_000 });
        await page(`const b = __store().backend;
            await b.request('log', 'set_enabled', { enabled: true }).catch(() => undefined);
            await b.request('log', 'set_level', { level: 'debug' }).catch(() => undefined);
            // Every mls/mux/chatlist event the page hears, for the timeline.
            window.__ev = window.__ev || [];
            for (const [m, n] of [['mls', 'ChannelStatus'], ['mux', null], ['muc', null], ['conn', 'State'], ['chatlist', 'Changed'], ['chatlist', 'Remove'], ['chatlist', 'Item']])
                __store().backend.on(m, n, (args, _m, name) => {
                    const line = (performance.now() / 1000).toFixed(1) + ' ' + m + ' ' + (name ?? n) + ' ' + JSON.stringify(args).slice(0, 400);
                    window.__ev.push(line);
                    console.log('ev ' + line);
                });
            return 1;`);
    };
    await appUp();
    dumpLog = async () => {
        const tail = await page(`const t = await __store().backend.request('log', 'read', { lines: 20000 }); return JSON.stringify(t);`, { ms: 30_000 });
        let text = tail;
        try {
            const v = JSON.parse(tail);
            text = typeof v === 'string' ? v : typeof v.text === 'string' ? v.text + (v.text ? '' : '\n(empty: ' + JSON.stringify(v) + ')') : JSON.stringify(v, null, 1);
        } catch {
            /* as it came */
        }
        await writeFile(join(state, 'libtacky-web.log'), text);
    };

    // -- the steps the scenarios are made of ------------------------------
    let timeline = [];
    let watching = '';
    let sampler = null;
    const watch = (ch) => {
        watching = ch;
        let last = '';
        clearInterval(sampler);
        sampler = setInterval(async () => {
            if (!watching) return;
            try {
                const u = await page(`return __ui(${JSON.stringify(watching)});`, { ms: 5000 });
                const j = JSON.stringify(u);
                if (j !== last) {
                    last = j;
                    timeline.push(`${sec()} ${j}`);
                }
            } catch (e) {
                timeline.push(`${sec()} (no sample: ${e.message.slice(0, 80)})`);
            }
        }, 300);
    };
    const note = (text) => timeline.push(`${sec()} -- ${text}`);
    const ui = (ch) => page(`return __ui(${JSON.stringify(ch)});`);

    /** The New room dialog: name, Advanced, the MUX service, template team, MLS when asked; Create. Its room's JID. */
    const createRoom = async (name, mls) => {
        note(`create room "${name}" mls=${mls} (New room dialog)`);
        return page(`const s = __store();
            s.ui.open('create-room', { acc: ACC });
            const sheet = await __until(() => __deep('aim-room-sheet'), 10000, 'the New room sheet');
            const r = sheet.shadowRoot;
            await __until(() => r.querySelector('#create-room-name'), 10000, 'the name field');
            r.querySelector('button.mode-create:not(.on)')?.click();
            await __until(() => r.querySelector('#create-room-name'), 10000, 'the name field');
            __set(r.querySelector('#create-room-name'), ${JSON.stringify(name)});
            if (r.querySelector('button.advanced')?.getAttribute('aria-expanded') !== 'true') r.querySelector('button.advanced').click();
            const chip = await __until(() => [...r.querySelectorAll('.chip-service')].find((b) => b.textContent.trim() === ${JSON.stringify(MUXD)}), 60000,
                () => 'the MUX service chip: ' + [...r.querySelectorAll('.chip-service')].map((b) => b.textContent.trim()).join(','));
            if (chip.getAttribute('aria-pressed') !== 'true') chip.click();
            const sel = await __until(() => r.querySelector('select.template'), 10000, 'the template');
            sel.value = 'team';
            sel.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
            if (${mls}) {
                const box = await __until(() => r.querySelector('input.mls'), 30000, 'the MLS tick');
                if (!box.checked) box.click();
                await __until(() => r.querySelector('input.mls').checked, 5000, 'MLS ticked');
            }
            const btn = await __until(() => { const b = r.querySelector('button.create'); return b && !b.disabled && b; }, 30000, 'Create enabled');
            btn.click();
            const page = await __until(() => !__deep('aim-room-sheet') && __deep('aim-mux-room'), 60000,
                () => 'the room page: ' + (__deep('aim-room-sheet')?.shadowRoot?.querySelector('.error')?.textContent ?? 'no error shown'));
            return __low(page.jid);`);
    };
    /** The room's text channels as the app's mux store lists them. */
    const channelsOf = (room) =>
        page(`const m = __store().peekFeature('mux');
            await m.refreshChannels(ACC, ${JSON.stringify(room)});
            return (m.channels(ACC, ${JSON.stringify(room)}) ?? []).map((c) => ({ jid: __low(c.jid), kind: c.kind ?? 'text', requires: c.requires ?? [] }));`);
    /** romeo in the room by an invite link juliet makes. */
    const romeoIn = async (room) => {
        const inv = await page(`return await __store().backend.request('mux', 'invite', { acc: ACC, room: ${JSON.stringify(room)} });`);
        await native('join_room', 'romeo', room, inv.token);
        note(`romeo joined ${room}`);
    };
    /** The New channel dialog (from the lobby panel's New channel… when it is open, else the room's menu); the channel's JID. */
    const newChannel = async (room, name, viaPanel) => {
        note(`new channel "${name}" in ${room} (${viaPanel ? "lobby panel's New channel…" : 'dialog'})`);
        return page(`const s = __store();
            if (${viaPanel}) {
                const lobby = await __lobby();
                const b = await __until(() => lobby.shadowRoot.querySelector('button.new-channel'), 20000, "the panel's New channel…");
                b.click();
            } else s.ui.open('mux-channel-new', { acc: ACC, jid: ${JSON.stringify(room)} });
            const el = await __until(() => __deep('aim-mux-channel-new'), 10000, 'the New channel sheet');
            const r = el.shadowRoot;
            __set(await __until(() => r.querySelector('input.name'), 5000, 'name'), ${JSON.stringify(name)});
            const box = await __until(() => r.querySelector('input.mls'), 30000, 'the MLS tick');
            if (!box.checked) box.click();
            const btn = await __until(() => { const b = r.querySelector('button.create'); return b && !b.disabled && b; }, 10000, 'Create enabled');
            btn.click();
            await __until(() => !__deep('aim-mux-channel-new'), 60000, () => 'the sheet closing: ' + (__deep('aim-mux-channel-new')?.shadowRoot?.querySelector('.error')?.textContent ?? ''));
            const [local, domain] = ${JSON.stringify(room)}.split('@');
            return local + '.' + ${JSON.stringify(name.toLowerCase())} + '@' + domain;`);
    };
    /** Open the channel the way named: list, lobby, roompage. */
    const openVia = async (how, room, ch) => {
        note(`open ${ch} from the ${how}`);
        if (how === 'roompage')
            return page(`const p = await __until(() => __deep('aim-mux-room'), 20000, 'the room page');
                const li = await __until(() => [...p.shadowRoot.querySelectorAll('li[data-jid]')].find((l) => __low(l.dataset.jid) === ${JSON.stringify(ch)}), 30000, 'the channel on the room page');
                li.querySelector('button.pick').click();
                return li.className + ' ' + (li.dataset.mls ?? '');`);
        if (how === 'lobby')
            return page(`const s = __store();
                if (!__deep('aim-mux-lobby')) await s.openChat(${JSON.stringify(room)}, ACC);
                const lobby = await __lobby();
                const li = await __until(() => [...lobby.shadowRoot.querySelectorAll('li.channel[data-jid]')].find((l) => __low(l.dataset.jid) === ${JSON.stringify(ch)}), 30000,
                    () => 'the channel in the panel: ' + [...lobby.shadowRoot.querySelectorAll('li[data-jid]')].map((l) => l.dataset.jid + ' ' + l.className).join('; '));
                const was = li.className.replace(/\\s+/g, ' ').trim();
                li.querySelector('button.pick').click();
                return was;`);
        // The chat list: the channel's row (under its room's fold, unfolded when folded), a ghost row too.
        return page(`const k = ${JSON.stringify(ch)};
            const li = await __until(() => {
                const hit = __listLi(k);
                if (hit) return hit;
                const head = __listLi(${JSON.stringify(room)});
                const fold = head?.querySelector('.fold[aria-expanded="false"]');
                if (fold) fold.click();
                return null;
            }, 30000, () => 'the row in the chat list: ' + [...(__deep('aim-chat-list')?.shadowRoot?.querySelectorAll('li[data-jid]') ?? [])].map((l) => l.dataset.jid).join(', '));
            const was = li.className.replace(/\\s+/g, ' ').trim();
            li.querySelector('button.row').click();
            return was;`);
    };
    /** The composer usable for CH within MS (no gate of any kind); the UI's state then, or throws with it. */
    const usable = async (ch, ms = 60_000) => {
        const start = Date.now();
        try {
            const u = await page(`return await __until(() => __usable(${JSON.stringify(ch)}), ${ms}, () => 'composer usable: ' + JSON.stringify(__ui(${JSON.stringify(ch)})));`, { ms });
            note(`composer usable after ${((Date.now() - start) / 1000).toFixed(1)} s`);
            return u;
        } catch (e) {
            // What libtacky itself has for the channel: its chat-list row, its status, its newest rows.
            const more = await page(`const b = __store().backend, k = ${JSON.stringify(ch)};
                const rows = await b.request('chatlist', 'get', { acc: ACC }).catch((e) => String(e));
                const mine = Array.isArray(rows) ? rows.filter((r) => __low(r.jid) === k) : rows;
                const st = await b.request('mls', 'channel_status', { acc: ACC, jid: k }).catch((e) => String(e));
                const h = await b.request('message', 'history', { acc: ACC, jid: k + '?join', limit: 5 }).catch((e) => String(e));
                return JSON.stringify({ libtackyRow: mine, status: st, history: h, storeRows: __store().state.chats.length }).slice(0, 3000);`, { ms: 20000 }).catch((x) => 'no dump: ' + x.message);
            note(`libtacky: ${more}`);
            // Diagnosis only (the verdict stays FAIL): does a fresh chat list let her in?
            const after = await page(`await __store().refreshChats(ACC); await new Promise((r) => setTimeout(r, 1500));
                return JSON.stringify(__ui(${JSON.stringify(ch)}));`).catch((x) => x.message);
            note(`after refreshChats: ${after}`);
            throw new Error(e.message + ' || ' + more);
        }
    };
    /** Write TEXT with the composer (the field, then Send); her own line in the view within 15 s, and its row's state. */
    const write = async (ch, text) => {
        note(`write "${text}"`);
        return page(`const v = __deep('aim-chat-view');
            const comp = v.shadowRoot.querySelector('aim-composer');
            const ta = comp.shadowRoot.querySelector('textarea');
            __set(ta, ${JSON.stringify(text)});
            await new Promise((r) => setTimeout(r, 150));
            const b = await __until(() => { const b = comp.shadowRoot.querySelector('button.send'); return b && !b.disabled && b; }, 5000, 'Send enabled');
            b.click();
            const has = (m) => JSON.stringify(m).includes(${JSON.stringify(text)});
            await __until(() => (v.messages ?? []).some(has) && __text(v.shadowRoot).includes(${JSON.stringify(text)}), 15000,
                () => 'her own line in the view: ' + (v.messages ?? []).length + ' rows, text in view ' + __text(v.shadowRoot).includes(${JSON.stringify(text)}));
            const m = (v.messages ?? []).find(has) ?? {};
            return JSON.stringify(Object.fromEntries(Object.entries(m).filter(([k]) => /state|status|deliver|marker|error|sent|outgoing|encrypt/i.test(k))));`);
    };
    /**
     * The proof: the composer usable with no reload, her line written and
     * in her view, the line read by every native reader (romeo, the twin).
     */
    const prove = async (ch, readers, tag) => {
        await usable(ch);
        for (const who of readers) {
            if (who === 'romeo') {
                const st = await native('join_channel', 'romeo', ch);
                note(`romeo in ${ch}: ${String(st).slice(0, 120)}`);
            }
        }
        // Her device has taken the readers' joins (their commits), and the
        // app says so (the channel's devices as <ChannelStatus> told them):
        // a line sealed before a reader's commit reached her is one the
        // reader cannot open (a race of its own, not this test's).
        const want = 1 + readers.length;
        const seen = await page(`const k = ${JSON.stringify(ch)};
            return await __until(async () => {
                const st = await __store().backend.request('mls', 'channel_status', { acc: ACC, jid: k });
                return st.devices >= ${want} && st.state === 'ready' && st;
            }, 60000, 'her device taking the readers in');`, { ms: 65000 });
        note(`libtacky: devices ${seen.devices} epoch ${seen.epoch}`);
        await page(`return await __until(() => __store().peekFeature('mlsChannels').status(ACC, ${JSON.stringify(ch)})?.devices >= ${want}, 10000,
            () => 'the app told of the readers: ' + JSON.stringify(__store().peekFeature('mlsChannels').status(ACC, ${JSON.stringify(ch)})));`, { ms: 15000 });
        note('the app shows them');
        const text = `hi from the web ${tag} ${Date.now() % 100000}`;
        const mine = await write(ch, text);
        note(`own line shown: ${mine}`);
        for (const who of readers) {
            await native('wait_text', who, ch, text, 60000);
            note(`${who} read it`);
        }
        return text;
    };

    const scenario = async (name, what, fn) => {
        if (only.length && !only.includes(name)) return;
        timeline = [];
        const start = Date.now();
        console.log(`\n=== ${name}: ${what}`);
        note(`${name}: ${what}`);
        // libtacky's log at debug from here (the app's own setting may have turned it off since).
        await page(`const b = __store().backend;
            await b.request('log', 'set_enabled', { enabled: true }).catch(() => undefined);
            await b.request('log', 'set_level', { level: 'debug' }).catch(() => undefined);
            return 1;`).catch(() => undefined);
        let verdict;
        try {
            const detail = await fn();
            verdict = `PASS ${name} (${((Date.now() - start) / 1000).toFixed(1)} s): ${what}${detail ? ' -- ' + detail : ''}`;
        } catch (e) {
            failed = true;
            verdict = `FAIL ${name}: ${what} -- ${String(e?.message ?? e).slice(0, 1500)}`;
            await shot(name).catch(() => undefined);
        }
        await sleep(600);
        watching = '';
        clearInterval(sampler);
        const evs = await page(`const e = window.__ev ?? []; window.__ev = []; return e.join(String.fromCharCode(10));`).catch(() => '');
        await dumpLog().then(() => rename(join(state, 'libtacky-web.log'), join(state, `libtacky-web-${name}.log`))).catch(() => undefined);
        await writeFile(join(state, `timeline-${name}.txt`), timeline.join('\n') + '\n\n-- events --\n' + evs + '\n');
        console.log(verdict);
        results.push(verdict);
        await appendFile(join(state, 'results.txt'), verdict + '\n');
        relay.delay = 0;
        // Back to a neutral chat between scenarios.
        await page(`__closeSheets(); return 1;`).catch(() => undefined);
    };

    await nativeUp();
    await native('ping');

    // (iv-a) Right after sign-in, on a slow link: the room made with MLS
    // under Advanced, its channel opened from the room page the dialog
    // brings up (the creation dialog's own navigation).
    let signedIn = false;
    const signIn = async () => {
        await page(`__store().signIn(ACC, 'julietpass', ${JSON.stringify(wss)});
            await __until(() => __store().state.connState[ACC] === 'connected', 90000, 'connected: ' + JSON.stringify(__store().state.connState));
            return 1;`, { ms: 100_000 });
        signedIn = true;
        // The first-run "Will messages reach you?" sheet: Later.
        await page(`await new Promise((r) => setTimeout(r, 1500)); __closeSheets(); return 1;`);
        console.log('web: signed in over', wss);
    };
    await scenario('iv-a', 'right after sign-in on a slow link: New room with MLS, channel opened from the room page', async () => {
        relay.delay = SLOW;
        await signIn();
        const room = await createRoom('Slow start', true);
        const chans = (await channelsOf(room)).filter((c) => c.jid !== room && c.kind === 'text');
        const ch = chans.find((c) => c.requires.length)?.jid;
        if (!ch) throw new Error(`no MLS channel in the new room: ${JSON.stringify(chans)}`);
        watch(ch);
        note(`room ${room}, channels ${JSON.stringify(chans)}`);
        await openVia('roompage', room, ch);
        relay.delay = 0;
        await romeoIn(room);
        await prove(ch, ['romeo'], 'iv-a');
        return `${room} ${ch}`;
    });
    if (!signedIn) await signIn();

    // (i) New room with MLS, the channel opened from the chat list.
    await scenario('i', 'New room with MLS under Advanced, channel opened from the chat list', async () => {
        const room = await createRoom('Loves you', true);
        await page(`__closeSheets(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return 1;`);
        const chans = (await channelsOf(room)).filter((c) => c.jid !== room && c.kind === 'text');
        const ch = chans.find((c) => c.requires.length)?.jid;
        if (!ch) throw new Error(`no MLS channel in the new room: ${JSON.stringify(chans)}`);
        watch(ch);
        await romeoIn(room);
        await openVia('list', room, ch);
        await prove(ch, ['romeo'], 'i');
        return `${room} ${ch}`;
    });

    // An existing plain room for the channel scenarios, romeo in it.
    let base = '';
    const baseRoom = async () => {
        if (base) return base;
        base = await createRoom('Base room', false);
        await romeoIn(base);
        await page(`__closeSheets(); return 1;`);
        await page(`await __store().openChat(${JSON.stringify(base)}, ACC); return 1;`);
        return base;
    };

    // (ii) A new MLS channel in an existing room via the lobby panel's New channel…, opened from that panel.
    await scenario('ii', "existing room: lobby panel's New channel… with MLS, opened from the lobby panel", async () => {
        const room = await baseRoom();
        await page(`await __store().openChat(${JSON.stringify(room)}, ACC); return 1;`);
        const ch = await newChannel(room, 'mlsochka', true);
        watch(ch);
        await openVia('lobby', room, ch);
        await prove(ch, ['romeo'], 'ii');
        return ch;
    });

    // (v) The same made from the dialog, opened from the chat list.
    await scenario('v-list', 'existing room: New channel with MLS, opened from the chat list', async () => {
        const room = await baseRoom();
        const ch = await newChannel(room, 'listed', false);
        watch(ch);
        await openVia('list', room, ch);
        await prove(ch, ['romeo'], 'v-list');
        return ch;
    });

    // (vi) Create, open, leave the chat for the lobby, come back from the list.
    await scenario('vi', 'create, open, go to another chat, come back, write', async () => {
        const room = await baseRoom();
        await page(`await __store().openChat(${JSON.stringify(room)}, ACC); return 1;`);
        const ch = await newChannel(room, 'comeback', true);
        watch(ch);
        await openVia('lobby', room, ch);
        await usable(ch);
        await page(`await __store().openChat(${JSON.stringify(room)}, ACC); return 1;`);
        note('left for the lobby');
        await sleep(3000);
        await openVia('list', room, ch);
        await prove(ch, ['romeo'], 'vi');
        return ch;
    });

    // (vii) The link dropped between the making and the first open.
    await scenario('vii', 'create, the link drops before the first open, open after the reconnect', async () => {
        const room = await baseRoom();
        await page(`await __store().openChat(${JSON.stringify(room)}, ACC); return 1;`);
        const ch = await newChannel(room, 'dropped', true);
        watch(ch);
        dropLink();
        note('link dropped');
        await page(`await __until(() => __store().state.connState[ACC] !== 'connected', 20000, 'the drop seen'); return 1;`).catch((e) => note(`drop not seen: ${e.message}`));
        await page(`await __until(() => __store().state.connState[ACC] === 'connected', 90000, 'reconnected'); return 1;`, { ms: 95_000 });
        note('reconnected');
        await openVia('lobby', room, ch);
        await prove(ch, ['romeo'], 'vii');
        return ch;
    });

    // (vii-b) The link dropped right after Create, before libtacky's join is through.
    await scenario('vii-b', 'the link drops at once after Create (join on its way), open after the reconnect', async () => {
        const room = await baseRoom();
        await page(`await __store().openChat(${JSON.stringify(room)}, ACC); return 1;`);
        relay.delay = SLOW;
        const p = newChannel(room, 'midjoin', true);
        const ch = await p;
        watch(ch);
        dropLink();
        relay.delay = 0;
        note('link dropped right after Create');
        await page(`await __until(() => __store().state.connState[ACC] === 'connected', 90000, 'reconnected'); return 1;`, { ms: 95_000 });
        note('reconnected');
        await openVia('list', room, ch);
        await prove(ch, ['romeo'], 'vii-b');
        return ch;
    });

    // (iii-a) Her second device online makes the channel and its group first; she opens it from the lobby panel.
    await scenario('iii-a', 'second device of hers online makes the channel and its group first; opened from the lobby panel', async () => {
        const room = await baseRoom();
        await native('twin_up');
        note('twin up');
        await page(`await __store().openChat(${JSON.stringify(room)}, ACC); return 1;`);
        const ch = await native('create_channel', 'twin', room, 'twinfirst', 'twinfirst', 1);
        note(`twin made ${ch}: ${JSON.stringify(await native('status', 'twin', ch)).slice(0, 160)}`);
        watch(ch);
        await openVia('lobby', room, ch);
        await prove(ch, ['romeo', 'twin'], 'iii-a');
        return ch;
    });

    // (iii-b) She makes it while her second device is online and joins at once (both race for the group).
    await scenario('iii-b', 'she makes the channel while her second device joins it at once; opened from the chat list', async () => {
        const room = await baseRoom();
        await native('twin_up');
        await page(`await __store().openChat(${JSON.stringify(room)}, ACC); return 1;`);
        const ch = await newChannel(room, 'webfirst', true);
        watch(ch);
        const twin = native('join_channel', 'twin', ch, 60000);
        await openVia('list', room, ch);
        note(`twin: ${JSON.stringify(await twin).slice(0, 160)}`);
        await prove(ch, ['romeo', 'twin'], 'iii-b');
        return ch;
    });

    // (iv-b) Pushes in the lobby (romeo writing), its panel open, a slow link: New channel… from the panel.
    await scenario('iv-b', 'lobby open with its panel, romeo writing there (pushes), slow link: New channel… from the panel', async () => {
        const room = await baseRoom();
        await page(`await __store().openChat(${JSON.stringify(room)}, ACC); return 1;`);
        await native('spam', 'romeo', room, 30, 400);
        relay.delay = SLOW;
        const ch = await newChannel(room, 'busy', true);
        watch(ch);
        await openVia('lobby', room, ch);
        await prove(ch, ['romeo'], 'iv-b');
        return ch;
    });

    // (iv-c) The app restarted (a reload: catch-up running, key packages topping up), a room with MLS made at once.
    await scenario('iv-c', 'restart, then at once New room with MLS (catch-up running), opened from the chat list', async () => {
        nextLoad();
        await send('Page.reload', {}, sessionId);
        await loaded;
        await appUp();
        await page(`await __until(() => __store().state.connState[ACC] === 'connected', 90000, 'connected again'); return 1;`, { ms: 95_000 });
        note('reloaded and connected');
        const room = await createRoom('After restart', true);
        await page(`__closeSheets(); return 1;`);
        const chans = (await channelsOf(room)).filter((c) => c.jid !== room && c.kind === 'text');
        const ch = chans.find((c) => c.requires.length)?.jid;
        if (!ch) throw new Error(`no MLS channel in the new room: ${JSON.stringify(chans)}`);
        watch(ch);
        await romeoIn(room);
        await openVia('list', room, ch);
        await prove(ch, ['romeo'], 'iv-c');
        return `${room} ${ch}`;
    });
} catch (err) {
    failed = true;
    console.error('FAIL', err?.stack ?? err);
    await appendFile(join(state, 'results.txt'), `FAIL harness: ${err?.message ?? err}\n`).catch(() => undefined);
} finally {
    await dumpLog().catch((e) => console.error('no log:', e?.message ?? e));
    console.log('\n' + results.join('\n'));
    await Promise.all(children.map((c) => new Promise((resolve) => {
        if (c.exitCode !== null || c.signalCode !== null) return resolve();
        c.once('exit', resolve);
        c.kill('SIGKILL');
    })));
    proxy.close();
    for (const s of relay.conns) s.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
