// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { RoomDiscovery, probeRoom } from '../src/state/room-discovery.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { defaultService } from '../src/views/join-room-sheet.js';
import '../src/views/contacts.js';
import '../src/views/rooms.js';
import '../src/views/notifications-sheet.js';
import '../src/views/preferences.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';
import type { JsonValue } from '../src/protocol/frames.js';

const ACC = 'ann@another.im';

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
        expect(d.state).toMatchObject({ loading: false, loaded: false, error: 'remote-server-not-found' });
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

/** A `search services` entry for a room service (conference/text, XEP-0045). */
function muc(jid: string) {
    return { jid, identities: [{ category: 'conference', type: 'text' }], features: ['http://jabber.org/protocol/muc'] };
}

describe('<aim-join-room-sheet>', () => {
    async function mounted(services: JsonValue | null = [muc('conference.another.im')]) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-join-room-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        if (services !== null) {
            transport.answer('search', 'services', services);
            await flush();
            await el.updateComplete;
        }
        const type = async (id: string, value: string) => {
            const input = root.querySelector<HTMLInputElement>(id)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        return { transport, el, root, type };
    }

    it('says Room under the box once the typed address answers as one', async () => {
        const { transport, el, root, type } = await mounted();
        await type('#join-room-jid', 'pond@conference.another.im');
        expect(root.querySelector('.kind-hint')).toBeNull();
        // Asked once the typing pauses.
        await vi.waitFor(() => expect(transport.calls('disco', 'info').at(-1)?.[0]).toEqual({ acc: ACC, jid: 'pond@conference.another.im' }), WAIT);
        transport.answer('disco', 'info', { identities: [{ category: 'conference', type: 'text' }], features: [] });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.kind-hint')!.textContent).toBe('Room');
        el.remove();
    });

    it('fills the announced service and the default nick unless one was typed', async () => {
        expect(defaultService('ann@another.im')).toBe('conference.another.im');
        const { transport, el, root } = await mounted();
        expect(root.querySelector<HTMLInputElement>('#join-room-service')!.value).toBe('conference.another.im');
        transport.answer('bookmarks', 'default_nick', 'ann');
        await flush();
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('#join-room-nick')!.value).toBe('ann');
        el.remove();
    });

    it('fills the service the server announces, not conference.<domain>, the others as suggestions (#119)', async () => {
        const { transport, el, root } = await mounted(null);
        const box = () => root.querySelector<HTMLInputElement>('#join-room-service')!;
        // Nothing guessed while it is found out.
        expect(box().value).toBe('');
        expect(box().placeholder).toBe('Looking up…');
        transport.answer('search', 'services', [
            { jid: 'upload.yax.im', identities: [{ category: 'store', type: 'file' }], features: [] },
            muc('chat.yax.im'),
            muc('muc.yax.im'),
        ]);
        await flush();
        await el.updateComplete;
        expect(box().value).toBe('chat.yax.im');
        expect(box().placeholder).toBe('');
        expect(box().getAttribute('list')).toBe('join-room-services');
        expect([...root.querySelectorAll('#join-room-services option')].map((o) => o.getAttribute('value'))).toEqual(['chat.yax.im', 'muc.yax.im']);
        root.querySelector<HTMLFormElement>('form.field')!.requestSubmit();
        expect(transport.calls('muc', 'discover_rooms')[0]![0]).toEqual({ acc: ACC, jid: 'chat.yax.im' });
        el.remove();
    });

    it('waits for the walk when the list is not in yet, and guesses conference.<domain> only when the server names none', async () => {
        const { transport, el, root } = await mounted(null);
        const box = () => root.querySelector<HTMLInputElement>('#join-room-service')!;
        transport.answer('search', 'services', []);
        await flush();
        // A fresh walk asked for, its report awaited.
        expect(transport.calls('search', 'services').at(-1)![0]).toEqual({ acc: ACC, refresh: 1 });
        transport.answer('search', 'services', []);
        await flush();
        await el.updateComplete;
        expect(box().value).toBe('');
        transport.event('search', 'Services', { acc: ACC, services: [{ jid: 'upload.another.im', identities: [{ category: 'store', type: 'file' }], features: [] }] });
        await flush();
        await el.updateComplete;
        expect(box().value).toBe('conference.another.im');
        expect(box().hasAttribute('list')).toBe(false);
        el.remove();
    });

    it('keeps a service typed while the announced one was being found', async () => {
        const { transport, el, root, type } = await mounted(null);
        await type('#join-room-service', 'rooms.example.org');
        transport.answer('search', 'services', [muc('chat.another.im')]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('#join-room-service')!.value).toBe('rooms.example.org');
        el.remove();
    });

    it('discovers, fills the room from a pick, and joins through the bookmark', async () => {
        const { transport, el, root, type } = await mounted();
        await type('#join-room-nick', 'annie');
        transport.answer('bookmarks', 'default_nick', 'ann');
        await flush();
        root.querySelector<HTMLFormElement>('form.field')!.requestSubmit();
        expect(transport.calls('muc', 'discover_rooms')[0]![0]).toEqual({ acc: ACC, jid: 'conference.another.im' });
        transport.answer('muc', 'discover_rooms', [{ jid: 'pond@conference.another.im', name: 'Pond', occupants: 12 }]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.count')!.textContent!.trim()).toBe('12');
        root.querySelector<HTMLButtonElement>('.listed')!.click();
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('#join-room-jid')!.value).toBe('pond@conference.another.im');
        await type('#join-room-password', 'pw');
        let closed = 0;
        el.addEventListener('close', () => closed++);
        transport.sent = [];
        root.querySelector<HTMLFormElement>('#join-room')!.requestSubmit();
        expect(transport.sent).toEqual([
            [
                'bookmarks',
                'item',
                { acc: ACC, jid: 'pond@conference.another.im', autojoin: 1, nick: 'annie', password: 'pw' },
            ],
        ]);
        expect(closed).toBe(1);
        el.remove();
    });

    it('will not join without a plausible room and a nick, and says why the list is empty', async () => {
        const { transport, el, root, type } = await mounted();
        const join = root.querySelector<HTMLButtonElement>('.join')!;
        await type('#join-room-jid', 'Pond@Conference.another.im?join');
        expect(join.disabled).toBe(true);
        await type('#join-room-nick', 'ann');
        expect(join.disabled).toBe(false);
        expect(root.querySelector('.hint')!.textContent).toBe('Type a room address, or Discover what a service hosts.');
        root.querySelector<HTMLFormElement>('form.field')!.requestSubmit();
        transport.answer('muc', 'discover_rooms', []);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.hint')!.textContent).toBe('That service lists no rooms.');
        // A refusal is the service's, not "no rooms" (#119).
        root.querySelector<HTMLFormElement>('form.field')!.requestSubmit();
        transport.fail('muc', 'discover_rooms', 'remote-server-not-found');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.hint')!.textContent).toBe('conference.another.im does not answer.\nremote-server-not-found');
        transport.sent = [];
        root.querySelector<HTMLFormElement>('#join-room')!.requestSubmit();
        expect(transport.sent[0]![2]).toMatchObject({ jid: 'pond@conference.another.im' });
        el.remove();
    });
});

