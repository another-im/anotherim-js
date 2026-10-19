// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { AdhocCommand, actionLabel, conditionOf } from '../src/state/adhoc.js';
import { displayForm, formComplete, formValues, type WireForm } from '../src/state/forms.js';
import { AddressResolver, atName, gateways, localResolution, resolutionText } from '../src/state/gateways.js';
import { PeopleSearch } from '../src/state/people.js';
import { Store } from '../src/state/store.js';
import '../src/views/find-people-sheet.js';
import '../src/views/gateway-lookup-sheet.js';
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

const COMMANDS = 'http://jabber.org/protocol/commands';

const SERVICES = [
    { jid: 'conference.x', name: 'Rooms', category: 'conference', type: 'text', features: [] },
    { jid: 'vjud.x', name: 'People', category: 'directory', type: 'user', features: ['jabber:iq:search'] },
    { jid: 'tg.x', name: 'Telegram', category: 'gateway', type: 'telegram', features: [COMMANDS] },
];

/** The three gateway kinds as the contract lists them, identities and all. */
const GATEWAYS = [
    {
        jid: 'tg.x',
        name: 'Telegram',
        category: 'gateway',
        type: 'telegram',
        features: [COMMANDS],
        identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
    },
    {
        // mod_matrix_gw: a room service first, the gateway identity second.
        jid: 'matrix.x',
        name: 'Matrix',
        category: 'gateway',
        type: 'matrix',
        features: ['http://jabber.org/protocol/disco#info'],
        identities: [
            { category: 'conference', type: 'text', name: 'Matrix rooms' },
            { category: 'gateway', type: 'matrix', name: 'Matrix' },
        ],
    },
    {
        jid: 'sip.x',
        name: 'Telephone',
        category: 'gateway',
        type: 'sip',
        features: ['urn:xmpp:jingle:1'],
        identities: [{ category: 'gateway', type: 'sip', name: 'Telephone' }],
    },
];

