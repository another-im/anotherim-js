// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { details } from '../src/state/details.js';
import { DIALOG_MODE, ROOM_MEMBERS, preferences } from '../src/state/preferences.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/contacts.js';
import '../src/views/contact-info.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

function entry(over: Partial<ChatEntry>): ChatEntry {
    return {
        jid: 'reed@example.net',
        name: 'Reed',
        source: 'roster',
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        ...over,
    };
}

/** A store opened over the fake transport with one contact and one room in the list. */
async function seeded() {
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
    transport.answer('chatlist', 'get', [entry({}), entry({ jid: 'tea@rooms.example.net', name: 'Tea', groupchat: true, source: 'bookmark' })] as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, store };
}

/** `matchMedia` answering the shell's phone query as `narrow` says, and a window 360 or 1280 wide (Auto's 1100 met). */
function width(narrow: boolean, px = narrow ? 360 : 1280) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: narrow && q.includes('720'), media: q }));
    vi.stubGlobal('innerWidth', px);
}

const kinds = (store: Store) => store.ui.state.sheets.map((s) => [s.kind, s.props]);

describe('the conversation details: sheet or side panel', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        document.body.replaceChildren();
    });

    it('is a sheet with Popups, the contact page or the room page by the chat kind', async () => {
        const { store } = await seeded();
        width(false);
        expect(preferences(store).get(DIALOG_MODE)).toBe('auto');
        store.settings.set(DIALOG_MODE, 'modal');
        const d = details(store);
        void store.openChat('reed@example.net');
        d.open(ACC, 'reed@example.net', false);
        expect(d.shown).toBe(false);
        expect(kinds(store)).toEqual([['contact-info', { acc: ACC, jid: 'reed@example.net' }]]);
        store.ui.close();
        void store.openChat('tea@rooms.example.net');
        d.open(ACC, 'tea@rooms.example.net', true);
        expect(kinds(store)).toEqual([['muc-details', { acc: ACC, jid: 'tea@rooms.example.net' }]]);
    });

    it('under Auto on a wide window, shows the panel and opens no sheet; close and toggle put it away', async () => {
        const { store } = await seeded();
        width(false);
        const d = details(store);
        const told = vi.fn();
        void store.openChat('reed@example.net');
        d.subscribe(told);
        d.open(ACC, 'reed@example.net', false);
        expect(d.shown).toBe(true);
        expect(told).toHaveBeenCalledTimes(1);
        expect(store.ui.state.sheets).toEqual([]);
        d.close();
        expect(d.shown).toBe(false);
        expect(told).toHaveBeenCalledTimes(2);
        store.settings.set(ROOM_MEMBERS, '0');
        void store.openChat('tea@rooms.example.net');
        d.toggle(ACC, 'tea@rooms.example.net', true);
        expect(d.shown).toBe(true);
        d.toggle(ACC, 'tea@rooms.example.net', true);
        expect(d.shown).toBe(false);
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('as a sheet with Popups, a second header tap puts the page away too (2026-11-03)', async () => {
        const { store } = await seeded();
        width(false);
        store.settings.set(DIALOG_MODE, 'modal');
        const d = details(store);
        void store.openChat('reed@example.net');
        d.toggle(ACC, 'reed@example.net', false);
        expect(kinds(store)).toEqual([['contact-info', { acc: ACC, jid: 'reed@example.net' }]]);
        d.toggle(ACC, 'reed@example.net', false);
        expect(kinds(store)).toEqual([]);
        // Someone else's page open is not this chat's: the tap opens this one.
        store.ui.open('contact-info', { acc: ACC, jid: 'nadia@example.org' });
        d.toggle(ACC, 'reed@example.net', false);
        expect(kinds(store)).toEqual([
            ['contact-info', { acc: ACC, jid: 'nadia@example.org' }],
            ['contact-info', { acc: ACC, jid: 'reed@example.net' }],
        ]);
    });

    it('the chat header menu goes the same way', async () => {
        const { store } = await seeded();
        width(false);
        void store.openChat('reed@example.net');
        const chat = store.state.chats.find((c) => c.jid === 'reed@example.net')!;
        menuItems('chat-header', { acc: ACC, chat }, store).find((i) => i.label === 'Details…')!.run();
        expect(details(store).shown).toBe(true);
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('switching to Popups closes the panel, the people included, writing no room_members', async () => {
        const { store } = await seeded();
        width(false);
        const d = details(store);
        void store.openChat('reed@example.net');
        d.open(ACC, 'reed@example.net', false);
        expect(d.shown).toBe(true);
        store.settings.set(DIALOG_MODE, 'modal');
        expect(d.shown).toBe(false);
        expect(store.ui.state.sheets).toEqual([]);
        store.settings.set(DIALOG_MODE, 'auto');
        void store.openChat('tea@rooms.example.net');
        expect(d.panel).toBe('people');
        store.settings.set(DIALOG_MODE, 'modal');
        expect(d.shown).toBe(false);
        expect(store.settings.get(ROOM_MEMBERS, '1')).toBe('1');
    });

    it('opens anyone but the open chat as a sheet: the Contacts window\'s Details… for someone else', async () => {
        const { store } = await seeded();
        width(false);
        void store.openChat('tea@rooms.example.net');
        store.ui.detach('details');
        const d = details(store);
        d.open(ACC, 'reed@example.net', false);
        expect(d.shown).toBe(false);
        expect(kinds(store)).toEqual([['contact-info', { acc: ACC, jid: 'reed@example.net' }]]);
    });

    it("under Auto on a window narrower than 1100 px, still beside the chat as in 0.7 (the user, 2026-11-02)", async () => {
        const { store } = await seeded();
        width(false, 900);
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        // A room's people come up by themselves at 900 too.
        expect(d.shown && d.panel).toBe('people');
        void store.openChat('reed@example.net');
        d.open(ACC, 'reed@example.net', false);
        expect(d.shown && d.panel).toBe('info');
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('in the Android app: always Auto, a tablet keeping the column, a phone the sheet', async () => {
        const { store } = await seeded();
        vi.stubGlobal('AndroidShell', { pushStatus: () => '' });
        width(false, 900);
        // A stored Popups (another frontend's) is not read there: no row says it.
        store.settings.set(DIALOG_MODE, 'modal');
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        expect(d.shown && d.panel).toBe('people');
        store.ui.detach('details');
        width(true);
        d.togglePeople(ACC, 'tea@rooms.example.net');
        expect(d.shown).toBe(false);
        expect(kinds(store)).toEqual([['muc-people', { acc: ACC, jid: 'tea@rooms.example.net' }]]);
    });

    it('leaves another companion\'s column alone: no people up by themselves, and its own close only', async () => {
        const { store } = await seeded();
        width(false);
        store.ui.attach('contacts', { acc: ACC }, 'details');
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        expect(d.shown).toBe(false);
        expect(store.ui.attached('details')?.kind).toBe('contacts');
        d.close();
        expect(store.ui.attached('details')?.kind).toBe('contacts');
        // The open chat's page asked for takes the column.
        d.open(ACC, 'tea@rooms.example.net', true);
        expect(d.shown).toBe(true);
        expect(store.ui.attached('details')?.kind).toBe('muc-details');
    });

    it("puts a room member's private message in the same places: the panel when chosen, else the contact info sheet", async () => {
        const { store } = await seeded();
        width(false);
        const pm = 'tea@rooms.example.net/mira';
        const d = details(store);
        void store.openChat(pm);
        store.settings.set(DIALOG_MODE, 'modal');
        d.open(ACC, pm, false);
        expect(kinds(store)).toEqual([['contact-info', { acc: ACC, jid: pm }]]);
        store.ui.close();
        store.settings.set(DIALOG_MODE, 'auto');
        d.open(ACC, pm, false);
        expect(d.shown).toBe(true);
        expect(store.ui.state.sheets).toEqual([]);
    });

    it("puts a room's people beside the chat under Auto, the second tap putting them away; a sheet with Popups", async () => {
        const { store } = await seeded();
        width(false);
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        store.ui.detach('details');
        d.togglePeople(ACC, 'tea@rooms.example.net');
        expect(d.shown).toBe(true);
        expect(d.panel).toBe('people');
        expect(store.ui.state.sheets).toEqual([]);
        d.togglePeople(ACC, 'tea@rooms.example.net');
        expect(d.shown).toBe(false);
        store.settings.set(DIALOG_MODE, 'modal');
        d.togglePeople(ACC, 'tea@rooms.example.net');
        expect(d.shown).toBe(false);
        expect(kinds(store)).toEqual([['muc-people', { acc: ACC, jid: 'tea@rooms.example.net' }]]);
    });

    it('swaps the column between the details and the people, one page at a time', async () => {
        const { store } = await seeded();
        width(false);
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        store.ui.detach('details');
        d.open(ACC, 'tea@rooms.example.net', true);
        expect(d.panel).toBe('info');
        d.togglePeople(ACC, 'tea@rooms.example.net');
        expect(d.shown).toBe(true);
        expect(d.panel).toBe('people');
        // The name's tap with the people up brings the details, rather than putting the column away.
        d.toggle(ACC, 'tea@rooms.example.net', true);
        expect(d.shown).toBe(true);
        expect(d.panel).toBe('info');
        d.toggle(ACC, 'tea@rooms.example.net', true);
        expect(d.shown).toBe(false);
    });

    it('steps out of the way with no room beside the chat, kept, and comes back with the room', async () => {
        // The window narrowed past list + 380px of chat + the column (the
        // user, 2026-10-16: "At some point only contacts and people stays").
        const { store } = await seeded();
        width(false);
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        store.ui.detach('details');
        d.togglePeople(ACC, 'tea@rooms.example.net');
        expect(d.visible).toBe(true);
        d.setRoom(false);
        expect(d.shown).toBe(true);
        expect(d.visible).toBe(false);
        d.setRoom(true);
        expect(d.visible).toBe(true);
        expect(d.panel).toBe('people');
    });

    it('with no room, the People button opens the sheet rather than putting the hidden column away', async () => {
        const { store } = await seeded();
        width(false);
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        store.ui.detach('details');
        d.togglePeople(ACC, 'tea@rooms.example.net');
        d.setRoom(false);
        d.togglePeople(ACC, 'tea@rooms.example.net');
        expect(kinds(store)).toEqual([['muc-people', { acc: ACC, jid: 'tea@rooms.example.net' }]]);
        // The column is still up for when the room comes back.
        expect(d.shown).toBe(true);
        store.ui.closeAll();
        // Opened with no room at all, the people are the sheet too.
        d.close();
        d.togglePeople(ACC, 'tea@rooms.example.net');
        expect(d.shown).toBe(false);
        expect(kinds(store)).toEqual([['muc-people', { acc: ACC, jid: 'tea@rooms.example.net' }]]);
    });

    it('with no room, the side panel gives way to the sheet as at phone width', async () => {
        const { store } = await seeded();
        width(false);
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        store.ui.detach('details');
        d.setRoom(false);
        d.open(ACC, 'tea@rooms.example.net', true);
        expect(d.shown).toBe(false);
        expect(kinds(store)).toEqual([['muc-details', { acc: ACC, jid: 'tea@rooms.example.net' }]]);
    });

    it("opens a room's people as a sheet at phone width", async () => {
        const { store } = await seeded();
        width(true);
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        d.togglePeople(ACC, 'tea@rooms.example.net');
        expect(d.shown).toBe(false);
        expect(kinds(store)).toEqual([['muc-people', { acc: ACC, jid: 'tea@rooms.example.net' }]]);
    });

    it('at phone width falls back to the sheet whatever the preference', async () => {
        const { store } = await seeded();
        width(true);
        store.settings.set(DIALOG_MODE, 'attached');
        const d = details(store);
        void store.openChat('tea@rooms.example.net');
        d.open(ACC, 'tea@rooms.example.net', true);
        expect(d.shown).toBe(false);
        expect(kinds(store)).toEqual([['muc-details', { acc: ACC, jid: 'tea@rooms.example.net' }]]);
    });
});

describe("a room's members up by default (room_members)", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        document.body.replaceChildren();
    });

    const ROOM = 'tea@rooms.example.net';

    it('opens a room with its members beside the chat on a wide window, and a 1:1 chat with nothing', async () => {
        const { store } = await seeded();
        width(false);
        expect(preferences(store).get(ROOM_MEMBERS)).toBe('1');
        const d = details(store);
        void store.openChat('reed@example.net');
        expect(d.shown).toBe(false);
        void store.openChat(ROOM);
        expect(d.shown).toBe(true);
        expect(d.panel).toBe('people');
        expect(store.ui.state.sheets).toEqual([]);
        // Back to the contact: the column stays up and draws nothing there (app-shell).
        void store.openChat('reed@example.net');
        expect(d.panel).toBe('people');
    });

    it('remembers the pane put away, by its close or the People button, and brought back', async () => {
        const { store } = await seeded();
        width(false);
        const d = details(store);
        void store.openChat(ROOM);
        expect(d.shown).toBe(true);
        // The pane's X (the shell's `close`).
        d.close();
        expect(store.settings.get(ROOM_MEMBERS)).toBe('0');
        void store.openChat('reed@example.net');
        void store.openChat(ROOM);
        expect(d.shown).toBe(false);
        // The People button brings it back, and that is remembered too.
        d.togglePeople(ACC, ROOM);
        expect(d.shown).toBe(true);
        expect(store.settings.get(ROOM_MEMBERS)).toBe('1');
        d.togglePeople(ACC, ROOM);
        expect(d.shown).toBe(false);
        expect(store.settings.get(ROOM_MEMBERS)).toBe('0');
        // Preferences' switch says the same.
        store.settings.set(ROOM_MEMBERS, '1');
        void store.openChat('reed@example.net');
        void store.openChat(ROOM);
        expect(d.shown).toBe(true);
    });

    it('stays down once put away while the room is still open', async () => {
        const { store } = await seeded();
        width(false);
        const d = details(store);
        void store.openChat(ROOM);
        d.close();
        // Anything else changing in the store does not bring it back.
        store.settings.set(ROOM_MEMBERS, '1');
        void store.openChat(ROOM);
        expect(d.shown).toBe(false);
    });

    it('leaves the details page up when a room opens with it, and closing it writes nothing', async () => {
        const { store } = await seeded();
        width(false);
        const d = details(store);
        void store.openChat('reed@example.net');
        d.open(ACC, 'reed@example.net', false);
        void store.openChat(ROOM);
        expect(d.panel).toBe('info');
        d.close();
        expect(store.settings.get(ROOM_MEMBERS, '1')).toBe('1');
    });

    it('opens nothing by itself with Popups', async () => {
        const { store } = await seeded();
        width(false);
        store.settings.set(DIALOG_MODE, 'modal');
        const d = details(store);
        void store.openChat(ROOM);
        expect(d.shown).toBe(false);
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('opens nothing by itself at phone width, nor once put away', async () => {
        const { store } = await seeded();
        width(true);
        const d = details(store);
        void store.openChat(ROOM);
        expect(d.shown).toBe(false);
        expect(store.ui.state.sheets).toEqual([]);
        width(false);
        store.settings.set(ROOM_MEMBERS, '0');
        void store.openChat('reed@example.net');
        void store.openChat(ROOM);
        expect(d.shown).toBe(false);
    });
});

describe('<aim-contact-info inline>', () => {
    afterEach(() => document.body.replaceChildren());

    it('draws its sheet as a column, whose close button fires a bubbling close', async () => {
        const { store } = await seeded();
        const el = document.createElement('aim-contact-info');
        el.store = store;
        el.acc = ACC;
        el.jid = 'reed@example.net';
        el.inline = true;
        const aside = document.createElement('aside');
        aside.appendChild(el);
        document.body.appendChild(aside);
        await el.updateComplete;
        expect(el.hasAttribute('inline')).toBe(true);
        const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
        await sheet.updateComplete;
        expect(sheet.hasAttribute('inline')).toBe(true);
        expect(sheet.shadowRoot!.querySelector('h2')!.textContent).toBe('Contact info');
        // A column, not a dialog over the panes.
        const card = sheet.shadowRoot!.querySelector('.card')!;
        expect(card.getAttribute('role')).toBe('complementary');
        expect(card.hasAttribute('aria-modal')).toBe(false);

        const closed = vi.fn();
        aside.addEventListener('close', closed);
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('.x')!.click();
        expect(closed).toHaveBeenCalledTimes(1);
        // Esc is the shell's to handle, not the column's.
        sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it('is a bare dialog on a desktop window and the full-window sheet with its title bar at phone width', async () => {
        const { store } = await seeded();
        for (const narrow of [false, true]) {
            width(narrow);
            const el = document.createElement('aim-contact-info');
            el.store = store;
            el.acc = ACC;
            el.jid = 'reed@example.net';
            document.body.appendChild(el);
            await el.updateComplete;
            const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
            expect(sheet.hasAttribute('bare')).toBe(!narrow);
            expect(sheet.classList.contains('dialog')).toBe(!narrow);
            el.remove();
        }
    });

    it('is the modal sheet as before without it', async () => {
        const { store } = await seeded();
        const el = document.createElement('aim-contact-info');
        el.store = store;
        el.acc = ACC;
        el.jid = 'reed@example.net';
        document.body.appendChild(el);
        await el.updateComplete;
        const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
        await sheet.updateComplete;
        expect(sheet.hasAttribute('inline')).toBe(false);
        expect(sheet.shadowRoot!.querySelector('.card')!.getAttribute('aria-modal')).toBe('true');
        const closed = vi.fn();
        el.addEventListener('close', closed);
        sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        expect(closed).toHaveBeenCalledTimes(1);
    });
});
