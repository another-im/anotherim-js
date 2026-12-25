// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { blocking } from '../src/state/blocking.js';
import { Drafts, drafts } from '../src/state/drafts.js';
import { attachDraftSync, DRAFT_SYNC_MS } from '../src/state/draft-sync.js';
import { chatLevel, isMuted, isMutedByUser, isQuiet, mutes, pushMute, roomNotifyMode } from '../src/state/mute.js';
import { Notifications, type Alert, type Notifier } from '../src/state/notifications.js';
import { Store } from '../src/state/store.js';
import { composerGate } from '../src/views/composer-gates.js';
import { menuItems } from '../src/views/menus.js';
import { setLanguage } from '../src/i18n/index.js';
import { levelItems, muteEntry } from '../src/views/quiet-actions.js';
import '../src/views/contacts.js';
import '../src/views/quiet-actions.js';
import '../src/views/chat-list.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

const ACC = 'ann@another.im';
const REED = 'reed@example.net';
const MOLE = 'mole@example.net';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        name: over.jid.split('@')[0],
        source: 'roster',
        groupchat: false,
        autojoin: false,
        // A messaged chat, so the list shows it (CHATLIST.md §2).
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

/** A store whose active account is ACC and whose list holds `chats`; blocking answered. */
async function seeded(chats: ChatEntry[], blocked: string[] = [], supported = true) {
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
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    const b = blocking(store);
    b.ensure(ACC);
    await flush();
    transport.answer('blocking', 'supported', supported ? 1 : 0);
    await flush();
    if (supported) {
        transport.answer('blocking', 'list', blocked);
        await flush();
    }
    transport.sent = [];
    return { transport, backend, store, b };
}

function item(transport: FakeTransport, c: ChatEntry) {
    transport.event('chatlist', 'Item', { acc: ACC, item: c as never });
}

