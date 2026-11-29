import type { ChatEntry } from '../protocol/model.js';
import { channelOfRow } from '../protocol/mux.js';
import { requiresOf } from '../protocol/requires.js';
import { t } from '../i18n/index.js';
import { mux } from './mux.js';
import type { Store } from './store.js';

/**
 * What a channel requires that this app lacks (the row's `requires`, else
 * the room's channel list's): this app knows no channel feature, so every
 * one it lists. Empty for a channel this app can open.
 */
export function missingFeatures(store: Store, acc: string, c: ChatEntry | { jid: string; requires?: string[]; room?: string } | undefined): string[] {
    if (!c) return [];
    const req = requiresOf(c);
    if (req.length) return [...req];
    // A row, or a ghost of the room's list: the listed channel.
    const room = (c as ChatEntry).mux_room ?? (c as { room?: string }).room;
    return room ? [...requiresOf(mux(store).channel(acc, room, channelOfRow(c)))] : [];
}

/** What a channel needs that this app lacks, in one line. */
export function needsAppText(): string {
    return t('Needs a newer app.');
}
