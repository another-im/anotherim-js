import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { chatAcc, chatKey, messageAttachments, messageCall, messagePreview, type ChatEntry, type Message } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { byPin, chatActions, isListed, matchesFilter, presenceTone, roomStatusLine, selfFirst } from '../state/chat-actions.js';
import { accountsState, stateText, stateTone } from '../state/accounts.js';
import { asDate, clock, shortJid } from './format.js';
import { formatLocale, t, tn } from '../i18n/index.js';
import { isSelfChat } from '../state/self-chat.js';
import { isPm, pmNick, pmRoomName } from '../state/muc-pm.js';
import { blocking } from '../state/blocking.js';
import { draftShown, drafts } from '../state/drafts.js';
import { stampMs } from '../state/draft-sync.js';
import { isMuted } from '../state/mute.js';
import { mutedMark } from './quiet-actions.js';
import { icon } from './icon.js';
import { menuItems, openMenu } from './menus.js';
import { ownPresence } from '../state/own-presence.js';
import { preferences } from '../state/preferences.js';
import './presence-sheet.js';
import { showText } from '../state/peer-presence.js';
import { chatRowStyles } from './chat-row-styles.js';
import { sharedStyles } from './shared-styles.js';
import './avatar.js';
import './window-controls.js';
import './room-invites-card.js';
import './delivery-banner.js';
import './message-hits.js';
import './chat-picker.js';
import { seenShow } from '../state/idle.js';
import { unreadTotal } from '../state/unread.js';
import { typing, typingText } from '../state/typing.js';
import { typingDots, typingStyles } from './typing-dots.js';
import { subscriptionRequests } from '../state/requests.js';

/** How long a finger has to stay down for the row menu (Qt's press-and-hold). */
const LONG_PRESS_MS = 500;

/**
 * The corner of a chat-list row, in the old app's words (CHATLIST.md §4):
 * `just now` under a minute, `N mins ago` under an hour, the time the same
 * day, the day this year, else the date. `now` is for the tests; the clock
 * otherwise. `Stamp.brief` on the Qt side.
 */
export function rowStamp(ts: number, now = Date.now()): string {
    if (!ts) return '';
    const then = asDate(ts);
    const age = now - then.getTime();
    if (age >= 0 && age < 60_000) return t('just now');
    if (age >= 0 && age < 3_600_000) {
        const mins = Math.floor(age / 60_000);
        return mins === 1 ? t('1 min ago') : t('{n} mins ago', { n: mins });
    }
    const ref = new Date(now);
    if (then.toDateString() === ref.toDateString()) return clock(ts);
    const shape: Intl.DateTimeFormatOptions =
        then.getFullYear() === ref.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' };
    return new Intl.DateTimeFormat(formatLocale(), shape).format(then);
}

/** The media kind a glyph stands for in the preview, `''` for words alone (`ChatListModel::previewKindOf`). */
export type PreviewKind = 'image' | 'video' | 'voice' | 'file' | '';

/**
 * The newest message in the row's three parts (CHATLIST.md §4): who said it
 * ("Me:", a room-mate's nick, nothing for the 1:1 peer or a call), the
 * media kind whose glyph stands for it, and the words after them -- the
 * caption alone under a glyph, a file's name (the one thing its glyph
 * cannot say), else the line `messagePreview` would give without its prefix.
 */
export function previewParts(m: Message, groupchat: boolean): { lead: string; kind: PreviewKind; words: string } {
    const call = messageCall(m);
    let lead = '';
    if (!call) {
        if (m.is_outgoing) lead = t('Me:');
        else if (groupchat) {
            const nick = m.nick || (m.from_jid ?? '').split('/')[1] || '';
            if (nick) lead = t('{who}:', { who: nick });
        }
    }
    let kind: PreviewKind = '';
    const attachments = m.retracted || m.content?.type !== 'media' ? [] : messageAttachments(m);
    if (attachments.length === 1) {
        const a = attachments[0]!;
        if (a.kind === 'voice') kind = 'voice';
        else if (a.kind === 'video_note' || a.type === 'video' || (a.mime ?? '').startsWith('video/')) kind = 'video';
        else if (a.type === 'image') kind = 'image';
        else kind = 'file';
    }
    let words: string;
    if (kind) {
        words = (m.content?.caption ?? '').replace(/\s+/g, ' ').trim();
        if (!words && kind === 'file') words = attachments[0]!.name ?? '';
        if (words && (m.forward_author || m.forward_from)) words = t('Forwarded: {text}', { text: words });
    } else {
        // The line without its prefix: neither ours nor a room's, to the
        // preview, so nobody is named twice.
        words = messagePreview({ ...m, is_outgoing: false }, false);
    }
    return { lead, kind, words };
}

/**
 * Our own newest message's delivery, folded as the bubble folds it
 * (`message-row.ts` `#status`, `ChatPage.fmtStatus`): `''` for a peer's
 * message, a tombstone, a call, or no message.
 */
