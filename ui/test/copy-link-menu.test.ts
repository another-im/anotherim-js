// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { keyOf } from '../src/protocol/message-key.js';
import { CHATS, HISTORY, attachment } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { Selection } from '../src/state/selection.js';
import { DragSelect } from '../src/views/drag-select.js';
import { menuItems } from '../src/views/menus.js';
import { linkToCopy, messageLinks } from '../src/views/chat-actions.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The user, 2026-11-18: "we need Copy link in messages with a link -- a Copy
 * link button right after Copy, and it copies only the URL in the message,
 * not the whole message". The link pressed when the menu was opened on one,
 * else the first; none on a message that links nothing.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
});

async function seeded(chats: ChatEntry[] = CHATS) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', [] as never);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    return { store };
}

function text(body: string, over: Partial<Message> = {}): Message {
    return { ...HISTORY[PAVEL]![0]!, timestamp: 42, retracted: false, content: { type: 'text', body }, ...over } as Message;
}

const items = (store: Store, m: Message, link?: string) =>
    menuItems('message', { acc: ACC, chat: CHATS.find((c) => c.jid === PAVEL)!, message: m, ...(link ? { link } : {}) }, store);

const labels = (store: Store, m: Message, link?: string) => items(store, m, link).map((i) => i.label);

describe('Copy link on the message menu', () => {
    it('is offered right after Copy on a message with a link, and copies the link alone', async () => {
        const { store } = await seeded();
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        const m = text('и если ты написал http://ya.ru то вот');
        const l = labels(store, m);
        expect(l).toContain('Copy link');
        expect(l.indexOf('Copy link')).toBe(l.indexOf('Copy text') + 1);
        items(store, m).find((i) => i.label === 'Copy link')!.run!();
        expect(copy).toHaveBeenCalledWith('http://ya.ru', 'Link copied');
    });

    it('copies the link the menu was opened on, else the first one', async () => {
        const { store } = await seeded();
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        const m = text('first https://a.example/x, then www.b.example and mailto:c@d.example');
        items(store, m).find((i) => i.label === 'Copy link')!.run!();
        expect(copy).toHaveBeenLastCalledWith('https://a.example/x', 'Link copied');
        // The pressed <a>'s href: www. is linked as https, copied as written.
        items(store, m, 'https://www.b.example/').find((i) => i.label === 'Copy link')!.run!();
        expect(copy).toHaveBeenLastCalledWith('www.b.example', 'Link copied');
        items(store, m, 'mailto:c@d.example').find((i) => i.label === 'Copy link')!.run!();
        expect(copy).toHaveBeenLastCalledWith('mailto:c@d.example', 'Link copied');
        // A pressed address that is not one of the message's: the first.
        items(store, m, 'https://elsewhere.example/').find((i) => i.label === 'Copy link')!.run!();
        expect(copy).toHaveBeenLastCalledWith('https://a.example/x', 'Link copied');
    });

    it('is not offered without a link, on a retracted or unreadable row, or on a file without one in its caption', async () => {
        const { store } = await seeded();
        const has = (m: Message) => labels(store, m).includes('Copy link');
        expect(has(text('no address here, just words.'))).toBe(false);
        expect(has(text('see https://x.example', { retracted: true }))).toBe(false);
        expect(has(text('', { content: { type: 'unreadable' } } as Partial<Message>))).toBe(false);
        // A code span is no link (linkify.ts bodyLinks).
        expect(has(text('run `curl https://x.example`'))).toBe(false);
        const file = (caption: string) =>
            text('', { content: { type: 'media', caption, attachments: [attachment({ url: 'https://up.example/a.pdf', type: 'file', name: 'a.pdf' })] } } as Partial<Message>);
        expect(has(file(''))).toBe(false);
        expect(has(file('the deck: https://slides.example/q4'))).toBe(true);
    });

    it('takes xmpp: links and a hidden link (https://ns.another.im/spans/0) by its address', () => {
        expect(messageLinks(text('join xmpp:tacky@conference.another.im?join')).map((l) => l.text)).toEqual(['xmpp:tacky@conference.another.im?join']);
        const hidden = text('read this please', { spans: [{ kind: 'link', begin: 5, end: 9, href: 'https://hidden.example/p' }] } as Partial<Message>);
        expect(linkToCopy(hidden)).toBe('https://hidden.example/p');
    });
});

describe('the pressed link reaches the menu', () => {
    async function draw(m: Message): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }
    const linkOf = (el: AimMessageRow) => el.shadowRoot!.querySelector<HTMLAnchorElement>('.body a.link')!;

    it('a right-click on a link says which, one beside it says none', async () => {
        const el = await draw(text('see https://a.example/x now'));
        const got: unknown[] = [];
        el.addEventListener('message-menu', (e) => got.push((e as CustomEvent).detail));
        linkOf(el).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 6 }));
        el.shadowRoot!.querySelector('.body')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        expect(got[0]).toMatchObject({ link: 'https://a.example/x' });
        expect(got[1]).not.toHaveProperty('link');
    });

    // The phone's action sheet: a finger's long press on a link.
    it('a long press on a link carries it in message-press and on to the chat view’s menu', async () => {
        vi.useFakeTimers();
        const m = text('see https://a.example/x now');
        const el = await draw(m);
        const presses: Array<{ link?: string }> = [];
        el.addEventListener('message-press', (e) => presses.push((e as CustomEvent).detail));
        linkOf(el).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerType: 'touch', pointerId: 3, clientX: 30, clientY: 40 }));
        vi.advanceTimersByTime(1000);
        expect(presses[0]).toMatchObject({ link: 'https://a.example/x' });
        // drag-select.ts takes the press and opens the menu with the link.
        const menus: unknown[][] = [];
        const ds = new DragSelect({
            scroller: null,
            messages: [m],
            selection: new Selection({ state: { openChat: '' }, subscribe: () => () => {} } as unknown as Store),
            openMenu: (...a) => menus.push(a),
            sweeping: () => {},
        });
        ds.press(new CustomEvent('message-press', { detail: { key: keyOf(m), x: 1, y: 2, pointerId: 3, link: 'https://a.example/x' }, cancelable: true }));
        expect(menus).toEqual([[keyOf(m), 1, 2, 'https://a.example/x', { file: undefined, text: undefined }]]);
    });
});
