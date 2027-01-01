import type { TackyApi } from '../protocol/api.js';
import type { MediaEngine } from '../protocol/model.js';
import { fromBase64 } from '../protocol/bytes.js';
import type { JsonValue } from '../protocol/frames.js';
import type { CallRow, IceServer, SasEmoji } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { MEDIA_TIMEOUT_MS, bounded, mediaErrorText, stopStream } from './media-errors.js';
import { reason } from './reason.js';
import { browserDisplayMedia, canCaptureScreen, knownExtensions, markedScreens, newVideoTransceivers, refusal, sameNumbers, TWO_VIDEOS, videoSender, withinOffer, withOurLines } from './call-video.js';
import { applyPlayback, feedSinks, releaseSinks } from '../views/call-media.js';
import {
    attachFrameTransform,
    frameStreams,
    onTrackDecrypted,
    type EncodedStreams,
    type FrameStreams,
    type FrameTransformOptions,
} from '../protocol/frame-e2ee.js';
import { wireBool, wireStr } from '../protocol/coerce.js';

export { MEDIA_TIMEOUT_MS, mediaErrorText };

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
 *   `<MediaRestartIce>` offer again under new ICE credentials
 *   `<MediaClose>`      close it all and stop the devices
 *
 * and takes five notifies back: `local_description`, `local_candidate`,
 * `media_state`, `media_received` and `media_failed`. That is the whole contract. Converse's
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
    /**
     * What the store, the sheets and the sinks know the call by: its sid,
     * or, when another of our accounts already holds that sid, the account
     * and the sid (`callKey`). One account calling another on this same app
     * gives both legs one sid -- ours going out and the other account's ring
     * -- and keyed by the sid alone the ring took the place of our call, so
     * its `<Ended>` closed our screen and our hang-up went to the account
     * that was not in the call.
     */
    key: string;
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
    /**
     * How it ended, `<Ended>`'s `-outcome` (calls.tcl Finish): `ended`,
     * `missed`, `unanswered`, `declined`, `other_device`; '' before, or where
     * the backend did not say. The call screen's status line words it.
     */
    outcome?: string;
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
     * (`<Security>`): the emoji the two ends compare aloud, which catch a
     * fingerprint swapped in the signalling whether or not OMEMO sealed it:
     * eight with the SAS commitment, the older seven without (`sasWeak`).
     * Empty until then. On a call to a gateway's user (calls.tcl "A
     * gateway's SAS") the gateway's network's emoji instead, Telegram's
     * four, with no names: see `sasGateway`.
     */
    sas: SasEmoji[];
    /**
     * Whether `sas` is a gateway's (its network's emoji, compared with the
     * other person's app there) rather than our seven: `<Security>` gave
     * emoji with no indices into our table and no names.
     */
    sasGateway: boolean;
    /**
     * Our own code is the older, uncommitted one (`sas_committed` false: a
     * peer or backend without the SAS commitment), weaker than the eight
     * emoji: a fingerprint swapped in the signalling could be ground to
     * match it. False while unknown and for a gateway's emoji.
     */
    sasWeak: boolean;
    /** Our DTLS fingerprint and the peer's, as `<Security>` carries them; '' until then. */
    dtlsLocal: string;
    dtlsRemote: string;
    /**
     * The media path dropped while the call was up and has not come back
     * yet: the backend's "media path interrupted" warning (or, where the
     * page holds the peer connection, its own `disconnected`), cleared by
     * the next `<Active>`.
     */
    reconnecting: boolean;
    /**
     * What the peer says of its side (`<PeerState>`, XEP-0167 session-info):
     * it is not sending sound, not sending its camera, or has us on hold.
     * All three clear with its `<active/>`, and with the call's end.
     */
    peerMuted: boolean;
    peerCameraOff: boolean;
    peerHeld: boolean;
    /** Milliseconds since the epoch the call ended, once it has, for the length the ended screen says; 0 before. */
    endedAt: number;
    /**
     * With the native engine, the frame streams the backend publishes the
     * peer's video and our own camera on (`<VideoTrack>`, `<VideoPreview>`
     * `-name`), which the shell serves to the page
     * (protocol/video-frames.ts); '' while there is none, and always with
     * the remote engine, whose video is the streams below.
     */
    remoteVideoName: string;
    selfVideoName: string;
    /** What the peer sends; null until the first track. */
    remoteStream: MediaStream | null;
    /** Our own camera, for the self-view; null for an audio call. While we share our screen, the screen. */
    localStream: MediaStream | null;
    /**
     * We share our screen (XEP-0507: the video content's category is
     * slides): the screen's track is on the video sender instead of the
     * camera's, which is kept and comes back when the share ends.
     */
    screen: boolean;
    /** The peer's video is its screen (`<ScreenShare>`, CallRow.category). */
    peerScreen: boolean;
    /**
     * Camera and screen go together in this call: this device sends both and
     * the peer takes two videos (libtacky 1.5.0, `<ScreenWithCamera>`,
     * CallRow.screen_with_camera). Else a shared screen has the camera's place.
     */
    both?: boolean;
    /** The screen we share (`screen`) stands beside our camera, on a video of its own. */
    beside?: boolean;
    /** That screen for our self-view: the page's own, or the native engine's frame stream. */
    screenStream?: MediaStream | null;
    selfScreenName?: string;
    /** The peer shares its screen beside its camera: the line's mid (`<ScreenShare>` `mid`), '' while it does not. */
    peerScreenMid?: string;
    /** That screen: the page's track, in a stream of its own, or the native engine's frame stream. */
    peerScreenStream?: MediaStream | null;
    peerScreenName?: string;
    /**
     * Video can be added to this call once it is up, so an audio call has
     * the Camera button: where the page holds the peer connection,
     * and on the native engine whose backend renegotiates (webrtc, as
     * `calls status` names it).
     */
    addVideo: boolean;
    /**
     * Our screen can be shared on this call: the page's
     * `getDisplayMedia` where the page holds the media, the backend's own
     * screen source where `calls status` says `screen` (desktop Linux).
     */
    canScreen: boolean;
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
    /** `getDisplayMedia`, the screen to share (call-video.ts). */
    displayMedia: (constraints: DisplayMediaStreamOptions) => Promise<MediaStream>;
    /** Whether `displayMedia` can work here at all: false on phones and where the webview has none. */
    canDisplay: () => boolean;
    /** The backend was asked to take two videos of a peer's (call-video.ts TWO_VIDEOS). */
    twoVideos: boolean;
    /**
     * A group call's leg heard (its remote stream) or let go (`null`). A
     * leg has no card, so the dock's sinks never see it, and Chrome decodes
     * a remote track only while something plays it: without this the room
     * is silent (call-media.ts's `<audio>` by default).
     */
    legAudio: (key: string, remote: MediaStream | null) => void;
    /**
     * A sender's or receiver's frames through the backend's frame transform
     * (frame-e2ee.ts, `<MediaFrameTransform>`); false where the page cannot.
     */
    frameTransform: (target: RTCRtpSender | RTCRtpReceiver, options: FrameTransformOptions) => boolean;
    /**
     * Chromium's encoded streams, where the page takes them (frame-e2ee.ts):
     * an SFU call's pcs are then made for them, and every sender and
     * receiver goes through them; null, the script transform.
     */
    frameStreams: () => FrameStreams | null;
    /** Each received track id whose first frame the worker decrypted (frame-e2ee.ts); returns the way to stop. */
    onTrackDecrypted: (fn: (track: string) => void) => () => void;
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

/** Whether `c` is over: ended or failed. */
export function callOver(c: Pick<Call, 'state'>): boolean {
    return c.state === 'ended' || c.state === 'failed';
}

/** Whether `c` is a call ringing at us. */
export function ringingAtUs(c: Pick<Call, 'direction' | 'state'>): boolean {
    return c.direction === 'incoming' && c.state === 'ringing';
}

/** Whether `c` is still being put through: calling out or ringing. */
export function callAlerting(c: Pick<Call, 'state'>): boolean {
    return c.state === 'calling' || c.state === 'ringing';
}

/** How long `c` has been connected, in ms; null while it is not. */
export function callElapsed(c: Pick<Call, 'state' | 'startedAt'>, now = Date.now()): number | null {
    return c.state === 'active' && c.startedAt ? now - c.startedAt : null;
}

/** The key of a call whose sid another of our accounts holds too. */
export function callKey(acc: string, sid: string): string {
    return `${acc}\n${sid}`;
}

/**
 * The data channel's low mark (JINGLE-FT.md §2): the backend hands over
 * 256 KiB per window and waits for `data_low`, which fires when the send
 * buffer has drained below this.
 */
export const DATA_LOW_MARK = 65536;

/** How many calls taken down are remembered as over (`Calls.#buried`). */
const BURIED_KEPT = 256;

/** The events a card that is over still takes: how it ended, and the close of what is left of its media. */
const OVER_TAKES = new Set(['Ended', 'Failed', 'MediaClose', 'MediaDataClose']);

/** Video of ours offered mid-call, and what for. */
interface Offered {
    track: MediaStreamTrack;
    purpose: 'camera' | 'screen';
}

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
    /** A `data_low` report is queued (§2 pacing): one per burst of sends, not one per chunk. */
    lowQueued: boolean;
    /** The serialisation point for everything done to `pc`. */
    queue: Promise<void>;
    closed: boolean;
    /** Our screen's track while it is shared (on the video sender instead of the camera; an SFU publisher's own line). */
    screen: MediaStreamTrack | null;
    /**
     * The screen is on a line of its own (`<MediaAddScreen>`: an SFU
     * publisher's, or a call's whose screen is beside the camera), what
     * `<MediaRemoveScreen>` takes off; null while that line is still to be
     * made (`#offerOrWait`). Without `ownLine` it has the camera's sender.
     */
    ownLine?: boolean;
    screenSender?: RTCRtpSender | null;
    /** The shared screen's sound on an SFU publisher (`<MediaAddScreen> -audio 1`): its track and its own line. */
    screenAudio?: MediaStreamTrack | null;
    screenAudioSender?: RTCRtpSender | null;
    /** The offer without an answer is an ICE restart's (`#restartIce`). */
    restarting?: boolean;
    /** The path went (`disconnected`, `failed`) and is not back: `connecting` on the way, under an ICE restart. */
    broken?: boolean;
    /** It has been connected. */
    up?: boolean;
    /** ICE was restarted, and nothing has been seen to come since. */
    renewed?: boolean;
    /** `#pathGone` is at it. */
    looking?: boolean;
    /** `#listen` is at it. */
    listening?: boolean;
    /**
     * The video we offered mid-call (CONTRACT-video.md case 1) and what it
     * was for, until `<Renegotiated>` says how it went: one at a time.
     */
    pending: Offered | null;
    /**
     * In a call that takes two videos (`Call.both`) an offer of ours waits
     * for the exchange under way, or is made again when the peer's came
     * first: `due` until the next `<Renegotiated>`, `waiting` the camera
     * that has no line yet.
     */
    due?: boolean;
    waiting?: Offered | null;
    /**
     * Ours lost to the peer's change: `said` once `<Renegotiated> -rejected`
     * told it with our offer still on the pc, `given` once the peer's offer
     * came first and ours gave way. The other of the two then means nothing new.
     */
    crossed?: '' | 'said' | 'given';
    /** Offers made again since the last exchange that ended well (`#offeredTooEarly`). */
    tries?: number;
    /** The last offer of ours that gave way, for the header extensions it named (call-video.ts `knownExtensions`). */
    givenUp?: string;
    /** The video tracks the peer sends, by their line's mid. */
    videos?: Map<string, MediaStreamTrack>;
    /** Lines the peer's offer marked as a screen of its own, until `<ScreenShare>` names them. */
    marked?: Set<string>;
    /** The line `<ScreenShare>` says is the peer's screen beside its camera, '' for none. */
    peerScreen?: string;
    /** Opened with video while our camera was off: no camera was asked for, the line stands with no track on it. */
    noCamera?: boolean;
    /** Why the camera last did not open again, as the card says it until it does. */
    cameraSaid?: string;
    /** The first offer/answer has been applied: a later `<MediaRemote> offer` is the peer's renegotiation. */
    negotiated: boolean;
    /** A group call's leg: its sound went to `legAudio`, not to a card. */
    leg?: boolean;
    /** The account and sid the pc was opened under (an SFU leg's track reports, the legs' levels). */
    acc?: string;
    sid?: string;
    /**
     * An SFU call's leg (`<MediaOpen> -sfu`, libtacky 1.3): the publisher
     * sends our media and takes nothing back, the subscriber sends nothing
     * and takes the server's offers of everyone else's tracks.
     */
    sfu?: SfuLeg;
    /**
     * An encrypted SFU call's frame transform (`<MediaFrameTransform> -fn
     * -ctx`, libtacky's in the worker's wasm module): every sender and
     * receiver of the pc goes through it, attached once each (`framed`).
     */
    frame?: { fn: number; ctx: number } | null;
    framed?: WeakSet<object>;
    /**
     * Whether an SFU leg's call is encrypted: `unknown` until its
     * `<MediaFrameTransform>` (`framed`) or its first `<MediaRemote>` with
     * none (`clear`: libtacky says the transform before any description of
     * the pc, media_e2ee.tcl's attach and bind); any other pc is `clear`.
     */
    e2ee?: 'unknown' | 'framed' | 'clear';
    /**
     * The pc is of a call whose frames are encrypted (`<MediaOpen> -e2ee 1`):
     * its first `<MediaRemote>` with no frame transform
     * before it fails the pc instead of taking the call for a clear one.
     */
    sealed?: boolean;
    /** The pc was made for Chromium's encoded streams (frame-e2ee.ts): every sender and receiver through them. */
    streams?: FrameStreams | null;
    /** Encoded streams opened while `e2ee` was `unknown`: nothing flows through them until it is known. */
    held?: Array<{ streams: EncodedStreams; options: Omit<FrameTransformOptions, 'fn' | 'ctx'> }>;
    /**
     * Received tracks kept off (`enabled` false) until the worker decrypted
     * a frame of theirs, by track id: a receiver the transform never ran on
     * is never heard (frame-e2ee.ts).
     */
    guarded?: Map<string, MediaStreamTrack>;
    /** Each received track's name (`#trackName`). */
    names?: Map<MediaStreamTrack, string>;
    /** Received tracks ontrack has had (the guard is set on a track's first). */
    seen?: WeakSet<MediaStreamTrack>;
    /** The pc was failed for a frame transform that could not be attached (said once). */
    frameFailed?: boolean;
}

/** An SFU call's leg as `<MediaOpen> -sfu` names it; '' for any other pc. */
export type SfuLeg = 'publisher' | 'subscriber' | '';

function sfuLeg(v: JsonValue | undefined): SfuLeg {
    return v === 'publisher' || v === 'subscriber' ? v : '';
}

type Args = Record<string, JsonValue | undefined>;

export class Calls {
    #calls: Record<string, Call> = {};
    /** By call key, as `#calls`. */
    #peers = new Map<string, Peer>();
    /** The account and sid each data pc was opened under, for the reports `#sendData` makes. */
    #dataAcc = new Map<string, { acc: string; sid: string }>();
    /** The key each account's sid goes by (`callKey` to key), from its first event on. */
    #keys = new Map<string, string>();
    readonly #deps: CallDeps;
    #inputs: () => { capture: string; camera: string } = () => ({ capture: '', camera: '' });
    #notices: Record<string, string> = {};
    #noticeTimers = new Map<string, ReturnType<typeof setTimeout>>();
    #onNotices: (notices: Record<string, string>) => void = () => undefined;
    #onVideoRefused: (call: Call) => void = () => undefined;
    /** Which engine holds the media (`audio engine`): the store's. */
    #engine: () => MediaEngine | '' = () => '';
    /** The camera allowed before the native engine opens it (the Android app asks the system); granted elsewhere. */
    #cameraPermission: () => Promise<boolean> = () => Promise.resolve(true);
    /** The window the screen picker comes up over (the shell's handle for the portal), '' for none. */
    #screenParent: (key: string) => Promise<string> = () => Promise.resolve('');
    /** What the native engine can do, from `calls status`, once asked: null until then. */
    #nativeCaps: NativeCaps | null = null;
    #nativeAsked = false;
    /** The native engine's video we offered (set_video on an audio call), until `<Renegotiated>`: one at a time. */
    #nativePending = new Map<string, 'camera' | 'screen'>();
    /** The starts sent and not yet answered with a sid (`start`). */
    #starts = new Set<{ cancelled: boolean }>();
    /**
     * The one-to-one calls that are over and whose card went (dismissed, or
     * given up before it had one), by `callKey`: an event still on its way
     * for one is dropped, never a card again (issue #255). Sids are not
     * reused, so the last {@link BURIED_KEPT} are plenty.
     */
    #buried = new Set<string>();

    constructor(
        private readonly api: TackyApi,
        private readonly onChange: (calls: Record<string, Call>) => void,
        deps: Partial<CallDeps> = {},
    ) {
        this.#deps = {
            peerConnection: deps.peerConnection ?? ((config) => new RTCPeerConnection(config)),
            userMedia: deps.userMedia ?? browserUserMedia,
            micPermission: deps.micPermission ?? browserMicPermission,
            displayMedia: deps.displayMedia ?? browserDisplayMedia,
            canDisplay: deps.canDisplay ?? (deps.displayMedia ? () => true : canCaptureScreen),
            twoVideos: deps.twoVideos ?? TWO_VIDEOS,
            legAudio: deps.legAudio ?? ((key, remote) => this.#legSink(key, remote)),
            frameTransform: deps.frameTransform ?? attachFrameTransform,
            frameStreams: deps.frameStreams ?? frameStreams,
            onTrackDecrypted: deps.onTrackDecrypted ?? onTrackDecrypted,
        };
        this.#deps.onTrackDecrypted((track) => this.#decrypted(track));
    }

