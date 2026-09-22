// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { AdhocCommand, actionLabel } from '../src/state/adhoc.js';
import { displayForm, formComplete, formValues, type WireForm } from '../src/state/forms.js';
import { PeopleSearch } from '../src/state/people.js';
import { Store } from '../src/state/store.js';
import '../src/views/find-people-sheet.js';
import '../src/views/command-sheet.js';
import type { AimDataForm } from '../src/views/data-form.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

const SEARCH_FORM: WireForm = {
    type: 'form',
    instructions: 'Search by name.',
    fields: [
        { var: 'FORM_TYPE', type: 'hidden', label: 'FORM_TYPE', required: false, value: ['jabber:iq:search'] },
        { type: 'fixed', label: '', required: false, value: ['Listed people only.'] },
        { var: 'fn', type: 'text-single', label: 'Full Name', required: false, value: [] },
        { var: 'tags', type: 'list-multi', label: 'Tags', required: false, value: ['a'], options: [{ label: 'A', value: 'a' }] },
    ],
};

const SERVICES = [
    { jid: 'conference.x', name: 'Rooms', category: 'conference', type: 'text', features: [] },
    { jid: 'vjud.x', name: 'People', category: 'directory', type: 'user', features: ['jabber:iq:search'] },
    { jid: 'tg.x', name: 'Telegram', category: 'gateway', type: 'telegram', features: ['http://jabber.org/protocol/commands'] },
];

describe('forms', () => {
    it('draws what FormRows draws: no hidden fields, var as the name, fixed text numbered', () => {
        const { form } = displayForm(SEARCH_FORM);
        expect(form!.instructions).toBe('Search by name.');
        expect(form!.fields.map((f) => [f.name, f.type])).toEqual([
            ['_fixed1', 'fixed'],
            ['fn', 'text-single'],
            ['tags', 'list-multi'],
        ]);
    });

    it('turns a stage\'s media, keyed by var, into data URLs keyed by cid', () => {
        const { media } = displayForm(
            { fields: [{ var: 'qr', type: 'fixed', value: [], media: { cid: 'c1', type: 'image/png' } }] },
            { qr: { type: '', data: 'AAAA' } },
        );
        expect(media).toEqual({ c1: 'data:image/png;base64,AAAA' });
    });

    it('answers single fields with a string and multi ones with a list, leaving fixed and hidden out', () => {
        expect(formValues(SEARCH_FORM, { fn: ['Kadri'], tags: ['a', 'b'], _fixed1: ['x'] })).toEqual({
            fn: 'Kadri',
            tags: ['a', 'b'],
        });
        expect(formValues(SEARCH_FORM, {})).toEqual({ fn: '', tags: ['a'] });
    });

    it('calls a form complete when every required field is answered', () => {
        const wire: WireForm = { fields: [{ var: 'p', type: 'text-single', required: true, value: [] }] };
        expect(formComplete(wire, {})).toBe(false);
        expect(formComplete(wire, { p: ['1'] })).toBe(true);
        expect(formComplete({ fields: [] }, {})).toBe(false);
    });
});

