// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM, MUX_VOICE } from '../src/protocol/mock/mux.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { isGhost, isLiveVoice, isVoiceChat, isVoiceRow, nestRooms, roomWorkspaceRows, type ListItem, type MuxChannel, type MuxGhost, type MuxLiveCall, type MuxLiveVoice, type MuxVoiceRow } from '../src/protocol/mux.js';
import { Store } from '../src/state/store.js';
import { gridKey, groupCallGrid } from '../src/state/group-call-grid.js';
import { muxVoice } from '../src/state/mux-voice.js';
import { gridCallTitle } from '../src/state/ongoing-calls.js';
import { mux } from '../src/state/mux.js';
import '../src/views/features.js';
import '../src/views/calls.js';
import '../src/views/mux-lobby.js';
import '../src/views/chat-list.js';
import type { AimMuxLobby } from '../src/views/mux-lobby.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimGroupCallView } from '../src/views/group-call-view.js';
import { liveChannelMenu, voiceChatToggle } from '../src/views/mux-voice.js';
import { muxNotifyEntry } from '../src/views/mux-notify.js';
import { waitUntil } from './timing.js';

/*
 * A MUX voice channel's chat (lane VCJ, mux-voice-0 §12): the voice
 * channel's own JID is a room too, read and written in the call or not.
 * The list and the lobby keep it one channel (its chat's unread and a chat
 * button on the voice channel's own item), the call's grid has Chat, the
 * chat's header has Join voice, and a manager turns it off and on.
 */

const ACC = 'ann@another.im';
const STAGE = 'another.stage@mux.another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

