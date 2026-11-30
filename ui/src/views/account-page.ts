import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { t } from '../i18n/index.js';
import { accountsState } from '../state/accounts.js';
import { ownPresence } from '../state/own-presence.js';
import { shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { settingsStyles } from './settings-rows.js';
import { registerDialog } from './sheets/registry.js';
import './sheet.js';
import './account-fields.js';
import './notifications-sheet.js';
import './quiet-actions.js';
import './account-color-card.js';

/**
 * One account's settings, opened from the account menu's "Account
 * settings" (account-menu.ts) or from a right click or a long press on an
 * account in the account switcher. Settings keeps what belongs to the
 * installation; here is what belongs to one
 * account, kept by it or on its server:
 *
 *   Account (password, server, route; `aim-account-fields`), its push while
 *   the app is closed (`aim-account-push`, slotted in after the Account card
 *   and hidden while notifications are off), its blocklist (XEP-0191), the
 *   certificates accepted for it, Link a device, Tools (Stickers, Service
 *   discovery, XML console) and the danger zone (Disconnect, disable,
 *   remove) last.
 *
 * The rest of an account is the drawer's (drawer.ts): My profile (the
 * picture, the cover, the name, the vCard, the people directory listing,
 * the devices it is online on, Encryption for its OMEMO keys and devices,
 * More's Connection info), Contacts and Calls.
 *
 * `card` names one of the page's cards (`accountCards`): the page opens
 * scrolled to it, which is how Settings' search lands here.
 */

/** One of the page's cards as Settings' search lists it: the card's class and its words. */
export interface AccountCard {
    card: string;
    title: string;
    subtitle: string;
}

/** Built when asked, so the words are in the catalogue in force. */
export function accountCards(): AccountCard[] {
    return [
        { card: 'account-name', title: t('Name'), subtitle: t('Your name for this account.') },
        { card: 'account-appearance', title: t('Appearance'), subtitle: t('Accent and background.') },
        { card: 'account', title: t('Account'), subtitle: t('Password, server and connection route.') },
        { card: 'push', title: t('Push'), subtitle: t('New messages, also while another.im is closed.') },
        { card: 'blocked', title: t('Blocked contacts'), subtitle: t('They cannot message or call you.') },
        { card: 'certificates', title: t('Certificates'), subtitle: t('Certificates you accepted although they could not be verified.') },
        { card: 'link-device', title: t('Link a device'), subtitle: t('Sign this account in on another device without typing the password there.') },
        { card: 'danger', title: t('Disconnect'), subtitle: t('The account is off the network for now: until you reconnect, set a status or restart the app') },
        { card: 'danger', title: t('Disable account'), subtitle: t('The account does not connect, even after the app restarts, until you enable it') },
        { card: 'danger', title: t('Log out…'), subtitle: t('Removes the account and its messages from this device. It stays on the server; sign in again.') },
    ];
}

@customElement('aim-account-page')
export class AimAccountPage extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 640px;
                --sheet-body: var(--background);
                --pad: var(--gutter);
            }

            aim-account-color {
                margin-bottom: var(--gap, 12px);
            }

            .account-jid {
                margin: -4px 0 12px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** A card to open scrolled to (`AccountCard.card`), '' for the top. */
    @property({ type: String }) card = '';

    /** Closes this sheet: after the account is removed there is nothing left to show. */
    @property({ attribute: false }) close: () => void = () => undefined;

    @state() private rev = 0;

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#off.push(accountsState(this.store).subscribe(bump), ownPresence(this.store).subscribe(bump));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    override async firstUpdated() {
        if (!this.card) return;
        // The fields' cards are drawn a step later, in their own root.
        const fields = this.renderRoot.querySelector('aim-account-fields');
        await fields?.updateComplete;
        // Push is an element of its own, slotted into the fields.
        const sel = this.card === 'push' ? 'aim-account-push' : `.card.${CSS.escape(this.card)}`;
        // The name and the appearance are cards of their own element.
        const look = this.renderRoot.querySelector('aim-account-color');
        await look?.updateComplete;
        const el = this.renderRoot.querySelector<HTMLElement>(sel) ?? look?.shadowRoot?.querySelector<HTMLElement>(sel) ?? fields?.shadowRoot?.querySelector<HTMLElement>(sel) ?? null;
        el?.scrollIntoView?.({ block: 'start' });
    }

    override render() {
        const acc = this.acc;
        // An account removed meanwhile: nothing of it to draw.
        if (!acc || !accountsState(this.store).listed(this.store.state.accounts).includes(acc)) return nothing;
        const name = ownPresence(this.store).name(acc) || shortJid(acc);
        return html`<aim-sheet data-sheet="account" heading=${name}>
            <p class="account-jid">${acc}</p>
            <aim-account-color .store=${this.store} .acc=${acc}></aim-account-color>
            <aim-account-fields .store=${this.store} .acc=${acc} @account-removed=${() => this.close()}>
                <aim-account-push .store=${this.store} .acc=${acc}></aim-account-push>
            </aim-account-fields>
        </aim-sheet>`;
    }
}

/** `acc` the account (the one in front by default), `card` a card to scroll to. */
/**
 * An account's page is Settings' own since 2026-11-29 (the user: "let it open the account in the settings; the
 * way back leads to the accounts"): asked for as a sheet, it is the Settings sheet opened at that account, under
 * Accounts, and this sheet is gone at once.
 */
registerDialog('account', { surfaces: ['modal'], width: '640px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount ?? '');
    queueMicrotask(() => {
        close();
        store.ui.open('preferences', { section: 'accounts', acc, card: String(props.card ?? '') });
    });
    return html``;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-account-page': AimAccountPage;
    }
}
