import type { Store } from './store.js';
import { Observable } from './observable.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { dailyLogPath, logChoice, msToMidnight, pruneLogs } from './log-days.js';
import { REACTION_EXTRAS } from './emoji-recents.js';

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
 * Stickers' own auto-download: `contacts` (the default, as for images) or
 * `never`; there is no choice that takes strangers' stickers.
 * A stored `everyone` or `anyone` (an older build's, or libtacky's
 * permissive value) reads as `contacts` and is written back so
 * (`attachments.ts` at start). libtacky's `http download -sticker` judges
 * it, and keeps such a fetch https only, under 512 KiB and off the user's
 * own network.
 */
export const AUTOFETCH_STICKERS = 'attachment_autofetch_stickers';
/**
 * Conversations' Wi-Fi rule: `1` lets the auto-downloads above happen on a metered (mobile)
 * connection too; `0` (the default) holds every one of them there until a
 * tap. Only the Android app is ever metered (`state/metered.ts`). The
 * page's own setting, read by `attachments.ts`.
 */
export const AUTOFETCH_METERED = 'attachment_autofetch_metered';
/**
 * MEDIA.md §0.2, Settings' "Attachments encryption" read inverted (on is
 * `0`; the key stays for the stores that have it):
 * `1` keeps an encrypted file decrypted on disk -- in Tacky's
 * store, and here in the browser's cache -- once it is downloaded; `0` (the
 * default) keeps it as ciphertext and decrypts it in memory on every use.
 * Read by `attachments.ts` too.
 */
export const KEEP_DECRYPTED = 'keep_attachments_decrypted';
/**
 * Database encryption turned off by the person, after a confirmation,
 * which turns attachment encryption off too: `1` while the store is plaintext by that
 * choice, so no start encrypts it again (state/storage.ts `autoEncrypt`),
 * `keep_attachments_decrypted` stays `1` and the Attachments encryption
 * switch is off and disabled. Written before the decrypt runs and back to
 * `0` when it fails or the store is encrypted again.
 */
export const STORE_PLAIN = 'store_plain';
/**
 * `1` while attachment encryption is held off because the store is
 * plaintext (a file's decryption key would sit in the plain database),
 * whatever made it so: the person's choice, no key store
 * answering, the browser build. state/storage.ts sets it with
 * `keep_attachments_decrypted` `1`, and once the store is encrypted again
 * puts attachment encryption back to its default, on, and this to `0`; a
 * choice made on an encrypted store is never touched.
 */
export const ATTACHMENTS_HELD = 'attachments_held_plain';
/**
 * libtacky's master switch of kept history, on by default. `1` or unset:
 * no message is ever deleted -- each edit
 * and a retraction keep what the message said (`message revisions`, the
 * menu's "Edit history"), and clearing a chat archives it. `0`: an edit
 * replaces the text, a retraction keeps nothing (its downloaded files go),
 * and turning it off erases what was kept on this device.
 */
export const PRESERVE_HISTORY = 'preserve_history';

/**
 * Link previews (XEP-0511): libtacky's installation setting `link_previews`.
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

/**
 * Settings' one Link previews switch: on unless `never`, so a stored `sender` (the old Show
 * received) stays on; the switch writes only `always` or `never`.
 */
export function linkPreviewsOn(settings: { get(key: string, dflt?: string): string } | undefined | null): boolean {
    return linkPreviewMode(settings) !== 'never';
}

/** Whether tacky keeps history (`preserve_history`, on unless `0`). */
export function preservesHistory(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(PRESERVE_HISTORY, '1') !== '0';
}
/**
 * JINGLE-FT.md: `1` sends a file straight to a contact's device in a
 * one-to-one chat where both ends can; anything else (the default, HTTP
 * upload) uploads it, and libtacky goes direct only
 * where the server takes no upload of the file. `0` also keeps libtacky
 * from listening for a direct SOCKS5 connection.
 */
