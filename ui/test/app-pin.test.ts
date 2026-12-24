// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { withAppPin } from '../src/protocol/mock/app-pin.js';
import { Store } from '../src/state/store.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { StorageControl, installAutoEncrypt, mockDeviceUnlockShell, type DeviceUnlockShell } from '../src/state/storage.js';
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
 * the first start or "Don't encrypt the database" chosen twice over; the
 * keypad at every unlock, the fingerprint's prompt over it where that is
 * on and never in its way; offered once to older installs; Settings' rows.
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

    it("Don't encrypt the database: two questions and the tick, then the store opens plaintext for good, with no PIN asked", async () => {
        const { store, asked, encrypt } = await phone({ pin: 'none' });
        const s = steps((await gate(store)).shadowRoot!);
        await s.at('Create a PIN');
        s.click('.no-encrypt');
        await s.at('Are you sure?');
        s.click('.cancel');
        await s.at('Create a PIN');
        s.click('.no-encrypt');
        await s.at('Are you sure?');
        s.click('.yes');
        await s.at("Don't encrypt the database");
        expect(s.root().querySelector('.warning')!.textContent).toBe("Your messages can be read by anyone who gets access to the phone's file system.");
        const ok = s.root().querySelector<HTMLButtonElement>('.ok')!;
        expect(ok.disabled).toBe(true);
        expect(store.settings.get('store_plain')).not.toBe('1');
        const box = s.root().querySelector<HTMLInputElement>('input[type=checkbox]')!;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        await s.el().updateComplete;
        expect(ok.disabled).toBe(false);
        ok.click();
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(store.state.storageStatus).toBe('plaintext');
        expect(await store.settings.read('store_plain')).toBe('1');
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
    await gate(p.store);
    if (o.pin === 'set') await p.control.openWithPin(OLD);
    await until(() => !p.store.state.storageBlocked, 'open');
    await p.control.readSlots();
    document.body.replaceChildren();
    return p;
}

describe('the offer to an older install', () => {
    it('Later is remembered', async () => {
        const { store } = await opened();
        await until(() => store.ui.state.dialog, 'the offer');
        const d = store.ui.state.dialog!;
        expect([d.type, d.title, d.text, d.confirm, d.type === 'confirm' && d.cancel]).toEqual([
            'confirm',
            'Create a PIN?',
            'It opens your messages when the fingerprint does not work.',
            'Create',
            'Later',
        ]);
        d.resolve(false as never);
        await until(() => store.settings.get('pin_offered') === '1', 'remembered');
        expect(store.ui.state.sheets).toEqual([]);
        const { offerPin } = await import('../src/views/pin-steps.js');
        await offerPin(store);
        expect(store.ui.state.dialog).toBeNull();
    });

    it('Create opens the steps: twice the PIN, then the fingerprint question (the old wrap goes)', async () => {
        const { store, asked } = await opened({ canBiometrics: true });
        await until(() => store.ui.state.dialog, 'the offer');
        store.ui.state.dialog!.resolve(true as never);
        await until(() => store.ui.state.sheets.length, 'the sheet');
        const done = vi.fn();
        const s = sheet(store, 'create', done);
        await s.at('Create a PIN');
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
        await s.at('Unlock with fingerprint or face?');
        s.click('.yes');
        await until(() => done.mock.calls.length, 'done');
        expect(asked).toEqual([['create', PIN, '1']]);
    });

    it('Create with no fingerprint enrolled: twice the PIN, no question', async () => {
        const { store, asked } = await opened({ canBiometrics: false });
        await until(() => store.ui.state.dialog, 'the offer');
        store.ui.state.dialog!.resolve(true as never);
        await until(() => store.ui.state.sheets.length, 'the sheet');
        expect(store.settings.get('pin_offered')).toBe('1');
        expect(store.ui.state.sheets[0]).toMatchObject({ kind: 'app-pin', props: { mode: 'create' } });
        const done = vi.fn();
        const s = sheet(store, 'create', done);
        await s.at('Create a PIN');
        expect(s.root().querySelector('.no-encrypt')).toBeNull();
        await enter(s.root(), PIN);
        await s.at('Repeat the PIN');
        await enter(s.root(), PIN);
        await until(() => done.mock.calls.length, 'done');
        expect(asked).toEqual([['create', PIN, '']]);
    });

    it('nobody with a PIN is asked', async () => {
        const { store } = await opened({ pin: 'set' });
        await wait(50);
        expect(store.ui.state.dialog).toBeNull();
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
        await until(() => el.shadowRoot!.querySelector('.db-encryption'), 'the page');
        return { el, q: (s: string) => el.shadowRoot!.querySelector<HTMLElement>(s) };
    }

    it('no PIN: Create a PIN, and no fingerprint switch; an old shell has neither row', async () => {
        const { store } = await opened({ settings: { pin_offered: '1' } });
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

describe('the passphrase after a PIN', () => {
    it('does not make a new key, which would leave the PIN opening nothing', async () => {
        const { control, shell } = await opened({ pin: 'set' });
        const unlock = vi.spyOn(shell, 'deviceUnlock');
        expect(await control.healDevice()).toBe(false);
        expect(unlock).not.toHaveBeenCalled();
    });
});
