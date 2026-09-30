import type { Store } from './store.js';

/**
 * Whether a 1:1 chat's messages go out encrypted: the Qt client's
 * `OmemoChat`, which the composer's padlock draws.
 *
 * Nothing is drawn until the state is known: one chat's "off" showing over
 * another's composer would misreport how the next message goes out. A change
 * is applied at once and confirmed by `omemo <Enabled>`, which also outranks
 * a read still in flight. Once a chat is known to be encrypted its keys are
 * fetched ahead (`prepare_chat`), once per chat per session -- a notify,
 * because its reply is two bare words the reply layer cannot take.
 */
export interface OmemoChatState {
    known: boolean;
    enabled: boolean;
}

const UNKNOWN: OmemoChatState = { known: false, enabled: false };

export class OmemoChats {
    #store: Store;
    #state = new Map<string, OmemoChatState>();
    /** Reads out, by chat, and the generation each belongs to. */
    #reading = new Map<string, number>();
    #gen = 0;
    #prepared = new Set<string>();
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
        store.backend.on('omemo', 'Enabled', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            if (!acc || !jid) return;
            const on = args.value === true || args.value === 1 || args.value === '1';
            this.#reading.delete(key(acc, jid));
            this.#set(acc, jid, { known: true, enabled: on });
        });
        // The per-account store the switch lives in opens with the session, so
        // anything asked before then was answered from nothing; the keys have
        // to be fetched again anyway.
        store.onConnected((acc) => {
            for (const k of [...this.#state.keys(), ...this.#reading.keys()]) {
                if (!k.startsWith(`${acc}\n`)) continue;
                this.#state.delete(k);
                this.#reading.delete(k);
                this.#prepared.delete(k);
            }
            this.#changed();
        });
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The chat's state, asked for on first use. */
    get(acc: string, jid: string): OmemoChatState {
        if (!acc || !jid) return UNKNOWN;
        const k = key(acc, jid);
        const s = this.#state.get(k);
        if (s) return s;
        if (!this.#reading.has(k)) {
            const gen = ++this.#gen;
            this.#reading.set(k, gen);
            this.#store.api.omemoIsEnabled(acc, jid).then(
                (on) => {
                    if (this.#reading.get(k) !== gen) return;
                    this.#reading.delete(k);
                    this.#set(acc, jid, { known: true, enabled: !!on });
                },
                // Left unknown rather than guessed: the next connected asks again.
                () => undefined,
            );
        }
        return UNKNOWN;
    }

    /** The padlock's tap. Only offered once known, so this settles rather than guesses. */
    setEnabled(acc: string, jid: string, on: boolean): void {
        const s = this.get(acc, jid);
        if (s.known && s.enabled === on) return;
        this.#reading.delete(key(acc, jid));
        this.#set(acc, jid, { known: true, enabled: on });
        this.#store.api.omemoSetEnabled(acc, jid, on);
    }

    #set(acc: string, jid: string, s: OmemoChatState): void {
        const k = key(acc, jid);
        this.#state.set(k, s);
        if (s.enabled && !this.#prepared.has(k)) {
            this.#prepared.add(k);
            this.#store.api.omemoPrepareChat(acc, jid);
        }
        this.#changed();
    }

    #changed(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

function key(acc: string, jid: string): string {
    return `${acc}\n${jid}`;
}

/** The store's one `OmemoChats`. */
export function omemoChats(store: Store): OmemoChats {
    return store.feature('omemo-chat', (s) => new OmemoChats(s));
}
