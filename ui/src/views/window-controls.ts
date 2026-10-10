import { LitElement, css, html, nothing, svg } from 'lit';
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

/** 16px glyphs on libadwaita's grid; the close button is the app's own cross. */
const GLYPHS = {
    minimize: svg`<rect x="4" y="10.5" width="8" height="1.5" rx="0.75"></rect>`,
    maximize: svg`<path fill-rule="evenodd" d="M4.5 3.5h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zm.5 1.5v6h6V5z"></path>`,
    restore: svg`<path fill-rule="evenodd" d="M6 3h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1v-1.5h.5v-5h-5V5H5V4a1 1 0 0 1 1-1zM4 5.5h5.5a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1zm.5 1.5v4.5H9V7z"></path>`,
};

function glyph(name: keyof typeof GLYPHS) {
    return html`<svg class="glyph" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
        ${GLYPHS[name]}
    </svg>`;
}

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
                <span class="face">${b === 'close' ? icon('close', 16) : glyph(b === 'maximize' ? (max ? 'restore' : 'maximize') : 'minimize')}</span>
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
 * Over the whole window, on the document's body (`installWindowFrame`): the
 * resize edges, 6px inside each side and 10px at each corner, while the
 * window is neither maximised nor full screen (an undecorated window has
 * no frame to resize by on some desktops); and, while no header bar is on
 * screen (`WindowFrame.bare`), a strip across the top to drag by with the
 * buttons at its ends. Under macOS's overlay title bar only the strip, with
 * room at its start for the traffic lights (`--traffic-lights`).
 */
@customElement('aim-window-frame')
export class WindowFrameLayer extends LitElement {
    static override styles = [
        buttonStyles,
        css`
            :host {
                display: contents;
            }

            .edge {
                position: fixed;
                z-index: 80;
            }

            .n,
            .s {
                left: 10px;
                right: 10px;
                height: 6px;
            }

            .e,
            .w {
                top: 10px;
                bottom: 10px;
                width: 6px;
            }

            .n {
                top: 0;
                cursor: n-resize;
            }

            .s {
                bottom: 0;
                cursor: s-resize;
            }

            .e {
                right: 0;
                cursor: e-resize;
            }

            .w {
                left: 0;
                cursor: w-resize;
            }

            .ne,
            .nw,
            .se,
            .sw {
                width: 10px;
                height: 10px;
            }

            .ne {
                top: 0;
                right: 0;
                cursor: ne-resize;
            }

            .nw {
                top: 0;
                left: 0;
                cursor: nw-resize;
            }

            .se {
                bottom: 0;
                right: 0;
                cursor: se-resize;
            }

            .sw {
                bottom: 0;
                left: 0;
                cursor: sw-resize;
            }

            .bare {
                position: fixed;
                z-index: 79;
                top: 0;
                left: 0;
                right: 0;
                height: 46px;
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
                              @mousedown=${(e: MouseEvent) => {
                                  if (e.button !== 0) return;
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

/** The frame's layer on the body and the drag listeners, once; a no-op where the page has no window of its own. */
export function installWindowFrame(doc: Document = document): void {
    const frame = windowFrame();
    if (!frame || installed) return;
    installed = true;
    installWindowDrag(doc, frame);
    doc.body.append(doc.createElement('aim-window-frame'));
}

/**
 * Preferences, Appearance: "Use the system title bar", on Linux and macOS.
 * Off (the default) the app draws its own (Linux) or has the overlay title
 * bar (macOS); on, the window manager's frame comes back at once (Linux), or
 * macOS's standard title bar from the next start. `rerender` redraws the
 * page after the switch.
 */
export function windowFrameRows(rerender: () => void): unknown[] {
    const frame = windowFrame();
    if (!frame?.available) return [];
    return [
        toggleRow({
            title: t('Use the system title bar'),
            subtitle:
                frame.platform === 'macos'
                    ? t('The standard title bar over the window, instead of the window buttons over the app’s header bars. From the next start.')
                    : t('The window manager’s frame and buttons over the window, instead of the app’s own in its header bars.'),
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
