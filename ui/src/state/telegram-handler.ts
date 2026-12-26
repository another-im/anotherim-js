import { t } from '../i18n/index.js';
import type { AndroidShell } from './android-shell.js';
import { Observable } from './observable.js';
import { reason } from './reason.js';
import type { Store } from './store.js';
import { telegramLinked } from './telegram-linked.js';

/*
 * This app among those the system offers for `tg:` links, while an account
 * is linked to Telegram (telegram-linked.ts) and the user said yes: asked
 * once, after the login has succeeded, then a switch beside the gateway.
 * The system is told at run time, never by the package, so that an app with
 * no Telegram in it is in no chooser: an activity alias on Android, the
 * Default apps entry on Windows, a desktop file of its own on Linux
 * (src-tauri/src/telegram_links.rs). A Flatpak and macOS have no such way,
 * and there is neither question nor switch there.
 *
 * It never makes the app the default over another: that is the user's own
 * doing in the system.
 */

/** '1' yes, '0' no, '' not asked yet; this installation's own. */
export const TELEGRAM_LINKS = 'telegram_links';

/** The system's side. */
export interface LinkSystem {
    /** Whether this package can be offered and taken back at run time. */
    available(): Promise<boolean>;
    set(on: boolean): Promise<void>;
}

/** How long nothing else is on screen before the question. */
const QUIET_MS = 1500;

export class TelegramHandler extends Observable {
    #store: Store;
    #system: LinkSystem | null;
    #available = false;
    /** What the system was told last in this run. */
    #told: boolean | null = null;
    #telling = false;
    #asking = false;
    #quiet: ReturnType<typeof setTimeout> | undefined;
    #quietMs: number;

    constructor(store: Store, system: LinkSystem | null = null, quietMs = QUIET_MS) {
        super();
        this.#store = store;
        this.#system = system;
        this.#quietMs = quietMs;
        telegramLinked(store).subscribe(() => this.#moved());
        store.settings.subscribe((key) => key === TELEGRAM_LINKS && this.#moved());
        system?.available().then(
            (yes) => {
                this.#available = yes;
                this.#moved();
            },
            () => undefined,
        );
    }

    /** Whether the switch has a place: a system that can be told, and an account linked. */
    get offered(): boolean {
        return this.#available && telegramLinked(this.#store).any();
    }

    get on(): boolean {
        return this.#store.settings.get(TELEGRAM_LINKS) === '1';
    }

    set(on: boolean): void {
        this.#store.settings.set(TELEGRAM_LINKS, on ? '1' : '0');
    }

    /** The question, when its time comes: the main window's alone. */
    watch(): void {
        const again = () => this.#offerSoon();
        this.#store.ui.subscribe(again);
        this.#store.subscribe(again);
        this.subscribe(again);
        again();
    }

    #moved(): void {
        const linked = telegramLinked(this.#store);
        this.changed();
        if (!this.#available || !linked.loaded) return;
        if (!this.#store.settings.has(TELEGRAM_LINKS)) {
            // Its answer comes back here as a change, or as nothing written.
            void this.#store.settings.read(TELEGRAM_LINKS).then(() => this.#tell(), () => undefined);
            return;
        }
        void this.#tell();
    }

    /** The system told what holds now, once per change and once a start (the program may have moved). */
    async #tell(): Promise<void> {
        const want = this.on && telegramLinked(this.#store).any();
        if (this.#telling || this.#told === want || !this.#system) return;
        this.#telling = true;
        try {
            await this.#system.set(want);
            this.#told = want;
        } catch (err) {
            this.#telling = false;
            console.warn('anotherim: Telegram links and the system:', err);
            if (want) this.#store.ui.toast(t('Could not open Telegram links here: {reason}', { reason: reason(err) }), 5000);
            return;
        }
        this.#telling = false;
        // Changed while the system was being told.
        await this.#tell();
    }

    #due(): boolean {
        const { settings, ui, state } = this.#store;
        return this.offered && !this.#asking && settings.has(TELEGRAM_LINKS) && settings.get(TELEGRAM_LINKS) === '' && !state.storageBlocked && !ui.state.dialog && !ui.state.menu && !ui.state.sheets.length && document.visibilityState !== 'hidden';
    }

    #offerSoon(): void {
        if (!this.#due()) {
            clearTimeout(this.#quiet);
            this.#quiet = undefined;
            return;
        }
        this.#quiet ??= setTimeout(() => {
            this.#quiet = undefined;
            if (this.#due()) void this.#offer();
        }, this.#quietMs);
    }

    async #offer(): Promise<void> {
        const { ui, settings } = this.#store;
        this.#asking = true;
        const answer = await ui.choose({ title: t('Open Telegram links in another.im?'), confirm: t('Yes'), alternate: t('No'), noCancel: true });
        this.#asking = false;
        // Another question took its place: not answered. Closed by hand is a no.
        if (!answer && (ui.state.dialog || this.#store.state.storageBlocked)) return;
        if (settings.get(TELEGRAM_LINKS) === '') this.set(answer === 'confirm');
    }
}

/** The shells' ways; null in a browser, which offers no `tg:` to a page. */
export function linkSystem(tauri: boolean, android: Pick<AndroidShell, 'telegramLinks'> | null): LinkSystem | null {
    if (android) {
        return {
            available: () => Promise.resolve(!!android.telegramLinks),
            set: (on) => {
                const answer = android.telegramLinks?.(on) ?? 'error:';
                return answer.startsWith('error:') ? Promise.reject(new Error(answer.slice('error:'.length))) : Promise.resolve();
            },
        };
    }
    if (!tauri) return null;
    const invoke = async (cmd: string, args?: Record<string, unknown>) => (await import('@tauri-apps/api/core')).invoke(cmd, args);
    return {
        available: async () => (await invoke('telegram_links_available')) === true,
        set: async (on) => void (await invoke('telegram_links_set', { on })),
    };
}

let system: LinkSystem | null = null;

/** Set by the start, before the handler is first asked for. */
export function useLinkSystem(s: LinkSystem | null): void {
    system = s;
}

export function telegramHandler(store: Store): TelegramHandler {
    return store.feature('telegram-handler', (s) => new TelegramHandler(s, system));
}
