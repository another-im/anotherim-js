// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/views/avatar.js';
import '../src/views/overlays.js';
import '../src/views/sheet.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimSheet } from '../src/views/sheet.js';
import { deepActiveElement } from '../src/views/sheet.js';
import { GUARD_MS, holdLayer, layerCount, tabbables, trapTab } from '../src/views/modal-layer.js';
import { registerSheet } from '../src/views/sheets/registry.js';
import { html } from 'lit';
import { seededStore } from './seeded-store.js';

/*
 * The modal layers (views/modal-layer.ts; UI audit 0.7.9 K1-K3): a modal
 * sheet, the confirm dialog and the popup menu make the window behind them
 * inert, Tab goes round them, the focus goes back to what opened them, the
 * desktop's window controls stay alive behind them; and the menu's keys
 * (Home, End, Right on More ›, type-ahead, Tab closes).
 */

const ANN = 'ann@another.im';

registerSheet('layer-test', () => html`<aim-sheet heading="Test"><input class="a" /><button class="b">B</button></aim-sheet>`);

/** The page: a list with a button and the window controls in it, and the overlays. */
async function page() {
    const { store } = await seededStore({ [ANN]: [] });
    const list = document.createElement('div');
    list.className = 'list';
    list.innerHTML = '<button class="opener">…</button><span class="head"><aim-window-controls></aim-window-controls><button class="beside">x</button></span>';
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(list, overlays);
    await overlays.updateComplete;
    const opener = list.querySelector<HTMLButtonElement>('.opener')!;
    const settle = async () => {
        await overlays.updateComplete;
        await new Promise((r) => setTimeout(r, 0));
        await overlays.updateComplete;
    };
    const sheet = () => overlays.shadowRoot!.querySelector('.sheet-slot')?.querySelector<AimSheet>('aim-sheet') ?? null;
    return { store, list, overlays, opener, settle, sheet };
}

const tab = (shift = false) => new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, composed: true, cancelable: true });

afterEach(() => {
    document.body.replaceChildren();
});

describe('a modal sheet', () => {
    it('makes the window behind it inert, but not the window controls, and wakes it as it goes, the focus back on its opener', async () => {
        const { store, list, opener, settle, sheet } = await page();
        opener.focus();
        store.ui.open('layer-test', {});
        await settle();
        expect(sheet()).not.toBeNull();
        expect(list.querySelector<HTMLElement>('.opener')!.inert).toBe(true);
        expect(list.querySelector<HTMLElement>('.beside')!.inert).toBe(true);
        expect(list.inert).toBe(false);
        expect(list.querySelector<HTMLElement>('.head')!.inert).toBe(false);
        expect(list.querySelector<HTMLElement>('aim-window-controls')!.inert).toBe(false);
        expect(layerCount()).toBe(1);
        store.ui.closeAll();
        // Awake as soon as the sheet is closed, before it is drawn away.
        expect(list.querySelector<HTMLElement>('.opener')!.inert).toBe(false);
        await settle();
        expect(layerCount()).toBe(0);
        expect(deepActiveElement()).toBe(opener);
    });

    it("keeps the window frame's resize edges alive behind it, on the root beside the body", async () => {
        const { store, list, settle } = await page();
        const frame = document.createElement('aim-window-frame');
        const other = document.createElement('div');
        document.documentElement.append(frame, other);
        try {
            store.ui.open('layer-test', {});
            await settle();
            expect(list.querySelector<HTMLElement>('.opener')!.inert).toBe(true);
            expect(other.inert).toBe(true);
            expect(frame.inert).toBe(false);
            store.ui.closeAll();
            await settle();
            expect(other.inert).toBe(false);
        } finally {
            frame.remove();
            other.remove();
        }
    });

    it('takes Tab past its last control round to the first, and Shift+Tab before the first to the last', async () => {
        const { store, settle, sheet } = await page();
        store.ui.open('layer-test', {});
        await settle();
        const s = sheet()!;
        const controls = tabbables(s);
        // The close button in the header, then the slotted field and button.
        expect(controls.map((c) => c.className.split(' ')[0])).toEqual(['x', 'a', 'b']);
        const last = s.querySelector<HTMLButtonElement>('.b')!;
        last.focus();
        let e = tab();
        last.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
        expect(deepActiveElement()).toBe(controls[0]);
        e = tab(true);
        controls[0]!.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
        expect(deepActiveElement()).toBe(last);
        // In the middle the engine moves on by itself.
        const field = s.querySelector<HTMLInputElement>('.a')!;
        field.focus();
        e = tab();
        field.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(false);
    });

    it('is no layer beside the chat (inline)', async () => {
        await page();
        const s = document.createElement('aim-sheet') as AimSheet;
        s.inline = true;
        document.body.appendChild(s);
        await s.updateComplete;
        expect(layerCount()).toBe(0);
        s.remove();
    });
});

