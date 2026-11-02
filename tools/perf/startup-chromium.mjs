/*
 * The main window's start-up in Chromium -- the Android System WebView's
 * engine -- with the CPU slowed down as a phone's: the performance pass of
 * 2026-11-02 (the user: "please all the attention on optimization and
 * speed"). No emulator or device is at hand on the build machine, so this
 * is the stand-in for the apk's cold start to first paint: the mock build
 * (build/ui-mock) at a phone's size, each run in a fresh browser context
 * (no HTTP cache and no V8 code cache, as the Tauri WebView on Android has
 * none for its asset protocol), the CPU throttled STARTUP_CPU times (6 by
 * default, about a mid-range Android phone against this machine's cores).
 *
 * The same marks as tools/perf/startup-ab-webkit.py, from navigation start:
 * pack (with STARTUP_LANG: the language pack's chunk in to the language in
 * force, its parse and evaluation), defined (boot's module graph in), chats (the store holds chats), list
 * (the first chat-list row in a frame), busy and longest (the main thread);
 * and the page's own counters over the load (Performance.getMetrics):
 * script (ScriptDuration), layout and style.
 *
 *    CHROME=chromium node --experimental-websocket tools/perf/startup-chromium.mjs [build/ui-mock [other-tree ...]]
 *    STARTUP_REPS=9 STARTUP_CPU=6
 *
 * STARTUP_PROFILE=1: V8's sampling profiler over each counted run too, and
 * the self time summed by source file and by function (mapped through the
 * source maps beside the mock build's chunks) printed at the end.
 *
 * The browser build (dist/web, the wasm worker behind it) takes
 * STARTUP_QUERY= (empty: no ?backend=mock) and STARTUP_UNTIL="welcome" (the
 * welcome screen, which a fresh profile gets once the worker has answered
 * storage.status, in place of the first chat-list row); its worker's
 * fetches are reported too (wasm, data: when each was in, from the worker's
 * start), and STARTUP_CPU=1 leaves the CPU as it is.
 *
 * Several trees are run in turn, A B A B ..., so the machine's load weighs
 * on each alike. Nothing is asserted: a benchmark.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const roots = process.argv.slice(2).length ? process.argv.slice(2) : ['build/ui-mock'];
const chrome = process.env.CHROME ?? 'chromium';
const REPS = Number(process.env.STARTUP_REPS) || 9;
const CPU = Number(process.env.STARTUP_CPU) || 6;
const PROFILE = process.env.STARTUP_PROFILE === '1';
const QUERY = process.env.STARTUP_QUERY ?? '?backend=mock&quiet';
// STARTUP_LANG=ru: the page in that language (its pack is a chunk of its own,
// fetched before boot); STARTUP_NET=<latency ms>,<kbit/s down>: a network
// like a phone's (Network.emulateNetworkConditions) instead of localhost.
const LANG = process.env.STARTUP_LANG ?? '';
const NET = (process.env.STARTUP_NET ?? '').split(',').map(Number);
const UNTIL = process.env.STARTUP_UNTIL === 'welcome'
    ? "shell && shell.shadowRoot && shell.shadowRoot.querySelector('aim-welcome')"
    : "(() => { const list = shell && shell.shadowRoot && shell.shadowRoot.querySelector('aim-chat-list'); return list && list.shadowRoot && list.shadowRoot.querySelector('li'); })()";

// A chunk's source map as, per generated line, sorted [column, source, line].
const B64 = Object.fromEntries([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i]));
const maps = new Map();
function mapOf(file) {
    if (maps.has(file)) return maps.get(file);
    let table = null;
    try {
        const map = JSON.parse(readFileSync(file + '.map', 'utf8'));
        table = [];
        let src = 0, sline = 0;
        for (const group of map.mappings.split(';')) {
            const row = [];
            let col = 0;
            for (const seg of group.split(',')) {
                if (!seg) continue;
                const vals = [];
                let shift = 0, acc = 0;
                for (const ch of seg) {
                    const d = B64[ch];
                    acc += (d & 31) << shift;
                    if (d & 32) { shift += 5; continue; }
                    vals.push(acc & 1 ? -(acc >> 1) : acc >> 1);
                    acc = shift = 0;
                }
                col += vals[0];
                if (vals.length >= 4) {
                    src += vals[1];
                    sline += vals[2];
                    row.push([col, map.sources[src].replace(/^(\.\.\/)+/, ''), sline + 1]);
                }
            }
            table.push(row);
        }
    } catch {
        table = null;
    }
    maps.set(file, table);
    return table;
}
function where(root, url, line, col) {
    const m = /\/(assets\/[^/?#]+\.js)/.exec(url);
    // Not a chunk of the UI's (the worker's scripts, minified on one line): the column says where.
    if (!m) return [url ? url.replace(/^.*\//, '') : '(native)', url && /\.m?js$/.test(url) ? `${line + 1}:${col}` : 0];
    const row = mapOf(join(root, m[1]))?.[line] ?? [];
    let hit = null;
    for (const r of row) if (r[0] <= col) hit = r; else break;
    return hit ? [hit[1], hit[2]] : [m[1], line + 1];
}
const selfBy = roots.map(() => ({ file: new Map(), fn: new Map(), total: 0 }));
const wselfBy = roots.map(() => ({ file: new Map(), fn: new Map(), total: 0 }));

const PROBE = `
try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1'); if ('${LANG}') localStorage.setItem('anotherim.language', '${LANG}') } catch (e) {}
(() => {
    const S = window.__startup = { busy: [], last: performance.now(), on: true };
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
        const now = performance.now();
        if (now - S.last > 2) S.busy.push([S.last, now]);
        S.last = now;
        if (S.on) ch.port2.postMessage(0);
    };
    ch.port2.postMessage(0);
    customElements.whenDefined('aim-app-shell').then(() => { S.defined = performance.now(); });
    // The language pack in force (i18n/index.ts setLanguage marks <html lang>).
    new MutationObserver(() => { if (!S.lang && document.documentElement.lang && document.documentElement.lang !== 'en') S.lang = performance.now(); })
        .observe(document, { attributes: true, subtree: true, attributeFilter: ['lang'] });
    const frame = () => {
        const a = window.anotherim;
        if (!S.chats && a && a.store && a.store.state.chats.length) S.chats = performance.now();
        const shell = document.querySelector('aim-app-shell');
        if (${UNTIL}) {
            S.list = performance.now();
            S.on = false;
            return;
        }
        requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
})();`;
const REPORT = `(() => {
    const S = window.__startup;
    const js = performance.getEntriesByType('resource').filter((e) => e.responseEnd <= S.list && /\\.m?js$/.test(e.name));
    const busy = S.busy.filter(([a]) => a < S.list);
    const pack = performance.getEntriesByType('resource').find((x) => /assets\\/(ru|uk|et|es)-/.test(x.name));
    return { pack: pack && S.lang ? S.lang - pack.responseEnd : 0, defined: S.defined, chats: S.chats || S.list, list: S.list,
        busy: busy.reduce((s, [a, b]) => s + Math.min(b, S.list) - a, 0),
        longest: busy.reduce((m, [a, b]) => Math.max(m, b - a), 0),
        js: js.reduce((s, e) => s + (e.decodedBodySize || 0), 0), chunks: js.length };
})()`;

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

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-startup-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const med = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
try {
    const ports = [];
    for (const root of roots) {
        readFileSync(join(root, 'index.html'));
        const server = spawn('python3', ['tools/serve.py', root, '0'], { stdio: ['ignore', 'pipe', 'ignore'] });
        children.push(server);
        ports.push((await waitForLine(server.stdout, /serving .* at http:\/\/localhost:(\d+)\//, 10_000))[1]);
    }
    const browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], {
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    children.push(browser);
    const [, wsUrl] = await waitForLine(browser.stderr, /DevTools listening on (ws:\S+)/, 30_000);
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', () => reject(new Error('could not attach to the browser')), { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        const waiter = msg.id !== undefined && pending.get(msg.id);
        if (!waiter) return;
        pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message));
        else waiter.resolve(msg.result);
    });
    const send = (method, params = {}, sessionId) =>
        new Promise((resolve, reject) => {
            const id = ++nextId;
            pending.set(id, { resolve, reject });
            ws.send(JSON.stringify({ id, method, params, sessionId }));
        });
    console.log(`# ${(await send('Browser.getVersion')).product}, CPU throttled ${CPU}x${NET[0] > 0 ? `, network ${NET[0]} ms ${NET[1] || 20000} kbit/s` : ''}${LANG ? `, in ${LANG}` : ''}`);

    let r_profile = null;
    let r_wprofile = null;
    const workers = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.method !== 'Target.attachedToTarget' || !workers.has(msg.sessionId)) return;
        const ws_ = msg.params.sessionId;
        workers.get(msg.sessionId).push(ws_);
        const go = () => send('Runtime.runIfWaitingForDebugger', {}, ws_).catch(() => undefined);
        // A paused worker answers nothing but the resume, so the profiler starts just after it.
        void go().then(() => PROFILE && send('Profiler.enable', {}, ws_).then(() => send('Profiler.start', {}, ws_))).catch(() => undefined);
    });
    const once = async (port) => {
        const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
        const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)).result.value;
        await send('Page.enable', {}, sessionId);
        await send('Performance.enable', {}, sessionId);
        await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, sessionId);
        if (CPU > 1) await send('Emulation.setCPUThrottlingRate', { rate: CPU }, sessionId);
        if (NET[0] > 0) {
            await send('Network.enable', {}, sessionId);
            await send('Network.emulateNetworkConditions', { offline: false, latency: NET[0], downloadThroughput: ((NET[1] || 20000) * 1024) / 8, uploadThroughput: ((NET[1] || 20000) * 1024) / 8 }, sessionId);
        }
        await send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE }, sessionId);
        // The backend's worker, when there is one: attached paused, so its fetches are seen from its start.
        workers.set(sessionId, []);
        await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
        const metrics = async () => Object.fromEntries((await send('Performance.getMetrics', {}, sessionId)).metrics.map((m) => [m.name, m.value]));
        if (PROFILE) {
            await send('Profiler.enable', {}, sessionId);
            await send('Profiler.setSamplingInterval', { interval: 200 }, sessionId);
            await send('Profiler.start', {}, sessionId);
        }
        const m0 = await metrics();
        await send('Page.navigate', { url: `http://localhost:${port}/${QUERY}` }, sessionId);
        const t0 = Date.now();
        while (!(await evaluate('!!(window.__startup && window.__startup.list)'))) {
            if (Date.now() - t0 > 120_000) throw new Error('no first screen after 120 s');
            await sleep(100);
        }
        const m1 = await metrics();
        if (PROFILE) r_profile = (await send('Profiler.stop', {}, sessionId)).profile;
        const r = await evaluate(REPORT);
        for (const w of workers.get(sessionId) ?? []) {
            const got = await send('Runtime.evaluate', { returnByValue: true, expression:
                "performance.getEntriesByType('resource').filter((e) => /tacky\\.(wasm|data|mjs)$/.test(e.name)).map((e) => [e.name.replace(/^.*\\//, ''), e.responseEnd])" }, w).catch(() => null);
            for (const [name, end] of got?.result?.value ?? []) r[name.replace(/^tacky\./, 'worker ')] = end;
            if (PROFILE) r_wprofile = (await send('Profiler.stop', {}, w).catch(() => null))?.profile ?? null;
        }
        workers.delete(sessionId);
        const d = (k) => ((m1[k] ?? 0) - (m0[k] ?? 0)) * 1000;
        Object.assign(r, { script: d('ScriptDuration'), layout: d('LayoutDuration'), style: d('RecalcStyleDuration') });
        await send('Target.closeTarget', { targetId });
        await send('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined);
        return r;
    };
    const KEYS = ['pack', 'defined', 'chats', 'list', 'busy', 'longest', 'script', 'layout', 'style'];
    const WKEYS = ['worker mjs', 'worker wasm', 'worker data'];
    const runs = roots.map(() => []);
    for (let i = 0; i <= REPS; i++) {
        for (let n = 0; n < roots.length; n++) {
            const r = await once(ports[n]);
            console.log(`${'ABCDEFGH'[n]} run ${i}${i ? '' : ' (warm-up, not counted)'}: ${[...KEYS, ...WKEYS].filter((k) => k in r).map((k) => `${k} ${r[k].toFixed(1).padStart(7)}`).join('  ')}  js ${(r.js / 1024).toFixed(1)} KiB in ${r.chunks}`);
            if (i) runs[n].push(r);
            for (const [prof, agg] of [[r_profile, selfBy[n]], [r_wprofile, wselfBy[n]]]) {
                if (!i || !prof) continue;
                const nodes = new Map(prof.nodes.map((x) => [x.id, x]));
                prof.samples.forEach((id, k) => {
                    const dt = (prof.timeDeltas[k] ?? 0) / 1000 / REPS;
                    const cf = nodes.get(id).callFrame;
                    const [file, line] = where(roots[n], cf.url, cf.lineNumber, cf.columnNumber);
                    const fn = `${cf.functionName || '(anonymous)'} ${file}:${line}`;
                    agg.total += dt;
                    agg.file.set(file, (agg.file.get(file) ?? 0) + dt);
                    agg.fn.set(fn, (agg.fn.get(fn) ?? 0) + dt);
                });
            }
        }
    }
    const load = readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' ');
    roots.forEach((root, n) => {
        console.log(`${'ABCDEFGH'[n]} = ${root}: median of ${REPS} (min..max), ms (CPU ${CPU}x); load ${load}:`);
        for (const k of [...KEYS, ...WKEYS].filter((key) => key in runs[n][0])) {
            const xs = runs[n].map((r) => r[k]);
            console.log(`  ${k.padEnd(8)} ${med(xs).toFixed(1).padStart(7)}  (${Math.min(...xs).toFixed(1)}..${Math.max(...xs).toFixed(1)})`);
        }
        console.log(`  js       ${(runs[n][0].js / 1024).toFixed(1).padStart(7)} KiB in ${runs[n][0].chunks} chunks`);
        if (PROFILE) {
            const top = (m, k) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k);
            for (const [what, agg] of [['page', selfBy[n]], ['worker', wselfBy[n]]]) {
                if (!agg.total) continue;
                console.log(`  ${what} profile, self ms per run (of ${agg.total.toFixed(0)} sampled), by file:`);
                for (const [f, ms] of top(agg.file, 25)) console.log(`    ${ms.toFixed(1).padStart(7)}  ${f}`);
                console.log('  by function:');
                for (const [f, ms] of top(agg.fn, 30)) console.log(`    ${ms.toFixed(1).padStart(7)}  ${f}`);
            }
        }
    });
    ws.close();
} finally {
    for (const c of children) c.kill();
    await Promise.all(children.map((c) => (c.exitCode === null && c.signalCode === null ? new Promise((r) => c.once('exit', r)) : undefined)));
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
