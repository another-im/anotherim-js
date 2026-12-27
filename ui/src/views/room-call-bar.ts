import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import { roomOf } from '../protocol/model.js';
import { groupCallGrid, gridKey } from '../state/group-call-grid.js';
import { clearMatrixChat, joinRoomCall, notEncryptedCallText, roomCalls } from '../state/group-calls.js';
import { matrixChats } from '../state/matrix.js';
import { onStoreOpen, type Store } from '../state/store.js';
import { chatBarStyles } from './chat-bar-styles.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';

/*
 * A group call held in a group chat we are in, announced by its
 * participants' room presences alone (XEP-0272 §3; Movim and Monocles send
 * no invite): a bar under the room's header, "Group call in progress",
 * how many are in it and Join (state/group-calls.ts `roomCalls`,
 * `joinRoomCall`). Nothing while no call is on, while we are in it (the
 * call's own screen and bar take over), or for a call the grid holds.
 * interop#88 bug 12. A Matrix room's call (MatrixRTC) stands here too; in a
 * room that is not encrypted the bar says so in Join's place.
 */

// Made when a store opens, so a room's call told before its chat is drawn is kept.
onStoreOpen((s) => void roomCalls(s));

@customElement('aim-room-call-bar')
export class AimRoomCallBar extends LitElement {
    static override styles = [
        sharedStyles,
        chatBarStyles,
        css`
            .bar {
                gap: 4px 8px;
                padding: 4px var(--gutter);
                flex-wrap: wrap;
            }

            .glyph {
                color: var(--accent);
            }

            .line {
                flex: 1;
                min-width: 8em;
                color: var(--text-primary);
                overflow-wrap: anywhere;
            }

            .count,
            .why {
                color: var(--text-dim);
            }

            .count {
                margin-inline-start: 6px;
            }
        `,
    ];
    @property({ attribute: false }) store!: Store;
    @property() acc = '';
    /** The room's chat JID or bare JID. */
    @property() jid = '';
    #offs: (() => void)[] = [];
    #joining = false;

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.requestUpdate();
        this.#offs = [roomCalls(this.store).subscribe(bump), groupCallGrid(this.store).subscribe(bump), matrixChats(this.store).subscribe(bump)];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#offs.splice(0)) off();
    }

    async #join(): Promise<void> {
        if (this.#joining) return;
        this.#joining = true;
        this.requestUpdate();
        try {
            await joinRoomCall(this.store, this.acc, roomOf(this.jid));
        } finally {
            this.#joining = false;
            this.requestUpdate();
        }
    }

    override render() {
        const room = roomOf(this.jid);
        const rc = roomCalls(this.store);
        if (!rc.joinable(this.acc, room)) return nothing;
        // A call the grid holds (we are joining it) has its own screen.
        if (groupCallGrid(this.store).call(gridKey(this.acc, room))) return nothing;
        const clear = clearMatrixChat(this.store, this.acc, room);
        const n = rc.call(this.acc, room)?.count ?? 0;
        return html`<div class="bar room-call" role="status">
            <span class="glyph">${icon('call', 16)}</span>
            <span class="line">${t('Group call in progress')}${n > 0 ? html`<span class="count">${tn('{n} person', '{n} people', n)}</span>` : nothing}</span>
            ${clear
                ? html`<span class="why">${notEncryptedCallText()}</span>`
                : html`<span class="buttons">
                      <button class="btn join" ?disabled=${this.#joining} @click=${() => void this.#join()}>${t('Join')}</button>
                  </span>`}
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-call-bar': AimRoomCallBar;
    }
}
