// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { withAppPin } from '../src/protocol/mock/app-pin.js';
import { Store, onStoreOpen } from '../src/state/store.js';
import { dismissTopLayer } from '../src/state/shell.js';
import { render } from 'lit';
import { sheetRenderer } from '../src/views/sheets/registry.js';
import { serverCommand } from '../src/views/command-sheet.js';
import { xmlConsoleDock } from '../src/state/xml-console-dock.js';
import { gateways } from '../src/state/gateways.js';
import { accountsState } from '../src/state/accounts.js';
import { confirmRemove } from '../src/views/account-fields.js';
import { ShareIn } from '../src/state/share-in.js';
import { settingsGate } from '../src/state/settings-gate.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { PIN_PUT_OFF, StorageControl, installAutoEncrypt, mockDeviceUnlockShell, type DeviceUnlockShell } from '../src/state/storage.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { LOCKED_NOW } from '../src/state/device-lock.js';
import '../src/views/app-shell.js';
import '../src/views/features.js';
import '../src/views/preferences.js';
import type { AimPreferences } from '../src/views/preferences.js';
import type { AimStorageGate } from '../src/views/storage-gate.js';
import type { AimPinPad } from '../src/views/pin-pad.js';
import type { AimPinSteps } from '../src/views/pin-steps.js';
import { WAIT } from './timing.js';

/*
 * The app's PIN on Android, the page's half (docs/android-pin.md): made at
 * the first start or "Don't use database encryption" chosen; the
 * keypad at every unlock, the fingerprint's prompt over it where that is
 * on and never in its way; asked of older installs before they open;
 * Settings' rows, and the gate before its private parts.
 * A shell without `pin` changes nothing (the older gate tests hold that).
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => unknown, what: string) {
    const end = Date.now() + WAIT.timeout;
    while (!ok()) {
        if (Date.now() > end) throw new Error(`never: ${what}`);
        await wait(5);
    }
}

let uninstall: () => void;
beforeAll(() => {
    uninstall = installAutoEncrypt();
});
afterAll(() => uninstall());

const K = btoa('k'.repeat(32));
/** The PINs these tests type: none may show up anywhere but in `pin()`. */
const PIN = '849205';
const OLD = '123456';
let logged: string[] = [];
beforeEach(() => {
    logged = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(' ')));
});
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
    document.body.replaceChildren();
    for (const stop of stops.splice(0)) await stop();
    delete androidCallbacks().__anotherDeviceUnlock;
    const kept = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
    for (const p of [PIN, OLD]) {
        expect(logged.join('\n')).not.toContain(p);
        expect(kept).not.toContain(p);
    }
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
});

type Options = { pin?: string; status?: string; wait?: number; canBiometrics?: boolean; settings?: Record<string, string>; answers?: (action: string) => string | null | undefined; accounts?: string[] };

/** A store on a phone; `answers` overrides the stand-in's (a word, null for never, undefined for its own). */
async function phone(o: Options = {}) {
    const closed = o.status !== undefined;
    const transport = new MockTransport({
        autoScript: false,
        accounts: o.accounts ?? [],
        ...(closed ? { storageStatus: o.status, deviceKey: K, mainKey: K, keyOnly: true } : {}),
        ...(o.settings ? { settings: o.settings } : {}),
    } as ConstructorParameters<typeof MockTransport>[0]);
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    desktopKey(store, null);
    const base = mockDeviceUnlockShell(store, 'android', '', closed ? K : '');
    const shell: DeviceUnlockShell = o.pin === undefined ? base : withAppPin(base, o.pin, { wait: o.wait, canBiometrics: o.canBiometrics });
    const asked: [string, string, string][] = [];
    if (shell.pin) {
        const real = shell.pin;
        shell.pin = (action, a, b) => {
            asked.push([action, a, b]);
            const word = o.answers?.(action);
            if (word === undefined) real(action, a, b);
            else if (word !== null) queueMicrotask(() => androidCallbacks().__anotherDeviceUnlock?.(word));
        };
    }
    const encrypt = vi.spyOn(shell as { deviceUnlockEncrypt: () => void }, 'deviceUnlockEncrypt');
    const control = store.feature('storage', (s) => new StorageControl(s, shell));
    const set = vi.spyOn(store.settings, 'set');
    await store.begin();
    stops.push(async () => {
        await wait(60);
        for (const p of [PIN, OLD]) expect(JSON.stringify(set.mock.calls)).not.toContain(p);
        await backend.stop();
    });
    return { store, control, shell, asked, encrypt, backend };
}

async function gate(store: Store) {
    const el = document.createElement('aim-storage-gate') as AimStorageGate;
    el.store = store;
    el.status = store.state.storageStatus;
    store.subscribe(() => (el.status = store.state.storageStatus));
    document.body.replaceChildren(el);
    await el.updateComplete;
    return el;
}

/** The PIN's steps in the gate or a sheet, as a person meets them. */
function steps(host: ParentNode) {
    const el = () => host.querySelector('aim-pin-steps') as AimPinSteps;
    const root = () => el().shadowRoot!;
    const title = () => (root().querySelector('aim-sheet') as (Element & { heading: string }) | null)?.heading ?? root().querySelector('h2')?.textContent;
    return { el, root, title, at: (what: string) => until(() => el() && title() === what, what), click: (q: string) => root().querySelector<HTMLElement>(q)!.click() };
}

async function enter(root: ParentNode, pin: string) {
    const pad = root.querySelector('aim-pin-pad') as AimPinPad;
    await pad.updateComplete;
    for (const d of pin) pad.shadowRoot!.querySelector<HTMLButtonElement>(`[data-key="${d}"]`)!.click();
    await pad.updateComplete;
    pad.shadowRoot!.querySelector<HTMLButtonElement>('.ok')!.click();
}

const line = (root: ParentNode) => {
    const r = (root.querySelector('aim-pin-pad') as AimPinPad | null)?.shadowRoot;
    return [r?.querySelector('.error')?.textContent ?? '', r?.querySelector('.hint')?.textContent ?? ''];
};

