// @vitest-environment happy-dom
import es from '../src/i18n/es.json';
import et from '../src/i18n/et.json';
import ru from '../src/i18n/ru.json';
import uk from '../src/i18n/uk.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { RELOCK_WAIT_MS, StorageControl, storageControl } from '../src/state/storage.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { LOCKED_NOW, NO_RELOCK, SCREEN_LOCKED, deviceLock } from '../src/state/device-lock.js';
import '../src/views/storage-gate.js';
// Loaded before any store opens, as the app loads it.
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimStorageGate } from '../src/views/storage-gate.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The storage gate over a split store (the design of 2026-10-20): in `call`
 * the accounts are open for calls and the chats stay shut behind "Your
 * messages are locked", whose Unlock is the presence key's prompt; the
 * passphrase is asked for only when that key failed and it opens the
 * messages, Start over offered where nothing else does, and the gate says
 * where no hardware holds the key.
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
const HELLO = { available: true, hardware: true, kind: 'windows-hello' };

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
        expect(g.shadowRoot!.querySelector('.not-hardware')!.textContent).toContain('not in hardware');
        expect(g.shadowRoot!.querySelector('.presence')!.textContent!.trim()).toBe('Unlock');
        await backend.stop();
    });

    it('asks for the passphrase, with the reason, when the presence key is gone and the passphrase opens the messages', async () => {
        const { backend, store } = await callStore({ presence_key_probe: ENCLAVE, presence_key_read: null });
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.querySelector('#pass')).not.toBeNull();
        // The passphrase, by that name: there is no recovery key any more.
        expect(g.shadowRoot!.querySelector<HTMLInputElement>('#pass')!.placeholder).toBe('passphrase');
        expect(g.shadowRoot!.querySelector('.start-over')).toBeNull();
        expect(g.shadowRoot!.querySelector('.why')!.textContent).toContain('no longer has the key that opens your messages');
        // The prompt stays on offer beside it.
        expect(g.shadowRoot!.querySelector('.presence')).not.toBeNull();
        await backend.stop();
    });

    // Issue #313.
    it('names the two buttons apart where the passphrase is asked beside the prompt, in every language', async () => {
        const { backend, store } = await callStore({ presence_key_probe: KEYRING, presence_key_read: null });
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.querySelector('#pass')).not.toBeNull();
        const words = [...g.shadowRoot!.querySelectorAll('.buttons button')].map((b) => b.textContent!.trim());
        expect(words).toEqual(['Use this device', 'Unlock']);
        for (const c of [es, et, ru, uk] as Array<Record<string, unknown>>) expect(new Set(words.map((w) => c[w])).size, String(c[words[0]!])).toBe(2);
        await backend.stop();
    });
});

describe('a split made without the passphrase', () => {
    it('lets the gate go at once: no recovery key is asked for (the user, 2026-10-25)', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        transport.answer('storage', 'status', 'locked');
        await flush();
        const c = storageControl(store);
        c.hold();
        const before = transport.calls('storage', 'status').length;
        const after = c.afterSplit();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] });
        await after;
        expect(c.tierStep).toBe('');
        // Let go: the status is read again, which opens the app.
        expect(transport.calls('storage', 'status').length).toBe(before + 1);
        expect(transport.calls('storage', 'set_passphrase')).toHaveLength(0);
    });
});

