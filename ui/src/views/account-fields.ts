import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { accountSettings, type AccountSettings } from '../state/account-settings.js';
import { accountsState, type AccountsState } from '../state/accounts.js';
import { blocking } from '../state/blocking.js';
import { DeviceLinkCode, type DeviceLinkState } from '../state/device-link.js';
import { historySync, outdatedWords, type HistoryLine } from '../state/history-sync.js';
import { confirmOwner } from '../state/owner-check.js';
import { settingsGate } from '../state/settings-gate.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, blockRow, card, fieldRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { t, tn } from '../i18n/index.js';
import './qr-code.js';
import { certificates, certificatesByBrowser } from '../state/certificates.js';
import type { CertificateTrust } from '../protocol/generated/api.js';
import { certificateSummary } from './certificate-prompt.js';
import { reason } from '../state/reason.js';
import './route-chooser.js';
import type { AimRouteChooser, RouteChangeDetail } from './route-chooser.js';
import { confirmOlderSignIn } from '../state/sign-in-protocol.js';
import { DIRECT, NO_ADDRESS, routeAddress, routeKind, routesByBrowser, sameRoute, webSocketOnly, type Route } from '../state/route.js';

// Where it lived first; the preferences' app-wide card shows the same lines.
export { certificateSummary };

