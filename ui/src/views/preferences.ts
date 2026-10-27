import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { onStoreOpen } from '../state/store.js';
import {
    AUTOFETCH,
    AUTOFETCH_FOREIGN,
    FILE_TRANSFER_P2P,
    AUTOFETCH_MAX,
    KEEP_DECRYPTED,
    PRESERVE_HISTORY,
    preservesHistory,
    MESSAGES_FROM_STRANGERS,
    CHAT_AVATARS,
    DETAILS_PANE,
    ROOM_MEMBERS,
    LOG_LEVEL,
    LOG_NATIVE,
    LOG_TO_FILE,
    MESSAGE_STYLING,
    SHOW_STICKERS,
    USE_THREADS,
    ENTER_MODE,
    STATUS_DOTS,
    NETWORK_BADGES,
    preferences,
    type Preferences,
} from '../state/preferences.js';
import { keyLossText, storageControl, type StorageControl } from '../state/storage.js';
import { desktopKey, type DesktopKey, type DesktopOs, type PresenceProbe } from '../state/desktop-key.js';
import { shortJid, sizeText } from './format.js';
import { outbox, type Outbox } from '../state/outbox.js';
import { chooseTheme, currentTheme, followSystem, followsSystem, onThemeChange } from '../state/theme.js';
import { SCALES, chooseScale, currentScale, onScaleChange } from '../state/scale.js';
import {
    WallpaperError,
    chooseWallpaperImage,
    clearWallpaperImage,
    onWallpaperChange,
    setWallpaperKind,
    wallpaperImage,
    wallpaperKind,
    type Wallpaper,
} from '../state/wallpaper.js';
import { LANGUAGE_NAMES, SUPPORTED, chooseLanguage, storedLanguage, systemLanguage, t, type Language } from '../i18n/index.js';
import { deliveryLine, stayConnectedRow } from './delivery-sheet.js';
import { deliveryOf } from '../state/delivery.js';
import { accountsState } from '../state/accounts.js';
import { ownPresence } from '../state/own-presence.js';
import { accountLine } from './account-menu.js';
import './sticker-packs-sheet.js';
import './account-fields.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { contribute } from './menus.js';
import { shortcut } from './shortcuts.js';
import { trayOf } from '../state/tray.js';
import { closeThisWindow } from '../state/windows.js';
import { windowFrameRows } from './window-controls.js';
import { installPrompt } from '../state/install.js';
import { registerSheet } from './sheets/registry.js';
import { modules } from '../edition.js';
import { CONTACTS_FIRST, contactsFirst } from '../state/presence-gate.js';
import { SEND_CHAT_STATES } from '../state/typing.js';
import { SEND_IDLE } from '../state/idle.js';
import { SERVER_MUTE_LISTS, serverMuteLists } from '../state/push.js';
import { SCREEN_PROTECT, screenProtectKind, screenProtected, setScreenProtected } from '../state/screen-protect.js';
import { pushOf } from './notifications-sheet.js';
import './avatar.js';
import { certificates, certificatesByBrowser } from '../state/certificates.js';
import type { CertificateTrust, MediaStatus } from '../protocol/generated/api.js';
import { certificateSummary } from './certificate-prompt.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, blockRow, card, chevron, choiceRow, infoRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { icon, type IconName } from './icon.js';
import { callDevices, type DevicesState } from '../state/call-devices.js';
import './theme-picker.js';
import './device-test.js';
import { NARROW, dialogLayout } from './sheet.js';
import { androidShell } from '../state/android-shell.js';
import './sheets/log-view.js';
import { errorText } from '../state/observable.js';

/** One page of the settings: what the list calls it, and its cards. */
interface Section {
    id: string;
    title: string;
    subtitle: string;
    icon: IconName;
    cards: () => unknown[];
}

// Stored rather than announced, so asked for each time the store opens; the
// log switches are pushed to the backend from there too. A backend stopped
// while the read is on its way (a window closing) refuses the rest: said,
// not left an unhandled rejection.
onStoreOpen(
    (store) =>
        void preferences(store)
            .refresh()
            .catch((err: unknown) => console.warn('anotherim: the preferences could not be read:', err instanceof Error ? err.message : String(err))),
);
// The bound on the kept copies of sent files (`state/outbox.ts`), applied
// at start and after each upload that succeeds; a no-op in a browser tab.
onStoreOpen((store) => outbox(store).start());

// Ctrl+Q in the desktop shell. In the main window it quits the app (the
// tray's Quit does the same): with "Stay connected when closed" on, closing
// the window no longer ends the app, so the key is how to. In a window
// beside the main one it closes that window alone, as its close button
// does, and the others stay (state/windows.ts). Not ours in a browser or on
// Android, where there is no tray.
shortcut('Ctrl+Q', (_e, store) => {
    const tray = trayOf(store);
    if (!tray) return false;
    if (closeThisWindow()) return;
    void tray.quit();
});

// "Install app", last on the menu, only while the browser has offered to
// install the page (`state/install.ts`): never in the Tauri shells, never
// once installed or when running as the installed app.
contribute('settings', 900, () => {
    const p = installPrompt();
    return [p?.available && { label: t('Install app'), icon: 'download', separator: true, run: () => void p.install() }];
});

// No Ctrl+T here any more (the user, 2026-09-28: the palette "changes by its
// own, randomly"): in a browser tab that key is the new-tab shortcut, and in
// the desktop shell a stray press walked the palette one step along with
// nothing to say why. A theme is picked in the Appearance card only.

// Built at import time, which is fine: main.ts has the catalogue in force
// before any view module is evaluated, and a new pick reloads the page.
const AUTOFETCH_OPTIONS = [
    { label: t('Everyone'), value: 'everyone' },
    { label: t('Contacts'), value: 'contacts' },
    { label: t('Never'), value: 'never' },
];

// The interface scale's four steps (`state/scale.ts`), labelled in per cent; a number is no one's word to translate.
const SCALE_OPTIONS = SCALES.map((value) => ({ label: `${value}%`, value }));

// The chat wallpaper's three kinds, as `AppSettingsPage.qml` names them.
const WALLPAPER_OPTIONS: ReadonlyArray<{ label: string; value: Wallpaper }> = [
    { label: t('Pattern'), value: 'pattern' },
    { label: t('Plain'), value: 'plain' },
    { label: t('Picture'), value: 'image' },
];

const MAX_OPTIONS = [
    { label: t('1 MB'), value: '1048576' },
    { label: t('5 MB'), value: '5242880' },
    { label: t('25 MB'), value: '26214400' },
    { label: t('Unlimited'), value: '0' },
];

/** The bound on the kept copies of sent files, in bytes (`SENT_FILES_CAP`). */
const SENT_FILES_CAP_OPTIONS = [
    { label: t('128 MB'), value: String(128 * 1024 * 1024) },
    { label: t('512 MB'), value: String(512 * 1024 * 1024) },
    { label: t('2 GB'), value: String(2 * 1024 * 1024 * 1024) },
    { label: t('8 GB'), value: String(8 * 1024 * 1024 * 1024) },
];

/**
 * "System default" first, then the seven languages each named in itself,
 * never translated: a reader who cannot read the current language finds
 * their own by its own name.
 */
const LANGUAGE_OPTIONS: ReadonlyArray<{ label: string; value: Language | '' }> = [
    { label: t('System default'), value: '' },
    ...SUPPORTED.map((l) => ({ label: LANGUAGE_NAMES[l], value: l })),
];

/**
 * tacky's levels, less `fatal`: a log holding only what killed the process
 * has nothing to say about how it got there. The Qt and Tk clients offer the
 * same six.
 */
const LEVEL_OPTIONS = [
    { label: t('Verbose'), value: 'verbose' },
    { label: t('Debug'), value: 'debug' },
    { label: t('Info'), value: 'info' },
    { label: t('Warning'), value: 'warning' },
    { label: t('Error'), value: 'error' },
    { label: t('Off'), value: 'none' },
];

/**
 * The preferences that belong to the app rather than to an account:
 * `AppSettingsPage.qml`, as the `preferences` sheet. Categories, each a
 * page of cards (`settings-rows.ts`): Chats and appearance, Calls (the
 * devices, and a check of each), Notifications, Privacy and security (the
 * privacy rules with the contacts-first switch, then encryption and
 * screenshot protection), Data and storage (auto-download, sent
 * files, backup), Advanced (the log, the app's certificates), About.
 *
 * Two layouts of the same pages (the user, 2026-10-12: "quickly rework
 * settings UI", after a reference picture): on a desktop window a large
 * dialog, the categories down a column on the left, each an outline glyph
 * and its name, the one in front filled and edged in the accent, its page
 * on the right under a title in the accent, a card a section under a small
 * upper-case heading (`.settings.paned`); at phone width and in the Android
 * app the list of categories, each opening its page with Back, as before.
 * The split is the shell's own 720px (`app-shell.ts`), and the Android app
 * is always the list. The settings are the app's, not an account's, so the
 * dialog has no account in it.
 * Certificates is the app's own list (CERTPIN, `setting certificates`): what
 * the user accepted for the requests that belong to no account -- the
 * sign-in broker, the directory lookup -- beside each account's own in its
 * settings. Each control writes as it is picked, so there is no Save; a
 * control follows the setting rather than the click, so a write that never
 * lands leaves the row where it was.
 *
 * What does not apply in a browser is left out rather than shown dead: the
 * log file only in the desktop shell, the tray icon's switch only where
 * the system can show one, the native WebRTC loggers only where the backend has them, the media
 * engine only where the backend does a call's media itself.
 */
