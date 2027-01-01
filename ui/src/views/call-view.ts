import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { AppState, Store } from '../state/store.js';
import { type Call, callAlerting, callElapsed, callOver, ringingAtUs, unsealedWords } from '../state/calls.js';
import { callDevices, nextCamera, selfMirror, type DevicesState } from '../state/call-devices.js';
import { nativeCalls, type AudioRoute } from '../state/native-calls.js';
import { mapStats, qualityBars, type CallStats, type StatsEntry, type StatsSample } from '../state/call-stats.js';
import { copyText } from '../state/clipboard.js';
import { sameChat, type MediaEngine } from '../protocol/model.js';
import type { CallRow, MediaStatus } from '../protocol/generated/api.js';
import { t, tn } from '../i18n/index.js';
import { duration } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icon.js';
import { adoptVideo, callSinks, parkVideo } from './call-media.js';
import { ownPicture, peerScreenVideo } from '../state/call-video.js';
import './call-tile.js';
import { callButtonStyles, discsAlone } from './call-buttons.js';
import { failureText, outcomeText, stripStatus } from './call-dock.js';
import { debugRows, debugText } from './call-debug.js';
import './audio-level-row.js';
import './avatar.js';
import { NO_HINT, strangerHint, type StrangerHint } from '../state/stranger-name.js';
import { addressStyles, strangerGlyph } from './address-tag.js';
import { gatewayChats } from '../state/gateway-chat.js';
import { callGateway, networkName } from '../state/network-badge.js';
import type { CallWindowMode } from '../state/call-window.js';
import { onSecond, tickNow } from '../state/second-tick.js';
import { personNameOf } from '../state/person-name.js';

