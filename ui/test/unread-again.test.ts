// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { keyOf } from '../src/protocol/message-key.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { mockId } from '../src/protocol/mock/ids.js';
import { Notifications, type Alert, type Notifier } from '../src/state/notifications.js';
import { Store } from '../src/state/store.js';
import { setLanguage } from '../src/i18n/index.js';
import { clock, dayMonth, editedWhen, longStamp } from '../src/views/format.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/chat-list.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Corrections as libtacky 1.4 serves them (its docs/corrections.md): the
 * edit's own time beside the message's, "(edited 01:26)", a day or a year
 * where it is another; and a message read already that a peer's correction
 * made unread again (`Message.unread_again`): lit as a mention, counted in
 * the chat's badges by libtacky (among the mentions only when the
 * correction named us, `mention`: #287), where the chat opens, read by
 * `mark_own_read` naming it and never by a marker, its edit time opening
 * the history, its alert saying it is an edit.
 *
 * happy-dom lays nothing out: as in unread-divider.test.ts every row is ROW
 * pixels tall in a viewport of VIEW.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROW = 200;
const VIEW = 300;
const FIRST = 'Did the archive relink';

const settle = () => new Promise((r) => setTimeout(r, 30));

(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
        if (!this.matches('[data-ts], .newmark') || !this.parentElement) return 0;
        let n = 0;
        for (let e = this.previousElementSibling; e; e = e.previousElementSibling) if (e.matches('[data-ts]')) n++;
        return n * ROW;
    },
});
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
        return this.matches('[data-ts]') ? ROW : 0;
    },
});

/** The rows a jump brought into view (`revealIn`), put at the viewport's top as a browser would. */
const revealed: string[] = [];
HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    revealed.push(this.dataset.key ?? '');
    const feed = this.closest<HTMLElement>('.scroll');
    if (feed) feed.scrollTop = this.offsetTop;
};

afterEach(async () => {
    revealed.length = 0;
    document.body.replaceChildren();
    await setLanguage('en');
});

/** Local midnight-relative stamps (microseconds): a day at `h:m`. */
const at = (y: number, mo: number, d: number, h: number, m: number) => new Date(y, mo - 1, d, h, m).getTime() * 1000;

async function page() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    // The fixture's chat with Pavel starts with one unread: read, as the
    // tests here begin from a chat read to its end.
    await backend.request('message', 'mark_own_read', { acc: ACC, chat: PAVEL, id: mockId(Math.max(...HISTORY[PAVEL]!.map((m) => m.timestamp))) });
    await settle();
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    let top = 0;
    const scroller = () => view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    const geometry = () => {
        const s = scroller() as HTMLElement & { faked?: boolean };
        if (s.faked) return s;
        s.faked = true;
        const height = () => s.querySelectorAll('[data-ts]').length * ROW;
        Object.defineProperty(s, 'scrollHeight', { get: height, configurable: true });
        Object.defineProperty(s, 'clientHeight', { get: () => VIEW, configurable: true });
        Object.defineProperty(s, 'scrollTop', {
            get: () => top,
            set: (v: number) => {
                top = Math.max(0, Math.min(v, s.scrollHeight - VIEW));
            },
            configurable: true,
        });
        s.scrollTo = (o?: ScrollToOptions | number) => {
            s.scrollTop = typeof o === 'number' ? o : (o?.top ?? 0);
        };
        return s;
    };
    const open = async (jid: string) => {
        void store.openChat(jid);
        await view.updateComplete;
        geometry();
        await settle();
        await settle();
    };
    /** The peer corrects its message holding `find`, as libtacky tells it. */
    const peerEdit = async (find: string, body: string, over: Record<string, JsonValue> = {}) => {
        await backend.request('mock', 'peerEdit', { jid: PAVEL, find, body, ...over });
        await settle();
    };
    const rows = () => [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')];
    const rowOf = (body: string) => rows().find((r) => r.message?.content?.body === body)!;
    const chat = () => store.state.chats.find((c) => c.jid === PAVEL)!;
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, backend, view, scroller, open, peerEdit, rows, rowOf, chat, done };
}

