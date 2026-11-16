// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clampListWidth, MAX_SHARE, MIN_LIST, minListWidth } from '../src/views/pane-divider.js';
import type { AimPaneDivider } from '../src/views/pane-divider.js';
import '../src/views/pane-divider.js';

/*
 * The line between the chat list and the open chat (views/pane-divider.ts):
 * a drag or the arrow keys set `--list-width` on the shell it sits in, kept
 * between 220px and half the window, and remembered for this browser.
 */

const KEY = 'anotherim.listWidth';

/** A shell with a shadow root holding a list `listWidth` wide and the divider after it. */
async function inShell(listWidth = 300, shellWidth = 1200) {
    const shell = document.createElement('div');
    Object.defineProperty(shell, 'offsetWidth', { configurable: true, get: () => shellWidth });
    const root = shell.attachShadow({ mode: 'open' });
    const list = document.createElement('div');
    let width = listWidth;
    Object.defineProperty(list, 'offsetWidth', { configurable: true, get: () => width });
    root.appendChild(list);
    const divider = document.createElement('aim-pane-divider') as AimPaneDivider;
    root.appendChild(divider);
    document.body.appendChild(shell);
    await divider.updateComplete;
    const listWidthVar = () => shell.style.getPropertyValue('--list-width');
    /** What the list measures after the shell applied --list-width, as a browser would lay it out. */
    const relayout = () => {
        const v = parseInt(listWidthVar(), 10);
        if (v) width = v;
    };
    return { shell, list, divider, listWidthVar, relayout };
}

function pointer(type: string, clientX: number, button = 0) {
    const e = new MouseEvent(type, { clientX, button, bubbles: true, cancelable: true });
    Object.defineProperty(e, 'pointerId', { value: 1 });
    return e;
}

const key = (k: string) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });

beforeEach(() => {
    localStorage.clear();
});

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

