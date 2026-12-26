// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * Which message puts up a notice, case by case (state/notifications.ts with
 * the window's attention, window-attention.ts, and the chat on screen as
 * libtacky is told it, chat-screen.ts), as boot.ts wires them for the
 * desktop app's main window. A tester on Windows 10, 2026-12-16: "no
 * notification for a neighbouring chat, or for my other account, while the
 * client is open".
 *
 * The rule: a message in a chat that is not on screen notifies unless the
 * chat is muted (a mention in a mentions-only chat still does), whatever
 * the window's focus and whichever account is in front; the chat on screen
 * notifies only while its window is not in front (unfocused, minimised,
 * hidden to the tray). The workspaces switch and another page window
 * change none of it, beyond a chat being on screen there.
 *
 * libtacky is stood in for by its own rule (`chats looking`: a chat shown
 * and the app active alerts nothing; mute and mention policy as
 * `ShouldNotify`): a <Notify> goes out exactly when it would send one, and
 * what the page then shows is what is checked.
 */

import { Notifications, windowFocused, type Alert, type Notifier } from '../src/state/notifications.js';
import { ChatScreen } from '../src/state/chat-screen.js';
import { WindowAttention, type WindowAttentionShell } from '../src/state/window-attention.js';
import { workspaces } from '../src/state/workspaces.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';
/** The chat open in the main window: a 1:1, or a room. */
const OPEN_1 = 'mira@example.net';
const OPEN_ROOM = 'open@rooms.example.net';

type Kind = '1:1' | 'room' | 'room mention';
type Mute = 'not muted' | 'mentions only' | 'muted';
type WindowState = 'focused on A' | 'focused on the list' | 'unfocused' | 'minimised' | 'hidden to tray' | 'behind another page window';

const KINDS: Kind[] = ['1:1', 'room', 'room mention'];
const MUTES: Mute[] = ['not muted', 'mentions only', 'muted'];
const STATES: WindowState[] = ['focused on A', 'focused on the list', 'unfocused', 'minimised', 'hidden to tray', 'behind another page window'];
/** A browser tab's and Android's activity's: in front, on the list, the window left, the tab or app in the background. */
const WEB_STATES: WindowState[] = ['focused on A', 'focused on the list', 'unfocused', 'hidden to tray'];

/** Chat B's address for a kind and a mute state. */
function jidOf(kind: Kind, mute: Mute): string {
    const local = `${kind === '1:1' ? 'p' : kind === 'room' ? 'r' : 'm'}-${mute.replace(/ /g, '-')}`;
    return kind === '1:1' ? `${local}@example.net` : `${local}@rooms.example.net`;
}

function rowOf(kind: Kind, mute: Mute): ChatEntry {
    const jid = jidOf(kind, mute);
    const room = kind !== '1:1';
    const muted = mute === 'not muted' ? {} : { muted: 1, muted_until: 'never' };
    const notify = room
        ? {
              notify: mute === 'not muted' ? 'all' : mute === 'mentions only' ? 'mentions' : 'none',
          }
        : mute === 'mentions only'
          ? { notify: 'mentions' }
          : {};
    return chatRow({
        jid: room ? `${jid}?join` : jid,
        groupchat: room,
        ...muted,
        ...notify,
    } as Partial<ChatEntry> & { jid: string });
}

/** libtacky's ShouldNotify for these rows: a mention through a mentions-only chat, else unmuted. */
function policyAlerts(kind: Kind, mute: Mute): boolean {
    if (mute === 'not muted') return true;
    return mute === 'mentions only' && kind === 'room mention';
}

class Recorder implements Notifier {
    shown: Array<[string, Alert]> = [];
    ready() {
        return true;
    }
    show(key: string, a: Alert) {
        this.shown.push([key, a]);
    }
    withdraw() {}
}

/** A stand-in for the desktop shell's window, driven by the test. */
function fakeShell() {
    let focusFn: (f: boolean) => void = () => undefined;
    let resizeFn: () => void = () => undefined;
    const st = { minimized: false, focused: true };
    const shell: WindowAttentionShell = {
        isMinimized: async () => st.minimized,
        isFocused: async () => st.focused,
        onFocusChanged: (fn) => {
            focusFn = fn;
        },
        onResized: (fn) => {
            resizeFn = fn;
        },
        othersFocused: async () => false,
    };
    return {
        shell,
        focus(on: boolean) {
            st.focused = on;
            focusFn(on);
        },
        minimise(on: boolean) {
            st.minimized = on;
            resizeFn();
        },
    };
}

