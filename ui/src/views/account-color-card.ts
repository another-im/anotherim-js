import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { LABEL_MAX, accountColor, accountLabel, chosenAccountColor, chosenAccountLabel, setAccountColor, setAccountLabel } from '../state/account-color.js';
import { chatStyles } from '../state/chat-style.js';
import { profileStyles } from '../state/profile-styles.js';
import type { Store } from '../state/store.js';
import { WS_COLORS, WS_HUES } from '../state/workspaces.js';
import { icon } from './icon.js';
import { blockRow, card, fieldRow, noteRow, settingsStyles } from './settings-rows.js';
import { sharedStyles } from './shared-styles.js';

/**
 * An account's name and colour (state/account-color.ts), on the account's
 * page: the name the user calls it among their accounts (empty: its JID's
 * local part, the drawer's own name), then the colour, Auto (the profile
 * accent, else the XEP-0392 colour) or one of the workspace palette's.
 * Tells the user's accounts apart; never published.
 */
@customElement('aim-account-color')
export class AimAccountColor extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: block;
            }
            .colors {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }
            .colors button {
                display: grid;
                place-items: center;
                width: 28px;
                height: 28px;
                padding: 0;
                border-radius: 50%;
                border: 0;
                background: var(--c);
                color: #fff;
                cursor: pointer;
            }
            .colors button.auto {
                background: transparent;
                border: 2px dashed var(--c, var(--text-dim));
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
                font-weight: 700;
            }
            .colors button[aria-pressed='true'] {
                box-shadow:
                    0 0 0 2px var(--background),
                    0 0 0 4px var(--c, var(--text-dim));
            }
            .colors button.auto[aria-pressed='true'] {
                border-style: solid;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @state() private error = '';
    @state() private rev = 0;

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#off.push(chatStyles(this.store).subscribe(bump), profileStyles(this.store).subscribe(bump), this.store.colors.subscribe(bump));
        void chatStyles(this.store).refresh(this.acc);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    async #pick(hex: string) {
        this.error = await setAccountColor(this.store, this.acc, hex);
    }

    /** The name, saved when the field is left or Enter pressed; unchanged, nothing is sent. */
    async #name(e: Event) {
        const field = e.target as HTMLInputElement;
        const v = field.value.replace(/\s+/g, ' ').trim();
        if (v === chosenAccountLabel(this.store, this.acc)) return;
        this.error = await setAccountLabel(this.store, this.acc, v);
    }

    override render() {
        void this.rev;
        const chosen = chosenAccountColor(this.store, this.acc);
        const shown = accountColor(this.store, this.acc);
        return card({ title: t('Name and colour'), cls: 'account-color' }, [
            fieldRow({
                label: t('Name'),
                htmlFor: 'account-label',
                cls: 'account-label',
                control: html`<input
                    id="account-label"
                    type="text"
                    autocomplete="off"
                    maxlength=${LABEL_MAX}
                    placeholder=${accountLabel(null, this.acc)}
                    .value=${chosenAccountLabel(this.store, this.acc)}
                    @change=${(e: Event) => void this.#name(e)}
                    @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                />`,
            }),
            blockRow(
                html`<div class="colors" role="group" aria-label=${t('Colour')}>
                    <button
                        type="button"
                        class="auto"
                        data-color="auto"
                        title=${t('Auto')}
                        aria-label=${t('Auto')}
                        style=${shown && !chosen ? `--c:${shown}` : nothing}
                        aria-pressed=${chosen ? 'false' : 'true'}
                        @click=${() => void this.#pick('')}
                    >
                        A
                    </button>
                    ${WS_COLORS.map((c) => {
                        const hex = WS_HUES[c];
                        const on = chosen === hex;
                        return html`<button type="button" data-color=${c} aria-label=${c} style="--c:${hex}" aria-pressed=${on ? 'true' : 'false'} @click=${() => void this.#pick(hex)}>
                            ${on ? icon('check', 16) : nothing}
                        </button>`;
                    })}
                </div>`,
            ),
            noteRow(t('Tells your accounts apart. Only you see it.')),
            this.error ? noteRow(this.error, { cls: 'color-error', error: true }) : nothing,
        ]);
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-account-color': AimAccountColor;
    }
}
