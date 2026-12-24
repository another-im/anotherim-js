// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { REGISTERED, gatewayFor } from '../src/state/gateway-chat.js';
import { gateways } from '../src/state/gateways.js';
import { networkBadge, networkBadges, networkOfKind } from '../src/state/network-badge.js';
import { NETWORK_BADGES, STATUS_DOTS, migrateNetworkBadges, showNetworkBadges, showStatusDots } from '../src/state/preferences.js';
import { AimAvatar, useNetworkBadges } from '../src/views/avatar.js';
import '../src/views/chat-list.js';
import { fakeBackend, flush } from './fake-transport.js';
import { answerLists, chatRow, seededStore } from './seeded-store.js';
import { peopleAnswer } from './people-answer.js';

/*
 * The network's mark on the picture of a contact on another network (the
 * user, 2026-10-25: "we need small telegram logo in top left corner (in
 * oppose to status circle) - but not only telegram - if this contact is
 * from foreign network - show its network logo. option, enabled by
 * default. nearby status circle in settings"; 2026-11-07, after two days
 * of it in the dot's place: "the old style: the presence dot back in its
 * usual corner for every contact, Telegram ones included, and the network
 * badge in the top-left corner").
 */

const ACC = 'ann@another.im';
const TG = '911323@telegram.example.org';
const MX = 'alice%matrix.org@matrix.another.im';

const service = (jid: string, type: string, name: string) => ({
    jid,
    name,
    category: 'gateway',
    type,
    features: [],
    identities: [{ category: 'gateway', type, name }],
});

const LISTED = [
    service('telegram.example.org', 'telegram', 'Telegram'),
    service('matrix.another.im', 'matrix', ''),
    service('bridge.another.im', 'xyz', 'Fancy bridge'),
];

afterEach(() => useNetworkBadges(null));

async function withGateways(rows = [chatRow({ jid: TG, name: 'Tom', presence: 'available' })]) {
    const s = await seededStore({ [ACC]: rows });
    gateways(s.store).apply(ACC, LISTED);
    useNetworkBadges(networkBadges(s.store));
    return s;
}

