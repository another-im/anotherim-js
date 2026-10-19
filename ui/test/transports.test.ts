// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { linkState, notableFeatures } from '../src/state/transports.js';
import { shortName } from '../src/views/transports-sheet.js';
import '../src/views/transports-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const COMMANDS = 'http://jabber.org/protocol/commands';
const GATEWAY = 'jabber:iq:gateway';
const SEARCH = 'jabber:iq:search';

const GATEWAYS = [
    {
        jid: 'telegram.another.im',
        name: 'Telegram',
        category: 'gateway',
        type: 'telegram',
        features: [COMMANDS],
        identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
    },
    {
        jid: 'matrix.another.im',
        name: 'Matrix',
        category: 'gateway',
        type: 'matrix',
        features: [],
        identities: [
            { category: 'conference', type: 'text', name: 'Matrix rooms' },
            { category: 'gateway', type: 'matrix', name: 'Matrix' },
        ],
    },
    {
        jid: 'sip.another.im',
        name: 'Telephone',
        category: 'gateway',
        type: 'sip',
        features: ['urn:xmpp:jingle:1'],
        identities: [{ category: 'gateway', type: 'sip', name: 'Telephone' }],
    },
];

const PRESENCE = (status: string, show = '') => ({ show, status, priority: 0, idle_since: 0, client: {} });

describe('linkState', () => {
    it('reads the Telegram gateway\'s presence, and says Matrix and SIP are reached by address', () => {
        expect(linkState({ kind: 'telegram', show: 'offline', status: '' })).toBe('Not linked');
        expect(linkState({ kind: 'telegram', show: 'away', status: 'locked: unlock with your passphrase' })).toBe('Linked, locked');
        expect(linkState({ kind: 'telegram', show: '', status: 'linked' })).toBe('Linked');
        expect(linkState({ kind: 'telegram', show: '', status: '' })).toBe('');
        expect(linkState({ kind: 'matrix', show: '', status: '' })).toBe('Reached by address');
        expect(linkState({ kind: 'sip', show: '', status: '' })).toBe('Reached by address');
        expect(linkState({ kind: 'irc', show: '', status: '' })).toBe('');
    });

    it('names the features a person would recognise, and the gateway verbs', () => {
        expect(notableFeatures(['urn:xmpp:mam:2', COMMANDS, 'jabber:iq:privacy'])).toEqual(['Message archive', 'Commands']);
        expect(['register', 'unlock', 'lock', 'unregister', 'other'].map((n) => shortName(n, 'Other thing'))).toEqual([
            'Link…',
            'Unlock…',
            'Lock',
            'Unlink',
            'Other thing',
        ]);
    });
});

