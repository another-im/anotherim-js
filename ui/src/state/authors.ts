import type { Store } from './store.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import { unescapeNode } from '../protocol/jid.js';
import { Observable } from './observable.js';
import { accChatKey } from './per-account.js';

/**
 * Who wrote each message in a chat, by the name tacky resolves -- room nick,
 * else roster name, else PEP nick, else the JID: the Qt client's
 * `AuthorNames`. One `author get` per chat for the whole map, then
 * `author <Changed>`: one sender (`-from`/`-name`) or several at once
 * (`-authors {from_jid name ...}`, an archive page or
 * a fresh session's rebuild).
 *
 * A session coming up rebuilds a room's occupants, so what was resolved
 * against the old one is stale and `<Changed>` will not replay it: every map
 * of that account is dropped and asked again the next time it is wanted.
 */
export class AuthorNames extends Observable {
    #store: Store;
    /** "acc\nchat" -> from_jid -> name */
    #names = new Map<string, Record<string, string>>();
    #asked = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('author', 'Changed', (args) => {
            const k = accChatKey(String(args.acc ?? ''), String(args.chat ?? ''));
            const map = this.#names.get(k);
            if (!map) return;
            const changed = changedNames(args);
            if (!Object.keys(changed).length) return;
            this.#names.set(k, { ...map, ...changed });
            this.changed();
        });
        store.onConnected((acc) => {
            let dropped = false;
            for (const k of [...this.#asked]) {
                if (!k.startsWith(`${acc}\n`)) continue;
                this.#asked.delete(k);
                this.#names.delete(k);
                dropped = true;
            }
            if (dropped) this.changed();
        });
    }

    /** What a room says of itself comes from its bare address: under the room's name, a channel's its own. */
    #roomItself(acc: string, chat: string): Record<string, string> {
        const s = this.#store.state;
        const row = s.chats.find((c) => c.groupchat && c.jid === chat && chatAcc(c, s.activeAccount) === acc);
        const name = (row?.mux_room ? row.name?.split(' · ').pop() : row?.name) ?? '';
        return name ? { [roomOf(chat)]: name } : {};
    }

    /** The chat's map, asked for on first use; empty until it lands. */
    names(acc: string, chat: string): Record<string, string> {
        if (!acc || !chat) return NO_AUTHORS;
        const k = accChatKey(acc, chat);
        if (!this.#asked.has(k)) {
            this.#asked.add(k);
            this.#store.api.authorGet(acc, chat).then(
                (map) => {
                    if (!this.#asked.has(k)) return;
                    this.#names.set(k, { ...this.#roomItself(acc, chat), ...(map ?? {}), ...(this.#names.get(k) ?? {}) });
                    this.changed();
                },
                // Left as it was: the next connected edge asks again.
                () => undefined,
            );
        }
        return this.#names.get(k) ?? NO_AUTHORS;
    }

    /** The name behind a `from_jid`, the JID standing in until one is known. */
    name(acc: string, chat: string, from: string): string {
        if (!from) return '';
        return this.names(acc, chat)[from] || from;
    }

}

/**
 * What one `author <Changed>` names: its `authors` map (an object, or the
 * Tcl dict's flat list should one come through unconverted), else its one
 * `from`/`name`.
 */
export function changedNames(args: Record<string, unknown>): Record<string, string> {
    const out: Record<string, string> = {};
    const many = args.authors;
    if (Array.isArray(many)) {
        for (let i = 0; i + 1 < many.length; i += 2) {
            const from = String(many[i] ?? '');
            if (from) out[from] = String(many[i + 1] ?? '');
        }
    } else if (many && typeof many === 'object') {
        for (const [from, name] of Object.entries(many as Record<string, unknown>)) {
            if (from) out[from] = String(name ?? '');
        }
    }
    const from = String(args.from ?? '');
    if (from) out[from] = String(args.name ?? '');
    return out;
}

/**
 * The name to draw over a message from `from`: the one `author get` gave,
 * else the row's nick, else the resource of `room/nick` (a room sender's
 * nick), else the JID's local part -- never empty for a sender, and never
 * the bare JID tacky stands in with when it knows no name.
 *
 * tacky's map knows a room's present occupants and the senders the store
 * held when the map was first built; a message stored after that from
 * someone not in the room (a members-only room's archive catch-up, a sender
 * who has left) gets no `<Changed>`, so the map may never have its sender
 * and a lookup alone drew no name at all.
 */
export function authorOf(names: Record<string, string>, from: string, nick = ''): string {
    if (!from) return nick;
    const slash = from.indexOf('/');
    const bare = slash >= 0 ? from.slice(0, slash) : from;
    const named = knownName(names, from);
    if (named) return named;
    if (nick) return nick;
    if (slash >= 0 && slash < from.length - 1) return from.slice(slash + 1);
    const at = bare.indexOf('@');
    return at > 0 ? unescapeNode(bare.slice(0, at)) : bare;
}

/**
 * The name tacky's map gives `from`, '' when it gives none -- or only the
 * bare JID itself, its stand-in for a 1:1 peer with no roster name and no
 * published nick (an older author.tcl ResolveBareName), which would draw
 * their action as "alice@example.com waves".
 */
export function knownName(names: Record<string, string>, from: string): string {
    const named = names[from];
    if (!named) return '';
    const bare = from.split('/')[0] ?? from;
    return named.toLowerCase() === bare.toLowerCase() ? '' : named;
}

/**
 * The name a message row is drawn with (its `/me` lead, its picture's
 * initial): ours (`own`, `selfName`) for our own row in a 1:1, else
 * `authorOf`. tacky's map names our bare JID by the JID itself when we
 * have no PEP nick and no roster row of our own, which drew our own action
 * as "* me@example.com waves". A room's own row keeps
 * its nick.
 */
export function rowAuthor(names: Record<string, string>, m: { is_outgoing: boolean; from_jid?: string; nick?: string }, groupchat: boolean, own: string): string {
    if (m.is_outgoing && !groupchat && own) return own;
    return authorOf(names, m.from_jid ?? '', m.nick);
}

/**
 * A 1:1 chat's names with ours added under the account's JID, for the
 * faces on a reaction chip (message-row.ts): the same object while
 * `names`, `acc` and `own` stay, so the rows it is handed to are not
 * redrawn on every pass.
 */
export function namesWithSelf(names: Record<string, string>, acc: string, own: string): Readonly<Record<string, string>> {
    const was = withSelf.get(names);
    if (was && was.acc === acc && was.own === own) return was.map;
    const map = own && acc ? { ...names, [acc]: own } : names;
    withSelf.set(names, { acc, own, map });
    return map;
}

/** One empty map for every chat whose names have not landed, so what is keyed on it holds. */
const NO_AUTHORS: Record<string, string> = {};

const withSelf = new WeakMap<Record<string, string>, { acc: string; own: string; map: Readonly<Record<string, string>> }>();

/** The store's one `AuthorNames`. */
export function authors(store: Store): AuthorNames {
    return store.feature('authors', (s) => new AuthorNames(s));
}
