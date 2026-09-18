import type { TackyApi } from '../protocol/api.js';
import type { JsonValue } from '../protocol/frames.js';
import type { CallRow, IceServer } from '../protocol/model.js';

/**
 * Calls, and the peer connection behind each one.
 *
 * The backend keeps every line of the signalling -- XEP-0353 to ring, Jingle
 * to negotiate, `jinglesdp.tcl` to translate -- and, when it is built with
 * `-media remote`, hands this module the media half as four events carrying
 * nothing but strings a peer connection already speaks:
 *
 *   `<MediaOpen>`       make an `RTCPeerConnection`, add the microphone (and
 *                       camera), and for `role: offer` send back an offer
 *   `<MediaRemote>`     apply the peer's description; answer it if it is an
 *                       offer
 *   `<MediaCandidate>`  one trickled ICE candidate
 *   `<MediaClose>`      close it all and stop the devices
 *
 * and takes four notifies back: `localDescription`, `localCandidate`,
 * `mediaState` and `mediaFailed`. That is the whole contract. Converse's
 * `rtp.js` owns the same object; what it also does -- building Jingle from SDP
 * in `sdp.js` -- is the part that stays in Tcl here, so the two desktop clients
 * and this one negotiate a call with one piece of code.
 *
 * On the desktop shell the engine is `native` and none of the `<Media*>`
 * events ever arrive: libdatachannel does the media inside the process and
 * this module only keeps the cards up to date. Same class, one less half.
 *
 * `<Encryption>` is the one event about the call's security, and it too
 * needs nothing from this side: the backend seals the DTLS fingerprint with
 * OMEMO on the way out and opens the peer's on the way in (the "OMEMO-verified
 * DTLS" block in `calls.tcl`), and the SDP it hands `<MediaRemote>` already
 * carries the opened value, which is what the browser verifies the handshake
 * against. What arrives here is the verdict for the badge: which of the
 * peer's devices sealed it, and how far that device is trusted.
 *
 * Every operation on one call's peer connection is serialised through a
 * promise chain. The events arrive in order but the operations they ask for
 * are asynchronous, and `addIceCandidate` before `setRemoteDescription` has
 * settled is an `InvalidStateError` -- the ordering the backend guarantees is
 * only worth something if it survives into the browser.
 */

/** The card's five states, as Converse's `CALL_STATES` order them. */
export type CallState = 'calling' | 'ringing' | 'connecting' | 'active' | 'ended' | 'failed';

export interface Call {
    sid: string;
    acc: string;
    /** Bare JID, as the backend reports it. */
    peer: string;
    direction: 'incoming' | 'outgoing';
    state: CallState;
    /** Video was asked for, by either side. */
    video: boolean;
    muted: boolean;
    cameraOff: boolean;
    /** Milliseconds since the epoch, once `active`. */
    startedAt: number;
    /** Why it ended, when the backend said. */
    endedReason: string;
    /** The last non-fatal thing the backend said about it. */
    warning: string;
    /**
     * `omemo` once the peer's DTLS fingerprint reached us sealed with OMEMO
     * and was opened; `none` until then, and for a peer that sends it in the
     * clear. The media is DTLS-SRTP either way; this says whether the server
     * could have swapped the fingerprint.
     */
    encryption: 'none' | 'omemo';
    /** The sealing device's trust word (`undecided`, `trusted`, ...); '' with `none`. */
    trust: string;
    /** What the peer sends; null until the first track. */
    remoteStream: MediaStream | null;
    /** Our own camera, for the self-view; null for an audio call. */
    localStream: MediaStream | null;
}

/** The two browser APIs the engine reaches for, so a test can hand it fakes. */
export interface CallDeps {
    peerConnection: (config: RTCConfiguration) => RTCPeerConnection;
    userMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
}

interface Peer {
    pc: RTCPeerConnection;
    remote: MediaStream;
    local: MediaStream | null;
    /** The serialisation point for everything done to `pc`. */
    queue: Promise<void>;
    closed: boolean;
}

type Args = Record<string, JsonValue | undefined>;

export class Calls {
    #calls: Record<string, Call> = {};
    #peers = new Map<string, Peer>();
    readonly #deps: CallDeps;