    /** The speaker's volume and output (call-devices.ts), for a leg's sink; unset, a leg plays at the element's own. */
    #playback: (() => { volume: number; sinkId: string }) | null = null;

    /** Where the speaker's volume and output are read, so a leg plays at them as a call does. */
    usePlayback(fn: () => { volume: number; sinkId: string }): void {
        this.#playback = fn;
    }

    /** A leg's sound onto an `<audio>` sink of its own (call-media.ts), outside the dock's cards. */
    #legSink(key: string, remote: MediaStream | null): void {
        if (!remote) {
            releaseSinks(key);
            return;
        }
        feedSinks(key, remote, null);
        if (this.#playback) applyPlayback(this.#playback());
    }

    /** The devices the next `getUserMedia` asks for (`call-devices.ts`). */
    useInputs(fn: () => { capture: string; camera: string }): void {
        this.#inputs = fn;
    }

    /** Which engine holds the media; asked as each call comes. */
    useEngine(fn: () => MediaEngine | ''): void {
        this.#engine = fn;
    }

    /** How the camera is asked for before the native engine opens it on a call that had none (the Android shell's dialog). */
    useCameraPermission(fn: () => Promise<boolean>): void {
        this.#cameraPermission = fn;
    }

    /**
     * Where the shell names the window the native engine's screen picker
     * comes up over (the call's window, as the desktop portal takes a
     * parent); '' leaves the picker on its own.
     */
    useScreenParent(fn: (key: string) => Promise<string>): void {
        this.#screenParent = fn;
    }

    /** The window a screen picker for `key` comes up over (`useScreenParent`), '' when the shell names none in time. */
    screenParent(key: string): Promise<string> {
        return bounded(this.#screenParent(key).catch(() => ''), undefined, PARENT_MS).catch(() => '');
    }

    /** Say `text` on the call itself, the line under its name (a call window's notices). */
    warn(key: string, text: string): void {
        if (!text) return;
        this.#update(key, (c) => (c.warning === text ? c : { ...c, warning: text }));
    }

    /** Where the chats' notices go; the store keeps them in `AppState`. */
    onNotices(fn: (notices: Record<string, string>) => void): void {
        this.#onNotices = fn;
    }

    /** Told when the peer refused the video we offered (the store's toast says so); the audio call goes on. */
    onVideoRefused(fn: (call: Call) => void): void {
        this.#onVideoRefused = fn;
    }

    get calls(): Record<string, Call> {
        return this.#calls;
    }

    // -- what the user does --------------------------------------------

    /**
     * Ring someone. Resolves to the call's key once the backend has a sid.
     * Until then the call has no card, so it is counted as a start on its
     * way (`starting`): a second Start or an Answer in that gap would put
     * two calls up (issue #255).
     */
    async start(acc: string, peer: string, video = false): Promise<string> {
        const pending = { cancelled: false };
        this.#starts.add(pending);
        try {
            return await this.#start(pending, acc, peer, video);
        } finally {
            this.#starts.delete(pending);
        }
    }

    async #start(pending: { cancelled: boolean }, acc: string, peer: string, video: boolean): Promise<string> {
        const sid = await this.api.callsStart(acc, peer, video);
        // `<Outgoing>` has usually arrived by now and knows nothing of video.
        const key = this.#keyOf(acc, sid);
        if (pending.cancelled) {
            // Given up while it was on its way (another call taken instead).
            const c = this.#calls[key];
            if (c) {
                if (!callOver(c)) this.hangup(key);
            } else {
                this.api.callsHangup(acc, sid);
                this.#bury(acc, sid);
            }
            return key;
        }
        this.#update(key, (c) => ({ ...c, video: c.video || video }));
        return key;
    }

    /** Whether a call we placed is on its way to the backend and has no card yet. */
    get starting(): boolean {
        return this.#starts.size > 0;
    }

    /** Hang up every call still on its way, as its sid comes back. */
    cancelStarts(): void {
        for (const s of this.#starts) s.cancelled = true;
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
        // On its way from the press on, the microphone's question included.
        const pending = { cancelled: false };
        this.#starts.add(pending);
        try {
            if (checkMic && (await bounded(this.#deps.micPermission()).catch(() => '')) === 'denied') {
                this.notice(acc, peer, mediaErrorText({ name: 'NotAllowedError' }, false));
                return null;
            }
            if (pending.cancelled) return null;
            return await this.#start(pending, acc, peer, video);
        } catch (err) {
            // The backend's own words, as `startFailed` carries them, without
            // the prefixes the request layer and the backend put in front.
            const why = reason(err);
            this.notice(acc, peer, why || t('The call could not be started.'));
            return null;
        } finally {
            this.#starts.delete(pending);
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
    async again(key: string, checkMic: boolean, allowVideo: boolean): Promise<string | null> {
        const c = this.#calls[key];
        if (!c || !callOver(c)) return null;
        this.dismiss(key);
        return this.place(c.acc, c.peer, c.video && allowVideo, checkMic);
    }

    accept(key: string): void {
        const c = this.#calls[key];
        if (!c) return;
        this.api.callsAccept(c.acc, c.sid);
        this.#update(key, (x) => ({ ...x, state: 'connecting' }));
    }

    /** Answered on the Android shell's own surface, which told the backend: the card is being set up, as after `accept`. */
    answered(key: string): void {
        this.#update(key, (c) => (ringingAtUs(c) ? { ...c, state: 'connecting' } : c));
    }

    /*
     * Both end the card here too, as `CallsModel::reject` and `hangup` do: the
     * backend answers with `<Ended>` for a call it still knows, but when the
     * peer terminated first it may already have forgotten the sid, and a card
     * waiting for that event would ring -- or hold the microphone -- for ever.
     */

    reject(key: string): void {
        const c = this.#calls[key];
        if (!c) return;
        this.api.callsReject(c.acc, c.sid);
        this.#endLocally(key);
    }

    hangup(key: string): void {
        const c = this.#calls[key];
        if (!c) return;
        this.api.callsHangup(c.acc, c.sid);
        this.#endLocally(key);
    }

    #endLocally(key: string): void {
        this.#close(key);
        this.#update(key, (c) =>
            callOver(c) ? c : { ...c, ...over(c), state: 'ended' },
        );
    }

    /**
     * Mute is local: a disabled track sends silence, the peer connection stays
     * as negotiated, and nothing crosses to the backend. The camera is `setCameraOff`.
     */
    setMuted(key: string, muted: boolean): void {
        this.#update(key, (c) => ({ ...c, muted }));
        this.#applyTracks(key);
    }

    /** The camera off (its device let go) or on (opened anew) where the page holds it; what the peer is told is `toggleCamera`'s. */
    setCameraOff(key: string, off: boolean): void {
        this.#update(key, (c) => ({ ...c, cameraOff: off }));
        this.#applyTracks(key);
        this.#cameraWished(key);
    }

    // -- the page's camera: off lets the device go --------------------------
    //
    // A disabled track sends black and keeps the device open, its light on.
    // So the camera's track is there only while the camera is on: off, it is
    // disabled at once (the peer's last picture is black, not a frozen one)
    // and stopped CAMERA_LINGER_MS later, its sender keeping the line with
    // no track; on, the device is opened again onto that sender, with no
    // renegotiation. What is wanted is the card's `cameraOff`, for a group
    // call's legs the grid's camera; everything here reads it again after
    // each wait, so quick presses, a hang-up and a refusal leave no track open.

    /** The grid's camera, for the legs. */
    #legsCamera = true;
    /** The camera last opened, and the pick it was opened for: turned on again it is the same one. */
    #used: { picked: string; id: string; facing: string } | null = null;

    #wantsCamera(key: string): boolean {
        const c = this.#calls[key];
        return c ? !c.cameraOff : this.#legsCamera;
    }

    #cameraTrack(peer: Peer): MediaStreamTrack | undefined {
        return peer.local?.getVideoTracks().find((t) => t.readyState !== 'ended');
    }

    /** The wish changed: the camera opened again in its turn, or let go once its black picture went out. */
    #cameraWished(key: string): void {
        const peer = this.#peers.get(key);
        if (!peer || peer.closed || peer.channel) return;
        if (this.#wantsCamera(key)) {
            this.#enqueue(key, () => this.#openCamera(key, peer));
            return;
        }
        if (!this.#cameraTrack(peer)) return;
        setTimeout(() => {
            if (!peer.closed && !this.#wantsCamera(key)) this.#releaseCamera(key, peer);
        }, CAMERA_LINGER_MS);
    }

    /** The camera's track stopped and out of the call, its line kept. Not on the queue: an exchange under way does not keep the device open. */
    #releaseCamera(key: string, peer: Peer): void {
        const gone = peer.local?.getVideoTracks() ?? [];
        if (!gone.length) return;
        for (const t of gone) {
            t.stop();
            peer.local?.removeTrack(t);
        }
        this.#update(key, (c) => (inPlace(c) ? c : { ...c, localStream: null }));
        if (!this.#calls[key]) this.#legsChanged();
        this.#enqueue(key, async () => {
            if (peer.closed) return;
            for (const sender of peer.pc.getSenders?.() ?? []) if (sender.track && gone.includes(sender.track)) await sender.replaceTrack(null);
        });
    }

