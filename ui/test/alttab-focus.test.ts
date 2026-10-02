// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';

// The composer's half of putting the caret back after Alt+Tab (the user:
// "after alt tab focus lost from input bar"): the chat view records
// caretRange() on window blur and calls focusAt() on focus.
describe('caret kept across a window switch', () => {
    async function composer(): Promise<AimComposer> {
        const el = document.createElement('aim-composer') as AimComposer;
        document.body.append(el);
        await el.updateComplete;
        return el;
    }
    const area = (c: AimComposer) => c.shadowRoot!.querySelector('textarea')!;

    it('records where the caret stands and puts it back there', async () => {
        const c = await composer();
        const ta = area(c);
        ta.value = 'hello world';
        ta.focus();
        ta.setSelectionRange(5, 5);
        const range = c.caretRange();
        expect(range).toEqual([5, 5]);
        ta.blur();
        expect(c.hasCaret).toBe(false);
        c.focusAt(range!);
        expect(c.hasCaret).toBe(true);
        expect([ta.selectionStart, ta.selectionEnd]).toEqual([5, 5]);
        c.remove();
    });

    it('clamps a range to the text there now', async () => {
        const c = await composer();
        const ta = area(c);
        ta.value = 'hi';
        c.focusAt([10, 12]);
        expect([ta.selectionStart, ta.selectionEnd]).toEqual([2, 2]);
        c.remove();
    });
});
