import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { windowFrame, type ResizeDirection, type WindowButton, type WindowFrame } from '../state/window-frame.js';
import { icon } from './icon.js';
import { toggleRow } from './settings-rows.js';
import { installWindowDrag } from './window-drag.js';

/*
 * The window's own title bar on Linux (`state/window-frame.ts`): the window
 * buttons at the ends of the header bars, the invisible resize edges an
 * undecorated window needs, and the one row in Preferences. Under macOS's
 * overlay title bar only the drag strip of a screen with no header bar and
 * the row are drawn: the traffic lights and the window's edges are the
 * system's.
 *
 * The buttons are libadwaita's: a 24px round, faintly filled face in a 34px
 * target, the desktop's buttons in the desktop's order on the desktop's side
 * (`button-layout`, GNOME's default being close alone, at the right). Each
 * is a focusable button with its name for a screen reader.
 */

/** Lucide's icons for the buttons (tools/icons-from-lucide.mjs), at 16px in the round face. */
const FACES = {
    minimize: 'windowMinimize',
    maximize: 'windowMaximize',
    restore: 'windowRestore',
    close: 'close',
} as const;

const buttonStyles = css`
    :host {
        display: flex;
        align-items: center;
        flex: 0 0 auto;
    }

    :host([hidden]) {
        display: none;
    }

    button {
        display: grid;
        place-items: center;
        width: 34px;
        height: 34px;
        padding: 0;
        margin: 0;
        border: 0;
        background: none;
        color: var(--text-primary, currentColor);
        cursor: pointer;
        font: inherit;
    }

    .face {
        position: relative;
        display: grid;
        place-items: center;
        width: 24px;
        height: 24px;
        border-radius: 50%;
    }

    /* The face's tint is the glyph's own colour, faintly: 10%, 15% under
       the pointer, 30% pressed, as libadwaita draws it. */
    .face::before {
        content: '';
        position: absolute;
        inset: 0;
        border-radius: 50%;
        background: currentColor;
        opacity: 0.1;
    }

    button:hover .face::before {
        opacity: 0.15;
    }

    button:active .face::before {
        opacity: 0.3;
    }

    button:focus-visible {
        outline: none;
    }

    button:focus-visible .face {
        outline: 2px solid var(--accent, Highlight);
        outline-offset: 1px;
    }

    .face svg {
        position: relative;
    }
`;

/** The labels, also each button's tooltip. */
function label(b: WindowButton, maximized: boolean): string {
    switch (b) {
        case 'minimize':
            return t('Minimize');
        case 'maximize':
            return maximized ? t('Restore') : t('Maximize');
        case 'close':
            return t('Close');
    }
}

function press(frame: WindowFrame, b: WindowButton): void {
    const done = b === 'minimize' ? frame.minimize() : b === 'maximize' ? frame.toggleMaximize() : frame.close();
    void done.catch(() => undefined);
}

function buttons(frame: WindowFrame, list: readonly WindowButton[]) {
    const max = frame.maximized;
    return list.map(
        (b) =>
            html`<button
                type="button"
                class="window-button ${b}"
                data-button=${b}
                title=${label(b, max)}
                aria-label=${label(b, max)}
                @click=${() => press(frame, b)}
            >
                <span class="face">${icon(FACES[b === 'maximize' && max ? 'restore' : b], 16)}</span>
            </button>`,
    );
}

/** One header bar's end: `side="start"` or `side="end"`; nothing unless the page draws the title bar. */
@customElement('aim-window-controls')
export class WindowControls extends LitElement {
    static override styles = [
        buttonStyles,
        css`
            :host([side='start']) {
                margin-inline-end: 4px;
                margin-inline-start: -6px;
            }

            :host([side='end']) {
                margin-inline-start: 4px;
                margin-inline-end: -6px;
            }
        `,
    ];

