import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { ChatEntry, Message } from '../protocol/model.js';
import { pins } from '../state/pins.js';
import { sharedPins } from '../state/shared-pins.js';
import { keyOf } from '../protocol/message-key.js';
import { chatOf, mayUnpin, pinEntries, pinLine, pinnedLabel, sharedWord, unpinEntry, unpinLabel, type PinEntry } from './pin-entries.js';
import { t } from '../i18n/index.js';
import { contribute } from './menus.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import './sheets/pinned-list.js';

/**
 * The pinned messages of the open chat, as one strip under its header (the
 * user, 2026-10-05: "Implement 'pinned messages'"; 0.9: "Pin for
 * everyone"): the newest pin's sender and one line of its words with
 * "Pinned message" over them -- "Pinned message 2 of 3" when there are more
 * -- a tap going to it and, on the next tap, to the one pinned before, a
 * list button opening every pin (sheets/pinned-list.ts) and a cross that
 * unpins the one shown where we may. Both kinds share the strip, newest
 * pinned first: the chat's shared pins (state/shared-pins.ts, everyone in
 * the chat sees them) and the account's own (state/pins.ts, the peer sees
 * nothing), which read "Pinned for me" where the chat has shared pins or
 * lets us make them; a message pinned both ways is listed once, as shared.
 * A pin of a message this device has not fetched yet is neither shown nor
 * counted. The words come from the row the chat has loaded, else from the
 * row pins.ts reads from the store and keeps.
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

            /* A pin for both sides (or everyone in a room) is filled, as on its row; the own one an outline. */
            .go[data-kind='shared'] .glyph svg {
                fill: currentColor;
            }

            .go .label {
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--accent);
            }

            .go .line {
                display: flex;
                gap: 4px;
                min-width: 0;
                font-size: var(--font-size-small);
                white-space: nowrap;
            }

            .go .who {
                flex: none;
                max-width: 40%;
                overflow: hidden;
                text-overflow: ellipsis;
                font-weight: 600;
                color: var(--text-primary);
            }

            .go .who::after {
                content: ':';
            }

            .go .text {
                min-width: 0;
                color: var(--text-dim);
                overflow: hidden;
                text-overflow: ellipsis;
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    /** The chat's row, for whether we may pin for everyone here; looked up by `jid` when not given. */
    @property({ attribute: false }) chat: ChatEntry | null = null;
    /** The rows the chat has loaded, for the shown pin's words (else pins.ts reads and keeps the row). */
    @property({ attribute: false }) messages: readonly Message[] = [];

    /** Which pin is shown: 0 the newest, 1 the one pinned before it, ... */
    @state() private at = 0;

    #off: Array<() => void> = [];

    #listen() {
        for (const off of this.#off) off();
        const store = this.store;
        this.#off = store ? [pins(store).subscribe(() => this.requestUpdate()), sharedPins(store).subscribe(() => this.requestUpdate())] : [];
    }

    override connectedCallback() {
        super.connectedCallback();
        this.#listen();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store') && this.isConnected) this.#listen();
        if (changed.has('jid')) this.at = 0;
    }

    override render() {
        const store = this.store;
        if (!store || !this.acc || !this.jid) return nothing;
        const chat = this.chat ?? chatOf(store, this.acc, this.jid);
        const shown = pinEntries(store, this.acc, this.jid);
        if (!shown.length) return nothing;
        const at = this.at % shown.length;
        const entry = shown[at]!;
        const line = pinLine(store, this.acc, this.jid, entry, this.messages);
        const forMe = entry.kind === 'own' && mixed(store, this.acc, chat, shown);
        const label =
            shown.length > 1
                ? forMe
                    ? t('Pinned for me {n} of {count}', { n: at + 1, count: shown.length })
                    : t('Pinned message {n} of {count}', { n: at + 1, count: shown.length })
                : forMe
                  ? t('Pinned for me')
                  : t('Pinned message');
        const unpin = mayUnpin(store, this.acc, chat, entry);
        const both = mixed(store, this.acc, chat, shown);
        return html`<div class="bar" role="region" aria-label=${t('Pinned messages')}>
            <button
                type="button"
                class="go"
                data-kind=${entry.kind}
                title=${both ? pinnedLabel(entry, chat) : t('Go to the pinned message')}
                @click=${() => this.#go(entry.pin.timestamp, shown.length)}
            >
                <span class="glyph">${icon('pushPin', 16)}</span>
                <span class="label">${label}</span>
                <span class="line">${line?.who ? html`<span class="who">${line.who}</span>` : nothing}<span class="text">${line?.words ?? ''}</span></span>
            </button>
            ${shown.length > 1
                ? html`<button
                      type="button"
                      class="tool list"
                      title=${t('All pinned messages')}
                      aria-label=${t('All pinned messages')}
                      @click=${() => store.ui.open('pinned-list', { acc: this.acc, jid: this.jid })}
                  >
                      ${icon('list', 18)}
                  </button>`
                : nothing}
            ${unpin
                ? html`<button
                      type="button"
                      class="tool unpin"
                      title=${unpinLabel(entry, chat, both)}
                      aria-label=${unpinLabel(entry, chat, both)}
                      @click=${() => void unpinEntry(store, this.acc, this.jid, entry)}
                  >
                      ${icon('close', 18)}
                  </button>`
                : nothing}
        </div>`;
    }

    /** To the pin shown, and the next tap to the one pinned before it. */
    #go(ts: number, count: number) {
        this.store?.history.gotoTimestamp(ts);
        this.at = (this.at + 1) % count;
    }
}

