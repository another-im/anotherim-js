// @vitest-environment happy-dom
// The hook first, as main.ts has it: every class below is defined after it.
import {
    CUSTOM_CSS_KEY,
    CUSTOM_CSS_MAX,
    customCss,
    customCssRemoved,
    customCssSafeMode,
    customCssSheet,
    installCustomCss,
    onCustomCss,
    remoteRefs,
    resetCustomCss,
    safeModeAsked,
    sanitizeCss,
    setCustomCss,
} from '../src/state/custom-css.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LitElement, css, html } from 'lit';

/*
 * Custom CSS (state/custom-css.ts, Expert settings; the user, 2026-11-22):
 * kept on this device, one constructable sheet adopted by the document and
 * appended to every Lit component's styles, live; nothing in it may load
 * from the network; a cap; Reset; safe mode.
 */

const sheetText = () => [...(customCssSheet()?.cssRules ?? [])].map((r) => r.cssText).join('\n');

class CssEarly extends LitElement {
    static override styles = css`
        .x {
            color: red;
        }
    `;
    override render() {
        return html`<span class="x">early</span>`;
    }
}
customElements.define('aim-css-early', CssEarly);

afterEach(() => {
    resetCustomCss();
    installCustomCss('');
    document.body.replaceChildren();
});

describe('the sanitizer', () => {
    it('keeps plain rules as they are, comments dropped', () => {
        const r = sanitizeCss(':root { --radius-bubble: 14px; } /* note */ .row { padding: 2px }');
        expect(r.removed).toEqual([]);
        expect(r.css).toBe(':root { --radius-bubble: 14px; }  .row { padding: 2px }');
    });

    it('drops @import, in any spelling', () => {
        for (const s of ['@import url(https://e.example/x.css);', '@import "https://e.example/x.css";', '@IMPORT "x.css";', '@\\69mport "x.css";']) {
            const r = sanitizeCss(`${s}\n.a { color: red; }`);
            expect(r.removed, s).toContain('@import');
            expect(r.css, s).not.toMatch(/import/i);
            expect(r.css, s).toContain('.a { color: red; }');
        }
    });

    it('drops a declaration whose url() is not data: or a fragment, and keeps its neighbours', () => {
        const r = sanitizeCss('.a { color: red; background: url(https://tracker.example/p.png) no-repeat; margin: 0 }');
        expect(r.removed).toEqual(['https://tracker.example/p.png']);
        expect(r.css).toBe('.a { color: red; margin: 0 }');
        expect(sanitizeCss('.a { background: url("//cdn.example/x.png") }').css).toBe('.a {}');
        expect(sanitizeCss(".a { background: url('x.png') }").removed).toEqual(['x.png']);
    });

    it('keeps data: URLs, a ; inside them included, and #fragments', () => {
        const ok = '.a { background: url(data:image/png;base64,AAAA); filter: url(#blur); mask: url("data:image/svg+xml;utf8,<svg/>") }';
        expect(sanitizeCss(ok)).toEqual({ css: ok, removed: [] });
    });

    it('catches escapes, upper case and image-set / src strings', () => {
        expect(sanitizeCss('.a { background: \\75 rl(https://e.example/a) }').removed).toEqual(['https://e.example/a']);
        expect(sanitizeCss('.a { background: URL(https://e.example/a) }').css).toBe('.a {}');
        expect(sanitizeCss('.a { background: url("\\68ttps://e.example/a") }').css).toBe('.a {}');
        expect(sanitizeCss('.a { background: image-set("https://e.example/a.png" 1x) }').removed).toEqual(['https://e.example/a.png']);
        expect(sanitizeCss('.a { background: -webkit-image-set("a.png" 1x, "data:image/png;base64,AA" 2x) }').removed).toEqual(['a.png']);
        expect(sanitizeCss('.a { background: image-set("data:image/png;base64,AA" 1x) }').removed).toEqual([]);
    });

    it('drops a custom property that would carry a remote url() into var()', () => {
        const r = sanitizeCss(':root { --pic: url(https://e.example/p.png); --ok: 1px } .a { background: var(--pic) }');
        expect(r.css).not.toContain('https');
        expect(r.css).toContain('--ok: 1px');
    });

    it('drops a whole @font-face whose src loads, nested braces and all', () => {
        const r = sanitizeCss('@font-face { font-family: X; src: url(https://fonts.example/x.woff2) } .b { color: blue }');
        expect(r.removed).toEqual(['https://fonts.example/x.woff2']);
        expect(r.css).toBe('@font-face { font-family: X;} .b { color: blue }');
        const block = sanitizeCss('@media (min-width: 1px) { .a { background: url(http://e.example/a) } .c { color: red } }');
        expect(block.css).toBe('@media (min-width: 1px) { .a {} .c { color: red } }');
        const prelude = sanitizeCss('@document url(https://e.example/) { .a { color: red } } .k { color: blue }');
        expect(prelude.css).toBe('.k { color: blue }');
    });

    it('is not fooled by a ; or } in a string, or an unclosed one', () => {
        expect(sanitizeCss('.a::after { content: "; } url(https://x)"; }').css).toBe('.a::after { }');
        expect(sanitizeCss('.a::after { content: "a;b"; color: red }')).toEqual({ css: '.a::after { content: "a;b"; color: red }', removed: [] });
        expect(sanitizeCss('.a { background: url(https://x').css).not.toContain('https');
    });

    it('lists each removal once', () => {
        expect(remoteRefs('url(a) url(a) url(b)')).toEqual(['a', 'a', 'b']);
        expect(sanitizeCss('.a { b: url(a) } .c { d: url(a) }').removed).toEqual(['a']);
    });
});

