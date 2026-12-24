// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import '../src/views/sheets/room-members.js';
import type { AimRoomMembers } from '../src/views/sheets/room-members.js';
import { addChoices, affiliationsFor, listItems, readFailure, subscriberItems, subscribersShown } from '../src/state/room-members.js';
import { BackendError } from '../src/protocol/backend.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { peopleAnswer } from './people-answer.js';

/*
 * "Manage members" (the user, 2026-11-21: "How to manage members?"),
 * Fluux's Manage Membership modal ported: the affiliation lists as tabs,
 * the ban list, the MUC/Sub subscribers, add by address, and the XEP-0045
 * rules for who may change whom -- never ourselves.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const MUCSUB = 'urn:xmpp:mucsub:0';

afterEach(() => {
    document.body.innerHTML = '';
});

describe('the rules', () => {
    it("gives an owner every change but the one they have, an admin only member/none/outcast below admin", () => {
        expect(affiliationsFor('owner', 'member')).toEqual(['owner', 'admin', 'none', 'outcast']);
        expect(affiliationsFor('owner', 'owner')).toEqual(['admin', 'member', 'none', 'outcast']);
        expect(affiliationsFor('admin', 'member')).toEqual(['none', 'outcast']);
        expect(affiliationsFor('admin', 'outcast')).toEqual(['member', 'none']);
        expect(affiliationsFor('admin', '')).toEqual(['member', 'outcast']);
        expect(affiliationsFor('admin', 'admin')).toEqual([]);
        expect(affiliationsFor('admin', 'owner')).toEqual([]);
        expect(affiliationsFor('member', 'none')).toEqual([]);
        expect(addChoices('owner')).toEqual(['owner', 'admin', 'member', 'outcast']);
        expect(addChoices('admin')).toEqual(['member', 'outcast']);
        expect(addChoices('member')).toEqual([]);
    });

    it('shows subscribers only in a MUC/Sub room we moderate', () => {
        expect(subscribersShown([MUCSUB], 'moderator', 'none')).toBe(true);
        expect(subscribersShown([MUCSUB], 'participant', 'admin')).toBe(true);
        expect(subscribersShown([MUCSUB], 'participant', 'member')).toBe(false);
        expect(subscribersShown([], 'moderator', 'owner')).toBe(false);
    });

    it('reads list items bare and once, subscribers with or without a JID, and a refusal by standing in plain words', () => {
        expect(listItems([{ jid: 'a@x/r', nick: '' }, { jid: 'A@x' }, { jid: '' }, { jid: 'b@x', reason: ' spam ' }], 'outcast')).toEqual([
            { jid: 'a@x', nick: '', affiliation: 'outcast' },
            { jid: 'b@x', nick: '', affiliation: 'outcast', reason: 'spam' },
        ]);
        expect(subscriberItems([{ jid: '', nick: 'oskar' }, { jid: 'm@x', nick: 'm' }, { jid: '', nick: '' }])).toEqual([
            { jid: '', nick: 'oskar', affiliation: 'none' },
            { jid: 'm@x', nick: 'm', affiliation: 'none' },
        ]);
        expect(readFailure(new BackendError('muc', 'get_list', 'You do not have permission to do that'))).toBe('Not allowed for your role');
        expect(readFailure(new BackendError('muc', 'get_list', 'forbidden'))).toBe('Not allowed for your role');
        expect(readFailure(new BackendError('muc', 'get_list', 'The action could not be completed'))).toBe('The action could not be completed');
    });
});

describe('the sheet', () => {
    async function open(opts: { affiliation?: string; role?: string; features?: string[] } = {}) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        transport.sent = [];
        const el = document.createElement('aim-room-members') as AimRoomMembers;
        Object.assign(el, { store, acc: ACC, jid: ROOM });
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer(
            'muc',
            'people',
            peopleAnswer([{ nick: 'ann', jid: ACC, self: true, affiliation: opts.affiliation ?? 'owner', role: opts.role ?? 'moderator' }]),
        );
        transport.answer('muc', 'room_info', { jid: ROOM, fetched: true, features: opts.features ?? [] });
        await flush();
        await el.updateComplete;
        return { transport, store, el, root: el.shadowRoot! };
    }

    async function answerList(t: FakeTransport, el: AimRoomMembers, what: string, items: unknown[]) {
        const c = t.calls('muc', 'get_list').filter(([a]) => a.what === what).at(-1);
        if (!c) throw new Error(`no get_list ${what}`);
        t.deliver(['result', c[1]!, items as never]);
        await flush();
        await el.updateComplete;
    }

    function tabs(root: ShadowRoot) {
        return [...root.querySelectorAll('[role=tab]')].map((b) => b.getAttribute('data-tab'));
    }

    async function menuOf(store: Store, root: ShadowRoot, jid: string) {
        const btn = root.querySelector<HTMLButtonElement>(`[data-jid="${jid}"] .person-menu`);
        if (!btn) return null;
        btn.click();
        await flush();
        return store.ui.state.menu!;
    }

    it('titles us and a known contact by name, the address under it (issue #250, K29)', async () => {
        const { transport, store, el, root } = await open();
        store.state.chats.push({ jid: 'kalev@x', name: 'Kalev K', acc: ACC, source: 'roster', name_source: 'roster' } as never);
        await answerList(transport, el, 'members', [
            { jid: ACC, nick: '', affiliation: 'member' },
            { jid: 'kalev@x', nick: '', affiliation: 'member' },
        ]);
        const title = (jid: string) => root.querySelector(`[data-jid="${jid}"] .l1`)!.textContent!.trim();
        const sub = (jid: string) => root.querySelector(`[data-jid="${jid}"] .l2`)?.textContent ?? '';
        expect(title(ACC)).not.toContain(ACC);
        expect(title(ACC)).toBe('ann (you)');
        expect(sub(ACC)).toBe(ACC);
        expect(title('kalev@x')).toBe('Kalev K');
        expect(sub('kalev@x')).toBe('kalev@x');
    });

    it('opens on Members, reads each tab once when first opened, names a row by nick, else roster name, else address, and marks us', async () => {
        const { transport, store, el, root } = await open();
        expect(tabs(root)).toEqual(['owner', 'admin', 'member', 'outcast']);
        expect(root.querySelector('[role=tab][aria-selected=true]')!.getAttribute('data-tab')).toBe('member');
        expect(transport.calls('muc', 'get_list').map(([a]) => a.what)).toEqual(['members']);
        expect(root.querySelector('[role=tabpanel] .caption')!.textContent).toBe('Loading…');
        (store.state as { activeAccount: string }).activeAccount = ACC;
        store.state.roster.push({ jid: 'kalev@x', name: 'Kalev K' } as never);
        await answerList(transport, el, 'members', [
            { jid: 'mira@x', nick: 'mira', affiliation: 'member' },
            { jid: 'kalev@x', nick: '', affiliation: 'member' },
            { jid: 'lone@x', nick: '', affiliation: 'member' },
        ]);
        const rows = [...root.querySelectorAll('.person')];
        expect(rows.map((r) => r.querySelector('.l1')!.textContent!.trim())).toEqual(['mira', 'Kalev K', 'lone@x']);
        expect(rows.map((r) => r.querySelector('.l2')?.textContent ?? '')).toEqual(['mira@x', 'kalev@x', '']);
        expect(root.querySelector('.add-row')!.textContent).toContain('Add…');

        root.querySelector<HTMLButtonElement>('[data-tab=owner]')!.click();
        await el.updateComplete;
        expect(transport.calls('muc', 'get_list').map(([a]) => a.what)).toEqual(['members', 'owners']);
        await answerList(transport, el, 'owners', [{ jid: ACC, nick: '', affiliation: 'owner' }]);
        const me = root.querySelector(`[data-jid="${ACC}"]`)!;
        expect(me.querySelector('.you')!.textContent).toBe('(you)');
        expect(me.querySelector('.person-menu')).toBeNull();

        root.querySelector<HTMLButtonElement>('[data-tab=member]')!.click();
        await el.updateComplete;
        expect(transport.calls('muc', 'get_list')).toHaveLength(2);
        root.querySelector<HTMLButtonElement>('[data-tab=admin]')!.click();
        await el.updateComplete;
        await answerList(transport, el, 'admins', []);
        expect(root.querySelector('.caption.empty')!.textContent).toBe('Nobody');
    });

    it("says a refused read in the tab, in plain words for forbidden, the room's words otherwise, and toasts nothing", async () => {
        const { transport, store, el, root } = await open({ affiliation: 'admin', role: 'moderator' });
        transport.fail('muc', 'get_list', 'The action could not be completed');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.caption.failed')!.textContent).toBe('The action could not be completed');
        root.querySelector<HTMLButtonElement>('[data-tab=owner]')!.click();
        await el.updateComplete;
        transport.fail('muc', 'get_list', 'You do not have permission to do that');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.caption.failed')!.textContent).toBe('Not allowed for your role');
        expect(store.ui.state.toast).toBe('');
    });

    it("gives an admin only member/none/ban on those below admin, and the add form only Member and Banned", async () => {
        const { transport, store, el, root } = await open({ affiliation: 'admin', role: 'moderator' });
        await answerList(transport, el, 'members', [{ jid: 'mira@x', nick: 'mira', affiliation: 'member' }]);
        const m = (await menuOf(store, root, 'mira@x'))!;
        expect(m.items.map((i) => i.label)).toEqual(['Remove', 'Ban…', 'Copy address']);
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>('[data-tab=admin]')!.click();
        await el.updateComplete;
        await answerList(transport, el, 'admins', [{ jid: 'pavel@x', nick: 'pavel', affiliation: 'admin' }]);
        expect((await menuOf(store, root, 'pavel@x'))!.items.map((i) => i.label)).toEqual(['Copy address']);
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>('.add-row')!.click();
        await el.updateComplete;
        expect([...root.querySelectorAll('form.add option')].map((o) => o.getAttribute('value'))).toEqual(['member', 'outcast']);
    });

    it('gives an owner the whole menu, asks before a ban and sends its reason, then reads the tab it left and the one it went to', async () => {
        const { transport, store, el, root } = await open();
        await answerList(transport, el, 'members', [{ jid: 'mira@x', nick: 'mira', affiliation: 'member' }]);
        const m = (await menuOf(store, root, 'mira@x'))!;
        expect(m.title).toBe('mira');
        expect(m.subtitle).toBe('mira@x');
        expect(m.items.map((i) => i.label)).toEqual(['Make owner', 'Make admin', 'Remove', 'Ban…', 'Copy address']);
        m.items.find((i) => i.label === 'Ban…')!.run();
        await flush();
        const ask = store.ui.state.dialog!;
        expect(ask.type).toBe('prompt');
        if (ask.type === 'prompt') {
            expect(ask.title).toBe('Ban mira');
            ask.resolve(' spam ');
        }
        await flush();
        expect(transport.calls('muc', 'affiliation')[0]![0]).toEqual({ acc: ACC, jid: ROOM, target: 'mira@x', affiliation: 'outcast', reason: 'spam' });
        transport.answer('muc', 'affiliation', '');
        await flush();
        // Members was loaded and read again; Banned was not, and is read when opened.
        expect(transport.calls('muc', 'get_list').map(([a]) => a.what)).toEqual(['members', 'members']);

        const make = (await menuOf(store, root, 'mira@x'))!;
        make.items.find((i) => i.label === 'Make admin')!.run();
        await flush();
        transport.fail('muc', 'affiliation', 'The server does not allow that action');
        await flush();
        expect(store.ui.state.toast).toBe('The server does not allow that action');
    });

    it('offers Unban in the Banned tab with the reason under the address', async () => {
        const { transport, store, el, root } = await open();
        root.querySelector<HTMLButtonElement>('[data-tab=outcast]')!.click();
        await el.updateComplete;
        await answerList(transport, el, 'outcasts', [{ jid: 'spam@bad', nick: '', affiliation: 'outcast', reason: 'Spam links' }]);
        expect(root.querySelector('[data-jid="spam@bad"] .reason')!.textContent).toBe('Spam links');
        const m = (await menuOf(store, root, 'spam@bad'))!;
        expect(m.items.map((i) => i.label)).toEqual(['Make owner', 'Make admin', 'Make member', 'Unban', 'Copy address']);
        m.items.find((i) => i.label === 'Unban')!.run();
        await flush();
        expect(transport.calls('muc', 'affiliation')[0]![0]).toEqual({ acc: ACC, jid: ROOM, target: 'spam@bad', affiliation: 'none' });
    });

    it('adds by address: checks it, defaults to the tab, sends a bare JID, says Added and reads again', async () => {
        const { transport, store, el, root } = await open();
        await answerList(transport, el, 'members', []);
        root.querySelector<HTMLButtonElement>('[data-tab=owner]')!.click();
        await el.updateComplete;
        await answerList(transport, el, 'owners', []);
        root.querySelector<HTMLButtonElement>('.add-row')!.click();
        await el.updateComplete;
        const form = root.querySelector<HTMLFormElement>('form.add')!;
        const select = form.querySelector('select')!;
        expect(select.value).toBe('owner');
        const input = form.querySelector<HTMLInputElement>('input[name=address]')!;
        expect(input.placeholder).toBe('someone@example.org');
        expect(form.querySelector<HTMLButtonElement>('[type=submit]')!.disabled).toBe(true);
        input.value = 'not an address';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        form.requestSubmit();
        await el.updateComplete;
        expect(root.querySelector('form.add .error')!.textContent).toBe('That is not an address.');
        expect(transport.calls('muc', 'affiliation')).toHaveLength(0);
        input.value = 'Liis@Example.org/phone';
        input.dispatchEvent(new Event('input'));
        select.value = 'member';
        select.dispatchEvent(new Event('change'));
        await el.updateComplete;
        form.requestSubmit();
        await flush();
        expect(transport.calls('muc', 'affiliation')[0]![0]).toEqual({ acc: ACC, jid: ROOM, target: 'liis@example.org', affiliation: 'member' });
        transport.answer('muc', 'affiliation', '');
        await flush();
        await el.updateComplete;
        expect(store.ui.state.toast).toBe('Added');
        expect(root.querySelector('form.add')).toBeNull();
        expect(transport.calls('muc', 'get_list').map(([a]) => a.what)).toEqual(['members', 'owners', 'owners', 'members']);
    });

    it('has no Subscribers tab in a room without MUC/Sub, nor for a plain member of one', async () => {
        expect(tabs((await open({ features: [] })).root)).not.toContain('subscriber');
        expect(tabs((await open({ features: [MUCSUB], affiliation: 'member', role: 'participant' })).root)).not.toContain('subscriber');
    });

    it('lists the subscribers where we moderate a MUC/Sub room: nick-only rows have no menu; unsubscribes one and subscribes someone by address and nick', async () => {
        const { transport, store, el, root } = await open({ features: [MUCSUB], affiliation: 'none', role: 'moderator' });
        expect(tabs(root)).toEqual(['owner', 'admin', 'member', 'outcast', 'subscriber']);
        root.querySelector<HTMLButtonElement>('[data-tab=subscriber]')!.click();
        await el.updateComplete;
        expect(transport.calls('mucsub', 'subscribers')[0]![0]).toEqual({ acc: ACC, jid: ROOM });
        transport.answer('mucsub', 'subscribers', [
            { jid: '', nick: 'oskar', events: [] },
            { jid: 'mira@x', nick: 'mira', events: [] },
        ]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('[data-nick=oskar] .person-menu')).toBeNull();
        expect(root.querySelector('[data-nick=oskar] .l2')).toBeNull();
        const m = (await menuOf(store, root, 'mira@x'))!;
        expect(m.items.map((i) => i.label)).toEqual(['Unsubscribe', 'Copy address']);
        m.items[0]!.run();
        await flush();
        expect(transport.calls('mucsub', 'unsubscribe_user')[0]![0]).toEqual({ acc: ACC, jid: ROOM, user_jid: 'mira@x' });
        transport.answer('mucsub', 'unsubscribe_user', '');
        await flush();
        expect(transport.calls('mucsub', 'subscribers')).toHaveLength(2);

        expect(root.querySelector('.add-row')!.textContent).toContain('Subscribe someone…');
        root.querySelector<HTMLButtonElement>('.add-row')!.click();
        await el.updateComplete;
        const form = root.querySelector<HTMLFormElement>('form.add')!;
        expect(form.querySelector('select')).toBeNull();
        const address = form.querySelector<HTMLInputElement>('input[name=address]')!;
        address.value = 'liis@example.org';
        address.dispatchEvent(new Event('input'));
        await el.updateComplete;
        // ejabberd needs a nick for it.
        expect(form.querySelector<HTMLButtonElement>('[type=submit]')!.disabled).toBe(true);
        const nick = form.querySelector<HTMLInputElement>('input[name=nick]')!;
        nick.value = 'Liis';
        nick.dispatchEvent(new Event('input'));
        await el.updateComplete;
        form.requestSubmit();
        await flush();
        expect(transport.calls('mucsub', 'subscribe_user')[0]![0]).toEqual({ acc: ACC, jid: ROOM, user_jid: 'liis@example.org', nick: 'Liis' });
        transport.answer('mucsub', 'subscribe_user', '');
        await flush();
        expect(store.ui.state.toast).toBe('Subscribed');
        expect(transport.calls('mucsub', 'subscribers')).toHaveLength(3);
    });

    it('subscribes nobody over MUC/Sub in a MUX room', async () => {
        const { transport, el, root } = await open({ features: [MUCSUB, 'https://ns.another.im/mux/0'], affiliation: 'owner', role: 'moderator' });
        root.querySelector<HTMLButtonElement>('[data-tab=subscriber]')!.click();
        await el.updateComplete;
        transport.answer('mucsub', 'subscribers', [{ jid: 'mira@x', nick: 'mira', events: [] }]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('[data-nick=mira]')).not.toBeNull();
        expect(root.querySelector('.add-row')).toBeNull();
    });

    it('filters the open tab by name or address without case; Esc clears it', async () => {
        const { transport, el, root } = await open();
        await answerList(transport, el, 'members', [
            { jid: 'mira@x', nick: 'Mira', affiliation: 'member' },
            { jid: 'ilmar@another.im', nick: '', affiliation: 'member' },
        ]);
        const input = root.querySelector<HTMLInputElement>('#members-filter')!;
        expect(input.placeholder).toBe('Find by name or address');
        input.value = 'MIR';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll('.person')].map((r) => r.getAttribute('data-jid'))).toEqual(['mira@x']);
        input.value = 'another.im';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll('.person')].map((r) => r.getAttribute('data-jid'))).toEqual(['ilmar@another.im']);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await el.updateComplete;
        expect(root.querySelectorAll('.person')).toHaveLength(2);
    });
});
