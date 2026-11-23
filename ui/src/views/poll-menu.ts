import type { Message } from '../protocol/model.js';
import { cardAction } from '../state/content.js';
import { t } from '../i18n/index.js';
import { contribute } from './menus.js';
import { pollPastDeadline } from './rows/poll-card.js';

/** The poll a row carries, when it is a poll still taking votes (not a close's row, not closed, not past its end). */
function openPoll(m: Message) {
    const p = m.content?.type === 'poll' && !m.retracted ? m.content.poll : undefined;
    if (!p || !p.id || p.closes || p.closed || pollPastDeadline(p)) return undefined;
    return p;
}

/**
 * A poll's row menu (urn:fluux:poll:0, poll-fluux-0.md §4.1): its creator
 * has "Close poll" (`polls close`, asked first, as the card's button does);
 * in a room, someone else's open poll has "Results", which asks its creator
 * for the tally (`polls results`; a one-to-one chat holds both ends' votes
 * already, and the spec gives it none there).
 */
export function pollMenuItems(m: Message, groupchat: boolean): Array<{ label: string; action: 'close-poll' | 'poll-results' }> {
    if (!openPoll(m)) return [];
    if (m.is_outgoing) return [{ label: t('Close poll'), action: 'close-poll' }];
    return groupchat ? [{ label: t('Results'), action: 'poll-results' }] : [];
}

contribute('message', 210, ({ acc, chat, message: m }, store) =>
    pollMenuItems(m, chat.groupchat).map((i) => ({
        label: i.label,
        icon: i.action === 'close-poll' ? ('stop' as const) : ('refresh' as const),
        run: () => void cardAction(store, acc, chat.jid, m, { action: i.action }),
    })),
);
