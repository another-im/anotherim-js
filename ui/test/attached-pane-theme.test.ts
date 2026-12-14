// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { attachedColumnsStyles } from '../src/views/attached-columns.js';
import '../src/views/sheet.js';
import '../src/views/contact-info.js';

/*
 * The attached right pane in the theme's surface (the user, 2026-11-03:
 * "the side bar window does not match the theme (right pane is almost black
 * ...)"). A page of cards asks for the window colour under them
 * (--sheet-body: var(--background), Night's #121212) for its modal; beside
 * the chat the sheet's body lets the column's --surface through, the colour
 * of the list and the chat header, in every theme.
 */

const flat = (tag: string) =>
    ((customElements.get(tag) as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles)
        .map((x) => x.cssText)
        .join('\n')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\s+/g, ' ');

describe('the attached pane', () => {
    it('is the surface: the column paints --surface and an inline sheet body paints nothing over it', () => {
        expect(attachedColumnsStyles.cssText.replace(/\s+/g, ' ')).toMatch(/aside\.details \{[^}]*background: var\(--surface\);/);
        expect(flat('aim-sheet')).toMatch(/:host\(\[inline\]\) \.body \{ background: transparent; \}/);
    });

    // dialogs-1214: the contact card is flat sections on the sheet's own surface, no cards on the window colour.
    it('draws a modal contact card on the sheet\'s own surface, its page padding itself', () => {
        expect(flat('aim-contact-info')).not.toMatch(/--sheet-body/);
        expect(flat('aim-contact-info')).toMatch(/aim-sheet \{[^}]*--pad: 0px;/);
        expect(flat('aim-sheet')).toMatch(/\.body \{[^}]*background: var\(--sheet-body, transparent\);/);
    });
});
