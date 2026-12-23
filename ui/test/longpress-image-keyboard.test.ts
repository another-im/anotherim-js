// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import type { Message, Transfer } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { readers } from '../src/state/readers.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { viewsLater } from '../src/views/room-views.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';
import '../src/views/thread-pane.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/message-row.js';
import '../src/views/avatar.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * Two long presses on Android that opened no menu (the owner, 2026-12-21):
 *
 * 1. On a bubble that is one picture and nothing else. The WebView starts a
 *    touch drag of an <img> at its long press (Chromium's
 *    TouchDragAndContextMenu) and cancels the pointer when the drag begins:
 *    the row took that for a pan, stood its press down and swallowed the
 *    engine's contextmenu. The engine is modelled here as it behaves: the
 *    dragstart, and the pointercancel only when no one cancelled it.
 * 2. With the keyboard up: the engine's long press lets go of the field, the
 *    keyboard goes, the WebView grows, and the feed kept at its newest carries
 *    the bubble down before the menu opens. The menu opens at the bubble's new
 *    place, once, and keeps to the bubble as the page goes on settling.
 */

const PAVEL = 'pavel@another.im';
const URL_A = 'https://x/a.jpg';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

afterEach(() => document.body.replaceChildren());

function photo(): Message {
    return {
        timestamp: 1_000_000,
        id: 'photo-1',
        jid: PAVEL,
        from_jid: PAVEL,
        is_outgoing: false,
        body: '',
        content: { type: 'media', caption: '', attachments: [attachment({ type: 'image', url: URL_A, name: 'a.jpg', mime: 'image/jpeg', size: 2048 })] },
    } as unknown as Message;
}

const here: Transfer = { state: 'done', loaded: 9, total: 9, src: 'blob:a', width: 640, height: 480, error: '' };

async function pictureRow() {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = photo();
    el.transfers = { [URL_A]: here };
    document.body.append(el);
    await el.updateComplete;
    const img = el.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!;
    const menus: Array<{ x: number; y: number }> = [];
    const opens: string[] = [];
    el.addEventListener('message-menu', (e) => menus.push((e as CustomEvent<{ x: number; y: number }>).detail));
    el.addEventListener('open-attachment', (e) => opens.push((e as CustomEvent<{ url: string }>).detail.url));
    const at = { x: 120, y: 200 };
    const pointer = (type: string, pointerType = 'touch') =>
        img.dispatchEvent(new PointerEvent(type, { pointerType, pointerId: 5, isPrimary: true, clientX: at.x, clientY: at.y, bubbles: true, composed: true, cancelable: true }));
    /** The engine's long press on the picture: a touch drag begins unless its dragstart is cancelled, then the contextmenu. */
    const engineLongPress = () => {
        const drag = new Event('dragstart', { bubbles: true, composed: true, cancelable: true });
        img.dispatchEvent(drag);
        if (!drag.defaultPrevented) pointer('pointercancel');
        img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: at.x, clientY: at.y }));
        return drag.defaultPrevented;
    };
    return { el, img, menus, opens, pointer, engineLongPress };
}

describe('a long press on a bubble of one picture', () => {
    it('opens the message menu, once: the engine drags no picture out from under the finger', async () => {
        const p = await pictureRow();
        expect(p.el.shadowRoot!.querySelector('.bubble--media')).toBeTruthy();
        p.pointer('pointerdown');
        await wait(400);
        expect(p.engineLongPress()).toBe(true);
        await wait(150);
        expect(p.menus).toHaveLength(1);
        p.pointer('pointerup');
        expect(p.menus).toHaveLength(1);
        expect(p.opens).toEqual([]);
    });

    it('a tap on it still opens the viewer', async () => {
        const p = await pictureRow();
        p.pointer('pointerdown');
        await wait(80);
        p.pointer('pointerup');
        p.img.click();
        expect(p.opens).toEqual([URL_A]);
        await wait(500);
        expect(p.menus).toHaveLength(0);
    });

    it("a mouse's drag of the picture is left to the engine", async () => {
        const p = await pictureRow();
        p.pointer('pointerdown', 'mouse');
        const drag = new Event('dragstart', { bubbles: true, composed: true, cancelable: true });
        p.img.dispatchEvent(drag);
        expect(drag.defaultPrevented).toBe(false);
        p.pointer('pointerup', 'mouse');
    });
});

