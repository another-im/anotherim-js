import { chatAcc, type ChatEntry } from '../protocol/model.js';
import { chatLevel, muteEnd } from './mute.js';
import { onStoreOpen, type Store } from './store.js';
import { syncStore } from './sync.js';
import { refusedForGood } from './workspace-pins.js';
import { normJid } from './tag-filter.js';
import { tags } from './tags.js';
import { workspaces } from './workspaces.js';

/*
 * A workspace's notification setting reaching push (the owner's ruling for
 * libtacky 1.3): libtacky's push no longer reads the workspaces, so the
 * setting is carried as per-chat mutes of libtacky's own (`chats mute
 * -until never`, with `-mentions 1` on a room for Mentions), which its push
 * lists and every device already honour.
 *
 * Which chats: those the loudest-wins rule silences (Workspaces.silences):
 * among the workspaces a chat is under that have a setting, Off if the
 * loudest is Off, Mentions if it is Mentions; none while Workspaces is off.
 * Mentions is a room's: a chat with a person has none, so it is left alone (issue #302).
 * Recomputed, a moment after the records, the switch, the accounts or the
 * chat list change.
 *
 * A chat the user muted themselves is never touched: each mute made here is
 * noted in the account's sync store, an entry a chat (`shared`,
 * `wsmute/<chat jid>` "none"|"mentions"), and only those noted are lifted
 * when the chat is no longer silenced. So the note comes first, and a chat
 * whose note the store does not take is not muted. One the user changed
 * meanwhile (unmuted, muted for a time, set otherwise) is theirs from then
 * on: an unmute made while it is still silenced is remembered as "user", so
 * it is not muted again until the workspace lets it go. Nothing is muted or
 * written for an account before its store was read in step with the server
 * this session (SyncStore.synced), or a device starting from a stale copy
 * would undo another device's "user".
 *
 * The versions through 0.11 keep all notes of an account in one value
 * (`workspace-mutes`, {"<chat jid>": word}), which holds a few hundred. It is
 * read beside the entries, a "user" in either being the user's word, and
 * written on for them while it fits; else the "user" ones alone.
 *
 * All messages is a level too (issue #306): the window's rooms on mentions
 * only, a room's default, are put on every message, since libtacky tells of
 * nothing else there. Noted apart, likewise (`wsraise/<chat jid>`, and
 * `WORKSPACE_RAISED_KEY` for the older versions), "all" for a room raised here, put back on mentions only when the window lets it go, "user"
 * for one the user set back meanwhile, left alone until then. A room off,
 * quiet or on mentions for a time is the user's own and not raised.
 */

/** The sync store key of the mutes the workspaces made, per account, as the versions through 0.11 keep them. */
export const WORKSPACE_MUTES_KEY = 'workspace-mutes';

/** The same of the rooms the workspaces put on every message. */
export const WORKSPACE_RAISED_KEY = 'workspace-raised';

/** A chat's own note, of a mute and of a room raised: these and the chat's JID. */
export const WSMUTE_PREFIX = 'wsmute/';
export const WSRAISE_PREFIX = 'wsraise/';

/** What a workspace asks of a chat: silenced, or mentions only; "user" for one the user took back. */
export type ImposedMute = 'none' | 'mentions' | 'user';

const SETTLE_MS = 400;
/** The most bytes of an older version's map written: a value may take 16384. */
const MAP_MAX = 15_000;
/** How long until a note that failed for now is tried again. */
const AGAIN_MS = 60_000;

type Note = ImposedMute | 'all';

/** One kind of note: its entries' prefix, the older versions' map, the words it takes. */
interface Kind<T extends Note> {
    prefix: string;
    map: string;
    words: readonly T[];
}
const MUTED: Kind<ImposedMute> = { prefix: WSMUTE_PREFIX, map: WORKSPACE_MUTES_KEY, words: ['none', 'mentions', 'user'] };
const RAISED: Kind<'all' | 'user'> = { prefix: WSRAISE_PREFIX, map: WORKSPACE_RAISED_KEY, words: ['all', 'user'] };

/** What is asked of libtacky for a chat once its note stands. */
type Acts = Map<string, () => void>;

export class WorkspaceMutes {
    #store: Store;
    #timer: ReturnType<typeof setTimeout> | null = null;
    /** "acc\njid" of the mutes seen in place this session: one found lifted after that was the user's doing. */
    #confirmed = new Set<string>();
    /** "acc\njid" of the mutes sent this session, sent once: a row that does not take it is not asked again and again. */
    #sent = new Set<string>();
    /** "acc\njid" of the mutes lifted this session: a device that asks otherwise (an older version, for one) puts them back, and the two would go on for ever. */
    #lifted = new Set<string>();
    /** The same three for the rooms raised (`#raise`). */
    #raised = { confirmed: new Set<string>(), sent: new Set<string>(), lifted: new Set<string>() };
    #rows: readonly ChatEntry[] | null = null;
    /** "acc\nentry key" of the notes the store did not take, and until when they are not tried again (ms). */
    #refused = new Map<string, number>();
    /** "acc\nprefix" -> the newest look whose notes were sent: it alone writes the older versions' map. */
    #looks = new Map<string, number>();
    #look = 0;

