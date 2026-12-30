// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { RoomDiscovery, domainRoomService, domainRoomServices, isMucService, mucServices, ownRoomServices, probeRoom, rememberService, rememberedServices } from '../src/state/room-discovery.js';
import { forgetLocal } from '../src/state/local-keys.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { LINK_ASK_MS, chatActions, joinErrorText, joinFailure, roomGate, roomStatusLine } from '../src/state/chat-actions.js';
import { BackendError } from '../src/protocol/backend.js';
import { setLanguage } from '../src/i18n/index.js';
import type { ChatEntry } from '../src/protocol/model.js';
import '../src/views/room-gate.js';
import { JOIN_WAIT_MS, readTyped } from '../src/views/room-sheet.js';
import '../src/views/contacts.js';
import '../src/views/rooms.js';
import '../src/views/notifications-sheet.js';
import '../src/views/preferences.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { WAIT } from './timing.js';

const ACC = 'ann@another.im';
const DISCUSS = 'discuss@conference.another.im';
/** discuss@'s row while its service is not the one listed: its address's name. */
const DISCUSS_ROW = 'discuss';

describe('RoomDiscovery', () => {
    it('asks a service for its rooms, in its order, and the default nick', async () => {
        const { transport, backend } = await fakeBackend();
        const d = new RoomDiscovery(backend, ACC);
        d.requestDefaultNick();
        d.discover('conference.x');
        expect(transport.sent).toEqual([
            ['bookmarks', 'default_nick', { acc: ACC }, expect.any(Number)],
            ['muc', 'discover_rooms', { acc: ACC, jid: 'conference.x' }, expect.any(Number)],
        ]);
        expect(d.state.loading).toBe(true);
        transport.answer('bookmarks', 'default_nick', 'ann');
        transport.answer('muc', 'discover_rooms', [
            { jid: 'b@conference.x', name: 'B', occupants: 3 },
            { jid: 'a@conference.x' },
        ]);
        await flush();
        expect(d.state).toMatchObject({ defaultNick: 'ann', loading: false, loaded: true });
        expect(d.state.rooms).toEqual([
            { jid: 'b@conference.x', name: 'B', occupants: 3 },
            { jid: 'a@conference.x', name: '', occupants: 0 },
        ]);
    });

    it('drops the answer to a discovery it has moved on from, and shows a refusal', async () => {
        const { transport, backend } = await fakeBackend();
        const d = new RoomDiscovery(backend, ACC);
        d.discover('one.x');
        const [, first] = transport.calls('muc', 'discover_rooms')[0]!;
        d.discover('two.x');
        transport.deliver(['result', first!, [{ jid: 'late@one.x' }]]);
        await flush();
        expect(d.state.rooms).toEqual([]);
        transport.fail('muc', 'discover_rooms', 'remote-server-not-found');
        await flush();
        expect(d.state).toMatchObject({ loading: false, loaded: false, error: 'Server not found' });
    });
});

describe('probeRoom', () => {
    it('is a room when disco#info names a conference identity, and not on anything else or a failure', async () => {
        const { transport, backend } = await fakeBackend();
        const room = probeRoom(backend, ACC, 'r@conference.x');
        expect(transport.calls('disco', 'info').at(-1)![0]).toEqual({ acc: ACC, jid: 'r@conference.x' });
        transport.answer('disco', 'info', { identities: [{ category: 'conference', type: 'text', name: 'r' }], features: [] });
        expect(await room).toBe(true);
        const person = probeRoom(backend, ACC, 'mira@example.org');
        transport.answer('disco', 'info', { identities: [{ category: 'account', type: 'registered' }], features: [] });
        expect(await person).toBe(false);
        const gone = probeRoom(backend, ACC, 'nobody@conference.x');
        transport.fail('disco', 'info', 'item-not-found');
        expect(await gone).toBe(false);
    });
});

const MUC_INFO = { identities: [{ category: 'conference', type: 'text', name: 'Rooms' }], features: ['http://jabber.org/protocol/muc'] };
const OWN = [{ jid: 'conference.another.im', identities: [{ category: 'conference', type: 'text' }], features: ['http://jabber.org/protocol/muc'] }];
const POND = { jid: 'pond@conference.another.im', name: 'The duck pond', occupants: 12 };
const TACKY = { jid: 'tacky@conference.another.im', name: 'tacky', occupants: 4 };

/** Answer the newest request for `module.method` whose `jid` is this one. */
function reply(transport: FakeTransport, module: string, method: string, jid: string, value: JsonValue) {
    const c = transport.calls(module, method).filter(([a]) => a.jid === jid).at(-1);
    if (!c || c[1] === undefined) throw new Error(`no ${module}.${method} for ${jid}`);
    transport.deliver(['result', c[1], value]);
}

async function asked(transport: FakeTransport, module: string, method: string, jid: string) {
    await vi.waitFor(() => expect(transport.calls(module, method).some(([a]) => a.jid === jid)).toBe(true), WAIT);
}

describe('readTyped', () => {
    it('tells a name, an address, a link with its token, and words apart', () => {
        expect(readTyped('  ')).toEqual({ kind: 'empty' });
        expect(readTyped('Tacky')).toEqual({ kind: 'name', text: 'Tacky' });
        expect(readTyped('Pond@Conference.another.im/me')).toEqual({ kind: 'address', jid: 'pond@conference.another.im', local: 'pond', domain: 'conference.another.im' });
        expect(readTyped('xmpp:club@conference.example.org?join;password=duck')).toEqual({ kind: 'link', jid: 'club@conference.example.org', password: 'duck', uri: 'xmpp:club@conference.example.org?join;password=duck' });
        expect(readTyped('xmpp:pond@conference.another.im?join')).toEqual({ kind: 'link', jid: 'pond@conference.another.im', password: '', uri: 'xmpp:pond@conference.another.im?join' });
        expect(readTyped('duck pond')).toEqual({ kind: 'words', text: 'duck pond' });
        expect(readTyped('pond@')).toEqual({ kind: 'words', text: 'pond@' });
    });
});

