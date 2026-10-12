import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KEY_EMOJI, keyEmoji, normaliseFingerprint, sha256 } from '../src/state/call-emoji.js';
import { mapStats, qualityBars, type StatsEntry } from '../src/state/call-stats.js';

/*
 * A call's key as four emoji (call-emoji.ts) and the statistics a peer
 * connection's report maps to (call-stats.ts).
 */

const A = 'sha-256 AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89';
const B = '0F:1E:2D:3C:4B:5A:69:78:87:96:A5:B4:C3:D2:E1:F0:0F:1E:2D:3C:4B:5A:69:78:87:96:A5:B4:C3:D2:E1:F0';

describe('the key emoji', () => {
    it('is a fixed list of 256 distinct emoji, each one code point', () => {
        expect(KEY_EMOJI).toHaveLength(256);
        expect(new Set(KEY_EMOJI).size).toBe(256);
        for (const e of KEY_EMOJI) expect([...e]).toHaveLength(1);
    });

    it('hashes with SHA-256 as node does', () => {
        for (const text of ['', 'abc', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(64), 'w'.repeat(1000)]) {
            const ours = Buffer.from(sha256(new TextEncoder().encode(text))).toString('hex');
            expect(ours).toBe(createHash('sha256').update(text).digest('hex'));
        }
    });

    it('is four emoji, the same whichever end is local', () => {
        const one = keyEmoji(A, B);
        expect(one).toHaveLength(4);
        expect(keyEmoji(B, A)).toEqual(one);
        expect(keyEmoji(A, B)).toEqual(one);
    });

    it('reads a fingerprint as tacky\'s SAS does: hex digits, any case, any separators', () => {
        expect(normaliseFingerprint('ab:cd ef')).toBe('ABCDEF');
        expect(keyEmoji(B.toLowerCase(), A)).toEqual(keyEmoji(B.replace(/:/g, ''), A));
    });

    it('is the digest\'s first four bytes as indices (a known vector)', () => {
        const joined = [normaliseFingerprint(A), normaliseFingerprint(B)].sort().join('');
        const digest = createHash('sha256').update(joined).digest();
        expect(keyEmoji(A, B)).toEqual([...digest.subarray(0, 4)].map((i) => KEY_EMOJI[i]));
        expect(keyEmoji(A, B)).toEqual(['🎷', '🧤', '🐪', '🥥']);
    });

    it('is nothing while either fingerprint is unknown, and differs for another key', () => {
        expect(keyEmoji('', B)).toEqual([]);
        expect(keyEmoji(A, '')).toEqual([]);
        expect(keyEmoji(A, B.replace('0F', '1F'))).not.toEqual(keyEmoji(A, B));
    });
});

