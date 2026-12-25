import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { XmlConsole } from '../state/xml-console.js';
import { xmlConsoleDock } from '../state/xml-console-dock.js';
import { sharedStyles } from './shared-styles.js';
import { noteFloat } from './modal-layer.js';
import { icon } from './icon.js';
import { t, tn } from '../i18n/index.js';

/**
 * The XML console recording out of sight (state/xml-console-dock.ts): a
 * small chip floating over the window's bottom corner with a red dot, the
 * elements taken so far and the account, that brings the console back with
 * its log as it is; and a stop button beside it that ends the capture. Not
 * drawn while the console is on screen or not recording.
 */
@customElement('aim-xml-console-chip')
export class AimXmlConsoleChip extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                right: 12px;
                bottom: calc(env(safe-area-inset-bottom, 0px) + 84px);
                z-index: var(--z-chip, 4);
                display: flex;
                align-items: center;
                max-width: calc(100% - 24px);
                border-radius: 999px;
                border: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
                color: var(--text-primary);
                box-shadow: var(--shadow-sheet);
                font-size: var(--font-size-small);
            }

            :host([hidden]) {
                display: none;
            }

            button {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                min-height: 36px;
                border: 0;
                background: none;
                color: inherit;
                font: inherit;
                cursor: pointer;
            }

            .show {
                min-width: 0;
                padding: 0 6px 0 12px;
                border-radius: 999px 0 0 999px;
            }

            .show .what {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .show .count {
                color: var(--text-dim);
                font-variant-numeric: tabular-nums;
                white-space: nowrap;
            }

            .rec {
                flex: none;
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: var(--negative);
                animation: blink 1.6s ease-in-out infinite;
            }

            @keyframes blink {
                50% {
                    opacity: 0.35;
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .rec {
                    animation: none;
                }
            }

            .stop {
                flex: none;
                justify-content: center;
                width: 36px;
                border-left: var(--hairline-width) solid var(--hairline);
                border-radius: 0 999px 999px 0;
                color: var(--text-dim);
            }

            button:hover,
            button:focus-visible {
                background: var(--selection);
                outline: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    #offDock: (() => void) | undefined;
    #offConsole: (() => void) | undefined;
    #watched: XmlConsole | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.#offDock = xmlConsoleDock(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offDock?.();
        this.#offConsole?.();
        this.#offConsole = undefined;
        this.#watched = null;
    }

    /** The count moves with the capture, but only while the chip is drawn. */
    #watch(c: XmlConsole | null): void {
        if (c === this.#watched) return;
        this.#offConsole?.();
        this.#offConsole = c?.subscribe(() => this.requestUpdate());
        this.#watched = c;
    }

    override updated() {
        noteFloat(this);
    }

    override render() {
        const dock = xmlConsoleDock(this.store);
        const c = dock.recording && !dock.shown ? dock.console : null;
        this.#watch(c);
        this.hidden = !c;
        if (!c) return nothing;
        const k = c.counters;
        const n = k.stanzasIn + k.stanzasOut;
        const label = t('Show the XML console (recording {account})', { account: c.acc });
        return html`<button class="show" title=${label} aria-label=${label} @click=${() => dock.open(c.acc)}>
                <span class="rec" aria-hidden="true"></span>
                <span class="what">${t('XML console')}</span>
                <span class="count">${tn('{n} stanza', '{n} stanzas', n)}</span>
            </button>
            <button class="stop" title=${t('Stop recording')} @click=${() => void dock.stop()}>
                ${icon('stop', 14)}<span class="sr-only">${t('Stop recording')}</span>
            </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-xml-console-chip': AimXmlConsoleChip;
    }
}
