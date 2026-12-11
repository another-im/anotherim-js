import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import { oggOpusToWebm } from '../state/ogg-opus.js';
import { voicePlayback, type VoiceNotePlayer } from '../state/voice-playback.js';
import type { PlayFrom } from './media-viewer.js';

/**
 * A voice note in a bubble: play/pause, a bar that seeks, and m:ss --
 * `MessageAttachment.qml`'s player.
 *
 * The bytes are the row's ordinary download (`transfers[url].src` once
 * `load-attachment` has fetched and, for an encrypted share, decrypted them),
 * so pressing play on a note not yet fetched asks for it and starts when it
 * lands. Nothing is fetched until the reader asks: a note is not an image,
 * and the autofetch policy is about images.
 *
 * An engine that plays no Ogg -- WKWebView before macOS 15.4 -- refuses an
 * Ogg Opus note, ours or Conversations'; the same Opus packets are then
 * handed to it as WebM (`oggOpusToWebm`), which it plays, before the note
 * says it failed.
 *
 * While the note is fetched a ring round the button shows how far it is
 * (an arc going round while its size is not known) and the time says the
 * percentage; the button plays only once the note is here. A download that
 * brings no byte for STALL_MS says Stalled and one that failed says Failed,
 * the button then a retry: a stalled one is cancelled and asked for again,
 * from the start (the transports keep no partial file to resume from).
 *
 * One note sounds at a time, and one in a chat's feed that plays to its end
 * starts the next unplayed one below it (`state/voice-playback.ts`).
 */
/** How long a download may bring no byte before the note says it stalled. */
export const STALL_MS = 15_000;

