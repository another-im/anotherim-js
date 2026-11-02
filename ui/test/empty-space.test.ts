// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimComposer } from '../src/views/composer.js';
import { installEmptySpace, pressIsEmpty } from '../src/views/empty-space.js';
import { deepActiveElement } from '../src/views/sheet.js';

/*
 * A press on empty space keeps the caret in the field, and in the shells a
 * right-click nothing claims shows no webview menu (the user: "click to any
 * empty space leads to focus loss in input bar. right click to any empty
 * unclaimed space leads to displaying tauri context menu").
 */

let off: (() => void) | undefined;

afterEach(() => {
    off?.();
    off = undefined;
    document.body.innerHTML = '';
});

/**
 * A mouse press as an engine delivers it: `pointerdown`, then `mousedown`,
 * whose default action moves the focus to the nearest focusable thing on
 * the way up, or off every field to the document. happy-dom moves no focus
 * of its own, so that default is played here unless the press was cancelled.
 */
function press(target: Element, init: { pointerType?: string; button?: number } = {}) {
    const button = init.button ?? 0;
    target.dispatchEvent(
        new PointerEvent('pointerdown', {
            bubbles: true,
            composed: true,
            cancelable: true,
            pointerType: init.pointerType ?? 'mouse',
            button,
            isPrimary: true,
        }),
    );
    const md = new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button });
    target.dispatchEvent(md);
    if (!md.defaultPrevented) {
        const focusable = md
            .composedPath()
            .find(
                (n): n is HTMLElement =>
                    n instanceof HTMLElement && (n.matches('a[href], button, input, textarea, select') || n.hasAttribute('tabindex')),
            );
        if (focusable) focusable.focus();
        else (deepActiveElement() as HTMLElement | null)?.blur();
    }
    return md;
}

/**
 * A finger's tap as Chromium (the Android WebView) delivers it: the pointer
 * and touch events while the finger is down, then, once it lifts without
 * having moved and its `touchend` was not cancelled, the compatibility
 * `mousedown`, whose default moves the focus as a mouse's does, and the
 * click. A cancelled `touchend` makes no tap at all: no mousedown, no
 * click, and nothing for the WebView to raise the keyboard for. Returns
 * the cancelled `touchend`, or the `mousedown`. `move` is how far the
 * finger travels before it lifts (a scroll).
 */
function tap(target: Element, move = 0): Event {
    const pointer = { bubbles: true, composed: true, cancelable: true, pointerType: 'touch', pointerId: 7, button: 0, isPrimary: true, clientX: 50, clientY: 50 };
    target.dispatchEvent(new PointerEvent('pointerdown', pointer));
    target.dispatchEvent(new Event('touchstart', { bubbles: true, composed: true, cancelable: true }));
    if (move) target.dispatchEvent(new PointerEvent('pointermove', { ...pointer, clientY: 50 + move }));
    target.dispatchEvent(new PointerEvent('pointerup', { ...pointer, clientY: 50 + move }));
    const end = new Event('touchend', { bubbles: true, composed: true, cancelable: true });
    target.dispatchEvent(end);
    if (end.defaultPrevented) return end;
    if (move) return end;
    const md = new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button: 0 });
    target.dispatchEvent(md);
    if (!md.defaultPrevented) {
        const focusable = md
            .composedPath()
            .find(
                (n): n is HTMLElement =>
                    n instanceof HTMLElement && (n.matches('a[href], button, input, textarea, select') || n.hasAttribute('tabindex')),
            );
        if (focusable) focusable.focus();
        else (deepActiveElement() as HTMLElement | null)?.blur();
    }
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true, cancelable: true, button: 0 }));
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, button: 0 }));
    return md;
}

function rightClick(target: Element, init: { shiftKey?: boolean } = {}) {
    const e = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, button: 2, ...init });
    target.dispatchEvent(e);
    return e;
}

/** A page with a field focused and a bit of everything around it. */
function scene() {
    document.body.innerHTML = `
        <div class="pane"><header><span class="gap"></span></header>
            <p class="words">Some words to select</p>
            <button class="btn">Go</button>
            <a class="link" href="#x">a link</a>
            <div class="claimed"></div>
        </div>
        <textarea class="field"></textarea>
        <input class="check" type="checkbox">`;
    const q = <T extends Element>(s: string) => document.querySelector<T>(s)!;
    const field = q<HTMLTextAreaElement>('.field');
    field.focus();
    return { q, field };
}

