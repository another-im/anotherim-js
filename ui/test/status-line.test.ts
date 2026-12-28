// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry, RosterItem } from '../src/protocol/model.js';
import { gateways } from '../src/state/gateways.js';
import { gatewaySeen } from '../src/state/last-activity.js';
import { deviceSeen, gatewayDeviceSeen, personLine, stateWord, wasSeen } from '../src/state/idle.js';
import { statusText } from '../src/state/one-status.js';
import { STATUS_DOTS } from '../src/state/preferences.js';
import type { PeerPresenceState, PeerResource } from '../src/state/peer-presence.js';
import type { Store } from '../src/state/store.js';
import '../src/views/contacts.js';
import '../src/views/contacts-sheet.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import { deviceName } from '../src/views/device-rows.js';
import type { AimContactsSheet } from '../src/views/contacts-sheet.js';
import { chatRow, seededStore } from './seeded-store.js';
import { AimChatView as ChatViewClass } from '../src/views/chat-view.js';
import { AimChatList } from '../src/views/chat-list.js';
import { AimContactInfo as ContactInfoClass } from '../src/views/contact-info.js';
import { flush } from './fake-transport.js';

/*
 * The line under a person's name (the user, 2026-10-27: "what we display
 * under the name: "<presence icon> presence text", the color is same as
 * now. in case of missing text - "Last seen recently" etc. If case of
 * missing it - just "Online/Busy/Not available". colors same."), and a
 * status shown as the person's own words, plain (the user, 2026-10-29:
 * quotes around it are a bug; they were added for hx26's "You have
 * blocked this contact..." reading as a notice of ours).
 */

const ACC = 'ann@another.im';
const REED = 'reed@example.net';
const TG_PEER = '100200300@tg.example.org';
const TG = { jid: 'tg.example.org', name: 'Telegram', category: 'gateway', type: 'telegram', features: [], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] };
const NOW = Date.UTC(2026, 9, 27, 12, 0, 0);
const ago = (ms: number) => (NOW - ms) * 1000;
const BLOCKED = 'You have blocked this contact and cannot receive messages from them.';
const LONG = `${'A status that goes on and on, '.repeat(7)}to the end.`.slice(0, 200);

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
});

