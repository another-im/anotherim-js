// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountMenuItems } from '../src/views/account-menu.js';
import '../src/views/drawer.js';
import { viewMenuItems } from '../src/views/account-menu.js';
import { chatlistView } from '../src/state/chatlist-view.js';
import { tags } from '../src/state/tags.js';
import { workspaces } from '../src/state/workspaces.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { gateways } from '../src/state/gateways.js';
import { Store } from '../src/state/store.js';
import { CLEAN_PHOTO_METADATA, FILE_DIRECT_FALLBACK, FILE_NEVER_PLAIN, LEGACY_FILE_METADATA, Preferences, cleansPhotos, directFallback, legacyFileMetadata, neverPlainFiles } from '../src/state/preferences.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { RETRACT_HINT } from '../src/state/retract-hint.js';
import { currentTheme, followsSystem, followSystem, forgetTheme, systemTheme } from '../src/state/theme.js';
import { clearWallpaperImage, setWallpaperKind, wallpaperImage, wallpaperKind } from '../src/state/wallpaper.js';
import { chooseScale, currentScale } from '../src/state/scale.js';
import { LANGUAGE_KEY } from '../src/i18n/index.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { clampListWidth } from '../src/views/pane-divider.js';
import { fakeBackend } from './fake-transport.js';
import { SECTION_ALIASES, browserWord, buildKindOf, buildTargetOf, commitOf, deviceKeyStatus, libraryParts, packageWord, runtimeLines, sectionId, tackyParts, targetWords, versionFoot, versionFootCopy, versionFootLines } from '../src/views/preferences.js';
import { MOCK_PROTOCOLS } from '../src/protocol/mock/preferences.js';
import { callDevices } from '../src/state/call-devices.js';
import { pushOf } from '../src/views/notifications-sheet.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { WAIT } from './timing.js';
import { mockTrayShell, useTrayShell } from '../src/state/tray.js';
import { xdcSwitch } from '../src/state/webxdc-switch.js';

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

/** The element a sheet kind drew, rendered. */
async function sheet<T extends HTMLElement>(overlays: AimOverlays, tag: string): Promise<T> {
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector(tag) as T & { updateComplete: Promise<unknown> };
    await el.updateComplete;
    return el;
}

/**
 * Until the mock has answered everything asked of it, seen so on a few looks
 * in a row: what the page reads as it opens (the preferences, the storage
 * status, the account's own settings) is in. In place of a 20-30 ms sleep,
 * which a loaded machine outran.
 */
async function quiet(store: Store) {
    let calm = 0;
    await vi.waitFor(() => {
        calm = store.backend.pendingCount === 0 ? calm + 1 : 0;
        if (calm < 3) throw new Error('the backend is still answering');
    }, WAIT);
}

/**
 * A phone-width window, where the sheet is the list of categories with Back
 * on each page; happy-dom's window is 1024px wide, which is the dialog.
 */
function narrowWindow() {
    vi.stubGlobal('matchMedia', (q: string) => ({
        matches: q.includes('max-width'),
        media: q,
        addEventListener() {},
        removeEventListener() {},
    }));
}

afterEach(() => vi.unstubAllGlobals());

type Prefs = HTMLElement & { updateComplete: Promise<unknown> };

/** The rows `<aim-notification-settings>` draws into the page's own tree, a render later. */
async function late(el: Prefs) {
    await el.updateComplete;
    for (const e of el.shadowRoot!.querySelectorAll('aim-notification-settings')) await (e as unknown as { updateComplete?: Promise<unknown> }).updateComplete;
}

/**
 * The category page `id` in front: from the list, or from another page by way
 * of Back (twice from a page under a page, whose Back leads to the page above).
 */
async function go(el: Prefs, id: string) {
    const root = el.shadowRoot!;
    for (let i = 0; i < 2 && !root.querySelector('.category'); i++) {
        root.querySelector<HTMLButtonElement>('.back')?.click();
        await el.updateComplete;
    }
    root.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId(id)}"]`)!.click();
    await late(el);
}

/** Every folded card of the page in front opened. */
async function unfoldAll(el: Prefs) {
    for (const head of el.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.fold-head[aria-expanded="false"]')) head.click();
    await late(el);
}

/** Privacy's page of what each account keeps for itself, from the Privacy page in front. */
/** The account in front's page under Accounts, where its privacy is since 2026-12-14 (Privacy and security's per-account page before). */
async function perAccount(el: Prefs) {
    await go(el, 'accounts');
    await vi.waitFor(async () => {
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.card.accounts .account-row')!.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.card.account-privacy')).toBeTruthy();
    }, WAIT);
}

