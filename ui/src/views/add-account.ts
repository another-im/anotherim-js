import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { Registration } from '../state/registration.js';
import type { AimDataForm } from './data-form.js';
import { sharedStyles } from './shared-styles.js';
import { t } from '../i18n/index.js';
import './data-form.js';
import type { SignInServer } from '../state/store.js';

/** What the `sign-in` event carries: the credentials and where the server is (`Store.signIn`). */
export interface SignInDetail {
    acc: string;
    password: string;
    websocketUrl: string;
    server?: SignInServer;
}

/**
 * Adding an account: either sign in with a JID and password, or ask a server
 * for its registration form and fill that in.
 *
 * The sign-in half is Converse's `loginform` reduced to what our backend takes
 * -- `account.add {acc, password}` then `account.enable {acc}`, both notifies,
 * exactly as `AccountsModel::add` does it (`Store.signIn`). Under "Custom
 * server" sit a host to dial in place of the domain, its port and whether
 * TLS is STARTTLS or from the first byte, for a server whose XMPP host is
 * not its domain and that the domain's DNS does not point at; under
 * "Advanced" below them the WebSocket URL (RFC 7395), which outranks the
 * host and is, in a browser, the only way to connect, since the page has no
 * socket to offer. All left empty, the backend looks the domain up (SRV)
 * and falls back to the domain itself. Because they are notifies there is
 * no reply to wait for: success looks like `conn <State> connected` and failure
 * like `conn <AuthError>`, both of which land on the rail and the banner. So
 * this sheet closes on submit and says nothing about the outcome, rather than
 * inventing a spinner that nothing would ever stop.
 *
 * The register half is `RegisterAccountSheet.qml` over a `Registration`
 * (`state/registration.ts`): name a server -- and, in a browser, the
 * WebSocket URL to reach it by -- then answer whatever it asks in an
 * `<aim-data-form>`, CAPTCHA pictures included. On success the account is
 * added and signed in with the form's own username and password, through the
 * same `sign-in` event the other half fires. The session is cancelled
 * whenever this sheet goes away, since tacky holds a connection open for it.
 */