export const FILE_TRANSFER_P2P = 'file_transfer_p2p';
/**
 * libtacky's `file_direct_fallback`: on (unset or `1`, the default) a
 * file whose upload failed goes straight to the contact's device where it
 * can; `0` fails the row and the page asks (`state/upload-fallback.ts`).
 */
export const FILE_DIRECT_FALLBACK = 'file_direct_fallback';
/**
 * "Always encrypt files before sending" (the key libtacky's
 * `file_never_plain` was, read by the app alone since libtacky 1.4.0): on
 * (unset or `1`, the default) a file, an album, a voice or video message
 * going into a chat whose message goes in the clear is asked first ("Send
 * these files unencrypted?", state/plain-room-files.ts; a forward of an
 * encrypted file likewise, state/forward.ts); `0` sends it unasked. Either
 * way such a file goes up in the clear (https, XEP-0066 OOB), never as an
 * `aesgcm://` link whose key would ride in the clear beside it; a file in
 * an end-to-end encrypted chat goes up encrypted inside its message.
 */
export const FILE_NEVER_PLAIN = 'file_never_plain';

/**
 * "Clean photo metadata" (the app's own; unset is on): a picture sent as a
 * photo goes without the place, time, camera and author written in it
 * (state/photo-out.ts, issue #308); `0` sends it byte for byte.
 */
export const CLEAN_PHOTO_METADATA = 'clean_photo_metadata';

/** Whether photos are cleaned before they go (unset is on, and so is not read yet). */
export function cleansPhotos(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(CLEAN_PHOTO_METADATA, '1') !== '0';
}

/** Whether a failed upload goes direct by itself (unset is on). */
export function directFallback(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(FILE_DIRECT_FALLBACK, '1') !== '0';
}

/**
 * The retired raw setting `confirm_plain_send` (0.10.0 betas: whether such
 * a send was asked first), folded into FILE_NEVER_PLAIN
 * (`migrateConfirmPlainSend`).
 */
export const CONFIRM_PLAIN_SEND = 'confirm_plain_send';

/** Whether a file going out in the clear is asked first (unset is on). */
export function neverPlainFiles(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(FILE_NEVER_PLAIN, '1') !== '0';
}

/**
 * A stored `confirm_plain_send` moved into FILE_NEVER_PLAIN, once, and
 * cleared: `1` keeps the question on, `0` (the person turned it off) turns
 * it off. Unset leaves FILE_NEVER_PLAIN as it was.
 */
export function migrateConfirmPlainSend(store: Store): void {
    const { settings } = store;
    const old = settings.get(CONFIRM_PLAIN_SEND);
    if (old === '') return;
    settings.set(FILE_NEVER_PLAIN, old === '0' ? '0' : '1');
    settings.set(CONFIRM_PLAIN_SEND, '');
}
/**
 * The retired "Avatars beside messages" switch: read once, so a store that
 * had it off gets "Show profile styles" off (`migrateProfileStyles`).
 */
export const CHAT_AVATARS = 'chat_avatars';
/**
 * "Show profile styles" (on by default): `0` ignores other people's
 * decorative PEP -- their pictures (XEP-0084, vCard XEP-0153/0398), covers,
 * profile styles, moods, activities and tunes. libtacky, which reads the
 * same installation setting, stops subscribing to them (+notify) and
 * fetching them; the page draws initials and colour circles. Our own are
 * kept and published as before; nothing functional (keys, bookmarks, MDS,
 * sync, push, nick) is touched.
 */
export const PROFILE_STYLES = 'profile_styles';

/** Whether others' profile styles are shown (unset is on). */
export function showsProfileStyles(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(PROFILE_STYLES, '1') !== '0';
}

