// @vitest-environment happy-dom
import { render } from 'lit';
import { afterEach, describe, expect, it } from 'vitest';
import type { Mention } from '../src/protocol/generated/api.js';
import type { ChatEntry } from '../src/protocol/model.js';
import {
    applyPick,
    everyoneMatches,
    filterCandidates,
    fitMentions,
    mentionGroup,
    mentionQuery,
    mentionsIn,
    mentionTarget,
    chipsAfterEdit,
    chipRuns,
    plainNickBody,
    type MentionChip,
    type MentionCandidate,
    type MentionSource,
    type PendingMention,
} from '../src/state/mentions.js';
import { roomNotifyMode } from '../src/state/mute.js';
import { markup } from '../src/views/markup.js';
import { mentionRangesIn, styled } from '../src/views/styled.js';
import '../src/views/features.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import { PICKER_ABSENT_MAX, PICKER_HERE_MAX, type AimComposer } from '../src/views/composer.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * @-mentions (state/mentions.ts): the composer's picker, the mentions a send
 * carries (code points, as libtacky counts them), the chips a row draws and
 * the tint of a row that names us; and a room's three alerting modes.
 */

const ROOM = 'lobby@rooms.example.net';
const ann: PendingMention = { nick: 'Ann', room: ROOM, occupant_id: 'occ-ann', jid: 'ann@example.net' };
const annLee: PendingMention = { nick: 'Ann Lee', room: ROOM };
const all: PendingMention = { nick: 'all', room: ROOM, everyone: true };

