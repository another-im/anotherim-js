import type { Store } from './store.js';
import { firstPaint } from './first-paint.js';
import { onStoreOpen } from './store.js';
import { Observable } from './observable.js';
import { t } from '../i18n/index.js';
import { drafts } from './drafts.js';
import { attachDraftSync } from './draft-sync.js';
import { androidCallbacks, androidShell } from './android-shell.js';
import { inDesktopApp, type DesktopKey } from './desktop-key.js';
import type { StorageControl } from './storage.js';
import { keepNoticeContext } from './notice-context.js';
import { keepLastPresence } from './last-presence.js';
import { keepAvatars } from './avatars.js';
import { typing } from './typing.js';
import { voicePlayback } from './voice-playback.js';
import { phoneLocked } from './phone-lock.js';
import { SCREEN_PROTECT, applyScreenProtect, screenProtectKind, screenProtected } from './screen-protect.js';
import { noteReload } from '../boot-watch.js';
import { report } from '../trace.js';
import { isViewport, readViewport, restoreViewport, type Viewport } from './chat-viewport.js';

/**
 * The messages lock with the device. There is no app lock of the page's
 * own, on any platform: what keeps the messages from someone at
 * an unlocked app is the store's main tier (the split vault),
 * whose key K2 the platform releases only to the person -- BiometricPrompt
 * on Android (PresenceUnlock.kt), Touch ID on a Mac and Windows Hello on
 * Windows (src-tauri/src/presence_keyring.rs) -- and which the storage gate
 * asks for at every start (views/storage-gate.ts).
 *
 * On Android the messages need the fingerprint again only once the app's
 * task is gone, Kraken-style (open while in Recents, the fingerprint after
 * a swipe or a kill): the shell (DeviceLock.kt)
 * closes them for good when the app is swiped from Recents, when the
 * phone's biometrics change, at "Lock now", and, on a phone with no secure
 * lock screen, as the app leaves the foreground; a process that dies loses
 * the key with it. Behind a secure lock screen it also closes them once the
 * phone has been locked for an hour (LockHour.kt; within it the page stays
 * as it was, silent) and opens them again by itself, with no prompt, as it
 * is unlocked (the page reloading then; Relock.kt):
 * the reloaded gate waits on "Loading…" for that, and the chat that was on
 * screen opens again (`LOCK_CHAT`); where no copy of the key could be kept
 * for that, they close all the same and the gate says why it asks
 * (`NO_RELOCK`). The chat on screen comes back after every close the same
 * task returns from (the phone's lock with or without the copy, the app
 * back in front of a phone with no secure lock, the biometrics changed:
 * `KEEPS_CHAT`), not after Lock now or a swipe from Recents. On the desktop
 * the Mac's sleep and Windows' session lock close them
 * (src-tauri/src/device_lock.rs); the Mac's screen lock (the lock screen,
 * the screen saver, the display's sleep after an idle timeout) does not:
 * the Mac asks only at the first launch and after a suspend. Either way the shell itself
 * asks libtacky to close the main tier (`storage close_main`): the stores
 * of the messages are shut and K2 dropped, the accounts stay connected in
 * the call tier, so calls still ring, and what arrives meanwhile is kept
 * sealed for the main tier (libtacky's call-tier inbox) and filed when it
 * opens again. The shell does it, not the page: Android's WebView runs no
 * script in the background. Linux has no presence key to drop (its K2 is a
 * keyring entry that needs nobody), so there the messages open once at
 * start and stay open.
 *
 * Here, the page's half:
 *
 * - `storage <Locked> -reason main`: the page reloads, so nothing the
 *   messages put in its memory outlives the tier (the store's state, the
 *   rendered chats). The reloaded page finds the store in `call` and the
 *   gate up; the gate asks for K2 as soon as the window is in sight. Before
 *   it goes, what the notices of the locked time need from the chats --
 *   each chat's name and whether it is muted, never a message -- is kept
 *   for the reloaded page in sessionStorage (`noticeContext`), since the
 *   call tier knows addresses only.
 * - The device locked (Android's `__anotherDeviceLocked`, the desktop's
 *   `device-locked` event): `locks` counts it, so the gate puts its prompt
 *   up again at the next show even when the tier was closed already.
 * - The screen is locked (the desktop's `device-locked` and the Mac's
 *   `device-screen-off`, Android's `__anotherScreenOff` and its locks that
 *   close the messages): until it
 *   is unlocked (`device-unlocked`, `__anotherScreenUnlocked`) the gate
 *   holds its prompt, which could only fail behind the lock screen, and at
 *   the unlock `unlocks` counts it and the prompt comes by itself (a page
 *   reloaded under the lock screen would otherwise prompt there, and the
 *   failed prompt would be its one). Kept in sessionStorage (`SCREEN_LOCKED`), since the
 *   page reloads under the lock; the desktop shell is asked whether its
 *   screen is still locked as the page loads, and whenever the window gets
 *   the focus, in case the unlock's event went out while it reloaded.
 * - "Lock now" (`lockNow`, Settings' Privacy card): closed at once, and the
 *   reloaded gate does not put the prompt up by itself (`LOCKED_NOW` in
 *   sessionStorage, taken once by `takeLockedNow`): the person just asked
 *   for the lock and taps Unlock when they want in again.
 * - The old app lock's settings are dropped, quietly, at the first open
 *   (`dropOldLockSettings`); screenshot protection, which followed it, is
 *   kept on where it did.
 */
