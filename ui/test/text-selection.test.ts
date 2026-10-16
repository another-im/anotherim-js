// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { deepActiveElement } from '../src/views/sheet.js';
import { hasTextSelection } from '../src/views/text-selection.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import type { AimChatView } from '../src/views/chat-view.js';

/*
 * Words picked out in a bubble stay picked when the mouse lets go (the user,
 * 2026-10-16: "It is selecting but as soon as I stop selecting it is gone
 * and focus again on sending message"). A click in the feed gives the caret
 * back to the field unless text is selected, and WebKit reports a selection
 * inside a row's shadow root to document.getSelection() as collapsed and
 * empty; only getComposedRanges sees it. happy-dom has no such selection,
 * so the engine's answer is played by a stand-in Selection.
 */

const PAVEL = 'pavel@another.im';

/**
 * getComposedRanges as WebKitGTK answers for a selection inside a shadow
 * root: given the roots, the range itself; given none, a range around the
 * host, not collapsed even for a mere caret (the one a plain click leaves).
 */
function composed(picked: () => boolean) {
    return (opts?: GetComposedRangesOptions) => [{ collapsed: opts?.shadowRoots?.length ? !picked() : false } as StaticRange];
}

/** A Selection as WebKitGTK reports words picked inside a shadow root, or a caret there. */
function webkitShadowSelection(picked: boolean): Selection {
    return {
        isCollapsed: true,
        rangeCount: 0,
        toString: () => '',
        getComposedRanges: composed(() => picked),
    } as unknown as Selection;
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    (deepActiveElement() as HTMLElement | null)?.blur();
    document.body.replaceChildren();
    document.getSelection()?.removeAllRanges();
});

describe('hasTextSelection', () => {
    it('sees words selected in the document', () => {
        const p = document.body.appendChild(document.createElement('p'));
        p.textContent = 'some words';
        const range = document.createRange();
        range.selectNodeContents(p);
        document.getSelection()!.addRange(range);
        expect(hasTextSelection()).toBe(true);
    });

    it('not a caret, nor whitespace alone', () => {
        const p = document.body.appendChild(document.createElement('p'));
        p.textContent = '   ';
        const range = document.createRange();
        range.selectNodeContents(p);
        document.getSelection()!.addRange(range);
        expect(hasTextSelection()).toBe(false);
        range.collapse(true);
        expect(hasTextSelection()).toBe(false);
    });

    it("sees words selected in a shadow root as WebKit reports them, through getComposedRanges", () => {
        vi.spyOn(document, 'getSelection').mockReturnValue(webkitShadowSelection(true));
        expect(hasTextSelection()).toBe(true);
    });

    it('not a caret in a shadow root, which WebKit rescopes to a range around its host when asked with no roots', () => {
        // A shadow root for the roots to be gathered from, as a row's.
        document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });
        vi.spyOn(document, 'getSelection').mockReturnValue(webkitShadowSelection(false));
        expect(hasTextSelection()).toBe(false);
    });
});

async function chat() {
    // A mouse on a desktop: the click's caret rule is not a phone's.
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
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
    store.subscribe(draw);
    document.body.replaceChildren(view);
    await view.updateComplete;
    await new Promise((r) => setTimeout(r, 30));
    const feed = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    const area = view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!;
    // Away from the field, as a press in the feed leaves it.
    area.blur();
    const click = async () => {
        feed.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, detail: 1 }));
        await view.querySelector('aim-composer')?.updateComplete;
        await new Promise((r) => setTimeout(r, 10));
    };
    return { area, click };
}

describe('a click in the feed', () => {
    it('gives the caret back to the field', async () => {
        const { area, click } = await chat();
        await click();
        expect(deepActiveElement()).toBe(area);
    });

    it("gives it back after a plain click on a bubble's words, which leaves a caret there", async () => {
        const { area, click } = await chat();
        vi.spyOn(document, 'getSelection').mockReturnValue(webkitShadowSelection(false));
        await click();
        expect(deepActiveElement()).toBe(area);
    });

    it("leaves it alone while a bubble's words are selected, as WebKit reports them", async () => {
        const { area, click } = await chat();
        vi.spyOn(document, 'getSelection').mockReturnValue(webkitShadowSelection(true));
        await click();
        expect(deepActiveElement()).not.toBe(area);
    });
});

