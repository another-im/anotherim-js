// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { deviceLoginFromUri } from '../src/protocol/xmpp-uri.js';
import type { AimQrCode } from '../src/views/qr-code.js';
import { accountMenuItems, accountSwitcherItems, appMenuItems } from '../src/views/account-menu.js';
import { contribute } from '../src/views/menus.js';
import { xmlConsoleDock } from '../src/state/xml-console-dock.js';
import { unreadTotal } from '../src/state/unread.js';
import { tags } from '../src/state/tags.js';
import { chatActions } from '../src/state/chat-actions.js';
import { USE_TAGS } from '../src/state/preferences.js';
import '../src/views/features.js';
import '../src/views/contact-info.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';

// The connection by hand (host, port, TLS mode) is the shells'; these tests run as one.
vi.mock('../src/state/route.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/state/route.js')>()),
    webSocketOnly: () => false,
}));

/** A store over the mock, opened, with the overlays drawn -- the sheets live there. */
async function opened(options: ConstructorParameters<typeof MockTransport>[0] = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false, ...options }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays };
}

/** My profile: contact info about ourselves. */
async function profile(overlays: AimOverlays) {
    const ci = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-contact-info');
    return { ci, root: ci.shadowRoot! };
}

type Lit = HTMLElement & { updateComplete: Promise<unknown> };

/** The account's page, opened as a user does, from its row in Settings, Accounts: its settings cards and its push. */
async function own(store: Store, overlays: AimOverlays) {
    await vi.waitFor(() => expect(accountsState(store).known(ACCOUNT)).toBe(true), WAIT);
    store.ui.open('preferences', { section: 'accounts' });
    const settings = await sheet<Lit>(overlays, 'aim-preferences');
    const row = await vi.waitFor(async () => {
        await settings.updateComplete;
        const r = settings.shadowRoot!.querySelector<HTMLButtonElement>(`.card.accounts .account-row[data-acc="${ACCOUNT}"]`);
        expect(r).toBeTruthy();
        return r!;
    }, WAIT);
    row.click();
    expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'account', props: { acc: ACCOUNT } });
    const prefs = await vi.waitFor(async () => {
        const p = await sheet<Lit>(overlays, 'aim-account-page');
        expect(p).not.toBeNull();
        return p;
    }, WAIT);
    // The stored credential is read as the page binds.
    const fieldsEl = await vi.waitFor(async () => {
        await prefs.updateComplete;
        const f = prefs.shadowRoot!.querySelector('aim-account-fields') as Lit | null;
        expect(f).not.toBeNull();
        await f!.updateComplete;
        expect(f!.shadowRoot!.querySelector<HTMLInputElement>('#password')?.value).toBeTruthy();
        return f!;
    }, WAIT);
    return { prefs, el: fieldsEl, fields: fieldsEl.shadowRoot! };
}

/** The element a sheet kind drew, rendered. */
async function sheet<T extends HTMLElement>(overlays: AimOverlays, tag: string): Promise<T> {
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector(tag) as T & { updateComplete: Promise<unknown> };
    await el.updateComplete;
    return el;
}

// What the app contributes after New window (Install app comes this way); the menus carry it.
let ticked = false;
contribute('settings', 100, () => [{ label: 'App item (test)', icon: 'globe', toggle: true, checked: ticked, run: () => (ticked = !ticked) }]);

