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
import { STATUS_RECENTS, isEmoji, quickStatusEmoji, rememberStatusEmoji, splitStatus, statusRecents } from '../state/one-status.js';
import { rememberEmoji } from '../state/emoji-recents.js';
import { icon } from './icon.js';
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
 * its dot; then the status, an emoji and a text, both optional (the emoji
 * from the row: the one we have, the ones set last, then STATUS_EMOJI; or
 * any emoji from the full picker its last button opens, the composer's
 * and the reactions' own views/emoji-picker.ts; or one pasted at the head
 * of the text), which Set publishes as the account's one status (libtacky's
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
                /* Three full rows: 23 emoji and More emoji. */
                grid-template-columns: repeat(8, minmax(0, 1fr));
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

            .emoji.more {
                display: grid;
                place-items: center;
                color: var(--text-dim);
            }

            .picker-head {
                display: flex;
                margin: 8px 0 0;
            }

            aim-emoji-picker {
                /* Its tabs scroll; their width is not the sheet's. */
                contain: inline-size;
                width: 100%;
                box-sizing: border-box;
                height: min(320px, 50vh);
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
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

    /** The full emoji picker open in place of the row. */
    @state() private more = false;

    @state() private error = '';

    /** Set once the person has changed something: tacky's answer no longer reseeds the form. */
    #touched = false;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        // `presence own` may still be on its way when the sheet opens; the
        // form follows what comes back until the person starts editing.
        this.#seed();
        const offOwn = ownPresence(this.store).subscribe(() => {
            if (!this.#touched) this.#seed();
        });
        const offSettings = this.store.settings.subscribe((key) => key === STATUS_RECENTS && this.requestUpdate());
        this.#off = () => {
            offOwn();
            offSettings();
        };
        void this.store.settings.load([STATUS_RECENTS]).then(
            () => this.requestUpdate(),
            () => undefined,
        );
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
                    ${this.more ? this.#picker() : this.#row()}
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

    #row() {
        const row = quickStatusEmoji(statusRecents(this.store.settings), this.emoji);
        return html`<div class="emoji-grid" role="group" aria-label=${t('Status emoji')}>
            ${row.map(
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
            <button type="button" class="emoji more" title=${t('More emoji')} aria-label=${t('More emoji')} @click=${this.#openPicker}>${icon('add', 20)}</button>
        </div>`;
    }

    /** The composer's and the reactions' picker, loaded the first time it opens; a pick is the status emoji. */
    #picker() {
        return html`<div class="picker-head">
                <button type="button" class="btn btn--quiet back" @click=${() => (this.more = false)}>${t('Back')}</button>
            </div>
            <aim-emoji-picker
                .store=${this.store}
                .mine=${this.emoji ? [this.emoji] : []}
                @pick=${(e: CustomEvent<{ emoji: string }>) => {
                    e.stopPropagation();
                    const em = e.detail.emoji;
                    rememberEmoji(this.store.settings, em);
                    this.#pick(this.emoji === em ? '' : em);
                    this.more = false;
                }}
            ></aim-emoji-picker>`;
    }

    #openPicker = () => {
        void import('./emoji-picker.js');
        this.more = true;
    };

    #set = async (e: Event) => {
        e.preventDefault();
        if (this.busy) return;
        if (this.show === 'offline') {
            // Offline publishes nothing: the account goes down as Disconnect takes it, the status kept for the next connect.
            if (!this.#disconnected) accountsState(this.store).disconnect(this.acc);
            this.#close();
            return;
        }
        // An emoji pasted at the head of the text is the status emoji.
        const { emoji, text } = this.emoji ? { emoji: this.emoji, text: this.text } : splitStatus(this.text);
        this.busy = true;
        this.error = '';
        try {
            await ownPresence(this.store).set(this.acc, this.show, text, emoji);
            if (isEmoji(emoji)) rememberStatusEmoji(this.store.settings, emoji);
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