const PRESENCE = (status: string, show = '') => ({ show, status, priority: 0, idle_since: 0, client: {} });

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

    it('counts a required boolean only when ticked, as the form itself does', () => {
        const wire: WireForm = { fields: [{ var: 'tos', type: 'boolean', required: true, value: ['0'] }] };
        expect(formComplete(wire, {})).toBe(false);
        expect(formComplete(wire, { tos: ['0'] })).toBe(false);
        expect(formComplete(wire, { tos: ['1'] })).toBe(true);
        expect(formComplete(wire, { tos: ['true'] })).toBe(true);
    });

    it('carries a result table and its type through, and calls a result complete', () => {
        const wire: WireForm = {
            type: 'result',
            fields: [{ var: 'FORM_TYPE', type: 'hidden', value: ['x'] }],
            reported: [{ var: 'jid', type: 'jid-single', label: 'Jabber ID' }, { var: 'n' }],
            items: [[{ var: 'jid', value: ['a@x'] }, { var: 'n', value: ['1', '2'] }]],
        };
        const { form } = displayForm(wire);
        expect(form!.type).toBe('result');
        expect(form!.fields).toEqual([]);
        expect(form!.reported).toEqual([{ var: 'jid', type: 'jid-single', label: 'Jabber ID' }, { var: 'n' }]);
        expect(form!.items).toEqual([[{ var: 'jid', values: ['a@x'] }, { var: 'n', values: ['1', '2'] }]]);
        expect(formComplete(wire, {})).toBe(true);
    });

    it('carries desc, and finds a var-less fixed field\'s image by its cid', () => {
        const { form, media } = displayForm(
            {
                fields: [
                    { var: 'p', type: 'text-single', desc: 'Six or more', value: [] },
                    { type: 'fixed', label: 'QR code', value: ['Scan'], media: { cid: 'c1', type: 'image/png' } },
                ],
            },
            { c1: { type: 'image/png', data: 'BBBB' } },
        );
        expect(form!.fields[0]!.desc).toBe('Six or more');
        expect(form!.fields[1]!.label).toBe('QR code');
        expect(media).toEqual({ c1: 'data:image/png;base64,BBBB' });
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
        // Opened by the user: the domain is walked again, for a gateway that came up since login (#5).
        people.refreshServices();
        expect(transport.sent).toEqual([['search', 'services', { acc: ACC, refresh: 1 }, expect.any(Number)]]);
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
        // On connect tacky walks by itself: the cached list is asked for, not another walk.
        expect(transport.calls('search', 'services')).toEqual([[{ acc: ACC }, expect.any(Number)]]);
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

describe('gateways', () => {
    it('classifies by identities, falls back to category and type, and reads each gateway\'s presence', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const people = new PeopleSearch(store, ACC);
        transport.event('search', 'Services', { acc: ACC, services: [SERVICES[0], ...GATEWAYS] as never });
        expect(people.gateways.map((g) => [g.jid, g.kind, g.name, g.commands])).toEqual([
            ['tg.x', 'telegram', 'Telegram', true],
            ['matrix.x', 'matrix', 'Matrix', false],
            ['sip.x', 'sip', 'Telephone', false],
        ]);
        // No identities on the wire: the old row shape still classifies.
        transport.event('search', 'Services', { acc: ACC, services: SERVICES as never });
        expect(people.gateways.map((g) => g.kind)).toEqual(['telegram']);
        // Each gateway's presence was read once it appeared.
        expect(transport.calls('presence', 'get').map(([a]) => a.jid)).toEqual(['tg.x', 'matrix.x', 'sip.x']);
        transport.deliver(['result', transport.calls('presence', 'get')[0]![1]!, PRESENCE('locked: unlock with your passphrase', 'away')]);
        await flush();
        expect(people.gateways[0]!.status).toBe('locked: unlock with your passphrase');
        // A presence change re-reads it.
        transport.event('presence', 'Changed', { acc: ACC, jid: 'tg.x' });
        expect(transport.calls('presence', 'get')).toHaveLength(4);
        transport.answer('presence', 'get', PRESENCE('linked'));
        await flush();
        expect(gateways(store).find(ACC, 'TG.X')!.status).toBe('linked');
        expect(gateways(store).ofPeer(ACC, 'alice%matrix.org@matrix.x')).toBeUndefined();
        transport.event('search', 'Services', { acc: ACC, services: GATEWAYS as never });
        expect(gateways(store).ofPeer(ACC, 'alice%matrix.org@matrix.x')!.kind).toBe('matrix');
        people.dispose();
    });

    it('resolves a bare JID locally and asks tacky about everything else, debounced', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const r = new AddressResolver(store, ACC);
        r.set('  Alice@Example.org ');
        expect(r.state.resolution).toMatchObject({ kind: 'xmpp', jid: 'alice@example.org', ok: true });
        expect(r.ready()!.jid).toBe('alice@example.org');
        expect(transport.sent).toEqual([]);
        r.set('+372 5550 0002');
        expect(r.state.resolution).toBeNull();
        expect(r.ready()).toBeNull();
        expect(r.state.busy).toBe(true);
        expect(transport.sent).toEqual([]);
        await new Promise((done) => setTimeout(done, 300));
        expect(transport.calls('gateway', 'resolve')).toEqual([[{ acc: ACC, address: '+372 5550 0002' }, expect.any(Number)]]);
        transport.answer('gateway', 'resolve', {
            kind: 'sip',
            jid: '+37255500002@sip.x',
            gateway: 'sip.x',
            label: '+372 5550 0002 by telephone',
            ok: true,
            error: '',
        });
        await flush();
        expect(r.state.busy).toBe(false);
        expect(resolutionText(r.state.resolution)).toBe('+372 5550 0002 by telephone via sip.x');
        expect(await r.resolve()).toBe(r.state.resolution);
        expect(transport.calls('gateway', 'resolve')).toHaveLength(1);

        // Submit before the debounce fired: asked at once.
        r.set('+372 5550 0001');
        const p = r.resolve();
        expect(transport.calls('gateway', 'resolve')).toHaveLength(2);
        transport.answer('gateway', 'resolve', { kind: 'sip', jid: '', gateway: '', label: '', ok: 0, error: 'no-gateway' });
        expect(resolutionText(await p)).toBe('No Telephone gateway on this server.');
        expect(resolutionText({ kind: 'telegram', jid: '', gateway: '', label: '', ok: false, error: 'lookup-unsupported' })).toContain(
            'phone number',
        );
        expect(localResolution('+37255500001')).toBeNull();
        expect(localResolution('#room:server')).toBeNull();
        r.dispose();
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
            { node: 'link', name: 'Link', jid: 'tg.x' },
            { node: 'x', name: 'x', jid: 'tg.x' },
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

    it('fails the stage on an error reply, names the condition, and clears the session', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, 'tg.x');
        cmd.start('link');
        transport.fail('adhoc', 'execute', 'The command failed');
        await flush();
        expect(cmd.state).toMatchObject({ status: 'failed', error: 'The command failed', condition: '', busy: false, actions: [] });

        cmd.start('link');
        transport.answer('adhoc', 'execute', STAGE1 as never);
        await flush();
        cmd.act('next', { phone: ['1'] });
        transport.fail('adhoc', 'execute', 'The session is not known (bad-sessionid)');
        await flush();
        expect(cmd.state).toMatchObject({ status: 'failed', condition: 'bad-sessionid' });
        // Nothing left to cancel: the session died with the error.
        transport.sent = [];
        cmd.dispose();
        expect(transport.sent).toEqual([]);
        expect(conditionOf('session-expired')).toBe('session-expired');
        expect(conditionOf('Wrong code.')).toBe('');
    });

    it('offers Run for a stage without actions, then completes on execute', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, 'x.x');
        cmd.start('ping');
        transport.answer('adhoc', 'execute', { ...STAGE1, node: 'ping', actions: [], default: '', form: '' } as never);
        await flush();
        expect(cmd.state).toMatchObject({ status: 'executing', actions: ['execute'], defaultAction: 'execute', form: null });
        cmd.act('execute');
        expect(transport.calls('adhoc', 'execute')[1]![0]).toEqual({ acc: ACC, jid: 'x.x', node: 'ping', sessionid: 's1', action: 'execute' });
    });

    it('keeps a completed stage\'s result table, and goes back to the list on reset', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, 'x.x');
        cmd.listCommands();
        transport.answer('adhoc', 'list', [{ node: 'users', name: 'Users' }]);
        await flush();
        cmd.start('users');
        const result = {
            type: 'result',
            fields: [],
            reported: [{ var: 'jid', label: 'Jabber ID' }],
            items: [[{ var: 'jid', value: ['a@x'] }]],
        };
        transport.answer('adhoc', 'execute', { status: 'completed', sessionid: 's2', node: 'users', actions: [], notes: [], form: result, media: {} });
        await flush();
        expect(cmd.state.status).toBe('completed');
        expect(cmd.state.form).toEqual(result);
        cmd.reset();
        expect(cmd.state).toMatchObject({ status: 'idle', node: '', form: null, commands: [{ node: 'users', name: 'Users', jid: 'x.x' }] });
    });

    it('runs a command at the item\'s own JID when the list gave one', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, 'pavel@x');
        cmd.listCommands();
        transport.answer('adhoc', 'list', [{ node: 'status', name: 'Status', jid: 'pavel@x/desk' }]);
        await flush();
        cmd.start('status');
        expect(transport.calls('adhoc', 'execute')[0]![0]).toEqual({ acc: ACC, jid: 'pavel@x/desk', node: 'status' });
        transport.answer('adhoc', 'execute', { ...STAGE1, node: 'status' } as never);
        await flush();
        cmd.cancel();
        expect(transport.calls('adhoc', 'execute')[1]![0].jid).toBe('pavel@x/desk');
    });

    it('queues a cancel asked while a request is out, and sends it when the reply lands', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, 'tg.x');
        cmd.start('link');
        cmd.cancel();
        cmd.cancel();
        expect(transport.calls('adhoc', 'execute')).toHaveLength(1);
        transport.answer('adhoc', 'execute', STAGE1 as never);
        await flush();
        expect(transport.calls('adhoc', 'execute')[1]).toEqual([
            { acc: ACC, jid: 'tg.x', node: 'link', sessionid: 's1', action: 'cancel' },
            expect.any(Number),
        ]);
        expect(transport.calls('adhoc', 'execute')).toHaveLength(2);

        // A reply that already completed leaves nothing to cancel.
        const done = new AdhocCommand(backend, ACC, 'tg.x');
        transport.sent = [];
        done.start('link');
        done.cancel();
        transport.answer('adhoc', 'execute', { status: 'completed', sessionid: 's3', node: 'link', actions: [], notes: [], form: '', media: {} });
        await flush();
        expect(transport.calls('adhoc', 'execute')).toHaveLength(1);
        expect(done.state.status).toBe('idle');

        // Closed with a request out: the notify goes once the session is known.
        const gone = new AdhocCommand(backend, ACC, 'tg.x');
        transport.sent = [];
        gone.start('link');
        gone.dispose();
        expect(transport.sent).toHaveLength(1);
        transport.answer('adhoc', 'execute', { ...STAGE1, sessionid: 's4' } as never);
        await flush();
        expect(transport.sent[1]).toEqual(['adhoc', 'execute', { acc: ACC, jid: 'tg.x', node: 'link', sessionid: 's4', action: 'cancel' }]);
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
        // A server with a directory: the intro, the form, no word about a missing one.
        expect(root.querySelector('.intro')!.textContent).toContain('people directory');
        expect(root.querySelector('.no-directory')).toBeNull();
        const gw = root.querySelector('.gateway .l1')!;
        expect(gw.textContent).toBe('Telegram…');
        expect(root.querySelector('.gateway [data-icon]')!.getAttribute('data-icon')).toBe('telegram');
        expect(root.querySelector('.gateway .status')!.textContent).toBe('tg.x');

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
        expect(open).toHaveBeenCalledWith('kadri@x', ACC);
        el.remove();
    });

    it('lists a gateway that came online after login once the walk it asked for reports it (#5)', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-find-people-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(transport.calls('search', 'services')).toEqual([[{ acc: ACC, refresh: 1 }, expect.any(Number)]]);
        // The request answers the list tacky had at login: the directory alone.
        transport.answer('search', 'services', [SERVICES[1]] as never);
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.gateway')).toBeNull();
        // The walk's own answer brings the gateway that connected since.
        transport.event('search', 'Services', { acc: ACC, services: SERVICES as never });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.gateway .l1')!.textContent).toBe('Telegram…');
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
        // another.im lists no directory: one dim line says so, no form, and the ways in lead.
        expect(el.shadowRoot!.querySelector('.no-directory')!.textContent!.trim()).toBe('another.im has no people directory.');
        expect(el.shadowRoot!.querySelector('aim-data-form')).toBeNull();
        expect(el.shadowRoot!.querySelector('.rule')).toBeNull();
        expect([...el.shadowRoot!.querySelectorAll('.ways .pick')].map((b) => b.classList[1])).toEqual(['gateway', 'invite', 'transports']);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.gateway')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'tg.x', name: 'Telegram' } });
        el.remove();
    });

    it('draws each gateway by network with its status, and sends each where it leads', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-find-people-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        transport.answer('search', 'services', GATEWAYS as never);
        await flush();
        // The Telegram gateway says it is locked; the others say nothing.
        transport.deliver(['result', transport.calls('presence', 'get')[0]![1]!, PRESENCE('locked: unlock with your passphrase', 'away')]);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const rows = [...root.querySelectorAll<HTMLElement>('.gateway')];
        expect(rows.map((r) => r.dataset.kind)).toEqual(['telegram', 'matrix', 'sip']);
        expect(rows.map((r) => r.querySelector('[data-icon]')!.getAttribute('data-icon'))).toEqual(['telegram', 'matrix', 'sip']);
        expect(rows.map((r) => r.querySelector('.l1')!.textContent)).toEqual(['Telegram…', 'Add a contact on Matrix…', 'Telephone…']);
        expect(rows[0]!.querySelector('.status')!.textContent).toBe('locked: unlock with your passphrase');
        // Matrix advertises nothing, but its IDs are translated here: a lookup, whatever its presence.
        expect(rows.map((r) => r.dataset.way)).toEqual(['commands', 'lookup', 'address']);
        expect(rows[1]!.querySelector('.status')!.textContent).toBe('matrix.x');
        // Neither commands, a lookup nor a search: reached by address, and nothing to press -- no New chat.
        expect(rows[2]!.querySelector('.status')!.textContent).toBe('Reached by address');
        expect(rows[2]!.tagName).toBe('DIV');
        expect(root.querySelector('.new-chat')).toBeNull();
        expect(root.textContent).not.toContain('New chat…');

        // Locked: an Unlock beside the row runs the unlock command.
        root.querySelector<HTMLButtonElement>('.unlock')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'tg.x', node: 'unlock' } });
        // The Matrix row opens the lookup.
        rows[1]!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({
            kind: 'gateway-lookup',
            props: { acc: ACC, jid: 'matrix.x', name: 'Matrix', kind: 'matrix' },
        });
        const open = store.ui.state.sheets.length;
        rows[2]!.click();
        expect(store.ui.state.sheets).toHaveLength(open);
        root.querySelector<HTMLButtonElement>('.transports')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'transports', props: { acc: ACC } });

        // Unlocked: the Unlock goes, the status follows.
        transport.event('presence', 'Changed', { acc: ACC, jid: 'tg.x' });
        transport.answer('presence', 'get', PRESENCE('linked'));
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.unlock')).toBeNull();
        expect(root.querySelector('.gateway .status')!.textContent).toBe('linked');
        el.remove();
    });
});

