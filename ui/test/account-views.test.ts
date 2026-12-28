// @vitest-environment happy-dom
import { blocking } from '../src/state/blocking.js';
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { deleteAccount } from '../src/views/account-fields.js';
import { deviceLoginFromUri } from '../src/protocol/xmpp-uri.js';
import type { AimQrCode } from '../src/views/qr-code.js';
import { viewMenuItems } from '../src/views/account-menu.js';
import { accountMenuItems, accountRowItems } from '../src/views/account-menu.js';
import '../src/views/drawer.js';
import { contribute } from '../src/views/menus.js';
import { xmlConsoleDock } from '../src/state/xml-console-dock.js';
import { chatActions } from '../src/state/chat-actions.js';
import '../src/views/features.js';
import '../src/views/contact-info.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';
import { workspaces } from '../src/state/workspaces.js';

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

/**
 * The account's page, opened as a user does, from its row in Settings, Accounts: a page under Accounts in the
 * Settings sheet itself, with its settings cards and its push. `prefs` is that sheet's element.
 */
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
    // In place: no sheet of its own over Settings.
    expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
    const prefs = settings;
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

describe('the drawer (the user, 2026-11-23; two-line head and row menus 2026-11-29)', () => {
    it('is Set status to Service discovery, a line, XML console and Settings; all greyed but Settings without an account', async () => {
        const { backend, store } = await opened();
        await vi.waitFor(() => expect(accountsState(store).known(ACCOUNT)).toBe(true), WAIT);
        const items = accountMenuItems(store, ACCOUNT);
        const labels = items.map((i) => i.label);
        // Invite new contact, My keys and Connection info since 2026-12-14 (the owner: out of My profile's More).
        expect(labels).toEqual(['Set status…', 'My profile', 'Saved messages', 'Calls', 'Contacts', 'Bookmarks', 'Stickers', 'Invite new contact', 'My keys', 'Service discovery', 'Connection info', 'XML console', 'Settings']);
        expect(items.filter((i) => i.separator).map((i) => i.label)).toEqual(['XML console']);
        expect(items.map((i) => i.icon)).toEqual(['edit', 'person', 'bookmark', 'call', 'group', 'forum', 'sticker', 'personAdd', 'key', 'search', 'globe', 'code', 'settings']);
        // The three new ones open their pages.
        const go = (label: string) => items.find((i) => i.label === label)!.run();
        go('Invite new contact');
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'invite', props: { acc: ACCOUNT } });
        go('My keys');
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACCOUNT, jid: ACCOUNT } });
        go('Connection info');
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'server-info', props: { acc: ACCOUNT } });
        // No Account ›, no Log out a press away (the user, 2026-11-29).
        expect(items.some((i) => i.submenu || i.danger)).toBe(false);
        const pick = (label: string) => items.find((i) => i.label === label)!.run();
        pick('Set status…');
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'presence', props: { acc: ACCOUNT } });
        pick('My profile');
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACCOUNT, jid: ACCOUNT } });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        pick('Saved messages');
        expect(open).toHaveBeenCalledWith(ACCOUNT, ACCOUNT);
        open.mockRestore();
        const show = vi.spyOn(store.ui, 'show');
        pick('Calls');
        expect(show).toHaveBeenLastCalledWith('calls', { acc: ACCOUNT });
        pick('Contacts');
        expect(show).toHaveBeenLastCalledWith('contacts', { acc: ACCOUNT });
        pick('Bookmarks');
        expect(show).toHaveBeenLastCalledWith('contacts', { acc: ACCOUNT, only: 'rooms' });
        pick('Service discovery');
        expect(show).toHaveBeenLastCalledWith('disco', { acc: ACCOUNT, jid: 'another.im' });
        show.mockRestore();
        pick('Stickers');
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'sticker-packs', props: { acc: ACCOUNT, tab: 'all' } });
        pick('Settings');
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'preferences' });
        expect(accountMenuItems(store, '').filter((i) => !i.disabled).map((i) => i.label)).toEqual(['Settings']);
        // A workspace of several accounts, none picked: what needs an identity waits.
        const waiting = accountMenuItems(store, ACCOUNT, { pick: true });
        expect(waiting.filter((i) => i.disabled).map((i) => i.label)).toEqual(['Set status…', 'My profile', 'Saved messages', 'Calls', 'Invite new contact', 'My keys']);
        await backend.stop();
    });

    it("has each account's own menu: Disconnect (Connect while that lasts), Edit account, a line, Add an account…; the XML console toggles its dock and says Recording", async () => {
        const { backend, store } = await opened();
        await vi.waitFor(() => expect(accountsState(store).connState(ACCOUNT)).toBe('connected'), WAIT);
        const accounts = accountsState(store);
        const add = vi.fn();
        const row = () => accountRowItems(store, ACCOUNT, { addAccount: add });
        expect(row().map((i) => i.label)).toEqual(['Disconnect', 'Edit account', 'Add an account…']);
        expect(row().map((i) => i.icon)).toEqual(['cloudOff', 'tune', 'add']);
        expect(row().filter((i) => i.separator).map((i) => i.label)).toEqual(['Add an account…']);
        expect(accountRowItems(store, ACCOUNT).map((i) => i.label)).toEqual(['Disconnect', 'Edit account']);
        const off = vi.spyOn(accounts, 'disconnect');
        row().find((i) => i.label === 'Disconnect')!.run();
        expect(off).toHaveBeenCalledWith(ACCOUNT);
        off.mockRestore();
        const was = vi.spyOn(accounts, 'disconnected').mockReturnValue(true);
        const back = vi.spyOn(accounts, 'reconnect').mockResolvedValue(true);
        expect(row().map((i) => i.label)).not.toContain('Disconnect');
        row().find((i) => i.label === 'Connect')!.run();
        expect(back).toHaveBeenCalledWith(ACCOUNT);
        was.mockRestore();
        back.mockRestore();
        row().find((i) => i.label === 'Edit account')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'account', props: { acc: ACCOUNT } });
        row().find((i) => i.label === 'Add an account…')!.run();
        expect(add).toHaveBeenCalledOnce();
        const dock = xmlConsoleDock(store);
        const toggle = vi.spyOn(dock, 'toggle').mockImplementation(() => undefined);
        accountMenuItems(store, ACCOUNT).find((i) => i.label === 'XML console')!.run();
        expect(toggle).toHaveBeenCalledWith(ACCOUNT);
        toggle.mockRestore();
        vi.spyOn(dock, 'recording', 'get').mockReturnValue(true);
        vi.spyOn(dock, 'acc', 'get').mockReturnValue(ACCOUNT);
        expect(accountMenuItems(store, ACCOUNT).find((i) => i.label === 'XML console')).toMatchObject({ subtitle: 'Recording' });
        vi.restoreAllMocks();
        await backend.stop();
    });

    it('ends the view menu with the windows: a line, New workspace while Workspaces is on and the rail away, the app\'s items (Install app)', async () => {
        const { backend, store } = await opened();
        expect(viewMenuItems(store).map((i) => i.label)).toEqual(['Show groups', 'Show search bar', 'Sort by name', 'App item (test)']);
        await workspaces(store).setEnabled(true);
        const items = viewMenuItems(store);
        expect(items.map((i) => i.label)).toEqual(['Show groups', 'Show search bar', 'Sort by name', 'New docked window', 'App item (test)']);
        expect(items.filter((i) => i.separator).map((i) => i.label)).toEqual(['New docked window']);
        // The app's contribution keeps its switch.
        expect(items.at(-1)).toMatchObject({ toggle: true, checked: false });
        items.find((i) => i.label === 'New docked window')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'workspace-editor' });
        await backend.stop();
    });

    it('draws the identity on its head in two lines -- the picture opening the accounts as the name with ▾ does, the status in words -- the name listing the accounts, each with its ⋯, then Add an account; the foot the versions, opening Settings', async () => {
        const { backend, store, overlays } = await opened();
        await vi.waitFor(() => expect(accountsState(store).connState(ACCOUNT)).toBe('connected'), WAIT);
        store.ui.open('drawer');
        const drawer = await sheet<Lit>(overlays, 'aim-drawer');
        const root = drawer.shadowRoot!;
        expect(root.querySelector('.head .names strong')!.textContent).toBe('ann');
        // No address, no Set status…: the show in words while no status is set.
        expect(root.querySelector('.head .jid')).toBeNull();
        expect(root.querySelector('.head .names .line')!.textContent!.trim()).toBe('Online');
        expect(root.querySelector('.head .names .chev svg')).not.toBeNull();
        expect(root.querySelector('.head .face .dot.dot--good')).not.toBeNull();
        expect(root.querySelector('.accounts')).toBeNull();
        root.querySelector<HTMLButtonElement>('.head .names')!.click();
        await drawer.updateComplete;
        expect(root.querySelector('.head .names')!.getAttribute('aria-expanded')).toBe('true');
        expect([...root.querySelectorAll<HTMLElement>('.accounts .acc')].map((b) => b.dataset.acc)).toEqual([ACCOUNT]);
        // The row's ⋯: its own menu, the ⋯ marked while it is open.
        root.querySelector<HTMLButtonElement>('.acc-line .more')!.click();
        await drawer.updateComplete;
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Disconnect', 'Edit account', 'Add an account…']);
        expect(root.querySelector('.acc-line .more')!.getAttribute('aria-expanded')).toBe('true');
        store.ui.closeMenu();
        await drawer.updateComplete;
        expect(root.querySelector('.acc-line .more')!.getAttribute('aria-expanded')).toBe('false');
        let added = 0;
        overlays.addEventListener('add-account', () => added++);
        root.querySelector<HTMLButtonElement>('.add-account')!.click();
        expect(added).toBe(1);
        expect(store.ui.state.sheets.map((s) => s.kind)).not.toContain('drawer');
        store.ui.open('drawer');
        const again = await sheet<Lit>(overlays, 'aim-drawer');
        // The picture: the accounts open and shut, as the name and ▾; no My profile.
        const face = again.shadowRoot!.querySelector<HTMLButtonElement>('.head .face')!;
        expect(face.getAttribute('aria-expanded')).toBe('false');
        face.click();
        await again.updateComplete;
        expect(face.getAttribute('aria-expanded')).toBe('true');
        expect(again.shadowRoot!.querySelector('.head .names')!.getAttribute('aria-expanded')).toBe('true');
        expect(again.shadowRoot!.querySelector('.accounts')).not.toBeNull();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['drawer']);
        face.click();
        await again.updateComplete;
        expect(face.getAttribute('aria-expanded')).toBe('false');
        expect(again.shadowRoot!.querySelector('.accounts')).toBeNull();
        store.ui.close();
        store.ui.open('drawer');
        const third = await sheet<Lit>(overlays, 'aim-drawer');
        const foot = third.shadowRoot!.querySelector<HTMLButtonElement>('footer .about')!;
        expect(foot.textContent!.replace(/\s+/g, ' ')).toMatch(/another\.im \S+.*libtacky/);
        foot.click();
        // Settings on About, not on its first page (issue #253 K180).
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['preferences', { section: 'licenses' }]]);
        await backend.stop();
    });

    it('goes on Esc and on a press beside it', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('drawer');
        const drawer = await sheet<Lit>(overlays, 'aim-drawer');
        drawer.shadowRoot!.querySelector('nav')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
        expect(store.ui.state.sheets).toEqual([]);
        store.ui.open('drawer');
        const again = await sheet<Lit>(overlays, 'aim-drawer');
        again.shadowRoot!.querySelector<HTMLElement>('.scrim')!.click();
        expect(store.ui.state.sheets).toEqual([]);
        await backend.stop();
    });

    it("leaves Sort by name to the list title's menu, ticked while the list goes by name", async () => {
        const { backend, store } = await opened();
        const item = () => viewMenuItems(store).find((i) => i.label === 'Sort by name')!;
        const actions = chatActions(store);
        actions.setSort('activity');
        expect(item()).toMatchObject({ toggle: true, checked: false });
        item().run();
        expect(actions.sort).toBe('name');
        expect(item().checked).toBe(true);
        item().run();
        expect(actions.sort).toBe('activity');
        await backend.stop();
    });
});

