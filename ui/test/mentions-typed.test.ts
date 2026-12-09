// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Mention } from '../src/protocol/generated/api.js';
import type { Occupant } from '../src/protocol/model.js';
import { mentionsIn, type MentionSource, type PendingMention, type TypedPeople } from '../src/state/mentions.js';
import '../src/views/features.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';

/*
 * An `@Nick` typed by hand, without the picker, names whoever is in the
 * room by that nick, as a pick of them would (lane AT, 2026-11-28: only
 * explicit mentions ping since lane MN).
 */

const ROOM = 'lobby@rooms.example.net';
const occ = (nick: string, extra: Partial<Occupant> = {}): Occupant => ({ nick, caps: {} as Occupant['caps'], ...extra });
const HERE: Occupant[] = [
    occ('Ann', { occupant_id: 'occ-ann', jid: 'ann@example.net/phone' }),
    occ('Ann Lee', { occupant_id: 'occ-lee' }),
    occ('Bob'),
    occ('me', { self: true }),
    occ('Gone', { present: false }),
];
const typed: TypedPeople = { room: ROOM, here: HERE };
const ann = { begin: 0, end: 4, uri: `xmpp:${ROOM}/Ann`, occupant_id: 'occ-ann', jid: 'ann@example.net' };

describe('a typed @Nick', () => {
    it('is the mention a pick of that person makes', () => {
        const pick: PendingMention = { nick: 'Ann', room: ROOM, occupant_id: 'occ-ann', jid: 'ann@example.net' };
        expect(mentionsIn('@Ann hi', [], typed)).toEqual([ann]);
        expect(mentionsIn('@Ann hi', [], typed)).toEqual(mentionsIn('@Ann hi', [pick]));
        expect(mentionsIn('hi @Bob!', [], typed)).toEqual([{ begin: 3, end: 7, uri: `xmpp:${ROOM}/Bob` }]);
    });

    it('names nobody for a nick not here, ourselves, the absent, or a longer word', () => {
        expect(mentionsIn('@Carol hi', [], typed)).toEqual([]);
        expect(mentionsIn('@me hi', [], typed)).toEqual([]);
        expect(mentionsIn('@Gone hi', [], typed)).toEqual([]);
        expect(mentionsIn('@Annie hi', [], typed)).toEqual([]);
        expect(mentionsIn('mail@Ann', [], typed)).toEqual([]);
        // Without the room's people nothing is guessed.
        expect(mentionsIn('@Ann hi', [])).toEqual([]);
    });

    it('takes the longest nick written, spaces and all', () => {
        expect(mentionsIn('@Ann Lee, hi', [], typed)).toEqual([{ begin: 0, end: 8, uri: `xmpp:${ROOM}/Ann Lee`, occupant_id: 'occ-lee' }]);
        expect(mentionsIn('@Ann Leeds', [], typed)).toEqual([ann]);
    });

    it('takes the exact case first, else the one caseless match, and none of two', () => {
        expect(mentionsIn('@bob hi', [], typed)).toEqual([{ begin: 0, end: 4, uri: `xmpp:${ROOM}/Bob` }]);
        const two: TypedPeople = { room: ROOM, here: [occ('bob'), occ('BOB')] };
        expect(mentionsIn('@bob hi', [], two)).toEqual([{ begin: 0, end: 4, uri: `xmpp:${ROOM}/bob` }]);
        expect(mentionsIn('@Bob hi', [], two)).toEqual([]);
    });

    it('is no mention in code or a link', () => {
        expect(mentionsIn('see `@Ann` here', [], typed)).toEqual([]);
        expect(mentionsIn('```\n@Ann\n```', [], typed)).toEqual([]);
        expect(mentionsIn('https://example.net/x?q= @Ann', [], typed)).toEqual([{ begin: 25, end: 29, uri: `xmpp:${ROOM}/Ann`, occupant_id: 'occ-ann', jid: 'ann@example.net' }]);
        expect(mentionsIn('https://example.net/@Ann', [], typed)).toEqual([]);
    });

    it('opening the message as its address, `Nick:` or `Nick,`, is a mention too', () => {
        expect(mentionsIn('Ann: hi', [], typed)).toEqual([{ ...ann, end: 3 }]);
        expect(mentionsIn('Ann Lee, hi', [], typed)).toEqual([{ begin: 0, end: 7, uri: `xmpp:${ROOM}/Ann Lee`, occupant_id: 'occ-lee' }]);
        expect(mentionsIn('bob:', [], typed)).toEqual([{ begin: 0, end: 3, uri: `xmpp:${ROOM}/Bob` }]);
        // Only at the start, and only with a space or the end after it.
        expect(mentionsIn('hi Ann: x', [], typed)).toEqual([]);
        expect(mentionsIn('Ann:x', [], typed)).toEqual([]);
        expect(mentionsIn('Ann hi', [], typed)).toEqual([]);
        expect(mentionsIn('`Ann: x`', [], typed)).toEqual([]);
        // With an @-mention after it, both.
        expect(mentionsIn('Ann: ask @Bob', [], typed).map((m) => m.uri)).toEqual([`xmpp:${ROOM}/Ann`, `xmpp:${ROOM}/Bob`]);
    });

    it('beside a pick: the pick on a tie, the longer otherwise', () => {
        const byJid: PendingMention = { nick: 'Ann', room: ROOM, jid: 'ann@else.example', byJid: true };
        expect(mentionsIn('@Ann hi', [byJid], typed)).toEqual([{ begin: 0, end: 4, uri: 'xmpp:ann@else.example', jid: 'ann@else.example' }]);
        expect(mentionsIn('@Ann Lee hi', [byJid], typed)[0]!.uri).toBe(`xmpp:${ROOM}/Ann Lee`);
        // Typed @all is only a word: the whole room is the picker's.
        expect(mentionsIn('@all hi', [], typed)).toEqual([]);
    });
});

describe('<aim-composer> sends a typed @Nick', () => {
    afterEach(() => document.body.replaceChildren());

    it('as a mention, with no pick', async () => {
        let asked = 0;
        const src: MentionSource = {
            acc: 'me@example.net',
            room: ROOM,
            people: () => [],
            subscribe: () => () => {},
            here: () => {
                asked++;
                return HERE;
            },
        };
        const c = document.createElement('aim-composer') as AimComposer;
        c.mentionSource = src;
        document.body.appendChild(c);
        await c.updateComplete;
        // Who is here is read as the room's composer comes up.
        expect(asked).toBeGreaterThan(0);
        const sent: Array<{ body: string; mentions: Mention[] }> = [];
        c.addEventListener('compose', (e) => sent.push((e as CustomEvent).detail));
        const a = c.shadowRoot!.querySelector('textarea')!;
        a.value = 'ann: look, @Bob';
        a.dispatchEvent(new Event('input', { bubbles: true }));
        await c.updateComplete;
        c.shadowRoot!.querySelector('form')!.requestSubmit();
        await c.updateComplete;
        expect(sent).toEqual([
            {
                // The typed @Bob goes as the plain nick, its @ dropped.
                body: 'ann: look, Bob',
                mentions: [
                    { ...ann, end: 3 },
                    { begin: 11, end: 14, uri: `xmpp:${ROOM}/Bob` },
                ],
            },
        ]);
    });
});