describe('room services', () => {
    it("finds the own service by the domain walk, else by the domain's disco#items, and never guesses", async () => {
        const { transport, backend } = await fakeBackend();
        const walk = ownRoomServices(backend, ACC);
        transport.answer('search', 'services', OWN);
        expect(await walk).toEqual(['conference.another.im']);

        const fallback = ownRoomServices(backend, ACC);
        transport.answer('search', 'services', []);
        await asked(transport, 'disco', 'info', 'another.im');
        reply(transport, 'disco', 'info', 'another.im', { identities: [{ category: 'server', type: 'im' }], features: [] });
        await asked(transport, 'disco', 'items', 'another.im');
        reply(transport, 'disco', 'items', 'another.im', [
            { jid: 'another.im', name: 'Announcements', node: 'announce' },
            { jid: 'upload.another.im', name: '', node: '' },
            { jid: 'rooms.another.im', name: '', node: '' },
        ]);
        await asked(transport, 'disco', 'info', 'rooms.another.im');
        reply(transport, 'disco', 'info', 'upload.another.im', { identities: [{ category: 'store', type: 'file' }], features: [] });
        reply(transport, 'disco', 'info', 'rooms.another.im', MUC_INFO);
        expect(await fallback).toEqual(['rooms.another.im']);
        // The domain's own node is no service.
        expect(transport.calls('disco', 'info').filter(([a]) => a.jid === 'another.im')).toHaveLength(1);

        const none = domainRoomService(backend, ACC, 'nowhere.example');
        transport.fail('disco', 'info', 'remote-server-not-found');
        await asked(transport, 'disco', 'items', 'nowhere.example');
        transport.fail('disco', 'items', 'remote-server-not-found');
        expect(await none).toBe('');
    });

    const GW_BOTH = {
        jid: 'telegram.example.org',
        identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }, { category: 'conference', type: 'text', name: '' }],
        features: ['jabber:iq:gateway', 'jabber:iq:register', 'http://jabber.org/protocol/muc'],
    };
    const GW_FEATURE = { jid: 'telegram.example.org', identities: [{ category: 'gateway', type: 'telegram' }], features: ['jabber:iq:register', 'http://jabber.org/protocol/muc'] };
    const UPLOAD = { jid: 'upload.another.im', identities: [{ category: 'store', type: 'file' }], features: ['urn:xmpp:http:upload:0'] };

    it('keeps every room service of the server, its MUC first and gateways after, a gateway listed first or by the MUC feature alone', () => {
        expect(isMucService(GW_BOTH)).toBe(true);
        expect(isMucService(GW_FEATURE)).toBe(true);
        expect(isMucService(UPLOAD)).toBe(false);
        // A server that names the MUC feature is still no room service.
        expect(isMucService({ identities: [{ category: 'server', type: 'im' }], features: ['http://jabber.org/protocol/muc'] })).toBe(false);
        expect(mucServices([GW_BOTH, UPLOAD, ...OWN], 'another.im')).toEqual(['conference.another.im', 'telegram.example.org']);
        expect(mucServices([GW_FEATURE, ...OWN, { ...OWN[0]!, jid: 'Conference.another.im' }], 'Another.im')).toEqual(['conference.another.im', 'telegram.example.org']);
        // No conference.<domain>: the first plain one leads, the gateway still after.
        expect(mucServices([GW_BOTH, { ...OWN[0]!, jid: 'rooms.another.im' }], 'another.im')).toEqual(['rooms.another.im', 'telegram.example.org']);
        expect(mucServices([GW_FEATURE], 'another.im')).toEqual(['telegram.example.org']);
    });

    it("lists a gateway that serves rooms beside the MUC from the walk and from the domain's disco#items (Openfire)", async () => {
        const { transport, backend } = await fakeBackend();
        const walk = ownRoomServices(backend, ACC);
        transport.answer('search', 'services', [GW_BOTH, UPLOAD, ...OWN]);
        expect(await walk).toEqual(['conference.another.im', 'telegram.example.org']);

        const items = domainRoomServices(backend, ACC, 'another.im');
        await asked(transport, 'disco', 'info', 'another.im');
        reply(transport, 'disco', 'info', 'another.im', { identities: [{ category: 'server', type: 'im' }], features: ['http://jabber.org/protocol/disco#info'] });
        await asked(transport, 'disco', 'items', 'another.im');
        reply(transport, 'disco', 'items', 'another.im', [
            { jid: 'telegram.example.org', name: 'Telegram', node: '' },
            { jid: 'conference.another.im', name: 'Public chatrooms', node: '' },
            { jid: 'search.another.im', name: 'User search', node: '' },
        ]);
        await asked(transport, 'disco', 'info', 'search.another.im');
        reply(transport, 'disco', 'info', 'telegram.example.org', GW_FEATURE);
        reply(transport, 'disco', 'info', 'conference.another.im', MUC_INFO);
        reply(transport, 'disco', 'info', 'search.another.im', { identities: [{ category: 'directory', type: 'user' }], features: ['jabber:iq:search'] });
        expect(await items).toEqual(['conference.another.im', 'telegram.example.org']);
    });

    it('takes a domain that is a room service itself as it is', async () => {
        const { transport, backend } = await fakeBackend();
        const found = domainRoomService(backend, ACC, 'Conference.Example.org');
        reply(transport, 'disco', 'info', 'conference.example.org', MUC_INFO);
        expect(await found).toBe('conference.example.org');
        expect(transport.calls('disco', 'items')).toEqual([]);
    });

    it('remembers the services used per account, latest first, and forgets them with the account', () => {
        localStorage.clear();
        rememberService(ACC, 'conference.example.org');
        rememberService(ACC, 'muc.xmpp.org');
        rememberService(ACC, 'Conference.example.org');
        rememberService('bob@another.im', 'muc.xmpp.org');
        expect(rememberedServices(ACC)).toEqual(['conference.example.org', 'muc.xmpp.org']);
        forgetLocal(ACC);
        expect(rememberedServices(ACC)).toEqual([]);
        expect(rememberedServices('bob@another.im')).toEqual(['muc.xmpp.org']);
        localStorage.clear();
    });
});

