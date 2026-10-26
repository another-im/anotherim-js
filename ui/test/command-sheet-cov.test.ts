// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Store } from '../src/state/store.js';
import type { AimCommandSheet } from '../src/views/command-sheet.js';
import '../src/views/command-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A command opened straight from a menu (`command-sheet.ts`), cancelled
 * part-way: the sheet says it was cancelled where the service said
 * nothing, and Back to the list fetches the list it never had. A service
 * with no commands says so, and Close closes.
 */

const ACC = 'ann@another.im';
const BOT = 'bot.example.net';

afterEach(() => {
    document.body.replaceChildren();
});

describe('a command cancelled part-way', () => {
    it('says Cancelled., and goes back to a list it fetches then', async () => {
        const { transport, backend } = await fakeBackend();
        const el = document.createElement('aim-command-sheet') as AimCommandSheet;
        el.store = { backend } as unknown as Store;
        el.acc = ACC;
        el.jid = BOT;
        el.node = 'restart';
        el.commandName = 'Restart';
        document.body.replaceChildren(el);
        await flush();
        const root = el.shadowRoot!;
        transport.answer('adhoc', 'execute', {
            status: 'executing',
            sessionid: 's1',
            node: 'restart',
            actions: ['complete'],
            form: { type: 'form', fields: [{ var: 'why', type: 'text-single', label: 'Why', required: false, value: [] }] },
        });
        await flush();
        await el.updateComplete;
        expect(el.adhoc!.state.status).toBe('executing');
        const dismiss = root.querySelector<HTMLButtonElement>('.dismiss')!;
        expect(dismiss.textContent!.trim()).toBe('Cancel');

        dismiss.click();
        expect(transport.calls('adhoc', 'execute').at(-1)![0]).toEqual({ acc: ACC, jid: BOT, node: 'restart', sessionid: 's1', action: 'cancel' });
        transport.answer('adhoc', 'execute', { status: 'canceled', node: 'restart' });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.note.caption')!.textContent).toBe('Cancelled.');
        expect(root.querySelector('.dismiss')!.textContent!.trim()).toBe('Close');

        // Opened on the command, the sheet has no list yet: Back asks for it.
        expect(transport.calls('adhoc', 'list')).toEqual([]);
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(transport.calls('adhoc', 'list').map(([a]) => a)).toEqual([{ acc: ACC, jid: BOT }]);
        expect(root.querySelector('.busy')!.textContent).toBe(`Asking ${BOT}…`);
        transport.answer('adhoc', 'list', [{ node: 'restart', name: 'Restart', jid: BOT }]);
        await flush();
        await el.updateComplete;
        expect([...root.querySelectorAll('.pick.command .l1')].map((n) => n.textContent)).toEqual(['Restart']);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe(BOT);
    });

    it('says a service offers nothing when its list is empty, and Close closes the sheet', async () => {
        const { transport, backend } = await fakeBackend();
        const el = document.createElement('aim-command-sheet') as AimCommandSheet;
        el.store = { backend } as unknown as Store;
        el.acc = ACC;
        el.jid = BOT;
        document.body.replaceChildren(el);
        await flush();
        transport.answer('adhoc', 'list', []);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.nothing')!.textContent).toBe('This service offers nothing to do.');
        let closed = 0;
        el.addEventListener('close', () => closed++);
        const dismiss = root.querySelector<HTMLButtonElement>('.dismiss')!;
        expect(dismiss.textContent!.trim()).toBe('Close');
        dismiss.click();
        expect(closed).toBe(1);
    });
});
