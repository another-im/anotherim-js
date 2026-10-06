import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { accountSettings, encodeAvatar, type AccountSettings } from '../state/account-settings.js';
import { accountsState, type AccountsState } from '../state/accounts.js';
import { DeviceLinkCode, type DeviceLinkState } from '../state/device-link.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, blockRow, card, fieldRow, infoRow, noteRow, settingsStyles } from './settings-rows.js';
import { shortJid } from './format.js';
import { t } from '../i18n/index.js';
import { icon } from './icon.js';
import './avatar.js';
import './qr-code.js';
import './sheet.js';
import './trust-list.js';
import './sheets/server-info.js';
import './sheets/xml-console.js';
import { openXmlConsole } from '../state/xml-console-window.js';
import { setXmlConsoleBacklog, xmlConsoleBacklogOn } from '../state/xml-console.js';
import { modules } from '../edition.js';
import { certificates, certificatesByBrowser } from '../state/certificates.js';
import type { CertificateTrust } from '../protocol/generated/api.js';
import { certificateSummary } from './certificate-prompt.js';

// Where it lived first; the preferences' app-wide card shows the same lines.
export { certificateSummary };

/**
 * One account's details: `AccountSettingsPage.qml`, as a sheet (`kind:
 * 'account-settings'`, props `{acc}`). One column of cards
 * (`settings-rows.ts`): Profile (picture, name), Account (address,
 * password, the server), Encryption (the OMEMO devices), Link a device,
 * and the danger zone (disable, remove). The stored credential, the
 * endpoint and the published name are edited and then saved; the picture
 * and the OMEMO controls are not -- each is applied the moment it is picked,
 * so Cancel has nothing to undo there. Save closes the sheet once the save
 * has gone through, as the Qt page does on `saved()`.
 *
 * Certificates lists what the user accepted although it does not verify
 * (CERTPIN, `state/certificates.ts`): per server, a pinned certificate and/or
 * an "ignore for 7 days" with its end, each removable. In the browser tab
 * the card only says that the browser decides there.
 *
 * "Link a device" is the third kind of thing on the page: a code for another
 * device to sign in with (`account link_device`, `state/device-link.ts`),
 * shown as a QR code and as text while the sheet is open, and dropped from
 * view with it.
 */
