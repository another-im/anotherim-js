import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { t } from '../i18n/index.js';
import { errorText } from './observable.js';
import { probeRoom } from './room-discovery.js';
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
    /** A channel's description. */
    description?: string;
    /** A private group's members, by bare JID. */
    members?: string[];
}

export type CreatePhase = 'idle' | 'working' | 'done' | 'taken' | 'failed';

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
}

const IDLE: CreateState = { phase: 'idle', room: '', error: '', refused: [], subscribed: false };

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

/** A private group's address: ten random letters and digits, as Conversations makes one up. */
export function randomLocal(): string {
    const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = crypto.getRandomValues(new Uint8Array(10));
    return [...bytes].map((b) => abc[b % abc.length]).join('');
}

/**
 * The account's MUC service: the domain walk's service with a
 * conference/text identity that speaks XEP-0045 (conference.<domain> among
 * several), else conference.<domain> as the join sheet guesses.
 */
export async function mucService(backend: Backend, acc: string): Promise<string> {
    const domain = acc.slice(acc.indexOf('@') + 1).toLowerCase();
    const guess = `conference.${domain}`;
    const services = await backend.request<JsonValue>('search', 'services', { acc }).catch(() => null);
    if (!Array.isArray(services)) return guess;
    const found: string[] = [];
    for (const s of services) {
        if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
        const ids = Array.isArray(s.identities) ? s.identities : [];
        const features = Array.isArray(s.features) ? s.features.map(String) : [];
        const text = ids.some((i) => !!i && typeof i === 'object' && !Array.isArray(i) && i.category === 'conference' && i.type === 'text');
        if (text && features.includes('http://jabber.org/protocol/muc')) found.push(String(s.jid ?? '').toLowerCase());
    }
    return found.find((j) => j === guess) ?? found.find(Boolean) ?? guess;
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

/**
 * Making one room: `create` walks it through and the state says where it
 * is. One creator makes one room; the sheet makes a new one for another try.
 */
export class RoomCreator {
    #backend: Backend;
    #state: CreateState = IDLE;
    #listeners = new Set<(s: CreateState) => void>();

    constructor(backend: Backend) {
        this.#backend = backend;
    }

    get state(): CreateState {
        return this.#state;
    }

    subscribe(fn: (s: CreateState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    async create(req: CreateRequest): Promise<CreateState> {
        if (this.#state.phase === 'working') return this.#state;
        const { acc, kind } = req;
        const b = this.#backend;
        this.#patch({ ...IDLE, phase: 'working' });
        let room = '';
        let created = false;
        let off: (() => void) | undefined;
        try {
            const service = await mucService(b, acc);
            const local = kind === 'channel' ? (req.local ?? '').trim() : randomLocal();
            if (!validLocal(local)) return this.#fail('', t('That address is not valid'));
            room = `${local}@${service}`.toLowerCase();
            this.#patch({ room });
            // A room that answers disco#info is there already: not joined, not touched.
            if (await probeRoom(b, acc, room)) return this.#taken(room);
            making.add(key(acc, room));
            off = b.on('muc', 'RoomCreated', (args) => {
                if (String(args.acc ?? '') === acc && String(args.jid ?? '').toLowerCase() === room) created = true;
            });
            const nick = String((await b.request<JsonValue>('bookmarks', 'default_nick', { acc }).catch(() => '')) ?? '') || acc.split('@')[0]!;
            const joined = await b.request<JsonValue>('muc', 'join', { acc, jid: room, nick });
            const asNick = joined && typeof joined === 'object' && !Array.isArray(joined) && joined.nick ? String(joined.nick) : nick;
            // Answered after any <RoomCreated> of the join (see above).
            await b.request('muc', 'is_joined', { acc, jid: room }).catch(() => undefined);
            if (!created) {
                b.notify('muc', 'leave', { acc, jid: room });
                return this.#taken(room);
            }

            const raw = await b.request<JsonValue>('muc', 'get_config', { acc, jid: room });
            const form = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as unknown as WireForm) : null;
            if (!form?.fields?.length) throw new Error(t('The room sent no settings to change.'));
            const answers = createAnswers(form, kind, req.name, req.description ?? '');
            await b.request('muc', 'set_config', { acc, jid: room, form: configSubmit(form, answers) as unknown as JsonValue });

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

            const refused: CreateState['refused'] = [];
            if (kind === 'private') {
                const members = [...new Set((req.members ?? []).map((j) => j.trim().toLowerCase()).filter(Boolean))];
                for (const jid of members) {
                    try {
                        await b.request('muc', 'affiliation', { acc, jid: room, target: jid, affiliation: 'member' });
                    } catch (err) {
                        refused.push({ jid, message: errorText(err) });
                    }
                    b.notify('muc', 'invite', { acc, jid: room, to: jid });
                }
                // On by default in such a room; said so, as the padlock would.
                await b.request('omemo', 'set_enabled', { acc, jid: room, value: 1 }).catch(() => undefined);
            }
            return this.#patch({ phase: 'done', refused, subscribed });
        } catch (err) {
            if (room && created) b.notify('muc', 'leave', { acc, jid: room });
            return this.#fail(room, errorText(err));
        } finally {
            off?.();
            if (room) making.delete(key(acc, room));
        }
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

const watched = new WeakSet<Store>();

/**
 * A room a join of ours created that nobody configures (#9 C35): a room
 * typed into Join room that did not exist, say. XEP-0045 §10.1.1 keeps it
 * locked until its owner configures it, and Prosody keeps everyone else
 * out meanwhile, so it is unlocked as an instant room with the service's
 * defaults (§10.1.2). The create sheet's own rooms are its business.
 */
export function watchCreatedRooms(store: Store): void {
    if (watched.has(store)) return;
    watched.add(store);
    store.backend.on('muc', 'RoomCreated', (args) => {
        const acc = String(args.acc ?? '');
        const room = String(args.jid ?? '');
        if (!acc || !room || making.has(key(acc, room.toLowerCase()))) return;
        void store.backend.request('muc', 'create_instant', { acc, jid: room }).catch(() => {
            // Nothing to tell: the room stays as the service left it.
        });
    });
}
