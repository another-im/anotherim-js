// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { appLock } from '../src/state/app-lock.js';
import '../src/views/app-lock.js';
// Loaded before any store opens: a store-open hook registered later (Preferences') runs on every open store, the first test's stopped one too.
import '../src/views/app-shell.js';
import type { AimAppLock } from '../src/views/app-lock.js';
import { fakeSystem } from './fake-system-lock.js';
import { flush } from './fake-transport.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the lock screen', () => {
    it('puts the system prompt up by itself, says a refusal, and Unlock asks again', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        const system = fakeSystem(true, ['', 'error:Too many attempts']);
        const lock = appLock(store, system);
        await store.begin();
        await wait(30);
        expect(lock.known).toBe(true);
        const gate = document.createElement('aim-app-lock') as AimAppLock;
        gate.store = store;
        document.body.replaceChildren(gate);
        await gate.updateComplete;
        expect(gate.hidden).toBe(true);
        await lock.setOn(true);
        expect(system.asked).toEqual(['Turn on the app lock']);

        lock.lock();
        await gate.updateComplete;
        await wait(10);
        await gate.updateComplete;
        expect(gate.hidden).toBe(false);
        expect(gate.shadowRoot!.textContent).toContain('another.im is locked');
        expect(system.asked).toEqual(['Turn on the app lock', 'Unlock another.im']);
        expect(gate.shadowRoot!.querySelector('.error')?.textContent).toBe('Too many attempts');
        // Not again by itself: that one was this lock's.
        gate.requestUpdate();
        await gate.updateComplete;
        expect(system.asked).toHaveLength(2);

        gate.shadowRoot!.querySelector<HTMLButtonElement>('.unlock')!.click();
        await wait(10);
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
        // The prompt cancelled by itself, so the cover stays until Unlock.
        const system = fakeSystem(true, ['', 'cancelled']);
        const lock = appLock(store, system);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await wait(60);
        await lock.setOn(true);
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

        // The prompt the cover put up by itself, cancelled; Unlock asks again.
        await wait(10);
        expect(system.asked).toEqual(['Turn on the app lock', 'Unlock another.im']);
        expect(lock.locked).toBe(true);
        shell.shadowRoot!.querySelector('aim-app-lock')!.shadowRoot!.querySelector<HTMLButtonElement>('.unlock')!.click();
        await wait(20);
        await shell.updateComplete;
        expect(lock.locked).toBe(false);
        expect(panes.inert).toBe(false);
        document.body.replaceChildren();
        await flush();
        await backend.stop();
    });
});