@customElement('aim-account-settings')
export class AimAccountSettings extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 640px;
                --sheet-body: var(--background);
                --pad: var(--gutter);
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
                border-radius: var(--radius-card);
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
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .avatar-status.error,
            .status.error {
                color: var(--negative);
            }

            .row.block.avatar {
                justify-items: center;
                gap: 6px;
            }

            .jid {
                display: block;
                max-width: 100%;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* The name row: the name (or its field) where a title goes, the pencil at the right. */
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
                border-radius: var(--radius-control);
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

            .link-note {
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .link-row {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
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
    /** The account's pinned certificates and exceptions; null until read. */
    @state() private certs: CertificateTrust[] | null = null;

    #settings: AccountSettings | null = null;
    #accounts: AccountsState | null = null;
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
        this.#v = null; // the values are rebuilt from this update's fields
        if (this.#settings?.acc !== this.acc || !this.#settings) this.#bind();
    }

    #bind() {
        this.#unbind();
        if (!this.store || !this.acc) return;
        const s = accountSettings(this.store, this.acc);
        this.#settings = s;
        this.#accounts = accountsState(this.store);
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
        let ownHash = this.store.avatars.hashFor(this.acc, this.acc);
        this.#off.push(
            s.subscribe(() => this.rev++),
            s.onSaved(() => this.done()),
            // Only our own picture is drawn here; a contact's new avatar
            // used to re-render the whole page.
            this.store.avatars.subscribe(() => {
                const now = this.store.avatars.hashFor(this.acc, this.acc);
                if (now === ownHash) return;
                ownHash = now;
                this.rev++;
            }),
            this.#accounts.subscribe(() => this.rev++),
            code.subscribe((st) => (this.link = st)),
        );
        // Each opening reads afresh: another frontend may have changed them.
        s.refresh();
        this.certs = null;
        if (!certificatesByBrowser()) {
            // An answer to the certificate prompt changes the list.
            this.#off.push(certificates(this.store).subscribe(() => void this.#loadCerts()));
            void this.#loadCerts();
        }
    }

    async #loadCerts() {
        const acc = this.acc;
        try {
            const list = await certificates(this.store).list(acc);
            if (acc === this.acc) this.certs = Array.isArray(list) ? list : [];
        } catch {
            if (acc === this.acc) this.certs = [];
        }
    }

    #unbind() {
        for (const off of this.#off.splice(0)) off();
        this.#settings = null;
        this.#accounts = null;
        // The code leaves with the sheet. Only from view: the token behind it
        // is the server's and stays good until used or expired, so a reader
        // who closed the sheet too soon can still scan a copy they made.
        this.#linkCode?.reset();
        this.#linkCode = null;
    }

    /** The values, built once per render: five cards read them, twice each. */
    #v: ReturnType<AimAccountSettings['_values']> | null = null;

    get #values() {
        return (this.#v ??= this._values());
    }

    /** @internal what the fields show: the reader's edit, else the stored value. */
    _values() {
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
        return html`<aim-sheet heading=${t('Account details')}>
            <div class="settings">
                ${this.#profileCard(s)} ${this.#accountCard(s)} ${this.#encryptionCard()} ${this.#certificatesCard()}
                ${this.#linkDeviceCard()}
                ${this.#dangerCard()}
            </div>
            <div class="actions" slot="actions">
                <span class="status ${s.statusError ? 'error' : ''}" role="status">${s.status}</span>
                <button type="button" class="btn btn--quiet cancel" @click=${() => this.done()}>${t('Cancel')}</button>
                <button
                    type="button"
                    class="btn save"
                    ?disabled=${!this.#dirty || s.saving}
                    @click=${() => this.#save()}
                >
                    ${s.saving ? t('Saving') : t('Save')}
                </button>
            </div>
        </aim-sheet>`;
    }

    /** The picture with its chip of buttons, and the name with its pencil. */
    #profileCard(s: AccountSettings) {
        const v = this.#values;
        const busy = s.avatarBusy;
        const hasAvatar = this.store.avatars.hashFor(this.acc, this.acc) !== '';
        return card({ title: t('Profile'), cls: 'profile', onSubmit: this.#submitNick }, [
            blockRow(
                html`<div class="picture ${busy ? 'busy' : ''}">
                        <button
                            class="tap"
                            type="button"
                            title=${t('Choose a picture')}
                            ?disabled=${busy}
                            @click=${this.#choose}
                        >
                            <aim-avatar .acc=${this.acc} .jid=${this.acc} .name=${shortJid(this.acc)}></aim-avatar>
                        </button>
                        ${busy
                            ? nothing
                            : html`<div class="chip">
                                  <button
                                      type="button"
                                      class="set-avatar"
                                      title=${t('Choose a picture')}
                                      @click=${this.#choose}
                                  >
                                      ${icon('image', 20)}<span class="sr-only">${t('Choose a picture')}</span>
                                  </button>
                                  ${hasAvatar
                                      ? html`<button
                                            type="button"
                                            class="remove-avatar"
                                            title=${t('Remove the picture')}
                                            @click=${() => s.clearAvatar()}
                                        >
                                            ${icon('close', 20)}<span class="sr-only">${t('Remove the picture')}</span>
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
                        ? html`<p class="avatar-status ${s.avatarError ? 'error' : ''}" role="status">
                              ${s.avatarStatus}
                          </p>`
                        : nothing}`,
                'avatar',
            ),
            html`<div class="row nick">
                <span class="text">
                    ${this.editingNick
                        ? html`<input
                              id="nick"
                              aria-label=${t('Your name')}
                              placeholder=${t('Your name')}
                              .value=${v.nick}
                              @input=${(e: Event) => (this.nick = (e.target as HTMLInputElement).value)}
                          />`
                        : html`<span class="nick-text ${v.nick ? '' : 'unset'}">${v.nick || t('Not set')}</span>`}
                    <span class="sub">${t('Your name, as others see it.')}</span>
                </span>
                <button
                    type="button"
                    class="pencil"
                    title=${t('Edit your name')}
                    aria-pressed=${this.editingNick ? 'true' : 'false'}
                    @click=${this.#toggleNick}
                >
                    ${icon('edit', 20)}<span class="sr-only">${t('Edit your name')}</span>
                </button>
            </div>`,
        ]);
    }

    /** The address, the credential and where the server is. */
    #accountCard(s: AccountSettings) {
        const v = this.#values;
        const advanced = this.advanced || !!s.websocketUrl;
        return card(
            {
                title: t('Account'),
                cls: 'account',
                onSubmit: this.#submit,
                tail: html`<button type="submit" hidden></button>`,
            },
            [
                infoRow({ label: t('XMPP address'), value: html`<span class="jid">${this.acc}</span>` }),
                fieldRow({
                    label: t('Password'),
                    htmlFor: 'password',
                    control: html`<input
                        id="password"
                        type="password"
                        autocomplete="current-password"
                        .value=${v.password}
                        @input=${(e: Event) => (this.password = (e.target as HTMLInputElement).value)}
                    />`,
                }),
                fieldRow({
                    label: t('Custom server'),
                    htmlFor: 'host',
                    cls: 'custom-server',
                    hint: t('Optional. Leave empty to find the server from the domain.'),
                    control: html`<input
                            id="host"
                            type="text"
                            inputmode="url"
                            autocomplete="off"
                            placeholder="xmpp.example.com"
                            .value=${v.host}
                            @input=${(e: Event) => (this.host = (e.target as HTMLInputElement).value)}
                        />
                        <div class="pair">
                            <label>
                                <span class="label">${t('Port')}</span>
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
                            <label>
                                <span class="label">${t('Encryption')}</span>
                                <select
                                    id="tls"
                                    .value=${v.directTls ? 'direct' : 'starttls'}
                                    @change=${(e: Event) =>
                                        (this.directTls = (e.target as HTMLSelectElement).value === 'direct')}
                                >
                                    <option value="starttls" ?selected=${!v.directTls}>STARTTLS</option>
                                    <option value="direct" ?selected=${v.directTls}>${t('Direct TLS')}</option>
                                </select>
                            </label>
                        </div>`,
                }),
                actionRow({
                    id: 'advanced',
                    title: t('Advanced'),
                    subtitle: t('A WebSocket endpoint, used instead of the host above.'),
                    expanded: advanced,
                    controls: 'advanced-fields',
                    onClick: () => (this.advanced = !advanced),
                }),
                ...(modules.transports
                    ? [
                          actionRow({
                              title: t('Transports'),
                              subtitle: t('The networks this server reaches: Telegram, Matrix, telephone.'),
                              cls: 'transports',
                              onClick: () => this.store.ui.open('transports', { acc: this.acc }),
                          }),
                      ]
                    : []),
                actionRow({
                    title: t('Server commands'),
                    subtitle: t('What {server} offers to do (XEP-0050).', { server: domainOf(this.acc) }),
                    cls: 'server-commands',
                    onClick: () =>
                        this.store.ui.open('adhoc', { acc: this.acc, jid: domainOf(this.acc), name: domainOf(this.acc) }),
                }),
                advanced
                    ? fieldRow({
                          id: 'advanced-fields',
                          label: t('WebSocket URL'),
                          htmlFor: 'websocket-url',
                          hint: t('Optional. Used instead of the host above when given.'),
                          control: html`<input
                              id="websocket-url"
                              type="url"
                              inputmode="url"
                              autocomplete="off"
                              placeholder="wss://example.com/xmpp-websocket"
                              .value=${v.websocketUrl}
                              @input=${(e: Event) => (this.websocketUrl = (e.target as HTMLInputElement).value)}
                          />`,
                      })
                    : nothing,
                this.#connectionDirty
                    ? noteRow(t('Takes effect the next time this account connects.'), { cls: 'next-connect' })
                    : nothing,
            ],
        );
    }

    #encryptionCard() {
        return card(
            {
                title: t('Encryption'),
                cls: 'encryption',
                desc: t("This device's OMEMO key, the account's other devices, and how far each is trusted."),
            },
            [blockRow(html`<aim-trust-list .store=${this.store} .acc=${this.acc} .jid=${this.acc} own></aim-trust-list>`)],
        );
    }

    /**
     * The certificates the user accepted for this account's servers although
     * they do not verify, each a row whose button forgets it (asked first:
     * the next connect then judges the server's certificate as any other).
     */
    #certificatesCard() {
        const desc = t('Server certificates you chose to accept although they could not be verified.');
        if (certificatesByBrowser()) {
            return card({ title: t('Certificates'), cls: 'certificates', desc }, [
                noteRow(
                    t(
                        'In a browser tab the browser checks the server’s certificate, and another.im cannot accept one for you: open the server’s address in a tab and accept its certificate there, or use the desktop or Android app.',
                    ),
                    { cls: 'certs-browser' },
                ),
            ]);
        }
        const list = this.certs ?? [];
        return card({ title: t('Certificates'), cls: 'certificates', desc }, [
            ...(list.length
                ? list.map((c) =>
                      actionRow({
                          title: c.host,
                          subtitle: certificateSummary(c),
                          cls: 'cert',
                          trailing: { button: t('Remove') },
                          onClick: () => void this.#untrust(c.host),
                      }),
                  )
                : [noteRow(t('None.'), { cls: 'certs-none' })]),
        ]);
    }

    async #untrust(host: string) {
        const ok = await this.store.ui.confirm({
            title: t('Stop trusting this certificate?'),
            text: t('The next time {host} is connected to, its certificate is checked as any other.', { host }),
            confirm: t('Remove'),
            danger: true,
        });
        if (!ok) return;
        try {
            await certificates(this.store).remove(this.acc, host);
        } catch (err) {
            this.store.ui.toast(err instanceof Error ? err.message : String(err));
        }
        await this.#loadCerts();
    }

    /**
     * "Link a device": a row until a code is made, then the code as a QR
     * and as text, with the note the reader needs before pointing the other
     * device at it. The refusal, when there is one, sits under the row in
     * the backend's words -- what is wrong is the account's or the server's,
     * and the reader can do nothing about it from anywhere else.
     */
    #linkDeviceCard() {
        const { link, busy, error } = this.link;
        return card(
            {
                title: t('Link a device'),
                cls: 'link-device',
                desc: t('Sign this account in on another device without typing the password there.'),
            },
            [
                link
                    ? blockRow(
                          html`<div class="qr"><aim-qr-code .value=${link.uri}></aim-qr-code></div>
                              <label class="sr-only" for="link-device-uri">${t('Device link')}</label>
                              <input id="link-device-uri" class="link-text" type="text" readonly .value=${link.uri} />
                              <p class="link-note">
                                  ${t("Scan this with the other device's another.im within five minutes; it signs in without your password.")}
                              </p>
                              <div class="link-row">
                                  <button
                                      type="button"
                                      class="btn btn--quiet copy-link"
                                      @click=${() => this.store.ui.copy(link.uri, t('Link copied'))}
                                  >
                                      ${t('Copy')}
                                  </button>
                                  <button
                                      type="button"
                                      class="btn btn--quiet new-link"
                                      ?disabled=${busy}
                                      @click=${() => this.#linkCode?.create()}
                                  >
                                      ${t('New code')}
                                  </button>
                              </div>`,
                          'link-code',
                      )
                    : actionRow({
                          title: busy ? t('Asking the server…') : t('Link a device'),
                          subtitle: t('Shows a code for the other device to scan.'),
                          cls: 'make-link',
                          disabled: busy,
                          onClick: () => this.#linkCode?.create(),
                      }),
                error ? noteRow(error, { cls: 'link-error', error: true }) : nothing,
            ],
        );
    }

    /*
     * The rail menu's other two verbs, here too, where the account is on
     * screen: disabling keeps the account and its cache and stops connecting;
     * removing drops the cache, so it is asked about first, and closes the
     * sheet, whose subject is gone.
     */
    #dangerCard() {
        const accounts = this.#accounts!;
        const enabled = accounts.enabled(this.acc);
        return card({ title: t('Danger zone'), cls: 'danger' }, [
            actionRow({
                title: enabled ? t('Disable account') : t('Enable account'),
                subtitle: enabled
                    ? t('Stays on this device with its messages, but does not connect.')
                    : t('Connects again the next time another.im starts, and now.'),
                cls: 'toggle-enabled',
                trailing: { button: enabled ? t('Disable') : t('Enable') },
                onClick: () => (enabled ? accounts.disable(this.acc) : accounts.enable(this.acc)),
            }),
            actionRow({
                title: t('Remove account…'),
                subtitle: t('Deletes its local cache on this device. The account itself stays on the server.'),
                cls: 'remove-account',
                danger: true,
                trailing: { button: t('Remove') },
                onClick: () => void this.#remove(),
            }),
        ]);
    }

    async #remove() {
        const ok = await confirmRemove(this.store, this.acc);
        if (!ok) return;
        this.#accounts?.remove(this.acc);
        this.done();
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

    #submit = (e: Event) => {
        e.preventDefault();
        if (this.#dirty) this.#save();
    };

    #submitNick = (e: Event) => {
        e.preventDefault();
        this.editingNick = false;
        if (this.#dirty) this.#save();
    };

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

