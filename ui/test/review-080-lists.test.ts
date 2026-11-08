// @vitest-environment happy-dom
// Review 2026-11-08 J3 (strangers' notices and contact requests bounded,
// the card folded, withRequestRows in one pass) and J4 (the avatar bytes
// cache bounded, least recently drawn first).
import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { TackyApi } from '../src/protocol/api.js';
import { sameChat, type ChatEntry } from '../src/protocol/model.js';
import { isListed } from '../src/state/chat-actions.js';
import { BlockedStrangers, blockedStrangers, MAX_BLOCKED_SENDERS } from '../src/state/blocked-strangers.js';
import { MAX_REQUESTS, subscriptionRequests, withRequestRows, type SubscriptionRequest } from '../src/state/requests.js';
import { Avatars } from '../src/state/avatars.js';
import { SHOWN_STRANGERS } from '../src/views/blocked-strangers-card.js';
import '../src/views/blocked-strangers-card.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    return { transport, backend, store };
}

const spam = (n: number) => ({ acc: ACC, from: `bot${n}@spam.example/x`, reason: 'stranger' });

describe('BlockedStrangers bounded (J3)', () => {
    it('keeps at most MAX_BLOCKED_SENDERS per account, the longest quiet going first', async () => {
        let clock = 1000;
        const { transport, store } = await setup();
        // A clock of our own: each stanza a millisecond after the last.
        const blocked = new BlockedStrangers(store, () => clock++);
        for (let i = 0; i < MAX_BLOCKED_SENDERS; i++) transport.event('message', 'Blocked', spam(i));
        // bot0 writes again: now the most recent, so bot1 is the quietest.
        transport.event('message', 'Blocked', spam(0));
        for (let i = MAX_BLOCKED_SENDERS; i < MAX_BLOCKED_SENDERS + 5; i++) transport.event('message', 'Blocked', spam(i));
        const rows = blocked.rows(ACC);
        expect(rows).toHaveLength(MAX_BLOCKED_SENDERS);
        const jids = rows.map((r) => r.jid);
        expect(jids).toContain('bot0@spam.example');
        for (let i = 1; i <= 5; i++) expect(jids).not.toContain(`bot${i}@spam.example`);
        expect(jids).toContain(`bot${MAX_BLOCKED_SENDERS + 4}@spam.example`);
        expect(rows.find((r) => r.jid === 'bot0@spam.example')!.count).toBe(2);
        // The same array until something changes; a dropped sender writing again comes back.
        expect(blocked.rows(ACC)).toBe(rows);
        transport.event('message', 'Blocked', spam(1));
        expect(blocked.rows(ACC)).not.toBe(rows);
        expect(blocked.rows(ACC).map((r) => r.jid)).toContain('bot1@spam.example');
        expect(blocked.rows(ACC)).toHaveLength(MAX_BLOCKED_SENDERS);
    });

    it('a dismiss of a sender who is not there tells nobody', async () => {
        const { transport, store } = await setup();
        const blocked = blockedStrangers(store);
        let told = 0;
        blocked.subscribe(() => told++);
        transport.event('message', 'Blocked', spam(1));
        blocked.dismiss(ACC, 'nobody@x');
        blocked.dismiss('other@x', 'bot1@spam.example');
        expect(told).toBe(1);
        blocked.dismiss(ACC, 'bot1@spam.example');
        expect(told).toBe(2);
        expect(blocked.rows(ACC)).toEqual([]);
    });
});

describe('<aim-blocked-strangers-card> folded (J3)', () => {
    it(`draws the first ${SHOWN_STRANGERS} senders, and the rest behind Show more`, async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-blocked-strangers-card');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        for (let i = 0; i < SHOWN_STRANGERS; i++) transport.event('message', 'Blocked', spam(i));
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelectorAll('.row')).toHaveLength(SHOWN_STRANGERS);
        expect(root.querySelector('.toggle')).toBeNull();
        for (let i = SHOWN_STRANGERS; i < 40; i++) transport.event('message', 'Blocked', spam(i));
        await el.updateComplete;
        expect(root.querySelectorAll('.row')).toHaveLength(SHOWN_STRANGERS);
        expect([...root.querySelectorAll('.row')].map((r) => r.getAttribute('data-jid'))).toEqual(['bot0@spam.example', 'bot1@spam.example', 'bot2@spam.example']);
        const toggle = root.querySelector<HTMLButtonElement>('.toggle')!;
        expect(toggle.textContent!.trim()).toBe('Show more');
        toggle.click();
        await el.updateComplete;
        expect(root.querySelectorAll('.row')).toHaveLength(40);
        expect(root.querySelector('.toggle')!.textContent!.trim()).toBe('Show fewer');
        root.querySelector<HTMLButtonElement>('.toggle')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('.row')).toHaveLength(SHOWN_STRANGERS);
        el.remove();
    });
});

