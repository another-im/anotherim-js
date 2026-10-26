/*
 * test/page.mjs's stand-in for the worker's `./tacky.mjs`, where a test
 * needs the backend to fail in a way the real one will not on demand: the
 * real createTacky (named by this module's `built` query), passed through
 * `globalThis.tackyTestBackend` as the test set it --
 *
 *   create(real)  replaces the call: throws, or returns what it likes
 *   wrap(Module)  changes the module the real call made (its ccall, its FS)
 *
 * and through untouched when there is none.
 */
const built = new URL(import.meta.url).searchParams.get('built');

export default async function createTacky(...args) {
    const { default: real } = await import(built);
    const test = globalThis.tackyTestBackend ?? {};
    if (test.create) return test.create(() => real(...args));
    const Module = await real(...args);
    return test.wrap ? test.wrap(Module) : Module;
}
