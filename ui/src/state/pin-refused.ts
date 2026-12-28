import { roomOf } from '../protocol/model.js';
import type { MsgKey } from '../protocol/message-key.js';
import type { SharedPin } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from './store.js';

/**
 * How soon after our pin its going is the room's refusal. A refusal is one
 * round trip; `chats <SharedPins>` names the pins left and not who took one
 * away, so a pin gone later may be somebody's unpin, and nothing is said.
 */
export const REFUSED_MS = 2_000;
/** Our own unpin is told by the event before its answer: the words wait this long for it. */
const ANSWER_MS = 300;

/**
 * A pin for everyone made here that the room refused: libtacky takes it back
 * (`<SharedPins>` without it) with no word of the room's, so the app has one.
 */
export class PinRefused {
    /** The last pin made here, by `acc\nroom`. */
    #made = new Map<string, { id: string; key: MsgKey; at: number }>();

    constructor(store: Store) {
        const { backend } = store;
        const place = (a: Record<string, unknown>) => `${String(a.acc ?? '')}\n${roomOf(String(a.jid ?? a.chat ?? ''))}`;
        backend.on('chats', 'SharedPins', (a) => {
            const k = place(a);
            const made = this.#made.get(k);
            if (!made || !Array.isArray(a.pins) || (a.pins as unknown as SharedPin[]).some((p) => p.id === made.id)) return;
            if (Date.now() - made.at > REFUSED_MS) return void this.#made.delete(k);
            setTimeout(() => {
                if (this.#made.get(k) !== made) return;
                this.#made.delete(k);
                store.ui.toast(t('The room did not take the pin.'));
            }, ANSWER_MS);
        });
        // The message itself gone, or the connection: its pin went with it.
        for (const name of ['Deleted', 'Retracted', 'Expired', 'Cleared', 'Removed']) backend.on('message', name, (a) => void this.#made.delete(place(a)));
        backend.on('conn', 'State', (a) => a.state !== 'connected' && this.#made.clear());
    }

    /** `key` was pinned in the room from here, `pins` its pins now. */
    pinned(acc: string, room: string, key: MsgKey, pins: readonly SharedPin[]): void {
        const pin = pins.find((p) => p.own && p.message_id === key);
        if (pin) this.#made.set(`${acc}\n${roomOf(room)}`, { id: pin.id, key, at: Date.now() });
    }

    /** It was unpinned here. */
    unpinned(acc: string, room: string, key: MsgKey): void {
        const k = `${acc}\n${roomOf(room)}`;
        if (this.#made.get(k)?.key === key) this.#made.delete(k);
    }
}

export function pinRefused(store: Store): PinRefused {
    return store.feature('pin-refused', (s) => new PinRefused(s));
}

onStoreOpen((s) => void pinRefused(s));
