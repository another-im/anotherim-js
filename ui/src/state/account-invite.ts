import { buildConfig } from '../build-config.js';
import { accountInvitationFromUri, jidDomain } from '../protocol/xmpp-uri.js';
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
    /** There was no account here when it was agreed to: one there now ends it. */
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
 * contact's `?roster;preauth=;ibr=y`) the person agreed to, from the link to
 * the account. It opens one account for whoever has it, so it goes to its own
 * server alone, as `register connect`'s `preauth`. It is kept outside the
 * store, which may not be open yet, so that a reload or the app closed in the
 * middle does not lose it, and dropped once the account is made, the server
 * did not take it or the person closed the sign-up. Its inviter is a contact
 * of the account made with it, and of no other.
 *
 * A link not answered yet (`asked`) is kept beside it and takes its place on
 * yes alone.
 */
export class AccountInvites extends Observable {
    #store: Store;
    #kept: KeptInvite | null;
    /** The link the person is asked about, for a reload to ask again. */
    #asked: { uri: string; at: number } | null;
    /** The server did not take it: no longer stored. */
    #dead = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        const stored = localJson(ACCOUNT_INVITE_KEY) as { kept?: KeptInvite; asked?: { uri: string; at: number } } | null;
        this.#kept = read(stored?.kept);
        const asked = stored?.asked;
        this.#asked = asked && fresh(asked.at) && accountInvitationFromUri(String(asked.uri)) ? { uri: String(asked.uri), at: asked.at } : null;
        this.#save();
    }

    get current(): KeptInvite | null {
        return this.#kept;
    }

    /** The link not answered yet, '' for none. */
    get asked(): string {
        return this.#asked?.uri ?? '';
    }

    /** The invitation to present to `host`, or null. */
    for(host: string): KeptInvite | null {
        const k = this.#kept;
        return k?.token && k.host === host.trim().toLowerCase() ? k : null;
    }

    /** The person is about to be asked about this link, if it is such an invitation. */
    ask(uri: string): void {
        if (!accountInvitationFromUri(uri)) return;
        this.#asked = { uri, at: Date.now() };
        this.#save();
    }

    /** The question about this link is over, or it was none for an account. */
    answered(uri: string): void {
        if (this.#asked?.uri !== uri) return;
        this.#asked = null;
        this.#save();
    }

    /** Agreed to, or the person's own act (pasted): in place of any before; null when the link carries none. */
    take(uri: string): KeptInvite | null {
        const inv = accountInvitationFromUri(uri);
        if (!inv) return null;
        this.#dead = false;
        this.#asked = this.#asked?.uri === uri ? null : this.#asked;
        this.#set({ uri, host: inv.host, token: inv.token, user: inv.user ?? '', inviter: inv.inviter ?? '', at: Date.now(), first: !this.#store.state.accounts.some((acc) => !isGuestAccount(acc)), way: 'direct', made: '' });
        return this.#kept;
    }

    /** The server did not take it: a reload does not try it again. It stays while the page is up, for what the screen says. */
    refused(): void {
        if (!this.#kept?.token) return;
        this.#dead = true;
        this.#save();
    }

    /** The person goes on without the token; the inviter is still a contact of the account they make there. */
    without(): void {
        const k = this.#kept;
        if (k) this.#set(k.inviter ? { ...k, token: '' } : null);
    }

    /** The way the sign-up connects, for the next start not to go directly in its place. */
    goes(way: RouteKind): void {
        if (this.#kept?.token && this.#kept.way !== way) this.#set({ ...this.#kept, way });
    }

    /** An account is made: the token is spent if it is one of its server's. */
    made(acc: string): void {
        const k = this.#kept;
        if (!k || jidDomain(acc) !== k.host) return;
        this.#dead = false;
        this.#set(k.inviter ? { ...k, token: '', made: acc } : null);
    }

    /** The sign-up was closed: nothing of it is kept but the inviter for the account it made. */
    shut(): void {
        if (this.#kept && !this.#kept.made) this.#set(null);
    }

    /** The link of the inviter whom `acc`, connected and made with it, is to have as a contact, once; '' for none. */
    contactFor(acc: string): string {
        const k = this.#kept;
        if (!k?.inviter || !k.made || k.made !== acc) return '';
        this.#set(null);
        return k.uri;
    }

    #set(kept: KeptInvite | null): void {
        this.#kept = kept;
        this.#save();
        this.changed();
    }

    #save(): void {
        const kept = this.#dead ? null : this.#kept;
        localSetJson(ACCOUNT_INVITE_KEY, { ...(kept ? { kept } : {}), ...(this.#asked ? { asked: this.#asked } : {}) });
    }
}

function fresh(at: unknown): boolean {
    return typeof at === 'number' && Math.abs(Date.now() - at) <= KEEP_MS;
}

function read(k: KeptInvite | null | undefined): KeptInvite | null {
    if (!k || typeof k !== 'object' || typeof k.uri !== 'string' || !fresh(k.at)) return null;
    const inv = accountInvitationFromUri(k.uri);
    if (!inv) return null;
    // The link says what it is for; the rest is this page's own marks.
    return {
        uri: k.uri,
        host: inv.host,
        token: k.token ? inv.token : '',
        user: inv.user ?? '',
        inviter: inv.inviter ?? '',
        at: k.at,
        first: !!k.first,
        way: k.way,
        made: String(k.made ?? ''),
    };
}

export function accountInvites(store: Store): AccountInvites {
    return store.feature('account-invite', (s) => new AccountInvites(s));
}
