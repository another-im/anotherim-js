// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../src/state/store.js';
import { gateways } from '../src/state/gateways.js';
import { networkBadges } from '../src/state/network-badge.js';
import { occupantDotSource, occupantShow, presenceDot } from '../src/state/presence-dot.js';
import { STATUS_DOTS } from '../src/state/preferences.js';
import { useNetworkBadges, type AimAvatar } from '../src/views/avatar.js';
import '../src/views/chat-list.js';
import '../src/views/chat-picker.js';
import '../src/views/contacts-sheet.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * One presence dot wherever a row draws one beside a picture (the user,
 * 2026-11-07, of the forward sheet: "it should display same badge/status
 * as chat list and use same elements and settings"): state/presence-dot.ts
 * reads it, views/presence-dot.ts draws it, and the chat list, the picker
 * and the Contacts window agree for the same chat row.
 */

const ACC = 'ann@another.im';
const TG_AWAY = '100@telegram.example.org';
const TG_XA = '200@telegram.example.org';
const TG_ON = '300@telegram.example.org';
const IDLE = 'idle@another.im';
const FRESH = 'fresh@another.im';
const STALE = 'stale@another.im';
const DND = 'dnd@another.im';
const OFF = 'off@another.im';
const PEOPLE = [TG_AWAY, TG_XA, TG_ON, IDLE, FRESH, STALE, DND, OFF];

const TELEGRAM = { jid: 'telegram.example.org', name: 'Telegram', category: 'gateway', type: 'telegram', features: [], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] };

const ago = (ms: number) => (Date.now() - ms) * 1000;

function rows() {
    return [
        chatRow({ jid: TG_AWAY, name: 'Tom', presence: 'away', status: 'Last seen 4 hours ago', idle_since: ago(4 * 3600_000), last_activity: 8 }),
        chatRow({ jid: TG_XA, name: 'Tim', presence: 'xa', status: 'Last seen within a week', last_activity: 7 }),
        chatRow({ jid: TG_ON, name: 'Tia', presence: 'available', last_activity: 6 }),
        chatRow({ jid: IDLE, name: 'Ida', presence: 'available', idle_since: ago(3 * 3600_000), last_activity: 5 }),
        chatRow({ jid: FRESH, name: 'Fay', presence: 'available', last_activity: 4 }),
        chatRow({ jid: STALE, name: 'Sid', presence: 'away', last_activity: 3 }),
        chatRow({ jid: DND, name: 'Dee', presence: 'dnd', last_activity: 2 }),
        chatRow({ jid: OFF, name: 'Olf', presence: 'offline', last_activity: 1 }),
    ];
}

async function rig() {
    const s = await seededStore({ [ACC]: rows() });
    gateways(s.store).apply(ACC, [TELEGRAM] as never);
    useNetworkBadges(networkBadges(s.store));
    // Kept over a reconnect (state/last-presence.ts), which a seeded store does not go through.
    Object.assign(s.store.state.chats.find((c) => c.jid === STALE)!, { presence_stale: true });
    return s;
}

afterEach(() => useNetworkBadges(null));

/** A row's dot as drawn: its classes and its presence, or null for none. */
const dotOf = (face: Element | null | undefined) => {
    const d = face?.querySelector('.dot');
    return d ? { cls: d.className.replace(/\s+/g, ' ').trim(), presence: d.getAttribute('data-presence'), title: d.getAttribute('title') } : null;
};

async function chatListDots(store: Store) {
    const list = document.createElement('aim-chat-list') as HTMLElement & { store: Store; acc: string; chats: unknown; updateComplete: Promise<unknown> };
    list.store = store;
    list.acc = ACC;
    list.chats = store.state.chats;
    document.body.appendChild(list);
    await list.updateComplete;
    const face = (jid: string) => [...list.shadowRoot!.querySelectorAll('.face')].find((f) => (f.querySelector('aim-avatar') as AimAvatar | null)?.jid === jid);
    const out = Object.fromEntries(PEOPLE.map((j) => [j, dotOf(face(j))]));
    const tom = face(TG_AWAY)!.querySelector('aim-avatar') as AimAvatar;
    await tom.updateComplete;
    const badged = !!tom.shadowRoot!.querySelector('.net');
    list.remove();
    return { out, badged };
}

async function pickerDots(store: Store) {
    const el = document.createElement('aim-chat-picker') as HTMLElement & { updateComplete: Promise<unknown> };
    Object.assign(el, { mode: 'forward', store, acc: ACC, chat: 'carl@another.im', messageKey: '@1' });
    document.body.appendChild(el);
    await el.updateComplete;
    const face = (jid: string) => el.shadowRoot!.querySelector(`.picker-row[data-jid="${jid}"] .face`);
    const out = Object.fromEntries(PEOPLE.map((j) => [j, dotOf(face(j))]));
    const tom = face(TG_AWAY)!.querySelector('aim-avatar') as AimAvatar;
    await tom.updateComplete;
    const badged = !!tom.shadowRoot!.querySelector('.net');
    el.remove();
    return { out, badged };
}

