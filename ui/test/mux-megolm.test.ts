// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'lit';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { MEGOLM_CHANNEL, MEGOLM_ELSEWHERE, MEGOLM_ROOM_JID } from '../src/protocol/mock/mux-megolm.js';
import { MM_ELSEWHERE, MM_NS, channelOfRow, matrixServerOf, missingMegolm, mxidInput, requiresMegolm, validMxid } from '../src/protocol/mux-megolm.js';
import { nestRooms, roomWorkspaceRows, type MuxChannel } from '../src/protocol/mux.js';
import { megolmChannels } from '../src/state/megolm-channels.js';
import { mlsChannels, needsAppText } from '../src/state/mls-channels.js';
import { mux } from '../src/state/mux.js';
import { muxNotifyEntry } from '../src/views/mux-notify.js';
import { menuItems } from '../src/views/menus.js';
import { channelGlyph } from '../src/views/mls-channel.js';
import '../src/views/features.js';
import '../src/views/mux-lobby.js';
import type { AimMuxChannelNew, AimMuxRoom } from '../src/views/mux.js';
import type { AimMuxMegolmGuests } from '../src/views/mux-megolm.js';
import type { AimMuxLobby } from '../src/views/mux-lobby.js';
import { waitUntil } from './timing.js';

/*
 * Megolm channels of MUX rooms (https://ns.another.im/mux-megolm/0, the MG
 * design §3.4): a channel that is a Matrix room on the account's gateway,
 * its chat that room's (libtacky's matrix module), its row under the MUX
 * room; the encryption picker, "needs Matrix encryption", the Matrix
 * guests -- against the mock (mock/mux-megolm.ts).
 */

const ACC = 'ann@another.im';
const M = MEGOLM_ROOM_JID.toLowerCase();

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

async function world(megolm: Record<string, boolean> | null = { gateway: true, device: true, channel: true }) {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    backend.notify('mock', 'mux_room', {});
    await waitUntil(() => store.state.chats.some((c) => c.mux_room));
    if (megolm) backend.notify('mock', 'megolm', megolm);
    await mux(store).refreshChannels(ACC, MUX_ROOM);
    if (megolm?.channel) await waitUntil(() => !!megolmChannels(store).rowOf(ACC, MEGOLM_CHANNEL));
    return { transport, backend, store };
}

