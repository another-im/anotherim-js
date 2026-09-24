import type { JsonValue } from '../protocol/frames.js';
import type { Calls, GroupMediaEvent } from './calls.js';
import { Observable } from './observable.js';
import { reason } from './reason.js';
import { roomOf } from './chat-actions.js';
import type { Store } from './store.js';
import { t, tn } from '../i18n/index.js';

/**
 * Group calls and voice channels (GROUPCALLS.md §2.3, §3.1): one entry per
 * room with a live voice session, on the `groupcall` module.
 *
 * The backend keeps the mesh -- one Jingle session per peer, the XEP-0272
 * marker, the MUC3 voice IQs -- and tells this side only what a view draws:
 * the room's session state, who is in it and how each of them stands
 * (`<Session>`, `<Participants>`, `<Security>`), and each peer's video as it
 * comes and goes (`<VideoTrack>`, `<VideoEnded>`, `<VideoCapped>`). Every
 * verb is the module's: `join` is a request so the refusal reaches the room
 * that asked (`anonymous-room`, `full`, `refused`, `media`), the other three
 * are notifies.
 *
 * The media is the 1:1 engine's (`calls.ts`): with the `remote` backend a
 * pair's peer connection lives behind the same four `<Media*>` events, which
 * for a pair carry `room` and `participant` beside the `sid`
 * (media_remote.tcl), and the engine hands what the pair yields -- their
 * stream, our camera, the pair's close -- to `onGroupMedia`, which this
 * controller files under the room and the tile. `<VideoTrack>` and
 * `<VideoPreview>` are the module's word that video is there (with the
 * stream descriptor the native backends name); the browser stream itself
 * arrives through the engine. Mute and the camera are the pairs' tracks on
 * this side (`Calls.setGroupTracks`), as they are the one call's tracks in
 * a 1:1, beside the module's `setMuted`/`setVideo`.
 */

export type GroupCallState = 'none' | 'available' | 'joining' | 'active' | 'ended';

export interface GroupParticipant {
    /** Full JID in a non-anonymous room; what `<VideoTrack>` names. */
    jid: string;
    nick: string;
    id: string;
    state: 'connecting' | 'active' | 'failed' | (string & {});
    security: 'dtls' | 'omemo' | 'none' | (string & {});
    /** Whether they send video (from the list, or a `<VideoTrack>`). */
    video: boolean;
    /** The stream descriptor `<VideoTrack>` carried, if any: `name`, `id`, and possibly `mid`, `direction`. */
    track: Record<string, string> | null;
    /** Their video as a browser stream, once the media pipe hands one over; null until then. */
    stream: MediaStream | null;
    /** The module's `<Warning>` for this pair, informational; '' when none. */
    warning: string;
}

export interface GroupCall {
    acc: string;
    /** The room's bare JID. */
    jid: string;
    state: GroupCallState;
    /** `mesh` today; a later server may answer `sfu` (GROUPCALLS.md §2.1). */
    mode: string;
    /** How many are in the session, as the backend counts them (including us while we are in). */
    participants: number;
    /** Our own camera is offered. */
    video: boolean;
    /** Our own microphone. */
    muted: boolean;
    /** Milliseconds since the epoch, once we are in; 0 otherwise. */
    startedAt: number;
    /** Who started the session, when the backend said. */
    by: string;
    /** The participant list, ours excluded, as `groupcall participants` orders it. */
    list: GroupParticipant[];
    /**
     * Why our video is not sent: `participants` (a fifth is in, the module
     * switched the sender off), `backend` (this media backend cannot send
     * video in a mesh), '' while it is or could be.
     */
    capped: '' | 'participants' | 'backend' | (string & {});
    /** `<VideoPreview>` came: the module says our camera is on for this session. */
    preview: boolean;
    /** Our camera as a browser stream (the remote backend), for the own tile; null otherwise. */
    localStream: MediaStream | null;
    /** The newest refusal or `<Failed>`, in the backend's words; '' when none. */
    error: string;
    /** The ring for this session was dismissed with Ignore. */
    ignored: boolean;
}

// -- the pure rules (GROUPCALLS.md §2.4, §3.1) ----------------------------

/**
 * Whether the header offers a group call: a MUC3 channel whose members'
 * real JIDs are visible, or a XEP-0045 room known to be non-anonymous. The
 * mesh needs full JIDs, so a semi-anonymous room gets no button at all
 * rather than a `<Failed anonymous-room>`. `callable` stays the 1:1 flag.
 */
