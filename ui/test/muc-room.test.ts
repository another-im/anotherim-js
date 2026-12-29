// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Occupant } from '../src/protocol/model.js';
import {
    MucRoom,
    PEOPLE_READ_MS,
    PRESENCE_BATCH_MS,
    canModerate,
    compareOccupants,
    groupOf,
    inviteRefusalText,
    memberCount,
    memberSections,
    occupantIgnored,
    watchInviteRefusals,
    watchSubjectRefusals,
} from '../src/state/muc-room.js';
import { mentionAsks } from '../src/state/mentions.js';
import { Store } from '../src/state/store.js';
import { blocking } from '../src/state/blocking.js';
import { affiliationLabel, rankMark, roleLabel, showLabel } from '../src/views/muc-details.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import '../src/views/muc-details.js';
import { bookmarks } from '../src/state/bookmarks.js';
import { readEyes } from '../src/state/read-eyes.js';
import { fakeBackend, flush } from './fake-transport.js';
import { peopleAnswer } from './people-answer.js';
import { chatRow } from './seeded-store.js';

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
async function answerReads(transport: Awaited<ReturnType<typeof setup>>['transport'], joined = true, people: Occupant[] = PEOPLE) {
    transport.answer('muc', 'people', peopleAnswer(people));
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
            ['people', { acc: ACC, jid: ROOM }],
            ['get_subject', { acc: ACC, jid: ROOM }],
            ['my_nick', { acc: ACC, jid: ROOM }],
            ['is_joined', { acc: ACC, jid: ROOM }],
            ['room_info', { acc: ACC, jid: ROOM }],
        ]);
        await answerReads(transport);
        expect(room.state.occupants.map((o) => o.nick)).toEqual(['ann', 'alice', 'Bob', 'reed']);
        expect(room.state).toMatchObject({ subject: 'Stage 5', myNick: 'ann', joined: true });
        expect(room.me?.affiliation).toBe('owner');
        expect(room.groupCounts()).toEqual({ moderator: 1, participant: 2, visitor: 1, other: 0 });
        expect(room.occupantJid('Bob')).toBe(`${ROOM}/Bob`);
        expect(room.occupantJid('')).toBe('');
    });

    it('follows presence once its burst is over (one sort, one patch), and leaves a departure to the next people read, once per burst', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        await answerReads(transport);
        vi.useFakeTimers();
        try {
            transport.event('muc', 'Presence', {
                acc: ACC,
                jid: ROOM,
                nick: 'reed',
                occupant: occ('reed', { role: 'participant' }) as unknown as JsonValue,
            });
            // Held for the rest of a burst (PRESENCE_BATCH_MS), then one patch.
            let patches = 0;
            const off = room.subscribe(() => patches++);
            transport.event('muc', 'Presence', { acc: ACC, jid: ROOM, nick: 'zed', occupant: occ('zed', { role: 'visitor' }) as unknown as JsonValue });
            expect(room.state.occupants.map((o) => o.nick)).not.toContain('zed');
            await vi.advanceTimersByTimeAsync(PRESENCE_BATCH_MS);
            expect(patches).toBe(1);
            off();
            transport.event('muc', 'Unavailable', { acc: ACC, jid: ROOM, nick: 'zed' });
            transport.event('muc', 'NickChanged', { acc: ACC, jid: ROOM, oldNick: 'zed', newNick: 'zed2' });
            expect(room.state.occupants.map((o) => o.nick)).toEqual(['ann', 'alice', 'Bob', 'reed']);
            expect(room.state.occupants.find((o) => o.nick === 'reed')!.role).toBe('participant');
            // A leave is libtacky's to time (a flap is no change): the row stays.
            transport.event('muc', 'Unavailable', { acc: ACC, jid: ROOM, nick: 'Bob' });
            expect(room.state.occupants.map((o) => o.nick)).toContain('Bob');
            const before = transport.calls('muc', 'people').length;
            transport.event('muc', 'PeopleChanged', { acc: ACC, jid: ROOM });
            transport.event('muc', 'PeopleChanged', { acc: ACC, jid: ROOM });
            transport.event('muc', 'PeopleChanged', { acc: 'other@x', jid: ROOM });
            await vi.advanceTimersByTimeAsync(PEOPLE_READ_MS + 10);
            expect(transport.calls('muc', 'people')).toHaveLength(before + 1);
            transport.answer('muc', 'people', peopleAnswer(PEOPLE.filter((o) => o.nick !== 'Bob')));
            await vi.advanceTimersByTimeAsync(1);
            expect(room.state.occupants.map((o) => o.nick)).not.toContain('Bob');
            transport.event('muc', 'Subject', { acc: ACC, jid: ROOM, subject: 'New' });
            expect(room.state.subject).toBe('New');
            room.dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the absent apart, and someone coming back in leaves them at once', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        await answerReads(transport, true, [
            ...PEOPLE,
            occ('ilmar', { present: false, role: 'none', affiliation: 'member', jid: 'ilmar@x', key: 'ilmar@x' }),
            occ('oskar', { present: false, role: 'none', subscribed: true, key: 'nick:oskar' }),
        ]);
        expect(room.state.occupants.map((o) => o.nick)).toEqual(['ann', 'alice', 'Bob', 'reed']);
        expect(room.state.absent.map((o) => o.nick)).toEqual(['ilmar', 'oskar']);
        transport.event('muc', 'Presence', {
            acc: ACC,
            jid: ROOM,
            nick: 'ilmar',
            occupant: occ('ilmar', { jid: 'ilmar@x/phone' }) as unknown as JsonValue,
        });
        room.flushPresences();
        expect(room.state.absent.map((o) => o.nick)).toEqual(['oskar']);
        expect(room.state.occupants.map((o) => o.nick)).toContain('ilmar');
        room.dispose();
    });

    it('takes the hats off a row whose presence wears none (RV18 L6)', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        await answerReads(transport, true, [...PEOPLE.filter((o) => o.nick !== 'reed'), occ('reed', { hats: [{ uri: 'urn:h', title: 'Host' }] })]);
        expect(room.state.occupants.find((o) => o.nick === 'reed')!.hats).toHaveLength(1);
        transport.event('muc', 'Presence', { acc: ACC, jid: ROOM, nick: 'reed', occupant: occ('reed', { show: 'away' }) as unknown as JsonValue });
        room.flushPresences();
        expect(room.state.occupants.find((o) => o.nick === 'reed')!.hats).toEqual([]);
        room.dispose();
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

    it('re-reads on Joined and on connect keeping what it shows until the answer, keeps the people on Left, and empties on Destroyed', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        await answerReads(transport);
        // A reconnect's leave: libtacky still lists who was here, so the page does.
        transport.event('muc', 'Left', { acc: ACC, jid: ROOM });
        expect(room.state.joined).toBe(false);
        expect(room.state.occupants).toHaveLength(4);
        transport.event('muc', 'Joined', { acc: ACC, jid: ROOM, nick: 'ann' });
        // Asked again, nothing emptied while the answer is on its way.
        expect(transport.calls('muc', 'people').length).toBeGreaterThanOrEqual(2);
        expect(room.state.occupants).toHaveLength(4);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        const asked = transport.calls('muc', 'people').length;
        transport.event('muc', 'Destroyed', { acc: ACC, jid: ROOM });
        expect(room.state).toMatchObject({ occupants: [], absent: [], subject: '', myNick: '', joined: false });
        room.dispose();
        transport.event('muc', 'Joined', { acc: ACC, jid: ROOM, nick: 'ann' });
        expect(transport.calls('muc', 'people')).toHaveLength(asked);
    });

    // Issue #253 K44: after Leave the sheet still said "You in this room", our nick and role.
    it('forgets our nick and our own row on Left, so nothing reads as if we were still in', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        await answerReads(transport);
        expect(room.me?.role).toBe('moderator');
        transport.event('muc', 'Left', { acc: ACC, jid: ROOM });
        expect(room.state).toMatchObject({ joined: false, myNick: '' });
        expect(room.me).toBeUndefined();
        room.dispose();
    });

    it('drops a read answered after the room was re-asked', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        room.refresh();
        const [, stale] = transport.calls('muc', 'people')[0]!;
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
        room.setAffiliation('carol@x/phone', 'member');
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
            ['muc', 'affiliation', { acc: ACC, jid: ROOM, target: 'carol@x', affiliation: 'member' }, 'request'],
            ['muc', 'destroy_room', { acc: ACC, jid: ROOM }, 'request'],
            ['muc', 'direct_invite', { acc: ACC, jid: ROOM, to: 'bob@x' }, 'notify'],
            ['muc', 'subject', { acc: ACC, jid: ROOM, body: '' }, 'notify'],
            ['muc', 'request_voice', { acc: ACC, jid: ROOM }, 'notify'],
            ['bookmarks', 'nick', { acc: ACC, jid: ROOM, nick: 'annie' }, 'notify'],
        ]);
        transport.fail('muc', 'destroy_room', 'forbidden');
        await flush();
        expect(failed).toEqual(['Delete room: Not allowed']);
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
    async function mounted(people = false, occupants: Occupant[] = PEOPLE) {
        const { transport, store } = await setup();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.people = people;
        el.store = store;
        el.acc = ACC;
        el.jid = `${ROOM}?join`;
        document.body.appendChild(el);
        await el.updateComplete;
        await answerReads(transport, true, occupants);
        await el.updateComplete;
        return { transport, store, el, root: el.shadowRoot! };
    }

    it('draws the room card and you on the details page, and no people there', async () => {
        const { el, root } = await mounted();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Room details');
        expect((root.querySelector('aim-sheet') as HTMLElement & { count: number | null }).count).toBeNull();
        expect(root.querySelector('.room-card .chip--count')!.textContent).toBe('4 here');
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

    it('keeps the you-card row inside its field: the nick ellipsises, the chips never shrink and wrap under it', async () => {
        // The user, 2026-11-07: a long nick pushed the Moderator chip past
        // the pane. happy-dom lays nothing out, so the rules that hold the
        // row are checked here and the geometry in the WebKit smoke's
        // "room details long nick" screens. The field primitive since dialogs-1214.
        const { el, root } = await mounted();
        const me = root.querySelector('.you-card .me')!;
        expect([...me.children].map((c) => c.className)).toEqual(['my-nick', 'chip my-role', 'chip acc chip--owner my-affiliation']);
        const css = (customElements.get('aim-muc-details') as unknown as { styles: Array<{ cssText?: string }> }).styles
            .flat(Infinity as 1)
            .map((x) => (x as { cssText?: string }).cssText ?? '')
            .join('\n')
            .replace(/\s+/g, ' ');
        const rule = (sel: string) => css.match(new RegExp(`(?:^|[}/] )${sel.replace(/[.*]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
        expect(rule('.me')).toMatch(/flex-wrap: wrap;.*min-width: 0;/);
        expect(rule('.me .my-nick')).toMatch(/min-width: 0;.*max-width: 100%;.*text-overflow: ellipsis;/);
        expect(rule('.chip')).toContain('flex: none');
        el.remove();
    });

    it('draws the members in sections with their dots and marks on the people page, and no room cards', async () => {
        const { el, root } = await mounted(true);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Members');
        expect(root.querySelector('.room-card')).toBeNull();
        expect(root.querySelector('.you-card')).toBeNull();
        // How many are in, beside the heading (the user, 2026-10-25: "show
        // this counter somewhere (I guess in Members pane)").
        const sheet = root.querySelector('aim-sheet') as HTMLElement & { count: number | null; updateComplete: Promise<unknown> };
        await sheet.updateComplete;
        expect(sheet.count).toBe(4);
        expect(sheet.shadowRoot!.querySelector('h2 .heading-text')!.textContent).toBe('Members');
        expect(sheet.shadowRoot!.querySelector('h2 .heading-count')!.textContent).toBe('4');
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
        // The chat list's dot (state/presence-dot.ts): extended away's ring, its words as the list's title.
        expect(reed.querySelector('.face .dot.dot--xa')).toBeTruthy();
        expect(reed.querySelector('.dot')!.getAttribute('title')).toBe('Extended away');
        // Under a name the status line, never the address: that is the row's tooltip.
        expect(root.querySelector('[data-nick=Bob] .l2')!.textContent).not.toBe('bob@x');
        expect(root.querySelector('[data-nick=Bob] .open')!.getAttribute('title')).toBe('bob@x');
        expect(root.querySelector('[data-nick=reed] .l2')!.textContent).toBe('Extended away');
        // Everyone but ourselves has a menu (a private message, at least).
        expect(root.querySelector('[data-nick=ann] .occupant-menu')).toBeNull();
        expect(root.querySelector('[data-nick=Bob] .occupant-menu')).toBeTruthy();
        expect(root.querySelector('[data-nick=alice] .occupant-menu')).toBeTruthy();
        const avatar = root.querySelector('[data-nick=alice] aim-avatar') as HTMLElement & { jid: string };
        expect(avatar.jid).toBe(`${ROOM}/alice`);
        el.remove();
    });

    // #137: the chat list said Away and the room's members Online for the
    // same contact. A room hears one device's presence, no idle time; the
    // chat row is the contact's own across their devices.
    it("gives a contact the chat list's dot, the room's presence only to the rest (#137)", async () => {
        const { transport, store } = await setup();
        const ago = (ms: number) => (Date.now() - ms) * 1000;
        store.state.chats = [
            // Online and idle half an hour: Away in the chat list.
            chatRow({ acc: ACC, jid: 'bob@x', presence: 'available', idle_since: ago(30 * 60_000) }),
            // A row with no presence (we are not sent it): the room's stands.
            chatRow({ acc: ACC, jid: 'alice@x', presence: '' }),
            // Our own row never stands in for the room's word about us.
            chatRow({ acc: ACC, jid: ACC, presence: 'xa' }),
        ];
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.people = true;
        el.store = store;
        el.acc = ACC;
        el.jid = `${ROOM}?join`;
        document.body.appendChild(el);
        await el.updateComplete;
        await answerReads(transport, true, PEOPLE);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const dot = (nick: string) => root.querySelector(`[data-nick=${nick}] .face .dot`)?.className.trim();
        expect(dot('Bob')).toBe('dot dot--busy');
        expect(dot('alice')).toBe('dot dot--bad');
        // An occupant with no real JID: the room's presence.
        expect(dot('reed')).toBe('dot dot--xa');
        expect(dot('ann')).not.toContain('dot--xa');
        // The row moves, the members follow it.
        store.state.chats = [chatRow({ acc: ACC, jid: 'bob@x', presence: 'dnd' })];
        el.requestUpdate();
        await el.updateComplete;
        expect(dot('Bob')).toBe('dot dot--bad');
        el.remove();
    });

    // The user, 2026-11-20: "i cant @tag member of our chat which is currently
    // offline, nor it shows in the participants".
    const AWAY: Occupant[] = [
        occ('ilmar', { present: false, role: 'none', affiliation: 'member', jid: 'ilmar@x', occupant_id: 'occ-ilmar', key: 'ilmar@x' }),
        occ('oskar', { present: false, role: 'none', subscribed: true, key: 'nick:oskar' }),
        occ('', { present: false, role: 'none', affiliation: 'admin', jid: 'tiiu@x', key: 'tiiu@x' }),
    ];

    it('lists who belongs to the room and is not in it under Offline, dimmed, after the roles and before the ignored; the count is every member', async () => {
        const { el, root } = await mounted(true, [...PEOPLE, ...AWAY]);
        expect([...root.querySelectorAll('.group .label')].map((g) => g.textContent)).toEqual(['Moderators', 'Participants', 'Visitors', 'Offline members']);
        const offline = root.querySelector('[data-section=offline]')!;
        expect(offline.querySelector('button.group')!.getAttribute('aria-expanded')).toBe('true');
        expect([...offline.querySelectorAll('.occupant.absent strong')].map((n) => n.textContent)).toEqual(['ilmar', 'oskar', 'tiiu@x']);
        // What each is to the room as a mark after the name, "Offline" under it, the address the tooltip; an admin's shield.
        expect(offline.querySelector('[data-nick=ilmar] .rank')!.getAttribute('title')).toBe('Member');
        expect(offline.querySelector('[data-nick=ilmar] .l2')!.textContent).toBe('Offline');
        expect(offline.querySelector('[data-nick=ilmar] .open')!.getAttribute('title')).toBe('ilmar@x');
        expect(offline.querySelector('[data-nick=oskar] .rank')!.getAttribute('title')).toBe('Subscriber');
        expect(offline.querySelector('[data-key="tiiu@x"] .rank')!.getAttribute('title')).toBe('Admin');
        expect(offline.querySelectorAll('[data-key="tiiu@x"] .l2')).toHaveLength(1);
        expect(offline.querySelector('[data-key="tiiu@x"] .rank svg')!.getAttribute('data-icon')).toBe('shield');
        // No presence dot for someone away.
        expect(offline.querySelector('.dot')).toBeNull();
        const sheet = root.querySelector('aim-sheet') as HTMLElement & { count: number | null };
        expect(sheet.count).toBe(7);
        el.remove();
    });

    // Issue 74: after a nick change (Max -> Maxх) the room's MUC/Sub
    // subscription keeps the old nick, and the members listed the person
    // twice: Maxх here and a ghost Max offline, the count one too many.
    describe('one person once: an occupant and their subscription (issue 74)', () => {
        const ME = occ('ann', { role: 'moderator', affiliation: 'owner', jid: ACC });
        const rows = (root: ShadowRoot) => [...root.querySelectorAll('.occupant')].map((n) => n.getAttribute('data-nick'));
        const count = async (root: ShadowRoot) => {
            const sheet = root.querySelector('aim-sheet') as HTMLElement & { count: number | null; updateComplete: Promise<unknown> };
            await sheet.updateComplete;
            return sheet.count;
        };

        it('merges a subscriber with the same real JID into the occupant row, and counts them once', async () => {
            const { el, root } = await mounted(true, [
                ME,
                occ('Maxх', { jid: 'assfg@another.im/phone' }),
                occ('Max', { present: false, role: 'none', subscribed: true, jid: 'assfg@another.im', key: 'assfg@another.im' }),
            ]);
            expect(rows(root)).toEqual(['ann', 'Maxх']);
            expect(root.querySelector('[data-section=offline]')).toBeNull();
            expect(await count(root)).toBe(2);
            el.remove();
        });

        it('merges by the occupant id in a room that hides real JIDs', async () => {
            const { el, root } = await mounted(true, [
                ME,
                occ('Maxх', { occupant_id: 'occ-max' }),
                occ('Max', { present: false, role: 'none', subscribed: true, occupant_id: 'occ-max', key: 'occ:occ-max' }),
            ]);
            expect(rows(root)).toEqual(['ann', 'Maxх']);
            expect(await count(root)).toBe(2);
            el.remove();
        });

        it('keeps different people apart: another JID, another occupant id, or a subscriber known by nick alone', async () => {
            const { el, root } = await mounted(true, [
                ME,
                occ('Maxх', { jid: 'assfg@another.im', occupant_id: 'occ-max' }),
                occ('Max', { present: false, role: 'none', subscribed: true, jid: 'other@another.im', key: 'other@another.im' }),
                occ('Mia', { present: false, role: 'none', subscribed: true, occupant_id: 'occ-mia', key: 'occ:occ-mia' }),
                occ('Moe', { present: false, role: 'none', subscribed: true, key: 'nick:Moe' }),
            ]);
            expect(rows(root)).toEqual(['ann', 'Maxх', 'Max', 'Mia', 'Moe']);
            expect(await count(root)).toBe(5);
            el.remove();
        });
    });

    it('closes Offline from its heading, and starts it closed past ten, as Fluux does', async () => {
        const many = Array.from({ length: 11 }, (_, i) => occ(`gone${i}`, { present: false, role: 'none', affiliation: 'member', key: `nick:gone${i}` }));
        const { el, root } = await mounted(true, [...PEOPLE, ...many]);
        const head = () => root.querySelector<HTMLButtonElement>('[data-section=offline] button.group')!;
        expect(head().getAttribute('aria-expanded')).toBe('false');
        expect(head().querySelector('.n')!.textContent).toBe('11');
        expect(root.querySelectorAll('.occupant.absent')).toHaveLength(0);
        head().click();
        await el.updateComplete;
        expect(root.querySelectorAll('.occupant.absent')).toHaveLength(11);
        el.remove();
    });

    it("mentions someone away by their occupant id and address, the room's composer taking it as a pick", async () => {
        const { store, el, root } = await mounted(true, [...PEOPLE, ...AWAY]);
        store.ui.open('muc-people', { acc: ACC, jid: `${ROOM}?join` });
        root.querySelector<HTMLButtonElement>('[data-nick=ilmar] .occupant-menu')!.click();
        const labels = store.ui.state.menu!.items.filter(Boolean).map((i) => (i as { label: string }).label);
        expect(labels).toContain('Mention');
        expect(labels).not.toContain('Private message');
        store.ui.state.menu!.items.find((i) => i && i.label === 'Mention')!.run();
        expect(mentionAsks(store).take(ACC, ROOM)).toMatchObject({ nick: 'ilmar', occupant_id: 'occ-ilmar', jid: 'ilmar@x' });
        el.remove();
    });

    it('offers no Mention of a nick-less member in a room that hides real JIDs, saying why; a non-anonymous room mentions them by address', async () => {
        const away = occ('', { present: false, role: 'none', affiliation: 'member', jid: 'tiiu@x', key: 'tiiu@x' });
        const { transport, store, el, root } = await mounted(true, [...PEOPLE, away]);
        const menu = () => {
            root.querySelector<HTMLButtonElement>('.occupant.absent[data-key="tiiu@x"] .occupant-menu')!.click();
            return store.ui.state.menu!.items.find((i) => i && i.label === 'Mention')!;
        };
        // Not said to be non-anonymous: the address would reach everyone.
        const hidden = menu();
        expect(hidden.inactive).toBe(true);
        expect(hidden.subtitle).toBe('No nickname to mention them by here');
        hidden.run();
        expect(mentionAsks(store).take(ACC, ROOM)).toBeNull();
        store.ui.closeMenu();
        transport.event('muc', 'RoomInfo', { acc: ACC, jid: ROOM, info: { fetched: true, non_anonymous: true } });
        await el.updateComplete;
        const shown = menu();
        expect(shown.inactive).toBeUndefined();
        shown.run();
        expect(mentionAsks(store).take(ACC, ROOM)).toMatchObject({ nick: 'tiiu', jid: 'tiiu@x', byJid: true });
        el.remove();
    });

    it("draws an occupant's hats after the name, three at most and the rest as +N, and one person's other devices as a count", async () => {
        const hat = (title: string, hue?: number) => ({ uri: `urn:h:${title}`, title, ...(hue === undefined ? {} : { hue }) });
        const people = [
            ...PEOPLE.filter((o) => o.nick !== 'Bob'),
            occ('Bob', { jid: 'bob@x', hats: [hat('Host', 120), hat('Docs', 40), hat('Ops', 300), hat('QA')], also: ['bob-phone'] }),
            ...AWAY.map((o) => (o.nick === 'oskar' ? { ...o, hats: [hat('Guest', 200)] } : o)),
        ];
        const { el, root } = await mounted(true, people);
        const bob = root.querySelector('[data-nick=Bob]')!;
        expect([...bob.querySelectorAll('.hat')].map((h) => h.textContent)).toEqual(['Host', 'Docs', 'Ops', '+1']);
        expect(bob.querySelector('.hat.more')!.getAttribute('title')).toBe('QA');
        expect(bob.querySelector('.hat.hued')!.getAttribute('style')).toMatch(/--hat-h:/);
        expect(bob.querySelector('.you')!.textContent).toBe('×2');
        expect([...root.querySelectorAll('[data-nick=oskar] .hat')].map((h) => h.textContent)).toEqual(['Guest']);
        el.remove();
    });

    it("lets an owner put a room's hat on someone and take it off from their menu, by real JID, and offers Hats… on the room menu", async () => {
        const { transport, store, el, root } = await mounted(true);
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        // The hats are read the first time a menu needs them.
        transport.answer('muc', 'hats', [{ uri: 'urn:h', title: 'Host' }]);
        transport.answer('muc', 'assigned_hats', [{ uri: 'urn:h', title: 'Host', jid: 'alice@x' }]);
        await flush();
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        const give = store.ui.state.menu!.items.find((i) => i && i.label === 'Give hat Host');
        expect(give).toBeTruthy();
        give!.run();
        expect(transport.calls('muc', 'assign_hat')[0]![0]).toEqual({ acc: ACC, jid: ROOM, user: 'bob@x', uri: 'urn:h' });
        root.querySelector<HTMLButtonElement>('[data-nick=alice] .occupant-menu')!.click();
        expect(store.ui.state.menu!.items.some((i) => i && i.label === 'Take off Host')).toBe(true);
        // The room menu has Hats… for an owner, active while the room's disco#info is read and once it names hats.
        el.people = false;
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.room-menu')!.click();
        expect(store.ui.state.menu!.items.find((i) => i && i.label === 'Hats…')).toMatchObject({ icon: 'tag' });
        expect(store.ui.state.menu!.items.find((i) => i && i.label === 'Hats…')!.inactive).toBeUndefined();
        transport.answer('muc', 'room_info', { features: ['urn:xmpp:hats:0'] });
        await flush();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.room-menu')!.click();
        const hatsItem = store.ui.state.menu!.items.find((i) => i && i.label === 'Hats…');
        expect(hatsItem).toBeTruthy();
        expect(hatsItem!.inactive).toBeUndefined();
        hatsItem!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'room-hats', props: { acc: ACC, jid: ROOM } });
        el.remove();
    });

    it('lists the people this account blocks under Ignored, dimmed, their menu still there', async () => {
        const { transport, store, el, root } = await mounted(true);
        transport.event('blocking', 'Changed', { acc: ACC, list: ['bob@x'] });
        await flush();
        await el.updateComplete;
        expect(blocking(store).list(ACC)).toEqual(['bob@x']);
        // The heading's count leaves the ignored out.
        expect((root.querySelector('aim-sheet') as HTMLElement & { count: number | null }).count).toBe(3);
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

    it("offers \"Show who read\": the room's eyes on by default, off for this room alone", async () => {
        const { store, el, root } = await mounted();
        const sw = root.querySelector<HTMLInputElement>('.eyes-switch')!;
        expect(sw.closest('label')!.textContent).toContain('Show who read');
        expect(sw.checked).toBe(true);
        sw.checked = false;
        sw.dispatchEvent(new Event('change'));
        expect(readEyes(store).shown(ACC, ROOM)).toBe(false);
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('.eyes-switch')!.checked).toBe(false);
        readEyes(store).set(ACC, ROOM, true);
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('.eyes-switch')!.checked).toBe(true);
        el.remove();
    });

    it('filters by nick or JID with a count, and Esc clears it', async () => {
        const { el, root } = await mounted(true);
        root.querySelector<HTMLButtonElement>('.find-toggle')!.click();
        await el.updateComplete;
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

    it('bans, grants and revokes membership by the bare real JID, never the full one presence gives (interop B2 item 2)', async () => {
        const caps = { ...NONE, ban: true, grant_membership: true, revoke_membership: true };
        const occupants = [...PEOPLE.filter((o) => o.nick !== 'alice'), occ('alice', { jid: 'alice@x/gajim.QS09', caps })];
        const { transport, store, el, root } = await mounted(true, occupants);
        const pick = (label: string) => {
            store.ui.menu({ x: 0, y: 0, items: [] });
            root.querySelector<HTMLButtonElement>('[data-nick=alice] .occupant-menu')!.click();
            store.ui.state.menu!.items.find((i) => i.label === label)!.run();
        };
        pick('Ban…');
        const d = store.ui.state.dialog;
        if (d?.type === 'prompt') d.resolve('');
        await flush();
        pick('Grant membership');
        // One name for one change: "Remove membership", as an absent member's menu has it (issue #251 K225).
        pick('Remove membership');
        expect(transport.calls('muc', 'affiliation').map(([a]) => [a.target, a.affiliation])).toEqual([
            ['alice@x', 'outcast'],
            ['alice@x', 'member'],
            ['alice@x', 'none'],
        ]);
        el.remove();
    });

    it('gates the occupant menu by caps and the room menu by our standing', async () => {
        const { transport, store, el, root } = await mounted(true);
        root.querySelector<HTMLButtonElement>('[data-nick=alice] .occupant-menu')!.click();
        expect(store.ui.state.menu!.title).toBe('alice');
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual([
            'Profile',
            'Private message',
            'Mention',
            // Her files by themselves, as a contact's (views/trust-sender.ts).
            'Always download files',
            'Kick…',
            'Ban…',
            'Revoke voice',
            // An owner's way to the room's Hats sheet, there whatever hats the room has (the user, 2026-11-21).
            'Hats…',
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
            'Invite…',
            'Change subject…',
            'Change my nickname…',
            'Room settings…',
            'Manage members…',
            'Hats…',
            'Leave room',
            'Remove bookmark…',
            'Delete room…',
        ]);
        store.ui.state.menu!.items.find((i) => i.label === 'Manage members…')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'room-members', props: { acc: ACC, jid: ROOM } });
        root.querySelector<HTMLButtonElement>('.room-menu')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Delete room…')!.run();
        const c = store.ui.state.dialog;
        expect(c?.type === 'confirm' && c.text).toBe(`Delete ${ROOM} for everyone, permanently?`);
        if (c?.type === 'confirm') c.resolve(true);
        await flush();
        expect(transport.calls('muc', 'destroy_room')).toHaveLength(1);
        el.remove();
    });

    /** The labels of the menu an absent row's button opens. */
    function absentMenu(root: ShadowRoot, store: Store, key: string): string[] {
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>(`.occupant.absent[data-key="${key}"] .occupant-menu`)!.click();
        return store.ui.state.menu!.items.filter(Boolean).map((i) => (i as { label: string }).label);
    }

    it("offers an absent person what libtacky's caps allow by their real JID: the affiliations, Ban…, never Kick nor a role verb", async () => {
        // An absent admin, as libtacky stamps them for an owner (a kick in the caps would be its bug; the menu still has none).
        const caps = { ...NONE, kick: true, make_moderator: true, ban: true, make_member: true, make_owner: true, make_admin: false };
        const away = occ('Tiiu', { present: false, role: 'none', affiliation: 'admin', jid: 'tiiu@x', key: 'tiiu@x', caps });
        const { transport, store, el, root } = await mounted(true, [...PEOPLE, away]);
        expect(absentMenu(root, store, 'tiiu@x')).toEqual(['Mention', 'Make owner', 'Make member', 'Ban…', 'Hats…', 'Copy address']);
        expect(store.ui.state.menu).toMatchObject({ title: 'Tiiu', subtitle: 'tiiu@x' });
        const items = store.ui.state.menu!.items;
        expect(items.find((i) => i.label === 'Make owner')!.separator).toBe(true);
        items.find((i) => i.label === 'Make member')!.run();
        items.find((i) => i.label === 'Make owner')!.run();
        await flush();
        expect(transport.calls('muc', 'affiliation').map(([a]) => [a.target, a.affiliation])).toEqual([
            ['tiiu@x', 'member'],
            ['tiiu@x', 'owner'],
        ]);
        // A ban asks first, titled with their name, the reason optional.
        absentMenu(root, store, 'tiiu@x');
        store.ui.state.menu!.items.find((i) => i.label === 'Ban…')!.run();
        const d = store.ui.state.dialog;
        expect(d).toMatchObject({ type: 'prompt', title: 'Ban Tiiu' });
        if (d?.type === 'prompt') d.resolve(' spam ');
        await flush();
        expect(transport.calls('muc', 'affiliation').at(-1)![0]).toEqual({ acc: ACC, jid: ROOM, target: 'tiiu@x', affiliation: 'outcast', reason: 'spam' });
        el.remove();
    });

    it('says Make member for an absent person with no affiliation, and offers an admin no Make admin or Make owner', async () => {
        const asAdmin = { ...NONE, ban: true, revoke_membership: true };
        const people = [
            ...PEOPLE,
            occ('ilmar', { present: false, role: 'none', affiliation: 'member', jid: 'ilmar@x', key: 'ilmar@x', caps: asAdmin }),
            occ('lena', { present: false, role: 'none', jid: 'lena@x', key: 'lena@x', sender: true, caps: { ...NONE, ban: true, grant_membership: true } }),
        ];
        const { transport, store, el, root } = await mounted(true, people);
        expect(absentMenu(root, store, 'ilmar@x')).toEqual(['Mention', 'Remove membership', 'Ban…', 'Hats…', 'Copy address']);
        store.ui.state.menu!.items.find((i) => i.label === 'Remove membership')!.run();
        expect(absentMenu(root, store, 'lena@x')).toEqual(['Mention', 'Make member', 'Ban…', 'Hats…', 'Copy address']);
        store.ui.state.menu!.items.find((i) => i.label === 'Make member')!.run();
        await flush();
        expect(transport.calls('muc', 'affiliation').map(([a]) => [a.target, a.affiliation])).toEqual([
            ['ilmar@x', 'none'],
            ['lena@x', 'member'],
        ]);
        el.remove();
    });

    it('offers Unsubscribe for a subscriber only with the cap, and takes it away by their bare JID', async () => {
        const people = [
            ...PEOPLE,
            occ('kadri', { present: false, role: 'none', jid: 'kadri@x', key: 'kadri@x', subscribed: true, caps: { ...NONE, unsubscribe: true } }),
            occ('olev', { present: false, role: 'none', jid: 'olev@x', key: 'olev@x', subscribed: true }),
        ];
        const { transport, store, el, root } = await mounted(true, people);
        expect(absentMenu(root, store, 'olev@x')).toEqual(['Mention', 'Hats…', 'Copy address']);
        expect(absentMenu(root, store, 'kadri@x')).toEqual(['Mention', 'Unsubscribe', 'Hats…', 'Copy address']);
        store.ui.state.menu!.items.find((i) => i.label === 'Unsubscribe')!.run();
        await flush();
        expect(transport.calls('mucsub', 'unsubscribe_user')[0]![0]).toEqual({ acc: ACC, jid: ROOM, user_jid: 'kadri@x' });
        el.remove();
    });

    it("offers the present the owner's verbs too: role verbs together, then Make owner, Make admin, Make member", async () => {
        const caps = { ...NONE, revoke_moderator: true, make_owner: true, make_admin: true, ban: true };
        const people = [
            ...PEOPLE.filter((o) => o.nick !== 'Bob'),
            occ('Bob', { role: 'moderator', jid: 'bob@x/phone', caps }),
            occ('pavel', { role: 'moderator', affiliation: 'admin', jid: 'pavel@x', caps: { ...NONE, make_member: true, make_owner: true, ban: true } }),
        ];
        const { transport, store, el, root } = await mounted(true, people);
        const labels = (nick: string) => {
            store.ui.closeMenu();
            root.querySelector<HTMLButtonElement>(`[data-nick=${nick}] .occupant-menu`)!.click();
            return store.ui.state.menu!.items.map((i) => i.label);
        };
        expect(labels('Bob')).toEqual(['Profile', 'Private message', 'Mention', 'Always download files', 'Ban…', 'Revoke moderator', 'Make owner', 'Make admin', 'Hats…', 'Copy address']);
        expect(store.ui.state.menu!.items.find((i) => i.label === 'Make owner')!.separator).toBe(true);
        store.ui.state.menu!.items.find((i) => i.label === 'Revoke moderator')!.run();
        store.ui.state.menu!.items.find((i) => i.label === 'Make admin')!.run();
        expect(labels('pavel')).toEqual(['Profile', 'Private message', 'Mention', 'Always download files', 'Ban…', 'Make owner', 'Make member', 'Hats…', 'Copy address']);
        store.ui.state.menu!.items.find((i) => i.label === 'Make member')!.run();
        await flush();
        expect(transport.calls('muc', 'role').at(-1)![0]).toEqual({ acc: ACC, jid: ROOM, nick: 'Bob', role: 'participant' });
        expect(transport.calls('muc', 'affiliation').map(([a]) => [a.target, a.affiliation])).toEqual([
            ['bob@x', 'admin'],
            ['pavel@x', 'member'],
        ]);
        el.remove();
    });

    it('offers an owner Hats… on a member\'s menu, active while the room\'s hats are still read, opening the Hats sheet', async () => {
        const { transport, store, el, root } = await mounted(true);
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        transport.answer('muc', 'hats', []);
        transport.answer('muc', 'assigned_hats', []);
        await flush();
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        // Not known to have hats yet: Hats… there and active, as on the room menu.
        expect(store.ui.state.menu!.items.find((i) => i.label === 'Hats…')!.inactive).toBeUndefined();
        transport.answer('muc', 'room_info', { features: ['urn:xmpp:hats:0'], fetched: true });
        await flush();
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        const item = store.ui.state.menu!.items.find((i) => i.label === 'Hats…');
        expect(item).toBeTruthy();
        item!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'room-hats', props: { acc: ACC, jid: ROOM } });
        el.remove();
    });

    // The user, 2026-11-21: "when we already have one hat, there is no possibility to go to the hats menu from
    // the members page. The 'Hats…' button is being REPLACED by some hats".
    it("keeps Hats… under a person's hat lines once the room has a hat, opening the Hats sheet", async () => {
        const { transport, store, el, root } = await mounted(true);
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        transport.answer('muc', 'room_info', { features: ['urn:xmpp:hats:0'], fetched: true });
        transport.answer('muc', 'hats', [{ uri: 'urn:h', title: 'Host' }]);
        transport.answer('muc', 'assigned_hats', []);
        await flush();
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        const labels = store.ui.state.menu!.items.map((i) => i.label);
        expect(labels.slice(-3)).toEqual(['Give hat Host', 'Hats…', 'Copy address']);
        const items = store.ui.state.menu!.items;
        expect(items.find((i) => i.label === 'Give hat Host')!.separator).toBe(true);
        expect(items.find((i) => i.label === 'Hats…')!.inactive).toBeUndefined();
        items.find((i) => i.label === 'Hats…')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'room-hats', props: { acc: ACC, jid: ROOM } });
        el.remove();
    });

    it('lists ten of twelve hats on a person, the ones they wear first and then by name, and Hats… after them', async () => {
        const { transport, store, el, root } = await mounted(true);
        transport.answer('muc', 'room_info', { features: ['urn:xmpp:hats:0'], fetched: true });
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        const names = ['Lima', 'Kilo', 'Juliett', 'India', 'Hotel', 'Golf', 'Foxtrot', 'Echo', 'Delta', 'Charlie', 'Bravo', 'Alfa'];
        transport.answer('muc', 'hats', names.map((n) => ({ uri: `urn:h:${n}`, title: n })));
        transport.answer('muc', 'assigned_hats', ['Lima', 'Golf'].map((n) => ({ uri: `urn:h:${n}`, title: n, jid: 'bob@x' })));
        await flush();
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        const labels = store.ui.state.menu!.items.map((i) => i.label);
        const hatLines = labels.filter((l) => l.startsWith('Give hat ') || l.startsWith('Take off '));
        expect(hatLines).toEqual([
            'Take off Golf',
            'Take off Lima',
            'Give hat Alfa',
            'Give hat Bravo',
            'Give hat Charlie',
            'Give hat Delta',
            'Give hat Echo',
            'Give hat Foxtrot',
            'Give hat Hotel',
            'Give hat India',
        ]);
        expect(labels.slice(labels.indexOf('Take off Golf'))).toEqual([...hatLines, 'Hats…', 'Copy address']);
        store.ui.state.menu!.items.find((i) => i.label === 'Take off Lima')!.run();
        await flush();
        expect(transport.calls('muc', 'unassign_hat')[0]![0]).toEqual({ acc: ACC, jid: ROOM, user: 'bob@x', uri: 'urn:h:Lima' });
        el.remove();
    });

    it("keeps Hats… on a person's menu in a room without hats, inactive and saying why, with no hat lines", async () => {
        const { transport, store, el, root } = await mounted(true);
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        transport.answer('muc', 'room_info', { features: [], fetched: true });
        await flush();
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        const item = store.ui.state.menu!.items.find((i) => i.label === 'Hats…');
        expect(item).toMatchObject({ inactive: true, subtitle: 'This room has no hats' });
        item!.run();
        expect(store.ui.state.sheets.some((s) => s.kind === 'room-hats')).toBe(false);
        expect(store.ui.state.menu!.items.some((i) => /^(Give hat|Take off) /.test(i.label))).toBe(false);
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

    it("mentions by the bare real JID (Mention.jid is a bare JID, XEP-0513), as the @ picker does, never the full one presence gives", async () => {
        const occupants = [...PEOPLE.filter((o) => o.nick !== 'Bob'), occ('Bob', { jid: 'bob@x/gajim.QS09', status: 'hi' })];
        const { store, el, root } = await mounted(true, occupants);
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Mention')!.run();
        expect(mentionAsks(store).take(ACC, ROOM)).toMatchObject({ nick: 'Bob', jid: 'bob@x' });
        el.remove();
    });

    it("opens a room-mate's card first in their menu, the members left under it, and not one's own (issue #215)", async () => {
        const occupants = [
            ...PEOPLE.filter((o) => o.nick !== 'Bob' && o.nick !== 'ann'),
            occ('Bob', { jid: 'bob@x', status: 'hi', occupant_id: 'occ-bob' }),
            // Ourselves with a moderation verb, so our own row has a menu.
            occ('ann', { role: 'moderator', affiliation: 'owner', jid: ACC, caps: { ...NONE, kick: true } }),
        ];
        const { store, el, root } = await mounted(true, occupants);
        store.ui.open('muc-people', { acc: ACC, jid: `${ROOM}?join` });
        const first = (nick: string) => {
            store.ui.closeMenu();
            root.querySelector<HTMLButtonElement>(`[data-nick=${nick}] .occupant-menu`)!.click();
            return store.ui.state.menu!.items[0]!;
        };
        // As Bob's picture over a message opens it (chat-view.ts #onOpenOccupant).
        const bob = first('Bob');
        expect(bob).toMatchObject({ label: 'Profile', icon: 'person' });
        bob.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACC, room: ROOM, nick: 'Bob', occupantId: 'occ-bob' } });
        // The members stay under the card, for its close to come back to.
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['muc-people', 'contact-info']);
        store.ui.back();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['muc-people']);
        // One the room gives no occupant id is found by the nick.
        first('reed').run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACC, room: ROOM, nick: 'reed', occupantId: '' } });
        // Our own picture opens nothing, and our own menu has no card either.
        expect(first('ann').label).toBe('Kick…');
        expect(store.ui.state.menu!.items.map((i) => i.label)).not.toContain('Profile');
        el.remove();
    });

    it('offers a private message to anyone but oneself, and opens it as room/nick', async () => {
        const { store, el, root } = await mounted(true);
        // The members over the room's own sheet, as a phone opens them: both go (issue #261).
        store.ui.open('muc-details', { acc: ACC, jid: `${ROOM}?join` });
        store.ui.open('muc-people', { acc: ACC, jid: `${ROOM}?join` });
        // Bob: no moderation for us to do to him, and still a private message.
        root.querySelector<HTMLButtonElement>('[data-nick=Bob] .occupant-menu')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Profile', 'Private message', 'Mention', 'Always download files', 'Hats…', 'Copy address']);
        store.ui.state.menu!.items.find((i) => i.label === 'Private message')!.run();
        await flush();
        expect(store.state.openChat).toBe(`${ROOM}/Bob`);
        expect(store.ui.state.sheets).toEqual([]);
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
        transport.answer('muc', 'people', peopleAnswer([]));
        transport.answer('muc', 'get_subject', '');
        transport.answer('muc', 'my_nick', '');
        transport.answer('muc', 'is_joined', false);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.not-joined')).toBeTruthy();
        expect(root.querySelector('.no-subject')!.textContent!.trim()).toBe('Join the room to see its details.');
        expect(root.querySelector('.you-card')).toBeNull();
        el.people = true;
        await el.updateComplete;
        expect(root.querySelector('.empty')!.textContent).toContain('Join the room to see who is here.');
        el.remove();
    });
});

describe('inviting (the user, 2026-10-25: "i cannot invite anyone there is just no option")', () => {
    /** Answer one of the parallel get_list reads by its list. */
    function answerList(transport: Awaited<ReturnType<typeof setup>>['transport'], what: string, items: JsonValue) {
        const c = transport.calls('muc', 'get_list').find(([a]) => a.what === what);
        if (!c) throw new Error(`no get_list ${what}`);
        transport.deliver(['result', c[1]!, items]);
    }

    async function owned(people: Occupant[] = PEOPLE) {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, `${ROOM}?join`);
        room.refresh();
        transport.answer('muc', 'people', peopleAnswer(people));
        transport.answer('muc', 'my_nick', 'ann');
        // Nothing left out: the same read asked again would take its answer (Backend.SHARED).
        transport.fail('muc', 'room_info', 'not asked yet');
        await flush();
        transport.sent = [];
        return { transport, store, room };
    }

    const invites = (transport: Awaited<ReturnType<typeof setup>>['transport']) =>
        transport.sent.filter((f) => f[0] === 'muc' && (f[1] === 'invite' || f[1] === 'direct_invite')).map((f) => [f[1], f[2]]);

    it('sends a direct invitation per person in an open room, with the line and the bookmark\'s password, and asks nothing more when we are no owner or admin', async () => {
        const { transport, store, room } = await owned(PEOPLE.map((o) => (o.nick === 'ann' ? { ...o, affiliation: 'member' as const } : o)));
        const marks = bookmarks(store);
        void marks.refresh(ACC);
        transport.answer('bookmarks', 'get', [{ jid: ROOM, name: '', nick: 'ann', password: 'quack', autojoin: true }] as JsonValue);
        await flush();
        transport.sent = [];
        const done = room.inviteAll(['carol@x', 'dave@x', 'carol@x', ' '], 'come');
        await flush();
        transport.answer('muc', 'room_info', { jid: ROOM, members_only: false } as JsonValue);
        expect(await done).toEqual({ sent: ['carol@x', 'dave@x'], granted: [], failed: [] });
        expect(transport.calls('muc', 'get_list')).toHaveLength(0);
        expect(invites(transport)).toEqual([
            ['direct_invite', { acc: ACC, jid: ROOM, to: 'carol@x', reason: 'come', password: 'quack' }],
            ['direct_invite', { acc: ACC, jid: ROOM, to: 'dave@x', reason: 'come', password: 'quack' }],
        ]);
    });

    it('in a members-only room we are no owner or admin of, or one that will not say, invites through the room instead, never both ways', async () => {
        const { transport, room } = await owned(PEOPLE.map((o) => (o.nick === 'ann' ? { ...o, affiliation: 'member' as const } : o)));
        const done = room.inviteAll(['carol@x'], 'come');
        await flush();
        transport.answer('muc', 'room_info', { jid: ROOM, members_only: true } as JsonValue);
        await flush();
        // A member may read no list here (a semi-anonymous room): refused, so through the room.
        for (const [, token] of transport.calls('muc', 'get_list')) transport.deliver(['error', token!, 'forbidden']);
        await done;
        expect(transport.calls('muc', 'affiliation')).toHaveLength(0);
        expect(invites(transport)).toEqual([['invite', { acc: ACC, jid: ROOM, to: 'carol@x', reason: 'come' }]]);
        transport.sent = [];
        const unknown = room.inviteAll(['dave@x']);
        await flush();
        transport.fail('muc', 'room_info', 'service-unavailable');
        await unknown;
        expect(invites(transport).map(([m]) => m)).toEqual(['invite']);
    });

    // The tester, 2026-11-24: "everywhere it says the server doesn't allow
    // inviting you, but you still got in". ejabberd refuses a member's
    // mediated invitation into a members-only room (not-allowed) unless the
    // room lets members invite; someone already a member needs none and is
    // sent the direct one, which works (the rig: test_muc_invite.tcl
    // muc-invite-int-member-inviter).
    it('as a member of a members-only room, invites one the room already counts as a member directly, never through the room that would refuse it', async () => {
        const people = [
            ...PEOPLE.map((o) => (o.nick === 'ann' ? { ...o, affiliation: 'member' as const } : o)),
            { nick: '', jid: 'kept@x', affiliation: 'owner', present: false, role: 'none', caps: {} } as unknown as Occupant,
        ];
        const { transport, room } = await owned(people);
        const done = room.inviteAll(['Kept@x', 'listed@x', 'carol@x']);
        await flush();
        transport.answer('muc', 'room_info', { jid: ROOM, members_only: true } as JsonValue);
        await flush();
        expect(transport.calls('muc', 'get_list').map(([a]) => a.what)).toEqual(['owners', 'admins', 'members']);
        answerList(transport, 'owners', []);
        answerList(transport, 'admins', []);
        answerList(transport, 'members', [{ jid: 'listed@x/pc' }]);
        expect(await done).toEqual({ sent: ['Kept@x', 'listed@x', 'carol@x'], granted: [], failed: [] });
        expect(transport.calls('muc', 'affiliation')).toHaveLength(0);
        expect(invites(transport).map(([m, a]) => [m, (a as { to: string }).to])).toEqual([
            ['direct_invite', 'Kept@x'],
            ['direct_invite', 'listed@x'],
            ['invite', 'carol@x'],
        ]);
    });

    it('makes the unlisted members first in a members-only room we own, sparing admins and the banned; each gets one invitation, direct for members', async () => {
        const { transport, room } = await owned();
        const done = room.inviteAll(['carol@x', 'boss@x', 'troll@x', 'Old@x']);
        await flush();
        transport.answer('muc', 'room_info', { jid: ROOM, members_only: true } as JsonValue);
        await flush();
        expect(transport.calls('muc', 'get_list').map(([a]) => a.what)).toEqual(['owners', 'admins', 'members', 'outcasts']);
        answerList(transport, 'owners', [{ jid: ACC }]);
        answerList(transport, 'admins', [{ jid: 'boss@x' }]);
        answerList(transport, 'members', [{ jid: 'old@x/phone' }]);
        answerList(transport, 'outcasts', [{ jid: 'troll@x' }]);
        await flush();
        expect(transport.calls('muc', 'affiliation').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, target: 'carol@x', affiliation: 'member' }]);
        expect(invites(transport)).toHaveLength(0);
        transport.answer('muc', 'affiliation', '');
        const out = await done;
        expect(out).toEqual({ sent: ['carol@x', 'boss@x', 'troll@x', 'Old@x'], granted: ['carol@x'], failed: [] });
        expect(transport.calls('muc', 'direct_invite').map(([a]) => a.to)).toEqual(['carol@x', 'boss@x', 'Old@x']);
        // The banned one is no member: only the room can say no to them, through it alone.
        expect(transport.calls('muc', 'invite').map(([a]) => a.to)).toEqual(['troll@x']);
    });

    it('still invites when the grant is refused, through the room instead, and says so; leaves the grant to the room when the lists cannot be read', async () => {
        const { transport, room } = await owned();
        const done = room.inviteAll(['carol@x']);
        await flush();
        transport.answer('muc', 'room_info', { jid: ROOM, members_only: true } as JsonValue);
        await flush();
        for (const w of ['owners', 'admins', 'members', 'outcasts']) answerList(transport, w, []);
        await flush();
        transport.fail('muc', 'affiliation', 'You do not have permission to do that');
        expect(await done).toEqual({ sent: ['carol@x'], granted: [], failed: [{ jid: 'carol@x', message: 'You do not have permission to do that' }] });
        expect(invites(transport).map(([m]) => m)).toEqual(['invite']);

        transport.sent = [];
        const again = room.inviteAll(['dave@x']);
        await flush();
        transport.answer('muc', 'room_info', { jid: ROOM, members_only: true } as JsonValue);
        await flush();
        transport.fail('muc', 'get_list', 'forbidden');
        for (const w of ['owners', 'admins', 'members']) answerList(transport, w, []);
        expect(await again).toEqual({ sent: ['dave@x'], granted: [], failed: [] });
        expect(transport.calls('muc', 'affiliation')).toHaveLength(0);
        expect(invites(transport).map(([m]) => m)).toEqual(['invite']);

        // An open room is no one's to be made a member of, and needs no word from the room.
        transport.sent = [];
        const open = room.inviteAll(['erin@x']);
        await flush();
        transport.answer('muc', 'room_info', { jid: ROOM, members_only: false } as JsonValue);
        expect(await open).toEqual({ sent: ['erin@x'], granted: [], failed: [] });
        expect(transport.calls('muc', 'get_list')).toHaveLength(0);
        expect(invites(transport).map(([m]) => m)).toEqual(['direct_invite']);
    });

    it("tells a room's refusal as a toast, in the room's words or the condition's", async () => {
        const { transport, store } = await setup();
        watchInviteRefusals(store);
        watchInviteRefusals(store);
        transport.event('muc', 'InviteFailed', { acc: ACC, jid: ROOM, to: 'carol@x', error: 'not-allowed', text: '' });
        await flush();
        expect(store.ui.state.toast).toBe(`Could not invite carol@x to ${ROOM}: This room does not let you invite people`);
        transport.event('muc', 'InviteFailed', { acc: ACC, jid: ROOM, to: 'dave@x', error: 'not-allowed', text: 'Invitations are not allowed in this conference' });
        await flush();
        expect(store.ui.state.toast).toBe(`Could not invite dave@x to ${ROOM}: Invitations are not allowed in this conference`);
        // A stranger's words, issue #346: on one line, nothing in them that turns the line round, and no longer than ours.
        transport.event('muc', 'InviteFailed', { acc: ACC, jid: ROOM, to: 'dave@x', error: 'resource-constraint', text: 'The gateway\n is starting,\u202e try again' });
        await flush();
        expect(store.ui.state.toast).toBe(`Could not invite dave@x to ${ROOM}: The gateway is starting, try again`);
        expect([...inviteRefusalText('not-allowed', 'No. '.repeat(900))]).toHaveLength(200);
        // Issue #250 K216: a contact is named as the chat names them, not by the address.
        store.state.chats = [chatRow({ acc: ACC, jid: 'erin@x', name: 'Erin', name_source: 'roster' })];
        transport.event('muc', 'InviteFailed', { acc: ACC, jid: ROOM, to: 'erin@x', error: 'not-allowed', text: '' });
        await flush();
        expect(store.ui.state.toast).toBe(`Could not invite Erin to ${ROOM}: This room does not let you invite people`);
        expect(inviteRefusalText('item-not-found', '')).toBe('The room is gone');
        // Never the bare condition (FX UI note): short words, else "Refused".
        expect(inviteRefusalText('undefined-condition', '')).toBe('Refused');
        expect(inviteRefusalText('remote-server-timeout', '')).toBe('Their server did not answer');
        expect(inviteRefusalText('service-unavailable', '')).toBe('They cannot be reached now');
        expect(inviteRefusalText('unknown', 'item-not-found')).toBe('The room is gone');
    });
});

describe('a subject the room did not take', () => {
    it('is told, with the words of the room quoted, and is never the subject shown', async () => {
        const { transport, store } = await setup();
        watchSubjectRefusals(store);
        watchSubjectRefusals(store);
        const room = new MucRoom(store, ACC, ROOM);
        transport.event('muc', 'Subject', { acc: ACC, jid: ROOM, nick: 'ann', subject: 'Ducks' });
        room.setSubject('Geese');
        await flush();
        expect(transport.calls('muc', 'subject')).toHaveLength(1);
        expect(room.state.subject).toBe('Ducks');
        const said = vi.spyOn(store.ui, 'toast');
        transport.event('muc', 'SubjectFailed', { acc: ACC, jid: ROOM, error: 'forbidden', text: 'Only\n moderators' });
        await flush();
        expect(said).toHaveBeenCalledTimes(1);
        expect(store.ui.state.toast).toBe(`Could not change the subject of ${ROOM}: Not allowed (“Only moderators”)`);
        expect(room.state.subject).toBe('Ducks');
        store.state.chats = [chatRow({ acc: ACC, jid: `${ROOM}?join`, name: 'Pond', groupchat: true })];
        transport.event('muc', 'SubjectFailed', { acc: ACC, jid: ROOM, error: 'unknown', text: '' });
        await flush();
        expect(store.ui.state.toast).toBe('Could not change the subject of Pond: Not accepted');
        room.dispose();
    });

    it('and a refused right quotes the room', async () => {
        const { transport, store } = await setup();
        const room = new MucRoom(store, ACC, ROOM);
        const failed = vi.fn();
        room.onActionFailed = failed;
        room.setAffiliation('carol@x', 'admin');
        const [, , , token] = transport.sent.filter((f) => f[0] === 'muc' && f[1] === 'affiliation').at(-1) as unknown as [string, string, unknown, number];
        transport.deliver(['error', token, 'The action could not be completed', { condition: 'resource-constraint', type: 'wait', text: 'Too many admins' }] as never);
        await flush();
        expect(failed).toHaveBeenCalledWith('Affiliation change', 'The server is busy (“Too many admins”)');
        room.dispose();
    });
});

describe('<aim-muc-details> invite and right-click', () => {
    async function people() {
        const { transport, store } = await setup();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.people = true;
        el.store = store;
        el.acc = ACC;
        el.jid = `${ROOM}?join`;
        document.body.appendChild(el);
        await el.updateComplete;
        await answerReads(transport);
        await el.updateComplete;
        return { transport, store, el, root: el.shadowRoot! };
    }

    const rightClick = (target: Element, x = 40, y = 50) => {
        const e = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: x, clientY: y });
        target.dispatchEvent(e);
        return e;
    };

    it('puts Invite… on the left of the members page\'s bar, opening the invite picker on the room', async () => {
        const { store, el, root } = await people();
        const invite = root.querySelector<HTMLButtonElement>('aim-sheet > .action.invite')!;
        expect(invite.getAttribute('slot')).toBe('actions');
        expect(invite.textContent!.trim()).toBe('Invite…');
        expect(invite.querySelector('svg')!.getAttribute('data-icon')).toBe('personAdd');
        invite.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-invite', props: { acc: ACC, jid: ROOM, name: ROOM } });
        el.remove();
    });

    it("keeps Invite… on the details page's room menu, opening the same picker", async () => {
        const { store, el, root } = await people();
        el.people = false;
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.room-menu')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Invite…')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-invite', props: { acc: ACC, jid: ROOM } });
        expect(store.ui.state.dialog).toBeFalsy();
        el.remove();
    });

    it("opens an occupant's menu at the pointer on a right-click, the picture's included, and never the webview's", async () => {
        const { store, el, root } = await people();
        const e = rightClick(root.querySelector('[data-nick=alice] aim-avatar')!, 120, 80);
        expect(e.defaultPrevented).toBe(true);
        expect(store.ui.state.menu).toMatchObject({ title: 'alice', x: 120, y: 80 });
        expect(store.ui.state.menu!.items.map((i) => i.label)).toContain('Kick…');
        // Our own row has no menu: the right-click is still nobody's.
        store.ui.closeMenu();
        expect(rightClick(root.querySelector('[data-nick=ann]')!).defaultPrevented).toBe(true);
        expect(store.ui.state.menu).toBeNull();
        // Between the rows and under them, nothing either.
        expect(rightClick(root.querySelector('.members')!).defaultPrevented).toBe(true);
        expect(rightClick(root.querySelector('.group')!).defaultPrevented).toBe(true);
        expect(store.ui.state.menu).toBeNull();
        // The find field keeps its Cut, Copy and Paste.
        root.querySelector<HTMLButtonElement>('.find-toggle')!.click();
        await el.updateComplete;
        expect(rightClick(root.querySelector('#occupant-filter')!).defaultPrevented).toBe(false);
        el.remove();
    });
});
