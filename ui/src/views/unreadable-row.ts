import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { Message, UnreadableRun } from '../protocol/model.js';
import { unreadableRun } from '../protocol/model.js';
import { t, tn } from '../i18n/index.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { openEncryptionInfo } from './encryption-info.js';
import { matrixChats } from '../state/matrix.js';
import { reason } from '../state/reason.js';
import './sheet.js';

/**
 * A day's run of OMEMO messages this device could not read, as one line in
 * the history (libtacky's run row: `unreadable: run`, content `unreadable`).
 *
 * A catch-up, a page back or a room's history used to bring each such
 * message as its own "[OMEMO] Message not encrypted for this device" bubble,
 * hundreds of them; libtacky now counts them into one row per chat and day,
 * and this draws it as a pill like the day heading's, muted and with a lock,
 * so it reads as a fact about the chat rather than something said. A tap
 * opens `unreadable-info`, which says why and what helps. Its suffixes say
 * how many would not decrypt and how many came from members a room that
 * hides their real JIDs did not name (`unknown_sender`), where OMEMO cannot
 * work at all.
 */
@customElement('aim-unreadable-row')
export class AimUnreadableRow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                justify-content: center;
                padding: 4px var(--gutter);
            }

            .pill {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                max-width: 100%;
                padding: 3px 12px;
                border: var(--hairline-width, 1px) dashed var(--hairline);
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-system);
                text-align: center;
                cursor: pointer;
                /* As the day heading: no blur, a hairline under it. */
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
            }

            .pill:hover,
            .pill:focus-visible {
                color: var(--text-primary);
            }

            .pill .icon {
                flex: none;
                opacity: 0.8;
            }

            .failed,
            .unknown {
                opacity: 0.85;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;
    @property({ attribute: false }) store: Store | null = null;
    @property() acc = '';
    /** The chat the row sits in, for the explanation's Encryption information. */
    @property() chat = '';
    @property({ type: Boolean }) room = false;

    override render() {
        const run = this.message ? unreadableRun(this.message) : null;
        if (!run) return nothing;
        return html`<button class="pill" type="button" @click=${() => this.#explain(run)}>
            ${icon('lock', 14)}
            <span class="what">${unreadableText(run)}</span>
            ${run.crypto > 0 ? html`<span class="failed">${unreadableFailedText(run)}</span>` : nothing}
            ${run.unknownSender > 0 ? html`<span class="unknown">${unreadableUnknownText(run)}</span>` : nothing}
        </button>`;
    }

    #explain(run: UnreadableRun) {
        this.store?.ui.open('unreadable-info', {
            acc: this.acc,
            chat: this.chat,
            room: this.room,
            count: run.count,
            crypto: run.crypto,
            unknown_sender: run.unknownSender,
        });
    }
}

/** The pill's line: how many messages this device cannot read. */
export function unreadableText(run: UnreadableRun): string {
    return tn("{n} encrypted message can't be read on this device", "{n} encrypted messages can't be read on this device", run.count);
}

/** The pill's suffix when some of them were for this device but would not open. */
export function unreadableFailedText(run: UnreadableRun): string {
    return tn('({n} could not be decrypted)', '({n} could not be decrypted)', run.crypto);
}

/** The pill's suffix when some came from members a room that hides their real JIDs did not name. */
export function unreadableUnknownText(run: UnreadableRun): string {
    return tn("({n} from a member the room doesn't name)", "({n} from members the room doesn't name)", run.unknownSender);
}

/**
 * A Matrix message this device cannot read yet (`unreadable: matrix_key`,
 * matrix-e2ee-design.md §3.3, the UTD handling): libtacky stored it as a
 * placeholder with its ciphertext and asked our other devices for the room
 * key. Drawn as the run's pill is -- muted, dashed, a lock -- with
 * "Waiting for the key…" and, when the sender withheld it, why (the chat's
 * last <DecryptFailed> of reason `withheld`). A tap asks
 * our devices again (`matrix request_keys`). Nothing removes it: when the
 * key comes libtacky decrypts the row in place (<Edited>), and the chat view
 * draws the message where the pill was.
 */
@customElement('aim-matrix-utd-row')
export class AimMatrixUtdRow extends LitElement {
    static override styles = AimUnreadableRow.styles;

    @property({ attribute: false }) message: Message | null = null;
    @property({ attribute: false }) store: Store | null = null;
    @property() acc = '';
    @property() chat = '';
    @property({ type: Boolean }) room = false;

    /** A request is on its way: the pill says so until it is answered. */
    #asking = false;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#follow();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override willUpdate() {
        if (!this.#off) this.#follow();
    }

    /** A withheld key's reason (<DecryptFailed>) redraws the pill. */
    #follow() {
        if (!this.store || this.#off) return;
        this.#off = matrixChats(this.store).subscribe(() => this.requestUpdate());
    }

    override render() {
        const m = this.message;
        if (!m || m.unreadable !== 'matrix_key') return nothing;
        const why = matrixWithheldText(this.store ? matrixChats(this.store).failure(this.acc, this.chat) : null);
        return html`<button
            class="pill matrix-key"
            type="button"
            title=${t('Ask your other devices for the key again')}
            ?disabled=${this.#asking}
            @click=${() => void this.#ask()}
        >
            ${icon('lock', 14)}
            <span class="what">${t('Waiting for the key…')}</span>
            ${why ? html`<span class="failed withheld">${why}</span>` : nothing}
        </button>`;
    }

