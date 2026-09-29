import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, formatLocale } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { certificates, type Certificates, type UntrustedCertificate } from '../state/certificates.js';
import { sharedStyles } from './shared-styles.js';
import './sheet.js';

/**
 * The question a refused certificate asks (CERTPIN, `state/certificates.ts`):
 * which server, why it was refused, the certificate's fingerprint and
 * validity, and three answers -- "Trust this certificate" (a pin of exactly
 * this one, until removed in account settings), "Ignore for 7 days" (any
 * certificate on this host that fails, for a week) and "Cancel". When the
 * host had a pinned certificate and this is another one the sheet says so
 * first and loudly: that is what an attacker in the middle looks like, and
 * trusting is then the dangerous button.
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

/** A day, as the certificate's validity is read: "29 Sep 2026". */
export function certDate(secs: number): string {
    if (!secs) return '';
    return new Date(secs * 1000).toLocaleDateString(formatLocale(), { year: 'numeric', month: 'short', day: 'numeric' });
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
        return html`<aim-sheet heading=${heading} @close=${() => this.#certs?.dismiss()}>
            ${c.changed ? this.#alarm(c) : nothing}
            <p class="lead">
                ${c.source === 'https'
                    ? t('A file transfer of {acc} could not verify the certificate of {host}.', { acc: c.acc, host: c.host })
                    : t('{acc} could not connect securely to {host}.', { acc: c.acc, host: c.host })}
                ${reasonText(c.reason)}
            </p>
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
                ${t('Compare the fingerprint with the one the server’s administrator gives you before you trust it.')}
            </p>
            ${this.#certs?.error ? html`<p class="error">${this.#certs.error}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet cancel" @click=${() => this.#certs?.dismiss()}>
                ${t('Cancel')}
            </button>
            <button slot="actions" type="button" class="btn btn--quiet ignore" ?disabled=${this.busy} @click=${() => this.#run('ignore')}>
                ${t('Ignore for 7 days')}
            </button>
            <button
                slot="actions"
                type="button"
                class="btn ${c.changed ? 'btn--danger' : ''} trust"
                ?disabled=${this.busy}
                @click=${() => this.#run('trust')}
            >
                ${t('Trust this certificate')}
            </button>
        </aim-sheet>`;
    }

    #alarm(c: UntrustedCertificate) {
        return html`<div class="alarm" role="alert">
            ${t('Warning: this is not the certificate you trusted for this server.')}
            <p>
                ${t('Someone may be intercepting the connection. Do not continue unless you know the server’s certificate was replaced.')}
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