/**
 * One account's settings, on its page opened from the account menu
 * (account-page.ts). What the page adds of its own (the account's push) is slotted in
 * after the Account card and its Password on the server. The picture, the name and the keys are the account's
 * profile (contact info about oneself); these are the cards only an
 * account has, in the settings rows (`settings-rows.ts`): Account
 * (the stored password and the server, with Save under them), Password on
 * the server (the password changed at the server), Certificates, Link a
 * device, Blocked contacts and the danger zone (disable, remove).
 * The stored credential and the endpoint are edited and then saved; the
 * danger zone's verbs act at once.
 *
 * The route (directly, through Tor, I2P or a SOCKS5 proxy;
 * `aim-route-chooser`, `state/route.ts`) is under the server, with the live
 * one in words under it ("Connected through Tor at 127.0.0.1:9050.") as
 * AccountSettingsPage.qml's Connection card has it. Saving a changed route
 * restarts the account's connection, which a note says while it is edited,
 * and libtacky's refusal stands under it in full. A browser tab has no
 * route to choose: its page dials, and no proxy applies there.
 *
 * "Modern sign-in protocol" is libtacky's `sasl2` (`state/sign-in-protocol.ts`):
 * a switch that acts at once and shows what libtacky took, off only after a
 * warning, and after a second one naming PLAIN on an account that has signed
 * in over SASL2. Over WebSocket (the browser tab, an account with a WebSocket
 * URL) a line says it means SASL2 only where the server offers it.
 *
 * Certificates lists what the user accepted although it does not verify
 * (CERTPIN, `state/certificates.ts`): per server, a pinned certificate and/or
 * an "ignore for 7 days" with its end, each removable. In the browser tab
 * the card only says that the browser decides there.
 *
 * "Link a device" is a code for another device to sign in with (`account
 * link_device`, `state/device-link.ts`), shown as a QR code and as text
 * while the page is open, and dropped from view with it; asked for only
 * after the device's own unlock (`state/owner-check.ts`).
 *
 * Encrypted history is libtacky's `history` (`state/history-sync.ts`): the
 * switch and one line on where it stands.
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

            .row.note.route-live.connected {
                color: var(--positive);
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

    /** The pane's section look (`.settings.paned`), for a host that draws it so. */
    @property({ type: Boolean }) paned = false;

    /** What the reader typed; null for a field left alone, which follows the stored value. */
    @state() private password: string | null = null;
    @state() private websocketUrl: string | null = null;
    @state() private host: string | null = null;
    /** The port as typed; "" is the default. */
    @state() private port: string | null = null;
    @state() private directTls: boolean | null = null;
    /** The route as chosen; null follows the stored one. */
    @state() private route: Route | null = null;
    /** The WebSocket URL sits under a fold; it opens by itself for an account that has one. */
    @state() private advanced = false;
    /** The server password change's fields: open, and what is typed in them. */
    @state() private pwOpen = false;
    @state() private pwCurrent = '';
    @state() private pwNext = '';
    @state() private pwRepeat = '';
    /** A word of the form's own, before anything is sent: the new ones differ, or none. */
    @state() private pwProblem = '';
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
        this.route = null;
        this.advanced = false;
        this.#closePassword();
        const store = this.store;
        const acc = this.acc;
        const code = new DeviceLinkCode(store.backend, acc, () => confirmOwner(store, t('Link a device'), acc));
        this.#linkCode = code;
        this.link = code.state;
        this.#off.push(
            s.subscribe(() => this.rev++),
            // Saved: the fields follow the stored values again.
            s.onSaved(() => this.#forget()),
            this.#accounts.subscribe(() => this.rev++),
            historySync(this.store).subscribe(() => this.rev++),
            blocking(this.store).subscribe(() => this.rev++),
            code.subscribe((st) => (this.link = st)),
            // The app's PIN asked again (the app left, Android): what was typed and the code on show go with the cards.
            settingsGate(store).subscribe(() => {
                if (settingsGate(store).locked) {
                    this.#forget();
                    this.#closePassword();
                    code.reset();
                }
                this.rev++;
            }),
            settingsGate(store).hold(),
        );
        // Each opening reads afresh: another frontend may have changed them.
        s.refresh();
        void blocking(this.store).refresh(acc, 30_000);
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
        this.route = null;
        // What was typed under the other choices goes too.
        this.renderRoot?.querySelector<AimRouteChooser>('aim-route-chooser')?.reset();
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
            route: this.route ?? s?.route ?? DIRECT,
        };
    }

    /** The port field as a number: "" is 0, the default. */
    get #portNumber(): number {
        const t = this.#values.port.trim();
        return t === '' ? 0 : Number(t);
    }

    /** Whether the credential or the endpoint differ, which is what waits for the next connect. */
    get #endpointDirty(): boolean {
        const s = this.#settings;
        if (!s) return false;
        const v = this.#values;
        if (v.password !== s.password || v.websocketUrl.trim() !== s.websocketUrl) return true;
        // A browser tab has no host, port or mode to edit (`webSocketOnly`).
        return (
            !webSocketOnly() &&
            (v.host.trim() !== s.host ||
                this.#portNumber !== s.port ||
                v.directTls !== s.directTls)
        );
    }

    /** Whether the route as chosen differs from the stored one: saving it reconnects. */
    get #routeDirty(): boolean {
        const s = this.#settings;
        if (!s || routesByBrowser()) return false;
        return !sameRoute(this.#values.route, s.route);
    }

    /** Anything to save. */
    get #connectionDirty(): boolean {
        return this.#endpointDirty || this.#routeDirty;
    }

    override render() {
        const s = this.#settings;
        if (!s) return nothing;
        return html`<div class="settings ${this.paned ? 'paned' : ''}">
            ${settingsGate(this.store).locked ? this.#lockedCard() : html`${this.#accountCard(s)}${this.#passwordCard(s)}`}<slot></slot>${this.#moreCard()}
            ${settingsGate(this.store).locked ? nothing : this.#certificatesCard()} ${this.#dangerCard()}
        </div>`;
    }

    /** The passwords, the server and the certificates while the app's PIN stands before them (state/settings-gate.ts): one row that asks. */
    #lockedCard() {
        return card({ title: t('Account'), cls: 'account locked' }, [
            actionRow({
                title: t('Password, server and connection route.'),
                glyph: 'lock',
                cls: 'gate-open',
                onClick: () => void settingsGate(this.store).ask(),
            }),
        ]);
    }

    /** The address, the credential and where the server is. */
    #accountCard(s: AccountSettings) {
        const v = this.#values;
        return card(
            {
                title: t('Account'),
                cls: 'account',
                onSubmit: this.#submit,
                tail: html`<button type="submit" hidden></button>`,
            },
            [
                fieldRow({
                    // What the app signs in with; the server's own is the
                    // next card's to change.
                    label: t('Password on this device'),
                    htmlFor: 'password',
                    hint: t('Does not change it on the server'),
                    control: html`<input
                        id="password"
                        type="password"
                        autocomplete="current-password"
                        .value=${v.password}
                        @input=${(e: Event) => (this.password = (e.target as HTMLInputElement).value)}
                    />`,
                }),
                ...this.#endpointRows(s),
                ...this.#routeRows(s),
                this.#signInProtocolRow(s),
                this.#endpointDirty
                    ? noteRow(t('Takes effect the next time this account connects.'), { cls: 'next-connect' })
                    : nothing,
                this.#connectionDirty || s.status ? this.#saveRow(s) : nothing,
            ],
        );
    }

    /**
     * The password at the server: libtacky's `account change_password`
     * with the current password and the new one, typed twice; its refusal in
     * full under the fields, and on success the stored password the new one
     * (libtacky stores it) and the fields folded. Only while the account is
     * connected: the request goes over its stream.
     */
    #passwordCard(s: AccountSettings) {
        const pc = s.passwordChange;
        if (!this.pwOpen) {
            return card({ title: t('Password on the server'), cls: 'change-password' }, [
                actionRow({
                    id: 'change-password',
                    title: t('Change password…'),
                    subtitle: t('On the server; saved here too'),
                    onClick: () => {
                        s.clearPasswordStatus();
                        this.pwOpen = true;
                    },
                }),
                pc.status && !pc.error ? noteRow(pc.status, { cls: 'password-status' }) : nothing,
            ]);
        }
        const online = this.#accounts?.connState(this.acc) === 'connected';
        const problem = this.pwProblem || (pc.error ? pc.status : '');
        const field = (id: string, label: string, value: string, set: (v: string) => void, autocomplete: string) =>
            fieldRow({
                label,
                htmlFor: id,
                control: html`<input
                    id=${id}
                    type="password"
                    autocomplete=${autocomplete}
                    .value=${value}
                    @input=${(e: Event) => {
                        set((e.target as HTMLInputElement).value);
                        this.pwProblem = '';
                        s.clearPasswordStatus();
                    }}
                />`,
            });
        return card(
            {
                title: t('Password on the server'),
                cls: 'change-password',
                onSubmit: (e: Event) => {
                    e.preventDefault();
                    void this.#changePassword(s);
                },
                tail: html`<button type="submit" hidden></button>`,
            },
            [
                field('password-current', t('Current password'), this.pwCurrent, (v) => (this.pwCurrent = v), 'current-password'),
                field('password-new', t('New password'), this.pwNext, (v) => (this.pwNext = v), 'new-password'),
                field('password-repeat', t('Repeat password'), this.pwRepeat, (v) => (this.pwRepeat = v), 'new-password'),
                online ? nothing : noteRow(t('Connect the account to change its password.'), { cls: 'password-offline' }),
                problem ? noteRow(problem, { cls: 'password-error', error: true }) : nothing,
                blockRow(
                    html`<div class="save-row">
                        <span class="status" role="status">${pc.busy ? pc.status : ''}</span>
                        <button type="button" class="btn btn--quiet cancel" @click=${() => this.#closePassword()}>${t('Cancel')}</button>
                        <button type="button" class="btn change" ?disabled=${pc.busy || !online || !this.pwNext} @click=${() => void this.#changePassword(s)}>
                            ${t('Change password')}
                        </button>
                    </div>`,
                    'password-bar',
                ),
            ],
        );
    }

    /** Check the form, then ask the server; folded on success. */
    async #changePassword(s: AccountSettings) {
        if (s.passwordChange.busy || this.#accounts?.connState(this.acc) !== 'connected') return;
        if (!this.pwNext) {
            this.pwProblem = t('Type the new password.');
            return;
        }
        if (this.pwNext !== this.pwRepeat) {
            this.pwProblem = t('The passwords do not match.');
            return;
        }
        this.pwProblem = '';
        const acc = this.acc;
        const ok = await s.changePassword(this.pwCurrent, this.pwNext);
        if (ok && acc === this.acc) {
            // The field follows the stored password again: the new one.
            this.password = null;
            this.#closePassword(false);
        }
    }

    /** Fold the change's fields and drop what was typed; `clear` its last word too. */
    #closePassword(clear = true) {
        this.pwOpen = false;
        this.pwCurrent = '';
        this.pwNext = '';
        this.pwRepeat = '';
        this.pwProblem = '';
        if (clear) this.#settings?.clearPasswordStatus();
    }

    /**
     * Where the server is: a host, port and TLS mode by hand, with a
     * WebSocket URL under a fold; in a browser tab, which reaches the
     * server only by a WebSocket, the URL alone.
     */
    #endpointRows(s: AccountSettings) {
        const v = this.#values;
        const urlInput = html`<input
            id="websocket-url"
            type="url"
            inputmode="url"
            autocomplete="off"
            placeholder="wss://example.com/xmpp-websocket"
            .value=${v.websocketUrl}
            @input=${(e: Event) => (this.websocketUrl = (e.target as HTMLInputElement).value)}
        />`;
        if (webSocketOnly()) {
            return [
                fieldRow({
                    label: t('WebSocket URL'),
                    htmlFor: 'websocket-url',
                    cls: 'websocket',
                    hint: t('Optional. Leave empty to find the address from the domain.'),
                    control: urlInput,
                }),
            ];
        }
        const advanced = this.advanced || !!s.websocketUrl;
        return [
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
                title: t('WebSocket'),
                subtitle: t('Used instead of the host above'),
                expanded: advanced,
                controls: 'advanced-fields',
                onClick: () => (this.advanced = !advanced),
            }),
            advanced
                ? fieldRow({
                      id: 'advanced-fields',
                      label: t('WebSocket URL'),
                      htmlFor: 'websocket-url',
                      hint: t('Optional. Used instead of the host above when given.'),
                      control: urlInput,
                  })
                : nothing,
        ];
    }

    /**
     * The route: the chooser, the route in use in words, libtacky's refusal
     * of the last one saved, and what saving a new one does. None in a
     * browser tab.
     */
    #routeRows(s: AccountSettings) {
        if (routesByBrowser()) return [];
        const r = this.#values.route;
        return [
            html`<div class="row field route">
                <aim-route-chooser
                    .proxy=${r.proxy}
                    .tor=${r.tor}
                    .i2p=${r.i2p}
                    @route-change=${(e: CustomEvent<RouteChangeDetail>) => (this.route = e.detail)}
                ></aim-route-chooser>
            </div>`,
            this.#liveRoute(),
            s.routeError ? noteRow(s.routeError, { cls: 'route-error', error: true }) : nothing,
            this.#routeDirty && r.proxy !== NO_ADDRESS
                ? noteRow(t('Saving reconnects the account, ending any call or transfer it has going.'), { cls: 'route-note' })
                : nothing,
        ];
    }

    /** The sign-in protocol's switch: on at once, off after the warning (two on an account that used SASL2). */
    #signInProtocolRow(s: AccountSettings) {
        return [
            toggleRow({
                title: t('Modern sign-in protocol'),
                subtitle: t('SASL2. Turn off only if your server needs it.'),
                cls: 'sasl2',
                keywords: 'SASL SASL2 LDAP',
                checked: s.sasl2,
                disabled: s.sasl2Busy,
                busy: s.sasl2Busy,
                onChange: (on) => void this.#setSasl2(s, on),
            }),
            // Over WebSocket (a browser tab, or an account with a WebSocket
            // URL) libtacky takes SASL2 only where it is offered: ejabberd
            // offers none there, and the HTTP server's TLS binds to nothing.
            webSocketOnly() || s.websocketUrl !== ''
                ? noteRow(t('Over WebSocket: SASL2 only when the server offers it.'), { cls: 'sasl2-ws' })
                : nothing,
            s.sasl2Error ? noteRow(s.sasl2Error, { cls: 'sasl2-error', error: true }) : nothing,
            // The way back when the server really changed (a proxy, a
            // migration): here only, never from the refusal's words.
            s.signInPinned
                ? actionRow({
                      cls: 'forget-sign-in',
                      title: t('Forget sign-in security history'),
                      danger: true,
                      trailing: 'none',
                      disabled: s.sasl2Busy,
                      onClick: () => void this.#forgetSignIn(s),
                  })
                : nothing,
        ];
    }

    async #forgetSignIn(s: AccountSettings) {
        const ok = await this.store.ui.confirm({
            title: t('Forget sign-in security history?'),
            text: t('The next sign-in will accept whatever the server offers.'),
            note: t("Only do this if your server's admin changed the server."),
            confirm: t('Forget'),
            danger: true,
            safeFocus: true,
        });
        if (ok) await s.forgetSignInHistory();
    }

    async #setSasl2(s: AccountSettings, on: boolean) {
        const used = s.sasl2Used;
        if (!on && !(await confirmOlderSignIn(this.store.ui, used))) return;
        await s.setSasl2(on, !on && used);
    }

    /** The route the account's link takes, as the rail knows it, and whether it is up. */
    #liveRoute() {
        const accounts = this.#accounts;
        if (!accounts || !accounts.enabled(this.acc)) return nothing;
        const live = accounts.route(this.acc);
        const at = routeAddress(live);
        if (!at) return nothing;
        const up = accounts.connState(this.acc) === 'connected';
        return noteRow(liveRouteText(routeKind(live), at, up), { cls: `route-live ${up ? 'connected' : ''}` });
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
        // Only while there are any: the
        // certificate prompt explains acceptance when it happens. A browser
        // tab, whose requests the browser checks alone, has none to list.
        const list = this.certs ?? [];
        if (certificatesByBrowser() || !list.length) return nothing;
        return card(
            {
                title: t('Certificates'),
                cls: 'certificates',
                desc: t('Accepted without verification'),
            },
            list.map((c) =>
                actionRow({
                    title: c.host,
                    subtitle: certificateSummary(c),
                    cls: 'cert',
                    trailing: { button: t('Remove') },
                    onClick: () => void this.#untrust(c.host),
                }),
            ),
        );
    }

    async #untrust(host: string) {
        const ok = await this.store.ui.confirm({
            title: t('Stop trusting this certificate?'),
            text: t("{host}'s certificate is checked again at the next connection.", { host }),
            confirm: t('Remove'),
            danger: true,
        });
        if (!ok) return;
        try {
            await certificates(this.store).remove(this.acc, host);
        } catch (err) {
            this.store.ui.toast(reason(err));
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
    #linkDeviceRows() {
        const { link, busy, error } = this.link;
        return [
            link
                ? blockRow(
                      html`<span class="title">${t('Link a device')}</span>
                          <div class="qr"><aim-qr-code .value=${link.uri}></aim-qr-code></div>
                          <label class="sr-only" for="link-device-uri">${t('Device link')}</label>
                          <input id="link-device-uri" class="link-text" type="text" readonly .value=${link.uri} />
                          <p class="link-note">
                              ${t("Scan within five minutes with the other device's another.im.")}
                          </p>
                          ${link.way ? html`<p class="link-note link-way">${t('The other device needs version 1.5 or newer.')}</p>` : nothing}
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
                      subtitle: t('Sign in on another device with a code'),
                      cls: 'make-link',
                      disabled: busy,
                      onClick: () => this.#linkCode?.create(),
                  }),
            error ? noteRow(error, { cls: 'link-error', error: true }) : nothing,
        ];
    }

    /**
     * What the account opens elsewhere, in one card (the owner, 2026-12-24: a
     * card for each row striped the page): its blocked contacts (NOTIFY.md §4:
     * its XEP-0191 list, here because it says whose list it is; only where the
     * server blocks, as Block… everywhere), another
     * device's sign-in, its sticker packs.
     */
    #moreCard() {
        const acc = this.acc;
        return card({ title: t('Tools'), cls: 'blocked link-device tools', bare: true }, [
            blocking(this.store).supported(acc)
                ? actionRow({
                      title: t('Blocked contacts'),
                      subtitle: t('They cannot message or call you.'),
                      cls: 'blocked-contacts',
                      onClick: () => this.store.ui.open('blocked-contacts', { acc }),
                  })
                : nothing,
            ...this.#linkDeviceRows(),
            actionRow({ title: t('Stickers'), cls: 'stickers', onClick: () => this.store.ui.open('sticker-packs', { acc, tab: 'all' }) }),
        ]);
    }

    /*
     * Disconnect (Reconnect while it lasts): this account off the network
     * for this run, kept enabled.
     * The account menu's Remove, here too, where the account is on screen,
     * and Disable, which only this page offers: disabling keeps the account
     * and its cache and stops connecting; removing drops the cache, so it is
     * asked about first, and closes the page, whose subject is gone.
     */
    #dangerCard() {
        const accounts = this.#accounts!;
        const enabled = accounts.enabled(this.acc);
        const off = accounts.disconnected(this.acc);
        return card({ title: t('Danger zone'), cls: 'danger' }, [
            enabled
                ? actionRow({
                      title: off ? t('Reconnect') : t('Disconnect'),
                      subtitle: off ? t('Disconnected') : t('Until you reconnect or restart the app'),
                      cls: 'disconnect',
                      trailing: { button: off ? t('Reconnect') : t('Disconnect') },
                      onClick: () => (off ? void accounts.reconnect(this.acc) : accounts.disconnect(this.acc)),
                  })
                : nothing,
            actionRow({
                title: enabled ? t('Disable account') : t('Enable account'),
                subtitle: enabled
                    ? t('Stays offline until you enable it')
                    : t('Connects now and at every start'),
                cls: 'toggle-enabled',
                trailing: { button: enabled ? t('Disable') : t('Enable') },
                onClick: () => (enabled ? accounts.disable(this.acc) : accounts.enable(this.acc)),
            }),
            actionRow({
                title: t('Log out…'),
                subtitle: t('Deletes its messages and keys here'),
                cls: 'remove-account',
                danger: true,
                trailing: { button: t('Log out') },
                onClick: () => void this.#remove(),
            }),
            actionRow({
                title: t('Delete account…'),
                subtitle: t('On the server too, with all messages'),
                cls: 'delete-account',
                danger: true,
                trailing: { button: t('Delete') },
                onClick: () =>
                    void deleteAccount(this.store, this.acc).then((gone) => {
                        if (gone) this.dispatchEvent(new CustomEvent('account-removed', { bubbles: true, composed: true, detail: this.acc }));
                    }),
            }),
        ]);
    }

    async #remove() {
        const ok = await confirmRemove(this.store, this.acc);
        if (!ok) return;
        this.#accounts?.logOut(this.acc);
        // The page's subject is gone: whoever drew it goes back to its list.
        this.dispatchEvent(new CustomEvent('account-removed', { bubbles: true, composed: true, detail: this.acc }));
    }

    #submit = (e: Event) => {
        e.preventDefault();
        if (this.#connectionDirty) this.#save();
    };

    /**
     * The credential and the endpoint as edited; the name goes as stored
     * (contact info edits it). A browser tab shows no host, port or mode, so
     * the stored ones go back as they are, as does the route it has no
     * chooser for.
     */
    #save() {
        const v = this.#values;
        const s = this.#settings;
        if (!s) return;
        if (webSocketOnly()) {
            s.save(v.password, s.nick, v.websocketUrl.trim(), s.host, s.port, s.directTls, routesByBrowser() ? s.route : v.route);
            return;
        }
        s.save(v.password, s.nick, v.websocketUrl.trim(), v.host.trim(), this.#portNumber, v.directTls, routesByBrowser() ? s.route : v.route);
    }
}

