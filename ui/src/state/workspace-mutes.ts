import { chatAcc, type ChatEntry } from '../protocol/model.js';
import { chatLevel, muteEnd } from './mute.js';
import { onStoreOpen, type Store } from './store.js';
import { syncStore } from './sync.js';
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
 * A chat the user muted themselves is never touched: the mutes made here are
 * kept per account in the sync store (`shared`/`workspace-mutes`,
 * {"<chat jid>": "none"|"mentions"}), and only those are lifted when the
 * chat is no longer silenced. One the user changed meanwhile (unmuted,
 * muted for a time, set otherwise) is theirs from then on: an unmute made
 * while it is still silenced is remembered as "user", so it is not muted
 * again until the workspace lets it go. The map is one entry per account
 * (the last writer's whole): nothing is muted or written for an account
 * before its store was read in step with the server this session
 * (SyncStore.synced), or a device starting from a stale copy would undo
 * another device's "user".
 *
 * All messages is a level too (issue #306): the window's rooms on mentions
 * only, a room's default, are put on every message, since libtacky tells of
 * nothing else there. Kept apart (`WORKSPACE_RAISED_KEY`: an older version
 * would drop what it does not know from the map above), "all" for a room
 * raised here, put back on mentions only when the window lets it go, "user"
 * for one the user set back meanwhile, left alone until then. A room off,
 * quiet or on mentions for a time is the user's own and not raised.
 */

/** The sync store key of the mutes the workspaces made, per account. */
export const WORKSPACE_MUTES_KEY = 'workspace-mutes';

/** The sync store key of the rooms the workspaces put on every message, per account. */
export const WORKSPACE_RAISED_KEY = 'workspace-raised';

/** What a workspace asks of a chat: silenced, or mentions only; "user" for one the user took back. */
export type ImposedMute = 'none' | 'mentions' | 'user';

const SETTLE_MS = 400;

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

    constructor(store: Store) {
        this.#store = store;
        workspaces(store).subscribe(() => this.#soon());
        store.subscribe((s) => {
            if (s.chats === this.#rows) return;
            this.#rows = s.chats;
            this.#soon();
        });
        const sync = syncStore(store);
        for (const mine of [WORKSPACE_MUTES_KEY, WORKSPACE_RAISED_KEY])
            sync.on(mine, (_acc, key) => {
                if (key === mine) this.#soon();
            });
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
            const had = readImposed(sync.json(acc, WORKSPACE_MUTES_KEY));
            const raised = readMap(sync.json(acc, WORKSPACE_RAISED_KEY), ['all', 'user'] as const);
            const up = this.#raise(acc, rows, raised, had);
            const next = this.#account(acc, rows, had, up.back);
            if (!sameMap(raised, up.map)) sync.put(acc, WORKSPACE_RAISED_KEY, Object.keys(up.map).length ? up.map : null);
            if (!sameMap(had, next)) sync.put(acc, WORKSPACE_MUTES_KEY, Object.keys(next).length ? next : null);
        }
    }

    /**
     * The rooms All messages puts on every message, and back. A room muted
     * by a window is let go first (`#account`) and raised once its row says
     * so; one put `back` here is muted, if a window asks, once its row does.
     */
    #raise(acc: string, rows: readonly ChatEntry[], had: Record<string, 'all' | 'user'>, muted: Record<string, ImposedMute>): { map: Record<string, 'all' | 'user'>; back: Set<string> } {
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
                    else if (!sent.has(key)) this.#all(acc, jid, key);
                }
            } else if (level === 'mentions' && !timed && !(muted[jid] === 'none' || muted[jid] === 'mentions')) {
                this.#all(acc, jid, key);
                map[jid] = 'all';
            }
        }
        return { map, back };
    }

    #all(acc: string, jid: string, key: string): void {
        this.#raised.sent.add(key);
        this.#raised.lifted.delete(key);
        this.#store.api.chatNotifyAll(acc, jid);
    }

    #account(acc: string, rows: readonly ChatEntry[], had: Record<string, ImposedMute>, back: ReadonlySet<string>): Record<string, ImposedMute> {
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
                    if (mine !== want) this.#mute(acc, row, want, key, true);
                    out[jid] = want;
                } else if (ours === 'louder') {
                    if (this.#confirmed.has(key)) {
                        // Seen in place and lifted since: the user's choice.
                        this.#confirmed.delete(key);
                        out[jid] = 'user';
                    } else if (!this.#sent.has(key)) {
                        // Not in place yet (a mute lost on the way, a row not told yet): asked once more.
                        this.#mute(acc, row, want, key, false);
                        out[jid] = want;
                    } else {
                        out[jid] = mine;
                    }
                }
                // Muted otherwise (for a time, the other mode): the user's now, not ours.
                continue;
            }
            // Not one of ours: muted already as much as asked (by the user, or a room's default) stays untouched.
            if (quietEnough(row, want)) continue;
            this.#mute(acc, row, want, key, true);
            out[jid] = want;
        }
        return out;
    }

    #mute(acc: string, row: ChatEntry, want: 'none' | 'mentions', key: string, fresh: boolean): void {
        if (fresh) this.#confirmed.delete(key);
        this.#sent.add(key);
        this.#lifted.delete(key);
        if (want === 'mentions') this.#store.api.chatMute(acc, row.jid, 'never', true);
        else this.#store.api.chatMute(acc, row.jid, 'never');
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

/** The mutes' map as kept (`WORKSPACE_MUTES_KEY`), anything unknown left out. */
function readImposed(v: unknown): Record<string, ImposedMute> {
    return readMap(v, ['none', 'mentions', 'user'] as const);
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
