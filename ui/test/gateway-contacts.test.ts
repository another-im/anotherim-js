// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { MOCK_TELEGRAM_CHATS, mockTelegramChats } from '../src/protocol/mock/people.js';
import { Store } from '../src/state/store.js';
import { gateways, type Gateway } from '../src/state/gateways.js';
import {
    BUSY_RETRY_MS,
    BUSY_TRIES,
    CONTACTS_NODE,
    GATEWAY_HITS,
    contactMatches,
    gatewayContacts,
    gatewayEntry,
    listsContacts,
    splitName,
    withGatewayRow,
} from '../src/state/gateway-contacts.js';
import type { AimChatPicker } from '../src/views/chat-picker.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-picker.js';
import '../src/views/chat-list.js';
import { flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * A Telegram account with 1,500 chats behind a server that gives tackygram
 * no roster privilege (#53/#54): the gateway lists the chats at disco#items
 * node `contacts`, New chat and the chat list's search find them by name or
 * @username, and picking one opens the chat without a roster add.
 */

const ACC = 'ann@another.im';
const TG = 'telegram.another.im';
/** The roster's Mari Kask, first on the gateway's list too. */
const MARI = `100200300@${TG}`;
const TONU = `100200301@${TG}`;

async function seeded() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACC] }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    vi.spyOn(store.api, 'chatList').mockImplementation(async () => CHATS);
    return { store, request: vi.spyOn(store.backend, 'request') };
}

const listCalls = (request: { mock: { calls: unknown[][] } }) =>
    request.mock.calls.filter(([m, f, a]) => m === 'disco' && f === 'items' && (a as { node?: string }).node === CONTACTS_NODE);

/** Until the gateway's list has landed. */
async function listed(store: Store) {
    gatewayContacts(store).refresh(ACC);
    await vi.waitFor(() => expect(gatewayContacts(store).list(ACC)).toHaveLength(MOCK_TELEGRAM_CHATS), WAIT);
}

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the pieces', () => {
    it('takes the @username off a name as the gateway gives it', () => {
        expect(splitName('Tõnu Sepp (@tonu_sepp)')).toEqual({ name: 'Tõnu Sepp', username: 'tonu_sepp' });
        expect(splitName('@lonely_bot')).toEqual({ name: '@lonely_bot', username: 'lonely_bot' });
        expect(splitName(' (@only_user)')).toEqual({ name: '@only_user', username: 'only_user' });
        expect(splitName('Mari Kask')).toEqual({ name: 'Mari Kask', username: '' });
        // Too short for a Telegram username: part of the name.
        expect(splitName('Bo (@ab)')).toEqual({ name: 'Bo (@ab)', username: '' });
    });

    it('matches by name, by @username with or without the @, and by address', () => {
        const c = { acc: ACC, gateway: TG, kind: 'telegram', jid: TONU, name: 'Tõnu Sepp', username: 'tonu_sepp', rank: 0 };
        expect(contactMatches(c, '')).toBe(true);
        expect(contactMatches(c, 'sepp')).toBe(true);
        expect(contactMatches(c, '@tonu_')).toBe(true);
        expect(contactMatches(c, 'tonu_s')).toBe(true);
        expect(contactMatches(c, '100200301')).toBe(true);
        expect(contactMatches(c, 'mari')).toBe(false);
        // An @ alone, or @words with no username to match, find nobody; not by the name either.
        expect(contactMatches(c, '@')).toBe(false);
        expect(contactMatches({ ...c, username: '' }, '@tonu')).toBe(false);
        expect(contactMatches(c, '@sepp')).toBe(true);
        expect(contactMatches(c, '@tõnu')).toBe(false);
    });

    it('asks a gateway the account registered with, or one online not yet asked; never one unlinked or that does not register', () => {
        const g = (o: Partial<Gateway>) => ({ registers: true, registered: undefined, show: '', ...o }) as Gateway;
        expect(listsContacts(g({ registered: true, show: 'offline' }))).toBe(true);
        expect(listsContacts(g({}))).toBe(true);
        expect(listsContacts(g({ show: 'offline' }))).toBe(false);
        expect(listsContacts(g({ registered: false }))).toBe(false);
        expect(listsContacts(g({ registers: false, registered: true }))).toBe(false);
    });

    it('the mock account has 1,500 chats, each address once, Mari first', () => {
        const all = mockTelegramChats();
        expect(all).toHaveLength(MOCK_TELEGRAM_CHATS);
        expect(new Set(all.map((c) => c.jid)).size).toBe(MOCK_TELEGRAM_CHATS);
        expect(new Set(all.map((c) => splitName(c.name).name)).size).toBe(MOCK_TELEGRAM_CHATS);
        expect(all[0]).toEqual({ jid: MARI, name: 'Mari Kask', node: '' });
        expect(all.filter((c) => /\(@\w+\)$/.test(c.name)).length).toBeGreaterThan(200);
        // A few with the @username alone, as tackygram names one with no name.
        expect(all.filter((c) => /^@\w+$/.test(c.name)).length).toBeGreaterThan(10);
    });
});

