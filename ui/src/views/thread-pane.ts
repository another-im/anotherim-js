import { keyOf, replyKey, type MsgKey } from '../protocol/message-key.js';
import { heldBackNow, withheld, withheldText } from '../state/mux-rights.js';
import { openReaders, readersOfRow, seenFaces, viewsHead, viewsLater, type SeenFace } from './room-views.js';
import { followMenu } from './menu-follow.js';
import { readers } from '../state/readers.js';
import { readEyes } from '../state/read-eyes.js';
import { cardAction, type CardAction } from '../state/content.js';
import { opensApp, pressAction, quickPending, quickPressed } from '../state/quick-responses.js';
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { live } from 'lit/directives/live.js';
import { isMailNotice, sameChat, type ChatEntry, type Message, type Transfer } from '../protocol/model.js';
import { isClearRoom } from '../state/omemo-room.js';
import { roomModeGate } from './room-mode.js';
import { mentionRooms, mentionSource, type MentionsDetail } from '../state/mentions.js';
import { pictureEdit } from '../state/picture-edit.js';
import { pins } from '../state/pins.js';
import { sharedPins } from '../state/shared-pins.js';
import { authorOf, authors } from '../state/authors.js';
import { roomOf } from '../state/chat-actions.js';
import type { HistoryState } from '../state/history.js';
import type { Store } from '../state/store.js';
import { transferOf, type DirectTransfer } from '../state/direct-transfers.js';
import { deviceNames } from '../state/device-names.js';
import { threads, type ThreadPane } from '../state/threads.js';
import { clearFiles } from '../state/clear-files.js';
import { matrixChats } from '../state/matrix.js';
import { ownChanges } from '../state/own-changes.js';
import { roomsAway } from '../state/room-away.js';
import { canRetry, react, reactionBar, replyStep, retry } from './chat-actions.js';
import { veiled } from './hide-sender.js';
import { hiddenSenders } from '../state/hidden-senders.js';
import { menuItems } from './menus.js';
import { isMtproto } from '../state/mtproto.js';
import { blocking } from '../state/blocking.js';
import type { ComposerBanner, SendMenuDetail } from './composer.js';
import { holdsJpeg, holdsPicture, label, takeJpegs } from '../state/drafts.js';
import { shortJid } from './format.js';
import { t } from '../i18n/index.js';
import { icon } from './icon.js';
import { tapTray } from './file-tap.js';
import { paneHeaderStyles, sharedStyles } from './shared-styles.js';
import { learnedLimit, longThreshold } from '../state/long-message.js';
import { askLongWay } from './long-message.js';
import { askOfflineSend, sendHold } from '../state/offline-send.js';
import { askPlainRoomFiles } from '../state/plain-room-files.js';
import type { AccountsState } from '../state/accounts.js';
import { ENTER_MODE, LINK_PREVIEWS, SEND_OFFLINE, GIF_AUTOPLAY, doubleEnter, newlineEnter } from '../state/preferences.js';
import './composer.js';
import { openMessageHistory, type OpenWho } from './message-row.js';
import { feedContext, messageRow, openPerson } from './message-feed.js';
import { standsFor, type PendingUpload } from '../state/uploads.js';
import type { StageView } from '../state/staging.js';
import { droppedFiles } from '../state/file-drop.js';
import { isSecret } from '../state/secret-chat.js';
import { nickOf } from './tint.js';
import { countsUnread, FeedFollow, latestArrow, latestArrowStyles, revealIn } from './feed-follow.js';
import { isMuted } from '../state/mute.js';

/**
 * One XEP-0201 thread, read and written in (THREADS.md §4): the root pinned
 * above the replies it drew, the rows the thread holds, and a composer that
 * sends into it. Over the chat on a phone; on a wide screen beside the
 * timeline under the chat's header, the timeline narrowed by the pane's
 * width (chat-view.ts `.below`), the way `ChatWindow.qml` opens a window on
 * a thread beside the chat's.
 *
 * Every row carries the quote of what it answers; inside a thread that is
 * the root unless the sender picked another target, so the quote of the root
 * itself is not drawn (the strip above says it already).
 */
