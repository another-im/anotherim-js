import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { accountsState } from '../state/accounts.js';
import { covers } from '../state/covers.js';
import { accountColor, accountLabel } from '../state/account-color.js';
import { chatStyles } from '../state/chat-style.js';
import { ownPresence } from '../state/own-presence.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { unreadTotal } from '../state/unread.js';
import { canOpenWindows } from '../state/windows.js';
import { accountLine, accountMenuItems, accountWindowItems } from './account-menu.js';
import { shortJid } from './format.js';
import { icon } from './icon.js';
import { holdLayer, trapTab } from './modal-layer.js';
import { menuItemBody, stepFocus } from './menus.js';
import { sharedStyles } from './shared-styles.js';
import { badge, badgeStyles } from './badge.js';
import { presenceDotStyles, presenceWords } from './chat-row-styles.js';
import { registerSheet } from './sheets/registry.js';
import { keepColumnWidth, keptColumnWidth } from '../state/sizes.js';
import { dialogLayout } from './sheet.js';
import './avatar.js';
import './column-divider.js';

/**
 * The navigation drawer, Telegram's (the accounts in a ☰ drawer, on a phone
 * and on a desk alike): opened by the list header's ☰ (chat-list.ts), over
 * the window from its start edge.
 *
 * Compact, with the app's own menu items: as wide as
 * the chat list's column on a desk (300-340px), 85% of a phone (360px at
 * most); rows the app's menu items at 42px (48px for a finger), so the whole
 * drawer fits a 720px window.
 *
 * Its head is the account in front -- the active identity (or the account
 * whose workspace the list shows, `acc`): its status,
 * Saved messages, its profile and the sender of a new chat: the picture,
 * which opens My profile, with its dot; beside it the name and the address,
 * each one line; under them the status with a pencil, which opens Set
 * status (a dim "Set status…" while there is none); and ▾ at the end, which
 * lists every account with its dot, then Add an account. Picking one makes
 * it the identity (`Store.selectAccount`). On the account's profile cover
 * (state/covers.ts), shaded, where it has one.
 *
 * Under the head the account menu (`accountMenuItems`; Set status is the
 * head's pencil); at the foot the app and its version, About
 * opening Settings' Licenses. Esc, the scrim and a swipe toward the edge
 * close it; the arrow keys, Home and End walk its buttons.
 *
 * On a desk its inner edge drags (DRAWER_MIN to DRAWER_MAX), the width
 * kept per browser as `drawer` (state/sizes.ts); a double-click on the
 * edge gives the list's width back.
 */
/** The narrowest and widest the drawer is dragged to on a desk. */
const DRAWER_MIN = 260;
const DRAWER_MAX = 560;

