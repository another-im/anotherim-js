import { keyOf, replyKey, type MsgKey } from '../protocol/message-key.js';
import { openReaders, readersOfRow, roomReadersOf, seenFaces, viewsHead, viewsLater, type SeenFace } from './room-views.js';
import { readers } from '../state/readers.js';
import { directReadCount, readEyes, roomReadCount } from '../state/read-eyes.js';
import { cardAction, type CardAction } from '../state/content.js';
import { pressAction, quickPressed } from '../state/quick-responses.js';
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { messageBody, type Message, type Transfer } from '../protocol/model.js';
import { mentionSource, type MentionsDetail } from '../state/mentions.js';
import { authorOf, authors, namesWithSelf } from '../state/authors.js';
import { selfName } from '../state/self-chat.js';
import { roomOf } from '../state/chat-actions.js';
import type { HistoryState } from '../state/history.js';
import type { Store } from '../state/store.js';
import { transferOf, type DirectTransfer } from '../state/direct-transfers.js';
import { threads, type ThreadPane } from '../state/threads.js';
import { copyLinkItem, react, reactionBar, replyStep, retry, viewXml } from './chat-actions.js';
import { blocking } from '../state/blocking.js';
import type { ComposerBanner } from './composer.js';
import { copyText, label } from '../state/drafts.js';
import { carriesEncryptedFile, forwardPreview } from '../state/forward.js';
import { shortJid } from './format.js';
import { t } from '../i18n/index.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { askOfflineSend, sendHold } from '../state/offline-send.js';
import type { AccountsState } from '../state/accounts.js';
import { ENTER_MODE, LINK_PREVIEWS, SEND_OFFLINE, SHOW_STICKERS, GIF_AUTOPLAY, gifAutoplay, doubleEnter, linkPreviewMode, newlineEnter } from '../state/preferences.js';
import './composer.js';
import { openMessageHistory } from './message-row.js';

/**
 * One XEP-0201 thread, read and written in (THREADS.md §4): the root pinned
 * above the replies it drew, the rows the thread holds, and a composer that
 * sends into it. Over the chat view on a phone; on a wide screen beside it,
 * the chat narrowed by the pane's width (chat-view.ts `threaded`), the way
 * `ChatWindow.qml` opens a window on a thread beside the chat's.
 *
 * Every row carries the quote of what it answers; inside a thread that is
 * the root unless the sender picked another target, so the quote of the root
 * itself is not drawn (the strip above says it already).
 */
