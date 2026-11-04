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
    it('gives each of the five shows a dot of its own (#73)', async () => {
        const { el, root } = await mounted();
        const dots = [...root().querySelectorAll('.show')].map((b) => [b.getAttribute('data-show'), b.querySelector('.dot')!.className]);
        expect(dots).toEqual([
            ['available', 'dot dot--good'],
            ['chat', 'dot dot--free'],
            ['away', 'dot dot--busy'],
            ['xa', 'dot dot--xa'],
            ['dnd', 'dot dot--bad'],
        ]);
        el.remove();
    });

    it('starts on what tacky says we are, publishes the status as our mood and sets the show through presence set', async () => {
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
        // Shown at once, before the backend's <Own> comes round.
        expect(ownPresence(store).line(ACC)).toBe('In a meeting');
        // The text is the account's one status (libtacky's status set, our
        // mood), one for every device of ours (state/own-presence.ts); the
        // show follows with the status following the mood.
        expect(transport.calls('status', 'set')[0]![0]).toEqual({ acc: ACC, text: 'In a meeting' });
        transport.answer('status', 'set', '');
        await flush();
        expect(transport.calls('presence', 'set')[0]![0]).toEqual({ acc: ACC, show: 'dnd', follow_mood: true });
        expect(closed).toBe(0);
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

    it('takes an emoji from the row with the text, a second tap lets it go, and Clear status takes the status back', async () => {
        const { transport, store, el, root } = await mounted();
        transport.answer('presence', 'own', { show: 'available', status: '🌴 On vacation', priority: 0 });
        await flush();
        await el.updateComplete;
        // The line we have comes apart into the emoji and the text.
        expect(root().querySelector('.emoji[aria-pressed="true"]')!.getAttribute('data-emoji')).toBe('🌴');
        expect(root().querySelector<HTMLInputElement>('#presence-status')!.value).toBe('On vacation');
        root().querySelector<HTMLButtonElement>('.emoji[data-emoji="🌴"]')!.click();
        await el.updateComplete;
        expect(root().querySelector('.emoji[aria-pressed="true"]')).toBeNull();
        root().querySelector<HTMLButtonElement>('.emoji[data-emoji="☕"]')!.click();
        await el.updateComplete;
        expect(root().querySelector('.picked')!.textContent!.trim()).toBe('☕');
        root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(transport.calls('status', 'set')[0]![0]).toEqual({ acc: ACC, emoji: '☕', text: 'On vacation' });
        expect(ownPresence(store).line(ACC)).toBe('☕ On vacation');
        transport.answer('status', 'set', '');
        await flush();
        transport.answer('presence', 'set', null);
        await flush();

        const again = document.createElement('aim-presence-sheet');
        again.store = store;
        again.acc = ACC;
        document.body.appendChild(again);
        await again.updateComplete;
        let closed = 0;
        again.addEventListener('close', () => closed++);
        again.shadowRoot!.querySelector<HTMLButtonElement>('.clear-status')!.click();
        await flush();
        expect(transport.calls('status', 'clear')[0]![0]).toEqual({ acc: ACC });
        transport.answer('status', 'clear', '');
        await flush();
        transport.answer('presence', 'set', null);
        await flush();
        expect(closed).toBe(1);
        expect(ownPresence(store).line(ACC)).toBe('Online');
        again.remove();
        el.remove();
    });

    it('offers no Clear status while there is none', async () => {
        const { transport, el, root } = await mounted();
        transport.answer('presence', 'own', { show: 'available', status: '', priority: 0 });
        await flush();
        await el.updateComplete;
        expect(root().querySelector('.clear-status')).toBeNull();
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