describe('a press on empty space', () => {
    it('keeps the caret in the field', () => {
        off = installEmptySpace(document, { shell: false });
        const { q, field } = scene();
        expect(press(q('.pane')).defaultPrevented).toBe(true);
        expect(press(q('.gap')).defaultPrevented).toBe(true);
        expect(press(q('.pane'), { button: 2 }).defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(field);
    });

    it('is the engine’s own without the guard: the field blurs', () => {
        const { q, field } = scene();
        press(q('.pane'));
        expect(document.activeElement).not.toBe(field);
    });

    it('leaves a button, a link, text and another field their press', () => {
        off = installEmptySpace(document, { shell: false });
        const { q, field } = scene();
        expect(press(q('.btn')).defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(q('.btn'));
        field.focus();
        expect(press(q('.link')).defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(q('.link'));
        field.focus();
        // Words: the press begins a selection, which the engine needs the default for.
        expect(press(q('.words')).defaultPrevented).toBe(false);
        field.focus();
        expect(press(q('.check')).defaultPrevented).toBe(false);
    });

    it('is the engine’s own for the middle button and with no field focused', () => {
        off = installEmptySpace(document, { shell: false });
        const { q, field } = scene();
        expect(press(q('.pane'), { button: 1 }).defaultPrevented).toBe(false);
        field.blur();
        expect(press(q('.pane')).defaultPrevented).toBe(false);
    });

    // The user, on a phone with a keyboard of its own: "Touching empty
    // space with a finger is enough for the focus to drop"; and on one
    // without (2026-10-30): "keyboard popping up in scrolled chats" -- a
    // tap the WebView makes while a field has the focus raises its keyboard.
    it('keeps the caret in the field for a finger’s tap and makes no tap of it, which leaves a button, a link and text their own', () => {
        off = installEmptySpace(document, { shell: true });
        const { q, field } = scene();
        // The feed's background (chat-view.ts's scroller is marked so).
        q('.pane').setAttribute('data-quiet-taps', '');
        let clicks = 0;
        let downs = 0;
        q('.pane').addEventListener('click', () => clicks++);
        q('.pane').addEventListener('mousedown', () => downs++);
        expect(tap(q('.pane')).defaultPrevented).toBe(true);
        expect(tap(q('.gap')).defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(field);
        // No tap at all: the touchend was cancelled, so no mousedown and no click.
        expect(downs).toBe(0);
        expect(clicks).toBe(0);
        expect(tap(q('.btn')).defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(q('.btn'));
        field.focus();
        expect(tap(q('.link')).defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(q('.link'));
        field.focus();
        expect(tap(q('.words')).defaultPrevented).toBe(false);
    });

    it('leaves a finger that moves (a scroll) and a tap in a sheet or the overlays (a scrim closes on its click) to the engine', () => {
        off = installEmptySpace(document, { shell: true });
        const { q, field } = scene();
        expect(tap(q('.pane'), 40).defaultPrevented).toBe(false);
        const sheet = document.createElement('aim-sheet');
        const overlays = document.createElement('aim-overlays');
        const scrim = document.createElement('div');
        overlays.append(scrim);
        document.body.append(sheet, overlays);
        field.focus();
        let clicks = 0;
        sheet.addEventListener('click', () => clicks++);
        scrim.addEventListener('click', () => clicks++);
        expect(tap(sheet).defaultPrevented).toBe(true);
        expect(tap(scrim).defaultPrevented).toBe(true);
        expect(clicks).toBe(2);
    });

    // The 2026-10-30 audit, M2: a cancelled touchend takes the click with
    // it, so only the feed's own background is quiet; an empty-looking spot
    // elsewhere may be something's to click.
    it('swallows a finger’s tap only on the feed’s background: an occupant row, the call stage and a row in selection mode still click', () => {
        off = installEmptySpace(document, { shell: true });
        const { q, field } = scene();
        let clicks = 0;
        // An occupant row of the people pane, outside any feed.
        q('.claimed').addEventListener('click', () => clicks++);
        expect(tap(q('.claimed')).defaultPrevented).toBe(true);
        expect(clicks).toBe(1);
        expect(document.activeElement).toBe(field);
        // A row in a feed: beside its bubble the gap is quiet, until the row is in selection mode.
        q('.pane').setAttribute('data-quiet-taps', '');
        const row = document.createElement('aim-message-row');
        const root = row.attachShadow({ mode: 'open' });
        root.innerHTML = `<div class="row"><div class="bubble"><div class="body">hi</div></div></div>`;
        q('.pane').append(row);
        row.addEventListener('click', () => clicks++, true);
        const gap = root.querySelector('.row')!;
        expect(tap(gap).type).toBe('touchend');
        expect(clicks).toBe(1);
        row.setAttribute('selecting', '');
        expect(tap(gap).type).toBe('mousedown');
        expect(clicks).toBe(2);
        expect(document.activeElement).toBe(field);
    });

    it('takes a finger resting up to the long press (500 ms) on the feed as a tap', () => {
        off = installEmptySpace(document, { shell: true });
        const { q } = scene();
        q('.pane').setAttribute('data-quiet-taps', '');
        let now = 1_000_000;
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const pointer = { bubbles: true, composed: true, cancelable: true, pointerType: 'touch', pointerId: 7, button: 0, isPrimary: true, clientX: 50, clientY: 50 };
            q('.pane').dispatchEvent(new PointerEvent('pointerdown', pointer));
            now += 480;
            const end = new Event('touchend', { bubbles: true, composed: true, cancelable: true });
            q('.pane').dispatchEvent(end);
            expect(end.defaultPrevented).toBe(true);
        } finally {
            clock.mockRestore();
        }
    });

    it('does not bring the focus into the field for a finger’s tap when it was elsewhere', () => {
        off = installEmptySpace(document, { shell: true });
        const { q, field } = scene();
        field.blur();
        expect(tap(q('.pane')).defaultPrevented).toBe(false);
        expect(document.activeElement).not.toBe(field);
    });

    it('counts a message bubble as text, padding included, and the gap beside it as empty', () => {
        const row = document.createElement('aim-message-row');
        const root = row.attachShadow({ mode: 'open' });
        root.innerHTML = `<div class="row"><div class="bubble"><div class="body">hi</div><div class="meta"></div></div></div>`;
        document.body.append(row);
        const path = (el: Element) => {
            const out: EventTarget[] = [];
            for (let n: Node | null = el; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) out.push(n);
            return out;
        };
        expect(pressIsEmpty(path(root.querySelector('.meta')!))).toBe(false);
        expect(pressIsEmpty(path(root.querySelector('.bubble')!))).toBe(false);
        expect(pressIsEmpty(path(root.querySelector('.row')!))).toBe(true);
    });
});

describe('a right-click nothing claims, in the Android shell', () => {
    it('shows no native menu in the shell', () => {
        off = installEmptySpace(document, { shell: true });
        const { q } = scene();
        expect(rightClick(q('.pane')).defaultPrevented).toBe(true);
        expect(rightClick(q('.btn')).defaultPrevented).toBe(true);
    });

    it('keeps the native menu in a field, so Cut, Copy and Paste are there', () => {
        off = installEmptySpace(document, { shell: true });
        const { field } = scene();
        expect(rightClick(field).defaultPrevented).toBe(false);
    });

    it('keeps it over a picture, for Copy Image (the media viewer has no copy of its own)', () => {
        off = installEmptySpace(document, { shell: true });
        const { q } = scene();
        const picture = q('.pane').appendChild(document.createElement('img'));
        expect(rightClick(picture).defaultPrevented).toBe(false);
    });

    it('keeps it on a block that asks for the engine’s own selection (Select text), for its handles', () => {
        off = installEmptySpace(document, { shell: true });
        const { q } = scene();
        q('.words').setAttribute('data-text-select', '');
        expect(rightClick(q('.words')).defaultPrevented).toBe(false);
    });

    it('keeps it while text is selected, for Copy', () => {
        off = installEmptySpace(document, { shell: true });
        const { q } = scene();
        const range = document.createRange();
        range.selectNodeContents(q('.words'));
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
        expect(rightClick(q('.words')).defaultPrevented).toBe(false);
        document.getSelection()!.removeAllRanges();
    });

    it('leaves a menu of the app’s to the app', () => {
        off = installEmptySpace(document, { shell: true });
        const { q } = scene();
        let opened = 0;
        q('.claimed').addEventListener('contextmenu', (e) => {
            e.preventDefault();
            opened++;
        });
        expect(rightClick(q('.claimed')).defaultPrevented).toBe(true);
        expect(opened).toBe(1);
    });

    it('is the browser’s own in a tab, and Shift keeps it in a dev build', () => {
        off = installEmptySpace(document, { shell: false });
        const { q } = scene();
        expect(rightClick(q('.pane')).defaultPrevented).toBe(false);
        off();
        off = installEmptySpace(document, { shell: true, dev: true });
        expect(rightClick(q('.pane'), { shiftKey: true }).defaultPrevented).toBe(false);
        expect(rightClick(q('.pane')).defaultPrevented).toBe(true);
    });
});

describe('a right-click in the desktop shell', () => {
    /*
     * The user, 2026-10-27: "pressing right mouse button in the chat
     * sometimes still opens browser context menu with reload". Outside a
     * text field no native menu at all, decided in the capture phase.
     */
    const desktop = { shell: true, desktop: true };

    it('is cancelled on every spot that is not a field: the background, a header, a button, a link, words', () => {
        off = installEmptySpace(document, desktop);
        const { q } = scene();
        for (const s of ['.pane', '.gap', 'header', '.btn', '.link', '.words', '.check']) {
            expect(rightClick(q(s)).defaultPrevented, s).toBe(true);
        }
    });

    it('is cancelled over a picture and while words are selected (the old ways through)', () => {
        off = installEmptySpace(document, desktop);
        const { q } = scene();
        const picture = q('.pane').appendChild(document.createElement('img'));
        expect(rightClick(picture).defaultPrevented).toBe(true);
        const range = document.createRange();
        range.selectNodeContents(q('.words'));
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
        expect(rightClick(q('.words')).defaultPrevented).toBe(true);
        expect(rightClick(q('.pane')).defaultPrevented).toBe(true);
        document.getSelection()!.removeAllRanges();
    });

    it('is cancelled even when a handler further down stops the event', () => {
        off = installEmptySpace(document, desktop);
        const { q } = scene();
        q('.claimed').addEventListener('contextmenu', (e) => e.stopPropagation());
        expect(rightClick(q('.claimed')).defaultPrevented).toBe(true);
    });

    it('leaves inputs, textareas and editable elements alone, inside a shadow tree too', () => {
        off = installEmptySpace(document, desktop);
        const { q, field } = scene();
        expect(rightClick(field).defaultPrevented).toBe(false);
        const input = q('.pane').appendChild(document.createElement('input'));
        expect(rightClick(input).defaultPrevented).toBe(false);
        const host = q('.pane').appendChild(document.createElement('div'));
        const root = host.attachShadow({ mode: 'open' });
        const editable = root.appendChild(document.createElement('div'));
        editable.contentEditable = 'true';
        const inner = editable.appendChild(document.createElement('span'));
        expect(rightClick(inner).defaultPrevented).toBe(false);
    });

    it('still reaches a menu of the app’s, which opens', () => {
        off = installEmptySpace(document, desktop);
        const { q } = scene();
        let opened = 0;
        q('.claimed').addEventListener('contextmenu', () => opened++);
        expect(rightClick(q('.claimed')).defaultPrevented).toBe(true);
        expect(opened).toBe(1);
    });

    it('is left to the browser in a tab, and Shift keeps it in a dev build', () => {
        off = installEmptySpace(document, { shell: false });
        const { q } = scene();
        expect(rightClick(q('.pane')).defaultPrevented).toBe(false);
        expect(rightClick(q('.btn')).defaultPrevented).toBe(false);
        off();
        off = installEmptySpace(document, { ...desktop, dev: true });
        expect(rightClick(q('.pane'), { shiftKey: true }).defaultPrevented).toBe(false);
        expect(rightClick(q('.pane')).defaultPrevented).toBe(true);
        off();
        off = installEmptySpace(document, desktop);
        expect(rightClick(q('.pane'), { shiftKey: true }).defaultPrevented).toBe(true);
    });
});

describe('on the chat page', () => {
    it('a press on the feed’s background or the header keeps the caret in the composer; a bubble’s does not', async () => {
        off = installEmptySpace(document, { shell: true });
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat('pavel@another.im');
        const view = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = store.state;
            view.acc = s.activeAccount;
            view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            view.messages = s.messages;
            view.transfers = s.transfers;
            view.uploads = s.uploads;
        };
        view.store = store;
        draw();
        store.subscribe(draw);
        document.body.appendChild(view);
        await view.updateComplete;
        await new Promise((r) => setTimeout(r, 20));
        const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        const area = c.shadowRoot!.querySelector('textarea')!;
        area.focus();
        expect(deepActiveElement()).toBe(area);

        const scroll = view.shadowRoot!.querySelector('.scroll')!;
        expect(press(scroll).defaultPrevented).toBe(true);
        expect(press(view.shadowRoot!.querySelector('header')!).defaultPrevented).toBe(true);
        expect(deepActiveElement()).toBe(area);
        // A right-click on the background: no webview menu.
        expect(rightClick(scroll).defaultPrevented).toBe(true);

        const row = view.shadowRoot!.querySelector('aim-message-row')!;
        await (row as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        const bubble = row.shadowRoot!.querySelector('.bubble')!;
        expect(press(bubble).defaultPrevented).toBe(false);
        // The bubble's own menu claims its right-click.
        expect(rightClick(bubble).defaultPrevented).toBe(true);
        await backend.stop();
        view.remove();
    });

    it('in the desktop shell, no spot of the chat shows the webview’s menu but the composer’s field, and the bubble’s own menu opens', async () => {
        off = installEmptySpace(document, { shell: true, desktop: true });
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat('pavel@another.im');
        const view = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = store.state;
            view.acc = s.activeAccount;
            view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            view.messages = s.messages;
            view.transfers = s.transfers;
            view.uploads = s.uploads;
        };
        view.store = store;
        draw();
        store.subscribe(draw);
        document.body.appendChild(view);
        await view.updateComplete;
        await new Promise((r) => setTimeout(r, 20));
        const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        const area = c.shadowRoot!.querySelector('textarea')!;
        const sr = view.shadowRoot!;
        expect(rightClick(sr.querySelector('.scroll')!).defaultPrevented).toBe(true);
        expect(rightClick(sr.querySelector('header')!).defaultPrevented).toBe(true);
        const day = sr.querySelector('.daybreak span');
        if (day) expect(rightClick(day).defaultPrevented).toBe(true);
        expect(rightClick(area).defaultPrevented).toBe(false);
        const row = sr.querySelector('aim-message-row')!;
        await (row as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        expect(rightClick(row).defaultPrevented).toBe(true);
        const bubble = row.shadowRoot!.querySelector('.bubble')!;
        expect(rightClick(bubble).defaultPrevented).toBe(true);
        await new Promise((r) => setTimeout(r, 0));
        expect(store.ui.state.menu, 'the bubble’s own menu').toBeTruthy();
        await backend.stop();
        view.remove();
    });

    it('on a phone, a tap on the feed’s background keeps the composer’s caret, and puts none there when it was not', async () => {
        off = installEmptySpace(document, { shell: true });
        const width = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 400;
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        try {
            await backend.start();
            const store = new Store(backend);
            await store.begin();
            await store.openChat('pavel@another.im');
            const view = document.createElement('aim-chat-view') as AimChatView;
            const draw = () => {
                const s = store.state;
                view.acc = s.activeAccount;
                view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
                view.messages = s.messages;
                view.transfers = s.transfers;
                view.uploads = s.uploads;
            };
            view.store = store;
            draw();
            store.subscribe(draw);
            document.body.appendChild(view);
            await view.updateComplete;
            await new Promise((r) => setTimeout(r, 20));
            const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
            await c.updateComplete;
            const area = c.shadowRoot!.querySelector('textarea')!;
            const scroll = view.shadowRoot!.querySelector('.scroll')!;

            // Nobody asked for the keyboard: a tap on the feed brings none up.
            expect(deepActiveElement()).not.toBe(area);
            tap(scroll);
            expect(deepActiveElement()).not.toBe(area);

            area.focus();
            expect(tap(scroll).defaultPrevented).toBe(true);
            expect(tap(view.shadowRoot!.querySelector('header')!).defaultPrevented).toBe(true);
            expect(deepActiveElement()).toBe(area);

            // A bubble's tap is its own, as before.
            const row = view.shadowRoot!.querySelector('aim-message-row')!;
            await (row as unknown as { updateComplete: Promise<unknown> }).updateComplete;
            expect(tap(row.shadowRoot!.querySelector('.bubble')!).defaultPrevented).toBe(false);
            view.remove();
        } finally {
            (window as { innerWidth: number }).innerWidth = width;
            await backend.stop();
        }
    });
});