export function tickStatus(m: Message | undefined): '' | 'pending' | 'failed' | 'sent' | 'delivered' | 'read' {
    if (!m || !m.is_outgoing || m.retracted || messageCall(m)) return '';
    const server = m.server_status ?? '';
    const remote = m.remote_status ?? '';
    if (server === 'failed') return 'failed';
    if (server !== '') return 'pending';
    if (remote === 'read') return 'read';
    return remote === 'delivered' ? 'delivered' : 'sent';
}

/**
 * The conversation list: the backend's `chatlist` rows, newest first, with the
 * unread count and a search box over the names.
 *
 * The rows are the account in front's alone, as Telegram switches between
 * several accounts (chatActions.visible); `chats` holds every account's, and
 * a row is (account, JID) throughout -- its picture, draft, block and the
 * menu go by the row's own account. Who is typing takes the place of the
 * row's preview, as in Telegram (the user, 2026-10-12: "let's move typing
 * notification to header bar and in chat list just same as Telegram",
 * which overrules 2026-10-05's "Typing indicator in chat list (left panel)
 * should not happen"). The header is the account in front's, and its menu
 * switches to another.
 *
 * The rows are the backend's order, not ours -- `chatlist <Item>` republishes a
 * whole row whenever anything about it changes, so the list is re-sorted on
 * arrival rather than recomputed from messages. That includes an edit,
 * retraction or delivery mark on the newest message, which the row carries
 * whole as `last_message` and previews under the name; a chat with no history
 * shows its JID there instead.
 *
 * Only the conversations are rows (CHATLIST.md §2, `isListed`): the roster's
 * untouched contacts, the rooms we left and the chats the user closed are
 * the picker's. Each row wears the old app's indicators (§4): the group
 * glyph after a room's name, the relative time, "Me:" or the nick and the
 * media glyph ahead of the words, the ticks on our own newest message, one
 * state glyph (star, bell, crossed bell), the badge, and a person's
 * presence as a dot on the avatar.
 *
 * With a `store` it is the whole of `ConversationsPage.qml`'s list: the row
 * menu opens here (with the room's status line, which only the row knows),
 * the order follows the chosen sort, and a room's title is coloured by where
 * its join stands. Without one -- the view tests -- it is only the rows, and
 * a right-click is reported as `row-menu` for the shell to answer.
 */
