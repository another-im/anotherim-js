/*
 * chat.mjs -- the web half of tools/e2e-web-voice in its chat mode (run.sh
 * WS_CHAT=1, lane VCJ): juliet in the web build (dist/web, the wasm
 * libtacky) and a MUX voice channel's chat (mux-voice-0 §12) with romeo on
 * the native client (native-chat.tcl), who never joins the call. Every
 * step is the app's own: the room joined as the room page joins it (the
 * voice channel's chat then joined by itself, the service listing it at
 * mentions), the lobby's chat button on the voice channel, the composer's
 * Send, the chat header's Join voice, the call screen's Chat. The halves
 * meet through files in the state directory, as browser.mjs and native.tcl.
 *
 *   node --experimental-websocket chat.mjs DIST STATE WSS_URL
 *
 * Chromium over the DevTools protocol, as browser.mjs (whose bootstrap
 * this repeats, shorn of the media probes). CHROME names the browser.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile, rename, access, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [dist = 'dist/web', state = 'build/ws-e2e/state', wss = 'wss://127.0.0.1:55443/ws'] = process.argv.slice(2);
const chrome = process.env.CHROME ?? 'chromium';
const ACC = 'juliet@example.local';
const log = join(state, 'browser.log');
const say = async (name, text = 'ok') => {
    await writeFile(join(state, `web.${name}.tmp`), text);
    await rename(join(state, `web.${name}.tmp`), join(state, `web.${name}`));
    console.log(`web: ${name} ${text === 'ok' ? '' : text}`);
};
const heard = async (name, ms = 240_000) => {
    const end = Date.now() + ms;
    for (;;) {
        try {
            await access(join(state, `native.${name}`));
            console.log(`native: ${name}`);
            return (await readFile(join(state, `native.${name}`), 'utf8')) || 'ok';
        } catch {
            /* not yet */
        }
        if (Date.now() > end) throw new Error(`native never said ${name}`);
        await new Promise((r) => setTimeout(r, 250));
    }
};

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-ws-chat-'));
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

/* Helpers the steps evaluate in the page. */
const HELPERS = `
window.__deep = (sel, root = document) => {
    const hit = root.querySelector(sel);
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) { const h = window.__deep(sel, el.shadowRoot); if (h) return h; }
    }
    return null;
};
window.__store = () => document.querySelector('aim-app-shell').store;
window.__until = async (fn, ms, what) => {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out: ' + (typeof what === 'function' ? what() : what));
        await new Promise((r) => setTimeout(r, 200));
    }
};
window.__low = (j) => String(j).replace(/[?].*$/, '').toLowerCase();
window.__row = (jid) => __store().state.chats.find((c) => c.groupchat && __low(c.jid) === __low(jid));
window.__chatView = () => document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-chat-view')?.shadowRoot;
/* The open chat's message with BODY: its encryption, null while not there. */
window.__seen = (body) => {
    const m = __store().state.messages.find((x) => (x.content?.body ?? x.body) === body);
    return m ? (m.encryption || 'none') : null;
};
/* Write BODY with the open chat's composer and its Send. */
window.__write = async (body) => {
    const c = __chatView().querySelector('aim-composer').shadowRoot;
    const ta = c.querySelector('textarea');
    ta.focus();
    ta.value = body;
    ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    const send = await __until(() => { const b = c.querySelector('button.send'); return b && !b.disabled ? b : null; }, 10000, 'Send enabled');
    send.click();
};
`;

