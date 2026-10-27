import type { Store } from './store.js';
import { onStoreOpen } from './store.js';
import { Observable } from './observable.js';
import { OFFLINE, offlineHeld } from './preferences.js';
import { haltHttp } from '../protocol/http.js';

/*
 * Offline mode (the user, 2026-10-27: an "offline mode toggle - which halts
 * all networking"): one switch for the installation, not per account.
 *
 * The word is libtacky's installation setting `offline` (`1` on), so it is
 * in the store: a restart, a second window and Android's headless push
 * backend all start from it, and libtacky itself holds what it would do on
 * the network -- every account's stream closed with the account left
 * enabled (no row written, nothing to undo per account), no dial of any
 * kind (the connect at unlock, resume, a network change, an account enabled
 * meanwhile), no registration or device link, and none of its own HTTP
 * (`http`, file transfers, avatars and stickers by url); calls hang up as
 * the streams close. Before an account's stream closes, its push targets
 * are disabled on the server (XEP-0357, at most 2 s; the user: "also
 * unregister push when offline mode is on"); the FCM token or the browser
 * subscription stays on the device. Turning it off dials every enabled
 * account again, and each connect registers push as every connect does.
 *
 * What the page does itself is held here: `protocol/http.ts` refuses every
 * GET and PUT (an attachment, an upload, a sticker) and the worker's
 * requests in a browser, the SSO broker is not asked, a call is not placed
 * (store.startCall), push does not register (a new FCM token or a
 * rotated subscription included: Push.register). The connection bubble says
 * "Offline mode" with "Go online" for as long as it lasts, from the start,
 * and the account row's line says "Offline".
 *
 * The switch lives in the app menus (the aux account menu and the list
 * header's "…", views/account-menu.ts `appMenuItems`), contributed by
 * views/offline-menu.ts.
 */

export class OfflineMode extends Observable {
    #store: Store;
    #on: boolean;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#on = offlineHeld(store.settings);
        haltHttp(this.#on);
        store.settings.subscribe((key) => {
            if (key === OFFLINE) this.#apply(offlineHeld(store.settings));
        });
    }

    /** Whether offline mode is on. */
    get offline(): boolean {
        return this.#on;
    }

    /** Read the stored word: the store just opened. */
    async load(): Promise<void> {
        await this.#store.settings.read(OFFLINE).catch(() => '');
        this.#apply(offlineHeld(this.#store.settings));
    }

    /** Turn offline mode on or off: libtacky closes or dials every account, the page's requests stop or go. */
    setOffline(on: boolean): void {
        this.#store.settings.set(OFFLINE, on ? '1' : '0');
        this.#apply(on);
    }

    toggleOffline(): void {
        this.setOffline(!this.#on);
    }

    #apply(on: boolean): void {
        haltHttp(on);
        if (on === this.#on) return;
        this.#on = on;
        this.changed();
    }
}

export function offlineMode(store: Store): OfflineMode {
    return store.feature('offline', (s) => new OfflineMode(s));
}

/** Whether offline mode is on, for callers that hold a store and nothing else. */
export function isOffline(store: Store): boolean {
    return offlineMode(store).offline;
}

/** Flip offline mode. */
export function toggleOffline(store: Store): void {
    offlineMode(store).toggleOffline();
}

onStoreOpen((store) => void offlineMode(store).load());
