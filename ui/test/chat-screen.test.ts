// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appLock } from '../src/state/app-lock.js';
import { chatScreen } from '../src/state/chat-screen.js';
import { threads } from '../src/state/threads.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The chat on screen, told to libtacky (libtacky v1.0.0-alpha9's chats
 * show, hide and view): the open chat is shown while a chat view is on the
 * page and the page is in front and unlocked, hidden at once otherwise, and
 * a view reads it forward only, for the chat shown alone.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';

let visibility: DocumentVisibilityState = 'visible';
let focus: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { get: () => visibility, configurable: true });
    focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState;
    focus.mockRestore();
});

async function seeded() {
    const s = await seededStore({ [ACC]: [chatRow({ jid: PAVEL }), chatRow({ jid: MIRA })] });
    const screen = chatScreen(s.store);
    /** chats show/hide/view as [method, jid, timestamp?], in order. */
    const told = () =>
        s.transport.sent
            .filter((f) => f[0] === 'chats' && ['show', 'hide', 'view'].includes(f[1] as string))
            .map((f) => {
                const a = f[2] as { acc: string; jid: string; timestamp?: number };
                expect(a.acc).toBe(ACC);
                return a.timestamp === undefined ? [f[1], a.jid] : [f[1], a.jid, a.timestamp];
            });
    return { ...s, screen, told };
}

describe('the chat on screen', () => {
    it('shows the open chat once a chat view is on the page, and hides it when another opens or the view goes', async () => {
        const { store, screen, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        // No chat view yet: nothing is on screen.
        expect(told()).toEqual([]);
        const detach = screen.attach();
        expect(told()).toEqual([['show', PAVEL]]);
        expect(screen.showing(ACC, PAVEL)).toBe(true);
        // A second view of the same chat is membership, not a count.
        const second = screen.attach();
        second();
        expect(told()).toEqual([['show', PAVEL]]);
        void store.openChat(MIRA);
        await flush();
        expect(told()).toEqual([
            ['show', PAVEL],
            ['hide', PAVEL],
            ['show', MIRA],
        ]);
        store.closeChat();
        expect(told().at(-1)).toEqual(['hide', MIRA]);
        void store.openChat(PAVEL);
        await flush();
        expect(told().at(-1)).toEqual(['show', PAVEL]);
        detach();
        expect(told().at(-1)).toEqual(['hide', PAVEL]);
        expect(screen.shown).toBeNull();
    });

    it('hides the chat while the page is hidden, and shows it again on the way back', async () => {
        const { store, screen, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        visibility = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
        expect(told()).toEqual([
            ['show', PAVEL],
            ['hide', PAVEL],
        ]);
        visibility = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        expect(told().at(-1)).toEqual(['show', PAVEL]);
        detach();
    });

    it('hides the chat when the window is left for another, and a press in the page shows it again', async () => {
        const { store, screen, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        focus.mockReturnValue(false);
        window.dispatchEvent(new Event('blur'));
        expect(told()).toEqual([
            ['show', PAVEL],
            ['hide', PAVEL],
        ]);
        // WebKitGTK can say no focus in the window being clicked in.
        window.dispatchEvent(new PointerEvent('pointerdown'));
        expect(told().at(-1)).toEqual(['show', PAVEL]);
        detach();
    });

    it('hides the chat while the app is locked', async () => {
        const { store, screen, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        const locked = vi.spyOn(appLock(store), 'locked', 'get').mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        expect(told().at(-1)).toEqual(['hide', PAVEL]);
        locked.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
        expect(told().at(-1)).toEqual(['show', PAVEL]);
        locked.mockRestore();
        detach();
    });

    it('hides the chat while a media viewer or the media browser lies over it, and reads none of it meanwhile', async () => {
        // The user, 2026-10-24: "notifications are not working when viewing
        // pictures and receiving messages in same chat (should work so chat
        // should go 'unfocused')".
        const { store, screen, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        expect(told()).toEqual([['show', PAVEL]]);
        store.ui.open('media-viewer', {});
        expect(told().at(-1)).toEqual(['hide', PAVEL]);
        expect(screen.showing(ACC, PAVEL)).toBe(false);
        // A message arriving under the viewer is not read: no view goes out.
        screen.view(ACC, PAVEL, 5_000);
        expect(told().at(-1)).toEqual(['hide', PAVEL]);
        // The media browser covers it as well.
        store.ui.open('media-browser', {});
        store.ui.closeKind('media-viewer');
        expect(told().at(-1)).toEqual(['hide', PAVEL]);
        // Another sheet over the chat leaves it shown, as it always did.
        store.ui.closeKind('media-browser');
        expect(told().at(-1)).toEqual(['show', PAVEL]);
        store.ui.open('forward', {});
        expect(told().at(-1)).toEqual(['show', PAVEL]);
        // Shown again, the chat reads up to what is on screen.
        screen.view(ACC, PAVEL, 5_000);
        expect(told().at(-1)).toEqual(['view', PAVEL, 5_000]);
        detach();
    });

    it('views the chat shown only, forward only, and again from scratch once it is shown again', async () => {
        const { store, screen, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        screen.view(ACC, PAVEL, 200);
        screen.view(ACC, PAVEL, 200);
        screen.view(ACC, PAVEL, 100);
        screen.view(ACC, MIRA, 300);
        screen.view(ACC, PAVEL, 300);
        expect(told()).toEqual([
            ['show', PAVEL],
            ['view', PAVEL, 200],
            ['view', PAVEL, 300],
        ]);
        visibility = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
        // Hidden: nothing to view.
        screen.view(ACC, PAVEL, 400);
        visibility = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        // What a hidden chat held libtacky dropped: the same point goes again.
        screen.view(ACC, PAVEL, 300);
        expect(told().slice(3)).toEqual([
            ['hide', PAVEL],
            ['show', PAVEL],
            ['view', PAVEL, 300],
        ]);
        detach();
    });

    it('tells a chat view when the chat is shown, so it can say how far down it is', async () => {
        const { store, screen } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const heard = vi.fn();
        screen.subscribe(heard);
        const detach = screen.attach();
        expect(heard).toHaveBeenCalledTimes(1);
        detach();
        expect(heard).toHaveBeenCalledTimes(2);
    });

    it('shows the chat again when its account comes up, libtacky keeping it in memory', async () => {
        const { store, screen, transport, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        screen.view(ACC, PAVEL, 200);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        screen.view(ACC, PAVEL, 200);
        expect(told()).toEqual([
            ['show', PAVEL],
            ['view', PAVEL, 200],
            ['show', PAVEL],
            ['view', PAVEL, 200],
        ]);
        detach();
    });

    it("reads an open thread's newest row through the chat shown", async () => {
        const { store, screen, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        const th = threads(store);
        vi.spyOn(th, 'pane', 'get').mockReturnValue({ acc: ACC, jid: PAVEL } as never);
        vi.spyOn(th.history, 'state', 'get').mockReturnValue({ messages: [{ timestamp: 500 }] } as never);
        th.markRead();
        expect(told().at(-1)).toEqual(['view', PAVEL, 500]);
        detach();
    });
});
