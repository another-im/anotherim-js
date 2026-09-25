// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import type { ChannelMember } from '../src/state/muc3-channel.js';
import { menuItems } from '../src/views/menus.js';
import { SEMI_NOTICE, affiliationLabel, infoChips, roleLabel, type AimMuc3Details } from '../src/views/muc3-details.js';
import { isChannel, offerInvite } from '../src/views/muc3.js';
import type { AimJoinRoomSheet } from '../src/views/join-room-sheet.js';
import type { AimMuc3Notice } from '../src/views/muc3-notice.js';
import '../src/views/muc3-details.js';
import '../src/views/muc3-notice.js';
import '../src/views/chat-list.js';
import '../src/views/contacts.js';
import '../src/views/rooms.js';
import '../src/views/muc3.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const CHANNEL = 'team@channels.another.im';

function member(nick: string, over: Partial<ChannelMember> = {}): ChannelMember {
    return { id: `p-${nick}`, jid: '', nick, affiliation: 'member', role: 'participant', role_expires: '', affiliation_expires: '', ...over };
}

const INFO = {
    jid: CHANNEL,
    name: 'Team',
    subject: 'Sprint 14',
    members: 5,
    open: 0,
    history: 1,
    anonymity: 'semi',
    password_protected: 1,
    lifetime: 'persistent',
    seq: 4821,
    my_id: 'p-ann',
    my_nick: 'ann',
    my_affiliation: 'owner',
    my_role: 'moderator',
    encrypted: 0,
};

/** As a moderator sees a semi-anonymous channel: every JID but bob's, whose the service withheld. */
const MEMBERS = [
    member('ann', { jid: ACC, affiliation: 'owner', role: 'moderator' }),
    member('pavel', { jid: 'pavel@another.im', affiliation: 'admin', role: 'moderator' }),
    member('bob', { role: 'visitor', role_expires: '2026-09-24T18:00:00Z' }),
    member('mira', { jid: 'mira@example.org' }),
    member('guest', { jid: 'guest@example.net', affiliation_expires: '2026-10-01T00:00:00Z' }),
];

