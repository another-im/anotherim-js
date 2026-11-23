// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataForm } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { AimDataForm } from '../src/views/data-form.js';
import '../src/views/backend-notice.js';
import '../src/views/contacts-sheet.js';
import type { AimContactsSheet } from '../src/views/contacts-sheet.js';
import '../src/views/join-room-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The last corners of the views1 area: the backend's error notice and its
 * dismissal, a multiple-choice form field ticked off and a form cancelled,
 * the Join room sheet forgetting its "Room" once the address stops being
 * one, and the contacts sheet reading a roster that changed while it read.
 */

const ACC = 'ann@another.im';

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('the backend’s error notice', () => {
    it('shows what the backend reported, and goes when tapped', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-backend-notice') as HTMLElement & { store: Store; updateComplete: Promise<unknown> };
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.hidden).toBe(true);
        transport.event('error', 'Failure', { message: 'The store could not be written' });
        await el.updateComplete;
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('button[role=alert]')!;
        expect(button.textContent!.trim()).toBe('The store could not be written');
        expect(el.hidden).toBe(false);
        button.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button')).toBeNull();
        expect(el.hidden).toBe(true);
    });
});

describe('a form', () => {
    const form: DataForm = {
        title: 'Notify me',
        fields: [
            {
                name: 'events',
                type: 'list-multi',
                label: 'Events',
                required: false,
                value: ['join', 'leave'],
                options: [
                    { label: 'Joins', value: 'join' },
                    { label: 'Leaves', value: 'leave' },
                    { label: 'Topic', value: 'topic' },
                ],
            },
        ],
    };

    it('takes a ticked choice off a multiple-choice field', async () => {
        const el = new AimDataForm();
        el.form = form;
        document.body.appendChild(el);
        await el.updateComplete;
        const boxes = [...el.shadowRoot!.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
        expect(boxes.map((b) => b.checked)).toEqual([true, true, false]);
        boxes[0]!.checked = false;
        boxes[0]!.dispatchEvent(new Event('change'));
        await el.updateComplete;
        boxes[2]!.checked = true;
        boxes[2]!.dispatchEvent(new Event('change'));
        expect(el.answers.events).toEqual(['leave', 'topic']);
    });

    it('says Cancel to whoever opened it', async () => {
        const el = new AimDataForm();
        el.form = form;
        document.body.appendChild(el);
        await el.updateComplete;
        const cancelled = vi.fn();
        document.body.addEventListener('cancel-form', cancelled);
        const cancel = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.actions button')].find((b) => b.textContent!.trim() === 'Cancel')!;
        cancel.click();
        expect(cancelled).toHaveBeenCalledOnce();
        document.body.removeEventListener('cancel-form', cancelled);
    });
});

describe('the Join room sheet', () => {
    it('drops the Room hint once the address is no longer one, and asks nothing for it', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-join-room-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const type = async (value: string) => {
            const input = root.querySelector<HTMLInputElement>('#join-room-jid')!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        transport.answer('search', 'services', [{ jid: 'conference.another.im', identities: [{ category: 'conference', type: 'text' }], features: ['http://jabber.org/protocol/muc'] }]);
        await vi.advanceTimersByTimeAsync(0);
        await type('pond@conference.another.im');
        await vi.advanceTimersByTimeAsync(350);
        transport.answer('disco', 'info', { identities: [{ category: 'conference', type: 'text' }], features: [] });
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(root.querySelector('.kind-hint')!.textContent).toBe('Room');
        const asked = transport.calls('disco', 'info').length;

        await type('pond@');
        await vi.advanceTimersByTimeAsync(350);
        await el.updateComplete;
        expect(root.querySelector('.kind-hint')!.textContent).toBe('');
        expect(transport.calls('disco', 'info')).toHaveLength(asked);
    });
});

describe('the contacts sheet', () => {
    it('reads the roster once more when it changed during a read, and not once per change', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-contacts-sheet') as AimContactsSheet;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(transport.calls('roster', 'get')).toHaveLength(1);
        // Two changes while the first read is out.
        transport.event('roster', 'Changed', { acc: ACC });
        transport.event('roster', 'Changed', { acc: ACC });
        transport.event('roster', 'Changed', { acc: 'other@example.net' });
        await flush();
        expect(transport.calls('roster', 'get')).toHaveLength(1);
        transport.answer('roster', 'get', [{ jid: 'reed@example.net', name: 'Reed', subscription: 'both', groups: [] }] as never);
        await flush();
        expect(transport.calls('roster', 'get')).toHaveLength(2);
        transport.answer('roster', 'get', [
            { jid: 'reed@example.net', name: 'Reed', subscription: 'both', groups: [] },
            { jid: 'mira@example.org', name: 'Mira', subscription: 'both', groups: [] },
        ] as never);
        await flush();
        await el.updateComplete;
        expect(transport.calls('roster', 'get')).toHaveLength(2);
        const text = el.shadowRoot!.textContent!;
        expect(text).toContain('Reed');
        expect(text).toContain('Mira');
    });
});
