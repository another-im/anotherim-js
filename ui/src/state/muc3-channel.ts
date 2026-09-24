import type { Backend } from '../protocol/backend.js';
import { formatLocale, t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { roomOf } from './chat-actions.js';
import { reason } from './reason.js';

/*
 * MUC3 channels (MUC3.md §2, §3): persistent group chats without presence.
 *
 * To the rest of the client a channel is a groupchat -- its chat JID is
 * `channel@channels.host?join` like a room's, so history, the list, the
 * composer and the message rows are the room ones. What this file adds is the
 * `muc3` module's own state: the channel's metadata (`muc3 info`), its member
 * list with affiliation, role and their expiries (`muc3 members`), and the
 * moderation verbs of the ProtoXEP §7, every one of them an IQ the service
 * may refuse.
 */

/** `muc3 info`: the channel's metadata, as the registry holds it (MUC3.md §2). */
export interface ChannelInfo {
    jid: string;
    name: string;
    subject: string;
    /** The member count the service published (`muc3#members`). */
    members: number;
    /** Whether one may join uninvited (`muc3#open`). */
    open: boolean;
    /** Whether history is visible before joining (`muc3#history`). */
    history: boolean;
    /** `none` (real JIDs visible) or `semi` (PIDs and nicks; moderators see JIDs). */
    anonymity: 'none' | 'semi' | (string & {});
    password_protected: boolean;
    lifetime: 'persistent' | 'temporary' | (string & {});
    /** The channel's counter at the last thing we saw. */
    seq: number;
    /** Our participant id, the key everything about us in there hangs on. */
    my_id: string;
    my_nick: string;
    my_affiliation: string;
    my_role: string;
    /** Whether OMEMO could ever work here: `anonymity == none` (§5.5.4). */
    encrypted: boolean;
    /** `muc3#voice`: `text` (default) or `voice`, a voice channel (GROUPCALLS.md §2.4). Optional: older backends and fixtures have none. */
    voice?: 'text' | 'voice' | (string & {});
    /** `muc3#voice-participants`: how many are in the channel's voice session. */
    voice_count?: number;
}

/** `muc3 members`: one row of the member list; `jid` is '' when the channel hides it from us. */
export interface ChannelMember {
    id: string;
    jid: string;
    nick: string;
    affiliation: string;
    role: string;
    /** ISO-8601 UTC, '' for no expiry. */
    role_expires: string;
    affiliation_expires: string;
}

/** The §7.3 notification as `muc3 <Event>` carries it. */
export interface ChannelEvent {
    acc: string;
    jid: string;
    seq: number;
    kind: 'role' | 'affiliation' | 'nick' | 'subject' | 'join' | 'leave' | (string & {});
    /** The target as the service named it to us: a JID, or a PID when it hides JIDs. */
    target: string;
    target_jid: string;
    value: string;
    expires: string;
    actor: string;
    reason: string;
    /** The server's own words, for a client without the XEP. */
    body: string;
}

export interface ChannelState {
    info: ChannelInfo | null;
    members: ChannelMember[];
    /** The newest refusal or `<Error>`, in the backend's words. */
    error: string;
}

// -- the vocabulary -----------------------------------------------------

const AFFILIATION_RANK: Record<string, number> = { owner: 3, admin: 2, member: 1, none: 0, outcast: -1 };

export function affiliationRank(affiliation = ''): number {
    return AFFILIATION_RANK[affiliation] ?? 0;
}

/** The role a member falls back to when a role grant expires (§7.2). */
export function defaultRole(affiliation = ''): 'moderator' | 'participant' | 'visitor' {
    const r = affiliationRank(affiliation);
    if (r >= 2) return 'moderator';
    if (r === 1) return 'participant';
    return 'visitor';
}

/**
 * Affiliation first -- owners, admins, members, then the rest -- and within a
 * rank by nick without case, then by nick exactly, so the order is total.
 */
export function compareMembers(a: ChannelMember, b: ChannelMember): number {
    const r = affiliationRank(b.affiliation) - affiliationRank(a.affiliation);
    if (r) return r;
    const al = a.nick.toLowerCase();
    const bl = b.nick.toLowerCase();
    if (al !== bl) return al < bl ? -1 : 1;
    return a.nick < b.nick ? -1 : a.nick > b.nick ? 1 : 0;
}

/** Whether a filter lets a member through: nick, JID or PID, without case. */
export function memberMatches(m: ChannelMember, filter: string): boolean {
    const f = filter.toLowerCase();
    return !f || m.nick.toLowerCase().includes(f) || m.jid.toLowerCase().includes(f) || m.id.toLowerCase().includes(f);
}

/**
 * The §7.4 permission matrix, as the menus read it. `me` and `them` are the
 * two members' rows; nothing may be done to oneself, and a role or a
 * demotion is refused for anyone whose affiliation is not below ours.
 */
export interface MemberCaps {
    /** Set their role (mute, unmute, moderator, participant). */
    role: boolean;
    /** Set their affiliation to member, none or outcast. */
    affiliation: boolean;
    /** Make them admin or owner. */
    promote: boolean;
    /** Ask the service who a hidden PID is (§5.5.3). */
    whois: boolean;
}

export function memberCaps(me: Pick<ChannelMember, 'id' | 'affiliation' | 'role'> | null | undefined, them: ChannelMember): MemberCaps {
    if (!me || (me.id && me.id === them.id)) return { role: false, affiliation: false, promote: false, whois: false };
    const mine = affiliationRank(me.affiliation);
    const lower = affiliationRank(them.affiliation) < mine;
    return {
        role: mine >= 2 && lower,
        affiliation: mine >= 2 && lower,
        promote: mine >= 3,
        whois: me.role === 'moderator' && !them.jid,
    };
}

/** The expiry picker's choices, and the ISO-8601 UTC instant each names. */
export type ExpiryChoice = '1h' | '1d' | '1w' | 'forever';

export const EXPIRY_CHOICES: Array<[ExpiryChoice, string]> = [
    ['1h', t('1 hour')],
    ['1d', t('1 day')],
    ['1w', t('1 week')],
    ['forever', t('Forever')],
];

const EXPIRY_MS: Record<Exclude<ExpiryChoice, 'forever'>, number> = {
    '1h': 3_600_000,
    '1d': 86_400_000,
    '1w': 7 * 86_400_000,
};

/**
 * `expires` for a moderation IQ: the instant `choice` from `now`, in the
 * `2026-09-14T18:00:00Z` form the XEP writes -- whole seconds, UTC -- or ''
 * for "forever", which is no attribute at all.
 */
export function expiresFrom(choice: ExpiryChoice, now = Date.now()): string {
    if (choice === 'forever') return '';
    return new Date(now + EXPIRY_MS[choice]).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** How an event reads as one line (§7.3), when the service's `body` is not wanted. */
export function eventText(e: ChannelEvent, nickOf: (target: string) => string = (t) => t): string {
    const who = nickOf(e.target_jid || e.target);
    const by = e.actor ? nickOf(e.actor) : '';
    // The optional tails travel as placeholders, each with its own leading
    // space when present, so one sentence covers a line with or without them.
    const until = e.expires ? ' ' + t('until {when}', { when: new Date(e.expires).toLocaleString(formatLocale()) }) : '';
    const because = e.reason ? ` (${e.reason})` : '';
    const actor = by || t('The channel');
    const p = { who, by: actor, until, because };
    switch (e.kind) {
        case 'role':
            if (e.value === 'visitor') return t('{by} muted {who}{until}{because}', p);
            if (e.value === 'moderator') return t('{by} made {who} a moderator{until}{because}', p);
            return by ? t('{who} may speak again ({by})', { who, by }) : t('{who} may speak again', { who });
        case 'affiliation':
            if (e.value === 'outcast') return t('{by} banned {who}{until}{because}', p);
            if (e.value === 'none') return t('{by} removed {who}{because}', p);
            if (e.value === 'owner') return t('{by} made {who} an owner{until}', p);
            if (e.value === 'admin') return t('{by} made {who} an admin{until}', p);
            return t('{by} made {who} a member{until}', p);
        case 'nick':
            return t('{who} is now known as {nick}', { who, nick: e.value });
        case 'subject':
            return e.value
                ? t('{by} set the subject: {subject}', { by: by || who, subject: e.value })
                : t('{by} cleared the subject', { by: by || who });
        case 'join':
            return t('{who} joined', { who });
        case 'leave':
            return t('{who} left', { who });
        default:
            return e.body || `${e.kind}: ${who}`;
    }
}

// -- reading the wire ----------------------------------------------------

const str = (v: unknown, d = '') => (v === undefined || v === null ? d : String(v));
const bool = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);

export function readInfo(v: unknown): ChannelInfo | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const d = v as Record<string, unknown>;
    if (!d.jid && !d.subject && d.members === undefined) return null;
    return {
        jid: str(d.jid),
        name: str(d.name),
        subject: str(d.subject),
        members: num(d.members),
        open: bool(d.open),
        history: bool(d.history),
        anonymity: str(d.anonymity, 'none'),
        password_protected: bool(d.password_protected),
        lifetime: str(d.lifetime, 'persistent'),
        seq: num(d.seq),
        my_id: str(d.my_id),
        my_nick: str(d.my_nick),
        my_affiliation: str(d.my_affiliation, 'none'),
        my_role: str(d.my_role),
        encrypted: bool(d.encrypted),
        voice: str(d.voice, 'text'),
        voice_count: num(d.voice_count),
    };
}

