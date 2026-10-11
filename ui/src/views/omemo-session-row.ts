import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { Message, OmemoSession } from '../protocol/model.js';
import { omemoSession } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';

/**
 * libtacky's notice that an OMEMO 0.3 session began with a device (content
 * `omemo_session`, libtacky beta4), as one line in the history.
 *
 * Under the mode "Prefer OMEMO 2" a device reached in OMEMO 0.3 -- one that
 * could speak OMEMO 2 but is written to in 0.3, or a new 0.3-only device --
 * is worth noticing, so libtacky writes a row when such a session starts,
 * once per session and per device (a room gets one per member device). It
 * is a fact about the chat, not something said: drawn as the unreadable
 * run's pill is, centred and muted with a lock, and a tap opens the chat's
 * Encryption information, where the device and its version are listed.
 * The words are ours, built from the fields, not libtacky's English `body`.
 */
@customElement('aim-omemo-session-row')
export class AimOmemoSessionRow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                justify-content: center;
                padding: 4px var(--gutter);
            }

            .pill {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                max-width: 100%;
                padding: 3px 12px;
                border: var(--hairline-width, 1px) dashed var(--hairline);
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-tiny);
                text-align: center;
                cursor: pointer;
                /* As the day heading: no blur, a hairline under it. */
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
            }

            .pill:hover,
            .pill:focus-visible {
                color: var(--text-primary);
            }

            .pill .icon {
                flex: none;
                opacity: 0.8;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;
    @property({ attribute: false }) store: Store | null = null;
    @property() acc = '';
    /** The chat the row sits in, for its Encryption information. */
    @property() chat = '';
    @property({ type: Boolean }) room = false;
    /** What the device's owner is called here: the contact's or member's name, else the JID. */
    @property() name = '';

    override render() {
        const s = this.message ? omemoSession(this.message) : null;
        if (!s) return nothing;
        return html`<button class="pill" type="button" title=${t('Encryption information')} @click=${this.#explain}>
            ${icon('lock', 14)}
            <span class="what">${omemoSessionText(s, s.jid !== '' && s.jid === this.acc, this.name || s.jid)}</span>
        </button>`;
    }

    #explain = () => {
        if (this.room) this.store?.ui.open('encryption-info', { acc: this.acc, jid: this.chat.replace(/\?join$/, ''), room: true });
        else this.store?.ui.open('encryption-info', { acc: this.acc, jid: this.chat });
    };
}

/** The notice's line: whose device, and that it is on the older OMEMO 0.3. */
export function omemoSessionText(s: OmemoSession, own: boolean, name: string): string {
    if (own) return t('Your device {device} uses the older OMEMO 0.3', { device: s.device });
    return t("{name}'s device {device} uses the older OMEMO 0.3", { name, device: s.device });
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-omemo-session-row': AimOmemoSessionRow;
    }
}
