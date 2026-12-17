import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { registerDialogMeta } from '../state/dialogs.js';
import { keyName } from '../state/device-names.js';
import { ownVerify, sessionLive, verifyEndText, type OwnOffer, type OwnSession, type OwnVerify } from '../state/own-verify.js';
import { shortFingerprint } from '../state/history-sync.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { sasEmoji, sasLead, sasStyles } from './sas-compare.js';
import { QrScanner } from './qr-scanner.js';
import { icon } from './icon.js';
import './fingerprint.js';
import './qr-code.js';
import './sheet.js';

/* Drawn by the shell, as the emoji verification of Matrix is; a popup always. */
registerDialogMeta('device-verify', { surfaces: ['modal'] });

type Tab = 'emoji' | 'qr' | 'fingerprint';

/**
 * The verification of one of the account's own devices
 * (`state/own-verify.ts`, libtacky's `verify`): "Verify your device", one
 * line naming the account by its whole JID (selectable, never cut), the
 * device's name, id and short key under it, and three ways to compare --
 * Emoji, QR code, Fingerprint -- as a segmented control. Emoji is hidden
 * while the other device cannot speak verify/0 (`manual`). Either match
 * ends it on both once both said so; a scan of the other's code ends it at
 * once. Done: the green shield, mutual or one way. Cancelled: why. Closing
 * it while it runs cancels it. With several devices to verify, the first
 * page lists them. A new device of ours (`omemo <NewDevice>`) is asked
 * here too, with Decline and Verify; Verify goes on in this window.
 */
