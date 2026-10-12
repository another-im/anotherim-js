import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { omemoChats } from '../state/omemo-chat.js';
import { omemoRooms } from '../state/omemo-room.js';
import { omemoDevices, wantsReview } from '../state/omemo.js';
import { ownDevicesToReview } from '../state/own-review.js';
import { roomOf } from '../state/chat-actions.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';

/**
 * "Review encryption keys": a slim warning bar under the chat's header, as
 * anotherim-swift has it (ChatScreenSecurityStatusView, the `.review`
 * state; the user, 2026-10-10: "we should have the yellow warning bar like
 * in the Swift version -- 'you should review the keys'"). Shown while the
 * chat is encrypted and an active device of theirs waits for a decision,
 * is compromised, or claims a new key (`wantsReview`): for a 1:1 the
 * contact's trust list, for a room the room's (`trust_list` with the room's
 * JID: every member's devices). The whole bar opens the chat's Encryption
 * information window, where the keys are decided; it goes as soon as the
 * list says nothing is left (`<TrustList>`, read again on `<NewDevice>`
 * and `<TrustChanged>`).
 *
 * Our own devices are not counted, as Swift's ChatSecurityState does not
 * count them (it reads the chat's trust list alone): the window shows only
 * the chat's devices -- ours are "My OMEMO keys" in the account menu since
 * the user's 2026-10-05 ruling -- so a device of ours left undecided, which
 * with blind trust on is every other device of ours nobody has looked at
 * (the desktop seen from the phone, the phone from the desktop), kept the
 * bar up after every key the window offers had been decided (a user's report,
 * 2026-10-12: "the notice stays even after you complete the review fully
 * -- on both desktop and phone").
 *
 * Since a QR link verifies two own devices for each other (2026-10-12),
 * the own devices blind trust then stops covering -- undecided ones, which
 * no longer receive encrypted messages -- are counted again: the window
 * shows them now ("Your devices", `<aim-own-review>`), with Trust and Verify,
 * so the bar can be cleared there (`state/own-review.ts`).
 *
 * Draws nothing otherwise.
 */
@customElement('aim-key-review-bar')
export class AimKeyReviewBar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .bar {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                width: 100%;
                padding: 5px var(--gutter);
                border: 0;
                border-bottom: var(--hairline-width) solid color-mix(in srgb, var(--warning) 45%, var(--hairline));
                border-radius: 0;
                font: inherit;
                font-size: var(--font-size-small);
                color: var(--text-primary);
                background: color-mix(in srgb, var(--warning) 24%, var(--surface));
                cursor: pointer;
                text-align: start;
            }

            .bar:hover {
                background: color-mix(in srgb, var(--warning) 32%, var(--surface));
            }

            .bar:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: -2px;
            }

            /* The padlock with a warning triangle at its foot, Swift's
               lock.trianglebadge.exclamationmark. The triangle is the
               warning colour pulled toward the text, so it keeps its
               contrast on the tinted bar in either theme. */
            .glyph {
                position: relative;
                display: inline-flex;
                flex: none;
                padding-right: 5px;
            }

            .glyph .badge {
                position: absolute;
                right: -1px;
                bottom: -3px;
                display: inline-flex;
                color: color-mix(in srgb, var(--warning) 55%, var(--text-primary));
            }

            .glyph svg {
                flex: none;
            }

            .chevron {
                display: inline-flex;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The chat's JID: a contact's, or a room's. */
    @property({ type: String }) jid = '';

    @property({ type: Boolean }) room = false;

    #watched = '';
    #off: Array<() => void> = [];

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unwatch();
    }

    override connectedCallback() {
        super.connectedCallback();
        // Back in the tree after a move: watch again on the next update.
        if (this.#watched === '' && this.hasUpdated) this.requestUpdate();
    }

    override willUpdate(_changed: PropertyValues<this>) {
        const subject = this.#subject();
        const key = this.store && this.acc && subject ? `${this.acc}\n${subject}\n${this.room}` : '';
        if (key === this.#watched) return;
        this.#unwatch();
        this.#watched = key;
        if (!key) return;
        const bump = () => this.requestUpdate();
        this.#off = [
            omemoChats(this.store).subscribe(bump),
            omemoRooms(this.store).subscribe(bump),
            omemoDevices(this.store, this.acc, subject).subscribe(bump),
            omemoDevices(this.store, this.acc, this.acc).subscribe(bump),
        ];
    }

    #unwatch() {
        for (const fn of this.#off) fn();
        this.#off = [];
        this.#watched = '';
    }

    #subject(): string {
        return this.room ? roomOf(this.jid) : this.jid;
    }

    /** Whether the bar is due: the chat encrypted and a key of theirs to look at. */
    get due(): boolean {
        const store = this.store;
        const subject = this.#subject();
        if (!store || !this.acc || !subject) return false;
        const on = this.room ? omemoRooms(store).get(this.acc, subject).enabled : omemoChats(store).get(this.acc, subject).enabled;
        if (!on) return false;
        return wantsReview(omemoDevices(store, this.acc, subject).rows) || ownDevicesToReview(omemoDevices(store, this.acc, this.acc)).length > 0;
    }

    #open() {
        const subject = this.#subject();
        if (this.room) this.store.ui.open('encryption-info', { acc: this.acc, jid: subject, room: true });
        else this.store.ui.open('encryption-info', { acc: this.acc, jid: subject });
    }

    override render() {
        if (!this.due) return nothing;
        return html`<button type="button" class="bar" @click=${() => this.#open()}>
            <span class="glyph" aria-hidden="true">${icon('lock', 16)}<span class="badge">${icon('triangleAlert', 11)}</span></span>
            <span class="text">${t('Review encryption keys')}</span>
            <span class="chevron" aria-hidden="true">${icon('chevronRight', 14)}</span>
        </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-key-review-bar': AimKeyReviewBar;
    }
}
