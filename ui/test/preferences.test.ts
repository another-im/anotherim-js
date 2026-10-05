import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackendNotices } from '../src/state/notices.js';
import { Preferences } from '../src/state/preferences.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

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
        for (const [args, token] of transport.calls('setting', 'get')) {
            transport.deliver(['result', token!, stored[String(args.key)] ?? '']);
        }
        await done;
        return { transport, store, p };
    }

    function logFrames(t: FakeTransport) {
        return t.sent.filter((f) => f[0] === 'log').map((f) => [f[1], f[2]]);
    }

    it('pushes the three log switches once the store is open, as AppController does', async () => {
        const { transport, p } = await refreshed({ log_level: 'debug', log_native: '1' });
        expect(logFrames(transport)).toEqual([
            ['set_enabled', { enabled: false }],
            ['get_file', {}],
            ['set_level', { level: 'debug' }],
            ['set_native_level', { level: 'debug' }],
            ['get_native_level', { source: 'libdatachannel' }],
        ]);
        // No media backend is asked about: the shell is built for one.
        expect(transport.calls('media', 'backend')).toHaveLength(0);
        transport.fail('log', 'get_native_level', 'no native loggers');
        await flush();
        expect(p.nativeLogs).toBe(false);
    });

    it('writes as notifies and re-pushes a log switch when it changes', async () => {
        const { transport, p } = await refreshed({});
        expect(p.get('attachment_autofetch')).toBe('contacts');
        p.set('log_level', 'info');
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'log_level', value: 'info' });
        expect(logFrames(transport).at(-1)).toEqual(['set_level', { level: 'info' }]);
        // A key with a default of "" travels as "" (a real value, not unset).
        p.set('log_to_file', '');
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'log_to_file', value: '' });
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
        expect(n.message).toBe('socket handler blew up');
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
        expect(n.message).toBe('The backend stopped: no store');
        vi.advanceTimersByTime(60_000);
        expect(n.message).toBe('The backend stopped: no store');
        expect(new BackendNotices(store).message).toBe('The backend stopped: no store');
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
