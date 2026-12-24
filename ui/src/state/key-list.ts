import { t } from '../i18n/index.js';
import { mailChats } from './chatmail.js';
import { Observable } from './observable.js';
import { omemoDevices, settable, trustLevel, type OmemoDevice, type TrustChoice, type TrustLevel } from './omemo.js';
import { keyChanged, keyFault, openPgp } from './openpgp.js';
import { reason } from './reason.js';
import type { OxKeyTrust, OxTrust } from '../protocol/generated/api.js';
import type { Store } from './store.js';

/**
 * The keys behind a chat, whatever seals it: OMEMO's devices
 * (state/omemo.ts), or the OpenPGP keys of a chat set to OpenPGP or of a
 * Delta Chat contact, as rows of the same kind. The keys window
 * (views/trust-list.ts), the padlock, a message's shield and its menu, and
 * the review card read this list alone, so all of them are one for every
 * encryption; what OpenPGP lacks (a device's name, an "Accepted") is left out.
 */
export interface KeyList {
    readonly acc: string;
    readonly jid: string;
    /** What seals with these keys; absent for OMEMO. */
    readonly sealed?: 'openpgp' | 'chatmail';
    readonly isOwn: boolean;
    readonly rows: readonly OmemoDevice[];
    readonly blindTrust: boolean;
    readonly ownFingerprint: string;
    readonly ownDevice: number;
    readonly ownLabel: string;
    readonly activeSettableCount: number;
    ownRow(row: Pick<OmemoDevice, 'jid'>): boolean;
    byFingerprint(fingerprint: string): OmemoDevice | undefined;
    setLevel(device: number, level: TrustLevel): void;
    setAllLevel(level: TrustLevel, asked: readonly OmemoDevice[], refused?: boolean): void;
    trustKey(fingerprint: string, state: TrustChoice): void;
    trustUnchecked(fingerprints: readonly string[]): void;
    acceptKey(device: number, fingerprint: string): Promise<void>;
    subscribe(fn: () => void): () => void;
    // OMEMO's alone.
    forgetInactive?(): Promise<number>;
    removeOwnDevice?(device: number): Promise<boolean>;
    setBlindTrust?(on: boolean): void;
    setOwnLabel?(label: string): void;
}

/** The short id a row shows, as OMEMO's device number: a key's last eight digits. */
const shortId = (fpr: string) => fpr.slice(-8);
const idOf = (fpr: string) => parseInt(shortId(fpr), 16) || 0;
const clean = (fpr: string) => fpr.replace(/^pgp:/i, '').replace(/[^0-9a-f]/gi, '').toUpperCase();

function keyRow(fingerprint: string, over: Partial<OmemoDevice>): OmemoDevice {
    return { device: idOf(fingerprint), keyId: shortId(fingerprint), trust: 'undecided', fingerprint, active: true, label: t('OpenPGP key'), profiles: [], lastActive: 0, verified: false, newFingerprint: '', ...over };
}

function pgpRow(k: OxTrust, label?: string): OmemoDevice {
    const fault = keyFault(k);
    return keyRow(k.fingerprint, {
        trust: k.trust,
        verified: k.trust === 'trusted',
        // A key that takes no message is among the inactive ones, and says why.
        active: !fault,
        state: fault === 'revoked' ? t('Revoked') : fault === 'expired' ? t('Expired') : '',
        firstSeen: k.first_seen,
        ...(label ? { label } : {}),
    });
}

/**
 * A contact's OpenPGP keys as the list's rows. One that took another's place
 * without the user's word is that other's row with the new key beside it, as
 * an OMEMO device whose key changed is: "This device now uses a new key",
 * Accept new key.
 */
export function pgpRows(keys: readonly OxTrust[]): OmemoDevice[] {
    const used = new Set<OxTrust>();
    const out: OmemoDevice[] = [];
    for (const k of keys) {
        if (!keyChanged(k, keys)) continue;
        const old = keys.filter((o) => !used.has(o) && (!o.active || o.revoked) && o.first_seen < k.first_seen).sort((a, b) => b.first_seen - a.first_seen)[0];
        if (!old) continue;
        used.add(old).add(k);
        out.push({ ...pgpRow(old), trust: 'compromised', verified: false, active: true, state: '', newFingerprint: k.fingerprint });
    }
    return [...out, ...keys.filter((k) => !used.has(k)).map((k) => pgpRow(k))];
}

export class SealedKeys extends Observable implements KeyList {
    readonly isOwn = false;
    #store: Store;

    constructor(
        store: Store,
        readonly acc: string,
        readonly jid: string,
        readonly sealed: 'openpgp' | 'chatmail',
    ) {
        super();
        this.#store = store;
    }

