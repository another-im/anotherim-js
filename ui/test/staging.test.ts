// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Staging } from '../src/state/staging.js';

/*
 * state/staging.ts on its own: what it refuses to put up, and which
 * `file <Update>`s are its uploads' (test/upload-on-pick.test.ts drives it
 * through the store and the mock).
 */

const pic = () => new File(['abcdefgh'], 'a.png', { type: 'image/png' });

describe('the tray\'s early uploads', () => {
    it('in a secret chat is not put up at all, and the backend is never asked', async () => {
        const asked: string[] = [];
        const api = new Proxy({}, { get: (_t, name) => () => (asked.push(String(name)), Promise.reject(new Error('no'))) });
        const views: Array<Record<string, unknown>> = [];
        const staging = new Staging({
            api: api as never,
            files: () => null,
            keeping: (p) => p,
            release: () => undefined,
            adopt: async () => '',
            extras: async () => ({ thumb: null, durationMs: 0 }),
            gateway: () => false,
            allowed: () => false,
            onChange: (v) => views.push(v),
        });
        staging.stage('me@example.org', 'secret@example.org/phone', 'q-1', pic());
        await new Promise((r) => setTimeout(r, 20));
        expect(asked).toEqual([]);
        expect(views).toEqual([]);
        expect(staging.take(pic())).toBeNull();
        // An upload's update under a number of ours that is gone is still ours, never a row's direct transfer.
        expect(staging.progress({ id: -5, direction: 'upload', loaded: 1, total: 2 })).toBe(true);
        expect(staging.progress({ id: 1700000000000000, direction: 'upload', loaded: 1, total: 2 })).toBe(false);
    });
});
