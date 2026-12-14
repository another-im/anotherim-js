// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Message } from '../src/protocol/model.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { TapTransport } from './catchup-replay.js';
import { WAIT } from './timing.js';

/*
 * The owner's acceptance case for libtacky's history/0 through the whole
 * page, on the mock (`mock.historyFill`, mock/history-sync.ts, as
 * history.tcl `Keep` does it): a chat shows "cannot be decrypted" rows and
 * a day's run; the user's other device hands over what they stood for. The
 * open chat shows the real messages in their place, in order, with no
 * restart and no refresh; a chat filled while closed shows them when
 * opened; the list's row takes the newest of them as its preview and keeps
 * its unread count (a placeholder never counted, a kept message is read).
 */

const OPEN = 'pavel@another.im';
const OTHER = 'nadia@example.org';
const nextTask = () => new Promise<void>((r) => setImmediate(r));

type Row = HTMLElement & { message?: Message };

async function page() {
    const transport = new TapTransport();
    const backend = new Backend(transport, { timeoutMs: 5000 });
    const store = new Store(backend);
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    await backend.start();
    await store.begin();
    await store.openChat(OPEN, ACCOUNT);
    await vi.waitFor(() => {
        expect(store.state.connState[ACCOUNT]).toBe('connected');
        expect(backend.pendingCount).toBe(0);
    }, WAIT);
    for (let i = 0; i < 20; i++) await nextTask();
    // happy-dom lays nothing out, so the feed reads as scrolled to the top.
    store.history.loadOlder = () => {};
    const view = () => shell.shadowRoot!.querySelector('aim-chat-view')!;
    const rows = () => [...view().shadowRoot!.querySelectorAll<Row>('aim-message-row')].map((r) => r.message!);
    const pills = () => view().shadowRoot!.querySelectorAll('aim-unreadable-row').length;
    const say = (jid: string, message: Partial<Message>) => backend.notify('mock', 'message', { jid, message: { encryption: 'omemo', ...message } as never });
    const entry = (jid: string) => store.state.chats.find((c) => c.jid === jid)!;
    return { backend, store, shell, rows, pills, say, entry };
}

/** The chat's rows: none unreadable, the handed-over ones in order, each once. */
function filledIn(list: Message[], n: number) {
    expect(list.filter((m) => m.unreadable)).toEqual([]);
    const kept = list.filter((m) => m.content?.type === 'text' && m.content.body?.startsWith('Handed over '));
    expect(kept.map((m) => m.content!.body)).toEqual(Array.from({ length: n }, (_, i) => `Handed over ${i + 1}`));
    const stamps = list.map((m) => m.timestamp);
    expect(stamps).toEqual([...stamps].sort((a, b) => a - b));
}

const cannot = { unreadable: 'crypto', content: { type: 'text' as const, body: 'This message cannot be decrypted' } };

describe('a chat filled by our other device (history/0), through the page', () => {
    it('the open chat replaces its unreadable rows live; the list row takes the newest as its preview; reopened it is the same', async () => {
        const { backend, store, rows, pills, say, entry } = await page();
        const now = Date.now() * 1000;
        // A day's run of two, then two live messages this device could not read, the newest row of the chat.
        say(OPEN, { timestamp: now - 3_000_000, unreadable: 'run', content: { type: 'unreadable', count: 2, crypto: 2, not_for_us: 0 } as never });
        say(OPEN, { timestamp: now - 2_000_000, ...cannot });
        say(OPEN, { timestamp: now - 1_000_000, ...cannot });
        await vi.waitFor(() => {
            expect(rows().filter((m) => m.unreadable === 'crypto')).toHaveLength(2);
            expect(pills()).toBe(1);
        }, WAIT);
        const unread = entry(OPEN).unread;
        const before = entry(OPEN).last_message?.content?.body;

        await backend.request('mock', 'historyFill', { jid: OPEN });
        await vi.waitFor(() => {
            expect(pills()).toBe(0);
            filledIn(rows(), 4);
        }, WAIT);
        // The newest of them is the list row's preview now; the count stays.
        await vi.waitFor(() => expect(entry(OPEN).last_message?.content?.body).toBe('Handed over 4'), WAIT);
        expect(before).not.toBe('Handed over 4');
        expect(entry(OPEN).unread).toBe(unread);
        expect(store.history.state).toMatchObject({ atTail: true, settling: false });

        // Away and back: the same rows from the store.
        await store.openChat(OTHER, ACCOUNT);
        await store.openChat(OPEN, ACCOUNT);
        await vi.waitFor(() => {
            expect(pills()).toBe(0);
            filledIn(rows(), 4);
        }, WAIT);
        await backend.stop();
        document.body.replaceChildren();
    }, 60_000);

    it('a chat filled while closed shows the real messages when opened, its preview already moved', async () => {
        const { backend, store, rows, pills, say, entry } = await page();
        const now = Date.now() * 1000;
        say(OTHER, { timestamp: now - 1_000_000, ...cannot });
        for (let i = 0; i < 10; i++) await nextTask();
        const unread = entry(OTHER).unread;
        await backend.request('mock', 'historyFill', { jid: OTHER });
        await vi.waitFor(() => expect(entry(OTHER).last_message?.content?.body).toBe('Handed over 1'), WAIT);
        expect(entry(OTHER).unread).toBe(unread);
        await store.openChat(OTHER, ACCOUNT);
        await vi.waitFor(() => {
            expect(rows().length).toBeGreaterThan(0);
            expect(pills()).toBe(0);
            filledIn(rows(), 1);
        }, WAIT);
        await backend.stop();
        document.body.replaceChildren();
    }, 60_000);
});
