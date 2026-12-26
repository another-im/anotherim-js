import { modules } from '../build-config.js';
import type { JsonValue } from '../protocol/frames.js';
import { linkSheetOpen } from './gateway-register.js';
import { gateways, type Gateway } from './gateways.js';
import { isGuestAccount } from './guest-link.js';
import { Observable } from './observable.js';
import { onAccountRemoved } from './per-account.js';
import type { Store } from './store.js';
import { setTelegramHere } from './telegram-link.js';

/*
 * "Telegram is linked here": which accounts of this app have a Telegram
 * gateway with its login finished, and that gateway's address. The one
 * place the Telegram links ask (telegram-open.ts, telegram-handler.ts).
 *
 * What says yes: the gateway's registration has <registered/> (XEP-0077,
 * XEP-0100 4.2) and its presence is there with no <show/>. Neither alone is
 * enough: a gateway may say <registered/> while it is still connecting to
 * Telegram, not knowing yet whether the session is good, and sends `away`
 * then; and it sends `xa` for a session Telegram has ended, and nothing new
 * while a login is under way.
 *
 * What says no: the account unlinked or removed here, the gateway out of the
 * roster, or a registration without <registered/>, asked twice half a minute
 * apart, since a gateway just restarted answers so until its accounts are
 * read. A gateway the server no longer lists is as good as down until it has
 * been gone for a week. No answer, no connection and an account turned off
 * change nothing. Kept in the installation's settings, so it is known at a
 * start and offline.
 */

/** `{acc: {jid, gone?}}`: the gateway, and since when the server lists it no more. */
export const TELEGRAM_LINKED = 'telegram_linked';

interface Kept {
    jid: string;
    gone?: number;
}

/** The pause before a registration that says no is asked again. */
const AGAIN_MS = 30_000;
/** How long a gateway may be missing from the server's list. */
const GONE_MS = 7 * 24 * 3600_000;

/** The gateway's login is finished, by its registration and its presence (`available`: a presence with no <show/>, as libtacky words it). */
export function telegramLoggedIn(g: Gateway): boolean {
    return g.kind === 'telegram' && g.registered === true && g.present === true && (g.show === 'available' || g.show === '');
}

export class TelegramLinked extends Observable {
    #store: Store;
    #kept = new Map<string, Kept>();
    #loaded = false;
    #loading: Promise<void> | null = null;
    #again = new Map<string, ReturnType<typeof setTimeout>>();
    #watching = false;
    #againMs: number;

    constructor(store: Store, againMs = AGAIN_MS) {
        super();
        this.#store = store;
        this.#againMs = againMs;
        store.settings.subscribe((key) => {
            if (key === TELEGRAM_LINKED) this.#take();
        });
        store.subscribe(() => void this.load());
        void this.load();
    }

    /** Whether the stored word was read. */
    get loaded(): boolean {
        return this.#loaded;
    }

    /** Whether any account is linked. */
    any(): boolean {
        return this.#kept.size > 0;
    }

