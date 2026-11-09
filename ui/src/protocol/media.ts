/**
 * XEP-0454: OMEMO media sharing, in the browser's own crypto.
 *
 * An encrypted share is an ordinary HTTP upload of AES-256-GCM ciphertext,
 * with the key and IV carried in the fragment of an `aesgcm://` URL -- and a
 * fragment is never sent to a server, which is the whole trick. The URL then
 * rides inside the OMEMO body of the message, so only the recipients can read
 * even the address.
 *
 * This is the page's half of the decision recorded in `worker/tcl/stubs/`: a
 * browser uses what a browser has. `crypto.subtle` is the same AES-GCM
 * `another-omemo/src/payload.c` reaches through OpenSSL, on the same hardware
 * instructions, without the bytes crossing into a wasm heap to get there.
 *
 * The wire format is taken from `another-tacky/lib/taco/modules/file.tcl`
 * (`aesgcm_url`, `aesgcm_parse`), and the tests below check the two agree:
 *
 *     aesgcm://host/path/pic.png#<hex iv><hex key>
 *
 * The **key is always the trailing 32 bytes**. Everything before it is the IV,
 * which is 12 bytes here and in every current client, and 16 in some older
 * ones -- so a fragment is parsed from the back, never from the front.
 */

/** Bytes in an AES-256 key, and in the GCM nonce we generate. */
export const KEY_BYTES = 32;
export const IV_BYTES = 12;

/** What `crypto.subtle` appends to the ciphertext, and `upload_slot` allows for. */
export const TAG_BYTES = 16;

export interface MediaSecret {
    /** Typed over `ArrayBuffer`, not `ArrayBufferLike`: `crypto.subtle` will
     * not take a view onto a `SharedArrayBuffer`. */
    iv: Uint8Array<ArrayBuffer>;
    key: Uint8Array<ArrayBuffer>;
}

export interface EncryptedMedia extends MediaSecret {
    bytes: ArrayBuffer;
}

export function isAesgcmUrl(url: string): boolean {
    return url.toLowerCase().startsWith('aesgcm://');
}

/**
 * A XEP-0448 share encrypted with aes-256-cbc-pkcs7 (Kaidan's), as libtacky
 * 1.2.5 names it: `aescbc://host/path#<hex iv><hex key>`, the key in the
 * fragment as an `aesgcm://` one's is. The page never decrypts it: the
 * backend fetches it (`file download`), opens it and keeps it only when the
 * plaintext's announced hash matches, and `file read` gives the bytes.
 */
export function isAescbcUrl(url: string): boolean {
    return url.toLowerCase().startsWith('aescbc://');
}

/**
 * The `aesgcm://` form of an `https://` URL, with the secret in its fragment.
 * Any scheme is replaced, as `aesgcm_url`'s regexp does.
 */
export function aesgcmUrl(httpsUrl: string, { iv, key }: MediaSecret): string {
    const bare = httpsUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, 'aesgcm://');
    return `${bare}#${hex(iv)}${hex(key)}`;
}

/**
 * The `https://` URL and the secret behind an `aesgcm://` one, or `null` if it
 * is not one -- or is one with nothing usable in its fragment, which is a
 * sender we cannot read rather than a reason to throw.
 */
export function parseAesgcmUrl(url: string): ({ url: string } & MediaSecret) | null {
    if (!isAesgcmUrl(url)) return null;
    const hash = url.indexOf('#');
    if (hash < 0) return null;
    const fragment = url.slice(hash + 1);
    // Two hex digits a byte, and a key's worth must be left over for the IV.
    if (!/^[0-9a-fA-F]+$/.test(fragment) || fragment.length <= KEY_BYTES * 2) return null;
    const ivHex = fragment.slice(0, fragment.length - KEY_BYTES * 2);
    if (ivHex.length % 2) return null;
    return {
        url: `https://${url.slice('aesgcm://'.length, hash)}`,
        iv: unhex(ivHex),
        key: unhex(fragment.slice(ivHex.length)),
    };
}

/** A fresh key and IV, and the ciphertext (tag included) to upload. */
export async function encryptMedia(plaintext: BufferSource): Promise<EncryptedMedia> {
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const key = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
    const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(key, 'encrypt'), plaintext);
    return { bytes, iv, key };
}

/**
 * Why an encrypted share did not decrypt.
 *
 * `crypto.subtle` says only `OperationError` -- in WebKit "The operation
 * failed for an operation-specific reason" -- for every way AES-GCM can
 * fail, and a reader shown that has nothing to go on. At this layer they
 * all mean one thing: the bytes are not what the key in the message sealed
 * (cut short, replaced, a mix of two downloads), or the key is not theirs.
 * `reason` tells apart the cases this side can; `causeName` is the
 * engine's own error name, for the log.
 */
export class MediaDecryptError extends Error {
    constructor(
        readonly reason: 'short' | 'tag' | 'secret',
        message: string,
        readonly causeName = '',
        /** The bytes that were given to decrypt, when there were any. */
        readonly received?: number,
    ) {
        super(message);
        this.name = 'MediaDecryptError';
    }
}

/**
 * The plaintext behind a ciphertext.
 *
 * Throws a `MediaDecryptError` when the tag does not check out, which is the
 * point of GCM: a file that has been tampered with in transit fails here
 * rather than reaching a decoder. The caller reports it as a failed transfer.
 *
 * A 12- and a 16-byte IV both work in every engine this runs in, WebKitGTK
 * included (checked there against another implementation's vectors, from
 * an empty file to 20 MB); GCM hashes an IV of any length but 12 into its
 * first counter block.
 */
export async function decryptMedia(ciphertext: BufferSource, { iv, key }: MediaSecret): Promise<ArrayBuffer> {
    if (key.byteLength !== KEY_BYTES || iv.byteLength === 0) {
        throw new MediaDecryptError('secret', `the key in the message is not usable (iv ${iv.byteLength} bytes)`);
    }
    if (ciphertext.byteLength < TAG_BYTES) {
        throw new MediaDecryptError(
            'short',
            `only ${ciphertext.byteLength} bytes, less than the ${TAG_BYTES}-byte tag`,
            '',
            ciphertext.byteLength,
        );
    }
    try {
        return await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await aesKey(key, 'decrypt'), ciphertext);
    } catch (err) {
        const name = typeof err === 'object' && err !== null && 'name' in err ? String(err.name) : typeof err;
        throw new MediaDecryptError('tag', 'the bytes do not match the key in the message', name, ciphertext.byteLength);
    }
}

function aesKey(raw: Uint8Array<ArrayBuffer>, use: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
    // Not extractable: nothing here ever needs it back, and the one place the
    // key legitimately leaves is the URL fragment, built from `raw`.
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [use]);
}

function hex(bytes: Uint8Array<ArrayBuffer>): string {
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function unhex(s: string): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
    return out;
}
