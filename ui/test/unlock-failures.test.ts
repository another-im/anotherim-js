// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { StorageControl, credentialHelps, mayBeLost, presenceFailure, type MainFailure } from '../src/state/storage.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import '../src/views/storage-gate.js';
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimStorageGate } from '../src/views/storage-gate.js';

/*
 * Forge #303: the phone's biometric service stuck (GrapheneOS; other apps
 * fail too, a reboot fixes it). The shell answers each BiometricPrompt and
 * Keystore failure with its own word (UnlockFailure.kt); the gate says it
 * in one short line, offers the screen lock alone where the fingerprint is
 * what failed, and offers Start over -- a small link under the button,
 * behind its confirm -- only where the key may really be lost.
 */

void AimAppShell;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
    document.body.replaceChildren();
    delete androidCallbacks().__anotherDeviceUnlock;
    vi.restoreAllMocks();
});

/** The Android shell: `open-main` answers `first`, then `later` (default: cancelled). */
function phone(first: string, later = 'cancelled') {
    const s = {
        actions: [] as string[],
        deviceUnlockSaved: () => true,
        deviceUnlock: (action: string) => {
            s.actions.push(action);
            const answer = s.actions.length === 1 ? first : later;
            queueMicrotask(() => androidCallbacks().__anotherDeviceUnlock?.(answer));
        },
        deviceUnlockSplit: () => undefined,
        deviceUnlockPrompt: () => undefined,
        deviceUnlockHardware: () => true,
        deviceLocked: () => false,
    };
    return s;
}

async function lockedGate(shell: ReturnType<typeof phone>) {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'call', deviceKey: btoa('k'.repeat(32)), keyOnly: true }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    desktopKey(store, null);
    const control = store.feature('storage', (st) => new StorageControl(st, shell));
    await store.begin();
    await control.readSlots();
    const el = document.createElement('aim-storage-gate') as AimStorageGate;
    el.store = store;
    el.status = 'call';
    document.body.replaceChildren(el);
    // The gate's own prompt goes out by itself and is answered.
    for (let i = 0; i < 50 && !el.shadowRoot?.querySelector('form.card'); i++) await wait(10);
    await el.updateComplete;
    return { backend, store, control, el, root: el.shadowRoot! };
}

describe("the shell's words as failures", () => {
    it('each UnlockFailure word is its own failure; a cancel is none', () => {
        const words: [string, MainFailure][] = [
            ['unlock:stuck', 'stuck'],
            ['unlock:no-hardware', 'no-hardware'],
            ['unlock:lockout', 'lockout'],
            ['unlock:lockout-permanent', 'lockout-permanent'],
            ['unlock:no-biometrics', 'no-biometrics'],
            ['unlock:no-credential', 'no-credential'],
            ['unlock:interrupted', 'interrupted'],
            ['unlock:no-prompt', 'no-prompt'],
            ['unlock:keystore', 'keystore'],
            ['unlock:not-confirmed', 'not-confirmed'],
            ['unlock:gone', 'gone'],
            ['unlock:damaged', 'damaged'],
            ['this device keeps no key that opens your messages', 'gone'],
            ['this device keeps no key that opens the store', 'gone'],
            ['incorrect key', 'damaged'],
            ['incorrect mainKey', 'damaged'],
            ['unlock:something-new', 'failed'],
            ['storage is still being re-keyed', 'failed'],
            ['cancelled', ''],
            ['', ''],
        ];
        for (const [why, failure] of words) expect([why, presenceFailure(why)]).toEqual([why, failure]);
    });

    it('the screen lock helps where the fingerprint failed; Start over only where the key may be lost', () => {
        const helps = ['stuck', 'no-hardware', 'lockout', 'lockout-permanent', 'no-biometrics', 'no-prompt'];
        const lost = ['gone', 'damaged', 'failed'];
        const all: MainFailure[] = [
            'stuck', 'no-hardware', 'lockout', 'lockout-permanent', 'no-biometrics', 'no-credential',
            'interrupted', 'no-prompt', 'keystore', 'not-confirmed', 'gone', 'damaged', 'failed', 'unavailable',
        ];
        for (const f of all) {
            expect([f, credentialHelps(f)]).toEqual([f, helps.includes(f)]);
            expect([f, mayBeLost(f)]).toEqual([f, lost.includes(f)]);
        }
    });
});

