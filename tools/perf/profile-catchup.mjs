/*
 * Where the page's main thread goes under the mock's account catch-up, in
 * Chromium (the WebKit bench, tools/bench-catchup-webkit.py, says how much;
 * WebKitGTK has no profiler to say where). The same scripted burst
 * (`mock.catchupBurst`, ui/src/protocol/mock/catchup.ts) is played into
 * the mock build with the DevTools timeline and the V8 sampling profiler
 * on, and the run is summed up as:
 *
 *   phases   the renderer main thread's time by what it was: script, style
 *            recalculation (with elements styled), layout (with objects
 *            laid out), paint, GC -- totals and counts;
 *   script   the functions with the most self time, mapped back to
 *            ui/src through the build's source maps;
 *   counts   what the page's own counters saw (window.__perf, set by
 *            the probe below): renders by element.
 *
 *   docker/run.sh node tools/perf/profile-catchup.mjs build/ui-mock [--mode archive|live] [--pages 10] [--chats 200] [--reps 5]
 *
 * Nothing is asserted. CHROME=... picks the browser (chromium by default).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
const MODE = opt('mode', 'archive');
// `--spread 1`: each stanza's frames in a task of their own, as the desktop shell hands them over.
const SPREAD = Number(opt('spread', 0));
const PAGES = Number(opt('pages', 10));
const GAP = Number(opt('gap', 1450));
const CHATS = Number(opt('chats', 200));
const REPS = Number(opt('reps', 1));
const SETUP = opt('setup', '');
// `--why aim-chat-view`: what asked that element for its updates, by call site (the frames under requestUpdate).
const WHY = opt('why', '');
// `--eval <js>`: evaluate this in the page once set up (awaited, by value), print it, and play no burst.
const EVAL = opt('eval', '');
const OPEN = opt('open', 'pavel@another.im');
const TOP = Number(opt('top', 25));
const root = resolve(args[0] ?? 'build/ui-mock');
const chrome = process.env.CHROME ?? 'chromium';

const children = [];
const profileDir = await mkdtemp(join(tmpdir(), 'anotherim-perf-'));
async function cleanup() {
    await Promise.all(children.map((c) => new Promise((ok) => {
        if (c.exitCode !== null || c.signalCode !== null) return ok();
        c.once('exit', ok);
        c.kill('SIGKILL');
    })));
    await rm(profileDir, { recursive: true, force: true, maxRetries: 5 });
}

function waitForLine(stream, re, ms) {
    return new Promise((ok, fail) => {
        let buf = '';
        const timer = setTimeout(() => fail(new Error(`no match for ${re} in ${ms}ms:\n${buf}`)), ms);
        stream.setEncoding('utf8');
        stream.on('data', (chunk) => {
            buf += chunk;
            const m = buf.match(re);
            if (m) {
                clearTimeout(timer);
                ok(m);
            }
        });
    });
}

/* Source maps: bundle url -> line -> [[col, source, line]], as the WebKit bench reads them. */
const maps = new Map();
async function sourcemap(url) {
    const m = url.match(/\/(assets\/[^?#]+\.js)$/);
    if (!m) return null;
    if (maps.has(m[1])) return maps.get(m[1]);
    let table = null;
    try {
        const sm = JSON.parse(await readFile(join(root, m[1] + '.map'), 'utf8'));
        const B64 = Object.fromEntries([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i]));
        table = [];
        let src = 0, sline = 0;
        for (const group of sm.mappings.split(';')) {
            let col = 0;
            const row = [];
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
                    row.push([col, sm.sources[src], sline + 1]);
                }
            }
            table.push(row);
        }
    } catch {
        table = null;
    }
    maps.set(m[1], table);
    return table;
}
async function where(frame) {
    const table = await sourcemap(frame.url);
    const fn = frame.functionName || '(anonymous)';
    if (!table) return `${fn} ${frame.url ? frame.url.split('/').pop() : ''}`.trim();
    const row = table[frame.lineNumber] ?? [];
    let best = null;
    for (const r of row) if (r[0] <= frame.columnNumber) best = r;
    if (!best) return fn;
    return `${fn} ${best[1].split('ui/src/').pop().replace(/^(\.\.\/)+/, '')}:${best[2]}`;
}

const PERF_JS = `(() => {
    const P = window.__perf = { renders: {} };
    const def = customElements.define.bind(customElements);
    customElements.define = function (name, cls, o) {
        const p = cls.prototype, orig = p.update;
        if (typeof orig === 'function') Object.defineProperty(p, 'update', { configurable: true, writable: true, value: function (ch) {
            if (P.on) P.renders[name] = (P.renders[name] || 0) + 1;
            return orig.call(this, ch);
        } });
        return def(name, cls, o);
    };
})();`;

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

