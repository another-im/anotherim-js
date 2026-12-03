import type { OmemoMode, TackyWire } from './generated/api.js';

/*
 * PQ-OMEMO2 (monocles' proto-XEP OMEMO-PQXDH, urn:monocles:omemo-pq:1): the
 * third OMEMO profile beside OMEMO 0.3 (`legacy`) and OMEMO 2 (`v2`),
 * libtacky's profile `pq`.
 *
 * Every name the app uses of it is here, in one place: the profile and mode
 * word, the fields a trust row, a chat state and a message carry for it, the
 * calls, and the verification URI's parameters (§10.1). The calls go
 * through the generated wire (libtacky 1.4's schema); the rest of the app
 * reads PQ-OMEMO2 through this file alone.
 */

/** The profile word, in `profiles`, `omemo_profiles` and as the chat's mode. */
export const PQ = 'pq';

/** Its name as the protocol gives it (the EME name, §4.7); not translated. */
export const PQ_NAME = 'PQ-OMEMO2';

/**
 * A chat's OMEMO mode (`omemo mode` / `set_mode`), `pq` among them:
 * PQ-OMEMO2 alone -- chosen by the user only (`auto` never picks it), and
 * never left by itself: a send it cannot make fails (§1.2, §4.9.4).
 */
export type ChatMode = OmemoMode;

/** A mode as read off the wire, `auto` for anything not known. */
export function chatMode(v: unknown): ChatMode {
    return v === 'legacy' || v === 'modern' || v === PQ ? v : 'auto';
}

/** Whether a list of libtacky profiles names PQ-OMEMO2. */
export function isPq(profiles: readonly string[] | undefined): boolean {
    return profiles?.includes(PQ) ?? false;
}

/**
 * A device's post-quantum pin (§4.9.2): `pinned` (a key on record, first
 * seen or verified), `none` (none yet), `changed` (it now presents another
 * post-quantum identity, which is refused until a scanned code verifies it).
 */
export type PqPin = 'pinned' | 'none' | 'changed';

/**
 * Why a device's PQ-OMEMO2 bundle was last refused (`pq_refused`): `outdated`,
 * `identity_changed`, `invalid` (it did not verify), or "" for none.
 */
export type PqRefused = 'outdated' | 'identity_changed' | 'invalid' | '';

/** What a trust row carries for PQ-OMEMO2, read off the wire row. */
export interface PqTrustFields {
    /** The hybrid fingerprint (§4.9.3) of the pinned key, 128 hex; "" for none. */
    pqFingerprint: string;
    pqPin: PqPin;
    /** With `pqPin` `changed`: the hybrid fingerprint of the key it presents now; "" otherwise. */
    pqNewFingerprint: string;
    /** The pinned key was verified with a scanned hybrid fingerprint, not only first seen. */
    pqVerified: boolean;
    /** It publishes PQ-OMEMO2 keys of an older revision this build refuses: their app must be updated. */
    pqOutdated: boolean;
    /** Why its PQ-OMEMO2 bundle was last refused, "" for none. */
    pqRefused: PqRefused;
}

function truthy(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}

function hex(v: unknown): string {
    return typeof v === 'string' ? v.replace(/\s+/g, '').toLowerCase() : '';
}

/** A wire trust row's PQ-OMEMO2 fields (`pq_fingerprint`, `pq_pin`, ...), defaulted when absent. */
export function pqTrustFields(row: Record<string, unknown>): PqTrustFields {
    const pin = row.pq_pin;
    return {
        pqFingerprint: hex(row.pq_fingerprint),
        pqPin: pin === 'pinned' || pin === 'changed' ? pin : 'none',
        pqNewFingerprint: hex(row.pq_new_fingerprint),
        pqVerified: truthy(row.pq_verified),
        pqOutdated: truthy(row.pq_outdated),
        pqRefused: row.pq_refused === 'outdated' || row.pq_refused === 'identity_changed' || row.pq_refused === 'invalid' ? row.pq_refused : '',
    };
}

/** What a chat state carries for PQ-OMEMO2: who cannot be reached under it, and why. */
export interface PqChatFields {
    /** Recipients with no usable PQ-OMEMO2 device: their app must be updated. */
    pqMissing: string[];
    /** Recipients whose post-quantum identity changed (refused until verified again). */
    pqChanged: string[];
}