describe('the account menu', () => {
    it('is Set status through Service discovery, Calls above Contacts, and nothing else with one account: no Change account, XML console, Disconnect or Log out (2026-11-05)', async () => {
        const { backend, store } = await opened();
        await vi.waitFor(() => expect(accountsState(store).known(ACCOUNT)).toBe(true), WAIT);
        const items = accountMenuItems(store, ACCOUNT);
        expect(items.map((i) => i.label)).toEqual(['Set status…', 'My profile', 'Chat with myself', 'Calls', 'Contacts', 'Bookmarks', 'Stickers', 'Service discovery']);
        expect(items.some((i) => i.separator)).toBe(false);
        expect(items.some((i) => i.avatar)).toBe(false);
        // My profile wears one person, Chat with myself a speech bubble (Saved messages' bookmark is the switch's, self-chat.test.ts), Calls the telephone, Contacts two.
        expect(items[1]).toMatchObject({ icon: 'person' });
        expect(items[2]).toMatchObject({ icon: 'chatBubble' });
        expect(items[3]).toMatchObject({ icon: 'call' });
        expect(items[4]).toMatchObject({ icon: 'group' });
        items[0]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'presence', props: { acc: ACCOUNT } });
        items[1]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACCOUNT, jid: ACCOUNT } });
        // Chat with myself, once Saved messages (the user, 2026-10-29, 2026-11-23): the chat with ourselves.
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        items[2]!.run();
        expect(open).toHaveBeenCalledWith(ACCOUNT, ACCOUNT);
        open.mockRestore();
        // Calls (the user, 2026-11-01): this account's call log.
        items[3]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'calls', props: { acc: ACCOUNT } });
        items[4]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contacts', props: { acc: ACCOUNT } });
        // Bookmarks: the Contacts window on the rooms alone.
        items[5]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contacts', props: { acc: ACCOUNT, only: 'rooms' } });
        // Stickers: the account's sticker packs.
        expect(items[6]).toMatchObject({ icon: 'sticker' });
        items[6]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'sticker-packs', props: { acc: ACCOUNT, tab: 'all' } });
        // Service discovery: the account's server.
        expect(items[7]).toMatchObject({ icon: 'search' });
        items[7]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'disco', props: { acc: ACCOUNT, jid: 'another.im' } });
        // Without an account in front all of it is greyed, Calls too.
        const none = accountMenuItems(store, '');
        expect(none.find((i) => i.label === 'Calls')!.disabled).toBe(true);
        expect(none.every((i) => i.disabled)).toBe(true);
        await backend.stop();
    });

    it('ends with Change account › after a line when there is more than one account, and only then (2026-11-05)', async () => {
        const { backend, store } = await opened();
        const state = accountsState(store);
        store.api.accountAdd({ acc: 'b@example.org', password: 'pw' });
        await vi.waitFor(() => {
            expect(store.state.accounts).toHaveLength(2);
            for (const acc of store.state.accounts) expect(state.known(acc)).toBe(true);
        }, WAIT);
        const at = { x: 5, y: 6 };
        const items = accountMenuItems(store, ACCOUNT, () => {}, at);
        expect(items.map((i) => i.label)).toEqual([
            'Set status…',
            'My profile',
            'Chat with myself',
            'Calls',
            'Contacts',
            'Bookmarks',
            'Stickers',
            'Service discovery',
            'Change account',
        ]);
        expect(items.at(-1)).toMatchObject({ icon: 'login', more: true, separator: true });
        items.at(-1)!.run();
        expect(store.ui.state.menu).toMatchObject({ x: 5, y: 6 });
        expect(store.ui.state.menu!.items.filter((i) => i.avatar).map((i) => i.avatar!.acc)).toEqual(store.state.accounts);
        // Without an account in front, Change account stays, to pick one.
        const none = accountMenuItems(store, '');
        expect(none.filter((i) => !i.disabled).map((i) => i.label)).toEqual(['Change account']);
        await backend.stop();
    });

    it('has the aux menu: every account with its status, Add an account; a line, XML console, Disconnect, Log out; a line, Settings and what the app adds; a line, Show tags and Sort by name', async () => {
        const { backend, store } = await opened();
        await vi.waitFor(() => expect(accountsState(store).known(ACCOUNT)).toBe(true), WAIT);
        store.settings.set(USE_TAGS, '1');
        let added = 0;
        const items = accountSwitcherItems(store, ACCOUNT, () => added++, { x: 0, y: 0 });
        expect(items.map((i) => i.label)).toEqual(['ann', 'Add an account…', 'XML console', 'Disconnect', 'Log out…', 'Settings', 'App item (test)', 'Show tags', 'Sort by name']);
        expect(items.map((i) => !!i.separator)).toEqual([false, false, true, false, false, true, false, true, false]);
        // The account: its picture, its status line and the dot, ticked as the one in front.
        expect(items[0]).toMatchObject({ avatar: { acc: ACCOUNT, jid: ACCOUNT }, checked: true });
        expect(items[0]!.subtitle).toBeTruthy();
        expect(items[0]!.dot).toBeDefined();
        items[1]!.run();
        expect(added).toBe(1);
        expect(items[3]).toMatchObject({ icon: 'cloudOff' });
        expect(items[4]).toMatchObject({ icon: 'logout', danger: true });
        items[5]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'preferences' });
        // The app's contribution keeps its switch.
        expect(items[6]).toMatchObject({ toggle: true, checked: false });
        items[6]!.run();
        expect(accountSwitcherItems(store, ACCOUNT, () => {}, { x: 0, y: 0 }).find((i) => i.label === 'App item (test)')).toMatchObject({ checked: true });
        ticked = false;
        await backend.stop();
    });

    it("has the aux menu's app items after the accounts, the same in both, greyed where they want an account", async () => {
        const { backend, store } = await opened();
        await vi.waitFor(() => expect(accountsState(store).known(ACCOUNT)).toBe(true), WAIT);
        store.settings.set(USE_TAGS, '1');
        const app = appMenuItems(store, ACCOUNT, () => {});
        expect(app.map((i) => i.label)).toEqual(['Add an account…', 'XML console', 'Disconnect', 'Log out…', 'Settings', 'App item (test)', 'Show tags', 'Sort by name']);
        expect(accountSwitcherItems(store, ACCOUNT, () => {}, { x: 0, y: 0 }).filter((i) => !i.avatar).map((i) => i.label)).toEqual(app.map((i) => i.label));
        // XML console, Disconnect and Log out want an account; the rest do not.
        expect(appMenuItems(store, '', () => {}).map((i) => !!i.disabled)).toEqual([false, true, true, true, false, false, false, false]);
        await backend.stop();
    });

    it('has Disconnect while connected and Reconnect while disconnected, each doing its own', async () => {
        const { backend, store } = await opened();
        const state = accountsState(store);
        await vi.waitFor(() => expect(state.known(ACCOUNT)).toBe(true), WAIT);
        const item = (label: string) => appMenuItems(store, ACCOUNT, () => {}).find((i) => i.label === label);
        const down = vi.spyOn(state, 'disconnect');
        item('Disconnect')!.run();
        expect(down).toHaveBeenCalledWith(ACCOUNT);
        await vi.waitFor(() => expect(state.enabled(ACCOUNT)).toBe(false), WAIT);
        expect(item('Disconnect')).toBeUndefined();
        expect(item('Reconnect')).toMatchObject({ icon: 'refresh' });
        const up = vi.spyOn(state, 'reconnect');
        item('Reconnect')!.run();
        expect(up).toHaveBeenCalledWith(ACCOUNT);
        await vi.waitFor(() => expect(state.enabled(ACCOUNT)).toBe(true), WAIT);
        expect(item('Disconnect')).toBeDefined();
        await backend.stop();
    });

    it('has Show tags only while Use tags is on, ticked while the tag bar is out, and Sort by name ticked while the list goes by name', async () => {
        const { backend, store } = await opened();
        await vi.waitFor(() => expect(accountsState(store).known(ACCOUNT)).toBe(true), WAIT);
        const labels = () => appMenuItems(store, ACCOUNT, () => {}).map((i) => i.label);
        const item = (label: string) => appMenuItems(store, ACCOUNT, () => {}).find((i) => i.label === label)!;
        store.settings.set(USE_TAGS, '0');
        expect(labels()).not.toContain('Show tags');
        // Without Show tags, Sort by name opens the last group itself.
        expect(item('Sort by name')).toMatchObject({ toggle: true, separator: true });
        store.settings.set(USE_TAGS, '1');
        expect(item('Show tags')).toMatchObject({ toggle: true, separator: true });
        const bar = tags(store);
        bar.setBarShown(true);
        expect(item('Show tags').checked).toBe(true);
        item('Show tags').run();
        expect(bar.barShown).toBe(false);
        expect(item('Show tags').checked).toBe(false);
        item('Show tags').run();
        expect(bar.barShown).toBe(true);
        // Sort by name: by name ticked, by activity not.
        const actions = chatActions(store);
        actions.setSort('activity');
        expect(item('Sort by name')).toMatchObject({ checked: false, separator: false });
        item('Sort by name').run();
        expect(actions.sort).toBe('name');
        expect(item('Sort by name').checked).toBe(true);
        item('Sort by name').run();
        expect(actions.sort).toBe('activity');
        await backend.stop();
    });

    describe('with many accounts (#46)', () => {
        const others = ['b@example.org', 'c@example.org', 'd@example.org', 'e@example.org'];
        /** Five accounts, two of the others with messages waiting (c: 3, e: 1, and d: 4 hidden behind the cap of two). */
        async function five(waiting: Record<string, number> = { 'c@example.org': 3, 'd@example.org': 4, 'e@example.org': 1 }) {
            const opened_ = await opened();
            const state = accountsState(opened_.store);
            for (const acc of others) opened_.store.api.accountAdd({ acc, password: 'pw' });
            await vi.waitFor(() => {
                expect(opened_.store.state.accounts).toHaveLength(5);
                for (const acc of opened_.store.state.accounts) expect(state.known(acc)).toBe(true);
            }, WAIT);
            vi.spyOn(unreadTotal(opened_.store), 'of').mockImplementation((acc) => waiting[acc] ?? 0);
            return opened_;
        }
        const accs = (items: ReturnType<typeof accountSwitcherItems>) => items.filter((i) => i.avatar).map((i) => i.avatar!.acc);

        it('lists the front account and up to two others with unread messages, the rest under Other accounts (N)', async () => {
            const { backend, store } = await five();
            expect(store.state.accounts).toHaveLength(5);
            const items = accountSwitcherItems(store, ACCOUNT, () => {}, { x: 0, y: 0 });
            // The front one first, ticked, then c and d (unread, list order), then the fold.
            expect(accs(items)).toEqual([ACCOUNT, 'c@example.org', 'd@example.org']);
            expect(items[0]).toMatchObject({ checked: true });
            expect(items[3]).toMatchObject({ label: 'Other accounts (2)', icon: 'keyboardArrowDown', stay: true, badge: 1 });
            expect(items[4]!.label).toBe('Add an account…');
            // Right-click stays on each account row the menu shows.
            expect(items.filter((i) => i.avatar).every((i) => !!i.context === !!items[0]!.context)).toBe(true);
            await backend.stop();
        });

        it('slides the rest in under the row when it is picked, the row now Show fewer, and folds them again', async () => {
            const { backend, store } = await five();
            const at = { x: 3, y: 4 };
            accountSwitcherItems(store, ACCOUNT, () => {}, at)[3]!.run();
            const open = store.ui.state.menu!;
            expect(open).toMatchObject({ x: 3, y: 4 });
            expect(accs(open.items)).toEqual([ACCOUNT, 'c@example.org', 'd@example.org', 'b@example.org', 'e@example.org']);
            expect(open.items[3]).toMatchObject({ label: 'Show fewer', icon: 'keyboardArrowUp', stay: true });
            expect(open.items.slice(4, 6).every((i) => i.sub)).toBe(true);
            expect(open.items.slice(0, 3).some((i) => i.sub)).toBe(false);
            // Picking a slid-in account brings it to the front.
            open.items[4]!.run();
            expect(store.state.activeAccount).toBe('b@example.org');
            open.items[3]!.run();
            expect(accs(store.ui.state.menu!.items)).toHaveLength(3);
            await backend.stop();
        });

        it('folds all the others when none has unread messages', async () => {
            const { backend, store } = await five({});
            const items = accountSwitcherItems(store, ACCOUNT, () => {}, { x: 0, y: 0 });
            expect(accs(items)).toEqual([ACCOUNT]);
            expect(items[1]).toMatchObject({ label: 'Other accounts (4)', badge: 0 });
            await backend.stop();
        });

        it('changes nothing with three accounts', async () => {
            const { backend, store } = await opened();
            const state = accountsState(store);
            for (const acc of others.slice(0, 2)) store.api.accountAdd({ acc, password: 'pw' });
            await vi.waitFor(() => {
                expect(store.state.accounts).toHaveLength(3);
                for (const acc of store.state.accounts) expect(state.known(acc)).toBe(true);
            }, WAIT);
            const items = accountSwitcherItems(store, ACCOUNT, () => {}, { x: 0, y: 0 });
            expect(accs(items)).toEqual(store.state.accounts);
            expect(items.map((i) => i.label).some((l) => l.startsWith('Other accounts'))).toBe(false);
            expect(items[3]!.label).toBe('Add an account…');
            await backend.stop();
        });
    });

    it("the app items' XML console shows the docked console and hides it again, saying Recording while it records out of sight; no window, no sheet", async () => {
        const { backend, store } = await opened();
        const xml = () => appMenuItems(store, ACCOUNT, () => {}).find((i) => i.label === 'XML console')!;
        const dock = xmlConsoleDock(store);
        const popup = vi.spyOn(window, 'open');
        expect(xml().subtitle).toBeUndefined();
        xml().run();
        expect(dock).toMatchObject({ shown: true, recording: true, acc: ACCOUNT });
        xml().run();
        expect(dock).toMatchObject({ shown: false, recording: true });
        expect(xml().subtitle).toBe('Recording');
        xml().run();
        expect(dock.shown).toBe(true);
        await Promise.race([dock.stop(), new Promise((r) => setTimeout(r, 50))]);
        expect(dock.recording).toBe(false);
        expect(xml().subtitle).toBeUndefined();
        expect(popup).not.toHaveBeenCalled();
        expect(store.ui.state.sheets).toEqual([]);
        await backend.stop();
    });
});

