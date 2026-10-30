// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountXmlConsoleEvent } from '../src/protocol/generated/api.js';
import { XmlConsole, type ConsoleSource } from '../src/state/xml-console.js';
import type { AimXmlConsole } from '../src/views/sheets/xml-console.js';
import '../src/views/sheets/xml-console.js';

/*
 * The console with no store to toast through (its own window): the bar's
 * word after a Copy goes again after a moment, a clipboard that refuses is
 * said; and with a capture of a few elements the list keeps only what the
 * capture holds as the traffic runs past it.
 */

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

function fakeSource() {
    const fns = new Set<(e: AccountXmlConsoleEvent) => void>();
    const source: ConsoleSource = {
        onXmlConsole: (_acc, fn) => {
            fns.add(fn);
            return () => fns.delete(fn);
        },
        accountXmlConsole: async (_acc, enabled) => ({ enabled }),
    };
    const emit = (xml: string) => {
        for (const fn of fns) fn({ acc: ACC, dir: 'in', xml, bytes: xml.length, ts: Date.now() } as AccountXmlConsoleEvent);
    };
    return { source, emit };
}

describe('the console in a window of its own', () => {
    it("says Copied for a moment, and Could not copy when the clipboard refuses", async () => {
        const { source, emit } = fakeSource();
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.source = source;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.live).toBeInstanceOf(XmlConsole);
        emit('<a/>');
        await Promise.resolve();
        await el.updateComplete;
        const root = el.shadowRoot!;
        let refuse = false;
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: async () => (refuse ? Promise.reject(new Error('denied')) : undefined) },
            configurable: true,
        });
        vi.useFakeTimers();
        root.querySelector<HTMLButtonElement>('.copy-one')!.click();
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(root.querySelector('.copied')!.textContent).toBe('Copied');
        await vi.advanceTimersByTimeAsync(2300);
        await el.updateComplete;
        expect(root.querySelector('.copied')).toBeNull();
        // Refused, and the old copy command refuses too.
        refuse = true;
        (document as unknown as { execCommand?: () => boolean }).execCommand = () => false;
        root.querySelector<HTMLButtonElement>('.copy-one')!.click();
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(root.querySelector('.copied')!.textContent).toBe('Could not copy');
        delete (document as unknown as { execCommand?: () => boolean }).execCommand;
        el.remove();
    });

    it('a capture of a few elements keeps only those as the traffic runs past', async () => {
        const { source, emit } = fakeSource();
        const capture = new XmlConsole(source, ACC, 3);
        await capture.open();
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.capture = capture;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        for (let i = 0; i < 8; i++) {
            emit(`<m n='${i}'/>`);
            await Promise.resolve();
            await el.updateComplete;
        }
        const shown = [...el.shadowRoot!.querySelectorAll('.entry pre')].map((p) => p.textContent);
        expect(shown).toEqual(["<m n='5'/>", "<m n='6'/>", "<m n='7'/>"]);
        el.remove();
        // The capture is the main window's: it stays open behind the element.
        expect(capture.enabled).toBe(true);
    });
});

describe('the list under a catch-up', () => {
    it('lays out only the elements on screen: each row skips its layout and paint while off it', () => {
        const styles = (customElements.get('aim-xml-console') as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles;
        const css = styles.map((x) => x.cssText).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
        const entry = /\n\s*\.entry \{([^}]*)\}/.exec(css)?.[1] ?? '';
        expect(entry).toMatch(/content-visibility:\s*auto/);
        expect(entry).toMatch(/contain-intrinsic-size:\s*auto \d+px/);
    });
});
