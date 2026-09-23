import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { accountSettings, encodeAvatar, type AccountSettings } from '../state/account-settings.js';
import { accountsState } from '../state/accounts.js';
import { DeviceLinkCode, type DeviceLinkState } from '../state/device-link.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { shortJid } from './format.js';
import { icon } from './icon.js';
import './avatar.js';
import './qr-code.js';
import './sheet.js';
import './trust-list.js';

/**
 * One account's details: `AccountSettingsPage.qml`, as a sheet (`kind:
 * 'account-settings'`, props `{acc}`). The stored credential, the WebSocket
 * endpoint and the published name are edited and then saved; the picture and
 * the OMEMO controls are not -- each is applied the moment it is picked, so
 * Cancel has nothing to undo there. Save closes the sheet once the save has
 * gone through, as the Qt page does on `saved()`.
 *
 * "Link a device" is the third kind of thing on the page: a code for another
 * device to sign in with (`account linkDevice`, `state/device-link.ts`),
 * shown as a QR code and as text while the sheet is open, and dropped from
 * view with it.
 */
@customElement('aim-account-settings')
export class AimAccountSettings extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --pad: 12px var(--gutter) var(--gutter);
            }

            .body {
                display: grid;
                gap: 12px;
            }

            .picture {
                position: relative;
                justify-self: center;
                width: 112px;
                height: 132px;
                margin-top: 4px;
            }

            .picture .tap {
                display: block;
                width: 112px;
                height: 112px;
                border-radius: 50%;
            }

            .picture .tap:disabled {
                cursor: default;
            }

            .picture aim-avatar {
                --size: 112px;
                font-size: 40px;
                transition: opacity 140ms;
            }

            .picture.busy aim-avatar {
                opacity: 0.5;
            }

            /* The chip hangs half of itself past the picture's lower edge. */
            .chip {
                position: absolute;
                left: 50%;
                top: 92px;
                transform: translateX(-50%);
                display: flex;
                gap: 2px;
                padding: 2px;
                border-radius: 20px;
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                box-shadow: var(--shadow-raised);
            }

            .chip button {
                display: grid;
                place-items: center;
                width: 34px;
                height: 34px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .chip button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .avatar-status {
                margin: 0;
                text-align: center;
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
            }

            .avatar-status.error,
            .status.error {
                color: var(--negative);
            }

            .card {
                display: grid;
                gap: 10px;
                padding: 14px;
                border-radius: 12px;
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
            }

            .field {
                display: grid;
                gap: 2px;
                min-width: 0;
            }

            .caption {
                margin: 0;
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
            }

            .jid {
                display: block;
                font-size: 15px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            input {
                width: 100%;
                padding: 8px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            input:focus-visible {
                border-color: var(--accent);
            }

            .custom-server {
                gap: 8px;
            }

            .server-row {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 10px;
            }

            select {
                width: 100%;
                padding: 8px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            .disclosure {
                justify-self: start;
                padding: 0;
                border: 0;
                background: none;
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
            }

            .nick {
                display: flex;
                align-items: center;
                gap: 8px;
            }

            .nick .field {
                flex: 1;
            }

            .nick-text {
                display: block;
                font-size: var(--font-size-large);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .nick-text.unset {
                color: var(--text-dim);
            }

            .pencil {
                display: grid;
                place-items: center;
                width: 34px;
                height: 34px;
                border-radius: 50%;
                color: var(--text-dim);
                flex: 0 0 auto;
            }

            .pencil[aria-pressed='true'] {
                color: var(--accent);
            }

            .pencil:hover {
                background: var(--menu-hover);
            }

            .status {
                flex: 1 1 auto;
                min-width: 0;
                align-self: center;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .actions {
                display: flex;
                gap: 8px;
                width: 100%;
            }

            /* The invite sheet's code, at the same size, on the same white field. */
            .qr {
                width: 220px;
                height: 220px;
                margin: 0 auto;
                padding: 8px;
                border-radius: 8px;
                background: #ffffff;
                display: grid;
                place-items: center;
                color: #555;
            }

            aim-qr-code {
                width: 204px;
                height: 204px;
            }

            .link-text {
                font-size: var(--font-size-small);
            }

            .link-row {
                display: flex;
                justify-content: space-between;
                gap: 8px;
            }

            .error {
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** Called on Cancel and once a save has gone through. */
    @property({ attribute: false }) done: () => void = () => {};

    /** What the reader typed; null for a field left alone, which follows the stored value. */
    @state() private password: string | null = null;
    @state() private websocketUrl: string | null = null;
    @state() private host: string | null = null;
    /** The port as typed; "" is the default. */
    @state() private port: string | null = null;
    @state() private directTls: boolean | null = null;
    /** The WebSocket URL sits under a fold; it opens by itself for an account that has one. */
    @state() private advanced = false;
    @state() private nick: string | null = null;
    @state() private editingNick = false;
    @state() private rev = 0;

    /** The device-link code on show, if any; `state/device-link.ts` owns the request. */
    @state() private link: DeviceLinkState = { link: null, busy: false, error: '' };

    #settings: AccountSettings | null = null;
    #linkCode: DeviceLinkCode | null = null;
    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        // Back in the page after a move: draw, which binds again.
        if (!this.#settings) this.requestUpdate();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unbind();
    }

    override willUpdate() {
        if (this.#settings?.acc !== this.acc || !this.#settings) this.#bind();
    }

    #bind() {
        this.#unbind();
        if (!this.store || !this.acc) return;
        const s = accountSettings(this.store, this.acc);
        this.#settings = s;
        this.password = null;
        this.websocketUrl = null;
        this.host = null;
        this.port = null;
        this.directTls = null;
        this.advanced = false;
        this.nick = null;
        this.editingNick = false;
        const code = new DeviceLinkCode(this.store.backend, this.acc);
        this.#linkCode = code;
        this.link = code.state;
        this.#off.push(
            s.subscribe(() => this.rev++),
            s.onSaved(() => this.done()),
            this.store.avatars.subscribe(() => this.rev++),
            code.subscribe((st) => (this.link = st)),
        );
        // Each opening reads afresh: another frontend may have changed them.
        s.refresh();
    }

    #unbind() {
        for (const off of this.#off.splice(0)) off();
        this.#settings = null;
        // The code leaves with the sheet. Only from view: the token behind it
        // is the server's and stays good until used or expired, so a reader
        // who closed the sheet too soon can still scan a copy they made.
        this.#linkCode?.reset();
        this.#linkCode = null;
    }

    get #values() {
        const s = this.#settings;
        return {
            password: this.password ?? s?.password ?? '',
            websocketUrl: this.websocketUrl ?? s?.websocketUrl ?? '',
            host: this.host ?? s?.host ?? '',
            port: this.port ?? (s && s.port > 0 ? String(s.port) : ''),
            directTls: this.directTls ?? s?.directTls ?? false,
            nick: this.nick ?? s?.nick ?? '',
        };
    }

    /** The port field as a number: "" is 0, the default. */
    get #portNumber(): number {
        const t = this.#values.port.trim();
        return t === '' ? 0 : Number(t);
    }

    /** Whether the credential or the endpoint differ, which is what waits for the next connect. */
    get #connectionDirty(): boolean {
        const s = this.#settings;
        if (!s) return false;
        const v = this.#values;
        return (
            v.password !== s.password ||
            v.websocketUrl.trim() !== s.websocketUrl ||
            v.host.trim() !== s.host ||
            this.#portNumber !== s.port ||
            v.directTls !== s.directTls
        );
    }

    get #dirty(): boolean {
        const s = this.#settings;
        return !!s && (this.#connectionDirty || this.#values.nick !== s.nick);
    }

    override render() {
        const s = this.#settings;
        if (!s) return nothing;
        const v = this.#values;
        const busy = s.avatarBusy;
        const hasAvatar = this.store.avatars.hashFor(this.acc, this.acc) !== '';
        return html`<aim-sheet heading="Account details">
            <div class="body">
                <div class="picture ${busy ? 'busy' : ''}">
                    <button
                        class="tap"
                        type="button"
                        title="Choose a picture"
                        ?disabled=${busy}
                        @click=${this.#choose}
                    >
                        <aim-avatar .acc=${this.acc} .jid=${this.acc} .name=${shortJid(this.acc)}></aim-avatar>
                    </button>
                    ${busy
                        ? nothing
                        : html`<div class="chip">
                              <button type="button" class="set-avatar" title="Choose a picture" @click=${this.#choose}>
                                  ${icon('image', 20)}<span class="sr-only">Choose a picture</span>
                              </button>
                              ${hasAvatar
                                  ? html`<button
                                        type="button"
                                        class="remove-avatar"
                                        title="Remove the picture"
                                        @click=${() => s.clearAvatar()}
                                    >
                                        ${icon('close', 20)}<span class="sr-only">Remove the picture</span>
                                    </button>`
                                  : nothing}
                          </div>`}
                    <input
                        class="sr-only"
                        type="file"
                        accept="image/png,image/jpeg,image/gif,image/webp"
                        tabindex="-1"
                        aria-hidden="true"
                        @change=${this.#picked}
                    />
                </div>
                ${s.avatarStatus
                    ? html`<p class="avatar-status ${s.avatarError ? 'error' : ''}" role="status">${s.avatarStatus}</p>`
                    : nothing}

                <form class="card" @submit=${this.#submit}>
                    <div class="field">
                        <p class="caption">XMPP address</p>
                        <span class="jid">${this.acc}</span>
                    </div>
                    <label class="field">
                        <span class="caption">Password</span>
                        <input
                            id="password"
                            type="password"
                            autocomplete="current-password"
                            .value=${v.password}
                            @input=${(e: Event) => (this.password = (e.target as HTMLInputElement).value)}
                        />
                    </label>
                    <div class="field custom-server">
                        <span class="caption">Custom server</span>
                        <label class="field">
                            <span class="caption">Host</span>
                            <input
                                id="host"
                                type="text"
                                inputmode="url"
                                autocomplete="off"
                                placeholder="xmpp.example.com"
                                .value=${v.host}
                                @input=${(e: Event) => (this.host = (e.target as HTMLInputElement).value)}
                            />
                        </label>
                        <div class="server-row">
                            <label class="field">
                                <span class="caption">Port</span>
                                <input
                                    id="port"
                                    type="number"
                                    inputmode="numeric"
                                    min="1"
                                    max="65535"
                                    placeholder=${v.directTls ? '5223' : '5222'}
                                    .value=${v.port}
                                    @input=${(e: Event) => (this.port = (e.target as HTMLInputElement).value)}
                                />
                            </label>
                            <label class="field">
                                <span class="caption">Encryption</span>
                                <select
                                    id="tls"
                                    .value=${v.directTls ? 'direct' : 'starttls'}
                                    @change=${(e: Event) => (this.directTls = (e.target as HTMLSelectElement).value === 'direct')}
                                >
                                    <option value="starttls" ?selected=${!v.directTls}>STARTTLS</option>
                                    <option value="direct" ?selected=${v.directTls}>Direct TLS</option>
                                </select>
                            </label>
                        </div>
                        <span class="caption">Optional. Leave empty to find the server from the domain.</span>
                    </div>
                    <button
                        type="button"
                        class="disclosure"
                        id="advanced"
                        aria-expanded=${this.advanced || !!s.websocketUrl ? 'true' : 'false'}
                        aria-controls="advanced-fields"
                        @click=${() => (this.advanced = !(this.advanced || !!s.websocketUrl))}
                    >
                        ${this.advanced || !!s.websocketUrl ? 'Hide advanced' : 'Advanced'}
                    </button>
                    ${this.advanced || !!s.websocketUrl
                        ? html`<label class="field" id="advanced-fields">
                              <span class="caption">WebSocket URL</span>
                              <input
                                  id="websocket-url"
                                  type="url"
                                  inputmode="url"
                                  autocomplete="off"
                                  placeholder="wss://example.com/xmpp-websocket"
                                  .value=${v.websocketUrl}
                                  @input=${(e: Event) => (this.websocketUrl = (e.target as HTMLInputElement).value)}
                              />
                              <span class="caption">Optional. Used instead of the host above when given.</span>
                          </label>`
                        : nothing}
                    ${this.#connectionDirty
                        ? html`<p class="caption next-connect">Takes effect the next time this account connects.</p>`
                        : nothing}
                    <button type="submit" hidden></button>
                </form>

                <form class="card nick" @submit=${this.#submitNick}>
                    <div class="field">
                        ${this.editingNick
                            ? html`<input
                                  id="nick"
                                  placeholder="Your name"
                                  .value=${v.nick}
                                  @input=${(e: Event) => (this.nick = (e.target as HTMLInputElement).value)}
                              />`
                            : html`<span class="nick-text ${v.nick ? '' : 'unset'}">${v.nick || 'Not set'}</span>`}
                        <span class="caption">Your name</span>
                    </div>
                    <button
                        type="button"
                        class="pencil"
                        title="Edit your name"
                        aria-pressed=${this.editingNick ? 'true' : 'false'}
                        @click=${this.#toggleNick}
                    >
                        ${icon('edit', 20)}<span class="sr-only">Edit your name</span>
                    </button>
                </form>

                <div class="card">
                    <aim-trust-list .store=${this.store} .acc=${this.acc} .jid=${this.acc} own></aim-trust-list>
                </div>

                ${this.#linkDeviceCard()}
            </div>
            <div class="actions" slot="actions">
                <span class="status ${s.statusError ? 'error' : ''}" role="status">${s.status}</span>
                <button type="button" class="btn btn--quiet cancel" @click=${() => this.done()}>Cancel</button>
                <button
                    type="button"
                    class="btn save"
                    ?disabled=${!this.#dirty || s.saving}
                    @click=${() => this.#save()}
                >
                    ${s.saving ? 'Saving' : 'Save'}
                </button>
            </div>
        </aim-sheet>`;
    }

    /**
     * "Link a device": a button until a code is made, then the code as a QR
     * and as text, with the note the reader needs before pointing the other
     * device at it. The refusal, when there is one, sits under the button in
     * the backend's words -- what is wrong is the account's or the server's,
     * and the reader can do nothing about it from anywhere else.
     */
    #linkDeviceCard() {
        const { link, busy, error } = this.link;
        return html`<section class="card link-device" aria-label="Link a device">
            <div class="field">
                <span class="caption">Link a device</span>
                <span>Sign this account in on another device without typing the password there.</span>
            </div>
            ${link
                ? html`<div class="qr"><aim-qr-code .value=${link.uri}></aim-qr-code></div>
                      <label class="sr-only" for="link-device-uri">Device link</label>
                      <input id="link-device-uri" class="link-text" type="text" readonly .value=${link.uri} />
                      <p class="caption link-note">
                          Scan this with the other device's another.im within five minutes; it signs in without your
                          password.
                      </p>
                      <div class="link-row">
                          <button
                              type="button"
                              class="btn btn--quiet copy-link"
                              @click=${() => this.store.ui.copy(link.uri, 'Link copied')}
                          >
                              Copy
                          </button>
                          <button type="button" class="btn btn--quiet new-link" ?disabled=${busy} @click=${() => this.#linkCode?.create()}>
                              New code
                          </button>
                      </div>`
                : html`<div class="link-row">
                      <button type="button" class="btn btn--quiet make-link" ?disabled=${busy} @click=${() => this.#linkCode?.create()}>
                          ${busy ? 'Asking the server…' : 'Link a device'}
                      </button>
                  </div>`}
            ${error ? html`<p class="error link-error" role="alert">${error}</p>` : nothing}
        </section>`;
    }

    #choose() {
        this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')?.click();
    }

    async #picked(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        const s = this.#settings;
        if (!file || !s) return;
        try {
            s.publishAvatar(await encodeAvatar(file));
        } catch (err) {
            s.avatarUnreadable(err instanceof Error ? err.message : '');
        }
    }

    #toggleNick() {
        this.editingNick = !this.editingNick;
        if (this.editingNick) {
            void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('#nick')?.focus());
        }
    }

    #submit(e: Event) {
        e.preventDefault();
        if (this.#dirty) this.#save();
    }

    #submitNick(e: Event) {
        e.preventDefault();
        this.editingNick = false;
        if (this.#dirty) this.#save();
    }

    #save() {
        const v = this.#values;
        this.#settings?.save(v.password, v.nick, v.websocketUrl.trim(), v.host.trim(), this.#portNumber, v.directTls);
    }
}

registerSheet(
    'account-settings',
    (props, { store, close }) =>
        html`<aim-account-settings .store=${store} .acc=${String(props.acc ?? '')} .done=${close}></aim-account-settings>`,
);

/*
 * The rail's per-account menu (`AccountRail.qml`'s `ctx`): details, enable or
 * disable, remove. Removing drops the account's local cache, so it is asked
 * about first.
 */
contribute('account', 100, ({ acc }, store) => {
    const accounts = accountsState(store);
    const enabled = accounts.enabled(acc);
    return [
        {
            label: 'Account details…',
            icon: 'edit',
            run: () => store.ui.open('account-settings', { acc }),
        },
        {
            label: enabled ? 'Disable' : 'Enable',
            run: () => (enabled ? accounts.disable(acc) : accounts.enable(acc)),
        },
        {
            label: 'Remove…',
            icon: 'close',
            danger: true,
            separator: true,
            run: () =>
                void store.ui
                    .confirm({
                        title: 'Remove account',
                        text: `Remove ${acc}? This deletes its local cache.`,
                        confirm: 'Remove',
                        danger: true,
                    })
                    .then((ok) => ok && accounts.remove(acc)),
        },
    ];
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-account-settings': AimAccountSettings;
    }
}
