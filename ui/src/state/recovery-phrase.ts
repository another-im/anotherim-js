/**
 * The recovery phrase (the user, 2026-10-12): when the store is encrypted
 * with a key this device's hardware holds, the passphrase slot beside it is
 * not one the person invents but one the app draws and shows once, to be
 * written down. It opens the store if this device's key is ever lost (a
 * reset, a new device, a keyring wiped); the full recovery process comes
 * later.
 *
 * Six groups of five characters of Crockford's base32 (no I, L, O or U, so
 * nothing reads as another letter): 30 characters of 5 bits, 150 bits drawn
 * from the platform's CSPRNG, past the 128 asked for.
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