describe('the preferences sheet', () => {
    afterEach(() => forgetTheme());

    it('Auto-download stickers from mutual contacts is one switch, on by default; a stored everyone or anyone shows on and is written back as contacts at start', async () => {
        for (const stored of ['', 'everyone', 'anyone']) {
            const { backend, store, overlays } = await opened(stored ? { settings: { attachment_autofetch_stickers: stored } } : {});
            await quiet(store);
            // Written back before Settings opens (attachments.ts at start).
            expect(await store.api.settingGet('attachment_autofetch_stickers'), stored).toBe(stored ? 'contacts' : '');
            accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Settings')!.run();
            const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
            const root = el.shadowRoot!;
            // On Appearance and chats' Behaviour card since 2026-12-14 (Data and storage's Media card before).
            await go(el, 'appearance');
            const row = () => root.querySelector<HTMLButtonElement>('.card.behaviour .autofetch-stickers')!;
            expect(row().getAttribute('role')).toBe('switch');
            expect(row().getAttribute('aria-checked'), stored).toBe('true');
            // No choice of whose: no segmented control, no Everyone anywhere.
            expect(root.querySelector('[data-group="autofetch-stickers"], [data-value="everyone"], [data-value="anyone"]')).toBeNull();
            row().click();
            await vi.waitFor(async () => {
                await el.updateComplete;
                expect(row().getAttribute('aria-checked')).toBe('false');
                expect(await store.api.settingGet('attachment_autofetch_stickers')).toBe('never');
            }, WAIT);
            row().click();
            await vi.waitFor(async () => {
                await el.updateComplete;
                expect(row().getAttribute('aria-checked')).toBe('true');
                expect(await store.api.settingGet('attachment_autofetch_stickers')).toBe('contacts');
            }, WAIT);
            await backend.stop();
        }
    });

    it('opens from the app menu, and each option writes its setting at once', async () => {
        // An encrypted store: on a plaintext one Attachments encryption is held off.
        const { backend, store, overlays } = await opened({ storageStatus: 'unlocked' });
        await quiet(store);
        accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Settings')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'storage');
        // A segmented control for the short lists, a select for the log's six levels.
        const checked = (group: string) =>
            root.querySelector(`.seg[data-group="${group}"] [aria-checked="true"]`)?.getAttribute('data-value');
        // "Auto-download from contacts", one switch, on by default (the
        // user, 2026-10-27): off is `never` and no foreign hosts, on is
        // `contacts` and a contact's files from any server.
        const auto = () => root.querySelector<HTMLButtonElement>('.attachments .autofetch')!;
        expect(auto().getAttribute('role')).toBe('switch');
        expect(auto().getAttribute('aria-checked')).toBe('true');
        expect(root.querySelector('[data-group="autofetch"], .autofetch-foreign')).toBeNull();
        expect(checked('autofetch-max')).toBe('5242880');

        auto().click();
        root.querySelector<HTMLButtonElement>('[data-group="autofetch-max"] [data-value="0"]')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(auto().getAttribute('aria-checked')).toBe('false');
            expect(await store.api.settingGet('attachment_autofetch')).toBe('never');
            expect(await store.api.settingGet('attachment_autofetch_foreign')).toBe('0');
            expect(await store.api.settingGet('attachment_autofetch_max')).toBe('0');
        }, WAIT);
        auto().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(auto().getAttribute('aria-checked')).toBe('true');
            expect(await store.api.settingGet('attachment_autofetch')).toBe('contacts');
            expect(await store.api.settingGet('attachment_autofetch_foreign')).toBe('1');
        }, WAIT);

        // "Avatars beside messages" gave way to "Show profile styles" (2026-12-14), on Interface
        // before "Status dots" since 2026-12-17; Privacy only names it under "See also".
        await go(el, 'privacy');
        expect(root.querySelector('.profile-styles')).toBeNull();
        expect(root.querySelector('.see-also [data-to=".profile-styles"]')).not.toBeNull();
        await go(el, 'appearance');
        expect(root.querySelector('.chat-avatars')).toBeNull();
        const styles = () => root.querySelector<HTMLButtonElement>('.card.appearance .profile-styles')!;
        expect(styles().closest('.row')!.nextElementSibling!.querySelector('.status-dots')).not.toBeNull();
        expect(styles().getAttribute('role')).toBe('switch');
        expect(styles().getAttribute('aria-checked')).toBe('true');
        expect(styles().closest('.row')!.querySelector('.title')!.textContent!.trim()).toBe('Show profile styles');
        styles().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('profile_styles')).toBe('0');
            expect(styles().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        styles().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('profile_styles')).toBe('1');
        }, WAIT);

        // MEDIA.md §0.2 and §5.4: files sent directly in Data and storage's
        // folded Advanced card (2026-11-29; Expert settings' Experimental
        // card before), the received files' encryption (on) on Privacy and
        // security's Encryption card, strangers on the same page.
        await go(el, 'storage');
        const sw = (cls: string) => root.querySelector<HTMLButtonElement>(`.${cls}`)!;
        expect(root.querySelector('.decrypt-on-the-fly')).toBeNull();
        // On the Attachments card since 2026-12-14.
        expect(root.querySelector('.attachments .file-transfer-p2p')).not.toBeNull();
        await go(el, 'expert');
        await unfoldAll(el);
        expect(root.querySelector('.file-transfer-p2p')).toBeNull();
        // Apps from chats in a browser tab (this one): off until switched on, kept by this browser.
        const apps = () => root.querySelector<HTMLButtonElement>('.experimental .webxdc-on')!;
        expect(apps().getAttribute('aria-checked')).toBe('false');
        expect(apps().closest('.row')!.textContent).toContain('An app may learn your IP address and send data out.');
        apps().click();
        await el.updateComplete;
        expect([apps().getAttribute('aria-checked'), localStorage.getItem('aim.xdc.on')]).toEqual(['true', '1']);
        apps().click();
        // The desktop's page has no such switch.
        vi.stubGlobal('__TAURI_INTERNALS__', {});
        xdcSwitch.set(false);
        await el.updateComplete;
        expect(apps()).toBeNull();
        vi.unstubAllGlobals();
        xdcSwitch.set(false);
        await el.updateComplete;

        // Files go through the server unless direct transfer is chosen (the user, 2026-10-23).
        await go(el, 'storage');
        const p2p = () => root.querySelector<HTMLButtonElement>('.attachments .file-transfer-p2p')!;
        expect(p2p().getAttribute('role')).toBe('switch');
        expect(p2p().closest('.row')!.textContent).toContain('Send files directly');
        expect(p2p().closest('.row')!.textContent).toContain('Experimental; may expose your IP');
        expect(p2p().getAttribute('aria-checked')).toBe('false');
        p2p().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('file_transfer_p2p')).toBe('1');
            expect(p2p().getAttribute('aria-checked')).toBe('true');
        }, WAIT);

        // "Keep attachments decrypted on disk" read inverted (the user,
        // 2026-11-01): on by default, off writes `1`, on again `0`.
        await go(el, 'privacy');
        expect(root.querySelector('.keep-attachments-decrypted')).toBeNull();
        const enc = () => root.querySelector<HTMLButtonElement>('.database .attachments-encryption')!;
        expect(enc().getAttribute('role')).toBe('switch');
        expect(enc().getAttribute('aria-checked')).toBe('true');
        expect(enc().closest('.row')!.textContent).toContain('Encrypt received files on disk');
        enc().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('keep_attachments_decrypted')).toBe('1');
            expect(enc().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        enc().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('keep_attachments_decrypted')).toBe('0');
            expect(enc().getAttribute('aria-checked')).toBe('true');
        }, WAIT);

        // Link previews flip on the click, not only after leaving the page (#74).
        await go(el, 'privacy');
        await quiet(store);
        await el.updateComplete;
        expect(sw('link-previews').getAttribute('aria-checked')).toBe('true');
        sw('link-previews').click();
        await el.updateComplete;
        expect(sw('link-previews').getAttribute('aria-checked')).toBe('false');
        await vi.waitFor(async () => expect(await store.api.settingGet('link_previews')).toBe('never'), WAIT);
        // None of the account's privacy choices is here any more (libtacky issue #88).
        for (const cls of ['messages-from-strangers', 'contacts-first', 'send-chat-markers', 'room-markers-public', 'send-chat-states', 'send-idle']) expect(root.querySelector(`.${cls}`), cls).toBeNull();

        // The account's privacy choices, on its page: each written with -acc.
        await perAccount(el);
        const acc = store.state.activeAccount;
        const accGet = (key: string) => store.api.wire.setting.get<string>({ acc, key });
        expect(sw('messages-from-strangers').getAttribute('aria-checked')).toBe('false');
        sw('messages-from-strangers').click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await accGet('messages_from_strangers')).toBe('1');
            expect(sw('messages-from-strangers').getAttribute('aria-checked')).toBe('true');
        }, WAIT);
        // The installation's is left alone.
        expect(await store.api.settingGet('messages_from_strangers')).toBe('');

        // Read receipts in public rooms (libtacky's room_markers_public,
        // the user's ruling of 2026-11-18): off by default, under Read
        // receipts and a step in, as the row that depends on it.
        const pub = () => sw('room-markers-public');
        expect(pub().closest('.row')!.textContent).toContain('…in public rooms');
        expect(pub().getAttribute('aria-checked')).toBe('false');
        expect(pub().disabled).toBe(false);
        expect(sw('send-chat-markers').closest('.row')!.nextElementSibling).toBe(pub().closest('.child'));
        pub().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await accGet('room_markers_public')).toBe('1');
            expect(pub().getAttribute('aria-checked')).toBe('true');
        }, WAIT);

        // Read receipts and typing flip on the click, not only after leaving the page (#74).
        for (const [cls, key] of [
            ['send-chat-states', 'send_chat_states'],
            ['send-chat-markers', 'send_chat_markers'],
            ['send-idle', 'send_idle'],
        ] as const) {
            // Nothing else left to redraw the page: only the switch's own write.
            await quiet(store);
            await el.updateComplete;
            expect(sw(cls).getAttribute('aria-checked')).toBe('true');
            sw(cls).click();
            await el.updateComplete;
            expect(sw(cls).getAttribute('aria-checked')).toBe('false');
            await vi.waitFor(async () => expect(await accGet(key)).toBe('0'), WAIT);
        }
        // Read receipts off stops them in every room: the public-rooms switch is held off.
        expect(pub().disabled).toBe(true);
        expect(pub().getAttribute('aria-checked')).toBe('false');

        // The log level, in Advanced settings' folded Log card.
        await go(el, 'expert');
        // happy-dom's select.value does not follow the options' selectedness; the attribute does.
        expect(root.querySelector('select[data-group="log-level"] option[selected]')?.getAttribute('value')).toBe('warning');
        const level = root.querySelector<HTMLSelectElement>('select[data-group="log-level"]')!;
        level.value = 'debug';
        level.dispatchEvent(new Event('change'));
        await vi.waitFor(async () => {
            expect(await store.api.settingGet('log_level')).toBe('debug');
        }, WAIT);
        await backend.stop();
    });

    it('has no side panel row (custom CSS decides, --side-panel; 2026-12-14) and no room members row', async () => {
        const { store, overlays } = await opened();
        await quiet(store);
        accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Settings')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'appearance');
        expect(root.querySelector('[data-group="dialog-mode"]')).toBeNull();
        expect(root.querySelector('.switch.details-pane')).toBeNull();
        expect(root.querySelector('.switch.room-members')).toBeNull();
        // The custom property says it: overlay is the popups, beside the column, unset Auto.
        const { cssSidePanel } = await import('../src/state/dialogs.js');
        expect(cssSidePanel()).toBeNull();
        document.documentElement.style.setProperty('--side-panel', 'overlay');
        expect(cssSidePanel()).toBe('modal');
        document.documentElement.style.setProperty('--side-panel', 'beside');
        expect(cssSidePanel()).toBe('attached');
        document.documentElement.style.removeProperty('--side-panel');
    });

    it('offers Sending a message as one choice, Enter or Double Enter, Enter by default, on the Behaviour card', async () => {
        const { store, overlays } = await opened();
        await quiet(store);
        accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Settings')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        // The old Chats page is Appearance and chats.
        await go(el, 'chats');
        // A choice of two, not the switch it was (2026-11-29).
        expect(root.querySelector('.switch.double-enter')).toBeNull();
        const group = () => root.querySelector<HTMLElement>('.card.behaviour [data-group="enter-mode"]')!;
        const pick = (v: string) => group().querySelector<HTMLButtonElement>(`[data-value="${v}"]`)!;
        expect([...group().querySelectorAll('button')].map((b) => [b.dataset.value, b.textContent!.trim()])).toEqual([
            ['0', 'Enter'],
            ['1', 'Double Enter'],
        ]);
        expect(pick('0').getAttribute('aria-checked')).toBe('true');
        expect(pick('1').getAttribute('aria-checked')).toBe('false');
        // First on the Behaviour card: the sending items lead it (2026-12-14).
        const row = group().closest('.row')!;
        expect(row.previousElementSibling).toBeNull();
        expect(row.textContent).toContain('Sending a message');
        // A desktop's words: Enter sends and Shift+Enter adds a line.
        expect(row.textContent).toContain('Double Enter: the second one sends');
        pick('1').click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(pick('1').getAttribute('aria-checked')).toBe('true');
            expect(await store.api.settingGet('enter_mode')).toBe('1');
        }, WAIT);
        pick('0').click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(pick('0').getAttribute('aria-checked')).toBe('true');
            expect(await store.api.settingGet('enter_mode')).toBe('0');
        }, WAIT);
    });

    it('offers Workspaces on Appearance and chats\' Display card right after Avatars beside messages, off on a new installation, synced with the workspaces; not among the Messages rows, not in the list title\'s menu (the user, 2026-11-28)', async () => {
        const { store, overlays } = await opened();
        await quiet(store);
        accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Settings')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        // Behaviour is Appearance and chats now (2026-11-29): the switch is its Display card's, the Messages card has none.
        await go(el, 'behaviour');
        await el.updateComplete;
        expect(root.querySelector('.behaviour .switch.workspaces-on')).toBeNull();
        expect(root.querySelectorAll('.switch.workspaces-on')).toHaveLength(1);
        const sw = () => root.querySelector<HTMLButtonElement>('.card.appearance .switch.workspaces-on')!;
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().closest('.row')!.querySelector('.title')!.textContent!.trim()).toBe('Use workspaces');
            expect(sw().hasAttribute('disabled')).toBe(false);
            expect(sw().getAttribute('aria-checked')).toBe('false');
            expect(root.querySelector('.switch.auto-ws-rooms, .switch.auto-ws-accounts')).toBeNull();
        }, WAIT);
        const order = [...root.querySelectorAll('.card.appearance .switch')].map((x) => x.classList[1]);
        // Visual effects, Use system fonts (2026-12-14), then Workspaces; Show profile styles before Status dots (2026-12-17).
        expect(order.slice(order.indexOf('depth'), order.indexOf('depth') + 3)).toEqual(['depth', 'system-font', 'workspaces-on']);
        expect(order[order.indexOf('profile-styles') + 1]).toBe('status-dots');
        // Every switch in Interface has its one short line under the title (the owner, 2026-12-15).
        const bare = [...root.querySelectorAll('.card.appearance .switch')].filter((x) => !x.closest('.row')!.querySelector('.text .sub')?.textContent?.trim());
        expect(bare.map((x) => x.classList[1])).toEqual([]);
        expect(root.querySelector('.card.appearance .switch.system-font')!.closest('.row')!.querySelector('.title')!.textContent!.trim()).toBe('Use system fonts');
        // Interface opens with the accent and ends with the language (the owner, 2026-12-14).
        const rows = [...root.querySelector('.card.appearance')!.querySelectorAll(':scope .row, :scope .block')].filter((r) => !r.parentElement!.closest('.row, .block'));
        expect(rows[0].classList.contains('interface-accent')).toBe(true);
        expect(rows.at(-1)!.querySelector('.title')!.textContent!.trim()).toBe('Language');
        // Off: nothing of workspaces in the list title's menu, and nothing there turns them on.
        expect(viewMenuItems(store).some((i) => /docked window/i.test(i.label))).toBe(false);
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('true');
            expect(tags(store).enabled).toBe(true);
            expect(chatlistView(store).workspacesShown).toBe(true);
        }, WAIT);
        // On, with Chats alone (no rail yet): only New docked window, never a switch.
        expect(viewMenuItems(store).filter((i) => /docked window/i.test(i.label)).map((i) => [i.label, !!i.toggle])).toEqual([['New docked window', false]]);
    });

    it('offers Send while offline in Appearance and chats\' folded Advanced card, off by default, with one line saying what it does', async () => {
        const { store, overlays } = await opened();
        await quiet(store);
        accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Settings')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'chats');

        const sw = () => root.querySelector<HTMLButtonElement>('.card.behaviour .switch.send-offline')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        const row = sw().closest('.row')!;
        expect(row.querySelector('.title')!.textContent!.trim()).toBe('Send while offline');
        expect(row.querySelector('.sub')!.textContent!.trim()).toBe('Messages go once you are back online');
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('true');
            expect(await store.api.settingGet('send_offline')).toBe('1');
        }, WAIT);
    });

    it("offers Mentions by nickname in Appearance and chats' Behaviour card, under Messages, off by default, writing muc_legacy_mentions (libtacky#55, the user, 2026-11-28)", async () => {
        const { store, overlays } = await opened();
        await quiet(store);
        accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Settings')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'behaviour');

        const sw = () => root.querySelector<HTMLButtonElement>('.card.behaviour .switch.muc-legacy-mentions')!;
        // After Send while offline, under the fold's Messages label.
        const order = [...root.querySelectorAll('.card.behaviour .switch')].map((x) => x.classList[1]);
        expect(order[order.indexOf('send-offline') + 1]).toBe('muc-legacy-mentions');
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(sw().closest('.row')!.textContent).toContain('Mentions by nickname');
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('true');
            expect(await store.api.settingGet('muc_legacy_mentions')).toBe('1');
        }, WAIT);
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('muc_legacy_mentions')).toBe('0');
            expect(sw().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
    });

    it('hides what a browser has no use for: the log file, native loggers; and offers no media backend choice', async () => {
        narrowWindow();
        const { backend, store, overlays } = await opened();
        await quiet(store);
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const root = el.shadowRoot!;
        await go(el, 'expert');
        await unfoldAll(el);
        // Enable logging forced on in a browser, held, saying why; no file to open or send.
        const logSw = root.querySelector<HTMLButtonElement>('.switch.log-to-file')!;
        expect(logSw.getAttribute('aria-checked')).toBe('true');
        expect(logSw.disabled).toBe(true);
        expect(logSw.closest('.row')!.querySelector('.sub')!.textContent!.trim()).toBe('In a browser the log is its console');
        expect(root.querySelector('.log-file')).toBeFalsy();
        expect(root.querySelector('.logs select[data-group="log-level"]')).toBeTruthy();
        // No switch for WebRTC's own log anywhere: it follows the log level.
        expect(root.querySelector('.log-native')).toBeFalsy();
        // happy-dom has no RTCPeerConnection, so the mock says `native`.
        expect(store.state.mediaEngine).toBe('native');
        // Not a choice, and no Version card on Expert settings (2026-11-22).
        expect(root.querySelector('.version-info, .media-engine')).toBeNull();
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(root.querySelector('.version-lines, .media-fixed')).toBeNull();
        expect(root.querySelector('.media-running')).toBeFalsy();
        // The categories, in the list's order (the redesign of 2026-11-29),
        // each page its cards; a page's rarely used rows in a folded card,
        // Advanced, last on it; Advanced settings before the licences.
        expect([...root.querySelectorAll('.category .title')].map((c) => c.textContent?.trim())).toEqual([
            'Accounts',
            'Privacy and security',
            'Notifications and calls',
            'Appearance and chats',
            'Data and storage',
            // No System page in a browser tab, which has no tray: the language is Appearance's.
            'Advanced settings',
            'About',
        ]);
        // One flat list: no line between the groups of pages (the user, 2026-11-30).
        expect(root.querySelectorAll('.categories hr')).toHaveLength(0);
        const labels = () => [...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'));
        await go(el, 'notifications');
        // Notifications and calls: one card of the notices' own rows
        // (<aim-notification-settings>, drawn into this tree), the call
        // devices, then the folded Advanced; no Delivery card. A tab with
        // no push warns that messages may not arrive, here alone.
        // No Advanced fold since 2026-12-14: its rows are the Notifications card's.
        expect(labels()).toEqual(['Notifications', 'Calls']);
        expect(root.querySelector('.notices .row.delivery.delivery--warn')).not.toBeNull();
        expect(root.querySelector('.row.notifications')).toBeNull();
        await go(el, 'appearance');
        expect(labels()).toEqual(['Interface', 'Behaviour']);
        // The old Behaviour page is the same page.
        await go(el, 'behaviour');
        expect(labels()).toEqual(['Interface', 'Behaviour']);
        // The store's encryption is Privacy and security's, last before the per-account settings.
        await go(el, 'privacy');
        expect(labels()).toEqual(['What sites and servers see', 'Encryption']);
        // No Disk space card in a browser tab, which keeps no copies of sent files.
        await go(el, 'storage');
        expect(labels()).toEqual(['Attachments', 'Transfer and backup']);
        expect(root.querySelector('.category[data-section="system"]')).toBeNull();
        // Advanced settings' three sections, no folds (2026-12-14); no certificates
        // card anywhere in a browser tab, whose requests the browser checks alone.
        await go(el, 'expert');
        expect(labels()).toEqual(['Logs and debug', 'Experimental features']);
        // Custom CSS the last two rows of Experimental features (the owner, 2026-12-14).
        expect(root.querySelector('.card.experimental .custom-css-edit')).not.toBeNull();
        expect(root.querySelector('.app-certificates')).toBeNull();
        await go(el, 'accounts');
        expect(labels()).toEqual(['Accounts']);
        await backend.stop();
    });

    it('lists the categories with their glyphs, opens one under its own heading with Back to the list, and opens straight on a page given a section', async () => {
        narrowWindow();
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        const heading = () => root.querySelector('aim-sheet')?.getAttribute('heading');
        expect(heading()).toBe('Settings');
        const rows = [...root.querySelectorAll<HTMLButtonElement>('.category')];
        // Seven in a browser tab: no System page where there is no tray.
        expect(rows).toHaveLength(7);
        for (const r of rows) {
            expect(r.tagName).toBe('BUTTON');
            expect(r.querySelector('.glyph svg')).toBeTruthy();
            expect(r.querySelector('.sub')?.textContent?.trim()).toBeTruthy();
        }
        expect(root.querySelector('.back')).toBeNull();
        expect(root.querySelector('.card.appearance')).toBeNull();
        rows.find((r) => r.dataset.section === 'privacy')!.click();
        await el.updateComplete;
        expect(heading()).toBe('Privacy and security');
        expect(root.querySelector('.card.privacy')).toBeTruthy();
        expect(root.querySelector('.card.database')).toBeTruthy();
        expect(root.querySelector('.category')).toBeNull();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(heading()).toBe('Settings');
        expect(root.querySelectorAll('.category')).toHaveLength(7);
        // An old link to Advanced opens Expert settings; to About, the list,
        // whose foot has the version lines (2026-11-22).
        for (const [old, title] of [
            ['advanced', 'Advanced settings'],
            ['about', 'Settings'],
        ]) {
            store.ui.closeAll();
            store.ui.open('preferences', { section: old });
            const again = await sheet<Prefs>(overlays, 'aim-preferences');
            expect(again.shadowRoot!.querySelector('aim-sheet')?.getAttribute('heading')).toBe(title);
        }
        await backend.stop();
    });

    it('is a dialog on a desktop window: the categories down the left, the first in front, its page beside them, with no list and no Back', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        const frame = root.querySelector('aim-sheet')!;
        expect(frame.hasAttribute('bare')).toBe(true);
        expect(root.querySelector('.side-title')?.textContent?.trim()).toBe('Settings');
        const nav = [...root.querySelectorAll<HTMLButtonElement>('.side .nav-item.category')];
        expect(nav.map((b) => b.querySelector('.label')?.textContent?.trim())).toEqual([
            'Accounts',
            'Privacy and security',
            'Notifications and calls',
            'Appearance and chats',
            'Data and storage',
            // No System page without a tray shell.
            'Advanced settings',
            'About',
        ]);
        for (const b of nav) expect(b.querySelector('.glyph svg')).toBeTruthy();
        // One flat list: no line between the groups of pages (the user, 2026-11-30).
        expect(root.querySelectorAll('.side hr')).toHaveLength(0);
        // The first category is in front, marked, titled: Accounts (back in Settings, the user, 2026-10-27), its rows opening the account's page in this pane.
        const current = () => [...root.querySelectorAll('.nav-item[aria-current="page"]')].map((b) => (b as HTMLElement).dataset.section);
        expect(current()).toEqual(['accounts']);
        // Named "Accounts" again (the user, 2026-11-03: "Accounts & connection -> rename to Accounts").
        expect(root.querySelector('.page-title')?.textContent?.trim()).toBe('Accounts');
        expect(root.querySelector('.settings.paned .card.accounts .account-row')).toBeTruthy();
        expect(root.querySelector('aim-account-fields')).toBeNull();
        expect(root.querySelector('.crumb')).toBeNull();
        // An account's row opens its page under Accounts, in the same pane
        // (2026-11-29; a sheet of its own before): the way back is the page
        // above by name, over the title, and no sheet is opened over this one.
        root.querySelector<HTMLButtonElement>('.card.accounts .account-row')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.pane aim-account-fields')).toBeTruthy();
            expect(root.querySelector('.pane button.crumb')?.textContent?.trim()).toBe('Accounts');
            expect(root.querySelector('.pane button.crumb')!.nextElementSibling).toBe(root.querySelector('h1.page-title'));
            expect(root.querySelector('.page-title')?.textContent?.trim()).not.toBe('Accounts');
            expect(root.querySelector('.card.accounts')).toBeNull();
        }, WAIT);
        expect(current()).toEqual(['accounts']);
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
        root.querySelector<HTMLButtonElement>('.crumb')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.crumb')).toBeNull();
            expect(root.querySelector('.page-title')?.textContent?.trim()).toBe('Accounts');
            expect(root.querySelector('.card.accounts .account-row')).toBeTruthy();
        }, WAIT);
        nav.find((b) => b.dataset.section === 'appearance')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.page-title')?.textContent?.trim()).toBe('Appearance and chats');
            // The old Behaviour page's card (`chats`) beside Appearance's own.
            expect(root.querySelector('.settings.paned .card.behaviour')).toBeTruthy();
            expect(root.querySelector('.settings.paned .card.appearance')).toBeTruthy();
            expect(root.querySelector('.settings.paned .card.accounts')).toBeNull();
            expect(root.querySelector('.back')).toBeNull();
            expect(root.querySelector('.categories')).toBeNull();
        }, WAIT);
        // Another category: marked, titled; the pane starts at its top.
        const pane = root.querySelector<HTMLElement>('.pane')!;
        pane.scrollTop = 200;
        nav.find((b) => b.dataset.section === 'privacy')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(current()).toEqual(['privacy']);
            expect(root.querySelector('.page-title')?.textContent?.trim()).toBe('Privacy and security');
            expect(root.querySelector('.card.privacy .ice-relay-only')).toBeTruthy();
            expect(root.querySelector<HTMLElement>('.pane')!.scrollTop).toBe(0);
        }, WAIT);
        // The step back (Esc, the back gesture) closes the dialog: there is no list behind it.
        expect(store.ui.back()).toBe(true);
        expect(store.ui.state.sheets).toEqual([]);
        // An old page id opens the dialog on the page that holds its rows.
        store.ui.open('preferences', { section: 'security' });
        const again = await sheet<Prefs>(overlays, 'aim-preferences');
        expect(again.shadowRoot!.querySelector('.nav-item[aria-current="page"]')?.getAttribute('data-section')).toBe('privacy');
        await backend.stop();
    });

    it('offers "Send file metadata in the clear" on Privacy and security\'s Encryption card: unset reads as off (libtacky 1.2.8), and the switch writes 1 and 0', async () => {
        const { store, overlays } = await opened();
        expect(legacyFileMetadata({ get: (_k, d) => d ?? '' })).toBe(false);
        expect(legacyFileMetadata({ get: () => '0' })).toBe(false);
        expect(legacyFileMetadata({ get: () => '1' })).toBe(true);
        store.ui.open('preferences', { section: 'privacy' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.card.database button.switch.legacy-file-metadata')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(sw().closest('.row')!.textContent).toContain('Send file metadata in the clear');
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        await vi.waitFor(async () => expect(await store.api.settingGet(LEGACY_FILE_METADATA)).toBe('1'), WAIT);
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        await vi.waitFor(async () => expect(await store.api.settingGet(LEGACY_FILE_METADATA)).toBe('0'), WAIT);
    });

    it('offers "Always encrypt files before sending" on Privacy and security\'s Encryption card: on while unset, one short line, and the switch writes 0 and 1', async () => {
        const { store, overlays } = await opened();
        expect(neverPlainFiles({ get: (_k, d) => d ?? '' })).toBe(true);
        expect(neverPlainFiles({ get: () => '0' })).toBe(false);
        expect(neverPlainFiles({ get: () => '1' })).toBe(true);
        store.ui.open('preferences', { section: 'privacy' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.card.database button.switch.file-never-plain')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        const words = sw().closest('.row')!.textContent!;
        expect(words).toContain('Always encrypt files before sending');
        expect(words).toContain('Ask before sending a file in the clear');
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        await vi.waitFor(async () => expect(await store.api.settingGet(FILE_NEVER_PLAIN)).toBe('0'), WAIT);
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        await vi.waitFor(async () => expect(await store.api.settingGet(FILE_NEVER_PLAIN)).toBe('1'), WAIT);
    });

    it('offers "Clean photo metadata" on Privacy and security\'s Encryption card: on while unset, one short line, and the switch writes 0 and 1', async () => {
        const { store, overlays } = await opened();
        expect(cleansPhotos({ get: (_k, d) => d ?? '' })).toBe(true);
        expect(cleansPhotos({ get: () => '0' })).toBe(false);
        expect(cleansPhotos({ get: () => '1' })).toBe(true);
        store.ui.open('preferences', { section: 'privacy' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.card.database button.switch.clean-photo-metadata')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        const words = sw().closest('.row')!.textContent!;
        expect(words).toContain('Clean photo metadata');
        expect(words).toContain('Place, time and camera are removed before sending');
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        await vi.waitFor(async () => expect(await store.api.settingGet(CLEAN_PHOTO_METADATA)).toBe('0'), WAIT);
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        await vi.waitFor(async () => expect(await store.api.settingGet(CLEAN_PHOTO_METADATA)).toBe('1'), WAIT);
    });

    it('offers "If the upload fails, send directly" last in Privacy and security\'s "What sites and servers see" (it shows the IP address; 2026-12-14): on while unset (libtacky 1.2.9), one line on when and what it shows, and the switch writes 0 and 1', async () => {
        const { store, overlays } = await opened();
        expect(directFallback({ get: (_k, d) => d ?? '' })).toBe(true);
        expect(directFallback({ get: () => '0' })).toBe(false);
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await go(el, 'storage');
        const root = el.shadowRoot!;
        // Not on Data and storage any more; Send files directly is on its Attachments card.
        expect(root.querySelector('.file-direct-fallback')).toBeNull();
        expect(root.querySelector('.attachments .file-transfer-p2p')).not.toBeNull();
        await go(el, 'privacy');
        const sw = () => root.querySelector<HTMLButtonElement>('.sites button.switch.file-direct-fallback')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect(sw().closest('.row')!.querySelector('.title')!.textContent!.trim()).toBe('If the upload fails, send directly');
        expect(sw().closest('.row')!.querySelector('.sub')!.textContent!.trim()).toBe('The other side may see your IP');
        // Last on the card.
        const rows = [...root.querySelectorAll('.sites .row')];
        expect(rows.findIndex((r) => r.querySelector('.file-direct-fallback'))).toBe(rows.length - 1);
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        await vi.waitFor(async () => expect(await store.api.settingGet(FILE_DIRECT_FALLBACK)).toBe('0'), WAIT);
        sw().click();
        await vi.waitFor(async () => expect(await store.api.settingGet(FILE_DIRECT_FALLBACK)).toBe('1'), WAIT);
    });

    it('offers "Let the server delete retracted messages" on the account\'s page, its Privacy card (2026-12-14): on while unset, written to the account, not the installation', async () => {
        const { store, overlays, backend } = await opened();
        const acc = store.state.accounts[0]!;
        store.ui.open('preferences', { section: 'privacy' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        // Not on Privacy and security, whose settings are the app's: on the account's page.
        expect(el.shadowRoot!.querySelector('.retract-hint, .peracc-link, .acc-chip')).toBeNull();
        await perAccount(el);
        expect(el.shadowRoot!.querySelector('button.crumb')?.textContent?.trim()).toBe('Accounts');
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.account-privacy button.switch.retract-hint')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect(sw().closest('.row')!.textContent).toContain('Let the server delete retracted messages');
        expect(sw().closest('.row')!.textContent).toContain('the server learns which');
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        await vi.waitFor(async () => expect(await store.api.wire.setting.get<string>({ acc, key: RETRACT_HINT })).toBe('0'), WAIT);
        expect(await store.api.settingGet(RETRACT_HINT)).toBe('');
        expect(store.settings.get(RETRACT_HINT, '')).toBe('');
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        await vi.waitFor(async () => expect(await store.api.wire.setting.get<string>({ acc, key: RETRACT_HINT })).toBe('1'), WAIT);
        // Another window turns it off: the account's <Changed> moves the switch.
        backend.notify('setting', 'set', { acc, key: RETRACT_HINT, value: '0' });
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        await backend.stop();
    });

    it('offers "Automatic trust" on the account\'s page, its Privacy card: on as the engine says, omemo set_auto_trust when turned', async () => {
        const { store, overlays, backend } = await opened();
        const acc = store.state.accounts[0]!;
        store.ui.open('preferences', { section: 'privacy' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        await perAccount(el);
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.account-privacy button.switch.auto-trust')!;
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('true');
        }, WAIT);
        expect(sw().closest('.row')!.textContent).toContain('Automatic trust');
        sw().click();
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        await vi.waitFor(async () => expect(await store.api.wire.omemo.auto_trust<boolean>({ acc })).toBe(false), WAIT);
        sw().click();
        await el.updateComplete;
        await vi.waitFor(async () => expect(await store.api.wire.omemo.auto_trust<boolean>({ acc })).toBe(true), WAIT);
        await backend.stop();
    });

    it('draws "Let the server delete retracted messages" on each account\'s own page, written to that account alone', async () => {
        const { store, overlays, backend } = await opened({ accounts: ['ann@another.im', 'ann@work.example'] });
        store.ui.open('preferences', { section: 'accounts' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const second = store.state.accounts[1]!;
        await vi.waitFor(async () => {
            await el.updateComplete;
            root.querySelector<HTMLButtonElement>(`.card.accounts .account-row[data-acc="${second}"]`)!.click();
            await el.updateComplete;
            expect(root.querySelector('.card.account-privacy')).toBeTruthy();
        }, WAIT);
        const rows = () => [...root.querySelectorAll<HTMLButtonElement>('.account-privacy button.switch.retract-hint')];
        expect(rows()).toHaveLength(1);
        expect(rows()[0]!.getAttribute('aria-checked')).toBe('true');
        rows()[0]!.click();
        await el.updateComplete;
        await vi.waitFor(async () => expect(await store.api.wire.setting.get<string>({ acc: second, key: RETRACT_HINT })).toBe('0'), WAIT);
        expect(await store.api.wire.setting.get<string>({ acc: store.state.accounts[0]!, key: RETRACT_HINT })).toBe('');
        await backend.stop();
    });

    it('offers "History of edits and deletions" in Appearance and chats\' folded Advanced card, on by default, and asks for a typed phrase before turning it off', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences', { section: 'appearance' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;

        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.card.behaviour .preserve-history')!;
        expect(sw().closest('.row')!.querySelector('.title')!.textContent!.trim()).toBe('History of edits and deletions');
        const dlg = () => overlays.shadowRoot!.querySelector<HTMLFormElement>('.dialog');
        const yes = () => dlg()!.querySelector<HTMLButtonElement>('button[type=submit]')!;
        const field = () => dlg()!.querySelector<HTMLInputElement>('input.type-phrase')!;
        const type = async (text: string) => {
            field().value = text;
            field().dispatchEvent(new Event('input', { bubbles: true }));
            await overlays.updateComplete;
        };
        expect(sw().getAttribute('aria-checked')).toBe('true');
        // Off erases what was kept, which the dialog says in full.
        sw().click();
        await vi.waitFor(() => expect(store.ui.state.dialog).toBeTruthy(), WAIT);
        await overlays.updateComplete;
        const dialog = store.ui.state.dialog!;
        expect(dialog.type === 'confirm' && dialog.title).toBe('Stop preserving history?');
        expect(dialog.type === 'confirm' && dialog.typePhrase).toBe('Yes, I understand');
        const said = dlg()!.textContent!;
        for (const part of [
            'for every account',
            'earlier versions of edited messages',
            'what retracted messages said, and their downloaded files',
            'the cleared (archived) history of chats',
            'clearing a chat delete for good',
            'This cannot be undone.',
            'To confirm, type “Yes, I understand”:',
        ])
            expect(said).toContain(part);
        expect(dlg()!.querySelectorAll('li')).toHaveLength(3);
        // The field has the focus, and Delete waits for the phrase.
        expect(overlays.shadowRoot!.activeElement).toBe(field());
        expect(yes().disabled).toBe(true);
        // A wrong phrase, or the right one in another case, leaves it disabled,
        // and Enter in the field does nothing.
        await type('Yes I understand');
        expect(yes().disabled).toBe(true);
        await type('yes, i understand');
        expect(yes().disabled).toBe(true);
        dlg()!.requestSubmit();
        await vi.waitFor(async () => {
            expect(store.ui.state.dialog).toBeTruthy();
            expect(store.settings.get('preserve_history', '1')).toBe('1');
        }, WAIT);
        // Cancel leaves the switch on.
        dlg()!.querySelector<HTMLButtonElement>('.cancel')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.ui.state.dialog).toBeFalsy();
            expect(store.settings.get('preserve_history', '1')).toBe('1');
            expect(sw().getAttribute('aria-checked')).toBe('true');
        }, WAIT);
        // So does Esc, even with the phrase typed; a new dialog starts empty.
        sw().click();
        await vi.waitFor(async () => {
            await overlays.updateComplete;
            expect(field().value).toBe('');
        }, WAIT);
        await type('Yes, I understand');
        expect(yes().disabled).toBe(false);
        field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.ui.state.dialog).toBeFalsy();
            expect(store.settings.get('preserve_history', '1')).toBe('1');
            expect(sw().getAttribute('aria-checked')).toBe('true');
        }, WAIT);
        // The phrase as shown (spaces around it trimmed) lets Delete turn it off.
        sw().click();
        await vi.waitFor(async () => {
            await overlays.updateComplete;
            expect(yes().disabled).toBe(true);
        }, WAIT);
        await type('  Yes, I understand ');
        expect(yes().disabled).toBe(false);
        yes().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.settings.get('preserve_history')).toBe('0');
            expect(sw().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        // On again asks nothing.
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.ui.state.dialog).toBeFalsy();
            expect(store.settings.get('preserve_history')).toBe('1');
        }, WAIT);
        await backend.stop();
    });

    it('a confirm without a typed phrase has no field and its button is enabled at once', async () => {
        const { backend, store, overlays } = await opened();
        const answer = store.ui.confirm({ title: 'Remove it?', text: 'Gone for good.', confirm: 'Remove', danger: true });
        await overlays.updateComplete;
        const dlg = overlays.shadowRoot!.querySelector<HTMLFormElement>('.dialog')!;
        expect(dlg.querySelector('input')).toBeNull();
        expect(dlg.querySelector('ul')).toBeNull();
        const yes = dlg.querySelector<HTMLButtonElement>('button[type=submit]')!;
        expect(yes.disabled).toBe(false);
        yes.click();
        expect(await answer).toBe(true);
        await backend.stop();
    });

    it('offers "Filter notifications on the server" on Notifications and calls\' Notifications card, on where the account\'s server runs our module, a flip registering push again', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences', { section: 'notifications' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await late(el);

        // A push setting (the review of 2026-10-27), its line saying what the server learns.
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.notices .server-mute-lists')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(sw().closest('.row')!.textContent).toContain('Filter notifications on the server');
        expect(sw().closest('.row')!.textContent).toContain('the server sees muted chats');
        // Never touched, it shows what is in force, and for whom where not for all.
        const push = pushOf(store);
        const state = push.state;
        const force = vi.spyOn(push, 'state', 'get');
        const draws = async (filters: Record<string, boolean>, on: string, words: string) => {
            force.mockReturnValue({ ...state, enabled: true, filters });
            store.settings.set('notify_throttle', String(++n));
            await el.updateComplete;
            await late(el);
            expect(sw().getAttribute('aria-checked')).toBe(on);
            expect(sw().closest('.row')!.textContent).toContain(words);
        };
        let n = 0;
        await draws({ 'ann@another.im': true, 'bob@far.example': false }, 'true', 'Only for another.im. The server sees muted chats.');
        await draws({ 'ann@another.im': true }, 'true', 'the server sees muted chats');
        await draws({ 'bob@far.example': false }, 'false', 'Not supported by this server');
        expect(sw().disabled).toBe(true);
        await draws({ 'ann@another.im': true }, 'true', 'the server sees muted chats');
        const flip = vi.spyOn(push, 'setServerMuteLists');
        for (const [on, kept] of [[false, '0'], [true, '']] as const) {
            sw().click();
            await vi.waitFor(async () => {
                await el.updateComplete;
                expect(flip).toHaveBeenLastCalledWith(on);
                expect(store.settings.get('push_server_mute_lists')).toBe(kept);
                expect(sw().getAttribute('aria-checked')).toBe(String(on));
            }, WAIT);
        }
        force.mockRestore();
        await backend.stop();
    });

    it('offers the call devices with a check of each on Notifications and calls, a pick going to every call', async () => {
        const { backend, store, overlays } = await opened();
        await quiet(store);
        store.ui.open('preferences', { section: 'calls' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await late(el);
        const root = el.shadowRoot!;
        const card = root.querySelector('.card.call-devices')!;
        expect(card.getAttribute('aria-label')).toBe('Calls');
        const mic = root.querySelector<HTMLSelectElement>('select[data-group="call-microphone"]')!;
        expect(mic).toBeTruthy();
        const options = [...mic.querySelectorAll('option')];
        expect(options[0]!.textContent?.trim()).toBe('System default');
        expect(options[0]!.getAttribute('value')).toBe('');
        // A pick is the call devices' own: the next call (and a live one) takes it.
        const devices = callDevices(store);
        const pick = vi.spyOn(devices, 'setDevice');
        if (options.length > 1) {
            mic.value = options[1]!.getAttribute('value')!;
            mic.dispatchEvent(new Event('change'));
            expect(pick).toHaveBeenCalledWith('capture', options[1]!.getAttribute('value'));
        }
        // The two checks, in the devices' own card, each closed until Start.
        // After the notifications' card, on the same page since 2026-11-22; the folded Advanced last.
        expect([...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'))).toEqual(['Notifications', 'Calls']);
        const tests = [...card.querySelectorAll('aim-device-test')] as Array<HTMLElement & { kind: string; updateComplete: Promise<unknown> }>;
        expect(tests.map((x) => x.kind)).toEqual(['microphone', 'camera']);
        await tests[0]!.updateComplete;
        expect(tests[0]!.shadowRoot!.querySelector('.start')?.textContent?.trim()).toBe('Start');
        expect(tests[0]!.shadowRoot!.querySelector('.meter')).toBeNull();
        expect(tests[1]!.shadowRoot!.querySelector('video')).toBeNull();
        await backend.stop();
    });

    it('sets the theme with one choice, System, Day or Night: System at first, a pick by hand kept, System again following', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'appearance');
        // One choice (the user, 2026-10-27), no switches.
        expect(root.querySelector('.follow-system, .night-mode')).toBeNull();
        const seg = () => root.querySelector('.appearance .seg[data-group="theme"]')!;
        const checked = () => seg().querySelector('[aria-checked="true"]')?.getAttribute('data-value');
        const pick = async (v: string) => {
            seg().querySelector<HTMLButtonElement>(`[data-value="${v}"]`)!.click();
            await el.updateComplete;
        };
        expect([...seg().querySelectorAll('[data-value]')].map((o) => [o.getAttribute('data-value'), o.textContent!.trim()])).toEqual([
            ['system', 'System'],
            ['day', 'Day'],
            ['night', 'Night'],
        ]);
        // The first row of the Interface card after the accent, under its grey heading (2026-12-14).
        expect(root.querySelector('.appearance > .rows > .row.interface-accent')!.nextElementSibling?.querySelector('[data-group="theme"]')).not.toBeNull();
        expect(root.querySelector('.appearance > header h3')?.textContent?.trim()).toMatch(/^Interface/);
        // Nothing picked: the system is followed.
        expect(followsSystem()).toBe(true);
        expect(checked()).toBe('system');

        await pick('night');
        expect(followsSystem()).toBe(false);
        expect(document.documentElement.dataset.theme).toBe('night');
        expect(localStorage.getItem('anotherim.theme')).toBe('night');
        expect(checked()).toBe('night');
        await pick('day');
        expect(currentTheme()).toBe('day');
        expect(localStorage.getItem('anotherim.theme')).toBe('day');
        expect(checked()).toBe('day');

        // System again: the system's theme, following its changes.
        await pick('system');
        expect(followsSystem()).toBe(true);
        expect(currentTheme()).toBe(systemTheme());
        expect(localStorage.getItem('anotherim.theme')).toBe('system');
        expect(checked()).toBe('system');
        await backend.stop();
    });

    it("has the account's accent first on Interface, the theme after it (the owner, 2026-12-14; the account's since 2026-11-28)", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await go(el, 'appearance');
        const root = el.shadowRoot!;
        expect(root.querySelector('.card.appearance')).not.toBeNull();
        expect(root.querySelector('aim-theme-picker')).toBeNull();
        // The account in front's swatches, as its page has them: Interface's first row, the theme after it (the owner, 2026-12-14).
        const accent = root.querySelector('.card.appearance .interface-accent')!;
        expect(accent.textContent).toContain('Accent colour');
        expect([...accent.querySelectorAll('.colors button')].map((b) => b.getAttribute('data-color'))).toEqual(['blue', 'teal', 'green', 'amber', 'orange', 'pink', 'purple', 'graphite']);
        expect(accent.previousElementSibling).toBeNull();
        expect(accent.nextElementSibling!.querySelector('[data-group="theme"]')).not.toBeNull();
        // The theme stays.
        expect(root.querySelector('.seg[data-group="theme"]')).not.toBeNull();
        await backend.stop();
    });

    it('offers the interface scale: four steps on the Appearance card, a pick zooming the page at once', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'appearance');
        const steps = () => [...root.querySelectorAll('.seg[data-group="scale"] [data-value]')].map((b) => b.getAttribute('data-value'));
        const checked = () => root.querySelector('.seg[data-group="scale"] [aria-checked="true"]')?.getAttribute('data-value');
        try {
            expect(steps()).toEqual(['85', '100', '125', '150']);
            expect(checked()).toBe('100');
            root.querySelector<HTMLButtonElement>('.seg[data-group="scale"] [data-value="150"]')!.click();
            await el.updateComplete;
            expect(currentScale()).toBe(150);
            expect(checked()).toBe('150');
            expect((document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom).toBe('1.5');
        } finally {
            chooseScale(100);
            await backend.stop();
        }
    });

    it('offers the chat wallpaper: three kinds, the picture through the file chooser, Choose and Forget only on Picture', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        type Prefs = HTMLElement & { updateComplete: Promise<unknown>; takeWallpaper(file: Blob, encode?: (f: Blob) => Promise<string>): Promise<void> };
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'appearance');
        const seg = (v: string) => root.querySelector<HTMLButtonElement>(`.seg[data-group="wallpaper"] [data-value="${v}"]`)!;
        const checked = () => root.querySelector('.seg[data-group="wallpaper"] [aria-checked="true"]')?.getAttribute('data-value');
        const picture = () => root.querySelector<HTMLButtonElement>('.wallpaper-picture')!;
        const forget = () => root.querySelector<HTMLButtonElement>('.wallpaper-forget');
        const clicks = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
        try {
            expect(['pattern', 'plain', 'image'].map((v) => seg(v).textContent?.trim())).toEqual(['Pattern', 'Plain', 'Picture']);
            expect(checked()).toBe('pattern');
            // No picture rows while the pattern is the wallpaper (the review of 2026-10-27).
            expect(picture()).toBeNull();
            expect(forget()).toBeNull();

            seg('plain').click();
            await el.updateComplete;
            expect(wallpaperKind()).toBe('plain');
            expect(checked()).toBe('plain');

            // "Picture" with none chosen opens the chooser rather than switching.
            seg('image').click();
            await el.updateComplete;
            expect(clicks).toHaveBeenCalledTimes(1);
            expect(wallpaperKind()).toBe('plain');
            expect(picture()).toBeNull();

            // A picture the chooser handed over, refused first (the row is
            // there to say why), then taken.
            await el.takeWallpaper(new Blob(['x']), async () => 'nope');
            await el.updateComplete;
            expect(picture().classList.contains('refused')).toBe(true);
            picture().click();
            expect(clicks).toHaveBeenCalledTimes(2);
            expect(picture().querySelector('.sub')?.textContent).toBe('That picture could not be read.');
            expect(wallpaperKind()).toBe('plain');

            const url = 'data:image/jpeg;base64,/9j/4AAQ';
            await el.takeWallpaper(new Blob(['x']), async () => url);
            await el.updateComplete;
            expect(picture().classList.contains('refused')).toBe(false);
            expect(wallpaperKind()).toBe('image');
            expect(wallpaperImage()).toBe(url);
            expect(checked()).toBe('image');
            expect(picture().querySelector('.title')?.textContent).toBe('Change the picture…');
            expect(forget()).not.toBeNull();

            // Now "Picture" is a switch like the others, its rows gone off it,
            // and forgetting drops to the pattern.
            seg('pattern').click();
            await el.updateComplete;
            expect(checked()).toBe('pattern');
            expect(picture()).toBeNull();
            expect(forget()).toBeNull();
            seg('image').click();
            await el.updateComplete;
            expect(checked()).toBe('image');
            expect(clicks).toHaveBeenCalledTimes(2);
            forget()!.click();
            await el.updateComplete;
            expect(wallpaperKind()).toBe('pattern');
            expect(wallpaperImage()).toBeNull();
            expect(forget()).toBeNull();
        } finally {
            clicks.mockRestore();
            clearWallpaperImage();
            setWallpaperKind('pattern');
        }
        await backend.stop();
    });

    it('draws encryption on Privacy and security\'s Encryption card with no app lock, after the privacy rules and before the per-account settings; none on Data and storage, the history of edits on Appearance and chats', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const root = el.shadowRoot!;
        await go(el, 'privacy');
        // One switch (the user, 2026-11-02), off on the mock's plaintext store.
        const sw = root.querySelector<HTMLElement>('.switch.db-encryption')!;
        expect(sw.getAttribute('aria-checked')).toBe('false');
        const card = sw.closest('.card')!;
        // On Privacy and security since 2026-11-29 (Data and storage from
        // 2026-11-09), after the card of privacy rules (the account's two are on its page since libtacky issue #88) and before the
        // per-account settings, its status row named Database encryption.
        expect(card.getAttribute('aria-label')).toBe('Encryption');
        const cards = () => [...root.querySelectorAll('.settings > .card')];
        expect(cards().map((c) => c.getAttribute('aria-label'))).toEqual([
            'What sites and servers see',
            'Encryption',
        ]);
        expect(root.querySelector('.storage-status')!.closest('.row')!.querySelector('.title')?.textContent?.trim()).toBe('Database encryption');
        expect(card.querySelector('.attachments-encryption')).toBeTruthy();
        // The old classes still name it, for whatever selects by them.
        expect(card.matches('.lock.storage')).toBe(true);
        // No help line under the heading (the user, 2026-10-25): the rows say it.
        expect(card.querySelector('header .desc')).toBeNull();
        // No app lock anywhere (the user, 2026-10-25): the messages lock with the device.
        expect(root.querySelector('.app-lock, .lock-status, [data-group="lock-timeout"]')).toBeNull();
        expect(root.textContent).not.toContain('Lock application');
        // Each card headed, none repeating the page's title (the user,
        // 2026-11-11: the first had none); a heading also says where the
        // card's settings are kept, in a mark of its own.
        for (const c of cards().filter((x) => !x.matches('.peracc-link'))) {
            const h3 = c.querySelector(':scope > header h3')!;
            expect(h3.querySelector('.where')?.textContent?.trim(), c.className).toBe('on this device');
            const title = h3.cloneNode(true) as HTMLElement;
            title.querySelector('.where')!.remove();
            expect(title.textContent?.trim()).toBe(c.getAttribute('aria-label'));
            expect(title.textContent?.trim()).not.toBe('Privacy and security');
        }
        const home = (cls: string) => root.querySelector(`.${cls}`)!.closest('.card')!.getAttribute('aria-label');
        for (const cls of ['link-previews', 'ice-relay-only']) expect(home(cls), cls).toBe('What sites and servers see');
        for (const cls of ['db-encryption', 'attachments-encryption', 'file-never-plain', 'clean-photo-metadata', 'legacy-file-metadata']) expect(home(cls), cls).toBe('Encryption');
        // No History card here: the history of edits is Appearance and chats' Behaviour card.
        expect(root.querySelector('.card.history, .preserve-history')).toBeNull();
        // Blocked contacts is each account's (the review of 2026-10-27): on the per-account page, not here.
        expect(root.querySelector('.blocked-contacts, .peracc-blocked')).toBeNull();
        // Data and storage: no encryption (no Disk space card in this browser-like page).
        await go(el, 'storage');
        expect(root.querySelector('.lock.storage, .storage-status, .db-encryption, .attachments-encryption')).toBeNull();
        expect(cards().map((c) => c.getAttribute('aria-label'))).toEqual(['Attachments', 'Transfer and backup']);
        await go(el, 'appearance');

        expect(home('preserve-history')).toBe('Behaviour');
        await backend.stop();
    });

    // No passphrase anywhere (the user, 2026-10-25: "Remove it fully"; again 2026-11-02).
    it('in a browser, holds the switch off with its reason and offers no passphrase', async () => {
        const { backend, store, overlays } = await opened({ browser: true });
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'privacy');
        const sw = root.querySelector<HTMLButtonElement>('.switch.db-encryption')!;
        expect(store.state.storageStatus).toBe('plaintext');
        expect(sw.getAttribute('aria-checked')).toBe('false');
        expect(sw.disabled).toBe(true);
        expect(sw.closest('.row')!.textContent).toContain('Not available in the browser');
        sw.click();
        await el.updateComplete;
        expect(store.ui.state.dialog).toBeFalsy();
        expect(root.querySelector('.database')!.textContent).not.toMatch(/passphrase/i);
        await backend.stop();
    });

    // In the browser too: what the old Experimental card kept there, each on its subject's page now (2026-11-29).
    it('in a browser, Data and storage\'s Attachments card holds "Send files directly", off, with its warning, and the Notifications card the room notifications; and the card of other networks\' encryption, as on the desktop', async () => {
        const { backend, store, overlays } = await opened({ browser: true });
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'storage');
        const sw = root.querySelector<HTMLButtonElement>('.attachments .switch.file-transfer-p2p')!;
        expect(sw.getAttribute('aria-checked')).toBe('false');
        expect(sw.closest('.row')!.textContent).toContain('Experimental; may expose your IP');
        await go(el, 'notifications');
        const rooms = root.querySelector<HTMLButtonElement>('.notices .switch.follow-rooms')!;
        expect(rooms.closest('.row')!.querySelector('.title')!.textContent!.trim()).toBe('Room notifications while the app is closed');
        await go(el, 'expert');
        await unfoldAll(el);
        // Its worker carries MTProto and Olm (worker/src/tacky.c): both switches, as on the desktop.
        expect(root.querySelector('.mtproto-enabled')).toBeTruthy();
        expect(root.querySelector('.matrix-e2e-enabled')).toBeTruthy();
        expect(root.querySelector('.file-transfer-p2p, .follow-rooms')).toBeNull();
        // A server that lists no Telegram gateway: no switch for what none carries; back once one is listed.
        const acc = store.state.accounts[0]!;
        const rooms2 = { jid: 'conference.x', name: 'Rooms', category: 'conference', type: 'text', features: [], identities: [] };
        gateways(store).apply(acc, [rooms2]);
        await el.updateComplete;
        expect(root.querySelector('.mtproto-enabled')).toBeNull();
        expect(root.querySelector('.matrix-e2e-enabled')).toBeTruthy();
        gateways(store).apply(acc, [rooms2, { ...rooms2, jid: 'tg.x', category: 'gateway', type: 'telegram', identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] }]);
        await el.updateComplete;
        expect(root.querySelector('.mtproto-enabled')).toBeTruthy();
        await backend.stop();
    });

    it('a migration an older version left pending keeps its Cancel and holds the switch', async () => {
        const { backend, store, overlays } = await opened();
        await backend.request('storage', 'request_encrypt', {});
        await store.recheckStorage();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'privacy');
        const action = () => root.querySelector<HTMLButtonElement>('.storage-action')!;
        expect(store.state.storageStatus).toBe('pending-encrypt');
        expect(action().textContent).toContain('Cancel pending encryption');
        expect(root.querySelector<HTMLButtonElement>('.switch.db-encryption')!.disabled).toBe(true);
        action().click();
        await vi.waitFor(() => expect(store.state.storageStatus).toBe('plaintext'), WAIT);
        await backend.stop();
    });
});

