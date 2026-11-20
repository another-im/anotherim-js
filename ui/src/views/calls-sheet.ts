import { keyOf } from '../protocol/message-key.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { messageCall, sameChat, type CallLog, type ChatEntry, type Message } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { Call } from '../state/calls.js';
import { isPm, pmNick, pmRoomName } from '../state/muc-pm.js';
import { t } from '../i18n/index.js';
import { registerDialog } from './sheets/registry.js';
import { callSpan, clock, dayLabel, shortJid } from './format.js';
import { callTitle, callTone } from './call-log-row.js';
import { chatRowStyles } from './chat-row-styles.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import './avatar.js';
import { hinted, NO_HINT, strangerHint } from '../state/stranger-name.js';
import { addressStyles, addressTag, strangerGlyph } from './address-tag.js';
import './sheet.js';

/** One page of the log; "Load more" asks for the next one from the oldest row shown. */
export const CALLS_PAGE = 100;

/** A logged call as `calls history` hands it over: a message row, with the chat it sits in. */
export type CallRow = Message & { chat_jid?: string; jid?: string };

/** The chat a history row belongs to. */
export function callChat(m: CallRow): string {
    return m.chat_jid ?? m.jid ?? '';
}

/**
 * "Calls", from the account menu: the account's call log, newest first,
 * libtacky's `calls history` (the user, 2026-10-22: "how hard it will be to
 * add 'Calls' menu entry?"). Telegram's calls list:
 *
 *   a day heading over each day's calls (Today, Yesterday, the weekday and
 *   date), as the chat's feed has them;
 *   one row per call -- the contact's picture and name as the chat list
 *   draws them, the time at the right end of the first line; under the
 *   name the arrow (up and out for ours, down and in for theirs, green
 *   when the call happened and red when it did not) and what the call was
 *   in the call bubble's words (Outgoing call, Missed video call, ...),
 *   with how long it lasted when it connected;
 *   at the right the telephone, or the camera for a video call, which rings
 *   the contact back the same way -- only where the chat list says they can
 *   take a call (`callable`), never for a room;
 *   a tap on the row opens that chat.
 *
 * It reads the log again when a call ends while it is open (`calls
 * <Ended>`/`<Failed>`, and the `message <New>` that logs the call), and pages
 * back with Load more when a page came back full.
 */
