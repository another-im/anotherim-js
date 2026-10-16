// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '../src/state/ui.js';
import '../src/views/avatar.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { seededStore } from './seeded-store.js';

/*
 * The popup menu as <aim-overlays> draws it (views/overlays.ts): an item's
 * picture in the icon's place and its count at the end (the account menu's
 * accounts, Telegram's way), the tick of a choice, the title line, the quick
 * emoji bar, and the ways out -- a pick, Esc, a click or a right-click on
 * the scrim -- with the arrow keys walking the enabled items.
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';

async function mounted() {
    const { store } = await seededStore({ [ANN]: [], [WORK]: [] });
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    const open = async (items: Array<MenuItem | false | null | undefined>, extra: { title?: string; subtitle?: string; quick?: { emoji: string[]; mine: string[]; pick: (e: string) => void } } = {}) => {
        store.ui.menu({ x: 10, y: 20, items, ...extra });
        await overlays.updateComplete;
        return overlays.shadowRoot!;
    };
    const buttons = () => [...overlays.shadowRoot!.querySelectorAll<HTMLButtonElement>('.menu button.item')];
    return { store, overlays, open, buttons };
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('the popup menu', () => {
    it("draws an item's account picture in the icon's place, sized up, and a plain item its icon", async () => {
        const { open, buttons } = await mounted();
        await open([
            { label: 'Ann', avatar: { acc: ANN, jid: ANN, name: 'Ann' }, checked: true, run: () => undefined },
            { label: 'Notifications…', icon: 'volumeUp', run: () => undefined },
        ]);
        const [account, plain] = buttons();
        const avatar = account!.querySelector('.icon-slot.avatar aim-avatar') as HTMLElement & { acc: string; jid: string; name: string };
        expect(avatar).not.toBeNull();
        expect([avatar.acc, avatar.jid, avatar.name]).toEqual([ANN, ANN, 'Ann']);
        expect(avatar.getAttribute('style')).toContain('--size:28px');
        expect(plain!.querySelector('.icon-slot.avatar')).toBeNull();
        expect(plain!.querySelector('.icon-slot svg')).not.toBeNull();
    });

    it('ends an item with its count, none at 0, and 999+ past a thousand', async () => {
        const { open, buttons } = await mounted();
        await open([
            { label: 'Ann', avatar: { acc: ANN, jid: ANN, name: 'Ann' }, badge: 0, run: () => undefined },
            { label: 'Work', avatar: { acc: WORK, jid: WORK, name: 'Work' }, badge: 3, run: () => undefined },
            { label: 'Busy', icon: 'personAdd', badge: 1000, run: () => undefined },
            { label: 'Edge', icon: 'personAdd', badge: 999, run: () => undefined },
        ]);
        expect(buttons().map((b) => b.querySelector('.badge')?.textContent?.trim() ?? null)).toEqual([null, '3', '999+', '999']);
        // The count sits after the label, before any tick.
        const work = buttons()[1]!;
        const order = [...work.children].map((c) => c.className);
        expect(order.indexOf('badge')).toBeGreaterThan(order.indexOf('label'));
    });

    it('marks a choice as a radio item, the one in force ticked, and a command as a plain one', async () => {
        const { open, buttons } = await mounted();
        await open([
            { label: 'Sort by activity', checked: true, run: () => undefined },
            { label: 'Sort by name', checked: false, run: () => undefined },
            { label: 'Refresh', icon: 'refresh', run: () => undefined },
        ]);
        expect(buttons().map((b) => [b.getAttribute('role'), b.getAttribute('aria-checked'), !!b.querySelector('.checked')])).toEqual([
            ['menuitemradio', 'true', true],
            ['menuitemradio', 'false', false],
            ['menuitem', null, false],
        ]);
    });

    it('leaves out the falsy items, draws a separator only between items, and a title with its subtitle', async () => {
        const { open, buttons } = await mounted();
        const root = await open(
            [
                { label: 'First', separator: true, run: () => undefined },
                false,
                null,
                { label: 'Second', separator: true, danger: true, run: () => undefined },
                { label: 'Off', disabled: true, run: () => undefined },
            ],
            { title: 'Mira', subtitle: 'mira@example.net' },
        );
        expect(buttons().map((b) => b.querySelector('.label')!.textContent)).toEqual(['First', 'Second', 'Off']);
        expect(root.querySelectorAll('.sep')).toHaveLength(1);
        expect(buttons()[1]!.classList.contains('danger')).toBe(true);
        expect(buttons()[2]!.disabled).toBe(true);
        expect(root.querySelector('.menu-title strong')!.textContent).toBe('Mira');
        expect(root.querySelector('.menu-title span')!.textContent).toBe('mira@example.net');
    });

    it('opens nothing for an empty list', async () => {
        const { store, open } = await mounted();
        const root = await open([false, null]);
        expect(store.ui.state.menu).toBeNull();
        expect(root.querySelector('.menu')).toBeNull();
    });

    it('runs the picked item and closes', async () => {
        const { store, open, buttons, overlays } = await mounted();
        const run = vi.fn();
        await open([{ label: 'Work', avatar: { acc: WORK, jid: WORK, name: 'Work' }, badge: 2, run }]);
        buttons()[0]!.click();
        await overlays.updateComplete;
        expect(run).toHaveBeenCalledOnce();
        expect(store.ui.state.menu).toBeNull();
        expect(overlays.shadowRoot!.querySelector('.menu')).toBeNull();
    });

    it('closes without running anything on Esc, a click on the scrim, or a right-click on it', async () => {
        const { store, open } = await mounted();
        const run = vi.fn();
        for (const out of ['escape', 'click', 'contextmenu'] as const) {
            const root = await open([{ label: 'A', run }]);
            const scrim = root.querySelector<HTMLElement>('.menu-scrim')!;
            if (out === 'escape') scrim.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            else if (out === 'click') scrim.click();
            else scrim.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            expect(store.ui.state.menu, out).toBeNull();
        }
        expect(run).not.toHaveBeenCalled();
    });

    it('keeps a click inside the menu but off an item from closing it', async () => {
        const { store, open } = await mounted();
        const root = await open([{ label: 'A', run: () => undefined }], { title: 'Title' });
        root.querySelector<HTMLElement>('.menu-title')!.click();
        expect(store.ui.state.menu).not.toBeNull();
    });

    it('walks the enabled items with the arrow keys, round from either end', async () => {
        const { open, buttons, overlays } = await mounted();
        const root = await open([
            { label: 'A', run: () => undefined },
            { label: 'Off', disabled: true, run: () => undefined },
            { label: 'B', run: () => undefined },
        ]);
        // happy-dom matches no `:focus` inside a shadow root; the shadow
        // root's activeElement is what a browser's selector would find.
        const query = root.querySelector.bind(root);
        vi.spyOn(root, 'querySelector').mockImplementation(((sel: string) => (sel === ':focus' ? root.activeElement : query(sel))) as typeof root.querySelector);
        const focused = () => (root.activeElement as HTMLButtonElement | null)?.querySelector('.label')?.textContent;
        const key = (k: string) => root.querySelector('.menu-scrim')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        buttons()[0]!.focus();
        expect(focused()).toBe('A');
        key('ArrowDown');
        expect(focused()).toBe('B');
        key('ArrowDown');
        expect(focused()).toBe('A');
        key('ArrowUp');
        expect(focused()).toBe('B');
        // Any other key leaves the focus where it is.
        key('x');
        expect(focused()).toBe('B');
        expect(overlays.store.ui.state.menu).not.toBeNull();
    });

    it('draws the quick emoji bar with ours marked, and a pick closes the menu and reacts', async () => {
        const { store, open } = await mounted();
        const pick = vi.fn();
        const root = await open([{ label: 'Reply', run: () => undefined }], { quick: { emoji: ['👍', '❤️'], mine: ['❤️'], pick } });
        const quick = [...root.querySelectorAll<HTMLButtonElement>('.quick button')];
        expect(quick.map((b) => [b.title, b.classList.contains('mine')])).toEqual([
            ['👍', false],
            ['❤️', true],
        ]);
        quick[0]!.click();
        expect(pick).toHaveBeenCalledWith('👍');
        expect(store.ui.state.menu).toBeNull();
    });
});

describe('the popup menu and a resized window', () => {
    // It opens at the point pressed, and the button it came from moves with
    // the layout, so it closes as the window is resized, as a desktop's own
    // menus do (the user, 2026-10-16: "I press '...' in the chat to open menu
    // and start resizing the window and it is staying in the same place").
    const pointer = (coarse: boolean) =>
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: coarse && q.includes('coarse'), media: q, addEventListener() {}, removeEventListener() {} }));
    const resize = (width: number, height: number) => {
        (window as { innerWidth: number }).innerWidth = width;
        (window as { innerHeight: number }).innerHeight = height;
        window.dispatchEvent(new Event('resize'));
    };
    const width = window.innerWidth;
    const height = window.innerHeight;
    afterEach(() => {
        vi.unstubAllGlobals();
        resize(width, height);
    });

    it('closes it with a mouse, whichever way the window changed', async () => {
        pointer(false);
        const { store, open } = await mounted();
        await open([{ label: 'One', run: () => undefined }]);
        resize(width, height - 50);
        expect(store.ui.state.menu).toBeNull();
        await open([{ label: 'One', run: () => undefined }]);
        resize(width - 40, height - 50);
        expect(store.ui.state.menu).toBeNull();
    });

    it("leaves it to a touch screen's keyboard coming or going (the height alone), and closes it for a turn of the phone", async () => {
        pointer(true);
        const { store, open } = await mounted();
        await open([{ label: 'One', run: () => undefined }]);
        resize(width, height - 300);
        expect(store.ui.state.menu).not.toBeNull();
        resize(height, width);
        expect(store.ui.state.menu).toBeNull();
    });

    it('does nothing with no menu open', async () => {
        pointer(false);
        const { store } = await mounted();
        resize(width - 10, height);
        expect(store.ui.state.menu).toBeNull();
    });
});
