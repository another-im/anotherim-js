// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { preferences } from '../src/state/preferences.js';
import { currentPalette, followsSystem, followSystem, forgetPalette, systemPalette } from '../src/state/theme.js';
import { clearWallpaperImage, setWallpaperKind, wallpaperImage, wallpaperKind } from '../src/state/wallpaper.js';
import { chooseScale, currentScale } from '../src/state/scale.js';
import { LANGUAGE_KEY } from '../src/i18n/index.js';
import { menuItems } from '../src/views/menus.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { clampListWidth } from '../src/views/pane-divider.js';
import { fakeBackend } from './fake-transport.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimPalettePicker } from '../src/views/palette-picker.js';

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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Prefs = HTMLElement & { updateComplete: Promise<unknown> };

/** The category page `id` in front: from the list, or from another page by way of Back. */
async function go(el: Prefs, id: string) {
    const root = el.shadowRoot!;
    root.querySelector<HTMLButtonElement>('.back')?.click();
    await el.updateComplete;
    root.querySelector<HTMLButtonElement>(`.category[data-section="${id}"]`)!.click();
    await el.updateComplete;
}

describe('the preferences sheet', () => {
    afterEach(() => forgetPalette());

    it('opens from the app menu, and each option writes its setting at once', async () => {
        const { backend, store, overlays } = await opened();
        await wait(30);
        menuItems('app', {}, store).find((i) => i.label === 'Preferences…')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'chats');
        // A segmented control for the short lists, a select for the log's six levels.
        const checked = (group: string) =>
            root.querySelector(`.seg[data-group="${group}"] [aria-checked="true"]`)?.getAttribute('data-value');
        expect(checked('autofetch')).toBe('contacts');
        expect(checked('autofetch-max')).toBe('5242880');

        root.querySelector<HTMLButtonElement>('[data-group="autofetch"] [data-value="never"]')!.click();
        root.querySelector<HTMLButtonElement>('[data-group="autofetch-max"] [data-value="0"]')!.click();
        await wait(20);
        await el.updateComplete;
        expect(checked('autofetch')).toBe('never');
        expect(await store.api.settingGet('attachment_autofetch')).toBe('never');
        expect(await store.api.settingGet('attachment_autofetch_max')).toBe('0');

        const avatars = () => root.querySelector<HTMLButtonElement>('.chat-avatars')!;
        expect(avatars().getAttribute('role')).toBe('switch');
        expect(avatars().getAttribute('aria-checked')).toBe('true');
        avatars().click();
        await wait(20);
        await el.updateComplete;
        expect(await store.api.settingGet('chat_avatars')).toBe('0');
        expect(avatars().getAttribute('aria-checked')).toBe('false');

        // MEDIA.md §0.2, §5.3 and §5.4: the three switches, each at its
        // default -- the foreign-server one on the Chats page, keeping
        // attachments decrypted (off) and strangers on the Privacy page.
        const sw = (cls: string) => root.querySelector<HTMLButtonElement>(`.${cls}`)!;
        expect(root.querySelector('.decrypt-on-the-fly')).toBeNull();
        expect(sw('autofetch-foreign').getAttribute('aria-checked')).toBe('false');
        sw('autofetch-foreign').click();
        await wait(20);
        await el.updateComplete;
        expect(await store.api.settingGet('attachment_autofetch_foreign')).toBe('1');
        expect(sw('autofetch-foreign').getAttribute('aria-checked')).toBe('true');

        await go(el, 'privacy');
        expect(sw('messages-from-strangers').getAttribute('aria-checked')).toBe('false');
        const keep = () => root.querySelector<HTMLButtonElement>('.privacy .keep-attachments-decrypted')!;
        expect(keep().getAttribute('role')).toBe('switch');
        expect(keep().getAttribute('aria-checked')).toBe('false');
        expect(root.querySelector('.privacy')!.textContent).toContain('Keep attachments decrypted on disk');
        sw('messages-from-strangers').click();
        keep().click();
        await wait(20);
        await el.updateComplete;
        expect(await store.api.settingGet('messages_from_strangers')).toBe('1');
        expect(await store.api.settingGet('keep_attachments_decrypted')).toBe('1');
        expect(sw('messages-from-strangers').getAttribute('aria-checked')).toBe('true');
        expect(keep().getAttribute('aria-checked')).toBe('true');
        keep().click();
        await wait(20);
        await el.updateComplete;
        expect(await store.api.settingGet('keep_attachments_decrypted')).toBe('0');
        expect(keep().getAttribute('aria-checked')).toBe('false');

        await go(el, 'advanced');
        // happy-dom's select.value does not follow the options' selectedness; the attribute does.
        expect(root.querySelector('select[data-group="log-level"] option[selected]')?.getAttribute('value')).toBe('warning');
        const level = root.querySelector<HTMLSelectElement>('select[data-group="log-level"]')!;
        level.value = 'debug';
        level.dispatchEvent(new Event('change'));
        await wait(20);
        expect(await store.api.settingGet('log_level')).toBe('debug');
        await backend.stop();
    });

    it('offers the conversation details in a window or a side panel, the window by default', async () => {
        const { store, overlays } = await opened();
        await wait(30);
        menuItems('app', {}, store).find((i) => i.label === 'Preferences…')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'chats');
        const checked = () => root.querySelector('.chats .seg[data-group="details-pane"] [aria-checked="true"]')?.getAttribute('data-value');
        expect(checked()).toBe('modal');
        root.querySelector<HTMLButtonElement>('[data-group="details-pane"] [data-value="sidebar"]')!.click();
        await wait(20);
        await el.updateComplete;
        expect(checked()).toBe('sidebar');
        expect(await store.api.settingGet('details_pane')).toBe('sidebar');
    });

    it('hides what a browser has no use for: the log file, native loggers; and offers no media backend choice', async () => {
        const { backend, store, overlays } = await opened();
        await wait(30);
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        await wait(30);
        await el.updateComplete;
        const root = el.shadowRoot!;
        await go(el, 'advanced');
        expect(root.querySelector('.log-to-file')).toBeFalsy();
        // The mock's get_native_level errors, which is what says there are none.
        expect(preferences(store).nativeLogs).toBe(false);
        expect(root.querySelector('.log-native')).toBeFalsy();
        // happy-dom has no RTCPeerConnection, so the mock says `native`.
        expect(store.state.mediaEngine).toBe('native');
        await go(el, 'calls');
        expect(root.querySelector('.calls')).toBeTruthy();
        // Not a choice: the shell is built for libwebrtc (ROBOTS.md §10.80).
        expect(root.querySelector('.media-fixed')?.textContent).toContain('libwebrtc');
        expect(root.querySelector('.media-running')).toBeFalsy();
        expect(root.querySelectorAll('.calls .seg, .calls select').length).toBe(0);
        // The categories, in the list's order, each page the cards the
        // one-column page had (the app's certificates, CERTPIN, under
        // Security beside the lock).
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect([...root.querySelectorAll('.category .title')].map((c) => c.textContent?.trim())).toEqual([
            'Appearance',
            'Chats',
            'Calls',
            'Privacy',
            'Security',
            'Storage',
            'Advanced',
            'About',
        ]);
        const labels = () => [...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'));
        await go(el, 'security');
        expect(labels()).toEqual(['Lock and encryption', 'Certificates']);
        await go(el, 'storage');
        expect(labels()).toEqual(['Backup']);
        await go(el, 'advanced');
        expect(labels()).toEqual(['Diagnostics']);
        await go(el, 'about');
        expect(root.querySelector('.about .version .value')?.textContent?.trim()).toMatch(/^\d+\.\d+/);
        await backend.stop();
    });

    it('lists the categories with their glyphs, opens one under its own heading with Back to the list, and opens straight on a page given a section', async () => {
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
        expect(heading()).toBe('Privacy');
        expect(root.querySelector('.card.privacy')).toBeTruthy();
        expect(root.querySelector('.category')).toBeNull();
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(heading()).toBe('Preferences');
        expect(root.querySelectorAll('.category')).toHaveLength(8);
        store.ui.closeAll();
        store.ui.open('preferences', { section: 'about' });
        const again = await sheet<Prefs>(overlays, 'aim-preferences');
        expect(again.shadowRoot!.querySelector('aim-sheet')?.getAttribute('heading')).toBe('About');
        expect(again.shadowRoot!.querySelector('.card.about')).toBeTruthy();
        await backend.stop();
    });

    it('picks a palette by hand: the pressed swatch, the name and the preview move; the switch goes back to the system', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'appearance');
        const picker = root.querySelector<AimPalettePicker>('aim-palette-picker')!;
        await picker.updateComplete;
        const pr = picker.shadowRoot!;
        const pressed = () => [...pr.querySelectorAll('.swatch[aria-pressed="true"]')].map((b) => b.getAttribute('data-palette'));
        const follow = () => root.querySelector<HTMLButtonElement>('.follow-system')!;

        // Ten swatches, one per palette, five light and five dark, each a button drawn in its own colours and named.
        const swatches = pr.querySelectorAll<HTMLButtonElement>('.swatch');
        expect(swatches).toHaveLength(10);
        expect(pr.querySelectorAll('.set.light .swatch')).toHaveLength(5);
        expect(pr.querySelectorAll('.set.dark .swatch')).toHaveLength(5);
        for (const b of swatches) {
            expect(b.tagName).toBe('BUTTON');
            expect(b.getAttribute('data-theme')).toBe(b.getAttribute('data-palette'));
        }
        expect(pr.querySelector('.swatch[data-palette="wechat"]')?.getAttribute('aria-label')).toBe('WeChat');
        expect(pr.querySelector('.swatch[data-palette="duck"]')?.getAttribute('aria-label')).toBe('Duck');
        // Nothing picked: twilight is the pressed one, and the switch is off.
        expect(followsSystem()).toBe(false);
        expect(pressed()).toEqual(['twilight']);
        expect(follow().getAttribute('aria-checked')).toBe('false');

        pr.querySelector<HTMLButtonElement>('.swatch[data-palette="plum"]')!.click();
        await el.updateComplete;
        await picker.updateComplete;
        expect(document.documentElement.dataset.theme).toBe('plum');
        expect(followsSystem()).toBe(false);
        expect(pressed()).toEqual(['plum']);
        expect(pr.querySelector('.name')?.textContent).toContain('Plum');
        expect(pr.querySelector('.preview')?.getAttribute('data-theme')).toBe('plum');
        expect(follow().getAttribute('aria-checked')).toBe('false');

        pr.querySelector<HTMLButtonElement>('.swatch[data-palette="duck"]')!.click();
        await picker.updateComplete;
        expect(pressed()).toEqual(['duck']);
        expect(currentPalette()).toBe('duck');

        // The switch turns following the system on, and the pressed swatch is the system's.
        follow().click();
        await el.updateComplete;
        await picker.updateComplete;
        expect(followsSystem()).toBe(true);
        expect(pressed()).toEqual([systemPalette()]);
        expect(follow().getAttribute('aria-checked')).toBe('true');
        // And off again keeps the palette in force, by hand.
        follow().click();
        await el.updateComplete;
        expect(followsSystem()).toBe(false);
        expect(currentPalette()).toBe(systemPalette());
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

    it('offers the chat wallpaper: three kinds, the picture through the file chooser, and a way to forget it', async () => {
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
            expect(picture().querySelector('.title')?.textContent).toBe('Choose a picture…');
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
            picture().click();
            expect(clicks).toHaveBeenCalledTimes(2);

            // A picture the chooser handed over, refused first, then taken.
            await el.takeWallpaper(new Blob(['x']), async () => 'nope');
            await el.updateComplete;
            expect(picture().classList.contains('refused')).toBe(true);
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

            // Now "Picture" is a switch like the others, and forgetting drops to the pattern.
            seg('pattern').click();
            await el.updateComplete;
            expect(checked()).toBe('pattern');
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

    it('draws the PIN and the passphrase in one card, the lock first, the privacy rules and the backup apart', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        await wait(30);
        await el.updateComplete;
        const root = el.shadowRoot!;
        await go(el, 'security');
        const pin = root.querySelector<HTMLElement>('.set-pin')!;
        const passphrase = root.querySelector<HTMLElement>('.storage-action')!;
        expect(pin.textContent).toContain('Set a PIN');
        expect(passphrase.textContent).toContain('Encrypt local storage');
        const both = pin.closest('.card')!;
        expect(passphrase.closest('.card')).toBe(both);
        expect(both.getAttribute('aria-label')).toBe('Lock and encryption');
        // The old classes still name it, for whatever selects by them.
        expect(both.matches('.lock.storage')).toBe(true);
        expect(both.querySelector('header .desc')?.textContent).toContain('A PIN guards the screen; a passphrase encrypts the data on disk.');
        const rows = [...both.querySelectorAll('.row')];
        expect(rows.indexOf(pin.closest('.row')!)).toBeLessThan(rows.indexOf(passphrase.closest('.row')!));
        await go(el, 'privacy');
        expect(root.querySelector('.messages-from-strangers')!.closest('.card')!.getAttribute('aria-label')).toBe('Privacy');
        expect(root.querySelector('.blocked-contacts')!.closest('.card')!.getAttribute('aria-label')).toBe('Privacy');
        await go(el, 'storage');
        expect(root.querySelector('.backup')!.closest('.card')!.getAttribute('aria-label')).toBe('Backup');
        await backend.stop();
    });

    it('asks before requesting encryption, and offers to cancel it once pending', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        await go(el, 'security');
        const action = () => root.querySelector<HTMLButtonElement>('.storage-action')!;
        expect(action().textContent).toContain('Encrypt local storage');
        action().click();
        const d = store.ui.state.dialog!;
        expect(d.type === 'confirm' && d.text).toContain('no way to recover');
        if (d.type === 'confirm') d.resolve(true);
        await wait(50);
        await el.updateComplete;
        expect(store.state.storageStatus).toBe('pending-encrypt');
        expect(store.state.storageBlocked).toBe(false);
        expect(action().textContent).toContain('Cancel pending encryption');
        action().click();
        await wait(50);
        expect(store.state.storageStatus).toBe('plaintext');
        await backend.stop();
    });
});

describe('the language row', () => {
    afterEach(() => localStorage.removeItem(LANGUAGE_KEY));

    it('offers System default and the seven languages named in themselves; a pick is kept in this browser and reloads the page', async () => {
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
            'Latviešu',
            'Lietuvių',
            'Українська',
            'Русский',
            'Suomi',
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
    afterEach(() => forgetPalette());

    it('is not a shortcut of the app any more: the palette stays, the browser keeps its key', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        followSystem();
        const from = currentPalette();
        const taken = dispatchShortcut(new KeyboardEvent('keydown', { key: 't', ctrlKey: true }), store);
        expect(taken).toBe(false);
        expect(currentPalette()).toBe(from);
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
