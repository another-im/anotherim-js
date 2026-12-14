// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import type { Store } from '../src/state/store.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { openPerson } from '../src/views/message-feed.js';

/*
 * A name is always a way to its person: the sender's name over a room
 * message without a real JID or a picture (a semi-anonymous room), a
 * quote's author without the quote's jump, and the card it opens.
 */

const ROOM = 'discuss@conference.another.im';
const ACC = 'ann@another.im';

afterEach(() => {
    document.body.innerHTML = '';
});

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: `${ROOM}/mira`,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

async function draw(m: Message, set: (el: AimMessageRow) => void = () => {}): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    el.showNick = true;
    el.author = 'mira';
    el.avatarAcc = ACC;
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function heard(el: HTMLElement, ...names: string[]): Array<[string, unknown]> {
    const got: Array<[string, unknown]> = [];
    for (const n of names) el.addEventListener(n, (e) => got.push([n, (e as CustomEvent).detail]));
    return got;
}

describe("the sender's name over a room message", () => {
    it('is a button with no picture and no real JID, opening the card by occupant-id and nick', async () => {
        const el = await draw(msg({ occupant_id: 'occ-mira' }));
        const name = el.shadowRoot!.querySelector<HTMLButtonElement>('.nick button.who');
        expect(name).not.toBeNull();
        expect(name!.getAttribute('aria-label')).toContain('mira');
        const got = heard(el, 'open-occupant');
        name!.click();
        expect(got).toEqual([['open-occupant', { nick: 'mira', occupantId: 'occ-mira', jid: `${ROOM}/mira`, own: false }]]);
    });

    it('is a button beside hats too', async () => {
        const el = await draw(msg(), (r) => (r.hats = [{ uri: 'urn:x', title: 'Host', hue: 0 } as never]));
        expect(el.shadowRoot!.querySelector('.nick--hats button.who')).not.toBeNull();
    });
});

describe("a quote's author", () => {
    const REPLY = { reply_to_ts: 5, reply_body: 'the question', reply_author_jid: `${ROOM}/reed` };

    it('is a button of its own, not inside another, that opens the author and does not jump', async () => {
        const el = await draw(msg(REPLY), (r) => (r.replyAuthor = 'reed'));
        const who = el.shadowRoot!.querySelector<HTMLButtonElement>('.quote button.who')!;
        expect(who).not.toBeNull();
        expect(who.parentElement!.closest('button')).toBeNull();
        expect(who.getAttribute('aria-label')).toContain('reed');
        const got = heard(el, 'open-occupant', 'goto-reply');
        who.click();
        expect(got).toEqual([['open-occupant', { nick: 'reed', occupantId: '', jid: `${ROOM}/reed`, own: false }]]);
        // The words, and the quote around them, still jump.
        el.shadowRoot!.querySelector<HTMLButtonElement>('.quote .what')!.click();
        el.shadowRoot!.querySelector<HTMLElement>('.quote')!.click();
        expect(got.slice(1).map((g) => g[0])).toEqual(['goto-reply', 'goto-reply']);
    });

    it('goes by the quoted row when the chat holds it: its occupant-id, and ours is ourselves', async () => {
        const target = msg({ timestamp: 5, from_jid: `${ROOM}/reed`, occupant_id: 'occ-reed' });
        const el = await draw(msg(REPLY), (r) => {
            r.replyAuthor = 'reed';
            r.replyTarget = target;
        });
        const got = heard(el, 'open-occupant');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.quote button.who')!.click();
        const ours = await draw(msg({ ...REPLY, reply_author_jid: '' }), (r) => (r.replyAuthor = 'You'));
        const gotOurs = heard(ours, 'open-occupant');
        ours.shadowRoot!.querySelector<HTMLButtonElement>('.quote button.who')!.click();
        expect(got).toEqual([['open-occupant', { nick: 'reed', occupantId: 'occ-reed', jid: `${ROOM}/reed`, own: false }]]);
        expect((gotOurs[0]![1] as { own: boolean }).own).toBe(true);
    });

    it('in selection picks the row rather than opening anyone', async () => {
        const el = await draw(msg(REPLY), (r) => {
            r.replyAuthor = 'reed';
            r.selecting = true;
        });
        const got = heard(el, 'open-occupant');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.quote button.who')!.click();
        expect(got).toEqual([]);
    });
});

describe('openPerson', () => {
    function store() {
        const opened: Array<[string, Record<string, unknown>]> = [];
        return { opened, s: { ui: { open: (k: string, p: Record<string, unknown>) => opened.push([k, p]) } } as unknown as Store };
    }

    it("opens a room-mate's card by nick and occupant-id, departed or not", () => {
        const { opened, s } = store();
        expect(openPerson(s, ACC, { jid: ROOM, groupchat: true }, { nick: 'gone', occupantId: 'occ-g' })).toBe(true);
        expect(opened).toEqual([['contact-info', { acc: ACC, room: ROOM, nick: 'gone', occupantId: 'occ-g' }]]);
    });

    it('opens our own profile for ourselves', () => {
        const { opened, s } = store();
        openPerson(s, ACC, { jid: ROOM, groupchat: true }, { nick: 'ann', occupantId: '', own: true });
        expect(opened).toEqual([['contact-info', { acc: ACC, jid: ACC }]]);
    });

    it("opens a 1:1 quote's author by JID, and a private chat's peer as the room's occupant", () => {
        const { opened, s } = store();
        openPerson(s, ACC, { jid: 'mari@example.org', groupchat: false }, { nick: 'phone', occupantId: '', jid: 'Mari@example.org/phone' });
        openPerson(s, ACC, { jid: `${ROOM}/reed`, groupchat: false }, { nick: 'reed', occupantId: '', jid: `${ROOM}/reed` });
        expect(opened).toEqual([
            ['contact-info', { acc: ACC, jid: 'mari@example.org' }],
            ['contact-info', { acc: ACC, room: ROOM, nick: 'reed', occupantId: '' }],
        ]);
    });

    it('opens nothing for a chip outside a room that names no one', () => {
        const { opened, s } = store();
        expect(openPerson(s, ACC, { jid: 'mari@example.org', groupchat: false }, { nick: 'x', occupantId: '' })).toBe(false);
        expect(opened).toEqual([]);
    });
});
