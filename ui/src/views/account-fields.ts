import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { accountSettings, type AccountSettings } from '../state/account-settings.js';
import { accountsState, type AccountsState } from '../state/accounts.js';
import { DeviceLinkCode, type DeviceLinkState } from '../state/device-link.js';
import { contribute } from './menus.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, blockRow, card, fieldRow, noteRow, settingsStyles } from './settings-rows.js';
import { t } from '../i18n/index.js';
import './qr-code.js';
import './sheets/server-info.js';
import { openXmlConsole } from '../state/xml-console-window.js';
import './sheets/xml-console.js';
import { modules } from '../edition.js';
import { certificates, certificatesByBrowser } from '../state/certificates.js';
import type { CertificateTrust } from '../protocol/generated/api.js';
import { certificateSummary } from './certificate-prompt.js';

// Where it lived first; the preferences' app-wide card shows the same lines.
export { certificateSummary };

/**
 * What can be set of one's own account, under contact info about oneself
 * (contact-info.ts), which is what "Account details" became (the user,
 * 2026-10-12: "My omemo keys and Account details are the same" -- one
 * view for every person, oneself included). Contact info draws the
 * picture, the name and the address as it draws anyone's, and the keys are
 * its Encryption tile; these are the cards only an account has, in the
 * settings rows (`settings-rows.ts`): Account (password, the server, its
 * transports and commands, with Save under them), Certificates, Link a
 * device, and the danger zone (disable, remove). The stored credential and
 * the endpoint are edited and then saved; the danger zone's verbs act at
 * once.
 *
 * Certificates lists what the user accepted although it does not verify
 * (CERTPIN, `state/certificates.ts`): per server, a pinned certificate and/or
 * an "ignore for 7 days" with its end, each removable. In the browser tab
 * the card only says that the browser decides there.
 *
 * "Link a device" is a code for another device to sign in with (`account
 * link_device`, `state/device-link.ts`), shown as a QR code and as text
 * while the page is open, and dropped from view with it.
 */
@customElement('aim-account-fields')
export class AimAccountFields extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: block;
            }

            .settings {
                max-width: none;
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

            .status.error {
                color: var(--negative);
            }

            .save-row {
                display: flex;
                gap: 8px;
                align-items: center;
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

    /** What the reader typed; null for a field left alone, which follows the stored value. */
    @state() private password: string | null = null;
    @state() private websocketUrl: string | null = null;
    @state() private host: string | null = null;
    /** The port as typed; "" is the default. */
    @state() private port: string | null = null;
    @state() private directTls: boolean | null = null;
    /** The WebSocket URL sits under a fold; it opens by itself for an account that has one. */
    @state() private advanced = false;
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
        const code = new DeviceLinkCode(this.store.backend, this.acc);
        this.#linkCode = code;
        this.link = code.state;
        this.#off.push(
            s.subscribe(() => this.rev++),
            // Saved: the fields follow the stored values again.
            s.onSaved(() => this.#forget()),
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
        // The code leaves with the page. Only from view: the token behind it
        // is the server's and stays good until used or expired, so a reader
        // who closed the page too soon can still scan a copy they made.
        this.#linkCode?.reset();
        this.#linkCode = null;
    }

    /** The edits dropped: Cancel, and a save gone through. */
    #forget() {
        this.password = null;
        this.websocketUrl = null;
        this.host = null;
        this.port = null;
        this.directTls = null;
    }

    /** The values, built once per render: the cards read them, twice each. */
    #v: ReturnType<AimAccountFields['_values']> | null = null;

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

    override render() {
        const s = this.#settings;
        if (!s) return nothing;
        return html`<div class="settings">
            ${this.#accountCard(s)} ${this.#certificatesCard()} ${this.#linkDeviceCard()} ${this.#dangerCard()}
        </div>`;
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
                this.#connectionDirty || s.status ? this.#saveRow(s) : nothing,
            ],
        );
    }

    /** The last save's word, and Cancel and Save while something is edited. */
    #saveRow(s: AccountSettings) {
        const dirty = this.#connectionDirty;
        return blockRow(
            html`<div class="save-row">
                <span class="status ${s.statusError ? 'error' : ''}" role="status">${s.status}</span>
                ${dirty
                    ? html`<button type="button" class="btn btn--quiet cancel" @click=${() => this.#forget()}>${t('Cancel')}</button>
                          <button type="button" class="btn save" ?disabled=${s.saving} @click=${() => this.#save()}>
                              ${s.saving ? t('Saving') : t('Save')}
                          </button>`
                    : nothing}
            </div>`,
            'save-bar',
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
     * The account menu's Remove, here too, where the account is on screen,
     * and Disable, which only this page offers: disabling keeps the account
     * and its cache and stops connecting; removing drops the cache, so it is
     * asked about first, and closes the page, whose subject is gone.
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
        this.store.ui.closeKind('contact-info');
    }

    #submit = (e: Event) => {
        e.preventDefault();
        if (this.#connectionDirty) this.#save();
    };

    /** The credential and the endpoint as edited; the name goes as stored (contact info edits it). */
    #save() {
        const v = this.#values;
        const s = this.#settings;
        s?.save(v.password, s.nick, v.websocketUrl.trim(), v.host.trim(), this.#portNumber, v.directTls);
    }
}

/** Removing drops the account's local cache, so it is asked about first. */
export function confirmRemove(store: Store, acc: string): Promise<boolean> {
    return store.ui.confirm({
        title: t('Remove account'),
        text: t('Remove {acc}? This deletes its local cache.', { acc }),
        confirm: t('Remove'),
        danger: true,
    });
}

/** The account's own server, whose commands the Account card offers. */
export function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

/*
 * The account menu's own items: the account itself -- contact info about
 * oneself, which is what Account details and My OMEMO keys were, one entry
 * now (the user, 2026-10-12: "Basically My omemo keys and Account details
 * are the same") -- then the connection info and the XML console, then
 * remove. No Disable here (the user, 2026-10-02: "'Disable' is basically
 * just offline"); the account's page keeps it. An account disabled there is
 * offered Enable, so it is not stranded.
 */
// Contact info's More, about oneself: one's presence, an invitation for someone new, the connection.
contribute('contact-info', 50, ({ acc, kind }, store) =>
    kind !== 'self'
        ? []
        : [
              { label: t('Set status…'), icon: 'edit', run: () => store.ui.open('presence', { acc }) },
              { label: t('Invite a contact\u2026'), icon: 'qrCode', run: () => store.ui.open('invite', { acc }) },
              { label: t('Connection info'), icon: 'globe', run: () => store.ui.open('server-info', { acc }) },
          ],
);

contribute('account', 100, ({ acc }, store) => {
    const accounts = accountsState(store);
    const disabled = accounts.known(acc) && !accounts.enabled(acc);
    return [
        {
            label: t('Account details…'),
            icon: 'edit',
            run: () => store.ui.open('contact-info', { acc, jid: acc }),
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
        'aim-account-fields': AimAccountFields;
    }
}
