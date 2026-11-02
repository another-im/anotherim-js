import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { Message } from '../protocol/model.js';
import { messageAttachments, messageBody, sameChat, stickerWord } from '../protocol/model.js';
import { schedule } from '../state/schedule.js';
import { drafts } from '../state/drafts.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { bubbleStyles } from './bubble-styles.js';
import { icon, KIND_ICON } from './icon.js';
import { asDate, laterDay, laterLabel, shortJid } from './format.js';
import { silentMark } from './message-row.js';
import { LONG_PRESS_MS } from './composer.js';
import { holdUntilLift } from './hold-until-lift.js';
import './sheet.js';
import './schedule-sheet.js';

/**
 * A chat's scheduled messages (the "N scheduled" chip over the composer):
 * our bubbles as they will go, by their time, under a heading per day,
 * each saying when it is sent -- a bell-off by it when it goes quietly --
 * and a failed one its error in red. A tap, a long press or a right click
 * on one: Send now, Edit (back into the composer, saved with `schedule
 * edit`; words only), Change time, Delete. A Telegram contact's look the
 * same, ones scheduled in Telegram's own apps among them: libtacky lists
 * whichever scheduler holds them.
 */
@customElement('aim-scheduled-view')
export class AimScheduledView extends LitElement {
    static override styles = [
        sharedStyles,
        bubbleStyles,
        css`
            :host {
                display: contents;
                padding: 0;
            }

            aim-sheet {
                --sheet-body: var(--chat-background);
            }

            .day {
                margin: 14px 0 6px;
                text-align: center;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .day:first-child {
                margin-top: 2px;
            }

            .item {
                display: block;
                width: 100%;
                margin: 0 0 6px;
                padding: 0;
                border: 0;
                background: none;
                color: inherit;
                font: inherit;
                text-align: start;
                cursor: pointer;
                -webkit-touch-callout: none;
                user-select: none;
            }

            .item .bubble {
                max-width: 86%;
            }

            /* The words as typed, their line breaks kept (only theirs: the
               template's own white space between the elements stays out). */
            .item .body {
                white-space: pre-wrap;
            }

            .item:focus-visible .bubble {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            .file {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .meta .silent {
                display: inline-flex;
            }

            .sends {
                display: inline-flex;
                align-items: center;
                gap: 3px;
            }

            .error {
                margin: 4px 0 0;
                font-size: var(--font-size-small);
                color: var(--negative);
            }

            .row--own .bubble--failed {
                outline: 1.5px solid var(--negative);
            }

            .empty {
                padding: 24px 8px;
                text-align: center;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    /** Beside the chat rather than over it (`ctx.mode` 'attached'): its sheet is drawn inline. */
    @property({ type: Boolean, reflect: true }) inline = false;

    @state() private rev = 0;

    #off: (() => void) | null = null;
    #hold: ReturnType<typeof setTimeout> | undefined;
    #held = false;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = schedule(this.store).subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
        clearTimeout(this.#hold);
    }

    override render() {
        const list = schedule(this.store).list(this.acc, this.jid);
        const now = Date.now();
        let lastDay = '';
        const rows = list.map((m) => {
            const at = m.scheduled_at || 0;
            const d = asDate(at).toDateString();
            const head = d !== lastDay ? html`<h3 class="day">${laterDay(at, now)}</h3>` : nothing;
            lastDay = d;
            return html`${head}${this.#item(m, now)}`;
        });
        const n = list.length;
        // Beside the chat the heading names the chat whose list it is (audit
        // 2026-11-02 U4-4); the column goes when another chat is opened.
        const heading = this.inline
            ? t('Scheduled messages — {name}', { name: this.#name() })
            : n
              ? tn('{n} scheduled message', '{n} scheduled messages', n, { n })
              : t('Scheduled messages');
        return html`<aim-sheet data-sheet="scheduled-messages" ?inline=${this.inline} ?take-focus=${this.inline} heading=${heading}>
            ${n ? rows : html`<p class="empty">${t('No scheduled messages in this chat.')}</p>`}
        </aim-sheet>`;
    }

    #item(m: Message, now: number) {
        const failed = m.server_status === 'failed';
        const words = what(m);
        const files = messageAttachments(m);
        return html`<button
            type="button"
            class="item ${failed ? 'failed' : ''}"
            data-ts=${String(m.timestamp)}
            aria-label=${t('Scheduled message: {text}', { text: words || files[0]?.name || '' })}
            @click=${(e: MouseEvent) => this.#onClick(e, m)}
            @contextmenu=${(e: MouseEvent) => this.#onContext(e, m)}
            @pointerdown=${(e: PointerEvent) => this.#onDown(e, m)}
            @pointerup=${this.#cancelHold}
            @pointerleave=${this.#cancelHold}
            @pointercancel=${this.#cancelHold}
        >
            <div class="row row--own">
                <div class="bubble ${failed ? 'bubble--failed' : ''}">
                    ${files.map((a) => html`<div class="file">${icon(KIND_ICON[a.type === 'image' ? 'image' : a.type === 'video' ? 'video' : 'file'], 16)}<span>${a.name}</span></div>`)}
                    ${words ? html`<div class="body">${words}</div>` : nothing}
                    <div class="meta">
                        ${m.silent ? silentMark() : nothing}
                        <span class="sends">${icon('schedule', 12)}${t('Sends {when}', { when: laterLabel(m.scheduled_at || 0, now) })}</span>
                    </div>
                    ${failed ? html`<p class="error" role="note">${m.error ? t('Not scheduled: {error}', { error: m.error }) : t('Not scheduled')}</p>` : nothing}
                    ${m.server_status === 'uploading' ? html`<p class="meta">${t('Uploading…')}</p>` : nothing}
                </div>
            </div>
        </button>`;
    }

