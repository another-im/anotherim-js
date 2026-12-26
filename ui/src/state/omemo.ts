import type { JsonValue } from '../protocol/frames.js';
import type { OmemoTrust } from '../protocol/generated/api.js';
import type { Store } from './store.js';
import { Observable } from './observable.js';
import { wireBool } from '../protocol/coerce.js';

/** One device as the trust list shows it. */
export interface OmemoDevice {
    device: number;
    /** Whose device it is, as the list names it: a room's list holds every member's. Absent from an older list. */
    jid?: string;
    /** `trusted`, `untrusted`, `undecided` or `compromised`. */
    trust: string;
    fingerprint: string;
    active: boolean;
    /** The device's published name (OMEMO 2's label); "" when it has none. */
    label: string;
    /** The OMEMO versions it speaks, newest first: `v2`, `legacy` (`profileNames` words them). */
    profiles: string[];
    /** When a message of its last decrypted here, unix seconds (to within an hour); 0 for never. */
    lastActive: number;
    /**
     * When this device first took note of it, unix seconds (libtacky's
     * `first_seen`: for our own, the first read of our lists with its key
     * known); 0 or absent when not known.
     */
    firstSeen?: number;
    /**
     * Trusted because the user trusted this very key (the picker, Set all, a
     * scanned code), not by blind trust; false once the key changed.
     */
    verified: boolean;
    /** The key the device claims now when it differs from the one on record (hex); "" when it does not. */
    newFingerprint: string;
    /**
     * libtacky's `resource` (our own devices; a peer's too since its
     * feat/219-device-names): the XMPP resource the device was last seen
     * sending from, which names it by that resource's client
     * (state/device-names.ts keyName); "" or absent when none. Display
     * only, never a trust input.
     */
    resource?: string;
    /** When it was seen sending from `resource`, unix seconds; 0 or absent when never. */
    resourceSeen?: number;
    /**
     * The Megolm device libtacky found this one bound to (megolm-0 §8.3,
     * `megolm_device`): one device, one trust; "" or absent for none.
     */
    megolmDevice?: string;
    /** One of our own (the account's list alone, libtacky 1.5): its trust rests on compared codes. Without that the account's own keys do not go to it. */
    compared?: boolean;
    /** An OpenPGP key's row (state/key-list.ts): its short id, shown for the device number. */
    keyId?: string;
    /** Why an inactive key is that, where it is known: revoked, expired. */
    state?: string;
    /** Its trust is not chosen in the list. */
    fixed?: boolean;
}

/** What this client publishes as its device label until a person picks one. */
export const CLIENT_NAME = 'another.im (Js)';

/** The three verdicts a person can give; `compromised` is the backend's alone. */
export type TrustChoice = 'trusted' | 'undecided' | 'untrusted';

const CHOICES: readonly string[] = ['trusted', 'undecided', 'untrusted'];

/**
 * The three verdicts the OMEMO keys window's trust menu offers (a
 * Gajim-style key list): Verified -- trusted, the key
 * checked by the user (`omemo trust trusted`); Accepted -- trusted without
 * being checked (`omemo trust trusted -blind 1`); Not trusted. No
 * "Undecided": the menu is where the user decides.
 */
export type TrustLevel = 'verified' | 'accepted' | 'untrusted';

/** Where a row stands among the `TrustLevel`s; "" for undecided, compromised or a state not known. */
export function trustLevel(d: Pick<OmemoDevice, 'trust' | 'verified'>): TrustLevel | '' {
    if (d.trust === 'trusted') return d.verified ? 'verified' : 'accepted';
    if (d.trust === 'untrusted') return 'untrusted';
    return '';
}

/** The OMEMO versions a device speaks, as words: "OMEMO 2", "OMEMO 0.3". */
export function profileNames(profiles: readonly string[]): string[] {
    const out: string[] = [];
    if (profiles.includes('v2')) out.push('OMEMO 2');
    if (profiles.includes('legacy')) out.push('OMEMO 0.3');
    return out;
}

