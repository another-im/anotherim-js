import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { t, tc, tn } from '../i18n/index.js';
import { buildProtocols, goneLine } from '../state/build-protocols.js';
import type { Store } from '../state/store.js';
import { sameChat } from '../protocol/model.js';
import { mailAddress, mailChats } from '../state/chatmail.js';
import { keyList, sealedKeys, type KeyList } from '../state/key-list.js';
import { openPgp, pgpWhyNot } from '../state/openpgp.js';
import { omemoChats, type OmemoChatState } from '../state/omemo-chat.js';
import { encryptionGateway, gatewayExplanation, gatewayFor, gatewayLine, matrixExplanation, matrixLine, matrixRoomLine, type GatewayChat } from '../state/gateway-chat.js';
import { roomModeLine } from './room-mode.js';
import { omemoRooms, roomHeldLine, roomOmemoImpossible, unreachableReason, type MemberKeys, type OmemoRoomState } from '../state/omemo-room.js';
import type { OmemoMemberKeys } from '../protocol/generated/api.js';
import { roomOf } from '../state/chat-actions.js';
import { channelOfRow, isEncryptedChannel } from '../protocol/mux.js';
import { mux } from '../state/mux.js';
import { megolmRotationText } from '../state/megolm-channels.js';
import { shortJid } from './format.js';
import { icon } from './icon.js';
import { behindGate } from './settings-lock.js';
import { settingsGate } from '../state/settings-gate.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './sheet.js';
import { ownKeyCount } from './trust-list.js';
import { modernOnlyRow } from './modern-only.js';
import { ui } from './primitives.js';
import './verify-keys.js';
import './own-review.js';
import './openpgp-own.js';
import { omemoDevices, type OmemoDevices } from '../state/omemo.js';
import { boundOmemo, identityChanged, liveDevices, matrixKeyGroups, megolmMode, memberJid, type MatrixPerson } from '../protocol/megolm.js';
import { ownDevicesToReview } from '../state/own-review.js';
import type { MenuItem } from '../state/ui.js';
import { reason } from '../state/reason.js';
import { matrixChats, matrixTrustWord, type MatrixView } from '../state/matrix.js';
import type { MatrixDevice, MatrixTrust } from '../protocol/generated/api.js';
import { fromBase64 } from '../protocol/bytes.js';
import { matrixShieldFill, matrixShieldTrust, shield, shieldStyles } from './shield.js';
import { shownJid } from '../protocol/jid.js';
import { below } from './menus.js';
import { chatNameOf, personNameOf } from '../state/person-name.js';
import { rosterName } from '../state/member-name.js';

/**
 * A Matrix device's trust menu, in Matrix's words (Element's): Verified,
 * Not verified, Blocked, the one `current` ticked; the OMEMO keys window's
 * menu (trust-list.ts `trustMenuItems`) with Matrix's three.
 */
export function matrixTrustMenuItems(current: MatrixTrust | '', pick: (trust: MatrixTrust) => void): MenuItem[] {
    return [
        { label: t('Verified'), icon: 'shieldCheck', checked: current === 'verified', run: () => pick('verified') },
        { label: t('Not verified'), icon: 'shield', checked: current === 'unverified', run: () => pick('unverified') },
        { label: t('Blocked'), icon: 'shieldCross', checked: current === 'blocked', run: () => pick('blocked') },
    ];
}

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

/** The state line's heading: what the next message will be. */
export function encryptionTitle(s: OmemoChatState): string {
    if (s.reason === 'looking') return t('Encryption not known yet');
    if (!s.known) return t('Checking encryption…');
    if (s.enabled) return t('Encrypted with OMEMO');
    return t('Not encrypted');
}