/*
 * Encryption on by default (the user, 2026-10-25): where the desktop's
 * credential store answers there is no way back to plaintext and the status
 * line says where the key is kept; where none answers the card says so and
 * holds the switch off. The shell's commands are a fake: each answer by name.
 */
describe('Encryption, encrypted by default', () => {
    const K = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));

    function keyShell(answers: Record<string, unknown>) {
        const asked: string[] = [];
        const load = async () =>
            (async (cmd: string) => {
                asked.push(cmd);
                const a = answers[cmd];
                if (a instanceof Error) throw a;
                return a ?? null;
            }) as never;
        return { asked, load };
    }

    async function page(options: ConstructorParameters<typeof MockTransport>[0], before?: (store: Store) => void, afterBegin?: (store: Store) => void) {
        const transport = new MockTransport({ autoScript: false, ...options });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        before?.(store);
        await store.begin();
        await quiet(store);
        afterBegin?.(store);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        // The Encryption card is Privacy and security's (2026-11-29).
        await go(el, 'privacy');
        await quiet(store);
        await el.updateComplete;
        return { backend, store, el, root: el.shadowRoot! };
    }

    /** The Database encryption row's words: its state in `.storage-status` and a detail, or, on a desktop's device-keyed store, one plain sentence. */
    const status = (root: ShadowRoot) => root.querySelector('.switch.db-encryption')!.closest('.row')!.textContent!.replace(/\s+/g, ' ');

    it('with no keyring found, says the data is stored unencrypted and holds the switch off, no passphrase offered', async () => {
        const { asked, load } = keyShell({ device_key_probe: false });
        const { backend, store, root } = await page({}, (s) => desktopKey(s, load, 'linux'));
        expect(asked).toContain('device_key_probe');
        expect(store.state.storageStatus).toBe('plaintext');
        expect(store.state.storageBlocked).toBe(false);
        expect(status(root)).toContain('No keyring was found on this system.');
        expect(root.querySelector('.switch.db-encryption')!.getAttribute('aria-checked')).toBe('false');
        expect(root.querySelector<HTMLButtonElement>('.switch.db-encryption')!.disabled).toBe(true);
        expect(root.querySelector('.storage-action')).toBeNull();
        expect(root.querySelector('.database')!.textContent).not.toMatch(/passphrase/i);
        await backend.stop();
    });

    it('on a store this device’s key opens, says where the key is kept, its switch on and no other way out', async () => {
        const { load } = keyShell({ device_key_probe: true, device_key_read: K, presence_key_probe: { available: true, hardware: false, kind: 'secret-service' } });
        const { backend, root } = await page({ storageStatus: 'unlocked', deviceKey: K, keyOnly: true }, (s) => desktopKey(s, load, 'linux'));
        // One plain sentence (2026-11-29), not the state and detail apart; no
        // lock line on a Linux desktop, whose store does not lock with the device.
        expect(root.querySelector('.storage-status')).toBeNull();
        expect(root.querySelector('.switch.db-encryption')!.closest('.row')!.querySelector('.sub')!.textContent!.trim()).toBe(
            'Key in the system keyring',
        );
        // No Remove encryption, no recovery key: the switch is the way off (the user, 2026-11-02).
        expect(root.querySelector('.switch.db-encryption')!.getAttribute('aria-checked')).toBe('true');
        expect(root.querySelector<HTMLButtonElement>('.switch.db-encryption')!.disabled).toBe(false);
        expect(root.querySelector('.storage-action')).toBeNull();
        expect(root.querySelector('.device-unlock')).toBeNull();
        expect(root.textContent).not.toContain('Remove encryption');
        // Nothing offers one, and no paragraph on what loses the key under
        // the row (the user, 2026-11-04: "Only the key this computer keeps
        // opens your messages ..." -> remove): its title and state alone.
        expect(root.querySelector('.key-loss')).toBeNull();
        expect(root.textContent).not.toMatch(/recovery key|Keep a backup|If the system keyring is reset or lost/i);
        await backend.stop();
    });

    // The user, 2026-11-02: "Turning off database encryption - optional setting that disable encryption after a
    // confirmation. This also automatically disables attachment [encryption]".
    // The audit of 2026-11-02, P1: a large store takes minutes to write out again.
    it('says it is working while the store is decrypted, until the first file names a total', async () => {
        const { load } = keyShell({ device_key_probe: true, device_key_read: K, device_key_create: K, presence_key_probe: { available: false, hardware: false, kind: 'none' } });
        const { backend, store, el, root } = await page({ storageStatus: 'unlocked', deviceKey: K, keyOnly: true }, (s) => desktopKey(s, load, 'linux'));
        let finish!: () => void;
        const decrypt = store.api.storageDecrypt.bind(store.api);
        store.api.storageDecrypt = () => new Promise((resolve, reject) => (finish = () => void decrypt().then(resolve, reject)));
        root.querySelector<HTMLButtonElement>('.switch.db-encryption')!.click();
        const d = store.ui.state.dialog!;
        if (d.type !== 'confirm') throw new Error('no confirm');
        d.resolve(true);
        const progress = () => root.querySelector('.storage-progress')?.textContent?.trim();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(progress()).toBe('Working…');
            expect(root.querySelector<HTMLButtonElement>('.switch.db-encryption')!.disabled).toBe(true);
        }, WAIT);
        finish();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.state.storageStatus).toBe('plaintext');
            expect(progress()).toBeUndefined();
            // The decrypt's last step: attachment encryption held off.
            expect(store.settings.get('keep_attachments_decrypted')).toBe('1');
        }, WAIT);
        await new Promise((r) => setTimeout(r, 50));
        await backend.stop();
    });

    it('its switch turns encryption off after one confirm, holding attachment encryption off with its reason', async () => {
        const { asked, load } = keyShell({ device_key_probe: true, device_key_read: K, device_key_create: K, presence_key_probe: { available: false, hardware: false, kind: 'none' } });
        const { backend, store, el, root } = await page({ storageStatus: 'unlocked', deviceKey: K, keyOnly: true }, (s) => desktopKey(s, load, 'linux'));
        const sw = () => root.querySelector<HTMLButtonElement>('.switch.db-encryption')!;
        const att = () => root.querySelector<HTMLButtonElement>('.attachments-encryption')!;
        expect(att().getAttribute('aria-checked')).toBe('true');
        sw().click();
        const d = store.ui.state.dialog!;
        expect(d.type === 'confirm' && d.title).toBe('Turn off database encryption?');
        if (d.type !== 'confirm') throw new Error('no confirm');
        // What is lost, said once: no phrase to type.
        expect(d.list).toHaveLength(2);
        expect(d.list!.join(' ')).toContain('can read your messages and keys');
        expect(d.list!.join(' ')).toContain('stored attachments are decrypted too');
        expect([d.danger, d.safeFocus, d.typePhrase]).toEqual([true, true, undefined]);
        d.resolve(true);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.state.storageStatus).toBe('plaintext');
            expect(sw().getAttribute('aria-checked')).toBe('false');
            expect(att().getAttribute('aria-checked')).toBe('false');
            expect(att().disabled).toBe(true);
            expect(att().closest('.row')!.textContent).toContain('Needs database encryption.');
            expect(status(root)).toContain('Anyone with the files can read your messages.');
            expect(root.querySelector('.key-loss')).toBeNull();
        }, WAIT);
        // Forgotten once the store's own status said plaintext (the audit of 2026-11-02, P1).
        await vi.waitFor(() => expect(asked).toEqual(expect.arrayContaining(['device_key_delete', 'presence_key_delete'])), WAIT);
        // The files kept encrypted are decrypted by libtacky in the background, counted on the card.
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.attachments-unsealing')?.textContent).toMatch(/Decrypting stored attachments: \d of 4/);
        }, WAIT);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.attachments-unsealing')).toBeNull();
        }, WAIT);
        // On again: the Encrypt it was, and attachment encryption back on.
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.state.storageStatus).toBe('unlocked');
            expect(sw().getAttribute('aria-checked')).toBe('true');
            expect(att().getAttribute('aria-checked')).toBe('true');
            expect(att().disabled).toBe(false);
        }, WAIT);
        expect(store.ui.state.dialog).toBeFalsy();
        await backend.stop();
    });

    it('a cancelled confirm leaves the store encrypted and its switch on', async () => {
        const { load } = keyShell({ device_key_probe: true, device_key_read: K, presence_key_probe: { available: false, hardware: false, kind: 'none' } });
        const { backend, store, el, root } = await page({ storageStatus: 'unlocked', deviceKey: K, keyOnly: true }, (s) => desktopKey(s, load, 'linux'));
        root.querySelector<HTMLButtonElement>('.switch.db-encryption')!.click();
        const d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(false);
        await el.updateComplete;
        expect(store.state.storageStatus).toBe('unlocked');
        expect(root.querySelector('.switch.db-encryption')!.getAttribute('aria-checked')).toBe('true');
        expect(store.settings.get('store_plain')).not.toBe('1');
        await backend.stop();
    });

    it('a decrypt the store refuses keeps it encrypted, and the card says why', async () => {
        const { load } = keyShell({ device_key_probe: true, device_key_read: K, presence_key_probe: { available: false, hardware: false, kind: 'none' } });
        const transport = { decryptFailure: 'storage migration failed: no space left on device' };
        const { backend, store, el, root } = await page({ storageStatus: 'unlocked', deviceKey: K, keyOnly: true }, (s) => {
            desktopKey(s, load, 'linux');
            const decrypt = s.api.storageDecrypt.bind(s.api);
            s.api.storageDecrypt = () => (transport.decryptFailure ? Promise.reject(new Error(transport.decryptFailure)) : decrypt());
        });
        root.querySelector<HTMLButtonElement>('.switch.db-encryption')!.click();
        const d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(true);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.storage-error')?.textContent).toContain('no space left on device');
            // The choice undone, last of all.
            expect(store.settings.get('store_plain')).toBe('0');
        }, WAIT);
        expect(store.state.storageStatus).toBe('unlocked');
        expect(root.querySelector('.switch.db-encryption')!.getAttribute('aria-checked')).toBe('true');
        expect(root.querySelector<HTMLButtonElement>('.attachments-encryption')!.disabled).toBe(false);
        await backend.stop();
    });

    it('a plaintext store where the keyring answers is encrypted by its switch, with no question and no passphrase', async () => {
        const { asked, load } = keyShell({ device_key_probe: true, device_key_create: K, presence_key_probe: { available: false, hardware: false, kind: 'none' } });
        // The keyring answers after the start (no hold, no encryption at begin).
        const { backend, store, el, root } = await page({}, undefined, (s) => void desktopKey(s, load, 'linux'));
        await el.updateComplete;
        const now = root.querySelector<HTMLButtonElement>('.switch.db-encryption')!;
        expect(now.getAttribute('aria-checked')).toBe('false');
        expect(status(root)).toContain('This device can keep the key.');
        now.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.ui.state.dialog).toBeFalsy();
            expect(asked).toContain('device_key_create');
            expect(store.state.storageStatus).toBe('unlocked');
            expect(status(root)).toContain('Key in the system keyring');
            expect(root.querySelector('.storage-action')).toBeNull();
        }, WAIT);
        await backend.stop();
    });

    it('says where the key is kept on each desktop, by the probe’s hardware flag', () => {
        const enclave = { available: true, hardware: true, kind: 'secure-enclave' as const };
        const acl = { available: true, hardware: false, kind: 'keychain-acl' as const };
        const hello = { available: true, hardware: true, kind: 'windows-hello' as const };
        const plain = { available: true, hardware: false, kind: 'secret-service' as const };
        expect(deviceKeyStatus('macos', enclave, true)).toBe("Key in the Secure Enclave, behind Touch ID or your password.");
        expect(deviceKeyStatus('macos', { ...enclave, hardware: false }, true)).toBe("Key in the keychain, behind Touch ID or your password.");
        expect(deviceKeyStatus('macos', acl, true)).toBe("Key in the keychain, behind Touch ID or your password.");
        expect(deviceKeyStatus('macos', enclave, false)).toBe("Key in the keychain.");
        expect(deviceKeyStatus('windows', hello, true)).toBe('Key held by Windows Hello.');
        expect(deviceKeyStatus('windows', plain, true)).toBe('Key in the Credential Manager.');
        expect(deviceKeyStatus('windows', hello, false)).toBe('Key in the Credential Manager.');
        expect(deviceKeyStatus('linux', plain, true)).toContain('readable while you are logged in.');
    });
});

