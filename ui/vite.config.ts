import { defineConfig } from 'vitest/config';

// No framework plugin: lit is plain web components and esbuild compiles the
// decorators straight from tsconfig.
export default defineConfig({
    build: {
        target: 'es2022',
        // The Tcl-under-Emscripten worker (plan stage 5) is loaded with
        // `new Worker(url, {type: 'module'})`, so worker chunks must stay ESM.
        sourcemap: true,
    },
    worker: {
        format: 'es',
    },
    test: {
        // Node for the protocol tests, a DOM for anything that renders; the
        // per-file `@vitest-environment` comment picks the second.
        environment: 'node',
        include: ['test/**/*.test.ts'],
    },
});
