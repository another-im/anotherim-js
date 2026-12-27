import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { clock } from './voice-note.js';
import { t } from '../i18n/index.js';
import type { PlayFrom } from './media-viewer.js';
import { voicePlayback, type Sounding } from '../state/voice-playback.js';

/**
 * A video note in a bubble -- a circle, as Telegram draws one: round, it
 * plays muted and on a loop while it is in view, and a tap plays it from the
 * start with its sound, a ring running round it; a tap then pauses, and at
 * its end it goes back to the silent loop.
 *
 * The bytes are the row's ordinary download (`transfers[url].src`), which
 * the chat starts under the autofetch policy as it does a picture's
 * (`Store.#fetchInline`); one the policy left alone is the sender's
 * thumbnail with a play glyph and the length, and a tap fetches it and plays
 * it with sound. Fetching shows how far it is; a failed fetch says so and a
 * tap tries again.
 *
 * A reader who asked the system for less motion gets no silent loop: the
 * circle waits for a tap.
 *
 * Played with its sound it is one of the players of which one sounds at a
 * time (`state/voice-playback.ts`): it stops the voice note playing, and a
 * voice note started, or the media viewer playing, pauses it.
 */
@customElement('aim-video-note')
export class AimVideoNote extends LitElement implements Sounding {
    static override styles = [
        sharedStyles,
        css`
            /* 200px, or the bubble's width where that is less: a phone
               under a large interface scale gives a bubble less than that,
               and a fixed 200px square pushed the circle past the bubble
               and the window's edge at 150 % (issue #135). A square from
               its width, so it shrinks whole. */
            :host {
                display: block;
                position: relative;
                width: var(--note-size, 200px);
                max-width: 100%;
                aspect-ratio: 1;
                margin-top: 4px;
            }

            button.face {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                padding: 0;
                border: 0;
                border-radius: 50%;
                overflow: hidden;
                display: grid;
                place-items: center;
                background: var(--background2, #000);
                color: #fff;
                cursor: pointer;
            }

            button.face:disabled {
                cursor: default;
            }

            button.face:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            video,
            img.under {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                border-radius: 50%;
                object-fit: cover;
                pointer-events: none;
            }

            .glyph {
                position: relative;
                display: grid;
                place-items: center;
                width: 48px;
                height: 48px;
                border-radius: 50%;
                background: rgb(0 0 0 / 55%);
            }

            .meta {
                position: absolute;
                left: 50%;
                bottom: 10px;
                transform: translateX(-50%);
                display: flex;
                align-items: center;
                gap: 4px;
                padding: 2px 8px;
                border-radius: 10px;
                background: rgb(0 0 0 / 55%);
                color: #fff;
                font-size: var(--font-size-tiny);
                font-variant-numeric: tabular-nums;
                white-space: nowrap;
                pointer-events: none;
            }

            .ring {
                position: absolute;
                inset: -4px;
                width: calc(100% + 8px);
                height: calc(100% + 8px);
                transform: rotate(-90deg);
                pointer-events: none;
            }

            .ring circle {
                fill: none;
                stroke: var(--accent);
                stroke-width: 3;
                stroke-linecap: round;
            }

            .failed {
                color: var(--negative);
            }
        `,
    ];

    /** The fetched note, an object or stream URL; '' until it is. */
    @property({ type: String }) src = '';

    /** A frame to show before it plays: the sender's thumbnail or one taken here. */
    @property({ type: String }) poster = '';

    /** The note's length as the sender said it, in milliseconds. */
    @property({ type: Number }) duration = 0;

    /** The download's state: '', idle, active, done, failed. */
    @property({ type: String }) state = '';

    /** How far the download is, 0..1, while it is active. */
    @property({ type: Number }) progress = 0;

    /** Played with its sound, from a tap; otherwise the silent loop (or still). */
    @state() private sound = false;
    @state() private playing = false;
    @state() private position = 0;
    @state() private broken = false;

    @query('video') private video!: HTMLVideoElement | null;

    #wantSound = false;
    #visible = false;
    #observer: IntersectionObserver | null = null;

