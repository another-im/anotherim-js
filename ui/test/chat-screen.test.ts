// @vitest-environment happy-dom
import { localJson } from '../src/state/local.js';
import { BEGUN_KEY } from '../src/state/local-keys.js';
import { mux } from '../src/state/mux.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatScreen, VIEW_EVERY_MS, chatScreen } from '../src/state/chat-screen.js';
import { WindowAttention, type WindowAttentionShell } from '../src/state/window-attention.js';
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

/** A row as the view names it: its id (`r` and its stamp) and its stamp, which keeps the read point forward only. */
function row(timestamp: number): { id: string; timestamp: number } {
    return { id: `r${timestamp}`, timestamp };
}

async function seeded() {
    const s = await seededStore({ [ACC]: [chatRow({ jid: PAVEL }), chatRow({ jid: MIRA })] });
    const screen = chatScreen(s.store);
    /** chats show/hide/view as [method, jid, id or timestamp?], in order. */
    const told = () =>
        s.transport.sent
            .filter((f) => f[0] === 'chats' && ['show', 'hide', 'view'].includes(f[1] as string))
            .map((f) => {
                const a = f[2] as { acc: string; jid: string; id?: string; timestamp?: number };
                expect(a.acc).toBe(ACC);
                const at = a.id ?? a.timestamp;
                return at === undefined ? [f[1], a.jid] : [f[1], a.jid, at];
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

    it('marks a channel that started read as read once it is seen whole, not by one thread of it', async () => {
        const DEV = 'team.dev@mux.example?join';
        const s = await seededStore({ [ACC]: [chatRow({ jid: DEV, groupchat: true, mux_room: 'team@mux.example' })] });
        let scope: { thread: string } | null = { thread: 't1' };
        mux(s.store).begin(ACC, 'team@mux.example', 'team.dev@mux.example', 5);
        const screen = chatScreen(s.store);
        void s.store.openChat(DEV, ACC);
        await flush();
        // Drawn by its threads, one of them open.
        s.store.feature('room-threads', () => ({ readScope: () => scope }));
        screen.attach();
        screen.view(ACC, DEV, row(7));
        expect(s.transport.calls('message', 'mark_displayed')).toEqual([]);
        expect(Object.values(localJson(BEGUN_KEY) as object)).toEqual([5]);
        scope = null;
        screen.view(ACC, DEV, row(9));
        expect(s.transport.calls('message', 'mark_displayed').map(([a]) => [a.chat, a.id])).toEqual([[DEV, 'r9']]);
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

    it("keeps the chat shown while the focus is in the app's own Save dialog, and hides it when the dialog is gone and the focus elsewhere (review r12 L5)", async () => {
        const { store, told } = await seeded();
        let focusFn: (f: boolean) => void = () => undefined;
        const shell: WindowAttentionShell = {
            isMinimized: async () => false,
            isFocused: async () => true,
            onFocusChanged: (fn) => {
                focusFn = fn;
            },
            onResized: () => undefined,
        };
        const attention = new WindowAttention();
        attention.install(shell, document);
        await flush();
        const screen = new ChatScreen(store, window, document, attention);
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        expect(told()).toEqual([['show', PAVEL]]);
        // The Save dialog takes the focus; the page says it has none.
        const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        let close: () => void = () => undefined;
        const saving = attention.ownDialog(new Promise<void>((r) => (close = r)));
        focusFn(false);
        await flush();
        expect(screen.inFront()).toBe(true);
        expect(told()).toEqual([['show', PAVEL]]);
        // Gone, the focus not back (another app has it): hidden.
        close();
        await saving;
        await flush();
        expect(screen.inFront()).toBe(false);
        expect(told().at(-1)).toEqual(['hide', PAVEL]);
        hasFocus.mockRestore();
        detach();
    });

    it('hides the chat while the shell says the window is minimised or left, the page still saying visible and focused (interop #34 B8-2)', async () => {
        // WebKitGTK keeps a minimised window "visible" and its hasFocus()
        // may stay true: libtacky took the chat as looked at and put up no
        // notice for a message into it.
        const { store, told } = await seeded();
        let focusFn: (f: boolean) => void = () => undefined;
        let minimized = false;
        const shell: WindowAttentionShell = {
            isMinimized: async () => minimized,
            isFocused: async () => true,
            onFocusChanged: (fn) => {
                focusFn = fn;
            },
            onResized: () => undefined,
        };
        const attention = new WindowAttention();
        attention.install(shell);
        await flush();
        const screen = new ChatScreen(store, window, document, attention);
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        expect(told()).toEqual([['show', PAVEL]]);
        // Minimised: the focus goes with it.
        minimized = true;
        focusFn(false);
        await flush();
        expect(told()).toEqual([
            ['show', PAVEL],
            ['hide', PAVEL],
        ]);
        expect(screen.inFront()).toBe(false);
        // A press the page heard before does not keep it shown.
        window.dispatchEvent(new PointerEvent('pointerdown'));
        expect(told().at(-1)).toEqual(['hide', PAVEL]);
        // Brought back and focused: shown again.
        minimized = false;
        focusFn(true);
        await flush();
        expect(told().at(-1)).toEqual(['show', PAVEL]);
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
        screen.view(ACC, PAVEL, row(5_000));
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
        screen.view(ACC, PAVEL, row(5_000));
        expect(told().at(-1)).toEqual(['view', PAVEL, 'r5000']);
        detach();
    });

    it('views the chat shown only, forward only, and again from scratch once it is shown again', async () => {
        const { store, screen, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        vi.useFakeTimers();
        try {
            screen.view(ACC, PAVEL, row(200));
            screen.view(ACC, PAVEL, row(200));
            screen.view(ACC, PAVEL, row(100));
            screen.view(ACC, MIRA, row(300));
            screen.view(ACC, PAVEL, row(300));
            // The next one so soon after is held for the rest of VIEW_EVERY_MS.
            expect(told()).toEqual([
                ['show', PAVEL],
                ['view', PAVEL, 'r200'],
            ]);
            await vi.advanceTimersByTimeAsync(VIEW_EVERY_MS);
        } finally {
            vi.useRealTimers();
        }
        expect(told()).toEqual([
            ['show', PAVEL],
            ['view', PAVEL, 'r200'],
            ['view', PAVEL, 'r300'],
        ]);
        visibility = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
        // Hidden: nothing to view.
        screen.view(ACC, PAVEL, row(400));
        visibility = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        // What a hidden chat held libtacky dropped: the same point goes again.
        screen.view(ACC, PAVEL, row(300));
        expect(told().slice(3)).toEqual([
            ['hide', PAVEL],
            ['show', PAVEL],
            ['view', PAVEL, 'r300'],
        ]);
        detach();
    });

    it('reads down a backlog with one view at once and the newest at the end of the burst, not one per row (2026-12-17)', async () => {
        const { store, screen, told } = await seeded();
        void store.openChat(PAVEL);
        await flush();
        const detach = screen.attach();
        vi.useFakeTimers();
        try {
            for (let i = 1; i <= 94; i++) screen.view(ACC, PAVEL, row(i * 10));
            await vi.advanceTimersByTimeAsync(VIEW_EVERY_MS);
            expect(told()).toEqual([
                ['show', PAVEL],
                ['view', PAVEL, 'r10'],
                ['view', PAVEL, 'r940'],
            ]);
            // A view held when the chat goes is sent before the hide.
            screen.view(ACC, PAVEL, row(1000));
            screen.view(ACC, PAVEL, row(1010));
            detach();
            expect(told().slice(3)).toEqual([
                ['view', PAVEL, 'r1010'],
                ['hide', PAVEL],
            ]);
        } finally {
            vi.useRealTimers();
        }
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
        screen.view(ACC, PAVEL, row(200));
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        screen.view(ACC, PAVEL, row(200));
        expect(told()).toEqual([
            ['show', PAVEL],
            ['view', PAVEL, 'r200'],
            ['show', PAVEL],
            ['view', PAVEL, 'r200'],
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
        vi.spyOn(th.history, 'state', 'get').mockReturnValue({ messages: [{ id: 'r500', timestamp: 500 }] } as never);
        th.markRead();
        expect(told().at(-1)).toEqual(['view', PAVEL, 'r500']);
        detach();
    });
});
