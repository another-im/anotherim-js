import type { TackyApi } from '../protocol/api.js';
import { BackendError } from '../protocol/backend.js';
import { fromBase64 } from '../protocol/bytes.js';
import type { JsonValue } from '../protocol/frames.js';
import type { CallRow, IceServer, SasEmoji } from '../protocol/model.js';
import { t } from '../i18n/index.js';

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
    /**
     * The short authentication string, once both DTLS fingerprints are known
     * (`<Security>`): seven emoji the two ends compare aloud, which catch a
     * fingerprint swapped in the signalling whether or not OMEMO sealed it.
     * Empty until then.
     */
    sas: SasEmoji[];
    /** What the peer sends; null until the first track. */
    remoteStream: MediaStream | null;
    /** Our own camera, for the self-view; null for an audio call. */
    localStream: MediaStream | null;
}

/** The browser APIs the engine reaches for, so a test can hand it fakes. */
export interface CallDeps {
    peerConnection: (config: RTCConfiguration) => RTCPeerConnection;
    userMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
    /**
     * What the browser already knows about the microphone, without asking:
     * `denied` is the one answer acted on. `''` where `navigator.permissions`
     * is missing or does not know the name (Firefox before 131, older WebKit).
     */
    micPermission: () => Promise<PermissionState | ''>;
}

/**
 * How long a call that never started says so in its chat, as the Timer on
 * `ChatPage.qml`'s `callNotice`.
 */
export const NOTICE_MS = 6000;

/** Where a chat's notice is kept in `AppState.callNotices`. */
export function noticeKey(acc: string, jid: string): string {
    return `${acc}\n${jid}`;
}

/** The notice a chat should show, or `''`. What the chat view reads. */
export function noticeFor(notices: Record<string, string>, acc: string, jid: string): string {
    return notices[noticeKey(acc, jid)] ?? '';
}

/**
 * The data channel's low mark (JINGLE-FT.md §2): the backend hands over
 * 256 KiB per window and waits for `dataLow`, which fires when the send
 * buffer has drained below this.
 */
export const DATA_LOW_MARK = 65536;

interface Peer {
    pc: RTCPeerConnection;
    /** Null for a data-only peer connection, which carries no media. */
    remote: MediaStream | null;
    local: MediaStream | null;
    /**
     * A file transfer's channel (JINGLE-FT.md §2.3): the one we made as the
     * offerer, or the one the peer's offer brought. Null on a call's pc.
     */
    channel: RTCDataChannel | null;
    /** A `dataLow` report is queued (§2 pacing): one per burst of sends, not one per chunk. */
    lowQueued: boolean;
    /** The serialisation point for everything done to `pc`. */
    queue: Promise<void>;
    closed: boolean;
    /**
     * A group call's pair (groupcall.tcl): the room and the participant the
     * four events carry beside the sid. Null for a 1:1 call, whose sid is a
     * card here; a pair's sid is not, so what its pc yields goes to
     * `onGroupMedia` instead.
     */
    group: { acc: string; room: string; participant: string } | null;
}

/** What a group call's pair tells the room's view: their stream, our camera, or that the pair closed. */
export interface GroupMediaEvent {
    acc: string;
    room: string;
    /** The participant's full JID; '' for our own camera. */
    participant: string;
    kind: 'remote' | 'local' | 'closed';
    stream: MediaStream | null;
}

type Args = Record<string, JsonValue | undefined>;

export class Calls {
    #calls: Record<string, Call> = {};
    #peers = new Map<string, Peer>();
    /** The account each data pc was opened under, for the reports `#sendData` makes. */
    #dataAcc = new Map<string, string>();
    readonly #deps: CallDeps;
    #inputs: () => { capture: string; camera: string } = () => ({ capture: '', camera: '' });
    #notices: Record<string, string> = {};
    #noticeTimers = new Map<string, ReturnType<typeof setTimeout>>();
    #onNotices: (notices: Record<string, string>) => void = () => undefined;
    /** Told about a group pair's media (`state/group-calls.ts` listens). */
    onGroupMedia: (e: GroupMediaEvent) => void = () => undefined;
    /** Mute and camera for a room's pairs, kept here so a pair opened later starts the same way. */
    #groupTracks = new Map<string, { muted: boolean; cameraOff: boolean }>();