function entry(over: Partial<ChatEntry>): ChatEntry {
    return {
        jid: CHANNEL,
        name: 'Team',
        groupchat: true,
        autojoin: true,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.sent = [];
    return { transport, store };
}

async function mounted(info: Record<string, unknown> = INFO, members: ChannelMember[] = MEMBERS) {
    const { transport, store } = await setup();
    const el = document.createElement('aim-muc3-details') as AimMuc3Details;
    el.store = store;
    el.acc = ACC;
    el.jid = `${CHANNEL}?join`;
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('muc3', 'info', info as unknown as JsonValue);
    transport.answer('muc3', 'members', members as unknown as JsonValue);
    await flush();
    await el.updateComplete;
    const root = el.shadowRoot!;
    const labels = () => store.ui.state.menu?.items.map((i) => i.label) ?? [];
    const openMenu = async (nick: string) => {
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>(`[data-nick=${nick}] .member-menu`)!.click();
        await el.updateComplete;
    };
    return { transport, store, el, root, labels, openMenu };
}

describe('the channel vocabulary on the page', () => {
    it('words affiliations, roles and the type chips', () => {
        expect(['owner', 'admin', 'member', 'outcast', 'none'].map(affiliationLabel)).toEqual(['Owner', 'Admin', 'Member', 'Banned', '']);
        expect(['moderator', 'participant', 'visitor', ''].map(roleLabel)).toEqual(['Moderator', 'Participant', 'Muted', '']);
        expect(
            infoChips({
                jid: CHANNEL,
                name: '',
                subject: '',
                members: 0,
                open: false,
                history: true,
                anonymity: 'semi',
                password_protected: true,
                lifetime: 'temporary',
                seq: 0,
                my_id: '',
                my_nick: '',
                my_affiliation: 'none',
                my_role: '',
                encrypted: false,
            }),
        ).toEqual(['Invite only', 'Password', 'Hides addresses', 'Temporary']);
    });
});

describe('<aim-muc3-details>', () => {
    it('draws the channel card with its chips and the semi notice, you, and every member', async () => {
        const { el, root } = await mounted();
        expect(root.querySelector('.channel-name')!.textContent).toBe('Team');
        expect(root.querySelector('.chip--count')!.textContent).toBe('5 members');
        expect([...root.querySelectorAll('.chip--meta')].map((c) => c.textContent)).toEqual(['Invite only', 'Password', 'Hides addresses']);
        expect(root.querySelector('.channel-card .semi')!.textContent).toContain(SEMI_NOTICE);
        expect(root.querySelector('.subject')!.textContent).toBe('Sprint 14');
        expect(root.querySelector('.edit-subject')).toBeTruthy();
        expect(root.querySelector('.my-nick')!.textContent).toBe('ann');
        expect(root.querySelector('.my-role')!.textContent).toBe('Moderator');
        expect(root.querySelector('.my-affiliation')!.textContent).toBe('Owner');
        expect(root.querySelector('.my-id')!.textContent).toBe('Your id here: p-ann');
        expect([...root.querySelectorAll('.member')].map((m) => m.getAttribute('data-nick'))).toEqual(['ann', 'pavel', 'bob', 'guest', 'mira']);
        // A hidden JID shows the PID; a shown one the address.
        expect(root.querySelector('[data-nick=bob] .l2')!.textContent).toBe('id p-bob');
        expect(root.querySelector('[data-nick=mira] .l2')!.textContent).toBe('mira@example.org');
        // A mute and a timed affiliation each say until when; a default role is not chipped.
        expect(root.querySelector('[data-nick=bob] .expires')!.textContent).toMatch(/^Muted until /);
        expect(root.querySelector('[data-nick=guest] .expires')!.textContent).toMatch(/^Member until /);
        expect(root.querySelector('[data-nick=bob] .chip--role')!.textContent).toBe('Muted');
        expect(root.querySelector('[data-nick=pavel] .chip--role')).toBeNull();
        expect(root.querySelector('[data-nick=ann] .chip--self')).toBeTruthy();
        // Nobody acts on themselves; everyone else offers a menu to an owner.
        expect(root.querySelector('[data-nick=ann] .member-menu')).toBeNull();
        expect(root.querySelector('[data-nick=pavel] .member-menu')).toBeTruthy();
        const avatar = root.querySelector('[data-nick=bob] aim-avatar') as HTMLElement & { jid: string };
        expect(avatar.jid).toBe(`${CHANNEL}/bob`);
        el.remove();
    });

    it('says nothing is known until joined, and no semi notice for a non-anonymous channel', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-muc3-details') as AimMuc3Details;
        el.store = store;
        el.acc = ACC;
        el.jid = CHANNEL;
        document.body.appendChild(el);
        transport.fail('muc3', 'info', 'item-not-found');
        transport.answer('muc3', 'members', []);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.not-joined')).toBeTruthy();
        expect(root.querySelector('.no-subject')!.textContent!.trim()).toBe('Nothing is known about this channel until you are in it.');
        expect(root.querySelector('.you-card')).toBeNull();
        expect(root.querySelector('.empty')!.textContent).toContain('not in this channel');
        el.remove();

        const b = await mounted({ ...INFO, anonymity: 'none', password_protected: 0 });
        expect(b.root.querySelector('.semi')).toBeNull();
        expect([...b.root.querySelectorAll('.chip--meta')].map((c) => c.textContent)).toEqual(['Invite only', 'Addresses visible']);
        b.el.remove();
    });

    it('gates the member menu by §7.4: an owner over an admin, a hidden member, a shown member', async () => {
        const { store, transport, el, labels, openMenu } = await mounted();
        await openMenu('pavel');
        expect(store.ui.state.menu!.title).toBe('pavel');
        expect(store.ui.state.menu!.subtitle).toBe('pavel@another.im');
        // An admin who is a moderator: demote the role, change membership, no promote to admin (already), no whois (JID shown).
        expect(labels()).toEqual(['Mute…', 'Make participant', 'Make member', 'Remove…', 'Ban…', 'Copy address']);

        await openMenu('bob');
        expect(store.ui.state.menu!.subtitle).toBe('id p-bob');
        expect(labels()).toEqual(['Unmute', 'Make moderator…', 'Make admin…', 'Remove…', 'Ban…', 'Who is this?']);
        // Unmute goes straight out, to the PID, as the role the affiliation gives.
        store.ui.state.menu!.items.find((i) => i.label === 'Unmute')!.run();
        expect(transport.calls('muc3', 'role').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, target: 'p-bob', value: 'participant' });

        await openMenu('mira');
        expect(labels()).toEqual(['Mute…', 'Make moderator…', 'Make admin…', 'Remove…', 'Ban…', 'Copy address']);
        store.ui.state.menu!.items.find((i) => i.label === 'Make member')?.run();
        expect(transport.calls('muc3', 'affiliation')).toHaveLength(0);
        el.remove();
    });

    it('an admin acts only below themselves, and a plain member on nobody', async () => {
        const asAdmin = await mounted({ ...INFO, my_id: 'p-pavel', my_nick: 'pavel', my_affiliation: 'admin' });
        expect(asAdmin.root.querySelector('[data-nick=ann] .member-menu')).toBeTruthy(); // Copy address only
        await asAdmin.openMenu('ann');
        expect(asAdmin.labels()).toEqual(['Copy address']);
        await asAdmin.openMenu('bob');
        expect(asAdmin.labels()).toEqual(['Unmute', 'Make moderator…', 'Remove…', 'Ban…', 'Who is this?']);
        asAdmin.el.remove();

        // A member of a semi-anonymous channel sees PIDs and can do nothing; the subject is not theirs to edit.
        const hidden = MEMBERS.map((m) => (m.nick === 'mira' ? m : { ...m, jid: '' }));
        const asMira = await mounted({ ...INFO, my_id: 'p-mira', my_nick: 'mira', my_affiliation: 'member', my_role: 'participant' }, hidden);
        expect(asMira.root.querySelector('.edit-subject')).toBeNull();
        expect(asMira.root.querySelector('[data-nick=bob] .member-menu')).toBeNull();
        expect(asMira.root.querySelector('[data-nick=ann] .l2')!.textContent).toBe('id p-ann');
        asMira.root.querySelector<HTMLButtonElement>('.channel-menu')!.click();
        expect(asMira.labels()).toEqual(['Invite someone…', 'Change my nickname…', 'Leave channel…']);
        asMira.el.remove();
    });

    it('mutes through the dialog: reason and an expiry from the picker, as ISO-8601 UTC', async () => {
        const { store, transport, el, root, openMenu } = await mounted();
        await openMenu('mira');
        store.ui.state.menu!.items.find((i) => i.label === 'Mute…')!.run();
        await el.updateComplete;
        const reason = root.querySelector<HTMLInputElement>('#pending-reason')!;
        const expiry = root.querySelector<HTMLSelectElement>('#pending-expiry')!;
        expect([...expiry.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['1 hour', '1 day', '1 week', 'Forever']);
        expect(root.querySelector<HTMLOptionElement>('#pending-expiry option[selected]')!.value).toBe('1h');
        reason.value = ' Flood ';
        reason.dispatchEvent(new Event('input'));
        expiry.value = '1d';
        expiry.dispatchEvent(new Event('change'));
        await el.updateComplete;
        const before = Date.now();
        root.querySelector<HTMLButtonElement>('.pending .confirm')!.click();
        const [args] = transport.calls('muc3', 'role').at(-1)!;
        expect(args).toMatchObject({ acc: ACC, jid: CHANNEL, target: 'mira@example.org', value: 'visitor', reason: 'Flood' });
        const when = Date.parse(String(args.expires));
        expect(String(args.expires)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
        expect(when - before).toBeGreaterThan(86_400_000 - 2000);
        expect(when - before).toBeLessThan(86_400_000 + 2000);
        await el.updateComplete;
        expect(root.querySelector('.pending')).toBeNull();

        // A ban defaults to forever, which is no `expires` at all; a blank reason is left out.
        await openMenu('mira');
        store.ui.state.menu!.items.find((i) => i.label === 'Ban…')!.run();
        await el.updateComplete;
        expect(root.querySelector<HTMLOptionElement>('#pending-expiry option[selected]')!.value).toBe('forever');
        root.querySelector<HTMLButtonElement>('.pending .confirm')!.click();
        expect(transport.calls('muc3', 'affiliation').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, target: 'mira@example.org', value: 'outcast' });

        // Remove has no picker; Cancel sends nothing.
        await openMenu('mira');
        store.ui.state.menu!.items.find((i) => i.label === 'Remove…')!.run();
        await el.updateComplete;
        expect(root.querySelector('#pending-expiry')).toBeNull();
        root.querySelector<HTMLButtonElement>('.pending .cancel')!.click();
        await el.updateComplete;
        expect(transport.calls('muc3', 'affiliation')).toHaveLength(1);
        el.remove();
    });

    it('resolves a hidden PID with whois and offers to copy the answer', async () => {
        const { store, transport, el, openMenu } = await mounted();
        await openMenu('bob');
        store.ui.state.menu!.items.find((i) => i.label === 'Who is this?')!.run();
        expect(transport.calls('muc3', 'whois').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, id: 'p-bob' });
        transport.answer('muc3', 'whois', { id: 'p-bob', jid: 'bob@other.tld' });
        await flush();
        const d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.title).toBe('bob');
        expect(d?.type === 'confirm' && d.text).toBe('bob@other.tld');
        if (d?.type === 'confirm') d.resolve(false);
        el.remove();
    });

    it('runs the channel menu: subject, nick, configure over the owner form, leave', async () => {
        const { store, transport, el, root, labels } = await mounted();
        root.querySelector<HTMLButtonElement>('.channel-menu')!.click();
        expect(labels()).toEqual(['Invite someone…', 'Change subject…', 'Change my nickname…', 'Configure channel…', 'Leave channel…']);

        store.ui.state.menu!.items.find((i) => i.label === 'Change subject…')!.run();
        let d = store.ui.state.dialog;
        expect(d?.type === 'prompt' && d.value).toBe('Sprint 14');
        if (d?.type === 'prompt') d.resolve('Sprint 15');
        await flush();
        expect(transport.calls('muc3', 'subject').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, subject: 'Sprint 15' });

        root.querySelector<HTMLButtonElement>('.edit-nick')!.click();
        d = store.ui.state.dialog;
        if (d?.type === 'prompt') d.resolve(' annie ');
        await flush();
        expect(transport.calls('muc3', 'nick').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, nick: 'annie' });

        root.querySelector<HTMLButtonElement>('.channel-menu')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Invite someone…')!.run();
        d = store.ui.state.dialog;
        if (d?.type === 'prompt') d.resolve('Carol@Third.tld/phone');
        await flush();
        expect(transport.calls('muc3', 'invite').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, to: 'carol@third.tld' });

        // Configure: the owner form comes back, Save sends it filled in.
        root.querySelector<HTMLButtonElement>('.channel-menu')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Configure channel…')!.run();
        expect(transport.calls('muc3', 'configGet')).toHaveLength(1);
        transport.answer('muc3', 'configGet', {
            type: 'form',
            fields: [
                { var: 'FORM_TYPE', type: 'hidden', value: ['http://jabber.org/protocol/muc#roomconfig'] },
                { var: 'muc#roomconfig_roomname', type: 'text-single', label: 'Name', value: ['Team'] },
                { var: 'muc#roomconfig_membersonly', type: 'boolean', label: 'Invite only', value: ['1'] },
            ],
        });
        await flush();
        await el.updateComplete;
        const form = root.querySelector('aim-data-form') as HTMLElement & { answers: Record<string, string[]> };
        expect(form).toBeTruthy();
        const name = form.shadowRoot!.querySelector<HTMLInputElement>('input[type=text]')!;
        name.value = 'Team 2';
        name.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.save-config')!.click();
        const [sent] = transport.calls('muc3', 'configSet').at(-1)!;
        expect(sent.acc).toBe(ACC);
        expect(sent.jid).toBe(CHANNEL);
        const fields = (sent.form as { type: string; fields: Array<{ var: string; value: string[] }> }).fields;
        expect((sent.form as { type: string }).type).toBe('submit');
        expect(fields.find((f) => f.var === 'FORM_TYPE')!.value).toEqual(['http://jabber.org/protocol/muc#roomconfig']);
        expect(fields.find((f) => f.var === 'muc#roomconfig_roomname')!.value).toEqual(['Team 2']);
        expect(fields.find((f) => f.var === 'muc#roomconfig_membersonly')!.value).toEqual(['1']);
        transport.answer('muc3', 'configSet', '');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.config')).toBeNull();
        expect(transport.calls('muc3', 'refreshInfo')).toHaveLength(1);

        root.querySelector<HTMLButtonElement>('.channel-menu')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Leave channel…')!.run();
        const c = store.ui.state.dialog;
        expect(c?.type === 'confirm' && c.text).toContain('at least one owner');
        if (c?.type === 'confirm') c.resolve(true);
        await flush();
        expect(transport.calls('muc3', 'leave')).toHaveLength(1);
        transport.fail('muc3', 'leave', 'not-allowed');
        await flush();
        await el.updateComplete;
        expect(store.ui.state.toast).toBe('Leave failed: not-allowed');
        expect(root.querySelector('.error')!.textContent).toBe('not-allowed');
        el.remove();
    });

    it('filters members by nick, JID or PID and counts them', async () => {
        const { el, root } = await mounted();
        root.querySelector<HTMLButtonElement>('.find')!.click();
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('#member-filter')!;
        input.value = 'p-b';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll('.member')].map((m) => m.getAttribute('data-nick'))).toEqual(['bob']);
        expect(root.querySelector('.filter .count')!.textContent).toBe('1 of 5');
        input.value = 'example.';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll('.member')].map((m) => m.getAttribute('data-nick'))).toEqual(['guest', 'mira']);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await el.updateComplete;
        expect(root.querySelector('.filter')).toBeNull();
        el.remove();
    });
});