describe('the first start', () => {
    it('waits for a PIN, entered twice; a mismatch starts again; then the fingerprint question; Yes', async () => {
        const { store, asked, encrypt } = await phone({ pin: 'none' });
        const s = steps((await gate(store)).shadowRoot!);
        await s.at('Create a PIN');
        expect(line(s.root())).toEqual(['', '6 to 12 digits']);
        await wait(30);
        expect([store.state.storageBlocked, encrypt.mock.calls.length, asked.length]).toEqual([true, 0, 0]);
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), '111111');
        await s.at('Create a PIN');
        expect(line(s.root())[0]).toBe("The PINs don't match");
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
        await s.at('Unlock with fingerprint or face?');
        expect(asked).toEqual([]);
        s.click('.yes');
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(asked).toEqual([['create', PIN, '1']]);
        expect(store.state.storageStatus).toBe('unlocked');
    });

    it('Not now makes the PIN alone; a phone with no fingerprint is not asked', async () => {
        for (const canBiometrics of [true, false]) {
            const { store, asked } = await phone({ pin: 'none', canBiometrics });
            const s = steps((await gate(store)).shadowRoot!);
            await s.at('Create a PIN');
            await enter(s.root(), PIN);
            await s.at('Repeat the PIN');
            await enter(s.root(), PIN);
            if (canBiometrics) {
                await s.at('Unlock with fingerprint or face?');
                s.click('.not-now');
            }
            await until(() => !store.state.storageBlocked, 'the gate let go');
            expect(asked).toEqual([['create', PIN, '']]);
        }
    });

    it('a creation that is refused goes back to the first keypad with the reason, where "Don\'t encrypt" is', async () => {
        let n = 0;
        const { store, asked } = await phone({ pin: 'none', answers: () => (n++ ? undefined : 'unlock:stuck') });
        const s = steps((await gate(store)).shadowRoot!);
        await s.at('Create a PIN');
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
        await s.at('Unlock with fingerprint or face?');
        s.click('.yes');
        await s.at('Create a PIN');
        await until(() => line(s.root())[0] === "The phone's fingerprint service isn't responding.", 'the reason');
        expect(store.state.storageBlocked).toBe(true);
        expect(s.root().querySelector('.no-encrypt')).not.toBeNull();
        expect(asked).toEqual([['create', PIN, '1']]);
    });

    it('the PIN made but not the fingerprint: in, and it is said', async () => {
        const { store, shell } = await phone({ pin: 'none' });
        const toast = vi.spyOn(store.ui, 'toast');
        const state = shell.pinState!;
        shell.pinState = () => JSON.stringify({ ...JSON.parse(state()), biometrics: false });
        const s = steps((await gate(store)).shadowRoot!);
        await s.at('Create a PIN');
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
        await s.at('Unlock with fingerprint or face?');
        s.click('.yes');
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(toast.mock.calls[0]![0]).toBe('The fingerprint is not on. You can turn it on in Settings.');
    });

    it('a PIN the shell refuses is said over a fresh keypad', async () => {
        const { store } = await phone({ pin: 'none', canBiometrics: false, answers: () => 'unlock:keystore' });
        const s = steps((await gate(store)).shadowRoot!);
        await s.at('Create a PIN');
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
        await until(() => s.title() === 'Create a PIN' && line(s.root())[0], 'the reason');
        expect(line(s.root())[0]).toBe("The phone's key store isn't responding. Try again, or restart the phone.");
        expect(store.state.storageStatus).toBe('plaintext');
    });

    it("Don't use database encryption: one question, No the safe answer; Yes opens the store plaintext for good, its files decrypted, with no PIN asked", async () => {
        const { store, asked, encrypt } = await phone({ pin: 'none' });
        const s = steps((await gate(store)).shadowRoot!);
        await s.at('Create a PIN');
        const ask = async () => {
            s.click('.no-encrypt');
            await until(() => store.ui.state.dialog, 'the question');
            return store.ui.state.dialog!;
        };
        const d = await ask();
        expect(d).toMatchObject({
            type: 'confirm',
            title: 'Are you sure?',
            text: "This lowers security and lets anyone who gets access to the device's file system read your messages and files.",
            confirm: 'Yes',
            cancel: 'No',
            safeFocus: true,
        });
        // Back and a tap beside it answer No: the PIN is asked for as before.
        expect(dismissTopLayer(store)).toBe(true);
        await wait(20);
        expect([s.title(), store.state.storageBlocked]).toEqual(['Create a PIN', true]);
        expect(store.settings.get('store_plain')).not.toBe('1');
        (await ask()).resolve(true as never);
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(store.state.storageStatus).toBe('plaintext');
        expect(await store.settings.read('store_plain')).toBe('1');
        // Received files are kept decrypted: libtacky's switch for it, written at the open.
        await until(() => store.settings.get('keep_attachments_decrypted') === '1', 'the files');
        expect([asked, encrypt.mock.calls]).toEqual([[], []]);
    });

    it('a shell with no PIN encrypts by itself, as before', async () => {
        const { store, encrypt } = await phone();
        const el = await gate(store);
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(encrypt).toHaveBeenCalledTimes(1);
        expect(el.shadowRoot!.querySelector('aim-pin-steps')).toBeNull();
    });
});

