import { t } from '../i18n/index.js';
import type { Ui } from './ui.js';

/*
 * The account's sign-in protocol, libtacky's `sasl2` (since 1.3.7): on, the
 * default, the account signs in over XEP-0388 SASL2 only, so a server
 * without it is refused before the password goes out (`conn <AuthError>`
 * code SASL2_REQUIRED) and nobody on the path can push the sign-in down to
 * the older protocol; off, it signs in over RFC 6120 SASL only, for a
 * server that cannot do SASL2's way (ejabberd with LDAP), at the cost of
 * FAST, Bind 2 and the quick resume (SASL2_ONLY when the server has nothing
 * else). The switch is on the account's page and under the sign-in card's
 * advanced settings; turning it off asks first.
 */

/** Where the reader turns the switch: the account's page, or the sign-in card's advanced settings. */
export type SwitchPlace = 'account' | 'signin';

/** The readable words for a refusal that is the switch's, "" for any other (`code` of `conn <AuthError>`). */
export function signInProtocolError(ev: { code?: unknown }, place: SwitchPlace = 'account'): string {
    switch (String(ev.code ?? '')) {
        case 'SASL2_REQUIRED':
            return place === 'signin'
                ? t('The server has no SASL2. Turn off "Modern sign-in protocol" under Advanced settings.')
                : t('The server has no SASL2. Turn off "Modern sign-in protocol" in the account settings.');
        case 'SASL2_ONLY':
            return place === 'signin'
                ? t('The server needs SASL2. Turn on "Modern sign-in protocol" under Advanced settings.')
                : t('The server needs SASL2. Turn on "Modern sign-in protocol" in the account settings.');
        default:
            return '';
    }
}

/** A row's `sasl2`: absent (an older backend, a row before the column) is on. */
export function sasl2Of(v: unknown): boolean {
    if (v === undefined || v === null || v === '') return true;
    return v === true || v === 'true' || Number(v) === 1;
}

/** Ask before the switch goes off: the older protocol can be weakened on the way. */
export function confirmOlderSignIn(ui: Pick<Ui, 'confirm'>): Promise<boolean> {
    return ui.confirm({
        title: t('Turn off modern sign-in?'),
        text: t('Older sign-in: an attacker on the network can weaken it, and reconnects are slower.'),
        note: t('Turn off only if your server needs it (e.g. LDAP).'),
        confirm: t('Turn off'),
        danger: true,
        safeFocus: true,
    });
}
