// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { AimAccountRail } from '../src/views/account-rail.js';
import '../src/views/account-rail.js';

/*
 * The rail down the left edge: one 40px circle per account, the plus under
 * them, the "…" at the foot -- every one centred in the column and drawn
 * the same way, with the connection as a dot on the badge.
 */
describe('<aim-account-rail>', () => {
    const ANN = 'ann@another.im';
    const BOB = 'bob@example.org';

    async function mounted(over: Partial<AimAccountRail> = {}) {
        const el = document.createElement('aim-account-rail');
        el.accounts = [ANN, BOB];
        el.active = ANN;
        el.connState = { [ANN]: 'connected', [BOB]: 'connecting' };
        Object.assign(el, over);
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    afterEach(() => document.body.replaceChildren());

    it('draws one badge per account, the plus and the settings button, in that order', async () => {
        const el = await mounted();
        const buttons = [...el.shadowRoot!.querySelectorAll('button')].map((b) => b.className.trim());
        expect(buttons).toEqual(['slot', 'slot', 'add', 'more']);
        const slots = [...el.shadowRoot!.querySelectorAll('.slot')];
        expect(slots.map((s) => s.getAttribute('aria-current'))).toEqual(['true', 'false']);
        expect(slots[0]!.querySelector('.dot')!.classList.contains('dot--good')).toBe(true);
        expect(slots[1]!.querySelector('.dot')!.classList.contains('dot--busy')).toBe(true);
        expect(slots[0]!.getAttribute('title')).toBe(`${ANN} — connected`);
        // The avatar fills the circle: no size override, the row's 40px.
        expect(slots[0]!.querySelector('aim-avatar')!.getAttribute('style')).toBeNull();
    });

    it('draws the plus and the dots at the one icon size, never dashed', async () => {
        const el = await mounted();
        const add = el.shadowRoot!.querySelector('.add svg')!;
        expect(add.getAttribute('data-icon')).toBe('add');
        expect(add.getAttribute('width')).toBe('20');
        const more = el.shadowRoot!.querySelector('.more svg')!;
        expect(more.getAttribute('data-icon')).toBe('moreHoriz');
        expect(more.getAttribute('width')).toBe('20');
        const css = (el.constructor as typeof AimAccountRail).styles.map((s) => String((s as { cssText: string }).cssText)).join('\n');
        expect(css).not.toContain('dashed');
        // One circle for every button in the rail.
        expect(css).toMatch(/\.slot,\s*\.add,\s*\.more\s*\{[^}]*width: 40px;[^}]*height: 40px;[^}]*border-radius: 50%/);
    });

    it('selects another account on click, opens the menu on the current one, and reports the plus and the dots', async () => {
        const el = await mounted();
        const seen: string[] = [];
        el.addEventListener('select-account', (e) => seen.push(`select ${(e as CustomEvent<{ acc: string }>).detail.acc}`));
        el.addEventListener('account-menu', (e) => seen.push(`menu ${(e as CustomEvent<{ acc: string }>).detail.acc}`));
        el.addEventListener('add-account', () => seen.push('add'));
        el.addEventListener('open-settings', () => seen.push('settings'));
        const slots = el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.slot');
        slots[1]!.click();
        slots[0]!.click();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.add')!.click();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.more')!.click();
        expect(seen).toEqual([`select ${BOB}`, `menu ${ANN}`, 'add', 'settings']);
    });
});