describe('the unlock', () => {
    it('with the fingerprint on, its prompt comes first and opens the messages', async () => {
        const { store, asked } = await phone({ pin: 'bio', status: 'call' });
        await gate(store);
        await until(() => !store.state.storageBlocked, 'open');
        expect(asked).toEqual([['open-bio', '', '']]);
    });

    const words: [string, string][] = [
        ['cancelled', ''],
        ['unlock:stuck', "The phone's fingerprint service isn't responding."],
        ['unlock:no-prompt', "The phone's fingerprint service isn't responding."],
        ['unlock:lockout', 'Too many tries. Fingerprint is locked for now.'],
        ['unlock:lockout-permanent', 'Too many tries. Fingerprint is locked for now.'],
        ['unlock:no-hardware', 'No fingerprint or face is set up.'],
        ['unlock:no-biometrics', 'No fingerprint or face is set up.'],
        ['unlock:interrupted', 'The unlock was interrupted. Try again.'],
        ['unlock:keystore', "The phone's key store isn't responding. Try again, or restart the phone."],
        ['pin:bio-gone', "Fingerprint unlock is off: the phone's fingerprints changed."],
    ];
    for (const [word, said] of words) {
        it(`the prompt answering ${word} leaves the keypad, and the PIN opens`, async () => {
            const { store, asked } = await phone({ pin: 'bio', status: 'call', answers: (a) => (a === 'open-bio' ? word : undefined) });
            const el = await gate(store);
            const root = el.shadowRoot!;
            await until(() => line(root)[0] === said && !root.querySelector<HTMLButtonElement>('.bio')!.disabled, said || 'the keypad');
            expect(root.querySelector('h2')!.textContent).toBe('Enter your PIN');
            expect(root.textContent).not.toMatch(/screen lock|Start over/);
            await enter(root, OLD);
            await until(() => !store.state.storageBlocked, 'open');
            expect(asked).toEqual([['open-bio', '', ''], ['open', OLD, '']]);
        });
    }

    it('a prompt that never answers is not in the way; its late answer is not taken for the PIN’s', async () => {
        const { store, control } = await phone({ pin: 'bio', status: 'call', answers: (a) => (a === 'open-bio' ? null : a === 'open' ? null : undefined) });
        const root = (await gate(store)).shadowRoot!;
        await enter(root, PIN);
        await until(() => control.pinTrying, 'the check');
        androidCallbacks().__anotherDeviceUnlock!('unlock:no-prompt');
        await wait(20);
        expect([control.pinTrying, control.bioTrying, control.pinWhy]).toEqual([true, false, '']);
        androidCallbacks().__anotherDeviceUnlock!('pin:wrong');
        await until(() => line(root)[0] === 'Wrong PIN', 'the refusal');
        expect(control.pinTrying).toBe(false);
    });

    it('the PIN’s own answer is the second, whatever its word: "Checking…" does not hang on a key store’s word', async () => {
        const { store, control } = await phone({ pin: 'bio', status: 'call', answers: (a) => (a === 'open-bio' ? null : a === 'open' ? null : undefined) });
        const root = (await gate(store)).shadowRoot!;
        await enter(root, PIN);
        await until(() => control.pinTrying, 'the check');
        // the shell takes the prompt down first, then answers the PIN: here with a word a prompt could have said too
        androidCallbacks().__anotherDeviceUnlock!('cancelled');
        await wait(20);
        expect([control.pinTrying, control.bioTrying]).toEqual([true, false]);
        androidCallbacks().__anotherDeviceUnlock!('unlock:not-confirmed');
        await until(() => !control.pinTrying, 'the answer taken');
        expect(control.pinWhy).toBe('unlock:not-confirmed');
    });

    it('the fingerprint is the key in the keypad’s corner, with a name; without it the corner is empty', async () => {
        const corner = async (pin: string) => {
            const { store } = await phone({ pin, status: 'call', answers: (a) => (a === 'open-bio' ? 'cancelled' : undefined) });
            const root = (await gate(store)).shadowRoot!;
            await until(() => root.querySelector('aim-pin-pad'), 'the keypad');
            return root.querySelector('aim-pin-pad > [slot=corner]');
        };
        const bio = (await corner('bio'))!;
        expect([bio.className, bio.getAttribute('aria-label'), bio.textContent!.trim()]).toEqual(['bio', 'Use fingerprint', '']);
        expect(await corner('set')).toBeNull();
    });

    it('without the fingerprint nothing prompts; a wrong PIN is said, the right one opens', async () => {
        const { store, asked } = await phone({ pin: 'set', status: 'call' });
        const root = (await gate(store)).shadowRoot!;
        await wait(30);
        expect(asked).toEqual([]);
        expect(root.querySelector('.bio')).toBeNull();
        await enter(root, PIN);
        await until(() => line(root)[0] === 'Wrong PIN', 'the refusal');
        expect(line(root)[1]).toBe('');
        await enter(root, OLD);
        await until(() => !store.state.storageBlocked, 'open');
    });

    it('the fifth wrong PIN turns the keypad off and counts down, from the phone’s word alone, a new page too', async () => {
        const { store } = await phone({ pin: 'set', status: 'call' });
        const root = (await gate(store)).shadowRoot!;
        for (let i = 0; i < 5; i++) {
            await enter(root, PIN);
            await until(() => line(root)[0] === 'Wrong PIN', 'the refusal');
        }
        expect(line(root)[1]).toMatch(/^Try again in 0:(30|29)$/);
        expect((root.querySelector('aim-pin-pad') as AimPinPad).disabled).toBe(true);
        const fresh = (await gate(store)).shadowRoot!;
        await (fresh.querySelector('aim-pin-pad') as AimPinPad).updateComplete;
        expect(line(fresh)[1]).toMatch(/^Try again in 0:(30|2\d)$/);
    });

    it('the wait over, the keypad works again by itself', async () => {
        const { store } = await phone({ pin: 'set', status: 'call', wait: 300 });
        const root = (await gate(store)).shadowRoot!;
        const pad = root.querySelector('aim-pin-pad') as AimPinPad;
        expect([pad.disabled, pad.hint]).toEqual([true, 'Try again in 0:01']);
        await until(() => !pad.disabled, 'the wait to end');
        expect(pad.hint).toBe('');
    });

    it('a PIN whose key the phone lost: a line, and Start over behind its confirm; not while the fingerprint opens', async () => {
        for (const pin of ['set', 'bio']) {
            const { store } = await phone({ pin, status: 'call', answers: (a) => (a === 'open' ? 'pin:gone' : 'cancelled') });
            const el = await gate(store);
            const root = el.shadowRoot!;
            await wait(20);
            await enter(root, OLD);
            // with the fingerprint on, the line is the next step
            const said = pin === 'bio' ? 'Unlock with your fingerprint, then set a new PIN in Settings.' : "The phone lost this PIN's key.";
            await until(() => line(root)[0] === said, 'the line');
            expect(!!root.querySelector('.start-over')).toBe(pin === 'set');
            if (pin === 'bio') continue;
            root.querySelector<HTMLButtonElement>('.start-over')!.click();
            await el.updateComplete;
            expect(root.querySelector('.confirm-start-over')).not.toBeNull();
            expect(store.state.storageStatus).toBe('call');
        }
    });

    it('Forgot PIN? says the way in there is, and leads to Start over’s confirm', async () => {
        for (const [pin, said] of [
            ['set', 'Without the PIN the messages cannot be opened. Start over?'],
            ['bio', 'Unlock with your fingerprint, then set a new PIN in Settings.'],
        ] as const) {
            const { store } = await phone({ pin, status: 'call', answers: () => 'cancelled' });
            const el = await gate(store);
            const root = el.shadowRoot!;
            root.querySelector<HTMLButtonElement>('.forgot')!.click();
            await el.updateComplete;
            expect(root.querySelector('.forgot-pin p')!.textContent).toBe(said);
            root.querySelector<HTMLButtonElement>('.start-over')!.click();
            await el.updateComplete;
            expect(root.querySelector('.confirm-start-over')).not.toBeNull();
        }
    });

    it('Start over asks for a new PIN over the fresh store', async () => {
        const { store, asked } = await phone({ pin: 'set', status: 'call', canBiometrics: false });
        const el = await gate(store);
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.forgot')!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.start-over')!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.confirm')!.click();
        const s = steps(root);
        await s.at('Create a PIN');
        expect(asked).toEqual([]);
    });

    it('not by itself after Lock now, nor over the lock screen, where the keypad waits too', async () => {
        sessionStorage.setItem(LOCKED_NOW, '1');
        const a = await phone({ pin: 'bio', status: 'call' });
        const root = (await gate(a.store)).shadowRoot!;
        await wait(30);
        expect(a.asked).toEqual([]);
        root.querySelector<HTMLButtonElement>('.bio')!.click();
        await until(() => a.asked.length, 'the prompt');
        const b = await phone({ pin: 'bio', status: 'call' });
        b.shell.deviceLocked = () => true;
        const over = (await gate(b.store)).shadowRoot!;
        await wait(30);
        expect(b.asked).toEqual([]);
        expect(line(over)).toEqual(['', 'Unlock your phone to open your messages.']);
        expect((over.querySelector('aim-pin-pad') as AimPinPad).disabled).toBe(true);
    });

    it('no PIN set: the gate of before', async () => {
        const { store, asked, shell } = await phone({ pin: 'none', status: 'call' });
        const open = vi.spyOn(shell, 'deviceUnlock').mockImplementation(() => queueMicrotask(() => androidCallbacks().__anotherDeviceUnlock?.('cancelled')));
        const root = (await gate(store)).shadowRoot!;
        await until(() => root.querySelector('form.card'), 'the card');
        expect(root.querySelector('h2')!.textContent).toBe('Your messages are locked');
        expect(root.querySelector('aim-pin-pad')).toBeNull();
        expect([open.mock.calls, asked]).toEqual([[['open-main']], []]);
    });
});

/** An older install, its messages opened by today's prompt. */
async function opened(o: Options = {}) {
    const p = await phone({ pin: 'none', status: 'call', ...o });
    // With no PIN: its making put off, as where the phone could not make one.
    if (o.pin !== 'set') sessionStorage.setItem(PIN_PUT_OFF, '1');
    await gate(p.store);
    if (o.pin === 'set') await p.control.openWithPin(OLD);
    else if (o.pin === 'bio') await until(() => !p.store.state.storageBlocked, 'open by the fingerprint');
    await until(() => !p.store.state.storageBlocked, 'open');
    await p.control.readSlots();
    document.body.replaceChildren();
    return p;
}

