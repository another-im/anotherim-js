// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { html, render } from 'lit';
import { choiceRow, groupKeys } from '../src/views/settings-rows.js';

/** A segmented choiceRow in a detached box, the picks it made recorded. */
function segmented(value: string) {
    const box = document.createElement('div');
    document.body.append(box);
    const picks: string[] = [];
    let current = value;
    const draw = () =>
        render(
            choiceRow({
                title: 'Theme',
                name: 'theme',
                options: [
                    { label: 'Day', value: 'day' },
                    { label: 'Night', value: 'night' },
                    { label: 'System', value: 'system' },
                ],
                value: current,
                onPick: (v) => {
                    picks.push(v);
                    current = v;
                    draw();
                },
            }),
            box,
        );
    draw();
    const buttons = () => [...box.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    return { box, picks, buttons };
}

function key(el: HTMLElement, k: string, mods: KeyboardEventInit = {}) {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });
    el.dispatchEvent(e);
    return e;
}

describe('groupKeys (S4: arrow keys in radiogroups and tablists)', () => {
    it('moves and picks with the arrows, round the ends', () => {
        const { picks, buttons } = segmented('day');
        buttons()[0]!.focus();
        expect(key(buttons()[0]!, 'ArrowRight').defaultPrevented).toBe(true);
        expect(picks).toEqual(['night']);
        expect(document.activeElement).toBe(buttons()[1]);
        key(buttons()[1]!, 'ArrowDown');
        key(buttons()[2]!, 'ArrowRight');
        expect(picks).toEqual(['night', 'system', 'day']);
        key(buttons()[0]!, 'ArrowLeft');
        expect(picks.at(-1)).toBe('system');
        key(buttons()[2]!, 'ArrowUp');
        expect(picks.at(-1)).toBe('night');
    });

    it('Home and End go to the first and the last; a pick in place is not repeated', () => {
        const { picks, buttons } = segmented('night');
        key(buttons()[1]!, 'End');
        expect(picks).toEqual(['system']);
        key(buttons()[2]!, 'Home');
        expect(picks).toEqual(['system', 'day']);
        key(buttons()[0]!, 'Home');
        expect(picks).toEqual(['system', 'day']);
    });

    it('leaves other keys and modified arrows alone', () => {
        const { picks, buttons } = segmented('day');
        expect(key(buttons()[0]!, 'Enter').defaultPrevented).toBe(false);
        expect(key(buttons()[0]!, 'ArrowRight', { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(picks).toEqual([]);
    });

    it('works on tabs and skips a disabled one', () => {
        const box = document.createElement('div');
        document.body.append(box);
        const picked: string[] = [];
        render(
            html`<div role="tablist" @keydown=${groupKeys}>
                <button role="tab" @click=${() => picked.push('a')}>A</button>
                <button role="tab" disabled @click=${() => picked.push('b')}>B</button>
                <button role="tab" @click=${() => picked.push('c')}>C</button>
            </div>`,
            box,
        );
        const tabs = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        key(tabs[0]!, 'ArrowRight');
        expect(picked).toEqual(['c']);
        expect(document.activeElement).toBe(tabs[2]);
    });
});
