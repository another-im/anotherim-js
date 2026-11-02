// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULTS, ENTER_MODE, doubleEnter, mobileEnter, newlineEnter } from '../src/state/preferences.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';

/*
 * "Send with a double Enter", anotherim-tui's compose mode (its `enter_mode`
 * 1): Enter adds a line and arms the send, the next Enter takes the line back
 * off and sends; anything else in between disarms it. Off, the platform
 * decides (the user, 2026-11-01): on a desktop Enter sends and Shift+Enter
 * adds a line; on a phone or a tablet ("new line") Enter never sends,
 * Shift+Enter, Ctrl+Enter or Cmd+Enter sending instead.
 */

async function composer(init: Partial<AimComposer> = {}): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, init);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const area = (c: AimComposer) => c.shadowRoot!.querySelector('textarea')!;

/** Words into the field as a keyboard puts them, the caret after them. */
function type(c: AimComposer, text: string) {
    const a = area(c);
    a.value = text;
    a.setSelectionRange(text.length, text.length);
    a.dispatchEvent(new Event('input', { bubbles: true }));
}

function key(el: Element, k: string, mods: KeyboardEventInit = {}) {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, composed: true, ...mods });
    el.dispatchEvent(e);
    return e;
}

/** A line break a soft keyboard commits with no Enter keydown: the text, then `input` saying so. */
function softBreak(c: AimComposer, text: string) {
    const a = area(c);
    a.value = text;
    a.setSelectionRange(text.length, text.length);
    a.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertLineBreak' }));
}

function sends(c: AimComposer): string[] {
    const sent: string[] = [];
    c.addEventListener('compose', (e) => sent.push((e as CustomEvent<{ body: string }>).detail.body));
    return sent;
}

const hint = (c: AimComposer) => c.shadowRoot!.querySelector('.enter-hint');

afterEach(() => {
    document.body.innerHTML = '';
});

