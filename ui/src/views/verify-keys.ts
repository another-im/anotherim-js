import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { omemoDevices, settable, type OmemoDevices } from '../state/omemo.js';
import { icon } from './icon.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { QrScanner } from './qr-scanner.js';
import './qr-code.js';
import './sheet.js';
import { PQ_HFP_PARAM, PQ_SID_PARAM, SID_PARAM, isHybridHex, keyHex, ownPqFingerprint, sameKey, verifyHybrid } from '../protocol/omemo-pq.js';

/*
 * Verifying OMEMO keys by QR code, as Conversations does: our own key as a
 * code for the other person to scan, and their code read off our camera (or
 * pasted, where there is no camera or no detector). A code is an XMPP URI
 * (XEP-0147) naming the account and one `omemo-sid-<device>=<fingerprint>`
 * per key, the shape Conversations and Dino write, so a code from either
 * verifies here and ours verifies there. A scanned key that matches one of
 * the contact's devices is set trusted; nothing else is touched.
 *
 * PQ-OMEMO2 (§10.1): our code also carries `omemo-pq-sid-<device>` (the
 * same key: libtacky keeps one identity for every profile) and
 * `omemo-pq-hfp-<device>`, the hybrid fingerprint that commits to the
 * post-quantum key too. A scanned code with a hybrid fingerprint verifies
 * that device only once libtacky has matched it against the post-quantum
 * key (`omemo verify_hybrid`): the pinned one, or a fresh bundle's, which is
 * then pinned -- the one way a changed post-quantum identity is taken.
 * Without one, a scan verifies the classical key alone and the pin stays.
 *
 * A XEP-0434 Trust Message URI (`xmpp:jid?trust-message;…`, what libtacky's
 * `omemo trust_uri` gives, the shape XEP-0450 clients scan) is taken too:
 * libtacky reads and applies it (`omemo apply_trust_uri`), a key of a
 * device not listed yet kept for when it comes (interop #57).
 */

/**
 * The URI our own code carries: the account and this device's key; with
 * its hybrid fingerprint (`hybrid`, 128 hex) the PQ-OMEMO2 pair beside it
 * (§10.1: a client running both stacks emits both identity parameters).
 */
export function omemoQrUri(jid: string, device: number, fingerprint: string, hybrid = ''): string {
    const uri = `xmpp:${jid}?omemo-sid-${device}=${cleanHex(fingerprint)}`;
    const hfp = cleanHex(hybrid);
    if (!isHybridHex(hfp)) return uri;
    return `${uri};omemo-pq-sid-${device}=${keyHex(fingerprint)};omemo-pq-hfp-${device}=${hfp}`;
}

/**
 * What a scanned code says: the bare JID and its keys by device id, or null
 * for something else. `keys` are the `omemo-sid-` values; `pqKeys` the
 * `omemo-pq-sid-` ones, which a PQ-OMEMO2 reader prefers (§10.1); `hybrids`
 * each device's `omemo-pq-hfp-`, kept only for a device the code names a key
 * for, and never itself read as a key.
 */
export interface OmemoQr {
    jid: string;
    keys: Map<number, string>;
    pqKeys: Map<number, string>;
    hybrids: Map<number, string>;
}

