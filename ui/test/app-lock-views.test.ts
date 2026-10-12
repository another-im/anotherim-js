// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { appLock } from '../src/state/app-lock.js';
import '../src/views/app-lock.js';
import '../src/views/pin-pad.js';
import type { AimAppLock } from '../src/views/app-lock.js';
import type { AimPinPad } from '../src/views/pin-pad.js';
import { flush } from './fake-transport.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/** A store over the mock, opened, with the overlays drawn -- the sheets live there. */
async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays };
}

/** The element a sheet kind drew, rendered. */
async function sheet<T extends HTMLElement>(overlays: AimOverlays, tag: string): Promise<T> {
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector(tag) as T & { updateComplete: Promise<unknown> };
    await el.updateComplete;
    return el;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('<aim-pin-pad>', () => {
    it('fills from keys and taps, and completes on the sixth digit', async () => {
        const pad = document.createElement('aim-pin-pad') as AimPinPad;
        document.body.replaceChildren(pad);
        await pad.updateComplete;
        const done = vi.fn();
        pad.addEventListener('completed', (e) => done((e as CustomEvent<{ pin: string }>).detail.pin));
        for (const key of ['4', '8', '2', 'Backspace', '2']) {
            pad.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        }
        await pad.updateComplete;
        expect(pad.shadowRoot!.querySelectorAll('.dots .on')).toHaveLength(3);
        const keys = [...pad.shadowRoot!.querySelectorAll<HTMLButtonElement>('.keys button')];
        const tap = (d: string) => keys.find((b) => b.textContent!.trim() === d)!.click();
        tap('9');
        tap('1');
        tap('5');
        expect(done).toHaveBeenCalledWith('482915');
    });

    it('takes nothing while disabled', async () => {
        const pad = document.createElement('aim-pin-pad') as AimPinPad;
        pad.disabled = true;
        document.body.replaceChildren(pad);
        await pad.updateComplete;
        pad.push('1');
        await pad.updateComplete;
        expect(pad.shadowRoot!.querySelectorAll('.dots .on')).toHaveLength(0);
    });
});

describe('the PIN', () => {
    it('is set through the setup sheet, then locks the gate over the app', async () => {
        const { backend, store, overlays } = await opened();
        await wait(30);
        const lock = appLock(store);
        expect(lock.known).toBe(true);
        const gate = document.createElement('aim-app-lock') as AimAppLock;
        gate.store = store;
        document.body.appendChild(gate);
        await gate.updateComplete;
        expect(gate.hidden).toBe(true);

        store.ui.open('pin-setup', { mode: 'create' });
        const setup = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-pin-setup');
        const pad = setup.shadowRoot!.querySelector('aim-pin-pad') as AimPinPad;
        const enter = async (pin: string) => {
            for (const d of pin) pad.push(d);
            await wait(10);
            await setup.updateComplete;
        };
        await enter('123456');
        expect(setup.shadowRoot!.querySelector('.problem')?.textContent).toContain('less predictable');
        await enter('482915');
        expect(setup.shadowRoot!.querySelector('.caption')?.textContent).toContain('once more');
        await enter('482915');
        // 100 000 rounds of PBKDF2.
        await wait(400);
        expect(lock.pinSet).toBe(true);
        expect(store.ui.state.sheets).toHaveLength(0);
        expect(lock.locked).toBe(false);

        lock.lock();
        await gate.updateComplete;
        expect(gate.hidden).toBe(false);
        expect(gate.shadowRoot!.textContent).toContain('Enter your PIN');
        const gatePad = gate.shadowRoot!.querySelector('aim-pin-pad') as AimPinPad;
        for (const d of '000000') gatePad.push(d);
        await wait(400);
        await gate.updateComplete;
        expect(gate.shadowRoot!.querySelector('.error')?.textContent).toBe('Wrong PIN.');
        for (const d of '482915') gatePad.push(d);
        await wait(400);
        await gate.updateComplete;
        expect(lock.locked).toBe(false);
        expect(gate.hidden).toBe(true);
        gate.remove();
        await flush();
        await backend.stop();
    });
});

describe('the shell behind the lock', () => {
    it('takes no keys while locked: no shortcut runs and the window under the cover is inert', async () => {
        const { AimAppShell } = await import('../src/views/app-shell.js');
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await wait(60);
        const lock = appLock(store);
        await lock.setPin('482915');
        await shell.updateComplete;
        const panes = shell.shadowRoot!.querySelector<HTMLElement>('.panes')!;
        const alt = (key: string) => {
            const e = new KeyboardEvent('keydown', { key, altKey: true, cancelable: true, bubbles: true });
            window.dispatchEvent(e);
            return e.defaultPrevented;
        };
        expect(panes.inert).toBe(false);
        expect(alt('1')).toBe(true);
        const open = store.state.openChat;

        lock.lock();
        await shell.updateComplete;
        expect(panes.inert).toBe(true);
        expect(shell.shadowRoot!.querySelector<HTMLElement>('aim-app-lock')!.inert).toBe(false);
        expect(alt('2')).toBe(false);
        expect(store.state.openChat).toBe(open);

        for (const d of '482915') (shell.shadowRoot!.querySelector('aim-app-lock')!.shadowRoot!.querySelector('aim-pin-pad') as AimPinPad).push(d);
        await wait(400);
        await shell.updateComplete;
        expect(lock.locked).toBe(false);
        expect(panes.inert).toBe(false);
        document.body.replaceChildren();
        await flush();
        await backend.stop();
    });
});