@customElement('aim-drawer')
export class AimDrawer extends LitElement {
    static override styles = [
        sharedStyles,
        badgeStyles,
        presenceDotStyles,
        presenceWords,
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

            /* As wide as the chat list's column on a desk, within reason;
               85% of a phone. */
            nav {
                position: absolute;
                inset-block: 0;
                inset-inline-start: 0;
                width: var(--drawer-width, clamp(300px, var(--list-width, 320px), 340px));
                max-width: 100%;
                display: flex;
                flex-direction: column;
                background: var(--surface);
                color: var(--text-primary);
                box-shadow: var(--shadow-sheet);
                overflow-y: auto;
                overscroll-behavior: contain;
                outline: none;
                animation: slide 180ms cubic-bezier(0.33, 1, 0.68, 1);
                touch-action: pan-y;
                --row: 42px;
            }

            /* The inner edge to drag, over the drawer's own. */
            aim-column-divider {
                position: absolute;
                inset-block: 0;
                inset-inline-start: calc(var(--drawer-width, 0px) - 3px);
                margin: 0;
                animation: slide 180ms cubic-bezier(0.33, 1, 0.68, 1);
            }

            :host(:dir(rtl)) aim-column-divider {
                animation-name: slide-rtl;
            }

            /* A phone: 85% of it, a finger's 48px rows. */
            @media (max-width: 720px) {
                nav {
                    width: min(85%, 360px);
                    --row: 48px;
                }

                aim-column-divider {
                    display: none;
                }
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

            /* The head: the picture, the name and address beside it, the
               status under them, ▾ at the end (the user, 2026-11-27). On the
               profile cover, shaded, where the account has one. */
            .head {
                flex: 0 0 auto;
                display: flex;
                align-items: center;
                gap: var(--list-gutter);
                padding: calc(12px + env(safe-area-inset-top, 0px)) 8px 12px 16px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .head.has-cover {
                background-image: linear-gradient(rgb(0 0 0 / 0.5), rgb(0 0 0 / 0.5)), var(--cover);
                background-size: cover;
                background-position: center;
                color: #fff;
                --text-dim: rgb(255 255 255 / 0.8);
                --dot-hole: transparent;
            }

            .face {
                --size: 56px;
                position: relative;
                flex: 0 0 auto;
                padding: 0;
                border: 0;
                background: none;
                border-radius: 50%;
                cursor: pointer;
                line-height: 0;
            }

            .names {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
                line-height: 1.3;
            }

            .names strong {
                font-weight: 600;
            }

            .names strong,
            .names .jid,
            .status .text {
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .names .jid {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* The status, a press its editor: the pencil says so. */
            .status {
                display: flex;
                align-items: center;
                gap: 4px;
                max-width: 100%;
                margin-top: 2px;
                padding: 0;
                border: 0;
                background: none;
                color: inherit;
                font: inherit;
                font-size: var(--font-size-small);
                text-align: start;
                cursor: pointer;
                border-radius: 4px;
            }

            .status .text {
                min-width: 0;
            }

            .status .text.unset,
            .status .pen {
                color: var(--text-dim);
            }

            .status .pen {
                flex: 0 0 auto;
                display: inline-flex;
            }

            .status:hover .text.unset,
            .status:hover .pen {
                color: inherit;
            }

            .who {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 36px;
                height: 36px;
                padding: 0;
                border: 0;
                background: none;
                color: inherit;
                border-radius: 50%;
                cursor: pointer;
            }

            .who:hover {
                background: var(--menu-hover);
            }

            .who .chev {
                display: grid;
                transition: transform 160ms;
            }

            .who[aria-expanded='true'] .chev {
                transform: rotate(180deg);
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 4px 0;
            }

            .accounts {
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            /* A row as the app's menus draw an item (overlays.ts .menu button.item). */
            .row {
                display: flex;
                align-items: center;
                gap: 14px;
                width: 100%;
                min-height: var(--row);
                padding: 2px 16px;
                box-sizing: border-box;
                border: 0;
                background: none;
                color: var(--text-primary);
                font: inherit;
                text-align: start;
                cursor: pointer;
            }

            .row:hover:not([disabled]),
            .row:focus-visible {
                background: var(--menu-hover);
                outline: none;
            }

            .head button:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 1px;
            }

            .head.has-cover button:focus-visible {
                outline-color: #fff;
            }

            .row[disabled] {
                color: var(--text-dim);
                cursor: default;
            }

            .row .icon,
            .row .icon-slot {
                flex: 0 0 auto;
                color: var(--text-dim);
            }

            .row .icon-slot {
                display: inline-flex;
            }

            .row.danger,
            .row.danger .icon {
                color: var(--negative);
            }

            .row .label {
                flex: 1;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* The label over a dim second line (overlays.ts .menu .label.two). */
            .row .label.two {
                display: grid;
                line-height: 1.25;
            }

            .row .label.two > span {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .row .line,
            .row .line2 {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* Account ›'s mark, and on its Back row the menu's name, both dim at the end. */
            .row .more-mark,
            .row .trail {
                flex: 0 0 auto;
                display: inline-flex;
                color: var(--text-dim);
            }

            .row .trail {
                font-size: var(--font-size-small);
            }

            :host(:dir(rtl)) .row .more-mark,
            :host(:dir(rtl)) .row.back .icon {
                transform: scaleX(-1);
            }

            .acc .face {
                --size: 28px;
                cursor: inherit;
            }

            /* The one in front: ringed in the accent. */
            .acc[aria-current='true'] .face aim-avatar {
                border-radius: 50%;
                box-shadow: 0 0 0 2px var(--surface), 0 0 0 3.5px var(--accent);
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

            .acc .check {
                display: inline-flex;
                color: var(--accent);
            }

            hr {
                margin: 4px 0;
                border: 0;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            /* The app and its version, small and dim, at the foot; About a link. */
            footer {
                margin-top: auto;
                padding: 8px 16px calc(12px + env(safe-area-inset-bottom, 0px));
                color: var(--text-dim);
                font-size: var(--font-size-small);
                line-height: 1.35;
            }

            footer .about {
                padding: 0;
                border: 0;
                background: none;
                color: inherit;
                font: inherit;
                text-decoration: underline;
                text-decoration-color: var(--hairline);
                text-underline-offset: 2px;
                cursor: pointer;
            }

            footer .about:hover,
            footer .about:focus-visible {
                color: var(--text-primary);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** Closes the drawer (the overlays' sheet). */
    @property({ attribute: false }) close: () => void = () => undefined;
    /** The account the drawer is about: an account's workspace's (chat-list.ts), else the one in front. */
    @property({ attribute: false }) acc = '';

    /** The accounts listed under the head (▾). */
    @state() private accountsOpen = false;

    /** Account › open: its items in the list's place, Back first (`accountSubItems`). */
    @state() private subOpen = false;

    /** The drawer's width as dragged on a desk, 0 while it follows the list's. */
    @state() private width = keptColumnWidth('drawer');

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
        if (!this.width) this.#measure();
        queueMicrotask(() => this.renderRoot.querySelector<HTMLElement>('nav')?.focus());
    }

    #onKey = (e: KeyboardEvent) => {
        const rtl = getComputedStyle(this).direction === 'rtl';
        const focused = this.shadowRoot?.activeElement as HTMLElement | null;
        if (e.key === 'Escape') {
            e.stopPropagation();
            e.preventDefault();
            // Esc in Account › goes back to the list first, as in a menu.
            if (this.subOpen) this.#sub(false);
            else this.close();
        } else if (e.key === (rtl ? 'ArrowLeft' : 'ArrowRight') && focused?.matches('.row.more')) {
            e.preventDefault();
            this.#sub(true);
        } else if (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft') && this.subOpen) {
            e.preventDefault();
            this.#sub(false);
        } else if (e.key === 'Tab') trapTab(e, this, this.renderRoot.querySelector<HTMLElement>('nav'));
        // Up and down the drawer's buttons, as in a menu.
        else stepFocus(e, [...this.renderRoot.querySelectorAll<HTMLButtonElement>('nav button:not([disabled])')], focused);
    };

    /** A finger's swipe toward the start edge closes the drawer, the drawer following it meanwhile. */
    #swipe: { id: number; x: number; y: number; dx: number; on: boolean } | null = null;

    #down = (e: PointerEvent) => {
        if (e.pointerType === 'mouse') return;
        this.#swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, on: false };
    };

    #move = (e: PointerEvent) => {
        const s = this.#swipe;
        if (!s || s.id !== e.pointerId) return;
        const rtl = getComputedStyle(this).direction === 'rtl';
        const dx = (e.clientX - s.x) * (rtl ? -1 : 1);
        if (!s.on) {
            if (Math.abs(e.clientY - s.y) > 12) return void (this.#swipe = null);
            if (dx > -12) return;
            s.on = true;
        }
        s.dx = Math.min(0, dx);
        const nav = this.renderRoot.querySelector<HTMLElement>('nav');
        if (nav) nav.style.transform = `translateX(${rtl ? -s.dx : s.dx}px)`;
    };

    #up = (e: PointerEvent) => {
        const s = this.#swipe;
        if (!s || s.id !== e.pointerId) return;
        this.#swipe = null;
        if (!s.on) return;
        const nav = this.renderRoot.querySelector<HTMLElement>('nav');
        if (s.dx < -Math.min(80, (nav?.offsetWidth ?? 300) / 4)) this.close();
        else if (nav) nav.style.transform = '';
    };

    override render() {
        const store = this.store;
        const acc = this.acc || store.state.activeAccount;
        return html`<div class="scrim" @click=${() => this.close()}></div>
            <nav
                aria-label=${t('Menu')}
                role="dialog"
                aria-modal="true"
                tabindex="-1"
                @pointerdown=${this.#down}
                @pointermove=${this.#move}
                @pointerup=${this.#up}
                @pointercancel=${this.#up}
            >
                ${acc ? this.#head(acc) : nothing} ${this.accountsOpen || !acc ? this.#accounts(acc) : nothing}
                ${this.#items(acc)}
                <footer>
                    <div class="app">another.im</div>
                    <div>${t('Version {version}', { version: __APP_VERSION__ })} – <button class="about" @click=${() => this.#run(() => store.ui.open('preferences', { section: 'licenses' }))}>${t('About')}</button></div>
                </footer>
            </nav>
            ${this.#edge()}`;
    }

    /**
     * The edge to drag, on a desk: drawn where the drawer ends, so it needs
     * the drawer's width in pixels, set on the host as --drawer-width
     * (`updated`) once it was measured or dragged.
     */
    #edge() {
        const now = this.width || this.#navWidth;
        if (!now || !dialogLayout()) return nothing;
        return html`<aim-column-divider
            grows="right"
            .width=${now}
            .min=${DRAWER_MIN}
            .max=${Math.max(DRAWER_MIN, Math.min(DRAWER_MAX, innerWidth - 80))}
            label=${t('Resize the menu')}
            @resize-column=${(e: CustomEvent<{ width: number }>) => {
                this.width = e.detail.width;
                keepColumnWidth('drawer', this.width);
            }}
            @reset-column=${() => {
                this.width = 0;
                keepColumnWidth('drawer', null);
                this.#navWidth = 0;
                this.style.removeProperty('--drawer-width');
                void this.updateComplete.then(() => this.#measure());
            }}
        ></aim-column-divider>`;
    }

    override updated() {
        const now = this.width || this.#navWidth;
        if (now && dialogLayout()) this.style.setProperty('--drawer-width', `${now}px`);
    }

    /** The drawer's own width as laid out, before any drag. */
    #navWidth = 0;

    #measure() {
        const w = this.renderRoot.querySelector<HTMLElement>('nav')?.offsetWidth ?? 0;
        if (w && w !== this.#navWidth) {
            this.#navWidth = w;
            this.requestUpdate();
        }
    }

    /**
     * The account in front: its picture (My profile),
     * beside it the name and the address, under them the status with a
     * pencil (Set status), ▾ at the end for the accounts.
     */
    #head(acc: string) {
        const store = this.store;
        const name = ownPresence(store).name(acc) || shortJid(acc);
        const line = accountLine(store, acc);
        const cover = covers(store).url(acc, acc);
        const connected = accountsState(store).connState(acc) === 'connected' && !accountsState(store).disconnected(acc);
        const own = ownPresence(store).of(acc).status;
        // Connected: the status we set, else an invitation to set one; otherwise the connection in words.
        const text = connected ? own : line.text;
        return html`<div class="head ${cover ? 'has-cover' : ''}" data-acc=${acc} style=${cover ? `--cover:url("${cover}")` : nothing}>
            <button class="face" title=${t('My profile')} @click=${() => this.#run(() => store.ui.open('contact-info', { acc, jid: acc }))}>
                <aim-avatar .acc=${acc} .jid=${acc} .name=${name}></aim-avatar><span class="dot dot--${line.tone || 'idle'}"></span>
                <span class="sr-only">${t('My profile')}</span>
            </button>
            <div class="names">
                <strong title=${name}>${name}</strong>
                <span class="jid" title=${acc}>${acc}</span>
                <button class="status" title=${t('Set status…')} @click=${() => this.#run(() => store.ui.open('presence', { acc }))}>
                    ${text
                        ? html`<span class="text presence presence--${line.tone || 'idle'}">${text}</span>`
                        : html`<span class="text unset">${t('Set status…')}</span>`}<span class="pen">${icon('edit', 14)}</span>
                </button>
            </div>
            <button class="who" aria-expanded=${this.accountsOpen ? 'true' : 'false'} aria-label=${t('Accounts')} title=${t('Accounts')} @click=${() => (this.accountsOpen = !this.accountsOpen)}>
                <span class="chev">${icon('keyboardArrowDown', 20)}</span>
            </button>
        </div>`;
    }

    /** Every account, the one in front ringed and ticked, the others with what waits in them; then Add an account. */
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
                        <span class="face"><aim-avatar .acc=${x} .jid=${x} .name=${name}></aim-avatar><span class="dot dot--${line.tone || 'idle'}"></span></span>
                        <span class="label two"
                            ><span class="name">${all.length > 1 ? html`<span class="tone" style="--acct:${accountColor(store, x)}" aria-hidden="true"></span>` : nothing}${accountLabel(store, x, name)}</span
                            ><span class="line">${line.text}</span></span
                        >
                        ${x === front ? html`<span class="check">${icon('check', 18)}</span>` : waiting ? badge(waiting) : nothing}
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

    /**
     * The menu's items; with Account › open its own items in their place
     * under a Back row, as a menu draws a second one in its place: a press,
     * Right (Left right to left) opens it, Back, Left or Esc goes back.
     */
    #items(acc: string) {
        const items = accountMenuItems(this.store, acc, { addAccount: this.#addAccount });
        const sub = this.subOpen ? items.find((i) => i.submenu)?.submenu : undefined;
        if (!sub)
            return html`<ul class="items">
                ${items.map((it) => this.#item(it))}
            </ul>`;
        const label = items.find((i) => i.submenu)!.label;
        return html`<ul class="items sub" aria-label=${label}>
            <li>
                <button class="row back" @click=${() => this.#sub(false)}>${menuItemBody({ label: t('Back'), back: true, trail: label, run: () => {} }, 20)}</button>
            </li>
            ${sub.map((it) => this.#item(it))}
        </ul>`;
    }

    #addAccount = () => this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));

    /** Account › open or shut; the focus on its first row, or back on Account. */
    #sub(open: boolean) {
        this.subOpen = open;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>(open ? '.items.sub .row:not(.back):not([disabled])' : '.items .row.more')?.focus());
    }

    #item(it: MenuItem) {
        const more = !!it.submenu;
        return html`${it.separator ? html`<li role="separator"><hr /></li>` : nothing}
            <li>
                <button
                    class="row ${it.danger ? 'danger' : ''} ${more ? 'more' : ''}"
                    aria-expanded=${more ? 'false' : nothing}
                    ?disabled=${!!it.disabled}
                    @click=${() => (more ? this.#sub(true) : this.#run(it.run))}
                >
                    ${menuItemBody({ ...it, more }, 20)}
                </button>
            </li>`;
    }

    /** The drawer goes, then what was picked happens. */
    #run(fn: (() => void) | undefined) {
        this.close();
        fn?.();
    }
}

registerSheet('drawer', (props, { store, close }) => html`<aim-drawer .store=${store} .close=${close} .acc=${typeof props.acc === 'string' ? props.acc : ''}></aim-drawer>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-drawer': AimDrawer;
    }
}
