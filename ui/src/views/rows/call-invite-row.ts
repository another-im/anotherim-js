import { keyOf } from '../../protocol/message-key.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { callInvite, roomOf, type CallInvite, type Message } from '../../protocol/model.js';
import { t } from '../../i18n/index.js';
import { declineGroupCall, inviteActions, joinGroupCall, leaveGroupCall } from '../../state/group-calls.js';
import type { GroupCallGrid } from '../../state/group-call-grid.js';
import { voiceWarningText, type MuxVoice } from '../../state/mux-voice.js';
import type { Store } from '../../state/store.js';
import { sharedStyles } from '../shared-styles.js';
import { icon } from '../icon.js';
import { notHere } from '../../state/reason.js';

/**
 * A group-call invitation in a chat (libtacky's `call_invite` row, XEP-0482
 * with XEP-0272 Muji): one centred card, as Signal and Telegram draw a
 * group call in the chat -- "Group call" (or "Video group call"), who
 * started it or how it stands, and Join, Decline or Leave as it allows
 * (state/group-calls.ts inviteActions). The row comes again as `message
 * <Edited>` whenever its state, `active` or `live` changes, so a press
 * only asks and the buttons follow the row. A call held in a room of
 * its own (a hosted call, not the group chat's) names the room's server on
 * the card, and Join asks first: the inviter chose that room, and joining
 * shows our address there and sends our microphone to it (libtacky
 * refuses a server the chat would not use).
 */
