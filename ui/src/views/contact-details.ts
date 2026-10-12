import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import { sameChat, type VCardName } from '../protocol/model.js';
import type { AppState, Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { omemoChats } from '../state/omemo-chat.js';
import { gateways, networkName } from '../state/gateways.js';
import { showText } from '../state/peer-presence.js';
import { subscriptionRequests } from '../state/requests.js';
import { menuItems } from './menus.js';

/**
 * The glyph for a client identity type (XEP-0030's client/pc, phone, tablet,
 * web; libtacky's `client_form`): a desktop, a phone, a globe; a
 * desktop for anything unknown.
 */
export function deviceGlyph(form: string): 'desktop' | 'smartphone' | 'globe' {
    switch (form) {
        case 'phone':
        case 'tablet':
        case 'handheld':
            return 'smartphone';
        case 'web':
            return 'globe';
        default:
            return 'desktop';
    }
}
/** One online resource of theirs, as the "Online on" list draws it. */
export interface OnlineDevice {
    resource: string;
    /** The client identity's type (`client_form`): pc, phone, web, ... */
    form: string;
    /** The client's name from its caps (`client.name`), "" until resolved. */
    client: string;
    /** Its show: chat, available ("" reads the same), away, xa, dnd. */
    show: string;
    status: string;
    /** XEP-0319: idle since, microseconds; 0 (or absent) for in use now. */
    idleSince?: number;
}

/** How available a show is, most first: free to chat, online, away, extended away, do not disturb. */
function showRank(show: string): number {
    switch (show) {
        case 'chat':
            return 0;
        case '':
        case 'available':
            return 1;
        case 'away':
            return 2;
        case 'xa':
            return 3;
        case 'dnd':
            return 4;
        default:
            return 5;
    }
}

/** What a device row is called: its client's name when the caps gave one, else the resource. */
export function deviceName(d: OnlineDevice): string {
    return d.client || d.resource;
}

/**
 * The "Online on" order: the device used last first (XEP-0319, as the chat
 * header picks the status it shows -- state/peer-presence.ts
 * byLastInteraction), one in use now before the idle ones, the idle ones
 * from the most recently used; then the most available, by name, by
 * resource; stable.
 */
export function byAvailability(a: OnlineDevice, b: OnlineDevice): number {
    const ai = a.idleSince ?? 0;
    const bi = b.idleSince ?? 0;
    const idle = Number(ai > 0) - Number(bi > 0);
    if (idle) return idle;
    if (ai !== bi) return bi - ai;
    const r = showRank(a.show) - showRank(b.show);
    if (r) return r;
    const n = deviceName(a).localeCompare(deviceName(b));
    if (n) return n;
    return a.resource < b.resource ? -1 : a.resource > b.resource ? 1 : 0;
}

import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './avatar.js';
import './media-browser.js';
import './sheet.js';
import './encryption-info.js';

/** What the two of you share, as the roster has it (`ContactDetailsPage.qml` `sharingNote`). */
export function sharingNote(subscription = '', ask = ''): string {
    if (subscription === 'both') return t("You can each see the other's status.");
    if (subscription === 'to') return t('You see their status. They cannot see yours.');
    if (subscription === 'from') return t('They see your status. You cannot see theirs.');
    if (ask === 'subscribe') return t('Waiting for them to approve your request.');
    return t("Neither of you can see the other's status.");
}

/**
 * One contact: `ContactDetailsPage.qml`, opened from the name in the chat
 * header or the header menu. Who the roster says they are, what they say
 * of themselves (the vCard's name fields, `vcard fetch`), what the two of
 * you share and where they are online. Everything OMEMO -- their devices,
 * ours, trust, the switch -- is one row here, "Encryption information" with
 * the chat's padlock and state, which opens that window
 * (`encryption-info.ts`); nothing here is editable, so there is nothing to
 * save.
 *
 * A peer behind the Matrix gateway is never asked for presence: the gateway
 * grants none (matrix.tcl), so the button would wait for good. What they
 * offer to do (XEP-0050) is not here: it is the chat header menu's own
 * "Commands…" entry (contacts.ts; the user, 2026-10-02).
 */
@customElement('aim-contact-details')
export class AimContactDetails extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }

            /* Beside the chat, this element is the column the sheet fills. */
            :host([inline]) {
                display: flex;
                flex-direction: column;
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
            }

            .top {
                display: flex;
                justify-content: center;
                margin-bottom: 14px;
                --size: 112px;
            }

            .fact {
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
            }

            .fact > span {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* "Online on": one device per line -- its glyph, its name (and
               the resource, when the name is the client's), and what it
               shows -- never a wrapping run of names. */
            ul.devices {
                list-style: none;
                margin: 2px 0 0;
                padding: 0;
                display: grid;
                gap: 4px;
            }

            .device {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
            }

            .device > svg {
                flex: none;
                color: var(--text-dim);
            }

            /* The name gives way first; the show keeps its word up to
               half the line, and a long status line is cut after it. */
            .device-name {
                flex: 1 1 0;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .device-resource {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .device-show {
                flex: 0 1 auto;
                max-width: 50%;
                min-width: 0;
                text-align: right;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .device-show::before {
                content: '';
                display: inline-block;
                width: 8px;
                height: 8px;
                margin-right: 6px;
                border-radius: 50%;
                background: var(--positive);
                vertical-align: middle;
            }

            .device-show.away::before,
            .device-show.xa::before {
                background: var(--warning);
            }

            .device-show.dnd::before {
                background: var(--negative);
            }

            /* What each of you sees of the other, and the verbs that change it. */
            .sub-actions {
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 4px;
            }

            .sub-actions .btn--quiet {
                padding: 6px 10px;
                margin-left: -10px;
                text-align: left;
            }

            .sub-actions .stop {
                color: var(--negative);
            }

            .pending {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 4px 10px;
            }

            .pending .sent {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .pending .btn--quiet {
                margin-left: 0;
            }

            .fact > strong {
                display: block;
                font-weight: normal;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .unset {
                color: var(--text-dim);
            }

            .caption {
                margin: 0;
            }

            .request {
                justify-self: start;
            }
        `,
        css`
            /* The Encryption information row: padlock, title and state, chevron. */
            .row-button {
                display: flex;
                align-items: center;
                gap: 12px;
                width: 100%;
                padding: 4px 0;
                text-align: left;
                border-radius: var(--radius-control);
            }

            .row-button .lock {
                display: grid;
                place-items: center;
                color: var(--positive);
            }

            .row-button.off .lock {
                color: var(--warning);
            }

            .row-button .text {
                flex: 1;
                min-width: 0;
                display: grid;
                gap: 1px;
            }

            .row-button .encryption-state {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .row-button > svg {
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** Drawn as the column beside the chat, not a sheet (`state/details.ts`). */
    @property({ type: Boolean, reflect: true }) inline = false;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    @state() private snapshot!: AppState;

    @state() private encryptionRev = 0;

    /** Their online resources, most available first (libtacky's `presence resources`). */
    @state() private devices: OnlineDevice[] = [];

    /** The name fields of their vCard; null until answered, all empty when they published none. */
    @state() private vcard: VCardName | null = null;

    #unsubscribe: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.snapshot = this.store.state;
        this.#unsubscribe = [
            this.store.subscribe((s) => (this.snapshot = s)),
            gateways(this.store).subscribe(() => this.requestUpdate()),
            omemoChats(this.store).subscribe(() => this.encryptionRev++),
            this.store.onConnected((acc) => {
                if (acc !== this.acc) return;
                void this.#readDevices();
                void this.#readVCard();
            }),
            // A device coming, going or changing its show redraws its line.
            this.store.backend.on('presence', 'Changed', (args) => {
                if (String(args.acc ?? '') === this.acc && String(args.jid ?? '') === this.jid) void this.#readDevices();
            }),
            // A request from them arriving or being answered elsewhere.
            subscriptionRequests(this.store).subscribe(() => this.requestUpdate()),
        ];
        gateways(this.store).ensure(this.acc);
        void this.#readDevices();
        void this.#readVCard();
    }

    /** What they published about themselves; a vCard that is not there is an empty one, not an error (vcard.tcl). */
    async #readVCard() {
        if (!this.acc || !this.jid) return;
        try {
            this.vcard = await this.store.api.vcardFetch(this.acc, this.jid);
        } catch {
            // Offline, or a server without vcard-temp: the card shows the roster's name alone.
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const fn of this.#unsubscribe) fn();
        this.#unsubscribe = [];
    }

    /** Their online resources and each one's device form (`presence resources`); a service has none. */
    async #readDevices() {
        if (!this.acc || !this.jid || !this.jid.includes('@')) return;
        try {
            const v = await this.store.backend.request<Record<string, JsonValue>>('presence', 'resources', {
                acc: this.acc,
                jid: this.jid,
            });
            this.devices = Object.entries(v ?? {})
                .map(([resource, p]) => {
                    const r = (p ?? {}) as {
                        client_form?: JsonValue;
                        client?: JsonValue;
                        show?: JsonValue;
                        status?: JsonValue;
                        idle_since?: JsonValue;
                    };
                    const client = r.client && typeof r.client === 'object' && !Array.isArray(r.client) ? r.client : {};
                    return {
                        resource,
                        form: String(r.client_form ?? ''),
                        client: typeof client.name === 'string' ? client.name : '',
                        show: String(r.show ?? ''),
                        status: String(r.status ?? ''),
                        idleSince: Number(r.idle_since ?? 0) || 0,
                    };
                })
                .sort(byAvailability);
        } catch {
            // Nothing answered: no "Online on" line.
        }
    }

    override render() {
        const s = this.snapshot;
        // The chat list's record is the roster's; the roster itself stands in
        // for a contact the list has not drawn yet.
        const entry = s.chats.find((c) => sameChat(c, this.acc, this.jid));
        const item = s.roster.find((r) => r.jid === this.jid);
        const name = entry?.name || item?.name || '';
        const subscription = entry?.subscription ?? item?.subscription ?? '';
        const ask = entry?.ask ?? item?.ask ?? '';
        const approved = asFlag(entry?.approved ?? item?.approved);
        const rostered = entry ? entry.source === 'roster' : !!item;
        // Their presence is what lets messages through where the server
        // refuses strangers (docs/discovery.md); asking is the one thing to
        // do here until they answer. A Matrix peer never answers: the
        // gateway grants no presence, so the ask is not offered.
        const via = gateways(this.store).ofPeer(this.acc, this.jid);
        const matrix = via?.kind === 'matrix';

        return html`<aim-sheet heading=${t('Contact info')} ?inline=${this.inline}>
            <div class="top"><aim-avatar .acc=${this.acc} .jid=${this.jid} .name=${name || this.jid}></aim-avatar></div>

            <section class="card">
                <div class="fact">
                    <span>${t('XMPP address')}</span>
                    <strong class="jid">${this.jid}</strong>
                </div>
                <div class="fact">
                    <span>${t('Name')}</span>
                    <strong class="name ${name ? '' : 'unset'}">${name || t('Not set')}</strong>
                </div>
                ${this.#vcardFacts()}
                ${this.devices.length
                    ? html`<div class="fact devices">
                          <span>${t('Online on')}</span>
                          <ul class="devices">
                              ${this.devices.map((d) => this.#deviceLine(d))}
                          </ul>
                      </div>`
                    : nothing}
                ${via
                    ? html`<div class="fact">
                          <span>${t('Network')}</span>
                          <strong class="network">${t('{network} via {gateway}', { network: networkName(via.kind), gateway: via.jid })}</strong>
                      </div>`
                    : nothing}
                <div class="rule"></div>
                <div class="fact">
                    <strong class="standing">${rostered ? t('In your contacts') : t('Not in your contacts')}</strong>
                    <p class="caption sharing">
                        ${matrix
                            ? t('Messages travel through the {network} gateway, which shares no status either way.', { network: networkName(via!.kind) })
                            : rostered
                              ? sharingNote(subscription, ask)
                              : t('You have a conversation with them but have never added them.')}
                    </p>
                </div>
                ${matrix ? nothing : this.#subscriptionActions({ rostered, subscription, ask, approved, name })}
                <aim-media-entry .store=${this.store} .acc=${this.acc} .jid=${this.jid} .name=${name || this.jid}></aim-media-entry>
            </section>

            ${this.#actions()}

            <section class="card encryption">${this.#encryptionRow()}</section>
        </aim-sheet>`;
    }

    /** One line of "Online on": the device glyph, its name, and its show with the status line after it. */
    #deviceLine(d: OnlineDevice) {
        const name = deviceName(d);
        const show = d.show || 'available';
        const said = d.status ? `${showText(show)} · ${d.status}` : showText(show);
        return html`<li class="device" title=${d.resource}>
            ${icon(deviceGlyph(d.form), 16)}
            <span class="device-name"
                >${name}${d.client && d.client !== d.resource
                    ? html` <span class="device-resource">${d.resource}</span>`
                    : nothing}</span
            >
            <span class="device-show ${show}">${said}</span>
        </li>`;
    }

    /**
     * The subscription verbs (RFC 6121), for what each side sees of the
     * other. Their status: "Ask to see their status" (`roster subscribe`,
     * or `roster add` for someone not yet a contact); while it waits,
     * "Request sent" and "Cancel request" (`unsubscribe`); once granted,
     * "Stop seeing their status" (`unsubscribe`, after a confirm). Ours:
     * "Share my status" -- approving their waiting request (`approve`), or
     * approving ahead of one (`preapprove`, where the server allows it) --
     * and once shared or approved ahead, "Stop sharing my status" (`deny`,
     * after a confirm).
     */
    #subscriptionActions(r: { rostered: boolean; subscription: string; ask: string; approved: boolean; name: string }) {
        const requests = subscriptionRequests(this.store);
        const theyAsk = requests.pending(this.acc, this.jid);
        const seeTheirs = r.subscription === 'to' || r.subscription === 'both';
        const shareMine = r.subscription === 'from' || r.subscription === 'both';
        const asking = r.ask === 'subscribe' && !seeTheirs;
        const who = r.name || this.jid;
        const out = [];
        if (theyAsk && !shareMine) out.push(html`<p class="caption they-ask">${t('They ask to see your status.')}</p>`);
        else if (r.approved && !shareMine)
            out.push(html`<p class="caption approved-ahead">${t('They will see your status as soon as they ask.')}</p>`);
        const buttons = [];
        if (!r.rostered) {
            if (!asking)
                buttons.push(
                    html`<button class="btn request ask" @click=${() => chatActions(this.store).addContact(this.acc, this.jid, r.name)}>
                        ${t('Send contact request')}
                    </button>`,
                );
            if (theyAsk && !shareMine)
                buttons.push(
                    html`<button class="btn btn--quiet share" @click=${() => requests.share(this.acc, this.jid)}>${t('Share my status')}</button>`,
                );
            return html`${out}${buttons.length ? html`<div class="sub-actions">${buttons}</div>` : nothing}`;
        }
        if (asking) {
            buttons.push(html`<div class="pending">
                <span class="sent">${t('Request sent')}</span>
                <button class="btn btn--quiet cancel-ask" @click=${() => this.#rosterUnsubscribe()}>${t('Cancel request')}</button>
            </div>`);
        } else if (!seeTheirs) {
            buttons.push(
                html`<button class="btn btn--quiet request ask" @click=${() => this.#rosterSubscribe()}>${t('Ask to see their status')}</button>`,
            );
        }
        if (!shareMine && !r.approved) {
            buttons.push(
                html`<button
                    class="btn btn--quiet share"
                    @click=${() => (theyAsk ? requests.share(this.acc, this.jid) : void this.#preapprove())}
                >
                    ${t('Share my status')}
                </button>`,
            );
        }
        if (seeTheirs) {
            buttons.push(
                html`<button class="btn btn--quiet stop unsubscribe" @click=${() => void this.#stopSeeing(who)}>
                    ${t('Stop seeing their status')}
                </button>`,
            );
        }
        if (shareMine || r.approved) {
            buttons.push(
                html`<button class="btn btn--quiet stop revoke" @click=${() => void this.#stopSharing(who)}>
                    ${t('Stop sharing my status')}
                </button>`,
            );
        }
        return html`${out}<div class="sub-actions">${buttons}</div>`;
    }

    /** Ask to see their status (RFC 6121 3.1). */
    #rosterSubscribe() {
        this.store.backend.notify('roster', 'subscribe', { acc: this.acc, jid: this.jid });
    }

    /** Withdraw our request, or stop seeing their status (RFC 6121 3.3). */
    #rosterUnsubscribe() {
        this.store.backend.notify('roster', 'unsubscribe', { acc: this.acc, jid: this.jid });
    }

    /** Stop sharing our status, or cancel an approval ahead (RFC 6121 3.2, 3.4). */
    #rosterDeny() {
        this.store.backend.notify('roster', 'deny', { acc: this.acc, jid: this.jid });
    }

    /** Approve ahead of their asking (RFC 6121 3.4); a server without pre-approval says so in a toast. */
    async #preapprove() {
        try {
            await this.store.backend.request('roster', 'preapprove', { acc: this.acc, jid: this.jid });
        } catch {
            this.store.ui.toast(t('Your server cannot share your status before they ask. Ask to see theirs, and they can ask back.'));
        }
    }

    async #stopSeeing(who: string) {
        const ok = await this.store.ui.confirm({
            title: t('Stop seeing their status?'),
            text: t('You will no longer see when {name} is online or their status message. You can ask again later.', { name: who }),
            confirm: t('Stop seeing'),
            danger: true,
            safeFocus: true,
        });
        if (ok) this.#rosterUnsubscribe();
    }

    async #stopSharing(who: string) {
        const ok = await this.store.ui.confirm({
            title: t('Stop sharing your status?'),
            text: t('{name} will no longer see when you are online or your status message. They can ask again later.', { name: who }),
            confirm: t('Stop sharing'),
            danger: true,
            safeFocus: true,
        });
        if (ok) this.#rosterDeny();
    }

    /**
     * What they say of themselves: the vCard's full, given and family names
     * and its nickname, each only when set; "No profile published" once the
     * fetch has answered with none of them; nothing while it is on its way.
     */
    #vcardFacts() {
        const v = this.vcard;
        if (!v) return nothing;
        const facts: Array<[string, string, string]> = [
            [t('Full name'), v.fn, 'fn'],
            [t('Given name'), v.given, 'given'],
            [t('Family name'), v.family, 'family'],
            [t('Nickname'), v.nickname, 'nickname'],
        ].filter((f): f is [string, string, string] => f[1] !== '');
        if (!facts.length) return html`<p class="caption vcard-none">${t('They have published no profile.')}</p>`;
        return facts.map(
            ([label, value, cls]) => html`<div class="fact vcard">
                <span>${label}</span>
                <strong class="vcard-${cls}">${value}</strong>
            </div>`,
        );
    }

    /**
     * The one OMEMO row: the padlock and what it says, opening the
     * Encryption information window where their keys, ours and the switch
     * are.
     */
    #encryptionRow() {
        void this.encryptionRev;
        const st = omemoChats(this.store).get(this.acc, this.jid);
        const word = !st.known ? t('Checking…') : st.enabled ? t('Encrypted with OMEMO') : t('Not encrypted');
        return html`<button
            type="button"
            class="row-button encryption-info ${st.known && !st.enabled ? 'off' : ''}"
            @click=${() => this.store.ui.open('encryption-info', { acc: this.acc, jid: this.jid })}
        >
            <span class="lock">${icon(st.known && !st.enabled ? 'lockOpen' : 'lock', 20)}</span>
            <span class="text">
                <strong>${t('Encryption information')}</strong>
                <span class="encryption-state">${word}</span>
            </span>
            ${icon('chevronRight', 18)}
        </button>`;
    }

    /** What features offer to do with this contact (`contribute('contact-details', …)`): "Send money…", say. */
    #actions() {
        const items = menuItems('contact-details', { acc: this.acc, jid: this.jid }, this.store);
        if (!items.length) return nothing;
        return html`<section class="card actions">
            ${items.map(
                (i) => html`<button class="btn btn--quiet action" ?disabled=${i.disabled} @click=${() => i.run()}>${i.label}</button>`,
            )}
        </section>`;
    }
}

/** A roster flag as the wire may spell it: true, 1 or "1". */
function asFlag(v: unknown): boolean {
    return v === true || v === 1 || v === '1';
}

registerSheet('contact-details', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-contact-details .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-contact-details>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-contact-details': AimContactDetails;
    }
}