@customElement('aim-preferences')
export class AimPreferences extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 640px;
                --sheet-body: var(--background);
                --pad: var(--gutter);
            }

            /* The reason a picture was refused, on the row that offered it. */
            .row.refused .sub {
                color: var(--negative);
            }

            kbd {
                font: inherit;
                font-size: var(--font-size-small);
                padding: 0 4px;
                border-radius: 4px;
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
            }

            /* The category list: a row per page, its glyph in a small
               square ahead of the words, the chevron after -- the one shape
               Telegram's settings list has, in this page's own rows. */
            .row.category {
                gap: 12px;
            }

            .category .glyph {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--accent);
            }

            /* Back, at the head of a category's page, ahead of its title. */
            .back {
                margin-right: 4px;
            }

            /* Settings, Accounts: each account with its picture and its dot. */
            .account-row .face {
                position: relative;
                flex: 0 0 auto;
                display: flex;
                line-height: 0;
            }

            .account-row .dot {
                position: absolute;
                right: -1px;
                bottom: -1px;
                width: 11px;
                height: 11px;
                border-radius: 50%;
                border: 2px solid var(--background);
                background: var(--text-dim);
            }

            .account-row .dot--good {
                background: var(--positive);
            }

            .account-row .dot--recent {
                background: var(--presence-recent, var(--positive));
            }

            .account-row .dot--busy {
                background: var(--warning);
            }

            .account-row .dot--bad {
                background: var(--negative);
            }

            .delivery--warn .sub {
                color: var(--warning);
            }

            /* An account's page: back to the list, its name and address. */
            .account-head {
                display: flex;
                align-items: center;
                gap: 12px;
                min-width: 0;
            }

            .back-accounts {
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }

            .account-title {
                display: grid;
                min-width: 0;
                font-weight: 600;
                overflow-wrap: anywhere;
            }

            /* The phone's account page: its address under the sheet's title. */
            .account-jid {
                margin: -4px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            .account-title .dim {
                font-weight: normal;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            /* The search atop the categories, as the chat list's. */
            .search-box {
                display: flex;
                align-items: center;
                gap: 8px;
                height: 36px;
                padding: 0 10px;
                border-radius: var(--radius-card);
                background: var(--field);
                color: var(--text-dim);
            }

            .search-box:focus-within {
                box-shadow: 0 0 0 2px var(--accent);
            }

            .search {
                flex: 1;
                min-width: 0;
                padding: 0;
                border: 0;
                background: transparent;
                color: var(--text-primary);
                font: inherit;
                outline: none;
            }

            .side .search-box {
                margin: 0 4px 12px;
            }

            /* What a search left: each page's matching cards under its title. */
            .results {
                display: flex;
                flex-direction: column;
                gap: 20px;
            }

            .group-title {
                margin: 0 0 8px;
                font-size: var(--font-size-small);
                font-weight: 600;
                letter-spacing: 0.4px;
                text-transform: uppercase;
                color: var(--text-dim);
            }

            .no-results {
                margin: 8px 0;
                color: var(--text-dim);
            }

            .search-miss {
                display: none !important;
            }

            /* The desktop dialog: a large card, the categories on the left. */
            aim-sheet.dialog {
                --sheet-width: 1180px;
                --sheet-height: min(860px, 100%);
                --sheet-body: var(--surface);
            }

            .dlg {
                display: flex;
                flex: 1 1 auto;
                min-height: 0;
            }

            .side {
                flex: 0 0 280px;
                display: flex;
                flex-direction: column;
                gap: 4px;
                padding: 28px 16px;
                border-right: var(--hairline-width) solid var(--hairline);
                overflow-y: auto;
            }

            .side-title {
                margin: 0 14px 16px;
                font-size: var(--font-size-large);
                font-weight: 600;
            }

            .nav-item {
                display: flex;
                align-items: center;
                gap: 14px;
                width: 100%;
                min-height: 44px;
                padding: 10px 14px;
                border-radius: var(--radius-control);
                text-align: left;
                font-size: 15px;
                line-height: 1.3;
            }

            .nav-item:hover:not([aria-current]) {
                background: var(--menu-hover);
            }

            /* A bare outline, not the list's square behind it. */
            .nav-item .glyph {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: auto;
                height: auto;
                background: none;
                color: var(--text-dim);
            }

            .nav-item .label {
                min-width: 0;
                overflow-wrap: anywhere;
            }

            /* The page in front: filled, its left edge and its words in the accent. */
            .nav-item[aria-current] {
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                box-shadow: inset 3px 0 0 var(--accent);
                color: var(--accent);
            }

            .nav-item[aria-current] .glyph {
                color: var(--accent);
            }

            .pane {
                flex: 1 1 auto;
                min-width: 0;
                overflow-y: auto;
                padding: 32px 48px 48px;
            }

            /* Clear of the floating close button. */
            .page-title {
                margin: 4px 64px 28px 0;
                font-size: 26px;
                font-weight: 700;
                line-height: 1.2;
                color: var(--accent);
            }

            /* A window just over phone width: a narrower list, less margin. */
            @media (max-width: 960px) {
                .side {
                    flex-basis: 220px;
                    padding: 24px 10px;
                }

                .pane {
                    padding: 24px;
                }
            }
        `,
    ];

    /** The section in front: a category's id, or '' for the list of them. */
    @property({ type: String }) section = '';

    @property({ attribute: false }) store!: Store;

    /** The sheet's id in the stack, under which a step back comes here first (`Ui.onBack`). */
    @property({ type: Number }) sheetId = 0;

    @state() private rev = 0;
    // Why the last picture was refused, in words; '' after one that was taken.
    @state() private wallpaperError = '';
    /** The app's pinned certificates and exceptions; null until read. */
    @state() private appCerts: CertificateTrust[] | null = null;
    /** `media status`, for About's media engine row; null until read, 'error' when it could not be. */
    @state() private mediaStatus: MediaStatus | 'error' | null = null;
    /** Which build of the app this is (`buildKindOf`), '' until known and in a browser. */
    @state() private buildKind = '';
    /** The dialog (a desktop window) rather than the list (phone width, Android). */
    @state() private wide = dialogLayout();
    /** The call devices as `state/call-devices.ts` has them, for the Calls page. */
    @state() private devices: DevicesState | null = null;
    /** The account whose page the Accounts category shows; '' for the list of them. */
    @state() private account = '';
    /** What the search field holds; while it is not blank the categories give way to the rows that match. */
    @state() private query = '';

    #prefs: Preferences | null = null;
    #storage: StorageControl | null = null;
    #outbox: Outbox | null = null;
    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#prefs = preferences(this.store);
        this.#storage = storageControl(this.store);
        // Whether this device opens the store: the keyring's slots (Android only).
        void this.#storage.readSlots();
        // Where the key to the messages lives, and whether a credential
        // store answers at all, for Lock and encryption.
        void desktopKey(this.store).probePresence();
        void desktopKey(this.store).probe();
        this.#outbox = outbox(this.store);
        // Of the store's state the page draws two fields; the store notifies
        // on every patch (a message, a presence), so the seven cards were
        // re-rendered on all of the app's traffic while open. Only a change
        // in what is drawn bumps now.
        let drawn = this.#drawnState();
        this.#off.push(
            this.#prefs.subscribe(bump),
            this.#storage.subscribe(bump),
            // Where the keys live, and whether there is a key store (the desktop's probes answer late).
            desktopKey(this.store).subscribe(bump),
            this.#outbox.subscribe(bump),
            this.store.subscribe(() => {
                const now = this.#drawnState();
                if (now === drawn) return;
                drawn = now;
                bump();
            }),
            this.store.settings.subscribe(
                (key) => (key === CONTACTS_FIRST || key === SEND_CHAT_STATES || key === SEND_IDLE || key === SERVER_MUTE_LISTS || key === SCREEN_PROTECT) && bump(),
            ),
            trayOf(this.store)?.subscribe(bump) ?? (() => undefined),
            deliveryOf(this.store).subscribe(bump),
            accountsState(this.store).subscribe(bump),
            ownPresence(this.store).subscribe(bump),
            onThemeChange(bump),
            onWallpaperChange(bump),
            onScaleChange(bump),
        );
        // Esc and the back gesture on a category's page return to the list;
        // only from the list do they close the sheet (the user, 2026-10-10:
        // "open settings, open a sub-category, swipe left → settings closed").
        if (this.sheetId) {
            this.#off.push(
                this.store.ui.onBack(this.sheetId, () => {
                    // A search is cleared before anything closes.
                    if (this.query.trim()) {
                        this.query = '';
                        return true;
                    }
                    // An account's page steps back to the list of accounts first.
                    if (this.account && sectionId(this.section) === 'accounts') {
                        this.account = '';
                        return true;
                    }
                    if (!this.section || this.wide) return false;
                    this.section = '';
                    return true;
                }),
            );
        }
        const narrow = typeof matchMedia === 'function' ? matchMedia(NARROW) : null;
        if (narrow?.addEventListener) {
            const follow = () => (this.wide = dialogLayout());
            narrow.addEventListener('change', follow);
            this.#off.push(() => narrow.removeEventListener('change', follow));
        }
        if (modules.calls) {
            const d = callDevices(this.store);
            this.devices = d.state;
            this.#off.push(d.subscribe((st) => (this.devices = st)));
            // A browser names its devices only once one was granted.
            void d.refresh();
        }
        void this.store.settings.read(SERVER_MUTE_LISTS).catch(() => '');
        void this.store.settings.read(SCREEN_PROTECT).catch(() => '');
        const install = installPrompt();
        if (install) this.#off.push(install.subscribe(bump));
        if (this.#outbox.available) void this.#outbox.refreshUsage();
        if (modules.calls) void this.#loadMediaStatus();
        void this.#loadBuildKind();
        if (!certificatesByBrowser()) {
            // An answer to the certificate prompt changes the list.
            this.#off.push(certificates(this.store).subscribe(() => void this.#loadCerts()));
            void this.#loadCerts();
        }
    }

    async #loadMediaStatus() {
        try {
            this.mediaStatus = await this.store.api.wire.media.status<MediaStatus>();
        } catch {
            this.mediaStatus = 'error';
        }
    }

    async #loadBuildKind() {
        this.buildKind = await buildKindOf();
    }

    async #loadCerts() {
        try {
            const list = await certificates(this.store).listApp();
            this.appCerts = Array.isArray(list) ? list : [];
        } catch {
            this.appCerts = [];
        }
    }

    /**
     * The store fields the page reads (About's media engine,
     * `#encryptionRows`, Accounts' list), as one key: the list re-read after
     * `account <Removed>` has to redraw Accounts (#48).
     */
    #drawnState(): string {
        const st = this.store.state;
        return `${st.mediaEngine}\n${st.storageStatus}\n${st.autofetchHosts.join(' ')}\n${st.accounts.join(' ')}`;
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    /**
     * The pages, in the order the list shows them: most often wanted first,
     * About last (the user, 2026-10-05: "Settings categories, like in
     * Telegram"; 2026-10-10: "it should be logical and intuitive"; 2026-10-12:
     * Chats and Appearance one page and the first, then Calls with its
     * devices, then Notifications). Each subtitle names what that page
     * holds on this host. A page whose cards all come out empty here is
     * left out of the list.
     */
    #sections(p: Preferences): Section[] {
        const tray = !!trayOf(this.store)?.available;
        const sent = this.#outbox!.available;
        const backup = modules.backup;
        const install = !!installPrompt()?.available;
        return [
            {
                id: 'accounts',
                title: t('Accounts'),
                subtitle: t('Add, edit or remove accounts; push'),
                icon: 'login',
                cards: () => this.#accounts(),
            },
            {
                id: 'chats',
                title: t('Appearance'),
                subtitle: t('Theme, scale, wallpaper, language, avatars, message styling, details'),
                icon: 'palette',
                cards: () => [this.#appearance(), this.#chats(p)],
            },
            {
                id: 'calls',
                title: t('Calls'),
                subtitle: this.#speakerPickable() ? t('Microphone, speaker, camera, test') : t('Microphone, camera, test'),
                icon: 'call',
                cards: () => [this.#callDevices(), this.#callTests()],
            },
            {
                id: 'notifications',
                title: t('Notifications'),
                subtitle: tray ? t('Alerts, delivery, close to tray') : t('Alerts, delivery'),
                icon: 'notifications',
                cards: () => [this.#notifications(), this.#delivery(), this.#closeToTray()],
            },
            {
                id: 'privacy',
                title: t('Privacy and security'),
                subtitle: t('Strangers, contact requests, typing, last active, blocked, encryption'),
                icon: 'shield',
                cards: () => [this.#privacy(p), this.#encryption()],
            },
            {
                id: 'storage',
                title: t('Data and storage'),
                subtitle:
                    sent && backup
                        ? t('Auto-download, media on disk, sent files, backup')
                        : sent
                          ? t('Auto-download, media on disk, sent files')
                          : backup
                            ? t('Auto-download, media on disk, backup')
                            : t('Auto-download, media on disk'),
                icon: 'hardDrive',
                cards: () => [this.#media(p), this.#autofetchHosts(), this.#sentFiles(), this.#backup()],
            },
            {
                id: 'advanced',
                title: t('Advanced'),
                subtitle: t('Log, certificates'),
                icon: 'wrench',
                cards: () => [this.#diagnostics(p), this.#certificatesCard()],
            },
            {
                id: 'about',
                title: t('About'),
                subtitle: install
                    ? t('Version, libtacky, build, install')
                    : modules.calls
                      ? t('Version, libtacky, build, media engine')
                      : t('Version, libtacky, build'),
                icon: 'info',
                cards: () => [this.#about()],
            },
        ];
    }

    override render() {
        const p = this.#prefs;
        if (!p) return nothing;
        const sections = this.#sections(p).filter((s) => s.cards().some((c) => c !== nothing));
        const want = sectionId(this.section);
        if (this.wide) return this.#dialog(sections, sections.find((s) => s.id === want) ?? sections[0]!);
        const open = sections.find((s) => s.id === want);
        if (!open) {
            return html`<aim-sheet heading=${t('Preferences')}>
                <div class="settings">
                    ${this.#searchField()}
                    ${this.query.trim() ? this.#results(sections) : this.#categories(sections)}
                </div>
            </aim-sheet>`;
        }
        // An account's page: one Back, the sheet's, to the list of accounts (the
        // user, 2026-10-12: "we should have only one 'return' button and it
        // should ... exit to accounts menu not to the main settings menu").
        const acc = open.id === 'accounts' && this.account && this.store.state.accounts.includes(this.account) ? this.account : '';
        const heading = acc ? ownPresence(this.store).name(acc) || shortJid(acc) : open.title;
        return html`<aim-sheet heading=${heading}>
            <button
                slot="lead"
                type="button"
                class="tool back"
                title=${t('Back')}
                @click=${() => {
                    if (acc) this.account = '';
                    else this.section = '';
                }}
            >
                ${icon('arrowBack', 18)}<span class="sr-only">${t('Back')}</span>
            </button>
            <div class="settings">${open.cards()}</div>
        </aim-sheet>`;
    }

    /** The phone's list of categories: a row per page, its subtitle naming what it holds. */
    #categories(sections: Section[]) {
        return html`<section class="card categories" aria-label=${t('Categories')}>
            <div class="rows">
                ${sections.map(
                    (s) => html`<button type="button" class="row action category" data-section=${s.id} @click=${() => (this.section = s.id)}>
                        <span class="glyph">${icon(s.icon, 20)}</span>
                        <span class="text">
                            <span class="title">${s.title}</span>
                            <span class="sub">${s.subtitle}</span>
                        </span>
                        <span class="trail">${chevron()}</span>
                    </button>`,
                )}
            </div>
        </section>`;
    }

    /**
     * The search field atop the categories. Esc and Back clear it before
     * they step anywhere (`connectedCallback`'s `onBack`).
     */
    #searchField() {
        return html`<label class="search-box">
            ${icon('search', 18)}
            <input
                class="search"
                type="search"
                placeholder=${t('Search settings')}
                aria-label=${t('Search settings')}
                .value=${this.query}
                @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
            />
        </label>`;
    }

    /**
     * Every category's cards under its title, for `#filter` to thin to the
     * rows that match once they are drawn: a row is found by its own words
     * (a choice's options among them), its card's heading and its page's
     * title, so new settings are found with nothing to register.
     */
    #results(sections: Section[]) {
        return html`<div class="results">
            ${sections.map(
                (s) => html`<div class="result-group" data-section=${s.id}>
                    <h2 class="group-title">${s.title}</h2>
                    <div class="settings ${this.wide ? 'paned' : ''}">${s.cards()}</div>
                </div>`,
            )}
            ${this.#stickerResults()}
            <p class="no-results" hidden>${t('No settings match “{query}”.', { query: this.query.trim() })}</p>
        </div>`;
    }

    /**
     * The sticker packs, in the account menu since 2026-10-27 (account-menu.ts),
     * still found here: while a search runs, a row for the packs of the
     * account in front, which opens them over this sheet so Back returns to
     * the search.
     */
    #stickerResults() {
        const acc = this.store.state.activeAccount;
        if (!acc) return nothing;
        return html`<div class="result-group sticker-results" data-section="stickers">
            <h2 class="group-title">${t('Stickers')}</h2>
            <div class="settings ${this.wide ? 'paned' : ''}">
                ${card({ title: ownPresence(this.store).name(acc) || shortJid(acc), cls: 'sticker-links' }, [
                    actionRow({
                        title: t('Stickers…'),
                        subtitle: t('Public packs on your server, and your own.'),
                        cls: 'sticker-packs',
                        onClick: () => this.store.ui.open('sticker-packs', { acc, tab: 'all' }),
                    }),
                ])}
            </div>
        </div>`;
    }

    override updated() {
        this.#filter();
    }

    /** Hide what the search does not match: rows, then the cards and the pages left with none. */
    #filter() {
        const results = this.renderRoot.querySelector('.results');
        if (!results) return;
        const words = fold(this.query).split(/\s+/).filter(Boolean);
        const matches = (text: string) => {
            const f = fold(text);
            return words.every((w) => f.includes(w));
        };
        let any = false;
        for (const group of results.querySelectorAll<HTMLElement>('.result-group')) {
            const page = group.querySelector('.group-title')?.textContent ?? '';
            let groupShown = false;
            for (const c of group.querySelectorAll<HTMLElement>('.card')) {
                const context = `${page} ${c.querySelector(':scope > header')?.textContent ?? ''}`;
                const rows = [...c.querySelectorAll<HTMLElement>(':scope > .rows > *')];
                let cardShown = rows.length === 0 && matches(context);
                for (const row of rows) {
                    const shown = matches(`${context} ${row.textContent ?? ''}`);
                    row.classList.toggle('search-miss', !shown);
                    cardShown ||= shown;
                }
                c.classList.toggle('search-miss', !cardShown);
                groupShown ||= cardShown;
            }
            group.classList.toggle('search-miss', !groupShown);
            any ||= groupShown;
        }
        results.querySelector('.no-results')?.toggleAttribute('hidden', any);
    }

    /**
     * The desktop dialog: the categories down the left, the one in front
     * marked; its page on the right, which scrolls on its own and starts at
     * the top again when another category is picked.
     */
    #dialog(sections: Section[], open: Section) {
        return html`<aim-sheet bare class="dialog" heading=${open.title}>
            <div class="dlg">
                <nav class="side" aria-label=${t('Categories')}>
                    <h2 class="side-title">${t('Preferences')}</h2>
                    ${this.#searchField()}
                    ${sections.map(
                        (s) => html`<button
                            type="button"
                            class="category nav-item"
                            data-section=${s.id}
                            aria-current=${s.id === open.id && !this.query.trim() ? 'page' : nothing}
                            @click=${() => this.#pick(s.id)}
                        >
                            <span class="glyph">${icon(s.icon, 20)}</span>
                            <span class="label">${s.title}</span>
                        </button>`,
                    )}
                </nav>
                <div class="pane">
                    ${this.query.trim()
                        ? html`<h1 class="page-title">${t('Search results')}</h1>
                              ${this.#results(sections)}`
                        : html`<h1 class="page-title">${open.title}</h1>
                              <div class="settings paned">${open.cards()}</div>`}
                </div>
            </div>
        </aim-sheet>`;
    }

    async #pick(id: string) {
        if (this.query) {
            this.query = '';
            this.section = id;
            this.account = '';
            return;
        }
        if (sectionId(this.section) === id) {
            // The category again: an account's page goes back to the list.
            this.account = '';
            return;
        }
        this.section = id;
        this.account = '';
        await this.updateComplete;
        const pane = this.renderRoot.querySelector<HTMLElement>('.pane');
        if (pane) pane.scrollTop = 0;
    }

    /*
     * Two switches over one state (`state/theme.ts`; the user, 2026-10-12):
     * "Follow the system", on by default, and "Night mode", greyed while
     * the system decides and showing what it decided; once following is
     * off, Night mode picks Night (on) or Day (off). Turning following off
     * keeps the theme in force, so nothing changes until Night mode is
     * flipped. The accent is the picker's own row.
     */
    #appearance() {
        const follow = followsSystem();
        const night = currentTheme() === 'night';
        return card(
            {
                title: t('Appearance'),
                cls: 'appearance',
                desc: t('Kept in this browser.'),
            },
            [
                toggleRow({
                    title: t('Follow the system'),
                    subtitle: follow
                        ? t('Day or Night, as the system asks for light or dark.')
                        : t('Night mode below decides.'),
                    checked: follow,
                    cls: 'follow-system',
                    onChange: (on) => (on ? followSystem() : chooseTheme(currentTheme())),
                }),
                toggleRow({
                    title: t('Night mode'),
                    subtitle: follow ? t('Set by the system while it is followed.') : t('Dark colours when on, light ones when off.'),
                    checked: night,
                    disabled: follow,
                    cls: 'night-mode',
                    onChange: (on) => chooseTheme(on ? 'night' : 'day'),
                }),
                blockRow(html`<aim-theme-picker></aim-theme-picker>`, 'theme'),
                choiceRow({
                    title: t('Interface scale'),
                    subtitle: t('Everything drawn larger or smaller; 100% is the size the page was made at.'),
                    name: 'scale',
                    options: SCALE_OPTIONS,
                    value: currentScale(),
                    onPick: (v) => chooseScale(v),
                }),
                ...this.#wallpaper(),
                ...windowFrameRows(() => this.rev++),
                this.#trayIconRow(),
                choiceRow({
                    title: t('Language'),
                    subtitle: t('System default is {language}. The page reloads to change.', {
                        language: LANGUAGE_NAMES[systemLanguage()],
                    }),
                    name: 'language',
                    options: LANGUAGE_OPTIONS,
                    value: storedLanguage() ?? '',
                    control: 'select',
                    onPick: (v) => this.#pickLanguage(v),
                }),
            ],
        );
    }

    /*
     * Behind every conversation (`views/chat-view.ts`, `state/wallpaper.ts`):
     * the pattern in the accent, the theme plain, or a picture (whose colour
     * an Auto accent takes, `state/accent.ts`).
     * "Picture" with none chosen yet opens the file input instead; the
     * input itself is in the card, hidden, since the browser's own chooser
     * is the only way to a file in either edition.
     */
    #wallpaper() {
        const picture = wallpaperImage();
        return [
            choiceRow({
                title: t('Chat wallpaper'),
                subtitle: t(
                    "Behind every conversation in this browser: a pattern in the accent colour, the theme on its own, or a picture of yours.",
                ),
                name: 'wallpaper',
                options: WALLPAPER_OPTIONS,
                value: wallpaperKind(),
                onPick: (v) => (v === 'image' && !picture ? this.#chooseWallpaper() : setWallpaperKind(v)),
            }),
            actionRow({
                title: picture ? t('Change the picture…') : t('Choose a picture…'),
                subtitle: this.wallpaperError || t('Scaled down and kept in this browser. Cropped to the window.'),
                cls: `wallpaper-picture ${this.wallpaperError ? 'refused' : ''}`,
                trailing: { button: t('Choose') },
                onClick: () => this.#chooseWallpaper(),
            }),
            picture
                ? actionRow({
                      title: t('Forget the picture'),
                      cls: 'wallpaper-forget',
                      trailing: 'none',
                      onClick: () => clearWallpaperImage(),
                  })
                : nothing,
            html`<input
                class="sr-only wallpaper-file"
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                tabindex="-1"
                aria-hidden="true"
                @change=${this.#wallpaperPicked}
            />`,
        ];
    }

    #chooseWallpaper() {
        this.renderRoot.querySelector<HTMLInputElement>('input.wallpaper-file')?.click();
    }

    #wallpaperPicked = async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        await this.takeWallpaper(file);
    };

    /** The picture kept, or the refusal said on the row. Public for the tests, which have no file chooser. */
    async takeWallpaper(file: Blob, encode?: (file: Blob) => Promise<string>) {
        try {
            await chooseWallpaperImage(file, encode);
            this.wallpaperError = '';
        } catch (err) {
            this.wallpaperError =
                err instanceof WallpaperError && err.reason === 'too-large'
                    ? t('That picture is too large to keep in this browser.')
                    : t('That picture could not be read.');
        }
    }

    /*
     * Kept, then the page is reloaded rather than re-rendered: every template
     * already on screen holds the strings it was given, and labels built at
     * import time (the option lists above) would keep theirs. A reload is
     * honest and instant; `main.ts` reads the pick before it imports a view.
     */
    #pickLanguage(v: Language | '') {
        if (v === (storedLanguage() ?? '')) return;
        chooseLanguage(v || null);
        location.reload();
    }

    /** How a conversation looks and behaves: the pictures in it, its marks, its details. */
    #chats(p: Preferences) {
        return card({ title: t('Chats'), cls: 'chats' }, [
            toggleRow({
                title: t('Show avatars in chats'),
                subtitle: t('One picture per run of messages from the same person.'),
                checked: p.get(CHAT_AVATARS) !== '0',
                cls: 'chat-avatars',
                onChange: (on) => p.set(CHAT_AVATARS, on ? '1' : '0'),
            }),
            toggleRow({
                title: t('Show status dots'),
                subtitle: t("A dot on a contact's picture in the chat list, the pickers and a room's members says whether they are online."),
                checked: p.get(STATUS_DOTS) !== '0',
                cls: 'status-dots',
                onChange: (on) => p.set(STATUS_DOTS, on ? '1' : '0'),
            }),
            toggleRow({
                title: t('Show network badges'),
                subtitle: t("The mark of Telegram, Matrix or another network on the picture of a contact who is there, through a gateway."),
                checked: p.get(NETWORK_BADGES) !== '0',
                cls: 'network-badges',
                onChange: (on) => p.set(NETWORK_BADGES, on ? '1' : '0'),
            }),
            toggleRow({
                title: t('Render message styling'),
                subtitle: t(
                    'Bold, italic, code and quotes as the sender marked them (XEP-0393); the marks stay, dimmed. Off shows the text as written.',
                ),
                checked: p.get(MESSAGE_STYLING) !== '0',
                cls: 'message-styling',
                onChange: (on) => p.set(MESSAGE_STYLING, on ? '1' : '0'),
            }),
            toggleRow({
                title: t('Show stickers'),
                subtitle: t('A sticker is drawn as its picture, without a bubble. Off shows it as the file it was sent as.'),
                checked: p.get(SHOW_STICKERS) !== '0',
                cls: 'show-stickers',
                onChange: (on) => p.set(SHOW_STICKERS, on ? '1' : '0'),
            }),
            // XEP-0201 threads drawn apart (state/threads.ts), off by default
            // (the user, 2026-10-12: "there should be a setting in the
            // Appearance - Use threads yes/no, by default its no").
            modules.threads
                ? toggleRow({
                      title: t('Use threads'),
                      subtitle: t(
                          'Replies in a thread opened under a message stay in that thread, behind a line under the message. Off shows every message in the chat.',
                      ),
                      checked: p.get(USE_THREADS) === '1',
                      cls: 'use-threads',
                      onChange: (on) => p.set(USE_THREADS, on ? '1' : '0'),
                  })
                : nothing,
            // Where the contact's or room's page opens (state/details.ts):
            // on, beside the chat; off, over it. A phone-width window has no
            // room beside the chat and takes the sheet whatever this says.
            toggleRow({
                title: t('Conversation details beside the chat'),
                subtitle: t('Off opens them over the chat. A narrow window always shows them over the chat.'),
                checked: p.get(DETAILS_PANE) === 'sidebar',
                cls: 'details-pane',
                onChange: (on) => p.set(DETAILS_PANE, on ? 'sidebar' : 'modal'),
            }),
            // A room's members beside the chat (state/details.ts): what the
            // pane's own close and the People button last said, shown here.
            toggleRow({
                title: t('Room members beside the chat'),
                subtitle: t(
                    'A room opens with its members in a side panel on a wide window. Closing the panel turns this off; the People button turns it back on.',
                ),
                checked: p.get(ROOM_MEMBERS) !== '0',
                cls: 'room-members',
                onChange: (on) => p.set(ROOM_MEMBERS, on ? '1' : '0'),
            }),
            // What Enter does in the composer (ENTER_MODE), anotherim-tui's
            // `enter_mode`: '2', the default, never sends (Ctrl+Enter or the
            // Send button does); '1' sends on a second Enter, '0' at once.
            choiceRow({
                title: t('Enter key'),
                subtitle: t(
                    'New line and send: Enter adds a line, and Enter again sends. New line: Ctrl+Enter (Cmd+Enter on a Mac) or the Send button sends. Shift+Enter always adds a line.',
                ),
                name: 'enter-mode',
                options: [
                    { value: '0', label: t('Send message') },
                    { value: '2', label: t('New line') },
                    { value: '1', label: t('New line and send') },
                ],
                value: p.get(ENTER_MODE),
                onPick: (v) => p.set(ENTER_MODE, v),
            }),
        ]);
    }

    /** Whether a speaker can be picked here: the native engine's, or a browser with `setSinkId`. */
    #speakerPickable(): boolean {
        return !androidShell() && (this.devices?.playback.pickable ?? false);
    }

    /*
     * The devices every call uses (`state/call-devices.ts`, the same picks
     * the call window's rows make): with the native engine kept in tacky's
     * settings for the whole machine, with the browser's in this browser.
     * The speaker only where one can be chosen (WebKitGTK's page has no
     * `setSinkId`; the desktop app's native engine has its own). In the
     * Android app the sound goes where the call's speaker button sends it
     * (earpiece or loudspeaker, `CallAudio`), so there is no microphone or
     * speaker to pick, only the camera when there is more than one.
     */
    #callDevices() {
        const d = this.devices;
        if (!modules.calls || !d) return nothing;
        const devices = callDevices(this.store);
        const android = !!androidShell();
        const pickRow = (kind: 'capture' | 'playback' | 'camera', title: string, name: string) =>
            choiceRow({
                title,
                name,
                options: [{ label: t('System default'), value: '' }, ...d[kind].devices.map((x) => ({ label: x.name, value: x.id }))],
                value: d[kind].id,
                control: 'select',
                onPick: (v) => devices.setDevice(kind, v),
            });
        const camera = d.camera.devices.length > 0 || d.engine === 'remote';
        return card(
            {
                title: t('Devices'),
                cls: 'call-devices',
                desc: t('Used for every call, on every account.'),
            },
            [
                android ? nothing : pickRow('capture', t('Microphone'), 'call-microphone'),
                this.#speakerPickable() ? pickRow('playback', t('Speaker'), 'call-speaker') : nothing,
                camera ? pickRow('camera', t('Camera'), 'call-camera') : nothing,
                android
                    ? noteRow(t('During a call, the speaker button switches between the earpiece and the loudspeaker.'), {
                          cls: 'call-route-note',
                      })
                    : nothing,
            ],
        );
    }

    /** A check of the microphone and the camera picked above, on this device only (`device-test.ts`). */
    #callTests() {
        const d = this.devices;
        if (!modules.calls || !d) return nothing;
        const name = (kind: 'capture' | 'camera') => d[kind].devices.find((x) => x.id === d[kind].id)?.name ?? '';
        return card({ title: t('Test your devices'), cls: 'call-tests' }, [
            blockRow(
                html`<aim-device-test
                    kind="microphone"
                    .engine=${d.engine}
                    .deviceId=${androidShell() ? '' : d.capture.id}
                    .deviceName=${name('capture')}
                ></aim-device-test>`,
                'mic-test',
            ),
            blockRow(
                html`<aim-device-test kind="camera" .engine=${d.engine} .deviceId=${d.camera.id} .deviceName=${name('camera')}></aim-device-test>`,
                'camera-test',
            ),
        ]);
    }

    /**
     * Settings, Notifications: the notices themselves on this device (may it
     * show them, calls over the lock screen) -- not the push state, which is
     * each account's, on its page under Accounts (the user, 2026-10-12: "we
     * may configure here notification settings itself, not the push state -
     * pushes go into accounts and connection info").
     */
    #notifications() {
        return html`<aim-notification-settings class="notification-settings" .store=${this.store} ?paned=${this.wide}></aim-notification-settings>`;
    }

    /**
     * Whether messages reach this device while the app is closed, with the
     * Fix (the delivery sheet). Connection info's Notifications tab until
     * 2026-10-19 (the user: "These Notifications stuff from Connection info
     * should go to the Settings").
     */
    #delivery() {
        const a = deliveryOf(this.store).assessment;
        return card({ title: t('Delivery'), cls: 'delivery-card' }, [
            actionRow({
                title: t('Delivery'),
                subtitle: deliveryLine(a),
                cls: `delivery ${a.warn ? 'delivery--warn' : ''}`,
                trailing: { button: t('Fix…') },
                onClick: () => this.store.ui.open('delivery'),
            }),
        ]);
    }

    /** "Stay connected when closed", where the desktop has a tray to stay in. */
    #closeToTray() {
        const row = this.#trayRow();
        if (row === nothing) return nothing;
        return card({ title: t('While the window is closed'), cls: 'alerts' }, [row]);
    }

    /**
     * Settings, Accounts, first of the categories (the user, 2026-10-12: "In
     * the Settings menu. There should be new menu, first in list: Accounts.
     * here we can add, edit or remove accounts"): every account with its
     * status, each opening its page -- the account's settings
     * (account-fields.ts: password, server, certificates, link a device,
     * disable, remove) and its push (`aim-account-push`) -- and Add an
     * account, which opens the shell's sign-in sheet.
     */
    #accounts() {
        // Without one just removed, which is not drawn "disabled" until the store's list catches up (#48).
        const accounts = accountsState(this.store).listed(this.store.state.accounts);
        const acc = this.account && accounts.includes(this.account) ? this.account : '';
        if (acc) {
            const name = ownPresence(this.store).name(acc) || shortJid(acc);
            return [
                // The phone's sheet has the one Back; the desktop dialog, none of its own.
                this.wide
                    ? html`<div class="account-head">
                          <button type="button" class="btn btn--quiet back-accounts" @click=${() => (this.account = '')}>
                              ${icon('arrowBack', 18)}${t('Accounts')}
                          </button>
                          <span class="account-title">${name}<span class="dim">${acc}</span></span>
                      </div>`
                    : html`<p class="account-jid dim">${acc}</p>`,
                html`<aim-account-fields
                    .store=${this.store}
                    .acc=${acc}
                    ?paned=${this.wide}
                    @account-removed=${() => (this.account = '')}
                ></aim-account-fields>`,
                html`<aim-account-push .store=${this.store} .acc=${acc} ?paned=${this.wide}></aim-account-push>`,
            ];
        }
        return [
            card({ title: t('Accounts'), cls: 'accounts' }, [
                ...accounts.map((x) => {
                    const line = accountLine(this.store, x);
                    const name = ownPresence(this.store).name(x) || shortJid(x);
                    return html`<button type="button" class="row action account-row" data-acc=${x} @click=${() => (this.account = x)}>
                        <span class="face"
                            ><aim-avatar style="--size:36px" .acc=${x} .jid=${x} .name=${name}></aim-avatar
                            ><span class="dot dot--${line.tone || 'idle'}"></span
                        ></span>
                        <span class="text">
                            <span class="title">${name}</span>
                            <span class="sub">${x} · ${line.text}</span>
                        </span>
                        <span class="trail">${chevron()}</span>
                    </button>`;
                }),
                actionRow({
                    title: t('Add an account…'),
                    cls: 'add-account',
                    trailing: 'none',
                    onClick: () => {
                        this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));
                        this.store.ui.closeKind('preferences');
                    },
                }),
            ]),
        ];
    }

    /*
     * MEDIA.md §5.3 and §0.2: what is fetched without asking, and how what
     * was fetched is kept. Every account shares these.
     */
    #media(p: Preferences) {
        return card({ title: t('Media'), cls: 'media' }, [
            choiceRow({
                title: t('Fetch images from'),
                subtitle: t('What may be fetched without asking. Shared by every account.'),
                name: 'autofetch',
                options: AUTOFETCH_OPTIONS,
                value: p.get(AUTOFETCH),
                onPick: (v) => p.set(AUTOFETCH, v),
            }),
            choiceRow({
                title: t('Largest image fetched'),
                subtitle: t('A picture over the limit waits for a tap instead.'),
                name: 'autofetch-max',
                options: MAX_OPTIONS,
                value: p.get(AUTOFETCH_MAX),
                onPick: (v) => p.set(AUTOFETCH_MAX, v),
            }),
            // Unset reads as on, the browser's default; `0` is the one value that means off.
            toggleRow({
                title: t('Auto-download from other servers'),
                subtitle: t('Off: files are fetched automatically only from your own server.'),
                checked: p.get(AUTOFETCH_FOREIGN) === '1',
                cls: 'autofetch-foreign',
                onChange: (on) => p.set(AUTOFETCH_FOREIGN, on ? '1' : '0'),
            }),
            this.#keepDecrypted(p),
            // Off by default: a file goes through the server (the user, 2026-10-23).
            toggleRow({
                title: t('Send files directly'),
                subtitle: t(
                    'In a chat with a contact, a file goes straight to their device when both can. Off: files go through your server, and directly only when it takes no upload.',
                ),
                checked: p.get(FILE_TRANSFER_P2P) === '1',
                cls: 'file-transfer-p2p',
                onChange: (on) => p.set(FILE_TRANSFER_P2P, on ? '1' : '0'),
            }),
        ]);
    }

    /**
     * The auto-download hosts (`autofetch`), listed from a file's menu
     * ("Auto-download from {host}") and taken off here; one list for every
     * account and every device, where the size limit above is this
     * device's alone.
     */
    #autofetchHosts() {
        const hosts = this.store.state.autofetchHosts;
        return card(
            {
                title: t('Auto-download from these servers'),
                cls: 'autofetch-hosts',
                desc: t(
                    "Files on these servers are fetched without asking, whoever sent them, up to the size limit above. Add a server from a file's menu. Shared by your devices.",
                ),
            },
            hosts.length
                ? hosts.map((host) =>
                      actionRow({
                          title: host,
                          cls: 'autofetch-host',
                          trailing: { button: t('Remove') },
                          onClick: () => {
                              this.store.setAutofetchHost(host, false).catch((err: unknown) => {
                                  this.store.ui.toast(errorText(err));
                              });
                          },
                      }),
                  )
                : [noteRow(t('None.'), { cls: 'autofetch-hosts-none' })],
        );
    }

    /*
     * Not a choice, so information on the About page (it was a Calls page
     * of one row): which side holds a call's media and, where the backend
     * does, the backend `media status` says opened, or why none would (a
     * build whose media binding is missing boots with calls unavailable).
     */
    #engineLine(): { value: string; plain: string } {
        const both = (value: string, plain = value) => ({ value, plain });
        if (this.store.state.mediaEngine === 'remote') return both(t('This browser (WebRTC)'), 'browser (WebRTC)');
        const st = this.mediaStatus;
        if (st === null) return both(t('Checking…'), 'checking');
        if (st === 'error') return both('libwebrtc');
        if (st.backend) return both(st.backend === 'webrtc' ? 'webrtc (libwebrtc)' : st.backend);
        const reason = st.reason || 'no media backend in this build';
        return both(t('unavailable: {reason}', { reason }), `unavailable: ${reason}`);
    }

    /**
     * MEDIA.md §5.4: Tacky drops a 1:1 message from someone outside the
     * roster unless this is on, and says so with `message <Blocked>`. A
     * contact request still arrives, so the requests card is how a stranger
     * gets through.
     */
    /** NOTIFY.md §4: the XEP-0191 list, unblock per row. */
    #blocked() {
        return actionRow({
            title: t('Blocked contacts…'),
            subtitle: t('They cannot message or call you.'),
            cls: 'blocked-contacts',
            onClick: () => this.store.ui.open('blocked-contacts'),
        });
    }

    #strangers(p: Preferences) {
        return toggleRow({
            title: t('Messages from strangers'),
            subtitle: t(
                'Off: messages from people who are not your contacts are not delivered. They can still send you a contact request.',
            ),
            checked: p.get(MESSAGES_FROM_STRANGERS) === '1',
            cls: 'messages-from-strangers',
            onChange: (on) => p.set(MESSAGES_FROM_STRANGERS, on ? '1' : '0'),
        });
    }

    /** MEDIA.md §0.2: how received encrypted media is kept, in Tacky's store and the browser's cache. */
    /**
     * XEP-0085: whether contacts see that we are typing (`state/typing.ts`).
     * Tacky's \`send_chat_states\`, unset meaning on; theirs is shown either way.
     */
    #typingRow() {
        return toggleRow({
            title: t('Send typing notifications'),
            subtitle: t('Contacts see when you are typing. You see theirs either way.'),
            checked: this.store.settings.get(SEND_CHAT_STATES, '1') !== '0',
            cls: 'send-chat-states',
            onChange: (on) => this.store.settings.set(SEND_CHAT_STATES, on ? '1' : '0'),
        });
    }

    /** XEP-0319: whether contacts see how long ago we last used the app (`state/idle.ts`). */
    #idleRow() {
        return toggleRow({
            title: t('Share when I was last active'),
            subtitle: t('Contacts see how long ago you last used another.im. You see theirs either way.'),
            checked: this.store.settings.get(SEND_IDLE, '1') !== '0',
            cls: 'send-idle',
            onChange: (on) => this.store.settings.set(SEND_IDLE, on ? '1' : '0'),
        });
    }

    /*
     * Whether push registrations carry the mute lists (`state/push.ts`
     * SERVER_MUTE_LISTS; the user, 2026-10-12: off by default). Off, the
     * device keeps a muted chat's push quiet; on, the server drops it, and
     * learns whom you muted. A flip registers every account again.
     */
    #serverMutesRow() {
        return toggleRow({
            title: t('Filter muted chats on the server'),
            subtitle: t(
                'On: your muted chats and the rooms that alert only on mentions are sent to your own server, which then holds back their push notifications. Off: they stay on this device, which keeps those notifications quiet itself.',
            ),
            checked: serverMuteLists(this.store),
            cls: 'server-mute-lists',
            onChange: (on) => void pushOf(this.store).setServerMuteLists(on),
        });
    }

    #keepDecrypted(p: Preferences) {
        return toggleRow({
            title: t('Keep attachments decrypted on disk'),
            subtitle: t(
                'Off: received encrypted media stays encrypted where it is stored and is decrypted only while shown. On: it is decrypted once when downloaded, so it opens faster but is readable on disk.',
            ),
            checked: p.get(KEEP_DECRYPTED) === '1',
            cls: 'keep-attachments-decrypted',
            onChange: (on) => p.set(KEEP_DECRYPTED, on ? '1' : '0'),
        });
    }

    /*
     * The desktop shell's tray icon (`state/tray.ts`; the user, 2026-10-12):
     * "Show icon in the tray", on by default, beside the title bar's switch,
     * drawn only where the system can show an icon -- Windows, macOS, and a
     * Linux desktop with a StatusNotifier host (not GNOME without the
     * AppIndicator extension). A flip shows or hides the icon at once.
     */
    #trayIconRow() {
        const tray = trayOf(this.store);
        if (!tray?.supported) return nothing;
        return toggleRow({
            title: t('Show icon in the tray'),
            subtitle: t('The another.im icon beside the clock, with a dot for unread messages; its menu shows the window, sets your status and quits.'),
            checked: tray.showIcon,
            cls: 'tray-icon',
            onChange: (on) => void tray.setShowIcon(on).catch(() => this.rev++),
        });
    }

    /*
     * "Stay connected when closed" (`state/tray.ts`): with it on, closing the
     * window hides it in the tray and the app goes on connected; off, or
     * with no icon to bring the window back, closing quits the app. It can
     * be turned on only while the tray icon is shown, and says why not
     * otherwise. Desktop shell only.
     */
    #trayRow() {
        const tray = trayOf(this.store);
        if (!tray?.known) return nothing;
        return stayConnectedRow(tray.available, tray.supported, tray.staysConnected, (on) => void tray.setStayConnected(on).catch(() => this.rev++));
    }

    /*
     * The contacts-first switch, `AppSettingsPage.qml`'s `contactsFirstBox`:
     * what `presence-gate.ts` reads; unset, the deployment's default. Beside
     * the strangers rule since 2026-10-12 (the user: "Ask to be a contact"
     * moves to Privacy), as both say who gets a message through.
     */
    #contactsFirst() {
        return toggleRow({
            title: t('Ask to be a contact before messaging'),
            subtitle: t(
                'A chat with someone who has not accepted you shows a contact request instead of a message box. Servers that refuse messages from strangers make this the only way anyway.',
            ),
            checked: contactsFirst(this.store),
            cls: 'contacts-first',
            onChange: (on) => this.store.settings.set(CONTACTS_FIRST, on ? '1' : '0'),
        });
    }

    #privacy(p: Preferences) {
        return card({ title: t('Privacy'), cls: 'privacy' }, [
            this.#strangers(p),
            this.#contactsFirst(),
            this.#typingRow(),
            this.#idleRow(),
            this.#serverMutesRow(),
            this.#preserveHistory(),
            this.#blocked(),
        ]);
    }

    /*
     * "Preserve complete history" (the user, 2026-10-25: "setting
     * preserve_history should not be ignored and it should be master
     * killswitch (default is on, preserve)"): on, no message is deleted --
     * each edit and a retraction keep what was said, which the message's
     * menu shows as "Edit history". Off, libtacky erases what it kept on
     * this device, so turning it off asks first.
     */
    #preserveHistory() {
        return toggleRow({
            title: t('Preserve complete history'),
            subtitle: t(
                'Keeps every earlier version of a message on this device: the text before each edit, and what a retracted message said. The sender is not told. Off: only the latest version is kept.',
            ),
            checked: preservesHistory(this.store.settings),
            cls: 'preserve-history',
            onChange: (on) => void this.#setPreserveHistory(on),
        });
    }

    async #setPreserveHistory(on: boolean) {
        if (!on) {
            // What libtacky erases, said in full, and a typed phrase before
            // it can be done (the user, 2026-10-26: "disabling
            // preserve_history should warn you and ask for confirm (like to
            // type "Yes, I understand")"). Cancel, Esc and back leave it on.
            const ok = await this.store.ui.confirm({
                title: t('Stop preserving history?'),
                text: t('This deletes from this device, for every account:'),
                list: [
                    t('earlier versions of edited messages;'),
                    t('what retracted messages said, and their downloaded files;'),
                    t('the cleared (archived) history of chats.'),
                ],
                note: t(
                    'From then on an edit overwrites the message, a retraction wipes it, and clearing a chat deletes its history. This cannot be undone.',
                ),
                typePhrase: t('Yes, I understand'),
                confirm: t('Delete'),
                danger: true,
            });
            if (!ok) {
                this.rev++;
                return;
            }
        }
        this.store.settings.set(PRESERVE_HISTORY, on ? '1' : '0');
    }

    /*
     * Encryption, and screenshot protection beside it where the system has
     * it. There is no app lock (the user, 2026-10-25): the messages lock with
     * the device and open with its own prompt (state/device-lock.ts), which
     * the status lines say. The card keeps both old classes, `lock` and
     * `storage`, for the selectors that know them.
     */
    #encryption() {
        return card(
            {
                title: t('Encryption'),
                cls: 'lock storage',
                // No help line (the user, 2026-10-25: "remove verbose
                // description in App lock / Encryption"): each row says its
                // one thing in a line.
            },
            [this.#screenRow(), ...this.#encryptionRows()],
        );
    }

    /** Screenshot protection (state/screen-protect.ts), where the system has it: Android and macOS. */
    #screenRow() {
        const kind = screenProtectKind();
        if (!kind) return nothing;
        return toggleRow({
            title: t('Screenshot protection'),
            subtitle:
                kind === 'android'
                    ? t('Screenshots and the recent-apps preview show nothing.')
                    : t('Screenshots and screen sharing show the windows empty.'),
            checked: screenProtected(this.store),
            cls: 'screen-protect',
            onChange: (on) => setScreenProtected(this.store, on),
        });
    }

    /**
     * The certificates accepted app-wide although they do not verify, each a
     * row whose button forgets it (asked first). In a browser tab the page's
     * requests are the browser's, which decides alone, so the card says where
     * to accept a certificate instead.
     */
    #certificatesCard() {
        const desc = t('Server certificates you chose to accept for sign-in and directory lookups although they could not be verified. Each account keeps its own in its settings.');
        if (certificatesByBrowser()) {
            return card({ title: t('Certificates'), cls: 'app-certificates', desc }, [
                noteRow(
                    t(
                        'In a browser tab the browser checks the server’s certificate, and another.im cannot accept one for you: open the server’s address in a tab and accept its certificate there, or use the desktop or Android app.',
                    ),
                    { cls: 'certs-browser' },
                ),
            ]);
        }
        const list = this.appCerts ?? [];
        return card({ title: t('Certificates'), cls: 'app-certificates', desc }, [
            ...(list.length
                ? list.map((c) =>
                      actionRow({
                          title: c.host,
                          subtitle: certificateSummary(c),
                          cls: 'cert',
                          trailing: { button: t('Remove') },
                          onClick: () => void this.#untrust(c.host),
                      }),
                  )
                : [noteRow(t('None.'), { cls: 'certs-none' })]),
        ]);
    }

    async #untrust(host: string) {
        const ok = await this.store.ui.confirm({
            title: t('Stop trusting this certificate?'),
            text: t('The next time {host} is connected to, its certificate is checked as any other.', { host }),
            confirm: t('Remove'),
            danger: true,
        });
        if (!ok) return;
        try {
            await certificates(this.store).removeApp(host);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
        await this.#loadCerts();
    }

    /*
     * Encryption on by default (the user, 2026-10-25: "default on -
     * encryption and keyring"): where this device keeps a key -- the
     * desktop's credential store, the Android Keystore (a shell with
     * `deviceUnlockEncrypt`) -- the store is encrypted with it at start, there
     * is no switch to turn that off, and the status line says where the key
     * is kept, per platform (on Android `androidKeyStatus`). Where no key store answers the card says so and
     * offers a passphrase, which (as removing it, where that is still
     * offered) only requests a migration for the next start, where the
     * storage gate collects it.
     */
    #encryptionRows(): unknown[] {
        const c = this.#storage!;
        const status = this.store.state.storageStatus;
        const pending = status.startsWith('pending-');
        const dk = desktopKey(this.store);
        const desktop = dk.present && !c.deviceAvailable;
        const deviceKeyed = c.slots.includes('device');
        // This device keeps the store's key: encryption is forced on.
        const keyStore = desktop ? dk.available === true || deviceKeyed : c.deviceEncrypt;
        // Android's default (2026-10-25): the phone's key is the store's only
        // way in, so the status line says where it is kept and there is no
        // switch for it. A store from before, with a passphrase, keeps
        // "Unlock with this device" as the switch it was.
        const phoneKeyed = c.deviceEncrypt && deviceKeyed && !c.hasPassphrase;
        const value =
            status === ''
                ? t('Checking…')
                : status === 'plaintext' || status === 'pending-encrypt'
                  ? t('Not encrypted')
                  : t('Encrypted');
        // One line under the state (the user, 2026-10-25: "be not such
        // verbose but clean and understandable"): where the key is, or
        // what the next step costs.
        let detail: string | undefined;
        if (status === 'plaintext') {
            detail = c.keyStoreMissing
                ? t('No keyring was found on this system.')
                : keyStore
                  ? t('This device can keep the key.')
                  : t('A passphrase is asked for at every start and cannot be recovered.');
        } else if (status === 'unlocked') {
            detail = desktop && deviceKeyed
                ? deviceKeyStatus(dk.os, dk.presence, c.split)
                : phoneKeyed
                  ? androidKeyStatus(c.deviceStrongBox === true, c.split && c.deviceHardware === true)
                  : t('With your passphrase.');
        } else if (status === 'pending-encrypt') {
            detail = t('Turns on at the next start.');
        } else if (status === 'pending-decrypt') {
            detail = t('Turns off at the next start.');
        }
        const action: Record<string, string> = {
            plaintext: keyStore ? t('Encrypt now') : t('Encrypt with a passphrase…'),
            'pending-encrypt': t('Cancel pending encryption'),
            'pending-decrypt': t('Cancel pending removal'),
        };
        // No way back to plaintext where this device keeps the key.
        if (!keyStore) action.unlocked = t('Remove encryption…');
        return [
            infoRow({
                label: t('Database encryption'),
                value: html`<span class="storage-status">${value}</span>`,
                subtitle: detail,
            }),
            c.error ? noteRow(c.error, { cls: 'storage-error', error: true }) : nothing,
            status === 'unlocked' && lockLine(c, desktop ? dk : null) ? noteRow(lockLine(c, desktop ? dk : null), { cls: 'device-lock' }) : nothing,
            // The only key to the messages is this device's: say what loses
            // it, plainly (the audit of 2026-10-26, finding 5: "Warn and explain").
            status === 'unlocked' && deviceKeyed && (desktop || c.deviceEncrypt) && !(c.split ? c.mainHasPassphrase : c.hasPassphrase)
                ? noteRow(keyLossText(desktop ? 'desktop' : c.split && c.deviceTiers && c.deviceHardware === true ? 'phone-lock' : 'phone'), { cls: 'key-loss' })
                : nothing,
            ...(status === 'unlocked' ? this.#presenceRows(c, phoneKeyed) : []),
            action[status]
                ? actionRow({
                      title: action[status]!,
                      cls: `storage-action${status === 'plaintext' && keyStore ? ' encrypt-now' : ''}`,
                      danger: status === 'unlocked',
                      disabled: c.busy,
                      onClick: () => void this.#storageAction(status, pending, keyStore),
                  })
                : nothing,
            // A way to open the store without typing the passphrase, after
            // the passphrase it stands in for: the store's device slot, its
            // key sealed by the Keystore (StrongBox where there is one). The
            // Android app only, and only on an encrypted store with nothing
            // pending; strict passphrase mode is this switch off.
            status === 'unlocked' && c.deviceAvailable && !phoneKeyed
                ? toggleRow({
                      title: t('Unlock with this device'),
                      subtitle: t('No passphrase at start. Anyone who can unlock this phone can read your chats.'),
                      checked: c.deviceOn,
                      cls: 'device-unlock',
                      // Not off while this device's key is the only way into
                      // the messages (the review of 2026-10-20, finding 11):
                      // a store split by the presence key alone has no
                      // passphrase slot on its main tier.
                      disabled: c.busy || (c.deviceOn && c.mainPassphraseMissing),
                      onChange: (on) => void c.setDeviceUnlock(on),
                  })
                : nothing,
            status === 'unlocked' && c.deviceAvailable && !phoneKeyed && c.deviceOn && c.mainPassphraseMissing
                ? noteRow(t('The only key to your messages, so it stays on.'), { cls: 'device-unlock-hint' })
                : nothing,
        ];
    }

    /**
     * The Android split store's presence key (the split-vault design,
     * 2026-10-20): where it is kept, and the honest note where no hardware
     * holds it to the person. The desktop's says it in the status line,
     * and so does a phone's whose key is the store's only way in
     * (`phoneKeyed`): there only the note is left.
     */
    #presenceRows(c: StorageControl, phoneKeyed = false): unknown[] {
        if (!c.split || !c.deviceTiers) return [];
        const note = c.deviceHardware === false ? t('No secure screen lock on this phone: the key is not protected by hardware.') : '';
        return [
            phoneKeyed
                ? nothing
                : infoRow({ label: t('Key to your messages'), value: html`<span class="presence-kind">${t('Android Keystore, with your screen lock')}</span>` }),
            note ? noteRow(note, { cls: 'presence-note' }) : nothing,
        ];
    }

    /*
     * The copies of sent files the shell keeps (`state/outbox.ts`): where the
     * backend uploads from a path -- the desktop and Android apps -- every
     * file sent is copied into the app's data first, so a failed upload can
     * be retried after a restart. The user (2026-10-01): keep them as the
     * local copy of what was sent, bounded by a size; the oldest go first,
     * and one whose upload has not succeeded never does. A browser tab keeps
     * no copies, and shows no card.
     */
    #sentFiles() {
        const o = this.#outbox!;
        if (!o.available) return nothing;
        const usage = o.usage;
        return card(
            {
                title: t('Sent files'),
                cls: 'sent-files',
                desc: t(
                    'A copy of every file you send is kept on this device, so a failed upload can be retried and what you sent can be seen again. The oldest copies are removed when they take more than the space below; a file still being sent, or waiting for Retry, is always kept.',
                ),
            },
            [
                choiceRow({
                    title: t('Keep copies of sent files up to'),
                    name: 'sent-files-cap',
                    options: SENT_FILES_CAP_OPTIONS,
                    value: String(o.cap),
                    control: 'select',
                    onPick: (v) => o.setCap(Number(v)),
                }),
                infoRow({
                    label: t('Copies on this device'),
                    value: html`<span class="sent-files-usage">${usage === null ? t('Checking…') : sizeText(usage)}</span>`,
                }),
                actionRow({
                    title: t('Clear sent-file copies now…'),
                    subtitle: t('Files already sent stay on the server and in your chats; only the local copies go.'),
                    cls: 'clear-sent-files',
                    onClick: () => void this.#clearSentFiles(),
                }),
            ],
        );
    }

    async #clearSentFiles() {
        const ok = await this.store.ui.confirm({
            title: t('Clear sent-file copies?'),
            text: t(
                'Every local copy of a file you sent is removed, except those still being sent or waiting for Retry. The files themselves stay on the server and in your chats.',
            ),
            confirm: t('Clear'),
            danger: true,
        });
        if (!ok) return;
        try {
            const r = await this.#outbox!.clear();
            if (r) this.store.ui.toast(t('Removed {size} of sent-file copies', { size: sizeText(r.freed) }), 4000);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    /** The backup on its own; what it seals is the whole store, encrypted or not. */
    #backup() {
        if (!modules.backup) return nothing;
        return card({ title: t('Backup'), cls: 'backups' }, [
            actionRow({
                title: t('Back up…'),
                subtitle: t('Every account and message on this device in one encrypted file, for this device or another.'),
                cls: 'backup',
                onClick: () => this.store.ui.open('backup'),
            }),
        ]);
    }

    async #storageAction(status: string, pending: boolean, keyStore: boolean) {
        const c = this.#storage!;
        if (pending) {
            await c.cancelPending();
            return;
        }
        const encrypt = status === 'plaintext';
        // This device keeps the key: nothing to ask, nothing to remember.
        if (encrypt && keyStore) {
            if (!(await c.encryptWithDevice()) && c.error) this.store.ui.toast(c.error, 5000);
            return;
        }
        // Both are worth asking about twice: one costs the data if the
        // passphrase is lost, the other gives up the protection.
        const ok = await this.store.ui.confirm({
            title: encrypt ? t('Encrypt local storage') : t('Remove encryption'),
            text: encrypt
                ? t(
                      'You will be asked to set a passphrase the next time another.im starts. There is no way to recover your data if you forget it. Continue?',
                  )
                : t('Local storage will be written back out as plaintext the next time another.im starts. Continue?'),
            confirm: t('Continue'),
            danger: !encrypt,
        });
        if (!ok) return;
        await (encrypt ? c.requestEncrypt() : c.requestDecrypt());
    }

    #diagnostics(p: Preferences) {
        // A log file is only somewhere to open in the desktop shell; in a
        // browser the backend's filesystem is the page's own memory.
        const fileLog = TauriTransport.available();
        return card(
            {
                title: t('Diagnostics'),
                cls: 'diagnostics',
                desc: t('The log holds who you talk to, and can hold what you said. Only send it to someone you trust.'),
            },
            [
                fileLog
                    ? toggleRow({
                          title: t('Write a log file'),
                          subtitle: t('Turn this on, do the thing that goes wrong, then send the log with your report.'),
                          checked: p.get(LOG_TO_FILE) !== '0',
                          cls: 'log-to-file',
                          onChange: (on) => p.set(LOG_TO_FILE, on ? '1' : '0'),
                      })
                    : nothing,
                choiceRow({
                    title: t('Log level'),
                    subtitle: fileLog
                        ? t('Debug and Verbose add every stanza the connection carries, message text included.')
                        : t(
                              "Debug and Verbose add every stanza the connection carries, message text included, written to the browser's console.",
                          ),
                    name: 'log-level',
                    options: LEVEL_OPTIONS,
                    value: p.get(LOG_LEVEL),
                    control: 'select',
                    onPick: (v) => p.set(LOG_LEVEL, v),
                }),
                p.nativeLogs
                    ? toggleRow({
                          title: t('Log WebRTC internals'),
                          subtitle: t('For calls that will not connect. Very noisy, and it ignores the level above.'),
                          checked: p.get(LOG_NATIVE) !== '0',
                          cls: 'log-native',
                          onChange: (on) => p.set(LOG_NATIVE, on ? '1' : '0'),
                      })
                    : nothing,
                // Android keeps the file in the app's private storage, so
                // reading it here is the only way to it there.
                fileLog
                    ? actionRow({
                          title: t('View log…'),
                          subtitle: t('The newest lines of the log file, to read, copy or save.'),
                          cls: 'view-log',
                          onClick: () => this.store.ui.open('log-view'),
                      })
                    : nothing,
                p.logPath
                    ? infoRow({
                          label: t('Log file'),
                          subtitle: t('Tap to copy the path.'),
                          value: p.logPath,
                          mono: true,
                          cls: 'path',
                          title: t('Copy the path'),
                          onClick: () => void this.store.ui.copy(p.logPath, t('Path copied')),
                      })
                    : nothing,
            ],
        );
    }

    /**
     * Where the page runs, in words, with the build where the app says it:
     * the Android app's free or gms build, the desktop's package.
     */
    #runsIn(): { value: string; plain: string } {
        const kind = this.buildKind;
        if (androidShell()) {
            if (kind === 'free') return { value: t('The Android app ({build})', { build: t('free build') }), plain: 'Android app (free)' };
            if (kind === 'gms') return { value: t('The Android app ({build})', { build: t('with Google Play services') }), plain: 'Android app (gms)' };
            return { value: t('The Android app'), plain: 'Android app' };
        }
        if (TauriTransport.available()) {
            const build = DESKTOP_BUILDS[kind];
            if (build) return { value: t('The desktop app ({build})', { build }), plain: `desktop app (${build})` };
            return { value: t('The desktop app'), plain: 'desktop app' };
        }
        return { value: t('This browser'), plain: 'browser' };
    }

    /** About's lines as label and value, in the order drawn; the media engine only where calls are built in. */
    #aboutLines(): AboutLine[] {
        return [
            { key: 'version', label: t('Version'), value: __APP_VERSION__ },
            { key: 'commit', label: t('Commit'), value: describeLabel(__APP_COMMIT__) },
            { key: 'tacky', label: 'libtacky', value: describeLabel(__TACKY_VERSION__) },
            { key: 'built', label: t('Built'), value: __BUILD_DATE__ },
            ...(modules.calls ? [{ key: 'engine' as const, label: t('Media engine'), ...this.#engineLine() }] : []),
            { key: 'runs-in', label: t('Runs in'), ...this.#runsIn() },
        ];
    }

    /*
     * What this build is, each line copied with a tap, and all of them at
     * once as plain text for a bug report (the user, 2026-10-10: "put
     * version in the About, client version etc.").
     */
    #about() {
        const lines = this.#aboutLines();
        const cls: Record<AboutLine['key'], string> = {
            version: 'version',
            commit: 'commit',
            tacky: 'tacky-version',
            built: 'build-date',
            engine: 'media-fixed',
            'runs-in': 'runs-in',
        };
        return card({ title: t('About'), cls: 'about' }, [
            ...lines.map((l) =>
                infoRow({
                    label: l.label,
                    value: l.value,
                    mono: true,
                    cls: cls[l.key],
                    title: t('Copy'),
                    onClick: () => void this.store.ui.copy(l.value),
                }),
            ),
            actionRow({
                title: t('Copy all'),
                subtitle: t('These lines as plain text, for a bug report.'),
                cls: 'copy-about',
                trailing: { button: t('Copy') },
                onClick: () => void this.store.ui.copy(aboutText(this.#aboutLines()), t('Copied')),
            }),
            // Only while the browser offers it (`state/install.ts`).
            installPrompt()?.available
                ? actionRow({
                      title: t('Install app'),
                      subtitle: t('Open another.im in its own window, with its icon among your apps.'),
                      cls: 'install-app',
                      trailing: { button: t('Install') },
                      onClick: () => void installPrompt()?.install(),
                  })
                : nothing,
        ]);
    }
}

/** The desktop app's packages by `build_kind`'s word (src-tauri/src/app.rs): names, not translated. */
const DESKTOP_BUILDS: Readonly<Record<string, string>> = { appimage: 'AppImage', flatpak: 'Flatpak', linux: 'Linux', windows: 'Windows', macos: 'macOS' };

/**
 * Which build of the app runs this page: the Android shell's `buildKind`
 * (`free` or `gms`), the desktop shell's `build_kind` (`appimage`,
 * `flatpak`, `linux`, `windows`, `macos`), or '' in a browser.
 */
export async function buildKindOf(): Promise<string> {
    const android = androidShell();
    if (android) return android.buildKind();
    if (!TauriTransport.available()) return '';
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string>('build_kind');
    } catch {
        return '';
    }
}

/**
 * A build's `git describe --long --always --dirty` as About shows it: the
 * tag, the commits since it when there are any, and the commit itself --
 * `v1.0.0-beta4 · 7cf64163`, `v0.4.4 +3 · 1a2b3c4-dirty` -- so a build on a
 * tag still names its commit (the user, 2026-10-12: "about-page should
 * include libtacky version and commit hash"). A bare hash (no tag to
 * describe by), "unknown" and anything else are shown as they came.
 */
export function describeLabel(describe: string): string {
    const m = /^(.+)-(\d+)-g([0-9a-f]{7,})(-dirty)?$/.exec(describe.trim());
    if (!m) return describe;
    const [, tag, since, hash, dirty] = m;
    return `${tag}${since === '0' ? '' : ` +${since}`} · ${hash}${dirty ?? ''}`;
}

/** One line of About: which, its label as drawn, its value. */
export interface AboutLine {
    key: 'version' | 'commit' | 'tacky' | 'built' | 'engine' | 'runs-in';
    label: string;
    value: string;
    /** The value in English, where the drawn one is in the interface's language. */
    plain?: string;
}

/**
 * About's "Copy all": the lines as plain text for a bug report, labelled in
 * English whatever the interface speaks, since the one reading it is a
 * developer and the values are what matter; the first line names the
 * product and its version.
 */
export function aboutText(lines: readonly AboutLine[]): string {
    const words: Record<AboutLine['key'], string> = {
        version: 'Version',
        commit: 'Commit',
        tacky: 'libtacky',
        built: 'Built',
        engine: 'Media engine',
        'runs-in': 'Runs in',
    };
    const out = [`another.im ${lines.find((l) => l.key === 'version')?.value ?? ''}`.trim()];
    for (const l of lines) {
        if (l.key === 'version') continue;
        out.push(`${words[l.key]}: ${l.plain ?? l.value}`);
    }
    return out.join('\n');
}

/**
 * The page ids the sheet had before, to the page that holds their rows now:
 * Security's lock and encryption under Privacy and security (its app
 * certificates went to Advanced, 2026-10-10), Appearance's rows on Chats and
 * appearance (2026-10-12). A `section` from anywhere goes through this, so a
 * shortcut written for the old pages still lands. `calls` is a page again
 * (its devices) since 2026-10-12; the media engine stays on About.
 */
export const SECTION_ALIASES: Readonly<Record<string, string>> = { security: 'privacy', appearance: 'chats' };

// The dialog-or-list rule is the sheet's (sheet.ts), shared with contact info.
export { dialogLayout };

/** Lower case with the diacritics taken off, so "ä" finds "a" and "Ё" finds "е". */
function fold(text: string): string {
    return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** The page `id` names now: itself, or where an old id's rows went. */
export function sectionId(id: string): string {
    return SECTION_ALIASES[id] ?? id;
}

/** `section` opens the sheet on one category's page (a feature's shortcut to its setting). */
registerSheet(
    'preferences',
    (props, { store, id }) => html`<aim-preferences .store=${store} .sheetId=${id} .section=${String(props.section ?? '')}></aim-preferences>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-preferences': AimPreferences;
    }
}

/** Where the desktop's presence key is kept, in Preferences' words. */
/**
 * Where this desktop keeps the store's key, as the Privacy card's status
 * line says it (the user, 2026-10-25): on Linux the login keyring and what
 * that does and does not protect; on a Mac the Secure Enclave where the
 * presence key is held there (the probe's hardware flag), else the
 * keychain; on Windows, Hello or the Credential Manager. An unsplit store
 * (a presence key not made yet) is opened by the plain keychain entry.
 */
export function deviceKeyStatus(os: DesktopOs, presence: PresenceProbe | null, split: boolean): string {
    if (os === 'linux') {
        return t('Key in your login keyring (GNOME Keyring or KWallet). Readable while you are logged in.');
    }
    if (os === 'macos') {
        if (split && presence?.kind === 'secure-enclave' && presence.hardware) {
            return t('Key in the Secure Enclave, released with Touch ID or your password.');
        }
        return split ? t('Key in the keychain, released with Touch ID or your password.') : t('Key in the keychain.');
    }
    return split && presence?.kind === 'windows-hello' ? t('Key held by Windows Hello.') : t('Key in the Credential Manager.');
}

/**
 * Where this phone keeps the store's key, as the Privacy card's status line
 * says it (the user, 2026-10-25: "android - keychain"): StrongBox where the
 * shell says the device key is sealed there, else the Android Keystore
 * (the TEE, or an Android 11 phone that cannot tell); "released with your
 * screen lock or fingerprint" where the store is split and its presence key
 * is bound to the screen lock in hardware.
 */
export function androidKeyStatus(strongBox: boolean, presence: boolean): string {
    if (strongBox) {
        return presence ? t('Key in StrongBox, released with your screen lock or fingerprint.') : t('Key in StrongBox.');
    }
    return presence ? t('Key in the Android Keystore, released with your screen lock or fingerprint.') : t('Key in the Android Keystore.');
}

/**
 * The one line that says the messages lock with the device (the user,
 * 2026-10-25: state/device-lock.ts): on a split store whose key the
 * platform releases only with its prompt -- the phone's fingerprint, face
 * or screen lock where the presence key is bound to it in hardware, Touch
 * ID on a Mac, Windows Hello. '' elsewhere: Linux, whose key needs nobody
 * and is never dropped; a phone with no secure screen lock, which the
 * presence rows' note covers; a store not split yet.
 */
export function lockLine(c: Pick<StorageControl, 'split' | 'deviceTiers' | 'deviceHardware'>, dk: Pick<DesktopKey, 'os' | 'presence'> | null): string {
    if (!c.split) return '';
    if (dk) {
        const p = dk.presence;
        if (dk.os === 'macos' && p?.available) return t('Your messages lock when the Mac locks and open again with Touch ID or your password.');
        if (dk.os === 'windows' && p?.kind === 'windows-hello') return t('Your messages lock when the PC locks and open again with Windows Hello.');
        return '';
    }
    return c.deviceTiers && c.deviceHardware === true ? t('Your messages lock when the phone locks and open again with your fingerprint, face or screen lock.') : '';
}
