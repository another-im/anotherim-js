// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Occupant } from '../src/protocol/model.js';
import { MucRoom, canModerate, compareOccupants, groupOf, memberCount, memberSections, occupantIgnored } from '../src/state/muc-room.js';
import { mentionAsks } from '../src/state/mentions.js';
import { Store } from '../src/state/store.js';
import { blocking } from '../src/state/blocking.js';
import { affiliationLabel, rankMark, roleLabel, showLabel } from '../src/views/muc-details.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import '../src/views/muc-details.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

const NONE = {
    kick: false,
    ban: false,
    make_moderator: false,
    grant_voice: false,
    revoke_voice: false,
    grant_membership: false,
    revoke_membership: false,
};

function occ(nick: string, over: Partial<Occupant> = {}): Occupant {
    return { nick, role: 'participant', affiliation: 'none', show: '', status: '', caps: { ...NONE }, ...over };
}

const PEOPLE: Occupant[] = [
    occ('reed', { role: 'visitor', show: 'xa', caps: { ...NONE, kick: true, grant_voice: true } }),
    occ('ann', { role: 'moderator', affiliation: 'owner', jid: ACC }),
    occ('Bob', { jid: 'bob@x', status: 'hi' }),
    occ('alice', { show: 'dnd', jid: 'alice@x', caps: { ...NONE, kick: true, ban: true, revoke_voice: true } }),
];

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // The connected hooks run from the store's own wiring.
    void store.begin();
    transport.sent = [];
    return { transport, store };
}

/** Answer the four reads a room's page makes. */
async function answerReads(transport: Awaited<ReturnType<typeof setup>>['transport'], joined = true) {
    transport.answer('muc', 'occupants', PEOPLE as unknown as JsonValue);
    transport.answer('muc', 'get_subject', 'Stage 5');
    transport.answer('muc', 'my_nick', 'ann');
    transport.answer('muc', 'is_joined', joined);
    await flush();
}

describe('the room vocabulary', () => {
    it('groups by role and sorts by nick without case', () => {
        expect([...PEOPLE].sort(compareOccupants).map((o) => o.nick)).toEqual(['ann', 'alice', 'Bob', 'reed']);
        expect(groupOf('none')).toBe('other');
        expect(groupOf('')).toBe('other');
        expect(canModerate(NONE)).toBe(false);
        expect(canModerate({ ...NONE, kick: true })).toBe(true);
    });

    it('words roles, affiliations and presence as MucDetailsPage.qml does', () => {
        expect(['moderator', 'participant', 'visitor', 'none'].map(roleLabel)).toEqual([
            'Moderator',
            'Participant',
            'Visitor',
            'No role',
        ]);
        expect(['owner', 'admin', 'member', 'outcast', 'none'].map(affiliationLabel)).toEqual([
            'Owner',
            'Admin',
            'Member',
            'Banned',
            '',
        ]);
        expect(['', 'chat', 'away', 'xa', 'dnd'].map(showLabel)).toEqual([
            'Available',
            'Available',
            'Away',
            'Away for a while',
            'Do not disturb',
        ]);
    });
});

