// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { messagePreview, quoteParts } from '../src/protocol/model.js';
import { forwardAuthor, forwardPreview, forwardedFrom } from '../src/state/forward.js';
import { ForwardRooms, sentAs, sentAsLine } from '../src/state/forward-names.js';
import { previewParts } from '../src/views/chat-list.js';
import { setLanguage } from '../src/i18n/index.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/message-row.js';
import { flush } from './fake-transport.js';
import { rig, until, type Rig } from './state-cov-helpers-a.js';

/*
 * Issue #319: into a room whose members do not see each other's addresses
 * libtacky (1.5.0) names a forward's author by a name alone, `someone` where
 * it has none. The reader is shown the app's own words for that one, and the
 * bar over the composer says before Send under which name the author goes.
 */

const PAVEL = 'pavel@another.im';
const STRANGER = 'stranger@example.org';
const ROOM = 'tea@conference.example.org';

const msg = (over: Partial<Message>): Message =>
    ({ timestamp: 1, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body: 'Hello' }, ...over }) as Message;
const HIDDEN = { forward_author: 'someone', forward_from: '' };

let r: Rig | null = null;
afterEach(async () => {
    document.body.replaceChildren();
    await setLanguage('en');
    vi.restoreAllMocks();
    await r?.stop();
    r = null;
});

async function head(over: Partial<Message>): Promise<HTMLElement> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = msg(over);
    document.body.append(el);
    await el.updateComplete;
    return el.shadowRoot!.querySelector<HTMLElement>('.forwarded')!;
}
const words = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

describe('a forward whose author is not told', () => {
    it('is headed in the words of the app, with no face and no way to nobody', async () => {
        const h = await head(HIDDEN);
        expect(words(h)).toBe('Forwarded from a hidden author');
        expect(h.tagName).toBe('DIV');
        expect(h.querySelector('aim-avatar')).toBeNull();
        expect(words(await (document.body.replaceChildren(), head({ ...HIDDEN, forward_date: 1_700_000_000 })))).toMatch(/^Forwarded from a hidden author, .+/);
    });

    it('in every language, declined as it has to be', async () => {
        const want = { ru: 'Переслано от скрытого автора', uk: 'Переслано від прихованого автора', et: 'Edastatud varjatud autorilt', es: 'Reenviado de un autor oculto' };
        for (const [lang, text] of Object.entries(want) as Array<['ru', string]>) {
            await setLanguage(lang);
            document.body.replaceChildren();
            expect(words(await head(HIDDEN))).toBe(text);
        }
    });

    it('of our own still leads to the original', async () => {
        const h = await head({ ...HIDDEN, is_outgoing: true, forward_chat: PAVEL, forward_timestamp: 7 });
        expect(h.tagName).toBe('BUTTON');
        expect(words(h)).toBe('Forwarded from a hidden author');
    });

    it('a name without an address stands as it is; "someone" with one is that contact', async () => {
        const h = await head({ forward_author: 'Alice', forward_from: '' });
        expect(words(h)).toContain('Forwarded from');
        expect(words(h)).toContain('Alice');
        expect(h.tagName).toBe('DIV');
        document.body.replaceChildren();
        expect(words(await head({ forward_author: 'someone', forward_from: STRANGER }))).toContain('someone');
        expect(forwardedFrom(null, 'ann@another.im', { forward_author: 'someone', forward_from: STRANGER }, {})).toBe('someone');
    });

    it('is not named by the bare word in the list, a notice, a reply, a search hit or the bar', async () => {
        r = await rig();
        const m = msg({ ...HIDDEN, nick: 'Kalev' });
        const lines = [
            JSON.stringify(previewParts(m, true)),
            messagePreview(m, true),
            JSON.stringify(quoteParts('Hello', m, '', 'Kalev')),
            forwardAuthor(r.store, r.acc, PAVEL, m),
            forwardPreview(r.store, r.acc, PAVEL, [m]).author,
        ];
        expect(lines.filter((l) => /someone/.test(l))).toEqual([]);
        expect(lines.slice(3)).toEqual(['Hidden author', 'Hidden author']);
    });
});

