import { describe, expect, it } from 'vitest';
import { dotTone, presenceTone, toneColour } from '../src/state/chat-actions.js';
import { personLine } from '../src/state/idle.js';
import { presenceDot } from '../src/state/presence-dot.js';
import { presenceTones } from '../src/views/chat-row-styles.js';

/*
 * One presence, one dot (the owner, 2026-12-14: "owl" was an orange ring in
 * the chat list and a solid orange dot on the contact page; "make it solid,
 * as in contact info"). Every view reads a show's tone by presenceTone, a
 * dot's by dotTone, and a dot's colour by toneColour or the .dot--<tone>
 * classes; extended away is a plain fill everywhere.
 */

const NOW = 1_800_000_000_000;

describe('presence dot tone, one mapping for every view', () => {
    const cases = [
        { show: 'away', tone: 'busy', colour: 'var(--warning)' },
        { show: 'xa', tone: 'xa', colour: 'var(--presence-xa)' },
        { show: 'dnd', tone: 'bad', colour: 'var(--negative)' },
    ] as const;

    for (const c of cases) {
        it(`${c.show}: the chat list, the contact page and a member line agree`, () => {
            // The chat list's (and picker's, members') dot.
            const list = presenceDot(null, 'ann@another.im', 'owl@another.im', { presence: c.show }, false, NOW);
            expect(list?.tone).toBe(c.tone);
            // The chat header's and the contact page's line, with a status so it leads with a dot.
            const line = personLine(c.show, 'out', 0, NOW);
            expect(line.dot).toBe(true);
            expect(dotTone(line.tone)).toBe(list?.tone);
            expect(toneColour(line.tone)).toBe(c.colour);
            // A room member's page (contact-info's occupant line).
            expect(toneColour(presenceTone(c.show))).toBe(c.colour);
        });
    }

    it('online is one green on every dot, "recent" only colours words', () => {
        expect(dotTone('recent')).toBe('good');
        expect(toneColour('recent')).toBe(toneColour('good'));
        expect(toneColour('')).toBe('var(--text-dim)');
    });

    it('draws extended away as a solid fill, no ring', () => {
        const text = presenceTones.cssText;
        const xa = /\.dot--xa\s*\{([^}]*)\}/.exec(text)?.[1] ?? '';
        expect(xa).toContain('background: var(--presence-xa)');
        expect(xa).not.toContain('box-shadow');
        expect(text).not.toContain('--dot-hole');
    });
});
