/*
 * probe.mjs -- what tools/e2e-web-voice measures in a page (browser.mjs and
 * peer.mjs evaluate these strings there), and how a measurement is judged.
 *
 * PRELUDE (before the app's own scripts): every RTCPeerConnection and every
 * Worker the page makes is kept (window.__pcs, window.__workers), and every
 * getDisplayMedia capture (window.__displays).
 *
 * HELPERS:
 *   __frameCounts()   the backend worker's frame E2EE counts (worker/web/
 *                     frames.js, its {type: 'frame-counts'}): frames sent and
 *                     received through the transform, and per received track
 *                     {ok, dropped}: ok = decrypted by the worker's wasm
 *                     cryptor, dropped = no key / did not decrypt
 *   __listen(ms)      every received audio track of the page's pcs, MS long:
 *                     its sound as decoded (the track into an AnalyserNode,
 *                     48 kHz, FFT 8192 = 5.9 Hz a bin): rms (time domain),
 *                     peakHz (the strongest bin in 100..4000 Hz, power
 *                     averaged over the window), share (the power within
 *                     +-3 bins of the peak over all power in 50..8000 Hz);
 *                     the stats' packets, decoded and concealed samples over
 *                     the window; and the worker's counts for the track over
 *                     the window (ok, dropped)
 *
 * tone(listened, hz): the track that carries a tone of HZ, judged: its peak
 * within 15 Hz of HZ, share >= 0.5, rms >= 0.01, and frames decrypted (ok > 0
 * over the window, more ok than dropped). A frame the worker cannot decrypt
 * is dropped (concealment: no tone); a frame passed undecrypted would decode
 * to noise or nothing, never to the tone; so a tone heard proves its frames
 * were decrypted by this page's worker.
 */

export const PRELUDE = `(() => {
    const Pc = window.RTCPeerConnection;
    window.__pcs = [];
    window.__ontrack = [];
    window.RTCPeerConnection = function (...a) {
        const pc = new Pc(...a);
        window.__pcs.push(pc);
        pc.addEventListener('track', (e) => window.__ontrack.push(e.track.id));
        return pc;
    };
    window.RTCPeerConnection.prototype = Pc.prototype;
    for (const m of ['setRemoteDescription', 'setLocalDescription', 'addIceCandidate', 'createOffer', 'createAnswer']) {
        const f = Pc.prototype[m];
        Pc.prototype[m] = function (...a) {
            const r = f.apply(this, a);
            if (r && r.catch) r.catch((e) => console.warn('pc ' + m + ' failed: ' + (e && e.message)));
            return r;
        };
    }
    Object.setPrototypeOf(window.RTCPeerConnection, Pc);
    const W = window.Worker;
    window.__workers = [];
    window.Worker = function (...a) { const w = new W(...a); window.__workers.push(w); return w; };
    window.Worker.prototype = W.prototype;
    Object.setPrototypeOf(window.Worker, W);
    window.__displays = [];
    const md = navigator.mediaDevices;
    if (md && md.getDisplayMedia) {
        const gdm = md.getDisplayMedia.bind(md);
        md.getDisplayMedia = async (o) => { const s = await gdm(o); window.__displays.push(s); return s; };
    }
})();`;

