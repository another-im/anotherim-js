/**
 * An OMEMO 2 identity key as OMEMO 0.3 writes it. OMEMO 2 publishes the
 * Ed25519 form, 0.3 the X25519 one of the same key; libtacky's fingerprint
 * is the latter for every device (its `pinOf`), and XEP-0384 recommends it
 * for codes, but some OMEMO 2 clients write the Ed25519 form into theirs
 * (issue #315).
 */

const P = 2n ** 255n - 19n;
/** The curve's d, -121665/121666. */
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;

function mod(v: bigint): bigint {
    const r = v % P;
    return r < 0n ? r + P : r;
}

function pow(base: bigint, exp: bigint): bigint {
    let out = 1n;
    for (let b = mod(base), e = exp; e > 0n; e >>= 1n, b = (b * b) % P) if (e & 1n) out = (out * b) % P;
    return out;
}

/** 64 hex digits read as 32 bytes, the lowest first; and back. */
const flip = (hex: string) => (hex.match(/../g) ?? []).reverse().join('');

/**
 * The X25519 form of the Ed25519 key `hex` (RFC 7748 §4.1, u = (1+y)/(1-y)),
 * lowercase hex; null for anything that is not a point of the curve written
 * the one way RFC 8032 allows. The sign of x, the top bit, is not in the
 * X25519 form: libtacky's own conversion drops it the same way.
 */
export function x25519Of(hex: string): string | null {
    if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
    const v = BigInt(`0x${flip(hex)}`);
    const y = v & (2n ** 255n - 1n);
    if (y >= P || y === 1n) return null;
    // x² = (y² - 1) / (d y² + 1) has a root, or it is no point.
    const y2 = (y * y) % P;
    const x2 = mod(mod(y2 - 1n) * pow(D * y2 + 1n, P - 2n));
    if (x2 === 0n || pow(x2, (P - 1n) / 2n) !== 1n) return null;
    const u = mod((1n + y) * pow(1n - y, P - 2n));
    return flip(u.toString(16).padStart(64, '0'));
}
