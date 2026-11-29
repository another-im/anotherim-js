/*
 * browser.mjs -- the web half of tools/perf/first-picture: juliet in the web
 * build (dist/web: the UI and the wasm libtacky) in a real headless Chromium,
 * the senders on libtacky's native client (native.tcl, driven through files:
 * web.cmd.N -> native.res.N). For each scenario the chat is opened the way a
 * reader opens it (`openChat`) and, every animation frame until every
 * picture in view is drawn in full, the page notes when each picture in the
 * viewport first showed anything (a preview: the sender's thumbnail, a kept
 * one, or the picture) and when it showed the picture itself; beside that,
 * the page's own stage marks for each url (state/media-timing.ts: kept
 * thumbnail asked/answered, cache read, download, decryption, decode slot,
 * decode, done, painted).
 *
 *   node --experimental-websocket browser.mjs DIST STATE HOST:PORT
 *
 * Scenarios:
 *   cold     the app closed, 20 pictures sent meanwhile, the app started
 *            again and the chat opened as soon as the chat list shows it
 *            (catch-up running);
 *   live     20 pictures arrive while the app is open on another chat; that
 *            chat opened two seconds after the last one came;
 *   restart  the app started again and the cold chat opened again (the
 *            pictures were drawn in an earlier run).
 * FP_ONLY a space-separated subset; FP_DELAY ms each chunk of the XMPP
 * link waits (default 0). Results: STATE/results.txt (a table per scenario)
 * and STATE/<scenario>.json (everything measured).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile, rename, access, appendFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [dist = 'build/fp/web', state = 'build/fp/state', upstream = '127.0.0.1:55443'] = process.argv.slice(2);
const chrome = process.env.CHROME ?? 'chromium';
const only = (process.env.FP_ONLY ?? '').split(/\s+/).filter(Boolean);
const DELAY = Number(process.env.FP_DELAY || 0);
const ACC = 'juliet@example.local';
const ROMEO = 'romeo@example.local';
const TEST = 'test@example.local';
const log = join(state, 'browser.log');
const t0 = Date.now();
const sec = () => ((Date.now() - t0) / 1000).toFixed(1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cmdN = 0;
async function native(...argv) {
    const n = ++cmdN;
    await writeFile(join(state, `web.cmd.${n}.tmp`), JSON.stringify(argv.map(String)));
    await rename(join(state, `web.cmd.${n}.tmp`), join(state, `web.cmd.${n}`));
    const end = Date.now() + 600_000;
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
    const end = Date.now() + 300_000;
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

// The page reaches the rig's wss endpoint through a relay here, which can slow the link (FP_DELAY).
const [upHost, upPort] = upstream.split(':');
const conns = new Set();
const proxy = net.createServer((c) => {
    const u = net.connect(Number(upPort), upHost);
    conns.add(c);
    conns.add(u);
    const pipe = (a, b) => {
        const q = [];
        let timer = null;
        const flush = () => {
            timer = null;
            while (q.length && q[0].due <= Date.now()) if (!b.destroyed) b.write(q.shift().d); else q.shift();
            if (q.length) timer = setTimeout(flush, Math.max(0, q[0].due - Date.now()));
        };
        a.on('data', (d) => {
            if (!DELAY) return void (b.destroyed || b.write(d));
            q.push({ due: Date.now() + DELAY, d });
            if (q.length === 1 && !timer) flush();
        });
    };
    pipe(c, u);
    pipe(u, c);
    const end = () => {
        c.destroy();
        u.destroy();
        conns.delete(c);
        conns.delete(u);
    };
    for (const s of [c, u]) {
        s.on('close', end);
        s.on('error', end);
    }
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const wss = `wss://127.0.0.1:${proxy.address().port}/ws`;

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-fp-'));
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

const HELPERS = `
const ACC = ${JSON.stringify(ACC)};
window.__store = () => document.querySelector('aim-app-shell').store;
window.__low = (j) => String(j || '').replace(/\\?.*$/, '').toLowerCase();
window.__until = async (fn, ms, what) => {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out: ' + (typeof what === 'function' ? what() : what));
        await new Promise((r) => setTimeout(r, 50));
    }
};
// Every <aim-message-row> under the chat view, through shadow roots but not into a row's own.
window.__rows = () => {
    const out = [];
    const walk = (root) => {
        for (const el of root.querySelectorAll('*')) {
            if (el.localName === 'aim-message-row') { out.push(el); continue; }
            if (el.shadowRoot) walk(el.shadowRoot);
        }
    };
    const v = __chatView()?.shadowRoot;
    if (v) walk(v);
    return out;
};
// The chat view, wherever the shell put it.
window.__chatView = () => {
    const find = (root) => {
        for (const el of root.querySelectorAll('*')) {
            if (el.localName === 'aim-chat-view') return el;
            if (el.shadowRoot) { const f = find(el.shadowRoot); if (f) return f; }
        }
        return null;
    };
    return find(document);
};
// The open chat's scroller: the nearest scrolling box around the rows.
window.__view = () => {
    const rows = __rows();
    const box = { top: 0, bottom: innerHeight };
    let el = rows[0];
    while (el) {
        const p = el.parentElement ?? el.getRootNode()?.host;
        if (!p) break;
        const cs = getComputedStyle(p);
        if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight) {
            const r = p.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom };
        }
        el = p;
    }
    return box;
};
`;

let failed = false;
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
        // The rig's ejabberd serves its uploads without CORS headers (a real
        // deployment adds them, as the web client needs); not what is measured.
        '--disable-web-security',
        '--window-size=1280,900',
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
    const go = async (url) => {
        const loaded = new Promise((resolve) => listeners.push((m) => m.method === 'Page.loadEventFired' && resolve()));
        await send('Page.navigate', { url }, sessionId);
        await loaded;
    };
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
    const appUp = async () => {
        await page(`await __until(() => { const r = document.querySelector('aim-app-shell')?.shadowRoot; return r && !r.querySelector('.gate'); }, 180000, 'the app'); return 1;`, { ms: 180_000 });
        await page(`await __store().backend.request('log', 'set_enabled', { enabled: true }).catch(() => undefined); return 1;`);
    };
    const connected = () =>
        page(`await __until(() => __store().state.connState[ACC] === 'connected', 120000, 'connected: ' + JSON.stringify(__store().state.connState)); return 1;`, { ms: 125_000 });
    const closeSheets = () => page(`for (const k of ['delivery', 'notifications', 'push']) __store().ui.closeKind?.(k); return 1;`).catch(() => undefined);

    /**
     * Open JID's chat and watch the viewport, every frame, until every
     * picture in it is drawn in full (or 30 s): when each first showed
     * anything and when it showed itself, from the open; the page's stage
     * marks for each, from the open too.
     */
    const measure = (jid) =>
        page(`const s = __store();
            const jid = ${JSON.stringify(jid)};
            const t0 = performance.now();
            const open = s.openChat(jid, ACC);
            const seen = new Map();
            const end = t0 + 30000;
            let quietSince = 0;
            const meta = { view: null, firstRow: null, firstPicture: null, rows: 0 };
            for (;;) {
                await new Promise((r) => requestAnimationFrame(() => r()));
                const now = performance.now() - t0;
                if (__low(__chatView()?.chat?.jid) !== __low(jid)) continue;
                if (meta.view === null) meta.view = Math.round(now);
                const view = __view();
                const rowsNow = __rows();
                if (rowsNow.length && meta.firstRow === null) meta.firstRow = Math.round(now);
                meta.rows = rowsNow.length;
                for (const row of rowsNow) {
                    const m = row.message;
                    if (!m || m.retracted) continue;
                    const atts = (m.content?.attachments ?? []).filter((a) => a.type === 'image' && a.url);
                    if (!atts.length) continue;
                    const r = row.getBoundingClientRect();
                    const inView = r.bottom > view.top && r.top < view.bottom && r.height > 0;
                    const img = row.shadowRoot?.querySelector('img.shot');
                    for (const a of atts) {
                        let e = seen.get(a.url);
                        if (!e) { e = { name: a.name, size: a.size, enc: a.url.startsWith('aesgcm:'), thumb: !!a.thumb, visible: null, preview: null, full: null, state: '' }; seen.set(a.url, e); }
                        if (inView && e.visible === null) e.visible = now;
                        if (inView && meta.firstPicture === null) meta.firstPicture = Math.round(now);
                        if (!inView) continue;
                        const tr = s.state.transfers[a.url];
                        e.state = tr?.state ?? '';
                        const drawn = img && img.complete && img.naturalWidth > 0;
                        if (drawn && e.preview === null) e.preview = now;
                        if (drawn && tr?.state === 'done' && img.getAttribute('src') === tr.src && e.full === null) e.full = now;
                    }
                }
                const vis = [...seen.values()].filter((e) => e.visible !== null);
                const doneAll = vis.length > 0 && vis.every((e) => e.full !== null || e.state === 'failed' || e.state === 'idle');
                if (doneAll) { if (!quietSince) quietSince = now; } else quietSince = 0;
                if ((doneAll && now - quietSince > 500) || performance.now() > end) break;
            }
            await open;
            const marks = new Map(s.mediaTimings().map((t) => [t.url, t]));
            const out = [];
            for (const [url, e] of seen) {
                const t = marks.get(url);
                const at = {};
                if (t) for (const [k, v] of Object.entries(t.at)) at[k] = Math.round(v - t0);
                out.push({ ...e, visible: e.visible === null ? null : Math.round(e.visible), preview: e.preview === null ? null : Math.round(e.preview), full: e.full === null ? null : Math.round(e.full), via: t?.via ?? '', at });
            }
            return { meta, rows: out };`, { ms: 40_000 });

    const table = (name, { meta, rows }) => {
        const vis = rows.filter((r) => r.visible !== null);
        const pct = (xs, p) => {
            const v = xs.filter((x) => x !== null).sort((a, b) => a - b);
            return v.length ? v[Math.min(v.length - 1, Math.floor((p / 100) * v.length))] : null;
        };
        const lines = [`== ${name}: chat view ${meta.view} ms, first row ${meta.firstRow} ms, first picture row in view ${meta.firstPicture} ms (${meta.rows} rows drawn); ${vis.length} pictures in view of ${rows.length}; preview max ${pct(vis.map((r) => r.preview), 100)} ms, full median ${pct(vis.map((r) => r.full), 50)} ms, full max ${pct(vis.map((r) => r.full), 100)} ms`];
        lines.push(['name', 'enc', 'thumb', 'via', 'visible', 'preview', 'full', 'want', 'kept-ask', 'kept-answer', 'cache-read', 'download-start', 'download-done', 'decrypt-done', 'decode-wait', 'decode-start', 'decode-done', 'done', 'paint'].join('\t'));
        for (const r of vis) {
            lines.push([r.name, r.enc ? 'omemo' : 'plain', r.thumb ? 'y' : '-', r.via, r.visible, r.preview, r.full,
                ...['want', 'kept-ask', 'kept-answer', 'cache-read', 'download-start', 'download-done', 'decrypt-done', 'decode-wait', 'decode-start', 'decode-done', 'done', 'paint'].map((k) => r.at[k] ?? '')].join('\t'));
        }
        return lines.join('\n');
    };
    const scenario = async (name, fn) => {
        if (only.length && !only.includes(name)) return;
        console.log(`${sec()} >>> ${name}`);
        try {
            const rows = await fn();
            await writeFile(join(state, `${name}.json`), JSON.stringify(rows, null, 1));
            const t = table(name, rows);
            console.log(t);
            results.push(t);
            await appendFile(join(state, 'results.txt'), t + '\n\n');
        } catch (err) {
            failed = true;
            const line = `FAIL ${name}: ${err?.message ?? err}`;
            console.log(line);
            results.push(line);
            await appendFile(join(state, 'results.txt'), line + '\n');
        }
    };
    /** The app's chat with JID listed and its newest row a picture (all N in), or the timeout. */
    const listed = (jid, ms = 120000) =>
        page(`await __until(() => __store().state.chats.some((c) => __low(c.jid) === ${JSON.stringify(jid)}), ${ms}, 'the chat in the list'); return 1;`, { ms: ms + 5000 });

    await go(pageUrl);
    await appUp();
    await nativeUp();
    await native('ping');
    await page(`__store().signIn(ACC, 'julietpass', ${JSON.stringify(wss)}); return 1;`);
    await connected();
    await sleep(1500);
    await closeSheets();
    console.log(`${sec()} web: signed in over ${wss}`);
    // Both senders encrypt to the web device too.
    await native('devices', ROMEO, 2);
    await native('devices', TEST, 2);

    await scenario('cold', async () => {
        await go('about:blank');
        await sleep(2000);
        const took = await native('send', ROMEO, 'cold');
        console.log(`${sec()} romeo sent 20 in ${took} ms`);
        await go(pageUrl);
        await appUp();
        await listed(ROMEO);
        return measure(ROMEO);
    });
    await scenario('live', async () => {
        await connected();
        await page(`await __store().openChat(${JSON.stringify(ROMEO)}, ACC); return 1;`);
        const took = await native('send', TEST, 'live');
        console.log(`${sec()} test sent 20 in ${took} ms`);
        await listed(TEST);
        await sleep(2000);
        return measure(TEST);
    });
    await scenario('restart', async () => {
        await go('about:blank');
        await sleep(1000);
        await go(pageUrl);
        await appUp();
        await listed(ROMEO);
        return measure(ROMEO);
    });
} catch (err) {
    failed = true;
    console.error('FAIL', err?.stack ?? err);
    await appendFile(join(state, 'results.txt'), `FAIL harness: ${err?.message ?? err}\n`).catch(() => undefined);
} finally {
    console.log('\n' + results.join('\n\n'));
    await Promise.all(children.map((c) => new Promise((resolve) => {
        if (c.exitCode !== null || c.signalCode !== null) return resolve();
        c.once('exit', resolve);
        c.kill('SIGKILL');
    })));
    proxy.close();
    for (const s of conns) s.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
