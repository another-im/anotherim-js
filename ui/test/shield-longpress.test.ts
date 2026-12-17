// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * RVL-4: the OMEMO shield's long press keeps to the bubble's rules. A touch
 * that lands on a list still coasting, or one the list scrolls under, is no
 * press, and the engine's own contextmenu of that touch (Android's WebView
 * sends one at its long-press timeout) opens no trust menu either. A mouse's
 * right click is the menu as ever.
 */

const FP = 'aaaaaaaa11111111222222223333333344444444555555556666666677777777';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function incoming(): Message {
    return {
        timestamp: 1,
        id: 'shield-row',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hello' },
        encryption: 'omemo',
        omemo_profiles: ['v2'],
        sender_fp: FP,
    };
}

async function page() {
    const feed = document.createElement('div');
    feed.style.overflow = 'auto';
    const row = document.createElement('aim-message-row') as AimMessageRow;
    row.message = incoming();
    feed.append(row);
    document.body.append(feed);
    await row.updateComplete;
    const mark = row.shadowRoot!.querySelector<HTMLElement>('button.omemo')!;
    const menus: Event[] = [];
    row.addEventListener('shield-menu', (e) => menus.push(e));
    const at = { x: 40, y: 40 };
    const pointer = (target: EventTarget, type: string, dy = 0) =>
        target.dispatchEvent(
            new PointerEvent(type, { pointerType: 'touch', pointerId: 5, isPrimary: true, clientX: at.x, clientY: at.y + dy, bubbles: true, composed: true, cancelable: true }),
        );
    const scroll = () => {
        feed.scrollTop += 30;
        feed.dispatchEvent(new Event('scroll'));
    };
    const contextmenu = () => {
        const e = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: at.x, clientY: at.y });
        mark.dispatchEvent(e);
        return e;
    };
    const rightClick = () => mark.dispatchEvent(new PointerEvent('contextmenu', { pointerType: 'mouse', bubbles: true, composed: true, cancelable: true, clientX: at.x, clientY: at.y }));
    return { feed, mark, menus, pointer, scroll, contextmenu, rightClick };
}

describe("the shield's long press on a scrolling list", () => {
    afterEach(() => document.body.replaceChildren());

    it('a touch on the shield of a coasting list, resting: no trust menu, nor from the engine', async () => {
        const p = await page();
        // A flick on the list, let go of (the engine took the pan), coasting on.
        p.pointer(p.feed, 'pointerdown');
        p.pointer(p.feed, 'pointercancel', -40);
        for (let i = 0; i < 6; i++) {
            p.scroll();
            await wait(16);
        }
        // The catch touch lands on the shield and rests.
        p.pointer(p.mark, 'pointerdown');
        await wait(550);
        expect(p.menus).toHaveLength(0);
        expect(p.contextmenu().defaultPrevented).toBe(true);
        expect(p.menus).toHaveLength(0);
        p.pointer(p.mark, 'pointerup');
        expect(p.menus).toHaveLength(0);
    });

    it('a touch on the shield the list scrolls under: no trust menu from the engine', async () => {
        const p = await page();
        p.pointer(p.mark, 'pointerdown');
        await wait(50);
        p.scroll();
        await wait(300);
        p.contextmenu();
        await wait(250);
        expect(p.menus).toHaveLength(0);
        p.pointer(p.mark, 'pointerup');
    });

    it('a touch on the shield the engine takes for a pan: its late contextmenu opens nothing', async () => {
        const p = await page();
        p.pointer(p.mark, 'pointerdown');
        await wait(30);
        p.pointer(p.mark, 'pointercancel', -20);
        p.contextmenu();
        expect(p.menus).toHaveLength(0);
    });

    it('a finger resting on the shield of a still list: the trust menu, once', async () => {
        const p = await page();
        p.pointer(p.mark, 'pointerdown');
        await wait(400);
        // The engine's own long press first: it opens the menu, the timer then does not again.
        p.contextmenu();
        await wait(200);
        p.pointer(p.mark, 'pointerup');
        expect(p.menus).toHaveLength(1);
    });

    it("a mouse's right click right after the list scrolled is the menu as ever", async () => {
        const p = await page();
        p.scroll();
        p.rightClick();
        expect(p.menus).toHaveLength(1);
    });
});
