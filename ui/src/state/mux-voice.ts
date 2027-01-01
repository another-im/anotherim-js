import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import type { GroupcallVoice, MuxVoiceInfo } from '../protocol/generated/api.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import type { MuxLiveCall } from '../protocol/mux.js';
import { sfuRefusedText } from './group-calls.js';
import { askMicrophone } from './native-calls.js';
import { Observable, errorText } from './observable.js';
import { oneCallAtATime } from './one-call.js';
import type { Store } from './store.js';
import { onStoreOpen } from './store.js';
import { wireBool } from '../protocol/coerce.js';
import { dropAccount, onAccountRemoved } from './per-account.js';
import { buildProtocols } from './build-protocols.js';
import { notHere } from './reason.js';

/*
 * MUX voice channels (the MUX design §7, the service's mux-voice-0):
 * a channel of kind `voice` is a standing call on the room's LiveKit, its
 * occupancy a pubsub node anyone who sees the channel can follow without
 * joining. libtacky's `muxvoice` module follows it (`watch`), reads the
 * channel's #info form (`channel`), and carries the verbs a voice channel
 * has beyond groupcall's: deafen, the raised hand and a moderator's
 * actions. Joining, leaving, the microphone, the camera and the screen are
 * groupcall's on the channel's JID; the call is then the group-call grid's
 * (state/group-call-grid.ts, kind `muxvoice`).
 *
 * This keeps, per account and channel, the #info form and who is in the
 * call: the `watch` answer first, then every groupcall `<State>` of kind
 * muxvoice (idle while we are out, joining or live while we are in, our
 * own row then from its `voice`). The room page watches its voice channels
 * while it is open (refcounted) and unwatches them when it closes.
 */

/** How long a failed #info read waits before a render asks it again. */
export const INFO_RETRY_MS = 60_000;

/** One participant of a voice channel as the room page lists them. */
export interface VoiceOccupant {
    occupant_id: string;
    nick: string;
    /** Our own row (from the call's `voice` while we are in it). */
    self?: boolean;
    self_mute: boolean;
    self_deaf: boolean;
    server_mute: boolean;
    server_deaf: boolean;
    server_mute_camera: boolean;
    server_mute_screen: boolean;
    camera: boolean;
    screen: boolean;
    hand: boolean;
    speaker: boolean;
}

/** A moderator's action (`muxvoice moderate`), as the participant's menu offers them. */
export type VoiceAction =
    | { action: 'server_mute'; value: boolean; media?: 'camera' | 'screen' }
    | { action: 'server_deaf'; value: boolean }
    | { action: 'disconnect' }
    | { action: 'move'; to: string }
    | { action: 'speaker'; value: boolean };

type Args = Record<string, JsonValue | undefined>;

function str(v: JsonValue | undefined): string {
    return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

function key(acc: string, jid: string): string {
    return `${acc}\n${roomOf(jid).toLowerCase()}`;
}

/** A GroupcallVoice (a `watch` row, a <State> row's `voice`) as a row of the page; null without an occupant id. */
export function occupantOf(v: JsonValue | undefined, nick = ''): VoiceOccupant | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const r = v as Record<string, JsonValue>;
    const id = str(r.occupant_id);
    if (!id) return null;
    return {
        occupant_id: id,
        nick: str(r.nick) || nick,
        self_mute: wireBool(r.self_mute),
        self_deaf: wireBool(r.self_deaf),
        server_mute: wireBool(r.server_mute),
        server_deaf: wireBool(r.server_deaf),
        server_mute_camera: wireBool(r.server_mute_camera),
        server_mute_screen: wireBool(r.server_mute_screen),
        camera: wireBool(r.camera),
        screen: wireBool(r.screen),
        hand: wireBool(r.hand),
        speaker: wireBool(r.speaker),
    };
}

/**
 * Who is in a voice channel by a groupcall <State> of kind muxvoice: its
 * participants' `voice` rows, and ours from the State's own `voice` while
 * we are in the call (its participants leave us out). Our nick is the one
 * the channel's last list gave our occupant id, else "You".
 */