/*
 * The review of 2026-10-20 over the gate: a window hidden in the tray waits
 * for sight before it prompts; a store held for its split draws a call that
 * rings; over the phone's lock screen nothing prompts until the phone is
 * unlocked; a cancelled split keeps the hold; the passphrase is not asked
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
        delete androidCallbacks().__anotherDeviceLocked;
        delete androidCallbacks().__anotherScreenOff;
        delete androidCallbacks().__anotherScreenUnlocked;
        sessionStorage.removeItem(SCREEN_LOCKED);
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
        return { backend, store, control, mock };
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

    it('after a cancel it asks nothing on coming back, but the phone locking again arms one more prompt (the user, 2026-10-25)', async () => {
        const s = phone();
        const { backend, store } = await androidStore('call', s);
        await gate(store, 'call');
        expect(s.actions).toEqual(['open-main']);
        androidCallbacks().__anotherDeviceUnlock!('cancelled');
        await wait(10);
        // Switching away and back asks nothing.
        seen('hidden');
        seen('visible');
        await wait(20);
        expect(s.actions).toEqual(['open-main']);
        // The phone locked (DeviceLock.kt), then the app is seen again: one prompt, not a loop.
        seen('hidden');
        androidCallbacks().__anotherDeviceLocked!();
        seen('visible');
        await wait(20);
        expect(s.actions).toEqual(['open-main', 'open-main']);
        androidCallbacks().__anotherDeviceUnlock!('cancelled');
        await wait(10);
        seen('hidden');
        seen('visible');
        await wait(20);
        expect(s.actions).toEqual(['open-main', 'open-main']);
        await backend.stop();
    });

    it('after Lock now the reloaded gate waits for Unlock, once (the Kraken-style lock, 2026-10-27)', async () => {
        const s = phone();
        const { backend, store } = await androidStore('call', s);
        sessionStorage.setItem(LOCKED_NOW, '1');
        const g = await gate(store, 'call');
        // No prompt by itself: the person just asked for the lock.
        expect(s.actions).toEqual([]);
        expect(sessionStorage.getItem(LOCKED_NOW)).toBeNull();
        seen('hidden');
        seen('visible');
        await wait(20);
        expect(s.actions).toEqual([]);
        // Unlock is theirs to tap.
        g.shadowRoot!.querySelector<HTMLButtonElement>('.presence')!.click();
        await wait(10);
        expect(s.actions).toEqual(['open-main']);
        await backend.stop();
        // The next page (another reload) prompts as ever: the flag was taken once.
        const again = phone();
        const next = await androidStore('call', again);
        await gate(next.store, 'call');
        expect(again.actions).toEqual(['open-main']);
        await next.backend.stop();
    });

    it('a page reloaded under the Mac’s lock screen prompts not there but at the unlock, once, and a cancel does not loop (the user, 2026-10-27, "Mac: after screen lock")', async () => {
        const { backend, store, asked } = await callStore({ presence_key_probe: ENCLAVE, presence_key_read: new Error('cancelled') });
        const reads = () => asked.filter((c) => c === 'presence_key_read').length;
        // The page reloaded with the screen locked: WebKit calls it in sight.
        sessionStorage.setItem(SCREEN_LOCKED, '1');
        const g = await gate(store, 'call');
        expect(reads()).toBe(0);
        expect(g.shadowRoot!.querySelector<HTMLButtonElement>('.presence')).not.toBeNull();
        // The screen unlocked (`device-unlocked`): Touch ID by itself.
        deviceLock(store).screenUnlocked();
        await wait(20);
        expect(reads()).toBe(1);
        // Cancelled: the window coming and going, the focus, asks nothing more.
        seen('hidden');
        seen('visible');
        window.dispatchEvent(new Event('focus'));
        deviceLock(store).screenUnlocked();
        await wait(20);
        expect(reads()).toBe(1);
        // A lock with the tier already closed: held behind it, then once more at its unlock.
        deviceLock(store).screenOff();
        deviceLock(store).locked();
        await wait(20);
        expect(reads()).toBe(1);
        deviceLock(store).screenUnlocked();
        await wait(20);
        expect(reads()).toBe(2);
        await backend.stop();
    });

    it('on the phone, a prompt the screen-off cut short comes again by itself at the unlock, once (the user, 2026-10-27)', async () => {
        const s = phone();
        const { backend, store } = await androidStore('call', s);
        await gate(store, 'call');
        expect(s.actions).toEqual(['open-main']);
        // The power key with the prompt up: the screen off, the prompt cancelled.
        androidCallbacks().__anotherScreenOff!();
        androidCallbacks().__anotherDeviceUnlock!('cancelled');
        seen('hidden');
        await wait(10);
        // Seen again within the phone's lock delay, the screen still counted locked: nothing.
        seen('visible');
        await wait(20);
        expect(s.actions).toEqual(['open-main']);
        // Unlocked with the app in front (DeviceLock.unlocked): the prompt by itself.
        androidCallbacks().__anotherScreenUnlocked!();
        await wait(20);
        expect(s.actions).toEqual(['open-main', 'open-main']);
        androidCallbacks().__anotherDeviceUnlock!('cancelled');
        await wait(10);
        seen('hidden');
        seen('visible');
        androidCallbacks().__anotherScreenUnlocked!();
        await wait(20);
        expect(s.actions).toEqual(['open-main', 'open-main']);
        await backend.stop();
    });

    it('on the phone, a page reloaded by a lock that closed the messages for the fingerprint waits for the unlock, then prompts (NO_RELOCK)', async () => {
        const s = phone();
        // The keyguard not locked yet (the phone's lock delay), the page reloaded in sight.
        sessionStorage.setItem(SCREEN_LOCKED, '1');
        sessionStorage.setItem(NO_RELOCK, '1');
        const { backend, store } = await androidStore('call', s);
        await gate(store, 'call');
        expect(s.actions).toEqual([]);
        androidCallbacks().__anotherScreenUnlocked!();
        await wait(20);
        expect(s.actions).toEqual(['open-main']);
        await backend.stop();
    });

    it('after Lock now an unlock of the screen asks nothing either: the person taps Unlock', async () => {
        const s = phone();
        const { backend, store } = await androidStore('call', s);
        sessionStorage.setItem(LOCKED_NOW, '1');
        await gate(store, 'call');
        androidCallbacks().__anotherScreenOff!();
        androidCallbacks().__anotherScreenUnlocked!();
        await wait(20);
        expect(s.actions).toEqual([]);
        await backend.stop();
    });

    /** The phone, with the shell's word on a silent reopen at the unlock (DeviceLock.kt, Relock.kt). */
    function relocking(locked: boolean) {
        const s = Object.assign(phone(locked), { relock: true, deviceRelockPending: () => s.relock });
        return s;
    }

    it('while the shell opens the messages again by itself at the unlock, the reloaded gate only waits, and goes with them (the silent reopen, 2026-10-27)', async () => {
        const s = relocking(true);
        const { backend, store, mock } = await androidStore('call', s);
        // Over the lock screen (a call answered there): the locked card, no prompt.
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.textContent).toContain('Your messages are locked');
        // Unlocked: the plain wait, no prompt and no Unlock button.
        s.locked = false;
        seen('visible');
        await wait(20);
        await g.updateComplete;
        expect(g.shadowRoot!.querySelector('.loading')).not.toBeNull();
        expect(g.shadowRoot!.querySelector('.presence')).toBeNull();
        expect(s.actions).toEqual([]);
        // The shell opened them (and says so a moment longer, Relock.REOPEN_GRACE_MS):
        // libtacky's word takes the gate down, nothing was asked.
        mock.setStorageStatus('unlocked');
        androidCallbacks().__anotherRelock!(true);
        await wait(20);
        expect([store.state.storageStatus, store.state.storageBlocked]).toEqual(['unlocked', false]);
        g.status = 'unlocked';
        s.relock = false;
        await g.updateComplete;
        expect(s.actions).toEqual([]);
        await backend.stop();
    });

    it('told the silent reopen failed, the gate asks for the fingerprint as after any close', async () => {
        const s = relocking(false);
        const { backend, store } = await androidStore('call', s);
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.querySelector('.loading')).not.toBeNull();
        expect(s.actions).toEqual([]);
        s.relock = false;
        androidCallbacks().__anotherRelock!(false);
        await wait(20);
        expect(s.actions).toEqual(['open-main']);
        await backend.stop();
    });

    it('a silent reopen that never comes is waited for a while, then the gate asks for the fingerprint (the audit of 2026-10-27, finding 10)', async () => {
        const s = relocking(false);
        const { backend, store } = await androidStore('call', s);
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.querySelector('.loading')).not.toBeNull();
        seen('visible');
        await wait(20);
        expect(s.actions).toEqual([]);
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now + RELOCK_WAIT_MS + 1);
        try {
            seen('visible');
            await wait(20);
            await g.updateComplete;
            expect(s.actions).toEqual(['open-main']);
        } finally {
            clock.mockRestore();
        }
        await backend.stop();
    });

    it('the wait for the silent reopen starts at the unlock, not at the lock: a long lock puts up no prompt over the reopen (the user, 2026-10-27)', async () => {
        const s = relocking(false);
        const { backend, store } = await androidStore('call', s);
        // The page reloaded behind the lock screen, the reopen pending.
        sessionStorage.setItem(SCREEN_LOCKED, '1');
        const g = await gate(store, 'call');
        seen('visible');
        await wait(20);
        expect(s.actions).toEqual([]);
        // Three minutes behind the lock, then the unlock: still the wait, no prompt.
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 180_000);
        try {
            seen('visible');
            await wait(20);
            androidCallbacks().__anotherScreenUnlocked!();
            await wait(20);
            await g.updateComplete;
            expect(g.shadowRoot!.querySelector('.loading')).not.toBeNull();
            expect(s.actions).toEqual([]);
            // A reopen that never comes is still given up RELOCK_WAIT_MS after the unlock.
            clock.mockReturnValue(now + 180_000 + RELOCK_WAIT_MS + 1);
            seen('visible');
            await wait(20);
            await g.updateComplete;
            expect(s.actions).toEqual(['open-main']);
        } finally {
            clock.mockRestore();
        }
        await backend.stop();
    });

    it('draws behind the lock do not start the wait either: the unlock after them puts up no prompt over the reopen (the audit of 2026-10-27)', async () => {
        const s = relocking(false);
        const { backend, store } = await androidStore('call', s);
        sessionStorage.setItem(SCREEN_LOCKED, '1');
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            const g = await gate(store, 'call');
            // drawn again behind the lock, 10 s apart
            clock.mockReturnValue(now + 10_000);
            seen('visible');
            await wait(20);
            await g.updateComplete;
            // unlocked 10 s later, drawn again 6 s after that with the reopen still under way
            clock.mockReturnValue(now + 20_000);
            androidCallbacks().__anotherScreenUnlocked!();
            await wait(20);
            clock.mockReturnValue(now + 26_000);
            seen('visible');
            await wait(20);
            await g.updateComplete;
            expect(g.shadowRoot!.querySelector('.loading')).not.toBeNull();
            expect(s.actions).toEqual([]);
        } finally {
            clock.mockRestore();
        }
        await backend.stop();
    });

    it('after a lock that closed the messages for the fingerprint, the card says why, until they open (the audit of 2026-10-27, finding 3)', async () => {
        const s = phone();
        const { backend, store } = await androidStore('call', s);
        sessionStorage.setItem(NO_RELOCK, '1');
        const g = await gate(store, 'call');
        expect(sessionStorage.getItem(NO_RELOCK)).toBeNull();
        expect(s.actions).toEqual(['open-main']);
        // the person backs out of the prompt: the card, with the reason
        androidCallbacks().__anotherDeviceUnlock!('cancelled');
        await wait(10);
        await g.updateComplete;
        expect(g.shadowRoot!.querySelector('.no-relock')!.textContent).toContain('This time your messages need your screen lock');
        await backend.stop();
        // a gate without the flag says nothing of it
        const again = await androidStore('call', phone());
        const g2 = await gate(again.store, 'call');
        androidCallbacks().__anotherDeviceUnlock!('cancelled');
        await wait(10);
        await g2.updateComplete;
        expect(g2.shadowRoot!.querySelector('.no-relock')).toBeNull();
        await again.backend.stop();
    });

    it('an open store whose close the shell holds back for a call keeps a fresh page at the gate, and its prompt opens it (the audit of 2026-10-27, finding 4)', async () => {
        const g0 = globalThis as { AndroidShell?: unknown };
        let held = true;
        const s = phone();
        g0.AndroidShell = { pushStatus: () => '{}', deviceClosePending: (st: string) => held && st === 'unlocked' };
        try {
            const mock = new MockTransport({ autoScript: false, accounts: [], storageStatus: 'unlocked' });
            const backend = new Backend(mock, { timeoutMs: 2000 });
            await backend.start();
            const store = new Store(backend);
            desktopKey(store, null);
            store.feature('storage', (st) => new StorageControl(st, s));
            await store.begin();
            expect([store.state.storageStatus, store.state.storageBlocked]).toEqual(['call', true]);
            await gate(store, 'call');
            expect(s.actions).toEqual(['open-main']);
            // the shell called the held close off with the person's K2
            held = false;
            androidCallbacks().__anotherDeviceUnlock!('');
            await wait(20);
            expect([store.state.storageStatus, store.state.storageBlocked]).toEqual(['unlocked', false]);
            await backend.stop();
        } finally {
            delete g0.AndroidShell;
        }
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

    it('in call with no passphrase on the messages, it does not ask for one and offers Start over', async () => {
        const { backend, store } = await callStore({ presence_key_probe: ENCLAVE, presence_key_read: null });
        vi.spyOn(store.api, 'storageInfo').mockResolvedValue({ slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] } as never);
        await storageControl(store).readSlots();
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.querySelector('#pass')).toBeNull();
        const why = g.shadowRoot!.querySelector('.why')!.textContent!;
        expect(why).toContain('no longer has the key that opens your messages');
        expect(why).not.toContain('passphrase');
        expect(g.shadowRoot!.querySelector('.start-over')!.textContent).toContain('Start over');
        await backend.stop();
    });

    it('a presence key the platform cannot give now (Hello down, a lockout) says try again and offers no Start over', async () => {
        const { backend, store } = await callStore({ presence_key_probe: HELLO, presence_key_read: new Error('no presence key here: the security device is locked') });
        vi.spyOn(store.api, 'storageInfo').mockResolvedValue({ slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] } as never);
        await storageControl(store).readSlots();
        const g = await gate(store, 'call');
        expect(g.shadowRoot!.querySelector('.why')!.textContent).toContain('cannot open your messages right now');
        expect(g.shadowRoot!.querySelector('.start-over')).toBeNull();
        expect(g.shadowRoot!.querySelector('.lost')).toBeNull();
        // The Unlock stays, to try again.
        expect(g.shadowRoot!.querySelector('.presence')).not.toBeNull();
        await backend.stop();
    });

    it('on Windows the gate’s own prompt waits for the window’s focus (Hello’s dialog opens behind an unfocused window)', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'call' }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        const shell = shellCommands({ presence_key_probe: HELLO, presence_key_read: new Error('cancelled') });
        desktopKey(store, shell.load, 'windows');
        await store.begin();
        const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        try {
            await gate(store, 'call');
            expect(shell.asked).not.toContain('presence_key_read');
            focus.mockReturnValue(true);
            window.dispatchEvent(new Event('focus'));
            await wait(20);
            expect(shell.asked).toContain('presence_key_read');
        } finally {
            focus.mockRestore();
        }
        await backend.stop();
    });

    it('on Windows, while Hello makes the key, the gate says it may ask twice (the shell audit of 2026-11-02, windows-13)', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'unlocked' }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        let made: (v: unknown) => void = () => {};
        const shell = shellCommands({ presence_key_probe: HELLO, presence_key_create: new Promise((r) => (made = r)) });
        const dk = desktopKey(store, shell.load, 'windows');
        await store.begin();
        await dk.probePresence();
        storageControl(store).hold();
        const g = await gate(store, 'unlocked');
        await wait(20);
        await g.updateComplete;
        expect(shell.asked).toContain('presence_key_create');
        expect(dk.creatingPresence).toBe(true);
        expect(g.shadowRoot!.querySelector('.loading')!.textContent).toContain('Windows Hello may ask twice the first time');
        made(null);
        await wait(20);
        expect(dk.creatingPresence).toBe(false);
        await backend.stop();
    });

    it('elsewhere, making the key says nothing of a second prompt', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'unlocked' }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        let made: (v: unknown) => void = () => {};
        const shell = shellCommands({ presence_key_probe: ENCLAVE, presence_key_create: new Promise((r) => (made = r)) });
        const dk = desktopKey(store, shell.load, 'macos');
        await store.begin();
        await dk.probePresence();
        storageControl(store).hold();
        const g = await gate(store, 'unlocked');
        await wait(20);
        await g.updateComplete;
        expect(dk.creatingPresence).toBe(true);
        expect(g.shadowRoot!.querySelector('.loading')!.textContent).not.toContain('Windows Hello');
        made(null);
        await wait(20);
        await backend.stop();
    });

    it('draws no passphrase field before the desktop’s probe has answered', async () => {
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
