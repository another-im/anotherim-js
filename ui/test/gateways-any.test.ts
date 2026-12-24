// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { chatActions, USERNAME_ASK_MS } from '../src/state/chat-actions.js';
import { AddressResolver, asksNames, gateways, resolutionText } from '../src/state/gateways.js';
import { Store } from '../src/state/store.js';
import '../src/views/add-contact-sheet.js';
import '../src/views/chat-picker.js';
import { standing } from '../src/views/sheets/disco-browser.js';
import { fakeBackend } from './fake-transport.js';

/*
 * A gateway's abilities are told by what it announces, never by its network:
 * three that translate (jabber:iq:gateway) and take differently shaped
 * addresses, each alone and all together. A Telegram one (@name, a number),
 * linked by registering; a Matrix one (@user:server), likewise; a Delta Chat
 * one (name@host, which looks like a JID), which needs no linking and has no
 * presence to show.
 */

const ACC = 'ann@another.im';
const GW = 'jabber:iq:gateway';
const REG = 'jabber:iq:register';
const CMD = 'http://jabber.org/protocol/commands';
const service = (jid: string, type: string, name: string, features: string[]) => ({ jid, name, category: 'gateway', type, features, identities: [{ category: 'gateway', type, name }] });

interface Net {
    name: string;
    service: ReturnType<typeof service>;
    prompt: string;
    show: string;
    /** What it makes of a text: an address, or null for its refusal. */
    of: (text: string) => string | null;
    typed: string;
    jid: string;
}
const TG: Net = {
    name: 'Telegram',
    service: service('tg.x', 'telegram', 'Telegram', [GW, REG, CMD]),
    prompt: '@username or phone',
    show: '',
    of: (s) => (/^@lapacho$/.test(s) ? '100200300@tg.x' : null),
    typed: '@lapacho',
    jid: '100200300@tg.x',
};
const MX: Net = {
    name: 'Matrix',
    service: service('mx.x', 'matrix', 'Matrix', [GW, REG]),
    prompt: 'Matrix ID',
    show: '',
    of: (s) => {
        const m = /^@([^:]+):(.+)$/.exec(s);
        return m ? `${m[1]}%${m[2]}@mx.x` : null;
    },
    typed: '@riho:matrix.org',
    jid: 'riho%matrix.org@mx.x',
};
const DC: Net = {
    name: 'Delta Chat',
    service: service('delta.x', 'smtp', 'Delta Chat', [GW, CMD]),
    prompt: 'Address',
    show: 'offline',
    of: (s) => (/^[^@\s]+@[^@\s]+$/.test(s) ? `${s.replace('@', '\\40')}@delta.x` : null),
    typed: 'juniper@mail.example',
    jid: 'juniper\\40mail.example@delta.x',
};
const ALL = [TG, MX, DC];

