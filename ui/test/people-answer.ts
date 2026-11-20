import type { JsonValue } from '../src/protocol/frames.js';

/**
 * `muc people`'s answer for a test's occupants: each one present unless it
 * says `present: false` (the absent), in the order given; libtacky sorts,
 * the page sorts those here again.
 */
export function peopleAnswer(people: readonly unknown[]): JsonValue {
    return {
        list: 'none',
        groups: {},
        me: { request_voice: false, destroy: false },
        people: people.map((p) => {
            const o = p as Record<string, unknown>;
            return { present: true, self: false, ...o };
        }),
    } as unknown as JsonValue;
}
