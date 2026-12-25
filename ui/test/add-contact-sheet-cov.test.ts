// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import '../src/views/add-contact-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The Add contact sheet's rows the other tests leave: a phone number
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
    it('asks for a username or a number only where a gateway could find one', async () => {
        const field = async (services: unknown[]) => (await sheet(services)).root.querySelector<HTMLInputElement>('#add-text')!.placeholder;
        expect(await field([{ jid: 'conference.x', name: 'Rooms', category: 'conference', type: 'text', features: [], identities: [] }])).toBe('Address');
        document.body.replaceChildren();
        expect(await field([SIP])).toBe('Address, @username or phone number');
    });

    it('says it is being looked up, then the gateway’s refusal in the row', async () => {
        const { transport, el, root, type } = await sheet([SIP]);
        // The gateway is asked once the typing pauses.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await type('+372 5550 1234');
        const busy = root.querySelector('.hit.busy')!;
        expect(busy.getAttribute('data-kind')).toBe('sip');
        expect(busy.querySelector('.l1')!.textContent).toBe('+372 5550 1234');
        expect(busy.querySelector('.l2')!.textContent).toBe('Telephone · Looking up…');
        expect(busy.querySelector('.net')!.getAttribute('title')).toBe('sip');
        await vi.advanceTimersByTimeAsync(1000);
        transport.fail('gateway', 'translate', 'No such number');
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        const failed = root.querySelector('.hit.failed')!;
        expect(failed.querySelector('.l2.error')!.textContent).toBe('Telephone · No such number');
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
        expect(open).toHaveBeenCalledWith('#tea%matrix.org@matrix.x?join', ACC);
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
        // Added once roster identify has said it is a person's address.
        await flush();
        expect(transport.calls('roster', 'add').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'riho@another.im' }]);
        expect(open).toHaveBeenCalledWith('riho@another.im', ACC);
    });

    it('sends the optional message with the request as its status line, trimmed', async () => {
        const { transport, store, root, type } = await sheet([]);
        vi.spyOn(store, 'openChat').mockResolvedValue();
        await type('riho@another.im');
        const note = root.querySelector<HTMLInputElement>('#add-note')!;
        expect(note.placeholder).toBe('Message (optional)');
        note.value = '  Hi, it is Ann from the meetup ';
        note.dispatchEvent(new Event('input'));
        transport.sent = [];
        root.querySelector('form.add-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(transport.calls('roster', 'add').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'riho@another.im', status: 'Hi, it is Ann from the meetup' }]);
    });
});

describe('someone who is a contact already (#59)', () => {
    const TELEGRAM = {
        jid: 'tg.x',
        name: 'Telegram',
        category: 'gateway',
        type: 'telegram',
        features: ['jabber:iq:gateway'],
        identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
    };
    const ROSTER = [
        { jid: 'pavel@another.im', subscription: 'both', approved: true, groups: [] },
        { jid: '100200300@tg.x', name: 'Lapacho', subscription: 'both', approved: true, groups: [] },
    ];

    it('offers Message, not Add, for an address in the roster, and opens the chat without adding', async () => {
        const { transport, store, el, root, type, redraw } = await sheet([]);
        transport.answer('roster', 'get', ROSTER as never);
        await redraw();
        await type('Pavel@Another.im');
        const hit = root.querySelector<HTMLElement>('.hit')!;
        expect(hit.classList.contains('known')).toBe(true);
        expect(hit.querySelector('.add')).toBeNull();
        expect(hit.querySelector('.message')!.textContent).toBe('Message');
        expect(hit.querySelector('.l2')!.textContent).toContain('In your contacts');
        const open = vi.spyOn(store, 'openChat').mockResolvedValue(undefined as never);
        const closed = vi.fn();
        el.addEventListener('close', closed);
        transport.sent = [];
        hit.querySelector<HTMLButtonElement>('.message')!.click();
        await redraw();
        expect(transport.calls('roster', 'add')).toEqual([]);
        expect(open).toHaveBeenCalledWith('pavel@another.im', ACC);
        expect(closed).toHaveBeenCalledOnce();
        // Someone else still gets Add.
        await type('mira@another.im');
        expect(root.querySelector('.hit .add')).not.toBeNull();
        expect(root.querySelector('.hit .message')).toBeNull();
    });

    it('offers Message for a Telegram @username the gateway answers with a contact\'s address; Enter opens it', async () => {
        const { transport, store, el, root, type, redraw } = await sheet([TELEGRAM]);
        transport.answer('roster', 'get', ROSTER as never);
        for (const asked of transport.calls('presence', 'get').filter(([a]) => a.jid === 'tg.x')) {
            transport.deliver(['result', asked[1]!, { show: '', status: 'linked', priority: 0, idle_since: 0, client: {} }]);
        }
        await redraw();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await type('@lapacho');
        await vi.advanceTimersByTimeAsync(1000);
        transport.answer('gateway', 'translate', '100200300@tg.x');
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        const hit = root.querySelector<HTMLElement>('.hit[data-kind=telegram]')!;
        expect(hit.querySelector('.message')).not.toBeNull();
        // By the name the contact list gives them.
        expect(hit.querySelector('.l1')!.textContent).toBe('Lapacho');
        expect(hit.querySelector('.l2')!.textContent).toBe('Telegram · In your contacts');
        const open = vi.spyOn(store, 'openChat').mockResolvedValue(undefined as never);
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.advanceTimersByTimeAsync(0);
        expect(transport.calls('roster', 'add')).toEqual([]);
        expect(open).toHaveBeenCalledWith('100200300@tg.x', ACC);
    });
});
