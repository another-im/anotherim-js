// @vitest-environment happy-dom
import { syncStore } from '../src/state/sync.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT, CHATS, HISTORY, nowUs } from '../src/protocol/mock/fixtures.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { drafts } from '../src/state/drafts.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { AimChatList } from '../src/views/chat-list.js';
import { AimChatView } from '../src/views/chat-view.js';
import { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/features.js';
import { WAIT, bootLanded } from './timing.js';

/*
 * What one keystroke in the message field costs (the user, 2026-10-18, on
 * the desktop: "when i typing in the desktop, it is lagging very hardly and
 * WebKitProcess uses 100% CPU"). With a chat of 200 messages open and 100
 * chats in the list, typing redraws the field and nothing else that is
 * heavy: no message row, no row of the chat list, and no call to the
 * backend per key -- the draft goes out after a pause, a chat state once.
 */

const PAVEL = 'pavel@another.im';
const MESSAGES = 200;
const LIST = 100;

/**
 * The real setTimeout, kept before any test fakes it: the field is typed
 * into under fake timers (`typing`), and the page still needs real turns of
 * the event loop to draw.
 */
const realSetTimeout = globalThis.setTimeout;
const wait = (ms: number) => new Promise((r) => realSetTimeout(r, ms));

/**
 * Keys typed with the app's clock and timers held still: the draft's pause
 * (draft-sync.ts, 3 s) and the chat state's repeat and pause (typing.ts,
 * 5 s) are real-time windows a loaded machine could let pass between two
 * keys, sending the draft or a second composing that these tests say must
 * not go out per key. Held, those can only go out per key -- what is
 * looked for -- however slowly the keys are drawn.
 */
async function typing(shell: AimAppShell, text: string) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
        for (const ch of text) await key(shell, ch);
    } finally {
        vi.useRealTimers();
    }
}

async function boot() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    const store = new Store(backend);
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    const echoed = bootLanded(backend, ACCOUNT);
    await backend.start();
    await store.begin();
    await store.openChat(PAVEL);
    // Signed in, every row of the chat read and everything the mock's boot sends of itself landed: nothing of the boot left to land while a test counts.
    await vi.waitFor(() => {
        expect(store.state.connState[ACCOUNT]).toBe('connected');
        expect(store.history.state.messages.length).toBeGreaterThanOrEqual(Math.min(MESSAGES, HISTORY[PAVEL]!.length));
        expect(echoed()).toBe(true);
    }, WAIT);
    await settle(shell);
    return { backend, store, shell };
}

async function settle(shell: AimAppShell) {
    for (let i = 0; i < 5; i++) {
        await wait(0);
        await shell.updateComplete;
        const v = view(shell);
        if (v) await v.updateComplete;
    }
}

const view = (shell: AimAppShell) => shell.shadowRoot!.querySelector<AimChatView>('aim-chat-view')!;
const field = (shell: AimAppShell) =>
    view(shell).shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector<HTMLTextAreaElement>('textarea')!;

/** One key typed: the field's value grows and it says so, as the engine does. */
async function key(shell: AimAppShell, ch: string) {
    const el = field(shell);
    el.value += ch;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await settle(shell);
}

/** Counts each update of instances of `cls`, while installed. */
function countUpdates(cls: { prototype: object }) {
    const proto = cls.prototype as { updated: (...a: unknown[]) => void };
    const spy = vi.spyOn(proto, 'updated');
    return spy;
}

const saved = { history: HISTORY[PAVEL]!, chats: [...CHATS] };

function seedBig() {
    const start = nowUs() - MESSAGES * 60_000_000;
    const rows: Message[] = [];
    for (let i = 0; i < MESSAGES; i++) {
        const out = i % 3 === 0;
        rows.push({
            timestamp: start + i * 60_000_000,
            is_outgoing: out,
            from_jid: out ? ACCOUNT : PAVEL,
            nick: out ? '' : 'Pavel',
            content: { type: 'text', body: `Message number ${i} with a link https://another.im/${i} and *some* styling` },
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
        } as unknown as Message);
    }
    HISTORY[PAVEL] = rows;
    const extra: ChatEntry[] = [];
    for (let i = 0; i < LIST; i++) {
        extra.push({
            ...CHATS[0]!,
            jid: `friend${i}@another.im`,
            name: `Friend ${i}`,
            unread: 0,
            last_activity: nowUs() - (i + 10) * 60_000_000,
            pinned: 0,
        });
    }
    CHATS.push(...extra);
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    HISTORY[PAVEL] = saved.history;
    CHATS.splice(0, CHATS.length, ...saved.chats);
    document.body.replaceChildren();
});

