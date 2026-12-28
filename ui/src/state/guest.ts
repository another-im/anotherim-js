import type { JsonValue } from '../protocol/frames.js';
import { errorCondition, rawReason } from './reason.js';
import { BackendTimeout } from '../protocol/backend.js';
import type { MuxChannel, MuxPreview } from '../protocol/mux.js';
import { roomOf, type ChatEntry } from '../protocol/model.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';
import { mux } from './mux.js';
import { site } from './site.js';
import { roomRow } from './bookmarks.js';
import { muxVoice } from './mux-voice.js';
import { gridKey, groupCallGrid } from './group-call-grid.js';
import { forgetCached, watchCached } from './attachments.js';
import { forgetLocal } from './local-keys.js';
import {
    GUEST_ACCOUNT_KEY,
    GUEST_CACHED_KEY,
    GUEST_NAME_MAX,
    GUEST_PLACEHOLDER_NICK,
    guestUri,
    joinProblem,
    markGuestAccount,
    noAnonymous,
    powRefused,
    forgetName,
    rememberName,
    guestServer,
    roomServer,
    voiceOfRoom,
    type GuestLink,
    type GuestProblem,
} from './guest-link.js';

/**
 * Where a guest is: `page` the join page (its preview read or being read,
 * `problem` saying what stood in the way), `joining` on the way in, `in`
 * the guest shell (the call and the channel), `left` the page again after
 * leaving, with no session.
 */
export type GuestPhase = 'none' | 'page' | 'joining' | 'in' | 'left';

/** The `conn` event libtacky reports the guest's proof of work with: `state` solving, progress, solved or failed, `tries`. */
export const GUEST_POW_EVENT = 'PowProgress';

/** How long the anonymous sign-in may take before the page says the server cannot be reached. */
export const GUEST_CONNECT_MS = 20_000;

/**
 * A guest's way into a conference from a link (mux docs/guests.md G5),
 * for the browser tab with no account:
 *
 * - the page signs in anonymously on its own server (guestServer), which
 *   must be the room's (a link for another server's room is said to be
 *   that server's web app's, `foreign`), when Join as guest is pressed
 *   (`account add -acc <server> -anonymous 1`, libtacky's SASL ANONYMOUS
 *   account, guests.md G1) and reads the link's card (`mux preview`);
 * - Join as guest redeems the token with the typed name (`mux join
 *   -token -nick`; libtacky declares the anonymous account a guest in the
 *   join) and opens its text channel; the room's voice channel is beside
 *   it, joined (`groupcall join`) when the link names it ("Invite to
 *   voice") or Join voice is pressed, never by itself (anotherim-js#202);
 * - leaving the call goes back to the text channel, Join voice beside it
 *   again; the Leave button or the tab going ends the session (`account
 *   remove`: the anonymous account is forgotten);
 * - Sign in and Create an account drop the session and hand the link back
 *   to the shell, which joins as a member once an account connects.
 *
 * A server without SASL ANONYMOUS refuses the sign-in: the page says so in
 * one line and keeps the other two ways in; nothing is tried again.
 */
