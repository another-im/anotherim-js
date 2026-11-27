/*
 * peer.mjs -- the second browser of tools/e2e-web-voice: test@example.local
 * in the web build, in a headless Chromium of its own, joins the pairwise
 * voice channel while juliet (browser.mjs) is in it and romeo (native.tcl)
 * is muted, so what each browser decodes from the call is the other
 * browser's microphone (Chromium's fake device: a beep). Both run their
 * frames through the worker's transform (frame E2EE), so a non-silent
 * decoded sound here is juliet's frames decrypted in this page, and hers of
 * ours the other way (browser.mjs). Written: web.peer-joined,
 * web.peer-heard ({energy, packets, decoded, keys}), web.peer-left;
 * waited for: native.room, native.ready-for-peer, web.juliet-heard-peer.
 *
 *   node --experimental-websocket peer.mjs DIST STATE WSS_URL
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile, rename, access, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLEAR_SEND, HELPERS as PROBE, PRELUDE, SCRIPT_ONLY, leaks, race, tone, toneWav } from './probe.mjs';

const [dist = 'dist/web', state = 'build/ws-e2e/state', wss = 'wss://127.0.0.1:55443/ws', neg = '', raceMs = '0', path = ''] = process.argv.slice(2);
const JULIET_HZ = 880, PEER_HZ = 660;
const chrome = process.env.CHROME ?? 'chromium';
const ACC = 'test@example.local';
const log = join(state, 'peer.log');
const say = async (name, text = 'ok') => {
    await writeFile(join(state, `web.${name}.tmp`), text);
    await rename(join(state, `web.${name}.tmp`), join(state, `web.${name}`));
    console.log(`peer: ${name} ${text === 'ok' ? '' : text}`);
};
const heard = async (file, ms = 600_000) => {
    const end = Date.now() + ms;
    for (;;) {
        try {
            await access(join(state, file));
            return (await readFile(join(state, file), 'utf8')) || 'ok';
        } catch {
            /* not yet */
        }
        try {
            await access(join(state, 'web.failed'));
            throw new Error('juliet failed: ' + (await readFile(join(state, 'web.failed'), 'utf8')));
        } catch (e) {
            if (String(e?.message ?? '').startsWith('juliet failed')) throw e;
        }
        if (Date.now() > end) throw new Error(`never came: ${file}`);
        await new Promise((r) => setTimeout(r, 250));
    }
};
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