/** How long after the lock's reload a page still running says so and asks again. */
export const RELOAD_LATE_MS = 5000;

export class DeviceLock extends Observable {
    #locks = 0;
    #unlocks = 0;
    #reload: () => void;
    #store: Store;
    #settle: ReturnType<typeof setTimeout> | undefined;
    #reloadDeferred = false;
    #covered = false;
    #reloading = false;

    constructor(store: Store, reload: () => void = () => location.reload()) {
        super();
        this.#store = store;
        this.#reload = reload;
        for (const name of ['Locked', '<Locked>']) {
            store.backend.on('storage', name, (args) => {
                if (String(args.reason ?? '') !== 'main') return;
                this.#mainClosed(store);
            });
        }
        androidCallbacks().__anotherDeviceLocked = (kind, seq) => this.locked(kind, seq);
        androidCallbacks().__anotherCloseHeld = (pending) => this.held(pending);
        androidCallbacks().__anotherMessagesShut = () => this.#mainClosed(store);
        androidCallbacks().__anotherScreenOff = () => this.screenOff();
        androidCallbacks().__anotherScreenUnlocked = () => {
            this.#backInSight();
            this.screenUnlocked();
        };
        this.#askPhone();
        if (androidShell() && typeof document !== 'undefined')
            document.addEventListener('visibilitychange', () => {
                // Out of sight, Android's WebView runs no timer: the pause is said now.
                if (document.visibilityState === 'hidden') pauseTyping(this.#store);
                // The lock's reload that waited for this goes first, and alone.
                else if (this.#reloadIfDeferred()) return;
                else {
                    this.#coverIfDue();
                    this.#backInSight();
                }
                this.#askPhone();
            });
        if (inDesktopApp()) {
            void import('@tauri-apps/api/event')
                .then((m) => {
                    void m.listen('device-locked', () => {
                        this.screenOff();
                        this.locked();
                    });
                    // The Mac's screen locked with the messages left open
                    // (src-tauri/src/device_lock.rs MacLock): the prompt,
                    // if the gate is up, waits for the unlock.
                    void m.listen('device-screen-off', () => this.screenOff());
                    void m.listen('device-unlocked', () => this.screenUnlocked());
                })
                .catch(() => undefined);
            this.#askShell(true);
            if (typeof window !== 'undefined') window.addEventListener('focus', () => this.#askShell());
            if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => document.visibilityState !== 'hidden' && this.#askShell());
        }
    }

    /**
     * The Android page back in sight, or the phone unlocked under it: the
     * main tier may have closed while the WebView ran no script (the lock's
     * `storage <Locked> -reason main` and its reload still queued behind
     * the page's own wake: `avatar visible` and `chats show` can reach the
     * call tier before the reload). The words
     * that need the tier wait (`Backend.setMainTier`, unsure) until the
     * store's status is read again; the chat on screen goes out then, once.
     * Registered before any chat view's own listener (boot.ts), so it runs
     * first.
     */
    #backInSight(): void {
        const backend = this.#store.backend;
        if (backend.mainTier === 'open') backend.setMainTier('unsure');
        void this.#store.checkMainTier();
    }

    /**
     * In sight again after a lock over an hour long that no timer of the
     * shell's ended (the phone slept): the close goes now, and until its
     * reload nothing of the chats is drawn. Shown again where the shell has
     * nothing due any more and no reload came: the close was held back for
     * a call, or refused.
     */
    #coverIfDue(): void {
        const shell = androidShell();
        const due = () => {
            try {
                return shell?.deviceLockDue?.() === true;
            } catch {
                return false;
            }
        };
        if (this.#covered || !due()) return;
        this.#covered = true;
        const root = document.documentElement;
        // Both: opacity for what says `visible` itself, visibility for the top layer's dialogs.
        root.style.visibility = 'hidden';
        root.style.opacity = '0';
        const look = () => {
            if (this.#reloading) return;
            if (due()) {
                setTimeout(look, COVER_LOOK_MS);
                return;
            }
            // The store's word of the close may still be on its way.
            setTimeout(() => {
                if (this.#reloading) return;
                this.#covered = false;
                root.style.visibility = '';
                root.style.opacity = '';
            }, COVER_SETTLE_MS);
        };
        setTimeout(look, COVER_LOOK_MS);
    }

    /**
     * The shell's word that the device locked: the tier closes next (after
     * the drafts, `#flushed`), or is held back for a call. The words that
     * need it wait from now (`Backend.setMainTier`): libtacky's `storage
     * <Locked> -reason main` closes it for good, else the store's status
     * read `LOCK_SETTLE_MS` later says (a close held back, refused, or
     * never made: open again). On Android the timer waits for the page's
     * return to sight, which reads it at once (`#backInSight`).
     */
    #lockComing(): void {
        const backend = this.#store.backend;
        if (backend.mainTier === 'open') backend.setMainTier('unsure');
        if (this.#settle !== undefined) clearTimeout(this.#settle);
        this.#settle = setTimeout(() => {
            this.#settle = undefined;
            if (this.#store.backend.mainTier === 'unsure') void this.#store.checkMainTier();
        }, LOCK_SETTLE_MS);
    }

    /** How many times the screen was unlocked since the page loaded: the gate's prompt is armed again at each. */
    get unlocks(): number {
        return this.#unlocks;
    }

    /** Whether the screen is locked (see the header): the gate holds its prompt while it is. */
    get screenLocked(): boolean {
        try {
            return sessionStorage.getItem(SCREEN_LOCKED) === '1';
        } catch {
            return false;
        }
    }

    /** The screen locked: the gate's prompt waits for the unlock. */
    screenOff(): void {
        // The first word of a lock on Android, and the only one for the hour
        // the messages stay open behind it.
        pauseTyping(this.#store);
        if (androidShell()) {
            // No message is heard from a locked phone.
            voicePlayback.hush();
            // Nor recorded behind it: the microphone and the camera are let go; a call keeps its own.
            phoneLocked();
            // Kept now: the process may be killed before the phone is unlocked.
            this.#keepDrafts();
        }
        if (this.screenLocked) return;
        keepFlag(SCREEN_LOCKED);
        this.changed();
    }

    /** The screen is unlocked: the gate's prompt comes by itself, once. Nothing where it was not locked. */
    screenUnlocked(): void {
        if (!this.screenLocked) return;
        try {
            sessionStorage.removeItem(SCREEN_LOCKED);
        } catch {
            // Read as unlocked already.
        }
        this.#unlocks++;
        this.changed();
    }

    /**
     * The Android shell's word on the phone (`deviceAway`), where the page
     * thinks the screen locked and is in sight: an unlock told while the
     * page reloaded is not missed.
     */
    #askPhone(): void {
        if (!this.screenLocked || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
        const shell = androidShell();
        if (!shell || typeof shell.deviceAway !== 'function') return;
        let away = true;
        try {
            away = shell.deviceAway();
        } catch {
            return;
        }
        if (away === false) this.screenUnlocked();
    }

    /**
     * The desktop shell's word on its screen (`device_screen_locked`, the
     * last lock or unlock it heard), where the page thinks it locked, and
     * at the load: an unlock whose event went out while the page reloaded
     * is not missed, nor a lock the page never heard. A
     * shell that cannot say counts as unlocked at a focus (the window has
     * the person), never at the load.
     */
    #askShell(atLoad = false): void {
        // At the load the shell's word holds the prompt too, where the
        // page had not heard the lock (a reload under Win+L, or the lock's
        // event gone out as it reloaded).
        if (!this.screenLocked && !atLoad) return;
        void import('@tauri-apps/api/core')
            .then((m) => m.invoke<boolean>('device_screen_locked'))
            .then(
                (locked) => {
                    if (locked === false) this.screenUnlocked();
                    else if (locked === true && atLoad) this.screenOff();
                },
                () => {
                    if (!atLoad) this.screenUnlocked();
                },
            );
    }

    /** How many times the device locked since the page loaded: the gate's prompt is armed again at each. */
    get locks(): number {
        return this.#locks;
    }

    /**
     * The shell said the device locked. The words being typed are
     * published as each chat's draft first: the reload that follows the
     * tier's close keeps nothing of the page. Files in a composer's tray
     * cannot outlive the reload.
     */
    locked(kind = '', seq = 0): void {
        // Before the close the shell holds for `#flushed`: the contact is
        // told the typing stopped while the messages' tier still sends.
        pauseTyping(this.#store);
        this.#keepDrafts();
        this.#flushed(seq);
        // Only now: the drafts above are words for the main tier.
        this.#lockComing();
        // The same task comes back -- the phone's unlock (silent or through
        // the fingerprint), the app back in front of a phone with no secure
        // lock, the biometrics changed: the chat on screen opens again in
        // the reloaded page (`takeLockChat`). Lock now and the task gone say ''.
        if (KEEPS_CHAT.has(kind)) keepLockChat(this.#store);
        else forgetLockChat();
        // The phone locked with no copy of the key for a silent reopen: the
        // reloaded gate says why the unlock asks (`takeNoRelock`).
        if (kind === 'fingerprint') keepFlag(NO_RELOCK);
        // Either is the phone's lock: the reloaded gate waits for its unlock.
        if (kind === 'relock' || kind === 'fingerprint') this.screenOff();
        this.#locks++;
        this.changed();
    }

    #keepDrafts(): void {
        try {
            attachDraftSync(this.#store, drafts(this.#store)).flushAll();
        } catch {
            // A store already stopped has nowhere to publish them.
        }
    }

    /**
     * The Android shell holds its `close_main` until the drafts just
     * published are with libtacky: a
     * request sent after them comes back only once libtacky has read
     * what came before it, and then the shell is told, with the close's
     * own number (`seq`).
     */
    #flushed(seq: number): void {
        const shell = androidShell();
        if (!shell || typeof shell.deviceLockFlushed !== 'function') return;
        const tell = () => {
            try {
                shell.deviceLockFlushed!(seq);
            } catch {
                // The shell closes after its own wait.
            }
        };
        try {
            void this.#store.api.storageStatus().then(tell, tell);
        } catch {
            tell();
        }
    }

    /**
     * "Lock now": the messages close at once. The reloaded gate waits for
     * Unlock instead of prompting ([takeLockedNow]). Through the Android
     * shell where it has `lockNow` (which seals the chats' notices too and
     * tells `__anotherDeviceLocked`), else straight to libtacky.
     */
    async lockNow(): Promise<void> {
        try {
            sessionStorage.setItem(LOCKED_NOW, '1');
        } catch {
            // No sessionStorage: the gate prompts after the reload, as after any lock.
        }
        const shell = androidShell();
        if (shell && typeof shell.lockNow === 'function') {
            // A close held back for a call comes back as `__anotherCloseHeld`.
            shell.lockNow();
            return;
        }
        this.locked();
        const reply = (await this.#store.api.storageCloseMain()) as { closed?: unknown; pending?: unknown } | null;
        if (reply && (reply.closed === 0 || reply.closed === false || reply.closed === '0')) this.held(String(reply.pending ?? ''));
    }

    /**
     * "Lock now" asked while a call or a transfer is under way: libtacky
     * holds the close back until it ends (`close_main` answered `closed
     * 0`). The chats go behind the gate at once (`Store.holdClose`; no
     * reload, which would end the call), the gate's prompt held back as
     * after any Lock now, and the person is told the close waits. The close carried out later reloads
     * the page; an unlock at the gate calls it off.
     */
    held(pending = ''): void {
        // The gate drawn now is the "reloaded" one Lock now's flag is for.
        try {
            sessionStorage.setItem(LOCKED_NOW, '1');
        } catch {
            // The gate prompts at once instead.
        }
        this.#store.holdClose();
        this.#store.ui.toast(
            pending === 'transfer'
                ? t('Your messages close when the file transfer ends. Until then they stay hidden.')
                : t('Your messages close when the call ends. Until then they stay hidden.'),
            6000,
        );
    }

    #mainClosed(store: Store): void {
        keepNoticeContext(store);
        // The dots, for the reloaded page until its session is sure (state/last-presence.ts).
        keepLastPresence(store.state.chats, store.state.activeAccount);
        // The faces too, which the reloaded page would otherwise ask for one
        // by one behind the unlock's flood (state/avatars.ts keepAvatars).
        keepAvatars(store.avatars);
        // Android, the page out of sight: the reload waits until it is back
        // in sight (`#deferReload`).
        if (androidShell() && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            this.#deferReload();
            return;
        }
        // The desktop's XML console windows are windows of their own, and
        // show the stanzas of the messages: they go with the tier.
        if (inDesktopApp()) {
            void import('@tauri-apps/api/core')
                .then((m) => m.invoke('xml_console_close_all'))
                .catch(() => undefined)
                .finally(() => this.#reloadWatched());
            return;
        }
        this.#reloadWatched();
    }

    /**
     * Android closed the messages while the page is out of sight (the
     * phone locked behind a stopped activity, or the lock's word reached a
     * process a push had just woken): the reload waits until the page is
     * in sight again. A reload asked there, into the WebView of a stopped
     * activity in a process the system freezes again, left no page at all
     * on 2026-12-17 (14:25 and 15:01: a black window at the notice's tap,
     * until the app was swiped away; the owner's ruling of that day). What
     * the reload is for holds meanwhile: the page is emptied now, so
     * nothing of the messages is drawn when the window comes back, and the
     * first thing the page does in sight is reload, into the gate, which
     * opens by itself where the phone's unlock opened the messages already.
     * The notice tapped is the shell's to keep for the page that comes
     * (MainActivity.pendingActivation).
     */
    #deferReload(): void {
        if (this.#reloadDeferred) return;
        this.#reloadDeferred = true;
        try {
            document.body?.replaceChildren();
        } catch {
            // Reloaded all the same.
        }
        // A notice tapped meanwhile is for the page that comes: this one,
        // told of it, would take it from the shell and open it in a page
        // about to go (state/notifications.ts AndroidNotifier).
        delete androidCallbacks().__anotherActivate;
        report('boot', 'the reload for the lock waits until the page is in sight');
    }

    /** Whether the lock's reload waits for the page to come into sight (Android). */
    get reloadDeferred(): boolean {
        return this.#reloadDeferred;
    }

    /** The page is in sight: a reload that waited for it goes now. Whether one did. */
    #reloadIfDeferred(): boolean {
        if (!this.#reloadDeferred) return false;
        this.#reloadDeferred = false;
        this.#reloadWatched();
        return true;
    }

    /**
     * The reload, and a look whether it took this page away. A reload is
     * done when the new page's first bytes come; until then this page
     * runs on, and on 2026-12-17 it still wrote into the log four seconds
     * after Android closed the messages behind a stopped activity
     * (15:01:59), and no page followed until the app was swiped away. A
     * page still here `RELOAD_LATE_MS` on says so at `warning`, while it
     * still has the log, and asks once more.
     */
    #reloadWatched(): void {
        // Said to the page that comes back, or to the next start if none
        // does (boot-watch.ts RELOAD_KEY).
        noteReload('lock');
        this.#reloading = true;
        this.#reload();
        if (typeof setTimeout !== 'function') return;
        setTimeout(() => {
            report('boot', 'the reload for the lock has not left this page; asked again', {
                ms: RELOAD_LATE_MS,
                sight: typeof document !== 'undefined' && document.visibilityState === 'hidden' ? 'hidden' : 'in sight',
            });
            this.#reload();
        }, RELOAD_LATE_MS);
    }
}

/** How often a covered page asks whether the close is still due, and how long it waits for the reload after (`#coverIfDue`). */
export const COVER_LOOK_MS = 150;
export const COVER_SETTLE_MS = 700;

/** How long after the shell's word of a lock the main tier is read again (`DeviceLock.#lockComing`): the close waits up to a second for the drafts. */
export const LOCK_SETTLE_MS = 5_000;

/**
 * Words half typed as the device locks or the page leaves sight: `paused`
 * goes now (state/typing.ts `away`), since the page's pause timer would
 * not fire. Nothing where no chat was typed in since the page loaded.
 */
function pauseTyping(store: Store): void {
    if (!store.hasFeature('typing')) return;
    try {
        typing(store).away();
    } catch {
        // A store already stopped: nothing to tell.
    }
}

/**
 * sessionStorage: the chat on screen as the phone locked, `{acc, jid}`,
 * opened again by the reloaded page once the messages are open (the
 * header). The address only, as the notices' context keeps names: no
 * message. With it, where the reader was when not at the bottom
 * (state/chat-viewport.ts): the row at the top of the viewport, by key
 * and stamp, and its offset, so the chat opens again where it was read
 * rather than at its newest messages. A
 * reader at the bottom keeps none and the chat opens at the bottom.
 */
export const LOCK_CHAT = 'aim-lock-chat';

/**
 * The kinds of Android's closes (DeviceLock.kt: `lock`, `kindOf`) the same
 * task comes back from, so the chat on screen is kept: the phone locked
 * (`relock`, `fingerprint`), the app left the foreground of a phone with no
 * secure lock (`away`), the biometrics changed (`enrolment`).
 */
const KEEPS_CHAT = new Set(['relock', 'fingerprint', 'away', 'enrolment']);

/** Keep the open chat for the reload; a page with the messages closed (the gate up) keeps what it was given. */
export function keepLockChat(store: Store): void {
    const { activeAccount: acc, openChat: jid, storageBlocked } = store.state;
    if (storageBlocked) return;
    try {
        const view = jid ? readViewport(acc, jid) : null;
        if (jid) sessionStorage.setItem(LOCK_CHAT, JSON.stringify(view ? { acc, jid, view } : { acc, jid }));
        else sessionStorage.removeItem(LOCK_CHAT);
    } catch {
        // No sessionStorage: the reloaded page shows the chat list.
    }
}

/** A close the person asked for or the task gone (Lock now, a swipe from Recents): no chat comes back by itself. */
export function forgetLockChat(): void {
    try {
        sessionStorage.removeItem(LOCK_CHAT);
    } catch {
        // Nothing kept, then.
    }
}

/** The chat kept by `keepLockChat`, taken once; null where none was. */
export function takeLockChat(): { acc: string; jid: string; view?: Viewport } | null {
    try {
        const raw = sessionStorage.getItem(LOCK_CHAT);
        sessionStorage.removeItem(LOCK_CHAT);
        const kept = raw ? (JSON.parse(raw) as { acc?: unknown; jid?: unknown; view?: unknown }) : null;
        if (!kept || typeof kept.jid !== 'string' || !kept.jid) return null;
        const out: { acc: string; jid: string; view?: Viewport } = { acc: typeof kept.acc === 'string' ? kept.acc : '', jid: kept.jid };
        if (isViewport(kept.view)) out.view = kept.view;
        return out;
    } catch {
        return null;
    }
}

/**
 * As `store` opens (the gate down), the chat kept as the phone locked
 * opens again through `open` (the notices' tap: it waits for the chat
 * list), where the reader left it (`restoreViewport`). The main window's
 * (boot.ts).
 */
export function reopenLockChat(store: Store, open: (acc: string, jid: string) => void): () => void {
    return onStoreOpen((s) => {
        if (s !== store) return;
        const kept = takeLockChat();
        if (!kept) return;
        if (kept.view) restoreViewport(kept.acc, kept.jid, kept.view);
        // The page's first picture is this chat, with its rows, not the list first (state/first-paint.ts).
        firstPaint(store).reopening(kept.acc, kept.jid);
        open(kept.acc, kept.jid);
    });
}

/**
 * sessionStorage: the phone locked and the messages closed with no copy of
 * their key kept for a silent reopen (DeviceLock.kt, `fingerprint`): the
 * reloaded gate says why the unlock asks. Taken once (`takeNoRelock`).
 */
export const NO_RELOCK = 'aim-no-relock';

function keepFlag(key: string): void {
    try {
        sessionStorage.setItem(key, '1');
    } catch {
        // No sessionStorage: the gate asks without saying why.
    }
}

/** Whether the last lock closed the messages for the fingerprint; taken once. */
export function takeNoRelock(): boolean {
    try {
        const was = sessionStorage.getItem(NO_RELOCK) === '1';
        sessionStorage.removeItem(NO_RELOCK);
        return was;
    } catch {
        return false;
    }
}

/** sessionStorage: the screen is locked (see the header); cleared at its unlock. */
export const SCREEN_LOCKED = 'aim-screen-locked';

/** sessionStorage: the page reloads after "Lock now" (see the header). */
export const LOCKED_NOW = 'aim-locked-now';

/** Whether the tier was just closed by "Lock now"; taken once, so only the first gate after the reload holds its prompt. */
export function takeLockedNow(): boolean {
    try {
        const was = sessionStorage.getItem(LOCKED_NOW) === '1';
        sessionStorage.removeItem(LOCKED_NOW);
        return was;
    } catch {
        return false;
    }
}

/**
 * Whether "Lock now" means anything here: a split store, open, whose
 * messages open again only with the person (the phone's fingerprint, face
 * or screen lock; Touch ID; Windows Hello) -- the same rule as the lock
 * line in About (views/preferences.ts lockLine).
 */
export function canLockNow(status: string, lockLine: string): boolean {
    return status === 'unlocked' && lockLine !== '';
}

/**
 * A page that keeps the messages' chats and roster in memory but is none
 * of the main window's (the desktop's call window, call-window.ts): it
 * reloads as the main tier closes (`storage <Locked> -reason main`, the
 * Mac's or Windows' screen lock, Lock now), so nothing of the messages
 * outlives the tier there either; the reloaded page finds the store in
 * `call`, loads nothing of them, and loads them again once the main
 * window's gate opens the tier.
 * The call itself is the main window's and the native engine's: the
 * window draws it again from the next sync.
 */
export function reloadOnMainClose(store: Store, reload: () => void = () => location.reload()): void {
    for (const name of ['Locked', '<Locked>']) {
        store.backend.on('storage', name, (args) => {
            if (String(args.reason ?? '') === 'main') reload();
        });
    }
}

export function deviceLock(store: Store): DeviceLock {
    return store.feature('device-lock', (s) => new DeviceLock(s));
}

/**
 * The old app lock's settings (the page's own gate over the screen) and
 * the PIN that came before it: wiped where found.
 */
export const OLD_LOCK_KEYS = ['app_lock_system', 'app_lock_timeout', 'app_lock_pin', 'app_lock_biometrics', 'app_lock_failures', 'app_lock_retry_at'] as const;

/**
 * Drop the old lock's settings at an open, without a word. Screenshot
 * protection followed the lock until it was first switched: where the
 * lock was on and the switch never touched, it stays on, as it was.
 */
export async function dropOldLockSettings(store: Store): Promise<void> {
    const read = (k: string) => store.settings.read(k).catch(() => '');
    const old = await Promise.all(OLD_LOCK_KEYS.map(read));
    const screen = await read(SCREEN_PROTECT);
    if (old[0] === '1' && screen === '') store.settings.set(SCREEN_PROTECT, '1');
    OLD_LOCK_KEYS.forEach((k, i) => {
        if (old[i]) store.settings.set(k, '');
    });
}

/** Screenshot protection told to the window as the store opens and whenever it is switched. */
function watchScreenProtect(store: Store): void {
    if (!screenProtectKind()) return;
    let told: boolean | null = null;
    const apply = () => {
        const on = screenProtected(store);
        if (on === told) return;
        told = on;
        applyScreenProtect(on);
    };
    store.settings.subscribe((key) => key === SCREEN_PROTECT && apply());
    void store.settings
        .read(SCREEN_PROTECT)
        .catch(() => '')
        .then(apply);
}

onStoreOpen((store) => {
    void dropOldLockSettings(store).finally(() => watchScreenProtect(store));
});

/**
 * The one line that says the messages lock with the device (the user,
 * 2026-10-25: state/device-lock.ts): on a split store whose key the
 * platform releases only with its prompt -- the phone's fingerprint, face
 * or screen lock where the presence key is bound to it in hardware, Touch
 * ID on a Mac, Windows Hello. '' elsewhere: Linux, whose key needs nobody
 * and is never dropped; a phone with no secure screen lock, which the
 * presence rows' note covers; a store not split yet. With the app's PIN
 * (docs/android-pin.md) the phone needs no lock of its own.
 */
export function lockLine(c: Pick<StorageControl, 'split' | 'deviceTiers' | 'deviceHardware'> & { pinSet?: boolean }, dk: Pick<DesktopKey, 'os' | 'presence'> | null): string {
    if (!c.split) return '';
    if (dk) {
        const p = dk.presence;
        if (dk.os === 'macos' && p?.available) return t('Locks when the Mac sleeps; opens with Touch ID or your password.');
        if (dk.os === 'windows' && p?.kind === 'windows-hello') return t('Locks when the PC sleeps; opens with Windows Hello.');
        return '';
    }
    if (c.pinSet) return t('Opens with your PIN.');
    return c.deviceTiers && c.deviceHardware === true
        ? t('Locks an hour after the phone and opens again with your screen lock.')
        : '';
}
