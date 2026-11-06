// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { schedule } from '../src/state/schedule.js';
import type { AimScheduledView } from '../src/views/scheduled-view.js';
import '../src/views/scheduled-view.js';
import '../src/views/schedule-sheet.js';
import { calls, overlaysFor, reply, rig, sheetEl, until, type Rig } from './views2-cov-helpers.js';

/*
 * The scheduled messages sheet, item by item: the menu from a tap, a right
 * click, a long press and the keyboard; and Send now, Change time and
 * Delete doing what they say on the mock's scheduler.
 */

const MIRA = 'mira@example.org';
const HOUR_US = 3_600_000_000;

afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
});

async function opened(): Promise<{ r: Rig; el: AimScheduledView; root: ShadowRoot; items: () => HTMLButtonElement[] }> {
    const r = await rig();
    await r.store.openChat(MIRA);
    await until(() => schedule(r.store).count(r.acc, MIRA) === 2);
    const overlays = await overlaysFor(r.store);
    r.store.ui.open('scheduled-messages', { jid: MIRA });
    const el = await sheetEl<AimScheduledView>(overlays, 'aim-scheduled-view');
    const root = el.shadowRoot!;
    return { r, el, root, items: () => [...root.querySelectorAll<HTMLButtonElement>('.item')] };
}

const pointer = (type: string, button = 0) => new PointerEvent(type, { bubbles: true, composed: true, button, clientX: 11, clientY: 22 });

describe('a scheduled item', () => {
    it('opens from the chat with the active account, two items under their heading', async () => {
        const { r, el, root, items } = await opened();
        expect(el.acc).toBe(r.acc);
        expect(items()).toHaveLength(2);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('2 scheduled messages');
        await r.stop();
    });

    it('a long press opens its menu at the finger, and the click that ends it opens nothing more', async () => {
        const { r, items } = await opened();
        vi.useFakeTimers();
        items()[0]!.dispatchEvent(pointer('pointerdown'));
        vi.advanceTimersByTime(600);
        expect(r.store.ui.state.menu).toMatchObject({ x: 11, y: 22 });
        r.store.ui.closeMenu();
        items()[0]!.dispatchEvent(pointer('pointerup'));
        items()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: 11, clientY: 22 }));
        expect(r.store.ui.state.menu).toBeNull();
        // Nor does the context menu a long press brings on Android.
        items()[0]!.dispatchEvent(pointer('pointerdown'));
        vi.advanceTimersByTime(600);
        r.store.ui.closeMenu();
        items()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        expect(r.store.ui.state.menu).toBeNull();
        vi.useRealTimers();
        await r.stop();
    });

    it('keeps the menu a finger opened while it is still down', async () => {
        const { r, items } = await opened();
        const store = r.store;
        vi.useFakeTimers();
        items()[0]!.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        vi.advanceTimersByTime(600);
        expect(store.ui.state.menu).toBeTruthy();
        // What the engine makes of the same touch at its own delay -- a
        // contextmenu hit-tested on the menu now under the finger -- is
        // swallowed before the menu's scrim can close the menu on it
        // (audit 2026-11-02 U4-3), until the finger lifts.
        const late = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(late);
        expect(late.defaultPrevented).toBe(true);
        expect(store.ui.state.menu).toBeTruthy();
        window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        const after = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(after);
        expect(after.defaultPrevented).toBe(false);
        vi.useRealTimers();
        await r.stop();
    });

    it('a press let go early, a slide off it, or another button opens no menu', async () => {
        const { r, items } = await opened();
        vi.useFakeTimers();
        for (const end of ['pointerup', 'pointerleave', 'pointercancel']) {
            items()[0]!.dispatchEvent(pointer('pointerdown'));
            vi.advanceTimersByTime(100);
            items()[0]!.dispatchEvent(pointer(end));
            vi.advanceTimersByTime(1000);
            expect(r.store.ui.state.menu).toBeNull();
        }
        items()[0]!.dispatchEvent(pointer('pointerdown', 2));
        vi.advanceTimersByTime(1000);
        expect(r.store.ui.state.menu).toBeNull();
        vi.useRealTimers();
        await r.stop();
    });

    it('a right click opens the menu at the pointer, and Enter on it at its middle', async () => {
        const { r, items } = await opened();
        const ctx = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 6 });
        items()[1]!.dispatchEvent(ctx);
        expect(ctx.defaultPrevented).toBe(true);
        expect(r.store.ui.state.menu).toMatchObject({ x: 5, y: 6 });
        r.store.ui.closeMenu();
        items()[1]!.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 40, right: 110, bottom: 60, x: 10, y: 20, toJSON() {} }) as DOMRect;
        items()[1]!.click();
        expect(r.store.ui.state.menu).toMatchObject({ x: 60, y: 40 });
        await r.stop();
    });
});