let failed = false;
let dumpLog = async () => undefined;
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
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--ignore-certificate-errors',
        '--autoplay-policy=no-user-gesture-required',
        '--window-size=1280,800',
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
            void appendFile(log, `[${msg.params.type}] ${text}\n`);
        } else if (msg.method === 'Runtime.exceptionThrown') {
            void appendFile(log, `[exception] ${JSON.stringify(msg.params.exceptionDetails).slice(0, 2000)}\n`);
        }
    });
    const loaded = new Promise((resolve) => listeners.push((m) => m.method === 'Page.loadEventFired' && resolve()));
    await send('Page.navigate', { url: pageUrl }, sessionId);
    await loaded;

    /** Evaluate BODY (an async function body) in the page; its value, or its error thrown here. */
    const page = async (body, { gesture = false, ms = 120_000 } = {}) => {
        const r = await send(
            'Runtime.evaluate',
            { awaitPromise: true, returnByValue: true, userGesture: gesture, expression: `(async () => { ${HELPERS}\n${body} })()` },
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

    await page(`await __until(() => { const r = document.querySelector('aim-app-shell')?.shadowRoot; return r && !r.querySelector('.gate'); }, 180000, 'the app'); return 1;`, { ms: 180_000 });
    await page(`const b = __store().backend;
        await b.request('log', 'set_enabled', { enabled: true }).catch(() => undefined);
        await b.request('log', 'set_level', { level: 'debug' }).catch(() => undefined);
        return 1;`);
    dumpLog = async () => {
        const tail = await page(`const t = await __store().backend.request('log', 'read', { lines: 3000 }); return JSON.stringify(t);`, { ms: 30_000 });
        let text = tail;
        try {
            const v = JSON.parse(tail);
            text = typeof v === 'string' ? v : (v.text ?? v.lines?.join('\n') ?? JSON.stringify(v, null, 1));
        } catch {
            /* as it came */
        }
        await writeFile(join(state, 'libtacky-web.log'), text);
    };
    // A loopback SFU is a test rig's (ws:, private address): allowed, as native.tcl does.
    await page(`__store().backend.notify('setting', 'set', { key: 'matrix_rtc_private_focus', value: '1' }); return 1;`);
    await page(`__store().signIn(${JSON.stringify(ACC)}, 'julietpass', ${JSON.stringify(wss)});
        await __until(() => __store().state.connState[${JSON.stringify(ACC)}] === 'connected', 60000, 'connected: ' + JSON.stringify(__store().state.connState));
        return 1;`);
    console.log('web: signed in over', wss);

    const [room, vc] = (await heard('room')).trim().split(/\s+/);
    const R = JSON.stringify(room), V = JSON.stringify(vc), A = JSON.stringify(ACC);
    // The room joined as its page joins it (state/mux.ts join): its lobby, and
    // the voice channel's chat by itself (listed at mentions, its #info chat 1).
    const joined = await page(`const s = __store(), m = s.feature('mux');
        const r = await m.join(${A}, ${R}, { nick: 'juliet' });
        if (!r.ok) throw new Error('mux join: ' + JSON.stringify(r));
        await __until(() => __row(${V})?.room_state === 'joined', 60000, () => 'the voice chat joined by itself: ' + JSON.stringify(__row(${V}) ?? null));
        const row = __row(${V});
        return JSON.stringify({ kind: row.mux_kind, room: row.mux_room, notify: row.notify, muted: row.muted, chat: s.feature('mux-voice').hasChat(${A}, ${V}) });`);
    console.log('web: joined', joined);
    const j = JSON.parse(joined);
    if (j.kind !== 'voice' || !j.chat) throw new Error('web: the voice chat row is not a voice channel\'s: ' + joined);

    // The lobby open, its Channels beside it: Voice's chat button opens the chat, no call.
    await page(`const s = __store();
        await s.openChat(__store().state.chats.find((c) => __low(c.jid) === __low(${R})).jid, ${A});
        const btn = await __until(() => {
            const lobby = __deep('aim-mux-lobby')?.shadowRoot;
            const v = lobby?.querySelector('li.voice[data-jid="' + ${V} + '"] aim-mux-voice-channel')?.shadowRoot;
            return v?.querySelector('[data-action="voice-chat"]');
        }, 30000, 'the lobby\\'s chat button on the voice channel');
        btn.click();
        await __until(() => __low(s.state.openChat) === __low(${V}), 20000, 'the chat open');
        if (s.feature('group-call-grid').keys().length) throw new Error('opening the chat joined a call');
        await __until(() => __chatView()?.querySelector('header .tool.voice-join')?.title === 'Join voice', 20000, 'Join voice in the header');
        return 1;`);
    await shot('ws-chat-open');
    await say('chat-open');

    await heard('wrote-1');
    const read1 = await page(`return await __until(() => __seen('hello from romeo, out of the call'), 60000, 'romeo\\'s words');`);
    await say('read-1', read1);
    await page(`await __write('hello from juliet, out of the call'); return 1;`);

    // Away from the chat (the lobby open): romeo's words count quietly, a mention of her as one.
    await page(`const s = __store();
        await s.openChat(s.state.chats.find((c) => __low(c.jid) === __low(${R})).jid, ${A});
        await __until(() => __low(s.state.openChat) === __low(${R}), 20000, 'the lobby open');
        return 1;`);
    await say('away');
    await heard('wrote-2');
    const quiet = await page(`const r = await __until(() => (__row(${V})?.unread ?? 0) >= 1 ? __row(${V}) : null, 60000, 'the unread');
        await new Promise((ok) => setTimeout(ok, 1000));
        const q = __row(${V});
        return 'notify ' + q.notify + ' unread ' + q.unread + ' mentions ' + (q.unread_mentions ?? 0);`);
    await say('quiet', quiet);
    await heard('wrote-3');
    const mentioned = await page(`await __until(() => (__row(${V})?.unread_mentions ?? 0) >= 1, 60000, () => 'the mention: ' + JSON.stringify(__row(${V})));
        const q = __row(${V});
        const lobby = __deep('aim-mux-lobby')?.shadowRoot;
        const v = lobby?.querySelector('li.voice[data-jid="' + ${V} + '"] aim-mux-voice-channel')?.shadowRoot;
        const badges = v ? [...v.querySelectorAll('.badge')].map((b) => b.textContent).join(',') : 'no lobby';
        console.log('lobby badges on Voice: ' + badges);
        return 'unread ' + q.unread + ' mentions ' + q.unread_mentions;`);
    await shot('ws-chat-unread');
    await say('mentioned', mentioned);

    // Back in the chat, into the call from its header; Chat puts the call's screen aside.
    await page(`const s = __store();
        await s.openChat(__row(${V}).jid, ${A});
        await __until(() => __low(s.state.openChat) === __low(${V}), 20000, 'the chat open again');
        const join = await __until(() => __chatView()?.querySelector('header .tool.voice-join'), 20000, 'Join voice');
        join.click();
        const chatBtn = await __until(() => __deep('aim-group-call-view')?.shadowRoot.querySelector('.controls [data-action="chat"]'), 60000, 'the call screen\\'s Chat');
        await __until(() => s.feature('group-call-grid').call(${A} + String.fromCharCode(10) + __low(${V}))?.phase === 'live', 60000,
            () => 'live: ' + JSON.stringify(s.feature('group-call-grid').keys()));
        chatBtn.click();
        await __until(() => !__deep('aim-group-call-view') && __low(s.state.openChat) === __low(${V}), 20000, 'the screen aside, the chat open');
        await __until(() => __chatView()?.querySelector('header .tool.voice-join')?.title === 'Open call', 20000, 'Open call in the header');
        return 1;`, { gesture: true });
    await shot('ws-chat-in-call');
    await say('in-call');
    await heard('wrote-4');
    const read4 = await page(`return await __until(() => __seen('and now you are in the call'), 60000, 'romeo\\'s words in the call');`);
    await say('read-4', read4);
    await page(`await __write('writing from the call');
        const s = __store();
        if (s.feature('group-call-grid').call(${A} + String.fromCharCode(10) + __low(${V}))?.phase !== 'live') throw new Error('the call ended');
        return 1;`);
    await heard('done', 120_000);
    await page(`await __store().feature('group-call-grid').leave(${A} + String.fromCharCode(10) + __low(${V})); return 1;`).catch(() => undefined);
    console.log('web: done');
} catch (err) {
    failed = true;
    console.error('FAIL', err?.stack ?? err);
    await writeFile(join(state, 'web.failed'), String(err?.message ?? err)).catch(() => undefined);
} finally {
    await dumpLog().catch((e) => console.error('no log:', e?.message ?? e));
    await Promise.all(children.map((c) => new Promise((resolve) => {
        if (c.exitCode !== null || c.signalCode !== null) return resolve();
        c.once('exit', resolve);
        c.kill('SIGKILL');
    })));
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
