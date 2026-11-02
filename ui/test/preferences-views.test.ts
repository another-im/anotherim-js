// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appMenuItems } from '../src/views/account-menu.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { Preferences, preferences } from '../src/state/preferences.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { currentTheme, followsSystem, followSystem, forgetTheme, systemTheme } from '../src/state/theme.js';
import { ACCENT_AUTO_KEY, ACCENT_CUSTOM_KEY, ACCENT_KEY, accentPick, chooseAccent, contrast, setPixelSampler, startAccent } from '../src/state/accent.js';
import { clearWallpaperImage, setWallpaperKind, wallpaperImage, wallpaperKind } from '../src/state/wallpaper.js';
import { chooseScale, currentScale } from '../src/state/scale.js';
import { LANGUAGE_KEY } from '../src/i18n/index.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { clampListWidth } from '../src/views/pane-divider.js';
import { fakeBackend } from './fake-transport.js';
import { SECTION_ALIASES, aboutText, buildKindOf, describeLabel, deviceKeyStatus, sectionId } from '../src/views/preferences.js';
import { callDevices } from '../src/state/call-devices.js';
import { pushOf } from '../src/views/notifications-sheet.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimThemePicker } from '../src/views/theme-picker.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { WAIT } from './timing.js';

/** A store over the mock, opened, with the overlays drawn -- the sheets live there. */
async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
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

/** The category page `id` in front: from the list, or from another page by way of Back. */
async function go(el: Prefs, id: string) {
    const root = el.shadowRoot!;
    root.querySelector<HTMLButtonElement>('.back')?.click();
    await el.updateComplete;
    root.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId(id)}"]`)!.click();
    await el.updateComplete;
    // The Notifications page's rows are drawn a render later, into this tree.
    const late = root.querySelector('aim-notification-settings') as unknown as { updateComplete?: Promise<unknown> } | null;
    if (late?.updateComplete) await late.updateComplete;
}

