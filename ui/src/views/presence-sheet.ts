import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { presenceTone } from '../state/chat-actions.js';
import { ownPresence } from '../state/own-presence.js';
import { accountsState } from '../state/accounts.js';
import { showText, type Show } from '../state/peer-presence.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { presenceTones } from './chat-row-styles.js';
import './sheet.js';
import { errorText } from '../state/observable.js';
import { STATUS_EMOJI, splitStatus } from '../state/one-status.js';
import { groupKeys } from './settings-rows.js';

/**
 * The five a person can choose, in PresencePopover.qml's order, then
 * Offline: the account menu's Disconnect (the user, 2026-11-05: "we should
 * have possibility to set offline status").
 */
const SHOWS: readonly Show[] = ['available', 'chat', 'away', 'xa', 'dnd', 'offline'];

/**
 * Our own presence and our one status: `PresencePopover.qml`, what a tap
 * on the chat list header's own line opens. One of five shows, each with
 * its dot; then the status, an emoji from the row and a text, both
 * optional, which Set publishes as the account's one status (libtacky's
 * `status set`, our XEP-0107 mood mirrored into every device's presence
 * <status/>, state/own-presence.ts); Clear status takes it back at once.
 * Offline is the account disconnected (accounts.ts `disconnect`), the one
 * ticked while it is; any other show set then connects it first
 * (own-presence.ts `#shown`).
 */