describe('the @ being typed', () => {
    it('is found at the start of the text or after white space, up to the caret', () => {
        expect(mentionQuery('@an', 3)).toEqual({ start: 0, query: 'an' });
        expect(mentionQuery('hi @an', 6)).toEqual({ start: 3, query: 'an' });
        expect(mentionQuery('hi\n@', 4)).toEqual({ start: 3, query: '' });
        // The caret, not the end of the text, ends the query.
        expect(mentionQuery('hi @annie later', 6)).toEqual({ start: 3, query: 'an' });
        // A nick may hold a space.
        expect(mentionQuery('@Ann L', 6)).toEqual({ start: 0, query: 'Ann L' });
    });

    it('is not an address, a lone @ followed by a space, or one on an earlier line', () => {
        expect(mentionQuery('mail ann@example.net', 20)).toBeNull();
        expect(mentionQuery('@ x', 3)).toBeNull();
        expect(mentionQuery('@ann\nhello', 10)).toBeNull();
        expect(mentionQuery('no at here', 10)).toBeNull();
        expect(mentionQuery(`@${'x'.repeat(80)}`, 81)).toBeNull();
    });

    it('a pick puts the plain nick in place of the @ and the query, one space after it, the caret after that', () => {
        expect(applyPick('hi @an', { start: 3, query: 'an' }, 6, 'Ann Lee')).toEqual({ text: 'hi Ann Lee ', caret: 11, start: 3, end: 10 });
        // Opening the text: `Nick: `; a space already there is used.
        expect(applyPick('@an there', { start: 0, query: 'an' }, 3, 'Ann')).toEqual({ text: 'Ann: there', caret: 5, start: 0, end: 3 });
        expect(applyPick('@an', { start: 0, query: 'an' }, 3, 'Ann')).toEqual({ text: 'Ann: ', caret: 5, start: 0, end: 3 });
        // A comma there already is the address's own.
        expect(applyPick('@an, hi', { start: 0, query: 'an' }, 3, 'Ann').text).toBe('Ann, hi');
        // Everyone keeps its @all.
        expect(applyPick('@al', { start: 0, query: 'al' }, 3, 'all', true)).toEqual({ text: '@all ', caret: 5, start: 0, end: 4 });
    });

    it('a chip moves with the edits beside it and goes with one inside it or running on from it', () => {
        const chip: MentionChip = { ...ann, start: 3, end: 6 };
        // Typed before it, even the letter it starts with (the field said where).
        expect(chipsAfterEdit([chip], 'hi Ann x', 'hi A Ann x', 3)).toEqual([{ ...chip, start: 5, end: 8 }]);
        // A letter typed right onto it runs a word on into it.
        expect(chipsAfterEdit([chip], 'hi Ann x', 'hi AAnn x', 3)).toEqual([]);
        expect(chipsAfterEdit([chip], 'hi Ann x', 'oh, hi Ann x', 0)).toEqual([{ ...chip, start: 7, end: 10 }]);
        // After it.
        expect(chipsAfterEdit([chip], 'hi Ann x', 'hi Ann xyz', 8)).toEqual([chip]);
        // Inside it, or a word run on from it.
        expect(chipsAfterEdit([chip], 'hi Ann x', 'hi An x', 5)).toEqual([]);
        expect(chipsAfterEdit([chip], 'hi Ann x', 'hi Annie x', 6)).toEqual([]);
        // Gone whole (Backspace selects it first).
        expect(chipsAfterEdit([chip], 'hi Ann x', 'hi  x', 3)).toEqual([]);
    });

    it('the chips\' layer draws the field\'s words and nothing more, but a line\'s worth after a trailing line break (#242)', () => {
        const a: MentionChip = { ...ann, start: 0, end: 3 };
        const b: MentionChip = { ...annLee, start: 8, end: 15 };
        const text = (r: ReturnType<typeof chipRuns>) => r.map((x) => x.text).join('');
        // Plain words and chips in order, the whole text.
        expect(chipRuns('Ann: hi Ann Lee, look', [a, b])).toEqual([
            { text: 'Ann', chip: a },
            { text: ': hi ' },
            { text: 'Ann Lee', chip: b },
            { text: ', look' },
        ]);
        // A trailing space stays the field's: a zero-width space after it was
        // a break the field does not have, a line more at a line's end.
        expect(text(chipRuns('Ann: words ', [a]))).toBe('Ann: words ');
        expect(chipRuns('Ann', [a])).toEqual([{ text: 'Ann', chip: a }]);
        // A line break at the very end takes its line only with a character after it.
        expect(text(chipRuns('Ann: words\n', [a]))).toBe('Ann: words\n\u200b');
        // A chip past the words or over the one before it is not drawn.
        expect(text(chipRuns('Ann', [a, { ...ann, start: 2, end: 5 }]))).toBe('Ann');
        expect(chipRuns('Ann: hi', [a, { ...ann, start: 1, end: 3 }]).filter((x) => x.chip)).toEqual([{ text: 'Ann', chip: a }]);
    });

    it('filters caseless, the nicks that start with the query first', () => {
        const people: MentionCandidate[] = [{ nick: 'Joanna' }, { nick: 'ann' }, { nick: 'Bob' }, { nick: 'Anneli' }];
        expect(filterCandidates(people, 'AN').map((c) => c.nick)).toEqual(['ann', 'Anneli', 'Joanna']);
        expect(filterCandidates(people, '').map((c) => c.nick)).toEqual(['Joanna', 'ann', 'Bob', 'Anneli']);
        // Those away come after everyone here, whatever the match.
        const withAway = [{ nick: 'Annika', absent: true }, ...people, { nick: 'Jan', absent: true }];
        expect(filterCandidates(withAway, 'an').map((c) => c.nick)).toEqual(['ann', 'Anneli', 'Joanna', 'Annika', 'Jan']);
        expect(filterCandidates(withAway, '').map((c) => c.nick)).toEqual(['Joanna', 'ann', 'Bob', 'Anneli', 'Annika', 'Jan']);
        expect(everyoneMatches('', 'Everyone in the room')).toBe(true);
        expect(everyoneMatches('al', 'Everyone in the room')).toBe(true);
        expect(everyoneMatches('ever', 'Everyone in the room')).toBe(true);
        expect(everyoneMatches('bo', 'Everyone in the room')).toBe(false);
    });
});