/** The colour a component's styles give `selector`, from its static CSS. */
function colourOf(styles: unknown, selector: string): string {
    const css = [styles].flat(Infinity as 1).map((x) => (x as { cssText?: string }).cssText ?? '').join('\n');
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[},\\s])${esc}\\s*\\{[^}]*?color:\\s*([^;]+);`).exec(css)?.[1]?.trim() ?? '';
}

describe('the line\'s words take their dot\'s colour, as the status sheet has it (#91)', () => {
    it('extended away and last seen long ago read in extended away\'s orange, free to chat in its lighter green', () => {
        expect(colourOf(ChatViewClass.styles, '.presence.presence--xa')).toBe('var(--presence-xa)');
        expect(colourOf(ChatViewClass.styles, '.presence.presence--bad')).toBe('var(--negative)');
        expect(colourOf(ChatViewClass.styles, '.presence.presence--free')).toBe('var(--presence-chat)');
        expect(colourOf(AimChatList.styles, '.presence.presence--xa')).toBe('var(--presence-xa)');
        expect(colourOf(AimChatList.styles, '.presence.presence--free')).toBe('var(--presence-chat)');
        expect(colourOf(ContactInfoClass.styles, '.line.tone-free')).toBe('var(--presence-chat)');
        expect(colourOf(ContactInfoClass.styles, '.line.tone-xa')).toBe('var(--presence-xa)');
        // Idle for days is not extended away: drawn offline (the owner, 2026-12-14).
        expect(personLine('available', '', ago(3 * 24 * 3600_000), NOW).tone).toBe('');
    });
});

describe('the line under the name (state/idle.ts personLine)', () => {
    it('1. a status: the presence dot, then the status plain, no quotes (the user, 2026-10-29), in the colour of the state', () => {
        expect(personLine('available', '🚌 On the bus', ago(60_000), NOW)).toEqual({ kind: 'status', text: '🚌 On the bus', tone: 'good', dot: true });
        expect(personLine('dnd', 'Recording', 0, NOW)).toEqual({ kind: 'status', text: 'Recording', tone: 'bad', dot: true });
        expect(personLine('available', 'At work', 0, NOW)).toMatchObject({ kind: 'status', tone: 'recent', dot: true });
        expect(personLine('away', 'Lunch', ago(30 * 60_000), NOW)).toMatchObject({ kind: 'status', tone: 'busy', dot: true });
        expect(personLine('xa', 'Holiday', 0, NOW)).toMatchObject({ kind: 'status', tone: 'xa', dot: true });
        // Offline with a status (their mood stands): the dim dot.
        expect(personLine('offline', 'Holiday', 0, NOW)).toMatchObject({ kind: 'status', text: 'Holiday', tone: '', dot: true });
        // Words that read like ours are theirs all the same.
        expect(personLine('available', BLOCKED, 0, NOW).text).toBe(BLOCKED);
    });

    it('2. no status: the last seen, no dot, colours as before', () => {
        expect(personLine('available', '', 0, NOW)).toEqual({ kind: 'seen', text: 'Last seen recently', tone: 'recent', dot: false });
        expect(personLine('available', '  ', ago(12 * 60_000), NOW)).toEqual({ kind: 'seen', text: 'Last seen 12 minutes ago', tone: 'busy', dot: false });
        expect(personLine('away', '', ago(3 * 3600_000), NOW)).toEqual({ kind: 'seen', text: 'Last seen 3 hours ago', tone: 'busy', dot: false });
        const old = personLine('available', '', ago(3 * 24 * 3600_000), NOW);
        // Not seen for over a day: a held session asleep (a phone reachable
        // by push), drawn offline, never extended away's orange (the owner,
        // 2026-12-14, superseding #73).
        expect(old).toMatchObject({ kind: 'seen', tone: '', dot: false });
        expect(old.text).toMatch(/^Last seen \S/);
        expect(old.text).not.toBe('Last seen recently');
    });

    it('3. neither: Online, Busy or Not available alone, no dot, colours as before', () => {
        expect(personLine('available', '', ago(60_000), NOW)).toEqual({ kind: 'state', text: 'Online', tone: 'good', dot: false });
        expect(personLine('chat', '', ago(60_000), NOW)).toEqual({ kind: 'state', text: 'Online', tone: 'free', dot: false });
        // Typing or in the chat: online, with no idle time to go by.
        expect(personLine('available', '', 0, NOW, true)).toEqual({ kind: 'state', text: 'Online', tone: 'good', dot: false });
        expect(personLine('dnd', '', ago(3 * 3600_000), NOW)).toEqual({ kind: 'state', text: 'Busy', tone: 'bad', dot: false });
        expect(personLine('away', '', 0, NOW)).toEqual({ kind: 'state', text: 'Not available', tone: 'busy', dot: false });
        expect(personLine('xa', '', 0, NOW)).toEqual({ kind: 'state', text: 'Not available', tone: 'xa', dot: false });
        expect(personLine('offline', '', 0, NOW)).toEqual({ kind: 'state', text: 'Not available', tone: '', dot: false });
        expect(personLine('', '', ago(3 * 24 * 3600_000), NOW)).toEqual({ kind: 'state', text: 'Not available', tone: '', dot: false });
        expect(['available', 'chat', 'dnd', 'away', 'xa', 'offline', ''].map(stateWord)).toEqual(['Online', 'Online', 'Busy', 'Not available', 'Not available', 'Not available', 'Not available']);
    });

    it('for a gateway contact: their own status plain with the dot, Telegram\'s last seen without, its online alone', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, [TG] as never);
        const line = (show: string, status: string, idle = 0) => personLine(show, status, idle, NOW, false, gatewaySeen(store, ACC, TG_PEER, show, status, idle, NOW));
        // 1. A status of their own (not Telegram's "Last seen ...").
        expect(line('away', 'Gone fishing')).toEqual({ kind: 'status', text: 'Gone fishing', tone: 'busy', dot: true });
        // 2. Telegram's last seen, in our words and zone, in the colour of the
        // show it came with (the user, 2026-11-07: "Now 'Last seen 4 hours
        // ago' seems to be offline"; offline grey before).
        expect(line('xa', 'Last seen within a week')).toEqual({ kind: 'seen', text: 'Last seen within a week', tone: 'xa', dot: false });
        expect(line('away', '', ago(10 * 60_000))).toEqual({ kind: 'seen', text: 'Last seen 10 minutes ago', tone: 'busy', dot: false });
        expect(line('away', '', ago(4 * 3600_000))).toEqual({ kind: 'seen', text: 'Last seen 4 hours ago', tone: 'busy', dot: false });
        expect(line('away', '')).toEqual({ kind: 'seen', text: 'Last seen recently', tone: 'busy', dot: false });
        expect(line('offline', 'Last seen within a week')).toEqual({ kind: 'seen', text: 'Last seen within a week', tone: '', dot: false });
        // 3. Online by Telegram's word.
        expect(line('available', '')).toEqual({ kind: 'state', text: 'Online', tone: 'good', dot: false });
    });

    it("gives a status plain, with no quotes, and nothing for none", () => {
        expect(statusText('  On the bus ')).toBe('On the bus');
        expect(statusText('')).toBe('');
        expect(statusText('   ')).toBe('');
    });
});

const resource = (over: Partial<PeerResource> & Pick<PeerResource, 'resource'>): PeerResource => ({
    show: 'available',
    status: '',
    idleSince: 0,
    form: 'phone',
    client: '',
    commands: false,
    ...over,
});

/** The chat header over `peer`, with `store` behind it where a gateway must be known. */
async function header(jid: string, peer: Partial<PeerPresenceState>, store?: Store, row: Partial<ChatEntry> = {}) {
    const view = document.createElement('aim-chat-view') as AimChatView;
    if (store) view.store = store;
    view.acc = ACC;
    // A roster contact: the name line's dot is their online indicator, whatever the line says (2026-10-31).
    view.chat = chatRow({ jid, name: 'Reed', source: 'roster', ...row });
    view.messages = [];
    document.body.appendChild(view);
    await view.updateComplete;
    // Over whatever the store's tracker said on connecting.
    (view as unknown as { peer: PeerPresenceState }).peer = {
        acc: ACC,
        jid,
        show: 'offline',
        status: '',
        deviceStatus: '',
        oneStatus: '',
        idleSince: 0,
        resources: [],
        ...peer,
    };
    view.requestUpdate();
    await view.updateComplete;
    const line = view.shadowRoot!.querySelector<HTMLElement>('header .presence')!;
    // The dot is on the name line, after the name (the user, 2026-10-31); none is left in the presence line.
    expect(line.querySelector('.dot')).toBeNull();
    const dot = view.shadowRoot!.querySelector('header .who .title > .name + .dot');
    return {
        view,
        line,
        text: line.textContent!.replace(/\s+/g, ' ').trim(),
        dot: [...(dot?.classList ?? [])].find((c) => c.startsWith('dot--')) ?? null,
        tone: [...line.classList].find((c) => c.startsWith('presence--')),
    };
}

describe('the chat header', () => {
    it('1. a status: the dot in the colour of the state, then the status plain, no quotes (the user, 2026-10-29)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const h = await header(REED, { show: 'dnd', status: BLOCKED, resources: [resource({ resource: 'phone', show: 'dnd' })] });
        expect(h.text).toBe(BLOCKED);
        expect(h.text).not.toMatch(/[“”«»„"]/);
        expect(h.dot).toBe('dot--bad');
        expect(h.tone).toBe('presence--bad');
        expect(h.line.dataset.line).toBe('status');
    });

    it('2. no status: the last seen, the dot on the name line in its tone', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const h = await header(REED, { show: 'available', idleSince: ago(12 * 60_000), resources: [resource({ resource: 'phone', idleSince: ago(12 * 60_000) })] });
        expect(h.text).toBe('Last seen 12 minutes ago');
        expect(h.dot).toBe('dot--busy');
        expect(h.tone).toBe('presence--busy');
        const r = await header(REED, { show: 'available', resources: [resource({ resource: 'phone' })] });
        expect([r.text, r.dot, r.tone]).toEqual(['Last seen recently', 'dot--good', 'presence--recent']);
    });

    it('3. neither: Online, Busy or Not available, the dot on the name line in its tone, grey offline', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const on = await header(REED, { show: 'available', idleSince: ago(60_000), resources: [resource({ resource: 'phone', idleSince: ago(60_000) })] });
        expect([on.text, on.dot, on.tone]).toEqual(['Online', 'dot--good', 'presence--good']);
        const busy = await header(REED, { show: 'dnd', resources: [resource({ resource: 'phone', show: 'dnd' })] });
        expect([busy.text, busy.dot, busy.tone]).toEqual(['Busy', 'dot--bad', 'presence--bad']);
        const away = await header(REED, { show: 'away', resources: [resource({ resource: 'phone', show: 'away' })] });
        expect([away.text, away.dot, away.tone]).toEqual(['Not available', 'dot--busy', 'presence--busy']);
        const off = await header(REED, {});
        expect([off.text, off.dot, off.tone]).toEqual(['Not available', 'dot--off', 'presence--off']);
    });

    it('our own server, which writes to us itself: Your server, no dot and no Offline; a look-alike is anybody', async () => {
        const own = await header('another.im', {});
        expect([own.text, own.dot, own.tone]).toEqual(['Your server', null, 'presence--off']);
        expect(own.view.shadowRoot!.querySelector('.presence-pop')!.textContent).not.toContain('Offline');
        for (const jid of ['another.im.example', 'x.another.im', 'an0ther.im']) expect((await header(jid, {})).text).toBe('Not available');
        expect((await contactPage(chatRow({ jid: 'another.im', acc: ACC, source: 'free' }))).line().text).toBe('Your server');
    });

    it('a presence the session is not sure of yet: the row’s last known one, dimmed, over the tracker’s offline (state/last-presence.ts)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const kept = await header(REED, {}, undefined, { presence: 'dnd', presence_stale: true });
        expect([kept.text, kept.dot, kept.tone]).toEqual(['Busy', 'dot--bad', 'presence--bad']);
        expect(kept.line.classList.contains('presence--stale')).toBe(true);
        expect(kept.view.shadowRoot!.querySelector('.title > .dot')!.classList.contains('dot--stale')).toBe(true);
        // The tracker has heard them: its reading wins, nothing dimmed.
        const fresh = await header(REED, { show: 'available', idleSince: ago(60_000), resources: [resource({ resource: 'phone', idleSince: ago(60_000) })] }, undefined, { presence: 'dnd', presence_stale: true });
        expect([fresh.text, fresh.dot, fresh.tone]).toEqual(['Online', 'dot--good', 'presence--good']);
        expect(fresh.line.classList.contains('presence--stale')).toBe(false);
    });

    it('Settings\' "Status dots" off: no dot on the name line, the words unchanged; on again, the dot is back (the user, 2026-10-31)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const { store } = await seededStore({ [ACC]: [] });
        store.settings.set(STATUS_DOTS, '0');
        const h = await header(REED, { show: 'available', idleSince: ago(60_000), resources: [resource({ resource: 'phone', idleSince: ago(60_000) })] }, store);
        expect([h.text, h.dot, h.tone]).toEqual(['Online', null, 'presence--good']);
        store.settings.set(STATUS_DOTS, '1');
        await h.view.updateComplete;
        await flush();
        await h.view.updateComplete;
        expect(h.view.shadowRoot!.querySelector('.title > .dot')).not.toBeNull();
        h.view.remove();
    });

    it("for a gateway contact: Telegram's last seen with no dot, their own status plain after the dot", async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const { store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, [TG] as never);
        const seen = await header(TG_PEER, { show: 'xa', status: 'Last seen within a week', deviceStatus: 'Last seen within a week' }, store);
        expect([seen.text, seen.dot, seen.tone]).toEqual(['Last seen within a week', null, 'presence--xa']);
        seen.view.remove();
        const own = await header(TG_PEER, { show: 'away', status: 'Gone fishing', oneStatus: 'Gone fishing' }, store);
        expect([own.text, own.dot]).toEqual(['Gone fishing', 'dot--busy']);
        own.view.remove();
        const online = await header(TG_PEER, { show: 'available', resources: [resource({ resource: 'tg' })] }, store);
        expect([online.text, online.dot, online.tone]).toEqual(['Online', null, 'presence--good']);
    });

    it('the devices popover: one line a device, the glyph, the name with the resource tinted, when it was seen; no dot, no status line, after a delay', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const h = await header(REED, {
            show: 'away',
            resources: [
                resource({ resource: 'xJg87D4QmP', client: 'another.im (tui)', form: 'pc', show: 'away', status: LONG, idleSince: ago(15 * 3600_000) }),
                resource({ resource: 'jhoWcivGQ-', client: 'another.im (Js)', form: 'pc', show: 'away', status: BLOCKED }),
                resource({ resource: 'old', client: 'Gajim', form: 'pc', show: 'xa', status: '', idleSince: ago(3 * 24 * 3600_000) }),
            ],
        });
        const rows = [...h.view.shadowRoot!.querySelectorAll<HTMLElement>('.presence-pop .res')];
        const cells = rows.map((r) => [...r.children].map((c) => c.className.split(' ')[0] || c.tagName.toLowerCase()));
        // One line: glyph, name, time; a device in use now has no time.
        expect(cells[0]).toEqual([expect.anything(), 'res-name', 'res-time']);
        expect(cells[1]).toEqual([expect.anything(), 'res-name']);
        expect(rows.some((r) => r.querySelector('.dot, .res-show'))).toBe(false);
        expect(rows.map((r) => r.querySelector('.res-name')!.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
            'another.im (tui) xJg87D4QmP',
            'another.im (Js) jhoWcivGQ-',
            'Gajim old',
        ]);
        expect(rows[0]!.querySelector('.res-tag')!.textContent).toBe('xJg87D4QmP');
        expect(rows[0]!.querySelector('.res-time')!.textContent!.trim()).toBe('was seen 15 hours ago');
        expect(rows[2]!.querySelector('.res-time')!.textContent!.trim()).toMatch(/^was seen \S.* at \d{1,2}:\d{2}/);
        const css = (h.view.constructor as typeof AimChatView).styles;
        const text = (Array.isArray(css) ? css.flat(9) : [css]).map((c) => String((c as { cssText?: string }).cssText ?? '')).join('\n');
        // The name's column cannot go to nothing.
        expect(text).toMatch(/\.res\s*\{[^}]*grid-template-columns:\s*16px minmax\(3em, 1fr\) auto/);
        // A tooltip's delay before it shows, none before it goes; no colour on the button's hover.
        expect(text).toMatch(/\.who-button:hover \.presence-pop,\s*\.who-button:focus-visible \.presence-pop\s*\{[^}]*transition: opacity 120ms ease 500ms;/);
        expect(text).not.toMatch(/\.who-button:hover\s*[,{]/);
        // No tearing (the user, 2026-11-03): only the opacity fades, on its own layer; visibility is never a transition's.
        const pop = /\.presence-pop \{([^}]*)\}/.exec(text)![1]!;
        expect(pop).toMatch(/will-change: opacity;/);
        expect(pop).toMatch(/pointer-events: none;/);
        expect(pop).not.toMatch(/transition/);
        expect(text).not.toMatch(/visibility 0s/);
    });

    it("names a presence with no resource, a gateway's own from its bare JID, by the gateway, else by the chat: never an empty line", async () => {
        // The coordinator, 2026-11-01: a gateway sends its
        // presence from its bare domain with no resource, and the row had no name.
        const { store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, [TG] as never);
        const own = await header('tg.example.org', { show: 'available', resources: [resource({ resource: '', form: '' })] }, store);
        const names = (v: AimChatView) => [...v.shadowRoot!.querySelectorAll<HTMLElement>('.presence-pop .res .res-name')].map((n) => n.textContent!.trim());
        expect(names(own.view)).toEqual(['Telegram']);
        own.view.remove();
        // A service the gateways do not list: the chat's name.
        const other = await header('irc.example.org', { show: 'available', resources: [resource({ resource: '', form: '' })] }, store);
        expect(names(other.view)).toEqual(['Reed']);
        other.view.remove();
        expect(deviceName(store, ACC, 'irc.example.org', { client: '', resource: '' })).toBe('irc.example.org');
        expect(deviceName(store, ACC, 'tg.example.org', { client: 'Bridge', resource: '' })).toBe('Bridge');
    });

    it("words a device's line in deviceSeen's parts, and a gateway's device as offline with Telegram's last seen as its time", () => {
        expect(deviceSeen('away', 'On the bus', ago(3 * 60_000), NOW)).toEqual({
            tone: 'good',
            text: 'Away · On the bus · active 3 minutes ago',
            state: 'Away',
            status: 'On the bus',
            time: 'active 3 minutes ago',
            seen: 'was seen 3 minutes ago',
        });
        expect(gatewayDeviceSeen({ text: 'Last seen 15 hours ago', show: 'offline' })).toEqual({
            tone: 'off',
            text: 'Offline · Last seen 15 hours ago',
            state: 'Offline',
            status: '',
            time: 'Last seen 15 hours ago',
            seen: 'Last seen 15 hours ago',
        });
        expect(gatewayDeviceSeen({ text: 'Online', show: 'available' })).toMatchObject({ tone: 'good', state: 'Online', time: '', seen: '' });
    });

    it('says when a device was seen in minutes, hours, then the date and the time, the year only when it is another', () => {
        const at = new Date(2026, 9, 18, 13, 33).getTime();
        const now = new Date(2026, 10, 1, 9, 0).getTime();
        expect(wasSeen(60_000, now)).toBe('was seen 1 minute ago');
        expect(wasSeen(30_000, now)).toBe('was seen 1 minute ago');
        expect(wasSeen(5 * 3600_000, now)).toBe('was seen 5 hours ago');
        expect(wasSeen(now - at, now)).toMatch(/^was seen .*18.* at (13|01):33/);
        expect(wasSeen(now - new Date(2025, 11, 30, 8, 5).getTime(), now)).toMatch(/^was seen .*30.*2025 at 0?8:05/);
    });
});

/** Contact info on `jid` over a store holding `row`. */
async function contactPage(row: ChatEntry, before?: (store: Store) => void) {
    const { transport, store } = await seededStore({ [ACC]: [row] });
    before?.(store);
    const el = document.createElement('aim-contact-info') as AimContactInfo;
    el.store = store;
    el.acc = ACC;
    el.jid = row.jid;
    document.body.appendChild(el);
    await el.updateComplete;
    const redraw = async () => {
        for (let i = 0; i < 3; i++) await flush();
        await el.updateComplete;
    };
    const line = () => {
        const l = el.shadowRoot!.querySelector<HTMLElement>('.head .status-line')!;
        // The dot sits on the name line now, after the name (the user, 2026-10-31); none is left in the line.
        expect(l.querySelector('.presence-dot')).toBeNull();
        const dot = el.shadowRoot!.querySelector<HTMLElement>('.head .name .presence-dot');
        return { text: l.textContent!.trim(), dot: dot?.style.getPropertyValue('--tone') ?? null, tone: [...l.classList].find((c) => c.startsWith('tone-')) ?? '' };
    };
    return { transport, store, el, redraw, line };
}

describe('the contact page', () => {
    it('1. a status: the dot, then the status plain, no quotes (the user, 2026-10-29)', async () => {
        const p = await contactPage(chatRow({ jid: REED, source: 'roster', subscription: 'both', presence: 'available', status: BLOCKED }));
        p.transport.answer('presence', 'resources', {});
        await p.redraw();
        expect(p.line()).toEqual({ text: `${BLOCKED}`, dot: 'var(--positive)', tone: 'tone-recent' });
    });

    it('2. no status: the last seen, the dot after the name in its tone', async () => {
        const p = await contactPage(chatRow({ jid: REED, source: 'roster', subscription: 'both', presence: 'available' }));
        p.transport.answer('presence', 'resources', {});
        await p.redraw();
        expect(p.line()).toEqual({ text: 'Last seen recently', dot: 'var(--positive)', tone: 'tone-recent' });
    });

    it('3. neither: the state alone, the dot after the name, grey offline', async () => {
        const p = await contactPage(chatRow({ jid: REED, source: 'roster', subscription: 'both', presence: 'dnd' }));
        p.transport.answer('presence', 'resources', {});
        await p.redraw();
        expect(p.line()).toEqual({ text: 'Busy', dot: 'var(--negative)', tone: 'tone-bad' });
        const q = await contactPage(chatRow({ jid: REED, source: 'roster', subscription: 'both' }));
        q.transport.answer('presence', 'resources', {});
        await q.redraw();
        expect(q.line()).toEqual({ text: 'Not available', dot: 'var(--text-dim)', tone: '' });
    });

    it('Settings\' "Status dots" off: no dot after the name (the user, 2026-10-31)', async () => {
        const p = await contactPage(chatRow({ jid: REED, source: 'roster', subscription: 'both', presence: 'available' }), (s) => s.settings.set(STATUS_DOTS, '0'));
        p.transport.answer('presence', 'resources', {});
        await p.redraw();
        expect(p.line()).toEqual({ text: 'Last seen recently', dot: null, tone: 'tone-recent' });
    });

    it("for a gateway contact: Telegram's last seen with no dot", async () => {
        const p = await contactPage(chatRow({ jid: TG_PEER, subscription: 'both', presence: 'xa', status: 'Last seen within a week' }), (s) => gateways(s).apply(ACC, [TG] as never));
        p.transport.answer('presence', 'resources', {});
        await p.redraw();
        expect(p.line()).toEqual({ text: 'Last seen within a week', dot: null, tone: 'tone-xa' });
    });

    it('"Devices": the name and when it was seen on one line, no status under it', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const p = await contactPage(chatRow({ jid: REED, subscription: 'both' }));
        p.transport.answer('presence', 'resources', {
            'xJg87D4QmP': { show: 'away', status: LONG, priority: 0, idle_since: ago(15 * 3600_000), client_form: 'pc', client: { name: 'another.im (tui)' } },
        } as never);
        await p.redraw();
        const li = p.el.shadowRoot!.querySelector<HTMLElement>('ul.devices > li.res')!;
        expect([...li.children].map((c) => c.className.split(' ')[0] || c.tagName.toLowerCase())).toEqual([expect.anything(), 'res-name', 'res-time']);
        expect(li.querySelector('.res-name')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('another.im (tui) xJg87D4QmP');
        expect(li.querySelector('.res-time')!.textContent!.trim()).toBe('was seen 15 hours ago');
        expect(li.textContent).not.toContain(LONG.slice(0, 20));
        const css = (p.el.constructor as unknown as { styles: unknown }).styles;
        const text = (Array.isArray(css) ? css.flat(9) : [css]).map((c) => String((c as { cssText?: string }).cssText ?? '')).join('\n');
        // The popover's own rules (views/device-rows.ts).
        expect(text).toMatch(/\.res\s*\{[^}]*grid-template-columns:\s*16px minmax\(3em, 1fr\) auto/);
        expect(text).not.toMatch(/\.device-show/);
    });
});

describe('the Contacts window', () => {
    it("gives a contact's status as their words, with no quotes, and the address with none", async () => {
        const { store } = await seededStore({ [ACC]: [chatRow({ jid: REED, status: BLOCKED }), chatRow({ jid: 'bob@example.org' })] });
        const roster: RosterItem[] = [
            { jid: REED, name: 'Reed', groups: [], subscription: 'both', approved: true },
            { jid: 'bob@example.org', name: 'Bob', groups: [], subscription: 'both', approved: true },
        ];
        vi.spyOn(store.api, 'rosterGet').mockResolvedValue(roster);
        store.ui.open('contacts', { acc: ACC });
        const el = document.createElement('aim-contacts-sheet') as AimContactsSheet;
        el.store = store;
        el.acc = ACC;
        el.sheetId = store.ui.state.sheets.at(-1)!.id;
        document.body.appendChild(el);
        for (let i = 0; i < 3; i++) await flush();
        await el.updateComplete;
        const sub = (jid: string) => el.shadowRoot!.querySelector(`.entry.contact[data-jid="${jid}"] .sub`)!.textContent!.trim();
        expect(sub(REED)).toBe(BLOCKED);
        expect(sub('bob@example.org')).toBe('bob@example.org');
    });
});