describe('gateway search (XEP-0055 on the gateway)', () => {
    const SEARCHABLE = [
        { ...GATEWAYS[0]!, features: [COMMANDS, 'jabber:iq:search'] },
        GATEWAYS[1]!,
    ];

    it('searches a gateway that answers jabber:iq:search with its own form, and a hit opens the chat', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-find-people-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        transport.answer('search', 'services', SEARCHABLE as never);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.gateway[data-jid="tg.x"] .l1')!.textContent).toBe('Find people on Telegram…');
        // The gateway is a directory too, so nothing was picked for it yet... the
        // first directory is; then the gateway row picks the gateway.
        expect(transport.calls('search', 'form').map(([a]) => a.service)).toEqual(['tg.x']);
        transport.answer('search', 'form', {
            type: 'form',
            fields: [{ var: 'username', type: 'text-single', label: 'Telegram username', required: true, value: [] }],
        });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.gateway[data-jid="tg.x"]')!.getAttribute('aria-current')).toBe('true');
        const form = root.querySelector('aim-data-form')!;
        await form.updateComplete;
        const input = form.shadowRoot!.querySelector<HTMLInputElement>('input[name=username]')!;
        input.value = '@alice_example';
        input.dispatchEvent(new Event('input'));
        root.querySelector<HTMLButtonElement>('.search')!.click();
        const submit = transport.calls('search', 'submit').at(-1)![0];
        expect(submit.service).toBe('tg.x');
        expect((submit.values as Record<string, string>).username).toBe('@alice_example');
        transport.answer('search', 'submit', {
            reported: [['jid', 'Jabber ID'], ['name', 'Name']],
            rows: [{ jid: '100200300@tg.x', fields: { jid: '100200300@tg.x', name: 'Alice Example' } }],
        });
        await flush();
        await el.updateComplete;
        const hit = root.querySelector<HTMLButtonElement>('.person')!;
        expect(hit.querySelector('.l1')!.textContent).toBe('Alice Example');
        expect(hit.querySelector('.l2')!.textContent).toBe('100200300@tg.x');
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        hit.click();
        expect(open).toHaveBeenCalledWith('100200300@tg.x', ACC);
        el.remove();
    });

    it('opened for a service (from Transports), searches that one and not the first directory', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-find-people-sheet');
        el.store = store;
        el.acc = ACC;
        el.service = 'tg.x';
        document.body.appendChild(el);
        transport.answer('search', 'services', [SERVICES[1], ...SEARCHABLE] as never);
        await flush();
        await el.updateComplete;
        expect(transport.calls('search', 'form').map(([a]) => a.service)).toEqual(['tg.x']);
        // Both are offered as directories, the gateway selected.
        const picked = el.shadowRoot!.querySelector<HTMLSelectElement>('#directory')!;
        expect([...picked.options].map((o) => o.value)).toEqual(['vjud.x', 'tg.x']);
        expect(picked.value).toBe('tg.x');
        el.remove();
    });
});

