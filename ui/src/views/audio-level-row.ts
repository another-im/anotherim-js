import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { DeviceOption } from '../state/call-devices.js';
import { t } from '../i18n/index.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icon.js';

/**
 * One endpoint's controls -- mute, how loud, which device -- as
 * `AudioLevelRow.qml` draws them. Purely a view: it reports what was picked
 * (`mute-toggled`, `volume-picked`, `device-picked`) and re-reads the values
 * it is given, so the controller stays the only thing that knows the setting.
 *
 * The picker is a `<select>` rather than the Qt row's pop-up menu. That menu
 * exists because QtQuick's stock one followed the system palette; a select
 * reads the page's colours, is keyboard-reachable for free, and WebKitGTK
 * draws its list natively.
 *
 * `adjustable` and `pickable` drop the slider and the picker where the side
 * owning the media cannot honour them -- the browser's microphone has no
 * gain, WebKitGTK's speaker has no `setSinkId` -- rather than offering a
 * control that does nothing.
 */
@customElement('aim-audio-level-row')
export class AimAudioLevelRow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                min-width: 0;
            }

            .row {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
            }

            .mute {
                display: grid;
                place-items: center;
                width: 34px;
                height: 34px;
                border-radius: 50%;
                flex: 0 0 auto;
            }

            .mute:hover {
                background: var(--menu-hover);
            }

            .mute--off {
                color: var(--negative);
            }

            .glyph {
                display: grid;
                place-items: center;
                width: 34px;
                height: 34px;
                flex: 0 0 auto;
                color: var(--text-dim);
            }

            .label {
                flex: 0 0 auto;
                width: 84px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            input[type='range'] {
                flex: 1 1 84px;
                min-width: 60px;
                accent-color: var(--accent);
            }

            /* width: 0 so the flex basis, not the longest option, sizes it. */
            select {
                flex: 1 1 120px;
                width: 0;
                min-width: 0;
                max-width: 100%;
                padding: 6px 30px 6px 8px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font: inherit;
                font-size: var(--font-size-small);
            }

            /* Without a slider the picker takes the room it leaves. */
            .row--no-slider select {
                flex: 1 1 auto;
            }

            /* At phone width a device name needs a line of its own, under
               the label rather than squeezed beside the slider. */
            /* A narrow column (the call screen's settings panel): the same,
               at any window width, every picker on its own line. */
            :host([stacked]) .row {
                flex-wrap: wrap;
                row-gap: 4px;
            }

            :host([stacked]) .row select {
                flex: 1 1 100%;
                margin-left: 42px;
            }

            @media (max-width: 480px) {
                .row {
                    flex-wrap: wrap;
                    row-gap: 4px;
                }

                .row:not(.row--no-slider) select {
                    flex: 1 1 100%;
                    margin-left: 42px;
                }
            }
        `,
    ];

    @property() label = '';
    /** The endpoint's own glyph, and the one for it switched off. */
    @property() liveIcon: IconName = 'volumeUp';
    @property() mutedIcon: IconName = 'volumeOff';
    /** Real devices; "System default" is always the first entry. */
    @property({ attribute: false }) devices: DeviceOption[] = [];
    @property() deviceId = '';
    @property({ type: Number }) volume = 1;
    @property({ type: Boolean }) muted = false;
    /*
     * The three switches default on, so bind them as properties
     * (`.adjustable=${false}`): a `?adjustable` attribute binding that is
     * never set leaves the default standing.
     */
    /** Show the mute button; a camera row has none. */
    @property({ type: Boolean }) mutable = true;
    @property({ type: Boolean }) adjustable = true;
    @property({ type: Boolean }) pickable = true;
    /** Each picker on a line of its own, under the label, for a narrow column. */
    @property({ type: Boolean, reflect: true }) stacked = false;

    override render() {
        const slider = this.adjustable;
        return html`<div class="row ${slider ? '' : 'row--no-slider'}">
            ${this.mutable
                ? html`<button
                      class="mute ${this.muted ? 'mute--off' : ''}"
                      title=${this.muted ? t('Unmute {label}', { label: this.label }) : t('Mute {label}', { label: this.label })}
                      aria-pressed=${this.muted ? 'true' : 'false'}
                      @click=${() => this.#fire('mute-toggled', { muted: !this.muted })}
                  >
                      ${icon(this.muted ? this.mutedIcon : this.liveIcon)}<span class="sr-only"
                          >${this.muted ? t('Unmute {label}', { label: this.label }) : t('Mute {label}', { label: this.label })}</span
                      >
                  </button>`
                : html`<span class="glyph" aria-hidden="true">${icon(this.liveIcon)}</span>`}
            <span class="label">${this.label}</span>
            ${slider
                ? html`<input
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      aria-label=${t('{label} volume', { label: this.label })}
                      .value=${String(this.volume)}
                      @input=${(e: Event) =>
                          this.#fire('volume-picked', { volume: Number((e.target as HTMLInputElement).value) })}
                  />`
                : nothing}
            ${this.pickable ? this.#picker() : nothing}
        </div>`;
    }

    override updated() {
        // After the options exist: a `.value` on the select itself would be
        // committed before its children on the first render, and lost.
        const select = this.renderRoot.querySelector('select');
        if (select && select.value !== this.deviceId) select.value = this.deviceId;
    }

    #picker() {
        // A remembered id the list no longer has is still shown, as itself,
        // so the select does not silently claim "System default".
        const known = this.deviceId === '' || this.devices.some((d) => d.id === this.deviceId);
        return html`<select
            aria-label=${t('Choose {label}', { label: this.label })}
            @change=${(e: Event) => this.#fire('device-picked', { id: (e.target as HTMLSelectElement).value })}
        >
            <option value="" ?selected=${this.deviceId === ''}>${t('System default')}</option>
            ${this.devices.map((d) => html`<option value=${d.id} ?selected=${d.id === this.deviceId}>${d.name}</option>`)}
            ${known ? nothing : html`<option value=${this.deviceId} selected>${t('Unavailable device')}</option>`}
        </select>`;
    }

    #fire(name: string, detail: Record<string, unknown>) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-audio-level-row': AimAudioLevelRow;
    }
}
