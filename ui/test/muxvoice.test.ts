// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { callInvite, type Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { Calls } from '../src/state/calls.js';
import { gridKey, groupCallGrid } from '../src/state/group-call-grid.js';
import { minimizedGridCalls } from '../src/state/ongoing-calls.js';
import { INFO_RETRY_MS, muxVoice, occupantOf, occupantsOfState, voiceWarningText } from '../src/state/mux-voice.js';
import { mux } from '../src/state/mux.js';
import '../src/views/features.js';
import '../src/views/calls.js';
import '../src/views/rows/call-invite-row.js';
import type { AimMuxRoom } from '../src/views/mux.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/mux-space.js';
import type { AimMuxSpace } from '../src/views/mux-space.js';
import type { AimGroupCallView } from '../src/views/group-call-view.js';
import type { AimCallTile } from '../src/views/call-tile.js';
import type { AimCallInviteRow } from '../src/views/rows/call-invite-row.js';
import { liveChannelMenu, voiceMenu } from '../src/views/mux-voice.js';
import { FakeTransport, flush } from './fake-transport.js';
import { waitUntil } from './timing.js';

/*
 * MUX voice channels in the app (the MUX design §7, libtacky's
 * muxvoice route): the room page's voice rows and who is in each call
 * (muxvoice watch, then groupcall <State> of kind muxvoice), the join
 * into the group-call grid with Deafen, the screen and the hand, a
 * moderator's menu and its muxvoice moderate, <Moved>, the voice
 * <Warning>s in words, "not end-to-end encrypted", and a "come to voice"
 * invite row -- against the mock's voice channels (mock/mux-voice.ts) and,
 * where a refusal or a stage is the point, a transport the test answers.
 */

const ACC = 'ann@another.im';
const VOICE = 'another.voice@mux.another.im';
const STAGE = 'another.stage@mux.another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

async function world() {
    const transport = new MockTransport({ autoScript: false, nativeCalls: true });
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
    return { transport, backend, store, asked };
}

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

/** The voice row's shadow root on the room page. */
function voiceRow(page: AimMuxRoom, jid: string): ShadowRoot | null {
    return page.shadowRoot!.querySelector(`li.voice[data-jid="${jid}"] aim-mux-voice-channel`)?.shadowRoot ?? null;
}

async function ownerRoomPage() {
    const w = await world();
    w.backend.notify('mock', 'mux_room', {});
    await waitUntil(() => w.store.state.chats.some((c) => c.mux_room));
    const page = await mount<AimMuxRoom>('aim-mux-room', { store: w.store, acc: ACC, jid: MUX_ROOM });
    await waitUntil(() => (voiceRow(page, VOICE)?.querySelectorAll('li[data-occupant]').length ?? 0) === 3);
    return { ...w, page };
}

async function gridOf(store: Store, jid: string): Promise<AimGroupCallView> {
    await waitUntil(() => !!groupCallGrid(store).call(gridKey(ACC, jid)));
    return mount<AimGroupCallView>('aim-group-call-view', { store, key: gridKey(ACC, jid) });
}

describe('the occupancy rows', () => {
    it("follows a reused row's channel under the account it was watched with, and asks no account about another's call", async () => {
        const { backend, store, asked } = await world();
        const BOB = 'bob@example.org';
        const theirs = 'pond.voice@mux.example.org';
        const el = await mount<HTMLElement & { acc: string; channel: unknown; updateComplete: Promise<boolean> }>('aim-mux-voice-channel', {
            store,
            acc: ACC,
            room: MUX_ROOM,
            channel: { jid: VOICE, kind: 'voice', name: 'Voice' },
        });
        await flush();
        expect(asked('muxvoice', 'watch')).toEqual([{ acc: ACC, jid: VOICE }]);
        // Lit hands the same element another account's channel (an unkeyed list).
        Object.assign(el, { acc: BOB, channel: { jid: theirs, kind: 'voice', name: 'Voice' } });
        await el.updateComplete;
        await flush();
        expect(asked('muxvoice', 'unwatch')).toEqual([{ acc: ACC, jid: VOICE }]);
        expect(asked('muxvoice', 'watch').at(-1)).toEqual({ acc: BOB, jid: theirs });
        el.remove();
        await flush();
        expect(asked('muxvoice', 'unwatch').at(-1)).toEqual({ acc: BOB, jid: theirs });
        // In a call on Bob's account: Ann's list asks nothing about it.
        backend.notify('mock', 'emit', { module: 'groupcall', name: 'State', args: { acc: BOB, kind: 'muxvoice', jid: theirs, phase: 'live', voice: { occupant_id: 'occ-bob' } } });
        await waitUntil(() => muxVoice(store).inCall(BOB, theirs));
        const before = asked('muxvoice', 'channel').length;
        expect(muxVoice(store).liveCall(ACC, MUX_ROOM)).toBeNull();
        await flush();
        expect(asked('muxvoice', 'channel').slice(before).filter((a) => a.acc === ACC)).toEqual([]);
    });

    it('reads a GroupcallVoice row, and nothing without an occupant id', () => {
        expect(occupantOf({ occupant_id: 'o1', nick: 'mira', self_mute: true, server_deaf: 1, screen: true } as unknown as JsonValue)).toMatchObject({
            occupant_id: 'o1',
            nick: 'mira',
            self_mute: true,
            server_deaf: true,
            screen: true,
            camera: false,
        });
        expect(occupantOf({ nick: 'x' } as unknown as JsonValue)).toBeNull();
    });

    it('takes an idle <State> as the others, and a live one with our own row from its voice, named as the list named us', () => {
        const idle = { phase: 'idle', participants: [{ nick: 'pavel', occupant_id: 'op', voice: { occupant_id: 'op', camera: true } }] } as unknown as Record<string, JsonValue>;
        expect(occupantsOfState(idle).map((o) => [o.nick, o.camera, !!o.self])).toEqual([['pavel', true, false]]);
        const live = { ...idle, phase: 'live', voice: { occupant_id: 'me', self_deaf: true } } as unknown as Record<string, JsonValue>;
        const rows = occupantsOfState(live, [{ ...occupantOf({ occupant_id: 'me', nick: 'ann' } as unknown as JsonValue)! }]);
        expect(rows.map((o) => [o.nick, !!o.self, o.self_deaf])).toEqual([
            ['pavel', false, false],
            ['ann', true, true],
        ]);
    });

    it("says a voice call's warning codes in words, and leaves the others to libtacky's", () => {
        expect(voiceWarningText('channel-full')).toBe('The voice channel is full');
        expect(voiceWarningText('sfu-down')).toBe('Voice is unavailable right now');
        expect(voiceWarningText('not-member')).toBe('Join the room first');
        expect(voiceWarningText('focus-untrusted')).toBe('');
    });
});

describe("a voice channel's row in the chat list (the mock)", () => {
    it('joins its call with one press into the grid, says how many are in it, and brings the grid back once in', async () => {
        const { backend, store, asked } = await world();
        backend.notify('mock', 'mux_room', { listed: [VOICE, STAGE] });
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        // Read once already (as the room page reads it): the row says the count without asking.
        muxVoice(store).info(ACC, VOICE);
        await waitUntil(() => !!muxVoice(store).peekInfo(ACC, VOICE));
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const root = el.shadowRoot!;
        const row = () => root.querySelector<HTMLButtonElement>(`li.mux-voice[data-jid="${VOICE}"] button.row`);
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!row();
        });
        expect(row()!.getAttribute('aria-disabled')).toBe('false');
        expect(root.querySelector(`li.mux-voice[data-jid="${VOICE}"] .name`)!.textContent).toBe('Voice');
        expect(root.querySelector(`li.mux-voice[data-jid="${VOICE}"] .room-chip`)!.textContent!.trim()).toBe('Another IM');
        expect(root.querySelector(`li.mux-voice[data-jid="${VOICE}"] .preview`)!.textContent).toBe('3 in voice');
        // The Stage, not read yet: what it is, and no request from the list.
        expect(root.querySelector(`li.mux-voice[data-jid="${STAGE}"] .preview`)!.textContent).toBe('Voice channel');
        expect(asked('muxvoice', 'channel').map((a) => a.jid)).toEqual([VOICE]);
        row()!.click();
        await waitUntil(() => store.ui.state.sheets.at(-1)?.kind === 'groupcall');
        expect(asked('groupcall', 'join')).toEqual([{ acc: ACC, jid: VOICE, video: false }]);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        // In the call: the room's row on top, marked live; on its page Voice live with who is in it (us first).
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!root.querySelector('ul.chats > li.mux-live');
        });
        expect(root.querySelector('ul.chats > li')!.classList.contains('mux-live')).toBe(true);
        expect(root.querySelector('li.mux-live-voice, li.mux-occupant')).toBeNull();
        // The room's page beside the chat (views/mux-space.ts).
        const space = await mount<AimMuxSpace>('aim-mux-space', { store, acc: ACC, jid: MUX_ROOM, inline: true });
        const proot = space.shadowRoot!;
        const live = () => proot.querySelector<HTMLButtonElement>(`li.live[data-jid="${VOICE}"] button.row`);
        await waitUntil(() => !!live() && proot.querySelectorAll('ul.channels > li.people').length === 4);
        const lis = [...proot.querySelectorAll('ul.channels > li')];
        expect(proot.querySelector(`li.live[data-jid="${VOICE}"] .t2`)!.textContent).toBe('Live · 4 in voice');
        expect(proot.querySelector(`li.ghost[data-jid="${VOICE}"]`)).toBeNull();
        expect((lis.find((x) => x.classList.contains('people')) as HTMLElement).dataset.occupant).toBe('occ-ann');
        store.ui.close();
        // Beside the chat the room's channels end in the call's bar (Discord's "Voice connected"), the dock's then none.
        await waitUntil(() => !!proot.querySelector('aim-group-call-bar'));
        expect((proot.querySelector('aim-group-call-bar') as HTMLElement & { key: string }).key).toBe(gridKey(ACC, VOICE));
        expect(minimizedGridCalls(store)).not.toContain(gridKey(ACC, VOICE));
        space.remove();
        await waitUntil(() => minimizedGridCalls(store).includes(gridKey(ACC, VOICE)));
        document.body.appendChild(space);
        await waitUntil(() => !!live());
        live()!.click();
        expect(store.ui.state.sheets.at(-1)?.kind).toBe('groupcall');
        expect(asked('groupcall', 'join')).toHaveLength(1);
        // Mute for me on Mira: set_listen, nobody told; her row says so.
        const mira = () => proot.querySelector('li.people[data-occupant="occ-mira"] aim-live-voice-occupant')!.shadowRoot!;
        mira().querySelector<HTMLButtonElement>('button.who')!.click();
        const items = store.ui.state.menu!.items;
        expect(items[0]!.label).toBe('Mute for me');
        items[0]!.run!();
        await waitUntil(() => asked('muxvoice', 'set_listen').length === 1);
        expect(asked('muxvoice', 'set_listen')[0]).toEqual({ acc: ACC, jid: VOICE, occupant_id: 'occ-mira', enabled: false });
        await waitUntil(() => !!mira().querySelector('[data-mark=muted-for-me]'));
        // Leaving: the live row gone, back to the list its row of its own again, the mute forgotten.
        await groupCallGrid(store).leave(gridKey(ACC, VOICE));
        await waitUntil(() => !live());
        space.remove();
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!row() && !root.querySelector('li.mux-live');
        });
        expect(muxVoice(store).mutedForMe(ACC, VOICE, 'occ-mira')).toBe(false);
    });
});