/** The line under the route chooser: through what, at where, and whether the link is up yet. */
export function liveRouteText(kind: 'direct' | 'tor' | 'i2p' | 'proxy', at: string, connected: boolean): string {
    switch (kind) {
        case 'tor':
            return connected ? t('Connected through Tor at {address}.', { address: at }) : t('Connecting through Tor at {address}…', { address: at });
        case 'i2p':
            return connected ? t('Connected through I2P at {address}.', { address: at }) : t('Connecting through I2P at {address}…', { address: at });
        default:
            return connected ? t('Connected through {address}.', { address: at }) : t('Connecting through {address}…', { address: at });
    }
}

/**
 * A question behind the app's PIN on Android (state/settings-gate.ts): the
 * gate first, then `question`, which goes with a No if the gate closes over
 * it. Put at once where there is no PIN or the gate is passed.
 */
async function askedBehindGate(store: Store, question: () => Promise<boolean>): Promise<boolean> {
    const gate = settingsGate(store);
    const release = gate.hold();
    try {
        if (gate.locked && !(await gate.ask())) return false;
        return await question();
    } finally {
        release();
    }
}

/**
 * Removing drops the account's whole store here, its keys with it, so it is
 * asked about first, behind the app's PIN where there is one. Whatever the
 * account's state: a refused sign-in and a sign-up given up go the same way.
 */
