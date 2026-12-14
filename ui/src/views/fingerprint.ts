import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Ui } from '../state/ui.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';

/** A key in the 8-hex-character groups fingerprints are compared in. */
export function fingerprintGroups(hex: string): string[] {
    const clean = (hex || '').replace(/\s+/g, '');
    const out: string[] = [];
    for (let i = 0; i < clean.length; i += 8) out.push(clean.slice(i, i + 8));
    return out;
}

/** The steps a key is laid out in: one line of eight, two of four, four of two on the narrowest. */
const STEPS = [8, 4, 2];

/** Columns for `count` groups in `available` px: the widest step that fits (at most two lines of four). */
export function fingerprintColumns(available: number, groupWidth: number, gap: number, count: number): number {
    if (count <= 0 || groupWidth <= 0) return Math.min(8, Math.max(1, count));
    const fits = Math.floor((available + gap) / (groupWidth + gap));
    return Math.min(count, STEPS.find((n) => n <= fits) ?? 2);
}

/**
 * A group's own hue, in degrees: its first byte over the colour wheel, so
 * a key reads the same colours on every device that shows it and two keys
 * that differ show it at a glance (the OMEMO keys window). Saturation and lightness are the theme's
 * (`--fingerprint-s`, `--fingerprint-l` in theme.css), set so every hue
 * reads at 3:1 on the surface in Night and Day.
 */
export function groupHue(group: string): number {
    const byte = parseInt(group.slice(0, 2), 16);
    return Number.isFinite(byte) ? Math.round((byte / 255) * 360) : 0;
}

/**
 * An OMEMO key, the one primitive wherever a fingerprint shows (the owner,
 * 2026-12-14): a small grey caption first ("OMEMO fingerprint (this
 * device)", left out in a row's `compact` place), the key under it in
 * the code face, small and condensed, each 8-character group in its own
 * colour (`groupHue`, as Verify device draws them), one line of eight or
 * two of four as the width allows, never wide columns; the text
 * selectable, and a copy button at the end of the line.
 *
 * The copy goes through `ui.copy` when a `ui` is given; either way a
 * `copy-fingerprint` event carries the spaced text.
 */
@customElement('aim-fingerprint')
export class AimFingerprint extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* As wide as its place and never wider, whatever the key: the
               key's own width must not size the place it is measured in
               (#layout picks the columns from the width it is given). */
            :host {
                display: block;
                width: 100%;
                min-width: 0;
                max-width: 100%;
                contain: inline-size;
            }

            .caption {
                display: block;
                margin-bottom: 2px;
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
            }

            .line {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
            }

            .groups {
                display: grid;
                grid-template-columns: repeat(var(--columns, 8), max-content);
                column-gap: 0.55em;
                font-family: var(--font-mono);
                font-size: var(--fingerprint-size, var(--font-size-small));
                font-stretch: condensed;
                letter-spacing: -0.02em;
                line-height: 1.35;
                user-select: text;
                -webkit-user-select: text;
                cursor: text;
            }

            .groups span {
                white-space: nowrap;
                color: hsl(var(--h, 0) var(--fingerprint-s, 55%) var(--fingerprint-l, 68%));
            }

            .copy {
                flex: none;
                width: 28px;
                height: 28px;
            }
        `,
    ];

    /** The key, hex, with or without spaces. */
    @property({ type: String }) value = '';

    /** What the key is, after the caption: "this device". */
    @property({ type: String }) note = '';

    /** In a row's place (trust-list.ts and the others): no caption, the row says what it is. */
    @property({ type: Boolean, reflect: true }) compact = false;

    /** Kept for the callers that still say so: every key is coloured now. */
    @property({ type: Boolean, reflect: true }) colored = false;

    @property({ attribute: false }) ui: Ui | null = null;

    #resize: ResizeObserver | undefined;

    override connectedCallback() {
        super.connectedCallback();
        if (typeof ResizeObserver === 'function') {
            this.#resize = new ResizeObserver(() => this.#layout());
            this.#resize.observe(this);
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#resize?.disconnect();
    }

    override updated() {
        // A group is a grid item, so it can be watched too: its width moves
        // when the face does (Fira Mono loading after the fallback, or
        // Prefer system fonts switched), and the columns follow it.
        const span = this.renderRoot.querySelector<HTMLElement>('.groups span');
        if (span) this.#resize?.observe(span);
        this.#layout();
    }

    #layout() {
        const count = fingerprintGroups(this.value).length;
        const span = this.renderRoot.querySelector<HTMLElement>('.groups span');
        const groups = this.renderRoot.querySelector<HTMLElement>('.groups');
        const group = span?.getBoundingClientRect().width || 0;
        const gap = groups ? parseFloat(getComputedStyle(groups).columnGap) || 0 : 0;
        // The room the line leaves the groups: the host's width less the copy button and its gap.
        const room = this.clientWidth - 34;
        this.style.setProperty('--columns', String(fingerprintColumns(room, group, gap, count)));
    }

    override render() {
        const groups = fingerprintGroups(this.value);
        if (!groups.length) return nothing;
        return html`${this.compact
                ? nothing
                : html`<span class="caption">${this.note ? t('OMEMO fingerprint ({what})', { what: this.note }) : t('OMEMO fingerprint')}</span>`}
            <span class="line">
                <span class="groups">${groups.map((g) => html`<span style="--h:${groupHue(g)}deg">${g}</span>`)}</span>
                <button type="button" class="tool copy" title=${t('Copy the fingerprint')} aria-label=${t('Copy the fingerprint')} @click=${this.#copy}>
                    ${icon('contentCopy', 16)}
                </button>
            </span>`;
    }
    #copy() {
        const spaced = fingerprintGroups(this.value).join(' ');
        this.dispatchEvent(
            new CustomEvent('copy-fingerprint', { detail: { text: spaced }, bubbles: true, composed: true }),
        );
        void this.ui?.copy(spaced, t('Fingerprint copied'));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-fingerprint': AimFingerprint;
    }
}
