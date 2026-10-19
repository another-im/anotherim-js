// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { StorageControl, storageControl } from '../src/state/storage.js';
import { androidCallbacks } from '../src/state/android-shell.js';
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
        // Called the recovery key, as everywhere else on the gate.
        expect(g.shadowRoot!.querySelector<HTMLInputElement>('#pass')!.placeholder).toBe('Recovery key');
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

/*
 * The review of 2026-10-20 over the gate: a window hidden in the tray waits
 * for sight before it prompts; a store held for its split draws a call that
 * rings; over the phone's lock screen nothing prompts until the phone is
 * unlocked; a cancelled split keeps the hold; the recovery key is not asked
 * for where it does not open the messages; the field does not flash before
 * the desktop's probe answers.
 */
describe('the storage gate after the review', () => {
    let visibility: DocumentVisibilityState = 'visible';
    const realVisibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    afterEach(() => {
        visibility = 'visible';
        if (realVisibility) Object.defineProperty(document, 'visibilityState', realVisibility);
        delete androidCallbacks().__anotherDeviceUnlock;
        delete androidCallbacks().__anotherOverLockScreen;
    });
    function seen(state: DocumentVisibilityState) {
        visibility = state;
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
        document.dispatchEvent(new Event('visibilitychange'));
    }

    /** The Android shell's presence half; `locked` is the phone's keyguard. */
    function phone(locked = false) {
        const s = {
            actions: [] as string[],
            locked,
            deviceUnlockSaved: () => true,
            deviceUnlock: (action: string) => void s.actions.push(action),
            deviceUnlockSplit: (passphrase: string) => void s.actions.push(`split:${passphrase}`),
            deviceUnlockPrompt: () => undefined,
            deviceUnlockHardware: () => true,
            deviceLocked: () => s.locked,
        };
        return s;
    }

    /**
     * A store the Android shell opened: `call` (split), or `held` -- an
     * unsplit store opened by this device's key behind the gate's hold,
     * taken while it was still locked, as unlockWithDevice takes it.
     */
    async function androidStore(status: 'call' | 'held', shell: ReturnType<typeof phone>) {
        const mock = new MockTransport({ autoScript: false, accounts: [], storageStatus: status === 'call' ? 'call' : 'locked' });
        const backend = new Backend(mock, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        desktopKey(store, null);
        const control = store.feature('storage', (st) => new StorageControl(st, shell));
        await store.begin();
        if (status === 'held') {
            control.hold();
            mock.setStorageStatus('unlocked');
            await wait(10);
        }
        return { backend, store, control };
    }

    it('a window hidden in the tray waits in call, and prompts once it is seen', async () => {
        seen('hidden');
        const { backend, store, asked } = await callStore({ presence_key_probe: ENCLAVE, presence_key_read: new Error('cancelled') });
        const g = await gate(store, 'call');
        expect(asked.filter((c) => c === 'presence_key_read')).toHaveLength(0);
        expect(g.shadowRoot!.textContent).toContain('Your messages are locked');
        seen('visible');
        await wait(20);
        expect(asked.filter((c) => c === 'presence_key_read')).toHaveLength(1);
        // Once: hidden and seen again does not prompt again after a cancel.
        seen('hidden');
        seen('visible');
        await wait(20);
        expect(asked.filter((c) => c === 'presence_key_read')).toHaveLength(1);
        await backend.stop();
    });

    it('a store held for its split draws the call dock and the overlays beside the gate, and no chat', async () => {
        const { backend, store } = await androidStore('held', phone());
        expect([store.state.storageStatus, store.state.storageBlocked]).toEqual(['unlocked', true]);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        await wait(20);
        const root = shell.shadowRoot!;
        expect(root.querySelector('aim-storage-gate')).not.toBeNull();
        expect(root.querySelector('aim-call-dock')).not.toBeNull();
        expect(root.querySelector('aim-overlays')).not.toBeNull();
        expect(root.querySelector('.panes')).toBeNull();
        await backend.stop();
    });

    it('over the phone’s lock screen nothing prompts; once the phone is unlocked the prompt comes by itself', async () => {
        const s = phone(true);
        const { backend, store } = await androidStore('call', s);
        const g = await gate(store, 'call');
        expect(s.actions).toEqual([]);
        expect(g.shadowRoot!.querySelector('.over-lock')!.textContent).toContain('Unlock your phone to open your messages.');
        expect(g.shadowRoot!.querySelector<HTMLButtonElement>('.presence')!.disabled).toBe(true);
        // The person unlocks the phone: the shell is asked again and the prompt goes up.
        s.locked = false;
        seen('visible');
        await wait(20);
        expect(s.actions).toEqual(['open-main']);
        androidCallbacks().__anotherDeviceUnlock!('cancelled');
        await wait(10);
        expect(g.shadowRoot!.querySelector('.over-lock')).toBeNull();
        await backend.stop();
    });

    it('an unsplit store held over the lock screen is not split there; a cancelled split keeps the hold', async () => {
        const s = phone(true);
        const { backend, store, control } = await androidStore('held', s);
        await gate(store, 'unlocked');
        expect(s.actions).toEqual([]);
        s.locked = false;
        seen('visible');
        await wait(20);
        expect(s.actions).toEqual(['split']);
        androidCallbacks().__anotherDeviceUnlock!('cancelled');
        await wait(10);
        // Held still, the Unlock button asking again.
        expect([control.tierStep, store.state.storageBlocked]).toEqual(['migrate', true]);
        const g = document.body.querySelector('aim-storage-gate') as AimStorageGate;
        await g.updateComplete;
        g.shadowRoot!.querySelector<HTMLButtonElement>('.presence')!.click();
        expect(s.actions).toEqual(['split', 'split']);
        await backend.stop();
    });

    it('in call with the recovery key not yet on the messages, it does not ask for it', async () => {
        const { backend, store } = await callStore({ presence_key_probe: ENCLAVE, presence_key_read: null });
        vi.spyOn(store.api, 'storageInfo').mockResolvedValue({ slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] } as never);
        await storageControl(store).readSlots();
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.querySelector('#pass')).toBeNull();
        const why = g.shadowRoot!.querySelector('.why')!.textContent!;
        expect(why).toContain('no longer has the key that opens your messages');
        expect(why).not.toContain('recovery key');
        await backend.stop();
    });

    it('draws no recovery key field before the desktop’s probe has answered', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'call' }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        // A shell whose probe never answers.
        desktopKey(store, async () => (() => new Promise(() => undefined)) as never);
        await store.begin();
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.textContent).toContain('Your messages are locked');
        expect(g.shadowRoot!.querySelector('#pass')).toBeNull();
        await backend.stop();
    });

    it('hands a call answered over the lock screen on to whoever listened before the gate', async () => {
        let before = 0;
        androidCallbacks().__anotherOverLockScreen = () => void before++;
        const s = { deviceUnlockSaved: () => true, deviceUnlock: () => undefined, deviceUnlockSplit: () => undefined, deviceUnlockPrompt: () => undefined };
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'call' }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        desktopKey(store, null);
        const control = store.feature('storage', (st) => new StorageControl(st, s));
        await store.begin();
        await gate(store, 'call');
        androidCallbacks().__anotherOverLockScreen!();
        expect([before, control.overLockScreen]).toEqual([1, true]);
        document.body.replaceChildren();
        // Given back as it was.
        androidCallbacks().__anotherOverLockScreen!();
        expect(before).toBe(2);
        await backend.stop();
    });
});
