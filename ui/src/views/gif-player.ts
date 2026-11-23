import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { clip, clips, reducedMotion, type ClipElement } from './clips.js';
import { icon } from './icon.js';

/*
 * A GIF drawn in the chat or in the Media sheet's grid (the user,
 * 2026-11-18: "disable auto-play by default, bad for battery"). Settings'
 * "Play GIFs automatically" (`gif_autoplay`, off by default) says whether it
 * plays by itself; prefers-reduced-motion counts as off. Off, a chat's GIF
 * holds its first frame under a play mark and a tap plays it, muted and
 * looping, a tap again stops it; the grid's play while the pointer is over
 * them (or pressed, on a touch screen). On, a tap opens it in the viewer as
 * before (`gif-open`). Either way clips.ts plays it only on screen, a few
 * at a time, none in a hidden page. The viewer always plays a GIF.
 *
 * A video GIF is a muted `<video>`, paused on its first frame; an image/gif
 * is an `<aim-gif-frame>`, a canvas painted with its first frame while it
 * stands and the `<img>` itself while it plays (an <img> of a GIF animates
 * however it is shown). Light DOM, so the host's styles (message-row's
 * `.clip`, `.shot`, the grid's cells) reach the player; `gifStyles` has the
 * play mark.
 */

/** A GIF at its end: from the start again (WebKitGTK's GStreamer hangs on `loop` over an H.264 MP4). */
function replay(e: Event): void {
    const v = e.currentTarget as HTMLVideoElement;
    v.currentTime = 0;
    void v.play()?.catch(() => undefined);
}

/** The play mark over a GIF that waits for a tap; for the styles of whoever draws `<aim-gif>`. */
export const gifStyles = css`
    aim-gif {
        position: relative;
        display: block;
        width: fit-content;
        max-width: 100%;
    }
    aim-gif > video.clip,
    aim-gif > aim-gif-frame.shot {
        cursor: pointer;
    }
    /* A small GIF picture (a 96 px sticker-like one) still has room for
       the play mark and the corner button apart; letterboxed (contain). */
    aim-gif > aim-gif-frame.shot {
        min-width: 140px;
    }
    aim-gif .gif-play {
        position: absolute;
        left: 50%;
        top: 50%;
        transform: translate(-50%, -50%);
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        color: #fff;
        background: rgb(0 0 0 / 55%);
        box-shadow: 0 0 0 1.5px rgb(255 255 255 / 70%);
        pointer-events: none;
    }
    aim-gif .gif-play svg {
        margin-left: 2px;
    }
`;

@customElement('aim-gif')
export class AimGif extends LitElement {
    /** The file (an object URL). */
    @property({ type: String }) src = '';
    @property({ type: String }) kind: 'video' | 'image' = 'video';
    /** The thumbnail the share carries, shown until the first frame is. */
    @property({ type: String }) poster = '';
    /** "Play GIFs automatically". */
    @property({ type: Boolean }) auto = false;
    /** `tap` (the chat: a tap plays or stops it) or `hover` (the grid: plays while pointed at or pressed). */
    @property({ type: String }) mode: 'tap' | 'hover' = 'tap';
    /** The player's class and style (message-row's `clip animation` and box). */
    @property({ type: String }) cls = '';
    @property({ type: String }) box = '';
    @property({ type: String }) label = '';

    #off: (() => void) | null = null;

    protected override createRenderRoot() {
        return this;
    }

