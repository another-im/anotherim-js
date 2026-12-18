// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/chat-actions.js';
import '../src/views/message-row.js';
import '../src/views/overlays.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { seededStore } from './seeded-store.js';

/*
 * Words picked out in a bubble with the mouse stay highlighted while the
 * message menu a right click opens on them is up, and after it goes (#265).
 * WebKitGTK draws no selection in content that is `inert`, and the menu
 * made the whole window behind it inert: the range was still there (Copy
 * selection copied the right words) but the highlight was gone the moment
 * the menu opened. So the words picked are kept awake behind the menu, the
 * rest of the window inert as before.
 */

const ACC = 'ann@another.im';
const chat = CHATS.find((c) => !c.groupchat)!;

const message: Message = {
    timestamp: 1_700_000_000_000_000,
    is_outgoing: false,
    edited: false,
    edited_ts: 0,
    retracted: false,
    reply_to_ts: 0,
    reactions: {},
    content: { type: 'text', body: 'pick these words out' },
};

/** The parent as drawn: a shadow root's host. */
function flatParent(n: Node): Node | null {
    const p = n.parentNode;
    return p instanceof ShadowRoot ? p.host : p;
}

/** Whether `n` sits in an inert subtree, where WebKit paints no selection. */
function inInert(n: Node): boolean {
    for (let p: Node | null = n; p; p = flatParent(p)) if (p instanceof HTMLElement && p.inert) return true;
    return false;
}

async function mounted() {
    const { store } = await seededStore({ [ACC]: [chat] });
    const feed = document.createElement('main');
    const header = document.createElement('header');
    header.textContent = 'Pavel';
    const row = document.createElement('aim-message-row') as AimMessageRow;
    row.message = message;
    feed.append(header, row);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(feed, overlays);
    // The chat view's part: the row asks, the message menu opens.
    row.addEventListener('message-menu', (e) => {
        const d = (e as CustomEvent<{ x: number; y: number }>).detail;
        store.ui.menu({ x: d.x, y: d.y, items: menuItems('message', { acc: ACC, chat, message }, store) });
    });
    await row.updateComplete;
    await overlays.updateComplete;
    const copied: string[] = [];
    store.ui.copy = (t: string) => {
        copied.push(t);
        return Promise.resolve();
    };
    const text = (() => {
        const w = document.createTreeWalker(row.shadowRoot!.querySelector('.body')!, NodeFilter.SHOW_TEXT);
        let n: Node | null;
        while ((n = w.nextNode()) && !(n as Text).data.includes('these'));
        return n as Text;
    })();
    const at = text.data.indexOf('these');
    const pick = () => document.getSelection()!.setBaseAndExtent(text, at, text, at + 11);
    const picked = () => {
        const s = document.getSelection()!;
        if (!s.rangeCount) return '';
        const r = s.getRangeAt(0);
        return r.startContainer === text && r.startOffset === at && r.endContainer === text && r.endOffset === at + 11 ? r.toString() : '';
    };
    const settle = async () => {
        await overlays.updateComplete;
        await new Promise((r) => setTimeout(r, 0));
        await overlays.updateComplete;
    };
    const rightClick = async () => {
        row.shadowRoot!.querySelector('.bubble')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, button: 2, clientX: 200, clientY: 100 }));
        await settle();
    };
    const items = () => [...overlays.shadowRoot!.querySelectorAll<HTMLButtonElement>('.menu button.item')];
    return { store, overlays, feed, header, text, pick, picked, settle, rightClick, items, copied };
}

afterEach(() => {
    document.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('words picked in a bubble and the message menu (#265)', () => {
    it('stay picked and drawn while the menu is up, the rest of the window inert; Copy selection copies them', async () => {
        const { store, overlays, header, text, pick, picked, settle, rightClick, items, copied } = await mounted();
        pick();
        expect(picked()).toBe('these words');
        await rightClick();
        expect(store.ui.state.menu).not.toBeNull();
        expect(items().map((b) => b.textContent!.trim())).toContain('Copy selection');
        // The focus is the menu's, for the keys.
        expect(overlays.shadowRoot!.activeElement?.closest('.menu')).not.toBeNull();
        expect(picked()).toBe('these words');
        // Drawn: no inert subtree around the words (WebKit paints no selection there) ...
        expect(inInert(text)).toBe(false);
        // ... while the window behind the menu is inert otherwise.
        expect(inInert(header)).toBe(true);
        items()
            .find((b) => b.textContent!.trim() === 'Copy selection')!
            .click();
        await settle();
        expect(copied).toEqual(['these words']);
        expect(store.ui.state.menu).toBeNull();
        expect(picked()).toBe('these words');
        expect(inInert(text)).toBe(false);
    });

    it('Esc closes the menu and the words stay picked, nothing inert left behind', async () => {
        const { store, overlays, feed, text, pick, picked, settle, rightClick } = await mounted();
        pick();
        await rightClick();
        expect(store.ui.state.menu).not.toBeNull();
        expect(inInert(text)).toBe(false);
        expect(picked()).toBe('these words');
        overlays.shadowRoot!.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        await settle();
        expect(store.ui.state.menu).toBeNull();
        expect(picked()).toBe('these words');
        expect(inInert(text)).toBe(false);
        expect(inInert(feed)).toBe(false);
    });

    it('with nothing picked, the window behind the menu is inert as ever', async () => {
        const { store, text, rightClick } = await mounted();
        await rightClick();
        expect(store.ui.state.menu).not.toBeNull();
        expect(inInert(text)).toBe(true);
    });
});