export function readMember(v: unknown): ChannelMember | null {
    if (!v || typeof v !== 'object') return null;
    const d = v as Record<string, unknown>;
    return {
        id: str(d.id),
        jid: str(d.jid),
        nick: str(d.nick),
        affiliation: str(d.affiliation, 'none'),
        role: str(d.role),
        role_expires: str(d.role_expires),
        affiliation_expires: str(d.affiliation_expires),
    };
}

export function readMembers(v: unknown): ChannelMember[] {
    return (Array.isArray(v) ? v : []).map(readMember).filter((m): m is ChannelMember => !!m).sort(compareMembers);
}

export function readEvent(args: Record<string, JsonValue>): ChannelEvent {
    return {
        acc: str(args.acc),
        jid: str(args.jid),
        seq: num(args.seq),
        kind: str(args.kind),
        target: str(args.target),
        target_jid: str(args.target_jid),
        value: str(args.value),
        expires: str(args.expires),
        actor: str(args.actor),
        reason: str(args.reason),
        body: str(args.body),
    };
}

/**
 * The target of a moderation IQ (§7.6): the member's real JID when the
 * channel shows it to us, else their PID, which the service resolves itself.
 */
export function targetOf(m: Pick<ChannelMember, 'id' | 'jid'>): string {
    return m.jid || m.id;
}

