// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { serviceOf } from '../src/state/gateways.js';
import { FILTER_FROM, foldText, identityLine, identityText, identityWords, isOwnNode, itemMatches, serviceWords, type AimDiscoBrowser } from '../src/views/sheets/disco-browser.js';
import type { AimCommandSheet } from '../src/views/command-sheet.js';
import '../src/views/command-sheet.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * Service discovery (disco-browser.ts): the server and what it lists, a
 * level at a time -- the identity in one short line on top, the gateways to
 * external networks and the services first -- with each level's ad-hoc
 * commands and own nodes behind Commands in the bar at the bottom (the
 * user, 2026-10-25: "'Commands' should be button in the popup window - just
 * like in Contacts").
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Shadowed = HTMLElement & { updateComplete: Promise<unknown> };
const COMMANDS = 'http://jabber.org/protocol/commands';

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

async function overMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays };
}

/** The browser alone over a transport the test answers, with a store that only opens sheets. */
async function overFake() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const open = vi.spyOn(store.ui, 'open').mockImplementation(() => 0);
    const el = document.createElement('aim-disco-browser') as AimDiscoBrowser;
    el.store = store;
    el.acc = ACCOUNT;
    document.body.replaceChildren(el);
    await flush();
    return { transport, el, open, root: el.shadowRoot! };
}

const texts = (root: ParentNode, sel: string) => [...root.querySelectorAll(sel)].map((n) => n.textContent!.trim());

