// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '../src/state/ui.js';
import { below } from '../src/views/menus.js';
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

    it('ends an item with its count, none at 0, and 1K past a thousand, the exact count in its title', async () => {
        const { open, buttons } = await mounted();
        await open([
            { label: 'Ann', avatar: { acc: ANN, jid: ANN, name: 'Ann' }, badge: 0, run: () => undefined },
            { label: 'Work', avatar: { acc: WORK, jid: WORK, name: 'Work' }, badge: 3, run: () => undefined },
            { label: 'Busy', icon: 'personAdd', badge: 1000, run: () => undefined },
            { label: 'Edge', icon: 'personAdd', badge: 999, run: () => undefined },
        ]);
        expect(buttons().map((b) => b.querySelector('.badge')?.textContent?.trim() ?? null)).toEqual([null, '3', '1K', '999']);
        expect(buttons()[2]!.querySelector('.badge')?.getAttribute('title')).toBe('1000');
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

    // The user, 2026-11-23: "this blue selector appears just after right
    // click. it should appear only after keyboard click".
    it('draws no focus mark on a menu opened by the pointer until a key is pressed; one opened from the keyboard has it', async () => {
        const { store, open, overlays } = await mounted();
        window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        let root = await open([{ label: 'A', run: () => undefined }, { label: 'B', run: () => undefined }]);
        const menu = () => root.querySelector<HTMLElement>('.menu')!;
        expect(menu().hasAttribute('data-quiet')).toBe(true);
        // A modifier alone changes nothing; an arrow brings the mark back.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
        expect(menu().hasAttribute('data-quiet')).toBe(true);
        root.querySelector('.menu-scrim')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, composed: true }));
        expect(menu().hasAttribute('data-quiet')).toBe(false);
        store.ui.closeMenu();
        await overlays.updateComplete;
        // Opened from the keyboard (the context-menu key): the mark at once.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }));
        root = await open([{ label: 'A', run: () => undefined }]);
        expect(menu().hasAttribute('data-quiet')).toBe(false);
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

describe("an item's own menu (context)", () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const pointer = (target: EventTarget, type: string, pointerType: string, x = 50, y = 60) => {
        const e = new PointerEvent(type, { pointerType, pointerId: 3, isPrimary: true, clientX: x, clientY: y, bubbles: true, composed: true, cancelable: true });
        target.dispatchEvent(e);
        return e;
    };
    const kinds: MenuItem[] = [
        { label: 'OTR secret chat', checked: true, run: () => undefined },
        { label: 'Telegram-style secret chat', disabled: true, subtitle: 'No device of theirs takes it', run: () => undefined },
    ];

    it('opens on a long press of a finger in the menu\'s place, titled by the item, and the lift starts nothing', async () => {
        const { store, open, buttons, overlays } = await mounted();
        let tapped = 0;
        // Third of three: the kinds' menu has two, so the held button leaves the page.
        await open([
            { label: 'Search this chat', icon: 'search', run: () => undefined },
            { label: 'Details', icon: 'info', run: () => undefined },
            { label: 'Start secret chat', icon: 'lock', context: kinds, run: () => tapped++ },
        ]);
        const item = buttons()[2]!;
        pointer(item, 'pointerdown', 'touch');
        await wait(560);
        expect(store.ui.state.menu?.title).toBe('Start secret chat');
        expect(store.ui.state.menu?.items.map((i) => i.label)).toEqual(['OTR secret chat', 'Telegram-style secret chat']);
        await overlays.updateComplete;
        expect(buttons().map((b) => b.disabled)).toEqual([false, true]);
        expect(buttons()[1]!.querySelector('.line2')!.textContent).toBe('No device of theirs takes it');
        expect(item.isConnected).toBe(false);
        // The lift: its touchend is cancelled, so no tap lands on what is under the finger now.
        pointer(item, 'pointerup', 'touch');
        const end = new Event('touchend', { bubbles: true, composed: true, cancelable: true });
        item.dispatchEvent(end);
        expect(end.defaultPrevented).toBe(true);
        expect(tapped).toBe(0);
    });

    it('opens on a right click too, and not on a mouse held down, a finger that moves or one lifted early', async () => {
        const { store, open, buttons } = await mounted();
        await open([{ label: 'Start secret chat', icon: 'lock', context: kinds, run: () => undefined }]);
        const title = () => store.ui.state.menu?.title;
        pointer(buttons()[0]!, 'pointerdown', 'mouse');
        await wait(560);
        expect(title()).toBeUndefined();
        pointer(buttons()[0]!, 'pointerdown', 'touch');
        pointer(buttons()[0]!, 'pointermove', 'touch', 80, 60);
        await wait(560);
        expect(title()).toBeUndefined();
        pointer(buttons()[0]!, 'pointerdown', 'touch');
        await wait(200);
        pointer(buttons()[0]!, 'pointerup', 'touch');
        await wait(400);
        expect(title()).toBeUndefined();
        const cm = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
        buttons()[0]!.dispatchEvent(cm);
        expect(cm.defaultPrevented).toBe(true);
        expect(title()).toBe('Start secret chat');
    });
});

