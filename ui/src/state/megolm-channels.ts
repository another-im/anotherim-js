import type { JsonValue } from '../protocol/frames.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { MM_API, MM_NS, channelOfRow, chatIsMegolm, missingMegolm, mxidInput, requiresMegolm, validMxid, type MegolmChannel, type MegolmMember } from '../protocol/mux-megolm.js';
import { t } from '../i18n/index.js';
import { matrixChats } from './matrix.js';
import { mux } from './mux.js';
import { Observable, errorText } from './observable.js';
import type { Store } from './store.js';

/*
 * Megolm channels for the page (https://ns.another.im/mux-megolm/0, the MG
 * design §3.4; libtacky's names are protocol/mux-megolm.ts's alone):
 * whether a new channel may be one (the service has the feature and this
 * device a Matrix device), whether this device can use a listed one, the
 * row of its Matrix room, and the Matrix guests (invite, remove, the
 * room's members). libtacky joins the room by itself once the MUX room
 * lists the channel; the app only opens its chat.
 */

interface Account {
    /** The MUX services' disco#info: whether each has the feature; undefined while asked. */
    services: Map<string, boolean>;
    asking: Set<string>;
    members: Map<string, MegolmMember[]>;
}

export class MegolmChannels extends Observable {
    #store: Store;
    #accounts = new Map<string, Account>();

    constructor(store: Store) {
        super();
        this.#store = store;
        // The Matrix device read (own_keys) or the setting changed: what is offered changes with it.
        matrixChats(store).subscribe(() => this.changed());
        store.backend.on('conn', 'State', (a: Record<string, JsonValue>) => {
            if (a.state !== 'connected') return;
            const s = this.#accounts.get(String(a.acc ?? ''));
            if (!s) return;
            // A service's gateway may have come or gone: asked again.
            s.services.clear();
            s.members.clear();
            this.changed();
        });
    }

    #account(acc: string): Account {
        let s = this.#accounts.get(acc);
        if (!s) {
            s = { services: new Map(), asking: new Set(), members: new Map() };
            this.#accounts.set(acc, s);
        }
        return s;
    }

    /**
     * Whether this device has a Matrix device for the account (libtacky's
     * matrix module registered with a gateway; the web build carries none):
     * undefined while not read.
     */
    device(acc: string): boolean | undefined {
        const m = matrixChats(this.#store);
        if (!m.enabled) return false;
        const k = m.ownKeys(acc);
        if (!k) return undefined;
        return !!k.device_id;
    }

    /** Our Matrix server: our Matrix id's, else the account's domain (the gateway serves its own domain's users). */
    #server(acc: string): string {
        const mx = matrixChats(this.#store).ownKeys(acc)?.mxid ?? '';
        const hit = /^@[^:]+:(.+)$/.exec(mx);
        return (hit ? hit[1]! : acc.split('@')[1] ?? '').toLowerCase();
    }

    /** Whether the MUX service has the feature (its disco#info, asked once); undefined while asked. */
    serviceHas(acc: string, service: string): boolean | undefined {
        const s = this.#account(acc);
        const k = service.toLowerCase();
        if (s.services.has(k)) return s.services.get(k);
        if (acc && !s.asking.has(k)) {
            s.asking.add(k);
            this.#store.backend
                .request<{ features?: string[] }>('disco', 'info', { acc, jid: k })
                .then(
                    (info) => void s.services.set(k, Array.isArray(info?.features) && info.features.includes(MM_NS)),
                    () => void s.services.set(k, false),
                )
                .finally(() => {
                    s.asking.delete(k);
                    this.changed();
                });
        }
        return undefined;
    }

    /** Whether a new channel of `room` may be a Megolm one: its service has the feature and this device a Matrix device. */
    offered(acc: string, room: string): boolean {
        const service = roomOf(room).split('@')[1] ?? '';
        return !!service && this.serviceHas(acc, service) === true && this.device(acc) === true;
    }

    /** The chat row of a Megolm channel's Matrix room, if the list has it. */
    rowOf(acc: string, channel: string): ChatEntry | undefined {
        const k = roomOf(channel).toLowerCase();
        const st = this.#store.state;
        return st.chats.find((c) => chatIsMegolm(c) && channelOfRow(c) === k && chatAcc(c, st.activeAccount) === acc);
    }

    /** What of a Megolm channel this device lacks (protocol/mux-megolm.ts missingMegolm); [] for another channel. */
    missing(acc: string, c: MegolmChannel | { jid: string; requires?: string[] }): string[] {
        if (!requiresMegolm(c)) return [];
        return missingMegolm(c as MegolmChannel, { device: this.device(acc), server: this.#server(acc), have: !!this.rowOf(acc, c.jid) });
    }

    /** The listed channel a Megolm row stands for. */
    channelOf(acc: string, row: ChatEntry): MegolmChannel | undefined {
        if (!chatIsMegolm(row) || !row.mux_room) return undefined;
        return mux(this.#store).channel(acc, row.mux_room, channelOfRow(row)) as MegolmChannel | undefined;
    }

    /** The members of a channel's Matrix room; null until read. */
    members(acc: string, channel: string): MegolmMember[] | null {
        const s = this.#account(acc);
        const k = roomOf(channel).toLowerCase();
        const have = s.members.get(k);
        if (have) return have;
        const key = `m ${k}`;
        if (acc && !s.asking.has(key)) {
            s.asking.add(key);
            this.#store.backend
                .request<MegolmMember[]>(MM_API.module, MM_API.members, { acc, channel: k })
                .then(
                    (v) => void s.members.set(k, Array.isArray(v) ? v.filter((x) => x && typeof x.user === 'string') : []),
                    () => void s.members.set(k, []),
                )
                .finally(() => {
                    s.asking.delete(key);
                    this.changed();
                });
        }
        return null;
    }

    /** The Matrix guests among them (no MUX members): null until read. */
    guests(acc: string, channel: string): MegolmMember[] | null {
        const all = this.members(acc, channel);
        return all ? all.filter((m) => !m.local) : null;
    }

    /** Invite a Matrix user into the channel: '' when sent, else short words. */
    async invite(acc: string, channel: string, user: string): Promise<string> {
        const u = mxidInput(user);
        if (!validMxid(u)) return t('Not a Matrix ID.');
        return this.#run(acc, MM_API.invite, { channel: roomOf(channel).toLowerCase(), user: u });
    }

    /** Take a Matrix guest out of the channel: '' when done, else the words. */
    async remove(acc: string, channel: string, user: string, reason = ''): Promise<string> {
        return this.#run(acc, MM_API.remove, { channel: roomOf(channel).toLowerCase(), user, ...(reason.trim() ? { reason: reason.trim() } : {}) });
    }

    async #run(acc: string, method: string, args: Record<string, JsonValue>): Promise<string> {
        try {
            await this.#store.backend.request(MM_API.module, method, { acc, ...args });
            return '';
        } catch (err) {
            return errorText(err).split('\n')[0] ?? '';
        } finally {
            this.#account(acc).members.delete(String(args.channel ?? ''));
            this.changed();
        }
    }
}

export function megolmChannels(store: Store): MegolmChannels {
    return store.feature('megolmChannels', (s) => new MegolmChannels(s));
}
