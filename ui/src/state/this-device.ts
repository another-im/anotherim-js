import type { Store } from './store.js';

/**
 * Which of our account's online resources is this device: My profile's
 * "Online on" marks it "this device" (the user, 2026-10-27: "in my profile
 * please add my current online devices - like for other contacts").
 *
 * libtacky does not hand out the full JID it bound, so the resource is
 * worked out from what it does hand out:
 *   - the account's stable resource (`account get`'s `resource`), which a
 *     server binding by RFC 6120 §7 gives us as asked;
 *   - this device's XEP-0388 user-agent id (`account user_agent_id`), from
 *     which ejabberd's XEP-0386 Bind 2 makes the resource it binds:
 *     `<tag>.<tail>`, the tail ten characters of the URL-ish base64 of
 *     SHA-1("salt" user server uaid) from the second on (xmpp_stream_in.erl
 *     process_bind2), the same on every connection of this device.
 * A server that binds otherwise leaves no line marked; nothing is guessed.
 */
export interface ThisDevice {
    /** The resource asked for at bind; '' when unknown. */
    resource: string;
    /** ejabberd's Bind 2 tail for this device; '' when unknown. */
    tail: string;
}

export const NO_DEVICE: ThisDevice = { resource: '', tail: '' };

/** ejabberd's Bind 2 resource tail for `acc` and this device's user-agent id; '' without WebCrypto. */
export async function bind2Tail(acc: string, uaId: string): Promise<string> {
    const at = acc.indexOf('@');
    const subtle = globalThis.crypto?.subtle;
    if (at <= 0 || !uaId || !subtle) return '';
    const bytes = new TextEncoder().encode(`salt${acc.slice(0, at)}${acc.slice(at + 1)}${uaId}`);
    const hash = new Uint8Array(await subtle.digest('SHA-1', bytes));
    let bin = '';
    for (const b of hash) bin += String.fromCharCode(b);
    return btoa(bin).replace(/[+/]/g, '-').slice(1, 11);
}

/** What tells this device's resource apart, read from libtacky; NO_DEVICE when it does not answer. */
export async function readThisDevice(store: Store, acc: string): Promise<ThisDevice> {
    const [info, ua] = await Promise.allSettled([
        store.api.accountGet(acc),
        store.backend.request<string>('account', 'user_agent_id', { acc }),
    ]);
    const resource = info.status === 'fulfilled' ? String(info.value?.resource ?? '') : '';
    let tail = '';
    if (ua.status === 'fulfilled' && ua.value) {
        try {
            tail = await bind2Tail(acc, String(ua.value));
        } catch {
            // No digest here: the stable resource alone.
        }
    }
    return { resource, tail };
}

/** Whether `resource` is this device's. */
export function isThisDevice(resource: string, d: ThisDevice): boolean {
    if (!resource) return false;
    if (d.resource && resource === d.resource) return true;
    return !!d.tail && (resource === d.tail || resource.endsWith(`.${d.tail}`));
}
