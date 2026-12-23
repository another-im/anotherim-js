// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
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

    it("the backend's notice is a general line, a refusal's condition worded, the raw text the log's (issue #250)", async () => {
        const r = await rig();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const n = backendNotices(r.store);
        const say = (message: string) => r.backend.notify('mock', 'emit', { module: 'error', name: 'Background', args: { message } });
        say('stream management: resumption failed');
        await until(() => !!n.message);
        expect(n.message).toBe('Something went wrong');
        expect(warn.mock.calls.flat().join(' ')).toContain('stream management: resumption failed');
        n.dismiss();
        say("not-allowed: the room's only owner cannot leave");
        await until(() => !!n.message);
        expect(n.message).toBe("Not allowed (the room's only owner cannot leave)");
        await r.stop();
    });
});