export function groupCallable(kind: string | undefined, anonymity: string | undefined, nonAnonymousRoom: boolean): boolean {
    if (kind === 'muc3') return anonymity === 'none';
    if (kind === 'muc') return nonAnonymousRoom === true;
    return false;
}

/**
 * Whether a session moving to `available` rings like a 1:1 call: only in a
 * text channel or room small enough that voice there is a call between a
 * few people (at most five members, and the count known). A voice channel,
 * a larger room, or one whose size is unknown (0) gets the banner and a
 * notification and no ring.
 */
export function ringsForVoice(voiceKind: string | undefined, memberCount: number): boolean {
    if (voiceKind === 'voice') return false;
    return memberCount > 0 && memberCount <= 5;
}

/**
 * How the group call view lays its tiles out, `n` counting ourselves: two
 * large tiles for a pair, a grid for three or four, and a list without video
 * from five on (the cap of GROUPCALLS.md §2.1: the module drops its video
 * sender there too).
 */
export function tileLayout(n: number): 'large' | 'grid' | 'list' {
    if (n <= 2) return 'large';
    if (n <= 4) return 'grid';
    return 'list';
}

/**
 * The chat-list row's voice line: "N in voice" while someone is; for a
 * quiet voice channel its kind, for a quiet text channel nothing.
 */
export function voiceRowText(n: number, voiceKind: string | undefined = 'text'): string {
    if (n > 0) return tn('{n} in voice', '{n} in voice', n);
    return voiceKind === 'voice' ? t('Voice channel') : '';
}

/** What the notification for a session someone else started says. */
export function voiceAlertText(name: string, n: number): { title: string; body: string } {
    return { title: t('Voice in {name}', { name }), body: voiceRowText(n, 'text') || t('Voice started') };
}

/** The room's chat-list entry fields the backend adds (`voice`, `voice_count`), read defensively. */
export function voiceOf(entry: { voice?: unknown; voice_count?: unknown } | null | undefined): { kind: 'text' | 'voice'; count: number } {
    const kind = entry?.voice === 'voice' ? 'voice' : 'text';
    const count = Number(entry?.voice_count ?? 0) || 0;
    return { kind, count };
}

// -- reading the wire ------------------------------------------------------

const str = (v: unknown, d = '') => (v === undefined || v === null ? d : String(v));
const bool = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);

export function readParticipant(v: unknown): GroupParticipant | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const d = v as Record<string, unknown>;
    const jid = str(d.jid);
    if (!jid && !d.id) return null;
    return {
        jid,
        nick: str(d.nick),
        id: str(d.id),
        state: str(d.state, 'connecting'),
        security: str(d.security, 'none'),
        video: bool(d.video),
        track: null,
        stream: null,
        warning: '',
    };
}

export function readParticipants(v: unknown): GroupParticipant[] {
    return (Array.isArray(v) ? v : []).map(readParticipant).filter((p): p is GroupParticipant => !!p);
}

/**
 * The stream descriptor a `<VideoTrack>` carries: the `stream` map the 1:1
 * `<VideoTrack>` has (`name`, `id`, ...), or -- defensively, and noted in
 * the contract -- `name`/`id` inline on the event when `stream` is absent.
 */
export function readTrack(args: Record<string, unknown>): Record<string, string> {
    const s = args.stream;
    const out: Record<string, string> = {};
    if (s && typeof s === 'object' && !Array.isArray(s)) {
        for (const [k, v] of Object.entries(s as Record<string, unknown>)) if (v !== undefined && v !== null) out[k] = String(v);
        return out;
    }
    for (const k of ['name', 'id', 'mid', 'direction']) if (args[k] !== undefined && args[k] !== null) out[k] = String(args[k]);
    return out;
}

function blank(acc: string, jid: string): GroupCall {
    return {
        acc,
        jid,
        state: 'none',
        mode: '',
        participants: 0,
        video: false,
        muted: false,
        startedAt: 0,
        by: '',
        list: [],
        capped: '',
        preview: false,
        localStream: null,
        error: '',
        ignored: false,
    };
}

/** A session we are in, or on the way in. */
export function inSession(c: GroupCall | undefined): boolean {
    return c?.state === 'joining' || c?.state === 'active';
}

// -- the controller --------------------------------------------------------