/** Whether `jid`'s decorative profile is shown to `acc`: anyone's while the switch is on (or with no settings to read), else our own alone. */
export function showsDecorOf(settings: { get(key: string, dflt?: string): string } | null | undefined, acc: string, jid: string): boolean {
    if (!settings || showsProfileStyles(settings)) return true;
    const bare = jid.split(/[/?]/)[0]!.toLowerCase();
    return !!bare && bare === acc.toLowerCase();
}
/**
 * "GIF autoplay" (off by default, for the battery): `1` plays
 * a GIF in the chat and the Media
 * sheet's grid by itself while it is on screen; `0` (the default) holds its
 * first frame until a tap (views/gif-player.ts). prefers-reduced-motion
 * reads as `0`. Videos never play by themselves, stickers stay still, the
 * viewer always plays a GIF.
 */
export const GIF_AUTOPLAY = 'gif_autoplay';

/** Whether GIFs play by themselves (GIF_AUTOPLAY, off unless `1`). */
export function gifAutoplay(settings: { get(key: string, dflt?: string): string } | undefined | null): boolean {
    return settings ? settings.get(GIF_AUTOPLAY, '0') === '1' : false;
}
/** XEP-0393: draw the `styled` tree tacky sends, or the body as written. */
export const MESSAGE_STYLING = 'message_styling';
/**
 * The bound on the copies of sent files the shell keeps (`state/outbox.ts`):
 * bytes, `512 MiB` by default, `0` for no bound (Settings' "Cache limit",
 * Unlimited). Oldest copies go first once the folder is
 * over it; a copy whose upload has not succeeded never does.
 */
export const SENT_FILES_CAP = 'sent_files_cap_bytes';
export const SENT_FILES_CAP_DEFAULT = String(512 * 1024 * 1024);
/**
 * Where the dialogs that can sit beside the chat go (state/dialogs.ts):
 * `auto` (the default) puts the
 * conversation's details, a room's members and the console beside the chat
 * wherever they fit, and the other companions --
 * contacts, calls, media, service discovery and the like -- on a window
 * 1100 px wide or more with room for them; `modal`
 * ("Popups") keeps every dialog over the window; `attached` ("Beside the
 * chat") puts every companion beside the chat wherever it fits. A phone's
 * window has one pane and takes the popups whatever it says; the Android
 * app has no row for it and is always Auto.
 */
export const DIALOG_MODE = 'dialog_mode';
/**
 * A room's members beside the chat: `1` (the default) opens a room on a wide window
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
 * With threads drawn apart: `1` opens a thread in the pane by itself when a
 * live reply lands in it in the chat on screen and the thread is rooted at
 * our own message (someone answers us), unless the pane is already up;
 * `0` (the default) never opens one by itself (state/threads.ts).
 */
export const THREAD_AUTO_OPEN = 'thread_auto_open';
/**
 * The dot on a contact's picture that says whether they are online -- in
 * the chat list, the pickers and a room's member list: `1` (the default)
 * draws it, `0` leaves the pictures bare.
 * Our own account's dot is the connection's, and stays.
 */
export const STATUS_DOTS = 'status_dots';
/**
 * The mark of a gateway contact's network on their picture's top left
 * (state/network-badge.ts): `1` (the default) draws it, `0` leaves it out.
 * Its own switch beside the dots'; a store from when STATUS_DOTS went for
 * both, with the dots off, gets the badges off too (`migrateNetworkBadges`).
 */
export const NETWORK_BADGES = 'network_badges';
/**
 * A contact's local time in their 1:1 chat while it is night there
 * (views/local-time-hint.ts): `0` (the default) keeps it in Contact info
 * only, `1` shows the quiet line above the composer too.
 */
export const CONTACT_TIME_IN_CHAT = 'contact_time_in_chat';
/**
 * Settings, Chats' "Send while offline": `0` (the default) draws the composer's sends inactive
 * while the chat's account is enabled but not connected, and a press asks
 * first (state/offline-send.ts); `1` sends as ever, libtacky's outbox
 * holding the message until the account is back. The confirm's "Don't ask
 * again" writes `1`. Kept on this device, like the other chat switches.
 */