describe('following a voice channel while in its call', () => {
    it('keeps following a channel whose call it joined when its last view lets go, and lets go once the call ends (lane VT, 2026-12-03)', async () => {
        const { backend, store, asked } = await world();
        backend.notify('mock', 'mux_room', { listed: [VOICE, STAGE] });
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const mv = muxVoice(store);
        mv.watch(ACC, VOICE);
        const joined = mv.join(ACC, VOICE, MUX_ROOM);
        // The chat list's row turns into the call's right after the join is asked: its watch let go.
        await waitUntil(() => asked('groupcall', 'join').length === 1);
        mv.unwatch(ACC, VOICE);
        await joined;
        await waitUntil(() => mv.inCall(ACC, VOICE));
        await flush();
        expect(asked('muxvoice', 'unwatch')).toEqual([]);
        // In the call, a view comes and goes: still nothing let go.
        mv.watch(ACC, VOICE);
        mv.unwatch(ACC, VOICE);
        await flush();
        expect(asked('muxvoice', 'unwatch')).toEqual([]);
        await groupCallGrid(store).leave(gridKey(ACC, VOICE));
        await waitUntil(() => asked('muxvoice', 'unwatch').length === 1);
        expect(asked('muxvoice', 'unwatch')).toEqual([{ acc: ACC, jid: VOICE }]);
        // Out of any call, the last view's unwatch goes at once.
        mv.watch(ACC, STAGE);
        mv.unwatch(ACC, STAGE);
        await flush();
        expect(asked('muxvoice', 'unwatch').at(-1)).toEqual({ acc: ACC, jid: STAGE });
    });

    it('lets go of a channel whose join was refused as full, and joins it once there is room', async () => {
        const { backend, store, asked } = await world();
        backend.notify('mock', 'mux_room', { listed: [VOICE, STAGE] });
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const toast = vi.spyOn(store.ui, 'toast');
        const mv = muxVoice(store);
        await backend.request('mock', 'voiceFull', { acc: ACC, jid: VOICE, on: 1 });
        mv.watch(ACC, VOICE);
        await mv.join(ACC, VOICE, MUX_ROOM);
        await waitUntil(() => toast.mock.calls.length > 0);
        await flush();
        expect(toast.mock.calls).toEqual([['The voice channel is full', 5000]]);
        mv.unwatch(ACC, VOICE);
        await flush();
        expect(asked('muxvoice', 'unwatch')).toEqual([{ acc: ACC, jid: VOICE }]);
        await backend.request('mock', 'voiceFull', { acc: ACC, jid: VOICE, on: 0 });
        await mv.join(ACC, VOICE, MUX_ROOM);
        await waitUntil(() => mv.inCall(ACC, VOICE));
    });
});

describe("a voice channel's options (libtacky 1.3.0-rc9)", () => {
    it('are switched by those who manage channels, and the channel\'s #info follows', async () => {
        const { store, asked, backend } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        const v = muxVoice(store);
        await v.resolve(ACC, VOICE);
        expect(v.peekInfo(ACC, VOICE)).toMatchObject({ stage: false, video: true, screen: true });
        expect(await mux(store).setVoiceOptions(ACC, MUX_ROOM, VOICE, { stage: true, video: false })).toBe('');
        expect(asked('mux', 'update_channel').at(-1)).toEqual({ acc: ACC, jid: VOICE, voice_stage: true, voice_video: false });
        expect(v.peekInfo(ACC, VOICE)).toMatchObject({ stage: true, video: false });
    });
});

