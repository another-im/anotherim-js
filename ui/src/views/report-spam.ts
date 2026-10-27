import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tc, tn } from '../i18n/index.js';
import { isNotice, type ChatEntry, type Message } from '../protocol/model.js';
import { blocking } from '../state/blocking.js';
import { isMtproto } from '../state/mtproto.js';
import { isPm } from '../state/muc-pm.js';
import { reason } from '../state/reason.js';
import { subscriptionRequests } from '../state/requests.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { card, choiceRow, fieldRow, settingsStyles, toggleRow } from './settings-rows.js';
import { sharedStyles } from './shared-styles.js';
import './sheet.js';

/*
 * "Report spam…" (XEP-0377 Spam Reporting, libtacky's `blocking report`;
 * app 0.7.9): from a contact request's bar, a chat's menus, contact info's
 * More and a message's menu. One sheet asks why (spam or abuse), lets the
 * user say more to the server's admins, keeps them blocked (on; the report
 * itself is a block, so off unblocks once it is sent), and asks before
 * the report goes anywhere past our own server (both off). From a message,
 * the message goes with it (its stanza id); from a request, the request is
 * declined once the report is in.
 */

export interface ReportProps {
    acc: string;
    jid: string;
    name?: string;
    /** The reported messages' stanza ids. */
    ids?: string[];
    /** Opened from a contact request: decline it once reported. */
    request?: boolean;
}

/** Whom a report is about: a contact or a stranger, never a room or one of its occupants. */
function reportable(chat: ChatEntry): boolean {
    return !chat.groupchat && !isPm(chat) && !isMtproto(chat);
}

/** Open the sheet. */
export function openReport(store: Store, p: ReportProps): void {
    store.ui.open('report-spam', { ...p });
}

function entry(acc: string, jid: string, name: string, store: Store, ids: string[] = []): MenuItem | false {
    if (!blocking(store).supported(acc)) return false;
    return {
        label: t('Report spam…'),
        icon: 'triangleAlert',
        danger: true,
        run: () => openReport(store, { acc, jid, name, ...(ids.length ? { ids } : {}) }),
    };
}

// Beside Block… (quiet-actions.ts, 350).
contribute('chat-row', 351, ({ acc, chat }, store) => [reportable(chat) && entry(acc, chat.jid, chat.name || chat.jid, store)]);
contribute('chat-header', 351, ({ acc, chat }, store) => [reportable(chat) && entry(acc, chat.jid, chat.name || chat.jid, store)]);
contribute('contact-info', 106, ({ acc, jid, kind, chat }, store) => [
    (kind === 'contact' || kind === 'stranger') && entry(acc, jid, chat?.name || jid, store),
]);

/** A message of theirs, by the id the server stamped it with (XEP-0359), for its admins to find. */
function messageIds(m: Message): string[] {
    return m.server_id ? [m.server_id] : [];
}

contribute('message', 910, ({ acc, chat, message: m }, store) => [
    // Only something the contact sent us: a call row or a notice we wrote ourselves carries nothing to report.
    reportable(chat) && !m.is_outgoing && !m.retracted && m.content?.type !== 'call' && !isNotice(m) && entry(acc, chat.jid, chat.name || chat.jid, store, messageIds(m)),
]);