/** A peer connection's report, as a browser's `getStats()` gives it, cut to what the mapping reads. */
function report(over: { bytesIn?: number; bytesOut?: number; relay?: boolean } = {}): StatsEntry[] {
    return [
        { id: 'T', type: 'transport', selectedCandidatePairId: 'P', dtlsState: 'connected', tlsVersion: 'FEFD', dtlsCipher: 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256', srtpCipher: 'AES_CM_128_HMAC_SHA1_80', localCertificateId: 'CL', remoteCertificateId: 'CR' },
        { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.042, state: 'succeeded', nominated: true },
        { id: 'L', type: 'local-candidate', candidateType: over.relay ? 'relay' : 'srflx', address: '203.0.113.5', port: 50000, protocol: 'udp', ...(over.relay ? { relayProtocol: 'tls' } : {}) },
        { id: 'R', type: 'remote-candidate', candidateType: 'host', address: '2001:db8::1', port: 40000, protocol: 'udp' },
        { id: 'CL', type: 'certificate', fingerprintAlgorithm: 'sha-256', fingerprint: 'AB:CD' },
        { id: 'CR', type: 'certificate', fingerprintAlgorithm: 'sha-256', fingerprint: '0F:1E' },
        { id: 'CA', type: 'codec', mimeType: 'audio/opus', clockRate: 48000 },
        { id: 'CV', type: 'codec', mimeType: 'video/VP8', clockRate: 90000 },
        { id: 'IA', type: 'inbound-rtp', kind: 'audio', codecId: 'CA', bytesReceived: over.bytesIn ?? 10000, packetsReceived: 980, packetsLost: 20, jitter: 0.012 },
        { id: 'OA', type: 'outbound-rtp', kind: 'audio', codecId: 'CA', bytesSent: over.bytesOut ?? 8000 },
        { id: 'IV', type: 'inbound-rtp', kind: 'video', codecId: 'CV', bytesReceived: 500000, packetsReceived: 1000, packetsLost: 0, frameWidth: 1280, frameHeight: 720, framesPerSecond: 29.97 },
        { id: 'OV', type: 'outbound-rtp', kind: 'video', codecId: 'CV', bytesSent: 400000, frameWidth: 640, frameHeight: 480, framesPerSecond: 30 },
    ];
}

describe('the statistics', () => {
    it('maps a report: codecs, picture, round trip, loss, the selected pair, DTLS', () => {
        const { stats } = mapStats(report(), null, 1000);
        expect(stats.audio).toMatchObject({ codecIn: 'opus/48000', codecOut: 'opus/48000', jitterMs: 12, packetsLost: 20, kbpsIn: null });
        expect(stats.video).toMatchObject({ codecIn: 'VP8/90000', resolutionIn: '1280×720', fpsIn: 30, resolutionOut: '640×480', fpsOut: 30 });
        expect(stats.rttMs).toBe(42);
        // 20 lost of 1980 expected.
        expect(stats.lossPct).toBe(1);
        expect(stats.path).toEqual({ kind: 'direct', localType: 'srflx', remoteType: 'host', protocol: 'udp', local: '203.0.113.5:50000', remote: '[2001:db8::1]:40000' });
        expect(stats.dtlsState).toBe('connected');
        expect(stats.srtpCipher).toBe('AES_CM_128_HMAC_SHA1_80');
        expect(stats.localFingerprint).toBe('sha-256 AB:CD');
        expect(stats.remoteFingerprint).toBe('sha-256 0F:1E');
    });

    it('works out the bitrates from two samples', () => {
        const first = mapStats(report({ bytesIn: 10000, bytesOut: 8000 }), null, 1000);
        const second = mapStats(report({ bytesIn: 35000, bytesOut: 20000 }), first.sample, 3000);
        // 25000 bytes in 2 s = 100 kbit/s; 12000 = 48.
        expect(second.stats.audio?.kbpsIn).toBe(100);
        expect(second.stats.audio?.kbpsOut).toBe(48);
    });

    it('names a TURN relay as one, with how the relay is reached', () => {
        const { stats } = mapStats(report({ relay: true }), null, 0);
        expect(stats.path?.kind).toBe('relay');
        expect(stats.path?.protocol).toBe('udp, TURN/tls');
    });

    it('reads an empty report as nothing known', () => {
        const { stats } = mapStats([], null, 0);
        expect(stats).toMatchObject({ audio: null, video: null, rttMs: null, lossPct: null, path: null });
        expect(qualityBars(stats)).toBe(0);
    });

    it('draws the quality as bars from the round trip and the loss', () => {
        expect(qualityBars(null)).toBe(0);
        expect(qualityBars({ rttMs: 40, lossPct: 0.5 })).toBe(3);
        expect(qualityBars({ rttMs: 200, lossPct: 0 })).toBe(2);
        expect(qualityBars({ rttMs: 40, lossPct: 3 })).toBe(2);
        expect(qualityBars({ rttMs: 400, lossPct: null })).toBe(1);
        expect(qualityBars({ rttMs: null, lossPct: 12 })).toBe(1);
    });
});
