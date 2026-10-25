import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { sameChat } from '../protocol/model.js';
import { omemoChats, type OmemoChatState } from '../state/omemo-chat.js';
import { gatewayExplanation, gatewayFor, gatewayLine, matrixExplanation, matrixLine, matrixRoomLine, type GatewayChat } from '../state/gateway-chat.js';
import { omemoRooms, unreachableReason, type OmemoRoomState } from '../state/omemo-room.js';
import type { OmemoMemberKeys } from '../protocol/generated/api.js';
import { roomOf } from '../state/chat-actions.js';
import { shortJid } from './format.js';
import { icon } from './icon.js';
import { omemoVersionLabel } from './omemo-version.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './sheet.js';
import './trust-list.js';
import './verify-keys.js';
import './own-review.js';
import { omemoDevices } from '../state/omemo.js';
import type { OmemoMode } from '../protocol/generated/api.js';
import { reason } from '../state/reason.js';
import { matrixChats, matrixTrustWord, type MatrixView } from '../state/matrix.js';
import type { MatrixDevice, MatrixMember, MatrixTrust } from '../protocol/generated/api.js';
import { fromBase64 } from '../protocol/bytes.js';
import { matrixShieldFill, matrixShieldTrust, shield, shieldStyles } from './shield.js';
import type { TrustOption } from './trust-list.js';

/** A Matrix device's three trusts as the picker's segments, in Matrix's words (Element's). */
export const MATRIX_TRUST_OPTIONS: ReadonlyArray<TrustOption> = [
    { value: 'verified', label: t('Verified'), glyph: 'check', tone: 'positive' },
    { value: 'unverified', label: t('Not verified'), glyph: 'questionMark', tone: 'warning' },
    { value: 'blocked', label: t('Blocked'), glyph: 'close', tone: 'negative' },
];

/** A Matrix key (unpadded base64, as Matrix carries it) as hex, for the fingerprint widget's groups; '' when it does not decode. */
export function matrixKeyHex(b64: string): string {
    const clean = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (!clean) return '';
    try {
        const bytes = fromBase64(clean + '='.repeat((4 - (clean.length % 4)) % 4));
        return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
        return '';
    }
}

/** A Matrix key as Element shows it for comparison: base64 in groups of four. */
export function matrixKeyGroups(b64: string): string {
    return (b64.match(/.{1,4}/g) ?? []).join(' ');
}
import { ownDevicesToReview } from '../state/own-review.js';

/** The state line's heading: what the next message will be. */
export function encryptionTitle(s: OmemoChatState): string {
    if (!s.known) return t('Checking encryption…');
    if (s.enabled) return t('Encrypted with OMEMO');
    return t('Not end-to-end encrypted');
}

/** Why the chat is the way it is, in words; `name` is the contact's. */
export function encryptionReason(s: OmemoChatState, name: string): string {
    if (!s.known) return '';
    switch (s.reason) {
        case 'explicit':
            return t('Turned on by you. Messages to {name} are end-to-end encrypted.', { name });
        case 'default':
            return s.peerSupports === 'unknown'
                ? t('Messages to {name} are end-to-end encrypted. Their keys are being fetched.', { name })
                : t('Messages to {name} are end-to-end encrypted.', { name });
        case 'off_by_user':
            return t('Turned off by you. Messages to {name} are sent without end-to-end encryption.', { name });
        case 'peer_unsupported':
            return t("{name} doesn't support OMEMO, so messages are sent without end-to-end encryption.", { name });
        case 'unavailable':
            return t('This build of another.im has no OMEMO.');
        default:
            return s.enabled ? t('Messages to {name} are end-to-end encrypted.', { name }) : '';
    }
}

/**
 * Why a member needs attention (`OmemoMemberKeys.attention`), in words: who
 * stopped the last send says why, else a compromised key, else no key a
 * message would be encrypted to, else undecided keys held back.
 */
