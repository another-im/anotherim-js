import { LitElement, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { NO_ADDRESS, routeKind, routeProblem, sameRoute, type Route, type RouteKind } from '../state/route.js';

/** The `route-change` event's detail: the wire values. */
export type RouteChangeDetail = Route;

/**
 * How an account reaches its server: directly, through Tor, through I2P, or
 * through a SOCKS5 proxy, with one address field under each of the three
 * that need one (anotherim-qt's RouteChooser.qml, with I2P beside Tor). The
 * same choice at sign-in, at sign-up and on the account page, so an account
 * starts out on the route it keeps.
 *
 * Each choice has a field of its own, so switching back loses nothing
 * typed. `value` is what goes into libtacky's `proxy`, `tor` and `i2p`: the
 * active choice's text, trimmed ("" for Directly, and for Tor's or I2P's
 * default address; a proxy with no address is `NO_ADDRESS`, never the
 * direct route). `proxy`, `tor` and `i2p` take a route back (a stored
 * one); the choice follows them unless they are the value already on show.
 *
 * Drawn in the light DOM, so the host's own form styles dress the select,
 * the fields and the hint (the sign-in card's, the settings rows'). Fires
 * `route-change` (bubbling, detail `Route`) on every pick and keystroke;
 * Enter in a field submits the form around it, and fires `route-submit`
 * where there is none.
 */
@customElement('aim-route-chooser')
export class AimRouteChooser extends LitElement {
    @property({ type: String }) proxy = '';
    @property({ type: Boolean }) tor = false;
    @property({ type: Boolean }) i2p = false;
    @property({ type: Boolean }) disabled = false;
    /** The choice to start on where the route handed in is direct: a kind with its address still to give, or 'choose' for none yet. */
    @property({ type: String }) start: RouteKind | 'choose' = 'direct';

    /** Say what is wrong with the address under its field: the host tried to use the route. */
    @property({ type: Boolean }) told = false;

    @state() private kind: RouteKind | 'choose' = 'direct';
    @state() private torText = '';
    @state() private i2pText = '';
    @state() private proxyText = '';

    /** Set by `reset`: the next update takes the properties whole and drops what was typed. */
    #resync = true;

    protected override createRenderRoot() {
        return this;
    }

    /** The route as chosen: the wire's `proxy`, `tor` and `i2p`. */
    get value(): Route {
        switch (this.kind) {
            case 'tor':
                return { proxy: this.torText.trim(), tor: true, i2p: false };
            case 'i2p':
                return { proxy: this.i2pText.trim(), tor: false, i2p: true };
            case 'proxy':
                return { proxy: this.proxyText.trim() || NO_ADDRESS, tor: false, i2p: false };
            default:
                return { proxy: '', tor: false, i2p: false };
        }
    }

    /** The choice on show. */
    get route(): RouteKind | 'choose' {
        return this.kind;
    }

    /** Back to the properties' route, forgetting what was typed under the other choices (Cancel). */
    reset(): void {
        this.#resync = true;
        this.requestUpdate();
    }

    override willUpdate(changed: Map<PropertyKey, unknown>) {
        // Only a route handed in moves the choice: a pick of the reader's
        // re-renders before the host has the new value to hand back.
        const handed = changed.has('proxy') || changed.has('tor') || changed.has('i2p');
        if (!handed && !this.#resync) return;
        const given: Route = { proxy: this.proxy.trim(), tor: this.tor, i2p: !this.tor && this.i2p };
        if (!this.#resync && sameRoute(given, this.value)) return;
        if (this.#resync) {
            this.torText = '';
            this.i2pText = '';
            this.proxyText = '';
            this.#resync = false;
        }
        this.kind = routeKind(given);
        if (this.kind === 'direct') this.kind = this.start;
        if (this.kind === 'tor') this.torText = given.proxy;
        else if (this.kind === 'i2p') this.i2pText = given.proxy;
        else if (this.kind === 'proxy') this.proxyText = given.proxy === NO_ADDRESS ? '' : given.proxy;
    }

    override render() {
        const k = this.kind;
        return html`<div class="route-chooser" style="display: grid; gap: 8px; min-width: 0">
            <label class="label top" for="route-choice">${t('Connect')}</label>
            <select
                id="route-choice"
                class="route-choice"
                ?disabled=${this.disabled}
                .value=${k}
                @change=${(e: Event) => {
                    this.kind = (e.target as HTMLSelectElement).value as RouteKind;
                    this.#changed();
                }}
            >
                ${this.start === 'choose' ? html`<option value="choose" disabled ?selected=${k === 'choose'}>${t('Choose…')}</option>` : nothing}
                <option value="direct" ?selected=${k === 'direct'}>${t('Directly')}</option>
                <option value="tor" ?selected=${k === 'tor'}>${t('Through Tor')}</option>
                <option value="i2p" ?selected=${k === 'i2p'}>${t('Through I2P')}</option>
                <option value="proxy" ?selected=${k === 'proxy'}>${t('Through a SOCKS5 proxy')}</option>
            </select>
            ${k === 'tor'
                ? this.#field('route-tor', t("Tor's SOCKS port"), 'socks5://127.0.0.1:9050', this.torText, (v) => (this.torText = v))
                : nothing}
            ${k === 'i2p'
                ? this.#field('route-i2p', t("I2P's SOCKS port"), 'socks5://127.0.0.1:4447', this.i2pText, (v) => (this.i2pText = v))
                : nothing}
            ${k === 'proxy'
                ? this.#field('route-proxy', t('SOCKS5 proxy'), 'socks5://host:port', this.proxyText, (v) => (this.proxyText = v))
                : nothing}
            ${this.told && routeProblem(this.value, k) ? html`<p class="error route-problem" role="alert" style="margin: 0">${routeProblem(this.value, k)}</p>` : nothing}
            ${k !== 'direct' && k !== 'choose' ? html`<span class="hint route-hint">${this.#hint(k)}</span>` : nothing}
        </div>`;
    }

    #hint(k: RouteKind): string {
        switch (k) {
            case 'tor':
                return t(
                    'All traffic through Tor; calls are off. Port empty for system Tor or Orbot; Tor Browser uses 9150.',
                );
            case 'i2p':
                return t(
                    "All traffic through I2P; calls are off. Port empty for i2pd's proxy (4447); server by .i2p address.",
                );
            default:
                return t(
                    'All traffic through the proxy; calls are off. A login goes in as socks5://user:password@host:port.',
                );
        }
    }

    /** One address field: it can carry a login, so nothing suggests or corrects it. */
    #field(id: string, label: string, placeholder: string, value: string, set: (v: string) => void) {
        return html`<div class="field route-field" style="display: grid; gap: 4px; min-width: 0">
            <label class="label top" for=${id}>${label}</label>
            <input
                id=${id}
                class=${id}
                type="text"
                inputmode="url"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                placeholder=${placeholder}
                ?disabled=${this.disabled}
                .value=${value}
                @input=${(e: Event) => {
                    set((e.target as HTMLInputElement).value);
                    this.#changed();
                }}
                @keydown=${(e: KeyboardEvent) => {
                    // Inside a form Enter submits it as any field's does.
                    if (e.key !== 'Enter' || e.isComposing || (e.target as HTMLInputElement).form) return;
                    e.preventDefault();
                    this.dispatchEvent(new CustomEvent('route-submit', { bubbles: true, composed: true }));
                }}
            />
        </div>`;
    }

    #changed() {
        this.dispatchEvent(new CustomEvent<RouteChangeDetail>('route-change', { detail: this.value, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-route-chooser': AimRouteChooser;
    }
}