function row(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: true, autojoin: true, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

const chans: MuxChannel[] = [
    { jid: 'p@m', name: 'general', position: 10 },
    { jid: 'p.dev@m', name: 'dev', position: 20 },
    { jid: 'p.voice@m', name: 'Voice', kind: 'voice', position: 30 },
    { jid: 'p.stage@m', name: 'Stage', kind: 'voice', position: 40 },
];

const ids = (out: ListItem[]) =>
    out.map((x) => (isVoiceRow(x) ? `voice ${x.jid}` : isGhost(x) ? `ghost ${x.jid}` : isLiveVoice(x) ? `live ${x.jid}` : 'occupant_id' in x ? `occ ${x.occupant_id}` : x.jid));

/** The voice chat's row: kind voice, three unread (one a mention), on mentions as a room starts. */
const voiceChat = (over: Partial<ChatEntry> = {}) => row({ jid: 'p.voice@m', mux_room: 'p@m', mux_kind: 'voice', unread: 3, unread_mentions: 1, last_activity: 5, ...over });

describe("a voice channel's chat row in the list's model", () => {
    const opts = (o: { open?: boolean; ghosts?: boolean; listed?: string[]; live?: MuxLiveCall | null; all?: MuxChannel[] | null } = {}) => ({
        acc: () => ACC,
        listed: () => o.listed ?? [],
        channels: () => (o.all === undefined ? chans : o.all),
        open: () => !!o.open,
        ghosts: o.ghosts ?? true,
        live: () => o.live ?? null,
    });
    const rows = (vc = voiceChat()) => [row({ jid: 'a@x', groupchat: false }), vc, row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2 }), row({ jid: 'p@m', mux_room: 'p@m' })];

    it('is told by its kind, else by the room\'s list', () => {
        expect(isVoiceChat({ jid: 'x.voice@m', mux_kind: 'voice' })).toBe(true);
        expect(isVoiceChat({ jid: 'p.voice@m' }, chans)).toBe(true);
        expect(isVoiceChat({ jid: 'p.dev@m', mux_kind: 'text' }, chans)).toBe(false);
        expect(isVoiceChat({ jid: 'p.dev@m' }, null)).toBe(false);
    });

    it('stays the voice channel under its unfolded room: one item, the chat on it, the room then the rest in order', () => {
        const out = nestRooms(rows(), opts({ open: true }));
        expect(ids(out)).toEqual(['a@x', 'p@m', 'p.dev@m', 'ghost p.voice@m', 'ghost p.stage@m']);
        const v = out.find((x) => isGhost(x) && x.jid === 'p.voice@m') as MuxGhost;
        expect(v).toMatchObject({ kind: 'voice', name: 'Voice', chat: { jid: 'p.voice@m', unread: 3 } });
        expect((out.find((x) => isGhost(x) && x.jid === 'p.stage@m') as MuxGhost).chat).toBeUndefined();
        expect(out[1]).toMatchObject({ mux_place: { head: { channels: 3 } } });
    });

    it('rolls its unread up onto the folded room as a channel\'s, a quiet one\'s not', () => {
        const loud = nestRooms(rows(), opts());
        expect(ids(loud)).toEqual(['a@x', 'p@m']);
        expect(loud[1]).toMatchObject({ unread: 5, unread_mentions: 1 });
        const quiet = nestRooms(rows(voiceChat({ muted: 1, notify: 'mentions' })), { ...opts(), muted: (c: ChatEntry) => c.muted === 1 });
        expect(quiet[1]).toMatchObject({ unread: 2, unread_mentions: 0 });
    });

    it('rides on its channel in a workspace that shows no channels without chats, and before the room\'s list is read', () => {
        expect(ids(nestRooms(rows(), opts({ open: true, ghosts: false })))).toEqual(['a@x', 'p@m', 'p.dev@m', 'ghost p.voice@m']);
        const early = nestRooms(rows(), opts({ open: true, all: null }));
        expect(ids(early)).toEqual(['a@x', 'p@m', 'p.dev@m', 'ghost p.voice@m']);
        expect(early[3]).toMatchObject({ kind: 'voice', name: 'voice', chat: { jid: 'p.voice@m' } });
    });

    it("is a shown voice channel's row where its chat's row stood, never both", () => {
        const out = nestRooms(rows(), opts({ listed: ['p.voice@m', 'p.stage@m'] }));
        expect(ids(out)).toEqual(['a@x', 'voice p.voice@m', 'p@m', 'voice p.stage@m']);
        expect((out[1] as MuxVoiceRow).chat?.jid).toBe('p.voice@m');
        expect((out[3] as MuxVoiceRow).chat).toBeUndefined();
    });

    it('stays one item while we are in its call: the live row carries the chat, the shown one nested too', () => {
        const call: MuxLiveCall = { jid: 'p.voice@m', occupants: ['occ-me'] };
        for (const listed of [[], ['p.voice@m']]) {
            const out = nestRooms(rows(), opts({ live: call, listed }));
            expect(ids(out)).toEqual(['p@m', 'p.dev@m', 'live p.voice@m', 'occ occ-me', 'ghost p.stage@m', 'a@x']);
            expect((out[2] as MuxLiveVoice).chat?.jid).toBe('p.voice@m');
        }
    });

    it("rides on its channel in the room's own workspace, live or not", () => {
        const r = rows();
        expect(ids(roomWorkspaceRows(r, ACC, 'p@m', { acc: () => ACC, channels: () => chans }))).toEqual(['a@x', 'p@m', 'p.dev@m', 'ghost p.voice@m', 'ghost p.stage@m']);
        const out = roomWorkspaceRows(r, ACC, 'p@m', { acc: () => ACC, channels: () => chans, live: () => ({ jid: 'p.voice@m', occupants: [] }) });
        expect(ids(out)).toEqual(['p@m', 'p.dev@m', 'live p.voice@m', 'ghost p.stage@m', 'a@x']);
        expect((out[2] as MuxLiveVoice).chat?.unread).toBe(3);
        // A category's tab in front: the chat of a channel outside it still rides on its channel.
        expect(ids(roomWorkspaceRows(r, ACC, 'p@m', { acc: () => ACC, channels: () => chans, only: () => false }))).toEqual(['a@x', 'p@m', 'p.dev@m', 'ghost p.voice@m']);
    });

    it('keeps a pinned chat its own row, its channel under the room as a pinned text channel\'s is', () => {
        const out = nestRooms(rows(voiceChat({ pinned: 1 })), opts({ open: true }));
        expect(ids(out)).toEqual(['a@x', 'p.voice@m', 'p@m', 'p.dev@m', 'ghost p.voice@m', 'ghost p.stage@m']);
        expect((out[4] as MuxGhost).chat).toBeUndefined();
    });
});

async function world(o: { voiceChat?: boolean } = {}) {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<[string, string, Record<string, JsonValue>]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((module: string, method: string, args: Record<string, JsonValue> = {}) => {
        sent.push([module, method, args]);
        return request(module, method, args);
    }) as typeof backend.request);
    const asked = (module: string, method: string) => sent.filter((s) => s[0] === module && s[1] === method).map((s) => s[2]);
    backend.notify('mock', 'mux_room', o.voiceChat ? { voice_chat: true } : {});
    await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === (o.voiceChat ? 4 : 3));
    await mux(store).refreshChannels(ACC, MUX_ROOM);
    return { backend, store, asked };
}

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const chatOf = (store: Store, jid: string) => store.state.chats.find((c) => c.jid.replace('?join', '').toLowerCase() === jid);

