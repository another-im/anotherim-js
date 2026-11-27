import { channelGlyph, megolmGlyph } from './mls-channel.js';
import { channelOfRow, requiresMegolm } from '../protocol/mux-megolm.js';
import { mlsChannels, needsAppText } from '../state/mls-channels.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { cardPreview, chatAcc, chatKey, meLine, messageCall, mediaWord, messagePreview, previewKind, stickerWord, type ChatEntry, type Message, type PreviewKind, roomOf } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { byPin, chatActions, inRoom, isListed, matchesFilter, roomStatusLine, selfFirst } from '../state/chat-actions.js';
import { captchas } from '../state/captcha.js';
import { accountAppearance } from '../state/account-appearance.js';
import { accountColor, accountLabel } from '../state/account-color.js';
import { chatStyles } from '../state/chat-style.js';
import { profileStyles } from '../state/profile-styles.js';
import { destroyedRooms } from '../state/destroyed-rooms.js';
import { accountsState, stateText } from '../state/accounts.js';
import { asDate, clock, dayMonth, shortJid } from './format.js';
import { t, tc, tn } from '../i18n/index.js';
import { isSelfChat, selfMark, selfName, selfTitle } from '../state/self-chat.js';
import { isPm, pmNick, pmRoomName } from '../state/muc-pm.js';
import { blocking } from '../state/blocking.js';
import { draftShown, drafts } from '../state/drafts.js';
import { stampMs } from '../state/draft-sync.js';
import { isMuted, isMutedByUser } from '../state/mute.js';
import { muteEntry, notifyMark } from './quiet-actions.js';
import { icon, KIND_ICON, type IconName } from './icon.js';
import { below, menuItems, openMenu } from './menus.js';
import { chatSelection } from '../state/chat-selection.js';
import { batchItems, deleteBatch, pickedTargets, pinBatch, readBatch, workspaceEntry, workspaceMenu } from './chat-batch.js';
import { accountLine, accountMenuItems, onAccounts, soleAccount, viewMenuItems } from './account-menu.js';
import './drawer.js';
import { ownPresence } from '../state/own-presence.js';
import { ACCOUNT_LABELS, STATUS_DOTS, preferences } from '../state/preferences.js';
import './presence-sheet.js';
import { chatRowStyles, presenceWords } from './chat-row-styles.js';
import { cornerMark } from './corner-mark.js';
import { RowWindow } from './row-window.js';
import { sharedStyles } from './shared-styles.js';
import './avatar.js';
import './window-controls.js';
import './room-invites-card.js';
import './blocked-strangers-card.js';
import './delivery-banner.js';
import './message-hits.js';
import './chat-picker.js';
import { presenceDot } from '../state/presence-dot.js';
import { presenceDotMark } from './presence-dot.js';
import { unreadTotal } from '../state/unread.js';
import { typing, typingText } from '../state/typing.js';
import { typingDots, typingStyles } from './typing-dots.js';
import { subscriptionRequests } from '../state/requests.js';
import { directLockLabel, isMtproto, isMtprotoDirect, mtproto, mtprotoPeer, stateText as secretStateText } from '../state/mtproto.js';
import { hinted, NO_HINT, strangerAddress, strangerHint } from '../state/stranger-name.js';
import { gatewayContacts, gatewayEntry } from '../state/gateway-contacts.js';
import { networkName } from '../state/gateways.js';
import { gatewayChats } from '../state/gateway-chat.js';
import { addressStyles, addressTag, strangerGlyph } from './address-tag.js';
import { addListSearch } from './list-search.js';
import { searchBoxStyles } from './form-styles.js';
import { isSecret, lockLabel, secretName, secretPeer } from '../state/secret-chat.js';
import { secretListLine } from './secret-words.js';
import { kindLock, secretLockStyles } from './secret-lock.js';
import { experimentalBadge, experimentalBadgeStyles } from './mtproto-direct.js';
import { secretChats } from '../state/otr.js';
import { backMayChange, onRootLayer } from '../state/shell.js';
import { androidShell } from '../state/android-shell.js';
import { ACTION_PX, ListSwipe, neighbourTab, SCROLL_REST_MS, type RowTarget } from './row-swipe.js';
import { pageShift, TabPager } from './tab-pager.js';
import { pinEntry } from './contacts.js';
import { rowAddress } from './common-actions.js';
import { onMac, PinDrag, type PinDrop, type PinRow } from './pin-drag.js';
import { holdUntilLift } from './hold-until-lift.js';
import { channelName, isCategoryHead, isGhost, isLiveOccupant, isLiveVoice, isVoiceRow, type ListItem, type MuxCategoryHead, type MuxGhost, type MuxLiveOccupant, type MuxLiveVoice, type MuxVoiceRow, type PlacedRow } from '../protocol/mux.js';
import { liveChannelMenu } from './mux-voice.js';
import { gridCallElapsed } from '../state/ongoing-calls.js';
import { requiresMls } from '../protocol/mls-channel.js';
import { chatlistView, underTab } from '../state/chatlist-view.js';
import { workspaces, wsHue, type Workspace } from '../state/workspaces.js';
import './group-bar.js';
import { mux } from '../state/mux.js';
import { muxVoice } from '../state/mux-voice.js';
import { gridKey, groupCallGrid } from '../state/group-call-grid.js';
import { shownJid } from '../protocol/jid.js';
import { ListPull, REVEAL_AT, type PullEnd } from './list-pull.js';

/** How long a finger has to stay down for the row menu (Qt's press-and-hold). */
const LONG_PRESS_MS = 500;

/** How many of the next tab's rows its page beside a tab swipe draws: a tall screen's worth. */
const PEEK_ROWS = 24;

/** How long the pulled search row takes to settle after the lift. */
const SETTLE_MS = 160;

function reducedMotion(): boolean {
    return typeof matchMedia === 'function' && !!matchMedia('(prefers-reduced-motion: reduce)')?.matches;
}

/** One of a row's revealed buttons (row-swipe.ts): its kind, the menu's words for a reader, its short word, glyph and action. */
interface RowAction {
    kind: 'close' | 'mute' | 'pin';
    label: string;
    word: string;
    icon: IconName;
    run(): void;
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
        return tn('{n} min ago', '{n} mins ago', mins);
    }
    const ref = new Date(now);
    if (then.toDateString() === ref.toDateString()) return clock(ts);
    return dayMonth(then, then.getFullYear() !== ref.getFullYear());
}

export type { PreviewKind };

/**
 * The newest message in the row's parts (CHATLIST.md §4): who said it
 * ("Me:", a room-mate's nick, nothing for the 1:1 peer or a call), whether
 * it is a forward, the media kind whose glyph stands for it, and the words
 * after them -- the caption alone under a glyph, a file's name (the one
 * thing its glyph cannot say), else the line `messagePreview` would give
 * without its prefix. A forward is Telegram's arrow ahead of the words
 * rather than "Forwarded:" (the user, 2026-10-22).
 */
