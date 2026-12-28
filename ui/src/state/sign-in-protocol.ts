import { t } from '../i18n/index.js';
import type { Ui } from './ui.js';

/*
 * The account's sign-in protocol, libtacky's `sasl2`, and its pin (libtacky
 * 1.3.8). On, the default: the account signs in over XEP-0388 SASL2 where
 * the server offers it, and libtacky keeps what each sign-in reached (SASL2,
 * SCRAM or better, the channel binding) as the account's pin: a server that
 * later offers less is refused before anything is sent (`conn <AuthError>`
 * code DOWNGRADE_REFUSED). The same code ends a sign-in, the first one too,
 * whose server saw another list of mechanisms (XEP-0474) or another TLS
 * version (XEP-0515) than we did (libtacky 1.5-rc7): no proof of the password
 * went out. Either may be an attack, so the words say that, never that the
 * password is wrong, and never suggest turning anything off. An account set to require SASL2 by an
 * earlier build refuses a server without it (SASL2_REQUIRED). Off: RFC 6120
 * SASL only, for a server that cannot do SASL2's way (ejabberd with LDAP),
 * at the cost of FAST, Bind 2 and the quick resume (SASL2_ONLY when the
 * server has nothing else). A server whose certificate only the user's pin
 * trusts gets SCRAM alone with the switch on, PLAIN too with it off
 * (CERT_PINNED_ONLY when it offers neither: a proper certificate, or the
 * switch off, fixes it). The switch is on the account's page and under
 * the sign-in card's advanced settings; turning it off asks first, and asks
 * again, naming PLAIN, on an account that has signed in over SASL2.
 */

/** Where the reader turns the switch: the account's page, or the sign-in card's advanced settings. */
export type SwitchPlace = 'account' | 'signin';

/** What a sign-in stopped as DOWNGRADE_REFUSED means, for a line under "Sign-in stopped". */
export function tamperedWords(): string {
    return t('This may be an attack on the connection. Your password was not sent.');
}

/** The readable words for a refusal that is the sign-in protocol's, "" for any other (`code` of `conn <AuthError>`). */
export function signInProtocolError(ev: { code?: unknown }, place: SwitchPlace = 'account'): string {
    switch (String(ev.code ?? '')) {
        case 'DOWNGRADE_REFUSED':
            return `${t('Sign-in stopped')}. ${tamperedWords()}`;
        case 'SASL2_REQUIRED':
            return t('The server has no modern sign-in, which this account requires. Nothing was sent.');
        case 'SASL2_ONLY':
            return place === 'signin'
                ? t('The server needs modern sign-in. Turn it on under Advanced settings.')
                : t('The server needs modern sign-in. Turn it on in the account settings.');
        case 'CERT_PINNED_ONLY':
            // The switch sits beside the words in both places: one line serves both.
            return t('Only you trust this server’s certificate. Ask its admin, or turn off "Modern sign-in protocol".');
        case 'TOKEN_UNUSABLE':
            // A device linked by a code holds a token alone, and this server or this way to it takes none (libtacky 1.5): no wrong password, and no new code would help.
            return t('This server does not accept a sign-in by link here. Use your password.');
        default:
            return '';
    }
}

/** A row's `sasl2`: absent (an older backend, a row before the column, unset) is on. */
export function sasl2Of(v: unknown): boolean {
    if (v === undefined || v === null || v === '') return true;
    return v === true || v === 'true' || Number(v) === 1;
}

/**
 * Ask before the switch goes off: the older protocol can be weakened on the
 * way. `used`: the account has signed in over SASL2 (`sasl2_used`), so a
 * second, plainer question follows, naming what may go out.
 */
export async function confirmOlderSignIn(ui: Pick<Ui, 'confirm'>, used = false): Promise<boolean> {
    const first = await ui.confirm({
        title: t('Turn off modern sign-in?'),
        text: t('Older sign-in: an attacker on the network can weaken it, and reconnects are slower.'),
        note: t('Turn off only if your server needs it (e.g. LDAP).'),
        confirm: t('Turn off'),
        danger: true,
        safeFocus: true,
    });
    if (!first || !used) return first;
    return ui.confirm({
        title: t('This account has used modern sign-in'),
        text: t('Your password may be sent as is (PLAIN) to whoever answers.'),
        confirm: t('Turn off anyway'),
        danger: true,
        safeFocus: true,
    });
}