describe('the edit time beside the message time', () => {
    it('is a time on the same day, a day on another, with the year in another year', () => {
        const sent = at(2026, 12, 13, 1, 25);
        const now = new Date(2026, 11, 14).getTime();
        expect(editedWhen(0, sent, now)).toBe('');
        expect(editedWhen(at(2026, 12, 13, 1, 26), sent, now)).toBe(clock(at(2026, 12, 13, 1, 26)));
        const nextDay = at(2026, 12, 14, 9, 0);
        expect(editedWhen(nextDay, sent, now)).toBe(dayMonth(new Date(nextDay / 1000), false));
        expect(editedWhen(nextDay, sent, now)).toMatch(/14/);
        expect(editedWhen(nextDay, sent, now)).not.toMatch(/2026/);
        // Another year than the message's, and one that is not this year.
        expect(editedWhen(at(2027, 1, 2, 9, 0), sent, new Date(2027, 0, 3).getTime())).toMatch(/2027/);
        expect(editedWhen(at(2025, 3, 2, 9, 0), at(2025, 3, 1, 9, 0), now)).toMatch(/2025/);
        expect(longStamp(nextDay)).toMatch(/2026/);
    });

    it('follows the language: 13 Dec in English, 13 дек. in Russian', async () => {
        const sent = at(2026, 12, 1, 1, 25);
        const edited = at(2026, 12, 13, 9, 0);
        const now = new Date(2026, 11, 14).getTime();
        expect(editedWhen(edited, sent, now)).toMatch(/13 Dec|Dec 13/);
        await setLanguage('ru');
        expect(editedWhen(edited, sent, now)).toMatch(/13 дек/);
    });

    it('is drawn beside the time as "(edited …)", on our row before it (the time at the line\'s end), its title the whole moment; a row with no edit time keeps the plain word', async () => {
        const p = await page();
        try {
            await p.open(PAVEL);
            const own = p.rows().find((r) => r.message?.own_id === 'oid-starting')!;
            const m = own.message!;
            const spans = [...own.shadowRoot!.querySelectorAll('.meta > span')].map((s) => s.textContent!.trim());
            const text = `(edited ${editedWhen(m.edited_ts, m.timestamp)})`;
            expect(spans).toContain(text);
            expect(spans.indexOf(text)).toBe(spans.indexOf(clock(m.timestamp)) - 1);
            expect(own.shadowRoot!.querySelector('.meta .edited')!.getAttribute('title')).toBe(longStamp(m.edited_ts));
            // Our own edited row is no button: nothing is unread again.
            expect(own.shadowRoot!.querySelector('.meta button.edited')).toBeNull();
            own.message = { ...m, edited_ts: 0 };
            await own.updateComplete;
            expect([...own.shadowRoot!.querySelectorAll('.meta > span')].map((s) => s.textContent!.trim())).toContain('edited');
            expect(own.shadowRoot!.querySelector('.meta .edited')).toBeNull();
        } finally {
            await p.done();
        }
    });

    it('says it in each language', async () => {
        const row = document.createElement('aim-message-row') as AimMessageRow;
        const m = HISTORY[PAVEL]!.find((x) => x.own_id === 'oid-starting')!;
        for (const [lang, word] of [
            ['ru', 'изменено'],
            ['uk', 'змінено'],
            ['et', 'muudetud'],
            ['es', 'editado'],
        ] as const) {
            await setLanguage(lang);
            row.message = { ...m };
            document.body.appendChild(row);
            await row.updateComplete;
            expect(row.shadowRoot!.querySelector('.meta .edited')!.textContent!.trim()).toBe(`(${word} ${editedWhen(m.edited_ts, m.timestamp)})`);
            row.remove();
        }
    });
});

