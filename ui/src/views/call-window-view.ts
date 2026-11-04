import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { Call } from '../state/calls.js';
import type { CallWindowMode, CallWindowPage } from '../state/call-window.js';
import { callWindowTitle } from '../state/call-window.js';
import { sameChat } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { duration } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { adoptVideo, feedNative, mediaHome, parkVideo, releaseSinks } from './call-media.js';
import { remoteVideo } from './call-view.js';
import { sheetRenderer } from './sheets/registry.js';
import { holdLayer, trapTab } from './modal-layer.js';
import { windowFrame } from '../state/window-frame.js';
import './window-controls.js';
import './call-view.js';
import './calls.js';
import './avatar.js';

/**
 * The call's own window on the desktop (`?view=call`, state/call-window.ts):
 * the call screen of the sheet (`aim-call-view`), the whole window, with
 * its pin, full screen and tile buttons; or, minimised, the floating tile --
 * the peer's picture (their avatar without one), Mute and Hang up over it
 * while the pointer is on it, dragged anywhere and let go into the nearest
 * corner, a click bringing the window back.
 *
 * The window's own close (its title bar's, Alt+F4) asks "End the call?"
 * while the call is up, as `CallWindowPage.close` decides. The question is
 * a modal layer (modal-layer.ts): the call behind it is inert, Tab goes
 * round its two buttons, Esc is its Cancel, and the focus goes back where
 * it was once it is answered (delta audit Low 10).
 *
 * Where the window has no system title bar (Linux, call-window.ts) the
 * element draws one on top of the call screen, and of its wait, as the XML
 * console window does: the window's title, the window buttons, and its
 * empty space to drag by and double-click, so the bar follows the app's
 * theme rather than GTK's. None on the tile, which has no title bar, nor in full screen,
 * where the system's would be gone too.
 *
 * The frames are drawn here: this window feeds the call's sinks
 * (call-media.ts) and holds their hidden home, as the dock does in the main
 * window, which stops drawing them while the call has this window.
 */
