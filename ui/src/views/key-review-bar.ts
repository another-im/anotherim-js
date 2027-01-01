import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { omemoChats } from '../state/omemo-chat.js';
import { omemoRooms } from '../state/omemo-room.js';
import { needsReview, omemoDevices, wantsReview } from '../state/omemo.js';
import { ownDevicesToReview } from '../state/own-review.js';
import { roomOf } from '../state/chat-actions.js';
import { mailChats } from '../state/chatmail.js';
import { openPgp } from '../state/openpgp.js';
import { keyList, type KeyList } from '../state/key-list.js';
import { matrixChats } from '../state/matrix.js';
import { liveDevices, type MatrixPerson } from '../protocol/megolm.js';
import { shield, shieldStyles } from './shield.js';
import { openEncryptionInfo } from './encryption-info.js';
import { sharedStyles } from './shared-styles.js';

/**
 * Keys to review: a card floating over the top of the feed, under the
 * chat's header, with the amber "!" shield of a key trusted without
 * checking (shield.ts), what waits in words ("2 new devices of hx26 to
 * review") and one action, Review (anotherim-swift's
 * ChatScreenSecurityStatusView, `.review` state, as a card that takes no
 * room rather than a strip). Shown while the
 * chat is encrypted and an active device of theirs waits for a decision,
 * is compromised, or claims a new key (`wantsReview`): for a 1:1 the
 * contact's trust list, for a room the room's (`trust_list` with the room's
 * JID: every member's devices). The whole bar opens the chat's Encryption
 * information window, where the keys are decided; it goes as soon as the
 * list says nothing is left (`<TrustList>`, read again on `<NewDevice>`
 * and `<TrustChanged>`).
 *
 * Our own devices that blind trust covers are not counted, as Swift's
 * ChatSecurityState does not count them: with blind trust on every other
 * device of ours nobody has looked at is undecided, and the bar would
 * never go. Once a QR link verifies two own devices for each other, the
 * own devices blind trust stops covering -- undecided ones, which no
 * longer receive encrypted messages -- are counted: the window shows them
 * ("Your devices", `<aim-own-review>`), with Verify, so the bar
 * can be cleared there (`state/own-review.ts`).
 *
 * A Matrix chat (state/matrix.ts) has Matrix's devices in place of the
 * OMEMO lists (matrix-e2ee-design.md §5): the card is up while one of its
 * members' devices claims a new key under its id (<KeyChanged>, blocked
 * until decided: "Bob's device changed its key"), a verified member has
 * a new one (<NewDevice>), or an unverified device of a verified member got
 * no room key (<KeyWithheld>: "1 unverified device of Bob can't read new
 * messages"), our own account's devices counted apart; also while
 * libtacky's `attention` counts devices this run was not told of. It goes
 * once a trust (Verified or Blocked) is picked for each in the Encryption
 * information window.
 *
 * A member whose whole identity changed since it was verified
 * (`MatrixMember.identity`) gets nothing at all, so that is said before all
 * else, in place of their devices: in a 1:1 with its two ways out, Verify
 * (the emoji) and Trust the new identity (asked again), in a room by name,
 * with Review.
 *
 * Draws nothing otherwise.
 */