describe('a message unread again', () => {
    it('is counted in the list, lit as a mention, and the chat opens at it', async () => {
        const p = await page();
        try {
            await p.peerEdit(FIRST, 'Did the archive relink? (it must, by Friday)', { unread_again: 'mention' });
            expect([p.chat().unread, p.chat().unread_mentions, p.chat().unread_again]).toEqual([1, 1, 1]);
            const list = document.createElement('aim-chat-list') as AimChatList;
            list.acc = ACC;
            list.chats = p.store.state.chats;
            document.body.appendChild(list);
            await list.updateComplete;
            // The row's badge, in the mention's colour: libtacky counted it, nothing here adds.
            const li = [...list.shadowRoot!.querySelectorAll<HTMLElement>('li[data-jid]')].find((x) => x.dataset.jid === PAVEL)!;
            const badge = li.querySelector('.badge')!;
            expect(badge.textContent!.trim()).toBe('1');
            expect(badge.classList.contains('badge--mention')).toBe(true);

            const again = vi.spyOn(p.store.api, 'messageReadAgain');
            await p.open(PAVEL);
            await settle();
            const BODY = 'Did the archive relink? (it must, by Friday)';
            const row = p.rowOf(BODY);
            const bubble = () => p.rowOf(BODY).shadowRoot!.querySelector('.bubble')!;
            expect(bubble().classList.contains('bubble--mention')).toBe(true);
            expect(bubble().classList.contains('bubble--again')).toBe(true);
            // The feed was taken to it, not left at the newest rows.
            expect(revealed).toContain(keyOf(row.message!));
            expect(p.scroller().scrollTop).toBe(row.offsetTop);
            // No divider: nothing past the read point is unread.
            expect(p.view.shadowRoot!.querySelector('.newmark')).toBeNull();

            // Seen: read by mark_own_read naming it.
            p.scroller().dispatchEvent(new Event('scroll'));
            await settle();
            const key = keyOf(row.message!);
            await vi.waitFor(() => expect(again.mock.calls.map(([, , k]) => k)).toEqual([key]));
            // libtacky's mark is gone and the counts with it; the row stays lit for the visit.
            await vi.waitFor(() => expect(p.rowOf(BODY).message!.unread_again).toBeUndefined());
            expect([p.chat().unread, p.chat().unread_mentions, p.chat().unread_again]).toEqual([0, 0, 0]);
            expect(bubble().classList.contains('bubble--again')).toBe(true);
            // Scrolling on asks nothing again.
            p.scroller().dispatchEvent(new Event('scroll'));
            await settle();
            expect(again).toHaveBeenCalledTimes(1);
        } finally {
            await p.done();
        }
    });

    it('never sends a displayed marker for the row', async () => {
        const p = await page();
        try {
            const sent: string[] = [];
            const request = p.backend.request.bind(p.backend);
            vi.spyOn(p.backend, 'request').mockImplementation(((module: string, method: string, args: Record<string, JsonValue>) => {
                sent.push(`${module}.${method} ${String(args?.id ?? '')}`);
                return request(module, method, args);
            }) as typeof p.backend.request);
            await p.peerEdit(FIRST, 'Did the archive relink at 5?', { unread_again: 'changed' });
            await p.open(PAVEL);
            p.scroller().dispatchEvent(new Event('scroll'));
            await settle();
            const id = p.rowOf('Did the archive relink at 5?').message!.id!;
            await vi.waitFor(() => expect(sent).toContain(`message.mark_own_read ${id}`));
            expect(sent).not.toContain(`message.mark_displayed ${id}`);
            expect(sent).not.toContain(`chats.view ${id}`);
        } finally {
            await p.done();
        }
    });

    it("opens the message's history from its edit time, each form with its time", async () => {
        const p = await page();
        try {
            const sent = HISTORY[PAVEL]!.find((m) => m.content?.body?.startsWith(FIRST))!.timestamp;
            await p.peerEdit(FIRST, 'Did the archive relink at all?', { unread_again: 'late', at: sent + 26 * 3_600_000_000 });
            await p.open(PAVEL);
            const row = p.rowOf('Did the archive relink at all?');
            const link = row.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.edited')!;
            expect(link.textContent!.trim()).toBe(`(edited ${editedWhen(row.message!.edited_ts, row.message!.timestamp)})`);
            // Another day: a date, not a time.
            expect(link.textContent).not.toMatch(/\d\d:\d\d/);
            link.click();
            await settle();
            const sheet = p.store.ui.state.sheets.at(-1)!;
            expect(sheet.kind).toBe('message-history');
            expect(sheet.props).toMatchObject({ acc: ACC, chat: PAVEL, messageKey: keyOf(row.message!) });
            const forms = (await p.store.api.messageRevisions(ACC, PAVEL, keyOf(row.message!))) as Array<{ kind: string; timestamp: number }>;
            expect(forms.map((f) => [f.kind, f.timestamp])).toEqual([
                ['original', sent],
                ['edit', sent + 26 * 3_600_000_000],
            ]);
        } finally {
            await p.done();
        }
    });

    it('late or rewritten, is counted unread but no mention: a plain badge and no @ arrow (#287)', async () => {
        const p = await page();
        try {
            await p.peerEdit(FIRST, 'Did the archive relink? (it must, by Friday)', { unread_again: 'late' });
            expect([p.chat().unread, p.chat().unread_mentions, p.chat().unread_again]).toEqual([1, 0, 1]);
            const list = document.createElement('aim-chat-list') as AimChatList;
            list.acc = ACC;
            list.chats = p.store.state.chats;
            document.body.appendChild(list);
            await list.updateComplete;
            const li = [...list.shadowRoot!.querySelectorAll<HTMLElement>('li[data-jid]')].find((x) => x.dataset.jid === PAVEL)!;
            const badge = li.querySelector('.badge')!;
            expect(badge.textContent!.trim()).toBe('1');
            expect(badge.classList.contains('badge--mention')).toBe(false);
            await p.open(PAVEL);
            await p.peerEdit(FIRST, 'Did the archive relink? Say no.', { unread_again: 'changed' });
            await settle();
            expect(p.view.shadowRoot!.querySelector('.latest.mentions')).toBeNull();
        } finally {
            await p.done();
        }
    });

    it('is where the @ arrow goes first, counted with the mentions', async () => {
        const p = await page();
        try {
            await p.open(PAVEL);
            await p.peerEdit(FIRST, 'Did the archive relink? Say no.', { unread_again: 'mention' });
            const sent = HISTORY[PAVEL]!.find((m) => m.content?.body?.startsWith(FIRST))!.timestamp;
            const goto = vi.spyOn(p.store.history, 'gotoTimestamp');
            await vi.waitFor(() => expect(p.view.shadowRoot!.querySelector('.latest.mentions .badge')?.textContent).toBe('1'));
            p.view.shadowRoot!.querySelector<HTMLButtonElement>('.latest.mentions')!.click();
            await vi.waitFor(() => expect(goto).toHaveBeenCalledWith(sent));
        } finally {
            await p.done();
        }
    });

    it('the @ arrow goes to the one libtacky names when no mention is among the rows at hand', async () => {
        const p = await page();
        try {
            await p.open(PAVEL);
            // Counted as a mention by a libtacky before 1.4.3 (or its row not loaded): no row here says `mention`.
            await p.peerEdit(FIRST, 'Did the archive relink? Say no.', { unread_again: 'mention' });
            const row = HISTORY[PAVEL]!.find((m) => m.content?.body?.startsWith(FIRST))!;
            p.view.messages = p.view.messages.filter((m) => m.timestamp !== row.timestamp);
            await p.view.updateComplete;
            const real = p.store.api.messageGoto.bind(p.store.api);
            vi.spyOn(p.store.api, 'messageGoto').mockImplementation(async (...a) => {
                const got = await real(...a);
                return { ...got, messages: got.messages.filter((m) => m.timestamp !== row.timestamp) };
            });
            const goto = vi.spyOn(p.store.history, 'gotoTimestamp');
            await vi.waitFor(() => expect(p.view.shadowRoot!.querySelector('.latest.mentions')).not.toBeNull());
            p.view.shadowRoot!.querySelector<HTMLButtonElement>('.latest.mentions')!.click();
            await vi.waitFor(() => expect(goto).toHaveBeenCalledWith(row.timestamp));
        } finally {
            await p.done();
        }
    });

    it('a quiet correction is neither lit nor counted, and its edit time is no link', async () => {
        const p = await page();
        try {
            await p.peerEdit(FIRST, 'Did the archive relink after the trim?');
            expect([p.chat().unread, p.chat().unread_again ?? 0]).toEqual([0, 0]);
            await p.open(PAVEL);
            const row = p.rowOf('Did the archive relink after the trim?');
            expect(row.shadowRoot!.querySelector('.bubble')!.classList.contains('bubble--again')).toBe(false);
            expect(row.shadowRoot!.querySelector('.meta span.edited')).not.toBeNull();
            expect(row.shadowRoot!.querySelector('.meta button.edited')).toBeNull();
        } finally {
            await p.done();
        }
    });
});

