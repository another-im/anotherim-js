// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { gateways } from '../src/state/gateways.js';
import { addContactNamed, askContactName } from '../src/state/contact-name.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import '../src/views/contact-info.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import { chatRow, seededStore } from './seeded-store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A stranger's own name is never copied into the roster unasked (the user,
 * 2026-10-26): the name dialog offers it, editable, their address read-only
 * under it, and the roster gets what the user confirmed (state/contact-name.ts).
 */

const ACC = 'ann@another.im';
const EVIL = 'mallory@evil.example';
const TG = '100200399@telegram.another.im';

const adds = (transport: { calls: (m: string, n: string) => Array<[Record<string, unknown>, number | undefined]> }) =>
    transport.calls('roster', 'add').map(([a]) => a);

afterEach(() => {
    document.body.innerHTML = '';
});

describe('askContactName', () => {
    it('asks nothing when there is no name to copy', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        expect(await askContactName(store, { acc: ACC, jid: EVIL, name: '  ' })).toBe('');
        expect(store.ui.state.dialog).toBeNull();
    });

    it('offers the name in a field, the address read-only beside it, and answers what was confirmed', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        const answer = askContactName(store, { acc: ACC, jid: EVIL, name: 'Mom' });
        const d = store.ui.state.dialog!;
        expect(d.type).toBe('prompt');
        if (d.type !== 'prompt') return;
        expect([d.title, d.label, d.value, d.address, d.confirm]).toEqual(['Add contact', 'Name', 'Mom', EVIL, 'Add contact']);
        expect(d.text).toBe('The name they gave themselves. Change it to what you call them, or clear it.');
        d.resolve('  Mallory ');
        expect(await answer).toBe('Mallory');
    });

    it('names the network for the address of a Telegram user, a number nobody reads', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, [
            { jid: 'telegram.another.im', name: 'Telegram', category: 'gateway', type: 'telegram', features: [], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] },
        ]);
        void askContactName(store, { acc: ACC, jid: TG, name: 'Mari Kask' });
        const d = store.ui.state.dialog!;
        expect(d.type === 'prompt' && d.address).toBe('Telegram');
    });
});

describe('addContactNamed', () => {
    it('adds under the confirmed name, unnamed when it was cleared, and not at all when cancelled', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        // The name dialog comes up once the address is known to be a person's (roster identify).
        const answer = async (v: string | null) => {
            await flush();
            const d = store.ui.state.dialog!;
            if (d.type === 'prompt') d.resolve(v);
        };
        let done = addContactNamed(store, { acc: ACC, jid: EVIL, name: 'Mom' });
        expect(adds(transport)).toEqual([]);
        await answer('Mallory');
        expect(await done).toBe(true);
        done = addContactNamed(store, { acc: ACC, jid: EVIL, name: 'Mom' });
        await answer('');
        expect(await done).toBe(true);
        done = addContactNamed(store, { acc: ACC, jid: EVIL, name: 'Mom' });
        await answer(null);
        expect(await done).toBe(false);
        expect(adds(transport)).toEqual([
            { acc: ACC, jid: EVIL, name: 'Mallory' },
            { acc: ACC, jid: EVIL },
        ]);
    });

    it('adds at once, as before, when there is no name to copy', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        await addContactNamed(store, { acc: ACC, jid: EVIL, name: '' });
        expect(store.ui.state.dialog).toBeNull();
        expect(adds(transport)).toEqual([{ acc: ACC, jid: EVIL }]);
    });
});

describe('the name dialog, drawn', () => {
    it('shows the Name field filled and the address read-only under it; submitting sends what the field holds', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.appendChild(overlays);
        const answer = askContactName(store, { acc: ACC, jid: EVIL, name: 'Mom' });
        await overlays.updateComplete;
        const root = overlays.shadowRoot!;
        const input = root.querySelector<HTMLInputElement>('.dialog #dlg-in')!;
        expect(input.value).toBe('Mom');
        expect([...root.querySelectorAll('.dialog .named .field-label')].map((e) => e.textContent!.trim())).toEqual(['Name', 'Address']);
        const addr = root.querySelector('.dialog .dlg-address')!;
        expect(addr.textContent).toBe(EVIL);
        expect(addr.getAttribute('dir')).toBe('ltr');
        // Read-only: no field to type the address into.
        expect(root.querySelectorAll('.dialog input').length).toBe(1);
        input.value = 'Not mom';
        root.querySelector<HTMLFormElement>('.dialog')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(await answer).toBe('Not mom');
    });
});

describe("the contact page's Send contact request", () => {
    async function page(row: ChatEntry) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ACC]);
        await flush();
        transport.answer('chatlist', 'get', [row] as never);
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        const el = document.createElement('aim-contact-info') as AimContactInfo;
        el.store = store;
        el.acc = ACC;
        el.jid = row.jid;
        document.body.appendChild(el);
        await el.updateComplete;
        return { store, transport, q: (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel) };
    }

    it('asks before the name a stranger carried goes into the roster', async () => {
        const { store, transport, q } = await page(chatRow({ jid: EVIL, name: 'Mom', name_source: 'carried', source: 'free' }));
        transport.sent = [];
        q('.ask')!.click();
        expect(adds(transport)).toEqual([]);
        // Asked once roster identify has said it is a person's address.
        await flush();
        const d = store.ui.state.dialog!;
        expect(d.type === 'prompt' && [d.value, d.address]).toEqual(['Mom', EVIL]);
        if (d.type === 'prompt') d.resolve('');
        await flush();
        expect(adds(transport)).toEqual([{ acc: ACC, jid: EVIL }]);
    });
});