let restore: Array<() => void> = [];
afterEach(() => {
    for (const r of restore.splice(0)) r();
    vi.restoreAllMocks();
});

function pageSays(visible: () => boolean, focused: () => boolean) {
    const was = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
        get: () => (visible() ? 'visible' : 'hidden'),
        configurable: true,
    });
    vi.spyOn(document, 'hasFocus').mockImplementation(() => visible() && focused());
    restore.push(() => {
        if (was) Object.defineProperty(document, 'visibilityState', was);
        else delete (document as { visibilityState?: unknown }).visibilityState;
    });
}

/**
 * The main window's notices over two accounts, ANN in front, with `open`
 * open there (or none) and the window put in `state`; `ws` the workspaces
 * switch. Answers a `send(acc, jid, mention)` that delivers a message as
 * libtacky would alert for it, and the notices shown.
 */
type Host = 'desktop' | 'android' | 'web';

async function rig(state: WindowState, open: string | null, ws: boolean, host: Host = 'desktop') {
    const rows = KINDS.flatMap((k) => MUTES.map((m) => rowOf(k, m)));
    const own = [
        chatRow({ jid: OPEN_1 }),
        chatRow({
            jid: `${OPEN_ROOM}?join`,
            groupchat: true,
            notify: 'all',
        } as Partial<ChatEntry> & { jid: string }),
    ];
    const seeded = await seededStore({
        [ANN]: [...own, ...rows],
        [WORK]: [...own, ...rows],
    });
    const { store, transport } = seeded;
    if (ws) {
        vi.spyOn(workspaces(store), 'enabled', 'get').mockReturnValue(true);
    }
    let visible = true;
    let pageFocus = true;
    pageSays(
        () => visible,
        () => pageFocus,
    );
    const win = fakeShell();
    const attention = new WindowAttention();
    // A browser's and Android's page have no shell window to ask (boot.ts).
    if (host === 'desktop') attention.install(win.shell, document);
    await flush();
    const screen = new ChatScreen(store, window, document, attention);
    /** Another page window of the app has the focus (windows.ts otherWindowFocused). */
    let otherPageFocused = false;
    const n = new Recorder();
    // As boot.ts: Android's notices follow its activity (libtacky's looking alone).
    const focused = host === 'android' ? () => false : () => windowFocused(document, attention) || otherPageFocused;
    new Notifications(store, n, focused, {
        screen: (a, j) => screen.showingChat(a, j),
    });
    // On the list: no chat open.
    if (open && state !== 'focused on the list') void store.openChat(open, ANN);
    const detach = screen.attach();
    restore.push(detach);
    switch (state) {
        case 'focused on A':
            break;
        case 'focused on the list':
            break;
        case 'unfocused':
            pageFocus = false;
            win.focus(false);
            window.dispatchEvent(new Event('blur'));
            break;
        case 'minimised':
            pageFocus = false;
            win.focus(false);
            win.minimise(true);
            break;
        case 'hidden to tray':
            visible = false;
            pageFocus = false;
            win.focus(false);
            document.dispatchEvent(new Event('visibilitychange'));
            break;
        case 'behind another page window':
            pageFocus = false;
            win.focus(false);
            otherPageFocused = true;
            window.dispatchEvent(new Event('blur'));
            break;
    }
    await flush();
    await new Promise((r) => setTimeout(r, 0));
    const send = (acc: string, jid: string, mention: boolean, alerts: boolean) => {
        // libtacky: nothing for a chat looked at, nothing its policy holds back.
        const looking = screen.showingChat(acc, jid);
        if (looking || !alerts) return;
        transport.event('notify', 'Notify', {
            acc,
            jid,
            nick: 'olga',
            body: 'hello',
            unread: 1,
            mention: mention ? 1 : 0,
        });
    };
    return { store, screen, n, send };
}

/** Whether the window shows its open chat to the person: focused, and not minimised or hidden. */
const inFront = (s: WindowState) => s === 'focused on A';

