// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { WireForm } from '../src/state/forms.js';
import { runCommand } from '../src/state/adhoc.js';
import { ContactAdder, reachWords } from '../src/state/add-contact.js';
import { DirectoryListing, listingKey, noDirectory } from '../src/state/directory-listing.js';
import { gateways } from '../src/state/gateways.js';
import { directories, directoryAnswers, phoneNumber, queryShape } from '../src/state/people.js';
import { Store } from '../src/state/store.js';
import '../src/views/find-people-sheet.js';
import '../src/views/add-contact-sheet.js';
import '../src/views/sheets/disco-browser.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'toomas@another.im';
const COMMANDS = 'http://jabber.org/protocol/commands';

/** The another.im directory, as people.<domain> lists itself. */
const PEOPLE = {
    jid: 'people.another.im',
    name: 'People on another.im',
    category: 'directory',
    type: 'user',
    features: ['jabber:iq:search', COMMANDS],
    identities: [{ category: 'directory', type: 'user', name: 'People on another.im' }],
};

/** Its search form: name, phone and code (FORM_TYPE jabber:iq:search). */
const PEOPLE_FORM: WireForm = {
    type: 'form',
    fields: [
        { var: 'FORM_TYPE', type: 'hidden', label: '', required: false, value: ['jabber:iq:search'] },
        { var: 'name', type: 'text-single', label: 'Name', required: false, value: [] },
        { var: 'phone', type: 'text-single', label: 'Phone number', required: false, value: [] },
        { var: 'code', type: 'text-single', label: 'Personal code', required: false, value: [] },
    ],
};

/** ejabberd's vjud form, searched the old way. */
const VJUD_FORM: WireForm = {
    type: 'form',
    fields: [
        { var: 'FORM_TYPE', type: 'hidden', label: '', required: false, value: ['jabber:iq:search'] },
        { var: 'user', type: 'text-single', label: 'User', required: false, value: [] },
        { var: 'fn', type: 'text-single', label: 'Full Name', required: false, value: [] },
    ],
};

const TELEGRAM = {
    jid: 'tg.x',
    name: 'Telegram',
    category: 'gateway',
    type: 'telegram',
    features: [COMMANDS, 'jabber:iq:gateway'],
    identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
};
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

const PRESENCE = (status: string, show = '') => ({ show, status, priority: 0, idle_since: 0, client: {} });

/** Answer every `presence get` still open for these gateways. */
async function presences(transport: Awaited<ReturnType<typeof fakeBackend>>['transport'], of: Record<string, ReturnType<typeof PRESENCE>>) {
    for (const [jid, p] of Object.entries(of)) {
        for (const asked of transport.calls('presence', 'get').filter(([a]) => a.jid === jid)) transport.deliver(['result', asked[1]!, p]);
    }
    await flush();
}

describe('the text typed into Find people', () => {
    it('is a code at exactly 11 digits, a phone at 7 to 15 with an optional +, else a name', () => {
        expect(queryShape('38207162722')).toBe('code');
        expect(queryShape('+37255501234')).toBe('phone');
        expect(queryShape('+372 5550 1234')).toBe('phone');
        expect(queryShape('5550123')).toBe('phone');
        expect(queryShape('372555012345678')).toBe('phone');
        expect(queryShape('3725550123456789')).toBe('name');
        expect(queryShape('555012')).toBe('name');
        expect(queryShape('Riho Moisaar')).toBe('name');
        expect(queryShape('riho@another.im')).toBe('name');
        expect(phoneNumber(' +372 (555) 01-234 ')).toBe('+37255501234');
        expect(phoneNumber('5550 1234')).toBe('55501234');
    });

    it('goes into the people form by its shape, and into vjud\'s name field with a star', () => {
        expect(directoryAnswers(PEOPLE_FORM, 'Riho Moisaar')).toEqual({ name: ['Riho Moisaar'] });
        expect(directoryAnswers(PEOPLE_FORM, '+372 5550 1234')).toEqual({ phone: ['+37255501234'] });
        expect(directoryAnswers(PEOPLE_FORM, '38207162722')).toEqual({ code: ['38207162722'] });
        // A form with a name field alone takes everything as a name.
        expect(directoryAnswers({ fields: [{ var: 'name', type: 'text-single' }] }, '38207162722')).toEqual({ name: ['38207162722'] });
        expect(directoryAnswers(VJUD_FORM, 'Riho')).toEqual({ fn: ['Riho*'] });
    });
});

