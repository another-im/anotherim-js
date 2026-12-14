import { normJid } from '../protocol/jid.js';

/**
 * What the sign-in screen offers and in which order, apart from the drawing (`views/signin-card.ts`):
 * OAuth first, then the QR code and the restore (a fresh install only), the
 * import of a Conversations backup, the
 * organisation's broker (only where one is configured), "Sign in with
 * options" (the password, for legacy servers) and the sign-up.
 */

/** The ways in the first screen can draw. */
export type SignInMethod = 'oauth' | 'qr' | 'restore' | 'conversations' | 'sso' | 'options' | 'register';

/** The way in the address field leads to. */
export const DEFAULT_METHOD: SignInMethod = 'oauth';

export interface MethodsInput {
    /** The build's password way (`buildConfig.auth.password`): the options screen, the sign-up and OAuth with it. */
    password: boolean;
    /** The build's device-link way (`buildConfig.auth.modern`): the QR code. */
    modern: boolean;
    /** The build's broker way (`buildConfig.auth.sso` and the `sso` source). */
    sso: boolean;
    /** Whether a broker is configured (`SsoLogin.configured`): build or setting. */
    brokerConfigured: boolean;
    /** The backup module (`modules.backup`). */
    backup: boolean;
    /**
     * The backend has the Conversations import (`library version`'s
     * `features`, libtacky 1.4.0): a 1.3 library has not, and the way in
     * is not offered there.
     */
    conversations: boolean;
    /**
     * In the add-account sheet: there are accounts already, so a sign-in
     * code (for a fresh install) and a restore (into an empty store) are
     * not offered.
     */
    closable: boolean;
}

/** The first screen's ways in, in the order drawn: OAuth first. */
export function signInMethods(i: MethodsInput): SignInMethod[] {
    const out: SignInMethod[] = [];
    if (i.password) out.push('oauth');
    if (i.modern && !i.closable) out.push('qr');
    if (i.backup && !i.closable) out.push('restore');
    // A Conversations backup adds an account with its password: on a fresh
    // install and beside others alike, where the build signs in with one.
    if (i.backup && i.password && i.conversations) out.push('conversations');
    if (i.sso && i.brokerConfigured) out.push('sso');
    if (i.password) out.push('options', 'register');
    return out;
}

/** Enough of a JID to be worth sending: a node, an @, and a domain. */
export function validJid(jid: string): boolean {
    return /^[^@/\s]+@[^@/\s]+$/.test(jid.trim());
}

/**
 * A server name: a dotted hostname, no scheme, no path; or, for a server of
 * one's own or a test one (issue #228), `localhost`, an IPv4 address or a
 * bracketed IPv6 one (`[::1]`), as a JID's domain may be an IP literal.
 */
export function validServer(server: string): boolean {
    const s = server.trim();
    if (/^localhost$/i.test(s)) return true;
    if (/^\[[0-9a-f:.]+\]$/i.test(s)) return s.includes(':');
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(s);
}

/** What the address field names: an account, or nothing usable yet. */
export type AddressTarget = { kind: 'account'; jid: string; domain: string } | { kind: 'none' };

/**
 * Read the address field against the provider: `ann@example.org` is that
 * account, `ann` and `ann.smith` are names at the provider, as the field's
 * `@provider` suffix shows them, and anything else is not yet an address.
 * A dotted name is never a server alone: such a name could not sign in.
 * An account's
 * address comes back normalised (`normJid`): `Ann@Example.org` is the
 * account `ann@example.org`, as the server binds it.
 */
export function addressTarget(input: string, provider: string): AddressTarget {
    const text = input.trim();
    if (!text) return { kind: 'none' };
    if (text.includes('@')) {
        const jid = normJid(text);
        const domain = jid.slice(jid.indexOf('@') + 1);
        return validJid(jid) && validServer(domain) ? { kind: 'account', jid, domain } : { kind: 'none' };
    }
    const domain = provider.trim().toLowerCase();
    if (/[\s/]/.test(text) || !validServer(domain)) return { kind: 'none' };
    return { kind: 'account', jid: normJid(`${text}@${domain}`), domain };
}

/**
 * Whether an `oauth_begin` refusal says the server has no OAuth sign-in
 * ("offers neither OAUTHBEARER nor X-OAUTH2", no page, no client
 * registration), as against one that could not be reached: the first offers
 * the password instead.
 */
export function oauthUnsupported(error: string): boolean {
    return /OAUTHBEARER|X-OAUTH2|registers no clients|metadata|page was not found/i.test(error);
}
