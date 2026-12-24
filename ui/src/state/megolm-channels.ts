import type { JsonValue } from '../protocol/frames.js';
import { roomOf } from '../protocol/model.js';
import { MEGOLM_NS } from '../protocol/megolm.js';
import { CLEAR_NS } from '../protocol/requires.js';
import { matrixChats } from './matrix.js';
import { Observable } from './observable.js';
import { tn } from '../i18n/index.js';
import type { MuxChannel } from '../protocol/mux.js';
import type { Store } from './store.js';

/*
 * MUX channels in Megolm mode (megolm-0 §5.2: a channel requiring
 * https://ns.another.im/megolm/0, a room at its own JID whose chat the
 * matrix module encrypts): whether a new channel may be made in that mode
 * (the service advertises megolm/0, this device has a Megolm device), and
 * whether this device can use a listed one. Whether the service makes
 * unencrypted channels (mux-0 §6.3) is read from the same answer.
 */
export class MegolmChannels extends Observable {
    #store: Store;
    /** The MUX services' disco#info features by account and service (empty when it would not answer); absent while asked. */
    #services = new Map<string, string[]>();
    #asking = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        // The Megolm device read (own_keys) or the setting changed: what is offered changes with it.
        matrixChats(store).subscribe(() => this.changed());
        store.backend.on('conn', 'State', (a: Record<string, JsonValue>) => {
            if (a.state !== 'connected') return;
            const acc = String(a.acc ?? '');
            for (const k of [...this.#services.keys()]) if (k.startsWith(`${acc}\n`)) this.#services.delete(k);
            this.changed();
        });
    }

    /** Whether this device has a Megolm device for the account (`own_keys` answers one; none in the web build or with Megolm off); undefined while not read. */
    device(acc: string): boolean | undefined {
        const m = matrixChats(this.#store);
        if (!m.enabled) return false;
        const k = m.ownKeys(acc);
        if (!k) return undefined;
        return !!k.device_id;
    }

    /** Whether the MUX service advertises a feature, megolm/0 unless named (its disco#info, asked once); undefined while asked. */
    serviceHas(acc: string, service: string, ns: string = MEGOLM_NS): boolean | undefined {
        const k = `${acc}\n${service.toLowerCase()}`;
        const have = this.#services.get(k);
        if (have) return have.includes(ns);
        if (acc && !this.#asking.has(k)) {
            this.#asking.add(k);
            this.#store.backend
                .request<{ features?: string[] }>('disco', 'info', { acc, jid: service.toLowerCase() })
                .then(
                    (info) => void this.#services.set(k, Array.isArray(info?.features) ? info.features.filter((f) => typeof f === 'string') : []),
                    () => void this.#services.set(k, []),
                )
                .finally(() => {
                    this.#asking.delete(k);
                    this.changed();
                });
        }
        return undefined;
    }

    /** Whether a new text channel of `room` may be made without encryption: its service says mux/clear/0; undefined while asked. */
    clearOffered(acc: string, room: string): boolean | undefined {
        const service = roomOf(room).split('@')[1] ?? '';
        return service ? this.serviceHas(acc, service, CLEAR_NS) : false;
    }

    /** Whether a new channel of `room` may be made in Megolm mode; undefined while either half is still asked. */
    modeOffered(acc: string, room: string): boolean | undefined {
        const service = roomOf(room).split('@')[1] ?? '';
        if (!service) return false;
        const has = this.serviceHas(acc, service);
        const device = this.device(acc);
        if (has === false || device === false) return false;
        return has === undefined || device === undefined ? undefined : true;
    }
}

export function megolmChannels(store: Store): MegolmChannels {
    return store.feature('megolmChannels', (s) => new MegolmChannels(s));
}

/**
 * How often a Megolm channel's room key changes (megolm-0 §7: after
 * `rotation_period_ms` or `rotation_period_msgs`, whichever comes first;
 * also whenever a member leaves or a device that had it goes), in one
 * line: "A new key every 7 days or 100 messages". The defaults where the
 * channel says nothing; '' for no channel.
 */
export function megolmRotationText(c: Pick<MuxChannel, 'rotation_period_ms' | 'rotation_period_msgs'> | undefined): string {
    if (!c) return '';
    const ms = Number(c.rotation_period_ms) > 0 ? Number(c.rotation_period_ms) : 604_800_000;
    const msgs = Number(c.rotation_period_msgs) > 0 ? Math.round(Number(c.rotation_period_msgs)) : 100;
    const hours = Math.max(1, Math.round(ms / 3_600_000));
    const period = hours % 24 === 0 ? tn('{n} day', '{n} days', hours / 24) : tn('{n} hour', '{n} hours', hours);
    return tn('A new key every {period} or {n} message', 'A new key every {period} or {n} messages', msgs, { period });
}