    constructor(
        private readonly api: TackyApi,
        private readonly onChange: (calls: Record<string, Call>) => void,
        deps: Partial<CallDeps> = {},
    ) {
        this.#deps = {
            peerConnection: deps.peerConnection ?? ((config) => new RTCPeerConnection(config)),
            userMedia: deps.userMedia ?? browserUserMedia,
            micPermission: deps.micPermission ?? browserMicPermission,
        };
    }

    /** The devices the next `getUserMedia` asks for (`call-devices.ts`). */
    useInputs(fn: () => { capture: string; camera: string }): void {
        this.#inputs = fn;
    }

    /** Where the chats' notices go; the store keeps them in `AppState`. */
    onNotices(fn: (notices: Record<string, string>) => void): void {
        this.#onNotices = fn;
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

    /**
     * Ring someone from a button, which is `start` with nothing left to throw.
     *
     * A call that is refused before it has a sid has no card to say so on,
     * so it says so in the chat it was started from -- `CallsModel`'s
     * `startFailed` and `microphoneDenied`, drawn by `ChatPage.qml` as its
     * `callNotice`. With the page holding the media (`checkMic`), a
     * microphone the browser has already been told to refuse is caught here,
     * before the peer is rung for a call that could only fail.
     */
    async place(acc: string, peer: string, video: boolean, checkMic: boolean): Promise<string | null> {
        if (checkMic && (await this.#deps.micPermission().catch(() => '')) === 'denied') {
            this.notice(acc, peer, mediaErrorText({ name: 'NotAllowedError' }, false));
            return null;
        }
        try {
            return await this.start(acc, peer, video);
        } catch (err) {
            // The backend's own words, as `startFailed` carries them, without
            // the `calls.start:` the request layer puts in front for the console.
            const why = err instanceof BackendError ? message(err).replace(/^calls\.start: /, '') : message(err);
            this.notice(acc, peer, why || t('The call could not be started.'));
            return null;
        }
    }

    /** Show a notice in one chat for {@link NOTICE_MS}; a second replaces the first. */
    notice(acc: string, jid: string, text: string): void {
        const key = noticeKey(acc, jid);
        clearTimeout(this.#noticeTimers.get(key));
        this.#notices = { ...this.#notices, [key]: text };
        this.#noticeTimers.set(
            key,
            setTimeout(() => this.dismissNotice(acc, jid), NOTICE_MS),
        );
        this.#onNotices(this.#notices);
    }

    /** Tapped away, or timed out. */
    dismissNotice(acc: string, jid: string): void {
        const key = noticeKey(acc, jid);
        clearTimeout(this.#noticeTimers.get(key));
        this.#noticeTimers.delete(key);
        if (!(key in this.#notices)) return;
        const { [key]: _gone, ...rest } = this.#notices;
        this.#notices = rest;
        this.#onNotices(this.#notices);
    }

    /**
     * "Call again" on a card that is over: the same peer from the same
     * account, and the old card goes -- `CallWindow.qml`'s retry, whose new
     * `<Outgoing>` brings its own card.
     */
    async again(sid: string, checkMic: boolean, allowVideo: boolean): Promise<string | null> {
        const c = this.#calls[sid];
        if (!c || (c.state !== 'ended' && c.state !== 'failed')) return null;
        this.dismiss(sid);
        return this.place(c.acc, c.peer, c.video && allowVideo, checkMic);
    }

    accept(sid: string): void {
        const c = this.#calls[sid];
        if (!c) return;
        this.api.callsAccept(c.acc, sid);
        this.#update(sid, (x) => ({ ...x, state: 'connecting' }));
    }

    /*
     * Both end the card here too, as `CallsModel::reject` and `hangup` do: the
     * backend answers with `<Ended>` for a call it still knows, but when the
     * peer terminated first it may already have forgotten the sid, and a card
     * waiting for that event would ring -- or hold the microphone -- for ever.
     */

    reject(sid: string): void {
        const c = this.#calls[sid];
        if (!c) return;
        this.api.callsReject(c.acc, sid);
        this.#endLocally(sid);
    }

    hangup(sid: string): void {
        const c = this.#calls[sid];
        if (!c) return;
        this.api.callsHangup(c.acc, sid);
        this.#endLocally(sid);
    }

    #endLocally(sid: string): void {
        this.#close(sid);
        this.#update(sid, (c) => (c.state === 'ended' || c.state === 'failed' ? c : { ...c, state: 'ended' }));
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

    /**
     * Every card's mute button, when the backend owns the microphone: there
     * the one gain is process-wide, so muting it mutes every call, and 0 is
     * what muted means (`AudioDevices`).
     */
    markMuted(muted: boolean): void {
        for (const sid of Object.keys(this.#calls)) this.#update(sid, (c) => (c.muted === muted ? c : { ...c, muted }));
    }

    /**
     * Put a newly picked microphone or camera on every call that is up.
     *
     * `RTCRtpSender.replaceTrack` swaps what is sent without renegotiating,
     * which matters here more than in most clients: a renegotiation would be
     * a Jingle `content-modify` round trip the backend does not do. Where the
     * sender cannot (no `getSenders`, no `replaceTrack`) the pick waits for
     * the next call and the card says so, rather than dropping the one that
     * works.
     */
    swapInput(kind: 'capture' | 'camera'): void {
        const trackKind = kind === 'capture' ? 'audio' : 'video';
        for (const [sid, peer] of this.#peers) {
            const old = peer.local?.getTracks().find((t) => t.kind === trackKind);
            if (!old) continue;
            this.#enqueue(sid, async () => {
                const sender = peer.pc.getSenders?.().find((s) => s.track?.kind === trackKind);
                if (!sender?.replaceTrack) {
                    this.#update(sid, (c) => ({ ...c, warning: t('The new device is used from the next call.') }));
                    return;
                }
                let fresh: MediaStream;
                try {
                    fresh = await this.#deps.userMedia(this.#constraints(kind === 'camera', kind));
                } catch (err) {
                    this.#update(sid, (c) => ({ ...c, warning: mediaErrorText(err, kind === 'camera') }));
                    return;
                }
                const track = fresh.getTracks().find((t) => t.kind === trackKind);
                if (peer.closed || !track || !peer.local) {
                    for (const t of fresh.getTracks()) t.stop();
                    return;
                }
                await sender.replaceTrack(track);
                peer.local.removeTrack(old);
                old.stop();
                peer.local.addTrack(track);
                this.#applyTracks(sid);
            });
        }
    }

    /**
     * What to ask `getUserMedia` for. `deviceId` as a bare string is an
     * *ideal*, not `exact`: a remembered device that has been unplugged falls
     * back to the default instead of failing the call with an
     * `OverconstrainedError` -- the same fallback tacky makes for a stale
     * `audio_input_device`.
     */
    #constraints(video: boolean, only?: 'capture' | 'camera'): MediaStreamConstraints {
        const { capture, camera } = this.#inputs();
        const audio: MediaTrackConstraints | boolean = capture ? { deviceId: capture } : true;
        const cam: MediaTrackConstraints = camera ? { facingMode: 'user', deviceId: camera } : { facingMode: 'user' };
        if (only === 'capture') return { audio, video: false };
        if (only === 'camera') return { audio: false, video: cam };
        return { audio, video: video ? cam : false };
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
                sas: sasOf(row.sas_emoji, row.sas_names),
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
            case 'Security':
                // Both fingerprints known: the emoji, with the verdict as it
                // stands (`none` for a fingerprint that came in the clear).
                this.#update(sid, (c) => ({
                    ...c,
                    encryption: str(args.encryption) === 'omemo' ? 'omemo' : 'none',
                    trust: str(args.encryption) === 'omemo' ? str(args.trust) : '',
                    sas: sasOf(args.sas_emoji as unknown, args.sas_names as unknown),
                }));
                return;
            case 'MediaOpen':
                // A pc opened for a file (JINGLE-FT.md §2.3): no card, no
                // devices, one data channel.
                if (bool(args.data)) {
                    this.#openData(sid, acc, str(args.role) === 'offer', servers(args.ice_servers));
                    return;
                }
                this.#update(sid, (c) => ({ ...c, state: 'connecting', video: c.video || bool(args.video) }));
                this.#open(
                    sid,
                    acc,
                    str(args.role) === 'offer',
                    bool(args.video),
                    servers(args.ice_servers),
                    // A group pair names its room and tile (media_remote.tcl); a call names neither.
                    str(args.room) ? { acc, room: str(args.room), participant: str(args.participant) } : null,
                );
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
            case 'MediaData':
                this.#sendData(sid, str(args.b64));
                return;
            case 'MediaDataClose':
                this.#peers.get(sid)?.channel?.close();
                return;
            default:
                return;
        }
    }

    // -- the data channel (JINGLE-FT.md §2.3) ----------------------------

    /**
     * A peer connection for a file: the backend's `jinglefile` module runs
     * XEP-0234 and needs from the page exactly what a call needs -- an
     * offer or an answer, the candidates, the connection state -- plus one
     * data channel, whose bytes cross the pipe base64. The offerer makes the
     * channel before its offer (which is what puts the SCTP m-line in it);
     * the answerer takes the one the offer brings, whatever its label, as
     * Conversations does.
     */
    #openData(sid: string, acc: string, offer: boolean, iceServers: RTCIceServer[]): void {
        this.#close(sid);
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
                console.warn('anotherim: ICE servers refused, transferring without them', message(first), iceServers);
            } catch (second) {
                this.api.callsMediaFailed(acc, sid, `peer connection unavailable: ${message(second)}`);
                return;
            }
        }
        const peer: Peer = { pc, remote: null, local: null, channel: null, lowQueued: false, queue: Promise.resolve(), closed: false, group: null };
        this.#peers.set(sid, peer);
        this.#dataAcc.set(sid, acc);

        const wire = (ch: RTCDataChannel) => {
            peer.channel = ch;
            ch.binaryType = 'arraybuffer';
            ch.bufferedAmountLowThreshold = DATA_LOW_MARK;
            ch.onopen = () => {
                if (peer.closed) return;
                this.api.callsDataState(acc, sid, 'open');
                // Once right after open, so a sender waiting for room is released.
                this.api.callsDataLow(acc, sid);
            };
            ch.onclose = () => {
                if (!peer.closed) this.api.callsDataState(acc, sid, 'closed');
            };
            ch.onmessage = (e: MessageEvent) => {
                if (peer.closed) return;
                const d: unknown = e.data;
                const bytes =
                    d instanceof ArrayBuffer
                        ? new Uint8Array(d)
                        : ArrayBuffer.isView(d)
                          ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
                          : typeof d === 'string'
                            ? new TextEncoder().encode(d)
                            : new Uint8Array(0);
                this.api.callsDataMessage(acc, sid, bytes);
            };
            ch.onbufferedamountlow = () => {
                if (!peer.closed) this.api.callsDataLow(acc, sid);
            };
        };
        if (offer) {
            try {
                wire(pc.createDataChannel('file', { protocol: 'xmpp-jingle', ordered: true }));
            } catch (err) {
                this.api.callsMediaFailed(acc, sid, `data channel unavailable: ${message(err)}`);
                this.#close(sid);
                return;
            }
        } else {
            pc.ondatachannel = (e: RTCDataChannelEvent) => {
                if (!peer.closed) wire(e.channel);
            };
        }

        pc.onicecandidate = (e) => {
            if (!e.candidate?.candidate) return;
            this.api.callsLocalCandidate(acc, sid, e.candidate.candidate, e.candidate.sdpMid ?? '');
        };
        pc.onconnectionstatechange = () => {
            if (!peer.closed) this.api.callsMediaState(acc, sid, pc.connectionState);
        };

        if (!offer) return;
        this.#enqueue(sid, async () => {
            if (peer.closed) return;
            const description = await pc.createOffer();
            await pc.setLocalDescription(description);
            this.api.callsLocalDescription(acc, sid, pc.localDescription?.sdp ?? description.sdp ?? '', 'offer');
        });
    }

    /** One chunk from the backend onto the channel. */
    #sendData(sid: string, b64: string): void {
        const peer = this.#peers.get(sid);
        const ch = peer?.channel;
        if (!peer || peer.closed || !ch) return;
        if (ch.readyState !== 'open') {
            console.warn('anotherim: data channel not open', sid, ch.readyState);
            return;
        }
        try {
            ch.send(fromBase64(b64));
        } catch (err) {
            console.warn('anotherim: data channel send failed', message(err));
            return;
        }
        /*
         * The browser's `bufferedamountlow` fires only when the buffer
         * crosses the mark downwards, and a channel that drains as fast as
         * it is fed never crosses: the backend would send one window and
         * wait for ever. So a send that left the buffer under the mark
         * reports low itself -- once per burst, coalesced through a
         * microtask, as `media_rtc.tcl` coalesces through `after idle`. A
         * buffer that filled is still reported by the native event.
         */
        if (ch.bufferedAmount <= DATA_LOW_MARK && !peer.lowQueued) {
            peer.lowQueued = true;
            queueMicrotask(() => {
                peer.lowQueued = false;
                if (peer.closed || ch.readyState !== 'open') return;
                if (ch.bufferedAmount <= DATA_LOW_MARK) this.#dataLow(sid);
            });
        }
    }

    /** `dataLow` for the account the pc was opened under. */
    #dataLow(sid: string): void {
        const acc = this.#dataAcc.get(sid);
        if (acc !== undefined) this.api.callsDataLow(acc, sid);
    }

    // -- the peer connection -------------------------------------------

    #open(
        sid: string,
        acc: string,
        offer: boolean,
        video: boolean,
        iceServers: RTCIceServer[],
        group: Peer['group'] = null,
    ): void {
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
        const peer: Peer = { pc, remote, local: null, channel: null, lowQueued: false, queue: Promise.resolve(), closed: false, group };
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
            if (group) this.onGroupMedia({ ...group, kind: 'remote', stream: remote });
        };

        this.#enqueue(sid, async () => {
            let local: MediaStream;
            try {
                local = await this.#deps.userMedia(this.#constraints(video));
            } catch (err) {
                // The reason becomes the card's "Call failed" line, so it is
                // said the way a person reads it rather than as the DOMException.
                this.api.callsMediaFailed(acc, sid, mediaErrorText(err, video));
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
            // The one camera feeds every pair; the room's own tile draws it once.
            if (group && video) this.onGroupMedia({ ...group, participant: '', kind: 'local', stream: local });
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
        this.#dataAcc.delete(sid);
        for (const t of peer.local?.getTracks() ?? []) t.stop();
        peer.pc.onicecandidate = null;
        peer.pc.onconnectionstatechange = null;
        peer.pc.ontrack = null;
        peer.pc.ondatachannel = null;
        if (peer.channel) {
            peer.channel.onopen = null;
            peer.channel.onclose = null;
            peer.channel.onmessage = null;
            peer.channel.onbufferedamountlow = null;
            try {
                peer.channel.close();
            } catch {
                // Already closed with the pc; nothing to do.
            }
        }
        peer.pc.close();
        this.#update(sid, (c) => ({ ...c, remoteStream: null, localStream: null }));
        if (peer.group) this.onGroupMedia({ ...peer.group, kind: 'closed', stream: null });
    }

    /**
     * A group call's mute and camera, which are the tracks of every pair of
     * that room here as they are the one call's tracks in `setMuted`: the
     * module's `setMuted`/`setVideo` reach a backend that owns no media on
     * this side.
     */
    setGroupTracks(acc: string, room: string, state: { muted: boolean; cameraOff: boolean }): void {
        this.#groupTracks.set(`${acc}\n${room}`, state);
        for (const [sid, peer] of this.#peers) {
            if (peer.group && peer.group.acc === acc && peer.group.room === room) this.#applyTracks(sid);
        }
    }

    /** Mute and camera state onto the tracks, whenever either changes. */
    #applyTracks(sid: string): void {
        const peer = this.#peers.get(sid);
        const local = peer?.local;
        if (!peer || !local) return;
        const c = peer.group ? this.#groupTracks.get(`${peer.group.acc}\n${peer.group.room}`) : this.#calls[sid];
        if (!c) return;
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