@customElement('aim-report-sheet')
export class AimReportSheet extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 480px;
                --sheet-body: var(--background);
            }

            textarea {
                width: 100%;
                min-width: 0;
                min-height: 72px;
                padding: 8px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font: inherit;
                resize: vertical;
                box-sizing: border-box;
            }

            textarea:focus-visible {
                border-color: var(--accent);
                outline: none;
            }
        `,
    ];

    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    @property() jid = '';
    @property() name = '';
    @property({ attribute: false }) ids: string[] = [];
    @property({ type: Boolean }) request = false;

    @state() private why: 'spam' | 'abuse' = 'spam';
    @state() private words = '';
    @state() private block = true;
    @state() private origin = false;
    @state() private third = false;
    @state() private busy = false;
    @state() private error = '';

    override render() {
        const name = this.name || this.jid;
        const domain = this.jid.split('@').pop()?.split('/')[0] ?? '';
        return html`<aim-sheet heading=${t('Report {name}', { name })}>
            <div class="settings">
                ${card(
                    {
                        title: t('Report'),
                        cls: 'report',
                        bare: true,
                        desc: this.ids.length
                            ? tn('The report goes to your server’s admins with {n} message.', 'The report goes to your server’s admins with {n} messages.', this.ids.length)
                            : t('The report goes to your server’s admins. {name} is not told.', { name }),
                    },
                    [
                        choiceRow<'spam' | 'abuse'>({
                            title: t('Why'),
                            name: 'report-reason',
                            options: [
                                { label: tc('report reason', 'Spam'), value: 'spam' },
                                { label: tc('report reason', 'Abuse'), value: 'abuse' },
                            ],
                            value: this.why,
                            onPick: (v) => (this.why = v),
                        }),
                        fieldRow({
                            label: t('Anything else the admins should know (optional)'),
                            htmlFor: 'report-text',
                            cls: 'report-text',
                            control: html`<textarea
                                id="report-text"
                                maxlength="1000"
                                .value=${this.words}
                                @input=${(e: Event) => (this.words = (e.target as HTMLTextAreaElement).value)}
                            ></textarea>`,
                        }),
                        toggleRow({
                            title: t('Block {name}', { name }),
                            subtitle: t('They will not be able to message or call you, and will not be told.'),
                            checked: this.block,
                            cls: 'report-block',
                            onChange: (on) => (this.block = on),
                        }),
                    ],
                )}
                ${card({ title: t('Passing it on'), cls: 'report-share', desc: t('Off: the report stays with your server.') }, [
                    toggleRow({
                        title: t('Let my server tell {domain}', { domain }),
                        subtitle: t('The admins of the server they use get the report too.'),
                        checked: this.origin,
                        cls: 'report-origin',
                        onChange: (on) => (this.origin = on),
                    }),
                    toggleRow({
                        title: t('Let my server share it with block lists'),
                        subtitle: t('Services that warn other servers about spammers get the report.'),
                        checked: this.third,
                        cls: 'report-third-party',
                        onChange: (on) => (this.third = on),
                    }),
                ])}
                ${this.error ? html`<p class="row note error" role="alert">${this.error}</p>` : nothing}
            </div>
            <button slot="actions" class="btn btn--quiet cancel" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" class="btn btn--danger send-report" ?disabled=${this.busy} @click=${this.#send}>${t('Report')}</button>
        </aim-sheet>`;
    }

    #close = () => this.store?.ui.closeKind('report-spam');

    #send = async () => {
        const store = this.store;
        if (!store || this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            await blocking(store).report(this.acc, this.jid, {
                reason: this.why,
                text: this.words,
                ids: this.ids,
                reportOrigin: this.origin,
                thirdParty: this.third,
                block: this.block,
            });
        } catch (err) {
            this.busy = false;
            this.error = t('Could not send the report: {reason}', { reason: reason(err) });
            return;
        }
        if (this.request) subscriptionRequests(store).decline(this.acc, this.jid);
        this.busy = false;
        this.#close();
        store.ui.toast(this.block ? t('Reported and blocked') : t('Reported'), 3500);
    };
}

registerSheet('report-spam', (props, { store }) => {
    const ids = Array.isArray(props.ids) ? props.ids.map(String) : [];
    return html`<aim-report-sheet
        .store=${store}
        .acc=${String(props.acc ?? store.state.activeAccount)}
        .jid=${String(props.jid ?? '')}
        .name=${String(props.name ?? '')}
        .ids=${ids}
        ?request=${props.request === true}
    ></aim-report-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-report-sheet': AimReportSheet;
    }
}
