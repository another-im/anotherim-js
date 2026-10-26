// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import '../src/views/add-contact-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The Add contact sheet's rows the Find people tests leave: a phone number
 * being looked up at the telephone gateway, the gateway's refusal in its
 * place, a Matrix room alias offered to join, and Enter adding the one
 * address the text reached.
 */

const ACC = 'ann@another.im';

const MATRIX = {
    jid: 'matrix.x',
    name: 'Matrix',
    category: 'gateway',
    type: 'matrix',
    features: [],
    identities: [{ category: 'gateway', type: 'matrix', name: 'Matrix' }],
};
const SIP = {
    jid: 'sip.x',
    name: 'Telephone',
    category: 'gateway',
    type: 'sip',
    features: ['jabber:iq:gateway'],
    identities: [{ category: 'gateway', type: 'sip', name: 'Telephone' }],
};

async function sheet(services: unknown[]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const el = document.createElement('aim-add-contact-sheet');
    el.store = store;
    el.acc = ACC;
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('search', 'services', services as never);
    await flush();
    await el.updateComplete;
    const root = el.shadowRoot!;
    const type = async (text: string) => {
        const input = root.querySelector<HTMLInputElement>('#add-text')!;
        input.value = text;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };
    const redraw = async () => {
        await flush();
        await el.updateComplete;
    };
    return { transport, store, el, root, type, redraw };
}

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('a phone number at the telephone gateway', () => {
    it('says it is being looked up, then the gateway’s refusal in the row', async () => {
        const { transport, el, root, type } = await sheet([SIP]);
        // The gateway is asked once the typing pauses.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await type('+372 5550 1234');
        const busy = root.querySelector('.hit.busy')!;
        expect(busy.getAttribute('data-kind')).toBe('sip');
        expect(busy.querySelector('.l1')!.textContent).toBe('+372 5550 1234');
        expect(busy.querySelector('.l2')!.textContent).toBe('Looking up…');
        expect(busy.querySelector('.net')!.getAttribute('title')).toBe('sip');
        await vi.advanceTimersByTimeAsync(1000);
        transport.fail('gateway', 'translate', 'No such number');
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        const failed = root.querySelector('.hit.failed')!;
        expect(failed.querySelector('.l2.error')!.textContent).toBe('No such number');
        expect(failed.querySelector('button')).toBeNull();
    });
});

describe('a Matrix room alias', () => {
    it('is offered as a room to join, joined with the chat opened', async () => {
        const { transport, store, root, type } = await sheet([MATRIX]);
        await type('#tea:matrix.org');
        const hit = root.querySelector<HTMLElement>('.hit')!;
        expect(hit.dataset.jid).toBe('#tea%matrix.org@matrix.x');
        expect(hit.querySelector('.add')).toBeNull();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.sent = [];
        hit.querySelector<HTMLButtonElement>('.join-room')!.click();
        await flush();
        expect(transport.sent.map((f) => [f[0], f[1]])).toContainEqual(['bookmarks', 'item']);
        expect(transport.calls('roster', 'add')).toEqual([]);
        expect(open).toHaveBeenCalledWith('#tea%matrix.org@matrix.x', ACC);
    });
});

describe('Enter in the field', () => {
    it('adds the one address the text reached, and nothing while it reaches none', async () => {
        const { transport, store, root, type } = await sheet([]);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const form = root.querySelector('form.add-form')!;
        await type('just words');
        transport.sent = [];
        const nothing = new Event('submit', { cancelable: true });
        form.dispatchEvent(nothing);
        expect(nothing.defaultPrevented).toBe(true);
        expect(transport.sent).toEqual([]);

        await type('riho@another.im');
        form.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(transport.sent).toEqual([['roster', 'add', { acc: ACC, jid: 'riho@another.im' }]]);
        expect(open).toHaveBeenCalledWith('riho@another.im', ACC);
    });
});
