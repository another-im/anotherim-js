// The engine probe: the first script the page runs (index.html), and the one
// file of this client written in the syntax the bundle is built to -- ES2020,
// vite.config.ts's BUILD_TARGET. An engine that cannot parse it runs none of
// it, and boot-guard.js, which follows and is ES5, then replaces the blank
// page with a line saying what to update. The parse is the whole test: it
// never fires on a supported engine that is merely slow to start, and there
// is no eval or Function in it, which the page's CSP (script-src 'self')
// would refuse on every engine.
//
// Here is each piece of ES2020 syntax esbuild leaves in the bundle at that
// target: optional chaining and nullish coalescing (Chromium 80, Firefox 74,
// Safari 13.1), exponentiation, BigInt literals, an async generator, an
// optional catch binding, object spread and a named capture group. Keep it in
// step with the target: raising the target means adding its syntax here, and
// test/boot-guard.test.ts holds the two together.
(function () {
    'use strict';
    const probe = { a: { b: 2n } };
    async function* gen() {
        yield probe?.a?.b ?? 0n;
    }
    try {
        const copy = { ...probe };
        const named = /(?<digit>\d)/.exec('1');
        if (copy.a.b ** 2n === 4n && named?.groups?.digit === '1' && typeof gen === 'function') {
            window.anotherimEngine = 'es2020';
        }
    } catch {
        // Then the engine parsed it all, and the flag stays unset for a
        // reason the guard cannot tell from an old engine; it says so too.
    }
})();