async function avatar(over: Partial<AimAvatar>) {
    const el = document.createElement('aim-avatar') as AimAvatar;
    Object.assign(el, { acc: ACC, ...over });
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const badgeOf = (el: AimAvatar) => el.shadowRoot!.querySelector<HTMLElement>('.net');

describe('networkOfKind', () => {
    it('maps the gateway identity types to the marks we draw, any other to the bridge', () => {
        const kinds: Record<string, string> = {
            telegram: 'telegram',
            Matrix: 'matrix',
            whatsapp: 'whatsapp',
            signal: 'signal',
            discord: 'discord',
            irc: 'irc',
            sms: 'phone',
            sip: 'phone',
            pstn: 'phone',
            facebook: 'facebook',
            messenger: 'facebook',
            slack: 'slack',
            skype: 'skype',
            smtp: 'email',
            email: 'email',
            xmpp: 'bridge',
            steam: 'bridge',
            '': 'bridge',
        };
        for (const [kind, n] of Object.entries(kinds)) expect(networkOfKind(kind), kind).toBe(n);
    });

    it('words the badge as a contact or a room of the network, a bridge by its gateway', () => {
        expect(networkBadge({ jid: 'telegram.example.org', kind: 'telegram', name: 'Telegram' })).toEqual({
            network: 'telegram',
            label: 'Telegram contact',
        });
        expect(networkBadge({ jid: 'matrix.another.im', kind: 'matrix', name: '' }, true).label).toBe('Matrix room');
        expect(networkBadge({ jid: 'sms.example', kind: 'sms', name: '' }).label).toBe('Telephone contact');
        expect(networkBadge({ jid: 'b.example', kind: 'xyz', name: 'Fancy bridge' }).label).toBe('Fancy bridge contact');
        expect(networkBadge({ jid: 'b.example', kind: 'xyz', name: '' }).label).toBe('b.example contact');
    });
});

describe('the badge on <aim-avatar>', () => {
    it("draws the network's mark for a contact behind a listed gateway, and none for an XMPP one", async () => {
        await withGateways();
        const tg = await avatar({ jid: TG, name: 'Tom' });
        const b = badgeOf(tg)!;
        expect(b.classList.contains('net--telegram')).toBe(true);
        expect(b.getAttribute('aria-label')).toBe('Telegram contact');
        expect(b.getAttribute('title')).toBe('Telegram contact');
        expect(b.getAttribute('role')).toBe('img');
        expect(b.querySelector('svg')).not.toBeNull();
        const mx = await avatar({ jid: MX, name: 'Alice' });
        expect(badgeOf(mx)!.classList.contains('net--matrix')).toBe(true);
        const other = await avatar({ jid: 'x@bridge.another.im' });
        expect(badgeOf(other)!.getAttribute('aria-label')).toBe('Fancy bridge contact');
        // Our own server's people and we ourselves are on XMPP.
        expect(badgeOf(await avatar({ jid: 'bob@another.im' }))).toBeNull();
        expect(badgeOf(await avatar({ jid: ACC }))).toBeNull();
        for (const el of document.querySelectorAll('aim-avatar')) el.remove();
    });

    it("sits at the top left, the presence dot's box mirrored: one size, one distance from the picture's circle, one ring", async () => {
        // The user, 2026-11-07: "the network badge in the top-left corner";
        // 2026-11-12: the badge and the dot one size, at one inset, mirrored
        // (views/corner-mark.ts, which both rules take).
        const { cornerMark } = await import('../src/views/corner-mark.js');
        const { presenceDotStyles } = await import('../src/views/chat-row-styles.js');
        const box = cornerMark.cssText;
        // The kit's dot (2026-12-14): 0.27 of the picture, 10px at the least, 24 at the most.
        expect(box).toMatch(/--corner-mark-size: clamp\(var\(--corner-mark-min, 10px\), calc\(var\(--size, var\(--avatar, 40px\)\) \* var\(--corner-mark-ratio, 0\.27\)\), var\(--corner-mark-max, 24px\)\)/);
        // Centred on the round picture's edge at 45 degrees: (1 - 1/sqrt 2) / 2 of it in from the corner.
        expect(box).toMatch(/--corner-mark-offset: calc\(var\(--size, var\(--avatar, 40px\)\) \* 0\.1464 - var\(--corner-mark-size\) \/ 2\)/);
        expect(box).toMatch(/position: absolute/);
        // The cut-out ring, every mark a plain fill inside it (Extended away's too, 2026-12-14).
        expect(box).toMatch(/box-shadow: 0 0 0 var\(--corner-ring\) var\(--ring\);/);
        const css = AimAvatar.elementStyles.map((s) => ('cssText' in s ? s.cssText : '')).join('\n');
        const net = /\.net \{([^}]*)\}/.exec(css)![1]!;
        expect(net).toContain(box.trim());
        expect(net).toMatch(/left: var\(--corner-mark-offset\);\s*top: var\(--corner-mark-offset\)/);
        expect(net).not.toMatch(/\bright:|\bbottom:/);
        const dot = /\.face \.dot \{([^}]*)\}/.exec(presenceDotStyles.cssText)![1]!;
        expect(dot).toContain(box.trim());
        expect(dot).toMatch(/right: var\(--corner-mark-offset\);\s*bottom: var\(--corner-mark-offset\)/);
        expect(dot).not.toMatch(/\bleft:|\btop:|width: 12px/);
        // The mark fills the disc inside the ring.
        expect(/\.net svg \{([^}]*)\}/.exec(css)![1]).toMatch(/width: 100%;\s*height: 100%/);
    });

    it('marks a bridged room as a room, and an occupant by the real JID the room gives', async () => {
        await withGateways();
        const room = await avatar({ jid: '#rust%matrix.org@matrix.another.im', room: true });
        expect(badgeOf(room)!.getAttribute('aria-label')).toBe('Matrix room');
        const plain = await avatar({ jid: 'team@conference.another.im', room: true });
        expect(badgeOf(plain)).toBeNull();
        const occ = await avatar({ jid: 'team@conference.another.im/Tom', nick: 'Tom', via: TG });
        expect(badgeOf(occ)!.getAttribute('aria-label')).toBe('Telegram contact');
        const anon = await avatar({ jid: 'team@conference.another.im/Tom', nick: 'Tom' });
        expect(badgeOf(anon)).toBeNull();
        for (const el of document.querySelectorAll('aim-avatar')) el.remove();
    });

    it("marks a bridged room by its chat JID, tacky's room@service?join, in the chat list too", async () => {
        // libtacky lists a room as room@service?join; the badge took that for
        // no person's address and left Telegram groups bare (reported by tlasol).
        const TG_ROOM = '-1001706433169@telegram.example.org?join';
        const { store } = await withGateways([chatRow({ jid: TG_ROOM, name: 'Tartu cyclists', groupchat: true, last_activity: 1 })]);
        expect(badgeOf(await avatar({ jid: TG_ROOM, room: true }))!.getAttribute('aria-label')).toBe('Telegram room');
        expect(badgeOf(await avatar({ jid: '#rust%matrix.org@matrix.another.im?join', room: true }))!.getAttribute('aria-label')).toBe('Matrix room');
        expect(badgeOf(await avatar({ jid: 'team@conference.another.im?join', room: true }))).toBeNull();
        const list = document.createElement('aim-chat-list') as HTMLElement & {
            store: Store;
            acc: string;
            chats: unknown;
            updateComplete: Promise<unknown>;
        };
        list.store = store;
        list.acc = ACC;
        list.chats = store.state.chats;
        document.body.appendChild(list);
        await list.updateComplete;
        const row = [...list.shadowRoot!.querySelectorAll<AimAvatar>('.face aim-avatar')].find((a) => a.jid === TG_ROOM)!;
        await row.updateComplete;
        expect(row.room).toBe(true);
        expect(badgeOf(row)!.getAttribute('aria-label')).toBe('Telegram room');
        list.remove();
        for (const el of document.querySelectorAll('aim-avatar')) el.remove();
    });

    it('draws none on a picture that asks for none, nor without the app pointing it at the gateways', async () => {
        await withGateways();
        expect(badgeOf(await avatar({ jid: TG, nobadge: true }))).toBeNull();
        useNetworkBadges(null);
        expect(badgeOf(await avatar({ jid: TG }))).toBeNull();
        for (const el of document.querySelectorAll('aim-avatar')) el.remove();
    });

    it('finds a linked gateway on another server by its disco info, and draws the badge once it is known', async () => {
        const { transport, store } = await withGateways();
        store.settings.set(REGISTERED, JSON.stringify([`${ACC} wa.example.net`]));
        const el = await avatar({ jid: 'x@wa.example.net' });
        expect(badgeOf(el)).toBeNull();
        expect(transport.calls('disco', 'info').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'wa.example.net' }]);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'whatsapp', name: 'WhatsApp' }], features: [] });
        await flush();
        await el.updateComplete;
        expect(badgeOf(el)!.classList.contains('net--whatsapp')).toBe(true);
        expect(badgeOf(el)!.getAttribute('aria-label')).toBe('WhatsApp contact');
        el.remove();
    });

    // A start before the account is connected (an Android page reloaded at
    // the lock): the server's listing not there yet, the gateway's disco
    // info failing, the account's link to it made it a gateway of no
    // type, which drew the plain bridge -- a strange mark on a Telegram
    // contact's picture until the listing came.
    it('draws no mark for a gateway known only by the account\'s link to it, and its network once connected and asked again', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const booted = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ACC]);
        await flush();
        answerLists(transport, { [ACC]: [chatRow({ jid: TG, name: 'Tom' })] });
        transport.answer('roster', 'get', [{ jid: 'telegram.example.org', name: 'Telegram', subscription: 'both', approved: true, groups: [] }] as never);
        await flush();
        transport.answer('calls', 'list', []);
        await booted;
        transport.sent = [];
        store.settings.set(REGISTERED, JSON.stringify([`${ACC} telegram.example.org`]));
        useNetworkBadges(networkBadges(store));
        const el = await avatar({ jid: TG, name: 'Tom' });
        expect(transport.calls('disco', 'info').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'telegram.example.org' }]);
        transport.fail('disco', 'info', 'not-connected');
        await flush();
        await el.updateComplete;
        // A gateway all the same (no OMEMO offered), but no network to draw.
        expect(gatewayFor(store, ACC, TG)).toMatchObject({ jid: 'telegram.example.org', kind: '' });
        expect(badgeOf(el)).toBeNull();
        // Not asked again while still unconnected, however often it is drawn.
        el.requestUpdate();
        await el.updateComplete;
        expect(transport.calls('disco', 'info')).toHaveLength(1);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        await el.updateComplete;
        expect(transport.calls('disco', 'info')).toHaveLength(2);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] });
        await flush();
        await el.updateComplete;
        expect(badgeOf(el)!.classList.contains('net--telegram')).toBe(true);
        expect(gatewayFor(store, ACC, TG)).toMatchObject({ kind: 'telegram' });
        el.remove();
    });
});

