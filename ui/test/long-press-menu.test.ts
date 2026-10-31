// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * A finger's long press on a message, the whole of it, as Chromium (the
 * Android WebView) sends it (the tester, 0.7.17 on a Galaxy S26: "a long
 * press on a message brings up the reactions, but they vanish abruptly. You
 * have to react very fast and lift the finger"). The row's own 500 ms timer
 * opens the menu at the finger, so the menu is what lies under it from then
 * on. The engine's own long press comes at the system's touch-and-hold
 * delay (400 ms on stock Android, longer when set so, 680 ms in Chromium's
 * touch emulation): its contextmenu is hit-tested where the finger rests,
 * which is now the menu, and the scrim closed the menu on it. A release
 * the engine still counts as a tap (a hold shorter than its own delay)
 * makes a mousedown, a mouseup and a click there too, unless the touchend
 * is cancelled: the click picked the menu entry under the finger.
 */

const PAVEL = 'pavel@another.im';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function page() {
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
    let opened = 0;
    let was = false;
    const offUi = store.ui.subscribe(() => {
        const now = !!store.ui.state.menu;
        if (now && !was) opened++;
        was = now;
    });
    /** What lies under the finger once the menu is drawn: the menu's first entry. */
    const underFinger = async () => {
        await overlays.updateComplete;
        return overlays.shadowRoot!.querySelector<HTMLElement>('.menu button.item')!;
    };
    const finger = { x: 120, y: 200 };
    const touch = (target: EventTarget, type: string) => {
        const e = new Event(type, { bubbles: true, composed: true, cancelable: true });
        Object.assign(e, { clientX: finger.x, clientY: finger.y });
        target.dispatchEvent(e);
        return e;
    };
    const pointer = (target: EventTarget, type: string) => {
        const e = new PointerEvent(type, { pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: finger.x, clientY: finger.y, bubbles: true, composed: true, cancelable: true });
        target.dispatchEvent(e);
        return e;
    };
    const down = () => {
        pointer(bubble, 'pointerdown');
        touch(bubble, 'touchstart');
    };
    /** The engine's long press: its contextmenu where the finger rests. */
    const engineLongPress = (at: EventTarget) => {
        const e = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: finger.x, clientY: finger.y });
        at.dispatchEvent(e);
        return e;
    };
    /**
     * The lift. Touch events keep their first target (the bubble); an
     * uncancelled touchend of a release the engine counts as a tap gives
     * mousedown, mouseup and click to what lies under the finger.
     */
    const lift = (tapAt: EventTarget | null) => {
        pointer(bubble, 'pointerup');
        const end = touch(bubble, 'touchend');
        if (!end.defaultPrevented && tapAt) {
            for (const t of ['mousedown', 'mouseup', 'click']) tapAt.dispatchEvent(new MouseEvent(t, { bubbles: true, composed: true, cancelable: true, clientX: finger.x, clientY: finger.y }));
        }
        return end;
    };
    const done = async () => {
        offUi();
        off();
        view.remove();
        overlays.remove();
        await backend.stop();
    };
    return { store, overlays, bubble, down, lift, engineLongPress, underFinger, opened: () => opened, done };
}

