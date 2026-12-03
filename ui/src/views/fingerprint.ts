import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Ui } from '../state/ui.js';
import { sharedStyles } from './shared-styles.js';

/** A key in the 8-hex-character groups fingerprints are compared in. */
export function fingerprintGroups(hex: string): string[] {
    const clean = (hex || '').replace(/\s+/g, '');
    const out: string[] = [];
    for (let i = 0; i < clean.length; i += 8) out.push(clean.slice(i, i + 8));
    return out;
}

/**
 * How many columns the groups get: the fewest rows the width allows, then
 * evened out across them, since a stub last row makes two keys harder to
 * compare line by line (`Fingerprint.qml`'s `columnsFor`).
 */
export function columnsFor(available: number, groupWidth: number, gap: number, count: number): number {
    if (count <= 0 || groupWidth <= 0) return 1;
    const fits = Math.max(1, Math.floor((available + gap) / (groupWidth + gap)));
    const rows = Math.ceil(count / Math.min(fits, count));
    return Math.ceil(count / rows);
}

const GAP = 10;

/** The columns' gap in colour (`colored`): a little tighter, so four groups fit beside a row's trust word. */
const COLORED_GAP = 8;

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
 * An OMEMO key, its caption, and click-to-copy: `Fingerprint.qml`. The groups
 * sit in equal columns across the width, so a key reads down as well as
 * across -- which is how two of them get compared. The column count follows
 * the width (`columnsFor`), measured as the element is resized.
 *
 * The copy goes through `ui.copy` when a `ui` is given (it says "Copied"
 * the way `CopiedNotice.qml` does); either way a `copy-fingerprint` event
 * carries the spaced text, for a host that shows its own notice.
 */
@customElement('aim-fingerprint')
export class AimFingerprint extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* As wide as its place, never wider: the columns follow
               (#layout), so a narrow one wraps the groups instead of
               widening what holds it. */
            :host {
                display: block;
                min-width: 0;
                max-width: 100%;
            }

            button {
                display: block;
                width: 100%;
                text-align: left;
                padding: 4px 0;
                border-radius: var(--radius-control);
            }

            button:hover .groups {
                color: var(--accent-deep);
            }

            .groups {
                display: grid;
                grid-template-columns: repeat(var(--columns, 4), minmax(0, 1fr));
                column-gap: 10px;
                row-gap: 2px;
                font-family: var(--font-mono);
                font-size: var(--fingerprint-size, var(--font-size));
                color: var(--text-primary);
            }

            .groups span {
                display: block;
                justify-self: start;
                white-space: nowrap;
            }

            .caption {
                display: flex;
                gap: 8px;
                margin-top: 2px;
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
            }

            .caption strong {
                font-weight: 600;
            }

            /* In a list of devices (trust-list.ts): smaller and muted, the
               caption left to the tooltip -- the key is one line of a row,
               not the row's headline. */
            :host([compact]) .groups {
                color: var(--text-dim);
                letter-spacing: 0.02em;
            }

            :host([compact]) button {
                padding: 2px 0 0;
            }

            /* Each group in its own colour (groupHue); a hover
               underlines rather than recolours, the colours being the key. */
            :host([colored]) .groups {
                grid-template-columns: repeat(var(--columns, 4), max-content);
                column-gap: 8px;
            }

            :host([colored]) .groups span {
                color: hsl(var(--h, 0) var(--fingerprint-s, 55%) var(--fingerprint-l, 68%));
            }

            :host([colored]) button:hover .groups span {
                text-decoration: underline;
                text-underline-offset: 2px;
            }
        `,
    ];

    /** The key, hex, with or without spaces. */
    @property({ type: String }) value = '';

    /** The caption's own words in place of "OMEMO fingerprint": the hybrid key's "Post-quantum fingerprint". */
    @property({ type: String }) heading = '';

    /** A note beside the caption: "this device", "(inactive)". */
    @property({ type: String }) note = '';

    /** One line of a device row: muted, no caption (trust-list.ts). */
    @property({ type: Boolean, reflect: true }) compact = false;

    /** Each group coloured by its own value (`groupHue`): the OMEMO keys window's rows. */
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
        this.#layout();
    }

    #layout() {
        const count = fingerprintGroups(this.value).length;
        const span = this.renderRoot.querySelector<HTMLElement>('.groups span');
        // A group's own width, as the QML measures "00000000" in its font.
        const group = span?.getBoundingClientRect().width || 0;
        const cols = columnsFor(this.clientWidth, group, this.colored ? COLORED_GAP : GAP, count);
        this.style.setProperty('--columns', String(cols));
    }

    override render() {
        const groups = fingerprintGroups(this.value);
        if (!groups.length) return nothing;
        return html`<button type="button" title=${t('Copy the fingerprint')} @click=${this.#copy}>
            <span class="groups"
                >${groups.map((g) => (this.colored ? html`<span style="--h:${groupHue(g)}deg">${g}</span>` : html`<span>${g}</span>`))}</span
            >
            ${this.compact
                ? nothing
                : html`<span class="caption"
                      ><strong>${this.heading || t('OMEMO fingerprint')}</strong>${this.note ? html`<span>${this.note}</span>` : nothing}</span
                  >`}
        </button>`;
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
