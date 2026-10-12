import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { omemoDevices, settable, type OmemoDevices } from '../state/omemo.js';
import { icon } from './icon.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './qr-code.js';
import './sheet.js';

/*
 * Verifying OMEMO keys by QR code, as Conversations does: our own key as a
 * code for the other person to scan, and their code read off our camera (or
 * pasted, where there is no camera or no detector). A code is an XMPP URI
 * (XEP-0147) naming the account and one `omemo-sid-<device>=<fingerprint>`
 * per key, the shape Conversations and Dino write, so a code from either
 * verifies here and ours verifies there. A scanned key that matches one of
 * the contact's devices is set trusted; nothing else is touched.
 */

/** The URI our own code carries: the account and this device's key. */
export function omemoQrUri(jid: string, device: number, fingerprint: string): string {
    return `xmpp:${jid}?omemo-sid-${device}=${cleanHex(fingerprint)}`;
}

/** What a scanned code says: the bare JID and its keys by device id, or null for something else. */
export function parseOmemoQr(text: string): { jid: string; keys: Map<number, string> } | null {
    const m = /^xmpp:([^?]+)\?(.*)$/i.exec(text.trim());
    if (!m) return null;
    const address = decoded(m[1]!);
    if (address === null) return null;
    const jid = address.split('/')[0]!.toLowerCase();
    const keys = new Map<number, string>();
    for (const part of m[2]!.split(';')) {
        const kv = /^omemo-sid-(\d+)=([0-9a-f\s]+)$/i.exec(decoded(part) ?? '');
        if (kv) keys.set(Number(kv[1]), cleanHex(kv[2]!));
    }
    return keys.size ? { jid, keys } : null;
}

/** A percent-encoded piece of a code, or null where its escapes are broken (`%zz`, a lone `%`). */
function decoded(s: string): string | null {
    try {
        return decodeURIComponent(s);
    } catch {
        return null;
    }
}

function cleanHex(hex: string): string {
    return hex.replace(/\s+/g, '').toLowerCase();
}

/**
 * Apply a scanned code to a contact's devices: every device whose key the
 * code names is set trusted. Returns how many were, or -1 when the code is
 * somebody else's (a wrong JID), so the caller can say so.
 */
export function verifyScanned(d: OmemoDevices, contactJid: string, text: string): number {
    const parsed = parseOmemoQr(text);
    if (!parsed) return 0;
    if (parsed.jid !== contactJid.split('/')[0]!.toLowerCase()) return -1;
    let n = 0;
    for (const row of d.rows) {
        const fp = parsed.keys.get(row.device);
        if (!fp || fp !== cleanHex(row.fingerprint) || !settable(row)) continue;
        if (row.trust !== 'trusted') d.setTrust(row.device, 'trusted');
        n++;
    }
    return n;
}

