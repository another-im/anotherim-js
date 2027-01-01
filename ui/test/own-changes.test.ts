// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyOf } from '../src/protocol/message-key.js';
import type { Message } from '../src/protocol/model.js';
import { drafts } from '../src/state/drafts.js';
import { ownChanges } from '../src/state/own-changes.js';
import { forgetLocal } from '../src/state/local-keys.js';
import { Store } from '../src/state/store.js';
import * as windows from '../src/state/windows.js';
import { react } from '../src/views/chat-actions.js';
import { SEND_OFFLINE } from '../src/state/preferences.js';
import '../src/views/chat-view.js';
import { ANN, page, settle, until, world } from './sealed-rig.js';

/*
 * A correction, a reaction and a retraction made with no connection
 * (libtacky 1.5.0-rc2 keeps them, over a restart too, and says nowhere that
 * they wait): the rows say so. And a correction refused later (`message
 * <EditRefused>`): the row as it was, with why, the new words not lost.
 */

const PAVEL = 'pavel@another.im';
const NET = 'Waiting for network';

type World = Awaited<ReturnType<typeof world>>;
type Page = Awaited<ReturnType<typeof page>>;

const caughtUp = (w: World, args = {}) => w.backend.notify('mock', 'emit', { module: 'message', name: 'CatchupDone', args: { acc: ANN, jid: '', count: 0, ...args } });
const find = (store: Store, words: string) => store.state.messages.find((m) => m.content?.body === words)!;
const rowOf = (p: Page, m: Message) => [...p.root.querySelectorAll('aim-message-row')].find((r) => r.message && keyOf(r.message) === keyOf(m))!.shadowRoot!;

async function said(w: World, ...words: string[]): Promise<Page> {
    const p = await page(w.store, PAVEL);
    for (const body of words) {
        await w.backend.request('message', 'send', { acc: ANN, chat: PAVEL, body });
        await until(() => find(w.store, body)?.server_status === '');
    }
    w.store.settings.set(SEND_OFFLINE, '1');
    return p;
}

async function offline(w: World) {
    w.backend.notify('conn', 'set_online', { online: 0 });
    await until(() => w.store.state.connState[ANN] === 'offline');
}

async function online(w: World) {
    w.backend.notify('conn', 'set_online', { online: 1 });
    await until(() => w.store.state.connState[ANN] === 'connected');
}

function edit(store: Store, m: Message, words: string) {
    const d = drafts(store);
    d.edit(ANN, PAVEL, m);
    d.setText(ANN, PAVEL, words);
    d.send(ANN, PAVEL);
}