describe('an install from before the PIN', () => {
    /** Opened by today's prompt; the gate as the app draws it. */
    async function before(o: Options = {}) {
        const p = await phone({ pin: 'none', status: 'call', ...o });
        const el = await gate(p.store);
        return { ...p, el, s: steps(el.shadowRoot!) };
    }
    const twice = async (s: ReturnType<typeof steps>) => {
        await s.at('Create a PIN');
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
    };

    it('makes one before the chats show, with no Later and no plain store; a "Later" of before counts for nothing', async () => {
        const { store, asked, s } = await before({ settings: { pin_offered: '1' } });
        await s.at('Create a PIN');
        expect([store.state.storageStatus, store.state.storageBlocked]).toEqual(['unlocked', true]);
        expect(s.root().querySelector('.no-encrypt, .later, .not-now')).toBeNull();
        expect(s.root().querySelector('.reason')!.textContent).toBe('It opens your messages when the fingerprint does not work.');
        await twice(s);
        await s.at('Unlock with fingerprint or face?');
        expect(s.root().querySelector('.not-now')!.textContent).toBe('No');
        s.click('.yes');
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(asked).toEqual([['create', PIN, '1']]);
    });

    it('killed in the middle, it asks again at the next start', async () => {
        const a = await before();
        await a.s.at('Create a PIN');
        await enter(a.s.root(), PIN);
        const b = await before();
        await b.s.at('Create a PIN');
        expect(a.asked).toEqual([]);
    });

    it('the messages already open (the app kept running): asked too', async () => {
        const p = await phone({ pin: 'none', status: 'call' });
        await p.store.api.storageUnlockWithKey(K, K);
        const s = steps((await gate(p.store)).shadowRoot!);
        await s.at('Create a PIN');
        expect(p.store.state.storageBlocked).toBe(true);
    });

    it('the fingerprint fails to release the key: the same PIN with the screen lock alone', async () => {
        const { store, asked, s } = await before({ canBiometrics: false, answers: (a) => (a === 'create' ? 'unlock:lockout' : undefined) });
        await twice(s);
        await s.at("Confirm it's you");
        expect(s.root().querySelector('.why')!.textContent!.trim()).toBe('Too many tries. Fingerprint is locked for now.');
        s.click('.credential');
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(asked).toEqual([['create', PIN, ''], ['create-credential', PIN, '']]);
    });

    it('a cancelled prompt is asked again, not a way round', async () => {
        let n = 0;
        const { store, s } = await before({ canBiometrics: false, answers: (a) => (a === 'create' && !n++ ? 'cancelled' : undefined) });
        await twice(s);
        await s.at("Confirm it's you");
        expect(store.state.storageBlocked).toBe(true);
        s.click('.again');
        await until(() => !store.state.storageBlocked, 'the gate let go');
    });

    for (const word of ['cancelled', 'unlock:interrupted']) {
        it(`prompts closed or left (${word}), the screen lock's too, however often: still on the step, and the PIN is made in the end`, async () => {
            let shut = true;
            const { store, control, asked, s } = await before({ canBiometrics: false, answers: (a) => (shut && a.startsWith('create') ? word : undefined) });
            const toast = vi.spyOn(store.ui, 'toast');
            await twice(s);
            await s.at("Confirm it's you");
            for (const [i, button] of ['.credential', '.credential', '.again', '.credential'].entries()) {
                s.click(button);
                // a second tap before the first is answered asks nothing and loses nothing
                s.click(button);
                await until(() => asked.length === i + 2 && !control.busy && s.root().querySelector('.credential:not([disabled])') && s.root().querySelector('.again:not([disabled])'), 'the step again');
                expect([s.title(), store.state.storageBlocked]).toEqual(["Confirm it's you", true]);
            }
            expect(asked.map(([a]) => a)).toEqual(['create', 'create-credential', 'create-credential', 'create', 'create-credential']);
            expect([toast.mock.calls, sessionStorage.getItem(PIN_PUT_OFF)]).toEqual([[], null]);
            shut = false;
            s.click('.credential');
            await until(() => !store.state.storageBlocked, 'the gate let go');
            expect(asked.at(-1)).toEqual(['create-credential', PIN, '']);
        });
    }

    for (const [what, first, second, why] of [
        ['neither the fingerprint nor the screen lock', 'unlock:stuck', 'unlock:stuck', "The phone's fingerprint service isn't responding."],
        ['a Keystore error', 'unlock:keystore', '', "The phone's key store isn't responding. Try again, or restart the phone."],
        ['a full disk', 'write failed: ENOSPC', '', "Couldn't set the PIN. Try again."],
    ] as const) {
        it(`${what}: the messages open for this run, it is said, and the next start asks`, async () => {
            const { store, s, control } = await before({ canBiometrics: false, answers: (a) => (a === 'create' ? first : a === 'create-credential' ? second : undefined) });
            const toast = vi.spyOn(store.ui, 'toast');
            await twice(s);
            if (second) {
                await s.at("Confirm it's you");
                s.click('.credential');
            }
            await until(() => !store.state.storageBlocked, 'open for this run');
            expect(toast.mock.calls[0]![0]).toBe(`${why} You will be asked to create a PIN again at the next start.`);
            expect(control.pinSet).toBe(false);
            // the page reloaded in the same run (the phone locked and unlocked) does not ask
            const again = await before();
            await until(() => !again.store.state.storageBlocked, 'open');
            // the next start does
            sessionStorage.clear();
            await (await before()).s.at('Create a PIN');
        });
    }

    it('a call that rings or was answered is drawn over it, and what waits for the store is not lost', async () => {
        const { store, s } = await before({ accounts: ['me@example.org'] });
        await s.at('Create a PIN');
        // a share that started the app, the accounts already known to the page: its picker waits
        await store.backend.request('account', 'add', { acc: 'new@example.org', password: 'x' });
        await until(() => store.state.accountsKnown, 'the accounts');
        const share = new ShareIn(store, { takeShare: () => JSON.stringify({ id: 's1', text: 'words', files: [] }), shareTaken: () => undefined, shareDiscard: () => undefined });
        share.take();
        const shell = document.createElement('aim-app-shell') as HTMLElement & { store: Store; updateComplete: Promise<unknown> };
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        await until(() => shell.shadowRoot?.querySelector('aim-storage-gate'), 'the gate');
        expect(shell.shadowRoot!.querySelector('aim-call-dock')).not.toBeNull();
        expect(shell.shadowRoot!.querySelector('aim-overlays')).not.toBeNull();
        const opened = vi.fn();
        const off = onStoreOpen((x) => void (x === store && opened()));
        const g = shell.shadowRoot!.querySelector('aim-storage-gate')!.shadowRoot!;
        const st = steps(g);
        expect(opened).not.toHaveBeenCalled();
        expect(store.state.storageBlocked).toBe(true);
        expect(store.ui.state.sheets).toEqual([]);
        await twice(st);
        await st.at('Unlock with fingerprint or face?');
        st.click('.not-now');
        await until(() => opened.mock.calls.length, 'what waited runs');
        await until(() => store.ui.state.sheets.some((x) => x.kind === 'share-to'), 'the share’s picker');
        off();
    });

    it('nobody with a PIN is asked, nor one who keeps a plain store', async () => {
        const { store } = await opened({ pin: 'set' });
        expect(store.state.storageBlocked).toBe(false);
        const plain = await phone({ pin: 'none', settings: { store_plain: '1' } });
        await until(() => !plain.store.state.storageBlocked, 'open');
        expect(plain.asked).toEqual([]);
    });
});