/*
 * The categories as reworked on 2026-10-10 (the user: "Media lib -- does it
 * really require a separate section? it shows only one string ... it should
 * be logical and intuitive"): seven pages, none of one row, every row the
 * eight old pages had still on one of them, and the old page ids landing on
 * the page that holds their rows.
 */
describe('the store-open read of the preferences', () => {
    // A backend stopped while the read was on its way (a window closing, a
    // test ending): said in the console, never an unhandled rejection.
    it('says a read the backend cut short, and throws nothing', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const refresh = vi.spyOn(Preferences.prototype, 'refresh');
        refresh.mockRejectedValue(new Error('log.set_enabled: backend not started'));
        const { backend } = await opened();
        await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('anotherim: the preferences could not be read:', 'log.set_enabled: backend not started'), WAIT);
        refresh.mockRestore();
        warn.mockRestore();
        await backend.stop();
    });
});

/*
 * Data and storage (the user, 2026-11-03; the redesign of 2026-11-29): Media
 * -- auto-download, the stickers', largest image, on mobile data (Android)
 * --, Disk space -- the cache --, Transfer and backup, and a folded Advanced
 * -- the direct sends. The store's encryption is Privacy and security's, the
 * room notifications are Notifications and calls', the log and the other
 * networks' encryption are Advanced settings', each in a folded card.
 */
