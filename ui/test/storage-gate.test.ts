// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { storageControl } from '../src/state/storage.js';
import '../src/views/storage-gate.js';
// Loaded before any store opens, as the app loads it.
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimStorageGate } from '../src/views/storage-gate.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The storage gate over a split store (the design of 2026-10-20): in `call`
 * the accounts are open for calls and the chats stay shut behind "Your
 * messages are locked", whose Unlock is the presence key's prompt; the
 * recovery key is asked for only when that key failed, once after a split
 * made without it, and the gate says where no hardware holds the key.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The shell's commands, each answered by name; an Error is thrown. */
function shellCommands(answers: Record<string, unknown>) {
    const asked: string[] = [];
    const load = async () =>
        (async (cmd: string) => {
            asked.push(cmd);
            const a = answers[cmd];
            if (a instanceof Error) throw a;
            return a ?? null;
        }) as never;
    return { asked, load };
}

const ENCLAVE = { available: true, hardware: true, kind: 'secure-enclave' };
const KEYRING = { available: true, hardware: false, kind: 'secret-service' };

async function callStore(answers: Record<string, unknown>) {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'call' }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    const shell = shellCommands(answers);
    desktopKey(store, shell.load);
    await store.begin();
    return { backend, store, asked: shell.asked };
}

async function gate(store: Store, status: string) {
    const el = document.createElement('aim-storage-gate') as AimStorageGate;
    el.store = store;
    el.status = status;
    document.body.replaceChildren(el);
    await el.updateComplete;
    await wait(20);
    await el.updateComplete;
    return el;
}

afterEach(() => document.body.replaceChildren());

describe('the storage gate in call', () => {
    it('draws the gate and no chat, with the call dock and the overlays for a call that rings', async () => {
        const { backend, store, asked } = await callStore({ presence_key_probe: ENCLAVE, presence_key_read: new Error('cancelled') });
        expect([store.state.storageStatus, store.state.storageBlocked]).toEqual(['call', true]);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        await wait(20);
        const root = shell.shadowRoot!;
        const g = root.querySelector('aim-storage-gate') as AimStorageGate;
        expect(g).not.toBeNull();
        expect(root.querySelector('aim-chat-list')).toBeNull();
        expect(root.querySelector('.panes')).toBeNull();
        expect(root.querySelector('aim-call-dock')).not.toBeNull();
        expect(root.querySelector('aim-overlays')).not.toBeNull();
        await g.updateComplete;
        const text = g.shadowRoot!.textContent!;
        expect(text).toContain('Your messages are locked');
        expect(text).toContain('Calls still reach you while your messages are locked.');
        // The prompt went up by itself once and was cancelled: Unlock, no passphrase.
        expect(asked.filter((c) => c === 'presence_key_read')).toHaveLength(1);
        expect(g.shadowRoot!.querySelector('.presence')!.textContent!.trim()).toBe('Unlock with Touch ID');
        expect(g.shadowRoot!.querySelector('#pass')).toBeNull();
        expect(g.shadowRoot!.querySelector('.not-hardware')).toBeNull();
        // Unlock asks again.
        g.shadowRoot!.querySelector<HTMLButtonElement>('.presence')!.click();
        await wait(10);
        expect(asked.filter((c) => c === 'presence_key_read')).toHaveLength(2);
        await backend.stop();
    });

    it('says when no hardware holds the key', async () => {
        const { backend, store } = await callStore({ presence_key_probe: KEYRING, presence_key_read: new Error('cancelled') });
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.querySelector('.not-hardware')!.textContent).toContain('is not protected by hardware');
        expect(g.shadowRoot!.querySelector('.presence')!.textContent!.trim()).toBe('Unlock');
        await backend.stop();
    });

    it('asks for the recovery key, with the reason, when the presence key is gone', async () => {
        const { backend, store } = await callStore({ presence_key_probe: ENCLAVE, presence_key_read: null });
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.querySelector('#pass')).not.toBeNull();
        expect(g.shadowRoot!.querySelector('.why')!.textContent).toContain('no longer has the key that opens your messages');
        // The prompt stays on offer beside it.
        expect(g.shadowRoot!.querySelector('.presence')).not.toBeNull();
        await backend.stop();
    });
});

describe('the one-time recovery key request', () => {
    it('comes after a split made without it; Later lets the gate go', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        transport.answer('storage', 'status', 'locked');
        await flush();
        const c = storageControl(store);
        c.hold();
        const after = c.afterSplit();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] });
        await after;
        expect(c.tierStep).toBe('phrase');
        const g = await gate(store, 'unlocked');
        const form = g.shadowRoot!.querySelector('.phrase')!;
        expect(form.textContent).toContain("Enter your recovery key once so it can still open your messages if this device's key is lost.");
        const before = transport.calls('storage', 'status').length;
        g.shadowRoot!.querySelector<HTMLButtonElement>('.later')!.click();
        expect(c.tierStep).toBe('');
        // Let go: the status is read again, which opens the app.
        expect(transport.calls('storage', 'status').length).toBe(before + 1);
    });

    it('Save sends set_passphrase with what was typed', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        transport.answer('storage', 'status', 'locked');
        await flush();
        const c = storageControl(store);
        c.hold();
        const after = c.afterSplit();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] });
        await after;
        const g = await gate(store, 'unlocked');
        const input = g.shadowRoot!.querySelector<HTMLInputElement>('#pass')!;
        input.value = ' ABCDE-FGHJK ';
        input.dispatchEvent(new Event('input'));
        await g.updateComplete;
        g.shadowRoot!.querySelector<HTMLFormElement>('form')!.requestSubmit();
        await flush();
        expect(transport.calls('storage', 'set_passphrase')[0]![0]).toEqual({ passphrase: 'ABCDE-FGHJK' });
    });
});
