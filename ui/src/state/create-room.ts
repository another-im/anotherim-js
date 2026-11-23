import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { t } from '../i18n/index.js';
import { errorText } from './observable.js';
import { probeRoom } from './room-discovery.js';
import { sendInvite } from './muc-room.js';
import { configSubmit, seedAnswers } from './room-config.js';
import type { WireForm } from './forms.js';
import type { Store } from './store.js';

/*
 * A new room from the pencil's menu, of one of two kinds, as Conversations
 * offers them ("Create private group chat", "Create public channel"):
 *
 *  - a private group: members-only, non-anonymous, unlisted, at a random
 *    address (Conversations' way), its members made members and invited,
 *    and OMEMO on (XEP-0384 §5.7 needs exactly that kind of room);
 *  - a public channel: listed in the service's rooms (disco#items, what
 *    muc#roomconfig_publicroom governs), open, semi-anonymous, at an
 *    address made from its name. No OMEMO: a semi-anonymous room cannot
 *    carry it.
 *
 * Both persistent, archived where the service offers it, and with MucSub
 * (ejabberd's muc#roomconfig_allow_subscription) allowed and ourselves
 * subscribed where the service speaks it, so the room's messages reach the
 * account's archive and push while no client is in it.
 *
 * The room is made by joining it (XEP-0045 §10.1.1): the room answers a
 * join that created it with status 201, which libtacky reports as
 * `muc <RoomCreated>` after the join's own answer, so a request sent after
 * that answer (`muc is_joined`) is answered only once any <RoomCreated>
 * of it has been heard. No 201: the room was there already, someone else's
 * or ours, and is left as it is -- left, and nothing configured.
 */

export type RoomKind = 'private' | 'channel';

export interface CreateRequest {
    acc: string;
    kind: RoomKind;
    /** The room's name: optional for a private group, required for a channel. */
    name: string;
    /** A channel's address local part; a private group's is made here. */
    local?: string;
    /** The classic room service to make it on; the account's own when not given. */
    service?: string;
    /** A channel's description. */
    description?: string;
    /** A private group's members, by bare JID. */
    members?: string[];
}

export type CreatePhase = 'idle' | 'working' | 'done' | 'taken' | 'failed' | 'cancelled';

export interface CreateState {
    phase: CreatePhase;
    /** The room's bare JID, once known. */
    room: string;
    /** What stopped it, in the server's words where it gave some. */
    error: string;
    /** Members the room would not make members (they were still invited). */
    refused: Array<{ jid: string; message: string }>;
    /** Whether we are subscribed to the room (MucSub). */
    subscribed: boolean;
    /** A private group whose messages will not go out encrypted: why, for the user; '' when they will. */
    unencrypted: string;
}

const IDLE: CreateState = { phase: 'idle', room: '', error: '', refused: [], subscribed: false, unencrypted: '' };

/** The rooms a creator is making, by `acc room`: the 201 watcher leaves them to it. */
const making = new Set<string>();
const key = (acc: string, room: string) => `${acc} ${room.toLowerCase()}`;

/** Characters no JID local part may carry (RFC 7622 §3.3.1), and white space. */
const BAD_LOCAL = /[\s"&'/:<>@\\]/;

/** Whether a typed address local part would do: 1 to 64 characters, none a JID forbids. */
export function validLocal(s: string): boolean {
    return s.length > 0 && s.length <= 64 && !BAD_LOCAL.test(s) && s === s.trim();
}

/** The address a channel's name suggests: lower case, accents off, words joined by "-". */
export function localFromName(name: string): string {
    return name
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}._-]+/gu, '-')
        .replace(/^[-._]+|[-._]+$/g, '')
        .slice(0, 64)
        .replace(/[-._]+$/, '');
}

/**
 * A private group's address: ten random letters and digits, as Conversations
 * makes one up, each equally likely (a byte at or over 252, which would
 * favour the first four, is drawn again).
 */
