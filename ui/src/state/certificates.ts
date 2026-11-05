import type { Store } from './store.js';
import { Observable } from './observable.js';
import { reason } from './reason.js';
import type { CertificateTrust } from '../protocol/generated/api.js';

/**
 * Certificates that do not verify (CERTPIN, account.tcl's header in
 * libtacky): when an account's connection -- or one of its HTTPS
 * transfers -- refuses the server's certificate, the backend says
 * `account <CertificateUntrusted>` and the connect fails as it always did.
 * This queues those reports for the prompt (`views/certificate-prompt.ts`)
 * and carries the user's answer back:
 *
 *   trust   `account trust_certificate`: pin that exact certificate for the
 *           host, until removed
 *   ignore  `account ignore_certificate_errors`: accept the certificate
 *           shown (its `sha256`) on the host for seven days; another
 *           certificate there asks again
 *   dismiss nothing is stored; the next connect the user asks for asks again
 *
 * Either answer reconnects an enabled account (the backend does it).
 *
 * Two other connections ask the same question the same way:
 *
 *   a sign-up    `account <CertificateUntrusted>` with `registration` (and the
 *                session's `token`): `acc` is the domain being signed up at,
 *                as no account exists yet. The account methods answer it with
 *                that `acc`; the backend holds the answer for the sign-up,
 *                dials again (a fresh form follows) and gives it to the account
 *                added there afterwards
 *   the app      `setting <CertificateUntrusted>`: a request that belongs to no
 *                account (the sign-in broker, the directory lookup) refused a
 *                certificate. The answers are `setting trust_certificate` and
 *                `setting ignore_certificate_errors`, kept app-wide (the
 *                preferences' Certificates card), and nothing is retried: the
 *                user repeats what they were doing
 *
 * Only a host that runs Tacky natively can honour an answer: the Tauri
 * shells do, the browser tab cannot -- the page's WebSocket is the
 * browser's, which checks the certificate itself and neither shows it to
 * the page nor takes an answer about it. There the event never comes, and
 * account settings says where the answer is given instead
 * (`certificatesByBrowser`).
 */
/** Whose question it is: an account's connection, a sign-up's, or the app's own requests. */
export type CertificateScope = 'account' | 'registration' | 'app';

export interface UntrustedCertificate {
    scope: CertificateScope;
    /** The account; the domain signed up at for `registration`; '' for `app`. */
    acc: string;
    /** The sign-up session's token (`registration`), else ''. */
    token: string;
    /** `xmpp` (the account's connection) or `https` (a transfer). */
    source: string;
    host: string;
    /** self_signed, unknown_issuer, expired, not_yet_valid, hostname_mismatch, revoked or other. */
    reason: string;
    /** The leaf's SHA-256, AB:CD:... */
    sha256: string;
    subject: string;
    issuer: string;
    /** Seconds since the epoch; 0 when the certificate could not be read. */
    notBefore: number;
    notAfter: number;
    detail: string;
    /** A pin for this host held another certificate: the case to warn about loudly. */
    changed: boolean;
    previousSha256: string;
    /** An "ignore for 7 days" for this host has ended. */
    exceptionEnded: boolean;
}

/** True where the browser, not Tacky, decides about certificates (the plain browser tab). */
export function certificatesByBrowser(g: object = globalThis): boolean {
    return !('__TAURI_INTERNALS__' in g);
}

function num(v: unknown): number {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : 0;
}

function bool(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}

/** A report, as either event carries it. */
function readReport(scope: CertificateScope, a: Record<string, unknown>): UntrustedCertificate {
    return {
        scope,
        acc: scope === 'app' ? '' : String(a.acc ?? ''),
        token: scope === 'registration' ? String(a.token ?? '') : '',
        source: String(a.source ?? (scope === 'app' ? 'https' : 'xmpp')),
        host: String(a.host ?? ''),
        reason: String(a.reason ?? ''),
        sha256: String(a.sha256 ?? ''),
        subject: String(a.subject ?? ''),
        issuer: String(a.issuer ?? ''),
        notBefore: num(a.not_before),
        notAfter: num(a.not_after),
        detail: String(a.detail ?? ''),
        changed: bool(a.changed),
        previousSha256: String(a.previous_sha256 ?? ''),
        exceptionEnded: bool(a.exception_ended),
    };
}

