import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { t, tn } from '../i18n/index.js';
import { icon } from './icon.js';
import { guest, guestChannelEntry, type Guest } from '../state/guest.js';
import { GUEST_NAME_MAX, elsewhereLink, isGuestAccount, type GuestProblem } from '../state/guest-link.js';
import { mux } from '../state/mux.js';
import { isEncryptedChannel } from '../protocol/mux.js';
import { registerComposerGate } from './composer-gates.js';
import { gridKey, groupCallGrid } from '../state/group-call-grid.js';
import { roomOf, sameChat, type ChatEntry } from '../protocol/model.js';
import type { PlayFrom } from './media-viewer.js';
import { viewAttachment } from './media-viewer.js';
import { openOrSave } from './chat-actions.js';
import './avatar.js';
import './chat-view.js';
import './group-call-view.js';
import { muxVoice } from '../state/mux-voice.js';
import { notHere } from '../state/reason.js';

/** The one line each problem is said in. */
export function problemText(p: GuestProblem): string {
    switch (p) {
        case 'no-anonymous':
            return t('Guest joining is not available on this server');
        case 'pow':
            return t('Could not verify your browser, try again');
        case 'unreachable':
            return t('The server cannot be reached');
        case 'start':
            return t('Could not start a guest session');
        case 'bad-token':
            return t('This link has expired or is not valid');
        case 'full':
            return t('The room is full');
        case 'closed':
            return t('This room does not admit guests');
        case 'failed':
            return t('Could not join the room');
        case 'foreign':
            return t("This link is for another server's web app");
        default:
            return '';
    }
}

/**
 * A guest in one of the room's channels other than the lobby: an OMEMO
 * (or Megolm) room, whose member list MUX refuses guests, so whatever a
 * guest wrote there would go out sealed for nobody. One line in the
 * field's place; the guest's own channel is the lobby (state/guest.ts),
 * unless the room's lobby is encrypted too (mux-0 §6.4).
 * A channel made without encryption takes a guest's words as the lobby does (mux-0 §6.3).
 */
export function guestCannotWrite(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'mux_room' | 'mux_encryption'>): boolean {
    if (!chat.groupchat || !isGuestAccount(acc)) return false;
    const room = chat.mux_room || guest(store).link?.room || '';
    const ch = roomOf(chat.jid).toLowerCase();
    if (!room) return false;
    if (ch === roomOf(room).toLowerCase()) return isEncryptedChannel(chat);
    const listed = mux(store).channels(acc, room)?.find((c) => c.jid.toLowerCase() === ch);
    if ((chat.mux_encryption ?? listed?.encryption) === 'none') return false;
    return !!chat.mux_room || !!listed;
}

registerComposerGate(({ store, acc, chat }) =>
    guestCannotWrite(store, acc, chat)
        ? html`<div class="composer-gate guest-sealed" role="status" style="padding:12px 16px;color:var(--text-dim);text-align:center">
              ${t('Guests cannot write in encrypted channels.')}
          </div>`
        : null,
);

/**
 * A conference link in a browser tab with no account (state/guest.ts,
 * mux docs/guests.md G5): first the join page -- the room's card from the
 * link, a name, Join as guest, Sign in, Create an account, in that order --
 * then, as a guest, a shell of its own: the room's text channel and its
 * voice channel beside it (the call, or Join voice), our name with the
 * guest mark, "Not end-to-end encrypted", and Leave. No chat list, no settings: a guest
 * has a room and nothing else.
 *
 * Sign in and Create an account bubble (`guest-sign-in`, `guest-register`
 * with the room's server); the shell drops the session, keeps the link and
 * shows the welcome on that way in.
 */
