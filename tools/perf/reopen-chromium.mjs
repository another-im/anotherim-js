/*
 * How calm a reopen is on a phone: the Android WebView's engine (Chromium)
 * at a phone's size over the mock, `make reopen-bench`.
 *
 * Two reopens of a world of ~100 chats with a long chat open:
 *
 * - reload: the lock's path (state/device-lock.ts). The phone locks, the
 *   messages close (`storage <Locked> -reason main`), the page reloads
 *   with the open chat kept for it (`aim-lock-chat`), and comes back.
 * - resume: the activity went to the background and came back, no
 *   reload. The page is hidden and frozen (Page.setWebLifecycleState, as
 *   Android freezes a cached app), and back in sight a resumed stream's
 *   backlog arrives (mock catchupBurst mode live).
 *
 * From the moment of the reopen, for REOPEN_MS, every frame is looked at:
 * which pane shows (the list or the chat), the list's rows in order, the
 * feed's rows, how many faces are pictures, and anything that says
 * "Loading". Out of it: the layout shifts (PerformanceObserver
 * layout-shift, CLS), how many times the list and the feed were drawn
 * differently (passes), the list's re-sorts, the frames with a
 * placeholder, the faces that popped in, and the backend's requests by
 * name.
 *
 *    CHROME=/path/to/chromium node tools/perf/reopen-chromium.mjs [build/ui-mock]
 *    REOPEN_RUNS=reload-chat,reload-list,resume-chat,resume-list REOPEN_BIG=100,300,600
 *    REOPEN_LATENCY=8 (ms a request, one at a time, `?latency`) REOPEN_JSON=out.json
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.argv[2] ?? 'build/ui-mock';
const chrome = process.env.CHROME ?? 'chromium';
const runs = (process.env.REOPEN_RUNS ?? 'reload-chat,reload-list,resume-chat,resume-list').split(',');
const latency = process.env.REOPEN_LATENCY ?? '8';
const big = process.env.REOPEN_BIG ?? '100,300,600';
const REOPEN_MS = Number(process.env.REOPEN_MS ?? 6000);
const LONG = 'long@another.im';
const ACC = 'ann@another.im';

// Installed in every document before its own scripts: the observer, the
// request counter (around the backend as boot.ts hands it out), and the
// frame sampler, which starts once `__calm.go()` is called.
const PROBE = String.raw`(() => {
  const C = window.__calm = { shifts: [], cls: 0, req: {}, seq: [], frames: [], on: false, t0: 0 };
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) { if (!C.on || e.hadRecentInput) continue; C.cls += e.value;
      C.shifts.push({ t: Math.round(e.startTime - C.t0), v: +e.value.toFixed(4), src: (e.sources || []).slice(0, 3).map((s) => { const n = s.node; let x = n; let host = ''; while (x && !host) { const r = x.getRootNode && x.getRootNode(); host = r && r.host ? r.host.localName : ''; x = r && r.host; } return (n && n.nodeType === 1 ? n.localName + (n.className && typeof n.className === 'string' ? '.' + n.className.split(' ').filter(Boolean).slice(0, 2).join('.') : '') : String(n && n.nodeName)) + (host ? ' in ' + host : ''); }) }); } })
      .observe({ type: 'layout-shift', buffered: true });
  } catch (e) { C.noLs = String(e); }
  const def = Object.defineProperty;
  Object.defineProperty = function (o, k, d) {
    if (o === globalThis && k === 'anotherim' && d && d.value && d.value.backend) {
      const b = d.value.backend; const r = b.request.bind(b);
      b.request = (m, f, a) => { const key = m + '.' + f; if (key === 'setting.get' && /^omemo_modes_reset:/.test(a && a.key)) return Promise.resolve('1'); if (C.on) { C.req[key] = (C.req[key] || 0) + 1; if (C.seq.length < 400) C.seq.push(Math.round(performance.now() - C.t0) + ' ' + key + (a && a.acc ? ' ' + a.acc : '') + (a && (a.jid || a.chat) ? ' ' + (a.jid || a.chat) : '')); } return r(m, f, a); };
    }
    return def.call(this, o, k, d);
  };
  const shell = () => document.querySelector('aim-app-shell')?.shadowRoot;
  const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth; };
  const faces = (root) => { let pic = 0, all = 0; for (const a of root.querySelectorAll('aim-avatar')) { all++; if (a.shadowRoot?.querySelector('img')) pic++; } return [pic, all]; };
  const sample = () => {
    const s = shell(); const f = { t: Math.round(performance.now() - C.t0) };
    const list = s?.querySelector('aim-chat-list'); const chat = s?.querySelector('aim-chat-view');
    const L = list?.shadowRoot; const V = chat?.shadowRoot;
    const chatShown = !!(V && visible(chat) && anotherim?.store?.state?.openChat);
    f.pane = !s ? 'none' : s.querySelector('aim-welcome, aim-storage-gate') ? 'cover' : chatShown ? 'chat' : visible(list) ? 'list' : 'other';
    if (L && f.pane === 'list') {
      const lis = [...L.querySelectorAll('li[data-jid]')].filter((li) => { const r = li.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
      f.list = lis.map((li) => li.dataset.jid + '|' + (li.querySelector('.preview, .last, .sub')?.textContent || '').trim().slice(0, 20)).join(',');
      f.order = lis.map((li) => li.dataset.jid);
      [f.pic, f.faces] = faces(L);
      f.loading = !!L.querySelector('.spinner, .skeleton, .placeholder, .loading') || lis.length === 0;
    }
    if (V && f.pane === 'chat') {
      const rows = [...V.querySelectorAll('aim-message-row')];
      const sc = V.querySelector('.scroller, .feed, .messages');
      f.feed = rows.length + ':' + (rows[0]?.getAttribute('data-key') || rows[0]?.id || '') + ':' + (rows.at(-1)?.getAttribute('data-key') || rows.at(-1)?.id || '');
      f.top = sc ? Math.round(sc.scrollTop) : -1;
      f.anchor = (() => { for (const r of rows) { const b = r.getBoundingClientRect(); if (b.bottom > 80) return (r.getAttribute('data-key') || '') + '@' + Math.round(b.top); } return ''; })();
      const ld = [...V.querySelectorAll('.history-status, .loading, .spinner')].filter((e) => e.getBoundingClientRect().height > 0); f.loading = ld.length > 0; if (ld.length) f.loadingWhat = ld.map((e) => e.className).join(' ');
      f.loadingText = (V.querySelector('.history-status')?.textContent || '').trim().slice(0, 30);
      [f.pic, f.faces] = faces(V);
    }
    C.frames.push(f);
  };
  let last = -1; const tick = () => { if (!C.on) return; const now = performance.now(); if (now - last > 8) { last = now; try { sample(); } catch (e) { C.err = String(e); } } requestAnimationFrame(tick); };
  setInterval(() => { if (C.on && performance.now() - last > 40) { last = performance.now(); try { sample(); } catch (e) { C.err = String(e); } } }, 16);
  C.go = () => { C.on = true; C.t0 = performance.now(); C.shifts = []; C.cls = 0; C.req = {}; C.seq = []; C.frames = []; requestAnimationFrame(tick); };
  C.stop = () => { C.on = false; };
  if (sessionStorage.getItem('__calm_go') === '1') { sessionStorage.removeItem('__calm_go'); C.go(); C.t0 = 0; }
})()`;

function summarise(name, raw) {
    const frames = raw.frames;
    const out = { name, cls: +raw.cls.toFixed(4), shifts: raw.shifts.length, frames: frames.length };
    const panes = [];
    for (const f of frames) if (panes.at(-1) !== f.pane) panes.push(f.pane);
    out.panes = panes.join('>');
    const listSigs = frames.filter((f) => f.list !== undefined).map((f) => f.list);
    out.listPasses = listSigs.filter((s, i) => i === 0 || s !== listSigs[i - 1]).length;
    let resorts = 0;
    let prev = null;
    for (const f of frames) {
        if (!f.order) continue;
        if (prev) {
            const common = f.order.filter((j) => prev.includes(j));
            const pOrder = prev.filter((j) => common.includes(j));
            if (common.join() !== pOrder.join()) resorts++;
        }
        prev = f.order;
    }
    out.listResorts = resorts;
    const feedSigs = frames.filter((f) => f.feed !== undefined).map((f) => f.feed);
    out.feedPasses = feedSigs.filter((s, i) => i === 0 || s !== feedSigs[i - 1]).length;
    const anchors = frames.filter((f) => f.anchor !== undefined).map((f) => f.anchor);
    out.feedJumps = anchors.filter((s, i) => i > 0 && s !== anchors[i - 1]).length;
    out.loadingFrames = frames.filter((f) => f.loading).length;
    out.loadingTexts = [...new Set(frames.map((f) => f.loadingText).filter(Boolean))];
    const pics = frames.filter((f) => f.pic !== undefined);
    out.facePops = pics.filter((f, i) => i > 0 && f.pane === pics[i - 1].pane && f.faces === pics[i - 1].faces && f.pic > pics[i - 1].pic).length;
    out.firstPaint = frames.find((f) => f.pane === 'list' || f.pane === 'chat')?.t ?? -1;
    out.lastChange = (() => {
        let t = 0;
        for (let i = 1; i < frames.length; i++) {
            const a = frames[i - 1], b = frames[i];
            if (a.pane !== b.pane || a.list !== b.list || a.feed !== b.feed || a.anchor !== b.anchor || a.pic !== b.pic) t = b.t;
        }
        return t;
    })();
    out.req = raw.req;
    out.topShifts = raw.shifts.sort((a, b) => b.v - a.v).slice(0, 6);
    if (raw.err) out.err = raw.err;
    if (raw.noLs) out.noLs = raw.noLs;
    return out;
}

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-reopen-'));
const results = [];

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
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    console.log(`# ${(await send('Browser.getVersion')).product}`);

    for (const kind of runs) {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const run = async (expression) => {
            const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
            if (exceptionDetails) throw new Error(`${kind}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
            return result.value;
        };
        await send('Page.enable', {}, sessionId);
        await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 900, deviceScaleFactor: 1, mobile: true }, sessionId);
        await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
        await send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE }, sessionId);
        await send('Page.navigate', { url: `http://localhost:${port}/?backend=mock&quiet&big=${big}&reopened${latency !== '0' ? `&latency=${latency}` : ''}` }, sessionId);
        const shellUp = `(async () => { for (let i = 0; i < 300 && !(window.anotherim?.store?.state?.chats?.length > 50); i++) await new Promise((r) => setTimeout(r, 50)); return window.anotherim?.store?.state?.chats?.length ?? 0; })()`;
        await run(shellUp);
        await sleep(1500);
        const withChat = kind.endsWith('-chat');
        if (withChat) await run(`anotherim.store.openChat('${LONG}')`);
        await sleep(4000);
        if (kind.startsWith('reload')) {
            // What the lock keeps (state/device-lock.ts keepLockChat), then its close.
            await run(withChat ? `sessionStorage.setItem('aim-lock-chat', JSON.stringify({ acc: '${ACC}', jid: '${LONG}' }))` : `sessionStorage.removeItem('aim-lock-chat')`);
            await run(`sessionStorage.setItem('__calm_go', '1')`);
            await run(`anotherim.backend.notify('mock', 'emit', { module: 'storage', name: 'Locked', args: { reason: 'main' } })`);
            await sleep(REOPEN_MS);
        } else {
            await run(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis || 'visible' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__vis === 'hidden' }); window.__vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('blur')); })()`);
            // The stream went with the frozen process.
            await run(`anotherim.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: '${ACC}', state: 'connecting' } })`);
            await sleep(300);
            await send('Page.setWebLifecycleState', { state: 'frozen' }, sessionId);
            await sleep(3000);
            await send('Page.setWebLifecycleState', { state: 'active' }, sessionId);
            await run(`__calm.go(); window.__vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus'));`);
            // What waited for the page: the stream resumed and its backlog, a few chats' new messages.
            await run(`anotherim.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: '${ACC}', state: 'connected' } })`);
            await run(`anotherim.backend.notify('mock', 'catchupBurst', { pages: 1, gap: 50, chats: 12, mode: 'live' })`);
            await sleep(REOPEN_MS);
        }
        const raw = await run(`(() => { __calm.stop(); return { cls: __calm.cls, shifts: __calm.shifts, req: __calm.req, seq: __calm.seq, frames: __calm.frames, err: __calm.err, noLs: __calm.noLs }; })()`);
        const s = summarise(kind, raw);
        results.push({ ...s, seq: raw.seq, rawFrames: raw.frames });
        console.log(JSON.stringify(s, null, 1));
        await send('Target.closeTarget', { targetId });
    }
} catch (err) {
    console.error('reopen run failed:', err instanceof Error ? err.stack : String(err));
    process.exitCode = 1;
} finally {
    for (const c of children) c.kill('SIGKILL');
    await sleep0(300);
    await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    if (process.env.REOPEN_JSON) await writeFile(process.env.REOPEN_JSON, JSON.stringify(results, null, 1));
}

function sleep0(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
