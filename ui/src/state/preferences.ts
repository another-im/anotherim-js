import type { Store } from './store.js';
import { Observable } from './observable.js';

/*
 * The app's own preferences, under the keys tacky keeps them by
 * (`AppSettings.cpp`). The two attachment keys are read by `attachments.ts`
 * too, which follows `setting <Changed>` for them.
 */
export const AUTOFETCH = 'attachment_autofetch';
export const AUTOFETCH_MAX = 'attachment_autofetch_max';
/**
 * MEDIA.md §5.4: `1` lets a picture be fetched automatically from any host,
 * `0` (the default) only from the account's own server or a subdomain of it
 * (`upload.<domain>`). Read by `attachments.ts` too.
 */
export const AUTOFETCH_FOREIGN = 'attachment_autofetch_foreign';
/**
 * Stickers' own auto-download (the user, 2026-10-27): `everyone` (the
 * default), `contacts` or `never`. libtacky's `http download -sticker`
 * judges it, and keeps such a fetch https only, under 512 KiB and off the
 * user's own network; read by `attachments.ts` too.
 */
export const AUTOFETCH_STICKERS = 'attachment_autofetch_stickers';
/**
 * MEDIA.md §5.4: `1` delivers a 1:1 message from anyone, `0` (the default)
 * only from a contact; Tacky enforces it and announces what it dropped as
 * `message <Blocked>`.
 */
export const MESSAGES_FROM_STRANGERS = 'messages_from_strangers';
/**
 * MEDIA.md §0.2: `1` keeps an encrypted file decrypted on disk -- in Tacky's
 * store, and here in the browser's cache -- once it is downloaded; `0` (the
 * default) keeps it as ciphertext and decrypts it in memory on every use.
 * Read by `attachments.ts` too.
 */
export const KEEP_DECRYPTED = 'keep_attachments_decrypted';
/**
 * libtacky's master switch of kept history (the user, 2026-10-25: "default
 * is on, preserve"). `1` or unset: no message is ever deleted -- each edit
 * and a retraction keep what the message said (`message revisions`, the
 * menu's "Edit history"), and clearing a chat archives it. `0`: an edit
 * replaces the text, a retraction keeps nothing (its downloaded files go),
 * and turning it off erases what was kept on this device.
 */
export const PRESERVE_HISTORY = 'preserve_history';

/**
 * Offline mode (the user, 2026-10-27: a toggle "which halts all
 * networking"): libtacky's installation setting `offline`, `1` on and
 * anything else off. libtacky holds every account's stream closed and
 * refuses its own HTTP while it is on, at start too, since the word is in
 * the store; the page holds its own requests (state/offline.ts).
 */
export const OFFLINE = 'offline';

/**
 * Link previews (XEP-0511, #41; the user, 2026-10-27: "fix the #41 while
 * making it optional"): libtacky's installation setting `link_previews`.
 * `never`: none is attached to what we send and none is shown; `sender`
 * (the default): the previews other people's clients attached are shown,
 * and ours carry none; `always`: a link we send gets one too, which means
 * this device fetches the page once as it is sent, so the site sees our
 * address. A received preview is only ever what its sender attached:
 * nothing is fetched to show one.
 */
export const LINK_PREVIEWS = 'link_previews';
export type LinkPreviewMode = 'never' | 'sender' | 'always';

/** The link-preview mode the settings read so far say (LINK_PREVIEWS); anything unknown is the default. */
export function linkPreviewMode(settings: { get(key: string, dflt?: string): string } | undefined | null): LinkPreviewMode {
    const v = settings ? settings.get(LINK_PREVIEWS, 'sender') : 'sender';
    return v === 'never' || v === 'always' ? v : 'sender';
}

/** Whether the installation is in offline mode, as far as the settings read so far say. */
export function offlineHeld(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(OFFLINE, '0') === '1';
}

