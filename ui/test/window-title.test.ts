// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

const setTitle = vi.fn(async (_title: string) => undefined);
const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTitle }) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { TackyApi } from '../src/protocol/api.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { APP_NAME } from '../src/build-config.js';
import {
    defaultTitleSink,
    installWindowTitle,
    shellProfile,
    titleFor,
    TITLE_DEBOUNCE_MS,
    UnreadTotal,
    type TitleSink,
} from '../src/state/unread.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * The window's title, `(N) another.im` (state/unread.ts): N is the unread
 * messages of every enabled account, a muted chat's left out, mentions and
 * all; set as document.title everywhere and, in the desktop shell, as the
 * window's title and the launcher's badge too.
 */

const ANN = 'ann@another.im';
const BOB = 'bob@example.net';
const g = globalThis as { __TAURI_INTERNALS__?: unknown; AndroidShell?: unknown };

function chat(jid: string, unread: number, over: Partial<ChatEntry> = {}): ChatEntry {
    return {
        jid,
        name: jid.split('@')[0],
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

/** An UnreadTotal over a fake backend, `enabled` and each account's list answered. */
async function counted(lists: Record<string, ChatEntry[]>, enabled = Object.keys(lists)) {
    const { transport, backend } = await fakeBackend();
    const total = new UnreadTotal({ backend, api: new TackyApi(backend) });
    await flush();
    transport.answer('account', 'list', enabled);
    await flush();
    for (const [, token] of transport.calls('chatlist', 'get')) {
        const acc = String(transport.sent.find((f) => f[3] === token)?.[2]?.acc ?? '');
        transport.deliver(['result', token!, (lists[acc] ?? []) as never]);
    }
    await flush();
    return { transport, total };
}

function item(transport: FakeTransport, acc: string, c: ChatEntry) {
    transport.event('chatlist', 'Item', { acc, item: c as never });
}

function recorder(): TitleSink & { titles: string[]; windows: string[]; badges: number[] } {
    const titles: string[] = [];
    const windows: string[] = [];
    const badges: number[] = [];
    return {
        titles,
        windows,
        badges,
        document: (t) => void titles.push(t),
        window: async (t) => void windows.push(t),
        badge: async (n) => void badges.push(n),
    };
}

afterEach(() => {
    vi.useRealTimers();
    delete g.__TAURI_INTERNALS__;
    delete g.AndroidShell;
    setTitle.mockClear();
    invoke.mockClear();
    document.title = '';
});

describe('the title', () => {
    it('is the name alone at 0 and (N) name with N unread', () => {
        expect(APP_NAME).toBe('another.im');
        expect(titleFor(0)).toBe('another.im');
        expect(titleFor(3)).toBe('(3) another.im');
    });

    it('carries the desktop app\u2019s profile after the name, so two instances are told apart', async () => {
        expect(titleFor(0, 'work')).toBe('another.im \u2014 work');
        expect(titleFor(2, 'work')).toBe('(2) another.im \u2014 work');
        expect(shellProfile()).toBe('');
        (globalThis as { __ANOTHERIM_PROFILE__?: unknown }).__ANOTHERIM_PROFILE__ = 'work';
        try {
            expect(shellProfile()).toBe('work');
            const { total } = await counted({ [ANN]: [chat('a@x', 1)] });
            const sink = recorder();
            installWindowTitle(total, sink);
            expect(sink.windows).toEqual(['(1) another.im \u2014 work']);
        } finally {
            delete (globalThis as { __ANOTHERIM_PROFILE__?: unknown }).__ANOTHERIM_PROFILE__;
        }
    });
});

describe('N, the unread count', () => {
    it('is 0 with nothing unread', async () => {
        const { total } = await counted({ [ANN]: [chat('a@x', 0), chat('b@x', 0)] });
        expect(total.total).toBe(0);
    });

    it('sums every chat of every enabled account', async () => {
        const { total } = await counted({
            [ANN]: [chat('a@x', 2), chat('b@x', 3)],
            [BOB]: [chat('c@x', 4)],
        });
        expect(total.total).toBe(9);
    });

    it("leaves a disabled account's chats out", async () => {
        const { total, transport } = await counted({ [ANN]: [chat('a@x', 2)], [BOB]: [chat('c@x', 4)] }, [ANN]);
        expect(total.total).toBe(2);
        transport.event('account', 'Disabled', { acc: ANN });
        expect(total.total).toBe(0);
    });

    it('leaves a muted chat out, its mentions too, and counts it again once unmuted or the mute runs out', async () => {
        const soon = new Date(Date.now() + 60_000).toISOString();
        const { total, transport } = await counted({
            [ANN]: [
                chat('a@x', 2),
                chat('quiet@x', 5, { muted: 1, muted_until: 'never', unread_mentions: 1 }),
                chat('nap@x', 7, { muted: 1, muted_until: soon }),
            ],
        });
        expect(total.total).toBe(2);
        item(transport, ANN, chat('quiet@x', 5, { muted: 0 }));
        await Promise.resolve();
        expect(total.total).toBe(7);
        item(transport, ANN, chat('nap@x', 7, { muted: 1, muted_until: new Date(Date.now() - 1).toISOString() }));
        await Promise.resolve();
        expect(total.total).toBe(14);
    });

    it('follows a chat being read, a new message and a chat removed, on any account', async () => {
        const { total, transport } = await counted({ [ANN]: [chat('a@x', 2)], [BOB]: [chat('c@x', 4)] });
        expect(total.total).toBe(6);
        item(transport, BOB, chat('c@x', 0));
        await Promise.resolve();
        expect(total.total).toBe(2);
        item(transport, ANN, chat('d@x', 1));
        await Promise.resolve();
        expect(total.total).toBe(3);
        transport.event('chatlist', 'Remove', { acc: ANN, jid: 'a@x' });
        await Promise.resolve();
        expect(total.total).toBe(1);
    });
});

describe('installWindowTitle', () => {
    it('sets the title, the window and the badge, debounced, and again when a chat is read', async () => {
        const { total, transport } = await counted({ [ANN]: [chat('a@x', 2), chat('b@x', 1)] });
        vi.useFakeTimers();
        const sink = recorder();
        installWindowTitle(total, sink);
        expect(sink.titles).toEqual(['(3) another.im']);
        expect(sink.windows).toEqual(['(3) another.im']);
        expect(sink.badges).toEqual([3]);
        // A burst is one update, after the counts settle.
        item(transport, ANN, chat('a@x', 0));
        item(transport, ANN, chat('b@x', 0));
        await Promise.resolve();
        expect(sink.titles).toHaveLength(1);
        vi.advanceTimersByTime(TITLE_DEBOUNCE_MS);
        expect(sink.titles).toEqual(['(3) another.im', 'another.im']);
        expect(sink.windows).toEqual(['(3) another.im', 'another.im']);
        expect(sink.badges).toEqual([3, 0]);
    });

    it('says "+" while a chat it counts may hold more, the badge its number, told once', async () => {
        const { total, transport } = await counted({ [ANN]: [chat('a@x', 10, { unread_more: true }), chat('b@x', 1)], [BOB]: [chat('q@x', 5, { unread_more: true, muted: 1, muted_until: 'never' })] });
        expect([total.total, total.more]).toEqual([11, true]);
        // Quiet in the total, counted beside its account.
        expect([total.shownMore(ANN), total.shownMore(BOB), total.shown(BOB)]).toEqual([true, true, 5]);
        vi.useFakeTimers();
        const sink = recorder();
        installWindowTitle(total, sink);
        expect(sink.titles).toEqual(['(11+) another.im']);
        expect(sink.badges).toEqual([11]);
        // The history down to the read point came: the same count, whole.
        item(transport, ANN, chat('a@x', 10, { unread_more: false }));
        await Promise.resolve();
        vi.advanceTimersByTime(TITLE_DEBOUNCE_MS);
        expect(sink.titles).toEqual(['(11+) another.im', '(11) another.im']);
        expect(sink.windows).toEqual(sink.titles);
        expect(sink.badges).toEqual([11]);
        expect([total.shownMore(ANN), total.shownMore(BOB)]).toEqual([false, true]);
    });

    it('is document.title in a browser, with no shell to call', async () => {
        const sink = defaultTitleSink();
        expect(sink.window).toBeUndefined();
        expect(sink.badge).toBeUndefined();
        const { total } = await counted({ [ANN]: [chat('a@x', 4)] });
        installWindowTitle(total);
        expect(document.title).toBe('(4) another.im');
        expect(setTitle).not.toHaveBeenCalled();
        expect(invoke).not.toHaveBeenCalled();
    });

    it("in the desktop shell calls the window's setTitle and the shell's unread_badge", async () => {
        g.__TAURI_INTERNALS__ = {};
        const { total } = await counted({ [ANN]: [chat('a@x', 4)], [BOB]: [chat('c@x', 1)] });
        installWindowTitle(total);
        await flush();
        await new Promise((r) => setTimeout(r, 0));
        expect(document.title).toBe('(5) another.im');
        expect(setTitle).toHaveBeenCalledWith('(5) another.im');
        expect(invoke).toHaveBeenCalledWith('unread_badge', { count: 5 });
    });

    it('in the Android app leaves the shell alone', async () => {
        g.__TAURI_INTERNALS__ = {};
        g.AndroidShell = { setSystemBars: () => undefined };
        const sink = defaultTitleSink();
        expect(sink.window).toBeUndefined();
        expect(sink.badge).toBeUndefined();
    });
});