describe('a room page with voice channels (the mock)', () => {
    it('lists who is in each voice channel with their marks while the page is open, and stops following when it closes', async () => {
        const { page, asked } = await ownerRoomPage();
        expect(asked('muxvoice', 'watch').map((a) => a.jid)).toEqual([VOICE, STAGE]);
        const row = voiceRow(page, VOICE)!;
        expect(row.querySelector('.l1')!.textContent).toBe('Voice');
        expect(row.querySelector('.l2')!.textContent).toBe('3 in voice');
        expect(row.querySelector<HTMLButtonElement>('button.pick')!.disabled).toBe(false);
        const marks = (id: string) => [...row.querySelectorAll(`li[data-occupant="${id}"] [data-mark]`)].map((m) => m.getAttribute('data-mark'));
        expect(marks('occ-pavel')).toEqual(['camera']);
        expect(marks('occ-mira')).toEqual(['muted']);
        expect(marks('occ-kalev')).toEqual(['screen']);
        expect(row.querySelector('li[data-occupant="occ-kalev"] .live')!.textContent).toBe('Live');
        // The stage: a raised hand.
        await waitUntil(() => !!voiceRow(page, STAGE)?.querySelector('li[data-occupant="occ-liis"] [data-mark="hand"]'));
        // An owner may act on each of them.
        expect(row.querySelectorAll('[data-action="occupant-menu"]')).toHaveLength(3);
        page.remove();
        await flush();
        expect(asked('muxvoice', 'unwatch').map((a) => a.jid).sort()).toEqual([STAGE, VOICE]);
    });

    it('says a pairwise voice channel is end-to-end encrypted from its State keys, with the call code (mux-voice-0 §9.1)', async () => {
        const { page, store, backend } = await ownerRoomPage();
        voiceRow(page, VOICE)!.querySelector<HTMLButtonElement>('button.pick')!.click();
        const grid = await gridOf(store, VOICE);
        const code = ['🐶', '🐱', '🦁', '🐎', '🦄', '🐷', '🐘'];
        const names = ['Dog', 'Cat', 'Lion', 'Horse', 'Unicorn', 'Pig', 'Elephant'];
        const keys = (state: string, missing: string[]) => ({ mode: 'pairwise', state, index: 0, missing, sas: [0, 1, 2, 3, 4, 5, 6], sas_emoji: code, sas_names: names });
        const emit = (k: JsonValue) => backend.notify('mock', 'emit', { module: 'groupcall', name: 'State', args: { acc: ACC, jid: VOICE, kind: 'muxvoice', e2ee: 'pairwise', phase: 'live', keys: k } });
        // The mock's own <State>s of the join first (e2ee none), then ours.
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        await flush();
        emit(keys('partial', ['occ-x']));
        const e2ee = () => grid.shadowRoot!.querySelector<HTMLElement>('[data-testid="groupcall-e2ee"]');
        const codeEl = () => grid.shadowRoot!.querySelector<HTMLElement>('[data-testid="groupcall-code"]');
        await waitUntil(() => e2ee()?.dataset.keys === 'partial');
        expect(groupCallGrid(store).call(gridKey(ACC, VOICE))).toMatchObject({ e2ee: 'pairwise', keys: { mode: 'pairwise', state: 'partial', missing: ['occ-x'] } });
        expect(e2ee()!.textContent!.trim()).toBe('Waiting for keys…');
        expect(e2ee()!.title).toBe('Waiting for: occ-x');
        expect(codeEl()!.textContent!.trim()).toBe(code.join(' '));
        expect(codeEl()!.getAttribute('aria-label')).toBe(names.join(', '));
        expect(codeEl()!.title).toBe('Compare: different emoji mean something is wrong');
        emit(keys('ready', []));
        await waitUntil(() => e2ee()?.dataset.keys === 'ready');
        expect(e2ee()!.textContent!.trim()).toBe('End-to-end encrypted');
        expect(e2ee()!.classList.contains('e2ee--on')).toBe(true);
        // In a private channel every key bound to a trusted OMEMO identity (lane OM): no code to compare.
        emit({ ...keys('ready', []), authenticated: true });
        await waitUntil(() => e2ee()?.dataset.verified === '1');
        expect(e2ee()!.textContent!.trim()).toBe('Verified with OMEMO');
        expect(codeEl()).toBeNull();
    });

    it('says whether every device of a Megolm voice channel is verified, with no call code (megolm-0 §9)', async () => {
        const { page, store, backend } = await ownerRoomPage();
        voiceRow(page, VOICE)!.querySelector<HTMLButtonElement>('button.pick')!.click();
        const grid = await gridOf(store, VOICE);
        // A code in the State is never shown for Megolm: Olm authenticates each key to its device.
        const keys = (state: string, authenticated: boolean) => ({ mode: 'megolm', state, missing: [], sas_emoji: ['🐶'], sas_names: ['Dog'], authenticated });
        const emit = (k: JsonValue) => backend.notify('mock', 'emit', { module: 'groupcall', name: 'State', args: { acc: ACC, jid: VOICE, kind: 'muxvoice', e2ee: 'megolm', phase: 'live', keys: k } });
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        await flush();
        const e2ee = () => grid.shadowRoot!.querySelector<HTMLElement>('[data-testid="groupcall-e2ee"]');
        const codeEl = () => grid.shadowRoot!.querySelector<HTMLElement>('[data-testid="groupcall-code"]');
        // Who is not verified, by libtacky's keys.megolm: an unverified device, one with no published device (no key either way); one still read counts for nothing yet.
        const devices = [
            { occupant_id: 'occ-x', state: 'ok', trust: 'unverified', device_id: 'XDEV', user_id: '@x:another.im', jid: 'x@another.im/a' },
            { occupant_id: 'occ-y', state: 'none', trust: '', device_id: '', user_id: '', jid: '' },
            { occupant_id: 'occ-z', state: 'asking', trust: '', device_id: '', user_id: '', jid: '' },
            { occupant_id: 'occ-v', state: 'ok', trust: 'verified', device_id: 'VDEV', user_id: '@v:another.im', jid: 'v@another.im/a' },
        ];
        emit({ ...keys('ready', false), megolm: devices });
        await waitUntil(() => e2ee()?.dataset.keys === 'ready');
        expect(e2ee()!.dataset.mode).toBe('megolm');
        expect(e2ee()!.textContent!.trim()).toBe('Encrypted, not every device verified');
        expect(e2ee()!.dataset.unverified).toBe('2');
        expect(e2ee()!.title).toBe('Not verified: occ-x, occ-y');
        expect(groupCallGrid(store).call(gridKey(ACC, VOICE))!.keys!.devices).toHaveLength(4);
        expect(codeEl()).toBeNull();
        emit(keys('ready', true));
        await waitUntil(() => e2ee()?.dataset.verified === '1');
        expect(e2ee()!.textContent!.trim()).toBe('Every device verified');
        expect(e2ee()!.title).toBe('');
        expect(codeEl()).toBeNull();
    });

    it("says a device that can't join encrypted voice in a few words (<Warning> no-e2ee)", () => {
        expect(voiceWarningText('no-e2ee')).toBe("This device can't join encrypted voice");
        expect(voiceWarningText('relay-unavailable')).toBe("Can't call: your server has no relay");
    });

    it("says the service's own words when it refused our join of the voice channel's group (<Warning> e2ee-refused)", async () => {
        const { backend, store } = await ownerRoomPage();
        const toast = vi.spyOn(store.ui, 'toast');
        backend.notify('mock', 'emit', { module: 'groupcall', name: 'Warning', args: { acc: ACC, jid: VOICE, kind: 'muxvoice', code: 'e2ee-refused', reason: 'Too many joins; try again in a minute' } });
        backend.notify('mock', 'emit', { module: 'groupcall', name: 'Warning', args: { acc: ACC, jid: VOICE, kind: 'muxvoice', code: 'e2ee-refused', reason: '' } });
        await waitUntil(() => toast.mock.calls.length >= 2);
        expect(toast.mock.calls.map(([w]) => w)).toEqual(['Too many joins; try again in a minute', 'The voice channel refused the join']);
    });

    it('joins a voice channel into the grid: kind muxvoice, "Not end-to-end encrypted", Deafen and Share screen, and the row then says we are in it', async () => {
        const { page, store, asked } = await ownerRoomPage();
        voiceRow(page, VOICE)!.querySelector<HTMLButtonElement>('button.pick')!.click();
        await waitUntil(() => store.ui.state.sheets.at(-1)?.kind === 'groupcall');
        expect(asked('groupcall', 'join')).toEqual([{ acc: ACC, jid: VOICE, video: false }]);
        const grid = await gridOf(store, VOICE);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.canScreen === true);
        await grid.updateComplete;
        const g = grid.shadowRoot!;
        expect(groupCallGrid(store).call(gridKey(ACC, VOICE))).toMatchObject({ kind: 'muxvoice', e2ee: 'none' });
        expect(g.querySelector('[data-testid="groupcall-e2ee"]')!.textContent!.trim()).toBe('Not end-to-end encrypted');
        expect(g.querySelector('[data-testid="groupcall-title"]')!.textContent).toBe('Voice');
        const actions = [...g.querySelectorAll('.controls [data-action]')].map((b) => b.getAttribute('data-action'));
        // Voice has a chat (mux-voice-0 §12): Chat before Leave.
        expect(actions).toEqual(['camera', 'mute', 'deafen', 'screen', 'chat', 'leave']);
        // Others' tiles carry their marks; Kalev's screen is not watched until asked: a line with Watch, no screen tile.
        const tile = (nick: string) => g.querySelector<AimCallTile>(`aim-call-tile[data-tile="${nick}"]`)!;
        expect(tile('mira').muted).toBe(true);
        expect(tile('kalev').sharing).toBe(true);
        expect(tile('kalev').stream).toBe('');
        expect(g.querySelectorAll('aim-call-tile')).toHaveLength(4);
        expect(g.querySelector('.share[data-share="kalev"] .who')!.textContent).toBe('kalev is sharing their screen');
        expect(g.querySelector('.share[data-share="kalev"] [data-action="watch"]')!.textContent!.trim()).toBe('Watch');
        expect(tile('pavel').menu).toBe(true);
        await waitUntil(() => voiceRow(page, VOICE)!.querySelector('.l2')?.textContent === 'You are in this call');
        expect(voiceRow(page, VOICE)!.querySelector('li[data-occupant="occ-ann"] .nick')!.textContent).toBe('ann (you)');
        // The row again brings the grid back rather than joining twice.
        store.ui.close();
        voiceRow(page, VOICE)!.querySelector<HTMLButtonElement>('button.pick')!.click();
        expect(store.ui.state.sheets.at(-1)?.kind).toBe('groupcall');
        expect(asked('groupcall', 'join')).toHaveLength(1);
    });

    it('deafens and shares the screen through the call, and the tile and the row say so', async () => {
        const { page, store, asked } = await ownerRoomPage();
        await muxVoice(store).join(ACC, VOICE);
        const grid = await gridOf(store, VOICE);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.canScreen === true);
        await grid.updateComplete;
        grid.shadowRoot!.querySelector<HTMLButtonElement>('[data-action="deafen"]')!.click();
        await waitUntil(() => asked('muxvoice', 'set_deafen').length === 1);
        expect(asked('muxvoice', 'set_deafen')[0]).toEqual({ acc: ACC, jid: VOICE, enabled: true });
        await waitUntil(() => !!voiceRow(page, VOICE)!.querySelector('li[data-occupant="occ-ann"] [data-mark="deaf"]'));
        await grid.updateComplete;
        expect(grid.shadowRoot!.querySelector('[data-action="deafen"]')!.getAttribute('aria-pressed')).toBe('true');
        expect(grid.shadowRoot!.querySelector<AimCallTile>('aim-call-tile[data-tile="self"]')!.deaf).toBe(true);
        grid.shadowRoot!.querySelector<HTMLButtonElement>('[data-action="screen"]')!.click();
        await waitUntil(() => asked('groupcall', 'set_screen_share').length === 1);
        expect(asked('groupcall', 'set_screen_share')[0]).toEqual({ acc: ACC, jid: VOICE, enabled: true });
        await waitUntil(() => !!voiceRow(page, VOICE)!.querySelector('li[data-occupant="occ-ann"] .live'));
    });

    it('watches a shared screen only when asked: Watch brings its tile up focused, Stop watching takes it away, its end too', async () => {
        const { store, asked, backend } = await ownerRoomPage();
        await muxVoice(store).join(ACC, VOICE);
        const grid = await gridOf(store, VOICE);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        await grid.updateComplete;
        const g = grid.shadowRoot!;
        const k = gridKey(ACC, VOICE);
        const kalev = () => groupCallGrid(store).call(k)!.participants.find((p) => p.nick === 'kalev')!;
        expect(kalev()).toMatchObject({ sharing: true, watching: false, screen: '' });
        g.querySelector<HTMLButtonElement>('.share[data-share="kalev"] [data-action="watch"]')!.click();
        expect(asked('groupcall', 'watch_stream')).toEqual([{ acc: ACC, jid: VOICE, occupant_id: 'occ-kalev', enabled: true }]);
        // Up once <StreamWatch> brings the stream: a tile of its own, focused, the cameras in the strip.
        await waitUntil(() => kalev().screen === 'mock-remote-grid-2');
        await grid.updateComplete;
        const screen = g.querySelector<AimCallTile>('aim-call-tile[data-screen="kalev"]')!;
        expect(screen.stream).toBe('mock-remote-grid-2');
        expect(screen.name).toBe("kalev's screen");
        expect(g.querySelector('.area')!.getAttribute('data-mode')).toBe('focus');
        expect(g.querySelector('.focus .main aim-call-tile')!.getAttribute('data-screen')).toBe('kalev');
        expect(g.querySelectorAll('.strip aim-call-tile')).toHaveLength(4);
        expect(g.querySelector('.share[data-share="kalev"] [data-action="unwatch"]')!.textContent!.trim()).toBe('Stop watching');
        // Stop watching: the screen's tile gone, the grid back.
        g.querySelector<HTMLButtonElement>('.share[data-share="kalev"] [data-action="unwatch"]')!.click();
        expect(asked('groupcall', 'watch_stream').at(-1)).toEqual({ acc: ACC, jid: VOICE, occupant_id: 'occ-kalev', enabled: false });
        await grid.updateComplete;
        expect(g.querySelector('aim-call-tile[data-screen]')).toBeNull();
        expect(g.querySelector('.area')!.getAttribute('data-mode')).toBe('grid');
        // Watched again, then Kalev stops sharing: the tile and the line go (<StreamWatch> 0, <ScreenShare> stopped).
        await groupCallGrid(store).watchStream(k, 'occ-kalev', true);
        await waitUntil(() => kalev().screen !== '');
        backend.notify('mock', 'voiceShare', { jid: VOICE, nick: 'kalev', enabled: false });
        await waitUntil(() => !kalev().sharing);
        await grid.updateComplete;
        expect(kalev()).toMatchObject({ watching: false, screen: '' });
        expect(g.querySelector('aim-call-tile[data-screen]')).toBeNull();
        expect(g.querySelector('.share')).toBeNull();
        // Pavel starts sharing: his line comes with Watch, nothing watched by itself.
        backend.notify('mock', 'voiceShare', { jid: VOICE, nick: 'pavel', enabled: true });
        await waitUntil(() => !!groupCallGrid(store).call(k)!.participants.find((p) => p.nick === 'pavel')?.sharing);
        await grid.updateComplete;
        expect(g.querySelector('.share[data-share="pavel"] [data-action="watch"]')).not.toBeNull();
        expect(g.querySelector('aim-call-tile[data-screen]')).toBeNull();
    });

    it('watches several screens, each a tile, one focused at a time; a refused watch is undone and said', async () => {
        const { store, backend } = await ownerRoomPage();
        const toast = vi.spyOn(store.ui, 'toast');
        await muxVoice(store).join(ACC, VOICE);
        const grid = await gridOf(store, VOICE);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        const k = gridKey(ACC, VOICE);
        const g = grid.shadowRoot!;
        backend.notify('mock', 'voiceShare', { jid: VOICE, nick: 'pavel', enabled: true });
        await waitUntil(() => groupCallGrid(store).call(k)!.participants.filter((p) => p.sharing).length === 2);
        await groupCallGrid(store).watchStream(k, 'occ-kalev', true);
        await waitUntil(() => groupCallGrid(store).call(k)!.participants.find((p) => p.nick === 'kalev')!.screen !== '');
        await grid.updateComplete;
        await groupCallGrid(store).watchStream(k, 'occ-pavel', true);
        await waitUntil(() => groupCallGrid(store).call(k)!.participants.find((p) => p.nick === 'pavel')!.screen !== '');
        await grid.updateComplete;
        // The newest focused, the other screen in the strip; a tap there focuses it.
        expect(g.querySelectorAll('aim-call-tile[data-screen]')).toHaveLength(2);
        expect(g.querySelector('.focus .main aim-call-tile')!.getAttribute('data-screen')).toBe('pavel');
        g.querySelector<HTMLElement>('.strip aim-call-tile[data-screen="kalev"]')!.click();
        await grid.updateComplete;
        expect(g.querySelector('.focus .main aim-call-tile')!.getAttribute('data-screen')).toBe('kalev');
        // Mira shares nothing: refused (not-sharing), undone and said.
        await groupCallGrid(store).watchStream(k, 'occ-mira', true);
        expect(groupCallGrid(store).call(k)!.participants.find((p) => p.nick === 'mira')!.watching).toBe(false);
        expect(toast).toHaveBeenCalledWith('No longer sharing', 4000);
        // Our leave ends every watch.
        await groupCallGrid(store).leave(k);
        await waitUntil(() => !groupCallGrid(store).call(k));
    });

    it("gives an owner a participant's menu that mutes, stops the camera, deafens, moves and disconnects them", async () => {
        const { page, store, asked } = await ownerRoomPage();
        await waitUntil(() => !!muxVoice(store).info(ACC, VOICE) && mux(store).can(ACC, VOICE, 'mute-members') === true && !!mux(store).channels(ACC, MUX_ROOM));
        const pavel = muxVoice(store).occupants(ACC, VOICE)!.find((o) => o.occupant_id === 'occ-pavel')!;
        const labels = voiceMenu(store, ACC, VOICE, pavel, { x: 0, y: 0 }).map((i) => i.label);
        expect(labels).toEqual(['Mute for everyone', 'Stop camera', 'Deafen', 'Move to…', 'Disconnect']);
        voiceRow(page, VOICE)!.querySelector<HTMLButtonElement>('li[data-occupant="occ-pavel"] [data-action="occupant-menu"]')!.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('pavel');
        menu.items.find((i) => i.label === 'Mute for everyone')!.run();
        await waitUntil(() => asked('muxvoice', 'moderate').length === 1);
        expect(asked('muxvoice', 'moderate')[0]).toEqual({ acc: ACC, jid: VOICE, occupant_id: 'occ-pavel', action: 'server_mute', value: true });
        // Mirrored in his item: the moderator's mute, and the menu offers Unmute.
        await waitUntil(() => !!voiceRow(page, VOICE)!.querySelector('li[data-occupant="occ-pavel"] [data-mark="server-mute"]'));
        const now = muxVoice(store).occupants(ACC, VOICE)!.find((o) => o.occupant_id === 'occ-pavel')!;
        expect(voiceMenu(store, ACC, VOICE, now, { x: 0, y: 0 })[0]!.label).toBe('Unmute for everyone');
        // Move to… lists the room's other voice channel and moves him there.
        voiceMenu(store, ACC, VOICE, now, { x: 0, y: 0 }).find((i) => i.label === 'Move to…')!.run();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Stage']);
        store.ui.state.menu!.items[0]!.run();
        await waitUntil(() => asked('muxvoice', 'moderate').length === 2);
        expect(asked('muxvoice', 'moderate')[1]).toMatchObject({ action: 'move', to: STAGE, occupant_id: 'occ-pavel' });
        await waitUntil(() => !!voiceRow(page, STAGE)?.querySelector('li[data-occupant="occ-pavel"]') && !voiceRow(page, VOICE)!.querySelector('li[data-occupant="occ-pavel"]'));
        // A stage's menu has the speaker's two.
        const liis = muxVoice(store).occupants(ACC, STAGE)!.find((o) => o.occupant_id === 'occ-liis')!;
        expect(voiceMenu(store, ACC, STAGE, liis, { x: 0, y: 0 }).map((i) => i.label)).toContain('Make speaker');
    });

    it("drops the voice call's state when leaving the room ends it (<State> ended, VJ M3 with libtacky 5c053893)", async () => {
        const { store } = await world();
        // A member (not the owner, who cannot leave): joined by the open room's join.
        await mux(store).join(ACC, MUX_ROOM);
        const page = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: MUX_ROOM });
        await waitUntil(() => (voiceRow(page, VOICE)?.querySelectorAll('li[data-occupant]').length ?? 0) === 3);
        await muxVoice(store).join(ACC, VOICE);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        await waitUntil(() => voiceRow(page, VOICE)!.querySelector('.l2')?.textContent === 'You are in this call');
        expect(await mux(store).leave(ACC, MUX_ROOM)).toBe('');
        await waitUntil(() => !groupCallGrid(store).call(gridKey(ACC, VOICE)));
        expect(muxVoice(store).inCall(ACC, VOICE)).toBe(false);
        expect(muxVoice(store).ownId(ACC, VOICE)).toBe('');
        expect(muxVoice(store).occupants(ACC, VOICE)?.some((o) => o.self || o.occupant_id === 'occ-ann') ?? false).toBe(false);
    });

    it("switches from the room's Voice to its Stage from the chat list without asking (VJ round 2)", async () => {
        const { backend, store, asked } = await world();
        backend.notify('mock', 'mux_room', { listed: [VOICE, STAGE] });
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const root = el.shadowRoot!;
        const row = (jid: string) => root.querySelector<HTMLButtonElement>(`li.mux-voice[data-jid="${jid}"] button.row`);
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!row(VOICE) && !!row(STAGE);
        });
        row(VOICE)!.click();
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        store.ui.close();
        // In Voice's call the Stage's own row stays in the list, one press away (and on the room's page).
        const stage = () => row(STAGE);
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!stage();
        });
        stage()!.click();
        await waitUntil(() => asked('groupcall', 'join').length === 2);
        expect(store.ui.state.dialog).toBeNull();
        expect(asked('groupcall', 'join').map((a) => a.jid)).toEqual([VOICE, STAGE]);
        // The info the list never read is still unread: the room came from the row.
        expect(asked('muxvoice', 'channel')).toEqual([]);
    });

    it("ends the voice call's state when a one-to-one call is answered past the page (a native Answer; libtacky 60276409 leaves voice in calls accept)", async () => {
        const { backend, store } = await ownerRoomPage();
        await muxVoice(store).join(ACC, VOICE);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        // Android's notification Answer: `calls accept` straight to the backend, no page question.
        await backend.request('calls', 'accept', { acc: ACC, sid: 'tk-native' });
        await waitUntil(() => !groupCallGrid(store).call(gridKey(ACC, VOICE)));
        expect(muxVoice(store).inCall(ACC, VOICE)).toBe(false);
        expect(muxVoice(store).occupants(ACC, VOICE)?.some((o) => o.self) ?? false).toBe(false);
        expect(store.ui.state.dialog).toBeNull();
    });

    it('follows a moderator moving us: <Moved> said in words, the call now the other channel', async () => {
        const { backend, store } = await ownerRoomPage();
        const toast = vi.spyOn(store.ui, 'toast');
        await muxVoice(store).join(ACC, VOICE);
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, VOICE))?.phase === 'live');
        await waitUntil(() => !!muxVoice(store).info(ACC, STAGE));
        backend.notify('mock', 'voiceMoved', { jid: VOICE, to: STAGE });
        await waitUntil(() => groupCallGrid(store).call(gridKey(ACC, STAGE))?.phase === 'live');
        expect(groupCallGrid(store).call(gridKey(ACC, VOICE))).toBeNull();
        expect(toast).toHaveBeenCalledWith('A moderator moved you to Stage', 5000);
        expect(muxVoice(store).inCall(ACC, STAGE)).toBe(true);
        expect(muxVoice(store).inCall(ACC, VOICE)).toBe(false);
        // Deafened there, moved back: deafened and muted here from the first word on, and the microphone back with the undeafen.
        const grid = groupCallGrid(store);
        await grid.toggleDeafen(gridKey(ACC, STAGE));
        await waitUntil(() => !!grid.call(gridKey(ACC, STAGE))?.voice?.self_deaf);
        const seen: unknown[] = [];
        grid.subscribe(() => {
            const c = grid.call(gridKey(ACC, VOICE));
            if (c) seen.push([c.muted, c.voice?.self_deaf, c.camera]);
        });
        backend.notify('mock', 'voiceMoved', { jid: STAGE, to: VOICE });
        await waitUntil(() => grid.call(gridKey(ACC, VOICE))?.phase === 'live');
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((x) => JSON.stringify(x) === '[true,true,false]')).toBe(true);
        await grid.toggleDeafen(gridKey(ACC, VOICE));
        await waitUntil(() => grid.call(gridKey(ACC, VOICE))?.muted === false);
    });
});

