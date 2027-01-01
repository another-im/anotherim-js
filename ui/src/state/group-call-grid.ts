import type { JsonValue } from '../protocol/frames.js';
import { reason, refusedAs } from './reason.js';
import type { GroupcallStateEvent, GroupcallWire } from '../protocol/generated/api.js';
import { roomOf, sameChat } from '../protocol/model.js';
import { androidShell } from './android-shell.js';
import { callDevices, endMute } from './call-devices.js';
import { muxVoice, occupantOf, type VoiceOccupant } from './mux-voice.js';
import { leaveGroupCall, notEncryptedCallText, sfuRefusedText } from './group-calls.js';
import { inTauriShell } from './install.js';
import { holdScreenOn } from './keep-screen-on.js';
import { mediaErrorText } from './media-errors.js';
import { errorText, Observable } from './observable.js';
import type { Store } from './store.js';
import { onStoreOpen } from './store.js';
import { t } from '../i18n/index.js';
import { wireBool } from '../protocol/coerce.js';

/**
 * A group call we are in, as its grid draws it: XEP-0272 Muji calls and
 * MatrixRTC calls alike (design 1.3 §5, "same component as Muji"), from the
 * one snapshot libtacky gives a host that draws (`groupcall <State>`), plus
 * the little the snapshot leaves out: each Muji participant's leg sid
 * (`<PeerJoined>`), which mutes and the page's own streams are found by,
 * and the self-view of a backend without the call-wide preview (each leg's
 * `calls <VideoPreview>`).
 *
 * What a tile shows comes from the API as it is: a participant's picture is
 * `participants[].stream` (a frame stream's name with the native engine, a
 * track's id on the host backend; where the page holds a Muji leg, that
 * leg's stream), their shield `encrypted` (MatrixRTC) or `encryption:
 * omemo` (a Muji leg's sealed fingerprint), checked only for a Muji leg's
 * trusted device (`trust`) and else the unchecked one, their camera off when they
 * announce no video or turned it off (`video_muted`), their microphone
 * crossed when `audio_muted`, and who speaks from `groupcall <AudioLevels>`
 * (libtacky 1.3: a Muji leg's media, the page's reports where it holds the
 * legs; a MatrixRTC call's server). The camera turns on mid-call in a
 * MatrixRTC call joined for audio too; a Muji leg refuses it.
 *
 * The screen opens as we enter a call (`joining` or `live`) and closes as
 * it ends; put aside, the chat's call card brings it back.
 *
 * A Muji call never goes unencrypted by itself (libtacky 1.3.0-rc9): a
 * leg refused because it could not be encrypted says so (`<Warning>` code
 * `unsealed`). With someone else still in the call the user is asked once,
 * and a yes is `groupcall join` with `allow_clear` on the call we are in;
 * in a call of two it is only said, since the other side may well have
 * left (the question comes before joining, state/group-calls.ts). The
 * State's `unencrypted` then marks the call on its screen.
 *
 * A MUX voice channel's call (kind `muxvoice`, libtacky's muxvoice
 * route over the same LiveKit client) is drawn here too: each row's
 * `voice` (the channel's occupancy item: muted or deafened by themselves
 * or a moderator, camera, screen, hand, speaker) and `occupant_id` (what a
 * moderator's action names), our own `voice` and the call's `e2ee`
 * (`none`: said on the screen). Deafen and the raised hand are
 * state/mux-voice.ts's verbs; the screen is groupcall set_screen_share.
 * There a shared screen is watched only when asked (Discord's streams):
 * `<ScreenShare>` and the occupancy say who shares, `watchStream` is
 * groupcall watch_stream, and `<StreamWatch>` brings the screen's stream
 * (and takes it away when the share or our watching ends).
 */

export type GridKind = 'muji' | 'matrixrtc' | 'muxvoice';

export interface GridParticipant {
    /** Their nick in the call's room (MatrixRTC: their Matrix user id): the tile's id. */
    nick: string;
    /** Their bare JID, '' when the room hides it. */
    jid: string;
    /** What their picture is on: a frame stream's name or a track's id; '' for none. */
    stream: string;
    /** The Muji leg's sid ('' for MatrixRTC or before the leg). */
    sid: string;
    /** They announce video. */
    video: boolean;
    /** Their media is end-to-end protected: a MatrixRTC frame key of theirs, or a Muji leg sealed with OMEMO. */
    encrypted: boolean;
    /**
     * With `encrypted`, whether the key behind it is one the user trusted:
     * a Muji leg's OMEMO device trust (`trust` `trusted`, as the 1:1 call
     * says "Verified with a trusted OMEMO key"); a MatrixRTC frame key came
     * over Olm with no trust word from libtacky, so never.
     */
    trusted: boolean;
    /** Their leg's state (Muji), '' for MatrixRTC. */
    leg: string;
    /** They muted their microphone. */
    audioMuted: boolean;
    /** They turned their camera off. */
    videoMuted: boolean;
    /** Their shared screen's stream (an SFU call's), '' while they share none (a voice channel's: while we do not watch it). */
    screen: string;
    /** They share a screen (a voice channel's occupancy, `<ScreenShare>`, or its stream). */
    sharing: boolean;
    /** A voice channel's call: we watch their screen (`watch_stream`), asked or up. */
    watching: boolean;
    /** A voice channel's call: their occupant id, what a moderator's action names; '' otherwise. */
    occupantId: string;
    /** A voice channel's call: their occupancy item; null otherwise. */
    voice: VoiceOccupant | null;
}

export interface GridCall {
    /** `acc\nroom`, the dialog's id. */
    key: string;
    acc: string;
    /** The call's room: the id every groupcall verb takes. */
    jid: string;
    /** The chat it belongs to, '' when unknown. */
    chat: string;
    kind: GridKind;
    /** `joining` or `live`. */
    phase: string;
    /** `joining` again after it was live: its media or its server is down, and dialled anew. */
    again?: boolean;
    /** We joined with video: the camera can be turned. */
    video: boolean;
    /** Our camera is on. */
    camera: boolean;
    /** Our microphone is off (this grid's switch). */
    muted: boolean;
    /** Our self-view's frame stream, '' for none (the page's own camera where it holds the media). */
    preview: string;
    /** When we announced ourselves, in ms since the epoch; 0 before. */
    since: number;
    participants: GridParticipant[];
    /** Each participant's audio level by nick, 0 to 1, as `<AudioLevels>` last said; one left out is silent or unknown. */
    levels: Record<string, number>;
    /** Ours, 0 to 1; -1 unknown. */
    self: number;
    /** We share our screen (an SFU call's). */
    screen: boolean;
    /**
     * An SFU call where camera and screen go together, each turned by itself
     * (`calls status` `screen_with_camera`, libtacky 1.5.0-beta2): a camera and
     * a screen of one person are two tiles, ours too. False in a Muji call.
     */
    both: boolean;
    /** Whether whoever holds the media here captures a screen: our screen can be shared. */
    canScreen: boolean;
    /** Our shared screen's own frame stream beside the camera's `preview` (`screen_preview`), '' for none. */
    screenPreview: string;
    /** A voice channel's call: our own occupancy item (deafened, hand, a moderator's mutes); null otherwise. */
    voice: VoiceOccupant | null;
    /** A voice channel's call: its media's end-to-end encryption, `none` or `pairwise`; '' otherwise. */
    e2ee: string;
    /** An encrypted voice call's frame keys (State `keys`): how far they came and, pairwise, the call's code; null otherwise. */
    keys: CallKeys | null;
    /** A Muji call the user let go unencrypted, and something of it did (State `unencrypted`). */
    unencrypted: boolean;
    /** A MatrixRTC call: we hear nobody (State `deafened`, libtacky 1.3.0-rc11's set_deafen); a voice channel's is its `voice.self_deaf`. */
    deafened?: boolean;
    /** A MatrixRTC call: the occupant ids (user|device) we muted for ourselves (State `listen_off`, set_listen). */
    listenOff?: string[];
}