export function memberAttention(m: OmemoMemberKeys): string {
    if (m.reason) return unreachableReason(m.reason);
    if (m.compromised) return t('Compromised keys: {n}', { n: m.compromised });
    if (!m.keys || m.keys === m.untrusted) return t('no usable OMEMO keys');
    if (m.undecided) return t('Undecided keys are not encrypted to: trust or distrust them');
    return t('no device that can be used: trust one of their keys');
}

/** The room's state line heading: what the next message to it will be. */
export function roomEncryptionTitle(s: OmemoRoomState): string {
    if (!s.known) return t('Checking encryption…');
    return s.enabled ? t('Encrypted with OMEMO') : t('Not end-to-end encrypted');
}

/**
 * Why a room is not encrypted, or how it is, in words. A room can use OMEMO
 * only when it is members-only and non-anonymous (XEP-0384 §5.7), so the
 * reasons tacky gives (`OmemoRoomStatus.reasons`) are said as what is
 * missing.
 */
export function roomEncryptionReason(s: OmemoRoomState): string {
    if (!s.known) return '';
    if (s.eligible) {
        return s.enabled
            ? t("Messages in this room are end-to-end encrypted to every member's devices.")
            : t('Turned off by you. Messages in this room are sent without end-to-end encryption.');
    }
    const open = s.reasons.includes('not_members_only');
    const anonymous = s.reasons.includes('anonymous');
    if (open && anonymous) {
        return t(
            "Anyone may join this room and it does not show its members' addresses, so its messages cannot be end-to-end encrypted. OMEMO needs a members-only, non-anonymous room.",
        );
    }
    if (open) {
        return t('Anyone may join this room, so who reads it is not known and its messages cannot be end-to-end encrypted. OMEMO needs a members-only room.');
    }
    if (anonymous) {
        return t(
            "This room does not show its members' addresses, so their keys cannot be found and its messages cannot be end-to-end encrypted. OMEMO needs a non-anonymous room.",
        );
    }
    return t("It isn't known yet whether this room can use encryption: OMEMO needs a members-only, non-anonymous room, and the room says what it is once you join it.");
}

/** Whether "Enable encryption" can do anything: a peer that announces no device has nothing to encrypt to. */
export function canEnable(s: OmemoChatState): boolean {
    return s.known && !s.enabled && s.reason !== 'unavailable' && s.peerSupports !== 'no';
}

/**
 * The Encryption information window, opened from the contact's page, the
 * header's padlock and the chat's "not encrypted" line: everything OMEMO
 * about one conversation in one place, where Contact info used to carry the
 * device list. The state line says how the next message goes out and why
 * (`omemo chat_state`). Under it their devices -- key, trust, when each was
 * last heard from, trust picker, the key copied on a tap, the QR check;
 * the devices no list names any more behind "Show inactive devices".
 * Neither our own devices nor the switch are here any more (the user,
 * 2026-10-05): ours are this window opened on our own account, from the
 * Encryption tile of contact info about ourselves, and the switch is the padlock's menu, on a tap
 * (chat-view.ts, `#lockMenu`), where turning it off asks first; a
 * right-click or a long press on the padlock opens this window. The
 * OMEMO versions (`omemo set_mode`: auto, OMEMO 2 only, legacy only) are
 * chosen here, under the state line, since the padlock's menu stopped
 * offering them (the user, 2026-10-25: "in the lock icon we no more can
 * disable/enable single omemo version (but still can be done through
 * encryption menu with this contact)").
 *
 * Closing changes nothing: ✕, Esc and a click outside only close
 * (`<aim-sheet>`'s `close`, which the sheet stack takes).
 *
 * For a room (`room`, its bare JID in `jid`) the same window, the way
 * Conversations and Dino have it: the state line from `omemo room_status`
 * -- encrypted, switched off, or why the room cannot be (it needs to be
 * members-only and non-anonymous), who stopped the last send that failed
 * closed -- then every member's devices, each member's own trust list, as
 * a 1:1 chat's.
 */
