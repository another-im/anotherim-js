import type { Store } from './store.js';
import { Observable } from './observable.js';
import { XmlConsole } from './xml-console.js';
import { androidShell } from './android-shell.js';
import { settingsGate } from './settings-gate.js';
import { registerDialogMeta, type DialogMeta } from './dialogs.js';
import { localGet, localSet } from './local.js';

/*
 * The main window's XML console: attached like a room's member list, full
 * screen on a phone, and capturing in the background while hidden.
 *
 * Two things kept apart here: the capture -- one account's `XmlConsole`,
 * taking the stream into its ring (2000 elements, 4 Mi characters of text,
 * `CONSOLE_CAP`/`CONSOLE_TEXT_CAP`) from `open` until `stop` -- and whether
 * it is on screen (`shown`). Hiding it (its minimize button, Esc, the
 * Android back gesture) leaves the capture running; the shell's chip says so
 * and brings it back with its log intact; Stop ends it. One account's at a
 * time: opening another account's console stops the first's.
 *
 * Where it is drawn is the shell's (views/attached-columns.ts): a column docked at
 * the window's right edge, beside the chat and the details column, while the
 * window has room for it (CONSOLE_MIN_WIDTH) -- an Android tablet's too --
 * else the whole window over the app, always on a phone. On the desktop it may still be
 * popped out to a window of its own (`state/xml-console-window.ts`), which
 * takes the stream over: this capture stops first, since the backend has
 * one console switch per account and the window turns it on.
 */

/** The docked column's width, as it was last, in this browser's storage. */
export const WIDTH_KEY = 'anotherim.xmlConsole.width';
/** The narrowest the docked column goes; with less room than this it is drawn over the window. */
export const CONSOLE_MIN_WIDTH = 320;
/** The docked column's width until it is dragged. */
export const CONSOLE_DEFAULT_WIDTH = 380;

/**
 * The console as a dialog (state/dialogs.ts): the card over the window, the
 * column at the edge, and Pop out's window of its own. Up, it is the
 * `console` slot's (state/ui.ts `attached`) whether it docks or not: with
 * no room for its narrowest it is drawn over the window instead, the same
 * element over the same capture.
 */
export const XML_CONSOLE_META: DialogMeta = {
    surfaces: ['modal', 'attached', 'window'],
    width: '1000px',
    height: '90%',
    slot: 'console',
    columnMin: CONSOLE_MIN_WIDTH,
    noRoom: 'modal',
    autoAnyWidth: true,
};
registerDialogMeta('xml-console', XML_CONSOLE_META);

function storedWidth(): number {
    const n = Number(localGet(WIDTH_KEY));
    return Number.isFinite(n) && n > 0 ? n : CONSOLE_DEFAULT_WIDTH;
}

export class XmlConsoleDock extends Observable {
    #console: XmlConsole | null = null;
    #width = storedWidth();
    #store: Store;

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** The capture, while there is one (recording, or stopped by the backend's failure). */
    get console(): XmlConsole | null {
        return this.#console;
    }

    /** The account whose stream is captured; '' for none. */
    get acc(): string {
        return this.#console?.acc ?? '';
    }

    /** Taking the stream: between `open` and `stop`, shown or not. */
    get recording(): boolean {
        return !!this.#console?.running;
    }

    /** On screen: docked, or over the window (the `console` slot taken). */
    get shown(): boolean {
        return !!this.#store.ui.attached('console') && !!this.#console;
    }

    /** The docked column's width in CSS pixels, as the reader last dragged it. */
    get width(): number {
        return this.#width;
    }

    setWidth(px: number): void {
        const w = Math.round(Math.max(CONSOLE_MIN_WIDTH, px));
        if (w === this.#width) return;
        this.#width = w;
        this.#store.ui.setColumnWidth('console', w);
        localSet(WIDTH_KEY, String(w));
        this.changed();
    }

    /** Show the account's console, capturing from now if it was not already (another account's stopped). */
    open(acc: string): void {
        if (!acc) return;
        // Every stanza is read and written here, a new password too: behind the app's PIN on Android.
        const gate = settingsGate(this.#store);
        if (gate.locked) {
            void gate.ask().then((ok) => ok && this.open(acc));
            return;
        }
        if (this.#console && this.#console.acc !== acc) void this.stop();
        if (!this.#console) {
            const c = new XmlConsole(this.#store.api, acc);
            this.#console = c;
            // Its traffic is told to whoever draws it (the console, the
            // chip), not through here: the shell redraws on this one's word.
            void c.open();
        }
        const ui = this.#store.ui;
        ui.attach('xml-console', { acc });
        // The room the window leaves is counted with the width as dragged.
        ui.setColumnWidth('console', this.#width);
        this.changed();
    }

    /** Off the screen; the capture goes on. */
    hide(): void {
        if (!this.#store.ui.attached('console')) return;
        this.#store.ui.detach('console');
        this.changed();
    }

    /** Where the console is opened from (the account menu): shown and on that account it hides, otherwise it shows. */
    toggle(acc: string): void {
        if (this.shown && this.acc === acc) this.hide();
        else this.open(acc);
    }

    /** End the capture and take the console down; its log goes with it. Resolves when the backend has heard. */
    async stop(): Promise<void> {
        const c = this.#console;
        if (!c) return;
        this.#console = null;
        this.#store.ui.detach('console');
        this.changed();
        await c.close();
    }
}

export function xmlConsoleDock(store: Store): XmlConsoleDock {
    return store.feature('xml-console-dock', (s) => new XmlConsoleDock(s));
}

/** Whether Pop out has no place: a phone's window or the Android app, which has no windows (docking is state/dialogs.ts's). */
export function consoleFullScreen(): boolean {
    if (androidShell() !== null) return true;
    const mm = typeof window === 'undefined' ? undefined : window.matchMedia;
    return typeof mm === 'function' && mm.call(window, '(max-width: 720px)').matches;
}