    #name(): string {
        const s = this.store.state;
        const entry = s.chats.find((c) => sameChat(c, this.acc, this.jid));
        return entry?.name || s.roster.find((r) => r.jid === this.jid)?.name || shortJid(this.jid);
    }

    #onDown(e: PointerEvent, m: Message) {
        this.#held = false;
        clearTimeout(this.#hold);
        if (e.button !== 0) return;
        const { clientX: x, clientY: y } = e;
        const finger = e.pointerType !== 'mouse';
        const held = e.currentTarget as HTMLElement;
        this.#hold = setTimeout(() => {
            this.#held = true;
            this.#menu(m, x, y);
            // A finger is still down on the menu now: what the engine makes
            // of the same touch must not close it or pick from it (audit
            // 2026-11-02 U4-3, as message-row and overlays do).
            if (finger) holdUntilLift(held);
        }, LONG_PRESS_MS);
    }

    #cancelHold = () => {
        clearTimeout(this.#hold);
        this.#hold = undefined;
    };

    #onClick(e: MouseEvent, m: Message) {
        if (this.#held) {
            this.#held = false;
            return;
        }
        let { clientX: x, clientY: y } = e;
        if (!x && !y) {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            x = r.left + r.width / 2;
            y = r.top + r.height / 2;
        }
        this.#menu(m, x, y);
    }

    #onContext(e: MouseEvent, m: Message) {
        e.preventDefault();
        this.#cancelHold();
        if (this.#held) return;
        this.#menu(m, e.clientX, e.clientY);
    }

    #menu(m: Message, x: number, y: number) {
        const store = this.store;
        const { acc, jid } = this;
        const s = schedule(store);
        // Only words can be edited: a file, a sticker or a place is sent as it is.
        const editable = !messageAttachments(m).length && !m.sticker && m.content?.type === 'text';
        store.ui.menu({
            x,
            y,
            title: laterLabel(m.scheduled_at || 0),
            items: [
                { label: t('Send now'), icon: 'send', run: () => void s.sendNow(acc, jid, m.timestamp) },
                editable && {
                    label: t('Edit'),
                    icon: 'edit',
                    run: () => {
                        drafts(store).editScheduled(acc, jid, m);
                        // Over the window the list goes; beside the chat it stays while the composer edits.
                        if (!this.inline) this.#close();
                    },
                },
                {
                    label: t('Change time'),
                    icon: 'schedule',
                    run: () =>
                        store.ui.open('schedule-message', {
                            mode: 'change',
                            at: m.scheduled_at || 0,
                            maxAt: s.support(acc, jid)?.max_at ?? 0,
                            pick: (at: number) => void s.reschedule(acc, jid, m.timestamp, at),
                        }),
                },
                {
                    label: t('Delete'),
                    icon: 'trash',
                    danger: true,
                    separator: true,
                    run: async () => {
                        const ok = await store.ui.confirm({
                            title: t('Delete scheduled message?'),
                            text: t('It will not be sent.'),
                            confirm: t('Delete'),
                            danger: true,
                            safeFocus: true,
                        });
                        if (ok) await s.cancel(acc, jid, m.timestamp);
                    },
                },
            ],
        });
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

/** What a scheduled row says: its words, a sticker's emoji, else nothing (its files are drawn). */
function what(m: Message): string {
    if (m.sticker) return stickerWord(m);
    return messageBody(m);
}

registerDialog(
    'scheduled-messages',
    { surfaces: ['modal', 'attached'], width: '520px', chatBound: true },
    (props, { store, mode }) =>
        html`<aim-scheduled-view ?inline=${mode === 'attached'} .store=${store} .acc=${String(props.acc ?? store.state.activeAccount)} .jid=${String(props.jid ?? '')}></aim-scheduled-view>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-scheduled-view': AimScheduledView;
    }
}