describe('Network badges', () => {
    it('is on by default and takes the badges away at once when turned off, the dots kept', async () => {
        const { store } = await withGateways();
        expect(showNetworkBadges(store)).toBe(true);
        const el = await avatar({ jid: TG });
        expect(badgeOf(el)).not.toBeNull();
        store.settings.set(NETWORK_BADGES, '0');
        await el.updateComplete;
        expect(showNetworkBadges(store)).toBe(false);
        expect(showStatusDots(store)).toBe(true);
        expect(badgeOf(el)).toBeNull();
        store.settings.set(NETWORK_BADGES, '1');
        await el.updateComplete;
        expect(badgeOf(el)).not.toBeNull();
        el.remove();
    });

    it('on the upgrade, the dots switched off before the split switch the badges off too (the user, 2026-11-12)', async () => {
        const { store } = await withGateways();
        const el = await avatar({ jid: TG });
        // Before the split one switch, status_dots, went for both.
        store.settings.set(STATUS_DOTS, '0');
        migrateNetworkBadges(store);
        await el.updateComplete;
        expect(store.settings.get(NETWORK_BADGES)).toBe('0');
        expect(showNetworkBadges(store)).toBe(false);
        expect(badgeOf(el)).toBeNull();
        // From then on a switch each: the dots back on leave the badges off.
        store.settings.set(STATUS_DOTS, '1');
        await el.updateComplete;
        expect(badgeOf(el)).toBeNull();
        // A value already written is kept.
        store.settings.set(NETWORK_BADGES, '1');
        store.settings.set(STATUS_DOTS, '0');
        migrateNetworkBadges(store);
        expect(store.settings.get(NETWORK_BADGES)).toBe('1');
        el.remove();
    });

    it('with the dots on, the upgrade writes nothing and the badges stay on', async () => {
        const { store } = await withGateways();
        migrateNetworkBadges(store);
        expect(store.settings.has(NETWORK_BADGES)).toBe(false);
        expect(showNetworkBadges(store)).toBe(true);
    });

    it("badges a Telegram contact's row in the chat list and keeps its presence dot", async () => {
        const { store } = await withGateways([
            chatRow({ jid: TG, name: 'Tom', presence: 'available', last_activity: 2 }),
            chatRow({ jid: 'bob@another.im', name: 'Bob', presence: 'available', last_activity: 1 }),
        ]);
        const list = document.createElement('aim-chat-list') as HTMLElement & {
            store: Store;
            acc: string;
            chats: unknown;
            updateComplete: Promise<unknown>;
        };
        list.store = store;
        list.acc = ACC;
        list.chats = store.state.chats;
        document.body.appendChild(list);
        await list.updateComplete;
        const faceOf = (jid: string) =>
            [...list.shadowRoot!.querySelectorAll('.face')].find((f) => (f.querySelector('aim-avatar') as AimAvatar).jid === jid)!;
        const faces = [faceOf(TG), faceOf('bob@another.im')];
        const [tom, bob] = faces.map((f) => f.querySelector('aim-avatar') as AimAvatar);
        await tom!.updateComplete;
        await bob!.updateComplete;
        expect(badgeOf(tom!)!.getAttribute('aria-label')).toBe('Telegram contact');
        // Tom is online: his row wears the badge and the online dot both (the
        // user, 2026-11-07: "the presence dot back in its usual corner for
        // every contact, Telegram ones included"), as Bob's wears its dot.
        expect(faces[0]!.querySelector('.dot.dot--good')).not.toBeNull();
        expect(faces[1]!.querySelector('.dot')).not.toBeNull();
        expect(badgeOf(bob!)).toBeNull();
        // A switch each (the user, 2026-11-12): the dots off keep the badge,
        // the badges off keep the dots.
        store.settings.set(NETWORK_BADGES, '1');
        store.settings.set(STATUS_DOTS, '0');
        await list.updateComplete;
        await tom!.updateComplete;
        expect(faces[0]!.querySelector('.dot')).toBeNull();
        expect(faces[1]!.querySelector('.dot')).toBeNull();
        expect(badgeOf(tom!)).not.toBeNull();
        store.settings.set(STATUS_DOTS, '1');
        store.settings.set(NETWORK_BADGES, '0');
        await list.updateComplete;
        await tom!.updateComplete;
        expect(badgeOf(tom!)).toBeNull();
        expect(faces[0]!.querySelector('.dot.dot--good')).not.toBeNull();
        store.settings.set(NETWORK_BADGES, '1');
        await list.updateComplete;
        await tom!.updateComplete;
        expect(badgeOf(tom!)).not.toBeNull();
        expect(faces[0]!.querySelector('.dot')).not.toBeNull();
        expect(faces[1]!.querySelector('.dot')).not.toBeNull();
        list.remove();
    });

    it("is a switch of its own on Appearance and chats' Interface card right after the status dots', both on by default, a line under each", async () => {
        const { store } = await seededStore({ [ACC]: [] });
        await import('../src/views/preferences.js');
        const el = document.createElement('aim-preferences') as HTMLElement & { store: Store; section: string; updateComplete: Promise<unknown> };
        el.store = store;
        el.section = 'appearance';
        document.body.appendChild(el);
        await el.updateComplete;
        await el.updateComplete;
        const dots = el.shadowRoot!.querySelector<HTMLButtonElement>('.card.appearance .status-dots')!;
        const sw = el.shadowRoot!.querySelector<HTMLButtonElement>('.card.appearance .network-badges')!;
        expect(dots.closest('.row')!.querySelector('.title')!.textContent).toBe('Status dots');
        expect(dots.closest('.row')!.nextElementSibling).toBe(sw.closest('.row'));
        expect(sw.closest('.row')!.querySelector('.title')!.textContent).toBe('Network badges');
        expect(dots.closest('.row')!.querySelector('.sub')!.textContent).toBe('A green dot while the person is online');
        expect(sw.closest('.row')!.querySelector('.sub')!.textContent).toBe('Marks contacts from other networks');
        expect(dots.getAttribute('aria-checked')).toBe('true');
        expect(sw.getAttribute('aria-checked')).toBe('true');
        sw.click();
        await el.updateComplete;
        expect(store.settings.get(NETWORK_BADGES)).toBe('0');
        expect(showNetworkBadges(store)).toBe(false);
        expect(showStatusDots(store)).toBe(true);
        // The dots off leave the badges as they are, here on: the dots'
        // switch writes the badges' value first while it is unwritten.
        store.settings.set(NETWORK_BADGES, '');
        dots.click();
        expect(store.settings.get(STATUS_DOTS, '1')).toBe('0');
        expect(store.settings.get(NETWORK_BADGES)).toBe('1');
        expect(showNetworkBadges(store)).toBe(true);
        el.remove();
    });
});

