import type { Store } from './store.js';
import { Observable } from './observable.js';
import { reason } from './reason.js';
import type { CertificateTrust } from '../protocol/generated/api.js';

/**
 * Certificates that do not verify (CERTPIN, account.tcl's header in
 * another-tacky): when an account's connection -- or one of its HTTPS
 * transfers -- refuses the server's certificate, the backend says
 * `account <CertificateUntrusted>` and the connect fails as it always did.
 * This queues those reports for the prompt (`views/certificate-prompt.ts`)
 * and carries the user's answer back:
 *
 *   trust   `account trust_certificate`: pin that exact certificate for the
 *           host, until removed
 *   ignore  `account ignore_certificate_errors`: accept any failing
 *           certificate on the host for seven days
 *   dismiss nothing is stored; the next connect the user asks for asks again
 *
 * Either answer reconnects an enabled account (the backend does it).
 *
 * Only a host that runs Tacky natively can honour an answer: the Tauri
 * shells do, the browser tab cannot -- the page's WebSocket is the
 * browser's, which checks the certificate itself and neither shows it to
 * the page nor takes an answer about it. There the event never comes, and
 * account settings says where the answer is given instead
 * (`certificatesByBrowser`).
 */
export interface UntrustedCertificate {
    acc: string;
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

export class Certificates extends Observable {
    #store: Store;
    #queue: UntrustedCertificate[] = [];
    /** What the last answer failed with, for the prompt; "" when none. */
    #error = '';

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('account', 'CertificateUntrusted', (a) => {
            const c: UntrustedCertificate = {
                acc: String(a.acc ?? ''),
                source: String(a.source ?? 'xmpp'),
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
            if (!c.acc || !c.host || !c.sha256) return;
            // The same certificate asked about twice (the connection and a
            // transfer at once) is one question; a newer report replaces it.
            this.#queue = this.#queue.filter((q) => !(q.acc === c.acc && q.host === c.host));
            this.#queue.push(c);
            this.changed();
        });
        store.backend.on('account', 'Removed', (a) => {
            const acc = String(a.acc ?? '');
            this.#queue = this.#queue.filter((q) => q.acc !== acc);
            this.changed();
        });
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
        await this.#answer(() => this.#store.api.wire.account.trust_certificate({ acc: c.acc, host: c.host, sha256: c.sha256 }));
    }

    /** Accept any failing certificate on the pending host for seven days. */
    async ignore(): Promise<void> {
        const c = this.pending;
        if (!c) return;
        await this.#answer(() => this.#store.api.wire.account.ignore_certificate_errors({ acc: c.acc, host: c.host }));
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

    async #answer(call: () => Promise<unknown>): Promise<void> {
        try {
            await call();
            this.#queue.shift();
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
