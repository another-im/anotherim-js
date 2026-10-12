import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import type { ServerForm, ServerInfo, XepSupport } from '../../protocol/generated/api.js';
import { errorText } from '../../state/observable.js';
import { toMs } from '../../state/xml-console.js';
import type { PushState } from '../../state/push.js';
import { sharedStyles } from '../shared-styles.js';
import { card, infoRow, noteRow, blockRow, actionRow, settingsStyles } from '../settings-rows.js';
import { sizeText } from '../format.js';
import { registerSheet } from './registry.js';
import { icon } from '../icon.js';
import { openXmlConsole } from '../../state/xml-console-window.js';
import { xmlRecorder } from '../../state/xml-console.js';
import { deliveryOf } from '../../state/delivery.js';
import { deliveryLine } from '../delivery-sheet.js';
import { pushLine, pushOf } from '../notifications-sheet.js';
import './xml-console.js';
import { t } from '../../i18n/index.js';
import '../sheet.js';

/**
 * "Connection info" (the account menu): what the account's server is and
 * offers, as Conversations' Server info page shows it -- the connection's
 * terms (transport, TLS, SASL, stream management), the server's software
 * and identities, a checklist of the XEPs a client cares about, HTTP upload
 * and push, the server's contact addresses (XEP-0157), and what we
 * advertise ourselves (our caps). One `account server_info` read; Copy
 * takes it all as text.
 *
 * Tabs since 2026-10-12 (the user: "Connection info -- here is tabbed menu
 * with Connection info (caps go here), Supported XEPs (http upload info go
 * here), XML console (tiny variant; can be started and minimized but will
 * write a xml stream and can be open on demand); can be detached", and
 * "Notifications system information is going to Connection info"):
 * Connection (the connection, the server, its contact addresses, our caps,
 * its features), Supported XEPs (the checklist, HTTP upload, push), XML
 * console (the account's recorder, `xmlRecorder`: started here, it goes on
 * with the window closed; Open in a window detaches it as before), and
 * Notifications (whether messages reach this device while the app is
 * closed, with the Fix, and this account's push).
 */

/**
 * "XEP-0198", whatever shape the number came in; a line about an RFC
 * (roster versioning is `RFC 6121`) is named as it is.
 */
export function xepLabel(xep: string | number): string {
    const s = String(xep).trim();
    if (/^rfc/i.test(s)) return s;
    return `XEP-${s.replace(/^xep-?/i, '').padStart(4, '0')}`;
}

/** A checklist line as text: its mark, number, name and detail. */
function xepLine(x: XepSupport): string {
    return `${x.supported ? '[x]' : '[ ]'} ${xepLabel(x.xep)} ${x.name}${x.detail ? ` (${x.detail})` : ''}`;
}

/** An upload limit in words; null or 0 is no limit the server named. */
export function maxSizeText(bytes: number | null | undefined): string {
    return bytes ? sizeText(bytes) : t('No limit given');
}

function yesNo(b: boolean): string {
    return b ? t('Yes') : t('No');
}

function smText(sm: string): string {
    if (sm === 'resumed') return t('Resumed');
    if (sm === 'enabled') return t('Enabled');
    return t('Off');
}

/** How the endpoint was found: SRV records, host-meta, or the account's own. */
function endpointSourceText(source: string): string {
    if (source === 'srv') return t('SRV records');
    if (source === 'host-meta') return 'host-meta (XEP-0156)';
    if (source === 'manual') return t('Set in the account');
    return source;
}

function since(ts: number): string {
    const ms = toMs(ts);
    return ms ? new Date(ms).toLocaleString() : '';
}

/** The XEP-0157 contact addresses: the serverinfo form's `*-addresses` fields. */
export function contactAddresses(forms: ServerForm[]): Array<{ kind: string; values: string[] }> {
    const out: Array<{ kind: string; values: string[] }> = [];
    for (const f of forms ?? []) {
        if (f.form_type !== 'http://jabber.org/network/serverinfo') continue;
        for (const [name, v] of Object.entries(f.fields ?? {})) {
            const values = (v ?? []).map(String).filter(Boolean);
            if (values.length) out.push({ kind: name, values });
        }
    }
    return out;
}