const knock = (jid: string) => ({ acc: ACC, jid, type: 'subscribe', nick: '', status: '', preauth: false });

describe('SubscriptionRequests bounded (J3)', () => {
    it('keeps at most MAX_REQUESTS per account, the oldest question going first', async () => {
        const { transport, store } = await setup();
        const requests = subscriptionRequests(store);
        for (let i = 0; i < MAX_REQUESTS + 10; i++) transport.event('roster', 'Subscribe', knock(`k${i}@spam.example`));
        const rows = requests.rows(ACC);
        expect(rows).toHaveLength(MAX_REQUESTS);
        expect(rows[0]!.jid).toBe('k10@spam.example');
        expect(rows.at(-1)!.jid).toBe(`k${MAX_REQUESTS + 9}@spam.example`);
        expect(requests.pending(ACC, 'k9@spam.example')).toBe(false);
        expect(requests.pending(ACC, 'k10@spam.example')).toBe(true);
        // Asked again: in its place, nobody dropped.
        transport.event('roster', 'Subscribe', { ...knock('k10@spam.example'), nick: 'again' });
        expect(requests.rows(ACC)).toHaveLength(MAX_REQUESTS);
        expect(requests.rows(ACC)[0]).toMatchObject({ jid: 'k10@spam.example', nick: 'again' });
        // The same array until a change (app-shell's memo).
        expect(requests.rows(ACC)).toBe(requests.rows(ACC));
        requests.decline(ACC, 'k10@spam.example');
        expect(requests.rows(ACC)).toHaveLength(MAX_REQUESTS - 1);
        expect(requests.pending(ACC, 'k10@spam.example')).toBe(false);
    });

    it('a vCard name arriving for an asker already forgotten changes nothing', async () => {
        const { transport, store } = await setup();
        const requests = subscriptionRequests(store);
        transport.event('roster', 'Subscribe', knock('gone@x'));
        transport.event('roster', 'Subscribe', { ...knock('gone@x'), type: 'unsubscribe' });
        let told = 0;
        requests.subscribe(() => told++);
        transport.answer('vcard', 'fetch', { fn: 'Gone' });
        await flush();
        expect(told).toBe(0);
        expect(requests.rows(ACC)).toEqual([]);
    });
});

/**
 * The reference: each new row inserted one at a time, as withRequestRows
 * did before J3, against the list as it came; the empty chats a request
 * lists take its time afterwards.
 */
function oneByOne(chats: ChatEntry[], acc: string, asking: readonly SubscriptionRequest[], accepted: readonly SubscriptionRequest[]): ChatEntry[] {
    let out = chats;
    const patches: Array<[ChatEntry, ChatEntry]> = [];
    for (const r of [...asking, ...accepted]) {
        const at = out.findIndex((c) => sameChat(c, acc, r.jid));
        if (at >= 0) {
            const c = out[at]!;
            const was = patches.find(([from]) => from === c);
            const now = was ? was[1] : c;
            if (!isListed(now)) {
                const to = { ...now, last_activity: now.last_activity || r.at, closed: false };
                if (was) was[1] = to;
                else patches.push([c, to]);
            }
            continue;
        }
        const row = chat({ acc, jid: r.jid, name: r.name, last_activity: r.at, approved: false });
        const before = out.findIndex((c) => (c.acc || acc) === acc && c.last_activity < r.at);
        out = before < 0 ? [...out, row] : [...out.slice(0, before), row, ...out.slice(before)];
    }
    for (const [from, to] of patches) out = out.with(out.indexOf(from), to);
    return out;
}

function chat(over: Partial<ChatEntry>): ChatEntry {
    return {
        acc: ACC,
        jid: 'x@x',
        name: '',
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        source: 'free',
        pinned: 0,
        ...over,
    };
}

