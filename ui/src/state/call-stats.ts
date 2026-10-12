/**
 * A call's live statistics, for the call screen's debug overlay and its
 * connection-quality bars.
 *
 * What there is to read depends on the engine (`calls.ts`):
 *
 * - **remote** -- the page holds the `RTCPeerConnection`, and its
 *   `getStats()` report says everything WebRTC knows: codecs, resolution
 *   and frame rate, bytes each way (a bitrate is two samples apart), the
 *   round trip, loss and jitter, the selected ICE candidate pair (direct or
 *   relayed through TURN, and the addresses), and the DTLS transport's
 *   state, ciphers and certificate fingerprints. {@link mapStats} turns the
 *   report into the {@link CallStats} the overlay draws.
 * - **native** -- libwebrtc runs inside the backend, and libtacky reports no
 *   statistics for it (no `calls stats`, no event that carries them). What
 *   the overlay has there is what the backend does say: the call's state,
 *   the DTLS fingerprints and the verdict from `<Security>`, the row of
 *   `calls list` and the media backend `calls status` names.
 *
 * The mapping takes plain objects, as a report's values are, so a test
 * hands it a list.
 */

/** One `RTCStats` entry as the mapping reads it: an id, a type, any fields. */
export type StatsEntry = { id: string; type: string; [field: string]: unknown };

/** Bytes counted so far, for a bitrate from the next report. */
export interface StatsSample {
    at: number;
    bytes: Record<string, number>;
}

export interface MediaLeg {
    /** `opus/48000`, `VP8/90000`; '' when not reported. */
    codecIn: string;
    codecOut: string;
    /** kbit/s, null until two samples. */
    kbpsIn: number | null;
    kbpsOut: number | null;
    /** The received picture: `1280×720`, ''. */
    resolutionIn: string;
    resolutionOut: string;
    fpsIn: number | null;
    fpsOut: number | null;
    packetsLost: number | null;
    /** Milliseconds. */
    jitterMs: number | null;
}

export interface CandidatePath {
    /** `direct` (host, server- or peer-reflexive) or `relay` (TURN on either side). */
    kind: 'direct' | 'relay';
    localType: string;
    remoteType: string;
    /** `udp`, `tcp`; for a relay, also how we reach the TURN server. */
    protocol: string;
    local: string;
    remote: string;
}

export interface CallStats {
    audio: MediaLeg | null;
    video: MediaLeg | null;
    /** The selected pair's current round trip, else the remote-inbound one, in ms. */
    rttMs: number | null;
    /** Packets lost of those expected, inbound and both kinds, in percent. */
    lossPct: number | null;
    path: CandidatePath | null;
    dtlsState: string;
    tlsVersion: string;
    dtlsCipher: string;
    srtpCipher: string;
    localFingerprint: string;
    remoteFingerprint: string;
}

/**
 * The report as a call's figures. `prev` is the last sample, for the
 * bitrates; the new one comes back with them.
 */
