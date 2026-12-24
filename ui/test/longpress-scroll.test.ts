// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/message-row.js';
import '../src/views/avatar.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { OWN_SCROLL_MS } from '../src/views/touch-press.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { soon } from './timing.js';

/*
 * A long press is a finger at rest, never one scrolling the chat (the tester,
 * rc6 on a OnePlus Nord 3, with a video: scrolling, the message menu opened
 * now and then though her finger never stayed). The video: a flick, the feed
 * coasting on, the next touch landing while it still moves -- the touch that
 * stops the coasting -- and resting there about 0.65 s while she aims the
 * next flick: the menu. So a touch that lands on a moving feed is no press,
 * nor one the feed scrolls under, nor one that travels past the slop; and
 * the engine's own contextmenu after such a touch opens nothing either.
 */

const PAVEL = 'pavel@another.im';
/*
 * On a clock of the test's own, one for the whole file (touch-press.ts keeps
 * when the last finger lifted): a gesture is its times, and on a loaded
 * machine a frame's 16 ms took longer than the 150 that end the coasting.
 */
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function page() {
    const p = await soon(opened());
    // The chat's own scroll to its newest message is over: the scrolls from here on are the finger's.
    await wait(OWN_SCROLL_MS);
    return p;
}

async function opened() {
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
    const rows = [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')].filter((r) => r.message && !r.message.retracted);
    await Promise.all(rows.map((r) => r.updateComplete));
    const bubble = rows[1]!.shadowRoot!.querySelector<HTMLElement>('.bubble')!;
    const feed = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    let opened = 0;
    let was = false;
    const offUi = store.ui.subscribe(() => {
        const now = !!store.ui.state.menu;
        if (now && !was) opened++;
        was = now;
    });
    const at = { x: 160, y: 300 };
    const pointer = (type: string, dx = 0, dy = 0) =>
        bubble.dispatchEvent(
            new PointerEvent(type, {
                pointerType: 'touch',
                pointerId: 9,
                isPrimary: true,
                clientX: at.x + dx,
                clientY: at.y + dy,
                movementX: 0,
                movementY: 0,
                bubbles: true,
                composed: true,
                cancelable: true,
            }),
        );
    /** One frame of the feed moving: the engine's scroll event on the scroller (it does not bubble). */
    const scroll = () => {
        feed.scrollTop += 30;
        feed.dispatchEvent(new Event('scroll'));
    };
    /** The engine's own long press where the finger is (or was). */
    const contextmenu = () => {
        const e = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: at.x, clientY: at.y });
        bubble.dispatchEvent(e);
        return e;
    };
    const done = async () => {
        offUi();
        off();
        view.remove();
        overlays.remove();
        await backend.stop();
    };
    /** A scroller of the page that does not hold the row (a sheet's list, say). */
    const elsewhere = () => {
        const other = document.createElement('div');
        document.body.append(other);
        other.dispatchEvent(new Event('scroll'));
    };
    /** A mouse's right click on the bubble, as the engines send it. */
    const rightClick = () => {
        const e = new PointerEvent('contextmenu', { pointerType: 'mouse', bubbles: true, composed: true, cancelable: true, clientX: at.x, clientY: at.y });
        bubble.dispatchEvent(e);
        return e;
    };
    return { store, view, feed, pointer, scroll, contextmenu, elsewhere, rightClick, opened: () => opened, done };
}

/** The feed coasting after a flick: a scroll event a frame for `ms`. */
async function coast(p: { scroll: () => void }, ms: number) {
    for (let t = 0; t < ms; t += 16) {
        p.scroll();
        await wait(16);
    }
}

