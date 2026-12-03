// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { drafts } from '../src/state/drafts.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimComposer } from '../src/views/composer.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';
import { WAIT } from './timing.js';

/*
 * The owner, 2026-12-03: "в thread вообще не могу картинку вставить" -- the
 * thread pane's composer showed the paperclip, but nobody took what it, a
 * paste or a drop gave (`attach`), and its tray was always empty. Now the
 * pane has a tray of its own, filled and put up the way the chat's composer
 * does it (drafts.ts `queueFiles`, `Store.stageFile`), and Send sends it the
 * same way (`sendQueued`: a file, or an album), into the thread and as a
 * reply to its root, the chat's own draft untouched.
 */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function until(test: () => boolean, ms = WAIT.timeout): Promise<void> {
    const end = Date.now() + ms;
    while (!test() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

afterEach(() => {
    document.body.innerHTML = '';
});

async function rig() {
    const backend = new Backend(new MockTransport({ autoScript: false, hostUploads: true }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<{ n: string; a: Args }> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push({ n, a: a ?? {} });
        notify(m, n, a);
    });
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        sent.push({ n, a: a ?? {} });
        return request(m, n, a);
    });
    store.settings.set(USE_THREADS, '1');
    await store.openChat(MIRA);
    threads(store).openPane('oid-mallard', 'parent-1', ROOT);
    return { backend, store, sent };
}

const png = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });

describe('files into a thread', () => {
    it('one picture with words goes as one send_file into the thread, a reply to its root, its caption the words', async () => {
        const { backend, store, sent } = await rig();
        const th = threads(store);
        th.attach([png('shot.png')]);
        expect(th.tray.map((q) => q.name)).toEqual(['shot.png']);
        // The tile has its picture and is going up already, as the chat's do.
        expect(th.tray[0]!.preview).not.toBe('');
        th.setText('look at this');
        th.send();
        await until(() => sent.some((s) => s.n === 'send_file'));
        const file = sent.find((s) => s.n === 'send_file')!.a;
        expect(file).toMatchObject({ chat: MIRA, thread: 'oid-mallard', thread_parent: 'parent-1', caption: 'look at this', reply_to_id: ROOT.id });
        expect(th.tray).toEqual([]);
        expect(th.text).toBe('');
        // The chat's own composer has nothing of it.
        expect(drafts(store).get(ACC, MIRA).tray).toEqual([]);
        expect(sent.some((s) => s.n === 'send' && s.a.body === 'look at this')).toBe(false);
        await backend.stop();
    });

    it('two pictures go as one album into the thread; a reply picked in the thread is what they answer', async () => {
        const { backend, store, sent } = await rig();
        const th = threads(store);
        await until(() => th.history.state.messages.length > 0);
        const target = th.history.state.messages[0]!;
        th.replyTo(target);
        th.attach([png('a.png'), png('b.png')]);
        th.send();
        await until(() => sent.some((s) => s.n === 'send_album'));
        const album = sent.find((s) => s.n === 'send_album')!.a;
        expect(album).toMatchObject({ thread: 'oid-mallard', thread_parent: 'parent-1', reply_to_id: target.id });
        expect((album.files as unknown[]).length).toBe(2);
        await backend.stop();
    });

    it('a picture alone, no words, still goes into the thread', async () => {
        const { backend, store, sent } = await rig();
        threads(store).attach([png('alone.png')]);
        threads(store).send();
        await until(() => sent.some((s) => s.n === 'send_file'));
        expect(sent.find((s) => s.n === 'send_file')!.a).toMatchObject({ thread: 'oid-mallard', reply_to_id: ROOT.id });
        await backend.stop();
    });

    it('a tile taken out, or the pane closed, stops its upload and sends nothing', async () => {
        const { backend, store, sent } = await rig();
        const th = threads(store);
        const unstage = vi.spyOn(store, 'unstageFile');
        th.attach([png('a.png'), png('b.png')]);
        th.unattach(th.tray[0]!.id);
        expect(th.tray.map((q) => q.name)).toEqual(['b.png']);
        th.close();
        expect(th.tray).toEqual([]);
        expect(unstage).toHaveBeenCalledTimes(2);
        await settle(50);
        expect(sent.some((s) => s.n === 'send_file' || s.n === 'send_album')).toBe(false);
        await backend.stop();
    });
});

describe('the thread pane takes files', () => {
    async function pane() {
        const r = await rig();
        const view = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = r.store.state;
            view.acc = s.activeAccount;
            view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            view.messages = s.messages;
            view.transfers = s.transfers;
            view.uploads = s.uploads;
        };
        view.store = r.store;
        draw();
        r.store.subscribe(draw);
        document.body.appendChild(view);
        await view.updateComplete;
        await settle();
        await view.updateComplete;
        const p = view.shadowRoot!.querySelector('aim-thread-pane') as AimThreadPane;
        await p.updateComplete;
        return { ...r, view, pane: p };
    }

    it("its paperclip's files and a paste (the composer's `attach`) go into the thread's tray, not the chat's", async () => {
        const { backend, store, pane: p } = await pane();
        const composer = p.shadowRoot!.querySelector('aim-composer') as AimComposer;
        // Files on, as in the chat's composer; a pasted picture is read as there (the shell's clipboard, where there is one).
        expect(composer.textOnly).toBe(false);
        expect(composer.clipboardImage).toBe(store.clipboardImage());
        composer.dispatchEvent(new CustomEvent('attach', { detail: { files: [png('pasted.png')] }, bubbles: true, composed: true }));
        await p.updateComplete;
        expect(threads(store).tray.map((q) => q.name)).toEqual(['pasted.png']);
        expect(drafts(store).get(ACC, MIRA).tray).toEqual([]);
        // The tray is drawn over the pane's field.
        await composer.updateComplete;
        expect(composer.tray.map((q) => q.name)).toEqual(['pasted.png']);
        // The tile's cross.
        composer.dispatchEvent(new CustomEvent('unattach', { detail: { id: composer.tray[0]!.id }, bubbles: true, composed: true }));
        expect(threads(store).tray).toEqual([]);
        await backend.stop();
    });

    it('files dropped on the thread go into its tray; Send sends them into the thread', async () => {
        const { backend, store, sent, view, pane: p } = await pane();
        const drop = new Event('drop', { bubbles: true, composed: true, cancelable: true });
        const file = png('dropped.png');
        Object.defineProperty(drop, 'dataTransfer', { value: { files: [file], items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) }], types: ['Files'] } });
        p.shadowRoot!.querySelector('.scroll')!.dispatchEvent(drop);
        expect(drop.defaultPrevented).toBe(true);
        expect(threads(store).tray.map((q) => q.name)).toEqual(['dropped.png']);
        expect(drafts(store).get(ACC, MIRA).tray).toEqual([]);
        const composer = p.shadowRoot!.querySelector('aim-composer') as AimComposer;
        composer.dispatchEvent(new CustomEvent('compose', { detail: { mentions: [] }, bubbles: true, composed: true }));
        await until(() => sent.some((s) => s.n === 'send_file'));
        expect(sent.find((s) => s.n === 'send_file')!.a).toMatchObject({ thread: 'oid-mallard' });
        // Its row going up is the pane's, not the timeline's.
        await view.updateComplete;
        const up = store.state.uploads.find((u) => u.name === 'dropped.png');
        if (up) {
            expect(up.thread).toBe('oid-mallard');
            const timeline = [...view.shadowRoot!.querySelectorAll('.rows aim-message-row')].some((r) => (r as unknown as { upload?: { id: string } }).upload?.id === up.id);
            expect(timeline).toBe(false);
        }
        await backend.stop();
    });
});