@customElement('aim-key-review-bar')
export class AimKeyReviewBar extends LitElement {
    static override styles = [
        sharedStyles,
        shieldStyles,
        css`
            /*
             * A card that floats over the top of the feed rather than a strip
             * that pushes it down: the host is the feed's
             * first child, laid over it, so the card coming or going never
             * moves the messages under it or the chat's scroll. Only the
             * card itself takes a pointer.
             */
            :host {
                display: flex;
                min-width: 0;
                max-width: 100%;
            }

            :host([hidden]) {
                display: none;
            }

            .bar {
                pointer-events: auto;
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
                max-width: 100%;
                /* The system lines' shape: the day heading's pill. */
                padding: 3px 4px 3px 10px;
                border: 0;
                border-radius: var(--radius-control);
                font: inherit;
                font-size: var(--font-size-small);
                color: var(--text-primary);
                background: var(--surface);
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
                cursor: pointer;
                text-align: start;
                --shield-cut: var(--surface);
            }

            .bar:hover {
                background: var(--menu-hover);
                --shield-cut: var(--menu-hover);
            }

            .bar:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            /* A changed identity: its words whole, its two ways out beside them or, on a phone, under them. */
            .bar.identity {
                flex-wrap: wrap;
                justify-content: center;
                row-gap: 2px;
                cursor: default;
            }

            .bar.identity:hover {
                background: var(--surface);
                --shield-cut: var(--surface);
            }

            .identity .said {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
            }

            .identity .text,
            .whole .text {
                white-space: normal;
                overflow-wrap: anywhere;
            }

            .identity .ways {
                display: inline-flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 4px;
            }

            .identity button.go {
                border: 0;
                font: inherit;
                font-weight: 600;
                cursor: pointer;
            }

            .glyph {
                display: inline-flex;
                flex: none;
            }

            .text {
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* The one action, in words. */
            .go {
                flex: none;
                padding: 2px 8px;
                border-radius: calc(var(--radius-control) - 2px);
                font-weight: 600;
                color: var(--accent);
                background: color-mix(in srgb, var(--accent) 12%, transparent);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The chat's JID: a contact's, or a room's. */
    @property({ type: String }) jid = '';

    @property({ type: Boolean }) room = false;

    /** The chat's name as the header has it, for the words. */
    @property({ type: String }) name = '';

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
            matrixChats(this.store).subscribe(bump),
            mailChats(this.store).subscribe(bump),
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
        const mx = matrixChats(store);
        if (mx.isMatrix(this.acc, subject)) {
            return (mx.entry(this.acc, subject)?.encrypted ?? false) && (mx.changedMembers(this.acc, subject).length > 0 || mx.attention(this.acc, subject).length > 0 || mx.attentionCount(this.acc, subject) > 0);
        }
        const on = this.room ? omemoRooms(store).get(this.acc, subject).enabled : omemoChats(store).get(this.acc, subject).enabled;
        if (!on) return false;
        // A Delta Chat group: its members' OMEMO keys seal nothing there.
        if (this.room && mailChats(store).carries(this.acc, subject)) return false;
        const keys = this.#keys();
        return wantsReview(keys.rows) || this.#ours(keys) > 0;
    }

    /** What the chat's keys are now: OMEMO's, or an OpenPGP or Delta Chat contact's (state/key-list.ts); a room's are OMEMO's. */
    #keys(): KeyList {
        return this.room ? omemoDevices(this.store, this.acc, this.#subject()) : keyList(this.store, this.acc, this.#subject());
    }

    /** How many of our own wait for a word: OMEMO devices, or OpenPGP keys somebody put on the account's list. */
    #ours(keys: KeyList): number {
        return keys.sealed ? openPgp(this.store).toReview(this.acc).length : ownDevicesToReview(omemoDevices(this.store, this.acc, this.acc)).length;
    }

    #open() {
        const keys = this.#keys();
        // Ours alone: where they are decided, My keys.
        if (keys.sealed && !wantsReview(keys.rows)) return openEncryptionInfo(this.store, this.acc, this.acc, false);
        openEncryptionInfo(this.store, this.acc, this.#subject(), this.room);
    }

    /**
     * What waits, in words ("2 new devices of hx26 to review"): the chat's devices -- "new" while every one is
     * merely undecided, "keys" once one is compromised or claims a new key
     * -- and our own devices a QR link left undecided, each counted.
     */
    get words(): string {
        const store = this.store;
        const subject = this.#subject();
        if (!store || !subject) return '';
        const mx = matrixChats(store);
        if (mx.isMatrix(this.acc, subject)) return this.#matrixWords();
        const keys = this.#keys();
        const theirs = keys.rows.filter(needsReview);
        const ours = this.#ours(keys);
        const name = this.name || subject;
        const parts: string[] = [];
        if (theirs.length) {
            // An OpenPGP key is no device: "1 key of …".
            const fresh = !keys.sealed && theirs.every((d) => d.trust === 'undecided' && !d.newFingerprint);
            const n = theirs.length;
            if (this.room) {
                parts.push(
                    fresh
                        ? tn('{n} new device in {name} to review', '{n} new devices in {name} to review', n, { name })
                        : tn('{n} key in {name} to review', '{n} keys in {name} to review', n, { name }),
                );
            } else {
                parts.push(
                    fresh
                        ? tn('{n} new device of {name} to review', '{n} new devices of {name} to review', n, { name })
                        : tn('{n} key of {name} to review', '{n} keys of {name} to review', n, { name }),
                );
            }
        }
        if (ours && keys.sealed) parts.push(tn('{n} key of yours to review', '{n} keys of yours to review', ours));
        else if (ours) parts.push(tn('{n} device of yours to review', '{n} devices of yours to review', ours));
        return parts.join(' · ') || t('Review encryption keys');
    }

    /** A Matrix chat's devices to look at, in words. */
    #matrixWords(): string {
        const mx = matrixChats(this.store);
        const subject = this.#subject();
        const own = mx.ownMxid(this.acc);
        // A changed identity outweighs anything about that member's devices.
        const people = mx.changedMembers(this.acc, subject);
        const all = mx.attention(this.acc, subject).filter((a) => !people.some((m) => m.mxid === a.mxid));
        const items = all.filter((a) => !own || a.mxid !== own);
        const mine = all.length - items.length;
        const name = this.name || subject;
        const changed = items.filter((a) => a.kind === 'changed');
        const withheld = items.filter((a) => a.kind === 'withheld').length;
        const fresh = items.length - changed.length - withheld;
        const parts: string[] = [];
        if (people.length) parts.push(this.#identityWords(people));
        if (changed.length === 1) parts.push(t("{name}'s device changed its key", { name: this.room ? mx.memberName(this.acc, changed[0]!.mxid) : name }));
        else if (changed.length > 1) parts.push(this.room ? tn('{n} key in {name} to review', '{n} keys in {name} to review', changed.length, { name }) : tn('{n} key of {name} to review', '{n} keys of {name} to review', changed.length, { name }));
        if (withheld > 0) {
            parts.push(
                this.room
                    ? tn("{n} unverified device in {name} can't read new messages", "{n} unverified devices in {name} can't read new messages", withheld, { name })
                    : tn("{n} unverified device of {name} can't read new messages", "{n} unverified devices of {name} can't read new messages", withheld, { name }),
            );
        }
        if (fresh > 0) {
            parts.push(
                this.room
                    ? tn('{n} new device in {name} to review', '{n} new devices in {name} to review', fresh, { name })
                    : tn('{n} new device of {name} to review', '{n} new devices of {name} to review', fresh, { name }),
            );
        }
        if (mine > 0) parts.push(tn('{n} device of yours to review', '{n} devices of yours to review', mine));
        return parts.join(' · ') || t('Review encryption keys');
    }

    /** Whose identity changed: the contact as the header names them, a room's members by their own names. */
    #identityWords(people: readonly MatrixPerson[]): string {
        const mx = matrixChats(this.store);
        const names = people.map((m) => (this.room ? '' : this.name) || mx.memberName(this.acc, m.mxid));
        if (names.length > 1) return t('Identity changed: {names}', { names: names.join(', ') });
        const name = names[0]!;
        return mx.atGateway(this.acc, this.#subject()) ? t("{name}'s Matrix identity changed", { name }) : t("{name}'s Megolm identity changed", { name });
    }

    /** A 1:1's contact whose identity changed: said, with what the user can do about it. */
    #identity(m: MatrixPerson) {
        const mx = matrixChats(this.store);
        return html`<div class="bar identity" role="status">
            <span class="said"><span class="glyph" aria-hidden="true">${shield('unchecked', 'solid', 16)}</span><span class="text">${this.#identityWords([m])}</span></span>
            <span class="ways">
                ${liveDevices(m).length ? html`<button type="button" class="go verify" @click=${() => mx.startVerify(this.acc, m.mxid)}>${t('Verify')}</button>` : nothing}
                <button type="button" class="go trust" @click=${() => void mx.trustIdentity(this.acc, this.#subject(), m.mxid)}>${t('Trust the new identity')}</button>
            </span>
        </div>`;
    }

    override render() {
        // Out of the layout altogether while there is nothing to show.
        this.hidden = !this.due;
        if (this.hidden) return nothing;
        const person = this.room ? undefined : matrixChats(this.store).changedMembers(this.acc, this.#subject())[0];
        if (person) return this.#identity(person);
        const words = this.words;
        // Who it is and what, never cut short.
        const whole = matrixChats(this.store).changedMembers(this.acc, this.#subject()).length > 0;
        return html`<button type="button" class="bar ${whole ? 'whole' : ''}" title=${words} @click=${() => this.#open()}>
            <span class="glyph" aria-hidden="true">${shield('unchecked', 'solid', 16)}</span>
            <span class="text">${words}</span>
            <span class="go">${t('Review')}</span>
        </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-key-review-bar': AimKeyReviewBar;
    }
}
