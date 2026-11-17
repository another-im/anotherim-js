// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { meLine, meLocalName, meRest, messagePreview, noticeWords, quoteParts, type Message, type StyledBlock } from '../src/protocol/model.js';
import { previewParts } from '../src/views/chat-list.js';
import { authorOf, knownName, rowAuthor } from '../src/state/authors.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * XEP-0245 /me (interop L1, 2026-11-10): libtacky marks an action row `me`
 * and gives a chat list's last line `me_text`, "* <name> <rest>"; the bubble
 * draws the sender's name (the nick in a room) where `/me` stood, the chat
 * list the line with no "Me:" or nick ahead of it.
 */

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'alice@example.com',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        mentions_me: false,
        content: { type: 'text', body: '/me waves' },
        me: true,
        ...over,
    };
}

async function row(m: Message, props: Partial<AimMessageRow> = {}): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    Object.assign(el, props);
    el.message = m;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

describe('an action row', () => {
    it('is read off `me` and the text, never off the text alone', () => {
        expect(meRest(msg(), '/me waves')).toBe('waves');
        expect(meRest(msg({ me: false }), '/me waves')).toBeNull();
        expect(meRest(msg(), 'waves')).toBeNull();
        expect(meLine(msg(), 'Alice')).toBe('* Alice waves');
        expect(meLine(msg())).toBe('* waves');
        expect(meLine(msg({ me_text: '* Alice Liddell waves' }), 'x')).toBe('* Alice Liddell waves');
        expect(meLine(msg({ me: false }), 'Alice')).toBeNull();
    });
});

describe('<aim-message-row> /me', () => {
    afterEach(() => document.body.replaceChildren());

    it("draws a peer's action in a 1:1 as '* <name> <rest>', in italics", async () => {
        const el = await row(msg(), { author: 'Alice' });
        const body = el.shadowRoot!.querySelector('.body')!;
        expect(body.classList.contains('body--me')).toBe(true);
        expect(body.textContent).toBe('* Alice waves');
        expect(el.shadowRoot!.querySelector('.me-lead')!.textContent).toBe('* Alice');
    });

    it('draws our own action with our name, and a room action with the nick', async () => {
        const own = await row(msg({ is_outgoing: true, from_jid: 'me@example.com' }), { author: 'Pavel' });
        expect(own.shadowRoot!.querySelector('.body')!.textContent).toBe('* Pavel waves');
        const room = await row(msg({ from_jid: 'lobby@rooms.example.com/mira', nick: 'mira' }), { author: 'Mira K', showNick: true });
        expect(room.shadowRoot!.querySelector('.body')!.textContent).toBe('* mira waves');
    });

    it("keeps a styled action's first line on the name's, and the mentions past `/me `", async () => {
        const styledRow: StyledBlock[] = [
            { kind: 'plain', runs: [{ text: 'waves at ', styles: [], marker: false }, { text: '*', styles: ['bold'], marker: true }, { text: 'Ann', styles: ['bold'], marker: false }, { text: '*', styles: ['bold'], marker: true }] },
        ];
        const el = await row(msg({ content: { type: 'text', body: '/me waves at *Ann*' }, styled: styledRow }), { author: 'Alice' });
        const body = el.shadowRoot!.querySelector('.body')!;
        expect(body.classList.contains('body--styled')).toBe(true);
        expect(body.textContent).toBe('* Alice waves at *Ann*');
        expect(el.shadowRoot!.querySelector('.me-lead + .line')).not.toBeNull();

        const m = await row(
            msg({ content: { type: 'text', body: '/me waves at @Ann' }, mentions: [{ begin: 13, end: 17, uri: 'xmpp:lobby@rooms.example.com/Ann' }] }),
            { author: 'Alice' },
        );
        expect([...m.shadowRoot!.querySelectorAll('.body .mention')].map((c) => c.textContent)).toEqual(['@Ann']);
        expect(m.shadowRoot!.querySelector('.body')!.textContent).toBe('* Alice waves at @Ann');
    });

    it('leaves a plain message, and `/me` with no words after it, as sent', async () => {
        const el = await row(msg({ me: undefined, content: { type: 'text', body: '/me' } }), { author: 'Alice' });
        expect(el.shadowRoot!.querySelector('.body')!.textContent).toBe('/me');
        expect(el.shadowRoot!.querySelector('.me-lead')).toBeNull();
    });
});

