import type { Store } from './store.js';
import { Observable } from './observable.js';

/*
 * The app's own preferences, under the keys tacky keeps them by
 * (`AppSettings.cpp`). The two attachment keys are read by `attachments.ts`
 * too, which follows `setting <Changed>` for them.
 */
export const AUTOFETCH = 'attachment_autofetch';
export const AUTOFETCH_MAX = 'attachment_autofetch_max';
export const CHAT_AVATARS = 'chat_avatars';
export const MEDIA_BACKEND = 'media_backend';
export const LOG_TO_FILE = 'log_to_file';
export const LOG_LEVEL = 'log_level';
export const LOG_NATIVE = 'log_native';

/** tacky's own defaults, in force until a stored value replaces them. */
export const DEFAULTS: Readonly<Record<string, string>> = {
    [AUTOFETCH]: 'contacts',
    [AUTOFETCH_MAX]: '5242880',
    [CHAT_AVATARS]: '1',
    [MEDIA_BACKEND]: '',
    [LOG_TO_FILE]: '0',
    [LOG_LEVEL]: 'warning',
    [LOG_NATIVE]: '0',
};

const KEYS = Object.keys(DEFAULTS);

/** The media backends a build may carry, plus "" for tacky's own choice. */
export const MEDIA_BACKENDS = ['', 'rtc', 'webrtc'] as const;

/**
 * What Preferences shows beyond the settings themselves -- which media
 * backend is running now, where the log goes, whether this backend has
 * native loggers at all -- and the log wiring `AppController` does: the
 * three log switches are pushed to the backend when the store opens and
 * again whenever one changes.
 *
 * A level given on the command line (here: `?log=` in the URL, see
 * `main.ts`) wins over the stored one, as `--debug-level` does in Qt.
 */
export class Preferences extends Observable {
    #store: Store;
    #activeMediaBackend = '';
    #logPath = '';
    /** null until asked; false where `log getnativelevel` errors (no native loggers). */
    #nativeLogs: boolean | null = null;
    #levelFromUrl: boolean;
    #loaded = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#levelFromUrl = typeof location !== 'undefined' && new URLSearchParams(location.search).has('log');
        store.settings.subscribe((key) => {
            // The first read is `refresh`'s to push, once, after all three.
            if (!this.#loaded) return;
            if (key === LOG_TO_FILE) this.#applyLogToFile();
            else if (key === LOG_LEVEL) this.#applyLogLevel();
            else if (key === LOG_NATIVE) this.#applyLogNative();
            if (KEYS.includes(key)) this.changed();
        });
    }

    /** A setting's value, or tacky's default for one never written. */
    get(key: string): string {
        const s = this.#store.settings;
        // `media_backend` is the one key where "" is a real value (automatic).
        if (key === MEDIA_BACKEND) return s.has(key) ? s.get(key) : '';
        return s.get(key, DEFAULTS[key] ?? '');
    }

    set(key: string, value: string): void {
        if (key === MEDIA_BACKEND && !(MEDIA_BACKENDS as readonly string[]).includes(value)) return;
        this.#store.settings.set(key, value);
    }

    /** What the setting resolved to, which only the backend knows; "" when it did not say. */
    get activeMediaBackend(): string {
        return this.#activeMediaBackend;
    }

    /** The file the log is written to, or "" when it goes to stderr only. */
    get logPath(): string {
        return this.#logPath;
    }

    get nativeLogs(): boolean | null {
        return this.#nativeLogs;
    }

    /** Read everything and push the log switches: what the store-open hook runs. */
    async refresh(): Promise<void> {
        const { api, settings } = this.#store;
        await settings.load(KEYS);
        this.#loaded = true;
        this.#applyLogToFile();
        this.#applyLogLevel();
        this.#applyLogNative();
        this.changed();
        api.mediaBackend().then(
            (name) => {
                this.#activeMediaBackend = typeof name === 'string' ? name : '';
                this.changed();
            },
            () => undefined,
        );
        api.logGetNativeLevel().then(
            () => {
                this.#nativeLogs = true;
                this.changed();
            },
            () => {
                this.#nativeLogs = false;
                this.changed();
            },
        );
    }

    #applyLogToFile(): void {
        const { api } = this.#store;
        api.logSetEnabled(this.get(LOG_TO_FILE) !== '0');
        // Read back rather than worked out here: the backend picks the path.
        api.logGetFile().then(
            (path) => {
                const next = typeof path === 'string' ? path : '';
                if (next === this.#logPath) return;
                this.#logPath = next;
                this.changed();
            },
            () => undefined,
        );
    }

    #applyLogLevel(): void {
        if (this.#levelFromUrl) return;
        this.#store.api.logSetLevel(this.get(LOG_LEVEL));
    }

    /** A switch, and the native loggers take a level: `debug` is what on means. */
    #applyLogNative(): void {
        this.#store.api.logSetNativeLevel(this.get(LOG_NATIVE) !== '0' ? 'debug' : 'none');
    }
}

export function preferences(store: Store): Preferences {
    return store.feature('preferences', (s) => new Preferences(s));
}