/** A transport answering only what boots the store and what each case says. */
class VoiceTransport extends FakeTransport {
    answers: Record<string, JsonValue | Error> = {};
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, , token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const base: Record<string, JsonValue> = { 'storage.status': 'plaintext', 'audio.engine': 'native', 'account.list': [ACC], 'audio.enumerate_devices': { capture: [], playback: [] }, 'video.enumerate_cameras': [] };
        const key = `${module}.${method}`;
        const v = key in this.answers ? this.answers[key]! : key in base ? base[key]! : key.endsWith('.list') || key.endsWith('.get') ? [] : '';
        queueMicrotask(() => this.deliver(v instanceof Error ? ['error', token, v.message] : ['result', token, v]));
    }
}

async function answered(answers: Record<string, JsonValue | Error> = {}) {
    const transport = new VoiceTransport();
    transport.answers = answers;
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    return { transport, store };
}

function live(extra: Record<string, JsonValue> = {}): Record<string, JsonValue> {
    return {
        acc: ACC,
        jid: VOICE,
        chat: VOICE,
        kind: 'muxvoice',
        phase: 'live',
        count: 2,
        hosted: false,
        video: false,
        camera: false,
        since: 1_700_000_000_000_000,
        reason: '',
        warning: '',
        preview: {},
        e2ee: 'none',
        muted: false,
        voice: { occupant_id: 'me', self_mute: false, self_deaf: false, server_mute: false, server_deaf: false, camera: false, screen: false, hand: false, speaker: false, since: 0 },
        participants: [{ nick: 'pavel', jid: '', joined: true, leg: 'active', video: false, stream: '', reason: '', warning: '', occupant_id: 'op', voice: { occupant_id: 'op', self_deaf: true } }],
        ...extra,
    };
}