describe('the Enter key preference', () => {
    const settings = (v: string | undefined) => ({ settings: { get: (_k: string, d: string) => v ?? d } }) as never;

    it('is off by default, and only a stored 1 turns the double Enter on', () => {
        expect(DEFAULTS[ENTER_MODE]).toBe('0');
        expect(doubleEnter(null)).toBe(false);
        expect(doubleEnter(settings(undefined))).toBe(false);
        expect(doubleEnter(settings('1'))).toBe(true);
        // The three-way selector's other words are the platform's way now.
        expect(doubleEnter(settings('0'))).toBe(false);
        expect(doubleEnter(settings('2'))).toBe(false);
    });

    it('on a desktop Enter sends: no new-line mode, whatever was stored', () => {
        // happy-dom's agent is a desktop's.
        expect(mobileEnter()).toBe(false);
        expect(newlineEnter(null)).toBe(false);
        expect(newlineEnter(settings('2'))).toBe(false);
        expect(newlineEnter(settings('1'))).toBe(false);
    });

    it('a phone or a tablet is told by its agent, not its width', () => {
        const nav = (userAgent: string, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints });
        expect(mobileEnter(nav('Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36'))).toBe(true);
        expect(mobileEnter(nav('Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'))).toBe(true);
        // An iPad asking for the desktop site says Macintosh, with touch points.
        expect(mobileEnter(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/27.0 Safari/605.1.15', 5))).toBe(true);
        expect(mobileEnter(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/27.0 Safari/605.1.15', 0))).toBe(false);
        expect(mobileEnter(nav('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)'))).toBe(false);
        expect(mobileEnter(nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0 Safari/537.36'))).toBe(false);
        expect(mobileEnter(undefined)).toBe(false);
    });
});

describe('double Enter', () => {
    it('the first Enter adds a line and arms, the second sends without it', async () => {
        const c = await composer({ doubleEnter: true });
        const sent = sends(c);
        const a = area(c);
        type(c, 'hello');
        expect(key(a, 'Enter').defaultPrevented).toBe(true);
        await c.updateComplete;
        expect(a.value).toBe('hello\n');
        expect(sent).toEqual([]);
        expect(hint(c)?.textContent).toBe('Enter again to send');
        key(a, 'Enter');
        await c.updateComplete;
        expect(sent).toEqual(['hello']);
        expect(a.value).toBe('');
        expect(hint(c)).toBeNull();
    });

    it('a key between the two disarms; Enter after a trailing line at the end still sends', async () => {
        const c = await composer({ doubleEnter: true });
        const sent = sends(c);
        const a = area(c);
        type(c, 'one two');
        a.setSelectionRange(3, 3);
        key(a, 'Enter');
        expect(a.value).toBe('one\n two');
        key(a, 'ArrowRight');
        await c.updateComplete;
        expect(hint(c)).toBeNull();
        // Disarmed, and the caret is not at the end: another line, armed again.
        a.setSelectionRange(5, 5);
        key(a, 'Enter');
        expect(sent).toEqual([]);
        expect(a.value).toBe('one\n \ntwo');
        // Typing disarms too; then a line at the end, and Enter right after it sends.
        type(c, 'one\ntwo\n\n');
        await c.updateComplete;
        expect(hint(c)).toBeNull();
        key(a, 'Enter');
        expect(sent).toEqual(['one\ntwo']);
    });

    it('a tap or the field losing the caret disarms', async () => {
        const c = await composer({ doubleEnter: true });
        const a = area(c);
        type(c, 'hi');
        key(a, 'Enter');
        await c.updateComplete;
        expect(hint(c)).not.toBeNull();
        a.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
        await c.updateComplete;
        expect(hint(c)).toBeNull();
        type(c, 'hi');
        key(a, 'Enter');
        a.dispatchEvent(new FocusEvent('blur'));
        await c.updateComplete;
        expect(hint(c)).toBeNull();
    });

    it('Shift+Enter, Alt+Enter and Ctrl+J add a line and never arm', async () => {
        const c = await composer({ doubleEnter: true });
        const sent = sends(c);
        const a = area(c);
        type(c, 'a');
        a.setSelectionRange(0, 0);
        // Shift+Enter is the field's own line break.
        expect(key(a, 'Enter', { shiftKey: true }).defaultPrevented).toBe(false);
        expect(key(a, 'Enter', { altKey: true }).defaultPrevented).toBe(true);
        a.setSelectionRange(0, 0);
        expect(key(a, 'j', { ctrlKey: true }).defaultPrevented).toBe(true);
        await c.updateComplete;
        expect(a.value).toBe('\n\na');
        expect(hint(c)).toBeNull();
        // Twice more: still only lines, nothing sent.
        a.setSelectionRange(0, 0);
        key(a, 'Enter', { altKey: true });
        a.setSelectionRange(0, 0);
        key(a, 'Enter', { altKey: true });
        expect(sent).toEqual([]);
        expect(a.value).toBe('\n\n\n\na');
    });

    it('an empty field never sends, and is left empty', async () => {
        const c = await composer({ doubleEnter: true });
        const sent = sends(c);
        const a = area(c);
        a.focus();
        key(a, 'Enter');
        expect(a.value).toBe('\n');
        key(a, 'Enter');
        await c.updateComplete;
        expect(sent).toEqual([]);
        expect(a.value).toBe('');
        type(c, '  \n\n');
        key(a, 'Enter');
        expect(sent).toEqual([]);
    });

    it("a soft keyboard's inserted line breaks: the second in a row sends, trimmed", async () => {
        const c = await composer({ doubleEnter: true });
        const sent = sends(c);
        const a = area(c);
        type(c, 'hello');
        softBreak(c, 'hello\n');
        await c.updateComplete;
        expect(sent).toEqual([]);
        expect(hint(c)).not.toBeNull();
        // The unnamed key such a keyboard sends before its input does not disarm.
        key(a, 'Unidentified', { keyCode: 229 } as KeyboardEventInit);
        softBreak(c, 'hello\n\n');
        await c.updateComplete;
        expect(sent).toEqual(['hello']);
        expect(a.value).toBe('');
        // Unarmed, a break straight after the line the text ends on sends too.
        type(c, 'bye\n');
        softBreak(c, 'bye\n\n');
        expect(sent).toEqual(['hello', 'bye']);
    });

    it('an armed soft break in mid-text takes its own line out before sending', async () => {
        const c = await composer({ doubleEnter: true });
        const sent = sends(c);
        const a = area(c);
        type(c, 'ab');
        a.value = 'a\nb';
        a.setSelectionRange(2, 2);
        a.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertLineBreak' }));
        a.value = 'a\n\nb';
        a.setSelectionRange(3, 3);
        a.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertLineBreak' }));
        expect(sent).toEqual(['a\nb']);
    });
});

describe('single Enter', () => {
    it('Enter sends at once; a soft line break is only a line', async () => {
        const c = await composer({ doubleEnter: false });
        const sent = sends(c);
        const a = area(c);
        type(c, 'x\n');
        softBreak(c, 'x\n\n');
        expect(sent).toEqual([]);
        key(a, 'Enter');
        expect(sent).toEqual(['x']);
        await c.updateComplete;
        expect(hint(c)).toBeNull();
    });
});

describe('new line', () => {
    it('Enter is only ever a line, never armed; Shift+Enter, Ctrl+Enter and Cmd+Enter send', async () => {
        const c = await composer({ doubleEnter: false, newlineEnter: true });
        const sent = sends(c);
        const a = area(c);
        type(c, 'one');
        // The field's own line break, twice: nothing sent, no hint.
        expect(key(a, 'Enter').defaultPrevented).toBe(false);
        type(c, 'one\n');
        expect(key(a, 'Enter').defaultPrevented).toBe(false);
        type(c, 'one\n\n');
        await c.updateComplete;
        expect(sent).toEqual([]);
        expect(hint(c)).toBeNull();
        expect(key(a, 'Enter', { ctrlKey: true }).defaultPrevented).toBe(true);
        expect(sent).toEqual(['one']);
        type(c, 'two');
        expect(key(a, 'Enter', { metaKey: true }).defaultPrevented).toBe(true);
        expect(sent).toEqual(['one', 'two']);
        // A desktop's way round (the user, 2026-11-01: "in mobile vice versa").
        type(c, 'three');
        expect(key(a, 'Enter', { shiftKey: true }).defaultPrevented).toBe(true);
        expect(sent).toEqual(['one', 'two', 'three']);
        await c.updateComplete;
        expect(a.value).toBe('');
    });

    it("a soft keyboard's line breaks never send, and win over doubleEnter", async () => {
        const c = await composer({ doubleEnter: true, newlineEnter: true });
        const sent = sends(c);
        type(c, 'hi');
        softBreak(c, 'hi\n');
        softBreak(c, 'hi\n\n');
        await c.updateComplete;
        expect(sent).toEqual([]);
        expect(hint(c)).toBeNull();
        key(area(c), 'Enter');
        await c.updateComplete;
        expect(sent).toEqual([]);
        expect(hint(c)).toBeNull();
    });

    it('the Send button still sends', async () => {
        const c = await composer({ newlineEnter: true });
        const sent = sends(c);
        type(c, 'by button');
        await c.updateComplete;
        c.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(sent).toEqual(['by button']);
    });
});