describe('MucRoom', () => {
    it('reads the room by its bare JID and keeps it in page order', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, `${ROOM}?join`);
        room.refresh();
        expect(transport.sent.map((f) => [f[1], f[2]])).toEqual([
            ['occupants', { acc: ACC, jid: ROOM }],
            ['get_subject', { acc: ACC, jid: ROOM }],
            ['my_nick', { acc: ACC, jid: ROOM }],
            ['is_joined', { acc: ACC, jid: ROOM }],
        ]);
        await answerReads(transport);
        expect(room.state.occupants.map((o) => o.nick)).toEqual(['ann', 'alice', 'Bob', 'reed']);
        expect(room.state).toMatchObject({ subject: 'Stage 5', myNick: 'ann', joined: true });
        expect(room.me?.affiliation).toBe('owner');
        expect(room.groupCounts()).toEqual({ moderator: 1, participant: 2, visitor: 1, other: 0 });
        expect(room.occupantJid('Bob')).toBe(`${ROOM}/Bob`);
        expect(room.occupantJid('')).toBe('');
    });

    it('follows presence: upsert by nick, regroup on a role change, drop on unavailable', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        await answerReads(transport);
        transport.event('muc', 'Presence', {
            acc: ACC,
            jid: ROOM,
            nick: 'reed',
            occupant: occ('reed', { role: 'participant' }) as unknown as JsonValue,
        });
        expect(room.state.occupants.map((o) => o.nick)).toEqual(['ann', 'alice', 'Bob', 'reed']);
        expect(room.state.occupants.find((o) => o.nick === 'reed')!.role).toBe('participant');
        transport.event('muc', 'Unavailable', { acc: ACC, jid: ROOM, nick: 'Bob' });
        expect(room.state.occupants.map((o) => o.nick)).not.toContain('Bob');
        // Another room's presence is not this room's.
        transport.event('muc', 'Unavailable', { acc: ACC, jid: 'other@muc', nick: 'alice' });
        expect(room.state.occupants.map((o) => o.nick)).toContain('alice');
        transport.event('muc', 'Subject', { acc: ACC, jid: ROOM, subject: 'New' });
        expect(room.state.subject).toBe('New');
    });

    it('retires the old nick on a change, and takes ours along when it was ours', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        await answerReads(transport);
        transport.event('muc', 'NickChanged', { acc: ACC, jid: ROOM, oldNick: 'ann', newNick: 'annie', self: true });
        expect(room.state.myNick).toBe('annie');
        expect(room.state.occupants.map((o) => o.nick)).not.toContain('ann');
    });

    it('re-reads on Joined and on connect, and empties on Left and Destroyed', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        await answerReads(transport);
        transport.event('muc', 'Left', { acc: ACC, jid: ROOM });
        expect(room.state).toMatchObject({ occupants: [], subject: '', myNick: '', joined: false });
        transport.event('muc', 'Joined', { acc: ACC, jid: ROOM, nick: 'ann' });
        expect(transport.calls('muc', 'occupants')).toHaveLength(2);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('muc', 'occupants')).toHaveLength(3);
        room.dispose();
        transport.event('muc', 'Joined', { acc: ACC, jid: ROOM, nick: 'ann' });
        expect(transport.calls('muc', 'occupants')).toHaveLength(3);
    });

    it('drops a read answered after the room was re-asked', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        const [, stale] = transport.calls('muc', 'occupants')[0]!;
        room.refresh();
        transport.deliver(['result', stale!, PEOPLE as unknown as JsonValue]);
        await flush();
        expect(room.state.occupants).toEqual([]);
    });

    it('moderates by request and reports a refusal, and does chores by notify', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, `${ROOM}?join`);
        const failed: string[] = [];
        room.onActionFailed = (a, m) => failed.push(`${a}: ${m}`);
        room.kick('reed');
        room.kick('reed', 'spam');
        room.setRole('reed', 'participant');
        room.setAffiliation('alice@x', 'outcast', 'rude');
        room.setAffiliation('', 'member');
        room.destroyRoom();
        room.invite('bob@x');
        room.setSubject('');
        room.requestVoice();
        room.changeNick('annie');
        expect(transport.sent.map((f) => [f[0], f[1], f[2], f.length === 4 ? 'request' : 'notify'])).toEqual([
            ['muc', 'kick', { acc: ACC, jid: ROOM, nick: 'reed' }, 'request'],
            ['muc', 'kick', { acc: ACC, jid: ROOM, nick: 'reed', reason: 'spam' }, 'request'],
            ['muc', 'role', { acc: ACC, jid: ROOM, nick: 'reed', role: 'participant' }, 'request'],
            ['muc', 'affiliation', { acc: ACC, jid: ROOM, target: 'alice@x', affiliation: 'outcast', reason: 'rude' }, 'request'],
            ['muc', 'destroy_room', { acc: ACC, jid: ROOM }, 'request'],
            ['muc', 'invite', { acc: ACC, jid: ROOM, to: 'bob@x' }, 'notify'],
            ['muc', 'subject', { acc: ACC, jid: ROOM, body: '' }, 'notify'],
            ['muc', 'request_voice', { acc: ACC, jid: ROOM }, 'notify'],
            ['bookmarks', 'nick', { acc: ACC, jid: ROOM, nick: 'annie' }, 'notify'],
        ]);
        transport.fail('muc', 'destroy_room', 'forbidden');
        await flush();
        expect(failed).toEqual(['Destroy room: forbidden']);
    });
});