/** Whether own pins sit beside shared ones here: the chat has shared pins, or lets us make them. */
function mixed(store: Store, acc: string, chat: ChatEntry | null, shown: readonly PinEntry[]): boolean {
    return shown.some((e) => e.kind === 'shared') || sharedPins(store).canPin(acc, chat);
}

/*
 * Pin and Unpin in a message's menu; a retracted message has nothing to pin,
 * nor a logged call. Where we may pin for both sides (a 1:1 chat with a
 * mutual subscription: "Pin for both") or for everyone (a room we moderate:
 * "Pin for everyone"), that comes first and the own pin reads "Pin for me"
 * beside it; elsewhere it stays "Pin". A message may be pinned both ways,
 * and each entry acts on its own kind.
 */
contribute('message', 160, ({ acc, chat, message: m }, store) => {
    if (m.retracted || !keyOf(m) || m.content?.type === 'call') return [];
    const p = pins(store);
    const sp = sharedPins(store);
    const k = keyOf(m);
    const on = p.isPinned(acc, chat.jid, k);
    const shared = sp.canPin(acc, chat);
    const sharedOn = shared && sp.isPinned(acc, chat.jid, k);
    const fail = (pinning: boolean) => () => store.ui.toast(pinning ? t('The message could not be pinned.') : t('The message could not be unpinned.'));
    return [
        shared && {
            label: sharedWord(chat) === 'everyone' ? (sharedOn ? t('Unpin for everyone') : t('Pin for everyone')) : sharedOn ? t('Unpin for both') : t('Pin for both'),
            icon: 'pushPin' as const,
            run: () => void (sharedOn ? sp.unpin(acc, chat.jid, k) : sp.pin(acc, chat.jid, k)).catch(fail(!sharedOn)),
        },
        {
            label: on ? (shared ? t('Unpin for me') : t('Unpin')) : shared ? t('Pin for me') : t('Pin'),
            icon: 'pushPin' as const,
            run: () => void (on ? p.unpin(acc, chat.jid, k) : p.pin(acc, chat.jid, k)).catch(fail(!on)),
        },
    ];
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-pinned-bar': AimPinnedBar;
    }
}
