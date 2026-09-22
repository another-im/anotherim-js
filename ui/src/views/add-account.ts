import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { DataForm } from '../protocol/model.js';
import { sharedStyles } from './shared-styles.js';
import './data-form.js';

/**
 * Adding an account: either sign in with a JID and password, or ask a server
 * for its registration form and fill that in.
 *
 * The sign-in half is Converse's `loginform` reduced to what our backend takes
 * -- `account.add {acc, password}` then `account.enable {acc}`, both notifies,
 * exactly as `AccountsModel::add` does it (`Store.signIn`). Under "Advanced"
 * sits the WebSocket URL (RFC 7395): the endpoint the backend dials instead
 * of the domain's TCP port, and in a browser the only way to connect, since
 * the page has no socket to offer. Because they are notifies there is
 * no reply to wait for: success looks like `conn <State> connected` and failure
 * like `conn <AuthError>`, both of which land on the rail and the banner. So
 * this sheet closes on submit and says nothing about the outcome, rather than
 * inventing a spinner that nothing would ever stop.
 *
 * The register half reuses `<aim-data-form>`, since a registration form is the
 * same wire type as a MUC configuration form.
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
        `,
    ];

    /** Set by the shell once `register.form` has answered. */
    @property({ attribute: false }) registerForm: DataForm | null = null;

    @property({ type: String }) error = '';

    @state() private mode: 'signin' | 'register' = 'signin';
    @state() private jid = '';
    @state() private password = '';
    @state() private websocketUrl = '';
    /** The advanced section is folded until asked for: most accounts need nothing there. */
    @state() private advanced = false;
    @state() private host = '';

    override render() {
        return html`<div class="sheet" role="dialog" aria-modal="true" aria-label="Add an account">
            <h2>Add an account</h2>
            <div class="tabs" role="tablist">
                <button
                    class="tab"
                    role="tab"
                    aria-selected=${this.mode === 'signin' ? 'true' : 'false'}
                    @click=${() => (this.mode = 'signin')}
                >
                    Sign in
                </button>
                <button
                    class="tab"
                    role="tab"
                    aria-selected=${this.mode === 'register' ? 'true' : 'false'}
                    @click=${() => (this.mode = 'register')}
                >
                    Register
                </button>
            </div>
            ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
            ${this.mode === 'signin' ? this.#signin() : this.#register()}
        </div>`;
    }

    #signin() {
        return html`<form @submit=${this.#onSignIn}>
            <label for="jid">Jabber ID</label>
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
            <label for="pw">Password</label>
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
                id="advanced"
                aria-expanded=${this.advanced ? 'true' : 'false'}
                aria-controls="advanced-fields"
                @click=${() => (this.advanced = !this.advanced)}
            >
                ${this.advanced ? 'Hide advanced' : 'Advanced'}
            </button>
            ${this.advanced
                ? html`<div id="advanced-fields">
                      <label for="ws">WebSocket URL</label>
                      <input
                          id="ws"
                          type="url"
                          inputmode="url"
                          autocomplete="off"
                          placeholder="wss://example.org/xmpp-websocket"
                          .value=${this.websocketUrl}
                          @input=${(e: Event) => (this.websocketUrl = (e.target as HTMLInputElement).value)}
                      />
                      <p class="hint">Optional. Leave empty to connect to the server directly.</p>
                  </div>`
                : nothing}
            <div class="actions">
                <button type="button" class="btn btn--quiet" @click=${this.#cancel}>Cancel</button>
                <button type="submit" class="btn" ?disabled=${!valid(this.jid) || !this.password}>Sign in</button>
            </div>
        </form>`;
    }

    #register() {
        if (!this.registerForm) {
            return html`<form @submit=${this.#onAskServer}>
                <label for="host">Server</label>
                <input
                    id="host"
                    type="text"
                    placeholder="example.org"
                    required
                    .value=${this.host}
                    @input=${(e: Event) => (this.host = (e.target as HTMLInputElement).value)}
                />
                <div class="actions">
                    <button type="button" class="btn btn--quiet" @click=${this.#cancel}>Cancel</button>
                    <button type="submit" class="btn" ?disabled=${!this.host.trim()}>Ask the server</button>
                </div>
            </form>`;
        }
        return html`<aim-data-form
            .form=${this.registerForm}
            submitLabel="Register"
            @cancel-form=${this.#cancel}
        ></aim-data-form>`;
    }

    #onSignIn(e: Event) {
        e.preventDefault();
        this.dispatchEvent(
            new CustomEvent('sign-in', {
                detail: { acc: this.jid.trim(), password: this.password, websocketUrl: this.websocketUrl.trim() },
                bubbles: true,
                composed: true,
            }),
        );
    }

    #onAskServer(e: Event) {
        e.preventDefault();
        this.dispatchEvent(
            new CustomEvent('ask-register-form', {
                detail: { host: this.host.trim() },
                bubbles: true,
                composed: true,
            }),
        );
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
