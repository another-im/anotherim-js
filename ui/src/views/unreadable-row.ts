import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { Message, UnreadableRun } from '../protocol/model.js';
import { unreadableRun } from '../protocol/model.js';
import { t, tn } from '../i18n/index.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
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
 * opens `unreadable-info`, which says why and what helps.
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
                font-size: var(--font-size-tiny);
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

            .failed {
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
        </button>`;
    }

    #explain(run: UnreadableRun) {
        this.store?.ui.open('unreadable-info', {
            acc: this.acc,
            chat: this.chat,
            room: this.room,
            count: run.count,
            crypto: run.crypto,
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

    override render() {
        return html`<aim-sheet heading=${t('Messages this device cannot read')}>
            <p class="why">
                ${t(
                    "These messages are end-to-end encrypted, but not for this device. Usually they were sent before this device was added to your account, or the sender's app does not trust this device yet.",
                )}
            </p>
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
                <li>${t('Verify this device from another device of yours, so your own messages are encrypted for it.')}</li>
                <li>${t('Ask the contact to trust this device in their app.')}</li>
                <li>${t('Messages sent before this device was added stay unreadable here; read them on a device that had them.')}</li>
            </ul>
            <button slot="actions" type="button" class="btn btn--quiet own-keys" @click=${() => this.#open('my-omemo-keys', { acc: this.acc })}>
                ${t('My OMEMO keys')}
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
        if (this.room) this.#open('encryption-info', { acc: this.acc, jid: this.chat.replace(/\?join$/, ''), room: true });
        else this.#open('encryption-info', { acc: this.acc, jid: this.chat });
    }
}

registerSheet(
    'unreadable-info',
    (props, { store }) => html`<aim-unreadable-info
        .store=${store}
        .acc=${String(props.acc ?? store.state.activeAccount)}
        .chat=${String(props.chat ?? '')}
        ?room=${props.room === true}
        .count=${Number(props.count ?? 0)}
        .crypto=${Number(props.crypto ?? 0)}
    ></aim-unreadable-info>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-unreadable-row': AimUnreadableRow;
        'aim-unreadable-info': AimUnreadableInfo;
    }
}
