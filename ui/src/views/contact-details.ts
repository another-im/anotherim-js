import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import type { VCardName } from '../protocol/model.js';
import type { AppState, Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { COMMANDS_NS, gateways, networkName } from '../state/gateways.js';
import { menuItems } from './menus.js';

/**
 * The glyph for a client identity type (XEP-0030's client/pc, phone, tablet,
 * web; another-tacky's `client_form`): a desktop, a phone, a globe; a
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
import { startSecretChat } from './secret-chat-flow.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './avatar.js';
import './media-browser.js';
import './sheet.js';
import './trust-list.js';
import './verify-keys.js';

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
 * you share, where they are online, and what we make of each of their
 * OMEMO devices -- with this device's own fingerprint beside them, since
 * verifying runs both ways and the key they will read back belongs on the
 * same screen.
 *
 * Trust is written the moment it is picked (the trust list's business), and
 * nothing else here is editable, so there is nothing to save. Blind trust is
 * absent on purpose: it is the account's setting, not one conversation's.
 *
 * A peer behind the Matrix gateway is never asked for presence: the gateway
 * grants none (matrix.tcl), so the button would wait for good. What they
 * offer to do (XEP-0050) is read from their resources' caps -- or the
 * service's disco#info for a contact that is a service -- and "Commands…"
 * opens the command sheet on them when it includes commands.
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

            .fact > strong.devices {
                display: flex;
                flex-wrap: wrap;
                gap: 4px 12px;
                white-space: normal;
            }

            .device {
                display: inline-flex;
                align-items: center;
                gap: 4px;
            }

            .device svg {
                flex: none;
                color: var(--text-dim);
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

            .commands {
                display: flex;
                align-items: center;
                gap: 8px;
                justify-self: start;
            }
        `,
        css`
            /* A card's title with a tool at its right (the keys' verify). */
            .card-head {
                display: flex;
                align-items: center;
                gap: 8px;
            }

            .card-head h3 {
                flex: 1;
                min-width: 0;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    @state() private snapshot!: AppState;

    @state() private ownFingerprint = '';

    /** What their resources (or the service) advertise; null until answered. */
    @state() private features: string[] | null = null;
    /** Their online resources and the device form their caps say (another-tacky's `presence resources`, `client_form`). */
    @state() private devices: { resource: string; form: string }[] = [];

    /** The name fields of their vCard; null until answered, all empty when they published none. */
    @state() private vcard: VCardName | null = null;

    #unsubscribe: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.snapshot = this.store.state;
        this.#unsubscribe = [
            this.store.subscribe((s) => (this.snapshot = s)),
            gateways(this.store).subscribe(() => this.requestUpdate()),
            // Our own key arrives only once the account has connected, and a
            // reconnect may have minted a new one.
            this.store.onConnected((acc) => acc === this.acc && void this.#readOwn()),
            this.store.onConnected((acc) => acc === this.acc && void this.#readFeatures()),
            this.store.onConnected((acc) => acc === this.acc && void this.#readVCard()),
        ];
        gateways(this.store).ensure(this.acc);
        void this.#readOwn();
        void this.#readFeatures();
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

    async #readOwn() {
        try {
            this.ownFingerprint = (await this.store.api.omemoOwnFingerprint(this.acc)) ?? '';
        } catch {
            // No key yet is what the caption below says; nothing to add.
        }
    }

    /**
     * The features behind the JID: a person's are on their resources (caps),
     * a service's on its disco#info. Unknown stays unknown, not "none".
     */
    async #readFeatures() {
        if (!this.acc || !this.jid) return;
        try {
            if (this.jid.includes('@')) {
                const v = await this.store.backend.request<Record<string, JsonValue>>('presence', 'resources', {
                    acc: this.acc,
                    jid: this.jid,
                });
                const all = new Set<string>();
                const devices: { resource: string; form: string }[] = [];
                for (const [resource, p] of Object.entries(v ?? {})) {
                    const entry = p as { client?: { features?: JsonValue[] }; client_form?: JsonValue } | null;
                    for (const f of entry?.client?.features ?? []) all.add(String(f));
                    devices.push({ resource, form: String(entry?.client_form ?? '') });
                }
                this.features = [...all];
                this.devices = devices;
            } else {
                const v = await this.store.backend.request<{ features?: JsonValue[] }>('disco', 'info', {
                    acc: this.acc,
                    jid: this.jid,
                });
                this.features = (v?.features ?? []).map(String);
            }
        } catch {
            // Nothing answered: the commands line says so.
        }
    }

    override render() {
        const s = this.snapshot;
        // The chat list's record is the roster's; the roster itself stands in
        // for a contact the list has not drawn yet.
        const entry = s.chats.find((c) => c.jid === this.jid);
        const item = s.roster.find((r) => r.jid === this.jid);
        const name = entry?.name || item?.name || '';
        const subscription = entry?.subscription ?? item?.subscription ?? '';
        const ask = entry?.ask ?? item?.ask ?? '';
        const rostered = entry ? entry.source === 'roster' : !!item;
        // Their presence is what lets messages through where the server
        // refuses strangers (docs/discovery.md); asking is the one thing to
        // do here until they answer. A Matrix peer never answers: the
        // gateway grants no presence, so the ask is not offered.
        const via = gateways(this.store).ofPeer(this.acc, this.jid);
        const matrix = via?.kind === 'matrix';
        const canAsk = !matrix && subscription !== 'to' && subscription !== 'both' && ask !== 'subscribe';
        const offersCommands = this.features?.includes(COMMANDS_NS) ?? false;
        return html`<aim-sheet heading=${t('Contact info')}>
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
                          <strong class="devices">${this.devices.map(
                              (d) => html`<span class="device" title=${d.resource}
                                      >${icon(deviceGlyph(d.form), 14)}${d.resource}</span
                                  >`,
                          )}</strong>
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
                ${canAsk
                    ? html`<button
                          class="btn request"
                          @click=${() => chatActions(this.store).addContact(this.acc, this.jid, name)}
                      >
                          ${rostered ? t('Ask to see their status') : t('Send contact request')}
                      </button>`
                    : nothing}
                <button class="btn btn--quiet secret-chat" @click=${() => void startSecretChat(this.store, this.acc, this.jid)}>
                    Start secret chat
                </button>
                <aim-media-entry .store=${this.store} .acc=${this.acc} .jid=${this.jid} .name=${name || this.jid}></aim-media-entry>
            </section>

            ${this.#actions()}

            <section class="card">
                <h3>${t('Commands')}</h3>
                ${offersCommands
                    ? html`<button
                          class="btn btn--quiet commands"
                          @click=${() => this.store.ui.open('adhoc', { acc: this.acc, jid: this.jid, name: name || this.jid })}
                      >
                          ${icon('terminal', 18)} ${t('Commands…')}
                      </button>`
                    : html`<p class="caption no-commands">
                          ${this.features === null
                              ? t('What they offer to do shows once they are online.')
                              : t('They offer nothing to do from here.')}
                      </p>`}
            </section>

            <section class="card keys">
                <div class="card-head">
                    <h3>${t('Their devices')}</h3>
                    <button
                        class="tool verify"
                        title=${t('Verify keys with a QR code')}
                        @click=${() => this.store.ui.open('verify-keys', { acc: this.acc, jid: this.jid })}
                    >
                        ${icon('qrScan', 18)}<span class="sr-only">${t('Verify keys with a QR code')}</span>
                    </button>
                </div>
                <p class="caption">${t("Scan each other's code, or compare a key over another channel, before trusting it.")}</p>
                <aim-trust-list .store=${this.store} .acc=${this.acc} .jid=${this.jid}></aim-trust-list>
            </section>

            <section class="card">
                <h3>${t('This device')}</h3>
                ${this.ownFingerprint
                    ? html`<aim-fingerprint .value=${this.ownFingerprint}></aim-fingerprint>`
                    : html`<p class="caption">${t('This device gets its key once the account has connected.')}</p>`}
            </section>
        </aim-sheet>`;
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

registerSheet('contact-details', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-contact-details .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-contact-details>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-contact-details': AimContactDetails;
    }
}