export function occupantsOfState(a: Args, before: readonly VoiceOccupant[] = []): VoiceOccupant[] {
    const out: VoiceOccupant[] = [];
    const list = Array.isArray(a.participants) ? a.participants : [];
    for (const p of list) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
        const r = p as Record<string, JsonValue>;
        const o = occupantOf(r.voice, str(r.nick));
        if (o) out.push(o);
        else if (str(r.occupant_id)) out.push({ ...EMPTY, occupant_id: str(r.occupant_id), nick: str(r.nick) });
    }
    const phase = str(a.phase);
    if (phase === 'joining' || phase === 'live') {
        const mine = occupantOf(a.voice);
        if (mine && !out.some((o) => o.occupant_id === mine.occupant_id)) {
            const known = before.find((o) => o.occupant_id === mine.occupant_id)?.nick;
            out.push({ ...mine, nick: mine.nick || known || t('You'), self: true });
        }
    }
    return out;
}

const EMPTY: Omit<VoiceOccupant, 'occupant_id' | 'nick'> = {
    self_mute: false,
    self_deaf: false,
    server_mute: false,
    server_deaf: false,
    server_mute_camera: false,
    server_mute_screen: false,
    camera: false,
    screen: false,
    hand: false,
    speaker: false,
};

/** A voice call's <Warning> code in the reader's words; '' to show libtacky's own. */
export function voiceWarningText(code: string): string {
    switch (code) {
        case 'not-member':
            return t('Join the room first');
        case 'banned':
            return t('You are banned from this voice channel');
        case 'channel-full':
            return t('The voice channel is full');
        case 'sfu-down':
            return t('Voice is unavailable right now');
        case 'resource-constraint':
            return t('Too many tries, wait a minute');
        // An encrypted voice channel this device cannot join encrypted (no frame hook, a downgraded answer; a Megolm one without Olm): never in the clear.
        case 'no-e2ee':
            return t("This device can't join encrypted voice");
        // "Hide my IP address" is on and the SFU lists no TURN relay: the call left rather than go direct (libtacky 1.3.5).
        case 'relay-unavailable':
            return t("Can't call: your server has no relay");
        default:
            return '';
    }
}

export class MuxVoice extends Observable {
    #store: Store;
    #infos = new Map<string, MuxVoiceInfo>();
    #asking = new Set<string>();
    #occupants = new Map<string, VoiceOccupant[]>();
    /** How many views watch a channel: watched on the first, unwatched after the last. */
    #watching = new Map<string, number>();
    /** Channels whose call we are in, by key (a <State> joining or live), with our occupant id. */
    #inCall = new Map<string, string>();
    /** Channels whose join we asked for and libtacky has not answered yet. */
    #joining = new Set<string>();
    /** The calls we are in that came up: one its media server refuses later was lost, not refused. */
    #live = new Set<string>();
    /**
     * Channels the last view let go of while we were in (or joining) their
     * call: the chat list's row turns into the call's right after the join.
     * libtacky's occupancy subscription is the call's too (who joins, whom
     * our key goes to, who left), so the unwatch waits for the call's end.
     */
    #unwatchAfterCall = new Set<string>();
    /** Per call we are in: whether a moderator holds our microphone (our `voice` row's server_mute), as last told. */
    #serverMuted = new Map<string, boolean>();