describe('<aim-join-room-sheet> Follow (MUC/Sub)', () => {
    async function typed(room: string, mucsub: boolean) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const opened: string[] = [];
        store.openChat = async (jid: string) => void opened.push(jid);
        const el = document.createElement('aim-join-room-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        transport.answer('bookmarks', 'default_nick', 'ann');
        const input = root.querySelector<HTMLInputElement>('#join-room-jid')!;
        input.value = room;
        input.dispatchEvent(new Event('input'));
        // The service is asked once the typing pauses, beside the room's disco#info.
        await vi.waitFor(() => expect(transport.calls('mucsub', 'supported').at(-1)?.[0]).toEqual({ acc: ACC, jid: room.split('@')[1] }), WAIT);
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
        await vi.waitFor(() => expect(transport.calls('mucsub', 'subscribe').at(-1)?.[0]).toEqual({ acc: ACC, jid: 'pond@conference.another.im', nick: 'ann' }), WAIT);
        // Nothing joined.
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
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

describe('the pencil\'s and the settings menus', () => {
    // The user, 2026-10-10: "saved messages, join room, etc goes to write
    // message ... and preferneces and notifications go from burger to
    // account menu".
    it('lists the ways to a chat (the chat with oneself is My profile\'s since 2026-10-27), and nothing in the settings menu but Install app where offered', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void transport;
        expect(menuItems('compose', {}, store).map((i) => i.label)).toEqual(['Join room…', 'Find people', 'Invite a contact…']);
        // Notifications and Preferences are Settings in the account menu now (account-menu.ts).
        expect(menuItems('settings', {}, store).map((i) => i.label)).toEqual([]);
    });
});
