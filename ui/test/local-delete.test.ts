// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { mockId } from '../src/protocol/mock/ids.js';
import { keyOf } from '../src/protocol/message-key.js';
import { selection } from '../src/state/selection.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { deleteLocally } from '../src/views/local-delete.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { noticeFor } from '../src/state/calls.js';
import { TackyApi } from '../src/protocol/api.js';
import { ChatHistory } from '../src/state/history.js';
import { fakeBackend } from './fake-transport.js';

/*
 * Clear history… and Delete locally (the user, 2026-11-07): this device's
 * copy only, asked first in the words of the "Keep message history"
 * setting, `message clear_history` and `message delete` with the rows' ids,
 * and the rows gone from the open chat as <Cleared> and <Deleted> come.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

const KEEP_ONE = "The message leaves this chat but stays in this device's archive. Nothing is deleted elsewhere.";
const GONE_ONE = 'The message and its files are deleted from this device only.';
const KEEP_MANY = "The messages leave this chat but stay in this device's archive. Nothing is deleted elsewhere.";
const GONE_MANY = 'The messages and their files are deleted from this device only.';

const settle = () => new Promise((r) => setTimeout(r, 20));

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const done of open.splice(0)) await done();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

/** The chat page on the mock with every call kept, as chat-view.test.ts has it. */
async function page(jid = PAVEL) {
    const mock = new MockTransport({ autoScript: false });
    let hear: (frame: InboundFrame) => void = () => undefined;
    const start = mock.start.bind(mock);
    mock.start = (onFrame) => {
        hear = onFrame;
        return start(onFrame);
    };
    const event = (module: string, name: string, args: Record<string, JsonValue>) => hear(['event', module, name, args]);
    const backend = new Backend(mock, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
    const sent: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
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
    const chat = () => store.state.chats.find((c) => c.jid === jid)!;
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    open.push(done);
    return { store, view, frames, event, chat };
}

/** The dialog up now, answered. */
async function answer(store: Store, yes: boolean): Promise<{ title: string; text: string; confirm: string }> {
    await settle();
    const d = store.ui.state.dialog;
    if (d?.type !== 'confirm') throw new Error('no confirmation up');
    const seen = { title: d.title ?? '', text: d.text ?? '', confirm: d.confirm ?? '' };
    d.resolve(yes);
    await settle();
    return seen;
}

function row(over: Partial<Message>): Message {
    return {
        id: 'x1',
        timestamp: 1,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        sticker: false,
        mentions_me: false,
        content: { type: 'text', body: 'hello' },
        ...over,
    } as Message;
}

const labels = (items: Array<{ label: string }>) => items.map((i) => i.label);

describe('Clear history…', () => {
    it('is on the row menu and the header menu of a contact’s chat and a room’s, not of a secret chat', async () => {
        const { store, chat } = await page();
        const pavel = chat();
        const room = store.state.chats.find((c) => c.jid === ROOM)!;
        for (const c of [pavel, room]) {
            expect(labels(menuItems('chat-row', { acc: ACC, chat: c }, store))).toContain('Clear history…');
            expect(labels(menuItems('chat-header', { acc: ACC, chat: c }, store))).toContain('Clear history…');
        }
        // An OTR secret chat has Delete secret chat…; a Telegram one its own two-sided Clear history…, mtproto's.
        const otr: ChatEntry = { ...pavel, jid: `${PAVEL}/otr`, kind: 'secret' };
        expect(labels(menuItems('chat-row', { acc: ACC, chat: otr }, store))).not.toContain('Clear history…');
        expect(labels(menuItems('chat-header', { acc: ACC, chat: otr }, store))).not.toContain('Clear history…');
        const tg: ChatEntry = { ...pavel, jid: 'secret-1@telegram.another.im', kind: 'mtproto' };
        const ours = (items: Array<{ label: string; danger?: boolean }>) => items.filter((i) => i.label === 'Clear history…' && i.danger);
        expect(ours(menuItems('chat-row', { acc: ACC, chat: tg }, store))).toEqual([]);
        expect(ours(menuItems('chat-header', { acc: ACC, chat: tg }, store))).toEqual([]);
    });

    it('asks first, in the archive’s words with Keep message history on, and clears nothing on No', async () => {
        const { store, frames, chat } = await page();
        menuItems('chat-header', { acc: ACC, chat: chat() }, store).find((i) => i.label === 'Clear history…')!.run();
        expect(await answer(store, false)).toEqual({ title: 'Clear the history?', text: KEEP_MANY, confirm: 'Clear' });
        expect(frames('message', 'clear_history')).toEqual([]);
        expect(store.state.messages.length).toBeGreaterThan(0);
    });

    it('says the rows are deleted with their files with it off, then clears the chat on this device and the view empties', async () => {
        const { store, frames, chat } = await page();
        store.settings.set('preserve_history', '0');
        await settle();
        menuItems('chat-row', { acc: ACC, chat: chat() }, store).find((i) => i.label === 'Clear history…')!.run();
        expect((await answer(store, true)).text).toBe(GONE_MANY);
        expect(frames('message', 'clear_history')).toEqual([{ acc: ACC, chat: PAVEL }]);
        await vi.waitFor(() => expect(store.state.messages).toEqual([]));
        expect(chat().last_message).toBeUndefined();
    });
});

describe('Delete locally', () => {
    it('is on any row’s menu that has an id but ours: theirs, a call, a sticker, a tombstone; in a room and a secret chat too', async () => {
        const { store, chat } = await page();
        const pavel = chat();
        const room = store.state.chats.find((c) => c.jid === ROOM)!;
        const rows = [
            row({ is_outgoing: true }),
            row({}),
            row({ content: { type: 'call', call: { direction: 'in', state: 'missed', media: 'audio', duration: 0 } } as never }),
            row({ sticker: true, content: { type: 'media', attachments: [] } as never }),
            row({ retracted: true, content: undefined }),
        ];
        for (const c of [pavel, room, { ...pavel, kind: 'secret' } as ChatEntry]) {
            for (const m of rows) {
                const names = labels(menuItems('message', { acc: ACC, chat: c, message: m }, store));
                // Ours can be retracted, in a room too (anotherim-js#99): one Delete… that asks which (#148).
                const retractable = m === rows[0];
                expect(names).toContain(retractable ? 'Delete…' : 'Delete locally');
                expect(names).not.toContain(retractable ? 'Delete locally' : 'Delete…');
            }
        }
        // A scheduled row has no id: there is nothing to name it by.
        const scheduled = row({ id: undefined, is_outgoing: true, schedule_id: 's1', scheduled_at: 9 });
        expect(labels(menuItems('message', { acc: ACC, chat: pavel, message: scheduled }, store))).not.toContain('Delete locally');
    });

    it('asks in the singular with the setting’s words, then deletes the row by its id and the view drops it at once', async () => {
        const { store, frames, chat } = await page();
        const all = store.state.messages;
        const m = all.find((x) => !x.is_outgoing && !!x.id)!;
        const item = () => menuItems('message', { acc: ACC, chat: chat(), message: m }, store).find((i) => i.label === 'Delete locally')!;
        item().run();
        expect(await answer(store, false)).toEqual({ title: 'Delete the message locally?', text: KEEP_ONE, confirm: 'Delete' });
        expect(frames('message', 'delete')).toEqual([]);
        store.settings.set('preserve_history', '0');
        await settle();
        item().run();
        expect((await answer(store, true)).text).toBe(GONE_ONE);
        expect(frames('message', 'delete')).toEqual([{ acc: ACC, chat: PAVEL, ids: [m.id] }]);
        // Only that row goes; the others stay as they were, in their order.
        await vi.waitFor(() => expect(store.state.messages.map((x) => x.id)).toEqual(all.filter((x) => x !== m).map((x) => x.id)));
    });

    it('drops the rows a <Deleted> names, captions folded in included, at once; another chat’s event changes nothing', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const opened = history.open(ACC, PAVEL, false);
        transport.answer('message', 'history', [row({ id: 'a', timestamp: 100 }), row({ id: 'b', timestamp: 200 }), row({ id: 'c', timestamp: 300 }), row({ id: 'd', timestamp: 400 })] as never);
        await opened;
        const ids = () => history.state.messages.map((m) => m.id);
        transport.event('message', 'Deleted', { acc: ACC, jid: ROOM, ids: ['a'] });
        expect(ids()).toEqual(['a', 'b', 'c', 'd']);
        transport.event('message', 'Deleted', { acc: ACC, jid: PAVEL, ids: ['a', 'c', 'caption-not-held'] });
        expect(ids()).toEqual(['b', 'd']);
        // Nothing is asked again: the rows left stay where they were.
        expect(transport.calls('message', 'history')).toHaveLength(1);
        transport.event('message', 'Cleared', { acc: ACC, jid: ROOM });
        expect(ids()).toEqual(['b', 'd']);
        transport.event('message', 'Cleared', { acc: ACC, jid: PAVEL });
        expect(ids()).toEqual([]);
    });

    it('is one Delete… with Delete (for everyone) on our own message, last past a divider; one Delete… on the selection bar too', async () => {
        const { store, view, chat, frames } = await page();
        const ours = store.state.messages.find((m) => m.is_outgoing && !m.retracted)!;
        const items = menuItems('message', { acc: ACC, chat: chat(), message: ours }, store);
        const names = labels(items);
        // #148: one red item, not two one above the other (interop batch 1: they were taken for each other).
        expect(names.filter((n) => n.startsWith('Delete'))).toEqual(['Delete…']);
        expect(items.at(-1)).toMatchObject({ label: 'Delete…', danger: true, separator: true });
        selection(store).toggle(ours);
        await view.updateComplete;
        const bar = [...view.shadowRoot!.querySelectorAll<HTMLButtonElement>('header button.tool')].map((b) => b.title);
        expect(bar.filter((n) => n.startsWith('Delete'))).toEqual(['Delete…']);
        // Forward and Delete lead the bar in words, Cancel ends it (chat-view.ts #selectionHeader).
        expect(bar.at(-1)).toBe('Clear selection');
        expect(view.shadowRoot!.querySelector('header .pick-main[data-act="delete"]')?.textContent?.trim()).toMatch(/^Delete\s+1$/);
        selection(store).clear();
        // Its choice is the only question: on this device, deleted at once.
        items.at(-1)!.run();
        await settle();
        const d = store.ui.state.dialog;
        expect(d).toMatchObject({ type: 'confirm', title: 'Delete message?', confirm: 'Delete for everyone', alternate: 'Delete on this device' });
        if (d?.type === 'confirm') d.onAlternate!();
        await settle();
        expect(store.ui.state.dialog).toBeNull();
        expect(frames('message', 'delete')).toEqual([{ acc: ACC, chat: PAVEL, ids: [ours.id] }]);
        expect(frames('message', 'retract')).toEqual([]);
    });

    it('from the selection header: the plural with the count, one call with the picked ids, the selection left', async () => {
        const { store, view, frames } = await page();
        const [a, c] = store.state.messages.filter((m) => !m.is_outgoing && !!m.id);
        selection(store).toggle(a!);
        selection(store).toggle(c!);
        await view.updateComplete;
        const button = view.shadowRoot!.querySelector<HTMLButtonElement>('button.tool[title="Delete locally"]')!;
        expect(button).toBeTruthy();
        button.click();
        expect(selection(store).count).toBe(0);
        expect(await answer(store, true)).toEqual({ title: 'Delete 2 messages locally?', text: KEEP_MANY, confirm: 'Delete' });
        expect(frames('message', 'delete')).toEqual([{ acc: ACC, chat: PAVEL, ids: [a!.id, c!.id] }]);
        await vi.waitFor(() => expect(store.state.messages.map((m) => m.id)).not.toContain(a!.id));
        expect(store.state.messages.map((m) => m.id)).not.toContain(c!.id);
    });

    it('makes one call per chat for messages of two chats, each with its own ids', async () => {
        const { store, frames } = await page();
        const p = (HISTORY[PAVEL] ?? []).slice(0, 2);
        const r = (HISTORY[ROOM] ?? []).slice(0, 1);
        const picks = [
            { chat: PAVEL, message: { ...p[0]!, id: mockId(p[0]!.timestamp) } },
            { chat: ROOM, message: { ...r[0]!, id: mockId(r[0]!.timestamp) } },
            { chat: PAVEL, message: { ...p[1]!, id: mockId(p[1]!.timestamp) } },
        ];
        const went = deleteLocally(store, ACC, picks);
        expect((await answer(store, true)).title).toBe('Delete 3 messages locally?');
        await went;
        expect(frames('message', 'delete')).toEqual([
            { acc: ACC, chat: PAVEL, ids: [mockId(p[0]!.timestamp), mockId(p[1]!.timestamp)] },
            { acc: ACC, chat: ROOM, ids: [mockId(r[0]!.timestamp)] },
        ]);
    });

    it('takes a row libtacky has no more as deleted already, and asks nothing for rows with no id', async () => {
        const { store, frames } = await page();
        const went = deleteLocally(store, ACC, [{ chat: PAVEL, message: row({ id: 'nope' }) }]);
        await answer(store, true);
        await went;
        // Gone already: nothing to say (phantom-delete.test.ts; a real refusal still says why).
        expect(store.ui.state.toast).toBe('');
        await deleteLocally(store, ACC, [{ chat: PAVEL, message: row({ id: undefined }) }]);
        expect(store.ui.state.dialog).toBeFalsy();
        expect(frames('message', 'delete')).toHaveLength(1);
    });
});