describe('GatewayContacts', () => {
    it('reads the linked gateway once its registration is known, and drops the gateway\'s other items', async () => {
        const { store, request } = await seeded();
        const gc = gatewayContacts(store);
        // Nothing listed the gateways yet: the domain is asked, the list read once Telegram turns up.
        gc.refresh(ACC);
        await vi.waitFor(() => expect(gc.list(ACC)).toHaveLength(MOCK_TELEGRAM_CHATS), WAIT);
        expect(listCalls(request).map((c) => c[2])).toEqual([{ acc: ACC, jid: TG, node: CONTACTS_NODE }]);
        // The telephone gateway registers nobody: never asked.
        expect(request.mock.calls.some(([m, f, a]) => m === 'disco' && f === 'items' && (a as { jid: string }).jid === 'sip.another.im')).toBe(false);
        expect(gc.find(ACC, 'Mari Kask')).toBeUndefined();
        expect(gc.find(ACC, MARI.toUpperCase())?.name).toBe('Mari Kask');
        expect(gc.find(ACC, TONU)).toMatchObject({ name: 'Tõnu Sepp', username: 'tonu_sepp', kind: 'telegram', rank: 1 });
        expect(gc.counts(ACC)).toEqual([{ network: 'Telegram', n: MOCK_TELEGRAM_CHATS }]);
        expect(gc.list('bob@example.org')).toEqual([]);
    });

    it('searches by name and @username in the gateway order, 50 at most and the rest counted, less the ones skipped', async () => {
        const { store } = await seeded();
        await listed(store);
        const gc = gatewayContacts(store);
        expect(gc.search(ACC, '  ')).toEqual({ hits: [], total: 0 });
        const kask = gc.search(ACC, 'kask');
        expect(kask.total).toBe(25);
        expect(kask.hits[0]!.jid).toBe(MARI);
        expect(gc.search(ACC, 'kask', new Set([MARI])).total).toBe(24);
        const mari = gc.search(ACC, 'mari');
        // "Mari ..." and "Maria ...": 60 + 60 + the head's one, but 50 drawn.
        expect(mari.hits).toHaveLength(GATEWAY_HITS);
        expect(mari.total).toBeGreaterThan(GATEWAY_HITS);
        expect(mari.hits.map((c) => c.rank)).toEqual([...mari.hits.map((c) => c.rank)].sort((a, b) => a - b));
        expect(gc.search(ACC, '@tonu_sepp').hits.map((c) => c.jid)).toEqual([TONU]);
        // One with no name, "@username" alone: found by it, named by it.
        const lone = gc.list(ACC).find((c) => c.name.startsWith('@'))!;
        expect(lone.name).toBe(`@${lone.username}`);
        expect(gc.search(ACC, `@${lone.username}`).hits.map((c) => c.jid)).toEqual([lone.jid]);
    });

    it('a second refresh while one is out asks nothing more; a refused list keeps what was there', async () => {
        const { store, request } = await seeded();
        await listed(store);
        const gc = gatewayContacts(store);
        request.mockClear();
        gc.refresh(ACC);
        gc.refresh(ACC);
        await flush();
        expect(listCalls(request)).toHaveLength(1);
        await vi.waitFor(() => expect(gc.list(ACC)).toHaveLength(MOCK_TELEGRAM_CHATS), WAIT);
        request.mockClear();
        request.mockImplementation(async (m, f) => {
            if (m === 'disco' && f === 'items') throw new Error('item-not-found');
            return null as never;
        });
        gc.refresh(ACC);
        await flush();
        await flush();
        expect(gc.list(ACC)).toHaveLength(MOCK_TELEGRAM_CHATS);
    });

    it('asks a gateway still reading the chats again a little later, a few times at most', async () => {
        const { store, request: first } = await seeded();
        // Telegram listed and linked first, with the real answers.
        gateways(store).ensure(ACC);
        await vi.waitFor(() => expect(gateways(store).find(ACC, TG)?.registered).toBe(true), WAIT);
        first.mockRestore();
        const real = store.backend.request.bind(store.backend);
        let busyLeft = 1;
        const request = vi.spyOn(store.backend, 'request').mockImplementation(async (m, f, a) => {
            if (m === 'disco' && f === 'items' && (a as { node?: string }).node === CONTACTS_NODE) {
                if (busyLeft-- > 0) throw new Error('disco.items: resource-constraint: The Telegram contacts and chats are still being read; ask again.');
            }
            return real(m, f, a) as never;
        });
        request.mockClear();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const gc = gatewayContacts(store);
            gc.refresh(ACC);
            await vi.advanceTimersByTimeAsync(0);
            expect(listCalls(request)).toHaveLength(1);
            expect(gc.list(ACC)).toEqual([]);
            await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS);
            expect(listCalls(request)).toHaveLength(2);
            // The mock answers on a timer of its own.
            await vi.advanceTimersByTimeAsync(1000);
            expect(gc.list(ACC)).toHaveLength(MOCK_TELEGRAM_CHATS);
            // Busy for good: BUSY_TRIES asks in all, then it waits for the next open.
            busyLeft = 99;
            request.mockClear();
            gc.refresh(ACC);
            await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS * (BUSY_TRIES + 2));
            expect(listCalls(request)).toHaveLength(BUSY_TRIES);
            expect(gc.list(ACC)).toHaveLength(MOCK_TELEGRAM_CHATS);
            // Anything else is not asked again.
            request.mockClear();
            request.mockImplementation(async () => {
                throw new Error('disco.items: item-not-found');
            });
            gc.refresh(ACC);
            await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS * 3);
            expect(listCalls(request)).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('drops the list when the gateway is unlinked, and reads it again when the gateway comes back', async () => {
        const { store, request } = await seeded();
        await listed(store);
        const gc = gatewayContacts(store);
        const moved = vi.fn();
        gc.subscribe(moved);
        gateways(store).setRegistered(ACC, TG, false);
        expect(gc.list(ACC)).toEqual([]);
        expect(moved).toHaveBeenCalled();
        request.mockClear();
        gateways(store).setRegistered(ACC, TG, true);
        await vi.waitFor(() => expect(gc.list(ACC)).toHaveLength(MOCK_TELEGRAM_CHATS), WAIT);
        expect(listCalls(request)).toHaveLength(1);
        // The same again: nothing moved, nothing asked.
        request.mockClear();
        gateways(store).setRegistered(ACC, TG, true);
        expect(listCalls(request)).toHaveLength(0);
        // A refresh with the gateway unlinked drops its list too.
        gateways(store).setRegistered(ACC, TG, false);
        await vi.waitFor(() => expect(gc.list(ACC)).toEqual([]), WAIT);
        gateways(store).apply(ACC, gateways(store).list(ACC));
        gc.refresh(ACC);
        expect(gc.list(ACC)).toEqual([]);
    });

    it('withGatewayRow draws the open chat by its gateway name until the backend has a row', async () => {
        const { store } = await seeded();
        await listed(store);
        const chats: ChatEntry[] = [];
        const tonu = gatewayContacts(store).find(ACC, TONU)!;
        expect(withGatewayRow(store, chats, ACC, TONU)).toEqual([gatewayEntry(tonu)]);
        expect(gatewayEntry(tonu)).toMatchObject({ jid: TONU, name: 'Tõnu Sepp', source: 'gateway', approved: false, groupchat: false });
        // A row of its own already, a resource, nothing open, a JID nobody lists: left alone.
        const own = [{ ...gatewayEntry(tonu), acc: ACC, name: 'Tõnu', source: 'free' }];
        expect(withGatewayRow(store, own, ACC, TONU)).toBe(own);
        expect(withGatewayRow(store, chats, ACC, `${TONU}/x`)).toBe(chats);
        expect(withGatewayRow(store, chats, ACC, '')).toBe(chats);
        expect(withGatewayRow(store, chats, '', TONU)).toBe(chats);
        expect(withGatewayRow(store, chats, ACC, 'who@example.org')).toBe(chats);
    });
});

