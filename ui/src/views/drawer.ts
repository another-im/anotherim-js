import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { modules } from '../build-config.js';
import { accountsState } from '../state/accounts.js';
import { chatlistView } from '../state/chatlist-view.js';
import { covers } from '../state/covers.js';
import { accountColor } from '../state/account-color.js';
import { chatStyles } from '../state/chat-style.js';
import { ownPresence } from '../state/own-presence.js';
import { openSelfChat, savedMessages } from '../state/self-chat.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { unreadTotal } from '../state/unread.js';
import { canOpenWindows, openWindow } from '../state/windows.js';
import { workspaces } from '../state/workspaces.js';
import { accountLine, accountWindowItems } from './account-menu.js';
import { shortJid } from './format.js';
import { icon, type IconName } from './icon.js';
import { menuItems } from './menus.js';
import { holdLayer, trapTab } from './modal-layer.js';
import { sharedStyles } from './shared-styles.js';
import { registerSheet } from './sheets/registry.js';
import './avatar.js';

/**
 * The navigation drawer, Telegram's (the user, 2026-11-23, on Telegram 4.7's
 * accounts in a ☰ drawer, on a phone and on a desk alike, as Telegram
 * Desktop has it): opened by the list header's ☰ (chat-list.ts), over the
 * window from its start edge.
 *
 * Its head is the account in front -- the active identity: its status,
 * Saved messages, its profile and the sender of a new chat -- on the
 * account's profile cover (state/covers.ts; the account's XEP-0392 colour
 * while it has none): the picture, which opens My profile, the name, the
 * address and the status, and ▾, which lists every account with its dot,
 * then Add an account. Picking one makes it the identity
 * (`Store.selectAccount`); the list keeps the workspace in front, or, with
 * Show workspaces off, becomes that account's -- the head and the tick say
 * which (the list's own title says "Chats").
 *
 * Under the head: Set status, Saved messages, Contacts, Calls, New
 * workspace while the rail is away (one account and none yet), Settings,
 * Open new window where windows open, and what the app adds (Install app).
 * The rest of the account menu of before is the account's page (Settings,
 * Accounts & connection: Disconnect, Disable, Log out, Stickers, Service
 * discovery, XML console); Bookmarks is the Contacts window's.
 */