/** `incoming`: pressed on a message of theirs, which no readers' row heads in a 1:1 chat. */
async function chatPage(incoming = false) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
    };
    view.store = store;
    draw();
    const off = store.subscribe(draw);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.append(view, overlays);
    await view.updateComplete;
    await overlays.updateComplete;
    const rows = [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')].filter((r) => r.message && !r.message.retracted && !(incoming && r.message.is_outgoing));
    await Promise.all(rows.map((r) => r.updateComplete));
    const bubble = rows[1]!.shadowRoot!.querySelector<HTMLElement>('.bubble')!;
    // Where the bubble is drawn: the page lays nothing out here, so the test moves it.
    const box = { left: 40, top: 280, width: 220, height: 60 };
    bubble.getBoundingClientRect = () => new DOMRect(box.left, box.top, box.width, box.height);
    const feed = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    let opened = 0;
    let was = false;
    const offUi = store.ui.subscribe(() => {
        const now = !!store.ui.state.menu;
        if (now && !was) opened++;
        was = now;
    });
    const at = { x: 160, y: 300 };
    const pointer = (type: string) =>
        bubble.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 9, isPrimary: true, clientX: at.x, clientY: at.y, bubbles: true, composed: true, cancelable: true }));
    const contextmenu = () => {
        const e = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: at.x, clientY: at.y });
        bubble.dispatchEvent(e);
        return e;
    };
    /** The keyboard going by `dy`: the WebView grows, the feed kept at its newest carries the bubble down. */
    const keyboardGoes = (dy: number) => {
        box.top += dy;
        feed.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('resize'));
    };
    /** The feed scrolled by a live message: the bubble with it, the page's size as it was. */
    const feedScrolls = (dy: number) => {
        box.top += dy;
        feed.dispatchEvent(new Event('scroll'));
    };
    const done = async () => {
        offUi();
        off();
        view.remove();
        overlays.remove();
        await backend.stop();
    };
    return { store, view, pointer, contextmenu, keyboardGoes, feedScrolls, opened: () => opened, done };
}