export function randomLocal(): string {
    const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const fair = 256 - (256 % abc.length);
    let out = '';
    while (out.length < 10) {
        for (const b of crypto.getRandomValues(new Uint8Array(16))) {
            if (b < fair && out.length < 10) out += abc[b % abc.length];
        }
    }
    return out;
}

/**
 * The account's MUC service: the domain walk's service with a
 * conference/text identity that speaks XEP-0045 (conference.<domain> among
 * several), else conference.<domain> as a last guess (Join room shows no guess: room-discovery.ts `ownRoomService`).
 */
export async function mucService(backend: Backend, acc: string): Promise<string> {
    const guess = guessedService(acc);
    const services = await backend.request<JsonValue>('search', 'services', { acc }).catch(() => null);
    return conferenceServices(services, guess)[0] ?? guess;
}

/** conference.<domain>: where a server's rooms live by convention, the guess when it names none. */
export function guessedService(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? '' : `conference.${acc.slice(at + 1).toLowerCase()}`;
}

/**
 * The room services in a `search services` list: those with a
 * conference/text identity that speak XEP-0045, in the server's order but
 * `guess` (conference.<domain>) first when it is one of them.
 */
export function conferenceServices(services: unknown, guess = ''): string[] {
    if (!Array.isArray(services)) return [];
    const found: string[] = [];
    for (const s of services as JsonValue[]) {
        if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
        const ids = Array.isArray(s.identities) ? s.identities : [];
        const features = Array.isArray(s.features) ? s.features.map(String) : [];
        const text = ids.some((i) => !!i && typeof i === 'object' && !Array.isArray(i) && i.category === 'conference' && i.type === 'text');
        const jid = String(s.jid ?? '').toLowerCase();
        if (text && jid && features.includes('http://jabber.org/protocol/muc') && !found.includes(jid)) found.push(jid);
    }
    return found.includes(guess) ? [guess, ...found.filter((j) => j !== guess)] : found;
}

/**
 * Every room service the account's server announces (#119: yax.im has no
 * conference.<domain>), for the join sheet. tacky walks the domain once a
 * session; an empty list may be a walk not finished yet, so a fresh one is
 * asked for and its report awaited, `wait` ms at most. Empty when the
 * server names none, or would not say.
 */
export async function mucServices(backend: Backend, acc: string, wait = 15_000): Promise<string[]> {
    const guess = guessedService(acc);
    const cached = await backend.request<JsonValue>('search', 'services', { acc }).catch(() => null);
    // A finished walk lists the server's services; one with no room service among them is the answer.
    if (Array.isArray(cached) && cached.length) return conferenceServices(cached, guess);
    let stop = () => {};
    const fresh = new Promise<string[]>((resolve) => {
        const off = backend.on('search', 'Services', (args) => {
            if (args.acc !== undefined && args.acc !== acc) return;
            stop();
            resolve(conferenceServices(args.services, guess));
        });
        const timer = setTimeout(() => {
            stop();
            resolve([]);
        }, wait);
        stop = () => {
            off();
            clearTimeout(timer);
        };
    });
    const now = await backend.request<JsonValue>('search', 'services', { acc, refresh: 1 }).catch(() => null);
    if (Array.isArray(now) && now.length) {
        stop();
        return conferenceServices(now, guess);
    }
    return fresh;
}

/** The vars each setting goes by: the registry's, then ejabberd's and Prosody's own. */
const VARS = {
    name: ['muc#roomconfig_roomname'],
    description: ['muc#roomconfig_roomdesc'],
    persistent: ['muc#roomconfig_persistentroom'],
    public: ['muc#roomconfig_publicroom'],
    membersOnly: ['muc#roomconfig_membersonly'],
    whois: ['muc#roomconfig_whois'],
    password: ['muc#roomconfig_passwordprotectedroom'],
    archive: ['muc#roomconfig_mam', 'mam', 'muc#roomconfig_enablearchiving'],
    subscription: ['muc#roomconfig_allow_subscription', 'allow_subscription'],
};

