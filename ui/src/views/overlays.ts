import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import type { Store } from '../state/store.js';
import type { DialogSpec, MenuItem, MenuSpec, UiState } from '../state/ui.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { sheetRenderer } from './sheets/registry.js';
import { t } from '../i18n/index.js';
import { cssPerWindowPx, placeInside } from '../state/scale.js';
import { dismissTopLayer } from '../state/shell.js';
import { holdLayer, keepAwake, letGo, scrimPress, trapTab, noteFloat } from './modal-layer.js';
import { holdUntilLift } from './hold-until-lift.js';
import { dialogMeta } from '../state/dialogs.js';
import './sheet.js';
import './features.js';
import { shownJid, spelledJid } from '../protocol/jid.js';
import { menuItemBody, stepFocus } from './menus.js';
import { keepSelection } from './text-selection.js';
import { HOVER_GRACE_MS, HOVER_OPEN_MS, aiming, cascades, placeSubmenu } from './submenu.js';

/** How long a finger rests on a menu item before its own menu (`context`) opens, and how far it may stray meanwhile; message-row.ts's long press. */
const ITEM_LONG_PRESS_MS = 500;
const ITEM_SLOP_PX = 8;

/** How far one wheel line moves the reaction strip sideways (a `deltaMode` of lines). */
const WHEEL_LINE_PX = 16;

/*
 * The reaction strip's wheel: a mouse's plain wheel scrolls it sideways, as
 * a trackpad's or Shift's sideways scroll already does; with nothing more
 * that way the wheel is left alone.
 */