export const SEND_OFFLINE = 'send_offline';
/**
 * Settings, Behaviour's "Legacy mentions in MUC": libtacky's
 * `muc_legacy_mentions`. Unset or `0` (the default): only an explicit
 * mention (XEP-0372 / XEP-0513) or a reply to us counts as one in a room;
 * `1`: our nick written anywhere in the text counts too, never inside a
 * link or a code span (libtacky#55, the user's ruling of 2026-11-28).
 */
export const MUC_LEGACY_MENTIONS = 'muc_legacy_mentions';
/**
 * The chat list's order, `activity` or `name`, from the account menu's
 * "Sort by name" check. Kept like the other preferences. What the list
 * shows -- one-to-one chats, rooms, offline contacts -- is the tags' work
 * (state/tag-filter.ts), no switch of its own.
 */
export const CHATLIST_SORT = 'chatlist_sort';
/**
 * Settings, Notifications (state/notifications.ts): `1` (the default) plays the
 * app's soft sound with each notice the desktop app shows, `0` keeps them
 * quiet; and the throttle's window in seconds (one notice per window),
 * `0` (the default) for none.
 */
export const NOTIFY_SOUND = 'notify_sound';
/**
 * Which of the built-in sounds a notice plays (state/notifications.ts's
 * NOTICE_SOUNDS, each with a preview): the rising pair by default; a name not on the list
 * plays that too.
 */
export const NOTIFY_SOUND_NAME = 'notify_sound_name';
export const NOTIFY_THROTTLE = 'notify_throttle';
/** The throttle's windows on offer, in seconds; 0 is Off. */
export const NOTIFY_THROTTLE_CHOICES: readonly number[] = [0, 10, 30, 60, 300];
/**
 * What Enter does in the composer. The platform decides the plain key:
 * on a desktop Enter sends and Shift+Enter
 * adds a line; on a phone or a tablet (`mobileEnter`) Enter adds a line and
 * Shift+Enter, Ctrl+Enter (Cmd+Enter) or the Send button sends. One switch
 * is left over it, "Send with a double Enter": `1` here, anotherim-tui's
 * `enter_mode` 1, adds a line and a
 * second Enter straight after takes that line back off and sends, on every
 * platform. Anything else is off, so an older three-way selector's stored
 * `0` and `2` both become the platform's own way.
 * Read by the chat view and the thread pane, which hand it to their
 * composer.
 */
export const ENTER_MODE = 'enter_mode';
export const LOG_TO_FILE = 'log_to_file';
export const LOG_LEVEL = 'log_level';

/**
 * The installation setting `olm_enabled` (libtacky's Olm and Megolm;
 * `matrix_e2e_enabled` before 1.5-rc3, whose stored value libtacky takes
 * over): `1` lets libtacky publish this device's Megolm keys and speak
 * megolm/0 -- between XMPP accounts with no gateway, and with Matrix users
 * through one --; `0` leaves it off. Unset is on, and the switch says what
 * libtacky does. The app draws none of its
 * Megolm pieces while it is off (state/matrix.ts `MatrixChats.enabled`): a
 * Matrix contact is then an ordinary gateway contact with its badge.
 */
export const OLM_ENABLED = 'olm_enabled';

/** Whether Megolm (megolm/0, and Matrix's encryption through a gateway) is switched on (on unless `0`, as libtacky has it). */
export function matrixE2eEnabled(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(OLM_ENABLED, '1') !== '0';
}

/**
 * Expert settings' Experimental card, "Telegram secret chats": libtacky's
 * installation setting, `0` or `1`, unset is `1`. At `0` libtacky
 * advertises and accepts nothing of MTProto secret chats, through a
 * gateway or direct, from the moment it is written (mtproto.tcl
 * OnSetting); the app offers no secret chat of either MTProto kind then
 * (`mtprotoEnabled`), without waiting for the chat rows to be redrawn.
 */
