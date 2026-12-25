// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { sendOptions } from '../src/protocol/api.js';
import { render } from 'lit';
import { drafts } from '../src/state/drafts.js';
import { photoOut, toClean } from '../src/state/photo-out.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { threads } from '../src/state/threads.js';
import { threadComposer } from '../src/views/thread-pane.js';
import { phoneJpeg } from './photo-files.js';
import { Store } from '../src/state/store.js';
import { isService, type Message } from '../src/protocol/model.js';
import { serviceText } from '../src/views/rows/service-row.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import '../src/views/sheet.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { AimComposer, LONG_PRESS_MS, type SendMenuDetail } from '../src/views/composer.js';
import { waitUntil } from './timing.js';

/*
 * Silent send (the user, 2026-10-26; libtacky 1.1.4's
 * https://ns.another.im/silent/0): the wire the sends carry, the Send
 * button's menu and the bell-off mark. Scheduled send is gone (2026-12-12).
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'tacky@conference.another.im';

/** A store on the mock with a chat open, every frame it sends kept. */
async function onMock(chat = PAVEL) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(chat);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    return { backend, store, frames };
}

/** Until `fn` holds, or the test's own timeout. */
async function until(fn: () => boolean) {
    await waitUntil(fn);
    expect(fn()).toBe(true);
}

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('the send options on the wire', () => {
    it('sends silent only when set', () => {
        expect(sendOptions({})).toEqual({});
        expect(sendOptions({ silent: false })).toEqual({});
        expect(sendOptions({ silent: true })).toEqual({ silent: 1 });
    });

    it('sends a message without sound: silent on the frame and on the row', async () => {
        const { backend, store, frames } = await onMock();
        drafts(store).setText(ACC, PAVEL, 'goodnight');
        drafts(store).send(ACC, PAVEL, [], { silent: true });
        expect(frames('message', 'send')).toEqual([{ acc: ACC, chat: PAVEL, body: 'goodnight', silent: 1 }]);
        await until(() => store.state.messages.some((m) => m.content?.body === 'goodnight'));
        expect(store.state.messages.find((m) => m.content?.body === 'goodnight')?.silent).toBe(true);
        await backend.stop();
    });

    it('sends a file and its caption, and an album, without sound (libtacky 1.1.5 captions)', async () => {
        const { backend, store, frames } = await onMock();
        const one = vi.spyOn(store, 'sendFile').mockImplementation(() => {});
        const many = vi.spyOn(store, 'sendAlbum').mockImplementation(() => {});
        const d = drafts(store);
        const a = new File(['a'], 'a.txt', { type: 'text/plain' });
        const b = new File(['b'], 'b.txt', { type: 'text/plain' });
        d.attach(ACC, PAVEL, [a]);
        d.setText(ACC, PAVEL, 'under it');
        d.send(ACC, PAVEL, [], { silent: true });
        expect(one).toHaveBeenCalledWith([a], { caption: 'under it', replyTo: '', mentions: [], silent: true });
        d.attach(ACC, PAVEL, [a, b]);
        d.setText(ACC, PAVEL, 'two');
        d.send(ACC, PAVEL, [], { silent: true });
        expect(many).toHaveBeenCalledWith([a, b], 'two', '', [], { silent: true });
        // The words go with the files, never as a message of their own.
        expect(frames('message', 'send')).toEqual([]);
        // And on the wire: send_file and send_album carry them.
        store.api.messageSendFile(ACC, PAVEL, { url: 'https://x/a.txt', name: 'a.txt', caption: 'under it', silent: true });
        store.api.messageSendAlbum(ACC, PAVEL, [{ url: 'https://x/a' }, { url: 'https://x/b' }], 'two', '', [], { silent: true });
        expect(frames('message', 'send_file').at(-1)).toMatchObject({ caption: 'under it', silent: 1 });
        expect(frames('message', 'send_album').at(-1)).toMatchObject({ caption: 'two', silent: 1 });
        await backend.stop();
    });

    it('leaves a plain send exactly as it was', async () => {
        const { backend, store, frames } = await onMock();
        drafts(store).setText(ACC, PAVEL, 'hi');
        drafts(store).send(ACC, PAVEL);
        expect(frames('message', 'send')).toEqual([{ acc: ACC, chat: PAVEL, body: 'hi' }]);
        await backend.stop();
    });
});

