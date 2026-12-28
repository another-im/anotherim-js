import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { isMailNotice, type ChatEntry, type Message } from '../protocol/model.js';
import type { MenuItem } from '../state/ui.js';
import { pins } from '../state/pins.js';
import { PinWithheld, sharedPins } from '../state/shared-pins.js';
import { refusedAs } from '../state/reason.js';
import { keyOf } from '../protocol/message-key.js';
import { chatOf, confirmSharedUnpin, mayUnpin, pinEntries, pinLine, pinnedLabel, sharedWord, unpinEntry, unpinLabel, type PinEntry } from './pin-entries.js';
import { t } from '../i18n/index.js';
import { contribute } from './menus.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import './sheets/pinned-list.js';

/**
 * The pinned messages of the open chat, as one strip under its header: a pin's sender and one line of its words with "Pinned
 * message" over them -- "Pinned message 2 of 3" when there are more,
 * counted newest message first. The pin shown follows the reader's place:
 * the newest pinned at or above the newest row on screen, the
 * newest of all at the end of the chat. A tap goes to it and the strip
 * shows the one before it, for the next tap, until the reader moves the
 * feed again. A list button opens every pin (sheets/pinned-list.ts), and a
 * cross unpins the one shown where we may, asking first, whatever kind of
 * pin it is (issue #174: without the question it unpinned too easily; the
 * user, 2026-11-30, wanted the cross back). Both kinds share the strip: the
 * chat's shared pins (state/shared-pins.ts, everyone in the chat sees them)
 * and the account's own (state/pins.ts, the peer sees nothing), which read
 * "Pinned for me" where the chat has shared pins or lets us make them; a
 * message pinned both ways is listed once, as shared. A pin of a message
 * this device has not fetched yet is neither shown nor counted. The words
 * come from the row the chat has loaded, else from the row pins.ts reads
 * from the store and keeps.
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

    /**
     * The pin last tapped, by its row key: the strip shows the one before
     * it until the reader moves the feed by hand (`follow`). '' for none:
     * the strip follows the reader's place.
     */
    #stepped = '';

    /**
     * Where the reader is in the feed: the stamp of the newest row
     * on screen, Infinity at the newest row of all (the chat view tells it,
     * `follow`). The strip shows the newest pin at or above it.
     */
    #place = Infinity;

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
        if (changed.has('jid')) {
            this.#stepped = '';
            this.#place = Infinity;
        }
    }

    /** When the pin was tapped (`performance.now()`). */
    #steppedAt = 0;

    /**
     * The reader's place in the feed, told by the chat view on every
     * scroll frame: the stamp of the newest row on screen, Infinity
     * at the newest row of all. `handAt` is when the reader last moved the
     * feed by their own hand -- a wheel, a finger, a key, the scrollbar, the
     * arrow to the newest: a place that moved after a hand since the tap
     * lets go of the tapped pin, so the strip follows again; the jump of
     * ours to the pin tapped keeps it. Draws only when the pin shown
     * changes: a frame's place is mostly the last one's pin.
     */
    follow(place: number, handAt = 0) {
        if (place === this.#place) return;
        const shown = this.#entries();
        const was = shown[this.#index(shown)]?.key;
        if (this.#stepped && handAt > this.#steppedAt) this.#stepped = '';
        this.#place = place;
        // Same pin: the new place kept without a redraw.
        if (shown[this.#index(shown)]?.key !== was) this.requestUpdate();
    }

    /** The strip's pins, newest message first (the feed's order, so the place picks one). */
    #entries(): PinEntry[] {
        const store = this.store;
        if (!store || !this.acc || !this.jid) return [];
        return byPlace(pinEntries(store, this.acc, this.jid));
    }

    /** The index of the pin shown among `shown`. */
    #index(shown: readonly PinEntry[]): number {
        if (!shown.length) return 0;
        if (this.#stepped) {
            const at = shown.findIndex((e) => e.key === this.#stepped);
            // The one before the pin tapped; past the oldest, the newest again.
            if (at >= 0) return (at + 1) % shown.length;
        }
        const at = shown.findIndex((e) => (Number(e.pin.timestamp) || 0) <= this.#place);
        // Above every pin: the oldest.
        return at >= 0 ? at : shown.length - 1;
    }

    override render() {
        const store = this.store;
        if (!store || !this.acc || !this.jid) return nothing;
        const chat = this.chat ?? chatOf(store, this.acc, this.jid);
        const shown = this.#entries();
        if (!shown.length) return nothing;
        const at = this.#index(shown);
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
        const both = mixed(store, this.acc, chat, shown);
        return html`<div class="bar" role="region" aria-label=${t('Pinned messages')}>
            <button
                type="button"
                class="go"
                data-kind=${entry.kind}
                title=${both ? pinnedLabel(entry, chat) : t('Go to the pinned message')}
                @click=${() => this.#go(entry)}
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
            ${mayUnpin(store, this.acc, chat, entry)
                ? html`<button
                      type="button"
                      class="tool unpin"
                      title=${unpinLabel(entry, chat, both)}
                      aria-label=${unpinLabel(entry, chat, both)}
                      @click=${() => void unpinEntry(store, this.acc, this.jid, entry, true)}
                  >
                      ${icon('close', 18)}
                  </button>`
                : nothing}
        </div>`;
    }

    /** To the pin shown; the strip then shows the one before it, for the next tap, until the reader moves the feed. */
    #go(entry: PinEntry) {
        this.store?.history.gotoTimestamp(entry.pin.timestamp);
        this.#stepped = entry.key;
        this.#steppedAt = performance.now();
        this.requestUpdate();
    }
}

/**
 * The pins in the feed's order, newest message first; at the same stamp
 * the order `pinEntries` gave (newest pinned first). Sorted stably.
 */
function byPlace(list: PinEntry[]): PinEntry[] {
    return list
        .map((e, i) => ({ e, i }))
        .sort((a, b) => (Number(b.e.pin.timestamp) || 0) - (Number(a.e.pin.timestamp) || 0) || a.i - b.i)
        .map(({ e }) => e);
}

/**
 * Whether own pins sit beside shared ones here: the chat has shared pins, or
 * lets us make them. Asks `canPin` first whatever the pins, so a room's role
 * is known by the time a pinned row's menu wants it (its one Unpin).
 */
function mixed(store: Store, acc: string, chat: ChatEntry | null, shown: readonly PinEntry[]): boolean {
    const may = sharedPins(store).canPin(acc, chat);
    return may || shown.some((e) => e.kind === 'shared');
}

/*
 * Pin and Unpin in a message's menu; a retracted message has nothing to pin,
 * nor a logged call. A message pinned in a way we may undo reads one
 * "Unpin", which takes away the pins it has that are ours to take: the own
 * one, and the shared one where we may pin for both / for everyone; pinned
 * both ways, both go (issue #175). A message not pinned (or pinned only by
 * the other side where we may not unpin it) keeps "Pin": where we may pin
 * for both sides (a 1:1 chat with a mutual subscription: "Pin for both") or
 * for everyone (a room we moderate: "Pin for everyone"), one "Pin…" opens
 * the choice in the menu's own place, "Pin for me" and the shared one;
 * Back draws the menu as it was.
 */
export function pinChoices(store: Store, acc: string, chat: ChatEntry, m: Message): MenuItem[] {
    const p = pins(store);
    const sp = sharedPins(store);
    const k = keyOf(m);
    const shared = sp.canPin(acc, chat);
    // The account's move into its sync store not done: said so, not a refusal (state/sync.ts).
    const fail = (err?: unknown) => store.ui.toast(err instanceof PinWithheld ? err.message : t('The message could not be pinned.'));
    const own: MenuItem = {
        label: shared ? t('Pin for me') : t('Pin'),
        icon: 'pushPin',
        run: () => void p.pin(acc, chat.jid, m).catch(fail),
    };
    if (!shared) return [own];
    return [
        own,
        {
            label: sharedWord(chat) === 'everyone' ? t('Pin for everyone') : t('Pin for both'),
            icon: 'pushPin',
            run: () =>
                void sp.pin(acc, chat.jid, k).catch((err: unknown) =>
                    refusedAs(err, { code: /^CHATS ENCRYPT$/, text: /not sent without encryption/ }) ? store.ui.toast(t('Not pinned: it could not be encrypted.')) : fail(err),
                ),
        },
    ];
}

/** The one "Unpin" for a message pinned in a way we may undo, else null. */
export function unpinChoice(store: Store, acc: string, chat: ChatEntry, m: Message): MenuItem | null {
    const p = pins(store);
    const sp = sharedPins(store);
    const k = keyOf(m);
    const own = p.isPinned(acc, chat.jid, k);
    const shared = sp.isPinned(acc, chat.jid, k) && sp.canPin(acc, chat);
    if (!own && !shared) return null;
    return {
        label: t('Unpin'),
        icon: 'pushPin',
        // A pin for both or for everyone is asked about first; one only ours goes at once.
        run: () =>
            void (async () => {
                if (shared && !(await confirmSharedUnpin(store, chat))) return;
                await Promise.all([own ? p.unpin(acc, chat.jid, k) : null, shared ? sp.unpin(acc, chat.jid, k) : null]);
            })().catch((err: unknown) => store.ui.toast(err instanceof PinWithheld ? err.message : t('The message could not be unpinned.'))),
    };
}

contribute('message', 160, ({ acc, chat, message: m }, store) => {
    if (m.retracted || !keyOf(m) || m.content?.type === 'call' || isMailNotice(m)) return [];
    const unpin = unpinChoice(store, acc, chat, m);
    if (unpin) return [unpin];
    const choices = pinChoices(store, acc, chat, m);
    if (choices.length === 1) return choices;
    return [
        {
            label: t('Pin…'),
            icon: 'pushPin',
            more: true,
            stay: true,
            run: () => {
                const menu = store.ui.state.menu;
                const at = menu ? { x: menu.x, y: menu.y } : { x: innerWidth / 2, y: innerHeight / 2 };
                const back: MenuItem[] = menu ? [{ label: t('Back'), back: true, run: () => store.ui.menu(menu) }] : [];
                store.ui.menu({ ...at, items: [...back, ...choices] });
            },
        },
    ];
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-pinned-bar': AimPinnedBar;
    }
}
