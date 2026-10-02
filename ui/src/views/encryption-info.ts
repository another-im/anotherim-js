import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { omemoChats, type OmemoChatState } from '../state/omemo-chat.js';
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
 * (`<aim-sheet>`'s `close`, which the sheet stack takes). Rooms keep their
 * own page (the room's OMEMO status there); this window is for 1:1 chats.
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
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    @state() private rev = 0;

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#off = [
            omemoChats(this.store).subscribe(bump),
            this.store.subscribe(bump),
        ];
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
        const entry = s.chats.find((c) => c.jid === this.jid);
        const item = s.roster.find((r) => r.jid === this.jid);
        return entry?.name || item?.name || shortJid(this.jid);
    }

    override render() {
        void this.rev;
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
    return html`<aim-encryption-info .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-encryption-info>`;
});

/** Open the window on a 1:1 chat. */
export function openEncryptionInfo(store: Store, acc: string, jid: string): void {
    store.ui.open('encryption-info', { acc, jid });
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-encryption-info': AimEncryptionInfo;
    }
}
