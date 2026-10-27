import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import type { Store } from '../state/store.js';
import type { DialogSpec, MenuSpec, UiState } from '../state/ui.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { sheetRenderer } from './sheets/registry.js';
import { t } from '../i18n/index.js';
import { cssPerWindowPx, placeInside } from '../state/scale.js';
import { dismissTopLayer } from '../state/shell.js';
import { dialogMeta } from '../state/dialogs.js';
import './sheet.js';
import './features.js';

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

            .menu {
                position: fixed;
                min-width: 200px;
                /* Of the window (a fixed box's containing block), not 100vw/vh,
                   which Chromium zooms with the page (state/scale.ts). */
                max-width: min(320px, calc(100% - 16px));
                max-height: calc(100% - 16px);
                overflow-y: auto;
                padding: 6px 0;
                background: var(--surface);
                border-radius: var(--radius-control);
                box-shadow: var(--shadow-sheet);
                border: var(--hairline-width) solid var(--hairline);
            }

            .menu-title {
                padding: 6px 14px 8px;
                border-bottom: var(--hairline-width) solid var(--hairline);
                margin-bottom: 4px;
            }

            .menu-title strong {
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .menu-title span {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .menu button.item {
                display: flex;
                align-items: center;
                gap: 10px;
                width: 100%;
                padding: 8px 14px;
                text-align: left;
            }

            .menu button.item:hover:not(:disabled),
            .menu button.item:focus-visible {
                background: var(--menu-hover);
                outline: none;
            }

            .menu button.item:disabled {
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

            .menu .icon-slot .dot--recent {
                background: var(--presence-recent, var(--positive));
            }

            .menu .icon-slot .dot--busy {
                background: var(--warning);
            }

            .menu .icon-slot .dot--bad {
                background: var(--negative);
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

            .menu .more-mark {
                display: inline-flex;
                margin-left: 8px;
                color: var(--text-dim);
            }

            /* An account's unread count, as a chat row draws its own. */
            .menu .badge {
                flex: 0 0 auto;
                min-width: 18px;
                height: 18px;
                padding: 0 5px;
                border-radius: 999px;
                background: var(--accent);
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
                justify-content: space-between;
                gap: 2px;
                padding: 2px 8px 6px;
                border-bottom: var(--hairline-width) solid var(--hairline);
                margin-bottom: 4px;
            }

            .quick button {
                width: 36px;
                height: 36px;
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

            /* -- dialog ----------------------------------------------- */

            .dialog-scrim {
                position: fixed;
                inset: 0;
                z-index: var(--z-dialog);
                display: grid;
                place-items: center;
                padding: 24px;
                background: var(--scrim);
            }

            /*
             * One column no wider than the dialog: a grid track grows to its
             * widest unbreakable content otherwise, and a long URL in the
             * link warning (the user's screenshot, 2026-10-05) pushed the
             * text, the ✕ and the buttons out past the dialog's right edge.
             * The hairline keeps the panel apart from a dark theme's chat,
             * which is the same grey.
             */
            .dialog {
                width: 100%;
                max-width: 380px;
                /* A long warning on a phone scrolls inside the panel. */
                max-height: 100%;
                overflow-y: auto;
                padding: 18px var(--gutter) 12px;
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-sheet);
                box-shadow: var(--shadow-sheet);
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                gap: 12px;
            }

            .dialog .head {
                display: flex;
                align-items: flex-start;
                gap: 8px;
                margin-right: -8px;
            }

            .dialog h2 {
                flex: 1;
                min-width: 0;
                margin: 0;
                font-size: var(--font-size-large);
                overflow-wrap: anywhere;
            }

            /* A URL or a JID breaks anywhere rather than overflowing. */
            .dialog p {
                margin: 0;
                color: var(--text-dim);
                overflow-wrap: anywhere;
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
                width: auto;
                flex: none;
                margin: 2px 0 0;
                padding: 0;
                accent-color: var(--accent);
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
                justify-content: flex-end;
                gap: 8px;
            }

            /* Cancel reads as a button, not as a word beside the real one. */
            .dialog .cancel,
            .dialog .alternate {
                border: var(--hairline-width) solid var(--hairline);
            }

            /* -- toast ------------------------------------------------ */

            .toast {
                position: fixed;
                left: 50%;
                bottom: 24px;
                transform: translateX(-50%);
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
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private ui!: UiState;

    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.ui = this.store.ui.state;
        this.#unsubscribe = this.store.ui.subscribe((s) => (this.ui = s));
        window.addEventListener('keydown', this.#onMediaEscape, true);
        document.addEventListener('keydown', this.#onEscape);
        this.#width = innerWidth;
        window.addEventListener('resize', this.#onResize);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        window.removeEventListener('keydown', this.#onMediaEscape, true);
        document.removeEventListener('keydown', this.#onEscape);
        window.removeEventListener('resize', this.#onResize);
    }

    /** The window's width at the last resize, to tell a keyboard's coming and going from a resize. */
    #width = 0;

    /*
     * A popup menu closes as the window is resized, as a desktop's own menus
     * do: it opens at the point pressed, and the button it came from moves
     * with the layout, so it stayed behind where nothing was (the user,
     * 2026-10-16: "I press '...' in the chat to open menu and start resizing
     * the window and it is staying in the same place"). On a touch screen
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

    override updated() {
        this.#placeMenu();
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
        const p = placeInside(m, el.getBoundingClientRect(), bounds, k);
        el.style.left = `${p.left}px`;
        el.style.top = `${p.top}px`;
        if (document.activeElement !== el && !el.contains(document.activeElement)) {
            el.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
        }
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
            >
                ${m.title
                    ? html`<div class="menu-title">
                          <strong>${m.title}</strong>${m.subtitle ? html`<span>${m.subtitle}</span>` : nothing}
                      </div>`
                    : nothing}
                ${m.quick
                    ? html`<div class="quick">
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
                      </div>`
                    : nothing}
                ${m.items.map(
                    (i, n) => html`${i.separator && n > 0 ? html`<div class="sep"></div>` : nothing}
                        <button
                            class="item ${i.danger ? 'danger' : ''} ${i.sub ? 'sub' : ''}"
                            role=${i.checked === undefined ? 'menuitem' : i.toggle ? 'menuitemcheckbox' : 'menuitemradio'}
                            aria-checked=${i.checked === undefined ? nothing : i.checked ? 'true' : 'false'}
                            ?disabled=${i.disabled}
                            @click=${() => {
                                if (!i.stay) close();
                                i.run();
                            }}
                            @contextmenu=${i.context
                                ? (e: MouseEvent) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      this.store.ui.menu({ x: m.x, y: m.y, title: i.label, items: i.context! });
                                  }
                                : nothing}
                        >
                            ${i.avatar
                                ? html`<span class="icon-slot avatar"
                                      ><aim-avatar style="--size:28px" .acc=${i.avatar.acc} .jid=${i.avatar.jid} .name=${i.avatar.name}></aim-avatar
                                      >${i.dot !== undefined ? html`<span class="dot dot--${i.dot || 'idle'}"></span>` : nothing}</span
                                  >`
                                : html`<span class="icon-slot">${i.icon ? icon(i.icon, 18) : nothing}</span>`}
                            ${i.subtitle
                                ? html`<span class="label two"
                                      ><span class="line1">${i.label}</span><span class="line2">${i.subtitle}</span></span
                                  >`
                                : html`<span class="label">${i.label}</span>`}
                            ${i.badge ? html`<span class="badge">${i.badge > 999 ? '999+' : i.badge}</span>` : nothing}
                            ${i.checked ? html`<span class="checked">${icon('check', 18)}</span>` : nothing}
                            ${i.more ? html`<span class="more-mark">${icon('chevronRight', 18)}</span>` : nothing}
                        </button>`,
                )}
            </div>
        </div>`;
    }

    #menuKey(e: KeyboardEvent) {
        if (e.key === 'Escape') {
            e.stopPropagation();
            this.store.ui.closeMenu();
            return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const items = [...this.renderRoot.querySelectorAll<HTMLButtonElement>('.menu button:not(:disabled)')];
        const at = items.indexOf(this.renderRoot.querySelector(':focus') as HTMLButtonElement);
        const next = items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
        next?.focus();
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

    #dialog(d: DialogSpec) {
        const cancel = () => (d.type === 'confirm' ? d.resolve(false) : d.resolve(null));
        const phrase = d.type === 'confirm' ? d.typePhrase : undefined;
        const checks = d.type === 'confirm' ? d.checks : undefined;
        const locked = (phrase !== undefined && (this.#typed.get(d) ?? '').trim() !== phrase) || (!!checks && !checks.some((c) => c.on));
        const scrim = () => {
            const typed = this.renderRoot.querySelector<HTMLInputElement>('.dialog #dlg-in');
            if (d.type === 'prompt' && typed && typed.value !== d.value) return;
            cancel();
        };
        const submit = (e: Event) => {
            e.preventDefault();
            if (locked) return;
            if (d.type === 'confirm') d.resolve(true);
            else d.resolve(this.renderRoot.querySelector<HTMLInputElement>('.dialog #dlg-in')?.value ?? '');
        };
        return html`<div
            class="dialog-scrim"
            @click=${scrim}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    cancel();
                }
            }}
        >
            <form class="dialog" role="alertdialog" aria-label=${d.title} @click=${(e: Event) => e.stopPropagation()} @submit=${submit}>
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
                          ${checks.map(
                              (c) => html`<label class="check-row">
                                  <input
                                      type="checkbox"
                                      .checked=${c.on}
                                      @change=${(e: Event) => {
                                          c.on = (e.target as HTMLInputElement).checked;
                                          this.requestUpdate();
                                      }}
                                  />
                                  <span class="check-text"><span class="check-label">${c.label}</span>${c.sub ? html`<span class="check-sub">${c.sub}</span>` : nothing}</span>
                              </label>`,
                          )}
                      </div>`
                    : nothing}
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
                          <input id="dlg-in" .value=${d.value} placeholder=${d.placeholder ?? d.label} />
                          <span class="field-label">${t('Address')}</span>
                          <bdi class="dlg-address" dir=${d.address.includes('@') ? 'ltr' : 'auto'}>${d.address}</bdi>
                      </div>`
                    : d.type === 'prompt'
                      ? html`<label class="sr-only" for="dlg-in">${d.label}</label>
                            <input id="dlg-in" .value=${d.value} placeholder=${d.placeholder ?? d.label} />`
                      : nothing}
                <div class="buttons">
                    <button type="button" class="btn btn--quiet cancel" @click=${cancel}>${t('Cancel')}</button>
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