function sheet(store: Store, mode: string, done: () => void) {
    const el = document.createElement('aim-pin-steps') as AimPinSteps;
    Object.assign(el, { store, mode, sheet: true, done });
    document.body.replaceChildren(el);
    return steps(document);
}

describe('Settings', () => {
    async function settings(store: Store) {
        const el = document.createElement('aim-preferences') as AimPreferences;
        el.store = store;
        (el as unknown as { section: string }).section = 'privacy';
        document.body.replaceChildren(el);
        await el.updateComplete;
        if (settingsGate(store).locked) settingsGate(store).pass();
        await until(() => el.shadowRoot!.querySelector('.db-encryption'), 'the page');
        return { el, q: (s: string) => el.shadowRoot!.querySelector<HTMLElement>(s) };
    }

    it('no PIN: Create a PIN, and no fingerprint switch; an old shell has neither row', async () => {
        const { store } = await opened();
        const { q } = await settings(store);
        await until(() => q('.app-pin'), 'the row');
        expect(q('.app-pin')!.textContent!.trim()).toBe('Create a PIN');
        expect(q('.pin-biometrics')).toBeNull();
        q('.app-pin')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'app-pin', props: { mode: 'create' } });
    });

    it('a PIN: Change PIN and the switch, on and off through the PIN', async () => {
        const { store, control, asked } = await opened({ pin: 'set' });
        const { el, q } = await settings(store);
        await until(() => q('.app-pin'), 'the row');
        expect(q('.app-pin')!.textContent!.trim()).toBe('Change PIN');
        expect(q('.pin-biometrics')!.getAttribute('aria-checked')).toBe('false');
        q('.pin-biometrics')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'app-pin', props: { mode: 'bio-on' } });
        await control.setPinBiometrics(true, OLD);
        await el.updateComplete;
        expect(q('.pin-biometrics')!.getAttribute('aria-checked')).toBe('true');
        // off asks the PIN too: nothing is switched by the tap alone
        q('.pin-biometrics')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'app-pin', props: { mode: 'bio-off' } });
        expect(asked.slice(1)).toEqual([['bio-on', OLD, '']]);
        expect(control.pinState.biometrics).toBe(true);
    });

    it('the fingerprint is not switched off by one who does not know the PIN', async () => {
        const { store, asked, control } = await opened({ pin: 'set' });
        await control.setPinBiometrics(true, OLD);
        const done = vi.fn();
        const s = sheet(store, 'bio-off', done);
        await s.at('Enter your PIN');
        await enter(s.root(), PIN);
        await until(() => line(s.root())[0] === 'Wrong PIN', 'the refusal');
        expect(control.pinState.biometrics).toBe(true);
        expect(done).not.toHaveBeenCalled();
        await enter(s.root(), OLD);
        await until(() => done.mock.calls.length, 'done');
        expect(asked.slice(2)).toEqual([['bio-off', PIN, ''], ['bio-off', OLD, '']]);
        expect(control.pinState.biometrics).toBe(false);
    });

    it('the switch’s sheet has Forgot PIN? where the fingerprint opens: a new PIN by the fingerprint, the switch untouched', async () => {
        const { store, asked, control } = await opened({ pin: 'set' });
        // without the fingerprint there is no such way out
        const none = sheet(store, 'bio-off', vi.fn());
        await none.at('Enter your PIN');
        expect(none.root().querySelector('.forgot')).toBeNull();
        document.body.replaceChildren();
        await control.setPinBiometrics(true, OLD);
        const done = vi.fn();
        const s = sheet(store, 'bio-off', done);
        await s.at('Enter your PIN');
        s.click('.forgot');
        await s.at('Create a PIN');
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
        await until(() => done.mock.calls.length, 'done');
        expect(asked.at(-1)).toEqual(['change', '', PIN]);
        expect(control.pinState.biometrics).toBe(true);
        // ... and the new PIN turns it off
        expect(await control.setPinBiometrics(false, PIN)).toBe(true);
        expect(control.pinState.biometrics).toBe(false);
    });

    it('a new PIN warns once, before it is chosen, that it cannot be recovered; Repeat has a way back', async () => {
        const { store } = await phone({ pin: 'none' });
        const s = steps((await gate(store)).shadowRoot!);
        await s.at('Create a PIN');
        expect(s.root().querySelector('.unrecoverable')!.textContent).toBe('A forgotten PIN cannot be recovered.');
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        expect(s.root().querySelector('.unrecoverable')).toBeNull();
        s.click('.back');
        await s.at('Create a PIN');
        expect(store.state.storageBlocked).toBe(true);
    });

    it('a full phone is said as that, and a creation that fails is not "could not open"', async () => {
        const { control } = await phone({ pin: 'set', status: 'call', answers: (a) => (a === 'open' ? 'pin:count' : a === 'create' ? 'unlock:damaged' : undefined) });
        await control.openWithPin(OLD);
        expect(control.pinError).toBe('Free some space on the phone, then try again.');
        await control.createPin(PIN, false);
        expect(control.pinError).toBe("Couldn't set the PIN. Try again.");
    });

    it('a creation only a restart finishes says to restart, not to try again', async () => {
        for (const said of ['an earlier change of the store\'s key has not finished; restart the app to complete it', 'storage migration could not finish (rename failed); restart to complete it']) {
            const { control } = await phone({ pin: 'none', answers: (a) => (a === 'create' ? said : undefined) });
            await control.createPin(PIN, false);
            expect(control.pinError).toBe('Restart the app to finish setting the PIN.');
        }
    });

    it('the switch’s sheet asks the PIN; a wrong one is said', async () => {
        const { store, asked, control } = await opened({ pin: 'set' });
        const done = vi.fn();
        const s = sheet(store, 'bio-on', done);
        await s.at('Enter your PIN');
        await enter(s.root(), PIN);
        await until(() => line(s.root())[0] === 'Wrong PIN', 'the refusal');
        await enter(s.root(), OLD);
        await until(() => done.mock.calls.length, 'done');
        expect(asked.slice(1).map(([a]) => a)).toEqual(['bio-on', 'bio-on']);
        expect(control.pinState.biometrics).toBe(true);
    });

    it('Change PIN: the old, then the new twice; a wrong old one starts again', async () => {
        const { store, asked } = await opened({ pin: 'set' });
        const done = vi.fn();
        const s = sheet(store, 'change', done);
        for (const old of ['999999', OLD]) {
            await s.at('Enter your PIN');
            expect(s.root().querySelector('.forgot')).toBeNull();
            await enter(s.root(), old);
            await s.at('Create a PIN');
            await enter(s.root(), PIN);
            await s.at('Repeat the PIN');
            await enter(s.root(), PIN);
            if (old !== OLD) await until(() => s.title() === 'Enter your PIN' && line(s.root())[0] === 'Wrong PIN', 'the refusal');
        }
        await until(() => done.mock.calls.length, 'done');
        expect(asked.at(-1)).toEqual(['change', OLD, PIN]);
    });

    it('a forgotten PIN is changed by the fingerprint', async () => {
        const { store, asked, control } = await opened({ pin: 'set' });
        await control.setPinBiometrics(true, OLD);
        const done = vi.fn();
        const s = sheet(store, 'change', done);
        await s.at('Enter your PIN');
        s.click('.forgot');
        await s.at('Create a PIN');
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
        await until(() => done.mock.calls.length, 'done');
        expect(asked.at(-1)).toEqual(['change', '', PIN]);
    });

    it('turning encryption on goes through the PIN', async () => {
        const { store, encrypt } = await phone({ pin: 'none', settings: { store_plain: '1' } });
        await until(() => !store.state.storageBlocked, 'open');
        const { q } = await settings(store);
        await until(() => !(q('.db-encryption') as HTMLButtonElement).disabled, 'the switch');
        q('.db-encryption')!.click();
        await wait(20);
        expect(encrypt).not.toHaveBeenCalled();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'app-pin', props: { mode: 'encrypt' } });
    });
});