/** `muc3 probe`: does this room or service speak MUC3? Tacky caches the answer per session. */
export function probeChannel(backend: Backend, acc: string, jid: string): Promise<boolean> {
    return backend.request<unknown>('muc3', 'probe', { acc, jid: roomOf(jid) }).then(bool, () => false);
}

// -- the controller ------------------------------------------------------

export interface ModerationOptions {
    /** ISO-8601 UTC; '' or absent for no expiry. */
    expires?: string;
    reason?: string;
}

/**
 * One channel as its details page sees it, made per sheet and disposed with
 * it -- `MucRoom`'s twin for the `muc3` module.
 *
 * Keyed by the channel's bare JID, without the list's `?join`. Two reads fill
 * it (`info` and `members`, both answered from Tacky's registry); the
 * module's events keep it current: `Joined` and `Members` mean ask again,
 * `Info` and `Subject` patch, `Left` empties it, `Event` is a §7.3
 * notification that changed someone and is answered by re-reading the
 * members, `Error` is the service refusing something.
 *
 * Every verb is a request: each is an IQ the service may refuse, and the
 * error reply is the only word of it.
 */
export class Muc3Channel {
    readonly channel: string;
    #store: Store;
    #acc: string;
    #state: ChannelState = { info: null, members: [], error: '' };
    #listeners = new Set<(s: ChannelState) => void>();
    #off: Array<() => void> = [];
    #gen = 0;
    /** Told about an action the channel refused: (what, why). */
    onActionFailed: (action: string, message: string) => void = () => {};
    /** Told about each §7.3 event of this channel, after the state has moved. */
    onEvent: (e: ChannelEvent) => void = () => {};

