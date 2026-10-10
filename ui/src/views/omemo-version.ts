import { t } from '../i18n/index.js';

/**
 * The OMEMO version, in words: what the composer's padlock is labelled and
 * what a message's details say, from libtacky's profiles (`v2` is OMEMO 2,
 * `legacy` OMEMO 0.3). "" when none is known.
 */
export function omemoVersionLabel(profiles: readonly string[] | undefined): string {
    const v2 = profiles?.includes('v2') ?? false;
    const legacy = profiles?.includes('legacy') ?? false;
    if (v2 && legacy) return t('OMEMO 2 + 0.3');
    if (v2) return t('OMEMO 2');
    if (legacy) return t('OMEMO 0.3');
    return '';
}
