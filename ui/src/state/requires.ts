import type { ChatEntry } from '../protocol/model.js';
import { channelOfRow } from '../protocol/mux.js';
import { requiresOf } from '../protocol/requires.js';
import { t } from '../i18n/index.js';
import { mux } from './mux.js';
import type { Store } from './store.js';
import { MEGOLM_NS } from '../protocol/megolm.js';
import { megolmChannels } from './megolm-channels.js';

/**
 * What a channel requires that this app lacks (the row's `requires`, else
 * the room's channel list's): every feature but megolm/0, which this app
 * has while this device has a Megolm device (megolm-0 §5.2; not read yet
 * counts as had, so nothing blinks). Empty for a channel this app can open.
 */
export function missingFeatures(store: Store, acc: string, c: ChatEntry | { jid: string; requires?: string[]; room?: string } | undefined): string[] {
    if (!c) return [];
    let req = requiresOf(c);
    // A row, or a ghost of the room's list: the listed channel.
    const room = (c as ChatEntry).mux_room ?? (c as { room?: string }).room;
    if (!req.length && room) req = requiresOf(mux(store).channel(acc, room, channelOfRow(c)));
    return req.filter((ns) => ns !== MEGOLM_NS || megolmChannels(store).device(acc) === false);
}

/** What a channel needs that this app lacks, in one line: "Needs Megolm." for megolm/0 alone. */
export function needsAppText(features: readonly string[] = []): string {
    if (features.length === 1 && features[0] === MEGOLM_NS) return t('Needs Megolm.');
    return t('Needs a newer app.');
}