class FakeNotifier implements Notifier {
    shown: Array<[string, Alert]> = [];
    withdrawn: string[] = [];
    ready() {
        return true;
    }
    show(key: string, a: Alert) {
        this.shown.push([key, a]);
    }
    withdraw(key: string) {
        this.withdrawn.push(key);
    }
}

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('mute (NOTIFY.md §2)', () => {
    it('reads the row with its expiry applied', () => {
        expect(isMuted(chat({ jid: REED }))).toBe(false);
        expect(isMuted(chat({ jid: REED, muted: 1, muted_until: 'never' }))).toBe(true);
        expect(isMuted(chat({ jid: REED, muted: 1, muted_until: '2000-01-01T00:00:00Z' }))).toBe(false);
        expect(isMuted(chat({ jid: REED, muted: 1, muted_until: '2999-01-01T00:00:00Z' }))).toBe(true);
    });

    it('offers Notifications from the row and the header, its levels checking All messages on a plain chat and Off… on a muted one', async () => {
        const { store } = await seeded([chat({ jid: REED }), chat({ jid: MOLE, muted: 1, muted_until: 'never' })]);
        const reed = store.state.chats.find((c) => c.jid === REED)!;
        const mole = store.state.chats.find((c) => c.jid === MOLE)!;
        const row = menuItems('chat-row', { acc: ACC, chat: reed }, store);
        expect(row.map((i) => i.label)).toContain('Notifications');
        expect(row.map((i) => i.label)).not.toContain('Mute…');
        const head = menuItems('chat-header', { acc: ACC, chat: mole }, store);
        expect(head.find((i) => i.label === 'Notifications')!.icon).toBe('notificationsOff');
        expect(levelItems(ACC, reed, store).filter((i) => i.checked).map((i) => i.label)).toEqual(['All messages']);
        expect(levelItems(ACC, mole, store).filter((i) => i.checked).map((i) => i.label)).toEqual(['Off…']);
        // The swipe's and contact info's own entry stays Mute… / Unmute.
        expect(muteEntry(ACC, reed, store).label).toBe('Mute…');
        expect(muteEntry(ACC, mole, store).label).toBe('Unmute');
    });

    it('reads a quiet chat as its own level: not muted, every message, no sound; its pushes silent unless a mention', async () => {
        const quiet = chat({ jid: REED, notify: 'all', quiet: true });
        expect(isQuiet(quiet)).toBe(true);
        expect(isMuted(quiet)).toBe(false);
        expect(chatLevel(quiet)).toBe('quiet');
        expect(pushMute(quiet)).toEqual({ until: 'never', mentions: true, quiet: true });
        // A mute wins over a quiet flag left on the row.
        expect(chatLevel(chat({ jid: REED, quiet: true, muted: 1, muted_until: 'never', notify: 'none' }))).toBe('off');
        expect(pushMute(chat({ jid: REED, notify: 'all' }))).toBeNull();
        const { store } = await seeded([quiet]);
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const mark = el.shadowRoot!.querySelector('.marks .quiet');
        expect(mark?.getAttribute('title')).toBe('Quiet');
        expect(mark?.querySelector('svg')?.getAttribute('data-icon')).toBe('volumeOff');
    });

    it("Off… opens the durations for a room as silencing everything, with no Mentions only in between", async () => {
        const LOUD = 'loud@rooms.example.net?join';
        const { store, transport } = await seeded([chat({ jid: LOUD, groupchat: true, muted: 0, notify: 'all' })]);
        const loud = store.state.chats.find((c) => c.jid === LOUD)!;
        levelItems(ACC, loud, store).find((i) => i.label === 'Off…')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mute-chat', props: { room: 'off' } });
        const sheet = document.createElement('aim-mute-sheet');
        sheet.store = store;
        sheet.acc = ACC;
        sheet.jid = LOUD;
        sheet.room = 'off';
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        expect(sheet.shadowRoot!.querySelector('[data-group="mute-keep"]')).toBeNull();
        expect(sheet.shadowRoot!.textContent).toContain('mentions included');
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('[data-choice="1d"]')!.click();
        expect(transport.calls('chats', 'mute').at(-1)![0]).toEqual({ acc: ACC, jid: LOUD, until: 24 * 3600, mentions: false });
    });

    it("words the chat's Unmute as notifications back on, in every language", async () => {
        const { store } = await seeded([chat({ jid: MOLE, muted: 1, muted_until: 'never' })]);
        const muted = store.state.chats.find((c) => c.jid === MOLE)!;
        try {
            await setLanguage('en');
            expect(muteEntry(ACC, muted, store).label).toBe('Unmute');
            const seen: Record<string, string> = {};
            for (const lang of ['es', 'et', 'ru', 'uk'] as const) {
                await setLanguage(lang);
                seen[lang] = muteEntry(ACC, muted, store).label;
                expect(seen[lang]).not.toBe('Unmute');
            }
            expect(seen.ru).toBe('Включить уведомления');
        } finally {
            await setLanguage('en');
        }
    });

    it('a room at its default (muted with mentions through) is offered Mute…, not Unmute, and draws no crossed bell; muted outright it is offered Unmute and draws it', async () => {
        const ROOM = 'lobby@rooms.example.net?join';
        const QUIET = 'quiet@rooms.example.net?join';
        const TIMED = 'timed@rooms.example.net?join';
        const { store } = await seeded([
            chat({ jid: ROOM, groupchat: true, muted: 1, muted_until: '', notify: 'mentions', unread: 2 }),
            chat({ jid: QUIET, groupchat: true, muted: 1, muted_until: 'never', notify: 'none', unread: 1 }),
            chat({ jid: TIMED, groupchat: true, muted: 1, muted_until: '2999-01-01T00:00:00Z', notify: 'mentions' }),
        ]);
        const row = (jid: string) => store.state.chats.find((c) => c.jid === jid)!;
        const labels = (jid: string) => menuItems('chat-row', { acc: ACC, chat: row(jid) }, store).map((i) => i.label);
        const level = (jid: string) => levelItems(ACC, row(jid), store).filter((i) => i.checked);
        expect(isMuted(row(ROOM))).toBe(true);
        expect(isMutedByUser(row(ROOM))).toBe(false);
        expect(labels(ROOM)).toContain('Notifications');
        expect(level(ROOM).map((i) => i.label)).toEqual(['Mentions only']);
        expect(isMutedByUser(row(QUIET))).toBe(true);
        expect(level(QUIET).map((i) => i.label)).toEqual(['Off…']);
        // A room on mentions only for a time still alerts on a mention: no
        // crossed bell; its level is Mentions only, until when beside it.
        expect(isMutedByUser(row(TIMED))).toBe(false);
        expect(level(TIMED).map((i) => i.label)).toEqual(['Mentions only']);
        expect(level(TIMED)[0]!.trail).toBeTruthy();
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const marks = [...el.shadowRoot!.querySelectorAll('li')].map((li) => [li.textContent?.includes('lobby') ? 'lobby' : li.textContent?.includes('quiet') ? 'quiet' : 'timed', !!li.querySelector('.marks .muted')]);
        expect(marks.find(([n]) => n === 'lobby')![1]).toBe(false);
        expect(marks.find(([n]) => n === 'quiet')![1]).toBe(true);
        expect(marks.find(([n]) => n === 'timed')![1]).toBe(false);
        expect(el.shadowRoot!.querySelector('.marks .at')!.getAttribute('title')).toMatch(/^Mentions only until /);
        // The default room's badge still dims: its count is quiet.
        expect(el.shadowRoot!.querySelectorAll('.badge--muted')).toHaveLength(2);
    });

    it('sends the verbs, and the sheet sends the chosen duration', async () => {
        const { store, transport } = await seeded([chat({ jid: REED })]);
        mutes(store).mute(ACC, REED, 3600);
        mutes(store).unmute(ACC, REED);
        expect(transport.calls('chats', 'mute')[0]![0]).toEqual({ acc: ACC, jid: REED, until: 3600 });
        expect(transport.calls('chats', 'unmute')[0]![0]).toEqual({ acc: ACC, jid: REED });
        store.ui.open('mute-chat', { acc: ACC, jid: REED, name: 'Reed' });
        const sheet = document.createElement('aim-mute-sheet');
        sheet.store = store;
        sheet.acc = ACC;
        sheet.jid = REED;
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('[data-choice="forever"]')!.click();
        expect(transport.calls('chats', 'mute').at(-1)![0]).toEqual({ acc: ACC, jid: REED, until: 'never' });
    });

    it("a room's sheet offers mentions only from every message, and sends the choice with the duration", async () => {
        const LOUD = 'loud@rooms.example.net?join';
        const { store, transport } = await seeded([chat({ jid: LOUD, groupchat: true, muted: 0, notify: 'all' })]);
        const loud = store.state.chats.find((c) => c.jid === LOUD)!;
        muteEntry(ACC, loud, store).run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mute-chat', props: { acc: ACC, jid: LOUD, room: 'every' } });
        const sheet = document.createElement('aim-mute-sheet');
        sheet.store = store;
        sheet.acc = ACC;
        sheet.jid = LOUD;
        sheet.room = 'every';
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        const seg = () => [...sheet.shadowRoot!.querySelectorAll<HTMLButtonElement>('[data-group="mute-keep"] [role="radio"]')];
        expect(seg().map((b) => [b.textContent!.trim(), b.getAttribute('aria-checked')])).toEqual([
            ['Mentions only', 'true'],
            ['Silence everything', 'false'],
        ]);
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('[data-choice="1h"]')!.click();
        expect(transport.calls('chats', 'mute').at(-1)![0]).toEqual({ acc: ACC, jid: LOUD, until: 3600, mentions: true });
        seg()[1]!.click();
        await sheet.updateComplete;
        expect(seg()[1]!.getAttribute('aria-checked')).toBe('true');
        expect(sheet.shadowRoot!.textContent).toContain('mentions included');
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('[data-choice="forever"]')!.click();
        expect(transport.calls('chats', 'mute').at(-1)![0]).toEqual({ acc: ACC, jid: LOUD, until: 'never', mentions: false });
    });

    it("a room already on mentions only is muted outright, and its sheet says why", async () => {
        const ROOM = 'lobby@rooms.example.net?join';
        const { store, transport } = await seeded([chat({ jid: ROOM, groupchat: true, muted: 1, muted_until: '', notify: 'mentions' })]);
        const row = store.state.chats.find((c) => c.jid === ROOM)!;
        muteEntry(ACC, row, store).run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ props: { room: 'mentions' } });
        const sheet = document.createElement('aim-mute-sheet');
        sheet.store = store;
        sheet.acc = ACC;
        sheet.jid = ROOM;
        sheet.room = 'mentions';
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        expect(sheet.shadowRoot!.querySelector('[data-group="mute-keep"]')).toBeNull();
        expect(sheet.shadowRoot!.textContent).toContain('This room notifies only on mentions');
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('[data-choice="8h"]')!.click();
        expect(transport.calls('chats', 'mute').at(-1)![0]).toEqual({ acc: ACC, jid: ROOM, until: 8 * 3600, mentions: false });
    });

    it('reads the five room states, and the menus and marks say each', async () => {
        const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
        const rooms = {
            every: chat({ jid: 'every@r?join', groupchat: true, muted: 0, notify: 'all' }),
            mentions: chat({ jid: 'mentions@r?join', groupchat: true, muted: 1, muted_until: '', notify: 'mentions' }),
            mentionsUntil: chat({ jid: 'until@r?join', groupchat: true, muted: 1, muted_until: at(2), notify: 'mentions' }),
            mutedUntil: chat({ jid: 'quietuntil@r?join', groupchat: true, muted: 1, muted_until: at(2), notify: 'none' }),
            muted: chat({ jid: 'quiet@r?join', groupchat: true, muted: 1, muted_until: 'never', notify: 'none' }),
        };
        expect(Object.values(rooms).map((c) => roomNotifyMode(c))).toEqual(['every', 'mentions', 'mentions-until', 'muted-until', 'muted']);
        // A lapsed timed mute reads as nothing until libtacky sends the row again.
        expect(roomNotifyMode(chat({ jid: 'x@r?join', groupchat: true, muted: 1, muted_until: '2000-01-01T00:00:00Z', notify: 'none' }))).toBeNull();
        const { store } = await seeded(Object.values(rooms));
        const level = (c: ChatEntry) => levelItems(ACC, c, store).filter((i) => i.checked).map((i) => i.label);
        expect(level(rooms.every)).toEqual(['All messages']);
        expect(level(rooms.mentions)).toEqual(['Mentions only']);
        expect(level(rooms.mentionsUntil)).toEqual(['Mentions only']);
        for (const c of [rooms.mutedUntil, rooms.muted]) expect(level(c)).toEqual(['Off…']);
        expect(Object.values(rooms).map((c) => chatLevel(c))).toEqual(['all', 'mentions', 'mentions', 'off', 'off']);
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const mark = (name: string) => {
            const li = [...el.shadowRoot!.querySelectorAll('li')].find((x) => x.textContent?.includes(name))!;
            const m = li.querySelector('.marks .muted, .marks .bell, .marks .at');
            return m ? [m.className.replace('state ', ''), m.getAttribute('title')!.replace(/ until .+$/, ' until T')] : null;
        };
        expect(mark('every')).toEqual(['bell', 'Notifies on every message']);
        expect(mark('mentions')).toBeNull();
        expect(mark('until@')).toEqual(['at', 'Mentions only until T']);
        expect(mark('quietuntil')).toEqual(['muted', 'Muted until T']);
        expect(mark('quiet@')).toEqual(['muted', 'Muted']);
    });

    it('keeps a muted chat quiet: no notice, the count still moves; unmuting lets the next one through', async () => {
        const { store, transport } = await seeded([chat({ jid: REED })]);
        const n = new FakeNotifier();
        new Notifications(store, n, () => false);
        item(transport, chat({ jid: REED, muted: 1, muted_until: 'never', unread: 3 }));
        await flush();
        transport.event('notify', 'Notify', { acc: ACC, jid: REED, nick: 'Reed', body: 'hi', unread: 3 });
        expect(n.shown).toHaveLength(0);
        expect(store.state.chats.find((c) => c.jid === REED)!.unread).toBe(3);
        expect(mutes(store).isMuted(ACC, REED)).toBe(true);
        item(transport, chat({ jid: REED, muted: 0, muted_until: '', unread: 4 }));
        await flush();
        transport.event('notify', 'Notify', { acc: ACC, jid: REED, nick: 'Reed', body: 'hi again', unread: 4 });
        expect(n.shown).toHaveLength(1);
        expect(n.shown[0]![1].body).toBe('hi again');
    });

    it('lets a mention through a chat muted for mentions only, and nothing through one muted outright', async () => {
        const ROOM = 'lobby@rooms.example.net';
        const { store, transport } = await seeded([chat({ jid: REED })]);
        const n = new FakeNotifier();
        new Notifications(store, n, () => false);
        item(transport, chat({ jid: ROOM, groupchat: true, muted: 1, muted_until: 'never', notify: 'mentions' }));
        await flush();
        transport.event('notify', 'Notify', { acc: ACC, jid: ROOM, nick: 'mira', body: 'hi all', unread: 1, mention: 0 });
        expect(n.shown).toHaveLength(0);
        transport.event('notify', 'Notify', { acc: ACC, jid: ROOM, nick: 'mira', body: 'ann: look', unread: 2, mention: 1 });
        expect(n.shown.map(([, a]) => a.body)).toEqual(['mira: ann: look']);
        expect(mutes(store).silences(ACC, ROOM, true)).toBe(false);
        item(transport, chat({ jid: ROOM, groupchat: true, muted: 1, muted_until: 'never', notify: 'none' }));
        await flush();
        transport.event('notify', 'Notify', { acc: ACC, jid: ROOM, nick: 'mira', body: 'ann: again', unread: 3, mention: 1 });
        expect(n.shown).toHaveLength(1);
    });

    it('draws the crossed bell and dims the badge on a muted row', async () => {
        const { store } = await seeded([chat({ jid: REED, muted: 1, muted_until: 'never', unread: 2 })]);
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.marks .muted')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.badge--muted')?.textContent?.trim()).toBe('2');
    });
});