describe('the mentions a send carries', () => {
    it('counts code points: an emoji before the mention moves it one, not two', () => {
        const body = '😀 @Ann hi';
        expect(body.indexOf('@')).toBe(3);
        expect(mentionsIn(body, [ann])).toEqual([
            { begin: 2, end: 6, uri: `xmpp:${ROOM}/Ann`, occupant_id: 'occ-ann', jid: 'ann@example.net' },
        ]);
        // An astral character inside the nick counts once too.
        const star: PendingMention = { nick: 'St🌟r', room: ROOM };
        expect(mentionsIn('🎉🎉 @St🌟r!', [star])).toEqual([{ begin: 3, end: 8, uri: `xmpp:${ROOM}/St🌟r` }]);
    });

    it('drops a pick whose token was edited away, and makes each token of one nick a mention', () => {
        expect(mentionsIn('hello there', [ann])).toEqual([]);
        expect(mentionsIn('@Annie, hi', [ann])).toEqual([]);
        expect(mentionsIn('mail@Ann', [ann])).toEqual([]);
        const two = mentionsIn('@Ann and @Ann again', [ann]);
        expect(two.map((m) => [m.begin, m.end])).toEqual([
            [0, 4],
            [9, 13],
        ]);
    });

    it('takes the longer nick where two start at one place, and a nick with a space whole', () => {
        const m = mentionsIn('@Ann Lee, @Ann: hi', [ann, annLee]);
        expect(m.map((x) => [x.begin, x.end, x.uri])).toEqual([
            [0, 8, `xmpp:${ROOM}/Ann Lee`],
            [10, 14, `xmpp:${ROOM}/Ann`],
        ]);
        // Without occupant id or JID, neither field is sent.
        expect(m[0]).not.toHaveProperty('occupant_id');
        expect(m[0]).not.toHaveProperty('jid');
    });

    it('sends a chip as a mention where it stands, over any typed one there', () => {
        const body = '😀 Ann and @Bob';
        const bob = { nick: 'Bob', room: ROOM, start: 11, end: 14 };
        expect(mentionsIn(body, [], undefined, [{ ...ann, start: 3, end: 6 }])).toEqual([
            { begin: 2, end: 5, uri: `xmpp:${ROOM}/Ann`, occupant_id: 'occ-ann', jid: 'ann@example.net' },
        ]);
        expect(mentionsIn(body, [{ nick: 'Bob', room: ROOM }], undefined, [bob]).map((m) => [m.begin, m.end])).toEqual([[10, 13]]);
    });

    it('sends the plain nick: a typed @Nick loses its @, and opening the body takes `Nick: `', () => {
        const uri = `xmpp:${ROOM}/Ann`;
        expect(plainNickBody('hi @Ann and @Bob!', [{ begin: 3, end: 7, uri }, { begin: 12, end: 16, uri: `xmpp:${ROOM}/Bob` }])).toEqual({
            body: 'hi Ann and Bob!',
            mentions: [{ begin: 3, end: 6, uri }, { begin: 11, end: 14, uri: `xmpp:${ROOM}/Bob` }],
        });
        expect(plainNickBody('@Ann hi', [{ begin: 0, end: 4, uri }])).toEqual({ body: 'Ann: hi', mentions: [{ begin: 0, end: 3, uri }] });
        expect(plainNickBody('@Ann, hi', [{ begin: 0, end: 4, uri }]).body).toBe('Ann, hi');
        // A group keeps its words; a span with no @ is as it was.
        const everyone: Mention = { begin: 0, end: 4, uri: `xmpp:${ROOM}`, kind: 'everyone' };
        expect(plainNickBody('@all hi', [everyone])).toEqual({ body: '@all hi', mentions: [everyone] });
        expect(plainNickBody('Ann hi', [{ begin: 0, end: 3, uri }]).body).toBe('Ann hi');
        // Code points: past an emoji.
        expect(plainNickBody('😀 @St🌟r x', [{ begin: 2, end: 7, uri }])).toEqual({ body: '😀 St🌟r x', mentions: [{ begin: 2, end: 6, uri }] });
    });

    it('sends @all as the whole room', () => {
        expect(mentionsIn('@all lunch?', [all])).toEqual([{ begin: 0, end: 4, uri: `xmpp:${ROOM}`, kind: 'everyone' }]);
        expect(mentionsIn('@allison lunch?', [all])).toEqual([]);
    });

    it('drops a mention that does not fit the body rather than the send', () => {
        const ms: Mention[] = [
            { begin: 0, end: 4, uri: 'xmpp:a@b' },
            { begin: 3, end: 9, uri: 'xmpp:a@b' },
            { begin: 2, end: 2, uri: 'xmpp:a@b' },
        ];
        expect(fitMentions('😀abcd', ms)).toEqual([ms[0]]);
    });
});

