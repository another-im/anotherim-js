import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { t, formatLocale } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { certificates, type Certificates, type UntrustedCertificate } from '../state/certificates.js';
import type { CertificateTrust } from '../protocol/generated/api.js';
import { sharedStyles } from './shared-styles.js';
import './sheet.js';
import { registerDialogMeta } from '../state/dialogs.js';

/*
 * The certificate question sits above everything and survives `closeAll`, so
 * the shell draws it, not the overlays; a dialog all the same, and a popup
 * always (design §1c).
 */
registerDialogMeta('certificate', { surfaces: ['modal'] });

/**
 * The question a refused certificate asks (CERTPIN, `state/certificates.ts`):
 * which server, why it was refused, the certificate's fingerprint and
 * validity, and three answers -- "Trust this certificate" (a pin of exactly
 * this one, until removed in account settings), "Ignore for 7 days" (this
 * certificate on this host, for a week; another one asks again) and "Cancel". When the
 * host had a pinned certificate and this is another one the sheet says so
 * first and loudly: that is what an attacker in the middle looks like, and
 * trusting is then the dangerous button.
 *
 * The same sheet asks for a sign-up (the answer lets it dial again and goes
 * with the account made there) and for the app's own requests (the sign-in
 * broker, the directory lookup), whose answers are kept app-wide; see
 * `state/certificates.ts`.
 */
export function reasonText(reason: string): string {
    switch (reason) {
        case 'self_signed':
            return t('The certificate is self-signed: no authority your system trusts vouches for it.');
        case 'unknown_issuer':
            return t('The certificate was issued by an authority your system does not trust.');
        case 'expired':
            return t('The certificate has expired.');
        case 'not_yet_valid':
            return t('The certificate is not valid yet.');
        case 'hostname_mismatch':
            return t('The certificate is for a different server name.');
        case 'revoked':
            return t('The certificate has been revoked.');
        default:
            return t('The certificate could not be verified.');
    }
}

/** What was being done when the certificate was refused, and by whom. */
export function leadText(c: UntrustedCertificate): string {
    if (c.scope === 'app') return t('another.im could not verify the certificate of {host}.', { host: c.host });
    if (c.scope === 'registration') return t('Signing up at {acc} could not connect securely to {host}.', { acc: c.acc, host: c.host });
    return c.source === 'https'
        ? t('A file transfer of {acc} could not verify the certificate of {host}.', { acc: c.acc, host: c.host })
        : t('{acc} could not connect securely to {host}.', { acc: c.acc, host: c.host });
}

/** A day, as the certificate's validity is read: "29 Sep 2026". */
export function certDate(secs: number): string {
    if (!secs) return '';
    return new Date(secs * 1000).toLocaleDateString(formatLocale(), { year: 'numeric', month: 'short', day: 'numeric' });
}

/** One line for a trusted-certificate row: the pin's fingerprint and/or the exception's end. */
export function certificateSummary(c: CertificateTrust): string {
    const parts: string[] = [];
    if (c.sha256) parts.push(t('Trusted certificate {sha256}', { sha256: c.sha256 }));
    if (c.ignore_until) {
        parts.push(
            c.expired
                ? t('Ignoring errors ended {date}', { date: certDate(c.ignore_until) })
                : t('Errors ignored until {date}', { date: certDate(c.ignore_until) }),
        );
    }
    return parts.join(' · ');
}

