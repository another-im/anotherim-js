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

