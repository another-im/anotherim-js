import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { encodeAvatar } from '../../state/account-settings.js';
import { profileSetup, type ProfileSetup } from '../../state/profile-setup.js';
import { registerSheet } from '../sheets/registry.js';
import { sharedStyles } from '../shared-styles.js';
import { t } from '../../i18n/index.js';
import { formStyles } from '../form-styles.js';
import '../sheet.js';

/**
 * After a state sign-in: this is you. `ProfileSetupSheet.qml`. The name is
 * what the state said and is shown, editable; the picture is the broker's
 * when the deployment has one, else whatever is chosen here; and being listed
 * in the directory is a switch that starts off until the vCard says
 * otherwise. Nothing is published before Save, and the sheet closes itself
 * once every write has answered (`state/profile-setup.ts`).
 *
 * Sheet kind `profile-setup` `{acc}`, opened by the edition's sign-in hook
 * when `ProfileSetup.begin` offers it.
 */
@customElement('aim-profile-setup')
export class AimProfileSetup extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 400px;
            }

            .photo {
                display: grid;
                place-items: center;
                width: 112px;
                height: 112px;
                margin: 0 auto 8px;
                padding: 0;
                border-radius: 50%;
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow: hidden;
                cursor: pointer;
            }

            .photo img {
                display: block;
                width: 100%;
                height: 100%;
                object-fit: cover;
            }

            .photo-actions {
                display: flex;
                justify-content: center;
                gap: 12px;
                margin-bottom: 6px;
            }

            .centre {
                text-align: center;
            }

            .spacer {
                flex: 1;
            }

            .actions {
                display: flex;
                align-items: center;
                width: 100%;
                gap: 8px;
            }

            input[type='file'] {
                display: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** Close this sheet: Later, the close button, and a finished Save. */
    @property({ attribute: false }) done: () => void = () => undefined;

    @state() private rev = 0;

    #profile: ProfileSetup | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#profile = profileSetup(this.store);
        this.#off = this.#profile.subscribe(() => {
            this.rev++;
            if (this.#profile?.done) this.done();
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const p = this.#profile;
        if (!p) return nothing;
        return html`<aim-sheet heading=${t('This is you')}>
            <input type="file" accept="image/*" @change=${this.#picked} />
            <button type="button" class="photo" title=${t('Choose a picture')} @click=${this.#choose}>
                ${p.hasPhoto ? html`<img alt="" src=${p.photoSource} />` : html`<span>${t('No picture')}</span>`}
            </button>
            <div class="photo-actions">
                <button type="button" class="btn btn--quiet pick" @click=${this.#choose}>
                    ${p.hasPhoto ? t('Change picture') : t('Choose a picture')}
                </button>
                ${p.hasPhoto
                    ? html`<button type="button" class="btn btn--quiet drop" @click=${() => p.dropPhoto()}>
                          ${t('No picture')}
                      </button>`
                    : nothing}
            </div>
            ${p.photoOrigin === 'broker'
                ? html`<p class="caption centre broker">${t('Your document photo, from the identity documents register.')}</p>`
                : nothing}

            <label class="field">
                <span>${t('Name')}</span>
                <input
                    type="text"
                    class="name"
                    autocomplete="name"
                    .value=${p.displayName}
                    @input=${(e: Event) => (p.displayName = (e.target as HTMLInputElement).value)}
                />
            </label>
            <p class="caption">${t("As the state's sign-in stated it. Your contacts see this name.")}</p>

            <label class="tick">
                <input
                    type="checkbox"
                    class="listed"
                    .checked=${p.listed}
                    @change=${(e: Event) => (p.listed = (e.target as HTMLInputElement).checked)}
                />
                <span>${t('List me in the directory')}</span>
            </label>
            <p class="caption">
                ${t('Listed, anyone on this service can find you by name and see your picture. Unlisted, only people you accept can, and others need an invitation from you.')}
            </p>
            ${p.error ? html`<p class="error" role="alert">${p.error}</p>` : nothing}

            <div class="actions" slot="actions">
                <button type="button" class="btn btn--quiet later" ?disabled=${p.busy} @click=${() => this.done()}>
                    ${t('Later')}
                </button>
                <span class="spacer"></span>
                <button type="button" class="btn save" ?disabled=${p.busy} @click=${() => p.save()}>
                    ${p.busy ? t('Saving…') : t('Save')}
                </button>
            </div>
        </aim-sheet>`;
    }

    #choose() {
        this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')?.click();
    }

    async #picked(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        const p = this.#profile;
        if (!file || !p) return;
        try {
            p.pickPhoto(await encodeAvatar(file));
        } catch (err) {
            p.photoUnreadable(err instanceof Error ? err.message : '');
        }
    }
}

registerSheet('profile-setup', (props, { store, close }) => {
    return html`<aim-profile-setup .store=${store} .acc=${String(props.acc ?? '')} .done=${close}></aim-profile-setup>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-profile-setup': AimProfileSetup;
    }
}