describe('the members pane: sections and the count', () => {
    const sorted = [...PEOPLE].sort(compareOccupants);

    it('cuts the room into Moderators, Participants, Visitors, the empty ones left out, in page order', () => {
        const sections = memberSections(sorted, () => false);
        expect(sections.map((x) => [x.section, x.occupants.map((o) => o.nick)])).toEqual([
            ['moderator', ['ann']],
            ['participant', ['alice', 'Bob']],
            ['visitor', ['reed']],
        ]);
        // No visitors, no Visitors section.
        expect(memberSections(sorted.filter((o) => o.role !== 'visitor'), () => false).map((x) => x.section)).toEqual(['moderator', 'participant']);
        // An occupant with no role is under Others, before the ignored.
        const odd = [...sorted, occ('zed', { role: 'none' })];
        expect(memberSections(odd, (o) => o.nick === 'Bob').map((x) => x.section)).toEqual(['moderator', 'participant', 'visitor', 'other', 'ignored']);
    });

    it('puts the ignored last whatever their role, and keeps our own row among the others by nick', () => {
        const people = [occ('emma', { role: 'moderator' }), occ('You', { role: 'moderator', affiliation: 'owner' }), occ('alex', { role: 'moderator', jid: 'alex@x/res' })].sort(
            compareOccupants,
        );
        const sections = memberSections(people, (o) => occupantIgnored(o, ROOM, ['alex@x']));
        expect(sections.map((x) => [x.section, x.occupants.map((o) => o.nick)])).toEqual([
            ['moderator', ['emma', 'You']],
            ['ignored', ['alex']],
        ]);
    });

    it('takes an occupant as ignored by the real JID, or by the room/nick blocked', () => {
        const bob = occ('Bob', { jid: 'bob@x/phone' });
        const anon = occ('ghost');
        expect(occupantIgnored(bob, ROOM, [])).toBe(false);
        expect(occupantIgnored(bob, ROOM, ['bob@x'])).toBe(true);
        expect(occupantIgnored(bob, ROOM, ['bob@y'])).toBe(false);
        expect(occupantIgnored(anon, ROOM, ['bob@x'])).toBe(false);
        expect(occupantIgnored(anon, ROOM, [`${ROOM}/ghost`])).toBe(true);
    });

    it('counts everyone but the ignored for the People button', () => {
        expect(memberCount(sorted, () => false)).toBe(4);
        expect(memberCount(sorted, (o) => o.nick === 'reed')).toBe(3);
        expect(memberCount([], () => false)).toBe(0);
    });

    it("marks an owner with the crown, an admin and a moderator with the shield, a participant and a visitor with theirs", () => {
        expect(rankMark({ role: 'moderator', affiliation: 'owner' })).toMatchObject({ icon: 'crown', label: 'Owner' });
        expect(rankMark({ role: 'participant', affiliation: 'admin' })).toMatchObject({ icon: 'shield', label: 'Admin' });
        expect(rankMark({ role: 'moderator', affiliation: 'member' })).toMatchObject({ icon: 'shield', label: 'Moderator' });
        expect(rankMark({ role: 'participant', affiliation: 'none' })).toMatchObject({ icon: 'person', label: 'Participant' });
        expect(rankMark({ role: 'visitor', affiliation: 'none' })).toMatchObject({ icon: 'eye', label: 'Visitor' });
        expect(rankMark({ role: 'none', affiliation: 'none' })).toBeNull();
    });
});

