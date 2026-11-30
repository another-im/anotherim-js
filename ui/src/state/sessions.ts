import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { t } from '../i18n/index.js';
import { isThisClient, isThisDevice, type ThisDevice } from './this-device.js';
import { CLIENT_NAME, type OmemoDevice } from './omemo.js';
import { wireBool, wireStr } from '../protocol/coerce.js';

/**
 * Our account's sessions, for My profile: a list to read.
 *
 * Two sources:
 *   - XEP-0494 Client Access Management (urn:xmpp:cam:0, version 0.1.0;
 *     libtacky's `clients supported` and `clients list`, which also speak
 *     Prosody's pre-XEP xmpp:prosody.im/protocol/manage-clients): every
 *     client that signed in or holds a grant, connected or not. Prosody's
 *     mod_client_management answers it, and ejabberd with
 *     anotherim-server's mod_client_access.
 *   - Where the server answers neither, our own presence resources
 *     (`presence resources`), as a contact's "Devices" has them: only the
 *     devices online now.
 *
 * anotherim-server's mod_client_access adds to each client, in
 * https://ns.another.im/client-access/0, its live sessions (<session resource ip state
 * since conn/>, state online or hibernated), its push registrations
 * (<push service/>) and, with none live, the address it last came from
 * (<last-address ip/>); libtacky hands them on as `sessions`,
 * `push` (service JIDs) and `last_ip`. A client whose session's resource is
 * the one this device bound is this device, and its online resource gives
 * it its device form and show. Without them, this device is the client
 * listed by our user-agent id (Prosody's `client/<id>`), and the form is
 * guessed from the user agent's words.
 */

/** One session or client of our account, as My profile draws it. */
export interface Session {
    /** The XEP-0494 client id; '' for a presence resource. */
    id: string;
    /** The software's name, else the client name from caps, else the resource. */
    name: string;
    /** The user agent's device name; '' when none. */
    device: string;
    /** The XEP-0030 client type: pc, phone, tablet, web; '' when unknown. */
    form: string;
    /** The operating system, when the user agent or caps name one; '' otherwise. */
    platform: string;
    /** The address it connects from, when the server says; '' otherwise. */
    ip: string;
    /** Its resource, when known. */
    resource: string;
    /** Online now: an XEP-0494 connected client, or an online resource. */
    connected: boolean;
    /** Connected by the XEP but with no online resource: an XEP-0198 session waiting to resume. */
    hibernated: boolean;
    /** When its live session began, ms; 0 when not said. */
    since: number;
    /** It holds a push registration (XEP-0357). */
    push: boolean;
    /** When it first signed in, ms; 0 when not said. */
    firstSeen: number;
    /** When it last used its access, ms; 0 when not said. */
    lastSeen: number;
    /** How it signs in: password, grant, fast. */
    auth: string[];
    /** Its presence show, for an online resource; '' otherwise. */
    show: string;
    /** XEP-0319 idle since, µs; 0 in use. */
    idleSince: number;
    /** This is the device the app runs on. */
    here: boolean;
}

/** What the sessions list draws. */
export interface Sessions {
    /** The server answered XEP-0494 (or Prosody's namespace) with its list of clients. */
    managed: boolean;
    /** Online now: this device first, then by last use. */
    online: Session[];
    /** Signed in but not connected: hibernated sessions and clients holding a grant or a token. */
    signedIn: Session[];
}

/** An online resource of ours, from `presence resources`. */
export interface OwnResource {
    resource: string;
    form: string;
    client: string;
    os: string;
    show: string;
    idleSince: number;
}

/** An ISO 8601 stamp as ms; 0 for none or one that does not parse. */
export function isoMs(s: string): number {
    if (!s) return 0;
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : 0;
}