@customElement('aim-add-account')
export class AimAddAccount extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                inset: 0;
                display: grid;
                place-items: center;
                background: rgb(0 0 0 / 45%);
                z-index: 10;
            }

            .sheet {
                width: min(420px, calc(100vw - 2 * var(--gutter)));
                max-height: calc(100vh - 2 * var(--gutter));
                overflow-y: auto;
                padding: 20px;
                border-radius: 12px;
                background: var(--surface);
                box-shadow: var(--shadow-sheet);
            }

            h2 {
                margin: 0 0 14px;
                font-size: var(--font-size-large);
            }

            .tabs {
                display: flex;
                gap: 4px;
                margin-bottom: 16px;
            }

            .tab {
                flex: 1;
                padding: 8px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
            }

            .tab[aria-selected='true'] {
                background: var(--field);
                color: var(--text-primary);
                font-weight: 600;
            }

            label {
                display: block;
                margin-bottom: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            input {
                width: 100%;
                margin-bottom: 14px;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            .actions {
                display: flex;
                gap: 8px;
                justify-content: flex-end;
            }

            .error {
                margin: 0 0 12px;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            .disclosure {
                margin: -6px 0 12px;
                padding: 0;
                border: 0;
                background: none;
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
            }

            .hint {
                margin: -8px 0 14px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .server-row {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 12px;
            }

            select {
                width: 100%;
                margin-bottom: 14px;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }
        `,
    ];

    /** The store, for the sign-up; without one the Register tab has nothing to talk to. */
    @property({ attribute: false }) store: Store | null = null;

    @property({ type: String }) error = '';

    /** Which tab is up. Settable, so the welcome screen's two buttons open the right one. */
    @property({ type: String }) mode: 'signin' | 'register' = 'signin';
    @state() private jid = '';
    @state() private password = '';
    @state() private websocketUrl = '';
    /** Both folds are closed until asked for: most accounts need nothing in either. */
    @state() private customServer = false;
    @state() private advanced = false;
    @state() private serverHost = '';
    @state() private serverPort = '';
    @state() private directTls = false;
    @state() private host = '';
    @state() private registerUrl = '';
    @state() private registerAdvanced = false;
    @state() private formProblem = '';
    @state() private rev = 0;

    #reg: Registration | null = null;
    #signedUp = false;
    #off: (() => void) | undefined;

    override disconnectedCallback() {
        super.disconnectedCallback();
        // Covers Cancel, Esc and the sheet closing on success alike.
        this.#off?.();
        this.#off = undefined;
        this.#reg?.dispose();
        this.#reg = null;
    }

    /** The sign-up, made the first time the Register tab needs one. */
    get #registration(): Registration | null {
        if (!this.#reg && this.store) {
            const reg = new Registration(this.store);
            this.#reg = reg;
            this.#off = reg.subscribe(() => this.#changed(reg));
        }
        return this.#reg;
    }

    #changed(reg: Registration) {
        this.rev++;
        if (reg.state !== 'registered' || this.#signedUp) return;
        const acc = reg.registeredJid;
        // The password went in as an answer, so it is read back out of the
        // form rather than kept beside it.
        if (!acc) return;
        this.#signedUp = true;
        this.dispatchEvent(
            new CustomEvent('sign-in', {
                detail: { acc, password: reg.registeredPassword, websocketUrl: reg.url },
                bubbles: true,
                composed: true,
            }),
        );
    }

    override render() {
        return html`<div class="sheet" role="dialog" aria-modal="true" aria-label=${t('Add an account')}>
            <h2>${t('Add an account')}</h2>
            <div class="tabs" role="tablist">
                <button
                    class="tab"
                    role="tab"
                    aria-selected=${this.mode === 'signin' ? 'true' : 'false'}
                    @click=${() => (this.mode = 'signin')}
                >
                    ${t('Sign in')}
                </button>
                <button
                    class="tab"
                    role="tab"
                    aria-selected=${this.mode === 'register' ? 'true' : 'false'}
                    @click=${() => (this.mode = 'register')}
                >
                    ${t('Register')}
                </button>
            </div>
            ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
            ${this.mode === 'signin' ? this.#signin() : this.#register()}
        </div>`;
    }

    #signin() {
        return html`<form @submit=${this.#onSignIn}>
            <label for="jid">${t('Jabber ID')}</label>
            <input
                id="jid"
                type="email"
                inputmode="email"
                autocomplete="username"
                placeholder="you@example.org"
                required
                .value=${this.jid}
                @input=${(e: Event) => (this.jid = (e.target as HTMLInputElement).value)}
            />
            <label for="pw">${t('Password')}</label>
            <input
                id="pw"
                type="password"
                autocomplete="current-password"
                required
                .value=${this.password}
                @input=${(e: Event) => (this.password = (e.target as HTMLInputElement).value)}
            />
            <button
                type="button"
                class="disclosure"
                id="custom-server"
                aria-expanded=${this.customServer ? 'true' : 'false'}
                aria-controls="custom-server-fields"
                @click=${() => (this.customServer = !this.customServer)}
            >
                ${this.customServer ? t('Hide custom server') : t('Custom server')}
            </button>
            ${this.customServer
                ? html`<div id="custom-server-fields">
                      <label for="server-host">${t('Host')}</label>
                      <input
                          id="server-host"
                          type="text"
                          inputmode="url"
                          autocomplete="off"
                          placeholder="xmpp.example.org"
                          .value=${this.serverHost}
                          @input=${(e: Event) => (this.serverHost = (e.target as HTMLInputElement).value)}
                      />
                      <div class="server-row">
                          <div>
                              <label for="server-port">${t('Port')}</label>
                              <input
                                  id="server-port"
                                  type="number"
                                  inputmode="numeric"
                                  min="1"
                                  max="65535"
                                  placeholder=${this.directTls ? '5223' : '5222'}
                                  .value=${this.serverPort}
                                  @input=${(e: Event) => (this.serverPort = (e.target as HTMLInputElement).value)}
                              />
                          </div>
                          <div>
                              <label for="server-tls">${t('Encryption')}</label>
                              <select
                                  id="server-tls"
                                  .value=${this.directTls ? 'direct' : 'starttls'}
                                  @change=${(e: Event) => (this.directTls = (e.target as HTMLSelectElement).value === 'direct')}
                              >
                                  <option value="starttls" ?selected=${!this.directTls}>STARTTLS</option>
                                  <option value="direct" ?selected=${this.directTls}>${t('Direct TLS')}</option>
                              </select>
                          </div>
                      </div>
                      <p class="hint">${t('Optional. Leave empty to find the server from the domain.')}</p>
                  </div>`
                : nothing}
            <button
                type="button"
                class="disclosure"
                id="advanced"
                aria-expanded=${this.advanced ? 'true' : 'false'}
                aria-controls="advanced-fields"
                @click=${() => (this.advanced = !this.advanced)}
            >
                ${this.advanced ? t('Hide advanced') : t('Advanced')}
            </button>
            ${this.advanced
                ? html`<div id="advanced-fields">
                      <label for="ws">${t('WebSocket URL')}</label>
                      <input
                          id="ws"
                          type="url"
                          inputmode="url"
                          autocomplete="off"
                          placeholder="wss://example.org/xmpp-websocket"
                          .value=${this.websocketUrl}
                          @input=${(e: Event) => (this.websocketUrl = (e.target as HTMLInputElement).value)}
                      />
                      <p class="hint">${t('Optional. Used instead of the host above when given.')}</p>
                  </div>`
                : nothing}
            <div class="actions">
                <button type="button" class="btn btn--quiet" @click=${this.#cancel}>${t('Cancel')}</button>
                <button type="submit" class="btn" ?disabled=${!valid(this.jid) || !this.password}>${t('Sign in')}</button>
            </div>
        </form>`;
    }

    #register() {
        const reg = this.#registration;
        if (!reg) return html`<p class="hint">${t('Registration needs the backend.')}</p>`;
        const busy = reg.busy;
        return html`<form class="register-server" @submit=${this.#onAskServer}>
                <label for="host">${t('Server')}</label>
                <input
                    id="host"
                    type="text"
                    inputmode="url"
                    autocomplete="off"
                    placeholder="example.org"
                    required
                    ?disabled=${busy}
                    .value=${this.host}
                    @input=${(e: Event) => (this.host = (e.target as HTMLInputElement).value)}
                />
                <button
                    type="button"
                    class="disclosure"
                    id="register-advanced"
                    aria-expanded=${this.registerAdvanced ? 'true' : 'false'}
                    @click=${() => (this.registerAdvanced = !this.registerAdvanced)}
                >
                    ${this.registerAdvanced ? t('Hide advanced') : t('Advanced')}
                </button>
                ${this.registerAdvanced
                    ? html`<label for="register-ws">${t('WebSocket URL')}</label>
                          <input
                              id="register-ws"
                              type="url"
                              inputmode="url"
                              autocomplete="off"
                              placeholder="wss://example.org/xmpp-websocket"
                              ?disabled=${busy}
                              .value=${this.registerUrl}
                              @input=${(e: Event) => (this.registerUrl = (e.target as HTMLInputElement).value)}
                          />
                          <p class="hint">${t('The account keeps it. Leave empty to connect to the server directly.')}</p>`
                    : nothing}
                ${reg.form
                    ? nothing
                    : html`<p class="hint status">${this.#blurb(reg)}</p>
                          <div class="actions">
                              <button type="button" class="btn btn--quiet" @click=${this.#cancel}>${t('Cancel')}</button>
                              <button type="submit" class="btn" ?disabled=${busy || !this.host.trim()}>${t('Continue')}</button>
                          </div>`}
            </form>
            ${reg.error ? html`<p class="error register-error" role="alert">${reg.error}</p>` : nothing}
            ${reg.form
                ? html`${reg.state === 'registered'
                          ? html`<p class="hint status">${this.#blurb(reg)}</p>`
                          : nothing}
                      ${this.formProblem ? html`<p class="error">${this.formProblem}</p>` : nothing}
                      <aim-data-form
                          .form=${reg.form}
                          .media=${reg.media}
                          ?busy=${busy}
                          submitLabel=${reg.state === 'submitting' ? t('Creating…') : t('Create account')}
                          @submit-form=${(e: CustomEvent<{ values: Record<string, string[]> }>) => {
                              this.formProblem = '';
                              reg.submit(e.detail.values);
                          }}
                          @incomplete=${(e: CustomEvent<{ fields: Array<{ label: string }> }>) =>
                              (this.formProblem = t('Still to answer: {fields}.', {
                                  fields: e.detail.fields.map((f) => f.label || t('a required field')).join(', '),
                              }))}
                          @cancel-form=${this.#cancel}
                      ></aim-data-form>
                      <button
                          type="button"
                          class="disclosure refresh"
                          ?disabled=${busy}
                          @click=${() => reg.retry(this.renderRoot.querySelector<AimDataForm>('aim-data-form')?.answers)}
                      >
                          ${t('Refresh form')}
                      </button>`
                : nothing}`;
    }

    #blurb(reg: Registration): string {
        if (reg.state === 'connecting') return t('Asking {host} what it needs…', { host: reg.host });
        if (reg.state === 'registered' && !reg.registeredJid) {
            return t('The account was created, but the server never asked for a username, so it could not be added here.');
        }
        if (reg.state === 'registered') return t('Created {jid}. Signing in…', { jid: reg.registeredJid });
        return t('Name a server to sign up with. Not every server hands out accounts.');
    }

    #onSignIn(e: Event) {
        e.preventDefault();
        const detail: SignInDetail = {
            acc: this.jid.trim(),
            password: this.password,
            websocketUrl: this.websocketUrl.trim(),
            server: {
                host: this.serverHost.trim(),
                // "" is 0: the default port, which the placeholder shows.
                port: this.serverPort.trim() === '' ? 0 : Number(this.serverPort),
                directTls: this.directTls,
            },
        };
        this.dispatchEvent(new CustomEvent('sign-in', { detail, bubbles: true, composed: true }));
    }

    #onAskServer(e: Event) {
        e.preventDefault();
        const host = this.host.trim();
        if (host) this.#registration?.start(host, this.registerUrl);
    }

    #cancel() {
        this.dispatchEvent(new CustomEvent('cancel-form', { bubbles: true, composed: true }));
    }
}

/** Enough of a JID to be worth sending: a node, an @, and a domain with a dot. */
function valid(jid: string): boolean {
    return /^[^@/\s]+@[^@/\s]+$/.test(jid.trim());
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-add-account': AimAddAccount;
    }
}