beforeEach(() => localStorage.clear());
afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('a correction that came back refused', () => {
    const refuse = (w: World) => w.backend.notify('mock', 'editRefused', { jid: PAVEL, condition: 'encrypt', error: 'no OMEMO keys for the recipient after 3 connections' });

    it('puts the row back, says why on it, and has the new words up in the composer again', async () => {
        const w = await world();
        const p = await said(w, 'first');
        const toast = vi.spyOn(w.store.ui, 'toast');
        await offline(w);
        const m = find(w.store, 'first');
        edit(w.store, m, 'second');
        await until(() => find(w.store, 'second'));
        await online(w);
        refuse(w);
        await until(() => rowOf(p, m).querySelector('.refused'));
        expect(rowOf(p, m).querySelector('.body')!.textContent).toBe('first');
        expect(rowOf(p, m).querySelector('.refused .why')!.textContent).toBe('Edit not sent: Could not encrypt');
        expect(toast.mock.calls.map(([x]) => x)).toEqual(['Edit not sent: Could not encrypt']);
        await until(() => drafts(w.store).get(ANN, PAVEL).editing);
        expect(drafts(w.store).editDraft(ANN, PAVEL)).toEqual({ key: keyOf(m), text: 'second', orig: 'first' });
        // Up in the composer: nothing more to press.
        await settle();
        expect(rowOf(p, m).querySelector('.refused button')).toBeNull();
        // Sent again, the word of it goes.
        drafts(w.store).send(ANN, PAVEL);
        await until(() => !rowOf(p, m).querySelector('.refused'));
    });

    it('leaves a message being written alone, and Edit on the row brings the words back; let go, the line goes', async () => {
        const w = await world();
        const p = await said(w, 'first');
        await offline(w);
        const m = find(w.store, 'first');
        edit(w.store, m, 'second');
        await until(() => find(w.store, 'second'));
        drafts(w.store).setText(ANN, PAVEL, 'half a line');
        await online(w);
        refuse(w);
        await until(() => rowOf(p, m).querySelector('.refused button'));
        expect(drafts(w.store).get(ANN, PAVEL)).toMatchObject({ editing: '', text: 'half a line' });
        rowOf(p, m).querySelector<HTMLButtonElement>('.refused button')!.click();
        expect(drafts(w.store).editDraft(ANN, PAVEL)).toMatchObject({ key: keyOf(m), text: 'second' });
        drafts(w.store).cancelEdit(ANN, PAVEL);
        expect(drafts(w.store).get(ANN, PAVEL).text).toBe('half a line');
        await until(() => !rowOf(p, m).querySelector('.refused'));
    });

    it('after a restart finds the words in the history of the message', async () => {
        const w = await world();
        await said(w, 'first');
        const m = find(w.store, 'first');
        await offline(w);
        edit(w.store, m, 'second');
        await until(() => find(w.store, 'second'));
        edit(w.store, find(w.store, 'second'), 'third');
        await until(() => find(w.store, 'third'));
        // The page anew over the same backend: nothing of its own is left.
        const again = new Store(w.backend);
        const begun = drafts(again);
        await again.begin();
        refuse(w);
        await until(() => begun.get(ANN, PAVEL).editing);
        // The mock puts back the form before the last alone.
        expect(begun.editDraft(ANN, PAVEL)).toEqual({ key: keyOf(m), text: 'third', orig: 'second' });
    });

    it('one that was to go encrypted only says the chat is not', async () => {
        const w = await world();
        const p = await said(w, 'first');
        const m = find(w.store, 'first');
        edit(w.store, m, 'second');
        await until(() => find(w.store, 'second'));
        w.backend.notify('mock', 'editRefused', { jid: PAVEL, condition: 'not_encrypted', error: 'the chat is not encrypted: nothing was sent' });
        await until(() => rowOf(p, m).querySelector('.refused'));
        expect(rowOf(p, m).querySelector('.refused .why')!.textContent).toBe('Edit not sent: Not encrypted');
    });

    it('one no device of a Matrix contact could read says so in our words', async () => {
        const w = await world();
        const p = await said(w, 'first');
        const m = find(w.store, 'first');
        edit(w.store, m, 'second');
        await until(() => find(w.store, 'second'));
        w.backend.notify('mock', 'editRefused', { jid: PAVEL, condition: 'matrix', error: 'no device of @bob:matrix.org is trusted; verify or trust one, then send again' });
        await until(() => rowOf(p, m).querySelector('.refused'));
        expect(rowOf(p, m).querySelector('.refused .why')!.textContent).toBe('Edit not sent: You trust none of their devices');
    });

    it('refused before the call is answered keeps its line and its words', async () => {
        const w = await world();
        const p = await said(w, 'first');
        const m = find(w.store, 'first');
        let answer = () => {};
        vi.spyOn(w.store.api, 'messageEdit').mockReturnValue(new Promise<void>((r) => (answer = r)));
        const history = vi.spyOn(w.store.api, 'messageRevisions');
        edit(w.store, m, 'second');
        w.backend.notify('mock', 'emit', { module: 'message', name: 'EditRefused', args: { acc: ANN, jid: PAVEL, id: keyOf(m), timestamp: m.timestamp, condition: 'encrypt', error: '' } });
        await until(() => drafts(w.store).get(ANN, PAVEL).editing);
        answer();
        await settle();
        expect(rowOf(p, m).querySelector('.refused')).not.toBeNull();
        expect(drafts(w.store).editDraft(ANN, PAVEL)!.text).toBe('second');
        expect(history).not.toHaveBeenCalled();
    });

    it('stands in one window alone: the one it was sent from, else the main one', async () => {
        const w = await world();
        await said(w, 'first');
        const m = find(w.store, 'first');
        const other = new Store(w.backend);
        await other.begin();
        const [here, there] = [drafts(w.store), drafts(other)];
        const main = vi.spyOn(windows, 'isMainWindow');
        // Sent from a chat's own window: the main one looks in the history and leaves it be.
        edit(w.store, m, 'second');
        await until(() => find(w.store, 'second'));
        ownChanges(other).take(ANN, PAVEL, 'x');
        expect(localStorage.getItem('aim.changes.taken')).toBeNull();
        main.mockReturnValue(false);
        ownChanges(w.store).take(ANN, PAVEL, keyOf(m));
        main.mockReturnValue(true);
        refuse(w);
        await until(() => here.get(ANN, PAVEL).editing);
        await settle(50);
        expect(there.get(ANN, PAVEL).editing).toBe('');
        // Sent from neither: a window of its own does not look.
        main.mockReturnValue(false);
        const looks = vi.spyOn(other.api, 'messageRevisions');
        w.backend.notify('mock', 'emit', { module: 'message', name: 'EditRefused', args: { acc: ANN, jid: PAVEL, id: 'gone', timestamp: 9, condition: 'encrypt', error: '' } });
        await settle(50);
        expect(looks).not.toHaveBeenCalled();
    });

    it('of a caption is its file’s: the words come back as the caption', async () => {
        const w = await world();
        await page(w.store, PAVEL);
        const media = { id: 'pic', caption_id: 'cap', is_outgoing: true, from_jid: ANN, content: { type: 'media', caption: 'old', attachments: [] } };
        w.backend.notify('mock', 'message', { jid: PAVEL, message: media });
        await until(() => w.store.state.messages.some((m) => m.id === 'pic'));
        drafts(w.store);
        vi.spyOn(w.store.api, 'messageRevisions').mockResolvedValue([
            { kind: 'original', body: 'old', timestamp: 1, attachments: [], encryption: '' },
            { kind: 'edit', body: 'new', timestamp: 2, attachments: [], encryption: '' },
            { kind: 'edit', body: 'old', timestamp: 3, attachments: [], encryption: '' },
        ]);
        w.backend.notify('mock', 'emit', { module: 'message', name: 'EditRefused', args: { acc: ANN, jid: PAVEL, id: 'cap', timestamp: 2, condition: 'item-not-found', error: 'Gone' } });
        await until(() => drafts(w.store).get(ANN, PAVEL).editing);
        expect(drafts(w.store).editDraft(ANN, PAVEL)).toEqual({ key: 'pic', text: 'new', orig: 'old', caption: true });
        expect(ownChanges(w.store).refused(ANN, PAVEL, 'pic')?.words).toBe('Edit not sent: Gone');
        expect(ownChanges(w.store).refused(ANN, PAVEL, 'cap')).toBeNull();
    });
});

