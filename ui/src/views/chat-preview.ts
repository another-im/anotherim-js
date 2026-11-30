import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from './shared-styles.js';
import { bubbleStyles } from './bubble-styles.js';
import { chatSide } from './chat-side.js';
import { icon } from './icon.js';
import { deviceStyle } from '../state/chat-style.js';
import { onWallpaperChange } from '../state/wallpaper.js';
import { TILE, patternTile, tileNow, tileScale } from '../state/wallpaper-tile.js';
import { t } from '../i18n/index.js';

/**
 * Settings, Appearance: a piece of a conversation over the page's cards, so
 * the theme, the accent, the wallpaper, the scale and the avatars show what
 * they do as they are picked. It is drawn with the chat's own rules -- the
 * chat side's tokens (chat-side.ts), the bubbles' styles (bubble-styles.ts)
 * and the wallpaper as the chat view lays it (chat-view.ts) -- so it cannot
 * drift from the chat it stands for. The words are invented.
 */
@customElement('aim-chat-preview')
export class AimChatPreview extends LitElement {
    static override styles = [
        sharedStyles,
        chatSide(),
        bubbleStyles,
        css`
            :host {
                display: block;
                position: sticky;
                /* Held just under the pane's top edge. The ground's colour around it, and up to
                   that edge, so no row shows through a gap above it or past its round corners. */
                top: var(--preview-top, 0px);
                box-shadow:
                    0 0 0 12px var(--preview-ground, var(--background)),
                    0 -12px 0 12px var(--preview-ground, var(--background));
                z-index: 2;
                isolation: isolate;
                padding: 14px 0;
                contain: none;
                overflow: hidden;
                border-radius: var(--radius-card);
                border: var(--hairline-width) solid var(--hairline);
                color: var(--text-primary);
            }

            .wallpaper {
                position: absolute;
                inset: 0;
                z-index: -1;
                pointer-events: none;
            }

            .wallpaper[data-kind='plain'] {
                background: linear-gradient(var(--background), var(--background2));
            }

            .wallpaper[data-kind='pattern'] {
                background-color: var(--wallpaper-fill);
                background-size: ${TILE}px ${TILE}px;
                background-repeat: repeat;
            }

            .wallpaper[data-kind='image'] {
                background-position: center;
                background-size: cover;
                background-repeat: no-repeat;
            }

            .wallpaper[data-kind='none'] {
                background: var(--background);
            }

            .line {
                padding: 2px var(--gutter, 16px);
            }

            .face {
                display: grid;
                place-items: center;
                width: 28px;
                height: 28px;
                border-radius: 50%;
                background: var(--accent-fill);
                color: var(--text-on-accent);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            .ticks {
                display: inline-flex;
                color: var(--receipt, currentColor);
            }
        `,
    ];

    /** Whether the sender's picture is drawn beside a message (Settings, Display). */
    @property({ type: Boolean }) avatars = true;

    @state() private tile: string | null = null;
    #tileKey = '';
    #palette: MutationObserver | null = null;
    #offWallpaper: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        // A theme lands as <html data-theme>, an accent and the scale in <html style>.
        this.#palette = new MutationObserver(() => {
            this.requestUpdate();
            this.#refreshTile();
        });
        this.#palette.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
        this.#offWallpaper = onWallpaperChange(() => {
            this.requestUpdate();
            this.#refreshTile();
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#palette?.disconnect();
        this.#palette = null;
        this.#offWallpaper?.();
        this.#offWallpaper = null;
    }

    override firstUpdated() {
        this.#refreshTile();
    }

    /** The pattern's tile in the palette in force, as the chat view draws it. */
    #refreshTile() {
        if (!this.isConnected || deviceStyle().wallpaper !== 'pattern') return;
        const cs = getComputedStyle(this);
        const ink = cs.getPropertyValue('--wallpaper-ink').trim();
        const fill = cs.getPropertyValue('--wallpaper-fill').trim();
        if (!ink || !fill) return;
        const scale = tileScale();
        const key = `${ink} ${fill}@${scale}`;
        if (key === this.#tileKey) return;
        this.#tileKey = key;
        const now = tileNow(ink, fill, scale);
        if (now) {
            this.tile = now;
            return;
        }
        void patternTile(ink, fill, scale).then((url) => {
            if (this.#tileKey === key) this.tile = url;
        });
    }

    override render() {
        const st = deviceStyle();
        const image = st.wallpaper === 'image' ? st.image : st.wallpaper === 'pattern' ? this.tile : null;
        const theirs = (body: string, time: string) => html`<div class="line">
            <div class="row">
                ${this.avatars ? html`<div class="gutter"><span class="face" aria-hidden="true">${t('Example contact').slice(0, 1)}</span></div>` : nothing}
                <div class="bubble">
                    <div>${body}</div>
                    <div class="meta"><span>${time}</span></div>
                </div>
            </div>
        </div>`;
        const ours = (body: string, time: string) => html`<div class="line">
            <div class="row row--own">
                <div class="bubble">
                    <div>${body}</div>
                    <div class="meta"><span>${time}</span><span class="ticks">${icon('doneAll', 14)}</span></div>
                </div>
            </div>
        </div>`;
        return html`<div class="wallpaper" data-kind=${st.wallpaper} style=${image ? `background-image: url("${image}")` : nothing}></div>
            <div role="img" aria-label=${t('How a chat looks with these settings')}>
                ${theirs(t('Hi! Shall we meet on Saturday?'), '12:30')} ${ours(t('Yes, at noon by the entrance'), '12:31')}
                ${theirs(t('Great, see you then'), '12:31')}
            </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-chat-preview': AimChatPreview;
    }
}