export function parseOmemoQr(text: string): OmemoQr | null {
    const m = /^xmpp:([^?]+)\?(.*)$/i.exec(text.trim());
    if (!m) return null;
    const address = decoded(m[1]!);
    if (address === null) return null;
    const jid = address.split('/')[0]!.toLowerCase();
    const keys = new Map<number, string>();
    const pqKeys = new Map<number, string>();
    const hybrids = new Map<number, string>();
    // RFC 5122: split on `;`, then on the first `=`, and only then undo each side's escapes.
    for (const part of m[2]!.split(';')) {
        const eq = part.indexOf('=');
        if (eq < 0) continue;
        const name = decoded(part.slice(0, eq)) ?? '';
        const v = decoded(part.slice(eq + 1)) ?? '';
        if (!/^[0-9a-f\s]+$/i.test(v)) continue;
        const sid = SID_PARAM.exec(name);
        const pq = PQ_SID_PARAM.exec(name);
        const hfp = PQ_HFP_PARAM.exec(name);
        if (sid) keys.set(Number(sid[1]), cleanHex(v));
        else if (pq) pqKeys.set(Number(pq[1]), cleanHex(v));
        else if (hfp && isHybridHex(cleanHex(v))) hybrids.set(Number(hfp[1]), cleanHex(v));
    }
    // A hybrid fingerprint with no key of its device beside it is ignored.
    for (const device of [...hybrids.keys()]) if (!keys.has(device) && !pqKeys.has(device)) hybrids.delete(device);
    return keys.size || pqKeys.size ? { jid, keys, pqKeys, hybrids } : null;
}

/** The key a code names for a device: its `omemo-pq-sid-` before its `omemo-sid-` (§10.1). */
export function codeKey(qr: OmemoQr, device: number): string {
    return qr.pqKeys.get(device) ?? qr.keys.get(device) ?? '';
}

