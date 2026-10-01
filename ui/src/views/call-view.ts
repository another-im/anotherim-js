import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { AppState, Store } from '../state/store.js';
import type { Call } from '../state/calls.js';
import { callDevices, type DevicesState } from '../state/call-devices.js';
import { nativeCalls, type AudioRoute } from '../state/native-calls.js';
import { t } from '../i18n/index.js';
import { duration, shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icons.js';
import './audio-level-row.js';
import './avatar.js';

/**
 * The call itself, larger: `CallWindow.qml` as a sheet over the panes.
 *
 * Who you are talking to, how it is going, the devices, and the way out --
 * with the peer's video where there is some and a mirrored self-view in the
 * corner while the camera is on (mirrored as the Qt window mirrors it: people
 * expect to see themselves as in a mirror, and the peer is sent the true
 * image regardless).
 *
 * One difference from the Qt window is on purpose. There the window *is* the
 * call, so Esc and its close button hang up. Here the call lives on in its
 * card whatever this sheet does, so closing the sheet only closes the view;
 * hanging up stays a button. A call that is over is dismissed along with it.
 *
 * This element plays no sound. The card in the chat (or over the panes, for a
 * call elsewhere) holds the one element that does, so that opening this view
 * never plays the peer twice; the videos here are muted.
 */
@customElement('aim-call-view')
export class AimCallView extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* One column that may be narrower than its content: a select's
               min-content width is its longest device name, and an auto track
               lets that push the sheet sideways (WebKitGTK does). */
            :host {
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                gap: 14px;
                justify-items: center;
                text-align: center;
            }

            .stage {
                position: relative;
                display: grid;
                place-items: center;
                width: 100%;
                min-height: 120px;
            }

            .stage--video {
                aspect-ratio: 4 / 3;
                max-height: 50vh;
                border-radius: var(--radius-control);
                overflow: hidden;
                background: #000;
            }

            .remote {
                display: block;
                width: 100%;
                height: 100%;
                object-fit: contain;
            }

            .self {
                position: absolute;
                right: 8px;
                bottom: 8px;
                width: 28%;
                min-width: 96px;
                aspect-ratio: 4 / 3;
                height: auto;
                border-radius: var(--radius-control);
                object-fit: cover;
                background: #222;
                box-shadow: var(--shadow-raised);
                /* The self-view as a mirror, as CallWindow.qml's Scale { xScale: -1 }. */
                transform: scaleX(-1);
            }

            .peer {
                display: block;
                max-width: 100%;
                font-size: var(--font-size-large);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .status {
                color: var(--text-dim);
                font-variant-numeric: tabular-nums;
            }

            .status--failed,
            .why--failed {
                color: var(--negative);
            }

            /* The verdict and the SAS (state/calls.ts): the lock's word, then
               the seven emoji with their names under them, and the sentence
               that says what to do with them. */
            .verdict {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                margin-top: 6px;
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
                justify-content: center;
                gap: 10px;
                margin-top: 10px;
            }

            .sas span {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 2px;
                font-size: 28px;
                line-height: 1.1;
            }

            .sas small {
                font-size: var(--font-size-tiny, 11px);
                color: var(--text-dim);
            }

            .compare {
                margin-top: 6px;
                max-width: 36ch;
                text-align: center;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .why {
                color: var(--warning);
                font-size: var(--font-size-small);
                max-width: 36em;
            }

            .devices {
                display: grid;
                gap: 6px;
                width: 100%;
                text-align: left;
            }

            .buttons {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 18px;
                padding-top: 4px;
            }

            /* CallButton.qml: a round, filled button with its word under it. */
            .cbtn {
                display: grid;
                justify-items: center;
                gap: 6px;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .cbtn .disc {
                display: grid;
                place-items: center;
                width: 52px;
                height: 52px;
                border-radius: 50%;
                color: #fff;
                background: var(--text-dim);
            }

            .cbtn:hover .disc {
                filter: brightness(0.92);
            }

            .cbtn--positive .disc {
                background: var(--positive);
            }

            .cbtn--negative .disc {
                background: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property() sid = '';

    @state() private call: Call | null = null;
    /** The peer's `callable` as the list has it now; "Call again" hangs on it. */
    @state() private callable = false;
    @state() private devices!: DevicesState;
    @state() private tick = 0;
    /** Where the Android app sends the sound; '' everywhere else, and the speaker button is not drawn. */
    @state() private route: AudioRoute = '';

    #unsubscribe: Array<() => void> = [];
    #timer: ReturnType<typeof setInterval> | undefined;
    #seen = false;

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
            native.onRoute((r) => (this.route = r)),
        ];
        // The names a browser gives its devices arrive with the first grant,
        // which is usually the call this view was opened on.
        void d.refresh();
        this.#timer = setInterval(() => this.tick++, 1000);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const u of this.#unsubscribe) u();
        this.#unsubscribe = [];
        clearInterval(this.#timer);
    }

    override updated() {
        // The row went (dismissed, here or on the card): nothing is left to
        // show, so the sheet goes too, as AppWindows destroys the window.
        if (this.call) this.#seen = true;
        else if (this.#seen) {
            this.#seen = false;
            this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        }
    }

    override render() {
        const c = this.call;
        if (!c) return nothing;
        const terminal = c.state === 'ended' || c.state === 'failed';
        const remoteVideo = c.video && (c.remoteStream?.getVideoTracks?.().length ?? 0) > 0;
        const selfView = c.video && c.localStream && !c.cameraOff;
        const why = c.state === 'failed' ? c.endedReason : c.warning;
        return html`
            <div class="stage ${remoteVideo || selfView ? 'stage--video' : ''}">
                ${remoteVideo
                    ? html`<video class="remote" autoplay playsinline muted .srcObject=${c.remoteStream}></video>`
                    : html`<aim-avatar style="--size:96px" .acc=${c.acc} .jid=${c.peer} .name=${shortJid(c.peer)}></aim-avatar>`}
                ${selfView
                    ? html`<video class="self" autoplay playsinline muted .srcObject=${c.localStream}></video>`
                    : nothing}
            </div>
            <span class="peer" title=${c.peer}>${c.peer}</span>
            <div class="status ${c.state === 'failed' ? 'status--failed' : ''}">${callWindowStatus(c)}</div>
            ${why ? html`<div class="why ${c.state === 'failed' ? 'why--failed' : ''}">${why}</div>` : nothing}
            ${terminal ? nothing : this.#security(c)}
            ${terminal ? nothing : this.#devices(c)}
            <div class="buttons">${this.#buttons(c, terminal)}</div>
        `;
    }

    /**
     * What the call's security amounts to, in words and pictures. The lock's
     * word says how the peer's DTLS fingerprint reached us -- sealed with an
     * OMEMO key the user trusts, with one not yet verified, or not sealed at
     * all -- and the emoji are the short authentication string both ends
     * derive from the two fingerprints: read aloud and compared, they catch
     * a fingerprint swapped on the way whatever the seal.
     */
    #security(c: Call) {
        const verdict =
            c.encryption !== 'omemo'
                ? nothing
                : c.trust === 'trusted'
                  ? html`<div class="verdict">${icon('lock', 14)} ${t('Verified with a trusted OMEMO key')}</div>`
                  : c.trust === 'undecided'
                    ? html`<div class="verdict verdict--unverified">${icon('lock', 14)} ${t('Encrypted; the OMEMO key is not verified yet')}</div>`
                    : html`<div class="verdict verdict--untrusted">${icon('lock', 14)} ${t('Encrypted; the OMEMO key is {trust}', { trust: c.trust || t('of unknown trust') })}</div>`;
        if (!c.sas.length) return verdict;
        return html`${verdict}
            <div class="sas" role="img" aria-label=${t('Security emoji: {names}', { names: c.sas.map((e) => e.name).join(', ') })}>
                ${c.sas.map((e) => html`<span>${e.emoji}<small>${e.name}</small></span>`)}
            </div>
            <div class="compare">${t('Compare these with {peer}. If they differ, someone is between you.', { peer: shortJid(c.peer) })}</div>`;
    }

    #read(s: AppState) {
        const c = s.calls[this.sid] ?? null;
        this.call = c;
        this.callable = c ? this.store.peerCallable(c.acc, c.peer) : false;
    }

    /**
     * Mic and speaker, and the camera when there is one to pick. With the
     * native engine these are machine-wide, so the knobs outlive the call and
     * are shared with every other one running (the CallWindow.qml comment).
     */
    #devices(c: Call) {
        const d = callDevices(this.store);
        const { capture, playback, camera } = this.devices;
        const cameraRow = c.video || camera.devices.length > 0;
        return html`<div class="devices">
            <aim-audio-level-row
                label=${t('Microphone')}
                liveIcon="mic"
                mutedIcon="micOff"
                .devices=${capture.devices}
                .deviceId=${capture.id}
                .volume=${capture.volume}
                .muted=${c.muted}
                .adjustable=${capture.adjustable}
                .pickable=${capture.pickable}
                @mute-toggled=${() => this.store.callAction(c.sid, 'mute')}
                @volume-picked=${(e: CustomEvent<{ volume: number }>) => d.setVolume('capture', e.detail.volume)}
                @device-picked=${(e: CustomEvent<{ id: string }>) => d.setDevice('capture', e.detail.id)}
            ></aim-audio-level-row>
            <aim-audio-level-row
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
        </div>`;
    }

    #buttons(c: Call, terminal: boolean) {
        const ringingIn = c.state === 'ringing' && c.direction === 'incoming';
        return html`
            ${terminal && this.callable ? this.#button('again', 'call', t('Call again'), 'positive') : nothing}
            ${!terminal && nativeCalls(this.store).available ? this.#speaker() : nothing}
            ${!terminal && c.video
                ? this.#button(
                      'camera',
                      c.cameraOff ? 'videoCamOff' : 'videoCam',
                      c.cameraOff ? t('Camera on') : t('Camera off'),
                      c.cameraOff ? '' : 'positive',
                  )
                : nothing}
            ${terminal
                ? this.#button('dismiss', 'close', t('Close'), '')
                : ringingIn
                  ? this.#button('reject', 'callEnd', t('Decline'), 'negative')
                  : this.#button('hangup', 'callEnd', t('Hang up'), 'negative')}
        `;
    }

    /**
     * The Android app's speaker switch: the phone's earpiece is the default
     * for a call, as for the phone app, and this sends the sound to the
     * loudspeaker instead (state/native-calls.ts). The headset, wired or
     * Bluetooth, is the system's choice and shows as the button's label.
     */
    #speaker() {
        const on = this.route === 'speaker';
        const label = this.route === 'bluetooth' ? t('Bluetooth') : this.route === 'wired' ? t('Headset') : t('Speaker');
        return html`<button
            class="cbtn ${on ? 'cbtn--positive' : ''}"
            data-action="speaker"
            aria-pressed=${on ? 'true' : 'false'}
            @click=${() => nativeCalls(this.store).setSpeaker(!on)}
        >
            <span class="disc">${icon(on ? 'volumeUp' : 'volumeOff', 24)}</span><span>${label}</span>
        </button>`;
    }

    #button(action: string, glyph: IconName, label: string, tone: '' | 'positive' | 'negative') {
        return html`<button
            class="cbtn ${tone ? `cbtn--${tone}` : ''}"
            data-action=${action}
            @click=${() => this.store.callAction(this.sid, action)}
        >
            <span class="disc">${icon(glyph, 24)}</span><span>${label}</span>
        </button>`;
    }
}

/**
 * The status line in `CallWindow.qml`'s words. JS has one `ringing` for both
 * directions, which the Qt model splits into `ringing` and `incoming`; the
 * direction tells them apart here. A connected call also shows its clock.
 */
export function callWindowStatus(c: Pick<Call, 'state' | 'direction' | 'startedAt'>, now = Date.now()): string {
    switch (c.state) {
        case 'calling':
            return t('Calling…');
        case 'ringing':
            return c.direction === 'incoming' ? t('Incoming call') : t('Ringing…');
        case 'connecting':
            return t('Connecting…');
        case 'active':
            return c.startedAt ? t('Connected · {time}', { time: duration(now - c.startedAt) }) : t('Connected');
        case 'ended':
            return t('Call ended');
        case 'failed':
            return t('Call failed');
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-view': AimCallView;
    }
}