describe('<aim-find-people-sheet>', () => {
    async function sheet(services: unknown[]) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-find-people-sheet');
        el.store = store;
        el.acc = ACC;
        const closed = { n: 0 };
        el.addEventListener('close', () => closed.n++);
        document.body.appendChild(el);
        await el.updateComplete;
        expect(transport.calls('search', 'services')).toEqual([[{ acc: ACC, refresh: 1 }, expect.any(Number)]]);
        transport.answer('search', 'services', services as never);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const search = async (text: string) => {
            const input = root.querySelector<HTMLInputElement>('#find-text')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
            root.querySelector('form.find')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await el.updateComplete;
        };
        return { transport, store, el, root, closed, search };
    }

    it('says what it searches in one line, sends the text by its shape, and lists whom the directory answered', async () => {
        const { transport, store, el, root, closed, search } = await sheet([PEOPLE, TELEGRAM, SIP]);
        expect(root.querySelector('.intro')!.textContent!.trim()).toBe(
            'People on another.im who chose to be listed, by name, phone or code.',
        );
        expect(root.querySelector<HTMLInputElement>('#find-text')!.placeholder).toBe('Name, phone number or personal code');
        // Nothing about gateways here any more.
        expect(root.querySelector('.section')).toBeNull();
        expect(root.textContent).not.toContain('Telegram');
        await search('+372 5550 1234');
        expect(root.querySelector('.busy')!.textContent).toBe('Searching…');
        expect(transport.calls('search', 'form')).toEqual([[{ acc: ACC, service: 'people.another.im' }, expect.any(Number)]]);
        transport.answer('search', 'form', PEOPLE_FORM as never);
        await flush();
        // The search form sent: FORM_TYPE jabber:iq:search kept in the form, the number in phone, digits only.
        expect(transport.calls('search', 'submit')[0]![0]).toEqual({
            acc: ACC,
            service: 'people.another.im',
            form: PEOPLE_FORM as unknown as JsonValue,
            values: { name: '', phone: '+37255501234', code: '' },
        });
        transport.answer('search', 'submit', {
            reported: [
                ['jid', 'Jabber ID'],
                ['name', 'Name'],
            ],
            rows: [{ jid: 'riho@another.im', fields: { jid: 'riho@another.im', name: 'Riho Moisaar' } }],
        });
        await flush();
        await el.updateComplete;
        const hit = root.querySelector('.hit')!;
        expect(hit.querySelector('aim-avatar')).not.toBeNull();
        expect(hit.querySelector('.l1')!.textContent).toBe('Riho Moisaar');
        expect(hit.querySelector('.l2')!.textContent).toBe('riho@another.im');
        expect([...hit.querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Open chat', 'Add']);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.sent = [];
        hit.querySelector<HTMLButtonElement>('.add')!.click();
        // Asked about first (roster identify), the button saying so; nothing else sent.
        expect(transport.sent.map((f) => `${f[0]}.${f[1]}`)).toEqual(['roster.identify']);
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.hit .add')!.disabled).toBe(true);
        await flush();
        // The name they listed is offered in the name dialog, never copied unasked (state/contact-name.ts).
        expect(transport.calls('roster', 'add')).toEqual([]);
        const d = store.ui.state.dialog!;
        expect(d.type === 'prompt' && [d.value, d.address]).toEqual(['Riho Moisaar', 'riho@another.im']);
        if (d.type === 'prompt') d.resolve('Riho');
        await flush();
        expect(transport.calls('roster', 'add').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'riho@another.im', name: 'Riho' }]);
        expect(open).toHaveBeenCalledWith('riho@another.im', ACC);
        expect(closed.n).toBe(1);
        // A code, then a name: each in its own field; the form asked once.
        await search('38207162722');
        await flush();
        expect((transport.calls('search', 'submit').at(-1)![0].values as Record<string, string>).code).toBe('38207162722');
        transport.answer('search', 'submit', { reported: [], rows: [] });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.nobody')!.textContent).toBe('Nobody found.');
        await search('Riho');
        await flush();
        expect((transport.calls('search', 'submit').at(-1)![0].values as Record<string, string>).name).toBe('Riho');
        // The form was asked once, before the Add above cleared what was sent: not again.
        expect(transport.calls('search', 'form')).toHaveLength(0);
    });

    it('searches ejabberd\'s vjud the old way, with a star after a name', async () => {
        const vjud = { ...PEOPLE, jid: 'vjud.another.im', features: ['jabber:iq:search'] };
        const { transport, search } = await sheet([vjud]);
        await search('Riho');
        transport.answer('search', 'form', VJUD_FORM as never);
        await flush();
        expect(transport.calls('search', 'submit')[0]![0].values).toEqual({ user: '', fn: 'Riho*' });
    });

    it('says what a people directory is, that this server has none, and offers Add contact for the account, when none is listed (#45)', async () => {
        const { store, root, closed } = await sheet([TELEGRAM, MATRIX]);
        expect(root.querySelector('.none')!.textContent!.replace(/\s+/g, ' ').trim()).toBe(
            'another.im has no people directory. You can still add anyone by their address.',
        );
        expect(root.querySelector('#find-text')).toBeNull();
        expect(root.querySelector('.intro')).toBeNull();
        const open = vi.spyOn(store.ui, 'open');
        const add = root.querySelector<HTMLButtonElement>('.add-contact')!;
        expect(add.textContent!.trim()).toBe('Add contact…');
        add.click();
        expect(closed.n).toBe(1);
        expect(open).toHaveBeenCalledWith('add-contact', { acc: ACC });
    });
});