describe('scrolling a chat is never a long press on a message', () => {
    beforeAll(() => void vi.useFakeTimers());
    afterAll(() => void vi.useRealTimers());
    afterEach(() => document.body.replaceChildren());

    it('a flick: down, past the slop in small steps, the feed scrolling, up after the timer: no menu', async () => {
        const p = await page();
        p.pointer('pointerdown');
        // Steps of 3 px: none on its own a jump, together well past the slop.
        for (let dy = 3; dy <= 30; dy += 3) {
            p.pointer('pointermove', 0, -dy);
            p.scroll();
            await wait(16);
        }
        await wait(600);
        p.pointer('pointerup', 0, -30);
        expect(p.store.ui.state.menu).toBeNull();
        expect(p.opened()).toBe(0);
        await soon(p.done());
    });

    it('the feed scrolling under a finger that sends no move (the engine took the pan): no menu', async () => {
        const p = await page();
        p.pointer('pointerdown');
        await coast(p, 120);
        await wait(550);
        expect(p.store.ui.state.menu).toBeNull();
        p.pointer('pointerup');
        expect(p.opened()).toBe(0);
        await soon(p.done());
    });

    it('a touch that lands on the coasting feed and rests (the video): no menu, nor from the engine', async () => {
        const p = await page();
        // A flick let go of (the engine took it for a pan), the feed coasting on.
        p.pointer('pointerdown');
        p.pointer('pointermove', 0, -40);
        p.pointer('pointercancel', 0, -40);
        await coast(p, 200);
        // The finger catches the feed: the coasting stops right there.
        p.pointer('pointerdown');
        await wait(650);
        expect(p.store.ui.state.menu).toBeNull();
        // The engine's own long press of that touch opens nothing either.
        expect(p.contextmenu().defaultPrevented).toBe(true);
        expect(p.store.ui.state.menu).toBeNull();
        p.pointer('pointerup');
        expect(p.opened()).toBe(0);
        await soon(p.done());
    });

    it('a small drift, the feed coasting on after the lift: no menu, and the late contextmenu is swallowed', async () => {
        const p = await page();
        p.pointer('pointerdown');
        p.pointer('pointermove', 0, -4);
        await wait(100);
        p.pointer('pointermove', 0, -6);
        p.pointer('pointerup', 0, -6);
        await coast(p, 300);
        expect(p.contextmenu().defaultPrevented).toBe(true);
        await wait(300);
        expect(p.store.ui.state.menu).toBeNull();
        expect(p.opened()).toBe(0);
        await soon(p.done());
    });

    // RVL-10: an upward or downward move past the slop, the swipe not yet
    // decided, on a feed too short to scroll (no scroll event follows): the
    // touch scrolled all the same, and the engine's late contextmenu is
    // swallowed.
    it('a vertical move past the slop on a feed that cannot scroll, then the late contextmenu: no menu', async () => {
        const p = await page();
        p.pointer('pointerdown');
        p.pointer('pointermove', 0, -30);
        p.pointer('pointerup', 0, -30);
        expect(p.contextmenu().defaultPrevented).toBe(true);
        await wait(550);
        expect(p.store.ui.state.menu).toBeNull();
        expect(p.opened()).toBe(0);
        await soon(p.done());
    });

    it('a pointercancel (the engine took the touch for a pan) and then its contextmenu: no menu', async () => {
        const p = await page();
        p.pointer('pointerdown');
        await wait(50);
        p.pointer('pointercancel');
        await coast(p, 100);
        expect(p.contextmenu().defaultPrevented).toBe(true);
        await wait(500);
        expect(p.store.ui.state.menu).toBeNull();
        expect(p.opened()).toBe(0);
        await soon(p.done());
    });

    it('a finger that rests, the feed long still: the menu opens at 500 ms, once', async () => {
        const p = await page();
        // A scroll well before the touch is over: the feed has stopped.
        await coast(p, 100);
        await wait(250);
        p.pointer('pointerdown');
        // A wobble within the slop is still a rest.
        p.pointer('pointermove', 2, 3);
        await wait(420);
        expect(p.store.ui.state.menu).toBeNull();
        await wait(140);
        expect(p.store.ui.state.menu).toBeTruthy();
        p.pointer('pointerup', 2, 3);
        expect(p.opened()).toBe(1);
        await soon(p.done());
    });

    // RVL-1: with the keyboard up, the engine's own long press (Android's
    // ViewConfiguration, 400 ms) lets go of the field; the keyboard goes,
    // the WebView grows and the pinned feed is put back: a scroll under a
    // finger that rests. The engine has said the finger rested, so that
    // scroll no longer stands the press down.
    it("the engine's contextmenu on a resting finger, then the feed moving as the keyboard goes: the menu opens", async () => {
        const p = await page();
        p.pointer('pointerdown');
        await wait(400);
        expect(p.contextmenu().defaultPrevented).toBe(true);
        expect(p.store.ui.state.menu).toBeNull();
        await wait(50);
        p.scroll();
        await wait(110);
        expect(p.store.ui.state.menu).toBeTruthy();
        p.pointer('pointerup');
        expect(p.opened()).toBe(1);
        await soon(p.done());
    });

    it('a scroller that does not hold the row moving meanwhile: the menu still opens', async () => {
        const p = await page();
        p.pointer('pointerdown');
        await wait(100);
        p.elsewhere();
        await wait(460);
        expect(p.store.ui.state.menu).toBeTruthy();
        p.pointer('pointerup');
        expect(p.opened()).toBe(1);
        await soon(p.done());
    });

    it('a scroll of the app\'s own (no finger for seconds) right before a finger rests: the menu opens', async () => {
        const p = await page();
        // Seconds since any finger lifted: the feed following the newest message, say.
        const real = performance.now.bind(performance);
        const later = vi.spyOn(performance, 'now').mockImplementation(() => real() + 5000);
        try {
            p.scroll();
            p.pointer('pointerdown');
            await wait(560);
            expect(p.store.ui.state.menu).toBeTruthy();
            p.pointer('pointerup');
            expect(p.opened()).toBe(1);
        } finally {
            later.mockRestore();
        }
        await soon(p.done());
    });

    it("a mouse's right click right after a wheel's scroll is the menu as ever", async () => {
        const p = await page();
        await coast(p, 50);
        p.rightClick();
        expect(p.store.ui.state.menu).toBeTruthy();
        expect(p.opened()).toBe(1);
        await soon(p.done());
    });

    // RVL-2: with `touch-action: pan-y` the engine sends pointercancel when
    // the pan STARTS, so a long drag and its coasting may run on for more
    // than FLING_MS after the last pointer event. A scroll that continues a
    // finger's scroll (within MOMENTUM_MS of the last one) is the finger's,
    // however long ago its pointercancel was.
    it('a pan whose coasting lasts past 3 s since its pointercancel: the catch touch on the still moving feed is no press', async () => {
        const p = await page();
        const real = performance.now.bind(performance);
        let skew = 0;
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => real() + skew);
        try {
            p.pointer('pointerdown');
            p.pointer('pointermove', 0, -40);
            p.pointer('pointercancel', 0, -40);
            // The drag and the fling's coasting: a frame each 16 ms for 3.3 s (the clock skewed, the test short).
            for (let i = 0; i < 20; i++) {
                p.scroll();
                skew += 16;
                await wait(1);
            }
            for (let i = 0; i < 190; i++) {
                skew += 16;
                p.scroll();
            }
            await coast(p, 60);
            p.pointer('pointerdown');
            await wait(650);
            expect(p.store.ui.state.menu).toBeNull();
            expect(p.contextmenu().defaultPrevented).toBe(true);
            expect(p.store.ui.state.menu).toBeNull();
            p.pointer('pointerup');
            expect(p.opened()).toBe(0);
        } finally {
            clock.mockRestore();
        }
        await soon(p.done());
    });

    it('the coasting over (no scroll for 150 ms), seconds after the pan: a scroll of the app\'s own does not stand a later press down', async () => {
        const p = await page();
        const real = performance.now.bind(performance);
        let skew = 0;
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => real() + skew);
        try {
            p.pointer('pointerdown');
            p.pointer('pointercancel', 0, -40);
            for (let i = 0; i < 220; i++) {
                skew += 16;
                p.scroll();
            }
            // The feed stopped; 200 ms later the app moves it (a jump): not the finger's.
            skew += 200;
            p.scroll();
            p.pointer('pointerdown');
            await wait(560);
            expect(p.store.ui.state.menu).toBeTruthy();
            p.pointer('pointerup');
            expect(p.opened()).toBe(1);
        } finally {
            clock.mockRestore();
        }
        await soon(p.done());
    });

    // RVL-3: the feed following a new message while a finger rests on a row
    // is the app's own scroll: the press under way still opens its menu.
    it('a new message landing while a finger rests, the feed following it: the menu opens', async () => {
        const p = await page();
        p.pointer('pointerdown');
        await wait(150);
        const last = p.store.state.messages[p.store.state.messages.length - 1]!;
        p.view.messages = [...p.store.state.messages, { ...last, id: 'rvl3-new', server_id: 'rvl3-new', timestamp: last.timestamp + 1000, is_outgoing: false, content: { type: 'text', body: 'new' } }];
        await soon(p.view.updateComplete);
        // The engine's scroll event for the feed's follow, a frame later.
        await wait(16);
        p.feed.dispatchEvent(new Event('scroll'));
        await wait(400);
        expect(p.store.ui.state.menu).toBeTruthy();
        p.pointer('pointerup');
        expect(p.opened()).toBe(1);
        await soon(p.done());
    });

    it('the feed following a new message, then a touch landing on a feed a finger set coasting: still no press', async () => {
        const p = await page();
        p.pointer('pointerdown');
        p.pointer('pointercancel', 0, -40);
        await coast(p, 100);
        const last = p.store.state.messages[p.store.state.messages.length - 1]!;
        p.view.messages = [...p.store.state.messages, { ...last, id: 'rvl3-new2', server_id: 'rvl3-new2', timestamp: last.timestamp + 1000, is_outgoing: false, content: { type: 'text', body: 'new' } }];
        await soon(p.view.updateComplete);
        await coast(p, 60);
        p.pointer('pointerdown');
        await wait(600);
        expect(p.store.ui.state.menu).toBeNull();
        p.pointer('pointerup');
        expect(p.opened()).toBe(0);
        await soon(p.done());
    });
});
