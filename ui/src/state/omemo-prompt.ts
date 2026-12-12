import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { PromptQueue } from './prompt-queue.js';
import { Observable } from './observable.js';
import { wireBool } from '../protocol/coerce.js';
import { ownVerify } from './own-verify.js';

/*
 * The new-device prompt (libtacky's `omemo <NewDevice>`, Contract C of the
 * OMEMO 2 plan): a new unknown device of a contact's asks to be trusted,
 * blindly trusted or declined.
 *
 * libtacky says `<NewDevice>` once for a device whose key has come in and
 * that waits for the user's word: undecided, and not taken by blind trust
 * (blind trust is off, or a device of that contact is verified). This
 * queues those, one question at a time, and carries the answer back:
 *
 *   trust        `omemo trust -state trusted`: the user verified it
 *   blind trust  `omemo trust -state trusted -blind 1`: trusted, not verified
 *   decline      `omemo trust -state untrusted`
 *   later        nothing is sent; the next start asks again
 *
 * A device of our own account is trusted only through the verify window
 * (libtacky refuses `omemo trust -state trusted` for it, {OMEMO
 * OWN_VERIFY}): its question offers Verify (`verify start` and the
 * window, state/own-verify.ts) and Decline alone.
 *
 * The questions come once the messages are open: nothing reaches here
 * while the storage gate stands (the store is in `call`, with no OMEMO).
 * On each account's first
 * connect in this page the queue is filled from `pull -event NewDevice`,
 * which re-tells every device still waiting, so a question nobody answered
 * before the app closed is asked again. A device the trust list shows
 * decided in the meantime (`<TrustList>`) leaves the queue unasked.
 */

/** One device to ask about, as `<NewDevice>` tells it. */
export interface NewDevice {
    acc: string;
    /** The contact's bare JID, or the account's own for a device of ours. */
    jid: string;
    device: number;
    /** Hex, as the trust list shows it. */
    fingerprint: string;
    /** `v2` and/or `legacy`, newest first. */
    profiles: string[];
    /** A new device of our own account rather than a contact's. */
    own: boolean;
}

function sameDevice(a: { acc: string; jid: string; device: number }, b: { acc: string; jid: string; device: number }): boolean {
    return a.acc === b.acc && a.jid === b.jid && a.device === b.device;
}

export class NewDevicePrompts extends Observable {
    #store: Store;
    #queue = new PromptQueue<NewDevice>(sameDevice);
    /** The accounts whose waiting devices were asked for in this page. */
    #pulled = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('omemo', 'NewDevice', (a) => {
            const d: NewDevice = {
                acc: String(a.acc ?? ''),
                jid: String(a.jid ?? ''),
                device: Number(a.device) || 0,
                fingerprint: String(a.fingerprint ?? ''),
                profiles: Array.isArray(a.profiles) ? a.profiles.map(String) : [],
                own: wireBool(a.own),
            };
            if (!d.acc || !d.jid || !d.device) return;
            // Told again (a pull) is the same question, its newer facts kept.
            this.#queue.offer(d);
            this.changed();
        });
        store.backend.on('omemo', 'TrustList', (a) => {
            const acc = String(a.acc ?? '');
            const jid = String(a.jid ?? '');
            const rows = Array.isArray(a.trustList) ? (a.trustList as Array<Record<string, JsonValue>>) : [];
            // A room's list names each row's member in `jid`.
            const decided = new Set(
                rows
                    .filter((r) => r && String(r.trust ?? '') !== 'undecided')
                    .map((r) => `${String(r.jid ?? jid)}\n${Number(r.device)}`),
            );
            this.#drop((q) => q.acc === acc && decided.has(`${q.jid}\n${q.device}`));
        });
        store.backend.on('account', 'Removed', (a) => {
            const acc = String(a.acc ?? '');
            this.#pulled.delete(acc);
            this.#drop((q) => q.acc === acc);
        });
        store.onConnected((acc) => {
            if (this.#pulled.has(acc)) return;
            this.#pulled.add(acc);
            void this.#store.api.wire.omemo.pull({ acc, event: 'NewDevice' }).catch(() => undefined);
        });
    }

    /** The question to show now, or null: none waiting. */
    get pending(): NewDevice | null {
        return this.#queue.pending;
    }

    /** How many questions wait, the one shown included. */
    get waiting(): number {
        return this.#queue.waiting;
    }

    /** Trust the device shown: the user checked its key. Not for a device of our own (`verify`). */
    trust(): void {
        this.#answer('trusted', false);
    }

    /** Trust the device shown without verifying it. Not for a device of our own (`verify`). */
    blindTrust(): void {
        this.#answer('trusted', true);
    }

    /**
     * Verify the device of our own shown: the verify window over it (`verify
     * start`); the question goes, the device staying undecided until the
     * window ends done (the reminder keeps it meanwhile).
     */
    verify(): void {
        const d = this.pending;
        if (!d || !d.own) return;
        this.#drop((q) => q === d);
        void ownVerify(this.#store).start(d.acc, d.device);
    }

    /** Refuse the device shown: nothing is encrypted to it. */
    decline(): void {
        this.#answer('untrusted', false);
    }

    /** Put the question away unanswered; the next start asks again. */
    later(): void {
        const d = this.pending;
        if (d) this.#drop((q) => q === d);
    }

    #answer(state: 'trusted' | 'untrusted', blind: boolean): void {
        const d = this.pending;
        if (!d) return;
        if (state === 'trusted' && d.own) return;
        this.#store.api.omemoTrust(d.acc, d.jid, d.device, state, blind);
        this.#drop((q) => q === d);
    }

    #drop(gone: (q: NewDevice) => boolean): void {
        if (this.#queue.drop(gone)) this.changed();
    }
}

export function newDevicePrompts(store: Store): NewDevicePrompts {
    return store.feature('omemo-new-device', (s) => new NewDevicePrompts(s));
}
