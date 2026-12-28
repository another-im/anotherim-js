// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Avatars } from '../src/state/avatars.js';
import { steadily } from '../src/state/batch.js';
import { mux } from '../src/state/mux.js';
import { omemoRooms } from '../src/state/omemo-room.js';
import { Store } from '../src/state/store.js';
import { AimAvatar, resetNearby, useAvatars } from '../src/views/avatar.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * What the page asks libtacky by itself, counted: the phone's lock reloads the
 * page (state/device-lock.ts), so each of these is asked anew at every unlock
 * (libtacky issue #183).
 */

const ACC = 'ann@another.im';
const ROOM = 'den@mux.another.im';

describe('a read asked again while it is out', () => {
    const people = { acc: ACC, jid: 'den@conference.another.im' };

    it('goes out once and answers both, each with a copy of its own', async () => {
        const { transport, backend } = await fakeBackend();
        const a = backend.request<{ people: string[] }>('muc', 'people', people);
        const b = backend.request<{ people: string[] }>('muc', 'people', people);
        expect(transport.calls('muc', 'people')).toHaveLength(1);
        transport.answer('muc', 'people', { people: ['bob'] });
        const [x, y] = await Promise.all([a, b]);
        x.people.push('eve');
        expect(y.people).toEqual(['bob']);
        // Answered: the next one asks.
        void backend.request('muc', 'people', people);
        expect(transport.calls('muc', 'people')).toHaveLength(2);
    });

    it('goes out again for other words, after anything else was sent, and for a method that asks the server', async () => {
        const { transport, backend } = await fakeBackend();
        const rooms = () => transport.calls('muc', 'people').length;
        void backend.request('muc', 'people', people);
        void backend.request('muc', 'people', { ...people, jid: 'pond@conference.another.im' });
        expect(rooms()).toBe(2);
        backend.notify('muc', 'kick', { ...people, nick: 'bob' });
        void backend.request('muc', 'people', people);
        expect(rooms()).toBe(3);
        void backend.request('mux', 'room', { acc: ACC, jid: ROOM });
        void backend.request('mux', 'room', { acc: ACC, jid: ROOM });
        expect(transport.calls('mux', 'room')).toHaveLength(2);
    });

    it('takes no answer older than an event heard before it was asked', async () => {
        const { transport, backend } = await fakeBackend();
        let second: Promise<unknown> | undefined;
        backend.on('muc', 'PeopleChanged', () => (second = backend.request('muc', 'people', people)));
        const first = backend.request('muc', 'people', people);
        // One run of frames, with no turn between them: the answer, then the change after it.
        transport.answer('muc', 'people', { people: ['bob'] });
        transport.event('muc', 'PeopleChanged', people);
        expect(transport.calls('muc', 'people')).toHaveLength(2);
        transport.answer('muc', 'people', { people: ['bob', 'eve'] });
        expect(await first).toEqual({ people: ['bob'] });
        expect(await second).toEqual({ people: ['bob', 'eve'] });
    });

    it('fails both when it is refused, and the next one asks', async () => {
        const { transport, backend } = await fakeBackend();
        const a = backend.request('roster', 'get', { acc: ACC });
        const b = backend.request('roster', 'get', { acc: ACC });
        transport.fail('roster', 'get', 'no');
        await expect(a).rejects.toThrow('no');
        await expect(b).rejects.toThrow('no');
        void backend.request('roster', 'get', { acc: ACC }).catch(() => undefined);
        expect(transport.calls('roster', 'get')).toHaveLength(2);
    });
});

describe('a MUX space after a connect', () => {
    async function space() {
        const { transport, backend } = await fakeBackend();
        const m = mux(new Store(backend));
        return { transport, m, asked: (method: string) => transport.calls('mux', method).length };
    }

    it('is asked for our levels once for both who want them, again once one moved', async () => {
        const { transport, m, asked } = await space();
        void m.healMentions(ACC, ROOM);
        void m.readSubscriptions(ACC, ROOM);
        expect(asked('subscriptions')).toBe(1);
        void m.readSubscriptions(ACC, ROOM, true);
        expect(asked('subscriptions')).toBe(2);
        transport.event('mux', 'SubscriptionsChanged', { acc: ACC, room: ROOM, subscriptions: [] });
        void m.readSubscriptions(ACC, ROOM);
        expect(asked('subscriptions')).toBe(3);
    });

    it("is not read again as a member's join is answered, but is where the join made us one", async () => {
        const { transport, m, asked } = await space();
        const read = m.refreshRoom(ACC, ROOM);
        transport.answer('mux', 'room', { jid: ROOM, is_room: true, member: true });
        await read;
        transport.event('mux', 'Joined', { acc: ACC, room: ROOM });
        expect(asked('room')).toBe(1);
        const other = m.refreshRoom(ACC, 'pond@mux.another.im');
        transport.answer('mux', 'room', { jid: 'pond@mux.another.im', is_room: true, member: false });
        await other;
        transport.event('mux', 'Joined', { acc: ACC, room: 'pond@mux.another.im' });
        expect(asked('room')).toBe(3);
    });
});

describe('the encryption of sixty rooms, told as they are joined', () => {
    it('is one word of news each, told again none; and a listener on the steady lane hears the burst once', async () => {
        const { transport, backend } = await fakeBackend();
        const rooms = omemoRooms(new Store(backend));
        let told = 0;
        let drawn = 0;
        rooms.subscribe(() => told++);
        rooms.subscribe(steadily(() => drawn++));
        await flush();
        told = drawn = 0;
        const status = { eligible: true, enabled: true, reasons: [], members: [] };
        for (let round = 0; round < 3; round++)
            for (let i = 0; i < 60; i++) transport.event('omemo', 'RoomStatus', { acc: ACC, jid: `r${i}@conference.x`, status });
        await flush();
        expect(told).toBe(60);
        expect(drawn).toBe(1);
        transport.event('omemo', 'RoomStatus', { acc: ACC, jid: 'r7@conference.x', status: { ...status, enabled: false } });
        await flush();
        expect(told).toBe(61);
        expect(drawn).toBe(2);
        expect(rooms.get(ACC, 'r7@conference.x').enabled).toBe(false);
    });
});

describe('a face out of view', () => {
    class Observer {
        static made: Observer[] = [];
        seen = new Set<Element>();
        constructor(public hear: (e: Array<{ target: Element; isIntersecting: boolean }>) => void) {
            Observer.made.push(this);
        }
        observe(el: Element) {
            this.seen.add(el);
        }
        unobserve(el: Element) {
            this.seen.delete(el);
        }
        disconnect() {
            this.seen.clear();
        }
    }
    beforeEach(() => {
        resetNearby();
        Observer.made = [];
        (globalThis as Record<string, unknown>).IntersectionObserver = Observer;
    });
    afterEach(() => {
        useAvatars(null);
        document.body.replaceChildren();
        resetNearby();
        delete (globalThis as Record<string, unknown>).IntersectionObserver;
    });

    it('asks for no picture until it comes near, and shows one it has meanwhile', async () => {
        const { transport, backend } = await fakeBackend();
        const avatars = new Avatars(backend, new TackyApi(backend));
        useAvatars(avatars);
        const els = ['bob@x', 'eve@x', 'joe@x'].map((jid) => Object.assign(new AimAvatar(), { acc: ACC, jid, name: jid }));
        document.body.append(...els);
        await Promise.all(els.map((e) => e.updateComplete));
        const marked = () => transport.calls('avatar', 'visible').map((c) => c[0].jid);
        expect(marked()).toEqual([]);
        Observer.made[0]!.hear([
            { target: els[0]!, isIntersecting: true },
            { target: els[1]!, isIntersecting: false },
        ]);
        await els[0]!.updateComplete;
        expect(marked()).toEqual(['bob@x']);
        // Another contact in the row that is near: its own mark.
        els[0]!.jid = 'zoe@x';
        await els[0]!.updateComplete;
        expect(marked()).toEqual(['bob@x', 'zoe@x']);
        // The backend tells of one out of view by itself: drawn, with nothing asked.
        transport.event('avatar', 'Update', { acc: ACC, jid: 'eve@x', hash: 'h' });
        transport.answer('avatar', 'data', 'iVBORw0KGgo=');
        await flush();
        await els[1]!.updateComplete;
        expect(els[1]!.shadowRoot!.querySelector('img')).toBeTruthy();
        expect(marked()).toEqual(['bob@x', 'zoe@x']);
        els[2]!.remove();
        expect(Observer.made[0]!.seen.has(els[2]!)).toBe(false);
    });
});