describe('<aim-room-sheet> Join', () => {
    async function mounted(opts: { rooms?: JsonValue; own?: boolean; services?: JsonValue } = {}) {
        localStorage.clear();
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-room-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const type = async (id: string, value: string) => {
            const input = root.querySelector<HTMLInputElement>(id)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        const settle = async () => {
            await flush();
            await el.updateComplete;
        };
        let closed = 0;
        el.addEventListener('close', () => closed++);
        if (opts.own !== false) {
            transport.answer('bookmarks', 'default_nick', 'ann');
            transport.answer('search', 'services', opts.services ?? OWN);
            await asked(transport, 'muc', 'discover_rooms', 'conference.another.im');
            transport.answer('muc', 'discover_rooms', opts.rooms ?? [TACKY, POND]);
            await settle();
        }
        const rows = () => [...root.querySelectorAll<HTMLButtonElement>('.found .pick')].map((b) => b.querySelector('.l1')!.textContent!.trim());
        const hint = () => root.querySelector('.kind-hint')!.textContent!.trim();
        const submit = async () => {
            root.querySelector<HTMLFormElement>('#join-room')!.requestSubmit();
            await settle();
        };
        return { transport, store, el, root, type, settle, rows, hint, submit, closed: () => closed };
    }

    it("lists the own server's rooms at once, its service found by disco and not shown as a guess", async () => {
        const { transport, el, root, rows, settle } = await mounted({ own: false });
        expect(root.querySelector('#join-room-service')).toBeNull();
        expect(root.querySelector('.hint')!.textContent).toBe('Looking for rooms…');
        expect(transport.calls('muc', 'discover_rooms')).toEqual([]);
        transport.answer('search', 'services', OWN);
        await asked(transport, 'muc', 'discover_rooms', 'conference.another.im');
        await settle();
        expect(root.querySelector('.hint')!.textContent).toBe('Asking conference.another.im…');
        transport.answer('muc', 'discover_rooms', [TACKY, POND]);
        await settle();
        // The suggested room of the account's server on top (another.im: discuss@).
        expect(rows()).toEqual([DISCUSS_ROW, 'tacky', 'The duck pond']);
        expect(root.querySelector('.listed:not(.suggested) .count')!.textContent!.trim()).toBe('4');
        // One service: no chips.
        expect(root.querySelector('.chips')).toBeNull();
        el.remove();
    });

    it('says so when the server names no room service, and a name then has nowhere to go', async () => {
        const { transport, el, root, type, settle } = await mounted({ own: false });
        transport.answer('search', 'services', []);
        await asked(transport, 'disco', 'info', 'another.im');
        transport.fail('disco', 'info', 'item-not-found');
        await asked(transport, 'disco', 'items', 'another.im');
        reply(transport, 'disco', 'items', 'another.im', []);
        await settle();
        await settle();
        expect(root.querySelector('.hint')!.textContent).toBe('Your server lists no room service.');
        await type('#join-room-jid', 'tacky');
        expect(root.querySelector<HTMLButtonElement>('.join')!.disabled).toBe(true);
        el.remove();
    });

    it('filters the list by name and address as one types, Enter taking the first match', async () => {
        const { transport, el, root, type, rows, hint, submit } = await mounted();
        await type('#join-room-jid', 'duck');
        // No room is named "duck" itself: it could be made.
        expect(rows()).toEqual(['The duck pond', 'Create room “duck”']);
        expect(root.querySelector('.pick.on .l1')!.textContent).toBe('The duck pond');
        // A row is highlighted: no address line.
        expect(hint()).toBe('');
        await type('#join-room-jid', 'conference.another');
        expect(rows().slice(0, 3)).toEqual([DISCUSS_ROW, 'tacky', 'The duck pond']);
        await type('#join-room-jid', 'duck');
        transport.sent = [];
        await submit();
        expect(transport.calls('bookmarks', 'item')[0]![0]).toEqual({ acc: ACC, jid: 'pond@conference.another.im', autojoin: 1, nick: 'ann' });
        el.remove();
    });

    it('moves the highlight with the arrows, up past the first to the typed name', async () => {
        const { transport, el, root, type, hint, submit } = await mounted();
        await type('#join-room-jid', 't');
        const input = root.querySelector<HTMLInputElement>('#join-room-jid')!;
        const key = async (k: string) => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
            await el.updateComplete;
        };
        expect(root.querySelector('.pick.on .l1')!.textContent).toBe(DISCUSS_ROW);
        await key('ArrowDown');
        expect(root.querySelector('.pick.on .l1')!.textContent).toBe('tacky');
        await key('ArrowUp');
        await key('ArrowUp');
        expect(root.querySelector('.pick.on')).toBeNull();
        expect(hint()).toBe('Joins t@conference.another.im');
        transport.sent = [];
        await submit();
        expect(transport.calls('bookmarks', 'item')[0]![0]).toMatchObject({ jid: 't@conference.another.im' });
        el.remove();
    });

    it('joins a bare name on the own service, shown under the field, and offers to create it', async () => {
        const { transport, store, el, root, type, rows, hint, submit, closed } = await mounted();
        await type('#join-room-jid', 'Fresh');
        expect(hint()).toBe('Joins fresh@conference.another.im');
        expect(rows()).toEqual(['Create room “Fresh”']);
        expect(root.querySelector('.pick.on')).toBeNull();
        transport.sent = [];
        await submit();
        expect(transport.calls('bookmarks', 'item')[0]![0]).toEqual({ acc: ACC, jid: 'fresh@conference.another.im', autojoin: 1, nick: 'ann' });
        // Waiting on the first answer: in, and the sheet goes.
        expect(root.querySelector('.join')!.textContent!.trim()).toBe('Joining…');
        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: 'fresh@conference.another.im', state: 'joined', reason: '', error: '' });
        await flush();
        expect(closed()).toBe(1);
        void store;
        el.remove();
    });

    it('hands a name no listed room has to Create, in the same dialog', async () => {
        const { el, root, type, closed, settle } = await mounted();
        await type('#join-room-jid', 'Duck club');
        root.querySelector<HTMLButtonElement>('.pick.create')!.click();
        await settle();
        expect(closed()).toBe(0);
        expect(root.querySelector('.mode-create')!.classList.contains('on')).toBe(true);
        expect(root.querySelector<HTMLInputElement>('#create-room-name')!.value).toBe('Duck club');
        // Back to Join with it; a listed room's own name is no new room.
        root.querySelector<HTMLButtonElement>('.mode-join')!.click();
        await settle();
        expect(root.querySelector<HTMLInputElement>('#join-room-jid')!.value).toBe('Duck club');
        await type('#join-room-jid', 'tacky');
        expect(root.querySelector('.pick.create')).toBeNull();
        el.remove();
    });

    // review13 APP-5: a XEP-0488 token joins through libtacky's join_by_link once; the bookmark every device syncs keeps no token.
    it('joins a pasted link with its token by the link, the bookmark without the token', async () => {
        const { transport, el, type, hint, submit, settle } = await mounted();
        const uri = 'xmpp:club@conference.example.org?join;password=duck';
        await type('#join-room-jid', uri);
        expect(hint()).toBe('');
        transport.sent = [];
        await submit();
        // Whether "duck" is the room's own password, kept as before join_by_link, or a token: the room's disco#info says.
        expect(transport.calls('disco', 'info').at(-1)![0]).toEqual({ acc: ACC, jid: 'club@conference.example.org' });
        transport.answer('disco', 'info', { features: ['muc_passwordprotected', 'urn:xmpp:muc-token-invite:0'] });
        await settle();
        expect(transport.calls('muc', 'join_by_link')[0]![0]).toEqual({ acc: ACC, uri, nick: 'ann' });
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
        transport.answer('muc', 'join_by_link', 'club@conference.example.org');
        await settle();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'club@conference.example.org', autojoin: 1, nick: 'ann' }]);
        expect(transport.calls('muc', 'room_info')).toEqual([]);
        el.remove();
    });

    describe('the bookmark of a room joined by a link with a password', () => {
        const ROOM = 'club@conference.example.org';
        const OWN = { jid: ROOM, fetched: true, password_protected: true, features: ['muc_passwordprotected'] };
        const items = (transport: Awaited<ReturnType<typeof mounted>>['transport']) => transport.calls('bookmarks', 'item').map(([a]) => a);
        async function joining() {
            const m = await mounted();
            await m.type('#join-room-jid', `xmpp:${ROOM}?join;password=duck`);
            m.transport.sent = [];
            await m.submit();
            return m;
        }

        it('has the password as it goes out, with the answer of the join: the room is asked before it', async () => {
            const { transport, el, settle } = await joining();
            expect(transport.calls('muc', 'join_by_link')).toEqual([]);
            transport.answer('disco', 'info', { features: OWN.features });
            await settle();
            expect(items(transport)).toEqual([]);
            transport.answer('muc', 'join_by_link', ROOM);
            await settle();
            expect(items(transport)).toEqual([{ acc: ACC, jid: ROOM, autojoin: 1, nick: 'ann', password: 'duck' }]);
            expect(transport.calls('muc', 'room_info')).toEqual([]);
            el.remove();
        });

        it('goes out as the join is answered where the room took too long to say, and gets the password when it does', async () => {
            const { transport, el, settle } = await joining();
            await vi.waitFor(() => expect(transport.calls('muc', 'join_by_link')).toHaveLength(1), { timeout: LINK_ASK_MS + 2000 });
            transport.answer('muc', 'join_by_link', ROOM);
            await settle();
            expect(items(transport)).toEqual([{ acc: ACC, jid: ROOM, autojoin: 1, nick: 'ann' }]);
            transport.answer('disco', 'info', { features: OWN.features });
            await settle();
            expect(items(transport).slice(1)).toEqual([{ acc: ACC, jid: ROOM, password: 'duck' }]);
            el.remove();
        });

        it('asks a room that says nothing to one outside again from inside', async () => {
            const { transport, el, settle } = await joining();
            transport.fail('disco', 'info', 'forbidden');
            await settle();
            transport.answer('muc', 'join_by_link', ROOM);
            await settle();
            expect(items(transport)).toHaveLength(1);
            expect(transport.calls('muc', 'room_info')).toHaveLength(1);
            transport.answer('muc', 'room_info', OWN);
            await settle();
            expect(items(transport).slice(1)).toEqual([{ acc: ACC, jid: ROOM, password: 'duck' }]);
            el.remove();
        });

        it('is not written again for the password once the room was left', async () => {
            const { transport, store, el, settle } = await joining();
            transport.fail('disco', 'info', 'forbidden');
            await settle();
            transport.answer('muc', 'join_by_link', ROOM);
            await settle();
            chatActions(store).removeBookmark(ACC, ROOM);
            transport.answer('muc', 'room_info', OWN);
            await settle();
            expect(items(transport)).toHaveLength(1);
            el.remove();
        });
    });

    it('says the characters of a nick a server refused, by the condition', async () => {
        const { transport, store, el, type, submit, settle } = await mounted();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.advanced')!.click();
        await settle();
        await type('#join-room-nick', 'ann 🦆');
        await type('#join-room-jid', 'xmpp:club@conference.example.org?join;password=old');
        await submit();
        transport.answer('disco', 'info', { features: ['muc_passwordprotected'] });
        await settle();
        transport.fail('muc', 'join_by_link', 'Неверный адрес', { condition: 'jid-malformed', type: 'modify' });
        await settle();
        expect(store.ui.state.toast).toContain('🦆');
        el.remove();
    });

    it('says an expired invite link and keeps no bookmark', async () => {
        const { transport, store, el, type, submit, settle } = await mounted();
        await type('#join-room-jid', 'xmpp:club@conference.example.org?join;password=old');
        transport.sent = [];
        await submit();
        transport.answer('disco', 'info', { features: ['muc_passwordprotected'] });
        await settle();
        transport.fail('muc', 'join_by_link', 'The invite link has expired');
        await settle();
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
        expect(store.ui.state.toast).toContain('The invite link has expired');
        el.remove();
    });

    it('joins a plain room link as before', async () => {
        const { transport, el, type, submit } = await mounted();
        await type('#join-room-jid', 'xmpp:club@conference.example.org?join');
        transport.sent = [];
        await submit();
        expect(transport.calls('muc', 'join_by_link')).toEqual([]);
        expect(transport.calls('bookmarks', 'item')[0]![0]).toEqual({ acc: ACC, jid: 'club@conference.example.org', autojoin: 1, nick: 'ann' });
        el.remove();
    });

    it("lists another server's rooms from its domain alone, and keeps it as a chip", async () => {
        const { transport, el, root, type, rows, settle } = await mounted();
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await settle();
        await type('#join-room-server', 'example.org');
        root.querySelector<HTMLFormElement>('form.other')!.requestSubmit();
        await asked(transport, 'disco', 'info', 'example.org');
        reply(transport, 'disco', 'info', 'example.org', { identities: [{ category: 'server', type: 'im' }], features: [] });
        await asked(transport, 'disco', 'items', 'example.org');
        reply(transport, 'disco', 'items', 'example.org', [{ jid: 'conference.example.org', name: 'Rooms', node: '' }]);
        await asked(transport, 'disco', 'info', 'conference.example.org');
        reply(transport, 'disco', 'info', 'conference.example.org', MUC_INFO);
        await asked(transport, 'muc', 'discover_rooms', 'conference.example.org');
        transport.answer('muc', 'discover_rooms', [{ jid: 'lobby@conference.example.org', name: 'Example lobby', occupants: 7 }]);
        await settle();
        expect(rows()).toEqual([DISCUSS_ROW, 'Example lobby']);
        expect(rememberedServices(ACC)).toEqual(['conference.example.org']);
        const chips = [...root.querySelectorAll<HTMLButtonElement>('.chip-service')];
        expect(chips.map((c) => [c.textContent!.trim(), c.getAttribute('aria-pressed')])).toEqual([
            ['conference.another.im', 'false'],
            ['conference.example.org', 'true'],
        ]);
        // No "Create room" on another server's service: New public channel makes rooms on one's own.
        await type('#join-room-jid', 'newroom');
        expect(rows()).toEqual([]);
        // Back to the own server by its chip.
        chips[0]!.click();
        await asked(transport, 'muc', 'discover_rooms', 'conference.another.im');
        el.remove();
    });

    it("shows every room service of the own server as a chip at once, a gateway's after the MUC", async () => {
        const gateway = {
            jid: 'telegram.example.org',
            identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }, { category: 'conference', type: 'text', name: '' }],
            features: ['jabber:iq:gateway', 'http://jabber.org/protocol/muc'],
        };
        const { transport, el, root, rows, type, settle } = await mounted({ services: [gateway, ...OWN] });
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await settle();
        const chips = () => [...root.querySelectorAll<HTMLButtonElement>('.chip-service')];
        expect(chips().map((c) => [c.textContent!.trim(), c.getAttribute('aria-pressed')])).toEqual([
            ['conference.another.im', 'true'],
            ['telegram.example.org', 'false'],
        ]);
        chips()[1]!.click();
        await asked(transport, 'muc', 'discover_rooms', 'telegram.example.org');
        transport.answer('muc', 'discover_rooms', [{ jid: '-100123@telegram.example.org', name: 'Telegram Info', occupants: 0 }]);
        await settle();
        expect(rows()).toEqual([DISCUSS_ROW, 'Telegram Info']);
        // The gateway's chip is the server's own, not remembered as another server's; no rooms are made on it.
        expect(rememberedServices(ACC)).toEqual([]);
        await type('#join-room-jid', 'newroom');
        expect(rows()).toEqual([]);
        el.remove();
    });

    // review13 APP-6: an address at a domain whose lookup found no room service is joined as typed, never kept as a chip.
    it('keeps no chip for a domain with no room service', async () => {
        const { transport, el, root, type, submit, settle } = await mounted();
        await type('#join-room-jid', 'tacky@example.org');
        await asked(transport, 'disco', 'info', 'example.org');
        reply(transport, 'disco', 'info', 'example.org', { identities: [{ category: 'server', type: 'im' }], features: [] });
        await asked(transport, 'disco', 'items', 'example.org');
        reply(transport, 'disco', 'items', 'example.org', []);
        await settle();
        await submit();
        expect(transport.calls('bookmarks', 'item').at(-1)![0]).toMatchObject({ jid: 'tacky@example.org', autojoin: 1 });
        expect(rememberedServices(ACC)).toEqual([]);
        expect(root.querySelectorAll('.chip-service').length).toBe(0);
        el.remove();
    });

    it('says when a server has no rooms', async () => {
        const { transport, el, root, type, settle } = await mounted();
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await settle();
        await type('#join-room-server', 'person@nowhere.example');
        root.querySelector<HTMLFormElement>('form.other')!.requestSubmit();
        await asked(transport, 'disco', 'info', 'nowhere.example');
        reply(transport, 'disco', 'info', 'nowhere.example', { identities: [{ category: 'server', type: 'im' }], features: [] });
        await asked(transport, 'disco', 'items', 'nowhere.example');
        reply(transport, 'disco', 'items', 'nowhere.example', []);
        await settle();
        await settle();
        expect(root.querySelector('form.other .error')!.textContent).toBe('No rooms on nowhere.example.');
        el.remove();
    });

    it("resolves name@server through that server's room service, also when Join comes first", async () => {
        const { transport, el, type, hint, settle, submit } = await mounted();
        await type('#join-room-jid', 'lobby@example.org');
        // Enter before the lookup: the join waits for it.
        transport.sent = [];
        await submit();
        await asked(transport, 'disco', 'info', 'example.org');
        await settle();
        expect(hint()).toBe('Looking up example.org…');
        reply(transport, 'disco', 'info', 'example.org', { identities: [{ category: 'server', type: 'im' }], features: [] });
        await asked(transport, 'disco', 'items', 'example.org');
        reply(transport, 'disco', 'items', 'example.org', [{ jid: 'conference.example.org', name: '', node: '' }]);
        await asked(transport, 'disco', 'info', 'conference.example.org');
        reply(transport, 'disco', 'info', 'conference.example.org', MUC_INFO);
        await vi.waitFor(() => expect(transport.calls('bookmarks', 'item')[0]?.[0]).toMatchObject({ jid: 'lobby@conference.example.org' }), WAIT);
        // Remembered for the next time.
        expect(rememberedServices(ACC)).toEqual(['conference.example.org']);
        el.remove();
    });

    it('shows the resolved address once looked up', async () => {
        const { transport, el, type, hint, settle } = await mounted();
        await type('#join-room-jid', 'lobby@example.org');
        await asked(transport, 'disco', 'info', 'example.org');
        reply(transport, 'disco', 'info', 'example.org', { identities: [{ category: 'server', type: 'im' }], features: [] });
        await asked(transport, 'disco', 'items', 'example.org');
        reply(transport, 'disco', 'items', 'example.org', [{ jid: 'conference.example.org', name: '', node: '' }]);
        await asked(transport, 'disco', 'info', 'conference.example.org');
        reply(transport, 'disco', 'info', 'conference.example.org', MUC_INFO);
        await vi.waitFor(async () => {
            await settle();
            expect(hint()).toBe('Joins lobby@conference.example.org');
        }, WAIT);
        el.remove();
    });

    it('keeps the server, nickname and password under Advanced, the nick the default unless one was typed', async () => {
        const { transport, el, root, type, settle, submit } = await mounted();
        expect(root.querySelector('#join-room-nick')).toBeNull();
        expect(root.querySelector('#join-room-password')).toBeNull();
        expect(root.querySelector('.chip-service')).toBeNull();
        const more = root.querySelector<HTMLButtonElement>('.advanced')!;
        expect(more.getAttribute('aria-expanded')).toBe('false');
        more.click();
        await settle();
        expect(root.querySelector<HTMLInputElement>('#join-room-nick')!.value).toBe('ann');
        expect([...root.querySelectorAll('.chip-service')].map((c) => c.textContent!.trim())).toEqual(['conference.another.im']);
        await type('#join-room-nick', 'annie');
        await type('#join-room-password', 'pw');
        await type('#join-room-jid', 'pond@conference.another.im');
        transport.sent = [];
        await submit();
        expect(transport.calls('bookmarks', 'item')[0]![0]).toEqual({ acc: ACC, jid: 'pond@conference.another.im', autojoin: 1, nick: 'annie', password: 'pw' });
        el.remove();
    });

    it('warns under the nickname, and beside Advanced while it is shut, for characters some servers refuse (🍄, not ♥)', async () => {
        const { el, root, type, settle } = await mounted();
        expect(root.querySelector('.nick-warn')).toBeNull();
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await settle();
        await type('#join-room-nick', '🍄 ann');
        expect(root.querySelector('#join-room-nick-warn')!.textContent).toBe('Some servers, including ejabberd, refuse these characters: 🍄');
        await type('#join-room-nick', '♥ ann');
        expect(root.querySelector('.nick-warn')).toBeNull();
        await type('#join-room-nick', '🪚 ann');
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await settle();
        expect(root.querySelector('.nick-warn')!.textContent).toBe('Nickname: Some servers, including ejabberd, refuse these characters: 🪚');
        el.remove();
    });

    it("takes the other account's default nick when the account is switched, and no late answer of the first", async () => {
        localStorage.clear();
        const BOB = 'bob@example.org';
        const nickOf = (transport: FakeTransport, acc: string) => transport.calls('bookmarks', 'default_nick').filter(([a]) => a.acc === acc).at(-1)![1]!;
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        store.state.accounts = [ACC, BOB];
        const el = document.createElement('aim-room-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const settle = async () => {
            await flush();
            await el.updateComplete;
        };
        const pick = async (acc: string) => {
            root.querySelector('aim-account-select')!.dispatchEvent(new CustomEvent('change', { detail: acc }));
            await settle();
        };
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await settle();
        const nick = () => root.querySelector<HTMLInputElement>('#join-room-nick')!.value;
        transport.deliver(['result', nickOf(transport, ACC), 'pavel']);
        await settle();
        expect(nick()).toBe('pavel');
        // Another identity: its own default, not the first account's.
        await pick(BOB);
        expect(nick()).toBe('');
        transport.deliver(['result', nickOf(transport, BOB), 'shade']);
        await settle();
        expect(nick()).toBe('shade');
        // Back to the first while its answer is out, then on to the second
        // again: the first account's late answer fills nothing.
        await pick(ACC);
        const late = nickOf(transport, ACC);
        await pick(BOB);
        transport.deliver(['result', late, 'pavel']);
        await settle();
        expect(nick()).toBe('');
        // A nick typed by hand stays across a switch.
        const input = root.querySelector<HTMLInputElement>('#join-room-nick')!;
        input.value = 'mine';
        input.dispatchEvent(new Event('input'));
        await pick(ACC);
        expect(nick()).toBe('mine');
        el.remove();
    });

    it('asks for the password, focused and out of Advanced, when the room wants one, and closes on any other answer', async () => {
        const { transport, el, root, type, settle, submit, closed } = await mounted();
        await type('#join-room-jid', 'pond@conference.another.im');
        await submit();
        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: 'pond@conference.another.im', state: 'joining', reason: '', error: '' });
        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: 'pond@conference.another.im', state: 'error', reason: 'A password is required', error: 'not-authorized' });
        await settle();
        await settle();
        expect(closed()).toBe(0);
        expect(root.querySelector('.advanced')!.getAttribute('aria-expanded')).toBe('false');
        expect(root.querySelector('.password-error')!.textContent).toBe('This room needs a password, or the one saved is wrong.');
        expect(el.shadowRoot!.activeElement?.id).toBe('join-room-password');
        await type('#join-room-password', 'duck');
        expect(root.querySelector('.password-error')).toBeNull();
        transport.sent = [];
        root.querySelector<HTMLInputElement>('#join-room-password')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        expect(transport.calls('bookmarks', 'item')[0]![0]).toMatchObject({ jid: 'pond@conference.another.im', password: 'duck' });
        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: 'pond@conference.another.im', state: 'error', reason: '', error: 'forbidden' });
        await flush();
        expect(closed()).toBe(1);
        el.remove();
    });

    it('leaves the outcome to the row when no answer comes in time', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const { el, type, submit, closed } = await mountedNow();
            await type('#join-room-jid', 'pond@conference.another.im');
            await submit();
            expect(closed()).toBe(0);
            await vi.advanceTimersByTimeAsync(JOIN_WAIT_MS + 10);
            expect(closed()).toBe(1);
            el.remove();
        } finally {
            vi.useRealTimers();
        }

        async function mountedNow() {
            const { transport, backend } = await fakeBackend();
            const store = new Store(backend);
            const el = document.createElement('aim-room-sheet');
            el.store = store;
            el.acc = ACC;
            document.body.appendChild(el);
            await el.updateComplete;
            transport.answer('search', 'services', OWN);
            await vi.advanceTimersByTimeAsync(0);
            const root = el.shadowRoot!;
            let n = 0;
            el.addEventListener('close', () => n++);
            return {
                el,
                type: async (id: string, value: string) => {
                    const input = root.querySelector<HTMLInputElement>(id)!;
                    input.value = value;
                    input.dispatchEvent(new Event('input'));
                    await el.updateComplete;
                },
                submit: async () => root.querySelector<HTMLFormElement>('#join-room')!.requestSubmit(),
                closed: () => n,
            };
        }
    });

    // review13 APP-7: a name typed by hand is not disco-probed at each prefix; the whole address is, on leaving the field.
    it('asks nothing of a partial address typed by hand, and the whole one on leaving the field', async () => {
        const { transport, el, root, settle } = await mounted();
        const input = root.querySelector<HTMLInputElement>('#join-room-jid')!;
        const full = 'lobby@conference.another.im';
        for (let i = 1; i <= full.length; i++) {
            input.value = full.slice(0, i);
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        }
        await new Promise((r) => setTimeout(r, 400));
        await settle();
        const probed = () => transport.calls('disco', 'info').map(([a]) => String(a.jid ?? '')).filter((j) => j.includes('@'));
        expect(probed()).toEqual([]);
        input.dispatchEvent(new Event('blur'));
        await settle();
        expect(probed()).toEqual([full]);
        el.remove();
    });

    it('says Room under the field once the typed address answers as one', async () => {
        const { transport, el, type, hint, settle } = await mounted();
        await type('#join-room-jid', 'other@conference.another.im');
        await asked(transport, 'disco', 'info', 'other@conference.another.im');
        reply(transport, 'disco', 'info', 'other@conference.another.im', { identities: [{ category: 'conference', type: 'text' }], features: [] });
        await settle();
        expect(hint()).toBe('Room');
        el.remove();
    });
});

