import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { AppState, Store } from '../state/store.js';
import type { Call } from '../state/calls.js';
import { callDevices, type DevicesState } from '../state/call-devices.js';
import { nativeCalls, type AudioRoute } from '../state/native-calls.js';
import { mapStats, qualityBars, type CallStats, type StatsEntry, type StatsSample } from '../state/call-stats.js';
import { copyText } from '../state/clipboard.js';
import { sameChat, type MediaEngine } from '../protocol/model.js';
import type { CallRow, MediaStatus } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { duration, shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icon.js';
import { adoptVideo, parkVideo } from './call-media.js';
import { stripStatus } from './call-dock.js';
import { debugRows, debugText } from './call-debug.js';
import './audio-level-row.js';
import './avatar.js';
import { strangerAddress } from '../state/stranger-name.js';

/**
 * The call itself: one screen in the sheet frame every dialog has
 * (`aim-sheet`, bare: the minimize button floats in the corner), laid out
 * as Signal's desktop call window (the user, 2026-10-12: "we should rework
 * the call UI -- something like that [Signal's]", "if no video, then we can
 * display user avatar just like telegram") and drawn in our theme:
 *
 *  - the peer's video fills the screen; without it, their avatar large in
 *    the middle over a blurred wash of the same picture, darkened in Night
 *    and lightened in Day;
 *  - our camera, while it is on, is a small rounded tile in a corner, which
 *    a drag moves to another corner (mirrored, as people expect to see
 *    themselves);
 *  - a band along the top: the name, the state ("Calling…", "Ringing…",
 *    "Connecting…", "Reconnecting…") and, once connected, the clock, large
 *    and in tabular figures, with the connection's quality as bars beside it
 *    and the call's security code under it -- tacky's seven emoji, from
 *    both DTLS fingerprints, the same other tacky apps show -- which a tap
 *    explains with the OMEMO verdict;
 *  - a row of round buttons along the bottom: camera, microphone, the
 *    Android app's speaker, settings, and the red hang-up. During video the
 *    band and the row fade after a few seconds without the pointer moving,
 *    and come back with it (or a tap, or a key);
 *  - three panels over the stage, in the theme's surface: the settings
 *    (microphone, speaker, camera, the Android app's sound output), the
 *    debug overlay (what the engine reports, `call-debug.ts`, with Copy),
 *    and the key emoji's explanation.
 *
 * A call ringing at us has Answer and Decline in the row; one that is over,
 * Call again and Close. The call lives on when the sheet is put aside -- Esc,
 * the scrim and the corner button *minimize* it into the strip at the top of
 * the window (`call-dock.ts`) -- and only the red button ends anything.
 *
 * This element plays no sound and owns no media element. The sinks are made
 * once per call (`call-media.ts`) and rest in the dock; this view adopts the
 * two videos into its stage while it is up and parks them again when it
 * goes, so the same elements keep playing through a minimize and a restore.
 */
@customElement('aim-call-view')
export class AimCallView extends LitElement {
    /** How long the controls stay up over video without the pointer moving. */
    static readonly IDLE_MS = 3500;
    /** How often the engine's statistics are read while a call is up. */
    static readonly STATS_MS = 2000;

    static override styles = [
        sharedStyles,
        css`
            :host {
                position: relative;
                display: block;
                flex: 1 1 auto;
                min-height: 360px;
                overflow: hidden;
                /* The stage's own ink: the theme's while it shows a picture
                   of ours, white over video (set on .stage--video). */
                --call-ink: var(--text-primary);
                --call-ink-dim: var(--text-dim);
                --call-disc: color-mix(in srgb, var(--text-primary) 12%, transparent);
                --call-disc-hover: color-mix(in srgb, var(--text-primary) 20%, transparent);
            }

            .stage {
                position: absolute;
                inset: 0;
                overflow: hidden;
                color: var(--call-ink);
                background: var(--background);
            }

            .stage--video {
                --call-ink: #fff;
                --call-ink-dim: rgb(255 255 255 / 78%);
                --call-disc: rgb(255 255 255 / 18%);
                --call-disc-hover: rgb(255 255 255 / 28%);
                background: #000;
            }

            /* Telegram's wash: the peer's picture, huge and blurred, under a
               veil of the window's own ground. */
            .backdrop {
                position: absolute;
                inset: -20%;
                display: grid;
                place-items: center;
                filter: blur(48px) saturate(1.3);
                opacity: 0.85;
                pointer-events: none;
            }

            .backdrop aim-avatar {
                --size: 140vmax;
            }

            .veil {
                position: absolute;
                inset: 0;
                background: color-mix(in srgb, var(--background) 66%, transparent);
                pointer-events: none;
            }

            .center {
                position: absolute;
                inset: 0;
                display: grid;
                place-items: center;
                padding-bottom: 32px;
                pointer-events: none;
            }

            .ring {
                position: relative;
                border-radius: 50%;
                box-shadow: 0 8px 32px rgb(0 0 0 / 28%);
            }

            /* Calling and ringing: a ripple from the avatar. */
            .ring--pulse::after {
                content: '';
                position: absolute;
                inset: 0;
                border-radius: 50%;
                border: 2px solid var(--call-ink);
                opacity: 0;
                animation: ripple 2s ease-out infinite;
            }

            @keyframes ripple {
                0% {
                    transform: scale(1);
                    opacity: 0.45;
                }
                100% {
                    transform: scale(1.45);
                    opacity: 0;
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .ring--pulse::after {
                    animation: none;
                }
            }

            .ring aim-avatar {
                --size: 136px;
            }

            /* The adopted sinks' box: the whole stage. Its gestures are the
               page's: a pinch picks the picture's fit, not the zoom. */
            .sinks {
                position: absolute;
                inset: 0;
                touch-action: none;
            }

            .remote {
                position: absolute;
                inset: 0;
                display: block;
                width: 100%;
                height: 100%;
                object-fit: cover;
            }

            .self {
                position: absolute;
                width: clamp(96px, 22%, 220px);
                aspect-ratio: 4 / 3;
                height: auto;
                border-radius: var(--radius-card, 12px);
                object-fit: cover;
                background: #222;
                box-shadow: 0 6px 24px rgb(0 0 0 / 35%);
                border: 1px solid rgb(255 255 255 / 22%);
                cursor: grab;
                touch-action: none;
                z-index: 2;
                transition:
                    top 0.2s ease,
                    bottom 0.2s ease,
                    left 0.2s ease,
                    right 0.2s ease;
                /* The self-view as a mirror, as CallWindow.qml's Scale { xScale: -1 }. */
                transform: scaleX(-1);
            }

            .self.dragging {
                transition: none;
                cursor: grabbing;
            }

            .stage[data-corner='br'] .self {
                right: 16px;
                bottom: 112px;
            }

            .stage[data-corner='bl'] .self {
                left: 16px;
                bottom: 112px;
            }

            .stage[data-corner='tr'] .self {
                right: 16px;
                top: 96px;
            }

            .stage[data-corner='tl'] .self {
                left: 16px;
                top: 96px;
            }

            /* Pinched in (or double-tapped): the peer's whole picture, bars
               beside it, rather than the stage filled and the edges cut, which
               on a phone held upright loses most of a landscape camera. */
            .stage.fit-contain .remote {
                object-fit: contain;
            }

            .remote[hidden],
            .self[hidden] {
                display: none;
            }

            /* The native engine's frames on a canvas: the same box; the
               picture fills it as the video's does. */
            canvas.native {
                touch-action: none;
            }

            /* The band along the top and the row along the bottom. */
            .band,
            .controls {
                position: absolute;
                left: 0;
                right: 0;
                z-index: 3;
                transition: opacity 0.3s ease;
            }

            .band {
                top: 0;
                display: grid;
                justify-items: center;
                gap: 4px;
                padding: 20px 64px 28px;
                text-align: center;
            }

            .stage--video .band {
                background: linear-gradient(rgb(0 0 0 / 60%), rgb(0 0 0 / 0%));
                text-shadow: 0 1px 2px rgb(0 0 0 / 40%);
            }

            .controls {
                bottom: 0;
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                align-items: flex-start;
                gap: 16px;
                padding: 28px 16px 24px;
            }

            .stage--video .controls {
                background: linear-gradient(rgb(0 0 0 / 0%), rgb(0 0 0 / 55%));
            }

            .idle .band,
            .idle .controls,
            .idle .corner {
                opacity: 0;
                pointer-events: none;
            }

            .idle {
                cursor: none;
            }

            .lead {
                color: var(--call-ink-dim);
                font-size: var(--font-size-small);
            }

            .peer {
                display: block;
                max-width: 100%;
                font-size: 22px;
                font-weight: 600;
                line-height: 1.2;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* A stranger's address under the name they chose (state/stranger-name.ts). */
            .peer-address {
                display: block;
                max-width: 100%;
                font-size: var(--font-size-small);
                color: var(--call-ink-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                unicode-bidi: isolate;
            }

            .to {
                display: block;
                max-width: 100%;
                color: var(--call-ink-dim);
                font-size: var(--font-size-tiny);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .statusline {
                display: inline-flex;
                align-items: center;
                gap: 10px;
                min-height: 30px;
            }

            .status {
                color: var(--call-ink-dim);
                font-size: var(--font-size-large);
            }

            .status--failed {
                color: var(--negative);
            }

            /* The clock: the one thing read at a glance. */
            .timer {
                font-size: 26px;
                font-weight: 600;
                font-variant-numeric: tabular-nums;
                letter-spacing: 0.02em;
                line-height: 1.15;
            }

            .bars {
                display: inline-flex;
                align-items: flex-end;
                gap: 2px;
                height: 16px;
            }

            .bars span {
                width: 4px;
                border-radius: 1px;
                background: currentColor;
                opacity: 0.3;
            }

            .bars span:nth-child(1) {
                height: 6px;
            }

            .bars span:nth-child(2) {
                height: 11px;
            }

            .bars span:nth-child(3) {
                height: 16px;
            }

            .bars[data-level='3'] {
                color: var(--positive);
            }

            .bars[data-level='2'] {
                color: var(--warning);
            }

            .bars[data-level='1'] {
                color: var(--negative);
            }

            .bars[data-level='1'] span:nth-child(-n + 1),
            .bars[data-level='2'] span:nth-child(-n + 2),
            .bars[data-level='3'] span {
                opacity: 1;
            }

            .keys {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                margin-top: 2px;
                padding: 3px 10px;
                border-radius: 999px;
                font-size: 20px;
                line-height: 1.3;
                letter-spacing: 0.08em;
                background: var(--call-disc);
            }

            .keys:hover,
            .keys:focus-visible {
                background: var(--call-disc-hover);
            }

            .why {
                margin-top: 4px;
                max-width: 36em;
                padding: 4px 12px;
                border-radius: 999px;
                font-size: var(--font-size-small);
                color: var(--warning);
                background: color-mix(in srgb, var(--surface) 80%, transparent);
                text-shadow: none;
            }

            .why--failed {
                color: var(--negative);
            }

            /* The round buttons: CallButton.qml's disc, Signal's size. */
            .cbtn {
                display: grid;
                justify-items: center;
                gap: 6px;
                min-width: 56px;
                font-size: var(--font-size-small);
                color: var(--call-ink);
            }

            .cbtn .disc {
                display: grid;
                place-items: center;
                width: 56px;
                height: 56px;
                border-radius: 50%;
                color: var(--call-ink);
                background: var(--call-disc);
                backdrop-filter: blur(12px);
                transition: background 0.15s ease;
            }

            .cbtn:hover .disc,
            .cbtn:focus-visible .disc {
                background: var(--call-disc-hover);
            }

            /* A thing switched off (the microphone muted, the camera off):
               the disc turns to the ink, as Signal's do. */
            .cbtn--off .disc,
            .cbtn--off:hover .disc {
                background: var(--call-ink);
                color: var(--background);
            }

            .stage--video .cbtn--off .disc {
                color: #000;
            }

            .cbtn--on .disc,
            .cbtn--on:hover .disc {
                background: var(--accent-fill);
                color: var(--text-on-accent);
            }

            .cbtn--positive .disc,
            .cbtn--positive:hover .disc {
                background: var(--positive);
                color: #fff;
            }

            .cbtn--negative .disc,
            .cbtn--negative:hover .disc {
                background: var(--negative);
                color: #fff;
            }

            .cbtn:hover .disc {
                filter: brightness(1.05);
            }

            .cbtn .label {
                text-shadow: inherit;
            }

            /* The debug button: a ring in the corner the minimize ring is
               not in. */
            .corner {
                position: absolute;
                top: 16px;
                left: max(16px, var(--traffic-lights, 0px));
                z-index: 4;
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                border-radius: 50%;
                color: var(--call-ink);
                background: var(--call-disc);
                transition: opacity 0.3s ease;
            }

            .corner:hover,
            .corner:focus-visible,
            .corner[aria-pressed='true'] {
                background: var(--call-disc-hover);
            }

            /* The panels: the theme's own surface over whatever the stage shows. */
            .panel {
                position: absolute;
                z-index: 5;
                top: 12px;
                right: 12px;
                bottom: 12px;
                width: min(360px, calc(100% - 24px));
                display: flex;
                flex-direction: column;
                color: var(--text-primary);
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-sheet);
                box-shadow: var(--shadow-sheet);
                overflow: hidden;
                text-align: left;
            }

            .panel--keys {
                top: 50%;
                bottom: auto;
                left: 50%;
                right: auto;
                width: min(380px, calc(100% - 24px));
                transform: translate(-50%, -50%);
                text-align: center;
            }

            .panel header {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 10px 8px 10px 16px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .panel h3 {
                flex: 1;
                margin: 0;
                font-size: var(--font-size);
                font-weight: 600;
            }

            .panel .content {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                padding: 14px 16px 16px;
                display: grid;
                align-content: start;
                gap: 12px;
            }

            .devices {
                display: grid;
                gap: 10px;
            }

            .choice {
                display: grid;
                gap: 6px;
            }

            .choice > span {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .seg {
                display: flex;
                gap: 6px;
            }

            .seg button,
            .wide {
                flex: 1;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                min-height: 36px;
                padding: 6px 10px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
            }

            .seg button[aria-pressed='true'] {
                background: var(--accent-fill);
                border-color: var(--accent-fill);
                color: var(--text-on-accent);
            }

            .note {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            dl.stats {
                display: grid;
                grid-template-columns: auto minmax(0, 1fr);
                gap: 4px 12px;
                margin: 0;
                font-size: var(--font-size-small);
            }

            dl.stats dt {
                color: var(--text-dim);
            }

            dl.stats dd {
                margin: 0;
                font-family: var(--font-mono);
                font-size: var(--font-size-tiny);
                overflow-wrap: anywhere;
                font-variant-numeric: tabular-nums;
            }

            .copy {
                justify-self: start;
            }


            .verdict {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                font-size: var(--font-size-small);
                color: var(--positive);
            }

            .verdict--unverified {
                color: var(--warning);
            }

            .verdict--untrusted {
                color: var(--negative);
            }

            .sas {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 8px;
            }

            .sas span {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 2px;
                font-size: 24px;
                line-height: 1.1;
            }

            .sas small {
                font-size: var(--font-size-tiny, 11px);
                color: var(--text-dim);
            }

            .compare {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            @media (max-width: 600px) {
                .band {
                    padding: 16px 60px 24px;
                }

                .peer {
                    font-size: 20px;
                }

                .controls {
                    gap: 12px;
                    padding-bottom: max(20px, env(safe-area-inset-bottom));
                }

                .self {
                    width: 30%;
                    aspect-ratio: 3 / 4;
                }

                .stage[data-corner='br'] .self,
                .stage[data-corner='bl'] .self {
                    bottom: 104px;
                }

                /* A sheet from the bottom, as a phone draws one. */
                .panel {
                    top: auto;
                    left: 0;
                    right: 0;
                    bottom: 0;
                    width: auto;
                    max-height: 78%;
                    border-radius: var(--radius-sheet) var(--radius-sheet) 0 0;
                }

                .panel--keys {
                    top: 50%;
                    bottom: auto;
                    left: 50%;
                    right: auto;
                    width: calc(100% - 24px);
                    max-height: none;
                    border-radius: var(--radius-sheet);
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property() sid = '';

    @state() private call: Call | null = null;
    /** The peer's `callable` as the list has it now; "Call again" hangs on it. */
    @state() private callable = false;
    /** More than one account: the call says which it is for, as the Qt dialog does. */
    @state() private several = false;
    /** The peer's name as the chat list has it; '' to fall back on the JID. */
    @state() private peerName = '';
    /** The caller's address, when their name is their own choice and nobody vouched for it (state/stranger-name.ts). */
    @state() private peerAddress = '';
    @state() private engine: MediaEngine | '' = '';
    @state() private devices!: DevicesState;
    @state() private tick = 0;
    /** Where the Android app sends the sound; '' everywhere else, and the speaker button is not drawn. */
    @state() private route: AudioRoute = '';
    /** The panel over the stage, if any. */
    @state() private panel: '' | 'settings' | 'stats' | 'keys' = '';
    /** The band and the row have faded over video. */
    @state() private idle = false;
    /** Where the self-view sits. */
    @state() private corner: 'br' | 'bl' | 'tr' | 'tl' = 'br';
    /** The peer's picture filling the stage (its edges cut) or whole inside it. */
    @state() private fit: 'cover' | 'contain' = 'cover';
    @state() private stats: CallStats | null = null;
    @state() private media: MediaStatus | null = null;
    @state() private row: Partial<CallRow> | null = null;
    @state() private copied = false;

    @query('.sinks') private sinks?: HTMLElement;

    #unsubscribe: Array<() => void> = [];
    #timer: ReturnType<typeof setInterval> | undefined;
    #statsTimer: ReturnType<typeof setInterval> | undefined;
    #idleTimer: ReturnType<typeof setTimeout> | undefined;
    #sample: StatsSample | null = null;
    #seen = false;
    #drag: { id: number; x: number; y: number; el: HTMLElement } | null = null;
    /** The fingers on the stage beside the tile, for a pinch. */
    #fingers = new Map<number, { x: number; y: number }>();
    /** Their spread when the second came down; 0 once this pinch has picked. */
    #spread = 0;

    override connectedCallback() {
        super.connectedCallback();
        const d = callDevices(this.store);
        this.devices = d.state;
        this.#read(this.store.state);
        const native = nativeCalls(this.store);
        this.route = native.route;
        this.#unsubscribe = [
            d.subscribe((s) => (this.devices = s)),
            this.store.subscribe((s) => this.#read(s)),
            native.onRoute((r) => ((this.route = r), this.requestUpdate())),
        ];
        // The names a browser gives its devices arrive with the first grant,
        // which is usually the call this view was opened on.
        void d.refresh();
        this.#timer = setInterval(() => this.tick++, 1000);
        this.#statsTimer = setInterval(() => void this.#pollStats(), AimCallView.STATS_MS);
        this.addEventListener('pointermove', this.#poke);
        this.addEventListener('pointerdown', this.#poke);
        this.addEventListener('keydown', this.#poke);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const u of this.#unsubscribe) u();
        this.#unsubscribe = [];
        clearInterval(this.#timer);
        clearInterval(this.#statsTimer);
        clearTimeout(this.#idleTimer);
        this.#idleTimer = undefined;
        this.removeEventListener('pointermove', this.#poke);
        this.removeEventListener('pointerdown', this.#poke);
        this.removeEventListener('keydown', this.#poke);
        // Minimized, or over: the videos go back to the dock's host, still
        // playing, for the next view of this call to adopt.
        parkVideo(this.sid);
    }

    override updated() {
        // The row went (dismissed, here or on the strip): nothing is left to
        // show, so the sheet goes too, as AppWindows destroys the window.
        if (this.call) this.#seen = true;
        else if (this.#seen) {
            this.#seen = false;
            this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        }
        this.#placeVideo();
        this.#idleCheck();
    }

    /**
     * The call's own video elements into the stage, and shown or hidden as
     * the call stands: the peer's once their stream carries video, ours
     * while the camera is on. The elements are the same ones the strip's
     * host held a moment ago; nothing is made here.
     */
    #placeVideo() {
        const c = this.call;
        const box = this.sinks;
        if (!c || !box) return;
        const s = adoptVideo(c.key, box);
        // The page's own streams, or the native engine's frame streams on
        // the canvases: whichever the call has.
        const nativeRemote = !!c.remoteVideoName && !streamVideo(c.remoteStream);
        const nativeSelf = !!c.selfVideoName && !c.localStream;
        s.remote.hidden = !remoteVideo(c) || nativeRemote;
        s.remoteNative.canvas.hidden = !remoteVideo(c) || !nativeRemote;
        s.self.hidden = !selfView(c) || nativeSelf;
        s.selfNative.canvas.hidden = !selfView(c) || !nativeSelf;
    }

    // -- the controls fading over video ---------------------------------

    /** Whether the band and the row may fade: a connected call showing video, no panel open. */
    #canIdle(): boolean {
        const c = this.call;
        return !!c && c.state === 'active' && !this.panel && (remoteVideo(c) || selfView(c));
    }

    #poke = () => {
        if (this.idle) this.idle = false;
        clearTimeout(this.#idleTimer);
        this.#idleTimer = undefined;
        this.#idleCheck();
    };

    #idleCheck() {
        if (!this.#canIdle()) {
            clearTimeout(this.#idleTimer);
            this.#idleTimer = undefined;
            if (this.idle) this.idle = false;
            return;
        }
        if (this.idle || this.#idleTimer !== undefined) return;
        this.#idleTimer = setTimeout(() => {
            this.#idleTimer = undefined;
            if (this.#canIdle()) this.idle = true;
        }, AimCallView.IDLE_MS);
    }

    // -- statistics -------------------------------------------------------

    /**
     * What the engine reports, every couple of seconds while the call is up:
     * the page's `getStats()` with the remote engine, for the bars and the
     * debug overlay; with the native engine, which reports none, only the
     * backend's row and media status, and only while the overlay is open.
     */
    async #pollStats() {
        const c = this.call;
        if (!c || c.state === 'ended' || c.state === 'failed') return;
        if (this.engine === 'remote') {
            const report = await this.store.callEngine.stats(c.key);
            if (!report) return;
            const { stats, sample } = mapStats(report.values() as Iterable<StatsEntry>, this.#sample, Date.now());
            this.#sample = sample;
            this.stats = stats;
        }
        if (this.panel === 'stats') await this.#readBackend();
    }

    async #readBackend() {
        const c = this.call;
        if (!c) return;
        try {
            const rows = await this.store.api.callsList(c.acc);
            this.row = (rows.find((r) => r.sid === c.sid) as Partial<CallRow> | undefined) ?? null;
        } catch {
            this.row = null;
        }
        if (this.engine === 'native' && !this.media) {
            try {
                this.media = await this.store.api.wire.media.status<MediaStatus>();
            } catch {
                this.media = null;
            }
        }
    }

    #toggle(panel: 'settings' | 'stats' | 'keys') {
        this.panel = this.panel === panel ? '' : panel;
        this.copied = false;
        if (this.panel === 'stats') void this.#readBackend();
        if (this.panel === 'settings') void callDevices(this.store).refresh();
    }

    // -- the self-view's corner -------------------------------------------

    #dragStart = (e: PointerEvent) => {
        const el = e.composedPath()[0];
        if (!(el instanceof HTMLElement)) return;
        if (!el.classList.contains('self')) {
            this.#fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            this.#spread = this.#fingers.size === 2 ? spreadOf(this.#fingers) : 0;
            return;
        }
        el.setPointerCapture?.(e.pointerId);
        el.classList.add('dragging');
        this.#drag = { id: e.pointerId, x: e.clientX, y: e.clientY, el };
    };

    #dragMove = (e: PointerEvent) => {
        if (this.#fingers.has(e.pointerId)) {
            this.#fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (this.#fingers.size !== 2 || !this.#spread) return;
            // Fingers together: the whole picture; apart: the stage filled.
            // One pick per pinch, past a margin a hand's wobble stays inside.
            const ratio = spreadOf(this.#fingers) / this.#spread;
            if (ratio < PINCH_IN) this.fit = 'contain';
            else if (ratio > PINCH_OUT) this.fit = 'cover';
            else return;
            this.#spread = 0;
            return;
        }
        const d = this.#drag;
        if (!d || d.id !== e.pointerId) return;
        d.el.style.translate = `${e.clientX - d.x}px ${e.clientY - d.y}px`;
    };

    #dragEnd = (e: PointerEvent) => {
        if (this.#fingers.delete(e.pointerId)) {
            this.#spread = 0;
            return;
        }
        const d = this.#drag;
        if (!d || d.id !== e.pointerId) return;
        this.#drag = null;
        d.el.classList.remove('dragging');
        d.el.style.translate = '';
        const box = this.getBoundingClientRect();
        const tile = d.el.getBoundingClientRect();
        // Where the tile's middle was let go, moved by the drag.
        const cx = tile.left + tile.width / 2 + (e.clientX - d.x) - box.left;
        const cy = tile.top + tile.height / 2 + (e.clientY - d.y) - box.top;
        this.corner = nearestCorner(cx, cy, box.width, box.height);
    };

    // -- drawing ----------------------------------------------------------

    override render() {
        const c = this.call;
        if (!c) return nothing;
        const terminal = c.state === 'ended' || c.state === 'failed';
        const ringingIn = c.state === 'ringing' && c.direction === 'incoming';
        const remote = remoteVideo(c);
        const video = remote || selfView(c);
        const why = c.state === 'failed' ? c.endedReason : c.warning;
        const name = this.peerName || c.peer;
        const pulse = c.state === 'calling' || c.state === 'ringing';
        return html`<div
            class="stage ${video ? 'stage--video' : ''} ${this.idle ? 'idle' : ''} ${this.fit === 'contain' ? 'fit-contain' : ''}"
            data-corner=${this.corner}
            @click=${(e: Event) => this.#stageClick(e)}
        >
            ${remote
                ? nothing
                : html`<div class="backdrop" aria-hidden="true">
                          <aim-avatar .acc=${c.acc} .jid=${c.peer} .name=${name}></aim-avatar>
                      </div>
                      <div class="veil"></div>
                      <div class="center">
                          <div class="ring ${pulse ? 'ring--pulse' : ''}">
                              <aim-avatar .acc=${c.acc} .jid=${c.peer} .name=${name}></aim-avatar>
                          </div>
                      </div>`}
            <div
                class="sinks"
                @pointerdown=${this.#dragStart}
                @pointermove=${this.#dragMove}
                @pointerup=${this.#dragEnd}
                @pointercancel=${this.#dragEnd}
                @dblclick=${(e: Event) => this.#fitToggle(e)}
            ></div>
            ${terminal || ringingIn
                ? nothing
                : html`<button
                      class="corner"
                      data-action="stats"
                      title=${t('Call statistics')}
                      aria-pressed=${this.panel === 'stats' ? 'true' : 'false'}
                      @click=${() => this.#toggle('stats')}
                  >
                      ${icon('activity', 20)}<span class="sr-only">${t('Call statistics')}</span>
                  </button>`}
            <div class="band">
                ${ringingIn ? html`<span class="lead">${c.video ? t('Incoming video call from') : t('Incoming call from')}</span>` : nothing}
                <span class="peer" title=${c.peer}>${name}</span>
                ${this.peerAddress
                    ? html`<bdi class="peer-address" dir=${this.peerAddress.includes('@') ? 'ltr' : 'auto'}>${this.peerAddress}</bdi>`
                    : nothing}
                ${this.several ? html`<span class="to">${t('to {account}', { account: c.acc })}</span>` : nothing}
                ${ringingIn ? nothing : html`<div class="statusline">${this.#status(c)}</div>`}
                ${c.state === 'active' && c.sas.length ? this.#keys(c) : nothing}
                ${why ? html`<div class="why ${c.state === 'failed' ? 'why--failed' : ''}">${why}</div>` : nothing}
            </div>
            <div class="controls">${this.#buttons(c, terminal, ringingIn)}</div>
            ${this.panel === 'settings' && !terminal ? this.#settings(c) : nothing}
            ${this.panel === 'stats' && !terminal ? this.#statsPanel(c) : nothing}
            ${this.panel === 'keys' && !terminal ? this.#keysPanel(c) : nothing}
        </div>`;
    }

    /** A double tap or click on the peer's picture: the other fit, for a mouse or one finger. */
    #fitToggle(e: Event) {
        const el = e.composedPath()[0];
        if (el instanceof HTMLElement && el.classList.contains('self')) return;
        this.fit = this.fit === 'cover' ? 'contain' : 'cover';
    }

    /** A tap on the bare stage (not a button, not a panel) closes the panel; over video it also brings the controls back. */
    #stageClick(e: Event) {
        const el = e.composedPath()[0];
        if (!(el instanceof HTMLElement)) return;
        if (el.closest('button, .panel, select, input')) return;
        if (this.panel) this.panel = '';
    }

    /** The state, or once connected the clock and the bars. */
    #status(c: Call) {
        if (c.state === 'active' && c.reconnecting) return html`<span class="status" role="status">${t('Reconnecting…')}</span>`;
        if (c.state === 'active' && c.startedAt) {
            const bars = qualityBars(this.stats);
            const word = bars === 3 ? t('good') : bars === 2 ? t('fair') : t('poor');
            return html`<span class="timer" role="timer">${duration(Date.now() - c.startedAt)}</span>
                ${bars
                    ? html`<span class="bars" data-level=${bars} role="img" aria-label=${t('Connection quality: {quality}', { quality: word })} title=${t('Connection quality: {quality}', { quality: word })}
                          ><span></span><span></span><span></span
                      ></span>`
                    : nothing}`;
        }
        return html`<span class="status ${c.state === 'failed' ? 'status--failed' : ''}" role="status">${callWindowStatus(c)}</span>`;
    }

    /** The call's security code, libtacky's seven emoji (`<Security>`), which a tap explains. */
    #keys(c: Call) {
        return html`<button
            class="keys"
            data-action="keys"
            title=${t('Security emoji')}
            aria-label=${t('Security emoji: {names}', { names: c.sas.map((e) => e.name).join(', ') })}
            aria-pressed=${this.panel === 'keys' ? 'true' : 'false'}
            @click=${() => this.#toggle('keys')}
        >
            ${c.sas.map((e) => e.emoji).join('')}
        </button>`;
    }

    #read(s: AppState) {
        const c = s.calls[this.sid] ?? null;
        this.call = c;
        this.callable = c ? this.store.peerCallable(c.acc, c.peer) : false;
        this.several = s.accounts.length > 1;
        this.engine = s.mediaEngine;
        const entry = c ? s.chats.find((x) => sameChat(x, c.acc, c.peer)) : undefined;
        this.peerName = entry?.name || (c ? c.peer : '');
        this.peerAddress = c && entry?.name ? strangerAddress(this.store, c.acc, entry) : '';
        if (c && (c.state === 'ended' || c.state === 'failed')) this.panel = '';
    }

    /**
     * The round buttons along the bottom. A call ringing at us: Answer and
     * Decline, as `IncomingCallDialog.qml`. One that is up or ringing out:
     * the camera on a video call, the microphone, the Android app's
     * speaker, the settings, Hang up. One that is over: Call again for a
     * peer who can take one, and Close.
     */
    #buttons(c: Call, terminal: boolean, ringingIn: boolean) {
        if (ringingIn) {
            return html`${this.#button('accept', 'call', t('Answer'), 'positive', true)}
            ${this.#button('reject', 'callEnd', t('Decline'), 'negative', true)}`;
        }
        if (terminal) {
            return html`${this.callable ? this.#button('again', 'call', t('Call again'), 'positive', true) : nothing}
            ${this.#button('dismiss', 'close', t('Close'), '', true)}`;
        }
        return html`
            ${c.video
                ? this.#button('camera', c.cameraOff ? 'videoCamOff' : 'videoCam', c.cameraOff ? t('Camera on') : t('Camera off'), c.cameraOff ? 'off' : '')
                : nothing}
            ${this.#button('mute', c.muted ? 'micOff' : 'mic', c.muted ? t('Unmute') : t('Mute'), c.muted ? 'off' : '')}
            ${nativeCalls(this.store).available ? this.#speaker() : nothing}
            <button
                class="cbtn ${this.panel === 'settings' ? 'cbtn--on' : ''}"
                data-action="settings"
                title=${t('Call settings')}
                aria-pressed=${this.panel === 'settings' ? 'true' : 'false'}
                @click=${() => this.#toggle('settings')}
            >
                <span class="disc">${icon('settings', 24)}</span><span class="sr-only">${t('Call settings')}</span>
            </button>
            ${this.#button('hangup', 'callEnd', t('Hang up'), 'negative')}
        `;
    }

    /**
     * The Android app's speaker switch: the phone's earpiece is the default
     * for a call, as for the phone app, and this sends the sound to the
     * loudspeaker instead (state/native-calls.ts). The headset, wired or
     * Bluetooth, is the system's choice and shows as the button's title.
     */
    #speaker() {
        const on = this.route === 'speaker';
        const label = routeLabel(this.route);
        return html`<button
            class="cbtn ${on ? 'cbtn--on' : ''}"
            data-action="speaker"
            title=${label}
            aria-pressed=${on ? 'true' : 'false'}
            @click=${() => nativeCalls(this.store).setSpeaker(!on)}
        >
            <span class="disc">${icon(on ? 'volumeUp' : 'volumeOff', 24)}</span><span class="sr-only">${label}</span>
        </button>`;
    }

    #button(action: string, glyph: IconName, label: string, tone: '' | 'positive' | 'negative' | 'off', labelled = false) {
        return html`<button
            class="cbtn ${tone ? `cbtn--${tone}` : ''}"
            data-action=${action}
            title=${label}
            aria-pressed=${tone === 'off' ? 'true' : nothing}
            @click=${() => this.store.callAction(this.sid, action)}
        >
            <span class="disc">${icon(glyph, 24)}</span><span class=${labelled ? 'label' : 'sr-only'}>${label}</span>
        </button>`;
    }

    #panelHead(title: string) {
        return html`<header>
            <h3>${title}</h3>
            <button class="tool" title=${t('Close')} data-action="close-panel" @click=${() => (this.panel = '')}>
                ${icon('close', 18)}<span class="sr-only">${t('Close')}</span>
            </button>
        </header>`;
    }

    /**
     * The settings: the microphone, the speaker and the camera, picked live
     * (`call-devices.ts`; with the native engine machine-wide, so a pick
     * outlives the call and applies to every call running), a camera switch
     * where there is more than one to switch between, and on Android where
     * the sound goes.
     */
    #settings(c: Call) {
        const d = callDevices(this.store);
        const { capture, playback, camera } = this.devices;
        const cameraRow = c.video || camera.devices.length > 0;
        const canSwitch = c.video && camera.devices.length > 1;
        const android = nativeCalls(this.store).available;
        return html`<section class="panel panel--settings" role="dialog" aria-label=${t('Call settings')}>
            ${this.#panelHead(t('Call settings'))}
            <div class="content">
                <div class="devices">
                    <aim-audio-level-row
                        stacked
                        label=${t('Microphone')}
                        liveIcon="mic"
                        mutedIcon="micOff"
                        .devices=${capture.devices}
                        .deviceId=${capture.id}
                        .volume=${capture.volume}
                        .muted=${c.muted}
                        .adjustable=${capture.adjustable}
                        .pickable=${capture.pickable}
                        @mute-toggled=${() => this.store.callAction(c.key, 'mute')}
                        @volume-picked=${(e: CustomEvent<{ volume: number }>) => d.setVolume('capture', e.detail.volume)}
                        @device-picked=${(e: CustomEvent<{ id: string }>) => d.setDevice('capture', e.detail.id)}
                    ></aim-audio-level-row>
                    <aim-audio-level-row
                        stacked
                        label=${t('Speaker')}
                        .devices=${playback.devices}
                        .deviceId=${playback.id}
                        .volume=${playback.volume}
                        .muted=${playback.volume === 0}
                        .adjustable=${playback.adjustable}
                        .pickable=${playback.pickable}
                        @mute-toggled=${(e: CustomEvent<{ muted: boolean }>) => d.setMuted('playback', e.detail.muted)}
                        @volume-picked=${(e: CustomEvent<{ volume: number }>) => d.setVolume('playback', e.detail.volume)}
                        @device-picked=${(e: CustomEvent<{ id: string }>) => d.setDevice('playback', e.detail.id)}
                    ></aim-audio-level-row>
                    ${cameraRow
                        ? html`<aim-audio-level-row
                              stacked
                              label=${t('Camera')}
                              liveIcon="videoCam"
                              .devices=${camera.devices}
                              .deviceId=${camera.id}
                              .mutable=${false}
                              .adjustable=${false}
                              .pickable=${camera.pickable}
                              @device-picked=${(e: CustomEvent<{ id: string }>) => d.setDevice('camera', e.detail.id)}
                          ></aim-audio-level-row>`
                        : nothing}
                </div>
                ${canSwitch
                    ? html`<button class="wide" data-action="switch-camera" @click=${() => d.setDevice('camera', nextCamera(camera.devices, camera.id))}>
                          ${icon('switchCamera', 18)} ${t('Switch camera')}
                      </button>`
                    : nothing}
                ${android ? this.#route() : nothing}
            </div>
        </section>`;
    }

    /**
     * Where the Android app sends the sound: each route the shell offers
     * (the earpiece, the speaker, a wired or a Bluetooth headset); an older
     * shell's two, the earpiece or the loudspeaker, a headset when the
     * system has one.
     */
    #route() {
        const native = nativeCalls(this.store);
        const routes = native.routes;
        if (routes.length) {
            const glyph = { earpiece: 'call', speaker: 'volumeUp', wired: 'headphones', bluetooth: 'bluetooth' } as const;
            return html`<div class="choice">
                <span>${t('Sound output')}</span>
                <div class="seg" role="group" aria-label=${t('Sound output')}>
                    ${routes.map(
                        (r) => html`<button data-route=${r} aria-pressed=${this.route === r ? 'true' : 'false'} @click=${() => native.setRoute(r)}>
                            ${icon(glyph[r as keyof typeof glyph] ?? 'volumeUp', 16)} ${r === 'earpiece' ? t('Phone') : routeLabel(r)}
                        </button>`,
                    )}
                </div>
            </div>`;
        }
        const headset = this.route === 'bluetooth' || this.route === 'wired';
        return html`<div class="choice">
            <span>${t('Sound output')}</span>
            <div class="seg" role="group" aria-label=${t('Sound output')}>
                <button data-route="earpiece" aria-pressed=${this.route === 'earpiece' || headset ? 'true' : 'false'} @click=${() => native.setSpeaker(false)}>
                    ${icon('call', 16)} ${headset ? routeLabel(this.route) : t('Phone')}
                </button>
                <button data-route="speaker" aria-pressed=${this.route === 'speaker' ? 'true' : 'false'} @click=${() => native.setSpeaker(true)}>
                    ${icon('volumeUp', 16)} ${t('Speaker')}
                </button>
            </div>
        </div>`;
    }

    /** The debug overlay: what the engine reports, and what it does not. */
    #statsPanel(c: Call) {
        const view = debugRows({ call: c, engine: this.engine, stats: this.stats, media: this.media, row: this.row });
        return html`<section class="panel panel--stats" role="dialog" aria-label=${t('Call statistics')}>
            ${this.#panelHead(t('Call statistics'))}
            <div class="content">
                <dl class="stats">${view.rows.map((r) => html`<dt>${r.label}</dt><dd>${r.value}</dd>`)}</dl>
                ${view.missing ? html`<p class="note">${view.missing}</p>` : nothing}
                <button
                    class="wide copy"
                    data-action="copy-stats"
                    @click=${async () => {
                        this.copied = await copyText(debugText(view));
                    }}
                >
                    ${icon(this.copied ? 'check' : 'contentCopy', 16)} ${this.copied ? t('Copied') : t('Copy')}
                </button>
            </div>
        </section>`;
    }

    /**
     * The security code, explained: what seeing the same seven emoji means,
     * with their names to read aloud, and how the peer's fingerprint reached
     * us (sealed with OMEMO or not).
     */
    #keysPanel(c: Call) {
        const verdict =
            c.encryption !== 'omemo'
                ? nothing
                : c.trust === 'trusted'
                  ? html`<div class="verdict">${icon('lock', 14)} ${t('Verified with a trusted OMEMO key')}</div>`
                  : c.trust === 'undecided'
                    ? html`<div class="verdict verdict--unverified">${icon('lock', 14)} ${t('Encrypted; the OMEMO key is not verified yet')}</div>`
                    : html`<div class="verdict verdict--untrusted">${icon('lock', 14)} ${t('Encrypted; the OMEMO key is {trust}', { trust: c.trust || t('of unknown trust') })}</div>`;
        return html`<section class="panel panel--keys" role="dialog" aria-label=${t('Security emoji')}>
            ${this.#panelHead(t('Security emoji'))}
            <div class="content">
                <div class="sas" role="img" aria-label=${t('Security emoji: {names}', { names: c.sas.map((e) => e.name).join(', ') })}>
                    ${c.sas.map((e) => html`<span>${e.emoji}<small>${e.name}</small></span>`)}
                </div>
                <p>${t('If you both see the same seven emoji, this call is end-to-end encrypted between your two devices.')}</p>
                <div class="compare">${t('Compare these with {peer}. If they differ, someone is between you.', { peer: shortJid(c.peer) })}</div>
                ${verdict}
            </div>
        </section>`;
    }
}

function streamVideo(s: MediaStream | null): boolean {
    return (s?.getVideoTracks?.().length ?? 0) > 0;
}

/** Whether the peer sends a picture to show: on the page's stream, or the native engine's frame stream. */
export function remoteVideo(c: Pick<Call, 'video' | 'remoteStream'> & Partial<Pick<Call, 'remoteVideoName'>>): boolean {
    return c.video && (streamVideo(c.remoteStream) || !!c.remoteVideoName);
}

/** Whether our own camera is on, for the self-view. */
export function selfView(c: Pick<Call, 'video' | 'localStream' | 'cameraOff'> & Partial<Pick<Call, 'selfVideoName'>>): boolean {
    return c.video && (!!c.localStream || !!c.selfVideoName) && !c.cameraOff;
}

/** How far two fingers must close (or open) on the stage before the fit changes. */
const PINCH_IN = 0.8;
const PINCH_OUT = 1.25;

/** The distance between the two fingers on the stage. */
function spreadOf(fingers: Map<number, { x: number; y: number }>): number {
    const [a, b] = [...fingers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
}

/** The corner of a w×h box nearest to a point in it. */
export function nearestCorner(x: number, y: number, w: number, h: number): 'br' | 'bl' | 'tr' | 'tl' {
    return `${y < h / 2 ? 't' : 'b'}${x < w / 2 ? 'l' : 'r'}` as 'br' | 'bl' | 'tr' | 'tl';
}

/** The camera after the one in use, round again; the first when the default is in use. */
export function nextCamera(devices: Array<{ id: string }>, current: string): string {
    if (!devices.length) return '';
    const i = devices.findIndex((d) => d.id === current);
    return devices[(i + 1) % devices.length]!.id;
}

function routeLabel(route: AudioRoute): string {
    return route === 'bluetooth' ? t('Bluetooth') : route === 'wired' ? t('Headset') : t('Speaker');
}

/**
 * The status line in `CallWindow.qml`'s words. JS has one `ringing` for both
 * directions, which the Qt model splits into `ringing` and `incoming`; the
 * direction tells them apart here. A connected call also shows its clock.
 */
export function callWindowStatus(c: Pick<Call, 'state' | 'direction' | 'startedAt'>, now = Date.now()): string {
    if (c.state === 'active' && c.startedAt) return t('Connected · {time}', { time: duration(now - c.startedAt) });
    // The strip's words otherwise; a failure's reason is the window's red line, not this one.
    return stripStatus({ ...c, endedReason: '' });
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-view': AimCallView;
    }
}
