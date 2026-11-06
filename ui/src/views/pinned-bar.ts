import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { Message } from '../protocol/model.js';
import { messageBody, retractedWords } from '../protocol/model.js';
import { pinKey, pins } from '../state/pins.js';
import { keyOf } from '../protocol/message-key.js';
import { t } from '../i18n/index.js';
import { contribute } from './menus.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';

/**
 * The pinned messages of the open chat, as a bar under its header (the
 * user, 2026-10-05: "Implement 'pinned messages'"): the newest pin's words
 * with "Pinned message" over them -- "Pinned message 2 of 3" when there are
 * more -- a tap going to it and, on the next tap, to the one pinned before,
 * and a cross that unpins the one shown. A pin made on another device for a
 * message this one has not fetched yet is neither shown nor counted. Pins are
 * this account's own (state/pins.ts): the peer sees nothing. The words come
 * from the row the chat has loaded, else from the row pins.ts reads from the
 * store and keeps.
 */
@customElement('aim-pinned-bar')
export class AimPinnedBar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            .bar {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 6px 8px 6px 14px;
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .go {
                flex: 1 1 auto;
                min-width: 0;
                display: grid;
                grid-template-columns: auto 1fr;
                column-gap: 10px;
                align-items: center;
                text-align: left;
                padding: 2px 0;
            }

            .go .glyph {
                grid-row: 1 / span 2;
                display: grid;
                place-items: center;
                color: var(--text-dim);
                border-left: 2px solid var(--accent);
                padding-left: 8px;
                height: 100%;
            }

            .go .label {
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--accent);
            }

            .go .text {
                font-size: var(--font-size-small);
                color: var(--text-dim);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    /** The rows the chat has loaded, for the shown pin's words (else pins.ts reads and keeps the row). */
    @property({ attribute: false }) messages: readonly Message[] = [];

    /** Which pin is shown: 0 the newest, 1 the one pinned before it, ... */
    @state() private at = 0;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        if (this.store) this.#off = pins(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store') && this.isConnected) {
            this.#off?.();
            this.#off = this.store ? pins(this.store).subscribe(() => this.requestUpdate()) : undefined;
        }
        if (changed.has('jid')) this.at = 0;
    }

    override render() {
        const store = this.store;
        if (!store || !this.acc || !this.jid) return nothing;
        // Newest pin first; those not stored here are neither shown nor counted.
        const shown = [...pins(store).list(this.acc, this.jid)].reverse().filter((p) => !!pinKey(p));
        if (!shown.length) return nothing;
        const at = this.at % shown.length;
        const pin = shown[at]!;
        // The row loaded in the chat, else the one kept from the store: a pin
        // beyond the window, or one the window let go after a jump, still
        // has its words. "Further up" only where the store has no row for
        // it; nothing while that is being read.
        const p = pins(store);
        const loaded = this.messages.find((m) => keyOf(m) === pinKey(pin));
        if (loaded) p.remember(this.acc, this.jid, loaded);
        const row = loaded ?? p.row(this.acc, this.jid, pin);
        // A tombstone has no body: the words its row shows, not "Attachment".
        const words =
            row === undefined ? '' : !row ? t('A message further up') : row.retracted ? retractedWords(row) : messageBody(row) || t('Attachment');
        const label = shown.length > 1 ? t('Pinned message {n} of {count}', { n: at + 1, count: shown.length }) : t('Pinned message');
        return html`<div class="bar" role="region" aria-label=${t('Pinned messages')}>
            <button type="button" class="go" title=${t('Go to the pinned message')} @click=${() => this.#go(pin.timestamp, shown.length)}>
                <span class="glyph">${icon('pushPin', 16)}</span>
                <span class="label">${label}</span>
                <span class="text">${words}</span>
            </button>
            <button
                type="button"
                class="tool unpin"
                title=${t('Unpin')}
                aria-label=${t('Unpin')}
                @click=${() => void pins(store).unpin(this.acc, this.jid, pinKey(pin))}
            >
                ${icon('close', 18)}
            </button>
        </div>`;
    }

    /** To the pin shown, and the next tap to the one pinned before it. */
    #go(ts: number, count: number) {
        this.store?.history.gotoTimestamp(ts);
        this.at = (this.at + 1) % count;
    }
}

/* Pin and Unpin in a message's menu; a retracted message has nothing to pin, nor a logged call. */
contribute('message', 160, ({ acc, chat, message: m }, store) => {
    if (m.retracted || !keyOf(m) || m.content?.type === 'call') return [];
    const p = pins(store);
    const k = keyOf(m);
    const on = p.isPinned(acc, chat.jid, k);
    return [
        {
            label: on ? t('Unpin') : t('Pin'),
            icon: 'pushPin',
            run: () =>
                void (on ? p.unpin(acc, chat.jid, k) : p.pin(acc, chat.jid, k)).catch(() =>
                    store.ui.toast(on ? t('The message could not be unpinned.') : t('The message could not be pinned.')),
                ),
        },
    ];
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-pinned-bar': AimPinnedBar;
    }
}
