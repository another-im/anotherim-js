import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { Message, UnreadableRun } from '../protocol/model.js';
import { unreadableRun, unreadableWords } from '../protocol/model.js';
import { t, tn } from '../i18n/index.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { openEncryptionInfo } from './encryption-info.js';
import { matrixChats } from '../state/matrix.js';
import { reason } from '../state/reason.js';
import { historySync } from '../state/history-sync.js';
import './sheet.js';
import { buildProtocols } from '../state/build-protocols.js';

/**
 * A day's run of OMEMO messages this device could not read, as one line in
 * the history (libtacky's run row: `unreadable: run`, content `unreadable`).
 *
 * Rather than a bubble per message (a catch-up can bring hundreds),
 * libtacky counts them into one row per chat and day, and this draws it as
 * a pill like the day heading's, muted and with a lock,
 * so it reads as a fact about the chat rather than something said. A tap
 * opens `unreadable-info`, which says why and what helps. The pill is one
 * short line: how many could not be read, or, when every one of them was
 * keyed for this device and would not open, how many could not be
 * decrypted. The split by reason (would not decrypt, from members a room
 * that hides their real JIDs did not name) is the sheet's to tell.
 *
 * Drawn, it asks the account's other devices for its chat first
 * (`history ask -jid`, state/history-sync.ts): they may have read what this
 * one cannot. Not for a run of nothing but unnamed senders, which no device
 * of ours could read either.
 */
@customElement('aim-unreadable-row')
export class AimUnreadableRow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* A block, not a flex box: a flex item's inline-block is made a block. */
            :host {
                display: block;
                text-align: center;
                padding: 4px var(--gutter);
            }

            /*
             * As wide as its words and centred, as the day heading is; past
             * the row's width the words wrap as one centred paragraph with
             * the lock at its start (an inline box, never flex columns).
             */
            .pill {
                display: inline-block;
                max-width: 100%;
                text-wrap: balance;
                overflow-wrap: anywhere;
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
                display: inline-block;
                vertical-align: -0.2em;
                margin-inline-end: 6px;
                opacity: 0.8;
            }

            .failed {
                margin-inline-start: 6px;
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

    override updated(changed: PropertyValues<this>) {
        if (!changed.has('chat') && !changed.has('acc') && !changed.has('store') && !changed.has('message')) return;
        const run = this.message ? unreadableRun(this.message) : null;
        if (this.store && this.acc && this.chat && run && run.count > run.unknownSender) historySync(this.store).askChat(this.acc, this.chat);
    }

    override render() {
        const run = this.message ? unreadableRun(this.message) : null;
        if (!run) return nothing;
        // The lock and the words side by side, no space between them: the
        // gap is the lock's margin.
        return html`<button class="pill" type="button" @click=${() => this.#explain(run)}>${icon('lock', 14)}<span class="what">${unreadableText(run)}</span></button>`;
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

/**
 * The pill's line: how many messages could not be decrypted when every one
 * of them was keyed for this device and would not open, else how many this
 * device cannot read.
 */
export function unreadableText(run: UnreadableRun): string {
    if (run.count > 0 && run.crypto >= run.count) {
        return tn('{n} message could not be decrypted', '{n} messages could not be decrypted', run.count);
    }
    return tn("{n} encrypted message can't be read on this device", "{n} encrypted messages can't be read on this device", run.count);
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
        // Without Olm, or with it switched off, no key comes: nothing to wait or to ask for.
        if (this.store && buildProtocols(this.store).shut('olm')) return html`<span class="pill matrix-key">${icon('lock', 14)}<span class="what">${unreadableWords()}</span></span>`;
        const why = matrixWithheldText(this.store ? matrixChats(this.store).failure(this.acc, this.chat) : null);
        return html`<button
            class="pill matrix-key"
            type="button"
            title=${t('Ask your other devices for the key again')}
            ?disabled=${this.#asking}
            @click=${() => void this.#ask()}
        >
            ${icon('lock', 14)}<span class="what">${t('Waiting for the key…')}</span>${why ? html`<span class="failed withheld">${why}</span>` : nothing}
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
    if (!failure || failure.reason !== 'withheld') return '';
    // libtacky says it in English, one sentence per m.room_key.withheld
    // code (matrix.tcl WithheldText); <DecryptFailed> carries no code, so
    // the sentence is read back. One it does not know stays as it came.
    const why = /^The key to this message was withheld: (.*)\.$/.exec(failure.text)?.[1];
    switch (why) {
        case "the sender's device has blocked this device":
            return t("The key was withheld: the sender's device has blocked this one.");
        case 'the sender shares keys with verified devices only':
            return t('The key was withheld: the sender shares keys with verified devices only.');
        case 'this device may not have the key':
            return t('The key was withheld: this device may not have it.');
        case 'the key is not available':
            return t('The key was withheld: it is not available.');
        case "the sender's device has no secure channel to this device":
            return t("The key was withheld: the sender's device has no secure channel to this one.");
        case "the sender's device did not share it":
            return t("The key was withheld: the sender's device did not share it.");
        default:
            return failure.text;
    }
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
        const crypto = Math.max(0, this.crypto);
        // Only messages neither from an unnamed sender nor keyed for this
        // device and failed are "not for this device": a run whose every
        // message was keyed for this device and would not open says so
        // alone, as its pill does.
        const device = this.count - unknown - crypto > 0 || (unknown === 0 && crypto === 0);
        const failedOnly = !device && unknown === 0;
        return html`<aim-sheet data-sheet="unreadable-info" heading=${t('Messages this device cannot read')}>
            ${device
                ? html`<p class="why">
                      ${t(
                          "Encrypted, but not for this device: sent before it was added, or the sender doesn't trust it yet.",
                      )}
                  </p>`
                : nothing}
            ${unknown > 0
                ? html`<p class="unknown">
                      ${tn(
                          "{n} message is from a member the room doesn't name, so there is no key to decrypt it with.",
                          "{n} messages are from members the room doesn't name, so there are no keys to decrypt them with.",
                          unknown,
                      )}
                  </p>`
                : nothing}
            ${failedOnly
                ? html`<p class="crypto failed-only">
                      ${t(
                          'Could not be decrypted on this device. New messages should read again.',
                      )}
                  </p>`
                : nothing}
            ${crypto > 0 && !failedOnly
                ? html`<p class="crypto">
                      ${tn(
                          '{n} message could not be decrypted on this device. New messages should read again.',
                          '{n} messages could not be decrypted on this device. New messages should read again.',
                          crypto,
                      )}
                  </p>`
                : nothing}
            ${unknown > 0 || device ? this.#helps(unknown, device) : nothing}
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

    #helps(unknown: number, device: boolean) {
        return html`<h3>${t('What helps')}</h3>
            <ul>
                ${unknown > 0
                    ? html`<li class="admin">
                          ${t(
                              "Ask the room's admin to make it members-only, with addresses shown.",
                          )}
                      </li>`
                    : nothing}
                ${device
                    ? html`<li>${t('Verify this device from another of yours: earlier messages then come from it.')}</li>
                          <li>${t('Ask the contact to trust this device in their app.')}</li>`
                    : nothing}
            </ul>`;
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
