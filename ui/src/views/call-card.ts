import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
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
 */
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
                font-size: var(--font-size-small);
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
                border-radius: 6px;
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

    @property({ type: String }) peer = '';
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

    @state() private tick = 0;

    #timer: ReturnType<typeof setInterval> | undefined;
    #dismiss: ReturnType<typeof setTimeout> | undefined;

    override updated(changed: Map<string, unknown>) {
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

    override disconnectedCallback() {
        super.disconnectedCallback();
        clearInterval(this.#timer);
        clearTimeout(this.#dismiss);
    }

    override render() {
        const name = shortJid(this.peer);
        const stage = this.video && (this.callState === 'active' || this.callState === 'connecting');
        return html`${stage ? this.#stage() : nothing}
            <div class="card card--${this.callState}">
                <aim-avatar style="--size:44px" .jid=${this.peer} .name=${name}></aim-avatar>
                <div class="info">
                    <div class="name">${name}${this.#lock()}</div>
                    <div class="status">${this.#status()}</div>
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
                ? ['', 'Encrypted end to end; verified with a trusted OMEMO key']
                : this.trust === 'undecided'
                  ? ['lock--unverified', 'Encrypted end to end; the OMEMO key is not verified yet']
                  : ['lock--untrusted', `Encrypted end to end; the OMEMO key is ${this.trust || 'of unknown trust'}`];
        return html`<span class="lock ${cls}" title=${title} aria-label=${title}>\u{1f512}</span>`;
    }

    #status(): string {
        const incoming = this.direction === 'incoming';
        switch (this.callState) {
            case 'calling':
                return 'Calling…';
            case 'ringing':
                return incoming ? 'Incoming call' : 'Ringing…';
            case 'connecting':
                return incoming ? 'Connecting…' : 'Ringing…';
            case 'active':
                return duration(Date.now() - this.startedAt);
            case 'ended':
                return this.endedReason || 'Call ended';
            case 'failed':
                return this.endedReason || 'Call failed';
        }
    }

    #actions() {
        const hangup = this.#button('hangup', '✕', 'Hang up');
        if (this.callState === 'ringing' && this.direction === 'incoming') {
            return html`${this.#button('accept', '☎', 'Accept')}${this.#button('reject', '✕', 'Decline')}`;
        }
        if (this.callState === 'active') {
            const mute = this.#button(
                'mute',
                this.muted ? '\u{1f507}' : '\u{1f3a4}',
                this.muted ? 'Unmute' : 'Mute',
                this.muted,
            );
            const camera = this.video
                ? this.#button(
                      'camera',
                      this.cameraOff ? '\u{1f4f7}' : '\u{1f4f9}',
                      this.cameraOff ? 'Turn the camera on' : 'Turn the camera off',
                      this.cameraOff,
                  )
                : nothing;
            return html`${mute}${camera}${hangup}`;
        }
        if (this.callState === 'ended' || this.callState === 'failed') return nothing;
        return hangup;
    }

    #button(action: string, glyph: string, title: string, on = false) {
        return html`<button
            class="action action--${action} ${on ? 'action--muted' : ''}"
            title=${title}
            @click=${() =>
                this.dispatchEvent(new CustomEvent('call-action', { detail: { action }, bubbles: true, composed: true }))}
        >
            <span aria-hidden="true">${glyph}</span><span class="sr-only">${title}</span>
        </button>`;
    }
}

/** `m:ss`, or `h:mm:ss` past an hour -- Converse's `formatDuration`. */
export function duration(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const s = total % 60;
    const m = Math.floor(total / 60) % 60;
    const h = Math.floor(total / 3600);
    const pad = (n: number) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-card': AimCallCard;
    }
}