export function confirmRemove(store: Store, acc: string): Promise<boolean> {
    return askedBehindGate(store, () =>
        store.ui.confirm({
            title: t('Log out'),
            text: t('Log out of {acc}? Its messages and keys are deleted here. Encrypted chats may not open again.', { acc }),
            confirm: t('Log out'),
            danger: true,
        }),
    );
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-account-fields': AimAccountFields;
    }
}

/**
 * Encrypted history (`state/history-sync.ts`): the switch, then one line on
 * where it stands. Nothing until the setting is read. Settings' Per-account page
 * draws them (preferences.ts).
 */
export function historyRows(store: Store, acc: string): TemplateResult[] {
    const sync = historySync(store);
    const on = sync.on(acc);
    if (on === null) return [];
    const old = sync.outdated(acc);
    const line = on ? sync.line(acc) : null;
    return [
        ...old.map((d) =>
            actionRow({
                title: outdatedWords(d),
                cls: 'history-outdated',
                trailing: { button: t('Dismiss') },
                onClick: () => sync.dismissOutdated(acc, d.device),
            }),
        ),
        toggleRow({
            title: t('Share history between my devices'),
            subtitle: t('Only with devices you verified'),
            checked: on,
            cls: 'history-switch',
            onChange: (yes) => sync.set(acc, yes),
        }),
        // Not "Up to date" under a device that passes nothing on.
        ...(line && !(old.length && line.kind === 'current') ? [historyLine(store, acc, line)] : []),
    ];
}

