// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { render } from 'lit';
import { icon, strokeFor, type IconName } from '../src/views/icon.js';
import { icons } from '../src/views/icons.js';
import { extraIcons } from '../src/views/icons-extra.js';
import { chevron } from '../src/views/settings-rows.js';

/** Every icon name the app can draw. */
const iconNames = Object.keys({ ...icons, ...extraIcons }) as IconName[];

/** The `<svg>` one call draws, in a detached box. */
function drawn(name: IconName, size?: number): SVGSVGElement {
    const box = document.createElement('div');
    render(icon(name, size), box);
    return box.querySelector('svg')!;
}

/*
 * The icon set since 2026-10-10: Lucide's outline icons (tools/icons-from-lucide.mjs),
 * stroked in the text colour, under the names the code always used.
 */
describe('icon()', () => {
    it('strokes every icon in currentColor with round ends, never fills it', () => {
        expect(iconNames.length).toBeGreaterThan(80);
        for (const name of iconNames) {
            const s = drawn(name, 20);
            expect(s.getAttribute('data-icon')).toBe(name);
            expect(s.getAttribute('viewBox')).toBe('0 0 24 24');
            expect(s.getAttribute('fill')).toBe('none');
            expect(s.getAttribute('stroke')).toBe('currentColor');
            expect(s.getAttribute('stroke-linecap')).toBe('round');
            expect(s.getAttribute('stroke-linejoin')).toBe('round');
            expect(s.getAttribute('aria-hidden')).toBe('true');
            const parts = [...s.children];
            expect(parts.length, name).toBeGreaterThan(0);
            for (const p of parts) expect(['path', 'circle', 'ellipse', 'line', 'rect', 'polyline', 'polygon']).toContain(p.tagName.toLowerCase());
        }
    });

    it('draws each element with its geometry: a path its d, a circle its centre and radius, a rect its box', () => {
        const clock = drawn('schedule');
        expect(clock.querySelector('circle')?.getAttribute('r')).toBe('10');
        expect(clock.querySelector('path')?.getAttribute('d')).toBeTruthy();
        const copy = drawn('contentCopy');
        const rect = copy.querySelector('rect')!;
        expect(rect.getAttribute('width')).toBeTruthy();
        expect(rect.getAttribute('rx')).toBeTruthy();
        // Lucide's palette fills its paint wells; the rest of it is a line.
        expect([...drawn('palette').querySelectorAll('circle')].every((c) => c.getAttribute('fill') === 'currentColor')).toBe(true);
    });

    it('keeps the size it is given, and a lighter line from 18px up', () => {
        for (const size of [14, 16, 18, 20, 24]) {
            const s = drawn('lock', size);
            expect(s.getAttribute('width')).toBe(String(size));
            expect(s.getAttribute('height')).toBe(String(size));
            expect(s.getAttribute('stroke-width')).toBe(String(strokeFor(size)));
        }
        expect(strokeFor(14)).toBe(2);
        expect(strokeFor(16)).toBe(2);
        expect(strokeFor(18)).toBe(1.75);
        expect(strokeFor(24)).toBe(1.75);
        expect(drawn('lock').getAttribute('width')).toBe('20');
    });

    it('carries every name the code called the old set by, the gateways and the settings categories', () => {
        for (const n of ['send', 'doneAll', 'moreHoriz', 'arrowBack', 'trash', 'qrScan', 'questionMark', 'compose', 'sortLines', 'find',
            'star', 'notifications', 'insertDriveFile', 'telegram', 'matrix', 'sip', 'chatBubble', 'palette', 'shield', 'hardDrive', 'wrench', 'info'])
            expect(iconNames).toContain(n);
        // Generated, not hand-written: the set says where it came from.
        expect(Object.keys(icons)).toContain('send');
    });

    it("draws the settings rows' chevron in the same line", () => {
        const box = document.createElement('div');
        render(chevron(true), box);
        const s = box.querySelector('svg.chevron')!;
        expect(s.getAttribute('data-open')).toBe('true');
        expect(s.getAttribute('fill')).toBe('none');
        expect(s.getAttribute('stroke')).toBe('currentColor');
        expect(s.querySelector('path')?.getAttribute('d')).toBe('m9 18 6-6-6-6');
    });
});
