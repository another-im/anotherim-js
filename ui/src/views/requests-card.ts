import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { gatewayIcon, gateways, networkName } from '../state/gateways.js';
import { subscriptionRequests, type SubscriptionRequest } from '../state/requests.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import './avatar.js';

/**
 * "Contact requests", over the conversation list: `RequestsCard.qml`. The one
 * thing a stranger can send, shown with what they published about themselves
 * before anything is granted, and answered here -- a request has no row in
 * the list to answer it from until it is.
 *
 * A gateway the domain lists knocks too, once linked (it subscribes back so
 * it can see when to deliver): that row wears the network's icon and its
 * disco name, and says it is the gateway you linked rather than a stranger.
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

            /* The chat list's own section strip and row rhythm (chat-row-styles.ts). */
            .label {
                padding: 10px var(--list-gutter) 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
                line-height: 1.3;
            }

            .row {
                display: flex;
                align-items: center;
                /* The buttons keep their captions whole; a language whose
                   Accept and Decline are long (Ukrainian, Lithuanian) wraps
                   them under the name rather than crushing it to a sliver. */
                flex-wrap: wrap;
                gap: 8px var(--list-gutter);
                padding: 8px var(--list-gutter);
                background: var(--surface);
            }

            .row aim-avatar {
                --size: 40px;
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

            .network {
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                border-radius: 50%;
                background: var(--field);
                color: var(--accent);
                flex: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const off = [
            subscriptionRequests(this.store).subscribe(() => this.requestUpdate()),
            gateways(this.store).subscribe(() => this.requestUpdate()),
        ];
        this.#unsubscribe = () => off.forEach((fn) => fn());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
    }

    override willUpdate() {
        // A knock from a gateway is told apart by the domain's service list.
        if (this.acc && subscriptionRequests(this.store).rows(this.acc).length) gateways(this.store).ensure(this.acc);
    }

    override render() {
        const rows = subscriptionRequests(this.store).rows(this.acc);
        if (!rows.length) return nothing;
        return html`<div class="label">${t('Contact requests')}</div>
            ${rows.map((r) => this.#row(r))}`;
    }

    #row(r: SubscriptionRequest) {
        const requests = subscriptionRequests(this.store);
        const gateway = gateways(this.store).find(this.acc, r.jid);
        if (gateway) {
            const network = networkName(gateway.kind);
            const title = gateway.name || network;
            return html`<div class="row gateway" data-jid=${r.jid} data-kind=${gateway.kind}>
                <span class="network">${icon(gatewayIcon(gateway.kind))}</span>
                <span class="who">
                    <span class="name">${title}</span>
                    <span class="sub">${t('The {network} gateway you linked asks to see your status.', { network })}</span>
                </span>
                <span class="buttons">
                    <button class="btn btn--quiet decline" @click=${() => requests.decline(this.acc, r.jid)}>${t('Decline')}</button>
                    <button class="btn accept" @click=${() => requests.accept(this.acc, r.jid, title)}>${t('Accept')}</button>
                </span>
            </div>`;
        }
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
