import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { AppState, Store } from '../state/store.js';
import type { Call } from '../state/calls.js';
import type { SheetSpec } from '../state/ui.js';
import { callDevices } from '../state/call-devices.js';
import { t } from '../i18n/index.js';
import { duration, shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icon.js';
import { applyPlayback, feedNative, feedSinks, mediaHome, releaseSinks } from './call-media.js';
import { sameChat } from '../protocol/model.js';
import { callWindowsOf } from '../state/call-window.js';
import './avatar.js';

/**
 * The top of the window, where a call lives when its sheet is put aside:
 * one strip per call that has no sheet open -- who, how it is going (the
 * clock running once connected), and the two things one does without
 * looking: mute and hang up, or Answer and Decline while it rings at us. A
 * tap anywhere else on the strip brings the sheet back.
 *
 * Mounted once by the shell above the panes, in the flow rather than over
 * it, so it is in view on every screen -- the list, a chat, under any
 * sheet's scrim -- and the panes shrink under it instead of the composer
 * being covered. Nothing at all (`display: none`) while no call needs a
 * strip, so the panes have the window.
 *
 * The dock is also the one place that sees every call, so it does what no
 * card can from inside a chat:
 *
 *  - opens the sheet for a call that has just appeared -- someone ringing
 *    us, or the one we placed -- as `AppWindows.qml` opens the dialog or the
 *    window;
 *  - holds the media (`call-media.ts`): the `<audio>` the peer is heard
 *    through, with the speaker's volume and output applied, and the videos
 *    while no sheet shows them. They stay here whatever is open, which is
 *    why minimizing never stops the sound;
 *  - takes an ended or failed call down after a few seconds (Converse's
 *    `DISMISS_DELAY`), as its card used to: the sheet shows the end, the
 *    strip says "Call ended" in red, then both go.
 *
 * The state word is a live region, so a screen reader hears "Connected"
 * and "Call ended" without the clock being read out every second.
 */
@customElement('aim-call-dock')
export class AimCallDock extends LitElement {
    /** How long an ended call stays up, as Converse's `DISMISS_DELAY`. */
    static readonly DISMISS_DELAY = 5000;

    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                flex: 0 0 auto;
            }

            :host([quiet]) {
                display: none;
            }

            .media {
                display: none;
            }

            .strip {
                display: flex;
                align-items: center;
                gap: 6px;
                min-height: 40px;
                padding: 3px var(--gutter) 3px 10px;
                /* Across the window's top: room for macOS's traffic lights
                   under the overlay title bar (state/window-frame.ts). */
                padding-left: max(10px, var(--traffic-lights, 0px));
                border-left: 4px solid var(--positive);
                border-bottom: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
                /* The tint: a wash of the state's colour over the surface. */
                background: color-mix(in srgb, var(--positive) 16%, var(--surface));
            }

            /* The way back to a call in its own window: a slim chip. */
            .strip--chip {
                min-height: 34px;
            }

            .chip-word {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                flex: 0 0 auto;
                padding: 2px 10px 2px 8px;
                border-radius: 999px;
                color: #fff;
                background: var(--positive);
                font-size: var(--font-size-small);
                font-weight: 600;
                white-space: nowrap;
            }

            .strip--chip aim-avatar {
                display: none;
            }

            .strip--over {
                border-left-color: var(--negative);
                background: color-mix(in srgb, var(--negative) 16%, var(--surface));
            }

            .restore {
                display: flex;
                align-items: center;
                gap: 8px;
                flex: 1;
                min-width: 0;
                padding: 2px 6px 2px 2px;
                border-radius: var(--radius-control);
                text-align: left;
            }

            .restore:hover {
                background: rgb(0 0 0 / 6%);
            }

            .who {
                display: flex;
                align-items: baseline;
                gap: 8px;
                min-width: 0;
                flex: 1;
            }

            .name {
                font-weight: 600;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .state {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
            }

            .strip--over .state {
                color: var(--negative);
            }

            .time {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
            }

            .quick {
                display: flex;
                gap: 6px;
                flex: 0 0 auto;
            }

            .quick button {
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border-radius: 50%;
                color: #fff;
                background: var(--text-dim);
            }

            .quick button:hover {
                filter: brightness(0.92);
            }

            /* A finger's size on a phone (WCAG's 44 px). */
            @media (pointer: coarse), (max-width: 600px) {
                .quick {
                    gap: 8px;
                }

                .quick button {
                    width: 44px;
                    height: 44px;
                }
            }

            .quick .positive {
                background: var(--positive);
            }

            .quick .negative {
                background: var(--negative);
                color: var(--text-on-negative);
            }

            .quick .warning {
                background: var(--warning);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private snapshot!: AppState;
    @state() private sheets: SheetSpec[] = [];
    @state() private tick = 0;

    @query('.media') private media?: HTMLElement;

    #unsubscribe: Array<() => void> = [];
    #devices: ReturnType<typeof callDevices> | null = null;
    #clock: ReturnType<typeof setInterval> | undefined;
    #dismiss = new Map<string, ReturnType<typeof setTimeout>>();
    /** The calls whose sheet this dock has opened, so each is opened once. */
    #opened = new Set<string>();

    override connectedCallback() {
        super.connectedCallback();
        const devices = callDevices(this.store);
        this.#devices = devices;
        this.sheets = this.store.ui.state.sheets;
        this.#unsubscribe = [
            this.store.subscribe((s) => this.#read(s)),
            this.store.ui.subscribe((u) => (this.sheets = u.sheets)),
            devices.subscribe(() => applyPlayback(devices.playback())),
            callWindowsOf(this.store)?.subscribe(() => this.#read(this.store.state)) ?? (() => undefined),
        ];
        this.#read(this.store.state);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const u of this.#unsubscribe) u();
        this.#unsubscribe = [];
        clearInterval(this.#clock);
        this.#clock = undefined;
        for (const timer of this.#dismiss.values()) clearTimeout(timer);
        this.#dismiss.clear();
        // The dock is the sinks' one owner: with it gone, nothing plays.
        for (const sid of this.#opened) releaseSinks(sid);
        this.#opened.clear();
        this.#devices = null;
        mediaHome(null);
    }

    override firstUpdated() {
        mediaHome(this.media ?? null);
    }

    /** Every change to the calls: sinks fed, sheets opened, ended ones timed out. */
    #read(s: AppState) {
        this.snapshot = s;
        const live = new Set(Object.keys(s.calls));
        const windows = callWindowsOf(this.store);
        for (const c of Object.values(s.calls)) {
            // A call in a window of its own (state/call-window.ts) is drawn
            // there, frames and all: this window asks for none of them.
            const windowed = windows?.covers(c.key) ?? false;
            feedSinks(c.key, c.remoteStream, c.localStream);
            feedNative(c.key, windowed ? '' : c.remoteVideoName, windowed || c.cameraOff ? '' : c.selfVideoName);
            if (!this.#opened.has(c.key)) {
                this.#opened.add(c.key);
                if (!windowed) this.store.ui.open('call', { sid: c.key });
            }
            const over = c.state === 'ended' || c.state === 'failed';
            if (over && !this.#dismiss.has(c.key)) {
                this.#dismiss.set(
                    c.key,
                    setTimeout(() => this.store.callAction(c.key, 'dismiss'), AimCallDock.DISMISS_DELAY),
                );
            }
        }
        for (const sid of [...this.#opened]) {
            if (live.has(sid)) continue;
            this.#opened.delete(sid);
            releaseSinks(sid);
            clearTimeout(this.#dismiss.get(sid));
            this.#dismiss.delete(sid);
        }
        // A sink made just now plays at the speaker's level like the rest.
        if (this.#devices) applyPlayback(this.#devices.playback());
        // The clock, only while a call is connected and only one of it.
        const ticking = Object.values(s.calls).some((c) => c.state === 'active');
        if (ticking && this.#clock === undefined) this.#clock = setInterval(() => this.tick++, 1000);
        if (!ticking && this.#clock !== undefined) {
            clearInterval(this.#clock);
            this.#clock = undefined;
        }
    }

    /** The calls with no sheet open on them: the ones that get a strip. */
    #minimized(): Call[] {
        const shown = new Set(this.sheets.filter((s) => s.kind === 'call').map((s) => String(s.props.sid ?? '')));
        return Object.values(this.snapshot.calls).filter((c) => !shown.has(c.key));
    }

    override render() {
        const strips = this.#minimized();
        this.toggleAttribute('quiet', strips.length === 0);
        return html`<div class="media" aria-hidden="true"></div>
            ${repeat(
                strips,
                (c) => c.key,
                (c) => this.#strip(c),
            )}`;
    }

    #strip(c: Call) {
        const over = c.state === 'ended' || c.state === 'failed';
        // The contact's name, as the chat list has it; the address's local part without one.
        const name = this.snapshot.chats.find((x) => sameChat(x, c.acc, c.peer))?.name || shortJid(c.peer);
        const word = stripStatus(c);
        // In a window of its own on the desktop, the strip is the way back
        // to it: "Return to call", which brings the window up (out of the
        // floating tile too).
        const windowed = callWindowsOf(this.store)?.covers(c.key) ?? false;
        return html`<div class="strip ${over ? 'strip--over' : ''} ${windowed ? 'strip--chip' : ''}" data-sid=${c.key} data-windowed=${windowed ? 'true' : nothing}>
            <button
                class="restore"
                title=${windowed ? t('Return to call') : t('Show the call')}
                aria-label=${windowed ? t('Return to the call with {peer}', { peer: name }) : t('Show the call with {peer}', { peer: name })}
                @click=${() => this.store.callAction(c.key, 'expand')}
            >
                ${windowed ? html`<span class="chip-word">${icon('call', 16)}${t('Return to call')}</span>` : nothing}
                <aim-avatar style="--size:28px" .acc=${c.acc} .jid=${c.peer} .name=${name}></aim-avatar>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="state" role="status" aria-live="polite">${word}</span>
                    ${c.state === 'active' && c.startedAt
                        ? html`<span class="time">${duration(Date.now() - c.startedAt)}</span>`
                        : nothing}
                </span>
            </button>
            <div class="quick">${this.#quick(c, over)}</div>
        </div>`;
    }

    #quick(c: Call, over: boolean) {
        if (over) return this.#button(c, 'dismiss', 'close', t('Close'), '');
        if (c.state === 'ringing' && c.direction === 'incoming') {
            return html`${this.#button(c, 'accept', 'call', t('Answer'), 'positive')}
            ${this.#button(c, 'reject', 'callEnd', t('Decline'), 'negative')}`;
        }
        // Mute keeps its label, as on the call screen; aria-pressed says it is on.
        return html`${this.#button(c, 'mute', c.muted ? 'micOff' : 'mic', t('Mute'), c.muted ? 'warning' : '', c.muted)}
        ${this.#button(c, 'hangup', 'callEnd', t('Hang up'), 'negative')}`;
    }

    #button(c: Call, action: string, glyph: IconName, label: string, tone: '' | 'positive' | 'negative' | 'warning', pressed?: boolean) {
        return html`<button
            class=${tone}
            data-action=${action}
            title=${label}
            aria-label=${label}
            aria-pressed=${pressed === undefined ? nothing : pressed ? 'true' : 'false'}
            @click=${() => this.store.callAction(c.key, action)}
        >
            ${icon(glyph, 18)}
        </button>`;
    }
}

/**
 * Why a call failed, said for a person: the backend's reasons are the
 * engine's ("media path failed (ICE/DTLS)", "media setup failed: ...",
 * "remote offer rejected: ..."), which the debug overlay keeps and the
 * line's tooltip shows; a reason the page made itself (state/media-errors.ts,
 * the microphone refused and the like) is already in words and stays.
 */
export function failureText(reason: string): string {
    if (!reason) return '';
    // libtacky 1.2.13: "Hide my IP address" is on and the server lists no
    // TURN relay, so the call was not made rather than go direct.
    if (reason === 'relay-unavailable') return t("Can't call: your server has no relay");
    if (/\bICE\b|DTLS|media path/i.test(reason)) return t('The connection could not be made. Check the network and try again.');
    if (/^(media setup failed|remote offer rejected|malformed|session-initiate|the peer reported)/i.test(reason)) return t('The call could not be set up.');
    return reason;
}

/**
 * The status line's word for the state, the strip's and the call screen's
 * alike: "Incoming call", "Calling…", "Connecting…", and for a call that is
 * over how it ended ("Declined", "No answer", "Missed call"); the clock is
 * drawn beside it, not in it.
 */
export function stripStatus(c: Pick<Call, 'state' | 'direction' | 'endedReason'> & Partial<Pick<Call, 'outcome' | 'video'>>): string {
    switch (c.state) {
        case 'calling':
            return t('Calling…');
        case 'ringing':
            return c.direction === 'incoming' ? (c.video ? t('Incoming video call') : t('Incoming call')) : t('Ringing…');
        case 'connecting':
            return t('Connecting…');
        case 'active':
            return t('Connected');
        case 'ended':
            return outcomeText(c.outcome ?? '') || t('Call ended');
        case 'failed':
            return failureText(c.endedReason) || t('Call failed');
    }
}

/** How a call that did not happen ended, in the call log's words; '' for one that did (or one the backend did not say). */
export function outcomeText(outcome: string): string {
    switch (outcome) {
        case 'declined':
            return t('Declined');
        case 'unanswered':
            return t('No answer');
        case 'missed':
            return t('Missed call');
        case 'other_device':
            return t('Answered on another device');
        default:
            return '';
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-dock': AimCallDock;
    }
}