/**
 * The call itself: one screen in the sheet frame every dialog has
 * (`aim-sheet`, bare: the minimize button floats in the corner), laid out
 * as Signal's desktop call window (with no video, the avatar as Telegram
 * shows it) and drawn in our theme:
 *
 *  - the peer's video fills the screen; without it, their avatar large in
 *    the middle over a blurred wash of the same picture, darkened in Night
 *    and lightened in Day;
 *  - a peer that shares its screen beside its camera (`Call.peerScreenMid`)
 *    has the screen fill the stage and the camera small in the corner across
 *    from ours; a tap on the small one swaps them, and when either ends the
 *    other has the stage;
 *  - our camera, while it is on, is a small rounded tile in a corner, which
 *    a drag moves to another corner (a front camera's mirrored, as people expect to see
 *    themselves);
 *  - a band along the top, the same two lines in every phase: the name, and under it one
 *    status line -- "Incoming call", "Calling…", "Ringing…",
 *    "Connecting…", once connected the clock in tabular figures, then
 *    "Call ended · 1:05", "Declined", "No answer", "Missed call" or the
 *    failure -- with the connection's quality as bars beside the clock
 *    and the call's security code under it -- tacky's eight emoji (the
 *    older seven, marked weaker, with a peer without the SAS commitment),
 *    from both DTLS fingerprints, the same other tacky apps show -- which a
 *    tap explains with the OMEMO verdict;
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
        addressStyles,
        callButtonStyles,
        css`
            :host {
                position: relative;
                display: block;
                flex: 1 1 auto;
                min-height: 0;
                overflow: hidden;
                /* The stage's own ink: the theme's while it shows a picture
                   of ours, white over video (set on .stage--video). */
                --call-ink: var(--text-primary);
                --call-ink-dim: var(--text-dim);
                --call-disc: color-mix(in srgb, var(--text-primary) 12%, transparent);
                --call-disc-hover: color-mix(in srgb, var(--text-primary) 20%, transparent);
                /* What a pressed disc's glyph is drawn in: the ground under the ink. */
                --call-ground: var(--background);
            }

            .stage {
                position: absolute;
                inset: 0;
                overflow: hidden;
                /* Its height decides what fits (the low screen's rules, at the end). */
                container-type: size;
                color: var(--call-ink);
                background: var(--background);
            }

            .stage--video {
                --call-ink: #fff;
                --call-ink-dim: rgb(255 255 255 / 78%);
                --call-disc: rgb(255 255 255 / 18%);
                --call-disc-hover: rgb(255 255 255 / 28%);
                --call-ground: #000;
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

            /* The peer's whole picture by default (Signal's way): bars
               beside it filled with a blurred, darkened copy of the same
               picture (.blur), so nothing of a portrait camera in a
               landscape window, or the other way round, is cut. A pinch
               apart or a double tap fills the stage instead. */
            .remote {
                position: absolute;
                inset: 0;
                display: block;
                width: 100%;
                height: 100%;
                object-fit: contain;
            }

            .blur {
                position: absolute;
                inset: -8%;
                width: 116%;
                height: 116%;
                display: block;
                filter: blur(28px) brightness(0.55) saturate(1.2);
                pointer-events: none;
            }

            .blur[hidden] {
                display: none;
            }

            /* Our camera at its own shape (--self-aspect, from the frames),
               4:3 until the first frame says otherwise. */
            .self {
                position: absolute;
                width: clamp(96px, 22%, 220px);
                aspect-ratio: var(--self-aspect, 4 / 3);
                max-height: 42%;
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
            }

            /* A front camera's self-view as a mirror, as CallWindow.qml's
               Scale { xScale: -1 }; a back camera's as it is (#274). */
            .self.mirror {
                transform: scaleX(-1);
            }

            .self.dragging {
                transition: none;
                cursor: grabbing;
            }

            /* Clear of the row of buttons, whatever number of lines it takes (--controls-h, #measureControls). */
            .stage[data-corner='br'] .self {
                right: 16px;
                bottom: var(--controls-h, 144px);
            }

            .stage[data-corner='bl'] .self {
                left: 16px;
                bottom: var(--controls-h, 144px);
            }

            .stage[data-corner='tr'] .self {
                right: 16px;
                top: 96px;
            }

            .stage[data-corner='tl'] .self {
                left: 16px;
                top: 96px;
            }

            /* The controls faded: the tile follows them down (or up). */
            .stage.idle[data-corner='br'] .self,
            .stage.idle[data-corner='bl'] .self {
                bottom: 16px;
            }

            .stage.idle[data-corner='tr'] .self,
            .stage.idle[data-corner='tl'] .self {
                top: 16px;
            }

            /* Pinched apart (or double-tapped): the stage filled, the edges cut. */
            .stage.fit-cover .remote {
                object-fit: cover;
            }

            /* The peer shares its screen: all of it, always, on a plain dark
               ground (no blurred copy of a page of text). */
            .stage.peer-screen .remote {
                object-fit: contain;
            }

            /* Our screen in the self-view: as it is, not a mirror, and whole. */
            .self.screen {
                transform: none;
                object-fit: contain;
            }

            /* The peer's screen on a line of its own (a group call's tile,
               only its picture): the stage's, as .remote. */
            .shared {
                position: absolute;
                inset: 0;
            }

            /* The other of the peer's two pictures, its screen and its
               camera: at its own shape, in the corner across from ours, so
               neither is over the other however ours is dragged. */
            .stage .small {
                inset: auto;
                width: clamp(96px, 22%, 220px);
                height: auto;
                max-height: 42%;
                object-fit: contain;
                border-radius: var(--radius-card, 12px);
                background: #222;
                box-shadow: 0 6px 24px rgb(0 0 0 / 35%);
                border: 1px solid rgb(255 255 255 / 22%);
                cursor: pointer;
                z-index: 2;
                transition:
                    top 0.2s ease,
                    bottom 0.2s ease;
            }

            .stage .shared.small {
                aspect-ratio: 16 / 9;
            }

            .stage[data-corner$='r'] .small {
                left: 16px;
            }

            .stage[data-corner$='l'] .small {
                right: 16px;
            }

            .stage[data-corner^='b'] .small {
                bottom: var(--controls-h, 144px);
            }

            .stage[data-corner^='t'] .small {
                top: 96px;
            }

            .stage.idle[data-corner^='b'] .small {
                bottom: 16px;
            }

            .stage.idle[data-corner^='t'] .small {
                top: 16px;
            }

            /* Flip the camera: a small disc on the self-view's inner corner. */
            .flip {
                position: absolute;
                z-index: 3;
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                border-radius: 50%;
                color: #fff;
                background: rgb(0 0 0 / 45%);
                transition:
                    top 0.2s ease,
                    bottom 0.2s ease,
                    opacity 0.3s ease;
            }

            .flip:hover,
            .flip:focus-visible {
                background: rgb(0 0 0 / 60%);
            }

            .stage[data-corner='br'] .flip {
                right: 20px;
                bottom: calc(var(--controls-h, 144px) + 4px);
            }

            .stage[data-corner='bl'] .flip {
                left: 20px;
                bottom: calc(var(--controls-h, 144px) + 4px);
            }

            .stage[data-corner='tr'] .flip {
                right: 20px;
                top: 100px;
            }

            .stage[data-corner='tl'] .flip {
                left: 20px;
                top: 100px;
            }

            .stage.idle .flip {
                opacity: 0;
                pointer-events: none;
            }

            /* What holds the call up, over the stage: the peer's hold, the
               path coming back. Under the band and the row, which stay. */
            .hold {
                position: absolute;
                inset: 0;
                z-index: 2;
                display: grid;
                place-content: center;
                justify-items: center;
                gap: 12px;
                padding: 0 24px;
                text-align: center;
                color: #fff;
                font-size: var(--font-size-large);
                text-shadow: 0 1px 2px rgb(0 0 0 / 40%);
                background: rgb(0 0 0 / 55%);
                pointer-events: none;
            }

            .spin {
                width: 36px;
                height: 36px;
                border-radius: 50%;
                border: 3px solid rgb(255 255 255 / 30%);
                border-top-color: #fff;
                animation: spin 0.9s linear infinite;
            }

            @keyframes spin {
                to {
                    transform: rotate(360deg);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .spin {
                    animation: none;
                }
            }

            /* The peer's microphone off: a small badge by their name. */
            .who {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                max-width: 100%;
                min-width: 0;
            }

            .sharing {
                display: block;
                font-size: 0.875rem;
                opacity: 0.85;
            }

            .peer-muted {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 26px;
                height: 26px;
                border-radius: 50%;
                color: var(--call-ground);
                background: var(--call-ink);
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
                /* As wide as the stage and over the sheet's Minimize in its corner: a press goes through where the band draws nothing. */
                pointer-events: none;
            }

            .band > * {
                pointer-events: auto;
            }

            /* Under the call window's own buttons, so a long name does not run beneath them (issue #249). */
            .wintools + .band {
                padding-top: 64px;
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

            /* The settings panel at the side (desktop): the picture, the band
               and the row keep to the part of the stage it leaves. */
            @media (min-width: 601px) {
                .stage.panel-side .center,
                .stage.panel-side .band,
                .stage.panel-side .controls {
                    right: min(372px, 50%);
                }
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

            .peer {
                display: block;
                max-width: 100%;
                font-size: 26px;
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

            /* The clock: the status line's place and size in every phase
               ("Incoming call", "Calling…", "0:42", "Call ended"), so the
               band never changes shape; tabular figures so it does not shimmer. */
            .timer {
                color: var(--call-ink-dim);
                font-size: var(--font-size-large);
                font-variant-numeric: tabular-nums;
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
                color: var(--text-primary);
                background: color-mix(in srgb, var(--surface) 80%, transparent);
                text-shadow: none;
            }

            .why--failed {
                color: var(--negative);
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

            /* The call's own window (call-window-view.ts): pin, full screen
               and the tile, in the top corner the sheet's minimize had. */
            .wintools {
                position: absolute;
                top: 16px;
                right: 16px;
                z-index: 4;
                display: flex;
                gap: 8px;
                transition: opacity 0.3s ease;
            }

            .idle .wintools {
                opacity: 0;
                pointer-events: none;
            }

            .wintools button {
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                border-radius: 50%;
                color: var(--call-ink);
                background: var(--call-disc);
            }

            .wintools button:hover,
            .wintools button:focus-visible,
            .wintools button[aria-pressed='true'] {
                background: var(--call-disc-hover);
            }

            .wintools button[aria-pressed='true'] {
                color: var(--call-ground);
                background: var(--call-ink);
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
                max-height: calc(100% - 24px);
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

            /* Three or four routes: each its glyph over its word, sharing
               the row however narrow (a phone's 360 px, ru's words). */
            .seg--many button {
                flex: 1 1 0;
                min-width: 0;
                flex-direction: column;
                gap: 2px;
                padding: 6px 4px;
                font-size: var(--font-size-small);
                line-height: 1.2;
                text-align: center;
                overflow-wrap: anywhere;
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
                    font-size: 24px;
                }

                .controls {
                    gap: 12px;
                    padding-bottom: max(20px, env(safe-area-inset-bottom));
                }

                .controls .cbtn {
                    width: 68px;
                    font-size: 11px;
                }

                .self {
                    width: 30%;
                    aspect-ratio: var(--self-aspect, 3 / 4);
                }

                .stage .small {
                    width: 30%;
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
                    max-height: calc(100% - 24px);
                    border-radius: var(--radius-sheet);
                }
            }

            /* A low screen, a phone on its side or a small window (issue
               #341): the band and the row take less, the face what is left
               between them. */
            @container (max-height: 420px) {
                ${discsAlone}

                .band {
                    gap: 0;
                    padding: 8px 64px;
                }

                .wintools + .band {
                    padding-top: 60px;
                }

                .peer {
                    font-size: 20px;
                }

                .statusline {
                    min-height: 24px;
                }

                .keys {
                    margin-top: 0;
                    font-size: 16px;
                }

                .controls {
                    gap: 12px;
                    padding: 10px 16px;
                }

                .center {
                    inset: 84px 0 76px;
                    padding: 0;
                }

                .ring aim-avatar {
                    --size: 96px;
                }

                .stage[data-corner^='t'] .self,
                .stage[data-corner^='t'] .small {
                    top: 64px;
                }

                .stage[data-corner^='t'] .flip {
                    top: 68px;
                }

                .stage.idle[data-corner^='t'] .self,
                .stage.idle[data-corner^='t'] .small {
                    top: 16px;
                }

                .panel {
                    max-height: calc(100% - 16px);
                }
            }

            @container (max-height: 320px) {
                .center {
                    top: 96px;
                }

                .ring aim-avatar {
                    --size: 64px;
                }
            }

            @container (max-height: 260px) {
                .ring aim-avatar {
                    --size: 48px;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property() sid = '';
    /**
     * In the call's own window (call-window-view.ts): its mode, for the
     * pin, full screen and tile buttons, which say `window-tool` with the
     * tool's name; null in the sheet.
     */
    @property({ attribute: false }) windowTools: CallWindowMode | null = null;

    @state() private call: Call | null = null;
    /** The peer's `callable` as the list has it now; "Call again" hangs on it. */
    @state() private callable = false;
    /** More than one account: the call says which it is for, as the Qt dialog does. */
    @state() private several = false;
    /** The peer's name as the chat list has it; '' to fall back on the JID. */
    @state() private peerName = '';
    /** The caller's address, when their name is their own choice and nobody vouched for it (state/stranger-name.ts). */
    @state() private peerHint: StrangerHint = NO_HINT;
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
    /** The peer's picture whole inside the stage (the default) or filling it, its edges cut. */
    @state() private fit: 'cover' | 'contain' = 'contain';
    /** Our camera's shape, width over height, from its frames; 0 until known. */
    @state() private selfAspect = 0;
    @state() private stats: CallStats | null = null;
    @state() private media: MediaStatus | null = null;
    @state() private row: Partial<CallRow> | null = null;
    @state() private copied = false;

    @query('.sinks') private sinks?: HTMLElement;
    @query('canvas.blur') private blurCanvas?: HTMLCanvasElement;

    #unsubscribe: Array<() => void> = [];
    #timer: (() => void) | undefined;
    #statsTimer: ReturnType<typeof setInterval> | undefined;
    #idleTimer: ReturnType<typeof setTimeout> | undefined;
    #blurTimer: ReturnType<typeof setInterval> | undefined;
    /** The element the peer's picture is on right now (a video, or the native engine's canvas); null with none. */
    #remoteSource: HTMLVideoElement | HTMLCanvasElement | null = null;
    /** The self-view video whose size changes this view listens to. */
    #watched: HTMLVideoElement | null = null;
    #redraw = () => this.requestUpdate();

    #unwatch() {
        this.#watched?.removeEventListener('loadedmetadata', this.#redraw);
        this.#watched?.removeEventListener('resize', this.#redraw);
        this.#watched = null;
    }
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
            // A gateway's SAS names its network once the peer's domain said what it is.
            gatewayChats(this.store).subscribe(() => this.requestUpdate()),
        ];
        // The names a browser gives its devices arrive with the first grant,
        // which is usually the call this view was opened on.
        void d.refresh();
        // The calls' one clock (state/second-tick.ts): this window and the dock's strip say the same time.
        this.#timer = onSecond(() => this.tick++);
        this.#statsTimer = setInterval(() => void this.#pollStats(), AimCallView.STATS_MS);
        this.addEventListener('pointermove', this.#poke);
        this.addEventListener('pointerdown', this.#poke);
        this.addEventListener('keydown', this.#poke);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#controlsSeen?.disconnect();
        this.#controlsEl = null;
        for (const u of this.#unsubscribe) u();
        this.#unsubscribe = [];
        this.#timer?.();
        this.#timer = undefined;
        clearInterval(this.#statsTimer);
        clearTimeout(this.#idleTimer);
        this.#idleTimer = undefined;
        clearInterval(this.#blurTimer);
        this.#blurTimer = undefined;
        this.#remoteSource = null;
        this.#unwatch();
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
        this.#measureControls();
    }

    #controlsEl: HTMLElement | null = null;
    #controlsSeen: ResizeObserver | null = null;

    /** The buttons' height for our picture to stand over (`--controls-h`): on a phone they take two lines. */
    #measureControls() {
        const el = this.renderRoot.querySelector<HTMLElement>('.controls');
        if (el === this.#controlsEl || typeof ResizeObserver === 'undefined') return;
        this.#controlsSeen?.disconnect();
        this.#controlsEl = el;
        // On the host: the stage's own style is written anew with each new shape of our picture, and the measure would go with it.
        this.#controlsSeen = el ? new ResizeObserver(() => this.style.setProperty('--controls-h', `${el.offsetHeight}px`)) : null;
        if (el) this.#controlsSeen?.observe(el);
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
        const nativeSelf = !!ownPicture(c).name && !ownPicture(c).stream;
        s.remote.hidden = !remoteVideo(c) || nativeRemote;
        s.remoteNative.canvas.hidden = !remoteVideo(c) || !nativeRemote;
        s.self.hidden = !selfView(c) || nativeSelf;
        s.selfNative.canvas.hidden = !selfView(c) || !nativeSelf;
        const own = ownPicture(c);
        s.self.classList.toggle('screen', own.screen);
        s.selfNative.canvas.classList.toggle('screen', own.screen);
        // A screen shared anew is the large one again.
        if (!peerScreenVideo(c)) s.cameraFirst = false;
        // Beside the peer's screen, unless swapped: the camera is the small one.
        const small = twoPictures(c) && !s.cameraFirst;
        for (const el of [s.remote, s.remoteNative.canvas]) {
            el.classList.toggle('small', small);
            this.#swapButton(el, small ? this.peerName || c.peer : '');
        }
        const mirror = selfMirror({ localStream: c.localStream, screen: own.screen }, this.devices.camera);
        s.self.classList.toggle('mirror', mirror);
        s.selfNative.canvas.classList.toggle('mirror', mirror);
        // Our camera's real shape, for the tile: the video's frame size, or
        // the canvas the native frames are drawn at (a size change of the
        // video redraws at once; the canvas's is read on the clock's tick).
        if (this.#watched !== s.self) {
            this.#unwatch();
            this.#watched = s.self;
            s.self.addEventListener('loadedmetadata', this.#redraw);
            s.self.addEventListener('resize', this.#redraw);
        }
        const self = s.self.hidden ? s.selfNative.canvas : s.self;
        const w = self instanceof HTMLVideoElement ? self.videoWidth : self.width;
        const h = self instanceof HTMLVideoElement ? self.videoHeight : self.height;
        const aspect = !self.hidden && w > 0 && h > 0 ? w / h : 0;
        if (Math.abs(aspect - this.selfAspect) > 0.01) this.selfAspect = aspect;
        this.#remoteSource = !s.remote.hidden ? s.remote : !s.remoteNative.canvas.hidden ? s.remoteNative.canvas : null;
        this.#blurCheck();
    }

    /** The small one of the peer's two pictures is a button that makes it the large one; `label` '' takes that off. */
    #swapButton(el: HTMLElement, label: string) {
        if (!label) {
            for (const a of ['role', 'tabindex', 'aria-label', 'title']) el.removeAttribute(a);
            return;
        }
        el.setAttribute('role', 'button');
        el.tabIndex = 0;
        el.setAttribute('aria-label', label);
        el.title = label;
    }

    /** The peer's screen and its camera change places. */
    #swap() {
        const c = this.call;
        if (!c || !twoPictures(c)) return;
        const s = callSinks(c.key);
        s.cameraFirst = !s.cameraFirst;
        this.requestUpdate();
    }

    #swapKey = (e: KeyboardEvent) => {
        if ((e.key !== 'Enter' && e.key !== ' ') || !smallOf(e)) return;
        e.preventDefault();
        this.#swap();
    };

    /**
     * The blurred copy behind a picture shown whole: the peer's picture,
     * drawn small a few times a second onto a canvas the CSS blurs and
     * darkens, so the bars beside a portrait camera are the same scene and
     * not black. Drawn from whichever element has the picture, which is
     * why it is a canvas and not a second video (the native engine has no
     * stream to give one).
     */
    #blurCheck() {
        const want = !!this.#remoteSource && this.fit === 'contain' && !this.call?.peerScreen && !this.#screenFront();
        if (want && this.#blurTimer === undefined) {
            this.#drawBlur();
            this.#blurTimer = setInterval(() => this.#drawBlur(), BLUR_MS);
        } else if (!want && this.#blurTimer !== undefined) {
            clearInterval(this.#blurTimer);
            this.#blurTimer = undefined;
        }
    }

    /** The peer's screen beside its camera is the large picture, or its only one. */
    #screenFront(): boolean {
        const c = this.call;
        return !!c && peerScreenVideo(c) && !(twoPictures(c) && callSinks(c.key).cameraFirst);
    }

    #drawBlur() {
        const from = this.#remoteSource;
        const to = this.blurCanvas;
        if (!from || !to) return;
        const w = from instanceof HTMLVideoElement ? from.videoWidth : from.width;
        const h = from instanceof HTMLVideoElement ? from.videoHeight : from.height;
        if (!w || !h) return;
        const g = to.getContext('2d');
        if (!g) return;
        try {
            g.drawImage(from, 0, 0, to.width, to.height);
        } catch {
            // A frame not ready yet, or a source the canvas may not read.
        }
    }

    // -- the controls fading over video ---------------------------------

    /** Whether the band and the row may fade: a connected call showing video, no panel open. */
    #canIdle(): boolean {
        const c = this.call;
        return !!c && c.state === 'active' && !c.reconnecting && !c.peerHeld && !this.panel && (remoteVideo(c) || peerScreenVideo(c) || selfView(c));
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
        if (!c || callOver(c)) return;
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
        const el = smallOf(e) ?? e.composedPath()[0];
        if (!(el instanceof HTMLElement)) return;
        if (!el.classList.contains('self') && !el.classList.contains('small')) {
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
        // The peer's small picture pressed and not moved: the two change places.
        const small = d.el.classList.contains('small');
        if (small && e.type === 'pointerup' && Math.hypot(e.clientX - d.x, e.clientY - d.y) < TAP_SLOP) {
            this.#swap();
            return;
        }
        const box = this.getBoundingClientRect();
        const tile = d.el.getBoundingClientRect();
        // Where the tile's middle was let go, moved by the drag.
        const cx = tile.left + tile.width / 2 + (e.clientX - d.x) - box.left;
        const cy = tile.top + tile.height / 2 + (e.clientY - d.y) - box.top;
        // The peer's sits across from ours: dragged, it takes its corner and ours the other.
        this.corner = nearestCorner(small ? box.width - cx : cx, cy, box.width, box.height);
    };

    // -- drawing ----------------------------------------------------------

    override render() {
        const c = this.call;
        if (!c) return nothing;
        const terminal = callOver(c);
        const ringingIn = ringingAtUs(c);
        const screen = peerScreenVideo(c);
        const screenFront = this.#screenFront();
        const remote = remoteVideo(c) || screen;
        const video = remote || selfView(c);
        const emoji = c.state === 'active' && sasShown(c, callGateway(this.store, c.acc, c.peer));
        const name = this.peerName || c.peer;
        const why = c.state === 'failed' ? failureText(c.endedReason, !!c.startedAt) : emoji && c.warning === unsealedWords() ? unsealedWords(true, c.sasWeak ? name : '') : c.warning;
        const pulse = callAlerting(c);
        const side = (this.panel === 'settings' || this.panel === 'stats') && !terminal;
        const veil = c.state === 'active' ? (c.peerHeld ? 'held' : c.reconnecting ? 'reconnecting' : '') : '';
        const peerScreen = (remoteVideo(c) && !screen && c.peerScreen) || screenFront;
        return html`<div
            data-testid="call"
            class="stage ${video ? 'stage--video' : ''} ${this.idle ? 'idle' : ''} ${this.fit === 'cover' ? 'fit-cover' : ''} ${peerScreen ? 'peer-screen' : ''} ${side ? 'panel-side' : ''}"
            data-corner=${this.corner}
            style=${this.selfAspect ? `--self-aspect: ${this.selfAspect.toFixed(3)}` : ''}
            @click=${(e: Event) => this.#stageClick(e)}
        >
            <canvas class="blur" width="48" height="27" aria-hidden="true" ?hidden=${!remote || this.fit === 'cover' || peerScreen}></canvas>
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
                @keydown=${this.#swapKey}
            >
                ${screen ? this.#shared(c, !screenFront, name) : nothing}
            </div>
            ${this.#flip(c)}
            ${veil === 'held'
                ? html`<div class="hold" data-veil="held" role="status">${icon('pause', 36)}<span>${t('{name} put the call on hold', { name })}</span></div>`
                : veil === 'reconnecting'
                  ? html`<div class="hold" data-veil="reconnecting" role="status"><span class="spin" aria-hidden="true"></span><span>${t('Reconnecting…')}</span></div>`
                  : nothing}
            ${terminal || ringingIn
                ? nothing
                : html`<button
                      class="corner"
                      data-action="settings"
                      title=${t('Call settings')}
                      aria-label=${t('Call settings')}
                      aria-pressed=${side ? 'true' : 'false'}
                      @click=${() => this.#toggle(this.panel === 'stats' ? 'stats' : 'settings')}
                  >
                      ${icon('settings', 20)}
                  </button>`}
            ${this.windowTools ? this.#windowTools(this.windowTools) : nothing}
            <div class="band">
                <span class="who"
                    >${strangerGlyph(this.peerHint)}<span class="peer" title=${c.peer}>${name}</span
                    >${c.state === 'active' && c.peerMuted
                        ? html`<span class="peer-muted" data-peer="muted" role="img" aria-label=${t('{name} muted their microphone', { name })} title=${t('{name} muted their microphone', { name })}
                              >${icon('micOff', 16)}</span
                          >`
                        : nothing}</span
                >
                ${(peerScreen || screen) && c.state === 'active' ? html`<span class="sharing" data-peer="screen">${t('Sharing their screen')}</span>` : nothing}
                ${this.peerHint.address
                    ? html`<bdi class="peer-address" dir=${this.peerHint.address.includes('@') ? 'ltr' : 'auto'}>${this.peerHint.address}</bdi>`
                    : nothing}
                ${this.several ? html`<span class="to">${t('to {account}', { account: c.acc })}</span>` : nothing}
                <div class="statusline">${this.#status(c)}</div>
                ${emoji ? this.#keys(c) : nothing}
                ${why
                    ? html`<div class="why ${c.state === 'failed' ? 'why--failed' : ''}" title=${c.state === 'failed' && why !== c.endedReason ? c.endedReason : nothing}>${why}</div>`
                    : nothing}
            </div>
            <div class="controls">${this.#buttons(c, terminal, ringingIn)}</div>
            ${this.panel === 'settings' && !terminal ? this.#settings(c) : nothing}
            ${this.panel === 'stats' && !terminal ? this.#statsPanel(c) : nothing}
            ${this.panel === 'keys' && !terminal && sasShown(c, callGateway(this.store, c.acc, c.peer)) ? this.#keysPanel(c) : nothing}
        </div>`;
    }

    /** The peer's screen beside its camera: a group call's tile, only its picture. */
    #shared(c: Call, small: boolean, name: string) {
        const label = t("{name}'s screen", { name });
        return html`<aim-call-tile
            class="shared ${small ? 'small' : ''}"
            bare
            video
            .stream=${c.peerScreenName ?? ''}
            .media=${c.peerScreenStream ?? null}
            role=${small ? 'button' : 'img'}
            tabindex=${small ? '0' : nothing}
            aria-label=${label}
            title=${small ? label : nothing}
        ></aim-call-tile>`;
    }

    /** The call window's own buttons: on top, full screen, and the floating tile. */
    #windowTools(mode: CallWindowMode) {
        const tool = (name: string, glyph: IconName, label: string, pressed?: boolean) =>
            html`<button
                data-tool=${name}
                title=${label}
                aria-label=${label}
                aria-pressed=${pressed === undefined ? nothing : pressed ? 'true' : 'false'}
                @click=${() => this.dispatchEvent(new CustomEvent('window-tool', { detail: { tool: name }, bubbles: true, composed: true }))}
            >
                ${icon(glyph, 20)}
            </button>`;
        return html`<div class="wintools">
            ${mode.fullscreen || mode.canPlace === false ? nothing : tool('pin', 'pushPin', t('Keep on top'), mode.pinned)}
            ${tool('fullscreen', mode.fullscreen ? 'fullscreenExit' : 'fullscreen', mode.fullscreen ? t('Exit full screen') : t('Full screen'))}
            ${tool('mini', 'windowMinimize', t('Minimize to a floating tile'))}
        </div>`;
    }

    /** A double tap or click on the peer's picture: the other fit, for a mouse or one finger. */
    #fitToggle(e: Event) {
        const el = e.composedPath()[0];
        if (smallOf(e) || (el instanceof HTMLElement && el.classList.contains('self'))) return;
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
        // Reconnecting keeps the clock: the veil over the stage says why it is still.
        const elapsed = callElapsed(c, tickNow());
        if (elapsed !== null) {
            const bars = qualityBars(this.stats);
            const word = bars === 3 ? t('good') : bars === 2 ? t('fair') : t('poor');
            return html`<span class="timer" role="timer">${duration(elapsed)}</span>
                ${bars
                    ? html`<span class="bars" data-level=${bars} role="img" aria-label=${t('Connection quality: {quality}', { quality: word })} title=${t('Connection quality: {quality}', { quality: word })}
                          ><span></span><span></span><span></span
                      ></span>`
                    : nothing}`;
        }
        if (c.state === 'ended' && c.startedAt && c.endedAt > c.startedAt && !outcomeText(c.outcome ?? '')) {
            return html`<span class="status" role="status">${t('Call ended · {time}', { time: duration(c.endedAt - c.startedAt) })}</span>`;
        }
        if (c.state === 'failed') return html`<span class="status status--failed" role="status">${t('Call failed')}</span>`;
        return html`<span class="status" role="status">${callWindowStatus(c, tickNow())}</span>`;
    }

    /** The call's security code, libtacky's eight emoji or the older seven (`<Security>`) or a gateway's (Telegram's four), which a tap explains. */
    #keys(c: Call) {
        return html`<button
            class="keys"
            data-action="keys"
            title=${t('Security emoji')}
            aria-label=${t('Security emoji: {names}', { names: sasWords(c) })}
            aria-pressed=${this.panel === 'keys' ? 'true' : 'false'}
            @click=${() => this.#toggle('keys')}
        >
            ${c.sas.map((e) => e.emoji).join('')}
        </button>`;
    }

    #read(s: AppState) {
        const c = s.calls[this.sid] ?? null;
        this.call = c;
        this.callable = c ? this.store.peerReach(c.acc, c.peer) !== 'no' : false;
        this.several = s.accounts.length > 1;
        this.engine = s.mediaEngine;
        const entry = c ? s.chats.find((x) => sameChat(x, c.acc, c.peer)) : undefined;
        // Named as the chat names them (personNameOf: the roster's, their own), the address only with no name (issue #250).
        this.peerName = c ? personNameOf(this.store, c.acc, c.peer) || entry?.name || c.peer : '';
        this.peerHint = c && entry?.name ? strangerHint(this.store, c.acc, entry) : NO_HINT;
        if (c && callOver(c)) this.panel = '';
    }

    /**
     * The round buttons along the bottom. A call ringing at us: Decline and
     * Answer, red on the left and green on the right as Android's own call
     * screen and its CallStyle notification have them (the Android app's
     * IncomingCallActivity draws this same row over the lock screen). One that is up or ringing out:
     * the camera on a video call, the microphone, the Android app's
     * speaker, the settings, Hang up. One that is over: Call again for a
     * peer who can take one, and Close.
     */
    #buttons(c: Call, terminal: boolean, ringingIn: boolean) {
        if (ringingIn) {
            return html`${this.#button('reject', 'callEnd', t('Decline'), 'negative', true)}
            ${this.#button('accept', 'call', t('Answer'), 'positive', true)}`;
        }
        if (terminal) {
            return html`${this.callable ? this.#button('again', 'call', t('Call again'), 'positive', true) : nothing}
            ${this.#button('dismiss', 'close', t('Close'), '', true)}`;
        }
        // Switches keep their label; aria-pressed and the solid disc say the state.
        // An audio call's camera is off: on, it adds video.
        const camOn = c.video && !c.cameraOff;
        return html`
            ${cameraButton(c) ? this.#button('camera', camOn ? 'videoCam' : 'videoCamOff', t('Camera'), '', true, camOn) : nothing}
            ${c.state === 'active' && c.canScreen ? this.#button('screen', 'screenShare', t('Share screen'), '', true, c.screen) : nothing}
            ${this.#button('mute', c.muted ? 'micOff' : 'mic', t('Mute'), '', true, c.muted)}
            ${nativeCalls(this.store).available ? this.#speaker() : nothing}
            ${this.#button('hangup', 'callEnd', t('Hang up'), 'negative', true)}
        `;
    }

    /**
     * Flip the camera, over the self-view while it shows and there is
     * another camera to flip to: a phone's front and back, a laptop's
     * built-in one and a webcam.
     */
    #flip(c: Call) {
        const { camera } = this.devices;
        if (!selfView(c) || camera.devices.length < 2 || callOver(c)) return nothing;
        return html`<button
            class="flip"
            data-action="flip-camera"
            title=${t('Switch camera')}
            aria-label=${t('Switch camera')}
            @click=${() => callDevices(this.store).setDevice('camera', nextCamera(camera.devices, camera.id))}
        >
            ${icon('switchCamera', 20)}
        </button>`;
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
        // The loudspeaker's glyph whatever the route: the solid disc says
        // it is on, and the earpiece is not "sound off".
        return html`<button
            class="cbtn"
            data-action="speaker"
            title=${label}
            aria-pressed=${on ? 'true' : 'false'}
            @click=${() => nativeCalls(this.store).setSpeaker(!on)}
        >
            <span class="disc">${icon('volumeUp', 24)}</span><span class="label">${label}</span>
        </button>`;
    }

    /** One round button; `pressed` makes it a switch (aria-pressed, the solid disc), its label fixed. */
    #button(action: string, glyph: IconName, label: string, tone: '' | 'positive' | 'negative', labelled = false, pressed?: boolean) {
        return html`<button
            class="cbtn ${tone ? `cbtn--${tone}` : ''}"
            data-action=${action}
            title=${label}
            aria-pressed=${pressed === undefined ? nothing : pressed ? 'true' : 'false'}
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
                <button class="wide" data-action="stats" @click=${() => this.#toggle('stats')}>${icon('activity', 18)} ${t('Call statistics')}</button>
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
                <div class="seg ${routes.length > 2 ? 'seg--many' : ''}" role="group" aria-label=${t('Sound output')}>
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
     * The security code, explained: what seeing the same eight emoji means,
     * with their names to read aloud, and how the peer's fingerprint reached
     * us (sealed with OMEMO or not), which stands first with the older
     * seven.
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
        // The older code: what the call says of itself stands first, the trusted key or that it is encrypted.
        const first = !c.sasWeak ? nothing : verdict !== nothing ? verdict : html`<div class="verdict">${icon('lock', 14)} ${t('The call is encrypted.')}</div>`;
        return html`<section class="panel panel--keys" role="dialog" aria-label=${t('Security emoji')}>
            ${this.#panelHead(t('Security emoji'))}
            <div class="content">
                ${first}
                <div class="sas" role="img" aria-label=${t('Security emoji: {names}', { names: sasWords(c) })}>
                    ${c.sas.map((e) => html`<span>${e.emoji}${e.name ? html`<small>${e.name}</small>` : nothing}</span>`)}
                </div>
                ${c.sasGateway
                    ? this.#gatewayWords(c)
                    : c.sasWeak
                      ? html`<div class="compare">${t('Compare these with {peer}: different emoji mean something is wrong.', { peer: this.peerName || c.peer })}</div>
                            <div class="verdict verdict--unverified" data-sas-weak>${t("An older, weaker code: their app does not support the newer one.")}</div>`
                      : html`<p>${t('If you both see the same emoji, the call is end-to-end encrypted.')}</p>
                            <div class="compare">${t('Compare these with {peer}. If they differ, someone is between you.', { peer: this.peerName || c.peer })}</div>`}
                ${first === nothing ? verdict : nothing}
            </div>
        </section>`;
    }

    /**
     * A gateway's SAS, explained (libtacky's "A gateway's SAS"): the
     * emoji the other person's app on that network shows for the call
     * (Telegram's four), as many as the gateway sent, with no names; the
     * person by name, a Telegram user's address being only a number.
     */
    #gatewayWords(c: Call) {
        const g = gatewayChats(this.store).want(c.acc, c.peer);
        const network = g ? networkName(g) : '';
        const n = c.sas.length;
        return html`<p>
                ${network
                    ? tn("Compare this emoji with the other person's {network} app.", "Compare these {n} emoji with the other person's {network} app.", n, { network })
                    : tn("Compare this emoji with the other person's app.", "Compare these {n} emoji with the other person's app.", n)}
            </p>
            <div class="compare">${t('If they differ, someone is between the gateway and {peer}.', { peer: this.peerName || c.peer })}</div>`;
    }
}

/**
 * Whether the call's security emoji are shown: a gateway's own (Telegram's
 * four), or ours on a call through no gateway. Ours on a gateway's call
 * cover only the leg to the gateway, which nobody on the other side can
 * compare: none until the gateway's come. `gateway` as
 * `callGateway` answers.
 */
export function sasShown(c: Pick<Call, 'sas' | 'sasGateway'>, gateway: string | null): boolean {
    return c.sas.length > 0 && (c.sasGateway || gateway === null);
}

/** The security emoji read aloud: their names, or the emoji themselves where they have none (a gateway's). */
function sasWords(c: Pick<Call, 'sas'>): string {
    return c.sas.map((e) => e.name || e.emoji).join(', ');
}

function streamVideo(s: MediaStream | null): boolean {
    return (s?.getVideoTracks?.().length ?? 0) > 0;
}

/** Whether the peer sends a picture to show: on the page's stream, or the native engine's frame stream. */
export function remoteVideo(c: Pick<Call, 'video' | 'remoteStream'> & Partial<Pick<Call, 'remoteVideoName' | 'peerCameraOff'>>): boolean {
    // The peer turned its camera off: its last frame would stay frozen, so the avatar comes back.
    return c.video && !c.peerCameraOff && (streamVideo(c.remoteStream) || !!c.remoteVideoName);
}

/** Whether our own camera is on, or our screen shared, for the self-view. */
export function selfView(c: Pick<Call, 'video' | 'localStream' | 'cameraOff'> & Partial<Pick<Call, 'selfVideoName' | 'screen' | 'beside' | 'screenStream' | 'selfScreenName'>>): boolean {
    if (c.screen && c.beside) {
        const own = ownPicture(c);
        return !!own.stream || !!own.name;
    }
    return c.video && (!!c.localStream || !!c.selfVideoName) && (!c.cameraOff || !!c.screen);
}

/** Whether the peer sends both its screen and its camera, each a picture to show. */
export function twoPictures(c: Call): boolean {
    return remoteVideo(c) && peerScreenVideo(c);
}

/** The peer's small picture an event came from, null for elsewhere. */
function smallOf(e: Event): HTMLElement | null {
    return (e.composedPath().find((x) => x instanceof HTMLElement && x.classList.contains('small')) as HTMLElement | undefined) ?? null;
}

/**
 * Whether the Camera button is drawn: on a video call, and on an audio
 * call that is up where video can join it: the page's peer
 * connection, or the native engine's webrtc backend (Call.addVideo).
 */
export function cameraButton(c: Pick<Call, 'video' | 'state'> & Partial<Pick<Call, 'addVideo'>>): boolean {
    return c.video || (!!c.addVideo && c.state === 'active');
}

/** How often the blurred copy behind a whole picture is redrawn. */
const BLUR_MS = 250;

/** How far the peer's small picture may move under a press that is still a tap. */
const TAP_SLOP = 6;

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

function routeLabel(route: AudioRoute): string {
    return route === 'bluetooth' ? t('Bluetooth') : route === 'wired' ? t('Headset') : t('Speaker');
}

/**
 * The status line in `CallWindow.qml`'s words. JS has one `ringing` for both
 * directions, which the Qt model splits into `ringing` and `incoming`; the
 * direction tells them apart here. A connected call also shows its clock.
 */
export function callWindowStatus(c: Pick<Call, 'state' | 'direction' | 'startedAt'> & Partial<Pick<Call, 'outcome' | 'video'>>, now = Date.now()): string {
    const elapsed = callElapsed(c, now);
    if (elapsed !== null) return t('Connected · {time}', { time: duration(elapsed) });
    // The strip's words otherwise; a failure's reason is the window's red line, not this one.
    return stripStatus({ ...c, endedReason: '' });
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-view': AimCallView;
    }
}
