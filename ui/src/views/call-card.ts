import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { SasEmoji } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { duration, shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icons.js';
import './avatar.js';

/**
 * A call's card, adapted from Converse's `src/plugins/jingle/templates/call.js`
 * and its `CALL_STATES`: the same five states in the same order, the same set
 * of actions per state (accept/decline while an incoming call rings, mute and
 * hang up once active, nothing once it is over), and the same habit of letting
 * the ended card linger a few seconds before it removes itself.
 *
 * What is **not** taken from Converse is the signalling. Converse builds Jingle
 * stanzas and converts SDP in `sdp.js`; here `jinglesdp.tcl` in the backend
 * already does that, and the browser's job is only the `RTCPeerConnection`,
 * which `state/calls.ts` owns. So this card reports what the user pressed and
 * plays the streams it is handed -- it owns no peer connection.
 *
 * A video call gets a stage above the row: the peer large, ourselves small in
 * a corner, both `<video>` elements fed by `srcObject`. The self-view is muted
 * so the microphone is not played back into the room.
 *
 * The card is where the peer is heard: its `<audio>` (or the stage's remote
 * `<video>`) is the one element playing the call, so the speaker's volume
 * and output are applied here, from whatever `usePlayback` was handed. The
 * larger call view (`call-view.ts`) plays nothing, or opening it would play
 * the peer twice.
 *
 * Once the call is over the card offers "Call again", which `CallWindow.qml`
 * has for a failed call; here the ended card lingers too, so it has it as
 * well. While the call is up, the open button brings up that larger view.
 */

/** What the card reads the speaker settings from; `CallDevices` in the app. */
export interface PlaybackSource {
    playback(): { volume: number; sinkId: string };
    subscribe(fn: () => void): () => void;
}

let playback: PlaybackSource | null = null;
let unsubscribePlayback: (() => void) | undefined;
const liveCards = new Set<AimCallCard>();

/**
 * Point every card at the speaker settings. Module-level, as `useAvatars`
 * is, because the cards are drawn by views that know nothing of the store.
 */
export function usePlayback(s: PlaybackSource | null): void {
    unsubscribePlayback?.();
    playback = s;
    unsubscribePlayback = s?.subscribe(() => {
        for (const el of liveCards) el.applyPlayback();
    });
    for (const el of liveCards) el.applyPlayback();
}

export type CallState = 'calling' | 'ringing' | 'connecting' | 'active' | 'ended' | 'failed';

@customElement('aim-call-card')
export class AimCallCard extends LitElement {
    /** How long an ended card stays up, as Converse's `DISMISS_DELAY`. */
    static readonly DISMISS_DELAY = 5000;

    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                padding: 10px var(--gutter);
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .card {
                display: flex;
                gap: 10px;
                align-items: center;
            }

            .info {
                flex: 1;
                min-width: 0;
            }

            .name {
                font-weight: 600;
                display: flex;
                align-items: center;
                gap: 6px;
            }

            /* The verification badge: a lock once the peer's fingerprint was
               opened with OMEMO, coloured by how far that device is trusted. */
            .lock {
                display: inline-grid;
                place-items: center;
                color: var(--positive);
                cursor: help;
            }

            .lock--unverified {
                color: var(--warning);
            }

            .lock--untrusted {
                color: var(--negative);
            }

            .status {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
            }

            /* The SAS: the emoji both ends read aloud, drawn while the call
               is up; the names are the title, for the reading. */
            .sas {
                display: inline-flex;
                gap: 2px;
                margin-top: 2px;
                font-size: 16px;
                line-height: 1.2;
                letter-spacing: 1px;
                cursor: help;
            }

            .card--failed .status {
                color: var(--negative);
            }

            .actions {
                display: flex;
                gap: 8px;
            }

            .action {
                width: 38px;
                height: 38px;
                border-radius: 50%;
                display: grid;
                place-items: center;
                background: var(--field);
            }

            .action--accept {
                background: var(--positive);
                color: #fff;
            }

            .action--hangup,
            .action--reject {
                background: var(--negative);
                color: #fff;
            }

            .action--muted {
                background: var(--warning);
                color: var(--text-on-accent);
            }

            .action--again {
                background: var(--positive);
                color: #fff;
            }

            audio {
                display: none;
            }

            .stage {
                position: relative;
                margin: 0 0 10px;
                border-radius: var(--radius-control);
                overflow: hidden;
                background: #000;
                aspect-ratio: 16 / 9;
                max-height: 45vh;
            }

            .stage video {
                display: block;
                width: 100%;
                height: 100%;
                object-fit: contain;
            }

            .stage .self {
                position: absolute;
                right: 8px;
                bottom: 8px;
                width: 25%;
                min-width: 96px;
                height: auto;
                aspect-ratio: 4 / 3;
                border-radius: var(--radius-control);
                object-fit: cover;
                box-shadow: var(--shadow-raised);
                background: #222;
            }

            .stage .self[hidden] {
                display: none;
            }

            .warning {
                color: var(--warning);
            }
        `,
    ];

    @property({ type: String }) acc = '';
    @property({ type: String }) peer = '';
    /**
     * Whether the peer can take a call now (the chat entry's `callable`,
     * via `Store.peerCallable`), which is what "Call again" hangs on once
     * the call is over. Off until the view drawing the card says so.
     */
    @property({ type: Boolean }) callable = false;
    @property({ type: String }) callState: CallState = 'ringing';
    @property({ type: String }) direction: 'incoming' | 'outgoing' = 'incoming';
    @property({ type: Boolean }) muted = false;
    /** A video call: draw the stage, offer the camera button. */
    @property({ type: Boolean }) video = false;
    @property({ type: Boolean }) cameraOff = false;
    /** Set once the engine hands over a remote `MediaStream`. */
    @property({ attribute: false }) remoteStream: MediaStream | null = null;
    /** Our own camera, for the self-view. */
    @property({ attribute: false }) localStream: MediaStream | null = null;
    /** The last non-fatal thing the backend said, shown under the status. */
    @property({ type: String }) warning = '';
    /** Milliseconds since the epoch; only read while `active`. */
    @property({ type: Number }) startedAt = 0;
    /** Why it ended, for the summary line. */
    @property({ type: String }) endedReason = '';
    /** `omemo` once the peer's DTLS fingerprint was opened with OMEMO, else `none`. */
    @property({ type: String }) encryption: 'none' | 'omemo' = 'none';
    /** The sealing device's trust word, for the badge's colour and title. */
    @property({ type: String }) trust = '';
    /** The short authentication string, once both fingerprints are known (`Call.sas`). */
    @property({ attribute: false }) sas: SasEmoji[] = [];

    @state() private tick = 0;

    #timer: ReturnType<typeof setInterval> | undefined;
    #dismiss: ReturnType<typeof setTimeout> | undefined;

    override updated(changed: Map<string, unknown>) {
        // The element may be new (the stage came or went), so every render.
        this.applyPlayback();
        if (!changed.has('callState')) return;
        // A running clock only while the call is up, and only one of it.
        clearInterval(this.#timer);
        this.#timer = undefined;
        if (this.callState === 'active') {
            this.#timer = setInterval(() => this.tick++, 1000);
        }
        if ((this.callState === 'ended' || this.callState === 'failed') && this.#dismiss === undefined) {
            this.#dismiss = setTimeout(
                () => this.dispatchEvent(new CustomEvent('dismiss-call', { bubbles: true, composed: true })),
                AimCallCard.DISMISS_DELAY,
            );
        }
    }

    override connectedCallback() {
        super.connectedCallback();
        liveCards.add(this);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        liveCards.delete(this);
        clearInterval(this.#timer);
        clearTimeout(this.#dismiss);
    }

    /**
     * The speaker's volume and output onto the element playing the peer.
     * `setSinkId` is feature-detected: WebKitGTK has none, and there the
     * picker is not offered either, so the id is always `""`.
     */
    applyPlayback() {
        const el = this.renderRoot?.querySelector<HTMLMediaElement>('audio, .stage video:not(.self)');
        if (!el || !playback) return;
        const { volume, sinkId } = playback.playback();
        if (el.volume !== volume) el.volume = volume;
        const sinkable = el as HTMLMediaElement & { sinkId?: string; setSinkId?: (id: string) => Promise<void> };
        if (typeof sinkable.setSinkId === 'function' && (sinkable.sinkId ?? '') !== sinkId) {
            sinkable.setSinkId(sinkId).catch((err: unknown) => console.warn('anotherim: setSinkId refused:', err));
        }
    }

    override render() {
        const name = shortJid(this.peer);
        const stage = this.video && (this.callState === 'active' || this.callState === 'connecting');
        return html`${stage ? this.#stage() : nothing}
            <div class="card card--${this.callState}">
                <aim-avatar style="--size:44px" .acc=${this.acc} .jid=${this.peer} .name=${name}></aim-avatar>
                <div class="info">
                    <div class="name">${name}${this.#lock()}</div>
                    <div class="status">${this.#status()}</div>
                    ${this.#sas()}
                    ${this.warning ? html`<div class="status warning">${this.warning}</div>` : nothing}
                </div>
                <div class="actions">${this.#actions()}</div>
                ${stage ? nothing : html`<audio autoplay .srcObject=${this.remoteStream}></audio>`}
            </div>`;
    }

    /** The peer, and ourselves in the corner. `playsinline` keeps iOS from going full-screen. */
    #stage() {
        return html`<div class="stage">
            <video autoplay playsinline .srcObject=${this.remoteStream}></video>
            <video class="self" autoplay playsinline muted ?hidden=${this.cameraOff} .srcObject=${this.localStream}></video>
        </div>`;
    }

    /**
     * The badge. Nothing for a call whose fingerprint came in the clear: the
     * media is encrypted regardless, so a lock there would promise what was
     * not checked. With OMEMO, the lock says whether the device that sealed
     * it is one the user has verified.
     */
    #lock() {
        if (this.encryption !== 'omemo') return nothing;
        const [cls, title] =
            this.trust === 'trusted'
                ? ['', t('Encrypted end to end; verified with a trusted OMEMO key')]
                : this.trust === 'undecided'
                  ? ['lock--unverified', t('Encrypted end to end; the OMEMO key is not verified yet')]
                  : ['lock--untrusted', t('Encrypted end to end; the OMEMO key is {trust}', { trust: this.trust || t('of unknown trust') })];
        return html`<span class="lock ${cls}" title=${title} role="img" aria-label=${title}>${icon('lock', 14)}</span>`;
    }

    /**
     * The emoji the two ends compare aloud, once both DTLS fingerprints are
     * known and while the call is up: a fingerprint swapped in the
     * signalling shows as a different row on the other side.
     */
    #sas() {
        if (!this.sas.length || (this.callState !== 'active' && this.callState !== 'connecting')) return nothing;
        const names = this.sas.map((e) => e.name).join(', ');
        return html`<div class="sas" role="img" aria-label=${t('Security emoji: {names}', { names })} title=${t('Compare with {peer}: {names}', { peer: shortJid(this.peer), names })}>
            ${this.sas.map((e) => html`<span>${e.emoji}</span>`)}
        </div>`;
    }

    #status(): string {
        const incoming = this.direction === 'incoming';
        switch (this.callState) {
            case 'calling':
                return t('Calling…');
            case 'ringing':
                return incoming ? t('Incoming call') : t('Ringing…');
            case 'connecting':
                return incoming ? t('Connecting…') : t('Ringing…');
            case 'active':
                return duration(Date.now() - this.startedAt);
            case 'ended':
                return this.endedReason || t('Call ended');
            case 'failed':
                return this.endedReason || t('Call failed');
        }
    }

    #actions() {
        const hangup = this.#button('hangup', 'callEnd', t('Hang up'));
        const open = this.#button('expand', 'openInNew', t('Open the call'));
        if (this.callState === 'ringing' && this.direction === 'incoming') {
            return html`${this.#button('accept', 'call', t('Accept'))}${this.#button('reject', 'callEnd', t('Decline'))}`;
        }
        if (this.callState === 'active') {
            const mute = this.#button(
                'mute',
                this.muted ? 'micOff' : 'mic',
                this.muted ? t('Unmute') : t('Mute'),
                this.muted,
            );
            const camera = this.video
                ? this.#button(
                      'camera',
                      this.cameraOff ? 'videoCamOff' : 'videoCam',
                      this.cameraOff ? t('Turn the camera on') : t('Turn the camera off'),
                      this.cameraOff,
                  )
                : nothing;
            return html`${open}${mute}${camera}${hangup}`;
        }
        if (this.callState === 'ended' || this.callState === 'failed') {
            return this.callable ? this.#button('again', 'call', t('Call again')) : nothing;
        }
        return html`${open}${hangup}`;
    }

    #button(action: string, glyph: IconName, title: string, on = false) {
        return html`<button
            class="action action--${action} ${on ? 'action--muted' : ''}"
            title=${title}
            @click=${() =>
                this.dispatchEvent(new CustomEvent('call-action', { detail: { action }, bubbles: true, composed: true }))}
        >
            ${icon(glyph)}<span class="sr-only">${title}</span>
        </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-card': AimCallCard;
    }
}