@customElement('aim-call-window')
export class AimCallWindow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                inset: 0;
                display: flex;
                flex-direction: column;
                background: var(--background);
            }

            .media {
                display: none;
            }

            /* The window's own title bar (call-window.ts), as the XML
               console window's: the header bars' height. */
            .titlebar {
                display: flex;
                align-items: center;
                gap: 4px;
                flex: 0 0 auto;
                min-height: var(--header-height);
                padding: 0 var(--gutter);
                background: var(--surface);
                color: var(--text-primary);
                border-bottom: var(--hairline-width) solid var(--hairline);
                user-select: none;
                -webkit-user-select: none;
            }

            .titlebar .heading {
                flex: 1 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                text-align: center;
                font-weight: 600;
            }

            .screen {
                flex: 1 1 auto;
                min-height: 0;
                display: flex;
                flex-direction: column;
            }

            aim-call-view {
                flex: 1 1 auto;
                min-height: 0;
            }

            .wait {
                flex: 1 1 auto;
                display: grid;
                place-items: center;
                color: var(--text-dim);
            }

            /* The floating tile: the whole (small, borderless, on top) window. */
            .tile {
                position: relative;
                flex: 1 1 auto;
                overflow: hidden;
                color: #fff;
                background: #000;
                cursor: grab;
                user-select: none;
                touch-action: none;
            }

            .tile .pic {
                position: absolute;
                inset: 0;
            }

            .tile .pic > video,
            .tile .pic > canvas {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: cover;
            }

            .tile .pic > .self {
                display: none;
            }

            .tile .face {
                position: absolute;
                inset: 0;
                display: grid;
                place-items: center;
                background: color-mix(in srgb, var(--accent) 35%, #111);
            }

            .tile .face aim-avatar {
                --size: 72px;
            }

            .tile .over {
                position: absolute;
                inset: 0;
                display: flex;
                flex-direction: column;
                justify-content: space-between;
                padding: 8px;
                background: linear-gradient(rgb(0 0 0 / 55%), transparent 40%, transparent 60%, rgb(0 0 0 / 55%));
                opacity: 0;
                transition: opacity 0.15s ease;
            }

            .tile:hover .over,
            .tile:focus-within .over {
                opacity: 1;
            }

            .tile .label {
                font-size: var(--font-size-small);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                text-shadow: 0 1px 2px rgb(0 0 0 / 60%);
            }

            .tile .label small {
                font-weight: 400;
                font-variant-numeric: tabular-nums;
                margin-inline-start: 6px;
            }

            .tile .buttons {
                display: flex;
                justify-content: center;
                gap: 12px;
            }

            .tile .buttons button {
                display: grid;
                place-items: center;
                width: 36px;
                height: 36px;
                border-radius: 50%;
                color: #fff;
                background: rgb(255 255 255 / 22%);
                cursor: pointer;
            }

            .tile .buttons button[aria-pressed='true'] {
                color: #000;
                background: #fff;
            }

            .tile .buttons .end {
                color: var(--text-on-negative);
                background: var(--negative);
            }

            /* "End the call?" over the call screen. */
            .confirm {
                position: absolute;
                inset: 0;
                z-index: 10;
                display: grid;
                place-items: center;
                padding: 16px;
                background: rgb(0 0 0 / 45%);
            }

            .confirm section {
                width: min(340px, 100%);
                padding: 20px;
                border-radius: var(--radius-sheet);
                color: var(--text-primary);
                background: var(--surface);
                box-shadow: var(--shadow-sheet);
            }

            .confirm h2 {
                margin: 0 0 8px;
                font-size: 18px;
            }

            .confirm p {
                margin: 0 0 16px;
                color: var(--text-dim);
            }

            .confirm .row {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
            }

            .confirm button {
                padding: 8px 14px;
                border-radius: var(--radius-control);
                background: var(--menu-hover);
            }

            .confirm .danger {
                color: var(--text-on-negative);
                background: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ attribute: false }) page!: CallWindowPage;

    @state() private call: Call | null = null;
    @state() private mode: CallWindowMode = { mini: false, pinned: false, fullscreen: false };
    @state() private confirming = false;
    @state() private synced = false;
    @state() private name = '';
    @state() private tick = 0;

    @query('.media') private home?: HTMLElement;
    @query('.tile .pic') private pic?: HTMLElement;
    @query('.confirm') private confirmEl?: HTMLElement;

    #unsubscribe: Array<() => void> = [];
    #clock: ReturnType<typeof setInterval> | undefined;
    #fed = '';
    #title = '';
    #frameOff: (() => void) | undefined;
    /** The tile or not, as last read: the shell's word on the title bar changes with it. */
    #mini: boolean | undefined;
    #press: { id: number; x: number; y: number; dragging: boolean } | null = null;
    /** The question's layer, while it is up. */
    #layer: { el: HTMLElement; release: (focusBack?: boolean) => void } | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.#unsubscribe = [this.store.subscribe(() => this.#read()), this.page.subscribe(() => this.#read())];
        this.#frameOff = windowFrame()?.subscribe(() => this.requestUpdate());
        this.#read();
        this.#clock = setInterval(() => this.tick++, 1000);
        document.addEventListener('keydown', this.#key);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const u of this.#unsubscribe) u();
        this.#unsubscribe = [];
        this.#frameOff?.();
        this.#frameOff = undefined;
        clearInterval(this.#clock);
        document.removeEventListener('keydown', this.#key);
        this.#layer?.release(false);
        this.#layer = null;
        if (this.page.key) releaseSinks(this.page.key);
        mediaHome(null);
    }

    override firstUpdated() {
        mediaHome(this.home ?? null);
    }

    override updated() {
        this.#holdQuestion();
        const c = this.call;
        if (!c) return;
        if (this.mode.mini) {
            const box = this.pic;
            if (box && remoteVideo(c)) {
                const s = adoptVideo(c.key, box);
                const native = !!c.remoteVideoName;
                s.remote.hidden = native;
                s.remoteNative.canvas.hidden = !native;
            } else {
                parkVideo(c.key);
            }
        }
    }

    #read() {
        const s = this.store.state;
        const c = this.page.call;
        this.call = c;
        this.mode = this.page.mode;
        if (this.#mini !== undefined && this.#mini !== this.mode.mini) {
            // The tile has no title bar, the window back from it its own
            // again (window_frame.rs, call_windows.rs draws_title_bar).
            void windowFrame()?.refresh();
        }
        this.#mini = this.mode.mini;
        this.confirming = this.page.confirming;
        this.synced = this.page.synced;
        const entry = c ? s.chats.find((x) => sameChat(x, c.acc, c.peer)) : undefined;
        this.name = entry?.name || c?.peer || '';
        if (c) {
            // The frames, drawn here and only here.
            const fed = `${c.remoteVideoName}|${c.cameraOff ? '' : c.selfVideoName}`;
            if (fed !== this.#fed) {
                this.#fed = fed;
                feedNative(c.key, c.remoteVideoName, c.cameraOff ? '' : c.selfVideoName);
            }
            const title = callWindowTitle(this.name);
            if (title !== this.#title) {
                this.#title = title;
                document.title = title;
                this.page.shell.setTitle(title);
            }
        } else if (this.#fed && this.page.key) {
            this.#fed = '';
            feedNative(this.page.key, '', '');
        }
    }

    /** The question is a layer while it is drawn; the focus on its Cancel as it comes. */
    #holdQuestion() {
        const el = this.confirmEl ?? null;
        if (this.#layer && this.#layer.el !== el) {
            this.#layer.release();
            this.#layer = null;
        }
        if (el && !this.#layer) {
            this.#layer = { el, release: holdLayer(el) };
            el.querySelector<HTMLElement>('[data-action=keep]')?.focus();
        }
    }

    #key = (e: KeyboardEvent) => {
        if (this.#layer) {
            // The question first: Esc is its Cancel, Tab stays in it.
            if (e.key === 'Escape') {
                e.preventDefault();
                this.page.cancelClose();
                return;
            }
            trapTab(e, this.#layer.el);
            if (e.key === 'Tab') return;
        }
        if (this.page.onKey(e)) e.preventDefault();
    };

    #tool(e: CustomEvent<{ tool: string }>) {
        switch (e.detail.tool) {
            case 'pin':
                this.page.setPinned(!this.mode.pinned);
                return;
            case 'fullscreen':
                this.page.toggleFullscreen();
                return;
            case 'mini':
                this.page.setMini(true);
                return;
        }
    }

    override render() {
        const c = this.call;
        return html`<div class="media" aria-hidden="true"></div>
            ${this.#titleBar()} ${!c
                ? html`<div class="wait" role="status">${this.synced ? t('Call ended') : t('Connecting…')}</div>`
                : this.mode.mini
                  ? this.#tile(c)
                  : html`<div class="screen" @window-tool=${(e: CustomEvent<{ tool: string }>) => this.#tool(e)}>${this.#screen(c)}</div>`}
            ${this.confirming && !this.mode.mini ? this.#confirm() : nothing}`;
    }

    /** The window's title bar, where the page draws it (see the class comment). */
    #titleBar() {
        const frame = windowFrame();
        if (!frame?.titleBar || this.mode.mini || this.mode.fullscreen || frame.fullscreen) return nothing;
        return html`<header class="titlebar" data-window-drag>
            <aim-window-controls side="start"></aim-window-controls>
            <span class="heading">${this.name ? callWindowTitle(this.name) : document.title}</span>
            <aim-window-controls side="end"></aim-window-controls>
        </header>`;
    }

    /** The call dialog's content in its 'window' surface (views/calls.ts, state/dialogs.ts). */
    #screen(c: Call) {
        const render = sheetRenderer('call');
        if (!render) return nothing;
        return render({ sid: c.key, windowTools: this.page.canPlace ? this.mode : { ...this.mode, canPlace: false } }, { store: this.store, close: () => this.page.close(), id: 0, mode: 'window' });
    }

    #tile(c: Call) {
        const over = c.state === 'ended' || c.state === 'failed';
        const ringingIn = c.state === 'ringing' && c.direction === 'incoming';
        const clock = c.state === 'active' && c.startedAt ? duration(Date.now() - c.startedAt) : '';
        return html`<div
            class="tile"
            role="group"
            aria-label=${callWindowTitle(this.name)}
            @pointerdown=${this.#down}
            @pointermove=${this.#move}
            @pointerup=${this.#up}
            @pointercancel=${() => (this.#press = null)}
        >
            ${remoteVideo(c)
                ? html`<div class="pic"></div>`
                : html`<div class="face"><aim-avatar .acc=${c.acc} .jid=${c.peer} .name=${this.name}></aim-avatar></div>`}
            <div class="over">
                <div class="label">${this.name}${clock ? html`<small>${clock}</small>` : nothing}</div>
                <div class="buttons">
                    ${over
                        ? nothing
                        : ringingIn
                          ? html`${this.#button('accept', 'call', t('Answer'), '')} ${this.#button('reject', 'callEnd', t('Decline'), 'end')}`
                          : html`${this.#button('mute', c.muted ? 'micOff' : 'mic', t('Mute'), '', c.muted)} ${this.#button('hangup', 'callEnd', t('Hang up'), 'end')}`}
                    ${this.#restoreButton()}
                </div>
            </div>
        </div>`;
    }

    #button(action: string, glyph: 'mic' | 'micOff' | 'call' | 'callEnd', label: string, cls: string, pressed?: boolean) {
        return html`<button
            class=${cls}
            data-action=${action}
            title=${label}
            aria-label=${label}
            aria-pressed=${pressed === undefined ? nothing : pressed ? 'true' : 'false'}
            @click=${(e: Event) => {
                e.stopPropagation();
                this.page.act(action);
            }}
        >
            ${icon(glyph, 18)}
        </button>`;
    }

    #restoreButton() {
        return html`<button
            data-action="restore"
            title=${t('Show the call')}
            aria-label=${t('Show the call')}
            @click=${(e: Event) => {
                e.stopPropagation();
                this.page.setMini(false);
            }}
        >
            ${icon('fullscreen', 18)}
        </button>`;
    }

    // -- the tile under the pointer: a click restores, a drag moves it --

    #down = (e: PointerEvent) => {
        if (e.button !== 0 || (e.composedPath()[0] as HTMLElement | null)?.closest?.('button')) return;
        this.#press = { id: e.pointerId, x: e.clientX, y: e.clientY, dragging: false };
    };

    #move = (e: PointerEvent) => {
        const p = this.#press;
        if (!p || p.id !== e.pointerId || p.dragging) return;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_SLOP) return;
        // The system moves the window from here; the shell puts it in its
        // corner once it rests (CallWindowPage, `call_window_snap`).
        p.dragging = true;
        this.page.drag(e.pointerType === 'touch');
    };

    #up = (e: PointerEvent) => {
        const p = this.#press;
        this.#press = null;
        if (!p || p.id !== e.pointerId || p.dragging) return;
        this.page.setMini(false);
    };

    #confirm() {
        return html`<div class="confirm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
            <section>
                <h2 id="confirm-title">${t('End the call?')}</h2>
                <p>${this.name ? t('Closing this window ends the call with {name}.', { name: this.name }) : t('Closing this window ends the call.')}</p>
                <div class="row">
                    <button data-action="keep" @click=${() => this.page.cancelClose()}>${t('Cancel')}</button>
                    <button class="danger" data-action="end" @click=${() => this.page.confirmEnd()}>${t('End call')}</button>
                </div>
            </section>
        </div>`;
    }
}

/** How far the pointer moves before a press on the tile is a drag rather than a click. */
export const DRAG_SLOP = 4;

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-window': AimCallWindow;
    }
}
