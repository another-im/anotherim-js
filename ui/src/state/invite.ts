import type { Backend } from '../protocol/backend.js';
import { reason } from './reason.js';
import { t } from '../i18n/index.js';

export interface InviteState {
    /** The `xmpp:` URI of the code on show, or '' before one is made. */
    uri: string;
    /** The JID a pasted invitation sent its request to. */
    accepted: string;
    busy: boolean;
    error: string;
}

/**
 * One XEP-0379 invitation sheet's worth of state: `InviteCode.cpp`.
 *
 * `roster invite` mints a single-use token and answers with the whole
 * `xmpp:me@domain?roster;preauth=TOKEN` link; whoever follows it is approved
 * and asked back by tacky without a question. `roster accept_invite` is the
 * other side: it adds the inviter and sends the subscription with the token,
 * and answers with the JID it went to. Both are requests, one at a time.
 */
export class InviteCode {
    #backend: Backend;
    #acc: string;
    #state: InviteState = { uri: '', accepted: '', busy: false, error: '' };
    #listeners = new Set<(s: InviteState) => void>();
    /** Bumped by `reset`, so an answer to a code nobody wants any more is dropped. */
    #gen = 0;

    constructor(backend: Backend, acc: string) {
        this.#backend = backend;
        this.#acc = acc;
    }

    get state(): InviteState {
        return this.#state;
    }

    subscribe(fn: (s: InviteState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    create(): void {
        if (this.#state.busy) return;
        if (!this.#acc) {
            this.#patch({ error: t('Not connected.') });
            return;
        }
        this.#run(this.#backend.request<string>('roster', 'invite', { acc: this.#acc }), (uri) => ({ uri }));
    }

    accept(uri: string): void {
        const trimmed = uri.trim();
        if (!trimmed || this.#state.busy) return;
        if (!this.#acc) {
            this.#patch({ error: t('Not connected.') });
            return;
        }
        this.#run(
            this.#backend.request<string>('roster', 'accept_invite', { acc: this.#acc, uri: trimmed }),
            (jid) => ({ accepted: jid }),
        );
    }

    reset(): void {
        this.#gen++;
        this.#patch({ uri: '', accepted: '', busy: false, error: '' });
    }

    #run(req: Promise<string>, done: (value: string) => Partial<InviteState>): void {
        const gen = this.#gen;
        this.#patch({ busy: true, error: '' });
        req.then(
            (v) => gen === this.#gen && this.#patch({ busy: false, ...done(String(v ?? '')) }),
            (err: unknown) =>
                gen === this.#gen && this.#patch({ busy: false, error: reason(err) }),
        );
    }

    #patch(part: Partial<InviteState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}
