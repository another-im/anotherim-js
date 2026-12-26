import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { shield } from './shield.js';
import { NativeVideo } from './native-video.js';
import './avatar.js';

/**
 * One tile of a group call's grid (group-call-view.ts): someone's picture,
 * or their avatar with their name, and the marks the API gives: the shield
 * when their media is end-to-end protected, a crossed camera when they send
 * none or turned it off, a crossed microphone while they (or we) are muted,
 * and a green ring while they speak. A voice channel's call adds its
 * occupancy item's marks: deafened, a raised hand, a shared screen, and a
 * menu button for a moderator (the grid opens the participant's menu).
 *
 * A tile owns its picture and nothing else draws it: the native engine's
 * frame stream on a canvas of its own (native-video.ts, which draws each
 * frame without a render of anything), or the page's stream on a `<video>`
 * of its own whose `srcObject` is set only when the stream changes. The
 * grid re-renders when the call's state does, never per frame; the
 * elements are made once with the tile and kept through every render.
 */
@customElement('aim-call-tile')
export class AimCallTile extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: relative;
                display: block;
                min-width: 0;
                min-height: 0;
                overflow: hidden;
                border-radius: 12px;
                background: color-mix(in srgb, var(--text-primary) 10%, var(--background));
                color: #fff;
                cursor: pointer;
            }

            :host([focused]) {
                outline: 2px solid var(--accent);
                outline-offset: -2px;
            }

            /* Over the picture, so the ring shows on video as on an avatar. */
            :host::after {
                content: '';
                position: absolute;
                inset: 0;
                border-radius: inherit;
                pointer-events: none;
                box-shadow: inset 0 0 0 3px var(--positive);
                opacity: 0;
                transition: opacity 120ms;
            }

            :host([speaking])::after {
                opacity: 1;
            }

            .pic {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: cover;
                background: #000;
            }

            .pic[hidden] {
                display: none;
            }

            /* Our own front camera, as a mirror shows it; a back one as it is (#274). */
            :host([mirror]) .pic {
                transform: scaleX(-1);
            }

            /* A one-to-one call's shared screen (call-view.ts): the picture alone, whole. */
            :host([bare]) {
                border-radius: 0;
                background: #000;
            }

            :host([bare]) .pic {
                object-fit: contain;
            }

            .face {
                position: absolute;
                inset: 0;
                display: grid;
                place-items: center;
                color: var(--text-primary);
            }

            .face aim-avatar {
                --size: 72px;
            }

            .face--down aim-avatar {
                opacity: 0.4;
            }

            :host([compact]) .face aim-avatar {
                --size: 40px;
            }

            .name {
                position: absolute;
                left: 6px;
                bottom: 6px;
                max-width: calc(100% - 12px);
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 2px 8px;
                border-radius: 999px;
                background: rgb(0 0 0 / 55%);
                color: #fff;
                font-size: var(--font-size-small);
                line-height: 1.4;
            }

            .name span.text {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .mark {
                display: inline-flex;
                flex: none;
            }

            /* Words, not an icon: they give way before the name goes. */
            .mark[data-mark='down'] {
                display: block;
                flex: 0 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .more {
                position: absolute;
                top: 6px;
                right: 6px;
                display: grid;
                place-items: center;
                width: 28px;
                height: 28px;
                border-radius: 50%;
                background: rgb(0 0 0 / 55%);
                color: #fff;
            }

            .more:hover,
            .more:focus-visible {
                background: rgb(0 0 0 / 75%);
            }

            :host([compact]) .more {
                top: 2px;
                right: 2px;
                width: 24px;
                height: 24px;
            }

            :host([compact]) .name {
                left: 4px;
                bottom: 4px;
                max-width: calc(100% - 8px);
                box-sizing: border-box;
                padding: 1px 6px;
            }

            /* No room for both on one line of the strip: the words under the name and its marks, whole (#317). */
            :host([compact]) .name.worded {
                flex-wrap: wrap;
                row-gap: 0;
                border-radius: 10px;
            }

            :host([compact]) .worded .text {
                flex: 1 1 0;
            }

            :host([compact]) .worded .mark[data-mark='down'] {
                order: 1;
                flex: 1 0 100%;
                font-size: 10px;
                white-space: normal;
                overflow-wrap: anywhere;
            }
        `,
    ];

    @property() acc = '';
    /** Whose avatar: their bare JID ('' for a room that hides it). */
    @property() jid = '';
    @property() name = '';
    /** The name the picture's initial comes from where the label is not one (our own tile's "You"); else `name`. */
    @property() face = '';
    /** The native engine's frame stream for the picture; '' for none. */
    @property() stream = '';
    /** The page's own stream for the picture (the remote engine), given once it carries video; null for none. */
    @property({ attribute: false }) media: MediaStream | null = null;
    /** Whether a picture is to be shown at all (their camera on). */
    @property({ type: Boolean }) video = false;
    /** Our own tile. */
    @property({ type: Boolean, reflect: true }) self = false;
    /** Our own picture turned as a mirror: a front camera's, never a back one's or a screen (#274). */
    @property({ type: Boolean, reflect: true }) mirror = false;
    @property({ type: Boolean }) muted = false;
    /** They speak now (the call's audio levels). */
    @property({ type: Boolean, reflect: true }) speaking = false;
    @property({ type: Boolean }) encrypted = false;
    /** With `encrypted`, the key behind it is one the user trusted: the checked shield; else the unchecked one. */
    @property({ type: Boolean }) trusted = false;
    @property({ type: Boolean, reflect: true }) focused = false;
    /** A tile in the strip: smaller marks. */
    @property({ type: Boolean, reflect: true }) compact = false;
    /** The picture alone, whole: no name, no marks (a one-to-one call's shared screen). */
    @property({ type: Boolean, reflect: true }) bare = false;
    /** Their media is not up: what to say so ("Connecting…", "Not connected"), over a dimmed face; '' once it is. */
    @property() down = '';
    /** A voice channel's: they hear nobody (themselves or a moderator). */
    @property({ type: Boolean }) deaf = false;

    /** We muted them for ourselves alone ("mute for me"). */
    @property({ type: Boolean, attribute: 'off-for-me' }) offForMe = false;
    /** A voice channel's stage: their hand is raised. */
    @property({ type: Boolean }) hand = false;
    /** They share their screen. */
    @property({ type: Boolean }) sharing = false;
    /** A menu button in the corner (a moderator's actions on them): it fires `tile-menu`. */
    @property({ type: Boolean }) menu = false;

    readonly #native = new NativeVideo(Object.assign(document.createElement('canvas'), { className: 'pic native' }));
    readonly #video = (() => {
        const v = document.createElement('video');
        v.className = 'pic';
        v.autoplay = true;
        // The sound is the leg's own sink's (call-media.ts), never a tile's.
        v.muted = true;
        v.setAttribute('muted', '');
        v.setAttribute('playsinline', '');
        return v;
    })();

    /** For a test: the native renderer. */
    get native(): NativeVideo {
        return this.#native;
    }

    /** For a test: the page's video element. */
    get videoElement(): HTMLVideoElement {
        return this.#video;
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        document.removeEventListener('visibilitychange', this.#sight);
        this.#native.stop();
        this.#video.srcObject = null;
    }

    /** Back in sight (the Android app opened again): the frames asked for afresh, as call-media.ts `resumeSinks` does (#211). */
    #sight = () => {
        if (document.visibilityState === 'visible') this.#native.restart();
    };

    override connectedCallback(): void {
        super.connectedCallback();
        document.addEventListener('visibilitychange', this.#sight);
        // Moved within the grid (focus, a strip): played again as it was.
        this.#feed();
    }

    override willUpdate(changed: PropertyValues<this>): void {
        if (changed.has('stream') || changed.has('media') || changed.has('video')) this.#feed();
    }

    #feed(): void {
        const on = this.video;
        this.#native.play(on ? this.stream : '');
        const want = on && !this.stream ? this.media : null;
        if (this.#video.srcObject !== want) this.#video.srcObject = want;
    }

    /** Whether there is a picture to show. */
    get picture(): boolean {
        return this.video && (!!this.stream || !!this.media);
    }

    #menu = (e: MouseEvent) => {
        // The tile's own tap is the spotlight: not this one.
        e.stopPropagation();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        this.dispatchEvent(new CustomEvent('tile-menu', { bubbles: true, composed: true, detail: { x: r.right, y: r.bottom, top: r.top } }));
    };

    /** The tile's shield: checked for a key the user trusted, else the unchecked one, as the 1:1 call tells them apart. */
    #shieldMark(size: number) {
        const word = this.trusted ? t('Encrypted') : t('Encrypted, not verified');
        return html`<span class="mark" data-mark="encrypted" data-trust=${this.trusted ? 'trusted' : 'unchecked'} role="img" aria-label=${word} title=${word}
            >${shield(this.trusted ? 'trusted' : 'unchecked', 'solid', size)}</span
        >`;
    }

    override render() {
        const pic = this.picture;
        const native = pic && !!this.stream;
        this.#native.canvas.hidden = !native;
        this.#video.hidden = !pic || native;
        const size = this.compact ? 12 : 14;
        return html`${this.#native.canvas}${this.#video}
            ${pic
                ? nothing
                : html`<div class="face ${this.down ? 'face--down' : ''}"><aim-avatar .acc=${this.acc} .jid=${this.jid} .name=${this.face || this.name} nobadge></aim-avatar></div>`}
            ${this.bare ? nothing : this.#name(size)}
            ${this.menu
                ? html`<button type="button" class="more" data-action="tile-menu" aria-label=${t('Actions for {name}', { name: this.name })} title=${t('Actions')} @click=${this.#menu}>
                      ${icon('moreHoriz', this.compact ? 14 : 16)}
                  </button>`
                : nothing}`;
    }

    /** The name and the marks over the picture's corner. */
    #name(size: number) {
        return html`<div class="name ${this.down ? 'worded' : ''}">
                ${this.encrypted ? this.#shieldMark(size) : nothing}
                <span class="text" title=${this.name}>${this.name}</span>
                ${this.down ? html`<span class="mark" data-mark="down">${this.down}</span>` : nothing}
                ${this.offForMe ? html`<span class="mark" data-mark="muted-for-me" role="img" aria-label=${t('Muted for you')} title=${t('Muted for you')}>${icon('volumeOff', size)}</span>` : nothing}
                ${this.muted ? html`<span class="mark" data-mark="muted" role="img" aria-label=${t('Muted')} title=${t('Muted')}>${icon('micOff', size)}</span>` : nothing}
                ${this.deaf ? html`<span class="mark" data-mark="deaf" role="img" aria-label=${t('Deafened')} title=${t('Deafened')}>${icon('headphonesOff', size)}</span>` : nothing}
                ${this.sharing ? html`<span class="mark" data-mark="screen" role="img" aria-label=${t('Sharing screen')} title=${t('Sharing screen')}>${icon('screenShare', size)}</span>` : nothing}
                ${this.hand ? html`<span class="mark" data-mark="hand" role="img" aria-label=${t('Hand raised')} title=${t('Hand raised')}>${icon('hand', size)}</span>` : nothing}
                ${this.video
                    ? nothing
                    : html`<span class="mark" data-mark="camera-off" role="img" aria-label=${t('Camera off')} title=${t('Camera off')}>${icon('videoCamOff', size)}</span>`}
            </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-tile': AimCallTile;
    }
}
