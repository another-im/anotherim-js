import { depthOn, setDepth } from '../state/depth.js';
import { setSystemFont, systemFontOn } from '../state/system-font.js';
import { accountAccentSwatches, swatchStyles } from './account-color-card.js';
import { accountAppearance } from '../state/account-appearance.js';
import { accountLabel } from '../state/account-color.js';
import { ListPull } from './list-pull.js';
import { searchBoxStyles } from './form-styles.js';
import { chatStyles } from '../state/chat-style.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { onStoreOpen } from '../state/store.js';
import { serverHistory } from '../state/server-history.js';
import { retractHint } from '../state/retract-hint.js';
import { privacyChoices } from '../state/privacy-choices.js';
import { autoTrust } from '../state/auto-trust.js';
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
    PROFILE_STYLES,
    showsProfileStyles,
    CONTACT_TIME_IN_CHAT,
    LOG_LEVEL,
    LOG_TO_FILE,
    MTPROTO_ENABLED,
    OTR_ENABLED,
    LEGACY_FILE_METADATA,
    legacyFileMetadata,
    directFallback,
    neverPlainFiles,
    FILE_DIRECT_FALLBACK,
    CLEAN_PHOTO_METADATA,
    cleansPhotos,
    FILE_NEVER_PLAIN,
    OLM_ENABLED,
    FOLLOW_ROOMS,
    matrixE2eEnabled,
    MESSAGE_STYLING,
    GIF_AUTOPLAY,
    USE_THREADS,
    THREAD_AUTO_OPEN,
    ENTER_MODE,
    SEND_OFFLINE,
    MUC_LEGACY_MENTIONS,
    NETWORK_BADGES,
    mobileEnter,
    STATUS_DOTS,
    preferences,
    type Preferences,
} from '../state/preferences.js';
import { storageControl, type StorageControl } from '../state/storage.js';
import { desktopKey, type DesktopOs, type PresenceProbe } from '../state/desktop-key.js';
import { shortJid, sizeText } from './format.js';
import { LANGUAGE_ID, type RawEntry, filterRaw, loadRaw, rawEntries, setRaw } from '../state/raw-settings.js';
import { outbox, type Outbox } from '../state/outbox.js';
import { chooseTheme, followSystem, followsSystem, onThemeChange, pickedTheme, type Theme } from '../state/theme.js';
import { workspaceAppearance } from '../state/workspace-appearance.js';
import { TABS, workspaces } from '../state/workspaces.js';
import { tags } from '../state/tags.js';
import { workspaceSync } from '../state/workspace-sync.js';
import { SCALES, chooseScale, currentScale, onScaleChange } from '../state/scale.js';
import { CUSTOM_CSS_MAX, customCss, customCssEnabled, customCssRemoved, customCssSafeMode, onCustomCss, setCustomCss, setCustomCssEnabled } from '../state/custom-css.js';
import { dailyLogName, isDailyLog, openLog } from '../state/log-days.js';
import { androidFiles, logByPath, openBytes, shareBytes } from '../state/android-files.js';
import { DEFAULT_THEME, readTheme, themeFile, themeFileName } from '../state/custom-theme.js';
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
import { LANGUAGE_NAMES, SUPPORTED, chooseLanguage, storedLanguage, t, tc, tn, type Language } from '../i18n/index.js';
import { accountsState } from '../state/accounts.js';
import { gateways } from '../state/gateways.js';
import { telegramHandler } from '../state/telegram-handler.js';
import { telegramLinksRow } from './telegram-links-row.js';
import { historySync } from '../state/history-sync.js';
import { deliveryOf } from '../state/delivery.js';
import { historyRows } from './account-fields.js';
import { lockLine } from '../state/device-lock.js';
import { refOf, trustedSenders } from '../state/trusted-senders.js';
import { ICE_RELAY_ONLY, relayAvailability, relayOnly } from '../state/relay-only.js';
import { ownPresence } from '../state/own-presence.js';
import { accountLine } from './account-menu.js';
import { openPgp } from '../state/openpgp.js';
import { accountCards } from './account-page.js';
import './sticker-packs-sheet.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { contribute } from './menus.js';
import { shortcut } from './shortcuts.js';
import { trayOf } from '../state/tray.js';
import { canOpenWindows, closeThisWindow } from '../state/windows.js';
import { windowFrameRows } from './window-frame-rows.js';
import { installPrompt } from '../state/install.js';
import { registerDialog } from './sheets/registry.js';
import { settingsGate } from '../state/settings-gate.js';
import './settings-lock.js';
import { modules } from '../build-config.js';
import { openRoom, roomRow } from '../state/bookmarks.js';
import { inRoom } from '../state/chat-actions.js';
import { notConnectedTitle } from '../state/offline-send.js';
import { DEVELOPERS_ROOM } from './room-sheet.js';
import { CONTACTS_FIRST, contactsFirst } from '../state/presence-gate.js';
import { SEND_CHAT_STATES } from '../state/typing.js';
import { ROOM_MARKERS_PUBLIC, SEND_CHAT_MARKERS } from '../state/readers.js';
import { SEND_IDLE } from '../state/idle.js';
import { SERVER_MUTE_LISTS } from '../state/push.js';
import { SCREEN_PROTECT, screenProtectKind, screenProtected, setScreenProtected } from '../state/screen-protect.js';
import { KEYBOARD_PAD_GUARD, keyboardPadGuarded, keyboardPadPresent, setKeyboardPadGuarded } from '../state/keyboard-pad.js';
import { notificationStyles } from './notifications-sheet.js';
import { pushErrorStyles } from './push-error.js';
import './avatar.js';
import { certificates, certificatesByBrowser } from '../state/certificates.js';
import type { CertificateTrust, TrustedSender } from '../protocol/generated/api.js';
import { certificateSummary } from './certificate-prompt.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, blockRow, card, chevron, childRow, choiceRow, fieldRow, infoRow, noteRow, settingsStyles, text as rowText, toggleRow } from './settings-rows.js';
import { licenseGroups, loadLicenses, loadLicenseText, type LicenseGroup, type Licenses } from '../state/licenses.js';
import { icon, type IconName } from './icon.js';
import { callDevices, type DevicesState } from '../state/call-devices.js';
import './chat-preview.js';
import './device-test.js';
import { NARROW, dialogLayout } from './sheet.js';
import { androidShell } from '../state/android-shell.js';
import { browserTab, xdcSwitch } from '../state/webxdc-switch.js';
import './sheets/log-view.js';
import './sheets/log-report.js';
import { errorText } from '../state/observable.js';
import { shownJid } from '../protocol/jid.js';
import { chatlistView } from '../state/chatlist-view.js';
import { personNameOf } from '../state/person-name.js';
import { blocking } from '../state/blocking.js';
import { buildProtocols } from '../state/build-protocols.js';

/** One page of the settings: what the list calls it, and its cards. */
/**
 * Auto-download as one row that opens to a switch per kind (`#autoloadRows`). Off until there is more to
 * switch than pictures and stickers: with two kinds, the two switches the app had say it shorter.
 */
const AUTOLOAD_BY_KIND: boolean = false;

/** Where a card's settings are kept, as the code has it. */
const onDevice = () => t('on this device');

/** A link under a card to a row of another page: the page, the row there (a selector), and the page's name. */
interface SeeAlso {
    label: string;
    section: string;
    row: string;
    where: string;
    sub?: string;
}