@customElement('aim-presence-sheet')
export class AimPresenceSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        presenceTones,
        css`
            :host {
                display: contents;
            }

            .shows {
                display: flex;
                flex-direction: column;
                gap: 2px;
                margin: 0 0 12px;
            }

            .show {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 8px 10px;
                border: 0;
                border-radius: var(--radius-control);
                background: transparent;
                color: var(--text-primary);
                font: inherit;
                text-align: left;
                cursor: pointer;
            }

            .show:hover {
                background: var(--menu-hover);
            }

            .show[aria-checked='true'] {
                background: var(--selection);
            }

            .dot {
                width: 10px;
                height: 10px;
                border-radius: 50%;
                background: var(--text-dim);
                flex: none;
            }

            .show .check {
                margin-left: auto;
                color: var(--accent);
                visibility: hidden;
            }

            .show[aria-checked='true'] .check {
                visibility: visible;
            }

            .buttons {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
                margin: 12px 0 0;
            }

            .buttons .clear-status {
                margin-right: auto;
            }

            .status-row {
                display: flex;
                gap: 8px;
                align-items: stretch;
            }

            .status-row input {
                flex: 1;
                min-width: 0;
            }

            .picked {
                flex: none;
                width: 40px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: transparent;
                font-size: 20px;
                line-height: 1;
                color: var(--text-dim);
                cursor: pointer;
            }

            .emoji-grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(36px, 1fr));
                gap: 2px;
                margin: 8px 0 0;
            }

            .emoji {
                height: 36px;
                border: 0;
                border-radius: var(--radius-control);
                background: transparent;
                font-size: 20px;
                line-height: 1;
                cursor: pointer;
            }

            .emoji-grid + .caption {
                margin: 8px 0 0;
            }

            .emoji:hover {
                background: var(--menu-hover);
            }

            .emoji[aria-pressed='true'] {
                background: var(--selection);
                box-shadow: inset 0 0 0 2px var(--accent);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private show: Show = 'available';

    @state() private emoji = '';

    @state() private text = '';

    /** Whether we had a status when the sheet opened: Clear status is offered then. */
    @state() private had = false;

    @state() private busy = false;

    @state() private error = '';

    /** Set once the person has changed something: tacky's answer no longer reseeds the form. */
    #touched = false;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        // `presence own` may still be on its way when the sheet opens; the
        // form follows what comes back until the person starts editing.
        this.#seed();
        this.#off = ownPresence(this.store).subscribe(() => {
            if (!this.#touched) this.#seed();
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    /** Taken off the network by Disconnect (or Offline here) for this run; a disabled account reads so too. */
    get #disconnected(): boolean {
        const a = accountsState(this.store);
        return a.disconnected(this.acc) || (a.known(this.acc) && !a.enabled(this.acc));
    }

    #seed() {
        const me = ownPresence(this.store).of(this.acc);
        this.show = this.#disconnected ? 'offline' : me.show === 'offline' ? 'available' : me.show;
        const one = splitStatus(me.status);
        this.emoji = one.emoji;
        this.text = one.text;
        this.had = !!me.status;
    }

    override render() {
        return html`<aim-sheet data-sheet="presence" heading=${t('Your status')}>
            <form @submit=${this.#set}>
                <div class="shows" role="radiogroup" aria-label=${t('Presence')} @keydown=${groupKeys}>
                    ${SHOWS.map(
                        (s) => html`<button
                            type="button"
                            class="show"
                            role="radio"
                            data-show=${s}
                            aria-checked=${this.show === s ? 'true' : 'false'}
                            @click=${() => {
                                this.#touched = true;
                                this.show = s;
                            }}
                        >
                            <span class="dot dot--${presenceTone(s) || 'off'}"></span>
                            <span>${showText(s)}</span>
                            <span class="check" aria-hidden="true">✓</span>
                        </button>`,
                    )}
                </div>
                <div class="field">
                    <label class="top" for="presence-status">${t('Status')}</label>
                    <div class="status-row">
                        <button
                            type="button"
                            class="picked"
                            aria-label=${this.emoji ? t('Remove the emoji') : t('No emoji')}
                            title=${this.emoji ? t('Remove the emoji') : t('No emoji')}
                            @click=${() => this.#pick('')}
                        >
                            ${this.emoji || '🙂'}
                        </button>
                        <input
                            id="presence-status"
                            type="text"
                            maxlength="200"
                            autocomplete="off"
                            placeholder=${t('What you are up to (optional)')}
                            .value=${this.text}
                            @input=${(e: Event) => {
                                this.#touched = true;
                                this.text = (e.target as HTMLInputElement).value;
                            }}
                        />
                    </div>
                    <div class="emoji-grid" role="group" aria-label=${t('Status emoji')}>
                        ${STATUS_EMOJI.map(
                            (em) => html`<button
                                type="button"
                                class="emoji"
                                data-emoji=${em}
                                aria-pressed=${this.emoji === em ? 'true' : 'false'}
                                @click=${() => this.#pick(this.emoji === em ? '' : em)}
                            >
                                ${em}
                            </button>`,
                        )}
                    </div>
                    <p class="caption">${t('One status for all your devices. Every XMPP app shows it.')}</p>
                </div>
                ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
                <div class="buttons">
                    ${this.had && this.show !== 'offline'
                        ? html`<button class="btn btn--quiet clear-status" type="button" ?disabled=${this.busy} @click=${this.#clear}>${t('Clear status')}</button>`
                        : nothing}
                    <button class="btn btn--quiet cancel" type="button" @click=${this.#close}>${t('Cancel')}</button>
                    <button class="btn set" type="submit" ?disabled=${this.busy}>${t('Set')}</button>
                </div>
            </form>
        </aim-sheet>`;
    }

    #set = async (e: Event) => {
        e.preventDefault();
        if (this.busy) return;
        if (this.show === 'offline') {
            // Offline publishes nothing: the account goes down as Disconnect takes it, the status kept for the next connect.
            if (!this.#disconnected) accountsState(this.store).disconnect(this.acc);
            this.#close();
            return;
        }
        this.busy = true;
        this.error = '';
        try {
            await ownPresence(this.store).set(this.acc, this.show, this.text, this.emoji);
            this.#close();
        } catch (err) {
            this.error = errorText(err);
        } finally {
            this.busy = false;
        }
    };

    #pick(emoji: string) {
        this.#touched = true;
        this.emoji = emoji;
    }

    /** Clear status: no emoji, no text, sent at once with the show as it stands. */
    #clear = async () => {
        this.#touched = true;
        this.emoji = '';
        this.text = '';
        if (this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            await ownPresence(this.store).set(this.acc, this.show, '');
            this.#close();
        } catch (err) {
            this.error = errorText(err);
        } finally {
            this.busy = false;
        }
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerDialog('presence', { surfaces: ['modal'], width: '340px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-presence-sheet .store=${store} .acc=${acc}></aim-presence-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-presence-sheet': AimPresenceSheet;
    }
}
