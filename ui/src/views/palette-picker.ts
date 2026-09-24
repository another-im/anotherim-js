import { LitElement, css, html, unsafeCSS } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import themeCss from '../styles/theme.css?inline';
import { PALETTES, choosePalette, currentPalette, followsSystem, onThemeChange, type Palette } from '../state/theme.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/** The palette's name as a word: the identifiers are lower-case in `Theme.qml`. */
export function paletteName(p: Palette): string {
    return p === 'wechat' ? 'WeChat' : p.charAt(0).toUpperCase() + p.slice(1);
}

/**
 * The palette chooser: one round swatch per palette, each drawn in its own
 * colours -- the palette's surface with its accent as the dot -- the one in
 * force ringed in its accent with a check on it; the name under the row;
 * and a preview of the chosen palette, an incoming and an outgoing bubble
 * with an accent button, so the pick can be judged before the page follows.
 *
 * A swatch is a real button: reachable by Tab, `aria-label` the palette's
 * name, `aria-pressed` where it is. Picking one is `choosePalette`, which
 * stops the page following the system; the switch that turns following back
 * on is the Preferences row above this control, not this control's.
 */
@customElement('aim-palette-picker')
export class AimPalettePicker extends LitElement {
    static override styles = [
        sharedStyles,
        // The palettes, so each swatch and the preview can be drawn in their
        // own colours: the document's stylesheet does not reach a shadow root.
        unsafeCSS(themeCss),
        css`
            :host {
                display: grid;
                gap: 10px;
            }

            .swatches {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }

            .swatch {
                position: relative;
                display: grid;
                place-items: center;
                width: 36px;
                height: 36px;
                border-radius: 50%;
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                box-shadow: inset 0 0 0 3px var(--background);
                color: var(--text-on-accent);
            }

            .swatch .dot {
                width: 18px;
                height: 18px;
                border-radius: 50%;
                background: var(--accent);
                display: grid;
                place-items: center;
            }

            .swatch svg.icon {
                display: none;
            }

            .swatch[aria-pressed='true'] {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            .swatch[aria-pressed='true'] svg.icon {
                display: block;
            }

            .swatch:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
                box-shadow:
                    inset 0 0 0 3px var(--background),
                    0 0 0 5px var(--surface);
            }

            .name {
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .name b {
                color: var(--text-primary);
                font-weight: 600;
            }

            /* The preview: a chat's corner in the chosen palette. */
            .preview {
                display: grid;
                gap: 8px;
                padding: 12px;
                border-radius: 12px;
                background: var(--background);
                border: var(--hairline-width) solid var(--hairline);
                color: var(--text-primary);
                font-size: var(--font-size-small);
            }

            .bubble {
                max-width: 70%;
                padding: 6px 10px;
                border-radius: var(--radius-bubble);
                line-height: 1.35;
            }

            .bubble.in {
                justify-self: start;
                background: var(--bubble-in);
                border-bottom-left-radius: 4px;
            }

            .bubble.out {
                justify-self: end;
                background: var(--bubble-out);
                border-bottom-right-radius: 4px;
            }

            .preview .btn {
                justify-self: end;
                padding: 6px 12px;
                font-size: var(--font-size-small);
                pointer-events: none;
            }
        `,
    ];

    @state() private rev = 0;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = onThemeChange(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const current = currentPalette();
        // The name is marked up inside the sentence: the placeholder is left
        // unfilled and the translation split around it (docs/i18n.md).
        const [beforeName, afterName] = t('{palette}, the palette the system asks for').split('{palette}');
        return html`<div class="swatches" role="group" aria-label=${t('Palette')}>
                ${PALETTES.map(
                    (p) => html`<button
                        type="button"
                        class="swatch"
                        data-theme=${p}
                        data-palette=${p}
                        aria-label=${paletteName(p)}
                        aria-pressed=${p === current ? 'true' : 'false'}
                        title=${paletteName(p)}
                        @click=${() => this.#pick(p)}
                    >
                        <span class="dot">${icon('check', 14)}</span>
                    </button>`,
                )}
            </div>
            <p class="name">
                ${followsSystem() ? beforeName : ''}<b>${paletteName(current)}</b>${followsSystem() ? afterName : ''}
            </p>
            <div class="preview" data-theme=${current} aria-hidden="true">
                <span class="bubble in">${t('Are you coming tonight?')}</span>
                <span class="bubble out">${t('On my way. Save me a seat.')}</span>
                <span class="btn">${t('Send')}</span>
            </div>`;
    }

    #pick(p: Palette) {
        choosePalette(p);
        this.dispatchEvent(new CustomEvent('pick', { detail: { palette: p }, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-palette-picker': AimPalettePicker;
    }
}
