import type { Store } from './store.js';
import type { JsonValue } from '../protocol/frames.js';
import { wireStr } from '../protocol/coerce.js';
import { t } from '../i18n/index.js';
import { Observable } from './observable.js';

/**
 * A contact's device by a name people can read (issue #219), wherever the
 * app names one: a direct file's sender, a secret chat's device picker, an
 * OMEMO key, the device a row came from. The name, first found wins:
 *
 * 1. the device's own name for itself, its OMEMO 2 device list label
 *    (XEP-0384 §5.3.1), as libtacky hands it (`label`);
 * 2. its client as its presence says it (XEP-0115 caps, with the XEP-0232
 *    software information form where it has one): "Gajim · Linux";
 * 3. its resource, as it is.
 *
 * The raw id (the resource, the OMEMO device id) is the caller's to show
 * small or on hover (`deviceId`). Display only: nothing here is a trust
 * input, and nothing is published for our own devices.
 */

/** A resource's client as `presence resources` gives it; '' where it said nothing. */
export interface DeviceClient {
    /** The client identity's name from its caps (XEP-0115), "Gajim". */
    name: string;
    /** The XEP-0232 form's software field, when its caps carry one. */
    software: string;
    /** The XEP-0232 form's os field. */
    os: string;
}

/** What a device is known by; any part may be missing. */
export interface DeviceParts {
    /** Its OMEMO 2 label. */
    label?: string;
    client?: DeviceClient | null;
    /** Its XMPP resource (or a full JID, whose resource is taken). */
    resource?: string;
    /** Its OMEMO device id. */
    device?: number;
}

/** A `presence resources` entry's client; null when its caps are not resolved. */
export function clientOf(entry: unknown): DeviceClient | null {
    const e = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, JsonValue>) : {};
    const c = e.client && typeof e.client === 'object' && !Array.isArray(e.client) ? (e.client as Record<string, JsonValue>) : null;
    if (!c) return null;
    const out = { name: wireStr(c.name).trim(), software: wireStr(c.software).trim(), os: wireStr(c.os).trim() };
    return out.name || out.software || out.os ? out : null;
}

/** A client in words: its software and its system, "Gajim · Linux"; '' for nothing said. */
export function clientWords(c: DeviceClient | null | undefined): string {
    if (!c) return '';
    const software = c.software || c.name;
    if (software && c.os && !software.toLowerCase().includes(c.os.toLowerCase())) return `${software} · ${c.os}`;
    return software || c.os;
}

/** The resource of a full JID, or the string itself when it is a resource already. */
export function resourcePart(jid: string): string {
    const slash = jid.indexOf('/');
    return slash < 0 ? (jid.includes('@') ? '' : jid) : jid.slice(slash + 1);
}

/** A device's name for people (the order above); "Device 123" with only an id, '' with nothing. */
export function deviceName(p: DeviceParts): string {
    const label = p.label?.trim() ?? '';
    if (label) return label;
    const words = clientWords(p.client);
    if (words) return words;
    const res = resourcePart(p.resource ?? '');
    if (res) return res;
    return p.device ? t('Device {id}', { id: p.device }) : '';
}

/**
 * Its raw ids, for small print or a tooltip: the resource and "#id", each
 * only where the name does not say it already.
 */
export function deviceId(p: DeviceParts): string {
    const name = deviceName(p);
    const res = resourcePart(p.resource ?? '');
    const parts = [res && res !== name ? res : '', p.device ? `#${p.device}` : ''].filter(Boolean);
    return parts.join(' · ');
}

const MAX_JIDS = 200;

/**
 * The clients of people's resources, per account and bare JID, read from
 * `presence resources` when first asked and again when their presence
 * changes, so a list drawn before the answer is drawn again with names. A
 * resource that went offline keeps its client in memory: an OMEMO key or
 * a direct file of a device no longer online is still named by it.
 */
export class DeviceNames extends Observable {
    #store: Store;
    #clients = new Map<string, Map<string, DeviceClient>>();
    #reading = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('presence', 'Changed', (args) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid).toLowerCase();
            const k = `${acc}\n${bareOf(jid)}`;
            if (acc && jid && this.#clients.has(k)) void this.#read(acc, bareOf(jid));
        });
    }

    /** The client of a full JID's resource as known now; null when not (a read starts). */
    client(acc: string, full: string): DeviceClient | null {
        const bare = bareOf(full);
        const res = resourcePart(full);
        if (!acc || !bare || !res) return null;
        const k = `${acc}\n${bare}`;
        const known = this.#clients.get(k);
        if (!known) void this.#read(acc, bare);
        return known?.get(res) ?? null;
    }

    /** A full JID's device name: its OMEMO label when given, else its client, else its resource. */
    name(acc: string, full: string, label = ''): string {
        return deviceName({ label, client: this.client(acc, full), resource: full });
    }

    /** Read a person's resources now (a picker about to be drawn); resolves once they are in. */
    async read(acc: string, jid: string): Promise<void> {
        await this.#read(acc, bareOf(jid));
    }

    async #read(acc: string, bare: string): Promise<void> {
        const k = `${acc}\n${bare}`;
        if (this.#reading.has(k)) return;
        this.#reading.add(k);
        let v: Record<string, JsonValue> | null = null;
        try {
            v = await this.#store.backend.request<Record<string, JsonValue>>('presence', 'resources', { acc, jid: bare });
        } catch {
            // No presence module, or gone: the resources stand for themselves.
        } finally {
            this.#reading.delete(k);
        }
        const kept = this.#clients.get(k) ?? new Map<string, DeviceClient>();
        let moved = !this.#clients.has(k);
        for (const [res, entry] of Object.entries(v ?? {})) {
            const c = clientOf(entry);
            if (!c) continue;
            const old = kept.get(res);
            if (old && old.name === c.name && old.software === c.software && old.os === c.os) continue;
            kept.set(res, c);
            moved = true;
        }
        if (!this.#clients.has(k) && this.#clients.size >= MAX_JIDS) this.#clients.delete(this.#clients.keys().next().value!);
        this.#clients.set(k, kept);
        if (moved) this.changed();
    }
}

function bareOf(jid: string): string {
    const slash = jid.indexOf('/');
    return (slash < 0 ? jid : jid.slice(0, slash)).toLowerCase();
}

/** The store's one instance. */
export function deviceNames(store: Store): DeviceNames {
    return store.feature('device-names', (s) => new DeviceNames(s));
}

/**
 * An OMEMO key's device by name: its label, else the client of the
 * resource it last wrote from (`owner`'s, a bare JID), else that resource,
 * else "Device 123". `store` null names it without clients.
 */
export function keyName(store: Store | null | undefined, acc: string, owner: string, d: { label?: string; resource?: string; device: number }): string {
    const res = d.resource ?? '';
    const client = store && acc && owner && res ? deviceNames(store).client(acc, `${bareOf(owner)}/${res}`) : null;
    return deviceName({ label: d.label ?? '', client, resource: res, device: d.device });
}
