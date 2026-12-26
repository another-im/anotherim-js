import { BackendError } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { keyArgs, keyOf } from '../protocol/message-key.js';
import { chatAcc, isClosedChat, roomOf, type ChatEntry, type Message } from '../protocol/model.js';
import type { MuxJoined } from '../protocol/mux.js';
import { t } from '../i18n/index.js';
import { chatActions } from './chat-actions.js';
import { gatewayChats, gatewayOf } from './gateway-chat.js';
import { gateways } from './gateways.js';
import { isGuestAccount } from './guest-link.js';
import { localJson, localSetJson } from './local.js';
import { AWAY_KEY } from './local-keys.js';
import { mux } from './mux.js';
import { missingFeatures } from './requires.js';
import { roomFollow } from './room-follow.js';
import type { Store } from './store.js';
import { throughGateway } from './through-gateway.js';

/** How many joins of one account are out at once, whatever its rooms, and the rest between two of one lane. */
const LANES = 3;
export const JOIN_GAP_MS = 100;
/** The pauses before a request refused with type `wait` goes again; any other refusal stands. */
export const WAIT_MS = [2_000, 6_000, 20_000];
/** How many channels of one room are joined by themselves, and of all the account's rooms in one stream: more are joined as they are opened. */
export const ROOM_MAX = 30;
export const STREAM_MAX = 100;
/** How long a first join waits for the account's archive to be read at most, and from when a stream that began no reading of it does none. */
export const CATCHUP_MAX_MS = 120_000;
export const NO_CATCHUP_MS = 15_000;
const BEAT_MS = 5_000;
/** How long after the link is back a room that still stands is taken for one of a resumed stream. */
export const RESUMED_MS = 1_000;
/** The page a channel starts with: what its archive holds before we came, read. */
const FIRST_PAGE = 50;

const low = (jid: string) => roomOf(jid).toLowerCase();
const domainOf = (jid: string) => jid.slice(jid.indexOf('@') + 1);
const nap = (ms: number) => new Promise((done) => setTimeout(done, ms));
const isWait = (err: unknown) => err instanceof BackendError && err.type === 'wait';

/** A job in an account's line: the lowest `rank` first, then the room heard of last. */
interface Job {
    rank: number;
    at: number;
    go: () => Promise<void>;
}

/**
 * The channels a MUX room names in its `<joined/>` (mux-0 §8) joined by
 * themselves, so their messages come live and count: each time we get into
 * the room's lobby, which is a start, a new stream and a service that came
 * back alike (a resumed stream keeps its rooms and tells no join). Joined
 * for the connection alone (`muc join`, no history, no bookmark), as the
 * room names others the next time. Only channels the room lists, on its own
 * domain, `ROOM_MAX` a room and `STREAM_MAX` in all, those named first (a
 * gateway's liveliest) of every room before the rest; and whatever was
 * opened here without a bookmark, named or not.
 *
 * One that has nothing on this device starts read (`startRead`): the
 * number it shows is the room's (`mux.ts` `begin`), and nothing written
 * before the join alerts. So does the lobby of a gateway's room, which
 * libtacky joins, once its first page is filed (`lobbyRead`).
 *
 * Left to itself: a channel with a bookmark (libtacky joins it, or it was
 * left: `bookmarks leave` keeps the bookmark with autojoin off), one whose
 * chat was closed, one this build cannot use, a voice channel's chat, and
 * one at level `none`, but in a gateway's room, whose level is the whole
 * room's mute. A refused one is not asked again before the next time or
 * its opening, but for a service that says to wait.
 *
 * A gateway's room that was left, here or on its own side, goes from the
 * list with its channels, and so does a channel deleted there; what was
 * written is kept, and a room joined again brings its channels back.
 *
 * The main window's (boot.ts).
 */
