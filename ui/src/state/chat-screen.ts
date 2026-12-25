import type { Store } from './store.js';
import type { Mux } from './mux.js';
import { keyOf } from '../protocol/message-key.js';
import { roomOf } from '../protocol/model.js';
import { Observable } from './observable.js';
import type { Ui } from './ui.js';
import { windowAttention, type WindowAttention } from './window-attention.js';

/**
 * Which chat the user is looking at, told to libtacky (`chats show`,
 * `hide`, `view`): with it, libtacky reads the chat as far as the screen
 * shows it and never alerts for it.
 *
 * The open chat (`openChat` on the account in front) is shown while a chat
 * view is on the page and the page is in front -- visible, and the window
 * focused or pressed in since it last lost the focus (`#touched`: WebKitGTK
 * can answer `document.hasFocus()` false in the window being clicked in),
 * and on the desktop the shell not saying the window is minimised or
 * without the focus (window-attention.ts: WebKitGTK keeps a minimised
 * window "visible") -- and no media viewer or media
 * browser covers it
 * (`mediaOver`). Anything else hides it at once: another chat opened, the
 * chat closed, the page hidden (a background tab, a minimised or
 * tray-hidden window, Android's activity paused), the window left for
 * another, a picture opened over the chat.
 *
 * A picture over the chat hides it so that a message arriving under the
 * viewer is alerted for, with its sound and its notice, as one into a chat
 * behind another window is, and is not read either:
 * libtacky reads only a chat shown, so the message stays unread, and its
 * notice up, until the viewer closes and the chat, shown again, says how
 * far down it is. libtacky's own "looking" also asks for an
 * active app (`conn set_active`, which shell.ts says only after a delay), so
 * hiding here at once is what keeps a chat behind another window from
 * being read or silenced meanwhile.
 *
 * libtacky keeps this in memory, so the chat is shown again when its
 * account's session comes up, should the backend have lost it.
 *
 * `view` sends only for the chat shown, forward only within one showing:
 * a view of a chat not shown would be dropped by libtacky anyway, and
 * showing a chat again sends the next view whatever it names, since what a
 * hidden chat held was dropped. Subscribers hear every change of what is
 * shown, so a view can say how far down it is straight away.
 */
/** Whether a media viewer or the media browser lies over the chat: the chat under it is not being looked at. */
export function mediaOver(ui: Pick<Ui, 'state'>): boolean {
    return ui.state.sheets.some((s) => s.kind === 'media-viewer' || s.kind === 'media-browser');
}

/** What reading asks of a room's threads view (state/room-threads.ts), without importing it. */
interface ReadScopeHook {
    readScope(acc: string, jid: string): { thread: string } | { general: true } | null;
}

/**
 * How often a reader scrolling down a chat moves libtacky's read point at
 * most: the first view goes at once, the newest of those that follow within
 * this goes when it is up. Each view is a `mark_own_read` and a XEP-0490
 * publish (a PEP item set and its echo); reading down a busy room's backlog
 * sent one per message, 94 in two seconds (2026-12-17's log).
 */
export const VIEW_EVERY_MS = 500;

export class ChatScreen extends Observable {
    #store: Store;
    #shown: { acc: string; jid: string } | null = null;
    /** The newest stamp viewed in the chat shown, since it was shown. */
    #viewed = 0;
    /** The thread (or General) `#viewed` counts in, '' for the whole chat. */
    #viewedScope = '';
    /** The view held back (`VIEW_EVERY_MS`), sent when its timer is up or the chat goes. */
    #held: (() => void) | null = null;
    #heldTimer: ReturnType<typeof setTimeout> | undefined;
    /** When the last view went, 0 for none since the chat was shown. */
    #viewSent = 0;
    #views = 0;
    #touched = false;
    #win: Window;
    #doc: Document;
    #attention: WindowAttention;

