import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackendNotices } from '../src/state/notices.js';
import { DIALOG_MODE, Preferences } from '../src/state/preferences.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async (_cmd: string): Promise<unknown> => null) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const g = globalThis as { __TAURI_INTERNALS__?: unknown };

async function setup() {
    const { transport, backend } = await fakeBackend();
    return { transport, store: new Store(backend) };
}

describe('Preferences', () => {
    afterEach(() => vi.unstubAllGlobals());

    async function refreshed(stored: Record<string, string>) {
        const { transport, store } = await setup();
        const p = new Preferences(store);
        const done = p.refresh();
        transport.answerSettings((key) => stored[key] ?? '');
        await done;
        return { transport, store, p };
    }

    function logFrames(t: FakeTransport) {
        return t.sent.filter((f) => f[0] === 'log').map((f) => [f[1], f[2]]);
    }

    it('pushes the log switches once the store is open, as AppController does, the native loggers following the level', async () => {
        const { transport, p } = await refreshed({ log_level: 'debug' });
        expect(logFrames(transport)).toEqual([
            ['set_enabled', { enabled: false }],
            ['get_file', {}],
            ['set_level', { level: 'debug' }],
            ['set_native_level', { level: 'debug' }],
        ]);
        // No media backend is asked about: the shell is built for one.
        expect(transport.calls('media', 'backend')).toHaveLength(0);
        // Down to Info: WebRTC's loggers go quiet with it (no switch of their own, 2026-11-29).
        transport.sent.length = 0;
        p.set('log_level', 'info');
        expect(logFrames(transport)).toEqual([
            ['set_level', { level: 'info' }],
            ['set_native_level', { level: 'none' }],
        ]);
        p.set('log_level', 'verbose');
        expect(logFrames(transport).at(-1)).toEqual(['set_native_level', { level: 'debug' }]);
    });

    it('drops a dialog_mode already stored: the setting is gone, custom CSS decides (2026-12-14)', async () => {
        const { p } = await refreshed({ dialog_mode: 'modal' });
        expect(p.get(DIALOG_MODE)).toBe('auto');
    });

    it('writes as notifies and re-pushes a log switch when it changes, the native level right after the level', async () => {
        const { transport, p } = await refreshed({});
        expect(p.get('attachment_autofetch')).toBe('contacts');
        p.set('log_level', 'info');
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'log_level', value: 'info' });
        expect(logFrames(transport).slice(-2)).toEqual([
            ['set_level', { level: 'info' }],
            ['set_native_level', { level: 'none' }],
        ]);
        // A key with a default of "" travels as "" (a real value, not unset).
        p.set('log_to_file', '');
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'log_to_file', value: '' });
    });

    describe('a start that gave the log its own level or file (interop #40)', () => {
        afterEach(() => {
            delete g.__TAURI_INTERNALS__;
            invoke.mockReset();
            invoke.mockImplementation(async () => null);
        });

        function shell(given: unknown) {
            g.__TAURI_INTERNALS__ = {};
            invoke.mockImplementation(async (cmd: string) => {
                if (cmd !== 'debug_given') throw new Error(`unexpected ${cmd}`);
                if (given instanceof Error) throw given;
                return given;
            });
        }

        it('pushes neither stored switch over --debug-file and --debug-level, and shows what is in force', async () => {
            shell({ level: true, file: true });
            const { transport, p } = await refreshed({ log_level: 'error', log_to_file: '0' });
            expect(invoke).toHaveBeenCalledWith('debug_given');
            const frames = logFrames(transport);
            expect(frames.some(([m]) => m === 'set_enabled' || m === 'set_level')).toBe(false);
            expect(frames.map(([m]) => m)).toContain('get_file');
            expect(p.logToFile).toBe(true);
            // The backend's level is shown, not the stored one.
            transport.answer('log', 'get_level', 'verbose');
            await flush();
            expect(p.logLevel).toBe('verbose');
        });

        it('lets the person change either in Settings, even to the value already stored', async () => {
            shell({ level: true, file: true });
            const { transport, p } = await refreshed({ log_level: 'warning', log_to_file: '0' });
            p.set('log_to_file', '0');
            expect(logFrames(transport).at(-2)).toEqual(['set_enabled', { enabled: false }]);
            expect(p.logToFile).toBe(false);
            p.set('log_level', 'warning');
            expect(logFrames(transport).slice(-2)).toEqual([
                ['set_level', { level: 'warning' }],
                ['set_native_level', { level: 'none' }],
            ]);
            expect(p.logLevel).toBe('warning');
        });

        it('pushes the stored switches as before where the start gave neither, or the shell cannot say', async () => {
            for (const given of [{ level: false, file: false }, null, new Error('no such command')]) {
                shell(given);
                const { transport, p } = await refreshed({ log_level: 'info', log_to_file: '1' });
                const frames = logFrames(transport);
                expect(frames).toContainEqual(['set_enabled', { enabled: true }]);
                expect(frames).toContainEqual(['set_level', { level: 'info' }]);
                expect(p.logToFile).toBe(true);
                expect(p.logLevel).toBe('info');
            }
        });
    });

    describe('the level, whoever reads the log', () => {
        const LEVELS = ['set_level', 'set_native_level'];
        const levels = (t: FakeTransport) => logFrames(t).filter(([m]) => LEVELS.includes(String(m))).map(([m, a]) => [m, (a as { level: string }).level]);
        const QUIET = [['set_level', 'warning'], ['set_native_level', 'none']];
        const LOUD = [['set_level', 'debug'], ['set_native_level', 'debug']];

        afterEach(() => {
            delete g.__TAURI_INTERNALS__;
            invoke.mockReset();
            invoke.mockImplementation(async () => null);
        });

        function app(given = { level: false, file: false }) {
            g.__TAURI_INTERNALS__ = {};
            invoke.mockImplementation(async (cmd: string) => (cmd === 'debug_given' ? given : null));
        }

        it('is the chosen one in an app that writes its log and in a browser, warning in an app that does not', async () => {
            for (const [inApp, file, want] of [[true, '1', LOUD], [true, '0', QUIET], [false, '1', LOUD], [false, '0', LOUD]] as const) {
                delete g.__TAURI_INTERNALS__;
                if (inApp) app();
                const { transport, p } = await refreshed({ log_level: 'debug', log_to_file: file });
                expect(levels(transport), `${inApp ? 'app' : 'browser'}, log_to_file ${file}`).toEqual(want);
                // The choice stays, and is what Settings shows.
                expect(p.logLevel).toBe('debug');
                expect(transport.calls('setting', 'set')).toHaveLength(0);
            }
        });

        it('goes with the switch turned while the app runs, and a level picked with the log off waits for it', async () => {
            app();
            const { transport, p } = await refreshed({ log_level: 'debug', log_to_file: '1' });
            const after = (fn: () => void) => {
                transport.sent.length = 0;
                fn();
                return levels(transport);
            };
            expect(after(() => p.set('log_to_file', '0'))).toEqual(QUIET);
            expect(after(() => p.set('log_to_file', '1'))).toEqual(LOUD);
            p.set('log_to_file', '0');
            expect(after(() => p.set('log_level', 'verbose'))).toEqual(QUIET);
            expect(after(() => p.set('log_to_file', '1'))).toEqual([['set_level', 'verbose'], ['set_native_level', 'debug']]);
        });

        it("is the start's own while it gave one, whatever the switch; with its file alone the chosen one, until the switch goes off", async () => {
            app({ level: true, file: false });
            const own = await refreshed({ log_level: 'info', log_to_file: '0' });
            expect(levels(own.transport).some(([m]) => m === 'set_level')).toBe(false);
            own.transport.answer('log', 'get_level', 'debug');
            await flush();
            own.transport.sent.length = 0;
            own.p.set('log_to_file', '1');
            expect(levels(own.transport)).toEqual([]);
            expect(own.p.logLevel).toBe('debug');
            app({ level: false, file: true });
            const { transport, p } = await refreshed({ log_level: 'debug', log_to_file: '0' });
            expect(levels(transport)).toEqual(LOUD);
            transport.sent.length = 0;
            p.set('log_to_file', '0');
            expect(levels(transport)).toEqual(QUIET);
        });
    });

    // Forge #283: the shell keeps the choice for the backend a push starts with no page (log_days.rs CHOICE_FILE).
    it('tells the shell the log choice, on and its level or off, as it changes', async () => {
        // What the tests before left on its way to the shell arrives first.
        await flush();
        g.__TAURI_INTERNALS__ = {};
        invoke.mockReset();
        invoke.mockImplementation(async (cmd: string) => (cmd === 'debug_given' ? { level: false, file: false } : null));
        try {
            const { p } = await refreshed({ log_level: 'debug', log_to_file: '1' });
            const told = (last: unknown) =>
                vi.waitFor(() => expect(invoke.mock.calls.filter((c) => c[0] === 'log_choice').map((c) => (c as unknown[])[1]).at(-1)).toEqual(last));
            await told({ on: true, level: 'debug' });
            p.set('log_level', 'info');
            await told({ on: true, level: 'info' });
            p.set('log_to_file', '0');
            await told({ on: false, level: 'info' });
        } finally {
            delete g.__TAURI_INTERNALS__;
            invoke.mockReset();
            invoke.mockImplementation(async () => null);
        }
    });

    it('leaves the level to ?log= when the page was opened with one', async () => {
        vi.stubGlobal('location', { search: '?log=verbose' } as Location);
        const { transport } = await refreshed({ log_level: 'error' });
        expect(logFrames(transport).some(([m]) => m === 'set_level')).toBe(false);
    });
});