export function mapStats(entries: Iterable<StatsEntry>, prev: StatsSample | null, now: number): { stats: CallStats; sample: StatsSample } {
    const byId = new Map<string, StatsEntry>();
    for (const e of entries) byId.set(e.id, e);
    const all = [...byId.values()];
    const of = (type: string) => all.filter((e) => e.type === type);
    const codec = (id: unknown) => {
        const c = typeof id === 'string' ? byId.get(id) : undefined;
        if (!c) return '';
        const mime = str(c.mimeType).replace(/^(audio|video)\//, '');
        return c.clockRate ? `${mime}/${num(c.clockRate)}` : mime;
    };
    const elapsed = prev ? (now - prev.at) / 1000 : 0;
    const bytes: Record<string, number> = {};
    const rate = (key: string, total: number | null) => {
        if (total === null) return null;
        bytes[key] = total;
        const before = prev?.bytes[key];
        if (before === undefined || elapsed <= 0 || total < before) return null;
        return Math.round(((total - before) * 8) / elapsed / 1000);
    };

    let lost = 0;
    let received = 0;
    let lossKnown = false;
    const leg = (kind: 'audio' | 'video'): MediaLeg | null => {
        const inbound = of('inbound-rtp').find((e) => kindOf(e) === kind);
        const outbound = of('outbound-rtp').find((e) => kindOf(e) === kind);
        if (!inbound && !outbound) return null;
        const pl = inbound ? numOrNull(inbound.packetsLost) : null;
        const pr = inbound ? numOrNull(inbound.packetsReceived) : null;
        if (pl !== null && pr !== null) {
            lost += Math.max(0, pl);
            received += pr;
            lossKnown = true;
        }
        const jitter = inbound ? numOrNull(inbound.jitter) : null;
        return {
            codecIn: inbound ? codec(inbound.codecId) : '',
            codecOut: outbound ? codec(outbound.codecId) : '',
            kbpsIn: rate(`${kind}-in`, inbound ? numOrNull(inbound.bytesReceived) : null),
            kbpsOut: rate(`${kind}-out`, outbound ? numOrNull(outbound.bytesSent) : null),
            resolutionIn: inbound ? resolution(inbound) : '',
            resolutionOut: outbound ? resolution(outbound) : '',
            fpsIn: inbound ? roundOrNull(inbound.framesPerSecond) : null,
            fpsOut: outbound ? roundOrNull(outbound.framesPerSecond) : null,
            packetsLost: pl,
            jitterMs: jitter === null ? null : Math.round(jitter * 1000),
        };
    };
    const audio = leg('audio');
    const video = leg('video');

    // The transport, and the pair it selected (Firefox marks the pair itself).
    const transport = of('transport')[0];
    const pair =
        (transport && byId.get(str(transport.selectedCandidatePairId))) ||
        of('candidate-pair').find((p) => p.selected === true) ||
        of('candidate-pair').find((p) => p.nominated === true && p.state === 'succeeded');
    let rtt = pair ? numOrNull(pair.currentRoundTripTime) : null;
    if (rtt === null) {
        const ri = of('remote-inbound-rtp').map((e) => numOrNull(e.roundTripTime)).find((v) => v !== null);
        rtt = ri ?? null;
    }
    let path: CandidatePath | null = null;
    if (pair) {
        const l = byId.get(str(pair.localCandidateId));
        const r = byId.get(str(pair.remoteCandidateId));
        if (l && r) {
            const localType = str(l.candidateType);
            const remoteType = str(r.candidateType);
            const relayProto = str(l.relayProtocol);
            path = {
                kind: localType === 'relay' || remoteType === 'relay' ? 'relay' : 'direct',
                localType,
                remoteType,
                protocol: [str(l.protocol), relayProto && `TURN/${relayProto}`].filter(Boolean).join(', '),
                local: address(l),
                remote: address(r),
            };
        }
    }
    const cert = (id: unknown) => {
        const c = typeof id === 'string' ? byId.get(id) : undefined;
        return c ? `${str(c.fingerprintAlgorithm)} ${str(c.fingerprint)}`.trim() : '';
    };
    const certs = of('certificate');
    return {
        stats: {
            audio,
            video,
            rttMs: rtt === null ? null : Math.round(rtt * 1000),
            lossPct: lossKnown && lost + received > 0 ? Math.round((lost / (lost + received)) * 1000) / 10 : null,
            path,
            dtlsState: transport ? str(transport.dtlsState) : '',
            tlsVersion: transport ? str(transport.tlsVersion) : '',
            dtlsCipher: transport ? str(transport.dtlsCipher) : '',
            srtpCipher: transport ? str(transport.srtpCipher) : '',
            localFingerprint: transport?.localCertificateId ? cert(transport.localCertificateId) : certs[0] ? cert(certs[0].id) : '',
            remoteFingerprint: transport?.remoteCertificateId ? cert(transport.remoteCertificateId) : certs[1] ? cert(certs[1].id) : '',
        },
        sample: { at: now, bytes },
    };
}

/**
 * The connection's quality as bars, 1 to 3, from the round trip and the
 * loss; 0 when neither is known (and nothing is drawn).
 */
export function qualityBars(s: Pick<CallStats, 'rttMs' | 'lossPct'> | null): 0 | 1 | 2 | 3 {
    if (!s || (s.rttMs === null && s.lossPct === null)) return 0;
    const rtt = s.rttMs ?? 0;
    const loss = s.lossPct ?? 0;
    if (rtt < 150 && loss < 2) return 3;
    if (rtt < 300 && loss < 5) return 2;
    return 1;
}

function kindOf(e: StatsEntry): string {
    return str(e.kind ?? e.mediaType);
}

function resolution(e: StatsEntry): string {
    const w = numOrNull(e.frameWidth);
    const h = numOrNull(e.frameHeight);
    return w && h ? `${w}×${h}` : '';
}

function address(c: StatsEntry): string {
    const ip = str(c.address ?? c.ip);
    const port = numOrNull(c.port);
    if (!ip) return '';
    const host = ip.includes(':') ? `[${ip}]` : ip;
    return port === null ? host : `${host}:${port}`;
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

function num(v: unknown): number {
    return typeof v === 'number' ? v : Number(v) || 0;
}

function numOrNull(v: unknown): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function roundOrNull(v: unknown): number | null {
    const n = numOrNull(v);
    return n === null ? null : Math.round(n);
}