describe('a finger held on a message past the menu opening', () => {
    afterEach(() => document.body.replaceChildren());

    it("keeps the menu when the engine's own long press lands on it, and the lift picks nothing", async () => {
        const p = await page();
        p.down();
        await wait(560);
        expect(p.store.ui.state.menu).toBeTruthy();
        const item = await p.underFinger();
        let picked = 0;
        item.addEventListener('click', () => picked++);
        // Chromium's long press at its own delay, after the row's: on the menu.
        const cm = p.engineLongPress(item);
        expect(cm.defaultPrevented).toBe(true);
        expect(p.store.ui.state.menu).toBeTruthy();
        await wait(200);
        p.lift(item);
        expect(p.store.ui.state.menu).toBeTruthy();
        expect(picked).toBe(0);
        expect(p.opened()).toBe(1);
        // Once the finger is up, a right click on the scrim closes it as ever.
        const scrim = p.overlays.shadowRoot!.querySelector('.menu-scrim')!;
        scrim.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        expect(p.store.ui.state.menu).toBeNull();
        await p.done();
    });

    it('keeps the menu on a lift the engine still counts as a tap: its click does not reach the entry under the finger', async () => {
        const p = await page();
        p.down();
        await wait(560);
        expect(p.store.ui.state.menu).toBeTruthy();
        const item = await p.underFinger();
        let picked = 0;
        item.addEventListener('click', () => picked++);
        const end = p.lift(item);
        expect(end.defaultPrevented).toBe(true);
        expect(picked).toBe(0);
        expect(p.store.ui.state.menu).toBeTruthy();
        expect(p.opened()).toBe(1);
        // A tap on the scrim afterwards still closes it.
        p.overlays.shadowRoot!.querySelector<HTMLElement>('.menu-scrim')!.click();
        expect(p.store.ui.state.menu).toBeNull();
        await p.done();
    });

    it("opens it once when the engine's long press comes first, on the bubble, and a lift right after keeps it", async () => {
        const p = await page();
        p.down();
        await wait(400);
        p.engineLongPress(p.bubble);
        expect(p.store.ui.state.menu).toBeNull();
        await wait(160);
        expect(p.store.ui.state.menu).toBeTruthy();
        await p.underFinger();
        p.lift(null);
        expect(p.store.ui.state.menu).toBeTruthy();
        expect(p.opened()).toBe(1);
        await p.done();
    });

    it('leaves a short tap alone: no menu, its touchend not cancelled', async () => {
        const p = await page();
        p.down();
        await wait(200);
        const end = p.lift(p.bubble);
        expect(end.defaultPrevented).toBe(false);
        expect(p.store.ui.state.menu).toBeNull();
        expect(p.opened()).toBe(0);
        await p.done();
    });
});

describe("the shield's long press", () => {
    afterEach(() => {
        vi.useRealTimers();
        document.body.replaceChildren();
    });

    // The same timer, the same menu at the finger: the same hold until the lift.
    it('holds its finger too: the engine’s contextmenu swallowed and the touchend cancelled until the lift, nothing after', async () => {
        vi.useFakeTimers();
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = { timestamp: 9, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body: 'hi' }, encryption: 'omemo', sender_fp: '05ab', omemo_profiles: ['v2'] } as AimMessageRow['message'];
        el.senderTrust = 'undecided';
        const menu = document.createElement('div');
        document.body.append(el, menu);
        await el.updateComplete;
        const asked: unknown[] = [];
        el.addEventListener('shield-menu', (e) => asked.push((e as CustomEvent).detail));
        const shield = el.shadowRoot!.querySelector<HTMLElement>('.meta button.omemo')!;
        const finger = (type: string) => shield.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, cancelable: true, pointerType: 'touch', pointerId: 3, clientX: 30, clientY: 40 }));
        let reached = 0;
        menu.addEventListener('contextmenu', () => reached++);
        const engine = () => {
            const e = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
            menu.dispatchEvent(e);
            return e.defaultPrevented;
        };
        finger('pointerdown');
        vi.advanceTimersByTime(600);
        expect(asked).toHaveLength(1);
        expect(engine()).toBe(true);
        expect(reached).toBe(0);
        finger('pointerup');
        const end = new Event('touchend', { bubbles: true, composed: true, cancelable: true });
        shield.dispatchEvent(end);
        expect(end.defaultPrevented).toBe(true);
        // Up: a right click is a right click again, and the next touch's end is its own.
        expect(engine()).toBe(false);
        expect(reached).toBe(1);
        const next = new Event('touchend', { bubbles: true, composed: true, cancelable: true });
        shield.dispatchEvent(next);
        expect(next.defaultPrevented).toBe(false);
    });
});