/** An encrypted voice call's frame keys, as libtacky's GroupcallKeys says them. */
export interface CallKeys {
    mode: string;
    /** `waiting`, `partial` (someone's key has not come) or `ready`. */
    state: string;
    /** Occupant ids whose key has not come. */
    missing: string[];
    /** Pairwise: the call's code, seven emoji everyone in the call sees alike; empty otherwise. */
    emoji: string[];
    names: string[];
    /**
     * A private channel's pairwise call whose every key is bound to its
     * member's trusted OMEMO identity, or a Megolm call (mode `megolm`)
     * whose every other participant's device is verified (libtacky's
     * `authenticated`): no code to compare.
     */
    authenticated: boolean;
    /**
     * A Megolm call's other participants' devices (libtacky's
     * `keys.megolm`, megolm-0 §9): each occupant id with its device's
     * state (`ok`, `asking`, `none`: no published device of theirs, so no
     * key either way) and trust; empty in the other modes.
     */
    devices: CallKeyDevice[];
}

/** One participant's device in a Megolm call (GroupcallKeyDevice). */
export interface CallKeyDevice {
    occupantId: string;
    state: string;
    trust: string;
}

/** Whether a Megolm call's participant device stops the call being verified: no device of theirs, or one not verified. */
export function unverifiedDevice(d: CallKeyDevice): boolean {
    return d.state !== 'asking' && (d.state !== 'ok' || d.trust !== 'verified');
}

function keysOf(v: JsonValue | undefined): CallKeys | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, JsonValue>;
    const strs = (x: JsonValue | undefined): string[] => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []);
    const devices = (Array.isArray(o.megolm) ? o.megolm : [])
        .filter((d): d is Record<string, JsonValue> => !!d && typeof d === 'object' && !Array.isArray(d))
        .map((d) => ({ occupantId: str(d.occupant_id), state: str(d.state), trust: str(d.trust) }))
        .filter((d) => d.occupantId);
    return {
        mode: str(o.mode),
        state: str(o.state),
        missing: strs(o.missing),
        emoji: strs(o.sas_emoji),
        names: strs(o.sas_names),
        authenticated: o.authenticated === true || o.authenticated === 1 || o.authenticated === '1',
        devices,
    };
}

type Args = Record<string, JsonValue | undefined>;

function str(v: JsonValue | undefined): string {
    return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

/** A participant's name with no chat's for it: a Matrix user id (`@ann:example.org`) as its local part, a nick as it is. */
export function shownNick(nick: string): string {
    const m = /^@([^:]+):./.exec(nick);
    return m ? m[1]! : nick;
}

/** What a participant is called: their chat's name here when their JID is known, else their nick (a random one in a call made from a chat). */
export function participantName(store: Store, acc: string, p: Pick<GridParticipant, 'nick' | 'jid'>): string {
    const entry = p.jid ? store.state.chats.find((x) => sameChat(x, acc, p.jid)) : undefined;
    return entry?.name || shownNick(p.nick);
}

export function gridKey(acc: string, jid: string): string {
    return `${acc}\n${roomOf(jid).toLowerCase()}`;
}

/**
 * Whether a Muji participant's media is not up: `connecting` (libtacky's `leg`
 * is `expected` or `connecting`) or `failed` (`failed`, `ended`); '' once it is
 * `active`, and in a call with no legs (MatrixRTC, a voice channel).
 */
export function legDown(c: Pick<GridCall, 'kind'>, p: GridParticipant): '' | 'connecting' | 'failed' {
    if (c.kind !== 'muji' || !p.leg || p.leg === 'active') return '';
    return p.leg === 'failed' || p.leg === 'ended' ? 'failed' : 'connecting';
}

/** `legDown` in words, '' for media that is up. */
export function downWords(down: '' | 'connecting' | 'failed'): string {
    return down === 'failed' ? t('Not connected') : down ? t('Connecting…') : '';
}

/** A State event's participants as tiles, in the order libtacky lists them; joined ones only. */
export function participantsOf(list: JsonValue | undefined, sids: Map<string, string>): GridParticipant[] {
    if (!Array.isArray(list)) return [];
    const out: GridParticipant[] = [];
    for (const p of list) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
        const r = p as Record<string, JsonValue>;
        const nick = str(r.nick);
        if (!nick || r.joined === false) continue;
        const voice = occupantOf(r.voice, nick);
        out.push({
            nick,
            jid: str(r.jid),
            stream: str(r.stream),
            sid: sids.get(nick) ?? '',
            video: wireBool(r.video),
            encrypted: r.encrypted === true || str(r.encryption) === 'omemo',
            trusted: str(r.encryption) === 'omemo' && (str(r.trust) === 'trusted' || str(r.trust) === 'verified'),
            leg: str(r.leg),
            audioMuted: r.audio_muted === true || !!voice?.self_mute || !!voice?.server_mute,
            videoMuted: r.video_muted === true,
            screen: str(r.screen),
            sharing: !!str(r.screen) || !!voice?.screen,
            watching: wireBool(r.watching),
            occupantId: str(r.occupant_id) || (voice?.occupant_id ?? ''),
            voice,
        });
    }
    return out;
}

/**
 * How the grid lays its tiles out: every tile alike in a grid, or one big
 * (the focused one, else the first participant) over a strip of the rest.
 * Narrow screens (a phone) always take the big one and the strip once
 * there are two tiles, as a phone's call screen does.
 */
export interface GridLayout {
    mode: 'grid' | 'focus';
    cols: number;
    rows: number;
    /** With `focus`, the big tile's id. */
    main: string;
}

/** Under this width (CSS pixels) the grid is one big tile and a strip. */
export const NARROW_PX = 600;

export function gridLayout(ids: readonly string[], width: number, height: number, focus = ''): GridLayout {
    const n = ids.length;
    if (n <= 1) return { mode: 'grid', cols: 1, rows: 1, main: '' };
    if ((focus && ids.includes(focus)) || (width > 0 && width < NARROW_PX)) {
        return { mode: 'focus', cols: 1, rows: 1, main: focus && ids.includes(focus) ? focus : ids[0]! };
    }
    // The column count whose 16:9 tiles come out biggest in the box.
    let best = { cols: 1, rows: n, size: 0 };
    for (let cols = 1; cols <= n; cols++) {
        const rows = Math.ceil(n / cols);
        const w = Math.min(width / cols, ((height || width) / rows) * (16 / 9));
        if (w > best.size + 0.5) best = { cols, rows, size: w };
    }
    return { mode: 'grid', cols: best.cols, rows: best.rows, main: '' };
}