function historyLine(store: Store, acc: string, line: HistoryLine): TemplateResult {
    switch (line.kind) {
        case 'verify':
            return actionRow({
                title: t('Verify another device to get older messages'),
                cls: 'history-verify',
                onClick: () => store.ui.open('encryption-info', { acc, jid: acc }),
            });
        case 'fetching':
            return noteRow(
                line.total > 0
                    ? tn('Fetching encrypted history… {done} of {n} chat', 'Fetching encrypted history… {done} of {n} chats', line.total, { done: line.done })
                    : t('Fetching encrypted history…'),
                { cls: 'history-line fetching' },
            );
        case 'current':
            return noteRow(t('Up to date'), { cls: 'history-line current' });
    }
}

/**
 * Delete account…: the account removed at its server (libtacky's `account
 * unregister`, XEP-0077's <remove/>), then here as Log out removes it.
 * Only while it is connected, since the request goes over its stream; behind
 * the app's PIN where there is one (`askedBehindGate`), then asked
 * first, the yes waiting for a phrase to be typed, as nothing brings the
 * account back. libtacky disables the account before the server answers;
 * a refusal leaves it on the device, enabled again as it was, with the
 * server's words. True once it is gone.
 */
export async function deleteAccount(store: Store, acc: string): Promise<boolean> {
    const accounts = accountsState(store);
    if (accounts.connState(acc) !== 'connected') {
        store.ui.toast(t('Connect the account to delete it.'));
        return false;
    }
    const ok = await askedBehindGate(store, () =>
        store.ui.confirm({
            title: t('Delete account?'),
            text: t('{acc} is deleted on the server, and then from this device.', { acc }),
            list: [t('Your contacts, groups and messages kept on the server go with it.'), t('The address may be given to someone else later.')],
            note: t('This cannot be undone.'),
            typePhrase: t('Yes, I want this. Yes, despite everything.'),
            confirm: t('Delete account'),
            danger: true,
        }),
    );
    if (!ok) return false;
    const enabled = accounts.enabled(acc);
    store.ui.toast(t('Deleting {acc}…', { acc }));
    try {
        await store.api.wire.account.unregister({ acc });
    } catch (err) {
        if (enabled) accounts.enable(acc);
        store.ui.toast(t('The server did not delete the account: {reason}', { reason: reason(err) }));
        return false;
    }
    accounts.remove(acc);
    store.ui.toast(t('{acc} was deleted.', { acc }));
    return true;
}