    override connectedCallback() {
        super.connectedCallback();
        if (typeof IntersectionObserver === 'undefined') {
            this.#visible = true;
            return;
        }
        this.#observer = new IntersectionObserver(
            (entries) => {
                this.#visible = entries.some((e) => e.isIntersecting);
                this.#follow();
            },
            { threshold: 0.5 },
        );
        this.#observer.observe(this);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#observer?.disconnect();
        this.#observer = null;
        this.video?.pause();
        voicePlayback.stopped(this);
    }

    /**
     * Another player started: the note with its sound pauses, and one waiting
     * for its bytes no longer sounds when they land; the silent loop is no sound.
     */
    hush() {
        if (this.#wantSound) {
            this.#wantSound = false;
            this.requestUpdate();
        }
        if (this.sound) this.video?.pause();
    }

    /**
     * The full screen button over the circle: played with its sound it stops
     * here, and where it stood goes to the viewer to go on from, as a voice
     * note's does (`AimVoiceNote.handOff`). As the viewer closes the circle
     * stands, paused, at the viewer's last moment, or is back to its silent
     * loop when that was the end. The silent loop hands nothing: the viewer
     * plays the note from the start.
     */
    handOff(): PlayFrom | undefined {
        const v = this.video;
        if (!v || !this.sound || v.ended || (v.paused && !(v.currentTime > 0))) return undefined;
        const playing = !v.paused;
        v.pause();
        return {
            at: v.currentTime,
            playing,
            back: (at) => {
                if (!this.isConnected || !this.sound || !Number.isFinite(at)) return;
                v.pause();
                if (at >= v.duration - 0.05) {
                    this.#ended();
                    return;
                }
                v.currentTime = at;
                this.position = at * 1000;
            },
        };
    }

    override updated(changed: Map<string, unknown>) {
        if (changed.has('src') && this.src) {
            this.broken = false;
            if (this.#wantSound) {
                this.#wantSound = false;
                void this.#playWithSound();
                return;
            }
            this.#follow();
        }
    }

    override render() {
        const loading = this.state === 'active' || (this.#wantSound && !this.src && this.state !== 'failed');
        const failed = this.state === 'failed' || this.broken;
        const total = this.#total();
        const label = failed
            ? t('Video message could not be loaded; tap to try again')
            : this.sound && this.playing
              ? t('Pause video message')
              : t('Play video message with sound');
        const c = 2 * Math.PI * 49;
        const at = this.sound && total ? Math.min(1, this.position / total) : loading ? this.progress : 0;
        return html`<button
            class="face"
            aria-label=${label}
            title=${label}
            ?disabled=${(loading && !failed) || this.state === 'local'}
            @click=${this.#tap}
        >
            ${this.src && !this.broken
                ? html`<video
                      .src=${this.src}
                      poster=${this.poster || nothing}
                      .muted=${!this.sound}
                      ?loop=${!this.sound}
                      playsinline
                      preload="metadata"
                      @play=${() => {
                          this.playing = true;
                          if (this.sound) voicePlayback.started(this);
                      }}
                      @pause=${() => {
                          this.playing = false;
                          voicePlayback.stopped(this);
                      }}
                      @timeupdate=${() => (this.position = (this.video?.currentTime ?? 0) * 1000)}
                      @ended=${this.#ended}
                      @error=${() => (this.broken = true)}
                  ></video>`
                : this.poster
                  ? html`<img class="under" src=${this.poster} alt="" decoding="async" />`
                  : nothing}
            ${!this.src || failed || !this.playing
                ? html`<span class="glyph ${failed ? 'failed' : ''}"
                      >${icon(failed ? 'refresh' : 'playArrow', 28)}</span
                  >`
                : nothing}
        </button>
        ${at > 0
            ? html`<svg class="ring" viewBox="0 0 100 100" aria-hidden="true">
                  <circle cx="50" cy="50" r="49" stroke-dasharray=${c} stroke-dashoffset=${c * (1 - at)}></circle>
              </svg>`
            : nothing}
        <span class="meta" aria-hidden="true">
            ${this.sound ? nothing : icon('volumeOff', 12)}
            <span class="time">${failed
                ? t('Failed')
                : loading && !this.src
                  ? `${Math.round(this.progress * 100)}%`
                  : clock(this.sound ? this.position : total)}</span>
        </span>`;
    }

    #total(): number {
        const d = this.video?.duration;
        return this.duration || (d && Number.isFinite(d) ? d * 1000 : 0);
    }

    /** The silent loop follows the circle in and out of view, where motion is welcome. */
    #follow() {
        const v = this.video;
        if (!v || this.sound) return;
        if (this.#visible && !reducedMotion()) {
            v.muted = true;
            void v.play()?.catch(() => undefined);
        } else {
            v.pause();
        }
    }

    async #tap() {
        // Our own note still on its way up: nothing to fetch, nothing to play yet.
        if (this.state === 'local') return;
        if (this.src && this.broken) {
            // Fetched, but the player gave up on it: one more try in place.
            this.broken = false;
            await this.#playWithSound();
            return;
        }
        if (this.state === 'failed' || !this.src) {
            this.broken = false;
            // What sounds stops now, not when these bytes land.
            voicePlayback.started(this);
            this.#wantSound = true;
            this.dispatchEvent(new CustomEvent('want-load', { bubbles: true, composed: true }));
            this.requestUpdate();
            return;
        }
        if (this.sound) {
            const v = this.video;
            if (!v) return;
            if (v.paused) void v.play()?.catch(() => undefined);
            else v.pause();
            return;
        }
        await this.#playWithSound();
    }

    async #playWithSound() {
        this.sound = true;
        await this.updateComplete;
        const v = this.video;
        if (!v) return;
        v.muted = false;
        v.loop = false;
        try {
            v.currentTime = 0;
        } catch {
            // Not seekable yet; it starts where it is.
        }
        this.position = 0;
        // Said here and not left to `play`: the silent loop is playing
        // already, and an engine fires no `play` for one that is.
        voicePlayback.started(this);
        try {
            await v.play();
        } catch (e) {
            // Paused before it began (another player started): not broken.
            if ((e as { name?: string } | null)?.name === 'AbortError') return;
            // Refused (a codec the engine has not): say so, and offer the retry.
            voicePlayback.stopped(this);
            this.sound = false;
            this.broken = true;
        }
    }

    #ended = () => {
        if (!this.sound) return;
        voicePlayback.stopped(this);
        // Back to the silent loop, from the start.
        this.sound = false;
        this.position = 0;
        this.updateComplete.then(() => this.#follow());
    };
}

function reducedMotion(): boolean {
    try {
        return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
        return false;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-video-note': AimVideoNote;
    }
}