async function rig(nets: Net[], linked = true) {
    const { transport, backend } = await fakeBackend();
    const net = (jid: unknown) => nets.find((n) => n.service.jid === jid)!;
    transport.auto.set('search.services', () => nets.map((n) => n.service) as unknown as JsonValue);
    transport.auto.set('presence.get', (a) => ({ show: linked ? (net(a.jid)?.show ?? '') : 'offline', status: '', priority: 0, idle_since: 0, client: {} }));
    transport.auto.set('gateway.registration', () => ({ registered: linked }) as unknown as JsonValue);
    transport.auto.set('gateway.prompt', (a) => ({ desc: '', prompt: net(a.jid).prompt }));
    transport.auto.set('gateway.resolve', (a) => ({ kind: 'unknown', jid: '', gateway: '', label: a.address!, ok: 0, error: 'not-an-address' }));
    const store = new Store(backend);
    gateways(store).apply(ACC, nets.map((n) => n.service) as never);
    await vi.advanceTimersByTimeAsync(0);
    /** Answer every translate asked of these networks and not answered yet. */
    const done = new Set<number>();
    const answer = async (...which: Net[]) => {
        for (const [a, token] of transport.calls('gateway', 'translate')) {
            const n = which.find((w) => w.service.jid === a.jid);
            if (!n || done.has(token!)) continue;
            done.add(token!);
            const jid = n.of(String(a.address));
            transport.deliver(jid ? ['result', token!, jid] : ['error', token!, `${n.name} knows nobody by that`]);
        }
        await vi.advanceTimersByTimeAsync(0);
    };
    const asked = () => transport.calls('gateway', 'translate').map(([a]) => [a.jid, a.address]);
    return { transport, store, answer, asked };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

async function sheet(nets: Net[], linked = true) {
    const r = await rig(nets, linked);
    const el = document.createElement('aim-add-contact-sheet');
    el.store = r.store;
    el.acc = ACC;
    document.body.appendChild(el);
    const draw = async () => {
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
    };
    await draw();
    const root = el.shadowRoot!;
    const type = async (text: string) => {
        const input = root.querySelector<HTMLInputElement>('#add-text')!;
        input.value = text;
        input.dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(600);
        await el.updateComplete;
    };
    const rows = () => [...root.querySelectorAll<HTMLElement>('.hit')].map((h) => [h.dataset.kind, h.dataset.jid ?? '', h.querySelector('.l2')?.textContent ?? '']);
    const answer = async (...n: Net[]) => {
        await r.answer(...n);
        await draw();
    };
    return { ...r, el, root, type, rows, answer, reach: () => root.querySelector('.reach')!.textContent!.trim() };
}

describe('Add contact asks every linked gateway that translates', () => {
    it.each(ALL)('$name alone: named with its own prompt, asked for the text as typed, its answer added under what was typed', async (n) => {
        const { transport, store, root, type, answer, asked, reach, rows } = await sheet([n]);
        expect(reach()).toBe(`another.im address · ${n.name}: ${n.prompt}`);
        await type(n.typed);
        expect(asked()).toEqual([[n.service.jid, n.typed]]);
        await answer(n);
        const row = rows().find((r) => r[1] === n.jid)!;
        expect(row[0]).toBe(n.service.type);
        expect(row[2]).toContain(`${n.name} · `);
        vi.spyOn(store, 'openChat').mockResolvedValue();
        [...root.querySelectorAll<HTMLElement>('.hit')].find((h) => h.dataset.jid === n.jid)!.querySelector<HTMLButtonElement>('.add')!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(transport.calls('roster', 'add').map(([a]) => [a.jid, a.name])).toEqual([[n.jid, n.typed]]);
    });

    it('all together: each is asked whatever the shape, and only the answers stand', async () => {
        const { type, answer, asked, rows, reach } = await sheet(ALL);
        expect(reach()).toBe('another.im address · Telegram: @username or phone · Matrix: Matrix ID · Delta Chat: Address');
        for (const n of ALL) {
            const before = asked().length;
            await type(n.typed);
            expect(asked().slice(before)).toEqual(ALL.map((g) => [g.service.jid, n.typed]));
            await answer(...ALL);
            const kinds = rows().map((r) => r[1]);
            expect(kinds).toEqual(n === DC ? ['juniper@mail.example', DC.jid] : [n.jid]);
        }
    });

    it('a slow or refusing one holds nothing up, and one address two ways is one row', async () => {
        const echo: Net = { ...DC, name: 'Post', service: service('post.x', 'smtp', 'Post', [GW]), of: () => TG.jid };
        const { type, answer, rows } = await sheet([TG, MX, echo]);
        await type(TG.typed);
        expect(rows().map((r) => r[2])).toEqual(['Telegram · Looking up…', 'Matrix · Looking up…', 'Post · Looking up…']);
        await answer(MX);
        expect(rows()[1]![2]).toBe('Matrix · Matrix knows nobody by that');
        await answer(TG);
        expect(rows().map((r) => r[1])).toEqual([TG.jid]);
        await answer(echo);
        expect(rows().map((r) => r[1])).toEqual([TG.jid]);
    });

    it('a plain address stays first, and Enter adds it, the mail contact beside it', async () => {
        const { transport, store, root, type, answer } = await sheet(ALL);
        await type(DC.typed);
        await answer(...ALL);
        vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.advanceTimersByTimeAsync(0);
        expect(transport.calls('roster', 'add').map(([a]) => [a.jid, a.name])).toEqual([['juniper@mail.example', undefined]]);
    });

    it('names no contact after a number', async () => {
        const phone: Net = { ...TG, of: (s) => (/^\d+$/.test(s) ? `${s}@tg.x` : null) };
        const { transport, store, root, type, answer } = await sheet([phone]);
        await type('100200300');
        await answer(phone);
        vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.hit .add')!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(transport.calls('roster', 'add').map(([a]) => [a.jid, a.name])).toEqual([['100200300@tg.x', undefined]]);
    });

    it('says which to link for an @name nothing reached; one that needs no linking is asked all the same', async () => {
        const { root, type, answer, asked, reach } = await sheet(ALL, false);
        expect(reach()).toBe('another.im address · Delta Chat: Address');
        await type('@riho:matrix.org');
        await answer(...ALL);
        expect(asked()).toEqual([['delta.x', '@riho:matrix.org']]);
        expect(root.querySelector('.unlinked')!.textContent).toContain('Link Telegram, Matrix under Service discovery to add its contacts.');
        await type('juniper@mail.example');
        expect(root.querySelector('.unlinked')).toBeNull();
    });
});

describe("New chat's address field", () => {
    it.each(ALL)('$name alone: the address it gives, named by its network', async (n) => {
        const { store, answer, asked } = await rig([n]);
        const r = new AddressResolver(store, ACC);
        r.set(n.typed);
        await vi.advanceTimersByTimeAsync(800);
        expect(asked()).toEqual([[n.service.jid, n.typed]]);
        await answer(n);
        expect(r.state.busy).toBe(false);
        expect(r.state.answers.map((a) => a.jid)).toEqual([n.jid]);
        expect(resolutionText(r.state.answers[0]!)).toBe(`${n.typed} on ${n.name} via ${n.service.jid}`);
        // A mail address is a plain one first.
        expect(r.ready()!.jid).toBe(n === DC ? 'juniper@mail.example' : n.jid);
        r.dispose();
    });

    it('all together: the first address starts the chat, none waited for; refused by all, each says why', async () => {
        const { store, answer } = await rig(ALL);
        const r = new AddressResolver(store, ACC);
        r.set(MX.typed);
        const p = r.resolve();
        await answer(MX);
        expect((await p)!.jid).toBe(MX.jid);
        await answer(TG, DC);
        expect(r.ready()!.jid).toBe(MX.jid);
        r.set('@nobody');
        const q = r.resolve();
        await answer(...ALL);
        expect(resolutionText(await q)).toBe('Telegram: Telegram knows nobody by that · Matrix: Matrix knows nobody by that · Delta Chat: Delta Chat knows nobody by that');
        r.dispose();
    });

    it('sends the gateways what is shaped like an address, never words of a search', async () => {
        const { store, asked } = await rig(ALL);
        const r = new AddressResolver(store, ACC);
        for (const text of ['mira', 'mira k', '1234', 'mail.example']) {
            r.set(text);
            await vi.advanceTimersByTimeAsync(800);
        }
        expect(asked()).toEqual([]);
        r.set('+372 5550');
        await vi.advanceTimersByTimeAsync(800);
        expect(asked()).toEqual(ALL.map((g) => [g.service.jid, '+372 5550']));
        r.dispose();
    });

    it('lists a gateway’s address beside the plain one, and starts the one picked', async () => {
        const { transport, store, answer } = await rig(ALL);
        const el = document.createElement('aim-chat-picker');
        el.mode = 'new-chat';
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const type = async (text: string) => {
            const input = root.querySelector<HTMLInputElement>('#new-chat-jid')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            await vi.advanceTimersByTimeAsync(800);
            await answer(...ALL);
            await el.updateComplete;
        };
        const rows = () => [...root.querySelectorAll<HTMLElement>('.picker-address')];
        await type(DC.typed);
        expect(rows().map((x) => [x.dataset.jid, x.getAttribute('aria-pressed')])).toEqual([
            ['juniper@mail.example', 'true'],
            [DC.jid, 'false'],
        ]);
        expect(rows()[1]!.textContent).toContain('on Delta Chat via delta.x');
        vi.spyOn(store, 'openChat').mockResolvedValue();
        rows()[1]!.click();
        await el.updateComplete;
        expect(rows().map((x) => x.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
        root.querySelector<HTMLButtonElement>('.picker-action')!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(transport.calls('roster', 'add').map(([a]) => a.jid)).toEqual([DC.jid]);
    });
});

describe("the chat list's search", () => {
    it('asks each linked gateway for text that starts with @, once, and nobody for anything else', async () => {
        const { store, answer, asked } = await rig(ALL);
        store.state.activeAccount = ACC;
        const a = chatActions(store);
        for (const [text, n] of [[TG.typed, TG], [MX.typed, MX]] as const) {
            const before = asked().length;
            a.setFilter(text);
            await vi.advanceTimersByTimeAsync(USERNAME_ASK_MS);
            expect(asked().slice(before)).toEqual(ALL.map((g) => [g.service.jid, text]));
            await answer(...ALL);
            expect(a.usernameOf(n.jid)).toBe(text);
        }
        const count = asked().length;
        for (const text of ['juniper', DC.typed, '100200300', 'lapacho']) {
            a.setFilter(text);
            await vi.advanceTimersByTimeAsync(USERNAME_ASK_MS);
        }
        expect(asked()).toHaveLength(count);
    });
});

describe('a gateway that does not register', () => {
    it('is to be linked only where its command list has the link command, and nothing is said until that is read', async () => {
        const { transport, store, asked } = await rig([DC]);
        const g = () => gateways(store).find(ACC, 'delta.x')!;
        const lists = () => transport.calls('adhoc', 'list').map(([a]) => a.jid);
        expect(lists()).toEqual(['delta.x']);
        expect(standing(g())).toBe('server');
        // Delta Chat's commands: no linking.
        transport.answer('adhoc', 'list', [{ node: 'status', name: 'Status' }]);
        await vi.advanceTimersByTimeAsync(0);
        expect(standing(g())).toBe('server');
        expect(asksNames(g())).toBe(true);
        // An old gateway, linked by its command alone: read again as its presence moves.
        transport.event('presence', 'Changed', { acc: ACC, jid: 'delta.x' });
        transport.answer('adhoc', 'list', [{ node: 'register', name: 'Link' }]);
        await vi.advanceTimersByTimeAsync(0);
        expect(standing(g())).toBe('unlinked');
        expect(asksNames(g())).toBe(false);
        // Linked: it has a presence, and the command that unlinks it.
        transport.auto.set('presence.get', () => ({ show: '', status: '', priority: 0, idle_since: 0, client: {} }));
        transport.event('presence', 'Changed', { acc: ACC, jid: 'delta.x' });
        transport.answer('adhoc', 'list', [{ node: 'unregister', name: 'Unlink' }]);
        await vi.advanceTimersByTimeAsync(0);
        expect(standing(g())).toBe('linked');
        expect(asked()).toEqual([]);
    });
});

describe('asksNames', () => {
    it('goes by what is announced: the lookup, and the registration where there is one', () => {
        const g = { ...DC.service, kind: 'smtp', commands: true, registers: false, show: 'offline', status: '' };
        expect(asksNames(g)).toBe(true);
        expect(asksNames({ ...g, features: [CMD] })).toBe(false);
        expect(asksNames({ ...g, registers: true })).toBe(false);
        expect(asksNames({ ...g, registers: true, show: '', registered: false })).toBe(false);
        expect(asksNames({ ...g, registers: true, show: '', registered: true })).toBe(true);
    });
});
