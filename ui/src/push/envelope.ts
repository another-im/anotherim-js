/**
 * Opening mod_apush's sealed summary, in the service worker.
 *
 * mod_apush (anotherim-server) seals a push's summary to the key the device
 * registered as `apushEncryptionPublicKey`, and apushd forwards the
 * envelope untouched as the Web Push body's `enc`. The envelope is
 *
 *     version(1) || ephemeral X25519 public(32) || nonce(12) || tag(16) || ciphertext
 *
 * keyed by HKDF-SHA256 over the X25519 shared secret -- salt 32 zero bytes,
 * info `apush-v2` -- into AES-256-GCM with that same string as associated
 * data (mod_apush.erl `seal/2`). WebCrypto has every piece. It wants the tag
 * after the ciphertext, where the envelope puts it before.
 *
 * The plaintext is JSON: `{"v":2,"kind":"message"|"call"|"callend"|"wake","account",
 * "chat","name"?,"nick"?,"count"?,"id"?,"archive_id"?,"media"?,"mention"?,
 * "silent"?,"reason"?}`, `callend` the end of the call `id` names (answered
 * or declined on another device, or `reason` `retracted`: the caller gave up), `mention` only ever `true`, on a groupchat push that mentions
 * this user; `silent` only ever `true`, on a message sent quietly
 * (https://ns.another.im/silent/0).
 */

const INFO = new TextEncoder().encode('apush-v2');

/**
 * What a sealed summary says (mod_apush): who, how many, what. Never the
 * text -- the server does not send it.
 */
export interface Summary {
    /** `chat`: the contact's or the room's bare JID, `room@service/nick` for a room's private message, or empty. */
    sender: string;
    /** `count`: messages from that chat pushed since the user last read or wrote there; 1 when absent. */
    count: number;
    /** `kind`: `call` for a XEP-0353 propose, `callend` for its end elsewhere, otherwise `message` (a wake reads as one with no sender). */
    kind: 'message' | 'call' | 'callend' | 'subscribe';
    /** `reason` of a `callend`: `retracted` (the caller gave up) or `elsewhere` (another device of the account took or declined it). */
    reason?: string;
    /** `name`: the roster's name for the contact, or the room's in the bookmarks. */
    name?: string;
    /** `nick`: in a room, who wrote. */
    nick?: string;
    /** `mention: true`: a groupchat push that mentions this user; absent on every other push. */
    mention?: true;
    /** `silent: true`: the message was sent quietly; shown, without sound or vibration. Absent otherwise. */
    silent?: true;
    /** `status` of a `subscribe` (anotherim-server's): the line the contact request carried. */
    status?: string;
    /**
     * A Telegram secret chat's offline nudge (`mtprotoChat`): `sender` is
     * then the secret chat's own JID, `<peer>@<gateway>/e2e-<id>`, so the
     * notice is that chat's and a tap opens it, not the contact's chat.
     */
    mtproto?: true;
}

/**
 * The secret chat a push is about when it is a Telegram secret chat's
 * offline nudge (libtacky's docs/protocol/mtproto-e2e-0.md, "The offline
 * nudge"): a plain message from the contact's bare JID that the gateway
 * sends while the device owning the chat is offline, its id
 * `e2e-<chat id>-<ms>` (tackygram's component/e2e.tcl). mod_apush names
 * only the contact (`chat`) and the id, so the secret chat's JID,
 * `<contact>/e2e-<chat id>` as libtacky keys its row, is read from the
 * two (push_notice.rs `mtproto_chat`, for the shells). Null for anything
 * else.
 */
export function mtprotoChat(sender: string, id: string): string | null {
    if (!sender || sender.includes('/') || !sender.includes('@')) return null;
    const m = /^e2e-(-?\d{1,20})-\d+$/.exec(id);
    return m ? `${sender}/e2e-${m[1]}` : null;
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

/** The summary from its JSON text; a summary that is not JSON says nothing. */
export function summaryOf(json: string): Summary {
    let f: Record<string, unknown> = {};
    try {
        const parsed: unknown = JSON.parse(json);
        if (parsed && typeof parsed === 'object') f = parsed as Record<string, unknown>;
    } catch {
        // Nothing to read: no sender, one message.
    }
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const count = Math.floor(Number(f['count'] ?? 1));
    const out: Summary = {
        sender: str(f['chat']),
        count: Number.isFinite(count) && count >= 1 ? count : 1,
        kind: f['kind'] === 'call' ? 'call' : f['kind'] === 'callend' ? 'callend' : f['kind'] === 'subscribe' ? 'subscribe' : 'message',
    };
    if (out.kind === 'subscribe' && str(f['status'])) out.status = str(f['status']);
    if (out.kind === 'callend' && str(f['reason'])) out.reason = str(f['reason']);
    if (str(f['name'])) out.name = str(f['name']);
    if (str(f['nick'])) out.nick = str(f['nick']);
    // Only a JSON `true`: mod_apush leaves the field out otherwise.
    if (f['mention'] === true) out.mention = true;
    // A quiet chat's push (mod_apush's `quiet`, libtacky#57) is shown as one
    // sent quietly, even from a server that sets `quiet` alone.
    if (f['silent'] === true || f['quiet'] === true) out.silent = true;
    // A Telegram secret chat's nudge is that chat's, not the contact's.
    const secret = out.kind === 'message' && f['count'] !== 0 && f['kind'] !== 'read' ? mtprotoChat(out.sender, str(f['id'])) : null;
    if (secret) {
        out.sender = secret;
        out.mtproto = true;
    }
    return out;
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
