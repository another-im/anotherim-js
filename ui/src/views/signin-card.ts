import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { SignInServer } from '../state/store.js';
import { accountsState, stateText } from '../state/accounts.js';
import { ssoLogin, type SsoLogin } from '../state/sso.js';
import { Registration } from '../state/registration.js';
import { oauthSignIn, type OAuthSignIn } from '../state/oauth-signin.js';
import { addressTarget, oauthReady, signInMethods, type SignInMethod } from '../state/signin-methods.js';
import type { AimDataForm } from './data-form.js';
import { validJid, validServer } from '../state/signin-methods.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import { DEFAULT_SERVER, edition, modules, type AuthSource } from '../edition.js';
import './data-form.js';
import './signin-qr.js';
import './signin-restore.js';

/**
 * The card's screens: the menu (the address and the ways in), and one
 * process screen per way in. `jabber` is "Sign in with options", the
 * password sign-in with the server by hand.
 */
export type SignInStage = 'menu' | 'oauth' | 'qr' | 'restore' | 'provider' | 'jabber' | 'sso' | 'register';

/** The `signed-in` event's detail: the account that connected. */
export interface SignedInDetail {
    acc: string;
}

/** A broker URL as the chooser names it: its host, the scheme and path dropped. */
export function brokerLabel(url: string): string {
    try {
        return new URL(url).host || url;
    } catch {
        return url;
    }
}

/** A username and a server make a bare JID; a username that is already one is kept. */
export function jidOf(username: string, server: string): string {
    const user = username.trim();
    if (user.includes('@')) return user;
    return `${user}@${server.trim().toLowerCase()}`;
}

export { validJid, validServer } from '../state/signin-methods.js';

/**
 * The one sign-in flow (README.md "Build-time knobs"), reworked on
 * 2026-10-12 ("rework our login screen"). The menu leads with the person's
 * address and *Continue*, which signs in on the server's own page (OAuth,
 * XEP-0493, `state/oauth-signin.ts`): the default way in. The provider the
 * address falls back to is named under it with *Change*. Then the other ways
 * in as buttons (`state/signin-methods.ts` decides which and in what order),
 * each a process screen in the same card with a Back arrow and a title:
 *
 * - **Sign in** (OAuth): the progress while the browser has the person, the
 *   code to paste where the page shows one (a browser tab), and, when the
 *   server offers no OAuth, a way to the password sign-in.
 * - **Sign in with a QR code** (`<aim-signin-qr>`) and **Restore a backup**
 *   (`<aim-signin-restore>`): a fresh install's only, not the sheet's.
 * - **Sign in through your organisation**: the broker (`state/sso.ts`),
 *   drawn only where one is configured (`SsoLogin.configured`).
 * - **Sign in with options** (`jabber`): the server chooser, the username
 *   with the server as its suffix, the password, the folds for a custom
 *   host, port, TLS and a WebSocket URL: the plain password sign-in, for
 *   legacy servers. The sign-in is `Store.signIn`; the outcome is watched
 *   here -- the connection's states while it runs, the banner on
 *   `auth-error` or `conn-error` (the account is removed again, so the same
 *   form corrects the password), `signed-in` on `connected`.
 * - **Change provider**: the server for sign-in and sign-up, another.im by
 *   default.
 * - **Create an account**: the server chooser, then the server's own
 *   registration form (XEP-0077, `state/registration.ts`) with a *Repeat
 *   password* check under it; a proof of work answers for the picture where
 *   the server offers both, unless the person asks for the picture.
 *
 * Events, bubbling and composed: `stage-change {stage}` whenever the screen
 * changes, `sign-in-pending {acc}` when a sign-in has been sent and is being
 * watched (the welcome screen stays up for it), `signed-in {acc}` when the
 * account connected, `sign-in-failed {acc, error}` when it did not, `back`
 * from the menu (only with `closable`, the add-account sheet's Back),
 * `sso-started` when a broker sign-in left for the browser, and the QR and
 * restore screens' `qr-login`, `invite` and `restore-backup`. The card owns
 * no accounts: the shell and the sheet decide what to do with the events.
 */