@customElement('aim-call-invite-row')
export class AimCallInviteRow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                justify-content: center;
                padding: 4px var(--gutter);
            }

            .card {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: center;
                gap: 8px 12px;
                min-width: 0;
                max-width: min(100%, 420px);
                padding: 8px 12px;
                border: var(--hairline-width, 1px) solid var(--hairline);
                border-radius: var(--radius-bubble, 12px);
                background: var(--surface);
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
            }

            .glyph {
                flex: none;
                display: grid;
                place-items: center;
                width: 36px;
                height: 36px;
                border-radius: 50%;
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent);
            }

            .glyph--over {
                background: color-mix(in srgb, var(--text-dim) 14%, transparent);
                color: var(--text-dim);
            }

            .words {
                display: flex;
                flex-direction: column;
                min-width: 0;
                flex: 1 1 140px;
            }

            .title {
                color: var(--text-primary);
                font-weight: 600;
                overflow-wrap: anywhere;
            }

            .status {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            .where {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            .actions {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                flex: none;
            }

            .actions .btn {
                min-height: 36px;
            }

            @media (pointer: coarse) {
                .actions .btn {
                    min-height: 44px;
                }
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;
    @property({ attribute: false }) store: Store | null = null;
    @property() acc = '';
    /** The chat the row sits in: the room, or the contact whose direct invite it is. */
    @property() chat = '';
    /** Who invites, as the chat names them; '' falls back to the JID. */
    @property() inviter = '';

    /** A request on its way: the buttons wait for it. */
    @state() private busy = false;
    /** Bumped when the grid's calls change. */
    @state() private rtc = 0;
    #unsubscribe: (() => void) | null = null;

    override connectedCallback(): void {
        super.connectedCallback();
        this.#listen();
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        this.#unsubscribe = null;
    }

    override updated(changed: Map<string, unknown>): void {
        if (changed.has('store')) this.#listen();
    }

    /** The store's group-call grid, made as the store opened (state/group-call-grid.ts). */
    #grids(): GroupCallGrid | undefined {
        return this.store?.peekFeature?.<GroupCallGrid>('group-call-grid');
    }

    /** The store's voice channels, made as the store opened (state/mux-voice.ts). */
    #voices(): MuxVoice | undefined {
        return this.store?.peekFeature?.<MuxVoice>('mux-voice');
    }

    /** The key of the grid of this card's call while we are in it, '' for none. */
    #grid(inv: CallInvite): string {
        return this.#grids()?.callOf(this.acc, inv.room || this.chat)?.key ?? '';
    }

    #listen(): void {
        this.#unsubscribe?.();
        if (!this.isConnected || !this.store) {
            this.#unsubscribe = null;
            return;
        }
        // The grid's calls (Return to call) and, for a voice invite, the channel's #info coming.
        const offs = [this.#grids()?.subscribe(() => this.rtc++), this.#voices()?.subscribe(() => this.rtc++)];
        this.#unsubscribe = () => offs.forEach((u) => u?.());
    }

    #show = () => {
        const inv = this.message ? callInvite(this.message) : null;
        const key = inv ? this.#grid(inv) : '';
        if (key) this.#grids()?.open(key);
    };

    override render() {
        const m = this.message;
        const inv = m ? callInvite(m) : null;
        if (!m || !inv) return nothing;
        const own = m.is_outgoing;
        const can = inviteActions(inv, own);
        const over = !can.join && !can.leave && !can.decline;
        if (inv.voice) return this.#voice(inv, own);
        const title = own
            ? inv.video
                ? t('You started a video group call')
                : t('You started a group call')
            : inv.video
              ? t('Video group call')
              : t('Group call');
        return html`<div class="card" role="group" aria-label=${title}>
            <span class="glyph ${over ? 'glyph--over' : ''}">${icon(inv.video ? 'videoCam' : 'call', 18)}</span>
            <span class="words">
                <span class="title">${title}</span>
                <span class="status">${this.#status(inv, own)}</span>
                ${this.#elsewhere(inv) ? html`<span class="where">${t('Call room on {host}', { host: hostOf(inv.room) })}</span>` : nothing}
            </span>
            ${over
                ? nothing
                : html`<span class="actions">
                      ${can.decline
                          ? html`<button class="btn btn--quiet" data-action="decline" ?disabled=${this.busy} @click=${this.#decline}>${t('Decline')}</button>`
                          : nothing}
                      ${can.join ? html`<button class="btn" data-action="join" ?disabled=${this.busy} @click=${this.#join}>${t('Join')}</button>` : nothing}
                      ${can.leave && this.#grid(inv) ? html`<button class="btn" data-action="show-call" @click=${this.#show}>${t('Return to call')}</button>` : nothing}
                      ${can.leave ? html`<button class="btn btn--quiet" data-action="leave" ?disabled=${this.busy} @click=${this.#leave}>${t('Leave')}</button>` : nothing}
                  </span>`}
        </div>`;
    }

    /**
     * "Come to voice": an invite to a MUX voice channel (`room` the
     * channel). Drawing it asks nothing of the channel (an address the
     * inviter chose: a query would tell them the message was shown); the
     * card shows the channel's address under its name when the name is
     * known already. Join asks the channel's #info then (muxvoice channel)
     * and joins only a voice channel with a media server, as any call
     * invite is joined.
     */
    #voice(inv: CallInvite, own: boolean) {
        void this.rtc;
        const info = this.#voices()?.peekInfo(this.acc, inv.room) ?? null;
        const can = inviteActions(inv, own);
        const none = this.#voices()?.none === true;
        const join = can.join && !none;
        const title = t('Voice channel');
        const over = !join && !can.leave && !can.decline;
        return html`<div class="card" role="group" aria-label=${title} data-voice="1">
            <span class="glyph ${over ? 'glyph--over' : ''}">${icon('volumeUp', 18)}</span>
            <span class="words">
                <span class="title">${title}</span>
                <span class="status">${none && can.join ? notHere() : this.#status(inv, own)}</span>
                ${info?.name ? html`<span class="where channel-name">${info.name}</span>` : nothing}
                <span class="where channel-address">${roomOf(inv.room)}</span>
            </span>
            ${over
                ? nothing
                : html`<span class="actions">
                      ${can.decline
                          ? html`<button class="btn btn--quiet" data-action="decline" ?disabled=${this.busy} @click=${this.#decline}>${t('Decline')}</button>`
                          : nothing}
                      ${join ? html`<button class="btn" data-action="join" ?disabled=${this.busy} @click=${this.#joinVoice}>${t('Join')}</button>` : nothing}
                      ${can.leave && this.#grid(inv) ? html`<button class="btn" data-action="show-call" @click=${this.#show}>${t('Return to call')}</button>` : nothing}
                      ${can.leave ? html`<button class="btn btn--quiet" data-action="leave" ?disabled=${this.busy} @click=${this.#leave}>${t('Leave')}</button>` : nothing}
                  </span>`}
        </div>`;
    }

    #joinVoice = () => {
        const m = this.message;
        const inv = m ? callInvite(m) : null;
        const voices = this.#voices();
        if (!m || !inv || !voices) return;
        void this.#act(async (s) => {
            const info = await voices.resolve(this.acc, inv.room);
            if (!info) {
                s.ui.toast(t('Not a voice channel'), 4000);
                return;
            }
            if (info.transport === 'none') {
                s.ui.toast(voiceWarningText('sfu-down'), 4000);
                return;
            }
            await joinGroupCall(s, this.acc, this.chat, keyOf(m));
        });
    };

    /** How the invite stands, in a few words. */
    #status(inv: CallInvite, own: boolean): string {
        if (inv.active) return t('You are in this call');
        switch (inv.state) {
            case 'joined':
                // Not `active`: we are out of it again; a call that goes on must not read as ours (issue #253).
                return inv.live === false ? t('Call ended') : inv.live === true ? t('You left') : t('You joined');
            case 'declined':
                return t('Declined');
            case 'missed':
                return t('The call was called off');
            case 'elsewhere':
                return t('Answered on another device');
            case 'ended':
                return t('Call ended');
            default:
                if (inv.live === false) return t('Call ended');
                if (own) return inv.live ? t('In progress') : t('Waiting for others');
                return this.inviter || inv.inviter ? t('{name} invites you', { name: this.inviter || inv.inviter }) : t('You are invited');
        }
    }

    async #act(fn: (store: Store) => Promise<void>) {
        const store = this.store;
        if (!store || this.busy) return;
        this.busy = true;
        try {
            await fn(store);
        } finally {
            this.busy = false;
        }
    }

    /** Whether the call is held in a room other than this chat's own: one we are not in. */
    #elsewhere(inv: CallInvite): boolean {
        return !!inv.room && roomOf(inv.room).toLowerCase() !== roomOf(this.chat).toLowerCase();
    }

    #join = () => {
        const m = this.message;
        const inv = m ? callInvite(m) : null;
        if (!m || !inv) return;
        void this.#act(async (s) => {
            if (this.#elsewhere(inv) && !inv.active) {
                const ok = await s.ui.confirm({
                    title: t('Join this call?'),
                    text: t('The call is in a room on {host}, which gets your address and your microphone when you join.', {
                        host: hostOf(inv.room),
                    }),
                    confirm: t('Join'),
                    safeFocus: true,
                });
                if (!ok) return;
            }
            await joinGroupCall(s, this.acc, this.chat, keyOf(m));
        });
    };

    #decline = () => {
        const m = this.message;
        if (m) void this.#act((s) => declineGroupCall(s, this.acc, this.chat, keyOf(m)));
    };

    #leave = () => {
        const inv = this.message ? callInvite(this.message) : null;
        if (inv?.room) void this.#act((s) => leaveGroupCall(s, this.acc, inv.room));
    };
}

/** The server part of a room's JID. */
function hostOf(room: string): string {
    const bare = roomOf(room).split('/')[0]!;
    return bare.slice(bare.indexOf('@') + 1);
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-invite-row': AimCallInviteRow;
    }
}