export const MTPROTO_ENABLED = 'mtproto_enabled';

/** Whether MTProto secret chats are on in libtacky (unset is on). */
export function mtprotoEnabled(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(MTPROTO_ENABLED, '1') !== '0';
}

/**
 * "OTR secret chats" beside it: libtacky's installation setting, `0` or `1`,
 * unset is `1`. At `0` libtacky neither announces OTR nor reads it, and live
 * sessions end as it is written (otr.tcl OnSetting).
 */
export const OTR_ENABLED = 'otr_enabled';

/** Whether OTR secret chats are on in libtacky (unset is on). */
export function otrEnabled(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(OTR_ENABLED, '1') !== '0';
}

/**
 * Privacy's "Keep metadata for legacy clients" (libtacky's
 * installation setting, `1` or `0`; unset is `0`): on, a file sent with OMEMO also carries its
 * name and type where a device with only the old OMEMO (0.3) reads them,
 * which its server can read too; off, files reach such a device unnamed.
 */
export const LEGACY_FILE_METADATA = 'legacy_file_metadata';

/** Whether file names and types go to old-OMEMO devices (unset is off, as libtacky reads it). */
export function legacyFileMetadata(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(LEGACY_FILE_METADATA, '0') === '1';
}

/**
 * Expert settings' Experimental card, "Room notifications while the app is closed": `1` or
 * `0`, unset is on. On, a room joined on a service
 * that speaks MUC/Sub is followed too (subscribed), so its messages reach
 * the push while the app is closed, and leaving it ends that; off, only the
 * user's own Follow and Unfollow do (state/room-follow.ts).
 */
export const FOLLOW_ROOMS = 'mucsub_auto';

/** tacky's own defaults, in force until a stored value replaces them. */
export const DEFAULTS: Readonly<Record<string, string>> = {
    [AUTOFETCH]: 'contacts',
    [AUTOFETCH_MAX]: '5242880',
    [AUTOFETCH_FOREIGN]: '0',
    [AUTOFETCH_STICKERS]: 'contacts',
    [AUTOFETCH_METERED]: '0',
    [KEEP_DECRYPTED]: '0',
    [STORE_PLAIN]: '0',
    [ATTACHMENTS_HELD]: '0',
    [PRESERVE_HISTORY]: '1',
    [LINK_PREVIEWS]: 'sender',
    [FILE_TRANSFER_P2P]: '0',
    [FILE_DIRECT_FALLBACK]: '1',
    [FILE_NEVER_PLAIN]: '1',
    [CLEAN_PHOTO_METADATA]: '1',
    [PROFILE_STYLES]: '1',
    [GIF_AUTOPLAY]: '0',
    [MESSAGE_STYLING]: '1',
    [SENT_FILES_CAP]: SENT_FILES_CAP_DEFAULT,
    [DIALOG_MODE]: 'auto',
    [ROOM_MEMBERS]: '1',
    [USE_THREADS]: '0',
    [THREAD_AUTO_OPEN]: '0',
    [STATUS_DOTS]: '1',
    [NETWORK_BADGES]: '1',
    [CONTACT_TIME_IN_CHAT]: '0',
    [SEND_OFFLINE]: '0',
    [MUC_LEGACY_MENTIONS]: '0',
    [CHATLIST_SORT]: 'activity',
    [NOTIFY_SOUND]: '1',
    [NOTIFY_SOUND_NAME]: 'rising-pair',
    [NOTIFY_THROTTLE]: '0',
    [ENTER_MODE]: '0',
    [LOG_TO_FILE]: '0',
    [LOG_LEVEL]: 'warning',
    [OLM_ENABLED]: '1',
    [MTPROTO_ENABLED]: '1',
    [OTR_ENABLED]: '1',
    [LEGACY_FILE_METADATA]: '0',
    [FOLLOW_ROOMS]: '1',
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
 * `main.ts`) wins over the stored one, as `--debug-level` does in Qt. So
 * do the desktop shell's `--debug-level` / `--debug-file` and their
 * `ANOTHERIM_DEBUG_LEVEL` / `ANOTHERIM_DEBUG_FILE` (`debugGiven`): the
 * stored switch is not pushed over them for the run, until the person
 * changes it in Settings (else the stored `log_to_file` off would send
 * the `--debug-file` log back to stderr after a few lines).
 */