async function picker() {
    const { store, request } = await seeded();
    const el = document.createElement('aim-chat-picker') as AimChatPicker;
    el.mode = 'new-chat';
    el.store = store;
    el.acc = ACC;
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const type = async (value: string) => {
        const input = root.querySelector<HTMLInputElement>('#new-chat-jid')!;
        input.value = value;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };
    const gwRows = () => [...root.querySelectorAll<HTMLButtonElement>('.picker-row')].filter((r) => r.closest('li')?.previousElementSibling && sectionOf(r) === 'gateway');
    return { store, request, el, root, type, gwRows };
}

/** The strip a row sits under: the nearest section heading above it. */
function sectionOf(row: HTMLElement): string {
    let li = row.closest('li')?.previousElementSibling as HTMLElement | null;
    while (li && !li.classList.contains('section')) li = li.previousElementSibling as HTMLElement | null;
    return li?.dataset.section ?? '';
}

describe('New chat finds the gateway\'s chats', () => {
    it('reads the list on open, says how many there are to search, and lists none of them unsearched', async () => {
        const { root, el, request, store } = await picker();
        await vi.waitFor(() => expect(gatewayContacts(store).list(ACC)).toHaveLength(MOCK_TELEGRAM_CHATS), WAIT);
        await el.updateComplete;
        expect(listCalls(request)).toHaveLength(1);
        // XMPP's contacts, rooms and chats first; the gateway's an addition (the user, 2026-10-31: "why only telegram chats? we are jabber client").
        expect(root.querySelector('.search-hint')!.textContent!.replace(/\s+/g, ' ').trim()).toBe(
            'Type a name to search your contacts, rooms and chats, or type an address. 1500 Telegram chats are searched too.',
        );
        expect(root.querySelector('.gateway-count')!.textContent!.trim()).toBe('1500 Telegram chats are searched too.');
        expect(root.querySelector('[data-section="gateway"]')).toBeNull();
    });

    it('lists the matches under "Telegram", leaving out the roster contact already above, and the rest as a count', async () => {
        const { root, el, store, type, gwRows } = await picker();
        await listed(store);
        await type('kask');
        // The roster's Mari Kask is under Contacts; the gateway's 24 other Kasks follow.
        expect(root.querySelector(`.picker-row[data-jid="${MARI}"]`)).not.toBeNull();
        expect(sectionOf(root.querySelector<HTMLElement>(`.picker-row[data-jid="${MARI}"]`)!)).toBe('contacts');
        expect(gwRows()).toHaveLength(24);
        const heading = root.querySelector<HTMLElement>('[data-section="gateway"]')!;
        expect(heading.textContent!.trim()).toBe('Telegram');
        expect(heading.dataset.network).toBe('telegram');
        expect(root.querySelector('.gateway-count')).toBeNull();
        expect(root.querySelector('.gateway-more')).toBeNull();
        // The network's name, or the @username, under each.
        expect(gwRows().map((r) => r.querySelector('.sub')!.textContent!.trim())).toContain('Telegram');
        expect(gwRows().every((r) => /^(Telegram|@\w+)$/.test(r.querySelector('.sub')!.textContent!.trim()))).toBe(true);
        await type('mari');
        expect(gwRows()).toHaveLength(GATEWAY_HITS);
        expect(root.querySelector('.gateway-more')!.textContent!.trim()).toMatch(/^\d+ more: type more of the name$/);
        // By @username, which is shown under the name.
        await type('@tonu_sepp');
        const tonu = gwRows();
        expect(tonu.map((r) => r.dataset.jid)).toEqual([TONU]);
        expect(tonu[0]!.querySelector('.name')!.textContent).toBe('Tõnu Sepp');
        expect(tonu[0]!.querySelector('.sub')!.textContent!.trim()).toBe('@tonu_sepp');
        await type('zzzz-nobody');
        expect(gwRows()).toEqual([]);
        expect(root.querySelector('.empty')!.textContent).toBe('Nothing matches.');
        el.remove();
    });

    it('opens the chat with the gateway JID and adds nobody to the roster', async () => {
        const { root, el, store, type, gwRows } = await picker();
        await listed(store);
        await type('@tonu_sepp');
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const notify = vi.spyOn(store.backend, 'notify');
        let closed = 0;
        el.addEventListener('close', () => closed++);
        gwRows()[0]!.click();
        await el.updateComplete;
        expect(gwRows()[0]!.getAttribute('aria-pressed')).toBe('true');
        expect(root.querySelector<HTMLButtonElement>('.picker-action')!.disabled).toBe(false);
        root.querySelector<HTMLButtonElement>('.picker-action')!.click();
        await flush();
        expect(open).toHaveBeenCalledWith(TONU, ACC);
        expect(notify.mock.calls.filter(([m]) => m === 'roster')).toEqual([]);
        expect(closed).toBe(1);
    });

    it('redraws when the list arrives after the words were typed, and stops listening once closed', async () => {
        const { el, store, type, gwRows } = await picker();
        await type('sepp');
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(gwRows().length).toBeGreaterThan(0);
        }, WAIT);
        el.remove();
        const before = vi.spyOn(el, 'requestUpdate');
        gateways(store).setRegistered(ACC, TG, false);
        expect(before).not.toHaveBeenCalled();
    });
});