interface Section {
    id: string;
    title: string;
    subtitle: string;
    icon: IconName;
    cards: () => unknown[];
    /** Words the search also finds the page by: a name it had before. */
    keywords?: string;
    /** Something on the page wants fixing: a warning triangle beside its name. */
    warn?: boolean;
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

// No Ctrl+T theme shortcut: in a browser tab that key opens a new tab, and in
// the desktop shell a stray press changed the palette with nothing to say why.
// A theme is picked in the Appearance card only.

// Built at import time, which is fine: main.ts has the catalogue in force
// before any view module is evaluated, and a new pick reloads the page.
// The theme (`state/theme.ts`): the system's light or dark, or one by hand.
const THEME_OPTIONS: ReadonlyArray<{ label: string; value: 'system' | Theme }> = [
    { label: t('System'), value: 'system' },
    { label: t('Day'), value: 'day' },
    { label: t('Night'), value: 'night' },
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

/**
 * The cache limit: the bound on the kept copies of sent files, in bytes
 * (`SENT_FILES_CAP`), Unlimited (`0`) last.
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
 * Two layouts of the same pages: on a desktop window a large dialog with
 * the categories down a column on the left and the page on the right
 * (`.settings.paned`); at phone width and in the Android app the list of
 * categories, each opening its page with Back. The split is the shell's own
 * 720px (`app-shell.ts`). The settings are the app's, not an account's:
 * each account's page opens from the account menu (account-page.ts), and
 * the search here lists that page's cards to open it. Some app settings
 * still reach every account's server (the strangers and contacts-first
 * rules, typing and last-active sharing, link previews, history, muted-chat
 * filtering, auto-download). Certificates is the app's own list (CERTPIN,
 * `setting certificates`) for the requests that belong to no account -- the
 * sign-in broker, the directory lookup. Each control writes as it is
 * picked, so there is no Save; a control follows the setting rather than
 * the click, so a write that never lands leaves the row where it was.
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
        swatchStyles,
        notificationStyles,
        // A push failure in Android's delivery section (notifications-sheet.ts), in the reader's words.
        pushErrorStyles,
        searchBoxStyles,
        css`
            /* The raw editor's read-only rows: greyed, a lock before the key. */
            .raw-locked {
                opacity: 0.6;
            }
            .raw-locked .title .icon {
                vertical-align: -3px;
                margin-inline-end: 6px;
            }

            /* A page that wants something fixed: the triangle after its name. */
            .warn-mark {
                display: inline-flex;
                vertical-align: -2px;
                margin-inline-start: 6px;
                color: var(--warning);
            }

            .nav-item .warn-mark {
                margin-inline-start: auto;
            }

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

            /* The category list: a row per page, its glyph ahead of the
               words -- a bare accent outline, no square behind it -- and the
               chevron after. */
            .row.category,
            .row.add-account {
                gap: var(--row-gap);
            }

            .category .glyph,
            .row.add-account .glyph {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 24px;
                height: 24px;
                color: var(--accent);
            }

            /* Expert settings' Custom CSS: a code field, a few lines tall, the rows' width. */
            textarea.custom-css-text {
                display: block;
                width: 100%;
                min-height: 240px;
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

            /* Log file: its three buttons beside the path, under it where there is no room. */
            .row.log-file {
                flex-wrap: wrap;
            }

            .row.log-file > :first-child {
                flex: 1 1 200px;
            }

            .row.log-file .trail {
                flex-wrap: wrap;
                max-width: 100%;
                margin-inline: -12px;
            }

            /* Log file's path under its name, whole, in the code face. */
            .log-path {
                font-family: var(--font-mono);
                overflow-wrap: anywhere;
            }

            /* The editor's bar: Reset, Import and Export to the left, Cancel and Save to the right (the dialog footer). */
            .css-foot {
                margin-top: 8px;
                flex-wrap: wrap;
            }

            .css-lead {
                display: flex;
                gap: 8px;
                margin-right: auto;
            }

            /* A phone: Reset, Import and Export a row of their own, Cancel and Save under them. */
            @media (max-width: 720px) {
                .css-lead {
                    flex: 1 1 100%;
                }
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
                background: var(--presence-xa);
            }

            .delivery--warn .sub {
                color: var(--warning);
            }

            /* The search atop the categories, as the chat list's (form-styles.ts searchBoxStyles). */
            .search-box {
                height: 36px;
            }

            .side .search-box {
                margin: 0 0 12px;
            }

            /* The PIN before a page (settings-lock.ts) takes the page's height. */
            .settings:has(> aim-settings-lock) {
                display: flex;
                flex-direction: column;
                box-sizing: border-box;
                min-height: 100%;
            }

            /* What a search left: each page's matching cards under its title. */
            .results {
                display: flex;
                flex-direction: column;
                gap: 20px;
            }

            .group-title {
                margin: 0 0 8px;
                padding-inline: var(--row-inset);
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
                padding: 28px 8px;
                border-right: var(--hairline-width) solid var(--hairline);
                overflow-y: auto;
            }

            .side-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                margin: 0 4px 8px var(--row-inset);
            }

            .side-title {
                margin: 0;
                font-size: var(--font-size-large);
                font-weight: 600;
            }

            .nav-item {
                display: flex;
                align-items: center;
                gap: var(--row-gap);
                width: 100%;
                min-height: var(--row-height);
                padding: 6px var(--row-inset);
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
                padding: 44px 48px 48px;
                /* The chat preview sticks inside this padding: 12px under the pane's edge, on the pane's ground. */
                --preview-top: -32px;
                --preview-ground: var(--surface);
            }

            /* An account's own page: its address under the title. */
            .account-jid {
                margin: -20px 0 -8px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            /* The way back from a page under a page: the page it leads to, by name. */
            .crumb {
                display: flex;
                width: fit-content;
                max-width: calc(100% - 64px);
                align-items: center;
                gap: 8px;
                height: 24px;
                /* 24 high in the 32 above: with the title's own 4, the title stands where it does without it. */
                margin: -32px 64px 12px -2px;
                padding: 0;
                border: 0;
                background: none;
                font: inherit;
                font-size: 15px;
                color: var(--text-dim);
                cursor: pointer;
            }

            .crumb:hover,
            .crumb:focus-visible {
                color: var(--text-primary);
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

            /* The version, two small lines, one line each: the side's
               bottom left corner in the dialog,
               the end of the list on a phone. Its words can be selected,
               and a line too long for the column ends in an ellipsis,
               never a break. "on" dim, the rest in the primary text
               colour. A line opens its details on hover, focus or a
               long press (the tip), above the lines. */
            .version-foot {
                position: relative;
                display: block;
                margin: 16px 0 0;
                padding: 8px calc(var(--row-inset) - 2px);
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

            .about-buttons {
                display: grid;
                gap: 8px;
            }

            /* About's version rows: a press opens the details. */
            .version-open {
                flex: 1;
                min-width: 0;
                text-align: start;
            }

            /* One line each, cut short with an ellipsis. */
            .version-row .sub {
                overflow: hidden;
                white-space: nowrap;
                text-overflow: ellipsis;
            }

            .version-details {
                margin: 0;
                padding: 0;
                list-style: none;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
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
                    padding: 24px 4px;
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

    /** An account to open the sheet at: its own page, under Accounts (the `account` sheet's way in). */
    @property({ type: String }) account = '';

    /** One of that page's cards to open it at (`accountCards`). */
    @property({ type: String }) accountCard = '';

    /** A row of `section` to open at (a selector). */
    @property({ type: String }) row = '';

    override firstUpdated() {
        if (this.account) void this.#openAccount(this.account, this.accountCard);
        else if (this.row) void this.#jump({ label: '', where: '', section: this.section, row: this.row });
    }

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
    /** The search field is out: a press on the glass beside the title (the user, 2026-11-30: not drawn by default). */
    @state() private searching = false;
    /** The raw settings editor's warning was passed (until Settings closes), its own search, and the row whose last value was refused. */
    @state() private rawOk = false;
    @state() private rawQuery = '';
    @state() private rawBad = '';

    /**
     * On a phone the list of pages pulled down at its top brings the search
     * field out, as the chat list's does (list-pull.ts); the sheet's body is
     * what scrolls.
     */
    #pull = new ListPull({
        may: (end) => end === 'top' && !this.searching && !this.query,
        progress: () => undefined,
        done: (end, open) => {
            if (end === 'top' && open) this.searching = true;
        },
    });

    #sheetBody(): HTMLElement | null {
        return this.renderRoot.querySelector('aim-sheet')?.shadowRoot?.querySelector<HTMLElement>('.body') ?? null;
    }

    #pullDown = (e: PointerEvent) => {
        const body = this.#sheetBody();
        if (body) this.#pull.pointerdown({ pointerType: e.pointerType, isPrimary: e.isPrimary, clientX: e.clientX, clientY: e.clientY, timeStamp: e.timeStamp, currentTarget: body } as unknown as PointerEvent);
    };

    #pullStart = {
        handleEvent: (e: TouchEvent) => {
            const body = this.#sheetBody();
            if (body) this.#pull.touchstart.handleEvent({ touches: e.touches, timeStamp: e.timeStamp, currentTarget: body } as unknown as TouchEvent);
        },
        passive: true,
    };
    /** The folded cards that are open, by their keys. */
    @state() private folds: ReadonlySet<string> = new Set();
    /** A page under a page: Privacy's per-account settings. */
    @state() private sub = '';
    /** The account that page is showing. */
    /** The account whose own page is open under Accounts. */
    @state() private pageAcc = '';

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
        for (const acc of this.store.state.accounts) gateways(this.store).ensure(acc);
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
                (key) => (key === SERVER_MUTE_LISTS || key === SCREEN_PROTECT || key === KEYBOARD_PAD_GUARD || key === ICE_RELAY_ONLY) && bump(),
            ),
            trayOf(this.store)?.subscribe(bump) ?? (() => undefined),
            accountsState(this.store).subscribe(bump),
            // "Telegram secret chats": a server says late that it has no such gateway.
            gateways(this.store).subscribe(bump),
            // "Open Telegram links here", found while an account is linked to it.
            telegramHandler(this.store).subscribe(bump),
            historySync(this.store).subscribe(bump),
            deliveryOf(this.store).subscribe(bump),
            // Data and storage's trusted senders, read late and changed on other devices.
            trustedSenders(this.store).subscribe(bump),
            ownPresence(this.store).subscribe(bump),
            // "Keep history on the server": each online account's archive answers late.
            serverHistory(this.store).subscribe(bump),
            // "Hide my IP address": whether each online server has a relay answers late.
            relayAvailability(this.store).subscribe(bump),
            retractHint(this.store).subscribe(bump),
            // Each account's privacy choices, read late and changed on other devices (libtacky issue #88).
            privacyChoices(this.store).subscribe(bump),
            blocking(this.store).subscribe(bump),
            workspaceSync(this.store).subscribe(bump),
            autoTrust(this.store).subscribe(bump),
            // Display's Use workspaces (state/tags.ts enabled) and Tabbed interface.
            chatlistView(this.store).subscribe(bump),
            tags(this.store).subscribe(bump),
            workspaces(this.store).subscribe(bump),
            // Appearance's "This workspace uses its own theme" follows the workspace in front.
            workspaceAppearance(this.store).subscribe(bump),
            onThemeChange(bump),
            onWallpaperChange(bump),
            onScaleChange(bump),
            onCustomCss(bump),
            xdcSwitch.subscribe(bump),
            settingsGate(this.store).subscribe(bump),
            // Passed once, the gate holds until Settings is closed.
            settingsGate(this.store).hold(),
        );
        // A row of an element inside a page that leads to a row of another
        // page (an account's Push to Notifications' delivery section).
        const jump = (e: Event) => {
            const to = (e as CustomEvent<{ section: string; row: string }>).detail;
            e.stopPropagation();
            void this.#jump({ label: '', where: '', section: to.section, row: to.row });
        };
        this.addEventListener('settings-jump', jump);
        this.#off.push(() => this.removeEventListener('settings-jump', jump));
        // Esc and the back gesture on a category's page return to the list;
        // only from the list do they close the sheet.
        if (this.sheetId) {
            this.#off.push(
                this.store.ui.onBack(this.sheetId, () => {
                    // A search is cleared before anything closes.
                    if (this.query.trim() || (this.searching && !this.section)) {
                        this.query = '';
                        this.searching = false;
                        return true;
                    }
                    if (!this.section || this.wide) return false;
                    // A page under a page steps back to the page above it, as its own Back does.
                    const page = this.#sections(this.#prefs!).find((s) => s.id === sectionId(this.section));
                    const under = page ? this.#under(page) : null;
                    if (under) under.back();
                    else {
                        this.sub = '';
                        this.section = '';
                    }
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
     * The store fields the page reads (About's media engine and
     * connection, `#encryptionRows`, the search's account), as one key: the
     * list re-read after `account <Removed>` has to redraw the search's account.
     */
    #drawnState(): string {
        const st = this.store.state;
        return `${st.mediaEngine}\n${st.storageStatus}\n${st.activeAccount}\n${st.accounts.join(' ')}\n${st.connState[st.activeAccount] ?? ''}`;
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    /**
     * The pages, in the order the list shows them (the redesign of
     * 2026-11-29, after the mockup "Settings 15"): Accounts; Privacy and
     * security; Notifications and calls, Appearance and chats; Data and
     * storage, System; Advanced settings; Licenses -- one flat list, no
     * lines between groups, the search behind a glass beside the title (the
     * user, 2026-11-30). The rules the pages are laid out by:
     *
     * - a page's cards are sorted by how often they are wanted; what few
     *   people change is in one folded card, Advanced, last on its page
     *   (`#fold`), under quiet labels where it holds more than one subject;
     * - Advanced settings keeps only what belongs to no other page: Tools,
     *   Encryption in other networks, Log, Certificates, Custom CSS;
     * - a row that depends on the one above it follows it, in line (`childRow`);
     * - a setting that belongs to a card's subject but lives on another page
     *   is named under the card (`#seeAlso`);
     * - a page under a page (an account's, Privacy's per-account settings, a
     *   licence's text) is drawn in the same pane, with the way back as the
     *   page above by name, over the title (`#under`, `#crumb`);
     * - a card says where its settings are kept, "on this device", in its
     *   heading (`CardOptions.mark`).
     *
     * Each subtitle names what that page holds. A page whose cards all come
     * out empty here is left out of the list.
     */
    #sections(p: Preferences): Section[] {
        const searching = !!this.query.trim();
        const sent = this.#outbox!.available;
        const backup = modules.backup;
        const look = () => this.#appearanceRows();
        // The System page is the shell's (tray, staying connected, autostart): where there is none -- a browser tab,
        // Android -- its one row, the language, is Appearance's, and there is no page of a single row.
        const systemPage = !!trayOf(this.store) && !androidShell();
        const system = html`<aim-notification-settings kind="system" class="notification-settings" .store=${this.store} .lead=${[look()[5]]}></aim-notification-settings>`;
        return [
            {
                id: 'accounts',
                title: t('Accounts'),
                subtitle: t('Add an account, or open one to edit it'),
                icon: 'login',
                cards: () => (this.#accountOpen() && !searching ? this.#accountPage() : [this.#accounts()]),
            },
            {
                id: 'privacy',
                title: t('Privacy and security'),
                subtitle: t('Link previews, IP, encryption'),
                icon: 'shield',
                // The app's own; each account's privacy is on its page under Accounts (the owner, 2026-12-14).
                // Unknown users and What the people you talk to see are each account's since libtacky issue #88.
                cards: () => this.#behindPin(searching, () => [
                    this.#sitesCard(),
                    this.#database(p),
                    this.#section(t('Certificates'), 'app-certificates', this.#certRows()),
                    // "Show profile styles" also keeps others' pictures from being fetched; it is Interface's since 2026-12-17.
                    this.#seeAlso([
                        { label: t('Backup'), section: 'storage', row: '.row.backup', where: t('Data and storage') },
                        { label: t('Show profile styles'), section: 'appearance', row: '.profile-styles', where: t('Appearance and chats') },
                    ]),
                ]),
            },
            {
                id: 'notifications',
                title: t('Notifications and calls'),
                // Messages may not arrive with the app closed: the warning is on this page (notifications-sheet.ts).
                warn: deliveryOf(this.store).warnsFor(''),
                subtitle: modules.calls ? t('Sound, rooms, microphone, camera') : t('Sound, room notifications'),
                icon: 'notifications',
                keywords: `${t('Calls')} ${t('Notifications')}`,
                cards: () => [
                    // The rarer rows in the main card since 2026-12-14 (no Advanced fold here any more).
                    html`<aim-notification-settings class="notification-settings" .store=${this.store} .extra=${[this.#experimentalRows(p)[3], html`<aim-notification-settings kind="advanced" .store=${this.store}></aim-notification-settings>`]}></aim-notification-settings>`,
                    // On Android the page holds its own delivery section (notifications-sheet.ts); System is the desktop's.
                    systemPage ? this.#seeAlso([{ label: t('Stay connected when closed'), section: 'system', row: '.stay-connected', where: tc('settings', 'System') }]) : nothing,
                    this.#callDevices(),
                    this.#seeAlso([{ label: t('Hide my IP address from contacts'), section: 'privacy', row: '.ice-relay-only', where: t('Privacy and security') }]),
                ],
            },
            {
                id: 'appearance',
                title: t('Appearance and chats'),
                subtitle: systemPage
                    ? t('Theme, wallpaper, scale, chats')
                    : t('Theme, wallpaper, scale, language, chats'),
                icon: 'palette',
                keywords: `${t('Chats')} ${t('Behaviour')}`,
                cards: () => {
                    const l = look();
                    const chat = this.#chatLookRows(p);
                    const beh = this.#behaviourRows(p);
                    return [
                        searching ? nothing : html`<aim-chat-preview class="chat-preview" .avatars=${true}></aim-chat-preview>`,
                        // Interface and Behaviour (the owner, 2026-12-14), each a card under its grey heading; Interface opens with the accent and ends with the language.
                        card({ title: t('Interface'), cls: 'appearance' }, [this.#accentRow(), l[0], l[1], l[3], l[2], l[4], this.#depthRow(), this.#systemFontRow(), beh[2], this.#profileStylesRow(), chat[1], chat[2], chat[4], chat[5], systemPage ? nothing : l[5]]),
                        card({ title: t('Behaviour'), mark: onDevice(), cls: 'behaviour' }, [this.#enterRow(p), beh[1], this.#threadAutoRow(p), beh[3], beh[6], beh[4], this.#preserveHistory(), beh[0], chat[7]]),
                    ];
                },
            },
            {
                id: 'storage',
                title: t('Data and storage'),
                subtitle: sent
                    ? backup
                        ? t('Auto-download, cache, backup')
                        : t('Auto-download, cache')
                    : backup
                      ? t('Auto-download, backup')
                      : t('Auto-download'),
                icon: 'hardDrive',
                cards: () => {
                    if (this.sub === 'trusted' && !searching) return this.#trustedPage();
                    const net = this.#networkRows(p);
                    return [
                        // Attachments (the owner, 2026-12-14), the direct sends with them; the upload fallback, which shows the IP address, is Privacy and security's.
                        card({ title: t('Attachments'), mark: onDevice(), cls: 'attachments network' }, [...(AUTOLOAD_BY_KIND ? [...this.#autoloadRows(p), net[1]] : [net[0], net[1]]), net[2], net[3], this.#experimentalRows(p)[2]]),
                        this.#cache(),
                        this.#backup(),
                        this.#seeAlso([{ label: t('Always encrypt files before sending'), section: 'privacy', row: '.file-never-plain', where: t('Privacy and security') }]),
                    ];
                },
            },
            ...(systemPage
                ? [
                      {
                          id: 'system',
                          title: tc('settings', 'System'),
                          subtitle: t('Language, tray, autostart'),
                          icon: 'desktop',
                          cards: () => [system],
                      } satisfies Section,
                  ]
                : []),
            {
                id: 'expert',
                title: tc('settings', 'Advanced settings'),
                subtitle: t('Logs, experimental features'),
                icon: 'terminal',
                keywords: t('Expert settings'),
                // Two sections (the owner's final layout, 2026-12-14); the tools are the side menu's, the certificates Privacy and security's.
                cards: () => {
                    if (this.sub === 'css' && !searching) return this.#cssEditor();
                    if (this.sub === 'raw' && !searching) return this.#rawPage();
                    const exp = this.#experimentalRows(p);
                    return [
                        this.#section(t('Logs and debug'), 'logs', this.#logRows(p).map((r, i, all) => (i > 0 && i < 5 && all[0] !== nothing ? childRow(r) : r))),
                        // The other encryptions, the raw settings editor, then custom CSS last: its switch, and its editor's row.
                        this.#section(t('Experimental features'), 'experimental', [
                            exp[0],
                            exp[1],
                            exp[4],
                            this.#otrRow(p),
                            actionRow({ title: t('Raw settings editor'), cls: 'raw-open', onClick: () => void this.#enter('raw') }),
                            this.#customCssRow(),
                            actionRow({ title: t('Edit custom CSS'), cls: 'custom-css-edit', onClick: () => this.#openCssEditor() }),
                        ]),
                    ];
                },
            },
            {
                id: 'licenses',
                title: t('About'),
                subtitle: t('Version and licenses'),
                icon: 'info',
                keywords: t('Licenses'),
                cards: () => this.#licensesPage(),
            },
        ];
    }

    /**
     * Privacy and security behind the app's PIN on Android
     * (state/settings-gate.ts): the gate in its place until it is passed,
     * and while a search runs one row that leads to it, found by the names
     * of what is behind it and saying nothing of how it is set.
     */
    #behindPin(searching: boolean, cards: () => unknown[]): unknown[] {
        if (!settingsGate(this.store).locked) return cards();
        if (!searching) return [html`<aim-settings-lock .store=${this.store}></aim-settings-lock>`];
        const names = [
            t('Link previews'), t('Hide my IP address from contacts'), t('Database encryption'), t('Change PIN'), t('Unlock with fingerprint or face'),
            t('Encrypt received files on disk'), t('Screenshot protection'), t('Always encrypt files before sending'), t('Clean photo metadata'),
            t('Send file metadata in the clear'), t('Certificates'),
        ];
        return [
            card({ title: t('Privacy and security'), bare: true, cls: 'privacy locked' }, [
                actionRow({ title: t('Privacy and security'), glyph: 'lock', keywords: names.join(' '), cls: 'gate-open', onClick: () => void this.#pick('privacy') }),
            ]),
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
            return html`<aim-sheet data-sheet="preferences" heading=${t('Settings')}>
                ${this.#searchToggle('header')}
                <div
                    class="settings"
                    @pointerdown=${this.#pullDown}
                    @pointermove=${this.#pull.pointermove}
                    @pointerup=${this.#pull.pointerup}
                    @touchstart=${this.#pullStart}
                    @touchmove=${this.#pull.touchmove}
                    @touchend=${this.#pull.touchend}
                    @touchcancel=${this.#pull.touchend}
                >
                    ${this.#searchField()}
                    ${this.query.trim() ? this.#results(sections) : this.#categories(sections)}
                </div>
            </aim-sheet>`;
        }
        const under = this.#under(open);
        // The PIN in the page's place (`aim-settings-lock`): on a phone on its side the keypad takes the window.
        const asked = settingsGate(this.store).locked && (open.id === 'privacy' || (open.id === 'expert' && this.sub === 'raw'));
        return html`<aim-sheet data-sheet="preferences" ?whole-on-side=${asked} heading=${under ? under.title : open.title}>
            <button slot="lead" type="button" class="tool back" title=${under ? open.title : t('Back')} @click=${() => (under ? under.back() : (this.section = ''))}>
                ${icon('arrowBack', 18)}<span class="sr-only">${t('Back')}</span>
            </button>
            <div class="settings">${open.cards()}</div>
        </aim-sheet>`;
    }

    /**
     * Settings, Accounts, first of the categories: every account with its picture, its dot and
     * its status, each opening its account page (account-page.ts, the
     * account menu's Account settings) over this sheet, and Add an account,
     * which opens the shell's sign-in sheet.
     */
    #addAccount = () => {
        this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));
        this.store.ui.closeKind('preferences');
    };

    #accounts() {
        // Without one just removed, which is not drawn "disabled" until the store's list catches up (#48).
        const accounts = accountsState(this.store).listed(this.store.state.accounts);
        return card({ title: t('Accounts'), cls: 'accounts', bare: true }, [
            ...accounts.map((x) => {
                const line = accountLine(this.store, x, t('disabled'));
                const name = ownPresence(this.store).name(x) || shortJid(x);
                return html`<button type="button" class="row action account-row" data-acc=${x} @click=${() => void this.#openAccount(x)}>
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
        ]);
    }

    /** The phone's list of categories: a row per page, its subtitle naming what it holds. */
    /** The triangle beside a page that wants something fixed. */
    #warnMark(s: Section) {
        return s.warn ? html`<span class="warn-mark" role="img" aria-label=${t('Needs attention')} title=${t('Needs attention')}>${icon('triangleAlert', 16)}</span>` : nothing;
    }

    #categories(sections: Section[]) {
        return html`<section class="card categories" aria-label=${t('Categories')}>
            <div class="rows">
                ${sections.map(
                    (s) => html`<button type="button" class="row action category" data-section=${s.id} @click=${() => (this.section = s.id)}>
                        <span class="glyph">${icon(s.icon, 20)}</span>
                        <span class="text">
                            <span class="title">${s.title}${this.#warnMark(s)}</span>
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
     * dialog's side: Install app where the browser offers it.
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
     * Settings, Licenses: one plain paragraph, the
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
                card({ title: view.name, cls: 'license-text-card', bare: true }, [
                    view.body === null
                        ? noteRow(t('Could not load the text.'), { error: true })
                        : blockRow(html`<pre class="license-text">${view.body || t('Loading…')}</pre>`),
                ]),
            ];
        }
        const open = (name: string, file: string) => () => void this.#openLicense(name, file);
        const list = this.licenses;
        // The open source components: a page under About (the owner, 2026-12-14).
        if (this.sub === 'components') {
            return [
                card({ title: t('Open source components'), cls: 'licenses-components', bare: true }, list === 'error'
                    ? [noteRow(t('Could not load the list.'), { error: true })]
                    : list === null
                      ? [noteRow(t('Loading…'))]
                      : [
                            ...licenseGroups(list.components, list.texts).flatMap((g) => this.#licenseGroup(g, open)),
                            actionRow({ title: t('All licenses'), subtitle: t('The full text for every component'), cls: 'license-notices', onClick: open(t('All licenses'), 'NOTICES.txt') }),
                        ]),
            ];
        }
        return [
            // Version: the front, the back, a tap opening the details of each; one button copies it all (the owner, 2026-12-24).
            card({ title: t('Version'), cls: 'about-build' }, [...this.#versionRow('app'), ...this.#versionRow('tacky'), this.#aboutButtons()]),
            card({ title: t('Licenses'), cls: 'licenses-own' }, [
                actionRow({ title: 'anotherim-js', subtitle: t('Free software under the MPL 2.0'), cls: 'license-app', onClick: open('anotherim-js · MPL-2.0', 'MPL-2.0.txt') }),
                actionRow({ title: 'libtacky', subtitle: t('Free software under the GPL 3.0 only'), cls: 'license-libtacky', onClick: open('libtacky · GPL-3.0-only', 'GPL-3.0-only.txt') }),
                actionRow({
                    title: t('Open source components'),
                    subtitle: list && list !== 'error' ? tn('{n} open source component is used in this project', '{n} open source components are used in this project', componentCount(list.components)) : undefined,
                    cls: 'license-components',
                    onClick: () => void this.#enter('components'),
                }),
                // Not translated: the holder's name as it is registered.
                noteRow('Copyright (c) 2026 Another Foundation MTÜ', { cls: 'copyright' }),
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
            // One row per licence expression, closed: its count; open, its components once each.
            actionRow({ title: g.license, subtitle: tn('{n} component', '{n} components', componentNames(g.components).length), cls: 'license-group', expanded, onClick: toggle }),
            expanded
                ? blockRow(
                      html`<p class="license-names">${componentNames(g.components).join(', ')}</p>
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
     * phone's list: two lines, one line each, e.g.
     * `anotherim-js 1.0.0 (flatpak)` and `on libtacky 1.3.0 (Linux
     * x86_64)`, "on" dim. Each line is a button: its details open above the
     * lines on hover, keyboard focus or a long press (the app's commit, the
     * shell, the webview and the UI's libraries; libtacky's commit and the
     * parts the build carries), one per line, and a click or Enter copies
     * the line with them.
     */
    /** About's row for the app or libtacky: what it is and what it runs on; open, its details. */
    #versionRow(which: 'app' | 'tacky'): unknown[] {
        const foot = this.#build();
        const details = which === 'app' ? foot.appDetails : foot.tackyDetails;
        const commit = (details[0] ?? '').replace(/^commit /, '');
        const rest = details.slice(1);
        const title =
            which === 'app'
                ? `anotherim-js ${foot.appVersion} ${commit} (${foot.pkg})`
                : `libtacky ${foot.tackyVersion} ${commit} (${foot.target.split(' ').at(-1)})`;
        const media = rest.find((x) => x.startsWith('tacky-media'))?.replace(/^tacky-media \((.*)\)$/, '$1');
        const runtime = rest.filter((x) => !__UI_LIBRARIES__.includes(x));
        const subtitle =
            which === 'app'
                ? runtime.length
                    ? t('running on {engine}', { engine: runtime.join(', ') })
                    : ''
                : media
                  ? // tacky-media is libtacky's own part, of its version; the backend the one loaded (the owner, 2026-12-14).
                    t('with media engine (tacky-media {version}) using {backend}', { version: foot.tackyVersion, backend: media })
                  : '';
        const more = which === 'app' ? [...rest, `built ${__BUILD_DATE__}`] : rest;
        return this.#detailRow(which, title, subtitle, more);
    }

    /** One version row: a tap opens its lines in place. */
    #detailRow(which: string, title: string, subtitle: string, lines: readonly string[]): unknown[] {
        const key = `version-${which}`;
        const open = this.folds.has(key);
        return [
            html`<div class="row version-row ${which}-version-row">
                <button type="button" class="text version-open" aria-expanded=${open ? 'true' : 'false'} @click=${() => this.#flip(key)}>
                    <span class="title"><strong>${title}</strong></span>
                    ${subtitle ? html`<span class="sub">${subtitle}</span>` : nothing}
                </button>
            </div>`,
            open ? blockRow(html`<ul class="version-details">${lines.map((x) => html`<li>${x}</li>`)}</ul>`, 'version-more') : nothing,
        ];
    }

    /** Under the two rows: everything copied, the bug report's whole text; and the developers' room. */
    #aboutButtons() {
        const { activeAccount: acc, connState } = this.store.state;
        // Joining takes a connection; a room we are in opens without one.
        const offline = this.#inDevelopersRoom(acc) ? '' : notConnectedTitle(connState[acc]);
        return blockRow(
            html`<button type="button" class="btn btn--quiet copy-build" @click=${() => void this.store.ui.copy(this.#aboutText(), t('Copied'))}>
                    ${icon('contentCopy', 18)} ${t('Copy version info')}
                </button>
                ${acc
                    ? html`<button type="button" class="btn btn--quiet developers-chat" title=${offline || DEVELOPERS_ROOM} ?disabled=${!!offline} @click=${() => this.#openDevelopersRoom(acc)}>
                          ${icon('forum', 18)} ${t('Chat with the developers')}
                      </button>`
                    : nothing}`,
            'about-buttons',
        );
    }

    /** The developers' room in place of Settings: its chat, or the Join room sheet with its address in when we are not in it. */
    #openDevelopersRoom(acc: string) {
        const joined = this.#inDevelopersRoom(acc);
        this.store.ui.closeKind('preferences');
        if (joined) void openRoom(this.store, acc, DEVELOPERS_ROOM);
        else this.store.ui.open('join-room', { acc, name: DEVELOPERS_ROOM });
    }

    #inDevelopersRoom(acc: string): boolean {
        const row = roomRow(this.store, acc, DEVELOPERS_ROOM);
        return !!row && inRoom(row);
    }

    /** This build, as About shows and copies it: both version lines and their details, the build date. */
    #aboutText(): string {
        const foot = this.#build();
        return [versionFootCopy(foot, 'app'), versionFootCopy(foot, 'tacky'), `built ${__BUILD_DATE__}`].join('\n');
    }

    /** This build's version lines and their details (`versionFoot`). */
    #build(): VersionFoot {
        const host: VersionHost = androidShell() ? 'android' : TauriTransport.available() ? 'desktop' : 'browser';
        const os = host === 'desktop' ? desktopKey(this.store).os : undefined;
        return versionFoot({
            version: __APP_VERSION__,
            appDescribe: __APP_COMMIT__,
            tackyDescribe: __TACKY_VERSION__,
            pkg: packageWord(host, this.buildKind, os),
            target: targetWords(host, this.buildTarget, os),
            runtime: runtimeLines(host, this.buildTarget, typeof navigator === 'undefined' ? '' : navigator.userAgent),
            libraries: __UI_LIBRARIES__,
            parts: this.parts,
        });
    }

    #versionFoot() {
        const foot = this.#build();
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
        if (!this.searching && !this.query) return nothing;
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

    /** The glass that puts the search field out (or away, cleared), beside the title. */
    #searchToggle(slot = '') {
        const on = this.searching || !!this.query;
        return html`<button
            type="button"
            class="tool search-toggle"
            slot=${slot || nothing}
            title=${t('Search settings')}
            aria-label=${t('Search settings')}
            aria-pressed=${on ? 'true' : 'false'}
            @click=${() => {
                if (on) {
                    this.query = '';
                    this.searching = false;
                    return;
                }
                this.searching = true;
                void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('input.search')?.focus());
            }}
        >
            ${icon('search', 18)}
        </button>`;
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
     * account menu (account-menu.ts): while a search runs,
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
        blocking(this.store).ensure(acc);
        return html`<div class="result-group account-results" data-section="account">
            <h2 class="group-title">${t('Account settings')}</h2>
            <div class="settings ${this.wide ? 'paned' : ''}">
                ${acc
                    ? card({ title: name, cls: 'account-links' }, [
                          ...accountCards().filter((c) => (c.card !== 'workspace-sync' || workspaceSync(this.store).offered(acc)) && (c.card !== 'blocked' || blocking(this.store).supported(acc))).map((c) =>
                              actionRow({
                                  title: c.title,
                                  subtitle: c.subtitle || undefined,
                                  keywords: c.keywords,
                                  cls: `account-link account-link--${c.card}`,
                                  onClick: () => void this.#openAccount(acc, c.card),
                              }),
                          ),
                          // The window of our own keys (encryption-info.ts), by its old name too.
                          !(['omemo', 'openpgp', 'chatmail'] as const).some((p) => buildProtocols(this.store).has(p)) ? nothing : actionRow({
                              title: t('My keys'),
                              subtitle: t('Encryption keys of your devices'),
                              keywords: `OMEMO ${t('Encryption')} ${openPgp(this.store).built('openpgp') ? 'OpenPGP PGP GPG' : ''} ${openPgp(this.store).built('chatmail') ? 'Delta Chat' : ''}`,
                              cls: 'account-link my-keys',
                              onClick: () => this.store.ui.open('encryption-info', { acc, jid: acc }),
                          }),
                          actionRow({
                              title: t('Stickers'),
                              subtitle: t('Public packs on your server, and your own.'),
                              cls: 'account-link sticker-packs',
                              onClick: () => this.store.ui.open('sticker-packs', { acc, tab: 'all' }),
                          }),
                          // The Telegram gateway's, under Service discovery; there while an account is linked.
                          telegramLinksRow(this.store),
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
                const context = `${page} ${c.querySelector(':scope > header')?.textContent ?? ''} ${c.dataset.keywords ?? ''}`;
                // Rows an element of its own draws into the card (the notifications' folded ones) are rows each.
                const rows = [...c.querySelectorAll<HTMLElement>(':scope > .rows > *')].flatMap((r) =>
                    r.localName === 'aim-notification-settings' ? ([...r.children] as HTMLElement[]) : [r],
                );
                let cardShown = rows.length === 0 && matches(context);
                for (const row of rows) {
                    const shown = matches(`${context} ${row.textContent ?? ''} ${row.dataset.keywords ?? ''}`);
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
                    <div class="side-head"><h2 class="side-title">${t('Settings')}</h2>${this.#searchToggle()}</div>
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
                            <span class="label">${s.title}</span>${this.#warnMark(s)}
                        </button>`,
                    )}
                    ${this.#foot()}
                </nav>
                <div class="pane">
                    ${this.query.trim()
                        ? html`<h1 class="page-title">${t('Search results')}</h1>
                              ${this.#results(sections)}`
                        : html`${this.#crumb(open)}
                              <h1 class="page-title">${this.#under(open)?.title ?? open.title}</h1>
                              <div class="settings paned">${open.cards()}</div>`}
                </div>
            </div>
        </aim-sheet>`;
    }

    async #pick(id: string) {
        this.sub = '';
        if (this.query) {
            this.query = '';
            this.searching = false;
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
     * One choice over one state (`state/theme.ts`): System, the default, Day or
     * Night. System follows the system's light or dark; Day or Night is a
     * pick by hand. The accent is the picker's own row. The card has no
     * heading of its own: the page's title says it.
     */
    /**
     * While the workspace in front has its own theme or accent, what is picked
     * here shows only outside it: one line saying so,
     * Edit opening that workspace's editor.
     */
    #workspaceTheme() {
        const w = workspaces(this.store).current;
        const a = workspaceAppearance(this.store).of(w);
        if (!w || (!a.theme && !a.accent)) return nothing;
        return actionRow({
            title: t('This window uses its own theme'),
            cls: 'ws-theme',
            trailing: { button: t('Edit') },
            onClick: () => this.store.ui.open('workspace-editor', { id: w.id }),
        });
    }

    #appearanceRows(): unknown[] {
        return [
                this.#workspaceTheme(),
                choiceRow({
                    title: t('Theme'),
                    name: 'theme',
                    options: THEME_OPTIONS,
                    value: followsSystem() ? 'system' : pickedTheme(),
                    onPick: (v) => (v === 'system' ? followSystem() : chooseTheme(v)),
                }),
                choiceRow({
                    title: t('Interface scale'),
                    name: 'scale',
                    // A scale off the steps (the raw editor's 82) is shown as one more choice.
                    options: SCALES.includes(currentScale() as (typeof SCALES)[number]) ? SCALE_OPTIONS : [...SCALE_OPTIONS, { label: `${currentScale()}%`, value: currentScale() }],
                    value: currentScale(),
                    onPick: (v) => chooseScale(v),
                }),
                this.#wallpaper(),
                windowFrameRows(() => this.rev++),
                choiceRow({
                    title: t('Language'),
                    name: 'language',
                    options: LANGUAGE_OPTIONS,
                    value: storedLanguage() ?? '',
                    control: 'select',
                    onPick: (v) => this.#pickLanguage(v),
                }),
        ];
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
    #chatLookRows(p: Preferences): unknown[] {
        return [
            // Was "Avatars beside messages": the pictures now go with Interface's "Show profile styles" (#profileStylesRow).
            nothing,
            toggleRow({
                title: t('Status dots'),
                subtitle: t("A green dot while the person is online"),
                checked: p.get(STATUS_DOTS) !== '0',
                cls: 'status-dots',
                onChange: (on) => {
                    // Pin the badges' own value first (migrateNetworkBadges).
                    if (!this.store.settings.get(NETWORK_BADGES)) p.set(NETWORK_BADGES, p.get(NETWORK_BADGES));
                    p.set(STATUS_DOTS, on ? '1' : '0');
                },
            }),
            toggleRow({
                title: t('Network badges'),
                subtitle: t("Marks contacts from other networks"),
                checked: p.get(NETWORK_BADGES) !== '0',
                cls: 'network-badges',
                onChange: (on) => p.set(NETWORK_BADGES, on ? '1' : '0'),
            }),
            // "Show self contact as Saved messages": no setting since 2026-12-14 (docs/customization.md).
            nothing,
            // Off by default: their time lives in Contact info.
            toggleRow({
                title: t("Contact's time"),
                subtitle: t("Their local time over the message box"),
                checked: p.get(CONTACT_TIME_IN_CHAT) === '1',
                cls: 'contact-time-in-chat',
                onChange: (on) => p.set(CONTACT_TIME_IN_CHAT, on ? '1' : '0'),
            }),
            toggleRow({
                title: t('Text formatting'),
                subtitle: t("*bold*, _italic_, `code`"),
                checked: p.get(MESSAGE_STYLING) !== '0',
                cls: 'message-styling',
                onChange: (on) => p.set(MESSAGE_STYLING, on ? '1' : '0'),
            }),
            // "Show stickers as pictures": always, no setting since 2026-12-14.
            nothing,
            // Off by default (battery): a GIF waits for a tap (views/gif-player.ts).
            // The line says so only while it is true (issue #251, K170).
            toggleRow({
                title: t('GIF autoplay'),
                subtitle: p.get(GIF_AUTOPLAY) === '1' ? undefined : t('Off: a GIF waits for a tap'),
                checked: p.get(GIF_AUTOPLAY) === '1',
                cls: 'gif-autoplay',
                onChange: (on) => p.set(GIF_AUTOPLAY, on ? '1' : '0'),
            }),
            // Where the dialogs that can sit beside the chat open
            // (state/dialogs.ts; the old `details_pane` is migrated). A
            // phone's window has one pane and takes the popups whatever it
            // says; the Android app has no such row and is always Auto, its
            // tablets keeping the columns. A room's members follow it too,
            // but keep no row of their own (ROOM_MEMBERS, the pane's close
            // and the People button).
            // "Where dialogs open": custom CSS's since 2026-12-14 (--side-panel, docs/customization.md).
            nothing,
            // "Avatars in forwarded messages": no setting since 2026-12-14 (docs/customization.md).
            nothing,
        ];
    }

    /**
     * Behaviour: what a chat does -- its stickers' download, its threads,
     * its sends while offline, its Enter last. The card keeps the class `chats`.
     */
    /**
     * Under "Threads" while threads are on: a reply to us opens its thread
     * by itself (state/threads.ts), off by default (the owner, 2026-12-03).
     */
    #threadAutoRow(p: Preferences): unknown {
        if (!modules.threads || p.get(USE_THREADS) !== '1') return nothing;
        return toggleRow({
            title: t('Automatically open threads on reply'),
            checked: p.get(THREAD_AUTO_OPEN) === '1',
            cls: 'thread-auto-open',
            onChange: (on) => p.set(THREAD_AUTO_OPEN, on ? '1' : '0'),
        });
    }

    #behaviourRows(p: Preferences): unknown[] {
        return [
            // Stickers' own auto-download (the user, 2026-10-27), from
            // contacts or off (2026-11-08: "stickers should be set to
            // contacts only, as images"; no choice takes strangers'): on,
            // `attachment_autofetch_stickers` contacts (the default), off,
            // never. A stored `everyone` or `anyone` shows as on, and is
            // written back as contacts at start (attachments.ts). libtacky
            // fetches them https only, 512 KiB at most, never from the
            // user's own network, and checks their hash.
            toggleRow({
                title: t('Sticker auto-download'),
                subtitle: t('From your contacts'),
                checked: p.get(AUTOFETCH_STICKERS) !== 'never',
                cls: 'autofetch-stickers',
                onChange: (on) => p.set(AUTOFETCH_STICKERS, on ? 'contacts' : 'never'),
            }),
            // XEP-0201 threads drawn apart (state/threads.ts), off by default.
            modules.threads
                ? toggleRow({
                      title: t('Threads'),
                      subtitle: t(
                          'Replies stay under the message they answer.',
                      ),
                      checked: p.get(USE_THREADS) === '1',
                      cls: 'use-threads',
                      onChange: (on) => p.set(USE_THREADS, on ? '1' : '0'),
                  })
                : nothing,
            // Tabbed interface (a desk's: the rail of tabs) and Use workspaces, this device's
            // (state/workspaces.ts); one place in the list of rows.
            [
                canOpenWindows()
                    ? toggleRow({
                          title: t('Tabbed interface'),
                          subtitle: t('Accounts and workspaces as tabs'),
                          checked: workspaces(this.store).tabbed,
                          cls: 'tabs-on',
                          onChange: (on) => this.store.settings.set(TABS, on ? '1' : '0'),
                      })
                    : nothing,
                toggleRow({
                    title: t('Use workspaces'),
                    subtitle: t('Sort chats into separate views'),
                    // Found by what the rail and its windows were called too, in English and the reader's language (#210).
                    keywords: `workspace workspaces window windows dock docked ${t('workspace window dock')}`,
                    checked: workspaces(this.store).enabled,
                    cls: 'workspaces-on',
                    disabled: !workspaces(this.store).loaded,
                    onChange: (on) => void workspaces(this.store).setEnabled(on).catch((err: unknown) => this.store.ui.toast(errorText(err))),
                }),
            ],
            // Off by default: while the account is connecting the sends look
            // inactive and ask first; on, they queue without asking
            // (state/offline-send.ts).
            toggleRow({
                title: t('Send while offline'),
                subtitle: t("Messages go once you are back online"),
                checked: p.get(SEND_OFFLINE) === '1',
                cls: 'send-offline',
                onChange: (on) => p.set(SEND_OFFLINE, on ? '1' : '0'),
            }),
            // Off by default: in a room only an explicit mention or a reply
            // to us is one; on, our nick anywhere in the text too
            // (libtacky's muc_legacy_mentions, libtacky#55).
            toggleRow({
                title: t('Mentions by nickname'),
                subtitle: t('Your nick in a message counts as a mention.'),
                checked: p.get(MUC_LEGACY_MENTIONS) === '1',
                cls: 'muc-legacy-mentions',
                onChange: (on) => p.set(MUC_LEGACY_MENTIONS, on ? '1' : '0'),
            }),
            // What Enter does in the composer: the platform's own way, and
            // over it one switch, the double Enter (ENTER_MODE `1`).
            toggleRow({
                title: t('Send with a double Enter'),
                subtitle: mobileEnter()
                    ? t('Off: Enter adds a line')
                    : t('Off: Enter sends'),
                checked: p.get(ENTER_MODE) === '1',
                cls: 'double-enter',
                onChange: (on) => p.set(ENTER_MODE, on ? '1' : '0'),
            }),
            // A keyboard that is also a touchpad (the BlackBerry KEY2's): its
            // touches ignored while typing, on by default, shown only where the
            // shell found one (state/keyboard-pad.ts).
            keyboardPadPresent()
                ? toggleRow({
                      title: t('Ignore keyboard touchpad while typing'),
                      checked: keyboardPadGuarded(this.store),
                      cls: 'keyboard-pad-guard',
                      onChange: (on) => setKeyboardPadGuarded(this.store, on),
                  })
                : nothing,
        ];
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
        const tests = this.#callTests();
        return card(
            {
                title: t('Calls'),
                cls: 'call-devices',
            },
            [
                android ? nothing : pickRow('capture', t('Microphone'), 'call-microphone'),
                android ? tests[0] : childRow(tests[0]),
                this.#speakerPickable() ? pickRow('playback', t('Speaker'), 'call-speaker') : nothing,
                camera ? pickRow('camera', t('Camera'), 'call-camera') : nothing,
                camera ? childRow(tests[1]) : tests[1],
            ],
        );
    }

    /**
     * A check of the microphone and the camera picked above, on this device
     * only (`device-test.ts`), in the devices' own card.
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
     * Settings, Notifications: one card of what is worth choosing: Sound (a picker with Off),
     * Combine notifications, and where the desktop app can stay in the tray
     * "Stay connected when closed", its one delivery control; on Android a
     * Delivery row only while something needs fixing. Drawn in this page's
     * own tree (`aim-notification-settings` renders no shadow root), so the
     * search finds its rows. Not the push state, which is each account's,
     * on its page opened from the account menu.
     */

    /*
     * Data and storage's first card, Network. Every account shares these.
     * "Send files directly" is on Expert settings' Experimental card;
     * "If the upload fails, send directly" is here. The card keeps the class `attachments` for the
     * selectors that know it.
     */
    #networkRows(p: Preferences): unknown[] {
        return [
            // One switch (the user, 2026-10-27: "Auto-download from contacts
            // yes/no", and with it the files of a contact on any server):
            // on, `attachment_autofetch` contacts and
            // `attachment_autofetch_foreign` 1; off, never and 0. Strangers'
            // files never come by themselves, not even from our own server
            // (libtacky's gate; a stored `everyone` reads as `contacts`,
            // attachments.ts).
            toggleRow({
                title: t('Auto-download'),
                subtitle: t('From mutual contacts only'),
                checked: p.get(AUTOFETCH) !== 'never',
                cls: 'autofetch',
                onChange: (on) => {
                    p.set(AUTOFETCH, on ? 'contacts' : 'never');
                    p.set(AUTOFETCH_FOREIGN, on ? '1' : '0');
                },
            }),
            this.#trustedLink(),
            choiceRow({
                title: t('Largest size for auto-download'),
                subtitle: t('Larger files wait for a tap'),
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
            // libtacky's file_direct_fallback, on by default: a failed upload
            // goes direct by itself; off, the page asks (state/upload-fallback.ts).
            toggleRow({
                title: t('If the upload fails, send directly'),
                subtitle: t("The other side may see your IP"),
                checked: directFallback(this.store.settings),
                cls: 'file-direct-fallback',
                onChange: (on) => p.set(FILE_DIRECT_FALLBACK, on ? '1' : '0'),
            }),
        ];
    }

    /**
     * "Always download from" (state/trusted-senders.ts): a row under the
     * switch that opens the list, a page under Data and storage. The list
     * works whatever the switch says.
     */
    #trustedLink() {
        const trust = trustedSenders(this.store);
        const names = this.store.state.accounts.flatMap((acc) => trust.list(acc).map((e) => this.#trustedName(acc, e)));
        const older = this.store.state.accounts.some((acc) => trust.older(acc).length);
        return actionRow({
            title: t('Always download from'),
            subtitle: older ? t('Waiting for your choice') : names.length ? (names.length > 3 ? `${names.slice(0, 3).join(', ')}…` : names.join(', ')) : t('Nobody yet'),
            cls: 'trusted-open',
            onClick: () => void this.#enter('trusted'),
        });
    }

    /**
     * Advanced settings' raw settings editor (state/raw-settings.ts): a
     * warning with Continue first, then every key the app knows, searchable,
     * each edited by its type through its regular setter, with its default,
     * a Modified mark and Reset.
     */
    #rawPage(): unknown[] {
        // Every setting is in it, the private ones too.
        if (settingsGate(this.store).locked) return [html`<aim-settings-lock .store=${this.store}></aim-settings-lock>`];
        if (!this.rawOk) {
            return [
                card({ title: t('Raw settings editor'), cls: 'raw-warn', bare: true }, [
                    noteRow(t('Changing these can break the app.'), { error: true }),
                    actionRow({
                        title: t('Continue'),
                        cls: 'raw-continue',
                        trailing: 'none',
                        onClick: () => {
                            this.rawOk = true;
                            void loadRaw(this.store).then(() => this.requestUpdate());
                        },
                    }),
                ]),
            ];
        }
        const rows = filterRaw(rawEntries(this.store), this.rawQuery);
        return [
            card({ title: t('Raw settings editor'), cls: 'raw-settings', bare: true }, [
                blockRow(
                    html`<input
                        type="search"
                        class="raw-search"
                        aria-label=${t('Search')}
                        placeholder=${t('Search')}
                        autocapitalize="off"
                        spellcheck="false"
                        .value=${this.rawQuery}
                        @input=${(e: Event) => (this.rawQuery = (e.target as HTMLInputElement).value)}
                    />`,
                ),
                ...rows.map((e) => this.#rawRow(e)),
                rows.length ? nothing : noteRow(t('Nothing found'), { cls: 'raw-none' }),
            ]),
        ];
    }

    #rawSet(e: RawEntry, value: string | null): void {
        const ok = setRaw(this.store, e, value);
        this.rawBad = ok ? '' : e.id;
        // The strings on screen are the old language's: reloaded, as Appearance's picker does.
        if (ok && e.key === LANGUAGE_ID && e.scope === 'device') location.reload();
        this.requestUpdate();
    }

    #rawRow(e: RawEntry) {
        const title = e.acc ? `${e.key} · ${shortJid(e.acc)}` : e.key;
        if (e.readonly || e.secret) {
            // Shown, never written: no control and no Reset. A secret's value is
            // never put on the page, only whether there is one.
            const value = e.secret ? (e.isSet ? t('Set, hidden') : t('Not set')) : e.value || '""';
            const sub = e.secret ? t('Read only') : html`${t('Default: {value}', { value: e.def || '""' })} · ${t('Read only')}`;
            return html`<div class="raw-row" data-key=${e.id} data-locked=${e.secret ? 'secret' : 'readonly'} ?data-modified=${e.modified}>
                ${infoRow({ label: html`${icon('lock', 16)}${title}`, value, subtitle: sub, cls: 'raw-locked', mono: !e.secret })}
            </div>`;
        }
        const meta = html`${t('Default: {value}', { value: e.def || '""' })}${e.modified
            ? html` · ${t('Modified')}
                  <button
                      type="button"
                      class="btn btn--quiet raw-reset"
                      @click=${(ev: Event) => {
                          ev.preventDefault();
                          this.#rawSet(e, null);
                      }}
                  >
                      ${t('Reset')}
                  </button>`
            : nothing}`;
        const bad = this.rawBad === e.id;
        const bounds = e.min !== undefined && e.max !== undefined ? `${e.min}–${e.max}` : '';
        const row =
            e.type === 'bool'
                ? toggleRow({ title, subtitle: meta, checked: e.value === '1', onChange: (on) => this.#rawSet(e, on ? '1' : '0') })
                : e.type === 'enum'
                  ? choiceRow({
                        title,
                        subtitle: meta,
                        name: e.id,
                        control: 'select',
                        options: (e.options ?? []).map((v) => ({ label: v, value: v })),
                        value: e.value,
                        onPick: (v) => this.#rawSet(e, v),
                    })
                  : fieldRow({
                        label: title,
                        hint: bad ? t('Not allowed: {bounds}', { bounds: bounds || e.type }) : meta,
                        control: html`<input
                            type=${e.type === 'int' ? 'number' : 'text'}
                            min=${e.min ?? nothing}
                            max=${e.max ?? nothing}
                            aria-label=${title}
                            aria-invalid=${bad ? 'true' : 'false'}
                            .value=${e.value}
                            @change=${(ev: Event) => this.#rawSet(e, (ev.target as HTMLInputElement).value)}
                        />`,
                    });
        return html`<div class="raw-row" data-key=${e.id} ?data-modified=${e.modified}>${row}</div>`;
    }

    /** The page of the people on the list: what it does in one line, then a row each. */
    #trustedPage(): unknown[] {
        const rows = this.#trustedRows();
        return [
            card({ title: t('People'), mark: t('on all your devices'), cls: 'trusted-senders' }, [
                noteRow(t('Their media downloads without a tap, even with Auto-download off.')),
                ...(rows.length ? rows : [noteRow(t('Nobody yet. Add someone from a picture they sent or their profile.'), { cls: 'trusted-empty' })]),
            ]),
            this.#trustedOlder(),
        ];
    }

    /** Whom an older version trusted (state/trusted-senders.ts `older`): Allow on each, or all of them away. */
    #trustedOlder() {
        const trust = trustedSenders(this.store);
        const { accounts } = this.store.state;
        const failed = (err: unknown) => this.store.ui.toast(errorText(err));
        const all = accounts.flatMap((acc) => trust.older(acc).map((e) => ({ acc, who: refOf(e), e })));
        if (!all.length) return nothing;
        return card({ title: t('Added by an older version'), cls: 'trusted-older' }, [
            noteRow(t('Any signed-in device could have added these.')),
            ...all.map(({ acc, who, e }) =>
                this.#trustedRow(acc, e, t('Allow'), 'trusted-old', () => void trust.setTrusted(acc, who, true, e.nick).catch(failed)),
            ),
            actionRow({
                title: t('Remove all'),
                cls: 'trusted-old-drop',
                trailing: 'none',
                onClick: () => void Promise.all(all.map(({ acc, who }) => trust.dropOlder(acc, who))).catch(failed),
            }),
        ]);
    }

    /**
     * A list entry's name: the person's as we know them, else their address;
     * an occupant by the nick they had, else "Room member" (their opaque
     * occupant id, shortened, goes under it: issue #219).
     */
    #trustedName(acc: string, e: TrustedSender): string {
        return e.jid ? personNameOf(this.store, acc, e.jid) || shownJid(e.jid) : e.nick || t('Room member');
    }

    /** The people on the list, each account's, a row each with Remove. */
    #trustedRows() {
        const trust = trustedSenders(this.store);
        return this.store.state.accounts.flatMap((acc) =>
            trust.list(acc).map((e) =>
                this.#trustedRow(acc, e, t('Remove'), 'trusted-sender', () =>
                    void trust.setTrusted(acc, refOf(e), false).catch((err: unknown) => this.store.ui.toast(errorText(err))),
                ),
            ),
        );
    }

    /** One person with a button; a room's occupant kept by occupant id says the room. */
    #trustedRow(acc: string, e: TrustedSender, button: string, cls: string, onClick: () => void) {
        const name = this.#trustedName(acc, e);
        const where = e.jid
            ? shownJid(e.jid) === name
                ? ''
                : shownJid(e.jid)
            : [t('In {room}', { room: shortJid(e.room) }), e.nick ? '' : e.occupant_id.slice(0, 8)].filter(Boolean).join(' · ');
        const subtitle = this.store.state.accounts.length > 1 ? [where, shortJid(acc)].filter(Boolean).join(' · ') : where;
        return actionRow({ title: name, ...(subtitle ? { subtitle } : {}), cls, trailing: { button }, onClick });
    }

    /** Data and storage's Storage card: the cache, where there is one (`#cacheRows`). */
    #cache() {
        const rows = this.#cacheRows();
        return rows.length ? card({ title: t('Disk space'), mark: onDevice(), cls: 'cache' }, rows) : nothing;
    }

    /** Data and storage's last card, Backup, in a build with the backup. */
    #backup() {
        if (!modules.backup) return nothing;
        return card({ title: t('Transfer and backup'), cls: 'backups' }, [
            actionRow({
                title: t('Create a backup…'),
                subtitle: t('All accounts in one encrypted file'),
                cls: 'backup',
                onClick: () => this.store.ui.open('backup'),
            }),
        ]);
    }

    /**
     * "OTR secret chats" (libtacky's `otr_enabled`, unset is on), last of the
     * three encryptions switched there, all off in a new installation
     * (state/new-installation.ts).
     */
    #otrRow(p: Preferences): unknown {
        if (!buildProtocols(this.store).has('otr')) return nothing;
        return toggleRow({
            title: t('OTR secret chats'),
            subtitle: t('With XMPP contacts, on this device only.'),
            checked: p.get(OTR_ENABLED) !== '0',
            cls: 'otr-enabled',
            onChange: (on) => p.set(OTR_ENABLED, on ? '1' : '0'),
        });
    }

    /**
     * Expert settings' second card, Experimental: "Telegram secret
     * chats", on by default (libtacky's `mtproto_enabled`, unset is on),
     * not where every account's server said it has no Telegram gateway;
     * "Megolm encryption", on by default (libtacky's
     * `olm_enabled`, unset is on: megolm/0 between XMPP accounts,
     * no gateway needed, and Matrix contacts through one). Both are installation settings
     * libtacky applies as they are written, in the browser too (its
     * worker carries MTProto and Olm, src/tacky.c), each left out in a build
     * that does not carry it. Then the log's rows (`#logRows`).
     * Then "Send files directly" (`file_transfer_p2p`, off by
     * default since it may harm normal file sending), in the browser too.
     * Last, "Room notifications while the app is closed", on by default
     * and in the browser too: a joined room on a MUC/Sub service is
     * followed as well, so its messages reach the push with the app closed
     * (state/room-follow.ts). And "Apps in chats (webxdc)", a browser tab's
     * alone and off by default (state/webxdc-switch.ts).
     */
    #experimentalRows(p: Preferences): unknown[] {
        const built = buildProtocols(this.store);
        return [
            !built.has('mtproto') || !gateways(this.store).may('telegram') ? nothing : toggleRow({
                title: t('Telegram secret chats'),
                subtitle: t('Through the gateway, on this device only.'),
                checked: p.get(MTPROTO_ENABLED) !== '0',
                cls: 'mtproto-enabled',
                onChange: (on) => p.set(MTPROTO_ENABLED, on ? '1' : '0'),
            }),
            !built.has('olm') ? nothing : toggleRow({
                title: t('Megolm encryption'),
                subtitle: t('Megolm chats, channels, Matrix contacts'),
                checked: matrixE2eEnabled(this.store.settings),
                cls: 'matrix-e2e-enabled',
                onChange: (on) => p.set(OLM_ENABLED, on ? '1' : '0'),
            }),
            // Off by default: a file goes through the server.
            toggleRow({
                title: t('Send files directly'),
                subtitle: t('Experimental; may expose your IP'),
                checked: p.get(FILE_TRANSFER_P2P) === '1',
                cls: 'file-transfer-p2p',
                onChange: (on) => p.set(FILE_TRANSFER_P2P, on ? '1' : '0'),
            }),
            toggleRow({
                title: t('Room notifications while the app is closed'),
                subtitle: t('If the server supports it'),
                checked: p.get(FOLLOW_ROOMS) !== '0',
                cls: 'follow-rooms',
                onChange: (on) => p.set(FOLLOW_ROOMS, on ? '1' : '0'),
            }),
            !browserTab() ? nothing : toggleRow({
                title: t('Apps in chats (webxdc)'),
                subtitle: t('An app may learn your IP address and send data out.'),
                checked: xdcSwitch.on,
                cls: 'webxdc-on',
                onChange: (on) => xdcSwitch.set(on),
            }),
        ];
    }

    /** The Custom CSS editor's text while it is open; nothing applies until Save. */
    @state() private cssDraft = '';

    /** Use custom CSS: a switch alone; off and held in safe mode, saying why (the owner, 2026-12-14). */
    #customCssRow() {
        const safe = customCssSafeMode();
        return toggleRow({
            title: t('Use custom CSS'),
            subtitle: safe ? t('Off for this start (safe mode).') : t('With great power comes great responsibility'),
            checked: !safe && customCssEnabled(),
            disabled: safe,
            cls: 'custom-css-on',
            keywords: `${t('Custom CSS')} CSS`,
            onChange: (on) => {
                setCustomCssEnabled(on);
                this.requestUpdate();
            },
        });
    }

    /** Edit custom CSS: the editor's page, whether the switch is on or off. */
    #openCssEditor() {
        this.cssDraft = customCss();
        void this.#enter('css');
    }

    /** The editor's text, typed, reset or imported; the field keeps it until Save or Cancel. */
    #draft(text: string) {
        this.cssDraft = text;
        const area = this.renderRoot.querySelector<HTMLTextAreaElement>('textarea.custom-css-text');
        if (area) area.value = text;
    }

    /** Export: the editor's text as a theme file, named by the reader. */
    async #exportTheme() {
        const name = await this.store.ui.prompt({ title: t('Export CSS'), label: t('Name'), value: 'my', confirm: t('Export') });
        if (name === null) return;
        const bytes = new TextEncoder().encode(themeFile(name, __APP_VERSION__, this.cssDraft));
        await this.store.saveBytes(themeFileName(name), bytes, 'text/css').catch(() => '');
    }

    /** Import: a theme file checked, then in the editor; Save applies it, Cancel drops it. */
    async #importTheme(file: File) {
        const theme = file.size > CUSTOM_CSS_MAX * 4 ? null : readTheme(await file.text());
        if (!theme) {
            this.store.ui.toast(t('Not an another.im theme'));
            return;
        }
        this.#draft(theme.css);
    }

    /**
     * Use custom CSS's editor, a page under Advanced settings: the user's
     * own stylesheet over the whole app, on this device only
     * (state/custom-css.ts), theme files in and out as
     * `<name>.another-theme.css` (state/custom-theme.ts). Reset fills it
     * with the commented default theme, Import with a file, Export saves
     * it; Cancel leaves, Save applies. docs/customization.md says how.
     */
    #cssEditor(): unknown[] {
        const text = customCss();
        const draft = this.cssDraft;
        const removed = customCssRemoved();
        const leave = () => void this.#leave(() => (this.sub = ''));
        return [
            card({ title: t('Custom CSS'), cls: 'custom-css' }, [
                blockRow(
                    html`<textarea
                            class="custom-css-text"
                            aria-label=${t('Custom CSS')}
                            spellcheck="false"
                            autocapitalize="off"
                            autocomplete="off"
                            maxlength=${CUSTOM_CSS_MAX}
                            placeholder=":root { --radius-bubble: 12px; }"
                            .value=${draft}
                            @input=${(e: Event) => (this.cssDraft = (e.target as HTMLTextAreaElement).value)}
                        ></textarea>
                        <input class="theme-file sr-only" type="file" accept=".css,text/css" tabindex="-1" aria-hidden="true" @change=${(e: Event) => {
                            const input = e.target as HTMLInputElement;
                            const file = input.files?.[0];
                            input.value = '';
                            if (file) void this.#importTheme(file);
                        }} />
                        <div class="foot css-foot">
                            <span class="css-lead">
                                <button type="button" class="btn btn--quiet css-default" @click=${() => this.#draft(DEFAULT_THEME)}>${t('Reset')}</button>
                                <button type="button" class="btn btn--quiet css-import" @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input.theme-file')?.click()}>${t('Import')}</button>
                                <button type="button" class="btn btn--quiet css-export" @click=${() => void this.#exportTheme()}>${t('Export')}</button>
                            </span>
                            <button type="button" class="btn btn--quiet css-cancel" @click=${leave}>${t('Cancel')}</button>
                            <button
                                type="button"
                                class="btn css-save"
                                ?disabled=${draft === text}
                                @click=${() => {
                                    setCustomCss(draft);
                                    if (!customCssRemoved().length) leave();
                                }}
                            >
                                ${t('Save')}
                            </button>
                        </div>`,
                    'custom-css-field',
                ),
                removed.length
                    ? noteRow(t('Removed (loads from the network): {what}', { what: removed.join(', ') }), { cls: 'custom-css-removed', error: true })
                    : nothing,
                customCssSafeMode() ? noteRow(t('Off for this start (safe mode).'), { cls: 'custom-css-safe' }) : nothing,
                !customCssEnabled() ? noteRow(t('Use custom CSS is off: saved, it applies once it is on.'), { cls: 'custom-css-off' }) : nothing,
            ]),
        ];
    }

    /** The log's rows as a card of their own (the user, 2026-11-11). */

    /**
     * MEDIA.md §5.4: Tacky drops a 1:1 message from someone outside the
     * roster unless this is on, and says so with `message <Blocked>`. A
     * contact request still arrives, so the requests card is how a stranger
     * gets through.
     */
    /** The account's `messages_from_strangers` (state/privacy-choices.ts). */
    #strangers(acc: string) {
        const pc = privacyChoices(this.store);
        return toggleRow({
            title: t('Accept messages from strangers'),
            subtitle: t(
                'Off: only contact requests arrive',
            ),
            checked: pc.on(acc, 'messages_from_strangers'),
            // Unread: drawn busy and held off, never a default shown as the account's value.
            disabled: !pc.known(acc),
            busy: !pc.known(acc),
            cls: 'messages-from-strangers',
            onChange: (on) => pc.set(acc, 'messages_from_strangers', on),
        });
    }

    /** MEDIA.md §0.2: how received encrypted media is kept, in Tacky's store and the browser's cache. */
    /**
     * XEP-0085: whether contacts see that we are typing (`state/typing.ts`).
     * Tacky's \`send_chat_states\`, unset meaning on; theirs is shown either way.
     */
    #typingRow(acc: string) {
        const pc = privacyChoices(this.store);
        return toggleRow({
            title: t('Typing indicator'),
            subtitle: t('The other side sees you typing'),
            checked: pc.on(acc, SEND_CHAT_STATES),
            // Unread: drawn busy and held off, never a default shown as the account's value.
            disabled: !pc.known(acc),
            busy: !pc.known(acc),
            cls: 'send-chat-states',
            onChange: (on) => pc.set(acc, SEND_CHAT_STATES, on),
        });
    }

    /**
     * Read receipts (XEP-0333 markers), tacky's `send_chat_markers`, unset
     * meaning on: off, no marker of ours tells a contact what we read, and
     * the eye on our own messages goes too.
     */
    #readReceiptsRow(acc: string) {
        const pc = privacyChoices(this.store);
        return toggleRow({
            title: t('Read receipts'),
            subtitle: t('Both sides see what was read'),
            checked: pc.on(acc, SEND_CHAT_MARKERS),
            // Unread: drawn busy and held off, never a default shown as the account's value.
            disabled: !pc.known(acc),
            busy: !pc.known(acc),
            cls: 'send-chat-markers',
            onChange: (on) => pc.set(acc, SEND_CHAT_MARKERS, on),
        });
    }

    /**
     * libtacky's `room_markers_public` (unset "0"): read receipts go to private rooms (members-only,
     * non-anonymous) alone, as Conversations does, unless this is on. Held
     * off while Read receipts is off, which stops them everywhere.
     */
    #publicRoomReceiptsRow(acc: string) {
        const pc = privacyChoices(this.store);
        const markers = pc.on(acc, SEND_CHAT_MARKERS);
        return toggleRow({
            title: t('…in public rooms'),
            subtitle: t('Everyone in the room sees it'),
            checked: markers && pc.on(acc, ROOM_MARKERS_PUBLIC),
            disabled: !markers || !pc.known(acc),
            busy: !pc.known(acc),
            cls: 'room-markers-public',
            onChange: (on) => pc.set(acc, ROOM_MARKERS_PUBLIC, on),
        });
    }

    /**
     * Link previews (XEP-0511), libtacky's `link_previews`, as one switch: on writes `always` (shown and
     * sent), off `never`; a stored `sender` (the old Show received, and
     * libtacky's default) reads as on. Here among the privacy rows, since the
     * one thing it gives away is ours: sending a preview fetches the page from
     * this device, at Send or at the chip's "Show preview", never while typing
     * (state/link-previews.ts). Showing one fetches nothing (views/rows/link-card.ts).
     */
    /**
     * "Hide my IP address from contacts" (libtacky's `ice_relay_only`, off
     * by default): calls and direct files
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
                      ? t('No calls on servers without a relay')
                      : t('Calls and files go via your server'),
            checked: on,
            disabled: cover === 'none' && !on,
            cls: 'ice-relay-only',
            onChange: (v) => this.store.settings.set(ICE_RELAY_ONLY, v ? '1' : '0'),
        });
    }

    /** The accent of the account in front, as its page has it (account-color-card.ts): back on Interface (the owner, 2026-12-14). */
    #accentRow() {
        const acc = this.store.state.activeAccount;
        if (!acc) return nothing;
        return blockRow(
            html`<span class="title">${t('Accent colour')}</span>${accountAccentSwatches(this.store, acc, (hex) => void accountAppearance(this.store).setAccent(acc, hex))}`,
            'interface-accent',
        );
    }

    /** Visual effects (state/depth.ts): the shadows, highlights and animations, on as the design draws them. */
    #depthRow() {
        return toggleRow({
            title: t('Visual effects'),
            subtitle: t('Shadows, highlights and animations'),
            checked: depthOn(),
            cls: 'depth',
            onChange: (on) => {
                setDepth(on);
                this.requestUpdate();
            },
        });
    }

    /** Use system fonts (state/system-font.ts): the system's own face, on by default; off, the bundled Fira Sans. */
    #systemFontRow() {
        return toggleRow({
            title: t('Use system fonts'),
            subtitle: t('May cause visual glitches if disabled'),
            checked: systemFontOn(),
            cls: 'system-font',
            onChange: (on) => {
                setSystemFont(on);
                this.requestUpdate();
            },
        });
    }

    /**
     * "Show profile styles" (`profile_styles`, on by default), on Interface after the layout switches and before the avatars'
     * marks, Status dots and Network badges (the owner, 2026-12-17; it was Privacy's): off, other people's pictures, covers, profile styles, moods and the like are neither fetched nor shown,
     * initials instead; libtacky stops asking the server for them. Our own stay as they are.
     */
    #profileStylesRow() {
        return toggleRow({
            title: t('Show profile styles'),
            subtitle: t("Off: no pictures or covers are fetched"),
            checked: showsProfileStyles(this.store.settings),
            cls: 'profile-styles',
            onChange: (on) => this.store.settings.set(PROFILE_STYLES, on ? '1' : '0'),
        });
    }

    #linkPreviewsRow() {
        return toggleRow({
            title: t('Link previews'),
            subtitle: t('Sending a link shows the site your IP'),
            checked: linkPreviewsOn(this.store.settings),
            cls: 'link-previews',
            onChange: (on) => this.store.settings.set(LINK_PREVIEWS, on ? 'always' : 'never'),
        });
    }

    /**
     * libtacky's legacy_file_metadata (unset is off): a file's name and type
     * for devices with only the old OMEMO, sent unencrypted, which servers may read.
     */
    #legacyFileMetadataRow() {
        return toggleRow({
            title: t('Send file metadata in the clear'),
            subtitle: t('For old OMEMO; the server sees file names'),
            checked: legacyFileMetadata(this.store.settings),
            cls: 'legacy-file-metadata',
            onChange: (on) => this.store.settings.set(LEGACY_FILE_METADATA, on ? '1' : '0'),
        });
    }

    /**
     * "Always encrypt files before sending" (file_never_plain), on by
     * default: a file into a chat whose message goes in the clear is asked
     * first, "Send unencrypted" sending it as a plain https upload
     * (state/plain-room-files.ts); off, it goes so unasked. A file in an
     * end-to-end encrypted chat is encrypted inside its message either way.
     */
    #neverPlainRow() {
        return toggleRow({
            title: t('Always encrypt files before sending'),
            subtitle: t('Ask before sending a file in the clear'),
            checked: neverPlainFiles(this.store.settings),
            cls: 'file-never-plain',
            onChange: (on) => this.store.settings.set(FILE_NEVER_PLAIN, on ? '1' : '0'),
        });
    }

    /** "Clean photo metadata", on by default: photos go without the place, time and camera written in them (state/photo-out.ts). */
    #cleanPhotosRow() {
        return toggleRow({
            title: t('Clean photo metadata'),
            subtitle: t('Place, time and camera are removed before sending'),
            checked: cleansPhotos(this.store.settings),
            cls: 'clean-photo-metadata',
            onChange: (on) => this.store.settings.set(CLEAN_PHOTO_METADATA, on ? '1' : '0'),
        });
    }

    /** XEP-0319: whether contacts see how long ago we last used the app (`state/idle.ts`). */
    #idleRow(acc: string) {
        const pc = privacyChoices(this.store);
        return toggleRow({
            title: t('Last seen time'),
            subtitle: t('Off: "last seen recently"'),
            checked: pc.on(acc, SEND_IDLE),
            // Unread: drawn busy and held off, never a default shown as the account's value.
            disabled: !pc.known(acc),
            busy: !pc.known(acc),
            cls: 'send-idle',
            onChange: (on) => pc.set(acc, SEND_IDLE, on),
        });
    }

    /*
     * "Attachments encryption", on by default: `keep_attachments_decrypted`
     * read inverted, so a store that kept them decrypted shows it off. On,
     * received encrypted media stays encrypted on disk and is decrypted
     * only while shown; off, it is decrypted once when downloaded.
     */
    #attachmentsEncryption(p: Preferences): unknown[] {
        // Off and held off while the database is plaintext, however it came
        // to be (by choice, with no keyring, in a browser): the OMEMO file
        // keys would sit in plain SQLite beside the files.
        const status = this.store.state.storageStatus;
        const plain = status === 'plaintext' || status === 'pending-encrypt';
        const unsealing = this.#storage?.attachmentsUnsealing ?? null;
        return [
            toggleRow({
                title: t('Encrypt received files on disk'),
                subtitle: plain
                    ? t('Needs database encryption.')
                    : t('Received files stay encrypted on disk'),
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
     * the strangers rule, as both say who gets a message through.
     */
    #contactsFirst(acc: string) {
        const pc = privacyChoices(this.store);
        return toggleRow({
            title: t('Send messages to strangers'),
            subtitle: t(
                'Off: a contact request goes first',
            ),
            checked: !contactsFirst(this.store, acc),
            // Unread: drawn busy and held off, never a default shown as the account's value.
            disabled: !pc.known(acc),
            busy: !pc.known(acc),
            cls: 'contacts-first',
            onChange: (on) => pc.set(acc, CONTACTS_FIRST, !on),
        });
    }

    /**
     * Privacy's first card, the privacy rules, under its own heading like
     * History below it.
     */
    #flip(key: string) {
        const next = new Set(this.folds);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        this.folds = next;
    }

    /** A page under a page opens at its top, and the way back lands at the top of the page above (the user, 2026-11-29). */
    async #toTop() {
        await this.updateComplete;
        const pane = this.renderRoot.querySelector<HTMLElement>('.pane');
        if (pane) pane.scrollTop = 0;
    }

    async #enter(sub: string) {
        this.sub = sub;
        await this.#toTop();
    }

    async #leave(done: () => void) {
        done();
        await this.#toTop();
    }

    /**
     * "See also" under a card (the mockup's links): a setting that belongs to
     * the card's subject and lives on another page, by name, with the page.
     * A click opens that page at the row and marks it for a moment. Not
     * drawn among search results, where the row itself is found.
     */
    #seeAlso(links: SeeAlso[]) {
        if (this.query.trim()) return nothing;
        return html`<p class="see-also">
            ${t('See also:')}
            ${links.map(
                (l, i) =>
                    html`${i ? ' · ' : ''}<button type="button" data-to=${l.row} @click=${() => void this.#jump(l)}>${l.label}</button> —
                        ${t('in “{page}”', { page: l.where })}`,
            )}
        </p>`;
    }

    async #jump(l: SeeAlso) {
        this.sub = l.sub ?? '';
        this.section = l.section;
        await this.updateComplete;
        // Behind the app's PIN: the row once it is passed.
        if (l.section === 'privacy' && !(await this.#passed())) return;
        // The notifications' rows are an element of their own, a render later.
        await Promise.all([...this.renderRoot.querySelectorAll<LitElement>('aim-notification-settings')].map((e) => e.updateComplete));
        const hit = this.renderRoot.querySelector<HTMLElement>(l.row);
        const row = hit?.closest<HTMLElement>('.child') ?? hit?.closest<HTMLElement>('.row') ?? hit;
        if (!row) return;
        row.scrollIntoView({ block: 'center' });
        row.classList.remove('landed');
        void row.offsetWidth;
        row.classList.add('landed');
        setTimeout(() => row.classList.remove('landed'), 1500);
    }

    /** Settles once the gate drawn in the page is passed (true), or the page is left. */
    #passed(): Promise<boolean> {
        const gate = settingsGate(this.store);
        if (!gate.locked) return Promise.resolve(true);
        const { section } = this;
        return new Promise((resolve) => {
            const off = gate.subscribe(() => {
                if (gate.locked) return;
                off();
                void this.updateComplete.then(() => resolve(this.isConnected && this.section === section));
            });
        });
    }

    /** Whether an account's own page is open under Accounts; not for an account removed meanwhile. */
    #accountOpen(): boolean {
        return this.sub === 'account' && accountsState(this.store).listed(this.store.state.accounts).includes(this.pageAcc);
    }

    /**
     * An account's own page, under Accounts and in this pane (the user,
     * 2026-11-29; it was a window over the settings): what the account page
     * draws (account-page.ts), in the pane's look. `card` is one of its cards
     * to open it at (`accountCards`).
     */
    async #openAccount(acc: string, card = '') {
        this.query = '';
        this.searching = false;
        this.pageAcc = acc;
        this.section = 'accounts';
        await this.#enter('account');
        if (!card) return;
        // A card behind the app's PIN: asked for at once, and the page shown without it where it is not given.
        if (GATED_CARDS.has(card)) {
            if (!(await settingsGate(this.store).ask())) return;
            await this.updateComplete;
        }
        const fields = this.renderRoot.querySelector<LitElement>('aim-account-fields');
        await fields?.updateComplete;
        const sel = card === 'push' ? 'aim-account-push' : `.card.${CSS.escape(card)}`;
        const look = this.renderRoot.querySelector<LitElement>('aim-account-color');
        await look?.updateComplete;
        const el = this.renderRoot.querySelector<HTMLElement>(sel) ?? look?.shadowRoot?.querySelector<HTMLElement>(sel) ?? fields?.shadowRoot?.querySelector<HTMLElement>(sel) ?? null;
        // Or one row of a card, by its class (the sign-in protocol's switch, `sasl2`): brought to the middle.
        const row = el ? null : (fields?.shadowRoot?.querySelector<HTMLElement>(`.${CSS.escape(card)}`)?.closest<HTMLElement>('.row, label') ?? null);
        if (row) row.scrollIntoView?.({ block: 'center' });
        else el?.scrollIntoView?.({ block: 'start' });
    }

    #accountPage(): unknown[] {
        const acc = this.pageAcc;
        return [
            html`<aim-account-head class="card account-name" .store=${this.store} .acc=${acc}></aim-account-head>`,
            html`<aim-account-color paned .store=${this.store} .acc=${acc}></aim-account-color>`,
            html`<aim-account-fields paned .store=${this.store} .acc=${acc} @account-removed=${() => void this.#leave(() => (this.sub = ''))}>
                <aim-account-push .store=${this.store} .acc=${acc}></aim-account-push>
            </aim-account-fields>`,
            ...(settingsGate(this.store).locked
                ? [
                      card({ title: t('Privacy'), cls: 'account-privacy locked' }, [
                          actionRow({ title: t('Privacy'), subtitle: t('Read receipts, typing, last seen'), glyph: 'lock', cls: 'gate-open', onClick: () => void settingsGate(this.store).ask() }),
                      ]),
                  ]
                : [this.#strangersCard(acc), this.#seenCard(acc), this.#privacySyncCard(acc), this.#workspaceSyncCard(acc), this.#accountPrivacy(acc)]),
        ];
    }

    /** A page under a page: its title, and the way back to the page it came from. */
    #under(open: Section): { title: string; back: () => void } | null {
        if (open.id === 'accounts' && this.#accountOpen()) {
            const acc = this.pageAcc;
            return { title: ownPresence(this.store).name(acc) || shortJid(acc), back: () => void this.#leave(() => (this.sub = '')) };
        }
        if (open.id === 'storage' && this.sub === 'trusted') return { title: t('Always download from'), back: () => void this.#leave(() => (this.sub = '')) };
        if (open.id === 'licenses' && this.licenseText) return { title: this.licenseText.name, back: () => void this.#leave(() => (this.licenseText = null)) };
        if (open.id === 'expert' && this.sub === 'raw') return { title: t('Raw settings editor'), back: () => void this.#leave(() => (this.sub = '')) };
        if (open.id === 'expert' && this.sub === 'css') return { title: t('Custom CSS'), back: () => void this.#leave(() => (this.sub = '')) };
        if (open.id === 'licenses' && this.sub === 'components') return { title: t('Open source components'), back: () => void this.#leave(() => (this.sub = '')) };
        return null;
    }

    /**
     * The way back from a page under a page, wherever there is one: an arrow
     * and the name of the page it leads to, over the title (the user,
     * 2026-11-29: every "back" looks like this). Never a row among the settings.
     */
    #crumb(open: Section) {
        const under = this.#under(open);
        if (!under) return nothing;
        // A licence's text opened from the components' page leads back there, by its name.
        const above = open.id === 'licenses' && this.licenseText && this.sub === 'components' ? t('Open source components') : open.title;
        return html`<button type="button" class="crumb" @click=${under.back}>${icon('arrowBack', 18)}<span>${above}</span></button>`;
    }

    /** A card of this device's settings under its grey heading; none while it has no rows. */
    #section(title: string, cls: string, rows: unknown[]) {
        return rows.flat().some((r) => r !== nothing) ? card({ title, mark: onDevice(), cls }, rows) : nothing;
    }

    #enterRow(p: Preferences) {
        return choiceRow({
            title: t('Sending a message'),
            subtitle: t('Double Enter: the second one sends'),
            name: 'enter-mode',
            options: [
                { label: 'Enter', value: '0' },
                { label: t('Double Enter'), value: '1' },
            ],
            value: p.get(ENTER_MODE) === '1' ? '1' : '0',
            onPick: (v) => p.set(ENTER_MODE, v),
        });
    }

    /** Auto-download: one row that opens to a switch per kind. */
    #autoloadRows(p: Preferences): unknown[] {
        const pictures = p.get(AUTOFETCH) !== 'never';
        const stickers = p.get(AUTOFETCH_STICKERS) !== 'never';
        const open = this.folds.has('autoload') || !!this.query.trim();
        return [
            actionRow({
                title: t('Auto-download'),
                subtitle: pictures || stickers ? t('From mutual contacts only') : t('Off: everything waits for a tap'),
                cls: 'autoload',
                expanded: open,
                onClick: () => this.#flip('autoload'),
            }),
            open
                ? toggleRow({
                      title: t('Images'),
                      checked: pictures,
                      cls: 'autofetch',
                      onChange: (on) => {
                          p.set(AUTOFETCH, on ? 'contacts' : 'never');
                          p.set(AUTOFETCH_FOREIGN, on ? '1' : '0');
                      },
                  })
                : nothing,
            open
                ? toggleRow({
                      title: t('Stickers'),
                      checked: stickers,
                      cls: 'autofetch-stickers',
                      onChange: (on) => p.set(AUTOFETCH_STICKERS, on ? 'contacts' : 'never'),
                  })
                : nothing,
        ];
    }

    /**
     * The account's own privacy, on its page under Accounts (the owner,
     * 2026-12-14: Preferences are the app's; what was "Per-account settings"
     * moved here unchanged): who sees the profile, the server's history and
     * retractions, the devices' verification and trust, the history sync.
     */
    #accountPrivacy(acc: string) {
        const sh = serverHistory(this.store);
        sh.ensure();
        const keeps = sh.keepsFor(acc);
        return card({ title: t('Privacy'), cls: 'account-privacy history' }, [
            actionRow({ title: t('Who sees my profile'), cls: 'peracc-profile', onClick: () => this.store.ui.open('contact-info', { acc, jid: acc, show: 'profile-visibility' }) }),
            toggleRow({
                title: t('Keep history on the server'),
                subtitle: keeps === null ? t('Offline, or the server decides this') : t('Other devices get what they missed'),
                checked: keeps === true,
                disabled: keeps === null,
                cls: 'server-history',
                onChange: (on) => void sh.setKeepFor(acc, on),
            }),
            toggleRow({
                title: t('Let the server delete retracted messages'),
                subtitle: t('This device only; the server learns which'),
                checked: (retractHint(this.store).ensure(), retractHint(this.store).on(acc)),
                cls: 'retract-hint',
                onChange: (on) => retractHint(this.store).set(acc, on),
            }),
            actionRow({
                title: t('Verify my devices'),
                subtitle: t('Which devices of this account are verified'),
                cls: 'peracc-verify',
                onClick: () => this.store.ui.open('encryption-info', { acc, jid: acc }),
            }),
            toggleRow({
                title: t('Automatic trust'),
                subtitle: t('New devices of verified contacts'),
                checked: (autoTrust(this.store).ensure(), autoTrust(this.store).on(acc)),
                cls: 'auto-trust',
                onChange: (on) => autoTrust(this.store).set(acc, on),
            }),
            ...historyRows(this.store, acc),
        ]);
    }

    /**
     * The account's privacy choices (libtacky issue #88; state/privacy-choices.ts): synced to its
     * other devices, so marked "on all your devices", unless this device keeps its own.
     */
    #privacyMark(acc: string) {
        return privacyChoices(this.store).local(acc) ? onDevice() : t('on all your devices');
    }

    #strangersCard(acc: string) {
        return card({ title: t('Unknown users'), mark: this.#privacyMark(acc), cls: 'privacy strangers' }, [this.#strangers(acc), this.#contactsFirst(acc)]);
    }

    #seenCard(acc: string) {
        return card({ title: t('What the people you talk to see'), mark: this.#privacyMark(acc), cls: 'privacy seen' }, [
            this.#readReceiptsRow(acc),
            childRow(this.#publicRoomReceiptsRow(acc)),
            this.#typingRow(acc),
            this.#idleRow(acc),
        ]);
    }

    /** "Don't sync privacy choices" (`privacy_local`), and the other devices that keep their own. */
    #privacySyncCard(acc: string) {
        const pc = privacyChoices(this.store);
        const others = pc.othersLocal(acc);
        return card({ title: t("Don't sync privacy choices"), bare: true, cls: 'privacy privacy-sync' }, [
            toggleRow({
                title: t("Don't sync privacy choices"),
                subtitle: t("This device keeps its own; off, it takes the account's"),
                checked: pc.local(acc),
                disabled: !pc.known(acc),
                busy: !pc.known(acc),
                cls: 'privacy-local',
                onChange: (on) => pc.setLocal(acc, on),
            }),
            others ? noteRow(tn('{n} other device keeps its own', '{n} other devices keep their own', others), { cls: 'privacy-others-local' }) : nothing,
        ]);
    }

    /** "Sync workspaces" (state/workspace-sync.ts), this device's choice for the account. */
    #workspaceSyncCard(acc: string) {
        const share = workspaceSync(this.store);
        if (!share.offered(acc)) return nothing;
        return card({ title: t('Sync workspaces'), bare: true, cls: 'workspace-sync' }, [
            toggleRow({
                title: t('Sync workspaces'),
                subtitle: t("With this account's other devices"),
                checked: share.on(acc),
                disabled: !share.known,
                cls: 'sync-workspaces',
                onChange: (on) => share.set(acc, on),
            }),
        ]);
    }

    #sitesCard() {
        return card({ title: t('What sites and servers see'), mark: onDevice(), cls: 'privacy sites' }, [this.#linkPreviewsRow(), this.#relayOnlyRow(), this.#networkRows(this.#prefs!)[4]]);
    }

    /**
     * Privacy's second card, History: what is kept of
     * a conversation -- every earlier version on this device, the archive on
     * the server, and whether the server may drop a retracted message from
     * it --, in the order they were on the one Privacy card.
     */

    /**
     * "Lock now": the messages close at
     * once and open again only with the person, where they do (lockLine);
     * the reloaded gate waits for Unlock (state/device-lock.ts).
     */

    /*
     * "History of edits and deletions" (`preserve_history`, the master switch,
     * on by default): on, no message is deleted --
     * each edit and a retraction keep what was said, which the message's
     * menu shows as "Edit history". Off, libtacky erases what it kept on
     * this device, so turning it off asks first.
     */
    #preserveHistory() {
        return toggleRow({
            title: t('History of edits and deletions'),
            subtitle: t(
                'Earlier text stays on this device',
            ),
            checked: preservesHistory(this.store.settings),
            cls: 'preserve-history',
            onChange: (on) => void this.#setPreserveHistory(on),
        });
    }

    async #setPreserveHistory(on: boolean) {
        if (!on) {
            // What libtacky erases, said in full, and a typed phrase before
            // it can be done. Cancel, Esc and back leave it on.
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
     * Data and storage's Encryption card: how this device's store is
     * encrypted -- its state, where the key is, what would lose it, what can
     * still be done about it --, then the attachments' encryption. There is
     * no app lock: the messages lock with the device and open with its own
     * prompt (state/device-lock.ts), which the status line says. The card
     * keeps the old classes `lock` and `storage` for the selectors that know them.
     */
    #database(p: Preferences) {
        return card({ title: t('Encryption'), mark: onDevice(), cls: 'database lock storage' }, [
            ...this.#encryptionRows(),
            ...this.#attachmentsEncryption(p).map(childRow),
            this.#screenRow(),
            this.#neverPlainRow(),
            this.#cleanPhotosRow(),
            this.#legacyFileMetadataRow(),
        ]);
    }

    /** Screenshot protection (state/screen-protect.ts), where the system has it: Android and macOS. */
    #screenRow() {
        const kind = screenProtectKind();
        if (!kind) return nothing;
        return toggleRow({
            title: t('Screenshot protection'),
            subtitle:
                kind === 'android'
                    ? t('No screenshots; blank in recent apps')
                    : t('Blank in screenshots and screen sharing'),
            checked: screenProtected(this.store),
            cls: 'screen-protect',
            onChange: (on) => setScreenProtected(this.store, on),
        });
    }

    /**
     * The certificates accepted app-wide although they do not verify, each a
     * row whose button forgets it (asked first); only while there are any
     * (the certificate prompt explains acceptance when it happens). A
     * browser tab's requests are the browser's, which
     * decides alone, so it has none to list.
     */
    #certRows(): unknown[] {
        const list = this.appCerts ?? [];
        if (certificatesByBrowser() || !list.length) return [];
        return list.map((c) =>
                actionRow({
                    title: c.host,
                    subtitle: certificateSummary(c),
                    cls: 'cert',
                    trailing: { button: t('Remove') },
                    onClick: () => void this.#untrust(c.host),
                }),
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
     * Encryption on by default: where this device keeps a key -- the
     * desktop's credential store, the Android Keystore (a shell with
     * `deviceUnlockEncrypt`) -- the store is encrypted with it at start, there
     * is no switch to turn that off, and the status line says where the key
     * is kept, per platform (on Android `androidKeyStatus`). Where no key
     * store answers -- a browser, a desktop with no keyring -- the store
     * stays plaintext and the switch is off and held, with the reason: no
     * passphrase is offered anywhere. A store from before with a passphrase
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
        // Android's default: the phone's key is the store's only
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
        // One line under the state: where the key is, or what the next step costs.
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
                  ? androidKeyStatus(c.deviceStrongBox === true, c.split && c.deviceHardware === true && !c.pinSet)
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
        // One row, a switch: on encrypts, off decrypts the store behind a confirm. Its line
        // says the state, where the key is, and when the messages lock. A
        // pending change keeps its Cancel and holds the switch.
        return [
            toggleRow({
                title: t('Database encryption'),
                subtitle:
                    status === 'unlocked' && desktop && deviceKeyed
                        ? lock
                            ? t('Key in the system keyring; locks on sleep')
                            : t('Key in the system keyring')
                        : html`<span class="storage-status">${value}</span>${detail ? html` · ${detail}` : nothing}${lock
                              ? html` <span class="device-lock">${lock}</span>`
                              : nothing}`,
                checked: status === 'unlocked' || status === 'pending-decrypt',
                cls: 'db-encryption',
                disabled: c.busy || (status !== 'plaintext' && status !== 'unlocked') || (status === 'plaintext' && !keyStore),
                onChange: (on) => void this.#setDbEncryption(on),
            }),
            c.error ? noteRow(c.error, { cls: 'storage-error', error: true }) : nothing,
            // No paragraph on what loses this device's key here: the
            // warning is said once, where encryption starts
            // (storage-gate.ts, `keyLossText`).
            ...(status === 'unlocked' ? this.#presenceRows(c, phoneKeyed) : []),
            ...(status === 'unlocked' ? this.#pinRows(c) : []),
            action[status]
                ? actionRow({
                      title: action[status]!,
                      cls: 'storage-action',
                      disabled: c.busy,
                      onClick: () => void c.cancelPending(),
                  })
                : nothing,
            // The store being written out as plaintext, or encrypted, file by
            // file; "Working…" before the first file names a total (a large
            // store takes minutes).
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
                      subtitle: t('Anyone unlocking the phone can read chats'),
                      checked: c.deviceOn,
                      cls: 'device-unlock',
                      // Not off while this device's key is the only way into
                      // the messages: a store split by the presence key alone has no
                      // passphrase slot on its main tier.
                      disabled: c.busy || (c.deviceOn && c.mainPassphraseMissing),
                      // With the app's PIN on offer the phone's key comes with one, never with the fingerprint alone.
                      onChange: (on) => (on && c.pinShell && c.split && !c.pinSet ? this.store.ui.open('app-pin', { mode: 'create' }) : void c.setDeviceUnlock(on)),
                  })
                : nothing,
            status === 'unlocked' && c.deviceAvailable && !phoneKeyed && c.deviceOn && c.mainPassphraseMissing
                ? noteRow(t('The only key to your messages, so it stays on.'), { cls: 'device-unlock-hint' })
                : nothing,
        ];
    }

    /**
     * The Android split store's presence key: where it is kept, and the honest note where no hardware
     * holds it to the person. The desktop's says it in the status line,
     * and so does a phone's whose key is the store's only way in
     * (`phoneKeyed`): there only the note is left.
     */
    #presenceRows(c: StorageControl, phoneKeyed = false): unknown[] {
        if (!c.split || !c.deviceTiers || c.pinSet) return [];
        const note = c.deviceHardware === false ? t('No secure screen lock, so the key is not protected by hardware.') : '';
        return [
            phoneKeyed
                ? nothing
                : infoRow({ label: t('Key to your messages'), value: html`<span class="presence-kind">${t('Android Keystore, with your screen lock')}</span>` }),
            note ? noteRow(note, { cls: 'presence-note' }) : nothing,
        ];
    }

    /**
     * The app's PIN on Android (docs/android-pin.md): made, or changed, in
     * its own sheet (views/pin-steps.ts), and the fingerprint beside it.
     * There is no turning it off but with the database's encryption.
     */
    #pinRows(c: StorageControl): unknown[] {
        if (!c.pinShell || !c.deviceOn) return [];
        const pin = c.pinState;
        const steps = (mode: string) => this.store.ui.open('app-pin', { mode });
        return [
            childRow(
                actionRow({
                    title: pin.set ? t('Change PIN') : t('Create a PIN'),
                    cls: 'app-pin',
                    disabled: c.busy,
                    onClick: () => steps(pin.set ? 'change' : 'create'),
                }),
            ),
            pin.set && (pin.canBiometrics || pin.biometrics)
                ? childRow(
                      toggleRow({
                          title: t('Unlock with fingerprint or face'),
                          checked: pin.biometrics,
                          cls: 'pin-biometrics',
                          disabled: c.busy,
                          onChange: (on) => steps(on ? 'bio-on' : 'bio-off'),
                      }),
                  )
                : nothing,
        ];
    }

    /*
     * The cache, Data and storage's Storage card: the copies of sent files the shell keeps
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
                subtitle: t('For sent files; oldest removed first'),
                name: 'cache-limit',
                options: CACHE_LIMIT_OPTIONS,
                value: String(o.cap),
                control: 'select',
                onPick: (v) => o.setCap(Number(v)),
            }),
            // What they take now, in the row that clears them.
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
            // With the app's PIN on Android: through its steps, as a first start (views/pin-steps.ts).
            if (c.pinShell) {
                this.store.ui.open('app-pin', { mode: 'encrypt' });
                this.rev++;
                return;
            }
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
     * The log: a log file is only somewhere to open in the desktop and Android
     * apps; in a browser the backend's filesystem is the page's own memory,
     * and the log is the console, so the level is the one row there. Where
     * there is a file, its level, the WebRTC loggers, View log, the path
     * and what the log holds show only while it is written: the log's own
     * rows, under its switch.
     */
    #logRows(p: Preferences): unknown[] {
        const fileLog = TauriTransport.available();
        const writing = !fileLog || p.logToFile;
        return [
            // Logs and debug (the owner's final layout, 2026-12-14): the switch, the file, then the rest.
            toggleRow({
                title: t('Enable logging'),
                subtitle: fileLog ? t('A new file each day, kept for a week, 64 MB at most.') : t('In a browser the log is its console'),
                checked: writing,
                disabled: !fileLog,
                cls: 'log-to-file',
                onChange: (on) => p.set(LOG_TO_FILE, on ? '1' : '0'),
            }),
            fileLog && writing && p.logPath ? this.#logFileRow(p.logPath) : nothing,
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
            // Android keeps the file in the app's private storage: the log read here too.
            fileLog && writing
                ? actionRow({
                      title: t('View log'),
                      cls: 'view-log',
                      onClick: () => this.store.ui.open('log-view'),
                  })
                : nothing,
            fileLog && writing
                ? noteRow(t('The log holds who you talk to and may hold what you said.'), { cls: 'log-warning' })
                : nothing,
        ];
    }

    /** Log file: today's path, Open and Send. */
    #logFileRow(path: string) {
        return html`<div class="row log-file">
            ${rowText(t('Log file'), html`<span class="log-path">${path}</span>`)}
            <span class="trail buttons">
                <button type="button" class="btn btn--quiet log-open" @click=${() => void this.#openLog(path)}>${t('Open')}</button>
                <button type="button" class="btn btn--quiet log-send" @click=${() => void this.#sendLog(path)}>${t('Send')}</button>
                ${isDailyLog(path) ? html`<button type="button" class="btn btn--quiet log-report" @click=${() => this.#openReport(path)}>${t('Anonymous report')}</button>` : nothing}
            </span>
        </div>`;
    }

    /** The log with nobody in it, looked at and then sent (sheets/log-report.ts). */
    #openReport(path: string) {
        const foot = this.#build();
        const commit = (details: readonly string[]) => details[0] ?? '';
        const [, ...runtime] = foot.appDetails.slice(0, foot.appDetails.length - __UI_LIBRARIES__.length);
        this.store.ui.open('log-report', {
            path,
            build: [`anotherim-js ${foot.appVersion} (${foot.pkg}), ${commit(foot.appDetails)}`, `libtacky ${foot.tackyVersion} (${foot.target}), ${commit(foot.tackyDetails)}`, ...runtime],
        });
    }

    /** The log as a file to hand on: the end the backend reads back (`log.read`, up to 2 MB), named as today's. */
    async #logBytes(path: string): Promise<{ name: string; bytes: Uint8Array }> {
        const tail = await this.store.api.logRead(100000);
        const name = path.split(/[\\/]/).pop() || dailyLogName();
        return { name, bytes: new TextEncoder().encode(tail.text ? `${tail.text}\n` : '') };
    }

    /** Open: the desktop's own handler for the file; on Android a viewer for it, by an intent. */
    async #openLog(path: string) {
        try {
            const shell = androidFiles();
            if (shell) {
                // The whole day's file where the shell takes it by its path; the last 2 MiB otherwise.
                if (isDailyLog(path) && logByPath(shell, path, path.split(/[\\/]/).pop()!, 'open', t('Log file'))) return;
                const { name, bytes } = await this.#logBytes(path);
                await openBytes(shell, name, 'text/plain', bytes, t('Log file'));
            } else await openLog(path);
        } catch {
            this.store.ui.toast(t('Could not open the log.'));
        }
    }

    /** Send: Android's share sheet; elsewhere a chat picked, the log in its composer's tray, nothing sent yet. */
    async #sendLog(path: string) {
        try {
            const shell = androidFiles();
            // The whole day's file (the lines of a process that froze among them), not the last 2 MiB `log read` gives.
            if (shell && isDailyLog(path) && logByPath(shell, path, path.split(/[\\/]/).pop()!, 'share', t('Send'))) return;
            const { name, bytes } = await this.#logBytes(path);
            if (shell) {
                await shareBytes(shell, name, 'text/plain', bytes, t('Send'));
                return;
            }
            const file = new File([bytes as BlobPart], name, { type: 'text/plain' });
            this.store.ui.open('share-to', { files: [file] });
        } catch {
            this.store.ui.toast(t('Could not read the log.'));
        }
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
 * case: the desktop's by `build_kind` (flatpak,
 * appimage, deb, rpm, aur, nix, linux for a build of one's own, windows for
 * the installer, windows portable, macos), its system while that is not
 * known yet, `android`, `web` in a tab. Names, not translated.
 */
export function packageWord(host: VersionHost, kind: string, os?: DesktopOs): string {
    if (host === 'browser') return 'web';
    if (host === 'android') return 'android';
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
 * The two lines at the foot of the settings, e.g.
 * `anotherim-js 1.0.0 (flatpak)`, `on libtacky 1.3.0 (Linux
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
 * that carries it, with what it speaks, in display order; matrixrtc is
 * folded into tacky-livekit, which carries it.
 */
const PROTOCOL_PARTS: ReadonlyArray<readonly [protocol: string, part: string, speaks: string]> = [
    ['omemo', 'tacky-omemo', 'OMEMO 0.3 · OMEMO 2'],
    ['otr', 'tacky-otr', 'OTR 3'],
    ['mtproto', 'tacky-mtproto', 'MTProto 2.0'],
    ['olm', 'tacky-olm', 'Olm · Megolm'],
    ['livekit', 'tacky-livekit', 'LiveKit'],
    ['openpgp', 'tacky-openpgp', 'OpenPGP'],
    ['chatmail', 'chatmail', 'Delta Chat'],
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
 * Which build of the app runs this page: the desktop shell's `build_kind`
 * (`appimage`, `flatpak`, `linux`, `windows`, `macos`), or '' in the
 * Android app, which has one, and in a browser.
 */
export async function buildKindOf(): Promise<string> {
    if (androidShell() || !TauriTransport.available()) return '';
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string>('build_kind');
    } catch {
        return '';
    }
}

/**
 * The page ids the sheet had before, to the page that holds their rows now:
 * Security's lock under Privacy (its encryption on Data and storage);
 * Advanced's log under Expert settings; About to the list of categories,
 * whose foot has the version lines; Chats as Behaviour, and Calls with
 * Notifications as Calls and notifications. A `section` from anywhere goes through this, so a shortcut
 * written for the old pages still lands.
 */
export const SECTION_ALIASES: Readonly<Record<string, string>> = {
    security: 'privacy',
    about: '',
    advanced: 'expert',
    chats: 'appearance',
    behaviour: 'appearance',
    calls: 'notifications',
};

/** An account page's cards, and one row of them, behind the app's PIN (state/settings-gate.ts). */
const GATED_CARDS: ReadonlySet<string> = new Set(['account', 'sasl2', 'strangers', 'seen', 'privacy-sync', 'workspace-sync', 'certificates']);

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
    (props, { store, id }) =>
        html`<aim-preferences
            .store=${store}
            .sheetId=${id}
            .section=${String(props.section ?? '')}
            .account=${String(props.acc ?? '')}
            .accountCard=${String(props.card ?? '')}
            .row=${String(props.row ?? '')}
        ></aim-preferences>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-preferences': AimPreferences;
    }
}

/** Where the desktop's presence key is kept, in Preferences' words. */
/**
 * Where this desktop keeps the store's key, as the Privacy card's status
 * line says it: on Linux the login keyring and what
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
 * says it: StrongBox where the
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

// `lockLine` is the device lock's own (state/device-lock.ts); named here too for those who read it from this page.
export { lockLine };

/**
 * A licence group's components, each once (the Rust crates come in twice,
 * the shell's and libtacky's): the name alone, or name@version for each
 * version where the versions differ.
 */
export function componentNames(components: readonly { name: string; version?: string }[]): string[] {
    const by = new Map<string, Set<string>>();
    for (const c of components) {
        const v = by.get(c.name) ?? new Set<string>();
        if (c.version) v.add(c.version);
        by.set(c.name, v);
    }
    return [...by].flatMap(([name, vs]) => (vs.size > 1 ? [...vs].map((v) => `${name}@${v}`) : [name]));
}

/** How many distinct components the licences list names (componentNames per name, across all of them). */
export function componentCount(components: readonly { name: string }[]): number {
    return new Set(components.map((c) => c.name)).size;
}