describe('the confirm dialog', () => {
    it('is a layer over the sheet, Tab goes round it, and the focus goes back into the sheet', async () => {
        const { store, settle, sheet } = await page();
        store.ui.open('layer-test', {});
        await settle();
        const b = sheet()!.querySelector<HTMLButtonElement>('.b')!;
        b.focus();
        const answer = store.ui.confirm({ title: 'Sure?', confirm: 'Yes' });
        await settle();
        const scrim = document.querySelector('aim-overlays')!.shadowRoot!.querySelector<HTMLElement>('.dialog-scrim')!;
        expect(scrim).not.toBeNull();
        expect(document.querySelector('aim-overlays')!.shadowRoot!.querySelector<HTMLElement>('.sheet-slot')!.inert).toBe(true);
        const buttons = tabbables(scrim);
        expect(buttons.length).toBeGreaterThanOrEqual(3);
        buttons[buttons.length - 1]!.focus();
        const e = tab();
        buttons[buttons.length - 1]!.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
        expect(deepActiveElement()).toBe(buttons[0]);
        scrim.querySelector<HTMLButtonElement>('.cancel')!.click();
        expect(await answer).toBe(false);
        await settle();
        expect(document.querySelector('aim-overlays')!.shadowRoot!.querySelector<HTMLElement>('.sheet-slot')!.inert).toBe(false);
        expect(deepActiveElement()).toBe(b);
    });
});

describe('the popup menu', () => {
    const items = (log: string[]) => [
        { label: 'Set status…', run: () => log.push('status') },
        { label: 'Settings', run: () => log.push('settings') },
        { label: 'Stickers', disabled: true, run: () => log.push('stickers') },
        { label: 'Service discovery', run: () => log.push('disco') },
        { label: 'More', more: true, stay: true, run: () => log.push('more') },
    ];

    async function opened() {
        const p = await page();
        const log: string[] = [];
        p.opener.focus();
        p.store.ui.menu({ x: 10, y: 10, items: items(log) });
        await p.settle();
        const root = p.overlays.shadowRoot!;
        const key = (key: string) => {
            const e = new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true });
            (deepActiveElement() ?? root.querySelector('.menu')!).dispatchEvent(e);
            return e;
        };
        const focused = () => (deepActiveElement() as HTMLElement | null)?.querySelector('.label')?.textContent?.trim();
        return { ...p, log, root, key, focused };
    }

    it('walks with Home and End, and a letter goes to the next item starting with it, round the ends', async () => {
        const { key, focused } = await opened();
        expect(focused()).toBe('Set status…');
        key('End');
        expect(focused()).toBe('More');
        key('Home');
        expect(focused()).toBe('Set status…');
        key('s');
        expect(focused()).toBe('Settings');
        key('s');
        expect(focused()).toBe('Service discovery');
        key('s');
        expect(focused()).toBe('Set status…');
    });

    it('opens a More › item with ArrowRight, and leaves a plain one alone', async () => {
        const { key, log } = await opened();
        key('ArrowRight');
        expect(log).toEqual([]);
        key('End');
        key('ArrowRight');
        expect(log).toEqual(['more']);
    });

    it('closes on Tab, the focus back on the button that opened it, and keeps the window behind it inert meanwhile', async () => {
        const { key, store, opener, settle, list } = await opened();
        expect(list.querySelector<HTMLElement>('.opener')!.inert).toBe(true);
        const e = key('Tab');
        expect(e.defaultPrevented).toBe(true);
        expect(store.ui.state.menu).toBeNull();
        await settle();
        expect(list.querySelector<HTMLElement>('.opener')!.inert).toBe(false);
        expect(deepActiveElement()).toBe(opener);
    });

    it('gives the focus back to its opener when a sheet it opened closes', async () => {
        const { store, opener, settle, root } = await opened();
        store.ui.closeMenu();
        store.ui.open('layer-test', {});
        await settle();
        expect(root.querySelector('.menu')).toBeNull();
        store.ui.closeAll();
        await settle();
        expect(deepActiveElement()).toBe(opener);
    });
});

