/*
 * How long the browser build takes to open a large store, and how long its
 * backend stalls while the store is kept.
 *
 *   node tools/bench-store-seed.mjs build/bench-seed        # once: about 50 MB
 *   CHROME=... node tools/bench-store.mjs dist/web build/bench-seed [--boots 3] [--load 30] [--rate 5]
 *   make bench-store                                        # both, over dist/web
 *
 * The seed (tools/bench-store-seed.mjs) is put into the browser's IndexedDB
 * exactly as the IDBFS build left a store there, so the first boot of a
 * build is what a user who already has that history sees: the IDBFS build
 * reading it all back, an OPFS build migrating it once. The boots after it
 * are the everyday start.
 *
 * Measured, from the page and from the worker:
 *   boots    ms from the backend worker's creation to its `ready`, and to
 *            the answer to the page's `storage.status` (what clears
 *            "Opening your message store…"), per boot;
 *   stalls   with the page up, a request (`account list`) every 50 ms and
 *            --rate offline `message send`s a second (5 by default) over the
 *            seed's 100 chats, each one stored first and so a commit on the
 *            account's store, as an OMEMO catch-up commits per message -- for
 *            --load seconds: the round trips, so a backend frozen by a store
 *            sync shows as the requests it held, and every stall over
 *            100 ms is listed;
 *   bytes    what reached the browser's storage in that time: IndexedDB
 *            `put`s and OPFS sync-handle writes, counted by a few lines put
 *            in front of a copy of the worker script (prelude below), and
 *            per 5 s persistence pass.
 *
 * Chromium over the DevTools protocol with no automation library, as
 * tools/smoke-web.mjs drives it; any Chromium will do (CHROME=...). The
 * build directory is copied, never changed.
 */
import { spawn } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
    const i = args.indexOf(`--${name}`);
    if (i < 0) return dflt;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
};
const BOOTS = Number(opt('boots', 3));
const LOAD_S = Number(opt('load', 30));
const LABEL = opt('label', '');
const RATE = Number(opt('rate', 5));
const [buildDir, seedDir] = args;
if (!buildDir || !seedDir) {
    console.error('usage: node tools/bench-store.mjs <dist/web> <seed-dir> [--boots N] [--load S] [--label L]');
    process.exit(2);
}
const chrome = process.env.CHROME ?? 'chromium';
const manifest = JSON.parse(await readFile(join(seedDir, 'manifest.json'), 'utf8'));

/*
 * Counters in front of the worker script: bytes handed to IndexedDB and to
 * OPFS, posted to the page every 100 ms as `{type: 'bench'}` (the page's
 * transport ignores a type it does not know). A post that comes late is
 * itself the sign of a stall, so the page keeps the gaps too.
 */
const PRELUDE = `
const __bench = { idbPut: 0, idbBytes: 0, idbKeys: {}, opfsWrites: 0, opfsBytes: 0, opfsFlushes: 0 };
if (globalThis.IDBObjectStore) {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
        __bench.idbPut++;
        const c = value && value.contents;
        if (c && c.byteLength) {
            __bench.idbBytes += c.byteLength;
            __bench.idbKeys[key] = (__bench.idbKeys[key] ?? 0) + c.byteLength;
        }
        return put.call(this, value, key);
    };
}
if (globalThis.FileSystemSyncAccessHandle) {
    const w = FileSystemSyncAccessHandle.prototype.write;
    FileSystemSyncAccessHandle.prototype.write = function (buf, o) {
        __bench.opfsWrites++;
        __bench.opfsBytes += buf.byteLength;
        return w.call(this, buf, o);
    };
    const f = FileSystemSyncAccessHandle.prototype.flush;
    FileSystemSyncAccessHandle.prototype.flush = function () {
        __bench.opfsFlushes++;
        return f.call(this);
    };
}
setInterval(() => postMessage({ type: 'bench', ...__bench }), 100);
`;

/* Runs in the page before anything else: the worker it starts, watched. */
const PAGE_HOOK = `(() => {
    const W = window.Worker;
    const b = window.__bench = { t0: 0, ready: 0, fatal: '', stats: null, statsAt: [], pings: new Map(), rtts: [], worker: null };
    window.Worker = class extends W {
        constructor(url, o) {
            super(url, o);
            if (!String(url).includes('tacky-worker')) return;
            b.t0 = performance.now();
            b.worker = this;
            b.statusToken = null;
            b.status = 0;
            const post = this.postMessage.bind(this);
            this.postMessage = (msg, transfer) => {
                const m = msg?.type === 'frame' && b.statusToken === null && /\\["storage","status",\\{\\},(\\d+)\\]/.exec(String(msg.data));
                if (m) b.statusToken = m[1];
                return post(msg, transfer);
            };
            this.addEventListener('message', (ev) => {
                const m = ev.data;
                const now = performance.now();
                if (m?.type === 'ready') b.ready = now;
                else if (m?.type === 'fatal') b.fatal = m.message;
                else if (m?.type === 'bench') { b.stats = m; b.statsAt.push(now); }
                else if (m?.type === 'frame') {
                    if (b.statusToken !== null && !b.status && String(m.data).includes('["result",' + b.statusToken + ',')) b.status = now;
                    for (const x of String(m.data).matchAll(/\\["result",(9\\d{6}),/g)) {
                        const id = Number(x[1]);
                        const sent = b.pings.get(id);
                        if (sent !== undefined) { b.rtts.push([sent, now - sent]); b.pings.delete(id); }
                    }
                }
            });
        }
    };
    const enc = new TextEncoder();
    b.send = (frame) => {
        const json = JSON.stringify(frame);
        b.worker.postMessage({ type: 'frame', data: enc.encode(json).length + '\\n' + json });
    };
})();`;

