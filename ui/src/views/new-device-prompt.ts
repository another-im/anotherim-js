import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import { onStoreOpen, type Store } from '../state/store.js';
import { newDevicePrompts, type NewDevice, type NewDevicePrompts } from '../state/omemo-prompt.js';
import { profileNames } from '../state/omemo.js';
import { shortJid } from './format.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import './fingerprint.js';
import './sheet.js';
import { registerDialogMeta } from '../state/dialogs.js';
import { personNameOf } from '../state/person-name.js';

/*
 * The new-device question is drawn by the shell, not the overlays; a dialog
 * all the same, and a popup always (design §1c).
 */
registerDialogMeta('new-device', { surfaces: ['modal'] });

// The queue listens from the start, so a <NewDevice> told before the sheet
// is drawn is not lost.
onStoreOpen((store) => void newDevicePrompts(store));

/**
 * The question a new OMEMO device asks (`state/omemo-prompt.ts`): whose
 * device it is -- a contact's ("New device for Pavel") or one of our own
 * ("A new device signed in to your account") --, its key in the groups the
 * Encryption information and Verify keys pages show keys in, the versions it
 * speaks, and three answers: Trust (the user compared the key), Blind trust
 * (trusted without that) and Decline. A device of our own has two: Verify
 * (the verify window, device-verify.ts: our own devices are trusted
 * through it alone) and Decline. Closing the sheet puts the question
 * away until the next start. One device at a time, the next one after.
 */
@customElement('aim-new-device-prompt')
export class AimNewDevicePrompt extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            p {
                margin: 0 0 12px;
            }

            .device {
                display: flex;
                gap: 10px;
                align-items: baseline;
                margin: 0 0 8px;
            }

            .device .id {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .versions {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                margin: 8px 0 12px;
            }

            .versions span {
                padding: 1px 8px;
                border-radius: var(--radius-card);
                border: var(--hairline-width) solid var(--hairline);
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .note {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .glyph {
                color: var(--warning);
                vertical-align: middle;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #prompts: NewDevicePrompts | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#prompts = newDevicePrompts(this.store);
        this.#off = this.#prompts.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    /** The contact as the chat list or the roster names them. */
    #name(d: NewDevice): string {
        return personNameOf(this.store, d.acc, d.jid) || shortJid(d.jid);
    }

    override render() {
        void this.rev;
        const p = this.#prompts;
        const d = p?.pending;
        if (!p || !d) return nothing;
        const heading = d.own ? t('A new device signed in to your account') : t('New device for {name}', { name: this.#name(d) });
        const versions = profileNames(d.profiles);
        const more = p.waiting - 1;
        return html`<aim-sheet data-sheet="new-device" heading=${heading} @close=${() => p.later()}>
            <p class="lead">
                <span class="glyph">${icon('shieldQuestion', 20)}</span>
                ${d.own
                    ? t('If this was not you, decline it: someone else may have signed in to {jid}.', { jid: d.acc })
                    : t('{jid} has a new device. Compare its key with what it shows before you trust it.', {
                          jid: d.jid,
                      })}
            </p>
            <div class="device">
                <strong>${t('Device')}</strong>
                <span class="id">#${d.device}</span>
            </div>
            <aim-fingerprint .value=${d.fingerprint} .ui=${this.store.ui}></aim-fingerprint>
            ${versions.length
                ? html`<div class="versions" aria-label=${t('Encryption versions')}>
                      ${versions.map((v) => html`<span class="version">${v}</span>`)}
                  </div>`
                : nothing}
            ${d.own ? nothing : html`<p class="note">${t('Blind trust encrypts to the device without marking its key as verified.')}</p>`}
            ${more > 0 ? html`<p class="note more">${tn('{n} more device waiting', '{n} more devices waiting', more)}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--danger decline" @click=${() => p.decline()}>
                ${t('Decline')}
            </button>
            ${d.own
                ? html`<button slot="actions" type="button" class="btn verify" @click=${() => p.verify()}>${t('Verify')}</button>`
                : html`<button slot="actions" type="button" class="btn btn--quiet blind" @click=${() => p.blindTrust()}>
                          ${t('Blind trust')}
                      </button>
                      <button slot="actions" type="button" class="btn trust" @click=${() => p.trust()}>${t('Trust')}</button>`}
        </aim-sheet>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-new-device-prompt': AimNewDevicePrompt;
    }
}