describe('Add contact', () => {
    async function adder(services: unknown[], presence: Record<string, ReturnType<typeof PRESENCE>> = {}) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const a = new ContactAdder(store, ACC, 0);
        a.refreshServices();
        transport.answer('search', 'services', services as never);
        await flush();
        await presences(transport, presence);
        return { transport, store, a };
    }

    it('names what the server reaches: Telegram only once linked', async () => {
        const linked = await adder([PEOPLE, TELEGRAM, MATRIX, SIP], { 'tg.x': PRESENCE('linked') });
        expect(reachWords('another.im', linked.a.gateways).join(' · ')).toBe('another.im address · Telegram @username · Matrix ID · phone (Telephone)');
        const unlinked = await adder([TELEGRAM, SIP], { 'tg.x': PRESENCE('', 'offline') });
        expect(reachWords('another.im', unlinked.a.gateways).join(' · ')).toBe('another.im address · phone (Telephone)');
        expect(reachWords('another.im', []).join(' · ')).toBe('another.im address');
    });

    it('takes an address at once, and a Matrix ID as mod_matrix_gw writes it, asking nobody', async () => {
        const { transport, a } = await adder([MATRIX]);
        transport.sent = [];
        a.set(' Riho@Another.im ');
        expect(a.state.candidates).toEqual([
            { kind: 'xmpp', state: 'ready', resolution: expect.objectContaining({ jid: 'riho@another.im' }), label: 'Riho@Another.im', error: '' },
        ]);
        a.set('@riho:matrix.org');
        expect(a.state.candidates.map((c) => [c.kind, c.state, c.resolution?.jid])).toEqual([['matrix', 'ready', 'riho%matrix.org@matrix.x']]);
        await flush();
        expect(transport.sent).toEqual([]);
        a.set('just words');
        expect(a.state.unreachable).toBe(true);
    });

    it('asks the linked Telegram gateway for an @username or an id, with its words on a refusal', async () => {
        const { transport, a } = await adder([TELEGRAM], { 'tg.x': PRESENCE('linked') });
        a.set('@riho_m');
        expect(a.state.candidates.map((c) => [c.kind, c.state])).toEqual([['telegram', 'busy']]);
        await flush();
        expect(transport.calls('gateway', 'translate')).toEqual([[{ acc: ACC, jid: 'tg.x', address: 'riho_m' }, expect.any(Number)]]);
        transport.answer('gateway', 'translate', '100200300@tg.x');
        await flush();
        expect(a.state.candidates[0]).toMatchObject({ kind: 'telegram', state: 'ready', label: '@riho_m', resolution: { jid: '100200300@tg.x', gateway: 'tg.x' } });
        a.set('@nobody_here');
        await flush();
        transport.fail('gateway', 'translate', 'No Telegram user @nobody_here (item-not-found)');
        await flush();
        expect(a.state.candidates[0]).toMatchObject({ state: 'error', error: 'No Telegram user @nobody_here (item-not-found)' });
    });

    it('never names Telegram while the bridge is not linked: an @username resolves to nothing', async () => {
        const { transport, a } = await adder([TELEGRAM], { 'tg.x': PRESENCE('', 'offline') });
        a.set('@riho_m');
        await flush();
        expect(a.state.candidates).toEqual([]);
        expect(a.state.unreachable).toBe(true);
        expect(transport.calls('gateway', 'translate')).toEqual([]);
        // Linked under Service discovery: the text is asked again.
        transport.event('presence', 'Changed', { acc: ACC, jid: 'tg.x' });
        transport.answer('presence', 'get', PRESENCE('linked'));
        await flush();
        await flush();
        expect(transport.calls('gateway', 'translate')).toEqual([[{ acc: ACC, jid: 'tg.x', address: 'riho_m' }, expect.any(Number)]]);
    });

    it('turns a phone number into the telephone gateway\'s address; a bare number is a Telegram id too', async () => {
        const { transport, a } = await adder([TELEGRAM, SIP], { 'tg.x': PRESENCE('linked') });
        a.set('+372 5550 1234');
        await flush();
        expect(transport.calls('gateway', 'translate')).toEqual([[{ acc: ACC, jid: 'sip.x', address: '+372 5550 1234' }, expect.any(Number)]]);
        transport.answer('gateway', 'translate', '+37255501234@sip.x');
        await flush();
        expect(a.state.candidates.map((c) => [c.kind, c.state, c.resolution?.jid])).toEqual([['sip', 'ready', '+37255501234@sip.x']]);
        a.set('55501234');
        expect(a.state.candidates.map((c) => c.kind)).toEqual(['telegram', 'sip']);
    });

    it('adds from the sheet: the line of what it reaches, the row, Add into the roster', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-add-contact-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('search', 'services', [PEOPLE, MATRIX] as never);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector<HTMLInputElement>('#add-text')!.placeholder).toBe('Address, @username or phone number');
        expect(root.querySelector('.reach')!.textContent).toBe('another.im address · Matrix ID');
        const input = root.querySelector<HTMLInputElement>('#add-text')!;
        input.value = 'riho@another.im';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.sent = [];
        root.querySelector<HTMLButtonElement>('.hit .add')!.click();
        // Added once roster identify has said it is a person's address.
        await flush();
        expect(transport.calls('roster', 'add').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'riho@another.im' }]);
        expect(open).toHaveBeenCalledWith('riho@another.im', ACC);
        expect(root.textContent).not.toContain('Link');
        el.remove();
    });

    it('says where to link Telegram when an @username is typed and the Telegram gateway is not linked, and opens Service discovery at its gateways', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const open = vi.spyOn(store.ui, 'open');
        const el = document.createElement('aim-add-contact-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('search', 'services', [TELEGRAM, SIP] as never);
        await flush();
        await presences(transport, { 'tg.x': PRESENCE('', 'offline') });
        await el.updateComplete;
        const root = el.shadowRoot!;
        const type = async (text: string) => {
            const input = root.querySelector<HTMLInputElement>('#add-text')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        await type('@riho_m');
        expect(root.querySelector('.telegram-unlinked')!.textContent).toContain('Link Telegram under Service discovery to add Telegram contacts.');
        expect(root.querySelector('.unreachable')).toBeNull();
        root.querySelector<HTMLButtonElement>('.telegram-unlinked .open-networks')!.click();
        expect(open).toHaveBeenCalledWith('disco', { acc: ACC, section: 'gateways' });
        // Anything else unreachable is said as before.
        await type('just words');
        expect(root.querySelector('.telegram-unlinked')).toBeNull();
        expect(root.querySelector('.unreachable')).not.toBeNull();
        el.remove();
    });

    it('says nothing of linking where Telegram is linked, or where the server has no Telegram gateway', async () => {
        const linked = await adder([TELEGRAM], { 'tg.x': PRESENCE('linked') });
        linked.a.set('@riho_m');
        expect(linked.a.state.telegramUnlinked).toBe(false);
        const none = await adder([SIP]);
        none.a.set('@riho_m');
        expect(none.a.state).toMatchObject({ telegramUnlinked: false, unreachable: true });
        const unlinked = await adder([TELEGRAM], { 'tg.x': PRESENCE('', 'offline') });
        unlinked.a.set('riho@another.im');
        expect(unlinked.a.state.telegramUnlinked).toBe(false);
        unlinked.a.set('@riho_m');
        expect(unlinked.a.state.telegramUnlinked).toBe(true);
    });
});

