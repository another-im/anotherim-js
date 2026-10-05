import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { sameChat } from '../protocol/model.js';
import { omemoChats, type OmemoChatState } from '../state/omemo-chat.js';
import { omemoRooms, unreachableReason, type OmemoRoomState } from '../state/omemo-room.js';
import { roomOf } from '../state/chat-actions.js';
import { shortJid } from './format.js';
import { icon } from './icon.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './sheet.js';
import './trust-list.js';
import './verify-keys.js';

/** The state line's heading: what the next message will be. */
export function encryptionTitle(s: OmemoChatState): string {
    if (!s.known) return t('Checking encryption…');
    if (s.enabled) return t('Encrypted with OMEMO');
    return t('Not encrypted');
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

export { unreachableReason };

/** The room's state line heading: what the next message to it will be. */
export function roomEncryptionTitle(s: OmemoRoomState): string {
    if (!s.known) return t('Checking encryption…');
    return s.enabled ? t('Encrypted with OMEMO') : t('Not encrypted');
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
 * composer's padlock and the chat's "not encrypted" line: everything OMEMO
 * about one conversation in one place, where Contact info used to carry the
 * device list. The state line says how the next message goes out and why
 * (`omemo chat_state`). Under it their devices -- key, trust, when each was
 * last heard from, trust picker, the key copied on a tap, the QR check --
 * and ours: this device marked, the others with the same, and Remove
 * (`omemo wipe_own_device`). Last, after both lists, the switch:
 * "Disable encryption" asks first (destructive, Cancel focused); "Enable
 * encryption" does not, and is not offered while the contact announces no
 * OMEMO device, since there would be nothing to encrypt to.
 *
 * Closing changes nothing: ✕, Esc and a click outside only close
 * (`<aim-sheet>`'s `close`, which the sheet stack takes).
 *
 * For a room (`room`, its bare JID in `jid`) the same window, the way
 * Conversations and Dino have it: the state line from `omemo room_status`
 * -- encrypted, switched off, or why the room cannot be (it needs to be
 * members-only and non-anonymous), who stopped the last send that failed
 * closed -- then every member's devices, each member's own trust list, as
 * a 1:1 chat's; ours; and the switch, which a room that is not eligible
 * shows disabled with the reason.
 */
@customElement('aim-encryption-info')
export class AimEncryptionInfo extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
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

            .status.on .glyph {
                color: var(--positive);
            }

            .status.off .glyph {
                color: var(--warning);
            }

            .status h3 {
                margin: 0;
            }

            .status .why {
                margin: 2px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .toggle .switch {
                justify-self: start;
            }

            .toggle .cannot {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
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

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#off = [
            omemoChats(this.store).subscribe(bump),
            omemoRooms(this.store).subscribe(bump),
            this.store.subscribe(bump),
        ];
        if (this.jid.endsWith('?join')) this.room = true;
        if (this.room) {
            this.jid = roomOf(this.jid);
            return;
        }
        // The keys behind the window: fetched ahead, so a contact whose lists
        // were never asked for gets a verdict rather than "being fetched".
        try {
            if (this.acc && this.jid) this.store.api.omemoPrepareChat(this.acc, this.jid);
        } catch {
            // No backend to ask (it stopped under the open window): nothing to warm.
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const fn of this.#off) fn();
        this.#off = [];
    }

    #name(): string {
        const s = this.store.state;
        const entry = s.chats.find((c) => sameChat(c, this.acc, this.jid));
        const item = s.roster.find((r) => r.jid === this.jid);
        return entry?.name || item?.name || shortJid(this.jid);
    }

    override render() {
        void this.rev;
        if (this.room) return this.#renderRoom();
        const st = omemoChats(this.store).get(this.acc, this.jid);
        const name = this.#name();
        return html`<aim-sheet heading=${t('Encryption information')}>
            <section class="card status ${st.known ? (st.enabled ? 'on' : 'off') : ''}" data-reason=${st.reason}>
                <span class="glyph">${icon(st.enabled || !st.known ? 'lock' : 'lockOpen', 22)}</span>
                <div>
                    <h3 class="title">${encryptionTitle(st)}</h3>
                    <p class="why">${encryptionReason(st, name)}</p>
                </div>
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

            <section class="card ours">
                <h3>${t('Your devices')}</h3>
                <aim-trust-list
                    class="ours"
                    .store=${this.store}
                    .acc=${this.acc}
                    .jid=${this.acc}
                    own
                    .ownControls=${false}
                    removable
                ></aim-trust-list>
            </section>

            ${this.#switch(st, name)}
        </aim-sheet>`;
    }

    /** The room's name as the chat list has it. */
    #roomName(): string {
        const entry = this.store.state.chats.find((c) => roomOf(c.jid) === this.jid && c.groupchat);
        return entry?.name || this.jid;
    }

    #memberName(jid: string): string {
        const item = this.store.state.roster.find((r) => r.jid === jid);
        return item?.name || jid;
    }

    #renderRoom() {
        const st = omemoRooms(this.store).get(this.acc, this.jid);
        const name = this.#roomName();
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
                    ${st.enabled && partial
                        ? html`<p class="why partial">
                              ${t("Not all of this room's member lists could be read: only the members seen in it are encrypted to.")}
                          </p>`
                        : nothing}
                </div>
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
                      <p class="caption">${t("Scan each other's code, or compare a key over another channel, before trusting it. Tap a key to copy it.")}</p>
                      ${st.members.length
                          ? st.members.map(
                                (m) => html`<div class="member" data-jid=${m}>
                                    <div class="card-head">
                                        <h4 class="member-name">
                                            ${this.#memberName(m)}
                                            ${this.#memberName(m) !== m ? html`<span class="member-jid">${m}</span>` : nothing}
                                        </h4>
                                        <button
                                            class="tool verify"
                                            title=${t('Verify keys with a QR code')}
                                            @click=${() => this.store.ui.open('verify-keys', { acc: this.acc, jid: m })}
                                        >
                                            ${icon('qrScan', 18)}<span class="sr-only">${t('Verify keys with a QR code')}</span>
                                        </button>
                                    </div>
                                    <aim-trust-list class="theirs" .store=${this.store} .acc=${this.acc} .jid=${m}></aim-trust-list>
                                </div>`,
                            )
                          : html`<p class="caption no-members">${t('No other members are known yet.')}</p>`}
                  </section>`
                : nothing}

            <section class="card ours">
                <h3>${t('Your devices')}</h3>
                <aim-trust-list
                    class="ours"
                    .store=${this.store}
                    .acc=${this.acc}
                    .jid=${this.acc}
                    own
                    .ownControls=${false}
                    removable
                ></aim-trust-list>
            </section>

            ${this.#roomSwitch(st, name)}
        </aim-sheet>`;
    }

    /**
     * The room's switch, last as in a 1:1: "Disable encryption" asks first,
     * "Enable encryption" does not, and a room that cannot use OMEMO shows
     * the switch disabled with what it is missing.
     */
    #roomSwitch(st: OmemoRoomState, name: string) {
        if (!st.known) return nothing;
        if (st.enabled) {
            return html`<section class="card toggle">
                <button type="button" class="btn btn--danger switch disable" @click=${() => void this.#disableRoom(name)}>
                    ${t('Disable encryption')}
                </button>
            </section>`;
        }
        return html`<section class="card toggle">
            <button
                type="button"
                class="btn switch enable"
                ?disabled=${!st.eligible}
                @click=${() => omemoRooms(this.store).setEnabled(this.acc, this.jid, true)}
            >
                ${t('Enable encryption')}
            </button>
            ${st.eligible
                ? nothing
                : html`<p class="cannot">${t("Encryption can't be turned on in this room: it needs to be members-only and non-anonymous, which only its owner can change.")}</p>`}
        </section>`;
    }

    async #disableRoom(name: string) {
        const ok = await this.store.ui.confirm({
            title: t('Disable encryption?'),
            text: t(
                'Messages in {name} will be sent without end-to-end encryption, readable by the servers they pass through. You can turn encryption back on here at any time.',
                { name },
            ),
            confirm: t('Disable encryption'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        omemoRooms(this.store).setEnabled(this.acc, this.jid, false);
    }

    /**
     * The switch, last in the window after both key lists (the user,
     * 2026-10-02): "Disable encryption", "Enable encryption", or the note
     * that it cannot be turned on yet; its own card, nothing while the
     * state is unknown or OMEMO is unavailable.
     */
    #switch(st: OmemoChatState, name: string) {
        if (!st.known || st.reason === 'unavailable') return nothing;
        let control;
        if (st.enabled) {
            control = html`<button type="button" class="btn btn--danger switch disable" @click=${() => void this.#disable(name)}>
                ${t('Disable encryption')}
            </button>`;
        } else if (!canEnable(st)) {
            control = html`<p class="cannot">
                ${t("Encryption can't be turned on yet: {name} has no device with OMEMO keys. It can be once they set up an app that supports OMEMO.", { name })}
            </p>`;
        } else {
            control = html`<button type="button" class="btn switch enable" @click=${() => this.#enable()}>${t('Enable encryption')}</button>`;
        }
        return html`<section class="card toggle">${control}</section>`;
    }

    async #disable(name: string) {
        const ok = await this.store.ui.confirm({
            title: t('Disable encryption?'),
            text: t(
                'Messages to {name} will be sent without end-to-end encryption, readable by the servers they pass through. You can turn encryption back on here at any time.',
                { name },
            ),
            confirm: t('Disable encryption'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        omemoChats(this.store).setEnabled(this.acc, this.jid, false);
    }

    #enable() {
        omemoChats(this.store).setEnabled(this.acc, this.jid, true);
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

/** Open the window on a 1:1 chat. */
export function openEncryptionInfo(store: Store, acc: string, jid: string): void {
    store.ui.open('encryption-info', { acc, jid });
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