describe("an edit's alert", () => {
    class FakeNotifier implements Notifier {
        shown: Array<[string, Alert]> = [];
        ready() {
            return true;
        }
        show(key: string, a: Alert) {
            this.shown.push([key, a]);
        }
        withdraw() {}
    }

    function chat(jid: string, over: Partial<ChatEntry> = {}): ChatEntry {
        return { jid, name: 'Reed', source: 'roster', groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
    }

    it('says Edited before the words as they are now, with no sound', async () => {
        const REED = 'reed@example.net';
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ACC]);
        await flush();
        transport.answer('chatlist', 'get', [chat(REED)] as never);
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        const n = new FakeNotifier();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: REED, nick: 'Reed', body: 'we meet at 6', unread: 1, mention: 1, quiet: 1, edited: 1, timestamp: 1_900_000_000_000_000 });
        expect(n.shown).toHaveLength(1);
        expect(n.shown[0]![1].body).toBe('Edited: we meet at 6');
        expect(n.shown[0]![1].silent).toBe(true);
        transport.event('notify', 'Notify', { acc: ACC, jid: REED, nick: 'Reed', body: 'a new one', unread: 2 });
        expect(n.shown[1]![1].body).toBe('a new one');
        await setLanguage('ru');
        transport.event('notify', 'Notify', { acc: ACC, jid: REED, nick: 'Reed', body: 'в 6', unread: 2, mention: 1, quiet: 1, edited: 1, timestamp: 1_900_000_001_000_000 });
        expect(n.shown[2]![1].body).toBe('Изменено: в 6');
    });

    it('in a room on mentions only, is shown when the edit names us and not otherwise (#287)', async () => {
        const ROOM = 'lounge@conference.example.net?join';
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ACC]);
        await flush();
        transport.answer('chatlist', 'get', [chat(ROOM, { name: 'Lounge', source: 'bookmarks', groupchat: true, muted: true, notify: 'mentions' })] as never);
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        const n = new FakeNotifier();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: ROOM, nick: 'Bob', body: 'the meeting is on tuesday', unread: 1, mention: 0, quiet: 1, edited: 1, timestamp: 1_900_000_000_000_000 });
        expect(n.shown).toHaveLength(0);
        transport.event('notify', 'Notify', { acc: ACC, jid: ROOM, nick: 'Bob', body: 'Ann: the meeting is on tuesday', unread: 1, mention: 1, quiet: 1, edited: 1, timestamp: 1_900_000_001_000_000 });
        expect(n.shown).toHaveLength(1);
        expect(n.shown[0]![1].body).toBe('Bob: Edited: Ann: the meeting is on tuesday');
        expect(n.shown[0]![1].mention).toBe(true);
    });
});

// The model's field, kept beside libtacky's: a row carries the reason.
const _typed: Array<Pick<Message, 'unread_again'>> = [{ unread_again: 'late' }, { unread_again: 'mention' }];
void _typed;
