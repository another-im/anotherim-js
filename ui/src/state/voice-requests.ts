import type { JsonValue } from '../protocol/frames.js';
import { roomOf } from '../protocol/model.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * Voice in a moderated room (XEP-0045 §8.6), both ends of it.
 *
 * A visitor asks (`muc request_voice`): the room's composer gives way to
 * "You can't write here" and Ask to speak (views/voice-request.ts), and the
 * room details' You card has the same button. Once asked the button says
 * Asked for `ASK_HOLD_MS`, or until our role changes; when the room gives
 * us voice (our presence: role participant) the composer comes back.
 *
 * A moderator is handed the request (`muc <VoiceRequest>`, the room's form
 * with the requester's nick and, where the room shows it, their JID): a bar
 * in that room's chat says who asks, Allow or Deny answers it
 * (`muc answer_voice_request`). Several stack under the first; one goes
 * when it is answered, when its asker got voice some other way (their
 * presence shows participant or moderator), or when they left. No system
 * notice: the app tells of no other moderator business either.
 *
 * Our role and nick per room come from `muc my_role` / `my_nick`, read when
 * a view first asks about the room and again on the room's join, leave and
 * our own nick change, and on reconnect; between reads our own presence
 * (the nick we hold) carries the role.
 */

/** How long Ask to speak stays Asked, unless our role changes first. */
export const ASK_HOLD_MS = 5 * 60_000;

/** One request waiting for a moderator's answer. */
export interface VoiceAsk {
    /** The requester's nick in the room (what the answer names). */
    nick: string;
    /**
     * Their real JID as the room's form named it (`muc#jid`, a full JID with
     * the resource), '' where the room keeps it. It goes back unchanged: the
     * room finds the occupant by it (ejabberd drops a bare one unanswered).
     */
    jid: string;
    /** When it came, ms. */
    at: number;
}

interface RoomRec {
    /** Our role, '' until read (or out of the room). */
    role: string;
    /** Our nick, '' until read. */
    nick: string;
    /** Whether a read has answered. */
    known: boolean;
    /** When we last asked for voice, 0 for not. */
    asked: number;
    pending: VoiceAsk[];
}

const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');
const isTrue = (v: JsonValue | undefined) => v === true || v === 1 || v === '1';
/** Waiting requests kept per room; the oldest go first. */
const PENDING_MAX = 50;

export class VoiceRequests extends Observable {
    #store: Store;
    #rooms = new Map<string, RoomRec>();
    /** Read generation per room: an answer older than the newest read is dropped. */
    #gen = new Map<string, number>();
    #holds = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const on = (name: string, fn: (acc: string, room: string, a: Record<string, JsonValue>) => void) =>
            store.backend.on('muc', name, (a) => {
                const acc = str(a.acc);
                const room = roomOf(str(a.jid).split('/')[0]!);
                if (acc && room) fn(acc, room, a);
            });
        on('Presence', (acc, room, a) => this.#presence(acc, room, a));
        on('Unavailable', (acc, room, a) => this.#drop(acc, room, str(a.nick)));
        on('NickChanged', (acc, room, a) => {
            if (isTrue(a.self)) {
                const rec = this.#rooms.get(this.#key(acc, room));
                if (rec) rec.nick = str(a.newNick);
                return;
            }
            // The asker is under a new name now; the room asks again if they still want voice.
            this.#drop(acc, room, str(a.oldNick));
        });
        on('Joined', (acc, room) => this.#reread(acc, room));
        const out = (acc: string, room: string) => {
            const rec = this.#rooms.get(this.#key(acc, room));
            if (!rec) return;
            rec.role = '';
            rec.pending = [];
            this.#endHold(this.#key(acc, room), rec);
            this.changed();
        };
        on('Left', out);
        on('Destroyed', out);
        on('VoiceRequest', (acc, room, a) => this.#request(acc, room, a));
        store.onConnected((acc) => {
            for (const k of this.#rooms.keys()) {
                const [a, room] = k.split('\n') as [string, string];
                if (a === acc) this.#reread(a, room);
            }
        });
    }

    /** Our role in the room as last read, '' while not known; the first ask reads it. */
    role(acc: string, room: string): string {
        return this.#rec(acc, room)?.role ?? '';
    }

    /** Whether we are a visitor there (no voice). */
    isVisitor(acc: string, room: string): boolean {
        return this.role(acc, room) === 'visitor';
    }

    /** Whether we asked for voice there lately (Asked, not Ask to speak). */
    asked(acc: string, room: string): boolean {
        const rec = this.#rec(acc, room);
        return !!rec && rec.asked > 0 && Date.now() - rec.asked < ASK_HOLD_MS;
    }

    /** Ask the room's moderators for voice; Asked until our role changes or the hold is over. */
    ask(acc: string, room: string): void {
        const bare = roomOf(room);
        if (!acc || !bare) return;
        this.#store.backend.notify('muc', 'request_voice', { acc, jid: bare });
        const k = this.#key(acc, bare);
        // No read for it here: the view that offers the button has read the role.
        const rec = this.#rec(acc, bare, false)!;
        rec.asked = Date.now();
        clearTimeout(this.#holds.get(k));
        this.#holds.set(
            k,
            setTimeout(() => {
                this.#holds.delete(k);
                this.changed();
            }, ASK_HOLD_MS),
        );
        this.changed();
    }

    /** The requests waiting for our answer, oldest first: none unless we moderate the room. */
    pending(acc: string, room: string): readonly VoiceAsk[] {
        const rec = this.#rec(acc, room);
        return rec && rec.role === 'moderator' ? rec.pending : [];
    }

    /** Answer a request (`muc answer_voice_request`); it goes from the list either way. */
    answer(acc: string, room: string, nick: string, allow: boolean): void {
        const bare = roomOf(room);
        const rec = this.#rooms.get(this.#key(acc, bare));
        const ask = rec?.pending.find((p) => p.nick === nick);
        if (!rec || !ask) return;
        this.#store.backend.notify('muc', 'answer_voice_request', {
            acc,
            jid: bare,
            nick,
            allow,
            ...(ask.jid ? { requester: ask.jid } : {}),
        });
        this.#drop(acc, bare, nick);
    }

    #key(acc: string, room: string): string {
        return `${acc}\n${roomOf(room).toLowerCase()}`;
    }

    /** The room's record, made (and, with `read`, read) on first sight. */
    #rec(acc: string, room: string, read = true): RoomRec | undefined {
        if (!acc || !room) return undefined;
        const k = this.#key(acc, room);
        let rec = this.#rooms.get(k);
        if (!rec) {
            rec = { role: '', nick: '', known: false, asked: 0, pending: [] };
            this.#rooms.set(k, rec);
            if (read) this.#reread(acc, roomOf(room));
        }
        return rec;
    }

    #reread(acc: string, room: string): void {
        const k = this.#key(acc, room);
        if (!this.#rooms.has(k)) return;
        const gen = (this.#gen.get(k) ?? 0) + 1;
        this.#gen.set(k, gen);
        const args = { acc, jid: roomOf(room) };
        const b = this.#store.backend;
        Promise.all([b.request<string>('muc', 'my_role', args), b.request<string>('muc', 'my_nick', args)]).then(
            ([role, nick]) => {
                const rec = this.#rooms.get(k);
                if (!rec || this.#gen.get(k) !== gen) return;
                rec.known = true;
                rec.nick = String(nick ?? '');
                this.#setRole(k, rec, String(role ?? ''));
                this.changed();
            },
            () => undefined,
        );
    }

    #setRole(k: string, rec: RoomRec, role: string): void {
        if (rec.role !== role) this.#endHold(k, rec);
        rec.role = role;
    }

    #endHold(k: string, rec: RoomRec): void {
        rec.asked = 0;
        clearTimeout(this.#holds.get(k));
        this.#holds.delete(k);
    }

    #presence(acc: string, room: string, a: Record<string, JsonValue>): void {
        const k = this.#key(acc, room);
        const rec = this.#rooms.get(k);
        if (!rec) return;
        const occ = (a.occupant ?? {}) as Record<string, JsonValue>;
        const nick = str(occ.nick) || str(a.nick);
        const role = str(occ.role);
        let moved = false;
        if (nick && rec.nick && nick === rec.nick && role && role !== rec.role) {
            this.#setRole(k, rec, role);
            moved = true;
        }
        // Given voice some other way (or made a moderator): nothing left to answer.
        if (nick && (role === 'participant' || role === 'moderator') && rec.pending.some((p) => p.nick === nick)) {
            rec.pending = rec.pending.filter((p) => p.nick !== nick);
            moved = true;
        }
        if (moved) this.changed();
    }

    #request(acc: string, room: string, a: Record<string, JsonValue>): void {
        const nick = str(a.nick);
        if (!nick) return;
        const rec = this.#rec(acc, room)!;
        const ask: VoiceAsk = { nick, jid: str(a.from), at: Date.now() };
        // Asked again: one line, where the first ask stood.
        const i = rec.pending.findIndex((p) => p.nick === nick);
        if (i >= 0) rec.pending = rec.pending.map((p, j) => (j === i ? { ...ask, at: p.at } : p));
        else rec.pending = [...rec.pending, ask].slice(-PENDING_MAX);
        this.changed();
    }

    #drop(acc: string, room: string, nick: string): void {
        const rec = this.#rooms.get(this.#key(acc, room));
        if (!rec || !nick || !rec.pending.some((p) => p.nick === nick)) return;
        rec.pending = rec.pending.filter((p) => p.nick !== nick);
        this.changed();
    }
}

export function voiceRequests(store: Store): VoiceRequests {
    return store.feature('voice-requests', (s) => new VoiceRequests(s));
}