/** The JID a XEP-0434 Trust Message URI names, bare and lowercased; null for any other code. */
export function trustMessageJid(text: string): string | null {
    const m = /^xmpp:([^?]+)\?trust-message(?:;|$)/i.exec(text.trim());
    if (!m) return null;
    const address = decoded(m[1]!);
    return address === null ? null : address.split('/')[0]!.toLowerCase();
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
 * code names is set trusted -- but not one the code gives a hybrid
 * fingerprint for, which `verifyHybrids` verifies or leaves alone. Returns
 * how many were, or -1 when the code is somebody else's (a wrong JID), so
 * the caller can say so.
 */
export function verifyScanned(d: OmemoDevices, contactJid: string, text: string): number {
    const parsed = parseOmemoQr(text);
    if (!parsed) return 0;
    if (parsed.jid !== contactJid.split('/')[0]!.toLowerCase()) return -1;
    let n = 0;
    for (const row of d.rows) {
        if (parsed.hybrids.has(row.device)) continue;
        const fp = codeKey(parsed, row.device);
        const named = parsed.keys.get(row.device) ?? '';
        if (!fp || !settable(row)) continue;
        if (!sameKey(fp, row.fingerprint) && !(named && sameKey(named, row.fingerprint))) continue;
        if (row.trust !== 'trusted') d.setTrust(row.device, 'trusted');
        n++;
    }
    return n;
}

/** What `verifyHybrids` did: devices verified (or re-pinned and verified), and devices whose post-quantum key did not match. */
export interface HybridResult {
    verified: number;
    mismatched: number;
}

/**
 * The devices a code gives a hybrid fingerprint for, each handed to
 * libtacky (`omemo verify_hybrid`) with the key the code names: verified
 * only when the post-quantum key matches. A device of the code that the
 * contact's list does not hold is still asked about: libtacky fetches its
 * bundle. A failure counts as a mismatch: nothing was verified.
 */
export async function verifyHybrids(store: Store, acc: string, contactJid: string, text: string): Promise<HybridResult> {
    const parsed = parseOmemoQr(text);
    const out: HybridResult = { verified: 0, mismatched: 0 };
    if (!parsed || parsed.jid !== contactJid.split('/')[0]!.toLowerCase()) return out;
    for (const [device, hybrid] of parsed.hybrids) {
        try {
            const verdict = await verifyHybrid(store.api.wire, acc, parsed.jid, device, keyHex(codeKey(parsed, device)), hybrid);
            if (verdict === 'mismatch') out.mismatched++;
            else out.verified++;
        } catch {
            out.mismatched++;
        }
    }
    return out;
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
    /** This device's hybrid fingerprint (PQ-OMEMO2), "" until read or where there is none. */
    @state() private ownHybrid = '';

    @query('video') private video!: HTMLVideoElement | null;

    #devices: OmemoDevices | null = null;
    #own: OmemoDevices | null = null;
    #off: Array<() => void> = [];
    #scanner = new QrScanner(
        (text) => this.accept(text),
        () => this.video,
    );

    get canScan(): boolean {
        return QrScanner.supported;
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
        void this.#readOwnHybrid();
        if (this.canScan && !this.code) void this.#startCamera();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
        this.#stopCamera();
    }

    override updated() {
        const video = this.video;
        const stream = this.#scanner.stream;
        if (video && stream && video.srcObject !== stream) {
            video.srcObject = stream;
            void video.play().catch(() => undefined);
        }
    }

    override render() {
        const own = this.#own;
        const mine = own?.ownFingerprint ? omemoQrUri(this.acc, own.ownDevice, own.ownFingerprint, this.ownHybrid) : '';
        return html`<aim-sheet data-sheet="verify-keys" heading=${t('Verify keys')}>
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
                    <input type="text" name="code" placeholder="xmpp:…" aria-label=${t('The code as text')} />
                    <button class="btn btn--quiet" type="submit">${icon('check', 18)}<span class="sr-only">${t('Verify')}</span></button>
                </form>
                ${this.result ? html`<p class="result ${this.resultTone}" role="status">${this.result}</p>` : nothing}
            </section>
        </aim-sheet>`;
    }

    /** This device's hybrid fingerprint for our code; none (an older libtacky, no PQ identity yet) leaves the code classical. */
    async #readOwnHybrid(): Promise<void> {
        try {
            this.ownHybrid = await ownPqFingerprint(this.store.api.wire, this.acc);
        } catch {
            this.ownHybrid = '';
        }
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
        const tm = trustMessageJid(text);
        if (tm !== null) {
            if (tm !== this.jid.split('/')[0]!.toLowerCase()) this.#said(-1);
            else void this.#applyTrustMessage(text.trim());
            return;
        }
        const n = verifyScanned(d, this.jid, text);
        const qr = n < 0 ? null : parseOmemoQr(text);
        if (!qr?.hybrids.size) {
            this.#said(n);
            return;
        }
        void this.#applyHybrids(text, n);
    }

    /**
     * A code with hybrid fingerprints: those devices verified by libtacky,
     * only where the post-quantum key matches; `classical` the devices the
     * rest of the code verified already.
     */
    async #applyHybrids(text: string, classical: number): Promise<void> {
        const r = await verifyHybrids(this.store, this.acc, this.jid, text);
        if (r.mismatched && !r.verified) {
            this.result = t("The post-quantum key doesn't match. Nothing was verified.");
            this.resultTone = 'bad';
            return;
        }
        this.#said(classical + r.verified);
    }

    /** A XEP-0434 code, read and applied by libtacky: the keys it changed, or why not. */
    async #applyTrustMessage(uri: string): Promise<void> {
        try {
            const changed = await this.store.api.omemoApplyTrustUri(this.acc, uri);
            const n = Array.isArray(changed) ? changed.length : 0;
            if (n > 0) this.#said(n);
            else {
                // Kept for a device not listed yet, or the keys were verified already.
                this.result = t('Code accepted');
                this.resultTone = 'good';
                this.#stopCamera();
            }
        } catch {
            this.#said(0);
        }
    }

    /** What a code did: n keys verified, someone else's (-1), or none of theirs (0). */
    #said(n: number): void {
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
        const got = await this.#scanner.start();
        if (got !== 'stopped') this.camera = got;
    }

    #stopCamera() {
        this.#scanner.stop();
        if (this.camera === 'on') this.camera = 'off';
    }
}

registerDialog('verify-keys', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-verify-keys
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .code=${String(props.code ?? '')}
    ></aim-verify-keys>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-verify-keys': AimVerifyKeys;
    }
}