describe('under which name an author goes into such a room', () => {
    it('the name of the contact list, private as it may be; none for a stranger', async () => {
        r = await rig();
        const { store, acc } = r;
        expect(sentAs(store, acc, PAVEL, msg({ from_jid: PAVEL }))).toEqual({ name: 'Pavel' });
        expect(sentAs(store, acc, STRANGER, msg({ from_jid: STRANGER }))).toEqual({ name: '' });
        expect(sentAs(store, acc, PAVEL, msg({ is_outgoing: true, from_jid: acc }))).toEqual({ own: true });
        expect(sentAs(store, acc, `${ROOM}?join`, msg({ from_jid: `${ROOM}/Kalev` }))).toEqual({ name: 'Kalev' });
        // A forward goes on under the name it came with.
        expect(sentAs(store, acc, PAVEL, msg({ from_jid: PAVEL, forward_author: 'Olga', forward_from: 'olga@example.org' }))).toEqual({ name: 'Olga' });
        expect(sentAs(store, acc, PAVEL, msg({ from_jid: PAVEL, ...HIDDEN }))).toEqual({ name: '' });
        expect(sentAs(store, acc, PAVEL, msg({ forward_author: 'Ann', forward_from: acc }))).toEqual({ own: true });
    });

    it('nothing is said of a name that tells the address: 1.5-rc4 sends it, later ones do not', async () => {
        r = await rig();
        for (const [name, from] of [['olga@example.org', 'olga@example.org'], ['+372 5555 1234', 'x@example.org'], ['olga', 'olga@example.org']]) {
            expect(sentAs(r.store, r.acc, PAVEL, msg({ forward_author: name, forward_from: from }))).toEqual({ unsure: true });
        }
        expect(sentAsLine([{ name: 'Alice' }, { unsure: true }], 'ann')).toBe('');
    });

    it('one line, and no promise in it about the address', () => {
        expect(sentAsLine([{ name: 'Alice' }, { name: 'Alice' }], 'ann')).toBe('Shown as Alice');
        expect(sentAsLine([{ name: 'Alice' }, { own: true }], 'ann')).toBe('Shown as Alice, ann');
        expect(sentAsLine([{ own: true }], '')).toBe('');
        expect(sentAsLine([{ name: '' }], 'ann')).toBe('Shown without a name');
        expect(sentAsLine([{ name: 'Alice' }, { name: '' }], 'ann')).toBe('Shown as Alice · some without a name');
        expect(sentAsLine([], 'ann')).toBe('');
    });

    it('the bar has it in a room that hides addresses, a private chat there too, and follows the room', async () => {
        r = await rig();
        let open: boolean = false;
        const ask = r.backend.request.bind(r.backend);
        vi.spyOn(r.backend, 'request').mockImplementation(((m: string, n: string, a: Record<string, never>) =>
            m !== 'muc' ? ask(m, n, a) : Promise.resolve(n === 'room_info' ? { fetched: true, non_anonymous: open } : n === 'my_nick' ? 'ann' : null)) as never);
        const rooms = new ForwardRooms(r.store);
        const told = vi.fn();
        rooms.subscribe(told);
        const line = (chat = `${ROOM}?join`) => rooms.line(r!.acc, chat, [{ name: 'Alice' }]);
        // Not before the room was heard.
        expect(line()).toBe('');
        await until(() => told.mock.calls.length > 0);
        expect([line(), line(`${ROOM}/Kalev`), line(PAVEL)]).toEqual(['Shown as Alice', 'Shown as Alice', '']);
        open = true;
        r.transport.event('muc', 'RoomInfo', { acc: r.acc, jid: ROOM, info: { fetched: true, non_anonymous: true } });
        await flush();
        expect(line()).toBe('');
    });
});