/*
 * Every other row that draws a presence dot beside a picture does as the
 * chat list does: a person whose picture wears a network badge keeps their
 * dot too, the badge on the other corner (the user, 2026-11-07, over
 * 2026-11-06's "should be only 'telegram' badge like in the roster/chat
 * list").
 */
describe('the badge beside the dot beyond the chat list', () => {
    const BOB = 'bob@another.im';
    const ROWS = [
        chatRow({ jid: TG, name: 'Tom', presence: 'available', last_activity: 2 }),
        chatRow({ jid: BOB, name: 'Bob', presence: 'available', last_activity: 1 }),
    ];

    it('draws the dot on an online Telegram contact in the Forward and New chat picker, as on an XMPP one', async () => {
        await import('../src/views/chat-picker.js');
        const { store } = await withGateways(ROWS);
        const el = document.createElement('aim-chat-picker');
        Object.assign(el, { mode: 'forward', store, acc: ACC, chat: 'carl@another.im', messageKey: '@1' });
        document.body.appendChild(el);
        await el.updateComplete;
        const row = (jid: string) => el.shadowRoot!.querySelector<HTMLElement>(`.picker-row[data-jid="${jid}"]`)!;
        expect(row(TG).querySelector('.dot')).not.toBeNull();
        expect(row(BOB).querySelector('.dot')).not.toBeNull();
        const tom = row(TG).querySelector('aim-avatar') as AimAvatar;
        await tom.updateComplete;
        expect(badgeOf(tom)!.getAttribute('aria-label')).toBe('Telegram contact');
        // The switch off: no badge, and still no dot for Tom nor Bob.
        store.settings.set(STATUS_DOTS, '0');
        await el.updateComplete;
        expect(row(TG).querySelector('.dot')).toBeNull();
        expect(row(BOB).querySelector('.dot')).toBeNull();
        store.settings.set(STATUS_DOTS, '1');
        await el.updateComplete;
        expect(row(TG).querySelector('.dot')).not.toBeNull();
        expect(row(BOB).querySelector('.dot')).not.toBeNull();
        el.remove();
    });

    it('keeps the dot when the gateway turns out to be a network of ours, the badge coming beside it', async () => {
        await import('../src/views/chat-picker.js');
        const { store } = await seededStore({ [ACC]: ROWS });
        const el = document.createElement('aim-chat-picker');
        Object.assign(el, { mode: 'forward', store, acc: ACC, chat: 'carl@another.im', messageKey: '@1' });
        document.body.appendChild(el);
        await el.updateComplete;
        const row = (jid: string) => el.shadowRoot!.querySelector<HTMLElement>(`.picker-row[data-jid="${jid}"]`)!;
        // The gateways not known yet: a dot, as for anyone.
        expect(row(TG).querySelector('.dot')).not.toBeNull();
        useNetworkBadges(networkBadges(store));
        gateways(store).apply(ACC, LISTED);
        await flush();
        await el.updateComplete;
        expect(row(TG).querySelector('.dot')).not.toBeNull();
        const tom = row(TG).querySelector('aim-avatar') as AimAvatar;
        await tom.updateComplete;
        expect(badgeOf(tom)!.getAttribute('aria-label')).toBe('Telegram contact');
        el.remove();
    });

    it('draws the dot on an online Telegram contact in the Contacts window', async () => {
        await import('../src/views/contacts-sheet.js');
        const { store } = await withGateways(ROWS);
        const roster = [
            { jid: TG, name: 'Tom', groups: [], subscription: 'both', approved: true },
            { jid: BOB, name: 'Bob', groups: [], subscription: 'both', approved: true },
        ] as never;
        vi.spyOn(store.api, 'rosterGet').mockResolvedValue(roster);
        const el = document.createElement('aim-contacts-sheet');
        Object.assign(el, { store, acc: ACC });
        document.body.appendChild(el);
        for (let i = 0; i < 3; i++) await flush();
        await el.updateComplete;
        const face = (jid: string) => el.shadowRoot!.querySelector<HTMLElement>(`.entry.contact[data-jid="${jid}"] .face`)!;
        expect(face(TG).querySelector('.dot')).not.toBeNull();
        expect(face(BOB).querySelector('.dot')).not.toBeNull();
        const tom = face(TG).querySelector('aim-avatar') as AimAvatar;
        await tom.updateComplete;
        expect(badgeOf(tom)).not.toBeNull();
        el.remove();
    });

    it('draws the dot on a room occupant the room says is a Telegram contact, in a bridged group or any room', async () => {
        await import('../src/views/muc-details.js');
        const { store, transport } = await withGateways(ROWS);
        const GROUP = '-100123@telegram.example.org';
        const NONE = { kick: false, ban: false, make_moderator: false, grant_voice: false, revoke_voice: false, grant_membership: false, revoke_membership: false };
        const occ = (nick: string, jid = '') => ({ nick, jid, role: 'participant', affiliation: 'none', show: '', status: '', caps: { ...NONE } });
        const mount = async (room: string, people: unknown[]) => {
            transport.sent = [];
            const el = document.createElement('aim-muc-details');
            Object.assign(el, { store, acc: ACC, jid: room, people: true });
            document.body.appendChild(el);
            await el.updateComplete;
            transport.answer('muc', 'people', peopleAnswer(people));
            transport.answer('muc', 'get_subject', '');
            transport.answer('muc', 'my_nick', 'ann');
            transport.answer('muc', 'is_joined', true);
            await flush();
            await el.updateComplete;
            const occupant = (nick: string) => el.shadowRoot!.querySelector<HTMLElement>(`.occupant[data-nick="${nick}"]`)!;
            return { el, occupant };
        };
        // A bridged group's occupant known by the real JID the room gives wears the badge and the dot;
        // one known only by a nick wears no badge (avatar.ts asks by a bare JID), and the dot.
        const tg = await mount(GROUP, [occ('Tom', `${TG}/tg`), occ('Nick')]);
        expect(tg.occupant('Tom').querySelector('.dot')).not.toBeNull();
        const tom = tg.occupant('Tom').querySelector('aim-avatar') as AimAvatar;
        await tom.updateComplete;
        expect(badgeOf(tom)).not.toBeNull();
        expect(tg.occupant('Nick').querySelector('.dot')).not.toBeNull();
        tg.el.remove();
        const plain = await mount('team@conference.another.im', [occ('Tom', `${TG}/tg`), occ('Bob', `${BOB}/r`)]);
        expect(plain.occupant('Tom').querySelector('.dot')).not.toBeNull();
        expect(plain.occupant('Bob').querySelector('.dot')).not.toBeNull();
        // The chat list's dot (state/presence-dot.ts): the gateway's online is
        // online, and so is an XMPP occupant with no idle time: one green.
        expect(plain.occupant('Tom').querySelector('.face .dot')!.className).toContain('dot--good');
        expect(plain.occupant('Bob').querySelector('.face .dot')!.className).toContain('dot--good');
        plain.el.remove();
    });
});

