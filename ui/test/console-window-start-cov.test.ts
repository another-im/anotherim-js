// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * The XML console's own window starting (console-window.ts
 * `startConsoleWindow`): nothing on a page that is not one; in a browser
 * popup the console speaks to the main tab over the BroadcastChannel the
 * address names; in the desktop shell it speaks to the shell.
 */

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined) }));
vi.mock('@tauri-apps/api/core', () => ({
    invoke,
    Channel: class {
        onmessage: ((m: string) => void) | null = null;
    },
}));

import { consoleSource, startConsoleWindow } from '../src/console-window.js';
import { BridgeSource, TauriConsoleSource } from '../src/state/xml-console-window.js';
import { useWindowShell } from '../src/state/window-frame.js';
import type { AimXmlConsole } from '../src/views/sheets/xml-console.js';
import { WAIT } from './timing.js';

const g = globalThis as { __TAURI_INTERNALS__?: unknown };
let was = '';

afterEach(() => {
    if (was) history.replaceState(null, '', was);
    was = '';
    delete g.__TAURI_INTERNALS__;
    useWindowShell(null);
    document.body.replaceChildren();
    invoke.mockClear();
});

function at(query: string): void {
    was = location.href;
    history.replaceState(null, '', `/${query}`);
}

describe('the console window starting', () => {
    it('does nothing on a page that is not a console window', () => {
        at('?view=chat');
        document.body.innerHTML = '<p>app</p>';
        startConsoleWindow();
        expect(document.body.querySelector('aim-xml-console')).toBeNull();
        expect(document.body.textContent).toBe('app');
    });

    it('puts the account’s console up in a browser popup, over the channel the address names', async () => {
        at('?view=xml-console&acc=ann%40another.im&ch=c1');
        startConsoleWindow();
        const el = document.body.querySelector('aim-xml-console') as AimXmlConsole;
        expect(el).toBeTruthy();
        expect(el.acc).toBe('ann@another.im');
        expect(el.windowed).toBe(true);
        expect(el.source).toBeInstanceOf(BridgeSource);
        expect(document.title).toContain('ann@another.im');
        el.remove();
    });

    it('speaks to the desktop shell in a Tauri window', async () => {
        g.__TAURI_INTERNALS__ = {};
        at('?view=xml-console&acc=ann%40another.im');
        startConsoleWindow();
        const el = document.body.querySelector('aim-xml-console') as AimXmlConsole;
        expect(el.source).toBeInstanceOf(TauriConsoleSource);
        await vi.waitFor(() => expect(invoke.mock.calls.length).toBeGreaterThan(0), WAIT);
        el.remove();
    });

    it('picks the source by the host', () => {
        expect(consoleSource({ ch: 'x' }, true)).toBeInstanceOf(TauriConsoleSource);
        expect(consoleSource({ ch: 'x' }, false)).toBeInstanceOf(BridgeSource);
    });
});
