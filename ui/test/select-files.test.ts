// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { keyOf } from '../src/protocol/message-key.js';
import type { Message, Transfer } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Selection, pickedFiles, selection } from '../src/state/selection.js';
import { Store } from '../src/state/store.js';
import { drafts } from '../src/state/drafts.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { noticeFor } from '../src/state/calls.js';
import { menuItems } from '../src/views/menus.js';

/*
 * #144 item 3: in selection mode each file of a message of several has a
 * tick of its own. Forward with some files ticked forwards those files
 * alone (`message forward` with `files`, libtacky 1.3.0-beta7); Delete
 * locally takes only those off this device (`message delete_files`); a
 * message ticked whole goes whole, as before.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const settle = () => new Promise((r) => setTimeout(r, 20));

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const done of open.splice(0)) await done();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

const urls = ['https://f.example/a.jpg', 'https://f.example/b.jpg', 'https://f.example/c.jpg'];
const pic = (url: string, name: string) => attachment({ type: 'image', name, mime: 'image/jpeg', url });
const files = () => [pic(urls[0]!, 'a.jpg'), pic(urls[1]!, 'b.jpg'), pic(urls[2]!, 'c.jpg')];

function msg(over: Partial<Message>): Message {
    return {
        id: 'al1',
        timestamp: 1_700_000_000_000_000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        content: { type: 'media', caption: 'three', attachments: files() },
        ...over,
    } as Message;
}

function bare(): Selection {
    return new Selection({ state: { openChat: '' }, subscribe: () => () => {} } as unknown as Store);
}

describe('Selection, file by file', () => {
    it('a file ticked on an unpicked message picks it with that file alone', () => {
        const s = bare();
        const m = msg({});
        s.toggleFile(m, 1);
        expect(s.has(keyOf(m))).toBe(true);
        expect(s.filesOf(keyOf(m))).toEqual([1]);
        expect(s.narrowed(m).content?.attachments?.map((a) => a.url)).toEqual([urls[1]]);
    });

    it('unticking a file of a whole message keeps the others; the last one unticked unpicks it', () => {
        const s = bare();
        const m = msg({});
        s.toggle(m);
        expect(s.filesOf(keyOf(m))).toBeNull();
        s.toggleFile(m, 0);
        expect(s.filesOf(keyOf(m))).toEqual([1, 2]);
        s.toggleFile(m, 2);
        s.toggleFile(m, 1);
        expect(s.has(keyOf(m))).toBe(false);
        expect(s.count).toBe(0);
    });

    it('every file ticked is the message whole again, and a tap on the message picks or drops it whole', () => {
        const s = bare();
        const m = msg({});
        s.toggleFile(m, 2);
        s.toggleFile(m, 0);
        expect(s.filesOf(keyOf(m))).toEqual([0, 2]);
        s.toggleFile(m, 1);
        expect(s.filesOf(keyOf(m))).toBeNull();
        expect(s.narrowed(m)).toBe(m);
        s.toggleFile(m, 1);
        s.toggle(m);
        expect(s.has(keyOf(m))).toBe(false);
        s.toggle(m);
        expect(s.filesOf(keyOf(m))).toBeNull();
    });

    it('a place past the files is passed over; clear forgets the ticks; pickedFiles lists only the partial rows', () => {
        const s = bare();
        const m = msg({});
        const other = msg({ id: 'al2', timestamp: 1_700_000_000_000_100 });
        s.toggleFile(m, 7);
        expect(s.count).toBe(0);
        s.toggleFile(m, 1);
        s.toggle(other);
        expect(pickedFiles(s, s.rows)).toEqual({ [keyOf(m)]: [1] });
        s.clear();
        s.toggle(m);
        expect(s.filesOf(keyOf(m))).toBeNull();
    });
});

describe('the row draws a tick per file while selecting', () => {
    const done: Transfer = { state: 'done', loaded: 9, total: 9, src: 'blob:x', width: 0, height: 0, error: '' };
    async function draw(m: Message, opts: { selected?: boolean; picked?: number[] | null } = {}): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.transfers = Object.fromEntries(urls.map((u) => [u, done]));
        el.selecting = true;
        el.selected = opts.selected ?? false;
        el.pickedFiles = opts.picked ?? null;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('one tick on each file of an album, none on a message of one file, none outside selection mode', async () => {
        const el = await draw(msg({}));
        const ticks = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.album .file .fpick')];
        expect(ticks.map((t) => t.dataset.pick)).toEqual(['0', '1', '2']);
        expect(ticks.map((t) => t.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);
        expect(ticks[1]!.getAttribute('aria-label')).toBe('Select b.jpg');
        const one = await draw(msg({ id: 'one', content: { type: 'media', caption: '', attachments: [files()[0]!] } }));
        expect(one.shadowRoot!.querySelector('.fpick')).toBeNull();
        el.selecting = false;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.fpick')).toBeNull();
    });

    it('a partly picked message ticks its chosen files, dims the rest and says mixed at its end', async () => {
        const el = await draw(msg({}), { selected: true, picked: [0, 2] });
        const ticks = [...el.shadowRoot!.querySelectorAll('.fpick')];
        expect(ticks.map((t) => t.getAttribute('aria-checked'))).toEqual(['true', 'false', 'true']);
        expect([...el.shadowRoot!.querySelectorAll('.file')].map((f) => f.classList.contains('file--off'))).toEqual([false, true, false]);
        expect(el.shadowRoot!.querySelector('.pick')!.getAttribute('aria-checked')).toBe('mixed');
        el.pickedFiles = null;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.pick')!.getAttribute('aria-checked')).toBe('true');
        expect([...el.shadowRoot!.querySelectorAll('.fpick')].every((t) => t.getAttribute('aria-checked') === 'true')).toBe(true);
    });

    it('a tap on a tick picks that file; a tap elsewhere on the row picks the message; Enter or Space on a tick picks its file', async () => {
        const m = msg({});
        const el = await draw(m);
        const files: unknown[] = [];
        const rows: unknown[] = [];
        el.addEventListener('toggle-select-file', (e) => files.push((e as CustomEvent).detail));
        el.addEventListener('toggle-select', (e) => rows.push((e as CustomEvent).detail));
        const tick = el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.fpick')[2]!;
        tick.click();
        expect(files).toEqual([{ key: keyOf(m), file: 2 }]);
        expect(rows).toEqual([]);
        el.shadowRoot!.querySelector<HTMLElement>('.album img.shot')!.click();
        expect(rows).toEqual([{ key: keyOf(m) }]);
        tick.focus();
        for (const key of ['Enter', ' ']) tick.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true }));
        expect(files).toEqual([{ key: keyOf(m), file: 2 }, { key: keyOf(m), file: 2 }, { key: keyOf(m), file: 2 }]);
        expect(rows).toHaveLength(1);
    });
});

/** The chat page on the mock with every call kept, an album from Pavel last. */
async function page() {
    const mock = new MockTransport({ autoScript: false });
    const backend = new Backend(mock, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    backend.notify('mock', 'message', { jid: PAVEL, message: { id: 'album-1', is_outgoing: false, from_jid: PAVEL, content: { type: 'media', caption: 'three', attachments: files() } } as never });
    await vi.waitFor(() => expect(store.state.messages.some((m) => m.id === 'album-1')).toBe(true));
    // Our own album beside it, for Delete… (for everyone or on this device).
    backend.notify('mock', 'message', { jid: PAVEL, message: { id: 'album-2', is_outgoing: true, from_jid: ACC, content: { type: 'media', caption: 'ours', attachments: files() } } as never });
    await vi.waitFor(() => expect(store.state.messages.some((m) => m.id === 'album-2')).toBe(true));
    const sent: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    });
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
        view.callNotice = noticeFor(s.callNotices, s.activeAccount, s.openChat);
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.append(view);
    await view.updateComplete;
    open.push(async () => {
        await backend.stop();
        view.remove();
    });
    const album = () => store.state.messages.find((m) => m.id === 'album-1')!;
    const row = () => [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')].find((r) => r.message?.id === 'album-1')!;
    return { store, view, frames, album, row };
}

