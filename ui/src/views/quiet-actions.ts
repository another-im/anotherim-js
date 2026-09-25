import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { blocking } from '../state/blocking.js';
import { MUTE_CHOICES, isMuted, mutes } from '../state/mute.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { registerComposerGate } from './composer-gates.js';
import { icon } from './icon.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import './sheet.js';

/*
 * Muting and blocking, from the menus (NOTIFY.md §2, §4): "Mute…" opens a
 * small sheet with the four durations, "Unmute" flips it back; "Block…"
 * asks first, "Unblock" does not; a blocked contact's composer gives way to
 * an Unblock button, and the Privacy card's "Blocked contacts…" lists them.
 */

/** The label of a mute choice, in words the menu can show. */
export function muteChoiceLabel(id: string): string {
    switch (id) {
        case '1h':
            return t('For 1 hour');
        case '8h':
            return t('For 8 hours');
        case '1d':
            return t('For 1 day');
        default:
            return t('Until I turn it back on');
    }
}

function muteEntry(acc: string, chat: ChatEntry, store: Store): MenuItem {
    if (isMuted(chat)) {
        return { label: t('Unmute'), icon: 'volumeUp', run: () => mutes(store).unmute(acc, chat.jid) };
    }
    return {
        label: t('Mute…'),
        icon: 'notificationsOff',
        run: () => store.ui.open('mute-chat', { acc, jid: chat.jid, name: chat.name || chat.jid }),
    };
}

contribute('chat-row', 155, ({ acc, chat }, store) => [muteEntry(acc, chat, store)]);
contribute('chat-header', 155, ({ acc, chat }, store) => [muteEntry(acc, chat, store)]);

function blockEntry(acc: string, jid: string, store: Store, name: string): MenuItem | false {
    const b = blocking(store);
    if (!b.supported(acc)) return false;
    if (b.isBlocked(acc, jid)) {
        return { label: t('Unblock'), icon: 'block', separator: true, run: () => b.unblock(acc, jid) };
    }
    return {
        label: t('Block…'),
        icon: 'block',
        danger: true,
        separator: true,
        run: () => void confirmBlock(store, acc, jid, name),
    };
}

export async function confirmBlock(store: Store, acc: string, jid: string, name: string): Promise<void> {
    const ok = await store.ui.confirm({
        title: t('Block {name}?', { name }),
        text: t('They will not be able to message or call you, and will not be told. You can unblock them any time.'),
        confirm: t('Block'),
        danger: true,
    });
    if (ok) blocking(store).block(acc, jid);
}

contribute('chat-row', 350, ({ acc, chat }, store) => [!chat.groupchat && blockEntry(acc, chat.jid, store, chat.name || chat.jid)]);
contribute('chat-header', 350, ({ acc, chat }, store) => [!chat.groupchat && blockEntry(acc, chat.jid, store, chat.name || chat.jid)]);
contribute('contact-details', 200, ({ acc, jid }, store) => {
    blocking(store).ensure(acc);
    return [blockEntry(acc, jid, store, jid)];
});

/** The composer of a blocked contact: nothing goes out until they are unblocked. */
registerComposerGate(({ store, acc, chat }) => {
    if (chat.groupchat || !blocking(store).isBlocked(acc, chat.jid)) return null;
    return html`<aim-blocked-gate .store=${store} .acc=${acc} .jid=${chat.jid}></aim-blocked-gate>`;
});

@customElement('aim-blocked-gate')
export class AimBlockedGate extends LitElement {
    static override styles = css`
        :host {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 12px 16px;
            border-top: var(--hairline-width, 1px) solid var(--hairline);
            color: var(--text-dim);
            font-size: var(--font-size-small);
        }
        .btn {
            flex: 0 0 auto;
        }
    `;
    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    @property() jid = '';

    override render() {
        return html`<span class="why">${t('You blocked this contact. They cannot message you.')}</span>
            <button class="btn btn--quiet unblock" @click=${() => this.store && blocking(this.store).unblock(this.acc, this.jid)}>
                ${t('Unblock')}
            </button>`;
    }
}

@customElement('aim-mute-sheet')
export class AimMuteSheet extends LitElement {
    static override styles = css`
        .choices {
            display: flex;
            flex-direction: column;
            gap: 8px;
            padding: 8px 0;
        }
        .choice {
            text-align: left;
        }
        .caption {
            color: var(--text-dim);
            font-size: var(--font-size-small);
        }
    `;
    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    @property() jid = '';
    @property() name = '';

    override render() {
        return html`<aim-sheet heading=${t('Mute {name}', { name: this.name || this.jid })}>
            <p class="caption">${t('No notifications and no sound from this chat. Unread counts keep moving.')}</p>
            <div class="choices">
                ${MUTE_CHOICES.map(
                    (c) => html`<button class="btn btn--quiet choice" data-choice=${c.id} @click=${() => this.#pick(c.until)}>
                        ${muteChoiceLabel(c.id)}
                    </button>`,
                )}
            </div>
        </aim-sheet>`;
    }

    #pick(until: number | 'never') {
        if (this.store) {
            mutes(this.store).mute(this.acc, this.jid, until);
            this.store.ui.closeKind('mute-chat');
        }
    }
}

registerSheet('mute-chat', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mute-sheet .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .name=${String(props.name ?? '')}></aim-mute-sheet>`;
});

@customElement('aim-blocked-sheet')
export class AimBlockedSheet extends LitElement {
    static override styles = css`
        ul {
            list-style: none;
            margin: 0;
            padding: 0;
        }
        li {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 10px 0;
            border-bottom: var(--hairline-width, 1px) solid var(--hairline);
        }
        .jid {
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .caption {
            color: var(--text-dim);
            font-size: var(--font-size-small);
        }
    `;
    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    @state() private tick = 0;
    #off: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        if (this.store) {
            const b = blocking(this.store);
            this.#off = b.subscribe(() => (this.tick += 1));
            void b.refresh(this.acc, 30_000);
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
    }

    override render() {
        const b = this.store ? blocking(this.store) : null;
        const list = b?.list(this.acc) ?? [];
        return html`<aim-sheet heading=${t('Blocked contacts')}>
            ${!b || !b.supported(this.acc)
                ? html`<p class="caption">${t('This server does not offer blocking (XEP-0191).')}</p>`
                : list.length
                  ? html`<ul>
                        ${list.map(
                            (jid) => html`<li>
                                <span class="jid">${jid}</span>
                                <button class="btn btn--quiet unblock" @click=${() => b.unblock(this.acc, jid)}>${t('Unblock')}</button>
                            </li>`,
                        )}
                    </ul>`
                  : html`<p class="caption">${t('Nobody is blocked.')}</p>`}
        </aim-sheet>`;
    }
}

registerSheet('blocked-contacts', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-blocked-sheet .store=${store} .acc=${acc}></aim-blocked-sheet>`;
});

/** The crossed bell a muted row shows in its marks. */
export function mutedMark(c: ChatEntry) {
    return isMuted(c) ? html`<span class="muted" title=${t('Muted')}>${icon('notificationsOff', 14)}</span>` : nothing;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-blocked-gate': AimBlockedGate;
        'aim-mute-sheet': AimMuteSheet;
        'aim-blocked-sheet': AimBlockedSheet;
    }
}
