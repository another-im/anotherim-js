import { accountLabel } from '../state/account-color.js';
import { chatStyles } from '../state/chat-style.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { onStoreOpen } from '../state/store.js';
import { serverHistory } from '../state/server-history.js';
import { retractHint } from '../state/retract-hint.js';
import {
    AUTOFETCH,
    AUTOFETCH_FOREIGN,
    AUTOFETCH_STICKERS,
    FILE_TRANSFER_P2P,
    AUTOFETCH_MAX,
    AUTOFETCH_METERED,
    KEEP_DECRYPTED,
    LINK_PREVIEWS,
    linkPreviewsOn,
    PRESERVE_HISTORY,
    preservesHistory,
    MESSAGES_FROM_STRANGERS,
    CHAT_AVATARS,
    CONTACT_TIME_IN_CHAT,
    DIALOG_MODE,
    LOG_LEVEL,
    LOG_NATIVE,
    LOG_TO_FILE,
    SECRET_FOREIGN_MTPROTO,
    MTPROTO_ENABLED,
    LEGACY_FILE_METADATA,
    legacyFileMetadata,
    directFallback,
    neverPlainFiles,
    FILE_DIRECT_FALLBACK,
    FILE_NEVER_PLAIN,
    MATRIX_E2E_ENABLED,
    FOLLOW_ROOMS,
    matrixE2eEnabled,
    mtprotoEnabled,
    MESSAGE_STYLING,
    SHOW_STICKERS,
    GIF_AUTOPLAY,
    USE_THREADS,
    ENTER_MODE,
    SEND_OFFLINE,
    mobileEnter,
    STATUS_DOTS,
    NETWORK_BADGES,
    ACCOUNT_LABELS,
    SAVED_MESSAGES,
    preferences,
    type Preferences,
} from '../state/preferences.js';
import { dialogModeSetting } from '../state/dialogs.js';
import { storageControl, type StorageControl } from '../state/storage.js';
import { desktopKey, type DesktopKey, type DesktopOs, type PresenceProbe } from '../state/desktop-key.js';
import { shortJid, sizeText } from './format.js';
import { outbox, type Outbox } from '../state/outbox.js';
import { chooseTheme, followSystem, followsSystem, onThemeChange, pickedTheme, type Theme } from '../state/theme.js';
import { workspaceAppearance } from '../state/workspace-appearance.js';
import { workspaces } from '../state/workspaces.js';
import { tags } from '../state/tags.js';
import { SCALES, chooseScale, currentScale, onScaleChange } from '../state/scale.js';
import { CUSTOM_CSS_MAX, customCss, customCssRemoved, customCssSafeMode, onCustomCss, resetCustomCss, setCustomCss } from '../state/custom-css.js';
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
import { LANGUAGE_NAMES, SUPPORTED, chooseLanguage, storedLanguage, systemLanguage, t, tn, type Language } from '../i18n/index.js';
import { accountsState } from '../state/accounts.js';
import { trustedSenders } from '../state/trusted-senders.js';
import { ICE_RELAY_ONLY, relayAvailability, relayOnly } from '../state/relay-only.js';
import { ownPresence } from '../state/own-presence.js';
import { accountLine } from './account-menu.js';
import { accountCards } from './account-page.js';
import { deltaChat } from '../state/deltachat.js';
import './sticker-packs-sheet.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { contribute } from './menus.js';
import { shortcut } from './shortcuts.js';
import { trayOf } from '../state/tray.js';
import { closeThisWindow } from '../state/windows.js';
import { windowFrameRows } from './window-controls.js';
import { installPrompt } from '../state/install.js';
import { registerDialog } from './sheets/registry.js';
import { modules } from '../build-config.js';
import { CONTACTS_FIRST, contactsFirst } from '../state/presence-gate.js';
import { SEND_CHAT_STATES } from '../state/typing.js';
import { ROOM_MARKERS_PUBLIC, SEND_CHAT_MARKERS } from '../state/readers.js';
import { SEND_IDLE } from '../state/idle.js';
import { SERVER_MUTE_LISTS } from '../state/push.js';
import { SCREEN_PROTECT, screenProtectKind, screenProtected, setScreenProtected } from '../state/screen-protect.js';
import { KEYBOARD_PAD_GUARD, keyboardPadGuarded, keyboardPadPresent, setKeyboardPadGuarded } from '../state/keyboard-pad.js';
import { notificationStyles } from './notifications-sheet.js';
import './avatar.js';
import { certificates, certificatesByBrowser } from '../state/certificates.js';
import type { CertificateTrust } from '../protocol/generated/api.js';
import { certificateSummary } from './certificate-prompt.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, blockRow, card, chevron, choiceRow, infoRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { licenseGroups, loadLicenses, loadLicenseText, type LicenseGroup, type Licenses } from '../state/licenses.js';
import { icon, type IconName } from './icon.js';
import { callDevices, type DevicesState } from '../state/call-devices.js';
import './theme-picker.js';
import './device-test.js';
import { NARROW, dialogLayout } from './sheet.js';
import { androidShell } from '../state/android-shell.js';
import './sheets/log-view.js';
import { errorText } from '../state/observable.js';
import { canLockNow, deviceLock } from '../state/device-lock.js';
import { shownJid } from '../protocol/jid.js';
import { chatlistView } from '../state/chatlist-view.js';