@customElement('aim-drawer')
export class AimDrawer extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                inset: 0;
                z-index: var(--z-sheet);
                display: block;
            }

            .scrim {
                position: absolute;
                inset: 0;
                background: var(--scrim);
                animation: fade 160ms ease-out;
            }

            nav {
                position: absolute;
                inset-block: 0;
                inset-inline-start: 0;
                width: min(304px, 86vw);
                display: flex;
                flex-direction: column;
                background: var(--surface);
                color: var(--text-primary);
                box-shadow: var(--shadow-sheet);
                overflow-y: auto;
                overscroll-behavior: contain;
                outline: none;
                animation: slide 180ms cubic-bezier(0.33, 1, 0.68, 1);
            }

            :host(:dir(rtl)) nav {
                animation-name: slide-rtl;
            }

            @keyframes fade {
                from {
                    opacity: 0;
                }
            }

            @keyframes slide {
                from {
                    transform: translateX(-100%);
                }
            }

            @keyframes slide-rtl {
                from {
                    transform: translateX(100%);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .scrim,
                nav {
                    animation: none;
                }
            }

            /* The head: the cover, shaded at the foot so the words read on any picture. */
            .head {
                position: relative;
                flex: 0 0 auto;
                display: flex;
                flex-direction: column;
                justify-content: space-between;
                gap: 12px;
                min-height: 168px;
                padding: calc(16px + env(safe-area-inset-top, 0px)) 16px 10px;
                box-sizing: border-box;
                background-color: var(--tint, var(--accent-fill));
                background-image: linear-gradient(to bottom, transparent 35%, rgb(0 0 0 / 0.55)), var(--cover, none);
                background-size: cover;
                background-position: center;
                color: #fff;
            }

            .face {
                position: relative;
                align-self: flex-start;
                padding: 0;
                border: 0;
                background: none;
                border-radius: 50%;
                cursor: pointer;
                line-height: 0;
            }

            .face aim-avatar {
                --size: 64px;
                border-radius: 50%;
                box-shadow: 0 0 0 2px rgb(255 255 255 / 0.85);
            }

            .face:focus-visible,
            .who:focus-visible {
                outline: 2px solid #fff;
                outline-offset: 2px;
            }

            .who {
                display: flex;
                align-items: flex-end;
                gap: 8px;
                width: 100%;
                padding: 0;
                border: 0;
                background: none;
                color: inherit;
                font: inherit;
                text-align: start;
                cursor: pointer;
                border-radius: 6px;
            }

            .names {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
                gap: 1px;
                text-shadow: 0 1px 2px rgb(0 0 0 / 0.45);
            }

            .names strong {
                font-weight: 600;
                font-size: var(--font-size-large);
                line-height: 1.25;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .names .jid,
            .names .status {
                font-size: var(--font-size-small);
                opacity: 0.9;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .names .status {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            /* The line clips (overflow: hidden): the dot's 1.5px ring sits outside its box, so give it the room. */
            .names .status .dot {
                margin-inline-start: 2px;
            }

            .chev {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 28px;
                height: 28px;
                transition: transform 160ms;
            }

            .who[aria-expanded='true'] .chev {
                transform: rotate(180deg);
            }

            .dot {
                flex: 0 0 auto;
                width: 9px;
                height: 9px;
                border-radius: 50%;
                background: var(--text-dim);
                box-shadow: 0 0 0 1.5px rgb(255 255 255 / 0.9);
            }

            .dot--good {
                background: var(--positive);
            }

            .dot--free {
                background: var(--presence-chat);
            }

            .dot--recent {
                background: var(--presence-recent, var(--positive));
            }

            .dot--busy {
                background: var(--warning);
            }

            .dot--bad {
                background: var(--negative);
            }

            .dot--xa {
                background: var(--surface);
                box-shadow: inset 0 0 0 2px var(--presence-xa), 0 0 0 1.5px rgb(255 255 255 / 0.9);
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 6px 0;
            }

            .accounts {
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .row {
                display: flex;
                align-items: center;
                gap: 16px;
                width: 100%;
                min-height: 46px;
                padding: 6px 20px;
                box-sizing: border-box;
                border: 0;
                background: none;
                color: var(--text-primary);
                font: inherit;
                text-align: start;
                cursor: pointer;
            }

            .row:hover,
            .row:focus-visible {
                background: var(--menu-hover);
                outline: none;
            }

            .row[disabled] {
                opacity: 0.5;
                cursor: default;
            }

            .row .icon {
                flex: 0 0 auto;
                color: var(--text-dim);
            }

            .row .label {
                flex: 1;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .acc .pic {
                position: relative;
                flex: 0 0 auto;
                line-height: 0;
            }

            .acc .pic aim-avatar {
                --size: 32px;
            }

            .acc .pic .dot {
                position: absolute;
                right: -1px;
                bottom: -1px;
                box-shadow: 0 0 0 2px var(--surface);
            }

            /* The account's colour (state/account-color.ts), among several. */
            .acc .tone {
                display: inline-block;
                width: 8px;
                height: 8px;
                margin-inline-end: 6px;
                border-radius: 50%;
                vertical-align: 1px;
                background: var(--acct, var(--text-dim));
            }

            .acc .text {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
            }

            .acc .text span {
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .acc .line {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .acc .check {
                color: var(--accent);
            }

            .badge {
                min-width: 20px;
                height: 20px;
                padding: 0 6px;
                box-sizing: border-box;
                border-radius: 10px;
                background: var(--accent-fill);
                color: var(--text-on-accent);
                font-size: 12px;
                font-weight: 600;
                line-height: 20px;
                text-align: center;
            }

            hr {
                margin: 6px 0;
                border: 0;
                border-top: var(--hairline-width) solid var(--hairline);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** Closes the drawer (the overlays' sheet). */
    @property({ attribute: false }) close: () => void = () => undefined;

    /** The accounts listed under the head (▾). */
    @state() private accountsOpen = false;

    #off: Array<() => void> = [];
    #release: ((focusBack?: boolean) => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const again = () => this.requestUpdate();
        const s = this.store;
        this.#off = [s.subscribe(again), accountsState(s).subscribe(again), ownPresence(s).subscribe(again), s.colors.subscribe(again), covers(s).subscribe(again), chatStyles(s).subscribe(again)];
        this.#release = holdLayer(this);
        this.addEventListener('keydown', this.#onKey);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
        this.#release?.();
        this.#release = null;
        this.removeEventListener('keydown', this.#onKey);
    }

    override firstUpdated() {
        queueMicrotask(() => this.renderRoot.querySelector<HTMLElement>('nav')?.focus());
    }

    #onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            e.preventDefault();
            this.close();
        } else if (e.key === 'Tab') trapTab(e, this, this.renderRoot.querySelector<HTMLElement>('nav'));
    };

    override render() {
        const store = this.store;
        const acc = store.state.activeAccount;
        return html`<div class="scrim" @click=${() => this.close()}></div>
            <nav aria-label=${t('Menu')} role="dialog" aria-modal="true" tabindex="-1">
                ${acc ? this.#head(acc) : nothing} ${this.accountsOpen || !acc ? this.#accounts(acc) : nothing}
                <ul class="items">
                    ${drawerItems(this.store, acc).map((it) => this.#item(it))}
                </ul>
            </nav>`;
    }

    /** The account in front on its cover: the picture (My profile), then its name, address and status over ▾. */
    #head(acc: string) {
        const store = this.store;
        const name = ownPresence(store).name(acc) || shortJid(acc);
        const line = accountLine(store, acc);
        const cover = covers(store).url(acc, acc);
        const tint = store.colors.jid(acc);
        const style = [tint ? `--tint:${tint}` : '', cover ? `--cover:url("${cover}")` : ''].filter(Boolean).join(';');
        return html`<div class="head ${cover ? 'has-cover' : ''}" style=${style || nothing}>
            <button class="face" title=${t('My profile')} @click=${() => this.#run(() => store.ui.open('contact-info', { acc, jid: acc }))}>
                <aim-avatar .acc=${acc} .jid=${acc} .name=${name}></aim-avatar>
                <span class="sr-only">${t('My profile')}</span>
            </button>
            <button class="who" aria-expanded=${this.accountsOpen ? 'true' : 'false'} aria-label=${t('Accounts')} @click=${() => (this.accountsOpen = !this.accountsOpen)}>
                <span class="names">
                    <strong>${name}</strong>
                    <span class="jid">${acc}</span>
                    <span class="status"><span class="dot dot--${line.tone || 'idle'}"></span>${line.text}</span>
                </span>
                <span class="chev">${icon('keyboardArrowDown', 20)}</span>
            </button>
        </div>`;
    }

    /** Every account, the one in front ticked, the others with what waits in them; then Add an account. */
    #accounts(front: string) {
        const store = this.store;
        const all = accountsState(store).listed(store.state.accounts);
        const unread = unreadTotal(store);
        return html`<ul class="accounts" aria-label=${t('Accounts')}>
            ${all.map((x) => {
                const line = accountLine(store, x);
                const name = ownPresence(store).name(x) || shortJid(x);
                const waiting = x === front ? 0 : unread.of(x);
                return html`<li>
                    <button
                        class="row acc"
                        data-acc=${x}
                        aria-current=${x === front ? 'true' : 'false'}
                        @click=${() => this.#run(() => store.selectAccount(x))}
                        @contextmenu=${(e: MouseEvent) => this.#accountMenu(e, x)}
                    >
                        <span class="pic"><aim-avatar .acc=${x} .jid=${x} .name=${name}></aim-avatar><span class="dot dot--${line.tone || 'idle'}"></span></span>
                        <span class="text"
                            ><span class="name">${all.length > 1 ? html`<span class="tone" style="--acct:${accountColor(store, x)}" aria-hidden="true"></span>` : nothing}${name}</span
                            ><span class="line">${line.text}</span></span
                        >
                        ${x === front ? html`<span class="check">${icon('check', 18)}</span>` : waiting ? html`<span class="badge">${waiting > 99 ? '99+' : waiting}</span>` : nothing}
                    </button>
                </li>`;
            })}
            <li>
                <button class="row add-account" @click=${() => this.#run(() => this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true })))}>
                    ${icon('add', 20)}<span class="label">${t('Add an account…')}</span>
                </button>
            </li>
        </ul>`;
    }

    /** An account's own menu (a right-click): the windows to open it in, where there are windows. */
    #accountMenu(e: MouseEvent, acc: string) {
        if (!canOpenWindows()) return;
        e.preventDefault();
        this.store.ui.menu({ x: e.clientX, y: e.clientY, items: accountWindowItems(this.store, acc).map((it) => ({ ...it, run: () => this.#run(it.run) })) });
    }

    #item(it: MenuItem) {
        return html`${it.separator ? html`<li role="separator"><hr /></li>` : nothing}
            <li>
                <button class="row" ?disabled=${!!it.disabled} @click=${() => this.#run(it.run)}>
                    ${it.icon ? icon(it.icon as IconName, 20) : nothing}<span class="label">${it.label}</span>
                </button>
            </li>`;
    }

    /** The drawer goes, then what was picked happens. */
    #run(fn: (() => void) | undefined) {
        this.close();
        fn?.();
    }
}

/**
 * The drawer's entries under its head, for the account in front `acc`:
 * Set status…, Saved messages (Chat with myself while Appearance draws the
 * chat as our own contact), Contacts, Calls; New workspace while the rail
 * is away; a line, Settings, Open new window where windows open, and what
 * the app adds (`contribute('settings', …)`: Install app).
 */
export function drawerItems(store: Store, acc: string): MenuItem[] {
    const has = !!acc;
    const ws = workspaces(store);
    return [
        // Set status ends a Disconnect too (own-presence.ts `#shown`).
        { label: t('Set status…'), icon: 'edit', disabled: !has, run: () => store.ui.open('presence', { acc }) },
        savedMessages(store)
            ? { label: t('Saved messages'), icon: 'bookmark', disabled: !has, run: () => void openSelfChat(store, acc) }
            : { label: t('Chat with myself'), icon: 'chatBubble', disabled: !has, run: () => void openSelfChat(store, acc) },
        { label: t('Contacts'), icon: 'group', disabled: !has, run: () => store.ui.show('contacts', { acc }) },
        ...(modules.calls ? [{ label: t('Calls'), icon: 'call', disabled: !has, run: () => store.ui.show('calls', { acc }) } satisfies MenuItem] : []),
        // The rail's "+" while there is no rail to hold it.
        ...(!ws.railShown && chatlistView(store).workspacesShown
            ? [{ label: t('New workspace'), icon: 'add', run: () => store.ui.open('workspace-editor', {}) } satisfies MenuItem]
            : []),
        { label: t('Settings'), icon: 'settings', separator: true, run: () => store.ui.open('preferences') },
        ...(canOpenWindows() ? [{ label: t('Open new window'), icon: 'openInNew', disabled: !has, run: () => openWindow(acc) } satisfies MenuItem] : []),
        ...menuItems('settings', {}, store),
    ];
}

registerSheet('drawer', (_props, { store, close }) => html`<aim-drawer .store=${store} .close=${close}></aim-drawer>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-drawer': AimDrawer;
    }
}
