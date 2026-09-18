import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { AppState, Store } from '../state/store.js';
import type { DataForm } from '../protocol/model.js';
import { sharedStyles } from './shared-styles.js';
import './account-rail.js';
import './add-account.js';
import './chat-list.js';
import './chat-view.js';

/**
 * The window: rail, conversation list, conversation. The layout is the Qt
 * client's `AppShell.qml` -- one rail, one list, one open chat -- narrowed to
 * a single pane below 720px, where a phone has room for exactly one of the
 * three.
 *
 * Everything the user does leaves here as a call on the store; nothing below
 * this element knows a backend exists.
 */
@customElement('aim-app-shell')
export class AimAppShell extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                height: 100dvh;
                width: 100%;
                overflow: hidden;
                background: var(--background);
            }

            .panes {
                display: flex;
                flex: 1;
                min-width: 0;
            }

            .banner {
                position: absolute;
                top: 0;
                left: 0;
                right: 0;
                padding: 6px var(--gutter);
                background: var(--negative);
                color: #fff;
                font-size: var(--font-size-small);
                text-align: center;
                z-index: 5;
            }

            .gate {
                display: grid;
                place-items: center;
                width: 100%;
                color: var(--text-dim);
                padding: var(--gutter);
                text-align: center;
            }

            .gate form {
                display: grid;
                gap: 10px;
                justify-items: center;
                max-width: 320px;
            }

            .gate input {
                width: 100%;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            .why {
                margin: 0;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            /* One pane at phone width: the list, or the chat once one is open. */
            @media (max-width: 720px) {
                aim-chat-list {
                    width: 100%;
                }

                :host([data-pane='chat']) aim-chat-list,
                :host(:not([data-pane='chat'])) aim-chat-view {
                    display: none;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private snapshot!: AppState;
    @state() private sheet: 'none' | 'account' = 'none';
    @state() private registerForm: DataForm | null = null;
    @state() private sheetError = '';

    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.snapshot = this.store.state;
        this.#unsubscribe = this.store.subscribe((s) => {
            this.snapshot = s;
            this.dataset.pane = s.openChat ? 'chat' : 'list';
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
    }

    override render() {
        const s = this.snapshot;
        if (s.fatal) return html`<div class="gate"><p>${s.fatal}</p></div>`;
        // The web StorageGate, for the same reason StorageGate.qml exists in
        // the Qt client: while the store is locked or a migration is pending,
        // `storage` is the only module tacky installs, so anything else the UI
        // asked for would go unanswered.
        if (s.storageBlocked) return this.#gate(s.storageStatus);

        const error = s.connError[s.activeAccount];
        const chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        return html`
            ${error ? html`<div class="banner" role="status">${s.activeAccount}: ${error}</div>` : nothing}
            <aim-account-rail
                .accounts=${s.accounts}
                .active=${s.activeAccount}
                .connState=${s.connState}
                @select-account=${(e: CustomEvent<{ acc: string }>) => this.store.selectAccount(e.detail.acc)}
                @add-account=${() => this.#openSheet()}
            ></aim-account-rail>
            <div class="panes">
                <aim-chat-list
                    .chats=${s.chats}
                    .selected=${s.openChat}
                    @open-chat=${(e: CustomEvent<{ jid: string }>) => void this.store.openChat(e.detail.jid)}
                ></aim-chat-list>
                <aim-chat-view
                    .chat=${chat}
                    .messages=${s.messages}
                    @send-message=${(e: CustomEvent<{ body: string }>) => this.store.send(e.detail.body)}
                ></aim-chat-view>
            </div>
            ${this.sheet === 'account'
                ? html`<aim-add-account
                      .registerForm=${this.registerForm}
                      .error=${this.sheetError}
                      @sign-in=${(e: CustomEvent<{ acc: string; password: string }>) => this.#signIn(e.detail)}
                      @ask-register-form=${(e: CustomEvent<{ host: string }>) => void this.#askForm(e.detail.host)}
                      @cancel-form=${() => this.#closeSheet()}
                  ></aim-add-account>`
                : nothing}
        `;
    }

    /** What the gate says, and -- for a locked store -- how to get past it. */
    #gate(status: string) {
        if (status === 'locked') {
            return html`<div class="gate">
                <form @submit=${this.#unlock}>
                    <p>Your message store is locked.</p>
                    <label class="sr-only" for="pass">Passphrase</label>
                    <input id="pass" type="password" autocomplete="current-password" placeholder="Passphrase" />
                    <button class="btn" type="submit">Unlock</button>
                    ${this.sheetError ? html`<p class="why">${this.sheetError}</p>` : nothing}
                </form>
            </div>`;
        }
        if (status === 'pending-encrypt' || status === 'pending-decrypt') {
            return html`<div class="gate"><p>Finishing a storage migration\u2026</p></div>`;
        }
        return html`<div class="gate"><p>Opening your message store\u2026</p></div>`;
    }

    async #unlock(e: Event) {
        e.preventDefault();
        const input = (e.target as HTMLFormElement).querySelector('input');
        if (!input) return;
        this.sheetError = '';
        try {
            await this.store.api.storageUnlock(input.value);
        } catch (err) {
            // The backend distinguishes "not locked" from "incorrect
            // passphrase"; both belong on the gate, not in the console.
            this.sheetError = err instanceof Error ? err.message : String(err);
        }
    }

    #openSheet() {
        this.sheet = 'account';
        this.registerForm = null;
        this.sheetError = '';
    }

    #closeSheet() {
        this.sheet = 'none';
    }

    #signIn({ acc, password }: { acc: string; password: string }) {
        this.store.api.accountAdd({ acc, password });
        this.store.api.accountEnable(acc);
        // Both are notifies, so there is nothing to await: the outcome shows
        // up as a connection state on the rail or an error in the banner.
        this.#closeSheet();
    }

    async #askForm(host: string) {
        this.sheetError = '';
        try {
            this.registerForm = await this.store.api.registerForm(host);
        } catch (err) {
            this.sheetError = err instanceof Error ? err.message : String(err);
        }
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-app-shell': AimAppShell;
    }
}