describe('a long press with the keyboard up', () => {
    // A phone: a resize of the height alone (the keyboard) closes no menu there (overlays.ts `#onResize`).
    beforeEach(() => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', media: q, addEventListener() {}, removeEventListener() {} }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it('opens the menu once, at the bubble where the keyboard going carried it, and keeps it there', async () => {
        const p = await chatPage();
        const field = document.createElement('textarea');
        document.body.append(field);
        field.focus();
        p.pointer('pointerdown');
        await wait(400);
        // The engine's long press: the field lets go (the keyboard starts to go).
        expect(p.contextmenu().defaultPrevented).toBe(true);
        expect(document.activeElement).not.toBe(field);
        await wait(30);
        p.keyboardGoes(180);
        await wait(110);
        const m = p.store.ui.state.menu;
        expect(m).toBeTruthy();
        // The point pressed, on the bubble's new place.
        expect([m!.x, m!.y]).toEqual([160, 480]);
        // The page settles a little more (the feed following, the last of the inset): the menu keeps up.
        p.keyboardGoes(20);
        await frame();
        await frame();
        expect(p.store.ui.state.menu).toBeTruthy();
        expect(p.store.ui.state.menu!.y).toBe(500);
        // The lift neither closes it nor opens another.
        p.pointer('pointerup');
        await wait(50);
        expect(p.store.ui.state.menu).toBeTruthy();
        expect(p.opened()).toBe(1);
        // The reader's first press ends the following: the menu is theirs now.
        window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
        p.keyboardGoes(50);
        await frame();
        await frame();
        expect(p.store.ui.state.menu?.y ?? 500).toBe(500);
        await p.done();
    });

    it('the menu opened before the keyboard went follows the bubble down', async () => {
        const p = await chatPage();
        p.pointer('pointerdown');
        await wait(550);
        expect(p.store.ui.state.menu?.y).toBe(300);
        const items = p.store.ui.state.menu!.items;
        p.keyboardGoes(240);
        await frame();
        await frame();
        expect(p.store.ui.state.menu?.y).toBe(540);
        // The same menu, moved: its items (and so its focus) kept.
        expect(p.store.ui.state.menu!.items).toBe(items);
        p.pointer('pointerup');
        expect(p.opened()).toBe(1);
        await p.done();
    });

    it('a live message that scrolls the feed once the page has settled moves no menu', async () => {
        const p = await chatPage();
        p.pointer('pointerdown');
        await wait(550);
        p.pointer('pointerup');
        p.keyboardGoes(180);
        await frame();
        await frame();
        expect(p.store.ui.state.menu?.y).toBe(480);
        await wait(1100);
        p.feedScrolls(-60);
        await frame();
        await frame();
        expect(p.store.ui.state.menu?.y).toBe(480);
        await p.done();
    });

    it('with a mouse the menu stays where it was opened', async () => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
        const p = await chatPage();
        p.contextmenu();
        expect(p.store.ui.state.menu?.y).toBe(300);
        p.feedScrolls(-60);
        await frame();
        await frame();
        expect(p.store.ui.state.menu?.y).toBe(300);
        await p.done();
    });

    it("the readers' row coming late still heads a menu that moved, which goes on following", async () => {
        const p = await chatPage(true);
        p.pointer('pointerdown');
        await wait(550);
        expect(p.store.ui.state.menu!.head).toBeUndefined();
        const r = readers(p.store);
        let loaded = () => {};
        vi.spyOn(r, 'counting').mockReturnValue(true);
        vi.spyOn(r, 'known').mockReturnValue(false);
        vi.spyOn(r, 'load').mockReturnValue(new Promise<void>((done) => (loaded = done)) as never);
        const own = { ...photo(), is_outgoing: true, server_status: '', remote_status: 'read' } as Message;
        viewsLater(p.store, p.store.state.activeAccount, { jid: PAVEL, groupchat: false, name: 'Pavel' }, own);
        p.keyboardGoes(180);
        await frame();
        await frame();
        expect(p.store.ui.state.menu?.y).toBe(480);
        loaded();
        await wait(0);
        expect(p.store.ui.state.menu?.head?.label).toBe('1 view');
        expect(p.store.ui.state.menu?.y).toBe(480);
        p.keyboardGoes(20);
        await frame();
        await frame();
        expect(p.store.ui.state.menu?.y).toBe(500);
        await p.done();
    });

    it("the thread pane's menu follows its message as the chat's does", async () => {
        const p = await chatPage();
        p.view.remove();
        p.store.settings.set(USE_THREADS, '1');
        const mira = 'mira@example.org';
        await p.store.openChat(mira);
        const th = threads(p.store);
        await th.open(HISTORY[mira]!.find((m) => m.own_id === 'oid-mallard')!);
        const pane = document.createElement('aim-thread-pane') as AimThreadPane;
        pane.store = p.store;
        document.body.append(pane);
        await vi.waitFor(() => expect(pane.shadowRoot!.querySelector('aim-message-row')?.shadowRoot?.querySelector('.bubble')).toBeTruthy());
        const bubble = pane.shadowRoot!.querySelector('aim-message-row')!.shadowRoot!.querySelector<HTMLElement>('.bubble')!;
        let top = 280;
        bubble.getBoundingClientRect = () => new DOMRect(40, top, 220, 60);
        bubble.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 9, isPrimary: true, clientX: 160, clientY: 300, bubbles: true, composed: true, cancelable: true }));
        await wait(550);
        expect(p.store.ui.state.menu?.y).toBe(300);
        top += 180;
        window.dispatchEvent(new Event('resize'));
        await frame();
        await frame();
        expect(p.store.ui.state.menu?.y).toBe(480);
        pane.remove();
        await p.done();
    });
});
