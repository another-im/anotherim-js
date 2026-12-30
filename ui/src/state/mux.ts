import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import type { MuxPermission } from '../protocol/generated/api.js';
import { isNickCharsRefusal } from './nick-chars.js';
import { errorCondition, rawReason, reason } from './reason.js';
import type { ChatEntry } from '../protocol/model.js';
import { shownJid } from '../protocol/jid.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import {
    asChild,
    channelOrder,
    isCategoryHead,
    isRow,
    roomRows,
    roomWorkspaceRows,
    presetChange,
    slugOf,
    type MuxChannel,
    type MuxInvite,
    type MuxJoined,
    type MuxJoinModel,
    type MuxListing,
    type MuxOverwrites,
    type MuxPermissions,
    type MuxPreset,
    type MuxPreview,
    type MuxCreated,
    type MuxRoom,
    type MuxRoomState,
    type MuxService,
    type MuxTemplate,
    type MuxSubscription,
    type MuxDefaultRule,
    type MuxDefaultRules,
    type MuxParticipant,
    type MuxParticipants,
    type ListItem,
    MUX_DEFAULT_SUBSCRIPTIONS,
    guestJidsOf,
    isEncryptedChannel,
    modeMismatch,
    shownLevel,
    type MuxLevel,
    type MuxUnread,
    endedRow,
} from '../protocol/mux.js';
import { chatLevel, isMuted, mutes, type ChatLevel } from './mute.js';
import { categoryRules, normJid } from './tag-filter.js';
import { workspaces } from './workspaces.js';
import { featuresOfRefusal } from '../protocol/requires.js';
import { wireBool } from '../protocol/coerce.js';
import { missingFeatures, needsAppText } from './requires.js';
import { chatActions } from './chat-actions.js';
import { chatlistView } from './chatlist-view.js';
import { steadily } from './batch.js';
import { bookmarks } from './bookmarks.js';
import { muxVoice } from './mux-voice.js';
import { roomFollow } from './room-follow.js';
import { joiningHere, leavingHere } from './rooms-in.js';
import { roomDms } from './mux-dms.js';
import { gatewayBehind, throughGateway } from './through-gateway.js';
import { WEB_APPS, guestWebLink, isGuestAccount, roomServer, webAppOf } from './guest-link.js';
import { Observable, errorText } from './observable.js';
import type { Store } from './store.js';
import { localJson, localSet, localSetJson } from './local.js';
import { BackendError } from '../protocol/backend.js';
import type { MsgKey } from '../protocol/message-key.js';
import { BEGUN_KEY, CONFLICTS_KEY, FOLDS_KEY, UNFOLDED_KEY } from './local-keys.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

/** What a join came to: in, filed for a moderator (a knock room), or refused with the room's words. */
export type MuxJoinResult = { ok: true; joined: MuxJoined } | { ok: false; knocked: true } | { ok: false; knocked: false; error: string; nickRefused?: boolean };

export interface MuxCreateOptions {
    service: string;
    name: string;
    slug?: string;
    description?: string;
    public: boolean;
    join_model: MuxJoinModel;
    template: MuxTemplate;
    /** Its own chat's encryption, for good; left out where the service has no such choice (protocol/mux.ts lobbyEncryptable). */
    encryption?: 'omemo' | 'none';
}

export interface MuxInviteOptions {
    channel?: string;
    /** Seconds the link lives; 0 for the service's longest. */
    expire?: number;
    /** How many may use it; 0 for the service's most. */
    uses?: number;
    grant?: 'member' | 'admin';
    hats?: string[];
    label?: string;
}

interface Account {
    services?: MuxService[] | null;
    /** Services of other servers read one by one (`mux service`): null for one that is none or did not answer. */
    foreign?: Map<string, MuxService | null>;
    servicesAsking?: boolean;
    servicesRead?: Promise<void>;
    /** When a failed read may be tried again (ms): not on every redraw while offline. */
    servicesRetry?: number;
    rooms: Map<string, MuxRoom>;
    channels: Map<string, MuxChannel[]>;
    /** Our permissions by room or channel JID (lower case). */
    perms: Map<string, MuxPermissions>;
    /** The permissions a room's service knows (`mux catalogue`), by room. */
    catalogues: Map<string, MuxPermission[]>;
    asking: Set<string>;
    /** Rooms whose join waits for a moderator. */
    knocked: Set<string>;
    /** The last `<JoinRefused>` per room: its conditions, which the join's error words do not carry. */
    refusals: Map<string, { condition: string; app: string }>;
    /** Rooms we joined or left this session (`mux join`, `<Joined>`, `leave`, `<Left>`): true for in. */
    membership: Map<string, boolean>;
    /** When a failed read may be asked again (ms), by what was asked (`asking`'s keys). */
    retryAt: Map<string, number>;
    /** When a room's facts (`r`) and members (`m`) were last read (ms), by `asking`'s keys. */
    readAt: Map<string, number>;
    /** Our subscriptions by room (mux-0 §8.2), read when first asked, kept by the join, our changes and <SubscriptionsChanged>. */
    subs: Map<string, MuxSubscription[]>;
    /** A room's rules of default subscriptions, read when first asked. */
    rules: Map<string, MuxDefaultRules>;
    /** A room's members (`mux participants`), read when first asked, page by page. */
    members: Map<string, MemberList>;
    /** By channel: whether its guests see the members' addresses (its #channel form's `guest-jids`), read when a manager's sheet asks. */
    guestJids: Map<string, boolean>;
    /** What a room said is unread by channel (`mux summary`), read as we join it and as its page opens. */
    said: Map<string, Map<string, MuxUnread>>;
    /** When each room was asked for it (ms). */
    saidAt: Map<string, number>;
    /** The rooms whose last question got no answer. */
    unsaid: Set<string>;
    /** The question out for it. */
    saidRun: Map<string, Promise<void>>;
    /** The answer to a join the user asked for, until its channels are joined (state/mux-named.ts). */
    answers: Map<string, MuxJoined>;
}

/** The members of a room read so far: the pages in order, how many there are, where the next page starts. */
export interface MemberList {
    list: MuxParticipant[];
    /** How many the room says it has; -1 when it does not say. */
    count: number;
    /** The last page's last occupant id; '' once the last page is in. */
    after: string;
}

/** How many members one page asks for. */
export const MEMBERS_PAGE = 100;

/** How long a change of who belongs waits before the members are read again, so a burst asks once. */
const MEMBERS_SOON_MS = 1000;
/** An answer for our levels in a room this old at most serves the next that asks (`readSubscriptions`). */
const SUBS_SHARED_MS = 3000;
/** Facts and members of a room we were in already, read this lately, are not read again as its join is answered. */
const JUST_READ_MS = 30_000;

/** The fold state of the nested list older versions kept (the list nests no more), removed once from this device. */
const OLD_FOLD_KEYS = ['aim.mux.collapsed', 'aim.mux.expanded', 'aim.mux.open'];

/** The dialog kind of a room's page, the space panel (views/mux-space.ts). */
export const SPACE_KIND = 'mux-space';

function foldKey(acc: string, room: string): string {
    return `${normJid(acc)} ${roomOf(room).toLowerCase()}`;
}

function dropOldFolds(): void {
    for (const k of OLD_FOLD_KEYS) localSet(k, null);
}

/**
 * A knock filed (mux-0 §8): the join refused with registration-required
 * and the service's <approval-required/>, as `mux <JoinRefused>` names
 * them. A bare registration-required (a room that wants registering) is
 * not a request filed.
 */
export function isKnock(condition: string, app: string): boolean {
    return condition === 'registration-required' && app === 'approval-required';
}

/** How long a channel's row is waited for after its first join before its chat opens anyway. */
const ROW_WAIT_MS = 1500;

/** How long a changed right waits for its like from the room's other channels before the list is read again. */
const CHANNELS_SOON_MS = 300;
/** How long a send waits for the channel to say what we may do there before it goes by what is known. */
const RIGHTS_WAIT_MS = 3000;
/** How long a failed read (a room, its channels, permissions, rules) waits before it is asked again. */
const RETRY_MS = 30_000;

/**
 * MUX rooms for the page (libtacky's `mux` module): the services of the
 * account's server, a room's facts, its channels and our permissions there,
 * and the verbs -- create a room or a channel, change the room, join or
 * leave it, make invite links, read the card a link opens, and a channel's
 * overwrites as one of four presets. Read when first asked; the module's
 * events (`<RoomChanged>`, `<ChannelsChanged>`, `<PermissionsChanged>`,
 * `<Joined>`, `<Left>`) keep it current. The chat of a channel is the muc
 * module's, joined through the bookmarks as any room.
 */
