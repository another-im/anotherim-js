import { t } from '../i18n/index.js';
import { chatAcc, messageAttachments, type ChatEntry, type Message } from '../protocol/model.js';
import { androidShell } from './android-shell.js';
import { errorText } from './observable.js';
import { reactionReason } from './reason.js';
import type { Store } from './store.js';
import { isWebxdc } from '../protocol/webxdc.js';
import { webxdc } from './webxdc.js';
import { cardName } from './app-cache.js';
import { keyOf } from '../protocol/message-key.js';
import { apps } from './apps.js';

/**
 * What the cards a message can be (a place, a shared
 * contact, a die, a poll) do when tapped, and the sends that make them:
 * one place for the chat view, the thread pane and the attach menu.
 */

/** A row's card asked for something (`card-action` from `views/rows/*`). */
export type CardAction =
    | { action: 'vote'; choices: number[] }
    | { action: 'close-poll' }
    | { action: 'poll-results' }
    | { action: 'open-chat'; jid: string; name?: string }
    | { action: 'add-contact'; text: string; name?: string }
    | { action: 'copy'; text: string }
    | { action: 'app-open' }
    | { action: 'app-open-at' }
    | { action: 'app-describe' }
    | { action: 'app-look' }
    | { action: 'app-save' };

/** Carry out a card's action for the row `m` of chat `chat`. */
export async function cardAction(store: Store, acc: string, chat: string, m: Message, a: CardAction): Promise<void> {
    switch (a.action) {
        case 'vote': {
            const id = m.content?.poll?.id ?? '';
            if (!id) return store.ui.toast(t('This poll cannot be voted in yet'));
            try {
                await store.api.wire.polls.vote({ acc, jid: chat, id, choices: a.choices });
            } catch (err) {
                store.ui.toast(t('Could not vote: {why}', { why: reactionReason(err) }), 4000);
            }
            return;
        }
        case 'close-poll': {
            const id = m.content?.poll?.id ?? '';
            if (!id) return;
            const ok = await store.ui.confirm({
                title: t('Close the poll?'),
                text: t('Nobody can vote once it is closed, and the results stay as they are.'),
                confirm: t('Close poll'),
            });
            if (!ok) return;
            try {
                await store.api.wire.polls.close({ acc, jid: chat, id });
            } catch (err) {
                store.ui.toast(t('Could not close the poll: {why}', { why: errorText(err) }), 4000);
            }
            return;
        }
        case 'poll-results': {
            // The creator's tally (`polls results`, a room's poll of someone
            // else's): the answer lands on the row as <Updated>/<Edited>.
            const id = m.content?.poll?.id ?? '';
            if (!id) return;
            try {
                await store.api.wire.polls.results({ acc, jid: chat, id });
            } catch (err) {
                store.ui.toast(t('Could not get the results: {why}', { why: errorText(err) }), 4000);
            }
            return;
        }
        case 'open-chat':
            // Someone we have no chat with yet: drawn by the card's
            // name until the first message gives the chat a row of its own.
            cardChats(store).set(acc, a.jid, a.name ?? '');
            await store.openChat(a.jid, acc);
            return;
        case 'add-contact':
            store.ui.open('add-contact', { acc, text: a.text, ...(a.name ? { name: a.name } : {}) });
            return;
        case 'copy':
            await store.ui.copy(a.text);
            return;
        case 'app-open-at':
            // An app's line in the chat (views/rows/service-row.ts).
            await webxdc(store).openAt(acc, chat, m.content?.app_id ?? '', m.content?.href ?? '');
            return;
        case 'app-open':
        case 'app-describe':
        case 'app-look':
        case 'app-save': {
            // A XEP-0491 app's card (views/rows/webxdc-card.ts).
            const att = messageAttachments(m).find((x) => isWebxdc(m, x));
            if (!att) return;
            if (a.action === 'app-open') await webxdc(store).open(acc, chat, m, att);
            else if (a.action === 'app-describe') await webxdc(store).describe(acc, chat, m, att);
            else if (a.action === 'app-look') await webxdc(store).look(acc, chat, m, att);
            else await apps(store).saveFromMessage(acc, att, [cardName(acc, chat, m.thread ?? '', keyOf(m))]);
            return;
        }
    }
}

/**
 * The chats a card's Message opened, by account and JID, with the name the
 * card gave: a shared contact who is neither in the roster nor in the list
 * has no row, and with no row the chat pane would draw its empty screen.
 * Nothing is added to the roster for it.
 */
export class CardChats {
    readonly #names = new Map<string, string>();

    set(acc: string, jid: string, name: string): void {
        this.#names.set(`${acc}\n${jid}`, name);
    }

    /** The card's name for the chat, or undefined when no card opened it. */
    name(acc: string, jid: string): string | undefined {
        return this.#names.get(`${acc}\n${jid}`);
    }
}

export function cardChats(store: Store): CardChats {
    return store.feature('card-chats', () => new CardChats());
}

/**
 * The list with a row for the open chat when a card opened it and the
 * backend has none yet: the chat pane draws it, and the first message
 * makes the row real (as `withGatewayRow` does for a gateway's chat).
 */
export function withCardRow(store: Store, chats: ChatEntry[], acc: string, openChat: string): ChatEntry[] {
    if (!acc || !openChat || !store.hasFeature('card-chats')) return chats;
    if (chats.some((c) => c.jid === openChat && chatAcc(c, acc) === acc)) return chats;
    const name = cardChats(store).name(acc, openChat);
    if (name === undefined) return chats;
    const row: ChatEntry = {
        acc,
        jid: openChat,
        name,
        groupchat: false,
        kind: 'chat',
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        source: 'free',
        pinned: 0,
    };
    return [...chats, row];
}

/**
 * Where "Open in maps" goes: the geo: URI (RFC 5870) on Android, whose
 * maps app takes it, and OpenStreetMap's page elsewhere, where a desktop
 * has no dependable handler for geo:. No map is drawn in the app: a tile
 * fetched for it would tell a third party which place was shared.
 */
export function mapsUrl(lat: number, lon: number, android = !!androidShell()): string {
    const la = round(lat);
    const lo = round(lon);
    if (android) return `geo:${la},${lo}?q=${la},${lo}`;
    return `https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=16/${la}/${lo}`;
}

/** Degrees to six places (about 10 cm), as a geo: URI writes them. */
function round(v: number): string {
    return String(Math.round(v * 1e6) / 1e6);
}

/** Coordinates for the clipboard: "52.5163, 13.3777". */
export function coordinates(lat: number, lon: number): string {
    return `${round(lat)}, ${round(lon)}`;
}
