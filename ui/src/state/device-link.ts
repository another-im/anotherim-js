import type { Backend } from '../protocol/backend.js';
import type { DeviceLink } from '../protocol/model.js';
import { reason } from './reason.js';
import { Stateful } from './observable.js';
import type { PresenceAnswer } from './android-shell.js';
import { t } from '../i18n/index.js';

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
 *
 * A code signs someone in as us, so `confirm`, when given, asks the person
 * at the device first (state/owner-check.ts: the fingerprint, Touch ID,
 * Windows Hello): backed out of, nothing is asked of the server; a prompt
 * that could not ask says so in the error's place.
 */
export class DeviceLinkCode extends Stateful<DeviceLinkState> {
    #backend: Backend;
    #acc: string;
    /** Bumped by `reset`, so an answer to a code nobody wants any more is dropped. */
    #gen = 0;
    /** The owner's unlock before a code is asked for; null: none (a test's DeviceLinkCode). */
    #confirm: (() => Promise<PresenceAnswer>) | null;

    constructor(backend: Backend, acc: string, confirm: (() => Promise<PresenceAnswer>) | null = null) {
        super({ link: null, busy: false, error: '' });
        this.#backend = backend;
        this.#acc = acc;
        this.#confirm = confirm;
    }

    create(): void {
        if (this.state.busy) return;
        const gen = this.#gen;
        this.patch({ busy: true, error: '', link: null });
        if (!this.#confirm) return this.#ask(gen);
        this.#confirm().then(
            (answer) => {
                if (gen !== this.#gen) return;
                if (answer === 'yes') return this.#ask(gen);
                this.patch({ busy: false, error: answer === 'error' ? t('Could not check that it is you. Try again.') : '' });
            },
            () => gen === this.#gen && this.patch({ busy: false, error: t('Could not check that it is you. Try again.') }),
        );
    }

    #ask(gen: number): void {
        this.#backend.request<DeviceLink>('account', 'link_device', { acc: this.#acc }).then(
            (link) => gen === this.#gen && this.patch({ busy: false, link }),
            (err: unknown) => gen === this.#gen && this.patch({ busy: false, error: reason(err) }),
        );
    }

    reset(): void {
        this.#gen++;
        this.patch({ link: null, busy: false, error: '' });
    }

}

/**
 * A QR link verifying the two devices' OMEMO identities for each other (the
 * link carries the showing device's identity and a one-time secret; the
 * scanning side passes it to `account add_from_uri` as it came): libtacky's
 * `omemo <LinkVerified>` or `<LinkVerifyFailed>`, said on either side.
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