    constructor(store: Store, acc: string, jid: string) {
        this.#store = store;
        this.#acc = acc;
        this.channel = roomOf(jid);
        const mine = (args: Record<string, JsonValue>) =>
            str(args.acc) === this.#acc && roomOf(str(args.jid)) === this.channel;
        const on = (name: string, fn: (args: Record<string, JsonValue>) => void) =>
            this.#off.push(store.backend.on('muc3', name, (args) => mine(args) && fn(args)));
        on('Joined', () => this.refresh());
        on('Left', () => this.#clear());
        on('Info', (a) => {
            const info = readInfo(a);
            if (info) this.#patch({ info: { ...info, jid: info.jid || this.channel } });
        });
        on('Members', () => this.loadMembers());
        on('Subject', (a) => this.#state.info && this.#patch({ info: { ...this.#state.info, subject: str(a.subject) } }));
        on('Event', (a) => {
            const e = readEvent(a);
            if (e.kind === 'subject' && this.#state.info) this.#patch({ info: { ...this.#state.info, subject: e.value } });
            this.loadMembers();
            this.onEvent(e);
        });
        on('Error', (a) => this.#patch({ error: str(a.text) || str(a.condition) || 'error' }));
        this.#off.push(store.onConnected((acc) => acc === this.#acc && this.refresh()));
    }

    get state(): ChannelState {
        return this.#state;
    }

    /** Our own row, by the PID `info` gave us, else by nick. */
    get me(): ChannelMember | undefined {
        const info = this.#state.info;
        if (!info) return undefined;
        const byId = info.my_id ? this.#state.members.find((m) => m.id === info.my_id) : undefined;
        return byId ?? (info.my_nick ? this.#state.members.find((m) => m.nick === info.my_nick) : undefined);
    }

    /** Where we stand, from `info` when the member list has not got us. */
    get standing(): Pick<ChannelMember, 'id' | 'affiliation' | 'role'> | null {
        const info = this.#state.info;
        if (!info) return null;
        return this.me ?? { id: info.my_id, affiliation: info.my_affiliation, role: info.my_role };
    }

    /** `channel@service/nick`: whom a member's avatar is asked for. '' without a nick. */
    memberJid(nick: string): string {
        return nick ? `${this.channel}/${nick}` : '';
    }

    /** A member's name for a target the service named by JID or PID. */
    nickOf(target: string): string {
        if (!target) return '';
        const m = this.#state.members.find((x) => x.jid === target || x.id === target || x.id === target.replace(/^id:/, ''));
        return m?.nick || target;
    }

    subscribe(fn: (s: ChannelState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    dispose(): void {
        for (const fn of this.#off) fn();
        this.#off = [];
        this.#listeners.clear();
        this.#gen++;
    }

    /** Both reads, from Tacky's registry (`muc3 info`, `muc3 members`). */
    refresh(): void {
        this.#gen++;
        this.loadInfo();
        this.loadMembers();
    }

    loadInfo(): void {
        this.#read<unknown>('info', (v) => this.#patch({ info: readInfo(v) }));
    }

    loadMembers(): void {
        this.#read<unknown>('members', (v) => this.#patch({ members: readMembers(v) }));
    }

    /**
     * Ask the module to go to the server again: disco#info for the metadata
     * (`muc3 refreshInfo`, answered by an `<Info>` event), the member IQ for
     * the list (`muc3 refreshMembers`, answered by `<Members>`). Requests, so
     * a service that refuses is heard.
     */
    refreshInfo(): void {
        this.#action(t('Refresh'), 'refreshInfo', {});
    }

    refreshMembers(): void {
        this.#action(t('Refresh'), 'refreshMembers', {});
    }

    // -- moderation (§7), every one a request ------------------------------

    setRole(target: string, value: 'moderator' | 'participant' | 'visitor', opts: ModerationOptions = {}): void {
        if (target) this.#action(t('Role change'), 'role', { target, value, ...this.#moderation(opts) });
    }

    setAffiliation(target: string, value: 'owner' | 'admin' | 'member' | 'none' | 'outcast', opts: ModerationOptions = {}): void {
        if (target) this.#action(t('Affiliation change'), 'affiliation', { target, value, ...this.#moderation(opts) });
    }

    /** `outcast`, for as long as `expires` says (§7.1). */
    ban(target: string, opts: ModerationOptions = {}): void {
        if (target) this.#action(t('Ban'), 'affiliation', { target, value: 'outcast', ...this.#moderation(opts) });
    }

    /** A mute is `role=visitor` with an expiry; there is no separate verb (§7.2). */
    mute(target: string, expires: string, why = ''): void {
        if (target) this.#action(t('Mute'), 'role', { target, value: 'visitor', ...this.#moderation({ expires, reason: why }) });
    }

    /** Back to the role their affiliation gives them by default. */
    unmute(target: string, affiliation = 'member'): void {
        if (target) this.#action(t('Unmute'), 'role', { target, value: defaultRole(affiliation) });
    }

    invite(to: string, why = ''): void {
        if (to) this.#action(t('Invite'), 'invite', { to, ...(why ? { reason: why } : {}) });
    }

    setSubject(subject: string): void {
        this.#action(t('Subject change'), 'subject', { subject });
    }

    changeNick(nick: string): void {
        if (nick) this.#action(t('Nickname change'), 'nick', { nick });
    }

    /** Who a PID is (§5.5.3): moderators only; the refusal is the promise's rejection, in the backend's words. */
    whois(id: string): Promise<{ id: string; jid: string }> {
        return this.#store.backend
            .request<Record<string, JsonValue>>('muc3', 'whois', { acc: this.#acc, jid: this.channel, id })
            .then((v) => ({ id: str(v?.id, id), jid: str(v?.jid) }))
            .catch((err: unknown) => {
                throw new Error(reason(err));
            });
    }

    leave(): void {
        this.#action(t('Leave'), 'leave', {});
    }

    /** The owner form (XEP-0045 `muc#owner`, as `muc configGet` serves it), as a wire form. */
    configGet(): Promise<JsonValue> {
        return this.#store.backend.request<JsonValue>('muc3', 'configGet', { acc: this.#acc, jid: this.channel });
    }

    /** The same form back, its `value`s filled in. */
    configSet(form: JsonValue): Promise<unknown> {
        return this.#store.backend.request('muc3', 'configSet', { acc: this.#acc, jid: this.channel, form });
    }

    /** The owner's voice switch (GROUPCALLS.md §2.3): `muc3 configSet -voice text|voice`, a request; the refusal is shown. */
    setVoice(voice: 'text' | 'voice'): void {
        this.#action(t('Voice channel'), 'configSet', { voice });
    }

    // -- internals ---------------------------------------------------------

    #moderation(opts: ModerationOptions): Record<string, JsonValue> {
        return { ...(opts.expires ? { expires: opts.expires } : {}), ...(opts.reason ? { reason: opts.reason } : {}) };
    }

    #read<T>(method: string, apply: (v: T) => void): void {
        if (!this.#acc || !this.channel) return;
        const gen = this.#gen;
        this.#store.backend.request<T>('muc3', method, { acc: this.#acc, jid: this.channel }).then(
            (v) => gen === this.#gen && apply(v),
            () => undefined,
        );
    }

    #action(label: string, method: string, extra: Record<string, JsonValue>): void {
        if (!this.#acc || !this.channel) return;
        this.#store.backend.request('muc3', method, { acc: this.#acc, jid: this.channel, ...extra }).then(
            () => this.#state.error && this.#patch({ error: '' }),
            (err: unknown) => {
                const why = reason(err);
                this.#patch({ error: why });
                this.onActionFailed(label, why);
            },
        );
    }

    #clear(): void {
        this.#gen++;
        this.#patch({ info: null, members: [], error: '' });
    }

    #patch(part: Partial<ChannelState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

// -- the account-wide side -------------------------------------------------

/** A §7.3 event as the chat page shows it for a moment: which channel, what happened, when. */
export interface ChannelNotice {
    acc: string;
    /** The channel's bare JID. */
    jid: string;
    text: string;
    at: number;
}

/** A `muc3 <Invite>`: someone asked us into a channel we are not in. */
export interface ChannelInvite {
    acc: string;
    jid: string;
    from: string;
    reason: string;
    name: string;
}

/** How long an event's line stays on the chat page. */
export const NOTICE_MS = 6000;

/**
 * What every channel of every account shares: the metadata the chat page
 * needs without a details sheet open (the semi-anonymity notice), the
 * transient line for each §7.3 event, and the invitations. One per store
 * (`store.feature('muc3', ...)`).
 *
 * `infoFor` asks `muc3 info` once per channel and then follows `<Info>`,
 * `<Joined>` and `<Left>`; a chat that is not a channel is never asked about.
 */
export class Muc3Channels {
    #store: Store;
    #info = new Map<string, ChannelInfo | null>();
    #asked = new Set<string>();
    #notices = new Map<string, ChannelNotice>();
    #listeners = new Set<() => void>();
    #timers = new Map<string, ReturnType<typeof setTimeout>>();
    /** Told about an invitation; the feature module turns it into a dialog. */
    onInvite: (invite: ChannelInvite) => void = () => {};
    /** Told about an `<Error>` for the account; the feature module toasts it. */
    onError: (acc: string, jid: string, text: string) => void = () => {};

    constructor(store: Store) {
        this.#store = store;
        const on = (name: string, fn: (args: Record<string, JsonValue>) => void) =>
            store.backend.on('muc3', name, fn);
        on('Info', (a) => {
            const info = readInfo(a);
            if (info) this.#set(str(a.acc), roomOf(str(a.jid)), { ...info, jid: info.jid || roomOf(str(a.jid)) });
        });
        on('Joined', (a) => this.#ask(str(a.acc), roomOf(str(a.jid))));
        on('Left', (a) => {
            const key = this.#key(str(a.acc), roomOf(str(a.jid)));
            this.#info.delete(key);
            this.#asked.delete(key);
            this.#changed();
        });
        on('Subject', (a) => {
            const key = this.#key(str(a.acc), roomOf(str(a.jid)));
            const info = this.#info.get(key);
            if (info) this.#set(str(a.acc), roomOf(str(a.jid)), { ...info, subject: str(a.subject) });
        });
        on('Event', (a) => {
            const e = readEvent(a);
            const jid = roomOf(e.jid);
            const key = this.#key(e.acc, jid);
            const info = this.#info.get(key);
            if (e.kind === 'subject' && info) this.#set(e.acc, jid, { ...info, subject: e.value });
            this.#notice({ acc: e.acc, jid, text: eventText(e), at: Date.now() });
        });
        on('Invite', (a) =>
            this.onInvite({
                acc: str(a.acc),
                jid: roomOf(str(a.jid)),
                from: str(a.from),
                reason: str(a.reason),
                name: str(a.name),
            }),
        );
        on('Error', (a) => this.onError(str(a.acc), roomOf(str(a.jid)), str(a.text) || str(a.condition) || 'error'));
        store.onConnected((acc) => {
            // The Qt re-read rule: what was answered before the connection
            // may be stale, so every channel asked about is asked again.
            for (const key of [...this.#asked]) {
                if (key.startsWith(`${acc}\n`)) this.#ask(acc, key.slice(acc.length + 1), true);
            }
        });
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The channel's metadata, asking once; `undefined` while unknown, `null` when the module has none. */
    infoFor(acc: string, jid: string): ChannelInfo | null | undefined {
        const bare = roomOf(jid);
        const key = this.#key(acc, bare);
        if (!this.#asked.has(key)) this.#ask(acc, bare);
        return this.#info.get(key);
    }

    /** The newest event of a channel, while it is still fresh. */
    noticeFor(acc: string, jid: string): ChannelNotice | undefined {
        const n = this.#notices.get(this.#key(acc, roomOf(jid)));
        return n && Date.now() - n.at < NOTICE_MS ? n : undefined;
    }

    dismiss(acc: string, jid: string): void {
        const key = this.#key(acc, roomOf(jid));
        if (!this.#notices.delete(key)) return;
        clearTimeout(this.#timers.get(key));
        this.#timers.delete(key);
        this.#changed();
    }

    /** Accept an invitation: `muc3 join` with the channel's default nick. */
    join(acc: string, jid: string, nick = '', password = ''): Promise<unknown> {
        return this.#store.backend.request('muc3', 'join', {
            acc,
            jid: roomOf(jid),
            ...(nick ? { nick } : {}),
            ...(password ? { password } : {}),
        });
    }

    leave(acc: string, jid: string): Promise<unknown> {
        return this.#store.backend.request('muc3', 'leave', { acc, jid: roomOf(jid) });
    }

    #key(acc: string, jid: string): string {
        return `${acc}\n${jid}`;
    }

    #ask(acc: string, jid: string, again = false): void {
        if (!acc || !jid) return;
        const key = this.#key(acc, jid);
        if (this.#asked.has(key) && !again) return;
        this.#asked.add(key);
        this.#store.backend.request<unknown>('muc3', 'info', { acc, jid }).then(
            (v) => this.#set(acc, jid, readInfo(v)),
            () => this.#set(acc, jid, null),
        );
    }

    #set(acc: string, jid: string, info: ChannelInfo | null): void {
        const key = this.#key(acc, jid);
        this.#asked.add(key);
        this.#info.set(key, info);
        this.#changed();
    }

    #notice(n: ChannelNotice): void {
        const key = this.#key(n.acc, n.jid);
        clearTimeout(this.#timers.get(key));
        this.#notices.set(key, n);
        this.#timers.set(
            key,
            setTimeout(() => {
                if (this.#notices.get(key) === n) {
                    this.#notices.delete(key);
                    this.#changed();
                }
            }, NOTICE_MS),
        );
        this.#changed();
    }

    #changed(): void {
        for (const fn of [...this.#listeners]) {
            try {
                fn();
            } catch (err) {
                console.error('anotherim: a muc3 listener threw', err);
            }
        }
    }
}

export function muc3Channels(store: Store): Muc3Channels {
    return store.feature('muc3', (s) => new Muc3Channels(s));
}
