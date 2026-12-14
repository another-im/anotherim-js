import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { ThreadRow } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { roomThreads, threadTitle } from '../state/room-threads.js';
import { threads } from '../state/threads.js';
import { authorOf, authors } from '../state/authors.js';
import { label } from '../state/drafts.js';
import { modules } from '../build-config.js';
import { t } from '../i18n/index.js';
import { contribute } from './menus.js';
import { listStyles } from './list-row.js';
import { badge, badgeStyles } from './badge.js';
import { icon } from './icon.js';
import { stamp } from './format.js';
import { sharedStyles } from './shared-styles.js';

/*
 * A room's threads view (state/room-threads.ts), drawn: the chat header's
 * switch between Threads and the Timeline, and the list of the room's
 * threads -- General first, the active ones newest first, the quiet ones
 * folded under "Other" -- beside the feed on a wide window, in the feed's
 * place on a phone until one is opened (chat-view.ts).
 */

contribute('chat-header', 61, ({ acc, chat }, store) => {
    if (!modules.threads) return [];
    const rt = roomThreads(store);
    if (!rt.offered(acc, chat.jid)) return [];
    const on = rt.active(acc, chat.jid);
    return [
        {
            label: t('Threads view'),
            icon: 'forum',
            checked: on,
            toggle: true,
            run: () => {
                // The older thread pane has no place in a room read as threads.
                if (!on) threads(store).close();
                rt.setMode(acc, chat.jid, on ? 'timeline' : 'threads');
            },
        },
    ];
});

/** The list of a room's threads. */
@customElement('aim-room-threads')
export class AimRoomThreads extends LitElement {
    static override styles = [
        sharedStyles,
        listStyles,
        badgeStyles,
        css`
            :host {
                display: flex;
                flex-direction: column;
                min-height: 0;
                overflow-y: auto;
                background: var(--surface);
                --list-gutter: 12px;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 4px 0;
            }

            button.row {
                padding: 7px var(--list-gutter);
            }

            /* The open one as a MUX room's channel (chat-list.ts room view): tinted, the accent at its edge. */
            button.row:hover {
                background: color-mix(in srgb, var(--text-primary) 6%, var(--surface));
            }

            button.row[aria-pressed='true'],
            button.row[aria-pressed='true']:hover {
                background: color-mix(in srgb, var(--text-primary) 11%, var(--surface));
                box-shadow: inset 3px 0 0 var(--accent);
            }

            :host(:dir(rtl)) button.row[aria-pressed='true'] {
                box-shadow: inset -3px 0 0 var(--accent);
            }

            .glyph {
                flex: none;
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border-radius: var(--radius-control);
                background: var(--menu-hover);
                color: var(--text-dim);
            }

            .preview {
                flex: 1;
                min-width: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .when {
                flex: none;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
            }

            .marks {
                flex: none;
                display: flex;
            }

            li.other-head button {
                display: inline-flex;
                align-items: center;
                gap: 2px;
                margin: 6px var(--list-gutter) 2px;
                padding: 0 4px 2px;
                margin-inline-start: calc(var(--list-gutter) - 4px);
                border-radius: var(--radius-control);
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            li.other-head button:hover,
            li.other-head button:focus-visible {
                color: var(--text-primary);
            }

            li.other-head .chev {
                display: inline-flex;
                transition: transform 120ms;
            }

            li.other-head.folded .chev {
                transform: rotate(-90deg);
            }

            :host(:dir(rtl)) li.other-head.folded .chev {
                transform: rotate(90deg);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property() acc = '';
    @property() jid = '';
    @state() private rev = 0;
    #off?: () => void;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = roomThreads(this.store).subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const rt = roomThreads(this.store);
        const { general, main, other } = rt.shelves(this.acc, this.jid);
        const cur = rt.current(this.acc, this.jid);
        const open = rt.otherOpen(this.acc, this.jid);
        return html`<ul role="list" aria-label=${t('Threads')}>
            ${this.#row(general, cur)} ${main.map((r) => this.#row(r, cur))}
            ${other.length
                ? html`<li class="other-head ${open ? '' : 'folded'}">
                          <button aria-expanded=${open ? 'true' : 'false'} @click=${() => rt.toggleOther(this.acc, this.jid)}>
                              <span class="chev" aria-hidden="true">${icon('keyboardArrowDown', 14)}</span>${t('Other')}
                          </button>
                      </li>
                      ${open ? other.map((r) => this.#row(r, cur)) : nothing}`
                : nothing}
        </ul>`;
    }

    #row(r: ThreadRow, cur: string) {
        const general = r.thread === '';
        const title = general ? t('General') : threadTitle(r, t('Thread'), label);
        const unread = Number(r.unread ?? 0);
        const preview = this.#preview(r);
        // The list row's markup (list-row.ts), its picture a glyph.
        return html`<li class=${general ? 'general' : 'thread'} data-thread=${r.thread}>
            <button
                type="button"
                class="row"
                aria-pressed=${r.thread === cur ? 'true' : 'false'}
                @click=${() => roomThreads(this.store).pick(this.acc, this.jid, r.thread)}
            >
                <span class="glyph" aria-hidden="true">${icon(general ? 'chatBubble' : 'tag', 18)}</span>
                <span class="who">
                    <span class="line">
                        <span class="title"><span class="name">${title}</span></span>
                        ${r.last_ts ? html`<span class="when">${stamp(r.last_ts)}</span>` : nothing}
                    </span>
                    ${preview || unread > 0
                        ? html`<span class="line"><span class="preview">${preview}</span>${unread > 0 ? html`<span class="marks">${badge(unread)}</span>` : nothing}</span>`
                        : nothing}
                </span>
            </button>
        </li>`;
    }

    /** The newest message's first line, after its author. */
    #preview(r: ThreadRow): string {
        const m = r.last;
        if (!m) return '';
        const words = m.retracted ? t('Message retracted') : label(m).split('\n')[0]!;
        const who = m.is_outgoing ? t('You') : authorOf(authors(this.store).names(this.acc, this.jid), m.from_jid ?? '', m.nick);
        return who ? `${who}: ${words}` : words;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-threads': AimRoomThreads;
    }
}