@customElement('aim-signin-card')
export class AimSignInCard extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: block;
            }

            /* The column only: the frame is the host's (welcome.ts's card, the
               add-account sheet), and formStyles' .card would draw a second
               box inside it. */
            .card {
                display: grid;
                gap: 12px;
                width: 100%;
                margin: 0;
                padding: 0;
                border: 0;
                background: none;
            }

            .head {
                display: grid;
                grid-template-columns: 36px 1fr 36px;
                align-items: center;
                min-height: 36px;
            }

            .head h2 {
                grid-column: 2;
                margin: 0;
                text-align: center;
                font-size: var(--font-size-large);
            }

            .back {
                grid-column: 1;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 36px;
                height: 36px;
                padding: 0;
                border: 0;
                border-radius: var(--radius-card);
                background: transparent;
                color: var(--text-primary);
                cursor: pointer;
            }

            .back:hover {
                background: var(--menu-hover);
            }

            .hint {
                margin: -4px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .way {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                width: 100%;
                min-height: 44px;
                padding: 10px 14px;
                border-radius: var(--radius-card);
                font-size: 15px;
                font-weight: 700;
            }

            .way.secondary {
                background: transparent;
                border: var(--hairline-width) solid var(--accent);
                color: var(--text-primary);
            }

            .way.secondary:hover {
                background: var(--menu-hover);
            }

            .or {
                margin: 0;
                color: var(--text-dim);
                text-align: center;
                font-size: var(--font-size-small);
            }

            .banner {
                margin: 0;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--negative);
                background: color-mix(in srgb, var(--negative) 12%, transparent);
                color: var(--negative);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .status {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            label.top {
                display: block;
                margin-bottom: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .field {
                margin: 0;
            }

            input,
            select {
                width: 100%;
                padding: 10px 12px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            input[aria-invalid='true'] {
                border-color: var(--negative);
            }

            /* The username with the server as a suffix inside the box. */
            .with-suffix {
                display: flex;
                align-items: center;
                padding-right: 12px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .with-suffix input {
                flex: 1;
                min-width: 0;
                border: 0;
                background: transparent;
            }

            .with-suffix .suffix {
                color: var(--text-dim);
                white-space: nowrap;
            }

            .disclosure {
                margin: 0;
                padding: 0;
                border: 0;
                background: none;
                color: var(--accent);
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
                text-align: center;
            }

            .row {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 12px;
            }

            .go {
                width: 100%;
                min-height: 44px;
                border-radius: var(--radius-card);
                font-size: 15px;
                font-weight: 700;
            }

            .link-row {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 6px;
            }

            .quiet {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .quiet b {
                color: var(--accent);
                cursor: pointer;
            }

            /* The menu without a Back: the title alone, centred. */
            .menu .head h2 {
                grid-column: 1 / -1;
            }

            .menu .head:has(.back) h2 {
                grid-column: 2;
            }

            .oauth-form,
            .oauth-code,
            .provider {
                display: grid;
                gap: 10px;
            }

            .oauth-hint {
                margin: 0;
            }

            .provider-line {
                display: flex;
                flex-wrap: wrap;
                align-items: baseline;
                justify-content: center;
                gap: 4px 8px;
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .provider-line b {
                color: var(--text-primary);
                overflow-wrap: anywhere;
            }

            .or {
                display: flex;
                align-items: center;
                gap: 10px;
            }

            .or::before,
            .or::after {
                content: '';
                flex: 1;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .way .icon {
                flex: none;
            }

            .who {
                margin: 0;
                text-align: center;
                font-weight: 600;
                overflow-wrap: anywhere;
            }

            .notice {
                margin: 0;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--background2);
                font-size: var(--font-size-small);
                line-height: 1.4;
                text-align: center;
            }

            .choices {
                display: grid;
                gap: 8px;
            }

            .choice {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 10px 12px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                cursor: pointer;
            }

            .choice:has(input:checked) {
                border-color: var(--accent);
            }

            .choice input {
                width: auto;
                margin: 0;
                padding: 0;
                accent-color: var(--accent);
            }

            .choice span {
                display: grid;
                gap: 2px;
            }

            .choice small {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .pow-note {
                text-align: start;
                line-height: 1.4;
            }
        `,
    ];

    /** The store, for the sign-in, the broker and the sign-up; a card without one only draws. */
    @property({ attribute: false }) store: Store | null = null;
    /** The buttons of the menu, in order; the build's unless the host narrows them. */
    @property({ attribute: false }) sources: readonly AuthSource[] = edition.sources;
    /** The screen up; the host may open the card on a process screen (`add-account` on Create an account). */
    @property({ type: String }) stage: SignInStage = 'menu';
    /** In a sheet: the menu gets a Back arrow of its own that fires `back`, and the title says "Add an account". */
    @property({ type: Boolean }) closable = false;
    /**
     * A server to start on, from a link (`xmpp:host?register`): chosen in
     * the server chooser when it arrives, which the user may still change.
     */
    @property({ type: String }) presetServer = '';
    /** The restore screen's refusal, in the backend's words; the owner's (the welcome screen's). */
    @property({ type: String }) restoreError = '';
    /** True while a restore runs. */
    @property({ type: Boolean }) restoreBusy = false;

    /** The menu's address field: an address, a name at the provider, or a server. */
    @state() private address = '';
    @state() private addressProblem = '';
    /** The code a server's page showed, for the out-of-band OAuth redirect. */
    @state() private oauthCode = '';
    @state() private server = DEFAULT_SERVER;
    @state() private otherServer = false;
    @state() private serverText = '';
    @state() private username = '';
    @state() private password = '';
    @state() private repeat = '';
    @state() private customServer = false;
    @state() private serverHost = '';
    @state() private serverPort = '';
    @state() private directTls = false;
    @state() private websocketUrl = '';
    /** "Another broker…" once touched; until then it follows the stored setting. */
    @state() private otherBroker: boolean | null = null;
    @state() private brokerText: string | null = null;
    /** The account whose sign-in is being watched, '' when none. */
    @state() private pending = '';
    @state() private error = '';
    @state() private formProblem = '';
    /** The server's form has every required field answered (`<aim-data-form>.complete`). */
    @state() private formComplete = false;
    @state() private rev = 0;

    #offAccounts: (() => void) | undefined;
    #offSso: (() => void) | undefined;
    #offOAuth: (() => void) | undefined;
    #offOAuthDone: (() => void) | undefined;
    #reg: Registration | null = null;
    #offReg: (() => void) | undefined;
    #signedUp = false;
    /** The account being watched is one this card's sign-up just made. */
    #watchingSignUp = false;

    /** The server the chooser names: the default, or the one typed. */
    get chosenServer(): string {
        return this.otherServer ? this.serverText.trim().toLowerCase() : this.server;
    }

    /** The account a sign-in is being watched for, for the host. */
    get pendingAccount(): string {
        return this.pending;
    }

    override willUpdate(changed: Map<PropertyKey, unknown>) {
        if (changed.has('presetServer') && this.presetServer) {
            const host = this.presetServer.trim().toLowerCase();
            this.otherServer = host !== DEFAULT_SERVER;
            if (this.otherServer) this.serverText = host;
            else this.server = host;
        }
        if (this.store && !this.#offAccounts) this.#offAccounts = accountsState(this.store).subscribe(() => this.#watch());
        if (this.store && !this.#offSso && edition.auth.sso) this.#offSso = ssoLogin(this.store).subscribe(() => this.rev++);
        if (this.store && !this.#offOAuth && edition.auth.password) {
            const o = oauthSignIn(this.store);
            this.#offOAuth = o.subscribe(() => this.rev++);
            // The account is libtacky's now (added and enabled by oauth_finish):
            // watched like any sign-in, so the screen shows its connection.
            this.#offOAuthDone = o.onSignedIn((jid) => {
                if (this.stage !== 'oauth') return;
                this.pending = jid;
                this.#emit('sign-in-pending', { acc: jid });
                this.#watch();
            });
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offAccounts?.();
        this.#offAccounts = undefined;
        this.#offSso?.();
        this.#offSso = undefined;
        this.#offOAuth?.();
        this.#offOAuth = undefined;
        this.#offOAuthDone?.();
        this.#offOAuthDone = undefined;
        this.#dropRegistration();
    }

    /**
     * A step back from the host (Esc, the Android back gesture): a way in's
     * screen goes back to the menu, as its Back arrow does. False on the
     * menu, or while a sign-in is under way -- the host closes then.
     */
    back(): boolean {
        if (this.stage === 'menu' || this.pending) return false;
        this.#back();
        return true;
    }

    /** Open a screen; the host hears of it. */
    open(stage: SignInStage): void {
        if (this.stage === stage) return;
        if (stage !== 'register') this.#dropRegistration();
        this.stage = stage;
        this.error = '';
        this.formProblem = '';
        this.dispatchEvent(new CustomEvent('stage-change', { detail: { stage }, bubbles: true, composed: true }));
    }

    override render() {
        switch (this.stage) {
            case 'oauth':
                return this.#screen(t('Sign in'), this.#oauthScreen());
            case 'qr':
                return this.#screen(
                    t('Sign in with a QR code'),
                    html`<aim-signin-qr></aim-signin-qr>`,
                );
            case 'restore':
                return this.#screen(
                    t('Restore a backup'),
                    html`<aim-signin-restore .error=${this.restoreError} ?busy=${this.restoreBusy}></aim-signin-restore>`,
                );
            case 'provider':
                return this.#screen(t('Change provider'), this.#providerScreen());
            case 'jabber':
                return this.#screen(t('Sign in with options'), this.#jabber());
            case 'sso':
                return this.#screen(t('Sign in through your organisation'), this.#ssoScreen());
            case 'register':
                return this.#screen(t('Create an account'), this.#register());
            default:
                return this.#menu();
        }
    }

    // ---- the menu ---------------------------------------------------------

    /** The ways in this card draws on its menu (`state/signin-methods.ts`). */
    get methods(): SignInMethod[] {
        const has = (src: AuthSource) => this.sources.includes(src);
        const sso = this.#sso;
        return signInMethods({
            password: has('xmpp') && edition.auth.password,
            modern: has('xmpp') && edition.auth.modern,
            sso: has('sso') && edition.auth.sso,
            brokerConfigured: sso?.configured ?? edition.brokerNamed,
            backup: modules.backup,
            closable: this.closable,
        });
    }

    #menu() {
        const ways = this.methods;
        const has = (m: SignInMethod) => ways.includes(m);
        const others = ways.filter((m) => m !== 'oauth' && m !== 'register');
        const provider = this.chosenServer || DEFAULT_SERVER;
        return html`<div class="card menu" role="group" aria-label=${t('Ways in')}>
            <div class="head">
                ${this.closable
                    ? html`<button type="button" class="back" aria-label=${t('Back')} @click=${() => this.#emit('back', {})}>
                          ${icon('arrowBack', 20)}
                      </button>`
                    : nothing}
                <h2>${this.closable ? t('Add an account') : t('Sign in')}</h2>
            </div>
            ${has('oauth')
                ? html`<form class="oauth-form" @submit=${this.#onOAuth}>
                          <div class="field">
                              <label class="top" for="address">${t('Your address')}</label>
                              <input
                                  id="address"
                                  type="text"
                                  inputmode="email"
                                  autocomplete="username"
                                  autocapitalize="off"
                                  spellcheck="false"
                                  placeholder=${t('name@{server}', { server: provider })}
                                  aria-invalid=${this.addressProblem ? 'true' : 'false'}
                                  .value=${this.address}
                                  @input=${(e: Event) => {
                                      this.address = (e.target as HTMLInputElement).value;
                                      this.addressProblem = '';
                                  }}
                              />
                          </div>
                          ${this.addressProblem ? html`<p class="banner" role="alert">${this.addressProblem}</p>` : nothing}
                          <button type="submit" class="btn go oauth-go" ?disabled=${!this.address.trim()}>${t('Continue')}</button>
                          <p class="hint oauth-hint">${t('You type your password on your provider’s own page, not here.')}</p>
                      </form>
                      <p class="provider-line">
                          <span>${t('Provider')}</span>
                          <b class="provider-name">${provider}</b>
                          <button type="button" class="disclosure change-provider" @click=${() => this.open('provider')}>
                              ${t('Change')}
                          </button>
                      </p>`
                : nothing}
            ${has('oauth') && others.length ? html`<p class="or"><span>${t('or')}</span></p>` : nothing}
            ${others.map((m) => this.#wayButton(m, !has('oauth')))}
            ${has('register')
                ? html`<p class="quiet">
                      ${t("Don't have a chat account?")}
                      <b class="register" role="button" tabindex="0" @click=${() => this.open('register')}
                          @keydown=${(e: KeyboardEvent) => {
                              if (e.key === 'Enter' || e.key === ' ') this.open('register');
                          }}>${t('Create an account')}</b>
                  </p>`
                : nothing}
            ${ways.every((m) => m === 'restore') ? html`<p class="hint">${t('This build offers no way to add an account here.')}</p>` : nothing}
        </div>`;
    }

    /** One of the ways in beside the address, as a button; the first is filled when there is no address field. */
    #wayButton(m: SignInMethod, lead: boolean) {
        const cls = `btn way ${lead ? '' : 'secondary'}`;
        switch (m) {
            case 'qr':
                return html`<button type="button" class="${cls} qr" @click=${() => this.open('qr')}>
                    ${icon('qrScan', 18)} ${t('Sign in with a QR code')}
                </button>`;
            case 'restore':
                return html`<button type="button" class="${cls} restore" @click=${() => this.open('restore')}>
                    ${icon('hardDrive', 18)} ${t('Restore a backup')}
                </button>`;
            case 'sso':
                return html`<button type="button" class="${cls} sso" @click=${() => this.open('sso')}>
                    ${icon('group', 18)} ${t('Sign in through your organisation')}
                </button>`;
            case 'options':
                return html`<button type="button" class="${cls} jabber" @click=${() => this.#openOptions()}>
                    ${icon('tune', 18)} ${t('Sign in with options')}
                </button>`;
            default:
                return nothing;
        }
    }

    /** "Sign in with options", with the name from the address field carried over. */
    #openOptions() {
        const target = addressTarget(this.address, this.chosenServer || DEFAULT_SERVER);
        if (target.kind === 'account' && !this.username) {
            this.username = target.jid.slice(0, target.jid.indexOf('@'));
            this.#useServer(target.domain);
        } else if (target.kind === 'server') {
            this.#useServer(target.domain);
        }
        this.open('jabber');
    }

    /** Make `domain` the provider: the default, or "Another server…" with it typed. */
    #useServer(domain: string) {
        const host = domain.trim().toLowerCase();
        this.otherServer = host !== DEFAULT_SERVER;
        if (this.otherServer) this.serverText = host;
        else this.server = host;
    }

    // ---- Sign in (OAuth) ----------------------------------------------------

    get #oauth(): OAuthSignIn | null {
        return this.store && edition.auth.password ? oauthSignIn(this.store) : null;
    }

    #onOAuth = (e: Event) => {
        e.preventDefault();
        const o = this.#oauth;
        if (!o) return;
        const provider = this.chosenServer || DEFAULT_SERVER;
        const target = addressTarget(this.address, provider);
        if (target.kind === 'none') {
            this.addressProblem = t('That is not an address. It looks like name@{server}.', { server: provider });
            return;
        }
        if (!oauthReady(target)) {
            this.addressProblem = t('Add your name to the address: name@{server}.', { server: target.domain });
            return;
        }
        if (target.kind !== 'account') return;
        this.addressProblem = '';
        this.oauthCode = '';
        this.open('oauth');
        void o.start(target.jid);
    };

    #oauthScreen() {
        const o = this.#oauth;
        if (!o) return html`<p class="hint">${t('This sign-in needs the backend.')}</p>`;
        const acc = o.account;
        const server = acc.slice(acc.indexOf('@') + 1);
        if (this.pending) {
            return html`<div class="card oauth">
                <p class="who">${acc}</p>
                <p class="status" role="status">${this.#connecting()}</p>
            </div>`;
        }
        const again = html`<button type="button" class="disclosure again" @click=${() => o.reopen()}>
            ${t('Open the sign-in page again')}
        </button>`;
        const toPassword = html`<button type="button" class="btn way secondary to-password" @click=${() => this.#openOptions()}>
            ${t('Sign in with a password')}
        </button>`;
        let body: TemplateResult;
        switch (o.stage) {
            case 'asking':
                body = html`<p class="status" role="status">${t('Asking {server} how to sign in…', { server })}</p>
                    <button type="button" class="btn btn--quiet oauth-cancel" @click=${() => this.#back()}>${t('Cancel')}</button>`;
                break;
            case 'browser':
                body = html`<p class="status" role="status">
                        ${t('Finish signing in on your provider’s page in the browser, then come back here.')}
                    </p>
                    <div class="link-row">
                        ${again}
                        <button type="button" class="btn btn--quiet oauth-cancel" @click=${() => this.#back()}>${t('Cancel')}</button>
                    </div>`;
                break;
            case 'code':
                body = html`<p class="status">${t('Sign in on the page that opened, then paste the code it shows.')}</p>
                    <form class="oauth-code" @submit=${(e: Event) => {
                        e.preventDefault();
                        void o.submitCode(this.oauthCode);
                    }}>
                        <div class="field">
                            <label class="top" for="oauth-code">${t('Code')}</label>
                            <input
                                id="oauth-code"
                                type="text"
                                autocomplete="one-time-code"
                                autocapitalize="off"
                                spellcheck="false"
                                .value=${this.oauthCode}
                                @input=${(e: Event) => (this.oauthCode = (e.target as HTMLInputElement).value)}
                            />
                        </div>
                        <button type="submit" class="btn go code-go" ?disabled=${!this.oauthCode.trim()}>${t('Sign in')}</button>
                    </form>
                    <div class="link-row">${again}</div>`;
                break;
            case 'finishing':
            case 'done':
                body = html`<p class="status" role="status">${t('Signing in…')}</p>`;
                break;
            case 'unsupported':
                body = html`<p class="notice unsupported">
                        ${t('{server} does not offer signing in on its own page. Sign in with your password instead.', { server })}
                    </p>
                    ${o.error ? html`<p class="hint why">${o.error}</p>` : nothing}
                    ${toPassword}`;
                break;
            case 'error':
                body = html`<p class="banner" role="alert">${o.error}</p>
                    <button type="button" class="btn go oauth-retry" @click=${() => void o.start(acc)}>${t('Try again')}</button>
                    ${toPassword}`;
                break;
            default:
                body = html``;
        }
        return html`<div class="card oauth">
            <p class="who">${acc}</p>
            ${body}
        </div>`;
    }

    // ---- Change provider ----------------------------------------------------

    #providerScreen() {
        const ok = !this.otherServer || validServer(this.serverText);
        return html`<form class="card provider" @submit=${(e: Event) => {
            e.preventDefault();
            if (ok) this.open('menu');
        }}>
            <p class="hint">${t('Your provider is the server your account lives on. Signing in and new accounts go to it.')}</p>
            <div class="choices" role="radiogroup" aria-label=${t('Provider')}>
                <label class="choice">
                    <input
                        type="radio"
                        name="provider"
                        value="default"
                        .checked=${!this.otherServer}
                        @change=${() => {
                            this.otherServer = false;
                            this.server = DEFAULT_SERVER;
                        }}
                    />
                    <span><b>${DEFAULT_SERVER}</b><small>${t('Recommended')}</small></span>
                </label>
                <label class="choice">
                    <input
                        type="radio"
                        name="provider"
                        value="other"
                        .checked=${this.otherServer}
                        @change=${() => {
                            this.otherServer = true;
                            void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('#provider-name')?.focus());
                        }}
                    />
                    <span><b>${t('Another provider')}</b><small>${t('Any XMPP server')}</small></span>
                </label>
            </div>
            ${this.otherServer
                ? html`<div class="field">
                      <label class="top" for="provider-name">${t('Server name')}</label>
                      <input
                          id="provider-name"
                          type="text"
                          inputmode="url"
                          autocomplete="off"
                          autocapitalize="off"
                          spellcheck="false"
                          placeholder="example.org"
                          aria-invalid=${this.serverText.trim() && !validServer(this.serverText) ? 'true' : 'false'}
                          .value=${this.serverText}
                          @input=${(e: Event) => (this.serverText = (e.target as HTMLInputElement).value)}
                      />
                  </div>`
                : nothing}
            <button type="submit" class="btn go provider-go" ?disabled=${!ok}>${t('Use this provider')}</button>
        </form>`;
    }

    #screen(title: string, body: TemplateResult) {
        return html`<div class="card screen">
            <div class="head">
                <button type="button" class="back" aria-label=${t('Back')} @click=${this.#back}>${icon('arrowBack', 20)}</button>
                <h2>${title}</h2>
            </div>
            ${this.error ? html`<p class="banner" role="alert">${this.error}</p>` : nothing}
            ${body}
        </div>`;
    }

    #back = () => {
        if (this.pending) return;
        const sso = this.#sso;
        if (sso?.busy) sso.cancel();
        const o = this.#oauth;
        if (this.stage === 'oauth' && o && o.stage !== 'idle') o.cancel();
        this.open('menu');
    };

    // ---- the server chooser -----------------------------------------------

    #serverChooser(disabled = false) {
        return html`<div class="field">
            <label class="top" for="server">${t('Server')}</label>
            <select
                id="server"
                ?disabled=${disabled}
                @change=${(e: Event) => {
                    const v = (e.target as HTMLSelectElement).value;
                    this.otherServer = v === '*';
                    if (!this.otherServer) this.server = v;
                    this.error = '';
                }}
            >
                <option value=${DEFAULT_SERVER} ?selected=${!this.otherServer}>${DEFAULT_SERVER}</option>
                <option value="*" ?selected=${this.otherServer}>${t('Another server…')}</option>
            </select>
        </div>
        ${this.otherServer
            ? html`<div class="field">
                  <label class="top" for="server-name">${t('Server name')}</label>
                  <input
                      id="server-name"
                      type="text"
                      inputmode="url"
                      autocomplete="off"
                      autocapitalize="off"
                      spellcheck="false"
                      placeholder="example.org"
                      ?disabled=${disabled}
                      aria-invalid=${this.serverText.trim() && !validServer(this.serverText) ? 'true' : 'false'}
                      .value=${this.serverText}
                      @input=${(e: Event) => (this.serverText = (e.target as HTMLInputElement).value)}
                  />
              </div>`
            : nothing}`;
    }

    // ---- Log in with Jabber -------------------------------------------------

    #jabber() {
        const busy = !!this.pending;
        const server = this.chosenServer;
        const jid = jidOf(this.username, server);
        const ready = !busy && validServer(server) && this.username.trim() !== '' && validJid(jid) && this.password !== '';
        return html`<form class="jabber" @submit=${this.#onJabber}>
            <div class="card">
                <p class="hint">${t('The password sign-in, with the server named by hand: for servers that do not offer signing in on their own page.')}</p>
                ${this.#serverChooser(busy)}
                <div class="field">
                    <label class="top" for="username">${t('Username')}</label>
                    <span class="with-suffix">
                        <input
                            id="username"
                            type="text"
                            inputmode="email"
                            autocomplete="username"
                            autocapitalize="off"
                            spellcheck="false"
                            placeholder=${t('Username')}
                            required
                            ?disabled=${busy}
                            .value=${this.username}
                            @input=${(e: Event) => {
                                this.username = (e.target as HTMLInputElement).value;
                                this.error = '';
                            }}
                        />
                        ${this.username.includes('@') ? nothing : html`<span class="suffix">@${server || DEFAULT_SERVER}</span>`}
                    </span>
                </div>
                <div class="field">
                    <label class="top" for="pw">${t('Password')}</label>
                    <input
                        id="pw"
                        type="password"
                        autocomplete="current-password"
                        placeholder=${t('Password')}
                        required
                        ?disabled=${busy}
                        .value=${this.password}
                        @input=${(e: Event) => {
                            this.password = (e.target as HTMLInputElement).value;
                            this.error = '';
                        }}
                    />
                </div>
                ${this.#customServerFold(busy)}
                <button type="submit" class="btn go login" ?disabled=${!ready}>
                    ${busy ? this.#connecting() : t('Log in')}
                </button>
                ${busy ? html`<p class="status" role="status">${this.#connecting()}</p>` : nothing}
            </div>
        </form>`;
    }

    #connecting(): string {
        const acc = this.pending;
        const store = this.store;
        if (!acc || !store) return t('Connecting…');
        const state = accountsState(store).connState(acc);
        return state ? stateText(state, true, true) : t('Connecting…');
    }

    #customServerFold(busy: boolean) {
        return html`<button
                type="button"
                class="disclosure custom-server"
                aria-expanded=${this.customServer ? 'true' : 'false'}
                ?disabled=${busy}
                @click=${() => (this.customServer = !this.customServer)}
            >
                ${this.customServer ? t('Hide connection settings') : t('Connection settings')}
            </button>
            ${this.customServer
                ? html`<div class="field">
                          <label class="top" for="server-host">${t('Host')}</label>
                          <input
                              id="server-host"
                              type="text"
                              inputmode="url"
                              autocomplete="off"
                              placeholder="xmpp.example.org"
                              ?disabled=${busy}
                              .value=${this.serverHost}
                              @input=${(e: Event) => (this.serverHost = (e.target as HTMLInputElement).value)}
                          />
                      </div>
                      <div class="row">
                          <div class="field">
                              <label class="top" for="server-port">${t('Port')}</label>
                              <input
                                  id="server-port"
                                  type="number"
                                  inputmode="numeric"
                                  min="1"
                                  max="65535"
                                  placeholder=${this.directTls ? '5223' : '5222'}
                                  ?disabled=${busy}
                                  .value=${this.serverPort}
                                  @input=${(e: Event) => (this.serverPort = (e.target as HTMLInputElement).value)}
                              />
                          </div>
                          <div class="field">
                              <label class="top" for="server-tls">${t('Encryption')}</label>
                              <select
                                  id="server-tls"
                                  ?disabled=${busy}
                                  @change=${(e: Event) => (this.directTls = (e.target as HTMLSelectElement).value === 'direct')}
                              >
                                  <option value="starttls" ?selected=${!this.directTls}>STARTTLS</option>
                                  <option value="direct" ?selected=${this.directTls}>${t('Direct TLS')}</option>
                              </select>
                          </div>
                      </div>
                      <div class="field">
                          <label class="top" for="ws">${t('WebSocket URL')}</label>
                          <input
                              id="ws"
                              type="url"
                              inputmode="url"
                              autocomplete="off"
                              placeholder="wss://example.org/xmpp-websocket"
                              ?disabled=${busy}
                              .value=${this.websocketUrl}
                              @input=${(e: Event) => (this.websocketUrl = (e.target as HTMLInputElement).value)}
                          />
                      </div>
                      <p class="hint">${t('Optional. Leave empty to find the server from its name; the WebSocket URL outranks the host.')}</p>`
                : nothing}`;
    }

    #onJabber = (e: Event) => {
        e.preventDefault();
        if (this.pending || !this.store) return;
        const server = this.chosenServer;
        if (!validServer(server)) {
            this.error = t('That is not a server name.');
            return;
        }
        const acc = jidOf(this.username, server);
        if (!validJid(acc) || !this.password) return;
        const detail: SignInServer = {
            host: this.serverHost.trim(),
            port: this.serverPort.trim() === '' ? 0 : Number(this.serverPort),
            directTls: this.directTls,
        };
        this.#signIn(acc, this.password, this.websocketUrl.trim(), detail);
    };

    /** Send the sign-in and watch what becomes of it. */
    #signIn(acc: string, password: string, websocketUrl: string, server: SignInServer = {}) {
        if (!this.store) return;
        this.#watchingSignUp = false;
        this.error = '';
        this.pending = acc;
        this.store.signIn(acc, password, websocketUrl, server);
        this.#emit('sign-in-pending', { acc });
        // A state may already be there from an earlier attempt with the same JID.
        this.#watch();
    }

    /** The connection's word for the account being watched: connected ends it well, an error ends it with the banner. */
    #watch() {
        this.rev++;
        const acc = this.pending;
        const store = this.store;
        if (!acc || !store) return;
        const accounts = accountsState(store);
        const state = accounts.connState(acc);
        if (state === 'connected') {
            this.pending = '';
            // `signedUp`: a new account, for the shell's question about
            // encrypting the store (state/encryption-offer.ts, dueAfterSignUp).
            this.#emit('signed-in', this.#watchingSignUp ? { acc, signedUp: true } : { acc });
            this.#watchingSignUp = false;
            return;
        }
        if (state === 'auth-error' || state === 'conn-error') {
            const error =
                state === 'auth-error'
                    ? t('The server did not accept the username or the password.')
                    : t('The server could not be reached. Check the server name and your connection.');
            this.pending = '';
            this.error = error;
            // The attempt is undone, so the same form corrects it; an account
            // that never connected has nothing worth keeping.
            accounts.remove(acc);
            this.#emit('sign-in-failed', { acc, error });
        }
    }

    // ---- Sign in via SSO: the broker ---------------------

    get #sso(): SsoLogin | null {
        return this.store && edition.auth.sso ? ssoLogin(this.store) : null;
    }

    /** The broker the screen would start with: the build's, or the one chosen. */
    #brokerChosen(sso: SsoLogin): string {
        if (this.otherBroker === null) {
            // Untouched: the setting stands, when there is one.
            return sso.brokerUrl && sso.brokerUrl !== sso.defaultBrokerUrl ? sso.brokerUrl : sso.defaultBrokerUrl;
        }
        // "Another broker…" starts from the address in force, which the field shows until something else is typed.
        return this.otherBroker ? (this.brokerText ?? sso.brokerUrl).trim() : sso.defaultBrokerUrl;
    }

    /** Whether "Another broker…" is chosen: as touched, else as the setting stands. */
    #otherBroker(sso: SsoLogin): boolean {
        return this.otherBroker ?? (sso.brokerUrl !== '' && sso.brokerUrl !== sso.defaultBrokerUrl);
    }

    /** The broker chooser: the build's address, or another, the way the Jabber screen chooses its server. */
    #brokerChooser(sso: SsoLogin, busy: boolean) {
        const other = this.#otherBroker(sso);
        const typed = this.brokerText ?? (other ? sso.brokerUrl : '');
        const ok = !other || typed.trim() === '' || sso.brokerUrlAllowed(typed);
        const dflt = sso.defaultBrokerUrl;
        return html`<div class="field">
                <label class="top" for="broker-choice">${t('Sign-in broker')}</label>
                <select
                    id="broker-choice"
                    ?disabled=${busy}
                    @change=${(e: Event) => {
                        const v = (e.target as HTMLSelectElement).value;
                        if (v === '*') {
                            this.otherBroker = true;
                            void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('#broker')?.focus());
                        } else {
                            // Back to the build's address, for good: the setting goes with the choice.
                            this.otherBroker = false;
                            this.brokerText = null;
                            sso.setBrokerUrl('');
                        }
                        this.error = '';
                    }}
                >
                    <option value=${dflt} ?selected=${!other}>${brokerLabel(dflt)}</option>
                    <option value="*" ?selected=${other}>${t('Another broker…')}</option>
                </select>
            </div>
            ${other
                ? html`<div class="field">
                          <label class="top" for="broker">${t('Broker address')}</label>
                          <input
                              id="broker"
                              type="url"
                              inputmode="url"
                              autocomplete="off"
                              autocapitalize="off"
                              spellcheck="false"
                              aria-invalid=${ok ? 'false' : 'true'}
                              placeholder=${dflt}
                              ?disabled=${busy}
                              .value=${typed}
                              @input=${(e: Event) => {
                                  this.brokerText = (e.target as HTMLInputElement).value;
                                  this.error = '';
                              }}
                          />
                      </div>
                      <p class="hint">${t('The server that signs you in and hands out the account: https, or plain http on this machine only.')}</p>`
                : nothing}`;
    }

    #startBroker(sso: SsoLogin) {
        const url = this.#brokerChosen(sso);
        if (!url || !sso.brokerUrlAllowed(url)) {
            this.error = t('That broker address is not allowed: https, or plain http on this machine only.');
            return;
        }
        // The default is stored as "", so a build's own broker never sticks as a setting.
        if (!sso.setBrokerUrl(url === sso.defaultBrokerUrl ? '' : url)) {
            this.error = t('That broker address is not allowed: https, or plain http on this machine only.');
            return;
        }
        this.error = '';
        void sso.start();
        this.#emit('sso-started', { broker: url });
    }

    #ssoScreen() {
        const sso = this.#sso;
        if (!sso) return html`<p class="hint">${t('The broker sign-in needs the backend.')}</p>`;
        const busy = sso.busy;
        let status = '';
        if (sso.stage === 'browser') status = t('Finish signing in in your browser, then come back here.');
        else if (sso.stage === 'exchanging') status = t('Setting up your account…');
        const failed = !busy && sso.stage === 'error' && sso.error;
        const url = this.#brokerChosen(sso);
        const ready = !busy && url !== '' && sso.brokerUrlAllowed(url);
        return html`<div class="card sso">
            ${this.#brokerChooser(sso, busy)}
            <p class="hint">${t('The broker signs you in on its own page and hands the account back here.')}</p>
            ${status ? html`<p class="status" role="status">${status}</p>` : nothing}
            ${failed ? html`<p class="banner" role="alert">${sso.error}</p>` : nothing}
            ${busy
                ? html`<div class="link-row">
                      ${sso.stage === 'browser'
                          ? html`<button type="button" class="disclosure again" @click=${() => sso.reopen()}>
                                ${t('Open the sign-in page again')}
                            </button>`
                          : nothing}
                      <button type="button" class="btn btn--quiet sso-cancel" @click=${() => sso.cancel()}>${t('Cancel')}</button>
                  </div>`
                : html`<button type="button" class="btn go sso-go" ?disabled=${!ready} @click=${() => this.#startBroker(sso)}>
                      ${t('Continue')}
                  </button>`}
        </div>`;
    }

    // ---- Create an account --------------------------------------------------

    get #registration(): Registration | null {
        if (!this.#reg && this.store) {
            const reg = new Registration(this.store);
            this.#reg = reg;
            this.#offReg = reg.subscribe(() => this.#registered(reg));
        }
        return this.#reg;
    }

    #dropRegistration() {
        this.#offReg?.();
        this.#offReg = undefined;
        try {
            this.#reg?.dispose();
        } catch {
            // A backend already stopped has no session left to cancel.
        }
        this.#reg = null;
        this.#signedUp = false;
    }

    #registered(reg: Registration) {
        this.rev++;
        if (reg.state !== 'registered' || this.#signedUp) return;
        const acc = reg.registeredJid;
        if (!acc) return;
        this.#signedUp = true;
        // The password went in as an answer, so it is read back out of the
        // form rather than kept beside it; the new account signs in as any.
        this.#signIn(acc, reg.registeredPassword, reg.url);
        this.#watchingSignUp = true;
    }

    #register() {
        const reg = this.#registration;
        if (!reg) return html`<p class="hint">${t('Registration needs the backend.')}</p>`;
        const busy = reg.busy || !!this.pending;
        const server = this.chosenServer;
        return html`<div class="card register">
            ${reg.form
                ? html`<p class="status">${t('An account on {server}', { server: reg.host })}</p>`
                : html`<form class="register-server" @submit=${this.#onAskServer}>
                      <div class="card">
                          ${this.#serverChooser(busy)}
                          ${this.otherServer
                              ? html`<div class="field">
                                    <label class="top" for="register-ws">${t('WebSocket URL')}</label>
                                    <input
                                        id="register-ws"
                                        type="url"
                                        inputmode="url"
                                        autocomplete="off"
                                        placeholder="wss://example.org/xmpp-websocket"
                                        ?disabled=${busy}
                                        .value=${this.websocketUrl}
                                        @input=${(e: Event) => (this.websocketUrl = (e.target as HTMLInputElement).value)}
                                    />
                                    <p class="hint">${t('Optional, for a browser: the account keeps it.')}</p>
                                </div>`
                              : nothing}
                          <p class="status">${this.#blurb(reg)}</p>
                          <button type="submit" class="btn go continue" ?disabled=${busy || !validServer(server)}>
                              ${reg.state === 'connecting' ? t('Asking the server…') : t('Continue')}
                          </button>
                      </div>
                  </form>`}
            ${reg.error ? html`<p class="banner register-error" role="alert">${reg.error}</p>` : nothing}
            ${reg.form
                ? html`${this.formProblem ? html`<p class="banner" role="alert">${this.formProblem}</p>` : nothing}
                      <aim-data-form
                          .form=${reg.form}
                          .media=${reg.media}
                          ?busy=${busy}
                          bare
                          @answers-change=${(e: CustomEvent<{ complete: boolean }>) => (this.formComplete = e.detail.complete)}
                          @submit-form=${(e: CustomEvent<{ values: Record<string, string[]> }>) => this.#onSubmitForm(reg, e)}
                          @incomplete=${(e: CustomEvent<{ fields: Array<{ label: string }> }>) =>
                              (this.formProblem = t('Still to answer: {fields}.', {
                                  fields: e.detail.fields.map((f) => f.label || t('a required field')).join(', '),
                              }))}
                          @cancel-form=${this.#back}
                      ></aim-data-form>
                      ${this.#hasPassword(reg)
                          ? html`<div class="field">
                                <label class="top" for="repeat">${t('Repeat password')}</label>
                                <input
                                    id="repeat"
                                    type="password"
                                    autocomplete="new-password"
                                    ?disabled=${busy}
                                    .value=${this.repeat}
                                    @input=${(e: Event) => {
                                        this.repeat = (e.target as HTMLInputElement).value;
                                        this.formProblem = '';
                                    }}
                                />
                            </div>`
                          : nothing}
                      ${this.#challengeNote(reg)}
                      <button
                          type="button"
                          class="btn go register-go"
                          ?disabled=${busy || reg.state === 'registered' || !this.formComplete || (this.#hasPassword(reg) && this.repeat === '')}
                          @click=${() => this.renderRoot.querySelector<AimDataForm>('aim-data-form')?.submit()}
                      >
                          ${reg.state === 'submitting' ? t('Creating…') : t('Create account')}
                      </button>
                      ${reg.state === 'registered' && this.pending ? html`<p class="status" role="status">${this.#connecting()}</p>` : nothing}
                      <button type="button" class="disclosure refresh" ?disabled=${busy} @click=${() => reg.retry(this.#answers())}>
                          ${t('Refresh form')}
                      </button>`
                : nothing}
        </div>`;
    }

    /**
     * What proves the person is one: the proof of work the device solves
     * (preferred when the server offers it), or the picture, with the way
     * to switch where the server offers both.
     */
    #challengeNote(reg: Registration) {
        const c = reg.challenge;
        if (!c.pow) return nothing;
        const by = reg.answeredBy;
        return html`${by === 'pow'
                ? html`<p class="status pow-note">
                      ${reg.state === 'submitting'
                          ? t('Your device is solving the server’s proof of work…')
                          : t('Your device proves you are not a robot with a short calculation when you create the account; there is nothing to read or type.')}
                  </p>`
                : nothing}
            ${c.captcha
                ? html`<button
                      type="button"
                      class="disclosure ${by === 'pow' ? 'use-picture' : 'use-pow'}"
                      ?disabled=${reg.busy}
                      @click=${() => reg.usePicture(by === 'pow')}
                  >
                      ${by === 'pow' ? t('Read a picture instead') : t('Let the device prove it instead')}
                  </button>`
                : nothing}`;
    }

    #hasPassword(reg: Registration): boolean {
        return !!reg.form?.fields.some((f) => f.var === 'password');
    }

    #answers(): Record<string, string[]> | undefined {
        return this.renderRoot.querySelector<AimDataForm>('aim-data-form')?.answers;
    }

    #onSubmitForm(reg: Registration, e: CustomEvent<{ values: Record<string, string[]> }>) {
        const values = e.detail.values;
        if (this.#hasPassword(reg) && (values.password?.[0] ?? '') !== this.repeat) {
            this.formProblem = t('The passwords do not match.');
            return;
        }
        this.formProblem = '';
        reg.submit(values);
    }

    #blurb(reg: Registration): string {
        if (reg.state === 'connecting') return t('Asking {host} what it needs…', { host: reg.host });
        if (reg.state === 'registered' && !reg.registeredJid) {
            return t('The account was created, but the server never asked for a username, so it could not be added here.');
        }
        return t('Not every server hands out accounts; the default one does.');
    }

    #onAskServer = (e: Event) => {
        e.preventDefault();
        const server = this.chosenServer;
        if (!validServer(server)) {
            this.error = t('That is not a server name.');
            return;
        }
        this.error = '';
        this.#registration?.start(server, this.otherServer ? this.websocketUrl.trim() : '');
    };

    #emit(name: string, detail: unknown) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-signin-card': AimSignInCard;
    }
}
