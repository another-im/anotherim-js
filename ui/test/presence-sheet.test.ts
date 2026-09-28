// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { ownPresence } from '../src/state/own-presence.js';
import '../src/views/presence-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

async function mounted() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const el = document.createElement('aim-presence-sheet');
    el.store = store;
    el.acc = ACC;
    document.body.appendChild(el);
    await el.updateComplete;
    return { transport, store, el, root: () => el.shadowRoot! };
}

describe('the presence sheet (PresencePopover.qml)', () => {
    it('starts on what tacky says we are, and sets the show and the status through presence set', async () => {
        const { transport, store, el, root } = await mounted();
        // Opening asked `presence own` (and the nick); the answer seeds the sheet.
        expect(transport.calls('presence', 'own')[0]![0]).toEqual({ acc: ACC });
        transport.answer('presence', 'own', { show: 'away', status: 'brb', priority: 0 });
        await flush();
        await el.updateComplete;
        const checked = () => [...root().querySelectorAll('.show[aria-checked="true"]')].map((b) => b.getAttribute('data-show'));
        expect(root().querySelectorAll('.show')).toHaveLength(5);
        expect(checked()).toEqual(['away']);
        expect(root().querySelector<HTMLInputElement>('#presence-status')!.value).toBe('brb');
        expect(root().querySelector('.show[data-show="dnd"]')!.textContent).toContain('Do not disturb');

        root().querySelector<HTMLButtonElement>('.show[data-show="dnd"]')!.click();
        await el.updateComplete;
        expect(checked()).toEqual(['dnd']);
        const input = root().querySelector<HTMLInputElement>('#presence-status')!;
        input.value = '  In a meeting ';
        input.dispatchEvent(new Event('input'));
        let closed = 0;
        el.addEventListener('close', () => closed++);
        root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(transport.calls('presence', 'set')[0]![0]).toEqual({ acc: ACC, show: 'dnd', status: 'In a meeting' });
        // Shown at once, before the backend's <Own> comes round.
        expect(ownPresence(store).line(ACC)).toBe('In a meeting');
        transport.answer('presence', 'set', null);
        await flush();
        expect(closed).toBe(1);
        el.remove();
    });

    it('keeps the sheet open and shows the refusal when the backend says no', async () => {
        const { transport, el, root } = await mounted();
        root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        transport.fail('presence', 'set', 'not connected');
        await flush();
        await el.updateComplete;
        expect(root().querySelector('.error')!.textContent).toContain('not connected');
        expect(el.isConnected).toBe(true);
        el.remove();
    });

    it('cancel closes without setting anything', async () => {
        const { transport, el, root } = await mounted();
        let closed = 0;
        el.addEventListener('close', () => closed++);
        root().querySelector<HTMLButtonElement>('.cancel')!.click();
        expect(closed).toBe(1);
        expect(transport.calls('presence', 'set')).toHaveLength(0);
        el.remove();
    });
});