describe('the chat list\'s search finds them too', () => {
    async function chatList() {
        const { store, request } = await seeded();
        await store.refreshChats(ACC);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.append(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const search = async (text: string) => {
            const input = root.querySelector<HTMLInputElement>('input.search')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        return { store, request, el, root, search };
    }

    it('reads the list when a search starts, lists the matches under the network and opens one on a tap', async () => {
        const { request, el, root, search } = await chatList();
        expect(listCalls(request)).toHaveLength(0);
        await search('kas');
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelectorAll('.gateway-chats li').length).toBeGreaterThan(0);
        }, WAIT);
        expect(listCalls(request)).toHaveLength(1);
        expect(root.querySelector('.gateway-section')!.textContent!.trim()).toBe('Telegram');
        // Mari Kask is the roster's: not again under Telegram.
        const jids = [...root.querySelectorAll<HTMLElement>('.gateway-chats li')].map((li) => li.dataset.jid);
        expect(jids).not.toContain(MARI);
        expect(jids).toHaveLength(24);
        // More words: no second read while the box holds some.
        await search('kask');
        expect(listCalls(request)).toHaveLength(1);
        await search('mari');
        expect(root.querySelectorAll('.gateway-chats li')).toHaveLength(GATEWAY_HITS);
        expect(root.querySelector('.gateway-more')!.textContent!.trim()).toMatch(/more: type more of the name$/);
        await search('@tonu_sepp');
        const opened: unknown[] = [];
        el.addEventListener('open-chat', (e) => opened.push((e as CustomEvent).detail));
        const row = root.querySelector<HTMLButtonElement>(`.gateway-chats li[data-jid="${TONU}"] button.row`)!;
        expect(row.textContent).toContain('Tõnu Sepp');
        row.click();
        expect(opened).toEqual([{ acc: ACC, jid: TONU }]);
        // Emptied and typed again: read again.
        await search('');
        await search('t');
        expect(listCalls(request)).toHaveLength(2);
    });
});