describe('Data and storage', () => {
    const g = globalThis as { AndroidShell?: unknown; __TAURI_INTERNALS__?: unknown };
    afterEach(() => {
        delete g.AndroidShell;
        delete g.__TAURI_INTERNALS__;
    });

    async function page(options: ConstructorParameters<typeof MockTransport>[0] = {}, section = 'storage') {
        narrowWindow();
        const backend = new Backend(new MockTransport({ autoScript: false, ...options }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        store.ui.open('preferences', { section });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await late(el);
        const root = el.shadowRoot!;
        // A card's rows by their titles, a dependent row (a step in, `.child`)
        // by its own; without the heading row of a folded card and the quiet labels.
        const rows = (card: string) =>
            [...root.querySelectorAll(`.card.${card} .rows > *:not(.fold-head):not(.sublabel)`)].map(
                (r) => r.querySelector('.title')?.textContent?.trim() ?? (r.classList.contains('note') ? 'note' : r.className),
            );
        return { backend, store, el, root, rows };
    }

    it('in the desktop app: the Attachments rows with the direct sends, the cache on Disk space, the backup on Transfer and backup', async () => {
        g.__TAURI_INTERNALS__ = {};
        const { backend, root, rows } = await page({ hostUploads: true });
        expect(root.querySelector('aim-sheet')?.getAttribute('heading')).toBe('Data and storage');
        expect([...root.querySelectorAll('.settings > .card')].map((c) => c.getAttribute('aria-label'))).toEqual(['Attachments', 'Disk space', 'Transfer and backup']);
        // No mobile data on a desktop, and no compression row. The Media card keeps the class `network`.
        expect(rows('network')).toEqual(['Auto-download', 'Always download from', 'Largest size for auto-download', 'Send files directly']);
        expect(rows('cache')).toEqual(['Cache limit', 'Clear cache…']);
        expect(rows('backups')).toEqual(['Create a backup…']);
        // Send files directly last on Attachments (2026-12-14); the upload fallback is Privacy and security's.
        expect(rows('network').at(-1)).toBe('Send files directly');
        // The store's encryption is Privacy and security's (2026-11-29); nor the log here.
        expect(root.querySelector('.card.database, .db-encryption, .attachments-encryption')).toBeNull();
        expect(root.querySelector('.log-to-file')).toBeNull();
        await backend.stop();
    });

    it('in the desktop app: Advanced settings holds the log, its rows under its switch, then the experimental features, custom CSS last', async () => {
        g.__TAURI_INTERNALS__ = {};
        const { backend, store, el, root, rows } = await page({ hostUploads: true }, 'expert');
        expect(root.querySelector('aim-sheet')?.getAttribute('heading')).toBe('Advanced settings');
        // The version lines are the categories' foot since 2026-11-22. Every card a fold; no certificates accepted, no card for them.
        // Two sections under grey headings, custom CSS the last two rows of Experimental features, no tools (the owner, 2026-12-14).
        expect([...root.querySelectorAll('.settings > .card')].map((c) => c.getAttribute('aria-label'))).toEqual(['Logs and debug', 'Experimental features']);
        expect(root.querySelector('.card.experimental .custom-css-edit')).not.toBeNull();
        expect(root.querySelector('.adv-tools, .tool-disco, .tool-xml')).toBeNull();
        // The log, off: its switch alone. The experimental switches that are
        // no other page's (no foreign E2EE in XMPP any more: removed upstream).
        expect(rows('logs')).toEqual(['Enable logging']);
        expect(rows('experimental')).toEqual(['Telegram secret chats', 'Megolm encryption', 'OTR secret chats', 'Raw settings editor', 'Use custom CSS', 'Edit custom CSS']);
        expect(root.querySelector('.secret-foreign-mtproto')).toBeNull();
        root.querySelector<HTMLButtonElement>('.switch.log-to-file')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.settings.get('log_to_file')).toBe('1');
            // On: today's file (a day's, beside the backend's own), then the level and the viewer.
            expect(rows('logs').slice(0, 4)).toEqual(['Enable logging', 'Log file', 'Log level', 'View log']);
            expect(root.querySelector('.logs .log-path')!.textContent).toMatch(/^\/mock\/cache\/libtacky\/anotherim-\d{4}-\d{2}-\d{2}\.log$/);
            expect([...root.querySelectorAll('.logs .log-file .trail button')].map((b) => b.textContent!.trim())).toEqual(['Open', 'Send', 'Anonymous report']);
            expect(root.querySelector('.logs .log-warning')).toBeTruthy();
            // The log's own rows stand a step in under its switch.
            expect(root.querySelector('.logs [data-group="log-level"]')!.closest('.child')).toBeTruthy();
        }, WAIT);
        await backend.stop();
    });

    it('Encryption in other networks: Telegram secret chats on while mtproto_enabled is unset, Megolm on while olm_enabled is (libtacky 1.3.0); each writes its installation setting', async () => {
        const { backend, store, el, root, rows } = await page({}, 'expert');
        // The fold keeps the old card's class `experimental`.
        const sw = (cls: string) => root.querySelector<HTMLButtonElement>(`.experimental .switch.${cls}`)!;
        expect(await store.api.settingGet('mtproto_enabled')).toBe('');
        expect(await store.api.settingGet('olm_enabled')).toBe('');
        expect(rows('experimental').slice(0, 2)).toEqual(['Telegram secret chats', 'Megolm encryption']);
        expect(sw('mtproto-enabled').getAttribute('aria-checked')).toBe('true');
        expect(sw('matrix-e2e-enabled').getAttribute('aria-checked')).toBe('true');
        sw('matrix-e2e-enabled').click();
        await vi.waitFor(async () => expect(await store.api.settingGet('olm_enabled')).toBe('0'), WAIT);
        await el.updateComplete;
        expect(sw('matrix-e2e-enabled').getAttribute('aria-checked')).toBe('false');
        sw('matrix-e2e-enabled').click();
        await vi.waitFor(async () => expect(await store.api.settingGet('olm_enabled')).toBe('1'), WAIT);
        // Telegram secret chats off: written "0".
        sw('mtproto-enabled').click();
        await vi.waitFor(async () => expect(await store.api.settingGet('mtproto_enabled')).toBe('0'), WAIT);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw('mtproto-enabled').getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        sw('mtproto-enabled').click();
        await vi.waitFor(async () => expect(await store.api.settingGet('mtproto_enabled')).toBe('1'), WAIT);
        await backend.stop();
    });

    it('OTR secret chats: on while otr_enabled is unset, and writes it', async () => {
        const { backend, store, el, root } = await page({}, 'expert');
        const sw = () => root.querySelector<HTMLButtonElement>('.experimental .switch.otr-enabled')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        for (const v of ['0', '1']) {
            sw().click();
            await vi.waitFor(async () => expect(await store.api.settingGet('otr_enabled')).toBe(v), WAIT);
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe(v === '1' ? 'true' : 'false');
        }
        await backend.stop();
    });

    it('Notifications: "Room notifications while the app is closed" on while mucsub_auto is unset, and writes it', async () => {
        const { backend, store, el, root } = await page({}, 'notifications');
        const sw = () => root.querySelector<HTMLButtonElement>('.notices .switch.follow-rooms')!;
        expect(await store.api.settingGet('mucsub_auto')).toBe('');
        expect(sw().getAttribute('aria-checked')).toBe('true');
        sw().click();
        await vi.waitFor(async () => expect(await store.api.settingGet('mucsub_auto')).toBe('0'), WAIT);
        await vi.waitFor(async () => {
            await late(el);
            expect(sw().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        sw().click();
        await vi.waitFor(async () => expect(await store.api.settingGet('mucsub_auto')).toBe('1'), WAIT);
        await backend.stop();
    });

    it('in the desktop app: Privacy and security holds the database encryption and the received files\', then what is encrypted when sending', async () => {
        g.__TAURI_INTERNALS__ = {};
        const { backend, root, rows } = await page({ hostUploads: true }, 'privacy');
        expect(root.querySelector('aim-sheet')?.getAttribute('heading')).toBe('Privacy and security');
        expect(rows('database').slice(0, 2)).toEqual(['Database encryption', 'Encrypt received files on disk']);
        // The received files' switch depends on the database's: a step in.
        expect(root.querySelector('.database .attachments-encryption')!.closest('.child')).toBeTruthy();
        expect(rows('database').slice(-3)).toEqual(['Always encrypt files before sending', 'Clean photo metadata', 'Send file metadata in the clear']);
        // The card is just its rows: no sub-headings in it (2026-12-14).
        expect(root.querySelector('.database .sec.sublabel')).toBeNull();
        await backend.stop();
    });

    it('on Android: Auto-download on mobile data, off, after the largest image, and what it writes', async () => {
        g.AndroidShell = fakeAndroidShell({ metered: () => true });
        const { backend, store, el, root, rows } = await page();
        // Last on the Media card; "If the upload fails, send directly" is in the folded Advanced card.
        expect(rows('network')).toEqual(['Auto-download', 'Always download from', 'Largest size for auto-download', 'Auto-download on mobile data', 'Send files directly']);
        const sw = () => root.querySelector<HTMLButtonElement>('.attachments .switch.autofetch-metered')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('attachment_autofetch_metered')).toBe('1');
            expect(sw().getAttribute('aria-checked')).toBe('true');
        }, WAIT);
        sw().click();
        await vi.waitFor(async () => {
            expect(await store.api.settingGet('attachment_autofetch_metered')).toBe('0');
        }, WAIT);
        await backend.stop();
    });

    it('reads a store that kept attachments decrypted as "Encrypt received files on disk" off', async () => {
        const { backend, store, el, root } = await page({ storageStatus: 'unlocked' }, 'privacy');
        const sw = () => root.querySelector<HTMLButtonElement>('.attachments-encryption')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        store.settings.set('keep_attachments_decrypted', '1');
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        await backend.stop();
    });
});

