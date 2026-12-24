/**
 * The page's own technical sentences never reach a reader (NATREV C10-3,
 * V12-8): a request with no answer, one made while the messages are closed,
 * one of a backend that is gone, each in short words of the app's.
 */
import { describe, expect, it } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import { reason, reasonWords } from '../src/state/reason.js';

describe('reasonWords', () => {
    it.each([
        ['no reply in 30000ms -- the backend must answer every token', 'No answer. Try again.'],
        [Backend.TIER_CLOSED, 'Your messages are locked'],
        ['the backend stopped: gone', 'another.im has stopped working. Restart it.'],
        ['backend stopped before it replied', 'another.im has stopped working. Restart it.'],
    ])('%s', (raw, words) => {
        expect(reasonWords(raw)).toBe(words);
        expect(reason(new BackendError('muc', 'set_config', raw))).toBe(words);
    });

    it("leaves a server's own text as it came", () => {
        expect(reasonWords('The room is closed for repairs')).toBe('The room is closed for repairs');
    });
});