describe('the preferences sheet', () => {
    afterEach(() => forgetTheme());

    it('opens from the app menu, and each option writes its setting at once', async () => {
        const { backend, store, overlays } = await opened();
        await quiet(store);
        appMenuItems(store, store.state.activeAccount, () => {}).find((i) => i.label === 'Settings')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'storage');
        // A segmented control for the short lists, a select for the log's six levels.
        const checked = (group: string) =>
            root.querySelector(`.seg[data-group="${group}"] [aria-checked="true"]`)?.getAttribute('data-value');
        // "Auto-download from contacts", one switch, on by default (the
        // user, 2026-10-27): off is `never` and no foreign hosts, on is
        // `contacts` and a contact's files from any server.
        const auto = () => root.querySelector<HTMLButtonElement>('.media .autofetch')!;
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

        await go(el, 'chats');
        const avatars = () => root.querySelector<HTMLButtonElement>('.chat-avatars')!;
        expect(avatars().getAttribute('role')).toBe('switch');
        expect(avatars().getAttribute('aria-checked')).toBe('true');
        avatars().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('chat_avatars')).toBe('0');
            expect(avatars().getAttribute('aria-checked')).toBe('false');
        }, WAIT);

        // MEDIA.md §0.2 and §5.4: keeping attachments decrypted (off) in
        // Data and storage's Media card, strangers on the Privacy and
        // security page.
        await go(el, 'storage');
        const sw = (cls: string) => root.querySelector<HTMLButtonElement>(`.${cls}`)!;
        expect(root.querySelector('.decrypt-on-the-fly')).toBeNull();

        // Files go through the server unless direct transfer is chosen (the user, 2026-10-23).
        const p2p = () => root.querySelector<HTMLButtonElement>('.media .file-transfer-p2p')!;
        expect(p2p().getAttribute('role')).toBe('switch');
        expect(p2p().getAttribute('aria-checked')).toBe('false');
        p2p().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('file_transfer_p2p')).toBe('1');
            expect(p2p().getAttribute('aria-checked')).toBe('true');
        }, WAIT);

        const keep = () => root.querySelector<HTMLButtonElement>('.media .keep-attachments-decrypted')!;
        expect(keep().getAttribute('role')).toBe('switch');
        expect(keep().getAttribute('aria-checked')).toBe('false');
        expect(root.querySelector('.media')!.textContent).toContain('Keep attachments decrypted on disk');
        keep().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('keep_attachments_decrypted')).toBe('1');
            expect(keep().getAttribute('aria-checked')).toBe('true');
        }, WAIT);
        keep().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('keep_attachments_decrypted')).toBe('0');
            expect(keep().getAttribute('aria-checked')).toBe('false');
        }, WAIT);

        await go(el, 'privacy');
        expect(sw('messages-from-strangers').getAttribute('aria-checked')).toBe('false');
        sw('messages-from-strangers').click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet('messages_from_strangers')).toBe('1');
            expect(sw('messages-from-strangers').getAttribute('aria-checked')).toBe('true');
        }, WAIT);

        await go(el, 'advanced');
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

    it('offers the conversation details beside the chat as a switch, off (over the chat) by default, and no room members row', async () => {
        const { store, overlays } = await opened();
        await quiet(store);
        appMenuItems(store, store.state.activeAccount, () => {}).find((i) => i.label === 'Settings')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'chats');
        const sw = () => root.querySelector<HTMLButtonElement>('.chats .switch.details-pane')!;
        expect(sw().getAttribute('aria-label')).toBe('Conversation details beside the chat');
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(root.querySelector('[data-group="details-pane"]')).toBeNull();
        // The members' panel is its own button's to remember (the review of 2026-10-27).
        expect(root.querySelector('.switch.room-members')).toBeNull();
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('true');
            expect(await store.api.settingGet('details_pane')).toBe('sidebar');
        }, WAIT);
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('false');
            expect(await store.api.settingGet('details_pane')).toBe('modal');
        }, WAIT);
    });

    it('offers Send with a double Enter as one switch, off by default, as the last row of its group', async () => {
        const { store, overlays } = await opened();
        await quiet(store);
        appMenuItems(store, store.state.activeAccount, () => {}).find((i) => i.label === 'Settings')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'chats');
        expect(root.querySelector('[data-group="enter-mode"]')).toBeNull();
        const sw = () => root.querySelector<HTMLButtonElement>('.chats .switch.double-enter')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        const row = sw().closest('.row')!;
        expect(row.nextElementSibling).toBeNull();
        expect(row.textContent).toContain('Send with a double Enter');
        // A desktop's words: off, Enter sends and Shift+Enter adds a line.
        expect(row.textContent).toContain('Off, Enter sends and Shift+Enter adds a line.');
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('true');
            expect(await store.api.settingGet('enter_mode')).toBe('1');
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
        await go(el, 'advanced');
        expect(root.querySelector('.log-to-file')).toBeFalsy();
        // The mock's get_native_level errors, which is what says there are none.
        expect(preferences(store).nativeLogs).toBe(false);
        expect(root.querySelector('.log-native')).toBeFalsy();
        // happy-dom has no RTCPeerConnection, so the mock says `native`.
        expect(store.state.mediaEngine).toBe('native');
        // Not a choice, so information on About, and drawn there only when
        // it is unavailable (the review of 2026-10-27): a working libwebrtc
        // is in Copy all alone.
        await go(el, 'advanced');
        expect(root.querySelector('.about .media-fixed')).toBeNull();
        expect(root.querySelector('.media-running')).toBeFalsy();
        expect(root.querySelectorAll('.about .seg, .about select').length).toBe(0);
        // The categories, in the list's order (most wanted first), each page
        // its cards: the app's certificates (CERTPIN) under Advanced beside
        // the log, encryption with the privacy rules.
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect([...root.querySelectorAll('.category .title')].map((c) => c.textContent?.trim())).toEqual([
            'Accounts',
            'Appearance',
            'Chats',
            'Calls',
            'Notifications',
            'Privacy and security',
            'Data and storage',
            'Advanced',
        ]);
        const labels = () => [...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'));
        await go(el, 'notifications');
        // One card of the notices' own rows (<aim-notification-settings>,
        // drawn into this tree); no Delivery card, no push state here.
        await (root.querySelector('aim-notification-settings') as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        expect(labels()).toEqual(['Notifications']);
        expect(root.querySelector('.row.delivery')).toBeNull();
        expect(root.querySelector('.row.notifications')).toBeNull();
        await go(el, 'appearance');
        expect(labels()).toEqual(['Appearance']);
        await go(el, 'chats');
        expect(labels()).toEqual(['Chats']);
        await go(el, 'calls');
        expect(labels()).toEqual(['Devices']);
        await go(el, 'privacy');
        expect(labels()).toEqual(['Privacy']);
        await go(el, 'storage');
        expect(labels()).toEqual(['Media', 'Backup']);
        // No certificates card in a browser tab, whose requests the browser checks alone.
        await go(el, 'advanced');
        expect(labels()).toEqual(['About', 'Database encryption', 'Diagnostics']);
        expect(root.querySelector('.about .version .value')?.textContent?.trim()).toMatch(/^\d+\.\d+/);
        await backend.stop();
    });

    it('lists the categories with their glyphs, opens one under its own heading with Back to the list, and opens straight on a page given a section', async () => {
        narrowWindow();
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        const heading = () => root.querySelector('aim-sheet')?.getAttribute('heading');
        expect(heading()).toBe('Preferences');
        const rows = [...root.querySelectorAll<HTMLButtonElement>('.category')];
        expect(rows).toHaveLength(8);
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
        expect(root.querySelector('.category')).toBeNull();
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(heading()).toBe('Preferences');
        expect(root.querySelectorAll('.category')).toHaveLength(8);
        store.ui.closeAll();
        store.ui.open('preferences', { section: 'about' });
        const again = await sheet<Prefs>(overlays, 'aim-preferences');
        expect(again.shadowRoot!.querySelector('aim-sheet')?.getAttribute('heading')).toBe('Advanced');
        expect(again.shadowRoot!.querySelector('.card.about')).toBeTruthy();
        await backend.stop();
    });

    it('is a dialog on a desktop window: the categories down the left, the first in front, its page beside them, with no list and no Back', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        const frame = root.querySelector('aim-sheet')!;
        expect(frame.hasAttribute('bare')).toBe(true);
        expect(root.querySelector('.side-title')?.textContent?.trim()).toBe('Preferences');
        const nav = [...root.querySelectorAll<HTMLButtonElement>('.side .nav-item.category')];
        expect(nav.map((b) => b.querySelector('.label')?.textContent?.trim())).toEqual([
            'Accounts',
            'Appearance',
            'Chats',
            'Calls',
            'Notifications',
            'Privacy and security',
            'Data and storage',
            'Advanced',
        ]);
        for (const b of nav) expect(b.querySelector('.glyph svg')).toBeTruthy();
        // The first category is in front, marked, titled: Accounts (back in Settings, the user, 2026-10-27), its rows opening the account page.
        const current = () => [...root.querySelectorAll('.nav-item[aria-current="page"]')].map((b) => (b as HTMLElement).dataset.section);
        expect(current()).toEqual(['accounts']);
        expect(root.querySelector('.page-title')?.textContent?.trim()).toBe('Accounts');
        expect(root.querySelector('.settings.paned .card.accounts .account-row')).toBeTruthy();
        expect(root.querySelector('aim-account-fields')).toBeNull();
        nav.find((b) => b.dataset.section === 'chats')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.page-title')?.textContent?.trim()).toBe('Chats');
            expect(root.querySelector('.settings.paned .card.chats')).toBeTruthy();
            expect(root.querySelector('.settings.paned .card.appearance')).toBeNull();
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
            expect(root.querySelector('.card.privacy .contacts-first')).toBeTruthy();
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

    it('offers "Preserve complete history" on the Privacy page, on by default, and asks for a typed phrase before turning it off', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences', { section: 'privacy' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.privacy .preserve-history')!;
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
            'an edit overwrites the message',
            'a retraction wipes it',
            'clearing a chat deletes its history',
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

    it('offers "Filter muted chats on the server" on the Notifications page, off by default, a flip registering push again', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences', { section: 'notifications' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        // A push setting (the review of 2026-10-27), its privacy wording kept.
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.notices .server-mute-lists')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(sw().closest('.row')!.textContent).toContain('sent to your own server');
        const flip = vi.spyOn(pushOf(store), 'setServerMuteLists');
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(flip).toHaveBeenCalledWith(true);
            expect(store.settings.get('push_server_mute_lists')).toBe('1');
            expect(sw().getAttribute('aria-checked')).toBe('true');
        }, WAIT);
        await backend.stop();
    });

    it('offers the call devices with a check of each on the Calls page, a pick going to every call', async () => {
        const { backend, store, overlays } = await opened();
        await quiet(store);
        store.ui.open('preferences', { section: 'calls' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const card = root.querySelector('.card.call-devices')!;
        expect(card.getAttribute('aria-label')).toBe('Devices');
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
        expect(root.querySelectorAll('.card').length).toBe(1);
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
        // The first row of Appearance, whose card has no heading of its own.
        expect(root.querySelector('.appearance > .rows > .row')?.querySelector('[data-group="theme"]')).not.toBeNull();
        expect(root.querySelector('.appearance > header h3')).toBeNull();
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

    it('picks an accent: the theme default pressed at first, a preset written on <html> and kept, Auto explained, a custom colour of the reader\'s', async () => {
        localStorage.removeItem(ACCENT_KEY);
        localStorage.removeItem(ACCENT_AUTO_KEY);
        localStorage.removeItem(ACCENT_CUSTOM_KEY);
        clearWallpaperImage();
        startAccent();
        chooseAccent('theme');
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await go(el, 'appearance');
        const picker = el.shadowRoot!.querySelector<AimThemePicker>('aim-theme-picker')!;
        await picker.updateComplete;
        const pr = picker.shadowRoot!;
        const pressed = () => [...pr.querySelectorAll('.accent[aria-pressed="true"]')].map((b) => b.getAttribute('data-accent'));
        const html = document.documentElement;
        try {
            // Auto, the theme's own, seven presets (no red), Custom… last; a labelled group of buttons.
            const swatches = [...pr.querySelectorAll<HTMLButtonElement>('.accent')];
            expect(swatches.map((b) => b.getAttribute('data-accent'))).toEqual([
                'auto', 'theme', 'blue', 'teal', 'green', 'amber', 'orange', 'pink', 'purple', 'custom',
            ]);
            expect(pr.querySelector('.accent[data-accent="custom"]')?.getAttribute('aria-label')).toBe('Custom…');
            expect(pr.querySelector('.accent[data-accent="custom"]')?.classList.contains('has-colour')).toBe(false);
            expect(pr.querySelector('.accents')?.getAttribute('role')).toBe('group');
            expect(pr.querySelector('.accent[data-accent="pink"]')?.getAttribute('aria-label')).toBe('Pink');
            expect(pressed()).toEqual(['theme']);
            expect(html.style.getPropertyValue('--accent')).toBe('');

            pr.querySelector<HTMLButtonElement>('.accent[data-accent="purple"]')!.click();
            await picker.updateComplete;
            expect(accentPick()).toBe('purple');
            expect(localStorage.getItem(ACCENT_KEY)).toBe('purple');
            expect(pressed()).toEqual(['purple']);
            // The accent written, its chat-side twin the same, made readable for the theme in force.
            const accent = html.style.getPropertyValue('--accent');
            expect(accent).toMatch(/^#[0-9a-f]{6}$/);
            expect(html.style.getPropertyValue('--chat-accent')).toBe(accent);
            expect(pr.querySelector('.note')?.textContent).toContain('Purple');

            // Auto with no picture: the theme's own colour, and words saying so.
            pr.querySelector<HTMLButtonElement>('.accent[data-accent="auto"]')!.click();
            await picker.updateComplete;
            expect(pressed()).toEqual(['auto']);
            expect(html.style.getPropertyValue('--accent')).toBe('');
            expect(pr.querySelector('.note')?.textContent).toContain('Auto takes its colour from a picture');
            expect(pr.querySelector('.accent[data-accent="auto"]')?.classList.contains('has-colour')).toBe(false);

            // Custom…: the system's chooser opened (no colour of the reader's
            // yet, so nothing changes until one is picked); a colour picked
            // is in force at once, kept beside the pick, its words readable.
            const input = pr.querySelector<HTMLInputElement>('input.accent-input')!;
            expect(input.type).toBe('color');
            const opened = vi.spyOn(input, 'click').mockImplementation(() => {});
            (input as { showPicker?: unknown }).showPicker = undefined;
            pr.querySelector<HTMLButtonElement>('.accent[data-accent="custom"]')!.click();
            expect(opened).toHaveBeenCalledOnce();
            expect(pressed()).toEqual(['auto']);
            input.value = '#ffee00';
            input.dispatchEvent(new Event('input'));
            await picker.updateComplete;
            expect(accentPick()).toBe('custom');
            expect(localStorage.getItem(ACCENT_KEY)).toBe('custom');
            expect(localStorage.getItem(ACCENT_CUSTOM_KEY)).toBe('#ffee00');
            expect(pressed()).toEqual(['custom']);
            const custom = html.style.getPropertyValue('--accent');
            expect(custom).toMatch(/^#[0-9a-f]{6}$/);
            // Made readable as every accent is: its words white or near-black,
            // whichever stands 4.5:1 off it.
            const on = html.style.getPropertyValue('--text-on-accent');
            expect(['#ffffff', '#111111']).toContain(on);
            expect(contrast(custom, on)).toBeGreaterThanOrEqual(4.5);
            expect(pr.querySelector('.accent[data-accent="custom"]')?.classList.contains('has-colour')).toBe(true);
            expect(pr.querySelector('.note')?.textContent).toContain('#ffee00');
            // Another accent, then Custom… again: the reader's colour back at once.
            pr.querySelector<HTMLButtonElement>('.accent[data-accent="teal"]')!.click();
            await picker.updateComplete;
            pr.querySelector<HTMLButtonElement>('.accent[data-accent="custom"]')!.click();
            await picker.updateComplete;
            expect(pressed()).toEqual(['custom']);
            expect(html.style.getPropertyValue('--accent')).toBe(custom);

            // Back to the theme's own: nothing written, the pick forgotten.
            pr.querySelector<HTMLButtonElement>('.accent[data-accent="theme"]')!.click();
            await picker.updateComplete;
            expect(pressed()).toEqual(['theme']);
            expect(localStorage.getItem(ACCENT_KEY)).toBeNull();
            expect(html.style.getPropertyValue('--accent')).toBe('');
        } finally {
            chooseAccent('theme');
            setPixelSampler(null);
        }
        await backend.stop();
    });

    it('takes an Auto accent from the wallpaper picture once it is read, and shows it on the swatch', async () => {
        localStorage.removeItem(ACCENT_KEY);
        localStorage.removeItem(ACCENT_AUTO_KEY);
        startAccent();
        // A picture whose pixels are all one teal-green: the library's dominant colour is it.
        const px = new Uint8ClampedArray(16 * 4);
        for (let i = 0; i < px.length; i += 4) px.set([20, 160, 120, 255], i);
        setPixelSampler(async () => px);
        const { chooseWallpaperImage } = await import('../src/state/wallpaper.js');
        await chooseWallpaperImage(new Blob(['x']), async () => 'data:image/jpeg;base64,AUTOTEST');
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await go(el, 'appearance');
        const picker = el.shadowRoot!.querySelector<AimThemePicker>('aim-theme-picker')!;
        await picker.updateComplete;
        const pr = picker.shadowRoot!;
        try {
            pr.querySelector<HTMLButtonElement>('.accent[data-accent="auto"]')!.click();
            await vi.waitFor(() => expect(document.documentElement.style.getPropertyValue('--accent')).not.toBe(''), WAIT);
            await picker.updateComplete;
            const auto = pr.querySelector<HTMLElement>('.accent[data-accent="auto"]')!;
            expect(auto.classList.contains('has-colour')).toBe(true);
            expect(auto.style.getPropertyValue('--swatch')).toMatch(/^#/);
            expect(pr.querySelector('.note')?.textContent).toContain("Taken from the chat wallpaper's picture.");
            // Kept beside the picture's fingerprint, for the next start.
            expect(localStorage.getItem(ACCENT_AUTO_KEY)).toMatch(/^\S+ #[0-9a-f]{6}$/);
        } finally {
            chooseAccent('theme');
            clearWallpaperImage();
            setPixelSampler(null);
        }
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
            expect(steps()).toEqual(['75', '100', '125', '150']);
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

    it('draws encryption in its own card with no app lock, the privacy rules and the backup apart', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const root = el.shadowRoot!;
        await go(el, 'advanced');
        const passphrase = root.querySelector<HTMLElement>('.storage-action')!;
        expect(passphrase.textContent).toContain('Encrypt with a passphrase');
        const card = passphrase.closest('.card')!;
        // On About since 2026-10-27 (the user: "Move the database encryption
        // information to the About from the Privacy and security").
        expect(card.getAttribute('aria-label')).toBe('Database encryption');
        expect(card.closest('.settings')!.querySelector('.card.about')).toBeTruthy();
        // The old classes still name it, for whatever selects by them.
        expect(card.matches('.lock.storage')).toBe(true);
        // No help line under the heading (the user, 2026-10-25): the rows say it.
        expect(card.querySelector('header .desc')).toBeNull();
        // No app lock anywhere (the user, 2026-10-25): the messages lock with the device.
        expect(root.querySelector('.app-lock, .lock-status, [data-group="lock-timeout"]')).toBeNull();
        expect(root.textContent).not.toContain('Lock application');
        await go(el, 'privacy');
        expect(root.querySelector('.lock.storage, .storage-status, .key-loss')).toBeNull();
        expect(root.querySelector('.messages-from-strangers')!.closest('.card')!.getAttribute('aria-label')).toBe('Privacy');
        // Blocked contacts is each account's, on its page (the review of 2026-10-27).
        expect(root.querySelector('.blocked-contacts')).toBeNull();
        await go(el, 'storage');
        expect(root.querySelector('.backup')!.closest('.card')!.getAttribute('aria-label')).toBe('Backup');
        await backend.stop();
    });

    it('asks before requesting encryption, and offers to cancel it once pending', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'advanced');
        const action = () => root.querySelector<HTMLButtonElement>('.storage-action')!;
        expect(action().textContent).toContain('Encrypt with a passphrase');
        action().click();
        const d = store.ui.state.dialog!;
        expect(d.type === 'confirm' && d.text).toContain('no way to recover');
        if (d.type === 'confirm') d.resolve(true);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.state.storageStatus).toBe('pending-encrypt');
            expect(store.state.storageBlocked).toBe(false);
            expect(action().textContent).toContain('Cancel pending encryption');
        }, WAIT);
        action().click();
        await vi.waitFor(async () => {
            expect(store.state.storageStatus).toBe('plaintext');
        }, WAIT);
        await backend.stop();
    });
});

/*
 * Encryption on by default (the user, 2026-10-25): where the desktop's
 * credential store answers there is no way back to plaintext and the status
 * line says where the key is kept; where none answers the card says so and
 * offers a passphrase. The shell's commands are a fake: each answer by name.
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
        await go(el, 'advanced');
        await quiet(store);
        await el.updateComplete;
        return { backend, store, el, root: el.shadowRoot! };
    }

    const status = (root: ShadowRoot) => root.querySelector('.storage-status')!.closest('.row')!.textContent!.replace(/\s+/g, ' ');

    it('with no keyring found, says the data is stored unencrypted and offers a passphrase', async () => {
        const { asked, load } = keyShell({ device_key_probe: false });
        const { backend, store, root } = await page({}, (s) => desktopKey(s, load, 'linux'));
        expect(asked).toContain('device_key_probe');
        expect(store.state.storageStatus).toBe('plaintext');
        expect(store.state.storageBlocked).toBe(false);
        expect(status(root)).toContain('No keyring was found on this system.');
        expect(root.querySelector('.storage-action')!.textContent).toContain('Encrypt with a passphrase');
        expect(root.querySelector('.encrypt-now')).toBeNull();
        await backend.stop();
    });

    it('on a store this device’s key opens, has no switch to turn encryption off, and says where the key is kept', async () => {
        const { load } = keyShell({ device_key_probe: true, device_key_read: K, presence_key_probe: { available: true, hardware: false, kind: 'secret-service' } });
        const { backend, root } = await page({ storageStatus: 'unlocked', deviceKey: K, keyOnly: true }, (s) => desktopKey(s, load, 'linux'));
        expect(root.querySelector('.storage-status')!.textContent).toBe('Encrypted');
        expect(status(root)).toContain('Key in your login keyring (GNOME Keyring or KWallet).');
        expect(status(root)).toContain('Readable while you are logged in.');
        // No Remove encryption, no switch, no recovery key.
        expect(root.querySelector('.storage-action')).toBeNull();
        expect(root.querySelector('.device-unlock')).toBeNull();
        expect(root.textContent).not.toContain('Remove encryption');
        // Nothing offers one; the warning says plainly there is none, and
        // what loses the key (the audit of 2026-10-26, finding 5).
        const warning = root.querySelector('.key-loss')!;
        expect(warning.textContent).toContain('there is no passphrase and no recovery key');
        expect(warning.textContent).toContain('If the system keyring is reset or lost');
        expect(root.textContent!.replace(warning.textContent!, '')).not.toMatch(/recovery key/i);
        await backend.stop();
    });

    it('a plaintext store where the keyring answers is encrypted by Encrypt now, with no question and no passphrase', async () => {
        const { asked, load } = keyShell({ device_key_probe: true, device_key_create: K, presence_key_probe: { available: false, hardware: false, kind: 'none' } });
        // The keyring answers after the start (no hold, no encryption at begin).
        const { backend, store, el, root } = await page({}, undefined, (s) => void desktopKey(s, load, 'linux'));
        await el.updateComplete;
        const now = root.querySelector<HTMLButtonElement>('.encrypt-now')!;
        expect(now.textContent).toContain('Encrypt now');
        expect(status(root)).toContain('This device can keep the key.');
        now.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.ui.state.dialog).toBeFalsy();
            expect(asked).toContain('device_key_create');
            expect(store.state.storageStatus).toBe('unlocked');
            expect(root.querySelector('.storage-status')!.textContent).toBe('Encrypted');
            expect(root.querySelector('.storage-action')).toBeNull();
        }, WAIT);
        await backend.stop();
    });

    it('says where the key is kept on each desktop, by the probe’s hardware flag', () => {
        const enclave = { available: true, hardware: true, kind: 'secure-enclave' as const };
        const acl = { available: true, hardware: false, kind: 'keychain-acl' as const };
        const hello = { available: true, hardware: true, kind: 'windows-hello' as const };
        const plain = { available: true, hardware: false, kind: 'secret-service' as const };
        expect(deviceKeyStatus('macos', enclave, true)).toBe("Key in the Secure Enclave, released with Touch ID or your password.");
        expect(deviceKeyStatus('macos', { ...enclave, hardware: false }, true)).toBe("Key in the keychain, released with Touch ID or your password.");
        expect(deviceKeyStatus('macos', acl, true)).toBe("Key in the keychain, released with Touch ID or your password.");
        expect(deviceKeyStatus('macos', enclave, false)).toBe("Key in the keychain.");
        expect(deviceKeyStatus('windows', hello, true)).toBe('Key held by Windows Hello.');
        expect(deviceKeyStatus('windows', plain, true)).toBe('Key in the Credential Manager.');
        expect(deviceKeyStatus('windows', hello, false)).toBe('Key in the Credential Manager.');
        expect(deviceKeyStatus('linux', plain, true)).toContain('Readable while you are logged in.');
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

describe('the settings categories', () => {
    afterEach(() => forgetTheme());

    /** Every page in turn: its id, its heading and the rows on it. */
    async function pages(el: Prefs) {
        const root = el.shadowRoot!;
        const ids = [...root.querySelectorAll<HTMLButtonElement>('.category')].map((c) => c.dataset.section!);
        const out: Array<{ id: string; heading: string; rows: Element[] }> = [];
        for (const id of ids) {
            await go(el, id);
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
        expect(all.map((p) => p.id)).toEqual(['accounts', 'appearance', 'chats', 'calls', 'notifications', 'privacy', 'storage', 'advanced']);
        // Notifications may be one row in a browser that cannot show any: the push state is the accounts' now.
        // Advanced in a browser tab has the log level alone of the log: no log file, and no certificates to list.
        for (const p of all) expect(p.rows.length, p.id).toBeGreaterThanOrEqual(p.id === 'notifications' ? 1 : 2);
        // Each old row by its class (or its control's group), and the page it lives on now.
        const where: Record<string, string> = {
            '[data-group="theme"]': 'appearance',
            theme: 'appearance',
            '[data-group="scale"]': 'appearance',
            '[data-group="wallpaper"]': 'appearance',
            '[data-group="language"]': 'appearance',
            'message-styling': 'chats',
            'show-stickers': 'chats',
            '[data-group="autofetch-stickers"]': 'chats',
            'chat-avatars': 'chats',
            'status-dots': 'chats',
            'network-badges': 'chats',
            'use-threads': 'chats',
            'details-pane': 'chats',
            'double-enter': 'chats',
            'contacts-first': 'privacy',
            'server-mute-lists': 'notifications',
            'preserve-history': 'privacy',
            '[data-group="call-microphone"]': 'calls',
            'mic-test': 'calls',
            'camera-test': 'calls',
            autofetch: 'storage',
            '[data-group="autofetch-max"]': 'storage',
            'keep-attachments-decrypted': 'storage',
            backup: 'storage',
            'messages-from-strangers': 'privacy',
            'send-chat-states': 'privacy',
            'send-chat-markers': 'privacy',
            'send-idle': 'privacy',
            'storage-action': 'advanced',
            'notify-throttle': 'notifications',
            '[data-group="log-level"]': 'advanced',
            version: 'advanced',
            'tacky-version': 'advanced',
            'copy-about': 'advanced',
        };
        // Each page drawn once, every row looked for on it: one page turn per
        // page, where one per row and page (some 300 renders) outran the
        // test's time on a loaded machine.
        const root = el.shadowRoot!;
        const found: Record<string, string[]> = Object.fromEntries(Object.keys(where).map((w) => [w, []]));
        for (const p of all) {
            await go(el, p.id);
            for (const what of Object.keys(where)) {
                const sel = what.startsWith('[') ? what : what === 'notify-throttle' ? '[data-group="notify-throttle"]' : `.${what}`;
                if (root.querySelector(`.card ${sel}`)) found[what]!.push(p.id);
            }
        }
        for (const [what, page] of Object.entries(where)) expect(found[what], what).toEqual([page]);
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
        // A browser tab: no tray, no sent-file copies.
        expect(sub('appearance')).toBe('Theme, accent colour, scale, wallpaper, language');
        expect(sub('chats')).toBe('Double Enter, avatars, stickers, text formatting');
        expect(sub('notifications')).toBe('Sound, combining, muted chats');
        // The mock's engine is native, which picks its own speaker.
        expect(sub('calls')).toBe('Microphone, speaker, camera, test');
        expect(sub('privacy')).toBe('Strangers, contact requests, typing, read receipts, last active, link previews, history');
        expect(sub('storage')).toBe('Auto-download, media on disk, backup');
        // happy-dom has no RTCPeerConnection, so the mock says `native`: the engine is on Advanced, About's page since 2026-10-27.
        expect(sub('advanced')).toBe('Version, build, encryption, log');
        await backend.stop();
    });

    it('opens an old page id on the page that holds its rows now, and the back step still returns to the list', async () => {
        expect(SECTION_ALIASES).toEqual({ security: 'privacy', about: 'advanced' });
        expect(sectionId('security')).toBe('privacy');
        for (const id of ['appearance', 'chats', 'calls', 'notifications', 'privacy', 'storage', 'advanced']) expect(sectionId(id)).toBe(id);
        expect(sectionId('about')).toBe('advanced');
        narrowWindow();
        const { backend, store, overlays } = await opened();
        const heading = (el: Prefs) => el.shadowRoot!.querySelector('aim-sheet')?.getAttribute('heading');
        const cases: Array<[string, string, string]> = [
            ['security', 'Privacy and security', '.contacts-first'],
            ['calls', 'Calls', '.call-devices'],
            ['chats', 'Chats', '.chat-avatars'],
            ['appearance', 'Appearance', '[data-group="theme"]'],
            ['storage', 'Data and storage', '.backup'],
            ['advanced', 'Advanced', '[data-group="log-level"]'],
            ['about', 'Advanced', '.version'],
            ['privacy', 'Privacy and security', '.messages-from-strangers'],
            ['notifications', 'Notifications', 'aim-notification-settings'],
        ];
        for (const [id, title, marker] of cases) {
            store.ui.open('preferences', { section: id });
            const el = await sheet<Prefs>(overlays, 'aim-preferences');
            expect(heading(el), id).toBe(title);
            expect(el.shadowRoot!.querySelector(marker), id).toBeTruthy();
            // The step back from a page the sheet opened on is the list, then nothing.
            expect(store.ui.back()).toBe(true);
            await el.updateComplete;
            expect(heading(el)).toBe('Preferences');
            expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
            expect(store.ui.back()).toBe(true);
            expect(store.ui.state.sheets).toEqual([]);
        }
        // An id that names nothing opens the list.
        store.ui.open('preferences', { section: 'calls-and-more' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        expect(heading(el)).toBe('Preferences');
        await backend.stop();
    });

    it('words a long git describe as tag, commits since and hash, so a tagged build names its commit', () => {
        expect(describeLabel('v1.0.0-beta4-0-g7cf64163')).toBe('v1.0.0-beta4 · 7cf64163');
        expect(describeLabel('v0.4.4-3-g1a2b3c4-dirty')).toBe('v0.4.4 +3 · 1a2b3c4-dirty');
        expect(describeLabel('v1.0.0-beta4-0-g7cf64163-dirty')).toBe('v1.0.0-beta4 · 7cf64163-dirty');
        expect(describeLabel('1a2b3c4d')).toBe('1a2b3c4d');
        expect(describeLabel('unknown')).toBe('unknown');
    });

    it("shows what this build is on About, each line copied with a tap, and all of them as one text", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences', { section: 'about' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const value = (cls: string) => root.querySelector(`.about .${cls} .value`)?.textContent?.trim();
        const rows = [...root.querySelectorAll('.about .row.info')];
        // The version and libtacky drawn; the commit, the build date, where it
        // runs and a working media engine in Copy all alone (the review of
        // 2026-10-27).
        expect(rows.map((r) => r.querySelector('.title')?.textContent?.trim())).toEqual(['Version', 'libtacky']);
        expect(rows.every((r) => r.querySelector('.value.mono'))).toBe(true);
        expect(root.querySelector('.about .commit, .about .build-date, .about .runs-in, .about .media-fixed')).toBeNull();
        expect(value('version')).toMatch(/^\d+\.\d+/);
        // A long git describe as describeLabel shows it -- the tag, the
        // commits since and the hash, or a bare hash -- or "unknown" where the
        // build could not say. Every form names the commit, a build on a tag too.
        const described = /^((\S+)( \+\d+)? · )?[0-9a-f]{7,}(-dirty)?$|^unknown$/;
        expect(value('tacky-version')).toMatch(described);

        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue(undefined);
        root.querySelector<HTMLButtonElement>('.about .tacky-version')!.click();
        expect(copy).toHaveBeenLastCalledWith(value('tacky-version'));
        root.querySelector<HTMLButtonElement>('.copy-about')!.click();
        const lines = copy.mock.lastCall![0].split('\n');
        expect(lines.map((l: string) => l.split(':')[0])).toEqual([`another.im ${value('version')}`, 'Commit', 'libtacky', 'Built', 'Media engine', 'Runs in']);
        expect(lines[1]!.slice('Commit: '.length)).toMatch(described);
        expect(lines[2]).toBe(`libtacky: ${value('tacky-version')}`);
        expect(lines[3]).toMatch(/^Built: \d{4}-\d\d-\d\d \d\d:\d\dZ$/);
        // The mock answers `media status` as the desktop shell does.
        expect(lines[4]).toBe('Media engine: webrtc (libwebrtc)');
        expect(lines[5]).toBe('Runs in: browser');
        await backend.stop();
    });

    // The update check runs on every desktop (macos-18, windows-9): the
    // same line, worded after the way the build is updated.
    it.each([
        ['macos', 'download', 'Download it from the release page.'],
        ['windows', 'download', 'Download it from the release page.'],
        ['appimage', 'download', 'Download it from the release page.'],
        ['flatpak', 'download', 'Download it from the release page.'],
        ['linux', 'packages', "Update it with your system's package manager."],
    ] as const)("says on About when the %s app's update check heard of a newer version, and opens its page", async (kind, how, says) => {
        const g = globalThis as { __TAURI_INTERNALS__?: unknown };
        const url = 'https://dev.another.im/another-im/anotherim-js/releases/tag/v0.7.21';
        const asked: Array<[string, unknown]> = [];
        g.__TAURI_INTERNALS__ = {
            invoke: async (cmd: string, args: unknown) => {
                asked.push([cmd, args]);
                if (cmd === 'update_status') return { current: '0.7.20', latest: 'v0.7.21', newer: true, url, how };
                if (cmd === 'build_kind') return kind;
                return undefined;
            },
            transformCallback: () => 0,
        };
        try {
            const { backend, store, overlays } = await opened();
            store.ui.open('preferences', { section: 'about' });
            const el = await sheet<Prefs>(overlays, 'aim-preferences');
            const row = await vi.waitFor(async () => {
                await el.updateComplete;
                const r = el.shadowRoot!.querySelector<HTMLElement>('.about .update-available');
                expect(r).not.toBeNull();
                return r!;
            }, WAIT);
            expect(row.textContent).toContain('another.im 0.7.21 is available');
            expect(row.textContent).toContain(says);
            row.click();
            await vi.waitFor(() => expect(asked).toContainEqual(['link_open', { url }]), WAIT);
            await backend.stop();
        } finally {
            delete g.__TAURI_INTERNALS__;
        }
    });

    it('draws no update line where the shell knows of nothing newer (macos-18)', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences', { section: 'about' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.about .update-available')).toBeNull();
        await backend.stop();
    });

    it("names the Android app's build on About, free or with Google Play services", async () => {
        const g = globalThis as { AndroidShell?: unknown };
        await expect(buildKindOf()).resolves.toBe('');
        try {
            for (const [kind, plain] of [
                ['gms', 'Android app (gms)'],
                ['free', 'Android app (free)'],
                ['', 'Android app'],
            ]) {
                const { backend, store, overlays } = await opened();
                g.AndroidShell = fakeAndroidShell({ buildKind: () => kind });
                await expect(buildKindOf()).resolves.toBe(kind);
                store.ui.open('preferences', { section: 'about' });
                const el = await sheet<Prefs>(overlays, 'aim-preferences');
                // Where it runs is in Copy all, no longer a row of its own.
                const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue(undefined);
                await vi.waitFor(async () => {
                    await el.updateComplete;
                    el.shadowRoot!.querySelector<HTMLButtonElement>('.copy-about')!.click();
                    expect(copy.mock.lastCall![0].split('\n').at(-1)).toBe(`Runs in: ${plain}`);
                }, WAIT);
                expect(el.shadowRoot!.querySelector('.about .runs-in')).toBeNull();
                delete g.AndroidShell;
                await backend.stop();
            }
        } finally {
            delete g.AndroidShell;
        }
    });

    it("names the reason on About when the build's media backend would not open", async () => {
        const { backend, store, overlays } = await opened();
        vi.spyOn(store.api.wire.media, 'status').mockResolvedValue({
            backend: '',
            requested: 'webrtc',
            reason: 'media backend webrtc would not open: its native binding is not in this build',
            fallback: false,
        } as never);
        store.ui.open('preferences', { section: 'about' });
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        await quiet(store);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.about .media-fixed .value')?.textContent?.trim()).toBe(
            'unavailable: media backend webrtc would not open: its native binding is not in this build',
        );
        await backend.stop();
    });

    it('says why there is no media engine when none would open, and words the copy text in English', () => {
        expect(
            aboutText([
                { key: 'version', label: 'Versioon', value: '0.3.7' },
                { key: 'commit', label: 'Commit', value: '9cfca05-dirty' },
                { key: 'tacky', label: 'libtacky', value: 'v1.0.0-alpha10-4-gb23ac55c' },
                { key: 'built', label: 'Ehitatud', value: '2026-10-10 08:12Z' },
                { key: 'engine', label: 'Meediamootor', value: 'pole saadaval: x', plain: 'unavailable: media backend webrtc would not open' },
                { key: 'runs-in', label: 'Töötab', value: 'Androidi rakendus', plain: 'Android app' },
            ]),
        ).toBe(
            [
                'another.im 0.3.7',
                'Commit: 9cfca05-dirty',
                'libtacky: v1.0.0-alpha10-4-gb23ac55c',
                'Built: 2026-10-10 08:12Z',
                'Media engine: unavailable: media backend webrtc would not open',
                'Runs in: Android app',
            ].join('\n'),
        );
    });

    it('draws a stroked outline glyph for each category', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<Prefs>(overlays, 'aim-preferences');
        const glyphs = [...el.shadowRoot!.querySelectorAll('.category .glyph svg')];
        expect(glyphs.map((g) => g.getAttribute('data-icon'))).toEqual(['login', 'palette', 'chatBubble', 'call', 'notifications', 'shield', 'hardDrive', 'wrench']);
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
        await go(el, 'appearance');
        const select = root.querySelector<HTMLSelectElement>('.appearance select[data-group="language"]')!;
        expect([...select.querySelectorAll('option')].map((o) => o.textContent?.trim())).toEqual([
            'System default',
            'English',
            'Eesti',
            'Українська',
            'Русский',
            'Español',
        ]);
        expect(select.querySelector('option[selected]')?.getAttribute('value')).toBe('');
        expect(root.querySelector('.appearance label.choice .sub')?.textContent).toContain('System default is English');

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
        await go(el, 'advanced');
        await quiet(store);
        await el.updateComplete;
        return { backend, el, root: el.shadowRoot! };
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
        ['StrongBox and the presence key', { strongBox: true }, true, "Key in StrongBox, released with your screen lock or fingerprint."],
        ['StrongBox, not split yet', { strongBox: true }, false, "Key in StrongBox."],
        ['the Keystore and the presence key', { strongBox: false }, true, 'Key in the Android Keystore, released with your screen lock or fingerprint.'],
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
            // The warning: the screen lock where it guards the key, else the key lost (finding 5).
            const warning = root.querySelector('.key-loss')!;
            expect(warning.textContent).toContain(split && o.hardware !== false ? 'Turning off the screen lock' : 'If that key is lost');
            expect(root.textContent!.replace(warning.textContent!, '')).not.toMatch(/recovery key|Remove encryption/i);
            expect(s.actions).toEqual([]);
            await backend.stop();
        });
    }

    it('Privacy offers Lock now where the messages open again with the person, and it asks the shell (the Kraken-style lock, 2026-10-27)', async () => {
        const s = keystoreShell();
        let locks = 0;
        (s as { lockNow?: () => void }).lockNow = () => void locks++;
        const { backend, el, root } = await page('unlocked', keyOnly(true));
        expect(root.textContent).toContain('Your messages close when the phone locks and reopen when you unlock it.');
        await go(el, 'privacy');
        await el.updateComplete;
        const row = root.querySelector('.lock-now')!;
        expect(row.textContent).toContain('Lock now');
        (row.querySelector('button') ?? (row as HTMLElement)).click();
        await vi.waitFor(() => expect(locks).toBe(1), WAIT);
        sessionStorage.clear();
        await backend.stop();
        // Not on a phone with no secure lock screen, nor on a store not split.
        for (const [o, split] of [[{ hardware: false }, true], [{}, false]] as const) {
            keystoreShell(o);
            const other = await page('unlocked', keyOnly(split));
            await go(other.el, 'privacy');
            await other.el.updateComplete;
            expect(other.root.querySelector('.lock-now')).toBeNull();
            await other.backend.stop();
        }
    });

    it('on a phone that keeps the key, a plaintext store offers Encrypt now, which asks the shell', async () => {
        const s = keystoreShell();
        const { backend, root } = await page('plaintext');
        const now = root.querySelector<HTMLButtonElement>('.storage-action.encrypt-now')!;
        expect(now.textContent).toContain('Encrypt now');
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
