import type { OmemoDevice } from './omemo.js';

/**
 * Our own devices a QR link verification leaves out (the user, 2026-10-12):
 * once one own device is verified, blind trust stops deciding for the others,
 * and an undecided one no longer receives encrypted messages. Before that,
 * blind trust covers them (or, switched off, the person decides each in My
 * OMEMO keys, as before).
 */
export function ownDevicesToReview(own: { rows: readonly OmemoDevice[] }): OmemoDevice[] {
    if (!own.rows.some((d) => d.verified)) return [];
    // One whose key has not arrived cannot be trusted yet (`trustable`).
    return own.rows.filter((d) => d.active && d.trust === 'undecided' && d.fingerprint !== '');
}