    constructor(store: Store) {
        super();
        this.#store = store;
        buildProtocols(store).subscribe(() => this.changed());
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#infos, this.#asking, this.#occupants, this.#inCall, this.#failed, this.#roomOf, this.#unheard, this.#serverMuted, this.#live)) this.changed();
        });
        const on = (module: string, name: string, fn: (acc: string, a: Args) => void) =>
            store.backend.on(module, name, (args) => {
                const a = (args ?? {}) as Args;
                fn(str(a.acc) || store.state.activeAccount, a);
            });
        on('groupcall', 'State', (acc, a) => {
            if (str(a.kind) !== 'muxvoice') return;
            const k = key(acc, str(a.jid));
            const phase = str(a.phase);
            const mine = occupantOf(a.voice);
            if (phase === 'joining' || phase === 'live' || phase === 'ended') this.#joining.delete(k);
            // It reads `joining` again while its media server is dialled anew.
            if (phase === 'live') this.#live.add(k);
            else if (phase !== 'joining') this.#live.delete(k);
            if ((phase === 'joining' || phase === 'live') && mine) {
                this.#inCall.set(k, mine.occupant_id);
                // A moderator's mute on us (or its lifting) said in words: the
                // dark Mute button alone did not say whose it was (interop #57).
                const was = this.#serverMuted.get(k) ?? false;
                this.#serverMuted.set(k, mine.server_mute);
                if (mine.server_mute !== was) store.ui.toast(mine.server_mute ? t('A moderator muted you') : t('A moderator let you speak again'), 4000);
            }
            // libtacky's own word on who we muted for ourselves (since its set_listen), kept as it says.
            if (Array.isArray(a.listen_off) && phase !== 'ended') this.#unheard.set(k, new Set(a.listen_off.map((x) => str(x)).filter(Boolean)));
            else if (phase === 'ended') {
                this.#inCall.delete(k);
                this.#unwatchLater(acc, str(a.jid));
                this.#serverMuted.delete(k);
                // Muted for us in this call only: the next call hears everyone.
                this.#unheard.delete(k);
            }
            // An ended call says nothing of who stays: the next idle <State> or a watch does.
            if (phase === 'ended' && !this.#watching.has(k)) this.#occupants.delete(k);
            else if (phase !== 'ended') this.#occupants.set(k, occupantsOfState(a, this.#occupants.get(k)));
            this.changed();
        });
        // A join refused before it had a <State> of its own (the call is full): asked no more, so the last view's unwatch goes through.
        on('groupcall', 'Left', (acc, a) => {
            if (str(a.kind) === 'muxvoice' && this.#joining.delete(key(acc, str(a.jid)))) this.#unwatchLater(acc, str(a.jid));
        });
        on('groupcall', 'Warning', (acc, a) => {
            if (str(a.kind) !== 'muxvoice') return;
            const code = str(a.code);
            // The grid says a track left out, and media that is down (group-call-grid.ts).
            if (code === 'e2ee-track' || code === 'track-refused' || code === 'media-down') return;
            if (code === 'e2ee-downgrade') {
                void this.#downgraded(acc, str(a.jid));
                return;
            }
            if (code === 'no-e2ee') {
                void this.#notEncrypted(acc, str(a.jid));
                return;
            }
            // The channel's media server refused the connection, and the call ends.
            if (code === 'sfu-refused') {
                store.ui.toast(sfuRefusedText(Number(a.status) || 0, this.#live.has(key(acc, str(a.jid)))), 5000);
                return;
            }
            // The service refused our encrypted join of the voice channel: its own words (libtacky's reason).
            const words = code === 'e2ee-refused' ? str(a.reason) || t('The voice channel refused the join') : voiceWarningText(code) || str(a.reason);
            if (words) store.ui.toast(words, 5000);
        });
        // A reconnect: the channels that failed to be read may answer now.
        on('conn', 'State', (acc, a) => {
            if (str(a.state) !== 'connected') return;
            let any = false;
            for (const k of [...this.#failed.keys()]) if (k.startsWith(`${acc}\n`)) any = this.#failed.delete(k) || any;
            if (any) this.changed();
        });
        on('muxvoice', 'Moved', (acc, a) => {
            const to = str(a.to);
            const name = to ? this.#info(acc, to)?.name || to.split('@')[0]! : '';
            store.ui.toast(to ? t('A moderator moved you to {channel}', { channel: name }) : t('A moderator moved you out of the voice channel'), 5000);
        });
    }

    /** The channel's #info form, asked once; null until it came (or when it failed). */
    info(acc: string, jid: string): MuxVoiceInfo | null {
        return this.#info(acc, jid);
    }

    #info(acc: string, jid: string): MuxVoiceInfo | null {
        const k = key(acc, jid);
        const i = this.#infos.get(k);
        if (i) return i;
        // A failed read is not asked again by every render (each voice <State> re-renders): only after a while, at a reconnect, or by a press (`resolve`).
        const failed = this.#failed.get(k);
        if (acc && !this.#asking.has(k) && (failed === undefined || Date.now() - failed >= INFO_RETRY_MS)) void this.resolve(acc, jid);
        return null;
    }

    /** Channels whose #info read failed (not a voice channel, gone, unreachable), by key: when (ms). */
    #failed = new Map<string, number>();

    /**
     * Read the channel's #info form now, a failed one too: what a press
     * (a "come to voice" invite's Join) asks before it joins. The form, or
     * null when the channel answered none.
     */
    async resolve(acc: string, jid: string): Promise<MuxVoiceInfo | null> {
        const k = key(acc, jid);
        this.#asking.add(k);
        try {
            const v = await this.#store.backend.request<MuxVoiceInfo>('muxvoice', 'channel', { acc, jid: roomOf(jid).toLowerCase() });
            if (!v || typeof v !== 'object') throw new Error('no form');
            this.#infos.set(k, v);
            this.#failed.delete(k);
            return v;
        } catch {
            this.#failed.set(k, Date.now());
            return null;
        } finally {
            this.#asking.delete(k);
            this.changed();
        }
    }

    /** A voice channel's room as far as known: its #info's, else the room of the row that joined it. */
    #room(acc: string, jid: string): string {
        return this.peekInfo(acc, jid)?.room?.toLowerCase() || this.#roomOf.get(key(acc, jid)) || '';
    }

    #roomOf = new Map<string, string>();

    /** The #info form when already read, never asking (the chat list's rows). */
    peekInfo(acc: string, jid: string): MuxVoiceInfo | null {
        return this.#infos.get(key(acc, jid)) ?? null;
    }

    /**
     * Whether the channel has a chat (mux-voice-0 §12, its #info's `chat`):
     * its own JID is a room too, read and written in the call or not.
     * `ask` reads the form when it is not here yet (a render); until it is,
     * a joined chat row of the channel says so. False for a service that
     * says nothing of it.
     */
    hasChat(acc: string, jid: string, ask = true): boolean {
        const i = ask ? this.#info(acc, jid) : this.peekInfo(acc, jid);
        if (i) return wireBool(i.chat);
        const k = roomOf(jid).toLowerCase();
        const { chats, activeAccount } = this.#store.state;
        return chats.some((c) => c.groupchat && c.mux_kind === 'voice' && c.room_state === 'joined' && roomOf(c.jid).toLowerCase() === k && chatAcc(c, activeAccount) === acc);
    }

    /** Who is in the channel's call; null before the first list. */
    occupants(acc: string, jid: string): VoiceOccupant[] | null {
        return this.#occupants.get(key(acc, jid)) ?? null;
    }

    /** Whether we are in the channel's call. */
    inCall(acc: string, jid: string): boolean {
        return this.#inCall.has(key(acc, jid));
    }

    /**
     * The call we are in among a room's voice channels, as the chat list
     * puts it on top (protocol/mux.ts `live`): the channel and who is in
     * it, us first; null when we are in none of the room's.
     */
    liveCall(acc: string, room: string): MuxLiveCall | null {
        const r = roomOf(room).toLowerCase();
        for (const [k, own] of this.#inCall) {
            const [a, jid] = k.split('\n');
            // Another account's call is not asked about under this one.
            if (a !== acc || !jid) continue;
            // The room from the #info form (asked once here when no row named it), else the row's that joined.
            const of = this.#roomOf.get(k) || this.#info(acc, jid)?.room?.toLowerCase() || '';
            if (of !== r) continue;
            const list = this.#occupants.get(k) ?? [];
            const ids = list.map((o) => o.occupant_id);
            const mine = ids.indexOf(own);
            return { jid, occupants: mine > 0 ? [own, ...ids.slice(0, mine), ...ids.slice(mine + 1)] : ids };
        }
        return null;
    }

    /** One participant of a channel's call as last listed, null when not (or no longer) there. */
    occupant(acc: string, jid: string, occupantId: string): VoiceOccupant | null {
        return this.#occupants.get(key(acc, jid))?.find((o) => o.occupant_id === occupantId) ?? null;
    }

    /** Per call we are in: the participants we muted for ourselves (`muxvoice set_listen`), by occupant id. */
    #unheard = new Map<string, Set<string>>();

    /** Whether we muted this participant for ourselves in the call we are in. */
    mutedForMe(acc: string, jid: string, occupantId: string): boolean {
        return this.#unheard.get(key(acc, jid))?.has(occupantId) ?? false;
    }

    /**
     * Stop hearing one participant of the call we are in, or hear them
     * again (`muxvoice set_listen`: their sound unsubscribed at the SFU,
     * nobody told). Kept for this call only. False when refused (said).
     */
    async setMutedForMe(acc: string, jid: string, occupantId: string, muted: boolean): Promise<boolean> {
        const k = key(acc, jid);
        if (!this.#inCall.has(k) || this.mutedForMe(acc, jid, occupantId) === muted) return false;
        const set = this.#unheard.get(k) ?? new Set<string>();
        this.#unheard.set(k, set);
        if (muted) set.add(occupantId);
        else set.delete(occupantId);
        this.changed();
        if (await this.#run('set_listen', { acc, jid: roomOf(jid).toLowerCase(), occupant_id: occupantId, enabled: !muted })) return true;
        if (muted) set.delete(occupantId);
        else set.add(occupantId);
        this.changed();
        return false;
    }

    /** Our occupant id in a call we are in, '' otherwise. */
    ownId(acc: string, jid: string): string {
        return this.#inCall.get(key(acc, jid)) ?? '';
    }

    /** Follow a channel's occupancy (the room page, while it is open). */
    watch(acc: string, jid: string): void {
        const k = key(acc, jid);
        this.#unwatchAfterCall.delete(k);
        const n = this.#watching.get(k) ?? 0;
        this.#watching.set(k, n + 1);
        if (n) return;
        this.#store.backend
            .request<GroupcallVoice[]>('muxvoice', 'watch', { acc, jid: roomOf(jid).toLowerCase() })
            .then((rows) => {
                if (!this.#watching.has(k)) return;
                const list = (Array.isArray(rows) ? rows : []).map((r) => occupantOf(r as unknown as JsonValue)).filter((o): o is VoiceOccupant => !!o);
                // Our own row stays ours while we are in the call.
                const own = this.#inCall.get(k);
                this.#occupants.set(k, own ? list.map((o) => (o.occupant_id === own ? { ...o, self: true } : o)) : list);
                this.changed();
            })
            .catch(() => {
                if (this.#watching.has(k) && !this.#occupants.has(k)) {
                    this.#occupants.set(k, []);
                    this.changed();
                }
            });
    }

    /** Stop following it once the last view let go; the list goes with it unless we are in the call. */
    unwatch(acc: string, jid: string): void {
        const k = key(acc, jid);
        const n = this.#watching.get(k) ?? 0;
        if (n > 1) {
            this.#watching.set(k, n - 1);
            return;
        }
        if (!n) return;
        this.#watching.delete(k);
        // In the call, or joining it: libtacky keeps following it until it ends.
        if (this.#inCall.has(k) || this.#joining.has(k)) {
            this.#unwatchAfterCall.add(k);
            return;
        }
        this.#occupants.delete(k);
        this.#store.backend.request('muxvoice', 'unwatch', { acc, jid: roomOf(jid).toLowerCase() }).catch(() => undefined);
    }

    /** The unwatch a view asked for during the call, once the call is over (or its join failed). */
    #unwatchLater(acc: string, jid: string): void {
        const k = key(acc, jid);
        if (!this.#unwatchAfterCall.has(k) || this.#inCall.has(k) || this.#joining.has(k) || this.#watching.has(k)) return;
        this.#unwatchAfterCall.delete(k);
        this.#store.backend.request('muxvoice', 'unwatch', { acc, jid: roomOf(jid).toLowerCase() }).catch(() => undefined);
    }

    /** Whether this build carries no voice channel's call (LiveKit): the channels stay listed, their chats too. */
    get none(): boolean {
        return buildProtocols(this.#store).lacks('livekit');
    }

    /** Join the channel's call (groupcall join on its JID), the camera off; the grid opens as it comes up. */
    async join(acc: string, jid: string, roomHint = ''): Promise<boolean> {
        // One call at a time: a one-to-one call, a group call or another
        // room's voice is left first, once the user agrees (a voice channel
        // of the same room libtacky leaves by itself). A channel's room is
        // its #info's, else what the row that joined it knew (the chat list
        // reads no #info).
        if (this.none) {
            this.#store.ui.toast(notHere(), 5000);
            return false;
        }
        if (roomHint) this.#roomOf.set(key(acc, jid), roomOf(roomHint).toLowerCase());
        const room = this.#room(acc, jid);
        const sameRoom = (k: string) => {
            const [a, other] = k.split('\n');
            return a === acc && !!room && this.#room(acc, other ?? '') === room;
        };
        if (!(await oneCallAtATime(this.#store, { gridKey: key(acc, jid), keep: sameRoom }))) return false;
        const k = key(acc, jid);
        this.#joining.add(k);
        try {
            await askMicrophone(this.#store);
            await this.#store.backend.request('groupcall', 'join', { acc, jid: roomOf(jid).toLowerCase(), video: false });
            // Asked: the call's first <State> takes over from #joining (#inCall), its end lets go.
            return true;
        } catch (err) {
            this.#joining.delete(k);
            this.#unwatchLater(acc, jid);
            this.#store.ui.toast(t('Could not join the call: {why}', { why: errorText(err) }), 5000);
            return false;
        }
    }

    /**
     * A join refused for want of media encryption (`no-e2ee`), libtacky
     * leaving the channel after it: the channel has none (libtacky 1.5
     * joins no such call, whatever the user allows), or this device cannot
     * do the channel's. The channel's own form, read again, says which.
     */
    async #notEncrypted(acc: string, jid: string): Promise<void> {
        const info = jid ? await this.resolve(acc, jid) : null;
        this.#store.ui.toast(info?.e2ee === 'none' ? t('This voice channel is not encrypted.') : voiceWarningText('no-e2ee'), 5000);
    }

    /**
     * A join refused because the channel now encrypts less than it was seen
     * to (libtacky's pin, `e2ee-downgrade`): said, and joined anyway only
     * when the user chooses it (`allow_downgrade`), never by itself. One
     * that no longer encrypts at all is not joined.
     */
    async #downgraded(acc: string, jid: string): Promise<void> {
        if (!jid) return;
        if ((await this.resolve(acc, jid))?.e2ee === 'none') return this.#notEncrypted(acc, jid);
        const ok = await this.#store.ui.confirm({
            title: t("This channel's encryption was weakened"),
            text: t('It is less protected than before.'),
            confirm: t('Join anyway'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        try {
            await this.#store.backend.request('groupcall', 'join', { acc, jid: roomOf(jid).toLowerCase(), video: false, allow_downgrade: true });
        } catch (err) {
            this.#store.ui.toast(t('Could not join the call: {why}', { why: errorText(err) }), 5000);
        }
    }

    /** Hear nobody, or hear them again (`muxvoice set_deafen`): false when refused. */
    async setDeafen(acc: string, jid: string, on: boolean): Promise<boolean> {
        return this.#run('set_deafen', { acc, jid: roomOf(jid).toLowerCase(), enabled: on });
    }

    /** Raise or lower our hand on a stage channel (`muxvoice set_hand`). */
    async setHand(acc: string, jid: string, raised: boolean): Promise<boolean> {
        return this.#run('set_hand', { acc, jid: roomOf(jid).toLowerCase(), raised });
    }

    /** A moderator's action on a participant; refusals are toasted in libtacky's words. */
    async moderate(acc: string, jid: string, occupant: string, a: VoiceAction): Promise<boolean> {
        const args: Record<string, JsonValue> = { acc, jid: roomOf(jid).toLowerCase(), occupant_id: occupant, action: a.action };
        if ('value' in a) args.value = a.value;
        if (a.action === 'server_mute' && a.media) args.media = a.media;
        if (a.action === 'move') args.to = roomOf(a.to).toLowerCase();
        return this.#run('moderate', args);
    }

    async #run(method: string, args: Record<string, JsonValue>): Promise<boolean> {
        try {
            await this.#store.backend.request('muxvoice', method, args);
            return true;
        } catch (err) {
            this.#store.ui.toast(errorText(err), 5000);
            return false;
        }
    }
}

export function muxVoice(store: Store): MuxVoice {
    return store.feature('mux-voice', (s) => new MuxVoice(s));
}

// A <State> or <Moved> that comes before any view looked is not lost.
onStoreOpen((store) => void muxVoice(store));