/** The kind of address in words: `abuse-addresses` → "Abuse". */
function addressKind(field: string): string {
    const kinds: Record<string, string> = {
        'abuse-addresses': t('Abuse'),
        'admin-addresses': t('Admin'),
        'feedback-addresses': t('Feedback'),
        'sales-addresses': t('Sales'),
        'security-addresses': t('Security'),
        'status-addresses': t('Status'),
        'support-addresses': t('Support'),
    };
    return kinds[field] ?? field;
}

/** The whole page as plain text, for Copy. */
export function serverInfoText(acc: string, info: ServerInfo): string {
    const c = info.connection;
    const sw = info.server_software;
    const lines: string[] = [];
    lines.push(`${t('Connection info')}: ${acc} (${info.domain})`, '');
    lines.push(`[${t('Connection')}]`);
    lines.push(`${t('Transport')}: ${c.transport} ${c.host}:${c.port}`);
    lines.push(`${t('Direct TLS')}: ${yesNo(c.direct_tls)}`);
    if (c.endpoint_source) lines.push(`${t('Endpoint found by')}: ${endpointSourceText(c.endpoint_source)}`);
    lines.push(`${t('TLS')}: ${[c.tls_version, c.cipher].filter(Boolean).join(' ')}`);
    if (c.channel_binding) lines.push(`${t('Channel binding')}: ${c.channel_binding}`);
    lines.push(`${t('SASL mechanism')}: ${c.sasl_mechanism}`);
    lines.push(`SASL2: ${yesNo(c.sasl2)}, FAST: ${yesNo(c.fast)}, Bind 2: ${yesNo(c.bind2)}, CSI: ${yesNo(c.csi)}`);
    lines.push(`${t('Stream management')}: ${smText(c.sm)}`);
    if (c.connected_since) lines.push(`${t('Connected since')}: ${since(c.connected_since)}`);
    lines.push('', `[${t('Server')}]`);
    if (sw?.name) lines.push(`${t('Software')}: ${[sw.name, sw.version, sw.os && `(${sw.os})`].filter(Boolean).join(' ')}`);
    for (const id of info.identities ?? []) lines.push(`${t('Identity')}: ${id.category}/${id.type}${id.name ? ` ${id.name}` : ''}`);
    lines.push('', `[${t('Supported XEPs')}]`);
    for (const x of info.xeps ?? []) lines.push(xepLine(x));
    lines.push('', `[${t('HTTP upload')}]`);
    if (info.http_upload?.service) {
        lines.push(`${t('Service')}: ${info.http_upload.service}`);
        lines.push(`${t('Maximum file size')}: ${maxSizeText(info.http_upload.max_file_size)}`);
    } else lines.push(t('Not offered by this server'));
    lines.push('', `[${t('Push')}]`);
    lines.push(`${t('Supported')}: ${yesNo(info.push?.supported)}`);
    lines.push(`${t('Registered targets')}: ${info.push?.targets ?? 0}`);
    const contacts = contactAddresses(info.forms);
    if (contacts.length) {
        lines.push('', `[${t('Contact addresses')}]`);
        for (const a of contacts) lines.push(`${addressKind(a.kind)}: ${a.values.join(', ')}`);
    }
    const caps = info.our_caps;
    if (caps) {
        lines.push('', `[${t('Our capabilities')}]`);
        lines.push(`${t('Node')}: ${caps.node}`, `${t('Version hash')}: ${caps.ver} (${caps.hash})`);
        for (const id of caps.identities ?? []) lines.push(`${t('Identity')}: ${id.category}/${id.type}${id.name ? ` ${id.name}` : ''}`);
        for (const f of caps.features ?? []) lines.push(`  ${f}`);
    }
    lines.push('', `[${t('Server features')}]`);
    for (const f of info.features ?? []) lines.push(`  ${f}`);
    return lines.join('\n') + '\n';
}

/** Connection info's pages. */
type InfoTab = 'connection' | 'xeps' | 'console' | 'notifications';