describe('a retraction or a reaction that came back refused', () => {
    it('says so on the row, which is as it was, and touches no draft', async () => {
        const w = await world();
        const p = await said(w, 'first', 'second');
        const toast = vi.spyOn(w.store.ui, 'toast');
        const [one, two] = ['first', 'second'].map((x) => find(w.store, x));
        // A correction that went before, whose words are held.
        edit(w.store, two!, 'second, corrected');
        await until(() => find(w.store, 'second, corrected'));
        await w.store.api.messageRetract(ANN, PAVEL, keyOf(one!));
        react(w.store, ANN, PAVEL, keyOf(two!), '\u{1f44d}');
        await until(() => rowOf(p, one!).querySelector('.retracted') && rowOf(p, two!).querySelector('.reaction'));
        w.backend.notify('mock', 'changeRefused', { jid: PAVEL, id: keyOf(one!), change: 'retract', condition: 'encrypt', error: 'no key' });
        w.backend.notify('mock', 'changeRefused', { jid: PAVEL, id: keyOf(two!), change: 'reaction', condition: 'not-in-room', error: 'x' });
        await until(() => rowOf(p, one!).querySelector('.refused') && rowOf(p, two!).querySelector('.refused'));
        const line = (m: Message) => rowOf(p, m).querySelector('.refused .why')!.textContent;
        expect(line(one!)).toBe('Message not deleted: Could not encrypt');
        expect(rowOf(p, one!).querySelector('.body')!.textContent).toBe('first');
        expect(line(two!)).toBe('Reaction not sent: You are not in this room.');
        expect(rowOf(p, two!).querySelector('.reaction')).toBeNull();
        expect([one!, two!].some((m) => rowOf(p, m).querySelector('.refused button'))).toBe(false);
        expect(toast.mock.calls.map(([x]) => x)).toEqual(['Message not deleted: Could not encrypt', 'Reaction not sent: You are not in this room.']);
        expect(drafts(w.store).get(ANN, PAVEL).editing).toBe('');
        // Made anew, the word of it goes.
        react(w.store, ANN, PAVEL, keyOf(two!), '\u{1f525}');
        await until(() => !rowOf(p, two!).querySelector('.refused'));
    });

    it('says so on a row that stays drawn as deleted, its words gone with a restart', async () => {
        const w = await world();
        const p = await said(w, 'first');
        const one = find(w.store, 'first')!;
        await w.store.api.messageRetract(ANN, PAVEL, keyOf(one));
        await until(() => rowOf(p, one).querySelector('.retracted'));
        // Nothing to put back: the event alone.
        w.backend.notify('mock', 'emit', { module: 'message', name: 'EditRefused', args: { acc: ANN, jid: PAVEL, id: keyOf(one), change: 'retract', condition: 'encrypt', error: 'no key' } });
        await until(() => rowOf(p, one).querySelector('.refused'));
        expect(rowOf(p, one).querySelector('.retracted')).not.toBeNull();
        expect(rowOf(p, one).querySelector('.refused .why')!.textContent).toBe('Message not deleted: Could not encrypt');
        // One that went and the room refused, with no words of its own (libtacky 1.5).
        w.backend.notify('mock', 'emit', { module: 'message', name: 'EditRefused', args: { acc: ANN, jid: PAVEL, id: keyOf(one), change: 'retract', condition: 'forbidden', error: '' } });
        await until(() => rowOf(p, one).querySelector('.refused .why')!.textContent === 'Message not deleted: Not allowed');
    });
});

