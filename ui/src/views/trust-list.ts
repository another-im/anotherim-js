import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { omemoDevices, settable, type OmemoDevices, type TrustChoice } from '../state/omemo.js';
import { lastSeen } from './format.js';
import { icon, type IconName } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import './fingerprint.js';

const OPTIONS: ReadonlyArray<{ value: TrustChoice; label: string; glyph: IconName }> = [
    { value: 'trusted', label: t('Trust'), glyph: 'check' },
    { value: 'undecided', label: t('Undecided'), glyph: 'questionMark' },
    { value: 'untrusted', label: t("Don't trust"), glyph: 'close' },
];

/** The shield a device wears for its trust: green, yellow, red, or the broken one. */
export function shieldFor(trust: string): IconName {
    switch (trust) {
        case 'trusted':
            return 'shieldCheck';
        case 'undecided':
            return 'shieldQuestion';
        case 'untrusted':
        case 'compromised':
            return 'shieldCross';
        default:
            return 'shield';
    }
}

/** The word under a device's name. */
export function trustWord(trust: string): string {
    switch (trust) {
        case 'trusted':
            return t('Trusted');
        case 'undecided':
            return t('Undecided');
        case 'untrusted':
            return t('Not trusted');
        case 'compromised':
            return t('Compromised - key changed');
        default:
            return '';
    }
}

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

            /* Three glyphs in one pill -- tick, question, cross -- rather
               than three words: the row beside it says the word. */
            .track {
                display: flex;
                padding: 2px;
                border-radius: var(--radius-card);
                background: var(--field);
                border: var(--hairline-width) solid var(--hairline);
            }

            button {
                display: grid;
                place-items: center;
                width: 30px;
                height: 24px;
                border-radius: var(--radius-control);
                border: 1px solid transparent;
                color: var(--text-dim);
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
                    title=${o.label}
                    aria-checked=${this.trust === o.value ? 'true' : 'false'}
                    @click=${() => this.#pick(o.value)}
                >
                    ${icon(o.glyph, 16)}<span class="sr-only">${o.label}</span>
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
 * row is a name field with Rename: `omemo set_device_label`. A compromised device -- its key changed under us --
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
                gap: 10px;
            }

            /* A device: its shield, its name across the row, its state with
               the controls at the right, and the key under them --
               Conversations' key list in the settings' row shape. The name
               has the whole width, so the controls never squeeze it to an
               ellipsis at phone width. */
            .device {
                display: grid;
                grid-template-columns: auto 1fr auto;
                grid-template-areas:
                    'shield name name'
                    'shield text picker'
                    'shield key key';
                column-gap: 10px;
                row-gap: 4px;
                align-items: center;
                padding: 8px 10px;
                border-radius: var(--radius-card);
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
            }

            .shield {
                grid-area: shield;
                align-self: start;
                display: grid;
                place-items: center;
                width: 28px;
                height: 28px;
                color: var(--text-dim);
            }

            .trust--trusted .shield {
                color: var(--positive);
            }

            .trust--undecided .shield {
                color: var(--warning);
            }

            .trust--untrusted .shield,
            .trust--compromised .shield {
                color: var(--negative);
            }

            .device.inactive {
                opacity: 0.7;
            }

            .text {
                grid-area: text;
                min-width: 0;
                display: grid;
                gap: 1px;
            }

            .state {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .trust--trusted .state {
                color: var(--positive);
            }


            .device aim-fingerprint {
                grid-area: key;
                --fingerprint-size: var(--font-size-small);
            }

            .seen {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            /* The row's controls at its end, on one line: the trust picker
               and, for one of our other devices, the bin -- a glyph, not a
               labelled button, so the row never wraps at phone width. */
            .controls {
                grid-area: picker;
                display: flex;
                align-items: center;
                gap: 4px;
                flex-wrap: nowrap;
                justify-self: end;
            }

            .device .remove {
                color: var(--negative);
            }

            .device .remove:hover,
            .device .remove:focus-visible {
                color: var(--negative);
            }

            .this-device-name {
                display: flex;
                gap: 8px;
                align-items: baseline;
                flex-wrap: wrap;
            }

            .this-device-name .mark {
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--accent-deep);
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
                grid-area: name;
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

            .state.compromised {
                color: var(--negative);
                font-weight: 600;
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

    /**
     * With `own`: this device's rename field and the account's blind-trust
     * switch (the account page's). Off, this device is shown by name, id and
     * key alone, marked as this one -- the Encryption information window's
     * "Your devices", where the account's settings do not belong.
     */
    @property({ type: Boolean, attribute: 'own-controls' }) ownControls = true;

    /** With `own`: each other device of ours gets Remove (`omemo wipe_own_device`, after a confirm). */
    @property({ type: Boolean }) removable = false;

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
            ${repeat(
                d.rows,
                (row) => row.device,
                (row) => html`<div class="device trust--${row.trust} ${row.active ? '' : 'inactive'}" data-device=${row.device}>
                    <span class="shield" title=${trustWord(row.trust)}>${icon(shieldFor(row.trust), 22)}</span>
                    <div class="name">
                        <span class="label ${row.label ? '' : 'unnamed'}">${row.label || t('Unnamed device')}</span>
                        <span class="id">#${row.device}</span>
                    </div>
                    <div class="text">
                        <span class="state ${row.trust === 'compromised' ? 'compromised' : ''}"
                            >${trustWord(row.trust)}${row.active ? '' : ` · ${t('inactive')}`}</span
                        >
                        <span class="seen">${lastSeen(row.lastActive)}</span>
                    </div>
                    <div class="controls">
                        ${settable(row)
                            ? html`<aim-trust-picker
                                  .trust=${row.trust}
                                  label=${t('Trust for device {device}', { device: row.device })}
                                  @pick=${(e: CustomEvent<{ trust: TrustChoice }>) =>
                                      d.setTrust(row.device, e.detail.trust)}
                              ></aim-trust-picker>`
                            : nothing}
                        ${this.own && this.removable
                            ? html`<button
                                  type="button"
                                  class="tool remove"
                                  title=${t('Remove device')}
                                  aria-label=${t('Remove device')}
                                  @click=${() => void this.#remove(d, row.device, row.label)}
                              >
                                  ${icon('trash', 18)}
                              </button>`
                            : nothing}
                    </div>
                    <aim-fingerprint
                        .value=${row.fingerprint}
                        .note=${row.active ? '' : t('(inactive)')}
                        .ui=${this.store.ui}
                    ></aim-fingerprint>
                </div>`,
            )}
            ${d.rows.length === 0
                ? html`<p class="note">${this.own ? t('No other devices yet.') : t('No keys seen for this contact yet.')}</p>`
                : nothing}
        `;
    }

    /** Remove one of our other devices, once the user has said so. */
    async #remove(d: OmemoDevices, device: number, label: string) {
        const ok = await this.store.ui.confirm({
            title: t('Remove this device?'),
            text: t(
                '{device} is taken off your device lists and its keys are deleted: it can no longer read new encrypted messages. If it is still in use, it adds itself back the next time it connects.',
                { device: label || `#${device}` },
            ),
            confirm: t('Remove device'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        try {
            const done = await d.removeOwnDevice(device);
            if (!done) this.store.ui.toast(t('The device could not be removed.'));
        } catch {
            this.store.ui.toast(t('The device could not be removed.'));
        }
    }

    #own(d: OmemoDevices) {
        if (!this.ownControls) {
            return html`<div class="own">
                ${d.ownFingerprint
                    ? html`<div class="this-device-name">
                              <span class="label">${d.ownLabel}</span>
                              <span class="id">#${d.ownDevice}</span>
                              <span class="mark">${t('This device')}</span>
                          </div>
                          <aim-fingerprint
                              class="this-device"
                              .value=${d.ownFingerprint}
                              note=${t('this device')}
                              .ui=${this.store.ui}
                          ></aim-fingerprint>`
                    : html`<p class="note">${t('This device gets its key once the account has connected.')}</p>`}
                <h3>${t('Other devices')}</h3>
            </div>`;
        }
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
