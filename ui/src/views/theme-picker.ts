import { LitElement, css, html, nothing, unsafeCSS } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { styleMap } from 'lit/directives/style-map.js';
import themeCss from '../styles/theme.css?inline';
import { THEMES, chooseTheme, currentTheme, followsSystem, onThemeChange, type Theme } from '../state/theme.js';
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
        red: () => t('Red'),
        pink: () => t('Pink'),
        purple: () => t('Purple'),
    };
    return names[p]();
}

/**
 * The theme and accent chooser (the user, 2026-10-12: two themes, an
 * accent colour, Auto from the background).
 *
 * The two themes are two cards, each a small window drawn in its own
 * colours -- the list on the left, the chat on the right, so Day shows its
 * two halves (day's list, ocean's chat) -- and in the accent picked, the
 * one in force pressed, and while the system is followed a line saying
 * which theme it asks for. Under them the accents: the theme's own, the
 * presets, and Auto, each a round swatch of the colour it would give in
 * the theme in force (after `readableAccent`), Auto's the colour taken from
 * the wallpaper's picture or, with none, a ring; and a preview of a chat
 * in the theme and accent in force.
 *
 * Every swatch is a real button: reachable by Tab, `aria-label` its name,
 * `aria-pressed` where it is. Picking a theme is `chooseTheme`, which stops
 * the page following the system; the switch that turns following back on
 * is the Preferences row above this control, not this control's.
 */
@customElement('aim-theme-picker')
export class AimThemePicker extends LitElement {
    static override styles = [
        sharedStyles,
        // The themes, so each card and the preview can be drawn in their own
        // colours: the document's stylesheet does not reach a shadow root.
        unsafeCSS(themeCss),
        // The chat half of each card and the preview in the chat side's
        // colours (Day: ocean's). Never on an element that carries
        // data-theme itself, whose twins are read from its own tokens.
        chatSide('.chat'),
        css`
            :host {
                display: grid;
                gap: 12px;
            }

            .themes {
                display: flex;
                flex-wrap: wrap;
                gap: 12px;
            }

            .theme {
                display: grid;
                gap: 6px;
                justify-items: center;
                padding: 0;
            }

            /* A window in miniature: the list, then the chat. */
            .mini {
                display: flex;
                width: 132px;
                height: 80px;
                overflow: hidden;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--background);
            }

            .mini .list {
                display: grid;
                align-content: start;
                gap: 6px;
                width: 44px;
                padding: 8px 6px;
                background: var(--background);
                border-right: var(--hairline-width) solid var(--hairline);
            }

            .mini .list i {
                display: block;
                height: 6px;
                border-radius: 3px;
                background: var(--text-dim);
                opacity: 0.5;
            }

            .mini .list i.on {
                background: var(--accent);
                opacity: 1;
            }

            .mini .chat {
                flex: 1;
                display: grid;
                align-content: end;
                gap: 5px;
                padding: 8px;
                background: linear-gradient(var(--background), var(--background2));
            }

            .mini .chat i {
                display: block;
                height: 12px;
                border-radius: var(--radius-bubble);
            }

            .mini .chat i.in {
                width: 60%;
                background: var(--bubble-in);
            }

            .mini .chat i.out {
                width: 55%;
                justify-self: end;
                background: var(--bubble-out);
            }

            .theme .label {
                font-size: var(--font-size-small);
            }

            .theme[aria-pressed='true'] .mini,
            .theme:focus-visible .mini {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            .theme:focus-visible {
                outline: none;
            }

            /* The theme in force says so with a check beside its name. */
            .theme .label {
                display: inline-flex;
                align-items: center;
                gap: 4px;
            }

            .theme .label svg {
                color: var(--accent);
            }

            .theme[aria-pressed='true'] .label {
                font-weight: 600;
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

            .accents {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }

            .accent {
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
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
        const follow = followsSystem();
        // The name is marked up inside the sentence: the placeholder is left
        // unfilled and the translation split around it (docs/i18n.md).
        const [beforeName, afterName] = t('{theme}, the theme the system asks for').split('{theme}');
        const card = (p: Theme) => html`<button
            type="button"
            class="theme"
            data-pick=${p}
            aria-label=${themeName(p)}
            aria-pressed=${p === current ? 'true' : 'false'}
            @click=${() => this.#pickTheme(p)}
        >
            <span class="mini" data-theme=${p} style=${styleMap(this.#tokens(p))} aria-hidden="true">
                <span class="list"><i class="on"></i><i></i><i></i><i></i></span>
                <span class="chat"><i class="in"></i><i class="out"></i></span>
            </span>
            <span class="label">${themeName(p)}${p === current ? icon('check', 14) : nothing}</span>
        </button>`;
        return html`<div class="themes" role="group" aria-label=${t('Theme')}>${THEMES.map(card)}</div>
            ${follow ? html`<p class="name">${beforeName}<b>${themeName(current)}</b>${afterName}</p>` : nothing}
            ${this.#accents(current)}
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
                ${swatch('theme', null)}${presets.map(([p, hex]) => swatch(p, hex))}${swatch('auto', autoAccent(), 'auto')}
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

    #pickTheme(p: Theme) {
        chooseTheme(p);
        this.dispatchEvent(new CustomEvent('pick', { detail: { theme: p }, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-theme-picker': AimThemePicker;
    }
}