describe('the chat list and the menus by kind', () => {
    it('badges a channel row, and only a channel row', async () => {
        const el = document.createElement('aim-chat-list');
        el.chats = [entry({ kind: 'muc3' }), entry({ jid: 'tacky@conference.another.im', name: 'tacky', kind: 'muc' }), entry({ jid: 'pavel@another.im', groupchat: false, kind: 'chat' })];
        document.body.appendChild(el);
        await el.updateComplete;
        const rows = [...el.shadowRoot!.querySelectorAll('li')];
        expect(rows).toHaveLength(3);
        expect(rows.map((r) => !!r.querySelector('.kind'))).toEqual([true, false, false]);
        expect(rows[0]!.querySelector('.kind')!.textContent!.trim()).toBe('Channel');
        expect(rows[0]!.querySelector('.name')!.textContent!.trim()).toBe('Team');
        expect(rows[0]!.querySelector('.title .kind')).toBeTruthy();
        el.remove();
    });

    it('offers Channel details and Leave channel for kind muc3, Room details for a room', async () => {
        const { transport, store } = await setup();
        const channel = entry({ kind: 'muc3', jid: `${CHANNEL}?join` });
        const room = entry({ kind: 'muc', jid: 'tacky@conference.another.im?join' });
        expect(isChannel(channel)).toBe(true);
        expect(isChannel(room)).toBe(false);

        const header = menuItems('chat-header', { acc: ACC, chat: channel }, store).map((i) => i.label);
        expect(header).toEqual(['Channel details…', 'Pin chat', 'Mute…', 'Leave channel…']);
        expect(menuItems('chat-header', { acc: ACC, chat: room }, store).map((i) => i.label)).toEqual(['Room details…', 'Pin chat', 'Mute…']);

        const row = menuItems('chat-row', { acc: ACC, chat: channel }, store).map((i) => i.label);
        expect(row.slice(0, 5)).toEqual(['Open chat', 'Pin chat', 'Mute…', 'Channel details…', 'Leave channel…']);
        expect(menuItems('chat-row', { acc: ACC, chat: room }, store).map((i) => i.label)).not.toContain('Channel details…');

        menuItems('chat-header', { acc: ACC, chat: channel }, store)
            .find((i) => i.label === 'Channel details…')!
            .run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc3-details', props: { acc: ACC, jid: `${CHANNEL}?join` } });

        menuItems('chat-row', { acc: ACC, chat: channel }, store)
            .find((i) => i.label === 'Leave channel…')!
            .run();
        const d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.text).toBe(`Leave Team? You will stop receiving its messages.`);
        if (d?.type === 'confirm') d.resolve(true);
        await flush();
        expect(transport.calls('muc3', 'leave').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL });
    });

    it('turns an invitation into a question whose Join is muc3 join', async () => {
        const { transport, store } = await setup();
        const p = offerInvite(store, { acc: ACC, jid: 'other@channels.another.im', from: 'carol@third.tld', reason: 'Come along', name: 'Other' });
        const d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.title).toBe('Channel invitation');
        expect(d?.type === 'confirm' && d.text).toBe('carol@third.tld invites you to Other.\nother@channels.another.im\n\u201cCome along\u201d');
        expect(d?.type === 'confirm' && d.confirm).toBe('Join');
        if (d?.type === 'confirm') d.resolve(true);
        await expect(p).resolves.toBe(true);
        expect(transport.calls('muc3', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: 'other@channels.another.im' });
    });
});

