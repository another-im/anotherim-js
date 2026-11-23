import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { isMtproto } from '../state/mtproto.js';
import { isPm } from '../state/muc-pm.js';
import { isSecret } from '../state/secret-chat.js';
import { isSelfChat } from '../state/self-chat.js';
import type { Store } from '../state/store.js';
import { whiteboards } from '../state/whiteboard.js';
import { shortJid } from './format.js';
import { contribute } from './menus.js';
import { sharedStyles } from './shared-styles.js';
import './whiteboard-view.js';

/*
 * A chat's whiteboard, outside the board itself: "Whiteboard" in the
 * chat's menu (the live board opened, else a new one started), and a slim
 * bar under the header while one is live -- a contact's invitation with
 * Decline and Join, or ours with Open and Leave. Nothing while Expert
 * settings' Whiteboard switch is off.
 */

/** Whether the chat can carry a board: an XMPP contact or room, not a secret or gateway-secret chat, not oneself. */
export function boardChat(acc: string, chat: ChatEntry | null | undefined): boolean {
    return !!chat && !isSecret(chat) && !isMtproto(chat) && !isPm(chat) && !isSelfChat(chat, acc);
}

/**
 * Whether the chat shows its boards: a board chat, or a room occupant's PM,
 * where a board that occupant started with us directly lives (libtacky keys
 * it to `room/nick`; WBR-REVIEW.md M6). We start none in a PM ourselves.
 */
export function boardShown(acc: string, chat: ChatEntry | null | undefined): boolean {
    return boardChat(acc, chat) || (!!chat && isPm(chat));
}

contribute('chat-header', 62, ({ acc, chat }, store) => {
    if (!store.api.whiteboard) return [];
    const wb = whiteboards(store);
    if (!wb.enabled || !boardShown(acc, chat)) return [];
    if (!boardChat(acc, chat) && !wb.active(acc, chat.jid)) return [];
    return [{ label: t('Whiteboard'), icon: 'whiteboard', run: () => void wb.start(acc, chat.jid) }];
});

@customElement('aim-whiteboard-bar')
export class AimWhiteboardBar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .bar {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 4px 8px;
                padding: 4px var(--gutter);
                font-size: var(--font-size-small);
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .what {
                flex: 1;
                min-width: 8em;
                color: var(--text-primary);
                overflow-wrap: anywhere;
            }

            .buttons {
                display: flex;
                gap: 4px;
                margin-left: auto;
            }

            .buttons .btn {
                padding-block: 3px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ attribute: false }) chat: ChatEntry | null = null;

    #off: (() => void) | undefined;

    override connectedCallback(): void {
        super.connectedCallback();
        this.#off = whiteboards(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        this.#off?.();
    }

    override willUpdate(): void {
        if (this.chat && this.store.api.whiteboard) whiteboards(this.store).ensure(this.acc);
    }

    override render() {
        if (!this.store.api.whiteboard) return nothing;
        const wb = whiteboards(this.store);
        const chat = this.chat;
        if (!chat || !wb.enabled || !boardShown(this.acc, chat)) return nothing;
        const s = wb.active(this.acc, chat.jid);
        if (!s) return nothing;
        const { acc } = this;
        const jid = chat.jid;
        if (s.state === 'invited') {
            const name = s.from && s.from !== s.jid ? s.from : chat.name || shortJid(s.jid);
            return html`<div class="bar" data-whiteboard=${s.sid}>
                <span class="what">${t('{name} invites you to draw.', { name })}</span>
                <span class="buttons">
                    <button class="btn btn--quiet decline" @click=${() => void wb.decline(acc, jid, s.sid)}>${t('Decline')}</button>
                    <button class="btn join" @click=${() => void wb.accept(acc, jid, s.sid)}>${t('Join')}</button>
                </span>
            </div>`;
        }
        const what = s.state === 'pending' ? t('Whiteboard: waiting…') : t('Whiteboard is open');
        return html`<div class="bar" data-whiteboard=${s.sid}>
            <span class="what">${what}</span>
            <span class="buttons">
                <button class="btn btn--quiet leave" @click=${() => void wb.leave(acc, jid, s.sid)}>${t('Leave')}</button>
                <button class="btn open" @click=${() => wb.open(acc, jid, s.sid)}>${t('Open')}</button>
            </span>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-whiteboard-bar': AimWhiteboardBar;
    }
}