    constructor(store: Store, win: Window = window, doc: Document = document, attention: WindowAttention = windowAttention) {
        super();
        this.#store = store;
        this.#win = win;
        this.#doc = doc;
        this.#attention = attention;
        store.subscribe(() => this.#sync());
        store.ui.subscribe(() => this.#sync());
        // The shell's word that the window went away (minimised, the focus
        // elsewhere) clears a press: the next one in the page counts again.
        attention.subscribe(() => {
            if (attention.away()) this.#touched = false;
            this.#sync();
        });
        store.onConnected((acc) => {
            const s = this.#shown;
            if (s && s.acc === acc) {
                this.#viewed = 0;
                // libtacky dropped what it was told: the next view goes at once.
                clearTimeout(this.#heldTimer);
                this.#heldTimer = undefined;
                this.#held = null;
                this.#viewSent = 0;
                this.#tell(() => store.api.chatShow(s.acc, s.jid));
                this.changed();
            }
        });
    }

    // The page's own comings and goings, heard while a chat view is attached.
    #onSync = () => this.#sync();
    /** Focus and blur fire before the document's focus has settled in some engines; a turn later reads it right. */
    #onFocus = () => void setTimeout(this.#onSync, 0);
    #onBlur = () => {
        this.#touched = false;
        this.#sync();
        this.#onFocus();
    };
    #onTouch = () => {
        if (this.#touched) return;
        this.#touched = true;
        this.#sync();
    };

    #listen(on: boolean): void {
        const win = this.#win;
        const doc = this.#doc;
        if (on) {
            win.addEventListener('focus', this.#onFocus);
            win.addEventListener('blur', this.#onBlur);
            win.addEventListener('pointerdown', this.#onTouch, { capture: true, passive: true });
            win.addEventListener('keydown', this.#onTouch, { capture: true, passive: true });
            doc.addEventListener('visibilitychange', this.#onSync);
        } else {
            win.removeEventListener('focus', this.#onFocus);
            win.removeEventListener('blur', this.#onBlur);
            win.removeEventListener('pointerdown', this.#onTouch, { capture: true });
            win.removeEventListener('keydown', this.#onTouch, { capture: true });
            doc.removeEventListener('visibilitychange', this.#onSync);
        }
    }

    /** A word to libtacky; a backend already stopped has nobody to tell. */
    #tell(send: () => void): void {
        try {
            send();
        } catch {
            // Stopped: the chat views are going with it.
        }
    }

    /** The chat shown, or null. */
    get shown(): { acc: string; jid: string } | null {
        return this.#shown;
    }

    /** Whether this chat is the one shown. */
    showing(acc: string, jid: string): boolean {
        return !!acc && !!jid && this.#shown?.acc === acc && this.#shown.jid === jid;
    }

    /**
     * Whether this chat is the one libtacky was last told is on screen, a
     * room named bare or as the list's `room?join` alike: the notices'
     * word for "the chat on screen" (notifications.ts), so they never
     * keep quiet for a chat the page has hidden (interop #67).
     */
    showingChat(acc: string, jid: string): boolean {
        const s = this.#shown;
        return !!s && !!jid && s.acc === acc && roomOf(s.jid) === roomOf(jid);
    }

    /** A chat view joins the page (connectedCallback) or leaves it. */
    attach(): () => void {
        if (this.#views++ === 0) this.#listen(true);
        this.#sync();
        let done = false;
        return () => {
            if (done) return;
            done = true;
            if (--this.#views === 0) this.#listen(false);
            this.#sync();
        };
    }

    /**
     * The newest message on screen in the chat shown: libtacky reads up to
     * it, named by its key. Ignored for a chat not shown and for one whose
     * stamp is at or behind the last one sent since it was shown.
     */
    view(acc: string, jid: string, m: { id?: string; timestamp: number }): void {
        const timestamp = Number(m.timestamp) || 0;
        // A room read as its threads (state/room-threads.ts) reads the thread
        // open there alone (`mark_own_read` `thread`, or `general`): a chat-wide
        // view would read the other threads too. Each thread's stamps are
        // its own, so another thread starts its count again.
        const scope = this.#store.peekFeature<ReadScopeHook>('room-threads')?.readScope(acc, jid) ?? null;
        const tag = scope ? ('thread' in scope ? `t:${scope.thread}` : 'general') : '';
        if (tag !== this.#viewedScope) {
            this.#viewedScope = tag;
            this.#viewed = 0;
        }
        if (timestamp <= 0 || !this.showing(acc, jid) || timestamp <= this.#viewed) return;
        this.#viewed = timestamp;
        const k = keyOf(m);
        const send = scope ? () => this.#store.api.threadMarkRead(acc, jid, k, scope) : () => this.#store.api.chatView(acc, jid, k);
        // The whole chat's alone: a thread read leaves the others unread.
        if (!scope) this.#store.peekFeature<Mux>('mux')?.viewed(acc, jid, k);
        const now = Date.now();
        if (!this.#heldTimer && now - this.#viewSent >= VIEW_EVERY_MS) {
            this.#viewSent = now;
            this.#tell(send);
            return;
        }
        this.#held = send;
        this.#heldTimer ??= setTimeout(() => this.#sendHeld(), Math.max(0, this.#viewSent + VIEW_EVERY_MS - now));
    }

    /** The held view, if any, now. */
    #sendHeld(): void {
        clearTimeout(this.#heldTimer);
        this.#heldTimer = undefined;
        const send = this.#held;
        this.#held = null;
        if (!send) return;
        this.#viewSent = Date.now();
        this.#tell(send);
    }

    /** The page is in front: visible, the window focused or pressed in, and not minimised or left as the shell says. */
    inFront(): boolean {
        const doc = this.#doc;
        if (doc.visibilityState === 'hidden') return false;
        if (this.#attention.away()) return false;
        // The focus in our own Save dialog or call window is still ours (review r12 L5).
        return doc.hasFocus() || this.#touched || this.#attention.withOwn();
    }

    #sync(): void {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        const want = this.#views > 0 && !!acc && !!jid && !mediaOver(this.#store.ui) && this.inFront();
        const was = this.#shown;
        if (want ? was?.acc === acc && was.jid === jid : !was) return;
        // Read as far as the reader got before the chat goes.
        this.#sendHeld();
        this.#viewSent = 0;
        if (was) this.#tell(() => this.#store.api.chatHide(was.acc, was.jid));
        this.#shown = want ? { acc, jid } : null;
        this.#viewed = 0;
        if (this.#shown) this.#tell(() => this.#store.api.chatShow(acc, jid));
        this.changed();
    }
}

export function chatScreen(store: Store): ChatScreen {
    return store.feature('chat-screen', (s) => new ChatScreen(s));
}
