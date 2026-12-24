// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { html, render } from 'lit';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StyledBlock } from '../src/protocol/model.js';
import { contrast } from '../src/state/accent.js';
import { codeLang } from '../src/views/code-highlight.js';
import { styled } from '../src/views/styled.js';

/*
 * Issue #256: a ``` block whose fence names a language is coloured once it
 * comes into view, the text in it byte for byte what it was; one that names
 * none, or one not known, is drawn as before.
 */

/** The page's IntersectionObserver, its answers given by hand. */
class Seen {
    static all: Seen[] = [];
    els = new Set<Element>();
    constructor(readonly cb: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
        Seen.all.push(this);
    }
    observe(el: Element) {
        this.els.add(el);
    }
    unobserve(el: Element) {
        this.els.delete(el);
    }
}
vi.stubGlobal('IntersectionObserver', Seen);

const waits = (el: Element) => Seen.all.some((o) => o.els.has(el));
const show = (el: Element) => {
    for (const o of Seen.all) if (o.els.has(el)) o.cb([{ target: el, isIntersecting: true }]);
};
/** Until the block is coloured, however busy the machine. */
const coloured = (code: Element) => vi.waitFor(() => expect(code.querySelector('span')).toBeTruthy(), 10_000);
/** Time enough for a colour that must not come. */
const settle = () => new Promise((done) => setTimeout(done, 30));

const CODE = 'const a = "<b>&amp;</b>"; // <img src=x onerror=alert(1)>\n\treturn a;\n';
const pre = (lang: string | undefined, text = CODE): StyledBlock => ({ kind: 'pre', text, ...(lang === undefined ? {} : { lang }), fence: true });

let box: HTMLElement;
const draw = (...blocks: StyledBlock[]) => {
    render(html`<div>${styled(blocks, [], () => {})}</div>`, box);
    return box.querySelector('pre.pre code')!;
};

// Fetched before, so that `settle` measures the colouring and not the import.
beforeAll(() => import('../src/views/code-tokens.js'));
beforeEach(() => {
    box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => {
    document.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
});

describe('a block that names its language', () => {
    it('is plain until it is in view, then coloured, its text the same and never markup', async () => {
        const code = draw(pre('js'));
        expect(code.textContent).toBe(CODE);
        await settle();
        expect(code.querySelector('span')).toBeNull();
        show(code);
        await coloured(code);
        expect(code.querySelector('.c-keyword')?.textContent).toBe('const');
        expect(code.querySelector('.c-string')?.textContent).toBe('"<b>&amp;</b>"');
        expect(code.textContent).toBe(CODE);
        expect(code.querySelector('b, img')).toBeNull();
        expect([...code.querySelectorAll('*')].every((e) => e.localName === 'span' && e.getAttributeNames().join() === 'class')).toBe(true);
    });

    it('keeps its nodes when the row draws again, and is coloured at once when it is drawn anew', async () => {
        const block = pre('js');
        const code = draw(block);
        show(code);
        await coloured(code);
        const span = code.querySelector('span');
        draw({ ...block });
        expect(code.querySelector('span')).toBe(span);
        render(html``, box);
        expect(draw(block).querySelector('.c-keyword')).toBeTruthy();
    });

    it('an edit draws the new words, coloured in their turn', async () => {
        const code = draw(pre('js'));
        show(code);
        await coloured(code);
        draw(pre('js', 'let b;'));
        expect(code.textContent).toBe('let b;');
        show(code);
        await coloured(code);
        expect(code.querySelector('.c-keyword')?.textContent).toBe('let');
        draw(pre('tcl', 'let b;'));
        expect(box.querySelector('pre.pre code')!.innerHTML.replace(/<!--.*?-->/g, '')).toBe('let b;');
    });

    it('Ctrl+A in it still picks the whole block, and words picked wait for no colour under them', async () => {
        const code = draw(pre('js'));
        const frame = code.closest('pre')!;
        const all = () => frame.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }));
        all();
        show(code);
        await settle();
        expect(code.querySelector('span')).toBeNull();
        expect(document.getSelection()!.toString()).toBe(CODE);
        document.getSelection()!.removeAllRanges();
        await vi.waitFor(() => expect(code.querySelector('span')).toBeTruthy(), 10_000);
        all();
        expect(document.getSelection()!.getRangeAt(0).toString()).toBe(CODE);
    });

    it('one gone from the page is no longer waited for', () => {
        const code = draw(pre('js'));
        expect(waits(code)).toBe(true);
        render(html``, box);
        expect(waits(code)).toBe(false);
    });

    it('a very long one, and one of too many pieces, stay plain', async () => {
        for (const text of ['if (a) b;\n'.repeat(2500), '1 '.repeat(9000)]) {
            const code = draw(pre('js', text));
            show(code);
            await settle();
            expect(code.querySelector('span')).toBeNull();
            expect(code.textContent).toBe(text);
        }
    });

    it('a block in a quote is coloured too', async () => {
        const code = draw({ kind: 'quote', depth: 1, blocks: [pre('js')] });
        show(code);
        await coloured(code);
        expect(code.querySelector('.c-keyword')).toBeTruthy();
    });
});

describe('a block that names none, or one not known', () => {
    it('is drawn as before: the text alone, no class, nothing waited for', () => {
        for (const lang of [undefined, '', 'tcl', 'constructor', '__proto__', 'text']) {
            const code = draw(pre(lang));
            expect(code.children.length, String(lang)).toBe(0);
            expect(code.textContent).toBe(CODE);
            expect(waits(code)).toBe(false);
            expect(code.closest('pre')!.classList.contains('pre--code')).toBe(false);
        }
    });
    it('the names a fence may give', () => {
        expect(['js', ' JavaScript ', 'ts title="a.ts"', 'sh', 'golang', 'html', 'yml', 'patch'].map(codeLang)).toEqual(['js', 'js', 'ts', 'bash', 'go', 'xml', 'yaml', 'diff']);
    });
});

describe('the six colours', () => {
    const css = readFileSync('src/styles/theme.css', 'utf8');
    const own = readFileSync('src/views/styled.ts', 'utf8');
    it.each(['night', 'day'])('%s: each, and the words and the language beside them, 4.5:1 off the ground such a block has in every bubble', (theme) => {
        const t: Record<string, string> = {};
        for (const m of css.matchAll(new RegExp(`\\[data-theme=['"]${theme}['"]\\]\\s*\\{([^}]*)\\}`, 'g'))) {
            for (const d of m[1]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) t[d[1]!] = d[2]!.trim();
        }
        const chat = (k: string) => t[`--chat-${k}`] ?? t[`--${k}`]!;
        const inks = Object.entries(t).filter(([k]) => k.startsWith('--code-'));
        expect(inks.length).toBe(6);
        for (const [k, ink] of [...inks, ['words', chat('text-primary')], ['language', chat('text-dim')]] as const) {
            expect(contrast(ink, chat('field')), `${k} ${ink}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(own).toMatch(/\.pre--code \{\s*--field: var\(--chat-field\);/);
    });
});
