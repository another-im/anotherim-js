// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import '../src/views/sheets/message-text.js';
import type { AimMessageText } from '../src/views/sheets/message-text.js';
import { fakeBackend } from './fake-transport.js';

/*
 * "Select text" in the engines that do not show a shadow root's selection
 * as Chromium does: WebKit's composed ranges, a plain document range, and
 * an engine that will not select inside the sheet at all. Copy takes what
 * was picked inside the block there too, or the whole text.
 */

const TEXT = 'Hello there, world';

afterEach(() => {
    vi.restoreAllMocks();
    const doc = document.getSelection()!;
    delete (doc as { getComposedRanges?: unknown }).getComposedRanges;
    doc.removeAllRanges();
    document.body.innerHTML = '';
});

interface Opened {
    el: AimMessageText;
    block: HTMLElement;
    words: Text;
    copied: string[];
    copy: () => void;
}

/** The sheet's element, its shadow root's own selection replaced before it first renders. */
async function opened(ownSelection: 'none' | 'throws' | 'chromium'): Promise<Opened> {
    const { backend } = await fakeBackend();
    const store = new Store(backend);
    const copied: string[] = [];
    store.ui.copy = async (text: string) => {
        copied.push(text);
    };
    const el = document.createElement('aim-message-text') as AimMessageText;
    el.store = store;
    el.text = TEXT;
    document.body.append(el);
    Object.defineProperty(el.shadowRoot!, 'getSelection', {
        configurable: true,
        value:
            ownSelection === 'none'
                ? undefined
                : ownSelection === 'chromium'
                  ? () => document.getSelection()
                  : () => {
                        throw new Error('no view of the shadow root');
                    },
    });
    await el.updateComplete;
    const block = el.shadowRoot!.querySelector<HTMLElement>('.text')!;
    const words = [...block.childNodes].find((n) => n.nodeType === Node.TEXT_NODE) as Text;
    const button = el.shadowRoot!.querySelector<HTMLButtonElement>('button[slot="actions"]')!;
    return { el, block, words, copied, copy: () => button.click() };
}

function staticRange(node: Node, from: number, to: number) {
    return { startContainer: node, startOffset: from, endContainer: node, endOffset: to, collapsed: from === to };
}

describe("Select text through the shadow root's own selection (Chromium)", () => {
    it('reads the pick inside the block, a collapsed one as none, and one outside through the document', async () => {
        const o = await opened('chromium');
        expect(o.el.picked()).toBe(TEXT);
        const doc = document.getSelection()!;
        const pick = (node: Node, from: number, to: number) => {
            const r = document.createRange();
            r.setStart(node, from);
            r.setEnd(node, to);
            doc.removeAllRanges();
            doc.addRange(r);
            document.dispatchEvent(new Event('selectionchange'));
        };
        pick(o.words, 6, 11);
        expect(o.el.picked()).toBe('there');
        pick(o.words, 2, 2);
        expect(o.el.picked()).toBe('');
        o.copy();
        expect(o.copied).toEqual([TEXT]);
    });
});

describe('Select text through the document (WebKit)', () => {
    it('reads the pick through the composed ranges, in either of their call forms', async () => {
        const o = await opened('none');
        const doc = document.getSelection()!;
        // Picked whole on opening, through the window's selection.
        expect(doc.rangeCount).toBe(1);
        let ranges = [staticRange(o.words, 6, 11)];
        const asked: unknown[] = [];
        Object.defineProperty(doc, 'getComposedRanges', {
            configurable: true,
            value: (arg: unknown) => {
                asked.push(arg);
                // An engine of the older form takes the shadow root itself.
                if (arg && typeof arg === 'object' && 'shadowRoots' in arg) throw new TypeError('older form');
                return ranges;
            },
        });
        expect(o.el.picked()).toBe('there');
        expect(asked.length).toBe(2);
        expect(asked[1]).toBe(o.el.shadowRoot);
        // Collapsed inside the block: nothing picked, so Copy takes the whole text.
        ranges = [staticRange(o.words, 3, 3)];
        document.dispatchEvent(new Event('selectionchange'));
        expect(o.el.picked()).toBe('');
        o.copy();
        // The pick outside the block (the composed range elsewhere): the plain range says it is in the block.
        ranges = [staticRange(document.body, 0, 0)];
        expect(o.el.picked()).toBe(TEXT);
        expect(o.copied).toEqual([TEXT]);
    });

    it('falls back to the plain range when the composed ranges fail, and keeps the last pick when nothing is readable', async () => {
        const o = await opened('throws');
        const doc = document.getSelection()!;
        // The shadow root's view threw while opening: nothing was picked for the handles.
        expect(doc.rangeCount).toBe(0);
        expect(o.el.picked()).toBe('');
        o.copy();
        const range = document.createRange();
        range.setStart(o.words, 0);
        range.setEnd(o.words, 5);
        doc.addRange(range);
        Object.defineProperty(doc, 'getComposedRanges', {
            configurable: true,
            value: () => {
                throw new Error('not here');
            },
        });
        document.dispatchEvent(new Event('selectionchange'));
        expect(o.el.picked()).toBe('Hello');
        o.copy();
        // Now nothing can be read at all: the last pick inside the block stands.
        vi.spyOn(doc, 'getRangeAt').mockImplementation(() => {
            throw new Error('gone');
        });
        document.dispatchEvent(new Event('selectionchange'));
        expect(o.el.picked()).toBe('Hello');
        o.copy();
        expect(o.copied).toEqual([TEXT, 'Hello', 'Hello']);
    });

    it('a pick outside the block changes nothing; an engine that will not select leaves Copy taking it all', async () => {
        vi.spyOn(document, 'createRange').mockImplementationOnce(() => {
            throw new Error('no ranges in a shadow root');
        });
        const o = await opened('none');
        const doc = document.getSelection()!;
        expect(doc.rangeCount).toBe(0);
        expect(o.el.picked()).toBe('');
        const outside = document.createElement('p');
        outside.textContent = 'elsewhere';
        document.body.append(outside);
        const range = document.createRange();
        range.selectNodeContents(outside);
        doc.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        expect(o.el.picked()).toBe('');
        o.copy();
        expect(o.copied).toEqual([TEXT]);
    });
});
