import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { t } from '../../i18n/index.js';
import { coordinates } from '../../state/content.js';
import { TauriTransport } from '../../protocol/tauri-transport.js';
import { desktopOs } from '../../state/desktop-key.js';
import { androidShell, type AndroidShell } from '../../state/android-shell.js';
import { sharedStyles } from '../shared-styles.js';
import { formStyles } from '../form-styles.js';
import { icon } from '../icon.js';
import { registerDialog } from './registry.js';
import '../sheet.js';
import { errorText } from '../../state/observable.js';

/** One fix: where, and how near (metres, 0 when not told). */
export interface Fix {
    lat: number;
    lon: number;
    accuracy: number;
}

/**
 * Whether the platform can say where we are: what the attach menu's
 * Location asks before offering it. The Android app asks its shell (the
 * WebView's own geolocation is granted nothing there); elsewhere the page's.
 * Never the Linux app, whose WebKitGTK has it and whose shell grants it to no
 * page (app.rs, `connect_permission_request`).
 */
export function canLocate(
    nav: Partial<Pick<Navigator, 'geolocation' | 'userAgent'>> = globalThis.navigator ?? {},
    shell: Pick<AndroidShell, 'locate'> | null = androidShell(),
    tauri = TauriTransport.available(),
): boolean {
    if (shell) return typeof shell.locate === 'function';
    if (tauri && desktopOs(nav.userAgent ?? '') === 'linux') return false;
    return !!nav.geolocation && typeof nav.geolocation.getCurrentPosition === 'function';
}

/** The Android shell's fix (MainActivity.locate), through `__anotherLocation`. */
export function shellLocate(shell: Pick<AndroidShell, 'locate'>, win: { __anotherLocation?: (a: Record<string, unknown>) => void } = window as never, ms = 30_000): Promise<Fix> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            win.__anotherLocation = undefined;
            reject(new Error(t('Finding your location took too long.')));
        }, ms);
        win.__anotherLocation = (a) => {
            clearTimeout(timer);
            win.__anotherLocation = undefined;
            const lat = Number(a.lat);
            const lon = Number(a.lon);
            if (a.error === 'denied') reject(new Error(t('Location is turned off for this app.')));
            else if (a.error || !Number.isFinite(lat) || !Number.isFinite(lon)) reject(new Error(t('Your location could not be found.')));
            else resolve({ lat, lon, accuracy: Math.round(Number(a.accuracy) || 0) });
        };
        shell.locate?.();
    });
}

/** One fix from the platform, or the reason there is none, in words. */
export function locate(nav: Pick<Navigator, 'geolocation'> = navigator): Promise<Fix> {
    const shell = androidShell();
    if (shell?.locate) return shellLocate(shell);
    return new Promise((resolve, reject) => {
        nav.geolocation.getCurrentPosition(
            (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: Math.round(p.coords.accuracy || 0) }),
            (err) =>
                reject(
                    new Error(
                        err.code === 1
                            ? t('Location is turned off for this app.')
                            : err.code === 3
                              ? t('Finding your location took too long.')
                              : t('Your location could not be found.'),
                    ),
                ),
            { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 },
        );
    });
}

/**
 * "Location", from the composer's attach menu (content spec §1.4): one fix
 * from the platform, shown as a card with its accuracy, an optional name
 * and address for the place (libtacky's venue fields), and Send
 * (`message send_location`). No map, and no place picker; no live location
 * is sent from here.
 */
@customElement('aim-send-location')
export class AimSendLocation extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .fix {
                display: flex;
                gap: 10px;
                align-items: center;
                margin-bottom: 12px;
                padding: 10px;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .fix .glyph {
                color: var(--accent);
                flex: none;
            }

            .fix .where {
                display: flex;
                flex-direction: column;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    /** A fix given (the tests and the smoke); otherwise the platform is asked. */
    @property({ attribute: false }) given: Fix | null = null;

    @state() private fix: Fix | null = null;
    @state() private error = '';
    @state() private name = '';
    @state() private address = '';
    @state() private busy = false;

    override connectedCallback() {
        super.connectedCallback();
        if (this.given) {
            this.fix = this.given;
            return;
        }
        locate().then(
            (f) => (this.fix = f),
            (err: unknown) => (this.error = err instanceof Error ? err.message : String(err)),
        );
    }

    override render() {
        const f = this.fix;
        return html`<aim-sheet data-sheet="send-location" heading=${t('Send location')}>
            <form id="send-location" @submit=${this.#send}>
                ${f
                    ? html`<div class="fix">
                          <span class="glyph">${icon('mapPin', 24)}</span>
                          <span class="where">
                              <span class="coords">${coordinates(f.lat, f.lon)}</span>
                              ${f.accuracy ? html`<span class="dim small">${t('within {n} m', { n: f.accuracy })}</span>` : nothing}
                          </span>
                      </div>`
                    : this.error
                      ? nothing
                      : html`<p class="caption finding">${t('Finding where you are…')}</p>`}
                ${f
                    ? html`<label class="field">
                              <span>${t('Name of the place (optional)')}</span>
                              <input type="text" class="name" maxlength="256" .value=${this.name} @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)} />
                          </label>
                          <label class="field">
                              <span>${t('Address (optional)')}</span>
                              <input type="text" class="address" maxlength="256" .value=${this.address} @input=${(e: Event) => (this.address = (e.target as HTMLInputElement).value)} />
                          </label>`
                    : nothing}
                ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            </form>
            <button slot="actions" type="button" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="send-location" class="btn send" ?disabled=${!f || this.busy}>${t('Send')}</button>
        </aim-sheet>`;
    }

    #send = async (e: Event) => {
        e.preventDefault();
        const f = this.fix;
        if (!f || this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            await this.store.api.wire.message.send_location({
                acc: this.acc,
                jid: this.jid,
                lat: f.lat,
                lon: f.lon,
                ...(f.accuracy ? { accuracy: f.accuracy } : {}),
                ...(this.name.trim() ? { name: this.name.trim() } : {}),
                ...(this.address.trim() ? { address: this.address.trim() } : {}),
            });
            this.#close();
        } catch (err) {
            this.error = errorText(err);
        } finally {
            this.busy = false;
        }
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerDialog('send-location', { surfaces: ['modal'], width: '420px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const given = props.fix && typeof props.fix === 'object' ? (props.fix as Fix) : null;
    return html`<aim-send-location .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .given=${given}></aim-send-location>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-send-location': AimSendLocation;
    }
}