/** One page of the settings: what the list calls it, and its cards. */
interface Section {
    id: string;
    title: string;
    subtitle: string;
    icon: IconName;
    cards: () => unknown[];
    /** Words the search also finds the page by: a name it had before. */
    keywords?: string;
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
// The theme (`state/theme.ts`): the system's light or dark, or one by hand.
const THEME_OPTIONS: ReadonlyArray<{ label: string; value: 'system' | Theme }> = [
    { label: t('System'), value: 'system' },
    { label: t('Day'), value: 'day' },
    { label: t('Night'), value: 'night' },
];

/**
 * A page in a browser tab rather than in the desktop or Android app: where
 * what the page keeps is the browser's, and says so.
 */
function browserTab(): boolean {
    return !TauriTransport.available() && !androidShell();
}

/** How long after the last key the Custom CSS text is applied. */
const CSS_APPLY_MS = 400;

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

/**
 * The cache limit: the bound on the kept copies of sent files, in bytes
 * (`SENT_FILES_CAP`), Unlimited (`0`) last (the user, 2026-11-01).
 */
const CACHE_LIMIT_OPTIONS = [
    { label: t('128 MB'), value: String(128 * 1024 * 1024) },
    { label: t('512 MB'), value: String(512 * 1024 * 1024) },
    { label: t('2 GB'), value: String(2 * 1024 * 1024 * 1024) },
    { label: t('8 GB'), value: String(8 * 1024 * 1024 * 1024) },
    { label: t('Unlimited'), value: '0' },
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
 * page of cards (`settings-rows.ts`): Accounts, Appearance (how things
 * look), Behaviour (what a chat does), Calls and notifications (the call
 * devices with a check of each, then the notifications), Data and storage (the
 * network's auto-downloads, the cache, the database's encryption, the
 * backup), Privacy (the privacy rules with the contacts-first switch and
 * screenshot protection, then the history's), and Expert settings (the
 * build's version lines, then the log).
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
 * dialog has no account in it: since 2026-10-27 (the user: "We should move
 * *all* account (and online)-dependant things from Settings to the account
 * menu in header") the Accounts category is gone -- each account's page,
 * with its password and server, push, blocked contacts, certificates, Link
 * a device, disable and remove, opens from the account menu
 * (account-page.ts), and adding an account is the account switcher's -- and
 * the search here lists that page's cards to open it. What stays reads as
 * the installation's although some of it reaches every account's server:
 * the strangers and contacts-first rules, typing and last-active sharing,
 * link previews and history (one choice for every account), filtering
 * muted chats on the server (one switch over every account's push),
 * auto-download, and the app's own certificates.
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
        notificationStyles,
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
            .row.category,
            .row.add-account {
                gap: 12px;
            }

            .category .glyph,
            .row.add-account .glyph {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--accent);
            }

            /* Expert settings' Custom CSS: a code field, a few lines tall, the rows' width. */
            textarea.custom-css-text {
                display: block;
                width: 100%;
                min-height: 160px;
                padding: 8px 10px;
                box-sizing: border-box;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font-family: var(--font-mono);
                font-size: var(--font-size-small);
                line-height: 1.4;
                resize: vertical;
                tab-size: 4;
                white-space: pre;
                overflow: auto;
            }

            textarea.custom-css-text:focus-visible {
                border-color: var(--accent);
                outline: none;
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

            .account-row .dot--free {
                background: var(--presence-chat);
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

            .account-row .dot--xa {
                background: var(--background);
                box-shadow: inset 0 0 0 2px var(--presence-xa);
            }

            .delivery--warn .sub {
                color: var(--warning);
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

            .side .card.install {
                margin-top: 12px;
            }

            /* The version, two small lines, one line each (the user,
               2026-11-23): the side's bottom left corner in the dialog,
               the end of the list on a phone. Its words can be selected,
               and a line too long for the column ends in an ellipsis,
               never a break. "on" dim, the rest in the primary text
               colour. A line opens its details on hover, focus or a
               long press (the tip), above the lines. */
            .version-foot {
                position: relative;
                display: block;
                margin: 16px 0 0;
                padding: 8px 6px;
                min-width: 0;
                font-size: var(--font-size-tiny);
                line-height: 1.45;
                color: var(--text-primary);
                user-select: text;
                -webkit-user-select: text;
            }

            /* Each line a button: a click or Enter copies its details. */
            .version-foot .line {
                display: block;
                width: 100%;
                padding: 0 2px;
                border: 0;
                border-radius: 2px;
                background: none;
                color: inherit;
                font: inherit;
                text-align: left;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                cursor: pointer;
                user-select: text;
                -webkit-user-select: text;
            }

            .version-foot .line:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: -1px;
            }

            .version-foot .dim {
                color: var(--text-dim);
            }

            /* Within the foot's width (the side would clip it), a long
               line wrapping inside the tip rather than past it. */
            .version-foot .tip {
                position: absolute;
                left: 0;
                right: 0;
                bottom: calc(100% - 4px);
                z-index: 2;
                padding: 8px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--surface);
                box-shadow: var(--shadow-sheet);
                color: var(--text-primary);
                white-space: pre-wrap;
                overflow-wrap: anywhere;
            }

            /* The line between Expert settings and Licenses. */
            .nav-divider {
                margin: 8px 14px;
                border: 0;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .categories .nav-divider {
                margin: 4px 16px;
            }

            .license-names,
            .license-note {
                margin: 0 0 8px;
                font-size: var(--font-size-small);
                line-height: 1.45;
                color: var(--text-dim);
                overflow-wrap: anywhere;
                user-select: text;
                -webkit-user-select: text;
            }

            .license-texts {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
            }

            .license-text {
                margin: 0;
                max-height: 60vh;
                overflow: auto;
                font-family: var(--font-mono);
                font-size: var(--font-size-tiny);
                line-height: 1.4;
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                color: var(--text-primary);
                user-select: text;
                -webkit-user-select: text;
            }

            .side .version-foot {
                margin-top: auto;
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
    /** Which build of the app this is (`buildKindOf`), '' until known and in a browser. */
    @state() private buildKind = '';
    /** The system and CPU the binary runs on (`buildTargetOf`), null until known and in a browser. */
    @state() private buildTarget: BuildTarget | null = null;
    /** The parts the libtacky build carries, one per line of its version's details (`libraryParts`), null until it answers. */
    @state() private parts: string[] | null = null;
    /** The Licenses page's list (ui/public/licenses/components.json): null until read, 'error' when it would not load. */
    @state() private licenses: Licenses | 'error' | null = null;
    /** The licence groups open on the Licenses page, by expression. */
    @state() private licenseOpen: ReadonlySet<string> = new Set();
    /** A licence text open on the Licenses page: its name, its file, and the text once read ('' while reading, null when it would not load). */
    @state() private licenseText: { name: string; file: string; body: string | null } | null = null;
    /** Which line's details are open (hover, focus, a long press): the app's, libtacky's, or none. */
    @state() private versionTip: 'app' | 'tacky' | null = null;
    /** The dialog (a desktop window) rather than the list (phone width, Android). */
    @state() private wide = dialogLayout();
    /** The call devices as `state/call-devices.ts` has them, for the Calls page. */
    @state() private devices: DevicesState | null = null;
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
            // The accounts' names (state/account-color.ts accountLabel).
            chatStyles(this.store).subscribe(bump),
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
                (key) => (key === CONTACTS_FIRST || key === SEND_CHAT_STATES || key === SEND_CHAT_MARKERS || key === ROOM_MARKERS_PUBLIC || key === SEND_IDLE || key === SERVER_MUTE_LISTS || key === SCREEN_PROTECT || key === KEYBOARD_PAD_GUARD || key === ICE_RELAY_ONLY) && bump(),
            ),
            trayOf(this.store)?.subscribe(bump) ?? (() => undefined),
            accountsState(this.store).subscribe(bump),
            // Data and storage's trusted senders, read late and changed on other devices.
            trustedSenders(this.store).subscribe(bump),
            deltaChat(this.store).subscribe(bump),
            ownPresence(this.store).subscribe(bump),
            // "Keep history on the server": each online account's archive answers late.
            serverHistory(this.store).subscribe(bump),
            // "Hide my IP address": whether each online server has a relay answers late.
            relayAvailability(this.store).subscribe(bump),
            retractHint(this.store).subscribe(bump),
            // Appearance's Show workspaces, switched from the list title's menu too.
            chatlistView(this.store).subscribe(bump),
            // Behaviour's workspace switches, synced: another device's turn shows here.
            tags(this.store).subscribe(bump),
            // Appearance's "This workspace uses its own theme" follows the workspace in front.
            workspaceAppearance(this.store).subscribe(bump),
            onThemeChange(bump),
            onWallpaperChange(bump),
            onScaleChange(bump),
            onCustomCss(bump),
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
        void this.store.settings.read(KEYBOARD_PAD_GUARD).catch(() => '');
        void this.store.settings.read(ICE_RELAY_ONLY).catch(() => '');
        const install = installPrompt();
        if (install) this.#off.push(install.subscribe(bump));
        if (this.#outbox.available) void this.#outbox.refreshUsage();
        void this.#loadBuildKind();
        if (!certificatesByBrowser()) {
            // An answer to the certificate prompt changes the list.
            this.#off.push(certificates(this.store).subscribe(() => void this.#loadCerts()));
            void this.#loadCerts();
        }
    }

    async #loadBuildKind() {
        void libraryCarries(this.store, androidShell() ? 'android' : TauriTransport.available() ? 'desktop' : 'browser').then((p) => (this.parts = p));
        this.buildTarget = await buildTargetOf();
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
     * `#encryptionRows`, the search's account), as one key: the list re-read
     * after `account <Removed>` has to redraw the search's account (#48).
     */
    #drawnState(): string {
        const st = this.store.state;
        return `${st.mediaEngine}\n${st.storageStatus}\n${st.activeAccount}\n${st.accounts.join(' ')}`;
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
        this.#cssFlush();
    }

    /**
     * The pages, in the order the list shows them: most often wanted first,
     * Expert settings last (the user, 2026-10-05: "Settings categories, like in
     * Telegram"; 2026-10-10: "it should be logical and intuitive"; 2026-10-27:
     * "Move out 'Chats' from 'Appearance' to root of Settings", and the
     * database encryption's information from Privacy and security to
     * About). Each subtitle names what that page holds on this host. A page
     * whose cards all come out empty here is left out of the list.
     */
    #sections(p: Preferences): Section[] {
        const sent = this.#outbox!.available;
        const backup = modules.backup;
        const desktopShell = TauriTransport.available() && !androidShell();
        return [
            {
                id: 'accounts',
                // "Accounts" again (the user, 2026-11-03: "Accounts &
                // connection -> rename to Accounts"); it keeps the app's
                // certificates.
                title: t('Accounts'),
                subtitle: t('Add an account, or open one to edit it'),
                icon: 'login',
                // The app's own certificates last (they were on Advanced until
                // 2026-11-01).
                cards: () => [this.#accounts(p), this.#certificatesCard()],
            },
            {
                id: 'appearance',
                title: t('Appearance'),
                subtitle: t('Theme, accent colour, scale, wallpaper, avatars, language'),
                icon: 'palette',
                // How the chats look, and where their dialogs open, in a card
                // of their own (the user, 2026-11-12: "status dots and network
                // badges (as well as show avatars) should go to appearance. as
                // well as where dialogs open"; on Chats until then). Since
                // 2026-11-22 Appearance is how things look and Behaviour what
                // they do: text formatting and stickers shown came here too.
                cards: () => [this.#appearance(), this.#chatLook(p)],
            },
            {
                // "Behaviour", once "Chats" (the user, 2026-11-22: "rename the
                // 'Chats' settings section to Behaviour, and sort out what
                // belongs to Appearance and what to Behaviour"): what a chat
                // does -- Enter, sending offline, threads, the stickers'
                // download. `chats` still leads here (SECTION_ALIASES), and
                // the search still finds it as Chats.
                id: 'behaviour',
                title: t('Behaviour'),
                subtitle: t('Double Enter, sending offline, threads, stickers'),
                icon: 'chatBubble',
                keywords: t('Chats'),
                cards: () => [this.#behaviour(p)],
            },
            {
                // One page, "Calls and notifications" (the user, 2026-11-22:
                // "Calls & notifications — unite that to Calls and
                // notifications"): the call devices, then the notifications.
                // The id is the notifications', which every host has; `calls`
                // leads here (SECTION_ALIASES).
                id: 'notifications',
                title: t('Calls and notifications'),
                subtitle: modules.calls
                    ? desktopShell
                        ? t('Microphone, camera, sound, combining, muted chats, tray')
                        : t('Microphone, camera, sound, combining, muted chats')
                    : desktopShell
                      ? t('Sound, combining, muted chats, tray')
                      : t('Sound, combining, muted chats'),
                icon: 'notifications',
                keywords: `${t('Calls')} ${t('Notifications')}`,
                cards: () => [this.#callDevices(), this.#notifications()],
            },
            {
                // "Data and storage" (the user, 2026-11-03: "we should have
                // "Data and storage" (network, roaming, wifi, storage, cache,
                // backup)"), four cards: Network -- the auto-downloads,
                // mobile data, the direct fallback --, Storage -- the cache
                // --, Encryption -- how this device's store and the
                // attachments are kept (the user, 2026-11-09: "move
                // 'Encryption' to 'Data and storage'") --, and Backup, last
                // since it copies out what the cards above describe. The id
                // stays, so a link or a search to it still lands. No roaming
                // row: there is no such setting.
                id: 'storage',
                title: t('Data and storage'),
                subtitle:
                    sent && androidShell()
                        ? backup
                            ? t('Auto-download, mobile data, cache, encryption, backup')
                            : t('Auto-download, mobile data, cache, encryption')
                        : sent
                          ? backup
                              ? t('Auto-download, cache, encryption, backup')
                              : t('Auto-download, cache, encryption')
                          : backup
                            ? t('Auto-download, encryption, backup')
                            : t('Auto-download, encryption'),
                icon: 'hardDrive',
                cards: () => [this.#network(p), this.#cache(), this.#database(p), this.#backup()],
            },
            {
                // After Data and storage, "Privacy" (the user, 2026-11-09:
                // "divide 'Privacy and security' (rename it to just Privacy)
                // into two parts - about privacy and history"): the privacy
                // rules, then what is kept of the history, here and on the
                // server. The id stays, and `security` still leads here
                // (SECTION_ALIASES).
                id: 'privacy',
                title: t('Privacy'),
                subtitle: t('Strangers, contact requests, typing, read receipts, last active, link previews, IP address, history'),
                icon: 'shield',
                cards: () => [this.#privacy(p), this.#history()],
            },
            {
                // "Expert settings" (the user, 2026-11-04: "let's make
                // 'Expert settings' tab. Into this tab we should move version
                // information -- can be like in 0.7.5-beta: build version,
                // date, commit id, libtacky version etc. Also in 'Expert
                // settings' should be moved logging"): the build's lines,
                // then the log. It takes Advanced's place, last of the
                // categories. The version went to the foot of the categories
                // (`#versionFoot`; the user, 2026-11-22).
                id: 'expert',
                title: t('Expert settings'),
                subtitle: TauriTransport.available() ? t('Log file, log level, experimental, custom CSS') : t('Log level, experimental, custom CSS'),
                icon: 'terminal',
                cards: () => [this.#logCard(p), this.#experimental(p), this.#customCssCard()],
            },
            {
                // "Licenses" after Expert settings, a line above it (the
                // user, 2026-11-23): the app's and libtacky's licences and
                // every component they include, grouped by licence, each
                // text bundled (ui/public/licenses, tools/licenses.py).
                id: 'licenses',
                title: t('Licenses'),
                subtitle: t('anotherim-js, libtacky and what they include'),
                icon: 'info',
                cards: () => this.#licensesPage(),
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
            return html`<aim-sheet data-sheet="preferences" heading=${t('Preferences')}>
                <div class="settings">
                    ${this.#searchField()}
                    ${this.query.trim() ? this.#results(sections) : this.#categories(sections)}
                </div>
            </aim-sheet>`;
        }
        return html`<aim-sheet data-sheet="preferences" heading=${open.title}>
            <button slot="lead" type="button" class="tool back" title=${t('Back')} @click=${() => (this.section = '')}>
                ${icon('arrowBack', 18)}<span class="sr-only">${t('Back')}</span>
            </button>
            <div class="settings">${open.cards()}</div>
        </aim-sheet>`;
    }

    /**
     * Settings, Accounts, first of the categories, as up to 0.7.6 (the user,
     * 2026-10-12: "Accounts. here we can add, edit or remove accounts";
     * again 2026-10-27, on 0.7.10's lone Add an account: "0.7.0-like
     * behaviour: in the app settings there is "Accounts" where we have
     * accounts list - and there we have possibility to edit account
     * settings or add new one"): every account with its picture, its dot and
     * its status, each opening its account page (account-page.ts, the
     * account menu's Account settings) over this sheet, and Add an account,
     * which opens the shell's sign-in sheet.
     */
    #addAccount = () => {
        this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));
        this.store.ui.closeKind('preferences');
    };

    #accounts(p: Preferences) {
        // Without one just removed, which is not drawn "disabled" until the store's list catches up (#48).
        const accounts = accountsState(this.store).listed(this.store.state.accounts);
        // The account's name after a chat's name in the list (the user,
        // 2026-11-27: optional): only there with two accounts or more, as
        // the label is, so the switch is too.
        const label = accounts.length > 1
            ? toggleRow({
                  title: t('Show account name in chat list'),
                  checked: p.get(ACCOUNT_LABELS) === '1',
                  cls: 'account-labels',
                  onChange: (on) => p.set(ACCOUNT_LABELS, on ? '1' : '0'),
              })
            : nothing;
        return card({ title: t('Accounts'), cls: 'accounts', bare: true }, [
            ...accounts.map((x) => {
                const line = accountLine(this.store, x, t('disabled'));
                const name = ownPresence(this.store).name(x) || shortJid(x);
                return html`<button type="button" class="row action account-row" data-acc=${x} @click=${() => this.store.ui.open('account', { acc: x })}>
                    <span class="face"
                        ><aim-avatar style="--size:36px" .acc=${x} .jid=${x} .name=${name}></aim-avatar
                        ><span class="dot dot--${line.tone || 'idle'}"></span
                    ></span>
                    <span class="text">
                        <span class="title">${accountLabel(this.store, x, name)}</span>
                        <span class="sub">${x} · ${line.text}</span>
                    </span>
                    <span class="trail">${chevron()}</span>
                </button>`;
            }),
            actionRow({ title: t('Add an account…'), cls: 'add-account', trailing: 'none', onClick: this.#addAccount }),
            label,
        ]);
    }

    /** The phone's list of categories: a row per page, its subtitle naming what it holds. */
    #categories(sections: Section[]) {
        return html`<section class="card categories" aria-label=${t('Categories')}>
            <div class="rows">
                ${sections.map(
                    (s) => html`${s.id === 'licenses' ? html`<hr class="nav-divider" />` : nothing}<button type="button" class="row action category" data-section=${s.id} @click=${() => (this.section = s.id)}>
                        <span class="glyph">${icon(s.icon, 20)}</span>
                        <span class="text">
                            <span class="title">${s.title}</span>
                            <span class="sub">${s.subtitle}</span>
                        </span>
                        <span class="trail">${chevron()}</span>
                    </button>`,
                )}
            </div>
        </section>
        ${this.#foot()}`;
    }

    /**
     * The foot of the category list, in the phone's list and down the
     * dialog's side: Install app where the browser offers it. The version lines that
     * stood here (2026-11-01) are Expert settings' Version card since
     * 2026-11-04 (`#versionCard`).
     */
    #foot() {
        const install = installPrompt();
        return html`${this.#versionFoot()}${install?.available
                ? card({ title: t('Install app'), cls: 'install', bare: true }, [
                      actionRow({
                          title: t('Install app'),
                          subtitle: t('Its own window and an icon among your apps.'),
                          cls: 'install-app',
                          trailing: { button: t('Install') },
                          onClick: () => void install.install(),
                      }),
                  ])
                : nothing}`;
    }

    /**
     * Settings, Licenses (the user, 2026-11-23): one plain paragraph, the
     * app's and libtacky's licences, then every component they include
     * grouped by licence (`licenseGroups`), a group opening to its
     * components and its licence texts, and all the components' notices. A
     * text opens in place of the cards, with Back. The list is read once,
     * the first time the sheet draws.
     */
    #licensesPage() {
        if (this.licenses === null) this.#licensesRead ??= this.#loadLicenses();
        const view = this.licenseText;
        if (view) {
            return [
                card({ title: view.name, cls: 'license-text-card' }, [
                    actionRow({ title: t('Back'), cls: 'license-back', trailing: 'none', onClick: () => (this.licenseText = null) }),
                    view.body === null
                        ? noteRow(t('Could not load the text.'), { error: true })
                        : blockRow(html`<pre class="license-text">${view.body || t('Loading…')}</pre>`),
                ]),
            ];
        }
        const open = (name: string, file: string) => () => void this.#openLicense(name, file);
        const list = this.licenses;
        return [
            card({ title: t('Licenses'), cls: 'licenses-own', bare: true, desc: html`${t('anotherim-js is free software under the MPL 2.0, built on libtacky under the GPL 3.0 or later.')} ${t('As a whole the app is under the GPL 3.0 or later. The components below each have their own license.')}` }, [
                actionRow({ title: 'anotherim-js', subtitle: 'MPL-2.0', cls: 'license-app', trailing: { button: t('View license') }, onClick: open('anotherim-js · MPL-2.0', 'MPL-2.0.txt') }),
                actionRow({ title: 'libtacky', subtitle: 'GPL-3.0-or-later', cls: 'license-libtacky', trailing: { button: t('View license') }, onClick: open('libtacky · GPL-3.0-or-later', 'GPL-3.0-or-later.txt') }),
            ]),
            card({ title: t('Included components'), cls: 'licenses-components' }, list === 'error'
                ? [noteRow(t('Could not load the list.'), { error: true })]
                : list === null
                  ? [noteRow(t('Loading…'))]
                  : [
                        ...licenseGroups(list.components, list.texts).flatMap((g) => this.#licenseGroup(g, open)),
                        actionRow({ title: t('All notices'), subtitle: t('The license and notice files of every component.'), cls: 'license-notices', trailing: { button: t('View') }, onClick: open(t('All notices'), 'NOTICES.txt') }),
                    ]),
        ];
    }

    /** One licence's group: its expression and count, opening to its components and its texts. */
    #licenseGroup(g: LicenseGroup, open: (name: string, file: string) => () => void) {
        const expanded = this.licenseOpen.has(g.license);
        const toggle = () => {
            const next = new Set(this.licenseOpen);
            if (!next.delete(g.license)) next.add(g.license);
            this.licenseOpen = next;
        };
        return [
            actionRow({ title: g.license, subtitle: tn('{n} component', '{n} components', g.components.length), cls: 'license-group', expanded, onClick: toggle }),
            expanded
                ? blockRow(
                      html`<p class="license-names">${g.components.map((c) => (c.version ? `${c.name} ${c.version}` : c.name)).join(', ')}</p>
                          ${g.notes.map((n) => html`<p class="license-note">${n}</p>`)}
                          <div class="license-texts">
                              ${g.texts.map((x) => html`<button type="button" class="btn btn--quiet license-view" data-file=${x.file} @click=${open(x.name, x.file)}>${x.name}</button>`)}
                          </div>`,
                      'license-group-body',
                  )
                : nothing,
        ];
    }

    /** The list's one read (the sheet asks every page for its cards as it draws). */
    #licensesRead: Promise<void> | null = null;

    async #loadLicenses() {
        this.licenses = (await loadLicenses()) ?? 'error';
    }

    async #openLicense(name: string, file: string) {
        this.licenseText = { name, file, body: '' };
        const body = await loadLicenseText(file);
        if (this.licenseText?.file === file) this.licenseText = { name, file, body };
    }

    /**
     * The version in the side's bottom left corner, and at the end of the
     * phone's list: two lines, one line each (the user, 2026-11-23):
     * `anotherim-js 0.9.0-beta7 (flatpak)` and `on libtacky 1.3.0-rc1 (Linux
     * x86_64)`, "on" dim. Each line is a button: its details open above the
     * lines on hover, keyboard focus or a long press (the app's commit, the
     * shell, the webview and the UI's libraries; libtacky's commit and the
     * parts the build carries), one per line, and a click or Enter copies
     * the line with them.
     */
    #versionFoot() {
        const host: VersionHost = androidShell() ? 'android' : TauriTransport.available() ? 'desktop' : 'browser';
        const os = host === 'desktop' ? desktopKey(this.store).os : undefined;
        const foot = versionFoot({
            version: __APP_VERSION__,
            appDescribe: __APP_COMMIT__,
            tackyDescribe: __TACKY_VERSION__,
            pkg: packageWord(host, this.buildKind, os),
            target: targetWords(host, this.buildTarget, os),
            runtime: runtimeLines(host, this.buildTarget, typeof navigator === 'undefined' ? '' : navigator.userAgent),
            libraries: __UI_LIBRARIES__,
            parts: this.parts,
        });
        const open = this.versionTip;
        const line = (which: 'app' | 'tacky', words: unknown) =>
            html`<button
                type="button"
                class="line ${which}-version"
                aria-describedby=${open === which ? 'version-tip' : nothing}
                aria-expanded=${open === which ? 'true' : 'false'}
                @pointerenter=${(e: PointerEvent) => {
                    if (e.pointerType === 'mouse') this.versionTip = which;
                }}
                @pointerleave=${(e: PointerEvent) => {
                    if (e.pointerType === 'mouse' && this.shadowRoot?.activeElement !== e.currentTarget) this.versionTip = null;
                }}
                @focus=${() => (this.versionTip = which)}
                @blur=${() => {
                    if (this.versionTip === which) this.versionTip = null;
                }}
                @contextmenu=${(e: Event) => {
                    // A long press on a touch screen: the details, not the system's menu.
                    e.preventDefault();
                    this.versionTip = which;
                }}
                @click=${() => void this.store.ui.copy(versionFootCopy(foot, which), t('Copied'))}
                @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'Escape' && this.versionTip) {
                        e.stopPropagation();
                        this.versionTip = null;
                    }
                }}
            >${words}</button>`;
        return html`<div class="version-foot">
            ${line('app', html`anotherim-js ${foot.appVersion} (${foot.pkg})`)}
            ${line('tacky', html`<span class="dim">${t('on')}</span> libtacky ${foot.tackyVersion} (${foot.target})`)}
            ${open ? html`<div class="tip ${open}" id="version-tip" role="tooltip">${(open === 'app' ? foot.appDetails : foot.tackyDetails).join('\n')}</div>` : nothing}
        </div>`;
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
                    <h2 class="group-title" data-keywords=${s.keywords ?? ''}>${s.title}</h2>
                    <div class="settings ${this.wide ? 'paned' : ''}">${s.cards()}</div>
                </div>`,
            )}
            ${this.#accountResults()}
            <p class="no-results" hidden>${t('No settings match “{query}”.', { query: this.query.trim() })}</p>
        </div>`;
    }

    /**
     * What is an account's is still found here, though it lives in the
     * account menu since 2026-10-27 (account-menu.ts): while a search runs,
     * a group headed Account settings with the account page's cards
     * (`accountCards`), each a row opening that page scrolled to the card,
     * and the sticker packs, each over this sheet so Back returns to the
     * search. They are the account in front's, whose name heads the card;
     * with none in front, the first account's. Add an account is found under
     * Accounts, the first category.
     */
    #accountResults() {
        const listed = accountsState(this.store).listed(this.store.state.accounts);
        const active = this.store.state.activeAccount;
        const acc = active && listed.includes(active) ? active : (listed[0] ?? '');
        const name = acc ? ownPresence(this.store).name(acc) || shortJid(acc) : '';
        return html`<div class="result-group account-results" data-section="account">
            <h2 class="group-title">${t('Account settings')}</h2>
            <div class="settings ${this.wide ? 'paned' : ''}">
                ${acc
                    ? card({ title: name, cls: 'account-links' }, [
                          ...accountCards()
                              // Delta Chat only where the account's server has the gateway.
                              .filter((c) => c.card !== 'deltachat' || deltaChat(this.store).available(acc))
                              .map((c) =>
                              actionRow({
                                  title: c.title,
                                  subtitle: c.subtitle,
                                  cls: `account-link account-link--${c.card}`,
                                  onClick: () => this.store.ui.open('account', { acc, card: c.card }),
                              }),
                          ),
                          actionRow({
                              title: t('Stickers'),
                              subtitle: t('Public packs on your server, and your own.'),
                              cls: 'account-link sticker-packs',
                              onClick: () => this.store.ui.open('sticker-packs', { acc, tab: 'all' }),
                          }),
                      ])
                    : nothing}
            </div>
        </div>`;
    }

    override updated() {
        this.#filter();
        // The Notifications page's rows are drawn by an element of their
        // own into this tree, a render later: thinned once they are there.
        const late = [...this.renderRoot.querySelectorAll<LitElement>('.results aim-notification-settings')];
        if (late.length) void Promise.all(late.map((e) => e.updateComplete)).then(() => this.#filter());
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
            const head = group.querySelector<HTMLElement>('.group-title');
            const page = `${head?.textContent ?? ''} ${head?.dataset.keywords ?? ''}`;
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
        return html`<aim-sheet data-sheet="preferences" bare class="dialog" heading=${open.title}>
            <div class="dlg">
                <nav class="side" aria-label=${t('Categories')}>
                    <h2 class="side-title">${t('Preferences')}</h2>
                    ${this.#searchField()}
                    ${sections.map(
                        (s) => html`${s.id === 'licenses' ? html`<hr class="nav-divider" />` : nothing}<button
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
                    ${this.#foot()}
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
            return;
        }
        if (sectionId(this.section) === id) return;
        this.section = id;
        await this.updateComplete;
        const pane = this.renderRoot.querySelector<HTMLElement>('.pane');
        if (pane) pane.scrollTop = 0;
    }

    /*
     * One choice over one state (`state/theme.ts`; the user, 2026-10-27,
     * replacing the two switches of 2026-10-12): System, the default, Day or
     * Night. System follows the system's light or dark; Day or Night is a
     * pick by hand. The accent is the picker's own row. The card has no
     * heading of its own: the page's title says it.
     */
    /**
     * While the workspace in front has its own theme or accent, what is picked
     * here shows only outside it (the user, 2026-11-26): one line saying so,
     * Edit opening that workspace's editor.
     */
    #workspaceTheme() {
        const w = workspaces(this.store).current;
        const a = workspaceAppearance(this.store).of(w);
        if (!w || (!a.theme && !a.accent)) return nothing;
        return actionRow({
            title: t('This workspace uses its own theme'),
            cls: 'ws-theme',
            trailing: { button: t('Edit') },
            onClick: () => this.store.ui.open('workspace-editor', { id: w.id }),
        });
    }

    #appearance() {
        return card(
            {
                title: t('Appearance'),
                cls: 'appearance',
                bare: true,
                desc: browserTab() ? t('Kept in this browser.') : t('Kept on this device.'),
            },
            [
                this.#workspaceTheme(),
                choiceRow({
                    title: t('Theme'),
                    name: 'theme',
                    options: THEME_OPTIONS,
                    value: followsSystem() ? 'system' : pickedTheme(),
                    onPick: (v) => (v === 'system' ? followSystem() : chooseTheme(v)),
                }),
                blockRow(html`<aim-theme-picker></aim-theme-picker>`, 'theme'),
                choiceRow({
                    title: t('Interface scale'),
                    name: 'scale',
                    options: SCALE_OPTIONS,
                    value: currentScale(),
                    onPick: (v) => chooseScale(v),
                }),
                ...this.#wallpaper(),
                ...windowFrameRows(() => this.rev++),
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
        // Choose and Forget only while Picture is the wallpaper, or a
        // picture just refused says why (Picture with none chosen opens the
        // chooser by itself).
        const pictureRows = wallpaperKind() === 'image' || !!this.wallpaperError;
        return [
            choiceRow({
                title: t('Chat wallpaper'),
                subtitle: t('A pattern in the accent colour, a plain one or a picture of yours.'),
                name: 'wallpaper',
                options: WALLPAPER_OPTIONS,
                value: wallpaperKind(),
                onPick: (v) => (v === 'image' && !picture ? this.#chooseWallpaper() : setWallpaperKind(v)),
            }),
            pictureRows
                ? actionRow({
                      title: picture ? t('Change the picture…') : t('Choose a picture…'),
                      subtitle: this.wallpaperError || undefined,
                      cls: `wallpaper-picture ${this.wallpaperError ? 'refused' : ''}`,
                      trailing: { button: t('Choose') },
                      onClick: () => this.#chooseWallpaper(),
                  })
                : nothing,
            pictureRows && picture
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
                    ? browserTab()
                        ? t('That picture is too large to keep in this browser.')
                        : t('That picture is too large to keep on this device.')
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

    /** How the chats look on Appearance: the pictures, their marks, the text's formatting, the stickers, and where the dialogs open. */
    #chatLook(p: Preferences) {
        const view = chatlistView(this.store);
        return card({ title: t('Chats'), cls: 'chat-look' }, [
            // The list title's "Show workspaces" (state/chatlist-view.ts), here too
            // (the user, 2026-11-24): off, the list is the account in front's.
            toggleRow({
                title: t('Show workspaces'),
                checked: view.workspacesShown,
                cls: 'chatlist-workspaces',
                onChange: (on) => view.setWorkspacesShown(on),
            }),
            toggleRow({
                title: t('Show avatars in chats'),
                checked: p.get(CHAT_AVATARS) !== '0',
                cls: 'chat-avatars',
                onChange: (on) => p.set(CHAT_AVATARS, on ? '1' : '0'),
            }),
            // A switch each for the dots and the network badges (the user,
            // 2026-11-12; one switch from 2026-11-04 until then): the badge
            // sits at the picture's top left, the dot at its bottom right.
            toggleRow({
                title: t('Show status dots'),
                checked: p.get(STATUS_DOTS) !== '0',
                cls: 'status-dots',
                onChange: (on) => {
                    // Pin the badges' own value first (migrateNetworkBadges).
                    if (!this.store.settings.get(NETWORK_BADGES)) p.set(NETWORK_BADGES, p.get(NETWORK_BADGES));
                    p.set(STATUS_DOTS, on ? '1' : '0');
                },
            }),
            toggleRow({
                title: t('Show network badges'),
                checked: p.get(NETWORK_BADGES) !== '0',
                cls: 'network-badges',
                onChange: (on) => p.set(NETWORK_BADGES, on ? '1' : '0'),
            }),
            // The chat with ourselves as "Saved messages" with a bookmark, or,
            // off (the default), as our own contact: our name and picture
            // (state/self-chat.ts; the user, 2026-11-23).
            toggleRow({
                title: t('Show self contact as Saved messages'),
                checked: p.get(SAVED_MESSAGES) === '1',
                cls: 'saved-messages',
                onChange: (on) => p.set(SAVED_MESSAGES, on ? '1' : '0'),
            }),
            // Off by default: their time lives in Contact info (the user, 2026-11-19).
            toggleRow({
                title: t("Show contact's time in chat"),
                checked: p.get(CONTACT_TIME_IN_CHAT) === '1',
                cls: 'contact-time-in-chat',
                onChange: (on) => p.set(CONTACT_TIME_IN_CHAT, on ? '1' : '0'),
            }),
            toggleRow({
                title: t('Format text (bold, italic, code)'),
                checked: p.get(MESSAGE_STYLING) !== '0',
                cls: 'message-styling',
                onChange: (on) => p.set(MESSAGE_STYLING, on ? '1' : '0'),
            }),
            toggleRow({
                title: t('Show stickers'),
                subtitle: t('Off, stickers arrive as files.'),
                checked: p.get(SHOW_STICKERS) !== '0',
                cls: 'show-stickers',
                onChange: (on) => p.set(SHOW_STICKERS, on ? '1' : '0'),
            }),
            // Off by default (the user, 2026-11-18: "bad for battery"): a
            // GIF waits for a tap (views/gif-player.ts).
            toggleRow({
                title: t('Play GIFs automatically'),
                checked: p.get(GIF_AUTOPLAY) === '1',
                cls: 'gif-autoplay',
                onChange: (on) => p.set(GIF_AUTOPLAY, on ? '1' : '0'),
            }),
            // Where the dialogs that can sit beside the chat open
            // (state/dialogs.ts; the user, 2026-10-27: "the mode depends on
            // platform, resolution and settings we have"): 0.8's one switch,
            // in the place of 0.7's details row, which it replaces
            // (`details_pane`, migrated). A phone's window has one pane and
            // takes the popups whatever it says; the Android app has no such
            // row and is always Auto (the user, 2026-11-02), its tablets
            // keeping 0.7's columns. A room's members follow it
            // too, but keep no row of their own (ROOM_MEMBERS, the pane's
            // close and the People button, since 2026-10-27).
            androidShell()
                ? nothing
                : choiceRow({
                      title: t('Where dialogs open'),
                      subtitle: t(
                          'Auto: beside the chat when the window is wide.',
                      ),
                      name: 'dialog-mode',
                      options: [
                          { label: t('Auto'), value: 'auto' },
                          { label: t('Popups'), value: 'modal' },
                          { label: t('Beside the chat'), value: 'attached' },
                      ],
                      value: dialogModeSetting(p.get(DIALOG_MODE)),
                      onPick: (v) => p.set(DIALOG_MODE, v),
                  }),
        ]);
    }

    /**
     * Behaviour: what a chat does -- its stickers' download, its threads,
     * its sends while offline, its Enter last. The card keeps the class `chats`.
     */
    #behaviour(p: Preferences) {
        return card({ title: t('Behaviour'), cls: 'chats behaviour', bare: true }, [
            // A workspace made for each MUX room joined, for each account: off
            // by default, every chat in Chats (the user, 2026-11-27: "make that
            // a separate checkbox, and by default put everything into All
            // chats"). The switch is libtacky's, synced to every device;
            // off takes away the ones the user never changed (state/workspaces.ts).
            toggleRow({
                title: t('Workspace for each group'),
                checked: tags(this.store).kinds.rooms,
                cls: 'auto-ws-rooms',
                onChange: (on) => void workspaces(this.store).setAuto({ rooms: on }),
            }),
            toggleRow({
                title: t('Workspace for each account'),
                checked: tags(this.store).kinds.accounts,
                cls: 'auto-ws-accounts',
                onChange: (on) => void workspaces(this.store).setAuto({ accounts: on }),
            }),
            // Stickers' own auto-download (the user, 2026-10-27), from
            // contacts or off (2026-11-08: "stickers should be set to
            // contacts only, as images"; no choice takes strangers'): on,
            // `attachment_autofetch_stickers` contacts (the default), off,
            // never. A stored `everyone` or `anyone` shows as on, and is
            // written back as contacts at start (attachments.ts). libtacky
            // fetches them https only, 512 KiB at most, never from the
            // user's own network, and checks their hash.
            toggleRow({
                title: t('Auto-download stickers from mutual contacts'),
                checked: p.get(AUTOFETCH_STICKERS) !== 'never',
                cls: 'autofetch-stickers',
                onChange: (on) => p.set(AUTOFETCH_STICKERS, on ? 'contacts' : 'never'),
            }),
            // XEP-0201 threads drawn apart (state/threads.ts), off by default
            // (the user, 2026-10-12: "there should be a setting in the
            // Appearance - Use threads yes/no, by default its no").
            modules.threads
                ? toggleRow({
                      title: t('Use threads'),
                      subtitle: t(
                          'Replies stay under the message they answer.',
                      ),
                      checked: p.get(USE_THREADS) === '1',
                      cls: 'use-threads',
                      onChange: (on) => p.set(USE_THREADS, on ? '1' : '0'),
                  })
                : nothing,
            // Off by default: while the account is connecting the sends look
            // inactive and ask first; on, they queue without asking
            // (state/offline-send.ts; the user, 2026-11-22).
            toggleRow({
                title: t('Send while offline'),
                checked: p.get(SEND_OFFLINE) === '1',
                cls: 'send-offline',
                onChange: (on) => p.set(SEND_OFFLINE, on ? '1' : '0'),
            }),
            // What Enter does in the composer: the platform's own way, and
            // over it one switch, the double Enter (ENTER_MODE `1`; the user,
            // 2026-11-01: "the 'double enter is send' is just option which
            // can be turned on instead of 3-way selector").
            toggleRow({
                title: t('Send with a double Enter'),
                subtitle: mobileEnter()
                    ? t('Off, Enter adds a line and the Send button sends.')
                    : t('Off, Enter sends and Shift+Enter adds a line.'),
                checked: p.get(ENTER_MODE) === '1',
                cls: 'double-enter',
                onChange: (on) => p.set(ENTER_MODE, on ? '1' : '0'),
            }),
            // A keyboard that is also a touchpad (the BlackBerry KEY2's): its
            // touches ignored while typing, on by default, shown only where the
            // shell found one (state/keyboard-pad.ts; the user, 2026-11-27).
            keyboardPadPresent()
                ? toggleRow({
                      title: t('Ignore keyboard touchpad while typing'),
                      checked: keyboardPadGuarded(this.store),
                      cls: 'keyboard-pad-guard',
                      onChange: (on) => setKeyboardPadGuarded(this.store, on),
                  })
                : nothing,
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
                title: t('Calls'),
                cls: 'call-devices',
                desc: t('Used for every call, on every account.'),
            },
            [
                android ? nothing : pickRow('capture', t('Microphone'), 'call-microphone'),
                this.#speakerPickable() ? pickRow('playback', t('Speaker'), 'call-speaker') : nothing,
                camera ? pickRow('camera', t('Camera'), 'call-camera') : nothing,
                ...this.#callTests(),
            ],
        );
    }

    /**
     * A check of the microphone and the camera picked above, on this device
     * only (`device-test.ts`), in the devices' own card since 2026-10-27.
     */
    #callTests() {
        const d = this.devices!;
        const name = (kind: 'capture' | 'camera') => d[kind].devices.find((x) => x.id === d[kind].id)?.name ?? '';
        return [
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
        ];
    }

    /**
     * Settings, Notifications: one card of what is worth choosing (the user,
     * 2026-10-27: "useful is less than half"): Sound (a picker with Off),
     * Combine notifications, and where the desktop app can stay in the tray
     * "Stay connected when closed", its one delivery control; on Android a
     * Delivery row only while something needs fixing. Drawn in this page's
     * own tree (`aim-notification-settings` renders no shadow root), so the
     * search finds its rows. Not the push state, which is each account's,
     * on its page opened from the account menu (the user, 2026-10-12).
     */
    #notifications() {
        return html`<aim-notification-settings class="notification-settings" .store=${this.store}></aim-notification-settings>`;
    }

    /*
     * Data and storage's first card, Network (the user, 2026-11-03:
     * "network, roaming, wifi"; before, 2026-11-01: "auto download, largest
     * image, auto download on wifi and other options from Conversations,
     * send file directly"). Every account shares these. "Send files
     * directly" moved to Expert settings' Experimental card as "Always send
     * files directly" (the user, 2026-11-16); "If the upload fails, send
     * directly" stays here. The card keeps the class `attachments` for the
     * selectors that know it.
     */
    #network(p: Preferences) {
        return card({ title: t('Network'), cls: 'attachments network' }, [
            // One switch (the user, 2026-10-27: "Auto-download from contacts
            // yes/no", and with it the files of a contact on any server):
            // on, `attachment_autofetch` contacts and
            // `attachment_autofetch_foreign` 1; off, never and 0. Strangers'
            // files never come by themselves, not even from our own server
            // (libtacky's gate since 1.1.5; a stored `everyone` became
            // `contacts`, attachments.ts).
            toggleRow({
                title: t('Auto-download from mutual contacts'),
                subtitle: t('Pictures from them download by themselves, up to the size below.'),
                checked: p.get(AUTOFETCH) !== 'never',
                cls: 'autofetch',
                onChange: (on) => {
                    p.set(AUTOFETCH, on ? 'contacts' : 'never');
                    p.set(AUTOFETCH_FOREIGN, on ? '1' : '0');
                },
            }),
            ...this.#trustedRows(),
            choiceRow({
                title: t('Largest image fetched'),
                subtitle: t('Larger pictures wait for a tap.'),
                name: 'autofetch-max',
                options: MAX_OPTIONS,
                value: p.get(AUTOFETCH_MAX),
                onPick: (v) => p.set(AUTOFETCH_MAX, v),
            }),
            // Conversations' Wi-Fi rule, off by default: only the Android
            // app is ever on a metered connection (state/metered.ts), so
            // the row is the Android app's alone.
            androidShell()
                ? toggleRow({
                      title: t('Auto-download on mobile data'),
                      subtitle: t('Also on a metered Wi-Fi.'),
                      checked: p.get(AUTOFETCH_METERED) === '1',
                      cls: 'autofetch-metered',
                      onChange: (on) => p.set(AUTOFETCH_METERED, on ? '1' : '0'),
                  })
                : nothing,
            // libtacky 1.2.9's file_direct_fallback, on by default (the
            // round's ruling, 2026-11-11): a failed upload goes direct by
            // itself; off, the page asks (state/upload-fallback.ts).
            toggleRow({
                title: t('If the upload fails, send directly'),
                checked: directFallback(this.store.settings),
                cls: 'file-direct-fallback',
                onChange: (on) => p.set(FILE_DIRECT_FALLBACK, on ? '1' : '0'),
            }),
        ]);
    }

    /**
     * The senders trusted for auto-download (state/trusted-senders.ts; the
     * user, 2026-11-22), under the switch they follow: each account's, a
     * row each with Remove; none, no rows. A room's occupant kept by
     * occupant id says the room.
     */
    #trustedRows() {
        const trust = trustedSenders(this.store);
        const accounts = this.store.state.accounts;
        const rows = accounts.flatMap((acc) =>
            trust.list(acc).map((e) => {
                const who = e.jid ? { jid: e.jid } : { room: e.room, occupantId: e.occupant_id };
                const name = e.jid
                    ? this.store.state.chats.find((c) => c.jid === e.jid)?.name || this.store.state.roster.find((r) => r.jid === e.jid)?.name || shownJid(e.jid)
                    : e.nick || e.occupant_id;
                const where = e.jid ? (shownJid(e.jid) === name ? '' : shownJid(e.jid)) : t('In {room}', { room: shortJid(e.room) });
                const subtitle = accounts.length > 1 ? [where, shortJid(acc)].filter(Boolean).join(' · ') : where;
                return actionRow({
                    title: name,
                    ...(subtitle ? { subtitle } : {}),
                    cls: 'trusted-sender',
                    trailing: { button: t('Remove') },
                    onClick: () => void trust.setTrusted(acc, who, false).catch((err: unknown) => this.store.ui.toast(errorText(err))),
                });
            }),
        );
        return rows.length ? [noteRow(t('Also from these people'), { cls: 'trusted-senders' }), ...rows] : [];
    }