/* Seeds IndexedDB in IDBFS's format (library_idbfs.js): db '/store', v21. */
const SEED_IDB = (files) => `(async () => {
    const files = ${JSON.stringify(files)};
    const db = await new Promise((res, rej) => {
        const r = indexedDB.open('/store', 21);
        r.onupgradeneeded = () => {
            const s = r.result.createObjectStore('FILE_DATA');
            s.createIndex('timestamp', 'timestamp', { unique: false });
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
    });
    const blobs = {};
    for (const f of files) if (!f.dir) blobs[f.path] = new Uint8Array(await (await fetch('/__seed/' + f.path)).arrayBuffer());
    await new Promise((res, rej) => {
        const tx = db.transaction(['FILE_DATA'], 'readwrite');
        const st = tx.objectStore('FILE_DATA');
        const now = new Date();
        for (const f of files) {
            const e = { timestamp: now, mode: f.mode };
            if (!f.dir) e.contents = blobs[f.path];
            st.put(e, '/store/' + f.path);
        }
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
    });
    db.close();
    return Object.values(blobs).reduce((n, b) => n + b.length, 0);
})()`;

const children = [];
const temps = [];
async function cleanup() {
    await Promise.all(children.map((c) => new Promise((resolve) => {
        if (c.exitCode !== null || c.signalCode !== null) return resolve();
        c.once('exit', resolve);
        c.kill('SIGKILL');
    })));
    for (const t of temps) await rm(t, { recursive: true, force: true, maxRetries: 5 });
}

