import type { Store } from './store.js';
import type { AccountXmlConsoleEvent } from '../protocol/generated/api.js';
import type { XmlConsoleBacklogEntry, XmlConsoleReply } from '../protocol/api.js';
import type { ConsoleSource } from './xml-console.js';
import { androidShell } from './android-shell.js';
import { xmlConsoleDock } from './xml-console-dock.js';
import { t } from '../i18n/index.js';
import { bodyHeaders } from '../protocol/tauri-transport.js';
import { errorText } from './observable.js';

/**
 * The XML console in a window of its own (the user, 2026-10-02: "I guess XML
 * console should be separate window, no?"). Since 2026-10-25 the console
 * lives in the main window, docked beside the chat or over it on a phone
 * (`state/xml-console-dock.ts`); its own window is what the docked
 * console's Pop out makes, on a desktop, for a second screen.
 *
 * - **Desktop (Tauri):** the shell makes a second native window,
 *   `xml-console-<hash>` (src-tauri/src/console_window.rs), loading this
 *   page as `?view=xml-console&acc=...`, which draws the console alone
 *   (`console-window.ts`). That window has no backend: its page attaches to
 *   the shell with a channel (`xml_console_attach`), the shell turns the
 *   account's console on and sends its `account <XmlConsole>` frames down
 *   the channel; the window closing turns it off, and the main window
 *   closing closes it. Opening it again focuses it.
 * - **Browser:** a popup of the same page, fed by this window over a
 *   `BroadcastChannel` named for that one popup ([`PopupHost`] here, the
 *   popup's [`BridgeSource`]): the popup asks for the console on and off,
 *   this window -- which has the backend -- does it and passes the events
 *   on. This window going says goodbye and the popup closes.
 * - **Android:** no other window; the console stays where it is.
 *
 * The backend has one console switch per account, so the docked capture is
 * stopped -- and its "off" answered -- before the window turns it on. A
 * window that would not open (a blocked popup, the shell refusing) leaves
 * the console docked, recording again from then.
 */

/** The console window's size, as it was last, in this browser's storage. */
export const SIZE_KEY = 'anotherim.xmlConsole.size';

export function storedSize(): { width: number; height: number } | null {
    try {
        const v = JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null') as { width?: unknown; height?: unknown } | null;
        const width = Number(v?.width);
        const height = Number(v?.height);
        return width > 0 && height > 0 ? { width: Math.round(width), height: Math.round(height) } : null;
    } catch {
        return null;
    }
}

export function keepSize(width: number, height: number): void {
    if (!(width > 0 && height > 0)) return;
    try {
        localStorage.setItem(SIZE_KEY, JSON.stringify({ width: Math.round(width), height: Math.round(height) }));
    } catch {
        // Not kept; the next window opens at the default size.
    }
}

/** What the popup says to the window that opened it. */
export type ToHost = { t: 'open' } | { t: 'close' };
/** What that window says to the popup; `state` carries the backend's backlog (`XmlConsoleReply`). */
export type ToPopup =
    | { t: 'state'; enabled: boolean; error?: string; backlog?: XmlConsoleBacklogEntry[] }
    | { t: 'event'; e: AccountXmlConsoleEvent }
    | { t: 'bye' };

/** A reply's backlog as an array, whatever came (an older backend sends none). */
function backlogOf(r: unknown): XmlConsoleBacklogEntry[] {
    const b = (r as { backlog?: unknown } | null)?.backlog;
    return Array.isArray(b) ? (b as XmlConsoleBacklogEntry[]) : [];
}

/** The part of a BroadcastChannel the bridge uses. */
export interface Port {
    postMessage(m: unknown): void;
    onmessage: ((ev: MessageEvent) => void) | null;
    close(): void;
}

/** The channel's name for one popup. */
export function channelName(id: string): string {
    return `anotherim.xml-console.${id}`;
}

/** Tauri's `invoke`, narrowed. */
export type Invoke = (
    cmd: string,
    args?: Record<string, unknown> | Uint8Array,
    options?: { headers: Record<string, string> },
) => Promise<unknown>;

/** What opening the console reaches for, apart for the tests. */
export interface OpenEnv {
    android: boolean;
    tauri: boolean;
    invoke: Invoke;
    open: (url: string, name: string, features: string) => Window | null;
    channel: (name: string) => Port;
    /** This page's address, for the popup's. */
    href: string;
    newId: () => string;
    /** Where this page's going is heard (pagehide). */
    win: Pick<Window, 'addEventListener'>;
}

export function defaultOpenEnv(): OpenEnv {
    return {
        android: androidShell() !== null,
        tauri: typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis,
        invoke: async (cmd, args) => (await import('@tauri-apps/api/core')).invoke(cmd, args),
        open: (url, name, features) => window.open(url, name, features),
        channel: (name) => new BroadcastChannel(name),
        href: location.href,
        newId: () =>
            typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36),
        win: window,
    };
}