// The user, 2026-11-02: "unencrypted database means attachment encryption makes no sense because the
// decryption key for OMEMO file is in plain sqlite".
describe('Attachments encryption on a plaintext store', () => {
    for (const [what, status] of [
        ['the browser build’s plaintext store', 'plaintext'],
        ['a store waiting for its passphrase', 'pending-encrypt'],
    ] as const) {
        it(`is off and held off, with its reason, on ${what}`, async () => {
            const { backend, store, overlays } = await opened({ storageStatus: status });
            store.ui.open('preferences', { section: 'privacy' });
            const el = await sheet<Prefs>(overlays, 'aim-preferences');
            await quiet(store);
            await el.updateComplete;
            const sw = el.shadowRoot!.querySelector<HTMLButtonElement>('.card.database .attachments-encryption')!;
            expect(sw.getAttribute('aria-checked')).toBe('false');
            expect(sw.disabled).toBe(true);
            expect(sw.closest('.row')!.textContent).toContain('Needs database encryption.');
            sw.click();
            expect(store.settings.get('keep_attachments_decrypted')).not.toBe('0');
            await backend.stop();
        });
    }
});

describe('the settings categories', () => {
    afterEach(() => forgetTheme());

    /** Every page in turn: its id, its heading and the rows on it. */
    async function pages(el: Prefs) {
        const root = el.shadowRoot!;
        const ids = [...root.querySelectorAll<HTMLButtonElement>('.category')].map((c) => c.dataset.section!);
        const out: Array<{ id: string; heading: string; rows: Element[] }> = [];
        for (const id of ids) {
            await go(el, id);
            await unfoldAll(el);
            // A page's own rows, and those of the elements that draw their cards themselves.
            const nested = [...root.querySelectorAll('aim-notification-settings, aim-account-fields, aim-account-push')].flatMap((e) => [
                ...(e.shadowRoot?.querySelectorAll('.card .row') ?? []),
            ]);
            out.push({
                id,
                heading: root.querySelector('aim-sheet')!.getAttribute('heading')!,
                rows: [...root.querySelectorAll('.card .row'), ...nested],
            });
        }
        root.querySelector<HTMLButtonElement>('.back')?.click();
        await el.updateComplete;
        return out;
    }

    it('keeps every row the old pages had on exactly one page, and no page of a single row', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const all = await pages(el);
        // No System page in a browser tab, which has no tray: it would be the language alone.
        expect(all.map((p) => p.id)).toEqual(['accounts', 'privacy', 'notifications', 'appearance', 'storage', 'expert', 'licenses']);
        // Notifications may be one row in a browser that cannot show any: the push state is the accounts' now.
        for (const p of all) expect(p.rows.length, p.id).toBeGreaterThanOrEqual(p.id === 'notifications' ? 1 : 2);
        // Each old row by its class (or its control's group), and the page it
        // lives on now, its folded cards opened.
        const where: Record<string, string> = {
            '[data-group="theme"]': 'appearance',
            '[data-group="scale"]': 'appearance',
            '[data-group="wallpaper"]': 'appearance',
            '[data-group="language"]': 'appearance',
            // How the chats look and what they do on one page (2026-11-29).
            'message-styling': 'appearance',
            'autofetch-stickers': 'appearance',
            // The developer's one switch (2026-11-28), in the Display card.
            'workspaces-on': 'appearance',
            'profile-styles': 'appearance',
            'status-dots': 'appearance',
            'network-badges': 'appearance',
            'contact-time-in-chat': 'appearance',
            'use-threads': 'appearance',
            // The double Enter, a choice of two since 2026-11-29.
            '[data-group="enter-mode"]': 'appearance',
            'send-offline': 'appearance',
            'muc-legacy-mentions': 'appearance',
            'server-mute-lists': 'notifications',
            'preserve-history': 'appearance',
            'legacy-file-metadata': 'privacy',
            'file-never-plain': 'privacy',
            'clean-photo-metadata': 'privacy',
            '[data-group="call-microphone"]': 'notifications',
            'mic-test': 'notifications',
            'camera-test': 'notifications',
            autofetch: 'storage',
            '[data-group="autofetch-max"]': 'storage',
            'attachments-encryption': 'privacy',
            'file-transfer-p2p': 'storage',
            'file-direct-fallback': 'privacy',
            'follow-rooms': 'notifications',
            backup: 'storage',
            'db-encryption': 'privacy',
            'notify-throttle': 'notifications',
            '[data-group="log-level"]': 'expert',
        };
        // Each page drawn once, every row looked for on it: one page turn per
        // page, where one per row and page (some 300 renders) outran the
        // test's time on a loaded machine.
        const root = el.shadowRoot!;
        const found: Record<string, string[]> = Object.fromEntries(Object.keys(where).map((w) => [w, []]));
        for (const p of all) {
            await go(el, p.id);
            await unfoldAll(el);
            for (const what of Object.keys(where)) {
                const sel = what.startsWith('[') ? what : what === 'notify-throttle' ? '[data-group="notify-throttle"]' : `.${what}`;
                if (root.querySelector(`.card ${sel}`)) found[what]!.push(p.id);
            }
        }
        for (const [what, page] of Object.entries(where)) expect(found[what], what).toEqual([page]);
        await backend.stop();
    });

    it("has no Show workspaces on Appearance and chats any more: the Workspaces switch of its Display card took its place, and the list title's menu has none", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await go(el, 'appearance');
        const root = el.shadowRoot!;
        expect(root.querySelector('.chatlist-workspaces')).toBeNull();
        expect(viewMenuItems(store).some((i) => i.label === 'Workspaces')).toBe(false);
        const sw = () => root.querySelector<HTMLButtonElement>('.card.appearance .workspaces-on')!;
        expect(sw().getAttribute('role')).toBe('switch');
        expect(sw().closest('.row')!.querySelector('.title')!.textContent!.trim()).toBe('Use workspaces');
        // The switch the workspaces themselves keep: turned elsewhere, the one here follows.
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().hasAttribute('disabled')).toBe(false);
            expect(sw().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        await workspaces(store).setEnabled(true);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('true');
            expect(chatlistView(store).workspacesShown).toBe(true);
        }, WAIT);
        await backend.stop();
    });

    it('names in each subtitle what its page holds', async () => {
        narrowWindow();
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const sub = (id: string) => el.shadowRoot!.querySelector(`.category[data-section="${id}"] .sub`)?.textContent?.trim();
        expect(sub('accounts')).toBe('Add an account, or open one to edit it');
        expect(sub('privacy')).toBe('Link previews, IP, encryption');
        expect(sub('notifications')).toBe('Sound, rooms, microphone, camera');
        // A browser tab: no tray, so no System page and the language is Appearance's; no copies of sent files, so no cache.
        // The accent is the account's since 2026-11-28, not named here.
        expect(sub('appearance')).toBe('Theme, wallpaper, scale, language, chats');
        // No page of their own any more: Behaviour and Chats are Appearance and chats, Calls is Notifications and calls.
        expect(sub('behaviour')).toBeUndefined();
        expect(sub('chats')).toBeUndefined();
        expect(sub('calls')).toBeUndefined();
        expect(sub('storage')).toBe('Auto-download, backup');
        expect(sub('system')).toBeUndefined();
        expect(sub('expert')).toBe('Logs, experimental features');
        await backend.stop();
        // Where the shell has a tray: the System page, which takes the language.
        useTrayShell(() => mockTrayShell(true));
        try {
            const tray = await opened();
            tray.store.ui.open('preferences');
            const el2 = await sheet<Prefs>(tray.overlays, 'aim-preferences');
            await quiet(tray.store);
            await el2.updateComplete;
            const sub2 = (id: string) => el2.shadowRoot!.querySelector(`.category[data-section="${id}"] .sub`)?.textContent?.trim();
            expect(sub2('appearance')).toBe('Theme, wallpaper, scale, chats');
            expect(sub2('system')).toBe('Language, tray, autostart');
            expect([...el2.shadowRoot!.querySelectorAll<HTMLElement>('.category')].map((c) => c.dataset.section)).toEqual([
                'accounts',
                'privacy',
                'notifications',
                'appearance',
                'storage',
                'system',
                'expert',
                'licenses',
            ]);
            await tray.backend.stop();
        } finally {
            useTrayShell(null);
        }
    });

    it('opens an old page id on the page that holds its rows now, and the back step still returns to the list', async () => {
        expect(SECTION_ALIASES).toEqual({ security: 'privacy', about: '', advanced: 'expert', chats: 'appearance', behaviour: 'appearance', calls: 'notifications' });
        expect(sectionId('security')).toBe('privacy');
        for (const id of ['accounts', 'privacy', 'notifications', 'appearance', 'storage', 'system', 'expert', 'licenses']) expect(sectionId(id)).toBe(id);
        expect(sectionId('about')).toBe('');
        expect(sectionId('advanced')).toBe('expert');
        // Chats and Behaviour are Appearance and chats (2026-11-29), Calls is on Notifications and calls (2026-11-22).
        expect(sectionId('chats')).toBe('appearance');
        expect(sectionId('behaviour')).toBe('appearance');
        expect(sectionId('calls')).toBe('notifications');
        narrowWindow();
        const { backend, store, overlays } = await opened();
        const heading = (el: Prefs) => el.shadowRoot!.querySelector('aim-sheet')?.getAttribute('heading');
        const cases: Array<[string, string, string]> = [
            ['security', 'Privacy and security', '.ice-relay-only'],
            ['calls', 'Notifications and calls', '.call-devices'],
            ['chats', 'Appearance and chats', '[data-group="enter-mode"]'],
            ['behaviour', 'Appearance and chats', '.card.behaviour .send-offline'],
            ['appearance', 'Appearance and chats', '[data-group="theme"]'],
            ['storage', 'Data and storage', '.backup'],
            // Advanced settings' sections (2026-12-14): the experimental features and Custom CSS.
            ['advanced', 'Advanced settings', '.card.experimental'],
            ['expert', 'Advanced settings', '.card.experimental .custom-css-edit'],
            ['privacy', 'Privacy and security', '.link-previews'],
            ['notifications', 'Notifications and calls', 'aim-notification-settings'],
        ];
        for (const [id, title, marker] of cases) {
            store.ui.open('preferences', { section: id });
            const el = await sheet<Prefs>(overlays, 'aim-preferences');
            expect(heading(el), id).toBe(title);
            await late(el);
            expect(el.shadowRoot!.querySelector(marker), id).toBeTruthy();
            // The step back from a page the sheet opened on is the list, then nothing.
            expect(store.ui.back()).toBe(true);
            await el.updateComplete;
            expect(heading(el)).toBe('Settings');
            expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
            expect(store.ui.back()).toBe(true);
            expect(store.ui.state.sheets).toEqual([]);
        }
        // An id that names nothing opens the list.
        store.ui.open('preferences', { section: 'calls-and-more' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        expect(heading(el)).toBe('Settings');
        await backend.stop();
    });

    it('words the two version lines at the foot: the app and its package, libtacky and its system and CPU, and each line\'s details (the user, 2026-11-23)', () => {
        const input = {
            version: '0.9.0-beta7',
            appDescribe: 'v0.9.0-beta7-0-g1a2b3c4d',
            tackyDescribe: '1.3.0-rc1 (89617364)',
            pkg: 'flatpak',
            target: 'Linux x86_64',
            runtime: ['Tauri 2.12.5', 'WebKitGTK 2.50.4'],
            libraries: ['lit 3.3.1'],
            parts: ['tacky-media (libwebrtc)', 'tacky-omemo (OMEMO 0.3 · OMEMO 2)'],
        };
        const foot = versionFoot(input);
        expect(versionFootLines(foot)).toEqual(['anotherim-js 0.9.0-beta7 (flatpak)', 'on libtacky 1.3.0-rc1 (Linux x86_64)']);
        // The commits and the rest are the lines' details, never in the lines.
        expect(foot.appDetails).toEqual(['commit 1a2b3c4d', 'Tauri 2.12.5', 'WebKitGTK 2.50.4', 'lit 3.3.1']);
        expect(foot.tackyDetails).toEqual(['commit 89617364', 'tacky-media (libwebrtc)', 'tacky-omemo (OMEMO 0.3 · OMEMO 2)']);
        // A click copies the line ("on" left out) and its details.
        expect(versionFootCopy(foot, 'app')).toBe('anotherim-js 0.9.0-beta7 (flatpak)\ncommit 1a2b3c4d\nTauri 2.12.5\nWebKitGTK 2.50.4\nlit 3.3.1');
        expect(versionFootCopy(foot, 'tacky')).toBe('libtacky 1.3.0-rc1 (Linux x86_64)\ncommit 89617364\ntacky-media (libwebrtc)\ntacky-omemo (OMEMO 0.3 · OMEMO 2)');
        // Never the last tag and the commits since it (0.8.11 read "0.8.10 +4", 2026-11-17); the parts not known yet.
        const old = versionFoot({ ...input, version: '0.8.11', appDescribe: 'v0.8.10-4-g7e57e68e', tackyDescribe: 'v1.2.11-3-g1a2b3c4-dirty', pkg: 'web', target: 'Web wasm32', parts: null });
        expect(versionFootLines(old)).toEqual(['anotherim-js 0.8.11 (web)', 'on libtacky 1.2.11 (Web wasm32)']);
        expect([old.appDetails[0], old.tackyDetails]).toEqual(['commit 7e57e68e', ['commit 1a2b3c4-dirty', '…']]);
        // No commit named: a dash.
        const bare = versionFoot({ ...input, version: '0.9.0', appDescribe: 'unknown', tackyDescribe: 'unknown', pkg: 'android', target: 'Android arm64-v8a', parts: [] });
        expect(versionFootLines(bare)).toEqual(['anotherim-js 0.9.0 (android)', 'on libtacky unknown (Android arm64-v8a)']);
        expect([bare.appDetails[0], bare.tackyDetails]).toEqual(['commit —', ['commit —']]);
        // The package in lower case (the user, 2026-11-23).
        expect(packageWord('desktop', 'flatpak')).toBe('flatpak');
        expect(packageWord('desktop', 'appimage')).toBe('appimage');
        expect(packageWord('desktop', 'deb')).toBe('deb');
        expect(packageWord('desktop', 'rpm')).toBe('rpm');
        expect(packageWord('desktop', 'aur')).toBe('aur');
        expect(packageWord('desktop', 'nix')).toBe('nix');
        expect(packageWord('desktop', 'linux')).toBe('linux');
        expect(packageWord('desktop', 'windows-setup')).toBe('windows');
        expect(packageWord('desktop', 'windows-portable')).toBe('windows portable');
        expect(packageWord('desktop', 'windows')).toBe('windows');
        expect(packageWord('desktop', 'macos')).toBe('macos');
        // The build kind not known (yet): the webview's system.
        expect(packageWord('desktop', '', 'macos')).toBe('macos');
        expect(packageWord('desktop', '')).toBe('desktop');
        expect(packageWord('android', 'free')).toBe('android');
        expect(packageWord('android', '')).toBe('android');
        expect(packageWord('browser', '')).toBe('web');
        // The parts libtacky carries, media first, by their crates, with what each speaks.
        expect(libraryParts('desktop', 'webrtc', ['omemo', 'olm', 'otr', 'mtproto', 'livekit', 'matrixrtc'])).toEqual([
            'tacky-media (libwebrtc)',
            'tacky-omemo (OMEMO 0.3 · OMEMO 2)',
            'tacky-otr (OTR 3)',
            'tacky-mtproto (MTProto 2.0)',
            'tacky-olm (Olm · Megolm)',
            'tacky-livekit (LiveKit · MatrixRTC)',
        ]);
        expect(libraryParts('desktop', 'datachannel', ['omemo', 'livekit', 'zrtp'])).toEqual(['tacky-media (libdatachannel)', 'tacky-omemo (OMEMO 0.3 · OMEMO 2)', 'tacky-livekit (LiveKit)', 'zrtp']);
        // No backend opened: no media; in a tab the page's own WebRTC.
        expect(libraryParts('android', '', ['otr'])).toEqual(['tacky-otr (OTR 3)']);
        expect(libraryParts('browser', 'remote', [])).toEqual(['tacky-media (browser WebRTC)']);
        // The shell, the webview and the browser.
        expect(runtimeLines('desktop', { os: 'linux', arch: 'x86_64', tauri: '2.12.5', webview: '2.50.4' }, '')).toEqual(['Tauri 2.12.5', 'WebKitGTK 2.50.4']);
        expect(runtimeLines('desktop', { os: 'windows', arch: 'x86_64', tauri: '2.12.5', webview: '131.0.2903.86' }, '')).toEqual(['Tauri 2.12.5', 'WebView2 131.0.2903.86']);
        expect(runtimeLines('android', { os: 'android', arch: 'aarch64', tauri: '2.12.5', webview: '' }, '')).toEqual(['Tauri 2.12.5', 'Android System WebView']);
        expect(runtimeLines('desktop', null, '')).toEqual([]);
        expect(runtimeLines('browser', null, 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toEqual(['Firefox 140.0']);
        expect(browserWord('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.85 Safari/537.36')).toBe('Chrome 131.0.6778.85');
        expect(browserWord('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15')).toBe('Safari 18.2');
        expect(browserWord('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.86')).toBe('Edge 131.0.2903.86');
        expect(browserWord('curl/8')).toBe('');
        // The system and CPU, in each platform's own words.
        expect(targetWords('desktop', { os: 'linux', arch: 'x86_64' })).toBe('Linux x86_64');
        expect(targetWords('desktop', { os: 'linux', arch: 'aarch64' })).toBe('Linux aarch64');
        expect(targetWords('desktop', { os: 'windows', arch: 'x86_64' })).toBe('Windows x86_64');
        expect(targetWords('desktop', { os: 'windows', arch: 'aarch64' })).toBe('Windows arm64');
        expect(targetWords('desktop', { os: 'macos', arch: 'aarch64' })).toBe('macOS arm64');
        expect(targetWords('desktop', { os: 'macos', arch: 'x86_64' })).toBe('macOS x86_64');
        expect(targetWords('android', { os: 'android', arch: 'aarch64' })).toBe('Android arm64-v8a');
        expect(targetWords('android', { os: 'android', arch: 'arm' })).toBe('Android armeabi-v7a');
        expect(targetWords('android', { os: 'android', arch: 'x86_64' })).toBe('Android x86_64');
        expect(targetWords('browser', null)).toBe('Web wasm32');
        // Not said yet: the system alone.
        expect(targetWords('desktop', null, 'linux')).toBe('Linux');
        expect(targetWords('android', null)).toBe('Android');
        expect(tackyParts('1.2.14 (5b201e0b)')).toEqual({ version: '1.2.14', commit: '5b201e0b' });
        expect(tackyParts('1.2.14 (3d7e9f3a-dirty)')).toEqual({ version: '1.2.14', commit: '3d7e9f3a-dirty' });
        expect(tackyParts('(5b201e0b)')).toEqual({ version: '', commit: '5b201e0b' });
        expect(tackyParts('v1.0.0-beta4-0-g7cf64163')).toEqual({ version: '1.0.0-beta4', commit: '7cf64163' });
        expect(tackyParts('1a2b3c4d')).toEqual({ version: '', commit: '1a2b3c4d' });
        expect(tackyParts('1.2.14')).toEqual({ version: '1.2.14', commit: '' });
        expect(commitOf('v0.8.10-4-g7e57e68e')).toBe('7e57e68e');
        expect(commitOf('v1.0.0-beta4-0-g7cf64163-dirty')).toBe('7cf64163-dirty');
        expect(commitOf('1a2b3c4d-dirty')).toBe('1a2b3c4d-dirty');
        expect(commitOf('unknown')).toBe('');
    });

    for (const wide of [false, true]) {
        it(`keeps the two version lines at the foot of the ${wide ? "dialog's side, its bottom left corner" : 'list'}, one line each, their details on focus, a click copies, none on Expert settings`, async () => {
            if (!wide) narrowWindow();
            const { backend, store, overlays } = await opened();
            store.ui.open('preferences');
            const el = await sheet<Prefs>(overlays, 'aim-preferences');
            await quiet(store);
            await el.updateComplete;
            const root = el.shadowRoot!;
            expect(root.querySelector('.card.about, .category[data-section="about"], .category[data-section="advanced"]')).toBeNull();
            const foot = root.querySelector<HTMLElement>(wide ? '.side > .version-foot' : '.version-foot')!;
            expect(foot).toBeTruthy();
            // After the categories: the side's last (no Install app in the test), the list's after its card.
            if (wide) expect(foot.previousElementSibling?.classList.contains('nav-item')).toBe(true);
            else expect(foot.previousElementSibling?.classList.contains('categories')).toBe(true);
            const lines = [...foot.querySelectorAll<HTMLButtonElement>(':scope > .line')];
            const words = lines.map((l) => l.textContent!.replace(/\s+/g, ' ').trim());
            expect(words).toHaveLength(2);
            expect(words[0]).toMatch(/^anotherim-js \S+ \(web\)$/);
            expect(words[1]).toMatch(/^on libtacky \S+ \(Web wasm32\)$/);
            // "on" dim, the rest in the primary text colour; one line each.
            expect([...foot.querySelectorAll('.dim')].map((d) => d.textContent)).toEqual(['on']);
            for (const l of lines) expect(getComputedStyle(l).whiteSpace).toBe('nowrap');
            // Each line is a button: focus (or hover, or a long press) opens its details above the lines.
            expect(lines.every((l) => l.tagName === 'BUTTON')).toBe(true);
            expect(foot.querySelector('.tip')).toBeNull();
            lines[1]!.dispatchEvent(new FocusEvent('focus'));
            await el.updateComplete;
            // The parts libtacky carries (the mock's media status and `library version`), media first.
            const parts = libraryParts('browser', '', MOCK_PROTOCOLS);
            const want = versionFoot({ version: __APP_VERSION__, appDescribe: __APP_COMMIT__, tackyDescribe: __TACKY_VERSION__, pkg: 'web', target: 'Web wasm32', runtime: [], libraries: __UI_LIBRARIES__, parts });
            expect(versionFootLines(want)).toEqual(words);
            await vi.waitFor(async () => {
                await el.updateComplete;
                expect(foot.querySelector('.tip.tacky')!.textContent).toBe(want.tackyDetails.join('\n'));
            }, WAIT);
            expect(foot.querySelector('.tip')!.getAttribute('role')).toBe('tooltip');
            expect(lines[1]!.getAttribute('aria-describedby')).toBe('version-tip');
            expect(want.tackyDetails[1]).toBe('tacky-media (browser WebRTC)');
            // Escape closes it; the app line's details: its commit and the UI's libraries (no browser in the test's agent).
            lines[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await el.updateComplete;
            expect(foot.querySelector('.tip')).toBeNull();
            lines[0]!.dispatchEvent(new Event('contextmenu', { cancelable: true }));
            await el.updateComplete;
            const appTip = foot.querySelector('.tip.app')!.textContent!.split('\n');
            expect(appTip[0]).toBe(want.appDetails[0]);
            expect(appTip).toEqual(expect.arrayContaining(__UI_LIBRARIES__));
            expect(__UI_LIBRARIES__.some((l) => /^lit \d/.test(l))).toBe(true);
            // A click (Enter on a focused button) copies the line and its details.
            const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue(undefined);
            lines[1]!.click();
            expect(copy).toHaveBeenLastCalledWith(versionFootCopy(want, 'tacky'), 'Copied');
            expect(copy.mock.lastCall![0]).toMatch(/^libtacky \S+ \(Web wasm32\)\ncommit /);
            lines[0]!.click();
            expect(copy.mock.lastCall![0]).toBe(['anotherim-js ' + __APP_VERSION__ + ' (web)', ...appTip].join('\n'));
            if (wide) root.querySelector<HTMLButtonElement>('.nav-item[data-section="expert"]')!.click();
            else root.querySelector<HTMLButtonElement>('.category[data-section="expert"]')!.click();
            await el.updateComplete;
            expect(root.querySelector('.card.version-info, .copy-version')).toBeNull();
            // The dialog's side keeps its foot on every page; a phone's page has none.
            expect(!!root.querySelector('.version-foot')).toBe(wide);
            await backend.stop();
        });
    }

    it("names the Android app in the version line: it has one build", async () => {
        const g = globalThis as { AndroidShell?: unknown };
        await expect(buildKindOf()).resolves.toBe('');
        await expect(buildTargetOf()).resolves.toBeNull();
        try {
            const { backend, store, overlays } = await opened();
            g.AndroidShell = fakeAndroidShell();
            await expect(buildKindOf()).resolves.toBe('');
            store.ui.open('preferences');
            const el = await sheet<Prefs>(overlays, 'aim-preferences');
            await vi.waitFor(async () => {
                await el.updateComplete;
                expect(el.shadowRoot!.querySelector('.version-foot .app-version')!.textContent!.trim()).toContain(`${__APP_VERSION__} (android)`);
            }, WAIT);
            delete g.AndroidShell;
            await backend.stop();
        } finally {
            delete g.AndroidShell;
        }
    });

    it('draws a stroked outline glyph for each category', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        const glyphs = [...el.shadowRoot!.querySelectorAll('.category .glyph svg')];
        expect(glyphs.map((g) => g.getAttribute('data-icon'))).toEqual(['login', 'shield', 'notifications', 'palette', 'hardDrive', 'terminal', 'info']);
        for (const g of glyphs) {
            expect(g.getAttribute('fill')).toBe('none');
            expect(g.getAttribute('stroke')).toBe('currentColor');
        }
        await backend.stop();
    });
});

describe('the language row', () => {
    afterEach(() => localStorage.removeItem(LANGUAGE_KEY));

    it('offers System default and the five languages named in themselves; a pick is kept in this browser and reloads the page', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        // In a browser tab, which has no tray and so no System page: the last row of Appearance's own card.
        expect(root.querySelector('.category[data-section="system"]')).toBeNull();
        await go(el, 'appearance');
        const select = root.querySelector<HTMLSelectElement>('.card.appearance select[data-group="language"]')!;
        // Interface's last row (the owner, 2026-12-14).
        expect(select.closest('.row')!.nextElementSibling).toBeNull();
        expect([...select.querySelectorAll('option')].map((o) => o.textContent?.trim())).toEqual([
            'System default',
            'English',
            'Eesti',
            'Українська',
            'Русский',
            'Español',
        ]);
        expect(select.querySelector('option[selected]')?.getAttribute('value')).toBe('');
        // Its title alone: the line that named the system's language is gone with the redesign.
        expect(select.closest('.row')!.querySelector('.title')?.textContent?.trim()).toBe('Language');
        expect(select.closest('.row')!.querySelector('.sub')).toBeNull();

        const reload = vi.spyOn(location, 'reload').mockImplementation(() => {});
        try {
            select.value = 'et';
            select.dispatchEvent(new Event('change'));
            expect(localStorage.getItem(LANGUAGE_KEY)).toBe('et');
            expect(reload).toHaveBeenCalledTimes(1);
            // Picking what is already in force does nothing.
            select.value = 'et';
            select.dispatchEvent(new Event('change'));
            expect(reload).toHaveBeenCalledTimes(1);
            select.value = '';
            select.dispatchEvent(new Event('change'));
            expect(localStorage.getItem(LANGUAGE_KEY)).toBeNull();
            expect(reload).toHaveBeenCalledTimes(2);
        } finally {
            reload.mockRestore();
        }
        await backend.stop();
    });

    it('is on the System page where the shell has a tray, first on its card with the tray rows after it, and not on Appearance', async () => {
        useTrayShell(() => mockTrayShell(true));
        try {
            const { backend, store, overlays } = await opened();
            store.ui.open('preferences');
            const el = await sheet<Prefs>(overlays, 'aim-preferences');
            await quiet(store);
            const root = el.shadowRoot!;
            await go(el, 'system');
            expect(root.querySelector('.page-title')?.textContent?.trim()).toBe('System');
            const select = root.querySelector<HTMLSelectElement>('.card.system select[data-group="language"]')!;
            expect(select.closest('.row')!.previousElementSibling).toBeNull();
            await vi.waitFor(async () => {
                await late(el);
                expect(root.querySelector('.card.system .tray-icon')).toBeTruthy();
                expect(root.querySelector('.card.system .child .stay-connected')).toBeTruthy();
            }, WAIT);
            await go(el, 'appearance');
            expect(root.querySelector('.card.appearance')).toBeTruthy();
            expect(root.querySelector('[data-group="language"]')).toBeNull();
            await backend.stop();
        } finally {
            useTrayShell(null);
        }
    });
});

describe('Ctrl+T', () => {
    afterEach(() => forgetTheme());

    it('is not a shortcut of the app any more: the palette stays, the browser keeps its key', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        followSystem();
        const from = currentTheme();
        const taken = dispatchShortcut(new KeyboardEvent('keydown', { key: 't', ctrlKey: true }), store);
        expect(taken).toBe(false);
        expect(currentTheme()).toBe(from);
        expect(followsSystem()).toBe(true);
    });
});

