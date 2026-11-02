import type { Store } from './store.js';

/**
 * Which of our account's sessions is this device: My profile's sessions
 * list marks it "this device" (the user, 2026-10-27: "in my profile please
 * add my current online devices - like for other contacts").
 *
 * libtacky (1.1.7) says the full JID the server bound for the account's
 * current session: `conn bound_jid` answers it, the server's choice
 * whatever was asked for (an RFC 6120 bind, XEP-0386 Bind 2) and the one
 * bound before on an XEP-0198 resume, "" while there is no stream; `conn
 * <Bound>` says each new one. So the resource is read, not worked out
 * (this file recomputed ejabberd's Bind 2 resource from the user-agent id
 * before).
 *
 * Among XEP-0494 clients, which carry no resource in the XEP, this device
 * is the one whose id is our XEP-0388 user-agent id (`account
 * user_agent_id`): Prosody's mod_client_management lists a SASL2 client as
 * `client/<user-agent id>`; or the one whose resource a server adds is ours.
 */
export interface ThisDevice {
    /** The resource bound now; '' while there is no stream. */
    resource: string;
    /** This device's XEP-0388 user-agent id; '' when unknown. */
    uaId: string;
}

export const NO_DEVICE: ThisDevice = { resource: '', uaId: '' };

/** The resource of a full JID; '' for a bare one. */
export function resourceOf(jid: string): string {
    const slash = jid.indexOf('/');
    return slash < 0 ? '' : jid.slice(slash + 1);
}

/** What tells this device apart, read from libtacky; NO_DEVICE when it does not answer. */
export async function readThisDevice(store: Store, acc: string): Promise<ThisDevice> {
    const [bound, ua] = await Promise.allSettled([
        store.backend.request<string>('conn', 'bound_jid', { acc }),
        store.backend.request<string>('account', 'user_agent_id', { acc }),
    ]);
    const resource = bound.status === 'fulfilled' ? resourceOf(String(bound.value ?? '')) : '';
    const uaId = ua.status === 'fulfilled' && ua.value ? String(ua.value) : '';
    return { resource, uaId };
}

/** Whether `resource` is this device's. */
export function isThisDevice(resource: string, d: ThisDevice): boolean {
    return !!resource && !!d.resource && resource === d.resource;
}

/** Whether an XEP-0494 client id is this device's: our user-agent id, alone or after a `kind/` prefix. */
export function isThisClient(id: string, d: ThisDevice): boolean {
    if (!id || !d.uaId) return false;
    return id === d.uaId || id.endsWith(`/${d.uaId}`);
}