describe('<aim-muc-details>', () => {
    /** The room's details page, or its people (`people`). */
    async function mounted(people = false) {
        const { transport, store } = await setup();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.people = people;
        el.store = store;
        el.acc = ACC;
        el.jid = `${ROOM}?join`;
        document.body.appendChild(el);
        await el.updateComplete;
        await answerReads(transport);
        await el.updateComplete;
        return { transport, store, el, root: el.shadowRoot! };
    }

    it('draws the room card and you on the details page, and no people there', async () => {
        const { el, root } = await mounted();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Room details');
        expect(root.querySelector('.room-card .chip--count')!.textContent).toBe('4 people');
        expect(root.querySelector('.not-joined')).toBeNull();
        expect(root.querySelector('.subject')!.textContent).toBe('Stage 5');
        expect(root.querySelector('.my-nick')!.textContent).toBe('ann');
        expect(root.querySelector('.my-role')!.textContent).toBe('Moderator');
        expect(root.querySelector('.my-affiliation')!.textContent).toBe('Owner');
        expect(root.querySelector('.occupant')).toBeNull();
        expect(root.querySelector('.group')).toBeNull();
        expect(root.querySelector('#occupant-filter')).toBeNull();
        el.remove();
    });

    it('draws the members in sections with their dots and marks on the people page, and no room cards', async () => {
        const { el, root } = await mounted(true);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Members');
        expect(root.querySelector('.room-card')).toBeNull();
        expect(root.querySelector('.you-card')).toBeNull();
        // No count in the field until something is typed in it.
        expect(root.querySelector('.filter .count')).toBeNull();
        expect([...root.querySelectorAll('.group .label')].map((g) => g.textContent)).toEqual(['Moderators', 'Participants', 'Visitors']);
        expect([...root.querySelectorAll('.group .n')].map((n) => n.textContent)).toEqual(['1', '2', '1']);
        // Our own row says so, with the owner's crown; the others their rank's mark.
        const ann = root.querySelector('[data-nick=ann]')!;
        expect(ann.classList.contains('self')).toBe(true);
        expect(ann.querySelector('.you')!.textContent).toBe('(you)');
        expect(ann.querySelector('.rank')!.getAttribute('aria-label')).toBe('Owner');
        expect(ann.querySelector('.rank svg')!.getAttribute('data-icon')).toBe('crown');
        expect(root.querySelector('[data-nick=Bob] .you')).toBeNull();
        expect(root.querySelector('[data-nick=Bob] .rank svg')!.getAttribute('data-icon')).toBe('person');
        expect(root.querySelector('[data-nick=reed] .rank svg')!.getAttribute('data-icon')).toBe('eye');
        const reed = root.querySelector('[data-nick=reed]')!;
        expect(reed.querySelector('.dot--hollow')).toBeTruthy();
        expect(reed.querySelector('.dot')!.getAttribute('aria-label')).toBe('Away for a while');
        expect(root.querySelector('[data-nick=Bob] .l2')!.textContent).toBe('bob@x');
        // Everyone but ourselves has a menu (a private message, at least).
        expect(root.querySelector('[data-nick=ann] .occupant-menu')).toBeNull();
        expect(root.querySelector('[data-nick=Bob] .occupant-menu')).toBeTruthy();
        expect(root.querySelector('[data-nick=alice] .occupant-menu')).toBeTruthy();
        const avatar = root.querySelector('[data-nick=alice] aim-avatar') as HTMLElement & { jid: string };
        expect(avatar.jid).toBe(`${ROOM}/alice`);
        el.remove();
    });

    it('lists the people this account blocks under Ignored, dimmed, their menu still there', async () => {
        const { transport, store, el, root } = await mounted(true);
        transport.event('blocking', 'Changed', { acc: ACC, list: ['bob@x'] });
        await flush();
        await el.updateComplete;
        expect(blocking(store).list(ACC)).toEqual(['bob@x']);
        expect([...root.querySelectorAll('.section')].map((x) => x.getAttribute('data-section'))).toEqual([
            'moderator',
            'participant',
            'visitor',
            'ignored',
        ]);
        const bob = root.querySelector('[data-section=ignored] [data-nick=Bob]')!;
        expect(bob.classList.contains('ignored')).toBe(true);
        expect(root.querySelector('[data-section=participant] [data-nick=Bob]')).toBeNull();
        (bob.querySelector('.occupant-menu') as HTMLButtonElement).click();
        expect(store.ui.state.menu!.title).toBe('Bob');
        el.remove();
    });

    it('offers the bookmark: an autojoin switch, and leave and remove on the room menu', async () => {
        const { transport, store, el, root } = await mounted();
        const jid = `${ROOM}?join`;
        const sw = root.querySelector<HTMLInputElement>('.autojoin-switch')!;
        // No row in the list yet: not bookmarked.
        expect(sw.checked).toBe(false);
        sw.checked = true;
        sw.dispatchEvent(new Event('change'));
        expect(transport.sent).toContainEqual(['bookmarks', 'item', { acc: ACC, jid, autojoin: 1 }]);
        sw.checked = false;
        sw.dispatchEvent(new Event('change'));
        expect(transport.sent).toContainEqual(['bookmarks', 'leave', { acc: ACC, jid }]);
        root.querySelector<HTMLButtonElement>('.room-menu')!.click();
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(expect.arrayContaining(['Leave room', 'Remove bookmark…']));
        transport.sent = [];
        items.find((i) => i.label === 'Leave room')!.run();
        expect(transport.sent).toEqual([['bookmarks', 'leave', { acc: ACC, jid }]]);
        el.remove();
    });

    it('filters by nick or JID with a count, and Esc clears it', async () => {
        const { el, root } = await mounted(true);
        const input = root.querySelector<HTMLInputElement>('#occupant-filter')!;
        input.value = 'X';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll('.occupant')].map((o) => o.getAttribute('data-nick'))).toEqual(['alice', 'Bob']);
        expect(root.querySelector('.filter .count')!.textContent).toBe('2 of 4');
        expect([...root.querySelectorAll('.group .n')].map((n) => n.textContent)).toEqual(['2']);
        input.value = 'zzz';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(root.querySelector('.empty')!.textContent).toBe('Nobody in this room matches that.');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await el.updateComplete;
        expect(input.value).toBe('');
        expect(root.querySelectorAll('.occupant')).toHaveLength(4);
        el.remove();
    });

    it('gates the occupant menu by caps and the room menu by our standing', async () => {
        const { transport, store, el, root } = await mounted(true);
        root.querySelector<HTMLButtonElement>('[data-nick=alice] .occupant-menu')!.click();
        expect(store.ui.state.menu!.title).toBe('alice');
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual([
            'Private message',
            'Mention',
            'Kick…',
            'Ban…',
            'Revoke voice',
            'Copy address',
        ]);
        store.ui.state.menu!.items.find((i) => i.label === 'Revoke voice')!.run();
        expect(transport.calls('muc', 'role').at(-1)![0]).toEqual({ acc: ACC, jid: ROOM, nick: 'alice', role: 'visitor' });

        // A ban is against the real JID, with the reason given -- or none.
        store.ui.menu({ x: 0, y: 0, items: [] });
        root.querySelector<HTMLButtonElement>('[data-nick=alice] .occupant-menu')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Ban…')!.run();
        const d = store.ui.state.dialog;
        if (d?.type === 'prompt') d.resolve('  ');
        await flush();
        expect(transport.calls('muc', 'affiliation').at(-1)![0]).toEqual({
            acc: ACC,
            jid: ROOM,
            target: 'alice@x',
            affiliation: 'outcast',
        });

        // The room's verbs are on its details page.
        el.people = false;
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.room-menu')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual([
            'Invite someone…',
            'Change subject…',
            'Change my nickname…',
            'Leave room',
            'Remove bookmark…',
            'Destroy room…',
        ]);
        store.ui.state.menu!.items.find((i) => i.label === 'Destroy room…')!.run();
        const c = store.ui.state.dialog;
        expect(c?.type === 'confirm' && c.text).toBe(`Destroy ${ROOM} for everyone, permanently?`);
        if (c?.type === 'confirm') c.resolve(true);
        await flush();
        expect(transport.calls('muc', 'destroy_room')).toHaveLength(1);
        el.remove();
    });

    it('offers a mention of anyone but oneself, which the room\'s composer takes as a pick', async () => {
        const { store, el, root } = await mounted(true);
        store.ui.open('muc-people', { acc: ACC, jid: `${ROOM}?join` });
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Mention')!.run();
        // The sheet is gone, and the ask waits for the room's chat view.
        expect(store.ui.state.sheets.some((s) => s.kind === 'muc-people')).toBe(false);
        expect(mentionAsks(store).take(ACC, 'other@conference.x')).toBeNull();
        const ask = mentionAsks(store).take(ACC, `${ROOM}?join`);
        expect(ask).toMatchObject({ acc: ACC, room: ROOM, nick: 'Bob' });
        // Taken once.
        expect(mentionAsks(store).take(ACC, ROOM)).toBeNull();
        el.remove();
    });

    it('offers a private message to anyone but oneself, and opens it as room/nick', async () => {
        const { store, el, root } = await mounted(true);
        store.ui.open('muc-people', { acc: ACC, jid: `${ROOM}?join` });
        // Bob: no moderation for us to do to him, and still a private message.
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Private message', 'Mention', 'Copy address']);
        store.ui.state.menu!.items.find((i) => i.label === 'Private message')!.run();
        await flush();
        expect(store.state.openChat).toBe(`${ROOM}/Bob`);
        expect(store.ui.state.sheets.some((s) => s.kind === 'muc-people')).toBe(false);
        // Our own row has no menu, so no private message to ourselves.
        store.ui.closeMenu();
        root.querySelector<HTMLElement>('[data-nick=ann]')!.click();
        expect(store.ui.state.menu).toBeNull();
        el.remove();
    });

    it('says a room not joined is unknown until you are in it', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.store = store;
        el.acc = ACC;
        el.jid = ROOM;
        document.body.appendChild(el);
        transport.answer('muc', 'occupants', []);
        transport.answer('muc', 'get_subject', '');
        transport.answer('muc', 'my_nick', '');
        transport.answer('muc', 'is_joined', false);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.not-joined')).toBeTruthy();
        expect(root.querySelector('.no-subject')!.textContent!.trim()).toBe('Nothing is known about this room until you are in it.');
        expect(root.querySelector('.you-card')).toBeNull();
        el.people = true;
        await el.updateComplete;
        expect(root.querySelector('.empty')!.textContent).toContain('You are not in this room');
        el.remove();
    });
});