@customElement('aim-device-verify')
export class AimDeviceVerify extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        sasStyles,
        css`
            :host {
                display: contents;
            }

            p {
                margin: 0 0 12px;
            }

            .account {
                color: var(--text-dim);
            }

            .account .jid {
                color: var(--text-primary);
                font-weight: 600;
                overflow-wrap: anywhere;
                user-select: text;
                -webkit-user-select: text;
                cursor: text;
            }

            .who {
                display: flex;
                gap: 10px;
                align-items: baseline;
                flex-wrap: wrap;
            }

            .fp,
            .id,
            .short {
                color: var(--text-dim);
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
            }

            .segmented.tabs {
                grid-template-columns: repeat(var(--tabs, 3), 1fr);
                margin-bottom: 14px;
            }

            .waiting {
                color: var(--text-dim);
            }

            .code {
                display: grid;
                justify-items: center;
                gap: 10px;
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

            .error {
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            .keys {
                display: grid;
                gap: 12px;
                margin-bottom: 12px;
            }

            .keys h3 {
                margin: 0 0 4px;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                font-weight: 600;
            }

            ul.devices {
                display: grid;
                gap: 8px;
                margin: 0;
                padding: 0;
                list-style: none;
            }

            ul.devices button {
                display: flex;
                width: 100%;
                gap: 10px;
                align-items: baseline;
                justify-content: space-between;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
                color: var(--text-primary);
                font: inherit;
                text-align: start;
                cursor: pointer;
            }

            ul.devices button:hover {
                background: var(--menu-hover);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;
    @state() private tab: Tab = 'emoji';
    @state() private camera: 'off' | 'on' | 'failed' = 'off';

    @query('video') private video!: HTMLVideoElement | null;

    #verify: OwnVerify | null = null;
    #off: (() => void) | undefined;
    /** The sid the tab was chosen for: a new session starts on its first tab again. */
    #tabFor = '';
    #scanner = new QrScanner(
        (text) => void this.#scanned(text),
        () => this.video,
    );

    override connectedCallback() {
        super.connectedCallback();
        this.#verify = ownVerify(this.store);
        this.#off = this.#verify.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#stopCamera();
    }

    override willUpdate() {
        const w = this.#verify?.window;
        const s = w?.sid ? this.#verify!.session(w.sid) : null;
        if (!s) {
            this.#tabFor = '';
            this.#stopCamera();
            return;
        }
        if (this.#tabFor !== s.sid) {
            this.#tabFor = s.sid;
            this.tab = s.state === 'manual' ? 'qr' : 'emoji';
            this.#stopCamera();
        }
        // The other device cannot speak verify/0: no emoji to compare.
        if (s.state === 'manual' && this.tab === 'emoji') this.tab = 'qr';
        if (!sessionLive(s)) this.#stopCamera();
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
        void this.rev;
        const v = this.#verify;
        const w = v?.window;
        if (!v || !w) return nothing;
        if (w.offer) return this.#offer(v, w.acc, w.offer);
        const s = w.sid ? v.session(w.sid) : null;
        if (!s) return this.#pick(v, w.acc);
        return html`<aim-sheet data-sheet="device-verify" data-state=${s.state} unasked=${s.role === 'responder' ? s.sid : ''} heading=${t('Verify your device')} @close=${() => this.#close()}>
            ${this.#account(t('Your other device on {jid}.'), s.acc)} ${this.#who(s.acc, s, s.fingerprint)} ${this.#body(v, s)}
        </aim-sheet>`;
    }

    /** The line that says whose device it is: the account's whole JID, selectable. */
    #account(words: string, acc: string) {
        const [before = '', after = ''] = words.split('{jid}');
        return html`<p class="account">${before}<span class="jid">${acc}</span>${after}</p>`;
    }

    /** The device: its name, its id (unless the name says it), its short key. */
    #who(acc: string, d: { device: number; label?: string; resource?: string }, fingerprint: string) {
        const row = this.#verify?.row(acc, d.device);
        const name = keyName(this.store, acc, acc, { ...d, label: d.label || row?.label || '', resource: d.resource || row?.resource || '' });
        return html`<p class="who">
            <strong class="name">${name}</strong>
            ${name.includes(String(d.device)) ? nothing : html`<span class="id">#${d.device}</span>`}
            <span class="short">${shortFingerprint(fingerprint)}</span>
        </p>`;
    }

    /** A new device of ours: Decline or Verify, which goes on here. */
    #offer(v: OwnVerify, acc: string, o: OwnOffer) {
        return html`<aim-sheet data-sheet="device-verify" data-state="offer" unasked=${`${acc} ${o.device}`} heading=${t('Verify your device')} @close=${() => this.#close()}>
            ${this.#account(t('A new device signed in to {jid}.'), acc)} ${this.#who(acc, o, o.fingerprint)}
            <button slot="actions" type="button" class="btn btn--danger decline" @click=${() => v.decline()}>${t('Decline')}</button>
            <button slot="actions" type="button" class="btn verify" ?disabled=${v.starting} @click=${() => void v.start(acc, o.device)}>${t('Verify')}</button>
        </aim-sheet>`;
    }

    /** Several devices to verify: which one. */
    #pick(v: OwnVerify, acc: string) {
        const list = v.devices(acc);
        return html`<aim-sheet data-sheet="device-verify" data-state="pick" heading=${t('Verify your device')} @close=${() => this.#close()}>
            ${this.#account(t('Your other devices on {jid}.'), acc)}
            <ul class="devices">
                ${list.map(
                    (d) => html`<li>
                        <button type="button" class="device" data-device=${d.device} ?disabled=${v.starting} @click=${() => void v.start(acc, d.device)}>
                            <strong class="name">${keyName(this.store, acc, acc, { device: d.device, label: d.label ?? '', resource: d.resource ?? '' })}</strong>
                            <span class="short">${shortFingerprint(d.fingerprint ?? '')}</span>
                        </button>
                    </li>`,
                )}
            </ul>
        </aim-sheet>`;
    }

    #body(v: OwnVerify, s: OwnSession) {
        if (s.state === 'done') {
            return html`${sasLead('done', s.mutual ? t('Devices verified') : t('Device verified'), 'end')}
                <button slot="actions" type="button" class="btn finish" @click=${() => this.#close()}>${t('Done')}</button>`;
        }
        if (s.state === 'cancelled') {
            return html`${sasLead('cancelled', verifyEndText(s), 'why')}
                <button slot="actions" type="button" class="btn finish" @click=${() => this.#close()}>${t('Close')}</button>`;
        }
        const tabs: Array<[Tab, string]> = [
            ...(s.state === 'manual' ? [] : [['emoji', t('Emoji')] as [Tab, string]]),
            ['qr', t('QR code')],
            ['fingerprint', t('Fingerprint')],
        ];
        return html`<div class="segmented tabs" role="tablist" style=${`--tabs: ${tabs.length}`}>
                ${tabs.map(
                    ([id, words]) =>
                        html`<button type="button" role="tab" class="tab tab-${id} ${this.tab === id ? 'on' : ''}" aria-selected=${this.tab === id} @click=${() => this.#pickTab(id)}>
                            ${words}
                        </button>`,
                )}
            </div>
            ${this.tab === 'emoji' ? this.#emoji(v, s) : this.tab === 'qr' ? this.#qr(v, s) : this.#fingerprint(v, s)}`;
    }

    #emoji(v: OwnVerify, s: OwnSession) {
        if (s.state === 'waiting') return html`<p class="waiting">${t('Open the app on the other device')}</p>`;
        if (s.confirmed) return html`<p class="waiting">${t('Waiting for the other device')}</p>`;
        const list = s.emoji.map((emoji, i) => ({ emoji, name: s.names[i] ?? '' }));
        return html`<p class="lead-line">${t('Compare the emoji on both devices')}</p>
            ${sasEmoji(list, t('Compare the emoji on both devices'))} ${this.#answers(v)}`;
    }

    #fingerprint(v: OwnVerify, s: OwnSession) {
        const keys = html`<div class="keys">
            <section class="mine">
                <h3>${t('This device')}</h3>
                <aim-fingerprint compact colored .value=${s.own_fingerprint} .ui=${this.store.ui}></aim-fingerprint>
            </section>
            <section class="theirs">
                <h3>${t('Other device')}</h3>
                <aim-fingerprint compact colored .value=${s.fingerprint} .ui=${this.store.ui}></aim-fingerprint>
            </section>
        </div>`;
        if (s.state === 'waiting') return html`${keys}<p class="waiting">${t('Open the app on the other device')}</p>`;
        if (s.confirmed) return html`${keys}<p class="waiting">${t('Waiting for the other device')}</p>`;
        return html`<p class="lead-line">${t('Compare the fingerprints on both devices')}</p>
            ${keys} ${this.#answers(v)}`;
    }

    #answers(v: OwnVerify) {
        return html`<button slot="actions" type="button" class="btn btn--danger mismatch" @click=${() => v.mismatch()}>${t("They don't match")}</button>
            <button slot="actions" type="button" class="btn match" @click=${() => v.confirm()}>${t('They match')}</button>`;
    }

    #qr(v: OwnVerify, s: OwnSession) {
        const scanning = this.camera === 'on';
        return html`<div class="code">
            ${s.uri
                ? html`<aim-qr-code .value=${s.uri}></aim-qr-code>
                      <p class="caption">${t('Scan this code on the other device')}</p>`
                : nothing}
            ${scanning ? html`<video muted playsinline autoplay></video>` : nothing}
            ${this.camera === 'failed'
                ? html`<p class="caption">${t('The camera could not be opened. Paste the code instead.')}</p>`
                : QrScanner.supported
                  ? nothing
                  : html`<p class="caption">${t('This browser cannot read a code off a camera. Paste the code instead.')}</p>`}
            ${!QrScanner.supported || this.camera === 'failed'
                ? html`<form class="paste" @submit=${this.#onPaste}>
                      <input type="text" name="code" placeholder="xmpp:…" aria-label=${t('The code as text')} />
                      <button class="btn btn--quiet" type="submit">${icon('check', 18)}<span class="sr-only">${t('Scan')}</span></button>
                  </form>`
                : nothing}
            ${v.scanError ? html`<p class="error" role="status">${v.scanError}</p>` : nothing}
        </div>
        ${QrScanner.supported && !scanning && this.camera !== 'failed'
            ? html`<button slot="actions" type="button" class="btn scan" @click=${() => void this.#startCamera()}>${t('Scan')}</button>`
            : nothing}`;
    }

    #pickTab(tab: Tab) {
        this.tab = tab;
        if (tab !== 'qr') this.#stopCamera();
    }

    #onPaste = (e: Event) => {
        e.preventDefault();
        const input = (e.currentTarget as HTMLFormElement).elements.namedItem('code') as HTMLInputElement | null;
        if (input?.value.trim()) void this.#scanned(input.value);
    };

    async #scanned(text: string) {
        const ok = await this.#verify?.scan(text);
        if (ok) this.#stopCamera();
    }

    async #startCamera() {
        const got = await this.#scanner.start();
        if (got !== 'stopped') this.camera = got;
    }

    #stopCamera() {
        this.#scanner.stop();
        if (this.camera === 'on') this.camera = 'off';
    }

    #close() {
        this.#stopCamera();
        this.#verify?.close();
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-device-verify': AimDeviceVerify;
    }
}
