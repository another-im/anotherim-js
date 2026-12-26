import { t } from '../i18n/index.js';
import { sameChat, type MediaEngine } from '../protocol/model.js';
import { type Call, callOver, type CallState } from './calls.js';
import type { AppState, Store } from './store.js';
import { Observable } from './observable.js';

/**
 * The call in a window of its own on the desktop (src-tauri/src/call_window.rs,
 * the shell's half). As Signal Desktop and Telegram Desktop do, the call
 * gets its own resizable window that can go full screen, and the main window stays
 * usable; minimised, the call is a small floating tile with the peer's
 * picture, not a text strip.
 *
 * **One owner.** The main window's page keeps the call: its `Calls` hears
 * the backend, its buttons act, its notices ring, as before. The call
 * window (`call-N`, `index.html?view=call&window=N&call=<key>`) is the same
 * page drawing that one call over the same backend, with its own block of
 * request tokens (state/windows.ts), so its own reads -- names, pictures,
 * devices, the statistics -- are its own; but its calls are the owner's,
 * mirrored to it (`call-window://sync`, the `Call` without the page's
 * `MediaStream`s), and every call button in it acts in the owner
 * (`call-window://action`). So nothing about the call can differ between
 * the two windows, and nothing is started twice: the call window's `Calls`
 * hears nothing at all (`Store.mirrorCalls`).
 *
 * **The media.** The desktop app's engine is `native`: libwebrtc runs in
 * the backend, which plays the sound and opens the camera itself, and the
 * page only draws the frames the shell serves it (protocol/video-frames.ts),
 * which any window can ask for. So the call window draws them, and the main
 * window stops asking while the call has a window. With the `remote` engine
 * (a browser's WebRTC, whose `MediaStream` cannot leave its page) there is
 * no call window: the card and the strip, as in the browser build.
 *
 * Where there is no shell -- the browser build, Android -- nothing here
 * runs: the call is the sheet, minimised to the strip, as before.
 */

/** A call as the call window is told of it: the page's own streams stay in the owner. */
export type CallSnapshot = Omit<Call, 'remoteStream' | 'localStream' | 'screenStream' | 'peerScreenStream'>;

export function snapshotOf(c: Call): CallSnapshot {
    const { remoteStream: _remote, localStream: _local, screenStream: _own, peerScreenStream: _theirs, ...rest } = c;
    return rest;
}

export function callOf(s: CallSnapshot): Call {
    return { ...s, remoteStream: null, localStream: null };
}

/** What the owner tells a call window: its call (null once it is gone), and the engine. */
export interface CallSync {
    key: string;
    call: CallSnapshot | null;
    engine: MediaEngine | '';
}

/** The window's mode, as the shell keeps it. */
export interface CallWindowMode {
    mini: boolean;
    pinned: boolean;
    fullscreen: boolean;
    /**
     * The shell can place the window and keep it on top (`display_caps`);
     * false on native Wayland, where the pin is hidden and the tile is not
     * snapped to a corner. Left out: it can.
     */
    canPlace?: boolean;
}

/** What the display lets the shell do with its windows (window_frame.rs `display_caps`). */
export interface DisplayCaps {
    can_place: boolean;
    wayland: boolean;
}