    @property({ reflect: true }) side: 'start' | 'end' = 'end';

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = windowFrame()?.subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const frame = windowFrame();
        const list = frame?.csd ? frame.layout[this.side] : [];
        this.hidden = !list.length;
        if (!frame || !list.length) return nothing;
        return buttons(frame, list);
    }
}

const EDGES: ReadonlyArray<[string, ResizeDirection]> = [
    ['n', 'North'],
    ['s', 'South'],
    ['e', 'East'],
    ['w', 'West'],
    ['ne', 'NorthEast'],
    ['nw', 'NorthWest'],
    ['se', 'SouthEast'],
    ['sw', 'SouthWest'],
];

/**
 * Over the whole window, on the document's root beside the body
 * (`installWindowFrame`): the resize edges, 6px inside each side and 10px
 * at each corner, while the window is neither maximised nor full screen (an
 * undecorated window has no frame to resize by on some desktops), reaching
 * out into the shadow while the window is drawn as libadwaita's; and, while no header bar is on
 * screen (`WindowFrame.bare`), a strip across the top to drag by with the
 * buttons at its ends. Under macOS's overlay title bar only the strip, with
 * room at its start for the traffic lights (`--traffic-lights`).
 */
@customElement('aim-window-frame')
export class WindowFrameLayer extends LitElement {
    static override styles = [
        buttonStyles,
        css`
            /*
             * Where the window is drawn as libadwaita's (data-csd-frame),
             * it sits --csd-inset in from the viewport's edges, and the
             * edges reach --csd-grip out of it into the shadow and 6px in,
             * the corners as far out and further in, round the radius; the
             * shell takes the pointer from there in (frame_logic.rs
             * input_rect). Otherwise both are absent and the edges are 6px
             * inside the viewport, the corners 10px.
             */
            :host {
                display: contents;
                --edge-at: calc(var(--csd-inset, 0px) - var(--csd-grip, 0px));
                --edge: calc(var(--csd-grip, 0px) + 6px);
                --corner: calc(var(--csd-grip, 0px) * 2.6 + 10px);
            }

            .edge {
                position: fixed;
                z-index: 80;
            }

            .n,
            .s {
                left: calc(var(--edge-at) + var(--corner));
                right: calc(var(--edge-at) + var(--corner));
                height: var(--edge);
            }

            .e,
            .w {
                top: calc(var(--edge-at) + var(--corner));
                bottom: calc(var(--edge-at) + var(--corner));
                width: var(--edge);
            }

            .n {
                top: var(--edge-at);
                cursor: n-resize;
            }

            .s {
                bottom: var(--edge-at);
                cursor: s-resize;
            }

            .e {
                right: var(--edge-at);
                cursor: e-resize;
            }

            .w {
                left: var(--edge-at);
                cursor: w-resize;
            }

            .ne,
            .nw,
            .se,
            .sw {
                width: var(--corner);
                height: var(--corner);
            }

            .ne {
                top: var(--edge-at);
                right: var(--edge-at);
                cursor: ne-resize;
            }

            .nw {
                top: var(--edge-at);
                left: var(--edge-at);
                cursor: nw-resize;
            }

            .se {
                bottom: var(--edge-at);
                right: var(--edge-at);
                cursor: se-resize;
            }

            .sw {
                bottom: var(--edge-at);
                left: var(--edge-at);
                cursor: sw-resize;
            }

            .bare {
                position: fixed;
                z-index: 79;
                top: var(--csd-inset, 0px);
                left: var(--csd-inset, 0px);
                right: var(--csd-inset, 0px);
                height: var(--bare-bar, 46px);
                display: flex;
                align-items: center;
                padding: 0 6px;
                padding-left: var(--traffic-lights, 6px);
                pointer-events: none;
            }

            .bare > * {
                pointer-events: auto;
            }

            .bare .grab {
                flex: 1;
                align-self: stretch;
            }

            .bare .side {
                display: flex;
                align-items: center;
            }
        `,
    ];

    #off: (() => void) | undefined;
    #onFullscreen = () => this.requestUpdate();