@customElement('aim-thread-pane')
export class AimThreadPane extends LitElement {
    static override styles = [
        sharedStyles,
        paneHeaderStyles,
        latestArrowStyles,
        css`
            :host {
                position: absolute;
                inset: 0;
                z-index: 20;
                display: flex;
                flex-direction: column;
                background: linear-gradient(var(--background), var(--background2));
            }

            /* Beside the timeline under the chat's header on a wide screen,
               a part of the chat's own column (chat-view.ts .below): the
               timeline gives it its width and reflows. */
            @media (min-width: 960px) {
                :host {
                    position: relative;
                    inset: auto;
                    z-index: auto;
                    flex: 0 0 var(--thread-width, min(440px, 55%));
                    width: var(--thread-width, min(440px, 55%));
                    min-width: 0;
                    min-height: 0;
                    border-left: var(--hairline-width) solid var(--hairline);
                }
            }

            /* One row: the root quote, "Thread" its icon, and a cross at
               the end; beside the chat (wide), the chat's name is its
               header's already. Over the chat (narrow), a back arrow at the
               start in place of the cross. */
            header {
                padding: 4px 6px 4px var(--gutter);
                min-height: 52px;
                gap: 6px;
            }

            .root {
                flex: 1;
                min-width: 0;
                display: flex;
                align-items: center;
                gap: 8px;
                align-self: stretch;
                padding: 4px 6px;
                border-radius: var(--radius-control);
                text-align: left;
            }

            .root:not(:disabled):hover,
            .root:focus-visible {
                background: var(--menu-hover);
            }

            .root .mark {
                display: inline-flex;
                flex: none;
                color: var(--accent);
            }

            .root .bar {
                align-self: stretch;
                flex: 0 0 3px;
                margin-block: 2px;
                border-radius: 1.5px;
                background: var(--accent);
            }

            .root .text {
                flex: 1;
                min-width: 0;
                display: block;
            }

            /* Blocks, not inline spans: an ellipsis applies only to a box
               with a width of its own, which the WebKit smoke checks. */
            .root .author {
                display: block;
                color: var(--accent);
                font-size: var(--font-size-small);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .root .body {
                display: block;
                color: var(--text-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            header .close {
                display: none;
            }

            /* The rows and the arrow over their end, as the timeline's. */
            .feed {
                position: relative;
                flex: 1;
                min-height: 0;
                display: flex;
                flex-direction: column;
            }

            .newmark {
                display: flex;
                justify-content: center;
                margin: 4px 0;
            }

            .newmark span {
                padding: 2px 10px;
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-dim);
                font-size: var(--font-size-system);
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
            }

            .scroll {
                flex: 1;
                min-height: 0;
                overflow-y: auto;
                /* A fling at either end stays in the feed, as the timeline's does. */
                overscroll-behavior: contain;
                -webkit-overflow-scrolling: touch;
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

            /* Under the chat's own header on a wide screen: a slim one of its
               own, closed by its cross. */
            @media (min-width: 960px) {
                header {
                    min-height: 44px;
                }

                header .back {
                    display: none;
                }

                /* Its words go into the one composer under the chat and the thread (chat-view.ts). */
                .thread-composer {
                    display: none;
                }

                header .close {
                    display: inline-flex;
                    flex: none;
                    width: 32px;
                    height: 32px;
                }
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;
    @property({ attribute: false }) transfers: Record<string, Transfer> = {};
    /** The page's own rows of files going up (`AppState.uploads`): this thread's are drawn after its rows. */
    @property({ attribute: false }) uploads: PendingUpload[] = [];
    /** The tray's files going up ahead of Send, by tile (`AppState.staged`): the composer's rings. */
    @property({ attribute: false }) staged: Record<string, StageView> = {};
    /** Direct transfers (JINGLE-FT.md), keyed by the row's key (`transferOf`). */
    @property({ attribute: false }) direct: Record<string, DirectTransfer> = {};

    @state() private hist: HistoryState | null = null;
    @state() private rev = 0;
    @query('.scroll') private scroller?: HTMLElement;

    #unsubscribe: Array<() => void> = [];
    /** The timeline's following rules (feed-follow.ts): held to the newest row, the arrow and its count, older pages kept in place. */
    #follow = new FeedFollow(this, {
        scroller: () => this.scroller ?? null,
        rows: () => this.hist?.messages ?? [],
        atTail: () => this.hist?.atTail ?? true,
        loadOlder: () => {
            if (this.store) threads(this.store).history.loadOlder();
        },
        // A jump read from the archive leaves the window off the thread's newest rows.
        loadNewer: () => {
            if (this.store) threads(this.store).history.loadNewer();
        },
        toTail: () => {
            if (this.store) threads(this.store).history.resetToBottom();
        },
        changed: () => this.rev++,
    });
    /** The thread drawn: another one starts the feed over. */
    #drawnThread = '';
    /** The "New messages" divider of this visit: past the chat's read point when the pane opened (`message own_read`). */
    #newMark: { thread: string; readTs: number; key: MsgKey; placed: boolean } | null = null;
    /** The reply target the field last had: a new one gives the field the caret. */
    #replying: MsgKey = '';
    /** The thread's sends counted when last drawn (`Threads.sends`); -1 before the first draw. */
    #sends = -1;
    /** The pane's draws, counted: the rows are waited on until none comes meanwhile (`#settle`). */
    #updates = 0;
    /** A wait on the rows is running (`#place`): a draw meanwhile is waited on by it. */
    #placing = false;
    /** Where a jump in the thread landed (a reply's quote tapped), to be scrolled to once its row is drawn. */
    #jumpTo: MsgKey = '';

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
            // A jump in the thread landed, in the window or read from the
            // archive around it: the history lights the row, the feed goes to it.
            th.history.onAnchored((key) => {
                if (!key) return;
                this.#jumpTo = key;
                this.requestUpdate();
            }),
            th.subscribe(() => this.rev++),
            deviceNames(store).subscribe(() => this.rev++),
            clearFiles(store).subscribe(() => this.rev++),
            matrixChats(store).subscribe(() => this.rev++),
            ownChanges(store).subscribe(() => this.rev++),
            roomsAway(store).subscribe(() => this.rev++),
            authors(store).subscribe(() => this.rev++),
            // A room's eyes: its read points moved, or its details switched them.
            readers(store).subscribe(() => this.rev++),
            readEyes(store).subscribe(() => this.rev++),
            quickPressed(store).subscribe(() => this.rev++),
            quickPending(store).subscribe(() => this.rev++),
            pins(store).subscribe(() => this.rev++),
            hiddenSenders(store).subscribe(() => this.rev++),
            sharedPins(store).subscribe(() => this.rev++),
            // The hats on the room's authors' lines (XEP-0317).
            mentionRooms(store).onHats((acc, room) => {
                const pane = th.pane;
                if (pane?.groupchat && acc === pane.acc && roomOf(pane.jid) === room) this.rev++;
            }),
            store.settings.subscribe((key) => {
                if (key === 'message_styling' || key === GIF_AUTOPLAY || key === LINK_PREVIEWS || key === ENTER_MODE || key === SEND_OFFLINE) this.rev++;
            }),
        ];
        void store.settings.read('message_styling').catch(() => '');
        void store.settings.read(GIF_AUTOPLAY).catch(() => '');
        void store.settings.read(LINK_PREVIEWS).catch(() => '');
        void store.settings.read(ENTER_MODE).catch(() => '');
    }

    override willUpdate(changed: PropertyValues<this>) {
        if (changed.has('store')) this.#subscribe();
        const pane = this.store ? threads(this.store).pane : null;
        const now = pane ? `${pane.acc}\n${pane.jid}\n${pane.thread}` : '';
        if (now !== this.#drawnThread) {
            this.#drawnThread = now;
            this.#follow.reset();
            this.#newMark = null;
            if (pane && this.store) this.#askReadPoint(pane, now);
        }
        this.#findNewMark();
    }

    /** Where the chat was read up to as the pane opened: the replies past it are new. */
    #askReadPoint(pane: ThreadPane, thread: string) {
        const mark = { thread, readTs: 0, key: '', placed: false };
        this.#newMark = mark;
        this.store!.api.messageOwnRead(pane.acc, pane.jid).then(
            (r) => {
                const ts = Number(r?.timestamp ?? 0);
                mark.readTs = Number.isFinite(ts) && ts > 0 ? ts : -1;
                this.requestUpdate();
            },
            () => {
                mark.readTs = -1;
            },
        );
    }

    /** The first reply past the read point, once the thread's rows are in; none past it, no divider. */
    #findNewMark() {
        const mark = this.#newMark;
        const h = this.hist;
        if (!mark || mark.key || mark.readTs === 0 || !h?.messages.length || h.loadingOlder) return;
        const first = mark.readTs > 0 ? h.messages.find((m) => countsUnread(m) && m.timestamp > mark.readTs) : undefined;
        if (first) mark.key = keyOf(first);
        else this.#newMark = null;
    }

    override updated() {
        this.#updates++;
        const el = this.scroller;
        // A jump landed, or the divider found: the feed goes there once the rows are drawn.
        const mark = this.#newMark;
        if (el && (this.#jumpTo || (mark?.key && !mark.placed))) void this.#place(el);
        // Our own words or files sent into the thread: the feed goes down to them.
        const sends = this.store ? threads(this.store).sends : 0;
        if (sends !== this.#sends) {
            const first = this.#sends < 0;
            this.#sends = sends;
            if (!first) this.#follow.sent();
        }
        // Read while its newest row is on screen, as the chat is.
        if (this.store && this.hist?.messages.length && this.#follow.atBottom) threads(this.store).markRead();
        // A reply picked from a row of the thread (its menu, a swipe): the
        // caret goes to the pane's field, as the chat's does for its own,
        // so the words typed next are the thread's -- not the chat's
        // field's, which a key typed with the focus nowhere went to.
        const replying = this.store ? (threads(this.store).reply?.key ?? '') : '';
        if (replying !== this.#replying) {
            this.#replying = replying;
            if (replying) {
                el?.querySelector<HTMLElement>(`[data-key="${CSS.escape(replying)}"]`)?.scrollIntoView({ block: 'nearest' });
                this.focusField();
            }
        }
    }

    /**
     * The feed put where this visit opens it, once the rows have drawn
     * themselves (chat-view.ts `#settle`): each row is an element of its
     * own and renders after the pane's `updated`, so measured straight away
     * the rows were empty, the divider always "in view", and the thread
     * opened at its newest row however much was new (#207). Their updates
     * are microtasks, so the wait costs no painted frame.
     */
    async #place(el: HTMLElement) {
        if (this.#placing) return;
        this.#placing = true;
        try {
            let seen: number;
            do {
                if (this.isUpdatePending) await this.updateComplete;
                seen = this.#updates;
                const rows = [...el.children].filter((c): c is LitElement => c instanceof LitElement);
                await Promise.all(rows.map((r) => r.updateComplete));
            } while (seen !== this.#updates || this.isUpdatePending);
        } finally {
            this.#placing = false;
        }
        if (el !== this.scroller) return;
        const mark = this.#newMark;
        const jump = this.#jumpTo;
        this.#jumpTo = '';
        const target = jump ? el.querySelector<HTMLElement>(`[data-key="${CSS.escape(jump)}"]`) : null;
        if (target) {
            // The reader's own jump wins over this visit's divider, and
            // goes in the middle of the feed, as the chat's (#205); only a
            // finger on the feed by now keeps it where it is.
            if (mark) mark.placed = true;
            if (this.#follow.touching) return;
            this.#follow.unpin();
            revealIn(el, target, 'center');
            this.#follow.measure();
            return;
        }
        const at = mark?.key && !mark.placed ? el.querySelector<HTMLElement>('.newmark') : null;
        if (!mark || !at) return;
        mark.placed = true;
        // More unread than the viewport holds: the divider near the top,
        // the first unread under it, as the chat opens. With all of them in
        // view the thread opens at its newest row as ever; and a reader
        // already moving the feed is not moved under.
        if (el.scrollHeight - at.offsetTop > el.clientHeight && !this.#follow.handsOn) {
            this.#follow.unpin();
            el.scrollTop = Math.max(0, at.offsetTop - 8);
            this.#follow.measure();
        }
    }

    /**
     * The caret into the thread's field, at the end of what it holds: the
     * pane's own where it shows one (over the chat), else the one the chat
     * shares with it on a wide window (`thread-field`, chat-view.ts).
     */
    focusField(): void {
        const composer = this.renderRoot.querySelector<HTMLElement & { focusAtEnd?: () => void }>('aim-composer');
        if (composer && composer.getClientRects().length) {
            if (composer.focusAtEnd) composer.focusAtEnd();
            else composer.focus();
            return;
        }
        this.dispatchEvent(new CustomEvent('thread-field', { bubbles: true, composed: true }));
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
                <button class="icon-btn back" title=${t('Back to the chat')} aria-label=${t('Back to the chat')} @click=${() => th.close()}>
                    ${icon('arrowBack', 22)}
                </button>
                <button
                    class="root"
                    title=${root ? t('Show in the chat') : nothing}
                    ?disabled=${!root}
                    @click=${() => root && store.history.gotoReply(keyOf(root))}
                >
                    <span class="mark" title=${t('Thread')} aria-label=${t('Thread')}>${icon('forum', 16)}</span>
                    <span class="bar"></span>
                    <span class="text">
                        ${root
                            ? html`<span class="author">${this.#author(root, names)}</span>
                                  <span class="body">${label(root).split('\n')[0]}</span>`
                            : html`<span class="author">${t('Thread')}</span>`}
                    </span>
                </button>
                <button class="icon-btn close" title=${t('Close the thread')} aria-label=${t('Close the thread')} @click=${() => th.close()}>
                    ${icon('close', 18)}
                </button>
            </header>
            <div class="feed">
            <div
                class="scroll"
                @dragover=${this.#onDragOver}
                @drop=${this.#onDrop}
                @message-menu=${this.#onMessageMenu}
                @goto-reply=${(e: CustomEvent<{ key: MsgKey }>) => th.history.gotoReply(e.detail.key)}
                @card-action=${(e: CustomEvent<CardAction & { key: MsgKey }>) => {
                    const m = this.#find(e.detail.key);
                    if (m) void cardAction(store, pane.acc, pane.jid, m, e.detail);
                }}
                @open-occupant=${this.#onOpenOccupant}
                @swipe-reply=${(e: CustomEvent<{ key: MsgKey; caret?: boolean }>) => {
                    const m = this.#find(e.detail.key);
                    if (!m || m.retracted || isMailNotice(m)) return;
                    th.replyTo(m);
                    // The double click's reply, as chat-view.ts's #onSwipeReply: the caret to the field.
                    if (e.detail.caret) setTimeout(() => this.focusField(), 0);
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
                @quick-response=${(e: CustomEvent<{ key: MsgKey; value: string; index: number }>) => {
                    // Only a response marked as a web app is pressable here (message-row.ts): it opens the app.
                    const m = this.#find(e.detail.key);
                    const r = m?.responses?.[e.detail.index];
                    if (r && r.value === e.detail.value) void opensApp(store, pane.acc, pane.jid, r, !!m?.encryption);
                }}
                @show-history=${(e: CustomEvent<{ key: MsgKey; disappeared: boolean }>) =>
                    openMessageHistory(store, pane.acc, pane.jid, e.detail.key, e.detail.disappeared)}
                @unblock-sender=${() => blocking(store).unblock(pane.acc, pane.jid)}
                @choose-file=${() => this.renderRoot.querySelector('aim-composer')?.pickFiles()}
                @retry-message=${(e: CustomEvent<{ key: MsgKey }>) => {
                    // A failed reply in the thread goes again, as in the chat.
                    const m = this.#find(e.detail.key);
                    if (m) retry(store, pane.acc, pane.jid, m);
                }}
                @open-encryption=${() =>
                    store.ui.open(
                        'encryption-info',
                        pane.groupchat ? { acc: pane.acc, jid: roomOf(pane.jid), room: true } : { acc: pane.acc, jid: pane.jid },
                    )}
                @scroll=${this.#follow.onScroll}
            >
                ${this.#rows(pane, names)}
            </div>
            ${this.#follow.away && this.hist?.messages.length ? latestArrow({ n: this.#follow.unseen, muted: this.#muted(pane), onClick: this.#follow.toLatest }) : nothing}
            </div>
            ${threadComposer(store, this.staged)}
        `;
    }


    #onDragOver = (e: DragEvent) => {
        if (!e.dataTransfer?.types.includes('Files') || !this.store) return;
        const pane = threads(this.store).pane;
        if (!pane || paneTextOnly(this.store, pane)) return;
        e.preventDefault();
    };

    /** Files dropped on the thread's rows go into its tray, not the chat's (chat-view.ts leaves a drop taken). */
    #onDrop = (e: DragEvent) => {
        const store = this.store;
        const pane = store ? threads(store).pane : null;
        if (!store || !pane || e.defaultPrevented || !e.dataTransfer?.files?.length || paneTextOnly(this.store, pane)) return;
        const { files, folders } = droppedFiles(e.dataTransfer);
        if (folders) return;
        e.preventDefault();
        threads(store).attach(files);
        this.renderRoot.querySelector('aim-composer')?.focus();
    };


    #rows(pane: ThreadPane, names: Record<string, string>) {
        // Files going into this thread: the page's own rows, last, until
        // the backend's row quoting each takes its place (as the timeline's).
        const uploading = this.uploads.filter((u) => u.chat === pane.jid && (u.acc ?? pane.acc) === pane.acc && u.thread === pane.thread);
        const stored = this.hist?.messages ?? [];
        const list = uploading.some((u) => u.url) ? stored.filter((m) => !standsFor(uploading, m)) : stored;
        if (!list.length && !uploading.length) {
            if (this.hist?.loadingOlder) return nothing;
            return html`<p class="blank">${t('No replies in this thread yet.')}</p>`;
        }
        const root = pane.root ? keyOf(pane.root) : '';
        const feed = feedContext(this.store, pane.acc, pane.jid, pane.groupchat, names, this.hist);
        const newMark = this.#newMark?.key ?? '';
        const own = pane.groupchat ? `${roomOf(pane.jid)}/${this.#ownNick(pane)}` : pane.acc;
        const rows = list.map((m, i) => {
            const from = m.from_jid ?? '';
            const next = list[i + 1];
            // The quote of the root says nothing the strip above does not.
            const shown = root && replyKey(m) === root ? { ...m, reply_body: '', reply_kind: '' } : m;
            const row = messageRow(feed, m, {
                shown,
                transfers: this.transfers,
                direct: transferOf(this.direct, shown) ?? null,
                author: authorOf(names, from, m.nick),
                showAvatar: !next || (next.from_jid ?? '') !== from,
                seenBy: this.#seenBy,
            });
            return newMark && keyOf(m) === newMark ? html`<div class="newmark" role="separator"><span>${t('New messages')}</span></div>${row}` : row;
        });
        const ups = uploading.map(
            (u, i) =>
                html`<aim-message-row
                    .upload=${u}
                    .author=${pane.groupchat ? authorOf(names, own) : t('You')}
                    .avatarAcc=${pane.acc}
                    .avatarJid=${pane.acc}
                    .avatarNick=${pane.groupchat ? nickOf(own) : ''}
                    ?showAvatar=${i === uploading.length - 1}
                ></aim-message-row>`,
        );
        return [...rows, ...ups];
    }

    /** Our nick in the pane's room, for the rows of files going up. */
    #ownNick(pane: ThreadPane): string {
        return this.store?.state.chats.find((c) => c.acc === pane.acc && c.jid === pane.jid)?.nick ?? '';
    }

    /** Who read a row, as faces: the eye's hover card. */
    #seenBy = (m: Message): SeenFace[] => {
        const pane = this.store ? threads(this.store).pane : null;
        if (!this.store || !pane) return [];
        return seenFaces(pane.acc, roomOf(pane.jid), readersOfRow(this.store, pane.acc, this.#chatOf(pane), m));
    };

    /** The pane's chat as the readers' helpers take it: its row's name for a 1:1 peer. */
    /** The thread's chat's row in the list, as the timeline's menu takes it. */
    #entryOf(pane: ThreadPane): ChatEntry {
        const row = this.store?.state.chats.find((c) => c.acc === pane.acc && c.jid === pane.jid);
        return row ?? { jid: pane.jid, groupchat: pane.groupchat, autojoin: false, last_activity: 0, unread: 0, unread_mentions: 0, approved: true, groups: [], pinned: 0 };
    }

    #chatOf(pane: ThreadPane): { jid: string; groupchat: boolean; name?: string } {
        const row = this.store?.state.chats.find((c) => c.acc === pane.acc && c.jid === pane.jid);
        return { jid: pane.jid, groupchat: pane.groupchat, ...(row?.name ? { name: row.name } : {}) };
    }

    #author(m: Message, names: Record<string, string>): string {
        if (m.is_outgoing) return t('You');
        const from = m.from_jid ?? '';
        return authorOf(names, from, m.nick);
    }


    /** A mention chip, a name or a face tapped: whom it names, as the chat view opens them (`openPerson`). */
    #onOpenOccupant = (e: CustomEvent<OpenWho>) => {
        const store = this.store;
        const pane = store ? threads(store).pane : null;
        if (!store || !pane) return;
        e.stopPropagation();
        openPerson(store, pane.acc, { jid: pane.jid, groupchat: !!pane.groupchat }, e.detail);
    };

    #find(key: MsgKey): Message | undefined {
        return this.hist?.messages.find((m) => keyOf(m) === key);
    }

    /** The thread's chat is muted: the arrow's count in grey. */
    #muted(pane: ThreadPane): boolean {
        return isMuted(this.store?.state.chats.find((c) => c.acc === pane.acc && c.jid === pane.jid));
    }

    /**
     * A row's menu: the timeline's own (`contribute('message', ...)`, the
     * failed row's short one), Reply answering in the thread, with no Select
     * nor Open thread (`thread`), and the reactions as the timeline has them.
     */
    #onMessageMenu(e: CustomEvent<{ key: MsgKey; x: number; y: number; long: boolean; link?: string; file?: number; text?: boolean }>) {
        const store = this.store;
        const pane = store ? threads(store).pane : null;
        const m = this.#find(e.detail.key);
        if (!store || !pane || !m) return;
        const chat = this.#entryOf(pane);
        const failed = canRetry(m);
        // A hidden sender's folded row: Show and Stop hiding alone (hide-sender.ts).
        if (!failed && veiled(store, pane.acc, chat, m)) {
            store.ui.menu({ x: e.detail.x, y: e.detail.y, items: menuItems('hidden-message', { acc: pane.acc, chat, message: m }, store) });
            followMenu(store.ui, this.renderRoot, e.detail.key);
            return;
        }
        const items = failed
            ? menuItems('failed-message', { acc: pane.acc, chat, message: m }, store)
            : menuItems(
                  'message',
                  {
                      acc: pane.acc,
                      chat,
                      message: m,
                      thread: true,
                      ...(e.detail.link ? { link: e.detail.link } : {}),
                      ...(e.detail.file === undefined ? {} : { file: e.detail.file }),
                      ...(e.detail.text ? { text: true } : {}),
                  },
                  store,
              );
        const head = failed ? null : viewsHead(store, pane.acc, this.#chatOf(pane), m);
        store.ui.menu({
            x: e.detail.x,
            y: e.detail.y,
            items,
            ...(head ? { head } : {}),
            quick: failed || m.retracted || m.content?.type === 'call' || isMailNotice(m) || isMtproto(chat) || isSecret(chat) ? undefined : reactionBar(store, pane.acc, pane.jid, m),
        });
        followMenu(store.ui, this.renderRoot, e.detail.key);
        if (!failed) viewsLater(store, pane.acc, this.#chatOf(pane), m);
    }
}

/** A secret chat carries words alone, as its chat's composer says (`textOnly`). */
function paneTextOnly(store: Store | null, pane: ThreadPane): boolean {
    const row = store?.state.chats.find((c) => c.acc === pane.acc && c.jid === pane.jid);
    return !!row && isSecret(row);
}

/** The reply picked in the thread, over the field: "Reply to NAME" and its words. */
function threadBanner(store: Store, pane: ThreadPane): ComposerBanner | null {
    const r = threads(store).reply;
    if (!r) return null;
    const names = authors(store).names(pane.acc, pane.jid);
    let who = t('You');
    if (!r.outgoing) who = authorOf(names, r.author) || shortJid(pane.jid);
    return { title: t('Reply to {who}', { who }), body: r.body.split('\n')[0] ?? '', cancel: t('Cancel reply') };
}

/** Ctrl+Up / Ctrl+Down in the thread's field, as the chat's own (`replyStep`): the reply through the thread's rows. */
function threadReplyStep(store: Store, e: CustomEvent<{ older: boolean }>): void {
    const th = threads(store);
    const h = th.history.state;
    const current = th.reply?.key ?? '';
    const next = replyStep(h.messages, current, e.detail.older);
    if (next === undefined) return;
    e.preventDefault();
    if (next === null) return th.cancelReply();
    if (keyOf(next) === current) {
        if (!h.olderExhausted) th.history.loadOlder();
        return;
    }
    th.replyTo(next);
    th.history.flash(keyOf(next));
}

/** Long words at Send in a thread, asked about as the chat's are (chat-view.ts `#composeLong`). */
async function sendLong(store: Store, pane: ThreadPane, detail: MentionsDetail): Promise<void> {
    const th = threads(store);
    const words = th.text;
    // The pane may show another thread, or none, once the question is answered.
    const still = () => !!th.pane && th.text === words && th.pane.acc === pane.acc && th.pane.jid === pane.jid && th.pane.thread === pane.thread;
    const way = await askLongWay(store, pane.acc, detail.body, 0, withheld(store, pane.acc, pane.jid, 'attach'));
    if (!way || !still()) return;
    if (way === 'file' && (await heldBackNow(store, pane.acc, pane.jid, 'attach'))) return;
    if (way === 'file' && !th.tray.length && !(await askPlainRoomFiles(store, pane.acc, pane.jid, 1))) return;
    if (still()) th.send(detail.mentions, detail.body, way === 'message' ? undefined : way, detail.original);
}

/**
 * The thread's composer: the pane's own where the pane covers the chat
 * (narrow), the one under the chat and the thread on a wide window while
 * the thread is its target (chat-view.ts). Its words, reply and files are
 * the thread's (state/threads.ts), never the chat's draft.
 */
export function threadComposer(store: Store, staged: Record<string, StageView>) {
    const th = threads(store);
    const pane = th.pane;
    if (!pane) return nothing;
    const row = store.state.chats.find((c) => sameChat(c, pane.acc, pane.jid));
    const gate = row && roomModeGate(row);
    if (gate) return gate;
    const clear = !!row && isClearRoom(store, pane.acc, row);
    const noFiles = withheld(store, pane.acc, pane.jid, 'attach');
    // A field of its own for each thread: nothing the last one's held -- its
    // words, a mention picked, an Enter pending -- carries over to another.
    return keyed(`${pane.acc}\n${pane.jid}\n${pane.thread}`, html`<aim-composer
        class="thread-composer"
        .placeholder=${t('Reply in thread')}
        .note=${noFiles && th.tray.length ? withheldText('attach') : clear ? t('Not end-to-end encrypted') : ''}
        .value=${live(th.text)}
        .banner=${threadBanner(store, pane)}
        .tray=${th.tray}
        .staged=${staged}
        .pictures=${pictureEdit(store)}
        @edit-tray=${(e: CustomEvent<{ id: string }>) => void pictureEdit(store)?.edit(pane.acc, pane.jid, th.tray, e.detail.id)}
        ?textOnly=${paneTextOnly(store, pane)}
        ?noFiles=${noFiles}
        .clipboardImage=${store.clipboardImage()}
        @attach=${(e: CustomEvent<{ files: File[]; dropped?: boolean }>) => {
            // The chat's composer does not get these too.
            e.stopPropagation();
            th.attach(e.detail.files);
        }}
        @paste-unreadable=${() => store.ui.toast(t('The pasted file could not be read. Copy it again.'), 5000)}
        @unattach=${(e: CustomEvent<{ id: string }>) => th.unattach(e.detail.id)}
        @restage=${(e: CustomEvent<{ id: string }>) => th.restage(e.detail.id)}
        @view-tray=${(e: CustomEvent<{ id: string }>) => tapTray(store, threads(store).tray, e.detail.id, pane.acc)}
        .lock=${null}
        .hold=${sendHold(store, pane.acc)}
        .sendGate=${() => askOfflineSend(store, pane.acc)}
        .fileGate=${async (n: number) => !(await heldBackNow(store, pane.acc, pane.jid, 'attach')) && askPlainRoomFiles(store, pane.acc, pane.jid, n)}
        ?sendMenu=${holdsPicture(th.tray)}
        @send-menu=${(e: CustomEvent<SendMenuDetail>) => {
            e.stopPropagation();
            const { x, y, send } = e.detail;
            if (holdsJpeg(th.tray)) store.ui.toast('');
            store.ui.menu({
                x,
                y,
                items: [
                    { label: t('Send as a file'), icon: 'attachFile', run: () => send({ original: true }) },
                    ...(holdsJpeg(th.tray)
                        ? [
                              {
                                  label: t('Send as JPEG'),
                                  icon: 'image' as const,
                                  run: () => {
                                      takeJpegs(th, th.tray);
                                      send({});
                                  },
                              },
                          ]
                        : []),
                ],
            });
        }}
        ?doubleEnter=${doubleEnter(store)}
        ?newlineEnter=${newlineEnter(store)}
        .mentionSource=${mentionSource(store, pane.acc, pane)}
        @draft-input=${(e: CustomEvent<{ text: string }>) => th.setText(e.detail.text)}
        @compose=${(e: CustomEvent<MentionsDetail>) => {
            e.stopPropagation();
            th.send(e.detail?.mentions, e.detail?.body, undefined, e.detail?.original);
        }}
        .longAt=${paneTextOnly(store, pane) ? 0 : longThreshold(learnedLimit(pane.acc))}
        @long-compose=${(e: CustomEvent<MentionsDetail>) => {
            e.stopPropagation();
            const asked = sendLong(store, pane, e.detail);
            e.detail.until?.(asked);
        }}
        @cancel-banner=${(e: Event) => {
            e.stopPropagation();
            th.cancelReply();
        }}
        @reply-step=${(e: CustomEvent<{ older: boolean }>) => {
            e.stopPropagation();
            threadReplyStep(store, e);
        }}
    ></aim-composer>`);
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-thread-pane': AimThreadPane;
    }
}
