import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { roomOf } from '../protocol/model.js';
import { isPm } from '../state/muc-pm.js';
import { onStoreOpen, type Store } from '../state/store.js';
import { voiceRequests } from '../state/voice-requests.js';
import { chatBarStyles } from './chat-bar-styles.js';
import { gateStyles, registerComposerGate } from './composer-gates.js';
import { sharedStyles } from './shared-styles.js';

/*
 * Voice in a moderated room (XEP-0045 §8.6, state/voice-requests.ts): the
 * visitor's bar in the composer's place with Ask to speak, the same button
 * for the room details' You card, and the moderator's bar under the room's
 * header with each request to Allow or Deny.
 */

// Made when a store opens (not in state/voice-requests.ts, which state/muc-room.ts
// imports from inside the store's own import graph), so a <VoiceRequest> before
// the room's chat is drawn is kept.
onStoreOpen((s) => void voiceRequests(s));

/** Ask to speak, or Asked (disabled) while the ask holds. */
export function askToSpeakButton(store: Store, acc: string, room: string) {
    const v = voiceRequests(store);
    const asked = v.asked(acc, room);
    return html`<button class="btn btn--quiet ask-voice" ?disabled=${asked} @click=${() => v.ask(acc, room)}>
        ${asked ? t('Asked') : t('Ask to speak')}
    </button>`;
}

/*
 * A room where we are a visitor: no field, the reason and the ask. Not a
 * MUX room, whose own gate says why (mux.ts), nor while the account is
 * offline or the room not joined, where the room gate speaks.
 */
registerComposerGate(({ store, acc, chat }) => {
    if (!chat.groupchat || isPm(chat) || chat.mux_room || chat.room_state !== 'joined') return null;
    if (store.state.connState[acc] !== 'connected') return null;
    const room = roomOf(chat.jid);
    if (!voiceRequests(store).isVisitor(acc, room)) return null;
    return html`<aim-voice-gate .store=${store} .acc=${acc} .room=${room}></aim-voice-gate>`;
});

@customElement('aim-voice-gate')
export class AimVoiceGate extends LitElement {
    static override styles = [
        sharedStyles,
        gateStyles,
        css`
            :host {
                justify-content: space-between;
                flex-wrap: wrap;
            }
        `,
    ];
    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    /** The room's bare JID. */
    @property() room = '';
    #off?: () => void;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = this.store && voiceRequests(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        if (!this.store) return nothing;
        return html`<span class="why" role="status">${t("You can't write here")}</span>${askToSpeakButton(this.store, this.acc, this.room)}`;
    }
}

/**
 * The requests for voice a moderator has to answer, under the room's
 * header in the contact request's style: the oldest one's "NICK asks to
 * speak" with Deny and Allow, "+N" for those waiting behind it. Draws
 * nothing while none waits or we do not moderate the room.
 */
@customElement('aim-voice-request-bar')
export class AimVoiceRequestBar extends LitElement {
    static override styles = [
        sharedStyles,
        chatBarStyles,
        css`
            .bar {
                flex-wrap: wrap;
                gap: 4px 8px;
                padding: 4px var(--gutter);
            }

            .line {
                flex: 1;
                min-width: 8em;
                color: var(--text-primary);
                overflow-wrap: anywhere;
            }

            .more {
                color: var(--text-dim);
                margin-inline-start: 6px;
            }
        `,
    ];
    @property({ attribute: false }) store!: Store;
    @property() acc = '';
    /** The room's chat JID or bare JID. */
    @property() jid = '';
    #off?: () => void;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = voiceRequests(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const v = voiceRequests(this.store);
        const room = roomOf(this.jid);
        // Read the role, so a request that came first shows once it is known.
        v.role(this.acc, room);
        const all = v.pending(this.acc, room);
        const first = all[0];
        if (!first) return nothing;
        const more = all.length - 1;
        return html`<div class="bar voice-request" role="status" data-nick=${first.nick}>
            <span class="line"
                >${t('{nick} asks to speak', { nick: first.nick })}${more > 0 ? html`<span class="more">+${more}</span>` : nothing}</span
            >
            <span class="buttons">
                <button class="btn btn--quiet deny" @click=${() => v.answer(this.acc, room, first.nick, false)}>${t('Deny')}</button>
                <button class="btn allow" @click=${() => v.answer(this.acc, room, first.nick, true)}>${t('Allow')}</button>
            </span>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-voice-gate': AimVoiceGate;
        'aim-voice-request-bar': AimVoiceRequestBar;
    }
}
