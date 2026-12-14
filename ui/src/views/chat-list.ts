import { missingFeatures, needsAppText } from '../state/requires.js';
import { megolmMode } from '../protocol/megolm.js';
import { megolmGlyph } from './megolm-glyph.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { cardPreview, chatAcc, chatKey, isSpoiler, meLine, messageCall, mediaWord, messagePreview, previewKind, spoilerWord, stickerWord, type ChatEntry, type Message, type PreviewKind, roomOf } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { byPin, chatActions, inRoom, isListed, matchesFilter, roomStatusLine, selfFirst } from '../state/chat-actions.js';
import { captchas } from '../state/captcha.js';
import { accountAppearance } from '../state/account-appearance.js';
import { accountLabel } from '../state/account-color.js';
import { chatStyles } from '../state/chat-style.js';
import { profileStyles } from '../state/profile-styles.js';
import { destroyedRooms } from '../state/destroyed-rooms.js';
import { accountsState, stateText } from '../state/accounts.js';
import { asDate, clock, dayMonth, shortJid } from './format.js';
import { t, tc, tn } from '../i18n/index.js';
import { isSelfChat, plainSelves, selfMark, selfName, selfTitle } from '../state/self-chat.js';
import { isPm, pmNick, pmRoomName } from '../state/muc-pm.js';
import { blocking } from '../state/blocking.js';
import { draftShown, drafts } from '../state/drafts.js';
import { isMuted, isMutedByUser } from '../state/mute.js';
import { muteEntry, notifyMark } from './quiet-actions.js';
import { icon, KIND_ICON, type IconName } from './icon.js';
import { below, menuItems, openMenu } from './menus.js';
import { chatSelection } from '../state/chat-selection.js';
import { batchItems, deleteBatch, pickedTargets, pinBatch, readBatch, workspaceEntry, workspaceMenu } from './chat-batch.js';
import { accountLine, onlineCount, onlineLine, soleAccount, viewMenuItems } from './account-menu.js';
import './drawer.js';
import './connection-notice.js';
import './verify-reminder.js';
import { ownPresence } from '../state/own-presence.js';
import { STATUS_DOTS, preferences } from '../state/preferences.js';
import './presence-sheet.js';
import { chatRowStyles, presenceWords } from './chat-row-styles.js';
import { cornerMark } from './corner-mark.js';
import { RowWindow } from './row-window.js';
import { sharedStyles } from './shared-styles.js';
import { emptyStyles, listEmpty } from './list-row.js';
import { countText, unreadBadge } from './badge.js';
import './avatar.js';
import './window-controls.js';
import './room-invites-card.js';
import './blocked-strangers-card.js';
import './message-hits.js';
import './chat-picker.js';
import { presenceDot } from '../state/presence-dot.js';
import { presenceDotMark } from './presence-dot.js';
import { roomDms } from '../state/mux-dms.js';
import { openDmPicker } from './mux-dms.js';

/** The fold key of a room view's Direct messages among its categories' (a name no category can have). */
const DM_FOLD = '\u0001dms';
import { unreadTotal } from '../state/unread.js';
import { typing, typingText } from '../state/typing.js';
import { typingDots, typingStyles } from './typing-dots.js';
import { subscriptionRequests } from '../state/requests.js';
import { isMtproto, mtproto, mtprotoPeer, secretChatLabel, stateText as secretStateText } from '../state/mtproto.js';
import { hinted, NO_HINT, strangerAddress, strangerHint } from '../state/stranger-name.js';
import { personName } from '../state/person-name.js';
import { gatewayContacts, gatewayEntry } from '../state/gateway-contacts.js';
import { networkName } from '../state/gateways.js';
import { gatewayChats } from '../state/gateway-chat.js';
import { addressStyles, addressTag, strangerGlyph } from './address-tag.js';
import { addListSearch } from './list-search.js';
import { searchBoxStyles } from './form-styles.js';
import { isSecret, lockLabel, secretName, secretPeer } from '../state/secret-chat.js';
import { secretListLine } from './secret-words.js';
import { kindLock, secretLockStyles } from './secret-lock.js';
import { secretChats } from '../state/otr.js';
import { backMayChange, onRootLayer } from '../state/shell.js';
import { androidShell } from '../state/android-shell.js';
import { ListSwipe, revealWidth, neighbourTab, SCROLL_REST_MS, type RowTarget } from './row-swipe.js';
import { pageShift, TabPager } from './tab-pager.js';
import { WheelSwipe } from './wheel-swipe.js';
import { pinEntry } from './contacts.js';
import { nickStyle, tintOfNick, unwatchTints, watchTints } from './tint.js';
import { rowAddress } from './common-actions.js';
import { onMac, PinDrag, type PinDrop, type PinRow } from './pin-drag.js';
import { holdUntilLift } from './hold-until-lift.js';
import { channelName, channelOfRow, isCategoryHead, isPrivateChannel, isGhost, isLiveOccupant, isLiveVoice, isVoiceRow, type ListItem, type MuxCategoryHead, type MuxGhost, type MuxLiveOccupant, type MuxLiveVoice, type MuxVoiceRow, type PlacedRow } from '../protocol/mux.js';
import { liveChannelMenu } from './mux-voice.js';
import { categoryMenuItems, channelManageItems } from './mux-channel-menus.js';
import { gridCallElapsed } from '../state/ongoing-calls.js';
import { chatlistView, underTab } from '../state/chatlist-view.js';
import { workspaces, wsHue, type Workspace } from '../state/workspaces.js';
import { tags } from '../state/tags.js';
import './group-call-bar.js';
import type { TagFilter } from '../state/tag-filter.js';
import { errorText } from '../state/observable.js';
import './group-bar.js';
import { mux } from '../state/mux.js';
import { muxVoice } from '../state/mux-voice.js';
import { gridKey, groupCallGrid } from '../state/group-call-grid.js';
import { shownJid } from '../protocol/jid.js';
import { ListPull, REVEAL_AT, type PullEnd } from './list-pull.js';

/** How long a finger has to stay down for the row menu (Qt's press-and-hold). */
const LONG_PRESS_MS = 500;

/** Whether the window is a desk's (wider than a phone's 720 px). */
function wide(): boolean {
    return typeof matchMedia !== 'function' || !matchMedia('(max-width: 720px)').matches;
}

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
 * rather than "Forwarded:".
 */