describe("the account's tools and Disconnect (the account menu's until the drawer)", () => {
    it("has Blocked contacts, Link a device and Stickers in one card on the account's page; Service discovery and the XML console are the side menu's, not Settings'", async () => {
        const { backend, store, overlays } = await opened();
        const { prefs, fields } = await own(store, overlays);
        const tools = fields.querySelector('.card.tools')!;
        const titles = () => [...tools.querySelectorAll('.row .title')].map((x) => x.textContent!.trim());
        await vi.waitFor(() => expect(titles()).toEqual(['Blocked contacts', 'Link a device', 'Stickers']), WAIT);
        // Not on a server without XEP-0191, nor is the row found in the search there.
        vi.spyOn(store.api, 'blockingSupported').mockResolvedValue(false);
        await blocking(store).refresh(ACCOUNT);
        await vi.waitFor(() => expect(titles()).toEqual(['Link a device', 'Stickers']), WAIT);
        const search = async () => {
            (prefs as unknown as { query: string }).query = 'blocked';
            await prefs.updateComplete;
            const found = prefs.shadowRoot!.querySelector('.account-link--blocked');
            (prefs as unknown as { query: string }).query = '';
            await prefs.updateComplete;
            return !!found;
        };
        expect(await search()).toBe(false);
        vi.mocked(store.api.blockingSupported).mockRestore();
        await blocking(store).refresh(ACCOUNT);
        expect(await search()).toBe(true);
        tools.querySelector<HTMLButtonElement>('.stickers')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'sticker-packs', props: { acc: ACCOUNT, tab: 'all' } });
        store.ui.closeKind('sticker-packs');
        // Advanced settings has three sections and no tools (the owner, 2026-12-14); the side menu has both.
        const root = prefs.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.category[data-section="expert"]')!.click();
        await prefs.updateComplete;
        expect(root.querySelector('.tool-disco, .tool-xml, .adv-tools')).toBeNull();
        expect(!!root.querySelector('.settings > .card.experimental .custom-css-edit')).toBe(true);
        const labels = accountMenuItems(store, ACCOUNT).map((i) => i.label);
        expect(labels).toContain('Service discovery');
        expect(labels).toContain('XML console');
        await backend.stop();
    });

    it('has Disconnect while connected and Reconnect while disconnected, each doing its own; none while disabled', async () => {
        const { backend, store, overlays } = await opened();
        const state = accountsState(store);
        const { el, fields } = await own(store, overlays);
        await vi.waitFor(() => expect(state.connState(ACCOUNT)).toBe('connected'), WAIT);
        const row = () => fields.querySelector<HTMLButtonElement>('.card.danger .disconnect');
        const down = vi.spyOn(state, 'disconnect');
        expect(row()!.textContent).toContain('Disconnect');
        row()!.click();
        expect(down).toHaveBeenCalledWith(ACCOUNT);
        await vi.waitFor(() => expect(state.disconnected(ACCOUNT)).toBe(true), WAIT);
        expect(state.enabled(ACCOUNT)).toBe(true);
        await el.updateComplete;
        expect(row()!.textContent).toContain('Reconnect');
        const up = vi.spyOn(state, 'reconnect');
        row()!.click();
        expect(up).toHaveBeenCalledWith(ACCOUNT);
        await vi.waitFor(() => expect(state.disconnected(ACCOUNT)).toBe(false), WAIT);
        state.disable(ACCOUNT);
        await vi.waitFor(() => expect(state.enabled(ACCOUNT)).toBe(false), WAIT);
        await el.updateComplete;
        expect(row()).toBeNull();
        await backend.stop();
    });
});