describe("Service discovery's gateways to external networks", () => {
    /** The browser on the account's server, its disco answered: the services and the server's own nodes. */
    async function browser(services: unknown[], present: Record<string, ReturnType<typeof PRESENCE>>) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-disco-browser');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: 'ejabberd' }], features: [], forms: [] });
        transport.answer('disco', 'items', [
            ...(services as Array<{ jid: string; name: string }>).map((x) => ({ jid: x.jid, name: x.name, node: '' })),
            { jid: 'another.im', name: 'Announcements', node: 'announce' },
        ]);
        transport.answer('search', 'services', services as never);
        await flush();
        await presences(transport, present);
        await el.updateComplete;
        return { transport, store, el, root: el.shadowRoot! };
    }

    it('lists each gateway first with how it stands: Link… while not linked, Unlink… once linked, the rest through the server', async () => {
        // Gateways that do not register (jabber:iq:register): linked by their ad-hoc commands, the fallback.
        const other = { ...TELEGRAM, jid: 'wa.x', name: 'WhatsApp', type: 'whatsapp', identities: [{ category: 'gateway', type: 'whatsapp', name: 'WhatsApp' }] };
        const { store, el, root } = await browser([PEOPLE, TELEGRAM, other, MATRIX], {
            'tg.x': PRESENCE('', 'offline'),
            'wa.x': PRESENCE('linked as +37255501234'),
        });
        // The gateways before the services, which no longer hold them.
        expect([...root.querySelectorAll('.card')].map((c) => c.classList[1])).toEqual(['gateways', 'items']);
        expect(root.querySelector('.gateways h3')!.textContent).toBe('Gateways to external networks');
        const rows = [...root.querySelectorAll<HTMLElement>('.row.gateway')];
        expect(rows.map((r) => [r.dataset.kind, r.dataset.standing, r.querySelector('.standing')!.textContent])).toEqual([
            ['telegram', 'unlinked', 'Not linked'],
            ['whatsapp', 'linked', 'linked as +37255501234'],
            ['matrix', 'server', 'Through your server'],
        ]);
        expect([...root.querySelectorAll('.row.item .title')].map((n) => n.textContent)).toEqual(['People directory']);
        expect(rows[2]!.querySelector('.link, .unlink')).toBeNull();
        expect(root.querySelector('.unlock')).toBeNull();
        rows[0]!.querySelector<HTMLButtonElement>('.link')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'tg.x', name: 'Telegram', node: 'register' } });
        rows[1]!.querySelector<HTMLButtonElement>('.unlink')!.click();
        await flush();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACC, jid: 'wa.x', node: 'unregister' } });
        // The row itself, and its chevron, look inside the gateway.
        rows[0]!.querySelector<HTMLButtonElement>('.in')!.click();
        await el.updateComplete;
        expect(el.here).toEqual({ jid: 'tg.x', node: '', name: 'Telegram' });
        el.remove();
    });

    it('shows no gateways card where the server reaches no other network', async () => {
        const { store, root, el } = await browser([PEOPLE], {});
        expect(root.querySelector('.card.gateways')).toBeNull();
        expect(gateways(store).list(ACC)).toEqual([]);
        expect([...root.querySelectorAll('.card')].map((c) => c.classList[1])).toEqual(['items']);
        el.remove();
    });
});