    constructor(
        private readonly api: TackyApi,
        private readonly onChange: (calls: Record<string, Call>) => void,
        deps: Partial<CallDeps> = {},
    ) {
        this.#deps = {
            peerConnection: deps.peerConnection ?? ((config) => new RTCPeerConnection(config)),
            userMedia: deps.userMedia ?? ((c) => navigator.mediaDevices.getUserMedia(c)),
        };
    }

    get calls(): Record<string, Call> {
        return this.#calls;
    }

    // -- what the user does --------------------------------------------

    /** Ring someone. Resolves to the sid once the backend has one. */
    async start(acc: string, peer: string, video = false): Promise<string> {
        const sid = await this.api.callsStart(acc, peer, video);
        // `<Outgoing>` has usually arrived by now and knows nothing of video.
        this.#update(sid, (c) => ({ ...c, video: c.video || video }));
        return sid;
    }

    accept(sid: string): void {
        const c = this.#calls[sid];
        if (!c) return;
        this.api.callsAccept(c.acc, sid);
        this.#update(sid, (x) => ({ ...x, state: 'connecting' }));
    }

    reject(sid: string): void {
        const c = this.#calls[sid];
        if (c) this.api.callsReject(c.acc, sid);
    }

    hangup(sid: string): void {
        const c = this.#calls[sid];
        if (c) this.api.callsHangup(c.acc, sid);
    }

    /**
     * Mute is local: a disabled track sends silence, the peer connection stays
     * as negotiated, and nothing crosses to the backend. Same for the camera.
     */
    setMuted(sid: string, muted: boolean): void {
        this.#update(sid, (c) => ({ ...c, muted }));
        this.#applyTracks(sid);
    }

    setCameraOff(sid: string, off: boolean): void {
        this.#update(sid, (c) => ({ ...c, cameraOff: off }));
        this.#applyTracks(sid);
    }

    /** Take an ended or failed card down. */
    dismiss(sid: string): void {
        const c = this.#calls[sid];
        if (!c || (c.state !== 'ended' && c.state !== 'failed')) return;
        this.#close(sid);
        const { [sid]: _gone, ...rest } = this.#calls;
        this.#calls = rest;
        this.onChange(this.#calls);
    }

    /**
     * Cards for the calls a backend still has after this page reloaded. The
     * media half cannot be recovered -- the old page's peer connection died
     * with it -- so a live one is shown as it is and will end when the
     * backend notices; but a call that is only ringing can still be taken.
     */
    seed(acc: string, rows: CallRow[]): void {
        for (const row of rows) {
            if (!row.sid || this.#calls[row.sid]) continue;
            const incoming = row.direction === 'incoming';
            this.#set({
                ...blank(row.sid, acc),
                peer: row.peer ?? '',
                direction: incoming ? 'incoming' : 'outgoing',
                state: seededState(row.state ?? '', incoming, row.peer_ringing),
                video: Boolean(row.video_local || row.video_remote),
                encryption: row.encryption === 'omemo' ? 'omemo' : 'none',
                trust: row.encryption === 'omemo' ? str(row.omemo_trust) : '',
            });
        }
    }

    /** Close every peer connection; the cards stay until dismissed. */
    release(): void {
        for (const sid of [...this.#peers.keys()]) this.#close(sid);
    }

    // -- what the backend says -----------------------------------------

    /** One `calls <Name>` event. Unknown names are ignored. */
    handle(name: string, args: Args): void {
        const sid = str(args.sid);
        const acc = str(args.acc);
        if (!sid) return;
        switch (name) {
            case 'Outgoing':
                this.#set({
                    ...blank(sid, acc),
                    peer: str(args.to),
                    direction: 'outgoing',
                    state: 'calling',
                });
                return;
            case 'Incoming':
                this.#set({
                    ...blank(sid, acc),
                    peer: str(args.from),
                    direction: 'incoming',
                    state: 'ringing',
                    video: bool(args.video),
                });
                return;
            case 'Ringing':
                this.#update(sid, (c) => ({ ...c, state: 'ringing' }));
                return;
            case 'Active':
                this.#update(sid, (c) => ({ ...c, state: 'active', startedAt: c.startedAt || Date.now() }));
                return;
            case 'Ended':
                this.#close(sid);
                this.#update(sid, (c) => (c.state === 'failed' ? c : { ...c, state: 'ended' }));
                return;
            case 'Failed':
                this.#close(sid);
                this.#update(sid, (c) => ({ ...c, state: 'failed', endedReason: str(args.reason) }));
                return;
            case 'Warning':
                this.#update(sid, (c) => ({ ...c, warning: str(args.reason) }));
                return;
            case 'Encryption':
                this.#update(sid, (c) =>
                    str(args.encryption) === 'omemo'
                        ? { ...c, encryption: 'omemo', trust: str(args.trust) }
                        : { ...c, encryption: 'none', trust: '' },
                );
                return;
            case 'MediaOpen':
                this.#update(sid, (c) => ({ ...c, state: 'connecting', video: c.video || bool(args.video) }));
                this.#open(sid, acc, str(args.role) === 'offer', bool(args.video), servers(args.ice_servers));
                return;
            case 'MediaRemote':
                this.#remote(sid, acc, str(args.type) as RTCSdpType, str(args.sdp));
                return;
            case 'MediaCandidate':
                this.#candidate(sid, str(args.candidate), str(args.mid));
                return;
            case 'MediaClose':
                this.#close(sid);
                return;
            default:
                return;
        }
    }

    // -- the peer connection -------------------------------------------

    #open(sid: string, acc: string, offer: boolean, video: boolean, iceServers: RTCIceServer[]): void {
        // The backend never opens twice, but a page that missed a close
        // would otherwise leak a live microphone.
        this.#close(sid);
        // The constructor itself can refuse. Firefox throws NS_ERROR_UNEXPECTED
        // when WebRTC is switched off (media.peerconnection.enabled, or an
        // extension that does the same), and either browser can object to an
        // ICE server entry. The second is worth one more try without the
        // servers -- a call on host candidates alone still connects on a LAN
        // -- and the first has to reach the backend as mediaFailed, so the
        // Jingle session is terminated and the peer is told, rather than
        // leaving a card at "connecting" and an exception in the console.
        let pc: RTCPeerConnection;
        try {
            pc = this.#deps.peerConnection({ iceServers });
        } catch (first) {
            if (iceServers.length === 0) {
                this.api.callsMediaFailed(acc, sid, `peer connection unavailable: ${message(first)}`);
                return;
            }
            try {
                pc = this.#deps.peerConnection({ iceServers: [] });
                console.warn('anotherim: ICE servers refused, calling without them', message(first), iceServers);
            } catch (second) {
                this.api.callsMediaFailed(acc, sid, `peer connection unavailable: ${message(second)}`);
                return;
            }
        }
        const remote = new MediaStream();
        const peer: Peer = { pc, remote, local: null, queue: Promise.resolve(), closed: false };
        this.#peers.set(sid, peer);

        pc.onicecandidate = (e) => {
            // The null candidate is end-of-candidates, which the backend
            // deliberately never sends (calls.tcl, "notes about order").
            if (!e.candidate?.candidate) return;
            this.api.callsLocalCandidate(acc, sid, e.candidate.candidate, e.candidate.sdpMid ?? '');
        };
        pc.onconnectionstatechange = () => {
            if (!peer.closed) this.api.callsMediaState(acc, sid, pc.connectionState);
        };
        pc.ontrack = (e) => {
            remote.addTrack(e.track);
            // A new object, or lit sees the same stream and draws nothing new.
            this.#update(sid, (c) => ({ ...c, remoteStream: remote }));
        };

        this.#enqueue(sid, async () => {
            let local: MediaStream;
            try {
                local = await this.#deps.userMedia({ audio: true, video: video ? { facingMode: 'user' } : false });
            } catch (err) {
                const what = video ? 'camera or microphone' : 'microphone';
                this.api.callsMediaFailed(acc, sid, `${what} unavailable: ${message(err)}`);
                return;
            }
            if (peer.closed) {
                // Hung up while the permission prompt was showing.
                for (const t of local.getTracks()) t.stop();
                return;
            }
            peer.local = local;
            for (const t of local.getTracks()) pc.addTrack(t, local);
            this.#update(sid, (c) => ({ ...c, localStream: video ? local : null }));
            this.#applyTracks(sid);
            if (!offer) return;
            const description = await pc.createOffer();
            await pc.setLocalDescription(description);
            this.api.callsLocalDescription(acc, sid, pc.localDescription?.sdp ?? description.sdp ?? '', 'offer');
        });
    }

    #remote(sid: string, acc: string, type: RTCSdpType, sdp: string): void {
        this.#enqueue(sid, async () => {
            const peer = this.#peers.get(sid);
            if (!peer || peer.closed) return;
            const { pc } = peer;
            try {
                await pc.setRemoteDescription({ type, sdp });
                if (type !== 'offer') return;
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                this.api.callsLocalDescription(acc, sid, pc.localDescription?.sdp ?? answer.sdp ?? '', 'answer');
            } catch (err) {
                this.api.callsMediaFailed(acc, sid, `remote ${type} rejected: ${message(err)}`);
            }
        });
    }

    #candidate(sid: string, candidate: string, mid: string): void {
        this.#enqueue(sid, async () => {
            const peer = this.#peers.get(sid);
            if (!peer || peer.closed) return;
            try {
                await peer.pc.addIceCandidate({ candidate, sdpMid: mid });
            } catch (err) {
                // The backend skips a candidate libdatachannel rejects for the
                // same reason: the others may still connect.
                console.warn('anotherim: candidate rejected', message(err));
            }
        });
    }

    #close(sid: string): void {
        const peer = this.#peers.get(sid);
        if (!peer) return;
        peer.closed = true;
        this.#peers.delete(sid);
        for (const t of peer.local?.getTracks() ?? []) t.stop();
        peer.pc.onicecandidate = null;
        peer.pc.onconnectionstatechange = null;
        peer.pc.ontrack = null;
        peer.pc.close();
        this.#update(sid, (c) => ({ ...c, remoteStream: null, localStream: null }));
    }

    /** Mute and camera state onto the tracks, whenever either changes. */
    #applyTracks(sid: string): void {
        const c = this.#calls[sid];
        const local = this.#peers.get(sid)?.local;
        if (!c || !local) return;
        for (const t of local.getAudioTracks()) t.enabled = !c.muted;
        for (const t of local.getVideoTracks()) t.enabled = !c.cameraOff;
    }

    #enqueue(sid: string, work: () => Promise<void>): void {
        const peer = this.#peers.get(sid);
        if (!peer) return;
        peer.queue = peer.queue.then(work).catch((err: unknown) => {
            console.error('anotherim: call media step failed', message(err));
        });
    }

    // -- state ---------------------------------------------------------

    #set(call: Call): void {
        this.#calls = { ...this.#calls, [call.sid]: call };
        this.onChange(this.#calls);
    }

    #update(sid: string, fn: (c: Call) => Call): void {
        const c = this.#calls[sid];
        if (!c) return;
        const next = fn(c);
        if (next === c) return;
        this.#set(next);
    }
}

