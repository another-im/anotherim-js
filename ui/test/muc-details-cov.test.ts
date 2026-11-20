// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Occupant } from '../src/protocol/model.js';
import { MucRoom } from '../src/state/muc-room.js';
import { Store } from '../src/state/store.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import '../src/views/muc-details.js';
import { fakeBackend, flush } from './fake-transport.js';
import { peopleAnswer } from './people-answer.js';

/*
 * The room's details page, the verbs that ask first: the subject and our
 * nickname through a prompt, Join for a room we are not in, Remove
 * bookmark through a confirm, a Kick with its reason; a visitor told how
 * to speak; and the encryption row's words for a room OMEMO is off in.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const NONE = { kick: false, ban: false, make_moderator: false, grant_voice: false, revoke_voice: false, grant_membership: false, revoke_membership: false };

function occ(nick: string, over: Partial<Occupant> = {}): Occupant {
    return { nick, role: 'participant', affiliation: 'none', show: '', status: '', caps: { ...NONE }, ...over };
}

afterEach(() => {
    document.body.innerHTML = '';
});

async function mounted(people: Occupant[], opts: { joined?: boolean; page?: boolean; omemo?: Record<string, unknown> } = {}) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.sent = [];
    const el = document.createElement('aim-muc-details') as AimMucDetails;
    el.people = opts.page ?? false;
    el.store = store;
    el.acc = ACC;
    el.jid = ROOM;
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('muc', 'people', peopleAnswer(people));
    transport.answer('muc', 'get_subject', 'Stage 5');
    transport.answer('muc', 'my_nick', 'ann');
    transport.answer('muc', 'is_joined', opts.joined ?? true);
    if (opts.omemo) transport.answer('omemo', 'room_status', { jid: ROOM, reasons: [], members: [], attention: 0, offered: false, member_list: 'none', profile: '', unreachable: [], ...opts.omemo } as JsonValue);
    await flush();
    await el.updateComplete;
    const prompt = (answer: string | null) => {
        const d = store.ui.state.dialog;
        if (d?.type !== 'prompt') throw new Error('no prompt open');
        d.resolve(answer);
    };
    const roomMenu = () => {
        store.ui.closeMenu();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.room-menu')!.click();
        return store.ui.state.menu!;
    };
    return { transport, store, el, root: el.shadowRoot!, prompt, roomMenu };
}

const PEOPLE = [occ('ann', { role: 'participant', jid: ACC }), occ('reed', { jid: 'reed@x' })];

describe("the room's verbs that ask first", () => {
    it('Change subject sets what was typed, an empty one included; Cancel sets nothing', async () => {
        const { transport, store, prompt, roomMenu, el } = await mounted(PEOPLE);
        expect(el.muc).toBeInstanceOf(MucRoom);
        roomMenu().items.find((i) => i.label === 'Change subject…')!.run();
        expect(store.ui.state.dialog).toMatchObject({ type: 'prompt', title: 'Room subject', value: 'Stage 5' });
        prompt(null);
        await flush();
        expect(transport.calls('muc', 'subject')).toEqual([]);
        roomMenu().items.find((i) => i.label === 'Change subject…')!.run();
        prompt('  Stage 6 ');
        await flush();
        expect(transport.calls('muc', 'subject').at(-1)![0]).toMatchObject({ jid: ROOM, body: 'Stage 6' });
        roomMenu().items.find((i) => i.label === 'Change subject…')!.run();
        prompt('   ');
        await flush();
        expect(transport.calls('muc', 'subject').at(-1)![0]).toMatchObject({ jid: ROOM, body: '' });
    });

    it('Change my nickname takes a new one, and nothing for a blank answer', async () => {
        const { transport, store, prompt, roomMenu } = await mounted(PEOPLE);
        roomMenu().items.find((i) => i.label === 'Change my nickname…')!.run();
        expect(store.ui.state.dialog).toMatchObject({ type: 'prompt', title: 'Your nickname', value: 'ann' });
        prompt('  ');
        await flush();
        expect(transport.calls('bookmarks', 'nick')).toEqual([]);
        roomMenu().items.find((i) => i.label === 'Change my nickname…')!.run();
        prompt('annie');
        await flush();
        expect(transport.calls('bookmarks', 'nick').at(-1)![0]).toMatchObject({ jid: ROOM, nick: 'annie' });
    });

    it('Remove bookmark asks first and removes it only when confirmed', async () => {
        const { transport, store, roomMenu } = await mounted(PEOPLE);
        const removed = () => transport.calls('bookmarks', 'remove').map((c) => c[0]);
        roomMenu().items.find((i) => i.label === 'Remove bookmark…')!.run();
        const c = store.ui.state.dialog;
        expect(c?.type === 'confirm' && c.text).toBe(`Leave ${ROOM} and drop it from your bookmarks?`);
        if (c?.type === 'confirm') c.resolve(false);
        await flush();
        expect(removed()).toEqual([]);
        roomMenu().items.find((i) => i.label === 'Remove bookmark…')!.run();
        const again = store.ui.state.dialog;
        if (again?.type === 'confirm') again.resolve(true);
        await flush();
        expect(removed()).toEqual([expect.objectContaining({ jid: ROOM })]);
    });

    it('offers Join for a room we are not in, and Request voice to a visitor, who is told how to speak', async () => {
        const visitor = [occ('ann', { role: 'visitor', jid: ACC }), occ('reed')];
        const { transport, root, roomMenu } = await mounted(visitor, { joined: false });
        expect(root.querySelector('.me + .caption')!.textContent).toBe('Visitors cannot speak here. Ask for voice from the room menu.');
        const labels = roomMenu().items.map((i) => i.label);
        expect(labels).toContain('Request voice');
        expect(labels).toContain('Join room');
        expect(labels).not.toContain('Leave room');
        roomMenu().items.find((i) => i.label === 'Join room')!.run();
        await flush();
        expect(transport.calls('bookmarks', 'item').at(-1)![0]).toMatchObject({ jid: ROOM, autojoin: 1 });
    });
});

describe('a kick', () => {
    it('asks for a reason, sends it (or none), and nothing on Cancel', async () => {
        const people = [occ('ann', { role: 'moderator', jid: ACC }), occ('reed', { jid: 'reed@x', caps: { ...NONE, kick: true } })];
        const { transport, store, root, prompt } = await mounted(people, { page: true });
        const kick = () => {
            store.ui.closeMenu();
            root.querySelector<HTMLButtonElement>('[data-nick=reed] .occupant-menu')!.click();
            store.ui.state.menu!.items.find((i) => i.label === 'Kick…')!.run();
        };
        kick();
        expect(store.ui.state.dialog).toMatchObject({ type: 'prompt', title: 'Kick reed', confirm: 'Kick' });
        prompt(null);
        await flush();
        expect(transport.calls('muc', 'kick')).toEqual([]);
        kick();
        prompt(' spam ');
        await flush();
        expect(transport.calls('muc', 'kick').at(-1)![0]).toMatchObject({ jid: ROOM, nick: 'reed', reason: 'spam' });
        kick();
        prompt('');
        await flush();
        expect(transport.calls('muc', 'kick')).toHaveLength(2);
    });
});

describe("the encryption row's words", () => {
    it('a room that could use OMEMO but does not, and one that cannot', async () => {
        const off = await mounted(PEOPLE, { omemo: { eligible: true, enabled: false } });
        await flush();
        await off.el.updateComplete;
        expect(off.root.querySelector('.encryption-state')!.textContent).toBe('Not encrypted');
        expect(off.root.querySelector('.encryption-info')!.classList.contains('off')).toBe(true);
        document.body.innerHTML = '';
        const cannot = await mounted(PEOPLE, { omemo: { eligible: false, enabled: false, reasons: ['anonymous'] } });
        await flush();
        await cannot.el.updateComplete;
        expect(cannot.root.querySelector('.encryption-state')!.textContent).toBe('Not end-to-end encrypted: this room cannot use OMEMO');
    });
});

// Issue #78: the same account in the room from another device, under the
// nick it had before a name change here, is ours too -- by its real JID
// where the room gives it, by the XEP-0421 occupant id (stamped from the
// bare JID) where it does not -- and gets "(you)" and no Private message.
describe('our other devices in the member list', () => {
    it('marks every occupant of this account "(you)", not only the one under our nick', async () => {
        const people = [
            occ('ann', { jid: `${ACC}/desk`, occupant_id: 'oid-ann' }),
            occ('Ann Old', { jid: `${ACC}/phone`, occupant_id: 'oid-ann' }),
            occ('reed', { jid: 'reed@x/r', occupant_id: 'oid-reed' }),
        ];
        const { root, store } = await mounted(people, { page: true });
        const you = (nick: string) => root.querySelector(`[data-nick="${nick}"] .you`)?.textContent ?? null;
        expect(you('ann')).toBe('(you)');
        expect(you('Ann Old')).toBe('(you)');
        expect(you('reed')).toBeNull();
        root.querySelector<HTMLElement>('[data-nick="Ann Old"]')!.click();
        expect(store.ui.state.menu).toBeFalsy();
    });

    it('knows them by the occupant id in a room that keeps real JIDs to itself', async () => {
        const people = [occ('ann', { occupant_id: 'oid-ann' }), occ('Ann Old', { occupant_id: 'oid-ann' }), occ('reed', { occupant_id: 'oid-reed' })];
        const { root } = await mounted(people, { page: true });
        expect(root.querySelector('[data-nick="Ann Old"]')!.classList.contains('self')).toBe(true);
        expect(root.querySelector('[data-nick="reed"]')!.classList.contains('self')).toBe(false);
    });
});