export class Certificates extends Observable {
    #store: Store;
    #queue: UntrustedCertificate[] = [];
    /** What the last answer failed with, for the prompt; "" when none. */
    #error = '';

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('account', 'CertificateUntrusted', (a) => {
            this.#ask(readReport(bool(a.registration) ? 'registration' : 'account', a));
        });
        store.backend.on('setting', 'CertificateUntrusted', (a) => {
            this.#ask(readReport('app', a));
        });
        store.backend.on('account', 'Removed', (a) => {
            const acc = String(a.acc ?? '');
            this.#queue = this.#queue.filter((q) => !(q.scope === 'account' && q.acc === acc));
            this.changed();
        });
    }

    #ask(c: UntrustedCertificate): void {
        if ((c.scope !== 'app' && !c.acc) || !c.host || !c.sha256) return;
        // The same certificate asked about twice (the connection and a
        // transfer at once) is one question; a newer report replaces it.
        this.#queue = this.#queue.filter((q) => !(q.scope === c.scope && q.acc === c.acc && q.host === c.host));
        this.#queue.push(c);
        this.changed();
    }

    /** The report the prompt shows now, or null. */
    get pending(): UntrustedCertificate | null {
        return this.#queue[0] ?? null;
    }

    get error(): string {
        return this.#error;
    }

    /** Pin the pending certificate for its host. */
    async trust(): Promise<void> {
        const c = this.pending;
        if (!c) return;
        await this.#answer(c, () =>
            c.scope === 'app'
                ? this.#store.api.wire.setting.trust_certificate({ host: c.host, sha256: c.sha256 })
                : this.#store.api.wire.account.trust_certificate({ acc: c.acc, host: c.host, sha256: c.sha256 }),
        );
    }

    /**
     * Accept the pending certificate (bound by its sha256: another
     * certificate on the host asks again) for seven days. Not
     * for a pinned certificate that changed (the sheet offers no such button
     * then): that week would take whatever an interceptor shows.
     */
    async ignore(): Promise<void> {
        const c = this.pending;
        if (!c || c.changed) return;
        await this.#answer(c, () =>
            c.scope === 'app'
                ? this.#store.api.wire.setting.ignore_certificate_errors({ host: c.host, sha256: c.sha256 })
                : this.#store.api.wire.account.ignore_certificate_errors({ acc: c.acc, host: c.host, sha256: c.sha256 }),
        );
    }

    /**
     * A sign-up went (its sheet closed, or it moved to another server): its
     * question has no one left to answer for, as the backend no longer holds
     * a registration at that domain, so it leaves the queue unanswered.
     */
    dropRegistration(token: string): void {
        const before = this.#queue.length;
        this.#queue = this.#queue.filter((q) => !(q.scope === 'registration' && q.token === token));
        if (this.#queue.length !== before) this.changed();
    }

    /** Close the prompt with nothing stored. */
    dismiss(): void {
        this.#queue.shift();
        this.#error = '';
        this.changed();
    }

    /** What the account holds: one entry per host, its pin and/or its exception. */
    list(acc: string): Promise<CertificateTrust[]> {
        return this.#store.api.wire.account.certificates({ acc });
    }

    /** Forget the pin and the exception for a host. */
    async remove(acc: string, host: string): Promise<void> {
        await this.#store.api.wire.account.untrust_certificate({ acc, host });
    }

    /** What the app holds for the requests of no account (`setting certificates`). */
    listApp(): Promise<CertificateTrust[]> {
        return this.#store.api.wire.setting.certificates({});
    }

    /** Forget the app's pin and exception for a host. */
    async removeApp(host: string): Promise<void> {
        await this.#store.api.wire.setting.untrust_certificate({ host });
    }

    /**
     * The question answered is the one that leaves, not whatever heads the
     * queue once the backend agrees: the answer reconnects, and a report that
     * arrives meanwhile (for this host, replacing the one answered -- a
     * changed certificate, say -- or for another) stays to be asked.
     */
    async #answer(asked: UntrustedCertificate, call: () => Promise<unknown>): Promise<void> {
        try {
            await call();
            this.#queue = this.#queue.filter((q) => q !== asked);
            this.#error = '';
        } catch (err) {
            this.#error = reason(err);
        }
        this.changed();
    }
}

export function certificates(store: Store): Certificates {
    return store.feature('certificates', (s) => new Certificates(s));
}