    async #ask() {
        const store = this.store;
        if (!store || !this.acc || !this.chat || this.#asking) return;
        this.#asking = true;
        this.requestUpdate();
        try {
            await matrixChats(store).requestKeys(this.acc, this.chat);
            store.ui.toast(t('Asked your other devices for the key'), 3000);
        } catch (err) {
            store.ui.toast(t('Could not ask for the key: {reason}', { reason: reason(err) }), 5000);
        } finally {
            this.#asking = false;
            this.requestUpdate();
        }
    }
}

/**
 * Why a Matrix placeholder's key is not here, when that is known: the
 * chat's last <DecryptFailed> of reason `withheld` (the sender's app said
 * why, `m.room_key.withheld`); '' while the key is simply on its way.
 */
export function matrixWithheldText(failure: { reason: string; text: string } | null): string {
    return failure && failure.reason === 'withheld' ? failure.text : '';
}

/** Why the messages cannot be read, and what helps: the pill's sheet. */
@customElement('aim-unreadable-info')
export class AimUnreadableInfo extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            p,
            ul {
                margin: 0 0 10px;
            }

            ul {
                padding-left: 1.2em;
            }

            h3 {
                margin: 12px 0 6px;
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property() acc = '';
    @property() chat = '';
    @property({ type: Boolean }) room = false;
    @property({ type: Number }) count = 0;
    @property({ type: Number }) crypto = 0;
    /** How many of `count` came from members a room that hides their real JIDs did not name. */
    @property({ type: Number }) unknownSender = 0;

    override render() {
        // A run of nothing but unnamed senders is the room's doing: the
        // reasons about this device and its keys would only mislead.
        const unknown = Math.max(0, this.unknownSender);
        const device = unknown === 0 || this.count > unknown;
        return html`<aim-sheet data-sheet="unreadable-info" heading=${t('Messages this device cannot read')}>
            ${device
                ? html`<p class="why">
                      ${t(
                          "These messages are end-to-end encrypted, but not for this device. Usually they were sent before this device was added to your account, or the sender's app does not trust this device yet.",
                      )}
                  </p>`
                : nothing}
            ${unknown > 0
                ? html`<p class="unknown">
                      ${tn(
                          "{n} message came from a member the room doesn't name. This room hides its members' addresses, and OMEMO cannot work there: without the sender's address there are no keys to decrypt with, and nobody can encrypt for the others either.",
                          "{n} messages came from members the room doesn't name. This room hides its members' addresses, and OMEMO cannot work there: without the sender's address there are no keys to decrypt with, and nobody can encrypt for the others either.",
                          unknown,
                      )}
                  </p>`
                : nothing}
            ${this.crypto > 0
                ? html`<p class="crypto">
                      ${tn(
                          '{n} message was encrypted for this device but could not be decrypted. The connection repairs itself, and new messages should read again.',
                          '{n} messages were encrypted for this device but could not be decrypted. The connection repairs itself, and new messages should read again.',
                          this.crypto,
                      )}
                  </p>`
                : nothing}
            <h3>${t('What helps')}</h3>
            <ul>
                ${unknown > 0
                    ? html`<li class="admin">
                          ${t(
                              "Ask the room's admin to make it members-only and non-anonymous, as OMEMO in group chats needs. Messages sent before that stay unreadable.",
                          )}
                      </li>`
                    : nothing}
                ${device
                    ? html`<li>${t('Verify this device from another device of yours, so your own messages are encrypted for it.')}</li>
                          <li>${t('Ask the contact to trust this device in their app.')}</li>
                          <li>${t('Messages sent before this device was added stay unreadable here; read them on a device that had them.')}</li>`
                    : nothing}
            </ul>
            <button slot="actions" type="button" class="btn btn--quiet own-keys" @click=${() => this.#open('encryption-info', { acc: this.acc, jid: this.acc })}>
                ${t('Your devices')}
            </button>
            ${this.chat
                ? html`<button slot="actions" type="button" class="btn encryption-info" @click=${() => this.#openChat()}>
                      ${t('Encryption information')}
                  </button>`
                : nothing}
        </aim-sheet>`;
    }

    #open(kind: string, props: Record<string, unknown>) {
        this.store.ui.closeKind('unreadable-info');
        this.store.ui.open(kind, props);
    }

    #openChat() {
        this.store.ui.closeKind('unreadable-info');
        openEncryptionInfo(this.store, this.acc, this.chat, this.room);
    }
}

registerDialog(
    'unreadable-info',
    { surfaces: ['modal'] },
    (props, { store }) => html`<aim-unreadable-info
        .store=${store}
        .acc=${String(props.acc ?? store.state.activeAccount)}
        .chat=${String(props.chat ?? '')}
        ?room=${props.room === true}
        .count=${Number(props.count ?? 0)}
        .crypto=${Number(props.crypto ?? 0)}
        .unknownSender=${Number(props.unknown_sender ?? 0)}
    ></aim-unreadable-info>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-unreadable-row': AimUnreadableRow;
        'aim-matrix-utd-row': AimMatrixUtdRow;
        'aim-unreadable-info': AimUnreadableInfo;
    }
}