/** The main window's (and every page window's) side of the shell. */
export interface CallWindowHostShell {
    /** Make the call's window, or bring it up when `raise`. Resolves to its label. */
    open(spec: { key: string; acc: string; sid: string; title: string; raise: boolean; ringing?: boolean }): Promise<string>;
    /**
     * The call no longer rings (answered, declined, over): the shell stops
     * what it does for a ring (the Mac's Dock bounce and floating window).
     * Optional: a shell with nothing to stop has none.
     */
    rang?(key: string): Promise<void>;
    /** Bring the call's window up, out of the tile. Rejects when it has none. */
    raise(key: string): Promise<void>;
    /** The call is over: its window goes, hanging nothing up. */
    close(key: string): Promise<void>;
    /** Tell window `label` its call. */
    sync(label: string, sync: CallSync): void;
    /** A call window's button, to act on here. */
    onAction(fn: (key: string, action: string) => void): void;
    /** A call window's page came up and asks for its call. */
    onHello(fn: (key: string) => void): void;
    /**
     * The window the call's screen picker comes up over, as the
     * desktop portal names a parent: the call's window, else this one; ''
     * where the shell cannot name one. Optional: a shell without a portal
     * has none.
     */
    screenParent?(key: string): Promise<string>;
    /**
     * A notice of the call's (its `warning`) where its window is not seen:
     * minimised or hidden, the system's notification says it; up,
     * the window's own line under the name does. Optional.
     */
    notice?(key: string, title: string, body: string): Promise<void>;
}

/**
 * Whether a call that has just appeared brings its window up with the
 * focus: one ringing at us, or one we have just placed. A call found
 * running (the page reloaded under it) gets its window back where it is
 * missing, but takes no focus; one already over gets none.
 */
export function raisesWindow(state: CallState): boolean {
    return state === 'calling' || state === 'ringing' || state === 'connecting';
}

/**
 * The calls' windows, from a page window. The main window owns them: it
 * makes each call's window as the call appears, tells it the call as it
 * changes, acts on its buttons, and closes it when the call is dismissed.
 * A window beside the main one (`main-N`) only brings a call's window up
 * from its "Return to call".
 */
export class CallWindows extends Observable {
    readonly store: Store;
    readonly shell: CallWindowHostShell;
    readonly owner: boolean;
    /** The calls seen, by key. */
    #seen = new Set<string>();
    /** The calls whose window came up ringing and the shell has not been told it stopped. */
    #ringing = new Set<string>();
    /** The owner's windows: the label once the shell answered, '' while it is being made. */
    #labels = new Map<string, string>();
    /** The call last told to each window, so a call that did not change is not told again. */
    #told = new Map<string, Call | null>();
    /** Calls whose window could not be made: the sheet has them. */
    #failed = new Set<string>();
    /** The notice each call last had, so a notice is told once. */
    #warned = new Map<string, string>();
    #unsubscribe: (() => void) | null = null;

    constructor(store: Store, shell: CallWindowHostShell, opts: { owner: boolean }) {
        super();
        this.store = store;
        this.shell = shell;
        this.owner = opts.owner;
        if (this.owner) {
            shell.onAction((key, action) => {
                if (!this.store.state.calls[key]) return;
                this.store.callAction(key, action);
            });
            shell.onHello((key) => {
                const label = this.#labels.get(key);
                if (label) this.#tell(key, label, true);
            });
            // The screen picker over the call's window.
            const parent = shell.screenParent?.bind(shell);
            if (parent) store.callEngine.useScreenParent((key) => parent(key));
        }
    }

    /** Follow the store's calls; returns the stop. */
    start(): () => void {
        this.#unsubscribe?.();
        this.#unsubscribe = this.store.subscribe((s) => this.#read(s));
        this.#read(this.store.state);
        // The main window's "show the call" (a notice, the chip) brings the window up.
        this.store.expandCall = (key) => {
            if (!this.covers(key)) return false;
            this.raise(key);
            return true;
        };
        return () => {
            this.#unsubscribe?.();
            this.#unsubscribe = null;
            this.store.expandCall = null;
        };
    }

    /** Whether calls are drawn in windows here at all: the desktop's native engine. */
    get active(): boolean {
        return this.store.state.mediaEngine === 'native';
    }

    /** Whether the call `key` is drawn in its own window rather than the sheet here. */
    covers(key: string): boolean {
        return this.active && !this.#failed.has(key) && !!this.store.state.calls[key];
    }

