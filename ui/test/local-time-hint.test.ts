// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { vcardProfiles } from '../src/state/vcard-profiles.js';
import { clock, hourCycle, setHourCycle } from '../src/views/format.js';
import { CONTACT_TIME_IN_CHAT, showContactTimeInChat } from '../src/state/preferences.js';
import type { AimLocalTimeHint } from '../src/views/local-time-hint.js';
import '../src/views/local-time-hint.js';
import { calls, rig, until, type Rig } from './views2-cov-helpers.js';

/*
 * A 1:1 chat's line while it is night where the contact is (r14, the user
 * 2026-11-18; off by default since 2026-11-19, Appearance's "Show contact's
 * time in chat"): views/local-time-hint.ts over the vCard cache, and the
 * system's 12- or 24-hour clock every time follows (views/format.ts).
 */

/** A UTC offset where it is `hour`:xx now. */
function offsetAt(hour: number): string {
    let o = (hour - new Date().getUTCHours() + 48) % 24;
    if (o > 14) o -= 24;
    return `${o < 0 ? '-' : '+'}${String(Math.abs(o)).padStart(2, '0')}:00`;
}

const PAVEL = 'pavel@another.im';

async function hint(r: Rig, jid = PAVEL): Promise<AimLocalTimeHint> {
    const el = document.createElement('aim-local-time-hint') as AimLocalTimeHint;
    el.store = r.store;
    el.acc = r.acc;
    el.jid = jid;
    el.name = 'Pavel';
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const line = (el: AimLocalTimeHint) => el.shadowRoot!.querySelector<HTMLElement>('.hint');

afterEach(() => {
    document.body.innerHTML = '';
    setHourCycle(undefined);
});

describe('the local-time hint', () => {
    it('is off by default: nothing in the chat at night there, and the card is not asked', async () => {
        const r = await rig();
        r.answer('vcard', 'get', () => ({ fn: 'Pavel Tamm', tz: offsetAt(2) }));
        expect(showContactTimeInChat(r.store)).toBe(false);
        const el = await hint(r);
        await new Promise((res) => setTimeout(res, 20));
        await el.updateComplete;
        expect(line(el)).toBeNull();
        expect(el.hasAttribute('shown')).toBe(false);
        expect(calls(r, 'vcard', 'get')).toHaveLength(0);
        await r.stop();
    });

    it('with "Show contact\'s time in chat" on: one plain line, worded as Mattermost\'s, asked of the card once', async () => {
        const r = await rig();
        r.store.settings.set(CONTACT_TIME_IN_CHAT, '1');
        r.answer('vcard', 'get', () => ({ fn: 'Pavel Tamm', tz: offsetAt(2) }));
        setHourCycle('h23');
        const el = await hint(r);
        await until(() => !!line(el));
        expect(line(el)!.textContent).toMatch(/^The time for Pavel is 02:\d\d$/);
        // Quiet: no icon, no close, no tooltip, nothing that opens.
        expect(line(el)!.querySelector('svg, button, [title]')).toBeNull();
        expect(calls(r, 'vcard', 'get')).toHaveLength(1);
        // Opened again: the cache answers.
        el.remove();
        const again = await hint(r);
        expect(line(again)).not.toBeNull();
        expect(calls(r, 'vcard', 'get')).toHaveLength(1);
        // Turned off: gone at once.
        r.store.settings.set(CONTACT_TIME_IN_CHAT, '0');
        await until(() => !line(again));
        await r.stop();
    });

    it('says nothing by day, or without a TZ, or for a TZ that is no zone', async () => {
        const r = await rig();
        r.store.settings.set(CONTACT_TIME_IN_CHAT, '1');
        for (const tz of [offsetAt(13), '', 'Not/AZone']) {
            r.answer('vcard', 'get', () => ({ fn: 'Pavel Tamm', tz }));
            vcardProfiles(r.store).ensure(r.acc, PAVEL, true);
            await until(() => vcardProfiles(r.store).get(r.acc, PAVEL)?.tz === tz);
            const el = await hint(r);
            expect(line(el)).toBeNull();
            el.remove();
        }
        await r.stop();
    });

    it('comes up when their card changes to a night TZ while the chat is open', async () => {
        const r = await rig();
        r.store.settings.set(CONTACT_TIME_IN_CHAT, '1');
        r.answer('vcard', 'get', () => ({ fn: 'Pavel Tamm', tz: offsetAt(12) }));
        const el = await hint(r);
        await until(() => !!vcardProfiles(r.store).get(r.acc, PAVEL));
        await el.updateComplete;
        expect(line(el)).toBeNull();
        r.answer('vcard', 'get', () => ({ fn: 'Pavel Tamm', tz: offsetAt(23) }));
        r.backend.notify('mock', 'vcardChanged', { jid: PAVEL });
        await until(() => !!line(el));
        expect(line(el)!.textContent).toMatch(/^The time for Pavel is /);
        await r.stop();
    });

    it('turned on while the chat is open, it asks the card and shows', async () => {
        const r = await rig();
        r.answer('vcard', 'get', () => ({ fn: 'Pavel Tamm', tz: offsetAt(3) }));
        const el = await hint(r);
        expect(calls(r, 'vcard', 'get')).toHaveLength(0);
        r.store.settings.set(CONTACT_TIME_IN_CHAT, '1');
        await until(() => !!line(el));
        expect(calls(r, 'vcard', 'get')).toHaveLength(1);
        await r.stop();
    });
});

describe("Appearance and chats' switch", () => {
    it('"Contact\'s time", in the page\'s Advanced fold: off by default, one line under it, and on writes `1`', async () => {
        const r = await rig();
        await import('../src/views/preferences.js');
        const el = document.createElement('aim-preferences') as HTMLElement & { store: typeof r.store; section: string; updateComplete: Promise<unknown> };
        el.store = r.store;
        el.section = 'appearance';
        document.body.appendChild(el);
        await el.updateComplete;
        // Among the rarely changed rows: drawn once the fold is opened.
        expect(el.shadowRoot!.querySelector('.contact-time-in-chat')).toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.fold-head[data-fold="look"]')!.click();
        await el.updateComplete;
        const sw = el.shadowRoot!.querySelector<HTMLButtonElement>('.fold.adv-look .contact-time-in-chat')!;
        expect(sw.closest('.row')!.querySelector('.title')!.textContent).toBe("Contact's time");
        expect(sw.closest('.row')!.querySelector('.sub')!.textContent).toBe("The contact's local time over the message box");
        expect(sw.getAttribute('aria-checked')).toBe('false');
        sw.click();
        await el.updateComplete;
        expect(r.store.settings.get(CONTACT_TIME_IN_CHAT)).toBe('1');
        expect(showContactTimeInChat(r.store)).toBe(true);
        await r.stop();
    });
});

describe("the system's clock", () => {
    // 21:05 UTC, in microseconds as libtacky stamps; the bubble's corner writes it in the runner's zone.
    const evening = Date.UTC(2026, 9, 27, 21, 5) * 1000;

    it("writes every time in it: 24-hour under en-US, 12-hour under en-GB", () => {
        const nav = Object.getOwnPropertyDescriptor(globalThis.navigator, 'languages');
        const use = (tags: string[]) => Object.defineProperty(globalThis.navigator, 'languages', { value: tags, configurable: true });
        try {
            use(['en-US']);
            setHourCycle(undefined);
            const plain = clock(evening);
            expect(plain).toMatch(/AM|PM/);
            setHourCycle('h23');
            expect(clock(evening)).not.toMatch(/AM|PM/i);
            expect(clock(evening)).toMatch(/^\d\d:05$/);
            setHourCycle('h12');
            expect(clock(evening)).toMatch(/PM|AM/);
            // The language's own clock comes back with no word from the shell.
            setHourCycle(undefined);
            expect(clock(evening)).toBe(plain);
            use(['en-GB']);
            setHourCycle(undefined);
            expect(clock(evening)).toMatch(/^\d\d:05$/);
            setHourCycle('h12');
            expect(clock(evening)).toMatch(/am|pm/i);
            setHourCycle('h23');
            expect(clock(evening)).toMatch(/^\d\d:05$/);
        } finally {
            if (nav) Object.defineProperty(globalThis.navigator, 'languages', nav);
            else delete (globalThis.navigator as { languages?: unknown }).languages;
        }
    });

    it("reads the desktop shell's word, else Android's, else none", () => {
        const g = globalThis as { __ANOTHERIM_HOUR_CYCLE__?: unknown; AndroidShell?: unknown };
        try {
            g.__ANOTHERIM_HOUR_CYCLE__ = 'h23';
            setHourCycle(null);
            expect(hourCycle()).toBe('h23');
            delete g.__ANOTHERIM_HOUR_CYCLE__;
            g.AndroidShell = { hourCycle: () => 'h12' };
            setHourCycle(null);
            expect(hourCycle()).toBe('h12');
            g.AndroidShell = {
                hourCycle: () => {
                    throw new Error('no');
                },
            };
            setHourCycle(null);
            expect(hourCycle()).toBeUndefined();
            g.AndroidShell = {};
            g.__ANOTHERIM_HOUR_CYCLE__ = 'h24';
            setHourCycle(null);
            expect(hourCycle()).toBeUndefined();
        } finally {
            delete g.__ANOTHERIM_HOUR_CYCLE__;
            delete g.AndroidShell;
        }
    });
});