describe('whether a server has a people directory', () => {
    it('asks once, and asks again after a failure: after a pause and when the account connects (#45)', async () => {
        vi.useFakeTimers();
        try {
            const { transport, backend } = await fakeBackend();
            const store = new Store(backend);
            const dirs = directories(store);
            transport.sent = [];
            dirs.ensure(ACC);
            dirs.ensure(ACC);
            expect(transport.calls('search', 'services')).toHaveLength(1);
            transport.fail('search', 'services', 'not connected');
            await vi.advanceTimersByTimeAsync(0);
            expect(dirs.has(ACC)).toBeUndefined();
            expect(transport.calls('search', 'services')).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(10_000);
            expect(transport.calls('search', 'services')).toHaveLength(2);
            transport.answer('search', 'services', [PEOPLE] as never);
            await vi.advanceTimersByTimeAsync(0);
            expect(dirs.has(ACC)).toBe(true);
            // Known: no further question, not even on a connect.
            await vi.advanceTimersByTimeAsync(600_000);
            expect(transport.calls('search', 'services')).toHaveLength(2);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('the directory listing', () => {
    const STAGE = {
        status: 'executing',
        sessionid: 's1',
        node: 'list',
        actions: ['complete'],
        default: 'complete',
        notes: [],
        form: {
            type: 'form',
            fields: [
                { var: 'FORM_TYPE', type: 'hidden', value: ['https://ns.another.im/directory/0'] },
                { var: 'name', type: 'text-single', required: true, value: [] },
                { var: 'phone', type: 'text-single', value: [] },
                { var: 'code', type: 'text-single', value: [] },
            ],
        },
    };

    async function listing() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const d = new DirectoryListing(store, ACC);
        transport.answer('setting', 'get', '');
        await flush();
        transport.sent = [];
        return { transport, store, d };
    }

    it('publishes name, phone and code through the directory\'s list command, and the switch follows its answer', async () => {
        const { transport, store, d } = await listing();
        expect(d.listing).toEqual({ phone: '', code: '', listed: false });
        await d.setField('phone', '+372 5123 4567');
        expect(d.listing.phone).toBe('+37251234567');
        expect(transport.calls('adhoc', 'execute')).toEqual([]);
        const on = d.setListed(true);
        expect(d.busy).toBe(true);
        await flush();
        transport.answer('search', 'services', [PEOPLE, TELEGRAM] as never);
        await flush();
        expect(transport.calls('adhoc', 'execute')[0]![0]).toEqual({ acc: ACC, jid: 'people.another.im', node: 'list' });
        transport.answer('adhoc', 'execute', STAGE as never);
        await flush();
        // The form answered: the name, the phone; the empty code left empty.
        expect(transport.calls('adhoc', 'execute')[1]![0]).toEqual({
            acc: ACC,
            jid: 'people.another.im',
            node: 'list',
            sessionid: 's1',
            action: 'complete',
            form: STAGE.form,
            values: { name: 'toomas', phone: '+37251234567', code: '' },
        });
        expect(d.listing.listed).toBe(false);
        transport.answer('adhoc', 'execute', { status: 'completed', sessionid: 's1', notes: [{ type: 'info', body: 'You are listed.' }] });
        await on;
        expect(d.listing).toEqual({ phone: '+37251234567', code: '', listed: true });
        expect(d.busy).toBe(false);
        expect(store.settings.get(listingKey(ACC))).toBe(JSON.stringify({ phone: '+37251234567', code: '', listed: true }));
        // Off: unlist, one stage.
        const off = d.setListed(false);
        await flush();
        transport.answer('search', 'services', [PEOPLE] as never);
        await flush();
        expect(transport.calls('adhoc', 'execute').at(-1)![0]).toEqual({ acc: ACC, jid: 'people.another.im', node: 'unlist' });
        transport.answer('adhoc', 'execute', { status: 'completed', notes: [{ type: 'info', body: 'You are no longer listed.' }] });
        await off;
        expect(d.listing.listed).toBe(false);
    });

    it('leaves the switch where it was, with the directory\'s words, on a refusal', async () => {
        const { transport, d } = await listing();
        const on = d.setListed(true);
        await flush();
        transport.answer('search', 'services', [PEOPLE] as never);
        await flush();
        expect(transport.calls('adhoc', 'execute')[0]![0]).toMatchObject({ jid: 'people.another.im', node: 'list' });
        transport.answer('adhoc', 'execute', { ...STAGE } as never);
        await flush();
        transport.answer('adhoc', 'execute', { status: 'completed', notes: [{ type: 'error', body: 'A personal code has 11 digits.' }] });
        await on;
        expect(d.listing.listed).toBe(false);
        expect(d.error).toBe('A personal code has 11 digits.');
    });

    it('sends nothing where the domain lists no directory, and says so rather than guess people.<domain> (#44)', async () => {
        const { transport, store, d } = await listing();
        const on = d.setListed(true);
        await flush();
        transport.answer('search', 'services', [TELEGRAM] as never);
        await on;
        expect(transport.calls('adhoc', 'execute')).toEqual([]);
        expect(d.listing.listed).toBe(false);
        expect(d.error).toBe('This server has no people directory.');
        // The entries into Find people learn it too.
        expect(directories(store).has(ACC)).toBe(false);
    });

    it("words an unreachable directory as none, never the server's DNS error (#44)", async () => {
        const { transport, d } = await listing();
        const on = d.setListed(true);
        await flush();
        transport.answer('search', 'services', [PEOPLE] as never);
        await flush();
        transport.fail('adhoc', 'execute', 'DNS lookup failed: unknown POSIX error: enoname');
        await on;
        expect(d.error).toBe('This server has no people directory.');
        expect(noDirectory('remote-server-not-found')).toBe(true);
        expect(noDirectory('A personal code has 11 digits.')).toBe(false);
    });

    it('runs a command to its end, and cancels one that will not end', async () => {
        const { transport, backend } = await fakeBackend();
        const done = runCommand(backend, ACC, 'x', 'loop', {}, 1);
        transport.answer('adhoc', 'execute', { status: 'executing', sessionid: 'z', actions: ['next'] } as never);
        await flush();
        expect(transport.calls('adhoc', 'execute')[1]![0]).toEqual({ acc: ACC, jid: 'x', node: 'loop', sessionid: 'z', action: 'next' });
        transport.answer('adhoc', 'execute', { status: 'executing', sessionid: 'z', actions: ['next'] } as never);
        await expect(done).rejects.toThrow('The command did not finish.');
        expect(transport.sent.at(-1)).toEqual(['adhoc', 'execute', { acc: ACC, jid: 'x', node: 'loop', sessionid: 'z', action: 'cancel' }]);
    });
});
