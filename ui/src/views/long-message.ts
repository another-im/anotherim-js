import type { Store } from '../state/store.js';
import { withheldText } from '../state/mux-rights.js';
import type { LongWay } from '../state/drafts.js';
import { FILE_ONLY_BYTES, learnedLimit, longThreshold, partLimit, splitMessage, utf8Length } from '../state/long-message.js';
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
 * Ask how long words are to go: as a text file,
 * the recommended way and the dialog's default, or as one message while
 * they fit in one, else split into numbered messages; null on Cancel or
 * Esc. The shared dialog (`ui.choose`), the same on a desktop and a phone.
 * Past FILE_ONLY_BYTES only the file is offered.
 */
export async function askLongWay(store: Store, acc: string, body: string, serverMax = 0, noFiles = false): Promise<LongWay | 'message' | null> {
    const bytes = utf8Length(body);
    const text = t('This message is long ({size}).', { size: sizeText(bytes) });
    if (bytes <= longThreshold(serverMax || learnedLimit(acc))) {
        // No text file here: one message is the one way.
        if (noFiles) return 'message';
        const choice = await store.ui.choose({ title: t('Long message'), text, confirm: t('Send as a text file'), alternate: t('Send as a message') });
        return choice === 'confirm' ? 'file' : choice === 'alternate' ? 'message' : null;
    }
    const n = bytes > FILE_ONLY_BYTES ? 0 : partCount(acc, body, serverMax);
    if (noFiles) {
        if (n >= 2) return (await store.ui.confirm({ title: t('Long message'), text, confirm: splitLabel(n) })) ? 'split' : null;
        store.ui.toast(`${text} ${withheldText('attach')}`, 5000);
        return null;
    }
    if (n < 2) {
        const ok = await store.ui.confirm({ title: t('Long message'), text, confirm: t('Send as a text file') });
        return ok ? 'file' : null;
    }
    const choice = await store.ui.choose({ title: t('Long message'), text, confirm: t('Send as a text file'), alternate: splitLabel(n) });
    return choice === 'confirm' ? 'file' : choice === 'alternate' ? 'split' : null;
}
