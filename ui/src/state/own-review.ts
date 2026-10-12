import type { OmemoDevice } from './omemo.js';

/**
 * The account's own devices that need the person once blind trust no longer
 * covers them (the user, 2026-10-12): a QR link verifies the two devices for
 * each other, and from then on libtacky encrypts to an own device only when
 * it is trusted (`undecided` is not decided by blind trust for a JID with a
 * verified device). Any other own device left undecided stops receiving
 * encrypted messages, so it is shown -- in the chat's "Review encryption
 * keys", in its Encryption information, and once right after the QR
 * verification -- with Trust and Verify. Nothing silent.
 *
 * Only once one of our devices is verified: before that blind trust decides
 * for them (or, switched off by hand, the person chose to decide each, in
 * My OMEMO keys, as before; the bar does not count those, 2026-10-12's
 * ruling).
 */
export function ownDevicesToReview(own: { rows: readonly OmemoDevice[] }): OmemoDevice[] {
    if (!own.rows.some((d) => d.verified)) return [];
    return own.rows.filter((d) => d.active && d.trust === 'undecided');
}