/*
 * Delete… on several picked messages (the user, 2026-11-23: three of ours
 * picked in a 1:1 OMEMO chat, "Delete for everyone" retracted one of them):
 * the selection bar's Delete… and a picked bubble's own Delete… stand for
 * every picked message, the question names the count, for everyone
 * retracts each of ours and deletes the others here, on this device
 * deletes them all.
 */
describe('Delete… on picked messages', () => {
    /** The choice up now, answered with `pick`; what it asked. */
    async function choose(store: Store, pick: 'confirm' | 'alternate' | null) {
        await settle();
        const d = store.ui.state.dialog;
        if (d?.type !== 'confirm' || !d.alternate) throw new Error('no choice up');
        const seen = { title: d.title, text: d.text, confirm: d.confirm, alternate: d.alternate };
        if (pick === 'alternate') d.onAlternate!();
        else d.resolve(pick === 'confirm');
        await settle();
        return seen;
    }
    const barButton = (view: AimChatView, title: string) => view.shadowRoot!.querySelector<HTMLButtonElement>(`header button.tool[title="${title}"]`);
    const ownRows = (store: Store) => store.state.messages.filter((m) => m.is_outgoing && !m.retracted).slice(0, 3);
    const theirRow = (store: Store) => store.state.messages.find((m) => !m.is_outgoing && !m.retracted && !!m.id)!;

    it('from the bar, three of ours: "Delete 3 messages?", and Delete for everyone retracts all three', async () => {
        const { store, view, frames } = await page();
        const ours = ownRows(store);
        expect(ours).toHaveLength(3);
        for (const m of ours) selection(store).toggle(m);
        await view.updateComplete;
        expect(barButton(view, 'Delete locally')).toBeNull();
        barButton(view, 'Delete…')!.click();
        expect(selection(store).count).toBe(0);
        expect(await choose(store, 'confirm')).toEqual({
            title: 'Delete 3 messages?',
            text: 'For everyone, they will read “Message retracted”; the text stays in their history here.',
            confirm: 'Delete for everyone',
            alternate: 'Delete on this device',
        });
        await vi.waitFor(() => expect(frames('message', 'retract')).toHaveLength(3));
        expect(frames('message', 'retract').map((f) => f.id)).toEqual(ours.map((m) => m.id));
        expect(frames('message', 'delete')).toEqual([]);
        await vi.waitFor(() => expect(store.state.messages.filter((m) => ours.some((o) => o.id === m.id)).every((m) => m.retracted)).toBe(true));
    });

    it('from the bar, three of ours: Delete on this device deletes all three in one call, nothing retracted', async () => {
        const { store, view, frames } = await page();
        const ours = ownRows(store);
        for (const m of ours) selection(store).toggle(m);
        await view.updateComplete;
        barButton(view, 'Delete…')!.click();
        await choose(store, 'alternate');
        expect(store.ui.state.dialog).toBeNull();
        expect(frames('message', 'delete')).toEqual([{ acc: ACC, chat: PAVEL, ids: ours.map((m) => m.id) }]);
        expect(frames('message', 'retract')).toEqual([]);
        await vi.waitFor(() => expect(store.state.messages.some((m) => ours.some((o) => o.id === m.id))).toBe(false));
    });

    it('ours and theirs picked: for everyone retracts ours alone and deletes theirs here; on this device deletes all', async () => {
        const { store, view, frames } = await page();
        const ours = ownRows(store).slice(0, 2);
        const theirs = theirRow(store);
        for (const m of [...ours, theirs]) selection(store).toggle(m);
        await view.updateComplete;
        barButton(view, 'Delete…')!.click();
        const asked = await choose(store, 'confirm');
        expect(asked.title).toBe('Delete 3 messages?');
        expect(asked.text).toBe('Yours will read “Message retracted” for everyone; the others are deleted on this device only.');
        await vi.waitFor(() => expect(frames('message', 'delete')).toHaveLength(1));
        expect(frames('message', 'retract').map((f) => f.id)).toEqual(ours.map((m) => m.id));
        expect(frames('message', 'delete')).toEqual([{ acc: ACC, chat: PAVEL, ids: [theirs.id] }]);
    });

    it('ours and theirs picked, on this device: one call with all three', async () => {
        const { store, view, frames } = await page();
        const ours = ownRows(store).slice(0, 2);
        const theirs = theirRow(store);
        for (const m of [...ours, theirs]) selection(store).toggle(m);
        await view.updateComplete;
        barButton(view, 'Delete…')!.click();
        await choose(store, 'alternate');
        expect(frames('message', 'retract')).toEqual([]);
        expect(frames('message', 'delete')).toHaveLength(1);
        expect([...(frames('message', 'delete')[0]!.ids as string[])].sort()).toEqual([...ours, theirs].map((m) => m.id!).sort());
    });

    it('a picked bubble’s own Delete… stands for the whole selection; an unpicked one’s for itself', async () => {
        const { store, view, chat, frames } = await page();
        const ours = ownRows(store);
        const theirs = theirRow(store);
        for (const m of ours) selection(store).toggle(m);
        await view.updateComplete;
        // Theirs is not picked: its menu is its own, Delete locally for it alone.
        expect(labels(menuItems('message', { acc: ACC, chat: chat(), message: theirs }, store))).toContain('Delete locally');
        const item = menuItems('message', { acc: ACC, chat: chat(), message: ours[1]! }, store).find((i) => i.label === 'Delete…')!;
        item.run();
        expect(selection(store).count).toBe(0);
        expect((await choose(store, 'confirm')).title).toBe('Delete 3 messages?');
        await vi.waitFor(() => expect(frames('message', 'retract')).toHaveLength(3));
        // A theirs picked with ours: its own menu offers Delete… for them all.
        selection(store).toggle(ours[0]!);
        selection(store).toggle(theirs);
        const mixed = menuItems('message', { acc: ACC, chat: chat(), message: theirs }, store);
        expect(labels(mixed)).toContain('Delete…');
        expect(labels(mixed)).not.toContain('Delete locally');
        // One picked alone is no selection to stand for: the bubble's single question.
        selection(store).clear();
        selection(store).toggle(ours[0]!);
        menuItems('message', { acc: ACC, chat: chat(), message: ours[0]! }, store).find((i) => i.label === 'Delete…')!.run();
        expect((await choose(store, null)).title).toBe('Delete message?');
        expect(selection(store).count).toBe(1);
    });

    it('draws its three buttons in one row of a wider card (the user, 2026-11-23: the third wrapped)', async () => {
        const { store, view } = await page();
        const overlays = document.createElement('aim-overlays') as HTMLElement & { store: Store; updateComplete: Promise<boolean> };
        overlays.store = store;
        document.body.appendChild(overlays);
        for (const m of ownRows(store)) selection(store).toggle(m);
        await view.updateComplete;
        barButton(view, 'Delete…')!.click();
        await settle();
        await overlays.updateComplete;
        const form = overlays.shadowRoot!.querySelector('form.dialog')!;
        expect(form.classList.contains('dialog--three')).toBe(true);
        expect([...form.querySelectorAll('.buttons button')].map((b) => b.textContent!.trim())).toEqual(['Cancel', 'Delete on this device', 'Delete for everyone']);
        await choose(store, null);
        // A plain question keeps the narrow card.
        void store.ui.confirm({ title: 'Delete 2 messages locally?', confirm: 'Delete' });
        await overlays.updateComplete;
        expect(overlays.shadowRoot!.querySelector('form.dialog')!.classList.contains('dialog--three')).toBe(false);
        store.ui.state.dialog?.type === 'confirm' && store.ui.state.dialog.resolve(false);
        overlays.remove();
    });

    it('says how many did not go when tacky refuses some, once', async () => {
        const { store, view } = await page();
        const ours = ownRows(store);
        let n = 0;
        vi.spyOn(store.api, 'messageRetract').mockImplementation(async () => {
            if (n++ === 1) throw new Error('No such message to retract');
        });
        const toast = vi.spyOn(store.ui, 'toast');
        for (const m of ours) selection(store).toggle(m);
        await view.updateComplete;
        barButton(view, 'Delete…')!.click();
        await choose(store, 'confirm');
        await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
        expect(toast).toHaveBeenCalledWith('1 message not deleted: No such message to retract');
        expect(n).toBe(3);
    });

    it('retracts ours in a gateway channel, and says so when tacky refuses (anotherim-js#99)', async () => {
        const { store } = await page(ROOM);
        // A tackygram channel: a room whose disco#info says kind = channel.
        const channel = { ...store.state.chats.find((c) => c.jid === ROOM)!, jid: '-100@telegram.example', channel: true } as ChatEntry;
        const ours = row({ id: 'post-1', timestamp: 7, is_outgoing: true });
        const retract = vi.spyOn(store.api, 'messageRetract').mockResolvedValue(undefined as never);
        const toast = vi.spyOn(store.ui, 'toast');
        const item = () => menuItems('message', { acc: ACC, chat: channel, message: ours }, store).find((i) => i.label === 'Delete…')!;
        item().run();
        expect((await choose(store, 'confirm')).confirm).toBe('Delete for everyone');
        expect(retract).toHaveBeenCalledWith(ACC, '-100@telegram.example', keyOf(ours));
        expect(toast).not.toHaveBeenCalled();
        // The libtacky 1.2.9 error answer reaches the user, never a quiet nothing.
        retract.mockRejectedValueOnce(new Error('The message has no id to retract it by'));
        item().run();
        await choose(store, 'confirm');
        await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('Message not deleted: The message has no id to retract it by'));
    });
});