/** The address of the console-only page for an account (`console-window.ts` reads it). */
export function consoleUrl(href: string, acc: string, ch?: string): string {
    const u = new URL(href);
    const q = new URLSearchParams({ view: 'xml-console', acc });
    if (ch) q.set('ch', ch);
    u.search = q.toString();
    u.hash = '';
    return u.toString();
}

/** The window's title, in the page's language. */
export function consoleTitle(acc: string): string {
    return t('XML console — {account}', { account: acc });
}

export type Opened = 'window' | 'popup' | 'dock';

/** The browser popups open now, by account. */
const popups = new Map<string, PopupHost>();
/** The pages whose going is listened for already. */
const hooked = new WeakSet<object>();

/** Whether the console can go to a window of its own here: anywhere but the Android app. */
export function canPopOut(env: Pick<OpenEnv, 'android'> = { android: androidShell() !== null }): boolean {
    return !env.android;
}

/**
 * Pop the account's XML console out to its own window, the docked capture
 * stopped first (see the header); docked again where the window would not
 * open. Says which.
 */
export async function popOutXmlConsole(store: Store, acc: string, env: OpenEnv = defaultOpenEnv()): Promise<Opened> {
    const dock = xmlConsoleDock(store);
    const docked = (): Opened => {
        dock.open(acc);
        return 'dock';
    };
    if (!canPopOut(env)) return docked();
    if (dock.acc === acc) await dock.stop();
    const size = storedSize();
    if (env.tauri) {
        try {
            // Made, or the one that is open focused: the shell's to decide.
            await env.invoke('xml_console_window', { acc, title: consoleTitle(acc), width: size?.width ?? null, height: size?.height ?? null });
            return 'window';
        } catch (err) {
            console.warn('anotherim: the XML console window did not open; docked instead', err);
            return docked();
        }
    }
    const open = popups.get(acc);
    if (open && !open.closed) {
        open.focus();
        return 'popup';
    }
    open?.dispose();
    const id = env.newId();
    const w = size?.width ?? 900;
    const h = size?.height ?? 640;
    const win = env.open(consoleUrl(env.href, acc, id), `anotherim-xml-console-${id}`, `popup,width=${w},height=${h}`);
    if (!win) return docked();
    const host = new PopupHost(store.api, acc, win, env.channel(channelName(id)), () => {
        if (popups.get(acc) === host) popups.delete(acc);
    });
    popups.set(acc, host);
    if (!hooked.has(env.win)) {
        hooked.add(env.win);
        env.win.addEventListener('pagehide', (e: Event) => {
            if ((e as PageTransitionEvent).persisted) return;
            closeConsolePopups();
        });
    }
    return 'popup';
}

/** Every popup told to close, and its console turned off: this page is going. */
export function closeConsolePopups(): void {
    for (const host of [...popups.values()]) host.bye();
    popups.clear();
}

/**
 * The opening window's half of a popup: the console turned on when the
 * popup asks (and its events passed on), off when it asks or is gone.
 */
export class PopupHost {
    readonly acc: string;
    readonly win: Window;
    #source: ConsoleSource;
    #port: Port;
    #off: (() => void) | null = null;
    #watch: ReturnType<typeof setInterval>;
    #gone: () => void;
    #disposed = false;

    constructor(source: ConsoleSource, acc: string, win: Window, port: Port, gone: () => void = () => {}, pollMs = 1000) {
        this.acc = acc;
        this.win = win;
        this.#source = source;
        this.#port = port;
        this.#gone = gone;
        port.onmessage = (ev) => void this.#take(ev.data as ToHost);
        // A popup that went without a word (closed mid-load, crashed).
        this.#watch = setInterval(() => {
            if (this.closed) this.dispose();
        }, pollMs);
    }

    get closed(): boolean {
        try {
            return this.win.closed;
        } catch {
            return true;
        }
    }

    focus(): void {
        try {
            this.win.focus();
        } catch {
            // Gone between the check and the focus.
        }
    }

    async #take(m: ToHost): Promise<void> {
        if (this.#disposed || !m || typeof m !== 'object') return;
        if (m.t === 'open') {
            if (!this.#off) this.#off = this.#source.onXmlConsole(this.acc, (e) => this.#post({ t: 'event', e }));
            try {
                const r = await this.#source.accountXmlConsole(this.acc, true);
                this.#post({ t: 'state', enabled: r?.enabled === undefined ? true : !!Number(r.enabled), backlog: backlogOf(r) });
            } catch (err) {
                this.#post({ t: 'state', enabled: false, error: errorText(err) });
            }
        } else if (m.t === 'close') {
            this.#stop();
        }
    }

    #post(m: ToPopup): void {
        try {
            this.#port.postMessage(m);
        } catch {
            // The channel is closed: this host is being disposed.
        }
    }

    #stop(): void {
        if (!this.#off) return;
        this.#off();
        this.#off = null;
        this.#source.accountXmlConsole(this.acc, false).catch(() => {});
    }

    /** The popup told to close, then this host gone. */
    bye(): void {
        this.#post({ t: 'bye' });
        this.dispose();
    }

    dispose(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        clearInterval(this.#watch);
        this.#stop();
        this.#port.onmessage = null;
        this.#port.close();
        this.#gone();
    }
}

