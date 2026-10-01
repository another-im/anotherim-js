/**
 * Opening mod_another_fpush's sealed summary, in the service worker.
 *
 * mod_another_fpush (another-fpush, formerly mod_fpush) encrypts a push's
 * summary to the key the device registered as `fpushEncryptionPublicKey`
 * (`mod_another_fpush_crypto.erl`), and fpush forwards the envelope untouched as the
 * Web Push body's `enc`. Envelope v1 is
 *
 *     version(1) || ephemeral X25519 public(32) || nonce(12) || tag(16) || ciphertext
 *
 * keyed by HKDF-SHA256 over the X25519 shared secret -- salt 32 zero bytes,
 * info `anotherim-fpush-encrypted-v1` -- into AES-256-GCM with that same
 * string as associated data. WebCrypto has every piece. It wants the tag
 * after the ciphertext, where the envelope puts it before.
 *
 * The plaintext is the XEP-0357 summary form, as XML. A service worker has no
 * DOMParser, so the few fields it needs are read by hand (`summaryFields`).
 */

const INFO = new TextEncoder().encode('anotherim-fpush-encrypted-v1');

/**
 * What a sealed summary says (mod_another_fpush): who, how many, what. Never
 * the text -- the server stopped sending it, and a `last-message-body` an
 * older server still sends is not read, so it cannot reach a notice.
 */
export interface Summary {
    /** `last-message-sender`: the sender's bare JID (a room's for a groupchat), or empty. */
    sender: string;
    /** `message-count`: messages from that sender pushed since the device was last online; 1 when absent (an older server). */
    count: number;
    /** `kind`: `call` for a XEP-0353 propose, otherwise `message`. */
    kind: 'message' | 'call';
}

export async function openEnvelope(b64: string, privateKey: CryptoKey): Promise<string> {
    const env = fromBase64(b64);
    if (env.length < 1 + 32 + 12 + 16 || env[0] !== 1) throw new Error('not a v1 envelope');
    const ephemeral = env.slice(1, 33);
    const nonce = env.slice(33, 45);
    const tag = env.slice(45, 61);
    const ciphertext = env.slice(61);

    const peer = await crypto.subtle.importKey('raw', ephemeral, { name: 'X25519' }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: peer }, privateKey, 256);
    const ikm = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: INFO },
        ikm,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt'],
    );
    const sealed = new Uint8Array(ciphertext.length + tag.length);
    sealed.set(ciphertext);
    sealed.set(tag, ciphertext.length);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: INFO, tagLength: 128 }, key, sealed);
    return new TextDecoder().decode(plain);
}

/** The summary form's values by `var`, from its XML text. */
export function summaryFields(xml: string): Record<string, string> {
    const out: Record<string, string> = {};
    const field = /<field\b([^>]*?)(?:\/>|>([\s\S]*?)<\/field>)/g;
    for (const m of xml.matchAll(field)) {
        const v = /\bvar=(["'])(.*?)\1/.exec(m[1] ?? '');
        if (!v) continue;
        const value = /<value>([\s\S]*?)<\/value>/.exec(m[2] ?? '');
        out[unescape(v[2] ?? '')] = value ? unescape(value[1] ?? '') : '';
    }
    return out;
}

export function summaryOf(xml: string): Summary {
    const f = summaryFields(xml);
    const count = Math.floor(Number(f['message-count'] ?? 1));
    return {
        sender: f['last-message-sender'] ?? '',
        count: Number.isFinite(count) && count >= 1 ? count : 1,
        kind: f['kind'] === 'call' ? 'call' : 'message',
    };
}

function unescape(s: string): string {
    return s
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
        .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&amp;/g, '&');
}

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
    const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, ''));
    const out = new Uint8Array(new ArrayBuffer(s.length));
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
}

export function toBase64(bytes: ArrayBuffer | Uint8Array, url = false): string {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    for (const c of b) s += String.fromCharCode(c);
    const std = btoa(s);
    return url ? std.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : std;
}