/** Removing drops the account's local cache, so it is asked about first. */
function confirmRemove(store: Store, acc: string): Promise<boolean> {
    return store.ui.confirm({
        title: t('Remove account'),
        text: t('Remove {acc}? This deletes its local cache.', { acc }),
        confirm: t('Remove'),
        danger: true,
    });
}

/** The account's own server, whose commands the Account card offers. */
function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

/*
 * The account menu's own items: details, the connection info and the XML
 * console, remove. No Disable here (the user, 2026-10-02: "'Disable' is
 * basically just offline"); the account page keeps it. An account disabled
 * there is offered Enable, so it is not stranded.
 */
contribute('account', 100, ({ acc }, store) => {
    const accounts = accountsState(store);
    const disabled = accounts.known(acc) && !accounts.enabled(acc);
    return [
        {
            label: t('Account details…'),
            icon: 'edit',
            run: () => store.ui.open('account-settings', { acc }),
        },
        disabled && { label: t('Enable'), icon: 'power', run: () => accounts.enable(acc) },
        {
            label: t('Connection info'),
            icon: 'globe',
            run: () => store.ui.open('server-info', { acc }),
        },
        {
            label: t('XML console'),
            icon: 'code',
            // Its own window where there can be one, the sheet on Android
            // or when the window would not open (state/xml-console-window.ts).
            run: () => void openXmlConsole(store, acc),
        },
        {
            // The backend's ring of recent elements, so a console opened
            // after the fact shows what led up to it (state/xml-console.ts).
            // One setting for the installation, not the account.
            label: t('Keep the last 300 stanzas in memory'),
            icon: 'schedule',
            checked: xmlConsoleBacklogOn(store),
            run: () => setXmlConsoleBacklog(store, !xmlConsoleBacklogOn(store)),
        },
        {
            label: t('Remove…'),
            icon: 'trash',
            danger: true,
            separator: true,
            run: () => void confirmRemove(store, acc).then((ok) => ok && accounts.remove(acc)),
        },
    ];
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-account-settings': AimAccountSettings;
    }
}
