import { describe, expect, it } from 'vitest';
import { frameShape } from '../src/protocol/log-shape.js';

describe('frameShape (AUD-J B-2)', () => {
    it('says a frame by its kind, token or names and its length, never its content', () => {
        expect(frameShape(['result', 12, [{ body: 'the secret plan', from: 'bob@example.org' }]])).toBe('[result, 12, …] of 3 items');
        expect(frameShape(['event', 'message', '<New>', { body: 'the secret plan' }])).toBe('[event, message, <New>, …] of 4 items');
        expect(frameShape(['error', 3, 'bob@example.org is not in the roster'])).toBe('[error, 3, …] of 3 items');
        expect(frameShape('["result",1,"the secret plan"')).toBe('a text of 29 characters');
        expect(frameShape({ body: 'the secret plan' })).toBe('an object');
        expect(frameShape(null)).toBe('null');
        expect(frameShape(7)).toBe('a number');
        expect(frameShape([])).toBe('[] of 0 items');
    });
});
