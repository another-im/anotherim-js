// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { idleReport } from '../src/state/idle.js';
import { seededStore } from './seeded-store.js';

/*
 * The app's one idle report (`idleReport(store)`), on the page's own window:
 * the same for every caller, and our idle time sent to every account once
 * the page is hidden, cleared on the next touch.
 */

const ACC = 'ann@another.im';

afterEach(() => vi.restoreAllMocks());

describe("the app's idle report", () => {
    it('is one per store, and tells each account when the page is hidden and when it is back', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const r = idleReport(store);
        expect(idleReport(store)).toBe(r);
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        const sent = () => transport.sent.filter((f) => f[0] === 'presence' && f[1] === 'set_idle').map((f) => f[2]);
        expect(sent()).toEqual([{ acc: ACC, since: expect.any(Number) }]);
        expect((sent()[0] as { since: number }).since).toBeGreaterThan(0);
        window.dispatchEvent(new Event('pointerdown'));
        expect(sent().at(-1)).toEqual({ acc: ACC, since: 0 });
    });
});