describe('the stylesheet', () => {
    it('is kept on this device, applied, and the document adopts it', () => {
        installCustomCss('');
        expect(document.adoptedStyleSheets).toContain(customCssSheet());
        const heard = vi.fn();
        const off = onCustomCss(heard);
        setCustomCss('.mine { color: rgb(1, 2, 3); }');
        off();
        expect(localStorage.getItem(CUSTOM_CSS_KEY)).toBe('.mine { color: rgb(1, 2, 3); }');
        expect(customCss()).toBe('.mine { color: rgb(1, 2, 3); }');
        expect(sheetText()).toContain('.mine');
        expect(heard).toHaveBeenCalledTimes(1);
    });

    it('is applied from storage at start', () => {
        localStorage.setItem(CUSTOM_CSS_KEY, '.stored { color: red; }');
        installCustomCss('');
        expect(sheetText()).toContain('.stored');
    });

    it('reaches a shadow root drawn before the change, live', async () => {
        const el = document.createElement('aim-css-early') as CssEarly;
        document.body.append(el);
        await el.updateComplete;
        expect(el.shadowRoot!.adoptedStyleSheets).toContain(customCssSheet());
        // Last, after the component's own, so a tie is the user's.
        expect(el.shadowRoot!.adoptedStyleSheets.at(-1)).toBe(customCssSheet());
        setCustomCss('.x { color: rgb(0, 128, 0); }');
        expect([...el.shadowRoot!.adoptedStyleSheets.at(-1)!.cssRules].map((r) => r.cssText).join()).toContain('.x');
        const span = el.shadowRoot!.querySelector('.x')!;
        expect(getComputedStyle(span).color).toBe('rgb(0, 128, 0)');
    });

    it('reaches a component defined and made later, once', async () => {
        setCustomCss('.y { color: blue; }');
        class CssLate extends LitElement {
            static override styles = [css`.y { color: red; }`, css`.z { color: red; }`];
            override render() {
                return html`<span class="y">late</span>`;
            }
        }
        customElements.define('aim-css-late', CssLate);
        class CssLater extends CssLate {}
        customElements.define('aim-css-later', CssLater);
        const el = document.createElement('aim-css-later') as CssLater;
        document.body.append(el);
        await el.updateComplete;
        const sheets = el.shadowRoot!.adoptedStyleSheets;
        expect(sheets.filter((s) => s === customCssSheet())).toHaveLength(1);
        expect(sheets.at(-1)).toBe(customCssSheet());
    });

    it('takes out what loads, and says what', () => {
        expect(setCustomCss('@import "x.css"; .a { background: url(https://e.example/p.png) }')).toEqual(['@import', 'https://e.example/p.png']);
        expect(customCssRemoved()).toEqual(['@import', 'https://e.example/p.png']);
        expect(sheetText()).not.toContain('https');
        // Kept as typed, so the editor shows what the user wrote.
        expect(customCss()).toContain('@import');
        setCustomCss('.a { color: red }');
        expect(customCssRemoved()).toEqual([]);
    });

    it('is capped at 64 KB', () => {
        expect(CUSTOM_CSS_MAX).toBe(65536);
        const big = `.a { color: red; }${' '.repeat(CUSTOM_CSS_MAX)}.b { color: blue; }`;
        setCustomCss(big);
        expect(customCss().length).toBe(CUSTOM_CSS_MAX);
        expect(sheetText()).toContain('.a');
        expect(sheetText()).not.toContain('.b');
        localStorage.setItem(CUSTOM_CSS_KEY, big);
        expect(customCss().length).toBe(CUSTOM_CSS_MAX);
    });

    it('Reset clears the text and the sheet', () => {
        setCustomCss('.a { color: red; }');
        resetCustomCss();
        expect(localStorage.getItem(CUSTOM_CSS_KEY)).toBeNull();
        expect(customCss()).toBe('');
        expect(sheetText()).toBe('');
    });

    it('safe mode (?nocss) keeps the text and applies nothing', () => {
        expect(safeModeAsked('?nocss')).toBe(true);
        expect(safeModeAsked('?acc=a&nocss=1')).toBe(true);
        expect(safeModeAsked('?nocss=0')).toBe(false);
        expect(safeModeAsked('')).toBe(false);
        localStorage.setItem(CUSTOM_CSS_KEY, '.a { color: red; }');
        installCustomCss('?nocss');
        expect(customCssSafeMode()).toBe(true);
        expect(sheetText()).toBe('');
        setCustomCss('.b { color: red; }');
        expect(sheetText()).toBe('');
        expect(customCss()).toBe('.b { color: red; }');
        installCustomCss('');
        expect(customCssSafeMode()).toBe(false);
        expect(sheetText()).toContain('.b');
    });
});