/**
 * Whether a row is a device of the account itself (`jid` the account): a row
 * of our own list, or of a room's list that names us. Such a device is
 * trusted only through the verify window (libtacky's `verify`, the owner's
 * ruling of 2026-12-12): `omemo trust -state trusted`, blind or not, and
 * `omemo accept_identity` refuse it ({OMEMO OWN_VERIFY}), so no control
 * here offers them for it; Verify (`ownVerify(store).start`) and Decline
 * (`untrusted`) do.
 */
export function ownDeviceRow(acc: string, listJid: string, row: Pick<OmemoDevice, 'jid'>): boolean {
    return acc !== '' && (row.jid || listJid) === acc;
}

/**
 * Whether a row's trust can be changed from here (`OmemoDevicesModel::Device::settable`):
 * not a compromised one, and not one whose key has not arrived. A device on a
 * list whose bundle never came (an OMEMO 2 device never met) shows no
 * fingerprint, and the backend keeps a choice made for it ahead of its key
 * (`PendingTrust`) in memory alone: not saved, not in `trust_list`, applied
 * only if the bundle comes, and a Trust is then recorded as that key verified
 * -- a key nobody was shown. So such a row offers nothing until its key is in.
 */
export function settable(d: OmemoDevice): boolean {
    return d.trust !== 'compromised' && d.fingerprint !== '' && !d.fixed;
}

/**
 * One subject's OMEMO devices and what we make of each: the web twin of
 * `OmemoDevicesModel`. The subject is a contact, or the account itself --
 * then this device is left out of the list, and its own fingerprint and id
 * are read so the page can show it on its own.
 *
 * Trust writes are notifies, one per device, and each comes back as a whole
 * `omemo <TrustList>`, so the rows converge as those land rather than being
 * patched here. Blind trust is per account and optimistic: the switch follows
 * the click and `<BlindTrust>` confirms it.
 *
 * Everything is asked again when the account connects: the OMEMO store is
 * built with the session, so what was asked before came back empty.
 */
export class OmemoDevices extends Observable {
    readonly acc: string;
    readonly jid: string;

    #store: Store;
    #all: OmemoDevice[] = [];
    #rows: OmemoDevice[] = [];
    #blindTrust = false;
    /**
     * Every blind-trust read and write takes the next number, and the switch
     * keeps the number of its last write (ours, or `<BlindTrust>`): a read
     * that went out before it answers what was there before, and is dropped.
     */
    #gen = 0;
    #blindAt = 0;
    #ownFingerprint = '';
    #ownDevice = 0;
    #ownLabel = '';
    /** Bumped by every refresh, so a reply to an older one is dropped. */
    #epoch = 0;

