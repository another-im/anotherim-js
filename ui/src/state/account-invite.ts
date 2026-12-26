import { buildConfig } from '../build-config.js';
import { accountInvitationFromUri } from '../protocol/xmpp-uri.js';
import { isGuestAccount } from './guest-link.js';
import { localJson, localSetJson } from './local.js';
import { ACCOUNT_INVITE_KEY } from './local-keys.js';
import { Observable } from './observable.js';
import type { RouteKind } from './route.js';
import type { Store } from './store.js';

/** An invitation to make an account, as it is kept. */
export interface KeptInvite {
    /** The link as it came. */
    uri: string;
    host: string;
    /** '' once the account is made, or the person goes on without it. */
    token: string;
    /** The name it is for, '' for any. */
    user: string;
    /** Who becomes a contact of the account made, '' for nobody. */
    inviter: string;
    /** When it came, ms. */
    at: number;
    /** The person said yes to it, or pasted it: not asked again. */
    agreed: boolean;
    /** Its sign-up is on screen, to be there again after a reload. */
    open: boolean;
    /** There was no account here when it came: the inviter is then any first account's contact. */
    first: boolean;
    /** How the person chose to connect; no address, which may hold a password. */
    way: RouteKind;
    /** The account made with it, which its inviter is still to be added to. */
    made: string;
}

/** Longer than the servers keep one (ejabberd 5 days, Prosody a week). */
const KEEP_MS = 8 * 24 * 3600 * 1000;

/** Whether this build makes accounts. */
export function signUpHere(): boolean {
    return buildConfig.sources.includes('xmpp') && buildConfig.auth.password;
}

/**
 * The one invitation to make an account (XEP-0445, `?register;preauth=`, or a
 * contact's `?roster;preauth=;ibr=y`) followed here, from the link to the
 * account. It opens one account for whoever has it, so it goes to its own
 * server alone, as `register connect`'s `preauth`. It is kept outside the
 * store, which may not be open yet, so that a reload or the app closed in the
 * middle does not lose it, and dropped once the account is made or the server
 * did not take it.
 */
export class AccountInvites extends Observable {
    #store: Store;
    #kept: KeptInvite | null;
    /** The server did not take it: no longer stored. */
    #dead = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#kept = read();
        if (!this.#kept) localSetJson(ACCOUNT_INVITE_KEY, null);
    }

    get current(): KeptInvite | null {
        return this.#kept;
    }

    /** The invitation to present to `host`, or null. */
    for(host: string): KeptInvite | null {
        const k = this.#kept;
        return k?.token && k.host === host.trim().toLowerCase() ? k : null;
    }

    /** Keep the link's invitation in place of any before; null when it carries none. `agreed`: the person's own act, not to be asked about. */
    take(uri: string, agreed: boolean): KeptInvite | null {
        const inv = accountInvitationFromUri(uri);
        if (!inv) return null;
        this.#dead = false;
        this.#set({ uri, host: inv.host, token: inv.token, user: inv.user ?? '', inviter: inv.inviter ?? '', at: Date.now(), agreed, open: agreed, first: !this.#accounts, way: 'direct', made: '' });
        return this.#kept;
    }

    /** The person said yes to it (the accounts are known by now, as they may not be when a link opens the app). */
    agree(): void {
        if (this.#kept) this.#set({ ...this.#kept, agreed: true, open: true, first: !this.#accounts });
    }

    drop(): void {
        if (this.#kept) this.#set(null);
    }

    /** The server did not take it: a reload does not try it again. It stays while the page is up, for what the screen says. */
    refused(): void {
        if (!this.#kept?.token) return;
        this.#dead = true;
        localSetJson(ACCOUNT_INVITE_KEY, null);
    }

    /** The person goes on without the token; the inviter is still to be a contact. */
    without(): void {
        const k = this.#kept;
        if (k) this.#set(k.inviter ? { ...k, token: '' } : null);
    }

    /** The way the sign-up connects, for the next start not to go directly in its place. */
    goes(way: RouteKind): void {
        if (this.#kept?.token && this.#kept.way !== way) this.#set({ ...this.#kept, way });
    }

    /** The account is made: the token is spent. */
    made(acc: string): void {
        const k = this.#kept;
        if (k) this.#set(k.inviter ? { ...k, token: '', open: false, made: acc } : null);
    }

    /** The sign-up was closed: kept for who has no account yet, for "Create an account" to find. */
    shut(): void {
        const k = this.#kept;
        if (!k || k.made) return;
        this.#set(!this.#accounts || (k.first && k.inviter) ? { ...k, open: false } : null);
    }

    /** The link of the inviter `acc`, connected, is to have as a contact, once; '' for none. */
    contactFor(acc: string): string {
        const k = this.#kept;
        if (!k?.inviter || isGuestAccount(acc) || !(k.made ? k.made === acc : k.first && k.agreed)) return '';
        this.#set(null);
        return k.uri;
    }

    /** Whether the person has an account here. */
    get #accounts(): boolean {
        return this.#store.state.accounts.some((acc) => !isGuestAccount(acc));
    }

    #set(kept: KeptInvite | null): void {
        this.#kept = kept;
        localSetJson(ACCOUNT_INVITE_KEY, this.#dead ? null : kept);
        this.changed();
    }
}

function read(): KeptInvite | null {
    const k = localJson(ACCOUNT_INVITE_KEY) as KeptInvite | null;
    if (!k || typeof k !== 'object' || typeof k.uri !== 'string' || typeof k.at !== 'number') return null;
    const age = Date.now() - k.at;
    const inv = accountInvitationFromUri(k.uri);
    if (!inv || age > KEEP_MS || age < -KEEP_MS) return null;
    // The link says what it is for; the rest is this page's own marks.
    return {
        uri: k.uri,
        host: inv.host,
        token: k.token ? inv.token : '',
        user: inv.user ?? '',
        inviter: inv.inviter ?? '',
        at: k.at,
        agreed: !!k.agreed,
        open: !!k.open,
        first: !!k.first,
        way: k.way,
        made: String(k.made ?? ''),
    };
}

export function accountInvites(store: Store): AccountInvites {
    return store.feature('account-invite', (s) => new AccountInvites(s));
}
