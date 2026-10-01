import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { AppState, Store } from '../state/store.js';
import type { Call } from '../state/calls.js';
import { callDevices, type DevicesState } from '../state/call-devices.js';
import { nativeCalls, type AudioRoute } from '../state/native-calls.js';
import { t } from '../i18n/index.js';
import { duration, shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icons.js';
import { adoptVideo, parkVideo } from './call-media.js';
import './audio-level-row.js';
import './avatar.js';

/**
 * The call itself: `CallWindow.qml` and `IncomingCallDialog.qml` as one
 * sheet over the panes, in the frame every other dialog has (`aim-sheet`,
 * which `views/calls.ts` wraps it in).
 *
 * Who you are talking to, how it is going, the devices, and the way out --
 * with the peer's video where there is some and a mirrored self-view in the
 * corner while the camera is on (mirrored as the Qt window mirrors it: people
 * expect to see themselves as in a mirror, and the peer is sent the true
 * image regardless). A call ringing at us has Answer and Decline here, where
 * the Qt client opens its own dialog.
 *
 * One difference from the Qt window is on purpose. There the window *is* the
 * call, so Esc and its close button hang up. Here the call lives on when the
 * sheet is put aside -- in the strip at the top of the window
 * (`call-dock.ts`), from which it is restored -- so Esc, the scrim and the
 * header's button *minimize*, and only the red button ends anything. A call
 * that is over is dismissed along with its view.
 *
 * This element plays no sound and owns no media element. The sinks are made
 * once per call (`call-media.ts`) and rest in the dock; this view adopts the
 * two videos into its stage while it is up and parks them again when it
 * goes, so the same elements keep playing through a minimize and a restore.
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

            /* The adopted sinks' box: the whole stage, under the avatar's cell. */
            .sinks {
                display: contents;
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

            .remote[hidden],
            .self[hidden] {
                display: none;
            }

            .stage--video .remote {
                position: absolute;
                inset: 0;
            }

            .lead {
                color: var(--text-dim);
                font-size: var(--font-size-small);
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

            .to {
                display: block;
                max-width: 100%;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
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

            .cbtn--warning .disc {
                background: var(--warning);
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
    @state() private devices!: DevicesState;
    @state() private tick = 0;
    /** Where the Android app sends the sound; '' everywhere else, and the speaker button is not drawn. */
    @state() private route: AudioRoute = '';

    @query('.sinks') private sinks?: HTMLElement;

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
        const s = adoptVideo(c.sid, box);
        s.remote.hidden = !remoteVideo(c);
        s.self.hidden = !selfView(c);
    }

    override render() {
        const c = this.call;
        if (!c) return nothing;
        const terminal = c.state === 'ended' || c.state === 'failed';
        const ringingIn = c.state === 'ringing' && c.direction === 'incoming';
        const video = remoteVideo(c) || selfView(c);
        const why = c.state === 'failed' ? c.endedReason : c.warning;
        return html`
            <div class="stage ${video ? 'stage--video' : ''}">
                ${remoteVideo(c)
                    ? nothing
                    : html`<aim-avatar style="--size:96px" .acc=${c.acc} .jid=${c.peer} .name=${shortJid(c.peer)}></aim-avatar>`}
                <div class="sinks"></div>
            </div>
            ${ringingIn ? html`<span class="lead">${c.video ? t('Incoming video call from') : t('Incoming call from')}</span>` : nothing}
            <span class="peer" title=${c.peer}>${c.peer}</span>
            ${this.several ? html`<span class="to">${t('to {account}', { account: c.acc })}</span>` : nothing}
            ${ringingIn
                ? nothing
                : html`<div class="status ${c.state === 'failed' ? 'status--failed' : ''}">${callWindowStatus(c)}</div>`}
            ${why ? html`<div class="why ${c.state === 'failed' ? 'why--failed' : ''}">${why}</div>` : nothing}
            ${terminal ? nothing : this.#security(c)}
            ${terminal || ringingIn ? nothing : this.#devices(c)}
            <div class="buttons">${this.#buttons(c, terminal, ringingIn)}</div>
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
        this.several = s.accounts.length > 1;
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

    /**
     * The round buttons along the bottom. A call ringing at us: Answer and
     * Decline, as `IncomingCallDialog.qml`. One that is up or ringing out:
     * Mute, the camera when there is one, Hang up. One that is over: Call
     * again for a peer who can take one, and Close.
     */
    #buttons(c: Call, terminal: boolean, ringingIn: boolean) {
        if (ringingIn) {
            return html`${this.#button('accept', 'call', t('Answer'), 'positive')}
            ${this.#button('reject', 'callEnd', t('Decline'), 'negative')}`;
        }
        if (terminal) {
            return html`${this.callable ? this.#button('again', 'call', t('Call again'), 'positive') : nothing}
            ${this.#button('dismiss', 'close', t('Close'), '')}`;
        }
        return html`
            ${this.#button('mute', c.muted ? 'micOff' : 'mic', c.muted ? t('Unmute') : t('Mute'), c.muted ? 'warning' : '')}
            ${nativeCalls(this.store).available ? this.#speaker() : nothing}
            ${c.video
                ? this.#button(
                      'camera',
                      c.cameraOff ? 'videoCamOff' : 'videoCam',
                      c.cameraOff ? t('Camera on') : t('Camera off'),
                      c.cameraOff ? '' : 'positive',
                  )
                : nothing}
            ${this.#button('hangup', 'callEnd', t('Hang up'), 'negative')}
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

    #button(action: string, glyph: IconName, label: string, tone: '' | 'positive' | 'negative' | 'warning') {
        return html`<button
            class="cbtn ${tone ? `cbtn--${tone}` : ''}"
            data-action=${action}
            @click=${() => this.store.callAction(this.sid, action)}
        >
            <span class="disc">${icon(glyph, 24)}</span><span>${label}</span>
        </button>`;
    }
}

/** Whether the peer's stream carries a picture to show. */
function remoteVideo(c: Call): boolean {
    return c.video && (c.remoteStream?.getVideoTracks?.().length ?? 0) > 0;
}

/** Whether our own camera is on, for the self-view. */
function selfView(c: Call): boolean {
    return c.video && !!c.localStream && !c.cameraOff;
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
