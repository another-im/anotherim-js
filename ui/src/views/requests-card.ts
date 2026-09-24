import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { subscriptionRequests, type SubscriptionRequest } from '../state/requests.js';
import { sharedStyles } from './shared-styles.js';
import './avatar.js';

/**
 * "Contact requests", over the conversation list: `RequestsCard.qml`. The one
 * thing a stranger can send, shown with what they published about themselves
 * before anything is granted, and answered here -- a request has no row in
 * the list to answer it from until it is.
 *
 * Draws nothing at all while nobody is asking.
 */
@customElement('aim-requests-card')
export class AimRequestsCard extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* Rows of the list's own scroller, and nothing at all while
               there is nothing to show. */
            :host {
                display: contents;
            }

            .label {
                padding: 10px var(--gutter) 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            .row {
                display: flex;
                align-items: center;
                /* The buttons keep their captions whole; a language whose
                   Accept and Decline are long (Ukrainian, Lithuanian) wraps
                   them under the name rather than crushing it to a sliver. */
                flex-wrap: wrap;
                gap: 10px;
                padding: 10px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
            }

            .who {
                flex: 1;
                min-width: 5em;
                display: flex;
                flex-direction: column;
            }

            .name {
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .sub {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .buttons {
                display: flex;
                gap: 4px;
                flex: 0 0 auto;
                margin-left: auto;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#unsubscribe = subscriptionRequests(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
    }

    override render() {
        const rows = subscriptionRequests(this.store).rows(this.acc);
        if (!rows.length) return nothing;
        return html`<div class="label">${t('Contact requests')}</div>
            ${rows.map((r) => this.#row(r))}`;
    }

    #row(r: SubscriptionRequest) {
        const requests = subscriptionRequests(this.store);
        const title = r.name || r.jid;
        // Their own words when they gave any; else the address under a name,
        // or what the row is about when there is no name to put it under.
        const sub = r.status || (r.name ? r.jid : t('wants to be a contact'));
        return html`<div class="row" data-jid=${r.jid}>
            <aim-avatar .acc=${this.acc} .jid=${r.jid} .name=${title}></aim-avatar>
            <span class="who">
                <span class="name">${title}</span>
                <span class="sub">${sub}</span>
            </span>
            <span class="buttons">
                <button class="btn btn--quiet decline" @click=${() => requests.decline(this.acc, r.jid)}>${t('Decline')}</button>
                <button class="btn accept" @click=${() => requests.accept(this.acc, r.jid, r.name)}>${t('Accept')}</button>
            </span>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-requests-card': AimRequestsCard;
    }
}