@customElement('aim-certificate-prompt')
export class AimCertificatePrompt extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            p {
                margin: 0 0 12px;
            }

            .alarm {
                margin: 0 0 14px;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                border: 2px solid var(--negative);
                color: var(--negative);
                font-weight: 600;
            }

            .alarm p {
                margin: 6px 0 0;
                font-weight: 400;
                color: var(--text-primary);
            }

            dl {
                display: grid;
                grid-template-columns: max-content 1fr;
                gap: 6px 12px;
                margin: 0 0 12px;
                font-size: var(--font-size-small);
            }

            dt {
                color: var(--text-dim);
            }

            dd {
                margin: 0;
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .fp {
                font-family: var(--font-mono);
                font-size: 12px;
            }

            .note {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .error {
                color: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;
    @state() private busy = false;

    #certs: Certificates | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#certs = certificates(this.store);
        this.#off = this.#certs.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const c = this.#certs?.pending;
        if (!c) return nothing;
        const heading = c.changed ? t('The certificate of {host} has changed', { host: c.host }) : t('Untrusted certificate');
        // The sign-up's or sign-in's the person has open: in front of that
        // window, the focus on Cancel. Any other waits under what is up. A
        // sheet of its own for each, as a layer keeps the place it came to.
        const own = !!this.#certs?.isOwn(c);
        return html`${keyed(own, html`<aim-sheet data-sheet="certificate" unasked=${`${c.acc} ${c.host} ${c.sha256}`} ?in-front=${own} heading=${heading} @close=${() => this.#certs?.dismiss()}>
            ${c.changed ? this.#alarm(c) : nothing}
            <p class="lead">${leadText(c)} ${reasonText(c.reason)}</p>
            <dl>
                <dt>${t('Server')}</dt>
                <dd class="host">${c.host}</dd>
                ${c.subject ? html`<dt>${t('Issued to')}</dt><dd class="subject">${c.subject}</dd>` : nothing}
                ${c.issuer ? html`<dt>${t('Issued by')}</dt><dd class="issuer">${c.issuer}</dd>` : nothing}
                ${c.notBefore || c.notAfter
                    ? html`<dt>${t('Valid')}</dt>
                          <dd class="validity">${t('{from} to {until}', { from: certDate(c.notBefore), until: certDate(c.notAfter) })}</dd>`
                    : nothing}
                <dt>${t('SHA-256')}</dt>
                <dd class="fp sha256">${c.sha256}</dd>
            </dl>
            ${c.exceptionEnded
                ? html`<p class="note ended">${t('The seven days you chose to ignore certificate errors for this server are over.')}</p>`
                : nothing}
            <p class="note">
                ${t("Compare the fingerprint with the server administrator's before trusting it.")}
            </p>
            ${this.#certs?.error ? html`<p class="error">${this.#certs.error}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet cancel" ?autofocus=${own} @click=${() => this.#certs?.dismiss()}>
                ${t('Cancel')}
            </button>
            ${c.changed
                ? // A pinned certificate replaced is the interception case: a
                  // week's exception would accept the certificate an
                  // interceptor shows, so only the red Trust of this one and Cancel stay.
                  // A first-seen failure keeps it.
                  nothing
                : html`<button slot="actions" type="button" class="btn btn--quiet ignore" ?disabled=${this.busy} @click=${() => this.#run('ignore')}>
                      ${t('Ignore for 7 days')}
                  </button>`}
            <button
                slot="actions"
                type="button"
                class="btn ${c.changed ? 'btn--danger' : ''} trust"
                ?disabled=${this.busy}
                @click=${() => this.#run('trust')}
            >
                ${t('Trust this certificate')}
            </button>
        </aim-sheet>`)}`;
    }

    #alarm(c: UntrustedCertificate) {
        return html`<div class="alarm" role="alert">
            ${t('Warning: this is not the certificate you trusted for this server.')}
            <p>
                ${t('Someone may be intercepting the connection. Continue only if you know the certificate was replaced.')}
            </p>
            ${c.previousSha256 ? html`<p>${t('Trusted before:')} <span class="fp previous">${c.previousSha256}</span></p>` : nothing}
        </div>`;
    }

    async #run(what: 'trust' | 'ignore') {
        if (!this.#certs || this.busy) return;
        this.busy = true;
        try {
            if (what === 'trust') await this.#certs.trust();
            else await this.#certs.ignore();
        } finally {
            this.busy = false;
        }
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-certificate-prompt': AimCertificatePrompt;
    }
}