describe('PeopleSearch', () => {
    async function setup() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const people = new PeopleSearch(store, ACC);
        return { transport, store, people };
    }

    it('lists services, picks the first directory, and asks for its form', async () => {
        const { transport, people } = await setup();
        people.refreshServices();
        expect(transport.sent).toEqual([['search', 'services', { acc: ACC }, expect.any(Number)]]);
        transport.answer('search', 'services', SERVICES as never);
        await flush();
        expect(people.directories.map((d) => d.jid)).toEqual(['vjud.x']);
        expect(people.gateways.map((g) => g.jid)).toEqual(['tg.x']);
        expect(transport.calls('search', 'form')[0]![0]).toEqual({ acc: ACC, service: 'vjud.x' });
        transport.answer('search', 'form', SEARCH_FORM as never);
        await flush();
        expect(people.state.form).toEqual(SEARCH_FORM);
        expect(people.state.busy).toBe(false);
    });

    it('hears search <Services> for its account, and re-reads on connect', async () => {
        const { transport, store, people } = await setup();
        // The connected hooks run from the store's own wiring.
        void store.begin();
        transport.event('search', 'Services', { acc: 'other@x', services: SERVICES as never });
        expect(people.state.servicesKnown).toBe(false);
        transport.event('search', 'Services', { acc: ACC, services: [] });
        expect(people.state.servicesKnown).toBe(true);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('search', 'services')).toHaveLength(1);
        people.dispose();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('search', 'services')).toHaveLength(1);
    });

    it('submits the form as received with the answers, and names each hit', async () => {
        const { transport, people } = await setup();
        transport.event('search', 'Services', { acc: ACC, services: SERVICES as never });
        transport.answer('search', 'form', SEARCH_FORM as never);
        await flush();
        people.search({ fn: ['Ka'] });
        people.search({ fn: ['Ka'] });
        expect(transport.calls('search', 'submit')).toHaveLength(1);
        expect(transport.calls('search', 'submit')[0]![0]).toEqual({
            acc: ACC,
            service: 'vjud.x',
            form: SEARCH_FORM as unknown as JsonValue,
            values: { fn: 'Ka', tags: ['a'] },
        });
        transport.answer('search', 'submit', {
            reported: [],
            rows: [
                { jid: 'a@x', fields: { fn: 'Kadri Tamm', nick: 'k' } },
                { jid: 'b@x', fields: { first: 'Mirjam', last: 'Kask' } },
                { jid: 'c@x', fields: {} },
            ],
        });
        await flush();
        expect(people.state.results.map((r) => [r.jid, r.name])).toEqual([
            ['a@x', 'Kadri Tamm'],
            ['b@x', 'Mirjam Kask'],
            ['c@x', ''],
        ]);
        expect(people.state.searched).toBe(true);
    });

    it('shows the directory\'s refusal', async () => {
        const { transport, people } = await setup();
        people.selectService('vjud.x');
        transport.fail('search', 'form', 'The directory did not answer');
        await flush();
        expect(people.state.error).toBe('The directory did not answer');
    });
});

describe('AdhocCommand', () => {
    const STAGE1 = {
        status: 'executing',
        sessionid: 's1',
        node: 'link',
        actions: ['next'],
        default: 'next',
        notes: [],
        form: { type: 'form', fields: [{ var: 'phone', type: 'text-single', required: true, value: [] }] },
        media: {},
    };

    it('lists, then runs a command through its stages with session, action and answers', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, 'tg.x');
        cmd.listCommands();
        expect(transport.sent[0]).toEqual(['adhoc', 'list', { acc: ACC, jid: 'tg.x' }, expect.any(Number)]);
        transport.answer('adhoc', 'list', [{ node: 'link', name: 'Link' }, { node: 'x' }]);
        await flush();
        expect(cmd.state.commands).toEqual([
            { node: 'link', name: 'Link' },
            { node: 'x', name: 'x' },
        ]);

        cmd.start('link');
        expect(transport.calls('adhoc', 'execute')[0]![0]).toEqual({ acc: ACC, jid: 'tg.x', node: 'link' });
        transport.answer('adhoc', 'execute', STAGE1 as never);
        await flush();
        expect(cmd.state).toMatchObject({ status: 'executing', actions: ['next'], defaultAction: 'next' });

        cmd.act('next', { phone: ['+3725550100'] });
        expect(transport.calls('adhoc', 'execute')[1]![0]).toEqual({
            acc: ACC,
            jid: 'tg.x',
            node: 'link',
            sessionid: 's1',
            action: 'next',
            form: STAGE1.form as unknown as JsonValue,
            values: { phone: '+3725550100' },
        });
        transport.answer('adhoc', 'execute', {
            status: 'completed',
            sessionid: 's1',
            node: 'link',
            actions: [],
            notes: [{ type: 'info', body: 'Linked.' }],
            form: '',
            media: {},
        });
        await flush();
        expect(cmd.state).toMatchObject({ status: 'completed', notes: [{ type: 'info', body: 'Linked.' }], form: null });
        // Nothing left to cancel once it has completed.
        transport.sent = [];
        cmd.dispose();
        expect(transport.sent).toEqual([]);
    });

    it('cancels a session left executing: as a request from the sheet, as a notify when it goes', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, 'tg.x');
        cmd.start('link');
        transport.answer('adhoc', 'execute', STAGE1 as never);
        await flush();
        cmd.cancel();
        expect(transport.calls('adhoc', 'execute')[1]).toEqual([
            { acc: ACC, jid: 'tg.x', node: 'link', sessionid: 's1', action: 'cancel' },
            expect.any(Number),
        ]);
        transport.answer('adhoc', 'execute', STAGE1 as never);
        await flush();
        transport.sent = [];
        cmd.dispose();
        expect(transport.sent).toEqual([
            ['adhoc', 'execute', { acc: ACC, jid: 'tg.x', node: 'link', sessionid: 's1', action: 'cancel' }],
        ]);
    });

    it('fails the stage on an error reply', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, 'tg.x');
        cmd.start('link');
        transport.fail('adhoc', 'execute', 'The command failed');
        await flush();
        expect(cmd.state).toMatchObject({ status: 'failed', error: 'The command failed', busy: false });
    });

    it('labels the actions the way CommandSheet.qml does', () => {
        expect(['next', 'prev', 'complete', 'execute', 'other'].map(actionLabel)).toEqual([
            'Next',
            'Back',
            'Finish',
            'Run',
            'other',
        ]);
    });
});