async function answer(store: Store, yes: boolean): Promise<{ title: string; text: string }> {
    await settle();
    const d = store.ui.state.dialog;
    if (d?.type !== 'confirm') throw new Error('no confirmation up');
    const seen = { title: d.title ?? '', text: d.text ?? '' };
    d.resolve(yes);
    await settle();
    return seen;
}

describe('the selection bar acts on the ticked files', () => {
    it('a tick on a file in the open chat picks the message with that file, its row drawn so', async () => {
        const { store, view, album, row } = await page();
        selection(store).toggle(store.state.messages[0]!);
        await view.updateComplete;
        await row().updateComplete;
        row().shadowRoot!.querySelectorAll<HTMLButtonElement>('.fpick')[1]!.click();
        await view.updateComplete;
        await row().updateComplete;
        expect(selection(store).filesOf(keyOf(album()))).toEqual([1]);
        expect(row().pickedFiles).toEqual([1]);
        expect([...row().shadowRoot!.querySelectorAll('.fpick')].map((t) => t.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    });

    it('Forward… with two files of three ticked sends one forward naming those two, a message ticked whole none', async () => {
        const { store, view, frames, album } = await page();
        const other = store.state.messages.find((m) => m.id && m.id !== 'album-1' && m.content?.type === 'text')!;
        selection(store).toggle(other);
        selection(store).toggleFile(album(), 2);
        selection(store).toggleFile(album(), 0);
        await view.updateComplete;
        view.shadowRoot!.querySelector<HTMLButtonElement>('button.tool[title="Forward…"]')!.click();
        await settle();
        const d = store.ui.state.sheets.at(-1);
        expect(d?.kind).toBe('forward');
        expect((d?.props as { files?: unknown }).files).toEqual({ [keyOf(album())]: [0, 2] });
        // The picker's one chat: the forward waits over its composer, then goes with the files.
        drafts(store).forward(ACC, 'mira@another.im', PAVEL, [keyOf(other), keyOf(album())], { author: '', body: '', kind: '', thumb: '' }, (d?.props as { files: Record<string, number[]> }).files);
        drafts(store).send(ACC, 'mira@another.im');
        await settle();
        const fw = frames('message', 'forward');
        expect(fw.map((a) => [a.id, a.files])).toEqual([
            [other.id, undefined],
            ['album-1', [0, 2]],
        ]);
    });

    it('Delete locally with only files ticked asks about the files and takes those off the message, which stays', async () => {
        const { store, view, frames, album } = await page();
        selection(store).toggleFile(album(), 1);
        await view.updateComplete;
        view.shadowRoot!.querySelector<HTMLButtonElement>('button.tool[title="Delete locally"]')!.click();
        expect(selection(store).count).toBe(0);
        expect(await answer(store, true)).toEqual({ title: 'Delete 1 file locally?', text: 'The file is deleted from this device only.' });
        expect(frames('message', 'delete_files')).toEqual([{ acc: ACC, chat: PAVEL, id: 'album-1', files: [1] }]);
        expect(frames('message', 'delete')).toEqual([]);
        await vi.waitFor(() => expect(album().content?.attachments?.map((a) => a.url)).toEqual([urls[0], urls[2]]));
    });

    it('Delete locally of a whole message and some files of another: one delete, one delete_files, both said', async () => {
        const { store, view, frames, album } = await page();
        const other = store.state.messages.find((m) => m.id && m.id !== 'album-1' && m.content?.type === 'text')!;
        selection(store).toggle(other);
        selection(store).toggle(album());
        selection(store).toggleFile(album(), 0);
        await view.updateComplete;
        view.shadowRoot!.querySelector<HTMLButtonElement>('button.tool[title="Delete locally"]')!.click();
        const q = await answer(store, true);
        expect(q.title).toBe('Delete 2 messages locally?');
        expect(q.text).toContain('Of the others, only the ticked files.');
        expect(frames('message', 'delete')).toEqual([{ acc: ACC, chat: PAVEL, ids: [other.id] }]);
        expect(frames('message', 'delete_files')).toEqual([{ acc: ACC, chat: PAVEL, id: 'album-1', files: [1, 2] }]);
    });

    it('a message ticked whole still goes whole: Delete locally names it in message delete', async () => {
        const { store, view, frames, album } = await page();
        selection(store).toggle(album());
        await view.updateComplete;
        view.shadowRoot!.querySelector<HTMLButtonElement>('button.tool[title="Delete locally"]')!.click();
        expect((await answer(store, true)).title).toBe('Delete the message locally?');
        expect(frames('message', 'delete')).toEqual([{ acc: ACC, chat: PAVEL, ids: ['album-1'] }]);
        expect(frames('message', 'delete_files')).toEqual([]);
    });
});

describe('Delete… with files ticked (#144 item 3 beside the picked messages’ Delete…)', () => {
    /** The choice up now, answered with `pick`; what it asked. */
    async function choose(store: Store, pick: 'confirm' | 'alternate') {
        await settle();
        const d = store.ui.state.dialog;
        if (d?.type !== 'confirm' || !d.alternate) throw new Error('no choice up');
        const seen = { title: d.title, text: d.text };
        if (pick === 'alternate') d.onAlternate!();
        else d.resolve(true);
        await settle();
        return seen;
    }
    const ours = (store: Store) => store.state.messages.find((m) => m.id === 'album-2')!;
    const ownText = (store: Store) => store.state.messages.find((m) => m.is_outgoing && !m.retracted && !!m.id && m.content?.type === 'text')!;
    const button = (view: AimChatView, title: string) => view.shadowRoot!.querySelector<HTMLButtonElement>(`button.tool[title="${title}"]`);

    it('files of our own message alone: no Delete for everyone, the files question, delete_files only', async () => {
        const { store, view, frames } = await page();
        selection(store).toggleFile(ours(store), 0);
        await view.updateComplete;
        expect(button(view, 'Delete…')).toBeNull();
        button(view, 'Delete locally')!.click();
        expect(await answer(store, true)).toEqual({ title: 'Delete 1 file locally?', text: 'The file is deleted from this device only.' });
        expect(frames('message', 'delete_files')).toEqual([{ acc: ACC, chat: PAVEL, id: 'album-2', files: [0] }]);
        expect(frames('message', 'retract')).toEqual([]);
        expect(frames('message', 'delete')).toEqual([]);
    });

    it('our whole message and files of our album: Delete for everyone retracts the whole one, the files go from this device only', async () => {
        const { store, view, frames } = await page();
        const whole = ownText(store);
        selection(store).toggle(whole);
        selection(store).toggleFile(ours(store), 1);
        selection(store).toggleFile(ours(store), 2);
        await view.updateComplete;
        button(view, 'Delete…')!.click();
        expect(await choose(store, 'confirm')).toEqual({
            title: 'Delete 2 messages?',
            text: 'For everyone, it will read “Message retracted”; the text stays in its history here. Ticked files are deleted on this device only, either way.',
        });
        await vi.waitFor(() => expect(frames('message', 'delete_files')).toHaveLength(1));
        expect(frames('message', 'retract').map((f) => f.id)).toEqual([whole.id]);
        expect(frames('message', 'delete_files')).toEqual([{ acc: ACC, chat: PAVEL, id: 'album-2', files: [1, 2] }]);
        expect(frames('message', 'delete')).toEqual([]);
        await vi.waitFor(() => expect(ours(store).content?.attachments?.map((a) => a.url)).toEqual([urls[0]]));
    });

    it('the same on this device: message delete for the whole one, delete_files for the files, nothing retracted', async () => {
        const { store, view, frames } = await page();
        const whole = ownText(store);
        const theirs = store.state.messages.find((m) => m.id === 'album-1')!;
        selection(store).toggle(whole);
        selection(store).toggle(theirs);
        selection(store).toggleFile(ours(store), 0);
        await view.updateComplete;
        button(view, 'Delete…')!.click();
        const asked = await choose(store, 'alternate');
        expect(asked.title).toBe('Delete 3 messages?');
        expect(asked.text).toBe('Yours will read “Message retracted” for everyone; the others are deleted on this device only. Ticked files are deleted on this device only, either way.');
        await vi.waitFor(() => expect(frames('message', 'delete_files')).toHaveLength(1));
        expect(frames('message', 'retract')).toEqual([]);
        expect([...(frames('message', 'delete')[0]!.ids as string[])].sort()).toEqual([whole.id!, 'album-1'].sort());
        expect(frames('message', 'delete_files')).toEqual([{ acc: ACC, chat: PAVEL, id: 'album-2', files: [0] }]);
    });

    it('a picked bubble’s Delete… carries the selection’s ticked files too', async () => {
        const { store, view, frames } = await page();
        const whole = ownText(store);
        selection(store).toggle(whole);
        selection(store).toggleFile(ours(store), 2);
        await view.updateComplete;
        const chat = store.state.chats.find((c) => c.jid === PAVEL)!;
        const del = menuItems('message', { acc: ACC, chat, message: whole }, store).find((i) => i.label === 'Delete…');
        expect(del).toBeTruthy();
        del!.run();
        await choose(store, 'confirm');
        await vi.waitFor(() => expect(frames('message', 'delete_files')).toHaveLength(1));
        expect(frames('message', 'retract').map((f) => f.id)).toEqual([whole.id]);
        expect(frames('message', 'delete_files')).toEqual([{ acc: ACC, chat: PAVEL, id: 'album-2', files: [2] }]);
    });
});