describe('<aim-muc3-notice>', () => {
    it('draws the semi notice for a semi-anonymous channel, an event for a moment, and nothing for a room', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-muc3-notice') as AimMuc3Notice;
        el.store = store;
        el.acc = ACC;
        el.chat = entry({ kind: 'muc3' });
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.getAttribute('kind')).toBe('muc3');
        expect(transport.calls('muc3', 'info')).toHaveLength(1);
        transport.answer('muc3', 'info', INFO as unknown as JsonValue);
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.semi')!.textContent).toContain(SEMI_NOTICE);
        expect(el.shadowRoot!.querySelector('.event')).toBeNull();
        transport.event('muc3', 'Event', { acc: ACC, jid: CHANNEL, seq: 9, kind: 'nick', target: 'p-bob', value: 'robert' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.event')!.textContent!.trim()).toBe('p-bob is now known as robert');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.event')!.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.event')).toBeNull();

        el.chat = entry({ jid: 'tacky@conference.another.im', kind: 'muc' });
        await el.updateComplete;
        expect(el.getAttribute('kind')).toBe('muc');
        expect(el.shadowRoot!.querySelector('.semi')).toBeNull();
        // A room is never asked about.
        expect(transport.calls('muc3', 'info')).toHaveLength(1);
        el.remove();
    });
});

describe('the join sheet\u2019s probe', () => {
    it('labels a typed address Channel (persistent) or Room after muc3 probe', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-join-room-sheet') as AimJoinRoomSheet;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const input = root.querySelector<HTMLInputElement>('#join-room-jid')!;
        input.value = 'Team@Channels.another.im?join';
        input.dispatchEvent(new Event('input'));
        await new Promise((r) => setTimeout(r, 350));
        expect(transport.calls('muc3', 'probe').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL });
        transport.answer('muc3', 'probe', 1);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.kind-hint')!.textContent!.trim()).toBe('Channel (persistent)');
        input.value = 'pond@conference.another.im';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        // The old answer is not shown for the new address.
        expect(root.querySelector('.kind-hint')).toBeNull();
        await new Promise((r) => setTimeout(r, 350));
        transport.answer('muc3', 'probe', 0);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.kind-hint')!.textContent!.trim()).toBe('Room');
        el.remove();
    });
});
