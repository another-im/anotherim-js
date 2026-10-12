import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { storageControl, type StorageControl } from '../state/storage.js';
import { desktopKey, type DesktopKey } from '../state/desktop-key.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * The startup gate for local storage encryption, and the only usable thing on
 * screen while it stands: `StorageGate.qml`. With the store locked or a
 * migration pending, tacky has installed no other module, so anything else the
 * UI asked for would go unanswered.
 *
 * - `locked` asks for the passphrase;
 * - `pending-encrypt` sets one, with the no-recovery warning -- tacky keeps no
 *   escrow, so that sentence is the whole of the informed part of choosing;
 * - `pending-decrypt` only confirms: the passphrase is already in memory
 *   from the unlock that revealed the request.
 *
 * On Android a store with this device's key (`state/storage.ts`, "unlock
 * with this device") is opened with it first, once, and the passphrase is
 * asked for only when that fails.
 *
 * A migration can be abandoned (Cancel, `cancel_pending`) and retried in place
 * after a failure; a locked store cannot be walked past. The status itself is
 * the store's; this element only draws it and runs the actions.
 */
@customElement('aim-storage-gate')
export class AimStorageGate extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: grid;
                place-items: center;
                width: 100%;
                padding: var(--gutter);
                background: var(--background);
            }

            .card {
                display: grid;
                gap: 10px;
                width: min(380px, 100%);
                padding: 20px var(--gutter) 14px;
                border-radius: var(--radius-card);
                background: var(--surface);
                box-shadow: var(--shadow-sheet);
            }

            .title {
                display: flex;
                align-items: center;
                gap: 8px;
            }

            h2 {
                margin: 0;
                font-size: var(--font-size-large);
            }

            p {
                margin: 0;
            }

            .blurb {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .warning {
                font-size: 13px;
            }

            .why {
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            input[type='password'],
            input[type='text'] {
                width: 100%;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            label.check {
                display: flex;
                gap: 8px;
                align-items: center;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                cursor: pointer;
            }

            /* Drawn, not <progress>: WebKitGTK paints that with the GTK
               theme, which knows nothing of the palette. */
            .bar {
                height: 6px;
                border-radius: 3px;
                background: var(--field);
                overflow: hidden;
            }

            .bar span {
                display: block;
                height: 100%;
                background: var(--accent);
                transition: width 200ms;
            }

            .bar.indeterminate span {
                width: 30%;
                animation: slide 1.2s ease-in-out infinite;
            }

            @keyframes slide {
                from {
                    transform: translateX(-100%);
                }
                to {
                    transform: translateX(340%);
                }
            }

            .buttons {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
                margin-top: 4px;
            }

            .plain {
                color: var(--text-dim);
                text-align: center;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** The store's own word for why: `locked`, `pending-encrypt`, `pending-decrypt`, or "" before it answered. */
    @property({ type: String }) status = '';

    @state() private entry = '';
    /** Encrypting: the passphrase typed a second time, since no copy of it is kept anywhere. */
    @state() private again = '';
    @state() private reveal = false;
    @state() private rev = 0;

    #control: StorageControl | null = null;
    #off: (() => void) | undefined;
    /** The desktop app's kept device key, tried before the passphrase is asked for. */
    #key: DesktopKey | null = null;
    #offKey: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#control = storageControl(this.store);
        this.#off = this.#control.subscribe(() => this.rev++);
        this.#key = desktopKey(this.store);
        this.#offKey = this.#key.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#offKey?.();
    }

    override willUpdate(changed: Map<string, unknown>) {
        // A new question starts on an empty field.
        if (changed.has('status')) {
            this.entry = '';
            this.again = '';
        }
        // Before the first draw of a locked store, so the passphrase field
        // never flashes up for one this device opens.
        if (changed.has('status') && this.status === 'locked') void this.#control?.unlockWithDevice();
        // A locked store in the desktop app: the kept key first, once.
        if (this.status === 'locked') void this.#key?.unlockOnce();
    }

    override updated(changed: Map<string, unknown>) {
        if (changed.has('status')) this.renderRoot.querySelector<HTMLInputElement>('#pass')?.focus();
    }

    override render() {
        const c = this.#control;
        const s = this.status;
        const unlocking = s === 'locked';
        const encrypting = s === 'pending-encrypt';
        const decrypting = s === 'pending-decrypt';
        if (!c || (!unlocking && !encrypting && !decrypting) || (unlocking && (c.deviceTrying || this.#key?.trying))) {
            return html`<p class="plain">${t('Opening your message store…')}</p>`;
        }
        const why = c.error || (unlocking ? (this.#key?.error ?? '') : '');
        const wantsPassphrase = unlocking || encrypting;
        // Said once the second entry is as long as the first, not at every key.
        const mismatch = encrypting && this.again.length >= this.entry.length && this.again !== this.entry && this.again !== '';
        const title = unlocking ? t('Unlock local storage') : encrypting ? t('Enable encryption') : t('Remove encryption');
        const blurb = unlocking
            ? t('Your message store is locked. Enter your passphrase to unlock local storage.')
            : encrypting
              ? t('Everything stored on this device is about to be rewritten, encrypted. It can take a while.')
              : t('Local storage will be written back out as plaintext.');
        // A failed migration is worth another try in place: nothing live was
        // touched, so retrying starts from scratch.
        const go = c.error && !unlocking ? t('Retry') : unlocking ? t('Unlock') : encrypting ? t('Encrypt') : t('Remove encryption');
        return html`<form class="card" role="dialog" aria-modal="true" aria-label=${title} @submit=${this.#submit}>
            <div class="title">${icon(decrypting ? 'lockOpen' : 'lock', 22)}<h2>${title}</h2></div>
            ${encrypting
                ? html`<p class="warning">
                      ${t('There is no way to recover your data if you forget this passphrase.')}
                  </p>`
                : nothing}
            <p class="blurb">${blurb}</p>
            ${wantsPassphrase
                ? html`<label class="sr-only" for="pass">${t('Passphrase')}</label>
                      <input
                          id="pass"
                          type=${this.reveal ? 'text' : 'password'}
                          autocomplete=${encrypting ? 'new-password' : 'current-password'}
                          placeholder=${t('passphrase')}
                          ?disabled=${c.busy}
                          .value=${this.entry}
                          @input=${(e: Event) => (this.entry = (e.target as HTMLInputElement).value)}
                      />
                      ${encrypting
                          ? html`<label class="sr-only" for="again">${t('Repeat the passphrase')}</label>
                                <input
                                    id="again"
                                    type=${this.reveal ? 'text' : 'password'}
                                    autocomplete="new-password"
                                    placeholder=${t('Repeat the passphrase')}
                                    ?disabled=${c.busy}
                                    .value=${this.again}
                                    @input=${(e: Event) => (this.again = (e.target as HTMLInputElement).value)}
                                />
                                ${mismatch ? html`<p class="why" role="alert">${t('The two do not match yet.')}</p>` : nothing}`
                          : nothing}
                      <label class="check">
                          <input
                              type="checkbox"
                              class="reveal"
                              .checked=${this.reveal}
                              @change=${(e: Event) => (this.reveal = (e.target as HTMLInputElement).checked)}
                          />
                          ${t('Show passphrase')}
                      </label>`
                : nothing}
            ${why ? html`<p class="why" role="alert">${why}</p>` : nothing}
            ${c.busy && !unlocking ? this.#bar(c) : nothing}
            <div class="buttons">
                ${unlocking
                    ? nothing
                    : html`<button
                          type="button"
                          class="btn btn--quiet cancel"
                          ?disabled=${c.busy}
                          @click=${() => void c.cancelPending()}
                      >
                          ${t('Cancel')}
                      </button>`}
                <button type="submit" class="btn go ${unlocking || encrypting ? '' : 'btn--danger'}" ?disabled=${c.busy || (wantsPassphrase && !this.entry) || (encrypting && this.again !== this.entry)}>
                    ${go}
                </button>
            </div>
        </form>`;
    }

    /** Indeterminate until the first `<MigrateProgress>` names a total, since the file scan comes first. */
    #bar(c: StorageControl) {
        const total = c.progressTotal;
        if (total <= 0) return html`<div class="bar indeterminate" role="progressbar"><span></span></div>`;
        const pct = Math.min(100, Math.round((c.progressDone / total) * 100));
        return html`<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax=${total} aria-valuenow=${c.progressDone}>
            <span style="width:${pct}%"></span>
        </div>`;
    }

    #submit(e: Event) {
        e.preventDefault();
        const c = this.#control;
        if (!c || c.busy) return;
        const s = this.status;
        if ((s === 'locked' || s === 'pending-encrypt') && !this.entry) return;
        if (s === 'pending-encrypt' && this.again !== this.entry) return;
        if (s === 'locked') void c.unlock(this.entry);
        else if (s === 'pending-encrypt') void c.encrypt(this.entry);
        else if (s === 'pending-decrypt') void c.decrypt();
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-storage-gate': AimStorageGate;
    }
}
