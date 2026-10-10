import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Occupant } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { MucRoom, type RoomState } from '../state/muc-room.js';
import { openPm } from '../state/muc-pm.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { affiliationLabel, roleLabel, showLabel, showTone } from './muc-details.js';
import './avatar.js';
import './sheet.js';

/**
 * One person in a room: what a tap on a sender's picture in the room's
 * timeline opens, and the header of a private message with them. The facts
 * are the occupant list's (`muc-details.ts`), in its words: the picture,
 * the nick, the real JID where the room gives it out, role, affiliation,
 * presence and the XEP-0421 occupant id where the room vouches for one.
 *
 * The row is found by occupant id when the message carried one -- the key
 * a nick change does not move -- and by nick otherwise. Someone who has
 * left is still the nick and the picture the message knows, and the page
 * says they are not here now; a private message to them is still offered,
 * since the room decides whether it reaches anyone. Never to oneself.
 */
@customElement('aim-muc-occupant')
export class AimMucOccupant extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }

            .top {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 6px;
                margin-bottom: 14px;
                --size: 112px;
            }

            .top .nick {
                font-size: var(--font-size-large);
                font-weight: 700;
                overflow-wrap: anywhere;
                text-align: center;
            }

            .chips {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 6px;
            }

            .fact {
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
            }

            .fact > span {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .fact > strong {
                display: block;
                font-weight: normal;
                overflow-wrap: anywhere;
            }

            .jidline {
                display: flex;
                align-items: center;
                gap: 4px;
                min-width: 0;
            }

            .jidline strong {
                flex: 1;
                min-width: 0;
                font-weight: normal;
                overflow-wrap: anywhere;
            }

            .copy {
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .copy:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .presence {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .presence .dot {
                flex: 0 0 auto;
                width: 10px;
                height: 10px;
                border-radius: 50%;
                box-sizing: border-box;
                background: var(--tone);
            }

            .presence .dot--hollow {
                background: transparent;
                border: 2px solid var(--tone);
            }

            .pm {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The room's chat JID, `?join` and all, or its bare JID. */
    @property({ type: String }) jid = '';

    /** Whom the page is about, as the message (or the PM) names them. */
    @property({ type: String }) nick = '';

    /** XEP-0421, from the message, when it carried one. */
    @property({ type: String }) occupantId = '';

    @state() private room!: RoomState;

    #muc: MucRoom | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#muc = new MucRoom(this.store, this.acc, this.jid);
        this.room = this.#muc.state;
        this.#muc.subscribe((s) => (this.room = s));
        this.#muc.refresh();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#muc?.dispose();
    }

    /** Their row in the room now: by occupant id where both have one, else by nick. */
    #occupant(): Occupant | undefined {
        const all = this.room.occupants;
        return (this.occupantId && all.find((o) => o.occupant_id === this.occupantId)) || all.find((o) => o.nick === this.nick);
    }

    override render() {
        const muc = this.#muc!;
        const r = this.room;
        const o = this.#occupant();
        const nick = o?.nick || this.nick;
        const self = !!r.myNick && nick === r.myNick;
        const affiliation = affiliationLabel(o?.affiliation);
        const occupantId = o?.occupant_id || this.occupantId;
        const real = o?.jid ?? '';
        return html`<aim-sheet heading=${t('Room member')}>
            <div class="top">
                <aim-avatar .acc=${this.acc} .jid=${muc.occupantJid(nick)} .nick=${nick} .name=${nick}></aim-avatar>
                <span class="nick">${nick}</span>
                ${o
                    ? html`<div class="chips">
                          <span class="chip role">${roleLabel(o.role)}</span>
                          ${affiliation ? html`<span class="chip affiliation">${affiliation}</span>` : nothing}
                          ${self ? html`<span class="chip">${t('You')}</span>` : nothing}
                      </div>`
                    : nothing}
            </div>

            <section class="card">
                ${o
                    ? html`<div class="fact">
                              <span>${t('Status')}</span>
                              <strong class="presence">
                                  <span class="dot ${o.show === 'xa' ? 'dot--hollow' : ''}" style="--tone:${showTone(o.show)}"></span>
                                  ${o.status ? `${showLabel(o.show)} · “${o.status}”` : showLabel(o.show)}
                              </strong>
                          </div>
                          ${real
                              ? html`<div class="fact">
                                    <span>${t('XMPP address')}</span>
                                    <div class="jidline">
                                        <strong class="real-jid">${real}</strong>
                                        <button class="copy" title=${t('Copy address')} @click=${() => this.store.ui.copy(real, t('Address copied'))}>
                                            ${icon('contentCopy', 15)}
                                        </button>
                                    </div>
                                </div>`
                              : nothing}`
                    : html`<p class="caption absent">${t('Not in the room now.')}</p>`}
                ${occupantId
                    ? html`<div class="fact">
                          <span>${t('Occupant id')}</span>
                          <strong class="occupant-id">${occupantId}</strong>
                      </div>`
                    : nothing}
            </section>

            ${self || !nick
                ? nothing
                : html`<button slot="actions" class="btn pm" @click=${() => this.#pm(nick)}>
                      ${icon('chatBubble', 18)}${t('Private message')}
                  </button>`}
        </aim-sheet>`;
    }

    /** Off to the private chat with them; this page goes, as the occupant list does. */
    #pm(nick: string) {
        this.store.ui.closeKind('muc-occupant');
        void openPm(this.store, this.acc, this.#muc!.room, nick);
    }
}

registerSheet('muc-occupant', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-muc-occupant
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .nick=${String(props.nick ?? '')}
        .occupantId=${String(props.occupantId ?? '')}
    ></aim-muc-occupant>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-muc-occupant': AimMucOccupant;
    }
}