describe("Telegram's mark", () => {
    it('fills about two thirds of the badge on a 24-unit grid, its tips clear of the edge, set a little left and down', async () => {
        // The owner, 2026-12-14: one generic paper plane of our own on a 24-unit grid, optically centred.
        const { networkMark } = await import('../src/views/network-marks.js');
        const { render } = await import('lit');
        const host = document.createElement('div');
        render(networkMark('telegram'), host);
        expect(host.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 24 24');
        const path = host.querySelector('path')!;
        expect(path.getAttribute('transform')).toBe('translate(-0.5 0.5)');
        // The outline's corners (the absolute M and the relative steps walked).
        const d = path.getAttribute('d')!;
        const xs: number[] = [];
        const ys: number[] = [];
        let x = 0;
        let y = 0;
        for (const [, cmd, args] of d.matchAll(/([MLHVCSQTAZmlhvcsqtaz])([^MLHVCSQTAZmlhvcsqtaz]*)/g)) {
            const n = (args!.match(/-?\d*\.?\d+/g) ?? []).map(Number);
            if (cmd === 'M' || cmd === 'L') for (let i = 0; i < n.length; i += 2) [x, y] = [n[i]!, n[i + 1]!];
            else if (cmd === 'l') for (let i = 0; i < n.length; i += 2) [x, y] = [x + n[i]!, y + n[i + 1]!];
            else if (cmd === 'c') for (let i = 0; i < n.length; i += 6) [x, y] = [x + n[i + 4]!, y + n[i + 5]!];
            else continue;
            xs.push(x - 0.5);
            ys.push(y + 0.5);
        }
        expect((Math.max(...xs) - Math.min(...xs)) / 24).toBeGreaterThan(0.6);
        for (let i = 0; i < xs.length; i++) expect(Math.hypot(xs[i]! - 12, ys[i]! - 12)).toBeLessThan(11);
    });
});