export class GroupCalls extends Observable {
    #store: Store;
    /** The 1:1 engine, whose peer connections a group pair's are (the store's; a test hands one with fakes). */
    #engine: Calls;
    #entries = new Map<string, GroupCall>();
    /** A room whose session moved to `available` since we last looked; the notifier and the ring read it. */
    onAvailable: (c: GroupCall) => void = () => {};
    /** A session is over, or we are in it: whatever was raised for it comes down. */
    onSettled: (acc: string, jid: string) => void = () => {};
    /** A `<Failed>` or a refused join, for a toast; the entry keeps the text too. */
    onFailed: (acc: string, jid: string, text: string) => void = () => {};

    constructor(store: Store, engine: Calls = store.callEngine) {
        super();
        this.#store = store;
        this.#engine = engine;
        store.backend.on('groupcall', null, (args, _module, name) => this.handle(name, args as Record<string, unknown>));
        store.onConnected((acc) => void this.reconcile(acc));
        engine.onGroupMedia = (e) => this.media(e);
    }

    /** A pair's media from the engine (`Calls.onGroupMedia`): filed under the room and the tile. */
    media(e: GroupMediaEvent): void {
        const room = roomOf(e.room);
        if (!e.acc || !room) return;
        switch (e.kind) {
            case 'remote':
                this.#patchParticipant(e.acc, room, e.participant, (p) => ({ ...p, stream: e.stream, video: p.video || hasVideo(e.stream) }));
                return;
            case 'local':
                this.#patch(e.acc, room, (c) => ({ ...c, localStream: e.stream }));
                return;
            case 'closed':
                if (e.participant && this.get(e.acc, room)?.list.some((p) => p.jid === e.participant)) {
                    this.#patchParticipant(e.acc, room, e.participant, (p) => ({ ...p, stream: null }));
                }
                return;
        }
    }

    // -- reading ---------------------------------------------------------

    get(acc: string, jid: string): GroupCall | undefined {
        return this.#entries.get(this.#key(acc, roomOf(jid)));
    }

    all(): GroupCall[] {
        return [...this.#entries.values()];
    }

    /** The sessions this account is in or joining, oldest first. */
    mine(acc: string): GroupCall[] {
        return this.all().filter((c) => c.acc === acc && inSession(c));
    }

    /** The sessions that should be ringing: `available`, small enough per the rule, not ignored. */
    ringing(memberCount: (acc: string, jid: string) => number, voiceKind: (acc: string, jid: string) => string): GroupCall[] {
        return this.all().filter(
            (c) => c.state === 'available' && !c.ignored && ringsForVoice(voiceKind(c.acc, c.jid), memberCount(c.acc, c.jid)),
        );
    }

    // -- what the user does -----------------------------------------------

    /**
     * Start or join the room's session. A request: the refusal is the error
     * reply, kept on the entry (`error`) and handed to `onFailed`, so the
     * chat that asked can say so. Resolves to '' on success, else the text.
     */
    async join(acc: string, jid: string, video = false): Promise<string> {
        const room = roomOf(jid);
        if (!acc || !room) return 'no room';
        this.#patch(acc, room, (c) => ({ ...c, error: '', ignored: false, video: c.video || video }));
        try {
            await this.#store.backend.request('groupcall', 'join', { acc, jid: room, ...(video ? { video: 1 } : {}) });
            // `<Session joining>` has usually arrived by now; a backend that
            // answers before it emits still gets a view to open.
            this.#patch(acc, room, (c) => (inSession(c) ? c : { ...c, state: 'joining' }));
            return '';
        } catch (err) {
            const why = reason(err) || t('The voice session could not be joined.');
            this.#patch(acc, room, (c) => ({ ...c, error: why }));
            this.onFailed(acc, room, why);
            return why;
        }
    }

    /**
     * Leave. A notify; the entry is cleared here as `CallsModel::hangup`
     * ends its card, since the backend's `<Session>` for a room it has
     * already forgotten may never come. The next `<Session available>` --
     * the others are still in -- puts the room back.
     */
    leave(acc: string, jid: string): void {
        const room = roomOf(jid);
        const c = this.get(acc, room);
        if (!c) return;
        this.#store.backend.notify('groupcall', 'leave', { acc, jid: room });
        this.#drop(acc, room);
    }

    setVideo(acc: string, jid: string, on: boolean): void {
        const room = roomOf(jid);
        if (!this.get(acc, room)) return;
        this.#store.backend.notify('groupcall', 'setVideo', { acc, jid: room, value: on ? 1 : 0 });
        this.#patch(acc, room, (c) => ({ ...c, video: on, capped: on && c.capped === 'participants' ? '' : c.capped }));
        this.#tracks(acc, room);
    }

    /** The microphone; the module's, not a track's, since the media is its. */
    setMuted(acc: string, jid: string, on: boolean): void {
        const room = roomOf(jid);
        if (!this.get(acc, room)) return;
        this.#store.backend.notify('groupcall', 'setMuted', { acc, jid: room, value: on ? 1 : 0 });
        this.#patch(acc, room, (c) => ({ ...c, muted: on }));
        this.#tracks(acc, room);
    }

    /** The pairs' tracks on this side follow the room's mute and camera (a no-op with the native engine). */
    #tracks(acc: string, room: string): void {
        const c = this.get(acc, room);
        if (c) this.#engine.setGroupTracks(acc, room, { muted: c.muted, cameraOff: !c.video });
    }