/** Whether tacky keeps history (`preserve_history`, on unless `0`). */
export function preservesHistory(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(PRESERVE_HISTORY, '1') !== '0';
}
/**
 * JINGLE-FT.md: `1` sends a file straight to a contact's device in a
 * one-to-one chat where both ends can; anything else (the default, the
 * user, 2026-10-23: "default is http file transfer. but in settings p2p
 * may be turned on") uploads it, and libtacky (1.1.0-rc3) goes direct only
 * where the server takes no upload of the file. `0` also keeps libtacky
 * from listening for a direct SOCKS5 connection.
 */
export const FILE_TRANSFER_P2P = 'file_transfer_p2p';
export const CHAT_AVATARS = 'chat_avatars';
/**
 * XEP-0449 stickers drawn as stickers: `1` (the default) draws a sticker's
 * picture on its own, without a bubble; `0` draws the row as the plain
 * file share it also is (the XEP asks for a way to turn them off).
 */
export const SHOW_STICKERS = 'show_stickers';
/** XEP-0393: draw the `styled` tree tacky sends, or the body as written. */
export const MESSAGE_STYLING = 'message_styling';
/**
 * The bound on the copies of sent files the shell keeps (`state/outbox.ts`):
 * bytes, `512 MiB` by default. Oldest copies go first once the folder is
 * over it; a copy whose upload has not succeeded never does.
 */
export const SENT_FILES_CAP = 'sent_files_cap_bytes';
export const SENT_FILES_CAP_DEFAULT = String(512 * 1024 * 1024);
/**
 * Where the page about the open conversation (a contact's, a room's) is
 * drawn: `modal` (the default), a sheet over the panes as it always was;
 * `sidebar`, a column beside the chat, as Telegram for macOS does. At phone
 * width there is no room beside the chat and it is the sheet either way
 * (`state/details.ts`).
 */
export const DETAILS_PANE = 'details_pane';
/**
 * A room's members beside the chat (the user, 2026-10-20: "we have too much
 * empty space nowadays"): `1` (the default) opens a room on a wide window
 * with its members pane up; `0` leaves it down until the People button is
 * pressed. Preferences' Appearance has it as a switch, but mostly it is the
 * last thing done: putting the pane away (its close, the People button)
 * writes `0`, bringing it back writes `1` (`state/details.ts`). A phone's window
 * has no room beside the chat and never opens it by itself.
 */
export const ROOM_MEMBERS = 'room_members';
/**
 * XEP-0201 threads drawn apart (THREADS.md §4): `1` keeps a thread opened
 * under a message off the chat's timeline, behind a footer on its root that
 * opens the thread pane; `0` (the default) shows every message on the
 * timeline in time order, with no thread view. Read by the store, which
 * pages the timeline in the scope this picks, and by `state/threads.ts`.
 */
export const USE_THREADS = 'use_threads';
/**
 * The dot on a contact's picture that says whether they are online -- in
 * the chat list, the pickers and a room's member list: `1` (the default)
 * draws it, `0` leaves the pictures bare (the user, 2026-10-12: "status
 * circles in roster should be optional and can be disabled in Appearance").
 * Our own account's dot is the connection's, and stays.
 */
export const STATUS_DOTS = 'status_dots';
/**
 * The network's mark on the picture of a contact who lives on another
 * network through a gateway -- Telegram's plane, Matrix's bracketed m --
 * at its top left, opposite the presence dot (state/network-badge.ts; the
 * user, 2026-10-25: "option, enabled by default. nearby status circle in
 * settings"): `1` (the default) draws it, `0` leaves the pictures bare.
 */
export const NETWORK_BADGES = 'network_badges';
/**
 * The chat list's order and what it shows, from the sort button beside the
 * search field (chat-list.ts; the user, 2026-10-12: "Sort by activity; Sort
 * by name; delimeter; Show dialogs; Show MUCs; delimeter; Show offline"):
 * `activity` or `name`; and `1`/`0` for one-to-one chats, rooms, and
 * contacts who are offline. Kept like the other preferences.
 */