describe('the list divider', () => {
    it('keeps the list between 220px and half the window', () => {
        expect(clampListWidth(100, 1200)).toBe(220);
        expect(clampListWidth(400, 1200)).toBe(400);
        expect(clampListWidth(900, 1200)).toBe(600);
    });
});

/*
 * "Unlock with this device" in the encryption rows: the Android app only,
 * and only on an encrypted store with nothing pending; the switch asks the
 * shell, which keeps the key.
 */
describe('unlock with this device', () => {
    const g = globalThis as { AndroidShell?: unknown; __anotherDeviceUnlock?: (error: string) => void };
    afterEach(() => {
        delete g.AndroidShell;
        delete g.__anotherDeviceUnlock;
    });

    async function page(storageStatus: 'plaintext' | 'unlocked', before?: (store: Store) => void) {
        const backend = new Backend(new MockTransport({ autoScript: false, storageStatus }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        before?.(store);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        // The encryption rows are Privacy and security's (2026-11-29).
        await go(el, 'privacy');
        await quiet(store);
        await el.updateComplete;
        return { backend, store, el, root: el.shadowRoot! };
    }

    function shell() {
        const s = fakeAndroidShell({
            actions: [] as string[],
            deviceUnlockSaved: () => false,
            deviceUnlock: (action: string) => void s.actions.push(action),
        });
        g.AndroidShell = s;
        return s;
    }

    it('is a switch after the passphrase on Android, off in strict passphrase mode, and asks the shell', async () => {
        const s = shell();
        const { backend, el, root } = await page('unlocked');
        const sw = root.querySelector<HTMLButtonElement>('.device-unlock')!;
        expect(sw.getAttribute('role')).toBe('switch');
        expect(sw.getAttribute('aria-checked')).toBe('false');
        const rows = [...root.querySelectorAll('.lock.storage .row')];
        // After the status row; no action on an encrypted store (the review of 2026-10-27).
        expect(root.querySelector('.storage-action')).toBeNull();
        expect(rows.indexOf(sw.closest('.row')!)).toBeGreaterThan(rows.indexOf(root.querySelector('.storage-status')!.closest('.row')!));
        sw.click();
        expect(s.actions).toEqual(['on']);
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.device-unlock')!.disabled).toBe(true);
        g.__anotherDeviceUnlock!('');
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector<HTMLButtonElement>('.device-unlock')!.disabled).toBe(false);
        }, WAIT);
        await backend.stop();
    });

    it('cannot be switched off while this device is the only way into the messages, and says why (the review of 2026-10-20)', async () => {
        const s = fakeAndroidShell({
            actions: [] as string[],
            deviceUnlockSaved: () => true,
            deviceUnlock: (action: string) => void s.actions.push(action),
            deviceUnlockSplit: () => undefined,
            deviceUnlockPrompt: () => undefined,
        });
        g.AndroidShell = s;
        const { backend, root } = await page('unlocked', (store) =>
            vi.spyOn(store.api, 'storageInfo').mockResolvedValue({ slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] } as never),
        );
        const sw = root.querySelector<HTMLButtonElement>('.device-unlock')!;
        expect(sw.getAttribute('aria-checked')).toBe('true');
        expect(sw.disabled).toBe(true);
        expect(root.querySelector('.device-unlock-hint')!.textContent).toContain("The only key to your messages, so it stays on.");
        sw.click();
        expect(s.actions).toEqual([]);
        await backend.stop();
    });

    /*
     * Encryption forced on with the phone's key (the user, 2026-10-25:
     * "android - keychain"): the status line says where the key is held,
     * no Remove encryption, no switch for the device key, no recovery key.
     */
    function keystoreShell(o: { strongBox?: boolean; hardware?: boolean } = {}) {
        const s = fakeAndroidShell({
            actions: [] as string[],
            deviceUnlockSaved: () => true,
            deviceUnlock: (action: string) => void s.actions.push(action),
            deviceUnlockSplit: () => undefined,
            deviceUnlockPrompt: () => undefined,
            deviceUnlockHardware: () => o.hardware ?? true,
            deviceUnlockStrongBox: () => o.strongBox ?? true,
            deviceUnlockEncrypt: () => void s.actions.push('encrypt'),
        });
        g.AndroidShell = s;
        return s;
    }

    const keyOnly = (split: boolean) => (store: Store) =>
        vi.spyOn(store.api, 'storageInfo').mockResolvedValue({ slots: ['device'], split, mainSlots: ['device'] } as never);

    for (const [what, o, split, words] of [
        ['StrongBox and the presence key', { strongBox: true }, true, "Key in StrongBox, behind your screen lock or fingerprint."],
        ['StrongBox, not split yet', { strongBox: true }, false, "Key in StrongBox."],
        ['the Keystore and the presence key', { strongBox: false }, true, 'Key in the Android Keystore, behind your screen lock or fingerprint.'],
        ['the Keystore, not split yet', { strongBox: false }, false, 'Key in the Android Keystore.'],
        ['the Keystore on a phone with no screen lock', { strongBox: false, hardware: false }, true, 'Key in the Android Keystore.'],
    ] as const) {
        it(`with the phone's key as the only slot says where it is held (${what}), with no way back to plaintext`, async () => {
            const s = keystoreShell(o);
            const { backend, root } = await page('unlocked', keyOnly(split));
            const status = root.querySelector('.storage-status')!.closest('.row')!.textContent!;
            expect(status).toContain('Encrypted');
            expect(status).toContain(words);
            if (!words.includes('released')) expect(status).not.toContain('released');
            expect(root.querySelector('.storage-action')).toBeNull();
            expect(root.querySelector('.device-unlock')).toBeNull();
            expect(root.querySelector('.presence-kind')).toBeNull();
            expect(!!root.querySelector('.presence-note')).toBe(o.hardware === false);
            // No key-loss paragraph under the row (the user, 2026-11-04); the start's gate says it (storage-gate.ts).
            expect(root.querySelector('.key-loss')).toBeNull();
            expect(root.textContent).not.toMatch(/recovery key|Remove encryption|Keep a backup/i);
            expect(s.actions).toEqual([]);
            await backend.stop();
        });
    }

    // In the account menu and on Ctrl+L since 2026-11-29; a row on Settings' Privacy page before. No key hint beside it (the owner, 2026-12-12).
    it('the account menu offers Lock now, without a key hint, where the messages open again with the person; the item and the key ask the shell, and Settings has no such row (the Kraken-style lock, 2026-10-27)', async () => {
        const s = keystoreShell();
        let locks = 0;
        (s as { lockNow?: () => void }).lockNow = () => void locks++;
        const { backend, store, root } = await page('unlocked', keyOnly(true));
        expect(root.textContent).toContain('Locks an hour after the phone and opens again with your screen lock.');
        // Not a row of Settings any more.
        expect(root.querySelector('.lock-now')).toBeNull();
        const item = () => accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Lock the app');
        expect(item()).toBeTruthy();
        expect(item()!.trail).toBeUndefined();
        item()!.run();
        await vi.waitFor(() => expect(locks).toBe(1), WAIT);
        // The key does the same, and is taken.
        expect(dispatchShortcut(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true }), store)).toBe(true);
        await vi.waitFor(() => expect(locks).toBe(2), WAIT);
        sessionStorage.clear();
        await backend.stop();
        // Not on a phone with no secure lock screen, nor on a store not split: no item, and the key is not taken.
        for (const [o, split] of [[{ hardware: false }, true], [{}, false]] as const) {
            const other = keystoreShell(o);
            let asked = 0;
            (other as { lockNow?: () => void }).lockNow = () => void asked++;
            const p = await page('unlocked', keyOnly(split));
            expect(p.root.querySelector('.lock-now')).toBeNull();
            expect(accountMenuItems(p.store, p.store.state.activeAccount).find((i) => i.label === 'Lock the app')).toBeUndefined();
            expect(dispatchShortcut(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true }), p.store)).toBe(false);
            expect(asked).toBe(0);
            await p.backend.stop();
        }
    });

    it('on a phone that keeps the key, a plaintext store’s switch asks the shell to encrypt it', async () => {
        const s = keystoreShell();
        const { backend, root } = await page('plaintext');
        const now = root.querySelector<HTMLButtonElement>('.switch.db-encryption')!;
        expect(now.getAttribute('aria-checked')).toBe('false');
        now.click();
        await vi.waitFor(async () => {
            expect(s.actions).toEqual(['encrypt']);
        }, WAIT);
        g.__anotherDeviceUnlock?.('');
        await backend.stop();
    });

    it('a store from before, with a passphrase, keeps the switch and says the passphrase encrypts it', async () => {
        keystoreShell();
        const { backend, root } = await page('unlocked', (store) =>
            vi.spyOn(store.api, 'storageInfo').mockResolvedValue({ slots: ['passphrase', 'device'], split: false } as never),
        );
        expect(root.querySelector('.storage-status')!.closest('.row')!.textContent).toContain('With your passphrase.');
        // A passphrase still opens it: no warning that nothing else does.
        expect(root.querySelector('.key-loss')).toBeNull();
        expect(root.querySelector('.device-unlock')).not.toBeNull();
        expect(root.querySelector('.storage-action')).toBeNull();
        await backend.stop();
    });

    it('is not offered on a plaintext store, nor away from Android', async () => {
        shell();
        const plain = await page('plaintext');
        expect(plain.root.querySelector('.device-unlock')).toBeNull();
        await plain.backend.stop();

        delete g.AndroidShell;
        const desktop = await page('unlocked');
        expect(desktop.root.querySelector('.storage-status')).not.toBeNull();
        expect(desktop.root.querySelector('.device-unlock')).toBeNull();
        await desktop.backend.stop();
    });
});