describe('a pinned and muted row', () => {
    it('draws the pin and the crossed bell both', async () => {
        const { store } = await seeded([chat({ jid: REED, pinned: 1, muted: 1, muted_until: 'never', unread: 1 })]);
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.marks .pin')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.marks .muted')).not.toBeNull();
    });
});

describe('drafts (NOTIFY.md §3)', () => {
    /** A draft as the sync store tells it (`sync <Changed>`), from another device or read back at a start; '' deletes. */
    function told(transport: FakeTransport, jid: string, text: string, ms = Date.now()) {
        transport.event('sync', 'Changed', { acc: ACC, ns: 'shared', key: `draft/${jid}`, value: text ? JSON.stringify({ text }) : '', deleted: !text, ts: ms * 1000, remote: true });
    }
    /** What went to the sync store, as {acc, jid, text} ('' for a delete). */
    function wrote(transport: FakeTransport): Array<{ acc: string; jid: string; text: string }> {
        return transport.sent
            .filter((f) => f[0] === 'sync' && (f[1] === 'set' || f[1] === 'delete'))
            .map((f) => {
                const a = f[2] as { acc: string; key: string; value?: string };
                return { acc: a.acc, jid: a.key.replace(/^draft\//, ''), text: f[1] === 'set' ? (JSON.parse(String(a.value)) as { text: string }).text : '' };
            });
    }

    async function synced() {
        const { store, transport } = await seeded([chat({ jid: REED }), chat({ jid: MOLE })]);
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const d = new Drafts(store);
        const sync = attachDraftSync(store, d);
        /** Open a chat without waiting on the history the fake never answers. */
        const open = async (jid: string) => {
            void store.openChat(jid);
            await flush();
            try {
                transport.answer('message', 'history', []);
            } catch {
                /* already answered, or not asked */
            }
            await flush();
        };
        return { store, transport, d, sync, open };
    }

    it('writes after the quiet time, once per change, and deletes it when emptied', async () => {
        const { transport, d } = await synced();
        d.setText(ACC, REED, 'hel');
        d.setText(ACC, REED, 'hello');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS - 50);
        expect(wrote(transport)).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(100);
        expect(wrote(transport)).toEqual([{ acc: ACC, jid: REED, text: 'hello' }]);
        d.setText(ACC, REED, 'hello ');
        d.setText(ACC, REED, 'hello');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        expect(wrote(transport)).toHaveLength(1);
        d.setText(ACC, REED, '');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        expect(wrote(transport).at(-1)).toEqual({ acc: ACC, jid: REED, text: '' });
    });

    it('flushes at once when the window blurs or the chat is left, and a send deletes it', async () => {
        const { store, transport, d, sync, open } = await synced();
        d.setText(ACC, REED, 'soon');
        window.dispatchEvent(new Event('blur'));
        expect(wrote(transport).at(-1)).toEqual({ acc: ACC, jid: REED, text: 'soon' });
        await open(MOLE);
        d.setText(ACC, MOLE, 'to mole');
        await open(REED);
        expect(wrote(transport).at(-1)).toEqual({ acc: ACC, jid: MOLE, text: 'to mole' });
        expect(sync.published(ACC, MOLE)).toBe('to mole');
        // A send: libtacky no longer clears a draft on send, the app deletes it, on every device.
        d.setText(ACC, MOLE, 'sent now');
        vi.spyOn(store, 'send').mockImplementation(() => {});
        d.send(ACC, MOLE);
        expect(wrote(transport).at(-1)).toEqual({ acc: ACC, jid: MOLE, text: '' });
        const after = wrote(transport).length;
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        expect(wrote(transport)).toHaveLength(after);
        expect(sync.published(ACC, MOLE)).toBe('');
    });

    it("applies another device's draft to a chat that is not being typed in, and keeps local words that are", async () => {
        const { transport, d, open } = await synced();
        told(transport, MOLE, 'from the phone');
        // Gathered with the others of its batch (draft-sync.ts #heard).
        await Promise.resolve();
        expect(d.get(ACC, MOLE).text).toBe('from the phone');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        expect(wrote(transport)).toHaveLength(0);
        await open(REED);
        d.setText(ACC, REED, 'typing here');
        told(transport, REED, 'older elsewhere', Date.now() + 1000);
        await Promise.resolve();
        expect(d.get(ACC, REED).text).toBe('typing here');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        expect(wrote(transport).at(-1)!.text).toBe('typing here');
    });

    it('seeds the field from the drafts the store holds, at a start and when another device writes', async () => {
        const { store, transport } = await seeded([chat({ jid: REED }), chat({ jid: MOLE })]);
        const d = new Drafts(store);
        const sync = attachDraftSync(store, d);
        told(transport, REED, 'left last time', Date.parse('2026-09-25T10:00:00Z'));
        await flush();
        expect(d.get(ACC, REED).text).toBe('left last time');
        expect(d.get(ACC, MOLE).text).toBe('');
        expect(sync.published(ACC, REED)).toBe('left last time');
        // A newer draft for a chat not being typed in is taken.
        d.setText(ACC, MOLE, 'typed here');
        told(transport, MOLE, 'from the phone', Date.now() + 5000);
        await flush();
        expect(d.get(ACC, REED).text).toBe('left last time');
        expect(d.get(ACC, MOLE).text).toBe('from the phone');
    });

    it('leads the row preview with Draft:', async () => {
        const { store, transport } = await seeded([chat({ jid: REED })]);
        attachDraftSync(store, drafts(store));
        told(transport, REED, 'half a thought\nmore');
        await flush();
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const preview = el.shadowRoot!.querySelector('.preview')!;
        expect(preview.querySelector('.draft')?.textContent).toBe('Draft:');
        expect(preview.textContent).toContain('half a thought');
        expect(preview.textContent).not.toContain('more');
        el.remove();
    });

    it('gives way in the row to a message that came after it, and comes back when typed again', async () => {
        // The user: "Draft overlaps new inbound message even if we have
        // received inbound messages later than draft was saved".
        const at = (iso: string) => Date.parse(iso) * 1000;
        const message = (iso: string, body: string) =>
            ({ timestamp: at(iso), is_outgoing: false, server_status: '', content: { body } }) as unknown as ChatEntry['last_message'];
        const { store, transport } = await seeded([
            chat({ jid: REED, last_message: message('2026-10-04T21:00:00Z', 'newer news') }),
            chat({ jid: MOLE, last_message: message('2026-10-04T21:00:00Z', 'older news') }),
        ]);
        const d = drafts(store);
        attachDraftSync(store, d);
        told(transport, REED, 'old words', Date.parse('2026-10-04T20:00:00Z'));
        told(transport, MOLE, 'fresh words', Date.parse('2026-10-04T22:00:00Z'));
        await flush();
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const previews = () => [...el.shadowRoot!.querySelectorAll('.preview')].map((p) => p.textContent?.replace(/\s+/g, ' ').trim());
        expect(previews()).toEqual(expect.arrayContaining(['newer news', 'Draft: fresh words']));
        // The field keeps the old draft all the same; typing makes it the news again.
        expect(d.get(ACC, REED).text).toBe('old words');
        d.setText(ACC, REED, 'old words, and more');
        el.requestUpdate();
        await el.updateComplete;
        expect(previews()).toContain('Draft: old words, and more');
        el.remove();
    });

    it('gives way to an unread message even where the draft is stamped later, and shows again once the chat is read', async () => {
        // The user, 2026-10-05: "when draft is older than unread message -
        // the message should be displayed, not the draft". A draft read back
        // at a reconnect can carry a stamp newer than the message it predates.
        const at = (iso: string) => Date.parse(iso) * 1000;
        const message = (iso: string, body: string) =>
            ({ timestamp: at(iso), is_outgoing: false, server_status: '', content: { body } }) as unknown as ChatEntry['last_message'];
        const { store, transport } = await seeded([chat({ jid: REED, unread: 10, last_message: message('2026-10-04T21:00:00Z', 'ten new ones') })]);
        attachDraftSync(store, drafts(store));
        told(transport, REED, '~', Date.parse('2026-10-04T23:00:00Z'));
        await flush();
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const preview = () => el.shadowRoot!.querySelector('.preview')!.textContent?.replace(/\s+/g, ' ').trim();
        expect(preview()).toBe('ten new ones');
        el.chats = store.state.chats.map((c) => ({ ...c, unread: 0 }));
        await el.updateComplete;
        expect(preview()).toBe('Draft: ~');
        el.remove();
    });

    it('tells the views once for a whole read of drafts', async () => {
        const { store, transport } = await seeded([chat({ jid: REED }), chat({ jid: MOLE }), chat({ jid: 'vole@example.net' })]);
        const d = new Drafts(store);
        const seen = vi.fn();
        d.subscribe(seen);
        attachDraftSync(store, d);
        const at = Date.parse('2026-10-04T20:00:00Z');
        told(transport, REED, 'one', at);
        told(transport, MOLE, 'two', at);
        told(transport, 'vole@example.net', 'three', at);
        await flush();
        expect([d.get(ACC, REED).text, d.get(ACC, MOLE).text, d.get(ACC, 'vole@example.net').text]).toEqual(['one', 'two', 'three']);
        expect(seen).toHaveBeenCalledTimes(1);
    });
});

describe('blocking (NOTIFY.md §4)', () => {
    it('reads the list, offers Block… or Unblock in the menus and the details, and follows <Changed>', async () => {
        const { store, transport, b } = await seeded([chat({ jid: REED }), chat({ jid: MOLE })], [MOLE]);
        expect(b.supported(ACC)).toBe(true);
        expect(b.isBlocked(ACC, MOLE)).toBe(true);
        const reed = store.state.chats.find((c) => c.jid === REED)!;
        const mole = store.state.chats.find((c) => c.jid === MOLE)!;
        expect(menuItems('chat-row', { acc: ACC, chat: reed }, store).map((i) => i.label)).toContain('Block…');
        expect(menuItems('chat-header', { acc: ACC, chat: mole }, store).map((i) => i.label)).toContain('Unblock');
        // Contact info's More has neither: its Mute tile mutes, Block is its own last row (contact-info.test.ts).
        // Refresh avatar is the page's, not the row's (common-actions.ts).
        expect(menuItems('contact-info', { acc: ACC, jid: MOLE, chat: mole, kind: 'contact', address: MOLE }, store).map((i) => i.label)).toEqual(['Mute…', 'Pin chat', 'Refresh avatar', 'Always download files', 'Share contact…', 'Chat appearance…']);
        menuItems('chat-row', { acc: ACC, chat: mole }, store).find((i) => i.label === 'Unblock')!.run();
        expect(transport.calls('blocking', 'unblock')[0]![0]).toEqual({ acc: ACC, jid: [MOLE] });
        expect(b.isBlocked(ACC, MOLE)).toBe(false);
        transport.event('blocking', 'Changed', { acc: ACC, list: [REED] });
        expect(b.list(ACC)).toEqual([REED]);
    });

    it('asks before blocking, then sends the verb', async () => {
        const { store, transport } = await seeded([chat({ jid: REED })]);
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        const reed = store.state.chats.find((c) => c.jid === REED)!;
        menuItems('chat-row', { acc: ACC, chat: reed }, store).find((i) => i.label === 'Block…')!.run();
        await flush();
        // Block… asks whether the server takes spam reports (XEP-0377); this one does not, so a plain confirm.
        transport.answer('caps', 'server_features', ['urn:xmpp:blocking']);
        await flush();
        expect(transport.calls('blocking', 'block')[0]![0]).toEqual({ acc: ACC, jid: [REED] });
    });

    it('hides the surface on a server without XEP-0191', async () => {
        const { store } = await seeded([chat({ jid: REED })], [], false);
        const reed = store.state.chats.find((c) => c.jid === REED)!;
        expect(menuItems('chat-row', { acc: ACC, chat: reed }, store).map((i) => i.label)).not.toContain('Block…');
    });

    it('puts an Unblock gate in the composer\'s place and marks the row', async () => {
        const { store, b } = await seeded([chat({ jid: MOLE })], [MOLE]);
        const mole = store.state.chats.find((c) => c.jid === MOLE)!;
        expect(composerGate({ store, acc: ACC, chat: mole, messages: [] })).not.toBeNull();
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.kind--blocked')?.textContent).toContain('Blocked');
        b.unblock(ACC, MOLE);
        expect(composerGate({ store, acc: ACC, chat: mole, messages: [] })).toBeNull();
        // The row's mark goes at once, not at the list's next redraw (#169).
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.kind--blocked')).toBeNull();
        el.remove();
    });

    it('lists the blocked in the Privacy sheet with an Unblock each', async () => {
        const { store, transport } = await seeded([chat({ jid: MOLE })], [MOLE, REED]);
        const sheet = document.createElement('aim-blocked-sheet');
        sheet.store = store;
        sheet.acc = ACC;
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        // The list was loaded when the store began; opening the sheet asks again only after a while.
        expect(transport.calls('blocking', 'supported')).toHaveLength(0);
        const rows = [...sheet.shadowRoot!.querySelectorAll('li')];
        expect(rows.map((r) => r.querySelector('.jid')?.textContent)).toEqual([MOLE, REED]);
        rows[1]!.querySelector<HTMLButtonElement>('.unblock')!.click();
        expect(transport.calls('blocking', 'unblock').at(-1)![0]).toEqual({ acc: ACC, jid: [REED] });
    });
});

describe('Mentions only in an encrypted room says what it does not do', () => {
    const ROOM = 'pond@rooms.example.org?join';
    const LINE = 'With the app closed, mentions here do not ring.';
    const lines = (c: ChatEntry, store: Store) => levelItems(ACC, c, store).filter((i) => i.subtitle).map((i) => [i.label, i.subtitle]);
    const room = (over: Partial<ChatEntry> = {}) => chat({ jid: ROOM, groupchat: true, notify: 'mentions', muted: true, ...over });

    it('a plain room, once it says it is encrypted; not in the clear, nor at another level, nor a contact', async () => {
        const { transport, store } = await seeded([room()]);
        // Asked as the chat's menu opens.
        expect(lines(room(), store)).toEqual([]);
        transport.answer('omemo', 'room_status', { eligible: true, enabled: true, reasons: [], members: [] } as never);
        await flush();
        expect(lines(room(), store)).toEqual([['Mentions only', LINE]]);
        expect(levelItems(ACC, room(), store)[0]!.label).toBe('All messages');
        // Its default is the same level, chosen by nobody.
        expect(lines(room({ muted: false }), store)).toEqual([['Mentions only', LINE]]);
        for (const over of [{ notify: 'all', muted: false }, { notify: 'none', muted: true, muted_until: 'never' }]) expect(lines(room(over), store)).toEqual([]);
        transport.event('omemo', 'RoomStatus', { acc: ACC, jid: ROOM, status: { eligible: true, enabled: false, reasons: [], members: [] } });
        expect(lines(room(), store)).toEqual([]);
        expect(lines(chat({ jid: REED }), store)).toEqual([]);
    });

    it('not where the server wakes this device for it, an account of its own', async () => {
        const { store } = await seeded([]);
        const mux = room({ jid: 'd.sec@m?join', mux_room: 'd@m', mux_encryption: 'omemo' });
        let wakes: boolean | null = true;
        store.feature('push', () => ({ sealedWakes: (acc: string) => (acc === ACC ? wakes : true) }));
        expect(lines(mux, store)).toEqual([]);
        wakes = false;
        expect(lines(mux, store)).toEqual([['Mentions only', LINE]]);
        // Not known yet: nothing is claimed.
        wakes = null;
        expect(lines(mux, store)).toEqual([]);
    });

    it('a MUX channel by its row', async () => {
        const { store } = await seeded([]);
        const mux = (mux_encryption: string) => room({ jid: 'd.sec@m?join', mux_room: 'd@m', mux_encryption });
        expect(['omemo', 'megolm', 'none', 'unknown'].map((e) => lines(mux(e), store).length)).toEqual([1, 1, 0, 0]);
    });
});
