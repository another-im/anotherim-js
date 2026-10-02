import { Observable } from './observable.js';

/**
 * Installing the web app as an app (the user: "please serve our app as PWA
 * too"). The page is already installable -- `public/manifest.webmanifest`
 * and the service worker `push/sw.ts` -- but a browser offers that only in
 * its own address bar or menu, where few look. A Chromium browser announces
 * that it would install the page with `beforeinstallprompt`; kept, that
 * event's `prompt()` opens the browser's own install dialog from a button of
 * ours ("Install app", in the app menu and the Preferences' About card).
 *
 * So the event is caught at boot (`captureInstallPrompt`, from `main.ts`,
 * before any view is imported: the browser may fire it before the first
 * paint), `preventDefault`ed so the browser's mini-infobar does not offer the
 * same thing a second time, and kept. The action is there only while one is
 * kept: never in a browser that does not fire it (Firefox, Safari, which
 * install from their own menus), gone once `appinstalled` says the app is
 * in, and gone when the page already runs as the installed app (`display-mode:
 * standalone`, or iOS's `navigator.standalone`). A prompt can be used once:
 * after it the event is dropped either way, and a dismissed one is offered
 * again only if the browser fires the event again.
 *
 * Never in the Tauri shells, desktop or Android: they are the installed app,
 * nothing there is caught and the action is never drawn.
 */

/** The event Chromium fires; not in the DOM typings. */
export interface BeforeInstallPromptEvent extends Event {
    prompt(): Promise<void>;
    readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

/** What `install()` came to. */
export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

/** The window the prompt is caught on: only what is used, so a test can hand in its own. */
export type InstallHost = Pick<Window, 'addEventListener' | 'matchMedia'> & {
    /** Safari on iOS says `standalone` here when opened from the home screen. */
    navigator?: object;
};

export class InstallPrompt extends Observable {
    #event: BeforeInstallPromptEvent | null = null;
    #installed = false;
    #standalone: MediaQueryList | null = null;
    readonly #host: InstallHost;

    constructor(host: InstallHost) {
        super();
        this.#host = host;
        host.addEventListener('beforeinstallprompt', (e: Event) => {
            // The browser's own infobar would offer the same; ours is the one.
            e.preventDefault();
            this.#event = e as BeforeInstallPromptEvent;
            this.changed();
        });
        host.addEventListener('appinstalled', () => {
            this.#installed = true;
            this.#event = null;
            this.changed();
        });
        try {
            this.#standalone = host.matchMedia('(display-mode: standalone)');
            this.#standalone.addEventListener?.('change', () => this.changed());
        } catch {
            this.#standalone = null;
        }
    }

    /** Running as the installed app already. */
    get standalone(): boolean {
        return !!this.#standalone?.matches || (this.#host.navigator as { standalone?: unknown } | undefined)?.standalone === true;
    }

    /** Whether "Install app" is to be offered now. */
    get available(): boolean {
        return this.#event !== null && !this.#installed && !this.standalone;
    }

    /** The browser's install dialog; what the reader picked in it. */
    async install(): Promise<InstallOutcome> {
        const e = this.#event;
        if (!e || !this.available) return 'unavailable';
        // One prompt per event: it is spent whatever the answer.
        this.#event = null;
        this.changed();
        try {
            await e.prompt();
            const { outcome } = await e.userChoice;
            return outcome;
        } catch (err) {
            console.warn('anotherim: the install prompt failed', err);
            return 'unavailable';
        }
    }
}

let current: InstallPrompt | null = null;

/** In a Tauri window, desktop or Android: the app is installed by being there. */
export function inTauriShell(g: object = globalThis): boolean {
    return '__TAURI_INTERNALS__' in g;
}

/**
 * Start listening for the browser's offer; once, at boot. A no-op in the
 * Tauri shells, where there is nothing to install, so the action is never
 * drawn there.
 */
export function captureInstallPrompt(host: InstallHost = window, g: object = globalThis): InstallPrompt | null {
    if (inTauriShell(g)) return null;
    current ??= new InstallPrompt(host);
    return current;
}

/** The prompt caught at boot, or null when nothing listens (the Tauri shells, a test that never booted). */
export function installPrompt(): InstallPrompt | null {
    return current;
}

/** Forget the caught prompt; for tests. */
export function resetInstallPrompt(): void {
    current = null;
}
