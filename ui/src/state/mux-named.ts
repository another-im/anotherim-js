import type { JsonValue } from '../protocol/frames.js';
import { chatAcc, isClosedChat, roomOf, type ChatEntry } from '../protocol/model.js';
import type { MuxJoined } from '../protocol/mux.js';
import { chatActions } from './chat-actions.js';
import { gatewayChats, gatewayOf } from './gateway-chat.js';
import { isGuestAccount } from './guest-link.js';
import { BackendError } from '../protocol/backend.js';
import { mux } from './mux.js';
import { throughGateway } from './through-gateway.js';
import { localJson, localSetJson } from './local.js';
import { AWAY_KEY } from './local-keys.js';
import { missingFeatures } from './requires.js';
import { roomFollow } from './room-follow.js';
import type { Store } from './store.js';

/** How many joins of one account are out at once, whatever its rooms, and the rest between two of one lane. */
const LANES = 3;
export const JOIN_GAP_MS = 100;
/** The pauses before a request refused with type `wait` goes again; any other refusal stands. */
export const WAIT_MS = [2_000, 6_000, 20_000];

const low = (jid: string) => roomOf(jid).toLowerCase();

/**
 * The channels a MUX room names in its `<joined/>` (mux-0 §8) joined by
 * themselves, so their messages come live and count: each time we get into
 * the room's lobby, which is a start, a new stream and a service that came
 * back alike (a resumed stream keeps its rooms and tells no join). Joined
 * for the connection alone (`muc join`, no history, no bookmark), as the
 * room names others the next time.
 *
 * Left to itself: a channel with a bookmark (libtacky joins it, or it was
 * left: `bookmarks leave` keeps the bookmark with autojoin off), one whose
 * chat was closed, one this build cannot use, a voice channel's chat, and
 * one at level `none`, but in a gateway's room, whose level is the whole
 * room's mute. A refused one is not asked again before the next time, but
 * for a service that says to wait.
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
    /** Account -> its joins to come, and how many of its lanes are at work. */
    const lines = new Map<string, { queue: Array<() => Promise<void>>; busy: number }>();
    /** `acc room` -> the run under way; one begun later ends it. */
    const runs = new Map<string, object>();
    /** `acc channel` -> joined since we last got into its lobby. */
    const within = new Map<string, string>();
    /** Rooms of several channels whose answer named none: their service may not have known them yet. */
    const bare = new Set<string>();
    const key = (acc: string, jid: string) => `${acc} ${low(jid)}`;

    const rowOf = (acc: string, ch: string): ChatEntry | undefined =>
        store.state.chats.find((c) => c.groupchat && !c.pm && low(c.jid) === ch && chatAcc(c, store.state.activeAccount) === acc);

    /** The room's lobby is gone, or the stream: what was joined under it is not known to stand. */
    const over = (acc: string, room = '') => {
        for (const [k, r] of [...within]) if (k.startsWith(`${acc} `) && (!room || r === room)) within.delete(k);
        for (const k of [...runs.keys()]) if (room ? k === key(acc, room) : k.startsWith(`${acc} `)) runs.delete(k);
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
    /** Joined again: the rows that went with the room are back. */
    const bringBack = (acc: string, room: string) => {
        const all = Object.entries(away());
        const mine = all.filter(([k, r]) => r === room && k.startsWith(`${acc.toLowerCase()} `)).map(([k]) => k);
        if (!mine.length) return;
        for (const c of store.state.chats)
            if (c.groupchat && chatAcc(c, store.state.activeAccount) === acc && mine.includes(awayKey(acc, c.jid))) {
                back.add(key(acc, c.jid));
                store.backend.notify('chatlist', 'reopen', { acc, jid: c.jid });
            }
        localSetJson(AWAY_KEY, Object.fromEntries(all.filter(([k]) => !mine.includes(k))));
    };
    /** Rows brought back, whose word of it may still be on its way. */
    const back = new Set<string>();
    /** `acc room` -> our nick there, as its last answer said. */
    const nicks = new Map<string, string>();

    const wanted = (acc: string, room: string, ch: string): boolean => {
        const row = rowOf(acc, ch);
        if (within.has(key(acc, ch)) || row?.source === 'bookmarks' || (row && isClosedChat(row) && !back.has(key(acc, ch)))) return false;
        const listed = m.channel(acc, room, ch);
        if ((row?.mux_kind ?? listed?.kind ?? 'text') !== 'text') return false;
        return !missingFeatures(store, acc, row ?? listed).length;
    };

    const lane = async (line: { queue: Array<() => Promise<void>>; busy: number }) => {
        line.busy++;
        for (let job = line.queue.shift(); job; job = line.queue.shift()) await job();
        line.busy--;
    };
    /** JOBS after those of the account that wait already; done when all of them are. */
    const inLine = (acc: string, jobs: Array<() => Promise<void>>): Promise<unknown> => {
        let line = lines.get(acc);
        if (!line) lines.set(acc, (line = { queue: [], busy: 0 }));
        const at = line;
        const all = jobs.map((job) => new Promise<void>((done) => at.queue.push(() => job().finally(done))));
        while (at.busy < Math.min(LANES, at.queue.length + at.busy)) void lane(at);
        return Promise.all(all);
    };
    /** ASK again after a pause while it is refused with type `wait` and STANDS, a few times. */
    const patiently = async <T>(ask: () => Promise<T>, stands: () => boolean): Promise<T> => {
        for (const pause of WAIT_MS) {
            try {
                return await ask();
            } catch (err) {
                if (!(err instanceof BackendError) || err.type !== 'wait') throw err;
            }
            await new Promise((done) => setTimeout(done, pause));
            if (!stands()) throw new Error('over');
        }
        return ask();
    };

    const join = async (acc: string, room: string) => {
        const k = key(acc, room);
        const run = {};
        const stands = () => runs.get(k) === run && store.state.connState[acc] === 'connected';
        runs.set(k, run);
        try {
            let joined: MuxJoined | undefined = m.takeAnswer(acc, room);
            if (!joined)
                await inLine(acc, [
                    async () => {
                        // A member's join alone: of anyone else it would make one.
                        const facts = stands() ? await m.refreshRoom(acc, room) : null;
                        // One of a single channel has none to name.
                        if (!stands() || !facts?.is_room || facts.member !== true || facts.channels === 1) return;
                        joined = await patiently(() => store.backend.request<MuxJoined>('mux', 'join', { acc, room }), stands).catch(() => undefined);
                    },
                ]);
            const named = (joined?.subscriptions ?? []).map((s) => ({ ch: low(s.channel), level: s.level })).filter((s) => s.ch !== room);
            if (!stands()) return;
            if (joined?.nick) nicks.set(k, joined.nick);
            if (!named.length) {
                bare.add(k);
                return;
            }
            bare.delete(k);
            const hosted = !!(await gatewayOf(store, acc, room));
            if (!m.order(acc, room)) await m.refreshChannels(acc, room);
            const queue = named.filter((s) => hosted || s.level !== 'none').map((s) => s.ch);
            const nick = joined?.nick || acc.split('@')[0]!;
            if (hosted) roomFollow(store).recheck(acc, room);
            await inLine(
                acc,
                queue.map((ch) => async () => {
                    if (!stands() || !wanted(acc, room, ch)) return;
                    within.set(key(acc, ch), room);
                    // Refused: left alone, with no word of it.
                    await patiently(() => store.backend.request('muc', 'join', { acc, jid: ch, nick, history: { maxstanzas: 0 } }), stands).catch(() => undefined);
                    await new Promise((done) => setTimeout(done, JOIN_GAP_MS));
                }),
            );
        } catch {
            // The room refused, or the stream went: the next time in its lobby asks again.
        } finally {
            if (runs.get(k) === run) runs.delete(k);
        }
    };

    m.onOpened((acc, room) => {
        const k = key(acc, room);
        if (bare.delete(k) && !runs.has(k) && within.get(k) === room) void join(acc, room);
    });
    // A channel opened that we are not in, as one with a mention's copy alone: joined the same way.
    let open = '';
    store.subscribe((st) => {
        const now = `${st.activeAccount} ${st.openChat}`;
        if (now === open) return;
        open = now;
        const acc = st.activeAccount;
        const ch = low(st.openChat);
        const row = st.openChat.endsWith('?join') ? rowOf(acc, ch) : undefined;
        const room = row?.mux_room ? low(row.mux_room) : '';
        if (!row || !room || room === ch || row.room_state === 'joined' || within.get(key(acc, room)) !== room) return;
        back.add(key(acc, ch));
        if (!throughGateway(store, acc, room) || !wanted(acc, room, ch)) return;
        within.set(key(acc, ch), room);
        const nick = nicks.get(key(acc, room)) || acc.split('@')[0]!;
        store.backend.request('muc', 'join', { acc, jid: ch, nick, history: { maxstanzas: 0 } }).catch(() => within.delete(key(acc, ch)));
    });
    store.backend.on('muc', 'Joined', (a: Record<string, JsonValue>) => {
        const acc = String(a.acc ?? '');
        const room = low(String(a.jid ?? ''));
        if (!acc || !room || isGuestAccount(acc) || (within.get(key(acc, room)) ?? room) !== room || runs.has(key(acc, room))) return;
        const of = rowOf(acc, room)?.mux_room;
        if (of && low(of) !== room) return;
        void (async () => {
            if (!of && !(await m.knownRoom(acc, room))) return;
            within.set(key(acc, room), room);
            bringBack(acc, room);
            await join(acc, room);
            back.clear();
        })();
    });
    store.backend.on('muc', 'Left', (a: Record<string, JsonValue>) => {
        const acc = String(a.acc ?? '');
        const room = low(String(a.jid ?? ''));
        within.delete(key(acc, room));
        over(acc, room);
    });
    store.backend.on('mux', 'Left', (a: Record<string, JsonValue>) => {
        over(String(a.acc ?? ''), low(String(a.room ?? '')));
        putAway(String(a.acc ?? ''), low(String(a.room ?? '')));
    });
    store.backend.on('mux', 'ChannelsChanged', (a: Record<string, JsonValue>) => {
        if (Array.isArray(a.removed) && a.removed.length) putAway(String(a.acc ?? ''), low(String(a.room ?? '')), a.removed.map((j) => low(String(j))));
    });
    store.backend.on('conn', 'State', (a: Record<string, JsonValue>) => {
        if (a.state !== 'connected') over(String(a.acc ?? ''));
    });
}