    /** The ring's Ignore: the banner stays, the dialog goes until the session changes. */
    ignore(acc: string, jid: string): void {
        const room = roomOf(jid);
        if (!this.get(acc, room)) return;
        this.#patch(acc, room, (c) => ({ ...c, ignored: true }));
        this.onSettled(acc, room);
    }

    /**
     * What the backend has after a reload or a reconnect: `groupcall list`
     * for the rooms with a live session, then `participants` for each we
     * are in -- as the 1:1 model re-seeds from `calls list`. A room the list
     * no longer names is dropped.
     */
    async reconcile(acc: string): Promise<void> {
        if (!acc) return;
        let rows: unknown;
        try {
            rows = await this.#store.backend.request<unknown>('groupcall', 'list', { acc });
        } catch {
            // An older backend without the module: nothing to reconcile.
            return;
        }
        const seen = new Set<string>();
        for (const row of Array.isArray(rows) ? rows : []) {
            if (!row || typeof row !== 'object') continue;
            const d = row as Record<string, unknown>;
            const jid = roomOf(str(d.jid));
            if (!jid) continue;
            seen.add(this.#key(acc, jid));
            const state = str(d.state, 'available') as GroupCallState;
            this.#patch(acc, jid, (c) => ({
                ...c,
                state: state === 'none' || state === 'ended' ? 'none' : state,
                mode: str(d.mode, c.mode),
                participants: num(d.participants),
                video: bool(d.video),
                muted: bool(d.muted),
                startedAt: inSession({ ...c, state }) ? c.startedAt || stampOf(d.started_ts) : 0,
            }));
        }
        for (const c of this.all()) {
            if (c.acc === acc && !seen.has(this.#key(acc, c.jid))) this.#drop(acc, c.jid);
        }
        for (const c of this.mine(acc)) void this.loadParticipants(acc, c.jid);
    }

    async loadParticipants(acc: string, jid: string): Promise<void> {
        const room = roomOf(jid);
        try {
            const rows = await this.#store.backend.request<unknown>('groupcall', 'participants', { acc, jid: room });
            if (this.get(acc, room)) this.#setList(acc, room, readParticipants(rows));
        } catch {
            // The list stays as the events left it.
        }
    }

    // -- what the backend says --------------------------------------------

    /** One `groupcall <Name>` event. Unknown names are ignored. */
    handle(name: string, args: Record<string, unknown>): void {
        const acc = str(args.acc);
        const jid = roomOf(str(args.jid));
        if (!acc || !jid) return;
        switch (name) {
            case 'Session': {
                const state = str(args.state, 'none') as GroupCallState;
                const was = this.get(acc, jid);
                if (state === 'none' || state === 'ended') {
                    if (was) {
                        this.#drop(acc, jid);
                        this.onSettled(acc, jid);
                    }
                    return;
                }
                this.#patch(acc, jid, (c) => ({
                    ...c,
                    state,
                    participants: num(args.participants),
                    by: str(args.by) || c.by,
                    mode: str(args.mode, c.mode),
                    startedAt: state === 'active' ? c.startedAt || Date.now() : state === 'joining' ? c.startedAt : 0,
                    // Out of the session: nothing of ours is left in it.
                    ...(state === 'available' ? { list: [], video: false, capped: '', preview: false, localStream: null, startedAt: 0 } : {}),
                    // A fresh `available` is a fresh ring; one repeated (the count moved) is not.
                    ignored: state === 'available' && was?.state === 'available' ? c.ignored : false,
                }));
                if (state === 'available' && was?.state !== 'available') this.onAvailable(this.get(acc, jid)!);
                if (state === 'joining' || state === 'active') this.onSettled(acc, jid);
                return;
            }
            case 'Participants':
                this.#setList(acc, jid, readParticipants(args.participants));
                return;
            case 'Failed': {
                const why = str(args.reason) || 'failed';
                this.#patch(acc, jid, (c) => ({ ...c, error: why, ...(c.state === 'joining' ? { state: 'none' as const } : {}) }));
                const c = this.get(acc, jid);
                if (c && c.state === 'none' && !c.participants) this.#drop(acc, jid, true);
                this.onFailed(acc, jid, why);
                return;
            }
            case 'VideoTrack': {
                const who = str(args.participant);
                const track = readTrack(args);
                const stream = args.stream instanceof Object && typeof (args.stream as MediaStream).getTracks === 'function' ? (args.stream as MediaStream) : null;
                this.#patchParticipant(acc, jid, who, (p) => ({ ...p, video: true, track, stream: stream ?? p.stream }));
                return;
            }
            case 'VideoEnded':
                this.#patchParticipant(acc, jid, str(args.participant), (p) => ({ ...p, video: false, track: null, stream: null }));
                return;
            case 'VideoPreview':
                // Our own camera, once per session; the stream itself is the engine's (`media`).
                this.#patch(acc, jid, (c) => ({ ...c, preview: true, video: true }));
                return;
            case 'VideoCapped':
                this.#patch(acc, jid, (c) => ({ ...c, video: false, preview: false, capped: str(args.reason, 'participants') }));
                return;
            case 'Security':
                this.#patchParticipant(acc, jid, str(args.participant), (p) => ({ ...p, security: str(args.level, p.security) }));
                return;
            case 'Warning':
                this.#patchParticipant(acc, jid, str(args.participant), (p) => ({ ...p, warning: str(args.reason) }));
                return;
            default:
                return;
        }
    }

    // -- state -------------------------------------------------------------

    #key(acc: string, jid: string): string {
        return `${acc}\n${jid}`;
    }

    #patch(acc: string, jid: string, fn: (c: GroupCall) => GroupCall): void {
        const key = this.#key(acc, jid);
        const c = this.#entries.get(key) ?? blank(acc, jid);
        const next = fn(c);
        if (next === c && this.#entries.has(key)) return;
        this.#entries.set(key, next);
        this.changed();
    }

    /** A new list keeps the video a `<VideoTrack>` already brought for a participant still listed. */
    #setList(acc: string, jid: string, list: GroupParticipant[]): void {
        this.#patch(acc, jid, (c) => ({
            ...c,
            list: list.map((p) => {
                const old = c.list.find((x) => (p.jid && x.jid === p.jid) || (p.id && x.id === p.id));
                return old ? { ...p, track: old.track, stream: old.stream, warning: old.warning, video: p.video || hasVideo(old.stream) } : p;
            }),
        }));
    }

    #patchParticipant(acc: string, jid: string, who: string, fn: (p: GroupParticipant) => GroupParticipant): void {
        if (!who) return;
        this.#patch(acc, jid, (c) => {
            const i = c.list.findIndex((p) => p.jid === who || p.id === who);
            if (i < 0) {
                // A track before the list names them: a row of their own until it does.
                const fresh = fn({ jid: who, nick: '', id: '', state: 'connecting', security: 'none', video: false, track: null, stream: null, warning: '' });
                return { ...c, list: [...c.list, fresh] };
            }
            const list = [...c.list];
            list[i] = fn(list[i]!);
            return { ...c, list };
        });
    }

    #drop(acc: string, jid: string, keepError = false): void {
        const key = this.#key(acc, jid);
        const c = this.#entries.get(key);
        if (!c) return;
        if (keepError && c.error) {
            this.#entries.set(key, { ...blank(acc, jid), error: c.error });
        } else {
            this.#entries.delete(key);
        }
        this.changed();
    }
}

/** Whether a browser stream carries a video track (the fakes in tests may have no `getVideoTracks`). */
function hasVideo(s: MediaStream | null): boolean {
    return !!s && typeof s.getVideoTracks === 'function' && s.getVideoTracks().length > 0;
}

/** A `started_ts` the backend counts in seconds or microseconds, as milliseconds since the epoch. */
function stampOf(v: unknown): number {
    const n = num(v);
    if (!n) return 0;
    if (n > 1e14) return Math.floor(n / 1000);
    if (n > 1e11) return n;
    return n * 1000;
}

export function groupCalls(store: Store): GroupCalls {
    return store.feature('group-calls', (s) => new GroupCalls(s));
}

/** For the tests and the mock: the `args` map type the handler takes. */
export type GroupCallArgs = Record<string, JsonValue | undefined>;
