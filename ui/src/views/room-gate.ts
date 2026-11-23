import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { chatActions, type RoomGate } from '../state/chat-actions.js';
import type { Store } from '../state/store.js';
import { captchas } from '../state/captcha.js';
import { roomOf } from '../protocol/model.js';
import { openRoom } from '../state/bookmarks.js';
import { roomFollow } from '../state/room-follow.js';
import { sharedStyles } from './shared-styles.js';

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
 * under the subscription's nick, and the subscription stays.
 */
@customElement('aim-room-gate')
export class AimRoomGate extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 8px 12px;
                padding: 10px 16px;
                border-top: var(--hairline-width, 1px) solid var(--hairline);
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }
            .why {
                flex: 1 1 12em;
            }
            .btn {
                flex: 0 0 auto;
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
            return html`<span class="why" role="status">${g.why}</span>
                ${g.destroyed.altRoom
                    ? html`<button class="btn btn--quiet alt" @click=${this.#goAlt}>${t('Go to the new room')}</button>`
                    : nothing}
                <button class="btn btn--quiet remove" @click=${this.#remove}>${t('Remove')}</button>`;
        }
        return html`<span class="why" role="status">${g.why}</span>
            ${g.nick ? html`<button class="btn btn--quiet nick" @click=${this.#pickNick}>${t('Change my nickname…')}</button>` : nothing}
            ${g.password
                ? html`<button class="btn btn--quiet password" @click=${this.#askPassword}>${t('Enter password…')}</button>`
                : g.verify
                ? html`<button class="btn btn--quiet verify" @click=${this.#verify}>${t('Verify…')}</button>`
                : html`<button class="btn btn--quiet join" @click=${() => this.#join(g.followed && this.store ? roomFollow(this.store).nickOf(this.acc, this.jid) : '')}>
                      ${g.failed ? t('Try again') : g.followed ? t('Join to write') : t('Join')}
                  </button>`}`;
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
        const actions = chatActions(this.store);
        actions.removeBookmark(this.acc, roomOf(this.jid));
        actions.close(this.acc, this.jid);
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
            text: t('How this room sees you. Kept in the bookmark, so the next join uses it too.'),
            label: t('Nickname'),
            value: this.nick,
            confirm: t('OK'),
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
