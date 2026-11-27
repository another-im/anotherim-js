import type { JsonValue } from '../protocol/frames.js';
import { t } from '../i18n/index.js';
import { mlsChannels } from './mls-channels.js';
import { Observable } from './observable.js';
import { reason } from './reason.js';
import type { Store } from './store.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

/*
 * MLS beside a room (libtacky's `mls` for https://ns.another.im/mls/0, the
 * room's group): where a room stands, read with `mls status` and kept by
 * `mls <Status>`, and the two verbs, `enable` and `disable`. libtacky seals
 * every message to a room whose status is `on` and never with OMEMO inside
 * it (message.tcl OutgoingEncMode), so `on` is what the padlock says --
 * including a room another member turned it on for, which this device
 * joined by a welcome. A MUX channel's MLS (mls/1) is mls-channels.ts'.
 */

/** A room's MLS state, libtacky's MlsStatus. */
export interface MlsRoomStatus {
    /** Messages to the room go out sealed (or wait for the group, sealed then). */
    on: boolean;
    /** This device is in the room's group. */
    ready: boolean;
    /** The devices in the group, this one included; 0 until ready. */
    members: number;
    /** The distinct people among them. */
    people: number;
    epoch: number;
    /** Devices of someone with no affiliation in the room. */
    strangers: number;
    /** The group is at its cap of 128 devices. */
    full: boolean;
}

const yes = (v: unknown) => v === true || v === 1 || v === '1';

function parse(a: Record<string, unknown>): MlsRoomStatus {
    return {
        on: yes(a.on),
        ready: yes(a.ready),
        members: Number(a.members ?? 0),
        people: Number(a.people ?? 0),
        epoch: Number(a.epoch ?? 0),
        strangers: Number(a.strangers ?? 0),
        full: yes(a.full),
    };
}

const low = (s: string) => s.toLowerCase();
const key = (acc: string, room: string) => `${acc}\n${low(room)}`;

export class MlsRooms extends Observable {
    #store: Store;
    #status = new Map<string, MlsRoomStatus>();
    #asking = new Set<string>();
    /** Read before the last connect: still said, read again when next asked. */
    #stale = new Set<string>();
    /** <Status> events by room, so an answer older than one is not taken over it. */
    #events = new Map<string, number>();

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#status, this.#asking, this.#stale, this.#events)) this.changed();
        });
        store.backend.on('mls', 'Status', (a: Record<string, JsonValue>) => {
            const room = String(a.jid ?? '');
            if (!room) return;
            const k = key(String(a.acc ?? ''), room);
            this.#status.set(k, parse(a));
            this.#stale.delete(k);
            this.#events.set(k, (this.#events.get(k) ?? 0) + 1);
            this.changed();
        });
        // A new session may have missed a <Status>: each room is read again
        // when next asked, what was known said meanwhile (no padlock blink).
        store.backend.on('conn', 'State', (a: Record<string, JsonValue>) => {
            if (a.state !== 'connected') return;
            const acc = String(a.acc ?? '');
            for (const k of this.#status.keys()) if (k.startsWith(`${acc}\n`)) this.#stale.add(k);
            this.changed();
        });
        mlsChannels(store).subscribe(() => this.changed());
    }

    /** Whether this build and account carry MLS; undefined until answered. */
    available(acc: string): boolean | undefined {
        return mlsChannels(this.#store).available(acc);
    }

    /** A room's state; null until read (and where the build has no MLS). */
    status(acc: string, room: string): MlsRoomStatus | null {
        const k = key(acc, room);
        const known = this.#status.get(k);
        if (known && !this.#stale.has(k)) return known;
        if (this.available(acc) !== true || this.#asking.has(k)) return known ?? null;
        this.#asking.add(k);
        this.#stale.delete(k);
        const seen = this.#events.get(k) ?? 0;
        const newer = () => (this.#events.get(k) ?? 0) !== seen;
        this.#store.backend.request<Record<string, unknown>>('mls', 'status', { acc, jid: room }).then(
            (a) => {
                this.#asking.delete(k);
                // An event that came meanwhile is newer than this answer.
                if (!newer()) this.#status.set(k, parse(a ?? {}));
                this.changed();
            },
            // A backend that cannot say (no `mls` module answering): off, read again at the next connect.
            () => {
                this.#asking.delete(k);
                if (!this.#status.has(k) && !newer()) this.#status.set(k, parse({}));
                this.changed();
            },
        );
        return known ?? null;
    }

    /** Turn MLS on for a room; a refusal rejects with libtacky's reason (`mlsRefusal`). */
    async enable(acc: string, room: string): Promise<void> {
        await this.#store.backend.request('mls', 'enable', { acc, jid: room });
    }

    /**
     * This device stops sealing for the room (mls-0 §3.8 `disable`): it says
     * `leave` and sends in the clear; the other members' devices go on with
     * their group, and the next of them to speak takes this one out of it.
     * Per device: nobody can turn MLS off for the whole room.
     */
    async disable(acc: string, room: string): Promise<void> {
        const k = key(acc, room);
        await this.#store.backend.request('mls', 'disable', { acc, jid: room });
        // libtacky tells <Status> too; until then the padlock must not say MLS.
        const was = this.#status.get(k);
        if (was?.on) {
            this.#status.set(k, { ...was, on: false });
            this.changed();
        }
    }
}

/**
 * Why `mls enable` was refused, in words: libtacky's error is the reason's
 * word on its first line, the JIDs it names one a line after it. `name`
 * gives a member's name for a JID.
 */
export function mlsRefusal(err: unknown, name: (jid: string) => string = (j) => j): string {
    const [word = '', ...jids] = reason(err)
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
    const who = jids.map(name).join(', ');
    switch (word) {
        case 'not_available':
            return t('This device is not ready for MLS yet.');
        case 'not_private':
            return t('MLS needs a members-only room that shows who is who.');
        case 'members_without_mls':
            return t('Not everyone has an app with MLS: {members}', { members: who });
        case 'members_untrusted':
            return t('No trusted device for: {members}', { members: who });
        case 'too_many_devices':
            return t('Too many devices for MLS in this room.');
        default:
            return t('Could not change the encryption: {reason}', { reason: reason(err) });
    }
}

export function mlsRooms(store: Store): MlsRooms {
    return store.feature('mlsRooms', (s) => new MlsRooms(s));
}