describe("the item's menu", () => {
    it('Send now sends it and it leaves the list', async () => {
        const { r, items } = await opened();
        const ts = Number(items()[0]!.dataset.ts);
        items()[0]!.click();
        r.store.ui.state.menu!.items.find((i) => i.label === 'Send now')!.run();
        await until(() => schedule(r.store).count(r.acc, MIRA) === 1);
        expect(calls(r, 'schedule', 'send_now')[0]!.a).toMatchObject({ chat: MIRA, timestamp: ts });
        await r.stop();
    });

    it('Change time opens the schedule sheet at its time, and the time picked moves it', async () => {
        const { r, items } = await opened();
        const ts = Number(items()[0]!.dataset.ts);
        const was = schedule(r.store).list(r.acc, MIRA)[0]!.scheduled_at!;
        await schedule(r.store).supported(r.acc, MIRA);
        items()[0]!.click();
        r.store.ui.state.menu!.items.find((i) => i.label === 'Change time')!.run();
        const sheet = r.store.ui.state.sheets.at(-1)!;
        expect(sheet).toMatchObject({ kind: 'schedule-message', props: { mode: 'change', at: was } });
        expect(sheet.props.maxAt).toBeGreaterThan(0);
        const at = was + 5 * HOUR_US;
        (sheet.props.pick as (at: number) => void)(at);
        await until(() => schedule(r.store).list(r.acc, MIRA).some((m) => m.timestamp === ts && m.scheduled_at === at));
        expect(calls(r, 'schedule', 'edit').at(-1)!.a).toMatchObject({ chat: MIRA, timestamp: ts, at });
        await r.stop();
    });

    it('Edit puts its words into the composer and closes the sheet', async () => {
        const { r, items } = await opened();
        const ts = Number(items()[0]!.dataset.ts);
        items()[0]!.click();
        r.store.ui.state.menu!.items.find((i) => i.label === 'Edit')!.run();
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(r.store.ui.state.sheets).toEqual([]);
        const { drafts } = await import('../src/state/drafts.js');
        expect(drafts(r.store).get(r.acc, MIRA)).toMatchObject({ scheduled: true, editing: `@${ts}` });
        await r.stop();
    });

    it('Delete asks first: kept when cancelled, gone when confirmed', async () => {
        const { r, items } = await opened();
        const del = () => {
            items()[0]!.click();
            void r.store.ui.state.menu!.items.find((i) => i.label === 'Delete')!.run();
        };
        del();
        expect(r.store.ui.state.dialog).toMatchObject({ title: 'Delete scheduled message?', danger: true });
        reply(r.store, false);
        await new Promise((res) => setTimeout(res, 20));
        expect(schedule(r.store).count(r.acc, MIRA)).toBe(2);
        expect(calls(r, 'schedule', 'cancel')).toEqual([]);
        del();
        reply(r.store, true);
        await until(() => schedule(r.store).count(r.acc, MIRA) === 1);
        expect(schedule(r.store).count(r.acc, MIRA)).toBe(1);
        await r.stop();
    });
});