// -- the composer's Send menu ------------------------------------------------

async function composer(init: Partial<AimComposer> = {}): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, { sendMenu: true, ...init });
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function type(c: AimComposer, text: string) {
    const a = c.shadowRoot!.querySelector('textarea')!;
    a.value = text;
    a.dispatchEvent(new Event('input', { bubbles: true }));
}

const sendButton = (c: AimComposer) => c.shadowRoot!.querySelector<HTMLButtonElement>('button.send')!;
const down = (b: HTMLElement, button = 0) =>
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, cancelable: true, button, clientX: 300, clientY: 500 }));
const up = (b: HTMLElement) => b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, cancelable: true }));
const click = (b: HTMLElement) => b.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, detail: 1 }));

describe('the Send button menu', () => {
    it('opens on a held press, and its release sends nothing', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const c = await composer();
        type(c, 'hello');
        await c.updateComplete;
        const menus: SendMenuDetail[] = [];
        const composed: unknown[] = [];
        c.addEventListener('send-menu', (e) => menus.push((e as CustomEvent<SendMenuDetail>).detail));
        c.addEventListener('compose', (e) => composed.push((e as CustomEvent).detail));
        const b = sendButton(c);
        down(b);
        vi.advanceTimersByTime(LONG_PRESS_MS - 1);
        expect(menus).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(menus).toHaveLength(1);
        expect(menus[0]).toMatchObject({ x: 300, y: 500 });
        up(b);
        click(b);
        expect(composed).toEqual([]);
        // The menu's pick sends with its options.
        menus[0]!.send({ silent: true });
        expect(composed).toEqual([{ body: 'hello', mentions: [], silent: true }]);
    });

    it('a short tap is a send, no menu', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const c = await composer();
        type(c, 'hi');
        await c.updateComplete;
        const menus: unknown[] = [];
        c.addEventListener('send-menu', (e) => menus.push(e));
        const composed: unknown[] = [];
        c.addEventListener('compose', (e) => composed.push((e as CustomEvent).detail));
        const b = sendButton(c);
        down(b);
        vi.advanceTimersByTime(100);
        up(b);
        vi.advanceTimersByTime(LONG_PRESS_MS);
        // happy-dom submits the form on a click on its submit button.
        c.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(menus).toEqual([]);
        expect(composed).toEqual([{ body: 'hi', mentions: [] }]);
    });

    it('opens on a right click, its pick going along', async () => {
        const c = await composer();
        type(c, 'quietly');
        await c.updateComplete;
        const menus: SendMenuDetail[] = [];
        c.addEventListener('send-menu', (e) => menus.push((e as CustomEvent<SendMenuDetail>).detail));
        const composed: unknown[] = [];
        c.addEventListener('compose', (e) => composed.push((e as CustomEvent).detail));
        const ctx = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 10, clientY: 20 });
        sendButton(c).dispatchEvent(ctx);
        expect(ctx.defaultPrevented).toBe(true);
        expect(menus).toHaveLength(1);
        menus[0]!.send({ silent: true });
        expect(composed).toEqual([{ body: 'quietly', mentions: [], silent: true }]);
    });

    it('has no menu in an edit, without the host asking, or with nothing to send', async () => {
        const menus: unknown[] = [];
        const listen = (c: AimComposer) => c.addEventListener('send-menu', (e) => menus.push(e));
        const ctx = () => new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });

        const editing = await composer({ editing: true });
        listen(editing);
        type(editing, 'fix');
        await editing.updateComplete;
        sendButton(editing).dispatchEvent(ctx());

        const off = await composer({ sendMenu: false });
        listen(off);
        type(off, 'words');
        await off.updateComplete;
        sendButton(off).dispatchEvent(ctx());

        const empty = await composer();
        listen(empty);
        sendButton(empty).dispatchEvent(ctx());
        expect(menus).toEqual([]);
    });
});

// -- the chat page -----------------------------------------------------------

async function page(jid = PAVEL) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const composerEl = async () => {
        await view.updateComplete;
        const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        return c;
    };
    return { backend, store, view, composerEl };
}