export const CHATLIST_SORT = 'chatlist_sort';
export const CHATLIST_DIALOGS = 'chatlist_show_dialogs';
export const CHATLIST_ROOMS = 'chatlist_show_rooms';
export const CHATLIST_OFFLINE = 'chatlist_show_offline';
/**
 * Settings, Notifications (state/notifications.ts; the user, 2026-10-12:
 * "Notifications - they should contain also Sound (i.e. for Linux macOS
 * etc) ... also Notification throttling - if we got 10 messages within 30
 * seconds we should get only 1 notification if Throttling is set to 30
 * seconds. By default throttling is off."): `1` (the default) plays the
 * app's soft sound with each notice the desktop app shows, `0` keeps them
 * quiet; and the throttle's window in seconds, `0` (the default) for none.
 */
export const NOTIFY_SOUND = 'notify_sound';
/**
 * Which of the built-in sounds a notice plays (state/notifications.ts's
 * NOTICE_SOUNDS; #40, bmt: "a list of built-in sounds to choose from, with
 * a preview button"): the rising pair by default; a name not on the list
 * plays that too.
 */
export const NOTIFY_SOUND_NAME = 'notify_sound_name';
export const NOTIFY_THROTTLE = 'notify_throttle';
/** The throttle's windows on offer, in seconds; 0 is Off. */
export const NOTIFY_THROTTLE_CHOICES: readonly number[] = [0, 10, 30, 60, 300];
/**
 * What Enter does in the composer, as anotherim-tui's `enter_mode` does:
 * `2` (the default on every platform, the user, 2026-10-26: "please make
 * the default behaviour of enter - is to emit newline") only ever adds a
 * line, the Send button and Ctrl+Enter (Cmd+Enter) sending; `1` (the
 * default from 2026-10-21 until then) adds a line, and a second Enter
 * straight after takes that line back off and sends; `0` sends at once,
 * Shift+Enter adding the line. A choice once made is kept as stored. Read
 * by the chat view and the thread pane, which hand it to their composer.
 */
export const ENTER_MODE = 'enter_mode';
export const LOG_TO_FILE = 'log_to_file';
export const LOG_LEVEL = 'log_level';
export const LOG_NATIVE = 'log_native';

/** tacky's own defaults, in force until a stored value replaces them. */
export const DEFAULTS: Readonly<Record<string, string>> = {
    [AUTOFETCH]: 'contacts',
    [AUTOFETCH_MAX]: '5242880',
    [AUTOFETCH_FOREIGN]: '0',
    [AUTOFETCH_STICKERS]: 'everyone',
    [MESSAGES_FROM_STRANGERS]: '0',
    [KEEP_DECRYPTED]: '0',
    [PRESERVE_HISTORY]: '1',
    [LINK_PREVIEWS]: 'sender',
    [FILE_TRANSFER_P2P]: '0',
    [CHAT_AVATARS]: '1',
    [SHOW_STICKERS]: '1',
    [MESSAGE_STYLING]: '1',
    [SENT_FILES_CAP]: SENT_FILES_CAP_DEFAULT,
    [DETAILS_PANE]: 'modal',
    [ROOM_MEMBERS]: '1',
    [USE_THREADS]: '0',
    [STATUS_DOTS]: '1',
    [NETWORK_BADGES]: '1',
    [CHATLIST_SORT]: 'activity',
    [CHATLIST_DIALOGS]: '1',
    [CHATLIST_ROOMS]: '1',
    [CHATLIST_OFFLINE]: '1',
    [NOTIFY_SOUND]: '1',
    [NOTIFY_SOUND_NAME]: 'rising-pair',
    [NOTIFY_THROTTLE]: '0',
    [ENTER_MODE]: '2',
    [LOG_TO_FILE]: '0',
    [LOG_LEVEL]: 'warning',
    [LOG_NATIVE]: '0',
};

const KEYS = Object.keys(DEFAULTS);

/**
 * What Preferences shows beyond the settings themselves -- where the log
 * goes, whether this backend has native loggers at all -- and the log wiring
 * `AppController` does: the
 * three log switches are pushed to the backend when the store opens and
 * again whenever one changes.
 *
 * A level given on the command line (here: `?log=` in the URL, see
 * `main.ts`) wins over the stored one, as `--debug-level` does in Qt.
 */
