import type { SystemLock } from '../src/state/system-lock.js';

/** A system lock that answers as told: `answers` in turn, '' (the owner) once they run out. */
export function fakeSystem(available = true, answers: string[] = []): SystemLock & { asked: string[] } {
    const asked: string[] = [];
    return {
        kind: 'android',
        asked,
        available: async () => available,
        ask: async (reason) => {
            asked.push(reason);
            return answers.shift() ?? '';
        },
    };
}