describe("a voice channel's chat against the mock", () => {
    it("reads the channel's #info: Voice has a chat, the Stage none", async () => {
        const { store } = await world();
        expect(await muxVoice(store).resolve(ACC, MUX_VOICE)).toMatchObject({ chat: true });
        expect(await muxVoice(store).resolve(ACC, STAGE)).toMatchObject({ chat: false });
        expect(muxVoice(store).hasChat(ACC, MUX_VOICE, false)).toBe(true);
        expect(muxVoice(store).hasChat(ACC, STAGE, false)).toBe(false);
    });

    it("shows Voice's chat on its lobby line: its unread, quiet, an @ for the mention, and a chat button that opens it; the Stage none", async () => {
        const { store } = await world({ voiceChat: true });
        const el = await mount<AimMuxLobby>('aim-mux-lobby', { store, acc: ACC, jid: MUX_ROOM, inline: true, panels: { channels: true, members: false } });
        const voice = () => el.shadowRoot!.querySelector(`li.voice[data-jid="${MUX_VOICE}"] aim-mux-voice-channel`)?.shadowRoot ?? null;
        const stage = () => el.shadowRoot!.querySelector(`li.voice[data-jid="${STAGE}"] aim-mux-voice-channel`)?.shadowRoot ?? null;
        await waitUntil(() => !!voice()?.querySelector('[data-action="voice-chat"]') && !!stage()?.querySelector('[data-action="voice"]'));
        // One line per voice channel: no row of its chat beside it.
        expect(el.shadowRoot!.querySelectorAll(`[data-jid="${MUX_VOICE}"]`)).toHaveLength(1);
        expect([...voice()!.querySelectorAll('.badge')].map((b) => [b.textContent, b.className])).toEqual([
            ['@', 'badge badge--mention'],
            ['3', 'badge badge--muted'],
        ]);
        expect(stage()!.querySelector('[data-action="voice-chat"]')).toBeNull();
        voice()!.querySelector<HTMLButtonElement>('[data-action="voice-chat"]')!.click();
        await waitUntil(() => store.state.openChat.toLowerCase().startsWith(MUX_VOICE));
        // Opening the chat joins no call.
        expect(groupCallGrid(store).call(gridKey(ACC, MUX_VOICE))).toBeNull();
        await waitUntil(() => (el.shadowRoot!.querySelector(`li.voice[data-jid="${MUX_VOICE}"] aim-mux-voice-channel`) as HTMLElement).hasAttribute('current'));
    });

    it('draws the chat on the voice channel under its unfolded room in the chat list, its press still the call, its button the chat', async () => {
        const { store, asked } = await world({ voiceChat: true });
        mux(store).setOpen(ACC, MUX_ROOM, true);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const root = el.shadowRoot!;
        const item = () => root.querySelector(`li.mux-ghost[data-jid="${MUX_VOICE}"]`);
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!item()?.querySelector('.voice-chat-open');
        });
        expect(root.querySelectorAll(`ul.chats > li[data-jid="${MUX_VOICE}"]`)).toHaveLength(1);
        expect(item()!.querySelector('.marks .badge')!.textContent).toBe('3');
        expect(item()!.getAttribute('aria-current')).toBe('false');
        item()!.querySelector<HTMLButtonElement>('.voice-chat-open')!.click();
        await waitUntil(() => store.state.openChat.toLowerCase().startsWith(MUX_VOICE));
        expect(asked('groupcall', 'join')).toEqual([]);
        item()!.querySelector<HTMLButtonElement>('button.row')!.click();
        await waitUntil(() => asked('groupcall', 'join').length === 1);
        expect(asked('groupcall', 'join')[0]).toEqual({ acc: ACC, jid: MUX_VOICE, video: false });
        // In the call: the live row carries the chat, Open chat in its menu.
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!root.querySelector(`li.mux-live-voice[data-jid="${MUX_VOICE}"] .voice-chat-open`);
        });
        expect(root.querySelectorAll(`ul.chats > li[data-jid="${MUX_VOICE}"]`)).toHaveLength(1);
        expect(liveChannelMenu(store, ACC, MUX_VOICE, MUX_ROOM).map((i) => i.label)).toContain('Open chat');
        expect(liveChannelMenu(store, ACC, STAGE, MUX_ROOM).map((i) => i.label)).not.toContain('Open chat');
    });

    it("has Chat in Voice's call: the call's sheet put aside, the call on, the chat open; the Stage's call has none", async () => {
        const { store } = await world();
        await muxVoice(store).join(ACC, MUX_VOICE, MUX_ROOM);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, MUX_VOICE))?.phase === 'live');
        groupCallGrid(store).open(gridKey(ACC, MUX_VOICE));
        const grid = await mount<AimGroupCallView>('aim-group-call-view', { store, key: gridKey(ACC, MUX_VOICE) });
        const chat = () => grid.shadowRoot!.querySelector<HTMLButtonElement>('.controls [data-action="chat"]');
        await waitUntil(() => {
            grid.requestUpdate();
            return !!chat();
        });
        expect(chat()!.textContent!.trim()).toBe('Chat');
        chat()!.click();
        await waitUntil(() => store.state.openChat.toLowerCase().startsWith(MUX_VOICE));
        expect(store.ui.state.sheets.some((s) => s.kind === 'groupcall')).toBe(false);
        expect(groupCallGrid(store).call(gridKey(ACC, MUX_VOICE))?.phase).toBe('live');
        // The call keeps the channel's own name, not its chat row's "Room · Voice".
        await waitUntil(() => !!chatOf(store, MUX_VOICE));
        expect(chatOf(store, MUX_VOICE)!.name).toBe('Another IM · Voice');
        expect(gridCallTitle(store, groupCallGrid(store).call(gridKey(ACC, MUX_VOICE))!)).toBe('Voice');
        await groupCallGrid(store).leave(gridKey(ACC, MUX_VOICE));
        await muxVoice(store).join(ACC, STAGE, MUX_ROOM);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, STAGE))?.phase === 'live');
        const stage = await mount<AimGroupCallView>('aim-group-call-view', { store, key: gridKey(ACC, STAGE) });
        await muxVoice(store).resolve(ACC, STAGE);
        stage.requestUpdate();
        await stage.updateComplete;
        expect(stage.shadowRoot!.querySelector('.controls [data-action="leave"]')).not.toBeNull();
        expect(stage.shadowRoot!.querySelector('.controls [data-action="chat"]')).toBeNull();
    });

    it('offers the chat on and off to a manager (update_channel voice_chat), the #info read again; nothing to a member', async () => {
        const { store, asked } = await world({ voiceChat: true });
        await muxVoice(store).resolve(ACC, MUX_VOICE);
        await waitUntil(() => mux(store).can(ACC, MUX_ROOM, 'manage-channels') === true);
        const on = voiceChatToggle(store, ACC, MUX_ROOM, MUX_VOICE)!;
        expect(on).toMatchObject({ label: 'Channel chat', toggle: true, checked: true });
        on.run!();
        await waitUntil(() => asked('mux', 'update_channel').length === 1 && !muxVoice(store).hasChat(ACC, MUX_VOICE, false));
        expect(asked('mux', 'update_channel')[0]).toEqual({ acc: ACC, jid: MUX_VOICE, voice_chat: false });
        // Off: its occupants put out, the row no longer joined.
        await waitUntil(() => chatOf(store, MUX_VOICE)?.room_state === 'idle');
        expect(voiceChatToggle(store, ACC, MUX_ROOM, MUX_VOICE)).toMatchObject({ checked: false });
        voiceChatToggle(store, ACC, MUX_ROOM, MUX_VOICE)!.run!();
        await waitUntil(() => muxVoice(store).hasChat(ACC, MUX_VOICE, false));
        expect(asked('mux', 'update_channel')[1]).toEqual({ acc: ACC, jid: MUX_VOICE, voice_chat: true });
        vi.spyOn(mux(store), 'can').mockReturnValue(false);
        expect(voiceChatToggle(store, ACC, MUX_ROOM, MUX_VOICE)).toBeNull();
    });

    it("offers Channel notifications for the voice chat as for a text channel, at mentions unless chosen", async () => {
        const { store } = await world({ voiceChat: true });
        const chat = chatOf(store, MUX_VOICE)!;
        await waitUntil(() => !!mux(store).member(ACC, MUX_ROOM));
        expect(muxNotifyEntry(ACC, chat, store)).toMatchObject({ label: 'Channel notifications…' });
        mux(store).subscriptions(ACC, MUX_ROOM);
        await waitUntil(() => !!mux(store).subscriptionOf(ACC, MUX_ROOM, MUX_VOICE));
        expect(mux(store).subscriptionOf(ACC, MUX_ROOM, MUX_VOICE)).toMatchObject({ level: 'mentions', origin: 'default' });
    });

    it("joins a voice channel's chat after a join only where its #info says it has one", async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const joined: string[] = [];
        const actions = (await import('../src/state/chat-actions.js')).chatActions(store);
        vi.spyOn(actions, 'joinRoom').mockImplementation((_acc: string, jid: string) => void joined.push(jid));
        const r = await mux(store).join(ACC, MUX_ROOM);
        expect(r.ok).toBe(true);
        await waitUntil(() => joined.includes(MUX_VOICE));
        await new Promise((ok) => setTimeout(ok, 50));
        expect(joined).toContain(MUX_ROOM);
        expect(joined).not.toContain(STAGE);
    });
});