    constructor(store: Store) {
        this.#store = store;
        workspaces(store).subscribe(() => this.#soon());
        store.subscribe((s) => {
            if (s.chats === this.#rows) return;
            this.#rows = s.chats;
            this.#soon();
        });
        const sync = syncStore(store);
        for (const { map, prefix } of [MUTED, RAISED]) {
            sync.on(map, (_acc, key) => {
                if (key === map) this.#soon();
            });
            sync.on(prefix, () => this.#soon());
        }
        // An account's store in step with the server: its turn now.
        let synced = '';
        sync.subscribe(() => {
            const now = store.state.accounts.filter((a) => sync.synced(a)).join(' ');
            if (now === synced) return;
            synced = now;
            this.#soon();
        });
    }

    #soon(): void {
        if (this.#timer) clearTimeout(this.#timer);
        this.#timer = setTimeout(() => {
            this.#timer = null;
            this.apply();
        }, SETTLE_MS);
    }

    /** What the workspaces ask of chat `row` of `acc`, the loudest of them: undefined for nothing. Mentions and All are a room's. */
    wanted(row: ChatEntry, acc: string): 'none' | 'mentions' | 'all' | undefined {
        const ws = workspaces(this.#store);
        if (!ws.enabled) return undefined;
        let loudest = -1;
        for (const w of ws.list) {
            // By the rules alone: a filter on unread, muted or online would follow (and flip) the mute itself.
            if (!w.notify || !ws.showsByRules(w, row, acc)) continue;
            loudest = Math.max(loudest, w.notify === 'none' ? 0 : w.notify === 'mentions' ? 1 : 2);
        }
        if (loudest === 0) return 'none';
        return !row.groupchat ? undefined : loudest === 1 ? 'mentions' : loudest === 2 ? 'all' : undefined;
    }

    /** Bring every ready account's chats to what the workspaces ask (the debounced work; a test calls it). */
    apply(): void {
        const store = this.#store;
        const sync = syncStore(store);
        // A device with Use workspaces off (this device's switch) leaves the mutes the others made alone.
        if (!tags(store).loaded || !workspaces(store).enabled) return;
        const { accounts, chats, chatsListed, activeAccount } = store.state;
        const byAcc = new Map<string, ChatEntry[]>();
        for (const row of chats) {
            const acc = chatAcc(row, activeAccount);
            const list = byAcc.get(acc);
            if (list) list.push(row);
            else byAcc.set(acc, [row]);
        }
        for (const acc of accounts) {
            // The mutes made before are read first, in step with the server (<Synced>): from a copy
            // left from the last run, a chat the user unmuted on another device meanwhile ("user"
            // there) would be muted again here and the whole map written over theirs.
            if (!sync.synced(acc) || !chatsListed.includes(acc)) continue;
            const rows = byAcc.get(acc) ?? [];
            const had = this.#notes(acc, MUTED);
            const raised = this.#notes(acc, RAISED);
            const [loud, quiet]: [Acts, Acts] = [new Map(), new Map()];
            const up = this.#raise(acc, rows, raised, had, loud);
            const next = this.#account(acc, rows, had, up.back, quiet);
            this.#keep(acc, RAISED, raised, up.map, loud);
            this.#keep(acc, MUTED, had, next, quiet);
        }
    }

    /** The account's notes, by chat: the entries and an older version's map, "user" in either first. */
    #notes<T extends Note>(acc: string, kind: Kind<T>): Record<string, T> {
        const sync = syncStore(this.#store);
        const out = readMap(sync.json(acc, kind.map), kind.words);
        for (const [key, v] of sync.entries(acc, kind.prefix)) {
            const jid = key.slice(kind.prefix.length);
            if (jid && out[jid] !== 'user' && kind.words.includes(v.value as T)) out[jid] = v.value as T;
        }
        return out;
    }

    /** Bring the notes from `had` to `next`, each chat's `acts` done once its note stands; then the older versions' map. */
    #keep<T extends Note>(acc: string, kind: Kind<T>, had: Record<string, T>, next: Record<string, T>, acts: Acts): void {
        const sync = syncStore(this.#store);
        const sent: Promise<void>[] = [];
        for (const jid of new Set([...Object.keys(had), ...Object.keys(next)])) {
            const key = kind.prefix + jid;
            if (sync.get(acc, key)?.value === next[jid]) {
                acts.get(jid)?.();
                continue;
            }
            // Only in the map, and no room for an entry: it is noted there.
            if (had[jid] === next[jid] && this.#barred(acc, key)) {
                acts.get(jid)?.();
                continue;
            }
            sent.push(
                sync.set(acc, key, next[jid] ?? null).then(
                    () => {
                        this.#refused.delete(`${acc}\n${key}`);
                        // Let go of meanwhile: not done.
                        if (sync.get(acc, key)?.value === next[jid]) acts.get(jid)?.();
                    },
                    (err: unknown) => {
                        this.#refused.set(`${acc}\n${key}`, refusedForGood(err) ? Infinity : Date.now() + AGAIN_MS);
                        if (had[jid] === next[jid]) acts.get(jid)?.();
                    },
                ),
            );
        }
        if (!sent.length && sameMap(readMap(sync.json(acc, kind.map), kind.words), this.#copy(acc, kind, next))) return;
        const look = ++this.#look;
        this.#looks.set(`${acc}\n${kind.prefix}`, look);
        void Promise.all(sent).then(() => {
            if (this.#store.backend.stopped || this.#looks.get(`${acc}\n${kind.prefix}`) !== look) return;
            const copy = this.#copy(acc, kind, next);
            if (!sameMap(readMap(sync.json(acc, kind.map), kind.words), copy)) sync.put(acc, kind.map, Object.keys(copy).length ? copy : null);
        });
    }

    /** The map the versions through 0.11 are to find: the notes that stand, or, where they are too many, the "user" ones. */
    #copy<T extends Note>(acc: string, kind: Kind<T>, next: Record<string, T>): Record<string, T> {
        const stands = this.#notes(acc, kind);
        const all = Object.fromEntries(Object.entries(stands).filter(([jid]) => jid in next));
        const fits = (m: Record<string, T>) => new TextEncoder().encode(JSON.stringify(m)).length <= MAP_MAX;
        if (fits(all)) return all;
        const theirs = Object.fromEntries(Object.entries(all).filter(([, v]) => v === 'user'));
        // What stands in the map alone stays there.
        const sync = syncStore(this.#store);
        for (const [jid, v] of Object.entries(all)) if (!sync.get(acc, kind.prefix + jid)) theirs[jid] = v;
        return fits(theirs) ? theirs : readMap(sync.json(acc, kind.map), kind.words);
    }

    /** Whether the store refused the note and is not asked again yet. */
    #barred(acc: string, key: string): boolean {
        return (this.#refused.get(`${acc}\n${key}`) ?? 0) > Date.now();
    }

    /**
     * The rooms All messages puts on every message, and back. A room muted
     * by a window is let go first (`#account`) and raised once its row says
     * so; one put `back` here is muted, if a window asks, once its row does.
     */
    #raise(acc: string, rows: readonly ChatEntry[], had: Record<string, 'all' | 'user'>, muted: Record<string, ImposedMute>, acts: Acts): { map: Record<string, 'all' | 'user'>; back: Set<string> } {
        const api = this.#store.api;
        const { confirmed, sent, lifted } = this.#raised;
        const map: Record<string, 'all' | 'user'> = {};
        const back = new Set<string>();
        for (const row of rows) {
            const jid = row.jid;
            if (!row.groupchat || back.has(jid) || jid in map) continue;
            const key = `${normJid(acc)}\n${jid}`;
            const mine = had[jid];
            const level = chatLevel(row);
            const timed = muteEnd(row) !== null;
            if (this.wanted(row, acc) !== 'all') {
                // A mute for a time lapses back to every message, the level it was made over: put back then.
                if (mine === 'all' && (timed || (level === 'all' && lifted.has(key)))) map[jid] = 'all';
                else if (mine === 'all' && level === 'all') {
                    lifted.add(key);
                    api.chatMentionsOnly(acc, jid);
                    back.add(jid);
                }
                confirmed.delete(key);
                sent.delete(key);
                continue;
            }
            if (mine === 'user') map[jid] = 'user';
            else if (mine === 'all') {
                map[jid] = 'all';
                if (level === 'all') {
                    confirmed.add(key);
                    lifted.delete(key);
                } else if (level === 'mentions' && !timed) {
                    // Seen in place and set back since: the user's choice. Else not in place yet: asked once more.
                    if (confirmed.delete(key)) map[jid] = 'user';
                    else if (!sent.has(key)) this.#all(acc, jid, key, acts);
                }
            } else if (level === 'mentions' && !timed && !(muted[jid] === 'none' || muted[jid] === 'mentions') && !this.#barred(acc, WSRAISE_PREFIX + jid)) {
                this.#all(acc, jid, key, acts);
                map[jid] = 'all';
            }
        }
        return { map, back };
    }

    #all(acc: string, jid: string, key: string, acts: Acts): void {
        this.#raised.sent.add(key);
        this.#raised.lifted.delete(key);
        acts.set(jid, () => this.#store.api.chatNotifyAll(acc, jid));
    }

    #account(acc: string, rows: readonly ChatEntry[], had: Record<string, ImposedMute>, back: ReadonlySet<string>, acts: Acts): Record<string, ImposedMute> {
        const api = this.#store.api;
        const out: Record<string, ImposedMute> = {};
        const seen = new Set<string>();
        for (const row of rows) {
            const jid = row.jid;
            if (seen.has(jid)) continue;
            seen.add(jid);
            const key = `${normJid(acc)}\n${jid}`;
            const asked = this.wanted(row, acc);
            const want = asked === 'all' ? undefined : asked;
            const mine = had[jid];
            if (back.has(jid)) {
                if (mine) out[jid] = mine;
                continue;
            }
            const ours = mine === 'none' || mine === 'mentions' ? asImposed(row, mine) : 'no';
            if (!want) {
                // Let go: ours lifted, once a session (kept as ours when put back), the user's own left as it is.
                if (ours === 'yes' && this.#lifted.has(key)) out[jid] = mine!;
                else if (ours === 'yes') {
                    this.#lifted.add(key);
                    api.chatUnmute(acc, jid);
                }
                this.#confirmed.delete(key);
                continue;
            }
            if (mine === 'user') {
                out[jid] = 'user';
                continue;
            }
            if (mine === 'none' || mine === 'mentions') {
                if (ours === 'yes') {
                    this.#lifted.delete(key);
                    this.#confirmed.add(key);
                    const barred = mine !== want && this.#barred(acc, WSMUTE_PREFIX + jid);
                    if (mine !== want && !barred) this.#mute(acc, row, want, key, true, acts);
                    out[jid] = barred ? mine : want;
                } else if (ours === 'louder') {
                    if (this.#confirmed.has(key)) {
                        // Seen in place and lifted since: the user's choice.
                        this.#confirmed.delete(key);
                        out[jid] = 'user';
                    } else if (!this.#sent.has(key)) {
                        // Not in place yet (a mute lost on the way, a row not told yet): asked once more.
                        this.#mute(acc, row, want, key, false, acts);
                        out[jid] = want;
                    } else {
                        out[jid] = mine;
                    }
                }
                // Muted otherwise (for a time, the other mode): the user's now, not ours.
                continue;
            }
            // Not one of ours: muted already as much as asked (by the user, or a room's default) stays untouched.
            if (quietEnough(row, want) || this.#barred(acc, WSMUTE_PREFIX + jid)) continue;
            this.#mute(acc, row, want, key, true, acts);
            out[jid] = want;
        }
        return out;
    }

    #mute(acc: string, row: ChatEntry, want: 'none' | 'mentions', key: string, fresh: boolean, acts: Acts): void {
        if (fresh) this.#confirmed.delete(key);
        this.#sent.add(key);
        this.#lifted.delete(key);
        acts.set(row.jid, () => {
            if (want === 'mentions') this.#store.api.chatMute(acc, row.jid, 'never', true);
            else this.#store.api.chatMute(acc, row.jid, 'never');
        });
    }
}

/** Whether `row` is as a mute of `mode` made here leaves it: yes, louder (lifted), or otherwise muted (the user's). */
function asImposed(row: ChatEntry, mode: 'none' | 'mentions'): 'yes' | 'louder' | 'other' {
    const level = chatLevel(row);
    const timed = muteEnd(row) !== null;
    if (mode === 'mentions' && row.groupchat) {
        if (level === 'mentions') return timed ? 'other' : 'yes';
        return level === 'off' ? 'other' : 'louder';
    }
    if (level === 'off') return timed ? 'other' : 'yes';
    // A room silenced here and back on mentions only is lifted (its default after an unmute).
    return 'louder';
}

/** Whether `row` already raises no more than `want` asks. */
function quietEnough(row: ChatEntry, want: 'none' | 'mentions'): boolean {
    const level = chatLevel(row);
    if (level === 'off') return true;
    return want === 'mentions' && !!row.groupchat && level === 'mentions';
}

/** A map as kept, chat to one of `words`, anything else left out. */
function readMap<T extends string>(v: unknown, words: readonly T[]): Record<string, T> {
    const out: Record<string, T> = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    for (const [jid, m] of Object.entries(v)) if (jid && words.includes(m as T)) out[jid] = m as T;
    return out;
}

function sameMap(a: Record<string, string>, b: Record<string, string>): boolean {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

onStoreOpen((store) => void workspaceMutes(store));

export function workspaceMutes(store: Store): WorkspaceMutes {
    return store.feature('workspace-mutes', (s) => new WorkspaceMutes(s));
}
