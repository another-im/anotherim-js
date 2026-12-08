import { describe, expect, it } from 'vitest';
import { mapStats, type StatsEntry } from '../src/state/call-stats.js';
import { debugRows, debugText } from '../src/views/call-debug.js';
import { nearestCorner, remoteVideo, selfView } from '../src/views/call-view.js';
import { nextCamera } from '../src/state/call-devices.js';
import type { Call } from '../src/state/calls.js';

/*
 * The call screen's pure parts: the debug overlay's rows (call-debug.ts)
 * and the screen's small decisions (call-view.ts).
 */

const A = 'sha-256 AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89';
const B = '0F:1E:2D:3C:4B:5A:69:78:87:96:A5:B4:C3:D2:E1:F0:0F:1E:2D:3C:4B:5A:69:78:87:96:A5:B4:C3:D2:E1:F0';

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

const call = (over: Partial<Call> = {}): Call => ({
    key: 'tk-1',
    sid: 'tk-1',
    acc: 'ann@example.test',
    peer: 'pavel@example.test',
    direction: 'outgoing',
    state: 'active',
    video: false,
    muted: false,
    cameraOff: false,
    encryption: 'omemo',
    trust: 'trusted',
    sas: [{ emoji: '🐶', name: 'Dog' }],
    sasGateway: false,
    sasWeak: false,
    dtlsLocal: A,
    dtlsRemote: B,
    reconnecting: false,
    peerMuted: false,
    peerCameraOff: false,
    peerHeld: false,
    endedAt: 0,
    remoteVideoName: '',
    selfVideoName: '',
    startedAt: 1,
    endedReason: '',
    warning: '',
    remoteStream: null,
    localStream: null,
    screen: false,
    peerScreen: false,
    addVideo: false,
    canScreen: false,
    ...over,
});

describe('the debug overlay', () => {
    it('with the browser engine, has the path, the figures and the fingerprints', () => {
        const { stats } = mapStats(report({ relay: true }), null, 0);
        const view = debugRows({ call: call(), engine: 'remote', stats, media: null, row: null });
        const get = (label: string) => view.rows.find((r) => r.label === label)?.value;
        expect(get('Engine')).toBe('browser (WebRTC)');
        expect(get('Path')).toBe('Relayed (TURN)');
        expect(get('Local candidate')).toBe('relay 203.0.113.5:50000');
        expect(get('Round trip')).toBe('42 ms');
        expect(get('Packet loss')).toBe('1 %');
        expect(get('Audio codec')).toBe('opus/48000');
        expect(get('Video received')).toBe('1280×720 @ 30 fps');
        expect(get('SRTP')).toBe('AES_CM_128_HMAC_SHA1_80');
        expect(get('Our DTLS fingerprint')).toBe(A);
        expect(get('Fingerprint sealed')).toBe('with OMEMO (trusted)');
        expect(get('Security emoji')).toBe('🐶');
        expect(view.missing).toBe('');
    });

    it('with the native engine, says what is not reported, and has the backend\'s row', () => {
        const view = debugRows({
            call: call(),
            engine: 'native',
            stats: null,
            media: { backend: 'webrtc', fallback: false, reason: '', requested: 'webrtc' },
            row: { held: false, peer_held: false, peer_audio_muted: true, peer_video_muted: false, video_local: false, video_remote: false },
        });
        const get = (label: string) => view.rows.find((r) => r.label === label)?.value;
        expect(get('Engine')).toBe('native (libwebrtc)');
        expect(get('Path')).toBeUndefined();
        expect(get('Peer muted')).toBe('audio');
        expect(view.missing).toMatch(/^The native engine reports no statistics/);
        const text = debugText(view);
        expect(text).toContain('Engine: native (libwebrtc)');
        expect(text.endsWith(view.missing)).toBe(true);
    });
});

describe('the screen\'s decisions', () => {
    const stream = (videoTracks: number) => ({ getVideoTracks: () => Array.from({ length: videoTracks }, () => ({})) }) as unknown as MediaStream;

    it('shows the peer\'s video only once their stream carries a picture, else the avatar', () => {
        expect(remoteVideo(call())).toBe(false);
        expect(remoteVideo(call({ video: true, remoteStream: stream(0) }))).toBe(false);
        expect(remoteVideo(call({ video: true, remoteStream: stream(1) }))).toBe(true);
    });

    it('shows our tile only while the camera is on', () => {
        expect(selfView(call({ video: true, localStream: stream(1) }))).toBe(true);
        expect(selfView(call({ video: true, localStream: stream(1), cameraOff: true }))).toBe(false);
        expect(selfView(call({ video: false, localStream: stream(1) }))).toBe(false);
    });

    it('puts the tile in the corner nearest where it was let go', () => {
        expect(nearestCorner(10, 10, 800, 600)).toBe('tl');
        expect(nearestCorner(790, 10, 800, 600)).toBe('tr');
        expect(nearestCorner(10, 590, 800, 600)).toBe('bl');
        expect(nearestCorner(700, 500, 800, 600)).toBe('br');
    });

    it('switches to the next camera, round again', () => {
        const cams = [{ id: 'front' }, { id: 'back' }];
        expect(nextCamera(cams, '')).toBe('front');
        expect(nextCamera(cams, 'front')).toBe('back');
        expect(nextCamera(cams, 'back')).toBe('front');
        expect(nextCamera([], '')).toBe('');
    });
});