const HELPERS = PROBE + `
window.__store = () => document.querySelector('aim-app-shell').store;
window.__until = async (fn, ms, what) => {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out: ' + what);
        await new Promise((r) => setTimeout(r, 200));
    }
};
`;

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-ws-peer-'));
let failed = false;
try {
    const server = spawn('python3', ['tools/serve.py', dist, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(server);
    const [, port] = await waitForLine(server.stdout, /serving .* at http:\/\/[^:]+:(\d+)\//, 10_000);
    // Our microphone: a steady 660 Hz tone from a file, not Chromium's fake
    // beep. Juliet's fake microphone beeps the same beep at the same time;
    // played here and picked up again, echo cancellation takes ours for her
    // echo and sends silence (what a first run of this found).
    const wav = join(state, 'peer-tone.wav');
    await writeFile(wav, toneWav(PEER_HZ, 10));
    const browser = spawn(chrome, [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
        '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`,
        '--ignore-certificate-errors',
        '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800', 'about:blank',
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
            const timer = setTimeout(() => (pending.delete(id), reject(new Error(`${method} did not answer`))), ms);
            pending.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
            ws.send(JSON.stringify({ id, method, params, sessionId }));
        });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    listeners.push((msg) => {
        if (msg.method === 'Runtime.consoleAPICalled') {
            void appendFile(log, `[${msg.params.type}] ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}\n`);
        } else if (msg.method === 'Runtime.exceptionThrown') {
            void appendFile(log, `[exception] ${JSON.stringify(msg.params.exceptionDetails).slice(0, 2000)}\n`);
        }
    });
    // The clear control's pass-through worker is a blob: the page's CSP
    // (worker-src 'self') would refuse it; this harness's page only.
    if (neg === 'clear') await send('Page.setBypassCSP', { enabled: true }, sessionId);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE }, sessionId);
    // run.sh's WS_RACE: each audio track's ontrack handled late (probe.mjs race).
    await send('Page.addScriptToEvaluateOnNewDocument', { source: race(raceMs) }, sessionId);
    if (path === 'script') await send('Page.addScriptToEvaluateOnNewDocument', { source: SCRIPT_ONLY }, sessionId);
    if (neg === 'clear') await send('Page.addScriptToEvaluateOnNewDocument', { source: CLEAR_SEND }, sessionId);
    const loaded = new Promise((resolve) => listeners.push((m) => m.method === 'Page.loadEventFired' && resolve()));
    await send('Page.navigate', { url: `http://localhost:${port}/` }, sessionId);
    await loaded;
    const page = async (body, ms = 120_000) => {
        const r = await send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(async () => { ${HELPERS}\n${body} })()` }, sessionId, ms + 5000);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
    };

    await page(`await __until(() => { const r = document.querySelector('aim-app-shell')?.shadowRoot; return r && !r.querySelector('.gate'); }, 180000, 'the app'); return 1;`, 180_000);
    await page(`__store().backend.notify('setting', 'set', { key: 'matrix_rtc_private_focus', value: '1' }); return 1;`);
    await page(`__store().signIn(${JSON.stringify(ACC)}, 'testpass', ${JSON.stringify(wss)});
        await __until(() => __store().state.connState[${JSON.stringify(ACC)}] === 'connected', 60000, 'connected'); return 1;`);
    const [room, vc] = (await heard('native.room')).trim().split(/\s+/);
    await heard('native.ready-for-peer');
    await page(`const s = __store(), acc = ${JSON.stringify(ACC)};
        await s.backend.request('mux', 'join', { acc, room: ${JSON.stringify(room)}, nick: 'mercutio' });
        await s.backend.request('mux', 'channels', { acc, room: ${JSON.stringify(room)} });
        await s.backend.request('muxvoice', 'channel', { acc, jid: ${JSON.stringify(vc)} });
        await s.backend.request('groupcall', 'join', { acc, jid: ${JSON.stringify(vc)} });
        await __until(() => window.__pcs.filter((pc) => pc.connectionState === 'connected').length >= 2, 30000, 'both legs connected');
        return 1;`);
    // Our microphone open (a voice channel may join muted), and what it sends.
    const mic = await page(`const s = __store(), acc = ${JSON.stringify(ACC)}, jid = ${JSON.stringify(vc)};
        await s.backend.request('groupcall', 'set_mute', { acc, jid, enabled: false }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 1000));
        const senders = window.__pcs.flatMap((pc) => pc.getSenders()).filter((x) => x.track && x.track.kind === 'audio');
        const src = [];
        for (const pc of window.__pcs) (await pc.getStats()).forEach((r) => { if (r.type === 'media-source' && r.kind === 'audio') src.push({ level: r.audioLevel, energy: r.totalAudioEnergy }); });
        return JSON.stringify({ senders: senders.map((x) => ({ enabled: x.track.enabled, muted: x.track.muted, state: x.track.readyState, label: x.track.label })), src });`);
    console.log('peer: microphone', mic);
    // The negative control `clear` (run.sh's WS_NEG): our microphone's frames
    // leave in the clear, the sender's transform taken off; juliet must then
    // not hear our tone (browser.mjs).
    if (neg === 'clear') {
        // The app's transform replaced by a pass-through one in a worker of
        // our own (Chromium stops a sender whose transform is just taken
        // away): each frame leaves as the encoder made it.
        const off = await page(`let n = 0;
            const src = 'onrtctransform = (e) => { const t = e.transformer; t.readable.pipeTo(t.writable); };';
            const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
            for (const pc of window.__pcs) for (const x of pc.getSenders()) if (x.track && x.track.kind === 'audio' && x.transform) { x.transform = new RTCRtpScriptTransform(w, {}); n++; }
            // The encoded-streams path: CLEAR_SEND piped them through from the first frame.
            return n + (window.__clearSent || 0);`);
        if (!(Number(off) > 0)) throw new Error('the clear control took no sender: it would prove nothing');
        console.log('peer: our audio sent in the clear (negative control), senders', off);
    }
    await say('peer-joined');
    // Every participant's key here (juliet's and romeo's), then juliet's tone
    // decoded from a track, its frames decrypted by our worker (probe.mjs).
    const heardJuliet = await page(`const s = __store(), acc = ${JSON.stringify(ACC)}, jid = ${JSON.stringify(vc)};
        const k = await __until(async () => {
            const st = (await s.backend.request('groupcall', 'get', { acc, jid }))[0];
            return st?.keys?.state === 'ready' && (st.participants || []).length >= 2 ? st.keys : null;
        }, 40000, 'the call keys ready with juliet and romeo');
        await __waitAudio(1, 30000);
        await new Promise((r) => setTimeout(r, 2000));
        return JSON.stringify({ keys: k.state, mode: k.mode, tracks: await __listen(5000) });`);
    let hj = JSON.parse(heardJuliet);
    let t = tone(hj.tracks, JULIET_HZ);
    // Every listen: no sound a sink hears that our worker did not decrypt (probe.mjs leaks).
    const leaked = leaks(hj.tracks).map((x) => x.id);
    // Juliet's track may be negotiated after romeo's: listened again a few times.
    for (let i = 0; i < 4 && !t.heard; i++) {
        hj = { ...hj, tracks: JSON.parse(await page(`return JSON.stringify(await __listen(4000));`)) };
        t = tone(hj.tracks, JULIET_HZ);
        leaked.push(...leaks(hj.tracks).map((x) => x.id));
    }
    const verdict = { hz: JULIET_HZ, heard: t.heard, expect: true, ok: t.heard && t.track?.enabled === true && leaked.length === 0 && hj.keys === 'ready' && hj.mode === 'pairwise', leaked, keys: hj.keys, mode: hj.mode, track: t.track, tracks: hj.tracks };
    console.log('peer: juliet\'s tone', JSON.stringify(verdict));
    await say('peer-heard', JSON.stringify(verdict));
    await heard('web.juliet-heard-peer');
    await page(`await __store().backend.request('groupcall', 'leave', { acc: ${JSON.stringify(ACC)}, jid: ${JSON.stringify(vc)} });
        await __until(() => window.__pcs.every((pc) => pc.connectionState === 'closed' || pc.signalingState === 'closed'), 20000, 'legs closed');
        return 1;`);
    await say('peer-left');
} catch (err) {
    failed = true;
    console.error('peer FAIL', err?.stack ?? err);
    await writeFile(join(state, 'web.peer-failed'), String(err?.message ?? err)).catch(() => undefined);
} finally {
    await Promise.all(children.map((c) => new Promise((resolve) => {
        if (c.exitCode !== null || c.signalCode !== null) return resolve();
        c.once('exit', resolve);
        c.kill('SIGKILL');
    })));
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
