import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { roomHats } from '../../state/room-hats.js';
import { t } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { formStyles } from '../form-styles.js';
import { hatPills, hatStyles } from '../hats.js';
import { icon } from '../icon.js';
import { unwatchTints, watchTints } from '../tint.js';
import { registerDialog } from './registry.js';
import '../sheet.js';

/**
 * A room's hats, for its owners and admins (Fluux's RoomHatsModal, the
 * room menu's "Hats…"): the hats the room has, each with its wearers and a
 * way to destroy it, and "New hat…". A hat is put on or taken off from a
 * member's menu in the members pane, by their real JID.
 */
@customElement('aim-room-hats')
export class AimRoomHats extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        hatStyles,
        css`
            :host {
                display: contents;
            }

            .hat-row {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 40px;
                padding: 4px 0;
            }

            .hat-row .two {
                flex: 1;
            }

            .wearers {
                margin: 0 0 8px;
                padding: 0;
                list-style: none;
            }

            .wearers li {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 32px;
                padding-inline-start: 12px;
                color: var(--text-dim);
            }

            .wearers li span {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The room's bare JID. */
    @property({ type: String }) jid = '';

    #off: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const hats = roomHats(this.store);
        this.#off = hats.subscribe(() => this.requestUpdate());
        watchTints(this);
        void hats.refresh(this.acc, this.jid);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
        unwatchTints(this);
    }

    override render() {
        const hats = roomHats(this.store);
        const defined = hats.defined(this.acc, this.jid);
        const worn = hats.worn(this.acc, this.jid) ?? [];
        return html`<aim-sheet data-sheet="room-hats" heading=${t('Hats')}>
            ${defined === null
                ? html`<p class="caption">${t('Loading…')}</p>`
                : defined.length
                  ? html`<ul class="rows hats-list">
                        ${defined.map((h) => {
                            const wearers = worn.filter((w) => w.uri === h.uri);
                            return html`<li data-uri=${h.uri}>
                                <div class="hat-row">
                                    ${hatPills([h], 1)}
                                    <span class="two"></span>
                                    <button
                                        type="button"
                                        class="head-button destroy"
                                        title=${t('Destroy hat')}
                                        aria-label=${`${t('Destroy hat')}: ${h.title}`}
                                        @click=${() => void this.#destroy(h.uri, h.title)}
                                    >
                                        ${icon('trash', 18)}
                                    </button>
                                </div>
                                ${wearers.length
                                    ? html`<ul class="wearers">
                                          ${wearers.map(
                                              (w) => html`<li data-jid=${w.jid}>
                                                  <span>${w.jid}</span>
                                                  <button
                                                      type="button"
                                                      class="head-button unassign"
                                                      title=${t('Take off')}
                                                      aria-label=${`${t('Take off')}: ${h.title}, ${w.jid}`}
                                                      @click=${() => void hats.toggle(this.acc, this.jid, w.jid, h.uri, false)}
                                                  >
                                                      ${icon('close', 16)}
                                                  </button>
                                              </li>`,
                                          )}
                                      </ul>`
                                    : nothing}
                            </li>`;
                        })}
                    </ul>`
                  : html`<p class="caption">${t('No hats yet.')}</p>`}
            <button slot="actions" type="button" class="btn new-hat" @click=${() => void this.#create()}>${icon('add', 18)}${t('New hat…')}</button>
        </aim-sheet>`;
    }

    async #create() {
        const title = await this.store.ui.prompt({ title: t('New hat'), text: '', label: t('Name'), value: '', confirm: t('Create') });
        const v = title?.trim();
        if (v) await roomHats(this.store).create(this.acc, this.jid, v);
    }

    async #destroy(uri: string, title: string) {
        const ok = await this.store.ui.confirm({
            title: t('Destroy hat'),
            text: t('Take {hat} off everyone and destroy it?', { hat: title }),
            confirm: t('Destroy'),
            danger: true,
        });
        if (ok) await roomHats(this.store).destroy(this.acc, this.jid, uri);
    }
}

registerDialog('room-hats', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-room-hats .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-room-hats>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-hats': AimRoomHats;
    }
}