@customElement('aim-server-info')
export class AimServerInfo extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 720px;
                --sheet-body: var(--background);
            }

            /* The tabs over the pages, as the media browser has them. */
            .tabs {
                display: flex;
                gap: 4px;
                margin-bottom: 12px;
                overflow-x: auto;
            }

            .tab {
                flex: 1 0 auto;
                padding: 8px 10px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
                white-space: nowrap;
            }

            .tab[aria-selected='true'] {
                background: var(--field);
                color: var(--text-primary);
                font-weight: 600;
            }

            .console-bar,
            .console-start {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 8px;
            }

            .console-bar {
                margin-bottom: 8px;
            }

            .console-bar .recording {
                flex: 1 1 auto;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            .console-bar .recording::before {
                content: '';
                display: inline-block;
                width: 8px;
                height: 8px;
                margin-right: 6px;
                border-radius: 50%;
                background: var(--negative);
            }

            .console-bar .btn,
            .console-start .btn {
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }

            .delivery--warn .sub {
                color: var(--warning);
            }

            .settings {
                user-select: text;
                -webkit-user-select: text;
                -webkit-touch-callout: default;
            }

            .xep {
                display: grid;
                grid-template-columns: 1.5em auto 1fr;
                align-items: baseline;
                gap: 8px;
                min-height: 0;
                padding: 8px 16px;
            }

            .xep .mark {
                font-weight: 700;
                text-align: center;
            }

            .xep.yes .mark {
                color: var(--positive);
            }

            .xep.no .mark {
                color: var(--negative);
            }

            .xep.no .name {
                color: var(--text-dim);
            }

            .xep .num {
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                color: var(--text-dim);
                white-space: nowrap;
            }

            .xep .name {
                overflow-wrap: anywhere;
            }

            .xep .detail {
                grid-column: 3;
                margin-top: -4px;
                overflow-wrap: anywhere;
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            ul.ns {
                margin: 0;
                padding: 0;
                list-style: none;
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            ul.ns li + li {
                margin-top: 4px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';

    @state() private info: ServerInfo | null = null;
    @state() private failed = '';
    @state() private showCaps = false;
    @state() private showFeatures = false;
    @state() private tab: InfoTab = 'connection';
    @state() private rev = 0;
    @state() private push!: PushState;

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        const push = pushOf(this.store);
        this.push = push.state;
        this.#off = [xmlRecorder(this.store, this.acc).subscribe(bump), deliveryOf(this.store).subscribe(bump), push.subscribe((p) => (this.push = p))];
        void this.refresh();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    async refresh(): Promise<void> {
        try {
            this.info = await this.store.api.accountServerInfo(this.acc);
            this.failed = '';
        } catch (err) {
            this.failed = errorText(err) || t('Could not read the server info.');
        }
    }

    #connection(info: ServerInfo) {
        const c = info.connection;
        return card({ title: t('Connection'), cls: 'connection' }, [
            infoRow({ label: t('Transport'), value: c.transport }),
            infoRow({ label: t('Server'), value: c.port ? `${c.host}:${c.port}` : c.host, mono: true }),
            infoRow({ label: t('Direct TLS'), value: yesNo(c.direct_tls), cls: 'direct-tls' }),
            c.endpoint_source
                ? infoRow({ label: t('Endpoint found by'), value: endpointSourceText(c.endpoint_source), cls: 'endpoint-source' })
                : nothing,
            infoRow({ label: t('TLS'), value: [c.tls_version, c.cipher].filter(Boolean).join(' ') || t('None'), mono: true }),
            c.channel_binding ? infoRow({ label: t('Channel binding'), value: c.channel_binding, mono: true }) : nothing,
            infoRow({ label: t('SASL mechanism'), value: c.sasl_mechanism, mono: true }),
            infoRow({ label: 'SASL2', value: yesNo(c.sasl2) }),
            infoRow({ label: 'FAST', value: yesNo(c.fast) }),
            infoRow({ label: 'Bind 2', value: yesNo(c.bind2) }),
            infoRow({ label: t('Stream management'), value: smText(c.sm), cls: 'sm' }),
            infoRow({ label: t('Client state indication'), value: yesNo(c.csi) }),
            c.connected_since ? infoRow({ label: t('Connected since'), value: since(c.connected_since) }) : nothing,
        ]);
    }

    #server(info: ServerInfo) {
        const sw = info.server_software;
        return card({ title: t('Server'), desc: info.domain, cls: 'server' }, [
            infoRow({
                label: t('Software'),
                value: sw?.name ? [sw.name, sw.version].filter(Boolean).join(' ') : t('Not told'),
                subtitle: sw?.os || undefined,
                cls: 'software',
            }),
            ...(info.identities ?? []).map((id) =>
                infoRow({ label: t('Identity'), value: `${id.category}/${id.type}`, subtitle: id.name || undefined, mono: true }),
            ),
        ]);
    }

    #xeps(info: ServerInfo) {
        const xeps = info.xeps ?? [];
        const yes = xeps.filter((x) => x.supported).length;
        return card(
            { title: t('Supported XEPs'), desc: t('{n} of {total}', { n: yes, total: xeps.length }), cls: 'xeps' },
            xeps.map(
                (x) => html`<div class="row xep ${x.supported ? 'yes' : 'no'}" data-xep=${String(x.xep)}>
                    <span class="mark" aria-label=${x.supported ? t('Supported') : t('Not supported')}
                        >${x.supported ? '✓' : '✗'}</span
                    >
                    <span class="num">${xepLabel(x.xep)}</span>
                    <span class="name">${x.name}</span>
                    ${x.detail ? html`<span class="detail">${x.detail}</span>` : nothing}
                </div>`,
            ),
        );
    }

    #upload(info: ServerInfo) {
        const up = info.http_upload;
        return card(
            { title: t('HTTP upload'), cls: 'upload' },
            up?.service
                ? [
                      infoRow({ label: t('Service'), value: up.service, mono: true }),
                      infoRow({ label: t('Maximum file size'), value: maxSizeText(up.max_file_size), cls: 'max-size' }),
                  ]
                : [noteRow(t('Not offered by this server'))],
        );
    }

    #push(info: ServerInfo) {
        return card({ title: t('Push'), cls: 'push' }, [
            infoRow({ label: t('Supported'), value: yesNo(info.push?.supported) }),
            infoRow({ label: t('Registered targets'), value: String(info.push?.targets ?? 0) }),
        ]);
    }

    #contacts(info: ServerInfo) {
        const list = contactAddresses(info.forms);
        if (!list.length) return nothing;
        return card(
            { title: t('Contact addresses'), cls: 'contacts' },
            list.map((a) => infoRow({ label: addressKind(a.kind), value: html`${a.values.map((v) => html`<div>${v}</div>`)}`, mono: true })),
        );
    }

    #caps(info: ServerInfo) {
        const caps = info.our_caps;
        if (!caps) return nothing;
        return card({ title: t('Our capabilities'), desc: t('What this client advertises'), cls: 'caps' }, [
            infoRow({ label: t('Node'), value: caps.node, mono: true }),
            infoRow({ label: t('Version hash'), value: caps.ver, subtitle: caps.hash, mono: true }),
            ...(caps.identities ?? []).map((id) =>
                infoRow({ label: t('Identity'), value: `${id.category}/${id.type}`, subtitle: id.name || undefined, mono: true }),
            ),
            actionRow({
                title: t('Features ({n})', { n: caps.features?.length ?? 0 }),
                cls: 'caps-toggle',
                expanded: this.showCaps,
                controls: 'caps-features',
                onClick: () => (this.showCaps = !this.showCaps),
            }),
            this.showCaps
                ? blockRow(html`<ul class="ns" id="caps-features">${(caps.features ?? []).map((f) => html`<li>${f}</li>`)}</ul>`)
                : nothing,
        ]);
    }

    #features(info: ServerInfo) {
        const features = info.features ?? [];
        return card({ title: t('Server features'), desc: t('What the server announces (disco#info)'), cls: 'features' }, [
            actionRow({
                title: t('Features ({n})', { n: features.length }),
                cls: 'features-toggle',
                expanded: this.showFeatures,
                controls: 'server-features',
                onClick: () => (this.showFeatures = !this.showFeatures),
            }),
            this.showFeatures
                ? blockRow(html`<ul class="ns" id="server-features">${features.map((f) => html`<li>${f}</li>`)}</ul>`)
                : nothing,
        ]);
    }

    #body() {
        if (this.tab === 'console') return this.#console();
        if (this.tab === 'notifications') return this.#notifications();
        if (this.failed && !this.info) return html`<p class="dim failed">${this.failed}</p>`;
        const info = this.info;
        if (!info) return html`<p class="dim">${t('Reading…')}</p>`;
        if (this.tab === 'xeps') {
            return html`<div class="settings">${this.#xeps(info)} ${this.#upload(info)} ${this.#push(info)}</div>`;
        }
        return html`<div class="settings">
            ${this.#connection(info)} ${this.#server(info)} ${this.#contacts(info)} ${this.#caps(info)} ${this.#features(info)}
        </div>`;
    }

    #tabs() {
        const tabs: Array<[InfoTab, string]> = [
            ['connection', t('Connection')],
            ['xeps', t('Supported XEPs')],
            ['console', t('XML console')],
            ['notifications', t('Notifications')],
        ];
        return html`<div class="tabs" role="tablist" aria-label=${t('Connection info')}>
            ${tabs.map(
                ([id, label]) => html`<button
                    type="button"
                    role="tab"
                    class="tab"
                    data-tab=${id}
                    aria-selected=${this.tab === id ? 'true' : 'false'}
                    @click=${() => (this.tab = id)}
                >
                    ${label}
                </button>`,
            )}
        </div>`;
    }

    /**
     * The account's recorder: Start, and then the console itself, tiny,
     * with Stop and Open in a window; closing the window leaves it running.
     */
    #console() {
        void this.rev;
        const rec = xmlRecorder(this.store, this.acc);
        const detach = html`<button type="button" class="btn btn--quiet detach" @click=${() => void openXmlConsole(this.store, this.acc)}>
            ${icon('openInNew', 16)}${t('Open in a window')}
        </button>`;
        if (!rec.running) {
            return html`<div class="settings">
                ${card({ title: t('XML console'), cls: 'console-off', desc: t("This account's XML stream as it goes. Once started it goes on recording with this window closed, until stopped.") }, [
                    html`<div class="row console-start">
                        <button type="button" class="btn start-console" @click=${() => void rec.open()}>${icon('playArrow', 16)}${t('Start')}</button>
                        ${detach}
                    </div>`,
                ])}
            </div>`;
        }
        return html`<div class="console-bar">
                <span class="recording" role="status">${t('Recording')}</span>
                <button type="button" class="btn btn--quiet stop-console" @click=${() => {
                    rec.close();
                    this.rev++;
                }}>${icon('close', 16)}${t('Stop')}</button>
                ${detach}
            </div>
            <aim-xml-console embedded .store=${this.store} .acc=${this.acc} .console=${rec}></aim-xml-console>`;
    }

    /** Whether messages reach this device while the app is closed (the delivery check, its Fix), and this account's push. */
    #notifications() {
        const a = deliveryOf(this.store).assessment;
        return html`<div class="settings">
            ${card({ title: t('Delivery'), cls: 'delivery-card' }, [
                actionRow({
                    title: t('Delivery'),
                    subtitle: deliveryLine(a),
                    cls: `delivery ${a.warn ? 'delivery--warn' : ''}`,
                    trailing: { button: t('Fix…') },
                    onClick: () => this.store.ui.open('delivery'),
                }),
                infoRow({ label: t('Push'), value: pushLine(this.push, this.acc), cls: 'push-state' }),
            ])}
        </div>`;
    }

    override render() {
        const info = this.info;
        const data = this.tab === 'connection' || this.tab === 'xeps';
        return html`<aim-sheet heading=${t('Connection info')}>
            ${this.#tabs()} ${this.#body()}
            ${data
                ? html`<button slot="actions" class="btn btn--quiet refresh" @click=${() => void this.refresh()}>${t('Refresh')}</button>`
                : nothing}
            ${data && info
                ? html`<button slot="actions" class="btn copy" @click=${() => void this.store.ui.copy(serverInfoText(this.acc, info))}>
                      ${t('Copy')}
                  </button>`
                : nothing}
        </aim-sheet>`;
    }
}

registerSheet(
    'server-info',
    (props, { store }) =>
        html`<aim-server-info .store=${store} .acc=${String(props.acc ?? '')} .tab=${(String(props.tab ?? 'connection') as InfoTab)}></aim-server-info>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-server-info': AimServerInfo;
    }
}
