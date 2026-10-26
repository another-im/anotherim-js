import { t } from '../i18n/index.js';
import type { Message } from '../protocol/model.js';
import { androidShell } from './android-shell.js';
import type { Store } from './store.js';

/**
 * What the cards a message can be (libtacky 1.1.5: a place, a shared
 * contact, a die, a poll) do when tapped, and the sends that make them:
 * one place for the chat view, the thread pane and the attach menu.
 */

/** A row's card asked for something (`card-action` from `views/rows/*`). */
export type CardAction =
    | { action: 'vote'; choices: number[] }
    | { action: 'close-poll' }
    | { action: 'open-chat'; jid: string }
    | { action: 'add-contact'; text: string }
    | { action: 'copy'; text: string };

/** Carry out a card's action for the row `m` of chat `chat`. */
export async function cardAction(store: Store, acc: string, chat: string, m: Message, a: CardAction): Promise<void> {
    switch (a.action) {
        case 'vote': {
            const id = m.content?.poll?.id ?? '';
            if (!id) return store.ui.toast(t('This poll cannot be voted in yet'));
            try {
                await store.api.wire.polls.vote({ acc, jid: chat, id, choices: a.choices });
            } catch (err) {
                store.ui.toast(t('Could not vote: {why}', { why: reason(err) }), 4000);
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
                store.ui.toast(t('Could not close the poll: {why}', { why: reason(err) }), 4000);
            }
            return;
        }
        case 'open-chat':
            await store.openChat(a.jid, acc);
            return;
        case 'add-contact':
            store.ui.open('add-contact', { acc, text: a.text });
            return;
        case 'copy':
            await store.ui.copy(a.text);
            return;
    }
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

function reason(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
