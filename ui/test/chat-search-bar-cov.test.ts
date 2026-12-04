// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../src/state/store.js';
import { chatSearch } from '../src/state/chat-search.js';
import { selection } from '../src/state/selection.js';
import '../src/views/chat-search-bar.js';
import type { AimChatSearchBar } from '../src/views/chat-search-bar.js';

/*
 * The search bar over an open chat (views/chat-search-bar.ts): the Server
 * leg only where the archive can search, Enter and Shift+Enter stepping
 * through the hits, Esc closing.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

function hit(ts: number) {
    return {
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: `duck ${ts}`, matches: [{ offset: 0, length: 4 }] },
    };
}

/** Just the store the search reads: the open chat, its api and history, and one feature of each kind. */
function fakeStore(fulltext: boolean) {
    const features = new Map<string, unknown>();
    const searches: Array<Record<string, unknown>> = [];
    const gone: number[] = [];
    const store = {
        state: { activeAccount: ACC, openChat: PAVEL, connState: { [ACC]: 'connected' } },
        subscribe: () => () => {},
        feature<T>(name: string, make: (s: Store) => T): T {
            if (!features.has(name)) features.set(name, make(store as unknown as Store));
            return features.get(name) as T;
        },
        api: {
            mamFulltextSupported: async () => fulltext,
            messageSearch: async (_acc: string, args: Record<string, unknown>) => {
                searches.push(args);
                return { messages: [hit(30), hit(20), hit(10)], complete: true, last: 10 };
            },
            messageCancel: () => {},
        },
        history: {
            highlightMatches: () => {},
            gotoTimestamp: (ts: number) => gone.push(ts),
        },
    };
    return { store: store as unknown as Store, searches, gone };
}

async function bar(fulltext: boolean) {
    const f = fakeStore(fulltext);
    chatSearch(f.store).open();
    const el = document.createElement('aim-chat-search-bar') as AimChatSearchBar;
    el.store = f.store;
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;
    const root = el.shadowRoot!;
    const input = root.querySelector('input')!;
    const key = (k: string, init: KeyboardEventInit = {}) => {
        const e = new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init });
        input.dispatchEvent(e);
        return e;
    };
    const count = () => root.querySelector('.count')!.textContent!.trim();
    return { ...f, el, root, input, key, count };
}

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
});

describe('<aim-chat-search-bar>', () => {
    it('has no Server leg where the archive cannot search', async () => {
        const b = await bar(false);
        expect(b.root.querySelector('.server')).toBeNull();
    });

    it("offers the server's archive where it can search, pressed once turned on, and searches both", async () => {
        const b = await bar(true);
        const server = b.root.querySelector<HTMLButtonElement>('.server')!;
        expect(server.textContent!.trim()).toBe('Server');
        expect(server.title).toBe("Also search the server's archive");
        expect(server.getAttribute('aria-pressed')).toBe('false');
        b.input.value = 'duck';
        b.input.dispatchEvent(new Event('input'));
        server.click();
        await b.el.updateComplete;
        expect(server.getAttribute('aria-pressed')).toBe('true');
        expect(b.searches.at(-1)).toMatchObject({ query: 'duck', source: 'both' });
    });

    it('steps older on Enter, newer on Shift+Enter, ignores Enter mid-composition, and Esc closes', async () => {
        const b = await bar(false);
        b.input.value = 'duck';
        b.input.dispatchEvent(new Event('input'));
        // Enter before the pause: searches at once.
        const enter = b.key('Enter');
        expect(enter.defaultPrevented).toBe(true);
        await Promise.resolve();
        await b.el.updateComplete;
        expect(b.count()).toBe('1/3');
        expect(b.gone).toEqual([30]);
        b.key('Enter');
        b.key('Enter');
        await b.el.updateComplete;
        expect(b.count()).toBe('3/3');
        b.key('Enter', { shiftKey: true });
        await b.el.updateComplete;
        expect(b.count()).toBe('2/3');
        expect(b.gone).toEqual([30, 20, 10, 20]);
        const composing = b.key('Enter', { isComposing: true });
        expect(composing.defaultPrevented).toBe(false);
        expect(b.count()).toBe('2/3');
        // Another key is the box's own.
        expect(b.key('a').defaultPrevented).toBe(false);
        expect(chatSearch(b.store).state.open).toBe(true);
        const outside = vi.fn();
        b.el.addEventListener('keydown', outside);
        const esc = b.key('Escape');
        expect(esc.defaultPrevented).toBe(true);
        expect(outside).not.toHaveBeenCalled();
        expect(chatSearch(b.store).state.open).toBe(false);
    });

    // The user, 2026-11-26: the search's close sat at the bar's far left
    // and the window's at the header's right, and closing the search closed
    // the app. Its close is now inside the box, at its end, and closes the
    // search alone.
    it('has its own close inside the box, after the words, that closes the search only', async () => {
        const b = await bar(true);
        const close = b.root.querySelector<HTMLButtonElement>('.field > button.close')!;
        expect(close.title).toBe('Close search');
        expect(b.input.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // Nothing of the bar before the box: the close no longer leads it.
        expect([...b.root.children].find((e) => e.localName !== 'style')?.classList.contains('field')).toBe(true);
        expect(b.root.querySelectorAll('button[title="Close search"]')).toHaveLength(1);
        close.click();
        expect(chatSearch(b.store).state.open).toBe(false);
        expect(b.store.state.openChat).toBe(PAVEL);
    });

    it('Esc with messages picked clears them first and keeps the search, the next Esc closes it', async () => {
        const b = await bar(false);
        const sel = selection(b.store);
        sel.toggle(hit(30) as never);
        expect(sel.count).toBe(1);
        expect(b.key('Escape').defaultPrevented).toBe(true);
        expect(sel.count).toBe(0);
        expect(chatSearch(b.store).state.open).toBe(true);
        b.key('Escape');
        expect(chatSearch(b.store).state.open).toBe(false);
    });
});
