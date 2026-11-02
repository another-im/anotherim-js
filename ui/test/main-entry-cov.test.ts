// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WAIT } from './timing.js';

/*
 * The page's entry (main.ts): the theme, scale and language settled first,
 * then the app (boot.ts) or, for `?view=xml-console`, the console window
 * alone; a boot that fails says so in the page, and a store another tab
 * holds is named as that.
 */

const { bootMain, consoleStart } = vi.hoisted(() => ({
    bootMain: vi.fn(async () => undefined),
    consoleStart: vi.fn(),
}));
vi.mock('../src/boot.js', () => ({ main: bootMain }));
vi.mock('../src/console-window.js', () => ({ startConsoleWindow: consoleStart }));

let was = '';
beforeEach(() => {
    was = location.href;
    // This launch has had its retry of its own (state/boot-failure.ts,
    // test/boot-failure.test.ts): no reload is left pending after a test.
    sessionStorage.setItem('anotherim.bootRetried', '1');
});

async function start(query: string): Promise<void> {
    delete document.documentElement.dataset.theme;
    history.replaceState(null, '', `/${query}`);
    vi.resetModules();
    await import('../src/main.js');
    // The entry starts itself and returns nothing to wait on.
    await vi.waitFor(() => expect(bootMain.mock.calls.length + consoleStart.mock.calls.length).toBeGreaterThan(0), WAIT);
    await new Promise((r) => setTimeout(r, 0));
}

afterEach(() => {
    history.replaceState(null, '', was);
    bootMain.mockReset();
    bootMain.mockImplementation(async () => undefined);
    consoleStart.mockReset();
    document.body.replaceChildren();
    sessionStorage.clear();
    vi.restoreAllMocks();
});

/** The failure page's words. */
const said = () => document.body.querySelector('.boot-failure p')?.textContent;

describe('the page’s entry', () => {
    it('settles the theme first, then boots the app', async () => {
        let themeAtBoot: string | undefined;
        bootMain.mockImplementation(async () => void (themeAtBoot = document.documentElement.dataset.theme));
        await start('');
        expect(bootMain).toHaveBeenCalledTimes(1);
        expect(consoleStart).not.toHaveBeenCalled();
        // The palette was in force before the app was asked for.
        expect(themeAtBoot).toBeTruthy();
    });

    it('opens the XML console window alone for ?view=xml-console', async () => {
        await start('?view=xml-console');
        expect(consoleStart).toHaveBeenCalledTimes(1);
        expect(bootMain).not.toHaveBeenCalled();
    });

    it('says in the page why the boot failed', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        bootMain.mockRejectedValue(new Error('the wasm did not load'));
        await start('');
        await vi.waitFor(() => expect(said()).toBe('another.im failed to start: the wasm did not load'), WAIT);
        expect(error).toHaveBeenCalled();
        // With its Retry, which reloads.
        expect(document.body.querySelector('.boot-failure button')?.textContent).toBe('Retry');

        bootMain.mockRejectedValue('plain words');
        await start('');
        await vi.waitFor(() => expect(said()).toBe('another.im failed to start: plain words'), WAIT);
    });

    it('names a store another tab holds as that, not as a failure', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        bootMain.mockRejectedValue(Object.assign(new Error('busy'), { code: 'store-busy' }));
        await start('');
        await vi.waitFor(() =>
            expect(said()).toBe('another.im is already open in another tab. Use that tab, or close it and reload this one.'), WAIT,
        );
    });
});