describe('<aim-room-sheet> Join Follow (MUC/Sub)', () => {
    async function typed(room: string, mucsub: boolean) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const opened: string[] = [];
        store.openChat = async (jid: string) => void opened.push(jid);
        const el = document.createElement('aim-room-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        transport.answer('bookmarks', 'default_nick', 'ann');
        transport.answer('search', 'services', OWN);
        await flush();
        const input = root.querySelector<HTMLInputElement>('#join-room-jid')!;
        input.value = room;
        input.dispatchEvent(new Event('input'));
        const service = room.split('@')[1]!;
        if (service !== 'conference.another.im') {
            // A server not known yet: its room service is asked first.
            await asked(transport, 'disco', 'info', service);
            reply(transport, 'disco', 'info', service, MUC_INFO);
        }
        await vi.waitFor(() => expect(transport.calls('mucsub', 'supported').at(-1)?.[0]).toEqual({ acc: ACC, jid: service }), WAIT);
        transport.answer('mucsub', 'supported', mucsub);
        await flush();
        await el.updateComplete;
        return { transport, el, root, opened };
    }

    it('offers Follow beside Join where the service speaks MUC/Sub: subscribed with the nick, the chat opened', async () => {
        const { transport, el, root, opened } = await typed('pond@conference.another.im', true);
        const follow = root.querySelector<HTMLButtonElement>('.follow')!;
        expect(follow.textContent!.trim()).toBe('Follow');
        expect([...root.querySelectorAll('[slot=actions]')].map((b) => b.textContent!.trim())).toEqual(['Cancel', 'Follow', 'Join']);
        let closed = 0;
        el.addEventListener('close', () => closed++);
        follow.click();
        expect(closed).toBe(1);
        // Bookmarked first, for our other devices (libtacky 1.5), and nothing joined.
        await vi.waitFor(() => expect(transport.calls('bookmarks', 'get')).toHaveLength(1), WAIT);
        transport.answer('bookmarks', 'get', []);
        await vi.waitFor(() => expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'pond@conference.another.im', nick: 'ann', autojoin: 0 }]), WAIT);
        expect(transport.calls('mucsub', 'subscribe')).toEqual([]);
        transport.answer('bookmarks', 'item', '');
        await vi.waitFor(() => expect(transport.calls('mucsub', 'subscribe').at(-1)?.[0]).toEqual({ acc: ACC, jid: 'pond@conference.another.im', nick: 'ann' }), WAIT);
        transport.answer('mucsub', 'subscribe', '');
        await vi.waitFor(() => expect(opened).toEqual(['pond@conference.another.im?join']), WAIT);
        el.remove();
    });

    it('offers no Follow where the service does not', async () => {
        const { el, root } = await typed('room@muc.prosody.example', false);
        expect(root.querySelector('.follow')).toBeNull();
        expect(root.querySelector('.join')).toBeTruthy();
        el.remove();
    });
});