describe('BackendNotices', () => {
    it('shows an error event for six seconds, and a tap dismisses it', async () => {
        vi.useFakeTimers();
        const { transport, store } = await setup();
        const n = new BackendNotices(store);
        transport.event('error', 'Background', { message: 'socket handler blew up' });
        expect(n.message).toBe('Something went wrong');
        vi.advanceTimersByTime(6001);
        expect(n.message).toBe('');
        transport.event('error', 'MethodError', { message: 'bad args' });
        n.dismiss();
        expect(n.message).toBe('');
        // Nothing to say is not a notice.
        transport.event('error', 'Background', {});
        expect(n.message).toBe('');
        vi.useRealTimers();
    });

    // Review 2026-09-29, M8: the backend going away after it started was a
    // console line; it is a notice that stays until tapped away.
    it('says the backend stopped, and keeps saying it, whether that happened before or after it was made', async () => {
        vi.useFakeTimers();
        const { transport, store } = await setup();
        const n = new BackendNotices(store);
        transport.event('backend', 'Dead', { error: 'no store' });
        expect(n.message).toBe('another.im has stopped working. Restart it. (no store)');
        vi.advanceTimersByTime(60_000);
        expect(n.message).toBe('another.im has stopped working. Restart it. (no store)');
        expect(new BackendNotices(store).message).toBe('another.im has stopped working. Restart it. (no store)');
        n.dismiss();
        expect(n.message).toBe('');
        vi.useRealTimers();
    });
});

