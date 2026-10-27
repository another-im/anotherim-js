import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { InviteCode, type InviteState } from '../state/invite.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './qr-code.js';
import './sheet.js';

/**
 * "Invite a contact": `InviteSheet.qml`. A single-use XEP-0379 link, drawn
 * as a QR code to hand over in person, and the place to paste one received.
 *
 * Opened with `uri` it is an invitation that came from outside (an `xmpp:`
 * link handed to the app), and starts on the accept half with it filled in
 * rather than minting a code of its own.
 */
@customElement('aim-invite-sheet')
export class AimInviteSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
                --sheet-width: 380px;
            }

            .qr {
                width: 220px;
                height: 220px;
                margin: 0 auto 10px;
                padding: 8px;
                border-radius: var(--radius-control);
                background: #ffffff;
                display: grid;
                place-items: center;
                color: #555;
            }

            aim-qr-code {
                width: 204px;
                height: 204px;
            }

            .link {
                font-size: var(--font-size-small);
            }

            .buttons {
                display: flex;
                justify-content: space-between;
                margin: 6px 0 0;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** An invitation to accept, handed in from outside. */
    @property({ type: String }) uri = '';

    @state() private invite!: InviteState;

    @state() private pasted = '';

    #code: InviteCode | undefined;
    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#code = new InviteCode(this.store.backend, this.acc);
        this.invite = this.#code.state;
        this.#unsubscribe = this.#code.subscribe((s) => (this.invite = s));
        if (this.uri) this.pasted = this.uri;
        else this.#code.create();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
    }

    override render() {
        const s = this.invite;
        return html`<aim-sheet heading=${t('Invite a contact')}>
            <p class="caption">${t('Let them scan this, or send them the link. It works once.')}</p>
            <div class="qr">
                ${s.uri ? html`<aim-qr-code .value=${s.uri}></aim-qr-code>` : s.busy && !this.pasted ? t('Making a code…') : nothing}
            </div>
            <label class="sr-only" for="invite-link">${t('Invitation link')}</label>
            <input id="invite-link" class="link" type="text" readonly .value=${s.uri} />
            <div class="buttons">
                <button class="btn btn--quiet copy" ?disabled=${!s.uri} @click=${() => this.store.ui.copy(s.uri, t('Link copied'))}>
                    ${t('Copy link')}
                </button>
                <button class="btn btn--quiet new" ?disabled=${s.busy} @click=${() => this.#code?.create()}>${t('New code')}</button>
            </div>

            <div class="rule"></div>

            <form class="field" @submit=${this.#accept}>
                <label class="top" for="invite-paste">${t('Received an invitation?')}</label>
                <span class="row-inline">
                    <input
                        id="invite-paste"
                        type="text"
                        placeholder="xmpp:…?roster;preauth=…"
                        autocomplete="off"
                        spellcheck="false"
                        .value=${this.pasted}
                        @input=${(e: Event) => (this.pasted = (e.target as HTMLInputElement).value)}
                    />
                    <button class="btn accept" type="submit" ?disabled=${!this.pasted.trim() || s.busy}>${t('Accept')}</button>
                </span>
            </form>
            ${s.accepted ? html`<p class="caption accepted">${t('Contact request sent to {jid}.', { jid: s.accepted })}</p>` : nothing}
            ${s.error ? html`<p class="error">${s.error}</p>` : nothing}
        </aim-sheet>`;
    }

    #accept = (e: Event) => {
        e.preventDefault();
        if (this.pasted.trim()) this.#code?.accept(this.pasted);
    };
}

registerDialog('invite', { surfaces: ['modal'], width: '380px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-invite-sheet .store=${store} .acc=${acc} .uri=${String(props.uri ?? '')}></aim-invite-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-invite-sheet': AimInviteSheet;
    }
}
