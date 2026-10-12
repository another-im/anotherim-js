import type { Backend } from '../protocol/backend.js';
import type { DeviceLink } from '../protocol/model.js';
import { reason } from './reason.js';

export interface DeviceLinkState {
    /** The code on show, or null before one is made or after it was dropped. */
    link: DeviceLink | null;
    busy: boolean;
    error: string;
}

/**
 * The "Link a device" corner of the account sheet: one `account link_device`
 * at a time, its answer kept until the sheet lets go of it.
 *
 * The request is slow for a request -- the backend opens a second session
 * under the account's password and waits for the server's token (XEP-0484
 * FAST, bound to a user agent id made for the new device) -- and it fails in
 * words meant for the reader: no password stored, sign-in refused, no FAST on
 * this server, timed out. They are shown as they came.
 *
 * `reset` drops the code from view, nothing more. The token it carried is
 * already the server's business: it stays valid there until it is used or
 * expires, whatever this side forgets, so the sheet closing is not a revoke.
 */
export class DeviceLinkCode {
    #backend: Backend;
    #acc: string;
    #state: DeviceLinkState = { link: null, busy: false, error: '' };
    #listeners = new Set<(s: DeviceLinkState) => void>();
    /** Bumped by `reset`, so an answer to a code nobody wants any more is dropped. */
    #gen = 0;

    constructor(backend: Backend, acc: string) {
        this.#backend = backend;
        this.#acc = acc;
    }

    get state(): DeviceLinkState {
        return this.#state;
    }

    subscribe(fn: (s: DeviceLinkState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    create(): void {
        if (this.#state.busy) return;
        const gen = this.#gen;
        this.#patch({ busy: true, error: '', link: null });
        this.#backend.request<DeviceLink>('account', 'link_device', { acc: this.#acc }).then(
            (link) => gen === this.#gen && this.#patch({ busy: false, link }),
            (err: unknown) => gen === this.#gen && this.#patch({ busy: false, error: reason(err) }),
        );
    }

    reset(): void {
        this.#gen++;
        this.#patch({ link: null, busy: false, error: '' });
    }

    #patch(part: Partial<DeviceLinkState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

/**
 * A device linked by QR code and this one verifying each other's OMEMO
 * identities (the user, 2026-10-12: the QR already proves both sides, so the
 * two own devices trust each other, and the per-chat encryption choices and
 * trust decisions they sync are accepted). From libtacky's
 * feat/oauth-ejabberd on the link carries the showing device's identity and
 * a one-time secret (`;omemo=;ofp=;osec=`), and libtacky says how it went:
 * `omemo <LinkVerified>` `{device, fingerprint, role}` or
 * `<LinkVerifyFailed>`. Neither side does anything here but pass the link as
 * it came (`account add_from_uri` takes the text whole; the code shown is
 * `link_device`'s `uri`), so with an older libtacky nothing is said.
 */
export function watchLinkVerified(
    backend: Pick<Backend, 'on'>,
    say: (verified: boolean, args: Record<string, unknown>) => void,
): () => void {
    const offs = [
        backend.on('omemo', 'LinkVerified', (args) => say(true, args)),
        backend.on('omemo', 'LinkVerifyFailed', (args) => say(false, args)),
    ];
    return () => {
        for (const off of offs) off();
    };
}