    /** The camera wanted and not there: opened, and put on its sender, or offered where the call has no video of ours yet. Runs on the queue. */
    async #openCamera(key: string, peer: Peer): Promise<void> {
        const wanted = () => !peer.closed && this.#wantsCamera(key);
        if (!wanted() || !peer.local || this.#cameraTrack(peer)) return;
        const c = this.#calls[key];
        const covered = !!peer.screen && !peer.ownLine;
        if (!covered && !videoSender(peer.pc, peer.screenSender) && !peer.waiting) {
            // An SFU call asks for its line itself (<MediaAddVideo>), and a leg joined for sound has none.
            if (!c) return;
            if (peer.pending || c.state !== 'active') {
                this.#update(key, (x) => ({ ...x, cameraOff: true }));
                return;
            }
            // Kept for when the path is back (onconnectionstatechange), unless taken back by then.
            if (pathDown(peer)) return;
        }
        const failed = (err: unknown) => {
            // Gone for good, perhaps: the next press takes whichever there is.
            this.#used = null;
            if (!wanted()) return;
            console.warn('anotherim: the camera did not open again', message(err));
            if (this.#calls[key]) {
                peer.cameraSaid = mediaErrorText(err, true);
                this.#update(key, (x) => ({ ...x, cameraOff: true, warning: peer.cameraSaid ?? '' }));
                return;
            }
            // The other legs' too: the grid turns the camera off and says why.
            this.#legsCamera = false;
            for (const fn of [...this.#cameraFailListeners]) fn(peer.acc ?? '', mediaErrorText(err, true));
        };
        let fresh: MediaStream;
        try {
            fresh = await bounded(this.#deps.userMedia(this.#constraints(true, 'camera', true)), stopStream);
        } catch (err) {
            failed(err);
            return;
        }
        const track = this.#cameraOf(fresh);
        const local = peer.local;
        if (!wanted() || !track || !local) {
            track?.stop();
            return;
        }
        if (peer.screen && !peer.ownLine) {
            // The screen is on the sender: the camera takes it back when the share ends.
            local.addTrack(track);
            this.#applyTracks(key);
            return;
        }
        const sender = videoSender(peer.pc, peer.screenSender);
        if (!sender && !peer.waiting) {
            await this.#offerVideo(key, peer, track, 'camera');
            return;
        }
        try {
            if (sender && !(await putOn(peer, sender, track))) return;
        } catch (err) {
            failed(err);
            return;
        }
        // An offer that gives way, or is refused, takes its track with it: this one now.
        if (peer.waiting) peer.waiting = { track, purpose: 'camera' };
        if (peer.pending?.purpose === 'camera') peer.pending = { track, purpose: 'camera' };
        local.addTrack(track);
        this.#applyFrames(peer);
        this.#applyTracks(key);
        if (!wanted()) {
            this.#releaseCamera(key, peer);
            return;
        }
        this.#update(key, (x) => ({ ...x, video: true, localStream: local, warning: x.warning === peer.cameraSaid ? '' : x.warning }));
        if (sender) this.tellMuted(key, 'video', false);
        if (!this.#calls[key]) this.#legsChanged();
    }

    /** The camera's track of a stream just opened, anything beside it stopped; remembered as the one in use. */
    #cameraOf(fresh: MediaStream): MediaStreamTrack | undefined {
        const track = fresh.getVideoTracks()[0];
        for (const t of fresh.getTracks()) if (t !== track) t.stop();
        if (track) this.#noteCamera(track);
        return track;
    }

    #noteCamera(track: MediaStreamTrack): void {
        const s = track.getSettings?.() ?? {};
        this.#used = { picked: this.#inputs().camera, id: s.deviceId ?? '', facing: s.facingMode ?? '' };
    }

    /**
     * Whether a call here can share a screen: `getDisplayMedia` where the
     * page holds the media, the backend's screen source (`calls status`
     * `screen`) with the native engine.
     */
    get canShareScreen(): boolean {
        return this.#caps().canScreen;
    }

    /** What a call can do here, by the engine that holds its media. */
    #caps(): Pick<Call, 'addVideo' | 'canScreen'> {
        switch (this.#engine()) {
            case 'remote':
                return { addVideo: true, canScreen: this.#deps.canDisplay() };
            case 'native':
                return { addVideo: this.#nativeCaps?.video ?? false, canScreen: this.#nativeCaps?.screen ?? false };
            default:
                return { addVideo: false, canScreen: false };
        }
    }

    /**
     * Ask the backend once what its calls can do (`calls status`): whether
     * its media backend renegotiates (webrtc does, so video joins an audio
     * call) and whether it captures a screen. Every card follows the answer.
     */
    #askNative(acc: string): void {
        if (this.#nativeAsked || this.#engine() !== 'native' || !acc) return;
        this.#nativeAsked = true;
        this.api
            .callsStatus(acc)
            .then((st) => {
                const backend = st && typeof st === 'object' ? st.media?.backend : '';
                this.#nativeCaps = { video: backend === 'webrtc', screen: Boolean(st && typeof st === 'object' && st.screen) };
                const caps = this.#caps();
                for (const key of Object.keys(this.#calls)) {
                    this.#update(key, (c) => (c.addVideo === caps.addVideo && c.canScreen === caps.canScreen ? c : { ...c, ...caps }));
                }
            })
            .catch(() => {
                // An older backend, or one between accounts: asked again with the next call.
                this.#nativeAsked = false;
            });
    }

    /** The call's media is the native engine's: no peer connection of the page's under it. */
    #isNative(key: string): boolean {
        return !this.#peers.has(key) && this.#engine() === 'native';
    }

    /**
     * The Camera button where the page holds the media.
     *
     * Off: the track disabled and the peer told (a Jingle <mute/>), which
     * leaves the video content in place, as Conversations does. On: the
     * track enabled again, or, on a call with no camera yet -- an audio
     * call, or one the peer's video came into -- the camera opened and put
     * on the call's video sender, or, with no video content to send on,
     * offered as a new one (libtacky's content-add; `#offerVideo`).
     */
    toggleCamera(key: string): void {
        const c = this.#calls[key];
        if (!c) return;
        if (this.#isNative(key)) {
            this.#nativeCamera(key, c);
            return;
        }
        const off = !c.cameraOff;
        const peer = this.#peers.get(key);
        // Still there (off and on again quickly), the peer hears of it now; opened anew, once it is on its sender.
        const there = !peer || peer.closed || !!peer.channel || !peer.local || !!this.#cameraTrack(peer);
        this.setCameraOff(key, off);
        if ((off || there) && !inPlace(c)) this.tellMuted(key, 'video', off);
    }

    /**
     * Share the screen, or stop. The screen's track takes the
     * camera's place on the video sender -- `replaceTrack`, no
     * renegotiation -- or, on an audio call, comes in as a new video
     * content the way the camera would. The camera is kept, on or off as
     * it was, and goes back on the sender when the share ends, whether by
     * this button or the browser's own "Stop sharing" (the track's `ended`).
     * `calls set_screen_share` marks the content as the screen for the peer
     * (XEP-0507). Where the call takes both (`Call.both`) the screen goes
     * beside the camera instead (`#shareBeside`).
     */
    shareScreen(key: string, on: boolean): void {
        const c = this.#calls[key];
        if (c && this.#isNative(key)) {
            if (on) this.#nativeShare(key, c);
            else this.#nativeUnshare(key, c);
            return;
        }
        const peer = this.#peers.get(key);
        if (!c || !peer || peer.closed || peer.channel) return;
        if (!on) {
            if (c.beside) this.#stopBeside(key, c, peer);
            else this.#stopScreen(key, peer);
            return;
        }
        if (c.both) {
            this.#shareBeside(key, c);
            return;
        }
        if (peer.screen || peer.pending || c.state !== 'active') return;
        // Asked now, still inside the click: getDisplayMedia wants the gesture.
        let asked: Promise<MediaStream>;
        try {
            asked = this.#deps.displayMedia({ video: true, audio: false });
        } catch (err) {
            asked = Promise.reject(err);
        }
        this.#enqueue(key, async () => {
            let stream: MediaStream;
            try {
                stream = await asked;
            } catch (err) {
                // The picker closed is the person's no, and needs no words.
                const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
                if (name !== 'NotAllowedError' && name !== 'AbortError') {
                    this.#update(key, (x) => ({ ...x, warning: t('The screen could not be shared.') }));
                }
                return;
            }
            const track = stream.getVideoTracks()[0];
            for (const t of stream.getTracks()) if (t !== track) t.stop();
            if (!track || peer.closed) {
                track?.stop();
                return;
            }
            // A screen of text: sharp rather than smooth.
            if ('contentHint' in track) track.contentHint = 'detail';
            track.onended = () => this.shareScreen(key, false);
            const sender = videoSender(peer.pc);
            if (!sender) {
                await this.#offerVideo(key, peer, track, 'screen');
                return;
            }
            if (!(await putOn(peer, sender, track))) return;
            peer.screen = track;
            this.#update(key, (x) => ({ ...x, screen: true, localStream: new MediaStream([track]) }));
            // A camera that was off said so to the peer; its picture is the screen now.
            if (this.#calls[key]?.cameraOff) this.tellMuted(key, 'video', false);
            this.api.callsSetScreenShare(c.acc, c.sid, true).catch(() => undefined);
        });
    }

    #stopScreen(key: string, peer: Peer): void {
        const track = peer.screen;
        if (!track) return;
        peer.screen = null;
        track.onended = null;
        const offered = peer.pending?.track === track;
        const local = peer.local;
        this.#update(key, (x) => ({ ...x, screen: false, localStream: local && local.getVideoTracks().length > 0 ? local : null }));
        this.#enqueue(key, async () => {
            const camera = peer.local?.getVideoTracks()[0] ?? null;
            const sender = videoSender(peer.pc);
            if (sender && !peer.closed) await sender.replaceTrack(camera);
            track.stop();
        });
        const c = this.#calls[key];
        // A share still being offered was never marked: `<Renegotiated>` settles it.
        if (!c || offered) return;
        this.api.callsSetScreenShare(c.acc, c.sid, false).catch(() => undefined);
        if (c.cameraOff) this.tellMuted(key, 'video', true);
    }

    /**
     * Our screen beside the camera, where the page holds the media: picked
     * now, inside the click, then `set_screen_share`; libtacky answers with
     * `<MediaAddScreen>`, which takes the picked screen (`#addScreen`).
     */
    #shareBeside(key: string, c: Call): void {
        if (c.screen || c.state !== 'active' || this.#picking.has(key)) return;
        this.#picking.add(key);
        let asked: Promise<MediaStream>;
        try {
            asked = this.#deps.displayMedia({ video: true, audio: false });
        } catch (err) {
            asked = Promise.reject(err);
        }
        asked
            .then(async (stream) => {
                const now = this.#calls[key];
                if (!now || callOver(now) || !this.#peers.has(key)) {
                    stopStream(stream);
                    return;
                }
                this.dropScreen(key);
                const track = stream.getVideoTracks()[0];
                for (const t of stream.getTracks()) if (t !== track) t.stop();
                if (!track) return;
                this.#pickedScreens.set(key, stream);
                this.#begun.delete(key);
                track.onended = () => this.shareScreen(key, false);
                // The capture runs from here on: the button says so, and stops it.
                this.#update(key, (x) => ({ ...x, screen: true, beside: true, screenStream: this.#streamOf(track) }));
                await this.api.callsSetScreenShare(c.acc, c.sid, true);
            })
            .catch((err: unknown) => {
                this.#unpick(key);
                const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
                if (name !== 'NotAllowedError' && name !== 'AbortError') this.warn(key, t('The screen could not be shared.'));
            })
            .finally(() => this.#picking.delete(key));
    }

    /** A picked screen `<MediaAddScreen>` will not take any more (refused, over before its turn): the capture stopped, the button off. */
    #unpick(key: string): void {
        if (!this.#pickedScreens.has(key)) return;
        this.dropScreen(key);
        this.#update(key, (x) => (x.beside ? { ...x, ...NOT_BESIDE } : x));
    }

    /** The calls whose screen beside the camera libtacky has said is begun, since it was last picked. */
    #begun = new Set<string>();

    /** The calls whose screen picker is open (`#shareBeside`). */
    #picking = new Set<string>();

    /** The screen beside the camera stopped: the capture let go at once, then libtacky told; its `<MediaRemoveScreen>` takes the line off. */
    #stopBeside(key: string, c: Call, peer: Peer): void {
        this.#endBeside(key, peer);
        this.api.callsSetScreenShare(c.acc, c.sid, false).catch(() => undefined);
    }

    #endBeside(key: string, peer: Peer): void {
        this.dropScreen(key);
        if (peer.screen) {
            peer.screen.onended = null;
            peer.screen.stop();
        }
        this.#update(key, (x) => (x.beside ? { ...x, ...NOT_BESIDE } : x));
    }

    // -- video on the native engine ---------------------------------------
    //
    // The desktop and Android apps: libwebrtc in the backend holds the
    // camera, the screen and the peer connection, and the page sees frame
    // streams (`<VideoPreview>`, `<VideoTrack>`). `calls set_video` is the
    // whole of it: on an audio call it adds a video content (libtacky's
    // content-add; `<Renegotiated>` says how it went), on a call with video
    // it turns ours on or off (a Jingle <mute/>), and `-source` puts the
    // screen on the same content or the camera back. `set_screen_share`
    // marks the content as the screen for the peer (XEP-0507).

    /**
     * The Camera button on a native call. While the screen is shared the
     * button keeps the camera's wish only: it comes back when the share
     * ends, as on the page's path.
     */
    #nativeCamera(key: string, c: Call): void {
        const on = !(c.video && !c.cameraOff);
        if (inPlace(c)) {
            this.#update(key, (x) => ({ ...x, cameraOff: !on }));
            return;
        }
        if (!on) {
            this.#update(key, (x) => ({ ...x, cameraOff: true }));
            this.#nativeSetVideo(key, false);
            return;
        }
        if (c.video) {
            // A content is there (a video call, or the peer's video taken
            // with ours off): the camera on it. Named, since the source may
            // still be the screen a share left muted.
            this.#update(key, (x) => ({ ...x, cameraOff: false }));
            this.#withCamera(key, () => this.#nativeSetVideo(key, true, 'camera'));
            return;
        }
        if (!c.addVideo || c.state !== 'active' || this.#nativePending.has(key)) return;
        this.#nativePending.set(key, 'camera');
        this.#update(key, (x) => ({ ...x, video: true, cameraOff: false }));
        this.#withCamera(key, () => this.#nativeSetVideo(key, true, 'camera'));
    }

    /** A native call's <Warning> with our camera on: when libtacky has our video off since, it was that no camera opened, and the button says so. */
    async #cameraLost(key: string, why: string): Promise<void> {
        const on = (c: Call | undefined) => !!c && c.video && !c.cameraOff && !c.screen && this.#isNative(key);
        const c = this.#calls[key];
        if (!c || !on(c)) return;
        const rows = await this.api.callsList(c.acc).catch(() => []);
        const row = Array.isArray(rows) ? rows.find((r) => r.sid === c.sid) : undefined;
        if (!row || !wireBool(row.video_muted) || !on(this.#calls[key])) return;
        this.#update(key, (x) => ({ ...x, cameraOff: true, warning: x.warning === why ? t('Camera failed: {why}', { why }) : x.warning }));
    }

    /** The calls whose camera `setAway` turned off, to turn back on when the app is in sight again. */
    #awayCameras = new Set<string>();

    /**
     * The Android app went out of sight (minimized, another app in front,
     * the screen off) or came back (state/native-calls.ts, #211). Away, the
     * WebView is paused and Android may take the camera from an app in the
     * background, which left the peer with our last frame, frozen. So a
     * native call's camera that is on is turned off on purpose -- `calls
     * set_video` off, a Jingle <mute/>: the peer shows our camera as off --
     * and on again when the app is back, the camera then opened afresh (the
     * preferred camera said again, which re-opens it on every call that
     * sends it: libtacky's apply_preferred_camera) in case Android closed
     * it meanwhile; unmuting alone only enables the track again. A camera
     * turned off by hand stays off, and one turned on by hand since is left
     * as it is.
     */
    setAway(away: boolean): void {
        if (away) {
            for (const c of Object.values(this.#calls)) {
                if (c.state !== 'active' || !c.video || c.cameraOff || inPlace(c) || !this.#isNative(c.key)) continue;
                this.#awayCameras.add(c.key);
                this.#update(c.key, (x) => ({ ...x, cameraOff: true }));
                void this.#nativeSetVideo(c.key, false);
            }
            return;
        }
        const keys = [...this.#awayCameras].filter((key) => {
            const c = this.#calls[key];
            return !!c && !callOver(c) && c.video && c.cameraOff && !inPlace(c);
        });
        this.#awayCameras.clear();
        if (keys.length) void this.#cameraBack(keys);
    }

    /**
     * `acc`'s video call `sid` was answered on Android's native screen over
     * the locked phone, with our camera off from the start: as one
     * `setAway` turned off, it comes on when the app is in sight.
     */
    cameraAway(acc: string, sid: string): void {
        const c = Object.values(this.#calls).find((x) => x.acc === acc && x.sid === sid);
        if (!c || !c.video || callOver(c)) return;
        this.#awayCameras.add(c.key);
        this.#update(c.key, (x) => ({ ...x, cameraOff: true }));
    }

    async #cameraBack(keys: string[]): Promise<void> {
        for (const key of keys) this.#update(key, (x) => ({ ...x, cameraOff: false }));
        const granted = await this.#cameraPermission().catch(() => false);
        if (!granted) {
            for (const key of keys) this.#nativeVideoUndone(key, mediaErrorText({ name: 'NotAllowedError' }, true));
            return;
        }
        const on = await Promise.all(keys.map((key) => this.#nativeSetVideo(key, true, 'camera')));
        if (!on.some(Boolean)) return;
        try {
            const id = await this.api.videoGetPreferredCamera();
            this.api.videoSetPreferredCamera(typeof id === 'string' ? id : '');
        } catch {
            // An older backend: the camera unmuted as it was.
        }
    }

    /** `fn` once the camera may be opened, unless it was turned off again meanwhile; refused, the camera goes back off. */
    #withCamera(key: string, fn: () => void): void {
        this.#cameraPermission()
            .catch(() => false)
            .then((granted) => {
                if (granted) {
                    if (!this.#calls[key]?.cameraOff) fn();
                    return;
                }
                this.#nativeVideoUndone(key, mediaErrorText({ name: 'NotAllowedError' }, true));
            });
    }

    /** `calls set_video`; refused, what the button did is undone. */
    #nativeSetVideo(key: string, on: boolean, source?: 'camera' | 'screen', parent = ''): Promise<boolean> {
        const c = this.#calls[key];
        if (!c) return Promise.resolve(false);
        return this.api.callsSetVideo(c.acc, c.sid, on, source, parent).then(
            () => true,
            (err: unknown) => {
                console.warn('anotherim: calls set_video refused', message(err));
                if (on) this.#nativeVideoUndone(key, source === 'screen' ? t('The screen could not be shared.') : '', source === 'screen');
                return false;
            },
        );
    }

    /** Our camera or screen did not go on: the button back off, the call as it was. */
    #nativeVideoUndone(key: string, warning: string, screen = false): void {
        const pending = this.#nativePending.get(key);
        this.#nativePending.delete(key);
        this.#update(key, (x) => ({
            ...x,
            ...(pending ? { video: !!x.remoteVideoName } : {}),
            // The screen refused on a video call leaves its camera as it was.
            cameraOff: screen && !pending ? x.cameraOff : true,
            // A screen beside the camera goes on, and its button says so.
            screen: !!x.beside && x.screen,
            ...(warning ? { warning } : {}),
        }));
    }

    /**
     * Share the screen on a native call: the backend's screen source (the
     * desktop portal's picker) on the call's video content, or on a new one
     * for an audio call, then marked once the content exists. The camera's
     * state is kept for when the share ends.
     */
    #nativeShare(key: string, c: Call): void {
        if (c.screen || !c.canScreen || c.state !== 'active') return;
        if (c.both) {
            this.#nativeShareBeside(key);
            return;
        }
        if (this.#nativePending.has(key)) return;
        const had = c.video;
        if (!had) this.#nativePending.set(key, 'screen');
        // An audio call's camera is off: that is what comes back after.
        this.#update(key, (x) => ({ ...x, video: true, screen: true, cameraOff: had ? x.cameraOff : true }));
        void this.screenParent(key)
            .then((parent) => {
                // Stopped while the shell named the window: nothing was asked.
                if (!this.#calls[key]?.screen) {
                    if (!had) this.#nativeVideoUndone(key, '', true);
                    return false;
                }
                return this.#nativeSetVideo(key, true, 'screen', parent);
            })
            .then((ok) => {
                const now = this.#calls[key];
                // Marked once there is a content; an offered one is marked at its <Renegotiated>.
                if (ok && had && now?.screen) this.api.callsSetScreenShare(now.acc, now.sid, true).catch(() => undefined);
            });
    }

    /** Our screen beside the camera: `set_screen_share` is the whole of it, the picker over the call's window. */
    #nativeShareBeside(key: string): void {
        this.#begun.delete(key);
        this.#update(key, (x) => ({ ...x, screen: true, beside: true }));
        void this.screenParent(key).then((parent) => {
            const now = this.#calls[key];
            // Stopped while the shell named the window: nothing was asked.
            if (!now?.screen) return;
            this.api.callsSetScreenShare(now.acc, now.sid, true, parent).catch((err: unknown) => {
                console.warn('anotherim: calls set_screen_share refused', message(err));
                this.#update(key, (x) => ({ ...x, ...NOT_BESIDE, warning: t('The screen could not be shared.') }));
            });
        });
    }

    /** Stop sharing: the mark off, and the camera back as it was (on, or muted). */
    #nativeUnshare(key: string, c: Call): void {
        if (!c.screen) return;
        if (c.beside) {
            this.#update(key, (x) => ({ ...x, ...NOT_BESIDE }));
            this.api.callsSetScreenShare(c.acc, c.sid, false).catch(() => undefined);
            return;
        }
        this.#update(key, (x) => ({ ...x, screen: false }));
        // A share still being offered: its <Renegotiated> turns it off.
        if (this.#nativePending.get(key) === 'screen') return;
        this.api.callsSetScreenShare(c.acc, c.sid, false).catch(() => undefined);
        if (c.cameraOff) void this.#nativeSetVideo(key, false);
        else this.#withCamera(key, () => void this.#nativeSetVideo(key, true, 'camera'));
    }

    /**
     * A native call's renegotiation finished (`<Renegotiated>`): what the
     * call now carries. Ours refused puts the camera (or the screen) back
     * off with the toast, the audio going on. The peer's video taken comes
     * with ours off (libtacky answers it so and tells the peer), so the
     * Camera button reads off until pressed.
     */
    #nativeRenegotiated(key: string, args: Args): void {
        const pending = this.#nativePending.get(key);
        const c = this.#calls[key];
        const sending = wireBool(args.video_local);
        const receiving = wireBool(args.video_remote);
        // The exchange of a screen beside the camera, which counts in neither: our camera's comes after it.
        if (c?.both && pending === 'camera' && !sending && !wireBool(args.rejected)) return;
        this.#nativePending.delete(key);
        if (!c) return;
        const names = { ...(sending ? {} : { selfVideoName: '' }), ...(receiving ? {} : { remoteVideoName: '' }) };
        if (wireBool(args.rejected)) {
            this.#update(key, (x) => ({
                ...x,
                ...names,
                video: sending || receiving,
                cameraOff: pending || !sending ? true : x.cameraOff,
                screen: !x.beside && (pending === 'screen' || !sending) ? false : x.screen,
            }));
            const now = this.#calls[key];
            if (now && pending) this.#onVideoRefused(now);
            return;
        }
        // Ours is as the button was left (pressed again while it was offered, too); the peer's taken with nothing of ours yet is off.
        const cameraOff = !sending || pending === 'screen' || !c.video ? true : c.cameraOff;
        this.#update(key, (x) => ({
            ...x,
            ...names,
            video: sending || receiving,
            cameraOff: inPlace(x) && sending && pending !== 'screen' ? x.cameraOff : cameraOff,
            ...(sending || x.beside ? {} : { screen: false }),
            ...(receiving ? {} : { peerScreen: false }),
        }));
        if (pending !== 'screen' || !sending) return;
        const now = this.#calls[key];
        if (!now) return;
        // Our screen's content is up: marked as the screen, or, stopped
        // while it was offered, our video off again.
        if (now.screen) this.api.callsSetScreenShare(now.acc, now.sid, true).catch(() => undefined);
        else void this.#nativeSetVideo(key, false);
    }

    /**
     * Our own `<ScreenShare>`: enabled 0 that this page did not ask for is
     * the share stopped by the system (the portal's Stop, the picker
     * cancelled, the stream gone). libtacky has muted our video and told
     * the peer; the buttons follow, the camera off. A screen beside the
     * camera ends alone, whoever ended it (the peer took it off, or turned
     * it away): the camera is not touched.
     */
    #ownScreenShare(key: string, enabled: boolean): void {
        const c = this.#calls[key];
        if (!c || enabled || !c.screen || !this.#isNative(key)) return;
        if (c.beside) {
            this.#update(key, (x) => ({ ...x, ...NOT_BESIDE }));
            return;
        }
        this.#nativePending.delete(key);
        this.#update(key, (x) => ({ ...x, screen: false, cameraOff: true }));
    }

    /**
     * A video content the call does not have yet, offered (CONTRACT-video.md
     * case 1): the track added, a new offer to libtacky, which sends it as a
     * content-add; its answer comes back as `<MediaRemote>`, and
     * `<Renegotiated>` says whether the peer took it. Runs on the queue.
     */
    async #offerVideo(key: string, peer: Peer, track: MediaStreamTrack, purpose: 'camera' | 'screen'): Promise<void> {
        const c = this.#calls[key];
        const { pc } = peer;
        const local = peer.local;
        const stable = isStable(pc);
        // In a call that takes two videos the camera waits for the exchange under way.
        if (c?.both && purpose === 'camera' && local && !peer.closed && c.state === 'active' && (peer.pending || !stable)) {
            peer.waiting = { track, purpose };
            peer.due = true;
            this.#lookAgain(key, peer);
            local.addTrack(track);
            this.#update(key, (x) => ({ ...x, video: true, cameraOff: false, localStream: local }));
            return;
        }
        if (!c || peer.closed || !local || c.state !== 'active' || peer.pending || !stable) {
            if (purpose === 'screen') track.onended = null;
            else this.#update(key, (x) => ({ ...x, cameraOff: true }));
            track.stop();
            return;
        }
        peer.pending = { track, purpose };
        if (purpose === 'camera') {
            local.addTrack(track);
            this.#update(key, (x) => ({ ...x, video: true, cameraOff: false, localStream: local }));
        } else {
            peer.screen = track;
            this.#update(key, (x) => ({ ...x, video: true, screen: true, localStream: new MediaStream([track]) }));
        }
        this.#cameraLine(peer, track, local);
        if (c.both) {
            peer.due = false;
            await this.#offerPublisher(peer, c.acc, c.sid);
            return;
        }
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.api.callsLocalDescription(c.acc, c.sid, pc.localDescription?.sdp ?? offer.sdp ?? '', 'offer');
    }

    /**
     * Our new video's line. `addTrack` takes any line that never sent, so
     * beside the peer's screen it would take that one, where the peer looks
     * for nothing: a line of its own then.
     */
    #cameraLine(peer: Peer, track: MediaStreamTrack, local: MediaStream): void {
        if (peer.peerScreen || peer.marked?.size) peer.pc.addTransceiver(track, { direction: 'sendrecv', streams: [local] });
        else peer.pc.addTrack(track, local);
    }

    /**
     * Our next offer in a call that takes two videos, the lines it needs made
     * for it: now, or once the exchange under way is over (`#renegotiated`).
     */
    async #offerOrWait(key: string, peer: Peer, acc: string, sid: string): Promise<void> {
        const { pc, waiting, local, screen } = peer;
        if (!isStable(pc) || pathDown(peer)) {
            peer.due = true;
            this.#lookAgain(key, peer);
            return;
        }
        peer.due = false;
        peer.waiting = null;
        if (waiting && local) {
            // The peer's own camera, come first, brought a line that takes ours.
            const sender = videoSender(pc, peer.screenSender);
            if (!sender) {
                peer.pending = waiting;
                this.#cameraLine(peer, waiting.track, local);
            } else if (await putOn(peer, sender, waiting.track)) this.tellMuted(key, 'video', !!this.#calls[key]?.cameraOff);
        }
        if (screen && peer.ownLine && !peer.screenSender) {
            peer.screenSender = pc.addTransceiver(screen, { direction: 'sendonly', streams: [new MediaStream([screen])] }).sender;
        }
        await this.#offerPublisher(peer, acc, sid);
    }

    /**
     * A renegotiation finished (`<Renegotiated>`): ours or the peer's,
     * video added or taken away. Ours refused -- the gateway's Telegram
     * contact, a client without content-add -- puts the camera (or the
     * screen) back off, says so in passing, and the audio call goes on.
     *
     * In a call that takes two videos a refusal may only say that the
     * peer's change came first: ours is made again after it (`#lost`).
     */
    #renegotiated(key: string, args: Args): void {
        const peer = this.#peers.get(key);
        if (peer) this.#unmark(peer);
        if (peer && this.#calls[key]?.both && wireBool(args.rejected)) {
            this.#enqueue(key, async () => {
                if (!peer.closed && !this.#lost(peer) && !this.#offeredTooEarly(key, peer, wireStr(args.reason))) this.#settled(key, peer, args);
            });
            return;
        }
        this.#settled(key, peer, args);
        if (peer) peer.tries = 0;
        if (peer?.due) this.#offerDue(key, peer);
    }

    /** What waits behind a restart is looked at again: no word ends the wait for an answer that never comes. */
    #lookAgain(key: string, peer: Peer): void {
        if (!peer.restarting || pathDown(peer)) return;
        setTimeout(() => {
            if (peer.due && !peer.closed) this.#offerDue(key, peer);
        }, OFFER_AGAIN_MS);
    }

    #offerDue(key: string, peer: Peer): void {
        this.#enqueue(key, async () => {
            const c = this.#calls[key];
            if (c && peer.due && !peer.closed) await this.#offerOrWait(key, peer, c.acc, c.sid);
        });
    }

    /**
     * `<Renegotiated> -rejected` that was no word of the peer's: our offer
     * came while another exchange or an ICE restart had the call, and is
     * answered already with its lines refused. What it had, still wanted,
     * goes into another: after the exchange, or in a while where none ends.
     */
    #offeredTooEarly(key: string, peer: Peer, why: string): boolean {
        if (!TOO_EARLY.test(why) || (peer.tries ?? 0) >= MAX_OFFER_TRIES) return false;
        const { pc, screen, screenSender } = peer;
        const lost = !!screen && !!peer.ownLine && !!screenSender && !pc.getTransceivers().some((tr) => tr.sender === screenSender && tr.direction !== 'stopped' && tr.currentDirection !== 'stopped');
        if (!lost && !peer.pending) return false;
        if (lost) peer.screenSender = null;
        peer.waiting ??= peer.pending;
        peer.pending = null;
        peer.due = true;
        peer.tries = (peer.tries ?? 0) + 1;
        setTimeout(() => {
            if (peer.due && !peer.closed) this.#offerDue(key, peer);
        }, OFFER_AGAIN_MS);
        return true;
    }

    /** Whether `<Renegotiated> -rejected` tells of an offer the peer's change came before: it waits to be made again. */
    #lost(peer: Peer): boolean {
        if (peer.crossed === 'given') {
            peer.crossed = '';
            return true;
        }
        if (peer.pc.signalingState !== 'have-local-offer') return false;
        peer.crossed = 'said';
        return true;
    }

    /**
     * The peer's offer comes over ours: ours is answered here, its new lines
     * rejected (`refusal`, which says why it is no rollback), and made again
     * after the peer's, the camera and the screen on new lines, neither
     * asked of the person again.
     */
    async #giveWay(peer: Peer): Promise<void> {
        const { pc, screenSender } = peer;
        peer.crossed = peer.crossed === 'said' ? '' : 'given';
        peer.due = true;
        peer.waiting ??= peer.pending;
        peer.pending = null;
        peer.givenUp = pc.localDescription?.sdp ?? '';
        const sdp = refusal(pc.localDescription?.sdp ?? '', pc.currentRemoteDescription?.sdp ?? '', pc.currentLocalDescription?.sdp ?? '');
        try {
            await pc.setRemoteDescription({ type: 'answer', sdp: withinOffer(sdp, pc.localDescription?.sdp ?? '') });
        } catch (err) {
            // Left to the browser's own rollback under the peer's offer; the lines stay for the next one.
            console.warn('anotherim: our offer did not give way', message(err));
            return;
        }
        if (screenSender && !pc.getTransceivers().some((tr) => tr.sender === screenSender && tr.currentDirection !== 'stopped')) peer.screenSender = null;
    }

    #settled(key: string, peer: Peer | undefined, args: Args): void {
        const pending = peer?.pending ?? null;
        if (peer) peer.pending = null;
        // A camera waiting for its turn is ours all the same.
        const sending = wireBool(args.video_local) || !!peer?.waiting;
        const receiving = wireBool(args.video_remote);
        if (wireBool(args.rejected)) {
            // No camera of ours was in it: what the call has stays.
            if (!pending && this.#calls[key]?.both) return;
            if (pending && peer) this.#dropVideo(peer, pending.track);
            this.#update(key, (c) => ({
                ...c,
                video: sending || receiving,
                cameraOff: true,
                screen: c.beside ? c.screen : false,
                localStream: null,
            }));
            const c = this.#calls[key];
            if (c && pending) this.#onVideoRefused(c);
            return;
        }
        if (peer && !sending) {
            // Our video content went (the peer removed it): the camera and the screen stop with it.
            for (const tr of peer.local?.getVideoTracks() ?? []) this.#dropVideo(peer, tr);
            if (peer.screen && !peer.ownLine) this.#dropVideo(peer, peer.screen);
        }
        if (peer && !receiving && peer.remote) {
            for (const tr of peer.remote.getVideoTracks()) peer.remote.removeTrack(tr);
        }
        this.#update(key, (c) => ({
            ...c,
            video: sending || receiving,
            ...(sending ? {} : { cameraOff: true, screen: c.beside ? c.screen : false, localStream: null }),
            ...(receiving ? {} : { peerScreen: false }),
            remoteStream: peer?.remote ?? c.remoteStream,
        }));
        const c = this.#calls[key];
        if (!c || !peer) return;
        if (pending?.purpose === 'screen' && sending && peer.screen === pending.track) {
            this.api.callsSetScreenShare(c.acc, c.sid, true).catch(() => undefined);
            return;
        }
        // The peer's video taken with nothing of ours on it yet: the peer is
        // told our camera is off, so it shows our name rather than black.
        if (!pending && sending && !(peer.screen && !peer.ownLine) && (peer.local?.getVideoTracks().length ?? 0) === 0) this.tellMuted(key, 'video', true);
    }

    /** One of our video tracks off the call: stopped, out of the stream, no longer the screen. */
    #dropVideo(peer: Peer, track: MediaStreamTrack): void {
        if (peer.screen === track) peer.screen = null;
        track.onended = null;
        track.stop();
        peer.local?.removeTrack(track);
    }

    /**
     * Tell the peer what our mute is, so its screen can say so (it hears
     * the silence either way). Only once the call has a session on the
     * wire; a call still ringing is told at its `<Active>`.
     */
    tellMuted(key: string, media: 'audio' | 'video', on: boolean): void {
        const c = this.#calls[key];
        if (!c || (c.state !== 'active' && c.state !== 'connecting')) return;
        this.api.callsSetMute(c.acc, c.sid, media, on).catch(() => undefined);
    }

    /**
     * Every card's mute button, when the backend owns the microphone: there
     * the one gain is process-wide, so muting it mutes every call, and 0 is
     * what muted means (`AudioDevices`). Kept, for a card that comes later.
     *
     * libtacky keeps each call's own mute beside the gain, and a call muted
     * there stays silent whatever the gain is: it follows here, whoever
     * moved the gain (our Mute, the slider, another window, the Android
     * notification), and the peer hears of it. `refused` when a call could
     * not be unmuted: it is still silent.
     */
    #gainMuted = false;
    markMuted(muted: boolean, refused: () => void = () => undefined): void {
        this.#gainMuted = muted;
        for (const [key, was] of Object.entries(this.#calls)) {
            if (was.muted === muted) continue;
            this.#update(key, (c) => ({ ...c, muted }));
            // One ringing at us is told once it is up (<Active>).
            if (!was.sid || callOver(was) || ringingAtUs(was)) continue;
            this.api.callsSetMute(was.acc, was.sid, 'audio', muted).catch(() => {
                const now = this.#calls[key];
                if (!muted && now && !now.muted && !callOver(now)) refused();
            });
        }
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
        for (const [key, peer] of this.#peers) {
            // A camera that is off is let go: the new one is opened when it goes on.
            const unwanted = () => kind === 'camera' && !this.#wantsCamera(key);
            if (unwanted() || !peer.local?.getTracks().some((t) => t.kind === trackKind)) continue;
            this.#enqueue(key, async () => {
                const old = peer.local?.getTracks().find((t) => t.kind === trackKind);
                if (!old || unwanted()) return;
                // While the screen is shared the camera is not on the sender:
                // the new one waits in the stream for the share to end.
                const sharing = trackKind === 'video' && peer.screen !== null && !peer.ownLine;
                const sender = sharing ? null : peer.pc.getSenders?.().find((s) => s.track?.kind === trackKind && s !== peer.screenSender);
                if (!sharing && !sender?.replaceTrack) {
                    this.#update(key, (c) => ({ ...c, warning: t('The new device is used from the next call.') }));
                    return;
                }
                let fresh: MediaStream;
                try {
                    fresh = await bounded(this.#deps.userMedia(this.#constraints(kind === 'camera', kind)), stopStream);
                } catch (err) {
                    this.#update(key, (c) => ({ ...c, warning: mediaErrorText(err, kind === 'camera') }));
                    return;
                }
                const track = fresh.getTracks().find((t) => t.kind === trackKind);
                if (peer.closed || !track || !peer.local || unwanted()) {
                    for (const t of fresh.getTracks()) t.stop();
                    return;
                }
                if (sender && !(await putOn(peer, sender, track))) return;
                peer.local.removeTrack(old);
                old.stop();
                peer.local.addTrack(track);
                if (kind === 'camera') this.#noteCamera(track);
                this.#applyTracks(key);
                // Turned off meanwhile.
                this.#cameraWished(key);
            });
        }
    }

    /**
     * What to ask `getUserMedia` for. `deviceId` as a bare string is an
     * *ideal*, not `exact`: a remembered device that has been unplugged falls
     * back to the default instead of failing the call with an
     * `OverconstrainedError` -- the same fallback tacky makes for a stale
     * `audio_input_device`. A camera turned on `again` in a call is the one
     * it was and no other, unless another was picked since.
     */
    #constraints(video: boolean, only?: 'capture' | 'camera', again = false): MediaStreamConstraints {
        const { capture, camera } = this.#inputs();
        const used = this.#used;
        if (again && used?.id && used.picked === camera) return { audio: false, video: { deviceId: { exact: used.id }, ...(used.facing ? { facingMode: used.facing } : {}) } };
        const audio: MediaTrackConstraints | boolean = capture ? { deviceId: capture } : true;
        const cam: MediaTrackConstraints = camera ? { facingMode: 'user', deviceId: camera } : { facingMode: 'user' };
        if (only === 'capture') return { audio, video: false };
        if (only === 'camera') return { audio: false, video: cam };
        return { audio, video: video ? cam : false };
    }

    /**
     * The peer connection's `getStats()` for a call, where the page holds
     * it (the remote engine); null with the native engine, for a call with
     * no pc (yet, or any more), and where the browser refuses.
     */
    async stats(key: string): Promise<RTCStatsReport | null> {
        const peer = this.#peers.get(key);
        if (!peer || peer.closed || peer.channel || typeof peer.pc.getStats !== 'function') return null;
        try {
            return await peer.pc.getStats();
        } catch {
            return null;
        }
    }

    /**
     * Streams no peer connection made, onto a call's card: a canvas
     * standing in for both cameras on the WebKit smoke's video call screen
     * (`tools/smoke-webkit.py`), which runs on the mock backend with no
     * WebRTC to connect a call with. Neither engine calls it.
     */
    showStreams(key: string, remote: MediaStream | null, local: MediaStream | null, screens: { peer?: MediaStream; own?: MediaStream } = {}): void {
        this.#update(key, (c) => ({
            ...c,
            video: !!remote || !!local,
            remoteStream: remote,
            localStream: local,
            ...(screens.peer ? { peerScreenStream: screens.peer } : {}),
            ...(screens.own ? { screenStream: screens.own } : {}),
        }));
    }

    /** Take an ended or failed card down. */
    dismiss(key: string): void {
        const c = this.#calls[key];
        if (!c || !callOver(c)) return;
        this.#close(key);
        const { [key]: _gone, ...rest } = this.#calls;
        this.#calls = rest;
        this.#keys.delete(callKey(c.acc, c.sid));
        this.#bury(c.acc, c.sid);
        this.onChange(this.#calls);
    }

    #bury(acc: string, sid: string): void {
        const pair = callKey(acc, sid);
        this.#buried.delete(pair);
        this.#buried.add(pair);
        if (this.#buried.size > BURIED_KEPT) this.#buried.delete(this.#buried.values().next().value as string);
    }

    /**
     * Cards for the calls a backend still has after this page reloaded. The
     * media half cannot be recovered -- the old page's peer connection died
     * with it -- so a live one is shown as it is and will end when the
     * backend notices; but a call that is only ringing can still be taken.
     */
    seed(acc: string, rows: CallRow[]): void {
        for (const row of rows) {
            // A group call's leg (CallRow.group) is the room's call, not a
            // one-to-one one: no card, no strip (libtacky: "Leave legs out
            // of one-to-one call screens"). It never rings, so `list` is the
            // one way it could come in.
            if (!row.sid || isLeg(row)) continue;
            // One we ended and took down that the backend still lists (our
            // hang-up did not reach it): told again, and no card again.
            if (this.#buried.has(callKey(acc, row.sid))) {
                this.api.callsHangup(acc, row.sid);
                continue;
            }
            const key = this.#keyOf(acc, row.sid);
            if (this.#calls[key]) {
                if (callOver(this.#calls[key])) this.api.callsHangup(acc, row.sid);
                continue;
            }
            const incoming = row.direction === 'incoming';
            this.#set({
                ...blank(key, row.sid, acc),
                peer: row.peer ?? '',
                startedAt: sinceMs(row.since),
                remoteVideoName: wireStr(row.video_track),
                selfVideoName: wireStr(row.video_preview),
                ...this.#early.get(key),
                direction: incoming ? 'incoming' : 'outgoing',
                state: seededState(row.state ?? '', incoming, row.peer_ringing),
                video: Boolean(row.video_local || row.video_remote),
                peerMuted: Boolean(row.peer_audio_muted),
                peerCameraOff: Boolean(row.peer_video_muted),
                peerHeld: Boolean(row.peer_held),
                peerScreen: row.category === 'screen',
                ...seededScreens(row, () => this.#begun.add(key)),
                encryption: row.encryption === 'omemo' ? 'omemo' : 'none',
                trust: row.encryption === 'omemo' ? wireStr(row.omemo_trust) : '',
                sas: sasOf(row.sas_emoji, row.sas_names),
                sasGateway: sasFromGateway(row.sas, row.sas_emoji, row.sas_names),
                sasWeak: sasWeak(row.sas, row.sas_committed),
            });
            this.#early.delete(key);
        }
    }

    /**
     * What came for a call with no card yet, by its key: a page just started
     * hears a call answered on the phone's notification before `calls list`
     * brings its card (`seed`).
     */
    #early = new Map<string, Partial<Call>>();

    /** `part` onto `key`'s card, or kept for the card to come. */
    #learn(key: string, part: Partial<Call>): void {
        if (this.#calls[key]) this.#update(key, (c) => ({ ...c, ...part }));
        else this.#early.set(key, { ...this.#early.get(key), ...part });
    }

    /** Close every peer connection; the cards stay until dismissed. */
    release(): void {
        for (const key of [...this.#peers.keys()]) this.#close(key);
        if (this.#levelTimer) clearInterval(this.#levelTimer);
        this.#levelTimer = null;
    }

    // -- what the backend says -----------------------------------------

    /** One `calls <Name>` event. Unknown names are ignored. */
    handle(name: string, args: Args): void {
        const sid = wireStr(args.sid);
        const acc = wireStr(args.acc);
        if (!sid) return;
        // A call that is over stays over (issue #255): the backend may have
        // sent an event before our hang-up reached it, and `<Ringing>`,
        // `<Active>` or `<MediaOpen>` would bring the card back -- the last
        // with a peer connection and the microphone. Its card, while it is
        // up, takes only the word on how it ended; once taken down, nothing.
        if (this.#buried.has(callKey(acc, sid))) return;
        const key = this.#keyOf(acc, sid);
        const was = this.#calls[key];
        if (was && callOver(was) && !OVER_TAKES.has(name)) return;
        switch (name) {
            case 'Outgoing':
                this.#set({
                    ...blank(key, sid, acc),
                    peer: wireStr(args.to),
                    direction: 'outgoing',
                    state: 'calling',
                    video: wireBool(args.video),
                });
                return;
            case 'Incoming':
                this.#set({
                    ...blank(key, sid, acc),
                    peer: wireStr(args.from),
                    direction: 'incoming',
                    state: 'ringing',
                    video: wireBool(args.video),
                });
                return;
            case 'Ringing':
                this.#update(key, (c) => ({ ...c, state: 'ringing' }));
                return;
            case 'Active': {
                const first = this.#calls[key]?.state !== 'active';
                const since = sinceMs(args.since);
                if (!this.#calls[key] && since) this.#learn(key, { startedAt: since });
                this.#update(key, (c) => ({ ...c, state: 'active', reconnecting: false, startedAt: c.startedAt || since || Date.now() }));
                // Muted before the session existed: the peer hears of it now.
                if (first && this.#calls[key]?.muted) this.tellMuted(key, 'audio', true);
                return;
            }
            case 'Ended':
                this.#nativePending.delete(key);
                this.#early.delete(key);
                this.#close(key);
                // Dropped for the other of two calls that crossed (issue #279): that one's card stays,
                // and this one has no end to tell of.
                if (wireStr(args.reason) === 'tie-break') {
                    this.#update(key, (c) => ({ ...c, ...over(c), state: 'ended' }));
                    this.dismiss(key);
                    return;
                }
                this.#update(key, (c) => (c.state === 'failed' ? c : { ...c, ...over(c), state: 'ended', outcome: wireStr(args.outcome) }));
                return;
            case 'Failed':
                this.#nativePending.delete(key);
                this.#early.delete(key);
                this.#close(key);
                // A card ended already (hung up here) keeps its word: the fault came before the hang-up.
                this.#update(key, (c) => (callOver(c) ? c : { ...c, ...over(c), state: 'failed', endedReason: wireStr(args.reason) }));
                return;
            case 'Warning':
                // The path dropping is a state the screen shows ("Reconnecting…"),
                // not a warning line under it.
                if (wireStr(args.reason) === INTERRUPTED) {
                    this.#update(key, (c) => (c.state === 'active' ? { ...c, reconnecting: true } : c));
                    return;
                }
                // The peer looks for a new path and the backend cannot follow: the veil says it all.
                if (wireStr(args.reason).startsWith(CANNOT_FOLLOW)) return;
                // The native screen share ended by itself (<ScreenShare>
                // enabled 0 follows): the person's own Stop or a cancelled
                // picker needs no words, a share that could not start does.
                if (wireStr(args.reason).startsWith(SCREEN_ENDED)) {
                    const why = wireStr(args.reason).slice(SCREEN_ENDED.length).trim();
                    if (!QUIET_SCREEN_ENDS.includes(why)) this.#update(key, (c) => ({ ...c, warning: t('The screen could not be shared.') }));
                    return;
                }
                // A peer that sealed its calls with us before sends this one in
                // the clear (libtacky 1.3.5): a server on the way may have
                // stripped the seal, so the emoji are what is left to check. The
                // call screen says so once they are there: they may come later,
                // or never (libtacky 1.5: not before the peer's domain has said
                // it is no gateway).
                if (wireStr(args.reason).startsWith(SCREEN_REFUSED)) {
                    this.#unpick(key);
                    this.#update(key, (c) => ({ ...c, warning: t('The screen could not be shared.') }));
                    return;
                }
                if (wireStr(args.reason).startsWith(UNSEALED)) {
                    this.#update(key, (c) => ({ ...c, warning: unsealedWords() }));
                    return;
                }
                this.#update(key, (c) => ({ ...c, warning: wireStr(args.reason) }));
                void this.#cameraLost(key, wireStr(args.reason));
                return;
            case 'PeerState':
                this.#update(key, (c) => ({
                    ...c,
                    peerMuted: wireBool(args.audio_muted),
                    peerCameraOff: wireBool(args.video_muted),
                    peerHeld: wireBool(args.held),
                }));
                return;
            case 'Encryption':
                this.#update(key, (c) =>
                    wireStr(args.encryption) === 'omemo'
                        ? { ...c, encryption: 'omemo', trust: wireStr(args.trust) }
                        : { ...c, encryption: 'none', trust: '' },
                );
                return;
            case 'Security':
                // Both fingerprints known: the emoji, with the verdict as it
                // stands (`none` for a fingerprint that came in the clear).
                this.#update(key, (c) => {
                    const dtlsLocal = wireStr(args.dtls_local) || c.dtlsLocal;
                    const dtlsRemote = wireStr(args.dtls_remote) || c.dtlsRemote;
                    return {
                        ...c,
                        encryption: wireStr(args.encryption) === 'omemo' ? 'omemo' : 'none',
                        trust: wireStr(args.encryption) === 'omemo' ? wireStr(args.trust) : '',
                        sas: sasOf(args.sas_emoji as unknown, args.sas_names as unknown),
                        sasGateway: sasFromGateway(args.sas as unknown, args.sas_emoji as unknown, args.sas_names as unknown),
                        sasWeak: sasWeak(args.sas as unknown, args.sas_committed as unknown),
                        dtlsLocal,
                        dtlsRemote,
                    };
                });
                return;
            case 'VideoTrack':
                // The native engine's peer video, on a frame stream.
                if (!wireStr(args.name)) return;
                // The peer's video come into a voice call: ours is off until pressed.
                this.#learn(key, { video: true, ...(this.#calls[key]?.video === false ? { cameraOff: true } : {}), remoteVideoName: wireStr(args.name) });
                return;
            case 'VideoPreview':
                if (!wireStr(args.name)) return;
                // Our screen beside the camera has a self-view of its own, and may have been shared from another window.
                if (args.source === 'screen') this.#begun.add(key);
                if (args.source === 'screen') this.#learn(key, { screen: true, beside: true, selfScreenName: wireStr(args.name) });
                else this.#learn(key, { video: true, selfVideoName: wireStr(args.name) });
                return;
            case 'VideoPreviewEnded':
                // The native engine let our camera go while the call goes on (off, or on hold): the next <VideoPreview> brings it back.
                this.#update(key, (c) => (c.selfVideoName ? { ...c, selfVideoName: '' } : c));
                return;
            case 'VideoEnded':
                this.#early.delete(key);
                this.#update(key, (c) => (c.remoteVideoName || c.selfVideoName ? { ...c, remoteVideoName: '', selfVideoName: '' } : c));
                return;
            case 'ScreenWithCamera':
                if (!wireBool(args.enabled)) this.#unpick(key);
                this.#learn(key, { both: wireBool(args.enabled) });
                return;
            case 'ScreenShare': {
                // With a mid: the peer's screen on a line of its own, beside its camera (a group call's leg's too).
                if (wireStr(args.mid)) {
                    this.#peerScreen(key, wireStr(args.mid), wireBool(args.enabled), wireStr(args.name));
                    return;
                }
                // Ours is said by our own button, but for the share the
                // system stopped; the peer's lays its picture out as a screen.
                const c = this.#calls[key];
                if (!c) return;
                if (wireStr(args.jid).toLowerCase() !== c.peer.toLowerCase()) {
                    const on = wireBool(args.enabled);
                    if (on) this.#begun.add(key);
                    // An end with no begin since the last pick is the share before it, stopped here: heard late, it ends nothing.
                    else if (!this.#begun.delete(key) && c.beside) return;
                    if (!on) this.#unpick(key);
                    this.#ownScreenShare(key, on);
                    return;
                }
                this.#update(key, (x) => ({ ...x, peerScreen: wireBool(args.enabled) }));
                return;
            }
            case 'Renegotiated':
                if (this.#isNative(key)) this.#nativeRenegotiated(key, args);
                else this.#renegotiated(key, args);
                return;
            case 'MediaOpen':
                // A pc opened for a file (JINGLE-FT.md §2.3): no card, no
                // devices, one data channel.
                if (wireBool(args.data)) {
                    this.#openData(key, sid, acc, wireStr(args.role) === 'offer', servers(args.ice_servers), wireBool(args.relay_only));
                    return;
                }
                this.#update(key, (c) => ({ ...c, state: 'connecting', video: c.video || wireBool(args.video) }));
                this.#open(key, sid, acc, wireStr(args.role) === 'offer', wireBool(args.video), servers(args.ice_servers), sfuLeg(args.sfu), wireBool(args.relay_only), wireBool(args.e2ee));
                return;
            case 'MediaRemote':
                this.#remote(key, sid, acc, wireStr(args.type) as RTCSdpType, wireStr(args.sdp));
                return;
            case 'MediaCandidate':
                this.#candidate(key, wireStr(args.candidate), wireStr(args.mid));
                return;
            case 'MediaClose':
                this.#close(key);
                return;
            case 'MediaAddVideo':
                this.#addVideo(key, acc, sid);
                return;
            case 'MediaRestartIce':
                this.#restartIce(key, acc, sid);
                return;
            case 'MediaAddScreen':
                this.#addScreen(key, acc, sid, wireBool(args.audio));
                return;
            case 'MediaRemoveScreen':
                this.#removeScreen(key, acc, sid);
                return;
            case 'MediaData':
                this.#sendData(key, wireStr(args.b64));
                return;
            case 'MediaFrameTransform':
                this.#frameTransform(key, args);
                return;
            case 'MediaDataClose':
                this.#peers.get(key)?.channel?.close();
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
    #openData(key: string, sid: string, acc: string, offer: boolean, iceServers: RTCIceServer[], relay = false): void {
        this.#close(key);
        const pc = this.#peerConnection(acc, sid, iceServers, relay, 'transferring');
        if (!pc) return;
        const peer: Peer = { pc, remote: null, local: null, channel: null, lowQueued: false, queue: Promise.resolve(), closed: false, screen: null, pending: null, negotiated: false };
        this.#peers.set(key, peer);
        this.#dataAcc.set(key, { acc, sid });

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
                this.#close(key);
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
        this.#enqueue(key, async () => {
            if (peer.closed) return;
            const description = await pc.createOffer();
            await pc.setLocalDescription(description);
            this.api.callsLocalDescription(acc, sid, pc.localDescription?.sdp ?? description.sdp ?? '', 'offer');
        });
    }

    /** One chunk from the backend onto the channel. */
    #sendData(key: string, b64: string): void {
        const peer = this.#peers.get(key);
        const ch = peer?.channel;
        if (!peer || peer.closed || !ch) return;
        if (ch.readyState !== 'open') {
            console.warn('anotherim: data channel not open', key, ch.readyState);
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
                if (ch.bufferedAmount <= DATA_LOW_MARK) this.#dataLow(key);
            });
        }
    }

    /** `data_low` for the account the pc was opened under. */
    #dataLow(key: string): void {
        const to = this.#dataAcc.get(key);
        if (to !== undefined) this.api.callsDataLow(to.acc, to.sid);
    }

    // -- the peer connection -------------------------------------------

    /**
     * The pc a call or a file opens, or null with the backend told. The
     * constructor itself can refuse. Firefox throws NS_ERROR_UNEXPECTED
     * when WebRTC is switched off (media.peerconnection.enabled, or an
     * extension that does the same), and either browser can object to an
     * ICE server entry. The second is worth one more try without the
     * servers -- a call on host candidates alone still connects on a LAN
     * -- and the first has to reach the backend as mediaFailed, so the
     * Jingle session is terminated and the peer is told, rather than
     * leaving a card at "connecting" and an exception in the console.
     * Relay-only (libtacky's `ice_relay_only`, <MediaOpen> relay_only:
     * "Hide my IP address from contacts") takes iceTransportPolicy
     * 'relay' and never the retry, which would gather every address.
     * `extra` joins the configuration both times (a MatrixRTC call's
     * encodedInsertableStreams).
     */
    #peerConnection(acc: string, sid: string, iceServers: RTCIceServer[], relay: boolean, what: string, extra: RTCConfiguration = {}): RTCPeerConnection | null {
        const config: RTCConfiguration = relay ? { iceServers, iceTransportPolicy: 'relay', ...extra } : { iceServers, ...extra };
        try {
            return this.#deps.peerConnection(config);
        } catch (first) {
            if (relay || iceServers.length === 0) {
                this.api.callsMediaFailed(acc, sid, `peer connection unavailable: ${message(first)}`);
                return null;
            }
            try {
                const pc = this.#deps.peerConnection({ iceServers: [], ...extra });
                console.warn(`anotherim: ICE servers refused, ${what} without them`, message(first), iceServersShape(iceServers));
                return pc;
            } catch (second) {
                this.api.callsMediaFailed(acc, sid, `peer connection unavailable: ${message(second)}`);
                return null;
            }
        }
    }

    #open(key: string, sid: string, acc: string, offer: boolean, video: boolean, iceServers: RTCIceServer[], sfu: SfuLeg = '', relay = false, sealed = false): void {
        // The backend never opens twice, but a page that missed a close
        // would otherwise leak a live microphone.
        this.#close(key);
        // An SFU leg may carry an encrypted call: on Chromium its pc is
        // made for the encoded streams (frame-e2ee.ts), so nothing is sent
        // or played that the transform did not see.
        const streams = sfu ? this.#deps.frameStreams() : null;
        const extra = streams ? ({ encodedInsertableStreams: true } as RTCConfiguration) : {};
        const pc = this.#peerConnection(acc, sid, iceServers, relay, 'calling', extra);
        if (!pc) return;
        const remote = new MediaStream();
        const peer: Peer = {
            pc,
            remote,
            local: null,
            channel: null,
            lowQueued: false,
            queue: Promise.resolve(),
            closed: false,
            screen: null,
            pending: null,
            negotiated: false,
            acc,
            sid,
            sfu,
            e2ee: sfu ? 'unknown' : 'clear',
            sealed: !!sfu && sealed,
            streams,
        };
        this.#peers.set(key, peer);

        pc.onicecandidate = (e) => {
            // The null candidate is end-of-candidates, which the backend
            // deliberately never sends (calls.tcl, "notes about order").
            if (!e.candidate?.candidate) return;
            this.api.callsLocalCandidate(acc, sid, e.candidate.candidate, e.candidate.sdpMid ?? '');
        };
        pc.onconnectionstatechange = () => {
            if (peer.closed) return;
            // The restart libtacky would try cannot bring this pc back: the call ends here, as without one.
            if (pc.connectionState === 'failed' && peer.up && !peer.sfu && failedForGood(globalThis.navigator?.userAgent ?? '')) {
                this.api.callsMediaFailed(acc, sid, PATH_FAILED);
                return;
            }
            this.api.callsMediaState(acc, sid, pc.connectionState);
            // Seen here first; the backend's warning follows after its grace.
            if (pathDown(peer) || (peer.up && pc.connectionState === 'connecting')) peer.broken = true;
            if (peer.broken && pc.connectionState !== 'connected') this.#update(key, (c) => (c.state === 'active' && !c.reconnecting ? { ...c, reconnecting: true } : c));
            if (peer.up && !peer.sfu && pc.connectionState !== 'connected') void this.#listen(key, peer, acc, sid);
            if (pc.connectionState !== 'connected') return;
            peer.up = true;
            peer.broken = false;
            if (peer.renewed) void this.#pathGone(key, peer, acc, sid);
            this.#update(key, (c) => (c.reconnecting ? { ...c, reconnecting: false } : c));
            // What was pressed while the path was gone and needs a line of its own.
            if (this.#calls[key]?.state === 'active' && this.#wantsCamera(key) && !this.#cameraTrack(peer)) this.#cameraWished(key);
            if (peer.due) this.#offerDue(key, peer);
        };
        pc.ontrack = (e) => {
            // An encrypted call's track is off until its frames decrypt:
            // from its first ontrack only. The same track again (a
            // renegotiation, a reused line) is on the same receiver, whose
            // frames already go through the transform, and the worker says
            // a track's first decrypted frame once.
            const seen = (peer.seen ??= new WeakSet());
            if (peer.e2ee !== 'clear' && !seen.has(e.track)) {
                e.track.enabled = false;
                (peer.guarded ??= new Map()).set(this.#trackName(peer, e.track), e.track);
            }
            seen.add(e.track);
            const mid = (e as { transceiver?: RTCRtpTransceiver }).transceiver?.mid ?? '';
            if (e.track.kind === 'video' && mid && !sfu) {
                (peer.videos ??= new Map()).set(mid, e.track);
                // A screen beside the camera: never the camera's picture, and shown once <ScreenShare> names it.
                if (peer.marked?.has(mid) || peer.peerScreen === mid) {
                    this.#showPeerScreen(key, peer);
                    return;
                }
            }
            remote.addTrack(e.track);
            // An encrypted call's: decrypted as it comes.
            this.#applyFrames(peer);
            // An SFU subscriber's tracks are everyone's: each one said, so
            // libtacky names its participant's stream by this id.
            if (sfu === 'subscriber') this.api.callsMediaTrack(acc, sid, this.#trackName(peer, e.track), e.track.kind, (e as { transceiver?: RTCRtpTransceiver }).transceiver?.mid ?? '');
            // A group call's leg (no card: handle() makes cards from
            // <Outgoing>/<Incoming> only, which a leg never has) is heard
            // all the same.
            if (!this.#calls[key]) {
                peer.leg = true;
                this.#deps.legAudio(key, remote);
                this.#legsChanged();
                this.#levelsOn();
                return;
            }
            // A new object, or lit sees the same stream and draws nothing new.
            this.#update(key, (c) => ({ ...c, remoteStream: remote }));
        };

        this.#enqueue(key, async () => {
            // An SFU call's subscriber sends nothing: no microphone, no
            // camera, every line the server offers answered recvonly.
            if (sfu === 'subscriber') {
                if (!this.#calls[key]) this.#legsChanged();
                if (!offer) return;
                const description = await pc.createOffer();
                await pc.setLocalDescription(description);
                this.api.callsLocalDescription(acc, sid, pc.localDescription?.sdp ?? description.sdp ?? '', 'offer');
                return;
            }
            // Off already (pressed while it rang, or a group call's new leg): the line alone, no device.
            peer.noCamera = video && !sfu && !this.#wantsCamera(key);
            // An SFU call we come back to so: its first offer has to name a track, so a blank one stands in for the camera.
            const blank = video && sfu === 'publisher' && !this.#wantsCamera(key) ? blankVideo() : null;
            let local: MediaStream;
            try {
                local = await bounded(this.#deps.userMedia(this.#constraints(video && !peer.noCamera && !blank)), stopStream);
            } catch (err) {
                // The reason becomes the card's "Call failed" line, so it is
                // said the way a person reads it rather than as the DOMException.
                this.api.callsMediaFailed(acc, sid, mediaErrorText(err, video));
                return;
            }
            if (peer.closed) {
                // Hung up while the permission prompt was showing.
                for (const t of local.getTracks()) t.stop();
                blank?.stop();
                return;
            }
            peer.local = local;
            // A group call's leg (no card) starts as the grid's microphone stands.
            if (!this.#calls[key]) for (const t of local.getAudioTracks()) t.enabled = !this.#legsMuted;
            // An SFU call's publisher only sends: each track on a sendonly line.
            if (sfu === 'publisher') for (const t of local.getTracks()) pc.addTransceiver(t, { direction: 'sendonly', streams: [local] });
            else for (const t of local.getTracks()) pc.addTrack(t, local);
            const stand = blank && (pc.addTransceiver(blank, { direction: 'sendonly', streams: [local] }) as RTCRtpTransceiver | undefined);
            // Of an offer's, a line of ours; an answer's comes with the offer (`#remote`).
            if (peer.noCamera && offer) pc.addTransceiver('video', { direction: 'sendrecv', streams: [local] });
            const camera = local.getVideoTracks()[0];
            if (camera) this.#noteCamera(camera);
            // No camera on an audio call: the button reads off, and turning it on adds video.
            this.#update(key, (c) => ({ ...c, localStream: camera ? local : null, cameraOff: c.cameraOff || !video }));
            this.#applyTracks(key);
            // Turned off while it opened, or on again after it was not asked for.
            if (video) this.#cameraWished(key);
            this.#applyFrames(peer);
            if (!this.#calls[key]) this.#legsChanged();
            if (!offer) return;
            const description = await pc.createOffer();
            await pc.setLocalDescription(description);
            this.api.callsLocalDescription(acc, sid, pc.localDescription?.sdp ?? description.sdp ?? '', 'offer');
            // The line keeps its name; the camera goes on it when it is turned on, which waits its turn behind this.
            if (blank) {
                blank.stop();
                await stand?.sender?.replaceTrack(null);
            }
        });
    }

    #remote(key: string, sid: string, acc: string, type: RTCSdpType, sdp: string): void {
        // An SFU leg's first description with no frame transform said
        // before it: a call that is not encrypted, unless the pc was opened
        // as an encrypted call's, which then fails (nothing flows: the
        // description is not applied).
        const was = this.#peers.get(key);
        if (was && !was.closed && was.e2ee === 'unknown') {
            if (was.sealed) {
                this.#frameFail(was, 'the call\'s encryption did not start');
                return;
            }
            this.#clearCall(was);
        }
        this.#enqueue(key, async () => {
            const peer = this.#peers.get(key);
            if (!peer || peer.closed) return;
            const { pc } = peer;
            if (type === 'offer' && peer.negotiated && !peer.sfu && this.#deps.twoVideos) {
                for (const mid of markedScreens(sdp)) if (mid !== peer.peerScreen) (peer.marked ??= new Set()).add(mid);
            }
            try {
                const had = ufrag(pc.currentRemoteDescription?.sdp ?? '');
                const restart = type === 'offer' && peer.negotiated && !peer.sfu && !!had && ufrag(sdp) !== had;
                if (type === 'offer' && this.#calls[key]?.both && pc.signalingState === 'have-local-offer' && !peer.restarting) await this.#giveWay(peer);
                const both = !!this.#calls[key]?.both;
                await pc.setRemoteDescription({ type, sdp: type !== 'offer' ? withinOffer(sdp, pc.localDescription?.sdp ?? '') : both ? knownExtensions(withOurLines(sdp, pc.currentLocalDescription?.sdp ?? ''), pc.currentLocalDescription?.sdp ?? '', peer.givenUp) : sdp });
                const renewed = peer.restarting;
                peer.restarting = false;
                if (type !== 'offer') {
                    peer.negotiated = true;
                    if (renewed) {
                        peer.renewed = true;
                        void this.#pathGone(key, peer, acc, sid);
                    }
                    return;
                }
                // The peer adding video to a call that is up (its content-add):
                // taken, as Conversations takes it, its picture shown, our
                // camera still off until the button (a track then, no second round).
                // Not on an SFU call's leg: the server's offers there are
                // everyone else's tracks, taken recvonly as they come.
                if ((peer.negotiated || peer.noCamera) && !peer.sfu) for (const tr of newVideoTransceivers(pc, peer.marked)) tr.direction = 'sendrecv';
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                peer.negotiated = true;
                this.api.callsLocalDescription(acc, sid, pc.localDescription?.sdp ?? answer.sdp ?? '', 'answer');
                if (!restart) return;
                peer.renewed = true;
                void this.#pathGone(key, peer, acc, sid);
            } catch (err) {
                // A renegotiation the browser cannot take ends nothing: the
                // call goes on as it stood (CONTRACT-video.md), only the
                // first description failing ends it.
                if (peer.negotiated) {
                    console.warn('anotherim: renegotiation refused by the browser', type, message(err));
                    return;
                }
                this.api.callsMediaFailed(acc, sid, `remote ${type} rejected: ${message(err)}`);
            }
        });
    }

    /**
     * ICE was restarted: does anything come over the new path? Firefox calls
     * the old one `connected` for another ten seconds, or for good, though
     * nothing does. While neither sound nor picture nor a report of the
     * peer's comes (a muted one sends those too), the screen says
     * "Reconnecting…", and a call silent for GONE_LOOKS is over.
     */
    async #pathGone(key: string, peer: Peer, acc: string, sid: string): Promise<void> {
        const mine = () => !peer.closed && peer.pc.connectionState === 'connected' && !!this.#calls[key] && !this.#calls[key]!.peerHeld;
        const say = (reconnecting: boolean) => this.#update(key, (c) => (c.state === 'active' && c.reconnecting !== reconnecting ? { ...c, reconnecting } : c));
        if (peer.looking) return;
        peer.looking = true;
        try {
            const had = await mediaIn(peer.pc);
            for (let i = 0; i < GONE_LOOKS && had; i++) {
                await new Promise((r) => setTimeout(r, GONE_LOOK_MS));
                if (!mine()) return;
                const now = await mediaIn(peer.pc);
                if (!mine()) return;
                say(now === had);
                if (now !== had) {
                    peer.renewed = false;
                    return;
                }
            }
            if (had && mine()) this.api.callsMediaFailed(acc, sid, 'the media did not come back after an ICE restart');
        } finally {
            peer.looking = false;
        }
    }

    /**
     * The pc of a call that was up says anything but `connected`: whether the
     * peer's media comes all the same, which a browser may not say for the
     * rest of the call. libtacky hears of it (`media_received`) and does not
     * end such a call; "Reconnecting…" goes while it is so.
     */
    async #listen(key: string, peer: Peer, acc: string, sid: string): Promise<void> {
        if (peer.listening) return;
        peer.listening = true;
        try {
            let had = await mediaIn(peer.pc);
            for (let silent = 0; ; ) {
                await new Promise((r) => setTimeout(r, LISTEN_MS));
                const now = await mediaIn(peer.pc);
                if (peer.closed || !this.#calls[key] || peer.pc.connectionState === 'connected') return;
                silent = now === had ? silent + 1 : 0;
                had = now;
                if (!silent) this.api.callsMediaReceived(acc, sid);
                // On hold only the reports come, every five seconds.
                const reconnecting = silent > (this.#calls[key]!.peerHeld ? 6 : 1);
                if (!silent || reconnecting) this.#update(key, (c) => (c.state === 'active' && c.reconnecting !== reconnecting ? { ...c, reconnecting } : c));
            }
        } finally {
            peer.listening = false;
        }
    }

    /**
     * `<ScreenShare>` with a mid: that line of the peer's is its screen, on
     * or over, beside its camera. It comes again once the native engine has
     * the frames' stream (`name`).
     */
    #peerScreen(key: string, mid: string, on: boolean, name: string): void {
        const peer = this.#peers.get(key);
        const was = peer?.peerScreen || this.#calls[key]?.peerScreenMid || '';
        if (!on && was && was !== mid) return;
        if (peer) {
            peer.peerScreen = on ? mid : '';
            peer.marked?.delete(mid);
            const track = peer.videos?.get(mid);
            // Not marked in the offer: it was taken for the camera.
            if (on && track) peer.remote?.removeTrack(track);
            if (!on) peer.videos?.delete(mid);
        }
        if (this.#calls[key] || !peer) this.#learn(key, on ? { peerScreenMid: mid, peerScreenName: name } : { peerScreenMid: '', peerScreenName: '', peerScreenStream: null });
        if (peer) this.#showPeerScreen(key, peer);
    }

    /** The peer's screen, a stream of its own, onto its card (or a group call's grid). */
    #showPeerScreen(key: string, peer: Peer): void {
        const track = peer.peerScreen ? peer.videos?.get(peer.peerScreen) : undefined;
        if (!this.#calls[key]) this.#legsChanged();
        else if (track) this.#update(key, (c) => ({ ...c, remoteStream: peer.remote, peerScreenStream: this.#streamOf(track) }));
    }

    /** The exchange is over and nothing named a line marked as a screen: a picture like any other. */
    #unmark(peer: Peer): void {
        for (const mid of peer.marked ?? []) {
            const track = peer.videos?.get(mid);
            if (track && mid !== peer.peerScreen) peer.remote?.addTrack(track);
        }
        peer.marked?.clear();
    }

    #candidate(key: string, candidate: string, mid: string): void {
        this.#enqueue(key, async () => {
            const peer = this.#peers.get(key);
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

    #close(key: string): void {
        const peer = this.#peers.get(key);
        if (!peer) return;
        peer.closed = true;
        this.#peers.delete(key);
        this.#levelSaid.delete(key);
        const data = this.#dataAcc.get(key);
        this.#dataAcc.delete(key);
        // A file's pc has no card to be dismissed with: its key goes with it.
        if (data && !this.#calls[key]) this.#keys.delete(callKey(data.acc, data.sid));
        for (const t of peer.local?.getTracks() ?? []) t.stop();
        if (peer.screen) {
            peer.screen.onended = null;
            peer.screen.stop();
            peer.screen = null;
        }
        peer.screenAudio?.stop();
        peer.screenAudio = null;
        peer.pending = null;
        peer.waiting = null;
        this.dropScreen(key);
        peer.pc.onicecandidate = null;
        peer.pc.onconnectionstatechange = null;
        peer.pc.ontrack = null;
        peer.pc.ondatachannel = null;
        if (peer.leg) this.#deps.legAudio(key, null);
        if (!this.#calls[key] && !peer.channel) this.#legsChanged();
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
        this.#update(key, (c) => ({ ...c, remoteStream: null, localStream: null, ...NOT_BESIDE, peerScreenStream: null }));
    }

    // -- a group call's legs, for its grid (state/group-call-grid.ts) ----

    /** The grid's microphone: every leg's audio track off while true. */
    #legsMuted = false;
    #legListeners = new Set<() => void>();
    /** One stream per received track, so a tile's `srcObject` stays the same object. */
    #trackStreams = new WeakMap<MediaStreamTrack, MediaStream>();

    #legsChanged(): void {
        for (const fn of [...this.#legListeners]) fn();
    }

    /**
     * Our camera onto an SFU call's publisher that was opened without it
     * (`<MediaAddVideo>`, libtacky 1.3: the camera turned on in a MatrixRTC
     * call joined for audio): a sendonly line, and the new offer reported.
     */
    #addVideo(key: string, acc: string, sid: string): void {
        this.#enqueue(key, async () => {
            const peer = this.#peers.get(key);
            if (!peer || peer.closed) return;
            let fresh: MediaStream;
            try {
                fresh = await bounded(this.#deps.userMedia(this.#constraints(true, 'camera')), stopStream);
            } catch (err) {
                console.warn('anotherim: the camera did not open for the call', message(err));
                // libtacky has the camera on already: the group call's grid turns it back off and says why.
                for (const fn of [...this.#cameraFailListeners]) fn(acc, message(err));
                return;
            }
            const track = this.#cameraOf(fresh);
            if (peer.closed || !track) {
                track?.stop();
                return;
            }
            if (!peer.local) peer.local = new MediaStream();
            peer.local.addTrack(track);
            const tr = peer.pc.addTransceiver(track, { direction: 'sendonly', streams: [peer.local] }) as RTCRtpTransceiver | undefined;
            if (!this.#frameNew(peer, tr?.sender)) {
                // Not encrypted, not sent: the camera alone, the call goes on (libtacky turns it off on media_failed).
                this.#dropSender(peer, tr?.sender, track);
                peer.local.removeTrack(track);
                this.api.callsMediaFailed(acc, sid, "the camera's encryption failed");
                for (const fn of [...this.#cameraFailListeners]) fn(acc, t('encryption failed'));
                return;
            }
            this.#applyTracks(key);
            this.#legsChanged();
            await this.#offerPublisher(peer, acc, sid);
            // Turned off while it opened.
            this.#cameraWished(key);
        });
    }

    /**
     * A sender added to an encrypted call under way (the camera, the
     * screen, its sound) through the frame transform before any offer
     * carries it: false when it would not take it, and the line must not go
     * out (libtacky 1.3.0-rc7: that track alone stays out, the call goes on).
     * A call in the clear, or one whose encryption is not known yet (held),
     * takes it as #applyFrames would.
     */
    #frameNew(peer: Peer, sender: RTCRtpSender | null | undefined): boolean {
        if (!sender?.track || peer.closed || (!peer.streams && !peer.frame)) return true;
        peer.framed ??= new WeakSet();
        if (peer.framed.has(sender)) return true;
        return this.#frameOne(peer, sender, { direction: 0, track: '', kind: sender.track.kind === 'audio' ? 1 : 2 });
    }

    /** A line that could not be encrypted off the pc, its track stopped: nothing of it is ever sent. */
    #dropSender(peer: Peer, sender: RTCRtpSender | null | undefined, track: MediaStreamTrack | null): void {
        track?.stop();
        if (!sender) return;
        try {
            peer.pc.removeTrack(sender);
        } catch (err) {
            console.warn('anotherim: a line that could not be encrypted did not leave the call', message(err));
        }
    }

    #unencryptedListeners = new Set<(acc: string, track: 'screen_audio') => void>();

    /** A shared screen's sound left out because it could not be encrypted (the picture goes on): the account. */
    onTrackNotEncrypted(fn: (acc: string, track: 'screen_audio') => void): () => void {
        this.#unencryptedListeners.add(fn);
        return () => this.#unencryptedListeners.delete(fn);
    }

    /**
     * `<MediaFrameTransform> -sid -fn -ctx`: an encrypted SFU call's pc. Its
     * senders and receivers go through the backend's frame transform from
     * now on, and those added later as they come (#applyFrames). A page that
     * cannot attach it says so: the backend did not expect it (it offers the
     * mode only where the page has RTCRtpScriptTransform), and a sender left
     * as it is would carry the clear, so the call is failed. One that comes
     * after the pc was taken for a call in the clear (its first description
     * came first) fails it too. No fn or ctx changes nothing: what is
     * attached stays, the worker drops a frame of a released context.
     */
    #frameTransform(key: string, args: Args): void {
        const peer = this.#peers.get(key);
        if (!peer || peer.closed) return;
        const fn = Number(args.fn ?? 0);
        const ctx = Number(args.ctx ?? 0);
        if (!fn || !ctx) return;
        if (peer.e2ee === 'clear') {
            this.#frameFail(peer, 'the call\'s encryption came after its media');
            return;
        }
        peer.frame = { fn, ctx };
        peer.e2ee = 'framed';
        let ok = true;
        for (const h of peer.held?.splice(0) ?? []) ok = (peer.streams?.run(h.streams, { ...peer.frame, ...h.options }) ?? false) && ok;
        ok = this.#applyFrames(peer) && ok;
        if (!ok) this.#frameFail(peer, 'this browser cannot encrypt the call');
    }

    /** PEER's call is not encrypted: what was held flows, its tracks are heard. */
    #clearCall(peer: Peer): void {
        peer.e2ee = 'clear';
        for (const h of peer.held?.splice(0) ?? []) peer.streams?.clear(h.streams);
        for (const t of peer.guarded?.values() ?? []) t.enabled = true;
        peer.guarded?.clear();
    }

    /** The worker decrypted a frame of TRACK: it is heard (seen) from now on. */
    #decrypted(track: string): void {
        for (const peer of this.#peers.values()) {
            const t = peer.guarded?.get(track);
            if (!t) continue;
            peer.guarded!.delete(track);
            if (!peer.closed) t.enabled = true;
        }
    }

    #frameFail(peer: Peer, why: string): void {
        if (peer.frameFailed) return;
        peer.frameFailed = true;
        this.api.callsMediaFailed(peer.acc ?? '', peer.sid ?? '', why);
    }

    /**
     * Every sender with a track and every receiver (a subscriber's) of
     * PEER's pc through its frame transform, once each: on a pc made for
     * the encoded streams, at once (held while the call's encryption is not
     * known), else once `<MediaFrameTransform>` said it. A failure fails
     * the pc (said once); false then.
     */
    #applyFrames(peer: Peer): boolean {
        if (peer.closed || (!peer.streams && !peer.frame)) return true;
        const framed = (peer.framed ??= new WeakSet());
        let ok = true;
        const transceivers = typeof peer.pc.getTransceivers === 'function' ? peer.pc.getTransceivers() : [];
        for (const tr of transceivers) {
            const s = tr.sender;
            if (s?.track && !framed.has(s)) ok = this.#frameOne(peer, s, { direction: 0, track: '', kind: s.track.kind === 'audio' ? 1 : 2 }) && ok;
            const r = tr.receiver;
            if (r?.track && !framed.has(r) && peer.sfu === 'subscriber') {
                ok = this.#frameOne(peer, r, { direction: 1, track: this.#trackName(peer, r.track), kind: r.track.kind === 'audio' ? 1 : 2 }) && ok;
            }
        }
        if (!ok) this.#frameFail(peer, peer.e2ee === 'clear' ? 'this browser cannot carry the call' : 'this browser cannot encrypt the call');
        return ok;
    }

    /** One sender or receiver of PEER through the transform (#applyFrames); false when it could not be. */
    /**
     * A received track's name towards libtacky and the worker: its id, by
     * which its frames' key, its counters and its tile are found. The id is
     * the SFU's word (the offer's msid) and may stand on two receivers of
     * one pc; the later one's then gets a name of its own, or its key would
     * be set in the first one's place and the first never heard again.
     */
    #trackName(peer: Peer, track: MediaStreamTrack): string {
        const names = (peer.names ??= new Map());
        const known = names.get(track);
        if (known !== undefined) return known;
        const taken = new Set([...names].filter(([t]) => t.readyState !== 'ended').map(([, name]) => name));
        let name = track.id;
        for (let n = 2; taken.has(name); n++) name = `${track.id}/${n}`;
        names.set(track, name);
        return name;
    }

    #frameOne(peer: Peer, target: RTCRtpSender | RTCRtpReceiver, options: Omit<FrameTransformOptions, 'fn' | 'ctx'>): boolean {
        const framed = peer.framed!;
        if (peer.streams) {
            // createEncodedStreams once a target, whatever comes of it.
            framed.add(target);
            const streams = peer.streams.open(target);
            if (!streams) return false;
            if (peer.e2ee === 'clear') {
                peer.streams.clear(streams);
                return true;
            }
            if (peer.e2ee === 'framed' && peer.frame) return peer.streams.run(streams, { ...peer.frame, ...options });
            (peer.held ??= []).push({ streams, options });
            return true;
        }
        if (!peer.frame) return true;
        if (!this.#deps.frameTransform(target, { ...peer.frame, ...options })) return false;
        framed.add(target);
        return true;
    }

    /** Our new offer, reported with our screen's lines named `screen` and `screen_audio` (screenMsid): an SFU publisher's, or a call's that takes two videos. */
    async #offerPublisher(peer: Peer, acc: string, sid: string, iceRestart = false): Promise<void> {
        this.#applyFrames(peer);
        const offer = await peer.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        const kept = peer.sfu ? offer.sdp : sameNumbers(offer.sdp ?? '', peer.pc.currentLocalDescription?.sdp ?? '');
        try {
            await peer.pc.setLocalDescription(kept === offer.sdp ? offer : { type: 'offer', sdp: kept });
        } catch (err) {
            if (kept === offer.sdp) throw err;
            console.warn('anotherim: the offer was not taken with the numbers in force', message(err));
            await peer.pc.setLocalDescription(offer);
        }
        const sdp = peer.pc.localDescription?.sdp ?? offer.sdp ?? '';
        const midOf = (sender: RTCRtpSender | null | undefined) => (sender && peer.pc.getTransceivers?.().find((tr) => tr.sender === sender)?.mid) || undefined;
        this.api.callsLocalDescription(acc, sid, peer.screen ? screenMsid(sdp, peer.screen.id, peer.screenAudio?.id ?? '', { screen: midOf(peer.screenSender), sound: midOf(peer.screenAudioSender) }) : sdp, 'offer');
    }

    /**
     * `<MediaRestartIce>`: a new offer under new ICE credentials.
     *
     * An SFU call's connection came back to the session it had: the SFU
     * restarts what we receive by an offer of its own, what we send is ours
     * to restart. Without it nobody in the call gets our sound or picture.
     * An offer still unanswered is made again so, whatever it carried with it.
     *
     * A call we made (a group call's leg too), its path broken or restarted
     * by the peer: libtacky sends the new credentials on and brings the
     * peer's as the answer. The one called is asked for nothing: the restart
     * is an offer it answers (`#remote`). An offer of our camera or screen
     * that crossed gives way first, or its lines would go into this one,
     * whose answer cannot take them, and is made after it (`#giveWay`).
     */
    #restartIce(key: string, acc: string, sid: string): void {
        this.#enqueue(key, async () => {
            const peer = this.#peers.get(key);
            if (!peer || peer.closed || peer.channel || (peer.sfu && peer.sfu !== 'publisher')) return;
            // A restart's own still without an answer has nothing to give way: made anew.
            if (this.#calls[key]?.both && peer.pc.signalingState === 'have-local-offer' && !peer.restarting) await this.#giveWay(peer);
            peer.restarting = !peer.sfu;
            await this.#offerPublisher(peer, acc, sid, true);
        });
    }

    /** Screens picked inside the click that shares (`pickScreen`, `#shareBeside`), by account or call key, for the `<MediaAddScreen>` that follows. */
    #pickedScreens = new Map<string, MediaStream>();

    /**
     * Ask for the screen to share in an SFU call now, inside the click:
     * getDisplayMedia wants the gesture, and libtacky's `<MediaAddScreen>`
     * comes after a round trip. Rejects as getDisplayMedia does (the
     * picker closed is a NotAllowedError or an AbortError); the screen
     * waits for the account's `<MediaAddScreen>` (`dropScreen` lets it go).
     * Its sound is asked for too (a tab's or the system's, where the
     * browser offers it: Chromium's picker; others give none): resolves
     * true when the picked capture has an audio track.
     */
    pickScreen(acc: string): Promise<boolean> {
        return this.#displayWithSound().then((stream) => {
            this.dropScreen(acc);
            this.#pickedScreens.set(acc, stream);
            return stream.getAudioTracks().length > 0;
        });
    }

    /**
     * getDisplayMedia with the screen's sound asked for; a browser that
     * refuses the audio member itself (a TypeError, not the user's no) is
     * asked again for the picture alone.
     */
    #displayWithSound(): Promise<MediaStream> {
        const ask = (audio: boolean): Promise<MediaStream> => {
            try {
                return this.#deps.displayMedia(audio ? SCREEN_WITH_SOUND : { video: true, audio: false });
            } catch (err) {
                return Promise.reject(err);
            }
        };
        return ask(true).catch((err: unknown) => {
            const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
            if (name === 'TypeError') return ask(false);
            throw err;
        });
    }

    /** A picked screen no `<MediaAddScreen>` took (the share refused): stopped. */
    dropScreen(from: string): void {
        const s = this.#pickedScreens.get(from);
        this.#pickedScreens.delete(from);
        if (s) stopStream(s);
    }

    /**
     * Our screen onto an SFU call's publisher (`<MediaAddScreen>`, libtacky
     * 1.3: groupcall set_screen_share on the page's media): the screen the
     * click picked, else asked now; one more sendonly line, reported with
     * its msid track id `screen` (the cid libtacky told the call's server),
     * and the new offer. Ended from the browser's own bar, the share stops
     * (`onScreenEnded`, the grid's set_screen_share off).
     *
     * The same on a one-to-one call's own pc where camera and screen go
     * together (libtacky 1.5.0): a line of its own beside the camera's.
     */
    #addScreen(key: string, acc: string, sid: string, sound = false): void {
        const from = this.#calls[key] ? key : acc;
        const picked = this.#pickedScreens.get(from);
        this.#pickedScreens.delete(from);
        // Over: a call's screen ends at libtacky here, an SFU call's in the grid.
        const ended = (why: string) => {
            if (!this.#calls[key]) return this.#screenEnded(acc, why);
            this.api.callsSetScreenShare(acc, sid, false).catch(() => undefined);
            if (why) this.warn(key, t('The screen could not be shared.'));
        };
        this.#enqueue(key, async () => {
            const peer = this.#peers.get(key);
            if (!peer || peer.closed || (peer.sfu !== 'publisher' && !this.#calls[key]) || peer.screen) {
                if (picked) stopStream(picked);
                return;
            }
            let stream = picked;
            if (!stream && this.#calls[key]) {
                // Stopped since the click, or let go: nothing is captured but what the person picked.
                ended('');
                return;
            }
            if (!stream) {
                try {
                    stream = await bounded(sound ? this.#displayWithSound() : this.#deps.displayMedia({ video: true, audio: false }), stopStream);
                } catch (err) {
                    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
                    ended(name === 'NotAllowedError' || name === 'AbortError' ? '' : message(err));
                    return;
                }
            }
            const track = stream.getVideoTracks()[0];
            // Its sound only where libtacky announced it (-audio 1).
            const audio = sound ? (stream.getAudioTracks()[0] ?? null) : null;
            for (const t of stream.getTracks()) if (t !== track && t !== audio) t.stop();
            if (!track || peer.closed) {
                track?.stop();
                audio?.stop();
                return;
            }
            // A screen of text: sharp rather than smooth.
            if ('contentHint' in track) track.contentHint = 'detail';
            track.onended = () => {
                if (peer.screen !== track) return;
                if (this.#calls[key]) this.#endBeside(key, peer);
                ended('');
            };
            peer.screen = track;
            peer.ownLine = true;
            if (this.#calls[key]) {
                this.#update(key, (c) => ({ ...c, screen: true, beside: true, screenStream: this.#streamOf(track) }));
                await this.#offerOrWait(key, peer, acc, sid);
                return;
            }
            const tr = peer.pc.addTransceiver(track, { direction: 'sendonly', streams: [new MediaStream([track])] }) as RTCRtpTransceiver | undefined;
            peer.screenSender = tr?.sender ?? null;
            if (!this.#frameNew(peer, peer.screenSender)) {
                // Not encrypted, not sent (its sound with it): the share stops, the call goes on.
                track.onended = null;
                this.#dropSender(peer, peer.screenSender, track);
                audio?.stop();
                peer.screen = null;
                peer.ownLine = false;
                peer.screenSender = null;
                this.#screenEnded(acc, t('encryption failed'));
                return;
            }
            if (audio) {
                peer.screenAudio = audio;
                const ta = peer.pc.addTransceiver(audio, { direction: 'sendonly', streams: [new MediaStream([audio])] }) as RTCRtpTransceiver | undefined;
                peer.screenAudioSender = ta?.sender ?? null;
                if (!this.#frameNew(peer, peer.screenAudioSender)) {
                    // The picture is shared, its sound not.
                    this.#dropSender(peer, peer.screenAudioSender, audio);
                    peer.screenAudio = null;
                    peer.screenAudioSender = null;
                    for (const fn of [...this.#unencryptedListeners]) fn(acc, 'screen_audio');
                }
            }
            await this.#offerPublisher(peer, acc, sid);
        });
    }

    /** `<MediaRemoveScreen>`: the screen's line off the publisher, the capture stopped, the new offer reported. */
    #removeScreen(key: string, acc: string, sid: string): void {
        // Shared again already: what was picked since, not begun yet, is not the screen this ends.
        const again = !!this.#calls[key] && this.#pickedScreens.has(key) && !this.#begun.has(key);
        if (!again) this.dropScreen(this.#calls[key] ? key : acc);
        this.#enqueue(key, async () => {
            const peer = this.#peers.get(key);
            const track = peer?.screen;
            if (!peer || peer.closed || !track || (peer.sfu !== 'publisher' && !peer.ownLine)) return;
            if (this.#calls[key] && !again) this.#endBeside(key, peer);
            peer.screen = null;
            peer.ownLine = false;
            track.onended = null;
            track.stop();
            peer.screenAudio?.stop();
            peer.screenAudio = null;
            const senders = [peer.screenSender, peer.screenAudioSender];
            peer.screenSender = null;
            peer.screenAudioSender = null;
            // Never offered (the exchange under way had the pc): nothing to say of it.
            if (!peer.sfu && !senders[0]) return;
            for (const sender of senders) {
                if (!sender) continue;
                try {
                    peer.pc.removeTrack(sender);
                } catch (err) {
                    console.warn('anotherim: the screen line did not leave the call', message(err));
                }
            }
            if (!peer.sfu) return this.#offerOrWait(key, peer, acc, sid);
            await this.#offerPublisher(peer, acc, sid);
        });
    }

    #screenEndListeners = new Set<(acc: string, why: string) => void>();

    #screenEnded(acc: string, why: string): void {
        for (const fn of [...this.#screenEndListeners]) fn(acc, why);
    }

    /** An SFU call's screen ended on the page: stopped from the browser's bar or the picker closed (why ''), or it would not open (why). */
    onScreenEnded(fn: (acc: string, why: string) => void): () => void {
        this.#screenEndListeners.add(fn);
        return () => this.#screenEndListeners.delete(fn);
    }

    /** The legs' audio levels go to the backend at most this often (libtacky's own bound: four a second). */
    static readonly LEVEL_MS = 250;
    #levelTimer: ReturnType<typeof setInterval> | null = null;
    /** What each leg last said, `local remote` at two decimals: a level is said again only when it changed. */
    #levelSaid = new Map<string, string>();

    /**
     * A Muji call's speaking indicator where the page holds its legs: each
     * leg's levels from its statistics (our capture's media-source, the
     * loudest audio it receives), four a second while there is a leg. An
     * SFU's legs say none: a MatrixRTC call's speakers come from its server.
     */
    #levelsOn(): void {
        if (this.#levelTimer) return;
        this.#levelTimer = setInterval(() => void this.#levels(), Calls.LEVEL_MS);
        (this.#levelTimer as { unref?: () => void }).unref?.();
    }

    async #levels(): Promise<void> {
        let any = false;
        for (const [key, peer] of this.#peers) {
            if (this.#calls[key] || peer.channel || peer.closed || peer.sfu || !peer.leg || peer.acc === undefined || peer.sid === undefined) continue;
            any = true;
            let local = -1;
            let remote = -1;
            try {
                const stats = await peer.pc.getStats();
                stats.forEach((r: { type?: string; kind?: string; audioLevel?: number }) => {
                    if (r.kind !== 'audio' || typeof r.audioLevel !== 'number') return;
                    if (r.type === 'media-source') local = Math.max(local, r.audioLevel);
                    else if (r.type === 'inbound-rtp') remote = Math.max(remote, r.audioLevel);
                });
            } catch {
                continue;
            }
            if (peer.closed || (local < 0 && remote < 0)) continue;
            const said = `${local.toFixed(2)} ${remote.toFixed(2)}`;
            if (this.#levelSaid.get(key) === said) continue;
            this.#levelSaid.set(key, said);
            this.api.callsAudioLevel(peer.acc, peer.sid, Number(local.toFixed(2)), Number(remote.toFixed(2)));
        }
        if (!any && this.#levelTimer) {
            clearInterval(this.#levelTimer);
            this.#levelTimer = null;
            this.#levelSaid.clear();
        }
    }

    /** Hear a leg's media come or go (a track received, our capture added, a pc closed). */
    #cameraFailListeners = new Set<(acc: string, why: string) => void>();

    /** The camera an SFU call's `<MediaAddVideo>` asked for would not open (refused, no device): the account and why. */
    onCameraFailed(fn: (acc: string, why: string) => void): () => void {
        this.#cameraFailListeners.add(fn);
        return () => this.#cameraFailListeners.delete(fn);
    }

    onLegs(fn: () => void): () => void {
        this.#legListeners.add(fn);
        return () => this.#legListeners.delete(fn);
    }

    /** The peer connections that are a group call's (no card, not a file's). */
    *#legPeers(): Generator<Peer> {
        for (const [key, peer] of this.#peers) if (!this.#calls[key] && !peer.channel && !peer.closed) yield peer;
    }

    /** What a Muji leg (`acc`, `sid`) receives, where the page holds it; null for none. */
    legStream(acc: string, sid: string): MediaStream | null {
        const peer = this.#peers.get(this.#keyOf(acc, sid));
        return peer && !peer.closed && !this.#calls[this.#keyOf(acc, sid)] ? peer.remote : null;
    }

    /** A received track of any leg by its id (a host backend's participants[].stream), as a stream of its own. */
    legTrack(id: string): MediaStream | null {
        if (!id) return null;
        for (const peer of this.#legPeers()) {
            const track = peer.remote?.getTracks().find((t) => this.#trackName(peer, t) === id);
            if (track) return this.#streamOf(track);
        }
        return null;
    }

    /** A Muji leg's shared screen beside its camera, by its line's mid (participants[].screen); null for none. */
    legScreen(acc: string, sid: string, mid: string): MediaStream | null {
        const peer = this.#peers.get(this.#keyOf(acc, sid));
        const track = peer && !peer.closed && mid ? peer.videos?.get(mid) : undefined;
        return track ? this.#streamOf(track) : null;
    }

    /** A track in a stream of its own, the same object each time. */
    #streamOf(track: MediaStreamTrack): MediaStream {
        let s = this.#trackStreams.get(track);
        if (!s) {
            s = new MediaStream([track]);
            this.#trackStreams.set(track, s);
        }
        return s;
    }

    /** Our camera on a leg, for the grid's self-view where the page captures it; null without one. */
    legLocalVideo(): MediaStream | null {
        for (const peer of this.#legPeers()) if (peer.local?.getVideoTracks().some((t) => t.readyState === 'live')) return peer.local;
        return null;
    }

    /** The grid's microphone onto every leg's audio track (the page's own capture). */
    setLegsMuted(muted: boolean): void {
        this.#legsMuted = muted;
        for (const peer of this.#legPeers()) for (const t of peer.local?.getAudioTracks() ?? []) t.enabled = !muted;
    }

    /** The grid's camera onto every leg's video track (the page's own capture). */
    setLegsCamera(on: boolean): void {
        this.#legsCamera = on;
        for (const [key, peer] of [...this.#peers]) {
            if (this.#calls[key] || peer.channel || peer.closed) continue;
            this.#applyTracks(key);
            this.#cameraWished(key);
        }
        this.#legsChanged();
    }

    /** Mute and camera state onto the tracks, whenever either changes. */
    #applyTracks(key: string): void {
        const peer = this.#peers.get(key);
        const local = peer?.local;
        if (!peer || !local) return;
        const c = this.#calls[key];
        for (const t of local.getAudioTracks()) t.enabled = !(c ? c.muted : this.#legsMuted);
        for (const t of local.getVideoTracks()) t.enabled = this.#wantsCamera(key);
    }

    #enqueue(key: string, work: () => Promise<void>): void {
        const peer = this.#peers.get(key);
        if (!peer) return;
        peer.queue = peer.queue.then(work).catch((err: unknown) => {
            console.error('anotherim: call media step failed', message(err));
        });
    }

    // -- state ---------------------------------------------------------

    /**
     * The key `acc`'s `sid` goes by: the sid itself, unless another of our
     * accounts already has a call or a file's pc under it.
     */
    #keyOf(acc: string, sid: string): string {
        const pair = callKey(acc, sid);
        let key = this.#keys.get(pair);
        if (key === undefined) {
            key = [...this.#keys.values()].includes(sid) ? pair : sid;
            this.#keys.set(pair, key);
        }
        return key;
    }

    #set(call: Call): void {
        // A new card: what video it can take here, by the engine under it.
        if (!this.#calls[call.key]) {
            this.#askNative(call.acc);
            call = { ...call, ...this.#caps(), ...(this.#gainMuted ? { muted: true } : {}) };
        }
        this.#calls = { ...this.#calls, [call.key]: call };
        this.onChange(this.#calls);
    }

    #update(key: string, fn: (c: Call) => Call): void {
        const c = this.#calls[key];
        if (!c) return;
        const next = fn(c);
        if (next === c) return;
        this.#set(next);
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
/** Whether a `calls list` row is one leg of a group call (its room in `group`). */
export function isLeg(row: Pick<CallRow, 'group'>): boolean {
    return typeof row.group === 'string' && row.group !== '';
}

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

/**
 * `track` onto `sender`; false when the call was closed meanwhile, the
 * track then stopped here: the close stopped only those the call had.
 * Stopped too where the sender refuses it.
 */
/** A video track of no device, which shows nothing; null where the browser makes none. */
function blankVideo(): MediaStreamTrack | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    try {
        // Some browsers capture a canvas only once it was drawn on.
        canvas.getContext('2d')?.fillRect(0, 0, 2, 2);
        const track = canvas.captureStream?.(0).getVideoTracks()[0] ?? null;
        if (track) track.enabled = false;
        return track;
    } catch {
        return null;
    }
}

async function putOn(peer: Peer, sender: RTCRtpSender, track: MediaStreamTrack): Promise<boolean> {
    try {
        await sender.replaceTrack(track);
    } catch (err) {
        if (!peer.closed) {
            track.onended = null;
            track.stop();
            throw err;
        }
    }
    if (!peer.closed) return true;
    track.onended = null;
    track.stop();
    return false;
}

/** libtacky's stamp (microseconds) as the page's clock has it; 0 for none. */
function sinceMs(v: unknown): number {
    const us = Number(v ?? 0);
    return us > 0 ? Math.floor(us / 1000) : 0;
}

/** How long a camera turned off is kept, sending black: a frame of it reaches the peer, and a second press changes nothing. */
const CAMERA_LINGER_MS = 300;

/** libtacky's reasons for an offer it did not take itself (renegotiation.tcl RenegBlocked, YieldOwnAdd). */
const TOO_EARLY = /own change came first|is under way/;
/** How often such an offer is made again, and how long after where no exchange's end tells. */
const MAX_OFFER_TRIES = 4;
const OFFER_AGAIN_MS = 1500;

/** The ICE user fragment of a description, its first: another one is an ICE restart. */
function ufrag(sdp: string): string {
    return /^a=ice-ufrag:(\S+)/m.exec(sdp)?.[1] ?? '';
}

/** libtacky's own words for it (calls.tcl MediaFailed). */
const PATH_FAILED = 'media path failed (ICE/DTLS)';

/**
 * Firefox (157) says `failed` 30 s after the peer last answered it, and a pc
 * that did never sends again: after an ICE restart it is `connected` and hears
 * the peer, its own packets go nowhere. Chromium's comes back.
 */
export function failedForGood(userAgent: string): boolean {
    return /\bFirefox\//.test(userAgent);
}

/** How often, and how many times, the peer's media is looked for after an ICE restart: 30 s, calls.tcl MEDIA_DEAD_MS. */
const GONE_LOOK_MS = 1500;
const GONE_LOOKS = 20;

/** How often a call whose pc is not `connected` is listened to (calls.tcl MEDIA_FRESH_MS). */
const LISTEN_MS = 1000;

/** What came from the peer so far: its RTP packets of any kind and its last report on ours; '' where the pc does not say. */
async function mediaIn(pc: RTCPeerConnection): Promise<string> {
    let packets = 0;
    let report = 0;
    try {
        (await pc.getStats()).forEach((r: { type?: string; packetsReceived?: number; timestamp?: number }) => {
            if (r.type === 'inbound-rtp') packets += r.packetsReceived ?? 0;
            if (r.type === 'remote-inbound-rtp') report = Math.max(report, r.timestamp ?? 0);
        });
    } catch {
        return '';
    }
    return `${packets} ${report}`;
}

/** The media path is gone for now. A line made meanwhile may never send: libwebrtc starts one only on a transport that can write. */
function pathDown({ pc, broken }: Peer): boolean {
    return !!broken || pc.connectionState === 'disconnected' || pc.connectionState === 'failed';
}

/** What a call that has just ended drops: its frame streams and the peer's state; and when it ended. */
function over(c: Call): Partial<Call> {
    return { remoteVideoName: '', selfVideoName: '', peerMuted: false, peerCameraOff: false, peerHeld: false, ...NOT_BESIDE, peerScreen: false, both: false, peerScreenMid: '', peerScreenName: '', peerScreenStream: null, endedAt: c.endedAt || Date.now() };
}

/** No screen of ours beside the camera (nor in its place). */
const NOT_BESIDE = { screen: false, beside: false, screenStream: null, selfScreenName: '' } as const;

/** Whether our shared screen has the camera's place, rather than one of its own beside it. */
function inPlace(c: Pick<Call, 'screen' | 'beside'>): boolean {
    return c.screen && !c.beside;
}

/** No offer or answer of the pc's is under way. */
function isStable(pc: RTCPeerConnection): boolean {
    return !pc.signalingState || pc.signalingState === 'stable';
}

/** The screens beside the cameras of a call the backend still has (CallRow, libtacky 1.5.0). */
function seededScreens(row: CallRow, shared: () => void): Partial<Call> {
    const own = wireStr(row.screen_preview);
    if (own) shared();
    return {
        both: Boolean(row.screen_with_camera),
        ...(own ? { screen: true, beside: true, selfScreenName: own } : {}),
        peerScreenMid: wireStr(row.peer_screen),
        peerScreenName: wireStr(row.peer_screen_track),
    };
}

function blank(key: string, sid: string, acc: string): Call {
    return {
        key,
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
        sasGateway: false,
        sasWeak: false,
        dtlsLocal: '',
        dtlsRemote: '',
        reconnecting: false,
        peerMuted: false,
        peerCameraOff: false,
        peerHeld: false,
        endedAt: 0,
        remoteVideoName: '',
        selfVideoName: '',
        remoteStream: null,
        localStream: null,
        screen: false,
        peerScreen: false,
        both: false,
        beside: false,
        screenStream: null,
        selfScreenName: '',
        peerScreenMid: '',
        peerScreenStream: null,
        peerScreenName: '',
        addVideo: false,
        canScreen: false,
    };
}

/** What the backend can do for calls (`calls status`). */
interface NativeCaps {
    /** Video joins a running call (the webrtc backend renegotiates). */
    video: boolean;
    /** It captures a screen (desktop Linux, the portal). */
    screen: boolean;
}

/** How long the shell may take to name the screen picker's parent window (a Wayland export is a round trip). */
export const PARENT_MS = 2500;

/** calls.tcl `ScreenLost`'s warning, before the backend's reason. */
const SCREEN_ENDED = 'screen sharing ended:';

/** calls.tcl `ScreenRefused`'s warning: the peer turned the screen beside the camera away. */
const SCREEN_REFUSED = 'the screen was not shared:';

/** The reasons the person ended the share themselves (tacky-media screen_portal.cc). */
const QUIET_SCREEN_ENDS = ['the screen share was cancelled', 'the screen share was stopped', 'the screen share ended'];

/** The backend's warning for a media path that dropped while up (calls.tcl `WarnInterrupted`). */
const INTERRUPTED = 'media path interrupted';

/** Its warning for a peer's ICE restart it does not follow (`FollowIceRestart`; a page's, before libtacky 1.5-rc10). */
const CANNOT_FOLLOW = 'the peer restarted ICE';

/** calls <Warning>'s reason for a peer that sealed calls with us before and now sends in the clear (libtacky 1.3.5). */
const UNSEALED = 'unsealed:';

/** The warning of a call that is no longer sealed as those before it; `compare`: its emoji are there; `peer`: with the older code, whom to ask. */
export function unsealedWords(compare = false, peer = ''): string {
    if (peer) return t('Encrypted differently than before. Check with {peer} another way.', { peer });
    return compare ? t('Encrypted before, not now: compare the emoji') : t('Encrypted before, not now');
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

/**
 * An SFU publisher's offer with the screen's track id (`track`, the
 * browser's own) as `screen` in its a=msid and a=ssrc msid lines, and its
 * sound's (`sound`) as `screen_audio`: the cids libtacky announced them
 * under (add_track -cid screen, -cid screen_audio), by which the call's
 * server knows the lines as the screen's and not the camera's or the
 * microphone's. Firefox writes an id of its own there, not the track's: its
 * lines are named by their mids (`at`), and a screen it shared was taken for
 * a camera without.
 */
export function screenMsid(sdp: string, track: string, sound = '', at: { screen?: string; sound?: string } = {}): string {
    const mids = new Map([
        [at.screen, 'screen'],
        [at.sound, 'screen_audio'],
    ]);
    mids.delete(undefined);
    if (mids.size) {
        sdp = sdp
            .split(/(?=^m=)/m)
            .map((section) => {
                const name = section.startsWith('m=') ? mids.get(/^a=mid:(\S+)/m.exec(section)?.[1]) : undefined;
                return name ? section.replace(/^(a=msid:\S+ |a=ssrc:\d+ msid:\S+ )\S+/gm, `$1${name}`) : section;
            })
            .join('');
    }
    const names = new Map<string, string>();
    if (track && track !== 'screen') names.set(track, 'screen');
    if (sound && sound !== 'screen_audio') names.set(sound, 'screen_audio');
    if (names.size === 0) return sdp;
    return sdp
        .split('\r\n')
        .map((line) => (/^a=(msid|ssrc):/.test(line) ? line.split(' ').map((w) => names.get(w) ?? w).join(' ') : line))
        .join('\r\n');
}

/**
 * What a shared screen asks the browser for: the picture and its sound.
 * Chromium offers a tab's sound (and on Windows and ChromeOS the
 * system's) in its picker, `systemAudio` lets it offer the latter;
 * Firefox and Safari give no audio track. The sound keeps playing here
 * (suppressLocalAudioPlayback off), as Discord's does.
 */
const SCREEN_WITH_SOUND = {
    video: true,
    audio: { suppressLocalAudioPlayback: false },
    systemAudio: 'include',
} as DisplayMediaStreamOptions;

function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/** The SAS as the wire carries it (two parallel lists) into one list of emoji with names. */
/**
 * Whether a `<Security>`'s (or a list row's) SAS is a gateway's: emoji with
 * no indices into our table and no names (calls.tcl "A gateway's SAS").
 * Our own seven always come with their names.
 */
export function sasFromGateway(indices: unknown, emoji: unknown, names: unknown): boolean {
    if (!Array.isArray(emoji) || emoji.length === 0) return false;
    if (Array.isArray(indices) && indices.length > 0) return false;
    return !Array.isArray(names) || names.every((n) => !n);
}

/**
 * Whether our own SAS is the older, uncommitted one: indices given (so not a
 * gateway's) and `sas_committed` not said true (libtacky 1.3.5).
 */
export function sasWeak(indices: unknown, committed: unknown): boolean {
    return Array.isArray(indices) && indices.length > 0 && !wireBool(committed);
}

export function sasOf(emoji: unknown, names: unknown): SasEmoji[] {
    if (!Array.isArray(emoji)) return [];
    const n = Array.isArray(names) ? names : [];
    return emoji.map((e, i) => ({ emoji: String(e), name: typeof n[i] === 'string' ? (n[i] as string) : '' }));
}

/**
 * What the console (and so the shells' log file) may say of a list of ICE
 * servers: how many, and each URL's scheme and host -- never a username or
 * credential, the account's TURN allowance (AUD-J B-3), nor a port or query.
 */
export function iceServersShape(servers: readonly RTCIceServer[]): string {
    const hosts = servers.flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls])).map((u) => {
        const m = /^([a-z][a-z0-9+.-]*):(?:\/\/)?(?:[^@/?#]*@)?(\[[0-9a-f:.]+\]|[a-z0-9.-]+)/i.exec(String(u).trim());
        return m ? `${m[1]!.toLowerCase()}:${m[2]!.toLowerCase()}` : '?';
    });
    return `${servers.length} server${servers.length === 1 ? '' : 's'} (${hosts.join(', ')})`;
}