describe('<aim-transports-sheet>', () => {
    async function mounted() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-transports-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        return { transport, store, el, root };
    }

    it('draws the intro and the server first, then a card per gateway with its icon, status, link state and actions', async () => {
        const { transport, store, el, root } = await mounted();
        expect(root.querySelector('.intro')!.textContent).toContain('The other networks this server can reach');
        // The server's card is asked for at once, with the services: the domain walked again (#5). Its commands are not: they are Service discovery's.
        expect(transport.calls('search', 'services')).toEqual([[{ acc: ACC, refresh: 1 }, expect.any(Number)]]);
        expect(transport.calls('disco', 'info')).toEqual([[{ acc: ACC, jid: 'another.im' }, expect.any(Number)]]);
        expect(transport.calls('adhoc', 'list')).toEqual([]);
        transport.answer('disco', 'info', {
            identities: [{ category: 'server', type: 'im', name: 'ejabberd' }],
            features: [COMMANDS, 'urn:xmpp:mam:2', 'jabber:iq:privacy'],
        });
        await flush();
        await el.updateComplete;
        const server = root.querySelector('.card.server')!;
        expect(server.querySelector('.l2')!.textContent).toBe('another.im');
        expect(server.querySelector('.identities')!.textContent).toBe('ejabberd');
        expect(server.querySelector('.features')!.textContent).toBe('Message archive · Commands · 3 features in all');
        expect(server.querySelector('.commands')).toBeNull();
        expect(root.textContent).not.toContain('Server commands');
        expect(server.querySelector('.look-inside')!.textContent!.trim()).toBe('Look inside…');

        transport.answer('search', 'services', GATEWAYS as never);
        await flush();
        await el.updateComplete;
        const cards = [...root.querySelectorAll<HTMLElement>('.card.gateway')];
        expect(cards.map((c) => c.dataset.kind)).toEqual(['telegram', 'matrix', 'sip']);
        expect(cards.map((c) => c.querySelector('.head [data-icon]')!.getAttribute('data-icon'))).toEqual(['telegram', 'matrix', 'sip']);
        expect(cards.map((c) => c.querySelector('.l1')!.textContent)).toEqual(['Telegram', 'Matrix', 'Telephone']);
        // The gateway with commands is asked for them.
        expect(transport.calls('adhoc', 'list').map(([a]) => a.jid)).toEqual(['telegram.another.im']);
        // Matrix advertises nothing, but its IDs are translated here: Add a contact, enabled whatever its presence.
        const matrixLookup = cards[1]!.querySelector<HTMLButtonElement>('.lookup')!;
        expect(matrixLookup.textContent!.trim()).toBe('Add a contact on Matrix…');
        expect(matrixLookup.disabled).toBe(false);
        expect(cards[1]!.querySelector('.how')).toBeNull();
        expect(cards[1]!.querySelector('.lookup-hint')).toBeNull();
        expect(cards[1]!.querySelector('.find-people')).toBeNull();
        expect(cards[1]!.querySelector('.chip')!.textContent).toBe('Reached by address');
        // SIP offers nothing we can act on: the dim line, and no New chat.
        expect(cards[2]!.querySelector('.how')!.textContent!.trim()).toBe(
            "This gateway does not say how to find people on it. If you know someone's address at sip.another.im, type it in New chat.",
        );
        expect(cards[2]!.querySelector('.actions')!.children).toHaveLength(0);
        expect(root.querySelector('.new-chat')).toBeNull();
        // No lookup without jabber:iq:gateway, and no explanation on a gateway with commands.
        expect(cards[0]!.querySelector('.lookup')).toBeNull();
        expect(cards[0]!.querySelector('.how')).toBeNull();
        transport.answer('adhoc', 'list', [
            { node: 'register', name: 'Link a Telegram account (QR code)', jid: 'telegram.another.im' },
            { node: 'unlock', name: 'Unlock your Telegram session', jid: 'telegram.another.im' },
            { node: 'lock', name: 'Lock your Telegram session', jid: 'telegram.another.im' },
            { node: 'unregister', name: 'Unlink and log out of Telegram', jid: 'telegram.another.im' },
        ]);
        // Its presence says it is locked.
        transport.deliver(['result', transport.calls('presence', 'get')[0]![1]!, PRESENCE('locked: unlock with your passphrase', 'away')]);
        await flush();
        await el.updateComplete;
        const tg = root.querySelector<HTMLElement>('.card.gateway[data-kind=telegram]')!;
        expect([...tg.querySelectorAll<HTMLElement>('.command')].map((b) => b.dataset.node)).toEqual(['register', 'unlock', 'lock', 'unregister']);
        expect([...tg.querySelectorAll('.command')].map((b) => b.textContent!.trim())).toEqual(['Link…', 'Unlock…', 'Lock', 'Unlink']);
        expect(tg.querySelector('.status')!.textContent).toBe('locked: unlock with your passphrase');
        expect(tg.querySelector('.chip')!.textContent).toBe('Linked, locked');
        expect(tg.querySelector('.chip')!.classList.contains('locked')).toBe(true);

        tg.querySelector<HTMLButtonElement>('.command[data-node=unlock]')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({
            kind: 'adhoc',
            props: { acc: ACC, jid: 'telegram.another.im', name: 'Telegram', node: 'unlock' },
        });
        matrixLookup.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({
            kind: 'gateway-lookup',
            props: { acc: ACC, jid: 'matrix.another.im', name: 'Matrix', kind: 'matrix' },
        });
        server.querySelector<HTMLButtonElement>('.look-inside')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'disco', props: { acc: ACC, jid: 'another.im' } });
        expect(Object.keys(store.ui.state.sheets.at(-1)!.props).sort()).toEqual(['acc', 'jid']);
        el.remove();
    });

    it('offers Find people on a gateway that answers jabber:iq:search, opening the search on it', async () => {
        const { transport, store, el, root } = await mounted();
        transport.answer('search', 'services', [{ ...GATEWAYS[0]!, features: [COMMANDS, 'jabber:iq:search'] }, GATEWAYS[1]!] as never);
        await flush();
        await el.updateComplete;
        const tg = root.querySelector<HTMLElement>('.card.gateway[data-kind=telegram]')!;
        const find = tg.querySelector<HTMLButtonElement>('.find-people')!;
        expect(find.textContent!.trim()).toBe('Find people on Telegram…');
        expect(root.querySelector('.card.gateway[data-kind=matrix] .find-people')).toBeNull();
        find.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'find-people', props: { acc: ACC, service: 'telegram.another.im' } });
        el.remove();
    });

    it('offers Add a contact on a gateway that translates names, once the account is linked', async () => {
        const { transport, store, el, root } = await mounted();
        transport.answer('search', 'services', [{ ...GATEWAYS[0]!, features: [COMMANDS, GATEWAY] }, GATEWAYS[1]!] as never);
        await flush();
        transport.answer('adhoc', 'list', [
            { node: 'register', name: 'Link a Telegram account (QR code)', jid: 'telegram.another.im' },
            { node: 'unregister', name: 'Unlink and log out of Telegram', jid: 'telegram.another.im' },
        ]);
        // Not linked: the gateway is offline to us.
        transport.deliver(['result', transport.calls('presence', 'get')[0]![1]!, PRESENCE('', 'offline')]);
        await flush();
        await el.updateComplete;
        let tg = root.querySelector<HTMLElement>('.card.gateway[data-kind=telegram]')!;
        // The commands first, then the lookup.
        expect([...tg.querySelectorAll('.actions .btn')].map((b) => b.textContent!.trim())).toEqual(['Link…', 'Unlink', 'Add a contact on Telegram…']);
        expect(tg.querySelector('.command[data-node=register]')!.classList.contains('btn--quiet')).toBe(false);
        expect(tg.querySelector<HTMLButtonElement>('.lookup')!.disabled).toBe(true);
        expect(tg.querySelector('.lookup-hint')!.textContent).toBe('Link your account first.');
        expect(tg.querySelector('.chip')!.textContent).toBe('Not linked');
        // Matrix's own lookup, enabled: it needs no link, and its presence (a component's: offline, often) does not gate it.
        transport.deliver(['result', transport.calls('presence', 'get')[1]![1]!, PRESENCE('', 'offline')]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.card.gateway[data-kind=matrix] .lookup')!.disabled).toBe(false);
        expect(root.querySelector('.card.gateway[data-kind=matrix] .lookup-hint')).toBeNull();

        // Linked: the lookup opens the gateway-lookup sheet, and Link is no longer the primary verb.
        transport.event('presence', 'Changed', { acc: ACC, jid: 'telegram.another.im' });
        transport.deliver(['result', transport.calls('presence', 'get').at(-1)![1]!, PRESENCE('Logged in as: Ann', '')]);
        await flush();
        await el.updateComplete;
        tg = root.querySelector<HTMLElement>('.card.gateway[data-kind=telegram]')!;
        expect(tg.querySelector('.chip')!.textContent).toBe('Linked');
        expect(tg.querySelector('.lookup-hint')).toBeNull();
        expect(tg.querySelector('.command[data-node=register]')!.classList.contains('btn--quiet')).toBe(true);
        const lookup = tg.querySelector<HTMLButtonElement>('.lookup')!;
        expect(lookup.disabled).toBe(false);
        lookup.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({
            kind: 'gateway-lookup',
            props: { acc: ACC, jid: 'telegram.another.im', name: 'Telegram', kind: 'telegram' },
        });
        el.remove();
    });

    it('offers Find people on the server when a service that is not a gateway answers jabber:iq:search', async () => {
        const { transport, store, el, root } = await mounted();
        expect(root.querySelector('.people')).toBeNull();
        transport.answer('search', 'services', [
            { jid: 'vjud.another.im', name: 'vJUD', category: 'directory', type: 'user', features: [SEARCH], identities: [] },
            { ...GATEWAYS[1]!, features: [SEARCH] },
        ] as never);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.none-directory')).toBeNull();
        const finds = [...root.querySelectorAll<HTMLButtonElement>('.card.people .find-people')];
        expect(finds.map((b) => b.textContent!.trim())).toEqual(['Find people on another.im…']);
        // The searchable gateway has its own Find people, and so no explanation.
        const matrix = root.querySelector('.card.gateway[data-kind=matrix]')!;
        expect(matrix.querySelector('.find-people')!.textContent!.trim()).toBe('Find people on Matrix…');
        expect(matrix.querySelector('.how')).toBeNull();
        expect(matrix.querySelector('.new-chat')).toBeNull();
        finds[0]!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'find-people', props: { acc: ACC, service: 'vjud.another.im' } });
        el.remove();
    });

    it('says when the server has no people directory, and where people are found instead', async () => {
        const { transport, el, root } = await mounted();
        transport.answer('search', 'services', GATEWAYS as never);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.card.people')).toBeNull();
        expect(root.querySelector('.none-directory')!.textContent!.trim()).toBe(
            'This server has no people directory: people on the networks below are found on their cards, or by typing an address in New chat.',
        );
        // The walk's own list brings a directory.
        transport.event('search', 'Services', {
            acc: ACC,
            services: [{ jid: 'vjud.another.im', name: 'vJUD', category: 'directory', type: 'user', features: [SEARCH], identities: [] }] as never,
        });
        await el.updateComplete;
        expect(root.querySelector('.none-directory')).toBeNull();
        expect(root.querySelector('.card.people .find-people')).toBeTruthy();
        el.remove();
    });

    it('browses what a gateway lists: each item opens as a chat or joins the contacts', async () => {
        const { transport, store, el, root } = await mounted();
        transport.answer('search', 'services', GATEWAYS as never);
        await flush();
        await el.updateComplete;
        const tg = root.querySelector<HTMLElement>('.card.gateway[data-kind=telegram]')!;
        expect(tg.querySelector('.items')).toBeNull();
        const browse = tg.querySelector<HTMLButtonElement>('.browse')!;
        expect(browse.textContent).toContain('Browse your chats');
        browse.click();
        await el.updateComplete;
        expect(transport.calls('disco', 'items')).toEqual([[{ acc: ACC, jid: 'telegram.another.im' }, expect.any(Number)]]);
        expect(root.querySelector('.card.gateway[data-kind=telegram] .busy')).toBeTruthy();
        transport.answer('disco', 'items', [
            { jid: '100200300@telegram.another.im', name: 'Mari Kask', node: '' },
            { jid: '-1001234567890@telegram.another.im', name: 'Tartu Tcl meetup', node: '' },
            { jid: '', name: 'nothing', node: '' },
        ]);
        await flush();
        await el.updateComplete;
        const items = [...root.querySelectorAll<HTMLElement>('.card.gateway[data-kind=telegram] .items li')];
        expect(items.map((li) => li.querySelector('.l1')!.textContent)).toEqual(['Mari Kask', 'Tartu Tcl meetup']);
        expect(items[0]!.querySelector('.l2')!.textContent).toBe('100200300@telegram.another.im');

        transport.sent = [];
        items[0]!.querySelector<HTMLButtonElement>('.add')!.click();
        expect(transport.sent).toEqual([['roster', 'add', { acc: ACC, jid: '100200300@telegram.another.im', name: 'Mari Kask' }]]);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        let closed = 0;
        el.addEventListener('close', () => closed++);
        items[1]!.querySelector<HTMLButtonElement>('.open')!.click();
        expect(open).toHaveBeenCalledWith('-1001234567890@telegram.another.im', ACC);
        expect(closed).toBe(1);

        // Folded and unfolded again, the list is not re-asked; a gateway with nothing says so.
        browse.click();
        await el.updateComplete;
        expect(root.querySelector('.card.gateway[data-kind=telegram] .items')).toBeNull();
        browse.click();
        await el.updateComplete;
        expect(transport.calls('disco', 'items')).toHaveLength(0);
        expect(root.querySelectorAll('.card.gateway[data-kind=telegram] .items li')).toHaveLength(2);
        root.querySelector<HTMLButtonElement>('.card.gateway[data-kind=sip] .browse')!.click();
        transport.event('disco', 'Empty', { acc: ACC, jid: 'sip.another.im', node: '', condition: 'feature-not-implemented' });
        transport.answer('disco', 'items', []);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.card.gateway[data-kind=sip] .no-items')!.textContent!.trim()).toBe('Nothing listed (feature-not-implemented).');
        root.querySelector<HTMLButtonElement>('.card.gateway[data-kind=matrix] .browse')!.click();
        transport.answer('disco', 'items', []);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.card.gateway[data-kind=matrix] .no-items')!.textContent!.trim()).toBe('Nothing listed.');
        el.remove();
    });

    it('shows a gateway that came online after login: the walk asked for on opening lists it (#5)', async () => {
        const { transport, store, el, root } = await mounted();
        // The request answers what tacky found at <Ready>: no gateway then.
        transport.answer('search', 'services', [{ jid: 'conference.another.im', name: 'Rooms', category: 'conference', type: 'text', features: [] }]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.none')).toBeTruthy();
        // The walk's own answer: the gateway that connected since.
        transport.event('search', 'Services', { acc: ACC, services: [GATEWAYS[0]] as never });
        await el.updateComplete;
        expect(root.querySelector('.none')).toBeNull();
        expect([...root.querySelectorAll<HTMLElement>('.card.gateway')].map((c) => c.dataset.kind)).toEqual(['telegram']);
        // Connected again: tacky walks by itself, so only the cached list is asked for.
        void store.begin();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('search', 'services').at(-1)![0]).toEqual({ acc: ACC });
        el.remove();
    });

    it('says when the server reaches no other network', async () => {
        const { transport, el, root } = await mounted();
        transport.answer('search', 'services', [{ jid: 'conference.another.im', name: 'Rooms', category: 'conference', type: 'text', features: [] }]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.none')).toBeTruthy();
        expect(root.querySelectorAll('.card.gateway')).toHaveLength(0);
        expect(root.querySelector('.none-directory')!.textContent!.trim()).toBe('This server has no people directory: type an address in New chat.');
        el.remove();
    });
});