describe('a mention chip\'s target', () => {
    it('opens the occupant a chip names, and nobody for the whole room', () => {
        expect(mentionTarget({ begin: 0, end: 1, uri: `xmpp:${ROOM}/Ann Lee`, occupant_id: 'o' })).toEqual({ nick: 'Ann Lee', occupantId: 'o' });
        expect(mentionTarget({ begin: 0, end: 1, uri: `xmpp:${ROOM}`, kind: 'everyone' })).toBeNull();
        // A group of libtacky 1.2.26's (XEP-0513 0.1.1) is nobody to open, whatever its uri.
        expect(mentionTarget({ begin: 0, end: 1, uri: `xmpp:${ROOM}/admins`, kind: 'affiliation', affiliation: 'admin' })).toBeNull();
        expect(mentionTarget({ begin: 0, end: 1, uri: `xmpp:${ROOM}/hat`, kind: 'hat', hat: 'urn:uuid:h' })).toBeNull();
        expect(mentionTarget({ begin: 0, end: 1, uri: 'xmpp:ann@example.net' })).toBeNull();
        expect(mentionTarget({ begin: 0, end: 1, uri: '', occupant_id: 'occ-x' })).toBeNull();
    });
});

describe("a group mention's words", () => {
    it('name the room, a role, an affiliation or a hat, and nothing for a person', () => {
        expect(mentionGroup({ kind: 'everyone' })).toBe('Everyone in the room');
        expect(['moderator', 'participant', 'visitor'].map((role) => mentionGroup({ kind: 'role', role }))).toEqual(['Moderators', 'Participants', 'Visitors']);
        expect(['owner', 'admin', 'member', 'none'].map((affiliation) => mentionGroup({ kind: 'affiliation', affiliation }))).toEqual([
            'Owners',
            'Admins',
            'Members',
            'Non-members',
        ]);
        expect(mentionGroup({ kind: 'hat' })).toBe('Everyone with this hat');
        expect(mentionGroup({ kind: 'user' })).toBe('');
        expect(mentionGroup({})).toBe('');
        expect(mentionGroup({ kind: 'affiliation', affiliation: 'outcast' })).toBe('');
    });
});