/** A stand-in Selection whose words are picked or let go of by the test. */
function switchableSelection() {
    let picked = false;
    const sel = {
        isCollapsed: true,
        rangeCount: 0,
        toString: () => '',
        removeAllRanges() {},
        getComposedRanges: composed(() => picked),
    } as unknown as Selection;
    vi.spyOn(document, 'getSelection').mockReturnValue(sel);
    const set = async (on: boolean) => {
        picked = on;
        document.dispatchEvent(new Event('selectionchange'));
        await new Promise((r) => setTimeout(r, 10));
    };
    return set;
}

const key = (k: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init });
    document.body.dispatchEvent(e);
    return e;
};

const press = (type: 'pointerdown' | 'pointerup') => window.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0 }));

describe('typing with the focus off the field', () => {
    it('a character puts the caret in the field and is let through, so it lands there', async () => {
        const { area } = await chat();
        const e = key('h');
        expect(deepActiveElement()).toBe(area);
        expect(e.defaultPrevented).toBe(false);
    });

    it('so does a letter of another alphabet', async () => {
        const { area } = await chat();
        expect(key('ж').defaultPrevented).toBe(false);
        expect(deepActiveElement()).toBe(area);
    });

    it('a shortcut is not typing: Ctrl+C leaves the picked words and the focus alone', async () => {
        const { area } = await chat();
        const e = key('c', { ctrlKey: true });
        expect(deepActiveElement()).not.toBe(area);
        expect(e.defaultPrevented).toBe(false);
    });

    it('a dead key or an input method key names no character and is left alone', async () => {
        const { area } = await chat();
        key('Dead');
        key('Process');
        expect(deepActiveElement()).not.toBe(area);
    });
});

describe('letting go of picked words', () => {
    it('gives the caret back to the field', async () => {
        const { area } = await chat();
        const set = switchableSelection();
        await set(true);
        expect(deepActiveElement()).not.toBe(area);
        await set(false);
        expect(deepActiveElement()).toBe(area);
    });

    it('not mid-press, where a new sweep starts: the release decides, and a new sweep keeps the focus off', async () => {
        const { area } = await chat();
        const set = switchableSelection();
        await set(true);
        press('pointerdown');
        await set(false);
        expect(deepActiveElement()).not.toBe(area);
        await set(true);
        press('pointerup');
        await new Promise((r) => setTimeout(r, 10));
        expect(deepActiveElement()).not.toBe(area);
    });

    it('a press that only let go of them gives the caret back at its release', async () => {
        const { area } = await chat();
        const set = switchableSelection();
        await set(true);
        press('pointerdown');
        await set(false);
        press('pointerup');
        await new Promise((r) => setTimeout(r, 10));
        expect(deepActiveElement()).toBe(area);
    });

    it("a sweep's changes are read once, at the release: reading walks every shadow root", async () => {
        const { area } = await chat();
        const set = switchableSelection();
        const reads = () => vi.mocked(document.getSelection).mock.calls.length;
        await set(true);
        press('pointerdown');
        const before = reads();
        await set(false);
        await set(true);
        await set(false);
        expect(reads()).toBe(before);
        press('pointerup');
        await new Promise((r) => setTimeout(r, 10));
        expect(reads()).toBe(before + 1);
        expect(deepActiveElement()).toBe(area);
    });

    it('a change while the focus is in a field is the caret of that field, and is not read', async () => {
        const { area } = await chat();
        const set = switchableSelection();
        const reads = () => vi.mocked(document.getSelection).mock.calls.length;
        area.focus();
        const before = reads();
        await set(true);
        await set(false);
        expect(reads()).toBe(before);
        expect(deepActiveElement()).toBe(area);
    });
});