function waitForLine(stream, re, ms) {
    return new Promise((res, rej) => {
        let buf = '';
        const timer = setTimeout(() => rej(new Error(`no match for ${re} in ${ms}ms:\n${buf}`)), ms);
        stream.setEncoding('utf8');
        stream.on('data', (chunk) => {
            buf += chunk;
            const m = buf.match(re);
            if (m) {
                clearTimeout(timer);
                res(m);
            }
        });
    });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => {
    if (!xs.length) return 0;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

try {
    const site = await mkdtemp(join(tmpdir(), 'anotherim-bench-site-'));
    const profile = await mkdtemp(join(tmpdir(), 'anotherim-bench-profile-'));
    temps.push(site, profile);
    await cp(resolve(buildDir), site, { recursive: true });
    await cp(resolve(seedDir), join(site, '__seed'), { recursive: true });
    const workerJs = join(site, 'tacky', 'tacky-worker.js');
    await writeFile(workerJs, PRELUDE + (await readFile(workerJs, 'utf8')));

    const server = spawn('python3', ['tools/serve.py', site, '0'], { stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(server);
    const [, port] = await waitForLine(server.stdout, /serving .* at http:\/\/localhost:(\d+)\//, 10_000);
    const origin = `http://localhost:${port}`;

    const browser = spawn(chrome, [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0',
        `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    children.push(browser);
    const [, wsUrl] = await waitForLine(browser.stderr, /DevTools listening on (ws:\S+)/, 30_000);
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', () => rej(new Error('could not attach to the browser')), { once: true });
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
        if (msg.error) w.rej(new Error(msg.error.message));
        else w.res(msg.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
        const id = ++nextId;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
    const waitFor = (method, ms) => new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`${method} never fired`)), ms);
        const l = (msg) => {
            if (msg.method === method) {
                clearTimeout(timer);
                listeners.splice(listeners.indexOf(l), 1);
                res(msg);
            }
        };
        listeners.push(l);
    });

    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    const evaluate = async (expression) => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
    };
    const go = async (url) => {
        const loaded = waitFor('Page.loadEventFired', 60_000);
        await send('Page.navigate', { url }, sessionId);
        await loaded;
    };

    // The old store, where the IDBFS build left it.
    await go(`${origin}/__seed/manifest.json`);
    const seeded = await evaluate(SEED_IDB(manifest.files));
    console.log(`seeded IndexedDB with ${seeded} bytes (${manifest.messages} messages, ${manifest.sessions} sessions)`);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_HOOK }, sessionId);

    const GATE = `(async () => {
        const b = window.__bench;
        const deadline = Date.now() + 300000;
        for (;;) {
            if (b.fatal) return { state: 'fatal', detail: b.fatal };
            const body = document.body.textContent ?? '';
            if (body.includes('failed to start')) return { state: 'failed', detail: body.slice(0, 300) };
            const root = document.querySelector('aim-app-shell')?.shadowRoot;
            if (b.status && root && !root.querySelector('.gate')) {
                return { state: 'ready', status: b.status - b.t0, gate: performance.now() - b.t0, ready: b.ready ? b.ready - b.t0 : -1 };
            }
            if (Date.now() > deadline) return { state: 'timeout', detail: root?.textContent?.slice(0, 300) };
            await new Promise((r) => setTimeout(r, 5));
        }
    })()`;

    const boots = [];
    for (let i = 0; i < BOOTS; i++) {
        await go(`${origin}/`);
        const r = await evaluate(GATE);
        if (r.state !== 'ready') throw new Error(`boot ${i + 1}: ${r.state}: ${r.detail}`);
        boots.push(r);
        console.log(`boot ${i + 1}: worker ready ${r.ready.toFixed(0)} ms, storage.status answered ${r.status.toFixed(0)} ms, gate cleared ${r.gate.toFixed(0)} ms after the worker started`);
        // Settle, then let the first persistence pass of this boot go by
        // (it carries the boot's own writes) before the next measurement.
        await sleep(6000);
    }

    // The load: pings and commits, from the last boot's page.
    await evaluate(`(() => {
        const b = window.__bench;
        b.rtts = []; b.statsAt = []; b.pings.clear();
        b.base = { ...b.stats };
        let n = 0;
        b.pinger = setInterval(() => { const id = 9000000 + (++n); b.pings.set(id, performance.now()); b.send(['account', 'list', {}, id]); }, 50);
        let m = 0;
        if (${RATE} > 0) b.writer = setInterval(() => b.send(['message', 'send', { acc: ${JSON.stringify(manifest.account)}, chat: 'peer' + (m % 100) + '@example.test', body: 'bench ' + (++m) + ' ' + 'x'.repeat(300) }]), Math.round(1000 / ${RATE}));
        b.loadStart = performance.now();
    })()`);
    await sleep(LOAD_S * 1000);
    const load = await evaluate(`(async () => {
        const b = window.__bench;
        clearInterval(b.pinger); clearInterval(b.writer);
        await new Promise((r) => setTimeout(r, 1500));
        const now = performance.now();
        const lost = [...b.pings.values()].map((s) => now - s);
        const gaps = [];
        for (let i = 1; i < b.statsAt.length; i++) gaps.push(b.statsAt[i] - b.statsAt[i - 1]);
        const dbs = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [];
        let opfs = [];
        try {
            const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('anotherim-store');
            for await (const [name] of dir.entries()) opfs.push(name);
        } catch { opfs = null; }
        return { rtts: b.rtts.map((r) => r[1]), starts: b.rtts.map((r) => r[0] - b.loadStart), lost, gaps, base: b.base, end: b.stats, dbs, opfs };
    })()`);

    const rtts = load.rtts;
    const stalls = [];
    // A stall is a run of pings held together: one entry per run, its longest.
    for (let i = 0; i < rtts.length; i++) {
        if (rtts[i] <= 100) continue;
        let j = i;
        let worst = rtts[i];
        while (j + 1 < rtts.length && rtts[j + 1] > 100 && load.starts[j + 1] - load.starts[j] < 200) worst = Math.max(worst, rtts[++j]);
        stalls.push({ at: load.starts[i] / 1000, ms: worst });
        i = j;
    }
    const idb = load.end.idbBytes - load.base.idbBytes;
    const opfs = load.end.opfsBytes - load.base.opfsBytes;
    const passes = Math.max(1, Math.round(LOAD_S / 5));
    const summary = {
        label: LABEL,
        store_bytes: seeded,
        boots_status_ms: boots.map((b) => Math.round(b.status)),
        boots_ready_ms: boots.map((b) => Math.round(b.ready)),
        load_seconds: LOAD_S,
        pings: rtts.length,
        unanswered: load.lost.length,
        rtt_p50_ms: Math.round(pct(rtts, 50)),
        rtt_p99_ms: Math.round(pct(rtts, 99)),
        rtt_max_ms: Math.round(Math.max(0, ...rtts, ...load.lost)),
        stalls_over_100ms: stalls.map((s) => `${s.at.toFixed(1)}s:${Math.round(s.ms)}ms`),
        idb_bytes: idb,
        idb_puts: load.end.idbPut - load.base.idbPut,
        opfs_bytes: opfs,
        opfs_writes: load.end.opfsWrites - load.base.opfsWrites,
        opfs_flushes: load.end.opfsFlushes - load.base.opfsFlushes,
        idb_bytes_by_file: Object.fromEntries(Object.entries(load.end.idbKeys).map(([k, v]) => [k, v - (load.base.idbKeys?.[k] ?? 0)]).filter(([, v]) => v > 0)),
        indexeddb_databases: load.dbs,
        opfs_store_files: load.opfs === null ? null : load.opfs.length,
        bytes_per_5s_pass: Math.round((idb + opfs) / passes),
    };
    console.log(JSON.stringify(summary, null, 1));
    ws.close();
} catch (err) {
    console.error('bench failed:', err);
    process.exitCode = 1;
} finally {
    await cleanup();
}