describe('mention chips in a body', () => {
    afterEach(() => document.body.replaceChildren());

    const draw = (t: ReturnType<typeof markup> | ReturnType<typeof styled>) => {
        const host = document.createElement('div');
        render(t, host);
        return host;
    };

    it('draws the code points a mention covers as a chip, past an emoji, and the rest as it was', () => {
        const body = '😀 @Ann see https://another.im @all';
        const host = draw(
            markup(body, [], [
                { begin: 2, end: 6, uri: `xmpp:${ROOM}/Ann`, nick: 'Ann', occupantId: 'o1' },
                { begin: 30, end: 34, uri: `xmpp:${ROOM}`, everyone: true },
            ]),
        );
        const chips = [...host.querySelectorAll('.mention')];
        // A person's chip is the nick, its @ not drawn; a group's keeps its words.
        expect(chips.map((c) => c.textContent)).toEqual(['Ann', '@all']);
        expect((chips[0] as HTMLElement).dataset.nick).toBe('Ann');
        expect((chips[0] as HTMLElement).dataset.occupant).toBe('o1');
        expect(chips[0]!.getAttribute('role')).toBe('button');
        expect(chips[1]!.classList.contains('mention--all')).toBe(true);
        expect(chips[1]!.hasAttribute('role')).toBe(false);
        expect(host.querySelector('a.link')!.getAttribute('href')).toMatch(/^https:\/\/another\.im\/?$/);
        expect(host.textContent).toBe('😀 Ann see https://another.im @all');
        // The plain nick (what we send now) is drawn the same.
        const plain = draw(markup('Ann: hi', [], [{ begin: 0, end: 3, uri: `xmpp:${ROOM}/Ann`, nick: 'Ann' }]));
        expect([...plain.querySelectorAll('.mention')].map((c) => c.textContent)).toEqual(['Ann']);
        expect(plain.textContent).toBe('Ann: hi');
    });

    it('leaves out a mention outside the body, and one with no span (0, 0)', () => {
        const none = draw(markup('@all hi', [], [{ begin: 0, end: 0, uri: `xmpp:${ROOM}`, everyone: true }]));
        expect(none.querySelector('.mention')).toBeNull();
        const host = draw(markup('hi', [], [{ begin: 1, end: 9, uri: 'xmpp:a@b' }]));
        expect(host.querySelector('.mention')).toBeNull();
        expect(host.textContent).toBe('hi');
    });

    it('finds a mention again in a styled line by its words, not inside a longer word or code', () => {
        expect(mentionRangesIn('*hi* @Ann and @Annie', [{ text: '@Ann', href: 'xmpp:r@x/Ann', nick: 'Ann' }]).map((r) => [r.start, r.end, !!r.elide])).toEqual([
            [5, 6, true],
            [6, 9, false],
        ]);
        const host = draw(
            styled(
                [{ kind: 'plain', runs: [{ text: 'hey ', styles: [], marker: false }, { text: '@Ann', styles: ['bold'], marker: false }] }],
                [{ text: '@Ann', href: 'xmpp:r@x/Ann', nick: 'Ann' }],
            ),
        );
        expect(host.querySelector('.mention')!.textContent).toBe('Ann');
        expect(host.querySelector('.mention .s-bold')).not.toBeNull();
    });
});

