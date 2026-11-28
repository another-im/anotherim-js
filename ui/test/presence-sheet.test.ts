// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { ownPresence } from '../src/state/own-presence.js';
import { accountsState } from '../src/state/accounts.js';
import '../src/views/presence-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

async function mounted(disconnected = false) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    if (disconnected) {
        // Taken off the network by Disconnect for this run (libtacky's account disconnect).
        vi.spyOn(accountsState(store), 'disconnected').mockReturnValue(true);
    }
    const el = document.createElement('aim-presence-sheet');
    el.store = store;
    el.acc = ACC;
    document.body.appendChild(el);
    await el.updateComplete;
    return { transport, store, el, root: () => el.shadowRoot! };
}

describe('the presence sheet (PresencePopover.qml)', () => {
    it('gives each of the five shows a dot of its own (#73), and Offline the dim one of no presence', async () => {
        const { el, root } = await mounted();
        const dots = [...root().querySelectorAll('.show')].map((b) => [b.getAttribute('data-show'), b.querySelector('.dot')!.className]);
        expect(dots).toEqual([
            ['available', 'dot dot--good'],
            ['chat', 'dot dot--free'],
            ['away', 'dot dot--busy'],
            ['xa', 'dot dot--xa'],
            ['dnd', 'dot dot--bad'],
            ['offline', 'dot dot--off'],
        ]);
        expect(root().querySelector('.show[data-show="offline"]')!.textContent).toContain('Offline');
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
        expect(root().querySelectorAll('.show')).toHaveLength(6);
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

    it('opens the full emoji picker from the row\'s last button, and its pick is the status emoji (beta7 STE)', async () => {
        const { transport, store, el, root } = await mounted();
        transport.answer('presence', 'own', { show: 'available', status: '', priority: 0 });
        await flush();
        await el.updateComplete;
        expect(root().querySelector('aim-emoji-picker')).toBeNull();
        root().querySelector<HTMLButtonElement>('.emoji.more')!.click();
        // The sheet loads the picker when asked (a void import): awaited here, or
        // it may still be loading when the file's environment is torn down (V8's
        // coverage makes it slow: R1's cov-ui, "customElements is not defined").
        await import('../src/views/emoji-picker.js');
        await el.updateComplete;
        const picker = root().querySelector('aim-emoji-picker')!;
        expect(picker).not.toBeNull();
        expect(root().querySelector('.emoji-grid')).toBeNull();
        picker.dispatchEvent(new CustomEvent('pick', { detail: { emoji: '🦄' }, bubbles: true, composed: true }));
        await el.updateComplete;
        // Back to the row, which now leads with the unicorn, pressed.
        expect(root().querySelector('aim-emoji-picker')).toBeNull();
        expect(root().querySelector('.picked')!.textContent!.trim()).toBe('🦄');
        expect(root().querySelector('.emoji[aria-pressed="true"]')!.getAttribute('data-emoji')).toBe('🦄');
        const input = root().querySelector<HTMLInputElement>('#presence-status')!;
        input.value = 'Magic';
        input.dispatchEvent(new Event('input'));
        root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(transport.calls('status', 'set')[0]![0]).toEqual({ acc: ACC, emoji: '🦄', text: 'Magic' });
        transport.answer('status', 'set', '');
        await flush();
        transport.answer('presence', 'set', null);
        await flush();
        // Remembered: the next sheet's row starts with it.
        expect(store.settings.get('status_emoji_recents', '[]')).toBe('["🦄"]');
        el.remove();
        const again = document.createElement('aim-presence-sheet');
        again.store = store;
        again.acc = ACC;
        document.body.appendChild(again);
        await again.updateComplete;
        expect(again.shadowRoot!.querySelector('.emoji')!.getAttribute('data-emoji')).toBe('🦄');
        again.remove();
    });

    it('takes an emoji pasted at the head of the text as the status emoji, a keycap too (beta7 STE)', async () => {
        const { transport, el, root } = await mounted();
        transport.answer('presence', 'own', { show: 'available', status: '', priority: 0 });
        await flush();
        await el.updateComplete;
        const input = root().querySelector<HTMLInputElement>('#presence-status')!;
        input.value = '🧑🏽‍💻 Coding';
        input.dispatchEvent(new Event('input'));
        root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(transport.calls('status', 'set')[0]![0]).toEqual({ acc: ACC, emoji: '🧑🏽‍💻', text: 'Coding' });
        transport.answer('status', 'set', '');
        await flush();
        transport.answer('presence', 'set', null);
        await flush();
        el.remove();

        const two = await mounted();
        two.transport.answer('presence', 'own', { show: 'available', status: '', priority: 0 });
        await flush();
        const field = two.root().querySelector<HTMLInputElement>('#presence-status')!;
        field.value = '1️⃣ First in line';
        field.dispatchEvent(new Event('input'));
        two.root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        // libtacky 1.3.0-rc1's -emoji takes a keycap.
        expect(two.transport.calls('status', 'set')[0]![0]).toEqual({ acc: ACC, emoji: '1️⃣', text: 'First in line' });
        two.el.remove();
    });

    it('offers no Clear status while there is none', async () => {
        const { transport, el, root } = await mounted();
        transport.answer('presence', 'own', { show: 'available', status: '', priority: 0 });
        await flush();
        await el.updateComplete;
        expect(root().querySelector('.clear-status')).toBeNull();
        el.remove();
    });

    it('Offline disconnects the account, as the aux menu\'s Disconnect, and publishes nothing', async () => {
        const { transport, store, el, root } = await mounted();
        transport.answer('presence', 'own', { show: 'available', status: 'here', priority: 0 });
        await flush();
        await el.updateComplete;
        const down = vi.spyOn(accountsState(store), 'disconnect').mockImplementation(() => undefined);
        root().querySelector<HTMLButtonElement>('.show[data-show="offline"]')!.click();
        await el.updateComplete;
        expect(root().querySelector('.show[aria-checked="true"]')!.getAttribute('data-show')).toBe('offline');
        // Nothing to clear on an account going down; the text stays as it is.
        expect(root().querySelector('.clear-status')).toBeNull();
        expect(root().querySelector<HTMLInputElement>('#presence-status')!.value).toBe('here');
        let closed = 0;
        el.addEventListener('close', () => closed++);
        root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(down).toHaveBeenCalledWith(ACC);
        expect(closed).toBe(1);
        expect(transport.calls('presence', 'set')).toHaveLength(0);
        expect(transport.calls('status', 'set')).toHaveLength(0);
        el.remove();
    });

    it('ticks Offline while the account is disconnected, and any other show connects it first', async () => {
        const { store, el, root } = await mounted(true);
        expect(root().querySelector('.show[aria-checked="true"]')!.getAttribute('data-show')).toBe('offline');
        const accounts = accountsState(store);
        const down = vi.spyOn(accounts, 'disconnect');
        const up = vi.spyOn(accounts, 'reconnect').mockResolvedValue(true);
        // Offline again on a disconnected account: nothing to do but close.
        let closed = 0;
        el.addEventListener('close', () => closed++);
        root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(down).not.toHaveBeenCalled();
        expect(closed).toBe(1);
        // Away: own-presence.ts `#shown` reconnects, the one path for it.
        root().querySelector<HTMLButtonElement>('.show[data-show="away"]')!.click();
        await el.updateComplete;
        root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(up).toHaveBeenCalledWith(ACC);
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
