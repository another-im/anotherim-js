// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { THREAD_AUTO_OPEN, USE_THREADS, preferences } from '../src/state/preferences.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * "Automatically open threads on reply" (the owner, 2026-12-03; off by
 * default, under "Threads" while that is on): a live reply from someone else
 * in the chat on screen, in a thread rooted at our own message, opens the
 * thread in the pane -- never a chat switched to, never our own sends,
 * never a catch-up's rows, and never in place of a pane already up.
 */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;

const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function onMock(jid = MIRA, auto = true) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    store.settings.set(USE_THREADS, '1');
    if (auto) store.settings.set(THREAD_AUTO_OPEN, '1');
    // The chat view makes it as it draws the chat.
    threads(store);
    await store.openChat(jid);
    await settle();
    return { backend, store };
}

const reply = (backend: Backend, jid: string, thread: string, extra: Record<string, unknown> = {}) =>
    backend.notify('mock', 'threadReply', { jid, thread, body: 'Yes, the mallard.', ...extra });

describe('a reply to us opens its thread', () => {
    it('is off by default: nothing opens', async () => {
        const { backend, store } = await onMock(MIRA, false);
        expect(store.settings.get(THREAD_AUTO_OPEN, '0')).toBe('0');
        reply(backend, MIRA, 'oid-mallard');
        await settle();
        expect(threads(store).pane).toBeNull();
        await backend.stop();
    });

    it('on: a reply in a thread rooted at our message opens it, in the chat on screen', async () => {
        const { backend, store } = await onMock();
        reply(backend, MIRA, 'oid-mallard');
        await settle();
        expect(threads(store).pane).toMatchObject({ acc: ACC, jid: MIRA, thread: 'oid-mallard' });
        expect(threads(store).pane!.root?.timestamp).toBe(ROOT.timestamp);
        expect(store.state.openChat).toBe(MIRA);
        await backend.stop();
    });

    it('not for a thread rooted at someone else\'s message', async () => {
        const { backend, store } = await onMock(ROOM);
        reply(backend, ROOM, 'sid-tcl9', { nick: 'mira' });
        await settle();
        expect(threads(store).pane).toBeNull();
        await backend.stop();
    });

    it('not in another chat than the one on screen, and no chat is switched to', async () => {
        const { backend, store } = await onMock(PAVEL);
        reply(backend, MIRA, 'oid-mallard');
        await settle();
        expect(threads(store).pane).toBeNull();
        expect(store.state.openChat).toBe(PAVEL);
        await backend.stop();
    });

    it('not in place of a pane already up, read or written in', async () => {
        const { backend, store } = await onMock();
        const th = threads(store);
        th.openPane('another-thread', '', null);
        th.setText('half a reply');
        reply(backend, MIRA, 'oid-mallard');
        await settle();
        expect(th.pane?.thread).toBe('another-thread');
        expect(th.text).toBe('half a reply');
        await backend.stop();
    });

    it('not for our own send into the thread, nor a catch-up\'s row', async () => {
        const { backend, store } = await onMock();
        await store.api.messageSend(ACC, MIRA, 'mine', { thread: 'oid-mallard' });
        await settle();
        expect(threads(store).pane).toBeNull();
        // A catch-up stores what it walks without a <New>.
        reply(backend, MIRA, 'oid-mallard', { catchup: 1 });
        await settle();
        expect(threads(store).pane).toBeNull();
        await backend.stop();
    });

    it('not while "Threads" is off, whatever this says', async () => {
        const { backend, store } = await onMock();
        store.settings.set(USE_THREADS, '0');
        await settle();
        reply(backend, MIRA, 'oid-mallard');
        await settle();
        expect(threads(store).pane).toBeNull();
        await backend.stop();
    });
});

describe('the setting', () => {
    it('sits under "Threads" while threads are on, off by default, and writes thread_auto_open', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.appendChild(overlays);
        await overlays.updateComplete;
        await settle();
        store.ui.open('preferences', { section: 'chats' });
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        await settle();
        await el.updateComplete;
        // The page follows the settings once they are read (Preferences.refresh, as the app's start does).
        await preferences(store).refresh();
        const row = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.card.appearance .thread-auto-open');
        // Hidden while threads are off.
        expect(row()).toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.card.appearance .use-threads')!.click();
        await settle();
        await el.updateComplete;
        expect(row()).not.toBeNull();
        expect(row()!.closest('label, .row, li, div')!.textContent).toContain('Automatically open threads on reply');
        expect(row()!.getAttribute('aria-checked')).toBe('false');
        // Right under "Threads".
        const switches = [...el.shadowRoot!.querySelectorAll('.card.appearance .switch')].map((x) => x.classList[1]);
        expect(switches.indexOf('thread-auto-open')).toBe(switches.indexOf('use-threads') + 1);
        row()!.click();
        await settle();
        await el.updateComplete;
        expect(await store.api.settingGet('thread_auto_open')).toBe('1');
        expect(row()!.getAttribute('aria-checked')).toBe('true');
        await backend.stop();
        overlays.remove();
    });
});