@customElement('aim-guest')
export class AimGuest extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                position: fixed;
                inset: 0;
                z-index: 5;
                display: block;
                background: var(--background);
                color: var(--text-primary);
            }

            /* -- the join page, in the welcome screen's look -- */
            .page {
                height: 100%;
                overflow-y: auto;
                background:
                    radial-gradient(ellipse 90% 55% at 50% 22%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 70%),
                    radial-gradient(ellipse 70% 45% at 100% 105%, color-mix(in srgb, var(--accent2) 12%, transparent), transparent 70%),
                    var(--background);
            }

            .column {
                display: flex;
                flex-direction: column;
                justify-content: center;
                width: min(420px, 100%);
                min-height: 100%;
                margin: 0 auto;
                padding: max(16px, env(safe-area-inset-top)) var(--gutter) max(20px, env(safe-area-inset-bottom));
                box-sizing: border-box;
                gap: 12px;
            }

            .card {
                display: grid;
                gap: 10px;
                padding: 16px;
                border-radius: var(--radius-card, 14px);
                background: var(--surface);
                box-shadow: 0 8px 32px color-mix(in srgb, var(--accent) 16%, transparent);
            }

            .head {
                display: flex;
                align-items: center;
                gap: 12px;
                min-width: 0;
            }

            .head aim-avatar {
                --size: 52px;
                flex: none;
            }

            .two {
                display: grid;
                min-width: 0;
            }

            .room-name {
                font-size: 18px;
                font-weight: 700;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .sub {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .caption {
                margin: 0;
                color: var(--text-dim);
            }

            .chips {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
            }

            .chip {
                padding: 3px 10px;
                border-radius: 999px;
                background: color-mix(in srgb, var(--accent) 12%, transparent);
                color: var(--text-primary);
                font-size: var(--font-size-small);
            }

            .line {
                margin: 0;
                text-align: center;
                font-size: var(--font-size-small);
            }

            .problem {
                display: flex;
                justify-content: center;
                align-items: center;
                gap: 6px;
                color: var(--negative);
            }

            .status {
                color: var(--text-dim);
            }

            .checking {
                display: flex;
                justify-content: center;
                align-items: center;
                gap: 8px;
            }

            .spinner {
                width: 14px;
                height: 14px;
                border: 2px solid color-mix(in srgb, var(--accent) 25%, transparent);
                border-top-color: var(--accent);
                border-radius: 50%;
                animation: spin 900ms linear infinite;
            }

            @keyframes spin {
                to {
                    transform: rotate(360deg);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .spinner {
                    animation: none;
                }
            }


            .field {
                margin: 0;
            }

            .ways {
                display: grid;
                gap: 10px;
            }

            .elsewhere {
                display: flex;
                align-items: center;
                justify-content: center;
                width: 100%;
                min-height: 48px;
                border-radius: var(--radius-control);
                font-size: 16px;
                font-weight: 700;
                text-decoration: none;
            }
            .ways .btn {
                width: 100%;
                min-height: 48px;
                border-radius: var(--radius-control);
                font-size: 16px;
                font-weight: 700;
            }

            .ways .second {
                border: 0;
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent);
            }

            .ways .second:hover {
                background: color-mix(in srgb, var(--accent) 22%, transparent);
            }

            .note {
                display: flex;
                justify-content: center;
                align-items: center;
                gap: 6px;
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* -- the guest shell -- */
            .shell {
                display: flex;
                flex-direction: column;
                height: 100%;
            }

            .bar {
                display: flex;
                align-items: center;
                gap: 10px;
                min-height: 52px;
                padding: 6px var(--gutter);
                padding-top: max(6px, env(safe-area-inset-top));
                border-bottom: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
                box-sizing: border-box;
            }

            .bar .room-name {
                flex: 1 1 auto;
                min-width: 0;
                font-size: 16px;
            }

            .me {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .me .who {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                max-width: 160px;
            }

            .guest-mark {
                flex: none;
                padding: 2px 8px;
                border-radius: 999px;
                background: color-mix(in srgb, var(--accent) 16%, transparent);
                color: var(--accent);
                font-weight: 700;
            }

            .e2ee {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                flex: none;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .leave {
                flex: none;
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }

            .body {
                display: flex;
                flex: 1;
                min-height: 0;
            }

            /* A phone's switch between the call and the channel (below). */
            .tabs {
                display: none;
                gap: 6px;
                padding: 6px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
            }

            .tabs button {
                flex: 1;
                min-height: 34px;
                border: 0;
                border-radius: var(--radius-control);
                background: none;
                color: var(--text-dim);
                font: inherit;
                font-weight: 700;
                cursor: pointer;
            }

            .tabs button[aria-selected='true'] {
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent);
            }

            .call {
                display: flex;
                flex-direction: column;
                flex: 3 1 0;
                min-width: 0;
                min-height: 0;
                background: #0b0d12;
            }

            .call aim-group-call-view {
                flex: 1;
                min-height: 0;
            }

            .channel {
                display: flex;
                flex-direction: column;
                flex: 2 1 0;
                min-width: 320px;
                max-width: 460px;
                min-height: 0;
                border-left: var(--hairline-width) solid var(--hairline);
            }

            .channel aim-chat-view {
                flex: 1;
                min-height: 0;
            }

            .waiting {
                margin: auto;
                color: var(--text-dim);
            }

            .join-voice {
                margin: auto;
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }

            /* The call not asked for: the channel is the page, Join voice beside it. */
            .body[data-voice='idle'] .call {
                flex: 0 0 200px;
            }

            .body[data-voice='idle'] .channel {
                flex: 1 1 0;
                max-width: none;
            }

            /* A phone: the call over the channel, the bar's words cut down. */
            @media (max-width: 720px) {
                .body {
                    flex-direction: column;
                }

                .channel {
                    min-width: 0;
                    max-width: none;
                    border-left: 0;
                }

                .body[data-voice='idle'] .call {
                    flex: 1 1 0;
                }

                /* One of the two at a time, picked under the bar. */
                .tabs {
                    display: flex;
                }

                .body[data-pane='call'] .channel,
                .body[data-pane='chat'] .call {
                    display: none;
                }

                .e2ee .words,
                .me .who,
                .leave .words {
                    display: none;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @state() private rev = 0;
    /**
     * A phone's pane: the call or the channel (both side by side elsewhere);
     * '' until one is picked, the call once it is asked for, else the channel.
     */
    @state() private pane: 'call' | 'chat' | '' = '';
    /** The text channel's stand-in row (`guestChannelEntry`), one object while it says the same. */
    #standIn: ChatEntry | null = null;
    #off: Array<() => void> = [];

    get #g(): Guest {
        return guest(this.store);
    }

    override connectedCallback(): void {
        super.connectedCallback();
        this.#off = [
            this.#g.subscribe(() => this.rev++),
            this.store.subscribe(() => this.rev++),
            groupCallGrid(this.store).subscribe(() => this.rev++),
        ];
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    override render() {
        void this.rev;
        return this.#g.phase === 'in' ? this.#shell() : this.#page();
    }

    #page() {
        const g = this.#g;
        const link = g.link;
        if (!link) return nothing;
        const p = g.preview;
        const name = p?.name || link.room.split('@')[0]!;
        const noGuests = g.problem === 'no-anonymous' || g.problem === 'foreign';
        const elsewhere = g.problem === 'foreign' ? elsewhereLink(link) : null;
        const busy = g.phase === 'joining';
        return html`<div class="page">
            <div class="column" role="region" aria-label=${t('Join {room}', { room: name })}>
                <section class="card room-card">
                    <div class="head">
                        <aim-avatar .acc=${g.acc} .jid=${link.room} .name=${name} ?room=${true} nobadge></aim-avatar>
                        <div class="two">
                            <span class="room-name">${name}</span>
                            <span class="sub">${p?.inviter ? t('Invited by {who}', { who: p.inviter }) : link.room}</span>
                        </div>
                    </div>
                    ${p?.description ? html`<p class="caption">${p.description}</p>` : nothing}
                    ${p && (typeof p.members === 'number' || typeof p.online === 'number')
                        ? html`<div class="chips">
                              ${typeof p.online === 'number' ? html`<span class="chip online">${tn('{n} online', '{n} online', p.online)}</span>` : nothing}
                              ${typeof p.members === 'number' ? html`<span class="chip members">${tn('{n} member', '{n} members', p.members)}</span>` : nothing}
                          </div>`
                        : g.reading
                          ? html`<p class="caption reading">${t('Loading…')}</p>`
                          : nothing}
                </section>
                ${g.problem
                    ? html`<p class="line problem" role="alert">${icon('triangleAlert', 14)}${problemText(g.problem)}</p>`
                    : g.phase === 'left'
                      ? html`<p class="line status left" role="status">${t('You left the meeting.')}</p>`
                      : nothing}
                ${elsewhere
                    ? html`<a class="btn elsewhere" href=${elsewhere.href} rel="noopener noreferrer"
                          >${elsewhere.web ? t('Open it there') : t('Open in an XMPP app')}</a
                      >`
                    : nothing}
                ${noGuests
                    ? nothing
                    : html`<label class="field">
                          <span>${t('Your name')}</span>
                          <input
                              id="guest-name"
                              type="text"
                              autocomplete="nickname"
                              maxlength=${GUEST_NAME_MAX}
                              .value=${g.name}
                              ?disabled=${busy}
                              @input=${(e: Event) => g.setName((e.target as HTMLInputElement).value)}
                              @keydown=${(e: KeyboardEvent) => {
                                  if (e.key === 'Enter' && g.canJoin) void g.join();
                              }}
                          />
                      </label>`}
                <div class="ways">
                    ${noGuests
                        ? nothing
                        : html`<button type="button" class="btn join-guest" ?disabled=${!g.canJoin || busy} @click=${() => void g.join()}>
                              ${busy ? t('Joining…') : g.phase === 'left' ? t('Join again') : t('Join as guest')}
                          </button>`}
                    ${g.checking && !noGuests
                        ? html`<p class="line status checking" role="status"><span class="spinner" aria-hidden="true"></span>${t('Checking your browser…')}</p>`
                        : nothing}
                    <button type="button" class="btn ${noGuests && !elsewhere ? '' : 'second'} sign-in" ?disabled=${busy} @click=${() => this.#away('guest-sign-in')}>${t('Sign in')}</button>
                    <button type="button" class="btn second create" ?disabled=${busy} @click=${() => this.#away('guest-register')}>${t('Create an account')}</button>
                </div>
                ${noGuests ? nothing : html`<p class="note">${icon('lockOpen', 14)}${t('Guests are not end-to-end encrypted')}</p>`}
            </div>
        </div>`;
    }

    /**
     * The open text channel's row while libtacky lists none for it
     * (`guestChannelEntry`): the channel and its field drawn at once, not
     * "Loading…" until a first message makes the row.
     */
    #channelRow(name: string): ChatEntry | null {
        const g = this.#g;
        const open = this.store.state.openChat;
        if (g.phase !== 'in' || !g.text || !/\?join$/.test(open) || roomOf(open).toLowerCase() !== g.text) {
            this.#standIn = null;
            return null;
        }
        const was = this.#standIn;
        if (was && was.acc === g.acc && was.jid === open && was.name === name && was.nick === g.name) return was;
        return (this.#standIn = { ...guestChannelEntry(g.acc, g.text, name, g.name), jid: open });
    }

    /** Sign in or create an account: the session dropped, the link to the shell. */
    #away(kind: 'guest-sign-in' | 'guest-register') {
        const server = this.#g.link ? this.#g.link.room.split('@')[1] ?? '' : '';
        this.dispatchEvent(new CustomEvent(kind, { bubbles: true, composed: true, detail: { server } }));
    }

    #shell() {
        const g = this.#g;
        const s = this.store.state;
        const name = g.preview?.name || g.link?.room.split('@')[0] || '';
        const key = g.voice ? gridKey(g.acc, g.voice) : '';
        const call = key ? groupCallGrid(this.store).call(key) : null;
        const chat = s.chats.find((c) => sameChat(c, g.acc, s.openChat)) ?? this.#channelRow(name);
        const pane = this.pane || (g.voiceAsked ? 'call' : 'chat');
        return html`<div class="shell">
            <header class="bar">
                <span class="room-name" data-testid="guest-room">${name}</span>
                <span class="me"><span class="who">${g.name}</span><span class="guest-mark">${t('Guest')}</span></span>
                ${g.reconnecting ? html`<span class="e2ee reconnecting" role="status">${t('Reconnecting…')}</span>` : nothing}
                <span class="e2ee">${icon('lockOpen', 14)}<span class="words">${t('Not end-to-end encrypted')}</span></span>
                <button type="button" class="btn btn--danger leave" title=${t('Leave')} @click=${() => void g.leave()}>
                    ${icon('logout', 16)}<span class="words">${t('Leave')}</span>
                </button>
            </header>
            ${g.voice
                ? html`<div class="tabs" role="tablist">
                      <button type="button" role="tab" class="tab-call" aria-selected=${pane === 'call' ? 'true' : 'false'} @click=${() => (this.pane = 'call')}>${t('Voice channel')}</button>
                      <button type="button" role="tab" class="tab-chat" aria-selected=${pane === 'chat' ? 'true' : 'false'} @click=${() => (this.pane = 'chat')}>${t('Text channel')}</button>
                  </div>`
                : nothing}
            <div class="body" data-pane=${g.voice ? pane : 'chat'} data-voice=${call || g.voiceAsked ? 'on' : 'idle'}>
                ${g.voice
                    ? html`<section class="call" aria-label=${t('Voice channel')}>
                          ${call
                              ? html`<aim-group-call-view .store=${this.store} .key=${key}></aim-group-call-view>`
                              : muxVoice(this.store).none
                                ? html`<p class="waiting">${notHere()}</p>`
                                : g.voiceAsked
                                ? html`<p class="waiting">${t('Connecting…')}</p>`
                                : html`<button type="button" class="btn join-voice" @click=${() => {
                                      this.pane = 'call';
                                      void g.joinVoice();
                                  }}>
                                      ${icon('volumeUp', 16)}<span>${t('Join voice')}</span>
                                  </button>`}
                      </section>`
                    : nothing}
                <section class="channel" aria-label=${t('Text channel')}>
                    ${chat
                        ? html`<aim-chat-view
                              .store=${this.store}
                              .acc=${g.acc}
                              .chat=${chat}
                              .messages=${s.messages}
                              .transfers=${s.transfers}
                              .uploads=${s.uploads}
                              .staged=${s.staged}
                              .goneFiles=${s.goneFiles}
                              .localShots=${s.localShots}
                              .direct=${s.direct}
                              @load-attachment=${(e: CustomEvent<{ url: string; mime: string; size?: number }>) =>
                                  this.store.loadAttachment(e.detail.url, e.detail.mime, e.detail.size)}
                              @open-attachment=${(e: CustomEvent<{ url: string; mime: string; kind?: string; from?: PlayFrom }>) =>
                                  viewAttachment(this.store, e.detail.url, e.detail.mime, e.detail.kind, e.detail.from) ||
                                  void openOrSave(this.store, { url: e.detail.url, mime: e.detail.mime })}
                          ></aim-chat-view>`
                        : g.text
                          ? html`<p class="waiting">${t('Loading…')}</p>`
                          : html`<p class="waiting no-channel" role="status">${t('No text channel here is open to guests.')}</p>`}
                </section>
            </div>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-guest': AimGuest;
    }
}