/** The backend's lifecycle word for a listed call, as a card state. */
function seededState(state: string, incoming: boolean, peerRinging: boolean): CallState {
    switch (state) {
        case 'proposed':
            return peerRinging ? 'ringing' : 'calling';
        case 'ringing':
            return 'ringing';
        case 'active':
            return 'active';
        default:
            // proceeded, new, connecting: media is being set up somewhere.
            return incoming || state ? 'connecting' : 'calling';
    }
}

function blank(sid: string, acc: string): Call {
    return {
        sid,
        acc,
        peer: '',
        direction: 'outgoing',
        state: 'calling',
        video: false,
        muted: false,
        cameraOff: false,
        startedAt: 0,
        endedReason: '',
        warning: '',
        encryption: 'none',
        trust: '',
        remoteStream: null,
        localStream: null,
    };
}

/** `RTCIceServer`s from the backend's rows, credentials only where there are some. */
function servers(v: JsonValue | undefined): RTCIceServer[] {
    if (!Array.isArray(v)) return [];
    const out: RTCIceServer[] = [];
    for (const row of v) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
        const s = row as unknown as IceServer;
        if (!s.urls) continue;
        const server: RTCIceServer = { urls: s.urls };
        if (s.username) server.username = s.username;
        if (s.credential) server.credential = s.credential;
        out.push(server);
    }
    return out;
}

function str(v: JsonValue | undefined): string {
    return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

/** The schema makes these booleans; older backends sent `"1"`. */
function bool(v: JsonValue | undefined): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}

function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