function jids(v: unknown): string[] {
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** A wire chat state's PQ-OMEMO2 fields (`pq_missing`, `pq_identity_changed`), each only when it names someone. */
export function pqChatFields(raw: Record<string, unknown>): Partial<PqChatFields> {
    const missing = jids(raw.pq_missing);
    const changed = jids(raw.pq_identity_changed);
    return { ...(missing.length ? { pqMissing: missing } : {}), ...(changed.length ? { pqChanged: changed } : {}) };
}

/**
 * Whether a chat state is PQ-OMEMO2's: a send would go under it, or is
 * stopped because it cannot (nobody with it, an identity changed). Read off
 * the state alone, so a view need not ask for the chat's mode.
 */
export function pqState(s: { profiles: readonly string[] } & Partial<PqChatFields>): boolean {
    return isPq(s.profiles) || !!s.pqMissing?.length || !!s.pqChanged?.length;
}

/** A failed row's reasons that are PQ-OMEMO2's (§4.6.9, §4.9.2). */
export const PQ_FAIL_NO_DEVICE = 'pq_no_device';
export const PQ_FAIL_IDENTITY_CHANGED = 'pq_identity_changed';
/** A send under a mode this build does not know (a newer device's choice): refused, never read as auto. */
export const FAIL_MODE_UNSUPPORTED = 'mode_unsupported';

/** <DecryptFailed> reasons of PQ-OMEMO2: an older sender, a handshake signature that fails, a changed identity. */
export const PQ_DECRYPT_REASONS = ['outdated', 'pq_auth', 'pq_identity'] as const;

/** What `verifyHybrid` did: verified against the pin, re-pinned from a fresh bundle, or nothing. */
export type HybridVerdict = 'verified' | 'repinned' | 'mismatch';

/** This device's hybrid fingerprint (`omemo own_pq_fingerprint`), "" while there is none. */
export async function ownPqFingerprint(wire: TackyWire, acc: string): Promise<string> {
    return hex(await wire.omemo.own_pq_fingerprint({ acc }));
}

/** Whether the libtacky build carries PQ-OMEMO2 (`library version`'s `omemo_pq`); false for one that does not say. */
export async function pqBuilt(wire: TackyWire): Promise<boolean> {
    return truthy((await wire.library.version()).omemo_pq);
}

/**
 * A scanned hybrid fingerprint applied (`omemo verify_hybrid`, §10.1): the
 * one way a pinned post-quantum key is ever replaced. `fingerprint` is the
 * device's classical key the code names with it.
 */
export async function verifyHybrid(wire: TackyWire, acc: string, jid: string, device: number, fingerprint: string, hybrid: string): Promise<HybridVerdict> {
    const r = await wire.omemo.verify_hybrid({ acc, jid, device, fingerprint, hybrid });
    return r === 'verified' || r === 'repinned' ? r : 'mismatch';
}

/*
 * The verification URI (§10.1). `omemo-sid-<id>` is every OMEMO client's;
 * `omemo-pq-sid-<id>` names a device's PQ-OMEMO2 identity key (libtacky keeps
 * one identity for every profile, so it is the same key) and
 * `omemo-pq-hfp-<id>` its hybrid fingerprint.
 */
export const SID_PARAM = /^omemo-sid-(\d+)$/i;
export const PQ_SID_PARAM = /^omemo-pq-sid-(\d+)$/i;
export const PQ_HFP_PARAM = /^omemo-pq-hfp-(\d+)$/i;

/** A hybrid fingerprint in a code: 128 hex. */
export function isHybridHex(v: string): boolean {
    return /^[0-9a-f]{128}$/.test(v);
}

/** A classical key as hex with libsignal's 0x05 type byte taken off, for comparing a code's value with a row's. */
export function keyHex(v: string): string {
    const h = v.replace(/\s+/g, '').toLowerCase();
    return h.length === 66 && h.startsWith('05') ? h.slice(2) : h;
}

/** Whether two classical keys are the same, with or without the type byte. */
export function sameKey(a: string, b: string): boolean {
    const x = keyHex(a);
    return x !== '' && x === keyHex(b);
}
