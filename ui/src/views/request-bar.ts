import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { gateways, networkName } from '../state/gateways.js';
import { subscriptionRequests } from '../state/requests.js';
import { sameChat } from '../protocol/model.js';
import { blocking } from '../state/blocking.js';
import { openReport } from './report-spam.js';
import { sharedStyles } from './shared-styles.js';

/**
 * A contact request, answered in the asker's chat: a slim bar under the
 * header, in the plain notice's style (the user, 2026-10-10: "contact
 * requests should be below the header bar in the chat window"). The list
 * shows the asker as an ordinary row; this is the one place with the
 * buttons. Accept lets them see us and asks to see them, Decline refuses
 * (`SubscriptionRequests.accept`, `.decline`), and the bar goes with the
 * answer. Report (XEP-0377, report-spam.ts) reports and blocks them, then
 * declines.
 *
 * A gateway the domain lists knocks too, once linked: then it says it is
 * the gateway you linked rather than a stranger.
 *
 * A stranger's own name for themselves is shown beside their address and
 * never saved: Accept adds them with no roster name, so the chat goes by
 * the nickname they publish until the user names them.
 *
 * Draws nothing while `jid` is not asking.
 */
@customElement('aim-request-bar')
export class AimRequestBar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .bar {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 4px 8px;
                padding: 4px var(--gutter);
                font-size: var(--font-size-small);
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .what {
                flex: 1;
                min-width: 8em;
                display: flex;
                flex-direction: column;
            }

            .line {
                color: var(--text-primary);
                overflow-wrap: anywhere;
            }

            .status {
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }

            .buttons {
                display: flex;
                gap: 4px;
                flex: 0 0 auto;
                margin-left: auto;
            }

            .buttons .btn {
                padding-block: 3px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    /** What the chat's header calls them, for a request that names nobody. */
    @property({ type: String }) name = '';

    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const off = [
            subscriptionRequests(this.store).subscribe(() => this.requestUpdate()),
            gateways(this.store).subscribe(() => this.requestUpdate()),
            blocking(this.store).subscribe(() => this.requestUpdate()),
        ];
        this.#unsubscribe = () => off.forEach((fn) => fn());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
    }

    override willUpdate() {
        // A knock from a gateway is told apart by the domain's service list.
        if (this.acc && this.#request()) {
            gateways(this.store).ensure(this.acc);
            // "Report" needs the server's XEP-0191 (a report is a block).
            blocking(this.store).ensure(this.acc);
        }
    }

    #request() {
        return subscriptionRequests(this.store)
            .rows(this.acc)
            .find((r) => r.jid === this.jid);
    }

    /** Refused: a chat that was only the request is gone, and so is its pane. */
    #decline(jid: string) {
        const store = this.store;
        subscriptionRequests(store).decline(this.acc, jid);
        const { chats, openChat, activeAccount } = store.state;
        if (openChat === jid && activeAccount === this.acc && !chats.some((c) => sameChat(c, this.acc, jid))) store.closeChat();
    }

    override render() {
        const r = this.#request();
        if (!r) return nothing;
        const requests = subscriptionRequests(this.store);
        const gateway = gateways(this.store).find(this.acc, r.jid);
        const network = gateway ? networkName(gateway.kind) : '';
        const gatewayName = gateway ? gateway.name || network : '';
        // The name is whatever the asker chose to call themselves, so their
        // address always stands beside it: "Mom" alone could be anybody.
        const claimed = r.name || this.name;
        const who = claimed && claimed !== r.jid ? `${claimed} · ${r.jid}` : r.jid;
        const line = gateway
            ? t('The {network} gateway you linked asks to see your status.', { network })
            : t('{name} wants to be your contact', { name: who });
        return html`<div class="bar" role="status" data-jid=${r.jid} data-kind=${gateway?.kind ?? nothing}>
            <span class="what">
                <span class="line">${line}</span>
                ${r.status && !gateway ? html`<span class="status">${r.status}</span>` : nothing}
            </span>
            <span class="buttons">
                ${!gateway && blocking(this.store).supported(this.acc)
                    ? html`<button
                          class="btn btn--quiet report"
                          title=${t('Report spam…')}
                          @click=${() => openReport(this.store, { acc: this.acc, jid: r.jid, name: claimed || r.jid, request: true })}
                      >
                          ${t('Report')}
                      </button>`
                    : nothing}
                <button class="btn btn--quiet decline" @click=${() => this.#decline(r.jid)}>${t('Decline')}</button>
                <button class="btn accept" @click=${() => requests.accept(this.acc, r.jid, gatewayName)}>${t('Accept')}</button>
            </span>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-request-bar': AimRequestBar;
    }
}