describe('Service discovery', () => {
    it('says what it is in one line, lists the gateways and the services first, and keeps the commands and the server nodes behind Commands', async () => {
        const { backend, store, overlays } = await overMock();
        store.ui.open('disco', { acc: ACCOUNT });
        await wait(30);
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-disco-browser') as AimDiscoBrowser & Shadowed;
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.intro')!.textContent).toBe("Your server's services. Click one to look inside.");
        // Where it is: the server's address, in a field to edit; no name over it, no Back.
        expect(root.querySelector<HTMLInputElement>('input.target')!.value).toBe('another.im');
        expect(root.querySelector('.here')).toBeNull();
        expect(root.querySelector('.back')).toBeNull();
        // The identity in one short line under the fields, the raw kind on hover, the features folded beside it.
        await vi.waitFor(() => expect(root.querySelector('.identity .who')?.textContent).toBe('Chat server · ejabberd'), WAIT);
        expect(root.querySelector('.identity')!.getAttribute('title')).toBe('server/im');
        expect(root.querySelector('.ns')).toBeNull();
        expect(root.textContent).not.toContain('urn:xmpp:mam:2');
        expect(root.querySelector('.features-toggle')!.textContent!.trim()).toBe('Features (4)');
        expect(root.querySelector('.features-toggle')!.getAttribute('aria-expanded')).toBe('false');
        // The gateways, then the services; no commands, no server nodes, no identity card among them.
        await vi.waitFor(() => expect([...root.querySelectorAll('.card')].map((c) => c.classList[1])).toEqual(['gateways', 'items']), WAIT);
        expect(root.querySelector('.items h3')!.textContent).toBe('Services');
        expect([...root.querySelectorAll<HTMLElement>('.row.gateway')].map((r) => r.dataset.kind)).toEqual(['telegram', 'sip']);
        const items = [...root.querySelectorAll<HTMLButtonElement>('.row.item')];
        expect(items.map((r) => r.querySelector('.title')!.textContent)).toEqual(['Group chats']);
        expect(items.map((r) => r.querySelector('.sub')!.textContent)).toEqual(['conference.another.im · Chatrooms']);
        expect(root.textContent).not.toContain('Announcements');
        root.querySelector<HTMLButtonElement>('.features-toggle')!.click();
        await el.updateComplete;
        expect(texts(root, '#disco-features li')).toContain('urn:xmpp:mam:2');
        // Commands is the bar's: its page holds the commands, then the server's own nodes.
        const open = root.querySelector<HTMLButtonElement>('.commands-open')!;
        expect(open.textContent!.trim()).toBe('Commands');
        expect(open.disabled).toBe(false);
        open.click();
        await el.updateComplete;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Commands');
        expect(root.querySelector('.back')).not.toBeNull();
        expect(root.querySelector('.commands-open')).toBeNull();
        await vi.waitFor(() =>
            expect(texts(root, '.commands .row.command .title')).toEqual(['Get list of online users', 'Ping', 'Send announcement to all users']), WAIT,
        );
        expect(texts(root, '.nodes .row.node-item .title')).toEqual(['API Commands', 'Announcements', 'Configuration']);
        // A command runs straight away, in the command sheet.
        root.querySelectorAll<HTMLButtonElement>('.row.command')[1]!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({
            kind: 'adhoc',
            props: { acc: ACCOUNT, jid: 'another.im', name: 'another.im', node: 'ping', target: 'another.im', commandName: 'Ping' },
        });
        store.ui.close();
        // Esc (a step back) leaves the page before the sheet.
        expect(store.ui.back()).toBe(true);
        await el.updateComplete;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Service discovery');
        expect(store.ui.state.sheets.at(-1)?.kind).toBe('disco');
        // A node is a level down, its items listed as they are.
        root.querySelector<HTMLButtonElement>('.commands-open')!.click();
        await el.updateComplete;
        root.querySelectorAll<HTMLButtonElement>('.row.node-item')[1]!.click();
        await wait(30);
        await el.updateComplete;
        expect(el.here).toEqual({ jid: 'another.im', node: 'announce', name: 'Announcements' });
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Service discovery');
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await wait(30);
        await el.updateComplete;
        // A level down: the gateway's own words and commands.
        root.querySelector<HTMLButtonElement>('.row.gateway[data-kind=telegram] .look')!.click();
        await wait(30);
        await el.updateComplete;
        expect(el.here.jid).toBe('telegram.example.org');
        // The field follows, with the name over the level.
        expect(root.querySelector<HTMLInputElement>('input.target')!.value).toBe('telegram.example.org');
        expect(root.querySelector('.here')!.textContent).toBe('Telegram');
        expect(root.querySelector('.items h3')!.textContent).toBe('Items');
        expect(root.querySelector('.card.gateways')).toBeNull();
        expect(root.querySelector('.identity .who')!.textContent).toBe('Telegram transport, Group chats · Telegram');
        expect(root.querySelector('.identity')!.getAttribute('title')).toBe('gateway/telegram, conference/text');
        root.querySelector<HTMLButtonElement>('.commands-open')!.click();
        await el.updateComplete;
        await vi.waitFor(() => expect(texts(root, '.row.command .title')).toContain('Telegram status'), WAIT);
        expect(root.querySelector('.card.nodes')).toBeNull();
        // Back leaves the page, then goes up.
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(el.here.jid).toBe('telegram.example.org');
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await wait(30);
        await el.updateComplete;
        expect(el.here.jid).toBe('another.im');
        // An entry that advertises no commands has Commands greyed, saying why.
        root.querySelector<HTMLButtonElement>('.row.gateway[data-kind=sip] .in')!.click();
        await wait(30);
        await el.updateComplete;
        expect(el.here.jid).toBe('sip.another.im');
        await vi.waitFor(() => expect(root.querySelector('.identity')?.getAttribute('title')).toBe('gateway/sip'), WAIT);
        expect(root.querySelector<HTMLButtonElement>('.commands-open')!.disabled).toBe(true);
        expect(root.querySelector('.commands-slot')!.getAttribute('title')).toBe('sip.another.im offers no commands.');
        await backend.stop();
    });

    it('opened at its gateways, scrolls them into view', async () => {
        const { backend, store, overlays } = await overMock();
        const scrolled = vi.fn();
        Element.prototype.scrollIntoView = scrolled;
        store.ui.open('disco', { acc: ACCOUNT, section: 'gateways' });
        await wait(30);
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-disco-browser') as AimDiscoBrowser & Shadowed;
        await vi.waitFor(() => expect(scrolled).toHaveBeenCalled(), WAIT);
        expect(scrolled.mock.contexts[0]).toBe(el.shadowRoot!.querySelector('.card.gateways'));
        await backend.stop();
    });

    it('asks quietly and lists every command on its page, and says when the list failed', async () => {
        const { transport, el, open, root } = await overFake();
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: '' }], features: [COMMANDS], forms: [] });
        transport.answer('disco', 'items', []);
        await flush();
        await el.updateComplete;
        expect(transport.calls('adhoc', 'list')[0]![0]).toEqual({ acc: ACCOUNT, jid: 'another.im' });
        // No software name: the words alone.
        expect(root.querySelector('.identity .who')!.textContent).toBe('Chat server');
        root.querySelector<HTMLButtonElement>('.commands-open')!.click();
        await el.updateComplete;
        expect(root.querySelector('.commands-asking')!.textContent).toBe('Asking…');
        const many = Array.from({ length: 20 }, (_, i) => ({ node: `n${i}`, name: `Command ${i}`, jid: '' }));
        transport.answer('adhoc', 'list', many);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.commands-asking')).toBeNull();
        expect(root.querySelectorAll('.row.command')).toHaveLength(20);
        root.querySelectorAll<HTMLButtonElement>('.row.command')[12]!.click();
        expect(open).toHaveBeenCalledWith('adhoc', {
            acc: ACCOUNT,
            jid: 'another.im',
            name: 'another.im',
            node: 'n12',
            target: 'another.im',
            commandName: 'Command 12',
        });

        // Another browser, whose entity's list fails.
        const second = await overFake();
        second.transport.answer('disco', 'info', { identities: [], features: [COMMANDS], forms: [] });
        second.transport.answer('disco', 'items', []);
        await flush();
        second.transport.fail('adhoc', 'list', 'forbidden');
        await flush();
        await second.el.updateComplete;
        second.root.querySelector<HTMLButtonElement>('.commands-open')!.click();
        await second.el.updateComplete;
        expect(second.root.querySelector('.commands-failed')!.textContent).toContain('Not allowed');
        expect(second.root.querySelectorAll('.row.command')).toHaveLength(0);
    });

    it('greys Commands where the entity offers none, and keeps a publishing service\'s nodes as its items', async () => {
        const { transport, el, root } = await overFake();
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: '' }], features: [COMMANDS], forms: [] });
        transport.answer('disco', 'items', []);
        await flush();
        transport.answer('adhoc', 'list', []);
        await flush();
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.commands-open')!.disabled).toBe(true);
        expect(root.querySelector('.commands-slot')!.getAttribute('title')).toBe('another.im offers no commands.');
        const here = { jid: 'pubsub.x', node: '', name: '' };
        expect(isOwnNode({ jid: 'pubsub.x', node: 'news' }, here, [{ category: 'pubsub', type: 'service' }])).toBe(false);
        expect(isOwnNode({ jid: 'pubsub.x', node: 'news' }, here, [{ category: 'component', type: 'generic' }])).toBe(true);
        expect(isOwnNode({ jid: 'other.x', node: 'news' }, here, [])).toBe(false);
        expect(isOwnNode({ jid: 'pubsub.x', node: '' }, here, [])).toBe(false);
        expect(isOwnNode({ jid: 'pubsub.x', node: 'a/b' }, { ...here, node: 'a' }, [])).toBe(false);
    });

    it('lists no commands for an entity that does not advertise them', async () => {
        const { transport, el, root } = await overFake();
        transport.answer('disco', 'info', { identities: [{ category: 'pubsub', type: 'pep', name: '' }], features: ['urn:xmpp:mam:2'], forms: [] });
        transport.answer('disco', 'items', []);
        await flush();
        await el.updateComplete;
        expect(transport.calls('adhoc', 'list')).toHaveLength(0);
        expect(root.querySelector<HTMLButtonElement>('.commands-open')!.disabled).toBe(true);
        expect(root.querySelector('.identity .who')!.textContent).toBe('Personal publishing');
    });

    it('queries the address typed in its field, and keeps the level shown when that is not an address or does not answer', async () => {
        const { transport, el, root } = await overFake();
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: '' }], features: [], forms: [] });
        transport.answer('disco', 'items', [{ jid: 'conference.another.im', name: 'Rooms', node: '' }]);
        await flush();
        await el.updateComplete;
        const target = root.querySelector<HTMLInputElement>('input.target')!;
        const go = async (jid: string, node = '') => {
            target.value = jid;
            target.dispatchEvent(new Event('input'));
            const n = root.querySelector<HTMLInputElement>('input.node')!;
            n.value = node;
            n.dispatchEvent(new Event('input'));
            await el.updateComplete;
            root.querySelector('form.where')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await el.updateComplete;
        };
        // Not an address: one line, nothing asked, the level stays.
        await go('not an address');
        expect(root.querySelector('.go-error')!.textContent).toBe('That is not an address.');
        expect(transport.calls('disco', 'info')).toHaveLength(1);
        expect(texts(root, '.row.item .title')).toEqual(['Rooms']);
        // Another address: its info and items, then it is the level shown, a level down.
        await go(' pubsub.example.org ', 'princely_musings');
        expect(transport.calls('disco', 'info').at(-1)![0]).toEqual({ acc: ACCOUNT, jid: 'pubsub.example.org', node: 'princely_musings' });
        expect(transport.calls('disco', 'items').at(-1)![0]).toEqual({ acc: ACCOUNT, jid: 'pubsub.example.org', node: 'princely_musings' });
        transport.answer('disco', 'info', { identities: [{ category: 'pubsub', type: 'leaf', name: '' }], features: [], forms: [] });
        transport.answer('disco', 'items', [{ jid: 'pubsub.example.org', name: 'A post', node: 'item1' }]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.go-error')).toBeNull();
        expect(el.here).toEqual({ jid: 'pubsub.example.org', node: 'princely_musings', name: '' });
        expect(target.value).toBe('pubsub.example.org');
        expect(texts(root, '.row.item .title')).toEqual(['A post']);
        expect(root.querySelector('.back')).not.toBeNull();
        // One that answers nothing: its words, the level shown staying.
        await go('gone.example.org');
        transport.fail('disco', 'info', 'remote-server-not-found');
        transport.fail('disco', 'items', 'remote-server-not-found');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.go-error')!.textContent).toContain('gone.example.org did not answer');
        expect(root.querySelector('.go-error')!.textContent).toContain('Server not found');
        expect(el.here.jid).toBe('pubsub.example.org');
        expect(texts(root, '.row.item .title')).toEqual(['A post']);
        // Back returns to the server.
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(el.here.jid).toBe('another.im');
        expect(target.value).toBe('another.im');
    });

    it('filters by name and address, any case, marks and compatibility forms folded', () => {
        expect(foldText('ТЕЛЕГРАМ Ёлка Tõnu Ｔｅｓｔ')).toBe('телеграм елка tonu test');
        const item = { jid: '-1001003268324@telegram.example.org', name: 'Канал Newочём' };
        expect(itemMatches(item, '')).toBe(true);
        expect(itemMatches(item, '   ')).toBe(true);
        expect(itemMatches(item, 'канал')).toBe(true);
        expect(itemMatches(item, 'NEWОЧЕМ')).toBe(true);
        expect(itemMatches(item, ' 1001003268 ')).toBe(true);
        expect(itemMatches(item, 'TELEGRAM.EXAMPLE')).toBe(true);
        expect(itemMatches(item, 'freebsd')).toBe(false);
        expect(itemMatches({ jid: 'upload.another.im', name: '' }, 'file', 'File upload')).toBe(true);
        expect(itemMatches({ jid: 'x@y', name: undefined as unknown as string }, 'x@')).toBe(true);
    });

    it('filters a long list of items as typed, counting them, without asking again; Esc empties it before the sheet', async () => {
        const { transport, el, root } = await overFake();
        const names = ['Т—Ж', 'Telegram Info', 'Russian Business', 'StartAndroid', 'Канал Newочём', 'Pavel Durov', 'Blender_ru: вопрос-ответ.', 'freebsd_ru', 'Грокс', 'Код.ру', 'Типичный программист', 'Mobile Development'];
        expect(names.length).toBeGreaterThan(FILTER_FROM);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [], forms: [] });
        transport.answer('disco', 'items', names.map((name, i) => ({ jid: `-10010${i}@telegram.example.org`, name, node: '' })));
        await flush();
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('#disco-filter')!;
        expect(input.placeholder).toBe('Filter by name or address');
        expect(root.querySelector('.filter > .icon')).not.toBeNull();
        expect(root.querySelector('.filter .count, .filter .clear')).toBeNull();
        expect(texts(root, '.row.item .title')).toHaveLength(names.length);
        const type = async (q: string) => {
            input.value = q;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        await type('RU');
        expect(texts(root, '.row.item .title')).toEqual(['Russian Business', 'Blender_ru: вопрос-ответ.', 'freebsd_ru']);
        expect(root.querySelector('.filter .count')!.textContent).toBe(`3 of ${names.length}`);
        await type('РУ');
        expect(texts(root, '.row.item .title')).toEqual(['Код.ру']);
        await type('-100104@');
        expect(texts(root, '.row.item .title')).toEqual(['Канал Newочём']);
        await type('nothing like it');
        expect(texts(root, '.row.item .title')).toEqual([]);
        expect(root.querySelector('.no-match')!.textContent).toBe('Nothing matches.');
        // The cross empties it.
        root.querySelector<HTMLButtonElement>('.filter .clear')!.click();
        await el.updateComplete;
        expect(input.value).toBe('');
        expect(texts(root, '.row.item .title')).toHaveLength(names.length);
        // Esc empties it first, kept from the sheet; on an empty field it is the sheet's.
        await type('durov');
        expect(texts(root, '.row.item .title')).toEqual(['Pavel Durov']);
        const esc = () => {
            const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true });
            input.dispatchEvent(e);
            return e;
        };
        expect(esc().defaultPrevented).toBe(true);
        await el.updateComplete;
        expect(input.value).toBe('');
        expect(texts(root, '.row.item .title')).toHaveLength(names.length);
        expect(esc().defaultPrevented).toBe(false);
        // Filtering never asked the gateway again.
        expect(transport.calls('disco', 'items')).toHaveLength(1);
        expect(transport.calls('disco', 'info')).toHaveLength(1);
    });

    it('keeps a short list without a filter', async () => {
        const { transport, el, root } = await overFake();
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: '' }], features: [], forms: [] });
        transport.answer('disco', 'items', [{ jid: 'conference.another.im', name: 'Rooms', node: '' }]);
        await flush();
        await el.updateComplete;
        expect(texts(root, '.row.item .title')).toEqual(['Rooms']);
        expect(root.querySelector('#disco-filter')).toBeNull();
    });

    it('has words for the common identities and falls back to the raw kind', () => {
        expect(identityLine([{ category: 'server', type: 'im', name: 'ejabberd' }])).toBe('Chat server · ejabberd');
        expect(identityLine([{ category: 'conference', type: 'text', name: 'Group chats' }])).toBe('Group chats');
        expect(identityLine([{ category: 'component', type: 'generic', name: 'apushd' }, { category: 'pubsub', type: 'service', name: '' }])).toBe(
            'apushd (component/generic), Publishing service',
        );
        expect(identityText({ category: 'gateway', type: 'sip', name: 'Telephone' })).toEqual({ kind: 'gateway/sip', name: 'Telephone' });
        expect(identityWords('server', 'im')).toBe('Chat server');
        expect(identityWords('pubsub', 'pep')).toBe('Personal publishing');
        expect(identityWords('conference', 'text')).toBe('Group chats');
        expect(identityWords('proxy', 'bytestreams')).toBe('File transfer proxy');
        expect(identityWords('store', 'file')).toBe('File upload');
        expect(identityWords('gateway', 'matrix')).toBe('Matrix transport');
        expect(identityWords('gateway', 'sip')).toBe('Telephone transport');
        expect(identityWords('directory', 'user')).toBe('People directory');
        expect(identityWords('component', 'generic')).toBe('');
        expect(serviceWords(serviceOf({ jid: 'x', identities: [{ category: 'component', type: 'generic' }, { category: 'store', type: 'file' }] }))).toBe(
            'File upload',
        );
        expect(serviceWords(serviceOf({ jid: 'x', identities: [{ category: 'component', type: 'generic' }] }))).toBe('component/generic');
        expect(serviceWords(serviceOf({ jid: 'x', category: 'conference', type: 'text' }))).toBe('Group chats');
        expect(serviceWords(serviceOf({ jid: 'x', identities: [{ category: 'component', type: 'generic' }] }), false)).toBe('');
    });
});

describe('the command sheet opened on one command', () => {
    it('runs it at the JID its list named, headed by its name', async () => {
        const { transport, backend } = await fakeBackend();
        const el = document.createElement('aim-command-sheet') as AimCommandSheet;
        el.store = { backend } as unknown as Store;
        el.acc = ACCOUNT;
        el.jid = 'pavel@another.im';
        el.name = 'Pavel';
        el.node = 'set-status';
        el.target = 'pavel@another.im/desk';
        el.commandName = 'Set my status';
        document.body.replaceChildren(el);
        await flush();
        await el.updateComplete;
        expect(transport.calls('adhoc', 'execute')[0]![0]).toEqual({ acc: ACCOUNT, jid: 'pavel@another.im/desk', node: 'set-status' });
        expect(el.shadowRoot!.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Set my status');
    });
});