    /** "Return to call": the call's window up, out of the tile; the sheet where it has none. */
    raise(key: string): void {
        this.shell.raise(key).catch(() => {
            if (this.owner) {
                // Its window went (closed by the system as it was being made):
                // made again, and brought up.
                this.#open(key, true);
                return;
            }
            this.#fallBack(key);
        });
    }

    #read(s: AppState): void {
        if (!this.active) return;
        for (const c of Object.values(s.calls)) {
            if (!this.#seen.has(c.key)) {
                this.#seen.add(c.key);
                if (this.owner && !callOver(c)) this.#open(c.key, raisesWindow(c.state));
                continue;
            }
            if (c.state !== 'ringing') this.#rang(c.key);
            const label = this.#labels.get(c.key);
            if (label) {
                this.#tell(c.key, label);
                this.#notice(c);
            }
        }
        for (const key of [...this.#seen]) {
            if (s.calls[key]) continue;
            this.#rang(key);
            this.#seen.delete(key);
            this.#failed.delete(key);
            const had = this.#labels.has(key);
            const label = this.#labels.get(key);
            this.#labels.delete(key);
            this.#told.delete(key);
            this.#warned.delete(key);
            if (this.owner && had) {
                if (label) this.shell.sync(label, { key, call: null, engine: s.mediaEngine });
                void this.shell.close(key).catch((err: unknown) => console.warn('anotherim: the call window did not close', err));
            }
        }
    }

    /** A call that rang no longer does: the shell is told once. */
    #rang(key: string): void {
        if (!this.#ringing.delete(key)) return;
        void this.shell.rang?.(key).catch(() => undefined);
    }

    #open(key: string, raise: boolean): void {
        const c = this.store.state.calls[key];
        if (!c) return;
        this.#labels.set(key, '');
        const name = this.store.state.chats.find((x) => sameChat(x, c.acc, c.peer))?.name || c.peer;
        // A ring comes up without taking the keyboard where the shell can do that.
        const ringing = raise && c.state === 'ringing';
        if (ringing) this.#ringing.add(key);
        this.shell
            .open({ key, acc: c.acc, sid: c.sid, title: callWindowTitle(name), raise, ...(ringing ? { ringing: true } : {}) })
            .then((label) => {
                if (!this.#labels.has(key)) {
                    // Dismissed while its window was being made.
                    void this.shell.close(key).catch(() => undefined);
                    return;
                }
                this.#labels.set(key, label);
                this.#tell(key, label, true);
            })
            .catch((err: unknown) => {
                console.warn('anotherim: the call window did not open; the call stays in this window', err);
                this.#labels.delete(key);
                this.#fallBack(key);
            });
    }

    /**
     * A new notice on a call in its own window (`warning`): the window
     * shows it under the name; the shell puts it in a system notification
     * as well when that window is down. The owner's alone.
     */
    #notice(c: Call): void {
        if (!this.owner || !c.warning || this.#warned.get(c.key) === c.warning) return;
        this.#warned.set(c.key, c.warning);
        const name = this.store.state.chats.find((x) => sameChat(x, c.acc, c.peer))?.name || c.peer;
        void this.shell.notice?.(c.key, callWindowTitle(name), c.warning).catch(() => undefined);
    }

    /** The call in this window's sheet after all. */
    #fallBack(key: string): void {
        this.#failed.add(key);
        if (this.store.state.calls[key]) this.store.ui.open('call', { sid: key });
        this.changed();
    }

    #tell(key: string, label: string, always = false): void {
        const c = this.store.state.calls[key] ?? null;
        if (!always && this.#told.get(key) === c) return;
        this.#told.set(key, c);
        this.shell.sync(label, { key, call: c ? snapshotOf(c) : null, engine: this.store.state.mediaEngine });
    }
}

/** The window's title: "Call with Ann". */
export function callWindowTitle(name: string): string {
    return t('Call with {name}', { name });
}

/** The page windows' calls' windows, where the shell has them. */
export function callWindowsOf(store: Store): CallWindows | null {
    return store.peekFeature<CallWindows>('call-windows') ?? null;
}