@customElement('aim-verify-keys')
export class AimVerifyKeys extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 440px;
            }

            .card {
                justify-items: center;
                text-align: center;
            }

            aim-qr-code {
                width: 200px;
                height: 200px;
                border-radius: var(--radius-control);
                background: #fff;
                padding: 8px;
            }

            video {
                width: 100%;
                max-width: 280px;
                aspect-ratio: 1;
                object-fit: cover;
                border-radius: var(--radius-control);
                background: #000;
            }

            .paste {
                display: flex;
                gap: 8px;
                width: 100%;
            }

            .paste input {
                flex: 1;
                min-width: 0;
            }

            .result {
                margin: 0;
                font-weight: 600;
            }

            .result.bad {
                color: var(--negative);
            }

            .result.good {
                color: var(--positive);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The contact whose keys are verified. */
    @property({ type: String }) jid = '';
    /**
     * A code that came as a link (`xmpp:jid?omemo-sid-…`, app-shell's deep
     * link, asked about there): applied once the contact's keys are in.
     */
    @property({ type: String }) code = '';
    #codeApplied = false;

    @state() private camera: 'off' | 'on' | 'failed' = 'off';
    @state() private result = '';
    @state() private resultTone: 'good' | 'bad' | '' = '';
    @state() private rev = 0;

    @query('video') private video!: HTMLVideoElement | null;

    #devices: OmemoDevices | null = null;
    #own: OmemoDevices | null = null;
    #off: Array<() => void> = [];
    #stream: MediaStream | null = null;
    #detector: BarcodeDetectorLike | null = null;
    #ticker: ReturnType<typeof setInterval> | undefined;
    /** Bumped by every start and stop of the camera, so an open that lost the race drops its stream. */
    #cameraGen = 0;

    get canScan(): boolean {
        return 'BarcodeDetector' in globalThis && !!navigator.mediaDevices?.getUserMedia;
    }

    override connectedCallback() {
        super.connectedCallback();
        this.#devices = omemoDevices(this.store, this.acc, this.jid);
        this.#own = omemoDevices(this.store, this.acc, this.acc);
        this.#off.push(
            this.#devices.subscribe(() => {
                this.rev++;
                this.#applyCode();
            }),
            this.#own.subscribe(() => this.rev++),
        );
        this.#applyCode();
        if (this.canScan && !this.code) void this.#startCamera();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
        this.#stopCamera();
    }

    override updated() {
        const video = this.video;
        if (video && this.#stream && video.srcObject !== this.#stream) {
            video.srcObject = this.#stream;
            void video.play().catch(() => undefined);
        }
    }

    override render() {
        const own = this.#own;
        const mine = own?.ownFingerprint ? omemoQrUri(this.acc, own.ownDevice, own.ownFingerprint) : '';
        return html`<aim-sheet heading=${t('Verify keys')}>
            <section class="card mine">
                <h3>${t('Show this to them')}</h3>
                ${mine
                    ? html`<aim-qr-code .value=${mine}></aim-qr-code>
                          <p class="caption">${t('Scanning it on their device marks this device trusted there.')}</p>`
                    : html`<p class="caption">${t('This device gets its key once the account has connected.')}</p>`}
            </section>
            <section class="card theirs">
                <h3>${t('Scan theirs')}</h3>
                ${this.camera === 'on'
                    ? html`<video muted playsinline autoplay></video>`
                    : this.camera === 'failed'
                      ? html`<p class="caption">${t('The camera could not be opened. Paste the code instead.')}</p>`
                      : this.canScan
                        ? nothing
                        : html`<p class="caption">${t('This browser cannot read a code off a camera. Paste the code instead.')}</p>`}
                <form class="paste" @submit=${this.#onPaste}>
                    <input type="text" name="code" placeholder="xmpp:…?omemo-sid-…" aria-label=${t('The code as text')} />
                    <button class="btn btn--quiet" type="submit">${icon('check', 18)}<span class="sr-only">${t('Verify')}</span></button>
                </form>
                ${this.result ? html`<p class="result ${this.resultTone}" role="status">${this.result}</p>` : nothing}
            </section>
        </aim-sheet>`;
    }

    /** The link's code, once, as soon as there are keys to hold it against. */
    #applyCode() {
        if (!this.code || this.#codeApplied || !this.#devices?.rows.length) return;
        this.#codeApplied = true;
        this.accept(this.code);
    }

    #onPaste = (e: Event) => {
        e.preventDefault();
        const input = (e.currentTarget as HTMLFormElement).elements.namedItem('code') as HTMLInputElement | null;
        if (input?.value.trim()) this.accept(input.value);
    };

    /** A code, scanned or pasted: apply it and say what happened. */
    accept(text: string): void {
        const d = this.#devices;
        if (!d) return;
        const n = verifyScanned(d, this.jid, text);
        if (n > 0) {
            this.result = tn('{n} key verified', '{n} keys verified', n);
            this.resultTone = 'good';
            this.#stopCamera();
        } else if (n < 0) {
            this.result = t('That code belongs to someone else.');
            this.resultTone = 'bad';
        } else {
            this.result = t('No key of theirs matches that code.');
            this.resultTone = 'bad';
        }
    }

    async #startCamera() {
        const gen = ++this.#cameraGen;
        try {
            const Detector = (globalThis as unknown as { BarcodeDetector: BarcodeDetectorCtor }).BarcodeDetector;
            this.#detector = new Detector({ formats: ['qr_code'] });
            const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
            // Stopped, or started again, while the camera was being opened:
            // this stream is nobody's.
            if (!this.isConnected || gen !== this.#cameraGen) {
                for (const track of stream.getTracks()) track.stop();
                return;
            }
            this.#stream = stream;
            this.camera = 'on';
            this.#ticker = setInterval(() => void this.#tick(), 300);
        } catch {
            if (gen !== this.#cameraGen) return;
            this.#detector = null;
            this.camera = 'failed';
        }
    }

    async #tick() {
        const video = this.video;
        const detector = this.#detector;
        if (!video || !detector || video.readyState < 2) return;
        try {
            const codes = await detector.detect(video);
            const text = codes.find((c) => c.rawValue)?.rawValue;
            if (text && this.#stream) this.accept(text);
        } catch {
            // A frame the detector would not take; the next one may do.
        }
    }

    #stopCamera() {
        this.#cameraGen++;
        if (this.#ticker !== undefined) clearInterval(this.#ticker);
        this.#ticker = undefined;
        if (this.#stream) for (const track of this.#stream.getTracks()) track.stop();
        this.#stream = null;
        this.#detector = null;
        try {
            if (this.video) this.video.srcObject = null;
        } catch {
            // A video that never had a stream.
        }
        if (this.camera === 'on') this.camera = 'off';
    }
}

registerSheet('verify-keys', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-verify-keys
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .code=${String(props.code ?? '')}
    ></aim-verify-keys>`;
});

interface BarcodeDetectorLike {
    detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

declare global {
    interface HTMLElementTagNameMap {
        'aim-verify-keys': AimVerifyKeys;
    }
}
