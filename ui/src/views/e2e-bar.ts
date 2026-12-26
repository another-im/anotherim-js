import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { isMtproto, isParked, mtproto, mtprotoPeer, secretChatLabel, stateText, ttlLabel, ttlShort } from '../state/mtproto.js';
import { details } from '../state/details.js';
import { deviceNames } from '../state/device-names.js';
import { gateStyles, registerComposerGate } from './composer-gates.js';
import { below, contribute } from './menus.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { chatBarStyles } from './chat-bar-styles.js';
import { kindLock, secretLockStyles } from './secret-lock.js';
import './e2e-key-sheet.js';
import { buildProtocols, shutWords } from '../state/build-protocols.js';

/**
 * A Telegram secret chat's bar under the chat header (design §5): the
 * blue lock (views/secret-lock.ts `kindLock`, dim until ready) and
 * "Telegram secret chat" with where it stands
 * -- waiting for the peer, end-to-end encrypted, ended -- then, while it is
 * ready, the self-destruct timer (a tap picks one of Telegram's: off, 5 s
 * ... 1 week) and the encryption key (the sheet with the picture, the hex
 * and the emoji to compare with the peer's Telegram). In the plain
 * notice's slim style, as the contact request's bar is.
 */
@customElement('aim-e2e-bar')
export class AimE2eBar extends LitElement {
    static override styles = [
        sharedStyles,
        secretLockStyles,
        chatBarStyles,
        css`
            .bar {
                gap: 8px;
                min-height: 32px;
                padding: 2px var(--gutter);
                color: var(--text-dim);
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
        const offs = [mtproto(this.store).subscribe(() => this.requestUpdate()), deviceNames(this.store).subscribe(() => this.requestUpdate())];
        this.#off = () => offs.forEach((off) => off());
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
        const ready = state === 'ready' && !buildProtocols(this.store).shut('mtproto');
        // The device of ours that owns it, by its client's name (state/device-names.ts).
        const owner = info.owner ? deviceNames(this.store).name(this.acc, `${this.acc.split('/')[0]}/${info.owner}`) || info.owner : '';
        const words = buildProtocols(this.store).shut('mtproto') ? shutWords(this.store, 'mtproto') : stateText(state, this.name, owner, info.reason);
        return html`<div class="bar" role="status" data-state=${state || 'unknown'}>
            <span class="glyph">${kindLock('telegram', 16, '', ready)}</span>
            <span class="what"
                ><span class="what-text"><span class="label">${secretChatLabel(info)}</span>${words
                    ? html` · <span class="state">${words}</span>`
                    : nothing}</span
                ></span
            >
            ${ready
                ? html`<button
                          class="act ttl ${info.ttl ? 'on' : ''}"
                          title=${t('Self-destruct timer: {time}', { time: ttlLabel(info.ttl) })}
                          aria-haspopup="menu"
                          @click=${(e: MouseEvent) => ctl.ttlMenu(this.acc, this.chat.jid, below(e.currentTarget as Element))}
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
    if (!isMtproto(chat) || buildProtocols(store).shut('mtproto')) return null;
    const state = mtproto(store).info(acc, chat.jid).state;
    if (state === 'ready' || state === '') return null;
    return html`<aim-e2e-gate .store=${store} .acc=${acc} .chat=${chat}></aim-e2e-gate>`;
});

@customElement('aim-e2e-gate')
export class AimE2eGate extends LitElement {
    static override styles = [
        sharedStyles,
        gateStyles,
        css`
            :host {
                flex-wrap: wrap;
                justify-content: space-between;
            }

            .buttons {
                display: flex;
                gap: 6px;
                margin-left: auto;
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
        if (state === 'offered') {
            return html`<span class="why">${t('{name} invites you to a Telegram secret chat', { name })}</span>
                <span class="buttons">
                    <button class="btn btn--quiet decline" @click=${() => void ctl.decline(this.acc, jid)}>${t('Decline')}</button>
                    <button class="btn accept" @click=${() => void ctl.accept(this.acc, jid)}>${t('Accept')}</button>
                </span>`;
        }
        if (state === 'requested') {
            return html`<span class="why">${t('Waiting for {name} to accept. They get the request when they open Telegram.', { name })}</span>
                <span class="buttons">
                    <button class="btn btn--quiet cancel" @click=${() => void ctl.end(this.acc, jid, name)}>${t('Cancel')}</button>
                </span>`;
        }
        return html`<span class="why">${isParked(info) ? t('Needs a newer app.') : t('This secret chat has ended.')}</span>
            <span class="buttons">
                <button class="btn btn--quiet forget" @click=${() => void ctl.forget(this.acc, jid, name)}>${t('Delete chat')}</button>
            </span>`;
    }
}

/** What a Telegram secret chat's header and row menus offer. */
function secretEntries(acc: string, chat: ChatEntry, store: Store, header: boolean) {
    if (!isMtproto(chat) || buildProtocols(store).lacks('mtproto')) return [];
    const ctl = mtproto(store);
    const info = ctl.info(acc, chat.jid);
    const name = chat.name || mtprotoPeer(chat);
    // Switched off: it can be turned down or deleted, nothing else.
    if (buildProtocols(store).off('mtproto')) {
        return info.state === 'offered'
            ? [{ label: t('Decline'), icon: 'close' as const, separator: true, run: () => void ctl.decline(acc, chat.jid) }]
            : [{ label: t('Delete secret chat…'), icon: 'trash' as const, danger: true, separator: true, run: () => void ctl.forget(acc, chat.jid, name) }];
    }
    if (info.state === 'offered') {
        return [
            { label: t('Accept secret chat'), icon: 'check' as const, separator: true, run: () => void ctl.accept(acc, chat.jid) },
            { label: t('Decline'), icon: 'close' as const, run: () => void ctl.decline(acc, chat.jid) },
        ];
    }
    const ready = info.state === 'ready';
    return [
        header &&
            ready && {
                label: t('Encryption key…'),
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
contribute('chat-row', 165, ({ acc, chat }, store) => secretEntries(acc, chat, store, false));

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