/** Put the calls' windows in the store's page: the main window owns them. */
export function useCallWindows(store: Store, shell: CallWindowHostShell, owner: boolean): CallWindows {
    return store.feature('call-windows', (s) => {
        const w = new CallWindows(s, shell, { owner });
        w.start();
        return w;
    });
}

// -- the call window's own page ------------------------------------------

/** The call window's side of the shell. */
export interface CallWindowGuestShell {
    /** The page is up: its call and its mode. */
    attach(): Promise<{ key: string; acc: string; sid: string } & CallWindowMode>;
    /** Ask the owner for the call (once the listeners are in place). */
    hello(key: string): void;
    /** A button, acted on in the owner. */
    act(key: string, action: string): void;
    /** The listeners resolve once they are in place, so nothing told before is missed. */
    onSync(fn: (sync: CallSync) => void): Promise<void>;
    onMode(fn: (mode: CallWindowMode) => void): Promise<void>;
    /** The system's close of the window (its title bar's, Alt+F4), held for the page to decide. */
    onClose(fn: () => void): Promise<void>;
    /** The window moved (a drag of the tile). */
    onMoved(fn: () => void): void;
    /**
     * Hung up: the window may go. `hangUp`: the main window did not take
     * the page's hang-up (or decline) -- it never told this page its
     * call, or it did not answer in time, reloading say -- so the shell
     * ends the call itself as the window goes, declining one ringing at us
     * (`'reject'`), else hanging it up.
     */
    done(hangUp: false | 'hangup' | 'reject'): Promise<void>;
    mini(on: boolean): Promise<void>;
    pin(on: boolean): Promise<void>;
    fullscreen(on?: boolean): Promise<boolean>;
    /** The tile to its nearest corner. */
    snap(): Promise<void>;
    /**
     * The tile dragged: by the mouse (Tauri's move, which follows the
     * pointer), or by a finger (`touch`: the shell's move for the touch that
     * is down, window_frame.rs `window_touch_move`; tao's never starts for a
     * finger).
     */
    drag(touch: boolean): Promise<void>;
    setTitle(title: string): void;
    /** What the display lets the shell do with the window; absent: everything. */
    displayCaps?(): Promise<DisplayCaps>;
}

/**
 * What a close of the window does to the call, as Signal Desktop and
 * Telegram Desktop have it: a call that is up (or connecting) asks first,
 * since one stray click would end it; one still ringing at us is declined
 * and one of ours still ringing out is called off, with no question; one
 * over is put away.
 */
export type CloseStep = 'confirm' | 'reject' | 'hangup' | 'dismiss' | 'close';

export function closeStep(c: Pick<Call, 'state' | 'direction'> | null): CloseStep {
    if (!c) return 'close';
    switch (c.state) {
        case 'ended':
        case 'failed':
            return 'dismiss';
        case 'ringing':
            return c.direction === 'incoming' ? 'reject' : 'hangup';
        case 'calling':
            return 'hangup';
        case 'connecting':
        case 'active':
            return 'confirm';
    }
}

/** Whether a key press toggles full screen: F11, or Cmd+Ctrl+F as macOS has it. */
export function fullscreenKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): boolean {
    if (e.key === 'F11' && !e.altKey && !e.metaKey && !e.ctrlKey) return true;
    return (e.key === 'f' || e.key === 'F') && e.metaKey && e.ctrlKey && !e.altKey;
}

/**
 * The call window's page: its one call, mirrored from the owner into its
 * store, its buttons sent there, and the window's mode and close.
 */