/**
 * The answers to the server's own form for a new room of this kind: its
 * own values, with each setting the form has turned the kind's way. A
 * setting the form lacks is not added (`configSubmit` sends only its
 * fields), and a pick is set only to an option it offers.
 */
export function createAnswers(form: WireForm, kind: RoomKind, name: string, description = ''): Record<string, string[]> {
    const answers = seedAnswers(form);
    const fields = form.fields ?? [];
    const set = (vars: string[], value: string) => {
        for (const f of fields) {
            if (!f.var || !vars.includes(f.var)) continue;
            const options = f.options?.map((o) => o.value);
            if (options?.length && !options.includes(value)) continue;
            answers[f.var] = [value];
        }
    };
    const priv = kind === 'private';
    if (name.trim()) set(VARS.name, name.trim());
    if (description.trim()) set(VARS.description, description.trim());
    set(VARS.persistent, '1');
    set(VARS.archive, '1');
    set(VARS.subscription, '1');
    set(VARS.password, '0');
    set(VARS.public, priv ? '0' : '1');
    set(VARS.membersOnly, priv ? '1' : '0');
    set(VARS.whois, priv ? 'anyone' : 'moderators');
    return answers;
}

/** Thrown inside `create` once `cancel` was called. */
const CANCELLED = Symbol('cancelled');

/** How long a private group's OMEMO is waited for (the room's disco#info, asked again after its configuration), and how often asked. */
export interface CreatorOptions {
    omemoWaitMs?: number;
    omemoStepMs?: number;
}

/** How many random addresses a private group tries before giving up. */
const PRIVATE_TRIES = 3;

/**
 * Making one room: `create` walks it through and the state says where it
 * is. One creator makes one room; the sheet makes a new one for another try.
 * `cancel` stops it at the next step: a room it made by then is destroyed,
 * nothing is bookmarked or opened, and the state ends `cancelled`.
 */
export class RoomCreator {
    #backend: Backend;
    #state: CreateState = IDLE;
    #listeners = new Set<(s: CreateState) => void>();
    #cancelled = false;
    #omemoWaitMs: number;
    #omemoStepMs: number;

    constructor(backend: Backend, opts: CreatorOptions = {}) {
        this.#backend = backend;
        this.#omemoWaitMs = opts.omemoWaitMs ?? 8000;
        this.#omemoStepMs = opts.omemoStepMs ?? 250;
    }

    get state(): CreateState {
        return this.#state;
    }

