// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { blockedStrangers } from '../src/state/blocked-strangers.js';
import '../src/views/blocked-strangers-card.js';
import { fakeBackend } from './fake-transport.js';

const ACC = 'ann@another.im';
const BOB = 'bob@prosody.example';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const blocked = blockedStrangers(store);
    return { transport, store, blocked };
}

const dropped = (over: Record<string, string> = {}) => ({ acc: ACC, from: `${BOB}/gajim.X1`, reason: 'stranger', ...over });

describe('BlockedStrangers', () => {
    it('coalesces a sender\'s dropped messages into one row, by bare JID, per account', async () => {
        const { transport, blocked } = await setup();
        transport.event('message', 'Blocked', dropped());
        transport.event('message', 'Blocked', dropped({ from: 'Bob@prosody.example/other' }));
        transport.event('message', 'Blocked', dropped({ from: 'eve@example.org' }));
        transport.event('message', 'Blocked', dropped({ acc: 'other@x' }));
        const rows = blocked.rows(ACC);
        expect(rows.map((r) => [r.jid, r.count])).toEqual([
            [BOB, 2],
            ['eve@example.org', 1],
        ]);
        expect(rows[0]!.last).toBeGreaterThanOrEqual(rows[0]!.first);
        expect(blocked.rows('other@x').map((r) => r.jid)).toEqual([BOB]);
        // Nothing is sent on anyone's behalf.
        expect(transport.sent).toEqual([]);
    });

    it('ignores a block for any reason but stranger', async () => {
        const { transport, blocked } = await setup();
        transport.event('message', 'Blocked', dropped({ reason: 'blocklist' }));
        transport.event('message', 'Blocked', dropped({ reason: '' }));
        expect(blocked.rows(ACC)).toEqual([]);
    });

    it('Dismiss drops the row until the sender writes again', async () => {
        const { transport, blocked } = await setup();
        transport.event('message', 'Blocked', dropped());
        transport.event('message', 'Blocked', dropped());
        blocked.dismiss(ACC, BOB);
        expect(blocked.rows(ACC)).toEqual([]);
        transport.event('message', 'Blocked', dropped());
        expect(blocked.rows(ACC).map((r) => [r.jid, r.count])).toEqual([[BOB, 1]]);
    });

    it('Add contact opens the add-contact sheet with the JID', async () => {
        const { transport, store, blocked } = await setup();
        const open = vi.spyOn(store.ui, 'open');
        transport.event('message', 'Blocked', dropped());
        blocked.addContact(ACC, BOB);
        expect(open).toHaveBeenCalledWith('add-contact', { acc: ACC, text: BOB });
    });

    it('settles once the sender is in the roster', async () => {
        const { transport, blocked } = await setup();
        transport.event('message', 'Blocked', dropped());
        transport.event('roster', 'Changed', { acc: ACC, action: 'remove', jid: BOB });
        expect(blocked.rows(ACC)).toHaveLength(1);
        transport.event('roster', 'Changed', { acc: ACC, action: 'add', jid: BOB });
        expect(blocked.rows(ACC)).toEqual([]);
    });
});

describe('<aim-blocked-strangers-card>', () => {
    async function mount() {
        const s = await setup();
        const el = document.createElement('aim-blocked-strangers-card');
        el.store = s.store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        return { ...s, el };
    }

    it('draws nothing until a stranger writes, then one row per sender', async () => {
        const { transport, el } = await mount();
        expect(el.shadowRoot!.querySelector('.row')).toBeNull();
        transport.event('message', 'Blocked', dropped());
        transport.event('message', 'Blocked', dropped());
        await el.updateComplete;
        const rows = el.shadowRoot!.querySelectorAll('.row');
        expect(rows).toHaveLength(1);
        expect(rows[0]!.getAttribute('data-jid')).toBe(BOB);
        expect(rows[0]!.querySelector('.name')!.textContent).toBe(`${BOB} wrote to you`);
        expect(rows[0]!.querySelector('.why')!.textContent).toBe('Messages from people not in your contacts are off');
        el.remove();
    });

    it('Add contact opens the sheet with the JID; Dismiss takes the row away', async () => {
        const { transport, store, el } = await mount();
        const open = vi.spyOn(store.ui, 'open').mockImplementation(() => {});
        transport.event('message', 'Blocked', dropped());
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.row .add')!.click();
        expect(open).toHaveBeenCalledWith('add-contact', { acc: ACC, text: BOB });
        el.shadowRoot!.querySelector<HTMLButtonElement>('.row .dismiss')!.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.row')).toBeNull();
        el.remove();
    });
});