export const HELPERS = `
window.__frameCounts = async () => {
    for (const w of window.__workers) {
        const got = await new Promise((resolve) => {
            const t = setTimeout(() => { w.removeEventListener('message', on); resolve(null); }, 3000);
            const on = (ev) => {
                if (ev.data?.type !== 'frame-counts') return;
                clearTimeout(t);
                w.removeEventListener('message', on);
                resolve(ev.data.counts);
            };
            w.addEventListener('message', on);
            w.postMessage({ type: 'frame-counts' });
        });
        if (got) return got;
    }
    return null;
};
window.__waitAudio = async (n, ms) => {
    // Until N received audio tracks came as tracks (ontrack: the page knows
    // them, libtacky was told) and got packets: a newcomer's track is
    // negotiated on the subscriber a moment after its join.
    const end = Date.now() + ms;
    for (;;) {
        let got = 0;
        for (const pc of window.__pcs) {
            if (pc.connectionState === 'closed') continue;
            for (const r of pc.getReceivers()) {
                if (!r.track || r.track.kind !== 'audio' || r.track.readyState !== 'live' || !window.__ontrack.includes(r.track.id)) continue;
                let p = 0;
                (await pc.getStats(r.track)).forEach((s) => { if (s.type === 'inbound-rtp') p += s.packetsReceived || 0; });
                if (p > 0) got++;
            }
        }
        if (got >= n) return got;
        if (Date.now() > end) return got;
        await new Promise((res) => setTimeout(res, 250));
    }
};
window.__listen = async (ms) => {
    const ctx = (window.__actx ??= new AudioContext({ sampleRate: 48000 }));
    await ctx.resume().catch(() => undefined);
    const rx = [];
    window.__pcs.forEach((pc, pcIndex) => {
        if (pc.connectionState === 'closed') return;
        for (const tr of pc.getTransceivers()) {
            const r = tr.receiver;
            if (r.track && r.track.kind === 'audio' && r.track.readyState === 'live') {
                rx.push({ pc, r, where: { pc: pcIndex, mid: tr.mid, dir: tr.currentDirection, transform: !!r.transform, ontrack: window.__ontrack.includes(r.track.id) } });
            }
        }
    });
    const stat = async ({ pc, r }) => {
        let packets = 0, got = 0, hid = 0;
        (await pc.getStats(r.track)).forEach((s) => {
            if (s.type !== 'inbound-rtp' || s.kind !== 'audio') return;
            packets += s.packetsReceived || 0; got += s.totalSamplesReceived || 0; hid += s.concealedSamples || 0;
        });
        return { packets, got, hid };
    };
    const c0 = (await window.__frameCounts())?.tracks ?? {};
    const s0 = await Promise.all(rx.map(stat));
    const probes = rx.map(({ r }) => {
        const ms0 = new MediaStream([r.track]);
        // Chromium feeds a remote track to Web Audio only while a media element plays it.
        const el = new Audio(); el.muted = true; el.srcObject = ms0; el.play().catch(() => undefined);
        const src = ctx.createMediaStreamSource(ms0);
        const an = ctx.createAnalyser();
        an.fftSize = 8192; an.smoothingTimeConstant = 0;
        src.connect(an);
        return { el, src, an, power: new Float64Array(an.frequencyBinCount), n: 0, sq: 0, samples: 0 };
    });
    const freq = new Float32Array(4096), time = new Float32Array(8192);
    const end = Date.now() + ms;
    while (Date.now() < end) {
        await new Promise((res) => setTimeout(res, 100));
        for (const p of probes) {
            p.an.getFloatFrequencyData(freq);
            for (let i = 0; i < freq.length; i++) p.power[i] += Number.isFinite(freq[i]) ? Math.pow(10, freq[i] / 10) : 0;
            p.an.getFloatTimeDomainData(time);
            for (let i = 0; i < time.length; i++) p.sq += time[i] * time[i];
            p.samples += time.length; p.n++;
        }
    }
    const s1 = await Promise.all(rx.map(stat));
    const c1 = (await window.__frameCounts())?.tracks ?? {};
    const hzPerBin = ctx.sampleRate / 8192;
    return rx.map(({ r, where }, i) => {
        const p = probes[i];
        p.src.disconnect(); p.el.srcObject = null;
        let peak = 0, total = 0;
        const lo = Math.round(100 / hzPerBin), hi = Math.round(4000 / hzPerBin);
        for (let b = lo; b <= hi; b++) if (p.power[b] > p.power[peak] || peak < lo) peak = b;
        for (let b = Math.round(50 / hzPerBin); b <= Math.round(8000 / hzPerBin); b++) total += p.power[b];
        let near = 0;
        for (let b = peak - 3; b <= peak + 3; b++) near += p.power[b] || 0;
        const id = r.track.id;
        const a = c0[id] ?? { ok: 0, dropped: 0 }, b = c1[id] ?? { ok: 0, dropped: 0 };
        return {
            id, state: ctx.state, ...where, enabled: r.track.enabled,
            rms: Math.sqrt(p.sq / Math.max(1, p.samples)),
            peakHz: Math.round(peak * hzPerBin), share: total > 0 ? near / total : 0,
            packets: s1[i].packets - s0[i].packets, decoded: (s1[i].got - s0[i].got) - (s1[i].hid - s0[i].hid),
            concealed: s1[i].hid - s0[i].hid,
            ok: b.ok - a.ok, dropped: b.dropped - a.dropped,
        };
    });
};
`;