export function previewParts(m: Message, groupchat: boolean, own = ''): { lead: string; forwarded: boolean; kind: PreviewKind; words: string } {
    const call = messageCall(m);
    let lead = '';
    // An action (XEP-0245) names its sender in its own words: no lead.
    const action = !call && !m.retracted && !m.sticker && !cardPreview(m);
    // Our own action in a 1:1 by our name (`own`, M33), a room's by the nick.
    const me = action ? meLine(m, groupchat ? m.nick || (m.from_jid ?? '').split('/')[1] || '' : '', groupchat ? '' : own) : null;
    if (!call && me === null) {
        if (m.is_outgoing) lead = t('Me:');
        else if (groupchat) {
            const nick = m.nick || (m.from_jid ?? '').split('/')[1] || '';
            if (nick) lead = t('{who}:', { who: nick });
        }
    }
    const forwarded = !call && !m.retracted && !!(m.forward_author || m.forward_from);
    // A sticker is its word (its emoji, else "Sticker"), as a reply's quote
    // says it: its name is no caption to put under a picture's glyph.
    if (m.sticker && !m.retracted) return { lead, forwarded, kind: '', words: stickerWord(m) };
    const kind = previewKind(m);
    let words: string;
    if (kind) {
        // The caption, else what the file is: a picture's glyph and
        // "Picture" rather than its thumbnail (the user, 2026-10-25:
        // "because of image preview in chat list, there are inconsistent
        // height"), so every row keeps one height.
        words = (me ?? m.content?.caption ?? '').replace(/\s+/g, ' ').trim() || mediaWord(m, kind);
    } else {
        // The line without its prefix, nor the forward's mark, which the
        // glyph says: neither ours nor a room's, so nobody is named twice.
        // An action keeps the name found above, the room's nick included.
        words = messagePreview({ ...m, is_outgoing: false, forward_author: '', forward_from: '', ...(me !== null ? { me_text: me } : {}) }, false);
    }
    return { lead, forwarded, kind, words };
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
/**
 * Where this browser kept whether the search row was out until 0.9.0-beta7
 * ('1' out); read once into Show search bar (state/chatlist-view.ts
 * SHOW_SEARCH), which keeps it since.
 */
export { SEARCH_BAR_KEY } from '../state/chatlist-view.js';

@customElement('aim-chat-list')
export class AimChatList extends LitElement {
    static override styles = [
        sharedStyles,
        chatRowStyles,
        typingStyles,
        addressStyles,
        secretLockStyles,
        experimentalBadgeStyles,
        searchBoxStyles,
        css`
            /* A tab swipe's pages stay inside the list while they slide. */
            :host([data-tab-slide]) {
                overflow-x: clip;
            }

            /* The next tab's page, beside the list while a tab swipe drags
               it in (tab-pager.ts): its first rows as the list draws them,
               over the list's own box; only to be seen. */
            .peek {
                position: absolute;
                left: 0;
                right: 0;
                overflow: hidden;
                padding: 4px 0;
                pointer-events: none;
            }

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

            /* The whole row up to the tools is the button, with the app's
               own title bar too (the user, 2026-10-12: "it should be
               clickable along full width. now clickable only in nickname");
               a press on it that moves drags the window, as the header's
               padding around it does (window-drag.ts, forge #27). */
            .title.bare .spacer {
                flex: 1;
            }

            .me {
                flex: 1;
                min-width: 0;
                /* The height the account row's 36px picture gave it: the list's header stays the chat header's. */
                min-height: 40px;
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
                position: relative;
            }

            /* The chat header's name button's ways (chat-view.ts .who-button;
               the user, 2026-11-03: "unify all hover effects ... use like
               chat header bar"): no colour on a hover, the keyboard's focus
               keeps its mark, and what the row's tooltip said comes up as
               the header's popover, after the same half second. */
            .me:focus-visible {
                background: var(--menu-hover);
            }

            .me:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: -2px;
            }

            /* The ☰, and on its corner what waits in the accounts the list
               does not show, as Telegram marks its drawer's button. */
            .title .menu {
                position: relative;
            }

            /* One account (the user, 2026-11-26, 0.8's header): our
               picture with its dot leads the title button; the dot the
               one corner mark (corner-mark.ts) on a 36px picture. */
            .me .pic {
                --size: 36px;
                position: relative;
                flex: 0 0 auto;
                display: flex;
                line-height: 0;
            }

            /* A workspace's symbol on its colour, the rail's tile at 36px. */
            .me .pic.glyph {
                width: 36px;
                height: 36px;
                border-radius: 11px;
                place-items: center;
                display: grid;
                line-height: 1;
                font-size: 19px;
                font-family: var(--font-symbols);
                font-variant-emoji: text;
                color: var(--hue);
                background: color-mix(in srgb, var(--hue) 16%, transparent);
            }

            .me .pic .state {
                ${cornerMark}
                right: var(--corner-mark-offset);
                bottom: var(--corner-mark-offset);
                background: var(--text-dim);
                --dot-hole: var(--surface);
            }

            .me .pic .others {
                top: -4px;
                right: -6px;
            }

            .menu .others,
            .pic .others {
                position: absolute;
                top: -2px;
                right: -4px;
                min-width: 16px;
                height: 16px;
                padding: 0 4px;
                box-sizing: border-box;
                border-radius: 999px;
                border: var(--ring-width) solid var(--ring);
                background: var(--accent-fill);
                color: var(--text-on-accent);
                font-size: 10px;
                font-weight: 700;
                line-height: 14px;
                text-align: center;
            }

            /* One pencil: the floating one at phone width (.fab), the header's on a desk. */
            @media (max-width: 720px) {
                .title .compose {
                    display: none;
                }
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
                min-width: 0;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
                line-height: 1.3;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* The search box: the app's text field (form-styles.ts searchBoxStyles), the glass leading the words, the row's only thing. */
            .search-row[hidden] {
                display: none;
            }

            .search-row {
                display: flex;
                align-items: center;
                margin: 8px 0 2px;
            }

            .search-row .search-box {
                flex: 1 1 auto;
                min-width: 0;
                height: 32px;
            }

            /* Pulled out at the list's top (list-pull.ts): the row grows with
               the finger (--pull, 0..1, of its 42px; --pull-h that in whole
               pixels: 8 over the box, 2 under it, as when it is out) and the
               box grows in it, whole -- its edge and corners drawn at every
               height, never cut by the row. The box comes in from a quarter,
               its glass, words and cross over the last quarter, so neither is
               seen sliced. At 1 it is the row that stays out, to the pixel. */
            .search-row.pulling {
                height: var(--pull-h);
                margin: 0;
                overflow: hidden;
                align-items: flex-end;
            }

            .search-row.pulling .search-box {
                height: clamp(0px, calc(var(--pull-h) - 10px), 32px);
                margin-bottom: 2px;
                overflow: hidden;
                opacity: calc(var(--pull) * 2.5 - 0.6);
            }

            .search-row.pulling .search-box > * {
                opacity: calc(var(--pull) * 4 - 3);
            }

            /* Far enough: let go and it stays. Its edge in the accent, as
               the field's once the caret is in it, which the lift puts there. */
            .search-row.ready .search-box {
                border-color: var(--accent);
            }

            /* The engine's own clear button showed only while the field had
               the focus and words; the row's cross (.close-search) stands
               in its place, always (the user, 2026-11-04). */
            .search::-webkit-search-cancel-button {
                -webkit-appearance: none;
                appearance: none;
                display: none;
            }

            .search-box .close-search {
                display: grid;
                place-items: center;
                flex: 0 0 auto;
                width: 24px;
                height: 24px;
                margin-inline-end: -6px;
                padding: 0;
                border: 0;
                border-radius: 50%;
                background: transparent;
                color: var(--text-dim);
                cursor: pointer;
            }

            .search-box .close-search:hover {
                color: var(--text-primary);
                background: var(--menu-hover);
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

            /* Selection mode (state/chat-selection.ts): a picked row has the
               open chat's tint and a filled check on its picture's corner;
               the others an empty ring there; the open chat no tint of its
               own meanwhile, so the tint means picked. */
            li.picking[aria-current='true']:not(.picked) button.row {
                background: transparent;
            }

            li.picked button.row,
            li.picked button.row:hover {
                background: var(--selection);
            }

            .face .pick {
                position: absolute;
                left: -3px;
                bottom: -3px;
                width: 20px;
                height: 20px;
                box-sizing: border-box;
                border-radius: 50%;
                border: 2px solid var(--text-dim);
                background: var(--surface);
                color: var(--text-on-accent);
                display: grid;
                place-items: center;
            }

            li.picked .face .pick {
                border-color: var(--surface);
                background: var(--accent-fill);
            }

            /* The selection bar in the header's place: the cross, the count, the verbs. */
            header .title.selecting {
                gap: 2px;
            }

            .title.selecting .sel-count {
                flex: 1;
                min-width: 0;
                padding: 0 6px;
                font-weight: 600;
                color: var(--text-primary);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .title.selecting .sel-delete {
                color: var(--negative);
            }

            /* The list's sideways touch drags are the page's (row-swipe.ts):
               toward a row's start they switch to the next tag's tab, a row
               dragged toward its end slides over its Close, Mute and Pin
               and stays so. The list scrolls up and down as ever. */
            .scroll,
            ul.chats button.row {
                touch-action: pan-y;
            }

            ul.chats button.row {
                transition: transform 200ms cubic-bezier(0.33, 1, 0.68, 1);
            }

            @media (prefers-reduced-motion: reduce) {
                ul.chats button.row {
                    transition: none;
                }
            }

            ul.chats li {
                position: relative;
            }

            /* A MUX room in the list (the user, 2026-11-27: "mux chat list looks
               ugly, please do something else"; Discord's server, Telegram's
               forum): the room's row is a chat row -- its picture, its name, the
               room's newest message as the preview, the time, the rolled-up
               badge -- with a small chevron right after the name that folds its
               channels in and out; the row's tap still opens the lobby. The
               row's grid shares its columns and rows with the li (subgrid):
               picture | name | chevron | room | time over marks, the preview
               under the name across to the marks. */
            ul.chats li.mux-head {
                display: grid;
                grid-template-columns: auto minmax(0, max-content) auto minmax(0, 1fr) auto;
                grid-template-rows: auto auto;
                row-gap: 2px;
                column-gap: 0;
            }

            ul.chats li.mux-head button.row {
                grid-row: 1 / span 2;
                grid-column: 1 / -1;
                display: grid;
                grid-template-columns: subgrid;
                grid-template-rows: subgrid;
                gap: 2px 0;
                align-items: center;
                min-width: 0;
            }

            ul.chats li.mux-head button.row .face {
                grid-column: 1;
                grid-row: 1 / span 2;
                margin-inline-end: var(--list-gutter);
            }

            /* The first line's parts in the grid's columns; the second line whole under the name, to the end. */
            ul.chats li.mux-head button.row .who,
            ul.chats li.mux-head button.row .line:first-child {
                display: contents;
            }

            ul.chats li.mux-head button.row .line:last-child {
                grid-column: 2 / -1;
                grid-row: 2;
            }

            ul.chats li.mux-head button.row .title {
                grid-column: 2;
                grid-row: 1;
            }

            ul.chats li.mux-head button.row .when {
                grid-column: 5;
                grid-row: 1;
                justify-self: end;
                margin-inline-start: 8px;
            }

            /* The chevron: no box, the dim glyph after the name on its line, a
               round tint under the pointer; pointing right folded, down open. */
            ul.chats li.mux-head .fold,
            ul.chats li.mux-head .live-mark {
                grid-row: 1;
                grid-column: 3;
                align-self: end;
                justify-self: start;
                width: 24px;
                height: 22px;
                margin-inline-start: 2px;
                margin-block-end: -1px;
            }

            ul.chats li.mux-head .fold {
                position: relative;
                display: grid;
                place-items: center;
                padding: 0;
                border: none;
                border-radius: 50%;
                background: transparent;
                color: var(--text-dim);
                cursor: pointer;
            }

            /* A finger's target bigger than the glyph, the row's tap around it. */
            ul.chats li.mux-head .fold::after {
                content: '';
                position: absolute;
                inset: -8px -6px;
            }

            ul.chats li.mux-head .fold:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            ul.chats li.mux-head .fold svg {
                transform: rotate(-90deg);
                transition: transform 150ms ease;
            }

            :host(:dir(rtl)) ul.chats li.mux-head .fold svg {
                transform: rotate(90deg);
            }

            ul.chats li.mux-head .fold[aria-expanded='true'] svg {
                transform: none;
            }

            @media (prefers-reduced-motion: reduce) {
                ul.chats li.mux-head .fold svg {
                    transition: none;
                }
            }

            /* A row slid aside for its buttons takes its chevron along out of sight. */
            ul.chats li.mux-head.swiping .fold,
            ul.chats li.mux-head.revealed .fold {
                visibility: hidden;
            }

            /* The channel the room's newest message came from, before it. */
            ul.chats li.mux-head .preview .from {
                color: var(--text-primary);
                font-weight: 600;
            }

            /* A channel shown on its own (pinned, Show in chat list): the room
               as a small chip before its name, so it reads as the room's. */
            .room-chip {
                flex: 0 1 auto;
                min-width: 0;
                max-width: 60%;
                display: inline-flex;
                align-items: center;
                padding: 0 4px 0 6px;
                border-radius: var(--radius-control);
                background: color-mix(in srgb, var(--text-dim) 16%, transparent);
                color: color-mix(in srgb, var(--text-primary) 72%, transparent);
                font-size: var(--font-size-tiny);
                font-weight: 600;
                line-height: 1.6;
                white-space: nowrap;
            }

            .room-chip .chip-name {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .room-chip svg {
                flex: none;
            }

            /* A channel under its room (and in a room's own workspace): one
               compact line, no picture -- the picture's column left empty (a
               thin guide down it under the room's picture), the kind's glyph
               and the name where the room's name starts, an unread one bold
               with its badge at the end, a muted one dim, one not joined dim
               and slanted. 34 px, 40 px under a finger. */
            ul.chats li.compact button.row {
                min-height: 34px;
                padding-block: 0;
            }

            @media (pointer: coarse) {
                ul.chats li.compact button.row {
                    min-height: 40px;
                }
            }

            ul.chats li.compact .face {
                position: relative;
                width: 40px;
                align-self: stretch;
                flex: none;
            }

            ul.chats li.compact .who {
                gap: 0;
            }

            ul.chats li.compact .title {
                gap: 6px;
            }

            ul.chats li.compact .name {
                font-weight: 400;
                color: var(--text-primary);
            }

            ul.chats li.compact.unread .name {
                font-weight: 600;
            }

            ul.chats li.compact .kind-glyph {
                flex: 0 0 auto;
                display: inline-flex;
                width: 16px;
                justify-content: center;
                color: var(--text-dim);
            }

            ul.chats li.compact.quiet .name,
            ul.chats li.compact.quiet .kind-glyph {
                opacity: 0.6;
            }

            ul.chats li.compact.unjoined .name {
                color: var(--text-dim);
                font-style: italic;
            }

            ul.chats li.compact .badge {
                min-width: 16px;
                height: 16px;
                padding: 0 4px;
            }

            /* The guide: a thin line down the picture's column from the room's
               picture, ending at the room's last channel. */
            /* A category's heading between an unfolded room's channels (lane
               CG): small muted capitals where the channels' names start. */
            ul.chats li.mux-cat {
                display: flex;
                gap: var(--list-gutter);
                align-items: flex-end;
                padding: 0 var(--list-gutter);
                min-height: 22px;
                color: var(--text-dim);
                font-size: 11px;
                font-weight: 700;
                letter-spacing: 0.06em;
                text-transform: uppercase;
                user-select: none;
            }

            ul.chats li.mux-cat .face {
                position: relative;
                width: 40px;
                align-self: stretch;
                flex: none;
            }

            ul.chats li.mux-cat .label {
                padding-bottom: 2px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            ul.chats li.mux-cat .face::before,
            ul.chats li.compact.set-in .face::before,
            ul.chats li.mux-occupant.set-in::before {
                content: '';
                position: absolute;
                top: 0;
                bottom: 0;
                inset-inline-start: 19px;
                width: 2px;
                border-radius: 1px;
                background: color-mix(in srgb, var(--text-dim) 30%, transparent);
                pointer-events: none;
            }

            ul.chats li.mux-occupant.set-in::before {
                inset-inline-start: calc(var(--list-gutter) + 19px);
            }

            ul.chats li.compact.set-in.last .face::before,
            ul.chats li.mux-occupant.set-in.last::before {
                bottom: 50%;
            }

            /* A voice channel's people while its call is on: how many, and their
               pictures overlapping in a short run (the call we are in lists them
               whole under it). */
            ul.chats li.compact .in-voice {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            ul.chats li.compact .voice-faces {
                display: inline-flex;
                flex: 0 0 auto;
                align-items: center;
                margin-inline-start: 2px;
            }

            ul.chats li.compact .voice-faces aim-avatar {
                --size: 18px;
                border-radius: 50%;
                box-shadow: 0 0 0 2px var(--surface);
            }

            ul.chats li.compact .voice-faces aim-avatar + aim-avatar {
                margin-inline-start: -5px;
            }

            ul.chats li.compact .voice-faces .more {
                margin-inline-start: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
            }

            /* A MUX row with nothing in it yet and not joined: a short word, never its address. */
            ul.chats li .preview .not-joined {
                font-style: italic;
            }

            ul.chats li.mux-ghost.later button.row {
                cursor: default;
            }

            /* A voice channel shown in the list: its glyph where a picture would be. */
            ul.chats li.mux-voice .voice-face {
                display: grid;
                place-items: center;
                width: var(--avatar);
                height: var(--avatar);
                flex: none;
                border-radius: 50%;
                background: var(--surface-raised, var(--menu-hover));
                color: var(--text-dim);
            }

            /* The room whose call we are in, on top (Discord's live channel): the
               room's mark lit, the live channel with its menu, who is in it under it. */
            ul.chats li.mux-live .live-mark {
                display: grid;
                place-items: center;
                color: var(--positive);
            }

            ul.chats li.mux-live-voice {
                display: flex;
                align-items: center;
            }

            ul.chats li.mux-live-voice button.row {
                flex: 1;
                min-width: 0;
            }

            ul.chats li.mux-live-voice .live-face {
                color: var(--positive);
            }

            ul.chats li.mux-live-voice .name {
                font-weight: 600;
            }

            ul.chats li.mux-live-voice .live-line {
                flex: 0 1 auto;
                color: var(--positive);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            ul.chats li.mux-live-voice .live-menu {
                flex: 0 0 auto;
                margin-inline-end: 6px;
            }

            /* Who is in our call: their pictures under the live channel's name. */
            ul.chats li.mux-occupant {
                position: relative;
            }

            ul.chats li.mux-occupant aim-live-voice-occupant {
                --set-in: calc(40px + var(--list-gutter) + 22px);
            }

            ul.chats li.swiping,
            ul.chats li.revealed {
                overflow: hidden;
            }

            /* A pinned row Ctrl+dragged to another place (pin-drag.ts): it
               dims, and a line between the pinned rows says where it lands. */
            ul.chats li.pin-dragging {
                opacity: 0.55;
            }

            ul.chats li.pin-drop-before::before,
            ul.chats li.pin-drop-after::after {
                content: '';
                position: absolute;
                inset-inline: var(--list-gutter);
                height: 2px;
                border-radius: 1px;
                background: var(--accent);
                pointer-events: none;
                z-index: 1;
            }

            ul.chats li.pin-drop-before::before {
                top: -1px;
            }

            ul.chats li.pin-drop-after::after {
                bottom: -1px;
            }

            li.swiping button.row,
            li.revealed button.row,
            li.swiping .secret-offer,
            li.revealed .secret-offer {
                position: relative;
                z-index: 1;
                background: var(--surface);
            }

            li.swiping[aria-current='true'] button.row,
            li.revealed[aria-current='true'] button.row {
                background: linear-gradient(var(--selection), var(--selection)), var(--surface);
            }

            ul.chats li.revealed button.row {
                transform: translateX(calc(-1 * var(--reveal-w)));
            }

            :host(:dir(rtl)) ul.chats li.revealed button.row {
                transform: translateX(var(--reveal-w));
            }

            /* The row's buttons, under its end, out once the row is dragged
               off them: Close, Mute, Pin from its content outward, Pin at
               the corner (the flex row mirrors right to left). */
            .row-actions {
                position: absolute;
                inset-block: 0;
                inset-inline-end: 0;
                width: var(--reveal-w);
                display: flex;
            }

            .row-action {
                flex: 1 1 0;
                min-width: 0;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 4px;
                padding: 0 2px;
                border: 0;
                border-radius: 0;
                font: inherit;
                font-size: 12px;
                font-weight: 600;
                line-height: 1.15;
                text-align: center;
                overflow-wrap: anywhere;
                hyphens: auto;
                cursor: pointer;
            }

            .row-close {
                background: var(--negative);
                color: var(--text-on-negative);
            }

            .row-mute {
                background: var(--text-dim);
                color: var(--surface);
            }

            .row-pin {
                background: var(--accent-fill);
                color: var(--text-on-accent);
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
                background: var(--accent-fill);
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


            /* Every glyph of the chat's kind before its name: a room's
               people, a private message's bubble, an OTR or a secret chat's
               lock (the user, 2026-11-17: "all the glyphs on the left, even
               the secret chats'"). */
            .room-glyph {
                flex: 0 0 auto;
                display: inline-flex;
                color: var(--text-dim);
            }

            /* A room's two people filled, as the Swift app draws them
               (SF person.2.fill; the user, 2026-11-18): Lucide's outline
               closes into the two figures. On the open chat's row it takes
               the row's own text colour, as there. */
            .room-glyph:not(.pm-glyph) svg {
                fill: currentColor;
            }

            li[aria-current='true'] .room-glyph {
                color: var(--text-primary);
            }

            /* A channel that requires what this app lacks: dimmed, never opened. */
            li.needs .name,
            li.needs .face,
            li.needs .needs-line {
                opacity: 0.6;
            }

            /* An MLS channel (views/mls-channel.ts): its padlock for the tag, red with a device nobody vouched for. */
            .mls-glyph {
                display: inline-flex;
            }

            .room-glyph .mls-glyph--alert {
                color: var(--negative);
            }

            .room-glyph .mls-glyph--alert svg {
                fill: none;
            }

            /* On its way in (joining, its devices checked): each channel its own dimmed padlock, no spinner for the room. */
            .mls-glyph[data-mls='joining'],
            .mls-glyph[data-mls='verifying'] {
                opacity: 0.5;
            }

            /* A Telegram secret chat (state/mtproto.ts): its name struck once ended. */
            .name--ended {
                text-decoration: line-through;
                color: var(--text-dim);
            }

            /* An offered secret chat's answer, under its row. */
            .secret-offer {
                display: flex;
                justify-content: flex-end;
                gap: 6px;
                padding: 0 var(--list-gutter, 12px) 8px;
            }

            .secret-offer .btn {
                padding-block: 3px;
            }

            /* Ahead of the words: "Me:" or the nick, then the media kind's glyph. */
            /* A Telegram-style secret chat's "Experimental", leading its second line so the name keeps its room. */
            .preview .exp-badge {
                margin-right: 6px;
                vertical-align: 1px;
            }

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

            /* The user, 2026-10-25: "in the chat list - no eye icon, just
               the color - sent = one dim mark, delivered = two dim marks,
               read = two colored marks (0.7.0 behaviour)". */
            .tick--sent,
            .tick--delivered {
                color: var(--text-dim);
            }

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
                /* Tinted with the account's colour (state/account-color.ts). */
                background: color-mix(in srgb, var(--acct, var(--field)) 22%, var(--field));
                color: color-mix(in srgb, var(--acct, var(--text-dim)) 70%, var(--text-primary));
                font-size: var(--font-size-tiny);
                line-height: 1.4;
            }
        `,
        // Last, over the heading's dim line (#91).
        presenceWords,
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

    /** Show search bar (the list's menu; state/chatlist-view.ts): the field always out. */
    get barShown(): boolean {
        return !!this.store && chatlistView(this.store).searchShown;
    }

    /** The row being dragged or settling (row-swipe.ts), by its key: its buttons are drawn under it. */
    @state() private swipeKey = '';
    /** The row whose buttons are out (row-swipe.ts), by its key: one at a time. */
    @state() private revealKey = '';

    /** The pinned row being Ctrl+dragged to another place (pin-drag.ts), by its key, and where its line is. */
    @state() private pinDragKey = '';
    @state() private pinDrop: PinDrop | null = null;

    /** The Ctrl+drag (Cmd on macOS) that puts the pinned rows in another order. */
    #pinDrag = new PinDrag({
        // The phone's layout as chat-view.ts's phoneLayout() has it: no Ctrl there.
        desktop: () => !androidShell() && window.innerWidth >= 600,
        mac: onMac,
        rows: (acc) => this.#pinRows(acc),
        show: (key, drop) => {
            this.pinDragKey = key;
            this.pinDrop = drop;
        },
        move: (acc, jid, place) => {
            if (this.store) chatActions(this.store).move(acc, jid, place);
        },
    });

    /** The list's sideways touch drags: a row's Close revealed, the tags' tabs switched. */
    #rowSwipe = new ListSwipe({
        sliding: (key, on) => {
            if (on) this.swipeKey = key;
            else if (this.swipeKey === key) this.swipeKey = '';
        },
        revealed: () => this.revealKey,
        reveal: (key) => {
            this.revealKey = key;
        },
        tabs: (step) => !!this.#tabTo(step),
        tabDragStart: (width, step, way) => this.#tabDragStart(width, step, way),
        tabDragMove: (offset) => this.#pager.follow(offset),
        tabDragEnd: (next, velocity) => this.#tabDragEnd(next, velocity),
        scrolledAt: () => this.#scrolledAt,
        rtl: () => this.#rtl(),
        android: () => !!androidShell(),
    });

    /**
     * The phone's pulls past the list's ends (list-pull.ts): down at the
     * top the search row, up at the end the workspaces' bar (drawn by the
     * shell under the list, told by `workspaces-pull`).
     */
    #pull = new ListPull({
        may: (end, at) => this.#mayPull(end, at),
        progress: (end, p) => {
            if (end === 'top') {
                this.#settleTo(0, 0);
                this.pullTop = p;
            }
            else this.#tellBarPull(p);
        },
        done: (end, open) => void this.#pullDone(end, open),
    });

    /** How far the search row is pulled out (0..1), while a pull goes on. */
    @state() private pullTop = 0;
    /**
     * After the lift: where the row is on its way out (to 1, the row that
     * stays) or back (to 0), drawn as the pull is so it settles instead of
     * jumping there (`#settleTo`).
     */
    @state() private settleTop = 0;
    #settleRun = 0;

    /** The row from `from` to `to` in a short ease-out; at once (none) with reduced motion. */
    #settleTo(from: number, to: number) {
        const run = ++this.#settleRun;
        if (from === to || reducedMotion() || typeof requestAnimationFrame !== 'function') {
            this.settleTop = 0;
            return;
        }
        const start = performance.now();
        const step = (now: number) => {
            if (run !== this.#settleRun) return;
            const t = Math.min(1, (now - start) / SETTLE_MS);
            if (t >= 1) {
                this.settleTop = 0;
                return;
            }
            this.settleTop = Math.max(0.001, from + (to - from) * (1 - (1 - t) ** 3));
            requestAnimationFrame(step);
        };
        this.settleTop = from;
        requestAnimationFrame(step);
    }
    /** The search row came out by a pull: it goes again when the list scrolls on, empty and not typed in. */
    #pulledSearch = false;
    /** Where the list stood when the pulled bar came up: a scroll away from there puts it away. */
    #barAt = -1;

    #mayPull(end: PullEnd, at: number): boolean {
        const store = this.store;
        if (!store || !this.acc) return false;
        // The press that stops a flick at the end, or one just after it, is no pull.
        if (this.#scrolledAt > 0 && at >= this.#scrolledAt && at - this.#scrolledAt < SCROLL_REST_MS) return false;
        if (end === 'top') return !this.#searchShown;
        return workspaces(store).pullable && !workspaces(store).pulled;
    }

    #tellBarPull(progress: number) {
        this.dispatchEvent(new CustomEvent('workspaces-pull', { detail: { progress }, bubbles: true, composed: true }));
    }

    async #pullDone(end: PullEnd, open: boolean) {
        if (end === 'top') {
            const from = this.pullTop;
            this.pullTop = 0;
            if (!open || this.#searchShown) {
                if (!this.#searchShown) this.#settleTo(from, 0);
                return;
            }
            this.#pulledSearch = true;
            this.searching = true;
            // As the glass does: the caret in the field, now, while the
            // finger's lift still lets the page bring the keyboard up. The
            // row is out already (the pull drew it), unless the moves came
            // faster than the frames: then it is shown here, as the next
            // render would.
            const row = this.renderRoot.querySelector<HTMLElement>('.search-row');
            const input = this.renderRoot.querySelector<HTMLInputElement>('input.search');
            if (row) row.hidden = false;
            input?.focus();
            this.#settleTo(from, 1);
            return;
        }
        this.#tellBarPull(0);
        if (!open || !this.store) return;
        workspaces(this.store).reveal(true);
        // The list grew shorter under the bar: its end kept in view.
        await this.updateComplete;
        await new Promise((r) => requestAnimationFrame(r));
        const scroller = this.renderRoot.querySelector<HTMLElement>('.scroll');
        if (!scroller) return;
        const to = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        if (scroller.scrollTop !== to) {
            this.#ownScroll = true;
            scroller.scrollTop = to;
        }
        this.#barAt = scroller.scrollTop;
    }

    /** The list scrolled: a search row or a bar a pull brought out goes once it moved on. */
    #scrolledOn(scroller: HTMLElement) {
        if (this.#pulledSearch) {
            const input = this.renderRoot.querySelector<HTMLInputElement>('input.search');
            if (!this.searching || this.filter) this.#pulledSearch = false;
            else if (scroller.scrollTop > 48 && (this.renderRoot as ShadowRoot).activeElement !== input) {
                this.#pulledSearch = false;
                this.searching = false;
            }
        }
        const store = this.store;
        if (store && this.#barAt >= 0 && workspaces(store).pulled && Math.abs(scroller.scrollTop - this.#barAt) > 24) {
            this.#barAt = -1;
            workspaces(store).reveal(false);
        }
    }

    /** A finger is on the list: a scroll then is its, and takes the keyboard away. */
    #fingerDown = false;

    #touchstart = {
        handleEvent: (e: TouchEvent) => {
            this.#fingerDown = e.touches.length > 0;
            this.#pull.touchstart.handleEvent(e);
        },
        passive: true,
    };

    #touchend = {
        handleEvent: (e: TouchEvent) => {
            this.#fingerDown = e.touches.length > 0;
            this.#pull.touchend.handleEvent();
        },
        passive: true,
    };

    /** The list scrolled under a finger: the search field lets go of the caret, so the soft keyboard goes (an empty search then goes too, `#searchBlur`). */
    #blurSearch() {
        const input = this.renderRoot.querySelector<HTMLInputElement>('input.search');
        if (input && (this.renderRoot as ShadowRoot).activeElement === input) input.blur();
    }

    /** The list's touchmove: a sideways drag's (row-swipe.ts) or a pull's, either cancels the scroll under it. */
    #touchmove = {
        handleEvent: (e: TouchEvent) => {
            this.#rowSwipe.touchmove.handleEvent(e);
            this.#pull.touchmove.handleEvent(e);
        },
        passive: false,
    };

    /** The tab swipe's two pages, following the finger (tab-pager.ts). */
    #pager = new TabPager({
        page: () => this.renderRoot.querySelector<HTMLElement>('.scroll'),
        peek: () => this.renderRoot.querySelector<HTMLElement>('.peek'),
        landed: (next) => this.#tabLanded(next),
    });

    /** The next tab's page beside a tab swipe, by its id ('' for none), and where it is drawn. */
    @state() private peekTab = '';
    #peekBox = { top: 0, height: 0, width: 0, lead: 0, way: 1 as 1 | -1 };
    /** When the list last scrolled by a finger (an event's timeStamp), and a scroll of our own to pass over. */
    #scrolledAt = 0;
    #ownScroll = false;

    #rtl(): boolean {
        return getComputedStyle(this).direction === 'rtl' || document.documentElement.getAttribute('dir') === 'rtl';
    }

    /** The search as a step back's last layer (state/shell.ts `onRootLayer`). */
    #offRootLayer: (() => void) | undefined;
    /** The pulled-up workspaces' bar as one too, put away by a step back as the search is. */
    #offBarLayer: (() => void) | undefined;

    #barBack = (): boolean => {
        const store = this.store;
        if (!store || !workspaces(store).pulled) return false;
        workspaces(store).reveal(false);
        return true;
    };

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
    #offSecret: (() => void) | undefined;
    /** The tag bar's place and the tag in front narrow the rows. */
    #offTags: (() => void) | undefined;
    /** A contact's dot moves with their idle time and no stanza to say so (state/idle.ts). */
    #minute: ReturnType<typeof setInterval> | undefined;

    #offListSearch: (() => void) | undefined;

    /** A row's key, the same in the chats and the contacts: its account and JID. */
    #key = (c: ChatEntry) => chatKey(chatAcc(c, this.acc), c.jid);
    /** The chats, and the search's contacts under them, each drawn by its window once it is long (row-window.ts). */
    #rowsWindow = new RowWindow();
    #foundWindow = new RowWindow();
    #viewFrame = 0;
    #viewResize: ResizeObserver | undefined;

    /** The scroller moved or changed size: the windows' runs follow it, at most once a frame. */
    #onScroll = {
        handleEvent: (e: Event) => {
            if (this.#ownScroll) this.#ownScroll = false;
            else {
                this.#scrolledAt = e.timeStamp;
                if (this.#fingerDown) this.#blurSearch();
                this.#scrolledOn(e.currentTarget as HTMLElement);
            }
            // Scrolling puts a revealed Close away.
            this.#rowSwipe.hide();
            this.#viewMoved();
        },
        passive: true,
    };

    #viewMoved() {
        if (this.#viewFrame || !(this.#rowsWindow.windowed || this.#foundWindow.windowed)) return;
        this.#viewFrame = requestAnimationFrame(() => {
            this.#viewFrame = 0;
            const scroller = this.renderRoot.querySelector<HTMLElement>('.scroll');
            if (!scroller) return;
            const rows = this.#rowsWindow.viewChanged(scroller, scroller.querySelector('ul.chats'));
            const found = this.#foundWindow.viewChanged(scroller, scroller.querySelector('ul.contacts'));
            if (rows || found) this.requestUpdate();
        });
    }

    override updated(changed: Map<string, unknown>) {
        if (this.store) accountAppearance(this.store).setListAccount(this.#soleAccount);
        // Whether a step back has the search to put away (Android's back, state/shell.ts).
        if (this.store && (changed.has('filter') || changed.has('searching'))) backMayChange(this.store);
        if (!(this.#rowsWindow.windowed || this.#foundWindow.windowed)) return;
        const scroller = this.renderRoot.querySelector<HTMLElement>('.scroll');
        if (!scroller) return;
        if (!this.#viewResize && typeof ResizeObserver !== 'undefined') {
            this.#viewResize = new ResizeObserver(() => this.#viewMoved());
            this.#viewResize.observe(scroller);
        }
        // The rows just drawn measured before the frame is painted, the
        // padding drawn again if the guess for the others changed, and the
        // run moved if the view did meanwhile.
        requestAnimationFrame(() => {
            const rows = this.#rowsWindow.measure(scroller, scroller.querySelector('ul.chats'));
            const found = this.#foundWindow.measure(scroller, scroller.querySelector('ul.contacts'));
            if (rows || found) this.requestUpdate();
            else this.#viewMoved();
        });
    }

    override connectedCallback() {
        super.connectedCallback();
        this.#minute ??= setInterval(() => this.requestUpdate(), 60_000);
        this.#offListSearch ??= addListSearch(this);
        this.#offRootLayer ??= onRootLayer(this.#searchBack, () => this.#searchOpen);
        this.#offBarLayer ??= onRootLayer(this.#barBack, () => !!this.store && workspaces(this.store).pulled);
        this.#offSelectLayer ??= onRootLayer(this.#selectBack, () => this.#selecting);
        this.addEventListener('pointerdown', this.#pressOutside);
        window.addEventListener('keydown', this.#selectKey);
    }

    #offSelectLayer: (() => void) | undefined;

    /** Whether the list is in selection mode (state/chat-selection.ts). */
    get #selecting(): boolean {
        return !!this.store && chatSelection(this.store).on;
    }

    /** A step back (Android's back, Esc) in selection mode: the mode ends. */
    #selectBack = (): boolean => {
        if (!this.#selecting) return false;
        chatSelection(this.store!).clear();
        return true;
    };

    /** Esc leaves selection mode; Ctrl+A in it picks every row the list draws. Not while a menu or a dialog is up. */
    #selectKey = (e: KeyboardEvent) => {
        if (!this.#selecting || e.defaultPrevented) return;
        const ui = this.store!.ui.state;
        if (ui.menu || ui.dialog) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            chatSelection(this.store!).clear();
        } else if ((e.key === 'a' || e.key === 'A') && (e.ctrlKey || e.metaKey) && !e.altKey) {
            const at = e.composedPath()[0];
            if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement || (at instanceof HTMLElement && at.isContentEditable)) return;
            e.preventDefault();
            chatSelection(this.store!).all(this.#order);
        }
    };

    /** The keys of the list's own rows as drawn last, in order: a Shift+click's range, Ctrl+A's all. */
    #order: string[] = [];

    /**
     * A press on a row of the list's own run in selection mode, or with
     * Ctrl (Cmd) or Shift on a desk: picks rather than opens. True when it
     * did.
     */
    #pickPress(e: MouseEvent, key: string): boolean {
        if (!this.store) return false;
        const sel = chatSelection(this.store);
        if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            sel.range(this.#order, key);
            return true;
        }
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
            if (sel.on) sel.toggle(key);
            else sel.start(key);
            return true;
        }
        if (!sel.on) return false;
        sel.toggle(key);
        return true;
    }

    /** The selection's ⋮ and a right-click in the mode: every batch verb over the picked rows. */
    #batchMenu(at: { x: number; y: number; above?: number }) {
        const store = this.store;
        if (!store) return;
        const targets = pickedTargets(store, this.chats, this.acc);
        if (!targets.length) return;
        store.ui.menu({ ...at, title: tn('{n} selected', '{n} selected', targets.length), items: batchItems(store, targets) });
    }

    /**
     * The bar over the list in selection mode, in the header's place: the
     * cross, how many are picked, then Move to workspace, Pin, Mark read
     * and Delete as buttons, the rest (Add to group, Mute, Close) under ⋮.
     */
    #selectionBar() {
        const store = this.store!;
        const targets = pickedTargets(store, this.chats, this.acc);
        const ws = workspaceEntry(store, targets);
        const pin = pinBatch(store, targets);
        const read = readBatch(store, targets);
        const del = deleteBatch(store, targets);
        const tool = (cls: string, item: { label: string; icon?: IconName; run: () => void } | null, run?: (el: Element) => void) =>
            item
                ? html`<button class="tool ${cls}" title=${item.label} aria-label=${item.label} @click=${(e: MouseEvent) => (run ? run(e.currentTarget as Element) : item.run())}>
                      ${icon(item.icon ?? 'check', 20)}
                  </button>`
                : nothing;
        return html`<div class="title selecting" role="toolbar" aria-label=${t('Select')} data-window-drag>
            <aim-window-controls side="start"></aim-window-controls>
            <button class="tool sel-cancel" title=${t('Cancel')} aria-label=${t('Cancel')} @click=${() => chatSelection(store).clear()}>${icon('close', 20)}</button>
            <span class="sel-count" aria-live="polite">${tn('{n} selected', '{n} selected', targets.length)}</span>
            ${tool('sel-ws', ws, (el) => workspaceMenu(store, targets, below(el)))}
            ${tool('sel-pin', pin)}
            ${tool('sel-read', read)}
            ${tool('sel-delete', del)}
            <button class="tool sel-more" title=${t('More')} aria-label=${t('More')} aria-haspopup="menu" @click=${(e: MouseEvent) => this.#batchMenu(below(e.currentTarget as Element))}>
                ${icon('moreHoriz', 20)}
            </button>
            <aim-window-controls side="end"></aim-window-controls>
        </div>`;
    }

    /** A press on the header or the tag bar puts revealed buttons away too (the list's own presses are row-swipe.ts's). */
    #pressOutside = (e: PointerEvent) => {
        if (!this.revealKey) return;
        const scroller = this.renderRoot.querySelector('.scroll');
        if (scroller && e.composedPath().includes(scroller)) return;
        this.#rowSwipe.hide();
    };

    override willUpdate(changed: Map<string, unknown>) {
        // Another account in front: a search typed for the one before is put
        // away, words and row, as its cross does (reported by tlasol). Kept,
        // it narrowed the new account's list by words meant for the other,
        // and that account's gateway chats were never read for it, since
        // they are read only when a search's first words are typed.
        const was = changed.get('acc') as string | undefined;
        if (was && was !== this.acc && this.#searchOpen) this.#closeSearch();
        // The block list is loaded once the list draws an account's rows (NOTIFY.md §4).
        if ((changed.has('store') || changed.has('acc') || changed.has('chats')) && this.store) {
            const accs = new Set(this.chats.map((c) => chatAcc(c, this.acc)));
            if (this.acc) accs.add(this.acc);
            for (const acc of accs) if (acc) blocking(this.store).ensure(acc);
        }
        if (changed.has('chats') && this.store && chatSelection(this.store).on) {
            chatSelection(this.store).keep(new Set(this.chats.map((c) => this.#key(c))));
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
            if (this.store) {
                const offPrefs = preferences(this.store).subscribe(() => this.requestUpdate());
                // The dots and the account label follow their switches at once, before Preferences has loaded too.
                const offDots = this.store.settings.subscribe((key) => (key === STATUS_DOTS || key === ACCOUNT_LABELS) && this.requestUpdate());
                this.#offPrefs = () => (offPrefs(), offDots());
            } else this.#offPrefs = undefined;
            this.#offUnread?.();
            this.#offUnread = this.store ? unreadTotal(this.store).subscribe(() => this.requestUpdate()) : undefined;
            // Who is typing takes the preview, and a contact typing or in
            // the chat is online: the dot follows (state/idle.ts).
            this.#offTyping?.();
            this.#offTyping = this.store ? typing(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offRequests?.();
            this.#offRequests = this.store ? subscriptionRequests(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offTags?.();
            const offWs = this.store ? workspaces(this.store).subscribe(() => this.requestUpdate()) : undefined;
            const offView = this.store ? chatlistView(this.store).subscribe(() => this.requestUpdate()) : undefined;
            const offSel = this.store ? chatSelection(this.store).subscribe(() => this.requestUpdate()) : undefined;
            this.#offTags = () => {
                offWs?.();
                offView?.();
                offSel?.();
            };
            this.#offSecret?.();
            if (this.store) {
                const offSecret = mtproto(this.store).subscribe(() => this.requestUpdate());
                // A stranger behind a gateway known late (`disco info`) says "via Telegram" then.
                const offGateways = gatewayChats(this.store).subscribe(() => this.requestUpdate());
                // A gateway's chat list arriving while the search holds words.
                const offListed = gatewayContacts(this.store).subscribe(() => this.filter.trim() && this.requestUpdate());
                // A destroyed room's row is drawn so (state/destroyed-rooms.ts).
                const offDestroyed = destroyedRooms(this.store).subscribe(() => this.requestUpdate());
                // A MUX room's name and channel order, read late, regroup its rows.
                const offMux = mux(this.store).subscribe(() => this.requestUpdate());
                // A voice channel's row: who is in its call, and whether we are.
                const offVoice = muxVoice(this.store).subscribe(() => this.requestUpdate());
                const offGrid = groupCallGrid(this.store).subscribe(() => this.requestUpdate());
                // A row's Blocked mark follows the block list at once, an unblock too (#169).
                const offBlocking = blocking(this.store).subscribe(() => this.requestUpdate());
                // An account's colour (its label and ring), chosen here or on another device.
                const offStyles = chatStyles(this.store).subscribe(() => this.requestUpdate());
                const offLooks = profileStyles(this.store).subscribe(() => this.requestUpdate());
                // An account's XEP-0392 colour, its default, once it has come.
                const offTints = this.store.colors.subscribe(() => this.#accountsShown > 1 && this.requestUpdate());
                this.#offSecret = () => (offSecret(), offGateways(), offListed(), offDestroyed(), offMux(), offVoice(), offGrid(), offBlocking(), offStyles(), offLooks(), offTints());
            } else this.#offSecret = undefined;
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offListSearch?.();
        this.#offListSearch = undefined;
        this.#offRootLayer?.();
        this.#offRootLayer = undefined;
        this.#offBarLayer?.();
        this.#offBarLayer = undefined;
        this.#offSelectLayer?.();
        this.#offSelectLayer = undefined;
        window.removeEventListener('keydown', this.#selectKey);
        this.removeEventListener('pointerdown', this.#pressOutside);
        this.#rowSwipe.cancel();
        this.#pull.cancel();
        this.#pager.land();
        this.#pinDrag.cancel();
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
        this.#offSecret?.();
        this.#offSecret = undefined;
        this.#offTags?.();
        this.#offTags = undefined;
        clearInterval(this.#minute);
        this.#minute = undefined;
        this.#cancelPress();
        this.#viewResize?.disconnect();
        this.#viewResize = undefined;
        cancelAnimationFrame(this.#viewFrame);
        this.#viewFrame = 0;
    }


    /**
     * The header (the user, 2026-11-23, Telegram's: "Header: ☰, title
     * (workspace name), Search. One compose"), by how many accounts are on
     * (`soleAccount`; the user, 2026-11-26):
     *
     * - One: 0.8's -- our picture with its dot, our name over our status (or
     *   the connection in words), one button that opens the account menu
     *   (`accountMenuItems`, the drawer's entries, with Add an account…).
     *   No ☰: with one account there is nothing to switch.
     * - Two or more: the ☰ that opens the drawer (drawer.ts: the accounts,
     *   the identity, the same account menu), with what waits in the
     *   accounts the list does not show on its corner; the name of the
     *   workspace the list shows -- Default too, alone; "Chats" with Show
     *   workspaces off -- over how many accounts are
     *   connected (the account in front's connection while none is), or a
     *   room's workspace's channels. A room's workspace's name opens the
     *   room's page.
     *
     * Which workspace is in front, said by the header itself (the user,
     * 2026-11-27: "on Android it's not obvious which tag we're in"), with
     * Workspaces on, whatever the accounts:
     *
     * - A MUX room's workspace: the room's picture, its name, its
     *   description, else how many members it has.
     * - One account's workspace (its own, or one whose only rule is that
     *   account; Workspaces.soleAccount): that account's picture and dot,
     *   its name among ours (accountLabel) else its nickname, its status.
     *   A press opens that account's menu.
     * - Chats and any other mix: the workspace's symbol on its colour, its
     *   name, its description, else how many accounts are online (with one
     *   account its status). With one account and Chats in front, the
     *   one-account header above.
     *
     * Then the search glass, and on a desk the pencil, whose menu starts a
     * chat or finds one (the floating pencil is a phone's). The header
     * follows an account added, removed, enabled or disabled. A right-click,
     * a long press or the menu key on the title: the list's view switches
     * (`viewMenuItems`).
     */
    #title() {
        const acc = this.acc;
        const store = this.store;
        const a = store ? accountsState(store) : null;
        const sole = store ? soleAccount(store) : '';
        const one = !!sole && sole === acc;
        const others = store ? this.#othersUnread(store) : 0;
        const badge = others
            ? html`<span class="others" title=${tn('{n} unread in your other accounts', '{n} unread in your other accounts', others)}>${others > 99 ? '99+' : others}</span>`
            : nothing;
        let name: string;
        let line = '';
        let face: unknown = nothing;
        // One account's line in its dot's colour, as 0.8's header had it.
        let tone = '';
        const ws = store ? chatActions(store).viewWorkspace() : null;
        const head = store && ws ? headKind(store, ws, one) : one ? 'one' : 'mix';
        const accountFace = (x: string, shown: string) => {
            const l = accountLine(store!, x);
            line = l.text;
            tone = l.tone;
            return html`<span class="pic"><aim-avatar .acc=${x} .jid=${x} .name=${shown}></aim-avatar><span class="state dot--${l.tone || 'idle'}"></span>${one ? badge : nothing}</span>`;
        };
        if (head === 'one') {
            name = ownPresence(store!).name(acc) || shortJid(acc);
            face = accountFace(acc, name);
        } else if (head === 'account') {
            const x = workspaces(store!).soloAccount(ws!);
            name = accountLabel(store, x, ownPresence(store!).name(x) || shortJid(x));
            face = accountFace(x, name);
        } else if (head === 'room') {
            const { acc: rAcc, jid: rJid } = workspaces(store!).muxRoom(ws!)!;
            const at = store!.state.accounts.find((x) => x.toLowerCase() === rAcc) ?? rAcc;
            const r = mux(store!).room(at, rJid);
            name = r?.name || ws!.name;
            line = ws!.description || r?.description?.trim() || (typeof r?.members === 'number' && r.members > 0 ? tn('{n} member', '{n} members', r.members) : tn('{n} channel', '{n} channels', mux(store!).order(rAcc, rJid)?.length ?? 0));
            face = html`<span class="pic"><aim-avatar room .acc=${at} .jid=${rJid} .name=${name}></aim-avatar>${one ? badge : nothing}</span>`;
        } else if (one) {
            // A mix in front with one account: the workspace, over our status.
            name = ws!.name;
            const l = accountLine(store!, acc);
            line = ws!.description || l.text;
            tone = ws!.description ? '' : l.tone;
            face = html`<span class="pic glyph" style="--hue:${wsHue(ws!)}">${ws!.symbol}\uFE0E${badge}</span>`;
        } else {
            const [state, enabled, known] = a ? [a.connState(acc), a.enabled(acc), a.known(acc)] : ['', true, false];
            const route = a ? a.routeKind(acc) : 'direct';
            // The account in front's connection while it is not up (Telegram's "Connecting…" under its title).
            const conn = !acc || state === 'connected' ? '' : known && (!enabled || !!a?.disconnected(acc)) ? t('Disconnected') : stateText(state, enabled, known, route);
            // The workspace the list shows (Default too, alone in the rail; the user, 2026-11-26); Chats with Workspaces off.
            const live = store ? onAccounts(store).filter((x) => a!.connState(x) === 'connected' && !a!.disconnected(x)).length : 0;
            name = ws ? ws.name : t('Chats');
            line = ws?.description || (live ? tn('{n} account online', '{n} accounts online', live) : conn);
            if (ws) face = html`<span class="pic glyph" style="--hue:${wsHue(ws)}">${ws.symbol}\uFE0E</span>`;
        }
        return html`<div class="title ${one ? 'one' : 'many'}" data-window-drag>
            <aim-window-controls side="start"></aim-window-controls>
            ${one
                ? nothing
                : html`<button class="tool menu" title=${t('Menu')} aria-haspopup="dialog" @click=${this.#openDrawer}>
                      ${icon('menu', 20)}<span class="sr-only">${t('Menu')}</span>${badge}
                  </button>`}
            <button
                class="me"
                data-window-drag-through
                aria-haspopup="menu"
                @click=${this.#titleClick}
                @contextmenu=${this.#meAux}
                @keydown=${this.#meKey}
                @pointerdown=${this.#mePressStart}
                @pointermove=${(e: PointerEvent) => this.#pressMove(e)}
                @pointerup=${() => this.#cancelPress()}
                @pointercancel=${() => this.#cancelPress()}
            >
                ${face}
                <span class="heading">
                    <strong>${name}</strong>
                    ${line || a?.catchingUp(acc)
                        ? html`<span class="line">
                              <span class="presence ${tone ? `presence--${tone}` : ''}">${line}</span>
                              ${a?.catchingUp(acc) ? html`<span class="spinner" role="img" aria-label=${t('Catching up on the archive')} title=${t('Catching up on the archive')}></span>` : nothing}
                          </span>`
                        : nothing}
                </span>
            </button>
            ${this.#findButton()}
            ${acc
                ? html`<button class="tool compose" title=${t('New chat, group or channel')} aria-haspopup="menu" @click=${this.#composeMenu}>
                      ${icon('compose', 18)}<span class="sr-only">${t('New chat, group or channel')}</span>
                  </button>`
                : nothing}
            <aim-window-controls side="end"></aim-window-controls>
        </div>`;
    }

    /**
     * The header line without an account (a list before the account in
     * front is known): nothing to name, but the glass, so the search row
     * away by default can still be brought out.
     */
    #bareTitle() {
        return html`<div class="title bare" data-window-drag>
            <aim-window-controls side="start"></aim-window-controls>
            <span class="spacer"></span>
            ${this.#findButton()}
            <aim-window-controls side="end"></aim-window-controls>
        </div>`;
    }

    #findButton() {
        return html`<button class="tool find" title=${t('Search')} aria-expanded=${this.#searchShown ? 'true' : 'false'} @click=${this.#openSearch}>
            ${icon('find', 18)}<span class="sr-only">${t('Search')}</span>
        </button>`;
    }

    /** The drawer, over the window from its start edge (drawer.ts). */
    #openDrawer = () => this.store?.ui.open('drawer');

    /**
     * With one account the title is the account and opens its menu
     * (`accountMenuItems`, under the title); else a room's workspace's name
     * opens the room's page and any other name its view switches, as a
     * right-click does.
     */
    #titleClick = (e: MouseEvent) => {
        const store = this.store;
        if (!store) return;
        if (this.#swallowClick) {
            this.#swallowClick = false;
            return;
        }
        const view = chatActions(store).viewWorkspace();
        const solo = view ? workspaces(store).soloAccount(view) : '';
        const room = chatActions(store).viewRoom();
        if (solo || (this.acc && soleAccount(store) === this.acc && !room)) {
            const at = this.#under(e.currentTarget as Element);
            const one = soleAccount(store) === this.acc;
            store.ui.menu({ ...at, items: accountMenuItems(store, solo || this.acc, one ? { addAccount: this.#addAccount } : {}) });
            return;
        }
        if (room) store.ui.open('mux-room', { acc: room.acc, jid: room.jid });
        else this.#openAux(e.currentTarget as Element);
    };

    /** Add an account…, the shell's sheet (app-shell.ts listens). */
    #addAccount = () => this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));

    /**
     * The list's view switches (`viewMenuItems`), on a right-click, the
     * context-menu key (Shift+F10) or a long press on the title. Under the
     * title, wherever the press was.
     */
    #meAux = (e: MouseEvent) => {
        e.preventDefault();
        // A touch's own contextmenu, before our timer: the click after it opens nothing.
        if (this.#press) this.#swallowClick = true;
        this.#cancelPress();
        this.#openAux(e.currentTarget as Element);
    };

    /**
     * The menu key and Shift+F10 on the title open the view switches
     * themselves: not every engine turns them into a contextmenu.
     */
    #meKey = (e: KeyboardEvent) => {
        if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
        e.preventDefault();
        this.#openAux(e.currentTarget as Element);
    };

    #openAux(row: Element) {
        const store = this.store;
        if (!store) return;
        const at = this.#under(row);
        store.ui.menu({ ...at, items: viewMenuItems(store) });
    }

    /** A touch held on the title opens the view switches, as a right-click does (the chat rows' long press). */
    #mePressStart = (e: PointerEvent) => {
        this.#cancelPress();
        this.#swallowClick = false;
        if (e.pointerType !== 'touch') return;
        const row = e.currentTarget as Element;
        const { clientX: x, clientY: y } = e;
        const timer = setTimeout(() => {
            this.#press = undefined;
            this.#swallowClick = true;
            this.#openAux(row);
            // The engine's own long press of this touch would close it (hold-until-lift.ts).
            holdUntilLift();
        }, LONG_PRESS_MS);
        this.#press = { timer, x, y };
    };

    /** Where a menu from the title opens: under it, at its left edge. */
    #under(row: Element): { x: number; y: number } {
        const r = row.getBoundingClientRect();
        return { x: r.left, y: r.bottom + 4 };
    }

    /**
     * The pencil's menu: New chat, New room, then the `compose` menu (Join
     * room -- New room's dialog in its other mode, room-sheet.ts -- Find
     * people, Invite). The floating pencil of a phone
     * opens the same menu, upwards from itself (the user, 2026-11-09: "the
     * bottom's Write button in Android should also behave like a pencil").
     */
    #composeMenu = (e: MouseEvent) => {
        if (!this.store) return this.#newChat();
        const store = this.store;
        const r = (e.currentTarget as Element).getBoundingClientRect();
        const fab = (e.currentTarget as Element).classList.contains('fab');
        const items: MenuItem[] = [
            { label: t('New chat…'), icon: 'compose', run: this.#newChat },
            { label: t('New room…'), icon: 'group', disabled: !this.acc, run: () => store.ui.open('create-room', { acc: this.acc }) },
            ...menuItems('compose', {}, store),
        ];
        store.ui.menu(fab ? { x: r.right, y: r.top - 8, up: true, items } : { x: r.right, y: r.bottom + 4, items });
    };

    /**
     * The unread messages of the accounts the list does not show: every
     * account but the one in front, or with a workspace in front those it
     * does not take.
     */
    #othersUnread(store: Store): number {
        const unread = unreadTotal(store);
        const view = chatActions(store).viewWorkspace();
        const shown = view ? workspaces(store).accountsOf(view) : [this.acc];
        return store.state.accounts.reduce((n, x) => (shown.includes(x) ? n : n + unread.of(x)), 0);
    }

    #newChat = () => {
        if (this.store) this.store.ui.open('new-chat', { acc: this.acc });
        else this.dispatchEvent(new CustomEvent('new-chat', { detail: { acc: this.acc }, bubbles: true, composed: true }));
    };

    override render() {
        const rows = this.#filtered();
        const found = this.#contacts();
        const listed = this.#gatewayFound(rows, found);
        const many = this.#accounts(rows) > 1;
        this.#accountsShown = many ? 2 : 1;
        // The one account the list shows, for the UI's tint with no chat open (state/account-appearance.ts).
        this.#soleAccount = !many && rows.length ? chatAcc(rows[0]!, this.acc) : '';
        // MUX rooms nested, or a room's own workspace flat (protocol/mux.ts nestRooms, roomWorkspaceRows).
        const items = this.#flat(rows);
        this.#lastKids = new Set();
        if (this.store) for (let i = 0; i < items.length; i++) if (this.#childItem(items[i]!) && !(i + 1 < items.length && this.#childItem(items[i + 1]!))) this.#lastKids.add(this.#itemKey(items[i]!));
        this.#order = items.filter((x): x is ChatEntry => !isVoiceRow(x) && !isGhost(x) && !isLiveVoice(x) && !isLiveOccupant(x) && !isCategoryHead(x)).map((c) => this.#key(c));
        // A list of hundreds is drawn by the rows near the view (row-window.ts).
        const shown = this.#rowsWindow.slice(items, this.#itemKey);
        const shownFound = this.#foundWindow.slice(found, this.#key);
        // The search row pulled (or settling after the lift): how far out.
        const pull = this.pullTop > 0 ? this.pullTop : this.settleTop;
        const pulling = pull > 0 && (this.settleTop > 0 || !this.#searchShown);
        return html`
            <header data-window-drag>
                ${this.#selecting ? this.#selectionBar() : this.acc ? this.#title() : this.#bareTitle()}
                <label class="sr-only" for="chat-filter">${t('Filter conversations')}</label>
                <div
                    class="search-row ${pulling ? `pulling${pull >= REVEAL_AT ? ' ready' : ''}` : ''}"
                    ?hidden=${!this.#searchShown && !(pull > 0)}
                    style=${pulling ? `--pull:${pull.toFixed(3)};--pull-h:${Math.round(pull * 42)}px` : nothing}
                >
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
                        <button class="close-search" title=${t('Close search')} @click=${this.#closeSearch}>
                            ${icon('close', 16)}<span class="sr-only">${t('Close search')}</span>
                        </button>
                    </div>
                </div>
                ${this.#groupsShown
                    ? html`<aim-group-bar .store=${this.store!} .rows=${chatActions(this.store!).workspaceRows(this.chats, this.acc)}></aim-group-bar>`
                    : nothing}
            </header>
            <div
                class="scroll"
                @scroll=${this.#onScroll}
                @pointerdown=${(e: PointerEvent) => {
                    this.#rowSwipe.down(e);
                    this.#pull.pointerdown(e);
                }}
                @pointermove=${(e: PointerEvent) => {
                    this.#rowSwipe.move(e);
                    this.#pull.pointermove(e);
                }}
                @pointerup=${(e: PointerEvent) => {
                    this.#rowSwipe.up(e);
                    this.#pull.pointerup(e);
                }}
                @pointercancel=${this.#rowSwipe.up}
                @touchstart=${this.#touchstart}
                @touchmove=${this.#touchmove}
                @touchend=${this.#touchend}
                @touchcancel=${this.#touchend}
            >
                ${this.store ? html`<aim-delivery-banner .store=${this.store} .acc=${this.acc}></aim-delivery-banner>` : nothing}
                ${this.store ? html`<aim-room-invites-card .store=${this.store} .acc=${this.acc}></aim-room-invites-card>` : nothing}
                ${this.store ? html`<aim-blocked-strangers-card .store=${this.store} .acc=${this.acc}></aim-blocked-strangers-card>` : nothing}
                ${rows.length || items.length
                    ? html`${this.store && this.filter ? html`<div class="section">${t('Chats')}</div>` : nothing}
                          <ul class="chats" style=${shown.windowed ? `padding-top:${shown.before}px;padding-bottom:${shown.after}px` : nothing}>
                              ${repeat(shown.rows, this.#itemKey, (c, i) =>
                                  isCategoryHead(c)
                                      ? this.#categoryHead(c)
                                      : isVoiceRow(c)
                                      ? this.#voiceRow(c)
                                      : isGhost(c)
                                        ? this.#ghost(c)
                                        : isLiveVoice(c)
                                          ? this.#liveVoice(c)
                                          : isLiveOccupant(c)
                                            ? this.#liveOccupant(c)
                                            : this.#row(c, many, shown.windowed ? [shown.first + i + 1, items.length] : null, true),
                              )}
                          </ul>`
                    : this.store && this.filter
                      ? nothing
                      : html`<p class="empty">${this.#emptyText()}</p>`}
                ${found.length
                    ? html`<div class="section">${t('Contacts')}</div>
                          <ul class="contacts" style=${shownFound.windowed ? `padding-top:${shownFound.before}px;padding-bottom:${shownFound.after}px` : nothing}>
                              ${repeat(shownFound.rows, this.#key, (c, i) => this.#row(c, many, shownFound.windowed ? [shownFound.first + i + 1, found.length] : null))}
                          </ul>`
                    : nothing}
                ${listed.rows.length
                    ? html`<div class="section gateway-section">${listed.network}</div>
                          <ul class="gateway-chats">
                              ${repeat(listed.rows, (c) => chatKey(chatAcc(c, this.acc), c.jid), (c) => this.#row(c, many))}
                          </ul>
                          ${listed.more > 0
                              ? html`<p class="empty gateway-more">${tn('{n} more: type more of the name', '{n} more: type more of the name', listed.more)}</p>`
                              : nothing}`
                    : nothing}
                ${this.store
                    ? html`<aim-message-hits
                          .store=${this.store}
                          .acc=${this.acc}
                          .query=${this.filter}
                          .chatMatches=${rows.length + found.length + listed.rows.length}
                      ></aim-message-hits>`
                    : nothing}
            </div>
            ${this.peekTab ? this.#peekPage() : nothing}
            ${this.acc
                ? html`<button class="fab" title=${t('New chat, group or channel')} aria-haspopup="menu" @click=${this.#composeMenu}>
                      ${icon('compose', 26)}<span class="sr-only">${t('New chat, group or channel')}</span>
                  </button>`
                : nothing}
        `;
    }

    /**
     * The accounts the shown rows are of, by more than one of which each row
     * names its own: one since the list is the account in front's, but a
     * list given rows of several (a bare list with no store) still says so.
     */
    /** Whether the last drawing held rows of more than one account (their colours then matter). */
    #accountsShown = 1;
    #soleAccount = '';

    #accounts(rows: readonly ChatEntry[]): number {
        return new Set(rows.map((c) => chatAcc(c, this.acc))).size;
    }

    #flat(rows: ChatEntry[]): ListItem[] {
        // Whether the server has a MUX service, read once connected: the pencil's menu offers its rooms then.
        if (this.store && this.acc && this.store.state.connState[this.acc] === 'connected') mux(this.store).services(this.acc);
        // A search lists every channel it finds, each a row of its own.
        if (!this.store || this.filter.trim()) return rows;
        // A room's own workspace draws its channels even before libtacky says a row is the room's.
        if (!rows.some((c) => !!c.mux_room) && !chatActions(this.store).viewRoom()) return rows;
        return mux(this.store).flat(rows, (c) => chatAcc(c, this.acc));
    }

    #itemKey = (x: ListItem) =>
        isCategoryHead(x)
            ? `mux-cat\u001f${x.acc}\u001f${x.room}\u001f${x.name}`
            : isVoiceRow(x)
            ? `mux-voice\u001f${x.acc}\u001f${x.jid}`
            : isGhost(x)
              ? `mux-ghost\u001f${x.acc}\u001f${x.jid}`
              : isLiveVoice(x)
                ? `mux-live\u001f${x.acc}\u001f${x.jid}`
                : isLiveOccupant(x)
                  ? `mux-occ\u001f${x.acc}\u001f${x.jid}\u001f${x.occupant_id}`
                  : this.#key(x);

    /**
     * A channel of the room with no chat row (Discord's dimmed channel),
     * under an unfolded room or in the room's own workspace: a press joins
     * a text one and opens its chat, no sheet between; a voice one's joins
     * its call (as the room page's voice row does). A feed channel stays
     * "Later"; one requiring what this app lacks says so, never joined.
     */
    /** A category's small heading between an unfolded room's channels (lane CG): the guide runs on beside it. */
    #categoryHead(h: MuxCategoryHead) {
        return html`<li class="mux-cat" data-category=${h.name} aria-hidden="true"><span class="face"></span><span class="label">${h.name}</span></li>`;
    }

    #ghost(g: MuxGhost) {
        const lacks = mlsChannels(this.store!).missing(g.acc, g);
        const text = g.kind === 'text' && !lacks.length;
        const voice = g.kind === 'voice' && !lacks.length;
        const live = text || voice;
        const line = lacks.length ? needsAppText(lacks) : text ? t('Not joined') : voice ? this.#voiceLine(g) : t('Later');
        const setIn = !chatActions(this.store!).viewRoom();
        const last = this.#lastKids.has(this.#itemKey(g));
        // A text channel not joined reads dim and slanted; a voice one plain, its people after it while its call is on.
        return html`<li
            class="mux-channel mux-ghost compact ${setIn ? 'set-in' : ''} ${last ? 'last' : ''} ${text || !live ? 'unjoined' : ''} ${live ? '' : 'later quiet'} ${lacks.length ? 'needs' : ''}"
            data-jid=${g.jid}
        >
            <button
                class="row"
                aria-disabled=${live ? 'false' : 'true'}
                aria-label=${`${g.name}, ${line}`}
                @click=${() => {
                    if (text) void mux(this.store!).openChannel(g.acc, g.jid);
                    else if (voice) this.#joinVoice(g);
                }}
            >
                <span class="face"></span>
                <span class="who">
                    <span class="line">
                        <span class="title" title=${line}>
                            <span class="kind-glyph">${g.kind === 'voice' ? icon('volumeUp', 16) : requiresMegolm(g) ? megolmGlyph(16) : channelGlyph(this.store, g.acc, requiresMls(g), 16)}</span>
                            <span class="name">${g.name}</span>
                            ${voice ? this.#inVoice(g) : nothing}
                        </span>
                    </span>
                </span>
            </button>
        </li>`;
    }

    /**
     * A voice channel the user shows in the list: "Voice · Room", who is in
     * it when that is known without asking (state/mux-voice.ts: a watched
     * list, or the #info form read already); a press joins its call into
     * the group-call grid, as the room page's voice row does, or brings the
     * grid back while we are in it.
     */
    #voiceRow(v: MuxVoiceRow) {
        // A channel that requires what this app lacks: dimmed, never joined.
        const lacks = mlsChannels(this.store!).missing(v.acc, v);
        const m = mux(this.store!);
        const chName = m.channel(v.acc, v.room, v.jid)?.name || v.name;
        const roomName = m.roomName(v.acc, v.room);
        const name = `${chName} · ${roomName}`;
        const line = lacks.length ? needsAppText(lacks) : this.#voiceLine(v);
        const open = gridKey(v.acc, v.jid) === gridKey(this.selectedAcc || this.acc, this.selected);
        return html`<li class="mux-voice ${lacks.length ? 'needs' : ''}" data-jid=${v.jid} aria-current=${open ? 'true' : 'false'}>
            <button class="row" aria-disabled=${lacks.length ? 'true' : 'false'} aria-label=${`${name}, ${line}`} @click=${() => !lacks.length && this.#joinVoice(v)}>
                <span class="face voice-face">${icon('volumeUp', 22)}</span>
                <span class="who">
                    <span class="line"><span class="title">${roomChip(roomName)}<span class="name">${chName}</span></span></span>
                    <span class="line"><span class="preview">${line}</span></span>
                </span>
            </button>
        </li>`;
    }

    /**
     * A voice channel's people beside its name while its call is on, as far
     * as known without asking: "· 3" and their pictures, four at most.
     */
    #inVoice(v: MuxGhost) {
        if (groupCallGrid(this.store!).call(gridKey(v.acc, v.jid))) return html`<span class="in-voice">· ${t('You are in this call')}</span>`;
        const mv = muxVoice(this.store!);
        const list = mv.occupants(v.acc, v.jid);
        const n = list?.length ?? mv.peekInfo(v.acc, v.jid)?.participants ?? 0;
        if (!n) return nothing;
        const shown = (list ?? []).slice(0, 4);
        return html`<span class="in-voice" title=${tn('{n} in voice', '{n} in voice', n)}>· ${n}</span>${shown.length
                ? html`<span class="voice-faces" aria-hidden="true"
                      >${shown.map((o) => html`<aim-avatar .acc=${v.acc} .name=${o.nick} nobadge></aim-avatar>`)}${n > shown.length
                          ? html`<span class="more">+${n - shown.length}</span>`
                          : nothing}</span
                  >`
                : nothing}`;
    }

    /**
     * The voice channel whose call we are in, at the top of the list in its
     * room's block (Discord's live channel): its glyph lit, its name, "Live"
     * and how long; a press brings the call up, its menu (the button, a
     * right-click, a long press) shares the screen, invites into it, leaves.
     */
    #liveVoice(v: MuxLiveVoice) {
        const grid = groupCallGrid(this.store!);
        const k = gridKey(v.acc, v.jid);
        const c = grid.call(k);
        const name = mux(this.store!).channel(v.acc, v.room, v.jid)?.name || v.name;
        // No clock here (the list is not drawn every second): live or not, and how many are in.
        const n = muxVoice(this.store!).occupants(v.acc, v.jid)?.length ?? 0;
        const line = !c || gridCallElapsed(c) === null ? t('Connecting…') : tn('Live · {n} in voice', 'Live · {n} in voice', n);
        const menu = (x: number, y: number) => this.store!.ui.menu({ x, y, title: name, items: liveChannelMenu(this.store!, v.acc, v.jid, v.room) });
        return html`<li class="mux-live-voice compact ${v.setIn ? 'set-in' : ''}" data-jid=${v.jid}>
            <button
                class="row"
                aria-label=${`${name}, ${line}`}
                @click=${() => {
                    if (this.#swallowClick) {
                        this.#swallowClick = false;
                        return;
                    }
                    grid.open(k);
                }}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    this.#cancelPress();
                    menu(e.clientX, e.clientY);
                }}
                @pointerdown=${(e: PointerEvent) => {
                    this.#cancelPress();
                    this.#swallowClick = false;
                    if (e.pointerType !== 'touch') return;
                    const { clientX: x, clientY: y } = e;
                    const timer = setTimeout(() => {
                        this.#press = undefined;
                        this.#swallowClick = true;
                        menu(x, y);
                        holdUntilLift();
                    }, LONG_PRESS_MS);
                    this.#press = { timer, x, y };
                }}
                @pointerup=${() => this.#cancelPress()}
                @pointercancel=${() => this.#cancelPress()}
            >
                <span class="face"></span>
                <span class="who">
                    <span class="line">
                        <span class="title">
                            <span class="kind-glyph live-face">${icon('volumeUp', 16)}</span>
                            <span class="name">${name}</span>
                            <span class="preview live-line">${line}</span>
                        </span>
                    </span>
                </span>
            </button>
            <button
                class="head-button live-menu"
                aria-haspopup="menu"
                aria-label=${t('Voice channel actions')}
                title=${t('Actions')}
                @click=${(e: MouseEvent) => {
                    const r = (e.currentTarget as Element).getBoundingClientRect();
                    this.store!.ui.menu({ x: Math.max(0, r.right - 240), y: r.bottom + 4, title: name, items: liveChannelMenu(this.store!, v.acc, v.jid, v.room) });
                }}
            >
                ${icon('moreHoriz', 18)}
            </button>
        </li>`;
    }

    /** One participant of our call, under the live channel (views/mux-voice.ts). */
    #liveOccupant(o: MuxLiveOccupant) {
        return html`<li class="mux-occupant ${o.setIn ? 'set-in' : ''} ${this.#lastKids.has(this.#itemKey(o)) ? 'last' : ''}" data-occupant=${o.occupant_id}>
            <aim-live-voice-occupant .store=${this.store!} .acc=${o.acc} .channel=${o.jid} occupant=${o.occupant_id}></aim-live-voice-occupant>
        </li>`;
    }

    /** A voice channel row's second line: in its call, how many are, else what it is. */
    #voiceLine(v: MuxVoiceRow | MuxGhost): string {
        if (groupCallGrid(this.store!).call(gridKey(v.acc, v.jid))) return t('You are in this call');
        const mv = muxVoice(this.store!);
        const n = mv.occupants(v.acc, v.jid)?.length ?? mv.peekInfo(v.acc, v.jid)?.participants ?? 0;
        return n ? tn('{n} in voice', '{n} in voice', n) : t('Voice channel');
    }

    #joinVoice(v: MuxVoiceRow | MuxGhost): void {
        const grid = groupCallGrid(this.store!);
        const k = gridKey(v.acc, v.jid);
        if (grid.call(k)) grid.open(k);
        else void muxVoice(this.store!).join(v.acc, v.jid, v.room);
    }

    /** The channel a room's newest message came from, as its row's preview names it: "#dev". */
    #fromName(acc: string, room: string, jid: string, roomName: string): string {
        const row = this.chats.find((x) => roomOf(x.jid).toLowerCase() === jid && chatAcc(x, this.acc) === acc);
        const name = channelName(row ?? { jid, name: '' }, roomName, mux(this.store!).channel(acc, room, jid));
        return `#${name}`;
    }

    /**
     * A joined channel's one compact line under its room (or in the room's
     * own workspace): the picture's column empty but for the guide (and a
     * pick's check), the kind's glyph and the name, who is typing as a dot,
     * then the pin, the bell and the badge.
     */
    #compactInner(acc: string, c: ChatEntry, name: string, tone: string, following: boolean, muted: boolean, picking: boolean, picked: boolean, lacks: readonly string[]) {
        const typed = this.store ? typing(this.store).who(acc, c.jid).length > 0 : false;
        return html`<span class="face">${picking ? html`<span class="pick" aria-hidden="true">${picked ? icon('check', 14) : nothing}</span>` : nothing}</span>
            <span class="who">
                <span class="line">
                    <span class="title" title=${lacks.length ? needsAppText(lacks) : nothing}>
                        <span class="kind-glyph" title=${t('Channel')}>${channelGlyph(this.store, acc, c, 16)}</span>
                        <span class="name ${tone}">${name}</span>
                        ${following ? html`<span class="kind kind--following" title=${t('Following without joining')}>${t('Following')}</span>` : nothing}
                        ${typed ? html`<span class="typing-line" aria-hidden="true">${typingDots()}</span>` : nothing}
                    </span>
                    <span class="marks">
                        ${c.pinned ? html`<span class="state pin" title=${t('Pinned')}>${icon('pushPin', 14)}</span>` : nothing}
                        ${notifyMark(c)}
                        ${c.unread
                            ? html`<span class="badge ${c.unread_mentions ? 'badge--mention' : ''} ${muted ? 'badge--muted' : ''}">${c.unread > 99 ? '99+' : c.unread}</span>`
                            : nothing}
                    </span>
                </span>
            </span>`;
    }

    /** Whether an item of the list is a channel set in under its room's row (its guide runs down beside it). */
    #childItem(x: ListItem): boolean {
        if (isCategoryHead(x)) return true;
        if (isGhost(x)) return !chatActions(this.store!).viewRoom();
        if (isLiveVoice(x)) return x.setIn;
        if (isLiveOccupant(x)) return !!x.setIn;
        if (isVoiceRow(x)) return false;
        return !!x.mux_place?.inner?.setIn;
    }

    /** The keys of each room's last set-in item, where its guide ends. */
    #lastKids = new Set<string>();

    #row(c: PlacedRow, many: boolean, pos: [number, number] | null = null, closable = false) {
        const acc = chatAcc(c, this.acc);
        const key = this.#key(c);
        // The row's revealed buttons: Close, Mute and Pin, as its menu has them (row-swipe.ts).
        const swipe = closable ? this.#swipeTarget(acc, c, key) : null;
        const self = isSelfChat(c, acc);
        const pm = isPm(c);
        // A secret chat (OTR, this device only) is the contact's: their name
        // and picture, a padlock before the name, Telegram's way.
        const otr = isSecret(c);
        const peer = otr ? secretPeer(c) : c.jid;
        // A private message is the occupant's in the room they are in: "nick
        // · Room". The chat with oneself is ours: our name and picture, or
        // "Saved messages" and a bookmark with Appearance's switch on.
        const name = self
            ? selfTitle(this.store, acc)
            : pm
              ? `${pmNick(c)} · ${pmRoomName(c)}`
              : otr
                ? secretName(c, this.chats)
                : c.name || shortJid(c.jid);
        // A MUX room's row is its lobby, under the room's name; any other channel reads "Channel · Room",
        // or its own name alone under its room's row or in the room's own workspace (mux_place).
        const place0 = c.mux_place;
        const placeRoom = place0?.inner?.room ?? place0?.head?.room ?? '';
        const muxRoom = c.mux_room ? roomOf(c.mux_room).toLowerCase() : placeRoom;
        const mx = muxRoom && this.store ? mux(this.store) : null;
        const roomName = mx ? mx.roomName(acc, muxRoom) : '';
        const lobby = !!mx && roomOf(c.jid).toLowerCase() === muxRoom;
        const chan = !!mx && !lobby;
        const inner = !!place0?.inner;
        const head = place0?.head ?? null;
        // A channel that requires what this app lacks: dimmed, its line saying what it needs.
        const lacks = c.mux_room && this.store ? mlsChannels(this.store).missing(acc, c) : [];
        const chanName = chan ? channelName(c, roomName, mx!.channel(acc, muxRoom, channelOfRow(c))) : '';
        // A channel under its room, or in the room's own workspace: one compact line (the user, 2026-11-27).
        const compact = inner && !lobby;
        // A channel on a row of its own (pinned, Show in chat list): the room's picture, the room as a chip before its name.
        const own = chan && !inner && !head;
        const shownName = head || lobby ? roomName : chan ? chanName : name;
        // The room's row: the channel its newest message came from, before the preview ("#dev · pavel: text").
        const from = head?.from && mx ? this.#fromName(acc, muxRoom, head.from, roomName) : '';
        const open = c.jid === this.selected && acc === (this.selectedAcc || this.acc);
        // A message this device could not read is never the preview (tacky
        // keeps it out of last_message; an older backend did not).
        const parts = c.last_message && !c.last_message.unreadable ? previewParts(c.last_message, c.groupchat, selfName(this.store, acc)) : { lead: '', forwarded: false, kind: '' as PreviewKind, words: '' };
        const hasPreview = !!(parts.lead || parts.forwarded || parts.kind || parts.words);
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
        // A destroyed room's name is struck through (state/destroyed-rooms.ts).
        const gone = c.groupchat && c.room_state !== 'joined' && !!this.store && !!destroyedRooms(this.store).get(acc, c.jid);
        // A room followed by MUC/Sub and not joined (state/room-follow.ts): its
        // messages come all the same, so it is not dimmed; a mark says so.
        const following = c.groupchat && c.followed === true && !inRoom(c) && !gone;
        const tone = gone ? 'name--destroyed' : following ? '' : c.groupchat && c.room_state ? `name--${c.room_state}` : '';
        const tick = tickStatus(c.last_message);
        // Asking to be a contact: answered from the bar in their chat, never here.
        const asking = !!this.store && !c.groupchat && subscriptionRequests(this.store).pending(acc, c.jid);
        const engaged = !!this.store && !c.groupchat && typing(this.store).engaged(acc, c.jid);
        // An OTR secret chat's dot is its contact's, as their ordinary row has it.
        const peerRow = otr ? this.chats.find((x) => x.jid === peer && chatAcc(x, this.acc) === acc) : undefined;
        const presence = otr ? (c.presence ?? peerRow?.presence) : c.presence;
        const idleSince = otr ? (c.idle_since ?? peerRow?.idle_since) : c.idle_since;
        // The last known presence while the session is not sure of it yet (state/last-presence.ts).
        const stale = otr ? c.presence === undefined && !!peerRow?.presence_stale : !!c.presence_stale;
        // Every contact's dot, a gateway's too, its network's badge on the
        // picture's other corner (the user, 2026-11-07: "the presence dot
        // back in its usual corner for every contact, Telegram ones
        // included"; from 2026-11-04 the badge stood in for it), read as
        // every other row with a picture reads it (state/presence-dot.ts).
        const dot = c.groupchat || self || pm ? null : presenceDot(this.store, acc, peer, { presence, idle_since: idleSince, presence_stale: stale }, engaged);
        // The media kind's glyph; never a thumbnail, which made the rows
        // two heights (the user, 2026-10-25, over #34's thumbnails).
        const media = parts.kind ? icon(KIND_ICON[parts.kind], 14) : nothing;
        // A Telegram secret chat: the contact's picture, Telegram's blue lock
        // after the name (grey while asked or offered, the name struck once
        // ended), and where it stands in place of an empty preview; an offer
        // carries Accept and Decline.
        const secret = isMtproto(c) && !!this.store;
        const sinfo = secret ? mtproto(this.store!).info(acc, c.jid) : null;
        const sstate = sinfo?.state ?? '';
        // A Telegram-style one with an XMPP contact's device (experimental):
        // the same lock, its words saying once ready whether the key was compared.
        const direct = secret && (isMtprotoDirect(c) || !!sinfo?.direct);
        const secretLabel = direct
            ? sstate === 'ready'
                ? directLockLabel(!!sinfo?.verified)
                : t('Telegram-style secret chat')
            : t('Telegram secret chat');
        // A name its person chose and nobody vouched for has their address
        // beside it, dim, on the same line, or a gateway network's mark
        // before it (state/stranger-name.ts).
        const hint = self || pm || otr ? NO_HINT : strangerHint(this.store, acc, c);
        // The account's colour, where the list holds more than one account (state/account-color.ts).
        const accTone = many && acc && this.store ? accountColor(this.store, acc) : '';
        // Its name after the chat's, once Settings, Accounts turns it on (off by default: the ring tells them apart).
        const accLabel = many && !!acc && !!this.store && this.store.settings.get(ACCOUNT_LABELS, '0') === '1';
        // data-pinned, data-muted and data-unread: the row's state for end-to-end tests (issue #68), muted even with nothing unread.
        // A pinned row of the list's own run (not a search's contact): its account and place, for the Ctrl+drag (pin-drag.ts).
        const place = closable && c.pinned ? c.pinned : 0;
        const drop = this.pinDrop?.key === key ? `pin-drop-${this.pinDrop.edge}` : '';
        // Selection mode (state/chat-selection.ts): the list's own rows take a check, a press picks.
        const sel = closable && this.store ? chatSelection(this.store) : null;
        const picking = !!sel?.on;
        const picked = !!sel?.has(key);
        return html`<li
            class="${picking ? 'picking' : ''} ${picked ? 'picked' : ''} ${chan ? 'mux-channel' : ''} ${inner && place0!.inner!.setIn ? 'set-in' : ''} ${compact ? `compact ${c.unread ? 'unread' : ''} ${muted ? 'quiet' : ''} ${inRoom(c) ? '' : 'unjoined'} ${this.#lastKids.has(key) ? 'last' : ''}` : ''} ${head ? 'mux-head' : ''} ${head?.live ? 'mux-live' : ''} ${lacks.length ? 'needs' : ''} ${this.swipeKey === key ? 'swiping' : ''} ${this.revealKey === key ? 'revealed' : ''} ${this.pinDragKey === key ? 'pin-dragging' : ''} ${drop}"
            style=${swipe ? `--reveal-w:${swipe.width}px` : nothing}
            data-place=${place || nothing}
            data-acc=${place ? acc : nothing}
            aria-current=${open ? 'true' : 'false'}
            aria-posinset=${pos ? pos[0] : nothing}
            aria-setsize=${pos ? pos[1] : nothing}
            data-jid=${c.jid}
            data-secret=${secret ? sstate || 'unknown' : otr ? c.otr_state || 'plaintext' : nothing}
            ?data-pinned=${!!c.pinned}
            ?data-selected=${picked}
            ?data-muted=${muted}
            data-unread=${c.unread ?? 0}
        >
            ${swipe && (this.swipeKey === key || this.revealKey === key)
                ? html`<div class="row-actions" style=${`--reveal-w:${swipe.width}px`}>
                      ${swipe.actions.map(
                          (act) => html`<button
                              class="row-action row-${act.kind}"
                              aria-label=${act.label}
                              tabindex=${this.revealKey === key ? '0' : '-1'}
                              @click=${() => {
                                  this.#rowSwipe.hide();
                                  act.run();
                              }}
                          >
                              ${icon(act.icon, 20)}<span aria-hidden="true">${act.word}</span>
                          </button>`,
                      )}
                  </div>`
                : nothing}
            <button
                class="row"
                part=${open ? 'chat-row chat-row-open' : 'chat-row'}
                aria-pressed=${picking ? String(picked) : nothing}
                @click=${(e: MouseEvent) => {
                    if (this.#pinDrag.swallows(e)) return;
                    if (this.#rowSwipe.swallows(e)) return;
                    if (this.#swallowClick) {
                        this.#swallowClick = false;
                        return;
                    }
                    if (sel && this.#pickPress(e, key)) return;
                    this.#open(acc, c.jid);
                }}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    this.#cancelPress();
                    if (picking) {
                        if (!picked) sel!.toggle(key);
                        this.#batchMenu({ x: e.clientX, y: e.clientY });
                    } else this.#menu(c, e.clientX, e.clientY);
                }}
                @pointerdown=${(e: PointerEvent) => {
                    if (this.store && !picking && this.#pinDrag.down(e, { acc, jid: c.jid, key, pinned: place }, e.currentTarget as Element)) return;
                    this.#pressStart(c, e, picking ? key : '');
                    if (!picking) this.#rowSwipe.down(e, swipe, e.currentTarget as HTMLElement);
                }}
                @pointermove=${(e: PointerEvent) => {
                    this.#pinDrag.move(e);
                    this.#pressMove(e);
                }}
                @pointerup=${(e: PointerEvent) => {
                    this.#pinDrag.up(e);
                    this.#cancelPress();
                }}
                @pointercancel=${() => {
                    this.#pinDrag.cancel();
                    this.#cancelPress();
                }}
                @dragstart=${(e: DragEvent) => {
                    if (this.#pinDrag.pressed) e.preventDefault();
                }}
            >
                ${compact
                    ? this.#compactInner(acc, c, chanName, tone, following, muted, picking, picked, lacks)
                    : html`<span class="face">
                    <aim-avatar
                        .acc=${acc}
                        .jid=${secret ? mtprotoPeer(c) : own || head ? muxRoom : peer}
                        .nick=${pm ? pmNick(c) : ''}
                        .name=${pm ? pmNick(c) : name}
                        ?room=${c.groupchat}
                        .mark=${self ? selfMark(this.store) : ''}
                        .ring=${accTone}
                    ></aim-avatar>
                    ${presenceDotMark(dot)}
                    ${picking ? html`<span class="pick" aria-hidden="true">${picked ? icon('check', 14) : nothing}</span>` : nothing}
                </span>
                <span class="who">
                    <span class="line">
                        <span class="title">
                            ${own ? roomChip(roomName) : nothing}
                            ${c.groupchat
                                ? chan && !head
                                    ? html`<span class="room-glyph channel-glyph" title=${t('Channel')}>${channelGlyph(this.store, acc, c)}</span>`
                                    : lobby || head
                                      ? html`<span class="room-glyph" title=${t('Room')}>${mlsChannels(this.store!).isMls(acc, c) ? channelGlyph(this.store, acc, c) : icon('forum', 14)}</span>`
                                      : html`<span class="room-glyph" title=${t('Room')}>${icon('group', 14)}</span>`
                                : nothing}
                            ${pm
                                ? html`<span class="room-glyph pm-glyph" title=${t('Private message')}>${icon('chatBubble', 14)}</span>`
                                : nothing}
                            ${otr ? kindLock('otr', 14, lockLabel(c.otr_trust ?? 'untrusted')) : nothing}
                            ${secret ? kindLock('telegram', 14, secretLabel, sstate === 'ready') : nothing}
                            ${strangerGlyph(hint)}<span class="name ${tone} ${sstate === 'ended' ? 'name--ended' : ''} ${hinted(hint) ? 'name--stranger' : ''}">${shownName}</span>
                            ${addressTag(hint.address)}
                            ${accLabel ? html`<span class="acct" title=${acc} style=${accTone ? `--acct:${accTone}` : nothing}>${accountLabel(this.store, acc)}</span>` : nothing}
                            ${blocked ? html`<span class="kind kind--blocked" title=${t('Blocked')}>${icon('block', 11)}${t('Blocked')}</span>` : nothing}
                            ${following ? html`<span class="kind kind--following" title=${t('Following without joining')}>${t('Following')}</span>` : nothing}
                        </span>
                        <span class="when">${rowStamp(c.last_activity)}</span>
                    </span>
                    <span class="line">
                        <span class="preview">${direct ? experimentalBadge() : nothing}
                            ${lacks.length
                                ? html`<span class="needs-line">${needsAppText(lacks)}</span>`
                                : typed
                                ? html`<span class="typing-line">${typingDots()}${typed}</span>`
                                : draft
                                  ? html`<span class="draft">${t('Draft:')}</span> ${draft}`
                                  : hasPreview
                                    ? html`${from ? html`<span class="from">${from}</span> · ` : ''}${parts.lead ? html`<span class="lead">${parts.lead}</span> ` : ''}${parts.forwarded
                                          ? html`<span class="media forwarded" title=${t('Forwarded')}>${icon('forward', 14)}</span>`
                                          : ''}${parts.kind ? html`<span class="media">${media}</span>` : ''}${parts.words}`
                                    : asking
                                      ? html`<span class="asking">${t('wants to be a contact')}</span>`
                                      : secret
                                        ? html`<span class="secret-state ${sstate === 'offered' ? 'asking' : ''}"
                                              >${sstate === 'offered' ? t('invites you to a secret chat') : secretStateText(sstate, name, '', direct, sinfo?.reason ?? '') || secretLabel}</span
                                          >`
                                        : otr
                                          ? html`<span class="secret-state ${c.otr_state === 'pending' ? 'asking' : ''}">${secretListLine(c)}</span>`
                                          : mx
                                            ? inRoom(c)
                                                ? nothing
                                                : html`<span class="not-joined">${t('Not joined')}</span>`
                                            : c.groupchat
                                              ? roomOf(c.jid)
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
                            ${c.pinned ? html`<span class="state pin" title=${t('Pinned')}>${icon('pushPin', 15)}</span>` : nothing}
                            ${notifyMark(c)}
                            ${c.unread
                                ? html`<span class="badge ${c.unread_mentions ? 'badge--mention' : ''} ${muted ? 'badge--muted' : ''}"
                                      >${c.unread > 99 ? '99+' : c.unread}</span
                                  >`
                                : nothing}
                        </span>
                    </span>
                </span>`}
            </button>
            ${secret && sstate === 'offered'
                ? html`<div class="secret-offer">
                      <button class="btn btn--quiet decline" @click=${() => void mtproto(this.store!).decline(acc, c.jid)}>${t('Decline')}</button>
                      <button class="btn accept" @click=${() => void mtproto(this.store!).accept(acc, c.jid)}>${t('Accept')}</button>
                  </div>`
                : nothing}
            ${otr && c.otr_state === 'pending' && this.store
                ? html`<div class="secret-offer">
                      <button class="btn btn--quiet decline" @click=${() => secretChats(this.store!).decline(acc, c.jid)}>${t('Decline')}</button>
                      <button class="btn accept" @click=${() => secretChats(this.store!).accept(acc, c.jid)}>${t('Accept')}</button>
                  </div>`
                : nothing}
            ${head?.live
                ? html`<span class="live-mark" role="img" aria-label=${t('In a voice call')} title=${t('In a voice call')}>${icon('volumeUp', 18)}</span>`
                : head
                ? html`<button
                      class="head-button fold"
                      aria-expanded=${head.open ? 'true' : 'false'}
                      title=${head.open ? t('Hide channels') : t('Show channels')}
                      aria-label=${head.open ? t('Hide channels') : t('Show channels')}
                      @click=${(e: Event) => {
                          e.stopPropagation();
                          mux(this.store!).setOpen(acc, head.room, !head.open);
                      }}
                  >
                      ${icon('keyboardArrowDown', 18)}
                  </button>`
                : nothing}
        </li>`;
    }

    /**
     * With a store the rows are the controller's `chats`, the run of its
     * `visible` before the contacts, so the keys that step through the list
     * (`state/keys.ts`) walk the same rows; without one the list orders and
     * narrows them itself.
     */
    #filtered(): ChatEntry[] {
        if (this.store) return chatActions(this.store).chats(this.chats, this.acc || this.store.state.activeAccount);
        const q = this.filter.trim().toLowerCase();
        const self = selfFirst(this.acc);
        const active = this.chats.filter(isListed).sort((a, b) => self(a, b) || byPin(a, b));
        if (!q) return active;
        return active.filter((c) => matchesFilter(c, q, this.acc, '', isSelfChat(c, chatAcc(c, this.acc)) ? selfTitle(this.store, chatAcc(c, this.acc)) : ''));
    }

    /**
     * While the box holds words, the contacts it finds that are no
     * conversation (#32): `chatActions.contacts`, drawn under "Contacts"
     * between the chats and the messages. `visible` puts them after the
     * chats, so Ctrl+Tab and Alt+1..9 reach them in the same order.
     */
    #contacts(): ChatEntry[] {
        if (!this.store || !this.filter.trim()) return [];
        return chatActions(this.store).contacts(this.chats, this.acc || this.store.state.activeAccount);
    }

    /**
     * While the box holds words, the chats a linked gateway lists that match
     * and are neither a chat nor a contact the list shows (state/
     * gateway-contacts.ts): under the network's name, the first 50 and a
     * count of the rest. Opening one adds nobody to the roster.
     */
    #gatewayFound(rows: ChatEntry[], found: ChatEntry[]): { rows: ChatEntry[]; more: number; network: string } {
        const none = { rows: [], more: 0, network: '' };
        if (!this.store || !this.filter.trim()) return none;
        const acc = this.acc || this.store.state.activeAccount;
        const known = new Set([...rows, ...found, ...this.chats.filter((c) => chatAcc(c, acc) === acc)].map((c) => c.jid.toLowerCase()));
        for (const r of this.store.state.roster) known.add(r.jid.toLowerCase());
        const hits = gatewayContacts(this.store).search(acc, this.filter, known);
        if (!hits.hits.length) return none;
        const nets = [...new Set(hits.hits.map((c) => networkName(c.kind)))];
        return { rows: hits.hits.map(gatewayEntry), more: hits.total - hits.hits.length, network: nets.join(' · ') };
    }

    /** Why the list is empty: the search, the workspace in front, or no chat at all. */
    #emptyText(): string {
        if (this.filter && this.chats.some(isListed)) return t('Nothing matches.');
        if (this.#groupsShown && this.#tabFront() !== 'all' && this.chats.some(isListed)) return t('No chats in this group.');
        if (this.store && workspaces(this.store).railShown && this.chats.some(isListed)) return t('No chats in this workspace.');
        return t('No conversations yet.');
    }

    #setFilter(text: string) {
        // The first words of a search read the gateways' chat lists again.
        if (this.store && text.trim() && !this.filter.trim()) gatewayContacts(this.store).refresh(this.acc || this.store.state.activeAccount);
        this.filter = text;
        if (this.store) chatActions(this.store).setFilter(text);
    }

    /**
     * Esc empties the box before it does anything else (`ConversationsPage.qml`);
     * a row brought out only for this search goes away on the next.
     */
    #filterKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || (!this.filter && !this.searching)) return;
        e.stopPropagation();
        e.preventDefault();
        if (this.filter) this.#setFilter('');
        else this.searching = false;
    };

    /**
     * The search is out for a search (`searching`, or words in the field),
     * not only as the remembered bar: a step back has it to put away.
     */
    get #searchOpen(): boolean {
        return this.searching || this.filter !== '';
    }

    /**
     * A step back (Android's back gesture or button, Esc with the focus
     * elsewhere) with the search open: the words go and a row brought out
     * for this search goes with them, before the app is left (the user,
     * 2026-11-04: "When in chat list and search is active, the 'Swipe
     * left' gesture should close the search, not the application"). The
     * remembered bar stays, empty.
     */
    #searchBack = (): boolean => {
        if (!this.#searchOpen) return false;
        if (this.filter) this.#setFilter('');
        this.searching = false;
        this.renderRoot.querySelector<HTMLInputElement>('input.search')?.blur();
        return true;
    };

    /**
     * The cross at the field's right, there whenever the row is out (the
     * user, 2026-11-04: "When search is active, the search close button
     * (cross) should be visible always - not only when focused"): the words
     * go and the row is put away, as the glass puts it away.
     */
    #closeSearch = () => {
        if (this.filter) this.#setFilter('');
        this.searching = false;
    };

    /**
     * The pinned rows of `acc` as drawn, in list order: where a Ctrl+drag may
     * land (pin-drag.ts). A workspace's pins are one list over its accounts:
     * every pinned row then.
     */
    #pinRows(acc: string): PinRow[] {
        const out: PinRow[] = [];
        const one = !this.store || !chatActions(this.store).pinWorkspace();
        for (const li of this.renderRoot.querySelectorAll<HTMLElement>('ul.chats > li[data-place]')) {
            if (one && li.dataset.acc !== acc) continue;
            const jid = li.dataset.jid ?? '';
            const r = li.getBoundingClientRect();
            out.push({ key: chatKey(li.dataset.acc ?? acc, jid), jid, pinned: Number(li.dataset.place), top: r.top, bottom: r.bottom });
        }
        return out;
    }

    /**
     * A row's revealed buttons, from its content outward: Close (a room we
     * are in asking first, "Leave and close…"), Mute or Unmute (Mute… asking
     * how long, as the menu's does), and Pin or Unpin at the corner; each
     * the row menu's own entry, its short word on the button and the
     * menu's words for a reader. The self chat has no close, no pin,
     * being first whatever is pinned, and no mute (#140): no swipe at all.
     */
    #swipeTarget(acc: string, c: ChatEntry, key: string): (RowTarget & { actions: RowAction[] }) | null {
        const store = this.store;
        if (!store) return null;
        const self = isSelfChat(c, acc);
        const close = chatActions(store).closeEntry(acc, c);
        // No mute for the chat with ourselves either, as its menus have none (#140).
        const mute = self ? null : muteEntry(acc, c, store);
        const pin = self ? null : pinEntry(acc, c, store);
        const pinned = (c.pinned ?? 0) > 0;
        const actions: RowAction[] = [];
        if (close) actions.push({ kind: 'close', label: close.label, word: t('Close'), icon: 'close', run: () => close.run() });
        if (mute) actions.push({
            kind: 'mute',
            label: mute.label,
            // Words short enough for the button (the menu's, "Отключить уведомления…", are not).
            word: isMutedByUser(c) ? tc('chat row swipe', 'Unmute') : tc('chat row swipe', 'Mute'),
            icon: mute.icon ?? 'notificationsOff',
            run: () => mute.run(),
        });
        if (pin) actions.push({ kind: 'pin', label: pin.label, word: pinned ? t('Unpin') : t('Pin'), icon: pin.icon ?? 'pushPin', run: () => pin.run() });
        if (!actions.length) return null;
        return { key, width: actions.length * ACTION_PX, actions };
    }

    /**
     * A tab swipe was claimed: the tab `step` away (1 the next, -1 the one
     * before) gets its page beside the list on the side the finger left
     * (going `way`), the list's box measured once for it, and both follow
     * the finger from now on. None with reduced motion: the swipe then
     * switches at once when let go.
     */
    #tabDragStart(width: number, step: 1 | -1, way: 1 | -1): boolean {
        // A swipe while the last one glides: that one lands first.
        this.#pager.land();
        this.#tabStep = step;
        if (!this.store || reducedMotion()) return false;
        const to = this.#tabTo(step);
        const scroller = this.renderRoot.querySelector<HTMLElement>('.scroll');
        if (!to || !scroller) return false;
        // The page's first row where the list's will be once it is in front
        // (scrolled to its top): under the cards above the rows.
        const box = scroller.getBoundingClientRect();
        const first = scroller.querySelector<HTMLElement>('ul.chats, p.empty');
        const lead = first ? Math.max(0, first.getBoundingClientRect().top - box.top + scroller.scrollTop - 4) : 0;
        this.#peekBox = { top: scroller.offsetTop, height: scroller.offsetHeight || box.height, width: width || box.width, lead, way };
        this.dataset.tabSlide = '';
        this.peekTab = to;
        this.#pager.start(this.#peekBox.width, way);
        return true;
    }

    /** The tab a swipe goes to without a page beside it. */
    #tabStep: 1 | -1 = 1;

    /** The tab `step` away from the one in front ('' past either end, or with no tabs). */
    #tabTo(step: 1 | -1): string {
        if (!this.store || !this.#tabsShown) return '';
        return neighbourTab(this.#tabIds(), this.#tabFront(), step);
    }

    /** A tab swipe let go: its pages glide on or back; one without them switches at once. */
    #tabDragEnd(next: boolean, velocity: number) {
        if (this.#pager.busy) {
            this.#pager.release(next, velocity);
            return;
        }
        if (!next || !this.store) return;
        const to = this.#tabTo(this.#tabStep);
        if (to) this.#select(to);
    }

    /** The glide is over: on the next tab, its rows from the top as its page showed them, or back as before. */
    #tabLanded(next: boolean) {
        const to = this.peekTab;
        this.peekTab = '';
        delete this.dataset.tabSlide;
        if (next && to) this.#select(to);
    }

    #select(to: string) {
        if (!this.store) return;
        if (this.#groupsShown) chatlistView(this.store).select(to);
        else workspaces(this.store).select(to);
        const scroller = this.renderRoot.querySelector<HTMLElement>('.scroll');
        if (scroller?.scrollTop) {
            this.#ownScroll = true;
            scroller.scrollTop = 0;
        }
    }

    /** The rows workspace `id` shows: the list's own narrowing (chat-actions.ts `chats`) by that workspace instead of the one in front. */
    #rowsUnder(id: string): ChatEntry[] {
        const store = this.store;
        if (!store) return [];
        // A search looks past the tags: the same rows under any.
        if (this.filter.trim()) return this.#filtered();
        const acc = this.acc || store.state.activeAccount;
        if (this.#groupsShown) {
            const room = !!chatlistView(store).oneRoom();
            return chatActions(store).workspaceRows(this.chats, acc).filter((c) => underTab(id, c, room));
        }
        const ws = workspaces(store);
        const w = ws.tiles.find((x) => x.id === id);
        if (!w) return chatActions(store).untagged(this.chats, acc);
        return chatActions(store)
            .active(this.chats, acc)
            .filter((c) => ws.shows(w, c, chatAcc(c, acc)));
    }

    /** The next tab's page beside a tab swipe: its first rows, under room for the cards, never to be pressed or read twice. */
    #peekPage() {
        const box = this.#peekBox;
        const under = this.#rowsUnder(this.peekTab);
        const rows = under.slice(0, PEEK_ROWS);
        // The ring and label follow that tab's own rows, not the list beside it.
        const many = this.#accounts(under) > 1;
        const at = pageShift(0, box.width, box.way);
        const empty = this.peekTab === 'all' ? t('No conversations yet.') : (this.#groupsShown ? t('No chats in this group.') : t('No chats in this workspace.'));
        return html`<div
            class="peek"
            inert
            aria-hidden="true"
            data-tab=${this.peekTab}
            style=${`top:${box.top}px;height:${box.height}px;transform:translate3d(${at.peek}px, 0, 0)`}
        >
            ${box.lead ? html`<div style=${`height:${box.lead}px`}></div>` : nothing}
            ${rows.length
                ? html`<ul class="chats">
                      ${repeat(rows, this.#key, (c) => this.#row(c, many))}
                  </ul>`
                : html`<p class="empty">${empty}</p>`}
        </div>`;
    }

    /**
     * The search row: always out with Show search bar on (the list's menu,
     * the user, 2026-11-23); off (the default, away as since 2026-11-04) the
     * glass or Ctrl+F brings it out for one search, focused, and it goes
     * again when the search is done -- Esc, the cross, the glass, the focus
     * leaving it empty, or a chat opened from what it found. Out too while
     * it holds a filter.
     */
    get #searchShown(): boolean {
        return this.barShown || this.searching || this.filter !== '';
    }

    /** Whether the groups' bar is drawn: Show groups on, and an account to list. */
    get #groupsShown(): boolean {
        return !!this.store && !!this.acc && chatlistView(this.store).groupsShown;
    }

    /**
     * What a sideways swipe on the list switches: the groups' tabs while
     * their bar is drawn (0.8's tag swipe), else the workspaces while there
     * are two or more on the rail.
     */
    get #tabsShown(): boolean {
        return this.#tabIds().length > 1;
    }

    /** The ids the swipe goes through, and the one in front. */
    #tabIds(): string[] {
        const store = this.store;
        if (!store || !this.acc) return [];
        if (this.#groupsShown) return chatlistView(store).tabs(chatActions(store).workspaceRows(this.chats, this.acc)).map((x) => x.id);
        return workspaces(store).railShown ? workspaces(store).tiles.map((w) => w.id) : [];
    }

    #tabFront(): string {
        const store = this.store!;
        if (this.#groupsShown) return chatlistView(store).active(chatActions(store).workspaceRows(this.chats, this.acc));
        return workspaces(store).current?.id ?? '';
    }

    #openSearch = async () => {
        // Off, a second press puts the search away; on, the field stays and takes the caret.
        if (!this.barShown && this.#searchShown) {
            this.#closeSearch();
            return;
        }
        if (!this.barShown) this.searching = true;
        await this.updateComplete;
        this.renderRoot.querySelector<HTMLInputElement>('input.search')?.focus();
    };

    /**
     * Ctrl+F away from the input bar (chat-actions.ts; the user, 2026-11-01):
     * the search row out, for this search only when the glass had put it
     * away (it goes again as the focus leaves it empty, and the remembered
     * choice stands), and the caret in it with what it holds picked.
     */
    async findChats(): Promise<void> {
        if (!this.#searchShown) this.searching = true;
        await this.updateComplete;
        const input = this.renderRoot.querySelector<HTMLInputElement>('input.search');
        input?.focus();
        input?.select();
    }

    /** A row brought out only for a search (not the remembered one) goes when the focus leaves it empty; not while its cross takes the press. */
    #searchBlur = (e: FocusEvent) => {
        if (this.filter || this.barShown) return;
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
        // The address under the name, copied on a click (#147); a stranger's
        // hint only where it says more than the address.
        const address = rowAddress(c);
        const hint = strangerAddress(this.store, acc, c);
        const subtitle =
            roomStatusLine(c, captchas(this.store).waiting(acc, roomOf(c.jid)), c.groupchat ? destroyedRooms(this.store).get(acc, c.jid) : undefined) ||
            (hint && hint !== address ? hint : '');
        openMenu(
            this.store,
            'chat-row',
            { acc, chat: c },
            { x, y },
            { title: isSecret(c) ? secretName(c, this.chats) : isSelfChat(c, acc) ? selfTitle(this.store, acc) : c.name || shownJid(c.jid), ...(address ? { address } : {}), ...(subtitle ? { subtitle } : {}) },
        );
    }

    /*
     * Long-press, for touch: a finger has no right button, so holding it on a
     * row is the other way in to the same menu (the Qt row's second
     * TapHandler). Only a touch starts one -- a mouse has its right button --
     * and moving the finger far enough to be a scroll calls it off.
     */
    #pressStart(c: ChatEntry, e: PointerEvent, pickKey = '') {
        this.#cancelPress();
        // A long press whose menu came up may have had no click after it
        // (Android sends none once the finger is held): this press is new.
        this.#swallowClick = false;
        if (e.pointerType !== 'touch') return;
        const { clientX: x, clientY: y } = e;
        const timer = setTimeout(() => {
            this.#press = undefined;
            this.#swallowClick = true;
            // In selection mode a hold picks or unpicks, as a tap does.
            if (pickKey && this.store) chatSelection(this.store).toggle(pickKey);
            else this.#menu(c, x, y);
            holdUntilLift();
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

    /** A row picked: `{ acc, jid }`, the row's own account. A search brought out for it is done: put away, emptied. */
    #open(acc: string, jid: string) {
        this.dispatchEvent(new CustomEvent('open-chat', { detail: { acc, jid }, bubbles: true, composed: true }));
        if (!this.barShown && this.#searchOpen) this.#closeSearch();
    }
}

/** The tick's tooltip, in the bubble's words. */
/** The room a channel on a row of its own belongs to, as a chip before its name: "Another IM ›". */
function roomChip(room: string) {
    return html`<span class="room-chip" title=${room}><span class="chip-name">${room}</span>${icon('chevronRight', 12)}</span>`;
}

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

/**
 * What the list's header shows for workspace `w` in front (chat-list.ts
 * #title): `room` a MUX room's, `account` one account's, `one` the
 * one-account header (one account and Chats), `mix` any other.
 */
export function headKind(store: Store, w: Workspace, one: boolean): 'room' | 'account' | 'one' | 'mix' {
    if (workspaces(store).muxRoom(w)) return 'room';
    if (workspaces(store).soloAccount(w)) return 'account';
    return one && w.isDefault ? 'one' : 'mix';
}
