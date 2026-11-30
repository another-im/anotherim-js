import type { ChatEntry, Message } from '../protocol/model.js';
import { messagePreview, sameChat } from '../protocol/model.js';
import { keyOf, type MsgKey } from '../protocol/message-key.js';
import { authorOf, authors } from '../state/authors.js';
import { pinKey, pins, type PinLike } from '../state/pins.js';
import { sharedPins } from '../state/shared-pins.js';
import type { Store } from '../state/store.js';
import { t } from '../i18n/index.js';

/*
 * The open chat's pins of both kinds as one list, for the strip under the
 * header (pinned-bar.ts) and the sheet of every pin (sheets/pinned-list.ts):
 * the chat's shared pins (state/shared-pins.ts) and the account's own
 * (state/pins.ts).
 */

/** One pin in the strip and the list: its kind, the pin, and the row key it names here. */
export interface PinEntry {
    kind: 'shared' | 'own';
    pin: PinLike;
    key: MsgKey;
}

/**
 * The chat's pins as the strip and the list show them: newest pinned first,
 * the shared before the own at the same moment, a message pinned both ways
 * once (as shared), and none whose message is not stored here.
 */
export function pinEntries(store: Store, acc: string, jid: string): PinEntry[] {
    const out: PinEntry[] = [];
    const seen = new Set<MsgKey>();
    const add = (kind: PinEntry['kind'], list: readonly PinLike[]) => {
        for (const pin of list) {
            const key = pinKey(pin);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            out.push({ kind, pin, key });
        }
    };
    add('shared', sharedPins(store).list(acc, jid));
    add('own', pins(store).list(acc, jid));
    // Stable: within a kind the lists' own order (oldest first) reversed.
    const order = new Map(out.map((e, i) => [e, i]));
    return out.sort((a, b) => (Number(b.pin.at) || 0) - (Number(a.pin.at) || 0) || (a.kind === b.kind ? order.get(b)! - order.get(a)! : a.kind === 'shared' ? -1 : 1));
}

/** Whether the chat has any pin to show. */
export function hasPins(store: Store, acc: string, jid: string): boolean {
    return sharedPins(store).list(acc, jid).some((p) => !!pinKey(p)) || pins(store).list(acc, jid).some((p) => !!pinKey(p));
}

/**
 * A pin's sender and one line of its words (a file's kind, a tombstone's
 * words): from the row the chat has loaded, else the one pins.ts keeps;
 * "A message further up" where the store has none, undefined while that is
 * being read.
 */
export function pinLine(store: Store, acc: string, jid: string, e: PinEntry, loaded: readonly Message[] = []): { who: string; words: string } | undefined {
    const kept = e.kind === 'shared' ? sharedPins(store) : pins(store);
    const hit = loaded.find((m) => keyOf(m) === e.key);
    if (hit) kept.remember(acc, jid, hit);
    const row = hit ?? kept.row(acc, jid, e.pin);
    if (row === undefined) return undefined;
    if (!row) return { who: '', words: t('A message further up') };
    const who = row.is_outgoing ? t('You') : authorOf(authors(store).names(acc, jid), row.from_jid ?? '', row.nick);
    // The words alone, cut to a line: the sender is drawn apart.
    const words = messagePreview({ ...row, is_outgoing: false }, false, 120) || t('Attachment');
    return { who, words };
}

/** The chat's row by its JID, for a strip or a list given none. */
export function chatOf(store: Store, acc: string, jid: string): ChatEntry | null {
    return store.state.chats.find((c) => sameChat(c, acc, jid)) ?? null;
}

/** Whether we may take the pin away: an own one always, a shared one where we may pin for everyone. */
export function mayUnpin(store: Store, acc: string, chat: ChatEntry | null, e: PinEntry): boolean {
    return e.kind === 'own' || sharedPins(store).canPin(acc, chat);
}

/** A shared pin's words for the chat: "for both" in a 1:1 chat, "for everyone" in a room. */
export function sharedWord(chat: Pick<ChatEntry, 'groupchat'> | null | undefined): 'both' | 'everyone' {
    return chat?.groupchat ? 'everyone' : 'both';
}

/** The label that takes a pin away: a shared one "for both"/"for everyone", an own one "for me" where shared pins are about. */
export function unpinLabel(e: PinEntry, chat: ChatEntry | null = null, mixed = false): string {
    if (e.kind === 'shared') return sharedWord(chat) === 'everyone' ? t('Unpin for everyone') : t('Unpin for both');
    return mixed ? t('Unpin for me') : t('Unpin');
}

/** The kind of a pin in words, for the list and the strip's title: "Pinned for both", "Pinned for everyone", "Pinned for me". */
export function pinnedLabel(e: PinEntry, chat: ChatEntry | null): string {
    if (e.kind === 'own') return t('Pinned for me');
    return sharedWord(chat) === 'everyone' ? t('Pinned for everyone') : t('Pinned for both');
}

/**
 * A shared pin goes for the other side or the whole room too: asked first
 * ("Unpin for both?" / "Unpin for everyone?"). An own pin goes at once.
 */
export function confirmSharedUnpin(store: Store, chat: Pick<ChatEntry, 'groupchat'> | null | undefined): Promise<boolean> {
    return store.ui.confirm({ title: sharedWord(chat) === 'everyone' ? t('Unpin for everyone?') : t('Unpin for both?'), confirm: t('Unpin') });
}

/**
 * Unpin `e`. A pin for both or for everyone is asked about first; with
 * `ask` (the pinned strip's cross, issue #174's too-easy unpin, the user's
 * ruling of 2026-11-30) one only ours is asked about too.
 */
export async function unpinEntry(store: Store, acc: string, jid: string, e: PinEntry, ask = false): Promise<void> {
    if (e.kind === 'shared' && !(await confirmSharedUnpin(store, chatOf(store, acc, jid)))) return;
    if (e.kind !== 'shared' && ask && !(await store.ui.confirm({ title: t('Unpin this message?'), confirm: t('Unpin') }))) return;
    try {
        await (e.kind === 'shared' ? sharedPins(store).unpin(acc, jid, e.key) : pins(store).unpin(acc, jid, e.key));
    } catch {
        store.ui.toast(t('The message could not be unpinned.'));
    }
}

