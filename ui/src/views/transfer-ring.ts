import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import { progressText, shortSize } from './format.js';

/**
 * How long a transfer may sit without a byte moving before the ring says it
 * stalled and offers to start it again. libtacky ends its own transfers
 * after 60 s of the same (file.tcl TIMEOUT_MS), the page's PUT too
 * (uploads.ts PUT_STALL_MS); the ring says so earlier, so the reader is
 * not left looking at a ring that does not move.
 */
export const STALL_MS = 20_000;

/**
 * The one progress mark of a file on its way, up or down (the owner,
 * 2026-12-05: "the same visual the app uses for automatic downloads",
 * Telegram-like): a round button over the media's placeholder, or at the
 * head of a file card, whose ring spins while nothing is known and fills
 * as the bytes go, with the cancel in its middle; under it (or beside it,
 * `compact`) the numbers, "12 MB / 132 MB · 9%".
 *
 * - `state` `active`: the ring and the cancel (`ring-cancel`).
 * - No byte for `STALL_MS` while active: stalled, the ring still and
 *   amber, the middle a retry (`ring-retry`), the words saying so.
 * - `failed`: red, the middle a retry (`ring-retry`).
 * - `idle`: the download arrow (`ring-load`) and the size.
 * - `queued` (active): spinning with the cancel, never stalled, the size.
 *
 * Events bubble and are composed, so a row hears them as its own.
 */
@customElement('aim-transfer-ring')
export class AimTransferRing extends LitElement {
    @property({ type: Number }) loaded = 0;
    @property({ type: Number }) total = 0;
    @property({ type: String }) state: 'active' | 'failed' | 'idle' = 'active';
    /** A file card's: smaller, the numbers beside it rather than under it. */
    @property({ type: Boolean, reflect: true }) compact = false;
    /** No numbers at all (a tile too small for them). */
    @property({ type: Boolean }) bare = false;
    /** The cancel is offered (an upload the row cannot cancel otherwise has it). */
    @property({ type: Boolean }) cancellable = true;
    /** Words the label says instead of the numbers (a failure's reason). */
    @property({ type: String }) note = '';
    /**
     * Not begun, waiting its turn (an album's file while another goes
     * up): the ring spins and never stalls, the words its size.
     */
    @property({ type: Boolean }) queued = false;
    /** The time a stall is counted from; the tests' seam. */
    @property({ type: Number }) stallMs = STALL_MS;

    @state() private stalled = false;
    #last = -1;
    #timer: ReturnType<typeof setTimeout> | undefined;

    static override styles = [
        sharedStyles,
        css`
            :host {
                display: inline-flex;
                flex-direction: column;
                align-items: center;
                gap: 6px;
                color: #fff;
            }
            :host([compact]) {
                flex-direction: row;
                gap: 10px;
                color: inherit;
            }
            .ring {
                position: relative;
                display: grid;
                place-items: center;
                flex: none;
                width: 48px;
                height: 48px;
                padding: 0;
                border: 0;
                border-radius: 50%;
                background: rgb(0 0 0 / 55%);
                color: #fff;
                cursor: pointer;
            }
            :host([compact]) .ring {
                width: 40px;
                height: 40px;
                background: var(--accent-fill);
                color: var(--text-on-accent);
            }
            .ring > svg {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                transform: rotate(-90deg);
                fill: none;
                stroke-width: 2.5;
                pointer-events: none;
            }
            /* Telegram's: the whole ring turns slowly while bytes go, and
               a short arc spins while nothing is known yet. */
            .ring--active > svg {
                animation: turn 2.4s linear infinite;
            }
            .ring--waiting > svg {
                animation: turn 1s linear infinite;
            }
            @keyframes turn {
                from {
                    transform: rotate(-90deg);
                }
                to {
                    transform: rotate(270deg);
                }
            }
            @media (prefers-reduced-motion: reduce) {
                .ring > svg {
                    animation: none !important;
                }
            }
            .cancel {
                position: relative;
                display: grid;
                place-items: center;
                width: 100%;
                height: 100%;
                padding: 0;
                border: 0;
                border-radius: 50%;
                background: transparent;
                color: inherit;
                cursor: pointer;
            }
            .track {
                stroke: rgb(255 255 255 / 28%);
            }
            .arc {
                stroke: currentColor;
                stroke-linecap: round;
                transition: stroke-dasharray 160ms linear;
            }
            .ring--stalled {
                background: var(--warning);
                color: #1b1b1b;
            }
            .ring--failed {
                background: var(--negative);
                color: var(--text-on-negative);
            }
            .label {
                max-width: 100%;
                padding: 2px 8px;
                border-radius: 999px;
                background: rgb(0 0 0 / 55%);
                font-size: var(--text-xs, 11px);
                line-height: 16px;
                white-space: nowrap;
                font-variant-numeric: tabular-nums;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            :host([compact]) .label {
                padding: 0;
                background: none;
                color: var(--text-dim);
                min-width: 0;
            }
            .text {
                display: flex;
                flex-direction: column;
                min-width: 0;
                flex: 1;
            }
            .label--stalled {
                color: var(--warning);
            }
            :host(:not([compact])) .label--stalled {
                color: #fff;
            }
        `,
    ];

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        clearTimeout(this.#timer);
        this.#timer = undefined;
    }

