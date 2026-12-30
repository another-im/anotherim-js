// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { Backend, BackendError } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { clearRefusal, modeMismatch } from '../src/protocol/mux.js';
import { CLEAR_NS } from '../src/protocol/requires.js';
import { MEGOLM_NS } from '../src/protocol/megolm.js';
import { mux } from '../src/state/mux.js';
import { megolmChannels } from '../src/state/megolm-channels.js';
import '../src/views/features.js';
import type { AimMuxChannelNew } from '../src/views/mux.js';
import { waitUntil } from './timing.js';

/*
 * A text channel of a space made without encryption (libtacky 1.5,
 * `mux create_channel -encryption none`, mux-0 §6.3): the Encryption switch
 * of New channel, on every time, there only where the service makes such
 * channels, and never a word that leaves a wrong belief about what was made.
 */

const ACC = 'ann@another.im';
const LINE = "The server and everyone let in can read it. Can't be changed later.";
const JID = 'another.news@mux.another.im';

async function world(o: { on?: boolean; megolm?: boolean } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => store.state.chats.length > 0);
    backend.notify('mock', 'mux_room', {});
    await waitUntil(() => store.state.chats.some((c) => c.mux_room));
    backend.notify('mock', 'clearChannels', { on: o.on ?? true });
    if (o.megolm) backend.notify('mock', 'megolmMode', { mode: true, device: true });
    const sent: Array<Record<string, unknown>> = [];
    const request = backend.request.bind(backend);
    backend.request = ((module: string, method: string, args: Record<string, unknown> = {}) => {
        if (module === 'mux' && method === 'create_channel') sent.push(args);
        return request(module, method, args as never);
    }) as typeof backend.request;
    await waitUntil(() => megolmChannels(store).clearOffered(ACC, MUX_ROOM) !== undefined);
    if (o.megolm) await waitUntil(() => megolmChannels(store).modeOffered(ACC, MUX_ROOM) === true);
    return { backend, store, sent };
}

async function sheet(store: Store) {
    const el = document.createElement('aim-mux-channel-new') as AimMuxChannelNew;
    let closed = 0;
    Object.assign(el, { store, acc: ACC, jid: MUX_ROOM, close: () => closed++ });
    document.body.append(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const name = root.querySelector<HTMLInputElement>('input.name')!;
    name.value = 'News';
    name.dispatchEvent(new Event('input'));
    await el.updateComplete;
    return {
        root,
        toggle: () => root.querySelector<HTMLInputElement>('label.encryption input[role=switch]'),
        line: () => root.querySelector('.fixed.clear')?.textContent!.trim() ?? '',
        press: async (sel: string) => {
            root.querySelector<HTMLInputElement>(sel)!.click();
            await el.updateComplete;
        },
        create: () => void root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true })),
        closed: () => closed,
    };
}

const SWITCH = 'label.encryption input';
const VOICE = 'input[name=kind][value=voice]';
const TEXT = 'input[name=kind][value=text]';