describe('<aim-message-row> mentions', () => {
    afterEach(() => document.body.replaceChildren());

    it("tints a row libtacky says mentions us, draws the chips, and a tap on one opens the occupant", async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        document.body.appendChild(el);
        el.message = {
            timestamp: 1,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: '🙂 @Mira and @Ann' },
            mentions: [
                { begin: 2, end: 7, uri: `xmpp:${ROOM}/Mira` },
                { begin: 12, end: 16, uri: `xmpp:${ROOM}/Ann`, occupant_id: 'occ-ann' },
            ],
            mentions_me: true,
        };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bubble')!.classList.contains('bubble--mention')).toBe(true);
        const chips = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.body .mention')];
        expect(chips.map((c) => c.textContent)).toEqual(['Mira', 'Ann']);
        const opened: Array<{ nick: string; occupantId: string }> = [];
        document.body.addEventListener('open-occupant', (e) => opened.push((e as CustomEvent).detail));
        chips[1]!.click();
        expect(opened).toEqual([{ nick: 'Ann', occupantId: 'occ-ann' }]);
        expect(el.shadowRoot!.querySelector('.body')!.textContent).toBe('🙂 Mira and Ann');
    });

    it('draws a mention whose occupant libtacky could not name as a chip with nothing to open', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        document.body.appendChild(el);
        el.message = {
            timestamp: 1,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: 'hi @Rosa' },
            mentions: [{ begin: 3, end: 8, uri: '', occupant_id: 'occ-rosa', kind: 'user' }],
        };
        await el.updateComplete;
        const chip = el.shadowRoot!.querySelector<HTMLElement>('.body .mention')!;
        expect(chip.textContent).toBe('Rosa');
        expect(chip.hasAttribute('role')).toBe(false);
        expect(chip.dataset.nick).toBeUndefined();
    });

    it("draws a group mention -- a role, an affiliation, a hat (XEP-0513 0.1.1) -- as the room's chip, titled with whom it names, opening nobody", async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        document.body.appendChild(el);
        el.message = {
            timestamp: 1,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: '@admins @Release @mods @all' },
            mentions: [
                { begin: 0, end: 7, uri: `xmpp:${ROOM}`, kind: 'affiliation', affiliation: 'admin' },
                { begin: 8, end: 16, uri: `xmpp:${ROOM}`, kind: 'hat', hat: 'urn:uuid:hat-release' },
                { begin: 17, end: 22, uri: `xmpp:${ROOM}`, kind: 'role', role: 'moderator' },
                { begin: 23, end: 27, uri: `xmpp:${ROOM}`, kind: 'everyone' },
            ],
            mentions_me: true,
        };
        await el.updateComplete;
        const chips = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.body .mention')];
        expect(chips.map((c) => [c.textContent, c.title, c.classList.contains('mention--all'), c.hasAttribute('role')])).toEqual([
            ['@admins', 'Admins', true, false],
            ['@Release', 'Everyone with this hat', true, false],
            ['@mods', 'Moderators', true, false],
            ['@all', 'Everyone in the room', true, false],
        ]);
    });

    it('does not tint a row libtacky says does not mention us, nor our own', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        document.body.appendChild(el);
        el.message = {
            timestamp: 1,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: '@Ann hi' },
            mentions: [{ begin: 0, end: 4, uri: `xmpp:${ROOM}/Ann` }],
            mentions_me: false,
        };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bubble')!.classList.contains('bubble--mention')).toBe(false);
        el.message = { ...el.message, is_outgoing: true, mentions_me: true };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bubble')!.classList.contains('bubble--mention')).toBe(false);
    });
});