export class Preferences extends Observable {
    #store: Store;
    #logPath = '';
    #levelFromUrl: boolean;
    /** What the start gave, asked of the shell once (`debugGiven`); a switch changed here since drops out. */
    #given: Promise<DebugGiven>;
    #startGave: DebugGiven = { level: false, file: false };
    /** The backend's level while the start's is in force, for Settings to show. */
    #givenLevel = '';
    #loaded = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#levelFromUrl = typeof location !== 'undefined' && new URLSearchParams(location.search).has('log');
        this.#given = debugGiven().then((g) => (this.#startGave = g));
        store.settings.subscribe((key) => {
            // The first read is `refresh`'s to push, once, after all three.
            if (!this.#loaded) return;
            if (key === LOG_TO_FILE) {
                this.#applyLogToFile();
                this.#levelFollows();
            } else if (key === LOG_LEVEL) {
                this.#applyLogLevel();
                this.#applyLogNative();
            }
            if (KEYS.includes(key)) this.changed();
        });
    }

    /** A setting's value, or tacky's default for one never written. */
    get(key: string): string {
        return this.#store.settings.get(key, DEFAULTS[key] ?? '');
    }

    set(key: string, value: string): void {
        // The person's word in Settings wins over the start's from now on,
        // pushed even when it is the value already stored.
        const level = key === LOG_LEVEL && this.#startGave.level;
        const file = key === LOG_TO_FILE && this.#startGave.file;
        if (level) this.#startGave = { ...this.#startGave, level: false };
        if (file) this.#startGave = { ...this.#startGave, file: false };
        this.#store.settings.set(key, value);
        if (!this.#loaded) return;
        if (level) {
            this.#applyLogLevel();
            this.#applyLogNative();
        }
        if (file) {
            this.#applyLogToFile();
            this.#levelFollows();
        }
    }

    /** Whether the log is written to a file: the start's `--debug-file`, else the stored switch. */
    get logToFile(): boolean {
        return this.#startGave.file || this.get(LOG_TO_FILE) !== '0';
    }

    /** Whether anybody gets to read the log: a browser's console always does, the apps' log only while its file is written. */
    get #logRead(): boolean {
        return !TauriTransport.available() || this.logToFile;
    }

    /** The log level to show: the start's (as the backend says it) while it holds, else the stored one, in force while the log is read. */
    get logLevel(): string {
        return this.#startGave.level && this.#givenLevel ? this.#givenLevel : this.get(LOG_LEVEL);
    }

    /** The file the log is written to, or "" when it goes to stderr only. */
    get logPath(): string {
        return this.#logPath;
    }

