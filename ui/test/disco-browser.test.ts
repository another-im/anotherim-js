// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { serviceOf } from '../src/state/gateways.js';
import { identityText, identityWords, serviceWords, type AimDiscoBrowser } from '../src/views/sheets/disco-browser.js';
import type { AimCommandSheet } from '../src/views/command-sheet.js';
import '../src/views/command-sheet.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Service discovery (disco-browser.ts): the server and what it lists, a
 * level at a time, with each level's ad-hoc commands in a card of their own
 * -- the former "Server commands" (the user, 2026-10-19) -- and an intro
 * saying what the window is.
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
    const open = vi.fn();
    const el = document.createElement('aim-disco-browser') as AimDiscoBrowser;
    el.store = { backend, ui: { open } } as unknown as Store;
    el.acc = ACCOUNT;
    document.body.replaceChildren(el);
    await flush();
    return { transport, el, open, root: el.shadowRoot! };
}

const texts = (root: ParentNode, sel: string) => [...root.querySelectorAll(sel)].map((n) => n.textContent!.trim());

describe('Service discovery', () => {
    it('says what it is, names the server and its services in words, and runs the server commands from its own card', async () => {
        const { backend, store, overlays } = await overMock();
        store.ui.open('disco', { acc: ACCOUNT });
        await wait(30);
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-disco-browser') as AimDiscoBrowser & Shadowed;
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.intro')!.textContent).toContain('Everything your server offers');
        // Where it is: the server's address, in a field to edit; no name over it, no Back.
        expect(root.querySelector<HTMLInputElement>('input.target')!.value).toBe('another.im');
        expect(root.querySelector('.here')).toBeNull();
        expect(root.querySelector('.back')).toBeNull();
        // The services first, then the commands, then the identity with the features folded under it.
        await vi.waitFor(() => expect(root.querySelector('.row.item .sub')?.textContent).toBe('conference.another.im · Chatrooms'));
        expect([...root.querySelectorAll('.card')].map((c) => c.classList[1])).toEqual(['items', 'commands', 'identities']);
        expect(root.querySelector('.items h3')!.textContent).toBe('Services');
        // Each service by what it is, in words, its address under it.
        const items = [...root.querySelectorAll<HTMLButtonElement>('.row.item')];
        expect(items.map((r) => r.querySelector('.title')!.textContent)).toEqual(['Group chats', 'People directory', 'Telegram transport', 'Telephone transport']);
        expect(items.map((r) => r.querySelector('.sub')!.textContent)).toEqual([
            'conference.another.im · Chatrooms',
            'people.another.im · People on another.im',
            'telegram.another.im',
            'sip.another.im',
        ]);
        // No namespace on the first screen: the features are folded.
        expect(root.querySelector('.ns')).toBeNull();
        expect(root.textContent).not.toContain('urn:xmpp:mam:2');
        expect(root.querySelector('.features-toggle .title')!.textContent).toBe('Features (4)');
        expect(root.querySelector('.features-toggle')!.getAttribute('aria-expanded')).toBe('false');
        // Identity in words, the raw kind beside it, the software under it.
        const id = root.querySelector('.identity')!;
        expect(id.querySelector('.title')!.textContent).toBe('Chat server');
        expect(id.querySelector('.sub')!.textContent).toBe('ejabberd');
        expect(id.querySelector('.value')!.textContent).toBe('server/im');
        await vi.waitFor(() =>
            expect(texts(root, '.commands .row.command .title')).toEqual(['Get list of online users', 'Ping', 'Send announcement to all users']),
        );
        expect(root.querySelector('.commands .desc')!.textContent).toContain('3 commands');
        expect(root.querySelector('.commands-toggle')).toBeNull();
        root.querySelector<HTMLButtonElement>('.features-toggle')!.click();
        await el.updateComplete;
        expect(texts(root, '#disco-features li')).toContain('urn:xmpp:mam:2');
        // A command runs straight away, in the command sheet.
        root.querySelectorAll<HTMLButtonElement>('.row.command')[1]!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({
            kind: 'adhoc',
            props: { acc: ACCOUNT, jid: 'another.im', name: 'another.im', node: 'ping', target: 'another.im', commandName: 'Ping' },
        });
        store.ui.close();
        // A level down: the gateway's own words and commands.
        items[2]!.click();
        await wait(30);
        await el.updateComplete;
        expect(el.here.jid).toBe('telegram.another.im');
        // The field follows, with the name the server gave over the level.
        expect(root.querySelector<HTMLInputElement>('input.target')!.value).toBe('telegram.another.im');
        expect(root.querySelector('.here')!.textContent).toBe('Telegram');
        expect(root.querySelector('.items h3')!.textContent).toBe('Items');
        expect(root.querySelector('.identity .title')!.textContent).toBe('Telegram transport');
        expect(root.querySelector('.identity .value')!.textContent).toBe('gateway/telegram');
        await vi.waitFor(() => expect(texts(root, '.row.command .title')).toContain('Unlock your Telegram session'));
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await wait(30);
        await el.updateComplete;
        expect(el.here.jid).toBe('another.im');
        // An entry that advertises no commands has no Commands card.
        root.querySelectorAll<HTMLButtonElement>('.row.item')[3]!.click();
        await wait(30);
        await el.updateComplete;
        expect(el.here.jid).toBe('sip.another.im');
        await vi.waitFor(() => expect(root.querySelector('.identity .value')?.textContent).toBe('gateway/sip'));
        expect(root.querySelector('.card.commands')).toBeNull();
        await backend.stop();
    });

    it('asks quietly, folds a long list behind Show all, and says when the list failed', async () => {
        const { transport, el, open, root } = await overFake();
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: '' }], features: [COMMANDS], forms: [] });
        transport.answer('disco', 'items', []);
        await flush();
        await el.updateComplete;
        expect(transport.calls('adhoc', 'list')[0]![0]).toEqual({ acc: ACCOUNT, jid: 'another.im' });
        expect(root.querySelector('.commands-asking')!.textContent).toBe('Asking…');
        // No software name: no subtitle under the words.
        expect(root.querySelector('.identity .sub')).toBeNull();
        const many = Array.from({ length: 20 }, (_, i) => ({ node: `n${i}`, name: `Command ${i}`, jid: '' }));
        transport.answer('adhoc', 'list', many);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.commands-asking')).toBeNull();
        expect(root.querySelector('.commands .desc')!.textContent).toContain('20 commands');
        expect(root.querySelectorAll('.row.command')).toHaveLength(8);
        root.querySelector<HTMLButtonElement>('.commands-toggle')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('.row.command')).toHaveLength(20);
        expect(root.querySelector('.commands-toggle .title')!.textContent).toBe('Show fewer');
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
        expect(second.root.querySelector('.commands-failed')!.textContent).toContain('forbidden');
        expect(second.root.querySelectorAll('.row.command')).toHaveLength(0);
    });

    it('lists no commands for an entity that does not advertise them', async () => {
        const { transport, el, root } = await overFake();
        transport.answer('disco', 'info', { identities: [{ category: 'pubsub', type: 'pep', name: '' }], features: ['urn:xmpp:mam:2'], forms: [] });
        transport.answer('disco', 'items', []);
        await flush();
        await el.updateComplete;
        expect(transport.calls('adhoc', 'list')).toHaveLength(0);
        expect(root.querySelector('.card.commands')).toBeNull();
        expect(root.querySelector('.identity .title')!.textContent).toBe('Personal publishing');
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
        expect(root.querySelector('.go-error')!.textContent).toContain('remote-server-not-found');
        expect(el.here.jid).toBe('pubsub.example.org');
        expect(texts(root, '.row.item .title')).toEqual(['A post']);
        // Back returns to the server.
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(el.here.jid).toBe('another.im');
        expect(target.value).toBe('another.im');
    });

    it('has words for the common identities and falls back to the raw kind', () => {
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
