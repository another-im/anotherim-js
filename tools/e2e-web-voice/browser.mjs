/*
 * browser.mjs -- the web half of tools/e2e-web-voice: juliet in the web build
 * (dist/web: the UI and the wasm libtacky, whose LiveKit client drives the
 * page's RTCPeerConnections) in a real headless Chromium, in a MUX voice
 * channel with romeo on the native backend (native.tcl). Chromium's fake
 * devices give a microphone and a "screen" with sound (getDisplayMedia's
 * fake capture: a picture and a tone); the clicks are the call screen's own
 * buttons. The halves meet through files in the state directory: web.<step>
 * written here, native.<step> waited for.
 *
 *   node --experimental-websocket browser.mjs DIST STATE WSS_URL
 *
 * Chromium over the DevTools protocol with no automation library, as
 * tools/smoke-web.mjs. CHROME names the browser (chromium).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile, rename, access, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HELPERS as PROBE, PRELUDE, SCRIPT_ONLY, leaks, race, tone, toneWav } from './probe.mjs';

const [dist = 'dist/web', state = 'build/ws-e2e/state', wss = 'wss://127.0.0.1:55443/ws', neg = '', raceMs = '0', path = ''] = process.argv.slice(2);
/*
 * NEG, a negative control (run.sh's WS_NEG): `clear`, romeo's frames and
 * the second browser's sent in the clear (no transform on the sender);
 * `wrongkey`, romeo encrypting under a key nobody was given. What the
 * receivers then hear must NOT pass the same check: no tone, the frames
 * dropped by the worker. Unset: every check must pass.
 */
const ROMEO_HZ = 440, JULIET_HZ = 880, PEER_HZ = 660;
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

/**
 * What a listen says of the tone HZ: {heard, expect, ok, track, tracks}.
 * heard: probe.mjs's tone check on some track. expect: whether this run
 * must hear it (false under a negative control). ok: heard === expect, and
 * under a negative control also frames came (packets) and the worker
 * decrypted none of them (dropped > 0, ok 0 on every track that got some);
 * always, no track leaked (probe.mjs leaks: heard, yet nothing decrypted).
 */
function verdict(tracks, hz, expect) {
    const t = tone(tracks, hz);
    // Never, positive run or negative control: sound a sink hears that the worker did not decrypt.
    const leaked = leaks(tracks);
    let ok = t.heard === expect && leaked.length === 0;
    // A track heard is still on at the end of the listen (not turned off again).
    if (expect) ok = ok && t.track?.enabled === true;
    if (!expect) {
        const fed = tracks.filter((x) => x.packets > 0);
        ok = ok && fed.length > 0 && fed.some((x) => x.dropped > 0) && fed.every((x) => x.ok === 0 || !(Math.abs(x.peakHz - hz) <= 15));
    }
    return { hz, heard: t.heard, expect, ok, leaked: leaked.map((x) => x.id), track: t.track, tracks };
}

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-ws-e2e-'));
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
const HELPERS = PROBE + `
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
        if (Date.now() > end) throw new Error('timed out: ' + what);
        await new Promise((r) => setTimeout(r, 200));
    }
};
window.__sent = async (track) => {
    for (const pc of window.__pcs) {
        for (const s of pc.getSenders()) {
            if (s.track !== track) continue;
            const st = await s.getStats();
            let bytes = 0;
            st.forEach((r) => { if (r.type === 'outbound-rtp') bytes += r.bytesSent || 0; });
            return bytes;
        }
    }
    return -1;
};
`;

