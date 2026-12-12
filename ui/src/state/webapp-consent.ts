import { localJson, localSetJson } from './local.js';
import { WEBAPP_CONSENT_KEY } from './local-keys.js';

/*
 * The contacts whose web apps the user let open on this device (asked once
 * per account and contact: "{bot} opens its own web page..."), kept in the
 * page's localStorage as `acc\u001fbot` lines; dropped with the account
 * (local-keys.ts forgetLocal) and with Start over.
 */

const SEP = '\u001f';

function all(): string[] {
    const v = localJson(WEBAPP_CONSENT_KEY);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

const key = (acc: string, bot: string) => `${acc}${SEP}${bot.toLowerCase()}`;

export function hasConsent(acc: string, bot: string): boolean {
    return all().includes(key(acc, bot));
}

export function grantConsent(acc: string, bot: string): void {
    const list = all();
    const k = key(acc, bot);
    if (!list.includes(k)) localSetJson(WEBAPP_CONSENT_KEY, [...list, k]);
}

/** The contacts of `acc` the user let open, read before the account's entries go. */
export function consentedBots(acc: string): string[] {
    return all()
        .filter((k) => k.startsWith(`${acc}${SEP}`))
        .map((k) => k.slice(acc.length + 1));
}