describe('the autofetch policy', () => {
    it('follows a changed setting without a reload', async () => {
        const { transport, store } = await setup();
        const { Attachments } = await import('../src/state/attachments.js');
        const seen: string[] = [];
        const a = new Attachments(store.api, (_url, t) => seen.push(t.state));
        a.useContactTest(() => true);
        store.settings.subscribe((k, v) => a.applySetting(k, v));
        transport.event('setting', 'Changed', { key: 'attachment_autofetch', value: 'never' });
        a.want('https://files.example/a.png', { auto: true, from: 'pavel@another.im' });
        // Refused by the policy, so nothing was fetched: the row waits for a tap.
        expect(seen).toEqual(['idle']);
    });
});

/*
 * Conversations' Wi-Fi rule (the user, 2026-11-01: "auto download on
 * wifi"): on a metered connection nothing auto-downloads unless
 * "Auto-download on mobile data" is on. Only the Android shell says metered.
 */
describe('the auto-download on mobile data', () => {
    afterEach(() => {
        delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
    });

    async function policy(metered: () => boolean) {
        const { transport, store } = await setup();
        const { Attachments } = await import('../src/state/attachments.js');
        const seen = new Map<string, string[]>();
        const a = new Attachments(store.api, (url, t) => seen.set(url, [...(seen.get(url) ?? []), t.state]));
        a.useContactTest(() => true);
        a.useOwnDomain(() => 'example.org');
        a.useMetered(metered);
        store.settings.subscribe((k, v) => a.applySetting(k, v));
        const first = (url: string) => {
            a.want(url, { auto: true, from: 'pavel@example.org' });
            return seen.get(url)?.[0];
        };
        return { transport, a, first };
    }

    it('holds every automatic fetch while metered, until the switch is on', async () => {
        let metered = true;
        const { transport, first } = await policy(() => metered);
        expect(first('https://upload.example.org/a.png')).toBe('idle');
        // Off the metered network: the next one comes by itself again.
        metered = false;
        expect(first('https://upload.example.org/b.png')).not.toBe('idle');
        // Metered again, with "Auto-download on mobile data" on.
        metered = true;
        transport.event('setting', 'Changed', { key: 'attachment_autofetch_metered', value: '1' });
        expect(first('https://upload.example.org/c.png')).not.toBe('idle');
        transport.event('setting', 'Changed', { key: 'attachment_autofetch_metered', value: '0' });
        expect(first('https://upload.example.org/d.png')).toBe('idle');
    });

    it('never holds a tap', async () => {
        const seen: string[] = [];
        const { store } = await setup();
        const { Attachments } = await import('../src/state/attachments.js');
        const a = new Attachments(store.api, (_url, t) => seen.push(t.state));
        a.useMetered(() => true);
        a.want('https://upload.example.org/a.png', { from: 'pavel@example.org' });
        expect(seen[0]).not.toBe('idle');
    });

    it('asks the Android shell, and nothing else is ever metered', async () => {
        const { metered } = await import('../src/state/metered.js');
        const { fakeAndroidShell } = await import('./android-shell-fake.js');
        const g = globalThis as { AndroidShell?: unknown };
        expect(metered()).toBe(false);
        g.AndroidShell = fakeAndroidShell({ metered: () => true });
        expect(metered()).toBe(true);
        g.AndroidShell = fakeAndroidShell({ metered: () => false });
        expect(metered()).toBe(false);
        // A shell from before the method, or one that throws: not metered.
        g.AndroidShell = fakeAndroidShell({});
        expect(metered()).toBe(false);
        g.AndroidShell = fakeAndroidShell({
            metered: () => {
                throw new Error('gone');
            },
        });
        expect(metered()).toBe(false);
    });
});
