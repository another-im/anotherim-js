import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { groupCallGrid, type GridCall } from '../state/group-call-grid.js';
import { gridCallDown, gridCallElapsed, gridCallTitle } from '../state/ongoing-calls.js';
import { t } from '../i18n/index.js';
import { duration } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { callStripStyles } from './call-strip-styles.js';
import { icon, type IconName } from './icon.js';
import './avatar.js';
import { onSecond, tickNow } from '../state/second-tick.js';

/**
 * A group call we are in whose grid is put aside, so it stays in sight:
 * the one-to-one strip's look (call-strip-styles.ts) for a
 * Muji or MatrixRTC call or a MUX voice channel -- its name, Connecting…
 * or the clock, Mute and Leave; a tap anywhere else brings the grid back.
 *
 * Self-contained: give it the store and the call's key (`gridKey`), and
 * it follows the call itself and draws nothing once we are out of it.
 * The dock (call-dock.ts) mounts one per call `minimizedGridCalls` lists.
 */
@customElement('aim-group-call-bar')
export class AimGroupCallBar extends LitElement {
    static override styles = [
        sharedStyles,
        callStripStyles,
        css`
            :host {
                display: block;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** The call's `acc\nroom` key. */
    @property() key = '';

    @state() private call: GridCall | null = null;
    @state() private tick = 0;

    #unsubscribe: Array<() => void> = [];
    #clock: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const grid = groupCallGrid(this.store);
        this.call = grid.call(this.key);
        this.#unsubscribe = [grid.subscribe(() => (this.call = grid.call(this.key))), this.store.subscribe(() => this.requestUpdate())];
        // The calls' one clock (state/second-tick.ts): the grid and this bar say the same time.
        this.#clock = onSecond(() => this.tick++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const u of this.#unsubscribe) u();
        this.#unsubscribe = [];
        this.#clock?.();
        this.#clock = undefined;
    }

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('key') && this.store) this.call = groupCallGrid(this.store).call(this.key);
    }

    override render() {
        const c = this.call;
        if (!c) return nothing;
        void this.tick;
        const grid = groupCallGrid(this.store);
        const name = gridCallTitle(this.store, c);
        const ms = gridCallElapsed(c, tickNow());
        return html`<div class="strip" data-key=${c.key} data-kind=${c.kind}>
            <button class="restore" title=${t('Show the call')} aria-label=${t('Show the call with {peer}', { peer: name })} @click=${() => grid.open(c.key)}>
                <aim-avatar style="--size:28px" .acc=${c.acc} .jid=${c.chat || c.jid} .name=${name}></aim-avatar>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="state ${ms === null ? '' : 'state--up'}" role="status" aria-live="polite">${ms === null ? gridCallDown(c) : t('Connected')}</span>
                    ${ms === null ? nothing : html`<span class="time">${duration(ms)}</span>`}
                </span>
            </button>
            <div class="quick">
                ${this.#button('mute', c.muted ? 'micOff' : 'mic', t('Mute'), c.muted ? 'warning' : '', c.muted, () => grid.toggleMute(c.key))}
                ${this.#button('leave', 'callEnd', t('Leave'), 'negative', undefined, () => void grid.leave(c.key))}
            </div>
        </div>`;
    }

    #button(action: string, glyph: IconName, label: string, tone: '' | 'negative' | 'warning', pressed: boolean | undefined, run: () => void) {
        return html`<button
            class=${tone}
            data-action=${action}
            title=${label}
            aria-label=${label}
            aria-pressed=${pressed === undefined ? nothing : pressed ? 'true' : 'false'}
            @click=${run}
        >
            ${icon(glyph, 18)}
        </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-group-call-bar': AimGroupCallBar;
    }
}
