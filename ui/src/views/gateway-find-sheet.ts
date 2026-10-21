import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { GatewayResolution } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { gateways, startResolved } from '../state/gateways.js';
import { GatewayLookup, gatewayRules, gatewayTitle, type GatewayLookupState } from '../state/gateway-tab.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './avatar.js';
import './sheet.js';

/**
 * "Find on <network>", from Contacts & Bookmarks, one per gateway the account
 * is linked to (state/gateway-tab.ts `gatewayTabs`): what was New chat's
 * gateway tab (the user, 2026-10-21: "if the tackygram is connected - among
 * the chats, contacts and rooms - can be 'telegram' with its rules etc")
 * until New chat lost its tabs (the user, 2026-10-22: "contacts should be
 * separate thing ... find contact in external network -- it is all goes
 * under Contacts").
 *
 * The gateway's `<desc/>` in one line and its `<prompt/>` as the field's
 * placeholder (`gateway prompt`, once per session); the text sent as
 * `gateway translate` (XEP-0100) as it settles, and the JID it answers a
 * row named as typed, with Open chat and Add -- or the gateway's refusal in
 * one line.
 */
@customElement('aim-gateway-find-sheet')
export class AimGatewayFindSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 440px;
            }

            .gateway-desc,
            .caption,
            .error {
                margin: 8px 0 0;
            }

            .hit {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 6px 0;
            }

            .hit .btn {
                flex: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The gateway's JID. */
    @property({ type: String }) gateway = '';
    /** The pause before the gateway is asked (tests shorten it). */
    @property({ attribute: false }) lookupMs: number | undefined;

    @state() private looking: GatewayLookupState = { text: '', busy: false, jid: '', error: '' };
    @state() private rev = 0;

    #lookup: GatewayLookup | undefined;
    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.#lookup = new GatewayLookup(this.store, this.acc, this.gateway, this.lookupMs);
        this.#lookup.subscribe((s) => (this.looking = s));
        const bump = () => this.rev++;
        this.#off = [gateways(this.store).subscribe(bump), gatewayRules(this.store).subscribe(bump)];
        gateways(this.store).ensure(this.acc);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#lookup?.dispose();
        for (const off of this.#off) off();
        this.#off = [];
    }

    override render() {
        void this.rev;
        const g = gateways(this.store).find(this.acc, this.gateway);
        const title = gatewayTitle(g ?? { name: '', jid: this.gateway });
        const rules = gatewayRules(this.store).rules(this.acc, this.gateway);
        return html`<aim-sheet heading=${t('Find on {network}', { network: title })}>
            <form class="find" @submit=${(e: Event) => e.preventDefault()}>
                <input
                    id="gateway-find-text"
                    type="text"
                    autofocus
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder=${rules?.prompt || t('Username or address')}
                    aria-label=${rules?.prompt || t('Username or address')}
                    @input=${(e: Event) => this.#lookup?.set((e.target as HTMLInputElement).value)}
                />
            </form>
            ${rules?.desc ? html`<p class="caption gateway-desc">${rules.desc}</p>` : nothing} ${this.#found()}
        </aim-sheet>`;
    }

    /** What the gateway made of the text: the row, the wait, or its refusal. */
    #found() {
        const l = this.looking;
        if (!l.text) return nothing;
        if (l.busy) return html`<p class="caption gateway-busy">${t('Looking up…')}</p>`;
        if (l.error) return html`<p class="error gateway-error" role="alert">${l.error}</p>`;
        if (!l.jid) return nothing;
        return html`<ul class="rows">
            <li class="hit gateway-resolved" data-jid=${l.jid}>
                <aim-avatar .acc=${this.acc} .jid=${l.jid} .name=${l.text}></aim-avatar>
                <span class="two">
                    <span class="l1">${l.text}</span>
                    <span class="l2">${l.jid}</span>
                </span>
                <button class="btn btn--quiet open-chat" @click=${() => this.#start(false)}>${t('Open chat')}</button>
                <button class="btn add" @click=${() => this.#start(true)}>${t('Add')}</button>
            </li>
        </ul>`;
    }

    /** A chat with the JID the gateway answered; with `add`, a contact first, named as typed. */
    #start(add: boolean) {
        const { jid, text } = this.looking;
        if (!jid) return;
        const r: GatewayResolution = { kind: 'xmpp', jid, gateway: this.gateway, label: text, ok: true, error: '' };
        void startResolved(this.store, this.acc, r, { name: text, add }).catch(() => {
            // The chat is open; a roster refusal shows up on its row.
        });
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

registerSheet('gateway-find', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-gateway-find-sheet .store=${store} .acc=${acc} .gateway=${String(props.gateway ?? '')}></aim-gateway-find-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-gateway-find-sheet': AimGatewayFindSheet;
    }
}
