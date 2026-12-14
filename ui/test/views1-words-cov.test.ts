// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import { Store } from '../src/state/store.js';
import { connectivity } from '../src/state/connectivity.js';
import { AimConnectionNotice } from '../src/views/connection-notice.js';
import { fingerprintColumns } from '../src/views/fingerprint.js';
import { sizeText } from '../src/views/format.js';
import { linkify } from '../src/views/linkify.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Small words and measures the views put on screen that their own tests
 * leave: a mail address in a message, a file in gigabytes, the key
 * groups' columns, and the connection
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

});

describe('the key groups’ columns', () => {
    it('lays a key out as one line of eight, two of four, or four of two', () => {
        // One line of eight, else two of four, else four of two: never wide columns or a stub line.
        expect(fingerprintColumns(1000, 40, 10, 8)).toBe(8);
        expect(fingerprintColumns(300, 40, 10, 8)).toBe(4);
        expect(fingerprintColumns(150, 40, 10, 8)).toBe(2);
        expect(fingerprintColumns(20, 40, 10, 8)).toBe(2);
        expect(fingerprintColumns(300, 0, 10, 8)).toBe(8);
        expect(fingerprintColumns(1000, 40, 10, 4)).toBe(4);
    });
});

describe('the connection bubble', () => {
    it('says Sign-in failed, and names the first account and how many more', async () => {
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
        for (const acc of [ACC, OTHER, THIRD]) {
            transport.event('conn', 'AuthError', { acc, message: 'not-authorized' });
            transport.event('conn', 'State', { acc, state: 'disconnected' });
        }
        await el.updateComplete;
        expect(conn.trouble).toMatchObject({ kind: 'auth-error', acc: ACC, count: 3 });
        const words = el.shadowRoot!.textContent!.replace(/\s+/g, ' ');
        expect(words).toContain('Sign-in failed');
        expect(el.shadowRoot!.querySelector('.account')!.textContent).toBe('me and 2 more');
    });
});