@customElement('aim-encryption-info')
export class AimEncryptionInfo extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        shieldStyles,
        css`
            :host {
                display: contents;
            }

            /* A Matrix device: its shield, name and trust, the picker at the end, the key under. */
            .mx-device {
                display: grid;
                grid-template-columns: auto minmax(0, 1fr) auto;
                grid-template-areas:
                    'shield text picker'
                    'key key key';
                column-gap: 10px;
                row-gap: 4px;
                align-items: center;
                padding: 6px 0;
                --shield-cut: var(--surface);
            }

            .mx-device .mx-shield {
                grid-area: shield;
                display: inline-flex;
            }

            .mx-device .text {
                grid-area: text;
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .mx-device .sub {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .mx-device aim-trust-picker {
                grid-area: picker;
            }

            .mx-device .key {
                grid-area: key;
                min-width: 0;
            }

            .mx-device .b64 {
                margin: 0;
                font-family: var(--font-mono);
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }

            .mx-member-head {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 8px;
            }

            .mx-member-head h4 {
                flex: 1;
                min-width: 0;
            }

            .status {
                display: grid;
                grid-template-columns: auto 1fr;
                column-gap: 12px;
                row-gap: 6px;
                align-items: start;
            }

            .status .glyph {
                display: grid;
                place-items: center;
                width: 36px;
                height: 36px;
                border-radius: 50%;
                background: var(--field);
                color: var(--text-dim);
            }


            .status h3 {
                margin: 0;
            }

            .status .why {
                margin: 2px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* The versions: a row across the card, under the state line. */
            .versions {
                grid-column: 1 / -1;
                display: grid;
                gap: 6px;
                margin-top: 6px;
            }

            .versions-title {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .seg {
                display: flex;
                padding: 3px;
                border-radius: var(--radius-control);
                background: var(--field);
                border: var(--hairline-width) solid var(--hairline);
            }

            .seg button {
                flex: 1 1 0;
                min-width: 0;
                padding: 6px 8px;
                border-radius: var(--radius-control);
                font-size: var(--font-size-small);
                color: var(--text-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .seg button:hover:not([aria-checked='true']) {
                color: var(--text-primary);
            }

            .seg button[aria-checked='true'] {
                background: var(--surface);
                color: var(--text-primary);
                font-weight: 600;
                box-shadow: var(--shadow-raised);
            }

            .toggle .switch {
                justify-self: start;
            }

            .toggle .cannot {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* Our own list in its column; at phone width the trust list's own
               row is wider than the window and is cut at the card's edge, as
               it was in "My OMEMO keys"' card, rather than scrolling the
               window sideways. */
            .own-keys {
                grid-template-columns: minmax(0, 1fr);
                overflow: hidden;
            }

            .card-head {
                display: flex;
                align-items: center;
                gap: 8px;
            }

            .card-head h3 {
                flex: 1;
                min-width: 0;
            }

            .caption {
                margin: 0;
            }

            .member {
                display: grid;
                gap: 8px;
                padding-top: 8px;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .member h4 {
                margin: 0;
                display: flex;
                flex-wrap: wrap;
                gap: 0 8px;
                align-items: baseline;
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .member-jid {
                font-weight: 400;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .key-counts {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .member-attention,
            .attention-count {
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            .unreachable h3 {
                margin: 0;
                color: var(--negative);
            }

            .unreachable .who {
                margin: 0;
                padding-left: 18px;
                overflow-wrap: anywhere;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    /** `jid` is a room's: the room's window rather than a contact's. */
    @property({ type: Boolean }) room = false;

    @state() private rev = 0;

    /**
     * The members in the order this window first showed them. The backend
     * lists those needing attention first, then by JID, so trusting or
     * refusing a member's keys moved that member's whole card and the page
     * jumped under the pointer (the user, 2026-10-16: "I trust all tlasol
     * keys and untrust then I got scrolled to the end of the page"). The
     * order is taken once, as the window opens, and kept; a member who
     * joins later goes at the end. Keyed by the room it was taken for.
     */
    #memberOrder: { room: string; jids: string[] } = { room: '', jids: [] };

    #steadyOrder(members: readonly OmemoMemberKeys[]): OmemoMemberKeys[] {
        if (this.#memberOrder.room !== this.jid) this.#memberOrder = { room: this.jid, jids: [] };
        const order = this.#memberOrder.jids;
        for (const m of members) if (!order.includes(m.jid)) order.push(m.jid);
        const byJid = new Map(members.map((m) => [m.jid, m]));
        return order.flatMap((jid) => {
            const m = byJid.get(jid);
            return m ? [m] : [];
        });
    }

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#off = [
            matrixChats(this.store).subscribe(bump),
            omemoChats(this.store).subscribe(bump),
            omemoRooms(this.store).subscribe(bump),
            this.store.subscribe(bump),
            omemoDevices(this.store, this.acc, this.acc).subscribe(bump),
        ];
        if (this.jid.endsWith('?join')) this.room = true;
        if (this.room) {
            this.jid = roomOf(this.jid);
            this.#matrixRead();
            return;
        }
        if (this.#matrixRead()) return;
        // The keys behind the window: fetched ahead, so a contact whose lists
        // were never asked for gets a verdict rather than "being fetched".
        try {
            if (this.acc && this.jid && this.jid !== this.acc && !gatewayFor(this.store, this.acc, this.jid)) this.store.api.omemoPrepareChat(this.acc, this.jid);
        } catch {
            // No backend to ask (it stopped under the open window): nothing to warm.
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const fn of this.#off) fn();
        this.#off = [];
        // Opened again, it starts from the backend's order: attention first.
        this.#memberOrder = { room: '', jids: [] };
    }

    #name(): string {
        const s = this.store.state;
        const entry = s.chats.find((c) => sameChat(c, this.acc, this.jid));
        const item = s.roster.find((r) => r.jid === this.jid);
        return entry?.name || item?.name || shortJid(this.jid);
    }

    override render() {
        void this.rev;
        if (this.acc && this.jid && matrixChats(this.store).isMatrix(this.acc, this.jid)) return this.#renderMatrix();
        if (this.room) return this.#renderRoom();
        if (this.acc && this.jid === this.acc) return this.#renderOwn();
        const st = omemoChats(this.store).get(this.acc, this.jid);
        const via = gatewayFor(this.store, this.acc, this.jid);
        if (via) return this.#renderGateway(via);
        const name = this.#name();
        return html`<aim-sheet heading=${t('Encryption information')}>
            <section class="card status ${st.known ? (st.enabled ? 'on' : 'off') : ''}" data-reason=${st.reason}>
                <span class="glyph">${icon(st.enabled || !st.known ? 'lock' : 'lockOpen', 22)}</span>
                <div>
                    <h3 class="title">${encryptionTitle(st)}</h3>
                    <p class="why">${encryptionReason(st, name)}</p>
                    ${st.enabled ? this.#version(st) : nothing}
                </div>
                ${st.enabled ? this.#modeRow(this.jid) : nothing}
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
                <p class="caption">${t("Scan each other's code, or compare a key over another channel, before trusting it. Tap a key to copy it.")}</p>
                <aim-trust-list class="theirs" .store=${this.store} .acc=${this.acc} .jid=${this.jid}></aim-trust-list>
            </section>
            ${this.#ownSection()}
        </aim-sheet>`;
    }


    /** A Matrix chat's devices read afresh as the window opens; true for a Matrix chat. */
    #matrixRead(): boolean {
        const mx = matrixChats(this.store);
        if (!this.acc || !this.jid || !mx.isMatrix(this.acc, this.jid)) return false;
        try {
            mx.refresh(this.acc, this.jid);
            mx.ownKeys(this.acc);
        } catch {
            // No backend to ask: the row's facts stand.
        }
        return true;
    }

    /**
     * A Matrix chat (state/matrix.ts; matrix-e2ee-design.md §5): what it is
     * -- "Via Matrix, end-to-end encrypted", "This room is encrypted on
     * Matrix", or not yet, with Encrypt this chat --, then each member with
     * "Verify with emoji" and their devices, each with its shield, its
     * Ed25519 key (the hex groups the app compares keys in, and the base64
     * Element shows), and a picker: Verified, Not verified, Blocked. Our own
     * devices last, each marked cross-signed or not: the OMEMO device link
     * verifies them (§3.5), so there is nothing to pick there.
     */
    #renderMatrix() {
        const mx = matrixChats(this.store);
        const v = mx.view(this.acc, this.jid);
        const via = this.room ? null : gatewayFor(this.store, this.acc, this.jid);
        const title = this.room ? matrixRoomLine(v.encrypted) : matrixLine(via, v.encrypted);
        const own = this.#matrixOwnMxid(v);
        const others = v.members.filter((m) => m.mxid !== own);
        const mine = v.members.find((m) => m.mxid === own);
        return html`<aim-sheet heading=${t('Encryption information')}>
            <section class="card status matrix ${v.encrypted ? 'on' : 'off'}" data-matrix-trust=${v.trust}>
                <span class="glyph">${v.encrypted ? shield(matrixShieldTrust(v.trust), matrixShieldFill(v.trust), 22) : icon('lockOpen', 22)}</span>
                <div>
                    <h3 class="title">${title}</h3>
                    <p class="why">${matrixExplanation(via, v.encrypted, this.room)}</p>
                </div>
                ${v.encrypted
                    ? nothing
                    : html`<button type="button" class="btn encrypt" @click=${() => this.#matrixEncrypt()}>${t('Encrypt this chat')}</button>`}
            </section>
            <section class="card keys matrix-members">
                <h3>${this.room ? t("Members' devices") : t('Their devices')}</h3>
                <p class="caption">${t("Verify with emoji, or compare a device's key with what their app shows, before you mark it verified.")}</p>
                ${!v.known
                    ? html`<p class="caption reading">${t("Reading the members' devices…")}</p>`
                    : others.length
                      ? repeat(
                            others,
                            (m) => m.mxid,
                            (m) => this.#matrixMember(m),
                        )
                      : html`<p class="caption no-members">${t('No other members are known yet.')}</p>`}
            </section>
            ${mine && mine.devices.length
                ? html`<section class="card keys matrix-own">
                      <h3>${t('Your devices')}</h3>
                      <p class="caption">${t('Your devices are verified for Matrix through the device link, as for OMEMO.')}</p>
                      ${mine.devices.map((d) => this.#matrixOwnDevice(d, v))}
                  </section>`
                : nothing}
        </aim-sheet>`;
    }

    /** Our own Matrix id: `own_keys`, else the member holding this device. */
    #matrixOwnMxid(v: MatrixView): string {
        const keys = matrixChats(this.store).ownKeys(this.acc);
        if (keys?.mxid) return keys.mxid;
        return v.members.find((m) => m.devices.some((d) => d.device_id === v.ownDevice))?.mxid ?? '';
    }

    #matrixMember(m: MatrixMember) {
        const name = m.name || m.mxid;
        return html`<div class="member matrix-member" data-mxid=${m.mxid}>
            <div class="mx-member-head">
                <h4 class="member-name">
                    ${name} ${name !== m.mxid ? html`<span class="member-jid">${m.mxid}</span>` : nothing}
                </h4>
                ${m.verified
                    ? html`<span class="caption verified-user">${t('Verified')}</span>`
                    : html`<button type="button" class="btn btn--quiet verify-emoji" @click=${() => this.#matrixVerify(m.mxid)}>${t('Verify with emoji')}</button>`}
            </div>
            ${m.devices.length
                ? m.devices.map((d) => this.#matrixDevice(d))
                : html`<p class="caption member-attention">${t('No devices with keys: messages cannot be encrypted for them.')}</p>`}
        </div>`;
    }

    #matrixDevice(d: MatrixDevice) {
        const hex = matrixKeyHex(d.ed25519);
        return html`<div class="mx-device" data-device=${d.device_id} data-trust=${d.trust}>
            <span class="mx-shield">${shield(matrixShieldTrust(d.trust), matrixShieldFill(d.trust), 18)}</span>
            <span class="text">
                <strong>${d.name || d.device_id}</strong>
                <span class="sub">${d.name ? `${d.device_id} · ` : ''}${matrixTrustWord(d.trust)}${d.signed_by_ssk ? ` · ${t('cross-signed')}` : ''}</span>
            </span>
            <aim-trust-picker
                .options=${MATRIX_TRUST_OPTIONS}
                .trust=${d.trust}
                .label=${t('Trust for {device}', { device: d.name || d.device_id })}
                @pick=${(e: CustomEvent<{ trust: MatrixTrust }>) => matrixChats(this.store).setTrust(this.acc, d.mxid, d.device_id, e.detail.trust)}
            ></aim-trust-picker>
            <div class="key">
                ${hex ? html`<aim-fingerprint compact .value=${hex} .ui=${this.store.ui}></aim-fingerprint>` : nothing}
                <p class="b64" title=${t('The key as Matrix apps show it')}>${matrixKeyGroups(d.ed25519)}</p>
            </div>
        </div>`;
    }

    #matrixOwnDevice(d: MatrixDevice, v: MatrixView) {
        const here = d.device_id === v.ownDevice;
        return html`<div class="mx-device own" data-device=${d.device_id}>
            <span class="mx-shield">${shield(d.signed_by_ssk ? 'verified' : 'unchecked', d.signed_by_ssk ? 'solid' : 'outline', 18)}</span>
            <span class="text">
                <strong>${here ? t('This device') : d.name || d.device_id}</strong>
                <span class="sub">${d.device_id} · ${d.signed_by_ssk ? t('cross-signed') : t('not cross-signed yet')}</span>
            </span>
            <span></span>
            <div class="key"><p class="b64">${matrixKeyGroups(d.ed25519)}</p></div>
        </div>`;
    }

    #matrixEncrypt() {
        matrixChats(this.store)
            .setEncrypted(this.acc, this.jid)
            .catch((err: unknown) => this.store.ui.toast(t('Could not encrypt the chat: {reason}', { reason: reason(err) }), 5000));
    }

    #matrixVerify(mxid: string) {
        matrixChats(this.store)
            .verify(this.acc, mxid)
            .catch((err: unknown) => this.store.ui.toast(t('Could not start the verification: {reason}', { reason: reason(err) }), 5000));
    }

    /**
     * A chat through a gateway (state/gateway-chat.ts): no devices to list
     * and nothing to switch, only why -- the gateway reads what it passes
     * on, so end-to-end encryption is not possible here.
     */
    #renderGateway(via: GatewayChat) {
        return html`<aim-sheet heading=${t('Encryption information')}>
            <section class="card status gateway off" data-reason="gateway" data-gateway=${via.jid}>
                <span class="glyph">${icon('lockOpen', 22)}</span>
                <div>
                    <h3 class="title">${gatewayLine(via)}</h3>
                    <p class="why">${gatewayExplanation(via)}</p>
                </div>
            </section>
        </aim-sheet>`;
    }

    /**
     * The window on our own account, from the Encryption tile of contact
     * info about ourselves (contact-info.ts), where "My OMEMO keys" was
     * (the user, 2026-10-12: "My omemo keys and Account details are the
     * same"): this device's key and name, the account's other devices with
     * their trust and Remove, "Clear inactive devices" (trust-list.ts).
     */
    #renderOwn() {
        return html`<aim-sheet heading=${t('Encryption information')}>
            <section class="card keys own-keys">
                <h3>${t('Your devices')}</h3>
                <p class="caption">${t("This device's OMEMO key, the account's other devices, and how far each is trusted.")}</p>
                <aim-trust-list class="ours" .store=${this.store} .acc=${this.acc} .jid=${this.acc} own removable></aim-trust-list>
            </section>
        </aim-sheet>`;
    }

    #memberName(jid: string): string {
        const item = this.store.state.roster.find((r) => r.jid === jid);
        return item?.name || jid;
    }

    /**
     * Which OMEMO version a message goes out in now and, when that is both,
     * who still speaks only 0.3. Said here alone: the header's padlock
     * says only encrypted or not (the user, 2026-10-10).
     */
    #version(s: OmemoChatState) {
        const version = omemoVersionLabel(s.profiles);
        if (!version) return nothing;
        const mixed = s.profiles.includes('v2') && s.profiles.includes('legacy');
        return html`<p class="why version">${t('Version: {version}', { version })}</p>
            ${mixed && s.legacyJids.length
                ? html`<p class="why legacy">
                      ${t('Still on OMEMO 0.3: {names}', { names: s.legacyJids.map((j) => this.#memberName(j)).join(', ') })}
                  </p>`
                : nothing}`;
    }

    /**
     * Which OMEMO versions the chat writes in (`omemo mode`): Auto (each
     * device under the newest it speaks), OMEMO 2 only, or legacy only.
     * Nothing is picked while the mode is being read; a refusal puts the
     * old one back (OmemoChats.setMode) and says why.
     */
    #modeRow(jid: string) {
        const chats = omemoChats(this.store);
        const mode = chats.mode(this.acc, jid);
        const options: ReadonlyArray<{ value: OmemoMode; label: string }> = [
            { value: 'auto', label: t('Auto') },
            { value: 'modern', label: t('OMEMO 2 only') },
            { value: 'legacy', label: t('Legacy only') },
        ];
        const pick = (want: OmemoMode) => {
            if (want === mode) return;
            chats
                .setMode(this.acc, jid, want)
                .catch((err: unknown) => this.store.ui.toast(t('Could not change the encryption: {reason}', { reason: reason(err) }), 5000));
        };
        return html`<div class="versions">
            <span class="versions-title">${t('OMEMO versions')}</span>
            <div class="seg" role="radiogroup" data-group="omemo-mode" aria-label=${t('OMEMO versions')}>
                ${options.map(
                    (o) => html`<button type="button" role="radio" data-value=${o.value} aria-checked=${o.value === mode ? 'true' : 'false'} @click=${() => pick(o.value)}>
                        ${o.label}
                    </button>`,
                )}
            </div>
        </div>`;
    }

    #renderRoom() {
        const st = omemoRooms(this.store).get(this.acc, this.jid);
        const partial = st.memberList === 'partial' || st.memberList === 'presence';
        return html`<aim-sheet heading=${t('Encryption information')}>
            <section
                class="card status room ${st.known ? (st.enabled ? 'on' : 'off') : ''}"
                data-eligible=${st.known ? String(st.eligible) : ''}
            >
                <span class="glyph">${icon(st.enabled || !st.known ? 'lock' : 'lockOpen', 22)}</span>
                <div>
                    <h3 class="title">${roomEncryptionTitle(st)}</h3>
                    <p class="why">${roomEncryptionReason(st)}</p>
                    ${st.enabled ? this.#version(omemoChats(this.store).getRoom(this.acc, this.jid)) : nothing}
                    ${st.enabled && partial
                        ? html`<p class="why partial">
                              ${t("Not all of this room's member lists could be read: only the members seen in it are encrypted to.")}
                          </p>`
                        : nothing}
                </div>
                ${st.enabled ? this.#modeRow(this.jid) : nothing}
            </section>

            ${st.unreachable.length
                ? html`<section class="card unreachable" role="status">
                      <h3>${t('The last message was not sent')}</h3>
                      <p class="caption">
                          ${t("It could not be encrypted to every member, so it was not sent at all. Send it again once they can be reached, or turn encryption off for this room.")}
                      </p>
                      <ul class="who">
                          ${st.unreachable.map(
                              (m) => html`<li data-jid=${m.jid}>
                                  <strong>${this.#memberName(m.jid)}</strong>: ${unreachableReason(m.reason)}
                              </li>`,
                          )}
                      </ul>
                  </section>`
                : nothing}
            ${st.known && st.eligible
                ? html`<section class="card keys members">
                      <h3>${t("Members' devices")}</h3>
                      ${st.attention ? html`<p class="caption attention-count">${t('Need attention: {n}', { n: st.attention })}</p>` : nothing}
                      <p class="caption">${t("Scan each other's code, or compare a key over another channel, before trusting it. Tap a key to copy it.")}</p>
                      ${st.members.length
                          ? repeat(
                                this.#steadyOrder(st.members),
                                (m) => m.jid,
                                (m) => html`<div class="member ${m.attention ? 'attention' : ''}" data-jid=${m.jid}>
                                    <div class="card-head">
                                        <h4 class="member-name">
                                            ${this.#memberName(m.jid)}
                                            ${this.#memberName(m.jid) !== m.jid ? html`<span class="member-jid">${m.jid}</span>` : nothing}
                                        </h4>
                                        <button
                                            class="tool verify"
                                            title=${t('Verify keys with a QR code')}
                                            @click=${() => this.store.ui.open('verify-keys', { acc: this.acc, jid: m.jid })}
                                        >
                                            ${icon('qrScan', 18)}<span class="sr-only">${t('Verify keys with a QR code')}</span>
                                        </button>
                                    </div>
                                    <p class="caption key-counts">${t('Keys: {keys}, trusted: {trusted}', { keys: m.keys, trusted: m.trusted })}</p>
                                    ${m.attention ? html`<p class="caption member-attention" role="status">${memberAttention(m)}</p>` : nothing}
                                    <aim-trust-list class="theirs" .store=${this.store} .acc=${this.acc} .jid=${m.jid}></aim-trust-list>
                                </div>`,
                            )
                          : html`<p class="caption no-members">${t('No other members are known yet.')}</p>`}
                  </section>`
                : nothing}
            ${this.#ownSection()}
        </aim-sheet>`;
    }

    /**
     * Our own devices that no longer receive encrypted messages, since a QR
     * link ended blind trust for them (state/own-review.ts): what the
     * "Review encryption keys" bar counts beside the chat's keys.
     */
    #ownSection() {
        if (!this.acc || !ownDevicesToReview(omemoDevices(this.store, this.acc, this.acc)).length) return nothing;
        return html`<section class="card keys own">
            <h3>${t('Your devices')}</h3>
            <aim-own-review .store=${this.store} .acc=${this.acc}></aim-own-review>
        </section>`;
    }
}

registerSheet('encryption-info', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-encryption-info
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        ?room=${props.room === true}
    ></aim-encryption-info>`;
});

/** Open the window on a 1:1 chat, or on a room when `room` says so. */
export function openEncryptionInfo(store: Store, acc: string, jid: string, room = false): void {
    if (room) openRoomEncryptionInfo(store, acc, jid);
    else store.ui.open('encryption-info', { acc, jid });
}

/** Open the window on a room; `jid` may carry the chat list's `?join`. */
export function openRoomEncryptionInfo(store: Store, acc: string, jid: string): void {
    store.ui.open('encryption-info', { acc, jid: roomOf(jid), room: true });
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-encryption-info': AimEncryptionInfo;
    }
}
