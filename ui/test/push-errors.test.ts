import { afterEach, describe, expect, it } from 'vitest';
import { pushError, pushErrorKind } from '../src/state/push-errors.js';
import { setLanguage } from '../src/i18n/index.js';

/**
 * A failed push registration in the reader's words (push-errors.ts): the
 * shells' and the UnifiedPush connector's raw words each find their kind,
 * the distributor is named, and the raw words are kept for Details.
 */
describe('push registration errors', () => {
    afterEach(async () => {
        await setLanguage('en');
    });

    it('sorts the raw words of the shells and the connector into kinds', () => {
        expect(pushErrorKind('the UnifiedPush distributor gave no endpoint')).toBe('no-answer');
        expect(pushErrorKind('registration timed out')).toBe('no-answer');
        expect(pushErrorKind('no UnifiedPush distributor is installed')).toBe('no-distributor');
        expect(pushErrorKind('no distributor')).toBe('no-distributor');
        expect(pushErrorKind('ACTION_REQUIRED')).toBe('refused');
        expect(pushErrorKind('INTERNAL_ERROR')).toBe('refused');
        expect(pushErrorKind('VAPID_REQUIRED')).toBe('refused');
        expect(pushErrorKind('unregistered by the distributor')).toBe('refused');
        expect(pushErrorKind('the distributor could not be asked: DeadObjectException')).toBe('other');
        expect(pushErrorKind('NETWORK')).toBe('network');
        expect(pushErrorKind('TEMP_UNAVAILABLE')).toBe('network');
        expect(pushErrorKind("the server's VAPID key is not valid")).toBe('key');
        expect(pushErrorKind('the push service did not give its key')).toBe('other');
        expect(pushErrorKind('')).toBe('other');
        // The Android shell while the reader is to pick a push app (PushServiceImpl.CHOOSE).
        expect(pushErrorKind("choose a UnifiedPush distributor: several are installed, or only chat apps' ones")).toBe('choose');
        expect(pushError("choose a UnifiedPush distributor: several are installed, or only chat apps' ones").text).toBe('Choose the app that brings push.');
    });

    it('names the distributor, else UnifiedPush, and keeps the raw words', () => {
        const ntfy = pushError(' the UnifiedPush distributor gave no endpoint ', 'ntfy');
        expect(ntfy).toEqual({
            kind: 'no-answer',
            text: 'The ntfy app does not answer. Open it, allow UnifiedPush, check its server, then Retry.',
            raw: 'the UnifiedPush distributor gave no endpoint',
        });
        expect(pushError('NETWORK').text).toBe(
            "The UnifiedPush app can't reach its server. If it's blocked here, pick another server in UnifiedPush.",
        );
        expect(pushError('ACTION_REQUIRED', 'Sunup').text).toBe('The Sunup app refused the registration. Open Sunup, allow UnifiedPush in its settings, then Retry.');
        expect(pushError('no UnifiedPush distributor is installed').text).toBe('No UnifiedPush app is installed. Install ntfy or Sunup, then Retry.');
        expect(pushError('').raw).toBe('');
    });

    // Google push is a phone's first way since 0.11: its failures name no push app, there or anywhere.
    it("Google push's own failures, on Android, are not blamed on a UnifiedPush app", () => {
        const g = globalThis as { AndroidShell?: unknown };
        g.AndroidShell = { pushStatus: () => '{}' };
        try {
            for (const raw of ['Google push gave no token', 'java.io.IOException: TIMEOUT', 'java.io.IOException: SERVICE_NOT_AVAILABLE']) {
                expect(pushError(raw).text, raw).toBe('Push could not be set up. Retry; if it keeps failing, see Details.');
            }
            expect(pushError('the UnifiedPush distributor gave no endpoint').text).toContain('UnifiedPush app does not answer');
        } finally {
            delete g.AndroidShell;
        }
    });

    it('speaks every language the app ships, never the raw English', async () => {
        const raw = 'the UnifiedPush distributor gave no endpoint';
        for (const lang of ['ru', 'uk', 'et', 'es'] as const) {
            await setLanguage(lang);
            for (const r of [raw, 'no distributor', 'ACTION_REQUIRED', 'NETWORK', "the server's VAPID key is not valid", 'boom']) {
                const e = pushError(r, 'ntfy');
                expect(e.text, `${lang}: ${r}`).not.toMatch(/ didn't | does not | Retry\b|refused|can't/);
                expect(e.text).not.toContain(r === 'boom' ? 'boom' : raw);
            }
        }
        await setLanguage('ru');
        expect(pushError(raw, 'ntfy').text).toBe(
            'Приложение ntfy не отвечает. Откройте его, разрешите UnifiedPush, проверьте сервер и нажмите «Повторить».',
        );
    });
});