    /** Followed only while a view follows this list: one is kept for every chat opened. */
    #off: (() => void) | undefined;

    override subscribe(fn: () => void): () => void {
        const drop = super.subscribe(fn);
        // Tells of OpenPGP's changes too.
        this.#off ??= mailChats(this.#store).subscribe(() => this.changed());
        return () => {
            drop();
            if (this.watched) return;
            this.#off?.();
            this.#off = undefined;
        };
    }

    get ownLabel(): string {
        return t('OpenPGP key');
    }

    /** One setting for both: libtacky's omemo.blind_trust. */
    get blindTrust(): boolean {
        return omemoDevices(this.#store, this.acc, this.acc).blindTrust;
    }

    /** The account's own keys, rather than a contact's. */
    get #mine(): boolean {
        return this.jid === this.acc;
    }

    get rows(): readonly OmemoDevice[] {
        const { acc, jid } = this;
        const pgp = openPgp(this.#store);
        // Whose another key of ours is, the library cannot tell.
        if (this.#mine) return pgp.others(acc).map((k) => pgpRow(k, t('Another app or gateway')));
        if (this.sealed === 'openpgp') return pgpRows(pgp.keys(acc, jid));
        const c = mailChats(this.#store).contact(acc, jid);
        const offer = mailChats(this.#store).offer(acc, jid);
        if (!c?.fpr && !offer) return [];
        // Verified by exchanged invites and by nothing else: its trust is no choice here.
        return [keyRow(c?.fpr || offer!.fpr, { trust: offer ? 'compromised' : c!.verified ? 'trusted' : 'undecided', verified: !offer && !!c?.verified, newFingerprint: offer?.fpr ?? '', fixed: true })];
    }

    get ownFingerprint(): string {
        const s = this.#mine ? openPgp(this.#store).status(this.acc) : null;
        return s && (s.state === 'ready' || s.state === 'unpublished') ? s.fpr : '';
    }

    get ownDevice(): number {
        return idOf(this.ownFingerprint);
    }

    get activeSettableCount(): number {
        return this.rows.filter((r) => r.active && settable(r)).length;
    }

    ownRow(): boolean {
        return false;
    }

    byFingerprint(fingerprint: string): OmemoDevice | undefined {
        const fp = clean(fingerprint);
        return fp ? this.rows.find((r) => r.fingerprint === fp || r.newFingerprint === fp) : undefined;
    }

    #set(row: OmemoDevice | undefined, state: OxKeyTrust): void {
        if (!row || !settable(row)) return;
        openPgp(this.#store)
            .trust(this.acc, this.jid, row.fingerprint, state)
            // Said, not only logged: a key of ours in the review card would wait there for ever.
            .catch((err: unknown) => this.#store.ui.toast(t('Could not change the verification: {reason}', { reason: reason(err) }), 5000));
    }

    setLevel(device: number, level: TrustLevel): void {
        this.#set(this.rows.find((r) => r.device === device), level === 'untrusted' ? 'untrusted' : 'trusted');
    }

    setAllLevel(level: TrustLevel, asked: readonly OmemoDevice[], refused = false): void {
        for (const was of asked) if (refused || trustLevel(was) !== 'untrusted' || level === 'untrusted') this.setLevel(was.device, level);
    }

    trustKey(fingerprint: string, state: TrustChoice): void {
        this.#set(this.byFingerprint(fingerprint), state);
    }

    /** OpenPGP has no trust without checking: undecided keys are used as they are. */
    trustUnchecked(): void {}

    acceptKey(_device: number, fingerprint: string): Promise<void> {
        return this.sealed === 'chatmail' ? mailChats(this.#store).acceptKey(this.acc, this.jid, fingerprint) : openPgp(this.#store).trust(this.acc, this.jid, fingerprint, 'trusted');
    }
}

/** What seals a 1:1 chat instead of OMEMO, '' for OMEMO's (or no encryption). */
export function sealedBy(store: Store, acc: string, jid: string): 'openpgp' | 'chatmail' | '' {
    if (!acc || !jid || jid === acc) return '';
    if (mailChats(store).carries(acc, jid)) return 'chatmail';
    return openPgp(store).chat(acc, jid).enabled ? 'openpgp' : '';
}

export function sealedKeys(store: Store, acc: string, jid: string, kind: 'openpgp' | 'chatmail' = 'openpgp'): SealedKeys {
    return store.feature(`keys:${kind}:${acc}\n${jid}`, (s) => new SealedKeys(s, acc, jid, kind));
}

/** The keys a chat goes by now. */
export function keyList(store: Store, acc: string, jid: string): KeyList {
    const kind = sealedBy(store, acc, jid);
    return kind ? sealedKeys(store, acc, jid, kind) : omemoDevices(store, acc, jid);
}
