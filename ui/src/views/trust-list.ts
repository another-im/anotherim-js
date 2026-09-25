import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { omemoDevices, settable, type OmemoDevices, type TrustChoice } from '../state/omemo.js';
import { sharedStyles } from './shared-styles.js';
import './fingerprint.js';

const OPTIONS: ReadonlyArray<{ value: TrustChoice; label: string }> = [
    { value: 'trusted', label: t('Trust') },
    { value: 'undecided', label: t('Undecided') },
    { value: 'untrusted', label: t("Don't trust") },
];

/**
 * OMEMO trust as one segmented control: `TrustPicker.qml`. Trust is
 * three-way, so a switch would have to lie about "undecided"; an empty
 * `trust` picks no segment, which is what "Set all" shows when the devices
 * disagree. The segments are one width, so pickers in a column line up.
 *
 * `pick` carries the new value; the control does not move on its own, since
 * the trust that comes back (`<TrustList>`) is what says where it is.
 */
@customElement('aim-trust-picker')
export class AimTrustPicker extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: inline-flex;
                max-width: 100%;
            }

            .track {
                display: flex;
                padding: 3px;
                border-radius: 17px;
                background: var(--field);
                border: var(--hairline-width) solid var(--hairline);
            }

            button {
                flex: 1 1 0;
                min-width: 0;
                display: block;
                padding: 5px 12px;
                border-radius: 14px;
                border: 1px solid transparent;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* Tinted by border and text rather than filled, so the label
               stays readable in every palette. */
            button[aria-checked='true'] {
                font-weight: 600;
                background: var(--surface);
            }

            button[aria-checked='true'][data-value='trusted'] {
                color: var(--positive);
                border-color: var(--positive);
            }

            button[aria-checked='true'][data-value='undecided'] {
                color: var(--warning);
                border-color: var(--warning);
            }

            button[aria-checked='true'][data-value='untrusted'] {
                color: var(--negative);
                border-color: var(--negative);
            }

            button:hover:not([aria-checked='true']) {
                color: var(--text-primary);
            }
        `,
    ];

    @property({ type: String }) trust = '';

    @property({ type: String }) label = t('Trust');

    override render() {
        return html`<div class="track" role="radiogroup" aria-label=${this.label}>
            ${OPTIONS.map(
                (o) => html`<button
                    type="button"
                    role="radio"
                    data-value=${o.value}
                    aria-checked=${this.trust === o.value ? 'true' : 'false'}
                    @click=${() => this.#pick(o.value)}
                >
                    ${o.label}
                </button>`,
            )}
        </div>`;
    }

    #pick(value: TrustChoice) {
        if (value === this.trust) return;
        this.dispatchEvent(new CustomEvent('pick', { detail: { trust: value }, bubbles: true, composed: true }));
    }
}

/**
 * A set of OMEMO devices and what we make of each: `TrustList.qml`, with the
 * controller `OmemoDevicesModel` behind it (`state/omemo.ts`). One
 * fingerprint and picker per device, each under the device's published
 * name (OMEMO 2's label, "Unnamed device" when it has none) and its id, and
 * "Set all" above them once there is more than one to set. The account's own
 * row is a name field with Rename: `omemo setDeviceLabel`. A compromised device -- its key changed under us --
 * says so and has no picker: the backend pins it.
 *
 * The interface other pages use: `.store`, `.acc` and `.jid` name the
 * subject; `own` says the subject is the account itself, and then this
 * device is left out of the list and shown on its own above it, with the
 * account's "Trust new devices automatically" switch, as the account page
 * has them.
 */
@customElement('aim-trust-list')
export class AimTrustList extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: grid;
                gap: 14px;
            }

            .device {
                display: grid;
                gap: 6px;
                justify-items: start;
            }

            .device aim-fingerprint {
                justify-self: stretch;
            }

            .set-all {
                display: grid;
                gap: 4px;
                justify-items: center;
                padding-bottom: 10px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .set-all span {
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--text-dim);
            }

            .name {
                display: flex;
                gap: 8px;
                align-items: baseline;
                min-width: 0;
                max-width: 100%;
            }

            .name .label {
                font-weight: 600;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .name .label.unnamed {
                font-weight: 400;
                color: var(--text-dim);
            }

            .name .id {
                flex: 0 0 auto;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            form.own-name {
                display: flex;
                gap: 8px;
                align-items: center;
            }

            form.own-name input {
                flex: 1 1 auto;
                min-width: 0;
            }

            .compromised {
                margin: 0;
                color: var(--negative);
                font-weight: 600;
                font-size: var(--font-size-small);
            }

            .note {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .own {
                display: grid;
                gap: 6px;
                padding-bottom: 12px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            label.check {
                display: flex;
                gap: 8px;
                align-items: flex-start;
                cursor: pointer;
            }

            label.check input {
                margin: 3px 0 0;
                flex: 0 0 auto;
            }

            h3 {
                margin: 0;
                font-size: var(--font-size-large);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    /** The subject is the account itself: this device apart, and the blind-trust switch. */
    @property({ type: Boolean }) own = false;

    @state() private rev = 0;

    #devices: OmemoDevices | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        // Back in the page after a move: listen again.
        if (!this.#off && this.#devices) this.#bind();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override willUpdate(changed: PropertyValues<this>) {
        if (!this.#devices || changed.has('store') || changed.has('acc') || changed.has('jid')) this.#bind();
    }

    #bind() {
        this.#off?.();
        this.#off = undefined;
        this.#devices = null;
        if (!this.store || !this.acc || !this.jid) return;
        this.#devices = omemoDevices(this.store, this.acc, this.jid);
        this.#off = this.#devices.subscribe(() => this.rev++);
    }

    override render() {
        const d = this.#devices;
        if (!d) return nothing;
        return html`
            ${this.own ? this.#own(d) : nothing}
            ${d.settableCount >= 2
                ? html`<div class="set-all">
                      <span>${t('Set all')}</span>
                      <aim-trust-picker
                          class="set-all-picker"
                          label=${t('Set all')}
                          .trust=${d.commonTrust}
                          @pick=${(e: CustomEvent<{ trust: TrustChoice }>) => d.setAllTrust(e.detail.trust)}
                      ></aim-trust-picker>
                  </div>`
                : nothing}
            ${d.rows.map(
                (row) => html`<div class="device" data-device=${row.device}>
                    <div class="name">
                        <span class="label ${row.label ? '' : 'unnamed'}">${row.label || t('Unnamed device')}</span>
                        <span class="id">#${row.device}</span>
                    </div>
                    <aim-fingerprint
                        .value=${row.fingerprint}
                        .note=${row.active ? '' : t('(inactive)')}
                        .ui=${this.store.ui}
                    ></aim-fingerprint>
                    ${settable(row)
                        ? html`<aim-trust-picker
                              .trust=${row.trust}
                              label=${t('Trust for device {device}', { device: row.device })}
                              @pick=${(e: CustomEvent<{ trust: TrustChoice }>) =>
                                  d.setTrust(row.device, e.detail.trust)}
                          ></aim-trust-picker>`
                        : html`<p class="compromised">${t('Compromised - key changed')}</p>`}
                </div>`,
            )}
            ${d.rows.length === 0
                ? html`<p class="note">${this.own ? t('No other devices yet.') : t('No keys seen for this contact yet.')}</p>`
                : nothing}
        `;
    }

    #own(d: OmemoDevices) {
        return html`<div class="own">
            ${d.ownFingerprint
                ? html`<form
                          class="own-name"
                          @submit=${(e: Event) => {
                              e.preventDefault();
                              const input = (e.currentTarget as HTMLFormElement).querySelector('input');
                              if (input && input.value.trim()) d.setOwnLabel(input.value);
                          }}
                      >
                          <input
                              class="own-label"
                              type="text"
                              aria-label=${t('Device name')}
                              placeholder=${t('Device name')}
                              .value=${d.ownLabel}
                          />
                          <span class="id">#${d.ownDevice}</span>
                          <button type="submit" class="rename">${t('Rename')}</button>
                      </form>
                      <aim-fingerprint
                          class="this-device"
                          .value=${d.ownFingerprint}
                          note=${t('this device')}
                          .ui=${this.store.ui}
                      ></aim-fingerprint>`
                : html`<p class="note">${t('This device gets its key once the account has connected.')}</p>`}
            <h3>${t('Other devices')}</h3>
            <label class="check">
                <input
                    type="checkbox"
                    class="blind-trust"
                    .checked=${d.blindTrust}
                    @change=${(e: Event) => d.setBlindTrust((e.target as HTMLInputElement).checked)}
                />
                <span>${t('Trust new devices automatically')}</span>
            </label>
            <p class="note">${t('Applies to this account. New keys are trusted until you decide otherwise.')}</p>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-trust-list': AimTrustList;
        'aim-trust-picker': AimTrustPicker;
    }
}