describe('a new channel without encryption', () => {
    it('is encrypted unless the switch is turned off, and then nothing about it is sent', async () => {
        const { store, sent } = await world();
        const s = await sheet(store);
        expect(s.toggle()!.checked).toBe(true);
        expect(s.root.querySelector('label.encryption')!.textContent!.trim()).toBe('Encryption');
        expect(s.line()).toBe('');
        s.create();
        await waitUntil(() => s.closed() === 1);
        expect(sent).toHaveLength(1);
        expect(sent[0]).not.toHaveProperty('encryption');
        expect(sent[0]).not.toHaveProperty('requires');
    });

    it('says what turning it off means, sends encryption none alone, and opens as unencrypted; the next channel starts encrypted', async () => {
        const { store, sent } = await world();
        const s = await sheet(store);
        await s.press(SWITCH);
        expect(s.line()).toBe(LINE);
        s.create();
        await waitUntil(() => s.closed() === 1);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ slug: 'news', kind: 'text', encryption: 'none' });
        expect(sent[0]).not.toHaveProperty('requires');
        expect(mux(store).channel(ACC, MUX_ROOM, JID)).toMatchObject({ encryption: 'none', requires: [CLEAR_NS] });
        await waitUntil(() => store.state.chats.some((c) => c.jid === JID));
        expect(store.state.chats.find((c) => c.jid === JID)!.mux_encryption).toBe('none');
        const next = await sheet(store);
        expect(next.toggle()!.checked).toBe(true);
        expect(next.line()).toBe('');
    });

    it('is not offered where the service does not say it makes them', async () => {
        const { store } = await world({ on: false });
        expect((await sheet(store)).toggle()).toBeNull();
    });

    it('is not offered for a voice channel, and picking one turns encryption on again', async () => {
        const { store, sent } = await world();
        const s = await sheet(store);
        await s.press(SWITCH);
        await s.press(VOICE);
        expect(s.toggle()).toBeNull();
        expect(s.line()).toBe('');
        await s.press(TEXT);
        expect(s.toggle()!.checked).toBe(true);
        await s.press(VOICE);
        s.create();
        await waitUntil(() => s.closed() === 1);
        expect(sent[0]).toMatchObject({ kind: 'voice' });
        expect(sent[0]).not.toHaveProperty('encryption');
    });

    it('is not offered beside Megolm, whose pick waits while encryption is off', async () => {
        const { store, sent } = await world({ megolm: true });
        const s = await sheet(store);
        await s.press(SWITCH);
        expect([...s.root.querySelectorAll<HTMLInputElement>('input[name=mode]')].map((i) => i.disabled)).toEqual([true, true]);
        await s.press(SWITCH);
        await s.press('input[name=mode][value=megolm]');
        expect(s.toggle()).toBeNull();
        s.create();
        await waitUntil(() => s.closed() === 1);
        expect(sent[0]).toMatchObject({ requires: [MEGOLM_NS] });
        expect(sent[0]).not.toHaveProperty('encryption');
    });

    it.each([
        ['bad-request', 'This server has no unencrypted channels', ''],
        ['conflict', '', 'This address is taken'],
        ['forbidden', 'Not allowed (Нельзя)', ''],
    ])("reads a refusal by its condition, in whatever language the service words it: %s", async (condition, error, slug) => {
        const { backend, store } = await world();
        const s = await sheet(store);
        await s.press(SWITCH);
        const real = backend.request.bind(backend);
        vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: never) =>
            n === 'create_channel' ? Promise.reject(new BackendError(m, n, 'Нельзя', '', condition, 'cancel')) : real(m, n, a)) as typeof backend.request);
        s.create();
        await waitUntil(() => !!s.root.querySelector('p.error, .field-error'));
        expect(s.root.querySelector('p.error')?.textContent ?? '').toBe(error);
        expect(s.root.querySelector('.field-error')?.textContent ?? '').toBe(slug);
        expect(s.closed()).toBe(0);
    });

    it("says a service's refusal in our words, makes nothing instead and keeps the choice", async () => {
        const { backend, store, sent } = await world();
        const s = await sheet(store);
        await s.press(SWITCH);
        // The operator turned them off since the service was asked.
        backend.notify('mock', 'clearChannels', { on: false });
        s.create();
        await waitUntil(() => !!s.root.querySelector('p.error'));
        expect(s.root.querySelector('p.error')!.textContent).toBe('This server has no unencrypted channels');
        expect(s.closed()).toBe(0);
        expect(sent).toHaveLength(1);
        expect(s.toggle()!.checked).toBe(false);
        expect(mux(store).channel(ACC, MUX_ROOM, JID)).toBeFalsy();
    });

    for (const [makes, words] of [
        ['omemo', 'The channel was made, but it is encrypted.'],
        ['megolm', 'The channel was made, but it is encrypted.'],
        ['unknown', "The channel was made, but the server didn't say whether it is encrypted."],
    ] as const) {
        it(`says what the channel is when the service made another (${makes}), with nothing left to press but Close`, async () => {
            const { backend, store } = await world();
            const s = await sheet(store);
            await s.press(SWITCH);
            backend.notify('mock', 'clearChannels', { on: true, makes });
            s.create();
            await waitUntil(() => !!s.root.querySelector('.made'));
            expect(s.root.querySelector('.made')!.textContent).toBe(words);
            expect(s.root.querySelector('form')).toBeNull();
            expect(s.line()).toBe('');
            const buttons = [...s.root.querySelectorAll('button')];
            expect(buttons.map((b) => b.textContent!.trim())).toEqual(['Close']);
            // The channel exists: it is in the room's list.
            expect(mux(store).channel(ACC, MUX_ROOM, JID)).toBeTruthy();
            buttons[0]!.click();
            expect(s.closed()).toBe(1);
        });
    }

    it("reads libtacky's words", () => {
        expect(modeMismatch(`mode_mismatch\n${JID}\nomemo`)).toEqual({ jid: JID, encryption: 'omemo' });
        expect(modeMismatch('mode_mismatch\n\nunknown')).toEqual({ jid: '', encryption: 'unknown' });
        expect(modeMismatch('conflict: that address is taken')).toBeNull();
        for (const w of [
            'This service makes no unencrypted channels',
            'Only a text channel can be unencrypted',
            'mux create_channel: only a text channel goes without encryption',
            'mux create_channel: an unencrypted channel has no other requirement',
        ])
            expect(clearRefusal(w)).toBe(true);
        expect(clearRefusal("We may not manage this room's channels")).toBe(false);
    });
});

describe('the maker of a channel is in it at once', () => {
    it.each([{ clear: true }, { clear: false }])('its bookmark goes out before the list is read again (clear: $clear)', async ({ clear }) => {
        const { backend, store } = await world();
        const order: string[] = [];
        const { request, notify } = { request: backend.request.bind(backend), notify: backend.notify.bind(backend) };
        const seen = (m: string, n: string, a: Record<string, unknown> = {}) => {
            if ((m === 'mux' && (n === 'create_channel' || n === 'channels')) || (m === 'bookmarks' && n === 'item')) order.push(n === 'item' ? `item ${String(a.jid)} ${String(a.autojoin)}` : n);
        };
        backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => (seen(m, n, a), request(m, n, a as never))) as typeof backend.request;
        backend.notify = ((m: string, n: string, a: Record<string, unknown> = {}) => (seen(m, n, a), notify(m, n, a as never))) as typeof backend.notify;
        await mux(store).createChannel(ACC, MUX_ROOM, { name: 'News', clear });
        const at = order.indexOf('create_channel');
        expect(order.slice(at, at + 2)).toEqual(['create_channel', `item ${JID} 1`]);
        expect(order.filter((x) => x.startsWith('item'))).toHaveLength(1);
        expect(order.slice(at + 2)).toContain('channels');
        await backend.stop();
    });
});
