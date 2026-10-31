import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { accountsState } from '../state/accounts.js';
import { ownPresence } from '../state/own-presence.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { shortJid } from './format.js';
import './avatar.js';

/**
 * Which account a picker or a window lists, as one compact row in its
 * header: the account's small picture, its name as the chat list's header
 * shows it, and a chevron; a click (or Enter, Space) opens the app's own
 * menu with every account, its picture and the one shown ticked (the user,
 * 2026-10-31: "in forward ui, account selector is way too big -- should be a
 * foldable selector like <select> in html", and the design picked from
 * three: "a dropdown row in the header"). Nothing at all with one account.
 * The forward/new-chat/share/invite picker (chat-picker.ts) and the
 * Contacts window (contacts-sheet.ts) draw it; picking another account is a
 * `change` event whose `detail` is the account, `value` left to the owner.
 */
@customElement('aim-account-select')
export class AimAccountSelect extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                min-width: 0;
            }

            /* One account: nothing, not even an empty box in the header. */
            :host([hidden]) {
                display: none;
            }

            .account-select {
                display: flex;
                align-items: center;
                gap: 8px;
                max-width: 100%;
                height: 36px;
                padding: 0 6px;
                border-radius: var(--radius-control);
                color: var(--text-primary);
            }

            .account-select:hover,
            .account-select:focus-visible {
                background: var(--menu-hover);
            }

            .account-select aim-avatar {
                flex: none;
            }

            .account-select .name {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            .account-select .chev {
                display: grid;
                flex: none;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** The accounts to offer; the store's listed accounts when not given. */
    @property({ attribute: false }) accounts: string[] | null = null;
    /** The account shown. */
    @property({ type: String }) value = '';

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = this.store?.subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    /** The accounts offered, the one shown among them. */
    list(): string[] {
        const all = this.accounts ?? (this.store ? accountsState(this.store).listed(this.store.state.accounts) : []);
        return !this.value || all.includes(this.value) ? all : [...all, this.value];
    }

    /** An account as the chat list's header names it: our nickname, else the JID's local part. */
    #name(acc: string): string {
        return (this.store && ownPresence(this.store).name(acc)) || shortJid(acc);
    }

    /** The menu's entries: each account with its picture, the one shown ticked. */
    items(): MenuItem[] {
        return this.list().map((acc) => {
            const name = this.#name(acc);
            return {
                label: name,
                avatar: { acc, jid: acc, name },
                checked: acc === this.value,
                run: () => this.#pick(acc),
            };
        });
    }

    #pick(acc: string) {
        if (acc === this.value) return;
        this.dispatchEvent(new CustomEvent<string>('change', { detail: acc }));
    }

    #menu = (e: Event) => {
        // Under the row, as a button's menu opens (menus.ts below).
        const r = (e.currentTarget as Element).getBoundingClientRect();
        this.store.ui.menu({ x: r.left, y: r.bottom + 4, items: this.items() });
    };

    override willUpdate() {
        this.hidden = this.list().length < 2;
    }

    override render() {
        if (this.hidden) return nothing;
        const acc = this.value;
        const name = this.#name(acc);
        return html`<button
            type="button"
            class="account-select"
            data-acc=${acc}
            title=${acc}
            aria-haspopup="menu"
            @click=${this.#menu}
        >
            <span class="sr-only">${t('Account')}</span>
            <aim-avatar style="--size:24px" .acc=${acc} .jid=${acc} .name=${name}></aim-avatar>
            <span class="name">${name}</span>
            <span class="chev">${icon('keyboardArrowDown', 18)}</span>
        </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-account-select': AimAccountSelect;
    }
}
