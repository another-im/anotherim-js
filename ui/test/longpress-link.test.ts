// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * A long press on a link in a bubble (Android). The WebView starts a touch
 * drag of the link at its long press, about when the row's own timer runs
 * out, and cancels the pointer when the drag begins: whenever the engine was
 * first, no menu opened. The engine is played here as WebView 149 behaves:
 * the dragstart, the pointercancel only when no one cancelled it, then the
 * contextmenu.
 */

const HREF = 'https://a.example/x';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

async function linkRow() {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = {
        timestamp: 1_000_000,
        id: 'link-1',
        jid: 'pavel@another.im',
        from_jid: 'pavel@another.im',
        is_outgoing: false,
        body: `see ${HREF} now`,
        content: { type: 'text', body: `see ${HREF} now` },
    } as unknown as Message;
    document.body.append(el);
    await el.updateComplete;
    const a = el.shadowRoot!.querySelector<HTMLAnchorElement>('.body a.link')!;
    const menus: Array<{ link?: string }> = [];
    el.addEventListener('message-menu', (e) => menus.push((e as CustomEvent<{ link?: string }>).detail));
    const at = { bubbles: true, composed: true, cancelable: true, clientX: 30, clientY: 40 };
    const pointer = (type: string, pointerType: string) => a.dispatchEvent(new PointerEvent(type, { ...at, pointerType, pointerId: 5, isPrimary: true }));
    const drag = () => {
        const e = new Event('dragstart', at);
        a.dispatchEvent(e);
        return e.defaultPrevented;
    };
    return { a, at, menus, pointer, drag };
}

describe('a long press on a link', () => {
    it("opens the message's menu with the link, though the engine's drag of it comes first", async () => {
        const r = await linkRow();
        r.pointer('pointerdown', 'touch');
        vi.advanceTimersByTime(490);
        const refused = r.drag();
        if (!refused) r.pointer('pointercancel', 'touch');
        r.a.dispatchEvent(new MouseEvent('contextmenu', r.at));
        vi.advanceTimersByTime(100);
        expect(refused).toBe(true);
        expect(r.menus).toHaveLength(1);
        expect(r.menus[0]).toMatchObject({ link: HREF });
        r.pointer('pointerup', 'touch');
        expect(r.menus).toHaveLength(1);
    });

    it("leaves a mouse's drag of the link to the engine, after a touch too", async () => {
        const r = await linkRow();
        r.pointer('pointerdown', 'touch');
        r.pointer('pointerup', 'touch');
        r.pointer('pointerdown', 'mouse');
        expect(r.drag()).toBe(false);
        r.pointer('pointerup', 'mouse');
    });
});
