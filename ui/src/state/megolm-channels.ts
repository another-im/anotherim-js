import type { JsonValue } from '../protocol/frames.js';
import { roomOf } from '../protocol/model.js';
import { MEGOLM_NS } from '../protocol/megolm.js';
import { matrixChats } from './matrix.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';

/*
 * MUX channels in Megolm mode (megolm-0 §5.2: a channel requiring
 * https://ns.another.im/megolm/0, a room at its own JID whose chat the
 * matrix module encrypts): whether a new channel may be made in that mode
 * (the service advertises megolm/0, this device has a Megolm device), and
 * whether this device can use a listed one.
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

    /** Whether the MUX service advertises megolm/0 (its disco#info, asked once); undefined while asked. */
    serviceHas(acc: string, service: string): boolean | undefined {
        const k = `${acc}\n${service.toLowerCase()}`;
        const have = this.#services.get(k);
        if (have) return have.includes(MEGOLM_NS);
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