let failed = false;
let dumpLog = async () => undefined;
/** WebSocket frames per socket and direction, said in browser.log at the end. */
const frames = new Map();
try {
    const server = spawn('python3', ['tools/serve.py', dist, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(server);
    const [, port] = await waitForLine(server.stdout, /serving .* at http:\/\/[^:]+:(\d+)\//, 10_000);
    const pageUrl = `http://localhost:${port}/`;

    // Juliet's microphone: a steady tone of her own (the second browser
    // listens for it), not Chromium's fake beep.
    const wav = join(state, 'juliet-tone.wav');
    await writeFile(wav, toneWav(JULIET_HZ, 10));
    const browser = spawn(chrome, [
        `--use-file-for-fake-audio-capture=${wav}`,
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
    // The worker's WebSockets (the XMPP stream's and the SFU's), in browser.log.
    listeners.push((msg) => {
        if (msg.method === 'Target.attachedToTarget') {
            const sub = msg.params.sessionId;
            void appendFile(log, `[target] ${msg.params.targetInfo.type} ${msg.params.targetInfo.url}\n`);
            void send('Network.enable', {}, sub).catch(() => undefined);
            void send('Runtime.enable', {}, sub).catch(() => undefined);
            void send('Runtime.runIfWaitingForDebugger', {}, sub).catch(() => undefined);
        } else if (/^Network\.webSocket/.test(msg.method ?? '')) {
            const p = msg.params;
            const what = p.url ?? p.response?.status ?? p.errorMessage ?? (p.response?.payloadData ? `${p.response.opcode} ${String(p.response.payloadData).length}B` : '');
            if (/Frame(Sent|Received)$/.test(msg.method)) {
                const k = `${p.requestId} ${msg.method.replace('Network.webSocket', '')}`;
                frames.set(k, (frames.get(k) ?? 0) + 1);
                // The SFU's: each frame's first protobuf tag (SignalRequest/SignalResponse field), for the log.
                if (p.response?.opcode === 2) {
                    const b = Buffer.from(p.response.payloadData, 'base64');
                    void appendFile(log, `[lk] ${msg.method.replace('Network.webSocket', '')} ${p.requestId} field ${b[0] >> 3}${b[0] & 0x80 ? '+' + (b[1] << 4) : ''} ${b.length}B\n`);
                }
            } else void appendFile(log, `[ws] ${msg.method} ${p.requestId} ${String(what).replace(/access_token=[^&]*/, 'access_token=…')}\n`);
        }
    });
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
    await send('Network.enable', {}, sessionId);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE }, sessionId);
    // run.sh's WS_RACE: each audio track's ontrack handled late (probe.mjs race).
    await send('Page.addScriptToEvaluateOnNewDocument', { source: race(raceMs) }, sessionId);
    if (path === 'script') await send('Page.addScriptToEvaluateOnNewDocument', { source: SCRIPT_ONLY }, sessionId);
    const loaded = new Promise((resolve) => listeners.push((m) => m.method === 'Page.loadEventFired' && resolve()));
    await send('Page.navigate', { url: pageUrl }, sessionId);
    await loaded;

    /** Evaluate EXPR (an async function body) in the page; its value, or its error thrown here. */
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

    // The app up: the storage gate cleared.
    await page(`await __until(() => { const r = document.querySelector('aim-app-shell')?.shadowRoot; return r && !r.querySelector('.gate'); }, 180000, 'the app'); return 1;`, { ms: 180_000 });
    // libtacky's own log, read back into libtacky-web.log at the end.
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
        const ev = await page(`return (window.__ev || []).join(String.fromCharCode(10));`, { ms: 10_000 });
        await writeFile(join(state, 'web-events.log'), ev);
    };
    // A loopback SFU is a test rig's (ws:, private address): allowed, as native.tcl does.
    await page(`__store().backend.notify('setting', 'set', { key: 'matrix_rtc_private_focus', value: '1' }); return 1;`);
    await page(`__store().signIn(${JSON.stringify(ACC)}, 'julietpass', ${JSON.stringify(wss)});
        await __until(() => __store().state.connState[${JSON.stringify(ACC)}] === 'connected', 60000, 'connected: ' + JSON.stringify(__store().state.connState));
        return 1;`);
    console.log('web: signed in over', wss);

    const [room, vc] = (await heard('room')).trim().split(/\s+/);
    // As the room's page: joined, its channels listed, the voice channel's #info read (the row's join needs it).
    await page(`const s = __store(), acc = ${JSON.stringify(ACC)};
        await s.backend.request('mux', 'join', { acc, room: ${JSON.stringify(room)}, nick: 'juliet' });
        await s.backend.request('mux', 'channels', { acc, room: ${JSON.stringify(room)} });
        await s.backend.request('muxvoice', 'channel', { acc, jid: ${JSON.stringify(vc)} });
        return 1;`);
    // Every groupcall and calls event the page hears, for the log (browser.log) and a failure's words.
    await page(`window.__ev = [];
        for (const m of ['groupcall', 'calls', 'muxvoice']) __store().backend.on(m, null, (args, _m, name) => {
            const line = m + ' ' + name + ' ' + JSON.stringify(args).slice(0, 600);
            window.__ev.push(line);
            console.log(line);
        });
        return 1;`);
    // Into the call: the grid opens as it starts.
    await page(`await __store().backend.request('groupcall', 'join', { acc: ${JSON.stringify(ACC)}, jid: ${JSON.stringify(vc)} });
        await __until(() => __deep('aim-group-call-view') && __deep('aim-group-call-view').shadowRoot.querySelector('.controls [data-action="leave"]'), 30000, 'the call screen');
        await __until(() => window.__pcs.filter((pc) => pc.connectionState === 'connected').length >= 2, 30000,
            'both legs connected: ' + window.__pcs.map((pc) => [pc.connectionState, pc.signalingState, pc.iceConnectionState, pc.iceGatheringState, pc.localDescription?.type, pc.remoteDescription?.type, pc.getTransceivers().length].join('/')).join(', '));
        return 1;`);
    await say('joined');
    await shot('ws-web-call');
    console.log('native heard her at', await heard('heard-voice'));

    // Pairwise frame E2EE (mux-voice-0 §9.1): the page's call keys ready (romeo's
    // key opened in the worker's wasm under his item's key), its code said to
    // romeo for comparison. romeo's native sender records a 440 Hz tone
    // (TACKY_MEDIA_WEBRTC_TONE_AUDIO, run.sh): a track here must carry it as
    // decoded sound, its frames decrypted by the worker (probe.mjs). Under a
    // negative control the same check must fail.
    const e2e = await page(`const s = __store(), acc = ${JSON.stringify(ACC)}, jid = ${JSON.stringify(vc)};
        const k = await __until(async () => {
            const st = (await s.backend.request('groupcall', 'get', { acc, jid }))[0];
            return st?.keys?.state === 'ready' ? st.keys : null;
        }, 30000, 'the call keys ready');
        await new Promise((r) => setTimeout(r, 2000));
        const tracks = await __listen(4000);
        const rx = window.__pcs.flatMap((pc) => pc.getReceivers()).filter((r) => r.track);
        return JSON.stringify({ mode: k.mode, state: k.state, sas: (k.sas || []).join(','), tracks,
            receivers: rx.length, transformed: rx.filter((r) => r.transform).length, counts: await __frameCounts() });`);
    const ek = JSON.parse(e2e);
    console.log('web: call keys', JSON.stringify({ mode: ek.mode, state: ek.state, sas: ek.sas, receivers: ek.receivers, transformed: ek.transformed }));
    if (ek.mode !== 'pairwise' || ek.state !== 'ready') throw new Error('web: the call is not pairwise with its keys ready: ' + e2e);
    const romeo = verdict(ek.tracks, ROMEO_HZ, !['clear', 'wrongkey'].includes(neg));
    console.log('web: romeo\'s tone', JSON.stringify(romeo));
    await say('web-heard-native', JSON.stringify(romeo));
    await say('web-code', ek.sas);

    // Two browsers (peer.mjs, a second user in its own Chromium): romeo muted,
    // what juliet decodes is the peer's beep, decrypted by her worker.
    await heard('ready-for-peer');
    const peerUp = Date.now() + 240_000;
    for (;;) {
        try {
            await access(join(state, 'web.peer-joined'));
            break;
        } catch {
            /* not yet */
        }
        try {
            await access(join(state, 'web.peer-failed'));
            throw new Error('the second browser failed: ' + (await readFile(join(state, 'web.peer-failed'), 'utf8')));
        } catch (e) {
            if (String(e?.message ?? '').startsWith('the second browser')) throw e;
        }
        if (Date.now() > peerUp) throw new Error('the second browser never joined');
        await new Promise((r) => setTimeout(r, 250));
    }
    const fromPeer = await page(`const s = __store(), acc = ${JSON.stringify(ACC)}, jid = ${JSON.stringify(vc)};
        await __until(async () => {
            const st = (await s.backend.request('groupcall', 'get', { acc, jid }))[0];
            return st?.keys?.state === 'ready' && (st.participants || []).length >= 2;
        }, 40000, 'the call keys ready with the second browser');
        // romeo's track and the second browser's, both negotiated and fed.
        const fed = await __waitAudio(2, 30000);
        await new Promise((r) => setTimeout(r, 2000));
        console.log('juliet: audio tracks fed', fed);
        return JSON.stringify(await __listen(5000));`);
    const peer = verdict(JSON.parse(fromPeer), PEER_HZ, neg !== 'clear');
    console.log('web: heard the second browser', JSON.stringify(peer));
    await say('juliet-heard-peer', JSON.stringify(peer));
    // The microphone muted first (what romeo then gets is the screen's), with the call screen's Mute.
    await heard('ready-for-mute');
    await page(`
        const view = __deep('aim-group-call-view').shadowRoot;
        view.querySelector('.controls [data-action="mute"]').click();
        await __until(() => view.querySelector('.controls [data-action="mute"]').getAttribute('aria-pressed') === 'true', 10000, 'muted');
        return 1;`);
    await say('muted');
    // Share: the call screen's Share screen, a real gesture.
    await heard('ready-for-share');
    const shared = await page(`
        const view = __deep('aim-group-call-view').shadowRoot;
        const screenBtn = view.querySelector('.controls [data-action="screen"]');
        if (!screenBtn) throw new Error('no Share screen button on the web');
        screenBtn.click();
        const d = await __until(() => window.__displays[0], 20000, 'getDisplayMedia');
        const [video] = d.getVideoTracks(), [audio] = d.getAudioTracks();
        if (!audio) throw new Error('the fake capture gave no sound');
        await __until(async () => (await __sent(video)) > 0 && (await __sent(audio)) > 0, 30000, 'the screen and its sound sent');
        await __until(() => screenBtn.getAttribute('aria-pressed') === 'true', 10000, 'the button pressed');
        return { video: await __sent(video), audio: await __sent(audio), label: video.label };`, { gesture: true });
    await say('shared', JSON.stringify(shared));
    await shot('ws-web-sharing');
    console.log('native watched (levels before after):', await heard('watched'));

    // Stop: the same button; the capture ends, its two lines leave the publisher.
    await heard('ready-for-stop');
    const stopped = await page(`
        const view = __deep('aim-group-call-view').shadowRoot;
        view.querySelector('.controls [data-action="screen"]').click();
        const d = window.__displays[0];
        await __until(() => d.getTracks().every((t) => t.readyState === 'ended'), 20000, 'the capture stopped');
        await __until(() => window.__pcs.every((pc) => pc.getSenders().every((s) => !d.getTracks().includes(s.track))), 20000, 'the lines off');
        return { tracks: d.getTracks().map((t) => t.kind + ':' + t.readyState) };`, { gesture: true });
    await say('stopped', JSON.stringify(stopped));
    await heard('stop-seen');

    // Leave: the call's legs closed, the microphone let go.
    await heard('ready-for-leave');
    const left = await page(`
        __deep('aim-group-call-view').shadowRoot.querySelector('.controls [data-action="leave"]').click();
        await __until(() => window.__pcs.every((pc) => pc.connectionState === 'closed' || pc.signalingState === 'closed'), 20000,
            'legs closed: ' + window.__pcs.map((pc) => pc.connectionState).join(','));
        return { pcs: window.__pcs.length };`);
    await say('left', JSON.stringify(left));
    await heard('done', 60_000);
    console.log('web: done');
} catch (err) {
    failed = true;
    console.error('FAIL', err?.stack ?? err);
    await writeFile(join(state, 'web.failed'), String(err?.message ?? err)).catch(() => undefined);
} finally {
    await dumpLog().catch((e) => console.error('no log:', e?.message ?? e));
    await appendFile(log, `[frames] ${JSON.stringify([...frames])}\n`).catch(() => undefined);
    await Promise.all(children.map((c) => new Promise((resolve) => {
        if (c.exitCode !== null || c.signalCode !== null) return resolve();
        c.once('exit', resolve);
        c.kill('SIGKILL');
    })));
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