export function previewParts(m: Message, groupchat: boolean, own = ''): { lead: string; forwarded: boolean; kind: PreviewKind; words: string } {
    const call = messageCall(m);
    let lead = '';
    // An action (XEP-0245) names its sender in its own words: no lead.
    const action = !call && !m.retracted && !m.sticker && !cardPreview(m) && !isSpoiler(m);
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
    // A spoiler (XEP-0382) is its hint, never what it hides, a file's glyph included.
    if (isSpoiler(m)) return { lead, forwarded, kind: '', words: spoilerWord(m) };
    const kind = previewKind(m);
    let words: string;
    if (kind) {
        // The caption, else what the file is: a picture's glyph and
        // "Picture" rather than its thumbnail, so every row keeps one height.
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
 * row's preview, as in Telegram. The header is the account in front's, and its menu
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
 * Where this browser kept whether the search row was out in older versions
 * ('1' out); read once into Show search bar (state/chatlist-view.ts
 * SHOW_SEARCH), which keeps it now.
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
        searchBoxStyles,
        emptyStyles,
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
                min-height: var(--header-height);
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

            /* A room's page: Back before the room's picture, pointing to the start. */
            :host(:dir(rtl)) .title.room-page .back svg {
                transform: scaleX(-1);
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

            /* One account: our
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
            }

            .menu .others {
                position: absolute;
                top: -2px;
                right: -4px;
                min-width: 16px;
                height: 16px;
                padding: 0 4px;
                box-sizing: border-box;
                border-radius: 999px;
                box-shadow: 0 0 0 var(--ring-width) var(--ring);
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

            /* One scale for the list, one clear order (the owner, 2026-12-14,
               on rc4: "the account name and status are too small, the chat
               name and last message too big"): the account name over the
               tabs, a chat's name about the tabs', then the preview, then
               the time. All Fira Sans but the condensed account name. On a
               phone the account name 21 px (its status 14), the tabs
               (group-bar.ts) and a chat's name 15, the preview 14, the time
               12, by a 46 px picture (0.9's 40 and rc4's 52 halfway); on a
               desk 18 (12.5), 14, 14, 13, 11.5, by the 40 px one. */
            ul.chats > li:not(.compact) button.row .name {
                font-size: 14px;
            }

            ul.chats > li:not(.compact) button.row .preview {
                font-size: 13px;
            }

            ul.chats > li:not(.compact) button.row .when {
                font-size: 11.5px;
            }

            @media (max-width: 720px) {
                ul.chats > li:not(.compact) button.row .name {
                    font-size: 15px;
                }

                ul.chats > li:not(.compact) button.row .preview {
                    font-size: 14px;
                }

                ul.chats > li:not(.compact) button.row .when {
                    font-size: 12px;
                }

                ul.chats > li:not(.compact) button.row .face,
                ul.chats > li:not(.compact) button.row aim-avatar {
                    --size: 46px;
                }
            }

            .heading {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
            }

            .heading strong {
                /* The condensed face: a JID-length name fits beside the buttons;
                   the top step of the list's one scale (below). */
                font-family: var(--font-narrow);
                font-weight: 600;
                font-size: 18px;
                line-height: 1.2;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* After the rule above, so a phone's size wins it (before
               2026-12-14's rc4 fix a phone got the desk's). */
            @media (max-width: 720px) {
                .heading strong {
                    font-size: 21px;
                    line-height: 1.15;
                }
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
                font-size: 12.5px;
                line-height: 1.3;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            @media (max-width: 720px) {
                .heading .presence {
                    font-size: 14px;
                }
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
            /* The open chat (kit.css .crow.on): the pick's wash, with depth a
               light from the start and the accent's bar at the edge. */
            li[aria-current='true'] button.row,
            li[aria-current='true'] button.row:hover {
                background-color: var(--pick);
                background-image: linear-gradient(90deg, color-mix(in srgb, var(--accent) calc(var(--fx) * 5%), transparent), transparent 70%);
                box-shadow: inset 3px 0 0 color-mix(in srgb, var(--accent) calc(var(--fx) * 100%), transparent);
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
               they switch the tag's tab, and a row dragged toward its start
               from its avatar slides off its Pin, Mute and Close tiles and
               stays so. The list scrolls up and down as ever. */
            .scroll,
            ul.chats button.row {
                touch-action: pan-y;
            }

            ul.chats button.row {
                transition: transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
            }

            @media (prefers-reduced-motion: reduce) {
                ul.chats button.row {
                    transition: none;
                }
            }

            ul.chats li {
                position: relative;
            }

            /* A MUX room in the list (Discord's server, Telegram's
               forum): the room's row is a chat row -- its picture, its name, the
               room's newest message as the preview, the time, the rolled-up
               badge -- with a small chevron pointing right after the name: the
               row's tap opens the room's page (the user, 2026-12-01). The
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

            /* The chevron: the dim glyph after the name on its line, pointing
               toward the page the tap opens (mirrored right to left). */
            ul.chats li.mux-head .go,
            ul.chats li.mux-head .live-mark {
                grid-row: 1;
                grid-column: 3;
                align-self: end;
                justify-self: start;
                display: grid;
                place-items: center;
                width: 24px;
                height: 22px;
                margin-inline-start: 2px;
                margin-block-end: -1px;
                pointer-events: none;
            }

            ul.chats li.mux-head .go {
                color: var(--text-dim);
            }

            :host(:dir(rtl)) ul.chats li.mux-head .go svg {
                transform: scaleX(-1);
            }

            /* A row slid aside for its buttons takes its chevron along out of sight. */
            ul.chats li.mux-head.swiping .go,
            ul.chats li.mux-head.revealed .go {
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

            /* A channel on its room's page (and in a room's own window): one
               compact line, no picture -- the picture's column left empty, the
               kind's glyph and the name where the room's name starts, an unread one bold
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
                /* The rows' picture column (chat-row-styles.ts, 40 px), so the glyph stands under the lobby's picture. */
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

            /* A category's heading between the channels on a room's page:
               small muted capitals where the channels' names start. */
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

            /* Its press folds it: the chevron and the name, the chevron turned
               toward the start while folded (Discord's category). */
            ul.chats li.mux-cat button.label {
                flex: 0 1 auto;
                display: inline-flex;
                align-items: center;
                gap: 2px;
                min-width: 0;
                padding: 0 4px 2px;
                margin-inline-start: -4px;
                border: 0;
                border-radius: var(--radius-control);
                background: transparent;
                color: inherit;
                font: inherit;
                letter-spacing: inherit;
                text-transform: inherit;
                cursor: pointer;
            }

            ul.chats li.mux-cat .cat-name {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            ul.chats li.mux-cat .chev {
                display: inline-flex;
                flex: none;
                transition: transform 120ms;
            }

            ul.chats li.mux-cat.folded .chev {
                transform: rotate(-90deg);
            }

            :host(:dir(rtl)) ul.chats li.mux-cat.folded .chev {
                transform: rotate(90deg);
            }

            ul.chats li.mux-cat button.label:hover,
            ul.chats li.mux-cat button.label:focus-visible {
                color: var(--text-primary);
            }

            /* "+" at the heading's end: a new channel in it, in sight on a
               hover or under a finger. */
            ul.chats li.mux-cat .cat-add {
                display: inline-grid;
                place-items: center;
                width: 22px;
                height: 20px;
                margin-inline-start: auto;
                padding: 0;
                border: 0;
                border-radius: var(--radius-control);
                background: transparent;
                color: inherit;
                cursor: pointer;
                opacity: 0;
            }

            ul.chats li.mux-cat:hover .cat-add,
            ul.chats li.mux-cat .cat-add:focus-visible {
                opacity: 1;
            }

            ul.chats li.mux-cat .cat-add:hover {
                color: var(--text-primary);
            }

            @media (pointer: coarse) {
                ul.chats li.mux-cat .cat-add {
                    opacity: 1;
                }
            }

            @media (prefers-reduced-motion: reduce) {
                ul.chats li.mux-cat .chev {
                    transition: none;
                }
            }

            /* Before who is in a voice channel's call is known: how many, after its name. */
            ul.chats li.compact .in-voice {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* Who is in a voice channel's call, under it, their pictures where
               the channels' names start (Discord's). */
            ul.chats ul.voice-people {
                margin: 0;
                padding: 0 0 2px;
                list-style: none;
            }

            /* A room's channels (its page, its own window): the room is the
               header's alone, so no picture column before them -- the kind's
               glyph at the list's edge, the categories' headings with them. */
            :host([room-view]) ul.chats li.compact:not(.picking) .face,
            :host([room-view]) ul.chats li.mux-cat .face {
                display: none;
            }

            :host([room-view]) ul.chats li.mux-occupant aim-live-voice-occupant {
                --set-in: 22px;
            }

            /* A room's sidebar (the owner, 2026-12-03, against Mattermost's):
               a surface of its own, a shade off the chat's, a clear edge;
               its headings in small capitals with room above them; read
               rows a step dimmer than unread ones, bold with their badge;
               the open one filled, an accent bar on its edge. */
            :host([room-view]) {
                --sidebar-bg: color-mix(in srgb, var(--background2) 93%, var(--text-primary) 7%);
                --sidebar-read: color-mix(in srgb, var(--text-primary) 76%, var(--sidebar-bg));
                background: var(--sidebar-bg);
                border-right-color: color-mix(in srgb, var(--hairline) 50%, var(--text-dim) 50%);
            }

            /* Find channel: full width, rounded, a subtle fill on the sidebar's surface. */
            :host([room-view]) .search-row .search-box {
                border-color: transparent;
                border-radius: 8px;
                background: color-mix(in srgb, var(--text-primary) 8%, var(--sidebar-bg));
            }

            :host([room-view]) .search-row .search-box:focus-within {
                border-color: var(--accent);
            }

            :host([room-view]) ul.chats li.mux-cat {
                min-height: 30px;
                margin-top: 10px;
                color: color-mix(in srgb, var(--text-primary) 62%, var(--sidebar-bg));
                font-size: 12px;
                font-weight: 700;
                letter-spacing: 0.05em;
            }

            :host([room-view]) ul.chats li.compact .name,
            :host([room-view]) ul.chats li.compact .kind-glyph {
                color: var(--sidebar-read);
            }

            :host([room-view]) ul.chats li.compact.unread .name,
            :host([room-view]) ul.chats li.compact[aria-current='true'] .name {
                color: var(--text-primary);
            }

            :host([room-view]) ul.chats li.compact.unread .kind-glyph,
            :host([room-view]) ul.chats li.compact[aria-current='true'] .kind-glyph {
                color: var(--text-primary);
            }

            :host([room-view]) ul.chats li.compact .kind-glyph {
                position: relative;
                width: 20px;
            }

            :host([room-view]) ul.chats button.row:hover {
                background: color-mix(in srgb, var(--text-primary) 6%, var(--sidebar-bg));
            }

            :host([room-view]) ul.chats li[aria-current='true'] button.row,
            :host([room-view]) ul.chats li[aria-current='true'] button.row:hover {
                background: color-mix(in srgb, var(--text-primary) 11%, var(--sidebar-bg));
                box-shadow: inset 3px 0 0 var(--accent);
            }

            :host([room-view]:dir(rtl)) ul.chats li[aria-current='true'] button.row {
                box-shadow: inset -3px 0 0 var(--accent);
            }

            /* A private voice channel: a small lock on its speaker's corner. */
            ul.chats .kind-glyph .glyph-lock {
                position: absolute;
                right: -3px;
                bottom: -3px;
                display: inline-flex;
                border-radius: 50%;
                background: var(--sidebar-bg, var(--surface));
            }

            ul.chats .kind-glyph .privacy {
                display: inline-flex;
            }

            /* Add channels, Invite members: a small filled square with its glyph. */
            ul.chats li.room-add .add-glyph {
                height: 18px;
                align-items: center;
                border-radius: 4px;
                background: color-mix(in srgb, var(--text-dim) 28%, transparent);
                color: var(--text-primary);
            }

            ul.chats li.room-add .name {
                color: var(--sidebar-read, var(--text-dim));
            }

            /* A Direct message: the person's small picture, its presence dot on its corner. */
            ul.chats li.dm .dm-pic aim-avatar {
                --size: 20px;
            }

            ul.chats li.dm .dm-pic .dot {
                position: absolute;
                right: -2px;
                bottom: -2px;
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: var(--text-dim);
                box-shadow: 0 0 0 2px var(--sidebar-bg, var(--surface));
            }

            ul.chats li.dm .dm-pic .dot--stale {
                opacity: 0.45;
            }

            /* The room's title: its name and the chevron of its menu. */
            .me .room-name {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .me strong:has(.chev) {
                display: inline-flex;
                align-items: center;
                gap: 2px;
                min-width: 0;
                max-width: 100%;
            }

            .me .chev {
                display: inline-flex;
                flex: none;
                color: var(--text-dim);
            }

            /* The call we are in, at the foot of the room's channels (Discord's "Voice connected"). */
            aim-group-call-bar.voice-bar {
                flex: none;
                border-top: var(--hairline-width) solid var(--hairline);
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

            /* A voice channel with its chat (mux-voice-0 §12): the line's press is the call's, the chat's button after it. */
            ul.chats li.voice-chat {
                display: flex;
                align-items: center;
            }

            ul.chats li.voice-chat > button.row {
                flex: 1;
                min-width: 0;
            }

            ul.chats li.voice-chat > .voice-chat-open {
                flex: 0 0 auto;
                margin-inline-end: 6px;
                color: var(--text-dim);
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

            /* Open, the row's content sits past its tiles, lifted off them. */
            ul.chats li.revealed button.row {
                transform: translateX(var(--reveal-w));
            }

            :host(:dir(rtl)) ul.chats li.revealed button.row {
                transform: translateX(calc(-1 * var(--reveal-w)));
            }

            li.swiping button.row,
            li.revealed button.row {
                box-shadow:
                    -1px 0 0 var(--hairline),
                    -10px 0 18px rgb(0 0 0 / calc(var(--fx) * 35%));
            }

            :host(:dir(rtl)) li.swiping button.row,
            :host(:dir(rtl)) li.revealed button.row {
                box-shadow:
                    1px 0 0 var(--hairline),
                    10px 0 18px rgb(0 0 0 / calc(var(--fx) * 35%));
            }

            /* The row's tiles, under its start, uncovered as the row is
               dragged off them: Pin, Mute, Close from the start inward
               (the flex row mirrors right to left). Each fades and grows
               in as the row passes it (--dx, how far it is open: the
               finger's while dragged, row-swipe.ts, else the open width
               or none); a full swipe gives Pin the whole strip. */
            ul.chats li {
                --dx: 0;
            }

            ul.chats li.revealed {
                --dx: var(--reveal-dx, 0);
            }

            .row-actions {
                position: absolute;
                inset: 0;
                box-sizing: border-box;
                display: flex;
                align-items: stretch;
                gap: 6px;
                padding: 7px 8px;
            }

            .row-action {
                --k: clamp(0, (var(--dx) - var(--i) * 78 - 8) / 60, 1);
                flex: none;
                box-sizing: border-box;
                width: 72px;
                min-width: 0;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 5px;
                padding: 0 4px;
                border: 0;
                border-radius: var(--radius-control);
                font: inherit;
                font-size: 11.5px;
                font-weight: 600;
                line-height: 1.15;
                text-align: center;
                overflow: hidden;
                overflow-wrap: anywhere;
                cursor: pointer;
                box-shadow: inset 0 1px 0 rgb(255 255 255 / calc(var(--fx) * 10%));
                opacity: var(--k);
                transform: scale(calc(0.86 + 0.14 * var(--k)));
                transition:
                    width 0.18s ease,
                    opacity 0.18s ease,
                    transform 0.18s ease,
                    margin 0.18s ease;
            }

            .row-action svg {
                flex: none;
            }

            .row-pin {
                background: var(--accent-fill);
                color: var(--text-on-accent);
            }

            .row-mute {
                background: var(--field);
                color: var(--text-primary);
            }

            .row-close {
                background: color-mix(in srgb, var(--negative) 18%, var(--surface));
                color: var(--negative);
            }

            li[data-full] .row-pin {
                width: calc(var(--dx) * 1px - 16px);
                align-items: flex-end;
                padding-inline-end: 18px;
                white-space: nowrap;
                opacity: 1;
                transform: none;
            }

            li[data-full] .row-action:not(.row-pin) {
                width: 0;
                padding: 0;
                margin-inline-start: -6px;
                opacity: 0;
            }

            @media (prefers-reduced-motion: reduce) {
                .row-action {
                    transition: none;
                }
            }

            .empty {
                --empty-pad: 24px var(--list-gutter);
                --empty-margin: 1em 0;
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

            /* Ahead of the words: "Me:" in the words' own colour, a
               room-mate's nick in its XEP-0392 hue at the theme's nick
               lightness (as over a message), then the media kind's glyph. */
            .preview .lead {
                color: var(--text-primary);
            }

            .preview .lead.nick {
                color: var(--tint, var(--text-dim));
            }

            @supports (color: oklch(50% 0.1 0)) {
                .preview .lead.nick.hued {
                    color: oklch(var(--nick-l) var(--nick-c) var(--tint-h));
                }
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

            /* No eye in the list, only the colour: sent one dim mark,
               delivered two dim marks, read two coloured marks. */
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
        `,
        // Last, over the heading's dim line.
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
     * header is pressed, and goes again on Escape or when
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

    /** The same tab swipe by two fingers on a touchpad (wheel-swipe.ts). */
    #wheelSwipe = new WheelSwipe({
        tabs: (step) => !!this.#tabTo(step),
        tabDragStart: (width, step, way) => this.#tabDragStart(width, step, way),
        tabDragMove: (offset) => this.#pager.follow(offset),
        tabDragEnd: (next, velocity) => this.#tabDragEnd(next, velocity),
        rtl: () => this.#rtl(),
    });

    /** Not passive: a touchpad's sideways wheel on the list is the tab swipe's. */
    #onWheel = {
        handleEvent: (e: WheelEvent) => this.#wheelSwipe.wheel(e, e.currentTarget as HTMLElement | null),
        passive: false,
    };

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
    /** Where the list stood when the pull brought the search row out: the scroll away is measured from there. */
    #pulledAt = 0;
    /** Where the list stood when the pulled bar came up: a scroll away from there puts it away. */
    #barAt = -1;

    #mayPull(end: PullEnd, at: number): boolean {
        const store = this.store;
        if (!store || !this.acc) return false;
        // The press that stops a flick at the end, or one just after it, is no pull.
        if (this.#scrolledAt > 0 && at >= this.#scrolledAt && at - this.#scrolledAt < SCROLL_REST_MS) return false;
        // The row out already: a second pull puts the caret in it (the
        // keyboard comes); none while the caret is there.
        if (end === 'top') return !this.#searchShown || !this.#searchFocused();
        return workspaces(store).pullable && !workspaces(store).pulled;
    }

    #tellBarPull(progress: number) {
        this.dispatchEvent(new CustomEvent('workspaces-pull', { detail: { progress }, bubbles: true, composed: true }));
    }

    /** Whether the caret is in the search field. */
    #searchFocused(): boolean {
        const input = this.renderRoot.querySelector<HTMLInputElement>('input.search');
        return !!input && (this.renderRoot as ShadowRoot).activeElement === input;
    }

    async #pullDone(end: PullEnd, open: boolean) {
        if (end === 'top') {
            const from = this.pullTop;
            this.pullTop = 0;
            if (!open) {
                if (!this.#searchShown) this.#settleTo(from, 0);
                return;
            }
            const input = this.renderRoot.querySelector<HTMLInputElement>('input.search');
            if (this.#searchShown) {
                // The second pull: the caret in the field, now, while the
                // finger's lift still lets the page bring the keyboard up.
                input?.focus();
                return;
            }
            // The first pull only brings the row out: no caret, no keyboard
            // (the user, 2026-11-28). A tap on the field or a second pull
            // gives it the caret; a scroll on puts it away again, empty.
            this.#pulledSearch = true;
            this.#pulledAt = this.renderRoot.querySelector<HTMLElement>('.scroll')?.scrollTop ?? 0;
            this.searching = true;
            // The row is out already (the pull drew it), unless the moves
            // came faster than the frames: then it is shown here, as the
            // next render would.
            const row = this.renderRoot.querySelector<HTMLElement>('.search-row');
            if (row) row.hidden = false;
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
            // The row's own settle (the list under it shrinking) is no scroll away.
            else if (this.settleTop <= 0 && Math.abs(scroller.scrollTop - this.#pulledAt) > 48 && (this.renderRoot as ShadowRoot).activeElement !== input) {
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
            this.#pull.touchend.handleEvent(e);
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
        this.#watchVoice(this.#voiceShown);
        this.#holdBar(this.#barKey);
        // A room's page opened or left: its top, or the list where it was.
        if (this.#scrollTo !== null) {
            const sc = this.renderRoot.querySelector<HTMLElement>('.scroll');
            if (sc && Math.round(sc.scrollTop) !== Math.round(this.#scrollTo)) {
                this.#ownScroll = true;
                sc.scrollTop = this.#scrollTo;
            }
            this.#scrollTo = null;
        }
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
        // A room-mate's nick ahead of a room's preview is in its XEP-0392 hue.
        watchTints(this);
        this.#minute ??= setInterval(() => this.requestUpdate(), 60_000);
        this.#offListSearch ??= addListSearch(this);
        this.#offPageLayer ??= onRootLayer(this.#pageBack, () => !!this.#page);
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
        // away, words and row, as its cross does. Kept, it would narrow the
        // new account's list by words meant for the other, and that
        // account's gateway chats would never be read for it, since they
        // are read only when a search's first words are typed.
        const was = changed.get('acc') as string | undefined;
        if (was && was !== this.acc && this.#searchOpen) this.#closeSearch();
        // ...and a room's page goes back to the list (the room is the other account's).
        if (was && was !== this.acc && this.#page) mux(this.store!).openPage('', null);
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
                const offDots = this.store.settings.subscribe((key) => key === STATUS_DOTS && this.requestUpdate());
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
                // A row's Blocked mark follows the block list at once, an unblock too.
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
        unwatchTints(this);
        this.#watchVoice(new Set());
        this.#holdBar('');
        this.#offListSearch?.();
        this.#offListSearch = undefined;
        this.#offRootLayer?.();
        this.#offRootLayer = undefined;
        this.#offPageLayer?.();
        this.#offPageLayer = undefined;
        this.#offBarLayer?.();
        this.#offBarLayer = undefined;
        this.#offSelectLayer?.();
        this.#offSelectLayer = undefined;
        window.removeEventListener('keydown', this.#selectKey);
        this.removeEventListener('pointerdown', this.#pressOutside);
        this.#rowSwipe.cancel();
        this.#wheelSwipe.cancel();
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
     * The header, Telegram's (☰, title, search, one compose). The ☰ opens
     * the drawer (drawer.ts: the accounts, the identity, the account menu)
     * whatever the accounts, with what waits in the accounts the list does
     * not show on its corner (issue #173: one menu for one account and for
     * several). The title by how many accounts are set up (`soleAccount`):
     *
     * - One: our picture with its dot, our name over our status (or
     *   the connection in words); a press opens the drawer too.
     * - Two or more: the name of the
     *   workspace the list shows -- Default too, alone; "Chats" with Show
     *   workspaces off -- over how many accounts are
     *   connected (the account in front's connection while none is), or a
     *   room's workspace's channels. A room's workspace's name opens the
     *   room's menu (`#roomMenu`), as its page's does.
     *
     * A MUX room's page in the list's place has its own (`#pageTitle`).
     *
     * Which workspace is in front, said by the header itself, with
     * Workspaces on, whatever the accounts:
     *
     * - A MUX room's workspace: the room's picture, its name, its
     *   description, else how many members it has.
     * - One account's workspace (its own, or one whose only rule is that
     *   account; Workspaces.soleAccount): that account's picture and dot,
     *   its name among ours (accountLabel) else its nickname, its status.
     *   A press opens the drawer on that account.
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
        const page = this.#page;
        if (page) return this.#pageTitle(page);
        const acc = this.acc;
        const store = this.store;
        const a = store ? accountsState(store) : null;
        const sole = store ? soleAccount(store) : '';
        const one = !!sole && sole === acc;
        const others = store ? this.#othersUnread(store) : 0;
        const badge = others
            ? html`<span class="others" title=${tn('{n} unread in your other accounts', '{n} unread in your other accounts', others)}>${countText(others)}</span>`
            : nothing;
        let name: string;
        let line = '';
        let face: unknown = nothing;
        // One account's line in its dot's colour.
        let tone = '';
        const ws = store ? chatActions(store).viewWorkspace() : null;
        // No workspace in front (Workspaces off, an account's tab): the account in front's head.
        const head = store && ws ? headKind(store, ws, one) : (store && acc) || one ? 'one' : 'mix';
        const accountFace = (x: string, shown: string) => {
            const l = accountLine(store!, x);
            line = l.text;
            tone = l.tone;
            return html`<span class="pic"><aim-avatar .acc=${x} .jid=${x} .name=${shown}></aim-avatar><span class="state dot--${l.tone || 'idle'}"></span></span>`;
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
            face = html`<span class="pic"><aim-avatar room .acc=${at} .jid=${rJid} .name=${name}></aim-avatar></span>`;
        } else if (one) {
            // A mix in front with one account: the workspace, over our status.
            name = ws!.name;
            const l = accountLine(store!, acc);
            line = ws!.description || l.text;
            tone = ws!.description ? '' : l.tone;
            face = html`<span class="pic glyph" style="--hue:${wsHue(ws!)}">${ws!.symbol}\uFE0E</span>`;
        } else {
            const [state, enabled, known] = a ? [a.connState(acc), a.enabled(acc), a.known(acc)] : ['', true, false];
            const route = a ? a.routeKind(acc) : 'direct';
            // The account in front's connection while it is not up (Telegram's "Connecting…" under its title).
            const conn = !acc || state === 'connected' ? '' : known && (!enabled || !!a?.disconnected(acc)) ? t('Disconnected') : stateText(state, enabled, known, route);
            // The workspace the list shows (Default too, alone in the rail); Chats with Workspaces off.
            const live = store ? onlineCount(store) : 0;
            name = ws ? ws.name : t('Chats');
            line = ws?.description || (live ? onlineLine(store!) : conn);
            if (ws) face = html`<span class="pic glyph" style="--hue:${wsHue(ws)}">${ws.symbol}\uFE0E</span>`;
        }
        // Use workspaces on: whatever is in front (a workspace, an account's chats), how many of all the accounts are online.
        if (store && head !== 'room' && chatlistView(store).workspacesShown && onlineCount(store) > 0) {
            line = onlineLine(store);
            tone = '';
        }
        // One account and no workspaces: the title is the account and opens the drawer, the ☰ says nothing more.
        const burger = !(one && store && !chatlistView(store).workspacesShown);
        return html`<div class="title ${one ? 'one' : 'many'}" data-window-drag>
            <aim-window-controls side="start"></aim-window-controls>
            ${burger
                ? html`<button class="tool menu" title=${t('Menu')} aria-haspopup="dialog" @click=${this.#openDrawer}>
                      ${icon('menu', 20)}<span class="sr-only">${t('Menu')}</span>${badge}
                  </button>`
                : nothing}
            <button
                class="me"
                data-window-drag-through
                aria-haspopup=${head === 'account' || (one && head !== 'room') ? 'dialog' : 'menu'}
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
                    <strong>${head === 'room' ? html`<span class="room-name">${name}</span><span class="chev" aria-hidden="true">${icon('keyboardArrowDown', 18)}</span>` : name}</strong>
                    ${line || a?.catchingUp(acc)
                        ? html`<span class="line">
                              <span class="presence ${tone ? `presence--${tone}` : ''}">${line}</span>
                              ${a?.catchingUp(acc) ? html`<span class="spinner" role="img" aria-label=${t('Catching up on the archive')} title=${t('Catching up on the archive')}></span>` : nothing}
                          </span>`
                        : nothing}
                </span>
            </button>
            ${store ? html`<aim-connection-mark .store=${store}></aim-connection-mark>` : nothing}${this.#findButton()}
            ${acc
                ? html`<button class="tool compose" title=${t('New chat, group or channel')} aria-haspopup="menu" @click=${this.#composeMenu}>
                      ${icon('compose', 18)}<span class="sr-only">${t('New chat, group or channel')}</span>
                  </button>`
                : nothing}
            <aim-window-controls side="end"></aim-window-controls>
        </div>`;
    }

    /**
     * A MUX room's page in the list's place (the user, 2026-12-01): Back to
     * the list, then the room once -- its picture and name with a chevron
     * over how many members it has (the owner, 2026-12-01: the room shown
     * once, its lobby a channel row under it) -- a press its menu
     * (`#roomMenu`: info, invite, new channel, settings, the dock, leave),
     * as Discord's server header; the glass searching its channels. No ☰:
     * the drawer is the list's, not the room's.
     */
    #pageTitle(page: { acc: string; jid: string }) {
        const store = this.store!;
        const m = mux(store);
        const r = m.room(page.acc, page.jid);
        const name = r?.name || m.roomName(page.acc, page.jid);
        const line =
            r?.description?.trim() ||
            (typeof r?.members === 'number' && r.members > 0 ? tn('{n} member', '{n} members', r.members) : tn('{n} channel', '{n} channels', m.order(page.acc, page.jid)?.length ?? 0));
        return html`<div class="title room-page" data-window-drag>
            <aim-window-controls side="start"></aim-window-controls>
            <button class="tool back" title=${t('Back to chats')} @click=${this.#pageBack}>
                ${icon('arrowBack', 20)}<span class="sr-only">${t('Back to chats')}</span>
            </button>
            <button class="me room-menu" data-window-drag-through aria-haspopup="menu" @click=${(e: MouseEvent) => this.#roomMenu(page, e)} @contextmenu=${(e: MouseEvent) => this.#roomMenu(page, e)}>
                <span class="pic"><aim-avatar room .acc=${page.acc} .jid=${page.jid} .name=${name}></aim-avatar></span>
                <span class="heading">
                    <strong><span class="room-name">${name}</span><span class="chev" aria-hidden="true">${icon('keyboardArrowDown', 18)}</span></strong>
                    ${line ? html`<span class="line"><span class="presence">${line}</span></span>` : nothing}
                </span>
            </button>
            ${this.#roomAdd(page)}${this.#findButton()}
            <aim-window-controls side="end"></aim-window-controls>
        </div>`;
    }

    /** A room view's Direct messages (state/mux-dms.ts), by the Find channel field's words while it holds some. */
    #roomDms(rv: { acc: string; jid: string }): ChatEntry[] {
        const all = roomDms(this.store!, rv.acc, rv.jid);
        const q = this.filter.trim().toLowerCase();
        return q ? all.filter((c) => (personName(this.store, rv.acc, c) || c.jid).toLowerCase().includes(q)) : all;
    }

    /**
     * The foot of a room view's channels (the owner, 2026-12-03, Mattermost's
     * sidebar): Add channels, for whoever may make them; then Direct
     * messages, folding as a category does, "+" picking a member to write
     * to (views/mux-dms.ts), their one-to-one chats newest first, and
     * Invite members, for whoever may invite. While the Find channel field
     * holds words, only the chats it finds.
     */
    #roomFoot(rv: { acc: string; jid: string }, dms: ChatEntry[]) {
        const store = this.store!;
        const m = mux(store);
        const q = !!this.filter.trim();
        if (q && !dms.length) return nothing;
        const add = !q && this.#mayAddChannel(rv);
        const invite = !q && m.can(rv.acc, rv.jid, 'invite') === true;
        const folded = !q && m.categoryFolded(rv.acc, rv.jid, DM_FOLD);
        return html`${add ? html`<ul class="chats room-adds">${this.#footRow('add-channels', 'add', t('Add channels'), () => this.#newChannel())}</ul>` : nothing}
            <ul class="chats room-dms" aria-label=${t('Direct messages')}>
                <li class="mux-cat dm-head ${folded ? 'folded' : ''}" data-category="dms">
                    <span class="face"></span>
                    <button class="label" aria-expanded=${folded ? 'false' : 'true'} @click=${() => m.foldCategory(rv.acc, rv.jid, DM_FOLD, !folded)}>
                        <span class="chev" aria-hidden="true">${icon('keyboardArrowDown', 14)}</span><span class="cat-name">${t('Direct messages')}</span>
                    </button>
                    <button
                        class="cat-add dm-add"
                        title=${t('Direct message')}
                        aria-haspopup="menu"
                        @click=${(e: MouseEvent) => openDmPicker(store, rv.acc, rv.jid, below(e.currentTarget as Element, { end: true }))}
                    >
                        ${icon('add', 16)}
                    </button>
                </li>
                ${folded ? dms.filter((c) => !!c.unread || this.#chatOpen(rv.acc, c)).map((c) => this.#dmRow(rv.acc, c)) : dms.map((c) => this.#dmRow(rv.acc, c))}
                ${invite ? this.#footRow('invite-members', 'personAdd', t('Invite members'), () => this.#invite(rv)) : nothing}
            </ul>`;
    }

    /** A row at the end of a room view's list: a small filled square with its glyph, then its words. */
    #footRow(action: string, glyph: IconName, label: string, run: () => void) {
        return html`<li class="compact room-add" data-action=${action}>
            <button class="row" @click=${run}>
                <span class="face"></span>
                <span class="who"><span class="line"><span class="title"><span class="kind-glyph add-glyph">${icon(glyph, 14)}</span><span class="name">${label}</span></span></span></span>
            </button>
        </li>`;
    }

    /**
     * One of a room view's Direct messages: the person's small picture with
     * their presence dot, their name, bold with its badge while unread; a
     * press opens the chat (the chat list's own), a right-click its menu.
     */
    #dmRow(acc: string, c: ChatEntry) {
        const name = personName(this.store, acc, c) || c.jid;
        const dot = presenceDot(this.store, acc, c.jid, { presence: c.presence, idle_since: c.idle_since, presence_stale: !!c.presence_stale, last_message: c.last_message }, false);
        const muted = isMuted(c);
        return html`<li class="compact dm ${c.unread ? 'unread' : ''} ${muted ? 'quiet' : ''}" data-jid=${c.jid} aria-current=${this.#chatOpen(acc, c) ? 'true' : 'false'}>
            <button
                class="row"
                @click=${() => this.#open(acc, c.jid)}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    this.#menu(c, e.clientX, e.clientY);
                }}
            >
                <span class="face"></span>
                <span class="who">
                    <span class="line">
                        <span class="title">
                            <span class="kind-glyph dm-pic"><aim-avatar .acc=${acc} .jid=${c.jid} .name=${name} nobadge></aim-avatar>${presenceDotMark(dot)}</span>
                            <span class="name">${name}</span>
                        </span>
                        <span class="marks">
                            ${notifyMark(c)}
                            ${c.unread ? unreadBadge(c.unread, { mentions: !!c.unread_mentions, muted }) : nothing}
                        </span>
                    </span>
                </span>
            </button>
        </li>`;
    }

    /**
     * The room header's "+" (the owner, 2026-12-03, Mattermost's): New
     * channel for whoever may make channels, else Invite… for whoever may
     * invite; nothing for others.
     */
    #roomAdd(page: { acc: string; jid: string }) {
        const store = this.store!;
        const add = this.#mayAddChannel(page);
        const invite = !add && mux(store).can(page.acc, page.jid, 'invite') === true;
        if (!add && !invite) return nothing;
        const label = add ? t('New channel…') : t('Invite…');
        return html`<button class="tool room-add" data-action=${add ? 'new-channel' : 'invite'} title=${label} aria-haspopup="dialog" @click=${() => (add ? this.#newChannel() : this.#invite(page))}>
            ${icon('add', 20)}<span class="sr-only">${label}</span>
        </button>`;
    }

    /** Invite… to the room: people from the roster, as its menu's (`muc-invite`). */
    #invite(page: { acc: string; jid: string }) {
        const m = mux(this.store!);
        this.store!.ui.open('muc-invite', { acc: page.acc, jid: page.jid, name: m.room(page.acc, page.jid)?.name || m.roomName(page.acc, page.jid) });
    }

    /**
     * A MUX room's menu, from its name over its page (or its own window's
     * title): what its sheet and Discord's server menu offer -- the room's
     * info, an invite link, a new channel and its settings for whoever may,
     * a window of its own in the dock (the rail is the rooms' rail, the
     * owner, 2026-12-01), and leaving it.
     */
    #roomMenu(room: { acc: string; jid: string }, e: MouseEvent) {
        e.preventDefault();
        const store = this.store!;
        const m = mux(store);
        const p = m.permissions(room.acc, room.jid);
        const can = (x: string) => !!p && (p.allow.includes(x) || p.allow.includes('administrator'));
        const name = m.room(room.acc, room.jid)?.name || m.roomName(room.acc, room.jid);
        const docked = workspaces(store).list.some((w) => {
            const r = workspaces(store).muxRoom(w);
            return !!r && r.jid === room.jid && r.acc === room.acc.toLowerCase();
        });
        const items: MenuItem[] = [
            { label: t('Room info'), icon: 'info', run: () => store.ui.open('mux-room', { acc: room.acc, jid: room.jid }) },
            ...(can('invite')
                ? [
                      { label: t('Invite…'), icon: 'personAdd', run: () => store.ui.open('muc-invite', { acc: room.acc, jid: room.jid, name }) } satisfies MenuItem,
                      { label: t('Invite link…'), icon: 'link', run: () => store.ui.open('mux-invite', { acc: room.acc, jid: room.jid }) } satisfies MenuItem,
                  ]
                : []),
            ...(can('manage-channels') ? [{ label: t('New channel…'), icon: 'add', run: () => store.ui.open('mux-channel-new', { acc: room.acc, jid: room.jid }) } satisfies MenuItem] : []),
            ...(can('manage-room') || (can('manage-channels') && m.hasDefaults(room.acc, room.jid))
                ? [{ label: t('Room settings…'), icon: 'settings', run: () => store.ui.open('mux-settings', { acc: room.acc, jid: room.jid }) } satisfies MenuItem]
                : []),
            ...(docked ? [] : [{ label: t('Add to dock'), icon: 'dock', run: () => void this.#dockRoom(room, name) } satisfies MenuItem]),
            {
                label: t('Leave room'),
                icon: 'logout',
                danger: true,
                separator: true,
                run: () =>
                    void store.ui
                        .confirm({ title: t('Leave room'), text: t('Leave {room} and all its channels?', { room: name }), confirm: t('Leave'), danger: true })
                        .then((ok) => (ok ? m.leave(room.acc, room.jid) : ''))
                        .then((err) => err && store.ui.toast(err, 5000)),
            },
        ];
        const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : below(e.currentTarget as Element);
        store.ui.menu({ ...at, title: name, items });
    }

    /**
     * The room as a window of its own in the dock: a record taking its lobby
     * (state/workspaces.ts muxRoom then holds the whole room), its tile the
     * room's picture, put in front.
     */
    async #dockRoom(room: { acc: string; jid: string }, name: string) {
        const store = this.store!;
        try {
            // A window of the user's (its colour, the editor's default for a room's), docked; the windows' switch on for it.
            const tag = await tags(store).save({ name, docked: true, filter: { color: 'purple', chats: [room.jid], chat_accounts: { [room.jid]: [room.acc.toLowerCase()] } } as TagFilter });
            if (!workspaces(store).enabled) await workspaces(store).setEnabled(true);
            mux(store).openPage('', null);
            workspaces(store).select(tag.id);
        } catch (err) {
            store.ui.toast(errorText(err), 5000);
        }
    }

    /** The MUX room whose page the list shows in its place (state/mux.ts `page`), null for the chats. */
    get #page(): { acc: string; jid: string } | null {
        return this.store ? mux(this.store).page : null;
    }

    /**
     * The MUX room the list shows as its channels: its page (`#page`, Back to
     * the list), or the room a window of the dock holds alone ("Mattermost
     * mode", chat-actions.ts viewRoom), which the rail goes to.
     */
    get #roomView(): { acc: string; jid: string; back: boolean } | null {
        const store = this.store;
        if (!store) return null;
        const p = mux(store).page;
        if (p) return { ...p, back: true };
        const r = chatActions(store).viewRoom();
        return r ? { acc: store.state.accounts.find((x) => x.toLowerCase() === r.acc) ?? r.acc, jid: r.jid, back: false } : null;
    }

    /** Whether we may make channels in the room (its manage-channels, or administrator). */
    #mayAddChannel(page: { acc: string; room?: string; jid: string }): boolean {
        return !!mux(this.store!).can(page.acc, page.room ?? page.jid, 'manage-channels');
    }

    #newChannel = () => {
        const page = this.#page;
        if (page) this.store!.ui.open('mux-channel-new', { acc: page.acc, jid: page.jid });
    };

    /** Where the list of chats was scrolled when a room's page took its place, for Back. */
    #listTop = 0;
    /** The scroll to put back once the next drawing is done: the page's top, or the list's place. */
    #scrollTo: number | null = null;

    /** A room's row pressed: its page in the list's place, from its top. */
    #openPage(acc: string, room: string) {
        const store = this.store;
        if (!store) return;
        this.#listTop = this.renderRoot.querySelector<HTMLElement>('.scroll')?.scrollTop ?? 0;
        this.#scrollTo = 0;
        this.#rowSwipe.hide();
        mux(store).openPage(acc, room);
        backMayChange(store);
    }

    /** Back (the arrow, Esc, Android's back): the list of chats again, where it was. */
    #pageBack = (): boolean => {
        const store = this.store;
        if (!store || !mux(store).page) return false;
        this.#scrollTo = this.#listTop;
        mux(store).openPage('', null);
        backMayChange(store);
        return true;
    };

    /** The room's page as a step back's layer, under the search (state/shell.ts `onRootLayer`). */
    #offPageLayer: (() => void) | undefined;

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
        return html`<button class="tool find" title=${t('Search')} aria-expanded=${this.#searchShown ? 'true' : 'false'} @mousedown=${this.#keepCaret} @click=${this.#openSearch}>
            ${icon('find', 18)}<span class="sr-only">${t('Search')}</span>
        </button>`;
    }

    /** The drawer, over the window from its start edge (drawer.ts). */
    #openDrawer = () => this.store?.ui.open('drawer');

    /**
     * With one account the title is the account and opens the drawer, as
     * the ☰ does; an account's workspace opens it on that account; else a
     * room's window's name opens the room's menu (`#roomMenu`) and any other name its
     * view switches, as a right-click does.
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
            store.ui.open('drawer', solo ? { acc: solo } : {});
            return;
        }
        if (room) this.#roomMenu({ acc: store.state.accounts.find((x) => x.toLowerCase() === room.acc) ?? room.acc, jid: room.jid }, e);
        else this.#openAux(e.currentTarget as Element);
    };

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
        const at = below(row);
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

    /**
     * The pencil's menu: New chat, New room, then the `compose` menu (Join
     * room -- New room's dialog in its other mode, room-sheet.ts -- Find
     * people, Invite). The floating pencil of a phone
     * opens the same menu, upwards from itself.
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
        this.toggleAttribute('room-view', !!this.#roomView);
        const rows = this.#filtered();
        // A room's page searches its channels alone.
        const page = this.#page;
        const found = page ? [] : this.#contacts();
        const listed = page ? { rows: [], more: 0, network: '' } : this.#gatewayFound(rows, found);
        // Two accounts' self chats in this list: each its account's own contact, not two "Saved messages".
        this.#plainSelf = plainSelves([...rows, ...found, ...listed.rows], this.acc);
        const many = this.#accounts(rows) > 1;
        this.#accountsShown = many ? 2 : 1;
        // The one account the list shows, for the UI's tint with no chat open (state/account-appearance.ts).
        this.#soleAccount = !many && rows.length ? chatAcc(rows[0]!, this.acc) : '';
        // A MUX room one row, or its page's channels (protocol/mux.ts roomRows, roomWorkspaceRows).
        const items = this.#flat(rows);
        // A room view's Direct messages: its members' one-to-one chats (state/mux-dms.ts), found by name too.
        const rv = this.#roomView;
        const dms = rv && this.store && !this.#selecting ? this.#roomDms(rv) : null;
        this.#barKey = this.#voiceBar();
        // The room view's voice channels, watched for who is in them (`#voicePeople`).
        this.#voiceShown = new Set(this.#roomView ? items.filter((x): x is MuxGhost => isGhost(x) && x.kind === 'voice').map((g) => `${g.acc}\n${g.jid}`) : []);
        this.#order = items.filter((x): x is ChatEntry => !isVoiceRow(x) && !isGhost(x) && !isLiveVoice(x) && !isLiveOccupant(x) && !isCategoryHead(x)).map((c) => this.#key(c));
        // A list of hundreds is drawn by the rows near the view (row-window.ts).
        const shown = this.#rowsWindow.slice(items, this.#itemKey);
        const shownFound = this.#foundWindow.slice(found, this.#key);
        // The search row pulled (or settling after the lift): how far out.
        const pull = this.pullTop > 0 ? this.pullTop : this.settleTop;
        const pulling = pull > 0 && (this.settleTop > 0 || !this.#searchShown);
        return html`
            <header data-window-drag>
                ${this.#selecting ? this.#selectionBar() : this.acc || page ? this.#title() : this.#bareTitle()}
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
                            placeholder=${page ? t('Find channel') : t('Search')}
                            .value=${this.filter}
                            @input=${(e: Event) => this.#setFilter((e.target as HTMLInputElement).value)}
                            @keydown=${this.#filterKey}
                            @blur=${this.#searchBlur}
                        />
                        ${page && !this.filter
                            ? nothing
                            : html`<button class="close-search" title=${t('Close search')} @mousedown=${this.#keepCaret} @click=${this.#closeSearch}>
                                  ${icon('close', 16)}<span class="sr-only">${t('Close search')}</span>
                              </button>`}
                    </div>
                </div>
                ${this.#groupsShown
                    ? html`<aim-group-bar .store=${this.store!} .rows=${chatActions(this.store!).workspaceRows(this.chats, this.acc)}></aim-group-bar>`
                    : nothing}
            </header>
            ${this.store ? html`<!-- A refused sign-in, a row of its own under the header (connection-notice.ts). --><aim-connection-notice .store=${this.store}></aim-connection-notice>` : nothing}
            ${this.store ? html`<!-- An own device still undecided, a row of its own too (verify-reminder.ts). --><aim-verify-reminder .store=${this.store}></aim-verify-reminder>` : nothing}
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
                @wheel=${this.#onWheel}
                @touchstart=${this.#touchstart}
                @touchmove=${this.#touchmove}
                @touchend=${this.#touchend}
                @touchcancel=${this.#touchend}
            >
                ${this.store ? html`<aim-room-invites-card .store=${this.store} .acc=${this.acc}></aim-room-invites-card>` : nothing}
                ${this.store ? html`<aim-blocked-strangers-card .store=${this.store} .acc=${this.acc}></aim-blocked-strangers-card>` : nothing}
                ${rows.length || items.length
                    ? html`${this.store && this.filter ? html`<div class="section">${page ? t('Channels') : t('Chats')}</div>` : nothing}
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
                                            : this.#row(c, shown.windowed ? [shown.first + i + 1, items.length] : null, true),
                              )}
                          </ul>`
                    : (this.store && this.filter && !page) || dms?.length
                      ? nothing
                      : listEmpty(this.#emptyText())}
                ${rv && dms ? this.#roomFoot(rv, dms) : nothing}
                ${found.length
                    ? html`<div class="section">${t('Contacts')}</div>
                          <ul class="contacts" style=${shownFound.windowed ? `padding-top:${shownFound.before}px;padding-bottom:${shownFound.after}px` : nothing}>
                              ${repeat(shownFound.rows, this.#key, (c, i) => this.#row(c, shownFound.windowed ? [shownFound.first + i + 1, found.length] : null))}
                          </ul>`
                    : nothing}
                ${listed.rows.length
                    ? html`<div class="section gateway-section">${listed.network}</div>
                          <ul class="gateway-chats">
                              ${repeat(listed.rows, (c) => chatKey(chatAcc(c, this.acc), c.jid), (c) => this.#row(c))}
                          </ul>
                          ${listed.more > 0
                              ? listEmpty(tn('{n} more: type more of the name', '{n} more: type more of the name', listed.more), 'gateway-more')
                              : nothing}`
                    : nothing}
                ${this.store && !page
                    ? html`<aim-message-hits
                          .store=${this.store}
                          .acc=${this.acc}
                          .query=${this.filter}
                          .chatMatches=${rows.length + found.length + listed.rows.length}
                      ></aim-message-hits>`
                    : nothing}
            </div>
            ${this.peekTab ? this.#peekPage() : nothing}
            ${this.#barKey ? html`<aim-group-call-bar class="voice-bar" .store=${this.store!} .key=${this.#barKey}></aim-group-call-bar>` : nothing}
            ${page
                ? nothing
                : this.acc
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
        // A search lists every channel it finds, each a row of its own; on a room's page by its channel's name.
        if (this.store && this.filter.trim() && this.#page) return this.#findChannels(this.#page);
        if (!this.store || this.filter.trim()) return rows;
        // A room's own workspace draws its channels even before libtacky says a row is the room's.
        if (!rows.some((c) => !!c.mux_room) && !chatActions(this.store).viewRoom() && !this.#page) return rows;
        const items = mux(this.store).flat(rows, (c) => chatAcc(c, this.acc));
        const rv = this.#roomView;
        return rv ? this.#folded(this.#channelsHead(items, rv)) : items;
    }

    /**
     * The Find channel field's hits on a room's page: every channel whose
     * name holds the words, joined or not, one line each, no headings.
     */
    #findChannels(page: { acc: string; jid: string }): ListItem[] {
        const store = this.store!;
        const m = mux(store);
        const q = this.filter.trim().toLowerCase();
        const roomName = m.roomName(page.acc, page.jid);
        const room = roomOf(page.jid).toLowerCase();
        return m.flat(chatActions(store).pageRows(this.chats, page), (c) => chatAcc(c, this.acc)).filter((x) => {
            if (isCategoryHead(x) || isLiveOccupant(x)) return false;
            if (isGhost(x) || isVoiceRow(x) || isLiveVoice(x)) return x.name.toLowerCase().includes(q);
            const lobby = roomOf(x.jid).toLowerCase() === room;
            const name = lobby ? t('Lobby') : channelName(x, roomName, m.channel(page.acc, room, channelOfRow(x)));
            return name.toLowerCase().includes(q);
        });
    }

    /**
     * A room view's channels outside every category under a heading of
     * their own, Channels (the owner, 2026-12-03, Mattermost's): after the
     * lobby, which stays the first row, as Mattermost's Threads does.
     */
    #channelsHead(items: ListItem[], rv: { acc: string; jid: string }): ListItem[] {
        const room = roomOf(rv.jid).toLowerCase();
        for (let i = 0; i < items.length; i++) {
            const x = items[i]!;
            if (isCategoryHead(x)) return items;
            if (isLiveOccupant(x) || roomOf(x.jid).toLowerCase() === room) continue;
            const head: MuxCategoryHead = { mux_cat: true, acc: rv.acc, room, jid: room, name: '' };
            return [...items.slice(0, i), head, ...items.slice(i)];
        }
        return items;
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
     * A category's small heading between the channels on a room's page (and
     * in its own window), Discord's: a press (or Enter) folds or unfolds it
     * (this device's, state/mux.ts `foldCategory`), the chevron saying
     * which; a right-click opens its menu when there is something to do
     * there (our level for its text channels, Rename… for those who manage
     * channels: views/mux-channel-menus.ts); "+" at its end, for whoever may
     * make channels, a new channel in it.
     */
    #categoryHead(h: MuxCategoryHead) {
        const store = this.store!;
        const m = mux(store);
        const folded = m.categoryFolded(h.acc, h.room, h.name);
        const menu = (at: { x: number; y: number }) => {
            if (!h.name) return;
            const items = categoryMenuItems(store, h.acc, h.room, h.name);
            if (items.length) store.ui.menu({ ...at, title: h.name, items });
        };
        return html`<li class="mux-cat ${folded ? 'folded' : ''}" data-category=${h.name}>
            <span class="face"></span>
            <button
                class="label"
                aria-expanded=${folded ? 'false' : 'true'}
                @click=${() => m.foldCategory(h.acc, h.room, h.name, !folded)}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    menu({ x: e.clientX, y: e.clientY });
                }}
            >
                <span class="chev" aria-hidden="true">${icon('keyboardArrowDown', 14)}</span><span class="cat-name">${h.name || t('Channels')}</span>
            </button>
            ${this.#mayAddChannel(h)
                ? html`<button
                      class="cat-add"
                      title=${t('New channel…')}
                      aria-label=${`${t('New channel…')} ${h.name || t('Channels')}`}
                      @click=${() => store.ui.open('mux-channel-new', { acc: h.acc, jid: h.room, category: h.name })}
                  >
                      ${icon('add', 16)}
                  </button>`
                : nothing}
        </li>`;
    }

    /**
     * A room view's rows with its folded categories' channels left out, but
     * for the open one, an unread one and the call we are in (Discord keeps
     * those in sight under a folded category).
     */
    #folded(items: ListItem[]): ListItem[] {
        const store = this.store;
        if (!store) return items;
        const m = mux(store);
        let folded = false;
        const open = (acc: string, c: ChatEntry) => this.#chatOpen(acc, c);
        return items.filter((x) => {
            if (isCategoryHead(x)) {
                folded = m.categoryFolded(x.acc, x.room, x.name);
                return true;
            }
            if (!folded || isLiveVoice(x) || isLiveOccupant(x)) return true;
            if (isGhost(x) || isVoiceRow(x)) return !!x.chat && (!!x.chat.unread || open(x.acc, x.chat));
            return !!x.unread || open(chatAcc(x, this.acc), x);
        });
    }

    /**
     * A channel of the room with no chat row (Discord's dimmed channel), on
     * the room's page or in its own window: a press joins a text one and
     * opens its chat, no sheet between; a voice one's joins its call. A feed
     * channel stays "Later"; one requiring what this app lacks says so,
     * never joined. A right-click: its management, for those who manage
     * channels (views/mux-channel-menus.ts).
     */
    #ghost(g: MuxGhost) {
        const lacks = missingFeatures(this.store!, g.acc, g);
        const text = g.kind === 'text' && !lacks.length;
        const voice = g.kind === 'voice' && !lacks.length;
        const live = text || voice;
        const line = lacks.length ? needsAppText(lacks) : text ? t('Not joined') : voice ? this.#voiceLine(g) : t('Later');
        // A voice channel's chat (mux-voice-0 §12): its unread on the channel's line, its button beside it.
        const chat = voice ? g.chat : undefined;
        // A text channel not joined reads dim and slanted; a voice one plain, its people after it while its call is on.
        return html`<li
            class="mux-channel mux-ghost compact ${text || !live ? 'unjoined' : ''} ${live ? '' : 'later quiet'} ${lacks.length ? 'needs' : ''} ${chat ? 'voice-chat' : ''} ${chat?.unread ? 'unread' : ''}"
            data-jid=${g.jid}
            aria-current=${chat ? (this.#chatOpen(g.acc, chat) ? 'true' : 'false') : nothing}
        >
            <button
                class="row"
                aria-disabled=${live ? 'false' : 'true'}
                aria-label=${`${g.name}, ${line}`}
                @click=${() => {
                    if (text) void mux(this.store!).openChannel(g.acc, g.jid);
                    else if (voice) this.#joinVoice(g);
                }}
                @contextmenu=${(e: MouseEvent) => {
                    if (!channelManageItems(this.store!, g.acc, g.room, g.jid).length) return;
                    e.preventDefault();
                    const at = { x: e.clientX, y: e.clientY };
                    // A voice channel's options are its #info's: read first when not yet.
                    const ready = g.kind === 'voice' ? muxVoice(this.store!).resolve(g.acc, g.jid).catch(() => null) : Promise.resolve(null);
                    void ready.then(() => this.store!.ui.menu({ ...at, title: g.name, items: channelManageItems(this.store!, g.acc, g.room, g.jid) }));
                }}
            >
                <span class="face"></span>
                <span class="who">
                    <span class="line">
                        <span class="title" title=${line}>
                            <span class="kind-glyph">${g.kind === 'voice' || !megolmMode(g) ? this.#channelGlyph(g.kind, isPrivateChannel(mux(this.store!).channel(g.acc, g.room, g.jid))) : megolmGlyph(16)}</span>
                            <span class="name">${g.name}</span>
                            ${voice ? this.#inVoice(g) : nothing}
                        </span>
                        ${chat ? html`<span class="marks">${this.#voiceChatBadge(chat)}</span>` : nothing}
                    </span>
                </span>
            </button>
            ${chat ? this.#voiceChatButton(g.acc, g.jid, g.name) : nothing}
            ${voice ? this.#voicePeople(g) : nothing}
        </li>`;
    }

    /** A voice channel's chat's unread, as a channel's under its room: the count, quiet on mentions, an @ colour for a mention. */
    #voiceChatBadge(chat: ChatEntry) {
        if (!chat.unread) return nothing;
        return unreadBadge(chat.unread, { mentions: !!chat.unread_mentions, muted: isMuted(chat) });
    }

    /** Whether a voice channel's chat is the open chat. */
    #chatOpen(acc: string, chat: ChatEntry): boolean {
        return chat.jid === this.selected && acc === (this.selectedAcc || this.acc);
    }

    /** A voice channel's chat button, beside its line: its chat opened (the row's own press is the call's). */
    #voiceChatButton(acc: string, jid: string, name: string) {
        return html`<button
            class="head-button voice-chat-open"
            aria-label=${`${t('Open chat')}: ${name}`}
            title=${t('Open chat')}
            @click=${() => void mux(this.store!).openChannel(acc, jid)}
        >
            ${icon('chatBubble', 16)}
        </button>`;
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
        const lacks = missingFeatures(this.store!, v.acc, v);
        const m = mux(this.store!);
        const chName = m.channel(v.acc, v.room, v.jid)?.name || v.name;
        const roomName = m.roomName(v.acc, v.room);
        const name = `${chName} · ${roomName}`;
        const line = lacks.length ? needsAppText(lacks) : this.#voiceLine(v);
        const open = gridKey(v.acc, v.jid) === gridKey(this.selectedAcc || this.acc, this.selected);
        const chat = lacks.length ? undefined : v.chat;
        return html`<li class="mux-voice ${lacks.length ? 'needs' : ''} ${chat ? 'voice-chat' : ''}" data-jid=${v.jid} aria-current=${open ? 'true' : 'false'}>
            <button class="row" aria-disabled=${lacks.length ? 'true' : 'false'} aria-label=${`${name}, ${line}`} @click=${() => !lacks.length && this.#joinVoice(v)}>
                <span class="face voice-face">${icon('volumeUp', 22)}</span>
                <span class="who">
                    <span class="line"
                        ><span class="title">${roomChip(roomName)}<span class="name">${chName}</span></span>${chat
                            ? html`<span class="marks">${this.#voiceChatBadge(chat)}</span>`
                            : nothing}</span
                    >
                    <span class="line"><span class="preview">${line}</span></span>
                </span>
            </button>
            ${chat ? this.#voiceChatButton(v.acc, v.jid, chName) : nothing}
        </li>`;
    }

    /**
     * A voice channel's people beside its name while its call is on, as far
     * as known without asking: "· 3" and their pictures, four at most.
     */
    #inVoice(v: MuxGhost) {
        if (groupCallGrid(this.store!).call(gridKey(v.acc, v.jid))) return html`<span class="in-voice">· ${t('You are in this call')}</span>`;
        const mv = muxVoice(this.store!);
        // Who is in it listed under it once known (`#voicePeople`); before, how many its #info said.
        if (mv.occupants(v.acc, v.jid)) return nothing;
        const n = mv.peekInfo(v.acc, v.jid)?.participants ?? 0;
        return n ? html`<span class="in-voice" title=${tn('{n} in voice', '{n} in voice', n)}>· ${n}</span>` : nothing;
    }

    /**
     * Who is in a voice channel's call, under it (Discord's): their picture,
     * name and marks (muted, deafened, sharing), as the call we are in lists
     * its people (views/mux-voice.ts); a press their menu. The room view
     * watches its voice channels for this (`#watchVoice`).
     */
    #voicePeople(g: MuxGhost) {
        const list = muxVoice(this.store!).occupants(g.acc, g.jid);
        if (!list?.length || groupCallGrid(this.store!).call(gridKey(g.acc, g.jid))) return nothing;
        return html`<ul class="voice-people">
            ${list.map(
                (o) => html`<li class="mux-occupant" data-occupant=${o.occupant_id}>
                    <aim-live-voice-occupant .store=${this.store!} .acc=${g.acc} .channel=${g.jid} occupant=${o.occupant_id}></aim-live-voice-occupant>
                </li>`,
            )}
        </ul>`;
    }

    /**
     * The call we are in among the room view's voice channels, on a desk:
     * its bar (views/group-call-bar.ts: the channel, the clock, Mute, Leave)
     * at the foot of the channels, Discord's "Voice connected", the dock
     * drawing none then (`holdBar`). A phone keeps the dock's.
     */
    #barKey = '';
    #barHeld = '';

    #voiceBar(): string {
        const store = this.store;
        const rv = this.#roomView;
        if (!store || !rv || this.filter.trim() || !wide()) return '';
        const live = muxVoice(store).liveCall(rv.acc, rv.jid);
        const k = live ? gridKey(rv.acc, live.jid) : '';
        return k && groupCallGrid(store).call(k) ? k : '';
    }

    #holdBar(k: string): void {
        const store = this.store;
        if (!store || k === this.#barHeld) return;
        const grid = groupCallGrid(store);
        if (this.#barHeld) grid.holdBar(this.#barHeld, false);
        if (k) grid.holdBar(k, true);
        this.#barHeld = k;
    }

    /** The voice channels the room view shows, `acc\njid`: watched while drawn (state/mux-voice.ts refcounts). */
    #voiceShown = new Set<string>();
    #voiceWatched = new Set<string>();

    #watchVoice(want: ReadonlySet<string>): void {
        const store = this.store;
        if (!store) return;
        const mv = muxVoice(store);
        for (const k of this.#voiceWatched) {
            if (want.has(k)) continue;
            const [acc, jid] = k.split('\n') as [string, string];
            mv.unwatch(acc, jid);
            this.#voiceWatched.delete(k);
        }
        for (const k of want) {
            if (this.#voiceWatched.has(k)) continue;
            const [acc, jid] = k.split('\n') as [string, string];
            mv.watch(acc, jid);
            this.#voiceWatched.add(k);
        }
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
        const chat = v.chat;
        return html`<li
            class="mux-live-voice compact ${chat ? 'voice-chat' : ''}"
            data-jid=${v.jid}
            aria-current=${chat ? (this.#chatOpen(v.acc, chat) ? 'true' : 'false') : nothing}
        >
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
                        ${chat ? html`<span class="marks">${this.#voiceChatBadge(chat)}</span>` : nothing}
                    </span>
                </span>
            </button>
            ${chat ? this.#voiceChatButton(v.acc, v.jid, name) : nothing}
            <button
                class="head-button live-menu"
                aria-haspopup="menu"
                aria-label=${t('Voice channel actions')}
                title=${t('Actions')}
                @click=${(e: MouseEvent) =>
                    this.store!.ui.menu({ ...below(e.currentTarget as Element, { end: true }), title: name, items: liveChannelMenu(this.store!, v.acc, v.jid, v.room) })}
            >
                ${icon('moreHoriz', 18)}
            </button>
        </li>`;
    }

    /** One participant of our call, under the live channel (views/mux-voice.ts). */
    #liveOccupant(o: MuxLiveOccupant) {
        return html`<li class="mux-occupant" data-occupant=${o.occupant_id}>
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
     * A channel's glyph on a room's page (the owner, 2026-12-03, as
     * Mattermost's): a globe for one every member sees, a lock for one kept
     * to some (isPrivateChannel); a voice channel its speaker, a small lock
     * on its corner when kept to some.
     */
    #channelGlyph(kind: string, priv: boolean) {
        if (kind === 'voice') return html`${icon('volumeUp', 16)}${priv ? html`<span class="glyph-lock" data-private>${icon('lock', 10)}</span>` : nothing}`;
        return html`<span class="privacy" data-privacy=${priv ? 'private' : 'public'}>${icon(priv ? 'lock' : 'globe', 16)}</span>`;
    }

    /**
     * A joined channel's one compact line under its room (or in the room's
     * own workspace): the picture's column empty but for the guide (and a
     * pick's check), the kind's glyph and the name, who is typing as a dot,
     * then the pin, the bell and the badge.
     */
    #compactInner(acc: string, c: ChatEntry, name: string, tone: string, following: boolean, muted: boolean, picking: boolean, picked: boolean, lacks: readonly string[], lobby = false, priv = false) {
        const typed = this.store ? typing(this.store).who(acc, c.jid).length > 0 : false;
        return html`<span class="face">${picking ? html`<span class="pick" aria-hidden="true">${picked ? icon('check', 14) : nothing}</span>` : nothing}</span>
            <span class="who">
                <span class="line">
                    <span class="title" title=${lacks.length ? needsAppText() : nothing}>
                        <span class="kind-glyph" title=${lobby ? t('Lobby') : t('Channel')}>${lobby ? icon('forum', 16) : this.#channelGlyph('text', priv)}</span>
                        <span class="name ${tone}">${name}</span>
                        ${following ? html`<span class="kind kind--following" title=${t('Following without joining')}>${t('Following')}</span>` : nothing}
                        ${typed ? html`<span class="typing-line" aria-hidden="true">${typingDots()}</span>` : nothing}
                    </span>
                    <span class="marks">
                        ${c.pinned ? html`<span class="state pin" title=${t('Pinned')}>${icon('pushPin', 14)}</span>` : nothing}
                        ${notifyMark(c)}
                        ${c.unread
                            ? unreadBadge(c.unread, { mentions: !!c.unread_mentions, muted })
                            : nothing}
                    </span>
                </span>
            </span>`;
    }

    /** The rows drawn hold two accounts' self chats or more (`plainSelves`), set by `render`. */
    #plainSelf = false;

    #row(c: PlacedRow, pos: [number, number] | null = null, closable = false, plain = this.#plainSelf) {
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
        // "Saved messages" and a bookmark with Appearance's switch on, unless
        // the list holds another account's too (`plain`).
        const name = self
            ? selfTitle(this.store, acc, plain)
            : pm
              ? `${pmNick(c)} · ${pmRoomName(c)}`
              : otr
                ? personName(this.store, acc, c) || secretName(c, this.chats)
                : personName(this.store, acc, c) || shortJid(c.jid);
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
        const lacks = c.mux_room && this.store ? missingFeatures(this.store, acc, c) : [];
        const chanName = chan ? channelName(c, roomName, mx!.channel(acc, muxRoom, channelOfRow(c))) : '';
        // A channel on its room's page, or in the room's own window: one compact line (the user, 2026-11-27);
        // the lobby too, by its word, the room being the header's alone (the owner, 2026-12-01).
        const compact = inner;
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
        // A room-mate's lead, by their nick's colour; ours ("Me:") is plain.
        const leadNick = parts.lead && c.groupchat && !c.last_message?.is_outgoing ? c.last_message?.nick || (c.last_message?.from_jid ?? '').split('/')[1] || '' : '';
        const leadStyle = leadNick ? nickStyle(tintOfNick(leadNick)) : '';
        // A draft outranks the last message in the preview (NOTIFY.md §3): the
        // local words first, else what another device published.
        const local = this.store ? drafts(this.store).get(acc, c.jid) : null;
        const draftText = local?.text || '';
        const draftAt = local?.text ? local.at : 0;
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
        // picture's other corner, read as every other row with a picture
        // reads it (state/presence-dot.ts).
        const dot = c.groupchat || self || pm ? null : presenceDot(this.store, acc, peer, { presence, idle_since: idleSince, presence_stale: stale, last_message: c.last_message }, engaged);
        // The media kind's glyph; never a thumbnail, which would make the
        // rows two heights.
        const media = parts.kind ? icon(KIND_ICON[parts.kind], 14) : nothing;
        // A Telegram secret chat: the contact's picture, Telegram's blue lock
        // after the name (grey while asked or offered, the name struck once
        // ended), and where it stands in place of an empty preview; an offer
        // carries Accept and Decline.
        const secret = isMtproto(c) && !!this.store;
        const sinfo = secret ? mtproto(this.store!).info(acc, c.jid) : null;
        const sstate = sinfo?.state ?? '';
        const secretLabel = secretChatLabel(sinfo);
        // A name its person chose and nobody vouched for has their address
        // beside it, dim, on the same line, or a gateway network's mark
        // before it (state/stranger-name.ts).
        const hint = self || pm || otr ? NO_HINT : strangerHint(this.store, acc, c);
        // data-pinned, data-muted and data-unread: the row's state for end-to-end tests, muted even with nothing unread.
        // A pinned row of the list's own run (not a search's contact): its account and place, for the Ctrl+drag (pin-drag.ts).
        const place = closable && c.pinned ? c.pinned : 0;
        const drop = this.pinDrop?.key === key ? `pin-drop-${this.pinDrop.edge}` : '';
        // Selection mode (state/chat-selection.ts): the list's own rows take a check, a press picks.
        const sel = closable && this.store ? chatSelection(this.store) : null;
        const picking = !!sel?.on;
        const picked = !!sel?.has(key);
        return html`<li
            class="${picking ? 'picking' : ''} ${picked ? 'picked' : ''} ${chan ? 'mux-channel' : ''} ${compact ? `compact ${c.unread ? 'unread' : ''} ${muted ? 'quiet' : ''} ${inRoom(c) ? '' : 'unjoined'}` : ''} ${head ? 'mux-head' : ''} ${head?.live ? 'mux-live' : ''} ${lacks.length ? 'needs' : ''} ${this.swipeKey === key ? 'swiping' : ''} ${this.revealKey === key ? 'revealed' : ''} ${this.pinDragKey === key ? 'pin-dragging' : ''} ${drop}"
            style=${swipe ? `--reveal-w:${swipe.width}px;--reveal-dx:${swipe.width}` : nothing}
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
                ? html`<div class="row-actions">
                      ${swipe.actions.map(
                          (act, i) => html`<button
                              class="row-action row-${act.kind}"
                              style=${`--i:${i}`}
                              aria-label=${act.label}
                              tabindex=${this.revealKey === key ? '0' : '-1'}
                              @click=${() => {
                                  this.#rowSwipe.hide();
                                  act.run();
                              }}
                          >
                              ${icon(act.icon, 22)}<span aria-hidden="true">${act.word}</span>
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
                    // A MUX room's row: its page, the room's channels (the user, 2026-12-01).
                    if (head) this.#openPage(acc, head.room);
                    else this.#open(acc, c.jid);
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
                    ? this.#compactInner(acc, c, lobby ? t('Lobby') : chanName, tone, following, muted, picking, picked, lacks, lobby, chan && isPrivateChannel(mx!.channel(acc, muxRoom, channelOfRow(c))))
                    : html`<span class="face">
                    <aim-avatar
                        .acc=${acc}
                        .jid=${secret ? mtprotoPeer(c) : own || head ? muxRoom : peer}
                        .nick=${pm ? pmNick(c) : ''}
                        .name=${pm ? pmNick(c) : name}
                        ?room=${c.groupchat}
                        .mark=${self ? selfMark(this.store, plain) : ''}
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
                                    ? html`<span class="room-glyph channel-glyph" title=${t('Channel')}>${icon('tag', 14)}</span>`
                                    : lobby || head
                                      ? html`<span class="room-glyph" title=${t('Room')}>${icon('forum', 14)}</span>`
                                      : html`<span class="room-glyph" title=${t('Room')}>${icon('group', 14)}</span>`
                                : nothing}
                            ${pm
                                ? html`<span class="room-glyph pm-glyph" title=${t('Private message')}>${icon('chatBubble', 14)}</span>`
                                : nothing}
                            ${otr ? kindLock('otr', 14, lockLabel(c.otr_trust ?? 'untrusted')) : nothing}
                            ${secret ? kindLock('telegram', 14, secretLabel, sstate === 'ready') : nothing}
                            ${strangerGlyph(hint)}<span class="name ${tone} ${sstate === 'ended' ? 'name--ended' : ''} ${hinted(hint) ? 'name--stranger' : ''}">${shownName}</span>
                            ${addressTag(hint.address)}

                            ${blocked ? html`<span class="kind kind--blocked" title=${t('Blocked')}>${icon('block', 11)}${t('Blocked')}</span>` : nothing}
                            ${following ? html`<span class="kind kind--following" title=${t('Following without joining')}>${t('Following')}</span>` : nothing}
                        </span>
                        <span class="when">${rowStamp(c.last_activity)}</span>
                    </span>
                    <span class="line">
                        <span class="preview">
                            ${lacks.length
                                ? html`<span class="needs-line">${needsAppText()}</span>`
                                : typed
                                ? html`<span class="typing-line">${typingDots()}${typed}</span>`
                                : draft
                                  ? html`<span class="draft">${t('Draft:')}</span> ${draft}`
                                  : hasPreview
                                    ? html`${from ? html`<span class="from">${from}</span> · ` : ''}${parts.lead
                                          ? html`<span class="lead ${leadNick ? 'nick' : ''} ${leadStyle.includes('--tint-h') ? 'hued' : ''}" style=${leadStyle || nothing}>${parts.lead}</span> `
                                          : ''}${parts.forwarded
                                          ? html`<span class="media forwarded" title=${t('Forwarded')}>${icon('forward', 14)}</span>`
                                          : ''}${parts.kind ? html`<span class="media">${media}</span>` : ''}${parts.words}`
                                    : asking
                                      ? html`<span class="asking">${t('wants to be a contact')}</span>`
                                      : secret
                                        ? html`<span class="secret-state ${sstate === 'offered' ? 'asking' : ''}"
                                              >${sstate === 'offered' ? t('invites you to a secret chat') : secretStateText(sstate, name, '', sinfo?.reason) || secretLabel}</span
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
                                ? unreadBadge(c.unread, { mentions: !!c.unread_mentions, muted })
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
                  ? html`<span class="go" aria-hidden="true">${icon('chevronRight', 18)}</span>`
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
     * conversation: `chatActions.contacts`, drawn under "Contacts"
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
        if (this.store && workspaces(this.store).railShown && this.chats.some(isListed)) return t('No chats in this window.');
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
     * for this search goes with them, before the app is left. The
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
     * The cross at the field's right, there whenever the row is out, not
     * only while focused: the words go, the caret leaves the field (a
     * phone's keyboard with it) and the row is put away, as the glass puts
     * it away -- with Show search bar on the row stays, empty, the search
     * over all the same.
     */
    #closeSearch = () => {
        if (this.filter) this.#setFilter('');
        this.searching = false;
        if (this.#searchFocused()) this.renderRoot.querySelector<HTMLInputElement>('input.search')?.blur();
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
     * A row's revealed tiles, from its start inward: Pin or Unpin (also
     * what a full swipe runs), Mute or Unmute (Mute… asking how long, as
     * the menu's does) and Close (a room we are in asking first, "Leave and
     * close…") next to its content; each the row menu's own entry, its
     * short word on the tile and the menu's words for a reader. The self chat has no close, no pin,
     * being first whatever is pinned, and no mute: no swipe at all.
     */
    #swipeTarget(acc: string, c: ChatEntry, key: string): (RowTarget & { actions: RowAction[] }) | null {
        const store = this.store;
        if (!store) return null;
        const self = isSelfChat(c, acc);
        const close = chatActions(store).closeEntry(acc, c);
        // No mute for the chat with ourselves either, as its menus have none.
        const mute = self ? null : muteEntry(acc, c, store);
        const pin = self ? null : pinEntry(acc, c, store);
        const pinned = (c.pinned ?? 0) > 0;
        const actions: RowAction[] = [];
        if (pin) actions.push({ kind: 'pin', label: pin.label, word: pinned ? t('Unpin') : t('Pin'), icon: pin.icon ?? 'pushPin', run: () => pin.run() });
        if (mute) {
            const muted = isMutedByUser(c);
            actions.push({
                kind: 'mute',
                label: mute.label,
                // Words short enough for the tile (the menu's, "Отключить уведомления…", are not).
                word: muted ? tc('chat row swipe', 'Unmute') : tc('chat row swipe', 'Mute'),
                // What it will do: the bell to unmute, the crossed bell to mute.
                icon: muted ? 'notifications' : 'notificationsOff',
                run: () => mute.run(),
            });
        }
        if (close) actions.push({ kind: 'close', label: close.label, word: t('Close'), icon: 'close', run: () => close.run() });
        if (!actions.length) return null;
        // A full swipe is the first tile's, when it is Pin.
        const full = pin ? () => pin.run() : undefined;
        return { key, width: revealWidth(actions.length), actions, full };
    }

    /**
     * A tab swipe was claimed: the tab `step` away (1 the next, -1 the one
     * before) gets its page beside the list on the side the finger left
     * (going `way`), the list's box measured once for it, and both follow
     * the finger from now on, reduced motion or not: a page under the
     * finger is the finger's, not an animation.
     */
    #tabDragStart(width: number, step: 1 | -1, way: 1 | -1): boolean {
        // A swipe while the last one glides: that one lands first.
        this.#pager.land();
        this.#tabStep = step;
        if (!this.store) return false;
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
        const plain = plainSelves(under, this.acc);
        const at = pageShift(0, box.width, box.way);
        const empty = this.peekTab === 'all' ? t('No conversations yet.') : (this.#groupsShown ? t('No chats in this group.') : t('No chats in this window.'));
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
                      ${repeat(rows, this.#key, (c) => this.#row(c, null, false, plain))}
                  </ul>`
                : listEmpty(empty)}
        </div>`;
    }

    /**
     * The search row: always out with Show search bar on (the list's
     * menu); off (the default) the
     * glass or Ctrl+F brings it out for one search, focused, and it goes
     * again when the search is done -- Esc, the cross, the glass, the focus
     * leaving it empty, or a chat opened from what it found. Out too while
     * it holds a filter.
     */
    get #searchShown(): boolean {
        // A room's page has its Find channel field always (the owner, 2026-12-03).
        return this.barShown || this.searching || this.filter !== '' || !!this.#page;
    }

    /** Whether the groups' bar is drawn: Show groups on, and an account to list. */
    get #groupsShown(): boolean {
        // A room's page heads its channels by category, no bar of groups.
        return !!this.store && !!this.acc && chatlistView(this.store).groupsShown && !this.#page;
    }

    /**
     * What a sideways swipe on the list switches: the groups' tabs while
     * their bar is drawn, else the workspaces while there
     * are two or more on the rail.
     */
    get #tabsShown(): boolean {
        return this.#tabIds().length > 1;
    }

    /** The ids the swipe goes through, and the one in front. */
    #tabIds(): string[] {
        const store = this.store;
        if (!store || !this.acc || this.#page) return [];
        if (this.#groupsShown) return chatlistView(store).tabs(chatActions(store).workspaceRows(this.chats, this.acc)).map((x) => x.id);
        return chatlistView(store).workspacesShown ? workspaces(store).tiles.map((w) => w.id) : [];
    }

    #tabFront(): string {
        const store = this.store!;
        if (this.#groupsShown) return chatlistView(store).active(chatActions(store).workspaceRows(this.chats, this.acc));
        return workspaces(store).current?.id ?? '';
    }

    /**
     * A press on the glass or the cross leaves the focus where it is, as
     * the composer's own buttons do. Its default action moved the focus to
     * the button on the press, so an empty field's blur (`#searchBlur`) put
     * the row away before the click: the glass's click then saw it away and
     * brought it straight back out (one press, the search away and out
     * again), and where a button takes no focus (Safari) the row was gone
     * from under the pointer by the release. The click alone decides now.
     */
    #keepCaret = (e: MouseEvent) => {
        if (e.button === 0) e.preventDefault();
    };

    /**
     * The glass. Show search bar off: a press brings the row out with the
     * caret in it, a second puts it away. On, the field stays: a press puts
     * the caret in it, a second -- the caret still there -- ends the search
     * as the cross does, so the glass is never a press that does nothing.
     */
    #openSearch = async () => {
        if (this.barShown ? this.#searchFocused() : this.#searchShown) {
            this.#closeSearch();
            return;
        }
        if (!this.barShown) this.searching = true;
        await this.updateComplete;
        this.renderRoot.querySelector<HTMLInputElement>('input.search')?.focus();
    };

    /**
     * Ctrl+F away from the input bar (chat-actions.ts):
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
        // The address under the name, copied on a click; a stranger's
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
            { title: isSecret(c) ? personName(this.store, acc, c) || secretName(c, this.chats) : isSelfChat(c, acc) ? selfTitle(this.store, acc, this.#plainSelf) : personName(this.store, acc, c) || shownJid(c.jid), ...(address ? { address } : {}), ...(subtitle ? { subtitle } : {}) },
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