describe('a keystroke in the message field', () => {
    it('redraws no message row, no chat-list row and not the chat pane, and calls the backend once for ten keys', async () => {
        seedBig();
        const { backend, store, shell } = await boot();
        const v = view(shell);
        expect(v.shadowRoot!.querySelectorAll('aim-message-row').length).toBeGreaterThanOrEqual(MESSAGES - 1);
        expect(shell.shadowRoot!.querySelector('aim-chat-list')).toBeTruthy();
        const rows = countUpdates(AimMessageRow);
        const lists = countUpdates(AimChatList);
        const views = countUpdates(AimChatView);
        const draft = vi.spyOn(syncStore(store), 'set');
        const notify = vi.spyOn(backend, 'notify');
        const t0 = performance.now();
        await typing(shell, 'hello ther');
        const ms = (performance.now() - t0) / 10;
        console.log(
            `typing cost per key: ${ms.toFixed(1)} ms; updates per key: rows ${rows.mock.calls.length / 10}, list ${lists.mock.calls.length / 10}, chat ${views.mock.calls.length / 10}`,
        );
        expect(field(shell).value).toBe('hello ther');
        expect(rows.mock.calls.length).toBe(0);
        expect(lists.mock.calls.length).toBe(0);
        expect(views.mock.calls.length).toBe(0);
        // The draft goes out after a pause (draft-sync.ts), not per key.
        expect(draft).not.toHaveBeenCalled();
        // Composing once, not per key (XEP-0085 §5.6).
        const states = notify.mock.calls.filter((c) => c[0] === 'message' && c[1] === 'chat_state');
        expect(states.map((c) => (c[2] as { state: string }).state)).toEqual(['composing']);
        await backend.stop();
    }, 30_000);

    it('still publishes the typed draft at once when the chat is switched, and the field gets it back', async () => {
        const { backend, store, shell } = await boot();
        const published = vi.spyOn(syncStore(store), 'set');
        await typing(shell, 'half');
        expect(published).not.toHaveBeenCalled();
        await store.openChat('mira@example.org');
        await settle(shell);
        expect(published).toHaveBeenCalledWith(ACCOUNT, `draft/${PAVEL}`, { text: 'half' });
        expect(field(shell).value).toBe('');
        await store.openChat(PAVEL);
        await settle(shell);
        expect(field(shell).value).toBe('half');
        await backend.stop();
    });

    it('lets a draft set from outside replace what was typed since the pane last drew', async () => {
        const { backend, store, shell } = await boot();
        for (const ch of 'abc') await key(shell, ch);
        // Another device's retraction, or anything else that empties it: the
        // field must follow, though the pane last drew it empty too.
        drafts(store).setText(ACCOUNT, PAVEL, '', Date.now() + 10_000);
        await settle(shell);
        expect(field(shell).value).toBe('');
        for (const ch of 'xy') await key(shell, ch);
        drafts(store).setText(ACCOUNT, PAVEL, 'from the phone', Date.now() + 10_000);
        await settle(shell);
        expect(field(shell).value).toBe('from the phone');
        await backend.stop();
    });
});

describe('a chat that sits at the top of its history', () => {
    it('asks for older pages a bounded number of times, not on every redraw', async () => {
        // happy-dom lays nothing out, so every feed sits at its top with
        // nothing to scroll: a chat too short to fill the window.
        const { backend, store, shell } = await boot();
        const pages = vi.spyOn(store.api, 'messageHistory');
        const views = countUpdates(AimChatView);
        await wait(300);
        await settle(shell);
        console.log(`at the top for 300 ms: ${pages.mock.calls.length} history pages, ${views.mock.calls.length} redraws`);
        expect(store.history.state.olderExhausted).toBe(true);
        expect(pages.mock.calls.length).toBeLessThanOrEqual(1);
        expect(views.mock.calls.length).toBeLessThanOrEqual(3);
        await backend.stop();
    });
});