/**
 * RACE(ms): the page's ontrack handlers run MS late for audio tracks (0:
 * as they come), so a received track's packets flow before the app has
 * seen the track: the window in which Chromium ran no script transform set
 * on the receiver afterwards and played its frames undecrypted (lane
 * FX-A). The prelude's own track listener still sees it at once.
 */
export const race = (ms) => `(() => {
    const ms = ${Number(ms) || 0};
    if (!ms) return;
    const d = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'ontrack');
    Object.defineProperty(RTCPeerConnection.prototype, 'ontrack', {
        configurable: true,
        get() { return d.get.call(this); },
        set(fn) {
            d.set.call(this, typeof fn !== 'function' ? fn : function (e) {
                if (e.track && e.track.kind === 'audio') {
                    window.__raced = (window.__raced || 0) + 1;
                    setTimeout(() => fn.call(this, e), ms);
                } else fn.call(this, e);
            });
        },
    });
})();`;

/**
 * SCRIPT_ONLY: the page without Chromium's encoded streams, so it takes
 * the RTCRtpScriptTransform path Firefox and Safari take (run.sh's
 * WS_PATH=script: that path's fail-closed guard alone under the race).
 */
export const SCRIPT_ONLY = `(() => {
    delete RTCRtpSender.prototype.createEncodedStreams;
    delete RTCRtpReceiver.prototype.createEncodedStreams;
})();`;

/**
 * CLEAR_SEND (peer.mjs under WS_NEG=clear, the encoded-streams path): our
 * microphone's encoded streams piped straight through in the page instead
 * of to the worker's transform, so its frames leave in the clear from the
 * first one (a clear sender, as a hostile SFU could inject, in the early
 * window too). __clearSent counts them.
 */
export const CLEAR_SEND = `(() => {
    const pm = Worker.prototype.postMessage;
    window.__clearSent = 0;
    Worker.prototype.postMessage = function (m, t) {
        if (m && m.type === 'frame-streams' && m.options && m.options.direction === 0 && m.options.kind === 1) {
            window.__clearSent++;
            m.readable.pipeTo(m.writable).catch(() => undefined);
            return;
        }
        return pm.call(this, m, t);
    };
})();`;

/**
 * The invariant, on every listen: no sound reached a sink that this page's
 * worker did not decrypt. LISTENED's tracks that broke it: enabled (a
 * sink hears it), samples decoded and a level, and no frame decrypted in
 * the window. Under the fail-closed page such a track is off until its
 * first decrypted frame, so there must be none.
 */
export function leaks(listened) {
    return listened.filter((t) => t.enabled && t.ok === 0 && t.decoded > 0 && t.rms >= 0.003);
}

/** Whether track T (one of __listen's) carries a tone of HZ, decrypted here: the criteria above. */
export function toneHeard(t, hz) {
    return Math.abs(t.peakHz - hz) <= 15 && t.share >= 0.5 && t.rms >= 0.01 && t.ok > 0 && t.ok > t.dropped;
}

/** LISTENED's track that carries HZ: {heard: true, track} for the best one, else {heard: false, track: the closest}. */
export function tone(listened, hz) {
    const hit = listened.find((t) => toneHeard(t, hz));
    if (hit) return { heard: true, track: hit };
    const near = [...listened].sort((a, b) => Math.abs(a.peakHz - hz) - Math.abs(b.peakHz - hz) || b.packets - a.packets)[0];
    return { heard: false, track: near ?? null };
}

/** A WAV file of SECONDS of a sine at HZ, 48 kHz mono 16-bit, a quarter of full scale (Chromium loops it as its fake microphone). */
export function toneWav(hz, seconds) {
    const rate = 48000, n = rate * seconds;
    const b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
    b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8192 * Math.sin((2 * Math.PI * hz * i) / rate)), 44 + i * 2);
    return b;
}