// Lane UJ, 2026-11-23: one dialog for Join and Create, MUX and classic rooms alike.
describe('<aim-room-sheet> one dialog for MUX and classic rooms', () => {
    const MUX = [{ jid: 'mux.another.im', name: 'Rooms', may_create: true }];
    async function opened(mode: 'join' | 'create', withMux = true) {
        localStorage.clear();
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const shown: string[] = [];
        store.openChat = async (jid: string) => void shown.push(jid);
        const el = document.createElement('aim-room-sheet');
        el.store = store;
        el.acc = ACC;
        el.mode = mode;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const settle = async () => {
            await flush();
            await el.updateComplete;
        };
        if (mode === 'join') transport.answer('bookmarks', 'default_nick', 'ann');
        transport.answer('search', 'services', OWN);
        await vi.waitFor(() => expect(transport.calls('mux', 'services').length).toBe(1), WAIT);
        transport.answer('mux', 'services', withMux ? MUX : []);
        await settle();
        await settle();
        const rows = () => [...root.querySelectorAll('.found .pick .l1')].map((l) => l.textContent!.trim());
        const chips = () => [...root.querySelectorAll('.chip-service')].map((c) => c.textContent!.trim() + (c.getAttribute('aria-pressed') === 'true' ? '*' : ''));
        const click = async (sel: string) => {
            root.querySelector<HTMLElement>(sel)!.click();
            await settle();
        };
        const type = async (sel: string, value: string) => {
            const input = root.querySelector<HTMLInputElement>(sel)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await settle();
        };
        return { transport, store, el, root, settle, rows, chips, click, type, shown };
    }

    it("lists the server's MUX service first, the classic one a chip under Advanced", async () => {
        const { transport, el, rows, chips, click, settle } = await opened('join');
        await vi.waitFor(() => expect(transport.calls('mux', 'rooms').at(-1)?.[0]).toEqual({ acc: ACC, service: 'mux.another.im' }), WAIT);
        expect(transport.calls('muc', 'discover_rooms')).toEqual([]);
        transport.answer('mux', 'rooms', [{ jid: 'another@mux.another.im', name: 'Another IM', members: 42 }]);
        await settle();
        expect(rows()).toEqual([DISCUSS_ROW, 'Another IM']);
        await click('.advanced');
        expect(chips()).toEqual(['mux.another.im*', 'conference.another.im']);
        await click('.chip-service:nth-child(2)');
        await asked(transport, 'muc', 'discover_rooms', 'conference.another.im');
        el.remove();
    });

    it('falls back to the classic service where the server has no MUX', async () => {
        const { transport, el } = await opened('join', false);
        await asked(transport, 'muc', 'discover_rooms', 'conference.another.im');
        expect(transport.calls('mux', 'rooms')).toEqual([]);
        el.remove();
    });

    it('puts discuss@ on top for an another.im account: one tap, then Join, and the room is open', async () => {
        const { transport, el, root, rows, click, settle, shown } = await opened('join');
        expect(rows()[0]).toBe(DISCUSS_ROW);
        expect(root.querySelector('.pick.suggested .count')!.textContent!.trim()).toBe('Suggested');
        await click('.pick.suggested');
        expect(root.querySelector<HTMLInputElement>('#join-room-jid')!.value).toBe(DISCUSS);
        transport.sent = [];
        root.querySelector<HTMLFormElement>('#join-room')!.requestSubmit();
        await settle();
        // A classic room, though MUX is the default service: its bookmark, no mux join.
        expect(transport.calls('mux', 'join')).toEqual([]);
        expect(transport.calls('bookmarks', 'item')[0]![0]).toEqual({ acc: ACC, jid: DISCUSS, autojoin: 1, nick: 'ann' });
        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: DISCUSS, state: 'joined', reason: '', error: '' });
        await settle();
        expect(shown).toEqual([`${DISCUSS}?join`]);
        el.remove();
    });

    it('joins a room on the MUX service by mux join and opens it', async () => {
        const { transport, el, root, type, settle, shown } = await opened('join');
        await type('#join-room-jid', 'bikes');
        expect(root.querySelector('.kind-hint')!.textContent!.trim()).toBe('Joins bikes@mux.another.im');
        root.querySelector<HTMLFormElement>('#join-room')!.requestSubmit();
        await vi.waitFor(() => expect(transport.calls('mux', 'join').at(-1)?.[0]).toEqual({ acc: ACC, room: 'bikes@mux.another.im' }), WAIT);
        transport.answer('mux', 'join', { nick: 'ann' });
        await vi.waitFor(() => expect(shown).toEqual(['bikes@mux.another.im?join']), WAIT);
        void settle;
        el.remove();
    });

    it('keeps Create to a name; Advanced holds the MUX address, description, who can join, channels and listing', async () => {
        const { transport, el, root, type, click, chips } = await opened('create');
        expect([...root.querySelectorAll('#create-room input')].length).toBe(1);
        expect(root.querySelector('input.slug')).toBeNull();
        expect(root.querySelector('select.join-model')).toBeNull();
        await type('#create-room-name', 'Bike club');
        await click('.advanced');
        expect(chips()).toEqual(['mux.another.im*', 'conference.another.im']);
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('bike-club');
        expect([...root.querySelectorAll('select.join-model option')].map((o) => (o as HTMLOptionElement).value)).toEqual(['open', 'knock', 'invite', 'closed']);
        expect(root.querySelectorAll('select.template option').length).toBe(3);
        expect(root.querySelector('input.listed')).not.toBeNull();
        root.querySelector<HTMLFormElement>('#create-room')!.requestSubmit();
        await vi.waitFor(() => expect(transport.calls('mux', 'create').at(-1)?.[0]).toMatchObject({ acc: ACC, service: 'mux.another.im', name: 'Bike club', slug: 'bike-club', join_model: 'invite', template: 'private-group', public: false }), WAIT);
        el.remove();
    });

    it("makes a classic room on the classic chip: invited (members, encrypted) or anyone (a channel at its address)", async () => {
        const { el, root, type, click } = await opened('create');
        await click('.advanced');
        await click('.chip-service:nth-child(2)');
        expect([...root.querySelectorAll('select.join-model option')].map((o) => (o as HTMLOptionElement).value)).toEqual(['invite', 'open']);
        expect(root.querySelector('.add-members')).not.toBeNull();
        expect(root.querySelector('input.slug')).toBeNull();
        const model = root.querySelector<HTMLSelectElement>('select.join-model')!;
        model.value = 'open';
        model.dispatchEvent(new Event('change'));
        await type('#create-room-name', 'Kohvik Tallinn');
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('kohvik-tallinn');
        expect([...root.querySelectorAll('.address-row .affix')].map((a) => a.textContent).join()).toBe('@conference.another.im');
        expect(root.querySelector('.add-members')).toBeNull();
        el.remove();
    });
});

