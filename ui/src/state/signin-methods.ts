import type { DataForm, FormField } from '../protocol/model.js';
import { fieldVar } from '../protocol/model.js';

/**
 * What the sign-in screen offers and in which order (the user, 2026-10-12,
 * "rework our login screen"): the rules of `views/signin-card.ts` without
 * the drawing, so they are tested on their own.
 *
 * - The default way in is OAuth (XEP-0493): the address first, then the
 *   server's own sign-in page in a browser (`state/oauth-signin.ts`).
 * - Beside it: a QR code from a device that is signed in, the restore of a
 *   backup (both on a fresh install only), the organisation's broker (only
 *   where one is configured), "Sign in with options" (the server by hand,
 *   the password: legacy servers), the provider, and the sign-up.
 * - A sign-up whose server offers both a proof of work and a picture to
 *   read is answered with the proof of work unless the person picks the
 *   picture (`registrationChallenge`).
 */

/** The ways in the first screen can draw. */
export type SignInMethod = 'oauth' | 'qr' | 'restore' | 'sso' | 'options' | 'register';

/** The way in the address field leads to. */
export const DEFAULT_METHOD: SignInMethod = 'oauth';

export interface MethodsInput {
    /** The build's password way (`edition.auth.password`): the options screen, the sign-up and OAuth with it. */
    password: boolean;
    /** The build's device-link way (`edition.auth.modern`): the QR code. */
    modern: boolean;
    /** The build's broker way (`edition.auth.sso` and the `sso` source). */
    sso: boolean;
    /** Whether a broker is configured (`SsoLogin.configured`): build or setting. */
    brokerConfigured: boolean;
    /** The backup module (`modules.backup`). */
    backup: boolean;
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
    if (i.sso && i.brokerConfigured) out.push('sso');
    if (i.password) out.push('options', 'register');
    return out;
}

/** Enough of a JID to be worth sending: a node, an @, and a domain. */
export function validJid(jid: string): boolean {
    return /^[^@/\s]+@[^@/\s]+$/.test(jid.trim());
}

/** A server name: a hostname, no scheme, no path. */
export function validServer(server: string): boolean {
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(server.trim());
}

/** What the address field names: an account, a server alone, or nothing usable yet. */
export type AddressTarget = { kind: 'account'; jid: string; domain: string } | { kind: 'server'; domain: string } | { kind: 'none' };

/**
 * Read the address field against the provider: `ann@example.org` is that
 * account, `ann` is ann at the provider, `example.org` (a dot, no @) is a
 * server alone, and anything else is not yet an address.
 */
export function addressTarget(input: string, provider: string): AddressTarget {
    const text = input.trim();
    if (!text) return { kind: 'none' };
    if (text.includes('@')) {
        const [node, domain] = [text.slice(0, text.indexOf('@')), text.slice(text.indexOf('@') + 1).toLowerCase()];
        const jid = `${node}@${domain}`;
        return validJid(jid) && validServer(domain) ? { kind: 'account', jid, domain } : { kind: 'none' };
    }
    if (text.includes('.') && validServer(text)) return { kind: 'server', domain: text.toLowerCase() };
    const domain = provider.trim().toLowerCase();
    if (/[\s/]/.test(text) || !validServer(domain)) return { kind: 'none' };
    return { kind: 'account', jid: `${text}@${domain}`, domain };
}

/**
 * libtacky 1.0.0-beta6's `account oauth_begin` takes an account (`-acc`
 * must be a valid account JID), so a server alone is refused before it is
 * asked. When oauth_begin takes a domain (feat/oauth-ejabberd), this is
 * false and a server alone goes through too.
 */
export const OAUTH_NEEDS_ACCOUNT = true;

/** Whether the address can start an OAuth sign-in now. */
export function oauthReady(target: AddressTarget): boolean {
    if (target.kind === 'account') return true;
    return target.kind === 'server' && !OAUTH_NEEDS_ACCOUNT;
}

/**
 * Whether an `oauth_begin` refusal says the server has no OAuth sign-in at
 * all (libtacky's "the server offers no OAuth sign-in (XEP-0493
 * OAUTHBEARER)", or no authorization server to register with), as against a
 * server that could not be reached. The first offers the password instead.
 */
export function oauthUnsupported(error: string): boolean {
    return /offers no OAuth|OAUTHBEARER|X-OAUTH2|registers no clients|metadata could not be read|metadata names no|page was not found/i.test(error);
}

// -- registration: proof of work or a picture ---------------------------------

/**
 * The XEP-0158 challenge fields a person answers (and the fallback lines
 * ejabberd puts beside an image): each is left out of the form while the
 * proof of work answers for them.
 */
const PERSON_CHALLENGES = new Set([
    'ocr',
    'qa',
    'audio_recog',
    'picture_q',
    'picture_recog',
    'speech_q',
    'speech_recog',
    'video_q',
    'video_recog',
    'captcha-fallback-text',
    'captcha-fallback-url',
]);

/** The proof-of-work field: XEP-0158's SHA-256 hashcash, which libtacky solves on submit. */
export const POW_FIELD = 'SHA-256';

/** Whether a field is a challenge for the person: a XEP-0158 var, or one with a picture (XEP-0221 media). */
export function isPersonChallenge(f: FormField): boolean {
    return PERSON_CHALLENGES.has(fieldVar(f)) || !!f.media;
}

/** What a registration form asks to prove the person is one. */
export interface RegistrationChallenge {
    /** A proof of work (the hidden `SHA-256` field libtacky answers by itself). */
    pow: boolean;
    /** A picture, a question or another challenge only a person can answer. */
    captcha: boolean;
}

/** Read the form as tacky handed it, hidden fields and all. */
export function registrationChallenge(form: DataForm | null): RegistrationChallenge {
    const fields = form?.fields ?? [];
    return {
        pow: fields.some((f) => fieldVar(f) === POW_FIELD),
        captcha: fields.some((f) => isPersonChallenge(f)),
    };
}

/** Which of the two answers the sign-up: the proof of work whenever it is offered, unless the person asked for the picture. */
export function preferredChallenge(c: RegistrationChallenge, wantsPicture = false): 'pow' | 'captcha' | 'none' {
    if (c.pow && !(wantsPicture && c.captcha)) return 'pow';
    if (c.captcha) return 'captcha';
    return 'none';
}
