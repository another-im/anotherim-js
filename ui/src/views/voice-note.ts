import { LitElement, css, html } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * A voice note in a bubble: play/pause, a bar that seeks, and m:ss --
 * `MessageAttachment.qml`'s player.
 *
 * The bytes are the row's ordinary download (`transfers[url].src` once
 * `load-attachment` has fetched and, for an encrypted share, decrypted them),
 * so pressing play on a note not yet fetched asks for it and starts when it
 * lands. Nothing is fetched until the reader asks: a note is not an image,
 * and the autofetch policy is about images.
 */
@customElement('aim-voice-note')
export class AimVoiceNote extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                align-items: center;
                gap: 10px;
                min-width: 200px;
                max-width: 320px;
                padding: 4px 0;
            }

            .play {
                width: 36px;
                height: 36px;
                border-radius: 50%;
                background: var(--accent);
                color: var(--text-on-accent);
                display: grid;
                place-items: center;
                flex: 0 0 auto;
            }

            .play:disabled {
                opacity: 0.6;
                cursor: default;
            }

            .track {
                flex: 1;
                min-width: 0;
                height: 24px;
                display: flex;
                align-items: center;
                cursor: pointer;
            }

            .bar {
                width: 100%;
                height: 4px;
                border-radius: 2px;
                background: var(--hairline);
                overflow: hidden;
            }

            .fill {
                height: 100%;
                background: var(--accent);
                width: var(--at, 0%);
            }

            .time {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
                min-width: 3.2em;
                text-align: right;
            }

            .error {
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            audio {
                display: none;
            }
        `,
    ];

    /** The fetched note, an object URL; '' until it is. */
    @property({ type: String }) src = '';

    /** The note's length as the sender said it, in milliseconds. */
    @property({ type: Number }) duration = 0;

    /** The download's state: '', idle, active, done, failed. */
    @property({ type: String }) state = '';

    @state() private playing = false;
    @state() private position = 0;
    @state() private failed = false;

    @query('audio') private audio!: HTMLAudioElement | null;

    #wantPlay = false;

    override updated(changed: Map<string, unknown>) {
        if (changed.has('src') && this.src && this.#wantPlay) {
            this.#wantPlay = false;
            void this.#play();
        }
        // A fetch that failed is not waited on: the button is a retry again.
        if (changed.has('state') && this.state === 'failed') this.#wantPlay = false;
    }

    override render() {
        const total = this.#total();
        const at = total ? Math.min(100, (this.position / total) * 100) : 0;
        const loading = this.state === 'active' || (this.#wantPlay && !this.src && this.state !== 'failed');
        return html`
            <button
                class="play"
                title=${this.playing ? t('Pause') : t('Play')}
                ?disabled=${loading}
                @click=${this.#toggle}
            >
                ${icon(this.playing ? 'pause' : 'playArrow', 20)}<span class="sr-only"
                    >${this.playing ? t('Pause voice note') : t('Play voice note')}</span
                >
            </button>
            <div class="track" @click=${this.#seek} role="presentation">
                <div class="bar"><div class="fill" style="--at:${at}%"></div></div>
            </div>
            <span class="time">${this.failed || this.state === 'failed'
                ? html`<span class="error">${t('Failed')}</span>`
                : clock(this.playing || this.position ? this.position : total)}</span>
            <audio
                preload="metadata"
                .src=${this.src}
                @timeupdate=${() => (this.position = (this.audio?.currentTime ?? 0) * 1000)}
                @ended=${() => {
                    this.playing = false;
                    this.position = 0;
                }}
                @pause=${() => (this.playing = false)}
                @play=${() => (this.playing = true)}
                @error=${() => {
                    if (this.src) this.failed = true;
                }}
            ></audio>
        `;
    }

    #total(): number {
        const d = this.audio?.duration;
        return this.duration || (d && Number.isFinite(d) ? d * 1000 : 0);
    }

    async #toggle() {
        if (this.playing) {
            this.audio?.pause();
            return;
        }
        if (!this.src) {
            this.#wantPlay = true;
            this.dispatchEvent(new CustomEvent('want-load', { bubbles: true, composed: true }));
            this.requestUpdate();
            return;
        }
        await this.#play();
    }

    async #play() {
        try {
            this.failed = false;
            await this.audio?.play();
        } catch {
            // WKWebView and WebKitGTK refuse what they cannot decode (an Ogg
            // note on macOS); say so rather than sitting on a dead button.
            this.failed = true;
        }
    }

    #seek(e: MouseEvent) {
        const a = this.audio;
        const total = this.#total();
        if (!a || !this.src || !total) return;
        const r = (e.currentTarget as Element).getBoundingClientRect();
        const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        a.currentTime = (frac * total) / 1000;
        this.position = frac * total;
    }
}

/** m:ss, as a note's length is written everywhere. */
export function clock(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-voice-note': AimVoiceNote;
    }
}
