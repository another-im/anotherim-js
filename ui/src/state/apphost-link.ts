import { t } from '../i18n/index.js';
import { androidShell, androidCallbacks } from './android-shell.js';
import { XDC_FRAME_PAGE, bundleXdc, isInstance } from '../protocol/webxdc.js';
import { XDC_RELAY_PAGE, isXdcOrigin, randomName, xdcOrigin } from '../protocol/xdc-origin.js';
import { Joiner, MAX_JOINED, base64ToBytes, pieces } from '../apphost/protocol.js';
import { WEB_FRAME_PAGE, webFrameOk } from '../protocol/webapp.js';
import { site } from './site.js';
import { localJson, localSetJson } from './local.js';
import { XDC_ORIGINS_KEY } from './local-keys.js';
import { askOrigin } from './xdc-origin.js';
import { writeWebappLine } from './webapp-log.js';

/*
 * The main page's way to an app's chrome (docs/webxdc.md, CONTRACT of
 * webapps-1212): `open` a chrome for an instance, `send` it JSON strings,
 * hear its own, `close` it. Three of them:
 *
 * - `tauri`: the desktop shell's app window (`apphost_files`,
 *   `apphost_open`, `apphost_send`, `apphost_close`; events
 *   `apphost://message` and `apphost://closed` to this window);
 * - `android`: the Android shell's AppHostActivity (`AndroidShell.appHost*`,
 *   `window.__anotherAppHostMessage` / `__anotherAppHostClosed`);
 * - `direct`: a browser tab or the mock: the chrome is a dialog of this
 *   page (views/apphost-dialog.ts), the app one document (`bundleXdc`)
 *   the chrome writes into the sandboxed loader page `xdc-frame.html`, or,
 *   where the deployment has a host for it, served from an origin of its own
 *   (`ownOrigin`).
 */

/** One file of an app as a shell takes it. */
export interface AppFile {
    name: string;
    mime: string;
    /** Base64. */
    data: string;
}

export interface AppHostSpec {
    /** `instanceId`'s 32 hex digits. */
    instance: string;
    kind: 'xdc' | 'web';
    title: string;
    files?: AppFile[];
    /** With `ownOrigin`: what the page kept for the app while it stood in for its storage. */
    storage?: Record<string, string>;
    /** Called once that is on the app's origin. */
    moved?: () => void;
    /** Kind web: the https page. */
    url?: string;
    width?: number;
    height?: number;
    /**
     * The desktop shell: lay the chrome as a webview of this window over
     * this rectangle (the side pane's, CSS px of the page) rather than open
     * a window. Refused `attached unsupported` where it cannot be.
     */
    attach?: { x: number; y: number; width: number; height: number };
    /**
     * The app's log is watched (Enable logging on): the shell hooks the
     * app's webview and sends its lines (`apphost://log`,
     * `__anotherAppHostLog`), written as they come (state/webapp-log.ts).
     */
    log?: boolean;
}

export interface AppHostLink {
    /** Which host: `direct`'s frame has no origin of its own (storage is stood in for). */
    readonly kind: 'direct' | 'tauri' | 'android';
    /** Open a chrome; its label. */
    open(spec: AppHostSpec): Promise<string>;
    send(label: string, message: string): void;
    close(label: string): void;
    onMessage(label: string, cb: (message: string) => void): () => void;
    onClosed(label: string, cb: () => void): () => void;
    /** Bring an open chrome to the front, where the host can. */
    focus?(label: string): void;
    /** Whether the instance runs on an origin of its own, with the engine's own storage; absent: it does not. Throws where it lives on one that does not answer. */
    ownOrigin?(instance: string): Promise<boolean>;
    /** Forget every app's storage on this device (Start over). */
    forgetAll?(): Promise<void>;
    /** Forget one instance's storage (a web app's contact forgotten); refused while it is open. */
    forget?(instance: string): Promise<void>;
    /** Whether the shell can lay a chrome over the pane (`attach`); absent: never. */
    docks?(): Promise<boolean>;
    /** An attached chrome: move it over the pane's rectangle, or hide it. */
    place?(label: string, rect: { x: number; y: number; width: number; height: number }, visible: boolean): void;
    /** An attached chrome to a window of its own, as it is: nothing is loaded again. `front` false: the page keeps the front and the keyboard. */
    detach?(label: string, front: boolean): Promise<void>;
    /** A window's chrome back over the pane, as it is. */
    reattach?(label: string, attach: { x: number; y: number; width: number; height: number }): Promise<void>;
}