@customElement('aim-thread-pane')
export class AimThreadPane extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: absolute;
                inset: 0;
                z-index: 20;
                display: flex;
                flex-direction: column;
                background: linear-gradient(var(--background), var(--background2));
            }

            @media (min-width: 960px) {
                :host {
                    left: auto;
                    width: var(--thread-width, min(440px, 55%));
                    border-left: var(--hairline-width) solid var(--hairline);
                    box-shadow: -8px 0 24px rgba(0, 0, 0, 0.08);
                }
            }

            header {
                display: flex;
                gap: 10px;
                align-items: center;
                padding: 8px var(--gutter);
                min-height: 56px;
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            .who {
                flex: 1;
                min-width: 0;
                display: block;
            }

            /* Blocks, not inline spans: an ellipsis applies only to a box
               with a width of its own, which the WebKit smoke checks. */
            .name {
                display: block;
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .subject {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .root {
                display: flex;
                gap: 10px;
                padding: 8px var(--gutter) 9px;
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            .root .bar {
                flex: 0 0 3px;
                border-radius: 1.5px;
                background: var(--accent);
            }

            .root .text {
                flex: 1;
                min-width: 0;
                display: block;
            }

            .root .author {
                color: var(--accent);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            .root .body {
                display: block;
                color: var(--text-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .scroll {
                flex: 1;
                min-height: 0;
                overflow-y: auto;
                padding: 12px var(--gutter);
                display: flex;
                flex-direction: column;
                gap: 8px;
            }

            .blank {
                color: var(--text-dim);
                text-align: center;
                margin: auto;
            }

            .icon-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 36px;
                height: 36px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .icon-btn:hover,
            .icon-btn:focus-visible {
                background: var(--menu-hover);
                color: var(--text-primary);
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;
    @property({ attribute: false }) transfers: Record<string, Transfer> = {};
    /** Direct transfers (JINGLE-FT.md), keyed by the row's key (`transferOf`). */
    @property({ attribute: false }) direct: Record<string, DirectTransfer> = {};
    /** The chat's name, for the line under "Thread". */
    @property({ type: String }) chatName = '';

    @state() private hist: HistoryState | null = null;
    @state() private rev = 0;
    @query('.scroll') private scroller?: HTMLElement;

    #unsubscribe: Array<() => void> = [];
    #wasAtBottom = true;
    /** Ctrl+Up's reply target, to bring into view once drawn. */
    #reveal: MsgKey = '';

    override connectedCallback() {
        super.connectedCallback();
        this.#subscribe();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#unsubscribe) off();
        this.#unsubscribe = [];
    }

    #subscribe() {
        for (const off of this.#unsubscribe) off();
        this.#unsubscribe = [];
        const store = this.store;
        if (!store || !this.isConnected) return;
        const th = threads(store);
        this.hist = th.history.state;
        // The composer's sends follow the pane's account (state/offline-send.ts).
        const holdKey = () => {
            const acc = th.pane?.acc ?? '';
            const h = acc ? sendHold(store, acc) : null;
            return h ? `${h.hard}|${h.why}` : '';
        };
        let held = holdKey();
        const onHold = () => {
            const now = holdKey();
            if (now === held) return;
            held = now;
            this.rev++;
        };
        this.#unsubscribe = [
            store.subscribe(onHold),
            store.peekFeature<AccountsState>('accounts')?.subscribe(onHold) ?? (() => undefined),
            th.history.subscribe((h) => (this.hist = h)),
            th.subscribe(() => this.rev++),
            authors(store).subscribe(() => this.rev++),
            // A room's eyes: its read points moved, or its details switched them.
            readers(store).subscribe(() => this.rev++),
            readEyes(store).subscribe(() => this.rev++),
            quickPressed(store).subscribe(() => this.rev++),
            store.settings.subscribe((key) => {
                if (key === 'message_styling' || key === SHOW_STICKERS || key === GIF_AUTOPLAY || key === LINK_PREVIEWS || key === ENTER_MODE || key === SEND_OFFLINE) this.rev++;
            }),
        ];
        void store.settings.read('message_styling').catch(() => '');
        void store.settings.read(SHOW_STICKERS).catch(() => '');
        void store.settings.read(GIF_AUTOPLAY).catch(() => '');
        void store.settings.read(LINK_PREVIEWS).catch(() => '');
        void store.settings.read(ENTER_MODE).catch(() => '');
    }

    override willUpdate(changed: PropertyValues<this>) {
        if (changed.has('store')) this.#subscribe();
        const el = this.scroller;
        this.#wasAtBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    }

    override updated() {
        const el = this.scroller;
        if (el && this.#wasAtBottom) el.scrollTop = el.scrollHeight;
        if (el && this.#reveal) {
            el.querySelector<HTMLElement>(`[data-key="${this.#reveal}"]`)?.scrollIntoView({ block: 'nearest' });
            this.#reveal = '';
        }
        if (this.store && this.hist?.messages.length) threads(this.store).markRead();
    }

    override render() {
        const store = this.store;
        const pane = store ? threads(store).pane : null;
        if (!store || !pane) return nothing;
        const th = threads(store);
        const names = authors(store).names(pane.acc, pane.jid);
        const root = pane.root;
        return html`
            <header>
                <button class="icon-btn" title=${t('Back to the chat')} aria-label=${t('Back to the chat')} @click=${() => th.close()}>
                    ${icon('arrowBack', 22)}
                </button>
                <span class="who">
                    <span class="name">${t('Thread')}</span>
                    <span class="subject">${this.chatName || shortJid(pane.jid)}</span>
                </span>
            </header>
            ${root
                ? html`<div class="root">
                      <span class="bar"></span>
                      <span class="text">
                          <span class="author">${this.#author(root, names)}</span>
                          <span class="body">${label(root).split('\n')[0]}</span>
                      </span>
                  </div>`
                : nothing}
            <div
                class="scroll"
                @message-menu=${this.#onMessageMenu}
                @goto-reply=${(e: CustomEvent<{ key: MsgKey }>) => th.history.gotoReply(e.detail.key)}
                @card-action=${(e: CustomEvent<CardAction & { key: MsgKey }>) => {
                    const m = this.#find(e.detail.key);
                    if (m) void cardAction(store, pane.acc, pane.jid, m, e.detail);
                }}
                @open-occupant=${this.#onOpenOccupant}
                @swipe-reply=${(e: CustomEvent<{ key: MsgKey }>) => {
                    const m = this.#find(e.detail.key);
                    if (m && !m.retracted) th.replyTo(m);
                }}
                @seen-readers=${(e: CustomEvent<{ key: MsgKey; x: number; y: number }>) => {
                    const m = this.#find(e.detail.key);
                    const list = m ? readersOfRow(store, pane.acc, this.#chatOf(pane), m) : [];
                    if (list.length) openReaders(store, pane.acc, roomOf(pane.jid), list, { x: e.detail.x, y: e.detail.y });
                }}
                @react=${(e: CustomEvent<{ key: MsgKey; emoji: string }>) =>
                    react(store, pane.acc, pane.jid, e.detail.key, e.detail.emoji)}
                @quick-action=${(e: CustomEvent<{ key: MsgKey; id: string }>) =>
                    void pressAction(store, pane.acc, pane.jid, e.detail.key, this.#find(e.detail.key), e.detail.id)}
                @show-history=${(e: CustomEvent<{ key: MsgKey; disappeared: boolean }>) =>
                    openMessageHistory(store, pane.acc, pane.jid, e.detail.key, e.detail.disappeared)}
                @unblock-sender=${() => blocking(store).unblock(pane.acc, pane.jid)}
                @retry-message=${(e: CustomEvent<{ key: MsgKey }>) => {
                    // A failed reply in the thread goes again, as in the chat (RV18 L2).
                    const m = this.#find(e.detail.key);
                    if (m) retry(store, pane.acc, pane.jid, m);
                }}
                @open-encryption=${() =>
                    store.ui.open(
                        'encryption-info',
                        pane.groupchat ? { acc: pane.acc, jid: roomOf(pane.jid), room: true } : { acc: pane.acc, jid: pane.jid },
                    )}
                @scroll=${this.#onScroll}
            >
                ${this.#rows(pane, names)}
            </div>
            <aim-composer
                .placeholder=${t('Reply in thread')}
                .value=${live(th.text)}
                .banner=${this.#banner(pane, names)}
                .tray=${[]}
                .lock=${null}
                .hold=${sendHold(store, pane.acc)}
                .sendGate=${() => askOfflineSend(store, pane.acc)}
                ?doubleEnter=${doubleEnter(store)}
                ?newlineEnter=${newlineEnter(store)}
                .mentionSource=${mentionSource(store, pane.acc, pane)}
                @draft-input=${(e: CustomEvent<{ text: string }>) => th.setText(e.detail.text)}
                @compose=${(e: CustomEvent<MentionsDetail>) => th.send(e.detail?.mentions)}
                @cancel-banner=${() => th.cancelReply()}
                @reply-step=${this.#onReplyStep}
            ></aim-composer>
        `;
    }

    /** Ctrl+Up / Ctrl+Down in the pane's field, as the chat's own (`replyStep`). */
    #onReplyStep(e: CustomEvent<{ older: boolean }>) {
        if (!this.store) return;
        const th = threads(this.store);
        const current = th.reply?.key ?? '';
        const next = replyStep(this.hist?.messages ?? [], current, e.detail.older);
        if (next === undefined) return;
        e.preventDefault();
        if (next === null) return th.cancelReply();
        if (keyOf(next) === current) {
            if (!(this.hist?.olderExhausted ?? true)) th.history.loadOlder();
            return;
        }
        th.replyTo(next);
        th.history.flash(keyOf(next));
        this.#reveal = keyOf(next);
        this.requestUpdate();
    }

    #rows(pane: ThreadPane, names: Record<string, string>) {
        const list = this.hist?.messages ?? [];
        if (!list.length) {
            if (this.hist?.loadingOlder) return nothing;
            return html`<p class="blank">${t('No replies in this thread yet.')}</p>`;
        }
        const root = pane.root ? keyOf(pane.root) : '';
        const plain = this.store ? this.store.settings.get('message_styling', '1') === '0' : false;
        const noStickers = this.store ? this.store.settings.get(SHOW_STICKERS, '1') === '0' : false;
        // "Play GIFs automatically", off unless the reader turned it on.
        const autoplayGifs = gifAutoplay(this.store?.settings);
        const noLinkPreviews = linkPreviewMode(this.store?.settings) === 'never';
        // A 1:1 reaction chip's faces are named as the rows are, ours too.
        const reactorNames = pane.groupchat ? NO_NAME_MAP : namesWithSelf(names, pane.acc, selfName(this.store, pane.acc));
        // The eyes, as the chat's own (state/read-eyes.ts).
        const store = this.store;
        const eyes = !!store && readers(store).counting && readEyes(store).shown(pane.acc, pane.jid);
        const readerList = eyes && store ? readers(store).list(pane.acc, pane.jid) : [];
        return list.map((m, i) => {
            const from = m.from_jid ?? '';
            const next = list[i + 1];
            const runEnd = !next || (next.from_jid ?? '') !== from;
            // The quote of the root says nothing the strip above does not.
            const shown = root && replyKey(m) === root ? { ...m, reply_body: '', reply_kind: '' } : m;
            return html`<aim-message-row
                data-key=${keyOf(m)}
                data-ts=${m.timestamp}
                .message=${shown}
                .transfers=${this.transfers}
                .direct=${transferOf(this.direct, shown) ?? null}
                ?showNick=${pane.groupchat}
                .author=${authorOf(names, from, m.nick)}
                .replyAuthor=${this.#replyAuthor(shown, names, pane.acc)}
                ?showAvatar=${runEnd}
                .avatarAcc=${pane.acc}
                .reactorNames=${reactorNames}
                ?plain=${plain}
                ?noStickers=${noStickers}
                ?autoplayGifs=${autoplayGifs}
                ?noLinkPreviews=${noLinkPreviews}
                ?highlighted=${!!this.hist?.highlight && this.hist.highlight === keyOf(m)}
                .readBy=${pane.groupchat && this.store && m.is_outgoing && m.remote_status === 'read' ? roomReadersOf(this.store, pane.acc, pane, m).length : 0}
                .seenCount=${!eyes ? 0 : pane.groupchat ? roomReadCount(readerList, m) : directReadCount(m)}
                .seenBy=${this.#seenBy}
                .chosen=${this.store && !m.is_outgoing && m.encryption && m.actions?.length ? quickPressed(this.store).chosen(pane.acc, pane.jid, keyOf(m)) : ''}
            ></aim-message-row>`;
        });
    }

    /** Who read a row, as faces: the eye's hover card. */
    #seenBy = (m: Message): SeenFace[] => {
        const pane = this.store ? threads(this.store).pane : null;
        if (!this.store || !pane) return [];
        return seenFaces(pane.acc, roomOf(pane.jid), readersOfRow(this.store, pane.acc, this.#chatOf(pane), m));
    };

    /** The pane's chat as the readers' helpers take it: its row's name for a 1:1 peer. */
    #chatOf(pane: ThreadPane): { jid: string; groupchat: boolean; name?: string } {
        const row = this.store?.state.chats.find((c) => c.acc === pane.acc && c.jid === pane.jid);
        return { jid: pane.jid, groupchat: pane.groupchat, ...(row?.name ? { name: row.name } : {}) };
    }

    #author(m: Message, names: Record<string, string>): string {
        if (m.is_outgoing) return t('You');
        const from = m.from_jid ?? '';
        return authorOf(names, from, m.nick);
    }

    #replyAuthor(m: Message, names: Record<string, string>, acc: string): string {
        if (!m.reply_body && !m.reply_kind) return '';
        const jid = m.reply_author_jid ?? '';
        if (!jid || jid === acc) return t('You');
        // A 1:1 peer tacky knows no name for by the local part, never the address (#118).
        return authorOf(names, jid);
    }

    #banner(pane: ThreadPane, names: Record<string, string>): ComposerBanner | null {
        const r = this.store ? threads(this.store).reply : null;
        if (!r) return null;
        let who = t('You');
        if (!r.outgoing) who = authorOf(names, r.author) || shortJid(pane.jid);
        return { title: t('Reply to {who}', { who }), body: r.body.split('\n')[0] ?? '', cancel: t('Cancel reply') };
    }

    /** A mention chip or a face tapped: the occupant's card, as the chat view opens it, in a room only. */
    #onOpenOccupant = (e: CustomEvent<{ nick: string; occupantId: string }>) => {
        const store = this.store;
        const pane = store ? threads(store).pane : null;
        if (!store || !pane?.groupchat || !e.detail.nick) return;
        e.stopPropagation();
        store.ui.open('contact-info', { acc: pane.acc, room: pane.jid, nick: e.detail.nick, occupantId: e.detail.occupantId });
    };

    #find(key: MsgKey): Message | undefined {
        return this.hist?.messages.find((m) => keyOf(m) === key);
    }

    #onScroll() {
        const el = this.scroller;
        const store = this.store;
        if (!el || !store) return;
        if (el.scrollTop < 200) threads(store).history.loadOlder();
    }

    /** The thread's own menu: what acts inside the thread, and what any row offers. */
    #onMessageMenu(e: CustomEvent<{ key: MsgKey; x: number; y: number; long: boolean; link?: string }>) {
        const store = this.store;
        const pane = store ? threads(store).pane : null;
        const m = this.#find(e.detail.key);
        if (!store || !pane || !m) return;
        const th = threads(store);
        const live = !m.retracted;
        const copyLink = copyLinkItem(store, m, e.detail.link);
        store.ui.menu({
            x: e.detail.x,
            y: e.detail.y,
            items: [
                ...(live ? [{ label: t('Reply'), icon: 'reply' as const, run: () => th.replyTo(m) }] : []),
                ...(live
                    ? [
                          {
                              label: t('Forward…'),
                              icon: 'forwardTo' as const,
                              run: () =>
                                  store.ui.open('forward', {
                                      acc: pane.acc,
                                      chat: pane.jid,
                                      messageKey: keyOf(m),
                                      encryptedFiles: carriesEncryptedFile(m) ? 1 : 0,
                                      preview: forwardPreview(store, pane.acc, pane.jid, [m]),
                                  }),
                          },
                          { label: messageBody(m) ? t('Copy text') : t('Copy'), icon: 'contentCopy' as const, run: () => void store.ui.copy(copyText(m)) },
                          ...(copyLink ? [copyLink] : []),
                      ]
                    : []),
                { label: t('View XML'), icon: 'code' as const, separator: true, run: () => viewXml(store, pane.acc, pane.jid, m) },
            ],
            quick: live ? reactionBar(store, pane.acc, pane.jid, m) : undefined,
            // Our room message: how many read it, a tap who (room-views.ts).
            head: viewsHead(store, pane.acc, this.#chatOf(pane), m),
        });
        viewsLater(store, pane.acc, this.#chatOf(pane), m);
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-thread-pane': AimThreadPane;
    }
}

const NO_NAME_MAP: Readonly<Record<string, string>> = {};
