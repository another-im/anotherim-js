// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { gridKey, groupCallGrid } from '../src/state/group-call-grid.js';
import { mux } from '../src/state/mux.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/calls.js';
import '../src/views/group-call-bar.js';
import '../src/views/mux-space.js';
import type { AimGroupCallBar } from '../src/views/group-call-bar.js';
import type { AimGroupCallView } from '../src/views/group-call-view.js';
import type { AimMuxSpace } from '../src/views/mux-space.js';
import { waitUntil } from './timing.js';

/*
 * A call whose media connection is down (libtacky's <Warning> `media-down`,
 * #208: live -> joining -> live, or a second one and <Left>), a voice
 * channel's and a Matrix group call's, against the mock: "Reconnecting…" in
 * the large view, the bar and the channel's row, the clock back once it is
 * up, and the end said once (told by its `code`), never in libtacky's words.
 */

const ACC = 'ann@another.im';
const VOICE = 'another.voice@mux.another.im';
const MATRIX = 'tacky@conference.another.im';
const LOST = 'The call was lost: its server is not reachable.';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

async function inCall(kind: 'muxvoice' | 'matrixrtc') {
    const transport = new MockTransport({ autoScript: false, nativeCalls: true });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const jid = kind === 'muxvoice' ? VOICE : MATRIX;
    const key = gridKey(ACC, jid);
    const grid = groupCallGrid(store);
    if (kind === 'muxvoice') {
        backend.notify('mock', 'mux_room', { listed: [VOICE] });
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        await backend.request('groupcall', 'join', { acc: ACC, jid, video: false });
    } else await backend.request('mock', 'groupCall', { acc: ACC, chat: jid, kind, n: 3 });
    await waitUntil(() => grid.call(key)?.phase === 'live');
    const big = await mount<AimGroupCallView>('aim-group-call-view', { store, key });
    const bar = await mount<AimGroupCallBar>('aim-group-call-bar', { store, key });
    const toast = vi.spyOn(store.ui, 'toast');
    const media = async (is: string) => {
        await backend.request('mock', 'callMedia', { acc: ACC, jid, is });
        await big.updateComplete;
        await bar.updateComplete;
    };
    return {
        store,
        transport,
        press: (action: string) => bar.shadowRoot!.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click(),
        grid,
        key,
        media,
        said: () => toast.mock.calls.map(([words]) => words),
        large: () => big.shadowRoot!.querySelector('.band .status')?.textContent,
        small: () => bar.shadowRoot!.querySelector('.state')?.textContent,
    };
}

describe.each(['muxvoice', 'matrixrtc'] as const)('the media of a %s call is down', (kind) => {
    it('reads "Reconnecting…" in the large view and the bar, and the clock again once it is back, with nothing said', async () => {
        const w = await inCall(kind);
        expect(w.small()).toBe('Connected');
        for (let i = 0; i < 2; i++) {
            await w.media('down');
            expect([w.large(), w.small()]).toEqual(['Reconnecting…', 'Reconnecting…']);
            await w.media('up');
            expect(w.large()).toMatch(/^\d+:\d\d$/);
            expect(w.small()).toBe('Connected');
        }
        expect(w.said()).toEqual([]);
    });

    it('says once, in words of the app, that the call was lost when it does not come back', async () => {
        const w = await inCall(kind);
        await w.media('down');
        await w.media('lost');
        expect(w.grid.call(w.key)).toBeNull();
        expect(w.said()).toEqual([LOST]);
    });

    it('says so by the code of the end, whatever its words; another end while it is down is not that', async () => {
        for (const [code, said] of [
            ['media-down', [LOST]],
            ['', []],
        ] as const) {
            const w = await inCall(kind);
            await w.media('down');
            const end = { acc: ACC, jid: kind === 'muxvoice' ? VOICE : MATRIX, kind, reason: code ? 'other words' : '', ...(code ? { code } : {}) };
            w.transport.emitForTest('groupcall', 'State', { ...end, phase: 'ended', participants: [] });
            w.transport.emitForTest('groupcall', 'Left', { ...end, reason: end.reason || 'left' });
            await waitUntil(() => !w.grid.call(w.key));
            expect(w.said()).toEqual(said);
            document.body.replaceChildren();
        }
    });

    it('its server joined anew meanwhile (<Joined> again) changes nothing: still "Reconnecting…", no word, no sound, the clock going on from the first join', async () => {
        const w = await inCall(kind);
        const since = w.grid.call(w.key)!.since;
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play');
        const sheets = w.store.ui.state.sheets.length;
        await w.media('down');
        await new Promise((r) => setTimeout(r, 20));
        for (let i = 0; i < 2; i++) {
            await w.media('rejoin');
            expect([w.large(), w.small()]).toEqual(['Reconnecting…', 'Reconnecting…']);
        }
        await w.media('up');
        expect(w.small()).toBe('Connected');
        expect(w.grid.call(w.key)!.since).toBe(since);
        expect(w.said()).toEqual([]);
        expect(play).not.toHaveBeenCalled();
        expect(w.store.ui.state.sheets).toHaveLength(sheets);
    });

    it('stands for as long as it lasts (150 s), and Leave still leaves', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
        const w = await inCall(kind);
        await w.media('down');
        for (let s = 0; s < 150; s += 10) {
            await vi.advanceTimersByTimeAsync(10_000);
            expect([w.large(), w.small()]).toEqual(['Reconnecting…', 'Reconnecting…']);
        }
        w.press('leave');
        await waitUntil(() => !w.grid.call(w.key));
        expect(w.said()).toEqual([]);
    });

    it('says nothing when we leave while it is down', async () => {
        const w = await inCall(kind);
        await w.media('down');
        await w.grid.leave(w.key);
        await waitUntil(() => !w.grid.call(w.key));
        expect(w.said()).toEqual([]);
    });
});

it("a voice channel's row on its room's page reads \"Reconnecting…\" too", async () => {
    const w = await inCall('muxvoice');
    const space = await mount<AimMuxSpace>('aim-mux-space', { store: w.store, acc: ACC, jid: MUX_ROOM, inline: true });
    const row = () => space.shadowRoot!.querySelector(`li.live[data-jid="${VOICE}"] .t2`)?.textContent;
    await waitUntil(() => !!row()?.startsWith('Live'));
    await w.media('down');
    await space.updateComplete;
    expect(row()).toBe('Reconnecting…');
    await w.media('up');
    await space.updateComplete;
    expect(row()).toMatch(/^Live/);
});
