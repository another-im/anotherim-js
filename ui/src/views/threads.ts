import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { isMailNotice, isNotice, sameChat, type ThreadRow } from '../protocol/model.js';
import { label } from '../state/drafts.js';
import type { Store } from '../state/store.js';
import { threads } from '../state/threads.js';
import { shortJid, stamp } from './format.js';
import { t, tn } from '../i18n/index.js';
import { contribute } from './menus.js';
import { sharedStyles } from './shared-styles.js';
import { registerDialog } from './sheets/registry.js';
import './sheet.js';
import './thread-pane.js';
// The threads view of a room (its list beside the feed, the header's switch).
import './room-threads.js';

/*
 * XEP-0201 threads, the feature module (THREADS.md §4): the message menu's
 * "Reply in thread" / "Open thread", the chat header's "Threads…" and the
 * sheet it opens, listing every thread of the chat, roots known or not.
 * The pane itself is `<aim-thread-pane>`, drawn by the chat view while
 * `threads(store).pane` is set; the footers on root rows come from the same
 * controller. None of it is offered while "Threads" is off: every
 * message is on the timeline then.
 */

// Right under Reply.
contribute('message', 110, ({ message: m, thread }, store) => {
    if (thread || !threads(store).enabled || threads(store).roomView() || m.retracted || m.content?.type === 'call' || isNotice(m) || isMailNotice(m)) return [];
    const n = threads(store).countFor(m);
    return [{ label: n > 0 ? t('Open thread') : t('Reply in thread'), icon: 'forum', run: () => void threads(store).open(m) }];
});

contribute('chat-header', 60, ({ acc, chat }, store) =>
    threads(store).enabled && !threads(store).roomView() ? [{ label: t('Threads'), icon: 'forum', run: () => void store.ui.show('threads', { acc, chat: chat.jid }) }] : [],
);

/** "Threads": the chat's threads, newest activity first -- `ThreadsSheet.qml`. */
@customElement('aim-threads-sheet')
export class AimThreadsSheet extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            li button {
                display: flex;
                align-items: stretch;
                gap: 10px;
                width: 100%;
                padding: 8px 8px;
                border-radius: var(--radius-control);
                text-align: left;
            }

            li button:hover,
            li button:focus-visible {
                background: var(--menu-hover);
            }

            .bar {
                flex: 0 0 3px;
                border-radius: 1.5px;
                background: var(--accent);
            }

            .text {
                flex: 1;
                min-width: 0;
                display: block;
            }

            .root {
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .count {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ attribute: false }) close: () => void = () => {};
    /** Beside the chat rather than over it (`ctx.mode` 'attached'): its sheet is drawn inline. */
    @property({ type: Boolean, reflect: true }) inline = false;
    @state() private rev = 0;
    #off?: () => void;

    override connectedCallback() {
        super.connectedCallback();
        const off = threads(this.store).subscribe(() => this.rev++);
        const hide = threads(this.store).showList();
        this.#off = () => {
            off();
            hide();
        };
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        // The light list has no roots' words: nothing until the whole one is in, not "Thread <id>".
        const list = threads(this.store).whole ? threads(this.store).list : null;
        // Beside the chat the heading names the chat whose threads these
        // are; the column goes when another chat is opened.
        return html`<aim-sheet data-sheet="threads" ?inline=${this.inline} ?take-focus=${this.inline} heading=${this.inline && this.#name() ? t('Threads — {name}', { name: this.#name() }) : t('Threads')}>
            ${!list
                ? nothing
                : list.length
                ? html`<ul>
                      ${list.map(
                          (row) => html`<li>
                              <button @click=${() => this.#pick(row)}>
                                  <span class="bar"></span>
                                  <span class="text">
                                      <span class="root">${row.root ? label(row.root).split('\n')[0] : t('Thread {id}', { id: row.thread })}</span>
                                      <span class="count">${replies(row.count)}${row.last_ts ? ` · ${stamp(row.last_ts)}` : ''}</span>
                                  </span>
                              </button>
                          </li>`,
                      )}
                  </ul>`
                : html`<p class="dim">${t('No threads in this chat yet.')}</p>`}
            <button slot="actions" class="btn btn--quiet" @click=${this.close}>${t('Close')}</button>
        </aim-sheet>`;
    }

    #name(): string {
        const s = this.store.state;
        const entry = s.chats.find((c) => sameChat(c, s.activeAccount, s.openChat));
        return entry?.name || (s.openChat ? shortJid(s.openChat) : '');
    }

    #pick(t: ThreadRow) {
        threads(this.store).openPane(t.thread, t.parent ?? '', t.root ?? null);
        // Over the window the list goes; beside the chat it stays, the next thread a click away.
        if (!this.inline) this.close();
    }
}

/** "1 reply in thread", "3 replies in thread" -- `ChatBubble.qml`'s plural. */
export function replies(n: number): string {
    return tn('{n} reply in thread', '{n} replies in thread', n);
}

registerDialog(
    'threads',
    { surfaces: ['modal', 'attached'], width: '380px', chatBound: true },
    (_props, { store, close, mode }) => html`<aim-threads-sheet ?inline=${mode === 'attached'} .store=${store} .close=${close}></aim-threads-sheet>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-threads-sheet': AimThreadsSheet;
    }
}