describe('withRequestRows in one pass (J3)', () => {
    it('puts every row where inserting them one by one did, on random lists', () => {
        let seed = 7;
        const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
        for (let round = 0; round < 300; round++) {
            const chats: ChatEntry[] = [];
            const n = rnd(12);
            for (let i = 0; i < n; i++) {
                chats.push(
                    chat({
                        acc: [ACC, '', 'other@x'][rnd(3)]!,
                        jid: `j${rnd(10)}@x`,
                        last_activity: rnd(4) === 0 ? 0 : rnd(50),
                        closed: rnd(4) === 0,
                        pinned: rnd(5) === 0 ? 1 : 0,
                    }),
                );
            }
            // Newest first, as the backend sends them, pinned ones on top.
            chats.sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0) || b.last_activity - a.last_activity);
            const req = (jid: string): SubscriptionRequest => ({ jid, nick: '', status: '', name: jid, at: rnd(50) });
            const asking = [...new Set(Array.from({ length: rnd(8) }, () => `j${rnd(14)}@x`))].map(req);
            const accepted = Array.from({ length: rnd(3) }, () => req(`a${rnd(4)}@x`)).filter((r, i, all) => all.findIndex((x) => x.jid === r.jid) === i);
            const want = oneByOne(chats, ACC, asking, accepted);
            const got = withRequestRows(chats, ACC, asking, accepted);
            expect(got).toEqual(want);
            if (want === chats) expect(got).toBe(chats);
        }
    });

    it('stays quick with a flood of requests over a long list', () => {
        const chats = Array.from({ length: 5000 }, (_, i) => chat({ jid: `c${i}@x`, last_activity: 100_000 - i * 10 }));
        const asking = Array.from({ length: MAX_REQUESTS }, (_, i) => ({ jid: `r${i}@x`, nick: '', status: '', name: '', at: 100_000 - i * 37 }));
        const t0 = performance.now();
        const out = withRequestRows(chats, ACC, asking);
        expect(performance.now() - t0).toBeLessThan(200);
        expect(out).toHaveLength(5000 + MAX_REQUESTS);
    });
});

describe('Avatars bytes cache bounded (J4)', () => {
    // Base64 PNG magic followed by filler: each data URL a little over 1000 characters.
    const big = (c: string) => `iVBOR${c.repeat(1000)}`;

    async function avatars(cacheChars: number) {
        const { transport, backend } = await fakeBackend();
        return { transport, avatars: new Avatars(backend, new TackyApi(backend), cacheChars) };
    }

    async function picture(transport: Awaited<ReturnType<typeof fakeBackend>>['transport'], jid: string, hash: string, b64: string) {
        transport.event('avatar', 'Update', { acc: 'a@x', jid, hash });
        transport.answer('avatar', 'data', b64);
        await flush();
    }

    it('forgets the least recently drawn picture past the bound, and fetches it again when drawn', async () => {
        const { transport, avatars: a } = await avatars(2500);
        await picture(transport, 'b@x', 'hb', big('B'));
        await picture(transport, 'c@x', 'hc', big('C'));
        // b drawn after c arrived: c is now the least recently drawn.
        expect(a.src('a@x', 'b@x')).toContain('BBBB');
        await picture(transport, 'd@x', 'hd', big('D'));
        expect(a.src('a@x', 'b@x')).toContain('BBBB');
        expect(a.src('a@x', 'd@x')).toContain('DDDD');
        const before = transport.calls('avatar', 'data').length;
        expect(a.src('a@x', 'c@x')).toBe('');
        // Asked again once, not at every draw while it is on its way.
        expect(transport.calls('avatar', 'data')).toHaveLength(before + 1);
        expect(transport.calls('avatar', 'data').at(-1)![0]).toEqual({ acc: 'a@x', hash: 'hc' });
        a.src('a@x', 'c@x');
        expect(transport.calls('avatar', 'data')).toHaveLength(before + 1);
        transport.answer('avatar', 'data', big('C'));
        await flush();
        expect(a.src('a@x', 'c@x')).toContain('CCCC');
    });

    it('keeps the newest picture even alone over the bound, and never asks again for a failed fetch', async () => {
        const { transport, avatars: a } = await avatars(500);
        await picture(transport, 'b@x', 'hb', big('B'));
        expect(a.src('a@x', 'b@x')).toContain('BBBB');
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'c@x', hash: 'hc' });
        transport.fail('avatar', 'data', 'gone');
        await flush();
        const before = transport.calls('avatar', 'data').length;
        for (let i = 0; i < 5; i++) expect(a.src('a@x', 'c@x')).toBe('');
        expect(transport.calls('avatar', 'data')).toHaveLength(before);
    });

    it('holds the bound over a long scroll through thousands of pictures', async () => {
        const { transport, avatars: a } = await avatars(50_000);
        for (let i = 0; i < 300; i++) await picture(transport, `p${i}@x`, `h${i}`, big(String.fromCharCode(65 + (i % 26))));
        // The last ones in are there, the first are not, and no more than the bound holds.
        expect(a.src('a@x', 'p299@x')).not.toBe('');
        expect(a.src('a@x', 'p0@x')).toBe('');
        let hits = 0;
        for (let i = 0; i < 300; i++) if (a.src('a@x', `p${i}@x`)) hits++;
        expect(hits).toBeGreaterThan(40);
        expect(hits).toBeLessThanOrEqual(Math.floor(50_000 / big('A').length) + 1);
    });
});