describe('a room that wants a password, from its chat', () => {
    it('offers Enter password…, asks for it hidden, and joins with it', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const chat = { jid: 'club@conference.example.org?join', groupchat: true, room_state: 'error', room_error: 'not-authorized' } as unknown as ChatEntry;
        const gate = roomGate(chat, true);
        expect(gate).toMatchObject({ failed: true, password: true });
        const el = document.createElement('aim-room-gate');
        el.store = store;
        el.acc = ACC;
        el.jid = chat.jid;
        el.gate = gate;
        document.body.appendChild(el);
        await el.updateComplete;
        const ask = el.shadowRoot!.querySelector<HTMLButtonElement>('.password')!;
        expect(ask.textContent!.trim()).toBe('Enter password…');
        ask.click();
        const d = store.ui.state.dialog as { type: string; secret?: boolean; resolve: (v: string | null) => void };
        expect(d).toMatchObject({ type: 'prompt', secret: true });
        transport.sent = [];
        d.resolve('duck');
        await flush();
        expect(transport.calls('bookmarks', 'item')[0]![0]).toMatchObject({ acc: ACC, jid: chat.jid, autojoin: 1, password: 'duck' });
        el.remove();
    });
});

describe('the pencil\'s and the settings menus', () => {
    // The user, 2026-10-10: "saved messages, join room, etc goes to write
    // message ... and preferneces and notifications go from burger to
    // account menu".
    it('lists the ways to a chat (the chat with oneself is My profile\'s since 2026-10-27), and nothing in the settings menu but Install app where offered', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void transport;
        expect(menuItems('compose', {}, store).map((i) => i.label)).toEqual(['Join room…', 'Invite a contact…']);
        // Notifications and Preferences are Settings in the account menu now (account-menu.ts).
        expect(menuItems('settings', {}, store).map((i) => i.label)).toEqual([]);
    });
});