/** Why the chat is the way it is, in words; `name` is the contact's. */
export function encryptionReason(s: OmemoChatState, name: string): string {
    if (s.reason === 'looking') return t("Looking for {name}'s keys. Whether messages will be encrypted is not known yet.", { name });
    if (!s.known) return '';
    if (s.reason === 'last_clear') return t('Messages in this chat are not end-to-end encrypted');
    switch (s.reason) {
        case 'explicit':
            return t('Turned on by you. Messages to {name} are end-to-end encrypted.', { name });
        case 'default':
            return t('Messages to {name} are end-to-end encrypted.', { name });
        case 'off_by_user':
            return t('Turned off by you. Messages to {name} are sent without end-to-end encryption.', { name });
        case 'peer_unsupported':
            return t("{name} doesn't support OMEMO, so messages are sent without end-to-end encryption.", { name });
        case 'unavailable':
            return t('This version of another.im has no OMEMO.');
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
    if (s.reasons.includes('chatmail')) return t('Encrypted with OpenPGP');
    return s.enabled ? t('Encrypted with OMEMO') : t('Not encrypted');
}

/**
 * Why a room is not encrypted, or how it is, in words. A room can use OMEMO
 * only when it is members-only and non-anonymous (XEP-0384 §5.7), so the
 * reasons tacky gives (`OmemoRoomStatus.reasons`) are said as what is
 * missing.
 */
export function roomEncryptionReason(s: OmemoRoomState): string {
    if (!s.known && !s.waiting) return '';
    if (s.eligible || s.off || (s.channel && s.enabled)) {
        return s.enabled
            ? t("Messages in this room are end-to-end encrypted to every member's devices.")
            : t('Turned off by you. Messages in this room are sent without end-to-end encryption.');
    }
    if (s.held) return roomHeldLine();
    const never = roomOmemoImpossible(s);
    if (never) return never;
    return t('Join the room to see whether it can be encrypted.');
}

/** Whether "Enable encryption" can do anything: a peer that announces no device has nothing to encrypt to. */
export function canEnable(s: OmemoChatState): boolean {
    // A room's JID drawn as a 1:1 chat (`room_not_eligible`) has no switch either.
    return s.known && !s.enabled && s.reason !== 'unavailable' && s.reason !== 'room_not_eligible' && s.peerSupports !== 'no';
}

/**
 * The OMEMO keys window (it was Encryption information; the user's
 * 2026-11-01 mock after Gajim's key list), opened from the contact's page,
 * the header's padlock and the chat's "not encrypted" line: everything
 * OMEMO about one conversation in one place. The state line says how the
 * next message goes out and why (`omemo chat_state`), and nothing more:
 * which OMEMO versions a chat writes in is no longer chosen per chat (the
 * user, 2026-11-01: it becomes the account's, "assume both"; the chats a
 * user had set are put back to auto once, state/omemo-chat.ts
 * `resetModes`). Under it their keys, one row each (trust-list.ts): name,
 * id and versions, last seen, the fingerprint in colour, the trust word
 * opening the trust menu; the inactive keys under a fold; the QR check.
 * Neither our own devices nor the switch are here (the user, 2026-10-05):
 * ours are this window opened on our own account, from the Encryption
 * tile of contact info about ourselves, and the switch is the padlock's
 * menu, on a tap (chat-view.ts, `#lockMenu`), where turning it off asks
 * first; a right-click or a long press on the padlock opens this window.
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
        ui,
        css`
            :host {
                display: contents;
            }

            /* A Matrix device: its shield, name and trust word (the menu) at the end, the key under. */
            .mx-device.gone {
                opacity: 0.6;
            }

            .mx-device {
                display: grid;
                grid-template-columns: auto minmax(0, 1fr) auto;
                grid-template-areas:
                    'shield text trust'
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

            .mx-device .trust {
                grid-area: trust;
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 4px 8px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .mx-device button.trust:hover {
                background: var(--field);
                color: var(--text-primary);
            }

            .mx-device .trust.verified {
                color: var(--positive);
            }

            .mx-device .trust.blocked {
                color: var(--negative);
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

            .identity-changed {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 2px 8px;
            }

            .identity-changed .trust-identity {
                margin-inline-start: auto;
            }

            .mx-member-head h4 {
                flex: 1;
                min-width: 0;
            }

            .status {
                display: grid;
                /* minmax: a long reason must not widen the sheet. */
                grid-template-columns: auto minmax(0, 1fr);
                column-gap: 12px;
                row-gap: 6px;
                align-items: start;
            }

            /* Under both columns: in the first alone it pushed the words off the lock (issue #261). */
            .status .encrypt {
                grid-column: 1 / -1;
                justify-self: start;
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

            .xsign-reset .glyph {
                color: var(--negative);
            }

            .xsign-reset .reset-xsign {
                margin-top: 8px;
            }

            .shut .to-settings {
                margin-top: 8px;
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

            /* The window's parts are flat sections (docs/ui-primitives.md), a hairline between them. */
            .card {
                gap: 8px;
                margin: 0 0 16px;
                padding: 0;
                border: 0;
                border-radius: 0;
                background: none;
            }

            /* The modern-only toggle: the primitives' toggle row at the window's own inset. */
            .modern-only-card .row.toggle {
                padding-inline: 0;
            }

            .card + .card {
                padding-top: 16px;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .keys > h3,
            .card-head h3 {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            .card-head .sec {
                padding: 0;
            }

            .card-head {
                display: flex;
                align-items: center;
                gap: 8px;
            }

            .show-mine {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                min-height: 28px;
                padding: 0 8px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 400;
                white-space: nowrap;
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

            /* A MUX channel's guest (lane OM G2): fresh keys, encrypted to without asking. */
            .guest-mark {
                font-weight: 400;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                border: 1px solid var(--hairline);
                border-radius: var(--radius-control);
                padding: 0 6px;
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

    /** Opened to review: scrolled to the first device nobody has decided about, once its list is in. */
    @property({ type: Boolean }) review = false;
    /** On our own account: OpenPGP or Delta Chat was just turned on elsewhere, and its key is seen to (openpgp-own.ts). */
    @property({ type: Boolean }) setup = false;
    /** Beside the chat rather than over it (`ctx.mode` 'attached'): its sheet is drawn inline. */
    @property({ type: Boolean, reflect: true }) inline = false;

    /** Frames left to look for that device: the lists arrive after the window does. */
    #reviewTries = 0;

    override firstUpdated() {
        if (this.review) {
            this.#reviewTries = 60;
            this.#seekUndecided();
        }
    }

    /**
     * Bring the first undecided device into view, in whichever trust list
     * holds one (each draws its rows in its own shadow root), looking again
     * on the next frame while the lists are still coming.
     */
    #seekUndecided() {
        if (this.#reviewTries-- <= 0) return;
        for (const list of this.renderRoot.querySelectorAll('aim-trust-list')) {
            const row = list.shadowRoot?.querySelector<HTMLElement>('.device.trust--undecided');
            if (row) {
                // Nearest: the sheet's title and close stay in view (issue #253, K83).
                row.scrollIntoView({ block: 'nearest' });
                this.#reviewTries = 0;
                return;
            }
        }
        requestAnimationFrame(() => this.#seekUndecided());
    }

    @state() private rev = 0;

    /** Our own keys opened under a contact's. */
    @state() private myKeysOpen = false;

    /** This window's stand on the gate (state/settings-gate.ts), once our own keys were asked for in it. */
    #gated: (() => void) | null = null;

    /** Our own keys or devices under a contact's: behind the gate, as their own window is. */
    async #askGate(): Promise<boolean> {
        const ok = await settingsGate(this.store).ask();
        if (ok && this.isConnected) this.#gated ??= settingsGate(this.store).hold();
        return ok;
    }

    #letGate() {
        this.#gated?.();
        this.#gated = null;
    }

    async #toggleMyKeys(open: boolean) {
        if (!open) this.#letGate();
        // At once where nothing is asked.
        this.myKeysOpen = open && !settingsGate(this.store).locked;
        if (open && (await this.#askGate())) this.myKeysOpen = true;
    }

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

    #steadyOrder(members: readonly MemberKeys[]): MemberKeys[] {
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
            mailChats(this.store).subscribe(bump),
            omemoChats(this.store).subscribe(bump),
            omemoRooms(this.store).subscribe(bump),
            this.store.subscribe(bump),
            omemoDevices(this.store, this.acc, this.acc).subscribe(bump),
            settingsGate(this.store).subscribe(bump),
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
            if (this.acc && this.jid && this.jid !== this.acc && !encryptionGateway(this.store, this.acc, this.jid) && !mailChats(this.store).carries(this.acc, this.jid)) this.store.api.omemoPrepareChat(this.acc, this.jid);
        } catch {
            // No backend to ask (it stopped under the open window): nothing to warm.
        }
    }

    /** Lists drawn beside the chat's (a member's OMEMO keys), followed while the window is up. */
    #watching = new Map<string, () => void>();

    #watched<T extends { subscribe(fn: () => void): () => void }>(list: T, key: string): T {
        if (!this.#watching.has(key)) this.#watching.set(key, list.subscribe(() => this.rev++));
        return list;
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const fn of this.#off) fn();
        this.#off = [];
        this.#letGate();
        for (const fn of this.#watching.values()) fn();
        this.#watching.clear();
        // Opened again, it starts from the backend's order: attention first.
        this.#memberOrder = { room: '', jids: [] };
    }

    #name(): string {
        return personNameOf(this.store, this.acc, this.jid) || shortJid(this.jid);
    }

    /**
     * Beside the chat the heading names whose keys these are (audit
     * 2026-11-02 U4-4, UI3-2): the column stands under that chat's header,
     * and goes when another chat is opened (`chatBound`).
     */
    #heading(sealed = false): string {
        if (!this.inline || !this.jid || this.jid === this.acc) return sealed ? t('OpenPGP keys') : t('OMEMO keys');
        return sealed ? t('OpenPGP keys — {name}', { name: this.#name() }) : t('OMEMO keys — {name}', { name: this.#name() });
    }

    override render() {
        void this.rev;
        if (this.acc && this.jid && matrixChats(this.store).isMatrix(this.acc, this.jid)) return this.#renderMatrix();
        if (this.acc && this.jid && buildProtocols(this.store).goneAt(this.acc, this.jid) === 'olm') return this.#renderShut();
        if (this.room) return this.#renderRoom();
        if (this.acc && this.jid === this.acc) return this.#renderOwn();
        const st = omemoChats(this.store).get(this.acc, this.jid);
        const via = encryptionGateway(this.store, this.acc, this.jid);
        if (via) return this.#renderGateway(via);
        const name = this.#name();
        const keys = keyList(this.store, this.acc, this.jid);
        if (keys.sealed) return this.#renderSealed(keys, name);
        // Only a state worth telling: the chat goes out unencrypted, or may (the contact's devices are not known yet) (the owner, 2026-12-14: no other words here).
        return html`<aim-sheet data-sheet="encryption-info" heading=${this.#heading()} .subheading=${this.inline ? '' : `${name} · ${shownJid(this.jid)}`} ?inline=${this.inline} ?take-focus=${this.inline}>
            ${(st.known && !st.enabled) || st.reason === 'looking'
                ? html`<section class="card status ${st.known ? 'off' : 'looking'}" data-reason=${st.reason}>
                      <span class="glyph">${icon(st.known ? 'lockOpen' : 'key', 22)}</span>
                      <div>
                          <h3 class="title">${encryptionTitle(st)}</h3>
                          <p class="why">${encryptionReason(st, name)}</p>
                      </div>
                  </section>`
                : nothing}

            ${st.known && st.enabled
                ? html`<section class="card modern-only-card">${modernOnlyRow(this.store, this.acc, this.jid, false)}</section>`
                : nothing}
            <section class="card keys">
                <div class="card-head">
                    <h3>${t('Their keys')}</h3>
                    ${this.#verifyButton()}
                </div>
                <aim-trust-list class="theirs" .store=${this.store} .acc=${this.acc} .jid=${this.jid}></aim-trust-list>
            </section>
            ${this.#myKeys(name)} ${this.#ownSection()}
        </aim-sheet>`;
    }

    /**
     * A chat OpenPGP seals, by the user's choice or as a Delta Chat
     * contact's: the same window with those keys in its lists
     * (state/key-list.ts). The state line only while nothing can go, or a
     * Delta Chat contact is not verified yet: exchanging invites is what
     * verifies one, in place of the QR check of the keys.
     */
    #renderSealed(keys: KeyList, name: string) {
        const mail = keys.sealed === 'chatmail' ? mailChats(this.store) : null;
        const contact = mail?.contact(this.acc, this.jid);
        const why = mail ? (contact && !contact.verified ? (contact.fpr ? t('Not verified. Exchange invites with {name}.', { name }) : t('No key yet. Exchange invites with {name}.', { name })) : '') : pgpWhyNot(openPgp(this.store).chat(this.acc, this.jid).reason, name);
        const on = !!mail?.on(this.acc) || openPgp(this.store).on(this.acc, 'openpgp');
        return html`<aim-sheet data-sheet="encryption-info" heading=${this.#heading(true)} .subheading=${this.inline ? '' : `${name} · ${mail ? mailAddress(this.jid) : shownJid(this.jid)}`} ?inline=${this.inline} ?take-focus=${this.inline}>
            ${why
                ? html`<section class="card status sealed" role="status">
                      <span class="glyph">${icon('info', 22)}</span>
                      <div>
                          <p class="why">${why}</p>
                          ${mail && on ? html`<button type="button" class="btn exchange" @click=${() => this.store.ui.open('invite', { acc: this.acc, network: 'chatmail' })}>${t('Exchange invites')}</button>` : nothing}
                      </div>
                  </section>`
                : nothing}
            <section class="card keys">
                <div class="card-head"><h3>${t('Their keys')}</h3></div>
                <aim-trust-list class="theirs" .store=${this.store} .acc=${this.acc} .jid=${this.jid} .list=${keys}></aim-trust-list>
            </section>
            ${on ? this.#myKeys(name, sealedKeys(this.store, this.acc, this.acc)) : nothing}
        </aim-sheet>`;
    }

    /** Our own keys under a contact's, folded: the count, and the one line (the owner, 2026-12-14). */
    #myKeys(name: string, list: KeyList | null = null) {
        if (!this.acc) return nothing;
        const d: KeyList = list ?? omemoDevices(this.store, this.acc, this.acc);
        const inactive = d.rows.filter((r) => !r.active).length;
        const open = this.myKeysOpen && !settingsGate(this.store).locked;
        return html`<section class="card keys my-keys">
            <div class="card-head">
                <h3 class="sec">
                    ${t('My keys')} <span class="n">${ownKeyCount(d)}</span>${inactive
                        ? html` <span class="aside inactive-n">${tn('({n} inactive)', '({n} inactive)', inactive)}</span>`
                        : nothing}
                </h3>
                <button type="button" class="btn btn--quiet show-mine" aria-expanded=${open ? 'true' : 'false'} @click=${() => void this.#toggleMyKeys(!open)}>
                    ${open ? t('Hide') : t('Show')} ${icon(open ? 'keyboardArrowUp' : 'keyboardArrowDown', 16)}
                </button>
            </div>
            <p class="caption">${t('Your messages to {name} are encrypted for your own devices too.', { name })}</p>
            ${open ? html`<aim-trust-list class="mine" .store=${this.store} .acc=${this.acc} .jid=${this.acc} .list=${list} own headed .ownControls=${!list}></aim-trust-list>` : nothing}
        </section>`;
    }

    /**
     * The contact's Megolm user id when they have a Megolm device (`matrix
     * state`, asked once behind the window), for the emoji verification;
     * '' otherwise. Not through a gateway (no keys of theirs here).
     */
    #sasPeer(): string {
        const mx = matrixChats(this.store);
        if (!mx.enabled || !this.acc || !this.jid || this.jid === this.acc || encryptionGateway(this.store, this.acc, this.jid)) return '';
        mx.peek(this.acc, this.jid);
        const others = mx.others(this.acc, this.jid);
        // A device gone from their node verifies nothing.
        return others.length === 1 && liveDevices(others[0]!).length ? others[0]!.mxid : '';
    }

    /**
     * The one way to verify the contact (megolm-0 §8): with a Megolm device
     * of theirs, a menu of emoji first and the QR code; else the QR code at
     * once. Whichever is used verifies the bound devices of both.
     */
    #verifyButton() {
        const peer = this.#sasPeer();
        const qr = () => this.store.ui.open('verify-keys', { acc: this.acc, jid: this.jid });
        const words = peer ? t('Verify') : t('Verify keys with a QR code');
        return html`<button
            class="tool verify"
            title=${words}
            aria-haspopup=${peer ? 'menu' : nothing}
            @click=${(e: Event) => {
                if (!peer) return qr();
                this.store.ui.menu({
                    ...below(e.currentTarget as HTMLElement, { end: true }),
                    items: [
                        { label: t('Verify with emoji'), icon: 'shieldCheck', run: () => this.#matrixVerify(peer) },
                        { label: t('Verify keys with a QR code'), icon: 'qrScan', run: qr },
                    ],
                });
            }}
        >
            ${icon(peer ? 'shieldCheck' : 'qrScan', 18)}<span class="sr-only">${words}</span>
        </button>`;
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
     * A Matrix chat (state/matrix.ts; matrix-e2ee-design.md §5), the window
     * named "Matrix keys" as OMEMO's is "OMEMO keys": what it is -- "Via
     * Matrix, end-to-end encrypted", "This room is encrypted on Matrix", or
     * not yet, with Encrypt this chat --, then each member with "Verify
     * with emoji" and their devices, each with its shield, its Ed25519 key
     * (the hex groups the app compares keys in, and the base64 Element
     * shows), and its trust word at the end opening the menu: Verified, Not
     * verified, Blocked. Our own devices last, each marked cross-signed or
     * not: the OMEMO device link verifies them (§3.5), so there is nothing
     * to pick there.
     */
    #renderMatrix() {
        const mx = matrixChats(this.store);
        const v = mx.view(this.acc, this.jid);
        // Between XMPP accounts (megolm/0): Megolm's words, no gateway's.
        const gateway = mx.atGateway(this.acc, this.jid);
        const via = this.room || !gateway ? null : gatewayFor(this.store, this.acc, this.jid);
        const title = !gateway ? t('Encrypted with Megolm') : this.room ? matrixRoomLine(v.encrypted) : matrixLine(via, v.encrypted);
        const why = !gateway
            ? this.room
                ? t("Messages in this room are end-to-end encrypted to every member's devices.")
                : t('Messages to {name} are end-to-end encrypted.', { name: this.#name() })
            : matrixExplanation(via, v.encrypted, this.room);
        // A Megolm channel: how often its key changes.
        const rotation = this.#megolmChannelRotation();
        const own = this.#matrixOwnMxid(v);
        const others = v.members.filter((m) => m.mxid !== own);
        const mine = v.members.find((m) => m.mxid === own);
        return html`<aim-sheet data-sheet="encryption-info" heading=${gateway ? t('Matrix keys') : t('Encryption')} ?inline=${this.inline} ?take-focus=${this.inline}>
            <section class="card status matrix ${v.encrypted ? 'on' : 'off'}" data-matrix-trust=${v.trust} data-megolm=${gateway ? nothing : '1'}>
                <span class="glyph">${v.encrypted ? shield(matrixShieldTrust(v.trust), matrixShieldFill(v.trust), 22) : icon('lockOpen', 22)}</span>
                <div>
                    <h3 class="title">${title}</h3>
                    <p class="why">${why}</p>
                    ${rotation ? html`<p class="why rotation">${rotation}</p>` : nothing}
                </div>
                ${v.encrypted
                    ? nothing
                    : html`<button type="button" class="btn encrypt" @click=${() => this.#matrixEncrypt()}>${t('Encrypt this chat')}</button>`}
            </section>
            ${this.#xsignRow()}
            <section class="card keys matrix-members">
                <h3>${this.room ? t("Members' devices") : t('Their devices')}</h3>
                <p class="caption">${t('Verify with emoji, or compare the key with their app, before marking it verified.')}</p>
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
                      <p class="caption">
                          ${t('Your devices are verified through the device link.')}
                      </p>
                      ${mine.devices.map((d) => this.#matrixOwnDevice(d, v))}
                      ${mx.crossSigning(this.acc) === 'unavailable'
                          ? nothing
                          : html`<button type="button" class="btn btn--quiet reset-xsign" @click=${() => void mx.resetCrossSigning(this.acc)}>
                                ${t('Reset cross-signing…')}
                            </button>`}
                  </section>`
                : nothing}
        </aim-sheet>`;
    }

    /**
     * The reset of the account's Matrix encryption (cross-signing) keys,
     * offered only while libtacky says this device cannot get them
     * (`cross_signing` unavailable): one line why, and the button, which
     * asks first (resetCrossSigning, as the quiet "Reset cross-signing…"
     * under Your devices, which it replaces meanwhile). Nothing resets
     * without the press; the row goes once the state is ready again.
     */
    #xsignRow() {
        const mx = matrixChats(this.store);
        if (!this.acc || mx.crossSigning(this.acc) !== 'unavailable') return nothing;
        return html`<section class="card status attention xsign-reset" role="status">
            <span class="glyph">${icon('triangleAlert', 22)}</span>
            <div>
                <p class="why">${t("This device can't get your verification keys. Verify it from another device, or reset.")}</p>
                <button type="button" class="btn reset-xsign" ?disabled=${mx.resetting(this.acc)} @click=${() => void mx.resetCrossSigning(this.acc)}>
                    ${t('Reset Matrix encryption keys')}
                </button>
            </div>
        </section>`;
    }

    /** A MUX channel in Megolm mode: its key's rotation in words (megolm-channels.ts); '' for any other chat. */
    #megolmChannelRotation(): string {
        const row = this.store.state.chats.find((c) => sameChat(c, this.acc, this.jid));
        if (!row?.mux_room) return '';
        const ch = mux(this.store).channel(this.acc, row.mux_room, channelOfRow(row));
        return megolmMode(row) || megolmMode(ch) ? megolmRotationText(ch ?? {}) : '';
    }

    /** Our own Matrix id: `own_keys`, else the member holding this device. */
    #matrixOwnMxid(v: MatrixView): string {
        const keys = matrixChats(this.store).ownKeys(this.acc);
        if (keys?.mxid) return keys.mxid;
        return v.members.find((m) => m.devices.some((d) => d.device_id === v.ownDevice))?.mxid ?? '';
    }

    /**
     * One member: their name, one way to verify them -- emoji with a
     * Megolm device, else (no Megolm device: nothing to send them here
     * anyway) the OMEMO keys' QR --, then their devices, one row each
     * whatever verified it (megolm-0 §8): the OMEMO key a device is bound
     * to is a detail of its row. One whose identity changed since it was
     * verified says so, and can be trusted anew without the emoji.
     */
    #matrixMember(m: MatrixPerson) {
        const jid = memberJid(m);
        const name = (jid ? matrixChats(this.store).memberName(this.acc, m.mxid) : '') || m.name || m.mxid;
        const omemo = jid && m.devices.some((d) => boundOmemo(d)) ? this.#watched(omemoDevices(this.store, this.acc, jid), jid) : null;
        // Only gone devices (or none): nobody to verify, nothing to encrypt for.
        const live = liveDevices(m).length > 0;
        return html`<div class="member matrix-member" data-mxid=${m.mxid}>
            <div class="mx-member-head">
                <h4 class="member-name">
                    ${name} ${name !== m.mxid ? html`<span class="member-jid">${m.mxid}</span>` : nothing}
                </h4>
                ${m.verified
                    ? html`<span class="caption verified-user">${t('Verified')}</span>`
                    : live
                      ? html`<button type="button" class="btn btn--quiet verify-emoji" @click=${() => this.#matrixVerify(m.mxid)}>${t('Verify with emoji')}</button>`
                      : nothing}
            </div>
            ${identityChanged(m)
                ? html`<div class="identity-changed">
                      <p class="caption member-attention" role="status">${t('Their identity changed')}</p>
                      <button type="button" class="btn btn--quiet trust-identity" @click=${() => void matrixChats(this.store).trustIdentity(this.acc, this.jid, m.mxid)}>${t('Trust the new identity')}</button>
                  </div>`
                : nothing}
            ${live ? nothing : html`<p class="caption member-attention">${t('No devices with keys: messages cannot be encrypted for them.')}</p>`}
            ${m.devices.map((d) => this.#matrixDevice(d, omemo))}
        </div>`;
    }

    #matrixDevice(d: MatrixDevice, omemo: OmemoDevices | null = null) {
        const hex = matrixKeyHex(d.ed25519);
        const word = matrixTrustWord(d.trust);
        // The OMEMO device libtacky found it bound to (§8.3): its key under the Megolm one, the trust being one.
        const bound = boundOmemo(d);
        const okey = bound ? (omemo?.rows.find((r) => r.device === bound)?.fingerprint ?? '') : '';
        // Gone from its user's node (D4): kept, dimmed and said, its trust still the user's to change.
        return html`<div class="mx-device ${d.gone ? 'gone' : ''}" data-device=${d.device_id} data-trust=${d.trust} data-gone=${d.gone ? '1' : nothing}>
            <span class="mx-shield">${shield(matrixShieldTrust(d.trust), matrixShieldFill(d.trust), 18)}</span>
            <span class="text">
                <strong>${d.name || d.device_id}</strong>
                <span class="sub"
                    >${d.name ? `${d.device_id} · ` : ''}${d.gone ? t('No longer used') : d.signed_by_ssk ? t('cross-signed') : t('not cross-signed yet')}</span
                >
            </span>
            <button
                type="button"
                class="trust ${d.trust}"
                aria-haspopup="menu"
                aria-label=${t('Trust for {device}', { device: d.name || d.device_id }) + ': ' + word}
                @click=${(e: Event) => this.#matrixTrustMenu(d, e.currentTarget as HTMLElement)}
            >
                ${word}${icon(d.trust === 'verified' ? 'shieldCheck' : d.trust === 'blocked' ? 'shieldCross' : 'shield', 18)}
            </button>
            <div class="key">
                ${hex ? html`<aim-fingerprint compact .value=${hex} .ui=${this.store.ui}></aim-fingerprint>` : nothing}
                <p class="b64" title=${t('The key as Matrix apps show it')}>${matrixKeyGroups(d.ed25519)}</p>
                ${bound
                    ? html`<p class="caption omemo-bound" data-omemo=${bound}>${t('OMEMO #{device}', { device: bound })}</p>
                          ${okey ? html`<aim-fingerprint compact colored .value=${okey} .ui=${this.store.ui}></aim-fingerprint>` : nothing}`
                    : nothing}
            </div>
        </div>`;
    }

    /** A device's trust menu, under the word and its right edge at the word's, as the OMEMO keys window's. */
    #matrixTrustMenu(d: MatrixDevice, from: HTMLElement) {
        const items = matrixTrustMenuItems(d.trust, (trust) => {
            if (trust !== d.trust) matrixChats(this.store).setTrust(this.acc, d.mxid, d.device_id, trust);
        });
        this.store.ui.menu({ ...below(from, { end: true }), items });
    }

    #matrixOwnDevice(d: MatrixDevice, v: MatrixView) {
        const here = d.device_id === v.ownDevice;
        // Trusted, its codes never compared: it gets the new messages alone (libtacky 1.5).
        const compare = !here && !d.gone && d.trust === 'verified' && !d.compared;
        return html`<div class="mx-device own" data-device=${d.device_id}>
            <span class="mx-shield">${shield(d.signed_by_ssk ? 'verified' : 'unchecked', d.signed_by_ssk ? 'solid' : 'outline', 18)}</span>
            <span class="text">
                <strong>${here ? t('This device') : d.name || d.device_id}</strong>
                <span class="sub">${d.device_id} · ${d.signed_by_ssk ? t('cross-signed') : t('not cross-signed yet')}</span>
            </span>
            <span></span>
            <div class="key">
                <p class="b64">${matrixKeyGroups(d.ed25519)}</p>
                ${compare
                    ? html`<p class="caption not-compared">${t('For older messages, compare codes.')}</p>
                          <button type="button" class="btn btn--quiet compare" @click=${() => this.#matrixVerify(d.mxid, d.device_id)}>${t('Verify with emoji')}</button>`
                    : nothing}
            </div>
        </div>`;
    }

    #matrixEncrypt() {
        matrixChats(this.store)
            .setEncrypted(this.acc, this.jid)
            .catch((err: unknown) => this.store.ui.toast(t('Could not encrypt the chat: {reason}', { reason: reason(err) }), 5000));
    }

    #matrixVerify(mxid: string, device = '') {
        matrixChats(this.store).startVerify(this.acc, mxid, device);
    }

    /**
     * A chat through a gateway (state/gateway-chat.ts), or a gateway's room: no devices to list
     * and nothing to switch, only why -- the gateway reads what it passes
     * on, so end-to-end encryption is not possible here.
     */
    #renderGateway(via: GatewayChat) {
        return html`<aim-sheet data-sheet="encryption-info" heading=${this.#heading()} ?inline=${this.inline} ?take-focus=${this.inline}>
            <section class="card status gateway off" data-reason="gateway" data-gateway=${via.jid}>
                <span class="glyph">${icon('lockOpen', 22)}</span>
                <div>
                    <h3 class="title">${gatewayLine()}</h3>
                    <p class="why">${gatewayExplanation(via)}</p>
                </div>
            </section>
        </aim-sheet>`;
    }

    /** A chat encrypted with Megolm, which is switched off here or not in this build: that, and the way to the switch. */
    #renderShut() {
        const off = buildProtocols(this.store).off('olm');
        return html`<aim-sheet data-sheet="encryption-info" heading=${t('Encryption')} ?inline=${this.inline} ?take-focus=${this.inline}>
            <section class="card status shut" data-reason="olm">
                <span class="glyph">${icon('lock', 22)}</span>
                <div>
                    <p class="why">${goneLine(this.store, 'olm')}</p>
                    ${off ? html`<button type="button" class="btn to-settings" @click=${() => this.store.ui.open('preferences', { section: 'expert' })}>${tc('settings', 'Advanced settings')}</button>` : nothing}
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
        return html`<aim-sheet data-sheet="encryption-info" heading=${t('My keys')} ?inline=${this.inline} ?take-focus=${this.inline}>
            ${this.#xsignRow()}
            <section class="card keys own-keys">
                <aim-trust-list class="ours" .store=${this.store} .acc=${this.acc} .jid=${this.acc} own removable></aim-trust-list>
            </section>
            ${this.#pgpOwn()}
        </aim-sheet>`;
    }

    /** OpenPGP's and Delta Chat's switches and key (openpgp-own.ts), where the library carries either. */
    #pgpOwn() {
        const pgp = openPgp(this.store);
        if (!pgp.built('openpgp') && !pgp.built('chatmail')) return nothing;
        return html`<section class="card keys"><aim-openpgp-own .store=${this.store} .acc=${this.acc} ?setup=${this.setup}></aim-openpgp-own></section>`;
    }

    #memberName(jid: string): string {
        return rosterName(this.store, this.acc, jid) || chatNameOf(this.store, this.acc, jid);
    }

    /** Whether the room is a MUX channel (not its lobby): always encrypted, nothing to turn off. */
    #channel(): boolean {
        if (omemoRooms(this.store).get(this.acc, this.jid).channel) return true;
        const room = roomOf(this.jid).toLowerCase();
        return this.store.state.chats.some((c) => c.groupchat && roomOf(c.jid).toLowerCase() === room && isEncryptedChannel(c));
    }

    #renderRoom() {
        // A gateway's room (a Telegram group): no members' keys, nothing to switch, only why.
        const via = omemoRooms(this.store).gatewayOf(this.acc, this.jid);
        if (via) return this.#renderGateway(via);
        const st = omemoRooms(this.store).get(this.acc, this.jid);
        // A MUX room that has not said how it is encrypted, or in a way this app does not know.
        const room = roomOf(this.jid).toLowerCase();
        const mode = roomModeLine(this.store.state.chats.find((c) => c.groupchat && roomOf(c.jid).toLowerCase() === room));
        const partial = st.memberList === 'partial' || st.memberList === 'presence';
        return html`<aim-sheet data-sheet="encryption-info" heading=${this.#heading(st.reasons.includes('chatmail'))} ?inline=${this.inline} ?take-focus=${this.inline}>
            <section
                class="card status room ${st.known && !mode ? (st.enabled ? 'on' : 'off') : ''}"
                data-eligible=${st.known ? String(st.eligible) : ''}
            >
                <span class="glyph">${icon(!st.known || mode ? 'info' : st.enabled ? 'lock' : 'lockOpen', 22)}</span>
                <div>
                    ${mode ? html`<h3 class="title">${mode}</h3>` : html`<h3 class="title">${roomEncryptionTitle(st)}</h3><p class="why">${roomEncryptionReason(st)}</p>`}
                    ${st.enabled && partial
                        ? html`<p class="why partial">
                              ${t('Some member lists could not be read: only members seen here are encrypted to.')}
                          </p>`
                        : nothing}
                </div>
            </section>

            ${st.unreachable.length
                ? html`<section class="card unreachable" role="status" data-sent=${String(st.unreachableSent)}>
                      <h3>${st.unreachableSent ? t('The last message did not reach everyone') : t('The last message was not sent')}</h3>
                      <p class="caption">
                          ${st.unreachableSent
                              ? t('It went to the other members, but could not be encrypted to these.')
                              : this.#channel()
                                ? t('Not sent: it could not be encrypted to every member. Try again later.')
                                : t('Not sent: it could not be encrypted to every member. Try again later, or turn encryption off.')}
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
            ${st.known && st.eligible && !mode
                ? html`<section class="card keys members">
                      <h3>${t("Members' devices")}</h3>
                      ${st.attention ? html`<p class="caption attention-count">${t('Need attention: {n}', { n: st.attention })}</p>` : nothing}
                      <p class="caption">${t('Compare keys before marking one verified. Tap a key to copy.')}</p>
                      ${st.members.length
                          ? repeat(
                                this.#steadyOrder(st.members),
                                (m) => m.jid,
                                (m) => html`<div class="member ${m.attention ? 'attention' : ''}" data-jid=${m.jid}>
                                    <div class="card-head">
                                        <h4 class="member-name">
                                            ${this.#memberName(m.jid)}
                                            ${m.guest ? html`<span class="guest-mark">${t('Guest')}</span>` : nothing}
                                            ${this.#memberName(m.jid) !== shownJid(m.jid) ? html`<span class="member-jid">${shownJid(m.jid)}</span>` : nothing}
                                        </h4>
                                        ${m.jid === this.acc
                                            ? nothing
                                            : html`<button
                                                  class="tool verify"
                                                  title=${t('Verify keys with a QR code')}
                                                  @click=${() => this.store.ui.open('verify-keys', { acc: this.acc, jid: m.jid })}
                                              >
                                                  ${icon('qrScan', 18)}<span class="sr-only">${t('Verify keys with a QR code')}</span>
                                              </button>`}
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
        if (settingsGate(this.store).locked) {
            return html`<section class="card keys own">
                <div class="card-head">
                    <h3>${t('Your devices')}</h3>
                    <button type="button" class="btn btn--quiet show-own" @click=${() => void this.#askGate()}>${t('Show')}</button>
                </div>
            </section>`;
        }
        return html`<section class="card keys own">
            <h3>${t('Your devices')}</h3>
            <aim-own-review .store=${this.store} .acc=${this.acc}></aim-own-review>
        </section>`;
    }
}

const ownAccount = (props: Record<string, unknown>, store: Store): boolean => String(props.acc ?? store.state.activeAccount) === String(props.jid ?? '');

registerDialog('encryption-info', { surfaces: ['modal', 'attached'], columnWidth: 380, chatBound: true }, behindGate((props, { store, mode }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-encryption-info
        ?inline=${mode === 'attached'}
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        ?room=${props.room === true}
        ?review=${props.review === true}
        ?setup=${props.setup === true}
    ></aim-encryption-info>`;
    // Our own keys and devices only, whoever opens them (state/settings-gate.ts).
}, () => t('My keys'), ownAccount));

/**
 * Open the window on a 1:1 chat, or on a room when `room` says so; with
 * `review`, scrolled to the first device nobody has decided about (our own
 * row's shield menu, Review devices…). From the chat (its header's padlock,
 * the key review bar, a row it could not read), so where the dialogs'
 * policy puts it: beside the chat on a wide window, else over it.
 */
export function openEncryptionInfo(store: Store, acc: string, jid: string, room = false, review = false): void {
    if (room) store.ui.show('encryption-info', roomProps(acc, jid, review));
    else store.ui.show('encryption-info', review ? { acc, jid, review: true } : { acc, jid });
}

/**
 * Open the window on a room over the window, from the room's own details
 * (whose column it would otherwise take); `jid` may carry the chat list's
 * `?join`.
 */
export function openRoomEncryptionInfo(store: Store, acc: string, jid: string, review = false): void {
    store.ui.open('encryption-info', roomProps(acc, jid, review));
}

function roomProps(acc: string, jid: string, review: boolean): Record<string, unknown> {
    return review ? { acc, jid: roomOf(jid), room: true, review: true } : { acc, jid: roomOf(jid), room: true };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-encryption-info': AimEncryptionInfo;
    }
}