/**
 * A `getUserMedia` refusal, readable.
 *
 * The browser's own message is written for developers ("Permission denied",
 * "Requested device not found") and differs by engine, so the names that
 * mean something to the person in front of it are said plainly and the rest
 * keep the old `... unavailable: <message>` form, which is at least honest.
 */
export function mediaErrorText(err: unknown, video: boolean): string {
    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
    switch (name) {
        case 'NotAllowedError':
        case 'PermissionDeniedError':
        case 'SecurityError':
            return video ? t('Camera or microphone access is off for another.im.') : t('Microphone access is off for another.im.');
        case 'NotFoundError':
        case 'DevicesNotFoundError':
            return video ? t('No camera or microphone was found.') : t('No microphone was found.');
        case 'NotReadableError':
        case 'TrackStartError':
            return video ? t('The camera or microphone is in use by another application.') : t('The microphone is in use by another application.');
        case 'OverconstrainedError':
            return video ? t('The chosen camera or microphone is not available.') : t('The chosen microphone is not available.');
        case 'NoMediaDevices':
            return video
                ? t('This page cannot reach the camera or microphone: it is not served over HTTPS.')
                : t('This page cannot reach the microphone: it is not served over HTTPS.');
        default:
            return video
                ? t('camera or microphone unavailable: {why}', { why: message(err) })
                : t('microphone unavailable: {why}', { why: message(err) });
    }
}

