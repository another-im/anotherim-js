import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { pins } from '../../state/pins.js';
import { sharedPins } from '../../state/shared-pins.js';
import type { Store } from '../../state/store.js';
import { t } from '../../i18n/index.js';
import { stamp } from '../format.js';
import { icon } from '../icon.js';
import type { ChatEntry } from '../../protocol/model.js';
import { chatOf, mayUnpin, pinEntries, pinLine, pinnedLabel, unpinEntry, unpinLabel, type PinEntry } from '../pin-entries.js';
import { sharedStyles } from '../shared-styles.js';
import { registerDialog } from './registry.js';
import '../sheet.js';

/*
 * Every pinned message of a chat, from the strip's list button
 * (pinned-bar.ts): newest pinned first, each with its sender, one line of
 * its words and its time, and -- where both kinds are in the list -- whether
 * both sides (everyone, in a room) see it or only we do. A tap goes to the message and closes the
 * list; the cross, or a long press (a right click), unpins it where we may:
 * an own pin always, a shared one where we may pin for both or everyone.
 */
@customElement('aim-pinned-list')
export class AimPinnedList extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            ol {
                margin: 0;
                padding: 0;
                list-style: none;
                display: flex;
                flex-direction: column;
            }

            li {
                display: flex;
                align-items: center;
                gap: 8px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            li:last-child {
                border-bottom: none;
            }

            .go {
                flex: 1 1 auto;
                min-width: 0;
                display: grid;
                grid-template-columns: 1fr auto;
                column-gap: 10px;
                text-align: left;
                padding: 10px 0;
            }

            .who {
                font-weight: 600;
                font-size: var(--font-size-small);
                color: var(--text-primary);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .when {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .text {
                grid-column: 1 / span 2;
                color: var(--text-primary);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .kind {
                grid-column: 1 / span 2;
                display: inline-flex;
                align-items: center;
                gap: 4px;
                font-size: var(--font-size-small);
                color: var(--accent);
            }

            /* Pinned for both (everyone in a room): the pin filled, as on the row; the own pin an outline. */
            li[data-kind='shared'] .kind svg {
                fill: currentColor;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.#off = [pins(this.store).subscribe(() => this.requestUpdate()), sharedPins(this.store).subscribe(() => this.requestUpdate())];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    override render() {
        const store = this.store;
        const list = pinEntries(store, this.acc, this.jid);
        const chat = chatOf(store, this.acc, this.jid);
        const both = list.some((e) => e.kind === 'shared') && list.some((e) => e.kind === 'own');
        return html`<aim-sheet data-sheet="pinned-list" heading=${t('Pinned messages')}>
            ${list.length
                ? html`<ol>
                      ${list.map((e) => this.#row(e, chat, mayUnpin(store, this.acc, chat, e), both))}
                  </ol>`
                : html`<p class="dim">${t('No pinned messages')}</p>`}
        </aim-sheet>`;
    }

    #row(e: PinEntry, chat: ChatEntry | null, unpin: boolean, both: boolean) {
        const line = pinLine(this.store, this.acc, this.jid, e);
        const menu = (ev: MouseEvent) => {
            if (!unpin) return;
            ev.preventDefault();
            this.store.ui.menu({ x: ev.clientX, y: ev.clientY, items: [{ label: unpinLabel(e, chat, both), icon: 'close', run: () => void unpinEntry(this.store, this.acc, this.jid, e) }] });
        };
        return html`<li data-kind=${e.kind} data-key=${e.key} @contextmenu=${menu}>
            <button type="button" class="go" @click=${() => this.#go(e)}>
                ${both
                    ? html`<span class="kind">${icon('pushPin', 12)}${pinnedLabel(e, chat)}</span>`
                    : nothing}
                <span class="who">${line?.who ?? ''}</span>
                <span class="when">${stamp(Number(e.pin.timestamp) || 0)}</span>
                <span class="text">${line?.words ?? ''}</span>
            </button>
            ${unpin
                ? html`<button
                      type="button"
                      class="tool unpin"
                      title=${unpinLabel(e, chat, both)}
                      aria-label=${unpinLabel(e, chat, both)}
                      @click=${() => void unpinEntry(this.store, this.acc, this.jid, e)}
                  >
                      ${icon('close', 18)}
                  </button>`
                : nothing}
        </li>`;
    }

    #go(e: PinEntry) {
        this.store.history.gotoTimestamp(Number(e.pin.timestamp) || 0);
        this.store.ui.closeKind('pinned-list');
    }
}

registerDialog(
    'pinned-list',
    { surfaces: ['modal'] },
    (props, { store }) => html`<aim-pinned-list .store=${store} .acc=${String(props.acc ?? '')} .jid=${String(props.jid ?? '')}></aim-pinned-list>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-pinned-list': AimPinnedList;
    }
}
