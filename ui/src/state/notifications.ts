import { workspaces } from './workspaces.js';
import type { Store } from './store.js';
import { mutes } from './mute.js';
import { useSharedPinNotices } from './pin-lines.js';
import { isNotice, keyChangedWords, meLocalName, noticeWords, roomOf, sameChat, spoilerWord, unreadableWords, type ChatEntry, type Message } from '../protocol/model.js';
import { mediaOver } from './chat-screen.js';
import { callTag, noticeJid, noticeKey, senderlessKeys } from '../push/notice.js';
import { noticeWho, whoIs } from '../push/who.js';
import type { AndroidShell } from './android-shell.js';
import { androidCallbacks } from './android-shell.js';
import { noticeContext } from './notice-context.js';
import { DEFAULTS, NOTIFY_SOUND, NOTIFY_SOUND_NAME, NOTIFY_THROTTLE } from './preferences.js';
import { formatLocale, t, tn } from '../i18n/index.js';
import { onAccountRemoved } from './per-account.js';
import { addressText, chatTitle, plainName, titleWithAddress } from './stranger-name.js';
import { gatewayFor } from './gateway-chat.js';
import { bareJid as bareOf, isMtprotoJid, mtprotoPeerOfJid } from './secret-chat.js';
import { drafts } from './drafts.js';
import { webxdc } from './webxdc.js';
import { appName } from './webxdc-cards.js';
import { errorText } from './observable.js';
import { orAfter } from './or-after.js';
import { windowAttention, type WindowAttention } from './window-attention.js';
import { bookmarks } from './bookmarks.js';
import { wireStr } from '../protocol/coerce.js';
import { keyOf } from '../protocol/message-key.js';
import { inform } from '../trace.js';
import { fromHidden } from './hidden-senders.js';
import type { PushTold } from './push-told.js';

/**
 * Notifications from the live session: `NotificationController.cpp`'s job.
 *
 * tacky decides what deserves an alert -- a message past the read watermark,
 * after a short delay in which a chat being read marks it read, and never
 * one for the chat the user is looking at (`chats looking`: the chat shown,
 * state/chat-screen.ts, in an active app) -- so every `notify <Notify>` is
 * shown, with the window in front too unless it is the chat on screen,
 * one notice per chat replaced as more arrive, and `message <OwnRead>` withdraws a chat's notice wherever
 * the watermark moved (here, another tab, another device). A click opens
 * that chat.
 *
 * Where it is shown is the notifier's business: the service worker's
 * `showNotification` in a browser (the only kind Android Chrome allows, and
 * the one whose click survives the tab being in the background), the
 * `Notification` constructor where there is no worker, and the desktop
 * shell's own (`src-tauri`, freedesktop notifications) in Tauri, whose
 * webview grants no notification permission of its own.
 *
 * Pushes while no page is open are `push.ts` and the service worker.
 *
 * Settings, Notifications adds two things:
 *
 * - Sound (`notify_sound`, on by default): the app's soft sound
 *   (ui/public/sounds/notification.wav, "rising pair", made by
 *   tools/sounds/make-sounds.py) with each notice the desktop app shows --
 *   only with one that is shown, so never for the chat on screen,
 *   for a muted chat or one the throttle holds back. While the window
 *   is in front, a message from someone else into the chat on screen plays
 *   the quieter message.wav ("soft pop") instead, which no notice
 *   announces -- not for a muted chat (in either way: the user is reading
 *   it), not for one that came long ago (a catch-up after a reconnect),
 *   and at most once a second. Android's
 *   notices sound as its notification channel says, so it has no player
 *   here (`sound` null), and neither has a browser, whose notices are the
 *   system's. Notification sound (`notify_sound_name`) picks which
 *   of the built-in sounds below a notice plays; the chat's pop stays.
 * - Throttling (`notify_throttle`, seconds, 0 = off, the default): after a
 *   notice, the messages of the next W seconds put up none and play
 *   nothing, whatever chat they are in; when W is over and some were held
 *   back, one summary notice says how many ("5 new messages": over the
 *   chat's name when they were all in one chat, and keyed as its notice, so
 *   reading the chat withdraws it; under "New messages" when they were in
 *   several), and starts the next W. A chat read meanwhile drops out of the
 *   count. Nothing held back, nothing more is shown.
 *
 * A message sent quietly (https://ns.another.im/silent/0; `notify <Notify>` and
 * `<Sealed>` say `silent`) is shown all the same, but quietly
 * (`Alert.silent`): no notice sound, and the notifier's quiet form -- the
 * desktop's low urgency without sound, the browser's `silent`, Android's
 * "Quiet messages" channel. Nor does it play the open chat's pop. A throttle
 * summary is quiet only when everything it holds back was.
 */

/** The clock the throttle runs on: the page's, or a test's. */
export interface NoticeClock {
    now(): number;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(timer: unknown): void;
}

const pageClock: NoticeClock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** How many incoming rows the notices keep for their words (`Notifications.#seen`). */
const SEEN_MAX = 64;

/** What a notice says of a message this device could not read: a changed key is a warning of its own. */
function noticeUnreadable(why: unknown): string {
    return wireStr(why) === 'key_changed' ? keyChangedWords() : unreadableWords();
}

/** A row's key among those kept: a room's under its bare JID, however the event named it. */
function seenKey(acc: string, jid: string, ts: number): string {
    return `${acc}\n${roomOf(jid)}\n${ts}`;
}

/** The summary's key when the messages held back were in several chats. */
export const SUMMARY_KEY = 'another.im\u001fsummary';

/** The throttle's window in ms, 0 when it is off. */
export function throttleMs(store: Pick<Store, 'settings'>): number {
    const s = Number(store.settings.get(NOTIFY_THROTTLE, DEFAULTS[NOTIFY_THROTTLE]!));
    return Number.isFinite(s) && s > 0 ? Math.floor(s) * 1000 : 0;
}

/** Whether a notice plays the sound. */
export function soundOn(store: Pick<Store, 'settings'>): boolean {
    return store.settings.get(NOTIFY_SOUND, DEFAULTS[NOTIFY_SOUND]!) !== '0';
}

let soundOffered = false;

/**
 * Whether this host plays the app's sound with a notice, so Settings offers
 * the Sound switch: the desktop app (and the mock's desktop stand-in), told
 * by boot.ts in every window; not Android, whose notification channel
 * sounds, nor a browser, whose notices are the system's.
 */
export function offerNoticeSound(on: boolean): void {
    soundOffered = on;
}

export function noticeSoundOffered(): boolean {
    return soundOffered;
}

/**
 * The notice sounds on offer, each
 * a file under ui/public/sounds made by tools/sounds/make-sounds.py; the
 * first is the default. The rising pair and the soft pop keep the files they
 * always had.
 */
export const NOTICE_SOUNDS: ReadonlyArray<{ name: string; file: string }> = [
    { name: 'rising-pair', file: 'notification.wav' },
    { name: 'soft-pop', file: 'message.wav' },
    { name: 'chime', file: 'chime.wav' },
    { name: 'bell', file: 'bell.wav' },
    { name: 'click', file: 'click.wav' },
    { name: 'drop', file: 'drop.wav' },
];

/** A notice sound's name in words, for Settings' picker. */
export function noticeSoundLabel(name: string): string {
    switch (name) {
        case 'soft-pop':
            return t('Soft pop');
        case 'chime':
            return t('Chime');
        case 'bell':
            return t('Bell');
        case 'click':
            return t('Click');
        case 'drop':
            return t('Drop');
        default:
            return t('Rising pair');
    }
}

/** A notice sound's name as chosen: the stored one if it is on offer, else the default. */
export function noticeSoundName(store: Pick<Store, 'settings'>): string {
    const name = store.settings.get(NOTIFY_SOUND_NAME, DEFAULTS[NOTIFY_SOUND_NAME]!);
    return NOTICE_SOUNDS.some((s) => s.name === name) ? name : NOTICE_SOUNDS[0]!.name;
}

/** A notice sound's file, by name; an unknown name is the default's. */
export function noticeSoundUrl(name: string): string {
    const file = (NOTICE_SOUNDS.find((s) => s.name === name) ?? NOTICE_SOUNDS[0]!).file;
    return `${import.meta.env.BASE_URL}sounds/${file}`;
}

/**
 * The desktop app's notice sound: one `<audio>` per file for the page's
 * life, played from its start each time. `url` is the file, or what reads
 * it at play time (the chosen sound, `chosenNoticeSound`), so a new choice
 * plays at the next notice. A play the engine refuses is let go quietly.
 */
export function noticeSound(url: string | (() => string) = noticeSoundUrl(NOTICE_SOUNDS[0]!.name)): () => void {
    const players = new Map<string, HTMLAudioElement>();
    return () => {
        try {
            const src = typeof url === 'string' ? url : url();
            let audio = players.get(src);
            if (!audio) players.set(src, (audio = new Audio(src)));
            audio.currentTime = 0;
            void audio.play()?.catch(() => undefined);
        } catch {
            // No audio here: the notice goes up all the same.
        }
    };
}

/** The notice sound Settings chose, read at each play. */
export function chosenNoticeSound(store: Pick<Store, 'settings'>): () => void {
    return noticeSound(() => noticeSoundUrl(noticeSoundName(store)));
}

/** The sound of a message into the chat on screen: the quieter `message.wav`, whatever the notices play. */
export function chatSound(): () => void {
    return noticeSound(`${import.meta.env.BASE_URL}sounds/message.wav`);
}

/** How old a message into the chat on screen may be and still sound: a catch-up's are older. */
export const CHAT_SOUND_FRESH_MS = 60_000;

/** The least time between two sounds for the chat on screen. */
export const CHAT_SOUND_GAP_MS = 1_000;

/** How old a `notify <Sealed>` may be and still be the page's to tell where the shell tells the rest (`sealedOutOfSight`). */
export const SEALED_FRESH_MS = 5_000;