/**
 * `navigator.mediaDevices` is undefined outside a secure context (plain
 * http, some embeddings), and calling through it would be a TypeError nobody
 * could read.
 */
function browserUserMedia(c: MediaStreamConstraints): Promise<MediaStream> {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!md?.getUserMedia) {
        return Promise.reject(Object.assign(new Error('no mediaDevices'), { name: 'NoMediaDevices' }));
    }
    return md.getUserMedia(c);
}

async function browserMicPermission(): Promise<PermissionState | ''> {
    const p = typeof navigator !== 'undefined' ? navigator.permissions : undefined;
    if (!p?.query) return '';
    try {
        // Not in TypeScript's `PermissionName`, and not in every engine: a
        // TypeError from one that does not know it is the '' answer.
        return (await p.query({ name: 'microphone' as PermissionName })).state;
    } catch {
        return '';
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
        sas: [],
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

/** The SAS as the wire carries it (two parallel lists) into one list of emoji with names. */
export function sasOf(emoji: unknown, names: unknown): SasEmoji[] {
    if (!Array.isArray(emoji)) return [];
    const n = Array.isArray(names) ? names : [];
    return emoji.map((e, i) => ({ emoji: String(e), name: typeof n[i] === 'string' ? (n[i] as string) : '' }));
}