describe('the locked card on a phone (forge #303)', () => {
    const cases: [string, string, string, boolean][] = [
        // word, the line, the button, Start over
        ['unlock:stuck', "The phone's fingerprint service isn't responding. Use your screen lock, or restart the phone.", 'Use screen lock', false],
        ['unlock:no-hardware', 'This phone has no fingerprint or face unlock. Use your screen lock.', 'Use screen lock', false],
        ['unlock:lockout', 'Too many tries. Wait, or use your screen lock.', 'Use screen lock', false],
        ['unlock:lockout-permanent', 'Fingerprint is locked. Use your screen lock.', 'Use screen lock', false],
        ['unlock:no-biometrics', 'No fingerprint or face is set up. Use your screen lock.', 'Use screen lock', false],
        ['unlock:no-credential', 'Set a screen lock on the phone, then try again.', 'Unlock', false],
        ['unlock:interrupted', 'The unlock was interrupted. Try again.', 'Unlock', false],
        ['unlock:no-prompt', "The unlock prompt didn't appear. Use your screen lock, or restart the phone.", 'Use screen lock', false],
        ['unlock:keystore', "The phone's key store isn't responding. Try again, or restart the phone.", 'Unlock', false],
        ['unlock:not-confirmed', "The phone didn't confirm it's you. Try again.", 'Unlock', false],
        ['unlock:gone', 'This device no longer has the key that opens your messages.', 'Unlock', true],
        ['incorrect key', "Your messages can't be opened with this device's key.", 'Unlock', true],
        ['storage is still being re-keyed', 'Could not open your messages. Try again.', 'Unlock', true],
    ];
    for (const [word, line, button, startOver] of cases) {
        it(`${word}: one line, one button${startOver ? ', Start over under it' : ', no Start over'}`, async () => {
            const shell = phone(word);
            const { backend, root } = await lockedGate(shell);
            expect(shell.actions).toEqual(['open-main']);
            expect(root.querySelector('h2')!.textContent).toBe('Your messages are locked');
            // Title, one line, one button.
            const lines = [...root.querySelectorAll('form.card > p')];
            expect(lines.map((p) => p.textContent!.trim())).toEqual([line]);
            expect(lines[0]!.classList.contains('why')).toBe(true);
            const buttons = [...root.querySelectorAll('.buttons button')];
            expect(buttons.map((b) => b.textContent!.trim())).toEqual([button]);
            // Never "cannot be opened" for a phone that cannot ask now.
            if (!startOver) expect(root.textContent).not.toMatch(/can't be opened|could not open|no longer has the key/);
            // Start over: never in the button row; a link under it, where at all.
            expect(root.querySelector('.buttons .start-over')).toBeNull();
            expect(!!root.querySelector('.more .start-over')).toBe(startOver);
            await backend.stop();
        });
    }

    it('Use screen lock asks the shell for the screen lock alone, and the messages open', async () => {
        const shell = phone('unlock:stuck', '');
        const { backend, control, root, el } = await lockedGate(shell);
        root.querySelector<HTMLButtonElement>('.buttons .presence')!.click();
        for (let i = 0; i < 50 && shell.actions.length < 2; i++) await wait(10);
        expect(shell.actions).toEqual(['open-main', 'open-main-credential']);
        await wait(20);
        await el.updateComplete;
        // The mock opened nothing (the stand-in shell sends no unlock), but no failure is said any more.
        expect(control.mainFailure).toBe('');
        await backend.stop();
    });

    it('Start over asks first, and Cancel goes back with nothing destroyed', async () => {
        const shell = phone('unlock:gone');
        const { backend, store, root, el } = await lockedGate(shell);
        root.querySelector<HTMLButtonElement>('.more .start-over')!.click();
        await el.updateComplete;
        expect(root.querySelector('.confirm-start-over')!.getAttribute('role')).toBe('alertdialog');
        root.querySelector<HTMLButtonElement>('.confirm-start-over .cancel')!.click();
        await el.updateComplete;
        expect(root.querySelector('.confirm-start-over')).toBeNull();
        expect(store.state.storageStatus).toBe('call');
        await backend.stop();
    });

    it('a cancel says nothing and keeps the plain card: the calls line and Unlock', async () => {
        const shell = phone('cancelled');
        const { backend, root } = await lockedGate(shell);
        expect([...root.querySelectorAll('form.card > p')].map((p) => p.textContent!.trim())).toEqual([
            'Calls still reach you while your messages are locked.',
        ]);
        expect([...root.querySelectorAll('.buttons button')].map((b) => b.textContent!.trim())).toEqual(['Unlock']);
        expect(root.querySelector('.start-over')).toBeNull();
        await backend.stop();
    });
});

describe("the locked store the phone's own key did not open (forge #303)", () => {
    async function lostGate(word: string) {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const K = btoa('k'.repeat(32));
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'locked', deviceKey: K, keyOnly: true }), {
            timeoutMs: 2000,
        });
        await backend.start();
        const store = new Store(backend);
        desktopKey(store, null);
        const shell = phone(word);
        store.feature('storage', (st) => new StorageControl(st, shell));
        await store.begin();
        const el = document.createElement('aim-storage-gate') as AimStorageGate;
        el.store = store;
        el.status = 'locked';
        document.body.replaceChildren(el);
        for (let i = 0; i < 50 && !el.shadowRoot?.querySelector('.lost'); i++) await wait(10);
        expect(shell.actions).toEqual(['open']);
        const root = el.shadowRoot!;
        return {
            backend,
            title: root.querySelector('h2')!.textContent,
            lines: [...root.querySelectorAll('.lost p')].map((p) => p.textContent!.trim()),
            buttons: [...root.querySelectorAll('.buttons button')].map((b) => b.textContent!.trim()),
            startOver: !!root.querySelector('.more .start-over'),
        };
    }

    const cases: [string, string, string, boolean][] = [
        // word, the title, the line, Start over
        ['unlock:keystore', 'Your messages are locked', "The phone's key store isn't responding. Try again, or restart the phone.", false],
        // The answer to a prompt from before the page's reload: no word on the key.
        ['unlock:no-prompt', 'Your messages are locked', "The unlock prompt didn't appear. Use your screen lock, or restart the phone.", false],
        // Not told apart: no claim that the key is lost.
        ['the backend refused', 'Your messages are locked', 'Could not open your messages. Try again.', true],
        ['this device keeps no key that opens the store', 'Your data cannot be opened', "This phone's key no longer opens your data.", true],
        ['incorrect key', 'Your data cannot be opened', "This phone's key no longer opens your data.", true],
    ];
    for (const [word, title, line, startOver] of cases) {
        it(`${word}: "${title}"${startOver ? ', Start over under Try again' : ', no Start over'}`, async () => {
            const g = await lostGate(word);
            expect([g.title, g.lines, g.buttons, g.startOver]).toEqual([title, [line], ['Try again'], startOver]);
            await g.backend.stop();
        });
    }
});

describe("the shell's words outside the gate", () => {
    it('Unlock with this device refused by a stuck service says it in words, never `unlock:stuck`', async () => {
        const shell = phone('cancelled', 'unlock:stuck');
        const { backend, control } = await lockedGate(shell);
        await control.setDeviceUnlock(true);
        expect(shell.actions).toEqual(['open-main', 'on']);
        expect(control.error).toBe("The phone's fingerprint service isn't responding. Use your screen lock, or restart the phone.");
        await backend.stop();
    });
});