    override connectedCallback(): void {
        super.connectedCallback();
        this.#off = clips().subscribe(() => this.requestUpdate());
        this.addEventListener('click', this.#onClick);
        this.addEventListener('pointerenter', this.#onEnter);
        this.addEventListener('pointerleave', this.#onLeave);
        this.addEventListener('pointerdown', this.#onDown);
        this.addEventListener('pointerup', this.#onLeave);
        this.addEventListener('pointercancel', this.#onLeave);
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
        this.removeEventListener('click', this.#onClick);
        this.removeEventListener('pointerenter', this.#onEnter);
        this.removeEventListener('pointerleave', this.#onLeave);
        this.removeEventListener('pointerdown', this.#onDown);
        this.removeEventListener('pointerup', this.#onLeave);
        this.removeEventListener('pointercancel', this.#onLeave);
    }

    /** The `<video>` or `<aim-gif-frame>`. */
    get player(): ClipElement | null {
        return this.querySelector<HTMLElement>(':scope > video, :scope > aim-gif-frame') as ClipElement | null;
    }

    /** Waiting for the user: it does not play by itself. */
    get manual(): boolean {
        return !this.auto || reducedMotion();
    }

    override render() {
        const p = this.player;
        const mark = this.mode === 'tap' && this.manual && !(p && clips().started(p));
        const title = this.mode === 'hover' ? nothing : this.manual ? (mark ? t('Play') : t('Pause')) : t('Open');
        return html`${this.kind === 'image'
                ? html`<aim-gif-frame
                      class=${this.cls}
                      style=${this.box}
                      .poster=${this.poster}
                      ${clip(this.src, !this.manual)}
                      role="img"
                      aria-label=${this.label || t('GIF')}
                      title=${title}
                  ></aim-gif-frame>`
                : html`<video
                      class=${this.cls}
                      style=${this.box}
                      ${clip(this.src, !this.manual)}
                      poster=${this.poster || nothing}
                      preload="auto"
                      muted
                      .muted=${true}
                      playsinline
                      disablepictureinpicture
                      aria-label=${this.label || t('GIF')}
                      title=${title}
                      @ended=${replay}
                  ></video>`}${mark ? html`<span class="gif-play" aria-hidden="true">${icon('playArrow', 22)}</span>` : nothing}`;
    }

    #onClick = (e: Event) => {
        if (this.mode !== 'tap') return;
        const p = this.player;
        if (!p) return;
        if (this.manual) {
            e.stopPropagation();
            clips().toggle(p);
            return;
        }
        this.dispatchEvent(new CustomEvent('gif-open', { bubbles: true, composed: true }));
    };

    #onEnter = (e: PointerEvent) => {
        if (this.mode === 'hover' && this.manual && e.pointerType === 'mouse' && this.player) clips().start(this.player);
    };

    #onDown = (e: PointerEvent) => {
        if (this.mode === 'hover' && this.manual && e.pointerType !== 'mouse' && this.player) clips().start(this.player);
    };

    #onLeave = () => {
        if (this.mode === 'hover' && this.player) clips().stop(this.player);
    };
}

/**
 * An image/gif as clips.ts plays a `<video>`: `src`, `paused`, `play()`,
 * `pause()`, `load()`. Standing, a canvas with the picture's first frame (a
 * picture decoded off the page and drawn once), the thumbnail until that is
 * painted; playing, the `<img>`. Sized by its host's style; its object-fit
 * is the host's.
 */
export class AimGifFrame extends HTMLElement {
    static observedAttributes = ['src'];
    #paused = true;
    #poster = '';
    #painted = '';
    readonly #canvas: HTMLCanvasElement;
    readonly #still: HTMLImageElement;
    readonly #img: HTMLImageElement;

    constructor() {
        super();
        const root = this.attachShadow({ mode: 'open' });
        root.innerHTML =
            '<style>:host{display:block;position:relative;overflow:hidden}' +
            'canvas,img{position:absolute;inset:0;width:100%;height:100%;object-fit:inherit;object-position:inherit;display:block}' +
            '[hidden]{display:none}</style>';
        this.#still = document.createElement('img');
        this.#still.alt = '';
        this.#canvas = document.createElement('canvas');
        this.#img = document.createElement('img');
        this.#img.alt = '';
        root.append(this.#still, this.#canvas, this.#img);
        this.#show();
    }

    get src(): string {
        return this.getAttribute('src') ?? '';
    }
    set src(v: string) {
        this.setAttribute('src', v);
    }

    get poster(): string {
        return this.#poster;
    }
    set poster(v: string) {
        this.#poster = v || '';
        this.#show();
    }

    get paused(): boolean {
        return this.#paused;
    }

    /** What is drawn now, for tests: `img` (playing), `canvas` (its first frame), `poster` or ``. */
    get showing(): string {
        if (!this.#img.hidden) return 'img';
        if (!this.#canvas.hidden) return 'canvas';
        return this.#still.hidden ? '' : 'poster';
    }

    play(): Promise<void> {
        if (this.#paused && this.src) {
            this.#paused = false;
            this.#show();
            this.dispatchEvent(new Event('play'));
        }
        return Promise.resolve();
    }

    pause(): void {
        if (this.#paused) return;
        this.#paused = true;
        this.#show();
        this.dispatchEvent(new Event('pause'));
    }

    load(): void {
        this.#show();
    }

    attributeChangedCallback(): void {
        this.#paint();
        this.#show();
    }

    #show(): void {
        const src = this.src;
        const playing = !this.#paused && !!src;
        if (playing) {
            if (this.#img.getAttribute('src') !== src) this.#img.src = src;
        } else if (this.#img.hasAttribute('src')) {
            this.#img.removeAttribute('src');
        }
        const painted = !!src && this.#painted === src;
        this.#img.hidden = !playing;
        this.#canvas.hidden = playing || !painted;
        const poster = !playing && !painted && !!this.#poster;
        if (poster && this.#still.getAttribute('src') !== this.#poster) this.#still.src = this.#poster;
        this.#still.hidden = !poster;
    }

    /** The first frame onto the canvas, once per file. */
    #paint(): void {
        const src = this.src;
        if (!src || this.#painted === src || typeof Image === 'undefined') return;
        const pic = new Image();
        pic.onload = () => {
            if (this.src !== src) return;
            const g = (() => {
                try {
                    return this.#canvas.getContext('2d');
                } catch {
                    return null;
                }
            })();
            if (!g) return;
            this.#canvas.width = pic.naturalWidth || 1;
            this.#canvas.height = pic.naturalHeight || 1;
            g.drawImage(pic, 0, 0);
            this.#painted = src;
            this.#show();
        };
        pic.src = src;
    }
}

if (!customElements.get('aim-gif-frame')) customElements.define('aim-gif-frame', AimGifFrame);

declare global {
    interface HTMLElementTagNameMap {
        'aim-gif': AimGif;
        'aim-gif-frame': AimGifFrame;
    }
}