describe('<aim-pane-divider>', () => {
    it('is a focusable vertical separator with a name', async () => {
        const { divider } = await inShell();
        expect(divider.tabIndex).toBe(0);
        expect(divider.getAttribute('role')).toBe('separator');
        expect(divider.getAttribute('aria-orientation')).toBe('vertical');
        expect(divider.getAttribute('aria-label')).toBe('Resize the chat list');
    });

    it('drags the list wider by the distance the pointer moved, and remembers where it was let go', async () => {
        const { divider, listWidthVar } = await inShell(300);
        divider.dispatchEvent(pointer('pointerdown', 500));
        expect(divider.classList.contains('dragging')).toBe(true);
        divider.dispatchEvent(pointer('pointermove', 540));
        expect(listWidthVar()).toBe('340px');
        expect(divider.getAttribute('aria-valuenow')).toBe('340');
        // Nothing is remembered mid-drag.
        expect(localStorage.getItem(KEY)).toBeNull();
        divider.dispatchEvent(pointer('pointerup', 560));
        expect(listWidthVar()).toBe('360px');
        expect(divider.classList.contains('dragging')).toBe(false);
        expect(localStorage.getItem(KEY)).toBe('360');
        // Once let go, a move is no longer a drag.
        divider.dispatchEvent(pointer('pointermove', 700));
        expect(listWidthVar()).toBe('360px');
    });

    it('starts a drag from the list inside a wrapper of no width of its own, as the shell .list-column is (#106)', async () => {
        const shell = document.createElement('div');
        Object.defineProperty(shell, 'offsetWidth', { configurable: true, get: () => 1200 });
        const root = shell.attachShadow({ mode: 'open' });
        // display: contents: the wrapper measures 0, the list in it 400px.
        const column = document.createElement('div');
        Object.defineProperty(column, 'offsetWidth', { configurable: true, get: () => 0 });
        const list = document.createElement('div');
        let width = 400;
        Object.defineProperty(list, 'offsetWidth', { configurable: true, get: () => width });
        column.appendChild(list);
        root.appendChild(column);
        const divider = document.createElement('aim-pane-divider') as AimPaneDivider;
        root.appendChild(divider);
        document.body.appendChild(shell);
        await divider.updateComplete;
        const listWidthVar = () => shell.style.getPropertyValue('--list-width');
        divider.dispatchEvent(pointer('pointerdown', 500));
        divider.dispatchEvent(pointer('pointermove', 510));
        expect(listWidthVar()).toBe('410px');
        divider.dispatchEvent(pointer('pointerup', 520));
        expect(listWidthVar()).toBe('420px');
        width = 420;
        // Grabbed a second time: from 420px, not the narrowest.
        divider.dispatchEvent(pointer('pointerdown', 300));
        divider.dispatchEvent(pointer('pointermove', 305));
        expect(listWidthVar()).toBe('425px');
        divider.dispatchEvent(pointer('pointerup', 305));
        divider.dispatchEvent(key('ArrowRight'));
        expect(listWidthVar()).toBe('436px');
    });

    it('keeps a drag between the narrowest list and half the shell', async () => {
        const { divider, listWidthVar } = await inShell(300, 1000);
        divider.dispatchEvent(pointer('pointerdown', 500));
        divider.dispatchEvent(pointer('pointermove', 100));
        expect(listWidthVar()).toBe(`${MIN_LIST}px`);
        divider.dispatchEvent(pointer('pointermove', 2000));
        expect(listWidthVar()).toBe(`${1000 * MAX_SHARE}px`);
        divider.dispatchEvent(pointer('pointercancel', 2000));
        expect(localStorage.getItem(KEY)).toBe('500');
    });

    it('moves back at once after a drag past a limit, rather than once the pointer is back there', async () => {
        const { divider, listWidthVar } = await inShell(300, 1000);
        divider.dispatchEvent(pointer('pointerdown', 500));
        // 280px to the left: the list stops at its narrowest, 200px further on than the pointer.
        divider.dispatchEvent(pointer('pointermove', 220));
        expect(listWidthVar()).toBe(`${MIN_LIST}px`);
        // 30px back to the right: 30px wider, not still pinned.
        divider.dispatchEvent(pointer('pointermove', 250));
        expect(listWidthVar()).toBe(`${MIN_LIST + 30}px`);
        divider.dispatchEvent(pointer('pointerup', 260));
        expect(localStorage.getItem(KEY)).toBe(String(MIN_LIST + 40));
    });

    it('keeps the list wide enough for its header beside larger traffic lights', async () => {
        const { shell, divider, listWidthVar } = await inShell(300, 1000);
        shell.style.setProperty('--traffic-lights', '95px');
        divider.dispatchEvent(pointer('pointerdown', 500));
        divider.dispatchEvent(pointer('pointermove', 100));
        expect(listWidthVar()).toBe(`${MIN_LIST + 17}px`);
        divider.dispatchEvent(pointer('pointerup', 100));
    });

    it('starts no drag on a button other than the main one', async () => {
        const { divider, listWidthVar } = await inShell(300);
        divider.dispatchEvent(pointer('pointerdown', 500, 2));
        divider.dispatchEvent(pointer('pointermove', 600));
        expect(divider.classList.contains('dragging')).toBe(false);
        expect(listWidthVar()).toBe('');
    });

    it('moves 16px a press with the arrow keys and remembers it, other keys doing nothing', async () => {
        const { divider, listWidthVar, relayout } = await inShell(300);
        divider.dispatchEvent(key('ArrowRight'));
        expect(listWidthVar()).toBe('316px');
        relayout();
        divider.dispatchEvent(key('ArrowRight'));
        expect(listWidthVar()).toBe('332px');
        relayout();
        divider.dispatchEvent(key('ArrowLeft'));
        expect(listWidthVar()).toBe('316px');
        expect(localStorage.getItem(KEY)).toBe('316');
        const other = key('Enter');
        divider.dispatchEvent(other);
        expect(other.defaultPrevented).toBe(false);
        expect(listWidthVar()).toBe('316px');
    });

    it('puts the remembered width back when drawn, pulled under half a narrower window on resize', async () => {
        localStorage.setItem(KEY, '480');
        let shellWidth = 1200;
        const shell = document.createElement('div');
        Object.defineProperty(shell, 'offsetWidth', { configurable: true, get: () => shellWidth });
        const root = shell.attachShadow({ mode: 'open' });
        root.appendChild(document.createElement('div'));
        root.appendChild(document.createElement('aim-pane-divider'));
        document.body.appendChild(shell);
        expect(shell.style.getPropertyValue('--list-width')).toBe('480px');
        shellWidth = 800;
        window.dispatchEvent(new Event('resize'));
        expect(shell.style.getPropertyValue('--list-width')).toBe('400px');
        // The remembered width is the reader's choice, not the clamped one.
        expect(localStorage.getItem(KEY)).toBe('480');
    });

    it('ignores a remembered width that is not a positive number', async () => {
        localStorage.setItem(KEY, 'wide');
        const { listWidthVar } = await inShell();
        expect(listWidthVar()).toBe('');
    });

    it('stops listening to the window once removed', async () => {
        localStorage.setItem(KEY, '480');
        const { shell, divider, listWidthVar } = await inShell(300, 1200);
        divider.remove();
        shell.style.removeProperty('--list-width');
        window.dispatchEvent(new Event('resize'));
        expect(listWidthVar()).toBe('');
    });
});

describe('clampListWidth', () => {
    it('rounds to whole pixels and lets the floor win over a window too narrow for it', () => {
        expect(clampListWidth(300.6, 1200)).toBe(301);
        expect(clampListWidth(300, 400)).toBe(MIN_LIST);
        expect(clampListWidth(100, 1200, 240)).toBe(240);
    });
});

describe('minListWidth', () => {
    it('is 220px with the room the list was made for or none, and wider by what larger traffic lights take more', () => {
        expect(minListWidth(78)).toBe(MIN_LIST);
        expect(minListWidth(0)).toBe(MIN_LIST);
        expect(minListWidth(95)).toBe(MIN_LIST + 17);
        expect(minListWidth(94.2)).toBe(MIN_LIST + 17);
    });
});