describe('the account page', () => {
    it('is the first category of Settings again: Accounts lists every account, each opening its page under Accounts in Settings, with the way back to the list', async () => {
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
            await prefs.updateComplete;
            // A page under Accounts, in the Settings sheet itself.
            expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
            expect(root.querySelector('.card.accounts')).toBeNull();
            expect((root.querySelector('aim-account-fields') as HTMLElement & { acc: string }).acc).toBe(ACCOUNT);
            expect(root.querySelector<HTMLElement & { acc: string }>('aim-account-head')!.acc).toBe(ACCOUNT);
            let back: HTMLButtonElement;
            if (narrow) {
                // The phone's sheet: the account's name its heading, its back button named after the list.
                expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('ann');
                expect(root.querySelector('.crumb')).toBeNull();
                back = root.querySelector<HTMLButtonElement>('button.back')!;
                expect(back.title).toBe('Accounts');
            } else {
                expect(root.querySelector('h1.page-title')!.textContent).toBe('ann');
                back = root.querySelector<HTMLButtonElement>('button.crumb')!;
                expect(back.textContent!.trim()).toBe('Accounts');
            }
            back.click();
            await prefs.updateComplete;
            expect(root.querySelector('aim-account-fields')).toBeNull();
            expect(root.querySelector(`.card.accounts .account-row[data-acc="${ACCOUNT}"]`)).toBeTruthy();
            expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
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

    it("opens another account's page from its row in Settings, Accounts, without bringing it to the front", async () => {
        const { backend, store, overlays } = await opened();
        const OTHER = 'second@example.org';
        store.api.accountAdd({ acc: OTHER, password: 'pw' });
        await vi.waitFor(() => expect(store.state.accounts).toContain(OTHER), WAIT);
        store.ui.open('preferences', { section: 'accounts' });
        const settings = await sheet<Lit>(overlays, 'aim-preferences');
        const row = await vi.waitFor(async () => {
            await settings.updateComplete;
            const r = settings.shadowRoot!.querySelector<HTMLButtonElement>(`.card.accounts .account-row[data-acc="${OTHER}"]`);
            expect(r).toBeTruthy();
            return r!;
        }, WAIT);
        row.click();
        await settings.updateComplete;
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
        expect(store.state.activeAccount).toBe(ACCOUNT);
        const page = settings;
        expect(page.shadowRoot!.querySelector('button.crumb')!.textContent!.trim()).toBe('Accounts');
        expect(page.shadowRoot!.querySelector('h1.page-title')!.textContent).toBeTruthy();
        expect(page.shadowRoot!.querySelector<HTMLElement & { acc: string }>('aim-account-head')!.acc).toBe(OTHER);
        expect((page.shadowRoot!.querySelector('aim-account-fields') as HTMLElement & { acc: string }).acc).toBe(OTHER);
        await backend.stop();
    });

    it("is not My profile's: three tiles and no More, Connection info in the side menu", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        const { ci, root } = await profile(overlays);
        await ci.updateComplete;
        expect([...root.querySelectorAll('.tile')].map((x) => x.textContent!.trim())).toEqual(['Saved messages', 'My keys', 'Link new device']);
        expect(root.querySelector('.tile.more')).toBeNull();
        const labels = accountMenuItems(store, ACCOUNT).map((i) => i.label);
        expect(labels).toContain('Connection info');
        expect(labels).not.toContain('Account settings');
        await backend.stop();
    });

    it("draws the account's page: its address, the Account card, then its push slotted in, then blocked contacts", async () => {
        const { backend, store, overlays } = await opened();
        const { prefs, fields } = await own(store, overlays);
        const root = prefs.shadowRoot!;
        expect(root.querySelector<HTMLElement & { acc: string }>('aim-account-head')!.acc).toBe(ACCOUNT);
        const push = root.querySelector('aim-account-fields > aim-account-push');
        expect(push).not.toBeNull();
        // The slot sits right after the Account card and its server password (#94), ahead of Blocked contacts.
        const order = [...fields.querySelector('.settings')!.children].map((c) => (c.tagName === 'SLOT' ? 'slot' : c.getAttribute('aria-label')));
        expect(order.slice(0, 4)).toEqual(['Account', 'Password on the server', 'slot', 'Tools']);
        await backend.stop();
    });

    it('closes back to the list of accounts when its account is removed', async () => {
        const { backend, store, overlays } = await opened();
        const { prefs, fields: root } = await own(store, overlays);
        root.querySelector<HTMLButtonElement>('.remove-account')!.click();
        await vi.waitFor(() => expect(store.ui.state.dialog).toBeTruthy(), WAIT);
        const d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(true);
        await vi.waitFor(async () => {
            await prefs.updateComplete;
            expect(prefs.shadowRoot!.querySelector('aim-account-fields, .account-jid, .crumb')).toBeNull();
            expect(prefs.shadowRoot!.querySelector('.card.accounts')).toBeTruthy();
            // The list follows the accounts once the removal is told.
            expect(prefs.shadowRoot!.querySelector(`.account-row[data-acc="${ACCOUNT}"]`)).toBeNull();
        }, WAIT);
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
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
            expect(overlays.shadowRoot!.querySelector('aim-preferences')).toBeNull();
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

    it("opens the account's own trust list from the Encryption tile, where My keys was", async () => {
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

    it("carries the picture in My profile's head, and the account cards on its page: account, blocked contacts, link a device, tools, the danger zone", async () => {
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
        // Encrypted history is Settings' Per-account page's now (PR #178).
        await el.updateComplete;
        expect(root.querySelector('.card.history-sync')).toBeNull();
        expect([...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'))).toEqual([
            'Account',
            'Password on the server',
            'Tools',
            'Danger zone',
        ]);
        // Blocked contacts is this account's list, opened for it, its card
        // with no heading of its own.
        expect(root.querySelector('.card.blocked > header')).toBeNull();
        const open = vi.spyOn(store.ui, 'open');
        await vi.waitFor(() => expect(root.querySelector('.blocked-contacts')).not.toBeNull(), WAIT);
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
        expect(d.type === 'confirm' && d.text).toContain('Its messages and keys are deleted here.');
        if (d.type === 'confirm') d.resolve(true);
        await vi.waitFor(() => expect(removed).toEqual([ACCOUNT]), WAIT);
        await backend.stop();
    });
});

describe("the account page's head and Delete account (the user, 2026-11-29)", () => {
    it('heads the page as My profile does: the picture, the name renamed in place, the address, the state; My profile and Connection info under it', async () => {
        const { backend, store, overlays } = await opened();
        const { prefs } = await own(store, overlays);
        const head = prefs.shadowRoot!.querySelector('aim-account-head') as Lit;
        await head.updateComplete;
        const root = head.shadowRoot!;
        expect(root.querySelector('.picture .tap aim-avatar')).not.toBeNull();
        expect(root.querySelector('.line.jid')!.textContent).toBe(ACCOUNT);
        expect(root.querySelector('.head .rename .name-text')).not.toBeNull();
        const open = vi.spyOn(store.ui, 'open');
        root.querySelector<HTMLButtonElement>('.tile.my-profile')!.click();
        expect(open).toHaveBeenLastCalledWith('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        root.querySelector<HTMLButtonElement>('.tile.connection-info')!.click();
        expect(open).toHaveBeenLastCalledWith('server-info', { acc: ACCOUNT });
        await backend.stop();
    });

    it('deletes the account at the server only once the phrase is typed, then here; a refusal keeps it with the server\'s words; offline, a word', async () => {
        const { backend, store, overlays } = await opened();
        const { fields } = await own(store, overlays);
        const accounts = accountsState(store);
        await vi.waitFor(() => expect(accounts.connState(ACCOUNT)).toBe('connected'), WAIT);
        const unregister = vi.spyOn(store.api.wire.account, 'unregister');
        const del = () => fields.querySelector<HTMLButtonElement>('.delete-account')!.click();
        del();
        await vi.waitFor(() => expect(store.ui.state.dialog).toBeTruthy(), WAIT);
        let d = store.ui.state.dialog!;
        expect(d).toMatchObject({ type: 'confirm', title: 'Delete account?', typePhrase: 'Yes, I want this. Yes, despite everything.', confirm: 'Delete account', danger: true });
        if (d.type === 'confirm') d.resolve(false);
        await new Promise((r) => setTimeout(r, 20));
        expect(unregister).not.toHaveBeenCalled();
        // Refused: kept, enabled again, the server's words.
        const toast = vi.spyOn(store.ui, 'toast');
        unregister.mockRejectedValueOnce(new Error('not-allowed: Removing accounts is not allowed here'));
        expect(await (async () => {
            const going = deleteAccount(store, ACCOUNT);
            await vi.waitFor(() => expect(store.ui.state.dialog).toBeTruthy(), WAIT);
            const q = store.ui.state.dialog!;
            if (q.type === 'confirm') q.resolve(true);
            return going;
        })()).toBe(false);
        expect(toast).toHaveBeenLastCalledWith('The server did not delete the account: Not allowed (Removing accounts is not allowed here)');
        expect(accounts.listed(store.state.accounts)).toContain(ACCOUNT);
        // Granted: gone at the server, then here.
        await vi.waitFor(() => expect(accounts.connState(ACCOUNT)).toBe('connected'), WAIT);
        const removed: string[] = [];
        backend.on('account', 'Removed', (a) => removed.push(String(a.acc)));
        del();
        await vi.waitFor(() => expect(store.ui.state.dialog).toBeTruthy(), WAIT);
        d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(true);
        await vi.waitFor(() => expect(removed).toEqual([ACCOUNT]), WAIT);
        expect(unregister).toHaveBeenLastCalledWith({ acc: ACCOUNT });
        await backend.stop();
    });
});

// Issue #253 K7: Privacy's "Who sees my profile" opened My profile at its top, the setting out of sight below.
describe("the account page's Who sees my profile", () => {
    it('opens My profile with the setting brought into view once drawn', async () => {
        const { backend, store, overlays } = await opened();
        const { prefs } = await own(store, overlays);
        const scrolled: Element[] = [];
        const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
            scrolled.push(this);
        });
        prefs.shadowRoot!.querySelector<HTMLButtonElement>('.peracc-profile')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACCOUNT, jid: ACCOUNT } });
        const { ci, root } = await profile(overlays);
        await vi.waitFor(async () => {
            await ci.updateComplete;
            expect(scrolled).toContain(root.querySelector('.profile-visibility'));
        }, WAIT);
        // Once: a later draw leaves the scroll where the user takes it.
        const n = scrolled.length;
        (ci as unknown as { requestUpdate(): void }).requestUpdate();
        await ci.updateComplete;
        expect(scrolled).toHaveLength(n);
        spy.mockRestore();
        await backend.stop();
    });
});