/**
 * How much older than the newest message a chat's notice told of a read
 * elsewhere may be and still withdraw it: the two stamps may come from
 * different clocks (NoticeMarks.kt SKEW_MS). A read of an older message
 * (another device's read point landing after a newer message was told
 * here) leaves the notice (the push review of 2026-12-22, H4).
 */
export const READ_SKEW_MS = 10_000;

/** How many sealed messages' ids the page remembers as told (`notify <Sealed>` named twice). */
export const SEALED_IDS_MAX = 512;

/** A missed call this lately is news: it sounds, and its notice says no time. */
const MISSED_FRESH_MS = 5 * 60_000;
/** How long a room's notice waits for the name libtacky has of it. */
const NAME_MS = 2_000;

/** When a missed call was: the time, with the day where it was not today. */
function whenText(ms: number): string {
    const at = new Date(ms);
    const today = at.toDateString() === new Date().toDateString();
    return at.toLocaleString(formatLocale(), { hour: '2-digit', minute: '2-digit', ...(today ? {} : { day: 'numeric', month: 'short' }) });
}

export interface Alert {
    acc: string;
    jid: string;
    title: string;
    body: string;
    unread: number;
    mention: boolean;
    /** The chat's picture as a `data:` URL, when one is loaded. */
    icon?: string;
    /** In a room, the member who wrote (`body` leads with the nick); "" or absent in a 1:1. */
    sender?: string;
    /** The message alone, without the nick `body` leads with in a room. */
    text?: string;
    /**
     * A message kept sealed while the messages are locked with the device
     * (`notify <Sealed>`): `body` says how many, `unread` counts them since
     * the lock, and there is no text to show.
     */
    sealed?: boolean;
    /**
     * An app's words (`notify <Notify>` `app_id`), which no row of the chat
     * holds: any read of the chat withdraws the notice, there being no
     * message to read up to, and `at` is left out.
     */
    app?: boolean;
    /** Sent quietly (`notify <Notify>`/`<Sealed>` `silent`): shown without sound, vibration or banner. */
    silent?: boolean;
    /** News of a message told of before (`notify <Notify>` `edited`): what a push told says nothing of it. */
    edited?: boolean;
    /**
     * The message's id and archive id (`notify <Notify>`/`<Sealed>` `id`,
     * `server_id`), where libtacky names them: the Android shell matches a
     * push's summary against them, so one message is told of once
     * (PushNotices.told).
     */
    ids?: string[];
    /**
     * When the message was stamped, in ms (`notify <Notify>` `timestamp`,
     * microseconds there): the Android shell rings for a message once,
     * whether a push, a sealed notice or a notice of an earlier process
     * told of it (NoticeMarks.kt). A catch-up's `<Notify>` names no ids.
     */
    at?: number;
    /**
     * The message's id (`notify <Notify>` `message_id`, Message.id; a row
     * is named by -id alone): what a notice's Mark as
     * read reads the chat up to -- the Android
     * shell's (NoticeActions.kt) and the Mac's, which also offers Reply on
     * a notice that has one. Absent on a sealed notice, a summary
     * and a nudge.
     */
    row?: string;
    /**
     * The notice sound by name (Settings, Notification sound) for a notifier
     * whose notices carry their own sound (the Mac's); absent when
     * Settings' Sound is off or the notice is quiet.
     */
    sound?: string;
}

/** The message's stamp a `notify <Notify>` names (microseconds) as `Alert.at` in ms, or nothing. */
function stampOf(args: Record<string, unknown>): { at?: number } {
    const us = Number(args.timestamp);
    return Number.isFinite(us) && us > 0 ? { at: Math.floor(us / 1000) } : {};
}

/** The message's ids an event of `notify` names, "" ones left out. */
function idsOf(args: Record<string, unknown>): string[] {
    return [wireStr(args.id), wireStr(args.server_id)].filter((x) => x !== '');
}

/**
 * Whether the page's window is in front and has the keyboard: visible and
 * focused as the page sees it (or the focus in the app's own dialog or
 * window), and on the desktop not minimised or left as its shell says (window-attention.ts: WebKitGTK keeps a minimised window
 * "visible").
 */
export function windowFocused(
    doc: Document | undefined = globalThis.document,
    attention: Pick<WindowAttention, 'away'> & Partial<Pick<WindowAttention, 'withOwn'>> = windowAttention,
): boolean {
    if (!doc || doc.visibilityState !== 'visible' || attention.away()) return false;
    // The focus in our own Save dialog or another of our windows counts as this one's (review r12 L5).
    return doc.hasFocus() || !!attention.withOwn?.();
}

export interface Notifier {
    /** Whether notices can be shown right now (permission granted). */
    ready(): boolean;
    /**
     * `quiet`: shown without sound or vibration, where the notifier can say
     * so. A promise answers whether the app's own notice sound plays for
     * it, the desktop shell's say: on Windows no while the user is busy or
     * in Do Not Disturb, on a Mac no when the
     * notice carried its own sound (`alert.sound`), which Focus and Do Not
     * Disturb govern; none answered is yes.
     */
    show(key: string, alert: Alert, quiet?: boolean): void | Promise<boolean>;
    withdraw(key: string): void;
    /**
     * Withdraw the account's senderless push notice, where this notifier's
     * push half shows one (the worker's `acc\u001f*`, the desktop
     * connector's `acc\u001f`): the account connected, or one of its chats
     * was read. Android's shell withdraws its own (ShellNotifications).
     */
    withdrawSenderless?(acc: string): void;
    /** Withdraw every notice of the account, its pushes' too, whichever page posted it. The shells do their own. */
    withdrawAccount?(acc: string): void;
    /**
     * Whether the notifier gathers the chats' notices itself, as Android's
     * shell does (a notice per chat with its messages, and a group summary
     * counting them, ShellNotifications.kt): the throttle then does not post
     * its own "New messages" notice beside them, which would be one more
     * notice that is no chat's and that reading a chat never withdraws.
     */
    readonly grouped?: boolean;
    /**
     * Whether the shell tells `notify <Sealed>` itself while the page is out
     * of sight, as Android's does from the backend's own frame
     * (SealedNotices.kt; the page's WebView is paused in the background):
     * the page then tells only what it hears in sight and fresh, never what
     * waited for it in the paused WebView, which the shell told already.
     */
    readonly sealedOutOfSight?: boolean;
}

/**
 * A chat's notice key: `acc\u001fjid`, both lower-cased but for a resource
 * (push/notice.ts `noticeKey`), as the worker's and the shells' push notices
 * are keyed from the server's nodeprepped account and sender. A room's
 * `?join` is left out (as ChatNotices.kt `key` leaves it out): the message
 * module names a room by its list row, `room@service?join`, the call tier
 * and a push by the bare address, and the three are one chat, so a room
 * read here clears what its sealed messages counted.
 */
export function keyFor(acc: string, jid: string): string {
    return noticeKey(acc, jid.replace(/\?join$/, ''));
}

/**
 * How long a tap on a notice naming a room by its bare address waits for
 * the account's bookmarks (or the room's row) to say it is a room, when
 * they could not be read yet, before opening the address as a person's chat.
 */
export const TAP_ROOM_WAIT_MS = 30_000;

export class Notifications {
    #store: Store;
    #notifier: Notifier;
    #sound: (() => void) | null;
    #chatSound: (() => void) | null;
    #chatSoundAt = -Infinity;
    #clock: NoticeClock;
    /** When the throttle's window ends (ms), 0 while none is running. */
    #until = 0;
    #timer: unknown;
    /** The notices held back in the window: per chat, how many and the newest. */
    #held = new Map<string, { n: number; alert: Alert; loud: boolean }>();
    /** Per chat, how many messages came sealed while the messages were locked (`onSealed`). */
    #sealed = new Map<string, number>();
    /** The sealed messages told of, by chat key and id (`#sealedAgain`); kept past a read, a message stays the same one. */
    #sealedIds = new Set<string>();
    /** Per caller's notice, the missed calls it counts and when the last was (`onMissed`). */
    #missed = new Map<string, { n: number; last: number }>();
    /** The missed calls told of, by notice key and call id. */
    #missedSids = new Set<string>();
    /** Per chat, the newest message a notice told of, by its stamp (ms; the arrival where none): what a read must reach (`onRead`). */
    #told = new Map<string, number>();
    /**
     * The newest incoming rows, by `seenKey`, as `message <New>` brought
     * them: `notify <Notify>`'s body is a file's caption, so for one sent
     * without one the notice reads its kind off the row (`noticeWords`), or
     * off the event itself where the row is not here (`file_kind`).
     */
    #seen = new Map<string, Message>();
    #pushTold: PushTold | null;
    /** Whether the page told libtacky this chat is on screen (`screen` below). */
    #screen: (acc: string, jid: string) => boolean;