describe('a voice call against a transport the test answers', () => {
    it('keeps the microphone off when a moderator holds it, and says so', async () => {
        const { transport, store } = await answered({ 'groupcall.set_mute': new Error('groupcall.set_mute: not-allowed: muted by a moderator') });
        const toast = vi.spyOn(store.ui, 'toast');
        transport.event('groupcall', 'State', live({ muted: true, voice: { occupant_id: 'me', server_mute: true, server_mute_by: 'op' } }));
        await flush();
        const grid = groupCallGrid(store);
        const k = gridKey(ACC, VOICE);
        expect(grid.call(k)!.muted).toBe(true);
        grid.toggleMute(k);
        expect(transport.calls('groupcall', 'set_mute').at(-1)![0]).toEqual({ acc: ACC, jid: VOICE, enabled: false });
        await waitUntil(() => toast.mock.calls.length > 0);
        expect(grid.call(k)!.muted).toBe(true);
        expect(toast).toHaveBeenCalledWith('A moderator muted you', 4000);
    });

    it('says when a moderator mutes us and when they let us speak again, once each (interop #57)', async () => {
        const { transport, store } = await answered();
        const toast = vi.spyOn(store.ui, 'toast');
        const said = () => toast.mock.calls.map(([w]) => w);
        transport.event('groupcall', 'State', live());
        await flush();
        expect(said()).toEqual([]);
        const held = { occupant_id: 'me', server_mute: true, server_mute_by: 'op' };
        transport.event('groupcall', 'State', live({ muted: true, voice: held }));
        // Another State with the mute still on (someone else's hand) says nothing more.
        transport.event('groupcall', 'State', live({ muted: true, voice: { ...held, hand: true } }));
        await flush();
        expect(said()).toEqual(['A moderator muted you']);
        transport.event('groupcall', 'State', live({ muted: true }));
        await flush();
        expect(said()).toEqual(['A moderator muted you', 'A moderator let you speak again']);
        // A call left and joined again starts with nothing held.
        transport.event('groupcall', 'State', live({ phase: 'ended' }));
        transport.event('groupcall', 'State', live());
        await flush();
        expect(said()).toHaveLength(2);
    });

    it('mutes us with Deafen and puts the microphone back as it was with Undeafen (VJ M1)', async () => {
        const { transport, store } = await answered();
        transport.event('groupcall', 'State', live());
        await flush();
        const grid = groupCallGrid(store);
        const k = gridKey(ACC, VOICE);
        const deafens = () => transport.calls('muxvoice', 'set_deafen').map(([a]) => a.enabled);
        const said = (self_deaf: boolean, muted: boolean) => live({ muted, voice: { occupant_id: 'me', self_deaf, self_mute: muted } });
        const asking = grid.toggleDeafen(k);
        // At once, before libtacky answers.
        expect(grid.call(k)).toMatchObject({ muted: true, voice: { self_deaf: true } });
        await asking;
        transport.event('groupcall', 'State', said(true, true));
        await grid.toggleDeafen(k);
        // What it was before is libtacky's to say, after a moderator's move too.
        expect(grid.call(k)).toMatchObject({ muted: true, voice: { self_deaf: false } });
        transport.event('groupcall', 'State', said(false, false));
        expect(grid.call(k)!.muted).toBe(false);
        expect(deafens()).toEqual([true, false]);
        expect(transport.calls('groupcall', 'set_mute')).toEqual([]);
        // Refused: as it was.
        transport.answers['muxvoice.set_deafen'] = new Error('no');
        await grid.toggleDeafen(k);
        expect(grid.call(k)).toMatchObject({ muted: false, voice: { self_deaf: false } });
    });

    describe('a moderator moves us in the browser, whose page holds the microphone (libtacky 1.5)', () => {
        /** Every track the page ever opened, with each time its `enabled` changed and what it was as it went onto a connection. */
        async function moved(stood: { muted?: boolean; deaf?: boolean }) {
            const log: string[] = [];
            const mics: { enabled: boolean }[] = [];
            const asked: MediaStreamConstraints[] = [];
            class Track {
                #on = true;
                readyState = 'live';
                constructor(readonly kind: string) {}
                get enabled() {
                    return this.#on;
                }
                set enabled(v: boolean) {
                    this.#on = v;
                    log.push(`${this.kind} ${v ? 'on' : 'off'}`);
                }
                stop() {}
                getSettings = () => ({});
                addEventListener() {}
            }
            vi.stubGlobal('RTCPeerConnection', class {
                localDescription = null;
                signalingState = 'stable';
                addTransceiver(x: Track | string) {
                    if (typeof x !== 'string') log.push(`sent ${x.kind} ${x.enabled ? 'on' : 'off'}`);
                    return { sender: {} };
                }
                addTrack(x: Track) {
                    log.push(`sent ${x.kind} ${x.enabled ? 'on' : 'off'}`);
                }
                getSenders = () => [];
                getTransceivers = () => [];
                addEventListener() {}
                async createOffer() {
                    return { type: 'offer', sdp: '' };
                }
                async setLocalDescription() {}
                close() {}
            });
            const Base = MediaStream as unknown as new () => object;
            const getUserMedia = async (c: MediaStreamConstraints) => {
                asked.push(c);
                const mic = new Track('audio');
                mics.push(mic);
                const tracks = [mic, ...(c.video ? [new Track('video')] : [])];
                return Object.assign(new Base(), { getTracks: () => tracks, getAudioTracks: () => tracks.filter((x) => x.kind === 'audio'), getVideoTracks: () => tracks.filter((x) => x.kind === 'video') });
            };
            Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {} } });
            const { transport, store } = await answered({ 'audio.engine': 'remote' });
            await waitUntil(() => store.state.mediaEngine === 'remote');
            const grid = groupCallGrid(store);
            const open = (jid: string) => transport.event('calls', 'MediaOpen', { acc: ACC, sid: `${jid}#pub`, role: 'offer', video: false, sfu: 'publisher', ice_servers: [] });
            transport.event('groupcall', 'State', live());
            open(VOICE);
            await waitUntil(() => log.includes('sent audio on'));
            const from = gridKey(ACC, VOICE);
            if (stood.deaf) await grid.toggleDeafen(from);
            else if (stood.muted) grid.toggleMute(from);
            log.length = 0;
            // As libtacky tells a move: out of the one, <Moved>, the first <State> of the other, its connections.
            const muted = !!stood.muted || !!stood.deaf;
            transport.event('calls', 'MediaClose', { acc: ACC, sid: `${VOICE}#pub` });
            transport.event('groupcall', 'State', live({ phase: 'idle' }));
            transport.event('groupcall', 'Left', { acc: ACC, jid: VOICE, kind: 'muxvoice', reason: '' });
            transport.event('muxvoice', 'Moved', { acc: ACC, jid: VOICE, to: STAGE, by: 'op' });
            transport.event('groupcall', 'State', live({ jid: STAGE, chat: STAGE, phase: 'joining', muted, voice: { occupant_id: 'me', self_mute: muted, self_deaf: !!stood.deaf } }));
            const first = grid.call(gridKey(ACC, STAGE))!;
            open(STAGE);
            await waitUntil(() => log.some((x) => x.startsWith('sent audio')));
            return { transport, store, grid, log, mics, asked, first, k: gridKey(ACC, STAGE) };
        }

        afterEach(() => {
            vi.unstubAllGlobals();
            delete (navigator as unknown as Record<string, unknown>).mediaDevices;
        });

        it.each([
            ['muted', { muted: true }],
            ['deafened', { deaf: true }],
        ])('%s: the new channel\u2019s microphone is off before it goes on a connection, and stays off; the buttons say so; no camera is asked for', async (_what, stood) => {
            const w = await moved(stood);
            expect(w.first).toMatchObject({ phase: 'joining', muted: true, camera: false, voice: { self_deaf: 'deaf' in stood } });
            expect(w.log.slice(0, 2)).toEqual(['audio off', 'sent audio off']);
            expect(w.log.filter((x) => x.endsWith(' on'))).toEqual([]);
            expect(w.asked.map((c) => !!c.video)).toEqual([false, false]);
            // In the call: nothing opens it.
            const now = (over: Record<string, JsonValue>) => w.transport.event('groupcall', 'State', live({ jid: STAGE, chat: STAGE, voice: { occupant_id: 'me' }, ...over }));
            now({ muted: true });
            await flush();
            expect(w.log.filter((x) => x.endsWith(' on'))).toEqual([]);
            expect(w.mics.at(-1)!.enabled).toBe(false);
            // Until the person does, or the undeafen, which libtacky's <State> says.
            if ('deaf' in stood) {
                now({ muted: true, voice: { occupant_id: 'me', self_deaf: true } });
                await w.grid.toggleDeafen(w.k);
                expect(w.mics.at(-1)!.enabled).toBe(false);
                now({ muted: false });
            } else w.grid.toggleMute(w.k);
            expect(w.mics.at(-1)!.enabled).toBe(true);
            expect(w.grid.call(w.k)!.muted).toBe(false);
        });

        it('live before: live in the new one', async () => {
            const w = await moved({});
            expect(w.first.muted).toBe(false);
            expect(w.mics.at(-1)!.enabled).toBe(true);
        });
    });

    it('asks before a channel whose encryption was weakened is joined (<Warning> e2ee-downgrade): no means no join, Join anyway joins with allow_downgrade', async () => {
        const info = { room: MUX_ROOM, name: 'Voice', transport: 'livekit', participants: 2, max: 25, video: true, screen: true, stage: false, e2ee: 'pairwise' };
        const { transport, store } = await answered({ 'muxvoice.channel': info });
        type Ask = { type: string; title: string; confirm?: string; resolve: (ok: boolean) => void };
        const ask = () => store.ui.state.dialog as unknown as Ask | null;
        const toast = vi.spyOn(store.ui, 'toast');
        muxVoice(store);
        const refused = { acc: ACC, jid: VOICE, kind: 'muxvoice', code: 'e2ee-downgrade', pinned: 'megolm', reason: "the voice channel's encryption is weaker than before (megolm before, pairwise now)" };
        transport.event('groupcall', 'Warning', refused);
        await waitUntil(() => ask()?.type === 'confirm');
        expect(ask()!.title).toBe("This channel's encryption was weakened");
        expect(ask()!.confirm).toBe('Join anyway');
        ask()!.resolve(false);
        await flush();
        expect(transport.calls('groupcall', 'join')).toEqual([]);
        transport.event('groupcall', 'Warning', refused);
        await waitUntil(() => ask()?.type === 'confirm');
        ask()!.resolve(true);
        await waitUntil(() => transport.calls('groupcall', 'join').length === 1);
        expect(transport.calls('groupcall', 'join')[0]![0]).toEqual({ acc: ACC, jid: VOICE, video: false, allow_downgrade: true });
        // Never a toast of libtacky's words beside the question.
        expect(toast).not.toHaveBeenCalled();
    });

    it.each(['no-e2ee', 'e2ee-downgrade'])('a voice channel without encryption is not joined, and the reason is said, with nothing to press (<Warning> %s)', async (code) => {
        const info = { room: MUX_ROOM, name: 'Voice', transport: 'livekit', participants: 2, max: 25, video: true, screen: true, stage: false, e2ee: 'none' };
        const { transport, store } = await answered({ 'muxvoice.channel': info });
        const toast = vi.spyOn(store.ui, 'toast');
        muxVoice(store);
        transport.event('groupcall', 'Warning', { acc: ACC, jid: VOICE, kind: 'muxvoice', code, reason: "this voice channel's media is not encrypted; an admin of the room can turn its encryption on" });
        transport.event('groupcall', 'Left', { acc: ACC, jid: VOICE, kind: 'muxvoice', reason: 'failed' });
        await waitUntil(() => toast.mock.calls.length > 0);
        expect(toast.mock.calls).toEqual([['This voice channel is not encrypted.', 5000]]);
        expect(store.ui.state.dialog).toBeNull();
        expect(transport.calls('groupcall', 'join')).toEqual([]);
    });

    it('says a track left out of an encrypted call once, in a few words (<Warning> e2ee-track)', async () => {
        const { transport, store } = await answered();
        const toast = vi.spyOn(store.ui, 'toast');
        muxVoice(store);
        groupCallGrid(store);
        transport.event('groupcall', 'State', live({ e2ee: 'pairwise' }));
        transport.event('groupcall', 'Warning', { acc: ACC, jid: VOICE, kind: 'muxvoice', code: 'e2ee-track', track: 'camera', reason: 'the camera was not shared: its encryption failed' });
        transport.event('groupcall', 'Warning', { acc: ACC, jid: VOICE, kind: 'matrixrtc', code: 'e2ee-track', track: 'screen', reason: 'the screen was not shared: its encryption failed' });
        await flush();
        expect(toast.mock.calls).toEqual([
            ['Camera not shared: encryption failed', 5000],
            ['Screen not shared: encryption failed', 5000],
        ]);
    });

    it('runs one call at a time: joining voice during a one-to-one call asks first and ends it, and so does answering one while in voice (VJ M2)', async () => {
        const { transport, store } = await answered();
        type Ask = { type: string; title: string; resolve: (ok: boolean) => void };
        const ask = () => store.ui.state.dialog as unknown as Ask | null;
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'in', from: 'pavel@another.im', video: false });
        transport.event('calls', 'Active', { acc: ACC, sid: 'in' });
        await flush();
        expect(store.state.calls.in!.state).toBe('active');
        // Kept: no join, the call goes on.
        const kept = muxVoice(store).join(ACC, VOICE);
        await waitUntil(() => ask()?.type === 'confirm');
        expect(ask()!.title).toBe('Leave the current call?');
        ask()!.resolve(false);
        expect(await kept).toBe(false);
        expect(transport.calls('groupcall', 'join')).toEqual([]);
        expect(store.state.calls.in!.state).toBe('active');
        // Left: the one-to-one call ends, then the voice join goes.
        const left = muxVoice(store).join(ACC, VOICE);
        await waitUntil(() => ask()?.type === 'confirm');
        ask()!.resolve(true);
        expect(await left).toBe(true);
        expect(transport.calls('calls', 'hangup').map(([a]) => a.sid)).toEqual(['in']);
        expect(store.state.calls.in!.state).toBe('ended');
        expect(transport.calls('groupcall', 'join').map(([a]) => a.jid)).toEqual([VOICE]);
        // In voice now; a one-to-one call rings and is answered: voice is left first.
        transport.event('groupcall', 'State', live());
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'in2', from: 'mira@another.im', video: false });
        await flush();
        store.callAction('in2', 'accept');
        await waitUntil(() => ask()?.type === 'confirm');
        expect(transport.calls('calls', 'accept')).toEqual([]);
        ask()!.resolve(true);
        await waitUntil(() => transport.calls('calls', 'accept').length === 1);
        expect(transport.calls('groupcall', 'leave').map(([a]) => a.jid)).toEqual([VOICE]);
    });

    it('offers Share screen where the backend says it captures one, and on the web page where it has getDisplayMedia; in the call and in its menu', async () => {
        const info = { room: MUX_ROOM, name: 'Voice', transport: 'livekit', participants: 2, max: 25, video: true, screen: true, stage: false, e2ee: 'none' };
        const md = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
        for (const [engine, captures, display, offered] of [
            ['native', true, false, true],
            // The phone's, and the Windows and macOS apps'.
            ['native', false, false, false],
            ['remote', false, true, true],
            ['remote', false, false, false],
        ] as const) {
            Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: display ? { getDisplayMedia: () => Promise.reject(new Error('no')) } : {} });
            const { transport, store } = await answered({ 'audio.engine': engine, 'muxvoice.channel': info, 'calls.status': { media: {}, backends: {}, screen: captures } });
            transport.event('groupcall', 'State', live());
            await flush();
            const el = await mount<AimGroupCallView>('aim-group-call-view', { store, key: gridKey(ACC, VOICE) });
            await waitUntil(() => !!muxVoice(store).info(ACC, VOICE) && transport.calls('calls', 'status').length > 0);
            await flush();
            await el.updateComplete;
            expect(!!el.shadowRoot!.querySelector('.controls [data-action="screen"]'), `${engine} ${captures} ${display}`).toBe(offered);
            expect(liveChannelMenu(store, ACC, VOICE, MUX_ROOM).some((i) => 'label' in i && i.label === 'Share screen'), `the menu, ${engine} ${captures} ${display}`).toBe(offered);
            el.remove();
        }
        if (md) Object.defineProperty(navigator, 'mediaDevices', md);
        else delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    });

    it('shares the screen from the web page: picked inside the click, then set_screen_share; the picker closed shares nothing', async () => {
        // The grid's hook on the page's screen ending (the browser's own Stop), caught as the store makes it.
        let ended: ((acc: string, why: string) => void) | null = null;
        const hook = Calls.prototype.onScreenEnded;
        vi.spyOn(Calls.prototype, 'onScreenEnded').mockImplementation(function (this: Calls, fn) {
            ended = fn;
            return hook.call(this, fn);
        });
        const { transport, store } = await answered({ 'audio.engine': 'remote' });
        transport.event('groupcall', 'State', live());
        await flush();
        const grid = groupCallGrid(store);
        const k = gridKey(ACC, VOICE);
        const toast = vi.spyOn(store.ui, 'toast');
        const pick = vi.spyOn(store.callEngine, 'pickScreen');
        const drop = vi.spyOn(store.callEngine, 'dropScreen');
        const shares = () => transport.calls('groupcall', 'set_screen_share').map(([a]) => a.enabled);
        // Closed picker: nothing asked of libtacky, nothing said.
        pick.mockRejectedValueOnce(Object.assign(new Error('closed'), { name: 'NotAllowedError' }));
        await grid.toggleScreen(k);
        expect(shares()).toEqual([]);
        expect(grid.call(k)!.screen).toBe(false);
        expect(toast).not.toHaveBeenCalled();
        // Picked: shared.
        pick.mockResolvedValueOnce(false);
        await grid.toggleScreen(k);
        expect(pick).toHaveBeenCalledWith(ACC);
        expect(shares()).toEqual([true]);
        expect(transport.calls('groupcall', 'set_screen_share')[0]![0]).not.toHaveProperty('audio');
        expect(grid.call(k)!.screen).toBe(true);
        // Stopped from the browser's own bar: the share off at libtacky, quietly.
        ended!(ACC, '');
        await flush();
        expect(shares()).toEqual([true, false]);
        expect(grid.call(k)!.screen).toBe(false);
        expect(toast).not.toHaveBeenCalled();
        expect(drop).not.toHaveBeenCalled();
        // Picked with its sound (a tab's): set_screen_share audio 1, and off again.
        pick.mockResolvedValueOnce(true);
        await grid.toggleScreen(k);
        expect(transport.calls('groupcall', 'set_screen_share').at(-1)![0]).toEqual({ acc: ACC, jid: VOICE, enabled: true, audio: true });
        await grid.toggleScreen(k);
        expect(shares()).toEqual([true, false, true, false]);
        // Refused by libtacky: the picked screen let go, and said.
        transport.answers['groupcall.set_screen_share'] = new Error('groupcall.set_screen_share: not-allowed: a moderator stopped your screen sharing');
        pick.mockResolvedValueOnce(false);
        await grid.toggleScreen(k);
        expect(drop).toHaveBeenCalledWith(ACC);
        expect(grid.call(k)!.screen).toBe(false);
        expect(toast).toHaveBeenCalledTimes(1);
    });

    it("takes libtacky's word for what is watched: a <State> row's watching and screen, <StreamWatch> up and down, <ScreenShare>", async () => {
        const { transport, store } = await answered();
        const k = gridKey(ACC, VOICE);
        const sharer = (extra: Record<string, JsonValue>) => live({ participants: [{ nick: 'pavel', jid: '', joined: true, leg: 'active', video: false, stream: '', reason: '', warning: '', occupant_id: 'op', voice: { occupant_id: 'op', screen: true }, ...extra }] });
        const pavel = () => groupCallGrid(store).call(k)!.participants[0]!;
        transport.event('groupcall', 'State', sharer({ watching: true, screen: 'TR_s' }));
        await flush();
        expect(pavel()).toMatchObject({ sharing: true, watching: true, screen: 'TR_s' });
        transport.event('groupcall', 'StreamWatch', { acc: ACC, jid: VOICE, nick: 'pavel', occupant_id: 'op', watching: false, stream: '' });
        transport.event('groupcall', 'State', sharer({}));
        await flush();
        expect(pavel()).toMatchObject({ sharing: true, watching: false, screen: '' });
        // The stream said before the next <State>: drawn at once.
        transport.event('groupcall', 'StreamWatch', { acc: ACC, jid: VOICE, nick: 'pavel', occupant_id: 'op', watching: true, stream: 'TR_t' });
        await flush();
        expect(pavel()).toMatchObject({ watching: true, screen: 'TR_t' });
        // A share <ScreenShare> stops ends the watching with it.
        transport.event('groupcall', 'ScreenShare', { acc: ACC, jid: VOICE, nick: 'pavel', peer: '', sid: 'op', enabled: false, self: false });
        transport.event('groupcall', 'State', live());
        await flush();
        expect(pavel()).toMatchObject({ sharing: false, watching: false, screen: '' });
        // <ScreenShare> alone says someone shares before the occupancy does.
        transport.event('groupcall', 'ScreenShare', { acc: ACC, jid: VOICE, nick: 'pavel', peer: '', sid: 'op', enabled: true, self: false });
        await flush();
        expect(pavel()).toMatchObject({ sharing: true, watching: false });
        // Two members with one nick: <StreamWatch> goes to the tile its occupant id names, and Watch names that one.
        const twin = (id: string) => ({ nick: 'pavel', jid: '', joined: true, leg: 'active', video: false, stream: '', reason: '', warning: '', occupant_id: id, voice: { occupant_id: id, screen: true } });
        transport.event('groupcall', 'State', live({ participants: [twin('op'), twin('op2')] }));
        transport.event('groupcall', 'StreamWatch', { acc: ACC, jid: VOICE, nick: 'pavel', occupant_id: 'op2', watching: true, stream: 'TR_2' });
        await flush();
        const rows = () => groupCallGrid(store).call(k)!.participants.map((p) => [p.occupantId, p.watching, p.screen]);
        expect(rows()).toEqual([
            ['op', false, ''],
            ['op2', true, 'TR_2'],
        ]);
        await groupCallGrid(store).watchStream(k, 'op', true);
        expect(transport.calls('groupcall', 'watch_stream').at(-1)![0]).toEqual({ acc: ACC, jid: VOICE, occupant_id: 'op', enabled: true });
    });

    it('stops a picked screen that no <MediaAddScreen> took when the call ends', async () => {
        const { transport, store } = await answered({ 'audio.engine': 'remote' });
        transport.event('groupcall', 'State', live());
        await flush();
        const drop = vi.spyOn(store.callEngine, 'dropScreen');
        transport.event('groupcall', 'State', live({ phase: 'ended', participants: [] }));
        await flush();
        expect(groupCallGrid(store).call(gridKey(ACC, VOICE))).toBeNull();
        expect(drop).toHaveBeenCalledWith(ACC);
    });

    it('tells two members with one nick apart by occupant id: who shares, and whose watch a stopped share ends', async () => {
        const { transport, store } = await answered();
        const k = gridKey(ACC, VOICE);
        const twin = (id: string) => ({ nick: 'pavel', jid: '', joined: true, leg: 'active', video: false, stream: '', reason: '', warning: '', occupant_id: id, voice: { occupant_id: id } });
        transport.event('groupcall', 'State', live({ participants: [twin('op'), twin('op2')] }));
        await flush();
        const rows = () => groupCallGrid(store).call(k)!.participants.map((p) => [p.occupantId, p.sharing, p.watching, p.screen]);
        // <ScreenShare> names the sharer by its sid (their occupant id): the twin is not sharing.
        transport.event('groupcall', 'ScreenShare', { acc: ACC, jid: VOICE, kind: 'muxvoice', nick: 'pavel', peer: '', sid: 'op2', enabled: true, self: false });
        await flush();
        expect(rows()).toEqual([
            ['op', false, false, ''],
            ['op2', true, false, ''],
        ]);
        // Both share and both are watched; op stops: only op's watch ends.
        transport.event('groupcall', 'ScreenShare', { acc: ACC, jid: VOICE, kind: 'muxvoice', nick: 'pavel', peer: '', sid: 'op', enabled: true, self: false });
        transport.event('groupcall', 'StreamWatch', { acc: ACC, jid: VOICE, nick: 'pavel', occupant_id: 'op', watching: true, stream: 'TR_1' });
        transport.event('groupcall', 'StreamWatch', { acc: ACC, jid: VOICE, nick: 'pavel', occupant_id: 'op2', watching: true, stream: 'TR_2' });
        transport.event('groupcall', 'ScreenShare', { acc: ACC, jid: VOICE, kind: 'muxvoice', nick: 'pavel', peer: '', sid: 'op', enabled: false, self: false });
        await flush();
        expect(rows()).toEqual([
            ['op', false, false, ''],
            ['op2', true, true, 'TR_2'],
        ]);
    });

    it('asks before "Call again" while in voice, and leaves nothing when the caller hangs up while the question is open (VJ round 2)', async () => {
        const { transport, store } = await answered();
        type Ask = { type: string; title: string; resolve: (ok: boolean) => void };
        const ask = () => store.ui.state.dialog as unknown as Ask | null;
        transport.event('groupcall', 'State', live());
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'old', from: 'pavel@another.im', video: false });
        transport.event('calls', 'Ended', { acc: ACC, sid: 'old' });
        await flush();
        store.callAction('old', 'again');
        await waitUntil(() => ask()?.type === 'confirm');
        expect(ask()!.title).toBe('Leave the current call?');
        ask()!.resolve(false);
        await flush();
        expect(transport.calls('groupcall', 'leave')).toEqual([]);
        // An incoming call answered, then hung up by the caller while we read the question.
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'in3', from: 'mira@another.im', video: false });
        await flush();
        store.callAction('in3', 'accept');
        await waitUntil(() => ask()?.type === 'confirm');
        transport.event('calls', 'Ended', { acc: ACC, sid: 'in3' });
        await flush();
        ask()!.resolve(true);
        await flush();
        await flush();
        expect(transport.calls('groupcall', 'leave')).toEqual([]);
        expect(transport.calls('calls', 'accept')).toEqual([]);
        expect(groupCallGrid(store).call(gridKey(ACC, VOICE))).not.toBeNull();
    });

    it('asks a failed channel lookup again after a while and at a reconnect (VJ round 2)', async () => {
        const { transport, store } = await answered({ 'muxvoice.channel': new Error('muxvoice.channel: remote-server-timeout') });
        const v = muxVoice(store);
        let now = 1_000_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        v.info(ACC, VOICE);
        await waitUntil(() => transport.calls('muxvoice', 'channel').length === 1);
        await flush();
        v.info(ACC, VOICE);
        expect(transport.calls('muxvoice', 'channel')).toHaveLength(1);
        now += INFO_RETRY_MS;
        v.info(ACC, VOICE);
        await waitUntil(() => transport.calls('muxvoice', 'channel').length === 2);
        await flush();
        v.info(ACC, VOICE);
        expect(transport.calls('muxvoice', 'channel')).toHaveLength(2);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        v.info(ACC, VOICE);
        await waitUntil(() => transport.calls('muxvoice', 'channel').length === 3);
    });

    it("raises our hand on a stage until we are a speaker, and the tiles show the others' deafened marks", async () => {
        const { transport, store } = await answered({ 'muxvoice.channel': { room: MUX_ROOM, name: 'Stage', transport: 'livekit', participants: 2, max: 25, video: false, screen: false, stage: true, e2ee: 'none' } });
        transport.event('groupcall', 'State', live());
        await flush();
        const k = gridKey(ACC, VOICE);
        const el = await mount<AimGroupCallView>('aim-group-call-view', { store, key: k });
        await waitUntil(() => !!muxVoice(store).info(ACC, VOICE));
        await el.updateComplete;
        const g = el.shadowRoot!;
        // No camera and no screen on this channel; the hand, as audience.
        expect([...g.querySelectorAll('.controls [data-action]')].map((b) => b.getAttribute('data-action'))).toEqual(['mute', 'deafen', 'hand', 'leave']);
        expect(g.querySelector<AimCallTile>('aim-call-tile[data-tile="pavel"]')!.deaf).toBe(true);
        g.querySelector<HTMLButtonElement>('[data-action="hand"]')!.click();
        await flush();
        expect(transport.calls('muxvoice', 'set_hand').at(-1)![0]).toEqual({ acc: ACC, jid: VOICE, raised: true });
        transport.event('groupcall', 'State', live({ voice: { occupant_id: 'me', speaker: true } }));
        await flush();
        await el.updateComplete;
        expect(g.querySelector('[data-action="hand"]')).toBeNull();
    });

    it('says a refused join in words (<Warning> code), and no menu for a member without the rights', async () => {
        const { transport, store } = await answered({ 'mux.permissions': { version: '1', allow: ['view', 'connect', 'speak'] } });
        const toast = vi.spyOn(store.ui, 'toast');
        transport.event('groupcall', 'Warning', { acc: ACC, jid: VOICE, kind: 'muxvoice', code: 'channel-full', reason: 'channel-full' });
        transport.event('groupcall', 'Warning', { acc: ACC, jid: 'room@conference.example', reason: 'a Muji warning' });
        // The media server's own refusal (libtacky 1.5-rc7), before the call came up and after.
        const refused = (more: Record<string, JsonValue> = {}) =>
            transport.event('groupcall', 'Warning', { acc: ACC, jid: VOICE, kind: 'muxvoice', code: 'sfu-refused', reason: "the call's server dropped us (the browser could not open the WebSocket (1006))", ...more });
        transport.event('groupcall', 'State', live({ phase: 'joining', voice: { occupant_id: 'me' } }));
        refused();
        refused({ status: 403 });
        transport.event('groupcall', 'State', live({ voice: { occupant_id: 'me' } }));
        transport.event('groupcall', 'State', live({ phase: 'joining', voice: { occupant_id: 'me' } }));
        refused({ status: 500 });
        transport.event('groupcall', 'State', live({ phase: 'ended' }));
        await flush();
        expect(toast.mock.calls).toEqual([
            ['The voice channel is full', 5000],
            ['Could not join the call. It may be full, try again later.', 5000],
            ['Could not join the call: its server refused it.', 5000],
            ['The call was lost: its server is not reachable.', 5000],
        ]);
        mux(store).permissions(ACC, VOICE);
        await waitUntil(() => mux(store).permissions(ACC, VOICE) !== null);
        const o = occupantOf({ occupant_id: 'op', nick: 'pavel' } as unknown as JsonValue)!;
        expect(voiceMenu(store, ACC, VOICE, o, { x: 0, y: 0 })).toEqual([]);
    });
});

