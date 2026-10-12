import { LitElement, css, html, nothing, unsafeCSS } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { styleMap } from 'lit/directives/style-map.js';
import themeCss from '../styles/theme.css?inline';
import { currentTheme, onThemeChange, type Theme } from '../state/theme.js';
import {
    ACCENT_PRESETS,
    accentColour,
    accentPick,
    accentTokens,
    autoAccent,
    autoHasPicture,
    chooseAccent,
    onAccentChange,
    readableAccent,
    type AccentPick,
    type AccentPreset,
} from '../state/accent.js';
import { onWallpaperChange } from '../state/wallpaper.js';
import { sharedStyles } from './shared-styles.js';
import { chatSide } from './chat-side.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/** A theme's name as a word. */
export function themeName(p: Theme): string {
    return p === 'day' ? t('Day') : t('Night');
}

/** A preset's name as a word. */
export function accentName(p: AccentPick): string {
    const names: Record<AccentPick, () => string> = {
        theme: () => t('Theme default'),
        auto: () => t('Auto'),
        blue: () => t('Blue'),
        teal: () => t('Teal'),
        green: () => t('Green'),
        amber: () => t('Amber'),
        orange: () => t('Orange'),
        pink: () => t('Pink'),
        purple: () => t('Purple'),
    };
    return names[p]();
}

/**
 * The accent chooser (the user, 2026-10-12: an accent colour, Auto from the
 * background; the theme itself is two switches in Preferences since later
 * that day, "Follow the system" and "Night mode").
 *
 * The accents: Auto first, the theme's own, the pastel presets (no red
 * since 2026-10-12, so nine fit a phone's row, the user's Pixel 10), each a round
 * swatch of the colour it would give in the theme in force (after
 * `readableAccent`), Auto's the colour taken from the wallpaper's picture
 * or, with none, a ring; and a preview of a chat in the theme and accent
 * in force. Every swatch is a real button: reachable by Tab, `aria-label`
 * its name, `aria-pressed` where it is.
 */
@customElement('aim-theme-picker')
export class AimThemePicker extends LitElement {
    static override styles = [
        sharedStyles,
        // The themes, so the preview can be drawn in its own colours: the
        // document's stylesheet does not reach a shadow root.
        unsafeCSS(themeCss),
        // The preview in the chat side's colours (Day: ocean's). Never on an
        // element that carries data-theme itself, whose twins are read from
        // its own tokens.
        chatSide('.chat'),
        css`
            :host {
                display: grid;
                gap: 12px;
            }

            .name,
            .note {
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .name b,
            .note b {
                color: var(--text-primary);
                font-weight: 600;
            }

            .heading {
                margin: 4px 0 0;
                font-weight: 600;
            }

            /* One row of nine on a phone (the user's Pixel 10, 2026-10-12):
               the gaps narrow first, then the swatches a little, never a
               second row. */
            .accents {
                display: grid;
                grid-template-columns: repeat(9, minmax(0, 32px));
                gap: min(10px, 2vw);
            }

            .accent {
                display: grid;
                place-items: center;
                width: 100%;
                aspect-ratio: 1;
                padding: 0;
                border-radius: 50%;
                background: var(--swatch, var(--accent));
                color: var(--on-swatch, var(--text-on-accent));
            }

            /* Auto with no colour to show yet: a ring in the words' colour. */
            .accent.auto:not(.has-colour) {
                background: transparent;
                border: 2px dashed var(--text-dim);
                color: var(--text-dim);
            }

            .accent .letter {
                font-size: var(--font-size-tiny);
                font-weight: 700;
            }

            .accent svg.icon {
                display: none;
            }

            .accent[aria-pressed='true'] svg.icon {
                display: block;
            }

            .accent[aria-pressed='true'] .letter {
                display: none;
            }

            .accent[aria-pressed='true'],
            .accent:focus-visible {
                outline: 2px solid var(--swatch, var(--accent));
                outline-offset: 2px;
            }

            /* The preview: a chat's corner in the theme and accent in force. */
            .preview {
                display: grid;
                gap: 8px;
                padding: 12px;
                border-radius: var(--radius-card);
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
            }

            .bubble.out {
                justify-self: end;
                background: var(--bubble-out);
                color: var(--bubble-out-text);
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

    #off: (() => void)[] = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#off = [onThemeChange(bump), onAccentChange(bump), onWallpaperChange(bump)];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    /** The custom properties the accent in force writes, for a theme other than the page's. */
    #tokens(theme: Theme) {
        const hex = accentColour();
        return hex ? accentTokens(theme, hex) : {};
    }

    override render() {
        const current = currentTheme();
        return html`${this.#accents(current)}
            <div class="preview-frame" data-theme=${current} style=${styleMap(this.#tokens(current))} aria-hidden="true">
                <div class="preview chat">
                    <span class="bubble in">${t('Are you coming tonight?')}</span>
                    <span class="bubble out">${t('On my way. Save me a seat.')}</span>
                    <span class="btn">${t('Send')}</span>
                </div>
            </div>`;
    }

    #accents(theme: Theme) {
        const picked = accentPick();
        const swatch = (p: AccentPick, colour: string | null, extra = '') => {
            const readable = colour ? readableAccent(colour, theme) : null;
            const style = readable ? styleMap({ '--swatch': readable.accent, '--on-swatch': readable.onAccent }) : nothing;
            return html`<button
                type="button"
                class="accent ${extra} ${colour || p === 'theme' ? 'has-colour' : ''}"
                data-accent=${p}
                data-theme=${p === 'theme' ? theme : nothing}
                style=${style}
                aria-label=${accentName(p)}
                aria-pressed=${p === picked ? 'true' : 'false'}
                title=${accentName(p)}
                @click=${() => chooseAccent(p)}
            >
                ${p === 'auto' ? html`<span class="letter" aria-hidden="true">A</span>` : nothing}${icon('check', 16)}
            </button>`;
        };
        const presets = Object.entries(ACCENT_PRESETS) as [AccentPreset, string][];
        return html`<p class="heading" id="accent-heading">${t('Accent colour')}</p>
            <div class="accents" role="group" aria-labelledby="accent-heading">
                ${swatch('auto', autoAccent(), 'auto')}${swatch('theme', null)}${presets.map(([p, hex]) => swatch(p, hex))}
            </div>
            <p class="note">${this.#note(picked)}</p>`;
    }

    /** What the accent picked is, in words; for Auto, where its colour comes from. */
    #note(picked: AccentPick) {
        const name = html`<b>${accentName(picked)}</b>`;
        if (picked !== 'auto') return name;
        let why: string;
        if (!autoHasPicture()) why = t("Auto takes its colour from a picture set as the chat wallpaper; until then, the theme's own.");
        else if (autoAccent()) why = t("Taken from the chat wallpaper's picture.");
        else why = t("The chat wallpaper's picture gives no clear colour, so the theme's own is used.");
        return html`${name} · ${why}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-theme-picker': AimThemePicker;
    }
}
