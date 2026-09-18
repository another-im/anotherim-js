import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { hueOf, initial } from './format.js';
import { sharedStyles } from './shared-styles.js';

/**
 * A contact's picture, or a coloured initial when there is none. The real
 * image arrives later as a data URL from `avatar.data`, so the fallback is
 * what is drawn first and the swap must not move anything.
 */
@customElement('aim-avatar')
export class AimAvatar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: inline-flex;
                width: var(--size, var(--avatar));
                height: var(--size, var(--avatar));
                flex: 0 0 auto;
            }

            .shape {
                width: 100%;
                height: 100%;
                border-radius: 50%;
                display: grid;
                place-items: center;
                overflow: hidden;
                background: hsl(var(--hue) 45% 62%);
                color: #fff;
                font-weight: 600;
                user-select: none;
            }

            /* A room is square-ish, so a list of chats can be read at a glance. */
            .shape--room {
                border-radius: 25%;
            }

            img {
                width: 100%;
                height: 100%;
                object-fit: cover;
            }
        `,
    ];

    /** The JID the colour is derived from. */
    @property({ type: String }) jid = '';

    /** The display name the initial comes from. */
    @property({ type: String }) name = '';

    /** A data URL, once one has been fetched. */
    @property({ type: String }) src = '';

    @property({ type: Boolean }) room = false;

    override render() {
        const label = this.name || this.jid;
        return html`<div
            class="shape ${this.room ? 'shape--room' : ''}"
            style="--hue:${hueOf(this.jid || label)}"
            role="img"
            aria-label=${label}
        >
            ${this.src ? html`<img src=${this.src} alt="" />` : this.src === '' ? initial(label) : nothing}
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-avatar': AimAvatar;
    }
}