describe('<aim-find-people-sheet>', () => {
    it('draws the directory form, the hits, and the ways in; a hit opens the chat', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-find-people-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('search', 'services', SERVICES as never);
        await flush();
        transport.answer('search', 'form', SEARCH_FORM as never);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const form = root.querySelector<AimDataForm>('aim-data-form')!;
        expect(form.form!.fields.map((f) => f.name)).toEqual(['_fixed1', 'fn', 'tags']);
        const gw = root.querySelector('.gateway .l1')!;
        expect(gw.textContent).toBe('Telegram: link your account…');

        await form.updateComplete;
        const fn = form.shadowRoot!.querySelector<HTMLInputElement>('#f-fn')!;
        fn.value = 'Ka';
        fn.dispatchEvent(new Event('input'));
        root.querySelector<HTMLButtonElement>('.search')!.click();
        expect(transport.calls('search', 'submit')[0]![0].values).toEqual({ fn: 'Ka', tags: ['a'] });
        transport.answer('search', 'submit', { reported: [], rows: [{ jid: 'kadri@x', fields: { fn: 'Kadri' } }] });
        await flush();
        await el.updateComplete;
        // The answers survive the re-render the result caused.
        expect(form.answers.fn).toEqual(['Ka']);

        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.sent = [];
        root.querySelector<HTMLButtonElement>('.person')!.click();
        expect(transport.sent).toEqual([['roster', 'add', { acc: ACC, jid: 'kadri@x', name: 'Kadri' }]]);
        expect(open).toHaveBeenCalledWith('kadri@x');
        el.remove();
    });

    it('hands a gateway to the command sheet, and says when there is no directory', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-find-people-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        transport.answer('search', 'services', [SERVICES[2]] as never);
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.no-directory')).toBeTruthy();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.gateway')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'tg.x', name: 'Telegram' } });
        el.remove();
    });
});

describe('<aim-command-sheet>', () => {
    it('lists commands, runs one, draws its stage and buttons, and cancels on close', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-command-sheet');
        el.store = store;
        el.acc = ACC;
        el.jid = 'tg.x';
        el.name = 'Telegram';
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('adhoc', 'list', [{ node: 'link', name: 'Link a Telegram account' }]);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.command')!.click();
        transport.answer('adhoc', 'execute', {
            status: 'executing',
            sessionid: 's1',
            node: 'link',
            actions: ['prev', 'complete'],
            default: 'complete',
            notes: [{ type: 'error', body: 'Wrong code.' }],
            form: { fields: [{ var: 'code', type: 'text-single', label: 'Code', required: true, value: [] }] },
            media: {},
        });
        await flush();
        await el.updateComplete;
        expect([...root.querySelectorAll<HTMLButtonElement>('.action')].map((b) => b.textContent!.trim())).toEqual([
            'Back',
            'Finish',
        ]);
        expect(root.querySelector('.note--error')!.textContent).toBe('Wrong code.');
        expect(root.querySelector('.dismiss')!.textContent!.trim()).toBe('Cancel');

        // Finishing wants the code; Back does not.
        root.querySelector<HTMLButtonElement>('[data-action=complete]')!.click();
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toContain('required');
        expect(transport.calls('adhoc', 'execute')).toHaveLength(1);
        root.querySelector<HTMLButtonElement>('[data-action=prev]')!.click();
        expect(transport.calls('adhoc', 'execute')[1]![0].action).toBe('prev');
        await flush();

        transport.sent = [];
        el.remove();
        expect(transport.sent).toEqual([
            ['adhoc', 'execute', { acc: ACC, jid: 'tg.x', node: 'link', sessionid: 's1', action: 'cancel' }],
        ]);
    });
});