export function quickWheel(e: WheelEvent): void {
    const strip = e.currentTarget as HTMLElement;
    if (e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    const k = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? strip.clientWidth : 1;
    const dx = e.deltaY * k;
    const max = strip.scrollWidth - strip.clientWidth;
    if (max <= 0 || (dx < 0 && strip.scrollLeft <= 0) || (dx > 0 && strip.scrollLeft >= max - 1)) return;
    e.preventDefault();
    strip.scrollLeft = Math.max(0, Math.min(max, strip.scrollLeft + dx));
}

/** The reaction strip's faint fades: at an edge with more emoji past it. */
export function quickEdges(strip: HTMLElement): void {
    const max = strip.scrollWidth - strip.clientWidth;
    const rtl = getComputedStyle(strip).direction === 'rtl';
    // A right-to-left page counts scrollLeft down from 0.
    const at = Math.abs(strip.scrollLeft);
    const before = max > 1 && at > 1;
    const after = max > 1 && at < max - 1;
    strip.classList.toggle(rtl ? 'more-end' : 'more-start', before);
    strip.classList.toggle(rtl ? 'more-start' : 'more-end', after);
}

/**
 * Everything `Ui` holds, drawn: the sheet stack, the popup menu, the dialog
 * and the toast, in that order from the bottom. One element so the stacking
 * order is decided in one place.
 */
@customElement('aim-overlays')
export class AimOverlays extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            /* -- menu ------------------------------------------------- */

            .menu-scrim {
                position: fixed;
                inset: 0;
                z-index: var(--z-menu);
            }

            /* A title in small dim capitals (MenuSpec.caps), as Telegram's "SEND MESSAGE AS...". */
            .menu-title.caps strong {
                font-size: var(--font-size-small);
                font-weight: 600;
                letter-spacing: 0.04em;
                text-transform: uppercase;
                color: var(--text-dim);
            }

            .menu-title.caps {
                border-bottom: 0;
                padding-bottom: 4px;
            }

            /* A menu's magnifier (MenuSpec.search), at its title's end: the title keeps clear of it. */
            .menu-title.with-find {
                position: relative;
                padding-inline-end: 44px;
            }

            .menu-title button.find {
                position: absolute;
                inset-inline-end: 6px;
                top: 50%;
                transform: translateY(-50%);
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

            .menu-title button.find:hover,
            .menu-title button.find.on {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            /* A menu's search field (MenuSpec.search), over its items, once its magnifier is tapped. */
            .menu-search {
                display: block;
                width: calc(100% - 16px);
                margin: 2px 8px 6px;
                padding: 6px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
                box-sizing: border-box;
            }

            .menu-empty {
                padding: 8px 16px;
                color: var(--text-dim);
            }

            .menu {
                position: fixed;
                min-width: 200px;
                /* Of the window (a fixed box's containing block), not 100vw/vh,
                   which Chromium zooms with the page (state/scale.ts). */
                max-width: min(320px, calc(100% - 16px));
                max-height: calc(100% - 16px);
                overflow-y: auto;
                /* A word longer than the menu (a 200-letter nick) breaks
                   where it must rather than widening or scrolling it. */
                overflow-x: hidden;
                overflow-wrap: anywhere;
                padding: 6px 0;
                background: var(--surface);
                border-radius: var(--radius-sheet);
                box-shadow: var(--shadow-sheet);
                border: var(--hairline-width) solid var(--hairline);
            }

            .menu-title {
                padding: 6px 14px 8px;
                border-bottom: var(--hairline-width) solid var(--hairline);
                margin-bottom: 4px;
            }

            /* A title with nothing under it is the whole menu. */
            .menu-title.alone {
                border-bottom: 0;
                margin-bottom: 0;
                padding-bottom: 6px;
            }

            .menu-title strong {
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* A title that is the whole menu (a padlock's why) is read whole: it wraps. */
            .menu-title.alone strong {
                white-space: normal;
            }

            .menu-title span {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                /* Read whole: a touch screen has no hover for the rest (issue #249). */
                white-space: normal;
            }

            /* The address under the title, copied on a click; its copy button at the head's end. */
            .menu-title.with-address {
                position: relative;
                padding-inline-end: 44px;
            }

            .menu-title button.addr:not(.addr-copy) {
                display: block;
                max-width: 100%;
                padding: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: start;
                text-decoration: underline;
                text-decoration-color: var(--hairline);
                text-underline-offset: 2px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .menu-title button.addr:not(.addr-copy):hover,
            .menu-title button.addr:not(.addr-copy):focus-visible {
                color: var(--text-primary);
            }

            .menu-title button.addr-copy {
                position: absolute;
                top: 50%;
                inset-inline-end: 8px;
                transform: translateY(-50%);
                color: var(--text-dim);
            }

            .menu button.item {
                display: flex;
                align-items: center;
                gap: 10px;
                width: 100%;
                padding: 8px 14px;
                text-align: left;
            }

            /* Send as (chat-view.ts): the account's picture in its colour's ring, which tells two alike apart. */
            .menu button.item[style*='--ring'] .icon-slot.avatar aim-avatar {
                border-radius: 50%;
                box-shadow: 0 0 0 2px var(--ring);
            }

            /* A large row (Send as, as Telegram's list): a 40 px picture, taller, its two lines cut with "…" (.label.two). */
            .menu button.item.large {
                gap: 12px;
                padding-block: 9px;
            }

            .menu button.item.large .icon-slot.avatar {
                width: 40px;
            }

            .menu button.item.large .icon-slot.avatar aim-avatar {
                --size: 40px !important;
            }

            .menu button.item.large .label.two {
                line-height: 1.3;
            }

            /* Greyed but picked: a little (a room to join first), quite (the room refused it). */
            .menu button.item[data-dim='1'] {
                opacity: 0.62;
            }

            .menu button.item[data-dim='2'] {
                opacity: 0.34;
            }

            .menu button.item:hover:not(:disabled):not(.inactive),
            .menu button.item:focus-visible {
                background: var(--menu-hover);
                outline: none;
            }

            /* Opened by the pointer: the focus is there, its mark is not, until a key (#byPointer). */
            .menu[data-quiet] :focus-visible {
                outline: none;
            }

            .menu[data-quiet] button.item:focus-visible:not(:hover),
            .menu[data-quiet] button.views:focus-visible:not(:hover) {
                background: transparent;
            }

            /* The item whose cascading submenu is open beside it. */
            .menu button.item.open:not(:disabled),
            .menu[data-quiet] button.item.open:not(:disabled) {
                background: var(--menu-hover);
            }

            .menu.submenu {
                z-index: 1;
            }

            .menu button.item:disabled,
            .menu button.item.inactive {
                color: var(--text-dim);
                cursor: default;
            }

            /* An item under the one above it, set in and slid out as it appears. */
            .menu button.item.sub {
                padding-left: 42px;
                animation: menu-sub-in 160ms ease-out;
            }

            @keyframes menu-sub-in {
                from {
                    opacity: 0;
                    transform: translateY(-6px);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .menu button.item.sub {
                    animation: none;
                }
            }

            .menu .danger,
            .menu .danger .icon-slot {
                color: var(--negative);
            }

            .menu .sep {
                height: 1px;
                margin: 4px 0;
                background: var(--hairline);
            }

            .menu .icon-slot {
                width: 18px;
                flex: 0 0 auto;
                color: var(--text-dim);
            }

            /* A long label (an account's JID) ends in an ellipsis rather
               than pushing the badge and the check out of the menu. */
            .menu .label {
                flex: 1 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            /* An account's picture in the icon's place (the account menu). */
            .menu .icon-slot.avatar {
                width: 28px;
                display: flex;
                line-height: 0;
            }

            /* An account's presence or connection, on its picture's corner. */
            .menu .icon-slot.avatar {
                position: relative;
            }

            .menu .icon-slot .dot {
                position: absolute;
                right: -2px;
                bottom: -2px;
                width: 10px;
                height: 10px;
                border-radius: 50%;
                border: 2px solid var(--surface);
                background: var(--text-dim);
            }

            .menu .icon-slot .dot--good {
                background: var(--positive);
            }

            .menu .icon-slot .dot--free {
                background: var(--presence-chat);
            }

            .menu .icon-slot .dot--recent {
                background: var(--presence-recent, var(--positive));
            }

            .menu .icon-slot .dot--busy {
                background: var(--warning);
            }

            .menu .icon-slot .dot--bad {
                background: var(--negative);
            }

            .menu .icon-slot .dot--xa {
                background: var(--presence-xa);
            }

            /* The label over a dim second line (an account's status). */
            .menu .label.two {
                display: grid;
                line-height: 1.25;
            }

            .menu .label.two > span {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .menu .label .line2 {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            /* Why an item cannot be picked, and a line to be read whole, wrap inside the menu, never cut at its edge. */
            .menu .label.two > .line2.whole,
            .menu button.item:disabled .label.two > .line2,
            .menu button.item.inactive .label.two > .line2 {
                white-space: normal;
                overflow-wrap: anywhere;
            }

            .menu .more-mark {
                display: inline-flex;
                margin-left: 8px;
                color: var(--text-dim);
            }

            /* When a reader read it, at the row's end (room-views.ts). */
            .menu .trail {
                flex: none;
                margin-inline-start: 12px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
            }

            /* An account's unread count, as a chat row draws its own. */
            .menu .badge {
                flex: 0 0 auto;
                min-width: 18px;
                height: 18px;
                padding: 0 5px;
                border-radius: 999px;
                background: var(--accent-fill);
                color: var(--text-on-accent);
                font-size: var(--font-size-tiny);
                font-weight: 700;
                line-height: 1;
                display: grid;
                place-items: center;
            }

            /* The choice in force, among a menu's set of choices. */

            .menu .checked {
                display: inline-flex;
                margin-left: 12px;
                color: var(--accent);
            }

            .quick {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 2px;
                padding: 2px 8px 6px;
                border-bottom: var(--hairline-width) solid var(--hairline);
                margin-bottom: 4px;
                --quick-size: 36px;
            }

            /* A window of five emoji, the rest a sideways scroll away (a
               swipe, a trackpad, or the wheel, turned sideways): the quick
               six, then the picked extras. The "+" stands outside it, at the
               row's end. No scrollbar drawn; a faint fade at an edge with
               more past it. */
            .quick-emoji {
                display: flex;
                flex: none;
                width: calc(5 * var(--quick-size) + 4 * 2px);
                max-width: 100%;
                min-width: 0;
                gap: 2px;
                overflow-x: auto;
                overscroll-behavior-x: contain;
                scrollbar-width: none;
            }

            .quick-emoji::-webkit-scrollbar {
                display: none;
            }

            .quick-emoji.more-end {
                mask-image: linear-gradient(to right, #000 calc(100% - 18px), transparent);
            }

            .quick-emoji.more-start {
                mask-image: linear-gradient(to left, #000 calc(100% - 18px), transparent);
            }

            .quick-emoji.more-start.more-end {
                mask-image: linear-gradient(to right, transparent, #000 18px, #000 calc(100% - 18px), transparent);
            }

            .quick button {
                flex: none;
                width: var(--quick-size);
                height: var(--quick-size);
                border-radius: 50%;
                font-size: 20px;
                line-height: 1;
            }

            .quick button:hover {
                background: var(--menu-hover);
            }

            .quick button.mine {
                background: var(--selection);
            }

            .quick button.more {
                display: grid;
                place-items: center;
                color: var(--text-dim);
            }

            .quick button.more:hover {
                color: var(--text-primary);
            }

            /* A message's views, last under its items: the read pair in
               the accent, "N views", a few readers' faces overlapping. */
            .menu button.views {
                display: flex;
                align-items: center;
                gap: 10px;
                width: 100%;
                padding: 8px 14px;
                text-align: left;
            }

            .menu button.views:hover,
            .menu button.views:focus-visible {
                background: var(--menu-hover);
                outline: none;
            }

            .views .icon-slot {
                color: var(--accent);
            }

            .views .label {
                flex: 1 1 auto;
            }

            .views .faces {
                display: inline-flex;
                --size: 22px;
            }

            .views .faces aim-avatar {
                border-radius: 50%;
                box-shadow: 0 0 0 2px var(--surface);
            }

            .views .faces aim-avatar + aim-avatar {
                margin-inline-start: -7px;
            }

            /* A desktop's menus are tighter: our own
               message's menu, the reaction bar, the read row and every
               group of the menu's order, fits a 720-pixel-tall window whole.
               A phone's (no more than 720 pixels wide) keeps its larger
               rows for a finger. */
            @media (min-width: 721px) {
                .menu {
                    padding: 4px 0;
                }
                .menu button.item,
                .menu button.views {
                    padding-top: 6px;
                    padding-bottom: 6px;
                }
                .menu .sep {
                    margin: 3px 0;
                }
                .quick {
                    padding: 0 8px 4px;
                    margin-bottom: 3px;
                    --quick-size: 32px;
                }
                .quick button {
                    font-size: 19px;
                }
            }

            /* -- dialog ----------------------------------------------- */

            .dialog-scrim {
                position: fixed;
                inset: 0;
                z-index: var(--z-dialog);
                display: grid;
                /* The window's width, not the card's: a card sized by its
                   content (.dialog--three) is held inside it by max-width. */
                grid-template-columns: minmax(0, 1fr);
                place-items: center;
                padding: 24px;
                background: var(--scrim);
            }

            /*
             * One column no wider than the dialog: a grid track grows to its
             * widest unbreakable content otherwise, and a long URL in the
             * link warning would push the text, the ✕ and the buttons out
             * past the dialog's right edge.
             * The hairline keeps the panel apart from a dark theme's chat,
             * which is the same grey.
             */
            .dialog {
                width: 100%;
                max-width: 380px;
                /* A long warning on a phone scrolls inside the panel. */
                max-height: 100%;
                overflow-y: auto;
                padding: 12px var(--gutter) 12px;
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-sheet);
                box-shadow: var(--shadow-sheet);
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                gap: 12px;
            }

            /* The sheet header's (sheet.ts): the title 16px, the close at its end. */
            .dialog .head {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 32px;
                margin-right: -4px;
            }

            .dialog h2 {
                flex: 1;
                min-width: 0;
                margin: 0;
                font-size: var(--font-size-large);
                font-weight: 600;
                overflow-wrap: anywhere;
            }

            /* A URL or a JID breaks anywhere rather than overflowing. */
            .dialog p {
                margin: 0;
                color: var(--text-dim);
                overflow-wrap: anywhere;
                /* A line for each file named. */
                white-space: pre-line;
            }

            /* A warning on what the prompt's field holds (a nick some servers refuse): it stops nothing. */
            .dialog p.hint {
                color: var(--warning);
                font-size: var(--font-size-small);
            }

            .dialog ul {
                margin: 0;
                padding-left: 20px;
                color: var(--text-dim);
                display: grid;
                gap: 4px;
            }

            /* Items to tick (Ui.confirmChecks): a scrolling list when long. */
            .dialog .checks {
                display: grid;
                gap: 2px;
                max-height: min(50vh, 360px);
                overflow-y: auto;
            }

            .dialog .check-row {
                display: flex;
                align-items: flex-start;
                gap: 10px;
                padding: 6px 2px;
                cursor: pointer;
            }

            .dialog .check-row input {
                width: 16px;
                height: 16px;
                flex: none;
                margin: 2px 0 0;
                accent-color: var(--accent-fill);
            }

            .dialog .check-text {
                display: grid;
                min-width: 0;
            }

            .dialog .check-label {
                color: var(--text-primary);
                overflow-wrap: anywhere;
            }

            .dialog .check-sub {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .dialog .phrase-label {
                color: var(--text-primary);
                overflow-wrap: anywhere;
            }

            .dialog input {
                width: 100%;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            /* A contact's name being given (state/contact-name.ts): the
               field under its label, their address read-only under it. */
            .dialog .named {
                display: grid;
                gap: 4px;
                min-width: 0;
            }

            .dialog .field-label {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .dialog .named input + .field-label {
                margin-top: 6px;
            }

            .dialog .dlg-address {
                display: block;
                color: var(--text-primary);
                overflow-wrap: anywhere;
                unicode-bidi: isolate;
                user-select: text;
                -webkit-user-select: text;
            }

            .dialog .buttons {
                display: flex;
                flex-wrap: wrap;
                justify-content: flex-end;
                gap: 8px;
                margin-top: 4px;
            }

            /*
             * Three buttons (Cancel, an alternate, the confirm: "Delete on
             * this device" and "Delete for everyone") stand in one row, the
             * card as wide as that row needs, never narrower
             * than a dialog's 380 pixels. Where the window has no room for
             * the row, a phone's, the card is the usual one and the three
             * stack full width, the confirm on top (data-stack, set by
             * #fitButtons when the row overflows).
             */
            .dialog--three {
                width: min-content;
                min-width: min(380px, 100%);
                max-width: 100%;
                grid-template-columns: auto;
            }

            .dialog--three .buttons {
                flex-wrap: nowrap;
            }

            .dialog--three .buttons .btn {
                white-space: nowrap;
            }

            .dialog--three[data-stack] {
                width: 100%;
                max-width: 380px;
                grid-template-columns: minmax(0, 1fr);
            }

            .dialog--three[data-stack] .buttons {
                flex-direction: column-reverse;
                align-items: stretch;
            }

            .dialog--three[data-stack] .buttons .btn {
                white-space: normal;
            }

            /* -- toast ------------------------------------------------ */

            .toast {
                position: fixed;
                /* The middle of what an app beside the chat leaves: its webview would lie over the words (apphost-pane.ts). */
                left: calc((100% - var(--app-column, 0px)) / 2);
                bottom: 24px;
                transform: translateX(-50%);
                /* Placed by its middle it would get half the window at most. */
                box-sizing: border-box;
                width: max-content;
                max-width: min(calc(100% - var(--app-column, 0px) - 32px), 560px);
                z-index: 50;
                padding: 8px 16px;
                border-radius: var(--radius-card);
                background: var(--text-primary);
                color: var(--surface);
                font-size: var(--font-size-small);
                box-shadow: var(--shadow-raised);
                pointer-events: none;
                /* A line break in the text is kept: the shield's tap names its device on a second line. */
                white-space: pre-line;
            }

            /* A phone: clear of the bottom bar (composer, selection bar, call controls), not over its labels. */
            @media (max-width: 720px) {
                .toast {
                    bottom: calc(env(safe-area-inset-bottom, 0px) + 88px);
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private ui!: UiState;
    /** A menu's search field (`MenuSpec.search`): what is typed in it; a new menu starts empty. */
    @state() private menuQuery = '';
    /** The search field is open (its magnifier tapped); a new menu starts with it shut. */
    @state() private menuSearching = false;

    #unsubscribe: (() => void) | undefined;

    /*
     * Whether the last thing the user did was with a pointer (a click, a
     * right click, a touch) or a key. A menu opened by the pointer takes
     * the focus on its first item, so the keys work at once, but draws no
     * keyboard mark on it until a key is pressed: WebKit counts a focus given from script as a
     * keyboard one. A menu opened from the keyboard (the context-menu key,
     * Shift+F10) shows the mark at once.
     */
    #pointer = false;
    #byPointer = () => {
        this.#pointer = true;
    };
    #byKey = (e: KeyboardEvent) => {
        // A modifier alone (Shift, Ctrl) is no walk through anything.
        if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
        this.#pointer = false;
        this.renderRoot?.querySelectorAll('.menu[data-quiet]').forEach((m) => m.removeAttribute('data-quiet'));
    };

    override connectedCallback() {
        super.connectedCallback();
        this.ui = this.store.ui.state;
        this.#unsubscribe = this.store.ui.subscribe((s) => {
            this.#letGo(s);
            // Words selected when a menu opens stay selected while it is up and after it goes (`#kept`).
            if (s.menu && !this.ui?.menu) {
                const kept = keepSelection();
                this.#kept = kept?.back ?? null;
                // And drawn while it is up: WebKit paints no selection in what is inert (#265).
                keepAwake(kept?.at ?? null);
            } else if (!s.menu && this.ui?.menu) keepAwake(null);
            // A long press on an item belongs to the menu it was in: one closed
            // or replaced by another way (Back, a second finger, a re-render)
            // before it ran out opens nothing over what is on screen now.
            if (s.menu !== this.ui?.menu) {
                this.#cancelItemPress();
                this.menuQuery = '';
                this.menuSearching = false;
            }
            this.ui = s;
        });
        window.addEventListener('keydown', this.#onMediaEscape, true);
        document.addEventListener('keydown', this.#onEscape);
        window.addEventListener('pointerdown', this.#byPointer, true);
        window.addEventListener('keydown', this.#byKey, true);
        this.#width = innerWidth;
        window.addEventListener('resize', this.#onResize);
        window.addEventListener('resize', this.#fitButtons);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        this.#cancelItemPress();
        window.removeEventListener('keydown', this.#onMediaEscape, true);
        document.removeEventListener('keydown', this.#onEscape);
        window.removeEventListener('pointerdown', this.#byPointer, true);
        window.removeEventListener('resize', this.#fitButtons);
        window.removeEventListener('keydown', this.#byKey, true);
        window.removeEventListener('resize', this.#onResize);
        this.#menuLayer?.release(false);
        this.#dialogLayer?.release(false);
        this.#menuLayer = this.#dialogLayer = null;
        keepAwake(null);
    }

    /*
     * The popup menu and the confirm/prompt dialog are layers while they
     * are drawn (modal-layer.ts): the window behind them inert, Tab kept in
     * them, and the focus back on what had it -- the button that opened the
     * menu -- when they go.
     */
    #menuLayer: { el: Element; release: (focusBack?: boolean) => void } | null = null;
    #dialogLayer: { el: Element; release: (focusBack?: boolean) => void } | null = null;
    /** Where the press that ends in a click on the dialog's scrim started. */
    #dialogPress = scrimPress();

    /** What closed in this change wakes the window behind it now (modal-layer.ts `letGo`), before the next draw removes it. */
    #letGo(next: UiState) {
        const prev = this.#drawn;
        if (!prev || prev === next) return;
        const root = this.renderRoot;
        if (prev.menu && !next.menu) root.querySelectorAll('.menu-scrim').forEach(letGo);
        if (prev.dialog && !next.dialog) root.querySelectorAll('.dialog-scrim').forEach(letGo);
        const ids = new Set(next.sheets.map((s) => s.id));
        if (prev.sheets.every((s) => ids.has(s.id))) return;
        // The slots as last drawn, one per sheet of `prev` in its order.
        const slots = [...root.querySelectorAll('.sheet-slot')];
        if (slots.length !== prev.sheets.length) return;
        prev.sheets.forEach((s, i) => !ids.has(s.id) && letGo(slots[i]!));
    }

    #layer(held: { el: Element; release: (focusBack?: boolean) => void } | null, el: HTMLElement | null) {
        if (held?.el === el) return held;
        held?.release();
        return el ? { el, release: holdLayer(el) } : null;
    }

    /** The window's width at the last resize, to tell a keyboard's coming and going from a resize. */
    #width = 0;

    /*
     * A popup menu closes as the window is resized, as a desktop's own menus
     * do: it opens at the point pressed, and the button it came from moves
     * with the layout, so it would stay behind where nothing is. On a touch screen
     * the on-screen keyboard's coming and going resizes the page too --
     * opening a menu often puts the keyboard down -- so there only a change
     * of width (a turn of the phone) closes it.
     */
    #onResize = () => {
        const widthChanged = innerWidth !== this.#width;
        this.#width = innerWidth;
        if (!this.ui.menu) return;
        const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
        if (coarse && !widthChanged) return;
        this.store.ui.closeMenu();
    };

    /*
     * Esc pressed on a <video> or <audio> (its own controls have the focus,
     * in the media viewer or a bubble) is taken before the element sees it
     * and closes the topmost layer: an engine's media controls may keep the
     * key, and the reader means the viewer, not the player. Not in full
     * screen, which the engine leaves on Esc by itself. Esc anywhere else is
     * the sheet's or the dialog's own, or `#onEscape`'s.
     */
    #onMediaEscape = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || e.defaultPrevented || document.fullscreenElement) return;
        if (!e.composedPath().some((n) => n instanceof HTMLMediaElement)) return;
        if (!dismissTopLayer(this.store)) return;
        e.preventDefault();
        e.stopPropagation();
    };

    /*
     * Esc that no sheet, dialog or menu took itself -- the focus fell to the
     * body after a click on something that cannot hold it (WebKit gives a
     * click inside a shadow root's slotted content to no one), or sits in
     * the shell's add-account sheet -- closes the topmost layer, as the
     * Android back gesture does (`dismissTopLayer`). On the document, so it
     * comes before the shell's window-wide shortcuts, which then leave a
     * handled key alone (`defaultPrevented`): a sheet over a chat in
     * selection mode closes first, the selection after.
     */
    #onEscape = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        if (dismissTopLayer(this.store)) e.preventDefault();
    };

    override render() {
        const { sheets, menu, dialog, toast } = this.ui;
        return html`
            ${repeat(
                sheets,
                (s) => s.id,
                (s) => {
                    const render = sheetRenderer(s.kind);
                    const close = () => this.store.ui.close(s.id);
                    if (!render) {
                        console.warn(`anotherim: no sheet registered as "${s.kind}"`);
                        return nothing;
                    }
                    // Esc is a step back (`detail.back`): a page of the sheet's own first.
                    const onClose = (e: Event) => ((e as CustomEvent<{ back?: boolean } | null>).detail?.back ? this.store.ui.back(s.id) : close());
                    // The kind's card size (state/dialogs.ts `DialogMeta`) on the slot, inherited by
                    // the sheet's card; a size set on the kind's own <aim-sheet> still wins.
                    return html`<div class="sheet-slot" data-kind=${s.kind} style=${ifDefined(slotSize(s.kind))} @close=${onClose}>
                        ${render(s.props, { store: this.store, close, id: s.id, mode: 'modal' })}
                    </div>`;
                },
            )}
            ${menu ? this.#menu(menu) : nothing} ${dialog ? this.#dialog(dialog) : nothing}
            ${toast ? html`<div class="toast" role="status">${toast}</div>` : nothing}
        `;
    }

    /** The state as last drawn. */
    #drawn: UiState | null = null;

    /**
     * A three-button dialog's row in one line while the window has room for
     * it, stacked when it has not (`.dialog--three[data-stack]`): measured
     * in the row's own layout each time, so a longer language's labels or a
     * narrower window decide, not a width guessed here.
     */
    #fitButtons = () => {
        const dlg = this.renderRoot?.querySelector<HTMLElement>('.dialog--three');
        if (!dlg) return;
        dlg.removeAttribute('data-stack');
        const row = dlg.querySelector<HTMLElement>('.buttons');
        if (row && (row.scrollWidth > row.clientWidth + 1 || dlg.scrollWidth > dlg.clientWidth + 1)) dlg.setAttribute('data-stack', '');
    };

    override updated() {
        noteFloat(this.renderRoot.querySelector('.toast'));
        this.#drawn = this.ui;
        // Held before the menu takes the focus, so the layer knows what had it.
        this.#dialogLayer = this.#layer(this.#dialogLayer, this.renderRoot.querySelector<HTMLElement>('.dialog-scrim'));
        this.#menuLayer = this.#layer(this.#menuLayer, this.renderRoot.querySelector<HTMLElement>('.menu-scrim'));
        if (!this.ui.menu && this.#kept) {
            // After the focus given back (modal-layer.ts `giveBack`, a microtask queued by the release above).
            queueMicrotask(this.#kept);
            this.#kept = null;
        }
        this.#placeMenu();
        this.#placeSubmenu();
        this.#fitButtons();
        // Focus the dialog's field, else its default button, once it is
        // drawn: Cancel when the confirm is destructive (or asks for it with
        // safeFocus), so a stray Enter or Space removes nothing, the confirm
        // button otherwise.
        const dlg = this.renderRoot.querySelector<HTMLElement>('.dialog');
        if (dlg && !dlg.contains(this.renderRoot.querySelector(':focus'))) {
            const d = this.ui.dialog;
            const first = d?.type === 'confirm' && (d.danger || d.safeFocus) ? '.cancel' : 'button[type=submit]';
            (dlg.querySelector<HTMLElement>('input') ?? dlg.querySelector<HTMLElement>(first))?.focus();
        }
    }

    #placeMenu() {
        // Keep the menu on screen: it opens at the pointer, and a pointer near
        // the right or bottom edge would push it out.
        const el = this.renderRoot.querySelector<HTMLElement>('.menu');
        const m = this.ui.menu;
        if (!el || !m) return;
        // The pointer and the rects are window pixels, `left`/`top` the zoomed
        // page's own (state/scale.ts); the scrim is the window in both.
        const scrim = this.renderRoot.querySelector<HTMLElement>('.menu-scrim');
        const bounds = scrim?.getBoundingClientRect() ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        const k = scrim ? cssPerWindowPx(scrim) : 1;
        // Kept above the point it opened upwards from: no taller than the room there, the rest scrolling.
        el.style.maxHeight = m.up && m.keepAbove ? `${Math.max(120, (m.y - bounds.top - 8) * k)}px` : '';
        // Measured at the left edge: at the pointer it had only the room right of it, and kept that width (issue #249).
        el.style.left = '0';
        const size = el.getBoundingClientRect();
        const p = placeInside(m.up ? { x: m.x, y: m.y - size.height } : m, size, bounds, k);
        el.style.left = `${p.left}px`;
        el.style.top = `${p.top}px`;
        const strip = el.querySelector<HTMLElement>('.quick-emoji');
        if (strip) quickEdges(strip);
        // A submenu opening or closing beside it leaves the menu's focus where it is.
        const fresh = this.#focusedItems !== m.items;
        this.#focusedItems = m.items;
        if (fresh && document.activeElement !== el && !el.contains(document.activeElement)) {
            // Not the address under the title: Enter on a menu just opened is an item's.
            el.toggleAttribute('data-quiet', this.#pointer);
            el.querySelector<HTMLElement>('button.item:not(:disabled):not([hidden])')?.focus({ preventScroll: true });
            this.#kept?.();
        } else if (!fresh && !scrim?.contains(this.#shadowActive())) {
            // The submenu that held the focus closed (the pointer went on to another item): its parent has it.
            const back = this.#rootButtons()[this.#subFrom ?? -1] ?? el.querySelector<HTMLElement>('button:not(:disabled):not(.addr)');
            back?.focus({ preventScroll: true });
        }
    }

    /** The items the menu last took the focus for: a redraw of the same (a submenu opened beside it) does not take it again. */
    #focusedItems: MenuItem[] | null = null;
    /** The item whose submenu was last drawn. */
    #subFrom: number | undefined;
    /** The submenu just opened from the keyboard takes the focus on its first item. */
    #focusSub = false;
    /** The submenu closed by a key: the focus back on its parent item. */
    #focusParent: number | undefined;
    /** Which side of the menu the submenu went to, for the pointer's way there (`aiming`). */
    #subSide: 'right' | 'left' = 'right';

    /**
     * Puts back the words selected when the menu opened (text-selection.ts
     * `keepSelection`): the focus the menu takes, the press on its scrim or
     * an item, and the window going inert may each drop them, and they are
     * to look the same while the menu is up and stay for Ctrl+C after it
     * went, however it went (#231). Put back once the menu has the focus,
     * and once it is gone, after the focus went back to where it was.
     */
    #kept: (() => void) | null = null;

    /** What has the focus in here (a test page's engine may not say). */
    #shadowActive(): Element | null {
        try {
            return (this.renderRoot as ShadowRoot).activeElement;
        } catch {
            return null;
        }
    }

    /** The menu's own item buttons, not the submenu's. */
    #rootButtons(): HTMLButtonElement[] {
        return [...this.renderRoot.querySelectorAll<HTMLButtonElement>('.menu:not(.submenu) button.item')];
    }

    /*
     * The cascading submenu beside its parent item (submenu.ts
     * `placeSubmenu`): at the menu's end, flipped to its other side where
     * the window has no room, and kept inside the window.
     */
    #placeSubmenu() {
        const m = this.ui.menu;
        const sub = this.renderRoot.querySelector<HTMLElement>('.menu.submenu');
        const root = this.renderRoot.querySelector<HTMLElement>('.menu:not(.submenu)');
        if (!m?.child || !sub || !root) {
            if (this.#focusParent !== undefined) this.#rootButtons()[this.#focusParent]?.focus({ preventScroll: true });
            this.#focusParent = undefined;
            this.#subFrom = m?.child?.index;
            return;
        }
        this.#subFrom = m.child.index;
        const parent = this.#rootButtons()[m.child.index];
        if (!parent) return;
        const scrim = this.renderRoot.querySelector<HTMLElement>('.menu-scrim');
        const bounds = scrim?.getBoundingClientRect() ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        const k = scrim ? cssPerWindowPx(scrim) : 1;
        // Measured at the window's corner, where nothing narrows it.
        sub.style.left = '0px';
        sub.style.top = '0px';
        const rtl = getComputedStyle(this).direction === 'rtl';
        const p = placeSubmenu(parent.getBoundingClientRect(), root.getBoundingClientRect(), sub.getBoundingClientRect(), bounds, { k, rtl });
        sub.style.left = `${p.left}px`;
        sub.style.top = `${p.top}px`;
        sub.dataset['side'] = p.side;
        this.#subSide = p.side;
        if (this.#focusSub) {
            this.#focusSub = false;
            sub.toggleAttribute('data-quiet', false);
            sub.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
        } else if (!sub.contains(this.#shadowActive())) {
            sub.toggleAttribute('data-quiet', this.#pointer);
        }
    }

    // -- the cascading submenu's pointer: open on a rest, keep on the way there --

    #hoverTimer: ReturnType<typeof setTimeout> | undefined;
    /** The item the pending hover is for, and whether it waits out the pointer's way to the submenu. */
    #hoverFor = -1;
    #hoverAim = false;
    #lastPoint: { x: number; y: number } | null = null;

    #clearHover() {
        clearTimeout(this.#hoverTimer);
        this.#hoverTimer = undefined;
        this.#hoverFor = -1;
        this.#hoverAim = false;
    }

    /** Open item `n`'s submenu; from the keyboard (or a key's click) its first item takes the focus. */
    #openSub(n: number, focus: boolean) {
        this.#clearHover();
        if (this.ui.menu?.child?.index === n) {
            if (focus) {
                this.#focusSub = true;
                this.#placeSubmenu();
            }
            return;
        }
        if (this.store.ui.openSubmenu(n)) this.#focusSub = focus;
    }

    #closeSub(focusParent: boolean) {
        const child = this.ui.menu?.child;
        if (!child) return;
        this.#clearHover();
        if (focusParent) this.#focusParent = child.index;
        this.store.ui.closeSubmenu();
    }

    /*
     * The pointer over the menu (a mouse's or a pen's): resting on an item
     * with a submenu opens it, on any other closes the open one; crossing
     * other items on the way to the open submenu (`aiming`) waits longer.
     */
    #menuMove(e: PointerEvent) {
        const point = { x: e.clientX, y: e.clientY };
        const from = this.#lastPoint;
        this.#lastPoint = point;
        if (e.pointerType === 'touch' || !cascades()) return;
        const m = this.ui.menu;
        if (!m) return;
        const button = (e.target as Element | null)?.closest?.('button.item');
        const n = button ? this.#rootButtons().indexOf(button as HTMLButtonElement) : -1;
        const open = m.child?.index;
        if (n < 0 || n === open) {
            if (n === open) this.#clearHover();
            return;
        }
        const item = m.items[n];
        const opens = !!item?.more && !item.disabled && !item.inactive;
        if (open === undefined && !opens) {
            this.#clearHover();
            return;
        }
        const sub = this.renderRoot.querySelector<HTMLElement>('.menu.submenu');
        const aim = open !== undefined && !!from && !!sub && aiming(from, point, sub.getBoundingClientRect(), this.#subSide);
        if (this.#hoverFor === n && !aim && !this.#hoverAim) return;
        clearTimeout(this.#hoverTimer);
        this.#hoverFor = n;
        this.#hoverAim = aim;
        this.#hoverTimer = setTimeout(
            () => {
                this.#hoverTimer = undefined;
                this.#hoverFor = -1;
                this.#hoverAim = false;
                if (this.ui.menu !== m && this.ui.menu?.items !== m.items) return;
                if (opens) this.#openSub(n, false);
                else this.#closeSub(false);
            },
            aim ? HOVER_GRACE_MS : HOVER_OPEN_MS,
        );
    }

    /** The submenu's items, drawn beside the parent item: a pick closes the whole menu unless it stays. */
    #submenu(m: MenuSpec, child: { index: number; items: MenuItem[] }) {
        return html`<div
            class="menu submenu"
            role="menu"
            aria-label=${m.items[child.index]?.label ?? ''}
            style="left:0;top:0"
            @click=${(e: Event) => e.stopPropagation()}
            @pointerenter=${() => this.#clearHover()}
            @pointermove=${(e: PointerEvent) => {
                this.#lastPoint = { x: e.clientX, y: e.clientY };
                this.#clearHover();
            }}
        >
            ${child.items.map(
                (i, n) => html`${i.separator && n > 0 ? html`<div class="sep"></div>` : nothing}
                    <button
                        class="item ${i.danger ? 'danger' : ''} ${i.sub ? 'sub' : ''} ${i.inactive ? 'inactive' : ''}"
                        role=${i.checked === undefined ? 'menuitem' : i.toggle ? 'menuitemcheckbox' : 'menuitemradio'}
                        aria-checked=${i.checked === undefined ? nothing : i.checked ? 'true' : 'false'}
                        aria-disabled=${i.inactive ? 'true' : nothing}
                        ?disabled=${i.disabled}
                        @click=${() => this.store.ui.pickInSubmenu(i)}
                    >
                        ${menuItemBody({ ...i, more: false })}
                    </button>`,
            )}
        </div>`;
    }

    #menu(m: MenuSpec) {
        const close = () => this.store.ui.closeMenu();
        return html`<div
            class="menu-scrim"
            @click=${close}
            @contextmenu=${(e: Event) => {
                e.preventDefault();
                close();
            }}
            @keydown=${(e: KeyboardEvent) => this.#menuKey(e)}
        >
            <div
                class="menu"
                role="menu"
                style="left:${m.x}px;top:${m.y}px"
                @click=${(e: Event) => e.stopPropagation()}
                @pointermove=${(e: PointerEvent) => this.#menuMove(e)}
                @pointerleave=${() => {
                    // Gone off the menu, not to the submenu: a submenu waiting to open does not.
                    if (this.#hoverFor !== this.ui.menu?.child?.index) this.#clearHover();
                }}
            >
                ${m.title
                    ? html`<div class="menu-title ${m.items.length || m.quick ? '' : 'alone'} ${m.address ? 'with-address' : ''} ${m.search ? 'with-find' : ''} ${m.caps ? 'caps' : ''}">
                          ${m.search ? this.#findButton(m.search) : nothing}<strong title=${m.title}>${m.title}</strong>${m.address ? this.#menuAddress(m.address) : nothing}${m.subtitle
                              ? html`<span title=${m.subtitle}>${m.subtitle}</span>`
                              : nothing}
                      </div>`
                    : nothing}
                ${m.quick
                    ? html`<div class="quick">
                          <div class="quick-emoji" @wheel=${quickWheel} @scroll=${(e: Event) => quickEdges(e.currentTarget as HTMLElement)}>
                              ${m.quick.emoji.map(
                                  (e) => html`<button
                                      class=${m.quick!.mine.includes(e) ? 'mine' : ''}
                                      title=${e}
                                      @click=${() => {
                                          close();
                                          m.quick!.pick(e);
                                      }}
                                  >
                                      ${e}
                                  </button>`,
                              )}
                          </div>
                          ${m.quick.more
                              ? html`<button
                                    class="more"
                                    title=${t('Add reaction')}
                                    aria-label=${t('Add reaction')}
                                    @click=${() => {
                                        close();
                                        m.quick!.more!();
                                    }}
                                >
                                    ${icon('add', 20)}
                                </button>`
                              : nothing}
                      </div>`
                    : nothing}
                ${m.search && this.menuSearching
                    ? html`<input
                          class="menu-search"
                          type="search"
                          placeholder=${m.search}
                          aria-label=${m.search}
                          .value=${this.menuQuery}
                          @input=${(e: Event) => (this.menuQuery = (e.target as HTMLInputElement).value)}
                      />`
                    : nothing}
                ${m.items.map(
                    (i, n) => html`${i.separator && n > 0 && !this.#menuHides(m, i) ? html`<div class="sep"></div>` : nothing}
                        <button
                            ?hidden=${this.#menuHides(m, i)}
                            class="item ${i.danger ? 'danger' : ''} ${i.large ? 'large' : ''} ${i.sub ? 'sub' : ''} ${i.inactive ? 'inactive' : ''} ${m.child?.index === n ? 'open' : ''}"
                            title=${i.tip ?? nothing}
                            style=${i.ring ? `--ring:${i.ring}` : nothing}
                            data-dim=${i.dim ?? nothing}
                            role=${i.checked === undefined ? 'menuitem' : i.toggle ? 'menuitemcheckbox' : 'menuitemradio'}
                            aria-checked=${i.checked === undefined ? nothing : i.checked ? 'true' : 'false'}
                            aria-disabled=${i.inactive ? 'true' : nothing}
                            aria-haspopup=${i.more ? 'menu' : nothing}
                            aria-expanded=${i.more && cascades() ? (m.child?.index === n ? 'true' : 'false') : nothing}
                            ?disabled=${i.disabled}
                            @click=${(e: MouseEvent) => {
                                // An item that cannot be picked: nothing runs. One
                                // with a menu of its own stays up for it; any other
                                // puts the menu away, as a picked item does.
                                if (i.inactive) {
                                    if (!i.context) close();
                                    return;
                                }
                                // A desktop's submenu opens beside the item; a key's
                                // click (no pointer: detail 0) gives it the focus.
                                if (i.more && cascades()) {
                                    this.#openSub(n, e.detail === 0);
                                    return;
                                }
                                if (!i.stay) close();
                                i.run();
                            }}
                            @contextmenu=${i.context
                                ? (e: MouseEvent) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      this.#cancelItemPress();
                                      this.store.ui.menu({ x: m.x, y: m.y, title: i.label, items: i.context! });
                                  }
                                : nothing}
                            @pointerdown=${i.context ? (e: PointerEvent) => this.#pressItem(e, m, i.label, i.context!) : nothing}
                            @pointermove=${i.context ? (e: PointerEvent) => this.#moveItemPress(e) : nothing}
                            @pointerup=${i.context ? () => this.#cancelItemPress() : nothing}
                            @pointercancel=${i.context ? () => this.#cancelItemPress() : nothing}
                        >
                            ${menuItemBody(i)}
                        </button>`,
                )}
                ${m.search && this.menuSearching && this.menuQuery.trim() && m.items.every((i) => this.#menuHides(m, i))
                    ? html`<div class="menu-empty" role="status">${t('Nothing matches.')}</div>`
                    : nothing}
                ${m.head
                    ? html`${m.items.length || m.quick ? html`<div class="sep"></div>` : nothing}<button
                          class="views"
                          role="menuitem"
                          aria-label=${m.head.aria}
                          @click=${(e: Event) => {
                              // The menu turns into the readers' list where it
                              // stands, a Back row atop (no second menu);
                              // Back draws this one again.
                              const box = (e.currentTarget as HTMLElement).closest('.menu')?.getBoundingClientRect();
                              const at = box ? { x: box.left, y: box.top } : { x: m.x, y: m.y };
                              m.head!.run(at, () => this.store.ui.menu(m));
                          }}
                      >
                          <span class="icon-slot">${icon('doneAll', 18)}</span>
                          <span class="label">${m.head.label}</span>
                          <span class="faces" aria-hidden="true"
                              >${m.head.faces.map(
                                  (f) => html`<aim-avatar nobadge .acc=${f.acc} .jid=${f.jid} .name=${f.name}></aim-avatar>`,
                              )}</span
                          >
                      </button>`
                    : nothing}
            </div>
            ${m.child ? this.#submenu(m, m.child) : nothing}
        </div>`;
    }

    /*
     * The address under a menu's title (the chat row's, in place of a
     * "Copy address" item): a click on it, or on the copy button beside it,
     * puts it on the clipboard and closes the menu.
     */
    #menuAddress(address: string) {
        const copy = () => {
            this.store.ui.closeMenu();
            void this.store.ui.copy(address, t('Address copied'));
        };
        return html`<button type="button" class="addr" title=${t('Copy address')} @click=${copy}>
                <bdi dir="ltr">${shownJid(address)}</bdi></button
            ><button type="button" class="addr addr-copy tool" title=${t('Copy address')} aria-label=${t('Copy address')} @click=${copy}>
                ${icon('contentCopy', 18)}
            </button>`;
    }

    /*
     * A long press on an item with a menu of its own (`context`) opens that
     * menu, as a right click does with a mouse: a finger has no right
     * button, and the engine's own touch-and-hold contextmenu comes late or
     * not at all. The finger is still down on the new menu, so what the
     * engine makes of its lift is swallowed (holdUntilLift, heard on the
     * item too, which the new menu may have taken out of the page) -- the
     * tap on the kind now under the finger among it.
     */
    #itemPress: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | null = null;

    #pressItem(e: PointerEvent, m: MenuSpec, title: string, items: MenuItem[]) {
        if (e.pointerType === 'mouse') return;
        this.#cancelItemPress();
        const held = e.currentTarget as HTMLElement;
        const timer = setTimeout(() => {
            this.#itemPress = null;
            this.store.ui.menu({ x: m.x, y: m.y, title, items });
            // The new menu may take this item out of the page (Lit keeps
            // only as many buttons as it has items).
            holdUntilLift(held);
        }, ITEM_LONG_PRESS_MS);
        this.#itemPress = { timer, x: e.clientX, y: e.clientY };
    }

    #moveItemPress(e: PointerEvent) {
        const p = this.#itemPress;
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > ITEM_SLOP_PX) this.#cancelItemPress();
    }

    #cancelItemPress() {
        if (this.#itemPress) clearTimeout(this.#itemPress.timer);
        this.#itemPress = null;
    }

    /*
     * The keys of a menu, as a desktop's: Up and Down walk the enabled
     * items round the ends, Home and End go to the first and the last,
     * Right (Left in a right-to-left page) opens an item that opens a menu
     * of its own (More ›), Left goes back where the menu has a Back entry, a letter goes to the next item starting with
     * what was typed in the last half second, Tab closes the menu (the
     * focus back on what opened it, as Esc).
     */
    #typeahead = { text: '', at: 0 };

    #menuKey(e: KeyboardEvent) {
        const field = (e.composedPath()[0] as HTMLElement | undefined)?.closest?.('input.menu-search');
        if (field) {
            // Enter picks the first item left; the arrows go into the list; letters are the field's.
            if (e.key === 'Enter') {
                e.preventDefault();
                this.renderRoot.querySelector<HTMLButtonElement>('.menu:not(.submenu) button.item:not(:disabled):not([hidden])')?.click();
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                this.#shutSearch();
                return;
            }
            if (e.key !== 'Tab' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        }
        const shadowActive = (this.renderRoot as ShadowRoot).activeElement;
        const inSub = !!shadowActive?.closest('.menu.submenu');
        const child = this.ui.menu?.child;
        const rtlKeys = getComputedStyle(this).direction === 'rtl';
        // Esc, or Left (Right in a right-to-left page) in it, closes just the open submenu.
        if (child && (e.key === 'Escape' || (e.key === (rtlKeys ? 'ArrowRight' : 'ArrowLeft') && !shadowActive?.closest('.quick')))) {
            e.stopPropagation();
            e.preventDefault();
            this.#closeSub(true);
            return;
        }
        if (e.key === 'Escape' || e.key === 'Tab') {
            e.stopPropagation();
            e.preventDefault();
            // Escape in a menu drawn in another's place goes back to it (the
            // readers' list over a message's menu).
            const back = e.key === 'Escape' ? this.ui.menu?.items.find((i) => i.back) : undefined;
            if (back) back.run();
            else this.store.ui.closeMenu();
            return;
        }
        const items = [
            ...this.renderRoot.querySelectorAll<HTMLButtonElement>(inSub ? '.menu.submenu button:not(:disabled):not([hidden])' : '.menu:not(.submenu) button:not(:disabled):not([hidden])'),
        ];
        const at = items.indexOf((this.renderRoot as ShadowRoot).activeElement as HTMLButtonElement);
        const go = (i: number) => {
            e.preventDefault();
            items[(i + items.length) % items.length]?.focus();
        };
        if (!items.length || stepFocus(e, items, (this.renderRoot as ShadowRoot).activeElement)) return;
        const rtl = getComputedStyle(this).direction === 'rtl';
        // Left and Right walk the reaction strip and its "+", the focused
        // emoji scrolled into the strip's window.
        const active = (this.renderRoot as ShadowRoot).activeElement;
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && active?.closest('.quick')) {
            const row = items.filter((b) => b.closest('.quick'));
            const forward = e.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
            const i = row.indexOf(active as HTMLButtonElement);
            e.preventDefault();
            const next = row[(i + (forward ? 1 : -1) + row.length) % row.length];
            next?.focus({ preventScroll: true });
            next?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
            return;
        }
        if (e.key === (rtl ? 'ArrowLeft' : 'ArrowRight')) {
            if (inSub) {
                e.preventDefault();
                return;
            }
            const item = items[at];
            const spec = item && this.#itemSpec(item);
            if (spec?.more) {
                e.preventDefault();
                if (cascades()) this.#openSub(this.#rootButtons().indexOf(item), true);
                else item.click();
            }
            return;
        }
        // Left goes back to the menu this one replaced, wherever the focus is
        // (account menu › Change account, and back).
        if (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) {
            const back = items.find((b) => this.#itemSpec(b)?.back);
            if (back) {
                e.preventDefault();
                back.click();
            }
            return;
        }
        if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const now = Date.now();
            const text = (now - this.#typeahead.at < 500 ? this.#typeahead.text : '') + e.key.toLocaleLowerCase();
            this.#typeahead = { text, at: now };
            const label = (b: HTMLButtonElement) => (b.querySelector('.label .line1, .label')?.textContent ?? '').trim().toLocaleLowerCase();
            // A repeated letter steps on through the items starting with it; more letters narrow from where the focus is.
            const one = [...text].every((c) => c === text[0]);
            const from = one ? at + 1 : Math.max(at, 0);
            for (let k = 0; k < items.length; k++) {
                const i = (from + k) % items.length;
                if (label(items[i]!).startsWith(one ? text[0]! : text)) return go(i);
            }
        }
    }

    /** The magnifier at a menu title's end (`MenuSpec.search`): a tap opens the field, again shuts it. */
    #findButton(label: string) {
        return html`<button
            type="button"
            class="find ${this.menuSearching ? 'on' : ''}"
            title=${label}
            aria-label=${label}
            aria-expanded=${this.menuSearching ? 'true' : 'false'}
            @click=${async (e: Event) => {
                e.stopPropagation();
                if (this.menuSearching) return this.#shutSearch();
                this.menuSearching = true;
                await this.updateComplete;
                this.renderRoot.querySelector<HTMLInputElement>('input.menu-search')?.focus({ preventScroll: true });
            }}
        >
            ${icon('search', 18)}
        </button>`;
    }

    /** The search field shut, its query with it: every item back, the focus on the first. */
    async #shutSearch() {
        this.menuSearching = false;
        this.menuQuery = '';
        await this.updateComplete;
        this.renderRoot.querySelector<HTMLElement>('.menu:not(.submenu) button.item:not(:disabled):not([hidden])')?.focus({ preventScroll: true });
    }

    /** Whether the search field (`MenuSpec.search`) leaves an item out: its label and subtitle do not hold what is typed. */
    #menuHides(m: MenuSpec, i: MenuItem): boolean {
        const q = m.search && this.menuSearching ? this.menuQuery.trim().toLocaleLowerCase() : '';
        if (!q) return false;
        return !`${i.label} ${i.subtitle ?? ''}`.toLocaleLowerCase().includes(q);
    }

    /** The menu item a button draws (its place among the items' buttons). */
    #itemSpec(button: HTMLButtonElement) {
        return this.ui.menu?.items[this.#rootButtons().indexOf(button)];
    }

    /*
     * Every dialog has a way out that does nothing: Cancel beside the
     * confirm button, the ✕ in its head, Esc, the Android back gesture
     * (state/shell.ts), and a tap on the scrim -- except on a prompt whose
     * text was changed, which only Cancel, ✕ and Esc drop. A confirm with a
     * `typePhrase` keeps its button disabled, and Enter does nothing, until
     * the phrase is typed as shown.
     */
    /** What was typed into a confirm's phrase field, per dialog. */
    #typed = new WeakMap<DialogSpec, string>();

    /** A prompt's warning on what its field holds (`hint`), hidden while it has none. */
    #promptHint(text: string) {
        return html`<p id="dlg-hint" class="hint" role="status" ?hidden=${!text}>${text}</p>`;
    }

    /** A box to tick in a confirm (`checks`, `option`): the dialog flips its `on`. */
    #checkRow(c: { label: string; sub?: string; on: boolean }) {
        return html`<label class="check-row">
            <input
                type="checkbox"
                .checked=${c.on}
                @change=${(e: Event) => {
                    c.on = (e.target as HTMLInputElement).checked;
                    this.requestUpdate();
                }}
            />
            <span class="check-text"><span class="check-label">${c.label}</span>${c.sub ? html`<span class="check-sub">${c.sub}</span>` : nothing}</span>
        </label>`;
    }

    #dialog(d: DialogSpec) {
        const cancel = () => (d.type === 'confirm' ? d.resolve(false) : d.resolve(null));
        const phrase = d.type === 'confirm' ? d.typePhrase : undefined;
        const checks = d.type === 'confirm' ? d.checks : undefined;
        const blank = (v: string) => d.type === 'prompt' && !!d.required && !v.trim();
        const locked = (phrase !== undefined && (this.#typed.get(d) ?? '').trim() !== phrase) || (!!checks && !checks.some((c) => c.on)) || (d.type === 'prompt' && blank(this.#typed.get(d) ?? d.value));
        // A prompt's text kept as it is typed, for its hint and its `required` lock.
        const typing =
            d.type === 'prompt' && (d.hint || d.required)
                ? (e: Event) => {
                      this.#typed.set(d, (e.target as HTMLInputElement).value);
                      this.requestUpdate();
                  }
                : nothing;
        const scrim = () => {
            const typed = this.renderRoot.querySelector<HTMLInputElement>('.dialog #dlg-in');
            if (d.type === 'prompt' && typed && typed.value !== d.value) return;
            cancel();
        };
        const submit = (e: Event) => {
            e.preventDefault();
            if (locked) return;
            if (d.type === 'confirm') d.resolve(true);
            else {
                const value = this.renderRoot.querySelector<HTMLInputElement>('.dialog #dlg-in')?.value ?? '';
                if (blank(value)) return;
                d.resolve(value);
            }
        };
        return html`<div
            class="dialog-scrim"
            @pointerdown=${this.#dialogPress.down}
            @click=${(e: Event) => this.#dialogPress.tapped(e) && scrim()}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    cancel();
                }
                // Tab goes round the dialog, never into the window behind it.
                if (e.key === 'Tab') trapTab(e, e.currentTarget as HTMLElement);
            }}
        >
            <form class="dialog ${d.type === 'confirm' && d.alternate ? 'dialog--three' : ''}" role="alertdialog" aria-label=${d.title} @click=${(e: Event) => e.stopPropagation()} @submit=${submit}>
                <div class="head">
                    <h2>${d.title}</h2>
                    <button type="button" class="x tool" title=${t('Close')} @click=${cancel}>
                        ${icon('close', 18)}<span class="sr-only">${t('Close')}</span>
                    </button>
                </div>
                ${d.text ? html`<p>${d.text}</p>` : nothing}
                ${d.type === 'confirm' && d.list?.length ? html`<ul>${d.list.map((i) => html`<li>${i}</li>`)}</ul>` : nothing}
                ${checks?.length
                    ? html`<div class="checks">
                          ${checks.map((c) => this.#checkRow(c))}
                      </div>`
                    : nothing}
                ${d.type === 'confirm' && d.option ? html`<div class="option">${this.#checkRow(d.option)}</div>` : nothing}
                ${d.type === 'confirm' && d.note ? html`<p>${d.note}</p>` : nothing}
                ${phrase !== undefined
                    ? html`<label class="phrase-label" for="dlg-phrase">${t('To confirm, type “{phrase}”:', { phrase })}</label>
                          <input
                              id="dlg-phrase"
                              class="type-phrase"
                              autocomplete="off"
                              autocapitalize="off"
                              spellcheck="false"
                              .value=${this.#typed.get(d) ?? ''}
                              @input=${(e: Event) => {
                                  this.#typed.set(d, (e.target as HTMLInputElement).value);
                                  this.requestUpdate();
                              }}
                          />`
                    : nothing}
                ${d.type === 'prompt' && d.address
                    ? html`<div class="named">
                          <label class="field-label" for="dlg-in">${d.label}</label>
                          <input id="dlg-in" .value=${d.value} placeholder=${d.placeholder ?? d.label} @input=${typing} />
                          <span class="field-label">${t('Address')}</span>
                          <bdi class="dlg-address" dir=${d.address.includes('@') ? 'ltr' : 'auto'}>${spelledJid(d.address)}</bdi>
                      </div>`
                    : d.type === 'prompt'
                      ? html`<label class="sr-only" for="dlg-in">${d.label}</label>
                            <input
                                id="dlg-in"
                                type=${d.secret ? 'password' : 'text'}
                                .value=${d.value}
                                placeholder=${d.placeholder ?? d.label}
                                aria-describedby=${d.hint ? 'dlg-hint' : nothing}
                                @input=${typing}
                            />
                            ${d.hint ? this.#promptHint(d.hint(this.#typed.get(d) ?? d.value)) : nothing}`
                      : nothing}
                <div class="buttons">
                    ${d.type === 'confirm' && d.noCancel ? nothing : html`<button type="button" class="btn btn--quiet cancel" @click=${cancel}>${(d.type === 'confirm' && d.cancel) || t('Cancel')}</button>`}
                    ${d.type === 'confirm' && d.alternate
                        ? html`<button type="button" class="btn btn--quiet alternate" @click=${() => d.onAlternate?.()}>
                              ${d.alternate}
                          </button>`
                        : nothing}
                    <button type="submit" class="btn ${d.danger ? 'btn--danger' : ''}" ?disabled=${locked}>
                        ${d.confirm}
                    </button>
                </div>
            </form>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-overlays': AimOverlays;
    }
}

/**
 * The modal card's size a kind registered (`registerDialog`'s `width` and
 * `height`), as the custom properties `<aim-sheet>`'s card reads, for the
 * slot it is drawn in; undefined for a kind that registered none, whose
 * card keeps the sheet's defaults or its own inline style.
 */
export function slotSize(kind: string): string | undefined {
    const { width, height } = dialogMeta(kind);
    const parts = [width ? `--sheet-width: ${width}` : '', height ? `--sheet-height: ${height}` : ''].filter(Boolean);
    return parts.length ? parts.join('; ') : undefined;
}
