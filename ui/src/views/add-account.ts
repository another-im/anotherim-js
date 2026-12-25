import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { sharedStyles } from './shared-styles.js';
import { holdLayer } from './modal-layer.js';
import { t } from '../i18n/index.js';
import { icon } from './icon.js';
import type { SignInStage } from './signin-card.js';
import './signin-card.js';
import { registerDialogMeta } from '../state/dialogs.js';

/*
 * The add-account sheet is drawn by the shell (app-shell.ts `sheet === 'account'`,
 * its sign-in flow tangled with the shell's events), not by the overlays; it
 * is a dialog all the same, and a popup always (design §1c).
 */
registerDialogMeta('add-account', { surfaces: ['modal'] });

/**
 * Adding an account after the first: the same sign-in flow the welcome
 * screen has (`<aim-signin-card>`, docs/building.md, the build knobs under "In containers"), as a sheet over the
 * shell. The card's menu gets a Back arrow that closes the sheet; every
 * process screen's Back returns to the menu, and so do Esc and the Android
 * back gesture, which close it from the menu (`back`, `state/shell.ts`
 * `onDismissLayer`); the ✕ in the corner closes it from any screen. A tap
 * on the scrim does not: a half-typed password
 * would go with it. The sheet closes by itself
 * when the account connected (`signed-in`) or a broker sign-in left for
 * the browser (`sso-started`: the broker hands back a JID and a password
 * and the sign-in wiring adds the account). `cancel-form` is what the shell
 * listens for, as it always has.
 */
@customElement('aim-add-account')
export class AimAddAccount extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                inset: 0;
                display: grid;
                place-items: center;
                padding: var(--gutter);
                box-sizing: border-box;
                background: var(--scrim);
                z-index: var(--z-account);
            }

            /* Of the window inside the gutter, not 100vw/vh (state/scale.ts). */
            .sheet {
                width: min(420px, 100%);
                max-height: 100%;
                overflow-y: auto;
                padding: var(--gutter);
                box-sizing: border-box;
                border-radius: var(--radius-sheet);
                background: var(--surface);
                box-shadow: var(--shadow-sheet);
                position: relative;
            }

            /* The way out from every screen of the flow, as a sheet's ✕: in
               the empty third column of the card's head (signin-card.ts). */
            .x {
                position: absolute;
                top: calc(var(--gutter) + 4px);
                right: calc(var(--gutter) + 4px);
                z-index: 1;
            }
        `,
    ];

    /** The store, for the sign-in, the broker and the sign-up. */
    @property({ attribute: false }) store: Store | null = null;
    /** The screen the sheet opens on: the menu, or straight into one of the ways in. */
    @property({ type: String }) stage: SignInStage = 'menu';
    /** The server a sign-up link named, for the form to start on; '' for the default. */
    @property({ type: String }) server = '';

    #release: ((focusBack?: boolean) => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.#release = holdLayer(this);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#release?.();
        this.#release = null;
    }

    override render() {
        return html`<div class="sheet" role="dialog" aria-modal="true" aria-label=${t('Add an account')}>
            <button type="button" class="x tool" title=${t('Close')} @click=${this.#close}>
                ${icon('close', 18)}<span class="sr-only">${t('Close')}</span>
            </button>
            <aim-signin-card
                closable
                .store=${this.store}
                .stage=${this.stage}
                .presetServer=${this.server}
                @back=${this.#close}
                @signed-in=${this.#close}
                @sso-started=${this.#close}
            ></aim-signin-card>
        </div>`;
    }

    /** A step back: the screen to the menu first (`<aim-signin-card>.back`); false on the menu. */
    back(): boolean {
        return this.renderRoot.querySelector('aim-signin-card')?.back() ?? false;
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('cancel-form', { bubbles: true, composed: true }));
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-add-account': AimAddAccount;
    }
}