@customElement('aim-voice-note')
export class AimVoiceNote extends LitElement implements VoiceNotePlayer {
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
                background: var(--accent-fill);
                color: var(--text-on-accent);
                display: grid;
                place-items: center;
                flex: 0 0 auto;
            }

            .play {
                position: relative;
            }

            .play:disabled {
                cursor: default;
            }

            .play:disabled > :not(svg.ring) {
                opacity: 0.6;
            }

            .play.retry {
                background: var(--negative);
            }

            /* The download's ring round the button: how far it is, or an
               arc going round while the size is not known. */
            svg.ring {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                transform: rotate(-90deg);
                fill: none;
                stroke-width: 3;
                pointer-events: none;
            }

            svg.ring .track {
                stroke: rgb(255 255 255 / 30%);
            }

            svg.ring .arc {
                stroke: currentColor;
                stroke-linecap: round;
                transition: stroke-dasharray 160ms linear;
            }

            svg.ring.spin {
                animation: spin 1.2s linear infinite;
            }

            @keyframes spin {
                from {
                    transform: rotate(-90deg);
                }
                to {
                    transform: rotate(270deg);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                svg.ring.spin {
                    animation: none;
                }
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

    /** Bytes fetched so far, while `state` is active. */
    @property({ type: Number }) loaded = 0;

    /** The download's size as the server said it, else the share's; 0 while neither is known. */
    @property({ type: Number }) total = 0;

    /** How long a download may stand with no new byte before it says it stalled. */
    @property({ type: Number }) stallMs = STALL_MS;

    /** In a chat's feed: at its end it starts the next unplayed note below it. */
    @property({ type: Boolean }) chained = false;

    /** The note's address, what played is remembered by; '' for none. */
    @property({ type: String }) playKey = '';

    /** Our own note, which a run of notes passes over. */
    @property({ type: Boolean }) own = false;

    /** The account and chat the note is in: its played mark goes with the chat's history. */
    @property({ type: String }) playAcc = '';
    @property({ type: String }) playChat = '';

    @state() private playing = false;
    @state() private position = 0;
    @state() private failed = false;
    /** The download has brought no byte for `stallMs`: a tap starts it again. */
    @state() private stalled = false;
    #stallTimer: ReturnType<typeof setTimeout> | null = null;
    /** Cancelled to be started again once it is idle (`#retry`). */
    #restart = false;

    @query('audio') private audio!: HTMLAudioElement | null;

    #wantPlay = false;

    /** The note rewritten as WebM for this engine, a blob: URL, or ''. */
    @state() private rewritten = '';
    /** The src a rewrite was tried for (once each), and how it went. */
    #rewriteOf = '';
    #rewriting: Promise<boolean> = Promise.resolve(false);

    override connectedCallback() {
        super.connectedCallback();
        voicePlayback.add(this);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        voicePlayback.remove(this);
        this.#unwatch();
        this.#dropRewrite();
        this.#rewriteOf = '';
    }

    #dropRewrite() {
        if (this.rewritten) URL.revokeObjectURL(this.rewritten);
        this.rewritten = '';
    }

    /**
     * Whether the engine's refusal was of an Ogg Opus note it can have as
     * WebM instead; when it was, the audio element has the WebM by the time
     * this resolves. Tried once a src: the element's error and a refused
     * play() both ask, and share the one answer.
     */
    #rewrite(): Promise<boolean> {
        const src = this.src;
        if (!src) return Promise.resolve(false);
        if (this.#rewriteOf === src) return this.#rewriting;
        this.#rewriteOf = src;
        this.#rewriting = (async () => {
            try {
                const bytes = new Uint8Array(await (await fetch(src)).arrayBuffer());
                const webm = oggOpusToWebm(bytes);
                if (!webm || this.src !== src) return false;
                this.#dropRewrite();
                this.rewritten = URL.createObjectURL(new Blob([webm], { type: 'audio/webm' }));
                await this.updateComplete;
                return true;
            } catch {
                return false;
            }
        })();
        return this.#rewriting;
    }

    async #refused() {
        if (await this.#rewrite()) {
            this.failed = false;
            return;
        }
        if (this.src) this.failed = true;
    }

    override updated(changed: Map<string, unknown>) {
        if (changed.has('src') && this.rewritten && this.#rewriteOf !== this.src) this.#dropRewrite();
        if (changed.has('src') && this.src && this.#wantPlay) {
            this.#wantPlay = false;
            void this.#play();
        }
        // A fetch that failed is not waited on: the button is a retry again.
        if (changed.has('state') && this.state === 'failed') this.#wantPlay = false;
        // A stalled fetch cancelled for a retry: asked for again once it has stopped.
        if (changed.has('state') && this.#restart && this.state !== 'active') {
            this.#restart = false;
            this.dispatchEvent(new CustomEvent('want-load', { bubbles: true, composed: true }));
        }
    }

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('state') || changed.has('loaded')) this.#watch();
    }

    /** While a download runs, a clock that says it stalled when no byte came for `stallMs`. */
    #watch() {
        this.#unwatch();
        this.stalled = false;
        if (this.state !== 'active' || this.#restart) return;
        this.#stallTimer = setTimeout(() => {
            this.#stallTimer = null;
            if (this.state === 'active') this.stalled = true;
        }, this.stallMs);
    }

    #unwatch() {
        if (this.#stallTimer) clearTimeout(this.#stallTimer);
        this.#stallTimer = null;
    }

    /** A stalled download: stopped, and asked for again from the start once it has. */
    #retry() {
        this.stalled = false;
        this.#restart = true;
        this.#unwatch();
        this.dispatchEvent(new CustomEvent('want-cancel', { bubbles: true, composed: true }));
        this.requestUpdate();
    }

    override render() {
        const total = this.#total();
        const at = total ? Math.min(100, (this.position / total) * 100) : 0;
        const fetching = this.state === 'active' || this.#restart || (this.#wantPlay && !this.src && this.state !== 'failed');
        // Stalled or failed, the button is a retry; while bytes come, the ring and no press.
        const retry = !this.src && (this.stalled || this.state === 'failed');
        const loading = fetching && !retry;
        const label = retry ? t('Retry') : loading ? t('Loading…') : this.playing ? t('Pause') : t('Play');
        return html`
            <button
                class="play ${retry ? 'retry' : ''}"
                title=${label}
                ?disabled=${loading}
                aria-busy=${loading ? 'true' : 'false'}
                @click=${retry ? this.#retryOrLoad : this.#toggle}
            >
                ${loading ? this.#ring() : nothing}
                ${icon(retry ? 'refresh' : this.playing ? 'pause' : 'playArrow', 20)}<span class="sr-only"
                    >${retry ? t('Retry') : this.playing ? t('Pause voice note') : t('Play voice note')}</span
                >
            </button>
            <div class="track" @click=${this.#seek} role="presentation">
                <div class="bar"><div class="fill" style="--at:${at}%"></div></div>
            </div>
            <span class="time">${this.failed || (this.state === 'failed' && !this.src)
                ? html`<span class="error">${t('Failed')}</span>`
                : retry
                  ? html`<span class="error">${t('Stalled')}</span>`
                  : loading && this.#fraction() !== null
                    ? `${Math.round(this.#fraction()! * 100)}%`
                    : clock(this.playing || this.position ? this.position : total)}</span>
            <audio
                preload="metadata"
                .src=${this.rewritten || this.src}
                @timeupdate=${() => (this.position = (this.audio?.currentTime ?? 0) * 1000)}
                @ended=${() => {
                    this.playing = false;
                    this.position = 0;
                    voicePlayback.ended(this);
                }}
                @pause=${() => {
                    this.playing = false;
                    voicePlayback.stopped(this);
                }}
                @play=${() => {
                    this.playing = true;
                    voicePlayback.started(this);
                }}
                @error=${() => {
                    if (this.rewritten) this.failed = true;
                    else void this.#refused();
                }}
            ></audio>
        `;
    }

    /** How far the download is, 0 to 1; null while its size is not known. */
    #fraction(): number | null {
        if (this.state !== 'active' || !this.total) return null;
        return Math.max(0, Math.min(1, this.loaded / this.total));
    }

    #ring() {
        const f = this.#fraction();
        return html`<svg class="ring ${f === null ? 'spin' : ''}" viewBox="0 0 40 40" aria-hidden="true">
            <circle class="track" cx="20" cy="20" r="18.5"></circle>
            <circle class="arc" cx="20" cy="20" r="18.5" pathLength="100" stroke-dasharray=${`${f === null ? 25 : Math.round(f * 100)} 100`}></circle>
        </svg>`;
    }

    /** A press on the retry: a stalled download is stopped and started again, a failed one asked for again. */
    #retryOrLoad() {
        if (this.state === 'active') {
            this.#retry();
            return;
        }
        void this.#start();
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
        await this.#start();
    }

    /** Another player started: this one stops, and one waiting for its bytes no longer starts when they land. */
    hush() {
        if (this.#wantPlay) {
            this.#wantPlay = false;
            this.requestUpdate();
        }
        this.audio?.pause();
    }

    /**
     * The full screen button beside the note: it stops here, and where it
     * stood goes to the viewer to go on from, the viewer's last moment
     * coming back as it closes, so only one of them plays. A note never
     * started, or played to its end, hands nothing: the viewer starts it.
     */
    handOff(): PlayFrom | undefined {
        const a = this.audio;
        if (!a || a.ended || (a.paused && !(a.currentTime > 0))) return undefined;
        const playing = !a.paused;
        a.pause();
        return {
            at: a.currentTime,
            playing,
            back: (at) => {
                if (!this.isConnected || !Number.isFinite(at)) return;
                a.pause();
                a.currentTime = at;
                this.position = at * 1000;
            },
        };
    }

    /** The note before this one ended: play from the start. */
    begin() {
        if (this.playing || this.#wantPlay) return;
        void this.#start();
    }

    async #start() {
        if (!this.src) {
            // What sounds stops now, not when these bytes land; played once it plays.
            voicePlayback.started(this, false);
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
        } catch (e) {
            // An engine that wants a gesture for sound (a browser's autoplay
            // policy, met by the next note of a run): not played, not broken.
            if ((e as { name?: string } | null)?.name === 'NotAllowedError') {
                voicePlayback.stopped(this);
                return;
            }
            // WKWebView and WebKitGTK refuse what they cannot decode (an Ogg
            // note on an older macOS): the same note as WebM, else say so
            // rather than sitting on a dead button.
            if (await this.#rewrite()) {
                try {
                    await this.audio?.play();
                    this.failed = false;
                    return;
                } catch {
                    // Refused as WebM too.
                }
            }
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