export function watchNamedChannels(store: Store): void {
    gatewayChats(store);
    const m = mux(store);
    /** Account -> its jobs to come, and how many of its lanes are at work. */
    const lines = new Map<string, { queue: Job[]; busy: number }>();
    /** `acc room` -> the run under way; one begun later ends it. */
    const runs = new Map<string, object>();
    /** `acc channel` -> its room, joined (or being joined) since we last got into its lobby; the lobby itself too. */
    const within = new Map<string, string>();
    /** `acc channel` -> its room: opened here with no bookmark, joined again with the lobby whatever the room names. */
    const opened = new Map<string, string>();
    /** `acc channel` of those a room named, so opening one that was refused tries again. */
    const named = new Set<string>();
    /** Rooms of several channels whose answer named none: their service may not have known them yet. */
    const bare = new Set<string>();
    /** `acc room` -> our nick there, as its last answer said. */
    const nicks = new Map<string, string>();
    const key = (acc: string, jid: string) => `${acc} ${low(jid)}`;

    const rowOf = (acc: string, ch: string): ChatEntry | undefined =>
        store.state.chats.find((c) => c.groupchat && !c.pm && low(c.jid) === ch && chatAcc(c, store.state.activeAccount) === acc);

    /** `acc channel` whose first page is out: it is not being joined yet. */
    const paging = new Set<string>();
    /** `acc room` whose run a drop of the link cut off -> the room. */
    const cut = new Map<string, string>();

    /** The room's lobby is gone: what was joined under it is not known to stand. */
    const over = (acc: string, room: string) => {
        for (const [k, r] of [...within]) if (k.startsWith(`${acc} `) && r === room) within.delete(k);
        runs.delete(key(acc, room));
        cut.delete(key(acc, room));
    };
    /**
     * The link dropped: the runs end, the rooms stand. A stream that is
     * resumed keeps them and tells no join; as a new one starts libtacky
     * tells each room it was in as left (`muc <Left>`).
     */
    const dropped = (acc: string) => {
        for (const k of [...runs.keys()]) {
            if (!k.startsWith(`${acc} `)) continue;
            runs.delete(k);
            cut.set(k, k.slice(acc.length + 1));
        }
        for (const x of [...paging]) {
            if (!x.startsWith(`${acc} `)) continue;
            paging.delete(x);
            within.delete(x);
        }
        lines.delete(acc);
    };

    /** How many channels stand joined (or being joined) by themselves: of the account, or of one room of it. */
    const standing = (acc: string, room = ''): number => {
        let n = 0;
        for (const [k, r] of within) if (k.startsWith(`${acc} `) && k !== key(acc, r) && (!room || r === room)) n++;
        return n;
    };

    /** Whom something told below may let go on. */
    const waiting = new Set<() => void>();
    const poke = () => {
        for (const w of [...waiting]) w();
    };
    /** HOLDS come true, or MS gone where there is a limit. */
    const until = (holds: () => boolean, ms = 0) =>
        new Promise<void>((done) => {
            if (holds()) return done();
            const end = () => {
                clearTimeout(timer);
                clearInterval(beat);
                waiting.delete(again);
                done();
            };
            const again = () => void (holds() && end());
            const timer = ms ? setTimeout(end, ms) : undefined;
            // What nothing tells of (a list with no gateway in it, a run that was ended) is looked at now and then.
            const beat = setInterval(again, BEAT_MS);
            waiting.add(again);
        });
    /** Account -> when its stream came up; the accounts whose archive is being read, and was read, in this stream. */
    const since = new Map<string, number>();
    const reading = new Set<string>();
    const caught = new Set<string>();
    /** Whether it is known if the room is a gateway's, by our server's list, or by its service's own word that it is none: a room's number is asked of a gateway alone. */
    const listed = (acc: string, room: string): boolean => !gatewayChats(store).pending(acc, room);
    /**
     * Whether the account's archive has been read in this stream, so that a
     * mention's copy in it is here before the channel's page and alerts as
     * itself. A stream that was resumed reads none: none begun in a while
     * is none to come.
     */
    const archived = (acc: string): boolean => caught.has(acc) || (!reading.has(acc) && Date.now() - (since.get(acc) ?? 0) >= NO_CATCHUP_MS);

    const line = (acc: string) => {
        let l = lines.get(acc);
        if (!l) lines.set(acc, (l = { queue: [], busy: 0 }));
        return l;
    };
    const lane = async (l: { queue: Job[]; busy: number }) => {
        l.busy++;
        for (let job = l.queue.shift(); job; job = l.queue.shift()) await job.go();
        l.busy--;
    };
    /** GO in its turn in the account's line. */
    const inLine = <T>(acc: string, rank: number, at: number, go: () => Promise<T>): Promise<T> => {
        const l = line(acc);
        const done = new Promise<T>((ok, fail) => l.queue.push({ rank, at, go: () => go().then(ok, fail) }));
        l.queue.sort((a, b) => a.rank - b.rank || b.at - a.at);
        while (l.queue.length && l.busy < LANES) void lane(l);
        return done;
    };
    /** GO in line, and again after a pause outside it while it is refused with type `wait` and STANDS, a few times. */
    const patiently = async <T>(acc: string, rank: number, at: number, go: () => Promise<T>, stands: () => boolean): Promise<T> => {
        for (const pause of WAIT_MS) {
            try {
                return await inLine(acc, rank, at, go);
            } catch (err) {
                if (!isWait(err)) throw err;
            }
            await nap(pause);
            if (!stands()) throw new Error('over');
        }
        return inLine(acc, rank, at, go);
    };

    const away = (): Record<string, string> => (localJson(AWAY_KEY) as Record<string, string> | null) ?? {};
    const awayKey = (acc: string, jid: string) => `${acc.toLowerCase()} ${low(jid)}`;
    /** The rows of a gateway's room out of the list: all of them with the room, or the CHANNELS deleted. */
    const putAway = (acc: string, room: string, channels?: readonly string[]) => {
        if (!throughGateway(store, acc, room)) return;
        const gone = m.rowsOf(acc, room).filter((c) => !channels || channels.includes(low(c.jid)));
        for (const c of gone) chatActions(store).close(acc, c.jid, false);
        roomFollow(store).ended(acc, gone.map((c) => c.jid));
        if (channels || !gone.length) return;
        localSetJson(AWAY_KEY, { ...away(), ...Object.fromEntries(gone.filter((c) => !isClosedChat(c)).map((c) => [awayKey(acc, c.jid), room])) });
    };
    /** Rows brought back, whose word of it may still be on its way. */
    const back = new Set<string>();
    /** Joined again: the rows that went with the room are back. */
    const bringBack = (acc: string, room: string): string[] => {
        const all = Object.entries(away());
        const mine = all.filter(([k, r]) => r === room && k.startsWith(`${acc.toLowerCase()} `)).map(([k]) => k);
        if (!mine.length) return [];
        const rows = store.state.chats.filter((c) => c.groupchat && chatAcc(c, store.state.activeAccount) === acc && mine.includes(awayKey(acc, c.jid)));
        for (const c of rows) {
            back.add(key(acc, c.jid));
            store.backend.notify('chatlist', 'reopen', { acc, jid: c.jid });
        }
        localSetJson(AWAY_KEY, Object.fromEntries(all.filter(([k]) => !mine.includes(k))));
        return rows.map((c) => key(acc, c.jid));
    };

    /** Whether a channel is ours to join: one the room lists on its own domain, that nothing here decides otherwise. */
    const wanted = (acc: string, room: string, ch: string): boolean => {
        const row = rowOf(acc, ch);
        if (within.has(key(acc, ch)) || row?.source === 'bookmarks' || (row && isClosedChat(row) && !back.has(key(acc, ch)))) return false;
        const listed = m.channel(acc, room, ch);
        if (!listed || domainOf(ch) !== domainOf(room) || (row?.mux_kind ?? listed.kind ?? 'text') !== 'text') return false;
        return !missingFeatures(store, acc, row ?? listed).length;
    };

    /** Whether this device has something of a channel: messages, or a read point. */
    const knownHere = async (acc: string, ch: string): Promise<boolean> => {
        if (rowOf(acc, ch)?.last_message) return true;
        const read = await store.backend.request<{ timestamp?: number; unread?: number }>('message', 'own_read', { acc, chat: `${ch}?join` });
        return Number(read?.timestamp) > 0 || Number(read?.unread) > 0;
    };

    /** `acc channel` whose first page is out -> the oldest line that came by itself meanwhile. */
    const came = new Map<string, { at: number }>();

    /**
     * What was written before we came is read: the newest page of a channel
     * with nothing on this device is fetched and passed by our read point
     * before the join, whose catch-up then has only what follows. The read
     * point moves here alone (`mark_own_read`: no marker, nothing to our
     * other devices). False when the page did not come: no join, or its
     * messages would all count as new.
     */
    const startRead = async (acc: string, ch: string, meanwhile: { at: number }, stands: () => boolean): Promise<boolean> => {
        const chat = `${ch}?join`;
        if (await knownHere(acc, ch)) return true;
        let page: Message[];
        m.starting(acc, ch, true);
        try {
            page = await store.backend.request<Message[]>('message', 'history', { acc, chat, limit: FIRST_PAGE });
        } catch (err) {
            if (isWait(err)) throw err;
            // Refused by the room, which keeps no archive for us then: nothing of it comes at the join either.
            return err instanceof BackendError && !!err.condition;
        }
        return passed(acc, ch, page, meanwhile, stands);
    };
    /** PAGE of a channel passed by our read point; false when the stream it came in is gone. */
    const passed = async (acc: string, ch: string, page: Message[], meanwhile: { at: number }, stands: () => boolean, lobby = false): Promise<boolean> => {
        const chat = `${ch}?join`;
        // Not past a line that came meanwhile, which is new, nor behind a read point that came (another device's).
        const read = await store.backend.request<{ timestamp?: number }>('message', 'own_read', { acc, chat });
        // The stream it was fetched in is gone: what follows is the next run's, if there is one.
        if (!stands()) return false;
        const old = (Array.isArray(page) ? page : []).filter((p) => p.timestamp < meanwhile.at && p.timestamp > (Number(read?.timestamp) || 0));
        const newest = old.reduce<Message | null>((a, p) => (!a || p.timestamp > a.timestamp ? p : a), null);
        if (newest || !lobby) m.begin(acc, ch, newest?.timestamp ?? (Number(read?.timestamp) || 0));
        if (newest) await store.backend.request('message', 'mark_own_read', { acc, chat, ...keyArgs(keyOf(newest)) });
        return true;
    };
    const readFrom = (acc: string, ch: string, stands: () => boolean): Promise<boolean> => {
        const x = key(acc, ch);
        const meanwhile = { at: Infinity };
        came.set(x, meanwhile);
        return startRead(acc, ch, meanwhile, stands).finally(() => {
            // Another run may have begun on it.
            if (came.get(x) !== meanwhile) return;
            came.delete(x);
            m.starting(acc, ch, false);
        });
    };

    /** `acc room` -> a room got into with no message of it on this device: whether its first page is filed, and the oldest line that came by itself. */
    const fresh = new Map<string, { known: Promise<boolean>; filed: boolean; busy: boolean; at: number }>();

    /**
     * A gateway's forum has its lobby (General) joined by libtacky, and the
     * whole first page would count as new: it starts read as the others
     * do, its number the room's.
     */
    const lobbyRead = async (acc: string, room: string): Promise<void> => {
        const k = key(acc, room);
        const f = fresh.get(k);
        if (!f || f.busy) return;
        const stands = () => fresh.get(k) === f && within.get(k) === room && store.state.connState[acc] === 'connected';
        f.busy = true;
        try {
            if (await f.known) return void fresh.delete(k);
            m.starting(acc, room, true);
            await until(() => !stands() || f.filed, CATCHUP_MAX_MS);
            if (!stands() || !f.filed) return;
            const page = await store.backend.request<Message[]>('message', 'history', { acc, chat: `${room}?join`, limit: FIRST_PAGE });
            if (!(await passed(acc, room, page, f, stands, true))) return;
            fresh.delete(k);
            await m.refreshUnread(acc, room);
        } catch {
            // Not read: the row's own count stands.
        } finally {
            f.busy = false;
            m.starting(acc, room, false);
        }
    };

    const enter = (acc: string, room: string, ch: string) =>
        store.backend.request('muc', 'join', { acc, jid: ch, nick: nicks.get(key(acc, room)) || acc.split('@')[0]!, history: { maxstanzas: 0 } });

    /** The channels JOINED names joined: those known on this device, or (FIRST) the others too, which start read. */
    const enterAll = async (acc: string, room: string, joined: MuxJoined, hosted: boolean, at: number, stands: () => boolean, first: boolean) => {
        const k = key(acc, room);
        const said = (joined.subscriptions ?? []).filter((s) => hosted || s.level !== 'none').map((s) => low(s.channel));
        const mine = [...opened].filter(([x, r]) => r === room && x.startsWith(`${acc} `)).map(([x]) => x.slice(acc.length + 1));
        const all = [...new Set([...mine, ...said])].filter((ch) => ch !== room && domainOf(ch) === domainOf(room));
        if (said.some((ch) => ch !== room)) bare.delete(k);
        else bare.add(k);
        if (!all.length) return;
        const order = m.order(acc, room);
        if (!order || all.some((ch) => !order.includes(ch))) await m.refreshChannels(acc, room);
        // The room's numbers first: they are for what the first page brings too.
        await m.unreadSettled(acc, room);
        if (!stands()) return;
        const queue = all.filter((ch) => wanted(acc, room, ch)).slice(0, Math.max(0, ROOM_MAX - standing(acc, room)));
        for (const ch of queue) named.add(key(acc, ch));
        let began = false;
        await Promise.all(
            queue.map(async (ch, rank) => {
                const x = key(acc, ch);
                if (!first && !(await knownHere(acc, ch))) return;
                await patiently(
                    acc,
                    rank,
                    at,
                    async () => {
                        if (!stands() || within.has(x) || !wanted(acc, room, ch) || (standing(acc) >= STREAM_MAX && !opened.has(x))) return;
                        within.set(x, room);
                        paging.add(x);
                        let entering = false;
                        try {
                            const was = m.begun(acc, ch);
                            const read = await readFrom(acc, ch, stands);
                            // Cut off meanwhile: no longer this run's.
                            if (!stands()) return;
                            paging.delete(x);
                            entering = true;
                            if (read) await enter(acc, room, ch);
                            else within.delete(x);
                            if (!was && m.begun(acc, ch)) began = true;
                        } catch (err) {
                            // A page that failed with the link was given up as it dropped; a join that did is not in.
                            if (entering || stands()) {
                                paging.delete(x);
                                within.delete(x);
                            }
                            throw err;
                        }
                        await nap(JOIN_GAP_MS);
                    },
                    stands,
                    // Refused: left alone, with no word of it, until it is opened.
                ).catch(() => undefined);
            }),
        );
        // A line that came between the room's count and a first join is read with the rest: counted by asking once more.
        if (began && hosted && stands()) await m.refreshUnread(acc, room);
    };

    const join = async (acc: string, room: string) => {
        const k = key(acc, room);
        const run = {};
        const stands = () => runs.get(k) === run && store.state.connState[acc] === 'connected';
        const at = Math.max(0, ...m.rowsOf(acc, room).map((c) => c.last_activity ?? 0));
        runs.set(k, run);
        try {
            let joined: MuxJoined | undefined = m.takeAnswer(acc, room);
            if (!joined)
                joined = await patiently(
                    acc,
                    -1,
                    at,
                    async () => {
                        // A member's join alone: of anyone else it would make one. One of a single channel has none to name.
                        const facts = stands() ? await m.refreshRoom(acc, room) : null;
                        if (!stands() || !facts?.is_room || facts.member !== true || facts.channels === 1) return undefined;
                        return store.backend.request<MuxJoined>('mux', 'join', { acc, room });
                    },
                    stands,
                );
            if (!stands() || !joined) return;
            if (joined.nick) nicks.set(k, joined.nick);
            // What is on this device already goes in at once; the rest starts read, which waits for two things.
            const sure = !!(await gatewayOf(store, acc, room));
            if (sure) {
                roomFollow(store).recheck(acc, room);
                void lobbyRead(acc, room);
            }
            await enterAll(acc, room, joined, sure, at, stands, false);
            // The lobby alone was named, and nothing else was opened: nothing to wait for.
            const others = (joined.subscriptions ?? []).some((s) => low(s.channel) !== room) || [...opened].some(([x, r]) => r === room && x.startsWith(`${acc} `));
            if (!others) return;
            await until(() => !stands() || listed(acc, room));
            await until(() => !stands() || archived(acc), CATCHUP_MAX_MS);
            if (!stands()) return;
            const hosted = sure || !!(await gatewayOf(store, acc, room));
            if (hosted && !sure) {
                roomFollow(store).recheck(acc, room);
                void lobbyRead(acc, room);
                void m.refreshUnread(acc, room);
            }
            await enterAll(acc, room, joined, hosted, at, stands, true);
        } catch {
            // The room refused, or the stream went: the next time in its lobby asks again.
        } finally {
            if (runs.get(k) === run) {
                runs.delete(k);
                // Of one channel, or no gateway's: the row's own count stands.
                if (!fresh.get(k)?.busy) fresh.delete(k);
            }
            look();
        }
    };

    /**
     * The chat on the screen: a channel with no bookmark that we are not in
     * is joined, one with a mention's copy alone, one past the bounds or one
     * that refused us; and it is joined again with every new stream.
     */
    const look = () => {
        const { activeAccount: acc, openChat } = store.state;
        const ch = low(openChat);
        const row = openChat.endsWith('?join') ? rowOf(acc, ch) : undefined;
        const room = row?.mux_room ? low(row.mux_room) : '';
        if (!row || !room || room === ch || row.source === 'bookmarks') return;
        const x = key(acc, ch);
        if (!throughGateway(store, acc, room) && !named.has(x)) return;
        opened.set(x, room);
        if (row.room_state === 'joined' || within.get(key(acc, room)) !== room || store.state.connState[acc] !== 'connected') return;
        // Opened: closed no more, whether the row says so yet or not.
        back.add(x);
        const ours = wanted(acc, room, ch);
        back.delete(x);
        if (!ours) return;
        within.set(x, room);
        enter(acc, room, ch).catch(() => within.delete(x));
    };

    m.onOpened((acc, room) => {
        const k = key(acc, room);
        if (!runs.has(k) && within.get(k) === room && bare.delete(k)) void join(acc, room);
    });
    let open = '';
    store.subscribe((st) => {
        const now = `${st.activeAccount} ${st.openChat}`;
        if (now === open) return;
        open = now;
        look();
    });
    store.backend.on('muc', 'Joined', (a: Record<string, JsonValue>) => {
        const acc = String(a.acc ?? '');
        const room = low(String(a.jid ?? ''));
        if (!acc || !room || isGuestAccount(acc) || (within.get(key(acc, room)) ?? room) !== room || runs.has(key(acc, room))) return;
        const row = rowOf(acc, room);
        const of = row?.mux_room;
        if (of && low(of) !== room) return;
        const k = key(acc, room);
        if (!row?.last_message && !fresh.has(k)) fresh.set(k, { known: knownHere(acc, room).catch(() => true), filed: false, busy: false, at: Infinity });
        void (async () => {
            if (!of && !(await m.knownRoom(acc, room))) return void fresh.delete(k);
            within.set(k, room);
            // In the lobby anew without a word of its end: what the list says we are out of does not stand.
            for (const [x, r] of [...within]) {
                const ch = x.slice(acc.length + 1);
                if (r !== room || ch === room || !x.startsWith(`${acc} `)) continue;
                const state = rowOf(acc, ch)?.room_state;
                if (state && state !== 'joined' && state !== 'joining') within.delete(x);
            }
            const rows = bringBack(acc, room);
            await join(acc, room);
            for (const x of rows) back.delete(x);
        })();
    });
    store.backend.on('muc', 'Left', (a: Record<string, JsonValue>) => {
        const acc = String(a.acc ?? '');
        const room = low(String(a.jid ?? ''));
        within.delete(key(acc, room));
        over(acc, room);
    });
    store.backend.on('mux', 'Left', (a: Record<string, JsonValue>) => {
        const acc = String(a.acc ?? '');
        const room = low(String(a.room ?? ''));
        over(acc, room);
        fresh.delete(key(acc, room));
        for (const [x, r] of [...opened]) if (r === room && x.startsWith(`${acc} `)) opened.delete(x);
        if (a.reason === 'left') return putAway(acc, room);
        // Not our leave as far as is known here. A service that had no such room once has its bookmark kept, and the row says
        // so; the rows' own word of it is read a moment later.
        setTimeout(() => {
            if (rowOf(acc, room)?.source === 'bookmarks' || !throughGateway(store, acc, room)) return;
            store.ui.toast(`${m.roomName(acc, room)}: ${t('You are no longer a member of this room.')}`, 8000);
            putAway(acc, room);
        }, 300);
    });
    store.backend.on('mux', 'ChannelsChanged', (a: Record<string, JsonValue>) => {
        if (Array.isArray(a.removed) && a.removed.length) putAway(String(a.acc ?? ''), low(String(a.room ?? '')), a.removed.map((j) => low(String(j))));
    });
    store.backend.on('message', 'New', (a: Record<string, JsonValue>) => {
        const x = key(String(a.acc ?? ''), String(a.jid ?? ''));
        const at = Number((a.message as { timestamp?: number } | undefined)?.timestamp) || 0;
        for (const c of [came.get(x), fresh.get(x)]) if (c) c.at = Math.min(c.at, at);
    });
    store.backend.on('message', 'CatchupStarted', (a: Record<string, JsonValue>) => {
        if (a.jid) return;
        reading.add(String(a.acc ?? ''));
        caught.delete(String(a.acc ?? ''));
    });
    // However it ended: what it did not bring now does not come in this stream.
    store.backend.on('message', 'CatchupDone', (a: Record<string, JsonValue>) => {
        const f = fresh.get(key(String(a.acc ?? ''), String(a.jid ?? '')));
        if (f) {
            f.filed = true;
            poke();
        }
        if (a.jid) return;
        reading.delete(String(a.acc ?? ''));
        caught.add(String(a.acc ?? ''));
        poke();
    });
    gateways(store).subscribe(poke);
    store.backend.on('conn', 'State', (a: Record<string, JsonValue>) => {
        const acc = String(a.acc ?? '');
        if (a.state === 'connected') {
            since.set(acc, Date.now());
            for (const x of [reading, caught]) x.delete(acc);
            setTimeout(poke, NO_CATCHUP_MS);
            // By then a new stream has told its rooms as left: a lobby that stands is a resumed one's.
            setTimeout(() => {
                if (store.state.connState[acc] !== 'connected') return;
                for (const [k, room] of [...cut]) {
                    if (!k.startsWith(`${acc} `)) continue;
                    cut.delete(k);
                    if (within.get(k) === room && !runs.has(k)) void join(acc, room);
                }
                look();
            }, RESUMED_MS);
            return;
        }
        dropped(acc);
        poke();
    });
}