    /** Read everything and push the log switches: what the store-open hook runs. */
    async refresh(): Promise<void> {
        const { settings } = this.#store;
        // The reaction bar's extras are drawn with a menu, which waits for nothing.
        await settings.load([...KEYS, REACTION_EXTRAS, CHAT_AVATARS, CONFIRM_PLAIN_SEND]);
        migrateNetworkBadges(this.#store);
        migrateConfirmPlainSend(this.#store);
        // The side panel's setting is gone (2026-12-14): a stored pick is dropped, custom CSS decides (--side-panel).
        if (settings.get(DIALOG_MODE)) settings.set(DIALOG_MODE, '');
        migrateProfileStyles(this.#store);
        await this.#given;
        this.#loaded = true;
        this.#applyLogToFile();
        this.#applyLogLevel();
        this.#applyLogNative();
        this.changed();
    }

    #dayTimer: ReturnType<typeof setTimeout> | undefined;

    /**
     * The switch pushed, then the file read back (the backend picks the
     * folder). In the desktop and Android apps a file switched on here is a
     * day's (state/log-days.ts): today's named beside the backend's own,
     * the days past the kept ones removed, and the next one taken at midnight.
     */
    #applyLogToFile(): void {
        const { api } = this.#store;
        const on = this.get(LOG_TO_FILE) !== '0';
        clearTimeout(this.#dayTimer);
        this.#dayTimer = undefined;
        if (!this.#startGave.file) api.logSetEnabled(on);
        const daily = !this.#startGave.file && on && TauriTransport.available();
        this.#tellShell();
        const read = () =>
            api.logGetFile().then(
                (path) => {
                    const next = typeof path === 'string' ? path : '';
                    if (next === this.#logPath) return;
                    this.#logPath = next;
                    this.changed();
                },
                () => undefined,
            );
        if (!daily) {
            void read();
            return;
        }
        api.logGetFile().then(
            (base) => {
                if (typeof base !== 'string' || !base) return read();
                const today = dailyLogPath(base);
                if (base !== today) api.logSetFile(today);
                void pruneLogs(today);
                this.#dayTimer = setTimeout(() => this.#applyLogToFile(), msToMidnight());
                return read();
            },
            () => undefined,
        );
    }

    #applyLogLevel(): void {
        if (this.#levelFromUrl) return;
        if (this.#startGave.level) {
            this.#store.api.logGetLevel().then(
                (level) => {
                    if (typeof level !== 'string' || level === this.#givenLevel) return;
                    this.#givenLevel = level;
                    this.changed();
                },
                () => undefined,
            );
            return;
        }
        // Debug costs libtacky time for every message, read by somebody or not: the choice waits until the log is written again.
        this.#store.api.logSetLevel(this.#logRead ? this.get(LOG_LEVEL) : 'warning');
        this.#tellShell();
    }

    /** The file was switched on or off: the level goes with it, unless it is the start's. */
    #levelFollows(): void {
        if (!TauriTransport.available() || this.#startGave.level) return;
        this.#applyLogLevel();
        this.#applyLogNative();
    }

    /** The shell told the day's file choice and the level, for the starts with no page (log-days.ts `logChoice`). */
    #tellShell(): void {
        if (this.#startGave.file || !TauriTransport.available()) return;
        void logChoice(this.get(LOG_TO_FILE) !== '0', this.get(LOG_LEVEL));
    }

    /**
     * The native loggers (WebRTC's internals) follow the log level: on at
     * Debug and Verbose, which are what a call that will not connect is
     * reproduced with, off otherwise. No switch of their own (the user,
     * 2026-11-29: "log level debug is enough"); the old `log_native` is no
     * longer read. Quiet while the log is not written, but for a level the start gave.
     */
    #applyLogNative(): void {
        const level = this.#startGave.level || this.#logRead ? this.logLevel : 'warning';
        this.#store.api.logSetNativeLevel(level === 'debug' || level === 'verbose' ? 'debug' : 'none');
    }
}

/** Which of the log's switches the start gave the backend (the desktop shell's `debug_given`). */
export interface DebugGiven {
    level: boolean;
    file: boolean;
}

/**
 * Whether the desktop shell started the backend with `--debug-level` or
 * `--debug-file` (on its command line or from `ANOTHERIM_DEBUG_LEVEL` /
 * `ANOTHERIM_DEBUG_FILE`): neither in a browser, or from a shell too old to say.
 */
export async function debugGiven(): Promise<DebugGiven> {
    const none = { level: false, file: false };
    if (!TauriTransport.available()) return none;
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        const g = await invoke<Partial<DebugGiven> | null>('debug_given');
        return { level: g?.level === true, file: g?.file === true };
    } catch {
        return none;
    }
}

/**
 * "Avatars beside messages" (`chat_avatars`) gave way to "Show profile
 * styles" (`profile_styles`, 2026-12-14): a store that had the pictures
 * off gets the profile styles off, the old key emptied so it runs once.
 * Runs once the settings are loaded, as `migrateNetworkBadges` does.
 */
export function migrateProfileStyles(store: Store): void {
    const { settings } = store;
    if (settings.get(CHAT_AVATARS) !== '0') return;
    if (!settings.get(PROFILE_STYLES)) settings.set(PROFILE_STYLES, '0');
    settings.set(CHAT_AVATARS, '');
}

/**
 * The badges' own switch, split off the dots': STATUS_DOTS used to go for
 * both, so a store with the dots off and no
 * NETWORK_BADGES written gets the badges off as well. Runs once the settings are loaded. The dots' switch in
 * Settings writes NETWORK_BADGES first while it is unwritten, so turning
 * the dots off after the split never reads as a store from before it.
 */
export function migrateNetworkBadges(store: Store): void {
    const { settings } = store;
    if (settings.get(NETWORK_BADGES) || showStatusDots(store)) return;
    settings.set(NETWORK_BADGES, '0');
}

/** Whether Enter in the composer only adds a line until it is pressed twice (ENTER_MODE `1`, "Send with a double Enter"). */
export function doubleEnter(store: Store | undefined | null): boolean {
    const v = store ? store.settings.get(ENTER_MODE, DEFAULTS[ENTER_MODE]!) : DEFAULTS[ENTER_MODE]!;
    return v === '1';
}

/**
 * Whether Enter in the composer adds a line, Shift+Enter or Ctrl+Enter
 * sending: the phone's and the tablet's way (`mobileEnter`), unless the
 * double Enter is on.
 */
export function newlineEnter(store: Store | undefined | null): boolean {
    return !doubleEnter(store) && mobileEnter();
}

/**
 * Whether the page runs on a phone or a tablet, where Enter adds a line:
 * the Android app and the iOS one (their webviews say so in the user
 * agent), and a mobile browser. An iPad asks for the desktop site and
 * says Macintosh, so a Mac with a touch screen of several points is one
 * too. Read from the agent, not from the width or the pointer: a narrow
 * desktop window still sends on Enter.
 */
export function mobileEnter(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> | undefined = globalThis.navigator): boolean {
    if (!nav) return false;
    const ua = nav.userAgent || '';
    if (/Android|iPhone|iPad|iPod|Mobile/.test(ua)) return true;
    return /Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1;
}

/** Whether the composer sends while its account is not connected without asking (SEND_OFFLINE, off unless `1`). */
export function sendWhileOffline(store: Store | undefined | null): boolean {
    return !!store && store.settings.get(SEND_OFFLINE, DEFAULTS[SEND_OFFLINE]!) === '1';
}

/** Whether contacts' pictures wear their presence dot (STATUS_DOTS). */
/** Whether a 1:1 chat shows the contact's time at night (CONTACT_TIME_IN_CHAT, off unless `1`). */
export function showContactTimeInChat(store: Store | undefined | null): boolean {
    return !!store && store.settings.get(CONTACT_TIME_IN_CHAT, DEFAULTS[CONTACT_TIME_IN_CHAT]!) === '1';
}

export function showStatusDots(store: Store | undefined | null): boolean {
    return !store || store.settings.get(STATUS_DOTS, DEFAULTS[STATUS_DOTS]!) !== '0';
}


export function preferences(store: Store): Preferences {
    return store.feature('preferences', (s) => new Preferences(s));
}

/** Whether the pictures of contacts on another network wear its mark, the network badge at the top left (NETWORK_BADGES). */
export function showNetworkBadges(store: Store | undefined | null): boolean {
    return !store || store.settings.get(NETWORK_BADGES, DEFAULTS[NETWORK_BADGES]!) !== '0';
}