function spy(transport: MockTransport): Array<[string, string, Record<string, unknown>]> {
    const asked: Array<[string, string, Record<string, unknown>]> = [];
    const send = transport.send.bind(transport);
    transport.send = (frame) => {
        const [module, method, args] = frame as unknown as [string, string, Record<string, unknown>];
        asked.push([module, method, args]);
        send(frame);
    };
    return asked;
}

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function row(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: true, autojoin: true, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

describe('the names of libtacky 1.3.0-rc7 (protocol/mux-megolm.ts)', () => {
    it('tells a Matrix ID, tidying user:server into @user:server', () => {
        expect(validMxid('@bob:matrix.org')).toBe(true);
        expect(validMxid('@bob:localhost:8448')).toBe(true);
        expect(validMxid('bob:matrix.org')).toBe(false);
        expect(validMxid('@bob')).toBe(false);
        expect(validMxid('@b ob:matrix.org')).toBe(false);
        expect(validMxid('bob@matrix.org')).toBe(false);
        expect(mxidInput(' bob:matrix.org ')).toBe('@bob:matrix.org');
        expect(mxidInput('@bob:matrix.org')).toBe('@bob:matrix.org');
    });

    it("reads the room's Matrix server from its gateway JID, and the channel a row stands for", () => {
        expect(matrixServerOf('#another.secure%another.im@matrix.another.im')).toBe('another.im');
        expect(matrixServerOf('!Ab%Example.org@matrix.another.im/bob')).toBe('example.org');
        expect(matrixServerOf('another.secure@mux.another.im')).toBe('');
        expect(channelOfRow({ jid: `${M}?join`, mux_channel: 'Another.Secure@mux.another.im' })).toBe(MEGOLM_CHANNEL);
        expect(channelOfRow({ jid: 'another.dev@mux.another.im?join' })).toBe('another.dev@mux.another.im');
        expect(requiresMegolm({ requires: [MM_NS] })).toBe(true);
        expect(requiresMegolm({ megolm: true })).toBe(true);
        expect(requiresMegolm({ requires: ['https://ns.another.im/mls/1'] })).toBe(false);
    });

    it('says what this device lacks: no Matrix device, or a room on another Matrix server; a row of its room settles it', () => {
        const c = { matrix_jid: MEGOLM_ROOM_JID };
        expect(missingMegolm(c, { device: true, server: 'another.im', have: false })).toEqual([]);
        expect(missingMegolm(c, { device: undefined, server: 'another.im', have: false })).toEqual([]);
        expect(missingMegolm(c, { device: false, server: 'another.im', have: false })).toEqual([MM_NS]);
        expect(missingMegolm(c, { device: true, server: 'example.org', have: false })).toEqual([MM_ELSEWHERE]);
        expect(missingMegolm({}, { device: true, server: 'another.im', have: false })).toEqual([MM_ELSEWHERE]);
        expect(missingMegolm({}, { device: false, server: 'another.im', have: true })).toEqual([]);
        expect(needsAppText([MM_NS])).toBe('Needs Matrix encryption.');
        expect(needsAppText([MM_ELSEWHERE])).toBe('Its Matrix room is on another server.');
    });
});

describe('the Matrix room under its MUX room in the list', () => {
    const channels: MuxChannel[] = [
        { jid: 'p@m', kind: 'text', name: 'general', position: 0 },
        { jid: 'p.sec@m', kind: 'text', name: 'secure', position: 5, requires: [MM_NS] },
        { jid: 'p.dev@m', kind: 'text', name: 'dev', position: 10 },
    ];
    const rows = () => [
        row({ jid: 'p@m', mux_room: 'p@m', last_activity: 10 }),
        row({ jid: 'p.dev@m', mux_room: 'p@m', last_activity: 20 }),
        row({ jid: '#p.sec%d@matrix.d', mux_room: 'p@m', mux_channel: 'p.sec@m', mux_megolm: true, unread: 3, last_activity: 30, last_message: { body: 'hi', timestamp: 30 } as unknown as ChatEntry['last_message'] }),
    ];
    const opts = (open: boolean) => ({ acc: () => ACC, listed: () => [], channels: () => channels, open: () => open, ghosts: true });

    it("takes the channel's place in the room's order, no ghost beside it, its unread rolled up and its channel named", () => {
        const folded = nestRooms(rows(), opts(false)) as Array<ChatEntry & { mux_place?: { head?: { from?: string } } }>;
        expect(folded).toHaveLength(1);
        expect(folded[0]).toMatchObject({ jid: 'p@m', unread: 3, mux_place: { head: { from: 'p.sec@m' } } });
        const open = nestRooms(rows(), opts(true)) as Array<{ jid: string; mux_ghost?: boolean }>;
        expect(open.map((x) => `${x.mux_ghost ? 'ghost ' : ''}${x.jid}`)).toEqual(['p@m', '#p.sec%d@matrix.d', 'p.dev@m']);
    });

    it("is one of the room's rows in its own workspace", () => {
        const out = roomWorkspaceRows(rows(), ACC, 'p@m', { acc: () => ACC, channels: () => channels }) as Array<{ jid: string; mux_ghost?: boolean }>;
        expect(out.map((x) => `${x.mux_ghost ? 'ghost ' : ''}${x.jid}`)).toEqual(['p@m', '#p.sec%d@matrix.d', 'p.dev@m']);
    });
});

describe('Megolm channels against the mock', () => {
    it('offers Matrix in the picker only where the service has the feature and this device a Matrix device', async () => {
        const { backend, store } = await world(null);
        const el = await mount<AimMuxChannelNew>('aim-mux-channel-new', { store, acc: ACC, jid: MUX_ROOM, close: () => undefined });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('input.mls') && megolmChannels(store).serviceHas(ACC, 'mux.another.im') === false;
        });
        expect(root.querySelector('input.megolm')).toBeNull();
        // The gateway on, but no Matrix device here (a build without tacky::olm): still none.
        backend.notify('mock', 'megolm', { gateway: true, device: false });
        await waitUntil(() => store.state.connState[ACC] === 'connected');
        // A fresh store reads the service and the device again.
        const s2 = new Store(backend);
        await s2.begin();
        await waitUntil(() => megolmChannels(s2).serviceHas(ACC, 'mux.another.im') === true && megolmChannels(s2).device(ACC) === false);
        expect(megolmChannels(s2).offered(ACC, MUX_ROOM)).toBe(false);
        backend.notify('mock', 'megolm', { device: true });
        const s3 = new Store(backend);
        await s3.begin();
        await waitUntil(() => megolmChannels(s3).offered(ACC, MUX_ROOM));
    });

    it('makes a Megolm channel when Matrix is picked: requires the feature, joins nothing itself, its Matrix room listed under the room', async () => {
        const { store, transport } = await world({ gateway: true, device: true });
        const el = await mount<AimMuxChannelNew>('aim-mux-channel-new', { store, acc: ACC, jid: MUX_ROOM, close: () => undefined });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('input.megolm');
        });
        expect([...root.querySelectorAll('fieldset.encryption label')].map((l) => l.textContent!.trim())).toEqual(['None', 'End-to-end encrypted (MLS)', 'End-to-end encrypted (Matrix)']);
        const name = root.querySelector<HTMLInputElement>('input.name')!;
        name.value = 'bridge';
        name.dispatchEvent(new Event('input'));
        const pick = root.querySelector<HTMLInputElement>('input.megolm')!;
        pick.checked = true;
        pick.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(root.querySelector('.megolm-hint')!.textContent).toBe('Matrix users can join too. History since joining.');
        const asked = spy(transport);
        root.querySelector<HTMLFormElement>('form')!.requestSubmit();
        const ch = 'another.bridge@mux.another.im';
        await waitUntil(() => !!megolmChannels(store).rowOf(ACC, ch));
        const made = asked.find(([mo, me]) => mo === 'mux' && me === 'create_channel')!;
        expect(made[2].requires).toEqual([MM_NS]);
        // libtacky joins the Matrix room: the app joins neither the channel nor the room as a MUC.
        expect(asked.filter(([mo, me]) => (mo === 'muc' && me === 'join') || (mo === 'mls' && me === 'channel_join'))).toEqual([]);
        const r = megolmChannels(store).rowOf(ACC, ch)!;
        expect(r).toMatchObject({ mux_room: MUX_ROOM, mux_megolm: true, mux_channel: ch });
        expect(requiresMegolm(mux(store).channel(ACC, MUX_ROOM, ch))).toBe(true);
    });

    it("opens the channel as its Matrix room's chat, and the room's row is not one of the group chats", async () => {
        const { store } = await world();
        await mux(store).openChannel(ACC, MEGOLM_CHANNEL);
        expect(store.state.openChat.replace(/\?join$/, '').toLowerCase()).toBe(M);
        const r = megolmChannels(store).rowOf(ACC, MEGOLM_CHANNEL)!;
        expect(r.matrix).toMatchObject({ encrypted: true });
        expect(muxNotifyEntry(ACC, r, store)).toBe(false);
        // The chat's header menu: the channel's Matrix guests.
        const labels = menuItems('chat-header', { acc: ACC, chat: r } as never, store).map((i) => i.label);
        expect(labels).toContain('Invite Matrix user…');
        expect(labels).toContain('Matrix guests…');
        // Its glyph is the padlock with the Matrix mark.
        const host = document.createElement('div');
        render(channelGlyph(store, ACC, r), host);
        expect(host.querySelector('[data-megolm]')!.getAttribute('aria-label')).toBe('Encrypted channel (Matrix)');
    });

    it('says "Needs Matrix encryption" without a Matrix device, and a room on another server, never opening either', async () => {
        const { backend, store, transport } = await world({ gateway: true, device: false, elsewhere: true });
        const m = mlsChannels(store);
        await waitUntil(() => megolmChannels(store).device(ACC) === false);
        const far = mux(store).channel(ACC, MUX_ROOM, MEGOLM_ELSEWHERE)!;
        expect(m.missing(ACC, far)).toEqual([MM_NS]);
        backend.notify('mock', 'megolm', { device: true });
        const s2 = new Store(backend);
        await s2.begin();
        await mux(s2).refreshChannels(ACC, MUX_ROOM);
        await waitUntil(() => megolmChannels(s2).device(ACC) === true);
        expect(mlsChannels(s2).missing(ACC, mux(s2).channel(ACC, MUX_ROOM, MEGOLM_ELSEWHERE)!)).toEqual([MM_ELSEWHERE]);
        const el = await mount<AimMuxRoom>('aim-mux-room', { store: s2, acc: ACC, jid: MUX_ROOM, close: () => undefined });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector(`li[data-jid="${MEGOLM_ELSEWHERE}"] .l2`);
        });
        const li = root.querySelector(`li[data-jid="${MEGOLM_ELSEWHERE}"]`)!;
        expect(li.querySelector('.l2')!.textContent).toBe('Its Matrix room is on another server.');
        expect(li.querySelector<HTMLButtonElement>('button.pick')!.disabled).toBe(true);
        expect(li.querySelector('[data-megolm]')).not.toBeNull();
        const asked = spy(transport);
        await mux(s2).openChannel(ACC, MEGOLM_ELSEWHERE);
        expect(asked.filter(([mo, me]) => mo === 'muc' && me === 'join')).toEqual([]);
        expect(s2.state.openChat).not.toBe(MEGOLM_ELSEWHERE);
    });

    it("lists the Matrix guests, invites by a checked Matrix ID and removes one after a yes", async () => {
        const { store, transport } = await world();
        const el = await mount<AimMuxMegolmGuests>('aim-mux-megolm-guests', { store, acc: ACC, room: MUX_ROOM, channel: MEGOLM_CHANNEL, close: () => undefined });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return root.querySelectorAll('li.guest').length === 2 && !!root.querySelector('input.mxid');
        });
        // The joined first, then the invited; the room's own members are not guests.
        expect([...root.querySelectorAll<HTMLElement>('li.guest')].map((l) => l.dataset.user)).toEqual(['@bob:matrix.org', '@carol:matrix.org']);
        expect(root.querySelector('li.guest[data-user="@carol:matrix.org"] .invited')!.textContent).toBe('Invited');
        const asked = spy(transport);
        const input = root.querySelector<HTMLInputElement>('input.mxid')!;
        input.value = 'dan@matrix.org';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLFormElement>('form')!.requestSubmit();
        await waitUntil(() => !!root.querySelector('.field-error'));
        expect(root.querySelector('.field-error')!.textContent).toBe('Not a Matrix ID.');
        expect(asked.filter(([, me]) => me === 'megolm_invite')).toEqual([]);
        input.value = 'dan:matrix.org';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLFormElement>('form')!.requestSubmit();
        await waitUntil(() => {
            el.requestUpdate();
            return root.querySelectorAll('li.guest').length === 3;
        });
        expect(asked.find(([, me]) => me === 'megolm_invite')![2]).toMatchObject({ channel: MEGOLM_CHANNEL, user: '@dan:matrix.org' });
        expect(root.querySelector('.sent')!.textContent).toBe('Invited @dan:matrix.org.');
        // Remove: asked first, then megolm_remove.
        root.querySelector<HTMLButtonElement>('li.guest[data-user="@bob:matrix.org"] button.remove')!.click();
        await waitUntil(() => !!store.ui.state.dialog);
        const ask = store.ui.state.dialog as unknown as { title: string; text: string; resolve: (v: boolean) => void };
        expect(ask.title).toBe('Remove Matrix guest');
        expect(ask.text).toBe('Remove @bob:matrix.org from this channel?');
        ask.resolve(true);
        await waitUntil(() => {
            el.requestUpdate();
            return !root.querySelector('li.guest[data-user="@bob:matrix.org"]');
        });
        expect(asked.find(([, me]) => me === 'megolm_remove')![2]).toMatchObject({ channel: MEGOLM_CHANNEL, user: '@bob:matrix.org' });
    });

    it("a refusal of the service is said under the field", async () => {
        const { store } = await world();
        const el = await mount<AimMuxMegolmGuests>('aim-mux-megolm-guests', { store, acc: ACC, room: MUX_ROOM, channel: MEGOLM_CHANNEL, close: () => undefined });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('input.mxid');
        });
        const input = root.querySelector<HTMLInputElement>('input.mxid')!;
        input.value = '@nobody:matrix.org';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLFormElement>('form')!.requestSubmit();
        await waitUntil(() => !!root.querySelector('.field-error'));
        expect(root.querySelector('.field-error')!.textContent).toBe('No such channel or Matrix user');
    });

    it("the lobby panels: the channel's unread from its Matrix room, current while open, its guests under the members with Invite Matrix user", async () => {
        const { store } = await world();
        const r = megolmChannels(store).rowOf(ACC, MEGOLM_CHANNEL)!;
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid: r.jid, inline: true, panels: { channels: true, members: true } });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('section[data-section="matrix-guests"]') && !!root.querySelector(`li[data-jid="${MEGOLM_CHANNEL}"]`);
        });
        const li = root.querySelector(`li[data-jid="${MEGOLM_CHANNEL}"]`)!;
        expect(li.classList.contains('current')).toBe(true);
        expect(li.querySelector('.badge')!.textContent).toBe('1');
        expect(li.querySelector('[data-megolm]')).not.toBeNull();
        expect([...root.querySelectorAll<HTMLElement>('section[data-section="matrix-guests"] li.guest')].map((x) => x.dataset.user)).toEqual(['@bob:matrix.org', '@carol:matrix.org']);
        expect(root.querySelector('.invite-matrix')!.textContent!.trim()).toBe('Invite Matrix user…');
        // A press on the channel opens its Matrix room's chat.
        await mux(store).openChannel(ACC, 'another.dev@mux.another.im');
        li.querySelector<HTMLButtonElement>('button.pick')!.click();
        await waitUntil(() => store.state.openChat.replace(/\?join$/, '').toLowerCase() === M);
    });
});