    constructor(store: Store, acc: string, jid: string) {
        super();
        this.#store = store;
        this.acc = acc;
        this.jid = jid;
        store.backend.on('omemo', 'TrustList', (args) => {
            if (args.acc !== acc || args.jid !== jid) return;
            this.#applyList(args.trustList);
        });
        // A device that appeared or changed trust is read again quietly,
        // the rows on screen kept until the new list lands.
        const reread = (args: Record<string, JsonValue>) => {
            if (args.acc !== acc || args.jid !== jid) return;
            const epoch = this.#epoch;
            store.api.omemoTrustList(acc, jid).then(
                (rows) => {
                    if (epoch === this.#epoch) this.#applyList(rows as unknown as JsonValue);
                },
                () => undefined,
            );
        };
        store.backend.on('omemo', 'NewDevice', reread);
        store.backend.on('omemo', 'TrustChanged', reread);
        store.backend.on('omemo', 'BlindTrust', (args) => {
            if (args.acc !== acc) return;
            this.#blindAt = ++this.#gen;
            this.#applyBlind(wireBool(args.value));
        });
        // A new account (or a backup import) makes its identity only once
        // both of our device lists have answered, which can be after the
        // connect this asked on: device_id answered 0 and own_fingerprint
        // "" then, and <IdentityReady> brings the two.
        store.backend.on('omemo', 'IdentityReady', (args) => {
            if (args.acc !== acc || !this.isOwn) return;
            this.#ownDevice = Number(args.device) || 0;
            this.#ownFingerprint = typeof args.fingerprint === 'string' ? args.fingerprint : '';
            this.#rows = this.#visible(this.#all);
            this.#readOwnLabel();
            this.changed();
        });
        store.onConnected((a) => {
            if (a === acc) this.refresh();
        });
        this.refresh();
    }

    /** The account's own devices, rather than a contact's. */
    get isOwn(): boolean {
        return this.jid !== '' && this.jid === this.acc;
    }

    /** Whether a row of this list is a device of the account itself (`ownDeviceRow`). */
    ownRow(row: Pick<OmemoDevice, 'jid'>): boolean {
        return ownDeviceRow(this.acc, this.jid, row);
    }

    /** The rows to draw; for the account itself, without this device. */
    get rows(): readonly OmemoDevice[] {
        return this.#rows;
    }

    get blindTrust(): boolean {
        return this.#blindTrust;
    }

    /** This device's key, hex; "" until the account has an OMEMO identity. Own subject only. */
    get ownFingerprint(): string {
        return this.#ownFingerprint;
    }

    /** This device's id; 0 until the account has an OMEMO identity. */
    get ownDevice(): number {
        return this.#ownDevice;
    }

    /**
     * This device's published name: what the account's list says for our
     * own device, or the client's name until one is set. Own subject only.
     */
    get ownLabel(): string {
        return this.#ownLabel || CLIENT_NAME;
    }

    /** The label as the list carries it, "" when this device has published none. */
    get ownLabelRaw(): string {
        return this.#ownLabel;
    }

    /** How many rows a "Set all" would change; it is offered from two. */
    get settableCount(): number {
        return this.#rows.filter(settable).length;
    }

    /** The trust every changeable row shares, or "" when they differ; a row still waiting for its key is not one. */
    get commonTrust(): string {
        let shared = '';
        for (const d of this.#rows) {
            if (!settable(d)) continue;
            if (!shared) shared = d.trust;
            else if (shared !== d.trust) return '';
        }
        return shared;
    }

    refresh(): void {
        const epoch = ++this.#epoch;
        const { acc, jid } = this;
        // Whatever is on screen belongs to the session that just went.
        this.#all = [];
        this.#rows = [];
        this.#ownFingerprint = '';
        this.#ownDevice = 0;
        this.#ownLabel = '';
        this.changed();
        if (!acc || !jid) return;
        const api = this.#store.api;
        const current = () => epoch === this.#epoch;
        // A read that failed leaves the last rows that did arrive, which is
        // better than an empty list reading as "this peer has no keys".
        const quiet = () => undefined;
        api.omemoTrustList(acc, jid).then((rows) => {
            if (current()) this.#applyList(rows as unknown as JsonValue);
        }, quiet);
        const gen = ++this.#gen;
        api.omemoBlindTrust(acc).then((on) => {
            if (current() && this.#blindAt < gen) this.#applyBlind(wireBool(on as unknown as JsonValue));
        }, quiet);
        if (!this.isOwn) return;
        api.omemoOwnFingerprint(acc).then((fp) => {
            if (!current()) return;
            this.#ownFingerprint = typeof fp === 'string' ? fp : '';
            this.changed();
        }, quiet);
        api.omemoDeviceId(acc).then((id) => {
            if (!current()) return;
            this.#ownDevice = Number(id) || 0;
            // The list may have come first and still hold our own row.
            this.#rows = this.#visible(this.#all);
            this.#readOwnLabel();
            this.changed();
        }, quiet);
    }

    /**
     * Rename this device: `omemo set_device_label`, optimistic here, confirmed
     * by the `<TrustList>` that follows the republished device list.
     */
    setOwnLabel(label: string): void {
        const trimmed = label.trim();
        if (trimmed !== this.#ownLabel) {
            this.#ownLabel = trimmed;
            this.changed();
        }
        if (this.acc) this.#store.api.omemoSetDeviceLabel(this.acc, trimmed);
    }

    /**
     * `omemo trust`, a notify; the new list arrives as `<TrustList>`. Not for
     * a row that is not `settable`. `blind` (with `trusted` only): trusted
     * without the key being checked.
     */
    setTrust(device: number, state: TrustChoice, blind = false): void {
        if (!this.acc || !this.jid || !CHOICES.includes(state)) return;
        const row = this.#all.find((d) => d.device === device);
        if (row && !settable(row)) return;
        // Our own devices are trusted by the verify window alone.
        if (state === 'trusted' && (this.isOwn || (row && this.ownRow(row)))) return;
        if (blind && state === 'trusted') this.#store.api.omemoTrust(this.acc, this.jid, device, state, true);
        else this.#store.api.omemoTrust(this.acc, this.jid, device, state);
    }

    /** One device to a `TrustLevel`: Verified, Accepted (blind) or Not trusted. */
    setLevel(device: number, level: TrustLevel): void {
        this.setTrust(device, level === 'untrusted' ? 'untrusted' : 'trusted', level === 'accepted');
    }

    /**
     * "Set all keys…": the rows `asked` (as the question showed them) set to
     * `level`, one `trust` each as `setAllTrust` sends them. A row that came
     * since, or whose key changed since, is left for its own choice, as are
     * the inactive keys: their rows offer no choice. A key the user refused
     * (Not trusted) keeps that unless `refused` says to take it too: a single
     * key's refusal is a deliberate act a tidy-up must not undo unasked.
     */
    setAllLevel(level: TrustLevel, asked: readonly OmemoDevice[], refused = false): void {
        for (const was of asked) {
            const d = this.#rows.find((r) => r.device === was.device && r.jid === was.jid);
            if (!d || d.fingerprint !== was.fingerprint || d.newFingerprint !== was.newFingerprint) continue;
            if (!d.active || !settable(d) || trustLevel(d) === level) continue;
            if (trustLevel(was) === 'untrusted' ? !refused : trustLevel(d) === 'untrusted') continue;
            this.setLevel(d.device, level);
        }
    }

    /** How many active rows "Set all keys…" would act on; it is offered from two. */
    get activeSettableCount(): number {
        return this.#rows.filter((d) => d.active && settable(d)).length;
    }

    /**
     * `omemo trust` on the device that holds this key, wherever the list
     * found it: a room's list holds every member's devices, and the trust
     * goes to the member (the row's `jid`), whose <TrustList> brings the
     * room's again. Not for a key no row holds, nor one that is not `settable`.
     */
    trustKey(fingerprint: string, state: TrustChoice): void {
        if (!this.acc || !this.jid || !CHOICES.includes(state)) return;
        const row = this.byFingerprint(fingerprint);
        if (!row || !settable(row)) return;
        if (state === 'trusted' && this.ownRow(row)) return;
        this.#store.api.omemoTrust(this.acc, row.jid || this.jid, row.device, state);
    }

    /**
     * Trust the keys named without verifying them (`omemo trust -blind 1`,
     * as the new-device prompt's Trust does): the shield menu's "Trust
     * {contact}'s new devices". A key the list does not hold, one that
     * cannot be set, and a device of our own (trusted through the verify
     * window alone) are skipped.
     */
    trustUnchecked(fingerprints: readonly string[]): void {
        if (!this.acc || !this.jid) return;
        for (const fp of fingerprints) {
            const row = this.byFingerprint(fp);
            if (!row || !settable(row) || this.ownRow(row)) continue;
            this.#store.api.omemoTrust(this.acc, row.jid || this.jid, row.device, 'trusted', true);
        }
    }

    /**
     * Take the new key a device claims (`newFingerprint`) once the user has
     * checked it: `omemo accept_identity` with that very fingerprint, so a
     * device that has claimed yet another key since is refused rather than
     * pinned to a key nobody saw. The device starts over undecided (untrusted
     * if it was refused), and the new list arrives as `<TrustList>`.
     */
    async acceptKey(device: number, fingerprint: string): Promise<void> {
        // Our own device's new key is looked at in the verify window (libtacky re-pins it at `verify start`).
        if (!this.acc || !this.jid || !device || !fingerprint || this.isOwn) return;
        await this.#store.api.omemoAcceptIdentity(this.acc, this.jid, device, fingerprint);
    }

    /** One `trust` per changeable row not already there, as `setAllTrust` does. */
    setAllTrust(state: TrustChoice): void {
        for (const d of this.#rows) {
            if (settable(d) && d.trust !== state) this.setTrust(d.device, state);
        }
    }

    /**
     * Take one of our other devices off our device lists and delete its keys
     * (`omemo wipe_own_device`), then read the list again. Own subject only,
     * and never this device. Resolves whether every change went through.
     */
    async removeOwnDevice(device: number): Promise<boolean> {
        if (!this.isOwn || !device || device === this.#ownDevice) return false;
        try {
            const r = await this.#store.api.omemoWipeOwnDevice(this.acc, device);
            return !!r?.ok;
        } finally {
            this.refresh();
        }
    }

    /**
     * Delete the keys of every device no list names any more (`omemo
     * forget_inactive`), then read the list again. Resolves how many went.
     */
    async forgetInactive(): Promise<number> {
        if (!this.acc || !this.jid) return 0;
        try {
            return Number(await this.#store.api.omemoForgetInactive(this.acc, this.jid)) || 0;
        } finally {
            this.refresh();
        }
    }

    /** The device whose key this is, among the rows; undefined for none. */
    byFingerprint(fingerprint: string): OmemoDevice | undefined {
        if (!fingerprint) return undefined;
        const fp = fingerprint.toLowerCase().replace(/[^0-9a-f]/g, '');
        return this.#all.find((d) => d.fingerprint.toLowerCase().replace(/[^0-9a-f]/g, '') === fp);
    }

    setBlindTrust(on: boolean): void {
        if (this.#blindTrust === on) return;
        this.#blindTrust = on;
        this.#blindAt = ++this.#gen;
        this.changed();
        if (this.acc) this.#store.api.omemoSetBlindTrust(this.acc, on);
    }

    #applyList(raw: JsonValue | undefined): void {
        const list = Array.isArray(raw) ? (raw as unknown as OmemoTrust[]) : [];
        this.#all = list.map((m) => ({
            device: Number(m.device) || 0,
            jid: String(m.jid ?? ''),
            trust: String(m.trust ?? ''),
            fingerprint: String(m.fingerprint ?? ''),
            active: wireBool(m.active as unknown as JsonValue),
            label: String(m.label ?? ''),
            profiles: Array.isArray(m.profiles) ? m.profiles.map(String) : [],
            lastActive: Number(m.last_active) || 0,
            firstSeen: Number(m.first_seen) || 0,
            verified: wireBool(m.verified as unknown as JsonValue),
            newFingerprint: String(m.new_fingerprint ?? ''),
            resource: String(m.resource ?? ''),
            resourceSeen: Number(m.resource_seen) || 0,
            megolmDevice: String(m.megolm_device ?? ''),
            ...(m.compared === undefined ? {} : { compared: wireBool(m.compared) }),
        }));
        // By device id: the backend lists them in its store's own order,
        // which a trust change rewrites (a row made or dropped moves the
        // device), so a row would move under the pointer as it is set.
        this.#all.sort((a, b) => a.device - b.device);
        this.#rows = this.#visible(this.#all);
        this.#readOwnLabel();
        this.changed();
    }

    /** Our own row is dropped from the rows, but its label is ours to show. */
    #readOwnLabel(): void {
        if (!this.isOwn || !this.#ownDevice) return;
        const mine = this.#all.find((d) => d.device === this.#ownDevice);
        if (mine) this.#ownLabel = mine.label;
    }

    #applyBlind(on: boolean): void {
        if (this.#blindTrust === on) return;
        this.#blindTrust = on;
        this.changed();
    }

    #visible(all: OmemoDevice[]): OmemoDevice[] {
        if (!this.isOwn || !this.#ownDevice) return all;
        return all.filter((d) => d.device !== this.#ownDevice);
    }
}

/**
 * Whether a subject's keys want the user's look (anotherim-swift's
 * `ChatSecurityState.review`): an active device whose trust is undecided or
 * compromised, or whose key changed (`new_fingerprint`). An undecided one
 * whose key has not arrived is not counted: there is nothing to look at and
 * it offers no choice yet (`settable`), so the bar would ask for a review
 * that cannot be done. Its key arriving
 * brings it, and the bar, back.
 */
export function wantsReview(rows: readonly OmemoDevice[]): boolean {
    return rows.some(needsReview);
}

/** One device's share of `wantsReview`. */
export function needsReview(d: OmemoDevice): boolean {
    if (!d.active) return false;
    if (d.trust === 'undecided') return d.fingerprint !== '';
    return d.trust === 'compromised' || d.newFingerprint !== '';
}

/**
 * Whose a key is, by its fingerprint (`omemo find_key`): the bare JID whose
 * trust list holds it, for a row whose chat's own list cannot. A room's
 * private message (its chat room/nick) was read by libtacky with the
 * occupant's real JID's sessions, so its `sender_fp` is a key of that JID's
 * list, which only libtacky can name -- the occupant may have left, or come
 * back under another nick, since; a room message from someone no longer a
 * member is the same. The answer is the JID alone: the trust itself is read
 * from that JID's `omemoDevices`, the one list the Encryption page reads
 * and that follows every decision, so nothing here goes stale.
 *
 * `owner` is "" while asked and for a key no device holds (a room that
 * hides real JIDs gives libtacky no one to read the message as, so such a
 * row never opens), or one two JIDs claim. An answer of no one is asked
 * again once any list changes, or the account connects; one of someone is
 * kept, as a key is its device's for good.
 */
export class KeyOwners extends Observable {
    readonly acc: string;
    #store: Store;
    /** Fingerprint (lowercase hex) to its JID, "" for no one; absent while not asked. */
    #owners = new Map<string, string>();
    #asking = new Set<string>();

    constructor(store: Store, acc: string) {
        super();
        this.#store = store;
        this.acc = acc;
        // Told, so a view showing such a key asks again.
        const forgetNoOne = () => {
            let forgot = false;
            for (const [fp, jid] of this.#owners) {
                if (jid) continue;
                this.#owners.delete(fp);
                forgot = true;
            }
            if (forgot) this.changed();
        };
        const listed = (args: Record<string, JsonValue>) => {
            if (args.acc === acc) forgetNoOne();
        };
        store.backend.on('omemo', 'TrustList', listed);
        store.backend.on('omemo', 'NewDevice', listed);
        store.onConnected((a) => {
            if (a === acc) forgetNoOne();
        });
    }

    /** The JID whose list holds the key, asked for the first time here; "" while not known. */
    owner(fingerprint: string): string {
        const fp = fingerprint.toLowerCase().replace(/[^0-9a-f]/g, '');
        if (!fp || !this.acc) return '';
        const known = this.#owners.get(fp);
        if (known !== undefined) return known;
        if (!this.#asking.has(fp)) this.#ask(fp);
        return '';
    }

    #ask(fp: string): void {
        this.#asking.add(fp);
        const done = (jid: string) => {
            this.#asking.delete(fp);
            this.#owners.set(fp, jid);
            if (jid) this.changed();
        };
        this.#store.api.omemoFindKey(this.acc, fp).then(
            (rows) => {
                const jids = new Set((Array.isArray(rows) ? rows : []).map((r) => String(r.jid ?? '')).filter((j) => j !== ''));
                done(jids.size === 1 ? [...jids][0]! : '');
            },
            // A backend without find_key, or one not ready:
            // no one, asked again as an answer of no one is.
            () => done(''),
        );
    }
}

/** The account's `KeyOwners`. */
export function keyOwners(store: Store, acc: string): KeyOwners {
    return store.feature(`omemo-owners:${acc}`, (s) => new KeyOwners(s, acc));
}

/** The shared controller for one (account, subject) pair. */
export function omemoDevices(store: Store, acc: string, jid: string): OmemoDevices {
    return store.feature(`omemo:${acc}\n${jid}`, (s) => new OmemoDevices(s, acc, jid));
}