describe("an item's long press, its menu gone first (audit 2026-11-02 U4-8)", () => {
    const kinds: MenuItem[] = [{ label: 'OTR secret chat', run: () => undefined }];
    const press = (target: EventTarget) =>
        target.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));

    it('opens nothing once its menu was closed, replaced, or the overlays left the page', async () => {
        const { store, overlays, open, buttons } = await mounted();
        await open([{ label: 'Start secret chat', icon: 'lock', context: kinds, run: () => undefined }]);
        press(buttons()[0]!);
        await new Promise((r) => setTimeout(r, 100));
        store.ui.closeMenu();
        await new Promise((r) => setTimeout(r, 500));
        expect(store.ui.state.menu).toBeNull();

        await open([{ label: 'Start secret chat', icon: 'lock', context: kinds, run: () => undefined }]);
        press(buttons()[0]!);
        await new Promise((r) => setTimeout(r, 100));
        store.ui.menu({ x: 1, y: 2, title: 'Other', items: [{ label: 'Something else', run: () => undefined }] });
        await new Promise((r) => setTimeout(r, 500));
        expect(store.ui.state.menu?.title).toBe('Other');

        await open([{ label: 'Start secret chat', icon: 'lock', context: kinds, run: () => undefined }]);
        press(buttons()[0]!);
        overlays.remove();
        await new Promise((r) => setTimeout(r, 600));
        expect(store.ui.state.menu?.title).toBeUndefined();
    });
});

describe('an inactive item', () => {
    it('is drawn greyed and aria-disabled, does nothing on a click, and still opens its own menu', async () => {
        const { store, open, buttons } = await mounted();
        let ran = 0;
        const kinds: MenuItem[] = [{ label: 'OTR secret chat', disabled: true, subtitle: 'No device of theirs announces it', run: () => ran++ }];
        await open([{ label: 'Start secret chat', icon: 'lock', inactive: true, subtitle: 'Not available', context: kinds, run: () => ran++ }]);
        const item = buttons()[0]!;
        expect([item.disabled, item.getAttribute('aria-disabled'), item.classList.contains('inactive')]).toEqual([false, 'true', true]);
        item.click();
        expect(ran).toBe(0);
        expect(store.ui.state.menu?.items[0]?.label).toBe('Start secret chat');
        item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        expect(store.ui.state.menu?.title).toBe('Start secret chat');
        expect(store.ui.state.menu?.items.map((i) => i.subtitle)).toEqual(['No device of theirs announces it']);
    });
});

describe('an inactive item with no menu of its own', () => {
    it('puts the menu away on a click with nothing run, its reason wrapping inside the menu (FX UI note)', async () => {
        const { store, open, buttons } = await mounted();
        let ran = 0;
        const why = 'Secret chats cannot be started with this contact, and this reason is long';
        await open([
            { label: 'Send without sound', icon: 'notificationsOff', run: () => ran++ },
            { label: 'Start secret chat', icon: 'lock', inactive: true, subtitle: why, run: () => ran++ },
        ]);
        const item = buttons()[1]!;
        expect([item.disabled, item.getAttribute('aria-disabled')]).toEqual([false, 'true']);
        expect(item.querySelector('.line2')?.textContent).toBe(why);
        const styles = (customElements.get('aim-overlays') as unknown as { styles: unknown }).styles;
        const sheet = [styles].flat(Infinity).map((x) => (x as { cssText?: string }).cssText ?? '').join('\n');
        expect(sheet).toMatch(/inactive \.label\.two > \.line2[^}]*white-space: normal/);
        item.click();
        expect(ran).toBe(0);
        expect(store.ui.state.menu).toBeNull();
    });
});

describe('below', () => {
    const el = (left: number, top: number, right: number, bottom: number) =>
        ({ getBoundingClientRect: () => ({ left, top, right, bottom }) }) as unknown as Element;

    it('opens under a button at its left edge, or above its top when short', () => {
        expect(below(el(30, 100, 80, 120))).toEqual({ x: 30, y: 124, above: 96 });
    });

    it('with end, puts the menu\'s right edge at the button\'s, never left of the window', () => {
        expect(below(el(300, 100, 400, 120), { end: true })).toEqual({ x: 160, y: 124, above: 96 });
        expect(below(el(10, 100, 100, 120), { end: true })).toEqual({ x: 0, y: 124, above: 96 });
    });
});