export class CallWindowPage extends Observable {
    readonly store: Store;
    readonly shell: CallWindowGuestShell;
    key = '';
    mode: CallWindowMode = { mini: false, pinned: false, fullscreen: false };
    /** The close is asking "End the call?". */
    confirming = false;
    /** The owner has told us the call at least once. */
    synced = false;
    #done = false;
    /** A hang-up (or decline) sent to the owner, waiting for the call it tells back as over. */
    #ending: { step: 'hangup' | 'reject'; timer: ReturnType<typeof setTimeout> } | null = null;
    #helloTimer: ReturnType<typeof setTimeout> | undefined;
    /** The shell can place the window (`DisplayCaps.can_place`): the pin and the snap. */
    canPlace = true;
    /** Set when the tile was put in its corner, so the move that causes is not taken for a drag. */
    #snappedAt = 0;
    #snapTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(store: Store, shell: CallWindowGuestShell) {
        super();
        this.store = store;
        this.shell = shell;
    }

    /**
     * Attach to the shell, mirror the call, and ask the owner for it. The
     * listeners are in place before the shell hears the page is up and
     * before the owner is asked, so the owner's answer cannot come to a
     * page not yet listening; and the owner is asked again until it
     * answers (a main window reloading under the call answers late), for
     * a window that never hears its call cannot end it there.
     */
    async start(): Promise<void> {
        this.store.mirrorCalls({ act: (key, action) => this.shell.act(key, action) });
        await Promise.all([
            this.shell.onSync((s) => this.#sync(s)),
            this.shell.onMode((m) => {
                this.mode = m;
                this.changed();
            }),
            this.shell.onClose(() => this.close()),
        ]);
        this.shell.onMoved(() => this.#moved());
        const [a, caps] = await Promise.all([this.shell.attach(), this.shell.displayCaps?.().catch(() => null) ?? null]);
        this.key = a.key;
        this.canPlace = caps?.can_place ?? true;
        this.mode = { mini: a.mini, pinned: a.pinned, fullscreen: a.fullscreen };
        this.changed();
        this.#hello(0);
    }

    /** Ask the owner for the call, and again after a wait while it has not answered. */
    #hello(round: number): void {
        clearTimeout(this.#helloTimer);
        if (this.synced || this.#done) return;
        this.shell.hello(this.key);
        if (round + 1 >= HELLO_ROUNDS) return;
        this.#helloTimer = setTimeout(() => this.#hello(round + 1), HELLO_AGAIN_MS);
    }

    get call(): Call | null {
        return this.store.state.calls[this.key] ?? null;
    }

    #sync(s: CallSync): void {
        if (s.key !== this.key) return;
        this.synced = true;
        clearTimeout(this.#helloTimer);
        this.store.setMirroredCalls(s.call ? { [s.key]: callOf(s.call) } : {}, s.engine);
        // A question about a call that is no longer up has no answer to wait for.
        if (this.confirming && closeStep(this.call) !== 'confirm') this.confirming = false;
        // The owner took the hang-up: the window goes, nothing left for the shell.
        if (this.#ending && (!s.call || callOver(s.call))) this.#release(false);
        this.changed();
    }

    /**
     * The window's close, asked by the system or the page: hang up as the
     * call stands, or ask first. A window the owner never told its call
     * does not know the call is not up, so it asks too.
     */
    close(): void {
        if (this.#done) return;
        const step = this.synced ? closeStep(this.call) : 'confirm';
        if (step === 'confirm') {
            this.confirming = true;
            if (this.mode.mini) void this.shell.mini(false);
            this.changed();
            return;
        }
        this.#end(step);
    }

    /** "End call" in the question. */
    confirmEnd(): void {
        this.confirming = false;
        this.#end('hangup');
    }

    /** "Cancel" in the question: the call goes on. */
    cancelClose(): void {
        this.confirming = false;
        this.changed();
    }

    /**
     * Carry out a close. A hang-up or a decline is sent to the owner, and
     * the window waits for the owner to tell the call over before it goes;
     * an owner that never told the call, or does not answer in time (its
     * page reloading), leaves the hang-up to the shell, which ends the
     * call as the window goes -- so a call ended here never goes on.
     */
    #end(step: Exclude<CloseStep, 'confirm'>): void {
        if (this.#done) return;
        this.#done = true;
        clearTimeout(this.#helloTimer);
        const ends = step === 'hangup' || step === 'reject';
        if (!this.synced) {
            this.#release(ends ? step : false);
            return;
        }
        if (step !== 'close' && this.call) this.shell.act(this.key, step);
        if (!ends || !this.call) {
            this.#release(false);
            return;
        }
        this.#ending = { step, timer: setTimeout(() => this.#release(step), HANGUP_ACK_MS) };
    }

    #release(hangUp: false | 'hangup' | 'reject'): void {
        if (this.#ending) clearTimeout(this.#ending.timer);
        this.#ending = null;
        void this.shell.done(hangUp).catch((err: unknown) => {
            this.#done = false;
            console.warn('anotherim: the call window did not close', err);
        });
    }

    act(action: string): void {
        if (!this.key) return;
        this.store.callAction(this.key, action);
    }

    setMini(on: boolean): void {
        void this.shell.mini(on);
    }

    setPinned(on: boolean): void {
        this.mode = { ...this.mode, pinned: on };
        this.changed();
        void this.shell.pin(on);
    }

    toggleFullscreen(on?: boolean): void {
        void this.shell.fullscreen(on).then((fullscreen) => {
            this.mode = { ...this.mode, fullscreen, mini: false };
            this.changed();
        });
    }

    /** A key in the window: F11 or Cmd+Ctrl+F toggles full screen, Esc leaves it. Answers whether it took the key. */
    onKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): boolean {
        if (fullscreenKey(e)) {
            this.toggleFullscreen();
            return true;
        }
        if (e.key === 'Escape' && this.mode.fullscreen) {
            this.toggleFullscreen(false);
            return true;
        }
        return false;
    }

    /** The tile is being dragged, by a finger when `touch`. */
    drag(touch = false): void {
        void this.shell.drag(touch).catch(() => undefined);
    }

    /** The window moved: a tile let go goes to its nearest corner once it rests. */
    #moved(): void {
        if (!this.mode.mini || !this.canPlace) return;
        if (Date.now() - this.#snappedAt < SNAP_SETTLE_MS) return;
        clearTimeout(this.#snapTimer);
        this.#snapTimer = setTimeout(() => {
            if (!this.mode.mini) return;
            this.#snappedAt = Date.now();
            void this.shell.snap().catch(() => undefined);
        }, SNAP_REST_MS);
    }

}

/** How often, and how far apart, the call window asks the owner for its call before it has heard it. */
export const HELLO_ROUNDS = 20;
export const HELLO_AGAIN_MS = 500;
/** How long a hang-up sent to the owner waits for the call told back as over before the shell ends it. */
export const HANGUP_ACK_MS = 2000;

/** How long the tile rests after a move before it goes to its corner. */
export const SNAP_REST_MS = 400;
/** How long after a snap the moves it causes are not taken for a drag. */
export const SNAP_SETTLE_MS = 600;

// -- the desktop shell ----------------------------------------------------

const SYNC = 'call-window://sync';
const ACTION = 'call-window://action';
const HELLO = 'call-window://hello';
const MODE = 'call-window://mode';
const CLOSE = 'call-window://close';
/** The window that owns the calls (page_windows.rs MAIN). */
const OWNER = 'main';

/** What goes over the wire of a sync: when it was said, so that it is known from a later one. */
type SentSync = CallSync & { at: number };

/**
 * Sends each sync with its place in time. The shell carries every event on
 * a thread of its own, so two sent one after the other may come the other
 * way round, and the older would then stand until the call changes next: a
 * shared screen named with no picture. By the clock, so a main window that
 * loaded its page again goes on after its last one.
 */
export function stampSync(): (sync: CallSync) => SentSync {
    let last = 0;
    return (sync) => ({ ...sync, at: (last = Math.max(last + 1, Date.now())) });
}

/** Further back than this a sync is no late one: the clock was set back. */
const LATE_MS = 10_000;

/** `fn` for each sync but one that comes after a later one. */
export function inOrder(fn: (sync: CallSync) => void): (sync: SentSync) => void {
    let last = 0;
    return ({ at, ...sync }) => {
        if (at < last && last - at < LATE_MS) return;
        last = at;
        fn(sync);
    };
}

const stamp = stampSync();

export const tauriCallHost: CallWindowHostShell = {
    async open(spec) {
        const { invoke } = await import('@tauri-apps/api/core');
        return invoke<string>('call_window_open', spec);
    },
    async raise(key) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('call_window_raise', { key });
    },
    async rang(key) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('call_window_rang', { key });
    },
    async close(key) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('call_window_close', { key });
    },
    sync(label, sync) {
        const sent = stamp(sync);
        void import('@tauri-apps/api/event').then(({ emitTo }) => emitTo(label, SYNC, sent)).catch((err: unknown) => console.warn('anotherim: the call window was not told', err));
    },
    onAction(fn) {
        void import('@tauri-apps/api/event').then(({ listen }) => listen<{ key: string; action: string }>(ACTION, (e) => fn(e.payload.key, e.payload.action)));
    },
    onHello(fn) {
        void import('@tauri-apps/api/event').then(({ listen }) => listen<{ key: string }>(HELLO, (e) => fn(e.payload.key)));
    },
    async screenParent(key) {
        const { invoke } = await import('@tauri-apps/api/core');
        return invoke<string>('call_window_parent', { key }).catch(() => '');
    },
    async notice(key, title, body) {
        const { invoke } = await import('@tauri-apps/api/core');
        if (await invoke<boolean>('call_window_shown', { key }).catch(() => true)) return;
        await invoke('notify_show', { key: `call-notice:${key}`, title, body, silent: true });
    },
};

