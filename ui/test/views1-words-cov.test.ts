// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import { Store } from '../src/state/store.js';
import { connectivity } from '../src/state/connectivity.js';
import { AimConnectionNotice } from '../src/views/connection-notice.js';
import { columnsFor } from '../src/views/fingerprint.js';
import { laterDay, sizeText } from '../src/views/format.js';
import { linkify } from '../src/views/linkify.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Small words and measures the views put on screen that their own tests
 * leave: a mail address in a message, a file in gigabytes, a scheduled
 * message's day past tomorrow, the key groups' columns, and the connection
 * bubble's "Reconnecting…" with no countdown and its "and N more".
 */

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
});

describe('a mail address in a message', () => {
    it('is a link that opens the mail app, asked about first like a web address (the audit of 2026-10-27, U9)', () => {
        const host = document.createElement('div');
        render(linkify('write to mailto:ann@example.org please'), host);
        const a = host.querySelector('a')!;
        expect(a.getAttribute('href')).toBe('mailto:ann@example.org');
        expect(a.getAttribute('target')).toBe('_blank');
        expect(a.hasAttribute('data-ask')).toBe(true);
        expect(a.textContent).toBe('mailto:ann@example.org');
    });
});

describe('sizes and days', () => {
    it('says a file of gigabytes in GB, one decimal', () => {
        expect(sizeText(3 * 1024 * 1024 * 1024 + 512 * 1024 * 1024)).toBe('3.5 GB');
    });

    it('heads a message scheduled past tomorrow with its weekday and date', () => {
        // A message's time is in microseconds.
        const at = (d: Date) => d.getTime() * 1000;
        const now = new Date(2026, 9, 26, 12).getTime();
        expect(laterDay(at(new Date(2026, 9, 26, 18)), now)).toBe('Today');
        expect(laterDay(at(new Date(2026, 9, 27, 9)), now)).toBe('Tomorrow');
        const later = laterDay(at(new Date(2026, 9, 29, 9)), now);
        expect(later).toMatch(/Thursday/);
        expect(later).toMatch(/29/);
        expect(later).toMatch(/October/);
    });
});

describe('the key groups’ columns', () => {
    it('takes the fewest rows the width allows, then evens the groups out over them', () => {
        // Eight groups of 40px with 10px gaps: 300px fits six a row, so two rows of four.
        expect(columnsFor(300, 40, 10, 8)).toBe(4);
        // Room for all: one row.
        expect(columnsFor(1000, 40, 10, 8)).toBe(8);
        // Not even one fits: one a row.
        expect(columnsFor(20, 40, 10, 8)).toBe(1);
        expect(columnsFor(300, 0, 10, 8)).toBe(1);
        expect(columnsFor(300, 40, 10, 0)).toBe(1);
    });
});

describe('the connection bubble', () => {
    it('says Reconnecting… with no countdown, and names the first account and how many more', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        vi.setSystemTime(new Date('2026-09-24T12:00:00Z'));
        const ACC = 'me@another.im';
        const OTHER = 'two@another.im';
        const THIRD = 'three@another.im';
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const conn = connectivity(store);
        const lists = transport.calls('account', 'list');
        transport.deliver(['result', lists[0]![1]!, [ACC, OTHER, THIRD]]);
        transport.deliver(['result', lists[1]![1]!, [ACC, OTHER, THIRD]]);
        await flush();
        const el = new AimConnectionNotice();
        el.store = store;
        document.body.appendChild(el);
        // A retry due now: the countdown is spent.
        transport.event('conn', 'State', { acc: ACC, state: 'waiting', retry_in: 0, attempt: 2 });
        transport.event('conn', 'State', { acc: OTHER, state: 'offline' });
        transport.event('conn', 'State', { acc: THIRD, state: 'offline' });
        await el.updateComplete;
        expect(conn.trouble).toMatchObject({ kind: 'reconnecting', acc: ACC, seconds: 0, count: 3 });
        const words = el.shadowRoot!.textContent!.replace(/\s+/g, ' ');
        expect(words).toContain('Reconnecting…');
        expect(el.shadowRoot!.querySelector('.account')!.textContent).toBe('me and 2 more');
    });
});