export class Guest extends Observable {
    #store: Store;
    phase: GuestPhase = 'none';
    link: GuestLink | null = null;
    /** The anonymous account's key (the server's domain as added), '' while none. */
    acc = '';
    /** The full JID the server bound for it. */
    jid = '';
    connected = false;
    preview: MuxPreview | null = null;
    /** Whether the card is being read. */
    reading = false;
    /**
     * Whether the proof of work libtacky solves inside the anonymous add
     * runs (from the add to the session up or refused), and the tries so
     * far by its last `conn <PowProgress>`.
     */
    checking = false;
    /** The session dropped while in, and libtacky is bringing it back. */
    reconnecting = false;
    powTries = 0;
    problem: GuestProblem = '';
    /** The name typed on the page: empty at each start, never the last session's (forgotten with it). */
    name = '';
    /**
     * The room's voice and text channels, once in. The text channel is the
     * lobby (the room's own JID), the one channel MUX keeps in the clear;
     * '' when the room hides it from guests (`guestTextChannel`).
     */
    voice = '';
    text = '';
    /** The voice channel's call was asked for: by the link ("Invite to voice") or Join voice. */
    voiceAsked = false;
    #refusal: { condition: string; app: string } | null = null;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #waiters: Array<(ok: boolean) => void> = [];
    #callSeen = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        const b = store.backend;
        const mine = (a: Record<string, JsonValue>) => !!this.acc && String(a.acc ?? '').toLowerCase() === this.acc;
        b.on('conn', 'State', (a: Record<string, JsonValue>) => {
            if (!mine(a)) return;
            if (a.state === 'connected') {
                this.connected = true;
                const back = this.reconnecting;
                this.reconnecting = false;
                this.#checked();
                // Back after a drop: the voice channel joined again if the call went with it.
                if (back && this.phase === 'in' && this.voice && this.voiceAsked && !groupCallGrid(store).call(gridKey(this.acc, this.voice))) {
                    this.#callSeen = false;
                    groupCallGrid(store).drawnElsewhere(gridKey(this.acc, this.voice));
                    void muxVoice(store).join(this.acc, this.voice, this.link?.room ?? '');
                }
                this.#settle(true);
                this.changed();
            } else if (this.phase === 'in' && this.connected) {
                // A drop: libtacky resumes the guest's session and joins it
                // back by the token; the shell says so and waits.
                // Only the session's end for good (<Disconnected>) ends the guest.
                this.reconnecting = true;
                this.changed();
            }
        });
        b.on('conn', 'AuthError', (a: Record<string, JsonValue>) => {
            if (!mine(a)) return;
            this.#fail(noAnonymous(a) ? 'no-anonymous' : powRefused(a) ? 'pow' : 'failed');
        });
        // The proof of work's progress (libtacky solves it inside the anonymous add).
        b.on('conn', GUEST_POW_EVENT, (a: Record<string, JsonValue>) => {
            if (!mine(a) || this.connected) return;
            this.checking = true;
            // A solve that is moving is no server out of reach: its time is not the connect's.
            clearTimeout(this.#timer);
            this.#timer = setTimeout(() => this.#fail('unreachable'), GUEST_CONNECT_MS);
            this.powTries = Number(a.tries) || 0;
            this.changed();
        });
        b.on('conn', 'Disconnected', (a: Record<string, JsonValue>) => {
            if (!mine(a)) return;
            if (!this.connected) this.#fail('unreachable');
            else if (this.phase === 'in') void this.leave();
        });
        // The JID the server assigned, at each bind (libtacky's anonymous account).
        b.on('account', 'Ready', (a: Record<string, JsonValue>) => {
            if (!mine(a)) return;
            this.jid = String(a.full ?? a.jid ?? '');
            this.changed();
        });
        // Told before the join's error frame, so the join's failure reads it.
        b.on('mux', 'JoinRefused', (a: Record<string, JsonValue>) => {
            if (!mine(a)) return;
            this.#refusal = { condition: String(a.condition ?? ''), app: String(a.app ?? '') };
        });
        // The call over -- our hang-up in its own controls, a moderator's
        // disconnect -- leaves the guest on the text channel, Join voice
        // there again; only Leave (or the tab) ends the session. Not asked
        // any more, so a resume does not join it again.
        groupCallGrid(store).subscribe(() => {
            if (this.phase !== 'in' || !this.voice) return;
            const up = !!groupCallGrid(store).call(gridKey(this.acc, this.voice));
            if (up) this.#callSeen = true;
            // A drop takes the call with it: the session coming back joins it again (below).
            else if (this.#callSeen && !this.reconnecting) {
                this.#callSeen = false;
                this.voiceAsked = false;
                this.changed();
            }
        });
        // A join refused before the call came up (it is full): Join voice again, not "Connecting…" for good.
        b.on('groupcall', 'Left', (a: Record<string, JsonValue>) => {
            if (!mine(a) || !this.voice || String(a.jid ?? '').toLowerCase() !== this.voice.toLowerCase()) return;
            if (!this.voiceAsked || this.#callSeen || this.reconnecting) return;
            this.voiceAsked = false;
            this.changed();
        });
        // Which server this web app is of may be known only now (state/site.ts).
        site.subscribe(() => {
            if (this.phase !== 'page' || this.acc || (this.problem !== '' && this.problem !== 'foreign')) return;
            this.problem = this.#foreign();
            this.changed();
        });
        // The files a closed tab's guest left in the caches go at the next start.
        // A closed tab's name goes at the next start, as its files do.
        forgetName();
        const leftFiles = readCached();
        if (leftFiles.length) {
            writeCached([]);
            void forgetCached(leftFiles);
        }
        // A guest account a closed tab left behind is removed at the next start.
        const stale = readStale();
        if (stale) {
            markGuestAccount(stale, true);
            const off = store.subscribe((s) => {
                if (!s.accountsKnown) return;
                off();
                if (s.accounts.some((x) => x.toLowerCase() === stale) && stale !== this.acc) quietly(() => store.api.accountRemove(stale));
                if (stale !== this.acc) {
                    forgetLocal(stale);
                    markGuestAccount(stale, false);
                    writeStale('');
                }
            });
        }
    }

    /** Whether the guest's screens are up (the page, the way in, the shell). */
    get active(): boolean {
        return this.phase !== 'none';
    }

    /** Whether Join as guest can be pressed: a session that may join, a name, nothing under way. */
    get canJoin(): boolean {
        return this.problem !== 'no-anonymous' && this.problem !== 'bad-token' && this.problem !== 'foreign' && !this.checking && !!this.name.trim() && this.phase !== 'joining';
    }

    #checked(): void {
        this.checking = false;
        this.powTries = 0;
    }

