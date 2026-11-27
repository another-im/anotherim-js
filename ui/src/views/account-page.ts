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
import './deltachat-card.js';
import './account-color-card.js';

/**
 * One account's settings, opened from the account menu's "Account
 * settings" (account-menu.ts) or from a right click or a long press on an
 * account in the account switcher. Out of Settings since 2026-10-27 (the
 * user: "all stuff related to connected accounts should go from settings to
 * the account menu - this is absolutely logical thing", and "We should move
 * *all* account (and online)-dependant things from Settings to the account
 * menu in header"): it was Settings, Accounts, an account's page. Settings
 * keeps what belongs to the installation; here is what belongs to one
 * account, kept by it or on its server:
 *
 *   Account (password, server, route; `aim-account-fields`), its push while
 *   the app is closed (`aim-account-push`, slotted in after the Account card
 *   and hidden while notifications are off), its Delta Chat
 *   (`aim-deltachat-card`, slotted after the push, shown while the server
 *   has a Delta Chat gateway), its blocklist (XEP-0191), the
 *   certificates accepted for it, Link a device, Tools (Stickers, Service
 *   discovery, XML console; the account menu's until the drawer,
 *   2026-11-23) and the danger zone (Disconnect, disable, remove) last.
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
        { card: 'deltachat', title: 'Delta Chat', subtitle: t('Reachable from Delta Chat at this address.') },
        { card: 'blocked', title: t('Blocked contacts'), subtitle: t('They cannot message or call you.') },
        { card: 'certificates', title: t('Certificates'), subtitle: t('Certificates you accepted although they could not be verified.') },
        { card: 'link-device', title: t('Link a device'), subtitle: t('Sign this account in on another device without typing the password there.') },
        { card: 'tools', title: t('Service discovery'), subtitle: t('Your server and its services.') },
        { card: 'tools', title: t('XML console'), subtitle: t('The account\'s raw traffic.') },
        { card: 'danger', title: t('Disconnect'), subtitle: t('Offline until you reconnect or set a status.') },
        { card: 'danger', title: t('Disable account'), subtitle: t('Stays on this device with its messages, but does not connect.') },
        { card: 'danger', title: t('Log out…'), subtitle: t('Deletes its local cache on this device. The account itself stays on the server.') },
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
        const sel = this.card === 'push' ? 'aim-account-push' : this.card === 'deltachat' ? 'aim-deltachat-card' : `.card.${CSS.escape(this.card)}`;
        // The name and the appearance are cards of their own element.
        const look = this.renderRoot.querySelector('aim-account-color');
        await look?.updateComplete;
        const el = this.renderRoot.querySelector<HTMLElement>(sel) ?? look?.shadowRoot?.querySelector<HTMLElement>(sel) ?? fields?.shadowRoot?.querySelector<HTMLElement>(sel) ?? null;
        el?.scrollIntoView?.({ block: 'start' });
    }

    override render() {
        const acc = this.acc;
        // An account removed meanwhile (#48): nothing of it to draw.
        if (!acc || !accountsState(this.store).listed(this.store.state.accounts).includes(acc)) return nothing;
        const name = ownPresence(this.store).name(acc) || shortJid(acc);
        return html`<aim-sheet data-sheet="account" heading=${name}>
            <p class="account-jid">${acc}</p>
            <aim-account-color .store=${this.store} .acc=${acc}></aim-account-color>
            <aim-account-fields .store=${this.store} .acc=${acc} @account-removed=${() => this.close()}>
                <aim-account-push .store=${this.store} .acc=${acc}></aim-account-push>
                <aim-deltachat-card .store=${this.store} .acc=${acc}></aim-deltachat-card>
            </aim-account-fields>
        </aim-sheet>`;
    }
}

/** `acc` the account (the one in front by default), `card` a card to scroll to. */
registerDialog('account', { surfaces: ['modal'], width: '640px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount ?? '');
    return html`<aim-account-page .store=${store} .acc=${acc} .card=${String(props.card ?? '')} .close=${close}></aim-account-page>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-account-page': AimAccountPage;
    }
}