describe('the chat page', () => {
    it('offers Send without sound and Send as spoiler for a contact, and sends without sound', async () => {
        const { backend, store, composerEl } = await page(PAVEL);
        const c = await composerEl();
        type(c, 'see you');
        await c.updateComplete;
        sendButton(c).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 6 }));
        const menu = store.ui.state.menu!;
        expect(menu.items.map((i) => [i.label, !!i.inactive])).toEqual([
            ['Send without sound', false],
            ['Send as spoiler…', false],
        ]);
        menu.items[0]!.run();
        await until(() => store.state.messages.some((m) => m.content?.body === 'see you'));
        expect(store.state.messages.find((m) => m.content?.body === 'see you')?.silent).toBe(true);
        await backend.stop();
    });

    it('offers "Send as a file" with a picture in the tray, in the chat and in a thread, and sends the original (#308)', async () => {
        const { backend, store, view, composerEl } = await page(MIRA);
        const picked = new File([phoneJpeg() as BlobPart], 'a.jpg', { type: 'image/jpeg' });
        const sent: Array<Record<string, unknown>> = [];
        const album = vi.spyOn(store, 'sendFile').mockImplementation((files, extra) => void sent.push({ files: [...files], ...extra }));
        const menu = (c: AimComposer) => {
            sendButton(c).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 6 }));
            return store.ui.state.menu!.items;
        };
        drafts(store).attach(store.state.activeAccount, MIRA, [new File(['x'], 'a.pdf', { type: 'application/pdf' })]);
        view.requestUpdate();
        expect(menu(await composerEl()).map((i) => i.label)).not.toContain('Send as a file');
        drafts(store).unattach(store.state.activeAccount, MIRA, drafts(store).get(store.state.activeAccount, MIRA).tray[0]!.id);
        drafts(store).attach(store.state.activeAccount, MIRA, [picked]);
        view.requestUpdate();
        const items = menu(await composerEl());
        expect(items.map((i) => i.label)).toEqual(['Send without sound', 'Send as a file', 'Send as spoiler…']);
        items[1]!.run();
        await until(() => sent.length === 1);
        const out = (sent[0]!.files as File[])[0]!;
        expect(out).not.toBe(picked);
        expect((await photoOut(out, toClean(out, true))).file).toBe(out);
        store.ui.closeMenu();

        store.settings.set(USE_THREADS, '1');
        threads(store).openPane('t-1', '', null);
        threads(store).attach([picked]);
        const host = document.createElement('div');
        document.body.append(host);
        render(threadComposer(store, {}), host);
        const c = host.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        const only = menu(c);
        expect(only.map((i) => i.label)).toEqual(['Send as a file']);
        only[0]!.run();
        await until(() => sent.length === 2);
        expect(sent[1]).toMatchObject({ thread: 't-1' });
        expect((sent[1]!.files as File[])[0]).not.toBe(picked);
        album.mockRestore();
        await backend.stop();
    });

    it('offers Send without sound in a room too', async () => {
        const { backend, store, composerEl } = await page(ROOM);
        const c = await composerEl();
        type(c, 'hi all');
        await c.updateComplete;
        sendButton(c).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        const items = store.ui.state.menu!.items;
        expect(items[0]).toMatchObject({ label: 'Send without sound' });
        expect(items[0]!.disabled).toBeFalsy();
        expect(items[0]!.inactive).toBeFalsy();
        await backend.stop();
    });

    it('draws the notice of cancelled scheduled messages as one centred line, one and many', () => {
        const row = (count: number): Message =>
            ({ timestamp: 1, from_jid: '', is_outgoing: false, content: { type: 'schedule_cancelled', count, body: 'x' } }) as unknown as Message;
        expect(isService(row(1))).toBe(true);
        expect(serviceText(row(1), '', false)).toBe('Scheduled message cancelled: it would have gone unencrypted');
        expect(serviceText(row(3), '', false)).toBe('3 scheduled messages cancelled: they would have gone unencrypted');
    });

    it('marks a silent message with a bell-off by its time', async () => {
        const { backend, view } = await page(MIRA);
        await until(() => [...view.shadowRoot!.querySelectorAll('aim-message-row')].some((r) => !!r.shadowRoot?.querySelector('.meta .silent')));
        const marked = [...view.shadowRoot!.querySelectorAll('aim-message-row')].filter((r) => !!r.shadowRoot?.querySelector('.meta .silent'));
        expect(marked).toHaveLength(1);
        expect(marked[0]!.shadowRoot!.querySelector('.meta .silent svg')!.getAttribute('data-icon')).toBe('notificationsOff');
        await backend.stop();
    });
});
