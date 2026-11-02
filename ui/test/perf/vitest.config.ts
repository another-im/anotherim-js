import base from '../../vite.config.js';

/*
 * The perf profiles (test/perf/*.perf.ts), which the gate's `vitest run`
 * leaves out: `make perf-lists-profile`. The base config with its include
 * replaced, not merged (mergeConfig would add the gate's tests to it).
 */
export default { ...base, test: { ...base.test, include: ['test/perf/**/*.perf.ts'], testTimeout: 600_000 } };