/**
 * Whether the pinned libtacky has `groupcall set_mute` (our microphone
 * muted in the whole call, each Muji leg told
 * and, in a MatrixRTC call, the call's server, so Element Call shows us
 * muted). Until then Mute silences our own track and tells the Muji legs
 * one by one (`calls set_mute`); a MatrixRTC call's server is not told.
 * Type-checked against the generated wire API: the re-pin that brings the
 * verb fails to compile until this reads `true` (review13 APP-20).
 */
type GroupcallTakesMute = 'set_mute' extends keyof GroupcallWire ? true : false;
export const GROUPCALL_SET_MUTE: boolean = true satisfies GroupcallTakesMute;

/** The id our own tile goes by (no nick can be empty). */
export const SELF_ID = '\nself';

/** The id our own shared screen's tile goes by, beside our camera's. */
export const SELF_SCREEN_ID = '\nself-screen';

/** The id a watched screen's tile goes by (a voice channel's, by its sharer's occupant id), beside its sharer's own. */
export function screenTileId(occupantId: string): string {
    return `\nscreen\n${occupantId}`;
}


/** A track left out of an encrypted call because it could not be encrypted (`e2ee-track`), in the reader's words. */
export function trackNotEncryptedText(track: string): string {
    switch (track) {
        case 'camera':
            return t('Camera not shared: encryption failed');
        case 'screen':
            return t('Screen not shared: encryption failed');
        case 'screen_audio':
            return t('Screen sound not shared: encryption failed');
        default:
            return '';
    }
}
/**
 * The desktop shell told whether this window is in a group or voice call
 * (call_window.rs `call_group`): it keeps the computer awake for one as it
 * does for a one-to-one call's window.
 */
function tellInCall(on: boolean): void {
    if (!inTauriShell() || androidShell()) return;
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke('call_group', { on })).catch(() => undefined);
}

export class GroupCallGrid extends Observable {
    #store: Store;
    #calls = new Map<string, GridCall>();
    /** Per call: nick → its Muji leg's sid, from <PeerJoined>/<PeerLeft>. */
    #sids = new Map<string, Map<string, string>>();
    /** Per call: a leg's own self-view (`calls <VideoPreview>` of a leg sid), for a backend with no call-wide one. */
    #legPreview = new Map<string, string>();
    /** Per call: each participant list as the last <State> gave it, for the watched screens laid over it. */
    #rawParticipants = new Map<string, JsonValue | undefined>();
    /**
     * Per voice call: occupant id → the screen's stream we watch (<StreamWatch>),
     * '' while asked and not up yet, null once we stopped: what the events
     * and our own asking said, over a <State> that may not have caught up.
     */
    #watched = new Map<string, Map<string, string | null>>();
    /** Per call: whose screen <ScreenShare> says is shared, by occupant id in a voice channel (its LiveKit identity, the event's sid), else by nick. */
    #sharing = new Map<string, Set<string>>();
    /** The calls whose unencrypted-leg question is on screen (`#askClear`). */
    #asking = new Set<string>();
    /** Per call: whose unencrypted leg the user said no to, by nick. */
    #refused = new Map<string, Set<string>>();
    /** The calls whose screen was opened once already: put aside, it is not pushed up again. */
    #opened = new Set<string>();
    /** The calls a page draws itself (`drawnElsewhere`): no sheet, no strip. */
    #elsewhere = new Set<string>();
    /** Whether Mute is `groupcall set_mute` (`GROUPCALL_SET_MUTE`); a test sets it. */
    canSetMute = GROUPCALL_SET_MUTE;