describe('a nick the server cannot read (libtacky nick-not-accepted)', () => {
    const NOT_ACCEPTED = 'The server does not accept this nickname. Try one without emoji.';
    const room = { jid: 'club@conference.example.org?join', groupchat: true, room_state: 'error', room_error: 'nick-not-accepted', room_reason: 'The server does not accept this nickname' } as unknown as ChatEntry;

    it('says so in the room, offers another nick, and never shows the raw code', () => {
        expect(joinFailure(room)).toBe(NOT_ACCEPTED);
        expect(roomGate(room, true)).toMatchObject({ why: NOT_ACCEPTED, failed: true, nick: true });
        expect(roomStatusLine(room)).toContain(NOT_ACCEPTED);
    });

    it('a refused join\'s toast text: nick_not_accepted in words, any other refusal as it came', () => {
        expect(joinErrorText(new BackendError('muc', 'join_by_link', 'nick_not_accepted'))).toBe(NOT_ACCEPTED);
        expect(joinErrorText(new Error('nick_not_accepted'))).toBe(NOT_ACCEPTED);
        expect(joinErrorText(new BackendError('muc', 'join_by_link', 'The invite link has expired'))).toBe('The invite link has expired');
    });

    it('in every language', async () => {
        const want = {
            ru: 'Сервер не принимает этот ник. Попробуйте без эмодзи.',
            uk: 'Сервер не приймає цей нік. Спробуйте без емодзі.',
            et: 'Server ei luba seda hüüdnime. Proovi ilma emojideta.',
            es: 'El servidor no acepta este apodo. Prueba sin emoji.',
        } as const;
        try {
            for (const [lang, text] of Object.entries(want)) {
                await setLanguage(lang as keyof typeof want);
                expect(joinFailure(room)).toBe(text);
                expect(joinErrorText(new Error('nick_not_accepted'))).toBe(text);
            }
        } finally {
            await setLanguage('en');
        }
    });
});