try {
    const server = spawn('python3', ['tools/serve.py', root, '0'], { stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(server);
    const [, port] = await waitForLine(server.stdout, /serving .* at http:\/\/localhost:(\d+)\//, 10_000);
    const pageUrl = `http://localhost:${port}/?backend=mock&quiet`;

    const browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`, '--window-size=1400,800', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    children.push(browser);
    const [, wsUrl] = await waitForLine(browser.stderr, /DevTools listening on (ws:\S+)/, 30_000);
    const ws = new WebSocket(wsUrl);
    await new Promise((ok, fail) => {
        ws.addEventListener('open', ok, { once: true });
        ws.addEventListener('error', () => fail(new Error('could not attach to the browser')), { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    const listeners = new Set();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === undefined) {
            for (const l of listeners) l(msg);
            return;
        }
        const w = pending.get(msg.id);
        if (!w) return;
        pending.delete(msg.id);
        if (msg.error) w.fail(new Error(msg.error.message));
        else w.ok(msg.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
        const id = ++nextId;
        pending.set(id, { ok, fail });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
    const evaluate = async (s, expression) => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, s);
        if (exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
        return result.value;
    };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    const runs = [];
    for (let rep = 0; rep < REPS; rep++) {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId: s } = await send('Target.attachToTarget', { targetId, flatten: true });
        await send('Page.enable', {}, s);
        await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 800, deviceScaleFactor: 1, mobile: false }, s);
        await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1') } catch (e) {}\n${PERF_JS}` }, s);
        await send('Page.navigate', { url: pageUrl }, s);
        await evaluate(s, `(async () => { for (let i = 0; i < 600; i++) { if (window.anotherim?.store?.state.chats.length > 0) return true; await new Promise((r) => setTimeout(r, 50)); } throw new Error('no chats'); })()`);
        await evaluate(s, `(() => { anotherim.store.openChat('${OPEN}'); ${SETUP}; return '' })()`);
        if (EVAL) {
            // A measurement of its own in the page as set up (a micro-benchmark), printed, and no burst.
            await sleep(2500);
            console.log(`profile-catchup eval rep ${rep + 1}: ${JSON.stringify(await evaluate(s, EVAL))}`);
            await send('Target.closeTarget', { targetId });
            continue;
        }
        if (WHY) {
            await evaluate(s, `(() => {
                const W = window.__why = {};
                const p = customElements.get('${WHY}').prototype;
                const orig = p.requestUpdate;
                p.requestUpdate = function (...a) {
                    const was = this.isUpdatePending;
                    const r = orig.apply(this, a);
                    if (window.__perf.on && !was && this.isUpdatePending) {
                        const st = (a[0] ? String(a[0]) + ': ' : '') + (new Error().stack || '').split('\\n').slice(2, 6).map((l) => l.trim().replace(/^at /, '')).join(' < ');
                        W[st] = (W[st] || 0) + 1;
                    }
                    return r;
                };
                return '';
            })()`);
        }
        await sleep(2500);

        // The timeline and the sampler, then the burst.
        const trace = [];
        const onData = (msg) => { if (msg.method === 'Tracing.dataCollected') trace.push(...msg.params.value); };
        listeners.add(onData);
        await send('Profiler.enable', {}, s);
        await send('Profiler.setSamplingInterval', { interval: 200 }, s);
        await send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack,v8', transferMode: 'ReportEvents' });
        await send('Profiler.start', {}, s);
        const t0 = Date.now();
        const burst = { per: 250, pages: PAGES, gap: GAP, chats: CHATS, open: OPEN, console: 0, mode: MODE === 'live' ? 'live' : 'archive', spread: SPREAD };
        await evaluate(s, `window.__perf.on = true; anotherim.backend.notify('mock', 'catchupBurst', ${JSON.stringify(burst)}); ''`);
        await evaluate(s, `(async () => { while (!(window.__burst && window.__burst.done)) await new Promise((r) => setTimeout(r, 50)); return '' })()`);
        await sleep(3000);
        const wall = Date.now() - t0;
        const { profile } = await send('Profiler.stop', {}, s);
        const done = new Promise((ok) => listeners.add(function l(msg) { if (msg.method === 'Tracing.tracingComplete') { listeners.delete(l); ok(); } }));
        await send('Tracing.end');
        await done;
        listeners.delete(onData);
        const perf = await evaluate(s, `JSON.stringify({ renders: window.__perf.renders, chats: anotherim.store.state.chats.length, frames: window.__burst.frames, why: window.__why || null })`);
        await send('Target.closeTarget', { targetId });

        // The renderer's main thread: the one with the page's RunTasks and FunctionCalls.
        const threads = new Map();
        for (const e of trace) if (e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, e.args.name);
        // Several renderers (the blank page's, the page's own): the busiest one.
        const taskMs = new Map();
        for (const e of trace) if (e.name === 'RunTask' && e.dur) taskMs.set(`${e.pid}:${e.tid}`, (taskMs.get(`${e.pid}:${e.tid}`) ?? 0) + e.dur);
        const mainKey = [...threads].filter(([, n]) => n === 'CrRendererMain').sort((a, b) => (taskMs.get(b[0]) ?? 0) - (taskMs.get(a[0]) ?? 0))[0]?.[0];
        const phases = {};
        const add = (k, d, n = 0) => { const p = (phases[k] ??= { ms: 0, count: 0, n: 0 }); p.ms += d; p.count++; p.n += n; };
        let busy = 0;
        // Style and layout a script forced (read geometry while it was stale), by the script's frame.
        const forced = new Map();
        for (const e of trace) {
            if (`${e.pid}:${e.tid}` !== mainKey || e.ph !== 'X' || !e.dur) continue;
            const d = e.dur / 1000;
            if (e.name === 'RunTask') busy += d;
            else if (e.name === 'UpdateLayoutTree') add('style', d, e.args?.elementCount ?? 0);
            else if (e.name === 'Layout') add('layout', d, e.args?.beginData?.dirtyObjects ?? 0);
            const stack = e.args?.beginData?.stackTrace ?? e.args?.data?.stackTrace;
            if ((e.name === 'UpdateLayoutTree' || e.name === 'Layout') && stack?.length) {
                const f = stack[0];
                const k = `${e.name === 'Layout' ? 'layout' : 'style'} ${await where({ url: f.url, lineNumber: f.lineNumber, columnNumber: f.columnNumber, functionName: f.functionName })}`;
                const v = forced.get(k) ?? [0, 0];
                forced.set(k, [v[0] + 1, v[1] + d]);
            }
            else if (e.name === 'PrePaint' || e.name === 'Paint' || e.name === 'Layerize' || e.name === 'UpdateLayer') add('paint', d);
            else if (e.name === 'FunctionCall' || e.name === 'TimerFire' || e.name === 'EvaluateScript' || e.name === 'v8.callFunction') add('script', d);
            else if (/GC|Scavenge|MarkCompact/.test(e.name)) add('gc', d);
        }
        // Self time by function from the sampler.
        const self = new Map();
        const byId = new Map(profile.nodes.map((n) => [n.id, n]));
        const dts = profile.timeDeltas;
        for (let i = 0; i < profile.samples.length; i++) {
            const n = byId.get(profile.samples[i]);
            const k = await where(n.callFrame);
            self.set(k, (self.get(k) ?? 0) + (dts[i + 1] ?? 0) / 1000);
        }
        runs.push({ busy, wall, phases, self, forced, perf: JSON.parse(perf) });
        console.log(`profile-catchup ${MODE} rep ${rep + 1}: main thread ${busy.toFixed(0)} ms busy over ${wall} ms; ` +
            Object.entries(phases).map(([k, p]) => `${k} ${p.ms.toFixed(0)} ms x${p.count}${p.n ? ` (${p.n} ${k === 'style' ? 'elements' : 'objects'})` : ''}`).join(', '));
    }

    if (!runs.length) process.exit(0);
    const last = runs.at(-1);
    console.log(`profile-catchup ${MODE} x${runs.length}: main thread busy median ${median(runs.map((r) => r.busy)).toFixed(0)} ms ` +
        `(${Math.min(...runs.map((r) => r.busy)).toFixed(0)}..${Math.max(...runs.map((r) => r.busy)).toFixed(0)}); ` +
        ['script', 'style', 'layout', 'paint', 'gc'].map((k) => `${k} ${median(runs.map((r) => r.phases[k]?.ms ?? 0)).toFixed(0)}`).join(', ') + ' ms medians');
    console.log(`    ${last.perf.frames} frames into ${last.perf.chats} chats; renders: ` +
        Object.entries(last.perf.renders).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `${k} x${n}`).join(', '));
    if (last.forced.size) {
        console.log('    style and layout forced by script (last run):');
        for (const [k, [n, ms]] of [...last.forced].sort((a, b) => b[1][1] - a[1][1]).slice(0, 10)) console.log(`      ${ms.toFixed(0).padStart(6)} ms x${n}  ${k}`);
    }
    if (last.perf.why) {
        console.log(`    what asked ${WHY} for an update (a fresh ask that made one pending):`);
        const sites = new Map();
        for (const [st, n] of Object.entries(last.perf.why)) {
            const frames = await Promise.all(st.split(' < ').map(async (f) => {
                const m = f.match(/^(.*?)\s*\(?(https?:[^\s)]+):(\d+):(\d+)\)?$/);
                return m ? where({ url: m[2], lineNumber: Number(m[3]) - 1, columnNumber: Number(m[4]) - 1, functionName: m[1].slice(0, 40) }) : f;
            }));
            const k = frames.join(' < ');
            sites.set(k, (sites.get(k) ?? 0) + n);
        }
        for (const [k, n] of [...sites].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`      x${n}  ${k}`);
    }
    const selfAll = new Map();
    for (const r of runs) for (const [k, v] of r.self) selfAll.set(k, (selfAll.get(k) ?? 0) + v / runs.length);
    console.log('    self time (mean of the runs):');
    for (const [k, v] of [...selfAll].sort((a, b) => b[1] - a[1]).slice(0, TOP)) console.log(`      ${v.toFixed(1).padStart(7)} ms  ${k}`);
} finally {
    await cleanup();
}
