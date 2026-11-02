/*
 * What an open app keeps hold of under ordinary use, in Chromium (the web
 * build's engine and the Android WebView's): the perf pass of 2026-11-02
 * (the user: "please all the attention on optimization and speed"), idle
 * and memory. tools/perf/soak-webkit.py's cycle (`--steps`: switch chats, a
 * contact typing, details, settings, Contacts, the media viewer, a
 * reconnect, a message in) played on the mock build SOAK_CYCLES times; at
 * SOAK_WARM and every SOAK_EVERY cycles after, a full collection
 * (HeapProfiler.collectGarbage) and then the engine's own counts, which
 * WebKitGTK does not hand out: the JavaScript heap in use
 * (Runtime.getHeapUsage) and the DOM's documents, nodes and event
 * listeners (Memory.getDOMCounters) -- nodes and listeners count those
 * held out of the page too, so a leak of either shows as growth per cycle.
 * Then SOAK_REST ms at rest on an open chat: the page's own wakeups
 * (timers, animation frames) and its CPU (Performance.getMetrics).
 *
 *    docker/run.sh node --experimental-websocket tools/perf/soak-chromium.mjs build/ui-mock
 *    SOAK_CYCLES=40 SOAK_EVERY=10 SOAK_REST=10000 SOAK_ONLY=viewer
 *
 * SOAK_SNAPSHOT=1: a heap snapshot at the first and the last count too, and
 * what grew between them by constructor (count and bytes), the top of it.
 *
 * Nothing is asserted: a measurement, not a check.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const root = process.argv[2] ?? 'build/ui-mock';
readFileSync(join(root, 'index.html'));
const chrome = process.env.CHROME ?? 'chromium';
const CYCLES = Number(process.env.SOAK_CYCLES) || 40;
const EVERY = Number(process.env.SOAK_EVERY) || 10;
const WARM = Number(process.env.SOAK_WARM) || 2;
const REST = Number(process.env.SOAK_REST) || 10000;
const steps = JSON.parse(execFileSync('python3', ['tools/perf/soak-webkit.py', '--steps'], { env: process.env }).toString());

const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitForLine(stream, re, ms) {
    return new Promise((resolve, reject) => {
        let buf = '';
        const t = setTimeout(() => reject(new Error(`timed out waiting for ${re}`)), ms);
        stream.on('data', (d) => {
            buf += d;
            const m = buf.match(re);
            if (m) {
                clearTimeout(t);
                resolve(m);
            }
        });
    });
}

// Wakeups the page asks for, counted from the start.
const PROBE = `(() => {
    const W = window.__wake = { timeout: 0, interval: 0, raf: 0, sites: {} };
    const st = setTimeout, si = setInterval, raf = requestAnimationFrame;
    window.setTimeout = function (fn, ...a) { return st.call(window, typeof fn === 'function' ? ((at) => function (...b) { W.timeout++; W.sites[at] = (W.sites[at] || 0) + 1; return fn.apply(this, b); })('timeout ' + ((new Error().stack || '').split('\\n')[2] || '?').trim()) : fn, ...a); };
    window.setInterval = function (fn, ...a) { return si.call(window, typeof fn === 'function' ? ((at) => function (...b) { W.interval++; W.sites[at] = (W.sites[at] || 0) + 1; return fn.apply(this, b); })('interval ' + ((new Error().stack || '').split('\\n')[2] || '?').trim()) : fn, ...a); };
    window.requestAnimationFrame = function (fn) { return raf.call(window, (t) => { W.raf++; return fn(t); }); };
})();`;

const profile = await mkdtemp(join(tmpdir(), 'anotherim-soak-'));
try {
    const server = spawn('python3', ['tools/serve.py', root, '0'], { stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(server);
    const [, port] = await waitForLine(server.stdout, /serving .* at http:\/\/localhost:(\d+)\//, 10_000);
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
    console.log(`# ${(await send('Browser.getVersion')).product}`);
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const evaluate = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
        if (r.exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
        return r.result.value;
    };
    await send('Page.enable', {}, sessionId);
    await send('Performance.enable', {}, sessionId);
    await send('HeapProfiler.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE }, sessionId);
    await send('Page.navigate', { url: `http://localhost:${port}/?backend=mock&quiet` }, sessionId);
    for (let i = 0; !(await evaluate('!!(window.anotherim && anotherim.store && anotherim.store.state.chats.length > 0)')); i++) {
        if (i > 600) throw new Error('the app did not come up');
        await sleep(100);
    }
    await evaluate(`(() => { ${steps.setup}; return '' })()`);
    await sleep(1500);

    // A heap snapshot as { 'type name': [count, bytes] }.
    const snapshot = async () => {
        let text = '';
        const onChunk = (ev) => {
            const msg = JSON.parse(ev.data);
            if (msg.method === 'HeapProfiler.addHeapSnapshotChunk') text += msg.params.chunk;
        };
        ws.addEventListener('message', onChunk);
        await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }, sessionId);
        ws.removeEventListener('message', onChunk);
        const snap = JSON.parse(text);
        const f = snap.snapshot.meta.node_fields;
        const types = snap.snapshot.meta.node_types[0];
        const [ti, ni, si] = [f.indexOf('type'), f.indexOf('name'), f.indexOf('self_size')];
        const out = {};
        for (let i = 0; i < snap.nodes.length; i += f.length) {
            const type = types[snap.nodes[i + ti]];
            let name = snap.strings[snap.nodes[i + ni]];
            if (type === 'string' || type === 'concatenated string' || type === 'sliced string') name = '(string)';
            else if (type === 'code') name = '(code)';
            else if (name.length > 60) name = name.slice(0, 60) + '…';
            const k = type + ' ' + name;
            const e = out[k] || (out[k] = [0, 0]);
            e[0]++;
            e[1] += snap.nodes[i + si];
        }
        return out;
    };
    const SNAP = process.env.SOAK_SNAPSHOT === '1';
    const snaps = [];
    const samples = [];
    const sample = async (cycle) => {
        for (let i = 0; i < 3; i++) {
            await send('HeapProfiler.collectGarbage', {}, sessionId);
            await sleep(300);
        }
        const heap = await send('Runtime.getHeapUsage', {}, sessionId);
        const dom = await send('Memory.getDOMCounters', {}, sessionId);
        const s = { cycle, heap: heap.usedSize, nodes: dom.nodes, listeners: dom.jsEventListeners, documents: dom.documents };
        samples.push(s);
        if (SNAP && (samples.length === 1 || cycle === CYCLES)) snaps.push([cycle, await snapshot()]);
        console.log(`soak cycle ${cycle}: JS heap ${(s.heap / 1048576).toFixed(2)} MB, DOM nodes ${s.nodes}, event listeners ${s.listeners}, documents ${s.documents}`);
    };
    for (let n = 1; n <= CYCLES; n++) {
        for (const js of steps.cycle) {
            if (!js) {
                await sleep(steps.step * 2);
                continue;
            }
            await evaluate(`(() => { ${js}; return '' })()`);
            await sleep(steps.step);
        }
        if (n === WARM || (n > WARM && (n - WARM) % EVERY === 0) || n === CYCLES) await sample(n);
    }
    const [a, b] = [samples[0], samples[samples.length - 1]];
    const k = b.cycle - a.cycle;
    if (k > 0) {
        const per = (f) => (b[f] - a[f]) / k;
        console.log(`soak growth per cycle over cycles ${a.cycle}..${b.cycle}: JS heap ${(per('heap') / 1024).toFixed(1)} kB, DOM nodes ${per('nodes').toFixed(2)}, ` +
            `event listeners ${per('listeners').toFixed(2)}, documents ${per('documents').toFixed(2)}`);
    }
    // SOAK_INSPECT=<file>: an expression of one's own, its value printed after the cycles.
    if (process.env.SOAK_INSPECT) console.log(await evaluate(readFileSync(process.env.SOAK_INSPECT, 'utf8')));
    if (snaps.length === 2) {
        const [[c0, s0], [c1, s1]] = snaps;
        const grew = Object.keys(s1).map((k) => [k, s1[k][0] - (s0[k]?.[0] ?? 0), s1[k][1] - (s0[k]?.[1] ?? 0)]).filter(([, n, b]) => n > 0 || b > 0);
        grew.sort((x, y) => y[2] - x[2]);
        console.log(`heap snapshot growth, cycles ${c0}..${c1}, by bytes:`);
        for (const [k, n, b] of grew.slice(0, 20)) console.log(`    ${k}: +${n} (${(b / 1024).toFixed(1)} kB)`);
    }
    await evaluate(`(() => { while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close(); anotherim.store.openChat('pavel@another.im'); return '' })()`);
    await sleep(3000);
    const metrics = async () => Object.fromEntries((await send('Performance.getMetrics', {}, sessionId)).metrics.map((m) => [m.name, m.value]));
    const w0 = await evaluate('JSON.parse(JSON.stringify(window.__wake))');
    const m0 = await metrics();
    await sleep(REST);
    const w1 = await evaluate('JSON.parse(JSON.stringify(window.__wake))');
    const m1 = await metrics();
    const secs = m1.Timestamp - m0.Timestamp;
    const rate = (f) => ((w1[f] - w0[f]) / secs).toFixed(1);
    const busy = ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration'].map((f) => `${f.replace('Duration', '').toLowerCase()} ${(((m1[f] - m0[f]) * 1000) / secs).toFixed(1)} ms/s`);
    console.log(`soak rest ${REST} ms on an open chat: timeouts ${rate('timeout')}/s, interval ticks ${rate('interval')}/s, animation frames ${rate('raf')}/s; ${busy.join(', ')}`);
    const woke = Object.entries(w1.sites).map(([k, v]) => [k, v - (w0.sites[k] || 0)]).filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]);
    for (const [k, v] of woke.slice(0, 8)) console.log(`    ${(v / secs).toFixed(2)}/s ${k}`);
    await send('Target.closeTarget', { targetId }).catch(() => undefined);
} catch (err) {
    console.log(`soak: ERROR ${err.message}`);
    process.exitCode = 1;
} finally {
    for (const c of children) c.kill();
    await sleep(500);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
}