export function tauriCallGuest(): CallWindowGuestShell {
    const invoke = async <T>(cmd: string, args?: Record<string, unknown>) => (await import('@tauri-apps/api/core')).invoke<T>(cmd, args);
    const listenHere = async <T>(event: string, fn: (payload: T) => void): Promise<void> => {
        const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
        // To this window alone: the owner emits to its label.
        await getCurrentWebviewWindow().listen<T>(event, (e) => fn(e.payload));
    };
    const emitOwner = (event: string, payload: unknown) => {
        void import('@tauri-apps/api/event').then(({ emitTo }) => emitTo(OWNER, event, payload)).catch((err: unknown) => console.warn('anotherim: the main window was not told', err));
    };
    return {
        attach: () => invoke('call_window_attach'),
        hello: (key) => emitOwner(HELLO, { key }),
        act: (key, action) => emitOwner(ACTION, { key, action }),
        onSync: (fn) => listenHere<SentSync>(SYNC, inOrder(fn)),
        onMode: (fn) => listenHere<CallWindowMode>(MODE, fn),
        onClose: (fn) => listenHere<null>(CLOSE, () => fn()),
        onMoved(fn) {
            void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().onMoved(() => fn()));
        },
        done: (hangUp) => invoke('call_window_done', hangUp ? { hangUp: true, action: hangUp } : { hangUp: false }),
        mini: (on) => invoke('call_window_mini', { on }),
        pin: (on) => invoke('call_window_pin', { on }),
        fullscreen: (on) => invoke<boolean>('call_window_fullscreen', on === undefined ? {} : { on }),
        snap: () => invoke('call_window_snap'),
        async drag(touch) {
            // A finger: tao's move takes the pointer, not the touch.
            if (touch) return invoke<void>('window_touch_move');
            const { getCurrentWindow } = await import('@tauri-apps/api/window');
            await getCurrentWindow().startDragging();
        },
        setTitle(title) {
            void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title)).catch(() => undefined);
        },
        displayCaps: () => invoke<DisplayCaps>('display_caps'),
    };
}