describe('notices: a message in chat B, not the one open in the window', () => {
    for (const host of ['desktop', 'android', 'web'] as const)
        for (const ws of [false, true])
            for (const state of host === 'desktop' ? STATES : WEB_STATES)
                for (const acc of [ANN, WORK])
                    it(`${host}, ${state}, ${acc === ANN ? 'same account' : 'other account'}, workspaces ${ws ? 'on' : 'off'}: B notifies unless muted`, async () => {
                        const { n, send } = await rig(state, OPEN_1, ws, host);
                        const want: string[] = [];
                        for (const kind of KINDS)
                            for (const mute of MUTES) {
                                // libtacky names a room by its chat, `room?join`.
                                const jid = kind === '1:1' ? jidOf(kind, mute) : `${jidOf(kind, mute)}?join`;
                                const mention = kind === 'room mention';
                                send(acc, jid, mention, policyAlerts(kind, mute));
                                // The page's own word too, had libtacky alerted for a muted chat.
                                if (!policyAlerts(kind, mute)) send(acc, jid, mention, true);
                                if (policyAlerts(kind, mute)) want.push(`${kind}/${mute}`);
                            }
                        const got = n.shown.map(([, a]) => {
                            const bare = a.jid.replace(/\?join$/, '');
                            const kind = KINDS.find((k) => MUTES.some((m) => jidOf(k, m) === bare))!;
                            return `${kind}/${MUTES.find((m) => jidOf(kind, m) === bare)}`;
                        });
                        expect(got).toEqual(want);
                        expect(n.shown.every(([, a]) => a.acc === acc)).toBe(true);
                        expect(n.shown.map(([, a]) => a.mention)).toEqual(want.map((w) => w.startsWith('room mention')));
                    });
});

describe('notices: a message in chat A, the one open in the window', () => {
    for (const host of ['desktop', 'android', 'web'] as const)
        for (const ws of [false, true])
            for (const state of host === 'desktop' ? STATES : WEB_STATES)
                for (const open of [OPEN_1, `${OPEN_ROOM}?join`])
                    it(`${host}, ${state}, ${open === OPEN_1 ? '1:1' : 'room'} open, workspaces ${ws ? 'on' : 'off'}: notifies only out of sight`, async () => {
                        const { n, send } = await rig(state, open, ws, host);
                        const jid = open;
                        // Same chat on the same account.
                        send(ANN, jid, false, true);
                        // The same address on the other account is another chat: always told.
                        send(WORK, jid, false, true);
                        // On the list A is not open, and is told as any chat.
                        const want = [...(inFront(state) ? [] : [ANN]), WORK];
                        expect(n.shown.map(([, a]) => a.acc)).toEqual(want);
                    });
});

describe('notices: the window and the chat on screen, as libtacky is told', () => {
    it.each(STATES)('%s: the open chat is shown to libtacky only while the window is in front', async (state) => {
        const { screen } = await rig(state, OPEN_1, false);
        expect(screen.showingChat(ANN, OPEN_1)).toBe(inFront(state));
        // Never a chat of the account not in front.
        expect(screen.showingChat(WORK, OPEN_1)).toBe(false);
    });
});

describe("notices: a room's message before its row", () => {
    // An account's list is read after it connects, and rows come batched: a
    // room's <Notify> can come first, named by its chat, `room?join`.
    it.each([ANN, WORK])('%s: told as the room, led by the nick, titled by its address', async (acc) => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: OPEN_1 })], [WORK]: [] });
        // It has said no name of its own.
        seeded.transport.auto.set('muc.room_info', () => ({ fetched: false }));
        const n = new Recorder();
        new Notifications(seeded.store, n, () => true);
        void seeded.store.openChat(OPEN_1, ANN);
        seeded.transport.event('notify', 'Notify', { acc, jid: 'lobby@rooms.example.net?join', nick: 'boss', body: 'standup', unread: 1, mention: 1 });
        await vi.waitFor(() => expect(n.shown).toHaveLength(1));
        expect(n.shown.map(([, a]) => [a.title, a.body, a.sender])).toEqual([['lobby@rooms.example.net', 'boss: standup', 'boss']]);
    });
});