    constructor(store: Store) {
        super();
        this.#store = store;
        // A page just loaded is in no call yet: one it was in before the reload is told anew.
        tellInCall(false);
        const on = (module: string, name: string, fn: (acc: string, a: Args) => void) =>
            store.backend.on(module, name, (args) => {
                const a = (args ?? {}) as Args;
                fn(str(a.acc) || store.state.activeAccount, a);
            });
        on('groupcall', 'State', (acc, a) => this.#state(acc, a));
        on('groupcall', 'Left', (acc, a) => {
            // A Muji call holds eight: a join past that gives up (libtacky 1.3.0-rc9).
            if (str(a.reason) === 'the call is full') store.ui.toast(t('The call is full'), 5000);
            this.#notJoined(gridKey(acc, str(a.jid)), str(a.reason), str(a.code));
            this.#drop(gridKey(acc, str(a.jid)));
        });
        on('groupcall', 'AudioLevels', (acc, a) => this.#levels(gridKey(acc, str(a.jid)), a));
        on('groupcall', 'PeerJoined', (acc, a) => {
            const k = gridKey(acc, str(a.jid));
            const sid = str(a.sid);
            const nick = str(a.nick);
            if (!nick || !sid || str(a.kind) === 'matrixrtc' || str(a.kind) === 'muxvoice') return;
            const m = this.#sids.get(k) ?? new Map<string, string>();
            m.set(nick, sid);
            this.#sids.set(k, m);
            this.#patchParticipants(k);
        });
        on('groupcall', 'PeerLeft', (acc, a) => {
            const k = gridKey(acc, str(a.jid));
            if (this.#sids.get(k)?.delete(str(a.nick))) this.#patchParticipants(k);
        });
        on('groupcall', 'VideoPreview', (acc, a) => {
            const k = gridKey(acc, str(a.jid));
            const c = this.#calls.get(k);
            const name = str(a.name);
            if (c && name && c.preview !== name) this.#set({ ...c, preview: name });
        });
        // A leg's own self-view, where the backend has no call-wide one.
        on('calls', 'VideoPreview', (acc, a) => {
            const sid = str(a.sid);
            const name = str(a.name);
            if (!sid || !name) return;
            for (const [k, m] of this.#sids) {
                if (!k.startsWith(`${acc}\n`) || ![...m.values()].includes(sid)) continue;
                this.#legPreview.set(k, name);
                const c = this.#calls.get(k);
                if (c && !c.preview) this.changed();
            }
        });
        // Over while the call goes on (the camera let go, 1.5): the next one brings it back.
        on('calls', 'VideoPreviewEnded', (acc, a) => {
            const sid = str(a.sid);
            for (const [k, m] of this.#sids) {
                if (sid && k.startsWith(`${acc}\n`) && [...m.values()].includes(sid) && this.#legPreview.delete(k)) this.changed();
            }
        });
        // A voice channel's screen watched or no longer (watch_stream, the share ended, a leave).
        on('groupcall', 'StreamWatch', (acc, a) => {
            const k = gridKey(acc, str(a.jid));
            const id = str(a.occupant_id);
            if (!id || !this.#calls.has(k)) return;
            const m = this.#watched.get(k) ?? new Map<string, string | null>();
            m.set(id, wireBool(a.watching) ? str(a.stream) : null);
            this.#watched.set(k, m);
            this.#patchParticipants(k);
        });
        // Someone else's screen shared or stopped: a voice channel's "is sharing — Watch".
        on('groupcall', 'ScreenShare', (acc, a) => {
            const k = gridKey(acc, str(a.jid));
            const c = this.#calls.get(k);
            const who = c?.kind === 'muxvoice' ? str(a.sid) || str(a.nick) : str(a.nick);
            if (!who || wireBool(a.self) || !c) return;
            const set = this.#sharing.get(k) ?? new Set<string>();
            if (wireBool(a.enabled)) set.add(who);
            else {
                set.delete(who);
                // Only that member's watch ends: a member with the same nick keeps theirs.
                if (c.kind === 'muxvoice') this.#watched.get(k)?.delete(who);
            }
            this.#sharing.set(k, set);
            this.#patchParticipants(k);
        });
        // The page's screen for an SFU call ended there (the browser's own Stop, the picker closed): the share off.
        store.callEngine.onScreenEnded((acc, why) => void this.#screenEnded(acc, why));
        // The page's own legs (the remote engine): a track came or went.
        store.callEngine.onLegs(() => this.changed());
        // The page's camera for a group call would not open after it was turned on: off again, and said.
        store.callEngine.onCameraFailed((acc, why) => void this.#cameraFailed(acc, why));
        // A track added in an encrypted call that could not be encrypted (libtacky's e2ee-track, the
        // page's screen sound): that track was never sent, the call goes on encrypted.
        on('groupcall', 'Warning', (acc, a) => {
            if (str(a.code) === 'unsealed' && !str(a.kind)) {
                void this.#askClear(acc, roomOf(str(a.jid)), str(a.nick));
                return;
            }
            // A Muji call of six or more (four with video): said once per join, the call goes on (libtacky 1.3.0-rc9).
            if (str(a.code) === 'call-large') {
                store.ui.toast(t('A big call: sound and video may suffer'), 5000);
                return;
            }
            // The chat was not invited: the invitation could not go encrypted, and goes no other way (libtacky 1.5).
            if (str(a.code) === 'invite-withheld') {
                store.ui.toast(t('Nobody was invited: the invitation could not be encrypted'), 5000);
                return;
            }
            // A MatrixRTC call under "Hide my IP address" whose SFU lists no TURN relay left (libtacky 1.3.5); a MUX voice channel's is mux-voice.ts's.
            if (str(a.code) === 'relay-unavailable' && str(a.kind) === 'matrixrtc') {
                this.#told.add(gridKey(acc, str(a.jid)));
                store.ui.toast(t("Can't call: your server has no relay"), 5000);
                return;
            }
            // The call's media server refused the connection, and the call ends; a MUX voice channel's is mux-voice.ts's.
            if (str(a.code) === 'sfu-refused' && str(a.kind) === 'matrixrtc') {
                const k = gridKey(acc, str(a.jid));
                this.#told.add(k);
                store.ui.toast(sfuRefusedText(Number(a.status) || 0, this.#cameUp.has(k)), 5000);
                return;
            }
            // The call's server did not take a track of ours: nobody gets it, the call goes on (libtacky 1.5).
            if (str(a.code) === 'track-refused') {
                store.ui.toast(str(a.track) === 'microphone' ? t('The call did not take your microphone') : t('The call did not take your camera or screen'), 5000);
                return;
            }
            // A Matrix room or chat that is not encrypted: no call of ours works there (libtacky after 1.5-rc4).
            if (str(a.code) === 'room-unencrypted') {
                this.#told.add(gridKey(acc, str(a.jid)));
                store.ui.toast(notEncryptedCallText(), 5000);
                return;
            }
            // No camera opened on the native engine: <State> has it off again (the page says its own).
            const camera = /^(?:camera|the camera could not be added to the call): (.+)$/.exec(str(a.reason));
            if (!str(a.code) && camera && store.state.mediaEngine === 'native') {
                store.ui.toast(t('Camera failed: {why}', { why: camera[1]! }), 4000);
                return;
            }
            if (str(a.code) !== 'e2ee-track') return;
            const words = trackNotEncryptedText(str(a.track));
            if (words) store.ui.toast(words, 5000);
        });
        store.callEngine.onTrackNotEncrypted((_acc, track) => store.ui.toast(trackNotEncryptedText(track), 5000));
    }

    /** The MatrixRTC joins whose failure a <Warning> has said already. */
    #told = new Set<string>();
    /** The calls that were live, though they read `joining` again while their media server is dialled anew. */
    #cameUp = new Set<string>();

    /**
     * A call given up because its media did not connect (CODE `media-down`,
     * libtacky #208; while it is down the phase alone says so), or a
     * MatrixRTC call that ends (REASON) before it came up, and not by our own
     * Leave: why, once; its screen would only vanish otherwise.
     * libtacky gives the room's own refusal no code, only these words.
     */
    #notJoined(k: string, reason: string, code: string): void {
        const c = this.#calls.get(k);
        const told = this.#told.delete(k);
        if (c && code === 'media-down') {
            this.#store.ui.toast(sfuRefusedText(0, true), 5000);
            return;
        }
        if (c?.kind !== 'matrixrtc' || c.phase !== 'joining' || told || !reason || reason === 'left') return;
        const refused = reason === 'the room does not let you join its calls';
        this.#store.ui.toast(refused ? t('You are not allowed to join calls here') : t('Could not join the call: {why}', { why: reason }), 5000);
    }

    /**
     * The call with a participant could not be encrypted (libtacky's
     * `unsealed`: their app, or ours -- our own device not listed yet --,
     * libtacky does not say which): asked once per call at a time, naming
     * them, and only a yes lets the leg go unencrypted (`join` with
     * `allow_clear`). The yes holds for the whole call: every leg refused so
     * far and every later one (libtacky's AllowClearNow), which the
     * question says. A no holds for that participant while the call lasts.
     */
    async #askClear(acc: string, jid: string, nick: string): Promise<void> {
        const k = gridKey(acc, jid);
        if (!jid || this.#asking.has(k)) return;
        // Their app may dial again every few seconds (Monocles): a no is not asked again.
        if (this.#refused.get(k)?.has(nick)) return;
        const c = this.#calls.get(k);
        const p = c?.participants.find((x) => x.nick === nick);
        const who = p ? participantName(this.#store, acc, p) : nick || t('a participant');
        // They are not in the call any more: a yes would dial no one, so it is only said.
        if (!c || !this.#here(c, nick)) {
            this.#store.ui.toast(t("Can't encrypt the call with {name}", { name: who }), 5000);
            return;
        }
        this.#asking.add(k);
        const since = c.since;
        try {
            const ok = await this.#store.ui.confirm({
                title: t('Call without encryption?'),
                text: t("Can't encrypt the call with {name}. Anyone else who can't will join unencrypted too.", { name: who }),
                confirm: t('Call anyway'),
                danger: true,
                safeFocus: true,
            });
            if (!ok) {
                if (this.#calls.get(k)?.since === since) this.#refused.set(k, (this.#refused.get(k) ?? new Set<string>()).add(nick));
                return;
            }
            if (!(await this.#stillIn(acc, jid, nick, since))) return;
            // in_call: libtacky refuses it (NOT_IN_CALL) rather than joining the room afresh when the call ended meanwhile.
            await this.#store.backend.request('groupcall', 'join', { acc, jid, allow_clear: true, in_call: true });
        } catch (err) {
            // The call ended between the yes and the join: nothing to say, nothing joined.
            if (refusedAs(err, { code: /^TACKY GROUPCALL NOT_IN_CALL$/, text: /NOT_IN_CALL/ })) return;
            this.#store.ui.toast(t('Could not join the call: {why}', { why: errorText(err) }), 5000);
        } finally {
            this.#asking.delete(k);
        }
    }

    /**
     * Whether the yes still has its call: libtacky's own list names the
     * room, and the page holds the same call it asked about (the same
     * `since`) with the one it asked about still in it. The list's answer comes after any <Left> or <State>
     * libtacky said before it, so a call that ended under the question, or
     * a later call in the same room (which `in_call` alone would take the
     * yes for), is seen here; `in_call` then closes the moment between the
     * answer and the join.
     */
    async #stillIn(acc: string, jid: string, nick: string, since: number): Promise<boolean> {
        const calls = await this.#store.backend.request<JsonValue>('groupcall', 'list', { acc });
        const listed = Array.isArray(calls) && calls.some((c) => !!c && typeof c === 'object' && !Array.isArray(c) && roomOf(str(c.jid)) === roomOf(jid));
        const c = this.#calls.get(gridKey(acc, jid));
        return listed && !!c && c.since === since && this.#here(c, nick);
    }

    /** Whether the one a refused leg was with is in the call; anyone at all, where libtacky named nobody. */
    #here(c: GridCall, nick: string): boolean {
        return nick ? c.participants.some((p) => p.nick === nick) : c.participants.length > 0;
    }

    #state(acc: string, a: Args): void {
        const jid = str(a.jid);
        if (!jid) return;
        const k = gridKey(acc, jid);
        const phase = str(a.phase);
        if (phase !== 'joining' && phase !== 'live') {
            this.#notJoined(k, str(a.reason), str(a.code));
            this.#drop(k);
            return;
        }
        const was = this.#calls.get(k);
        const again = this.#cameUp.has(k);
        if (phase === 'live') this.#cameUp.add(k);
        const { preview, screen_preview: screen } = a as Partial<Pick<GroupcallStateEvent, 'preview' | 'screen_preview'>>;
        const kind: GridKind = str(a.kind) === 'matrixrtc' ? 'matrixrtc' : str(a.kind) === 'muxvoice' ? 'muxvoice' : 'muji';
        // Its server joined anew within the call (<Joined> again) says a later one: the clock goes on from the first.
        const since = kind !== 'muji' && again && was?.since ? was.since * 1000 : Number(a.since ?? 0);
        this.#rawParticipants.set(k, a.participants);
        const voice = kind === 'muxvoice' ? occupantOf(a.voice) : null;
        const next: GridCall = {
            key: k,
            acc,
            jid: roomOf(jid),
            chat: str(a.chat),
            kind,
            phase,
            again: phase === 'joining' && again,
            video: wireBool(a.video),
            camera: wireBool(a.camera),
            // A voice channel's call says our microphone itself (a moderator's mute holds it off).
            muted: this.#silent || this.#ownMute(k, kind === 'muxvoice' && typeof a.muted === 'boolean' ? (a.muted && !this.#byGain.has(k)) || !!voice?.server_mute : undefined),
            preview: preview?.name || preview?.id || '',
            since: since > 0 ? Math.floor(since / 1000) : 0,
            participants: this.#participants(k, kind, a.participants),
            levels: was?.levels ?? {},
            self: was?.self ?? -1,
            screen: wireBool(a.screen),
            both: kind !== 'muji' && this.#both,
            canScreen: this.#canScreen(),
            screenPreview: kind !== 'muji' && wireBool(a.screen) ? screen?.name || screen?.id || '' : '',
            voice,
            e2ee: kind === 'muxvoice' ? str(a.e2ee) || 'none' : '',
            keys: kind === 'muxvoice' ? keysOf(a.keys) : null,
            unencrypted: kind === 'muji' && wireBool(a.unencrypted),
            deafened: kind === 'matrixrtc' && wireBool(a.deafened),
            listenOff: kind === 'matrixrtc' && Array.isArray(a.listen_off) ? a.listen_off.map((x) => str(x)).filter(Boolean) : [],
        };
        this.#set(next);
        if (!was) this.#followGain(k);
        if (kind !== 'muji' && phase === 'live' && was?.phase !== 'live') this.#askBoth(k);
        // The page's microphone as this call shows it: a new call does not inherit the last one's mute, and one
        // that begins muted (a moderator moved us, 1.5) says so before its microphone is opened.
        if ((!was || was.muted !== next.muted) && this.#store.state.mediaEngine !== 'native') this.#store.callEngine.setLegsMuted(next.muted);
        // And its camera: a leg that comes while it is off opens none. By what libtacky said before, not by the
        // button: a camera just pressed on is off in every <State> until its line is there.
        if (this.#saidCamera.get(k) !== next.camera && this.#store.state.mediaEngine !== 'native') this.#store.callEngine.setLegsCamera(next.camera);
        this.#saidCamera.set(k, next.camera);
        // Brought up once, by the window that holds the calls (not a call window mirroring them).
        if (!this.#opened.has(k) && !this.#store.callsMirrored) {
            this.#opened.add(k);
            this.open(k);
        }
    }

    /** Whether camera and screen go together here, as last asked. */
    #both = false;
    /** Whether the backend captures a screen here (`calls status` `screen`: Linux; not Android, Windows or macOS), as last asked. */
    #captures = false;

    /** Whether our screen can be shared from here: what the engine that holds the media says. */
    #canScreen(): boolean {
        return this.#store.state.mediaEngine === 'native' ? this.#captures : this.#store.callEngine.canShareScreen;
    }

    /** Asked as a call goes live: the media backend is there by then, and says what it can. */
    #askBoth(k: string): void {
        const acc = this.#calls.get(k)?.acc ?? '';
        void this.#store.api.callsStatus(acc).then(
            (st) => {
                this.#both = wireBool(st.screen_with_camera);
                this.#captures = wireBool(st.screen);
                const c = this.#calls.get(k);
                const canScreen = this.#canScreen();
                if (c && (c.both !== this.#both || c.canScreen !== canScreen)) this.#set({ ...c, both: this.#both, canScreen });
            },
            () => undefined,
        );
    }

    /** Who speaks: the levels replace the last ones whole (one left out is silent). */
    #levels(k: string, a: Args): void {
        const c = this.#calls.get(k);
        if (!c) return;
        const levels: Record<string, number> = {};
        if (Array.isArray(a.levels)) {
            for (const l of a.levels) {
                if (!l || typeof l !== 'object' || Array.isArray(l)) continue;
                const r = l as Record<string, JsonValue>;
                const level = Number(r.level);
                if (str(r.nick) && Number.isFinite(level)) levels[str(r.nick)] = level;
            }
        }
        const self = Number(a.self);
        this.#set({ ...c, levels, self: Number.isFinite(self) ? self : -1 });
    }

    /**
     * The tiles of a <State>'s participants, with what the events say
     * beside it: each Muji leg's sid, who shares a screen (<ScreenShare>),
     * and in a voice channel the screens we watch (<StreamWatch>; one
     * asked and not up yet is watched with no stream). A participant
     * that shares no more is watched no more.
     */
    #participants(k: string, kind: GridKind, list: JsonValue | undefined): GridParticipant[] {
        const sharing = this.#sharing.get(k);
        const watched = this.#watched.get(k);
        return participantsOf(list, this.#sids.get(k) ?? new Map()).map((p) => {
            const shares = p.sharing || !!sharing?.has(kind === 'muxvoice' ? p.occupantId || p.nick : p.nick);
            // A Muji call's screens come by themselves; a voice channel's and (since libtacky 1.3.0-rc11) a
            // MatrixRTC call's only to whoever watches them (groupcall watch_stream).
            if (kind === 'muji') return { ...p, sharing: shares, watching: false };
            const said = watched?.get(p.occupantId);
            if (!shares && !said) {
                watched?.delete(p.occupantId);
                return { ...p, sharing: false, watching: false, screen: '' };
            }
            const watching = said === undefined ? p.watching || !!p.screen : said !== null;
            return { ...p, sharing: true, watching, screen: watching ? said || p.screen : '' };
        });
    }

    #patchParticipants(k: string): void {
        const c = this.#calls.get(k);
        if (!c) return;
        this.#set({ ...c, participants: this.#participants(k, c.kind, this.#rawParticipants.get(k)) });
    }

    /**
     * The phone's screen kept on while we are in a call, null while it may
     * time out: the messages close an hour after the phone's lock, and libtacky holds
     * that back for a call with legs but not for one through a server
     * (MatrixRTC, a voice channel), which ends with it.
     */
    #screen: (() => void) | null = null;

    #set(c: GridCall): void {
        this.#calls.set(c.key, c);
        if (!this.#screen) {
            this.#screen = holdScreenOn();
            tellInCall(true);
        }
        this.changed();
    }

    #drop(k: string): void {
        // A screen picked for this call and not yet taken (<MediaAddScreen> never came) stops capturing with it.
        const acc = this.#calls.get(k)?.acc;
        if (acc !== undefined && this.#calls.get(k)?.kind !== 'muji') this.#store.callEngine.dropScreen(acc);
        this.#sids.delete(k);
        this.#refused.delete(k);
        this.#legPreview.delete(k);
        this.#opened.delete(k);
        this.#elsewhere.delete(k);
        this.#awayCameras.delete(k);
        this.#saidCamera.delete(k);
        this.#own.delete(k);
        this.#byGain.delete(k);
        this.#rawParticipants.delete(k);
        this.#watched.delete(k);
        this.#sharing.delete(k);
        this.#cameUp.delete(k);
        if (!this.#calls.delete(k)) return;
        if (!this.#calls.size) {
            this.#screen?.();
            this.#screen = null;
            tellInCall(false);
            if (this.#store.state.mediaEngine === 'native') endMute(this.#store);
            else this.#store.callEngine.setLegsMuted(false);
        }
        this.changed();
    }

    /** The native microphone's gain is at 0 (call-devices.ts), whatever libtacky says of the call's own mute. */
    #silent = false;

    /** The gain went to 0 or came back, by the slider or another window's Mute too: every call's button says so. */
    micMuted(muted: boolean): void {
        this.#silent = muted;
        for (const c of [...this.#calls.values()]) {
            const now = muted || this.#ownMute(c.key);
            if (c.muted !== now) this.#set({ ...c, muted: now });
            this.#followGain(c.key);
        }
    }

    /**
     * The calls muted in libtacky because the gain is at 0, not by their own
     * Mute: what the button shows is told with `groupcall set_mute`, for
     * the others to see, and taken back as the gain returns.
     */
    #byGain = new Set<string>();

    #followGain(k: string): void {
        const c = this.#calls.get(k);
        if (!c || !this.canSetMute) return;
        const on = this.#silent;
        if (on === this.#byGain.has(k)) return;
        if (on) this.#byGain.add(k);
        else this.#byGain.delete(k);
        // Muted by its own Mute (or a moderator's) as well: that stands.
        if (this.#ownMute(k)) {
            if (on) this.#byGain.delete(k);
            return;
        }
        this.#store.backend.request('groupcall', 'set_mute', { acc: c.acc, jid: c.jid, enabled: on }).catch(() => {
            const now = this.#calls.get(k);
            if (on || !now || this.#byGain.has(k)) return;
            // Not unmuted: silent still, and shown so.
            this.#own.set(k, true);
            this.#set({ ...now, muted: true });
        });
    }

    /** Per call: muted by its own Mute (libtacky's word of a voice channel), the gain aside. */
    #own = new Map<string, boolean>();

    #ownMute(k: string, said?: boolean): boolean {
        if (said !== undefined) this.#own.set(k, said);
        return this.#own.get(k) ?? false;
    }

    /** The keys of the calls we are in. */
    keys(): string[] {
        return [...this.#calls.keys()];
    }

    /** The call by its key, null when we are in none there. */
    call(key: string): GridCall | null {
        return this.#calls.get(key) ?? null;
    }

    /** The call of a chat or room we are in, null for none. */
    callOf(acc: string, jid: string): GridCall | null {
        const k = gridKey(acc, jid);
        const c = this.#calls.get(k);
        if (c) return c;
        const room = roomOf(jid).toLowerCase();
        for (const x of this.#calls.values()) if (x.acc === acc && roomOf(x.chat).toLowerCase() === room) return x;
        return null;
    }

    /** Our self-view's frame stream: the call-wide one, else a leg's. */
    previewOf(c: GridCall): string {
        return c.preview || this.#legPreview.get(c.key) || '';
    }

    /**
     * A call whose screen a page draws itself (the guest's shell,
     * views/guest.ts): its sheet is never brought up when it comes.
     */
    drawnElsewhere(key: string): void {
        this.#opened.add(key);
        this.#elsewhere.add(key);
    }

    /** Whether a page draws the call itself (`drawnElsewhere`), so nothing else should. */
    isDrawnElsewhere(key: string): boolean {
        return this.#elsewhere.has(key);
    }

    /**
     * A call whose put-aside bar a view draws in its own place (a MUX room's
     * channels on a desk, views/chat-list.ts: Discord's "Voice connected"
     * over the channels; the space panel, views/mux-space.ts): the dock
     * draws no second one. Counted by holder, so one view letting go leaves
     * the call held by another (RVK-3).
     */
    holdBar(key: string, held: boolean): void {
        const n = this.#barHeld.get(key) ?? 0;
        if (!held && !n) return;
        const now = held ? n + 1 : n - 1;
        if (now) this.#barHeld.set(key, now);
        else this.#barHeld.delete(key);
        if (!n || !now) this.changed();
    }

    /** Whether a view draws the call's bar itself (`holdBar`). */
    barHeld(key: string): boolean {
        return this.#barHeld.has(key);
    }

    #barHeld = new Map<string, number>();

    /**
     * Where a call's screen goes instead of its sheet when a shell draws it
     * in its main pane (state/voice-place.ts): true when it took the call.
     */
    inPlace: ((key: string) => boolean) | null = null;

    /** Bring the call's screen up (the dialog `groupcall`, or in place: `inPlace`). */
    open(key: string): void {
        if (!this.#calls.has(key) || this.inPlace?.(key)) return;
        this.#store.ui.open('groupcall', { key });
    }

    /**
     * Our microphone off or on: the backend's gain where it holds it, the
     * page's tracks where the page does. The call is told by `groupcall
     * set_mute` where libtacky has it (every Muji leg and a MatrixRTC
     * call's server); before that each Muji leg is told by `calls set_mute`
     * and a MatrixRTC call only hears silence.
     */
    toggleMute(key: string): void {
        const c = this.#calls.get(key);
        if (!c) return;
        const muted = !c.muted;
        this.#own.set(key, muted);
        this.#byGain.delete(key);
        this.#set({ ...c, muted });
        if (this.#store.state.mediaEngine === 'native') callDevices(this.#store).setMuted('capture', muted);
        else this.#store.callEngine.setLegsMuted(muted);
        if (this.canSetMute) {
            this.#store.backend.request('groupcall', 'set_mute', { acc: c.acc, jid: c.jid, enabled: muted }).catch((err) => {
                // A voice channel refuses our unmute while a moderator's mute holds: off again, and said.
                if (c.kind !== 'muxvoice') return;
                const now = this.#calls.get(key);
                this.#own.set(key, !muted);
                if (now) this.#set({ ...now, muted: !muted });
                if (this.#store.state.mediaEngine === 'native') callDevices(this.#store).setMuted('capture', !muted);
                else this.#store.callEngine.setLegsMuted(!muted);
                this.#store.ui.toast(c.voice?.server_mute ? t('A moderator muted you') : errorText(err), 4000);
            });
            return;
        }
        for (const p of c.participants) if (p.sid) this.#store.api.callsSetMute(c.acc, p.sid, 'audio', muted).catch(() => undefined);
    }

    /** Our camera off or on in every leg (`groupcall set_video`), on a call joined with video. */
    async toggleCamera(key: string): Promise<void> {
        const c = this.#calls.get(key);
        // A MatrixRTC call joined for audio takes the camera too (its
        // publisher gains a video line); a Muji call's legs cannot.
        if (!c || (!c.video && c.kind === 'muji')) return;
        if (!c.camera && this.#askCamera && !(await this.#cameraAllowed())) return;
        await this.#setCamera(key, !c.camera);
    }

    async #setCamera(key: string, on: boolean): Promise<void> {
        const c = this.#calls.get(key);
        if (!c || c.camera === on) return;
        this.#set({ ...c, camera: on, video: c.video || on });
        if (this.#store.state.mediaEngine !== 'native') this.#store.callEngine.setLegsCamera(on);
        try {
            await this.#store.api.wire.groupcall.set_video({ acc: c.acc, jid: c.jid, on });
        } catch (err) {
            const now = this.#calls.get(key);
            if (now) this.#set({ ...now, camera: !on });
            this.#store.ui.toast(t('Camera failed: {why}', { why: errorText(err) }), 4000);
        }
    }

    /** How the camera is asked for before it goes on (the Android shell's dialog); null where the system asks by itself. */
    #askCamera: (() => Promise<boolean>) | null = null;

    useCameraPermission(fn: () => Promise<boolean>): void {
        this.#askCamera = fn;
    }

    /** The camera allowed, or a refusal said. */
    async #cameraAllowed(): Promise<boolean> {
        const ok = await (this.#askCamera?.() ?? Promise.resolve(true)).catch(() => false);
        if (!ok) this.#store.ui.toast(mediaErrorText({ name: 'NotAllowedError' }, true), 4000);
        return ok;
    }

    /** Per call: our camera as libtacky's last <State> had it. */
    #saidCamera = new Map<string, boolean>();

    /** The calls whose camera `setAway` turned off. */
    #awayCameras = new Set<string>();

    /**
     * The Android app went out of sight or came back: our camera off in the
     * calls that send it, and on again, opened afresh, as a one-to-one
     * call's (Calls.setAway, #211). One turned off by hand stays off; a
     * screen sent in the camera's place is left alone.
     */
    setAway(away: boolean): void {
        if (away) {
            if (this.#store.state.mediaEngine !== 'native') return;
            for (const c of [...this.#calls.values()]) {
                if (!c.camera || (c.screen && !c.both)) continue;
                this.#awayCameras.add(c.key);
                void this.#setCamera(c.key, false);
            }
            return;
        }
        const keys = [...this.#awayCameras].filter((k) => this.#calls.get(k)?.camera === false);
        this.#awayCameras.clear();
        if (keys.length) void this.#camerasBack(keys);
    }

    async #camerasBack(keys: string[]): Promise<void> {
        if (!(await this.#cameraAllowed())) return;
        await Promise.all(keys.map((k) => this.#setCamera(k, true)));
        try {
            const id = await this.#store.api.videoGetPreferredCamera();
            this.#store.api.videoSetPreferredCamera(typeof id === 'string' ? id : '');
        } catch {
            // The camera on again as it was.
        }
    }

    /** The calls `acc` is in already, for a page that starts in the middle of one (state/group-call-shell.ts). */
    async read(acc: string): Promise<void> {
        const calls = await this.#store.api.wire.groupcall.get<JsonValue>({ acc }).catch(() => null);
        if (!Array.isArray(calls)) return;
        for (const c of calls) {
            if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
            const phase = str(c.phase);
            if ((phase === 'joining' || phase === 'live') && !this.#calls.has(gridKey(acc, str(c.jid)))) this.#state(acc, c);
        }
    }

    async #cameraFailed(acc: string, why: string): Promise<void> {
        const c = [...this.#calls.values()].find((x) => x.acc === acc && x.camera);
        if (!c) return;
        this.#set({ ...c, camera: false });
        this.#store.ui.toast(t('Camera failed: {why}', { why }), 4000);
        await this.#store.api.wire.groupcall.set_video({ acc: c.acc, jid: c.jid, on: false }).catch(() => undefined);
    }

    /**
     * Our screen shared or not (`groupcall set_screen_share`), an SFU
     * call's. Where the page holds the media the screen is picked first,
     * inside the click (getDisplayMedia wants it): the picker closed shares
     * nothing, and libtacky's `<MediaAddScreen>` takes the picked screen.
     */
    async toggleScreen(key: string): Promise<void> {
        const c = this.#calls.get(key);
        if (!c || c.kind === 'muji') return;
        const on = !c.screen;
        const page = on && this.#store.state.mediaEngine !== 'native';
        // The picked screen's sound goes with it where the browser gave one (a tab's, the system's).
        let audio = false;
        if (page) {
            try {
                audio = await this.#store.callEngine.pickScreen(c.acc);
            } catch (err) {
                const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
                if (name !== 'NotAllowedError' && name !== 'AbortError') this.#store.ui.toast(t('Could not share the screen: {why}', { why: errorText(err) }), 4000);
                return;
            }
        }
        const now0 = this.#calls.get(key);
        if (!now0) {
            if (page) this.#store.callEngine.dropScreen(c.acc);
            return;
        }
        this.#set({ ...now0, screen: on });
        // The native engine's picker comes up over the call's window.
        const parent = on && !page ? await this.#store.callEngine.screenParent(key) : '';
        try {
            await this.#store.backend.request('groupcall', 'set_screen_share', { acc: c.acc, jid: c.jid, enabled: on, ...(parent ? { parent_window: parent } : {}), ...(audio ? { audio: true } : {}) });
        } catch (err) {
            if (page) this.#store.callEngine.dropScreen(c.acc);
            const now = this.#calls.get(key);
            if (now) this.#set({ ...now, screen: !on });
            this.#store.ui.toast(t('Could not share the screen: {why}', { why: errorText(err) }), 4000);
        }
    }

    /** The page's screen for an SFU call ended (stopped from the browser, refused): the share off at libtacky, and why said. */
    async #screenEnded(acc: string, why: string): Promise<void> {
        const c = [...this.#calls.values()].find((x) => x.acc === acc && x.kind !== 'muji' && x.screen);
        if (!c) return;
        this.#set({ ...c, screen: false });
        if (why) this.#store.ui.toast(t('Could not share the screen: {why}', { why }), 4000);
        await this.#store.backend.request('groupcall', 'set_screen_share', { acc: c.acc, jid: c.jid, enabled: false }).catch(() => undefined);
    }

    /**
     * A voice channel's call: watch a participant's shared screen, or stop
     * (`groupcall watch_stream`). Watched at once with no picture; the
     * screen's stream comes with `<StreamWatch>`. A refusal undoes it and
     * is said (`not-sharing`: their share already ended). The sharer is
     * named by their occupant id, exact where two members share a nick.
     */
    async watchStream(key: string, occupantId: string, on: boolean): Promise<void> {
        const c = this.#calls.get(key);
        if (!c || c.kind === 'muji' || !occupantId) return;
        const m = this.#watched.get(key) ?? new Map<string, string | null>();
        this.#watched.set(key, m);
        const before = m.get(occupantId);
        if (on) {
            if (typeof before === 'string') return;
            m.set(occupantId, '');
        } else m.set(occupantId, null);
        this.#patchParticipants(key);
        try {
            await this.#store.api.wire.groupcall.watch_stream({ acc: c.acc, jid: c.jid, occupant_id: occupantId, enabled: on });
        } catch (err) {
            const now = this.#watched.get(key);
            if (now) {
                if (before === undefined) now.delete(occupantId);
                else now.set(occupantId, before);
                this.#patchParticipants(key);
            }
            const over = refusedAs(err, { code: /^TACKY GROUPCALL NOT_SHARING$/, text: /not-sharing/ });
            this.#store.ui.toast(over ? t('No longer sharing') : reason(err), 4000);
        }
    }

    /**
     * Hear nobody, or hear them again. Deafened we are muted too, as Discord
     * has it: libtacky's set_deafen turns the microphone off with it and
     * puts it back as it was before (left off when we had muted it).
     */
    async toggleDeafen(key: string): Promise<void> {
        const c = this.#calls.get(key);
        if (!c || c.kind === 'muji') return;
        if (c.kind === 'matrixrtc') {
            // libtacky mutes us with it and puts the microphone back as it was (groupcall set_deafen, 1.3.0-rc11).
            const on = !c.deafened;
            this.#set({ ...c, deafened: on });
            try {
                await this.#store.api.wire.groupcall.set_deafen({ acc: c.acc, jid: c.jid, enabled: on });
            } catch (err) {
                const now = this.#calls.get(key);
                if (now) this.#set({ ...now, deafened: !on });
                this.#store.ui.toast(errorText(err), 4000);
            }
            return;
        }
        // libtacky mutes us with it, and puts the microphone back as it was, in a channel a moderator moved us to as well.
        const on = !c.voice?.self_deaf;
        this.#set({ ...c, voice: c.voice ? { ...c.voice, self_deaf: on } : null });
        if (on) this.#mic(key, true);
        if (!(await muxVoice(this.#store).setDeafen(c.acc, c.jid, on))) {
            const now = this.#calls.get(key);
            if (now?.voice) this.#set({ ...now, voice: { ...now.voice, self_deaf: !on } });
            if (on) this.#mic(key, c.muted);
        }
    }

    /** A voice channel's microphone drawn, and on the page's own track, ahead of libtacky's <State>. */
    #mic(key: string, muted: boolean): void {
        const c = this.#calls.get(key);
        if (!c) return;
        this.#own.set(key, muted);
        this.#set({ ...c, muted: this.#silent || muted });
        if (this.#store.state.mediaEngine !== 'native') this.#store.callEngine.setLegsMuted(muted);
    }

    /**
     * A MatrixRTC call: mute one member for ourselves alone ("mute for me"),
     * or hear them again (groupcall set_listen by their occupant id,
     * libtacky 1.3.0-rc11); nobody is told. A voice channel's is
     * MuxVoice.setMutedForMe.
     */
    async setMutedForMe(key: string, occupantId: string, muted: boolean): Promise<void> {
        const c = this.#calls.get(key);
        if (!c || c.kind !== 'matrixrtc' || !occupantId) return;
        const was = c.listenOff ?? [];
        if (was.includes(occupantId) === muted) return;
        this.#set({ ...c, listenOff: muted ? [...was, occupantId] : was.filter((x) => x !== occupantId) });
        try {
            await this.#store.api.wire.groupcall.set_listen({ acc: c.acc, jid: c.jid, occupant_id: occupantId, enabled: !muted });
        } catch (err) {
            const now = this.#calls.get(key);
            if (now) this.#set({ ...now, listenOff: was });
            this.#store.ui.toast(errorText(err), 4000);
        }
    }

    /** A voice channel's call on a stage: raise our hand, or lower it. */
    async toggleHand(key: string): Promise<void> {
        const c = this.#calls.get(key);
        if (!c || c.kind !== 'muxvoice') return;
        const on = !c.voice?.hand;
        if (c.voice) this.#set({ ...c, voice: { ...c.voice, hand: on } });
        if (!(await muxVoice(this.#store).setHand(c.acc, c.jid, on))) {
            const now = this.#calls.get(key);
            if (now?.voice) this.#set({ ...now, voice: { ...now.voice, hand: !on } });
        }
    }

    /** Leave the call. */
    async leave(key: string): Promise<void> {
        const c = this.#calls.get(key);
        if (c) await leaveGroupCall(this.#store, c.acc, c.jid);
    }
}

export function groupCallGrid(store: Store): GroupCallGrid {
    return store.feature('group-call-grid', (s) => new GroupCallGrid(s));
}

// A call's first <State> before any view looked is not lost.
onStoreOpen((store) => void groupCallGrid(store));