/**
 * The popup's half: a console source that asks the opening window, over the
 * channel, and hears its events from there. Told goodbye, it closes the
 * popup.
 */
export class BridgeSource implements ConsoleSource {
    #port: Port;
    #fns = new Set<(e: AccountXmlConsoleEvent) => void>();
    #waiting: ((m: Extract<ToPopup, { t: 'state' }>) => void) | null = null;
    #timeoutMs: number;
    #onBye: () => void;

    constructor(port: Port, opts: { timeoutMs?: number; onBye?: () => void } = {}) {
        this.#port = port;
        this.#timeoutMs = opts.timeoutMs ?? 10_000;
        this.#onBye = opts.onBye ?? (() => window.close());
        port.onmessage = (ev) => this.#take(ev.data as ToPopup);
    }

    #take(m: ToPopup): void {
        if (!m || typeof m !== 'object') return;
        if (m.t === 'event') for (const fn of [...this.#fns]) fn(m.e);
        else if (m.t === 'state') {
            const w = this.#waiting;
            this.#waiting = null;
            w?.(m);
        } else if (m.t === 'bye') this.#onBye();
    }

    onXmlConsole(_acc: string, fn: (e: AccountXmlConsoleEvent) => void): () => void {
        this.#fns.add(fn);
        return () => this.#fns.delete(fn);
    }

    accountXmlConsole(_acc: string, enabled: boolean): Promise<XmlConsoleReply> {
        if (!enabled) {
            this.#port.postMessage({ t: 'close' } satisfies ToHost);
            return Promise.resolve({ enabled: false });
        }
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#waiting = null;
                reject(new Error(t('The window that opened this console is not answering.')));
            }, this.#timeoutMs);
            this.#waiting = (m) => {
                clearTimeout(timer);
                if (m.error) reject(new Error(m.error));
                else resolve({ enabled: m.enabled, backlog: backlogOf(m) });
            };
            this.#port.postMessage({ t: 'open' } satisfies ToHost);
        });
    }

    close(): void {
        this.#port.onmessage = null;
        this.#port.close();
    }
}

/** The part of Tauri's `Channel` the console window uses. */
export interface ShellChannel {
    onmessage: (frame: string) => void;
}

/**
 * The desktop console window's source: the shell, which turns the console
 * on when this attaches a channel and sends the account's events down it
 * as the backend's own frames.
 */
export class TauriConsoleSource implements ConsoleSource {
    #invoke: Invoke;
    #makeChannel: () => Promise<ShellChannel>;
    #fns = new Set<(e: AccountXmlConsoleEvent) => void>();

    constructor(
        invoke: Invoke = async (cmd, args, options) => (await import('@tauri-apps/api/core')).invoke(cmd, args, options),
        makeChannel: () => Promise<ShellChannel> = async () => {
            const { Channel } = await import('@tauri-apps/api/core');
            return new Channel<string>();
        },
    ) {
        this.#invoke = invoke;
        this.#makeChannel = makeChannel;
    }

    onXmlConsole(_acc: string, fn: (e: AccountXmlConsoleEvent) => void): () => void {
        this.#fns.add(fn);
        return () => this.#fns.delete(fn);
    }

    async accountXmlConsole(_acc: string, enabled: boolean): Promise<XmlConsoleReply> {
        if (!enabled) {
            await this.#invoke('xml_console_detach');
            return { enabled: false };
        }
        const ch = await this.#makeChannel();
        ch.onmessage = (frame) => this.#frame(frame);
        // `{acc, enabled, backlog}`: the shell passes the backend's backlog on.
        const r = (await this.#invoke('xml_console_attach', { events: ch })) as { enabled?: unknown; backlog?: unknown } | null;
        return { enabled: r?.enabled === undefined ? true : !!Number(r.enabled), backlog: backlogOf(r) };
    }

    /**
     * Save the console's text through the shell (`file_save`, the window's
     * own save dialog): the one other command the console window may ask
     * (capabilities/xml-console.json). The path it went to.
     */
    async save(name: string, bytes: Uint8Array): Promise<string> {
        return String((await this.#invoke('file_save', bytes, { headers: bodyHeaders(name, bytes) })) ?? '');
    }

    #frame(frame: string): void {
        try {
            const f = JSON.parse(frame) as unknown[];
            if (f[0] !== 'event' || f[1] !== 'account' || f[2] !== 'XmlConsole' || !f[3] || typeof f[3] !== 'object') return;
            for (const fn of [...this.#fns]) fn(f[3] as AccountXmlConsoleEvent);
        } catch (err) {
            console.error('anotherim: unparseable console frame from the shell', err);
        }
    }
}
