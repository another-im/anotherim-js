import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { styleMap } from 'lit/directives/style-map.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import { androidShell } from '../state/android-shell.js';
import { holdLayer, isFrontLayer, rearmLayer, scrimPress, trapTab } from './modal-layer.js';
import { cssPerWindowPx } from '../state/scale.js';
import { SHEET_MIN_HEIGHT, SHEET_MIN_WIDTH, keepSheetSize, keptSheetSize, type SheetSize } from '../state/sizes.js';

/**
 * The frame every sheet is drawn in: a card over a scrim on a desktop, the
 * whole window at phone width -- `SheetDialog.qml` and `FullScreenSheet.qml`
 * as one element, since CSS can tell the two apart and QML could not.
 *
 * Content goes in the default slot, buttons in `slot="actions"`; header
 * tools in `slot="header"` before the close (or minimize) button, or in
 * `slot="header-end"` after it (the XML console's Close beside Minimize). `close` is
 * fired by the close button, a click on the scrim and Esc; the owner decides
 * what closing means (`<aim-overlays>` pops the sheet). Once something was
 * typed into one of its text fields the scrim no longer closes it -- a tap
 * beside the card would throw the words away -- and the ✕ and Esc remain.
 *
 * `inline` draws the same card as a column in whatever holds it, with no
 * scrim and nothing over the panes: the conversation details beside the
 * chat (`state/details.ts`). It is not a layer then -- it takes no focus
 * when it comes, gives none back when it goes, and leaves Esc to the shell,
 * which owns the column; only its close button fires `close`.
 *
 * A card on a desktop window is resizable: its edges and corners drag
 * (the card stays centred, so both sides move), the corner's grip, once
 * pressed, takes the arrow keys (it is no stop of Tab's, which goes round
 * the dialog's own controls), and a double-click on an edge gives the kind's own size
 * back. The size is kept per dialog kind (state/sizes.ts), the kind being
 * the one its overlay slot names (`data-kind`) or `size-key`; it is set
 * as --sheet-width/--sheet-height on the card itself, so it wins over the
 * kind's registered size and the sheet's own inline one, and the phone
 * rules, which do not read them, leave the whole window as it was.
 */
