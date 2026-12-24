import { wireBool } from '../protocol/coerce.js';
import type { JsonValue } from '../protocol/frames.js';
import { roomOf } from '../protocol/model.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * How a room put us out (issue #299): `muc <Left>` with `-involuntary 1` and
 * the XEP-0045 status codes, the actor and the reason from the `<Kicked>` or
 * `<Banned>` libtacky tells right before it. A room followed without being
 * joined (MUC/Sub) has no `<Left>`: `mucsub <Unsubscribed>` says it there.
 * The gate over the composer words it (`roomGate`, views/room-gate.ts).
 *
 * Kept for the session, as a destroyed room is (state/destroyed-rooms.ts): a
 * room's words are not written outside libtacky's store. After a reload the
 * room is one we are not in, and a join after a ban is refused as one. A
 * join that gets in, or a leave of our own, clears it.
 */
export interface RoomRemoval {
    how: 'kicked' | 'banned' | 'unmembered' | 'members-only' | 'shutdown' | 'dropped';
    /** Who did it, by the nick they chose; '' when the room does not say. */
    actor: string;
    /** Their words, '' for none. */
    reason: string;
}

const ACTOR_MAX = 64;
const REASON_MAX = 200;

const key = (acc: string, jid: string) => `${acc}\n${roomOf(jid).toLowerCase()}`;
const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');

/** Words someone else wrote, for one line of ours: no control or direction characters, one line, `max` characters. */
export function strangersWords(text: string, max = REASON_MAX): string {
    const line = [
        ...text
            .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
            .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
            .replace(/\s+/g, ' ')
            .trim(),
    ];
    return line.length > max ? `${line.slice(0, max - 1).join('').trimEnd()}…` : line.join('');
}

/** What the codes of a `<Left>` say; null for a stream that went, which is no room's doing. */
function howOf(codes: readonly number[]): RoomRemoval['how'] | null {
    if (codes.includes(301)) return 'banned';
    // Before 307: beside 333 it is no kick (XEP-0045, "Service removes user because of error response").
    if (codes.includes(333)) return 'dropped';
    if (codes.includes(307)) return 'kicked';
    if (codes.includes(321)) return 'unmembered';
    if (codes.includes(322)) return 'members-only';
    if (codes.includes(332)) return 'shutdown';
    return null;
}

export class RoomRemovals extends Observable {
    #rows = new Map<string, RoomRemoval>();
    /** The newest <Kicked> or <Banned>, whoever it was about: ours is the one right before our <Left>. */
    #last = { key: '', how: '', actor: '', reason: '' };

    constructor(store: Store) {
        super();
        const on = store.backend.on.bind(store.backend);
        for (const [name, how] of [['Kicked', 'kicked'], ['Banned', 'banned']] as const) {
            on('muc', name, (a) => {
                this.#last = {
                    key: key(str(a.acc), str(a.jid)),
                    how,
                    actor: strangersWords(str(a.actor), ACTOR_MAX),
                    reason: strangersWords(str(a.reason)),
                };
            });
        }
        on('muc', 'Left', (a) => {
            const k = key(str(a.acc), str(a.jid));
            if (!wireBool(a.involuntary)) return this.#forget(k);
            const how = howOf(Array.isArray(a.codes) ? a.codes.map(Number) : []);
            if (how) this.#mark(k, how);
        });
        on('mucsub', 'Unsubscribed', (a) => {
            if (a.reason === 'kicked' || a.reason === 'banned') this.#mark(key(str(a.acc), str(a.jid)), a.reason);
        });
        on('muc', 'Joined', (a) => this.#forget(key(str(a.acc), str(a.jid))));
    }

    /** How the room put us out, if it did; its chat JID or its bare JID. */
    get(acc: string, jid: string): RoomRemoval | undefined {
        return acc && jid ? this.#rows.get(key(acc, jid)) : undefined;
    }

    #mark(k: string, how: RoomRemoval['how']): void {
        const { actor, reason } = this.#last.key === k && this.#last.how === how ? this.#last : { actor: '', reason: '' };
        this.#rows.set(k, { how, actor, reason });
        this.changed();
    }

    #forget(k: string): void {
        if (this.#rows.delete(k)) this.changed();
    }
}

export function roomRemovals(store: Store): RoomRemovals {
    return store.feature('room-removals', (s) => new RoomRemovals(s));
}