describe('<aim-composer> @-picker', () => {
    afterEach(() => document.body.replaceChildren());

    function source(people: MentionCandidate[]): MentionSource {
        return { acc: 'me@example.net', room: ROOM, people: () => people, subscribe: () => () => {} };
    }

    async function composer(src: MentionSource | null) {
        const el = document.createElement('aim-composer') as AimComposer;
        el.mentionSource = src;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    const area = (c: AimComposer) => c.shadowRoot!.querySelector('textarea')!;

    async function type(c: AimComposer, text: string) {
        const a = area(c);
        a.value = text;
        a.setSelectionRange(text.length, text.length);
        a.dispatchEvent(new Event('input', { bubbles: true }));
        await c.updateComplete;
    }

    async function key(c: AimComposer, k: string) {
        area(c).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, composed: true }));
        await c.updateComplete;
    }

    const options = (c: AimComposer) => [...c.shadowRoot!.querySelectorAll('[role="option"]')];

    const PEOPLE: MentionCandidate[] = [
        { nick: 'Ann Lee', occupant_id: 'occ-ann', jid: 'ann@example.net', role: 'moderator' },
        { nick: 'Bob', role: 'participant' },
        { nick: 'Joanna' },
    ];

    it('opens on @ at a word start, filters, moves with the arrows and picks with Enter; the send carries the mention', async () => {
        const c = await composer(source(PEOPLE));
        const sent: Array<{ body: string; mentions: Mention[] }> = [];
        c.addEventListener('compose', (e) => sent.push((e as CustomEvent).detail));
        await type(c, '😀 hi @');
        expect(c.shadowRoot!.querySelector('[role="listbox"]')).not.toBeNull();
        // Everyone in the room comes last.
        expect(options(c).map((o) => [o.querySelector('.nick')!.textContent, o.querySelector('.hint')!.textContent])).toEqual([
            ['Ann Lee', 'Moderator'],
            ['Bob', ''],
            ['Joanna', ''],
            ['Everyone in the room', '@all'],
        ]);
        await type(c, '😀 hi @an');
        expect(options(c).map((o) => o.querySelector('.nick')!.textContent)).toEqual(['Ann Lee', 'Joanna']);
        expect(area(c).getAttribute('aria-activedescendant')).toBe('mention-0');
        await key(c, 'ArrowDown');
        await key(c, 'ArrowUp');
        expect(options(c)[0]!.getAttribute('aria-selected')).toBe('true');
        await key(c, 'Enter');
        // The nick without the @, a chip under it.
        expect(area(c).value).toBe('😀 hi Ann Lee ');
        expect([...c.shadowRoot!.querySelectorAll('.marks .chip')].map((x) => x.textContent)).toEqual(['Ann Lee']);
        expect(area(c).classList.contains('chipped')).toBe(true);
        expect(c.shadowRoot!.querySelector('[role="listbox"]')).toBeNull();
        expect(sent).toEqual([]);
        await type(c, '😀 hi Ann Lee look');
        await key(c, 'Enter');
        expect(sent).toEqual([
            {
                body: '😀 hi Ann Lee look',
                mentions: [{ begin: 5, end: 12, uri: `xmpp:${ROOM}/Ann Lee`, occupant_id: 'occ-ann', jid: 'ann@example.net' }],
            },
        ]);
        expect(c.shadowRoot!.querySelector('.marks')).toBeNull();
    });

    it('picks Everyone with Tab, by a click too, and closes on Esc', async () => {
        const c = await composer(source(PEOPLE));
        const sent: Array<{ body: string; mentions: Mention[] }> = [];
        c.addEventListener('compose', (e) => sent.push((e as CustomEvent).detail));
        await type(c, '@al');
        expect(options(c)).toHaveLength(1);
        await key(c, 'Tab');
        expect(area(c).value).toBe('@all ');
        await type(c, '@all and @bo');
        (options(c)[0] as HTMLElement).click();
        await c.updateComplete;
        expect(area(c).value).toBe('@all and Bob ');
        await type(c, '@all and Bob x @');
        expect(options(c).length).toBeGreaterThan(0);
        await key(c, 'Escape');
        expect(c.shadowRoot!.querySelector('[role="listbox"]')).toBeNull();
        // The word typed over a pick is no mention: Bob's chip is edited to Bobby.
        await type(c, '@all and Bobby x');
        await key(c, 'Enter');
        expect(sent[0]!.mentions).toEqual([{ begin: 0, end: 4, uri: `xmpp:${ROOM}`, kind: 'everyone' }]);
    });

    it('lists fifty of those in the room at most for a query, and typing narrows them', async () => {
        const many: MentionCandidate[] = Array.from({ length: 300 }, (_, i) => ({ nick: `p${String(i).padStart(3, '0')}` }));
        const c = await composer(source(many));
        await type(c, '@');
        const nicks = options(c).map((o) => o.querySelector('.nick')!.textContent);
        expect(nicks).toHaveLength(PICKER_HERE_MAX + 1);
        expect(nicks.slice(0, 2)).toEqual(['p000', 'p001']);
        expect(nicks.at(-1)).toBe('Everyone in the room');
        await type(c, '@p29');
        expect(options(c).map((o) => o.querySelector('.nick')!.textContent)).toEqual(Array.from({ length: 10 }, (_, i) => `p29${i}`));
    });

    it('lists the absent after Everyone, twenty at most for a query, and a nick-less one is sent by address (RV18 L8, M2)', async () => {
        const away: MentionCandidate[] = Array.from({ length: 40 }, (_, i) => ({ nick: `m${String(i).padStart(2, '0')}`, jid: `m${i}@example.net`, absent: true }));
        away.push({ nick: 'tiiu', jid: 'tiiu@example.net', absent: true, byJid: true });
        const c = await composer(source([...PEOPLE, ...away]));
        const sent: Array<{ body: string; mentions: Mention[] }> = [];
        c.addEventListener('compose', (e) => sent.push((e as CustomEvent).detail));
        await type(c, '@');
        const nicks = options(c).map((o) => o.querySelector('.nick')!.textContent);
        expect(nicks.slice(0, 4)).toEqual(['Ann Lee', 'Bob', 'Joanna', 'Everyone in the room']);
        expect(nicks).toHaveLength(4 + PICKER_ABSENT_MAX);
        // Typing narrows to whoever it names.
        await type(c, '@tii');
        expect(options(c).map((o) => o.querySelector('.nick')!.textContent)).toEqual(['tiiu']);
        await key(c, 'Enter');
        expect(area(c).value).toBe('tiiu: ');
        await type(c, 'tiiu: hi');
        await key(c, 'Enter');
        expect(sent[0]).toEqual({ body: 'tiiu: hi', mentions: [{ begin: 0, end: 4, uri: 'xmpp:tiiu@example.net', jid: 'tiiu@example.net' }] });
    });

    it('takes a chip away whole with Backspace after it, and with Delete before it', async () => {
        const c = await composer(source(PEOPLE));
        await type(c, 'hi @bo');
        await key(c, 'Enter');
        expect(area(c).value).toBe('hi Bob ');
        area(c).setSelectionRange(6, 6);
        await key(c, 'Backspace');
        // The key selected the chip; its own deletion (the engine's) takes the selection.
        expect([area(c).selectionStart, area(c).selectionEnd]).toEqual([3, 6]);
        area(c).setSelectionRange(3, 3);
        await key(c, 'Delete');
        expect([area(c).selectionStart, area(c).selectionEnd]).toEqual([3, 6]);
        await type(c, 'hi  ');
        expect(c.shadowRoot!.querySelector('.marks')).toBeNull();
        // Inside a word, Backspace is the engine's own.
        area(c).setSelectionRange(2, 2);
        await key(c, 'Backspace');
        expect([area(c).selectionStart, area(c).selectionEnd]).toEqual([2, 2]);
    });

    it('stays shut outside a room, and after an address', async () => {
        const c = await composer(null);
        await type(c, '@an');
        expect(c.shadowRoot!.querySelector('[role="listbox"]')).toBeNull();
        const r = await composer(source(PEOPLE));
        await type(r, 'mail ann@ex');
        expect(r.shadowRoot!.querySelector('[role="listbox"]')).toBeNull();
    });
});

describe('a room\'s alerting mode', () => {
    const room = (over: Partial<ChatEntry>) => ({ groupchat: true, ...over }) as ChatEntry;

    it('reads every message, mentions only and muted from the row', () => {
        expect(roomNotifyMode(room({ notify: 'all', muted: 0 }))).toBe('every');
        expect(roomNotifyMode(room({ notify: 'mentions', muted: 1, muted_until: '' }))).toBe('mentions');
        expect(roomNotifyMode(room({ notify: 'none', muted: 1, muted_until: 'never' }))).toBe('muted');
        expect(roomNotifyMode(room({ notify: 'mentions', muted: 1, muted_until: '2999-01-01T00:00:00Z' }))).toBe('mentions-until');
        expect(roomNotifyMode(room({ notify: 'none', muted: 1, muted_until: '2999-01-01T00:00:00Z' }))).toBe('muted-until');
        expect(roomNotifyMode(room({}))).toBeNull();
        expect(roomNotifyMode({ groupchat: false, notify: 'all' } as ChatEntry)).toBeNull();
    });
});
