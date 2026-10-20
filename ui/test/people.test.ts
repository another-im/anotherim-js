// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { AdhocCommand, actionLabel, conditionOf } from '../src/state/adhoc.js';
import { displayForm, formComplete, formValues, type WireForm } from '../src/state/forms.js';
import { AddressResolver, atName, gateways, localResolution, resolutionText } from '../src/state/gateways.js';
import { PeopleFinder, fits, nameField, prefixOf } from '../src/state/people.js';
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

describe('PeopleFinder', () => {
    async function setup() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const people = new PeopleFinder(store, ACC);
        return { transport, store, people };
    }

    it('lists services, the home directories apart from the gateways, Telegram first', async () => {
        const { transport, people } = await setup();
        // Opened by the user: the domain is walked again, for a gateway that came up since login (#5).
        people.refreshServices();
        expect(transport.sent).toEqual([['search', 'services', { acc: ACC, refresh: 1 }, expect.any(Number)]]);
        transport.answer('search', 'services', [SERVICES[1], GATEWAYS[2], GATEWAYS[1], GATEWAYS[0]] as never);
        await flush();
        expect(people.directories.map((d) => d.jid)).toEqual(['vjud.x']);
        expect(people.gateways.map((g) => g.jid)).toEqual(['tg.x', 'matrix.x', 'sip.x']);
        // Nothing is asked of a directory before a search.
        expect(transport.calls('search', 'form')).toHaveLength(0);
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

    it('puts the text in the directory form\'s name field, asks the form once, and names each hit', async () => {
        const { transport, people } = await setup();
        transport.event('search', 'Services', { acc: ACC, services: SERVICES as never });
        people.search('  Ka ');
        expect(people.state.query).toBe('Ka');
        expect(people.section('vjud.x')).toEqual({ busy: true, hits: [], error: '' });
        transport.answer('search', 'form', SEARCH_FORM as never);
        await flush();
        expect(transport.calls('search', 'submit')[0]![0]).toEqual({
            acc: ACC,
            service: 'vjud.x',
            form: SEARCH_FORM as unknown as JsonValue,
            values: { fn: 'Ka*', tags: ['a'] },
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
        expect(people.section('vjud.x')!.hits.map((r) => [r.jid, r.name])).toEqual([
            ['a@x', 'Kadri Tamm'],
            ['b@x', 'Mirjam Kask'],
            ['c@x', ''],
        ]);
        // Again: the form is not asked twice.
        people.search('Mi');
        await flush();
        expect(transport.calls('search', 'form')).toHaveLength(1);
        transport.fail('search', 'submit', 'The directory did not answer');
        await flush();
        expect(people.section('vjud.x')).toEqual({ busy: false, hits: [], error: 'The directory did not answer' });
    });

    it('asks a gateway only what fits it, and picks the form\'s name field', () => {
        const tg = { kind: 'telegram' };
        expect(['@alice_example', 'alice_example', '100200300'].map((x) => fits(tg, x))).toEqual([true, true, true]);
        expect(['Kadri Tamm', 'alice@x', '@alice:matrix.org', '@a'].map((x) => fits(tg, x))).toEqual([false, false, false, false]);
        expect(['+372 5550 0001', 'alice'].map((x) => fits({ kind: 'sip' }, x))).toEqual([true, false]);
        expect(['@alice:matrix.org', 'alice'].map((x) => fits({ kind: 'matrix' }, x))).toEqual([true, false]);
        expect(['someone', 'alice@x'].map((x) => fits({ kind: 'irc' }, x))).toEqual([true, false]);
        expect(nameField(SEARCH_FORM)).toBe('fn');
        expect(nameField({ fields: [{ var: 'username', type: 'text-single' }] })).toBe('username');
        expect(nameField({ fields: [{ var: 'x', type: 'boolean' }, { var: 'q', type: 'text-single' }] })).toBe('q');
        expect(nameField(null)).toBe('');
        // The home directory matches the start of a name: a star after it, unless typed, or an address or an @username.
        expect(['Ka', 'Ka*', 'kadri@x', '@alice_example'].map(prefixOf)).toEqual(['Ka*', 'Ka*', 'kadri@x', '@alice_example']);
    });
});

describe('gateways', () => {
    it('classifies by identities, falls back to category and type, and reads each gateway\'s presence', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const people = new PeopleFinder(store, ACC);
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
    /** Telegram as tackygram is: commands, and jabber:iq:gateway. */
    const TELEGRAM = { ...GATEWAYS[0]!, features: [COMMANDS, 'jabber:iq:gateway'] };

    /** The sheet over these services, each gateway's presence as given. */
    async function sheet(services: unknown[], presence: Record<string, ReturnType<typeof PRESENCE>> = {}) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-find-people-sheet');
        el.store = store;
        el.acc = ACC;
        const closed = { n: 0 };
        el.addEventListener('close', () => closed.n++);
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('search', 'services', services as never);
        await flush();
        for (const [jid, p] of Object.entries(presence)) {
            const asked = transport.calls('presence', 'get').find(([a]) => a.jid === jid)!;
            transport.deliver(['result', asked[1]!, p]);
        }
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const type = async (text: string) => {
            const input = root.querySelector<HTMLInputElement>('#find-text')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        const search = async () => {
            root.querySelector('form.find')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await el.updateComplete;
        };
        const section = (kind: string) => root.querySelector<HTMLElement>(`.section[data-kind=${kind}]`)!;
        const kinds = () => [...root.querySelectorAll<HTMLElement>('.section')].map((s) => s.dataset.kind);
        return { transport, store, el, root, closed, type, search, section, kinds };
    }

    it('draws the home directory, then a section per network, Telegram first, each saying what it takes', async () => {
        const { root, section, kinds } = await sheet([SERVICES[1], GATEWAYS[2], GATEWAYS[1], TELEGRAM], { 'tg.x': PRESENCE('') });
        expect(root.querySelector<HTMLInputElement>('#find-text')!.placeholder).toBe('Name, address or @username');
        expect(root.querySelector<HTMLButtonElement>('.search')!.disabled).toBe(true);
        expect(kinds()).toEqual(['directory', 'telegram', 'matrix', 'sip']);
        expect(kinds().map((k) => section(k!).querySelector('h3')!.textContent)).toEqual(['On another.im', 'Telegram', 'Matrix', 'Telephone']);
        expect([...root.querySelectorAll('.section .hint')].map((h) => h.textContent)).toEqual([
            'People who chose to be listed.',
            'Type an @username.',
            'Type a Matrix ID, such as @name:matrix.org.',
            'Reached by address at sip.x.',
        ]);
        // Linked: no Link button; each network has its "…", the directory none.
        expect(root.querySelector('.link')).toBeNull();
        expect(root.querySelectorAll('.network .more')).toHaveLength(3);
        expect(section('directory').querySelector('.more')).toBeNull();
        // No paragraph of explanation, no Transports.
        expect(root.querySelector('.intro')).toBeNull();
        expect(root.textContent).not.toContain('Transports');
    });

    it('turns an @username into a Telegram row through the linked gateway, searches the directory with it, and adds whom it found', async () => {
        const { transport, store, el, closed, type, search, section } = await sheet([SERVICES[1], TELEGRAM, GATEWAYS[2]], { 'tg.x': PRESENCE('') });
        await type('@alice_example');
        await search();
        expect(transport.calls('gateway', 'translate')).toEqual([[{ acc: ACC, jid: 'tg.x', address: 'alice_example' }, expect.any(Number)]]);
        expect(section('telegram').querySelector('.busy')!.textContent).toBe('Searching…');
        // The telephone takes a number: not asked.
        expect(transport.calls('gateway', 'translate')).toHaveLength(1);
        transport.answer('gateway', 'translate', '100200300@tg.x');
        transport.answer('search', 'form', SEARCH_FORM as never);
        await flush();
        expect((transport.calls('search', 'submit')[0]![0].values as Record<string, unknown>).fn).toBe('@alice_example');
        transport.answer('search', 'submit', { reported: [], rows: [] });
        await flush();
        await el.updateComplete;
        expect(section('directory').querySelector('.nobody')!.textContent).toBe('Nobody found.');
        const hit = section('telegram').querySelector('.hit')!;
        expect(hit.querySelector('.l1')!.textContent).toBe('@alice_example');
        expect(hit.querySelector('.l2')!.textContent).toBe('100200300@tg.x');
        expect([...hit.querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Open chat', 'Add']);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.sent = [];
        hit.querySelector<HTMLButtonElement>('.add')!.click();
        expect(transport.sent).toEqual([['roster', 'add', { acc: ACC, jid: '100200300@tg.x', name: '@alice_example' }]]);
        expect(open).toHaveBeenCalledWith('100200300@tg.x', ACC);
        expect(closed.n).toBe(1);
    });

    it('has no Telegram section without a Telegram gateway, no directory section without a directory, and one line with neither', async () => {
        const a = await sheet([GATEWAYS[1], GATEWAYS[2]]);
        expect(a.kinds()).toEqual(['matrix', 'sip']);
        expect(a.root.querySelector('.none')).toBeNull();
        const b = await sheet([]);
        expect(b.kinds()).toEqual([]);
        expect(b.root.querySelector('.none')!.textContent).toBe("Type someone's address, such as name@server.");
    });

    it('offers Link Telegram account while not linked, runs the gateway\'s register over the sheet, and asks again once linked', async () => {
        const { transport, store, el, closed, type, search, section } = await sheet([TELEGRAM], { 'tg.x': PRESENCE('', 'offline') });
        const link = section('telegram').querySelector<HTMLButtonElement>('.link')!;
        expect(link.textContent!.trim()).toBe('Link Telegram account');
        expect(section('telegram').querySelector('.hint')).toBeNull();
        await type('@alice_example');
        await search();
        // Not linked: nobody to ask.
        expect(transport.calls('gateway', 'translate')).toHaveLength(0);
        link.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'tg.x', name: 'Telegram', node: 'register' } });
        // Over this sheet, not instead of it.
        expect(closed.n).toBe(0);
        // Linked: the gateway's presence comes, and the text is asked of it.
        transport.event('presence', 'Changed', { acc: ACC, jid: 'tg.x' });
        transport.answer('presence', 'get', PRESENCE(''));
        await flush();
        await el.updateComplete;
        expect(section('telegram').querySelector('.link')).toBeNull();
        expect(transport.calls('gateway', 'translate')).toEqual([[{ acc: ACC, jid: 'tg.x', address: 'alice_example' }, expect.any(Number)]]);
    });

    it('keeps Unlink and the other commands behind the network\'s "…", with Look inside', async () => {
        const { transport, store, section } = await sheet([TELEGRAM], { 'tg.x': PRESENCE('') });
        section('telegram').querySelector<HTMLButtonElement>('.more')!.click();
        expect(transport.calls('adhoc', 'list')).toEqual([[{ acc: ACC, jid: 'tg.x' }, expect.any(Number)]]);
        transport.answer('adhoc', 'list', [
            { node: 'register', name: 'Link Telegram account' },
            { node: 'unregister', name: 'Unlink Telegram account' },
            { node: 'status', name: 'Telegram status' },
        ]);
        await flush();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Telegram');
        expect(menu.items.map((i) => i.label)).toEqual(['Link Telegram account', 'Unlink Telegram account', 'Telegram status', 'Look inside…']);
        expect(menu.items[1]).toMatchObject({ danger: true, icon: 'logout' });
        menu.items[1]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'tg.x', node: 'unregister' } });
        menu.items[3]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'disco', props: { acc: ACC, jid: 'tg.x' } });
    });

    it('turns a Matrix ID into the mod_matrix_gw address as it is typed, asking nobody: a person to chat with, a room to join', async () => {
        const { transport, store, closed, type, section } = await sheet([GATEWAYS[1]]);
        await type('@alice:Matrix.org');
        const hit = section('matrix').querySelector('.hit')!;
        expect(hit.querySelector('.l1')!.textContent).toBe('@alice:Matrix.org');
        expect(hit.querySelector('.l2')!.textContent).toBe('alice%matrix.org@matrix.x');
        expect([...hit.querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Open chat', 'Add']);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.sent = [];
        hit.querySelector<HTMLButtonElement>('.open-chat')!.click();
        expect(transport.sent.filter((f) => f[0] === 'roster')).toEqual([]);
        expect(open).toHaveBeenCalledWith('alice%matrix.org@matrix.x', ACC);
        expect(closed.n).toBe(1);
        await type('#tcl:matrix.org');
        expect(section('matrix').querySelector('.hit .l2')!.textContent).toBe('#tcl%matrix.org@matrix.x');
        expect([...section('matrix').querySelectorAll('.hit button')].map((b) => b.textContent!.trim())).toEqual(['Join room']);
        expect(transport.calls('gateway', 'translate')).toEqual([]);
        expect(transport.calls('gateway', 'resolve')).toEqual([]);
    });

    it('makes an XMPP address typed a row at once, before any search', async () => {
        const { transport, store, root, closed, type } = await sheet([SERVICES[1]]);
        await type(' Kadri@Another.im ');
        const hit = root.querySelector('.direct .hit')!;
        expect(hit.querySelector('.l1')!.textContent).toBe('kadri@another.im');
        expect(hit.querySelector('.l2')).toBeNull();
        expect(transport.calls('search', 'form')).toHaveLength(0);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.sent = [];
        hit.querySelector<HTMLButtonElement>('.add')!.click();
        expect(transport.sent).toEqual([['roster', 'add', { acc: ACC, jid: 'kadri@another.im' }]]);
        expect(open).toHaveBeenCalledWith('kadri@another.im', ACC);
        expect(closed.n).toBe(1);
        await type('kadri');
        expect(root.querySelector('.direct')).toBeNull();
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
