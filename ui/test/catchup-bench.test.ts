// @vitest-environment happy-dom
import { describe, it } from 'vitest';
import { frameTimer, setBatchSchedule } from '../src/state/batch.js';
import { replay } from './catchup-replay.js';

const N = Number(process.env.CATCHUP_N ?? 5000);
describe.runIf(process.env.CATCHUP_BENCH)('catch-up bench', () => {
    for (const [name, opts] of [
        ['console closed, 1 frame/task', { n: N }],
        ['console open, 1 frame/task', { n: N, console: true }],
        ['console closed, 64 frames/task', { n: N, perTask: 64 }],
        ['console open, 64 frames/task', { n: N, console: true, perTask: 64 }],
        ['console closed, trickle', { n: N, trickle: true }],
        ['console open, trickle', { n: N, console: true, trickle: true }],
        ['console closed, 70 ms a stanza', { n: N, paceMs: 70 }],
        ['console open, 70 ms a stanza', { n: N, console: true, paceMs: 70 }],
    ] as const) {
        it(name, async () => {
            const was = setBatchSchedule(frameTimer);
            try {
                const r = await replay(opts);
                console.log(`BENCH ${name}: ${JSON.stringify({ ...r, ms: Math.round(r.ms), cpuMs: Math.round(r.cpuMs) })}`);
            } finally {
                setBatchSchedule(was);
            }
        }, 600_000);
    }
});