    /**
     * `focused`: whether the user is looking at the app now, in which case
     * the chat on screen puts up no notice; another chat's
     * message does, as Gajim's and Conversations' do. The window having
     * the focus by default; boot passes `() => false` for Android, whose
     * notices follow the activity's own rules.
     *
     * `sound`: what plays with a notice shown (the desktop app's
     * `noticeSound`), null where the system sounds its own; `chatSound`:
     * what plays for a message into the chat on screen while `focused`
     * (the desktop app's `chatSound`), null for none; `clock`: the
     * throttle's and the chat sound's, a test's fake timers' for the tests;
     * `screen`: whether the page told libtacky the chat is on screen
     * (chat-screen.ts `showingChat`), none meaning yes. A chat the page
     * hid is not on screen whatever `focused` answers: WebKitGTK's
     * `hasFocus()` can say true again in a window minimised or left behind
     * another app after the page hid the chat, and libtacky, told the chat
     * was hidden, alerts for it (interop #67). `told`: what the pushes told
     * of with this page away (push-told.ts), none where the shell sees to it.
     */
    constructor(
        store: Store,
        notifier: Notifier,
        focused: () => boolean = windowFocused,
        opts: { sound?: (() => void) | null; chatSound?: (() => void) | null; clock?: NoticeClock; screen?: (acc: string, jid: string) => boolean; told?: PushTold | null } = {},
    ) {
        this.#pushTold = opts.told ?? null;
        this.#store = store;
        this.#screen = opts.screen ?? (() => true);
        this.#notifier = notifier;
        this.#sound = opts.sound ?? null;
        this.#chatSound = opts.chatSound ?? null;
        this.#clock = opts.clock ?? pageClock;
        // The mute cache must be listening before the first row arrives.
        mutes(store);
        // A connected account's senderless push notice goes: the session
        // catches up from here and alerts for each chat that deserves it.
        store.onConnected((acc) => this.#withdrawSenderless(acc));
        onAccountRemoved(store.backend, (acc) => this.#accountGone(acc));
        const onNotify = (args: Record<string, unknown>) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            if (!acc || !jid || !this.#notifier.ready()) return;
            // The window in front: a message in another chat is told all
            // the same, as Gajim and Conversations tell it. The chat on screen stays quiet -- tacky keeps
            // it so itself (`chats looking`), on Android too, and this is
            // the page's own word for it, the soft pop being its sound
            // (`onNew`). Not the chat under a media viewer (chat-screen.ts's
            // `mediaOver`): it is not on screen, and its notice goes up.
            if (focused() && this.#onScreen(acc, jid) && this.#screen(acc, jid)) return;
            // What an app of the chat says to the reader (XEP-0491, `app_id`): not while they look at that app.
            const app = wireStr(args.app_id);
            if (app && webxdc(this.#store).inSight(acc, jid, app, focused())) return;
            const mention = flag(args.mention);
            // A muted chat is quiet, not hidden (NOTIFY.md §2): its count moves,
            // no notice -- but a mention in a chat muted "mentions only" (a
            // room's default) is what tacky alerted for, and is shown.
            if (mutes(this.#store).silences(acc, jid, mention)) return;
            // A chat not muted of its own is as loud as the loudest of its
            // workspaces that has a setting (state/workspaces.ts).
            if (workspaces(this.#store).silences(acc, jid, mention)) return;
            const unread = Number(args.unread ?? 0) || 0;
            const nick = wireStr(args.nick);
            // As Gajim and Dino word it: the chat's name over the message --
            // a contact's name, or the room's with the sender's nick leading
            // the words -- and the chat's picture beside them.
            const row = this.#store.state.chats.find((c) => sameChat(c, acc, jid));
            // A secret chat's notice names neither the message nor its
            // sender, nor shows their picture: "Secret message" under
            // "Secret chat", as libtacky's own body says (OTR, this device
            // only; a lock screen is no place for it). A quiet message stays
            // quiet and its ids go with it, as on the ordinary path. A 1:1
            // whose row has not come yet (rows arrive batched) is one too
            // when its JID has a device and no room in the list is its
            // bare part: never a device's full JID on a lock screen. So is a
            // Telegram one not listed yet, by its address.
            if (row ? row.kind === 'secret' : this.#unknownDevice(acc, jid) || (!jid.includes('/') && isMtprotoJid(jid))) {
                this.#deliver(keyFor(acc, jid), {
                    acc,
                    jid,
                    title: t('Secret chat'),
                    body: t('Secret message'),
                    unread,
                    mention: false,
                    ...(flag(args.silent) || flag(args.quiet) ? { silent: true } : {}),
                    ...(idsOf(args).length ? { ids: idsOf(args) } : {}),
                    ...stampOf(args),
                });
                return;
            }
            // A Telegram secret chat's row (`kind` `mtproto`, its own JID):
            // libtacky's body is only that a secret message came, so the
            // notice says it came in that secret chat, under the contact's
            // name and the chat's own key, apart from the contact's chat.
            if (row?.kind === 'mtproto') {
                const name = chatTitle(this.#store, acc, row);
                this.#deliver(keyFor(acc, jid), {
                    acc,
                    jid,
                    title: name,
                    body: t('New message in your Telegram secret chat with {name}', { name }),
                    text: t('New message in your Telegram secret chat with {name}', { name }),
                    sender: '',
                    unread,
                    mention: false,
                    icon: this.#store.avatars?.src(acc, row.peer || bareOf(jid)) || undefined,
                    ...(flag(args.silent) || flag(args.quiet) ? { silent: true } : {}),
                    ...(idsOf(args).length ? { ids: idsOf(args) } : {}),
                    ...stampOf(args),
                    ...(wireStr(args.message_id) ? { row: wireStr(args.message_id) } : {}),
                });
                return;
            }
            // A room whose row has not come yet (rows arrive batched, and an
            // account's list is read after it connects) is told by its chat,
            // `room?join`: a room's notice, led by the nick, never a stranger's 1:1.
            const room = row ? !!row.groupchat : jid.endsWith('?join');
            // Someone the reader hid in this room (state/hidden-senders.ts): no notice, a mention neither.
            if (room && fromHidden(this.#store, acc, jid, (app ? undefined : this.#rowOf(acc, jid, Number(args.timestamp), row)) ?? { is_outgoing: false, nick, live: true })) return;
            // A name its person chose and nobody vouched for comes with the
            // address: "Alice (alice@evil.example)" (state/stranger-name.ts)
            // -- the row's, else, with no row yet, the nick a 1:1 message
            // carried, which nobody vouched for either. A row names the chat
            // as its Android shortcut does (chatTitle): the shade titles the
            // conversation by the shortcut, and a 1:1 notice under another
            // name would draw that name again above the messages.
            const chatName = row
                ? chatTitle(this.#store, acc, row)
                : !room && nick
                  ? titleWithAddress(nick, addressText(jid, gatewayFor(this.#store, acc, jid)))
                  : roomOf(jid);
            // A 1:1 action from someone tacky knows no name for reads with
            // their local part, not their address (meLocalName).
            // A spoiler (XEP-0382, `spoiler`): libtacky's body is its hint,
            // else the word Spoiler, never its words; said in the page's language.
            const shown = this.#rowOf(acc, jid, Number(args.timestamp), row);
            const said = wireStr(args.body);
            // One this device cannot read (`unreadable`): said so, never
            // libtacky's "[OMEMO] ..." placeholder.
            const words = app
                ? // The app's own words, led by its name: nobody in the chat wrote them.
                  `${wireStr(args.app_name) || appName(acc, jid, app) || t('App')}: ${said.replace(/\s+/g, ' ').trim()}`
                : wireStr(args.unreadable)
                ? noticeUnreadable(args.unreadable)
                : flag(args.spoiler)
                  ? spoilerWord({ spoiler_hint: shown?.spoiler ? (shown.spoiler_hint ?? '') : said === 'Spoiler' ? '' : said })
                  : noticeWords(said, shown, { kind: wireStr(args.file_kind), ms: Number(args.file_duration) || 0 });
            // No new message but one read already that a correction made
            // unread again (libtacky 1.4, `edited`): its words as they are
            // now, said to be edited; quiet, as libtacky's `quiet` has it.
            const told = room ? words : meLocalName(words, nick || jid);
            const body = flag(args.edited) ? t('Edited: {text}', { text: told }) : told;
            // An action (XEP-0245) comes as "* <nick> <rest>" (libtacky's
            // notify body): it names its sender already.
            const action = !!nick && body.startsWith(`* ${nick} `);
            const alert: Alert = {
                acc,
                jid,
                // An alert with a blank sender is worse than one naming the JID.
                title: chatName,
                body: room && nick && !action ? `${nick}: ${body}` : body,
                sender: room ? nick : '',
                text: body,
                unread,
                mention,
                icon: this.#store.avatars?.src(acc, jid) || undefined,
                // A quiet chat's alert (libtacky 1.3, `-quiet`): shown as a
                // message sent quietly is, with no sound.
                ...(flag(args.silent) || flag(args.quiet) ? { silent: true } : {}),
                ...(flag(args.edited) ? { edited: true } : {}),
                ...(idsOf(args).length ? { ids: idsOf(args) } : {}),
                ...(app ? { app: true } : stampOf(args)),
                ...(wireStr(args.message_id) ? { row: wireStr(args.message_id) } : {}),
            };
            if (room && !row) return this.#deliverNamed(alert);
            this.#deliver(keyFor(acc, jid), alert);
        };
        const onRead = (args: Record<string, unknown>) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            if (!acc || !jid) return;
            const key = keyFor(acc, jid);
            // Read up to a message older than the newest one told of: the
            // notice stays (`<OwnRead>`'s stamp is its read point's message;
            // none, or 0, reads the chat wholly).
            const upTo = Number(args.timestamp) / 1000;
            const told = this.#told.get(key) ?? 0;
            // A read here or elsewhere, of an older message too: the account's
            // senderless push notice is stale (docs/push.md "A push that names no chat").
            this.#withdrawSenderless(acc);
            if (Number.isFinite(upTo) && upTo > 0 && told > 0 && upTo + READ_SKEW_MS < told) return;
            this.#told.delete(key);
            this.#held.delete(key);
            this.#sealed.delete(key);
            this.#notifier.withdraw(key);
        };
        // Bare on the JSON wire, bracketed in the Qt client's C++; both.
        // A message from someone else into the chat on screen, the window in
        // front: no notice says so, so the quieter sound does.
        const onNew = (args: Record<string, unknown>) => {
            if (!this.#chatSound || !soundOn(this.#store) || !focused()) return;
            // Under a media viewer the chat is not on screen: its notice, with
            // the notice's sound, says so instead (`onNotify`).
            if (mediaOver(this.#store.ui)) return;
            const m = args.message as
                | { is_outgoing?: boolean; timestamp?: number; unreadable?: string; silent?: unknown; retracted?: unknown; content?: { type?: string } }
                | undefined;
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid ?? args.chat);
            // A day's run of unreadable messages is nobody's message, nor is
            // a notice libtacky wrote (an OMEMO 0.3 session begun), nor an
            // archive's tombstone stored as a row of its own (a retracted
            // <New>, which libtacky counts nowhere).
            if (!acc || !jid || !m || m.is_outgoing || m.unreadable === 'run' || isNotice(m) || flag(m.retracted)) return;
            // Sent quietly: no pop either.
            if (flag(m.silent)) return;
            // From someone the reader hid in the room: no pop.
            if (fromHidden(this.#store, acc, jid, m as Message)) return;
            const st = this.#store.state;
            // A room's message names it bare; the open chat may be the list's `room?join`.
            if (acc !== st.activeAccount || !st.openChat || roomOf(jid) !== roomOf(st.openChat)) return;
            // A chat the page hid is not on screen: its notice sounds instead.
            if (!this.#screen(acc, jid)) return;
            const muted = mutes(this.#store);
            if (muted.silences(acc, jid, false) || muted.silences(acc, st.openChat, false)) return;
            const now = this.#clock.now();
            // Tacky's stamps are microseconds; a catch-up's are long past.
            if (!(Number(m.timestamp) / 1000 > now - CHAT_SOUND_FRESH_MS)) return;
            if (now - this.#chatSoundAt < CHAT_SOUND_GAP_MS) return;
            this.#chatSoundAt = now;
            this.#chatSound();
        };
        // A message that came while the messages were locked with the
        // device (state/device-lock.ts): libtacky's call tier keeps it
        // sealed and knows only who sent it, so the notice says that, as a
        // push's does -- the chat's name as the page knew it before the
        // lock, else the address, and how many -- under the chat's key, so
        // the real notice replaces it once the messages open. Shown whatever
        // the window's focus: the chat cannot be on screen behind the gate.
        // What a file is (`file_kind`, libtacky 1.5.0) is content too: not told.
        const onSealed = (args: Record<string, unknown>) => {
            const acc = wireStr(args.acc);
            const chat = wireStr(args.chat ?? args.jid);
            if (!acc || !chat || !this.#notifier.ready()) return;
            if (this.#notifier.sealedOutOfSight && !this.#sealedInSight(args)) return;
            // One message is told once: libtacky tells it live and again
            // from the call tier's archive walk (its archive id as
            // `server_id`). Asked only of one that would sound: a room's
            // message told quietly may come again as a mention.
            const again = () => this.#sealedAgain(keyFor(acc, chat), idsOf(args));
            const kind = wireStr(args.kind) || 'chat';
            // An OTR message or query of a secret chat (kind
            // `secret`, `chat` the sender's full JID, the secret chat's own):
            // told as the open tier tells one -- "Secret message" under
            // "Secret chat", no sender, no picture -- under the secret
            // chat's key, so a tap opens it and not the contact's ordinary
            // chat; quiet where the page had muted either.
            if (kind === 'secret') {
                const ctx = noticeContext();
                const secretKey = keyFor(acc, chat);
                const quiet = [ctx[secretKey], ctx[keyFor(acc, chat.split('/')[0] ?? chat)]].some((c) => !!c && c.quiet !== 0);
                if (quiet || again()) return;
                const n = (this.#sealed.get(secretKey) ?? 0) + (Number(args.count ?? 1) || 1);
                this.#sealed.set(secretKey, n);
                this.#deliver(secretKey, {
                    acc,
                    jid: chat,
                    title: t('Secret chat'),
                    body: t('Secret message'),
                    unread: n,
                    mention: false,
                    sealed: true,
                    ...(flag(args.silent) ? { silent: true } : {}),
                    ...(idsOf(args).length ? { ids: idsOf(args) } : {}),
                    ...stampOf(args),
                });
                return;
            }
            const nick = wireStr(args.nick);
            const bare = kind === 'pm' ? roomOf(chat.split('/')[0] ?? chat) : chat;
            const known = noticeContext()[keyFor(acc, kind === 'pm' ? bare : chat)];
            // Our own message in a room, written on another device: the call
            // tier cannot tell a room's echo of it (it knows no nick of
            // ours), so it comes as anyone's. The room was written in there,
            // as a sent carbon says of a 1:1 (`<SealedRead>`): read, not counted.
            if (kind === 'groupchat' && known?.nick && nick === known.nick) {
                onRead({ acc, jid: chat, timestamp: args.timestamp });
                return;
            }
            // A room alerts only where it was set to every message, or for a
            // message that names us (libtacky 1.5.0's `mention`) unless the
            // room is silenced outright; a muted chat never; a room's
            // private message unless the room is muted.
            const mention = kind === 'groupchat' && flag(args.mention);
            if (known?.quiet === 2) return;
            if (kind === 'groupchat' && known?.quiet !== 0 && !mention) return;
            if (kind === 'chat' && known && known.quiet !== 0) return;
            if (again()) return;
            const key = keyFor(acc, chat);
            const n = (this.#sealed.get(key) ?? 0) + (Number(args.count ?? 1) || 1);
            this.#sealed.set(key, n);
            const local = (j: string) => j.split('@')[0] || j;
            const roomName = known?.name || local(bare);
            // A 1:1 the kept context names no one for: the name the message
            // gives its sender (libtacky 1.5.0's `name`, its XEP-0172 <nick/>),
            // with the address beside it as for any name nobody vouched for
            // (the row-less 1:1 of onNotify), else the whole address.
            const said = kind === 'chat' ? wireStr(args.name).trim() : '';
            const title =
                kind === 'chat'
                    ? known?.name || (said ? noticeWho(said, addressText(chat, gatewayFor(this.#store, acc, chat))) : whoIs('', chat))
                    : nick
                      ? `${nick} · ${roomName}`
                      : roomName;
            // The call tier names a room bare (and a private message by
            // the room, the nick beside it); the tap opens the room's own
            // chat, `room?join`, never a 1:1 chat with the room's address,
            // and a private message its `room/nick`. The key stays the bare
            // address's: one chat.
            const opens = kind === 'groupchat' ? `${roomOf(chat)}?join` : kind === 'pm' && nick && !chat.includes('/') ? `${chat}/${nick}` : chat;
            this.#deliver(key, {
                acc,
                jid: opens,
                title,
                // One this device cannot read (libtacky 1.5's `unreadable`) is said so while it is the
                // only one waiting; beside others it is counted, as the shell's notice has it (SealedNotices.kt).
                body: n === 1 && wireStr(args.unreadable) ? noticeUnreadable(args.unreadable) : tn('{n} new message', '{n} new messages', n),
                unread: n,
                mention,
                sealed: true,
                // `quiet` (libtacky 1.5): one more this device cannot read, in a chat
                // that alerted for one already and was not read since. Counted, no alert.
                ...(flag(args.silent) || flag(args.quiet) ? { silent: true } : {}),
                ...(idsOf(args).length ? { ids: idsOf(args) } : {}),
                ...stampOf(args),
            });
        };
        // A call nobody answered while the messages are locked with the
        // device (`notify <MissedCall>` of the call tier, libtacky 1.5; it
        // names nobody: `nick` ""), one that rang here or one its walk of the
        // archive found, however old. One notice a caller, under the name the
        // page kept and the tag of a push's own for the call: how many, and
        // when the last was where that is not now. No sound where the
        // chat was muted, or for a call older than the last minutes. Not where the call's
        // card says it on the screen in front. Android's shell tells every one.
        const onMissed = (args: Record<string, unknown>) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            const sid = wireStr(args.sid);
            if (!acc || !jid || wireStr(args.nick) || !this.#notifier.ready() || this.#notifier.sealedOutOfSight) return;
            const key = callTag(acc, jid);
            const id = `${key}\u001f${sid}`;
            if (sid && this.#missedSids.has(id)) return;
            this.#missedSids.add(id);
            const known = noticeContext()[keyFor(acc, jid)];
            if (focused() && Object.values(this.#store.state.calls).some((c) => c.acc === acc && c.sid === sid)) return;
            const at = Number(args.timestamp) / 1000 || this.#clock.now();
            const was = this.#missed.get(key);
            const n = (was?.n ?? 0) + 1;
            const last = Math.max(was?.last ?? 0, at);
            this.#missed.set(key, { n, last });
            const words = n === 1 ? t('Missed call') : tn('{n} missed call', '{n} missed calls', n);
            const fresh = this.#clock.now() - last < MISSED_FRESH_MS;
            this.#deliver(key, {
                acc,
                jid,
                // Nobody the person named: the address, which says whose server it is.
                title: known?.name || whoIs('', jid),
                body: fresh ? words : `${words} · ${whenText(last)}`,
                unread: 0,
                mention: false,
                sealed: true,
                // A mute takes the sound, never the call: that is no message.
                ...(this.#clock.now() - at < MISSED_FRESH_MS && !known?.quiet ? {} : { silent: true }),
            }, false);
        };
        // A Telegram secret chat's message waiting at the gateway for the
        // device that owns it (`mtproto <Nudge>`, the gateway's offline
        // nudge): no text, ever -- the message is sealed to that device --
        // only that there is one, under the chat's key when the chat is
        // here, else the contact's, which a tap opens.
        const onNudge = (args: Record<string, unknown>) => {
            const acc = wireStr(args.acc);
            const chat = wireStr(args.chat);
            if (!acc || !chat || !this.#notifier.ready()) return;
            const st = this.#store.state;
            const here = st.chats.find((c) => sameChat(c, acc, chat));
            // libtacky names the contact (`-peer`): a secret chat's JID is its own.
            const peer = here?.peer || wireStr(args.peer) || chat;
            // Quiet only for the chat on screen as libtacky was told it, as
            // `onNotify`: a chat the page hid is told whatever hasFocus() says (interop #67).
            if (focused() && st.activeAccount === acc && st.openChat === (here ? chat : peer) && this.#screen(acc, st.openChat)) return;
            const jid = here ? chat : peer;
            if (mutes(this.#store).silences(acc, jid, false) || workspaces(this.#store).silences(acc, jid, false)) return;
            const contact = st.chats.find((c) => sameChat(c, acc, peer));
            const named = here?.name ? here : contact?.name ? contact : null;
            const name = named ? plainName(this.#store, acc, named, titleWithAddress) : peer;
            this.#deliver(keyFor(acc, jid), {
                acc,
                jid,
                title: name,
                body: t('New message in your Telegram secret chat with {name}', { name }),
                unread: 1,
                mention: false,
                icon: this.#store.avatars?.src(acc, peer) || undefined,
            });
        };
        // A contact asking for a secret chat: told while the window is away,
        // never answered from the notice (the chat's bar asks first).
        const onSecretRequest = (args: Record<string, unknown>) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            if (!acc || !jid || !this.#notifier.ready() || focused()) return;
            // A contact the user muted asks quietly: neither the pending
            // row nor the contact's ordinary chat being muted lets it sound.
            const muted = mutes(this.#store);
            if (muted.silences(acc, jid, false) || muted.silences(acc, bareOf(jid), false)) return;
            this.#deliver(keyFor(acc, jid), { acc, jid, title: t('Secret chat'), body: t('Someone asks for a secret chat'), unread: 0, mention: false });
        };
        for (const name of ['Request', '<Request>']) store.backend.on('otr', name, onSecretRequest);
        store.backend.on('message', 'New', onNew);
        store.backend.on('message', 'New', (args) => this.#keep(args));
        for (const name of ['Nudge', '<Nudge>']) store.backend.on('mtproto', name, onNudge);
        for (const name of ['Notify', '<Notify>']) store.backend.on('notify', name, onNotify);
        // A message pinned for both or for everyone by someone else (issue #176).
        useSharedPinNotices(
            store,
            (acc, jid, title, body) => {
                if (this.#notifier.ready()) this.#deliver(keyFor(acc, jid), { acc, jid, title, body, unread: 0, mention: false });
            },
            (acc, jid) => focused() && this.#onScreen(acc, jid) && this.#screen(acc, jid),
        );
        for (const name of ['Sealed', '<Sealed>']) store.backend.on('notify', name, onSealed);
        for (const name of ['MissedCall', '<MissedCall>']) store.backend.on('notify', name, onMissed);
        for (const name of ['OwnRead', '<OwnRead>']) store.backend.on('message', name, onRead);
        // The call tier's word that the chat was read or written on another
        // device while the messages are locked (`notify <SealedRead>`): what
        // `onSealed` told of it goes, as `<OwnRead>` withdraws a notice.
        for (const name of ['SealedRead', '<SealedRead>'])
            store.backend.on('notify', name, (args) => onRead({ acc: args.acc, jid: args.chat ?? args.jid, timestamp: args.timestamp }));
    }

    /** The account is gone from here: its notices, with what they say, and what is held of them. */
    #accountGone(acc: string): void {
        const of = noticeKey(acc, '');
        for (const m of [this.#held, this.#sealed, this.#told]) {
            for (const key of [...m.keys()]) {
                if (!key.startsWith(of)) continue;
                m.delete(key);
                this.#notifier.withdraw(key);
            }
        }
        this.#notifier.withdrawAccount?.(acc);
        this.#seen.clear();
    }

    /** Whether a `<Sealed>` naming any of `ids` was told for the chat `key` already; these noted, the oldest going past SEALED_IDS_MAX. */
    #sealedAgain(key: string, ids: string[]): boolean {
        const keys = ids.map((id) => `${key}\u001f${id}`);
        const was = keys.some((k) => this.#sealedIds.has(k));
        for (const k of keys) this.#sealedIds.add(k);
        for (const k of this.#sealedIds) {
            if (this.#sealedIds.size <= SEALED_IDS_MAX) break;
            this.#sealedIds.delete(k);
        }
        return was;
    }

    /** An incoming row kept for its notice's words, the oldest going past SEEN_MAX. */
    #keep(args: Record<string, unknown>): void {
        const m = args.message as Message | undefined;
        const acc = wireStr(args.acc);
        const jid = wireStr(args.jid ?? args.chat);
        if (!acc || !jid || !m || m.is_outgoing || !(Number(m.timestamp) > 0)) return;
        const key = seenKey(acc, jid, Number(m.timestamp));
        this.#seen.delete(key);
        this.#seen.set(key, m);
        if (this.#seen.size > SEEN_MAX) this.#seen.delete(this.#seen.keys().next().value!);
    }

    /** The row a notice is about: as `message <New>` brought it, else the list's newest when it is that one. */
    #rowOf(acc: string, jid: string, ts: number, row: ChatEntry | undefined): Message | undefined {
        if (!(ts > 0)) return undefined;
        const seen = this.#seen.get(seenKey(acc, jid, ts));
        if (seen) return seen;
        const last = row?.last_message;
        return last && last.timestamp === ts ? last : undefined;
    }

    /**
     * A `notify <Sealed>` heard with the page in sight and as it came (its
     * `timestamp`, microseconds, within SEALED_FRESH_MS): one the paused
     * WebView held until the activity came back was the shell's to tell.
     */
    #sealedInSight(args: Record<string, unknown>): boolean {
        const doc = globalThis.document;
        if (doc && doc.visibilityState !== 'visible') return false;
        const at = Number(args.timestamp);
        if (!Number.isFinite(at) || at <= 0) return true;
        return this.#clock.now() - at / 1000 < SEALED_FRESH_MS;
    }

    /**
     * Whether `jid`, with no row in the list, is a contact's device (a
     * secret chat's row still on its way) rather than a room's member: a
     * resource, no `?join`, and no room in the list at its bare part.
     */
    #unknownDevice(acc: string, jid: string): boolean {
        if (!jid.includes('/') || jid.endsWith('?join')) return false;
        const bare = bareOf(jid);
        return !this.#store.state.chats.some((c) => !!c.groupchat && roomOf(c.jid) === bare && (!c.acc || c.acc === acc));
    }

    /** Whether `jid` is the chat on screen: the active account's open chat, no media viewer over it. */
    #onScreen(acc: string, jid: string): boolean {
        const st = this.#store.state;
        if (mediaOver(this.#store.ui) || acc !== st.activeAccount || !st.openChat) return false;
        // A room's notice names it bare; the open chat may be the list's `room?join`.
        return roomOf(jid) === roomOf(st.openChat);
    }

    /** What a read of the chat must reach to withdraw this notice (`#told`). */
    #tells(key: string, alert: Alert): void {
        this.#told.set(key, Math.max(this.#told.get(key) ?? 0, alert.app ? 0 : (alert.at ?? this.#clock.now())));
    }

    /**
     * The chat is on screen: where nothing of it is unread no read will
     * come, and a notice still up says what is no message there (an app's).
     */
    onScreen(acc: string, jid: string): void {
        const row = this.#store.state.chats.find((c) => sameChat(c, acc, jid));
        if (row && !(Number(row.unread) > 0)) this.#notifier.withdraw(keyFor(acc, jid));
    }

    /**
     * A room's notice whose row is not here yet: a topic made while the app
     * was off, told as the archive is read. libtacky has the name by then
     * (`muc room_info`, answered from what it knows).
     */
    #deliverNamed(alert: Alert): void {
        const key = keyFor(alert.acc, alert.jid);
        this.#tells(key, alert);
        const asked = this.#store.backend.request<{ name?: string }>('muc', 'room_info', { acc: alert.acc, jid: roomOf(alert.jid) }).catch(() => null);
        void orAfter(asked, NAME_MS, null).then((info) => {
            // Read meanwhile: `#told` went with it.
            if (this.#told.has(key)) this.#deliver(key, info?.name ? { ...alert, title: chatTitle(this.#store, alert.acc, { jid: alert.jid, name: info.name, groupchat: true }) } : alert);
        });
    }

    /** A notice that passed every rule: shown, or held back by the throttle. `pushed`: a push may have told of it, as of a message. */
    #deliver(key: string, alert: Alert, pushed = true): void {
        this.#tells(key, alert);
        const reading = this.#pushTold?.reading;
        if (reading) {
            // Read elsewhere meanwhile: `#told` went with it.
            void reading.then(() => this.#told.has(key) && this.#deliver(key, alert));
            return;
        }
        // Told of by a push already: its words over that notice, quietly, and
        // nothing where the person swiped it away.
        if (pushed && !alert.edited && this.#pushTold?.knows(alert.acc, alert.jid, alert.ids ?? [], alert.at ?? 0)) {
            void this.#pushTold.showing(key).then((up) => {
                // Read meanwhile: `#told` went with it.
                if (up && this.#told.has(key)) this.#show(key, { ...alert, silent: true });
            });
            return;
        }
        const span = throttleMs(this.#store);
        if (span && this.#until > this.#clock.now()) {
            const was = this.#held.get(key);
            this.#held.set(key, { n: (was?.n ?? 0) + 1, alert, loud: !!was?.loud || !alert.silent });
            return;
        }
        this.#show(key, alert);
        if (span) this.#open(span);
    }

    #show(key: string, alert: Alert): void {
        // Sent quietly: the notifier's quiet form, and no sound of ours.
        if (alert.silent) {
            void this.#notifier.show(key, alert, true);
            return;
        }
        const sound = this.#sound && soundOn(this.#store) ? this.#sound : null;
        const plays = this.#notifier.show(key, sound ? { ...alert, sound: noticeSoundName(this.#store) } : alert);
        if (!sound) return;
        if (plays instanceof Promise) void plays.then((yes) => yes && sound(), () => sound());
        else sound();
    }

    /**
     * A reply typed into a chat's notice (Windows' toast, notify.rs): sent
     * to that chat as a message from the composer would be, and once sent
     * the chat read up to the notice's message (`row`), as the Mac
     * shell's Reply and Android's do: the person read what they answered,
     * so the sender gets its XEP-0333 `displayed` and our other devices the
     * XEP-0490 read point (the send alone moves only this device's read
     * point, with no marker and no MDS item).
     */
    reply(acc: string, jid: string, text: string, row?: string, named = false): void {
        if (!acc || !jid || !text.trim()) return;
        const send = (on: string, to: string) =>
            this.#store.api.messageSend(on, to, text).then(
                () => {
                    if (row) this.#store.api.chatMarkRead(on, to, row);
                },
                (err: unknown) => this.unsent(on, to, text, errorText(err)),
            );
        if (!named) {
            void send(acc, jid);
            return;
        }
        // `named`: a notice this page did not post, which the shell names by its key (lower case,
        // a room bare). Sent once the chat is placed, and given back when it cannot be.
        this.#placed(acc, jid, (on, to) => (to ? void send(on, to) : this.unsent(on, jid, text, t('Not found'))));
    }

    /**
     * The chat a notice's key names (`named` above), for something sent to it: `done` with the
     * account as typed here and the list's own row, by `#openTapped`'s rule for a bare address --
     * a room once its row or its bookmark says so, a person's chat only once the account's chat
     * list and bookmarks are read and neither names a room, and nothing (`to` undefined) when
     * that is still unknown after TAP_ROOM_WAIT_MS: never a 1:1 message to a room's address.
     */
    #placed(acc: string, jid: string, done: (on: string, to?: string) => void): void {
        const marks = bookmarks(this.#store);
        const deadline = Date.now() + TAP_ROOM_WAIT_MS;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let over = false;
        let asks = 0;
        const offs: Array<() => void> = [];
        /** The account and the chat, the account alone when it cannot be placed, nothing while it may yet be. */
        const place = (): [string, string?] | undefined => {
            const late = Date.now() >= deadline;
            const on = this.#store.state.accountsKnown ? this.#ours(acc) : undefined;
            if (!on) return late || this.#store.state.accountsKnown ? [acc] : undefined;
            const row = this.#tappedRow(on, jid);
            if (row?.groupchat || row?.kind === 'mtproto' || /[/?]/.test(jid)) return [on, row?.jid ?? jid];
            const want = noticeJid(jid);
            const bm = marks.peek(on)?.find((b) => noticeJid(b.jid) === want);
            if (bm) return [on, this.#tappedRow(on, `${bm.jid}?join`)?.jid ?? `${bm.jid}?join`];
            if (marks.answered(on) && this.#settled(on)) return [on, row?.jid ?? jid];
            if (late) return [on];
            // Asked, and once again: a read that failed is not asked again by itself before the connect.
            if (asks++ < 2) void marks.refresh(on).then(settle, settle);
            return undefined;
        };
        const settle = () => {
            if (over) return;
            const at = place();
            if (!at) return;
            over = true;
            if (timer !== undefined) clearTimeout(timer);
            for (const off of offs.splice(0)) off();
            done(at[0], at[1]);
        };
        timer = setTimeout(settle, TAP_ROOM_WAIT_MS);
        offs.push(marks.subscribe(settle), this.#store.subscribe(settle));
        settle();
    }

    /**
     * Mark read pressed on a chat's notice (Windows' toast): the chat read up to the notice's
     * message, or the list's newest for a notice from before the page loaded (`named`); the
     * read then withdraws the notice everywhere (`onRead`).
     */
    markRead(acc: string, jid: string, row?: string, named = false): void {
        if (!acc || !jid) return;
        const newest = (on: string, to: string) => keyOf(this.#store.state.chats.find((c) => (!c.acc || c.acc === on) && c.jid === to)?.last_message);
        if (!named) {
            const upTo = row || newest(acc, jid);
            if (upTo) this.#store.api.chatMarkRead(acc, jid, upTo);
            return;
        }
        // Named by the shell's key alone: the chat placed as a reply's is, read up to its newest.
        this.#placed(acc, jid, (on, to) => {
            const upTo = to ? newest(on, to) : '';
            if (to && upTo) this.#store.api.chatMarkRead(on, to, upTo);
        });
    }

    /**
     * A reply typed into a chat's notice that the backend refused (`reply`
     * above, or the Mac shell's own send, `notification://unsent`): the
     * person believes it went, and the banner it was typed into is gone. So
     * its words go back into the chat's composer, the chat's notice is posted again to say it was
     * not sent, and a toast says so to a window that is up.
     */
    unsent(acc: string, jid: string, text: string, why: string): void {
        if (!acc || !jid || !text.trim()) return;
        console.warn('anotherim: a reply from a notice was not sent', why);
        drafts(this.#store).restore({ acc, chat: jid, body: text, replyTo: '', files: [] });
        const row = this.#store.state.chats.find((c) => sameChat(c, acc, jid));
        const words = text.trim().length > 60 ? `${text.trim().slice(0, 60)}…` : text.trim();
        if (this.#notifier.ready())
            void this.#notifier.show(
                keyFor(acc, jid),
                { acc, jid, title: row ? chatTitle(this.#store, acc, row) : roomOf(jid), body: t('Not sent: {text}', { text: words }), unread: 0, mention: false },
                true,
            );
        this.#store.ui.toast(t('Your reply was not sent ({why}). It is back in the chat’s message field.', { why }), 8000);
    }

    /** The throttle's window, from now. */
    #open(ms: number): void {
        if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
        this.#until = this.#clock.now() + ms;
        this.#timer = this.#clock.setTimeout(() => this.#close(), ms);
    }

    /** The window is over: the summary of what it held back, if anything, and the next window with it. */
    #close(): void {
        this.#timer = undefined;
        this.#until = 0;
        const held = [...this.#held];
        this.#held.clear();
        if (!held.length) return;
        if (this.#notifier.grouped) {
            // Each chat's newest message, its count as held, and one sound
            // for them all: the shell's group summary counts them together.
            // The one sound is the first loud chat's; a chat whose held
            // messages were all sent quietly stays quiet.
            const first = held.findIndex(([, h]) => h.loud);
            held.forEach(([key, { n, alert, loud }], i) => {
                const a = quietUnless(loud, { ...alert, unread: Math.max(alert.unread, n) });
                if (i === first) this.#show(key, a);
                else void this.#notifier.show(key, a, true);
            });
            const span = throttleMs(this.#store);
            if (span) this.#open(span);
            return;
        }
        const n = held.reduce((sum, [, h]) => sum + h.n, 0);
        const body = tn('{n} new message', '{n} new messages', n);
        if (held.length === 1) {
            const [key, { alert, loud }] = held[0]!;
            this.#show(key, quietUnless(loud, { ...alert, body, unread: Math.max(alert.unread, n) }));
        } else {
            const summary = { acc: '', jid: '', title: t('New messages'), body, unread: n, mention: held.some(([, h]) => h.alert.mention) };
            this.#show(SUMMARY_KEY, quietUnless(held.some(([, h]) => h.loud), summary));
        }
        const span = throttleMs(this.#store);
        if (span) this.#open(span);
    }

    /** The account's senderless push notices (the worker's `acc\u001f*`, the shells' `acc\u001f`), withdrawn. */
    #withdrawSenderless(acc: string): void {
        if (acc) this.#notifier.withdrawSenderless?.(acc);
    }

    /**
     * A notice was clicked: raise the window and open that chat, on its
     * account (which comes to the front with it). A notice with no chat
     * brings its account forward alone.
     *
     * A tap that started the app arrives before the accounts and their
     * chat lists are in: opened then, the chat would have no account to open on
     * and no row to be placed by, so the tap waits for them. The newest tap
     * is the one carried out.
     *
     * `unknown`: the chat was named by the page's address, which any page can
     * link to (boot.ts takeNoticeChat). One that is no chat or contact here
     * goes to it, to be asked about as a link's is; the rest opens as ever.
     */
    activate(acc: string, jid: string, unknown?: (jid: string) => void): void {
        this.#pendingTap?.();
        this.#pendingTap = undefined;
        const open = () => (unknown && jid && !this.#has(acc, jid) ? unknown(jid) : this.#openTapped(acc, jid));
        if (this.#settled(acc)) {
            open();
            return;
        }
        const off = this.#store.subscribe(() => {
            if (!this.#settled(acc)) return;
            off();
            this.#pendingTap = undefined;
            open();
        });
        this.#pendingTap = off;
    }

    /** Whether the chat is a row or a contact of the account's (of the one in front, when the notice names none of ours). */
    #has(acc: string, jid: string): boolean {
        const { activeAccount, roster } = this.#store.state;
        const on = this.#ours(acc) ?? activeAccount;
        if (!on) return false;
        const peer = mtprotoPeerOfJid(jid);
        // The roster read is the front account's; another's contact without a chat is asked about.
        const contact = (want: string) => on === activeAccount && roster.some((r) => noticeJid(r.jid) === noticeJid(want));
        return !!this.#tappedRow(on, jid) || contact(jid) || (!!peer && (!!this.#tappedRow(on, peer) || contact(peer)));
    }

    /**
     * The chat open when the phone locked, opened again once the messages
     * open (state/device-lock.ts reopenLockChat): as `activate`, unless a
     * notice's tap waits for the store, which is what the person asked for
     * now and is not replaced by it.
     */
    reopen(acc: string, jid: string): void {
        if (this.#pendingTap) return;
        // The chat kept is the list's own row, spelt as the list had it
        // (store.state.openChat), not a notice's address: once its row is
        // listed it opens at once, with no wait for the bookmarks a bare
        // room address needs (`#openTapped`). That wait, behind the
        // unlock's flood of requests, showed the chat list for a second or
        // more before the chat came back over it (the owner's calm reopen,
        // 2026-12-17).
        const exact = () => {
            const ours = this.#ours(acc);
            if (!ours || !this.#store.state.chats.some((c) => c.acc === ours && c.jid === jid)) return false;
            this.#tapSeq++;
            this.#openTap(jid, ours);
            return true;
        };
        if (this.#settled(acc)) {
            if (!exact()) this.activate(acc, jid);
            return;
        }
        const off = this.#store.subscribe(() => {
            if (!this.#settled(acc)) return;
            off();
            this.#pendingTap = undefined;
            if (!exact()) this.#openTapped(acc, jid);
        });
        this.#pendingTap = off;
    }

    /** Counts the taps carried out: one waiting on the bookmarks yields to a later one. */
    #tapSeq = 0;

    /** Stops waiting for the store on behalf of the last tap. */
    #pendingTap?: () => void;

    /** Whether the store can place the notice's chat: the accounts are in, and the chat list of its account when that is ours (or its read failed). */
    #settled(acc: string): boolean {
        const { accountsKnown, chatsListed, chatsFailed } = this.#store.state;
        if (!accountsKnown) return false;
        const ours = this.#ours(acc);
        return !ours || chatsListed.includes(ours) || chatsFailed.includes(ours);
    }

    /**
     * The notice's account as typed here, or undefined for one that is not
     * ours. A push's notice names the account as the server writes it,
     * lower case (push/notice.ts noticeJid).
     */
    #ours(acc: string): string | undefined {
        if (!acc) return undefined;
        const { accounts } = this.#store.state;
        const lower = noticeJid(acc);
        return accounts.find((a) => a === acc) ?? accounts.find((a) => noticeJid(a) === lower);
    }

    /**
     * The list's row a notice names. A push writes the chat as mod_apush
     * does, nodeprepped (push/notice.ts noticeJid: lower case but for a room
     * PM's nick), and a room bare, while the row keeps the bookmark's
     * spelling and its `?join`. A room's own row comes before a 1:1 row
     * with the room's bare address, which an earlier miss may have left.
     */
    #tappedRow(acc: string, jid: string): ChatEntry | undefined {
        const want = noticeJid(jid.replace(/\?join$/, ''));
        const mine = this.#store.state.chats.filter((c) => !c.acc || c.acc === acc);
        const exact = mine.find((c) => c.jid === jid);
        if (exact && (exact.groupchat || jid.includes('/'))) return exact;
        const bare = (c: ChatEntry) => noticeJid(c.jid.replace(/\?join$/, '')) === want;
        const room = mine.find((c) => c.groupchat && bare(c));
        // A notice that names the room (`room?join`, the live session's)
        // is the room's even with no row of it on the list yet: never a
        // 1:1 chat with the room's bare address.
        if (room || /\?join$/.test(jid)) return room;
        return exact ?? mine.find((c) => noticeJid(c.jid) === want);
    }

    /**
     * Open the chat a notice's tap names. The chat already open is read
     * again (History.reread): `openChat` keeps its window as it is, and
     * the page paused behind the notice may hold it since before the
     * messages the notice is for.
     */
    #openTap(jid: string, acc: string | undefined): void {
        const { openChat, activeAccount } = this.#store.state;
        const again = openChat === jid && (!acc || acc === activeAccount);
        void this.#store.openChat(jid, acc).then(() => {
            if (again) this.#store.history.reread();
        });
    }

    #openTapped(acc: string, jid: string): void {
        this.#tapSeq++;
        const ours = this.#ours(acc) ?? acc;
        const known = !!acc && this.#store.state.accounts.includes(ours);
        if (jid) {
            // A push names a room by its bare address (mod_apush's chat);
            // the list's row for it is the bookmark's `room?join`, and that
            // is the chat to open. Opened by the bare address, a 1:1 with
            // the room's address came up, empty.
            const on = known ? ours : undefined;
            const row = on ? this.#tappedRow(on, jid) : undefined;
            // A Telegram secret chat this device has no row for (its messages sealed to the device that
            // owns it): the contact's chat, as the in-app nudge's tap; never an empty chat on the raw JID.
            const peer = !row ? mtprotoPeerOfJid(jid) : '';
            if (peer) {
                this.#openTap(this.#tappedRow(on ?? acc, peer)?.jid ?? peer, on);
                return;
            }
            if (!on || row?.groupchat || row?.kind === 'mtproto' || /[/?]/.test(jid)) {
                this.#openTap(row?.jid ?? jid, on);
                return;
            }
            // A bare address the list has no room row for: a room the
            // account bookmarks is opened as the room (`room?join`), never
            // as a 1:1 chat with the room's address, even one the list has
            // (an older build's); only an address no bookmark names is a
            // person's chat.
            const marks = bookmarks(this.#store);
            const seq = ++this.#tapSeq;
            const deadline = Date.now() + TAP_ROOM_WAIT_MS;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const offs: Array<() => void> = [];
            const stop = () => {
                if (timer !== undefined) clearTimeout(timer);
                timer = undefined;
                for (const off of offs.splice(0)) off();
            };
            // Whether the tap is carried out (or a later one won): the
            // bookmarks read, or the room's row on the list. A read that
            // failed (the store opening, the client rebuilt after an
            // unlock) is no "no such room": a 1:1 chat with a room's
            // address opened then, holding what an older build filed
            // there (the owner, 2026-12-04). Waited for, as the bookmarks
            // are read again at the connect, up to TAP_ROOM_WAIT_MS.
            const open = (): boolean => {
                // A later tap (or the lock chat's reopen) won meanwhile.
                if (seq !== this.#tapSeq) return true;
                const room = this.#tappedRow(on, `${jid}?join`);
                const want = noticeJid(jid);
                const bm = marks.peek(on)?.find((b) => noticeJid(b.jid) === want);
                if (!room && !bm && !marks.answered(on) && Date.now() < deadline) return false;
                const to = room?.jid ?? (bm ? (this.#tappedRow(on, `${bm.jid}?join`)?.jid ?? `${bm.jid}?join`) : (this.#tappedRow(on, jid)?.jid ?? jid));
                this.#openTap(to, on);
                return true;
            };
            const settle = () => {
                if (open()) stop();
            };
            const watch = () => {
                if (open()) return;
                offs.push(marks.subscribe(settle), this.#store.subscribe(settle));
                timer = setTimeout(settle, Math.max(0, deadline - Date.now()));
                // Asked again: a read that failed is not asked again by itself before the connect.
                void marks.refresh(on).then(settle, settle);
            };
            if (marks.answered(on)) open();
            else void marks.refresh(on).then(watch, watch);
        } else if (known && ours !== this.#store.state.activeAccount) {
            this.#store.selectAccount(ours);
        }
    }
}

/** The browser's notices, through the service worker when there is one. */
export class WebNotifier implements Notifier {
    #open = new Map<string, Notification>();
    /** key -> the newest notice still being put up: the browser lists it (`getNotifications`) only once it is up, its icon fetched. */
    #putting = new Map<string, Promise<void>>();
    #onClick: (acc: string, jid: string) => void;

    constructor(onClick: (acc: string, jid: string) => void) {
        this.#onClick = onClick;
    }

    ready(): boolean {
        return typeof Notification !== 'undefined' && Notification.permission === 'granted';
    }

    /** `quiet`, or a message sent quietly: the browser's `silent`, no sound or vibration. */
    show(key: string, a: Alert, quiet = false): void {
        const silent = quiet || !!a.silent;
        const options: NotificationOptions & { renotify?: boolean } = {
            body: a.body,
            tag: key,
            renotify: !silent,
            silent,
            icon: a.icon || './icons/icon-192.png',
            badge: './icons/badge-96.png',
            data: { acc: a.acc, jid: a.jid },
        };
        const up: Promise<void> = this.#registration().then((reg) => {
            if (reg) {
                // Its click goes to the worker, which messages the page back
                // (`anotherim:open-chat`, main.ts).
                return reg.showNotification(a.title, options);
            }
            this.#open.get(key)?.close();
            const n = new Notification(a.title, options);
            n.onclick = () => {
                window.focus();
                n.close();
                this.#onClick(a.acc, a.jid);
            };
            this.#open.set(key, n);
            return undefined;
        });
        this.#putting.set(key, up);
        const done = () => {
            if (this.#putting.get(key) === up) this.#putting.delete(key);
        };
        void up.then(done, done);
    }

    withdraw(key: string): void {
        this.#close(key);
        // One still being put up is not listed yet: taken down once it is,
        // unless another of its key came since, which takes its place.
        const up = this.#putting.get(key);
        if (!up) return;
        const again = () => {
            if (!this.#putting.has(key)) this.#close(key);
        };
        void up.then(again, again);
    }

    #close(key: string): void {
        this.#open.get(key)?.close();
        this.#open.delete(key);
        // Every registration's: a key of its own has one (state/push.ts `subscriptionFor`).
        void this.#registrations().then(async (regs) => {
            for (const reg of regs) for (const n of (await reg.getNotifications({ tag: key }).catch(() => []))) n.close();
        });
    }

    withdrawSenderless(acc: string): void {
        for (const key of senderlessKeys(acc)) this.withdraw(key);
    }

    withdrawAccount(acc: string): void {
        const of = noticeKey(acc, '');
        for (const key of new Set([...this.#open.keys(), ...this.#putting.keys()])) if (key.startsWith(of)) this.withdraw(key);
        void this.#registrations().then(async (regs) => {
            for (const reg of regs) for (const n of await reg.getNotifications().catch(() => [])) if (n.tag.startsWith(of)) n.close();
        });
    }

    async #registrations(): Promise<readonly ServiceWorkerRegistration[]> {
        if (!('serviceWorker' in navigator)) return [];
        try {
            const sw = navigator.serviceWorker;
            if (typeof sw.getRegistrations === 'function') return await sw.getRegistrations();
            const one = await sw.getRegistration();
            return one ? [one] : [];
        } catch {
            return [];
        }
    }

    async #registration(): Promise<ServiceWorkerRegistration | null> {
        if (!('serviceWorker' in navigator)) return null;
        try {
            return (await navigator.serviceWorker.getRegistration()) ?? null;
        } catch {
            return null;
        }
    }
}

/**
 * The desktop shell's notices: `src-tauri/src/notify.rs` behind two commands.
 * `onReply`: a reply typed into a notice, where the shell offers a Reply box
 * (Windows' toasts): a chat's notice gets one, not a sealed one or the summary.
 * `onUnsent`: a reply the shell sent itself (a Mac's notice) and the backend
 * refused, with why.
 */
export class TauriNotifier implements Notifier {
    #alerts = new Map<string, Alert>();
    #replies: boolean;
    #reads: boolean;

    /** `onRead`: Mark read pressed on a chat's notice, where the shell offers it beside the Reply box (Windows). */
    constructor(
        onClick: (acc: string, jid: string) => void,
        onReply?: (acc: string, jid: string, text: string, row?: string, named?: boolean) => void,
        onUnsent?: (acc: string, jid: string, text: string, why: string) => void,
        onRead?: (acc: string, jid: string, row?: string, named?: boolean) => void,
    ) {
        this.#replies = !!onReply;
        this.#reads = !!onRead;
        void import('@tauri-apps/api/event').then(({ listen }) => {
            void listen<{ key: string; acc?: string; jid?: string }>('notification://activated', (e) => {
                const a = this.#alerts.get(e.payload.key);
                if (a) {
                    onClick(a.acc, a.jid);
                    return;
                }
                // A notice this page did not post, which the shell names the
                // chat of: the Mac shell's own, or one an earlier run left in
                // Notification Center.
                const { acc, jid } = e.payload;
                if (acc && jid) onClick(acc, jid);
            });
            if (onReply)
                void listen<{ key: string; text: string; acc?: string; jid?: string }>('notification://reply', (e) => {
                    const a = this.#alerts.get(e.payload.key);
                    // A notice from before this page loaded (it reloads at each lock of the
                    // messages): the chat as the shell names it, so the words are not dropped.
                    const { text, acc, jid } = e.payload;
                    if (a && text) onReply(a.acc, a.jid, text, a.row);
                    else if (acc && jid && text) onReply(acc, jid, text, undefined, true);
                });
            if (onRead)
                void listen<{ key: string; acc?: string; jid?: string }>('notification://read', (e) => {
                    const a = this.#alerts.get(e.payload.key);
                    const { acc, jid } = e.payload;
                    if (a) onRead(a.acc, a.jid, a.row);
                    else if (acc && jid) onRead(acc, jid, undefined, true);
                });
            // A reply the Mac shell sent from a notice and the backend
            // refused (notify.rs `picked`): named by its chat, as the shell
            // may have posted that notice itself.
            if (onUnsent)
                void listen<{ acc: string; jid: string; text: string; why: string }>('notification://unsent', (e) => {
                    const { acc, jid, text, why } = e.payload;
                    if (acc && jid && text) onUnsent(acc, jid, text, why ?? '');
                });
        });
    }

    ready(): boolean {
        return true;
    }

    /**
     * `quiet`, or a message sent quietly: low urgency and no sound
     * (notify.rs). A Reply box where the shell offers one (Windows), and for
     * the Mac the notice's own sound, the message's id with whether it offers Reply
     * and Mark as read, and the ids. Answers whether the page's
     * notice sound plays (yes from a shell that does not say).
     */
    show(key: string, a: Alert, quiet = false): Promise<boolean> {
        this.#alerts.set(key, a);
        const silent = quiet || !!a.silent;
        const reply =
            this.#replies && !a.sealed && key !== SUMMARY_KEY
                ? { replyLabel: t('Reply'), replyHint: t('Write a message…'), ...(this.#reads ? { readLabel: t('Mark read') } : {}) }
                : {};
        // Diagnostic for interop#67 / interop#88 bug 2: whether the page asks
        // the shell at all, and whether and when the shell answers. The
        // chat's key and the time only, never the words; at info, which the
        // backend's default level drops.
        const began = Date.now();
        inform('notify', 'notify_show asked', { key });
        // A show the shell has not answered in NOTIFY_ANSWER_MS is said at
        // warn, which every user's log keeps (bug 2: a notice lost on this
        // hop left no line anywhere). The answer is still waited for.
        const late = setTimeout(() => console.warn('anotherim: notify_show not answered', key), NOTIFY_ANSWER_MS);
        return ask('notify_show', {
            key,
            title: a.title,
            body: a.body,
            icon: a.icon ?? null,
            ...(silent ? { silent: true } : {}),
            ...reply,
            ...(a.sound && !silent ? { sound: a.sound } : {}),
            ...(a.acc && a.jid ? { acc: a.acc, jid: a.jid } : {}),
            ...(a.row ? { row: a.row, actions: !a.sealed && !!a.acc && !!a.jid } : {}),
            ...(a.ids?.length ? { ids: a.ids } : {}),
        }).then((v) => {
            clearTimeout(late);
            // `ask` answers undefined for a refused command (it warned already).
            inform('notify', v === undefined ? 'notify_show failed' : 'notify_show answered', { key, ms: Date.now() - began });
            return v !== false;
        });
    }

    withdrawSenderless(acc: string): void {
        this.withdraw(keyFor(acc, ''));
    }

    withdraw(key: string): void {
        this.#alerts.delete(key);
        void invoke('notify_withdraw', { key });
    }
}

/**
 * The Android app's notices: the shell's NotificationManager behind the
 * bridge (ShellNotifications.kt), which also shows the pushes that arrive
 * while the page is not in front, and keeps the two apart: a chat's
 * messages read here replace its push's "3 new messages", and a push never
 * replaces messages read (ChatNotices.kt). A tap comes back as `__anotherActivate`,
 * or through `takeActivation` when the tap is what started the app.
 */
export class AndroidNotifier implements Notifier {
    #shell: AndroidShell;
    readonly grouped = true;
    readonly sealedOutOfSight = true;

    constructor(shell: AndroidShell, onClick: (acc: string, jid: string) => void) {
        this.#shell = shell;
        // MainActivity keeps a tap for a page not up yet and also tells a
        // running one: the one told takes it from the shell too, so a page
        // reloaded later (the device lock's, a renderer's) does not carry
        // out a tap that is long done.
        androidCallbacks().__anotherActivate = (acc, jid) => {
            try {
                shell.takeActivation();
            } catch {
                // Nothing kept, then.
            }
            onClick(acc, jid);
        };
        let first = '';
        try {
            first = shell.takeActivation();
        } catch (err) {
            console.warn('anotherim: the activation could not be read', err);
        }
        if (!first) return;
        // The tap that started the app, carried out once the notifier is
        // made: it is made inside the Notifications' own making (boot.ts),
        // whose click handler names the Notifications not made yet. Called
        // at once, the tap was lost to that (a ReferenceError, caught), and a
        // notice tapped with the app closed opened nothing of its own.
        queueMicrotask(() => {
            try {
                const { acc, jid } = JSON.parse(first) as { acc?: string; jid?: string };
                if (jid) onClick(wireStr(acc), jid);
            } catch (err) {
                console.warn('anotherim: the activation could not be read', err);
            }
        });
    }

    ready(): boolean {
        return this.#shell.notificationsAllowed();
    }

    /**
     * The chat's message, read: the shell draws it as a line of the chat's
     * notice (MessagingStyle, under the sender in a room) and counts the
     * chat's unread in the group summary, so it is handed the words and the
     * sender apart.
     */
    show(key: string, a: Alert, quiet = false): void {
        // Who and how many, never what (ShellNotifications.showLocked): on
        // top of the chat's messages read before the lock, as their count.
        if (a.sealed && this.#shell.notifyLocked) {
            this.#shell.notifyLocked(key, a.title, a.body, a.acc, a.jid, Math.max(1, Math.floor(a.unread) || 0), quiet, !!a.silent, (a.ids ?? []).join('\n'), a.at !== undefined && Number.isFinite(a.at) && a.at > 0 ? Math.floor(a.at) : 0);
            return;
        }
        // Sent quietly: the shell's "Quiet messages" channel, not only this
        // post's silence. The ids one a line: a push for the same message is
        // not shown again (PushNotices.told). The message's id
        // (Mark as read, NoticeActions.kt) and the chat's picture as a
        // `data:` URL (the notice's person, ChatShortcuts.kt), "" for none.
        const icon = a.icon?.startsWith('data:image/') ? a.icon : '';
        // Its stamp (ms, 0 not known): a message a push or an earlier notice
        // told of rings once (NoticeMarks.kt), ids or none.
        this.#shell.notify(key, a.title, a.text ?? a.body, a.acc, a.jid, Math.max(0, Math.floor(a.unread) || 0), a.sender ?? '', quiet, !!a.silent, (a.ids ?? []).join('\n'), a.row ?? '', icon, a.at !== undefined && Number.isFinite(a.at) && a.at > 0 ? Math.floor(a.at) : 0);
    }

    withdraw(key: string): void {
        this.#shell.withdraw(key);
    }
}

async function invoke(cmd: string, args: Record<string, unknown>): Promise<void> {
    await ask(cmd, args);
}

/** How long the shell may take over `notify_show` before the page says so (TauriNotifier.show). */
export const NOTIFY_ANSWER_MS = 10_000;

/** A shell command's answer; undefined when it failed (warned). */
async function ask(cmd: string, args: Record<string, unknown>): Promise<unknown> {
    try {
        const { invoke: call } = await import('@tauri-apps/api/core');
        return await call(cmd, args);
    } catch (err) {
        console.warn(`anotherim: ${cmd} failed`, err);
        return undefined;
    }
}

/** A bool of tacky's JSON wire: `true`, or 1 / "1" as an older backend wrote it. */
function flag(v: unknown): boolean {
    return v === true || v === 1 || v === '1';
}

/** `a` marked sent quietly unless something it stands for was loud. */
function quietUnless(loud: boolean, a: Alert): Alert {
    const rest = { ...a };
    delete rest.silent;
    return loud ? rest : { ...rest, silent: true };
}

