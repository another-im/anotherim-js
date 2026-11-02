import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { certificates } from '../src/state/certificates.js';
import { selection } from '../src/state/selection.js';
import { dismissTopLayer, installShellBack } from '../src/state/shell.js';
import { ShellMuteSync } from '../src/state/shell-mutes.js';
import { Store } from '../src/state/store.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * The back gesture over picked messages and over the certificate question,
 * and the mute list's push to a shell that throws.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
type Back = () => boolean;

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (globalThis as { __anotherBack?: Back }).__anotherBack;
});

describe('a step back', () => {
    it('lets go of the picked messages before it leaves the chat', async () => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('720'), media: q }));
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        installShellBack(store);
        await store.openChat(PAVEL);
        const sel = selection(store);
        sel.toggle(store.state.messages[0]!);
        expect(sel.count).toBe(1);
        const back = (globalThis as { __anotherBack?: Back }).__anotherBack!;
        expect(back()).toBe(true);
        expect(sel.count).toBe(0);
        expect(store.state.openChat).toBe(PAVEL);
        // Then the chat itself, at phone width.
        expect(back()).toBe(true);
        expect(store.state.openChat).toBe('');
        await backend.stop();
    });

    it('puts the certificate question away, to be asked again at the next connect', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const certs = certificates(store);
        transport.event('account', 'CertificateUntrusted', { acc: ACC, host: 'another.im', sha256: 'ab:cd' });
        await flush();
        expect(certs.pending?.host).toBe('another.im');
        expect(dismissTopLayer(store)).toBe(true);
        expect(certs.pending).toBeNull();
        expect(dismissTopLayer(store)).toBe(false);
    });
});

describe('the mute list for the shell', () => {
    it('a shell that throws is told again at the next change, and the failure is logged', async () => {
        const { transport, store } = await seededStore({ [ACC]: [chatRow({ jid: PAVEL, acc: ACC, muted: 1 } as never)] });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        let calls = 0;
        new ShellMuteSync(store, {
            withdraw: () => undefined,
            pushMutes: () => {
                calls++;
                throw new Error('bridge gone');
            },
        });
        await flush();
        expect(calls).toBe(1);
        expect(warn).toHaveBeenCalledWith('anotherim: the mute list did not reach the shell', expect.any(Error));
        // The same list again: not taken as sent, so it goes again.
        transport.event('chatlist', 'Item', { acc: ACC, item: chatRow({ jid: PAVEL, muted: 1 } as never) as never });
        await flush();
        await flush();
        expect(calls).toBeGreaterThan(1);
    });
});