describe('presenceDot', () => {
    it('reads the show through the idle time, the gateway, the chat state and the switch', async () => {
        const { store } = await rig();
        const dot = (jid: string, src: Parameters<typeof presenceDot>[3], engaged?: boolean) => presenceDot(store, ACC, jid, src, engaged);
        // A gateway's away and extended away as sent, idle or not; its online, online.
        expect(dot(TG_AWAY, { presence: 'away', idle_since: ago(4 * 3600_000) })).toEqual({ show: 'away', tone: 'busy', presence: 'away', stale: false });
        expect(dot(TG_XA, { presence: 'xa' })?.tone).toBe('xa');
        expect(dot(TG_ON, { presence: 'available' })?.tone).toBe('good');
        // An XMPP contact: no idle time is online's green as a gateway's is
        // (the "recent" tone is the status line's), idle for hours away, typing online.
        expect(dot(FRESH, { presence: 'available' })?.tone).toBe('good');
        expect(dot(IDLE, { presence: 'available', idle_since: ago(3 * 3600_000) })?.tone).toBe('busy');
        expect(dot(FRESH, { presence: 'available' }, true)?.tone).toBe('good');
        // Stale is told; offline is no dot.
        expect(dot(STALE, { presence: 'away', presence_stale: true })).toMatchObject({ tone: 'busy', stale: true });
        expect(dot(OFF, { presence: 'offline' })).toBeNull();
        expect(dot(OFF, {})).toBeNull();
        store.settings.set(STATUS_DOTS, '0');
        expect(dot(DND, { presence: 'dnd' })).toBeNull();
    });
});

describe('the same dot in the chat list, the forward picker and the Contacts window', () => {
    it('for the same rows: gateway away/xa/online, idle, fresh, stale, dnd and offline, a badge beside', async () => {
        const { store } = await rig();
        const list = await chatListDots(store);
        const picker = await pickerDots(store);
        expect(list.badged).toBe(true);
        expect(picker.badged).toBe(true);
        expect(list.out[TG_AWAY]).toMatchObject({ cls: 'dot dot--busy', presence: 'away', title: 'Away' });
        expect(list.out[TG_XA]!.cls).toBe('dot dot--xa');
        expect(list.out[TG_ON]!.cls).toBe('dot dot--good');
        expect(list.out[IDLE]!.cls).toBe('dot dot--busy');
        expect(list.out[FRESH]!.cls).toBe('dot dot--good');
        expect(list.out[DND]!.cls).toBe('dot dot--bad');
        expect(list.out[STALE]!.cls).toBe('dot dot--busy dot--stale');
        expect(list.out[OFF]).toBeNull();
        expect(picker.out).toEqual(list.out);

        const roster = PEOPLE.map((jid) => ({ jid, name: '', groups: [], subscription: 'both', approved: true }));
        vi.spyOn(store.api, 'rosterGet').mockResolvedValue(roster as never);
        const el = document.createElement('aim-contacts-sheet') as HTMLElement & { updateComplete: Promise<unknown> };
        Object.assign(el, { store, acc: ACC });
        document.body.appendChild(el);
        for (let i = 0; i < 3; i++) await flush();
        await el.updateComplete;
        const contacts = Object.fromEntries(PEOPLE.map((j) => [j, dotOf(el.shadowRoot!.querySelector(`.entry.contact[data-jid="${j}"] .face`))]));
        el.remove();
        expect(contacts).toEqual(list.out);
    });

    it('none in any of them with the dots switched off', async () => {
        const { store } = await rig();
        store.settings.set(STATUS_DOTS, '0');
        const list = await chatListDots(store);
        const picker = await pickerDots(store);
        expect(Object.values(list.out).every((d) => d === null)).toBe(true);
        expect(picker.out).toEqual(list.out);
    });
});

describe("a room occupant's presence (#137)", () => {
    const store = (chats: ReturnType<typeof chatRow>[]) => ({ state: { activeAccount: ACC, chats } }) as unknown as Store;
    const idle = chatRow({ jid: IDLE, presence: 'available', idle_since: ago(30 * 60_000) });

    it("reads a contact's chat row, else the room's presence", () => {
        const s = store([idle, chatRow({ jid: OFF, presence: '' })]);
        expect(occupantDotSource(s, ACC, IDLE, '')).toEqual({ presence: 'available', idle_since: idle.idle_since, presence_stale: undefined });
        expect(occupantDotSource(s, ACC, OFF, 'dnd')).toEqual({ presence: 'dnd' });
        expect(occupantDotSource(s, ACC, '', 'away')).toEqual({ presence: 'away' });
        expect(occupantDotSource(s, 'other@another.im', IDLE, '')).toEqual({ presence: 'available' });
        expect(occupantDotSource(store([chatRow({ jid: ACC, presence: 'xa' })]), ACC, ACC, '')).toEqual({ presence: 'available' });
    });

    it("words the occupant page's show as the dot reads it", () => {
        const s = store([idle, chatRow({ jid: DND, presence: 'dnd' }), chatRow({ jid: FRESH, presence: 'available' })]);
        expect(occupantShow(s, ACC, IDLE, '')).toBe('away');
        expect(occupantShow(s, ACC, DND, '')).toBe('dnd');
        expect(occupantShow(s, ACC, FRESH, 'away')).toBe('available');
        expect(occupantShow(s, ACC, OFF, 'xa')).toBe('xa');
    });
});