    /** The linked accounts, each with its gateway's address. */
    list(): Array<{ acc: string; jid: string }> {
        return [...this.#kept].map(([acc, k]) => ({ acc, jid: k.jid }));
    }

    has(acc: string, jid: string): boolean {
        return this.#kept.get(acc)?.jid === jid.toLowerCase();
    }

    /** The stored word, once the store is open. */
    async load(): Promise<void> {
        const { storageBlocked, accountsKnown } = this.#store.state;
        if (this.#loaded || storageBlocked || !accountsKnown || !modules.transports) return;
        this.#loading ??= this.#store.settings.read(TELEGRAM_LINKED).then(
            () => {
                this.#loading = null;
                this.#loaded = true;
                this.#take();
                this.#look();
            },
            () => void (this.#loading = null),
        );
        await this.#loading;
    }

    /** Keep it up to date by what the gateways say: the main window's alone. */
    watch(): void {
        if (this.#watching || !modules.transports) return;
        this.#watching = true;
        const { backend } = this.#store;
        gateways(this.#store).subscribe(() => this.#look());
        // libtacky tells the server's list by itself after a connect; a page opened later asks.
        this.#store.onConnected((acc) => !isGuestAccount(acc) && gateways(this.#store).ensure(acc));
        onAccountRemoved(backend, (acc) => this.#drop(acc));
        // Out of the roster: unlinked, here or from another client (XEP-0100 4.3).
        backend.on('roster', 'Changed', (a) => {
            if (a.action === 'remove') this.unlinked(String(a.acc ?? ''), String(a.jid ?? ''));
        });
        this.#look();
    }

    /** The account was unlinked from this gateway, for certain. */
    unlinked(acc: string, jid: string): void {
        if (this.has(acc, jid)) this.#drop(acc);
    }

    #look(): void {
        if (!this.#watching || !this.#loaded) return;
        const g = gateways(this.#store);
        const { accounts, connState } = this.#store.state;
        for (const acc of accounts) {
            if (isGuestAccount(acc) || connState[acc] !== 'connected') continue;
            const kept = this.#kept.get(acc);
            const done = g.list(acc).filter(telegramLoggedIn);
            const good = done.find((x) => x.jid.toLowerCase() === kept?.jid) ?? done[0];
            if (good) {
                this.#clear(acc);
                if (kept?.jid !== good.jid.toLowerCase() || kept.gone) this.#put(acc, { jid: good.jid.toLowerCase() });
                continue;
            }
            if (!kept) continue;
            const now = g.find(acc, kept.jid);
            if (now) {
                if (kept.gone) this.#put(acc, { jid: kept.jid });
                if (now.registered === false) this.#askAgain(acc, kept.jid);
            } else if (g.known(acc)) {
                if (!kept.gone) this.#put(acc, { ...kept, gone: Date.now() });
                else if (Date.now() - kept.gone > GONE_MS) this.#drop(acc);
            }
        }
    }

    /** A registration that says no, asked once more before it is believed; not while a login is under way, which the asking would start over. */
    #askAgain(acc: string, jid: string): void {
        if (this.#again.has(acc)) return;
        const ask = async () => {
            this.#again.delete(acc);
            if (!this.has(acc, jid)) return;
            if (linkSheetOpen(this.#store, acc, jid)) return this.#askAgain(acc, jid);
            let r: Record<string, JsonValue> | null = null;
            try {
                r = await this.#store.backend.request<Record<string, JsonValue>>('gateway', 'registration', { acc, jid });
            } catch {
                // No answer says nothing.
            }
            if (r?.registered === false) this.unlinked(acc, jid);
            else if (r?.registered === true) gateways(this.#store).setRegistered(acc, jid, true);
        };
        this.#again.set(acc, setTimeout(() => void ask(), this.#againMs));
    }

    #clear(acc: string): void {
        clearTimeout(this.#again.get(acc));
        this.#again.delete(acc);
    }

    #drop(acc: string): void {
        this.#clear(acc);
        void this.load().then(() => {
            if (!this.#kept.has(acc)) return;
            const all = new Map(this.#kept);
            all.delete(acc);
            this.#write(all);
        });
    }

    #put(acc: string, kept: Kept): void {
        this.#write(new Map(this.#kept).set(acc, kept));
    }

    #write(all: Map<string, Kept>): void {
        this.#store.settings.set(TELEGRAM_LINKED, all.size ? JSON.stringify(Object.fromEntries(all)) : '');
    }

    /** The setting as it now is. */
    #take(): void {
        if (!this.#loaded) return;
        this.#kept = parse(this.#store.settings.get(TELEGRAM_LINKED));
        setTelegramHere(this.any());
        this.changed();
    }
}

function parse(raw: string): Map<string, Kept> {
    const out = new Map<string, Kept>();
    try {
        const v = JSON.parse(raw || '{}') as unknown;
        if (!v || typeof v !== 'object') return out;
        for (const [acc, k] of Object.entries(v as Record<string, { jid?: unknown; gone?: unknown }>)) {
            if (typeof k?.jid === 'string' && k.jid) out.set(acc, { jid: k.jid, ...(typeof k.gone === 'number' ? { gone: k.gone } : {}) });
        }
    } catch {
        // Not ours to read: none.
    }
    return out;
}

export function telegramLinked(store: Store): TelegramLinked {
    return store.feature('telegram-linked', (s) => new TelegramLinked(s));
}