export class Mux extends Observable {
    #store: Store;
    #accounts = new Map<string, Account>();

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            // Its room's page goes with it (RVK-4): no channels, a "+" asking a missing account.
            const p = this.page;
            if (p && normJid(p.acc) === normJid(acc)) this.openPage('', null);
            // Read again: what they held of it goes from the browser's storage (local-keys.ts).
            this.#foldsRead = null;
            this.#unfoldedRead = null;
            if (dropAccount(acc, this.#accounts, this.#ruleJoined)) this.changed();
        });
        dropOldFolds();
        // The channels each room shows in the list come with its bookmark.
        // Theirs move with every room joined, and our permissions are told of each: once for a burst.
        const soon = steadily(() => this.changed());
        bookmarks(store).subscribe(soon);
        // The channels the workspaces' category rules take are joined as they come.
        workspaces(store).subscribe(this.#ruleSync);
        workspaces(store).subscribe(this.#frontChanged);
        store.subscribe(this.#ruleSync);
        store.subscribe(() => this.#lookAgain());
        this.subscribe(this.#ruleSync);
        const on = (name: string, fn: (a: Record<string, JsonValue>, s: Account) => void) =>
            store.backend.on('mux', name, (a: Record<string, JsonValue>) => {
                fn(a, this.#account(String(a.acc ?? '')));
                if (name === 'PermissionsChanged') soon();
                else this.changed();
            });
        on('RoomChanged', (a, s) => {
            const room = low(String(a.room ?? ''));
            if (a.gone === true || a.gone === 1) {
                s.rooms.delete(room);
                s.channels.delete(room);
                this.#pageGone(String(a.acc ?? ''), room);
                void workspaces(store).roomLeft(String(a.acc ?? ''), room);
            } else if (s.rooms.has(room)) void this.refreshRoom(String(a.acc ?? ''), room);
            if (s.members.has(room)) void this.refreshMembers(String(a.acc ?? ''), room);
        });
        // A room or a channel says another encryption than this device holds: it is encrypted here for good, and the user is told.
        on('ModeConflict', (a) => this.#modeConflict(String(a.acc ?? ''), low(String(a.room ?? '')), low(String(a.channel ?? '')), String(a.claimed ?? '')));
        // Told before the join's error frame, so the join's catch finds it.
        on('JoinRefused', (a, s) => {
            s.refusals.set(low(String(a.room ?? '')), { condition: String(a.condition ?? ''), app: String(a.app ?? '') });
        });
        on('ChannelsChanged', (a, s) => {
            const room = low(String(a.room ?? ''));
            if (s.channels.has(room)) void this.refreshChannels(String(a.acc ?? ''), room);
        });
        on('SubscriptionsChanged', (a, s) => {
            const room = low(String(a.room ?? ''));
            this.subscriptionsMoved(String(a.acc ?? ''), room);
            if (Array.isArray(a.subscriptions)) this.#mergeSubs(s, room, a.subscriptions as unknown as MuxSubscription[]);
        });
        on('PermissionsChanged', (a, s) => {
            const where = low(String(a.channel || a.room || ''));
            if (!where || !Array.isArray(a.allow)) return;
            const before = s.perms.get(where)?.version;
            const now = String(a.version ?? '');
            s.perms.set(where, { allow: a.allow.map(String), version: String(a.version ?? ''), until: Number(a.until ?? 0) || 0 });
            s.retryAt.delete(`p ${where}`);
            // A hat or an overwrite moved, and maybe which channels we see: services up to 0.4-rc4 do not say so in the room's list.
            if (before !== undefined && before !== now) this.#channelsSoon(String(a.acc ?? ''), low(String(a.room ?? '')));
            // The version is the whole room's: the channel in front may have changed with it.
            const front = this.#openChannel.split(' ')[1] ?? '';
            const had = front !== where && s.channels.get(low(String(a.room ?? '')))?.some((c) => low(c.jid) === front) ? s.perms.get(front) : undefined;
            if (had && had.version !== now) this.#lookAgain(true);
        });
        on('Joined', (a, s) => {
            const room = low(String(a.room ?? ''));
            s.knocked.delete(room);
            // A member's join (one each connect, state/mux-named.ts) makes no member of anyone: what was read right before it stands.
            const stood = s.rooms.get(room)?.member === true;
            const just = (what: string) => stood && Date.now() - (s.readAt.get(`${what} ${room}`) ?? 0) < JUST_READ_MS;
            if (s.rooms.has(room) && !just('r')) void this.refreshRoom(String(a.acc ?? ''), room);
            s.membership.set(room, true);
            if (s.members.has(room) && !just('m')) void this.refreshMembers(String(a.acc ?? ''), room);
            void this.refreshUnread(String(a.acc ?? ''), room);
        });
        on('Left', (a, s) => {
            const room = low(String(a.room ?? ''));
            if (s.rooms.has(room)) void this.refreshRoom(String(a.acc ?? ''), room);
            for (const k of [...s.perms.keys()]) if (k === room || s.channels.get(room)?.some((c) => low(c.jid) === k)) s.perms.delete(k);
            s.membership.set(room, false);
            s.said.delete(room);
            s.answers.delete(room);
        });
        // Who belongs changed, which the service tells in the chat alone: a ban, a kick, another standing, or someone not on the list yet.
        const moved = (a: Record<string, JsonValue>, unlisted = '') => {
            const acc = String(a.acc ?? '');
            const s = this.#account(acc);
            const jid = low(String(a.jid ?? ''));
            const channel = store.state.chats.find((c) => !!c.mux_room && low(c.jid) === jid && chatAcc(c, store.state.activeAccount) === acc);
            const room = channel?.mux_room ? low(channel.mux_room) : jid;
            const held = s.members.get(room);
            if (!held || (unlisted && (held.after || held.list.some((p) => p.occupant_id === unlisted)))) return;
            this.#membersSoon(acc, room);
        };
        for (const name of ['Banned', 'Kicked', 'AffiliationChanged']) store.backend.on('muc', name, (a: Record<string, JsonValue>) => moved(a));
        store.backend.on('muc', 'Presence', (a: Record<string, JsonValue>) => {
            const id = (a.occupant as { occupant_id?: JsonValue } | undefined)?.occupant_id;
            if (id) moved(a, String(id));
        });
        store.backend.on('muc', 'Joined', (a: Record<string, JsonValue>) => {
            const acc = String(a.acc ?? '');
            const ch = low(String(a.jid ?? ''));
            if (this.#begunAt(acc, ch) !== undefined || this.#starting.has(foldKey(acc, ch))) return;
            for (const said of this.#accounts.get(acc)?.said.values() ?? []) said.delete(ch);
        });
        store.backend.on('message', 'OwnRead', (a: Record<string, JsonValue>) => {
            const acc = String(a.acc ?? '');
            const jid = String(a.jid ?? '');
            const at = jid.endsWith('?join') ? this.#begunAt(acc, low(jid)) : undefined;
            if (at !== undefined && Number(a.timestamp) > at) this.#begunOver(acc, jid);
        });
        // What a channel that started read had missed is filed: its row counts lines the room's number, asked for before, has in it too.
        store.backend.on('message', 'CatchupDone', (a: Record<string, JsonValue>) => {
            const acc = String(a.acc ?? '');
            const jid = String(a.jid ?? '');
            if (!jid.endsWith('?join') || !Number(a.count) || this.#begunAt(acc, low(jid)) === undefined) return;
            const room = store.state.chats.find((c) => c.groupchat && low(c.jid) === low(jid) && chatAcc(c, store.state.activeAccount) === acc)?.mux_room;
            if (room) this.#recount(acc, low(room));
        });
        if (typeof window !== 'undefined') window.addEventListener('focus', this.#focused);
        // A reconnect: what failed to be read is asked again at once.
        store.backend.on('conn', 'State', (a: Record<string, JsonValue>) => {
            const s = this.#accounts.get(String(a.acc ?? ''));
            // An answer nobody took is not the next stream's.
            if (a.state !== 'connected') {
                this.#subsRead.clear();
                return void s?.answers.clear();
            }
            if (s?.retryAt.size) {
                const held = [...s.retryAt.keys()].filter((x) => x.startsWith('c ') && s.channels.has(x.slice(2)));
                s.retryAt.clear();
                for (const x of held) s.retryAt.set(x, 0);
                this.changed();
            }
        });
    }

    /**
     * Told once on this device for each word a room or channel changed to
     * (libtacky tells it at every start), with the way to it; a voice
     * channel, which has no chat to open, in passing.
     */
    #modeConflict(acc: string, room: string, jid: string, claimed: string): void {
        const lobby = jid === room;
        const ch = this.channel(acc, room, jid);
        const name = lobby ? this.roomName(acc, room) : ch?.name || shownJid(jid);
        const words = t('{channel} changed its encryption. Messages here are encrypted.', { channel: name });
        const k = foldKey(acc, jid);
        const kept = localJson(CONFLICTS_KEY);
        const told = (kept && typeof kept === 'object' ? kept : {}) as Record<string, string>;
        if (told[k] === claimed) return;
        localSetJson(CONFLICTS_KEY, { ...told, [k]: claimed });
        if (ch?.kind === 'voice') {
            this.#store.ui.toast(words, 8000);
            return;
        }
        void this.#store.ui.confirm({ title: words, confirm: t('Open') }).then((ok) => {
            if (ok) void this.openChannel(acc, jid);
        });
    }

    #account(acc: string): Account {
        let s = this.#accounts.get(acc);
        if (!s) {
            s = {
                rooms: new Map(),
                channels: new Map(),
                perms: new Map(),
                catalogues: new Map(),
                asking: new Set(),
                knocked: new Set(),
                refusals: new Map(),
                membership: new Map(),
                retryAt: new Map(),
                readAt: new Map(),
                subs: new Map(),
                rules: new Map(),
                members: new Map(),
                guestJids: new Map(),
                said: new Map(),
                saidAt: new Map(),
                unsaid: new Set(),
                saidRun: new Map(),
                answers: new Map(),
            };
            this.#accounts.set(acc, s);
        }
        return s;
    }

    #ask<T>(method: string, args: Record<string, JsonValue>): Promise<T> {
        if (method === 'set_subscription') this.subscriptionsMoved(String(args.acc ?? ''), String(args.room ?? ''));
        return this.#store.backend.request<T>('mux', method, args);
    }

    /**
     * Whether a channel's guests with an account see the members' real
     * addresses there (mux-0 §6 `guest-jids`, §8.1: an OMEMO chat of a room
     * taking guests); false until read. libtacky's `mux room` leaves the
     * field out, so the channel's own disco#info is read (`refreshGuestJids`).
     */
    guestJids(acc: string, channel: string): boolean {
        return this.#account(acc).guestJids.get(low(channel)) === true;
    }

    /** Read a channel's `guest-jids` again (a manager's sheet opening); false on any failure. */
    async refreshGuestJids(acc: string, channel: string): Promise<boolean> {
        const s = this.#account(acc);
        const k = low(channel);
        if (!acc || !k) return false;
        let on = false;
        try {
            on = guestJidsOf(await this.#store.backend.request<JsonValue>('disco', 'info', { acc, jid: k }));
        } catch {
            // No answer: nothing to say.
        }
        if (s.guestJids.get(k) !== on) {
            s.guestJids.set(k, on);
            this.changed();
        }
        return on;
    }

    /** The account's MUX services; null until read (asked once, again after a failure). */
    services(acc: string): MuxService[] | null {
        void this.#loadServices(acc);
        return this.#account(acc).services ?? null;
    }

    #loadServices(acc: string): Promise<void> {
        const s = this.#account(acc);
        if (s.services !== undefined || !acc) return Promise.resolve();
        if (s.servicesAsking && s.servicesRead) return s.servicesRead;
        if (Date.now() < (s.servicesRetry ?? 0)) return Promise.resolve();
        s.servicesAsking = true;
        return (s.servicesRead = this.#ask<MuxService[]>('services', { acc })
            .then((list) => void (s.services = Array.isArray(list) ? list : []))
            .catch(() => void (s.servicesRetry = Date.now() + 60_000))
            .finally(() => {
                s.servicesAsking = false;
                this.changed();
            }));
    }

    /**
     * Whether `room` is a MUX room as far as the account knows without
     * asking the room: on one of its server's MUX services (read from the
     * account's own server when not yet), or read as one already.
     */
    async knownRoom(acc: string, room: string): Promise<boolean> {
        const k = low(room);
        const r = this.#account(acc).rooms.get(k);
        if (r?.is_room || r?.token_invite) return true;
        await this.#loadServices(acc);
        const domain = k.split('@')[1] ?? '';
        return !!domain && (this.#account(acc).services ?? []).some((x) => x.jid.toLowerCase() === domain);
    }

    /**
     * The MUX service JID names, by what the account knows: one of its own
     * server's (`services`), else one of another server read once
     * (`mux service`, asked on first use; null meanwhile and for one that
     * is none or did not answer).
     */
    serviceOf(acc: string, service: string): MuxService | null {
        const k = low(service);
        const own = (this.services(acc) ?? []).find((x) => x.jid.toLowerCase() === k);
        if (own) return own;
        if (this.services(acc) === null || !k || k.includes('@')) return null;
        const s = this.#account(acc);
        s.foreign ??= new Map();
        if (!s.foreign.has(k)) {
            s.foreign.set(k, null);
            void this.#ask<MuxService>('service', { acc, jid: k })
                .then((x) => void s.foreign!.set(k, x && typeof x === 'object' ? x : null))
                .catch(() => undefined)
                .finally(() => this.changed());
        }
        return s.foreign.get(k) ?? null;
    }

    /**
     * Where a service's guests sign in from a browser link, or '' when they
     * cannot (guests are bound to the room's own server): the service's policy
     * names anonymous logins of its server (`anonymous_users`, which an
     * operator without them sets empty) and the web app whose guest page
     * takes them (`web`, mux -web), on any server; a service that names
     * none (one before -web) falls back to the built-in WEB_APPS entry for
     * its server (another.im's). Nothing else is probed.
     */
    guestBaseOf(acc: string, service: string): string {
        const svc = this.serviceOf(acc, service);
        if (!svc?.policy?.anonymous_users) return '';
        return webAppOf(svc.policy.web) || WEB_APPS[roomServer(svc.jid)] || '';
    }

    /** The service where Invite a guest makes its meeting: one we may create on whose guests can come; null while the services are read, '' for none. */
    guestService(acc: string): string | null {
        const all = this.creatable(acc);
        if (!all) return null;
        return all.find((x) => this.guestBaseOf(acc, x.jid))?.jid ?? '';
    }

    /**
     * A room's browser link for a token, or '' when guests cannot use one:
     * the room takes guests (`guests`, mux-0 §8.1) and its service's guests
     * can sign in from a web app it names (guestBaseOf), on whatever server
     * the room is. A classic MUC room is never one.
     */
    guestLink(acc: string, room: string, token: string, voice = ''): string {
        const k = low(room);
        if (!token || this.#account(acc).rooms.get(k)?.guests !== true) return '';
        const base = this.guestBaseOf(acc, k.split('@')[1] ?? '');
        return base ? guestWebLink(base, { room: k, token, ...(voice ? { voice: low(voice) } : {}) }) : '';
    }

    /** The policy of the service a room is on, when that service is one the account's server lists. */
    policyOf(acc: string, room: string): MuxService['policy'] | undefined {
        const domain = low(room).split('@')[1] ?? '';
        return (this.services(acc) ?? []).find((x) => x.jid.toLowerCase() === domain)?.policy;
    }

    /** Destroy the room and all its channels (owners): '' when done, else the room's words. */
    async destroy(acc: string, room: string): Promise<string> {
        const why = await this.#run(acc, 'destroy', { room: low(room) });
        if (!why) {
            const s = this.#account(acc);
            s.membership.set(low(room), false);
            for (const c of this.rowsOf(acc, room)) roomFollow(this.#store).left(acc, c.jid);
            this.#pageGone(acc, room);
            void workspaces(this.#store).roomLeft(acc, room);
            this.changed();
        }
        return why;
    }

    /** The services where this account may make a room. */
    creatable(acc: string): MuxService[] | null {
        const all = this.services(acc);
        return all ? all.filter((x) => x.may_create !== false) : null;
    }

    /** A service's public rooms, asked each time. */
    async listing(acc: string, service: string): Promise<MuxListing[]> {
        const list = await this.#ask<MuxListing[]>('rooms', { acc, service });
        return Array.isArray(list) ? list : [];
    }

    /**
     * A room's facts and our standing there (`member`; for a member, whether
     * we hold everything, from our permissions, asked here); null until read.
     */
    room(acc: string, room: string): MuxRoomState | null {
        const s = this.#account(acc);
        const k = low(room);
        const r = s.rooms.get(k);
        if (!r && this.#may(s, `r ${k}`) && acc) void this.refreshRoom(acc, k);
        if (!r) return null;
        const member = this.member(acc, k);
        const p = member ? this.permissions(acc, k) : null;
        return {
            ...r,
            member,
            // The room's word for our affiliation; else (a service that does not say) whether we hold everything.
            ...(typeof r.member === 'boolean' ? { owner: r.affiliation === 'owner' } : p ? { owner: p.allow.includes('administrator') } : {}),
            ...(s.knocked.has(k) ? { knocked: true } : {}),
        };
    }

    /** Whether a draw may ask for `what`: not while it is asked, nor soon after it failed (each answer draws again). */
    #may(s: Account, what: string): boolean {
        return !s.asking.has(what) && Date.now() >= (s.retryAt.get(what) ?? 0);
    }

    /** The room's facts could not be read: the page says so, with Try again (`refreshRoom`). */
    roomFailed(acc: string, room: string): boolean {
        const s = this.#account(acc);
        const k = low(room);
        return !s.rooms.has(k) && !s.asking.has(`r ${k}`) && s.retryAt.has(`r ${k}`);
    }

    async refreshRoom(acc: string, room: string): Promise<MuxRoom | null> {
        const s = this.#account(acc);
        const k = low(room);
        s.asking.add(`r ${k}`);
        try {
            // As the answer comes: the room gone right behind it is newer.
            await this.#store.backend.taken(this.#ask<MuxRoom>('room', { acc, jid: k }), (r) => {
                if (!r || typeof r !== 'object') throw new Error('no room');
                s.rooms.set(k, { ...r, jid: r.jid || k });
                s.readAt.set(`r ${k}`, Date.now());
                s.retryAt.delete(`r ${k}`);
            });
            return s.rooms.get(k) ?? null;
        } catch {
            s.retryAt.set(`r ${k}`, Date.now() + RETRY_MS);
            return null;
        } finally {
            s.asking.delete(`r ${k}`);
            this.changed();
        }
    }

    /** A room's channels, in the room's order; null until read. */
    channels(acc: string, room: string): MuxChannel[] | null {
        const s = this.#account(acc);
        const k = low(room);
        const c = s.channels.get(k);
        // One held that could not be read again when it moved is asked for anew: libtacky tells of it once.
        if ((!c || s.retryAt.has(`c ${k}`)) && this.#may(s, `c ${k}`) && acc) void this.refreshChannels(acc, k);
        // Not read, and not asked again yet: none to show for now.
        return c ? channelOrder(c) : s.retryAt.has(`c ${k}`) ? [] : null;
    }

    /**
     * The channel JIDs of a room in its order, lower case, or null while
     * the room's channels were not read (the chat list's grouping, which
     * never asks for them: the room's page does). Worked out once per list read.
     */
    order(acc: string, room: string): string[] | null {
        const c = this.#account(acc).channels.get(low(room));
        if (!c) return null;
        let o = this.#orders.get(c);
        if (!o) this.#orders.set(c, (o = channelOrder(c).map((x) => low(x.jid))));
        return o;
    }

    #orders = new WeakMap<MuxChannel[], string[]>();

    /**
     * Whether we are a member of the room: joined or left this session, else
     * whether a channel of it is in the list with its bookmark joining (a
     * membership's lobby is). Our permissions say nothing of it: a public
     * room tells anyone what everyone may do.
     */
    member(acc: string, room: string): boolean {
        const k = low(room);
        const s = this.#account(acc);
        const known = s.membership.get(k);
        if (known !== undefined) return known;
        // The room says, from our <permissions/> there (libtacky since its mux rows of 1bc0c490).
        const told = s.rooms.get(k)?.member;
        if (typeof told === 'boolean') return told;
        // A service that does not say: a channel of it bookmarked and joining.
        return this.rowsOf(acc, k).some((c) => c.autojoin || c.room_state === 'joined' || c.room_state === 'joining');
    }

    /**
     * A room's members as far as read (`mux participants`, highest hat
     * first, then by nick), the first page asked for when first wanted;
     * null until it came. A refusal (not a member) reads as none.
     */
    members(acc: string, room: string): MemberList | null {
        const s = this.#account(acc);
        const k = low(room);
        const m = s.members.get(k);
        if (!m && !s.asking.has(`m ${k}`) && acc) void this.refreshMembers(acc, k);
        return m ?? null;
    }

    /** The first page of a room's members read again (a join, a leave, the panel opened). */
    async refreshMembers(acc: string, room: string): Promise<void> {
        await this.#readMembers(acc, low(room), '');
    }

    #memberTimers = new Map<string, ReturnType<typeof setTimeout>>();

    /** The same a moment on, once for a burst (several come in or are put out together). */
    #membersSoon(acc: string, room: string): void {
        const key = `${acc} ${room}`;
        if (this.#memberTimers.has(key)) return;
        this.#memberTimers.set(
            key,
            setTimeout(() => {
                this.#memberTimers.delete(key);
                void this.refreshMembers(acc, room);
            }, MEMBERS_SOON_MS),
        );
    }

    /** The next page of a room's members, after those read. */
    async moreMembers(acc: string, room: string): Promise<void> {
        const k = low(room);
        const after = this.#account(acc).members.get(k)?.after;
        if (after) await this.#readMembers(acc, k, after);
    }

    async #readMembers(acc: string, k: string, after: string): Promise<void> {
        const s = this.#account(acc);
        const key = `m ${k}`;
        if (s.asking.has(key)) return;
        s.asking.add(key);
        try {
            const page = await this.#ask<MuxParticipants>('participants', { acc, room: k, max: MEMBERS_PAGE, ...(after ? { after } : {}) });
            const got = Array.isArray(page?.participants) ? page.participants : [];
            const before = after ? (s.members.get(k)?.list ?? []) : [];
            const seen = new Set(before.map((p) => p.occupant_id));
            const list = [...before, ...got.filter((p) => !seen.has(p.occupant_id))];
            const count = typeof page?.count === 'number' ? page.count : -1;
            // Another page while this one was full and the room says there are more (or does not say).
            const more = got.length >= MEMBERS_PAGE && (count < 0 || list.length < count) && !!page?.last;
            s.members.set(k, { list, count, after: more ? String(page.last) : '' });
            s.readAt.set(key, Date.now());
        } catch {
            if (!s.members.has(k)) s.members.set(k, { list: [], count: 0, after: '' });
        } finally {
            s.asking.delete(key);
            this.changed();
        }
    }

    /** The pattern the room's service gives its guests' addresses (its policy's `anonymous_users`), or null. */
    guestPattern(acc: string, room: string): RegExp | null {
        const p = this.policyOf(acc, room)?.anonymous_users;
        if (!p) return null;
        try {
            return new RegExp(p);
        } catch {
            return null;
        }
    }

    /** A channel as its room lists it. */
    channel(acc: string, room: string, jid: string): MuxChannel | undefined {
        return this.#account(acc).channels.get(low(room))?.find((c) => low(c.jid) === low(jid));
    }

    async refreshChannels(acc: string, room: string): Promise<void> {
        const s = this.#account(acc);
        const k = low(room);
        s.asking.add(`c ${k}`);
        try {
            const list = await this.#ask<MuxChannel[]>('channels', { acc, room: k });
            s.channels.set(k, Array.isArray(list) ? list : []);
            s.retryAt.delete(`c ${k}`);
            this.#sightMoved(acc, k);
        } catch {
            s.retryAt.set(`c ${k}`, Date.now() + RETRY_MS);
        } finally {
            s.asking.delete(`c ${k}`);
            this.changed();
        }
    }

    #channelTimers = new Map<string, ReturnType<typeof setTimeout>>();

    /** A room's channels read again a moment on, once for a change told in every channel we stand in. */
    #channelsSoon(acc: string, room: string): void {
        const key = `${acc} ${room}`;
        if (!this.#account(acc).channels.has(room) || this.#channelTimers.has(key)) return;
        this.#channelTimers.set(
            key,
            setTimeout(() => {
                this.#channelTimers.delete(key);
                void this.refreshChannels(acc, room);
            }, CHANNELS_SOON_MS),
        );
    }

    /** Our permissions in a room or a channel: from the join, an event, else asked once. */
    permissions(acc: string, jid: string): MuxPermissions | null {
        const s = this.#account(acc);
        const k = low(jid);
        const p = s.perms.get(k);
        if (!p && this.#may(s, `p ${k}`) && acc) void this.refreshPermissions(acc, k);
        return p ?? null;
    }

    /** The questions for our permissions that are out, by `acc jid`. */
    #permsRun = new Map<string, Promise<void>>();

    /**
     * Our permissions there asked again: services up to 0.4-rc4 tell a
     * change, in our presence, only where it changes our role too, and a
     * later one nobody who stands in no channel. One that
     * cannot be asked now leaves what is known.
     */
    refreshPermissions(acc: string, jid: string): Promise<void> {
        const s = this.#account(acc);
        const k = low(jid);
        const run = `${acc} ${k}`;
        const out = this.#permsRun.get(run);
        if (out) return out;
        s.asking.add(`p ${k}`);
        // As the answer comes: a <PermissionsChanged> right behind it is newer.
        const asked = this.#store.backend
            .taken(this.#ask<MuxPermissions>('permissions', { acc, jid: k }), (v) => {
                if (v && Array.isArray(v.allow)) s.perms.set(k, v);
                s.retryAt.delete(`p ${k}`);
            })
            // Not a verdict on membership (a public room answers anyone): asked again later, or at the next connect.
            .catch(() => void s.retryAt.set(`p ${k}`, Date.now() + RETRY_MS))
            .finally(() => {
                this.#permsRun.delete(run);
                s.asking.delete(`p ${k}`);
                this.changed();
            });
        this.#permsRun.set(run, asked);
        return asked;
    }

    #openChannel = '';
    /** The MUX channel in front asked again as it is opened, and as the window comes back to it. */
    #lookAgain = (force = false): void => {
        const { activeAccount: acc, openChat, chats, connState } = this.#store.state;
        const row = openChat ? chats.find((c) => !!c.mux_room && c.jid === openChat && chatAcc(c, acc) === acc) : undefined;
        const at = row && connState[acc] === 'connected' ? `${acc} ${low(row.jid)}` : '';
        if (at === this.#openChannel && !force) return;
        this.#openChannel = at;
        if (at) void this.refreshPermissions(acc, row!.jid);
    };

    /** Whether we hold `perm` there: undefined while unknown. */
    can(acc: string, jid: string, perm: string): boolean | undefined {
        const p = this.permissions(acc, jid);
        // Neither a permission nor a version: the service said nothing of ours (libtacky's answer without a <permissions/>).
        if (!p || (!p.allow.length && !p.version)) return undefined;
        return p.allow.includes(perm) || p.allow.includes('administrator');
    }

    /** The permissions the room's service knows, in its order: asked once, null until read. */
    catalogue(acc: string, room: string): MuxPermission[] | null {
        const s = this.#account(acc);
        const k = low(room);
        const c = s.catalogues.get(k);
        if (!c && this.#may(s, `g ${k}`) && acc) void this.refreshCatalogue(acc, k);
        return c ?? null;
    }

    async refreshCatalogue(acc: string, room: string): Promise<void> {
        const s = this.#account(acc);
        const k = low(room);
        s.asking.add(`g ${k}`);
        try {
            const list = await this.#ask<MuxPermission[]>('catalogue', { acc, room: k });
            s.catalogues.set(k, Array.isArray(list) ? list : []);
            s.retryAt.delete(`g ${k}`);
        } catch {
            s.retryAt.set(`g ${k}`, Date.now() + RETRY_MS);
        } finally {
            s.asking.delete(`g ${k}`);
            this.changed();
        }
    }

    /**
     * Whether the service keeps `perm` from us in a channel: it knows the
     * permission and does not name it among ours. False while either is
     * unknown, so nobody is held back by a guess.
     */
    withholds(acc: string, room: string, channel: string, perm: string): boolean {
        return this.can(acc, channel, perm) === false && !!this.catalogue(acc, room)?.some((p) => p.id === perm);
    }

    /** `withholds` by the service's answer of this moment, waited for `ms` at most; by what is known while there is no connection. */
    async withholdsNow(acc: string, room: string, channel: string, perm: string, ms = RIGHTS_WAIT_MS): Promise<boolean> {
        if (this.#store.state.connState[acc] === 'connected') {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const read = async () => {
                await this.refreshPermissions(acc, channel);
                if (this.can(acc, channel, perm) === false && !this.#account(acc).catalogues.has(low(room))) await this.refreshCatalogue(acc, room);
            };
            await Promise.race([read(), new Promise((r) => (timer = setTimeout(r, ms)))]);
            clearTimeout(timer);
        }
        return this.withholds(acc, room, channel, perm);
    }

    /**
     * Make a room; its JID, or throws with the service's words (a
     * `RoomMadeOtherwise` when it was made, but not with the encryption
     * asked for).
     */
    async create(acc: string, o: MuxCreateOptions): Promise<string> {
        let other = null as { jid: string; encryption: string } | null;
        const created = await this.#ask<MuxCreated>('create', {
            acc,
            service: o.service,
            name: o.name,
            ...(o.slug ? { slug: o.slug } : {}),
            ...(o.description ? { description: o.description } : {}),
            public: o.public,
            join_model: o.join_model,
            template: o.template,
            ...(o.encryption ? { encryption: o.encryption } : {}),
        }).catch((err: unknown) => {
            const m = modeMismatch(rawReason(err));
            if (!m?.jid) throw err;
            other = m;
            return { room: m.jid, channels: [] } as MuxCreated;
        });
        const { room } = await this.#created(acc, created, { name: o.name, description: o.description ?? '', join_model: o.join_model, public: o.public });
        if (other) throw new RoomMadeOtherwise(room, other.encryption);
        return room;
    }

    /**
     * Make a meeting for guests (Invite a guest): template `meeting` (the
     * lobby and a voice channel, guests let in), joined as any room we
     * make. Joined by invitation, not the template's open: in an open room
     * anyone with its address (which every link carries) comes in without a
     * token, so a link's uses, expiry and revocation would bind no one.
     * Answers the room and the link
     * the service made with it.
     */
    async createMeeting(acc: string, service: string, name: string): Promise<{ room: string; invite: MuxInvite | null }> {
        const created = await this.#ask<MuxCreated>('create', { acc, service, name, template: 'meeting', guests: true, join_model: 'invite' });
        return this.#created(acc, created, { name, description: '', join_model: 'invite', public: false, guests: true });
    }

    async #created(acc: string, created: MuxCreated, facts: Omit<MuxRoom, 'jid'>): Promise<{ room: string; invite: MuxInvite | null }> {
        const room = low(String(created?.room ?? ''));
        if (!room) throw new Error('no room');
        const s = this.#account(acc);
        if (Array.isArray(created.channels)) s.channels.set(room, created.channels);
        s.rooms.set(room, { jid: room, ...facts, is_room: true });
        s.membership.set(room, true);
        this.changed();
        // Its workspace, made once the channels are read.
        // <created/> names the channels; their places come with the space node.
        await this.refreshChannels(acc, room);
        // The creator is its owner and a member: its lobby joins as any room,
        // and so does every text channel the room was made with, so the
        // room's channels are chats from the start.
        chatActions(this.#store).joinRoom(acc, room);
        for (const c of this.channels(acc, room) ?? []) {
            const ch = low(c.jid);
            if (ch === room || missingFeatures(this.#store, acc, c).length) continue;
            if ((c.kind ?? 'text') === 'text') chatActions(this.#store).joinRoom(acc, ch);
            else if (c.kind === 'voice') void this.#joinVoiceChat(acc, ch);
        }
        return { room, invite: created.invite?.token ? created.invite : null };
    }

    /** Join a room (a token from a link, or none for an open room or a knock). */
    async join(acc: string, room: string, opts: { token?: string; nick?: string } = {}): Promise<MuxJoinResult> {
        const k = low(room);
        const s = this.#account(acc);
        try {
            const joined = await this.#ask<MuxJoined>('join', {
                acc,
                room: k,
                ...(opts.token ? { token: opts.token } : {}),
                ...(opts.nick ? { nick: opts.nick } : {}),
            });
            // A knock room may answer with the filed request rather than an error.
            if ((joined as { knocked?: unknown } | null)?.knocked) {
                s.knocked.add(k);
                this.changed();
                return { ok: false, knocked: true };
            }
            if (joined?.permissions) s.perms.set(k, joined.permissions);
            if (Array.isArray(joined?.subscriptions)) s.subs.set(k, joined.subscriptions.map((x) => ({ ...x, channel: low(x.channel) })));
            s.knocked.delete(k);
            s.membership.set(k, true);
            this.changed();
            chatActions(this.#store).joinRoom(acc, k, joined?.nick ?? opts.nick ?? '');
            // Every channel of it under the room in the list, and its workspace, once the channels are read;
            // then a channel the token was scoped to, joined too, as a room. A gateway's room names
            // those to join anew at each join: they are joined for the connection, with no
            // bookmark (state/mux-named.ts).
            s.answers.set(k, joined ?? {});
            void Promise.all([gatewayBehind(this.#store, acc, k), this.refreshChannels(acc, k)]).then(([gateway]) => {
                if (gateway) return;
                for (const sub of joined?.subscriptions ?? []) {
                    const c = low(sub.channel);
                    const listed = this.channel(acc, k, c);
                    if (c === k || sub.level === 'none' || missingFeatures(this.#store, acc, listed).length) continue;
                    // A voice channel's chat (listed at mentions by the service, mux-voice-0 §12) only where it has one.
                    if (listed?.kind === 'voice') void this.#joinVoiceChat(acc, c);
                    else chatActions(this.#store).joinRoom(acc, c);
                }
            });
            return { ok: true, joined: joined ?? {} };
        } catch (err) {
            const raw = rawReason(err);
            // A channel or room requiring what this client lacks (libtacky's missing_features): said as the app's line.
            const needs = featuresOfRefusal(raw);
            const why = needs && needs.length ? needsAppText(needs) : reason(err);
            const refused = s.refusals.get(k);
            s.refusals.delete(k);
            if (refused && isKnock(refused.condition, refused.app)) {
                s.knocked.add(k);
                this.changed();
                return { ok: false, knocked: true };
            }
            const nickRefused = isNickCharsRefusal(errorCondition(err), raw, opts.nick);
            return { ok: false, knocked: false, error: why, ...(nickRefused ? { nickRefused } : {}) };
        }
    }

    /** Whether our join of a room waits for a moderator. */
    knocked(acc: string, room: string): boolean {
        return this.#account(acc).knocked.has(low(room));
    }

    /** Leave the room: the membership ends, and every channel's chat with it. */
    async leave(acc: string, room: string): Promise<string> {
        // Said first: another device's leave of it is told by the same event (state/room-left.ts).
        const mine = [low(room), ...this.rowsOf(acc, room).map((c) => c.jid)];
        for (const j of mine) leavingHere(acc, j);
        const why = await this.#run(acc, 'leave', { room: low(room) });
        if (why) for (const j of mine) joiningHere(acc, j);
        if (!why) {
            const s = this.#account(acc);
            s.perms.delete(low(room));
            s.membership.set(low(room), false);
            // The channels left and their bookmarks removed is libtacky's (1.5): a `bookmarks leave` here would put them back.
            for (const c of this.rowsOf(acc, room)) roomFollow(this.#store).left(acc, c.jid);
            this.#pageGone(acc, room);
            void workspaces(this.#store).roomLeft(acc, room);
            this.changed();
        }
        return why;
    }

    /** The room was left on another device: what a leave here does to it, its rows apart (state/room-left.ts). */
    leftElsewhere(acc: string, room: string): void {
        roomFollow(this.#store).ended(acc, [low(room), ...this.rowsOf(acc, room).map((c) => c.jid)]);
        this.#pageGone(acc, room);
        void workspaces(this.#store).roomLeft(acc, room);
        this.changed();
    }

    // -- subscriptions and the room's default rules (mux-0 §8.2) ------------------------

    /** Rows told in part (an answer, an event): each put in place of the room's row for its channel. */
    #mergeSubs(s: Account, room: string, rows: readonly MuxSubscription[]): void {
        const have = [...(s.subs.get(room) ?? [])];
        for (const r of rows) {
            const row = { ...r, channel: low(r.channel) };
            const i = have.findIndex((x) => x.channel === row.channel);
            if (i < 0) have.push(row);
            else have[i] = row;
        }
        s.subs.set(room, have);
    }

    #subsRead = new Map<string, { at: number; rows: Promise<MuxSubscription[]> }>();

    /**
     * Our levels in a room as its service has them now. After a connect two
     * ask for every room, each for its own rule (state/mux-mentions.ts,
     * state/room-follow.ts): one question serves both, unless a level moved
     * since or `fresh` is wanted.
     */
    readSubscriptions(acc: string, room: string, fresh = false): Promise<MuxSubscription[]> {
        const k = `${acc} ${low(room)}`;
        const had = this.#subsRead.get(k);
        if (had && !fresh && Date.now() - had.at < SUBS_SHARED_MS) return had.rows;
        const entry = { at: Date.now(), rows: this.#ask<MuxSubscription[]>('subscriptions', { acc, room: low(room) }) };
        this.#subsRead.set(k, entry);
        entry.rows.catch(() => {
            if (this.#subsRead.get(k) === entry) this.#subsRead.delete(k);
        });
        return entry.rows;
    }

    /** A level of ours in the room was set, or told to have moved: what was read is old. */
    subscriptionsMoved(acc: string, room: string): void {
        this.#subsRead.delete(`${acc} ${low(room)}`);
    }

    /** Whether the room takes rules of default subscriptions (its disco#info says so). */
    hasDefaults(acc: string, room: string): boolean {
        return !!this.#account(acc).rooms.get(low(room))?.features?.includes(MUX_DEFAULT_SUBSCRIPTIONS);
    }

    /** Our subscriptions in a room, read when first asked; null until then. */
    subscriptions(acc: string, room: string): MuxSubscription[] | null {
        const s = this.#account(acc);
        const k = low(room);
        const have = s.subs.get(k);
        if (!have && !s.asking.has(`s ${k}`) && acc && this.member(acc, k)) {
            s.asking.add(`s ${k}`);
            this.#ask<MuxSubscription[]>('subscriptions', { acc, room: k })
                .then((list) => void s.subs.set(k, (Array.isArray(list) ? list : []).map((x) => ({ ...x, channel: low(x.channel) }))))
                .catch(() => void s.subs.set(k, []))
                .finally(() => {
                    s.asking.delete(`s ${k}`);
                    this.changed();
                });
        }
        return have ?? null;
    }

    /** Our subscription to one channel of a room, undefined while unknown or for none. */
    subscriptionOf(acc: string, room: string, channel: string): MuxSubscription | undefined {
        return this.subscriptions(acc, room)?.find((x) => x.channel === low(channel));
    }

    /** Our row of a room or a channel, undefined for one not in the chat list. */
    #chatRow(acc: string, jid: string): ChatEntry | undefined {
        const s = this.#store.state;
        return s.chats.find((c) => c.groupchat && low(c.jid) === jid && chatAcc(c, s.activeAccount) === acc);
    }

    /**
     * Whether the service cannot see a mention in the channel: its messages
     * are encrypted, or it has not said yet that they are not. At `mentions`
     * it would send nothing of it while we are away, so "Mentions" there is
     * `all` at the service and mentions only on the device, whose level our
     * other devices follow (state/mute.ts).
     */
    #blind(acc: string, room: string, channel: string): boolean {
        const row = this.#chatRow(acc, channel);
        if (row) return isEncryptedChannel({ ...row, mux_room: row.mux_room ?? room });
        const listed = this.channel(acc, room, channel);
        return channel === room ? !!listed?.encryption && listed.encryption !== 'none' : listed?.encryption !== 'none';
    }

    /** The chat's level on the device; a room's default is mentions only, so one with no row is on it. */
    #deviceLevel(acc: string, channel: string): ChatLevel {
        const row = this.#chatRow(acc, channel);
        return row ? chatLevel(row) : 'mentions';
    }

    /**
     * The level a channel is on as its settings show it: the service's, but
     * `mentions` for an encrypted one whose `all` is our own choice while the
     * device alerts for mentions only.
     */
    levelOf(acc: string, room: string, channel: string): MuxLevel {
        const sub = this.subscriptionOf(acc, room, channel);
        const level = shownLevel(sub?.level);
        const k = low(channel);
        return level === 'all' && sub?.origin !== 'default' && this.#blind(acc, low(room), k) && this.#deviceLevel(acc, k) === 'mentions' ? 'mentions' : level;
    }

    /** The device's level of an encrypted channel after the service's was set: what LEVEL means here. */
    #deviceFollows(acc: string, channel: string, level: MuxLevel, chosen: boolean): void {
        const have = this.#deviceLevel(acc, channel);
        const jid = this.#chatRow(acc, channel)?.jid ?? `${channel}?join`;
        // Quiet and Off are the reader's own: only a level picked now takes their place.
        if (level === 'mentions' && (chosen || have === 'all')) mutes(this.#store).mentionsOnly(acc, jid);
        else if (level === 'all' && have === 'mentions') mutes(this.#store).everyMessage(acc, jid);
    }

    /**
     * Channels set to `mentions` while encrypted, by an older version or
     * another client, put right as the choice of mentions they are (`all` at
     * the service, mentions only here). One question for the room; what the
     * room's rules or the service chose is left.
     */
    async healMentions(acc: string, room: string): Promise<void> {
        const k = low(room);
        const read = (rows: unknown) => (Array.isArray(rows) ? (rows as MuxSubscription[]).map((x) => ({ ...x, channel: low(x.channel) })) : []);
        const s = this.#account(acc);
        const subs = read(await this.readSubscriptions(acc, k));
        s.subs.set(k, subs);
        for (const sub of subs) {
            if (sub.level !== 'mentions' || sub.origin !== 'explicit' || !this.#chatRow(acc, sub.channel) || !this.#blind(acc, k, sub.channel)) continue;
            s.subs.set(k, read(await this.#ask<MuxSubscription[]>('set_subscription', { acc, room: k, channel: sub.channel, level: 'all' })));
            this.#deviceFollows(acc, sub.channel, 'mentions', false);
        }
        this.changed();
    }

    /**
     * Choose what of a channel reaches us; `default` hands it back to the
     * room's rules. In an encrypted channel (`#blind`) the device's own level
     * goes with it. '' when done, else the room's words.
     */
    async setSubscription(acc: string, room: string, channel: string, level: 'all' | 'mentions' | 'none' | 'default'): Promise<string> {
        const k = low(room);
        const ch = low(channel);
        const blind = this.#blind(acc, k, ch);
        try {
            const rows = await this.#ask<MuxSubscription[]>('set_subscription', { acc, room: k, channel: ch, level: blind && level === 'mentions' ? 'all' : level });
            const s = this.#account(acc);
            if (Array.isArray(rows)) s.subs.set(k, rows.map((x) => ({ ...x, channel: low(x.channel) })));
            if (blind) {
                // Handed back: the level the room's rules say of it now.
                const now = level === 'default' ? shownLevel(s.subs.get(k)?.find((x) => x.channel === ch)?.level) : level;
                this.#deviceFollows(acc, ch, now, level !== 'default');
            }
            this.changed();
            return '';
        } catch (err) {
            const why = errorText(err);
            this.#store.ui.toast(why, 5000);
            return why;
        }
    }

    /** A room's rules of default subscriptions, read when first asked; null until then. */
    defaultRules(acc: string, room: string): MuxDefaultRules | null {
        const s = this.#account(acc);
        const k = low(room);
        const have = s.rules.get(k);
        if (!have && this.#may(s, `d ${k}`) && acc && this.member(acc, k)) void this.refreshDefaultRules(acc, k);
        return have ?? null;
    }

    async refreshDefaultRules(acc: string, room: string): Promise<void> {
        const s = this.#account(acc);
        const k = low(room);
        s.asking.add(`d ${k}`);
        try {
            const d = await this.#ask<MuxDefaultRules>('default_subscriptions', { acc, room: k });
            s.rules.set(k, { version: String(d?.version ?? ''), rules: Array.isArray(d?.rules) ? d.rules : [] });
        } catch {
            // Not ours to read (a guest, a stranger): no rules shown.
            s.retryAt.set(`d ${k}`, Date.now() + RETRY_MS);
        } finally {
            s.asking.delete(`d ${k}`);
            this.changed();
        }
    }

    /** Replace the room's rules (manage-channels or manage-room): '' when done, else the room's words. */
    async setDefaultRules(acc: string, room: string, rules: MuxDefaultRule[]): Promise<string> {
        const s = this.#account(acc);
        const k = low(room);
        const version = s.rules.get(k)?.version ?? '';
        try {
            const d = await this.#ask<MuxDefaultRules>('set_default_subscriptions', {
                acc,
                room: k,
                rules: rules.map((r) => ({ hat: r.hat, level: r.level, ...(r.category ? { category: r.category } : {}) })) as unknown as JsonValue,
                ...(version ? { version } : {}),
            });
            s.rules.set(k, { version: String(d?.version ?? ''), rules: Array.isArray(d?.rules) ? d.rules : rules });
            this.changed();
            return '';
        } catch (err) {
            const why = errorText(err);
            this.#store.ui.toast(why, 5000);
            // Someone else's change came first: the list as it is now.
            void this.refreshDefaultRules(acc, k);
            return why;
        }
    }

    /** The room's settings changed: '' when done, else the room's words. */
    async update(acc: string, room: string, fields: { name?: string; description?: string; public?: boolean; join_model?: MuxJoinModel; guests?: boolean }): Promise<string> {
        const args: Record<string, JsonValue> = { room: low(room) };
        if (fields.guests !== undefined) args.guests = fields.guests;
        if (fields.name !== undefined) args.name = fields.name;
        if (fields.description !== undefined) args.description = fields.description;
        if (fields.public !== undefined) args.public = fields.public;
        if (fields.join_model !== undefined) args.join_model = fields.join_model;
        const why = await this.#run(acc, 'update_room', args);
        if (!why) await this.refreshRoom(acc, room);
        return why;
    }

    /**
     * Make a channel; its JID, or throws with the room's words (a
     * `ChannelMadeOtherwise` when it was made, but encrypted against
     * `clear`). Its address is made from its name unless given. `clear`: a
     * text channel without encryption, for good (libtacky 1.5).
     */
    async createChannel(
        acc: string,
        room: string,
        o: { name: string; slug?: string; kind?: string; category?: string; privacy?: string; requires?: string[]; stage?: boolean; clear?: boolean },
    ): Promise<string> {
        const slug = o.slug || slugOf(o.name) || `c${Date.now().toString(36)}`;
        const made = await this.#ask<MuxCreated>('create_channel', {
            acc,
            room: low(room),
            slug,
            name: o.name,
            kind: o.kind ?? 'text',
            ...(o.privacy ? { privacy: o.privacy } : {}),
            ...(o.category ? { category: o.category } : {}),
            // An OMEMO channel asks for nothing (the default); a Megolm one requires megolm/0 (megolm-0 §5.2).
            ...(o.requires?.length ? { requires: [...new Set(o.requires)] } : {}),
            // A stage (mux-voice-0 §3.1): only speakers publish, the audience raises hands.
            ...(o.stage ? { voice_stage: true } : {}),
            ...(o.clear ? { encryption: 'none' } : {}),
        }).catch(async (err: unknown) => {
            const other = modeMismatch(rawReason(err));
            if (!other) throw err;
            // The channel is there: the list has it, and may know what a channel that did not say is held as.
            await this.refreshChannels(acc, room);
            const is = other.encryption === 'unknown' ? this.channel(acc, room, other.jid)?.encryption : other.encryption;
            throw new ChannelMadeOtherwise(is === 'omemo' || is === 'megolm');
        });
        const jid = low(String(made?.channels?.[0]?.jid ?? ''));
        // Its maker is in it at once, as in the channels a new room is made
        // with (#created): a text channel through its bookmark. Before the
        // list is read again, where the answer says this build can use it: a
        // lock right then would leave them out.
        const first = made?.channels?.[0];
        const join = (listed: MuxChannel | undefined) => {
            const s = this.#store.state;
            const row = s.chats.find((c) => c.groupchat && low(c.jid) === jid && chatAcc(c, s.activeAccount) === acc);
            this.#joinChannel(acc, jid, row, listed);
        };
        const text = !!jid && (o.kind ?? 'text') === 'text';
        const early = text && !!first && !missingFeatures(this.#store, acc, first).length;
        if (early) join(first);
        await this.refreshChannels(acc, room);
        if (text && !early) join(this.channel(acc, room, jid));
        return jid;
    }

    /**
     * A voice channel's options (manage-channels, mux-voice-0 §3.1, libtacky
     * 1.3.0-rc9's `update_channel -voice_*`): a stage, cameras, screens (its
     * chat is voiceChatToggle's). '' when done, else the room's words; the channel's #info is read
     * again either way.
     */
    async setVoiceOptions(acc: string, room: string, jid: string, o: { stage?: boolean; video?: boolean; screen?: boolean }): Promise<string> {
        const args: Record<string, JsonValue> = { jid: low(jid) };
        if (o.stage !== undefined) args.voice_stage = o.stage;
        if (o.video !== undefined) args.voice_video = o.video;
        if (o.screen !== undefined) args.voice_screen = o.screen;
        const why = await this.#run(acc, 'update_channel', args);
        await this.refreshChannels(acc, room);
        await muxVoice(this.#store).resolve(acc, jid);
        return why;
    }

    /**
     * Put channels under another category of their room (manage-channels,
     * `mux update_channel -category`): one channel moved, or every channel
     * of a category when it is renamed. '' when done, else the room's words
     * (the first refusal stops the rest).
     */
    async setCategory(acc: string, room: string, channels: readonly string[], category: string): Promise<string> {
        for (const c of channels) {
            const why = await this.#run(acc, 'update_channel', { jid: low(c), category: category.trim() });
            if (why) {
                await this.refreshChannels(acc, room);
                return why;
            }
        }
        await this.refreshChannels(acc, room);
        return '';
    }

    /**
     * Our level for every channel of one category at once (the member's
     * "subscribe to a category"): `set_subscription` for each text
     * channel of it this app can read; `default` hands them back to the
     * room's rules. '' when done, else the room's words.
     */
    async setCategoryLevel(acc: string, room: string, category: string, level: 'all' | 'mentions' | 'none' | 'default'): Promise<string> {
        for (const c of this.categoryChannels(acc, room, category)) {
            const why = await this.setSubscription(acc, room, c.jid, level);
            if (why) return why;
        }
        return '';
    }

    /** The text channels of a room's category whose level we may choose (the channels this app can read), in the room's order. */
    categoryChannels(acc: string, room: string, category: string): MuxChannel[] {
        const want = category.trim();
        return (this.channels(acc, room) ?? []).filter((c) => (c.kind ?? 'text') === 'text' && (c.category ?? '').trim() === want && !missingFeatures(this.#store, acc, c).length);
    }

    async deleteChannel(acc: string, room: string, channel: string): Promise<string> {
        const why = await this.#run(acc, 'delete_channel', { jid: low(channel) });
        if (!why) await this.refreshChannels(acc, room);
        return why;
    }

    /**
     * A voice channel's chat joined through its bookmark, as a text
     * channel is, once its #info says it has one (mux-voice-0 §12): the
     * room's subscriptions list it at `mentions`, so a mention reaches us.
     */
    async #joinVoiceChat(acc: string, channel: string): Promise<void> {
        const info = await muxVoice(this.#store).resolve(acc, channel);
        if (info && wireBool(info.chat)) chatActions(this.#store).joinRoom(acc, low(channel));
    }

    /**
     * Turn a voice channel's chat on or off (`mux update_channel
     * -voice_chat`, manage-channels; mux-voice-0 §12): off, the service
     * puts everyone out of it and keeps its archive. '' when done, else the
     * room's words. Its #info is read again, so every view follows.
     */
    async setVoiceChat(acc: string, room: string, channel: string, on: boolean): Promise<string> {
        const why = await this.#run(acc, 'update_channel', { jid: low(channel), voice_chat: on });
        await muxVoice(this.#store).resolve(acc, channel);
        if (!why) await this.refreshChannels(acc, room);
        return why;
    }

    /** Open a channel's chat: joined through its bookmark first when it is not. */
    async openChannel(acc: string, channel: string): Promise<void> {
        const k = low(channel);
        const find = () => this.#store.state.chats.find((c) => c.groupchat && low(roomOf(c.jid)) === k && chatAcc(c, this.#store.state.activeAccount) === acc);
        let row = find();
        const room = row?.mux_room ?? [...this.#account(acc).channels.entries()].find(([, list]) => list.some((c) => low(c.jid) === k))?.[0];
        const listed = room ? this.channel(acc, room, k) : undefined;
        // A channel that requires what this build lacks is neither joined nor opened (its row says so).
        const lacks = missingFeatures(this.#store, acc, row ?? listed);
        if (lacks.length) {
            this.#store.ui.toast(needsAppText(lacks), 5000);
            return;
        }
        if (!row || row.room_state !== 'joined') chatActions(this.#store).joinRoom(acc, k);
        // A channel never joined: its row comes with the bookmark, opened as the list spells it.
        if (!row) row = await this.#rowComing(find, ROW_WAIT_MS);
        await this.#store.openChat(row?.jid ?? `${k}?join`, acc);
    }

    /** The row `find` finds once the list has it, or undefined after `ms`. */
    #rowComing(find: () => ChatEntry | undefined, ms: number): Promise<ChatEntry | undefined> {
        return new Promise((resolve) => {
            let off = () => undefined as void;
            const timer = setTimeout(() => (off(), resolve(find())), ms);
            off = this.#store.subscribe(() => {
                const row = find();
                if (!row) return;
                clearTimeout(timer);
                off();
                resolve(row);
            });
        });
    }

    /** Make an invite link. */
    async invite(acc: string, room: string, o: MuxInviteOptions = {}): Promise<MuxInvite> {
        const args: Record<string, JsonValue> = { acc, room: low(room) };
        if (o.channel) args.channel = low(o.channel);
        if (o.expire) args.expire = o.expire;
        if (o.uses) args.uses = o.uses;
        if (o.grant && o.grant !== 'member') args.grant = o.grant;
        if (o.hats?.length) args.hats = o.hats;
        if (o.label) args.label = o.label;
        return this.#ask<MuxInvite>('invite', args);
    }

    async invites(acc: string, room: string): Promise<MuxInvite[]> {
        const list = await this.#ask<MuxInvite[]>('invites', { acc, room: low(room) });
        return Array.isArray(list) ? list : [];
    }

    /** Revoke a link by its id, or by its token (a meeting's first link has no id): '' when done, else the room's words. */
    async revokeInvite(acc: string, room: string, which: string | { token: string }): Promise<string> {
        return this.#run(acc, 'revoke_invite', { room: low(room), ...(typeof which === 'string' ? { id: which } : { token: which.token }) });
    }

    /** The card a link opens; throws with the room's words (an expired link, say). */
    async preview(acc: string, room: string, token: string): Promise<MuxPreview> {
        return this.#ask<MuxPreview>('preview', { acc, room: low(room), token });
    }

    /** A channel's overwrites, asked each time (they are a manager's). */
    async overwrites(acc: string, channel: string): Promise<MuxOverwrites> {
        const o = await this.#ask<MuxOverwrites>('overwrites', { acc, channel: low(channel) });
        return { version: o?.version ?? '', overwrites: Array.isArray(o?.overwrites) ? o.overwrites : [] };
    }

    /** Put a channel on a preset: '' when done, else the room's words. */
    async setPreset(acc: string, channel: string, have: MuxOverwrites, preset: MuxPreset, hat = ''): Promise<string> {
        const entries = presetChange(have.overwrites, preset, hat);
        if (!entries.length) return '';
        return this.#run(acc, 'set_overwrites', {
            channel: low(channel),
            version: have.version ?? '',
            overwrites: entries as unknown as JsonValue,
        });
    }

    /**
     * The rows with the channels our rooms show us no more marked so
     * (`endedRow`): the room's list was read, holds others, and not this
     * one, which we are not in either. A gateway's room lists only some of
     * its topics, and one we left keeps the list it had.
     */
    sighted(rows: ChatEntry[]): ChatEntry[] {
        let out: ChatEntry[] | null = null;
        rows.forEach((c, i) => {
            const next = c.mux_room ? endedRow(c, this.#ended(c)) : c;
            if (next !== c) (out ??= [...rows])[i] = next;
        });
        return out ?? rows;
    }

    #ended(c: ChatEntry): boolean {
        const acc = chatAcc(c, this.#store.state.activeAccount);
        const room = low(c.mux_room!);
        if (!c.groupchat || low(c.jid) === room || c.room_state === 'joined' || c.room_state === 'joining') return false;
        const s = this.#account(acc);
        const list = s.channels.get(room);
        if (!list) {
            // Out of it since before this start, and counting: the room's list says whether it is still ours to see.
            const asks = Number(c.unread) > 0 && (c.room_state === 'error' || c.room_state === 'disconnected') && this.#store.state.connState[acc] === 'connected';
            if (asks && !throughGateway(this.#store, acc, room)) queueMicrotask(() => void this.channels(acc, room));
            return false;
        }
        return list.length > 0 && s.membership.get(room) !== false && !list.some((x) => low(x.jid) === low(c.jid)) && !throughGateway(this.#store, acc, room);
    }

    /** A room's list was read: the rows marked anew, and a channel given back that we were in joined again. */
    #sightMoved(acc: string, room: string): void {
        const back = this.rowsOf(acc, room).filter((c) => c.mux_ended && c.autojoin && !this.#ended(c));
        this.#store.resight();
        for (const c of back) this.#store.backend.notify('muc', 'join', { acc, jid: roomOf(c.jid), nick: c.nick ?? '' });
    }

    /** The chat rows of a room's channels the list has. */
    rowsOf(acc: string, room: string): ChatEntry[] {
        const k = low(room);
        const s = this.#store.state;
        return s.chats.filter((c) => !!c.mux_room && low(roomOf(c.mux_room)) === k && chatAcc(c, s.activeAccount) === acc);
    }

    /** A room's name: its facts', else its lobby row's, else its address. */
    roomName(acc: string, room: string, rows: ChatEntry[] = this.rowsOf(acc, room)): string {
        const r = this.#account(acc).rooms.get(low(room));
        if (r?.name) return r.name;
        // A channel's disco name is "Room · channel", the lobby's may be the room's alone.
        const lobby = rows.find((c) => low(roomOf(c.jid)) === low(room));
        const n = lobby?.name || rows.find((c) => c.name?.includes(' · '))?.name || '';
        return (n.includes(' · ') ? n.split(' · ')[0] : n) || room.split('@')[0]!;
    }

    /**
     * The rows as the chat list draws them: in a window of one MUX room
     * alone ("Mattermost mode", state/workspaces.ts muxRoom), that room's
     * lobby and channels as rows of their own, under their categories
     * (protocol/mux.ts roomWorkspaceRows); anywhere else each room one row,
     * what its channels hold rolled up onto it, a press its page beside
     * the chat (`openPage`, views/mux-space.ts) (roomRows). The channels the
     * user shows on their own ("Show in chat list", or a window's category
     * rule) keep their own rows. The list and the keys that step through it
     * (state/keys.ts) both take this.
     */
    flat(given: readonly ChatEntry[], accOf: (c: ChatEntry) => string): ListItem[] {
        const rows = this.#withSaid(given, accOf);
        const w = chatActions(this.#store).viewWorkspace();
        // A room's list, read when first drawn (`channels` asks it once).
        const channels = (acc: string, room: string) => (acc ? this.channels(acc, room) : null);
        // The call we are in (state/mux-voice.ts).
        const voice = muxVoice(this.#store);
        const live = (acc: string, room: string) => voice.liveCall(acc, room);
        const one = w ? workspaces(this.#store).muxRoom(w) : null;
        if (one) {
            const acc = this.#store.state.accounts.find((a) => normJid(a) === normJid(one.acc)) ?? one.acc;
            // A category's tab in front (chatlist-view.ts): the room's channels never joined that it holds, no others.
            const tab = chatlistView(this.#store).front;
            const only = tab.startsWith('g:') ? (ch: MuxChannel) => (ch.category ?? '').trim() === tab.slice(2) : undefined;
            return roomWorkspaceRows(rows, acc, one.jid, { acc: accOf, channels, live, said: this.#said, heads: true, ...(only ? { only } : {}) });
        }
        const items = roomRows(rows, {
            acc: accOf,
            listed: (acc, room) => {
                const own = this.listed(acc, room);
                const taken = this.#ruleListed(acc, room);
                return taken.length ? [...own, ...taken] : own;
            },
            muted: (c) => isMuted(c),
            // A room's channels as far as read (its page asks them; not asked for every room of the list).
            channels: (acc, room) => (live(acc, room) ? channels(acc, room) : (this.#account(acc).channels.get(low(room)) ?? null)),
            live,
            said: this.#said,
        });
        return this.#unfolded().size ? this.#withUnfolded(items, accOf) : items;
    }

    /**
     * The spaces unfolded in the list (`unfold`, the owner, 2026-12-17):
     * under each one's row its page's rows (`roomItems`: the lobby, every
     * channel in the room's order, the call we are in there) without the
     * categories' headings, then its Direct messages (state/mux-dms.ts),
     * each marked `mux_child`; the space's row says it is `open`.
     */
    #withUnfolded(items: ListItem[], accOf: (c: ChatEntry) => string): ListItem[] {
        const out: ListItem[] = [];
        for (const x of items) {
            const head = isRow(x) ? x.mux_place?.head : undefined;
            const acc = head ? accOf(x as ChatEntry) : '';
            if (!head || !this.unfolded(acc, head.room)) {
                out.push(x);
                continue;
            }
            out.push({ ...(x as ChatEntry), mux_place: { head: { ...head, open: true } } });
            const rows = chatActions(this.#store).pageRows(this.#store.state.chats, { acc, jid: head.room });
            for (const y of this.roomItems(rows, acc, head.room)) if (!isCategoryHead(y)) out.push(asChild(y));
            for (const c of roomDms(this.#store, acc, head.room)) out.push(asChild({ ...c, mux_place: { dm: { room: head.room } } }));
        }
        return out;
    }

    /**
     * A room's page (views/mux-space.ts, the owner, 2026-12-17): its
     * lobby, its channels under their categories and the call we are in
     * there, every channel in its place, a pinned one too (pins are the
     * list's). `rows` are the room's own (chatActions.pageRows).
     */
    roomItems(rows: readonly ChatEntry[], acc: string, room: string): ListItem[] {
        const voice = muxVoice(this.#store);
        return roomWorkspaceRows(
            this.#withSaid(rows, (c) => chatAcc(c, acc)).map((c) => (c.pinned ? { ...c, pinned: 0 } : c)),
            acc,
            low(room),
            { acc: (c) => chatAcc(c, acc), channels: (a, r) => (a ? this.channels(a, r) : null), live: (a, r) => voice.liveCall(a, r), said: this.#said, heads: true },
        );
    }

    /**
     * The MUX room whose page is up (the space panel, views/mux-space.ts):
     * beside the chat, or over the window where there is no room for it;
     * null for none.
     */
    get page(): { acc: string; jid: string } | null {
        const ui = this.#store.ui;
        const up = ui.state.attached.find((a) => a.kind === SPACE_KIND) ?? [...ui.state.sheets].reverse().find((s) => s.kind === SPACE_KIND);
        return up ? { acc: String(up.props.acc ?? ''), jid: String(up.props.jid ?? '') } : null;
    }

    /**
     * Show the room's page (the space panel): beside the chat where the
     * dialogs let it (state/dialogs.ts), else over the window -- a phone's
     * whole screen. Null puts it away.
     */
    openPage(acc: string, room: string | null): void {
        const ui = this.#store.ui;
        if (!room) {
            for (const a of ui.state.attached.filter((x) => x.kind === SPACE_KIND)) ui.detach(a.id);
            for (const x of ui.state.sheets.filter((y) => y.kind === SPACE_KIND)) ui.close(x.id);
            return;
        }
        const at = this.#store.state.accounts.find((x) => normJid(x) === normJid(acc)) ?? acc;
        const was = this.page;
        if (was && normJid(was.acc) === normJid(at) && was.jid === low(room)) return;
        if (was) this.openPage('', null);
        this.#opened(at, low(room));
        ui.show(SPACE_KIND, { acc: at, jid: low(room) });
    }

    /**
     * The categories folded on a room's page (Discord's collapsed
     * category), this device's alone (`aim.mux.folds`): by `acc room`, the
     * categories' names.
     */
    categoryFolded(acc: string, room: string, name: string): boolean {
        return (this.#folds()[foldKey(acc, room)] ?? []).includes(name);
    }

    /** Fold or unfold a category on a room's page. */
    foldCategory(acc: string, room: string, name: string, folded: boolean): void {
        const all = { ...this.#folds() };
        const k = foldKey(acc, room);
        const now = (all[k] ?? []).filter((n) => n !== name);
        if (folded) now.push(name);
        if (now.length) all[k] = now;
        else delete all[k];
        this.#foldsRead = all;
        localSetJson(FOLDS_KEY, all);
        this.changed();
    }

    #foldsRead: Record<string, string[]> | null = null;

    /**
     * Whether a space is unfolded in the chat list (the owner, 2026-12-17):
     * its channels and Direct messages as rows under its own row. This
     * device's alone (`aim.mux.unfolded`); folded by default.
     */
    unfolded(acc: string, room: string): boolean {
        return this.#unfolded().has(foldKey(acc, room));
    }

    /** Unfold a space in the chat list, or fold it back. */
    unfold(acc: string, room: string, on: boolean): void {
        const all = new Set(this.#unfolded());
        const k = foldKey(acc, room);
        if (on === all.has(k)) return;
        if (on) all.add(k);
        else all.delete(k);
        this.#unfoldedRead = all;
        localSetJson(UNFOLDED_KEY, all.size ? [...all] : null);
        if (on) this.#opened(acc, low(room));
        this.changed();
    }

    #openedHooks = new Set<(acc: string, room: string) => void>();

    /** Told as the person opens a room's channels: its page, or the room unfolded in the list. */
    onOpened(fn: (acc: string, room: string) => void): void {
        this.#openedHooks.add(fn);
    }

    /** What may be old of the channels about to be looked at is read again. */
    #opened(acc: string, room: string): void {
        void this.channels(acc, room);
        void this.refreshUnread(acc, room);
        if (throughGateway(this.#store, acc, room)) roomFollow(this.#store).recheck(acc, room);
        for (const fn of [...this.#openedHooks]) fn(acc, room);
    }

    #unfoldedRead: Set<string> | null = null;

    #unfolded(): Set<string> {
        if (this.#unfoldedRead) return this.#unfoldedRead;
        const v = localJson(UNFOLDED_KEY);
        return (this.#unfoldedRead = new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []));
    }

    #folds(): Record<string, string[]> {
        if (this.#foldsRead) return this.#foldsRead;
        const v = localJson(FOLDS_KEY);
        const out: Record<string, string[]> = {};
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [k, l] of Object.entries(v as Record<string, unknown>)) if (Array.isArray(l)) out[k] = l.filter((x): x is string => typeof x === 'string');
        }
        return (this.#foldsRead = out);
    }

    /** The window in front (chat-actions.ts viewWorkspace), by id: '' for none read yet. */
    #front = '';

    /**
     * Another window put in front (the rail, a key, Add to dock): the room's
     * own window ("Mattermost mode") puts that room's page away, the window
     * being it, as Add to dock does; else both drew the room's call bar
     * (RVK-3). A page opened while the window is in front stays.
     */
    #frontChanged = (): void => {
        const id = chatActions(this.#store).viewWorkspace()?.id ?? '';
        if (id === this.#front) return;
        this.#front = id;
        const p = this.page;
        const r = p && chatActions(this.#store).viewRoom();
        if (p && r && normJid(r.acc) === normJid(p.acc) && low(r.jid) === p.jid) this.openPage('', null);
    };

    /** The room left, destroyed or gone: its page goes back to the list. */
    #pageGone(acc: string, room: string): void {
        const p = this.page;
        if (p && normJid(p.acc) === normJid(acc) && p.jid === low(room)) this.openPage(acc, null);
    }

    /**
     * The channels of `room` that the workspace in front takes by category
     * (its `room_categories` rules, tag-filter.ts ruleHits), lower case:
     * rows of their own in that list, as the channels the user shows. A
     * channel with no row yet (a voice one) by the room's list.
     */
    #ruleListed(acc: string, room: string): string[] {
        const w = chatActions(this.#store).viewWorkspace();
        const rules = w ? categoryRules(w.filter.room_categories) : [];
        if (!rules.length) return [];
        const r = low(room);
        const me = normJid(acc);
        const cats = new Set(rules.filter((x) => x.acc.toLowerCase() === me && x.room.toLowerCase() === r).flatMap((x) => x.categories));
        if (!cats.size) return [];
        const out = new Set<string>();
        const known = new Set<string>();
        for (const c of this.rowsOf(acc, r)) {
            const j = low(c.jid);
            const cat = (c.mux_category ?? '').trim();
            if (cat) known.add(j);
            if (cats.has(cat)) out.add(j);
        }
        for (const c of this.#account(acc).channels.get(r) ?? []) {
            const j = low(c.jid);
            if (!known.has(j) && cats.has((c.category ?? '').trim())) out.add(j);
        }
        return [...out];
    }

    #ruleQueued = false;
    /** Channels a category rule took and this session joined (or tried), `acc room-jid`: each joined once. */
    #ruleJoined = new Set<string>();

    #ruleSync = () => {
        if (this.#ruleQueued) return;
        if (!workspaces(this.#store).list.some((w) => categoryRules(w.filter.room_categories).length)) return;
        this.#ruleQueued = true;
        setTimeout(() => {
            this.#ruleQueued = false;
            this.#joinRuleChannels();
        }, 0);
    };

    /**
     * Every workspace's category rules: the text channels of a rule's room
     * under its categories joined when they are not, so their rows come
     * (a channel moved out of them is left alone: it only leaves the
     * workspace). The room's list is read once to know them.
     */
    #joinRuleChannels(): void {
        const s = this.#store.state;
        for (const w of workspaces(this.#store).list) {
            for (const rule of categoryRules(w.filter.room_categories)) {
                const acc = s.accounts.find((a) => normJid(a) === rule.acc.toLowerCase());
                // A room we left, or were put out of, is not joined again by its rule.
                if (!acc || s.connState[acc] !== 'connected' || !this.member(acc, rule.room)) continue;
                const list = this.channels(acc, rule.room);
                if (!list) continue;
                const cats = new Set(rule.categories);
                for (const c of list) {
                    if ((c.kind ?? 'text') !== 'text' || !cats.has((c.category ?? '').trim())) continue;
                    const ch = low(c.jid);
                    const key = `${normJid(acc)} ${ch}`;
                    if (this.#ruleJoined.has(key)) continue;
                    const row = s.chats.find((x) => x.groupchat && low(roomOf(x.jid)) === ch && chatAcc(x, s.activeAccount) === acc);
                    // One joined, on its way, or bookmarked to join at sign-in is left to that.
                    if (row && (row.room_state === 'joined' || row.room_state === 'joining' || row.autojoin)) continue;
                    this.#ruleJoined.add(key);
                    this.#joinChannel(acc, ch, row, c);
                }
            }
        }
    }

    /** Join a text channel through its bookmark; one this build cannot use stays out. */
    #joinChannel(acc: string, ch: string, row: ChatEntry | undefined, listed: MuxChannel | undefined): void {
        if (missingFeatures(this.#store, acc, row ?? listed).length) return;
        chatActions(this.#store).joinRoom(acc, ch);
    }

    /** The room's channels the user shows in the chat list (its bookmark's), lower case; none until read. */
    listed(acc: string, room: string): string[] {
        const b = bookmarks(this.#store);
        if (!b.peek(acc)) b.list(acc);
        const r = low(room);
        return (b.peek(acc)?.find((x) => low(x.jid) === r)?.listed ?? []).map((j) => low(j));
    }

    /**
     * Show a channel in the chat list or stop (the room page's "Show in chat
     * list"): kept in the room's bookmark so every device lists the same. A
     * text channel shown is joined, its row coming with its bookmark; a
     * voice channel's row is the room's list's and needs no join.
     */
    async setListed(acc: string, room: string, channel: string, on: boolean): Promise<string> {
        const r = low(room);
        const ch = low(channel);
        if (ch === r) return '';
        const have = this.listed(acc, r);
        const want = on ? [...have.filter((j) => j !== ch), ch] : have.filter((j) => j !== ch);
        bookmarks(this.#store).patch(acc, r, { listed: want });
        const why = await this.#run(acc, 'set_listed', { jid: r, channels: want }, 'bookmarks');
        if (why) {
            bookmarks(this.#store).patch(acc, r, { listed: have });
            return why;
        }
        const listed = this.channel(acc, r, ch);
        const text = (listed?.kind ?? 'text') === 'text';
        const s = this.#store.state;
        const row = s.chats.find((c) => c.groupchat && low(roomOf(c.jid)) === ch && chatAcc(c, s.activeAccount) === acc);
        if (!on || !text || (row && row.room_state === 'joined')) return '';
        // A channel this build cannot use stays out.
        this.#joinChannel(acc, ch, row, listed);
        return '';
    }

    /** The answer to the user's own join of the room, once: its channels are joined by it rather than by another join. */
    takeAnswer(acc: string, room: string): MuxJoined | undefined {
        const s = this.#account(acc);
        const a = s.answers.get(low(room));
        s.answers.delete(low(room));
        return a;
    }

    /**
     * What is unread in the room's channels beside what this device counts
     * itself, as the room says it (`mux summary`, one question for all of
     * them): in a channel we are not in, whose lines do not reach us, and
     * in one that was joined by itself and started read (`begin`), until
     * somebody reads it here. Asked of a gateway's room alone, which tells
     * what its network has unread.
     */
    refreshUnread(acc: string, room: string): Promise<void> {
        const k = low(room);
        if (!acc || isGuestAccount(acc)) return Promise.resolve();
        const s = this.#account(acc);
        s.saidAt.set(k, Date.now());
        const run = this.#askUnread(acc, k, s).finally(() => {
            if (s.saidRun.get(k) === run) s.saidRun.delete(k);
        });
        s.saidRun.set(k, run);
        return run;
    }

    /** `acc room` whose number is asked for anew in a moment: once for all the channels that catch up together. */
    readonly #recounts = new Map<string, ReturnType<typeof setTimeout>>();
    #recount(acc: string, room: string): void {
        const k = foldKey(acc, room);
        clearTimeout(this.#recounts.get(k));
        this.#recounts.set(k, setTimeout(() => {
            this.#recounts.delete(k);
            if (this.#store.state.connState[acc] === 'connected') void this.refreshUnread(acc, room);
        }, RECOUNT_MS));
    }

    /** The question out for the room's unread answered, or none out. */
    unreadSettled(acc: string, room: string): Promise<void> {
        return this.#account(acc).saidRun.get(low(room)) ?? Promise.resolve();
    }

    /**
     * The question, again behind the caller's back while it stays without an
     * answer: a service that says to wait or says nothing leaves the numbers
     * unknown, never none. An answer older than what has come here since is
     * asked for once more. A refusal is one.
     */
    async #askUnread(acc: string, k: string, s: Account, tries = 0): Promise<void> {
        const got = await this.#readUnread(acc, k, s);
        const known = got !== 'unknown';
        if (known) s.unsaid.delete(k);
        else s.unsaid.add(k);
        const pause = known ? (got === 'old' && !tries ? SAID_AGAIN_MS[0] : undefined) : SAID_AGAIN_MS[tries];
        if (pause === undefined) return;
        const at = s.saidAt.get(k);
        setTimeout(() => {
            // Asked anew meanwhile, or away: left to that, and to the next connect.
            if (s.saidAt.get(k) === at && this.#accounts.get(acc) === s && this.#store.state.connState[acc] === 'connected') void this.#askUnread(acc, k, s, tries + 1);
        }, pause);
    }

    async #readUnread(acc: string, k: string, s: Account): Promise<'known' | 'old' | 'unknown'> {
        try {
            if (!(await gatewayBehind(this.#store, acc, k))) return 'known';
            const rows = await this.#ask<Array<{ channel?: string; last?: string; unread?: number; mentions?: number }>>('summary', { acc, room: k });
            if (!Array.isArray(rows)) return 'known';
            const mine = new Map(this.rowsOf(acc, k).map((c) => [low(c.jid), c]));
            const begunHere = numbers(BEGUN_KEY);
            const said = new Map<string, MuxUnread>();
            let old = false;
            for (const r of rows) {
                const ch = low(String(r.channel ?? ''));
                if (ch === k) continue;
                const row = mine.get(ch);
                const begun = foldKey(acc, ch) in begunHere || this.#starting.has(foldKey(acc, ch));
                const last = String(r.last ?? '');
                if (!begun && (row?.room_state === 'joined' || (row?.last_message && !row.unread && row.last_message.server_id === last))) continue;
                // The room had not seen the newest line here yet when it counted, or had more: its number is of another moment.
                if (begun && row?.unread && last && row.last_message?.server_id && row.last_message.server_id !== last) old = true;
                const more = {
                    unread: Math.max(0, (Number(r.unread) || 0) - (row?.unread ?? 0)),
                    mentions: Math.max(0, (Number(r.mentions) || 0) - (row?.unread_mentions ?? 0)),
                };
                if (more.unread) said.set(ch, more);
            }
            s.said.set(k, said);
            this.changed();
            return old ? 'old' : 'known';
        } catch (err) {
            // Not a member, or a service without it: the rows' own counts stand. To wait, or no answer: not known.
            return err instanceof BackendError && !!err.condition && err.type !== 'wait' ? 'known' : 'unknown';
        }
    }

    /** The window looked at again: what the rooms said may have been read on another device, asked once a minute at most. */
    #focused = (): void => {
        this.#lookAgain(true);
        for (const [acc, s] of this.#accounts) {
            if (this.#store.state.connState[acc] !== 'connected') continue;
            const rooms = new Set([...s.unsaid, ...[...s.said].filter(([, said]) => said.size).map(([room]) => room)]);
            for (const room of rooms) if (Date.now() - (s.saidAt.get(room) ?? 0) >= SAID_MS) void this.refreshUnread(acc, room);
        }
    };

    #begunAt(acc: string, ch: string): number | undefined {
        return numbers(BEGUN_KEY)[foldKey(acc, ch)];
    }

    /**
     * A channel joined by itself started read up to AT (mux-named.ts): the
     * room's number stands for it until it is read here. Asked for again:
     * a line may have come between the last count and the join.
     */
    begin(acc: string, room: string, channel: string, at: number): void {
        localSetJson(BEGUN_KEY, { ...numbers(BEGUN_KEY), [foldKey(acc, low(channel))]: at });
        this.#recount(acc, room);
    }

    /** All of a channel's first page is news: its row counts alone. */
    alone(acc: string, channel: string): void {
        this.#begunOver(acc, channel);
    }

    /** Channels whose first page is on its way into the store and not judged yet, `acc jid`: their rows count nothing. */
    #starting = new Set<string>();

    /** A channel's first page is asked for (ON), and in. */
    starting(acc: string, channel: string, on: boolean): void {
        if (on) this.#starting.add(foldKey(acc, low(channel)));
        else this.#starting.delete(foldKey(acc, low(channel)));
        this.changed();
    }

    /** Read here, or past AT by another device's word: only the row counts from now on. */
    #begunOver(acc: string, channel: string): boolean {
        const all = numbers(BEGUN_KEY);
        const x = foldKey(acc, low(channel));
        const had = x in all;
        if (had) {
            delete all[x];
            localSetJson(BEGUN_KEY, all);
        }
        let told = false;
        for (const said of this.#accounts.get(acc)?.said.values() ?? []) told = said.delete(low(channel)) || told;
        if (told) this.changed();
        return had;
    }

    /**
     * The newest message of a chat is on the screen (state/chat-screen.ts).
     * One that started read gets the marker its read point went without, so
     * the room and our other devices have it read too.
     */
    viewed(acc: string, jid: string, key: MsgKey): void {
        if (jid.endsWith('?join') && this.#begunOver(acc, jid)) this.#store.api.messageDisplayed(acc, jid, key);
    }

    #said = (acc: string, room: string): ReadonlyMap<string, MuxUnread> => this.#account(acc).said.get(low(room)) ?? NOTHING_SAID;

    /** The rows of channels with what their room says is unread beside what they count. */
    #withSaid(rows: readonly ChatEntry[], accOf: (c: ChatEntry) => string): readonly ChatEntry[] {
        let out: ChatEntry[] | null = null;
        rows.forEach((c, i) => {
            if (!c.mux_room || low(c.jid) === low(c.mux_room)) return;
            // One that was left counts no more.
            if ((c.source === 'bookmarks' && !c.autojoin) || c.mux_ended) return;
            const u = this.#said(accOf(c), c.mux_room).get(low(c.jid));
            const starts = !!c.unread && this.#starting.size > 0 && this.#starting.has(foldKey(accOf(c), low(c.jid)));
            if (!u && !starts) return;
            out ??= [...rows];
            out[i] = { ...c, unread: (starts ? 0 : (c.unread ?? 0)) + (u?.unread ?? 0), unread_mentions: (starts ? 0 : (c.unread_mentions ?? 0)) + (u?.mentions ?? 0), ...(starts && c.unread_more ? { unread_more: false } : {}) };
        });
        return out ?? rows;
    }

    /**
     * How many members a MUX room of a gateway says it has (its #room
     * form's `members`): nobody's sessions are there to count. Null for
     * any other room, and while unread.
     */
    hostedMembers(acc: string, room: string): number | null {
        if (!room || !throughGateway(this.#store, acc, low(room))) return null;
        return this.room(acc, room)?.members || null;
    }

    async #run(acc: string, method: string, args: Record<string, JsonValue>, module = 'mux'): Promise<string> {
        try {
            await this.#store.backend.request(module, method, { acc, ...args });
            return '';
        } catch (err) {
            const why = errorText(err);
            this.#store.ui.toast(why, 5000);
            return why;
        }
    }
}

/** A map of one kind of value kept in the browser's storage; anything else in it is not there. */
function kept<T>(key: string, is: (v: unknown) => v is T): Record<string, T> {
    const all = localJson(key);
    if (!all || typeof all !== 'object' || Array.isArray(all)) return {};
    return Object.fromEntries(Object.entries(all).filter((e): e is [string, T] => is(e[1])));
}
const numbers = (key: string) => kept(key, (v): v is number => typeof v === 'number');

/** How long what a room said of its unread is good for, as the window is looked at again. */
export const SAID_MS = 60_000;
/** How long after a channel's catch-up the room's number is asked for again: others end theirs meanwhile. */
export const RECOUNT_MS = 500;
/** The pauses before a question for it that got no answer goes again. */
export const SAID_AGAIN_MS = [3_000, 10_000, 30_000];

const NOTHING_SAID: ReadonlyMap<string, MuxUnread> = new Map();

function low(jid: string): string {
    return roomOf(jid).toLowerCase();
}

/** A channel asked for without encryption was made, but not as that: encrypted, or nobody could say. */
export class ChannelMadeOtherwise extends Error {
    constructor(readonly encrypted: boolean) {
        super('the channel was made with another encryption');
    }
}

/** A room was made, but not with the encryption asked for (`omemo` or `none`; else nobody could say). */
export class RoomMadeOtherwise extends Error {
    constructor(
        readonly room: string,
        readonly encryption: string,
    ) {
        super('the room was made with another encryption');
    }
}

export function mux(store: Store): Mux {
    return store.feature('mux', (s) => new Mux(s));
}