    subscribe(fn: (s: CreateState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Stop where it is: the sheet was closed. Nothing once it is done. */
    cancel(): void {
        if (this.#state.phase !== 'working') return;
        this.#cancelled = true;
    }

    async create(req: CreateRequest): Promise<CreateState> {
        if (this.#state.phase === 'working') return this.#state;
        const b = this.#backend;
        this.#patch({ ...IDLE, phase: 'working' });
        try {
            const service = req.service || (await mucService(b, req.acc));
            this.#check();
            if (req.kind === 'channel') {
                const local = (req.local ?? '').trim();
                if (!validLocal(local)) return this.#fail('', t('That address is not valid'));
                const room = `${local}@${service}`.toLowerCase();
                return (await this.#attempt(req, room)) ?? this.#taken(room);
            }
            // A private group's address is ours to pick: one someone has is
            // passed over for another, not put to the user.
            for (let i = 0; i < PRIVATE_TRIES; i++) {
                const made = await this.#attempt(req, `${randomLocal()}@${service}`);
                if (made) return made;
            }
            return this.#taken(this.#state.room);
        } catch (err) {
            if (err === CANCELLED) return this.#patch({ phase: 'cancelled', error: '' });
            return this.#fail(this.#state.room, errorText(err));
        }
    }

    /** One room at one address: `done`, null when the address is taken, or a throw (`failed`, or CANCELLED). */
    async #attempt(req: CreateRequest, room: string): Promise<CreateState | null> {
        const { acc, kind } = req;
        const b = this.#backend;
        let created = false;
        let off: (() => void) | undefined;
        this.#patch({ room });
        try {
            // A room that answers disco#info is there already: not joined, not touched.
            if (await probeRoom(b, acc, room)) return null;
            this.#check();
            making.add(key(acc, room));
            off = b.on('muc', 'RoomCreated', (args) => {
                if (String(args.acc ?? '') === acc && String(args.jid ?? '').toLowerCase() === room) created = true;
            });
            const nick = String((await b.request<JsonValue>('bookmarks', 'default_nick', { acc }).catch(() => '')) ?? '') || acc.split('@')[0]!;
            this.#check();
            const joined = await b.request<JsonValue>('muc', 'join', { acc, jid: room, nick });
            const asNick = joined && typeof joined === 'object' && !Array.isArray(joined) && joined.nick ? String(joined.nick) : nick;
            // Answered after any <RoomCreated> of the join (see above).
            await b.request('muc', 'is_joined', { acc, jid: room }).catch(() => undefined);
            if (!created) {
                b.notify('muc', 'leave', { acc, jid: room });
                return null;
            }
            this.#check();

            const raw = await b.request<JsonValue>('muc', 'get_config', { acc, jid: room });
            const form = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as unknown as WireForm) : null;
            if (!form?.fields?.length) throw new Error(t('The room sent no settings to change.'));
            const answers = createAnswers(form, kind, req.name, req.description ?? '');
            this.#check();
            await b.request('muc', 'set_config', { acc, jid: room, form: configSubmit(form, answers) as unknown as JsonValue });
            this.#check();

            const refused: CreateState['refused'] = [];
            let unencrypted = '';
            const members = kind === 'private' ? [...new Set((req.members ?? []).map((j) => j.trim().toLowerCase()).filter(Boolean))] : [];
            if (kind === 'private') {
                for (const jid of members) {
                    try {
                        await b.request('muc', 'affiliation', { acc, jid: room, target: jid, affiliation: 'member' });
                    } catch (err) {
                        refused.push({ jid, message: errorText(err) });
                    }
                    this.#check();
                }
                // The room is opened only once its messages go out
                // encrypted, or the user is told why they will not.
                unencrypted = privateForm(form, answers)
                    ? await this.#omemoOn(acc, room)
                    : t('The server refused a members-only, non-anonymous group, so it is not end-to-end encrypted.');
                this.#check();
            }

            // Joined on every connect, under its name, as any room joined from the list.
            await b.request('bookmarks', 'item', { acc, jid: room, name: req.name.trim(), nick: asNick, autojoin: 1 }).catch(() => undefined);

            let subscribed = false;
            const mucsub = await b.request<JsonValue>('mucsub', 'supported', { acc, jid: room }).catch(() => false);
            if (mucsub === true || mucsub === 1 || mucsub === '1') {
                subscribed = await b.request('mucsub', 'subscribe', { acc, jid: room, nick: asNick }).then(
                    () => true,
                    () => false,
                );
            }
            // Invited once the room is what it will be, once each: directly
            // (XEP-0249), or through the room instead for anyone it would not
            // make a member, so the room can still let them in.
            for (const jid of members) sendInvite(b, acc, room, jid, { throughRoom: refused.some((r) => r.jid === jid) });
            return this.#patch({ phase: 'done', refused, subscribed, unencrypted });
        } catch (err) {
            // A room we made goes again: on a service that does not lock new
            // rooms (ejabberd) it would stay, kept, with the service's defaults.
            if (created) {
                await b.request('muc', 'destroy_room', { acc, jid: room }).catch(() => b.notify('muc', 'leave', { acc, jid: room }));
            }
            throw err;
        } finally {
            off?.();
            making.delete(key(acc, room));
        }
    }

    /**
     * Turn the private group's OMEMO on and wait, bounded, until the room
     * says it is: libtacky takes it only once the room's disco#info, asked
     * again after the configuration, names it members-only and
     * non-anonymous. '' once on, else why not, in words for the user.
     */
    async #omemoOn(acc: string, room: string): Promise<string> {
        const b = this.#backend;
        const deadline = Date.now() + this.#omemoWaitMs;
        const status = () => b.request<{ enabled?: boolean; eligible?: boolean } | null>('omemo', 'room_status', { acc, jid: room }).catch(() => null);
        let why = '';
        for (;;) {
            this.#check();
            const s = await status();
            if (s?.enabled) return '';
            if (s?.eligible) {
                try {
                    await b.request('omemo', 'set_enabled', { acc, jid: room, value: 1 });
                    why = '';
                } catch (err) {
                    why = errorText(err);
                }
                if ((await status())?.enabled) return '';
            }
            if (Date.now() >= deadline) break;
            await new Promise((r) => setTimeout(r, this.#omemoStepMs));
        }
        return why
            ? t('Messages in this group are not end-to-end encrypted: {why}', { why })
            : t('Messages in this group are not end-to-end encrypted yet: the room did not allow it in time.');
    }

    #check(): void {
        if (this.#cancelled) throw CANCELLED;
    }

    #taken(room: string): CreateState {
        return this.#patch({ phase: 'taken', error: t('{room} exists already. Pick another address.', { room }) });
    }

    #fail(room: string, error: string): CreateState {
        return this.#patch({ phase: 'failed', room, error });
    }

    #patch(p: Partial<CreateState>): CreateState {
        this.#state = { ...this.#state, ...p };
        for (const fn of [...this.#listeners]) fn(this.#state);
        return this.#state;
    }
}

/** Whether the answers make the room members-only and non-anonymous: the form had both questions and they are answered so. */
function privateForm(form: WireForm, answers: Record<string, string[]>): boolean {
    const has = (vars: string[], value: string) => (form.fields ?? []).some((f) => !!f.var && vars.includes(f.var) && answers[f.var]?.[0] === value);
    return has(VARS.membersOnly, '1') && has(VARS.whois, 'anyone');
}

const watched = new WeakSet<Store>();

/** Rooms the user just joined by an address typed into Join room, by `acc room`, with when. */
const typed = new Map<string, number>();
const TYPED_FOR_MS = 120_000;

/**
 * Join room's join of a typed address: should that join create the room,
 * the watcher below unlocks it. Only these: a 201 at a bookmark's autojoin
 * (a room gone from the server, made again by our rejoin) is left as the
 * service has it.
 */
/** Whether a creator is making the room now (state/room-follow.ts leaves its subscribe to it). */
export function isMaking(acc: string, room: string): boolean {
    return making.has(key(acc, room));
}

export function expectTypedJoin(acc: string, room: string): void {
    typed.set(key(acc, room), Date.now());
}

/**
 * A room the user made by joining a fresh address in Join room (#9 C35).
 * XEP-0045 §10.1.1 keeps it locked until its owner configures it, and
 * Prosody keeps everyone else out meanwhile, so it is unlocked as an
 * instant room with the service's defaults (§10.1.2). The create sheet's
 * own rooms are its business, and a 201 nobody asked for (a bookmarked
 * room's rejoin) is not answered.
 */
export function watchCreatedRooms(store: Store): void {
    if (watched.has(store)) return;
    watched.add(store);
    store.backend.on('muc', 'RoomCreated', (args) => {
        const acc = String(args.acc ?? '');
        const room = String(args.jid ?? '');
        if (!acc || !room) return;
        const k = key(acc, room);
        const at = typed.get(k);
        typed.delete(k);
        if (making.has(k) || at === undefined || Date.now() - at > TYPED_FOR_MS) return;
        void store.backend.request('muc', 'create_instant', { acc, jid: room }).catch(() => {
            // Nothing to tell: the room stays as the service left it.
        });
    });
}