describe('the account page', () => {
    it('is the first category of Settings again: Accounts lists every account, each opening its account page over Settings', async () => {
        for (const narrow of [false, true]) {
            if (narrow) vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width'), media: q, addEventListener() {}, removeEventListener() {} }));
            const { backend, store, overlays } = await opened();
            await vi.waitFor(() => expect(accountsState(store).known(ACCOUNT)).toBe(true), WAIT);
            store.ui.open('preferences');
            const prefs = await sheet<Lit>(overlays, 'aim-preferences');
            const root = prefs.shadowRoot!;
            const first = root.querySelector<HTMLButtonElement>('.nav-item.category, .row.category')!;
            expect(first.getAttribute('data-section')).toBe('accounts');
            // No lone Add an account outside the Accounts page any more.
            expect(root.querySelector('.side .add-account, .card.accounts:not(:has(.account-row)) .add-account')).toBeNull();
            if (narrow) {
                first.click();
                await prefs.updateComplete;
            }
            const row = await vi.waitFor(() => {
                const r = root.querySelector<HTMLButtonElement>(`.card.accounts .account-row[data-acc="${ACCOUNT}"]`);
                expect(r).toBeTruthy();
                return r!;
            }, WAIT);
            expect(row.querySelector('aim-avatar')).toBeTruthy();
            expect(row.querySelector('.sub')!.textContent).toContain(ACCOUNT);
            row.click();
            expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'account', props: { acc: ACCOUNT } });
            expect(store.ui.state.sheets.map((s) => s.kind)).toContain('preferences');
            await backend.stop();
            vi.unstubAllGlobals();
        }
    });

    it('has Add an account inside Accounts, after the accounts, closing Settings for the sign-in sheet', async () => {
        for (const narrow of [false, true]) {
            if (narrow) vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width'), media: q, addEventListener() {}, removeEventListener() {} }));
            const { backend, store, overlays } = await opened();
            store.ui.open('preferences', narrow ? { section: 'accounts' } : undefined);
            const prefs = await sheet<Lit>(overlays, 'aim-preferences');
            const root = prefs.shadowRoot!;
            const add = await vi.waitFor(() => {
                const a = root.querySelector<HTMLButtonElement>('.card.accounts .add-account');
                expect(a).toBeTruthy();
                return a!;
            }, WAIT);
            expect(add.textContent).toContain('Add an account…');
            const rows = [...root.querySelectorAll('.card.accounts .rows > *')];
            expect(rows.at(-1)).toBe(add);
            let asked = 0;
            overlays.addEventListener('add-account', () => asked++);
            add.click();
            expect(asked).toBe(1);
            expect(store.ui.state.sheets.map((s) => s.kind)).not.toContain('preferences');
            await backend.stop();
            vi.unstubAllGlobals();
        }
    });

    it("opens another account's page from its row in Settings, Accounts, without bringing it to the front; the switcher has no Account settings", async () => {
        const { backend, store, overlays } = await opened();
        const OTHER = 'second@example.org';
        store.api.accountAdd({ acc: OTHER, password: 'pw' });
        await vi.waitFor(() => expect(store.state.accounts).toContain(OTHER), WAIT);
        const switcher = accountSwitcherItems(store, ACCOUNT, () => {}, { x: 0, y: 0 }).find((i) => i.avatar?.jid === OTHER)!;
        expect((switcher.context ?? []).map((i) => i.label)).not.toContain('Account settings');
        store.ui.open('preferences', { section: 'accounts' });
        const settings = await sheet<Lit>(overlays, 'aim-preferences');
        const row = await vi.waitFor(async () => {
            await settings.updateComplete;
            const r = settings.shadowRoot!.querySelector<HTMLButtonElement>(`.card.accounts .account-row[data-acc="${OTHER}"]`);
            expect(r).toBeTruthy();
            return r!;
        }, WAIT);
        row.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'account', props: { acc: OTHER } });
        expect(store.state.activeAccount).toBe(ACCOUNT);
        const page = await sheet<Lit>(overlays, 'aim-account-page');
        expect(page.shadowRoot!.querySelector('aim-sheet')!.getAttribute('heading')).toBeTruthy();
        expect(page.shadowRoot!.querySelector('.account-jid')!.textContent).toBe(OTHER);
        expect((page.shadowRoot!.querySelector('aim-account-fields') as HTMLElement & { acc: string }).acc).toBe(OTHER);
        await backend.stop();
    });

    it("is not My profile's More: Connection info and no Account settings", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        const { ci, root } = await profile(overlays);
        await ci.updateComplete;
        const menu = vi.spyOn(store.ui, 'menu');
        root.querySelector<HTMLButtonElement>('.tile.more')!.click();
        const items = menu.mock.calls.at(-1)![0].items.filter(Boolean) as Array<{ label: string; run: () => void }>;
        const labels = items.map((i) => i.label);
        expect(labels).toContain('Connection info');
        expect(labels).not.toContain('Account settings');
        await backend.stop();
    });

    it("draws the account's page: its address, the Account card, then its push slotted in, then blocked contacts", async () => {
        const { backend, store, overlays } = await opened();
        const { prefs, fields } = await own(store, overlays);
        const root = prefs.shadowRoot!;
        expect(root.querySelector('.account-jid')!.textContent).toBe(ACCOUNT);
        const push = root.querySelector('aim-account-fields > aim-account-push');
        expect(push).not.toBeNull();
        // The slot sits right after the Account card and its server password (#94), ahead of Blocked contacts.
        const order = [...fields.querySelector('.settings')!.children].map((c) => (c.tagName === 'SLOT' ? 'slot' : c.getAttribute('aria-label')));
        expect(order.slice(0, 4)).toEqual(['Account', 'Password on the server', 'slot', 'Blocked contacts']);
        await backend.stop();
    });

    it('closes when its account is removed', async () => {
        const { backend, store, overlays } = await opened();
        const { fields: root } = await own(store, overlays);
        root.querySelector<HTMLButtonElement>('.remove-account')!.click();
        await vi.waitFor(() => expect(store.ui.state.dialog).toBeTruthy(), WAIT);
        const d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(true);
        await vi.waitFor(() => expect(store.ui.state.sheets.map((s) => s.kind)).not.toContain('account'), WAIT);
        await backend.stop();
    });
});