describe('holdLayer', () => {
    it('gives the focus back only from the top layer, and trapTab brings a stray focus in', async () => {
        const a = document.createElement('div');
        a.innerHTML = '<button class="in">in</button>';
        const out = document.createElement('button');
        document.body.replaceChildren(out, a);
        out.focus();
        const release = holdLayer(a);
        expect(out.inert).toBe(true);
        const e = tab();
        trapTab(e, a);
        expect(e.defaultPrevented).toBe(true);
        expect(deepActiveElement()).toBe(a.querySelector('.in'));
        release();
        expect(out.inert).toBe(false);
        // The focus was in the layer that went: back where it was before,
        // at the end of the task.
        await Promise.resolve();
        expect(deepActiveElement()).toBe(out);
    });

    it('makes inert what is added beside a layer while it is up, and wakes it as the layer goes (delta audit Low 10)', async () => {
        const host = document.createElement('div');
        const root = host.attachShadow({ mode: 'open' });
        const a = document.createElement('div');
        a.innerHTML = '<button class="in">in</button>';
        root.append(a);
        document.body.replaceChildren(host);
        const release = holdLayer(a);
        // Added later beside the layer in its shadow root, and beside its host in the body.
        const dock = document.createElement('button');
        root.append(dock);
        const notice = document.createElement('button');
        document.body.append(notice);
        await new Promise((r) => setTimeout(r, 0));
        expect(dock.inert).toBe(true);
        expect(notice.inert).toBe(true);
        expect(a.inert).toBe(false);
        release();
        expect(dock.inert).toBe(false);
        expect(notice.inert).toBe(false);
        // Nothing watched any more: one added now stays live.
        const late = document.createElement('button');
        document.body.append(late);
        await new Promise((r) => setTimeout(r, 0));
        expect(late.inert).toBe(false);
    });

    it('hands the focus-back of a layer that goes to one coming in its place, so the opener never has the focus between them', async () => {
        const opener = document.createElement('button');
        const a = document.createElement('div');
        a.innerHTML = '<button class="in">a</button>';
        const b = document.createElement('div');
        b.innerHTML = '<button class="in">b</button>';
        document.body.replaceChildren(opener, a);
        opener.focus();
        const releaseA = holdLayer(a);
        a.querySelector<HTMLElement>('.in')!.focus();
        const seen: Element[] = [];
        opener.addEventListener('focus', () => seen.push(opener));
        // The template swap: the old layer goes, the new one comes, in one task.
        a.remove();
        releaseA();
        document.body.append(b);
        const releaseB = holdLayer(b);
        b.querySelector<HTMLElement>('.in')!.focus();
        await Promise.resolve();
        expect(seen).toEqual([]);
        expect(deepActiveElement()).toBe(b.querySelector('.in'));
        // The new one going gives the focus back to the first one's opener.
        b.remove();
        releaseB();
        await Promise.resolve();
        expect(deepActiveElement()).toBe(opener);
        expect(layerCount()).toBe(0);
    });
});

describe('the guard of a question that came by itself (review RVJ-1)', () => {
    it('takes a click on its scrim too while it runs, and the scrim closes it again after; the ✕ closes it at once', async () => {
        const real = Date.now.bind(Date);
        let now = real();
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const sheet = document.createElement('aim-sheet') as AimSheet;
            sheet.setAttribute('unasked', 'acc jid 1');
            sheet.setAttribute('heading', 'New device');
            const btn = document.createElement('button');
            btn.slot = 'actions';
            btn.textContent = 'Trust';
            let trusted = 0;
            btn.addEventListener('click', () => trusted++);
            sheet.append(btn);
            let closed = 0;
            sheet.addEventListener('close', () => closed++);
            document.body.append(sheet);
            await sheet.updateComplete;
            await sheet.updateComplete;
            const scrim = (press: boolean) => {
                if (press) sheet.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
                sheet.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
            };
            now += GUARD_MS - 50;
            btn.click();
            scrim(true);
            // A click with no press of its own on the scrim (pressed before the question came).
            scrim(false);
            expect(trusted).toBe(0);
            expect(closed).toBe(0);
            // Past the guard the scrim closes it as before.
            now += 100;
            scrim(true);
            expect(closed).toBe(1);
            sheet.remove();
            // The ✕ is never held back.
            const again = document.createElement('aim-sheet') as AimSheet;
            again.setAttribute('unasked', 'acc jid 2');
            let shut = 0;
            again.addEventListener('close', () => shut++);
            document.body.append(again);
            await again.updateComplete;
            again.shadowRoot!.querySelector<HTMLButtonElement>('button.x')!.click();
            expect(shut).toBe(1);
        } finally {
            clock.mockRestore();
        }
    });
});

describe('a question waiting under a sheet that swaps its template (review RVJ-2)', () => {
    const layer = (name: string, zIndex: number) => {
        const el = document.createElement('div');
        el.className = name;
        el.tabIndex = -1;
        el.style.position = 'fixed';
        el.style.zIndex = String(zIndex);
        el.innerHTML = `<button class="act">${name}</button>`;
        document.body.append(el);
        return el;
    };
    const tick = async () => {
        for (let i = 0; i < 4; i++) await Promise.resolve();
    };

    it('takes the focus when it comes to the front to stay, not in the one task between the two sheets', async () => {
        layer('list', 0).querySelector<HTMLElement>('.act')!.focus();
        const s = layer('sheet', 20);
        const relS = holdLayer(s);
        s.querySelector<HTMLElement>('.act')!.focus();
        const q = layer('question', 20);
        const relQ = holdLayer(q, { unasked: true });
        await tick();
        // The swap: the old sheet off the page and released, the new one held, in one task.
        s.remove();
        relS();
        const s2 = layer('sheet2', 20);
        const relS2 = holdLayer(s2);
        s2.querySelector<HTMLElement>('.act')!.focus();
        await tick();
        // Nothing taken from the sheet in front.
        expect(q.inert).toBe(true);
        expect(s2.contains(deepActiveElement())).toBe(true);
        s2.remove();
        relS2();
        await tick();
        expect(q.inert).toBe(false);
        expect(q.contains(deepActiveElement())).toBe(true);
        relQ();
    });
});