describe('the chat list and the quotes', () => {
    it("shows libtacky's me_text, with no 'Me:' or nick ahead of it", () => {
        expect(previewParts(msg({ me_text: '* Alice waves' }), false)).toMatchObject({ lead: '', words: '* Alice waves' });
        expect(previewParts(msg({ is_outgoing: true, me_text: '* Pavel waves' }), false)).toMatchObject({ lead: '', words: '* Pavel waves' });
        expect(previewParts(msg({ from_jid: 'lobby@rooms.example.com/mira', nick: 'mira', me_text: '* mira waves' }), true)).toMatchObject({ lead: '', words: '* mira waves' });
        // A room row with no me_text yet names the nick itself.
        expect(previewParts(msg({ from_jid: 'lobby@rooms.example.com/mira', nick: 'mira' }), true)).toMatchObject({ lead: '', words: '* mira waves' });
        expect(messagePreview(msg({ is_outgoing: true, me_text: '* Pavel waves' }), false)).toBe('* Pavel waves');
        // A plain message keeps its lead.
        expect(previewParts(msg({ me: false, is_outgoing: true, content: { type: 'text', body: 'hi' } }), false)).toMatchObject({ lead: 'Me:', words: 'hi' });
    });

    it('names our own action in a 1:1 by our name, never by the JID libtacky falls back to (M33)', () => {
        // libtacky's author table names our own bare JID by the JID itself
        // when we have no PEP nick and no roster row, and its me_text with it.
        const own = msg({ is_outgoing: true, from_jid: 'me@example.com', me_text: '* me@example.com waves' });
        expect(previewParts(own, false, 'Pavel')).toMatchObject({ lead: '', words: '* Pavel waves' });
        expect(meLine(own, '', 'Pavel')).toBe('* Pavel waves');
        // A room's own row keeps the nick libtacky named it by.
        const roomOwn = msg({ is_outgoing: true, from_jid: 'lobby@rooms.example.com/pd', nick: 'pd', me_text: '* pd waves' });
        expect(previewParts(roomOwn, true, 'Pavel')).toMatchObject({ words: '* pd waves' });
        // The bubble's name: ours in a 1:1, the table's for anyone else.
        const names = { 'me@example.com': 'me@example.com', 'alice@example.com': 'Alice' };
        expect(rowAuthor(names, own, false, 'Pavel')).toBe('Pavel');
        expect(rowAuthor(names, msg(), false, 'Pavel')).toBe('Alice');
        expect(rowAuthor(names, roomOwn, true, 'Pavel')).toBe('pd');
    });

    it("names a peer with no roster name and no nick by the local part, never the address libtacky stands in with (#118)", async () => {
        // libtacky's author table: the bare JID itself when it knows no name.
        const names = { 'hornylove@another.im': 'hornylove@another.im', 'me@example.com': 'me@example.com' };
        const peer = msg({ from_jid: 'hornylove@another.im', content: { type: 'text', body: '/me bites' } });
        expect(rowAuthor(names, peer, false, 'Pavel')).toBe('hornylove');
        expect(authorOf({ 'Bob@Example.com': 'bob@example.com' }, 'Bob@Example.com')).toBe('Bob');
        expect(knownName(names, 'hornylove@another.im')).toBe('');
        expect(knownName({ 'h@x.org': 'Horny' }, 'h@x.org')).toBe('Horny');
        expect(knownName({ 'r@c.x/mira': 'mira' }, 'r@c.x/mira')).toBe('mira');
        // A name it does know stands.
        expect(rowAuthor({ 'hornylove@another.im': 'Horny' }, peer, false, 'Pavel')).toBe('Horny');
        const el = await row(peer, { author: rowAuthor(names, peer, false, 'Pavel') });
        expect(el.shadowRoot!.querySelector('.me-lead')!.textContent).toBe('* hornylove');
        el.remove();
        // The chat list's line from libtacky's me_text, and the line itself.
        expect(previewParts({ ...peer, me_text: '* hornylove@another.im bites' }, false, 'Pavel')).toMatchObject({ lead: '', words: '* hornylove bites' });
        expect(meLocalName('* hornylove@another.im bites', 'hornylove@another.im')).toBe('* hornylove bites');
        expect(meLocalName('* Horny bites', 'hornylove@another.im')).toBe('* Horny bites');
        expect(meLocalName('* mira bites', 'lobby@rooms.example.com/mira')).toBe('* mira bites');
        // A room's private message keeps the nick (the table's `room/nick`).
        const pm = msg({ from_jid: 'lobby@rooms.example.com/mira', content: { type: 'text', body: '/me bites' } });
        expect(rowAuthor({ 'lobby@rooms.example.com/mira': 'mira' }, pm, false, 'Pavel')).toBe('mira');
        expect(rowAuthor({}, pm, false, 'Pavel')).toBe('mira');
    });

    it('quotes an action as it is drawn', () => {
        expect(quoteParts('/me waves', msg(), '', 'Alice')).toEqual({ kind: '', words: '* Alice waves' });
        expect(quoteParts('/me waves', null, '', 'Alice')).toEqual({ kind: '', words: '* Alice waves' });
        expect(quoteParts('/me waves', msg({ me: false }), '', 'Alice')).toEqual({ kind: '', words: '/me waves' });
    });

    it("keeps libtacky's notify body for an action's caption", () => {
        const media = msg({ content: { type: 'media', caption: '/me shows', attachments: [{ type: 'image', url: 'https://x/y.png', name: 'y.png' }] } as Message['content'] });
        expect(noticeWords('* Alice shows', media)).toBe('* Alice shows');
    });
});
