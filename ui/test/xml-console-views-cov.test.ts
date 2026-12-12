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

describe('the list following what comes in', () => {
    /** The list's geometry, which happy-dom has none of: 50 px a row in a 100 px box, scrollTop held inside it. */
    function geometry(el: AimXmlConsole) {
        const log = el.shadowRoot!.querySelector<HTMLElement>('.log')!;
        let top = 0;
        const height = () => el.shadowRoot!.querySelectorAll('.entry').length * 50;
        Object.defineProperty(log, 'scrollHeight', { get: height, configurable: true });
        Object.defineProperty(log, 'clientHeight', { get: () => 100, configurable: true });
        Object.defineProperty(log, 'scrollTop', {
            get: () => top,
            set: (v: number) => (top = Math.max(0, Math.min(v, height() - 100))),
            configurable: true,
        });
        const scrollTo = (v: number) => {
            log.scrollTop = v;
            log.dispatchEvent(new Event('scroll'));
        };
        return { log, scrollTo, bottom: () => height() - 100 };
    }

    async function mount() {
        const { source, emit } = fakeSource();
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.source = source;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const g = geometry(el);
        const add = async (n: number) => {
            for (let i = 0; i < n; i++) emit(`<m n='${i}'/>`);
            await Promise.resolve();
            await el.updateComplete;
        };
        return { el, add, ...g };
    }

    it('at the foot, new elements keep it there and no arrow shows', async () => {
        const { el, add, log, bottom } = await mount();
        await add(6);
        expect(el.following).toBe(true);
        expect(log.scrollTop).toBe(bottom());
        await add(4);
        expect(log.scrollTop).toBe(bottom());
        expect(el.shadowRoot!.querySelector('.latest')).toBeNull();
    });

    it('scrolled up, it stays put and shows the arrow; the arrow takes it to the foot and follows again', async () => {
        const { el, add, log, scrollTo, bottom } = await mount();
        await add(10);
        scrollTo(120);
        await el.updateComplete;
        expect(el.following).toBe(false);
        const arrow = el.shadowRoot!.querySelector<HTMLButtonElement>('.log-box > button.latest')!;
        expect(arrow).not.toBeNull();
        expect(arrow.getAttribute('aria-label')).toBe('Jump to the latest message');
        await add(5);
        expect(log.scrollTop).toBe(120);
        arrow.click();
        await el.updateComplete;
        expect(el.following).toBe(true);
        expect(log.scrollTop).toBe(bottom());
        expect(el.shadowRoot!.querySelector('.latest')).toBeNull();
        await add(3);
        expect(log.scrollTop).toBe(bottom());
    });

    it('scrolled back down by hand, it follows again', async () => {
        const { el, add, log, scrollTo, bottom } = await mount();
        await add(10);
        scrollTo(0);
        await el.updateComplete;
        expect(el.following).toBe(false);
        // Down, but not yet at the foot: still not following.
        scrollTo(200);
        await el.updateComplete;
        expect(el.following).toBe(false);
        scrollTo(bottom());
        await el.updateComplete;
        expect(el.following).toBe(true);
        expect(el.shadowRoot!.querySelector('.latest')).toBeNull();
        await add(2);
        expect(log.scrollTop).toBe(bottom());
    });
});

describe('the four buttons and the toggles at any width', () => {
    /** Lays the row out: each button `word` wide with its word, 32 without; the row `row` wide; the filter `filter` wide. */
    function layout(el: AimXmlConsole, row: number, word: number, filter: number) {
        const r = el.shadowRoot!;
        const actions = r.querySelector<HTMLElement>('.actions-row')!;
        Object.defineProperty(actions, 'clientWidth', { get: () => row, configurable: true });
        for (const b of actions.querySelectorAll<HTMLElement>(':scope > button'))
            Object.defineProperty(b, 'offsetWidth', { get: () => (actions.dataset.fit === 'icons' ? 32 : word), configurable: true });
        const f = r.querySelector<HTMLElement>('.filter')!;
        Object.defineProperty(f, 'offsetWidth', { get: () => filter, configurable: true });
    }

    async function mount() {
        const { source } = fakeSource();
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.source = { ...source, accountSendRaw: async () => undefined };
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('keeps every glyph: glyph and word where all four words fit, the glyph alone where not', async () => {
        const el = await mount();
        const r = el.shadowRoot!;
        const fitOf = (sel: string) => r.querySelector(sel)!.getAttribute('data-fit');
        // Wide: glyph and word, the toggles with their words.
        layout(el, 600, 100, 300);
        el.refit();
        await el.updateComplete;
        expect([fitOf('.actions-row'), fitOf('.filter-row')]).toEqual(['full', 'full']);
        const buttons = [...r.querySelectorAll('.actions-row > button')];
        expect(buttons).toHaveLength(4);
        for (const b of buttons) {
            expect(b.querySelector('svg')).not.toBeNull();
            expect(b.getAttribute('aria-label')).toBe(b.querySelector('.label')!.textContent);
            expect(b.getAttribute('title')).toBe(b.getAttribute('aria-label'));
        }
        // Narrow: the glyphs alone, never the words alone; the filter keeps its room.
        layout(el, 300, 100, 90);
        el.refit();
        await el.updateComplete;
        expect([fitOf('.actions-row'), fitOf('.filter-row')]).toEqual(['icons', 'icons']);
        // Wide again: the words come back.
        layout(el, 600, 100, 300);
        el.refit();
        await el.updateComplete;
        expect(fitOf('.actions-row')).toBe('full');
        // No style hides a button's glyph, whatever the fit.
        const styles = (customElements.get('aim-xml-console') as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles;
        const css = styles.map((x) => x.cssText).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(css).not.toMatch(/data-fit[^{]*svg/);
        expect(css).not.toMatch(/data-fit='text'/);
        el.remove();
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
