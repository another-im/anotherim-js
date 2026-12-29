import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { MediaEngine } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { onPhoneLock } from '../state/phone-lock.js';
import { sharedStyles } from './shared-styles.js';

/**
 * The Calls page's two checks: the microphone as a
 * level bar that moves with the voice, the camera as a picture of what it
 * sees. Both are the page's own `getUserMedia`, opened on Start and closed
 * on Stop, when the page is left and when the device picked changes; nothing
 * is sent anywhere.
 *
 * Which device: with the `remote` engine the picks are the browser's own
 * ids, so the one picked is the one opened. With the `native` engine the
 * picks name the backend's devices (`state/call-devices.ts`), whose ids mean
 * nothing to the page; the browser's device with the same name is opened
 * when there is one, and otherwise the system default, which the row then
 * says. A level needs WebAudio's AnalyserNode; without it the row says the
 * microphone is open and draws no bar.
 */
@customElement('aim-device-test')
export class AimDeviceTest extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: grid;
                gap: 10px;
                min-width: 0;
            }

            .head {
                display: flex;
                align-items: center;
                gap: 12px;
            }

            .text {
                flex: 1 1 auto;
                min-width: 0;
                display: grid;
                gap: 2px;
            }

            .title {
                font-size: var(--font-size);
                line-height: 1.35;
            }

            .sub {
                font-size: var(--font-size-small);
                line-height: 1.35;
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }

            .sub.error {
                color: var(--negative);
            }

            .btn {
                flex: 0 0 auto;
                white-space: nowrap;
            }

            .meter {
                height: 8px;
                border-radius: 4px;
                background: var(--field);
                overflow: hidden;
            }

            .meter i {
                display: block;
                height: 100%;
                width: 0;
                background: var(--accent);
                transition: width 60ms linear;
            }

            video {
                display: block;
                width: 100%;
                max-width: 360px;
                aspect-ratio: 4 / 3;
                object-fit: cover;
                border-radius: var(--radius-card);
                background: #000;
                /* A mirror, as every call app shows the reader to themselves. */
                transform: scaleX(-1);
            }
        `,
    ];

    /** Which check: the microphone's level or the camera's picture. */
    @property({ type: String }) kind: 'microphone' | 'camera' = 'microphone';
    /** Who owns a call's media, which decides what the picked id means. */
    @property({ type: String }) engine: MediaEngine | '' = '';
    /** The picked device's id, `""` for the system default. */
    @property({ type: String }) deviceId = '';
    /** The picked device's name, to find it among the browser's under the native engine. */
    @property({ type: String }) deviceName = '';

    @state() private running = false;
    @state() private error = '';
    /** The system default stands in for a pick the browser does not know by name. */
    @state() private fallback = false;
    /** 0..1, the microphone's level. */
    @state() private level = 0;
    @state() private metered = true;

    #stream: MediaStream | null = null;
    #audio: AudioContext | null = null;
    #frame = 0;

    #offPhoneLock: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.#offPhoneLock ??= onPhoneLock(() => this.stop());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offPhoneLock?.();
        this.#offPhoneLock = null;
        this.stop();
    }

    override willUpdate(changed: Map<string, unknown>) {
        // Another device picked while the check runs: open that one instead.
        if (this.running && (changed.has('deviceId') || changed.has('engine')) && changed.get('deviceId') !== undefined) {
            this.stop();
            void this.start();
        }
    }

    override render() {
        const mic = this.kind === 'microphone';
        const title = mic ? t('Test the microphone') : t('Test the camera');
        const sub = this.error
            ? t('Could not open it: {reason}', { reason: this.error })
            : this.running && this.fallback
              ? t('Tested with the system default; calls use the device picked above.')
              : mic
                ? t('Speak: the bar moves with your voice. Nothing is sent.')
                : t('Shows what the camera sees. Nothing is sent.');
        return html`<div class="head">
                <span class="text">
                    <span class="title">${title}</span>
                    <span class="sub ${this.error ? 'error' : ''}" role=${this.error ? 'alert' : nothing}>${sub}</span>
                </span>
                <button
                    type="button"
                    class="btn btn--quiet ${this.running ? 'stop' : 'start'}"
                    @click=${() => (this.running ? this.stop() : void this.start())}
                >
                    ${this.running ? t('Stop') : t('Start')}
                </button>
            </div>
            ${this.running && mic && this.metered
                ? html`<div class="meter" role="meter" aria-label=${t('Microphone level')} aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(this.level * 100)}>
                      <i style="width: ${Math.round(this.level * 100)}%"></i>
                  </div>`
                : nothing}
            ${this.running && !mic ? html`<video autoplay muted playsinline .srcObject=${this.#stream}></video>` : nothing}`;
    }

    /** Counts the starts and stops: a device that opens after its start was stopped, or left, is closed. */
    #run = 0;

    /** Opens the device and starts the bar or the picture. Public for the tests. */
    async start(): Promise<void> {
        const run = ++this.#run;
        this.error = '';
        const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
        if (!md?.getUserMedia) {
            this.error = t('this browser offers no camera or microphone here');
            return;
        }
        const mic = this.kind === 'microphone';
        const id = await this.#browserId(md);
        if (run !== this.#run) return;
        this.fallback = !!this.deviceId && !id;
        const pick: MediaTrackConstraints | boolean = id ? { deviceId: { exact: id } } : true;
        let stream: MediaStream;
        try {
            stream = await md.getUserMedia(mic ? { audio: pick } : { video: pick });
        } catch (err) {
            if (run === this.#run) this.error = refusal(err);
            return;
        }
        if (run !== this.#run) {
            for (const tr of stream.getTracks()) tr.stop();
            return;
        }
        this.#stream = stream;
        this.running = true;
        if (mic) this.#meter(stream);
    }

    /** Closes the device; the bar or the picture goes with it. */
    stop(): void {
        this.#run++;
        cancelAnimationFrame(this.#frame);
        this.#frame = 0;
        for (const tr of this.#stream?.getTracks() ?? []) tr.stop();
        this.#stream = null;
        void this.#audio?.close().catch(() => undefined);
        this.#audio = null;
        this.running = false;
        this.level = 0;
    }

    /** The browser's id for the pick: itself under `remote`, the same-named device under `native`. */
    async #browserId(md: MediaDevices): Promise<string> {
        if (!this.deviceId) return '';
        if (this.engine === 'remote') return this.deviceId;
        const want = this.kind === 'microphone' ? 'audioinput' : 'videoinput';
        try {
            const list = await md.enumerateDevices();
            return list.find((d) => d.kind === want && !!d.label && d.label === this.deviceName)?.deviceId ?? '';
        } catch {
            return '';
        }
    }

    #meter(stream: MediaStream) {
        const Ctx = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
        if (!Ctx) {
            this.metered = false;
            return;
        }
        try {
            const ctx = new Ctx();
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 1024;
            ctx.createMediaStreamSource(stream).connect(analyser);
            this.#audio = ctx;
            const buf = new Float32Array(analyser.fftSize);
            const tick = () => {
                analyser.getFloatTimeDomainData(buf);
                let sum = 0;
                for (const v of buf) sum += v * v;
                // RMS on a rough log scale, so speech fills most of the bar.
                const rms = Math.sqrt(sum / buf.length);
                this.level = Math.min(1, Math.max(0, 1 + Math.log10(rms + 1e-4) / 2.5));
                this.#frame = requestAnimationFrame(tick);
            };
            this.metered = true;
            tick();
        } catch {
            this.metered = false;
        }
    }
}

/** Why the device would not open, in words: the two common causes named, anything else as the engine put it. */
function refusal(err: unknown): string {
    const name = err instanceof Error || (err && typeof err === 'object' && 'name' in err) ? String((err as Error).name) : '';
    // WebKitGTK says "Invalid constraint" (an OverconstrainedError) when it has no such device at all.
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return t('no such device was found');
    if (name === 'NotAllowedError' || name === 'SecurityError') return t('access to it was refused');
    return err instanceof Error ? err.message || err.name : String(err);
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-device-test': AimDeviceTest;
    }
}