    /** Data and storage's Storage card: the cache, where there is one (`#cacheRows`). */
    #cache() {
        const rows = this.#cacheRows();
        return rows.length ? card({ title: t('Storage'), cls: 'cache' }, rows) : nothing;
    }

    /** Data and storage's last card, Backup, in a build with the backup. */
    #backup() {
        if (!modules.backup) return nothing;
        return card({ title: t('Backup'), cls: 'backups' }, [
            actionRow({
                title: t('Back up…'),
                subtitle: t('Accounts and messages in one encrypted file.'),
                cls: 'backup',
                onClick: () => this.store.ui.open('backup'),
            }),
        ]);
    }

    /**
     * Expert settings' second card, Experimental (the user, 2026-11-07: one
     * card for what is experimental, in place of the Secret chats card, and
     * the log's rows under it, in place of the Log card): "Telegram secret
     * chats", on by default (libtacky's `mtproto_enabled`, unset is on);
     * "Matrix E2E encryption", on by default (libtacky's
     * `matrix_e2e_enabled`, unset is on since libtacky 1.3.0, off in 1.2);
     * "Allow foreign E2EE in XMPP" ("Allow MTProto secret chats with XMPP
     * contacts" until then; the user, 2026-11-04: "allowance
     * of starting foreign proto secret chat should be explicitly enabled in
     * Expert settings"), off by default, the Telegram-style (MTProto) chat
     * with an XMPP contact whose client announces it
     * (state/preferences.ts `SECRET_FOREIGN_MTPROTO`), there only while
     * MTProto secret chats are on. The first two are installation settings
     * libtacky applies as they are written. Not in the browser, which has no
     * MTProto and no Matrix crypto. Then the log's rows (`#logRows`).
     * Then "Always send files directly" (`file_transfer_p2p`, off by
     * default; "Send files directly" on Data and storage's Network card
     * until the user's 2026-11-16 ask: it may harm normal file sending),
     * in the browser too, as it was there. Last, "Follow rooms for push" (lane FS, 2026-11-12), on by default
     * and in the browser too: a joined room on a MUC/Sub service is
     * followed as well, so its messages reach the push with the app closed
     * (state/room-follow.ts).
     */
    #experimental(p: Preferences) {
        const native = !this.store.backend.browser;
        return card({ title: t('Experimental'), cls: 'experimental' }, [
            native
                ? toggleRow({
                      title: t('Telegram secret chats'),
                      subtitle: t('Through the gateway, on this device only.'),
                      checked: p.get(MTPROTO_ENABLED) !== '0',
                      cls: 'mtproto-enabled',
                      onChange: (on) => p.set(MTPROTO_ENABLED, on ? '1' : '0'),
                  })
                : nothing,
            native
                ? toggleRow({
                      title: t('Matrix E2E encryption'),
                      subtitle: t('Needs a Matrix gateway on your server.'),
                      checked: matrixE2eEnabled(this.store.settings),
                      cls: 'matrix-e2e-enabled',
                      onChange: (on) => p.set(MATRIX_E2E_ENABLED, on ? '1' : '0'),
                  })
                : nothing,
            native && mtprotoEnabled(this.store.settings)
                ? toggleRow({
                      title: t('Allow foreign E2EE in XMPP'),
                      subtitle: t('Telegram-style secret chats between two another.im users.'),
                      checked: p.get(SECRET_FOREIGN_MTPROTO) === '1',
                      cls: 'secret-foreign-mtproto',
                      onChange: (on) => p.set(SECRET_FOREIGN_MTPROTO, on ? '1' : '0'),
                  })
                : nothing,
            // Off by default: a file goes through the server (the user,
            // 2026-10-23); here since 2026-11-16, from Data and storage.
            toggleRow({
                title: t('Always send files directly'),
                subtitle: t('May break normal file sending.'),
                checked: p.get(FILE_TRANSFER_P2P) === '1',
                cls: 'file-transfer-p2p',
                onChange: (on) => p.set(FILE_TRANSFER_P2P, on ? '1' : '0'),
            }),
            toggleRow({
                title: t('Follow rooms for push'),
                subtitle: t('Room notifications with the app closed, where the server can.'),
                checked: p.get(FOLLOW_ROOMS) !== '0',
                cls: 'follow-rooms',
                onChange: (on) => p.set(FOLLOW_ROOMS, on ? '1' : '0'),
            }),
        ]);
    }

    #cssTimer: ReturnType<typeof setTimeout> | undefined;
    #cssArea: HTMLTextAreaElement | null = null;

    /** A pending edit of the Custom CSS text applied now (the sheet closing, Reset). */
    #cssFlush(): void {
        if (this.#cssTimer === undefined) return;
        clearTimeout(this.#cssTimer);
        this.#cssTimer = undefined;
        if (this.#cssArea) setCustomCss(this.#cssArea.value);
    }

    /**
     * Expert settings' last card, Custom CSS (the user, 2026-11-22): the
     * user's own stylesheet over the whole app, on this device only
     * (state/custom-css.ts), applied as it is typed, a moment after the
     * last key; what was taken out because it would load something is said
     * under it, and Reset clears it. docs/customization.md says how.
     */
    #customCssCard() {
        const text = customCss();
        const removed = customCssRemoved();
        return card({ title: t('Custom CSS'), cls: 'custom-css', desc: t('Unsupported; may break after updates.') }, [
            blockRow(
                html`<textarea
                    class="custom-css-text"
                    aria-label=${t('Custom CSS')}
                    spellcheck="false"
                    autocapitalize="off"
                    autocomplete="off"
                    maxlength=${CUSTOM_CSS_MAX}
                    placeholder=":root { --radius-bubble: 12px; }"
                    .value=${text}
                    @input=${(e: Event) => {
                        this.#cssArea = e.target as HTMLTextAreaElement;
                        clearTimeout(this.#cssTimer);
                        this.#cssTimer = setTimeout(() => {
                            this.#cssTimer = undefined;
                            if (this.#cssArea) setCustomCss(this.#cssArea.value);
                        }, CSS_APPLY_MS);
                    }}
                    @blur=${() => this.#cssFlush()}
                ></textarea>`,
                'custom-css-field',
            ),
            removed.length
                ? noteRow(t('Removed (loads from the network): {what}', { what: removed.join(', ') }), { cls: 'custom-css-removed', error: true })
                : nothing,
            customCssSafeMode() ? noteRow(t('Off for this start (safe mode).'), { cls: 'custom-css-safe' }) : nothing,
            actionRow({
                title: t('Reset'),
                cls: 'custom-css-reset',
                trailing: 'none',
                danger: true,
                disabled: !text,
                onClick: () => {
                    clearTimeout(this.#cssTimer);
                    this.#cssTimer = undefined;
                    resetCustomCss();
                    const area = this.renderRoot.querySelector<HTMLTextAreaElement>('textarea.custom-css-text');
                    if (area) area.value = '';
                },
            }),
        ]);
    }

    /** The log's rows as a card of their own (the user, 2026-11-11). */
    #logCard(p: Preferences) {
        return card({ title: t('Log'), cls: 'logs' }, this.#logRows(p));
    }

    /**
     * MEDIA.md §5.4: Tacky drops a 1:1 message from someone outside the
     * roster unless this is on, and says so with `message <Blocked>`. A
     * contact request still arrives, so the requests card is how a stranger
     * gets through.
     */
    #strangers(p: Preferences) {
        return toggleRow({
            title: t('Messages from strangers'),
            subtitle: t(
                'Off, strangers can only send you a contact request.',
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
            checked: this.store.settings.get(SEND_CHAT_STATES, '1') !== '0',
            cls: 'send-chat-states',
            onChange: (on) => this.store.settings.set(SEND_CHAT_STATES, on ? '1' : '0'),
        });
    }

    /**
     * Read receipts (XEP-0333 markers), tacky's `send_chat_markers`, unset
     * meaning on: off, no marker of ours tells a contact what we read, and
     * the eye on our own messages goes too (the user, 2026-10-31: "a way to
     * disable read indicator completely").
     */
    #readReceiptsRow() {
        return toggleRow({
            title: t('Read receipts'),
            subtitle: t('Off, neither side sees who has read what.'),
            checked: this.store.settings.get(SEND_CHAT_MARKERS, '1') !== '0',
            cls: 'send-chat-markers',
            onChange: (on) => this.store.settings.set(SEND_CHAT_MARKERS, on ? '1' : '0'),
        });
    }

    /**
     * libtacky's `room_markers_public` (since 1.2.22, unset "0"; the user's
     * ruling of 2026-11-18): read receipts go to private rooms (members-only,
     * non-anonymous) alone, as Conversations does, unless this is on. Held
     * off while Read receipts is off, which stops them everywhere.
     */
    #publicRoomReceiptsRow() {
        const markers = this.store.settings.get(SEND_CHAT_MARKERS, '1') !== '0';
        return toggleRow({
            title: t('Read receipts in public rooms'),
            checked: markers && this.store.settings.get(ROOM_MARKERS_PUBLIC, '0') === '1',
            disabled: !markers,
            cls: 'room-markers-public',
            onChange: (on) => this.store.settings.set(ROOM_MARKERS_PUBLIC, on ? '1' : '0'),
        });
    }

    /**
     * Link previews (XEP-0511, #41; the user, 2026-10-27: "fix the #41 while
     * making it optional"), libtacky's `link_previews`, as one switch (the
     * user, 2026-11-03: "should not be select between none, both and
     * received - should be only one switch"): on writes `always` (shown and
     * sent), off `never`; a stored `sender` (the old Show received, and
     * libtacky's default) reads as on. Here among the privacy rows, since the
     * one thing it gives away is ours: sending a preview fetches the page from
     * this device, at Send or at the chip's "Show preview", never while typing
     * (state/link-previews.ts). Showing one fetches nothing (views/rows/link-card.ts).
     */
    /**
     * "Hide my IP address from contacts" (libtacky's `ice_relay_only`, off
     * by default; the network audit of 2026-11-12): calls and direct files
     * only through the server's TURN relay (state/relay-only.ts). Where no
     * online account's server lists one the switch would leave every call
     * dead, so it cannot be turned on, only off; where some lack one, the
     * subtitle says calls there fail.
     */
    #relayOnlyRow() {
        const relay = relayAvailability(this.store);
        relay.ensure();
        const on = relayOnly(this.store.settings);
        const cover = relay.cover();
        return toggleRow({
            title: t('Hide my IP address from contacts'),
            subtitle:
                cover === 'none'
                    ? t('Your server has no relay for calls.')
                    : cover === 'some'
                      ? t('Calls fail on accounts whose server has no relay.')
                      : t('Calls and direct files go through your server.'),
            checked: on,
            disabled: cover === 'none' && !on,
            cls: 'ice-relay-only',
            onChange: (v) => this.store.settings.set(ICE_RELAY_ONLY, v ? '1' : '0'),
        });
    }

    #linkPreviewsRow() {
        return toggleRow({
            title: t('Link previews'),
            subtitle: t('Links you send get a preview; the site sees your address.'),
            checked: linkPreviewsOn(this.store.settings),
            cls: 'link-previews',
            onChange: (on) => this.store.settings.set(LINK_PREVIEWS, on ? 'always' : 'never'),
        });
    }

    /**
     * libtacky's legacy_file_metadata (unset is off since 1.2.8): a file's name and type
     * for devices with only the old OMEMO, sent unencrypted, which servers may read.
     */
    #legacyFileMetadataRow() {
        return toggleRow({
            title: t('Keep metadata for legacy clients'),
            subtitle: t('File names and sizes go unencrypted to apps with the old OMEMO.'),
            checked: legacyFileMetadata(this.store.settings),
            cls: 'legacy-file-metadata',
            onChange: (on) => this.store.settings.set(LEGACY_FILE_METADATA, on ? '1' : '0'),
        });
    }

    /**
     * libtacky 1.2.9's file_never_plain, on by default: every file uploaded
     * is encrypted (XEP-0454), in chats without OMEMO and in groups too, so
     * the server keeps none in the clear. Honest about what it is: without
     * OMEMO the key travels in the message itself.
     */
    #neverPlainRow() {
        return toggleRow({
            title: t('Never send files unencrypted'),
            subtitle: t('Files are encrypted before they reach a server.'),
            checked: neverPlainFiles(this.store.settings),
            cls: 'file-never-plain',
            onChange: (on) => this.store.settings.set(FILE_NEVER_PLAIN, on ? '1' : '0'),
        });
    }

    /** XEP-0319: whether contacts see how long ago we last used the app (`state/idle.ts`). */
    #idleRow() {
        return toggleRow({
            title: t('Share when I was last active'),
            checked: this.store.settings.get(SEND_IDLE, '1') !== '0',
            cls: 'send-idle',
            onChange: (on) => this.store.settings.set(SEND_IDLE, on ? '1' : '0'),
        });
    }

    /*
     * "Attachments encryption" (the user, 2026-11-01: "enabled by default -
     * replaces current Keep attachment decrypted"): `keep_attachments_decrypted`
     * read inverted, so a store that kept them decrypted shows it off. On,
     * received encrypted media stays encrypted on disk and is decrypted
     * only while shown; off, it is decrypted once when downloaded.
     */
    #attachmentsEncryption(p: Preferences): unknown[] {
        // Off and held off while the database is plaintext, however it
        // came to be (the user, 2026-11-02: "unencrypted database means
        // attachment encryption makes no sense because the decryption key
        // for OMEMO file is in plain sqlite"): by choice, with no keyring,
        // in a browser.
        const status = this.store.state.storageStatus;
        const plain = status === 'plaintext' || status === 'pending-encrypt';
        const unsealing = this.#storage?.attachmentsUnsealing ?? null;
        return [
            toggleRow({
                title: t('Attachments encryption'),
                subtitle: plain
                    ? t('Needs database encryption.')
                    : t('Received media stays encrypted on disk.'),
                checked: !plain && p.get(KEEP_DECRYPTED) !== '1',
                cls: 'attachments-encryption',
                disabled: plain,
                onChange: (on) => p.set(KEEP_DECRYPTED, on ? '0' : '1'),
            }),
            // libtacky decrypts the files kept encrypted in the background,
            // a few at a time, and carries on at the next start after a kill.
            unsealing
                ? noteRow(t('Decrypting stored attachments: {done} of {total}', { done: unsealing.done, total: unsealing.total }), { cls: 'attachments-unsealing' })
                : nothing,
        ];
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
                'Shows a contact request instead of a message box for strangers.',
            ),
            checked: contactsFirst(this.store),
            cls: 'contacts-first',
            onChange: (on) => this.store.settings.set(CONTACTS_FIRST, on ? '1' : '0'),
        });
    }

    /**
     * Privacy's first card, the privacy rules, under its own heading like
     * History below it (the user, 2026-11-11: "first section's title is
     * missing").
     */
    #privacy(p: Preferences) {
        return card({ title: t('Messages and status'), cls: 'privacy' }, [
            this.#strangers(p),
            this.#contactsFirst(),
            this.#typingRow(),
            this.#readReceiptsRow(),
            this.#publicRoomReceiptsRow(),
            this.#idleRow(),
            this.#linkPreviewsRow(),
            this.#relayOnlyRow(),
            this.#neverPlainRow(),
            this.#legacyFileMetadataRow(),
            this.#screenRow(),
            this.#lockNowRow(),
        ]);
    }

    /**
     * Privacy's second card, History (the user, 2026-11-09): what is kept of
     * a conversation -- every earlier version on this device, the archive on
     * the server, and whether the server may drop a retracted message from
     * it --, in the order they were on the one Privacy card.
     */
    #history() {
        return card({ title: t('History'), cls: 'history' }, [this.#preserveHistory(), this.#serverHistoryRow(), this.#retractHintRows()]);
    }

    /**
     * "Lock now" (the Kraken-style lock, 2026-10-27): the messages close at
     * once and open again only with the person, where they do (lockLine);
     * the reloaded gate waits for Unlock (state/device-lock.ts).
     */
    #lockNowRow() {
        const c = this.#storage;
        if (!c) return nothing;
        const dk = desktopKey(this.store);
        const desktop = dk.present && !c.deviceAvailable;
        if (!canLockNow(this.store.state.storageStatus, lockLine(c, desktop ? dk : null))) return nothing;
        return actionRow({
            title: t('Lock now'),
            cls: 'lock-now',
            trailing: { button: t('Lock') },
            onClick: () =>
                void deviceLock(this.store)
                    .lockNow()
                    .catch((err) => this.store.ui.toast(errorText(err))),
        });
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
                'Keeps earlier versions of edited and retracted messages.',
            ),
            checked: preservesHistory(this.store.settings),
            cls: 'preserve-history',
            onChange: (on) => void this.#setPreserveHistory(on),
        });
    }

    /**
     * "Let the server delete retracted messages" (state/retract-hint.ts; the
     * user, 2026-11-09, interop #9 S14): libtacky's account setting, so one
     * switch per account, the account named under it when there are several.
     */
    #retractHintRows() {
        const rh = retractHint(this.store);
        rh.ensure();
        const accounts = this.store.state.accounts;
        if (!accounts.length) return nothing;
        const hint = t('The server learns what you retracted and deletes it from its archive.');
        const row = (acc: string, subtitle: string) =>
            toggleRow({
                title: t('Let the server delete retracted messages'),
                subtitle,
                checked: rh.on(acc),
                cls: 'retract-hint',
                onChange: (on) => rh.set(acc, on),
            });
        if (accounts.length === 1) return row(accounts[0]!, hint);
        return [...accounts.map((acc) => row(acc, acc)), noteRow(hint, { cls: 'retract-hint-note' })];
    }

    /**
     * "Keep history on the server" (XEP-0441, state/server-history.ts): the
     * archive's default for every online account whose server lets it be
     * set, `never` when off. Absent while none does.
     */
    #serverHistoryRow() {
        const sh = serverHistory(this.store);
        sh.ensure();
        const covered = sh.accounts();
        if (!covered.length) return nothing;
        return toggleRow({
            title: t('Keep history on the server'),
            subtitle:
                covered.length > 1
                    ? t('Your other devices catch up on messages they missed. For every account.')
                    : t('Your other devices catch up on messages they missed.'),
            checked: sh.keeps(),
            cls: 'server-history',
            onChange: (on) => void sh.setKeep(on),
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
                    'From now on edits, retractions and clearing a chat delete for good. This cannot be undone.',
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
     * Data and storage's Encryption card (the user, 2026-11-09: "move
     * 'Encryption' to 'Data and storage'"; on Privacy and security from
     * 2026-11-03, before that Media and storage's Database card, which held
     * the log and the backup too): how this device's store is encrypted -- its
     * state, where the key is, what would lose it, what can still be done
     * about it --, then the attachments' encryption. There is no app lock (the user, 2026-10-25): the
     * messages lock with the device and open with its own prompt
     * (state/device-lock.ts), which the status line says. No help line (the
     * user, 2026-10-25: "remove verbose description in App lock /
     * Encryption"). The card keeps the old classes `lock` and `storage`
     * for the selectors that know them.
     */
    #database(p: Preferences) {
        return card({ title: t('Encryption'), cls: 'database lock storage' }, [...this.#encryptionRows(), ...this.#attachmentsEncryption(p)]);
    }

    /** Screenshot protection (state/screen-protect.ts), where the system has it: Android and macOS. */
    #screenRow() {
        const kind = screenProtectKind();
        if (!kind) return nothing;
        return toggleRow({
            title: t('Screenshot protection'),
            subtitle:
                kind === 'android'
                    ? t('No screenshots, and a blank preview in recent apps.')
                    : t('Screenshots and screen sharing show the windows empty.'),
            checked: screenProtected(this.store),
            cls: 'screen-protect',
            onChange: (on) => setScreenProtected(this.store, on),
        });
    }

    /**
     * The certificates accepted app-wide although they do not verify, each a
     * row whose button forgets it (asked first); only while there are any
     * (the review of 2026-10-27: the certificate prompt explains acceptance
     * when it happens). A browser tab's requests are the browser's, which
     * decides alone, so it has none to list.
     */
    #certificatesCard() {
        const list = this.appCerts ?? [];
        if (certificatesByBrowser() || !list.length) return nothing;
        return card(
            {
                title: t('Certificates'),
                cls: 'app-certificates',
                desc: t('Certificates you accepted although they could not be verified.'),
            },
            list.map((c) =>
                actionRow({
                    title: c.host,
                    subtitle: certificateSummary(c),
                    cls: 'cert',
                    trailing: { button: t('Remove') },
                    onClick: () => void this.#untrust(c.host),
                }),
            ),
        );
    }

    async #untrust(host: string) {
        const ok = await this.store.ui.confirm({
            title: t('Stop trusting this certificate?'),
            text: t("{host}'s certificate is checked again at the next connection.", { host }),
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
     * is kept, per platform (on Android `androidKeyStatus`). Where no key
     * store answers -- a browser, a desktop with no keyring -- the store
     * stays plaintext and the switch is off and held, with the reason: no
     * passphrase is offered anywhere (the user, 2026-10-25: "Remove it
     * fully", again 2026-11-02). A store from before with a passphrase
     * still opens with it (the gate) and its line says so; a migration an
     * older version left pending keeps its Cancel.
     */
    #encryptionRows(): unknown[] {
        const c = this.#storage!;
        const status = this.store.state.storageStatus;
        const dk = desktopKey(this.store);
        const desktop = dk.present && !c.deviceAvailable;
        const deviceKeyed = c.slots.includes('device');
        // This device can keep the store's key, or may (a desktop whose
        // credential store has not answered yet is asked when the switch
        // goes on): only then can encryption be turned on.
        const keyStore = desktop ? !dk.missing || deviceKeyed : c.deviceEncrypt;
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
            detail = keyStore
                ? t('This device can keep the key.')
                : this.store.backend.browser
                  ? t('Not available in the browser')
                  : t('No keyring was found on this system.');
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
        const lock = status === 'unlocked' ? lockLine(c, desktop ? dk : null) : '';
        const action: Record<string, string> = {
            'pending-encrypt': t('Cancel pending encryption'),
            'pending-decrypt': t('Cancel pending removal'),
        };
        // The person's choice of a plain store, said where the key would be.
        if (status === 'plaintext' && c.plainChosen) detail = t('Turned off. Anyone with the files can read your messages.');
        // One row, a switch (the user, 2026-11-02: "optional setting that
        // disable encryption after a confirmation"): on is the Encrypt it
        // always was, off decrypts the store behind a confirm. Its line
        // says the state, where the key is, and when the messages lock. A
        // pending change keeps its Cancel and holds the switch.
        return [
            toggleRow({
                title: t('Database encryption'),
                subtitle: html`<span class="storage-status">${value}</span>${detail ? html` · ${detail}` : nothing}${lock
                    ? html` <span class="device-lock">${lock}</span>`
                    : nothing}`,
                checked: status === 'unlocked' || status === 'pending-decrypt',
                cls: 'db-encryption',
                disabled: c.busy || (status !== 'plaintext' && status !== 'unlocked') || (status === 'plaintext' && !keyStore),
                onChange: (on) => void this.#setDbEncryption(on),
            }),
            c.error ? noteRow(c.error, { cls: 'storage-error', error: true }) : nothing,
            // No paragraph on what loses this device's key here (the user,
            // 2026-11-04: the "Only the key this computer keeps opens your
            // messages ..." text -> remove): the row's title and state
            // stay; the warning is said once, where encryption starts
            // (storage-gate.ts, `keyLossText`).
            ...(status === 'unlocked' ? this.#presenceRows(c, phoneKeyed) : []),
            action[status]
                ? actionRow({
                      title: action[status]!,
                      cls: 'storage-action',
                      disabled: c.busy,
                      onClick: () => void c.cancelPending(),
                  })
                : nothing,
            // The store being written out as plaintext, or encrypted, file by
            // file; "Working…" before the first file names a total (the
            // audit of 2026-11-02, P1: a large store takes minutes).
            c.busy
                ? noteRow(c.progressTotal ? t('{done} of {total} files', { done: c.progressDone, total: c.progressTotal }) : t('Working…'), {
                      cls: 'storage-progress',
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
                      subtitle: t('Anyone who can unlock this phone can read your chats.'),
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
        const note = c.deviceHardware === false ? t('No secure screen lock, so the key is not protected by hardware.') : '';
        return [
            phoneKeyed
                ? nothing
                : infoRow({ label: t('Key to your messages'), value: html`<span class="presence-kind">${t('Android Keystore, with your screen lock')}</span>` }),
            note ? noteRow(note, { cls: 'presence-note' }) : nothing,
        ];
    }

    /*
     * The cache, Data and storage's Storage card (the user, 2026-11-01:
     * "cache limit and clear cache"): the copies of sent files the shell keeps
     * (`state/outbox.ts`), the one store of files here with a bound.
     * Where the backend uploads from a path -- the desktop and Android
     * apps -- every file sent is copied into the app's data first, so a
     * failed upload can be retried after a restart; the oldest go first,
     * and one whose upload has not succeeded never does. A browser tab
     * keeps no copies, and has no such rows. What was downloaded has no
     * bound or clear of its own in libtacky yet, per file only (`file
     * uncache`), so it is not counted here.
     */
    #cacheRows(): unknown[] {
        const o = this.#outbox!;
        if (!o.available) return [];
        const usage = o.usage;
        return [
            choiceRow({
                title: t('Cache limit'),
                subtitle: t('Copies of sent files, so a failed upload can be retried.'),
                name: 'cache-limit',
                options: CACHE_LIMIT_OPTIONS,
                value: String(o.cap),
                control: 'select',
                onPick: (v) => o.setCap(Number(v)),
            }),
            // What they take now, in the row that clears them (the review
            // of 2026-10-27: one row, not a figure and a button).
            actionRow({
                title: t('Clear cache…'),
                subtitle: usage === null ? undefined : t('{size} used', { size: sizeText(usage) }),
                cls: 'clear-cache',
                onClick: () => void this.#clearSentFiles(),
            }),
        ];
    }

    async #clearSentFiles() {
        const ok = await this.store.ui.confirm({
            title: t('Clear the cache?'),
            text: t(
                'The local copies of sent files are removed; the files stay in your chats.',
            ),
            confirm: t('Clear'),
            danger: true,
        });
        if (!ok) return;
        try {
            const r = await this.#outbox!.clear();
            if (r) this.store.ui.toast(t('Freed {size}', { size: sizeText(r.freed) }), 4000);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    /**
     * The Database encryption switch. Off asks once, saying what is lost,
     * then decrypts the store (`decryptStore`); on encrypts it with this
     * device's key (`encryptWithDevice`), the only way there is.
     * Cancel, Esc and back leave it as it was.
     */
    async #setDbEncryption(on: boolean) {
        if (on) {
            const c = this.#storage!;
            if (!(await c.encryptWithDevice())) this.store.ui.toast(c.error || t('No keyring was found on this system.'), 5000);
            this.rev++;
            return;
        }
        const ok = await this.store.ui.confirm({
            title: t('Turn off database encryption?'),
            text: t('Your messages, contacts and keys are then kept in plain files on this device:'),
            list: [
                t('anyone who can read those files can read your messages and keys;'),
                t('stored attachments are decrypted too.'),
            ],
            note: t('You can turn encryption on again at any time.'),
            confirm: t('Turn off'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) {
            this.rev++;
            return;
        }
        const c = this.#storage!;
        if (!(await c.decryptStore()) && c.error) this.store.ui.toast(c.error, 5000);
        this.rev++;
    }

    /*
     * The log, Advanced's again since 2026-11-03 (it was on Media and
     * storage's Database card from 2026-11-01):
     * a log file is only somewhere to open in the desktop and Android
     * apps; in a browser the backend's filesystem is the page's own memory,
     * and the log is the console, so the level is the one row there. Where
     * there is a file, its level, the WebRTC loggers, View log, the path
     * and what the log holds show only while it is written (the review of
     * 2026-10-27): the log's own rows, under its switch.
     */
    #logRows(p: Preferences): unknown[] {
        const fileLog = TauriTransport.available();
        const writing = !fileLog || p.logToFile;
        return [
            fileLog
                ? toggleRow({
                      title: t('Write a log file'),
                      subtitle: t('Turn on, reproduce the problem, then send the log with your report.'),
                      checked: p.logToFile,
                      cls: 'log-to-file',
                      onChange: (on) => p.set(LOG_TO_FILE, on ? '1' : '0'),
                  })
                : nothing,
            writing
                ? choiceRow({
                      title: t('Log level'),
                      subtitle: fileLog
                          ? t('Debug and Verbose include message text.')
                          : t(
                                'Debug and Verbose include message text, in the browser console.',
                            ),
                      name: 'log-level',
                      options: LEVEL_OPTIONS,
                      value: p.logLevel,
                      control: 'select',
                      onPick: (v) => p.set(LOG_LEVEL, v),
                  })
                : nothing,
            writing && p.nativeLogs
                ? toggleRow({
                      title: t('Log WebRTC internals'),
                      subtitle: t('For calls that will not connect. Very noisy.'),
                      checked: p.get(LOG_NATIVE) !== '0',
                      cls: 'log-native',
                      onChange: (on) => p.set(LOG_NATIVE, on ? '1' : '0'),
                  })
                : nothing,
            // Android keeps the file in the app's private storage, so
            // reading it here is the only way to it there.
            fileLog && writing
                ? actionRow({
                      title: t('View log'),
                      cls: 'view-log',
                      onClick: () => this.store.ui.open('log-view'),
                  })
                : nothing,
            writing && p.logPath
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
            fileLog && writing
                ? noteRow(t('The log holds who you talk to and may hold what you said.'), { cls: 'log-warning' })
                : nothing,
        ];
    }
}

/** The desktop app's packages by `build_kind`'s word (src-tauri/src/build_info.rs): names, not translated. */
const DESKTOP_BUILDS: Readonly<Record<string, string>> = {
    appimage: 'appimage',
    flatpak: 'flatpak',
    deb: 'deb',
    rpm: 'rpm',
    aur: 'aur',
    nix: 'nix',
    linux: 'linux',
    'windows-setup': 'windows',
    'windows-portable': 'windows portable',
    windows: 'windows',
    macos: 'macos',
    ios: 'ios',
};

/** A system's name in the libtacky line (Rust's `std::env::consts::OS` words). */
const OS_WORDS: Readonly<Record<string, string>> = { linux: 'Linux', windows: 'Windows', macos: 'macOS', android: 'Android', ios: 'iOS', freebsd: 'FreeBSD' };

/** Where the page runs, for the version line. */
export type VersionHost = 'android' | 'desktop' | 'browser';

/**
 * What the shell's `build_target` says: the system and CPU as Rust names
 * them (`std::env::consts`: linux, x86_64), the Tauri it is built on and
 * the webview's version ('' where it does not say).
 */
export type BuildTarget = { os: string; arch: string; tauri?: string; webview?: string };

/**
 * The package the app came in, in the version line's brackets, in lower
 * case (the user, 2026-11-23): the desktop's by `build_kind` (flatpak,
 * appimage, deb, rpm, aur, nix, linux for a build of one's own, windows for
 * the installer, windows portable, macos), its system while that is not
 * known yet, the Android app's (`android`, or `android gms` for the build
 * with Google Play services), `web` in a tab. Names, not translated.
 */
export function packageWord(host: VersionHost, kind: string, os?: DesktopOs): string {
    if (host === 'browser') return 'web';
    if (host === 'android') return kind === 'gms' ? 'android gms' : 'android';
    return DESKTOP_BUILDS[kind] ?? os ?? 'desktop';
}

/** Android's ABI names for Rust's CPUs. */
const ANDROID_ABIS: Readonly<Record<string, string>> = { aarch64: 'arm64-v8a', arm: 'armeabi-v7a', x86: 'x86', x86_64: 'x86_64' };

/**
 * The system and CPU the binary runs on, in the libtacky line's brackets:
 * `Linux x86_64`, `Linux aarch64`, `Windows x86_64`, `macOS arm64` (Apple's
 * and Microsoft's word for aarch64), `Android arm64-v8a` (its ABI), `Web
 * wasm32` in a tab (the backend is wasm there); the system alone while the
 * shell has not said.
 */
export function targetWords(host: VersionHost, target: BuildTarget | null, os?: DesktopOs): string {
    if (host === 'browser') return 'Web wasm32';
    const sys = target?.os ?? (host === 'android' ? 'android' : os);
    const word = sys ? (OS_WORDS[sys] ?? sys) : 'Desktop';
    const arch = target?.arch;
    if (!arch) return word;
    if (sys === 'android') return `${word} ${ANDROID_ABIS[arch] ?? arch}`;
    if (arch === 'aarch64' && (sys === 'macos' || sys === 'ios' || sys === 'windows')) return `${word} arm64`;
    return `${word} ${arch}`;
}

/**
 * The commit a build's `git describe --long --always --dirty` names, `-dirty`
 * with it: `7e57e68e`, `1a2b3c4-dirty`; a bare hash as it came, '' when it
 * names none ("unknown"). Never the tag or the commits since it: a release
 * built before its tag was made would read as the last release "+N".
 */
export function commitOf(describe: string): string {
    const d = describe.trim();
    const m = /-g([0-9a-f]{7,}(?:-dirty)?)$/.exec(d);
    if (m) return m[1]!;
    return /^[0-9a-f]{7,}(-dirty)?$/.test(d) ? d : '';
}

/** libtacky's own version and commit as the build gives them (tools/tacky-version.sh): "1.2.14 (5b201e0b)", "(5b201e0b-dirty)". */
const TACKY_OWN = /^(?:(\S+) )?\(([0-9a-f]{7,}(?:-dirty)?)\)$/;

/**
 * libtacky's version and commit from the build's value: its own
 * LibraryVersion and commit (tools/tacky-version.sh), "1.2.14 (5b201e0b)";
 * from a `git describe --tags --long` the tag without its `v` and the
 * commit, never the commits since the tag; a bare hash is the commit alone;
 * anything else the version as it came.
 */
export function tackyParts(describe: string): { version: string; commit: string } {
    const d = describe.trim();
    const own = TACKY_OWN.exec(d);
    if (own) return { version: own[1] ?? '', commit: own[2]! };
    const m = /^(.+)-(\d+)-g([0-9a-f]{7,})(-dirty)?$/.exec(d);
    if (m) return { version: m[1]!.replace(/^v(?=\d)/, ''), commit: `${m[3]}${m[4] ?? ''}` };
    if (/^[0-9a-f]{7,}(-dirty)?$/.test(d)) return { version: '', commit: d };
    return { version: d, commit: '' };
}

/** The version foot's words (`versionFoot`). */
export type VersionFoot = {
    appVersion: string;
    pkg: string;
    tackyVersion: string;
    target: string;
    /** The app line's details, one per line: its commit, the shell and webview it runs in, the UI's libraries. */
    appDetails: string[];
    /** The libtacky line's details, one per line: its commit, then the parts the build carries ("…" until known). */
    tackyDetails: string[];
};

/** What `versionFoot` words. */
export type VersionFootInput = {
    version: string;
    /** The app's `git describe` (`__APP_COMMIT__`). */
    appDescribe: string;
    /** libtacky's own version and commit (`__TACKY_VERSION__`). */
    tackyDescribe: string;
    pkg: string;
    target: string;
    /** The shell and the webview (`runtimeLines`). */
    runtime: readonly string[];
    /** The UI's libraries (`__UI_LIBRARIES__`). */
    libraries: readonly string[];
    /** The parts libtacky carries (`libraryParts`), null until known. */
    parts: readonly string[] | null;
};

/**
 * The two lines at the foot of the settings (the user, 2026-11-23):
 * `anotherim-js 0.9.0-beta7 (flatpak)`, `on libtacky 1.3.0-rc1 (Linux
 * x86_64)`, and each line's details: its commit (never a tag "+N"); for
 * the app the shell and webview it runs in and the UI's libraries, for
 * libtacky the parts the build carries, one per line. libtacky's version
 * is its own LibraryVersion.
 */
export function versionFoot(i: VersionFootInput): VersionFoot {
    const tacky = tackyParts(i.tackyDescribe);
    const app = commitOf(i.appDescribe);
    return {
        appVersion: i.version,
        pkg: i.pkg,
        tackyVersion: tacky.version || tacky.commit || 'unknown',
        target: i.target,
        appDetails: [`commit ${app || '—'}`, ...i.runtime, ...i.libraries],
        tackyDetails: [`commit ${tacky.commit || '—'}`, ...(i.parts ?? ['…'])],
    };
}

/** The foot's two lines as text. */
export function versionFootLines(foot: VersionFoot): [string, string] {
    return [`anotherim-js ${foot.appVersion} (${foot.pkg})`, `${t('on')} libtacky ${foot.tackyVersion} (${foot.target})`];
}

/** What a click on a line copies: the line (libtacky's without "on") and its details, one per line. */
export function versionFootCopy(foot: VersionFoot, which: 'app' | 'tacky'): string {
    const head = which === 'app' ? `anotherim-js ${foot.appVersion} (${foot.pkg})` : `libtacky ${foot.tackyVersion} (${foot.target})`;
    return [head, ...(which === 'app' ? foot.appDetails : foot.tackyDetails)].join('\n');
}

/** Each system's webview by name. */
const WEBVIEWS: Readonly<Record<string, string>> = { linux: 'WebKitGTK', windows: 'WebView2', macos: 'WebKit', ios: 'WebKit', android: 'Android System WebView' };

/** The browser a tab runs in, from its user agent: `Firefox 140.0`, `Chrome 131.0.6778.85`, `Safari 18.2`; '' when it says none of them. */
export function browserWord(ua: string): string {
    const m =
        /\b(Firefox)\/([\d.]+)/.exec(ua) ??
        /\b(Edg)\/([\d.]+)/.exec(ua) ??
        /\b(Chrome|Chromium)\/([\d.]+)/.exec(ua) ??
        (/\bSafari\//.test(ua) ? /\b(Version)\/([\d.]+)/.exec(ua) : null);
    if (!m) return '';
    const name = m[1] === 'Edg' ? 'Edge' : m[1] === 'Version' ? 'Safari' : m[1]!;
    return `${name} ${m[2]}`;
}

/**
 * The app line's runtime details: Tauri and the webview the shell runs
 * (`build_target`: WebKitGTK, WebView2, WebKit, Android System WebView,
 * with its version where it says one); in a tab the browser.
 */
export function runtimeLines(host: VersionHost, target: BuildTarget | null, ua: string): string[] {
    if (host === 'browser') {
        const b = browserWord(ua);
        return b ? [b] : [];
    }
    if (!target) return [];
    const out: string[] = [];
    if (target.tauri) out.push(`Tauri ${target.tauri}`);
    const webview = WEBVIEWS[target.os];
    if (webview) out.push(target.webview ? `${webview} ${target.webview}` : webview);
    return out;
}

/** The media backends by the library they run on. */
const MEDIA_LIBS: Readonly<Record<string, string>> = { webrtc: 'libwebrtc', datachannel: 'libdatachannel' };

/**
 * Each end-to-end protocol `library version` names as the libtacky part
 * that carries it, with what it speaks; in the user's order (2026-11-23),
 * matrixrtc folded into tacky-livekit, which carries it.
 */
const PROTOCOL_PARTS: ReadonlyArray<readonly [protocol: string, part: string, speaks: string]> = [
    ['omemo', 'tacky-omemo', 'OMEMO 0.3 · OMEMO 2'],
    ['otr', 'tacky-otr', 'OTR 3'],
    ['mtproto', 'tacky-mtproto', 'MTProto 2.0'],
    ['olm', 'tacky-olm', 'Olm · Megolm'],
    ['livekit', 'tacky-livekit', 'LiveKit'],
    ['mls', 'tacky-mls', 'MLS, RFC 9420'],
    ['openpgp', 'openpgp', 'tacky-crypto, rPGP'],
];

/**
 * The parts the libtacky build carries, one line each, for libtacky's
 * version's details: `tacky-media (libwebrtc)` or `(libdatachannel)` from
 * `media status`'s backend (`browser WebRTC` in a tab, where the page's
 * own WebRTC carries the calls; left out when no backend opened), then
 * each protocol `library version` names (`PROTOCOL_PARTS`), MatrixRTC with
 * tacky-livekit; a protocol a later library adds as its own name.
 */
export function libraryParts(host: VersionHost, backend: string, protocols: readonly string[]): string[] {
    const out: string[] = [];
    if (host === 'browser') out.push('tacky-media (browser WebRTC)');
    else if (backend) out.push(`tacky-media (${MEDIA_LIBS[backend] ?? backend})`);
    const has = new Set(protocols);
    for (const [protocol, part, speaks] of PROTOCOL_PARTS) {
        if (!has.has(protocol)) continue;
        out.push(`${part} (${protocol === 'livekit' && has.has('matrixrtc') ? `${speaks} · MatrixRTC` : speaks})`);
    }
    const named = new Set([...PROTOCOL_PARTS.map(([p]) => p), 'matrixrtc']);
    for (const p of protocols) if (!named.has(p)) out.push(p);
    return out;
}

/**
 * What the libtacky build carries (`libraryParts`): its media backend
 * (`media status`) and the end-to-end protocols `library version` names;
 * whichever does not answer is left out.
 */
export async function libraryCarries(store: Store, host: VersionHost): Promise<string[]> {
    const [media, protocols] = await Promise.all([
        store.api.wire.media.status().then((m) => String(m?.backend ?? ''), () => ''),
        store.api.wire.library.version().then((v) => (Array.isArray(v?.protocols) ? v.protocols : []), () => [] as string[]),
    ]);
    return libraryParts(host, media, protocols);
}

/**
 * The system and CPU the shell's binary runs on (`build_target`, desktop
 * and Android), null in a browser or from a shell without it.
 */
export async function buildTargetOf(): Promise<BuildTarget | null> {
    if (!TauriTransport.available()) return null;
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        const t = await invoke<Partial<BuildTarget> | null>('build_target');
        if (!t || typeof t.os !== 'string' || typeof t.arch !== 'string') return null;
        return { os: t.os, arch: t.arch, tauri: typeof t.tauri === 'string' ? t.tauri : '', webview: typeof t.webview === 'string' ? t.webview : '' };
    } catch {
        return null;
    }
}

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
 * The page ids the sheet had before, to the page that holds their rows now:
 * Security's lock under Privacy (2026-10-10; its encryption on Data and
 * storage since 2026-11-09);
 * Advanced's log under Expert settings (2026-11-04); About to the list of
 * categories, whose foot has the version lines (2026-11-22); Chats as Behaviour, and Calls with Notifications as Calls
 * and notifications (2026-11-22). A `section` from anywhere goes through this, so a shortcut
 * written for the old pages still lands.
 */
export const SECTION_ALIASES: Readonly<Record<string, string>> = {
    security: 'privacy',
    about: '',
    advanced: 'expert',
    chats: 'behaviour',
    calls: 'notifications',
};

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

/**
 * `section` opens the sheet on one category's page (a feature's shortcut to
 * its setting). No size in the meta: the sheet is 640 wide as a list and
 * 1180 by min(860px, 100%) as the desktop dialog, a switch its own styles
 * make on its <aim-sheet>.
 */
registerDialog(
    'preferences',
    { surfaces: ['modal'] },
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
        return t('Key in your login keyring, readable while you are logged in.');
    }
    if (os === 'macos') {
        if (split && presence?.kind === 'secure-enclave' && presence.hardware) {
            return t('Key in the Secure Enclave, behind Touch ID or your password.');
        }
        return split ? t('Key in the keychain, behind Touch ID or your password.') : t('Key in the keychain.');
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
        return presence ? t('Key in StrongBox, behind your screen lock or fingerprint.') : t('Key in StrongBox.');
    }
    return presence ? t('Key in the Android Keystore, behind your screen lock or fingerprint.') : t('Key in the Android Keystore.');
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
        if (dk.os === 'macos' && p?.available) return t('Locks when the Mac sleeps; opens with Touch ID or your password.');
        if (dk.os === 'windows' && p?.kind === 'windows-hello') return t('Locks when the PC sleeps; opens with Windows Hello.');
        return '';
    }
    return c.deviceTiers && c.deviceHardware === true
        ? t('Locks with the phone and opens again with your screen lock.')
        : '';
}