/** The desktop shell's answer when it cannot lay a webview over the page. */
export const ATTACHED_UNSUPPORTED = 'attached unsupported';

/** The shell's answer when the app runs from another of our windows, which it has brought to the front. */
export const APP_ELSEWHERE = 'open from another window';

/** Messages held for a chrome that is not named yet, at most. */
const MAX_EARLY = 100;

/** Per-label listeners, shared by every link. */
class Listeners {
    #messages = new Map<string, Set<(m: string) => void>>();
    #closed = new Map<string, Set<() => void>>();
    /** A long message comes in pieces (`pieces`), per chrome. */
    #joiners = new Map<string, Joiner>();

    /** Opens under way, and what chrome nobody listens to yet said meanwhile. */
    #opening = 0;
    #early = new Map<string, string[]>();

    /**
     * Run `open` and answer its label. A chrome may speak before the shell
     * has answered who it is, and it says `ready` once: what an unknown one
     * says meanwhile waits for its listener. Another window's app is heard
     * here too, and forgotten once no open is under way.
     */
    async opening(open: () => Promise<string>): Promise<string> {
        this.#opening++;
        let mine = '';
        try {
            return (mine = await open());
        } finally {
            this.#opening--;
            if (!this.#opening) for (const label of [...this.#early.keys()]) if (label !== mine) this.#early.delete(label);
        }
    }

    onMessage(label: string, cb: (m: string) => void): () => void {
        const set = this.#messages.get(label) ?? new Set();
        set.add(cb);
        this.#messages.set(label, set);
        const early = this.#early.get(label);
        this.#early.delete(label);
        // Once the caller has taken the label for its own.
        if (early) queueMicrotask(() => early.forEach((m) => this.message(label, m)));
        return () => set.delete(cb);
    }

    onClosed(label: string, cb: () => void): () => void {
        const set = this.#closed.get(label) ?? new Set();
        set.add(cb);
        this.#closed.set(label, set);
        return () => set.delete(cb);
    }

    message(label: string, m: string): void {
        const set = this.#messages.get(label);
        if (!set?.size) {
            const early = this.#early.get(label) ?? [];
            if (this.#opening && early.length < MAX_EARLY) this.#early.set(label, [...early, m]);
            return;
        }
        let joiner = this.#joiners.get(label);
        if (!joiner) this.#joiners.set(label, (joiner = new Joiner(MAX_JOINED)));
        const whole = joiner.take(m);
        if (whole !== null) for (const cb of [...set]) cb(whole);
    }

    closed(label: string): void {
        const set = this.#closed.get(label);
        this.#early.delete(label);
        this.#messages.delete(label);
        this.#closed.delete(label);
        this.#joiners.delete(label);
        for (const cb of [...(set ?? [])]) cb();
    }
}

/** How much of an app's files go in one `apphost_files` call: a big app is handed over in parts. */
const FILES_PART = 8 * 1024 * 1024;

/** Files split into parts of at most FILES_PART base64 characters (one file bigger than that is a part alone). */
export function fileParts(files: AppFile[]): AppFile[][] {
    const parts: AppFile[][] = [];
    let part: AppFile[] = [];
    let size = 0;
    for (const f of files) {
        if (part.length && size + f.data.length > FILES_PART) {
            parts.push(part);
            part = [];
            size = 0;
        }
        part.push(f);
        size += f.data.length;
    }
    if (part.length) parts.push(part);
    return parts;
}

/** A label the desktop shell answered: `app-N`, else refused. */
function appLabel(label: unknown): string {
    if (typeof label !== 'string' || !/^app-\d+$/.test(label)) throw new Error(`the shell answered no app window: ${String(label)}`);
    return label;
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
type Listen = (event: string, cb: (e: { payload: unknown }) => void) => Promise<() => void>;

/** The desktop shell's app windows. `load` is for the tests. */
export function tauriLink(
    load: () => Promise<{ invoke: Invoke; listen: Listen }> = async () => {
        const [{ invoke }, { listen }] = await Promise.all([import('@tauri-apps/api/core'), import('@tauri-apps/api/event')]);
        return { invoke: invoke as Invoke, listen: listen as Listen };
    },
): AppHostLink {
    const l = new Listeners();
    const api = load().then(async (a) => {
        await a.listen('apphost://message', (e) => {
            const p = e.payload as { label?: unknown; message?: unknown } | null;
            if (p && typeof p.label === 'string' && typeof p.message === 'string') l.message(p.label, p.message);
        });
        // A watched app's line for the log, formatted and bounded by the shell (apphost_log.rs).
        await a.listen('apphost://log', (e) => {
            const p = e.payload as { level?: unknown; line?: unknown } | null;
            if (p && typeof p.level === 'string' && typeof p.line === 'string') writeWebappLine(p.level, p.line);
        });
        await a.listen('apphost://closed', (e) => {
            const p = e.payload as { label?: unknown } | null;
            if (p && typeof p.label === 'string') l.closed(p.label);
        });
        return a;
    });
    const report = (what: string) => (err: unknown) => console.error(`anotherim: apphost ${what} failed`, err);
    // One call at a time: the shell runs each on a thread of its own, and two at once could overtake.
    let sending: Promise<unknown> = Promise.resolve();
    return {
        kind: 'tauri',
        async open(spec) {
            const { invoke } = await api;
            for (const files of fileParts(spec.files ?? [])) await invoke('apphost_files', { instance: spec.instance, files });
            return l.opening(async () => appLabel(await invoke('apphost_open', {
                instance: spec.instance,
                kind: spec.kind,
                title: spec.title,
                ...(spec.url ? { url: spec.url } : {}),
                ...(spec.width ? { width: spec.width } : {}),
                ...(spec.height ? { height: spec.height } : {}),
                ...(spec.attach ? { attach: spec.attach } : {}),
                ...(spec.log ? { log: true } : {}),
            })));
        },
        docks: () => api.then(({ invoke }) => invoke('apphost_docks')).then((yes) => yes === true),
        place(label, rect, visible) {
            void api.then(({ invoke }) => invoke('apphost_place', { label, ...rect, visible })).catch(report('place'));
        },
        async detach(label, front) {
            const { invoke } = await api;
            await invoke('apphost_detach', { label, front });
        },
        async reattach(label, attach) {
            const { invoke } = await api;
            await invoke('apphost_reattach', { label, attach });
        },
        send(label, message) {
            for (const piece of pieces(message)) sending = sending.then(() => api).then(({ invoke }) => invoke('apphost_send', { label, message: piece })).catch(report('send'));
        },
        close(label) {
            void api.then(({ invoke }) => invoke('apphost_close', { label })).catch(report('close'));
        },
        // Open pressed on an app that runs: its window to the front (an
        // attached one is over its pane already). Without it a window that
        // opened behind the page stayed there, and Open did nothing.
        focus(label) {
            void api.then(({ invoke }) => invoke('apphost_focus', { label })).catch(report('focus'));
        },
        // The apps' webview storage (`apphost_forget_all`, main windows only).
        async forgetAll() {
            await (await api).invoke('apphost_forget_all');
        },
        async forget(instance) {
            await (await api).invoke('apphost_forget', { instance });
        },
        onMessage: (label, cb) => l.onMessage(label, cb),
        onClosed: (label, cb) => l.onClosed(label, cb),
    };
}

/** What AndroidShell gains for app hosting (CONTRACT: same JSON as the desktop commands). */
export interface AndroidAppHost {
    /** '' or why they were refused. */
    appHostFiles(json: string): string;
    /** `{"label": …}` or `{"error": …}` as JSON. */
    appHostOpen(json: string): string;
    appHostSend(label: string, message: string): void;
    appHostClose(label: string): void;
    /** '' or the refusal's words. */
    appHostForget?(instance: string): string;
    appHostForgetAll?(): void;
}

/** The Android shell's AppHostActivity. */
export function androidLink(shell: AndroidAppHost, callbacks: Record<string, unknown> = androidCallbacks() as unknown as Record<string, unknown>): AppHostLink {
    const l = new Listeners();
    callbacks.__anotherAppHostMessage = (label: unknown, message: unknown) => {
        if (typeof label === 'string' && typeof message === 'string') l.message(label, message);
    };
    callbacks.__anotherAppHostClosed = (label: unknown) => {
        if (typeof label === 'string') l.closed(label);
    };
    // A watched app's line for the log (AppHostActivity's hooks, WebAppLog.kt).
    callbacks.__anotherAppHostLog = (_label: unknown, level: unknown, line: unknown) => {
        if (typeof level === 'string' && typeof line === 'string') writeWebappLine(level, line);
    };
    return {
        kind: 'android',
        async open(spec) {
            for (const files of fileParts(spec.files ?? [])) {
                const why = shell.appHostFiles(JSON.stringify({ instance: spec.instance, files }));
                // Not opened with files missing: said, as the desktop does.
                if (why) throw new Error(why);
            }
            const answer = shell.appHostOpen(
                JSON.stringify({ instance: spec.instance, kind: spec.kind, title: spec.title, ...(spec.url ? { url: spec.url } : {}), ...(spec.log ? { log: true } : {}) }),
            );
            // `{label}` or `{error}` (AppHosts.kt).
            let parsed: { label?: unknown; error?: unknown } = {};
            try {
                parsed = JSON.parse(answer) as typeof parsed;
            } catch {
                parsed = { error: answer };
            }
            if (typeof parsed.label !== 'string' || !parsed.label) throw new Error(String(parsed.error ?? 'the shell opened no app'));
            return parsed.label;
        },
        send(label, message) {
            for (const piece of pieces(message)) shell.appHostSend(label, piece);
        },
        close: (label) => shell.appHostClose(label),
        async forget(instance) {
            const why = shell.appHostForget?.(instance) ?? '';
            if (why) throw new Error(why);
        },
        async forgetAll() {
            shell.appHostForgetAll?.();
        },
        onMessage: (label, cb) => l.onMessage(label, cb),
        onClosed: (label, cb) => l.onClosed(label, cb),
    };
}

/** A direct chrome: the dialog draws it, and the two ends meet here. */
export interface DirectSession {
    label: string;
    /** An xdc app (one document in the loader page) or a gateway's web app (its https page). */
    kind: 'xdc' | 'web';
    /** The mock build's demo web app may be on localhost http. */
    loopbackHttp: boolean;
    /** What the relay page in `frame` frames: a web app's page (public/web-frame.html), an xdc app's own origin (public/xdc-relay.html); '' for an app in one document. */
    relay: string;
    instance: string;
    title: string;
    /** Where the frame loads: the loader page, the instance in its fragment. */
    frame: string;
    /** The app as one document, for the loader. */
    bundle: string;
    /** The chrome's `receive`, once it is drawn. */
    toChrome: ((m: string) => void) | null;
    /** What was sent before the chrome was drawn, handed over once it is (`attach`). */
    pending: string[];
    /** The drawn chrome's `receive`: what waited goes first. */
    attach(receive: (m: string) => void): void;
    /** What the chrome sent before anything listened, and after. */
    fromChrome(m: string): void;
    /** The dialog went (Esc, the scrim, close). */
    gone(): void;
    /** Close the dialog: set by its renderer. */
    closeDialog: (() => void) | null;
}

const directSessions = new Map<string, DirectSession>();

/** The direct session a pane draws. */
export function directSession(label: string): DirectSession | undefined {
    return directSessions.get(label);
}

/**
 * A browser tab's chrome: drawn by the side pane of this page
 * (views/apphost-pane.ts, which finds it by label), the app one sandboxed
 * document.
 */
export function directLink(
    base: () => string = () => document.baseURI,
    loopbackHttp = import.meta.env.VITE_MOCK === '1' || !!import.meta.env.DEV,
    apps: () => Promise<string> = () => site.settled.then(() => site.apps),
    ask: typeof askOrigin = askOrigin,
): AppHostLink {
    const l = new Listeners();
    let serial = 0;
    /** The instances whose own origin answered since the page was loaded. */
    const answered = new Set<string>();
    /** The origins instances live on, by instance: the only record of their names. */
    const kept = (): Record<string, string> => {
        const v = localJson(XDC_ORIGINS_KEY);
        return Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([k, x]) => isInstance(k) && typeof x === 'string' && isXdcOrigin(x)));
    };
    const forget = async (instance: string): Promise<void> => {
        answered.delete(instance);
        const origin = kept()[instance];
        if (!origin) return;
        await ask(origin, { xdcBoot: 'forget' }, base());
        const { [instance]: _gone, ...left } = kept();
        localSetJson(XDC_ORIGINS_KEY, left);
    };
    return {
        kind: 'direct',
        async ownOrigin(instance) {
            const lives = kept()[instance];
            if (lives && answered.has(instance)) return true;
            // Safari keeps nothing of another site's frame past its own quit: the page's stand-in does.
            if (!lives && /^Apple/.test(navigator.vendor)) return false;
            const origin = lives ?? xdcOrigin(randomName(), await apps());
            if (!origin) return false;
            try {
                await ask(origin, { xdcBoot: 'check' }, base());
            } catch (err) {
                console.warn('anotherim: no origin of its own for an app:', err instanceof Error ? err.message : String(err));
                // What the app keeps is there: never a second, empty storage beside it.
                if (lives) throw new Error(t('No answer. Try again.'));
                // The host is not set up, or this browser keeps no service worker there: the one document.
                return false;
            }
            if (!lives && !localSetJson(XDC_ORIGINS_KEY, { ...kept(), [instance]: origin })) return false;
            answered.add(instance);
            return true;
        },
        forget,
        async forgetAll() {
            const done = await Promise.allSettled(Object.keys(kept()).map(forget));
            const failed = done.find((d) => d.status === 'rejected');
            if (failed) throw failed.reason;
        },
        async open(spec) {
            if (!isInstance(spec.instance)) throw new Error('only an app of a chat opens here');
            let frame: string;
            let bundle = '';
            let relay = '';
            if (spec.kind === 'web') {
                // A gateway's web app: its https page (the mock's demo on localhost
                // http), framed by our relay page, since this page frames its own
                // origin alone (a webxdc frame must never reach another site).
                if (!spec.url || !webFrameOk(spec.url, loopbackHttp)) throw new Error("a web app's address is https");
                relay = spec.url;
                frame = new URL(WEB_FRAME_PAGE, base()).toString();
            } else if (answered.has(spec.instance) && kept()[spec.instance]) {
                relay = kept()[spec.instance]!;
                const files = (spec.files ?? []).map((f) => ({ name: f.name, mime: f.mime, bytes: base64ToBytes(f.data) }));
                if (await ask(relay, { xdcBoot: 'install', files, ...(spec.storage ? { storage: spec.storage } : {}) }, base())) spec.moved?.();
                frame = new URL(XDC_RELAY_PAGE, base()).toString();
            } else {
                const files = new Map<string, Uint8Array>();
                for (const f of spec.files ?? []) files.set(f.name, base64ToBytes(f.data));
                const api = files.get('webxdc.js');
                bundle = bundleXdc(files, api ? new TextDecoder().decode(api) : '');
                // A new name each opening.
                frame = new URL(`${XDC_FRAME_PAGE}#${randomName()}`, base()).toString();
            }
            const label = `direct-${++serial}`;
            const s: DirectSession = {
                label,
                kind: spec.kind,
                loopbackHttp,
                relay,
                instance: spec.instance,
                title: spec.title,
                frame,
                bundle,
                toChrome: null,
                pending: [],
                attach(receive) {
                    this.toChrome = receive;
                    for (const m of this.pending.splice(0)) receive(m);
                },
                fromChrome: (m) => l.message(label, m),
                gone: () => {
                    if (!directSessions.delete(label)) return;
                    l.closed(label);
                },
                closeDialog: null,
            };
            directSessions.set(label, s);
            return label;
        },
        send(label, message) {
            const s = directSessions.get(label);
            if (!s) return;
            if (s.toChrome) s.toChrome(message);
            else s.pending.push(message);
        },
        close(label) {
            const s = directSessions.get(label);
            if (!s) return;
            s.closeDialog?.();
            s.gone();
        },
        onMessage: (label, cb) => l.onMessage(label, cb),
        onClosed: (label, cb) => l.onClosed(label, cb),
    };
}

/** The link this host has: a shell's app windows where there is one, else the page's dialog. */
export function platformLink(): AppHostLink {
    const shell = androidShell() as unknown as Partial<AndroidAppHost> | null;
    if (shell && typeof shell.appHostOpen === 'function') return androidLink(shell as AndroidAppHost);
    if ('__TAURI_INTERNALS__' in globalThis) return tauriLink();
    return directLink();
}