    override connectedCallback() {
        super.connectedCallback();
        this.#off = windowFrame()?.subscribe(() => this.requestUpdate());
        document.addEventListener('fullscreenchange', this.#onFullscreen);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        document.removeEventListener('fullscreenchange', this.#onFullscreen);
    }

    override render() {
        const frame = windowFrame();
        if (!frame?.titleBar) return nothing;
        const edges =
            !frame.csd || frame.maximized || frame.fullscreen || document.fullscreenElement
                ? nothing
                : EDGES.map(
                      ([cls, dir]) =>
                          html`<div
                              class="edge ${cls}"
                              data-edge=${dir}
                              aria-hidden="true"
                              @pointerdown=${(e: PointerEvent) => {
                                  // Not by touch: a resize grab with a touch's serial crashes
                                  // GNOME Shell (mutter 50 dereferences the cancelled touch's
                                  // NULL focus in touch_can_grab_surface), and a 6px edge is
                                  // no target for a finger anyway.
                                  if (e.pointerType === 'touch' || e.button !== 0) return;
                                  e.preventDefault();
                                  e.stopPropagation();
                                  void frame.startResizeDragging(dir).catch(() => undefined);
                              }}
                          ></div>`,
                  );
        // No buttons of ours under the overlay: the traffic lights are there.
        const layout = frame.csd ? frame.layout : { start: [], end: [] };
        const bare = frame.bare
            ? html`<div class="bare">
                  <span class="side">${buttons(frame, layout.start)}</span>
                  <span class="grab" data-window-drag></span>
                  <span class="side">${buttons(frame, layout.end)}</span>
              </div>`
            : nothing;
        return html`${bare}${edges}`;
    }
}

let installed = false;

/**
 * The frame's layer and the drag listeners, once; a no-op where the page has
 * no window of its own. The layer goes on the root beside the body, not in
 * it: while the window is drawn as libadwaita's the body is the window, and
 * its containment (styles/app.css) would clip the edges that reach out of it.
 */
export function installWindowFrame(doc: Document = document): void {
    const frame = windowFrame();
    if (!frame || installed) return;
    installed = true;
    installWindowDrag(doc, frame);
    doc.documentElement.append(doc.createElement('aim-window-frame'));
}

/**
 * The title bar a window of its own draws (the call window, the XML console
 * window): the window buttons at both ends, the heading between, the header
 * bars' height. `titleBarStyles` goes in the owner's styles.
 */
export function windowTitleBar(heading: string) {
    return html`<header class="titlebar" data-window-drag>
        <aim-window-controls side="start"></aim-window-controls>
        <span class="heading">${heading}</span>
        <aim-window-controls side="end"></aim-window-controls>
    </header>`;
}

export const titleBarStyles = css`
    .titlebar {
        display: flex;
        align-items: center;
        gap: 4px;
        flex: 0 0 auto;
        min-height: var(--header-height);
        padding: 0 var(--gutter);
        background: var(--surface);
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
`;

/**
 * Preferences, Appearance: "Use the system title bar", on Linux and macOS.
 * Off (the default) the app draws its own (Linux) or has the overlay title
 * bar (macOS); on, the window manager's frame comes back at once (Linux), or
 * from the next start where nothing could draw it now (GNOME on Wayland,
 * `nextStart`), and macOS's standard title bar from the next start.
 * `rerender` redraws the page after the switch.
 */
export function windowFrameRows(rerender: () => void): unknown[] {
    const frame = windowFrame();
    if (!frame?.available) return [];
    return [
        toggleRow({
            title: t('Use the system title bar'),
            subtitle:
                frame.platform === 'macos' || frame.nextStart
                    ? t("The system's own frame instead of the app's. From the next start.")
                    : t("The system's own frame instead of the app's."),
            checked: frame.systemTitleBar,
            cls: 'system-title-bar',
            onChange: (on) => void frame.setSystemTitleBar(on).then(rerender, rerender),
        }),
    ];
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-window-controls': WindowControls;
        'aim-window-frame': WindowFrameLayer;
    }
}
