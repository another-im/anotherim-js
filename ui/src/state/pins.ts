import type { Store } from './store.js';
import type { PinnedMessage } from '../protocol/generated/api.js';
import { Observable } from './observable.js';

/**
 * Pinned messages, the account's own (the user, 2026-10-05: "Implement
 * 'pinned messages' at least for myself using existing chatstate sync
 * possibility that is being used for mute state/drafts"). Tacky keeps them
 * by the id every device of the account finds the message by and syncs the
 * list over a private PEP node, as it does the mute list (chatsync.tcl,
 * `chats pin_message`, `unpin_message`, `pinned_messages`); nothing is told
 * to the chat. Each chat's list is read on first use and kept current by
 * `chats <PinnedMessages>`, here or from another device.
 */
export class Pins extends Observable {
    #store: Store;
    #lists = new Map<string, PinnedMessage[]>();
    #reading = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('chats', 'PinnedMessages', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            if (!acc || !jid) return;
            this.#set(acc, jid, args.pins);
        });
        store.onConnected((acc) => {
            for (const k of [...this.#lists.keys()]) if (k.startsWith(`${acc}\n`)) this.#lists.delete(k);
            this.changed();
        });
    }

    /** The chat's pins in pinning order; [] until read. */
    list(acc: string, jid: string): readonly PinnedMessage[] {
        const k = key(acc, jid);
        const got = this.#lists.get(k);
        if (got) return got;
        if (acc && jid && !this.#reading.has(k)) {
            this.#reading.add(k);
            this.#store.api.chatPinnedMessages(acc, jid).then(
                (pins) => {
                    this.#reading.delete(k);
                    if (!this.#lists.has(k)) this.#set(acc, jid, pins);
                },
                () => this.#reading.delete(k),
            );
        }
        return [];
    }

    isPinned(acc: string, jid: string, ts: number): boolean {
        return !!ts && this.list(acc, jid).some((p) => Number(p.timestamp) === ts);
    }

    async pin(acc: string, jid: string, ts: number): Promise<void> {
        this.#set(acc, jid, await this.#store.api.chatPinMessage(acc, jid, ts));
    }

    async unpin(acc: string, jid: string, ts: number): Promise<void> {
        this.#set(acc, jid, await this.#store.api.chatUnpinMessage(acc, jid, ts));
    }

    #set(acc: string, jid: string, raw: unknown): void {
        const list = Array.isArray(raw) ? (raw as PinnedMessage[]).map((p) => ({ ...p, timestamp: Number(p.timestamp) || 0, at: Number(p.at) || 0 })) : [];
        this.#lists.set(key(acc, jid), list);
        this.changed();
    }
}

function key(acc: string, jid: string): string {
    return `${acc}\n${jid}`;
}

export function pins(store: Store): Pins {
    return store.feature('pins', (s) => new Pins(s));
}