describe('the gate in Settings', () => {
    const ME = 'me@example.org';
    /** Settings over open messages, as the overlays draw it and every sheet over it. */
    async function app(o: Options = {}) {
        const p = await opened({ pin: 'bio', accounts: [ME], ...o });
        p.asked.length = 0;
        const over = document.createElement('aim-overlays') as HTMLElement & { store: Store; updateComplete: Promise<unknown> };
        over.store = p.store;
        document.body.replaceChildren(over);
        const root = over.shadowRoot!;
        const slot = (kind: string) => root.querySelector<HTMLElement>(`.sheet-slot[data-kind="${kind}"]`);
        const prefs = () => slot('preferences')?.querySelector('aim-preferences') as AimPreferences | null;
        const q = (sel: string) => prefs()?.shadowRoot?.querySelector<HTMLElement>(sel) ?? null;
        const lock = () => (slot('settings-lock')?.querySelector('aim-settings-lock') ?? q('aim-settings-lock') ?? root.querySelector('aim-behind-gate aim-settings-lock'))?.shadowRoot ?? null;
        return { ...p, root, slot, prefs, q, lock, gate: settingsGate(p.store) };
    }
    const hide = (state: 'hidden' | 'visible') => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        document.dispatchEvent(new Event('visibilitychange'));
    };
    afterEach(() => {
        delete (document as unknown as { visibilityState?: string }).visibilityState;
    });
    const never: Options['answers'] = (a) => (a === 'check-bio' ? 'cancelled' : undefined);

    it('Privacy and security: nothing of it drawn before; the fingerprint comes first, by itself, and lets in', async () => {
        const a = await app({ answers: (x) => (x === 'check-bio' ? null : undefined) });
        a.store.ui.open('preferences', { section: 'privacy' });
        await until(a.lock, 'the gate');
        expect(a.asked.map(([x]) => x)).toEqual(['check-bio']);
        expect(a.prefs()!.shadowRoot!.querySelector('.db-encryption, .ice-relay-only, .screen-protect, .app-pin, .see-also')).toBeNull();
        androidCallbacks().__anotherDeviceUnlock!('');
        await until(() => a.q('.db-encryption'), 'the section');
        expect(a.lock()).toBeNull();
    });

    it('a wrong PIN counts, five wait, the right one opens; it holds until Settings is closed', async () => {
        const a = await app({ pin: 'set' });
        a.store.ui.open('preferences', { section: 'privacy' });
        await until(a.lock, 'the gate');
        for (let i = 0; i < 4; i++) {
            await enter(a.lock()!, PIN);
            await until(() => a.control.pinState.fails === i + 1 && line(a.lock()!)[0] === 'Wrong PIN', 'the refusal');
        }
        expect(a.q('.db-encryption')).toBeNull();
        await enter(a.lock()!, OLD);
        await until(() => a.q('.db-encryption'), 'the section');
        expect(a.asked.map(([x]) => x)).toEqual(['check', 'check', 'check', 'check', 'check']);
        // another page and back: still passed
        const prefs = a.prefs()! as unknown as { section: string; updateComplete: Promise<unknown> };
        prefs.section = 'accounts';
        await prefs.updateComplete;
        prefs.section = 'privacy';
        await until(() => a.q('.db-encryption'), 'the section again');
        a.store.ui.close();
        await until(() => a.gate.locked, 'locked again');
        a.store.ui.open('preferences', { section: 'privacy' });
        await until(a.lock, 'the gate');
        for (let i = 0; i < 5; i++) {
            await enter(a.lock()!, PIN);
            await until(() => a.control.pinState.fails === i + 1 && !a.control.pinTrying && a.lock(), 'counted');
        }
        await until(() => /^Try again in 0:/.test(line(a.lock()!)[1]!), 'the wait');
        expect((a.lock()!.querySelector('aim-pin-pad') as AimPinPad).disabled).toBe(true);
    });

    it('the app leaves the screen, or the messages close: asked again, and a question left open goes', async () => {
        const a = await app({ answers: never });
        a.store.ui.open('preferences', { section: 'privacy' });
        await until(a.lock, 'the gate');
        a.gate.pass();
        await until(() => a.q('.db-encryption:not([disabled])'), 'the section');
        a.q('.db-encryption')!.click();
        await until(() => a.store.ui.state.dialog, 'Turn off?');
        hide('hidden');
        expect(a.store.ui.state.dialog).toBeNull();
        await until(a.lock, 'the gate');
        expect(a.q('.db-encryption')).toBeNull();
        const n = a.asked.length;
        hide('visible');
        await until(() => a.asked.length === n + 1, 'the prompt again');
        a.gate.pass();
        a.store.holdClose();
        expect(a.gate.locked).toBe(true);
        expect(a.store.state.storageStatus).toBe('call');
    });

    it('an answer that comes once the app left opens nothing', async () => {
        const a = await app({ answers: (x) => (x === 'check-bio' ? null : undefined) });
        a.store.ui.open('preferences', { section: 'privacy' });
        await until(a.lock, 'the gate');
        hide('hidden');
        androidCallbacks().__anotherDeviceUnlock!('');
        await wait(20);
        expect(a.gate.locked).toBe(true);
    });

    it('the search finds one row that leads to the gate, and no row of the section', async () => {
        const a = await app({ answers: never });
        a.store.ui.open('preferences', {});
        await until(a.prefs, 'Settings');
        (a.prefs()! as unknown as { query: string }).query = 'Screenshot';
        await until(() => a.q('.results .gate-open'), 'the row');
        expect(a.q('.results .screen-protect, .results .db-encryption, .results .ice-relay-only')).toBeNull();
        a.q('.results .gate-open')!.click();
        await until(a.lock, 'the gate');
    });

    it('"See also" and an old id lead to the gate; the raw settings too', async () => {
        const a = await app({ answers: never });
        a.store.ui.open('preferences', { section: 'storage' });
        await until(() => a.q('.see-also button[data-to=".file-never-plain"]'), 'the link');
        a.q('.see-also button[data-to=".file-never-plain"]')!.click();
        await until(a.lock, 'the gate');
        const el = a.prefs()! as unknown as { section: string; updateComplete: Promise<unknown> };
        el.section = 'security';
        await el.updateComplete;
        expect(a.lock()).not.toBeNull();
        el.section = 'expert';
        await until(() => a.q('.raw-open'), 'the row');
        a.q('.raw-open')!.click();
        await until(a.lock, 'the gate');
        expect(a.q('.raw-continue')).toBeNull();
    });

    it("an account's password, server and privacy: a row that asks; the search leads there through the gate", async () => {
        const a = await app({ answers: never });
        a.store.ui.open('preferences', { section: 'accounts', acc: ME });
        await until(() => a.q('.account-privacy.locked'), 'the page');
        const fields = () => a.q('aim-account-fields')!.shadowRoot!;
        await until(() => fields().querySelector('.account.locked'), 'the card');
        expect(fields().querySelector('#password, #host, #change-password, .sasl2, .certificates')).toBeNull();
        expect(a.q('.strangers, .seen, .privacy-sync, .server-history, .peracc-verify')).toBeNull();
        (a.q('.account-privacy.locked .gate-open') as HTMLElement).click();
        await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
        // put away: nothing is shown
        a.store.ui.back();
        await wait(20);
        expect(a.gate.locked).toBe(true);
        (fields().querySelector('.gate-open') as HTMLElement).click();
        await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
        await enter(a.lock()!, OLD);
        await until(() => fields().querySelector('#password') && a.q('.privacy-sync'), 'the cards');
        expect(a.slot('settings-lock')).toBeNull();
        // what was typed goes with the cards as the gate closes
        const pw = fields().querySelector<HTMLInputElement>('#password')!;
        pw.value = 'typed';
        pw.dispatchEvent(new Event('input'));
        hide('hidden');
        await until(() => !fields().querySelector('#password'), 'gone');
        hide('visible');
        a.gate.pass();
        await until(() => fields().querySelector('#password'), 'back');
        expect(fields().querySelector<HTMLInputElement>('#password')!.value).not.toBe('typed');
    });

    it('My profile: the sessions with their keys and who sees it ask first', async () => {
        const a = await app({ answers: never });
        a.store.ui.open('contact-info', { acc: ME, jid: ME });
        const root = () => a.slot('contact-info')?.querySelector('aim-contact-info')?.shadowRoot;
        await until(() => root()?.querySelector('.sessions-locked'), 'the page');
        expect(root()!.querySelector('aim-own-sessions, .profile-visibility')).toBeNull();
        root()!.querySelector<HTMLElement>('.sessions-locked .gate-open')!.click();
        await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
        await enter(a.lock()!, OLD);
        await until(() => root()!.querySelector('aim-own-sessions') && root()!.querySelector('.profile-visibility'), 'both');
        await wait(20);
        expect(a.gate.locked).toBe(false);
        a.store.ui.close();
        await until(() => a.gate.locked, 'locked with the page gone');
    });

    for (const [what, kind, props, inside] of [
        ['our own keys and devices', 'encryption-info', { acc: ME, jid: ME }, 'aim-encryption-info'],
        ['our devices to review', 'own-review', { acc: ME }, 'aim-own-review'],
        ['a backup', 'backup', {}, 'aim-backup-sheet'],
    ] as const) {
        it(`${what}: behind the gate whoever opens it`, async () => {
            const a = await app({ answers: never });
            a.store.ui.open(kind, props);
            await until(a.lock, 'the gate');
            expect(a.slot(kind)!.querySelector(inside)).toBeNull();
            await enter(a.lock()!, OLD);
            await until(() => a.slot(kind)!.querySelector(inside), 'the window');
            hide('hidden');
            await until(() => !a.slot(kind)!.querySelector(inside), 'gone again');
        });
    }

    it("a server's commands are behind it, a bot's and a gateway's not", async () => {
        const a = await app({ answers: never });
        gateways(a.store).apply(ME, [{ jid: 'tg.example.org', identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] }] as never);
        const open = (p: Record<string, unknown>) => serverCommand({ acc: ME, ...p }, a.store);
        expect(open({ jid: 'example.org' })).toBe(true);
        expect(open({ jid: 'EXAMPLE.org/x', node: 'change' })).toBe(true);
        expect(open({ jid: 'bot@example.org', target: 'example.org' })).toBe(true);
        expect(open({ jid: ME })).toBe(true);
        expect(open({ jid: 'other.host' })).toBe(true);
        expect(open({ jid: 'bot@example.org' })).toBe(false);
        expect(open({ jid: 'tg.example.org' })).toBe(false);
        a.store.ui.open('adhoc', { acc: ME, jid: 'example.org' });
        await until(a.lock, 'the gate');
        expect(a.slot('adhoc')!.querySelector('aim-command-sheet')).toBeNull();
        await enter(a.lock()!, OLD);
        await until(() => a.slot('adhoc')!.querySelector('aim-command-sheet'), 'the commands');
    });

    it('the XML console: asked for before it takes the stream, and again over one left recording', async () => {
        const a = await app({ answers: never });
        const dock = xmlConsoleDock(a.store);
        dock.toggle(ME);
        await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
        expect(dock.console).toBeNull();
        a.store.ui.back();
        await wait(20);
        expect(dock.console).toBeNull();
        // drawn over the window as the shell does, as soon as it is up
        const host = document.createElement('div');
        document.body.append(host);
        const close = vi.fn(() => dock.hide());
        const off = a.store.ui.subscribe((u) => u.attached.some((x) => x.kind === 'xml-console') && render(sheetRenderer('xml-console')!({ acc: ME }, { store: a.store, id: 1, mode: 'modal', close }), host));
        dock.toggle(ME);
        await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
        await enter(a.lock()!, OLD);
        await until(() => host.querySelector('aim-xml-console'), 'drawn');
        hide('hidden');
        await until(() => !host.querySelector('aim-xml-console') && host.querySelector('aim-settings-lock'), 'the gate in its place');
        expect(dock.recording).toBe(true);
        host.querySelector('aim-sheet')!.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        expect(close).toHaveBeenCalledTimes(1);
        expect(dock.shown).toBe(false);
        off();
        host.remove();
        await dock.stop();
    });

    it("a contact's keys are not behind it; our own under them are", async () => {
        const a = await app({ answers: never });
        a.store.ui.open('encryption-info', { acc: ME, jid: 'juliet@example.org' });
        await until(() => a.slot('encryption-info')?.querySelector('aim-encryption-info'), 'the window');
        const root = () => a.slot('encryption-info')!.querySelector('aim-encryption-info')!.shadowRoot!;
        await until(() => root().querySelector('.show-mine'), 'the row');
        root().querySelector<HTMLElement>('.show-mine')!.click();
        await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
        expect(root().querySelector('.mine')).toBeNull();
        await enter(a.lock()!, OLD);
        await until(() => root().querySelector('.mine'), 'our keys');
        a.gate.lock();
        await until(() => !root().querySelector('.mine'), 'gone again');
    });

    it("a new device's code is asked for only through the gate, once; no code stays on show after it closed", async () => {
        const a = await app({ answers: never });
        const link = vi.spyOn(a.backend, 'request');
        const linked = () => link.mock.calls.filter(([, m]) => m === 'link_device').length;
        a.store.ui.open('preferences', { section: 'accounts', acc: ME, card: 'link-device' });
        const fields = () => a.q('aim-account-fields')?.shadowRoot;
        await until(() => fields()?.querySelector('.make-link'), 'the row');
        fields()!.querySelector<HTMLElement>('.make-link')!.click();
        await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
        expect(linked()).toBe(0);
        a.store.ui.back();
        await wait(20);
        expect(linked()).toBe(0);
        await until(() => !(fields()!.querySelector('.make-link') as HTMLButtonElement).disabled, 'the row again');
        fields()!.querySelector<HTMLElement>('.make-link')!.click();
        await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
        await enter(a.lock()!, OLD);
        await until(() => linked() === 1, 'asked');
        expect(a.asked.filter(([x]) => x === 'check')).toHaveLength(1);
        hide('hidden');
        await wait(20);
        expect(fields()!.querySelector('.link-code')).toBeNull();
    });

    describe('logging out and deleting an account', () => {
        async function danger(o: Options = {}) {
            const a = await app({ answers: never, ...o });
            const removed = vi.spyOn(a.store.api, 'accountRemove').mockImplementation(() => undefined);
            const unregister = vi.spyOn(a.store.api.wire.account, 'unregister').mockResolvedValue(undefined as never);
            a.store.ui.open('preferences', { section: 'accounts', acc: ME });
            const fields = () => a.q('aim-account-fields')?.shadowRoot;
            await until(() => fields()?.querySelector('.remove-account'), 'the danger card');
            const press = (cls: string) => fields()!.querySelector<HTMLElement>(cls)!.click();
            return { ...a, removed, unregister, press };
        }

        it('Log out: the gate, then the question there is; neither alone does it', async () => {
            const a = await danger();
            a.press('.remove-account');
            await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
            expect(a.store.ui.state.dialog).toBeNull();
            a.store.ui.back();
            await wait(20);
            expect([a.store.ui.state.dialog, a.removed.mock.calls]).toEqual([null, []]);
            a.press('.remove-account');
            await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
            await enter(a.lock()!, OLD);
            await until(() => a.store.ui.state.dialog, 'the question');
            await wait(20);
            expect(a.store.ui.state.dialog!.title).toBe('Log out');
            expect(a.removed).not.toHaveBeenCalled();
            a.store.ui.state.dialog!.resolve(true as never);
            await until(() => a.removed.mock.calls.length, 'gone');
            expect(a.removed).toHaveBeenCalledWith(ME);
        });

        it('the app left over the question: it goes as a No, and the gate is asked again', async () => {
            const a = await danger();
            a.press('.remove-account');
            await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
            await enter(a.lock()!, OLD);
            await until(() => a.store.ui.state.dialog, 'the question');
            hide('hidden');
            await wait(20);
            expect([a.store.ui.state.dialog, a.removed.mock.calls, a.gate.locked]).toEqual([null, [], true]);
        });

        it('Delete account: the same, for a connected one', async () => {
            const a = await danger();
            vi.spyOn(accountsState(a.store), 'connState').mockReturnValue('connected');
            a.press('.delete-account');
            await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
            expect(a.store.ui.state.dialog).toBeNull();
            await enter(a.lock()!, OLD);
            await until(() => a.store.ui.state.dialog, 'the question');
            expect(a.store.ui.state.dialog).toMatchObject({ title: 'Delete account?', typePhrase: 'Yes, I want this. Yes, despite everything.' });
            expect(a.unregister).not.toHaveBeenCalled();
            a.store.ui.state.dialog!.resolve(true as never);
            await until(() => a.removed.mock.calls.length, 'gone');
            expect(a.unregister).toHaveBeenCalledWith({ acc: ME });
        });

        it('asked from outside Settings the question stands too, not taken for a page left', async () => {
            const a = await app({ answers: never });
            const said = confirmRemove(a.store, ME);
            await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
            await enter(a.lock()!, OLD);
            await until(() => a.store.ui.state.dialog, 'the question');
            await wait(30);
            a.store.ui.state.dialog!.resolve(true as never);
            expect(await said).toBe(true);
            await until(() => a.gate.locked, 'asked for again the next time');
        });

        for (const state of ['auth-error', 'conn-error', 'disconnected']) {
            it(`an account that is ${state} (a refused sign-in, a sign-up given up) can be logged out`, async () => {
                const a = await danger();
                vi.spyOn(accountsState(a.store), 'connState').mockReturnValue(state as never);
                a.press('.remove-account');
                await until(() => a.slot('settings-lock') && a.lock(), 'the sheet');
                await enter(a.lock()!, OLD);
                await until(() => a.store.ui.state.dialog, 'the question');
                a.store.ui.state.dialog!.resolve(true as never);
                await until(() => a.removed.mock.calls.length, 'gone');
            });
        }

        it('turning it off and disconnecting ask nothing; with no PIN the question comes at once', async () => {
            const a = await danger();
            const disable = vi.spyOn(accountsState(a.store), 'disable').mockImplementation(() => undefined);
            const enable = vi.spyOn(accountsState(a.store), 'enable').mockImplementation(() => undefined);
            a.press('.toggle-enabled');
            expect(disable.mock.calls.length + enable.mock.calls.length).toBe(1);
            expect(a.slot('settings-lock')).toBeNull();
            const none = await danger({ pin: 'none' });
            none.press('.remove-account');
            expect(none.store.ui.state.dialog?.title).toBe('Log out');
            expect(none.slot('settings-lock')).toBeNull();
        });
    });

    it('Forgot PIN? only where the fingerprint opens: a new PIN by it', async () => {
        const none = await app({ pin: 'set' });
        none.store.ui.open('preferences', { section: 'privacy' });
        await until(none.lock, 'the gate');
        expect(none.lock()!.querySelector('.forgot, .bio')).toBeNull();
        const a = await app({ answers: never });
        a.store.ui.open('preferences', { section: 'privacy' });
        await until(a.lock, 'the gate');
        await until(() => a.lock()!.querySelector('.forgot'), 'the link');
        a.lock()!.querySelector<HTMLElement>('.forgot')!.click();
        await until(() => a.slot('app-pin')?.querySelector('aim-pin-steps'), 'the steps');
        const s = steps(a.slot('app-pin')!);
        await s.at('Create a PIN');
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
        await until(() => a.asked.some(([x]) => x === 'change'), 'changed');
        expect(a.asked.at(-1)).toEqual(['change', '', PIN]);
        await until(() => !a.slot('app-pin'), 'the steps gone');
        expect(a.gate.locked).toBe(true);
    });

    it('no PIN: no gate, and one made from the page does not shut the page', async () => {
        const a = await app({ pin: 'none', canBiometrics: false });
        a.store.ui.open('preferences', { section: 'privacy' });
        await until(() => a.q('.db-encryption'), 'the section');
        expect(a.lock()).toBeNull();
        await a.control.createPin(PIN, false);
        await wait(20);
        expect(a.gate.locked).toBe(false);
        expect(a.q('.db-encryption')).not.toBeNull();
        a.store.ui.close();
        await until(() => a.gate.locked, 'and is asked for the next time');
    });

    it('a shell with no PIN (the desktop, a browser): the dialogs are drawn as they were', async () => {
        const { store } = await phone();
        await gate(store);
        await until(() => !store.state.storageBlocked, 'open');
        const over = document.createElement('aim-overlays') as HTMLElement & { store: Store };
        over.store = store;
        document.body.replaceChildren(over);
        store.ui.open('backup');
        await until(() => over.shadowRoot!.querySelector('aim-backup-sheet'), 'the sheet');
        expect(over.shadowRoot!.querySelector('aim-behind-gate')).toBeNull();
    });
});

describe('the passphrase after a PIN', () => {
    it('does not make a new key, which would leave the PIN opening nothing', async () => {
        const { control, shell } = await opened({ pin: 'set' });
        const unlock = vi.spyOn(shell, 'deviceUnlock');
        expect(await control.healDevice()).toBe(false);
        expect(unlock).not.toHaveBeenCalled();
    });
});
