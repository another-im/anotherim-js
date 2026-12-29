import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { chatActions, type RoomGate } from '../state/chat-actions.js';
import type { Store } from '../state/store.js';
import { captchas } from '../state/captcha.js';
import { roomOf } from '../protocol/model.js';
import { openRoom } from '../state/bookmarks.js';
import { roomFollow } from '../state/room-follow.js';
import { joinRow } from '../state/telegram-open.js';
import { nickCharsWarning, refusedNickChars, safeNick } from '../state/nick-chars.js';
import { sharedStyles } from './shared-styles.js';
import { gateStyles } from './composer-gates.js';

/*
 * The line over a room's composer when we cannot write there (`roomGate`):
 * why, and the way back in. "Join" and "Try again" are both `bookmarks item
 * -autojoin 1`, which joins a room we are not in; a nickname in use or refused is
 * changed the way the room page changes it, in the bookmark, which joins
 * again under the new one; a room that wants a password asks for it
 * ("Enter password…") and joins with it. A join held for the room's CAPTCHA offers
 * "Verify…", its dialog again (views/captcha-sheet.ts). A destroyed room
 * (state/destroyed-rooms.ts) offers no Join, which would make it again,
 * empty: Remove takes its bookmark away (`bookmarks remove`) and closes its
 * chat, the history kept, and "Go to the new room" joins and opens the room
 * its owner named in the destroy, when there is one. The composer under
 * it is disabled, the draft in it kept. A room followed without joining
 * (MUC/Sub, state/room-follow.ts) offers "Join to write": one tap joins it,
 * under the subscription's nick, and the subscription stays. A room that
 * put us out (state/room-removals.ts) says how, by whom and why; after a
 * ban the way back in reads "Try again".
 */
@customElement('aim-room-gate')
export class AimRoomGate extends LitElement {
    static override styles = [
        sharedStyles,
        gateStyles,
        css`
            :host {
                flex-wrap: wrap;
                padding: 10px 16px;
            }
            .said {
                flex: 1 1 12em;
                min-width: 0;
                overflow-wrap: anywhere;
            }
            .why,
            .reason {
                display: block;
            }
        `,
    ];
    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    /** The room's chat JID (`?join`), as the chat list has it. */
    @property() jid = '';
    @property({ attribute: false }) gate: RoomGate | null = null;
    /** The nickname the bookmark holds, offered for editing. */
    @property() nick = '';

    override render() {
        const g = this.gate;
        if (!g) return nothing;
        if (g.destroyed) {
            return html`${this.#said(g)}
                ${g.destroyed.altRoom
                    ? html`<button class="btn btn--quiet alt" @click=${this.#goAlt}>${t('Go to the new room')}</button>`
                    : nothing}
                <button class="btn btn--quiet remove" @click=${this.#remove}>${t('Remove')}</button>`;
        }
        return html`${this.#said(g)}
            ${g.nick ? html`<button class="btn btn--quiet nick" @click=${this.#pickNick}>${t('Change my nickname…')}</button>` : nothing}
            ${g.password
                ? html`<button class="btn btn--quiet password" @click=${this.#askPassword}>${t('Enter password…')}</button>`
                : g.verify
                ? html`<button class="btn btn--quiet verify" @click=${this.#verify}>${t('Verify…')}</button>`
                : html`<button class="btn btn--quiet join" @click=${() => this.#tapJoin(g)}>
                      ${g.failed ? t('Try again') : g.followed ? t('Join to write') : t('Join')}
                  </button>`}`;
    }

    /** Why, and under it the reason whoever did it gave. */
    #said(g: RoomGate) {
        return html`<div class="said" role="status">
            <span class="why">${g.why}</span>${g.reason ? html`<bdi class="reason">${t('Reason: {reason}', { reason: g.reason })}</bdi>` : nothing}
        </div>`;
    }

    /** Join, or Try again. */
    #tapJoin(g: RoomGate) {
        const { store, acc, jid } = this;
        if (store) joinRow(store, acc, jid, () => this.#join(g.followed ? roomFollow(store).nickOf(acc, jid) : ''));
    }

    #join(nick = '', password = '') {
        if (this.store) chatActions(this.store).joinRoom(this.acc, this.jid, nick || this.nick, password);
    }

    /** A room that wants a password: asked for, and joined with it (kept in the bookmark, as Join room keeps it). */
    #askPassword = async () => {
        const password = await this.store?.ui.prompt({ title: t('Password'), text: roomOf(this.jid), label: t('Password'), confirm: t('Join'), secret: true });
        if (password) this.#join('', password);
    };

    /** A destroyed room's bookmark away, and its chat out of the list. */
    #remove = () => {
        if (!this.store) return;
        chatActions(this.store).removeBookmarkAndClose(this.acc, roomOf(this.jid));
    };

    /** The room the destroy named: joined (bookmarked) and opened. */
    #goAlt = () => {
        const alt = this.gate?.destroyed?.altRoom;
        if (this.store && alt) void openRoom(this.store, this.acc, alt);
    };

    /** The room's CAPTCHA dialog again, after Esc put it away. */
    #verify = () => {
        if (this.store) captchas(this.store).show(this.acc, roomOf(this.jid).toLowerCase());
    };

    #pickNick = async () => {
        if (!this.store) return;
        const answer = await this.store.ui.prompt({
            title: t('Your nickname'),
            text: t('Your nickname in this room, remembered for next time.'),
            label: t('Nickname'),
            // A nick the server refused for its characters comes back without them (state/nick-chars.ts).
            value: refusedNickChars(this.nick).length ? safeNick(this.nick, this.acc.split('@')[0] ?? '') : this.nick,
            confirm: t('OK'),
            hint: nickCharsWarning,
        });
        const nick = answer?.trim();
        if (nick) this.#join(nick);
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-gate': AimRoomGate;
    }
}
