import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Muc3Channel, ChannelInfo } from '../state/muc3-channel.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { t } from '../i18n/index.js';
import { icon } from './icon.js';

/**
 * The owner's "Voice channel" switch (GROUPCALLS.md §2.4, §3.1) on the
 * channel details sheet: Text chat or Voice channel, sent as
 * `muc3 configSet {voice}` through the channel controller, which shows a
 * refusal as it shows every other one. Drawn only for an owner, and only
 * once the channel's info is known.
 *
 * A card with one labelled row and a switch, in the shape the preferences
 * page draws its own rows (`label.check`); this tree has no shared
 * settings-row module yet, so the row is here.
 */
@customElement('aim-voice-channel-row')
export class AimVoiceChannelRow extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: block;
            }

            .row {
                display: flex;
                align-items: center;
                gap: 10px;
            }

            .row svg {
                flex: 0 0 auto;
                color: var(--accent);
            }

            .row .two {
                flex: 1;
                min-width: 0;
            }

            label.check {
                display: flex;
                align-items: center;
                gap: 8px;
                flex: 0 0 auto;
                cursor: pointer;
            }

            label.check input {
                width: 18px;
                height: 18px;
                margin: 0;
                accent-color: var(--accent);
            }
        `,
    ];

    @property({ attribute: false }) channel: Muc3Channel | null = null;
    @property({ attribute: false }) info: ChannelInfo | null = null;

    override render() {
        const channel = this.channel;
        const info = this.info;
        if (!channel || !info || channel.standing?.affiliation !== 'owner') return nothing;
        const voice = info.voice === 'voice';
        return html`<section class="card voice-card">
            <h3>${t('Voice')}</h3>
            <div class="row">
                ${icon('volumeUp', 20)}
                <span class="two">
                    <span class="l1">${t('Voice channel')}</span>
                    <span class="l2">${voice ? t('Opening the channel shows who is in voice first; the text chat sits below.') : t('A text channel; voice, when someone starts it, shows as a banner.')}</span>
                </span>
                <label class="check">
                    <input
                        type="checkbox"
                        role="switch"
                        class="voice-switch"
                        aria-label=${t('Voice channel')}
                        .checked=${voice}
                        @change=${(e: Event) => channel.setVoice((e.target as HTMLInputElement).checked ? 'voice' : 'text')}
                    />
                    <span>${voice ? t('Voice channel') : t('Text chat')}</span>
                </label>
            </div>
        </section>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-voice-channel-row': AimVoiceChannelRow;
    }
}