@customElement('aim-chat-list')
export class AimChatList extends LitElement {
    static override styles = [
        sharedStyles,
        chatRowStyles,
        typingStyles,
        css`
            :host {
                position: relative;
                display: flex;
                flex-direction: column;
                width: var(--list-width);
                flex: 0 0 auto;
                background: var(--surface);
                border-right: var(--hairline-width) solid var(--hairline);
                min-height: 0;
            }

            /* The account, "Chats" and the compose tool on one row at the
               chat header's height, the search field under it. */
            /* 6px over and under the title line, as the chat's header has
               it, so the two are one height while the search is put away. */
            header {
                padding: 6px var(--list-gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            /* The window buttons (window-controls.ts): the start's always
               here, the leftmost bar; the end's only while the list fills
               the window (one pane, app-shell.ts), else the chat's. */
            header .find {
                margin-inline-start: auto;
            }

            @media (min-width: 721px) {
                aim-window-controls[side='end'] {
                    display: none;
                }
            }

            /* Our avatar, name and presence as one button, then the burger
               and the pencil at the far end (ChatListHeader.qml). */
            /* Scoped to the header: a row's name line is a .title too
               (chat-row-styles.ts), and this rule once reached it -- an
               8px margin under every name, then, for a day, a 38px
               min-height that pushed each preview 30px down. */
            /* Under macOS's overlay title bar the traffic lights float over
               this row's start, the window's top left at every width: it
               starts --traffic-lights in (window-frame.ts), none in full
               screen. */
            header .title {
                display: flex;
                align-items: center;
                gap: 4px;
                min-height: calc(var(--header-height) - 14px);
                padding-left: max(0px, calc(var(--traffic-lights, 0px) - var(--list-gutter)));
            }

            /* With the app's own title bar the button keeps to its content
               and the rest of the row drags the window (window-frame.ts). */
            .me {
                flex: var(--csd-flex, 1);
                min-width: 0;
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 2px 6px 2px 2px;
                border: 0;
                border-radius: var(--radius-card);
                background: transparent;
                color: var(--text-primary);
                font: inherit;
                text-align: left;
                cursor: pointer;
            }

            .me:hover,
            .me:focus-visible {
                background: var(--menu-hover);
            }

            .me .face {
                position: relative;
                flex: 0 0 auto;
                display: flex;
                line-height: 0;
            }

            .me .state {
                position: absolute;
                right: -1px;
                bottom: -1px;
                width: 11px;
                height: 11px;
                border-radius: 50%;
                border: 2px solid var(--surface);
                background: var(--text-dim);
            }

            /* What waits in the other accounts, on our picture's top corner,
               as Telegram marks its account switcher. */
            .me .others {
                position: absolute;
                top: -4px;
                right: -6px;
                min-width: 16px;
                height: 16px;
                padding: 0 4px;
                border-radius: 999px;
                border: 2px solid var(--surface);
                background: var(--accent);
                color: var(--text-on-accent);
                font-size: 10px;
                font-weight: 700;
                line-height: 12px;
                text-align: center;
            }

            .state--good {
                background: var(--positive) !important;
            }

            .state--busy {
                background: var(--warning) !important;
            }

            .state--bad {
                background: var(--negative) !important;
            }

            .heading {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
            }

            .heading strong {
                /* The condensed face: a JID-length name fits beside the buttons. */
                font-family: var(--font-narrow);
                font-weight: 400;
                font-size: var(--font-size-large);
                line-height: 1.2;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .heading .line {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
            }

            .heading .presence {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            /* The archive catch-up on connect (LIVENESS.md §4): a small ring
               right of the presence while the walk runs (the user,
               2026-09-28: "like a loading circle"). */
            .heading .spinner {
                margin-left: auto;
                width: 12px;
                height: 12px;
                flex: 0 0 auto;
                border-radius: 50%;
                border: 2px solid var(--hairline);
                border-top-color: var(--accent);
                animation: spin 0.9s linear infinite;
            }

            @keyframes spin {
                to {
                    transform: rotate(360deg);
                }
            }

            .heading .presence {
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
                line-height: 1.3;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .heading .presence--good {
                color: var(--positive);
            }

            .heading .presence--busy {
                color: var(--warning);
            }

            .heading .presence--bad {
                color: var(--negative);
            }

            /* The search box: one slim pill with the glass leading the text. */
            /* The search field and, at its right, the sort button (Signal's). */
            .search-row[hidden] {
                display: none;
            }

            .search-row {
                display: flex;
                align-items: center;
                gap: 4px;
                margin: 8px 0 2px;
            }

            .search-row .search-box {
                flex: 1 1 auto;
                min-width: 0;
            }

            .search-box {
                display: flex;
                align-items: center;
                gap: 8px;
                height: 32px;
                padding: 0 10px;
                border-radius: var(--radius-card);
                background: var(--field);
                color: var(--text-dim);
            }

            .search-box:focus-within {
                box-shadow: 0 0 0 2px var(--accent);
            }

            .search {
                flex: 1;
                min-width: 0;
                padding: 0;
                border: 0;
                background: transparent;
                color: var(--text-primary);
                font: inherit;
                outline: none;
            }

            .search::-webkit-search-cancel-button {
                cursor: pointer;
            }

            /* One scroller for the invitations, the rows and the message hits,
               so one flick carries them all (ConversationsPage.qml's
               header and footer). */
            .scroll {
                flex: 1;
                min-height: 0;
                overflow-y: auto;
                overflow-x: hidden;
                padding: 4px 0;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            /* The rows themselves are chat-row-styles.ts, shared with the
               message hits under them; the open chat's tint is this list's
               alone. */
            li[aria-current='true'] button.row,
            li[aria-current='true'] button.row:hover {
                background: var(--selection);
            }

            .empty {
                padding: 24px var(--list-gutter);
                color: var(--text-dim);
                text-align: center;
            }

            /* New chat as a floating button where the list is the whole
               screen (the shell's one-pane width), over the scroller's
               corner; the header's pencil does the same on a desk. */
            .fab {
                display: none;
                position: absolute;
                right: 16px;
                bottom: 16px;
                width: 52px;
                height: 52px;
                border-radius: 50%;
                background: var(--accent);
                color: var(--text-on-accent);
                box-shadow: var(--shadow-sheet);
                place-items: center;
                z-index: 2;
            }

            .fab:hover {
                background: var(--accent-deep);
            }

            @media (max-width: 720px) {
                .fab {
                    display: grid;
                }
            }

            /* The presence dot on the avatar's corner (CHATLIST.md §4),
               ringed in the surface so it reads over a photo. The box is a
               flex box so it is exactly the avatar: as a block it held the
               avatar inline, on a text baseline, and the descender room
               under it moved the dot down by a different amount per row
               (the user, 2026-09-28, with a screenshot: "they should be
               placed in one place for all contacts"). */
            .face {
                position: relative;
                flex: 0 0 auto;
                display: flex;
                line-height: 0;
            }

            .face .dot {
                position: absolute;
                right: -1px;
                bottom: -1px;
                width: 12px;
                height: 12px;
                border-radius: 50%;
                border: 2px solid var(--surface);
                background: var(--text-dim);
            }

            .dot--good {
                background: var(--positive) !important;
            }

            .dot--recent {
                background: var(--presence-recent) !important;
            }

            .dot--busy {
                background: var(--warning) !important;
            }

            .dot--bad {
                background: var(--negative) !important;
            }

            /* After the name: the room's people or the channel's tag. */
            .room-glyph {
                flex: 0 0 auto;
                display: inline-flex;
                color: var(--text-dim);
            }

            /* Ahead of the words: "Me:" or the nick, then the media kind's glyph. */
            .preview .lead {
                color: var(--text-dim);
            }

            /* A contact request's row (state/requests.ts): what it is
               about in the accent, where a message would be; a request
               from someone who also wrote is only a small mark. */
            .preview .asking {
                color: var(--accent);
            }

            .marks .asking {
                display: inline-flex;
                color: var(--text-dim);
            }

            .preview .media {
                display: inline-flex;
                vertical-align: -2px;
                margin-right: 3px;
            }

            /* The corner's marks: the ticks first, then one state glyph, then the badge. */
            .marks .tick,
            .marks .state {
                display: inline-flex;
            }

            /* Sent and delivered in the corner's own colour; the pair in
               the accent once read, as the bubble draws it. */
            .tick--read {
                color: var(--accent);
            }

            .tick--failed {
                color: var(--negative);
            }

            /* The row's account, when there is more than one: its local
               part in the smallest dim type, the whole JID on hover. */
            .acct {
                flex: 0 1 auto;
                min-width: 0;
                max-width: 40%;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                padding: 0 5px;
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
                line-height: 1.4;
            }
        `,
    ];