describe('gateway lookup (XEP-0100 jabber:iq:gateway)', () => {
    const TRANSLATING = { ...GATEWAYS[0]!, features: [COMMANDS, 'jabber:iq:gateway'] };

    it('resolves @name through a linked Telegram gateway that translates, with the gateway\'s words on a refusal', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        // The directory hears the services once something has it (the sheets do); here, the test.
        gateways(store);
        transport.event('search', 'Services', { acc: ACC, services: [TRANSLATING, GATEWAYS[2]] as never });
        transport.deliver(['result', transport.calls('presence', 'get')[0]![1]!, PRESENCE('linked')]);
        await flush();
        const r = new AddressResolver(store, ACC);
        r.set('@alice_example');
        // Asked after a pause, since the gateway asks its network; submit asks at once.
        expect(r.state.busy).toBe(true);
        expect(transport.calls('gateway', 'translate')).toHaveLength(0);
        const p = r.resolve();
        expect(transport.calls('gateway', 'translate')).toEqual([[{ acc: ACC, jid: 'tg.x', address: 'alice_example' }, expect.any(Number)]]);
        expect(transport.calls('gateway', 'resolve')).toHaveLength(0);
        transport.answer('gateway', 'translate', '100200300@tg.x');
        const got = await p;
        expect(got).toMatchObject({ kind: 'telegram', jid: '100200300@tg.x', gateway: 'tg.x', ok: true, error: '' });
        expect(resolutionText(got)).toBe('@alice_example on Telegram via tg.x');
        expect(r.ready()).toBe(got);
        // Refused: the gateway's words are the verdict, and there is nothing to start.
        r.set('@nobody_here');
        const q = r.resolve();
        transport.fail('gateway', 'translate', 'No Telegram user @nobody_here (item-not-found)');
        const bad = await q;
        expect(bad).toMatchObject({ kind: 'telegram', jid: '', gateway: 'tg.x', ok: false });
        expect(resolutionText(bad)).toBe('No Telegram user @nobody_here (item-not-found)');
        expect(r.state).toMatchObject({ resolution: bad, busy: false, error: '' });
        expect(r.ready()).toBe(bad);
        r.dispose();
    });

    it('leaves @name to gateway resolve when no Telegram gateway translates, or the account is not linked to it', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store);
        // The Telegram gateway without the feature, linked.
        transport.event('search', 'Services', { acc: ACC, services: GATEWAYS as never });
        transport.deliver(['result', transport.calls('presence', 'get')[0]![1]!, PRESENCE('linked')]);
        await flush();
        expect(gateways(store).telegramLookup(ACC)).toBeUndefined();
        const r = new AddressResolver(store, ACC);
        r.set('@alice_example');
        void r.resolve();
        expect(transport.calls('gateway', 'translate')).toHaveLength(0);
        expect(transport.calls('gateway', 'resolve').map(([a]) => a.address)).toEqual(['@alice_example']);
        // With the feature, but offline to us: not linked, nobody to ask.
        transport.event('search', 'Services', { acc: ACC, services: [TRANSLATING] as never });
        expect(gateways(store).telegramLookup(ACC)!.jid).toBe('tg.x');
        transport.event('presence', 'Changed', { acc: ACC, jid: 'tg.x' });
        transport.answer('presence', 'get', PRESENCE('', 'offline'));
        await flush();
        expect(gateways(store).telegramLookup(ACC)).toBeUndefined();
        r.set('@bob_builds');
        void r.resolve();
        expect(transport.calls('gateway', 'translate')).toHaveLength(0);
        expect(transport.calls('gateway', 'resolve')).toHaveLength(2);
        // A Matrix id, a JID and a phone number are not @names.
        expect(['@durov', '@alice_example'].map(atName)).toEqual([true, true]);
        expect(['@alice:matrix.org', 'alice@x', '+372 5550', '@', '@a b'].map(atName)).toEqual([false, false, false, false, false]);
        r.dispose();
    });

    it('opens the lookup from a Find people row for a gateway that translates, and its commands while not linked', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-find-people-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        transport.answer('search', 'services', [TRANSLATING] as never);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.gateway .l1')!.textContent).toBe('Add a contact on Telegram…');
        expect(root.querySelector('.gateway')!.getAttribute('data-way')).toBe('lookup');
        root.querySelector<HTMLButtonElement>('.gateway')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({
            kind: 'gateway-lookup',
            props: { acc: ACC, jid: 'tg.x', name: 'Telegram', kind: 'telegram' },
        });
        // Offline to us: not linked, so linking comes first -- the row and its Link… run the Link command.
        transport.deliver(['result', transport.calls('presence', 'get')[0]![1]!, PRESENCE('', 'offline')]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.gateway .l1')!.textContent).toBe('Add a contact on Telegram…');
        expect(root.querySelector('.gateway .status')!.textContent).toBe('Link your Telegram account first');
        root.querySelector<HTMLButtonElement>('.gateway')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'tg.x', name: 'Telegram', node: 'register' } });
        const link = root.querySelector<HTMLButtonElement>('.link')!;
        expect(link.textContent!.trim()).toBe('Link…');
        store.ui.close();
        expect(store.ui.state.sheets.some((x) => x.props.node === 'register')).toBe(false);
        link.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'tg.x', node: 'register' } });
        el.remove();
    });

    async function lookup(jid: string, kind: string, name = '') {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-gateway-lookup-sheet');
        el.store = store;
        el.acc = ACC;
        el.jid = jid;
        el.kind = kind;
        el.name = name;
        const closed = { n: 0 };
        el.done = () => closed.n++;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const type = async (text: string) => {
            const input = root.querySelector<HTMLInputElement>('#lookup-address')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        const submit = async () => {
            root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await el.updateComplete;
        };
        return { transport, store, el, root, closed, type, submit };
    }

    it('asks the gateway what to type, shows its refusal as it came, and adds the JID it answers as a contact', async () => {
        const { transport, store, el, root, closed, type, submit } = await lookup('tg.x', 'telegram', 'Telegram');
        expect(transport.calls('gateway', 'prompt')).toEqual([[{ acc: ACC, jid: 'tg.x' }, expect.any(Number)]]);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Add a contact on Telegram');
        // Until the gateway says, the field is named after the network.
        expect(root.querySelector('.prompt')!.textContent).toBe('Name on Telegram');
        transport.answer('gateway', 'prompt', { desc: 'A public username.', prompt: 'Telegram username' });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.prompt')!.textContent).toBe('Telegram username');
        expect(root.querySelector('.desc')!.textContent).toBe('A public username.');
        const button = root.querySelector<HTMLButtonElement>('.look-up')!;
        expect(button.disabled).toBe(true);
        await type(' nobody_here ');
        expect(button.disabled).toBe(false);
        await submit();
        expect(transport.calls('gateway', 'translate')).toEqual([[{ acc: ACC, jid: 'tg.x', address: 'nobody_here' }, expect.any(Number)]]);
        expect(button.textContent!.trim()).toBe('Looking up…');
        expect(button.disabled).toBe(true);
        transport.fail('gateway', 'translate', 'No Telegram user @nobody_here (item-not-found)');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toBe('No Telegram user @nobody_here (item-not-found)');
        expect(root.querySelector('.found')).toBeNull();

        await type('alice_example');
        await submit();
        transport.answer('gateway', 'translate', '100200300@tg.x');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.error')).toBeNull();
        const found = root.querySelector('.found')!;
        expect(found.querySelector('.l1')!.textContent).toBe('alice_example');
        expect(found.querySelector('.l2')!.textContent).toBe('100200300@tg.x');
        // Two plain actions under it.
        expect([...root.querySelectorAll('.found-actions button')].map((b) => b.textContent!.trim())).toEqual(['Open chat', 'Add to my contacts']);
        // Add to my contacts: the roster item, named as typed, then the chat.
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.sent = [];
        root.querySelector<HTMLButtonElement>('.add-contact')!.click();
        expect(transport.sent).toEqual([['roster', 'add', { acc: ACC, jid: '100200300@tg.x', name: 'alice_example' }]]);
        expect(open).toHaveBeenCalledWith('100200300@tg.x', ACC);
        expect(closed.n).toBe(1);
        el.remove();
    });

    it('opens the chat without a contact on Open chat, and says when the gateway does not translate', async () => {
        const { transport, store, el, root, closed, type, submit } = await lookup('sip.x', 'sip');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Add a contact on Telephone');
        transport.fail('gateway', 'prompt', 'The gateway does not translate addresses');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toBe('The gateway does not translate addresses');
        await type('+372 5550 0002');
        await submit();
        transport.answer('gateway', 'translate', '+37255500002@sip.x');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.error')).toBeNull();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.sent = [];
        root.querySelector<HTMLButtonElement>('.open-chat')!.click();
        expect(transport.sent).toEqual([]);
        expect(open).toHaveBeenCalledWith('+37255500002@sip.x', ACC);
        expect(closed.n).toBe(1);
        root.querySelector<HTMLButtonElement>('.cancel')!.click();
        expect(closed.n).toBe(2);
        el.remove();
    });

    it('translates a Matrix ID itself for a Matrix gateway with no lookup: a person to chat with or add, a room to join', async () => {
        const { transport, store, el, root, closed, type, submit } = await lookup('matrix.x', 'matrix', 'Matrix');
        // Nothing is asked of the gateway: it says nothing of how.
        expect(transport.calls('gateway', 'prompt')).toEqual([]);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Add a contact on Matrix');
        expect(root.querySelector('.prompt')!.textContent).toBe('Matrix ID');
        expect(root.querySelector('.desc')!.textContent).toBe('Type a Matrix ID: @name:matrix.org for a person, #room:matrix.org for a room.');

        // A bad ID: refused in one line.
        await type('alice');
        await submit();
        expect(root.querySelector('.error')!.textContent).toBe('That is not a Matrix ID.');
        expect(root.querySelector('.found')).toBeNull();
        await type('@alice');
        await submit();
        expect(root.querySelector('.error')!.textContent).toBe('That is not a Matrix ID.');

        // A person: alice%matrix.org at the gateway, Open chat and Add to my contacts.
        await type(' @alice:Matrix.org ');
        await submit();
        expect(root.querySelector('.error')).toBeNull();
        expect(root.querySelector('.found .l1')!.textContent).toBe('@alice:Matrix.org');
        expect(root.querySelector('.found .l2')!.textContent).toBe('alice%matrix.org@matrix.x');
        expect([...root.querySelectorAll('.found-actions button')].map((b) => b.textContent!.trim())).toEqual(['Open chat', 'Add to my contacts']);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.add-contact')!.click();
        expect(transport.sent.filter((f) => f[0] === 'roster')).toEqual([
            ['roster', 'add', { acc: ACC, jid: 'alice%matrix.org@matrix.x', name: '@alice:Matrix.org' }],
        ]);
        expect(open).toHaveBeenCalledWith('alice%matrix.org@matrix.x', ACC);
        expect(closed.n).toBe(1);

        // A room: the MUC #room%server at the gateway, one action, a join.
        await type('#ejabberd-matrix-bridge:matrix.org');
        await submit();
        expect(root.querySelector('.found .l2')!.textContent).toBe('#ejabberd-matrix-bridge%matrix.org@matrix.x');
        expect([...root.querySelectorAll('.found-actions button')].map((b) => b.textContent!.trim())).toEqual(['Join room']);
        transport.sent = [];
        root.querySelector<HTMLButtonElement>('.join-room')!.click();
        await flush();
        expect(transport.sent.filter((f) => f[0] === 'roster')).toEqual([]);
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([
            { acc: ACC, jid: '#ejabberd-matrix-bridge%matrix.org@matrix.x', autojoin: 1 },
        ]);
        expect(open).toHaveBeenLastCalledWith('#ejabberd-matrix-bridge%matrix.org@matrix.x', ACC);
        expect(closed.n).toBe(2);
        expect(transport.calls('gateway', 'translate')).toEqual([]);
        el.remove();
    });

    it('resolves a Matrix ID at once, with no request, where the domain lists a Matrix gateway', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store);
        const r = new AddressResolver(store, ACC);
        // No gateway yet: tacky is asked, as before.
        r.set('@alice:matrix.org');
        expect(r.state).toMatchObject({ resolution: null, busy: true });
        // The services arrive: translated here, whatever the gateway's presence.
        transport.event('search', 'Services', { acc: ACC, services: GATEWAYS as never });
        transport.deliver(['result', transport.calls('presence', 'get')[1]![1]!, PRESENCE('', 'offline')]);
        await flush();
        expect(r.state).toMatchObject({ busy: false, resolution: { kind: 'matrix', jid: 'alice%matrix.org@matrix.x', gateway: 'matrix.x', ok: true } });
        expect(resolutionText(r.state.resolution)).toBe('@alice:matrix.org on Matrix via matrix.x');
        await new Promise((done) => setTimeout(done, 300));
        expect(transport.calls('gateway', 'resolve')).toEqual([]);
        expect(await r.resolve()).toBe(r.state.resolution);
        r.set('#tcl:matrix.org');
        expect(r.ready()).toMatchObject({ jid: '#tcl%matrix.org@matrix.x', room: true });
        // Not Matrix-shaped: tacky's, as before.
        r.set('#tcl');
        expect(r.state.resolution).toBeNull();
        void r.resolve();
        expect(transport.calls('gateway', 'resolve').map(([a]) => a.address)).toEqual(['#tcl']);
        r.dispose();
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

        // Enter in the form with the code blank says what is missing too.
        const form = root.querySelector<AimDataForm>('aim-data-form')!;
        await form.updateComplete;
        form.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toContain('required');
        expect(transport.calls('adhoc', 'execute')).toHaveLength(1);

        // Finishing wants the code; Back does not.
        root.querySelector<HTMLButtonElement>('[data-action=complete]')!.click();
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toContain('required');
        expect(transport.calls('adhoc', 'execute')).toHaveLength(1);
        root.querySelector<HTMLButtonElement>('[data-action=prev]')!.click();
        expect(transport.calls('adhoc', 'execute')[1]![0].action).toBe('prev');
        await flush();

        // Closed with Back still out: the cancel waits for the reply, then goes as a notify.
        const pending = transport.calls('adhoc', 'execute')[1]![1]!;
        transport.sent = [];
        el.remove();
        expect(transport.sent).toEqual([]);
        transport.deliver([
            'result',
            pending,
            { status: 'executing', sessionid: 's1', node: 'link', actions: ['next'], default: 'next', notes: [], form: '', media: {} },
        ]);
        await flush();
        expect(transport.sent).toEqual([
            ['adhoc', 'execute', { acc: ACC, jid: 'tg.x', node: 'link', sessionid: 's1', action: 'cancel' }],
        ]);
    });

    it('draws a completed result read-only as a table, names an error\'s condition, and goes back to the list', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-command-sheet');
        el.store = store;
        el.acc = ACC;
        el.jid = 'x.x';
        el.node = 'users';
        document.body.appendChild(el);
        await el.updateComplete;
        // Opened straight into the command: no list was asked for.
        expect(transport.calls('adhoc', 'list')).toHaveLength(0);
        transport.answer('adhoc', 'execute', {
            status: 'completed',
            sessionid: 's1',
            node: 'users',
            actions: [],
            notes: [{ type: 'info', body: 'Two online.' }],
            form: {
                type: 'result',
                title: 'Online users',
                fields: [{ var: 'FORM_TYPE', type: 'hidden', value: ['x'] }],
                reported: [{ var: 'jid', label: 'Jabber ID' }, { var: 'res', label: 'Resource' }],
                items: [
                    [{ var: 'jid', value: ['a@x'] }, { var: 'res', value: ['phone'] }],
                    [{ var: 'jid', value: ['b@x'] }, { var: 'res', value: ['desk', 'phone'] }],
                ],
            },
            media: {},
        });
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const form = root.querySelector<AimDataForm>('aim-data-form')!;
        expect(form.readonly).toBe(true);
        await form.updateComplete;
        const cells = [...form.shadowRoot!.querySelectorAll('table.result tbody td')].map((c) => c.textContent);
        expect(cells).toEqual(['a@x', 'phone', 'b@x', 'desk, phone']);
        expect([...form.shadowRoot!.querySelectorAll('table.result th')].map((c) => c.textContent)).toEqual(['Jabber ID', 'Resource']);
        expect(form.shadowRoot!.querySelector('input:not([hidden]), textarea, select')).toBeNull();
        expect(root.querySelectorAll('.action')).toHaveLength(0);
        expect(root.querySelector('.dismiss')!.textContent!.trim()).toBe('Close');

        // Back to the list fetches it, since the sheet never had one.
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(transport.calls('adhoc', 'list')).toHaveLength(1);
        transport.answer('adhoc', 'list', [{ node: 'users', name: 'Users' }, { node: 'ping', name: 'Ping' }]);
        await flush();
        await el.updateComplete;
        expect([...root.querySelectorAll('.command .l1')].map((c) => c.textContent)).toEqual(['Users', 'Ping']);

        // A stage without actions offers Run; an error names its condition.
        root.querySelectorAll<HTMLButtonElement>('.command')[1]!.click();
        transport.answer('adhoc', 'execute', { status: 'executing', sessionid: 's2', node: 'ping', actions: [], default: '', notes: [], form: '', media: {} });
        await flush();
        await el.updateComplete;
        expect([...root.querySelectorAll<HTMLButtonElement>('.action')].map((b) => b.textContent!.trim())).toEqual(['Run']);
        root.querySelector<HTMLButtonElement>('[data-action=execute]')!.click();
        transport.fail('adhoc', 'execute', 'The session is gone (session-expired)');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toContain('session-expired');
        expect(root.querySelector('.back')).toBeTruthy();
        transport.sent = [];
        el.remove();
        expect(transport.sent).toEqual([]);
    });
});