describe('My profile and the account page', () => {
    it('loads the account, and saves a changed name from My profile\'s pencil, the page staying up', async () => {
        const { backend, store, overlays } = await opened();
        const { fields } = await own(store, overlays);
        expect(fields.querySelector<HTMLInputElement>('#password')!.value).toBe('hunter2');
        // Nothing edited: no Save.
        expect(fields.querySelector('.save')).toBeNull();
        store.ui.closeAll();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        const { ci, root } = await profile(overlays);
        await vi.waitFor(async () => {
            await ci.updateComplete;
            expect(root.querySelector('.nick-text')?.textContent).toBe('ann');
        }, WAIT);
        expect(root.querySelector('.fact.address .jid')?.textContent?.trim()).toBe(ACCOUNT);

        root.querySelector<HTMLButtonElement>('.pencil')!.click();
        await ci.updateComplete;
        const nick = root.querySelector<HTMLInputElement>('#nick')!;
        nick.value = 'Ann the Duck';
        nick.dispatchEvent(new Event('input'));
        nick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await ci.updateComplete;
        expect(root.querySelector('.own-name .caption')?.textContent).toBe('Saving');
        await vi.waitFor(async () => {
            await ci.updateComplete;
            expect(root.querySelector('#nick')).toBeNull();
        }, WAIT);
        expect(store.ui.state.sheets).toHaveLength(1);
        await expect(store.api.nickGet(ACCOUNT, ACCOUNT)).resolves.toBe('Ann the Duck');
        await backend.stop();
    });

    it('says a changed credential waits for the next connect, and saves it', async () => {
        const { backend, store, overlays } = await opened();
        const { el, fields: root } = await own(store, overlays);
        expect(root.querySelector('.next-connect')).toBeFalsy();
        // The URL sits under the Advanced fold, closed for an account without one.
        expect(root.querySelector('#websocket-url')).toBeNull();
        root.querySelector<HTMLButtonElement>('#advanced')!.click();
        await el.updateComplete;
        const url = root.querySelector<HTMLInputElement>('#websocket-url')!;
        url.value = 'wss://another.im/ws';
        url.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(root.querySelector('.next-connect')?.textContent).toContain('next time this account connects');
        root.querySelector<HTMLButtonElement>('.save')!.click();
        await vi.waitFor(async () => expect((await store.api.accountGet(ACCOUNT)).websocket_url).toBe('wss://another.im/ws'), WAIT);
        await backend.stop();
    });

    it('drops the edits on Cancel', async () => {
        const { backend, store, overlays } = await opened();
        const { el, fields: root } = await own(store, overlays);
        const host = root.querySelector<HTMLInputElement>('#host')!;
        host.value = 'xmpp.another.im';
        host.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.cancel')!.click();
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('#host')!.value).toBe('');
        expect(root.querySelector('.save')).toBeNull();
        await backend.stop();
    });

    it('saves the custom server: host, port and direct TLS reach the account row', async () => {
        const { backend, store, overlays } = await opened();
        const { el, fields: root } = await own(store, overlays);
        const host = root.querySelector<HTMLInputElement>('#host')!;
        host.value = 'xmpp.another.im';
        host.dispatchEvent(new Event('input'));
        const tls = root.querySelector<HTMLSelectElement>('#tls')!;
        tls.value = 'direct';
        tls.dispatchEvent(new Event('change'));
        await el.updateComplete;
        // The port's placeholder follows the mode: direct TLS is 5223 by convention.
        expect(root.querySelector<HTMLInputElement>('#port')!.placeholder).toBe('5223');
        expect(root.querySelector('.next-connect')).toBeTruthy();
        root.querySelector<HTMLButtonElement>('.save')!.click();
        await vi.waitFor(async () => {
            const info = await store.api.accountGet(ACCOUNT);
            expect([info.host, info.port, info.tls]).toEqual(['xmpp.another.im', null, 'direct']);
        }, WAIT);
        await backend.stop();
    });

    it('links a device: the button asks the backend and the code shows as a QR with its text', async () => {
        const { backend, store, overlays } = await opened();
        const { el, fields: root } = await own(store, overlays);
        expect(root.querySelector('aim-qr-code')).toBeNull();
        root.querySelector<HTMLButtonElement>('.make-link')!.click();
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.make-link')!.disabled).toBe(true);
        const qr = await vi.waitFor(async () => {
            await el.updateComplete;
            const q = root.querySelector<AimQrCode>('aim-qr-code');
            expect(q).not.toBeNull();
            return q!;
        }, WAIT);
        const uri = root.querySelector<HTMLInputElement>('#link-device-uri')!.value;
        expect(qr.value).toBe(uri);
        expect(deviceLoginFromUri(uri)).toMatchObject({ jid: ACCOUNT, mech: 'HT-SHA-256-NONE' });
        await qr.updateComplete;
        expect(qr.shadowRoot!.querySelector('path')!.getAttribute('d')).toMatch(/^M\d+,\d+h1v1h-1z/);
        expect(root.querySelector('.link-note')?.textContent).toContain('within five minutes');
        expect(root.querySelector('.link-error')).toBeNull();
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.copy-link')!.click();
        expect(copy).toHaveBeenCalledWith(uri, 'Link copied');

        // The code is dropped from view with the page: reopening starts over.
        store.ui.close();
        await vi.waitFor(async () => {
            await overlays.updateComplete;
            expect(overlays.shadowRoot!.querySelector('aim-account-page')).toBeNull();
        }, WAIT);
        const again = await own(store, overlays);
        expect(again.fields.querySelector('aim-qr-code')).toBeNull();
        expect(again.fields.querySelector('.make-link')).not.toBeNull();
        await backend.stop();
    });

    it("shows the server's refusal to link inline, in its own words", async () => {
        const { backend, store, overlays } = await opened({ fastTokens: false });
        const { el, fields: root } = await own(store, overlays);
        root.querySelector<HTMLButtonElement>('.make-link')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.link-error')).not.toBeNull();
        }, WAIT);
        expect(root.querySelector('aim-qr-code')).toBeNull();
        expect(root.querySelector('.link-error')?.textContent).toBe(
            'the server offers no FAST token for HT-SHA-256-NONE (XEP-0484); the device cannot be linked this way',
        );
        expect(root.querySelector<HTMLButtonElement>('.make-link')!.disabled).toBe(false);
        await backend.stop();
    });

    it("opens the account's own trust list from the Encryption tile, where My OMEMO keys was", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        const { root } = await profile(overlays);
        root.querySelector<HTMLButtonElement>('.tile.encryption')!.click();
        const info = await vi.waitFor(async () => {
            const i = await sheet<HTMLElement>(overlays, 'aim-encryption-info');
            expect(i?.shadowRoot!.querySelector('aim-trust-list.ours')).toBeTruthy();
            return i;
        }, WAIT);
        const list = info.shadowRoot!.querySelector('aim-trust-list.ours') as HTMLElement & { own: boolean; jid: string; removable: boolean };
        expect(list.own).toBe(true);
        expect(list.removable).toBe(true);
        expect(list.jid).toBe(ACCOUNT);
        expect(info.shadowRoot!.querySelector('aim-trust-list.theirs, .card.status')).toBeNull();
        await backend.stop();
    });

    it("carries the picture in My profile's head, and the account cards on its page: account, blocked contacts, link a device, the danger zone", async () => {
        const { backend, store, overlays } = await opened();
        const accounts = accountsState(store);
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await vi.waitFor(() => expect(accounts.known(ACCOUNT)).toBe(true), WAIT);
        const { root: ci } = await profile(overlays);
        expect(ci.querySelector('.head .picture .tap')).not.toBeNull();
        expect(ci.querySelector('aim-account-fields')).toBeNull();
        store.ui.closeAll();
        const { el, fields: root } = await own(store, overlays);
        // No Certificates card with none accepted (the review of 2026-10-27).
        expect([...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'))).toEqual([
            'Account',
            'Password on the server',
            'Blocked contacts',
            'Link a device',
            'Danger zone',
        ]);
        // Blocked contacts is this account's list, opened for it, its card
        // with no heading of its own.
        expect(root.querySelector('.card.blocked > header')).toBeNull();
        const open = vi.spyOn(store.ui, 'open');
        root.querySelector<HTMLButtonElement>('.blocked-contacts')!.click();
        expect(open).toHaveBeenLastCalledWith('blocked-contacts', { acc: ACCOUNT });
        open.mockRestore();
        store.ui.closeKind('blocked-contacts');

        // Disable from the danger zone, then Enable is offered.
        const toggle = () => root.querySelector<HTMLButtonElement>('.toggle-enabled')!;
        expect(toggle().textContent).toContain('Disable account');
        toggle().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(toggle().textContent).toContain('Enable account');
        }, WAIT);
        expect(accountsState(store).enabled(ACCOUNT)).toBe(false);

        // Remove asks first, then drops the account and closes the page.
        const removed: string[] = [];
        backend.on('account', 'Removed', (a) => removed.push(String(a.acc)));
        root.querySelector<HTMLButtonElement>('.remove-account')!.click();
        await vi.waitFor(() => expect(store.ui.state.dialog).toBeTruthy(), WAIT);
        const d = store.ui.state.dialog!;
        expect(d.type === 'confirm' && d.text).toContain('This deletes its local cache on this device.');
        if (d.type === 'confirm') d.resolve(true);
        await vi.waitFor(() => expect(removed).toEqual([ACCOUNT]), WAIT);
        await backend.stop();
    });
});
