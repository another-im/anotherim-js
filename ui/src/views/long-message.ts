import type { Store } from '../state/store.js';
import type { LongWay } from '../state/drafts.js';
import { learnedLimit, longThreshold, partLimit, splitMessage, utf8Length } from '../state/long-message.js';
import { t, tn } from '../i18n/index.js';
import { sizeText } from './format.js';

/**
 * How many messages `body` would be split into on `acc` (state/long-message.ts),
 * under the limit `serverMax` names when given, else the one its refusals taught.
 */
export function partCount(acc: string, body: string, serverMax = 0): number {
    return splitMessage(body, partLimit(longThreshold(serverMax || learnedLimit(acc)))).length;
}

/** "Split into N messages", the choice's own words. */
export function splitLabel(n: number): string {
    return tn('Split into {n} message', 'Split into {n} messages', n, { n });
}

/**
 * Ask how long words are to go (the user, 2026-10-29): as a text file,
 * the recommended way and the dialog's default, or split into numbered
 * messages; null on Cancel or Esc. The shared dialog (`ui.choose`), the
 * same on a desktop and a phone. Words that would be one part all the same
 * (a server's limit lower than the split's) are only offered the file.
 */
export async function askLongWay(store: Store, acc: string, body: string, serverMax = 0): Promise<LongWay | null> {
    const n = partCount(acc, body, serverMax);
    const text = t('This message is long ({size}).', { size: sizeText(utf8Length(body)) });
    if (n < 2) {
        const ok = await store.ui.confirm({ title: t('Long message'), text, confirm: t('Send as a text file') });
        return ok ? 'file' : null;
    }
    const choice = await store.ui.choose({ title: t('Long message'), text, confirm: t('Send as a text file'), alternate: splitLabel(n) });
    return choice === 'confirm' ? 'file' : choice === 'alternate' ? 'split' : null;
}