@customElement('aim-sheet')
export class AimSheet extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                inset: 0;
                z-index: var(--z-sheet);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 24px;
                background: var(--scrim);
                -webkit-backdrop-filter: blur(calc(var(--fx) * 6px));
                backdrop-filter: blur(calc(var(--fx) * 6px));
            }

            .card {
                position: relative;
                display: flex;
                flex-direction: column;
                width: 100%;
                max-width: var(--sheet-width, 480px);
                /* --sheet-height gives a list a fixed card (the chat picker's 80%). */
                height: var(--sheet-height, auto);
                max-height: 100%;
                background: var(--surface);
                /* Apart from a dark chat of the same grey, as a dialog is. */
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-sheet);
                box-shadow:
                    inset 0 1px 0 rgb(255 255 255 / calc(var(--fx) * 4%)),
                    var(--shadow-sheet);
                overflow: hidden;
            }

            /* The sheet header (docs/ui-primitives.md): 56px, the title 16px, tools at its end. */
            header {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 56px;
                padding: 0 10px 0 var(--gutter);
                flex: 0 0 auto;
            }

            :host([close-first]) header {
                padding-left: 10px;
            }

            /* Docked beside the chat, the bars line up with the chat's and the
               list's: the header's height and hairline, the bottom bar the
               composer's (--footer-height), its buttons on the same middle. */
            :host([inline]) header {
                min-height: var(--header-height);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            :host([inline]) .actions {
                min-height: var(--footer-height);
                /* One row of buttons is the footer's height, two stand clear of its edges. */
                padding-block: 7px;
            }

            h2 {
                flex: 1;
                min-width: 0;
                margin: 0;
                font-size: var(--font-size-large);
                font-weight: 600;
                line-height: 1.2;
                /* A long heading takes a second line on a phone, not the first's end. */
                display: -webkit-box;
                -webkit-box-orient: vertical;
                -webkit-line-clamp: 2;
                overflow: hidden;
                overflow-wrap: break-word;
            }

            /* A heading with a line under it, sized as a chat's name and status line. */
            .titled {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
            }

            h2.two-line {
                flex: none;
                -webkit-line-clamp: 1;
                font-size: inherit;
            }

            .subheading {
                min-width: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* A heading with its count: the words cut short, the chip whole. */
            h2.counted {
                display: flex;
                align-items: center;
                gap: 8px;
            }

            .heading-text {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .heading-count {
                flex: none;
                color: var(--text-dim);
                font-weight: 400;
                font-variant-numeric: tabular-nums;
            }

            /* --sheet-body lets a page of cards sit on the window colour. */
            .body {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                padding: var(--pad, var(--gutter));
                background: var(--sheet-body, transparent);
                /* A URL or a JID in a page wraps rather than scrolling it sideways. */
                overflow-wrap: break-word;
            }

            .actions {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: flex-end;
                gap: 8px;
                min-height: 60px;
                padding: 12px var(--gutter);
                border-top: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            .actions:not(.has) {
                display: none;
            }

            /*
             * A stage (the media viewer): on a desktop a dim backdrop the
             * chat shows faintly through, the picture inset in it -- a
             * click in that margin closes, as the scrim does -- with no card
             * of its own: the header and the stage lie on the backdrop. At
             * phone width (below) the whole window, dark. The body has no
             * padding or scroll of its own; what is shown fits itself to it.
             * The viewer draws its own close button over the picture
             * (own-close), not the header's cross where the desktop's
             * window buttons are.
             */
            :host([stage]) {
                padding: 24px;
                background: rgb(0 0 0 / 82%);
            }

            :host([stage]) .card {
                max-width: none;
                height: 100%;
                border: 0;
                border-radius: 0;
                box-shadow: none;
                background: transparent;
                color: #f2f2f2;
            }

            :host([stage]) header {
                min-height: 0;
                padding-block: 12px;
                padding-left: max(var(--gutter), var(--traffic-lights, 0px));
            }

            :host([stage]) .x {
                color: rgb(255 255 255 / 80%);
            }

            :host([stage]) .x:hover,
            :host([stage]) .x:focus-visible {
                background: rgb(255 255 255 / 14%);
                color: #fff;
            }

            :host([stage]) .body {
                display: flex;
                flex-direction: column;
                padding: 0;
                overflow: hidden;
            }

            @media (max-width: 720px) {
                :host([stage]) {
                    padding: 0;
                    background: #000;
                }

                :host([stage]) .card {
                    background: #0d0d0d;
                }
            }

            @media (max-width: 720px) {
                :host {
                    padding: 0;
                }

                .card {
                    max-width: none;
                    height: 100%;
                    border-radius: 0;
                    border: 0;
                }

                /* The whole window: room for macOS's traffic lights under
                   the overlay title bar (state/window-frame.ts). */
                header {
                    padding-left: max(var(--gutter), var(--traffic-lights, 0px));
                }
            }

            /* The PIN's keypad (pin-pad.ts) on a phone lying on its side needs all its height. */
            @media (max-height: 480px) and (orientation: landscape) {
                :host([whole-on-side]) {
                    --pad: 8px var(--gutter);
                    padding: 0;
                }

                :host([whole-on-side]) .card {
                    max-width: none;
                    height: 100%;
                    border: 0;
                    border-radius: 0;
                }

                :host([whole-on-side]) header {
                    min-height: 44px;
                }
            }

            /*
             * A bare card (the desktop preferences dialog): no header bar --
             * the content draws its own titles -- and the close button
             * floats in the top-right corner in a ring; the body neither
             * pads nor scrolls, so the content can lay out columns that
             * scroll on their own.
             */
            :host([bare]) header {
                min-height: 0;
                position: absolute;
                /* A page with a cover band puts it inside the band (contact-info.ts). */
                top: var(--sheet-x-top, 16px);
                right: var(--sheet-x-end, 16px);
                z-index: 1;
                padding: 0;
                border: 0;
            }

            :host([bare]) h2 {
                display: none;
            }

            :host([bare]) .card {
                position: relative;
            }

            :host([bare]) .x {
                width: 40px;
                height: 40px;
                border-radius: 50%;
                border: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
            }

            :host([bare]) .body {
                display: flex;
                flex-direction: column;
                padding: 0;
                overflow: hidden;
            }

            /*
             * A column beside the chat: no scrim, no card floating in it,
             * the full height of whatever holds it. Placed after the phone
             * rules' :host so a narrow window does not pad it either.
             */
            :host([inline]) {
                position: static;
                inset: auto;
                z-index: auto;
                padding: 0;
                background: transparent;
                display: flex;
                flex: 1 1 auto;
                min-height: 0;
            }

            :host([inline]) .card {
                max-width: none;
                width: 100%;
                height: 100%;
                border-radius: 0;
                border: 0;
                box-shadow: none;
            }

            /* A page of cards on the window colour (--sheet-body) is a
               modal's: beside the chat the column is the chat's surface,
               cards and all, as the list and the chat header are. */
            :host([inline]) .body {
                background: transparent;
            }

            /*
             * The card's edges and corners to drag: thin strips inside the
             * card (it clips what lies outside its rounded corners), the
             * corners larger. None at phone width.
             */
            .grip {
                position: absolute;
                z-index: 2;
                touch-action: none;
            }

            .grip.n,
            .grip.s {
                left: 12px;
                right: 12px;
                height: 5px;
                cursor: ns-resize;
            }

            .grip.e,
            .grip.w {
                top: 12px;
                bottom: 12px;
                width: 5px;
                cursor: ew-resize;
            }

            .grip.n {
                top: 0;
            }

            .grip.s {
                bottom: 0;
            }

            .grip.e {
                right: 0;
            }

            .grip.w {
                left: 0;
            }

            .grip.ne,
            .grip.nw,
            .grip.se,
            .grip.sw {
                width: 14px;
                height: 14px;
            }

            .grip.ne {
                top: 0;
                right: 0;
                cursor: nesw-resize;
            }

            .grip.sw {
                bottom: 0;
                left: 0;
                cursor: nesw-resize;
            }

            .grip.nw {
                top: 0;
                left: 0;
                cursor: nwse-resize;
            }

            .grip.se {
                bottom: 0;
                right: 0;
                cursor: nwse-resize;
            }

            .grip.se:focus-visible {
                outline: none;
                background: var(--selection);
                border-radius: 4px;
            }

            :host(.resizing) .card {
                user-select: none;
            }

            @media (max-width: 720px) {
                .grip {
                    display: none;
                }
            }

            /* A call (the only sheet to minimize) in a low window, a phone on
               its side: the whole window, as at phone width (issue #341). */
            @media (max-height: 560px) {
                :host([minimize]) {
                    padding: 0;
                }

                :host([minimize]) .card {
                    max-width: none;
                    height: 100%;
                    border-radius: 0;
                    border: 0;
                }

                :host([minimize]) .grip {
                    display: none;
                }
            }
        `,
    ];

    @property({ type: String }) heading = '';

    /**
     * A line under the heading, as a chat's header has its status under the
     * name: the heading then at the chat name's size and weight, this line
     * small and dim (the XML console's account and counts). Text or a
     * template; none for the one-line heading.
     */
    @property({ attribute: false }) subheading: unknown = null;

    /**
     * A count beside the heading, in a dim chip as the Contacts window's
     * sections have theirs (the room's members); null for none.
     */
    @property({ attribute: false }) count: number | null = null;

    /** Hide the close button, for a sheet that must be answered (the PIN gate). */
    @property({ type: Boolean }) sticky = false;
    /**
     * A question opened by an event, not by the user (modal-layer.ts
     * `holdLayer`'s `unasked`): what it asks, as a key -- a contact's device,
     * a certificate. Empty for a dialog the user opened. Coming while
     * another layer is up it waits under it; in front, its buttons ignore
     * clicks and keys for a moment, again when the key changes (the next
     * device asked in the same window).
     */
    @property({ type: String }) unasked = '';
    /**
     * An `unasked` question about the very thing the user has open (the
     * certificate of the server they are signing up at): in front of it from
     * the start (`holdLayer`'s `inFront`), its buttons guarded the same.
     */
    @property({ type: Boolean, attribute: 'in-front' }) inFront = false;

    /** Draw the close button before the title, as a full-height picker does. */
    @property({ type: Boolean, reflect: true, attribute: 'close-first' }) closeFirst = false;

    /**
     * The sheet is put aside, not finished: the button wears a chevron and
     * is named "Minimize", and the scrim and Esc do the same. `close` is
     * fired just the same; the owner knows the thing shown lives on (a call
     * in its strip at the top of the window).
     */
    @property({ type: Boolean, reflect: true }) minimize = false;

    /** The media viewer's backdrop: inset on a desktop, the whole window at phone width (see above). */
    @property({ type: Boolean, reflect: true }) stage = false;

    /** The content draws its own close button: the header has none (the media viewer's, over the picture). Esc and the scrim still close. */
    @property({ type: Boolean, reflect: true, attribute: 'own-close' }) ownClose = false;

    /** No header bar, the close button floating in the corner, a body that does not scroll (see above). */
    @property({ type: Boolean, reflect: true }) bare = false;

    /** A column in its container rather than a layer over the window (see above). */
    @property({ type: Boolean, reflect: true }) inline = false;

    /**
     * Inline, a column the reader opened beside the chat (the Contacts
     * window, the call log, Service discovery... attached, state/dialogs.ts):
     * it takes the focus as it comes, as a sheet over the window does, gives
     * it back where it was when it goes, and Esc pressed in it is its own --
     * a step back or the column closed -- rather than the shell's next
     * layer. The details column, which follows the open chat, does not.
     */
    @property({ type: Boolean, reflect: true, attribute: 'take-focus' }) takeFocus = false;

    /** The key the card's size is kept by, when its overlay slot names no kind (a sheet the shell draws). */
    @property({ type: String, attribute: 'size-key' }) sizeKey = '';

    /** The card's size as dragged or kept; null while the kind's own. */
    #size: SheetSize | null = null;
    /** The key `#size` was read for. */
    #sizeFor: string | null = null;

    /** Inline with `take-focus`: what had the focus when the column came. */
    #returnTo: HTMLElement | null = null;

    /**
     * The dialog's mode as state/dialogs.ts names it: `attached` is
     * `inline`, `modal` is not. One state with two names, so a renderer
     * may say either (`ctx.mode`) and nothing that styles `[inline]` moves.
     */
    @property({ type: String, reflect: true, noAccessor: true })
    get mode(): 'modal' | 'attached' {
        return this.inline ? 'attached' : 'modal';
    }
    set mode(value: 'modal' | 'attached') {
        this.inline = value === 'attached';
    }

    #hasActions = false;
    /** Text was typed into a field of the sheet: the scrim leaves it open. */
    #typed = false;
    /** Where the press that the next click ends started: on the scrim or in the card. */
    #press = scrimPress();
    /**
     * A modal sheet is a layer (modal-layer.ts) while it is on the page:
     * what lies behind it is inert, and the focus goes back where it was
     * when it goes.
     */
    #release: ((focusBack?: boolean) => void) | null = null;

    /**
     * Drawn as the right column beside the chat (the shell's slot "column",
     * attached-columns.ts): a full-height column at the window's right edge,
     * whose header holds the window's buttons and drags the window, as the
     * list's does on the left (the owner, 2026-12-03).
     */
    #inColumn = false;

    override connectedCallback() {
        super.connectedCallback();
        this.#inColumn = inRightColumn(this);
        this.addEventListener('keydown', this.#onKey);
        this.addEventListener('input', this.#onInput);
        this.addEventListener('pointerdown', this.#press.down);
        if (!this.inline) this.#release = holdLayer(this, { unasked: !!this.unasked, inFront: this.inFront });
        else if (this.takeFocus) {
            const was = deepActiveElement();
            this.#returnTo = was instanceof HTMLElement && was !== document.body ? was : null;
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.removeEventListener('keydown', this.#onKey);
        this.removeEventListener('input', this.#onInput);
        this.removeEventListener('pointerdown', this.#press.down);
        // The focus was in the sheet, which is gone, so it has fallen to the
        // body; it goes back where it was, if that is still on the page --
        // and not when something else has it (a sheet opened over this one).
        this.#release?.();
        this.#release = null;
        // A column put away: the focus it took goes back, unless it has moved on meanwhile.
        const back = this.#returnTo;
        this.#returnTo = null;
        if (back)
            queueMicrotask(() => {
                const now = deepActiveElement();
                if (back.isConnected && (!now || now === document.body)) back.focus();
            });
    }

    override willUpdate(changed: PropertyValues<this>) {
        // Known at the first draw: a button there may take the focus, and one not shown yet cannot.
        if (!this.hasUpdated) this.#hasActions = [...this.children].some((c) => c.slot === 'actions');
        // `inline` changed, so has `mode`: said in this update, so the
        // attribute follows.
        if (changed.has('inline')) this.requestUpdate('mode', changed.get('inline') ? 'attached' : 'modal');
    }

    override firstUpdated() {
        // A column beside the chat leaves the focus in the composer, unless the reader opened it.
        if (this.inline && !this.takeFocus) return;
        // Not a modal waiting under another layer (an unasked question that
        // came while something was up): it takes the focus when it comes to
        // the front (modal-layer.ts calls `layerFocus`).
        queueMicrotask(() => {
            if (this.inline || isFrontLayer(this)) this.layerFocus();
        });
    }

    /**
     * Focus the first field, else the card, so Esc and Tab land here. On a
     * phone not a field: focusing one pops the keyboard before anything was
     * asked for.
     */
    layerFocus() {
        const first = this.querySelector<HTMLElement>('[autofocus]');
        const field = !!first?.matches('input, textarea, [contenteditable]');
        if (first && !(field && innerWidth < 600)) first.focus();
        else this.renderRoot.querySelector<HTMLElement>('.card')?.focus();
    }

    override render() {
        const resizable = this.#resizable();
        if (resizable) this.#readSize();
        const size = resizable && this.#size ? this.#size : null;
        const vars: Record<string, string> = {};
        if (size?.w) vars['--sheet-width'] = `${size.w}px`;
        if (size?.h) vars['--sheet-height'] = `${size.h}px`;
        return html`<div
            class="card"
            style=${styleMap(vars)}
            role=${this.inline ? 'complementary' : 'dialog'}
            aria-modal=${this.inline ? nothing : 'true'}
            aria-label=${this.heading}
            tabindex="-1"
            @click=${(e: Event) => e.stopPropagation()}
        >
            <header ?data-window-drag=${this.inline && this.#inColumn}>
                ${this.closeFirst ? this.#x() : nothing}
                <slot name="lead"></slot>
                ${this.subheading != null && this.subheading !== ''
                    ? html`<div class="titled"><h2 class="two-line">${this.heading}</h2><div class="subheading">${this.subheading}</div></div>`
                    : this.count === null
                    ? html`<h2>${this.heading}</h2>`
                    : html`<h2 class="counted"><span class="heading-text">${this.heading}</span><span class="heading-count">${this.count}</span></h2>`}
                <slot name="header"></slot>
                ${this.closeFirst ? nothing : this.#x()}
                <slot name="header-end"></slot>
            </header>
            <div class="body"><slot></slot></div>
            <div class="actions ${this.#hasActions ? 'has' : ''}">
                <slot name="actions" @slotchange=${this.#slotChange}></slot>
            </div>
            ${resizable ? this.#grips() : nothing}
        </div>`;
    }

    /** A card over a desktop window: not a column, not the media viewer's stage, not the whole window. */
    #resizable(): boolean {
        return !this.inline && !this.stage && dialogLayout();
    }

    /** The kept size, read once per key: the slot's kind is known once the sheet is on the page. */
    #readSize() {
        const key = this.#key();
        if (key === this.#sizeFor) return;
        this.#sizeFor = key;
        this.#size = keptSheetSize(key);
    }

    #key(): string {
        return this.sizeKey || dialogKindOf(this);
    }

    #grips() {
        return GRIPS.map(
            ([name, x, y]) =>
                html`<div
                    class="grip ${name}"
                    aria-hidden="true"
                    title=${name === 'se' ? t('Resize the dialog') : nothing}
                    tabindex=${name === 'se' ? '-1' : nothing}
                    @pointerdown=${(e: PointerEvent) => this.#gripDown(e, x, y)}
                    @dblclick=${this.#unsize}
                    @keydown=${name === 'se' ? this.#gripKey : nothing}
                ></div>`,
        );
    }

    #card(): HTMLElement | null {
        return this.renderRoot.querySelector<HTMLElement>('.card');
    }

    /**
     * Set the card's size, kept within the room the scrim leaves around it
     * and the smallest card; an axis not given stays as it is. `keep`
     * writes it down for the kind.
     */
    #setSize(w: number | undefined, h: number | undefined, keep: boolean): SheetSize {
        const pad = 48;
        const roomW = Math.max(SHEET_MIN_WIDTH, (this.clientWidth || innerWidth) - pad);
        const roomH = Math.max(SHEET_MIN_HEIGHT, (this.clientHeight || innerHeight) - pad);
        const next: SheetSize = { ...this.#size };
        if (w !== undefined) next.w = Math.round(Math.max(SHEET_MIN_WIDTH, Math.min(w, roomW)));
        if (h !== undefined) next.h = Math.round(Math.max(SHEET_MIN_HEIGHT, Math.min(h, roomH)));
        this.#size = next;
        this.requestUpdate();
        if (keep) keepSheetSize(this.#key(), next);
        return next;
    }

    /*
     * A grab of an edge (x, y: -1 the left or top, 1 the right or bottom, 0
     * not that axis). The card is centred in the scrim, so it grows by
     * twice the pointer's way and its edge stays under the pointer. In the
     * card's CSS pixels, as the chat list's divider counts them.
     */
    #gripDown(e: PointerEvent, x: number, y: number) {
        if (e.button !== 0) return;
        const card = this.#card();
        if (!card) return;
        e.preventDefault();
        e.stopPropagation();
        const grip = e.currentTarget as HTMLElement;
        const k = cssPerWindowPx(card);
        const x0 = e.clientX;
        const y0 = e.clientY;
        const w0 = card.offsetWidth;
        const h0 = card.offsetHeight;
        const at = (ev: PointerEvent) => [x ? w0 + 2 * x * (ev.clientX - x0) * k : undefined, y ? h0 + 2 * y * (ev.clientY - y0) * k : undefined] as const;
        this.classList.add('resizing');
        grip.setPointerCapture?.(e.pointerId);
        const move = (ev: PointerEvent) => void this.#setSize(...at(ev), false);
        const up = (ev: PointerEvent) => {
            this.classList.remove('resizing');
            grip.releasePointerCapture?.(ev.pointerId);
            grip.removeEventListener('pointermove', move);
            grip.removeEventListener('pointerup', up);
            grip.removeEventListener('pointercancel', up);
            this.#setSize(...at(ev), true);
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up);
        grip.addEventListener('pointercancel', up);
    }

    /** The corner's grip from the keyboard: the arrows widen, narrow, lengthen and shorten by 32px. */
    #gripKey = (e: KeyboardEvent) => {
        const card = this.#card();
        const step = { ArrowRight: [32, 0], ArrowLeft: [-32, 0], ArrowDown: [0, 32], ArrowUp: [0, -32] }[e.key];
        if (!card || !step) return;
        e.preventDefault();
        e.stopPropagation();
        const [dw, dh] = step as [number, number];
        this.#setSize(dw ? card.offsetWidth + dw : undefined, dh ? card.offsetHeight + dh : undefined, true);
    };

    /** A double-click on an edge: the kind's own size again, forgotten. */
    #unsize = () => {
        this.#size = null;
        keepSheetSize(this.#key(), null);
        this.requestUpdate();
    };

    #x() {
        if (this.sticky || this.ownClose) return nothing;
        const label = this.minimize ? t('Minimize') : t('Close');
        return html`<button class="x tool" title=${label} @click=${() => this.#close()}>
            ${icon(this.minimize ? 'keyboardArrowDown' : 'close', 18)}<span class="sr-only">${label}</span>
        </button>`;
    }

    override updated(changed: Map<PropertyKey, unknown>) {
        // A sheet that became a column beside the chat is no layer any more, and one that left it is.
        if (changed.has('inline') && this.isConnected) {
            if (this.inline) {
                this.#release?.(false);
                this.#release = null;
            } else if (!this.#release) this.#release = holdLayer(this, { unasked: !!this.unasked, inFront: this.inFront });
        }
        if (changed.has('unasked') && changed.get('unasked') && this.unasked) rearmLayer(this);
        // The scrim is the host, and only a click pressed and let go on it
        // missed the card: one pressed in the card and let go on the scrim
        // (a text selection dragged out) lands on the host too.
        // Asked of the path rather than left to the card's
        // stopPropagation: a click on slotted content reaches the host by
        // the light tree too, where the card is not on the way.
        this.onclick = this.sticky || this.inline ? null : (e) => this.#press.tapped(e) && !this.#typed && this.#close();
    }

    #slotChange(e: Event) {
        const has = (e.target as HTMLSlotElement).assignedElements().length > 0;
        if (has !== this.#hasActions) {
            this.#hasActions = has;
            this.requestUpdate();
        }
    }

    /*
     * Words in a text field or a text area, not a search box's filter or a
     * switch, a slider or a choice: those apply as they change.
     */
    #onInput = (e: Event) => {
        const el = e.composedPath()[0];
        if (el instanceof HTMLTextAreaElement) this.#typed = true;
        else if (el instanceof HTMLElement && el.isContentEditable) this.#typed = true;
        else if (el instanceof HTMLInputElement && TEXT_INPUTS.has(el.type)) this.#typed = true;
    };

    #onKey = (e: KeyboardEvent) => {
        if (this.inline) {
            if (this.takeFocus && e.key === 'Escape') {
                e.stopPropagation();
                this.#close(true);
            }
            return;
        }
        if (e.key === 'Escape' && !this.sticky) {
            e.stopPropagation();
            this.#close(true);
        }
        // Tab goes round the sheet, never into the window behind it.
        if (e.key === 'Tab') trapTab(e, this, this.renderRoot.querySelector<HTMLElement>('.card'));
    };

    /*
     * `back` is set for Esc, a step back rather than a way out: the owner
     * may take it to a page of its own first (`Ui.back`); the ✕ and the
     * scrim close from any page.
     */
    #close(back = false) {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true, detail: { back } }));
    }
}

/** The Back tool for a sheet's lead slot: a sheet's own page steps back to the one before. */
export function sheetBack(onBack: () => void) {
    return html`<button slot="lead" type="button" class="tool back" title=${t('Back')} @click=${onBack}>
        ${icon('arrowBack', 18)}<span class="sr-only">${t('Back')}</span>
    </button>`;
}

/** The shell's phone width (`app-shell.ts`), under which a dialog is drawn as the full-window sheet. */
export const NARROW = '(max-width: 720px)';

/**
 * A dialog on a desktop window (the preferences', contact info's); the
 * full-window sheet at phone width and always in the Android app.
 */
export function dialogLayout(): boolean {
    if (androidShell()) return false;
    return !(typeof matchMedia === 'function' && matchMedia(NARROW).matches);
}

/** The card's grips: the name, and which way each axis moves (-1 the left or top edge, 1 the right or bottom, 0 none). */
const GRIPS: readonly (readonly [string, number, number])[] = [
    ['n', 0, -1],
    ['s', 0, 1],
    ['e', 1, 0],
    ['w', -1, 0],
    ['ne', 1, -1],
    ['nw', -1, -1],
    ['sw', -1, 1],
    ['se', 1, 1],
];

/**
 * The dialog kind a sheet is drawn for: the `data-kind` of the nearest
 * box around it that has one (the overlays' slot, a companion's place),
 * through the shadow roots on the way; '' for none.
 */
export function dialogKindOf(el: Element): string {
    let n: Node | null = el.parentNode;
    while (n) {
        if (n instanceof HTMLElement && n.dataset.kind) return n.dataset.kind;
        n = n instanceof ShadowRoot ? n.host : n.parentNode;
    }
    return '';
}

const TEXT_INPUTS = new Set(['text', 'password', 'email', 'url', 'tel', 'number']);

/** The focused element, through the shadow roots on the way to it. */
export function deepActiveElement(): Element | null {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
}

/** Whether an element takes typed text. */
export function isField(el: Element | null): boolean {
    return el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'));
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-sheet': AimSheet;
    }
}

/** Whether `el` is in the right column beside the chat: an element of the slot "column", across shadow roots. */
function inRightColumn(el: Element): boolean {
    let n: Node | null = el;
    while (n) {
        if (n instanceof HTMLElement && n.slot === 'column') return true;
        n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null);
    }
    return false;
}
