import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { styleMap } from 'lit/directives/style-map.js';
import { currentTheme, onThemeChange, type Theme } from '../state/theme.js';
import {
    ACCENT_PRESETS,
    accentPick,
    autoAccent,
    autoHasPicture,
    chooseAccent,
    chooseCustomAccent,
    customAccent,
    onAccentChange,
    readableAccent,
    type AccentPick,
    type AccentPreset,
} from '../state/accent.js';
import { onWallpaperChange } from '../state/wallpaper.js';
import { sharedStyles } from './shared-styles.js';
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
        custom: () => t('Custom…'),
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
 * since 2026-10-12, so they fit a phone's row, the user's Pixel 10), and
 * Custom… last (the user, 2026-10-27: "remove theme preview, add custom
 * accent colour"), each a round swatch of the colour it would give in the
 * theme in force (after `readableAccent`), Auto's the colour taken from the
 * wallpaper's picture or, with none, a ring, Custom's the reader's own
 * colour or, before one, a ring of every hue. Custom… opens the system's
 * colour chooser (`<input type=color>`); a colour picked there is in force
 * at once, in light and dark alike, its words white or near-black by
 * contrast. Every swatch is a real button: reachable by Tab, `aria-label`
 * its name, `aria-pressed` where it is.
 */
@customElement('aim-theme-picker')
export class AimThemePicker extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: relative;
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

            /* One row of ten on a phone (the user's Pixel 10, 2026-10-12):
               the gaps narrow first, then the swatches a little, never a
               second row. */
            .accents {
                display: grid;
                grid-template-columns: repeat(10, minmax(0, 32px));
                gap: min(10px, 1.6vw);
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

            /* Custom with no colour of the reader's yet: every hue, round. */
            .accent.custom:not(.has-colour) {
                background: conic-gradient(#f28b82, #fbbc04, #a5d6a7, #80cbc4, #8ab4f8, #c5aef5, #f5a9d0, #f28b82);
                color: #111111;
            }

            /* The system's colour chooser, opened from the swatch. */
            .accent-input {
                position: absolute;
                width: 1px;
                height: 1px;
                opacity: 0;
                pointer-events: none;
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

    override render() {
        return this.#accents(currentTheme());
    }

    /**
     * Custom…: its own colour back in force when there is one, then the
     * system's chooser opened on it; a colour picked there is taken as it
     * moves (`input`) and once chosen (`change`).
     */
    #custom() {
        if (customAccent()) chooseAccent('custom');
        const input = this.renderRoot.querySelector<HTMLInputElement>('input.accent-input');
        if (!input) return;
        input.value = customAccent() ?? '#8ab4f8';
        try {
            if (typeof input.showPicker === 'function') {
                input.showPicker();
                return;
            }
        } catch {
            // Not allowed here (no user gesture reached it): a click does it.
        }
        input.click();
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
                @click=${() => (p === 'custom' ? this.#custom() : chooseAccent(p))}
            >
                ${p === 'auto' ? html`<span class="letter" aria-hidden="true">A</span>` : nothing}${p === 'custom' && !colour
                    ? html`<span class="letter" aria-hidden="true">+</span>`
                    : nothing}${icon('check', 16)}
            </button>`;
        };
        const presets = Object.entries(ACCENT_PRESETS) as [AccentPreset, string][];
        const pickColour = (e: Event) => chooseCustomAccent((e.target as HTMLInputElement).value);
        return html`<p class="heading" id="accent-heading">${t('Accent colour')}</p>
            <div class="accents" role="group" aria-labelledby="accent-heading">
                ${swatch('auto', autoAccent(), 'auto')}${swatch('theme', null)}${presets.map(([p, hex]) => swatch(p, hex))}${swatch(
                    'custom',
                    customAccent(),
                    'custom',
                )}
            </div>
            <input class="accent-input" type="color" tabindex="-1" aria-hidden="true" @input=${pickColour} @change=${pickColour} />
            <p class="note">${this.#note(picked)}</p>`;
    }

    /** What the accent picked is, in words; for Auto, where its colour comes from. */
    #note(picked: AccentPick) {
        const name = html`<b>${accentName(picked)}</b>`;
        if (picked === 'custom') return html`<b>${t('Custom')}</b> · ${customAccent() ?? ''}`;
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
