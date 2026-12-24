// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackendError } from '../src/protocol/backend.js';
import { HttpError } from '../src/protocol/http.js';
import { backendNotices } from '../src/state/notices.js';
import { reason } from '../src/state/reason.js';
import { rig, until } from './views2-cov-helpers.js';

/*
 * Failures said in the reader's language, not in the transport's or the
 * backend's English (issue #250).
 */

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('a failure in words', () => {
    it("the page's own transport error is no English sentence of ours (issue #250)", () => {
        const raw = 'the request failed -- the host may be unreachable, or may not allow this origin';
        expect(reason(new HttpError(0, raw))).toBe('The server did not answer');
        expect(reason(new Error(`upload: ${raw}`))).toBe('The server did not answer');
    });

    // libtacky 1.5: a refused command names the stanza condition after the server's own text too,
    // and a XEP-0050 one after that.
    it('a refused command says its condition in words, once', () => {
        const said = (text: string) => reason(new BackendError('adhoc', 'execute', text));
        expect(said('Node not found (item-not-found)')).toBe('Node not found (Not found)');
        expect(said('Choose another name (not-acceptable)')).toBe('Choose another name (Not accepted)');
        expect(said('That session is gone (bad-request) (bad-sessionid)')).toBe('That session is gone (bad-sessionid)');
        expect(said('Try later (undefined-condition)')).toBe('Try later');
        // Two parentheses of the server's own are its text.
        expect(said('Full (see the rules) (thanks)')).toBe('Full (see the rules) (thanks)');
    });

    it("the backend's notice is a general line, a refusal's condition worded, and the raw text never the shared log's (issue #250)", async () => {
        const r = await rig();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
        const n = backendNotices(r.store);
        const say = (message: string) => r.backend.notify('mock', 'emit', { module: 'error', name: 'Background', args: { message } });
        say('stream management: resumption failed');
        await until(() => !!n.message);
        expect(n.message).toBe('Something went wrong');
        // A method's error may name a body or an address (AUD-J B-2): not on a level the log takes.
        expect(debug.mock.calls.flat().join(' ')).toContain('stream management: resumption failed');
        expect([...warn.mock.calls, ...error.mock.calls].flat().join(' ')).not.toContain('resumption failed');
        n.dismiss();
        say("not-allowed: the room's only owner cannot leave");
        await until(() => !!n.message);
        expect(n.message).toBe("Not allowed (the room's only owner cannot leave)");
        for (const [raw, words] of [
            ['Nick not changed (conflict)', 'Nick not changed (Already in use)'],
            ['conflict resolution gave up', 'Something went wrong'],
            ['database or disk is full', 'Not enough free space on the device.'],
        ] as const) {
            n.dismiss();
            say(raw);
            await until(() => !!n.message);
            expect(n.message).toBe(words);
        }
        await r.stop();
    });
});