    /** Open the join page for a link, and sign in anonymously for its card. */
    open(link: GuestLink): void {
        const voice = voiceOfRoom(link.room, link.voice);
        this.link = { room: link.room.toLowerCase(), token: link.token, ...(voice ? { voice } : {}) };
        this.phase = 'page';
        // A guest is bound to the room's own server: this page signs guests in on its own server alone, so a
        // room of another is that server's web app's to take (the page says so).
        this.problem = this.#foreign();
        this.preview = null;
        // Nothing is asked of the link's server before Join as guest (a
        // link names any server, and the proof of work costs the visitor's
        // machine): the page shows what the link says.
        this.changed();
    }

    #foreign(): GuestProblem {
        return this.link && roomServer(this.link.room) !== guestServer() ? 'foreign' : '';
    }

    setName(name: string): void {
        this.name = name.slice(0, GUEST_NAME_MAX);
        this.changed();
    }

    /** Read the link's card on the session Join as guest made (`mux preview`): the room's name for the shell, a spent token said before the join. */
    async #readCard(): Promise<void> {
        const link = this.link;
        if (!link) return;
        this.reading = true;
        this.changed();
        try {
            if (!this.acc || !this.connected) return;
            try {
                this.preview = await mux(this.#store).preview(this.acc, link.room, link.token);
            } catch (err) {
                this.problem = joinProblem(errorCondition(err), '', rawReason(err)) === 'bad-token' ? 'bad-token' : this.problem;
            }
        } finally {
            this.reading = false;
            this.changed();
        }
    }

    /**
     * The anonymous session on the room's server: added and signed in when
     * there is none, waited for while it connects. False when the server
     * refuses it or cannot be reached (`problem` says which).
     */
    #session(): Promise<boolean> {
        if (this.acc && this.connected) return Promise.resolve(true);
        if (this.problem === 'no-anonymous') return Promise.resolve(false);
        const wait = new Promise<boolean>((resolve) => this.#waiters.push(resolve));
        if (!this.acc && this.link) {
            // This web app's own server: the room's (open() turned another's away).
            const acc = guestServer();
            this.acc = acc;
            this.connected = false;
            this.problem = '';
            // The proof of work runs from the add until the session is up or refused.
            this.checking = true;
            this.powTries = 0;
            markGuestAccount(acc, true);
            writeStale(acc);
            // The room's files this session keeps in the browser's caches, noted as they come.
            const files = new Set(readCached());
            watchCached((url) => {
                if (files.has(url)) return;
                files.add(url);
                writeCached([...files]);
            });
            // libtacky's anonymous account: no password,
            // nothing kept past the session; the nick, required, is every
            // join's (a placeholder until a name is typed: the join names it).
            const url = site.websocketFor(acc);
            this.#store.api.wire.account.add({ acc, anonymous: 1, nick: this.name.trim() || GUEST_PLACEHOLDER_NICK, ...(url ? { websocket_url: url } : {}) });
            clearTimeout(this.#timer);
            this.#timer = setTimeout(() => this.#fail('unreachable'), GUEST_CONNECT_MS);
            // Asked, not told: a client libtacky cannot build (its store refused:
            // anotherim-js#172) is said at once, not as the connect's timeout.
            // `account enable` is a notify in libtacky's schema: a token gets
            // an answer only when the enable fails there and then, never when
            // it goes ahead, so the request's own limit running out says
            // nothing (anotherim-js#203: a proof of work over 30 s was taken
            // for a client that could not start). The session's watch above,
            // put back by every <PowProgress>, says when it is out of reach.
            this.#store.backend.request('account', 'enable', { acc }).catch((err: unknown) => {
                if (this.acc !== acc || this.connected || err instanceof BackendTimeout) return;
                console.warn('anotherim: the guest session could not start', err);
                this.#fail('start');
            });
        }
        return wait;
    }

    #settle(ok: boolean): void {
        clearTimeout(this.#timer);
        const w = this.#waiters;
        this.#waiters = [];
        for (const fn of w) fn(ok);
    }

    /** The session refused or lost before it connected: said once, and the account dropped. */
    #fail(problem: GuestProblem): void {
        if (!this.acc) return;
        this.problem = problem;
        this.#checked();
        this.#drop();
        this.#settle(false);
        if (this.phase === 'joining') this.phase = 'page';
        this.changed();
    }

    /** Forget the anonymous account (`account remove`): the session ends. */
    #drop(): void {
        const acc = this.acc;
        if (!acc) return;
        // Whoever waits for this session (a join under way) hears that it is gone.
        this.#settle(false);
        this.acc = '';
        this.jid = '';
        this.connected = false;
        this.#callSeen = false;
        quietly(() => this.#store.api.accountRemove(acc));
        writeStale('');
        // What the session left in the browser goes with it: its files in
        // the caches, and the account named as the one in front.
        watchCached(null);
        const files = readCached();
        writeCached([]);
        void forgetCached(files);
        forgetLocal(acc);
        // Out of the guests' set once the list no longer names it, so the
        // shell never takes it for the user's own account meanwhile.
        const off = this.#store.subscribe((s) => {
            if (s.accounts.some((x) => x.toLowerCase() === acc)) return;
            off();
            if (this.acc !== acc) markGuestAccount(acc, false);
        });
    }

    /** Join as a guest: the token redeemed with the name, then the voice channel and the text channel. */
    async join(): Promise<boolean> {
        const link = this.link;
        const name = this.name.trim();
        if (!link || !this.canJoin) return false;
        rememberName(name);
        this.phase = 'joining';
        if (this.problem !== 'no-anonymous' && this.problem !== 'foreign') this.problem = '';
        this.changed();
        const left = () => (this.phase as string) !== 'joining';
        if (!(await this.#session())) {
            // Left while it connected: the page after leaving stays.
            if (!left()) this.phase = 'page';
            this.changed();
            return false;
        }
        if (!this.preview) await this.#readCard();
        if ((this.problem as GuestProblem) === 'bad-token') {
            this.phase = 'page';
            this.changed();
            return false;
        }
        // The name for every join from now on (the text channels' too).
        quietly(() => this.#store.api.wire.account.set({ acc: this.acc, nick: name }));
        this.#refusal = null;
        const m = mux(this.#store);
        const r = await m.join(this.acc, link.room, { token: link.token, nick: name });
        if (!r.ok) {
            const why = this.#refusal as { condition: string; app: string } | null;
            this.problem = r.knocked ? 'closed' : joinProblem(why?.condition ?? '', why?.app ?? '', r.error ?? '');
            this.phase = 'page';
            this.changed();
            return false;
        }
        if (left()) return false;
        await m.refreshChannels(this.acc, link.room);
        if (left()) return false;
        const channels: MuxChannel[] = m.channels(this.acc, link.room) ?? [];
        // The voice channel the link names ("Invite to voice"), else the room's first.
        const voices = channels.filter((c) => c.kind === 'voice');
        this.voice = (voices.find((c) => c.jid.toLowerCase() === link.voice) ?? voices[0])?.jid.toLowerCase() ?? '';
        this.text = guestTextChannel(link.room, channels);
        this.phase = 'in';
        this.voiceAsked = false;
        this.changed();
        if (this.text) this.#openText();
        // Into the call only when the link asks for it ("Invite to voice"):
        // a room's link opens its text channel, Join voice beside it.
        if (link.voice) await this.joinVoice();
        return true;
    }

    /** Into the room's voice channel's call, beside the text channel: Join voice, or a link into it. */
    async joinVoice(): Promise<void> {
        const voice = this.voice;
        const acc = this.acc;
        if (this.phase !== 'in' || !voice || !acc || groupCallGrid(this.#store).call(gridKey(acc, voice))) return;
        this.voiceAsked = true;
        this.changed();
        // The shell draws the call beside the channel: no sheet over it.
        groupCallGrid(this.#store).drawnElsewhere(gridKey(acc, voice));
        const ok = await muxVoice(this.#store).join(acc, voice, this.link?.room ?? '');
        // Not in: Join voice again, unless the guest has gone meanwhile.
        if (!ok && this.acc === acc && this.voice === voice && !groupCallGrid(this.#store).call(gridKey(acc, voice))) {
            this.voiceAsked = false;
            this.changed();
        }
    }

    /**
     * The text channel as the open chat: its row once the join has made it
     * (a room's row is `ROOM?join` from libtacky), opened again on that row
     * when it comes after the first open.
     */
    #openText(): void {
        const acc = this.acc;
        const text = this.text;
        const row = () => roomRow(this.#store, acc, text)?.jid;
        void this.#store.openChat(row() ?? `${text}?join`, acc);
        // Until the row's own chat is the open one: the row may come only
        // with the open (which takes in the rows still gathering) or after
        // it, and the first open, still under way then, may land after the second.
        // While in, the channel stays open: the chat's own Back (a phone's
        // header) closes it, and the shell has no list to go back to.
        // Nothing else opens in its place either (a member's private chat,
        // a link): the guest shell has the channel and nothing else.
        let reopening = false;
        // Bounded: an open that does not land where asked is not asked forever.
        const tries = new Map<string, number>();
        const off = this.#store.subscribe((s) => {
            if (this.phase !== 'in' || this.acc !== acc || this.text !== text) return off();
            const jid = row() ?? `${text}?join`;
            if (s.openChat === jid) return tries.clear();
            if (reopening || (tries.get(jid) ?? 0) >= 3) return;
            tries.set(jid, (tries.get(jid) ?? 0) + 1);
            reopening = true;
            void this.#store.openChat(jid, acc).finally(() => (reopening = false));
        });
    }

    /** Leave: the call, then the session (`account remove`); the page again, to join anew. */
    async leave(): Promise<void> {
        if (this.phase !== 'in' && this.phase !== 'joining') return;
        const voice = this.voice;
        const acc = this.acc;
        this.phase = 'left';
        this.voice = '';
        this.text = '';
        this.voiceAsked = false;
        this.changed();
        if (voice && acc && groupCallGrid(this.#store).call(gridKey(acc, voice))) {
            await groupCallGrid(this.#store).leave(gridKey(acc, voice)).catch(() => undefined);
        }
        this.#drop();
        // The name went with the session: the page asks for it anew.
        this.name = '';
        forgetName();
        this.changed();
    }

    /**
     * Sign in or create an account instead: the session dropped and the
     * page gone; the link, as an `xmpp:` URI, for the shell to keep until
     * an account connects.
     */
    handBack(): string {
        const link = this.link;
        this.#drop();
        this.name = '';
        forgetName();
        this.phase = 'none';
        this.link = null;
        this.preview = null;
        this.problem = '';
        this.changed();
        return link ? guestUri(link) : '';
    }

    /** The tab is going: the session with it, and its name (best effort; the next start removes what is left). */
    pageHide(): void {
        if (!this.acc) return;
        quietly(() => this.#store.api.accountRemove(this.acc));
        forgetName();
    }
}

function readStale(): string {
    try {
        return (globalThis.localStorage?.getItem(GUEST_ACCOUNT_KEY) ?? '').toLowerCase();
    } catch {
        return '';
    }
}

/**
 * A notify the guest's ending sends: the backend may be stopped by then
 * (the tab going, the page's stop before a call's last state), and a
 * session that cannot be told any more has ended anyway.
 */
function quietly(send: () => void): void {
    try {
        send();
    } catch {
        /* the backend is gone: nothing left to end */
    }
}

function readCached(): string[] {
    try {
        const v = JSON.parse(globalThis.localStorage?.getItem(GUEST_CACHED_KEY) ?? '[]') as unknown;
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
}

function writeCached(urls: string[]): void {
    try {
        if (urls.length) globalThis.localStorage?.setItem(GUEST_CACHED_KEY, JSON.stringify(urls));
        else globalThis.localStorage?.removeItem(GUEST_CACHED_KEY);
    } catch {
        /* no storage: the next start finds nothing to clear */
    }
}

function writeStale(acc: string): void {
    try {
        if (acc) globalThis.localStorage?.setItem(GUEST_ACCOUNT_KEY, acc);
        else globalThis.localStorage?.removeItem(GUEST_ACCOUNT_KEY);
    } catch {
        /* a private window: the next start finds nothing to remove */
    }
}

/**
 * The text channel a guest writes in: the room's lobby, its own JID (mux-0
 * §6.1: every other channel is an OMEMO or Megolm room, and a guest gets
 * no member list to encrypt for), lower case; '' when the channels the
 * guest may see leave the lobby out. With no list read, the lobby.
 */
export function guestTextChannel(room: string, channels: readonly MuxChannel[]): string {
    const lobby = roomOf(room).toLowerCase();
    if (!channels.length) return lobby;
    return channels.some((c) => c.jid.toLowerCase() === lobby && (c.kind ?? 'text') === 'text') ? lobby : '';
}

/**
 * The text channel's row while libtacky lists none: a room is a row of its
 * list once it is bookmarked, holds a message or is a MUC/Sub subscription,
 * and a guest's lobby is none of those until its first message (an
 * anonymous account keeps no bookmarks, MUX refuses a guest its archive
 * and its subscriptions). The guest is in the room all the while (the
 * join made it an occupant), so the channel is drawn on this row, with its
 * message field, until the real one comes (anotherim-js#202).
 */
export function guestChannelEntry(acc: string, text: string, name: string, nick: string): ChatEntry {
    return {
        acc,
        jid: `${roomOf(text)}?join`,
        name,
        groupchat: true,
        kind: 'muc',
        autojoin: true,
        room_state: 'joined',
        nick,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        source: 'free',
        pinned: 0,
    };
}

export function guest(store: Store): Guest {
    return store.feature('guest', (s) => new Guest(s));
}
