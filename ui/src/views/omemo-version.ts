import { t } from '../i18n/index.js';
import { PQ_NAME, isPq } from '../protocol/omemo-pq.js';

/**
 * The OMEMO version, in words: what the Encryption information window and a
 * message's details say, from libtacky's profiles (`v2` is OMEMO 2,
 * `legacy` OMEMO 0.3, `pq` PQ-OMEMO2, which never goes with another). ""
 * when none is known.
 */
export function omemoVersionLabel(profiles: readonly string[] | undefined): string {
    if (isPq(profiles)) return PQ_NAME;
    const v2 = profiles?.includes('v2') ?? false;
    const legacy = profiles?.includes('legacy') ?? false;
    if (v2 && legacy) return t('OMEMO 2 + 0.3');
    if (v2) return t('OMEMO 2');
    if (legacy) return t('OMEMO 0.3');
    return '';
}
