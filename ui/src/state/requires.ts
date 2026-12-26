import type { ChatEntry } from '../protocol/model.js';
import { channelOfRow } from '../protocol/mux.js';
import { CLEAR_NS, requiresOf } from '../protocol/requires.js';
import { t } from '../i18n/index.js';
import { mux } from './mux.js';
import type { Store } from './store.js';
import { MEGOLM_NS } from '../protocol/megolm.js';
import { isOff } from '../protocol/missing.js';
import { megolmChannels } from './megolm-channels.js';

export { CLEAR_NS };

/**
 * What a channel requires that this app lacks (the row's `requires`, else
 * the room's channel list's): every feature but megolm/0, which this app
 * has while this device has a Megolm device (megolm-0 §5.2; not read yet
 * counts as had, so nothing blinks), and the clear mark where libtacky
 * holds the channel as unencrypted. Empty for a channel this app can open.
 */
export function missingFeatures(store: Store, acc: string, c: ChatEntry | { jid: string; requires?: string[]; room?: string; encryption?: string } | undefined): string[] {
    if (!c) return [];
    let req = requiresOf(c);
    let mode = (c as ChatEntry).mux_encryption ?? (c as { encryption?: string }).encryption;
    // A row, or a ghost of the room's list, which does not say its encryption: the listed channel.
    const room = (c as ChatEntry).mux_room ?? (c as { room?: string }).room;
    if (room && (!req.length || (mode === undefined && req.includes(CLEAR_NS)))) {
        const listed = mux(store).channel(acc, room, channelOfRow(c));
        if (!req.length) req = requiresOf(listed);
        mode ??= listed?.encryption;
    }
    return req.filter((ns) => (ns === MEGOLM_NS ? megolmChannels(store).device(acc) === false : ns !== CLEAR_NS || mode !== 'none'));
}

/** What a channel needs that this app lacks, in one line: "Needs Megolm." for megolm/0 alone, or where Megolm is switched on. */
export function needsAppText(features: readonly string[] = []): string {
    if (features.length === 1 && features[0] === MEGOLM_NS) return isOff('olm') ? t('Megolm encryption is off in Advanced settings.') : t('Needs Megolm.');
    return t('Needs a newer app.');
}