export class Preferences extends Observable {
    #store: Store;
    #logPath = '';
    /** null until asked; false where `log get_native_level` errors (no native loggers). */
    #nativeLogs: boolean | null = null;
    #levelFromUrl: boolean;
    #loaded = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#levelFromUrl = typeof location !== 'undefined' && new URLSearchParams(location.search).has('log');
        store.settings.subscribe((key) => {
            // The first read is `refresh`'s to push, once, after all three.
            if (!this.#loaded) return;
            if (key === LOG_TO_FILE) this.#applyLogToFile();
            else if (key === LOG_LEVEL) this.#applyLogLevel();
            else if (key === LOG_NATIVE) this.#applyLogNative();
            if (KEYS.includes(key)) this.changed();
        });
    }

    /** A setting's value, or tacky's default for one never written. */
    get(key: string): string {
        return this.#store.settings.get(key, DEFAULTS[key] ?? '');
    }

    set(key: string, value: string): void {
        this.#store.settings.set(key, value);
    }

    /** The file the log is written to, or "" when it goes to stderr only. */
    get logPath(): string {
        return this.#logPath;
    }

    get nativeLogs(): boolean | null {
        return this.#nativeLogs;
    }

    /** Read everything and push the log switches: what the store-open hook runs. */
    async refresh(): Promise<void> {
        const { api, settings } = this.#store;
        await settings.load(KEYS);
        this.#loaded = true;
        this.#applyLogToFile();
        this.#applyLogLevel();
        this.#applyLogNative();
        this.changed();
        api.logGetNativeLevel().then(
            () => {
                this.#nativeLogs = true;
                this.changed();
            },
            () => {
                this.#nativeLogs = false;
                this.changed();
            },
        );
    }

    #applyLogToFile(): void {
        const { api } = this.#store;
        api.logSetEnabled(this.get(LOG_TO_FILE) !== '0');
        // Read back rather than worked out here: the backend picks the path.
        api.logGetFile().then(
            (path) => {
                const next = typeof path === 'string' ? path : '';
                if (next === this.#logPath) return;
                this.#logPath = next;
                this.changed();
            },
            () => undefined,
        );
    }

    #applyLogLevel(): void {
        if (this.#levelFromUrl) return;
        this.#store.api.logSetLevel(this.get(LOG_LEVEL));
    }

    /** A switch, and the native loggers take a level: `debug` is what on means. */
    #applyLogNative(): void {
        this.#store.api.logSetNativeLevel(this.get(LOG_NATIVE) !== '0' ? 'debug' : 'none');
    }
}

/** What Enter does in the composer (ENTER_MODE): `0` sends, `1` twice sends, `2` adds a line; anything else is the default. */
export function enterMode(store: Store | undefined | null): '0' | '1' | '2' {
    const v = store ? store.settings.get(ENTER_MODE, DEFAULTS[ENTER_MODE]!) : DEFAULTS[ENTER_MODE]!;
    return v === '0' || v === '1' ? v : '2';
}

/** Whether Enter in the composer only adds a line until it is pressed twice (ENTER_MODE `1`). */
export function doubleEnter(store: Store | undefined | null): boolean {
    return enterMode(store) === '1';
}

/** Whether Enter in the composer always adds a line, Ctrl+Enter sending (ENTER_MODE `2`). */
export function newlineEnter(store: Store | undefined | null): boolean {
    return enterMode(store) === '2';
}

/** Whether contacts' pictures wear their presence dot (STATUS_DOTS). */
export function showStatusDots(store: Store | undefined | null): boolean {
    return !store || store.settings.get(STATUS_DOTS, DEFAULTS[STATUS_DOTS]!) !== '0';
}

/** Whether the pictures of contacts on another network wear its mark (NETWORK_BADGES). */
export function showNetworkBadges(store: Store | undefined | null): boolean {
    return !store || store.settings.get(NETWORK_BADGES, DEFAULTS[NETWORK_BADGES]!) !== '0';
}

export function preferences(store: Store): Preferences {
    return store.feature('preferences', (s) => new Preferences(s));
}
