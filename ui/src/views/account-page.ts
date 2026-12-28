import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { t } from '../i18n/index.js';
import { accountsState, stateText } from '../state/accounts.js';
import { accountSettings, encodeAvatar } from '../state/account-settings.js';
import { chosenAccountLabel, setAccountLabel } from '../state/account-color.js';
import { chatStyles } from '../state/chat-style.js';
import { presenceTone } from '../state/chat-actions.js';
import { icon, type IconName } from './icon.js';
import { presenceTones } from './chat-row-styles.js';
import { ui } from './primitives.js';
import { signInProtocolError } from '../state/sign-in-protocol.js';
import { profileHeadStyles, TileWords, tileWordStyles } from './profile-head.js';
import './avatar.js';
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
 * picture, the cover, the name, the vCard,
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
    /** More words the search finds the row by: the card's own rows. */
    keywords?: string;
}

/** Built when asked, so the words are in the catalogue in force. */
export function accountCards(): AccountCard[] {
    return [
        { card: 'account-name', title: t('Name'), subtitle: t('Your name for this account.') },
        { card: 'account-appearance', title: t('Appearance'), subtitle: t('Accent and background.') },
        { card: 'account', title: t('Account'), subtitle: t('Password, server and connection route.') },
        { card: 'push', title: t('Push'), subtitle: t('Also while another.im is closed') },
        // The account's privacy choices (libtacky issue #88), synced to its devices.
        {
            card: 'strangers',
            title: t('Unknown users'),
            subtitle: t('Accept messages from strangers'),
            keywords: `${t('Send messages to strangers')} ${t('Privacy')}`,
        },
        {
            card: 'seen',
            title: t('What the people you talk to see'),
            subtitle: t('Read receipts, typing, last seen'),
            keywords: `${t('Read receipts')} ${t('…in public rooms')} ${t('Typing indicator')} ${t('Last seen time')} ${t('Privacy')}`,
        },
        { card: 'privacy-sync', title: t("Don't sync privacy choices"), subtitle: '', keywords: t('Privacy') },
        // Where it says anything alone (WorkspaceSync.offered).
        { card: 'workspace-sync', title: t('Sync workspaces'), subtitle: t("With this account's other devices") },
        { card: 'blocked', title: t('Blocked contacts'), subtitle: t('They cannot message or call you.') },
        { card: 'certificates', title: t('Certificates'), subtitle: t('Accepted without verification') },
        { card: 'link-device', title: t('Link a device'), subtitle: t('Sign in on another device with a code') },
        { card: 'danger', title: t('Disconnect'), subtitle: t('Until you reconnect or restart the app') },
        { card: 'danger', title: t('Disable account'), subtitle: t('Stays offline until you enable it') },
        { card: 'danger', title: t('Log out…'), subtitle: t('Deletes its messages and keys here') },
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
        // Or one row of a card, by its class (the sign-in protocol's switch, `sasl2`): brought to the middle.
        const row = el ? null : (fields?.shadowRoot?.querySelector<HTMLElement>(`.${CSS.escape(this.card)}`)?.closest<HTMLElement>('.row, label') ?? null);
        if (row) row.scrollIntoView?.({ block: 'center' });
        else el?.scrollIntoView?.({ block: 'start' });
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

/**
 * The head of an account's page in Settings (preferences.ts, under
 * Accounts), drawn as My profile's head is (profile-head.ts), since it is
 * the same person seen from the other side (the user, 2026-11-29): the
 * account's picture, a tap (the pencil "Edit" on hover) choosing a new one
 * as My profile's does; its name, renamed in place (`setAccountLabel`;
 * until one is given, the name its vCard publishes, else the address's
 * local part); the address, dim; its state or presence. Under it two
 * tiles, My profile and Connection info. The page's cards follow it
 * (account-color-card.ts, account-fields.ts).
 */
@customElement('aim-account-head')
export class AimAccountHead extends LitElement {
    static override styles = [
        sharedStyles,
        presenceTones,
        ui,
        profileHeadStyles,
        tileWordStyles,
        css`
            :host {
                display: block;
                margin-bottom: 16px;
            }

            /* The picture is a button: a new one on a tap, the pencil over it on hover and focus. */
            .picture .tap {
                position: relative;
                overflow: hidden;
            }

            .picture .edit-mark {
                position: absolute;
                inset: 0;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 2px;
                border-radius: 50%;
                background: rgb(0 0 0 / 45%);
                color: #fff;
                font-size: var(--font-size-small);
                font-weight: 600;
                opacity: 0;
                transition: opacity 140ms;
            }

            .picture .tap:hover:not(:disabled) .edit-mark,
            .picture .tap:focus-visible .edit-mark {
                opacity: 1;
            }

            /* Touch has no hover: the pencil alone, small, at the foot. */
            @media (hover: none) {
                .picture .edit-mark {
                    inset: auto 0 0;
                    height: 30%;
                    border-radius: 0;
                    opacity: 1;
                }

                .picture .edit-mark .word {
                    display: none;
                }
            }

            .line.jid {
                unicode-bidi: isolate;
            }

            .line.stopped {
                white-space: normal;
                text-align: center;
            }
        `,
    ];

    protected readonly tileWords = new TileWords(this);

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private rev = 0;

    /** The name being edited: the text so far, else null. */
    @state() private renaming: string | null = null;

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#off.push(accountsState(this.store).subscribe(bump), ownPresence(this.store).subscribe(bump), accountSettings(this.store, this.acc).subscribe(bump), chatStyles(this.store).subscribe(bump));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    override render() {
        void this.rev;
        const acc = this.acc;
        if (!acc) return nothing;
        const own = ownPresence(this.store);
        const a = accountsState(this.store);
        const chosen = chosenAccountLabel(this.store, acc);
        const name = chosen || this.#published();
        const online = a.connState(acc) === 'connected';
        const line = online ? own.line(acc) : stateText(a.connState(acc), a.enabled(acc), a.known(acc), a.routeKind(acc));
        const tone = online ? presenceTone(own.of(acc).show) : '';
        const tile = (cls: string, glyph: IconName, word: string, run: () => void) =>
            html`<button type="button" class="tile ${cls}" @click=${run}>${icon(glyph, 22)}<span class="word">${word}</span></button>`;
        return html`<div class="head account-name">
                ${this.#picture(name)} ${this.#name(name, chosen)}
                <bdi class="line jid" dir="ltr">${acc}</bdi>
                ${line ? html`<span class="line status-line ${tone ? `tone-${tone}` : ''}">${line}</span>` : nothing}
                ${a.signInStopped(acc) ? html`<span class="line tone-bad stopped" role="status">${signInProtocolError({ code: 'DOWNGRADE_REFUSED' })}</span>` : nothing}
            </div>
            <div class="tiles actions">
                ${tile('my-profile', 'person', t('My profile'), () => this.store.ui.open('contact-info', { acc, jid: acc }))}
                ${tile('connection-info', 'globe', t('Connection info'), () => this.store.ui.open('server-info', { acc }))}
            </div>`;
    }

    /** The name shown until one is given: the vCard's, else the address's local part. */
    #published(): string {
        return ownPresence(this.store).name(this.acc) || shortJid(this.acc);
    }

    /** The picture, a tap choosing a new one (My profile's way: encoded here, published by libtacky). */
    #picture(name: string) {
        const s = accountSettings(this.store, this.acc);
        const busy = s.avatarBusy;
        return html`<div class="picture own ${busy ? 'busy' : ''}">
                <button class="tap" type="button" title=${t('Choose a picture')} aria-label=${t('Choose a picture')} ?disabled=${busy} @click=${this.#choose}>
                    <aim-avatar .acc=${this.acc} .jid=${this.acc} .name=${name}></aim-avatar>
                    <span class="edit-mark" aria-hidden="true">${icon('edit', 20)}<span class="word">${t('Edit')}</span></span>
                </button>
                <input class="sr-only" type="file" accept="image/png,image/jpeg,image/gif,image/webp" tabindex="-1" aria-hidden="true" @change=${this.#picked} />
            </div>
            ${s.avatarStatus ? html`<p class="avatar-status ${s.avatarError ? 'error' : ''}" role="status">${s.avatarStatus}</p>` : nothing}`;
    }

    #choose() {
        this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')?.click();
    }

    async #picked(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (file) await this.takePicture(file);
    }

    /** A picture picked as the account's. Public for the tests, which have no chooser. */
    async takePicture(file: Blob): Promise<void> {
        const s = accountSettings(this.store, this.acc);
        try {
            s.publishAvatar(await encodeAvatar(file));
        } catch (err) {
            s.avatarUnreadable(err instanceof Error ? err.message : '');
        }
    }

    /**
     * The name as a button that renames the account in place, the pencil on
     * hover and focus, and the field while it does; emptied, the account
     * goes back to its published name (the field's placeholder).
     */
    #name(name: string, chosen: string) {
        if (this.renaming === null) {
            return html`<h2 class="name">
                <button
                    type="button"
                    class="rename"
                    title=${t('Rename')}
                    @click=${() => this.#startRename(chosen)}
                    @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'F2') {
                            e.preventDefault();
                            this.#startRename(chosen);
                        }
                    }}
                >
                    <span class="name-text">${name}</span><span class="pencil-mark" aria-hidden="true">${icon('edit', 16)}</span>
                </button>
            </h2>`;
        }
        return html`<input
            class="name-input"
            type="text"
            autocomplete="off"
            spellcheck="false"
            maxlength="64"
            aria-label=${t('Name')}
            placeholder=${this.#published()}
            .value=${this.renaming}
            @input=${(e: Event) => (this.renaming = (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    void this.#saveRename(chosen);
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.#endRename();
                }
            }}
            @blur=${() => void this.#saveRename(chosen)}
        />`;
    }

    #startRename(current: string) {
        this.renaming = current;
        void this.updateComplete.then(() => {
            const input = this.renderRoot.querySelector<HTMLInputElement>('.name-input');
            input?.focus();
            input?.select();
        });
    }

    #endRename() {
        this.renaming = null;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>('.rename')?.focus());
    }

    /** Write the name when it changed; a blur after Enter or Escape finds nothing to do. */
    async #saveRename(current: string) {
        if (this.renaming === null) return;
        const text = this.renaming.replace(/\s+/g, ' ').trim();
        this.#endRename();
        if (text === current) return;
        const err = await setAccountLabel(this.store, this.acc, text);
        if (err) this.store.ui.toast(err);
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
        'aim-account-head': AimAccountHead;
    }
}
