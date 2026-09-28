import { LitElement, css, html, nothing, svg, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { messageAttachments, messageCall, messagePreview, type ChatEntry, type Message } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { byPin, chatActions, isActive, presenceTone, roomStatusLine } from '../state/chat-actions.js';
import { accountsState, stateText, stateTone } from '../state/accounts.js';
import { voiceOf, voiceRowText } from '../state/group-calls.js';
import { asDate, clock, shortJid } from './format.js';
import { formatLocale, t } from '../i18n/index.js';
import { isSecretChat, resourceOf, rowTone } from '../state/secret-chats.js';
import { isSelfChat } from '../state/self-chat.js';
import { blocking } from '../state/blocking.js';
import { drafts } from '../state/drafts.js';
import { isMuted } from '../state/mute.js';
import { mutedMark } from './quiet-actions.js';
import { icon } from './icon.js';
import { menuItems, openMenu } from './menus.js';
import { ownPresence } from '../state/own-presence.js';
import { SHOW_TRAFFIC, preferences } from '../state/preferences.js';
import { shortBytes, traffic } from '../state/traffic.js';
import './presence-sheet.js';
import { showText } from '../state/peer-presence.js';
import { chatRowStyles } from './chat-row-styles.js';
import { sharedStyles } from './shared-styles.js';
import './avatar.js';
import './requests-card.js';
import './message-hits.js';
import './chat-picker.js';

/** How long a finger has to stay down for the row menu (Qt's press-and-hold). */
const LONG_PRESS_MS = 500;

/*
 * The three Material shapes the row needs that `icons.ts` does not carry:
 * `star` for a pinned chat, `notifications` for a room that rings on every
 * message, `insert_drive_file` for a file (CHATLIST.md §4). Same source and
 * licence as the rest; drawn as `icon()` draws them, `data-icon` included,
 * so a test can name them.
 */
const EXTRA_PATHS = {
    star: 'M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
    notifications:
        'M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z',
    insertDriveFile: 'M6 2c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6H6zm7 7V3.5L18.5 9H13z',
} as const;

function extraIcon(name: keyof typeof EXTRA_PATHS, size = 14): TemplateResult {
    return html`<svg class="icon" data-icon=${name} width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor">
        ${svg`<path d=${EXTRA_PATHS[name]}></path>`}
    </svg>`;
}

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
 * The rows are the backend's order, not ours -- `chatlist <Item>` republishes a
 * whole row whenever anything about it changes, so the list is re-sorted on
 * arrival rather than recomputed from messages. That includes an edit,
 * retraction or delivery mark on the newest message, which the row carries
 * whole as `last_message` and previews under the name; a chat with no history
 * shows its JID there instead.
 *
 * Only the conversations are rows (CHATLIST.md §2, `isActive`): the roster's
 * untouched contacts and the rooms we left are the picker's. Each row wears
 * the old app's indicators (§4): the group glyph after a room's name, the
 * relative time, "Me:" or the nick and the media glyph ahead of the words,
 * the ticks on our own newest message, one state glyph (star, bell, crossed
 * bell), the badge, and a person's presence as a dot on the avatar.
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
            header {
                padding: 6px var(--list-gutter) 8px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            /* Our avatar, name and presence as one button, then the burger
               and the pencil at the far end (ChatListHeader.qml). */
            /* Scoped to the header: a row's name line is a .title too
               (chat-row-styles.ts), and this rule once reached it -- an
               8px margin under every name, then, for a day, a 38px
               min-height that pushed each preview 30px down. */
            header .title {
                display: flex;
                align-items: center;
                gap: 4px;
                min-height: calc(var(--header-height) - 14px);
                margin-bottom: 8px;
            }

            .me {
                flex: 1;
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

            /* The traffic indicator: a mark lit while bytes move, the counts in the condensed face. */
            .heading .traffic {
                margin-left: auto;
                display: inline-flex;
                align-items: center;
                gap: 5px;
                flex: none;
                color: var(--text-dim);
                font-family: var(--font-narrow);
                font-size: var(--font-size-tiny);
                font-variant-numeric: tabular-nums;
                white-space: nowrap;
            }

            .heading .traffic .mark {
                width: 6px;
                height: 6px;
                border-radius: 50%;
                background: var(--accent);
                opacity: 0.25;
                transition: opacity 0.2s;
            }

            .heading .traffic .mark.on {
                opacity: 1;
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

            /* One scroller for the requests, the rows and the message hits,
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

            /* The pair in the text colour once read; pale (the corner's dim
               colour) while only delivered, as the bubble draws it. */
            .tick--read {
                color: var(--text-primary);
            }

            .tick--failed {
                color: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) chats: ChatEntry[] = [];

    @property({ type: String }) selected = '';

    /** The account the rows belong to, for their pictures. */
    @property({ type: String }) acc = '';

    /** Optional: what the menu, the sort and the cards need. */
    @property({ attribute: false }) store: Store | null = null;

    @state() private filter = '';

    #unsubscribe: (() => void) | undefined;
    #press: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | undefined;
    /** Set when a long press opened the menu, so the click that ends it opens no chat. */
    #swallowClick = false;
    #offAccounts: (() => void) | undefined;
    #offMe: (() => void) | undefined;
    #offTraffic: (() => void) | undefined;
    #offPrefs: (() => void) | undefined;
    /** The account whose traffic meter this list started, '' for none. */
    #trafficAcc = '';

    override willUpdate(changed: Map<string, unknown>) {
        // The block list is loaded once the list draws for an account (NOTIFY.md §4).
        if ((changed.has('store') || changed.has('acc')) && this.store && this.acc) blocking(this.store).ensure(this.acc);
        if (changed.has('store')) {
            this.#unsubscribe?.();
            this.#offAccounts?.();
            this.#unsubscribe = this.store ? chatActions(this.store).subscribe(() => this.requestUpdate()) : undefined;
            // The header's dot follows the account's connection.
            this.#offAccounts = this.store ? accountsState(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offMe?.();
            this.#offMe = this.store ? ownPresence(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offTraffic?.();
            this.#offTraffic = this.store ? traffic(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offPrefs?.();
            this.#offPrefs = this.store ? preferences(this.store).subscribe(() => this.requestUpdate()) : undefined;
        }
        this.#syncTraffic();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        this.#unsubscribe = undefined;
        this.#offAccounts?.();
        this.#offAccounts = undefined;
        this.#offMe?.();
        this.#offMe = undefined;
        this.#offTraffic?.();
        this.#offTraffic = undefined;
        this.#offPrefs?.();
        this.#offPrefs = undefined;
        if (this.store && this.#trafficAcc) traffic(this.store).stop(this.#trafficAcc);
        this.#trafficAcc = '';
        this.#cancelPress();
    }

    /**
     * The traffic meter runs only while it is on screen: this list drawn,
     * the account connected and the setting on (ChatListHeader.qml's
     * `running`). Off, tacky is asked nothing.
     */
    #syncTraffic(): void {
        const store = this.store;
        if (!store) return;
        const meter = traffic(store);
        const acc = this.acc;
        if (this.#trafficAcc && this.#trafficAcc !== acc) {
            meter.stop(this.#trafficAcc);
            this.#trafficAcc = '';
        }
        const on = !!acc && this.isConnected && accountsState(store).connState(acc) === 'connected' && preferences(store).get(SHOW_TRAFFIC) !== '0';
        if (on && !meter.running(acc)) {
            meter.start(acc);
            this.#trafficAcc = acc;
        } else if (!on && acc && meter.running(acc)) {
            meter.stop(acc);
            this.#trafficAcc = '';
        }
    }

    /** The link's traffic, right of the presence line: a mark lit while bytes move, and the counts. */
    #traffic(online: boolean) {
        const store = this.store;
        if (!store || !online || !this.acc || preferences(store).get(SHOW_TRAFFIC) === '0') return nothing;
        const s = traffic(store).of(this.acc);
        if (!s.known) return nothing;
        return html`<span class="traffic" title=${t('Network traffic: received and sent')}>
            <span class="mark ${s.active ? 'on' : ''}"></span>
            <span>\u2193 ${shortBytes(s.rx)}</span>
            <span>\u2191 ${shortBytes(s.tx)}</span>
        </span>`;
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
     * accounts to switch to, Add an account, then the account's own items);
     * then the burger that was the rail's, and the pencil.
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
        return html`<div class="title">
            <button class="me" title=${`${acc} \u2014 ${line}`} @click=${this.#meMenu}>
                <span class="face">
                    <aim-avatar style="--size:36px" .acc=${acc} .jid=${acc} .name=${name}></aim-avatar>
                    <span class="state state--${tone}"></span>
                </span>
                <span class="heading">
                    <strong>${acc ? name : t('Chats')}</strong>
                    <span class="line">
                        <span class="presence presence--${tone}">${line}</span>
                        ${this.#traffic(online)}
                    </span>
                </span>
                <span class="sr-only">${t('Accounts')}</span>
            </button>
            <button class="tool burger" title=${t('Settings')} @click=${this.#appMenu}>
                ${icon('moreHoriz', 18)}<span class="sr-only">${t('Settings')}</span>
            </button>
            ${acc
                ? html`<button class="tool compose" title=${t('New chat')} @click=${this.#newChat}>
                      ${icon('edit', 18)}<span class="sr-only">${t('New chat')}</span>
                  </button>`
                : nothing}
        </div>`;
    }

    /**
     * The account menu from the name: our presence first (what a tap on
     * ChatListHeader.qml's own line opens, the PresencePopover), then a
     * switch to another account, add one (the shell's sheet, asked for by
     * event as the rail asked), then the account's own items (details,
     * enable, remove).
     */
    #meMenu = (e: MouseEvent) => {
        const store = this.store;
        if (!store) return;
        const acc = this.acc;
        const r = (e.currentTarget as Element).getBoundingClientRect();
        const others = store.state.accounts.filter((x) => x !== acc);
        const a = accountsState(store);
        const items = [
            // Kept for the next bind when the link is down, so no gate on it.
            ...(acc ? [{ label: t('Set status…'), icon: 'edit', run: () => store.ui.open('presence', { acc }) }] : []),
            ...others.map((x, i) => ({
                label: t('Switch to {account}', { account: x }),
                separator: i === 0 && acc !== '',
                run: () => store.selectAccount(x),
            })),
            {
                label: t('Add an account…'),
                icon: 'add',
                separator: others.length > 0,
                run: () => this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true })),
            },
            ...(acc ? menuItems('account', { acc }, store).map((it, i) => (i === 0 ? { ...it, separator: true } : it)) : []),
        ];
        const line = a.connState(acc) === 'connected' ? ownPresence(store).line(acc) : stateText(a.connState(acc), a.enabled(acc), a.known(acc));
        store.ui.menu({ x: r.left, y: r.bottom + 4, items, title: acc, subtitle: line });
    };

    /** The app menu, from the burger: what the rail's "…" opened. */
    #appMenu = (e: MouseEvent) => {
        if (!this.store) return;
        const r = (e.currentTarget as Element).getBoundingClientRect();
        this.store.ui.menu({ x: r.right, y: r.bottom + 4, items: menuItems('app', {}, this.store) });
    };

    #newChat = () => {
        if (this.store) this.store.ui.open('new-chat', { acc: this.acc });
        else this.dispatchEvent(new CustomEvent('new-chat', { detail: { acc: this.acc }, bubbles: true, composed: true }));
    };

    override render() {
        const rows = this.#filtered();
        return html`
            <header>
                ${this.acc ? this.#title() : nothing}
                <label class="sr-only" for="chat-filter">${t('Filter conversations')}</label>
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
                    />
                </div>
            </header>
            <div class="scroll">
                ${this.store ? html`<aim-requests-card .store=${this.store} .acc=${this.acc}></aim-requests-card>` : nothing}
                ${rows.length
                    ? html`${this.store && this.filter ? html`<div class="section">${t('Chats')}</div>` : nothing}
                          <ul>
                              ${repeat(rows, (c) => c.jid, (c) => this.#row(c))}
                          </ul>`
                    : this.store && this.filter
                      ? nothing
                      : html`<p class="empty">${this.filter && this.chats.some(isActive) ? t('Nothing matches.') : t('No conversations yet.')}</p>`}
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
                      ${icon('edit', 24)}<span class="sr-only">${t('New chat')}</span>
                  </button>`
                : nothing}
        `;
    }

    #row(c: ChatEntry) {
        const self = isSelfChat(c, this.acc);
        const name = self ? t('Saved messages') : c.name || shortJid(c.jid);
        const parts = c.last_message ? previewParts(c.last_message, c.groupchat) : { lead: '', kind: '' as PreviewKind, words: '' };
        const hasPreview = !!(parts.lead || parts.kind || parts.words);
        // A draft outranks the last message in the preview (NOTIFY.md §3): the
        // local words first, else what another device published.
        const draftText = this.store ? drafts(this.store).get(this.acc, c.jid).text || c.draft || '' : c.draft || '';
        const draft = draftText && c.jid !== this.selected ? draftText.split('\n')[0] : '';
        const blocked = this.store && !c.groupchat ? blocking(this.store).isBlocked(this.acc, c.jid) : false;
        const muted = isMuted(c);
        const tone = isSecretChat(c) ? `name--${rowTone(c)}` : c.groupchat && c.room_state ? `name--${c.room_state}` : '';
        // "N in voice" with the speaker, or a quiet voice channel's kind (GROUPCALLS.md §2.4).
        const voice = c.groupchat ? voiceRowText(voiceOf(c).count, voiceOf(c).kind) : '';
        const tick = tickStatus(c.last_message);
        const dot = c.groupchat || self ? '' : presenceTone(c.presence);
        const media =
            parts.kind === 'image'
                ? icon('image', 14)
                : parts.kind === 'video'
                  ? icon('videoCam', 14)
                  : parts.kind === 'voice'
                    ? icon('mic', 14)
                    : parts.kind === 'file'
                      ? extraIcon('insertDriveFile')
                      : nothing;
        return html`<li aria-current=${c.jid === this.selected ? 'true' : 'false'}>
            <button
                class="row"
                @click=${() => {
                    if (this.#swallowClick) {
                        this.#swallowClick = false;
                        return;
                    }
                    this.#open(c.jid);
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
                    <aim-avatar .acc=${this.acc} .jid=${c.jid} .name=${name} ?room=${c.groupchat} .mark=${self ? 'bookmark' : ''}></aim-avatar>
                    ${dot ? html`<span class="dot dot--${dot}" data-presence=${c.presence ?? ''} title=${c.presence ?? ''}></span>` : nothing}
                </span>
                <span class="who">
                    <span class="line">
                        <span class="title">
                            <span class="name ${tone}">${name}</span>
                            ${c.kind === 'muc3'
                                ? html`<span class="kind" title=${t('Channel')}>${icon('tag', 11)}${t('Channel')}</span>`
                                : c.groupchat
                                  ? html`<span class="room-glyph" title=${t('Room')}>${icon('group', 14)}</span>`
                                  : nothing}
                            ${isSecretChat(c) ? html`<span class="kind kind--secret" title=${t('Secret chat')}>${icon('lock', 11)}${t('Secret')}</span>` : nothing}
                            ${blocked ? html`<span class="kind kind--blocked" title=${t('Blocked')}>${icon('block', 11)}${t('Blocked')}</span>` : nothing}
                        </span>
                        <span class="when">${rowStamp(c.last_activity)}</span>
                    </span>
                    <span class="line">
                        <span class="preview">
                            ${draft
                                ? html`<span class="draft">${t('Draft:')}</span> ${draft}`
                                : html`${voice ? html`<span class="voice">${icon('volumeUp', 12)}${voice}</span>` : nothing}${voice && hasPreview ? ' · ' : ''}${voice && !hasPreview
                                      ? ''
                                      : hasPreview
                                        ? html`${parts.lead ? html`<span class="lead">${parts.lead}</span> ` : ''}${parts.kind ? html`<span class="media">${media}</span>` : ''}${parts.words}`
                                        : isSecretChat(c)
                                          ? resourceOf(c.jid)
                                          : c.jid}`}
                        </span>
                        <span class="marks">
                            ${tick
                                ? html`<span class="tick tick--${tick}" title=${tickTitle(tick)}
                                      >${tick === 'pending' ? icon('schedule', 14) : tick === 'failed' ? icon('close', 14) : tick === 'sent' ? icon('check', 14) : icon('doneAll', 14)}</span
                                  >`
                                : nothing}
                            ${c.pinned
                                ? html`<span class="state pin" title=${t('Pinned')}>${extraIcon('star', 15)}</span>`
                                : muted
                                  ? mutedMark(c)
                                  : c.groupchat && c.notify === 'all'
                                    ? html`<span class="state bell" title=${t('Notifies on every message')}>${extraIcon('notifications')}</span>`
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
        if (this.store) return chatActions(this.store).visible(this.chats);
        const q = this.filter.trim().toLowerCase();
        const active = this.chats.filter(isActive).sort(byPin);
        if (!q) return active;
        return active.filter((c) => (c.name ?? '').toLowerCase().includes(q) || c.jid.toLowerCase().includes(q));
    }

    #setFilter(text: string) {
        this.filter = text;
        if (this.store) chatActions(this.store).setFilter(text);
    }

    /** Esc empties the box before it does anything else (`ConversationsPage.qml`). */
    #filterKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || !this.filter) return;
        e.stopPropagation();
        e.preventDefault();
        this.#setFilter('');
    };

    /** The row menu, `ChatRowMenu.qml`: the room's status under its title. */
    #menu(c: ChatEntry, x: number, y: number) {
        if (!this.store) {
            this.dispatchEvent(
                new CustomEvent('row-menu', { detail: { jid: c.jid, x, y }, bubbles: true, composed: true }),
            );
            return;
        }
        const subtitle = roomStatusLine(c);
        openMenu(
            this.store,
            'chat-row',
            { acc: this.acc, chat: c },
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

    #open(jid: string) {
        this.dispatchEvent(new CustomEvent('open-chat', { detail: { jid }, bubbles: true, composed: true }));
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