describe('a "come to voice" invite', () => {
    function invite(over: Record<string, JsonValue> = {}): Message {
        return {
            id: 'inv-1',
            timestamp: 5,
            from: 'pavel@another.im',
            is_outgoing: false,
            body: 'Come to Voice',
            content: { type: 'call_invite', room: VOICE, id: 'x1', inviter: 'pavel@another.im', video: false, state: 'pending', active: false, voice: true, ...over },
        } as unknown as Message;
    }

    it('is read as a voice invite; drawn without asking the channel, its address shown; Join asks then and joins only a voice channel with a media server (VJ L2, L3)', async () => {
        expect(callInvite(invite())).toMatchObject({ room: VOICE, voice: true });
        expect(callInvite({ ...invite(), content: { ...invite().content!, voice: undefined } } as unknown as Message)!.voice).toBeUndefined();
        const form = (transportWord: string) => ({ room: MUX_ROOM, name: 'Voice', transport: transportWord, participants: 1, max: 25, video: true, screen: true, stage: false, e2ee: 'none' });
        for (const [answer, joins, words] of [
            [form('livekit'), true, ''],
            [form('none'), false, 'Voice is unavailable right now'],
            [new Error('muxvoice.channel: item-not-found'), false, 'Not a voice channel'],
        ] as const) {
            const { transport, store } = await answered({ 'muxvoice.channel': answer as JsonValue | Error });
            const toast = vi.spyOn(store.ui, 'toast');
            const el = await mount<AimCallInviteRow>('aim-call-invite-row', { store, acc: ACC, chat: MUX_ROOM, message: invite() });
            await flush();
            await el.updateComplete;
            const r = el.shadowRoot!;
            expect(r.querySelector('.title')!.textContent).toBe('Voice channel');
            expect(r.querySelector('.channel-address')!.textContent).toBe(VOICE);
            // Nothing asked of a JID the inviter chose just to draw the card.
            expect(transport.calls('muxvoice', 'channel')).toEqual([]);
            r.querySelector<HTMLButtonElement>('[data-action="join"]')!.click();
            await waitUntil(() => transport.calls('muxvoice', 'channel').length === 1);
            await flush();
            await flush();
            if (joins) {
                await waitUntil(() => transport.calls('groupcall', 'join').length === 1);
                expect(transport.calls('groupcall', 'join')[0]![0]).toMatchObject({ acc: ACC, chat: MUX_ROOM, message_id: 'inv-1' });
                await el.updateComplete;
                expect(r.querySelector('.channel-name')!.textContent).toBe('Voice');
            } else {
                await waitUntil(() => toast.mock.calls.length > 0);
                expect(toast.mock.calls[0]![0]).toBe(words);
                expect(transport.calls('groupcall', 'join')).toEqual([]);
            }
            el.remove();
        }
    });

    it('asks a failed channel once: a render after it sends nothing (VJ L2)', async () => {
        const { transport, store } = await answered({ 'muxvoice.channel': new Error('muxvoice.channel: remote-server-not-found') });
        const v = muxVoice(store);
        expect(v.info(ACC, 'gone.voice@elsewhere.example')).toBeNull();
        await waitUntil(() => transport.calls('muxvoice', 'channel').length === 1);
        await flush();
        for (let n = 0; n < 5; n++) expect(v.info(ACC, 'gone.voice@elsewhere.example')).toBeNull();
        await flush();
        expect(transport.calls('muxvoice', 'channel')).toHaveLength(1);
        // A press asks again.
        expect(await v.resolve(ACC, 'gone.voice@elsewhere.example')).toBeNull();
        expect(transport.calls('muxvoice', 'channel')).toHaveLength(2);
    });
});