    @property({ attribute: false }) chats: ChatEntry[] = [];

    /** The open chat's JID; with `selectedAcc`, which row is tinted. */
    @property({ type: String }) selected = '';

    /** The open chat's account: a row is the open chat only when both match. */
    @property({ type: String }) selectedAcc = '';

    /**
     * The account in front, for the header and New chat. Each row goes by
     * its own `acc`; this stands in for a row that carries none.
     */
    @property({ type: String }) acc = '';

    /** Optional: what the menu, the sort and the cards need. */
    @property({ attribute: false }) store: Store | null = null;

    @state() private filter = '';
    /**
     * Whether the search field is out. It is hidden until the glass in the
     * header is pressed (the user, 2026-10-05: "in chat list, the search
     * bar, should be hidden by default"), and goes again on Escape or when
     * it loses the focus empty; a filter typed in keeps it out.
     */
    @state() private searching = false;

    #unsubscribe: (() => void) | undefined;
    #press: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | undefined;
    /** Set when a long press opened the menu, so the click that ends it opens no chat. */
    #swallowClick = false;
    #offAccounts: (() => void) | undefined;
    #offMe: (() => void) | undefined;
    #offPrefs: (() => void) | undefined;
    /** The other accounts' unread counts, on the header and in its menu. */
    #offUnread: (() => void) | undefined;
    #offTyping: (() => void) | undefined;
    #offRequests: (() => void) | undefined;
    /** A contact's dot moves with their idle time and no stanza to say so (state/idle.ts). */
    #minute: ReturnType<typeof setInterval> | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#minute ??= setInterval(() => this.requestUpdate(), 60_000);
    }

    override willUpdate(changed: Map<string, unknown>) {
        // The block list is loaded once the list draws an account's rows (NOTIFY.md §4).
        if ((changed.has('store') || changed.has('acc') || changed.has('chats')) && this.store) {
            const accs = new Set(this.chats.map((c) => chatAcc(c, this.acc)));
            if (this.acc) accs.add(this.acc);
            for (const acc of accs) if (acc) blocking(this.store).ensure(acc);
        }
        if (changed.has('store')) {
            this.#unsubscribe?.();
            this.#offAccounts?.();
            this.#unsubscribe = this.store ? chatActions(this.store).subscribe(() => this.requestUpdate()) : undefined;
            // The header's dot follows the account's connection.
            this.#offAccounts = this.store ? accountsState(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offMe?.();
            this.#offMe = this.store ? ownPresence(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offPrefs?.();
            this.#offPrefs = this.store ? preferences(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offUnread?.();
            this.#offUnread = this.store ? unreadTotal(this.store).subscribe(() => this.requestUpdate()) : undefined;
            // Who is typing takes the preview, and a contact typing or in
            // the chat is online: the dot follows (state/idle.ts).
            this.#offTyping?.();
            this.#offTyping = this.store ? typing(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offRequests?.();
            this.#offRequests = this.store ? subscriptionRequests(this.store).subscribe(() => this.requestUpdate()) : undefined;
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        this.#unsubscribe = undefined;
        this.#offAccounts?.();
        this.#offAccounts = undefined;
        this.#offMe?.();
        this.#offMe = undefined;
        this.#offPrefs?.();
        this.#offPrefs = undefined;
        this.#offUnread?.();
        this.#offUnread = undefined;
        this.#offTyping?.();
        this.#offTyping = undefined;
        this.#offRequests?.();
        this.#offRequests = undefined;
        clearInterval(this.#minute);
        this.#minute = undefined;
        this.#cancelPress();
    }


    /**
     * The header, ChatListHeader.qml's (the user, 2026-09-28: "instead of
     * 'Chats' should be your nickname or JID. instead of JID, should be
     * your presence status or just 'Online'. Account may be changed or
     * logged out clicking to avatar/name. Near pencil place the burger from
     * sidebar. Remove sidebar completely."): our avatar with the
     * connection's dot, our nickname or JID over our presence -- the status
     * text while connected, else the show in words, else the connection in
     * words -- as one button that opens the account menu (the other
     * accounts to switch to, the account's own items, Add an account, and
     * the app's settings); then the search glass and the pencil, whose menu
     * starts a chat or finds one (the user, 2026-10-10: "there should be two
     * icons, search and write"), the size of the chat header's tools.
     */
    #title() {
        const acc = this.acc;
        const store = this.store;
        const a = store ? accountsState(store) : null;
        const [state, enabled, known] = a ? [a.connState(acc), a.enabled(acc), a.known(acc)] : ['', true, false];
        const online = state === 'connected';
        const me = store ? ownPresence(store).of(acc) : null;
        const name = (store && ownPresence(store).name(acc)) || shortJid(acc);
        const line = !acc ? '' : !online ? stateText(state, enabled, known) : me?.status || showText(me?.show ?? 'available');
        // The dot: the show's colour while online (as a peer's), the connection's otherwise.
        const tone = online ? presenceTone(me?.show ?? 'available') || 'good' : stateTone(state, enabled, known);
        // What waits in the accounts not in front, as Telegram marks its account switcher.
        const others = store ? this.#othersUnread(store) : 0;
        return html`<div class="title" data-window-drag>
            <aim-window-controls side="start"></aim-window-controls>
            <button class="me" title=${`${acc} \u2014 ${line}`} @click=${this.#meMenu}>
                <span class="face">
                    <aim-avatar style="--size:36px" .acc=${acc} .jid=${acc} .name=${name}></aim-avatar>
                    <span class="state state--${tone}"></span>
                    ${others
                        ? html`<span class="others" title=${tn('{n} unread in your other accounts', '{n} unread in your other accounts', others)}
                              >${others > 99 ? '99+' : others}</span
                          >`
                        : nothing}
                </span>
                <span class="heading">
                    <strong>${acc ? name : t('Chats')}</strong>
                    <span class="line">
                        <span class="presence presence--${tone}">${line}</span>
                        ${a?.catchingUp(acc) ? html`<span class="spinner" role="img" aria-label=${t('Catching up on the archive')} title=${t('Catching up on the archive')}></span>` : nothing}
                    </span>
                </span>
                <span class="sr-only">${t('Accounts')}</span>
            </button>
            <button class="tool find" title=${t('Search')} aria-expanded=${this.#searchShown ? 'true' : 'false'} @click=${this.#openSearch}>
                ${icon('find', 18)}<span class="sr-only">${t('Search')}</span>
            </button>
            ${acc
                ? html`<button class="tool compose" title=${t('New chat')} aria-haspopup="menu" @click=${this.#composeMenu}>
                      ${icon('compose', 18)}<span class="sr-only">${t('New chat')}</span>
                  </button>`
                : nothing}
            <aim-window-controls side="end"></aim-window-controls>
        </div>`;
    }

    /**
     * The account menu from the name: our presence first (what a tap on
     * ChatListHeader.qml's own line opens, the PresencePopover), then a
     * switch to another account, then the account's own items (details,
     * connection info, XML console, remove), then add one (the shell's
     * sheet, asked for by event as the rail asked), and last the app's
     * settings: Notifications and Preferences (the `settings` menu).
     */
    #meMenu = (e: MouseEvent) => {
        const store = this.store;
        if (!store) return;
        const acc = this.acc;
        const r = (e.currentTarget as Element).getBoundingClientRect();
        const a = accountsState(store);
        const unread = unreadTotal(store);
        const items: MenuItem[] = [
            // Kept for the next bind when the link is down, so no gate on it.
            ...(acc ? [{ label: t('Set status…'), icon: 'edit' as const, run: () => store.ui.open('presence', { acc }) }] : []),
            // Every account, as Telegram lists them: its picture and name, the
            // one in front ticked, each other with what waits in it; picking
            // one brings it to the front, and the list becomes its chats.
            ...(store.state.accounts.length > 1
                ? store.state.accounts.map(
                      (x, i): MenuItem => ({
                          label: ownPresence(store).name(x) || shortJid(x),
                          avatar: { acc: x, jid: x, name: ownPresence(store).name(x) || shortJid(x) },
                          checked: x === acc,
                          badge: x === acc ? 0 : unread.of(x),
                          separator: i === 0 && acc !== '',
                          run: () => store.selectAccount(x),
                      }),
                  )
                : []),
            ...(acc ? menuItems('account', { acc }, store).map((it, i) => (i === 0 ? { ...it, separator: true } : it)) : []),
            // Last, under the account's own items (the user, 2026-10-02: "Add an account -> move down").
            {
                label: t('Add an account…'),
                icon: 'add',
                separator: true,
                run: () => this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true })),
            },
            ...menuItems('settings', {}, store).map((it, i) => (i === 0 ? { ...it, separator: true } : it)),
        ];
        const line = a.connState(acc) === 'connected' ? ownPresence(store).line(acc) : stateText(a.connState(acc), a.enabled(acc), a.known(acc));
        store.ui.menu({ x: r.left, y: r.bottom + 4, items, title: acc, subtitle: line });
    };

    /** The pencil's menu: New chat, then the `compose` menu (Saved messages, Join room, Find people, Invite). */
    #composeMenu = (e: MouseEvent) => {
        if (!this.store) return this.#newChat();
        const r = (e.currentTarget as Element).getBoundingClientRect();
        const items: MenuItem[] = [{ label: t('New chat…'), icon: 'compose', run: this.#newChat }, ...menuItems('compose', {}, this.store)];
        this.store.ui.menu({ x: r.right, y: r.bottom + 4, items });
    };

    /** The unread messages of every account but the one in front. */
    #othersUnread(store: Store): number {
        const unread = unreadTotal(store);
        return store.state.accounts.reduce((n, x) => (x === this.acc ? n : n + unread.of(x)), 0);
    }

    /**
     * The order of the list, from the button beside the search field, as
     * Signal for the Mac has its filter there (the user, 2026-10-05: "sort
     * by - should be like button here"): by last activity or by name, the
     * one in force ticked. The burger menu no longer carries it.
     */
    #sortMenu = (e: MouseEvent) => {
        const store = this.store;
        if (!store) return;
        const actions = chatActions(store);
        const r = (e.currentTarget as Element).getBoundingClientRect();
        store.ui.menu({
            x: r.right,
            y: r.bottom + 4,
            items: [
                { label: t('Sort by activity'), checked: actions.sort === 'activity', run: () => actions.setSort('activity') },
                { label: t('Sort by name'), checked: actions.sort === 'name', run: () => actions.setSort('name') },
            ],
        });
    };

    #newChat = () => {
        if (this.store) this.store.ui.open('new-chat', { acc: this.acc });
        else this.dispatchEvent(new CustomEvent('new-chat', { detail: { acc: this.acc }, bubbles: true, composed: true }));
    };

    override render() {
        const rows = this.#filtered();
        const many = this.#accounts(rows) > 1;
        return html`
            <header data-window-drag>
                ${this.acc ? this.#title() : nothing}
                <label class="sr-only" for="chat-filter">${t('Filter conversations')}</label>
                <div class="search-row" ?hidden=${!this.#searchShown}>
                    <div class="search-box">
                        ${icon('search', 18)}
                        <input
                            id="chat-filter"
                            class="search"
                            type="search"
                            placeholder=${t('Search')}
                            .value=${this.filter}
                            @input=${(e: Event) => this.#setFilter((e.target as HTMLInputElement).value)}
                            @keydown=${this.#filterKey}
                            @blur=${this.#searchBlur}
                        />
                    </div>
                    ${this.store
                        ? html`<button class="tool sort" title=${t('Sort chats')} @click=${this.#sortMenu}>
                              ${icon('sortLines', 22)}<span class="sr-only">${t('Sort chats')}</span>
                          </button>`
                        : nothing}
                </div>
            </header>
            <div class="scroll">
                ${this.store ? html`<aim-delivery-banner .store=${this.store}></aim-delivery-banner>` : nothing}
                ${this.store ? html`<aim-room-invites-card .store=${this.store} .acc=${this.acc}></aim-room-invites-card>` : nothing}
                ${rows.length
                    ? html`${this.store && this.filter ? html`<div class="section">${t('Chats')}</div>` : nothing}
                          <ul>
                              ${repeat(rows, (c) => chatKey(chatAcc(c, this.acc), c.jid), (c) => this.#row(c, many))}
                          </ul>`
                    : this.store && this.filter
                      ? nothing
                      : html`<p class="empty">${this.#emptyText()}</p>`}
                ${this.store
                    ? html`<aim-message-hits
                          .store=${this.store}
                          .acc=${this.acc}
                          .query=${this.filter}
                          .chatMatches=${rows.length}
                      ></aim-message-hits>`
                    : nothing}
            </div>
            ${this.acc
                ? html`<button class="fab" title=${t('New chat')} @click=${this.#newChat}>
                      ${icon('compose', 26)}<span class="sr-only">${t('New chat')}</span>
                  </button>`
                : nothing}
        `;
    }

    /**
     * The accounts the shown rows are of, by more than one of which each row
     * names its own: one since the list is the account in front's, but a
     * list given rows of several (a bare list with no store) still says so.
     */
    #accounts(rows: readonly ChatEntry[]): number {
        return new Set(rows.map((c) => chatAcc(c, this.acc))).size;
    }

    #row(c: ChatEntry, many: boolean) {
        const acc = chatAcc(c, this.acc);
        const self = isSelfChat(c, acc);
        const pm = isPm(c);
        // A private message is the occupant's in the room they are in: "nick · Room".
        const name = self ? t('Saved messages') : pm ? `${pmNick(c)} · ${pmRoomName(c)}` : c.name || shortJid(c.jid);
        const open = c.jid === this.selected && acc === (this.selectedAcc || this.acc);
        // A message this device could not read is never the preview (tacky
        // keeps it out of last_message; an older backend did not).
        const parts = c.last_message && !c.last_message.unreadable ? previewParts(c.last_message, c.groupchat) : { lead: '', kind: '' as PreviewKind, words: '' };
        const hasPreview = !!(parts.lead || parts.kind || parts.words);
        // A draft outranks the last message in the preview (NOTIFY.md §3): the
        // local words first, else what another device published.
        const local = this.store ? drafts(this.store).get(acc, c.jid) : null;
        const draftText = local?.text || c.draft || '';
        const draftAt = local?.text ? local.at : stampMs(c.draft_ts ?? '');
        // ...but not over a message that came after it, nor over one unread.
        const draft =
            !open && draftShown(draftText, draftAt, c.last_message?.timestamp ?? 0, c.unread) ? draftText.split('\n')[0] : '';
        // Who is typing outranks the draft and the message, as Telegram's
        // row has it; the time and the marks stay.
        const typed = this.store ? typingText(typing(this.store).who(acc, c.jid), c.groupchat) : '';
        const blocked = this.store && !c.groupchat ? blocking(this.store).isBlocked(acc, c.jid) : false;
        const muted = isMuted(c);
        const tone = c.groupchat && c.room_state ? `name--${c.room_state}` : '';
        const tick = tickStatus(c.last_message);
        // Asking to be a contact: answered from the bar in their chat, never here.
        const asking = !!this.store && !c.groupchat && subscriptionRequests(this.store).pending(acc, c.jid);
        const engaged = !!this.store && !c.groupchat && typing(this.store).engaged(acc, c.jid);
        const dot = c.groupchat || self || pm ? '' : presenceTone(seenShow(c.presence, c.idle_since, Date.now(), engaged));
        const media =
            parts.kind === 'image'
                ? icon('image', 14)
                : parts.kind === 'video'
                  ? icon('videoCam', 14)
                  : parts.kind === 'voice'
                    ? icon('mic', 14)
                    : parts.kind === 'file'
                      ? icon('insertDriveFile', 14)
                      : nothing;
        return html`<li aria-current=${open ? 'true' : 'false'}>
            <button
                class="row"
                @click=${() => {
                    if (this.#swallowClick) {
                        this.#swallowClick = false;
                        return;
                    }
                    this.#open(acc, c.jid);
                }}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    this.#cancelPress();
                    this.#menu(c, e.clientX, e.clientY);
                }}
                @pointerdown=${(e: PointerEvent) => this.#pressStart(c, e)}
                @pointermove=${(e: PointerEvent) => this.#pressMove(e)}
                @pointerup=${() => this.#cancelPress()}
                @pointercancel=${() => this.#cancelPress()}
            >
                <span class="face">
                    <aim-avatar
                        .acc=${acc}
                        .jid=${c.jid}
                        .nick=${pm ? pmNick(c) : ''}
                        .name=${pm ? pmNick(c) : name}
                        ?room=${c.groupchat}
                        .mark=${self ? 'bookmark' : ''}
                    ></aim-avatar>
                    ${dot ? html`<span class="dot dot--${dot}" data-presence=${c.presence ?? ''} title=${c.presence ?? ''}></span>` : nothing}
                </span>
                <span class="who">
                    <span class="line">
                        <span class="title">
                            <span class="name ${tone}">${name}</span>
                            ${c.groupchat ? html`<span class="room-glyph" title=${t('Room')}>${icon('group', 14)}</span>` : nothing}
                            ${pm
                                ? html`<span class="room-glyph pm-glyph" title=${t('Private message')}>${icon('chatBubble', 14)}</span>`
                                : nothing}
                            ${many && acc ? html`<span class="acct" title=${acc}>${acc.split('@')[0]}</span>` : nothing}
                            ${blocked ? html`<span class="kind kind--blocked" title=${t('Blocked')}>${icon('block', 11)}${t('Blocked')}</span>` : nothing}
                        </span>
                        <span class="when">${rowStamp(c.last_activity)}</span>
                    </span>
                    <span class="line">
                        <span class="preview">
                            ${typed
                                ? html`<span class="typing-line">${typingDots()}${typed}</span>`
                                : draft
                                  ? html`<span class="draft">${t('Draft:')}</span> ${draft}`
                                  : hasPreview
                                    ? html`${parts.lead ? html`<span class="lead">${parts.lead}</span> ` : ''}${parts.kind ? html`<span class="media">${media}</span>` : ''}${parts.words}`
                                    : asking
                                      ? html`<span class="asking">${t('wants to be a contact')}</span>`
                                      : c.jid}
                        </span>
                        <span class="marks">
                            ${asking && (hasPreview || draft || typed)
                                ? html`<span class="asking" title=${t('wants to be a contact')}>${icon('personAdd', 14)}</span>`
                                : nothing}
                            ${tick
                                ? html`<span class="tick tick--${tick}" title=${tickTitle(tick)}
                                      >${tick === 'pending' ? icon('schedule', 14) : tick === 'failed' ? icon('close', 14) : tick === 'sent' ? icon('check', 14) : icon('doneAll', 14)}</span
                                  >`
                                : nothing}
                            ${c.pinned
                                ? html`<span class="state pin" title=${t('Pinned')}>${icon('star', 15)}</span>`
                                : muted
                                  ? mutedMark(c)
                                  : c.groupchat && c.notify === 'all'
                                    ? html`<span class="state bell" title=${t('Notifies on every message')}>${icon('notifications', 14)}</span>`
                                    : nothing}
                            ${c.unread
                                ? html`<span class="badge ${c.unread_mentions ? 'badge--mention' : ''} ${muted ? 'badge--muted' : ''}"
                                      >${c.unread > 99 ? '99+' : c.unread}</span
                                  >`
                                : nothing}
                        </span>
                    </span>
                </span>
            </button>
        </li>`;
    }

    /**
     * With a store the rows are the controller's `visible`, so the keys that
     * step through the list (`state/keys.ts`) walk the same rows; without one
     * the list orders and narrows them itself.
     */
    #filtered(): ChatEntry[] {
        if (this.store) return chatActions(this.store).visible(this.chats, this.acc || this.store.state.activeAccount);
        const q = this.filter.trim().toLowerCase();
        const self = selfFirst(this.acc);
        const active = this.chats.filter(isListed).sort((a, b) => self(a, b) || byPin(a, b));
        if (!q) return active;
        return active.filter((c) => matchesFilter(c, q, this.acc));
    }

    /** Why the list is empty: the search, or no chat at all. */
    #emptyText(): string {
        if (this.filter && this.chats.some(isListed)) return t('Nothing matches.');
        return t('No conversations yet.');
    }

    #setFilter(text: string) {
        this.filter = text;
        if (this.store) chatActions(this.store).setFilter(text);
    }

    /** Esc empties the box before it does anything else (`ConversationsPage.qml`). */
    #filterKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || (!this.filter && !this.searching)) return;
        e.stopPropagation();
        e.preventDefault();
        // The first Escape empties the field, the next puts it away.
        if (this.filter) this.#setFilter('');
        else this.searching = false;
    };

    /** Out while opened or holding a filter; always without an account, which has no header line to open it from. */
    get #searchShown(): boolean {
        return !this.acc || this.searching || this.filter !== '';
    }

    #openSearch = async () => {
        if (this.#searchShown) {
            if (!this.filter) this.searching = false;
            else this.renderRoot.querySelector<HTMLInputElement>('input.search')?.focus();
            return;
        }
        this.searching = true;
        await this.updateComplete;
        this.renderRoot.querySelector<HTMLInputElement>('input.search')?.focus();
    };

    /** Put away when the focus leaves it empty; not while the sort button takes the press. */
    #searchBlur = (e: FocusEvent) => {
        if (this.filter) return;
        const to = e.relatedTarget as Element | null;
        if (to && this.renderRoot.querySelector('.search-row')?.contains(to)) return;
        this.searching = false;
    };

    /** The row menu, `ChatRowMenu.qml`: the room's status under its title. */
    #menu(c: ChatEntry, x: number, y: number) {
        const acc = chatAcc(c, this.acc);
        if (!this.store) {
            this.dispatchEvent(
                new CustomEvent('row-menu', { detail: { acc, jid: c.jid, x, y }, bubbles: true, composed: true }),
            );
            return;
        }
        const subtitle = roomStatusLine(c);
        openMenu(
            this.store,
            'chat-row',
            { acc, chat: c },
            { x, y },
            { title: c.name || c.jid, ...(subtitle ? { subtitle } : {}) },
        );
    }

    /*
     * Long-press, for touch: a finger has no right button, so holding it on a
     * row is the other way in to the same menu (the Qt row's second
     * TapHandler). Only a touch starts one -- a mouse has its right button --
     * and moving the finger far enough to be a scroll calls it off.
     */
    #pressStart(c: ChatEntry, e: PointerEvent) {
        this.#cancelPress();
        if (e.pointerType !== 'touch') return;
        const { clientX: x, clientY: y } = e;
        const timer = setTimeout(() => {
            this.#press = undefined;
            this.#swallowClick = true;
            this.#menu(c, x, y);
        }, LONG_PRESS_MS);
        this.#press = { timer, x, y };
    }

    #pressMove(e: PointerEvent) {
        const p = this.#press;
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) this.#cancelPress();
    }

    #cancelPress() {
        if (this.#press) clearTimeout(this.#press.timer);
        this.#press = undefined;
    }

    /** A row picked: `{ acc, jid }`, the row's own account. */
    #open(acc: string, jid: string) {
        this.dispatchEvent(new CustomEvent('open-chat', { detail: { acc, jid }, bubbles: true, composed: true }));
    }
}

/** The tick's tooltip, in the bubble's words. */
function tickTitle(tick: 'pending' | 'failed' | 'sent' | 'delivered' | 'read'): string {
    switch (tick) {
        case 'pending':
            return t('Sending');
        case 'failed':
            return t('Not sent');
        case 'delivered':
            return t('Delivered');
        case 'read':
            return t('Read');
        default:
            return t('Sent');
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-chat-list': AimChatList;
    }
}