@customElement('aim-calls-sheet')
export class AimCallsSheet extends LitElement {
    static override styles = [
        sharedStyles,
        chatRowStyles,
        addressStyles,
        css`
            :host {
                display: contents;
            }

            ul {
                margin: 0;
                padding: 0 0 8px;
                list-style: none;
            }

            .day {
                padding: 12px var(--list-gutter) 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            .call {
                display: flex;
                align-items: center;
                padding-right: calc(var(--list-gutter) - 4px);
            }

            .call button.row {
                flex: 1;
                min-width: 0;
                padding-right: 4px;
            }

            .call:hover {
                background: var(--menu-hover);
            }

            .call button.row:hover {
                background: none;
            }

            /* A call that did not happen names its contact in red, as Telegram's list does. */
            .call--bad .name {
                color: var(--negative);
            }

            .when {
                flex: none;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .what {
                display: flex;
                align-items: center;
                gap: 4px;
                min-width: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
            }

            .what .title-text {
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .length::before {
                content: '·';
                margin-right: 4px;
            }

            .arrow {
                display: inline-flex;
                flex: none;
            }

            .arrow--ok {
                color: var(--positive);
            }

            .arrow--bad {
                color: var(--negative);
            }

            .back {
                flex: none;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 40px;
                height: 40px;
                border-radius: 50%;
                color: var(--accent);
            }

            .back:hover:not(:disabled) {
                background: var(--menu-hover);
            }

            .back:disabled {
                opacity: 0.5;
                cursor: default;
            }

            .empty {
                margin: 0;
                padding: 32px var(--list-gutter);
                color: var(--text-dim);
                text-align: center;
            }

            .more {
                display: flex;
                justify-content: center;
                padding: 4px 0 12px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';
    /** Beside the chat rather than over it (`ctx.mode` 'attached'): its sheet is drawn inline. */
    @property({ type: Boolean, reflect: true }) inline = false;

    @state() private rows: CallRow[] = [];

    /** False until the first page came back: no "No calls yet." over a log still being read. */
    @state() private loaded = false;

    /** The last page came back full: there may be more further back. */
    @state() private more = false;

    @state() private loading = false;

    @state() private chats: ChatEntry[] = [];

    @state() private calls: Record<string, Call> = {};

    #off: Array<() => void> = [];
    #reading = false;
    #again = false;

    override connectedCallback() {
        super.connectedCallback();
        this.chats = this.store.state.chats;
        this.calls = this.store.state.calls;
        const mine = (args: Record<string, unknown>) => !args.acc || String(args.acc) === this.acc;
        this.#off = [
            this.store.subscribe((s) => {
                this.chats = s.chats;
                this.calls = s.calls;
            }),
            this.store.backend.on('calls', null, (args, _m, name) => {
                if (mine(args) && /^<?(Ended|Failed)>?$/.test(name)) void this.#read();
            }),
            this.store.backend.on('message', null, (args, _m, name) => {
                if (!/^<?New>?$/.test(name) || !mine(args)) return;
                const m = args.message as unknown as Message | undefined;
                if (m?.content?.type === 'call') void this.#read();
            }),
        ];
        void this.#read();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    /** Read the log again from the top, as many rows as are shown (a page at least); once more if a call ended meanwhile. */
    async #read(): Promise<void> {
        if (this.#reading) {
            this.#again = true;
            return;
        }
        this.#reading = true;
        do {
            this.#again = false;
            const limit = Math.max(CALLS_PAGE, this.rows.length);
            try {
                const rows = await this.store.api.wire.calls.history<CallRow[]>({ acc: this.acc, limit });
                this.rows = Array.isArray(rows) ? rows : [];
                this.more = this.rows.length >= limit;
            } catch {
                // The log is in the account's store, which may be shut; keep what is shown.
            }
        } while (this.#again);
        this.#reading = false;
        this.loaded = true;
    }

    async #loadMore(): Promise<void> {
        const last = this.rows.at(-1);
        if (!last || this.loading) return;
        this.loading = true;
        try {
            const page = await this.store.api.wire.calls.history<CallRow[]>({ acc: this.acc, before: last.timestamp, limit: CALLS_PAGE });
            const rows = Array.isArray(page) ? page : [];
            const seen = new Set(this.rows.map(key));
            this.rows = [...this.rows, ...rows.filter((r) => !seen.has(key(r)))];
            this.more = rows.length >= CALLS_PAGE;
        } catch {
            this.more = false;
        }
        this.loading = false;
    }

    override render() {
        return html`<aim-sheet data-sheet="calls" ?inline=${this.inline} ?take-focus=${this.inline} heading=${t('Calls')} style="--pad: 0">${this.#body()}</aim-sheet>`;
    }

    #body() {
        if (!this.loaded) return html`<p class="empty">${t('Loading…')}</p>`;
        const rows = this.rows.filter((m) => messageCall(m));
        if (!rows.length) return html`<p class="empty">${t('No calls yet.')}</p>`;
        let day = '';
        const items = [];
        for (const m of rows) {
            const label = dayLabel(m.timestamp);
            if (label !== day) {
                day = label;
                items.push(html`<li class="day">${label}</li>`);
            }
            items.push(this.#row(m, messageCall(m)!));
        }
        return html`<ul>
                ${items}
            </ul>
            ${this.more
                ? html`<div class="more">
                      <button class="btn btn--quiet load-more" ?disabled=${this.loading} @click=${() => void this.#loadMore()}>
                          ${this.loading ? t('Loading…') : t('Load more')}
                      </button>
                  </div>`
                : nothing}`;
    }

    #row(m: CallRow, call: CallLog) {
        const jid = callChat(m);
        const chat = this.chats.find((c) => sameChat(c, this.acc, jid));
        const room = !!chat?.groupchat;
        const pm = !!chat && isPm(chat);
        const name = pm ? `${pmNick(chat)} · ${pmRoomName(chat)}` : chat?.name || shortJid(jid);
        const tone = callTone(call);
        // A stranger's chosen name with their address beside it, as the chat list has it.
        const hint = chat && !pm ? strangerHint(this.store, this.acc, chat) : NO_HINT;
        const length = call.state === 'ended' ? callSpan(call.duration_ms) : '';
        const own = call.direction === 'out';
        // The call-log bubble's rule: a contact who can be rung (one who appears offline after a confirm), never a room.
        const back = !!chat && !room && !pm && this.store.peerReach(this.acc, jid) !== 'no';
        const kind = call.video ? t('Video call') : t('Audio call');
        return html`<li class="call call--${tone}" data-jid=${jid} data-ts=${m.timestamp}>
            <button class="row" @click=${() => this.#open(jid)}>
                <aim-avatar .acc=${this.acc} .jid=${jid} .nick=${pm ? pmNick(chat) : ''} .name=${pm ? pmNick(chat) : name} ?room=${room}></aim-avatar>
                <span class="who">
                    <span class="line">
                        <span class="title">${strangerGlyph(hint)}<span class="name ${hinted(hint) ? 'name--stranger' : ''}">${name}</span>${addressTag(hint.address)}</span>
                        <span class="when">${clock(m.timestamp)}</span>
                    </span>
                    <span class="line">
                        <span class="what" title=${call.reason || nothing}>
                            <span class="arrow arrow--${tone}" aria-hidden="true">${icon(own ? 'callMade' : 'callReceived', 16)}</span>
                            <span class="title-text">${callTitle(call)}</span>
                            ${length ? html`<span class="length">${length}</span>` : nothing}
                        </span>
                    </span>
                </span>
            </button>
            ${back
                ? html`<button class="back" title=${kind} aria-label=${kind} ?disabled=${this.#busy()} @click=${() => this.#callBack(jid, call.video)}>
                      ${icon(call.video ? 'videoCam' : 'call', 22)}
                  </button>`
                : nothing}
        </li>`;
    }

    /** A call is up: a second one would be refused, as the chat's call bubble has it. */
    #busy(): boolean {
        return Object.values(this.calls).some((c) => c.state !== 'ended' && c.state !== 'failed');
    }

    #open(jid: string) {
        void this.store.openChat(jid, this.acc || undefined);
        this.#done();
    }

    /** Ring them back as the call bubble does; the call's own screen takes over. */
    #callBack(jid: string, video: boolean) {
        if (this.acc && this.acc !== this.store.state.activeAccount) this.store.selectAccount(this.acc);
        this.store.startCall(jid, video);
        this.#done();
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }

    /** A pick made: the sheet over the window goes; the column beside the chat stays, the log at hand. */
    #done() {
        if (!this.inline) this.#close();
    }
}

function key(m: CallRow): string {
    return `${callChat(m)}/${keyOf(m)}`;
}

registerDialog('calls', { surfaces: ['modal', 'attached'], width: '480px', height: '80%' }, (props, { store, mode }) => html`<aim-calls-sheet ?inline=${mode === 'attached'} .store=${store} .acc=${String(props.acc ?? store.state.activeAccount)}></aim-calls-sheet>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-calls-sheet': AimCallsSheet;
    }
}