describe('a change made with no connection', () => {
    it('is said to wait on its row, over a restart too, until the account has caught up', async () => {
        const w = await world();
        const p = await said(w, 'one', 'two', 'three');
        const [one, two, three] = ['one', 'two', 'three'].map((x) => find(w.store, x));
        await offline(w);
        edit(w.store, one!, 'one, corrected');
        react(w.store, ANN, PAVEL, keyOf(two!), '\u{1f44d}');
        await w.store.api.messageRetract(ANN, PAVEL, keyOf(three!));
        ownChanges(w.store).made(ANN, PAVEL, keyOf(three!), 'retraction');
        const waits = (q: Page) => [
            rowOf(q, one!).querySelector<HTMLElement>('.meta .queued')?.title,
            rowOf(q, two!).querySelector<HTMLElement>('.reaction .queued')?.title,
            rowOf(q, three!).querySelector<HTMLElement>('.meta .queued')?.title,
        ];
        await until(() => waits(p).every(Boolean));
        expect(waits(p)).toEqual([NET, NET, NET]);
        // Not the message itself: the server has it.
        expect(rowOf(p, two!).querySelector('.meta .queued')).toBeNull();
        // Noted by the rows' keys, never their words.
        expect(JSON.stringify({ ...localStorage })).not.toContain('corrected');

        document.body.replaceChildren();
        const again = new Store(w.backend);
        await again.begin();
        const q = await page(again, PAVEL);
        await until(() => rowOf(q, one!));
        await settle();
        expect(waits(q)).toEqual([NET, NET, NET]);

        await online(w);
        await until(() => waits(q).every((x) => !x));
        // The connection lost before the catch-up was over: they wait on.
        caughtUp(w, { reason: 'dropped' });
        await offline(w);
        await until(() => waits(q).every(Boolean));
        await online(w);
        caughtUp(w);
        await settle();
        await offline(w);
        await settle();
        expect(waits(q)).toEqual([undefined, undefined, undefined]);
        expect(localStorage.getItem('aim.changes.waiting')).toBeNull();
    });

    it('in a room, and in a private chat of one, waits for the room, as long as libtacky does', async () => {
        const w = await world();
        const ROOM = 'tacky@conference.another.im';
        const PM = `${ROOM}/reed`;
        const NEW = 'unlisted@conference.another.im?join';
        const c = ownChanges(w.store);
        await offline(w);
        c.made(ANN, ROOM, 'r1', 'edit');
        c.made(ANN, PM, 'm1', 'reaction');
        c.made(ANN, NEW, 'n1', 'retraction');
        c.made(ANN, PAVEL, 'p1', 'reaction');
        await online(w);
        await settle(100);
        const room = () => w.store.state.chats.find((x) => x.jid === ROOM)!;
        const state = async (room_state: string) => {
            w.transport.event('chatlist', 'Item', { acc: ANN, item: { ...room(), room_state } as never });
            await until(() => room().room_state === room_state);
        };
        await state('joining');
        caughtUp(w);
        await until(() => !c.waits(ANN, PAVEL, 'p1', 'reaction'));
        expect([c.waits(ANN, ROOM, 'r1', 'edit'), c.waits(ANN, PM, 'm1', 'reaction'), c.waits(ANN, NEW, 'n1', 'retraction')]).toEqual([true, true, true]);
        caughtUp(w, { jid: `${ROOM}?join` });
        await until(() => !c.waits(ANN, ROOM, 'r1', 'edit') && !c.waits(ANN, PM, 'm1', 'reaction'));
        expect(c.waits(ANN, NEW, 'n1', 'retraction')).toBe(true);
        // A room that never takes us: libtacky has given it up by then.
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + 66 * 60_000);
        caughtUp(w);
        await until(() => !c.waits(ANN, NEW, 'n1', 'retraction'));
        expect(localStorage.getItem('aim.changes.waiting')).toBeNull();
    });

    it('where a session resumed is let go after a while; made while connected, it is on its way', async () => {
        const w = await world();
        const c = ownChanges(w.store);
        await offline(w);
        c.made(ANN, PAVEL, 'p2', 'edit');
        vi.useFakeTimers();
        try {
            w.transport.event('conn', 'State', { acc: ANN, state: 'connected' });
            vi.advanceTimersByTime(29_000);
            expect(c.waits(ANN, PAVEL, 'p2', 'edit')).toBe(true);
            vi.advanceTimersByTime(2_000);
            expect(c.waits(ANN, PAVEL, 'p2', 'edit')).toBe(false);
        } finally {
            vi.useRealTimers();
        }
        c.made(ANN, PAVEL, 'p3', 'edit');
        expect(c.waits(ANN, PAVEL, 'p3', 'edit')).toBe(false);
    });

    it('is forgotten with everything else, and one window’s notes stand beside another’s', async () => {
        const w = await world();
        const [a, b] = [ownChanges(w.store), ownChanges(new Store(w.backend))];
        await offline(w);
        a.made(ANN, PAVEL, 'p1', 'edit');
        b.made(ANN, PAVEL, 'p2', 'edit');
        expect([a, b].map((c) => [c.waits(ANN, PAVEL, 'p1', 'edit'), c.waits(ANN, PAVEL, 'p2', 'edit')])).toEqual([[true, true], [true, true]]);
        forgetLocal();
        expect(a.waits(ANN, PAVEL, 'p1', 'edit')).toBe(false);
    });
});
