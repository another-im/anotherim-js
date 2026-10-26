import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { androidCallbacks, type AndroidCallShell } from '../src/state/android-shell.js';
import { installNativeCalls } from '../src/state/native-calls.js';
import { Store } from '../src/state/store.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { FakeTransport, flush } from './fake-transport.js';
import { autoAnswer } from './state-cov-helpers.js';

/*
 * The Android call surface's bridge when it throws (an older shell, a
 * dead binder): the page goes on with no route and no lock-screen word,
 * and a call it answers itself is still answered.
 */

const ACC = 'ann@example.org';
const PAVEL = 'pavel@example.org';

async function booted(shell: AndroidCallShell) {
    const transport = new FakeTransport();
    autoAnswer(transport, {
        'storage.status': 'plaintext',
        'audio.engine': 'native',
        'account.list': [ACC],
        'setting.get': '',
        'roster.get': [],
        'chatlist.get': [],
        'calls.list': [],
    });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { transport, store, native: installNativeCalls(store, shell) };
}

const thrower = (what: string) => () => {
    throw new Error(`${what}: DeadObjectException`);
};

afterEach(() => {
    const cb = androidCallbacks();
    delete cb.__anotherCallOpen;
    delete cb.__anotherCallAudioRoute;
    delete cb.__anotherCallPermission;
    vi.restoreAllMocks();
});

describe('a call shell that throws', () => {
    it('is read as no route and nothing to open, and no lock-screen word either way', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const shell = fakeAndroidShell({
            callAudioRoute: thrower('callAudioRoute'),
            callsFullScreenAllowed: thrower('callsFullScreenAllowed'),
            requestFullScreenCalls: thrower('requestFullScreenCalls'),
        });
        const { native } = await booted(shell);
        expect(native.available).toBe(true);
        expect(native.route).toBe('');
        expect(warn).toHaveBeenCalledWith('anotherim: the call shell could not be read', expect.any(Error));
        expect(native.fullScreenAllowed()).toBeNull();
        expect(native.requestFullScreen()).toBe(false);
    });

    it('still answers a call the page accepts when the shell cannot be told', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const shell = fakeAndroidShell({ callAccepted: thrower('callAccepted') });
        const { transport, store } = await booted(shell);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 's1', from: PAVEL, video: false });
        await flush();
        store.callAction('s1', 'accept');
        expect(Object.values(store.state.calls)[0]!.state).toBe('connecting');
        expect(warn).toHaveBeenCalledWith('anotherim: callAccepted failed', expect.any(Error));
    });
});