/** Our online resources from a `presence resources` reply. */
export function ownResources(v: Record<string, JsonValue> | null | undefined): OwnResource[] {
    return Object.entries(v ?? {}).map(([resource, p]) => {
        const r = (p && typeof p === 'object' && !Array.isArray(p) ? p : {}) as Record<string, JsonValue>;
        const c = r.client && typeof r.client === 'object' && !Array.isArray(r.client) ? (r.client as Record<string, JsonValue>) : {};
        return {
            resource,
            form: wireStr(r.client_form),
            client: wireStr(c.name),
            os: wireStr(c.os),
            show: wireStr(r.show),
            idleSince: Number(r.idle_since ?? 0) || 0,
        };
    });
}

/**
 * The device form and the operating system read from a user agent's words
 * (its software and device names): what the XEP gives when the server does
 * not name the resource. Nothing recognised leaves both ''.
 */
export function guessPlatform(words: string): { form: string; platform: string } {
    const w = words.toLowerCase();
    if (/\bandroid\b/.test(w)) return { form: 'phone', platform: 'Android' };
    if (/\bipad\b/.test(w)) return { form: 'tablet', platform: 'iPadOS' };
    if (/\b(iphone|ios)\b/.test(w)) return { form: 'phone', platform: 'iOS' };
    if (/\btab(let)?\b/.test(w)) return { form: 'tablet', platform: '' };
    if (/\b(windows|win32|win64)\b/.test(w)) return { form: 'pc', platform: 'Windows' };
    if (/\b(macos|mac os|macbook|imac|darwin)\b/.test(w)) return { form: 'pc', platform: 'macOS' };
    if (/\b(linux|ubuntu|debian|fedora|arch)\b/.test(w)) return { form: 'pc', platform: 'Linux' };
    if (/\b(web|browser|firefox|chrome|chromium|safari)\b/.test(w)) return { form: 'web', platform: '' };
    return { form: '', platform: '' };
}

const asObj = (v: JsonValue | undefined): Record<string, JsonValue> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, JsonValue>) : {};

const asList = (v: JsonValue | undefined): JsonValue[] => (Array.isArray(v) ? v : []);

/** A `clients list` reply's client as a Session, joined to its online resource. */
function fromClient(c: Record<string, JsonValue>, res: OwnResource[], me: ThisDevice): Session {
    // mod_client_access's live sessions; a flat `resource` (and `state`, `ip`) read the same way.
    const live = asList(c.sessions).map(asObj);
    if (!live.length && (wireStr(c.resource) || wireStr(c.state))) live.push({ resource: wireStr(c.resource), state: wireStr(c.state), ip: wireStr(c.ip) });
    const mine = live.find((x) => isThisDevice(wireStr(x.resource), me));
    const awake = live.filter((x) => wireStr(x.state) !== 'hibernated');
    const lead = mine ?? awake[0] ?? live[0];
    const resource = wireStr(lead?.resource);
    const on = res.find((r) => live.some((x) => wireStr(x.resource) === r.resource));
    const software = wireStr(c.software);
    const device = wireStr(c.device);
    const guess = guessPlatform(`${software} ${device}`);
    const connected = wireBool(c.connected);
    // Connected by the XEP, but every session it has waits to resume (XEP-0198); where the
    // server says no state, when none of the resources it names is online.
    const stated = live.some((x) => wireStr(x.state));
    const hibernated =
        connected && !mine && live.length > 0 && (stated ? awake.length === 0 : res.length > 0 && !on);
    const since = live.map((x) => isoMs(wireStr(x.since))).filter((x) => x > 0);
    const id = wireStr(c.id);
    const push = asList(c.push).length > 0;
    return {
        id,
        name: software || on?.client || device || (push ? t('Push notifications') : '') || resource || t('Unknown app'),
        device: software || on?.client ? device : '',
        form: on?.form || guess.form,
        platform: wireStr(c.os) || on?.os || guess.platform,
        ip: wireStr(lead?.ip) || wireStr(c.ip) || wireStr(c.last_ip),
        resource,
        connected: connected && !hibernated,
        hibernated,
        since: since.length ? Math.min(...since) : 0,
        push,
        firstSeen: isoMs(wireStr(c.first_seen)),
        lastSeen: isoMs(wireStr(c.last_seen)),
        auth: asList(c.auth).map(String),
        show: on?.show ?? '',
        idleSince: on?.idleSince ?? 0,
        here: !!mine || isThisClient(id, me),
    };
}