    override willUpdate(changed: Map<string, unknown>): void {
        // Every byte that moves starts the stall's count again; so does a
        // new state (a retry's fresh start).
        if (this.state !== 'active' || this.queued) {
            clearTimeout(this.#timer);
            this.#timer = undefined;
            this.stalled = false;
            this.#last = -1;
            return;
        }
        if (this.loaded !== this.#last || changed.has('state') || changed.has('stallMs')) {
            this.#last = this.loaded;
            this.stalled = false;
            clearTimeout(this.#timer);
            this.#timer = setTimeout(() => {
                this.#timer = undefined;
                if (this.state === 'active' && this.loaded === this.#last) this.stalled = true;
            }, this.stallMs);
        }
    }

    #fire(name: string): (e: Event) => void {
        return (e: Event) => {
            e.stopPropagation();
            this.dispatchEvent(new CustomEvent(name, { bubbles: true, composed: true }));
        };
    }

    override render() {
        const done = this.total > 0 ? Math.min(100, Math.floor((this.loaded / this.total) * 100)) : 0;
        const known = this.total > 0 && this.loaded > 0;
        const words = this.note || this.#words();
        const line = this.bare || !words ? nothing : html`<span class="label ${this.stalled ? 'label--stalled' : ''}" data-testid="ring-label">${words}</span>`;
        // A file card's: its name (the slot) over the numbers, beside the ring.
        const label = this.compact ? html`<span class="text"><slot></slot>${line}</span>` : line;
        if (this.state === 'failed' || this.stalled) {
            const kind = this.state === 'failed' ? 'failed' : 'stalled';
            return html`<button class="ring ring--${kind}" data-state=${kind} title=${t('Retry')} @click=${this.#fire('ring-retry')}>
                    ${icon('refresh', 22)}<span class="sr-only">${t('Retry')}</span>
                </button>${label}`;
        }
        if (this.state === 'idle') {
            return html`<button class="ring ring--idle" data-state="idle" title=${t('Download')} @click=${this.#fire('ring-load')}>
                    ${icon('download', 22)}<span class="sr-only">${t('Download')}</span>
                </button>${label}`;
        }
        const arc = known ? Math.max(2, done) : 25;
        return html`<span
                class="ring ${known ? 'ring--active' : 'ring--waiting'}"
                data-state="active"
                role="progressbar"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow=${done}
            >
                <svg viewBox="0 0 44 44" aria-hidden="true">
                    <circle class="track" cx="22" cy="22" r="20"></circle>
                    <circle class="arc" cx="22" cy="22" r="20" pathLength="100" stroke-dasharray=${`${arc} 100`}></circle>
                </svg>
                ${this.cancellable
                    ? html`<button class="cancel" title=${t('Cancel')} @click=${this.#fire('ring-cancel')}>
                          ${icon('close', 20)}<span class="sr-only">${t('Cancel')}</span>
                      </button>`
                    : nothing}
            </span>${label}`;
    }

    /** "12 MB / 132 MB · 9%"; stalled, "Stalled · 12 MB / 132 MB"; idle, the size. */
    #words(): string {
        if (!this.total) return this.stalled ? t('Stalled') : '';
        // Not moving, or not yet: its size alone (a failed one's reason is under the bubble).
        if (this.state !== 'active' || this.queued) return shortSize(this.total);
        if (this.stalled) return `${t('Stalled')} · ${shortSize(this.loaded)} / ${shortSize(this.total)}`;
        return progressText(this.loaded, this.total);
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-transfer-ring': AimTransferRing;
    }
}
