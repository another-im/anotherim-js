import type { ChatEntry } from '../protocol/model.js';
import { MM_ELSEWHERE, MM_NS, channelOfRow, chatIsMegolm, type MegolmChannel } from '../protocol/mux-megolm.js';
import { FEATURE_NAMES, requiresOf } from '../protocol/requires.js';
import { t } from '../i18n/index.js';
import { megolmChannels } from './megolm-channels.js';
import { mux } from './mux.js';
import type { Store } from './store.js';

/**
 * What a channel requires that this app lacks (the row's `requires`, else
 * the room's channel list's): every feature it does not know, and a Megolm
 * channel's Matrix device and server. Empty for a channel this app can open.
 */
export function missingFeatures(store: Store, acc: string, c: ChatEntry | { jid: string; requires?: string[]; room?: string } | undefined): string[] {
    if (!c) return [];
    let req = requiresOf(c);
    // A row, or a ghost of the room's list: the listed channel (a Megolm row's is its mux_channel).
    const room = (c as ChatEntry).mux_room ?? (c as { room?: string }).room;
    const listed = room ? mux(store).channel(acc, room, channelOfRow(c)) : undefined;
    if (!req.length) req = requiresOf(listed);
    if (!req.length) return [];
    const out = req.filter((ns) => ns !== MM_NS);
    // A Megolm channel: this device's Matrix device and its room's server (state/megolm-channels.ts); its row is proof enough.
    if (req.includes(MM_NS) && !chatIsMegolm(c as ChatEntry)) out.push(...megolmChannels(store).missing(acc, { ...(listed ?? {}), ...c, ...(listed ? { jid: listed.jid } : {}) } as MegolmChannel));
    return out;
}

/** What a channel needs that this app lacks, in one line: "Needs Matrix encryption.", or for a feature it does not know, "Needs a newer app.". */
export function needsAppText(features: readonly string[]): string {
    if (features.includes(MM_ELSEWHERE)) return t('Its Matrix room is on another server.');
    if (features.length === 1 && features[0] === MM_NS) return t('Needs Matrix encryption.');
    const named = features.map((ns) => FEATURE_NAMES[ns]).filter((x): x is string => !!x);
    if (named.length && named.length === features.length) return t('Needs an app with {feature}.', { feature: named.join(', ') });
    return t('Needs a newer app.');
}
