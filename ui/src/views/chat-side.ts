import { unsafeCSS, type CSSResult } from 'lit';

/**
 * The thirty-six palette tokens, in `styles/theme.css`'s order. Each has a
 * chat-side twin `--chat-<name>`, which is the token itself unless the
 * theme says otherwise (Day: ocean's colours on the chat side, day's on the
 * window's).
 */
export const PALETTE_TOKENS = [
    'background',
    'background2',
    'surface',
    'field',
    'hairline',
    'bubble-in',
    'bubble-out',
    'bubble-out-text',
    'bubble-out-dim',
    'receipt',
    'receipt-edge',
    'text-primary',
    'text-dim',
    'accent',
    'accent2',
    'accent-deep',
    'accent-fill',
    'accent-strong',
    'positive',
    'quote',
    'negative',
    'warning',
    'text-on-accent',
    'text-on-negative',
    'selection',
    'text-selection',
    'text-selection-text',
    'menu-hover',
    'wallpaper-fill',
    'wallpaper-ink',
    'bubble-danger',
    'bubble-danger-text',
    'fingerprint-s',
    'fingerprint-l',
    'nick-l',
    'nick-c',
] as const;

export type PaletteToken = (typeof PALETTE_TOKENS)[number];

/**
 * The rule that makes `selector` the chat side: every token read back from
 * its twin, so what is drawn inside (the conversation, its bubbles, header
 * and composer; the details panel) takes the theme's chat colours. Custom
 * properties inherit through shadow roots, so one rule on a host reaches
 * everything it draws.
 */
export function chatSide(selector = ':host'): CSSResult {
    // `--presence-recent` is mixed from two tokens at :root, where they are
    // the window's; mixed again here from the twins, so "Last seen
    // recently" in the chat header is ocean's in Day, as it was in Ocean.
    // `--ring` likewise, so the chat header's dot and badge are ringed in
    // the chat side's hairline.
    const body = [
        ...PALETTE_TOKENS.map((t) => `--${t}: var(--chat-${t});`),
        '--presence-recent: color-mix(in srgb, var(--chat-positive) 50%, var(--chat-warning));',
        '--ring: var(--chat-hairline);',
    ].join('\n    ');
    return unsafeCSS(`${selector} {\n    ${body}\n}`);
}
