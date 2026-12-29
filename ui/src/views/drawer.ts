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
import { chatlistView } from '../state/chatlist-view.js';
import { ACC_TAB, workspaces, wsHue, type Workspace } from '../state/workspaces.js';
import { normJid } from '../state/tag-filter.js';
import { accountLine, accountMenuItems, accountRowItems, onlineLine } from './account-menu.js';
import { shortJid } from './format.js';
import { icon } from './icon.js';
import { holdLayer, trapTab } from './modal-layer.js';
import { below, menuItemBody, stepFocus } from './menus.js';
import { commitOf, tackyParts } from '../state/build-version.js';
import { sharedStyles } from './shared-styles.js';
import { badge, badgeStyles } from './badge.js';
import { presenceDotStyles, presenceWords } from './chat-row-styles.js';
import { registerSheet } from './sheets/registry.js';
import { keepColumnWidth, keptColumnWidth } from '../state/sizes.js';
import { dialogLayout } from './sheet.js';
import { switchStyles } from './primitives.js';
import { chooseTheme, currentTheme, onThemeChange } from '../state/theme.js';
import './avatar.js';
import './column-divider.js';

/**
 * The navigation drawer, Telegram's (the accounts in a ☰ drawer, on a phone
 * and on a desk alike): opened by the list header's ☰ (chat-list.ts), over
 * the window from its start edge.
 *
 * Compact, with the app's own menu items: as wide as
 * the chat list's column on a desk (300-340px), 85% of a phone (360px at
 * most); its entries the row primitive's compact rows
 * (`--row-height-compact`, 40px, on a desk as on a phone, theme.css), so
 * the whole drawer fits a phone's screen and a 720px window.
 *
 * Its head is the account in front -- the identity (or the account whose
 * workspace the list shows, `acc`) -- in two lines: the picture with its
 * dot (My profile), the name in bold with ▾ beside it, the status under it
 * (Online, Away... while none is set); the name and ▾ open the accounts,
 * each with its own ⋯ menu (`accountRowItems`), then Add an account. With
 * Workspaces on and a workspace of several accounts in front the head is
 * the workspace's and the accounts are open from the start: what needs an
 * identity waits until one is picked, and the drawer stays for it.
 *
 * Under the head the menu (`accountMenuItems`); at the foot another.im's
 * and libtacky's versions with their commits, a press on them Settings,
 * About. Esc, the scrim and a swipe toward the edge close it; the arrow
 * keys, Home and End walk its rows.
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
        switchStyles,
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

            /* A phone: 85% of it. */
            @media (max-width: 720px) {
                nav {
                    width: min(85%, 360px);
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

            /* The head, two lines (the user, 2026-11-29): the name, bold,
               with ▾ beside it; the status under it (Online, Away... while
               none is set). On the profile cover, shaded, where the
               account has one. A workspace of several accounts: its symbol,
               its name, how many are online. */
            .head {
                flex: 0 0 auto;
                display: flex;
                align-items: center;
                gap: var(--row-gap);
                padding: calc(14px + env(safe-area-inset-top, 0px)) 12px 14px var(--row-inset);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            /* The shade 60% black: under it even a white cover is
               #666, which white words stand 5.7:1 off (WCAG AA). */
            .head.has-cover {
                background-image: linear-gradient(rgb(0 0 0 / 0.6), rgb(0 0 0 / 0.6)), var(--cover);
                background-size: cover;
                background-position: center;
                color: #fff;
                --text-dim: rgb(255 255 255 / 0.8);
            }

            .face {
                --size: 48px;
                position: relative;
                flex: 0 0 auto;
                padding: 0;
                border: 0;
                background: none;
                border-radius: 50%;
                cursor: pointer;
                line-height: 0;
            }

            .glyph {
                display: grid;
                place-items: center;
                width: 48px;
                height: 48px;
                border-radius: 14px;
                font-family: var(--font-symbols);
                font-variant-emoji: text;
                font-size: 24px;
                line-height: 1;
                color: var(--hue);
                background: color-mix(in srgb, var(--hue) 16%, transparent);
            }

            /* The name and ▾ one press: the accounts open and shut. */
            .names {
                flex: 1;
                min-width: 0;
                display: grid;
                grid-template-columns: minmax(0, auto) auto;
                justify-content: start;
                align-items: center;
                column-gap: 2px;
                padding: 2px 4px;
                margin: -2px -4px;
                border: 0;
                border-radius: 8px;
                background: none;
                color: inherit;
                font: inherit;
                text-align: start;
                cursor: pointer;
                line-height: 1.3;
            }

            .names:hover {
                background: var(--menu-hover);
            }

            .names strong {
                font-size: 16px;
                font-weight: 600;
            }

            .names strong,
            .names .line {
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .names .line {
                grid-column: 1 / -1;
                margin-top: 2px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* On a cover the status in white, whatever the presence: its
               colour (Online's green) stood off the shade 2-3:1; the dot
               on the picture still tells the presence. */
            .head.has-cover .names .line,
            .head.has-cover .names .presence {
                color: #fff;
            }

            .names .chev {
                display: grid;
                color: var(--text-dim);
                transition: transform 160ms;
            }

            .names[aria-expanded='true'] .chev {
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

            /* A row as the settings pages draw one (settings-rows.ts .row). */
            .row {
                display: flex;
                align-items: center;
                gap: var(--row-gap);
                width: 100%;
                min-height: var(--row-height);
                padding: 2px var(--row-inset);
                box-sizing: border-box;
                border: 0;
                background: none;
                color: var(--text-primary);
                font: inherit;
                text-align: start;
                cursor: pointer;
            }

            /* The row primitive's compact variant (--row-height-compact, 40px), on a phone as on a desk: every entry fits a Pixel's screen (the owner, 2026-12-14). */
            .items .row.compact {
                min-height: var(--row-height-compact);
                padding-block: 0;
            }

            .row:hover:not([disabled]),
            .row:focus-visible {
                background: var(--menu-hover);
                outline: none;
            }

            .head button:focus-visible,
            footer button:focus-visible,
            .acc-line .more:focus-visible {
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

            .row[disabled] .icon {
                opacity: 0.6;
            }

            .row .icon-slot {
                display: inline-flex;
            }

            /* Night mode: its switch at the row's end (settings-rows.ts's). */
            .row.night .switch {
                margin-inline-start: auto;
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

            /* An account: the row picks it, its ⋯ at the end its own menu. */
            .acc-line {
                display: flex;
                align-items: center;
                padding-inline-end: 8px;
            }

            .acc-line:hover {
                background: var(--menu-hover);
            }

            .acc-line .row:hover {
                background: none;
            }

            .acc-line .row {
                flex: 1;
                min-width: 0;
                padding-inline-end: 4px;
            }

            .acc-line .more {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                padding: 0;
                border: 0;
                border-radius: 50%;
                background: none;
                color: var(--text-dim);
                cursor: pointer;
            }

            .acc-line .more:hover,
            .acc-line .more[aria-expanded='true'] {
                color: var(--text-primary);
                background: var(--menu-hover);
            }

            .acc .face {
                --size: 32px;
                cursor: inherit;
            }

            .acc .glyph {
                width: 32px;
                height: 32px;
                border-radius: 10px;
                font-size: 16px;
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

            /* A workspace of several accounts, none picked: the list asks for one. */
            .pick-hint,
            .group-title {
                padding: 6px var(--row-inset) 2px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* ACCOUNTS over the accounts, under the workspaces. */
            .group-title {
                text-transform: uppercase;
                letter-spacing: 0.04em;
                font-weight: 600;
            }

            /* Between the groups: a hairline and 2px either side, no more (the side menu fits a Pixel). */
            hr {
                margin: 2px 0;
                border: 0;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            /* The app's and libtacky's versions, small and dim, at the foot:
               a press opens Settings, About. */
            footer {
                margin-top: auto;
                padding: 8px 8px calc(10px + env(safe-area-inset-bottom, 0px));
            }

            footer button {
                display: grid;
                width: 100%;
                padding: 6px calc(var(--row-inset) - 8px);
                border: 0;
                border-radius: 8px;
                background: none;
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-small);
                line-height: 1.4;
                text-align: start;
                cursor: pointer;
            }

            footer button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            footer .app {
                font-weight: 600;
            }

            /* Each line cut at the drawer's edge; the names and commits inside them run on. */
            footer button > span {
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            footer .commit {
                font-family: var(--font-mono, monospace);
                font-size: 0.92em;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** Closes the drawer (the overlays' sheet). */
    @property({ attribute: false }) close: () => void = () => undefined;
    /** The account the drawer is about: an account's workspace's (chat-list.ts), else the one in front. */
    @property({ attribute: false }) acc = '';

    /** The accounts listed under the head (▾); open from the start for a workspace of several. */
    @state() private accountsOpen = false;

    /**
     * The identity picked in this drawer, a workspace of several accounts
     * being in front: until then what needs one (My profile, Saved
     * messages...) waits; picked, the drawer stays for it.
     */
    @state() private picked = '';

    /** The account whose row's menu is open (its ⋯ marked). */
    @state() private menuFor = '';

    /** The drawer's width as dragged on a desk, 0 while it follows the list's. */
    @state() private width = keptColumnWidth('drawer');

    #off: Array<() => void> = [];
    #release: ((focusBack?: boolean) => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const again = () => this.requestUpdate();
        const s = this.store;
        this.#off = [
            s.subscribe(again),
            onThemeChange(again),
            s.ui.subscribe(() => {
                if (this.menuFor && !s.ui.state.menu) this.menuFor = '';
            }),
            accountsState(s).subscribe(again),
            ownPresence(s).subscribe(again),
            s.colors.subscribe(again),
            covers(s).subscribe(again),
            chatStyles(s).subscribe(again),
            workspaces(s).subscribe(again),
        ];
        this.#release = holdLayer(this);
        this.addEventListener('keydown', this.#onKey);
        if (this.#group()) this.accountsOpen = true;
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
        const focused = this.shadowRoot?.activeElement as HTMLElement | null;
        if (e.key === 'Escape') {
            e.stopPropagation();
            e.preventDefault();
            this.close();
        } else if (e.key === 'Tab') trapTab(e, this, this.renderRoot.querySelector<HTMLElement>('nav'));
        // Up and down the drawer's rows, as in a menu (an account's ⋯ by Tab).
        else stepFocus(e, [...this.renderRoot.querySelectorAll<HTMLButtonElement>('nav button:not([disabled]):not(.more)')], focused);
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

    /**
     * The workspace in front when it takes several accounts and the drawer
     * was not opened on one (an account's workspace): its head is the
     * workspace's, and an identity is picked among its accounts.
     */
    #group(): { ws: Workspace; accounts: string[] } | null {
        const store = this.store;
        if (this.acc || !chatlistView(store).workspacesShown) return null;
        const ws = workspaces(store).current;
        if (!ws) return null;
        const listed = new Set(accountsState(store).listed(store.state.accounts));
        const accounts = workspaces(store).accountsOf(ws).filter((x) => listed.has(x));
        return accounts.length > 1 ? { ws, accounts } : null;
    }

    override render() {
        const store = this.store;
        const group = this.#group();
        const acc = group ? this.picked || store.state.activeAccount : this.acc || store.state.activeAccount;
        const pick = !!group && !this.picked;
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
                ${group ? this.#groupHead(group) : acc ? this.#head(acc) : nothing}
                ${this.accountsOpen || !acc ? this.#accounts(group ? this.picked : acc, group, pick) : nothing}
                <ul class="items">
                    ${accountMenuItems(store, acc, { pick }).map((it) => this.#item(it))} ${this.#night()}
                </ul>
                ${this.#foot()}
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

    /** The name and ▾, one button: the accounts open and shut; the line under them. */
    #names(name: string, line: unknown) {
        return html`<button class="names" aria-expanded=${this.accountsOpen ? 'true' : 'false'} title=${t('Accounts')} @click=${() => (this.accountsOpen = !this.accountsOpen)}>
            <strong>${name}</strong><span class="chev">${icon('keyboardArrowDown', 18)}</span>
            <span class="line">${line}</span>
        </button>`;
    }

    /**
     * The account in front: its picture with its dot, its name with ▾, its
     * status (Online... while none is set). The picture opens and shuts the
     * accounts as the name and ▾ do, one state, both marked expanded (the
     * owner, 2026-12-12); My profile is the menu's.
     */
    #head(acc: string) {
        const store = this.store;
        const name = ownPresence(store).name(acc) || shortJid(acc);
        const line = accountLine(store, acc);
        const cover = covers(store).url(acc, acc);
        return html`<div class="head ${cover ? 'has-cover' : ''}" data-acc=${acc} style=${cover ? `--cover:url("${cover}")` : nothing}>
            <button class="face" title=${t('Accounts')} aria-expanded=${this.accountsOpen ? 'true' : 'false'} @click=${() => (this.accountsOpen = !this.accountsOpen)}>
                <aim-avatar .acc=${acc} .jid=${acc} .name=${name}></aim-avatar><span class="dot dot--${line.tone || 'idle'}"></span>
                <span class="sr-only">${t('Accounts')}</span>
            </button>
            ${this.#names(accountLabel(store, acc, name), html`<span class="presence presence--${line.tone || 'idle'}">${line.text}</span>`)}
        </div>`;
    }

    /** A workspace of several accounts: its symbol on its colour, its name, how many accounts are online (all of them). */
    #groupHead({ ws }: { ws: Workspace; accounts: string[] }) {
        return html`<div class="head group" data-workspace=${ws.id}>
            <span class="glyph" style="--hue:${wsHue(ws)}" aria-hidden="true">${ws.symbol}\uFE0E</span>
            ${this.#names(ws.name, ws.description || onlineLine(this.store))}
        </div>`;
    }

    /**
     * The accounts, the identity ticked, the others with what
     * waits in them, each with its ⋯ (`accountRowItems`); then Add an
     * account. A press makes one the identity: the drawer goes, but for a
     * workspace of several, where it stays with the menu now for that one.
     */
    #accounts(front: string, group: { accounts: string[] } | null, pick: boolean) {
        const store = this.store;
        // With the workspaces above them, every account set up, whichever is in front.
        const listed = accountsState(store).listed(store.state.accounts);
        const unread = unreadTotal(store);
        // Use workspaces: All chats and the user's workspaces above the accounts, each account its chats alone.
        const ws = workspaces(store);
        const views = !this.acc && chatlistView(store).workspacesShown ? ws.tiles : [];
        const every = views.length > 0;
        const all = group && !every ? group.accounts : listed;
        const allFront = every && !!ws.current;
        return html`${pick && !every ? html`<div class="pick-hint">${t('Pick an account')}</div>` : nothing}
            <ul class="accounts" aria-label=${t('Accounts')}>
                ${views.map(
                    (w) => html`<li class="acc-line">
                        <button class="row acc ws ${w.isDefault ? 'all' : ''}" data-ws=${w.id} aria-current=${ws.current?.id === w.id ? 'true' : 'false'} @click=${() => this.#run(() => ws.select(w.id))}>
                            <span class="face"><span class="glyph" style="--hue:${wsHue(w)}">${w.symbol}\uFE0E</span></span>
                            <span class="label"><span class="name">${w.name}</span></span>
                            ${ws.current?.id === w.id ? html`<span class="check">${icon('check', 18)}</span>` : nothing}
                        </button>
                    </li>`,
                )}
                ${every ? html`<li role="separator"><hr /></li><li class="group-title">${t('Accounts')}</li>` : nothing}
                ${all.map((x) => {
                    const line = accountLine(store, x);
                    const name = ownPresence(store).name(x) || shortJid(x);
                    const waiting = x === front ? 0 : unread.shown(x);
                    return html`<li class="acc-line" @contextmenu=${(e: MouseEvent) => this.#accountMenu(e, x)}>
                        <button class="row acc" data-acc=${x} aria-current=${x === front && !allFront ? 'true' : 'false'} @click=${() => (every ? this.#run(() => ws.select(ACC_TAB + normJid(x))) : this.#pick(x, !!group))}>
                            <span class="face"><aim-avatar .acc=${x} .jid=${x} .name=${name}></aim-avatar><span class="dot dot--${line.tone || 'idle'}"></span></span>
                            <span class="label two"
                                ><span class="name">${all.length > 1 ? html`<span class="tone" style="--acct:${accountColor(store, x)}" aria-hidden="true"></span>` : nothing}${accountLabel(store, x, name)}</span
                                ><span class="line">${line.text}</span></span
                            >
                            ${x === front && !allFront ? html`<span class="check">${icon('check', 18)}</span>` : waiting ? badge(waiting, { more: unread.shownMore(x) }) : nothing}
                        </button>
                        <button
                            class="more"
                            aria-haspopup="menu"
                            aria-expanded=${this.menuFor === x ? 'true' : 'false'}
                            title=${t('More')}
                            @click=${(e: MouseEvent) => this.#accountMenu(e, x)}
                        >
                            ${icon('moreHoriz', 18)}<span class="sr-only">${t('More')}</span>
                        </button>
                    </li>`;
                })}
                <li>
                    <button class="row add-account" @click=${() => this.#run(this.#addAccount)}>${icon('add', 20)}<span class="label">${t('Add an account…')}</span></button>
                </li>
            </ul>`;
    }

    #pick(x: string, stay: boolean) {
        if (!stay) return this.#run(() => this.store.selectAccount(x));
        this.store.selectAccount(x);
        this.picked = x;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>('.items .row:not([disabled])')?.focus());
    }

    /** An account's own menu (`accountRowItems`): under its ⋯, or where the right-click was. */
    #accountMenu(e: MouseEvent, acc: string) {
        e.preventDefault();
        e.stopPropagation();
        const btn = (e.currentTarget as Element).closest('.acc-line')?.querySelector('.more') ?? (e.currentTarget as Element);
        const at = e.type === 'contextmenu' ? { x: e.clientX, y: e.clientY } : below(btn);
        this.menuFor = acc;
        this.store.ui.menu({ ...at, items: accountRowItems(this.store, acc, { addAccount: this.#addAccount }).map((it) => ({ ...it, run: () => this.#run(it.run) })) });
    }

    #addAccount = () => this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));

    #item(it: MenuItem) {
        return html`${it.separator ? html`<li role="separator"><hr /></li>` : nothing}
            <li>
                <button class="row compact ${it.danger ? 'danger' : ''}" ?disabled=${!!it.disabled} @click=${() => this.#run(it.run)}>${menuItemBody(it, 20)}</button>
            </li>`;
    }

    /**
     * Night mode, right under Settings: the same theme as Settings >
     * Appearance (Day / Night / System). On as the theme in force is Night,
     * the system's included; a tap picks Day or Night by hand, so following
     * the system ends there, as a pick in Settings would. The drawer stays open.
     */
    #night() {
        const on = currentTheme() === 'night';
        return html`<li>
            <button class="row compact night" role="switch" aria-checked=${on ? 'true' : 'false'} @click=${() => chooseTheme(on ? 'day' : 'night')}>
                <span class="icon-slot">${icon('moon', 20)}</span><span class="label">${t('Night mode')}</span>
                <span class="switch" aria-hidden="true" aria-checked=${on ? 'true' : 'false'}></span>
            </button>
        </li>`;
    }

    /** The app's and libtacky's versions with their commits; a press opens Settings on About (issue #253), which has them. */
    #foot() {
        const app = commitOf(__APP_COMMIT__);
        const tacky = tackyParts(__TACKY_VERSION__);
        return html`<footer>
            <button class="about" title=${t('About')} @click=${() => this.#run(() => this.store.ui.open('preferences', { section: 'licenses' }))}>
                <span><span class="app">another.im</span> ${__APP_VERSION__}${app ? html` <span class="commit">(${app})</span>` : nothing}</span>
                <span>libtacky ${tacky.version || 'unknown'}${tacky.commit ? html` <span class="commit">(${tacky.commit})</span>` : nothing}</span>
            </button>
        </footer>`;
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
