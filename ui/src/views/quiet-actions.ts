import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { blocking } from '../state/blocking.js';
import { isPm } from '../state/muc-pm.js';
import { MUTE_CHOICES, isMutedByUser, mutes, roomNotifyMode } from '../state/mute.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { registerComposerGate } from './composer-gates.js';
import { icon } from './icon.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { settingsStyles } from './settings-rows.js';
import './sheet.js';

/*
 * Muting and blocking, from the menus (NOTIFY.md §2, §4): "Mute…" opens a
 * small sheet with the four durations, "Unmute" flips it back; "Block…"
 * asks first, "Unblock" does not; a blocked contact's composer gives way to
 * an Unblock button, and the Privacy card's "Blocked contacts…" lists them.
 */

/** The label of a mute choice, in words the menu can show. */
function muteChoiceLabel(id: string): string {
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

/**
 * Unmute for a chat the user muted (`isMutedByUser`: a room at its default,
 * muted with mentions through, is not one and gets Mute…, which quiets it
 * outright), Mute… for the rest.
 */
function muteEntry(acc: string, chat: ChatEntry, store: Store): MenuItem {
    if (isMutedByUser(chat)) {
        return { label: t('Unmute'), icon: 'volumeUp', run: () => mutes(store).unmute(acc, chat.jid) };
    }
    return {
        label: t('Mute…'),
        icon: 'notificationsOff',
        run: () => store.ui.open('mute-chat', { acc, jid: chat.jid, name: chat.name || chat.jid }),
    };
}

/**
 * A room's other alerting mode beside Mute… (`roomNotifyMode`): on every
 * message (the chat list's bell, `notify` `all`) it offers "Mentions only",
 * on mentions only "Every message"; a muted room has Unmute alone, which
 * lands on mentions only.
 *
 * Every message is the state a timed mute's lapse left rooms in before
 * libtacky rc4, and what the Qt app's Unmute still writes, with every
 * message of the room pushed and alerted since the room is then on neither
 * mute list (the user, 2026-10-16: "I still receiving notifications from
 * muc"). Mentions only is a room's default, which `chats unmute` restores
 * since rc4; every message is `notify set -muted 0` (`Mutes.everyMessage`).
 */
export function roomModeEntry(acc: string, chat: ChatEntry, store: Store): MenuItem | false {
    switch (roomNotifyMode(chat)) {
        case 'every':
            return { label: t('Mentions only'), icon: 'notifications', run: () => mutes(store).unmute(acc, chat.jid) };
        case 'mentions':
            return { label: t('Every message'), icon: 'notifications', run: () => mutes(store).everyMessage(acc, chat.jid) };
        default:
            return false;
    }
}

contribute('chat-row', 155, ({ acc, chat }, store) => [muteEntry(acc, chat, store), roomModeEntry(acc, chat, store)]);
contribute('chat-header', 155, ({ acc, chat }, store) => [muteEntry(acc, chat, store), roomModeEntry(acc, chat, store)]);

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

// A contact's only: not a room, nor one of its occupants in a private message.
contribute('chat-row', 350, ({ acc, chat }, store) => [!chat.groupchat && !isPm(chat) && blockEntry(acc, chat.jid, store, chat.name || chat.jid)]);
contribute('chat-header', 350, ({ acc, chat }, store) => [!chat.groupchat && !isPm(chat) && blockEntry(acc, chat.jid, store, chat.name || chat.jid)]);
// Contact info's More: muting the chat there is with them (Block is its own row at the end of the page).
contribute('contact-info', 155, ({ acc, chat, kind }, store) => [kind !== 'self' && !!chat && muteEntry(acc, chat, store)]);

/** The composer of a blocked contact: nothing goes out until they are unblocked. */
registerComposerGate(({ store, acc, chat }) => {
    if (chat.groupchat || !blocking(store).isBlocked(acc, chat.jid)) return null;
    return html`<aim-blocked-gate .store=${store} .acc=${acc} .jid=${chat.jid}></aim-blocked-gate>`;
});

@customElement('aim-blocked-gate')
export class AimBlockedGate extends LitElement {
    // sharedStyles carries .btn: the shadow root sees no other.
    static override styles = [
        sharedStyles,
        css`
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
        `,
    ];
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

/*
 * The two small sheets are drawn as the Preferences are (settings-rows.ts):
 * a card of rows, each row a whole-width button, so a duration to pick or a
 * contact to unblock reads like any other setting.
 */
@customElement('aim-mute-sheet')
export class AimMuteSheet extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            aim-sheet {
                --sheet-width: 420px;
                --sheet-body: var(--background);
            }
        `,
    ];
    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    @property() jid = '';
    @property() name = '';

    override render() {
        return html`<aim-sheet heading=${t('Mute {name}', { name: this.name || this.jid })}>
            <div class="settings">
                <section class="card" aria-label=${t('For how long')}>
                    <header>
                        <h3>${t('For how long')}</h3>
                        <p class="desc">${t('No notifications and no sound from this chat. Unread counts keep moving.')}</p>
                    </header>
                    <div class="rows">
                        ${MUTE_CHOICES.map(
                            (c) => html`<button type="button" class="row action choice" data-choice=${c.id} @click=${() => this.#pick(c.until)}>
                                <span class="text"><span class="title">${muteChoiceLabel(c.id)}</span></span>
                            </button>`,
                        )}
                    </div>
                </section>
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
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            aim-sheet {
                --sheet-width: 480px;
                --sheet-body: var(--background);
            }

            ul.rows {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            li.row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
            }

            .jid {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }
        `,
    ];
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
        const note = !b || !b.supported(this.acc) ? t('This server does not offer blocking (XEP-0191).') : list.length ? '' : t('Nobody is blocked.');
        return html`<aim-sheet heading=${t('Blocked contacts')}>
            <div class="settings">
                <section class="card" aria-label=${t('Blocked contacts')}>
                    <header>
                        <h3>${t('Blocked contacts')}</h3>
                        <p class="desc">${t('They cannot message or call you, and are not told.')}</p>
                    </header>
                    ${note
                        ? html`<div class="rows"><p class="row note caption">${note}</p></div>`
                        : html`<ul class="rows">
                              ${list.map(
                                  (jid) => html`<li class="row">
                                      <span class="jid">${jid}</span>
                                      <button class="btn btn--quiet unblock" @click=${() => b!.unblock(this.acc, jid)}>${t('Unblock')}</button>
                                  </li>`,
                              )}
                          </ul>`}
                </section>
            </div>
        </aim-sheet>`;
    }
}

registerSheet('blocked-contacts', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-blocked-sheet .store=${store} .acc=${acc}></aim-blocked-sheet>`;
});

/** The crossed bell a row the user muted shows in its marks (`isMutedByUser`: not a room at its default). */
export function mutedMark(c: ChatEntry) {
    return isMutedByUser(c) ? html`<span class="muted" title=${t('Muted')}>${icon('notificationsOff', 14)}</span>` : nothing;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-blocked-gate': AimBlockedGate;
        'aim-mute-sheet': AimMuteSheet;
        'aim-blocked-sheet': AimBlockedSheet;
    }
}
