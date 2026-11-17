import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { deltaChat, joinStepWords } from '../state/deltachat.js';
import { reason } from '../state/reason.js';
import { contribute } from './menus.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { shield } from './shield.js';
import './deltachat-sheets.js';

/**
 * SecureJoin's line in a Delta Chat chat (state/deltachat.ts): after a join
 * (or while someone joins with our invite) the chat with the contact, or
 * the group's room, says "Verifying…", then "Verified" or "Could not
 * verify", in the plain notice's slim style under the header; the last two
 * have a close button. Nothing at all while no SecureJoin ran here.
 *
 * And Delta Chat's menu entries: Invite to Delta Chat on a gateway
 * contact's or room's header and row menus (a room's invite is the
 * group's), Rename group… on a gateway room's header (its picture is the
 * room details' own, state/room-picture.ts),
 * Join a Delta Chat invite in the pencil's menu, while the account's server
 * has the gateway.
 */
@customElement('aim-securejoin-bar')
export class AimSecurejoinBar extends LitElement {
    static override styles = [
        sharedStyles,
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

            .what {
                flex: 1;
                min-width: 0;
            }

            .bar.failed .what {
                color: var(--negative, var(--text-dim));
            }

            .close {
                display: grid;
                place-items: center;
                width: 24px;
                height: 24px;
                border-radius: 50%;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';

    @state() private rev = 0;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = deltaChat(this.store).subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const step = deltaChat(this.store).joinStep(this.acc, this.jid);
        if (!step) return nothing;
        return html`<div class="bar securejoin ${step}" role="status">
            ${shield(step === 'verified' ? 'verified' : step === 'failed' ? 'refused' : 'unchecked', 'solid', 16)}
            <span class="what">${joinStepWords(step)}</span>
            ${step === 'verifying'
                ? nothing
                : html`<button type="button" class="close" title=${t('Close')} @click=${() => deltaChat(this.store).clearJoin(this.acc, this.jid)}>
                      ${icon('close', 16)}<span class="sr-only">${t('Close')}</span>
                  </button>`}
        </div>`;
    }
}

/** The bare JID a chat row stands for. */
function bareOf(chat: ChatEntry): string {
    return chat.jid.replace(/\?join$/, '').split('/')[0] ?? chat.jid;
}

function inviteEntry(acc: string, chat: ChatEntry, store: Store, separator: boolean) {
    const dc = deltaChat(store);
    const jid = bareOf(chat);
    if (!dc.isGatewayJid(acc, jid)) return [];
    const room = dc.isGroup(acc, jid);
    return [
        {
            label: t('Invite to Delta Chat'),
            icon: 'qrCode' as const,
            separator,
            run: () => store.ui.open('deltachat-invite', room ? { acc, room: jid } : { acc }),
        },
    ];
}

/** Rename a group: Delta Chat's name change mail to every member, the room renamed at the gateway. */
async function renameGroup(store: Store, acc: string, room: string, current: string): Promise<void> {
    const name = await store.ui.prompt({ title: t('Rename group'), label: t('Name'), value: current, confirm: t('Rename') });
    if (name === null || !name.trim() || name.trim() === current) return;
    try {
        await deltaChat(store).renameGroup(acc, room, name);
    } catch (err) {
        store.ui.toast(reason(err), 5000);
    }
}

contribute('chat-header', 125, ({ acc, chat }, store) => {
    const dc = deltaChat(store);
    const jid = bareOf(chat);
    if (!dc.isGroup(acc, jid)) return inviteEntry(acc, chat, store, true);
    return [
        ...inviteEntry(acc, chat, store, true),
        { label: t('Rename group…'), icon: 'edit' as const, run: () => void renameGroup(store, acc, jid, chat.name || '') },
    ];
});

contribute('chat-row', 165, ({ acc, chat }, store) => inviteEntry(acc, chat, store, false));

contribute('compose', 125, (_ctx, store) => {
    const acc = store.state.activeAccount;
    if (!acc || !deltaChat(store).available(acc)) return [];
    return [{ label: t('Join a Delta Chat invite…'), icon: 'qrScan' as const, run: () => store.ui.open('deltachat-join', { acc }) }];
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-securejoin-bar': AimSecurejoinBar;
    }
}
