import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { directLockLabel, isMtproto, isMtprotoDirect, mtproto, mtprotoDevice, mtprotoPeer, stateText, ttlLabel, ttlShort } from '../state/mtproto.js';
import { details } from '../state/details.js';
import { registerComposerGate } from './composer-gates.js';
import { contribute } from './menus.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { experimentalBadge, experimentalBadgeStyles } from './mtproto-direct.js';
import { secretLock, secretLockStyles } from './secret-lock.js';
import './e2e-key-sheet.js';

/**
 * A Telegram secret chat's bar under the chat header (design §5): the
 * padlock with the plane and "Telegram secret chat" with where it stands
 * -- waiting for the peer, end-to-end encrypted, ended -- then, while it is
 * ready, the self-destruct timer (a tap picks one of Telegram's: off, 5 s
 * ... 1 week) and the encryption key (the sheet with the picture, the hex
 * and the emoji to compare with the peer's Telegram). In the plain
 * notice's slim style, as the contact request's bar is.
 *
 * A Telegram-style secret chat with an XMPP contact (the direct mode) says
 * so, wears the "Experimental" badge, names the peer's device, and shows
 * whether the user has compared the key -- the lock yellow until then,
 * green after, a tap opening the key to compare: no blind trust.
 */
@customElement('aim-e2e-bar')
export class AimE2eBar extends LitElement {
    static override styles = [
        sharedStyles,
        experimentalBadgeStyles,
        secretLockStyles,
        css`
            :host {
                display: contents;
            }

            .bar {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 32px;
                padding: 2px var(--gutter);
                font-size: var(--font-size-small);
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
                color: var(--text-dim);
            }

            .glyph {
                display: inline-flex;
                flex: 0 0 auto;
                color: var(--text-dim);
            }

            .bar[data-state='ready'] .glyph {
                color: var(--positive);
            }

            .what {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .label {
                color: var(--text-primary);
            }

            .bar[data-state='ended'] .label {
                text-decoration: line-through;
            }

            .act {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                flex: 0 0 auto;
                min-height: 28px;
                padding: 0 6px;
                border: 0;
                border-radius: var(--radius-control);
                background: none;
                color: var(--text-dim);
                font: inherit;
                cursor: pointer;
            }

            .act:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .act.on {
                color: var(--accent);
            }

            .verify .short {
                white-space: nowrap;
            }

            /*
             * A Telegram-style chat on a phone, once ready: the header's line
             * says the kind, so the bar keeps the badge and the verification
             * whole rather than an ellipsis of words.
             */
            @media (max-width: 520px) {
                .bar[data-direct][data-state='ready'] .what-text {
                    display: none;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ attribute: false }) chat!: ChatEntry;

    /** What the header calls the contact. */
    @property({ type: String }) name = '';

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = mtproto(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        if (!this.chat || !isMtproto(this.chat)) return nothing;
        const ctl = mtproto(this.store);
        const info = ctl.info(this.acc, this.chat.jid);
        const state = info.state;
        const ready = state === 'ready';
        const direct = isMtprotoDirect(this.chat) || info.direct;
        const words = stateText(state, this.name, info.owner, direct, info.reason);
        const device = direct ? mtprotoDevice(this.chat, info) : '';
        return html`<div class="bar" role="status" data-state=${state || 'unknown'} ?data-direct=${direct}>
            <span class="glyph">${icon('secretChat', 16)}</span>
            ${direct ? experimentalBadge() : nothing}
            <span class="what"
                ><span class="what-text"><span class="label">${direct ? t('Telegram-style secret chat') : t('Telegram secret chat')}</span>${words
                    ? html` · <span class="state">${words}</span>`
                    : nothing}${device ? html` · <span class="device">${t('on {device}', { device })}</span>` : nothing}</span
                ></span
            >
            ${ready && direct
                ? html`<button
                      class="act verify ${info.verified ? 'on' : ''}"
                      data-verified=${info.verified ? 'true' : 'false'}
                      title=${info.verified ? t('Key verified: you compared it with {name}', { name: this.name }) : t('Key not verified: compare it with {name}', { name: this.name })}
                      @click=${() => this.store.ui.open('mtproto-key', { acc: this.acc, chat: this.chat.jid, name: this.name })}
                  >
                      ${secretLock(info.verified ? 'manual' : 'untrusted', 14, directLockLabel(info.verified))}<span class="short">${info.verified ? t('Verified') : t('Not verified')}</span>
                  </button>`
                : nothing}
            ${ready
                ? html`<button
                          class="act ttl ${info.ttl ? 'on' : ''}"
                          title=${t('Self-destruct timer: {time}', { time: ttlLabel(info.ttl) })}
                          aria-haspopup="menu"
                          @click=${(e: MouseEvent) => {
                              const r = (e.currentTarget as Element).getBoundingClientRect();
                              ctl.ttlMenu(this.acc, this.chat.jid, { x: r.left, y: r.bottom + 4 });
                          }}
                      >
                          ${icon('timer', 16)}${info.ttl ? html`<span class="short">${ttlShort(info.ttl)}</span>` : nothing}<span class="sr-only"
                              >${t('Self-destruct timer')}</span
                          >
                      </button>
                      <button
                          class="act key"
                          title=${t('Encryption key')}
                          @click=${() => this.store.ui.open('mtproto-key', { acc: this.acc, chat: this.chat.jid, name: this.name })}
                      >
                          ${icon('fingerprint', 16)}<span class="sr-only">${t('Encryption key')}</span>
                      </button>`
                : nothing}
        </div>`;
    }
}

/**
 * The composer of a Telegram secret chat that is not ready: the offer to
 * answer (Decline, Accept), the request waiting for the peer, or the chat
 * that ended (Delete chat). Nothing goes out until it is ready.
 */
registerComposerGate(({ store, acc, chat }) => {
    if (!isMtproto(chat)) return null;
    const state = mtproto(store).info(acc, chat.jid).state;
    if (state === 'ready' || state === '') return null;
    return html`<aim-e2e-gate .store=${store} .acc=${acc} .chat=${chat}></aim-e2e-gate>`;
});

@customElement('aim-e2e-gate')
export class AimE2eGate extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                justify-content: space-between;
                gap: 8px 12px;
                padding: 12px 16px;
                border-top: var(--hairline-width, 1px) solid var(--hairline);
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .buttons {
                display: flex;
                gap: 6px;
                margin-left: auto;
            }

            .btn {
                flex: 0 0 auto;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ attribute: false }) chat!: ChatEntry;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = mtproto(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const ctl = mtproto(this.store);
        const jid = this.chat.jid;
        const name = this.chat.name || mtprotoPeer(this.chat);
        const info = ctl.info(this.acc, jid);
        const state = info.state;
        const direct = isMtprotoDirect(this.chat) || info.direct;
        const device = direct ? mtprotoDevice(this.chat, info) : '';
        if (state === 'offered') {
            return html`<span class="why"
                    >${direct
                        ? device
                            ? t('{name} invites you to a Telegram-style secret chat from {device}', { name, device })
                            : t('{name} invites you to a Telegram-style secret chat', { name })
                        : t('{name} invites you to a Telegram secret chat', { name })}</span
                >
                <span class="buttons">
                    <button class="btn btn--quiet decline" @click=${() => void ctl.decline(this.acc, jid)}>${t('Decline')}</button>
                    <button class="btn accept" @click=${() => void ctl.accept(this.acc, jid)}>${t('Accept')}</button>
                </span>`;
        }
        if (state === 'requested') {
            return html`<span class="why"
                    >${direct
                        ? t('Waiting for {name} to accept on {device}. The device has to be online.', { name, device: device || name })
                        : t('Waiting for {name} to accept. They get the request when they open Telegram.', { name })}</span
                >
                <span class="buttons">
                    <button class="btn btn--quiet cancel" @click=${() => void ctl.end(this.acc, jid, name)}>${t('Cancel')}</button>
                </span>`;
        }
        return html`<span class="why"
                >${direct && info.reason === 'lost' ? t('This secret chat has ended: {name}’s device no longer has it.', { name }) : t('This secret chat has ended.')}</span
            >
            <span class="buttons">
                <button class="btn btn--quiet forget" @click=${() => void ctl.forget(this.acc, jid, name)}>${t('Delete chat')}</button>
            </span>`;
    }
}

/** What a Telegram secret chat's header and row menus offer. */
function secretEntries(acc: string, chat: ChatEntry, store: Store, header: boolean) {
    if (!isMtproto(chat)) return [];
    const ctl = mtproto(store);
    const info = ctl.info(acc, chat.jid);
    const name = chat.name || mtprotoPeer(chat);
    if (info.state === 'offered') {
        return [
            { label: t('Accept secret chat'), icon: 'check' as const, separator: true, run: () => void ctl.accept(acc, chat.jid) },
            { label: t('Decline'), icon: 'close' as const, run: () => void ctl.decline(acc, chat.jid) },
        ];
    }
    const ready = info.state === 'ready';
    const direct = isMtprotoDirect(chat) || info.direct;
    return [
        header &&
            ready && {
                label: direct ? t('Verify key…') : t('Encryption key…'),
                icon: 'fingerprint' as const,
                separator: true,
                run: () => store.ui.open('mtproto-key', { acc, chat: chat.jid, name }),
            },
        header &&
            ready && {
                label: t('Self-destruct timer: {time}', { time: ttlLabel(info.ttl) }),
                icon: 'timer' as const,
                run: () => {
                    const at = { x: innerWidth - 240, y: 64 };
                    ctl.ttlMenu(acc, chat.jid, at);
                },
            },
        ready && { label: t('Clear history…'), icon: 'trash' as const, separator: !header, run: () => void ctl.clearHistory(acc, chat.jid) },
        (ready || info.state === 'requested') && { label: t('End secret chat…'), icon: 'close' as const, danger: true, run: () => void ctl.end(acc, chat.jid, name) },
        { label: t('Delete secret chat…'), icon: 'trash' as const, danger: true, run: () => void ctl.forget(acc, chat.jid, name) },
    ];
}

contribute('chat-header', 120, ({ acc, chat }, store) => secretEntries(acc, chat, store, true));
contribute('chat-row', 160, ({ acc, chat }, store) => secretEntries(acc, chat, store, false));

/** "Start Telegram secret chat", on a Telegram contact whose gateway relays them. */
function startEntry(acc: string, jid: string, store: Store) {
    if (!mtproto(store).capable(acc, jid)) return null;
    return { label: t('Start Telegram secret chat'), icon: 'secretChat' as const, run: () => void mtproto(store).start(acc, jid) };
}

contribute('chat-header', 110, ({ acc, chat }, store) => [startEntry(acc, chat.jid, store)]);
contribute('chat-row', 155, ({ acc, chat }, store) => [startEntry(acc, chat.jid, store)]);
contribute('contact-info', 90, ({ acc, jid, kind }, store) => [(kind === 'contact' || kind === 'stranger') && startEntry(acc, jid, store)]);

/** The header's Details… on a secret chat is the contact's. */
export function openSecretDetails(store: Store, acc: string, chat: ChatEntry): void {
    details(store).open(acc, mtprotoPeer(chat), false);
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-e2e-bar': AimE2eBar;
        'aim-e2e-gate': AimE2eGate;
    }
}
