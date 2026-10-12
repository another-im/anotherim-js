/**
 * The recovery phrase: the passphrase slot beside a hardware-held key, drawn
 * by the app and shown once, to open the store if the device's key is lost.
 * Six groups of five Crockford base32 characters (no I, L, O, U): 150 bits
 * from the platform's CSPRNG.
 */

/** Crockford's base32 alphabet. */
export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const GROUPS = 6;
export const GROUP_LEN = 5;

/** The bits a phrase carries. */
export const PHRASE_BITS = GROUPS * GROUP_LEN * 5;

/** A fresh phrase, `XXXXX-XXXXX-…`. `random` fills a buffer (crypto.getRandomValues). */
export function generatePhrase(random: (buf: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
    const n = GROUPS * GROUP_LEN;
    // 32 symbols: the low five bits of a byte are uniform, no rejection needed.
    const bytes = random(new Uint8Array(n));
    let out = '';
    for (let i = 0; i < n; i++) {
        if (i && i % GROUP_LEN === 0) out += '-';
        out += ALPHABET[bytes[i]! & 31];
    }
    return out;
}

/** Whether a text has a phrase's shape (what Copy put on the clipboard, read back). */
export function isPhrase(text: string): boolean {
    return new RegExp(`^[${ALPHABET}]{${GROUP_LEN}}(-[${ALPHABET}]{${GROUP_LEN}}){${GROUPS - 1}}$`).test(text);
}
