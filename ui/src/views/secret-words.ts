import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import type { SecretSession } from '../state/otr.js';

/*
 * What a secret chat's state is called, in the list, under the header and
 * on the banner: one place, so the three say the same thing.
 */

/** The list row's line while the chat has no message to preview. */
export function secretListLine(c: Pick<ChatEntry, 'otr_state'>): string {
    switch (c.otr_state) {
        case 'pending':
            return t('wants a secret chat');
        case 'awaiting':
            return t('Waiting for their device…');
        case 'encrypted':
            return t('Secret chat started');
        case 'finished':
            return t('Secret chat ended');
        default:
            return t('Secret chat');
    }
}

/**
 * The line under the name in the header: encrypted and how far verified,
 * or where the session stands (the padlock's words, Telegram's "secret
 * chat" line made exact).
 */
export function secretStatusLine(s: Pick<SecretSession, 'state' | 'trust' | 'by'>, name: string): string {
    switch (s.state) {
        case 'pending':
            return t('Asks for a secret chat');
        case 'awaiting':
            return t('Setting up encryption…');
        case 'encrypted':
            return s.trust === 'smp'
                ? t('Encrypted, verified with a secret')
                : s.trust === 'manual'
                  ? t('Encrypted, fingerprint verified')
                  : t('Encrypted, not verified');
        case 'finished':
            return s.by === 'peer' ? t('Ended by {name}', { name }) : t('Ended');
        default:
            return t('Not started');
    }
}

/** The trust in words, for the verification sheet. */
export function trustText(trust: string): string {
    switch (trust) {
        case 'smp':
            return t('Verified with a shared secret');
        case 'manual':
            return t('Verified by comparing fingerprints');
        default:
            return t('Not verified');
    }
}

/** libtacky's own words for an OTR message it could not read (otr.tcl), as `otr <Error>` sends them. */
const OTR_UNREADABLE = 'an unreadable encrypted message arrived; the peer was told';
/** libtacky's words for a peer's error that came with no text. */
const OTR_PEER_ERROR = 'the peer reported an OTR error';
/** How much of the peer's own error text is shown, in characters. */
const OTR_THEIRS_MAX = 200;

/**
 * An `otr <Error>` in the app's words: `line` is ours, `theirs` the peer's
 * own text ('' for none), cut short, which the app shows only quoted and
 * marked as theirs. The peer chooses an OTR error's text (`?OTR Error:`), so
 * it never speaks with the app's voice (audit 2026-11-02 U4-2).
 */
export function otrErrorWords(text: string): { line: string; theirs: string } {
    const raw = text.trim();
    if (raw === OTR_UNREADABLE) return { line: t('A message arrived that could not be read; the other side was told.'), theirs: '' };
    const line = t('The other side reported an error');
    if (!raw || raw === OTR_PEER_ERROR) return { line, theirs: '' };
    const chars = [...raw];
    const theirs = chars.length > OTR_THEIRS_MAX ? `${chars.slice(0, OTR_THEIRS_MAX).join('')}…` : raw;
    return { line, theirs };
}