/** An online resource as a Session, for a server without XEP-0494. */
function fromResource(r: OwnResource, me: ThisDevice): Session {
    const guess = guessPlatform(r.client);
    return {
        id: '',
        name: r.client || r.resource,
        device: '',
        form: r.form || guess.form,
        platform: r.os || guess.platform,
        ip: '',
        resource: r.resource,
        connected: true,
        hibernated: false,
        since: 0,
        push: false,
        firstSeen: 0,
        lastSeen: 0,
        auth: [],
        show: r.show,
        idleSince: r.idleSince,
        here: isThisDevice(r.resource, me),
    };
}

/** Online now: this device first, then the ones in use, then by last use, then by name. */
function onlineOrder(a: Session, b: Session): number {
    if (a.here !== b.here) return a.here ? -1 : 1;
    const ai = a.idleSince > 0;
    const bi = b.idleSince > 0;
    if (ai !== bi) return ai ? 1 : -1;
    if (a.idleSince !== b.idleSince) return b.idleSince - a.idleSince;
    if (a.lastSeen !== b.lastSeen) return b.lastSeen - a.lastSeen;
    return a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Not connected: the most recently used first. */
function seenOrder(a: Session, b: Session): number {
    return b.lastSeen - a.lastSeen || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * The list from a `clients list` reply (null: the server lists no clients)
 * and our online resources.
 */
export function buildSessions(clients: JsonValue[] | null, res: OwnResource[], me: ThisDevice): Sessions {
    if (!clients) {
        return { managed: false, online: res.map((r) => fromResource(r, me)).sort(onlineOrder), signedIn: [] };
    }
    const all = clients
        .filter((c): c is Record<string, JsonValue> => !!c && typeof c === 'object' && !Array.isArray(c))
        .map((c) => fromClient(c, res, me));
    return {
        managed: true,
        online: all.filter((s) => s.connected).sort(onlineOrder),
        signedIn: all.filter((s) => !s.connected).sort(seenOrder),
    };
}

/**
 * Read both sources: `clients list` where `clients supported` says the
 * server manages clients (urn:xmpp:cam:0 in disco#info, or
 * a list answered in either namespace; never an error), else, or when the
 * list fails, our presence resources alone. The resources fail to nothing.
 */
export async function readSessions(store: Store, acc: string, me: ThisDevice): Promise<Sessions> {
    const [supported, res] = await Promise.allSettled([
        store.backend.request<boolean>('clients', 'supported', { acc }),
        store.backend.request<Record<string, JsonValue>>('presence', 'resources', { acc, jid: acc }),
    ]);
    const resources = res.status === 'fulfilled' ? ownResources(res.value) : [];
    let clients: JsonValue[] | null = null;
    if (supported.status === 'fulfilled' && supported.value === true) {
        try {
            const list = await store.backend.request<JsonValue[]>('clients', 'list', { acc });
            if (Array.isArray(list)) clients = list;
        } catch {
            // Listed as supported, but the list failed this time: what is online.
        }
    }
    return buildSessions(clients, resources, me);
}

/**
 * What a device's own name says beyond its software's, for the line that
 * already names the software (views/own-sessions.ts): the name with that
 * software's name taken off where it starts with it, or with this client's
 * (`CLIENT_NAME`, the label every another.im install publishes until it is
 * renamed), and the separator after it; '' where it says nothing more.
 * "anotherim-js: btw, arch" under anotherim-js is "btw, arch", "another.im
 * (Js)" is '', "Pixel 8" stays.
 */
export function shortDeviceName(name: string, software: string): string {
    const n = name.trim().replace(/\s+/g, ' ');
    // The longer first: "another.im (Js)" is this client's whole name, not another.im's and "(Js)".
    for (const prefix of [software.trim(), CLIENT_NAME].sort((a, b) => b.length - a.length)) {
        if (!prefix) continue;
        if (n.toLowerCase() === prefix.toLowerCase()) return '';
        if (!n.toLowerCase().startsWith(prefix.toLowerCase())) continue;
        const rest = n.slice(prefix.length);
        if (/^[\s:·,–—-]/.test(rest)) return rest.replace(/^[\s:·,–—-]+/, '').trim();
    }
    return n;
}

/** A name as the matching below compares it: trimmed, spaces collapsed, case folded; '' for none. */
function nameKey(s: string): string {
    return s.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The names a session may have published as its OMEMO device label, most
 * telling first: its device name and its resource; then its software's
 * name, alone or with the platform or the device in brackets.
 */
function sessionKeys(s: Session): [string[], string[]] {
    const named = (a: string, b: string) => (a && b ? `${a} (${b})` : '');
    const strong = [s.device, s.resource].map(nameKey).filter(Boolean);
    const weak = [s.name, named(s.name, s.platform), named(s.name, s.device)].map(nameKey).filter(Boolean);
    return [strong, weak];
}

/**
 * Of devices last seen sending from one resource (an install made again
 * under it), the one seen there last; none on a tie.
 */
function newestSeen(ds: readonly OmemoDevice[]): OmemoDevice | undefined {
    const [a, b] = [...ds].sort((x, y) => (y.resourceSeen ?? 0) - (x.resourceSeen ?? 0));
    return (a.resourceSeen ?? 0) > (b.resourceSeen ?? 0) ? a : undefined;
}

/**
 * Which of our other OMEMO devices each session is, for its fingerprint
 * and trust lock. Neither XEP links the two: an
 * XMPP session says its resource and software, an OMEMO device its id and
 * the label it publishes (XEP-0384 0.9). libtacky records, for
 * each of our devices, the resource it was last seen sending from, so a
 * session first gets the device whose resource is its own, exactly; where
 * none is known, one of the session's names (its device name or resource,
 * then its software's) must be that device's label (every another.im
 * install labels itself alike until renamed, so that alone leaves most
 * bare). At each step a pairing counts only where it is the only one
 * either side has (of two devices last seen at one resource, the later
 * one): two sessions named alike, or two devices labelled alike, get
 * none, nor at the next step -- a key shown beside
 * the wrong device, with a Verified a tap away, is worse than no key. Only
 * active devices whose key has arrived; this device is the caller's
 * (`ownFingerprint`), never here. Keyed by the session object.
 */
export function omemoForSessions(sessions: readonly Session[], devices: readonly OmemoDevice[]): Map<Session, OmemoDevice> {
    const out = new Map<Session, OmemoDevice>();
    let free = devices.filter((d) => d.active && d.fingerprint && (d.resource || nameKey(d.label)));
    let open = sessions.filter((s) => !s.here);
    // Step 0: the resource the device was last seen sending from; 1 and 2: its label.
    const pairs = (tier: 0 | 1 | 2, s: Session, d: OmemoDevice): boolean =>
        tier === 0 ? !!s.resource && s.resource === d.resource : sessionKeys(s)[tier - 1].includes(nameKey(d.label)) && !!nameKey(d.label);
    for (const tier of [0, 1, 2] as const) {
        const bySession = new Map<Session, OmemoDevice[]>();
        const byDevice = new Map<OmemoDevice, Session[]>();
        for (const s of open) {
            for (const d of free) {
                if (!pairs(tier, s, d)) continue;
                bySession.set(s, [...(bySession.get(s) ?? []), d]);
                byDevice.set(d, [...(byDevice.get(d) ?? []), s]);
            }
        }
        for (const [s, ds] of bySession) {
            const d = ds.length === 1 ? ds[0] : tier === 0 ? newestSeen(ds) : undefined;
            if (d && byDevice.get(d)?.length === 1) out.set(s, d);
        }
        // Taken, or contested at this step: out of the next one too.
        const taken = new Set(out.values());
        free = free.filter((d) => !taken.has(d) && !byDevice.has(d));
        open = open.filter((s) => !out.has(s) && !bySession.has(s));
    }
    return out;
}
