import { keyOf, replyKey, type MsgKey } from '../protocol/message-key.js';
import { heldBackNow, withheld, withheldText } from '../state/mux-rights.js';
import { markMentionsRead, nextMention, unreadMentions } from '../state/mention-jump.js';
import { PIN_LINE, pinLineTarget, withPinLines } from '../state/pin-lines.js';
import { LitElement, css, html, nothing, render, type PropertyValues } from 'lit';
import { PLAIN_CLOSED_KEY } from '../state/local-keys.js';
import { memberName, rosterName } from '../state/member-name.js';
import { chatNameOf, personName } from '../state/person-name.js';
import { customElement, property, query, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { repeat } from 'lit/directives/repeat.js';
import type { ChatEntry, Message, Transfer } from '../protocol/model.js';
import { isMailNotice, isNotice, isService, isTooLarge, messageAttachments, messageBody, messageCall, omemoSession, quoteParts } from '../protocol/model.js';
import { deletableLocally } from './local-delete.js';
import { carriesEncryptedFile, forwardPreview, forwardedFrom } from '../state/forward.js';
import { forwardRooms } from '../state/forward-names.js';
import { authorOf, authors, knownName, rowAuthor } from '../state/authors.js';
import { rowTransfers } from '../state/attachments.js';
import { type Call, callOver } from '../state/calls.js';
import { certificates } from '../state/certificates.js';
import { chatSearch } from '../state/chat-search.js';
import { chatScreen, mediaOver } from '../state/chat-screen.js';
import { drafts, dropEdit, holdsJpeg, holdsPicture, label, takeJpegs, type Draft, type LongWay } from '../state/drafts.js';
import { blocking } from '../state/blocking.js';
import { learnLimit, learnedLimit, limitFromError, longThreshold, partLimit, splitMessage, textFile, textFileCaption } from '../state/long-message.js';
import { askLongWay } from './long-message.js';
import { droppedFiles, onShellDrop, raiseForDrop, readDropped, shellDrops, type ShellDrop } from '../state/file-drop.js';
import { dropHolds } from '../state/drop-holds.js';
import { historyErrorText, TRIM_AT, type HistoryState } from '../state/history.js';
import { notOmemo, omemoChats } from '../state/omemo-chat.js';
import { deviceNames, keyName } from '../state/device-names.js';
import { gatewayCardText, gatewayChats, encryptionGateway, gatewayFor, gatewayName, matrixExplanation, matrixLine, matrixRoomLine } from '../state/gateway-chat.js';
import { matrixChats, matrixRowTrust } from '../state/matrix.js';
import { notHere, reason } from '../state/reason.js';
import { keyOwners, omemoDevices, settable } from '../state/omemo.js';
import { keyList, sealedBy, sealedKeys, type KeyList } from '../state/key-list.js';
import { mailChats } from '../state/chatmail.js';
import { openPgp } from '../state/openpgp.js';
import { changedOnly, chatTrust, matrixShieldFill, matrixShieldLabel, matrixShieldTrust, outgoingTrust, senderDevice, shield, shieldFill, shieldLabel, shieldStyles } from './shield.js';
import type { OmemoDevice } from '../state/omemo.js';
import { ownVerify } from '../state/own-verify.js';
import { fingerprintGroups } from './fingerprint.js';
import { pins } from '../state/pins.js';
import { sharedPins } from '../state/shared-pins.js';
import { hasPins } from './pin-entries.js';
import { readers } from '../state/readers.js';
import { privacyChoices } from '../state/privacy-choices.js';
import { openReaders, readersOfRow, seenFaces, viewsHead, viewsLater, type SeenFace } from './room-views.js';
import { readEyes } from '../state/read-eyes.js';
import { ephemeral } from '../state/ephemeral.js';
import { ephemeralMark } from './ephemeral-actions.js';
import './pinned-bar.js';
import { clearFiles } from '../state/clear-files.js';
import { ownChanges } from '../state/own-changes.js';
import { isClearRoom, omemoRooms, roomHeldLine, roomOmemoImpossible, roomSwitchable, unreachableReason } from '../state/omemo-room.js';
import { roomsAway, roomWaitLine } from '../state/room-away.js';
import { muxVoice } from '../state/mux-voice.js';
import { mux } from '../state/mux.js';
import { askLobbyChoice, lobbyChoice } from '../state/lobby-choice.js';
import { roomModeGate } from './room-mode.js';
import { channelName, channelOfRow, isClearChannel, isLobby, isVoiceChat } from '../protocol/mux.js';
import { gridKey, groupCallGrid } from '../state/group-call-grid.js';
import { canEnable, openEncryptionInfo } from './encryption-info.js';
import { pickedFiles, selectable, selection } from '../state/selection.js';
import { keyboardPops } from './soft-keyboard.js';
import { touchWords } from './pointer-words.js';
import type { ChatRef, Store } from '../state/store.js';
import { steadily } from '../state/batch.js';
import { accountColor, accountLabel } from '../state/account-color.js';
import { threads, type ThreadSummary } from '../state/threads.js';
import { onWallpaperChange } from '../state/wallpaper.js';
import { chatStyles, deviceStyle, type ResolvedStyle } from '../state/chat-style.js';
import { profileStyles } from '../state/profile-styles.js';
import { accentTokens } from '../state/accent.js';
import { currentTheme } from '../state/theme.js';
import { TILE, patternTile, tileNow, tileScale } from '../state/wallpaper-tile.js';
import { peerPresence, showText, type PeerPresenceState } from '../state/peer-presence.js';
import { chatActions, dotTone, joinFailure, roomGate, roomOf } from '../state/chat-actions.js';
import { captchas } from '../state/captcha.js';
import { destroyedRooms } from '../state/destroyed-rooms.js';
import { roomRefusals } from '../state/room-refusals.js';
import { roomRemovals } from '../state/room-removals.js';
import { infoActor, membershipName, serviceActor } from './rows/service-row.js';
import { heardIdle, ownServerLine, personLine, type PersonLine } from '../state/idle.js';
import { deviceRow, deviceRowStyles } from './device-rows.js';
import { isSelfChat, onSavedMessages, selfMark, selfTitle } from '../state/self-chat.js';
import { ownPresence } from '../state/own-presence.js';
import { isPm, pmNick, pmRoom, pmRoomName } from '../state/muc-pm.js';
import { callReach, offlineCallTitle } from '../state/call-reach.js';
import { pictureEdit } from '../state/picture-edit.js';
import { standsFor, type LocalShot, type PendingUpload } from '../state/uploads.js';
import type { StageView } from '../state/staging.js';
import { transferOf, type DirectTransfer } from '../state/direct-transfers.js';
import {
    reactionBar,
    canDelete,
    canEdit,
    canResendPlain,
    confirmResendPlain,
    offersRetry,
    isForcedChannel,
    canRetry,
    uploadGone,
    chooseDelete,
    newestOwnEditable,
    openOrSave,
    replyStep,
    react,
    retry,
    viewXml,
} from './chat-actions.js';
import { veiled } from './hide-sender.js';
import { fromHidden, hiddenSenders } from '../state/hidden-senders.js';
import { saveAttachment } from './file-actions.js';
import { presenceTones, presenceWords } from './chat-row-styles.js';
import type { AimComposer, ComposerBanner, NoteDetail, SendMenuDetail } from './composer.js';
import { asDate, dayLabel, shortJid } from './format.js';
import { nickOf } from './tint.js';
import { t, tc, tn } from '../i18n/index.js';
import { below, menuItems, type MenuScope } from './menus.js';
import { feedContext, messageRow, openPerson } from './message-feed.js';
import { paneHeaderStyles, sharedStyles } from './shared-styles.js';
import { chatSide } from './chat-side.js';
import { icon } from './icon.js';
import type { MenuItem, MenuSpec } from '../state/ui.js';
import { canRecord, canRecordVideo } from '../state/voice-recorder.js';
import { callDevices } from '../state/call-devices.js';
import './avatar.js';
import './window-controls.js';
import './call-log-row.js';
import './unreadable-row.js';
import './omemo-session-row.js';
import './rows/call-invite-row.js';
import './rows/room-invite-row.js';
import { cardAction, type CardAction } from '../state/content.js';
import { openAttachMenu } from './attach-menu.js';
import './webapp-button.js';
import { WebAppsHost } from '../state/webapps.js';
import { gatewaySeen, lastActivity } from '../state/last-activity.js';
import { botCommands } from '../state/bot-commands.js';
import { isMuted } from '../state/mute.js';
import { countText } from './badge.js';
import { arrivalStamps, countsUnread, latestArrow, latestArrowStyles, newlyAnswered, revealIn, topRow } from './feed-follow.js';
import { opensApp, pressAction, quickPending, quickPressed, respondingRow } from '../state/quick-responses.js';
import { pressedLine, quickReplies } from '../state/quick-replies.js';
import './call-notice.js';
import './request-bar.js';
import './key-review-bar.js';
import './e2e-bar.js';
import './local-time-hint.js';
import { isMtproto, mtproto, mtprotoPeer, secretChatLabel } from '../state/mtproto.js';
import './chat-search-bar.js';
import './composer.js';
import { composerGate } from './composer-gates.js';
import './room-gate.js';
import './voice-request.js';
import './room-call-bar.js';
import { voiceRequests } from '../state/voice-requests.js';
import './message-row.js';
import { openMessageHistory, type OpenWho, type ThreadFooter } from './message-row.js';
import { DragSelect } from './drag-select.js';
import { threadComposer } from './thread-pane.js';
import { roomThreads, threadTitle } from '../state/room-threads.js';
import './room-threads.js';
import { modules } from '../build-config.js';
import { typing, typingText } from '../state/typing.js';
import { mentionAsks, mentionRooms, mentionSource, type MentionsDetail } from '../state/mentions.js';
import { typingDots, typingStyles } from './typing-dots.js';
import { MIN_CHAT_BESIDE_COLUMN, details } from '../state/details.js';
import { keepColumnWidth, keptColumnWidth } from '../state/sizes.js';
import './column-divider.js';
import type { AimColumnDivider } from './column-divider.js';
import { hereTip, membersTip, roomHeadcount, roomSubtitle } from '../state/room-headcount.js';
import { hasTextSelection } from './text-selection.js';
import { deepActiveElement, dialogLayout } from './sheet.js';
import { SwipeClose, inCloseEdge, ownHorizontalGesture, swipeMayStart } from './swipe-close.js';
import { ownScroll } from './touch-press.js';
import { linkPreviews, secretChat } from '../state/link-previews.js';
import { isGuestAccount } from '../state/guest-link.js';
import { accountOff, askOfflineSend, notConnectedTitle, sendHold } from '../state/offline-send.js';
import { askWithoutCloud, tookOut } from '../state/draft-files.js';
import { askPlainRoomFiles } from '../state/plain-room-files.js';
import type { AccountsState } from '../state/accounts.js';
import { ENTER_MODE, LINK_PREVIEWS, PROFILE_STYLES, SEND_OFFLINE, GIF_AUTOPLAY, STATUS_DOTS, doubleEnter, newlineEnter, showStatusDots } from '../state/preferences.js';
import { MEDIA_TAB_KEY, type AimMediaSheet, type MediaTab } from './media-sheet.js';
import { tapTray } from './file-tap.js';
import { NO_HINT, strangerHint } from '../state/stranger-name.js';
import { addressStyles, addressTag, strangerGlyph } from './address-tag.js';
import { isSecret, isVerified, lockLabel, personOf, secretDevice, secretName } from '../state/secret-chat.js';
import { kindLock, secretLockStyles } from './secret-lock.js';
import { padlockStarters } from './secret-chats.js';
import { secretChats } from '../state/otr.js';
import { secretStatusLine } from './secret-words.js';
import './secret-bar.js';
import { provideViewport, takeViewport, type Viewport } from '../state/chat-viewport.js';
import { isOwnServer, shownJid } from '../protocol/jid.js';
import { localJson, localSet, localSetJson } from '../state/local.js';
import { megolmMarked } from './megolm-glyph.js';
import { followMenu } from './menu-follow.js';
import { megolmMode, rowAtGateway } from '../protocol/megolm.js';
import { buildProtocols, goneLine, shutWords } from '../state/build-protocols.js';

/**
 * One conversation: a header, the messages, the composer -- `ChatPage.qml`.
 *
 * Given the store, it is the whole chat page: the history window pages both
 * ways as the reader scrolls (`state/history.ts`), with a pill over the oldest
 * edge and a way back to the newest; each chat keeps its draft, reply, edit
 * and tray (`state/drafts.ts`); a bubble's menu is assembled from
 * `contribute('message', ...)`; and the chat is marked read while it is being
 * read. Without one it draws what it is handed and reports what is typed,
 * which is all a view test of the rows needs.
 *
 * Scroll behaviour is the part worth care. The reader is *following* while
 * the newest row is on screen (at the bottom, and the window holds the tail)
 * or while they are typing an answer, scrolled up or not. A message arriving
 * while they follow glides the feed to it; one arriving while they read
 * history leaves the viewport alone and counts itself on the badge of the
 * arrow button (`unseen`: incoming rows only -- an edit, a reaction, a
 * receipt or our own message is not news), which clears once the newest row
 * is reached again, by scrolling or by the button, and on a chat change. Our
 * own message sent from this device goes to the bottom whatever the reader
 * was doing (`#sentFromHere`). The "following" check has to happen *before*
 * the DOM updates, which is what `willUpdate` is for. Anything else -- a page
 * of older rows landing above, a newer page below, a jump to a reply --
 * keeps the row at the top of the viewport where it was, and counts nothing.
 */
// The chats whose "not encrypted" card was closed on this device, as
// `acc jid`, are kept here only, under PLAIN_CLOSED_KEY (local-keys.ts).
/** Our own row's shield names the undecided devices it went to while there are this many or fewer; past that it counts them. */
const NAMED_WEAK = 3;

/** An open thread's width as dragged, kept by this key with the right column's (state/sizes.ts). */
const THREAD_COLUMN = 'thread';
/** The narrowest a dragged thread goes. */
const THREAD_MIN = 320;

/** What an older build stored as sealed and this one no longer reads: MLS, and Delta Chat's OpenPGP (parked for 1.5). */
const OLDER_SEALS: ReadonlySet<string> = new Set(['mls', 'openpgp', 'ox', 'pgp']);

/**
 * A row that came encrypted (OMEMO, Matrix, an older build's OLDER_SEALS),
 * or one encrypted in a way this device cannot open (`unreadable:<ns>`):
 * never drawn as sent in the clear in an encrypted chat (message-row.ts
 * `exposed`).
 */
function sealedRow(m: Message): boolean {
    // Waiting in a room that has not said yet how it is written in (libtacky 1.5): neither sealed nor in the clear.
    if (m.encryption === 'unknown') return true;
    return m.encryption === 'omemo' || m.encryption === 'matrix' || OLDER_SEALS.has(m.encryption ?? '') || (m.encryption ?? '').startsWith('unreadable:');
}
/** A row whose sender's key is in a trust list of ours: OMEMO's, or an OpenPGP one's. */
function keyed(m: Message): boolean {
    return m.encryption === 'omemo' || m.encryption === 'openpgp';
}

/** How close together the same membership change of several people is one line, microseconds. */
const MEMBERSHIP_GROUP_US = 10 * 60 * 1_000_000;

function plainClosed(): string[] {
    const v = localJson(PLAIN_CLOSED_KEY);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export function plainCardClosed(acc: string, jid: string): boolean {
    return plainClosed().includes(`${acc} ${jid}`);
}

export function closePlainCard(acc: string, jid: string): void {
    const all = plainClosed();
    if (all.includes(`${acc} ${jid}`)) return;
    localSetJson(PLAIN_CLOSED_KEY, [...all, `${acc} ${jid}`]);
}

/** The message a chat's draft answers, its bar gone: a note is the answer now, and the next words are not. */
function takeReply(store: Store, c: ChatRef): MsgKey {
    const key = drafts(store).get(c.acc, c.jid).reply?.key ?? '';
    drafts(store).cancelReply(c.acc, c.jid);
    return key;
}

/** A row brought into the feed's view, and nothing else moved (feed-follow.ts, shared with the thread pane). */
export { revealIn };

/** A padlock's name for a screen reader: its state; what the presses do stays in the tooltip, read after it. */
const spoken = (title: string): string => title.split('; ', 1)[0]!;

/** One of the picked messages' actions: the selection bar's button, and an item of its menu. */
type SelectionAction = { id: string; label: string; icon: Parameters<typeof icon>[0]; run: () => void };

@customElement('aim-chat-view')
export class AimChatView extends LitElement {
    /*
     * Paint, and why the feed is laid out the way it is (0.16, the Tauri
     * shell's "scroll is VERY slow").
     *
     * WebKitGTK scrolled this page by repainting it: the feed was a plain
     * overflow box, so every wheel notch re-rasterised the rows in software,
     * and everything under and around them came along -- the wallpaper,
     * which was a full-pane pseudo element masked by a tiled picture (a mask
     * means an intermediate buffer the size of the pane, filled again per
     * paint; it is a ready-tinted tile now, state/wallpaper-tile.ts), and a
     * blurred box-shadow on every bubble and day pill (a blur
     * is the dearest thing a 2D painter does, and a page holds fifty of
     * them). Each row also carried a transform with a transition, which
     * made every row a stacking context that was checked for animation on
     * each frame.
     *
     * So: the scroller is promoted to its own compositing layer
     * (`will-change: transform`), which makes a scroll a layer offset in
     * the compositor rather than a repaint; the wallpaper is a layer of its
     * own, rasterised once and never again while it is still; the bubbles
     * carry a blur-free one-pixel shadow (message-row.ts), which reads the
     * same at arm's length and costs a fill; and the row transform exists
     * only while a finger is on it (message-row.ts). Each row is
     * `contain: layout style`, so a picture arriving in one does not lay
     * out the others. The scroll handler is passive and coalesced to one
     * run per frame (`#scrollListener`).
     */
    static override styles = [
        sharedStyles,
        paneHeaderStyles,
        latestArrowStyles,
        deviceRowStyles,
        // The chat side's colours (Day: ocean's; views/chat-side.ts).
        chatSide(),
        typingStyles,
        secretLockStyles,
        presenceTones,
        shieldStyles,
        addressStyles,
        css`
            /* An open thread's edge to drag, over its hairline: on a wide
               screen only, where the thread is beside the timeline. No
               width of its own in the row: it lies over the pane's edge. */
            .thread-edge {
                display: none;
            }

            @media (min-width: 960px) {
                .thread-edge {
                    display: block;
                    position: relative;
                    flex: 0 0 0;
                    width: 0;
                    z-index: 21;
                }

                .thread-edge > aim-column-divider {
                    position: absolute;
                    inset-block: 0;
                    left: 0;
                    margin: 0;
                    transform: translateX(-50%);
                }
            }

            :host {
                /* An open thread's width on a wide screen (thread-pane.ts reads
                   it too): a share of the chat's own room under its header,
                   the timeline and the thread, so 100 % is that row's. */
                --thread-width: min(440px, 55%);
                position: relative;
                display: flex;
                flex-direction: row;
                flex: 1;
                min-width: 0;
                min-height: 0;
                /* The wallpaper sits under the content at z-index -1, which
                   needs this element to be its stacking context. */
                isolation: isolate;
            }

            /* The chat's own column: its header over the timeline and, on a
               wide screen, the open thread beside it (the owner, 2026-12-03:
               the thread belongs to the chat window, under its header; a
               page or a room's members are a full-height column of their
               own at the window's right, after this one). */
            .chat-col {
                /* What a thread over the chat on a narrower screen covers. */
                position: relative;
                display: flex;
                flex-direction: column;
                flex: 1;
                min-width: 0;
                min-height: 0;
            }

            /* The one composer under the timeline and the thread (#sharedComposer). */
            .shared-composer {
                flex: 0 0 auto;
                display: flex;
                flex-direction: column;
                min-width: 0;
                background: var(--surface);
            }

            /* The chip and the field one bar: the line over the bar, none between them. */
            .shared-composer:has(.thread-target) {
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .thread-target + aim-composer {
                border-top: 0;
            }

            :host([in-call]) .shared-composer {
                display: none;
            }

            /* "In thread: AUTHOR: WORDS" over the field, in the accent, its cross giving the field to the chat. */
            .thread-target {
                display: flex;
                align-items: center;
                gap: 8px;
                margin: 6px var(--gutter) 0;
                padding: 4px 4px 4px 10px;
                border-radius: var(--radius-control);
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent);
                font-size: var(--font-size-small);
            }

            /* Offered, not the target: dimmed, a press makes it the target. */
            .thread-target.offered {
                width: calc(100% - 2 * var(--gutter));
                box-sizing: border-box;
                padding-block: 8px;
                text-align: left;
                opacity: 0.6;
                cursor: pointer;
            }

            .thread-target.offered:hover,
            .thread-target.offered:focus-visible {
                opacity: 0.85;
            }

            .thread-target .mark {
                display: inline-flex;
                flex: none;
            }

            .thread-target .what {
                flex: 1;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .thread-target .label {
                font-weight: 600;
            }

            .thread-target .drop {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                flex: none;
                width: 28px;
                height: 28px;
                border-radius: 50%;
                color: inherit;
            }

            .thread-target .drop:hover,
            .thread-target .drop:focus-visible {
                background: color-mix(in srgb, var(--accent) 20%, transparent);
            }

            /* The line under the header bar
               (the user, 2026-10-05: "should be under header bar, not the
               above inputbar"). */
            .plain-notice {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 4px 8px;
                padding: 4px var(--gutter);
                font-size: var(--font-size-small);
                color: var(--text-dim);
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .plain-notice svg {
                flex: none;
            }

            .plain-notice .link {
                padding: 0;
                color: var(--accent);
                text-decoration: underline;
                font-size: inherit;
            }

            /* A room send that failed closed: who it could not be encrypted to. */
            .plain-notice.unreachable {
                color: var(--text-primary);
            }


            /* Its words and its button share the line on a phone too, the words wrapping beside the padlock. */
            .plain-notice.held span {
                flex: 1 1 12em;
            }

            .plain-notice.unreachable span {
                min-width: 0;
                overflow-wrap: anywhere;
            }

            /* "Messages in this chat are not end-to-end encrypted" as the keys-to-review
               card is: floating over the top of the
               feed in the system lines' pill, so it moves nothing, with a
               close that this device remembers for the chat. */
            .plain-card {
                max-width: 100%;
                min-width: 0;
            }

            /* What floats over the top of the feed, one under another: the cards, then the history's pill. */
            .tops {
                position: absolute;
                top: 8px;
                left: var(--gutter);
                right: var(--gutter);
                z-index: 4;
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 8px;
                pointer-events: none;
            }

            .plain-card .bar {
                pointer-events: auto;
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
                max-width: 100%;
                padding: 3px 4px 3px 10px;
                border-radius: var(--radius-control);
                font-size: var(--font-size-small);
                color: var(--text-primary);
                background: var(--surface);
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
            }

            .plain-card .bar > svg {
                flex: none;
                color: var(--warning);
            }

            /* Whole, on a second line where a phone has no room: cut short it lost the "not". */
            .plain-card .text {
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .plain-card .close {
                flex: none;
                display: inline-grid;
                place-items: center;
                width: 24px;
                height: 24px;
                padding: 0;
                border-radius: calc(var(--radius-control) - 2px);
                color: var(--text-dim);
            }

            .plain-card .close:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            /* The Megolm offer's one action, in words, as the keys-to-review card's. */
            .plain-card .go {
                flex: none;
                padding: 2px 8px;
                border-radius: calc(var(--radius-control) - 2px);
                font-weight: 600;
                color: var(--accent);
                background: color-mix(in srgb, var(--accent) 12%, transparent);
            }

            .plain-card.offer .bar > svg {
                color: var(--text-dim);
            }

            /*
             * The wallpaper (state/wallpaper.ts), under everything and out of
             * the way of the pointer. Plain is the palette's gradient. The
             * pattern is the drawing tiled in the palette's ink at a low
             * opacity over its fill, both baked into one opaque tile per
             * palette (state/wallpaper-tile.ts), so the one drawing is every
             * palette's own wallpaper and a repaint is a blit -- a mask over
             * an ink fill, as it was, was rendered again on every repaint of
             * the chat column in WebKitGTK's non-accelerated path. The fill
             * alone shows until the tile is drawn. The gradient is the plain
             * kind's only, not the host's: under a pattern or a picture it
             * was a second full-pane paint nobody saw. A picture fills and
             * is cropped, as the Qt client's PreserveAspectCrop does.
             */
            .wallpaper {
                position: absolute;
                inset: 0;
                z-index: -1;
                pointer-events: none;
                /* Its own layer: rasterised once, not on every scroll step. */
                will-change: transform;
                contain: strict;
            }
            .wallpaper[data-kind='plain'] {
                background: linear-gradient(var(--background), var(--background2));
            }
            .wallpaper[data-kind='pattern'] {
                background-color: var(--wallpaper-fill);
                background-size: ${TILE}px ${TILE}px;
                background-repeat: repeat;
            }
            .wallpaper[data-kind='image'] {
                background-position: center;
                background-size: cover;
                background-repeat: no-repeat;
            }
            /* No wallpaper: the chat side's ground. */
            .wallpaper[data-kind='none'] {
                background: var(--background);
            }
            /* A chat's own dim (state/chat-style.ts) over its wallpaper. */
            .wallpaper-dim {
                position: absolute;
                inset: 0;
                z-index: -1;
                pointer-events: none;
                background: #000000;
            }

            /* A drop anywhere on the page is an attachment, so the whole of it says so. */
            :host([dragging]) {
                outline: 2px dashed var(--accent);
                outline-offset: -4px;
            }

            /* Back to the list: only where the list is not beside the chat
               (one pane below 720px, app-shell.ts), so a phone has a way out
               of a chat besides the system's back gesture. */
            .back {
                display: none;
                margin-left: -6px;
            }

            @media (max-width: 720px) {
                .back {
                    display: grid;
                }

                /* The window's top left at phone width: room for macOS's
                   traffic lights under the overlay title bar (window-frame.ts). */
                header {
                    padding-left: max(var(--gutter), var(--traffic-lights, 0px));
                }

                /* The swipe to the left that closes the chat (swipe-close.ts):
                   the sideways drag is the page's here, the feed scrolls
                   up and down as ever. */
                header,
                .feed {
                    touch-action: pan-y;
                }
            }

            /* The window buttons at the start (window-controls.ts) are the
               list's header's while the list is beside the chat. */
            @media (min-width: 721px) {
                aim-window-controls[side='start'] {
                    display: none;
                }
            }

            /* No chat open, with the app's own title bar or macOS's overlay
               (forge #27): a bar of the header's height for the window
               buttons and to drag by. */
            header.bare-bar {
                display: var(--csd-bar, none);
                justify-content: flex-end;
                background: none;
                border-bottom: 0;
                position: relative;
            }

            /* The padlock among the tools: open is the setting that gives
               something up, so it wears the warning, hovered or not. */
            .tool.lock--off,
            .tool.lock--off:hover {
                color: var(--warning);
            }

            /* A contact who appears offline: the call button dimmer than a
               live tool, yet still pressed, the call placed after a confirm
               (store.startCall); at .72 the dim glyph keeps 3:1 on the header
               in Day and Night (WCAG 1.4.11, RV18 M4). Hovered, it lights. */
            .tool.call--away {
                opacity: 0.72;
            }

            .tool.call--away:hover,
            .tool.call--away:focus-visible {
                opacity: 1;
            }

            /* Nothing can ring them: drawn as a disabled tool, still focusable for its reason. */
            .tool.call[aria-disabled='true'] {
                opacity: 0.4;
                cursor: default;
            }

            .tool.call[aria-disabled='true']:hover {
                background: none;
            }

            /* People, while the room's people are up beside the chat. */
            .tool.people[aria-pressed='true'] {
                color: var(--accent);
            }

            /* A voice channel's chat while we are in its call: the voice glyph lit, as the live channel's. */
            .tool.voice-join--here {
                color: var(--positive);
            }

            /* The count beside the icon, in its colour, the pane up or away. */
            .tool.people--count {
                display: inline-flex;
                gap: 3px;
                width: auto;
                padding: 0 6px;
            }

            .people-count {
                font-size: 13px;
                font-variant-numeric: tabular-nums;
                line-height: 1;
            }

            /* The shield's marks are cut out of it in the bar's colour. */
            header {
                --shield-cut: var(--surface);
            }

            /* A Matrix chat's padlock is its shield (shield.ts): the trust in its colour. */
            .matrix-shield {
                display: inline-flex;
            }

            /* The name and the picture are one button: the contact's, or the
               room's, info, and it takes the whole bar up to the tools, with
               the app's own title bar too (the user, 2026-10-12: "let to open
               contact info not only with clicking on exact chat name but in
               whole header.. but we need to leave few pixels for movement of
               window"). A press on it that moves drags the window, as the bar
               around it does; one that does not opens the info
               (window-drag.ts, forge #27: "the large empty part of the chat
               header, next to the contact name, doesn't drag at all"). */
            .who-button {
                flex: 1;
                min-width: 0;
                display: flex;
                align-items: center;
                gap: 10px;
                /* A pixel over and under the 44px picture (--head-face) in the
                   bar's 4px: a strip of the bar stays above and below it, to
                   drag the window by. */
                padding: 1px 6px;
                margin: -1px -6px;
                border-radius: var(--radius-control);
                text-align: left;
                cursor: pointer;
            }

            /* No colour on a hover: the pointer and the devices popover say it
               is a button. The keyboard's focus keeps its mark. */
            .who-button:focus-visible {
                background: var(--menu-hover);
            }

            /* A guest's channel: the name only, nothing to open. */
            .who-button:disabled {
                cursor: default;
                opacity: 1;
                color: inherit;
            }

            .who {
                flex: 1;
                min-width: 0;
                display: block;
            }

            /* A phone under a large interface scale (state/scale.ts: 360px
               at 150 % is a 240px page): the tools took the whole bar and
               the name and its line under it were drawn 0px wide (the UI
               audit of 2026-10-27, C1). The header is measured in its own
               pixels, the zoom's, inside its padding: narrow (a 360px phone
               at 125 %), Search leaves the bar for the
               details menu, where "Search this chat" is too (Ctrl+F as
               ever), and the gaps close up; narrower still (at 150 %), the
               picture goes, so the name keeps the room it needs. */
            header:not(.bare-bar) {
                container: chat-header / inline-size;
            }

            @container chat-header (max-width: 300px) {
                .tools .tool.search {
                    display: none;
                }

                .who-button {
                    gap: 6px;
                }

                .tools {
                    gap: 0;
                }
            }

            /* The same with the window's own buttons in the bar: they take 110px of it. */
            @container chat-header (max-width: 410px) {
                header:has(aim-window-controls:not([hidden])) .tools .tool.search {
                    display: none;
                }

                header:has(aim-window-controls:not([hidden])) .tools {
                    gap: 0;
                }
            }

            @container chat-header (max-width: 340px) {
                header:has(aim-window-controls:not([hidden])) .who-button > aim-avatar {
                    display: none;
                }
            }

            @container chat-header (max-width: 230px) {
                .who-button > aim-avatar {
                    display: none;
                }
            }

            .title {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
            }

            /* The name, the picture and the status line in the one set both
               headers read (theme.css --head-*: the chat list's, our
               account's, is the same), 4px over and under the picture so the
               bar keeps --header-height. */
            header:not(.bare-bar) {
                padding-block: 4px;
            }

            .who-button > aim-avatar {
                --size: var(--head-face);
                flex: none;
            }

            .name {
                display: block;
                min-width: 0;
                font-family: var(--head-name-font);
                font-size: var(--head-name);
                line-height: 1.15;
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* The disappearing-messages timer under the name, as Signal
               writes it ("⏱ 1d"; the user, 2026-11-04), in the line's own
               dim colour, a dot before the status words (ephemeral-actions.ts). */
            .ephemeral-mark {
                flex: none;
                display: inline-flex;
                align-items: center;
                gap: 3px;
                margin: 0 -3px;
                padding: 0 3px;
                border-radius: var(--radius-control);
                color: inherit;
                font-size: inherit;
                font-weight: 500;
                line-height: inherit;
                cursor: pointer;
            }

            .under .timer-sep {
                margin: 0 5px;
            }

            span.ephemeral-mark[role='img'] {
                cursor: default;
            }

            .ephemeral-mark:hover,
            .ephemeral-mark:focus-visible {
                background: var(--menu-hover);
            }

            /* The one box under the name that the typing line and the line
               it stands for take turns in (the user, 2026-10-29: "The typing
               notification is still sometime overlaps the status"). It stays
               while its content changes, one line high whichever is in it,
               and contains its paint: the engine repaints the whole of it on
               each turn and draws nothing of the outgoing line outside it. */
            .under {
                display: block;
                min-width: 0;
                font-size: var(--head-status);
                height: calc(var(--head-status) * var(--line-height, 1.45));
                overflow: hidden;
                contain: paint;
            }

            .subject {
                display: block;
                color: var(--text-dim);
                font-size: var(--head-status);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* A stranger's subtitle: the address, then the presence line. */
            .stranger-line {
                display: flex;
                align-items: baseline;
                gap: 4px;
                min-width: 0;
            }

            /* A long address gives way first, down to its floor (its tail
               and a few letters of its head, address-tag.ts), and only then
               the presence after it: the other way round, "Not available"
               was drawn 0px wide beside a long address at a phone's width
               (the UI audit of 2026-10-27, C3). The floor is never wider
               than the line, so the domain's end it keeps is never cut off
               by the line itself (RVK-2). */
            .stranger-line .addr--lead {
                flex: 0 1000 auto;
                min-width: min(max(var(--addr-min, 0px), var(--addr-px, 0px)), 100%);
                overflow: hidden;
            }

            .stranger-line > .rest {
                flex: 0 1 auto;
                min-width: 0;
                display: flex;
                align-items: baseline;
                gap: 4px;
                overflow: hidden;
            }

            .stranger-line .rest > .subject {
                min-width: 0;
            }

            /* A Telegram secret chat's subtitle: its lock before the words. */
            /* A block, for its ellipsis: a flex row cuts "not verified" off without a sign. */
            .secret-line {
                display: block;
            }

            .secret-line svg {
                margin-inline-end: 4px;
                vertical-align: -2px;
            }

            /* An OTR secret chat's line under the name, in the session's tone. */
            .secret-line--encrypted {
                color: var(--positive);
            }

            .secret-line--unverified {
                color: var(--lock-unverified);
            }

            .secret-line--finished {
                color: var(--negative);
            }

            .secret-line .device {
                color: var(--text-dim);
            }

            /* A private message's room, in its subtitle: the way to the room. */
            .room-link {
                color: var(--accent);
                cursor: pointer;
            }

            .room-link:hover,
            .room-link:focus-visible {
                text-decoration: underline;
            }

            /* A contact's presence line takes the dot's colour when online. */
            /* The presence dot, on the name line after the name, where the
               line under it says a status (state/idle.ts personLine; the
               user, 2026-10-31: "moved upstairs, to the nick line"). */
            .title > .dot {
                flex: none;
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: var(--text-dim);
            }

            /* The last known presence, the session not sure of it yet (state/last-presence.ts). */
            .title > .dot--stale,
            .presence--stale {
                opacity: 0.45;
            }

            /* The devices popover: under the name, on hover or focus of the
               header button, a plain tooltip (nothing in it is pressed).
               It comes after a tooltip's usual half second, not at once
               (the user, 2026-11-01: "make the popup not instant - add
               standard popup delay"), so a pointer crossing the header on
               its way elsewhere raises nothing; it goes at once. Hidden by
               visibility, not display, so it stays out of the button's
               name while away.
               The fade tore in WebKitGTK (the user, 2026-11-03: "something
               like tearing"): a box with a sheet's shadow fading inside the
               header was repainted in parts, frame by frame. Now only the
               opacity is animated, on a layer of its own (will-change and
               translateZ, so the compositor fades the box it painted once),
               visibility flips at the hover's start with no transition, its
               paint is contained, and it never takes the pointer (a tooltip:
               nothing in it is pressed, and an unseen box under the header
               does not keep the hover). */
            .who-button {
                position: relative;
            }

            .presence-pop {
                display: grid;
                gap: 6px;
                visibility: hidden;
                opacity: 0;
                pointer-events: none;
                will-change: opacity;
                transform: translateZ(0);
                contain: paint;
                position: absolute;
                top: calc(100% + 2px);
                left: 48px;
                z-index: 20;
                /* As wide as its rows want, not the header's name column:
                   a device's name and its time keep one line. */
                width: max-content;
                min-width: 220px;
                max-width: min(360px, calc(100vw - 68px));
                padding: 8px 10px;
                border-radius: var(--radius-card);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
                color: var(--text-primary);
                box-shadow: var(--shadow-sheet);
                text-align: left;
                font-weight: 400;
                font-size: var(--font-size-small);
            }

            /* One pane (app-shell.ts): under the picture, the width the
               window has. */
            @media (max-width: 720px) {
                .presence-pop {
                    left: 0;
                }
            }

            .who-button:hover .presence-pop,
            .who-button:focus-visible .presence-pop {
                visibility: visible;
                opacity: 1;
                transition: opacity 120ms ease 500ms;
            }

            /* Block boxes: an inline span cannot ellipsise (the smoke's rule). */
            .pop-jid {
                display: block;
                font-weight: 600;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .count {
                flex: 1;
                min-width: 0;
                font-weight: 600;
            }

            /*
             * The picked messages' header (#selectionHeader): Forward n,
             * Copy n and Delete n as buttons with their words and how many
             * they take, Forward in the accent; Cancel at the end, in words.
             */
            /* .tool's size and look given up: a button with words, not a glyph's square. */
            .tool.pick-main,
            .tool.pick-cancel {
                width: auto;
                min-width: 0;
            }

            .pick-main {
                flex: 0 1 auto;
                min-width: 0;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                height: 34px;
                padding: 0 14px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
                font-weight: 600;
                cursor: pointer;
                white-space: nowrap;
            }

            .pick-main.primary {
                border-color: transparent;
                background: var(--accent-fill, var(--accent));
                color: var(--text-on-accent);
            }

            .pick-main:hover {
                filter: brightness(1.1);
            }

            /* Forward keeps its accent under the pointer, over .tool's hover ground. */
            .tool.pick-main.primary:hover:not(:disabled) {
                background: var(--accent-fill, var(--accent));
                color: var(--text-on-accent);
            }

            .pick-n {
                flex: none;
                font-weight: 400;
                opacity: 0.75;
            }

            /* A long word ("Delete locally" in Russian) gives way before the bar spills. */
            .pick-word {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* Its glyph only where the header is tight (below). */
            .pick-glyph {
                display: none;
            }

            .tool.pick-main:disabled {
                opacity: 0.45;
                filter: none;
                cursor: default;
            }

            /* A tight header: the glyphs with their counts, every button kept. */
            @container chat-header (max-width: 520px) {
                .pick-main {
                    gap: 4px;
                    padding: 0 10px;
                }

                .pick-word {
                    display: none;
                }

                .pick-glyph {
                    display: inline-flex;
                }
            }

            .pick-gap {
                flex: 1;
                min-width: 8px;
            }

            .pick-cancel {
                flex: none;
                height: 34px;
                padding: 0 10px;
                border: 0;
                border-radius: var(--radius-control);
                background: none;
                color: var(--accent);
                font: inherit;
                font-weight: 600;
                cursor: pointer;
            }

            .pick-cancel:hover {
                background: var(--menu-hover);
            }

            .feed {
                position: relative;
                flex: 1;
                min-height: 0;
                display: flex;
                flex-direction: column;
            }

            /* Rows being swept (drag-select.ts): no text is selected meanwhile. */
            :host([sweeping]) .scroll {
                -webkit-user-select: none;
                user-select: none;
                cursor: default;
            }

            .scroll {
                position: relative;
                flex: 1;
                overflow-y: auto;
                padding: 10px 0;
                min-height: 0;
                /* A compositing layer of its own: scrolling moves it, nothing is repainted. */
                will-change: transform;
                overscroll-behavior: contain;
                -webkit-overflow-scrolling: touch;
            }

            /* The "New messages" divider is drawn as the other system lines
               are: the day heading's pill, dim words, no rule or accent. */
            .daybreak,
            .newmark {
                display: flex;
                justify-content: center;
                margin: 10px 0 6px;
            }

            .daybreak span,
            .newmark span {
                padding: 2px 10px;
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-dim);
                font-size: var(--font-size-system);
                /* No blur: see the paint note above the styles. */
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
            }

            /* Below the header: the chat, and beside it the right column the
               shell puts in (slot "column": the open chat's details, a room's
               people, another companion), so the header and the window's
               buttons keep the whole width and the column takes the chat's
               room down to the window's bottom (the user, 2026-11-12). */
            .below {
                display: flex;
                flex: 1;
                min-width: 0;
                min-height: 0;
            }

            .main {
                display: flex;
                flex-direction: column;
                flex: 1;
                min-width: 0;
                min-height: 0;
            }

            /* A room read as its threads (room-threads.ts): its list beside
               the feed, as a MUX room's channels are; on a phone in the
               feed's place until a thread is opened, then a bar to go back. */
            .room-threads {
                flex: 0 0 280px;
                min-width: 0;
                border-inline-end: var(--hairline-width) solid var(--hairline);
            }

            @media (max-width: 960px) {
                .room-threads {
                    flex-basis: 232px;
                }
            }

            :host([threads-list]) .room-threads {
                flex: 1 1 auto;
                border: 0;
            }

            :host([threads-list]) .main {
                display: none;
            }

            .thread-bar {
                display: flex;
                align-items: center;
                gap: 6px;
                flex: 0 0 auto;
                padding: 2px var(--gutter) 2px 4px;
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .thread-name {
                flex: 1;
                min-width: 0;
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* A voice channel's call in place of the chat (state/voice-place.ts): the shell's
               <aim-voice-place> over the timeline, as a strip, or alone where the timeline and
               the composer were (in-call). */
            :host([in-call]) .main > :not(slot[name='top']) {
                display: none !important;
            }

            :host([in-call]) ::slotted([slot='top']) {
                flex: 1 1 auto;
                min-height: 0;
            }

            /* The search under the picked messages' header (#searchRow). */
            .search-row {
                display: flex;
                align-items: center;
                padding: 4px var(--gutter);
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            /* The picked messages' bar at a phone's bottom (#pickBar),
               in the input bar's place. */
            .pick-bar {
                display: flex;
                align-items: center;
                gap: 2px;
                padding: 6px var(--gutter);
                min-height: var(--header-height);
                background: var(--surface);
                border-top: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            .pick-bar ~ * {
                display: none !important;
            }

            /*
             * The phone's panel (#actionsPanel): no strip -- the bar is no
             * height, its row floats over the feed's foot. Delete | gap |
             * the count | Copy, centred in its gap | Forward: the count kept
             * in the middle.
             */
            .pick-bar.pick-panel {
                position: relative;
                display: block;
                min-height: 0;
                height: 0;
                padding: 0;
                border: 0;
                background: none;
                overflow: visible;
            }

            .pick-float {
                position: absolute;
                left: 16px;
                right: 16px;
                bottom: 16px;
                display: grid;
                grid-template-columns: auto 1fr auto 1fr auto;
                align-items: center;
                gap: 10px;
                pointer-events: none;
            }

            .pick-float > :not(.pick-spacer) {
                pointer-events: auto;
                box-shadow: var(--shadow-raised, 0 2px 8px rgb(0 0 0 / 0.3));
                background: color-mix(in srgb, var(--surface) 85%, transparent);
                backdrop-filter: blur(8px);
            }

            /* The floating row's buttons and count 48 high, for a thumb. */
            .pick-float .tool.pick-round {
                width: 48px;
                height: 48px;
            }

            .pick-float .tool.pick-round svg {
                width: 26px;
                height: 26px;
            }

            .pick-float .pick-pill {
                height: 48px;
                line-height: 46px;
                padding: 0 12px;
                border-radius: 24px;
                font-size: 16px;
            }

            .pick-float .pick-copy {
                justify-self: center;
            }

            /* The feed's last row scrolls clear of the floating row; the jump buttons stand over it. */
            :has(~ .pick-panel) .rows {
                padding-bottom: 80px;
            }

            :has(~ .pick-panel) .latest {
                bottom: 76px;
            }

            /* The "@" over the arrow there too, not on it. */
            :has(~ .pick-panel) .latest.mentions.raised {
                bottom: 130px;
            }

            .tool.pick-round {
                width: 40px;
                height: 40px;
                border-radius: 50%;
                background: var(--field);
                border: var(--hairline-width) solid var(--hairline);
                color: var(--text-primary);
            }

            .tool.pick-round.pick-delete:not(:disabled) {
                color: var(--negative);
            }

            .tool.pick-round.pick-forward:not(:disabled) {
                color: var(--accent);
            }

            .tool.pick-round:disabled {
                opacity: 0.3;
            }

            .pick-pill {
                flex: 0 1 auto;
                min-width: 0;
                height: 40px;
                display: inline-block;
                line-height: 38px;
                padding: 0 20px;
                border-radius: 20px;
                background: var(--field);
                border: var(--hairline-width) solid var(--hairline);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* Done, in words and the accent, the picks' way out on a phone; its words at the header's edge. */
            .pick-done {
                height: 34px;
                margin-right: -12px;
                padding: 0 12px;
                border: 0;
                border-radius: var(--radius-control);
                background: none;
                color: var(--accent);
                font: inherit;
                font-weight: 600;
                cursor: pointer;
            }

            .pick-done:hover {
                background: var(--menu-hover);
            }

            /* A companion drawn over the window from the column's place
               (attached-columns.ts): this view's stacking context holds its
               sheet, so the view comes up with it. */
            :host([raised]) {
                z-index: var(--z-sheet);
            }

            /* An empty feed's rows: the feed's height, so its pill is in the middle (not under the cards over the top). */
            .rows:has(> .blank) {
                display: flex;
                flex-direction: column;
                min-height: 100%;
            }

            .blank {
                display: grid;
                place-items: center;
                flex: 1;
                color: var(--text-dim);
                padding: var(--gutter);
                text-align: center;
            }
            /* On a surface pill, as the day breaks are: readable over any wallpaper. */
            .blank p {
                margin: 0;
                padding: 6px 14px;
                border-radius: var(--radius-card);
                background: var(--surface);
            }

            /*
             * The day of the rows at the top while the feed scrolls, as
             * Telegram floats it: the day heading's
             * pill, faded in on a scroll and out once it stops, and not
             * drawn while a day heading is on screen near the top.
             */
            .floatday {
                position: absolute;
                top: 8px;
                left: 50%;
                z-index: 2;
                transform: translateX(-50%);
                padding: 2px 10px;
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-dim);
                font-size: var(--font-size-system);
                white-space: nowrap;
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
                pointer-events: none;
                opacity: 0;
                transition: opacity 0.2s;
            }

            .floatday.on {
                opacity: 1;
            }

            /*
             * The pill floats over the oldest edge rather than riding along
             * as the list's first row: content that came and went with the
             * request would move the very edge the paging measures against.
             */
            .older {
                pointer-events: auto;
                display: flex;
                align-items: center;
                gap: 6px;
                max-width: calc(100% - 48px);
                height: 26px;
                padding: 0 10px;
                border-radius: var(--radius-control);
                background: var(--surface);
                box-shadow: var(--shadow-raised);
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
            }

            .older.net {
                display: none;
            }

            @media (max-width: 720px) {
                .older.net {
                    display: flex;
                }
            }

            .older .why {
                display: block;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .older .retry {
                color: var(--accent);
                font-weight: 600;
                flex: 0 0 auto;
            }

            .spinner {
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

            /* The arrow's place, with no box of its own: the arrow is drawn into it on its own. */
            .latest-slot {
                display: contents;
            }

            /* The "@" of the unread mentions: over the arrow while the arrow is there. */
            .latest.mentions.raised {
                bottom: 68px;
            }
        `,
        // Last, over the subject's dim line.
        presenceWords,
    ];

    @property({ attribute: false }) chat: ChatEntry | null = null;
    /** The open contact's presence, for the header's second line and its popover (`peer-presence.ts`). */
    @state() private peer: PeerPresenceState | null = null;

    /** The account the chat belongs to. */
    @property({ type: String }) acc = '';

    @property({ attribute: false }) messages: Message[] = [];

    /** What has happened to each attachment, keyed by its url. */
    @property({ attribute: false }) transfers: Record<string, Transfer> = {};

    /** Files going up in this chat, drawn after the history they will join. */
    @property({ attribute: false }) uploads: PendingUpload[] = [];
    /** The tray's files going up ahead of Send, by tile (`AppState.staged`): the composer's rings. */
    @property({ attribute: false }) staged: Record<string, StageView> = {};
    /** Files of ours whose failed upload cannot be retried (`AppState.goneFiles`). */
    @property({ attribute: false }) goneFiles: Record<string, true> = {};
    /** Our own pictures sent by path, as drawn while they went up (`AppState.localShots`). */
    @property({ attribute: false }) localShots: Record<string, LocalShot> = {};

    /** Direct transfers (JINGLE-FT.md), keyed by the row's key (`transferOf`). */
    @property({ attribute: false }) direct: Record<string, DirectTransfer> = {};

    /**
     * The call with this chat's contact, if there is one: the header's call
     * buttons are disabled meanwhile. The call itself is drawn by its sheet
     * or the dock's strip (`call-dock.ts`), not here.
     */
    @property({ attribute: false }) call: Call | null = null;

    /** Whether a video call may be offered: only where the page owns the media. */
    @property({ type: Boolean }) videoCalls = false;

    /**
     * Why a call from this chat did not start (`noticeFor(state.callNotices,
     * ...)`); the store takes it down by itself.
     */
    @property({ type: String }) callNotice = '';

    /**
     * The right column's companion is drawn over the window from its place
     * in slot "column" (attached-columns.ts `companionOver`): the view comes
     * up to the sheets' level with it.
     */
    @property({ type: Boolean, reflect: true }) raised = false;

    /** The store, which makes this the full chat page; see the class comment. */
    @property({ attribute: false }) store: Store | null = null;

    @state() private hist: HistoryState | null = null;

    /** Bumped by any of the chat controllers, which are read in render. */
    @state() private rev = 0;

    /**
     * Whether the viewport shows the last row, for the arrow. Not a state of
     * the element: the arrow is drawn on its own (`#drawLatest`) when only
     * this moved, since it moves twice for every row that glides in (off the
     * bottom as the glide starts, back on as it ends) and a redraw of the
     * whole feed for each was most of a catch-up's cost in an open chat.
     */
    private atBottom = true;

    /**
     * Incoming rows that landed while the reader was not following, since
     * they left the newest row: the badge on the arrow. 0 draws none.
     */
    @state() private unseen = 0;

    /**
     * The stamps of the rows `unseen` counts, oldest first: each comes off
     * the badge as the reader scrolls it into view and it is read
     * (`#reading`), as Telegram's arrow counts down. Set together with
     * `unseen` (`#setUnseen`).
     */
    #unseenTs: number[] = [];

    /** The chat whose Media sheet is up over the field (`acc\njid`), '' for none. */
    @state() private mediaSheet = '';

    /**
     * One pane at a time (below 720px, app-shell.ts): with the search open,
     * the picked messages' bar goes to the bottom in the input bar's place
     * rather than over the search (`#header`, `#pickBar`).
     */
    @state() private narrow = false;

    #narrowQuery: MediaQueryList | null = null;

    #onNarrow = () => {
        this.narrow = !!this.#narrowQuery?.matches;
    };

    /**
     * Wide enough for the thread beside the timeline (thread-pane.ts's
     * 960px): one composer under both then, serving the thread or the chat
     * (`threads.target`).
     */
    @state() private wide = true;
    #wideQuery: MediaQueryList | null = null;
    #onWide = () => {
        this.wide = this.#wideQuery ? this.#wideQuery.matches : true;
    };

    /** A thread is open beside the timeline: the composer under both is shared. */
    #shared(): boolean {
        return !!(modules.threads && this.store && threads(this.store).pane && this.wide);
    }

    @query('.scroll') private scroller?: HTMLElement;

    /** The floating day pill, written to directly: a scroll frame re-renders nothing. */
    @query('.floatday') private floatDay?: HTMLElement;

    @query('aim-composer') private composer?: AimComposer;

    /** Whether the reader was following (see the class comment) when this update began. */
    #wasFollowing = true;

    /** Whether the window held the tail when the last update began, for `#countArrivals`. */
    #wasAtTail = true;

    /** The row at the top of the viewport before this update, and how far down it sat. */
    #anchor: { key: string; ts: number; offset: number } | null = null;

    /** The chat the last render drew, so a switch can jump rather than glide. */
    #drawnJid = '';

    /** How many rows the last render drew, and the newest of them. */
    #drawnRows = 0;
    #drawnNewest: MsgKey = '';

    /** A jump that landed (its row's key), waiting for its row to be laid out. */
    #jumpTo: MsgKey = '';
    /** The jump is Ctrl+Up's reply target: into view only as far as it takes. */
    #jumpNear = false;

    /** Back to the newest row once the fresh page lands. */
    #toBottom = false;

    /**
     * Where the reader was when the page reloaded under the phone's lock
     * (state/chat-viewport.ts), to be put back as this chat opens again:
     * the row, by key, at `offset` below the viewport's top. Found in the
     * newest page, or else asked of the archive by its stamp once
     * (`asked`), the window then the page around it. Until it is placed
     * the feed is not held to the bottom and nothing is read (`#reading`):
     * the newest rows on screen for a frame were taken as read.
     */
    #restore: (Viewport & { asked: boolean; since: number }) | null = null;

    /** Hands where the reader is to the lock's reload (state/device-lock.ts keepLockChat). */
    #offViewport: (() => void) | null = null;

    /**
     * A placement up in the feed held against the layout that comes after
     * it, as `#pinned` holds the bottom: the "New messages" divider a chat
     * opened at (`mark`), or the row the lock's reload put back, kept at
     * `offset` above the viewport's top (`scrollTop = offsetTop - offset`).
     * Without it, rows above that grow once placed -- a picture decoding, a
     * body decrypted, a preview, a nested element drawing late -- and the
     * scroller giving height to the bars and insets that come with the
     * opening move the feed under the reader, past the first unread. Held for `HOLD_MS` from the placement, and let go at
     * once by the reader's own wheel, finger or key, a jump, or the bottom.
     */
    #hold: { key: MsgKey; mark: boolean; offset: number; until: number } | null = null;

    /** When the open chat was opened (`Date.now()`), bounding how long its divider may hold back the read point. */
    #openedAt = 0;

    /**
     * Since when a catch-up covering the open chat has held back its read
     * point (`#reading`), 0 while none does; and the one look again at
     * [CATCHUP_WAIT_MS], so a reader who sits still is read then too.
     */
    #gateSince = 0;
    #gateLook: ReturnType<typeof setTimeout> | undefined;

    /**
     * The reader has moved the feed since the chat opened (a wheel, a
     * finger, a key, a scrollbar): a divider that moves up as a catch-up
     * fills the rows above it is then not scrolled to (`#moveNewMark`).
     */
    #movedSinceOpen = false;

    /**
     * The "New messages" divider of this visit (as Telegram and Signal draw
     * one): the chat's unread count when it was opened, and once the rows
     * have shown where, the key of the first unread message it stands
     * above ('' until then). Fixed for the visit -- reading moves the count,
     * not the divider -- and gone when the chat is left or a message is
     * sent in it. Null for a chat opened with nothing unread, so what
     * arrives while it is open never makes one. `readTs` is libtacky's own
     * read point for the chat (`message own_read`): the divider stands above
     * the first counted message past it, so unread replies inside threads,
     * which the count holds and the window does not, cannot lift it; 0 while
     * it is being asked, -1 when it could not be had (the count alone then).
     */
    #newMark: { unread: number; key: MsgKey; pages: number; readTs: number; jumped?: boolean; back?: boolean; newer?: boolean; answered?: number } | null = null;
    /** A jump of the divider's own (`#findNewMark`) on its way: its landing leaves the divider to place the feed. */
    #markJump = false;

    /** The divider is still to be put near the top of the viewport, once drawn. */
    #toNewMark = false;

    /**
     * Unread again (`Message.unread_again`, libtacky 1.4): a message read
     * already that a correction changed late or much. The rows this visit
     * has seen so, lit until the chat is left though libtacky's mark goes
     * as soon as each is read (`#againLit`), and the correction each was
     * read at, so one is read once (`#againAsked`, by `edited_ts`).
     */
    #againLit = new Set<MsgKey>();
    #againAsked = new Map<MsgKey, number>();

    /**
     * The newest row drawn when our own message went out (`#sentFromHere`):
     * `#toBottom` then holds until a newer one is drawn, the round trip
     * later, or the reader scrolls away by hand. 0 when nothing is held.
     */
    #sentAfter = 0;

    /** A viewport placement waiting for the rows to draw; see `#settle`. */
    #place: { jump: boolean; glide: boolean; newer: boolean } | null = null;
    #updates = 0;

    /**
     * Held to the bottom: every scroll to the newest row sets this -- opening
     * a chat above all, the reader's own scroll down to it too -- and only
     * the reader moving the feed up clears it:
     * their wheel, finger or key (`#unpinListener`), a scrollbar dragged,
     * which sends no input event to the page (`#onScroll` sees the feed
     * moved up), or a jump to a message. While it holds, whatever grows the
     * content after the scroll -- a picture decoding, a body decrypted, a
     * preview or a font swapping in, a nested element drawing after its
     * row, a page landing, the composer taking another line -- puts the
     * viewport back on the bottom (the observer, `#onScroll`, `#settle`).
     *
     * Being off the bottom is not the reader leaving: a row that grows
     * between the open's own scroll and the frame its handler runs in reads
     * like a scroll away, and so does a redraw measured before the observer
     * has put the viewport back; taking either for leaving would leave the
     * feed short of the newest. Nor is a click or a copy in the feed.
     */
    #pinned = false;

    /** `scrollTop` when `#onScroll` last looked: a smaller one is the feed moved up. */
    #lastTop = 0;

    /**
     * Until when a glide to the bottom is under way: its own scroll events
     * pass through the viewport off the bottom, and must not read as the
     * reader leaving. 0 when none is.
     */
    #glideUntil = 0;
    #resize: ResizeObserver | undefined;
    /** Watches which right column the shell puts in the slot "column" (`#measureColumn`). */
    #columnChildren: MutationObserver | undefined;
    /** Watches the right column's width (`#measureColumn`). */
    #columnSize: ResizeObserver | undefined;
    /**
     * The scroller the observer watches, so a scroller lit rebuilt -- the
     * pane emptied on an account switch, then a chat opened again -- is
     * observed in its turn and the old one let go.
     * Keyed on the element, not on a "done once" flag.
     */
    #observedEl: HTMLElement | null = null;

    /** The scroller's size when the observer last looked, for `#keepBottomEdge`. */
    #box = { w: 0, h: 0 };

    /*
     * The on-screen keyboard coming up shrinks the page (Android's
     * adjustResize), and with it the scroller from below. Held to the bottom
     * the feed follows by itself; scrolled up, the scroller would keep its
     * scrollTop and what was at the bottom of the view would go under the
     * keys. So where a keyboard pops (`keyboardPops`), a change of the
     * scroller's height alone moves the feed by as much, the viewport's
     * bottom edge being the anchor, as Telegram and Conversations keep it:
     * down by the height lost as the keys come, up by the height won as
     * they go, the browser clamping at either end. A change of width is a
     * turn of the phone or a window resized, and a desktop window keeps its
     * scrollTop as before.
     */
    #keepBottomEdge(el: HTMLElement) {
        const { w, h } = this.#box;
        const lost = h - el.clientHeight;
        if (!h || !lost || el.clientWidth !== w || !keyboardPops()) return;
        el.scrollTop += lost;
    }

    /** The reply or edit the composer last took the caret for. */
    #composing = '';

    /** The open chat's draft as the composer was last drawn with it (`#onDrafts`). */
    #drawnDraft: { acc: string; jid: string; draft: Draft } | null = null;

    /**
     * A draft changed. Words typed into the field are already on screen,
     * so a change that is only those words redraws nothing here: redrawing
     * the pane, and with it every row of the feed, on each key costs tens of
     * milliseconds with a few hundred rows. Anything else -- a reply or an edit begun or ended,
     * files queued, a forward held or dropped, a send, another chat's draft becoming this one's,
     * another device's words -- redraws.
     */
    #onDrafts() {
        const store = this.store;
        const chat = this.chat;
        const was = this.#drawnDraft;
        if (store && chat && was && was.acc === this.acc && was.jid === chat.jid) {
            const d = drafts(store).get(this.acc, chat.jid);
            const typed = this.composer?.value;
            if (d.reply === was.draft.reply && d.editing === was.draft.editing && d.tray === was.draft.tray && d.forward === was.draft.forward && d.text === typed) {
                this.#drawnDraft = { acc: was.acc, jid: was.jid, draft: d };
                return;
            }
        }
        this.rev++;
    }

    /**
     * The media viewer, or the media browser it opens from, is up over this
     * chat: which chat, and whether the composer had the caret just before
     * (on a touch screen, whether the keyboard was up). See `#onUi`.
     */
    #media: { jid: string; keyboard: boolean } | null = null;

    /** Whether the composer had the caret at the last press on this page. */
    #caretAtPress = false;

    /**
     * Where the caret was in the composer when the window last lost the
     * focus (Alt+Tab, another app's window), or null when it was elsewhere.
     * WebKitGTK gives the focus back to the page but not into the shadow
     * tree it came from, so the next key typed after switching back would go
     * nowhere.
     */
    #caretAtBlur: [number, number] | null = null;

    #onWindowBlur = () => {
        this.#caretAtBlur = this.composer?.hasCaret ? this.composer.caretRange() : null;
    };

    #onWindowFocus = () => {
        const range = this.#caretAtBlur;
        this.#caretAtBlur = null;
        // Not on a touch screen, where the field taking it back is the keyboard coming up.
        if (!range || keyboardPops()) return;
        // After the browser's own focus return, which may already have done it.
        setTimeout(() => {
            const composer = this.composer;
            const ui = this.store?.ui.state;
            if (!this.isConnected || !composer || composer.disabled || composer.hasCaret) return;
            if (ui && (ui.sheets.length || ui.menu || ui.dialog)) return;
            let el = document.activeElement;
            while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
            // Another field or control took the focus on purpose meanwhile:
            // leave it. A shadow host with nothing focused inside it (what
            // WebKitGTK leaves after the window comes back) does not count.
            if (el instanceof HTMLElement && el.matches('input, textarea, select, button, [contenteditable]:not([contenteditable="false"])')) return;
            composer.focusAt(range);
        });
    };

    #onPress = () => {
        this.#caretAtPress = this.composer?.hasCaret ?? false;
    };

    #unsubscribe: Array<() => void> = [];
    #offWallpaper: (() => void) | null = null;
    #offShellDrop: (() => void) | null = null;

    /** Sweeping over rows to pick them by mouse, and a finger's long press (drag-select.ts). */
    #sweep = (() => {
        const view = this;
        return new DragSelect({
            get scroller() {
                return view.scroller;
            },
            get messages() {
                return view.messages;
            },
            get selection() {
                return view.store && view.chat ? selection(view.store) : null;
            },
            openMenu: (key, x, y, link, scope) => view.#openMenu(key, x, y, link, scope),
            sweeping: (on) => view.toggleAttribute('sweeping', on),
        });
    })();

    /** The swipe to the left that closes the chat at phone width (swipe-close.ts). */
    #swipe = new SwipeClose({
        element: this,
        mayStart: (e) => this.#swipeMayStart(e),
        close: () => this.store?.closeChat(),
    });

    #swipeMayStart(e: PointerEvent): boolean {
        const path = e.composedPath();
        const root = this.renderRoot;
        const feed = root.querySelector('.feed');
        const head = [...root.children].find((n) => n.tagName === 'HEADER');
        const ui = this.store?.ui;
        const active = deepActiveElement();
        return swipeMayStart({
            pointerType: e.pointerType,
            primary: e.isPrimary !== false,
            narrow: !!this.chat && typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches,
            textSelected: hasTextSelection(),
            picking: !!this.store && selection(this.store).count > 0,
            typing:
                (this.composer?.hasCaret ?? false) ||
                (active instanceof HTMLElement && (active.isContentEditable || active.matches('input, textarea, select'))),
            covered: !ui || ui.state.sheets.length > 0 || !!ui.state.menu || !!ui.state.dialog || ui.shellModal,
            onChat: (!!feed && path.includes(feed)) || (!!head && path.includes(head)),
            ownGesture: ownHorizontalGesture(path, this),
            atEdge: inCloseEdge(e.clientX, window.innerWidth),
        });
    }

    override connectedCallback() {
        super.connectedCallback();
        this.addEventListener('pointerdown', this.#swipe.down);
        this.addEventListener('pointermove', this.#swipe.move);
        this.addEventListener('pointerup', this.#swipe.up);
        this.addEventListener('pointercancel', this.#swipe.up);
        this.addEventListener('click', this.#swipe.click, true);
        this.addEventListener('touchmove', this.#swipe.touchmove, { passive: false });
        this.addEventListener('click', this.#afterButton);
        if (typeof matchMedia === 'function') {
            this.#narrowQuery = matchMedia('(max-width: 720px)');
            this.#narrowQuery.addEventListener?.('change', this.#onNarrow);
            this.#onNarrow();
            this.#wideQuery = matchMedia('(min-width: 960px)');
            this.#wideQuery.addEventListener?.('change', this.#onWide);
            this.#onWide();
        }
        // A contact's idle time ages with no stanza to say so (state/idle.ts).
        this.#minute ??= setInterval(() => {
            const seen = this.#seen;
            if (!seen) return;
            const p = this.peer && this.peer.jid === seen.chat.jid.toLowerCase() ? this.peer : null;
            const idle = heardIdle((p?.resources.length ? p.idleSince : 0) || (seen.chat.idle_since ?? 0), seen.chat.last_message);
            const line = personLine(seen.show, seen.status, idle);
            if (line.text + line.tone !== seen.text) this.requestUpdate();
        }, 60_000);
        if (typeof ResizeObserver === 'function') {
            this.#resize = new ResizeObserver(() => {
                const el = this.scroller;
                if (!el) return;
                if (this.#pinned) this.#toEnd(el);
                else if (!this.#placeHeld(el)) this.#keepBottomEdge(el);
                this.#box = { w: el.clientWidth, h: el.clientHeight };
                // A classic scrollbar come or gone narrows the box.
                this.#measureBar();
            });
        }
        this.#observedEl = null;
        this.#watchColumn();
        this.#subscribe();
        this.#offWallpaper = onWallpaperChange(() => {
            this.requestUpdate();
            this.#refreshTile();
        });
        this.#watchPalette();
        this.#offViewport = provideViewport(() => this.#viewport());
        window.addEventListener('focus', this.#resume);
        document.addEventListener('visibilitychange', this.#resume);
        window.addEventListener('blur', this.#onWindowBlur);
        window.addEventListener('focus', this.#onWindowFocus);
        window.addEventListener('keydown', this.#onStrayKey);
        document.addEventListener('selectionchange', this.#onSelectionChange);
        window.addEventListener('pointerdown', this.#onPressStart, true);
        window.addEventListener('pointerup', this.#onPressEnd, true);
        window.addEventListener('pointercancel', this.#onPressEnd, true);
        this.addEventListener('pointerdown', this.#onPress, true);
        this.addEventListener('dragover', this.#onDragOver);
        this.addEventListener('dragleave', this.#onDragLeave);
        this.addEventListener('drop', this.#onDrop);
        this.addEventListener('pointermove', this.#onPointerMove, { passive: true });
        this.#offShellDrop = onShellDrop(this.#onShellDrop);
    }

    /**
     * The right column the shell puts in the slot "column" (attached-columns.ts),
     * watched as it comes, goes and changes width, so an open thread takes its
     * share of the chat's own room rather than of this view with the column in
     * it (`--thread-width`).
     */
    #watchColumn(): void {
        if (typeof MutationObserver === 'function') {
            this.#columnChildren = new MutationObserver(() => this.#measureColumn(true));
            this.#columnChildren.observe(this, { childList: true, attributes: true, attributeFilter: ['slot'] });
        }
        this.#measureColumn(true);
    }

    /**
     * An open thread's width as dragged (kept as the right column's are,
     * state/sizes.ts, under `thread`): at least THREAD_MIN, at most the
     * chat's own room less the narrowest chat (MIN_CHAT_BESIDE_COLUMN), or
     * the thread's own share where that is wider; none kept, the share
     * `--thread-width` gives it in the styles.
     */
    #threadWidth(): void {
        const kept = keptColumnWidth(THREAD_COLUMN);
        if (kept) {
            const max = `max(min(440px, 55%), calc(100% - ${MIN_CHAT_BESIDE_COLUMN}px))`;
            this.style.setProperty('--thread-width', `clamp(${THREAD_MIN}px, ${kept}px, ${max})`);
        } else this.style.removeProperty('--thread-width');
    }

    /**
     * The open thread's left edge to drag (views/column-divider.ts), as the
     * right column's: dragging it left widens the thread, a double-click
     * gives its own width back. The width it starts from and the most it
     * may ask are measured as a drag or a key begins, the pane's width
     * being the styles' to resolve: the room is the row under the chat's
     * header, the timeline and the thread.
     */
    #threadEdge() {
        const measure = (e: Event) => {
            const edge = e.currentTarget as AimColumnDivider;
            const pane = this.renderRoot.querySelector('aim-thread-pane');
            if (pane) edge.width = pane.getBoundingClientRect().width;
            const room = this.renderRoot.querySelector('.below')?.getBoundingClientRect().width ?? 0;
            edge.max = Math.max(THREAD_MIN, Math.min(440, room * 0.55), room - MIN_CHAT_BESIDE_COLUMN);
        };
        return html`<div class="thread-edge"><aim-column-divider
            .min=${THREAD_MIN}
            label=${t('Resize the column')}
            @pointerdown=${{ handleEvent: measure, capture: true }}
            @keydown=${{ handleEvent: measure, capture: true }}
            @resize-column=${(e: CustomEvent<{ width: number }>) => {
                keepColumnWidth(THREAD_COLUMN, e.detail.width);
                this.requestUpdate();
            }}
            @reset-column=${() => {
                keepColumnWidth(THREAD_COLUMN, null);
                this.requestUpdate();
            }}
        ></aim-column-divider></div>`;
    }

    /** `--column-width`: the width the right column takes beside the chat, none while it takes none (a phone, a companion over the window). */
    #measureColumn(rewatch: boolean): void {
        const columns = [...this.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.slot === 'column');
        if (rewatch) {
            this.#columnSize?.disconnect();
            // Made with the first column, so a view that never has one keeps one observer.
            if (columns.length && !this.#columnSize && typeof ResizeObserver === 'function') {
                this.#columnSize = new ResizeObserver(() => this.#measureColumn(false));
            }
            for (const c of columns) this.#columnSize?.observe(c);
        }
        const width = columns.reduce((w, c) => w + c.getBoundingClientRect().width, 0);
        if (width > 0) this.style.setProperty('--column-width', `${width}px`);
        else this.style.removeProperty('--column-width');
        // A column beside the chat (the window's buttons stay in the chat's header).
        this.toggleAttribute('columned', width > 0);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        document.removeEventListener('pointerdown', this.#outsideMedia, true);
        this.removeEventListener('click', this.#afterButton);
        this.#narrowQuery?.removeEventListener?.('change', this.#onNarrow);
        this.#wideQuery?.removeEventListener?.('change', this.#onWide);
        this.#narrowQuery = null;
        clearInterval(this.#minute);
        this.#minute = undefined;
        clearTimeout(this.#dayIdle);
        clearTimeout(this.#gateLook);
        this.#sweep.cancel();
        this.#resize?.disconnect();
        this.#resize = undefined;
        this.#columnChildren?.disconnect();
        this.#columnChildren = undefined;
        this.#columnSize?.disconnect();
        this.#columnSize = undefined;
        this.#unsubscribeAll();
        if (this.#scrollFrame) cancelAnimationFrame(this.#scrollFrame);
        this.#scrollFrame = 0;
        this.#offWallpaper?.();
        this.#offWallpaper = null;
        this.#leaveLook('');
        this.#unwatchPalette();
        this.#offViewport?.();
        this.#offViewport = null;
        window.removeEventListener('focus', this.#resume);
        document.removeEventListener('visibilitychange', this.#resume);
        window.removeEventListener('blur', this.#onWindowBlur);
        window.removeEventListener('focus', this.#onWindowFocus);
        window.removeEventListener('keydown', this.#onStrayKey);
        document.removeEventListener('selectionchange', this.#onSelectionChange);
        window.removeEventListener('pointerdown', this.#onPressStart, true);
        window.removeEventListener('pointerup', this.#onPressEnd, true);
        window.removeEventListener('pointercancel', this.#onPressEnd, true);
        this.removeEventListener('pointerdown', this.#onPress, true);
        this.removeEventListener('dragover', this.#onDragOver);
        this.removeEventListener('dragleave', this.#onDragLeave);
        this.removeEventListener('drop', this.#onDrop);
        this.removeEventListener('pointermove', this.#onPointerMove);
        this.removeEventListener('pointerdown', this.#swipe.down);
        this.removeEventListener('pointermove', this.#swipe.move);
        this.removeEventListener('pointerup', this.#swipe.up);
        this.removeEventListener('pointercancel', this.#swipe.up);
        this.removeEventListener('click', this.#swipe.click, true);
        this.removeEventListener('touchmove', this.#swipe.touchmove);
        this.#swipe.cancel();
        this.#offShellDrop?.();
        this.#offShellDrop = null;
        this.#cancelLockPress();
    }

    #onConnState(store: Store, fn: () => void): () => void {
        let was = store.state.connState[this.acc];
        return store.subscribe(() => {
            const now = store.state.connState[this.acc];
            if (now === was) return;
            was = now;
            fn();
        });
    }

    /** `fn` when this chat's account is switched off or on. */
    #onEnabled(store: Store, fn: () => void): () => void {
        const accounts = store.peekFeature<AccountsState>('accounts');
        if (!accounts) return () => undefined;
        const off = () => accountOff(store, this.acc);
        let was = off();
        return accounts.subscribe(() => {
            const now = off();
            if (now === was) return;
            was = now;
            fn();
        });
    }

    #subscribe() {
        this.#unsubscribeAll();
        const store = this.store;
        if (!store || !this.isConnected) return;
        const bump = () => this.rev++;
        // The two that tell of every room and chat as a session starts.
        const often = steadily(bump);
        this.hist = store.history.state;
        this.peer = peerPresence(store).state;
        this.#unsubscribe = [
            store.history.subscribe((h) => (this.hist = h)),
            peerPresence(store).subscribe((p) => (this.peer = p)),
            store.history.onJump(() => this.#keepReturn()),
            store.history.onAnchored((key) => {
                const r = this.#restore;
                if (r?.asked) {
                    // The archive's slice around the reader's row: its key
                    // as the archive names it, placed once drawn; nowhere,
                    // and the chat opens at its newest rows after all.
                    if (key) r.key = key;
                    else {
                        this.#restore = null;
                        const el = this.scroller;
                        if (el) this.#pin(el);
                        this.#reading();
                    }
                    this.requestUpdate();
                    return;
                }
                // The divider's own jump to the read point: the divider places the feed.
                if (this.#markJump) {
                    this.#markJump = false;
                    this.requestUpdate();
                    return;
                }
                if (!key) return;
                this.#jumpTo = key;
                // The reader's own jump wins over this visit's scroll to the
                // divider, which may be placed only once the read point is in.
                this.#toNewMark = false;
                this.requestUpdate();
            }),
            store.onSent((acc, jid) => this.#sentFromHere(acc, jid)),
            store.onReopened((acc, jid) => {
                if (acc === this.acc && jid === this.chat?.jid) this.#toLatest();
            }),
            store.ui.subscribe(() => this.#onUi()),
            // A chat's own wallpaper or accent came, changed or went (state/chat-style.ts).
            chatStyles(store).subscribe(() => {
                this.rev++;
                this.#paintStyle();
            }),
            // The contact's published look came, changed or went (a chat drawing "theirs").
            profileStyles(store).subscribe(() => {
                this.rev++;
                this.#paintStyle();
            }),
            drafts(store).subscribe(() => this.#onDrafts()),
            // The composer's link preview came, or went (state/link-previews.ts).
            linkPreviews(store).subscribe(bump),
            mentionAsks(store).subscribe(() => this.#onMentionAsk()),
            typing(store).subscribe(bump),
            // A voice channel's chat: its header's Join voice or Open call follows the call.
            groupCallGrid(store).subscribe(bump),
            selection(store).subscribe(bump),
            chatSearch(store).subscribe(bump),
            omemoChats(store).subscribe(often),
            omemoRooms(store).subscribe(often),
            clearFiles(store).subscribe(bump),
            ownChanges(store).subscribe(bump),
            roomsAway(store).subscribe(bump),
            matrixChats(store).subscribe(bump),
            // OpenPGP and Delta Chat (whose own changes tell of OpenPGP's).
            mailChats(store).subscribe(bump),
            deviceNames(store).subscribe(bump),
            // An account switched off or on: the composer's "sending as" picture shows or goes (#sender).
            store.peekFeature<AccountsState>('accounts')?.subscribe(bump) ?? (() => undefined),
            // A stranger's "via Telegram", once their domain is known for a gateway.
            gatewayChats(store).subscribe(bump),
            lastActivity(store).subscribe(bump),
            botCommands(store).subscribe(bump),
            authors(store).subscribe(bump),
            forwardRooms(store).subscribe(bump),
            // This room's authors' hats (XEP-0317) moved; another room's, or a
            // presence that moved no hats, redraws nothing here.
            mentionRooms(store).onHats((acc, room) => {
                const c = this.chat;
                if (acc === this.acc && c?.groupchat && roomOf(c.jid) === room) bump();
            }),
            threads(store).subscribe(bump),
            // A room read as its threads: its list, the thread open (state/room-threads.ts).
            ...(modules.threads ? [roomThreads(store).subscribe(bump)] : []),
            pins(store).subscribe(bump),
            sharedPins(store).subscribe(bump),
            // Someone hidden in a room, or no longer; a hidden message shown (state/hidden-senders.ts).
            hiddenSenders(store).subscribe(bump),
            // Who read a room, the count after the eye (state/readers.ts).
            readers(store).subscribe(bump),
            // A room's eyes switched off or on in its details (state/read-eyes.ts).
            readEyes(store).subscribe(bump),
            // Who pressed our own buttons (XEP-0439, state/quick-replies.ts).
            quickReplies(store).subscribe(bump),
            // The buttons we pressed under received rows (state/quick-responses.ts).
            quickPressed(store).subscribe(bump),
            // A press of ours waiting for its answer (state/quick-responses.ts).
            quickPending(store).subscribe(bump),
            // The header's disappearing-messages mark (ephemeral-actions.ts).
            ephemeral(store).subscribe(bump),
            // The People button shows whether the room's people are up.
            details(store).subscribe(bump),
            // And what a room's header says of it (subject, description, headcount).
            roomHeadcount(store).subscribe(bump),
            // A MUX room's member list, the count on its lobby's Members button.
            mux(store).subscribe(bump),
            // A room's join held for its CAPTCHA (state/captcha.ts, the room gate).
            captchas(store).subscribe(bump),
            // A room destroyed: its header line and the gate over the composer.
            destroyedRooms(store).subscribe(bump),
            // The room put us out: the gate says how.
            roomRemovals(store).subscribe(bump),
            roomRefusals(store).subscribe(bump),
            // A visitor's ask, our role in the room: the composer or its voice bar.
            voiceRequests(store).subscribe(bump),
            // Blocked or unblocked with the chat open: the composer gives way, or comes back (issue #253).
            blocking(store).subscribe(bump),
            // Our own name heads the chat with ourselves.
            ownPresence(store).subscribe(bump),
            // ... or "Saved messages", by Appearance's switch.
            onSavedMessages(store, bump),
            // A secret chat's header line and padlock follow its session.
            secretChats(store).subscribe(bump),
            // A Telegram secret chat's lock turns blue once the chat is set up.
            mtproto(store).subscribe(bump),
            buildProtocols(store).subscribe(bump),
            // The chat on screen, as libtacky is told it: shown again (back
            // in front, unlocked), it hears how far down the feed is.
            chatScreen(store).attach(),
            chatScreen(store).subscribe(() => this.#reading()),
            // A room's composer follows the account's connection (`roomGate`),
            // and every composer's sends the account's being on (`sendHold`).
            this.#onConnState(store, bump),
            this.#onEnabled(store, bump),
            store.settings.subscribe((key) => {
                if (key === PROFILE_STYLES || key === 'message_styling' || key === GIF_AUTOPLAY || key === LINK_PREVIEWS || key === ENTER_MODE || key === SEND_OFFLINE || key === STATUS_DOTS) bump();
            }),
            // The account's privacy choices (libtacky issue #88): `contacts_first` moves the
            // composer gate (`composer-gates.ts`), `send_chat_markers` the read eyes.
            privacyChoices(store).subscribe(bump),
        ];
        void store.settings.read(PROFILE_STYLES).catch(() => '');
        void store.settings.read('message_styling').catch(() => '');
        void store.settings.read(GIF_AUTOPLAY).catch(() => '');
        void store.settings.read(LINK_PREVIEWS).catch(() => '');
        void store.settings.read(ENTER_MODE).catch(() => '');
        void store.settings.read(SEND_OFFLINE).catch(() => '');
        void store.settings.read(STATUS_DOTS).catch(() => '');
    }

    /**
     * Back from the media viewer to the chat, the caret goes into the
     * composer, at its end: the viewer's sheet took the focus and gave it
     * back to the picture that opened it, or to nothing, so the next key
     * typed would go nowhere. The feed stays where the reader left
     * it, up in the history or at the bottom; what arrived meanwhile is on the
     * arrow's badge, as for any reader up in the history. Every way out alike -- Esc, the X, the scrim, the back gesture -- as
     * each lands here through the sheet stack emptying. A viewer opened
     * from the media browser goes back to the browser, and nothing happens
     * until the stack is empty again over this same chat; nor while a menu
     * or a dialog is up. On a touch screen the caret goes back only if the
     * keyboard was up before the viewer came (the composer had the caret
     * then, or at the press that opened it): focusing the field pops the
     * keyboard, which a reader who was only looking at pictures did not ask
     * for and would have to put away again.
     */
    /** A member's "Mention" for this room: `@Nick ` into the field, which then has the caret. */
    #onMentionAsk() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat?.groupchat) return;
        const ask = mentionAsks(store).take(this.acc, chat.jid);
        if (!ask) return;
        const composer = this.composer;
        if (!composer) return;
        void composer.updateComplete.then(() => {
            if (this.composer !== composer || !composer.isConnected) return;
            composer.mention(ask);
            composer.focus();
        });
    }

    #onUi() {
        const store = this.store;
        if (!store) return;
        const ui = store.ui.state;
        this.#overlayClosed(ui.sheets.length > 0 || !!ui.menu || !!ui.dialog);
        if (mediaOver(store.ui)) {
            if (!this.#media && this.chat) {
                this.#media = { jid: this.chat.jid, keyboard: (this.composer?.hasCaret ?? false) || this.#caretAtPress };
            }
            return;
        }
        const was = this.#media;
        if (!was || ui.sheets.length) return;
        this.#media = null;
        if (ui.menu || ui.dialog || certificates(store).pending) return;
        // Once the sheet is gone: its own focus return runs as it leaves the page.
        setTimeout(() => {
            const now = store.ui.state;
            if (!this.isConnected || this.chat?.jid !== was.jid || now.sheets.length || now.menu || now.dialog) return;
            const composer = this.composer;
            if (!composer || composer.disabled) return;
            if (!was.keyboard && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) return;
            composer.focusAtEnd();
        });
    }

    /** Whether a sheet, a menu or a dialog was up at the last look. */
    #overlayUp = false;

    /**
     * The last sheet, menu or dialog gone (encryption information, the
     * gallery, contact info, a menu, a confirm), the caret goes back into the
     * field on a desktop, once the
     * sheet's own focus return has run. The media viewer's own return above
     * keeps its touch-screen rule.
     */
    #overlayClosed(up: boolean) {
        const was = this.#overlayUp;
        this.#overlayUp = up;
        if (!was || up || this.#media) return;
        // Not over words picked out in the feed, which stay picked after a menu over them (#231).
        setTimeout(() => !hasTextSelection() && this.#takeCaret(), 0);
    }

    /**
     * Whether the caret may be put back in the field now, on a desktop (no
     * phone width, no touch screen without a mouse, soft-keyboard.ts): a
     * chat open with a field that takes text, nothing floating over it, no
     * messages selected, the chat's search bar not open, no thread pane
     * (which has a field of its own), and the focus not in another field
     * that takes text -- the chat list's filter, the people's search, a
     * sheet's input. With `own`, the chat's own field holding the focus does
     * not stop it: WebKit leaves the focus there over a double click on a
     * message while the caret goes with the words it picked (the fast reply).
     */
    #mayTakeCaret(own = false): boolean {
        const store = this.store;
        const composer = this.composer;
        if (!store || !this.chat || !composer || composer.disabled || !this.isConnected || keyboardPops()) return false;
        const ui = store.ui.state;
        if (ui.sheets.length || ui.menu || ui.dialog || certificates(store).pending) return false;
        if (selection(store).count || chatSearch(store).state.open) return false;
        // The thread over the chat has a field of its own; beside it, the one field is under both.
        if (modules.threads && threads(store).pane && !this.wide) return false;
        let active: Element | null = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        if (own && active?.getRootNode() === composer.shadowRoot) return true;
        if (active && active.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
        return true;
    }

    #takeCaret(own = false) {
        if (this.#mayTakeCaret(own)) this.composer!.focusAtEnd();
    }

    /**
     * A button of the chat clicked with the pointer (the header's People or
     * call, a message's own button) leaves the focus on it; the caret goes
     * back to the field after, unless the click opened something over the
     * chat, which gives it back as it closes. A button worked from the
     * keyboard (`detail` 0) keeps the focus where its user put it.
     */
    #afterButton = (e: MouseEvent) => {
        if (e.detail === 0) return;
        // A button in the column beside the chat (slot "column") is that page's; the caret stays there.
        if (e.composedPath().some((n) => n instanceof HTMLElement && n.slot === 'column')) return;
        if (!e.composedPath().some((n) => n instanceof Element && n.matches('button, a, [role="button"]'))) return;
        setTimeout(() => this.#takeCaret(), 0);
    };

    #unsubscribeAll() {
        for (const off of this.#unsubscribe) off();
        this.#unsubscribe = [];
        this.#keysOff?.();
        this.#keysOff = undefined;
        this.#keysWatched = '';
        for (const off of this.#ownersOff.values()) off();
        this.#ownersOff.clear();
        this.#ownersChat = '';
    }

    override willUpdate(changed: PropertyValues<this>) {
        // A thread open beside the chat: on a wide screen the chat gives it
        // its width rather than lying under it.
        this.toggleAttribute('threaded', !!(modules.threads && this.store && this.chat && threads(this.store).pane));
        // A room read as its threads on a phone, its list in the feed's place.
        this.toggleAttribute('threads-list', this.#threadsListOnly());
        this.#threadWidth();
        if (changed.has('store')) this.#subscribe();
        // Measured once per placement: while one is waiting on its rows, the
        // viewport is not yet where it will be, so it is not measured again
        // and the last measurement, which the placement will end at, stands.
        const el = this.scroller;
        if (!this.#place) {
            // Held to the bottom is following, even when the content grew
            // since and the observer has not yet put the viewport back.
            this.#wasFollowing =
                !el || this.#pinned || el.scrollHeight - el.scrollTop - el.clientHeight < 40 || this.#typing();
            this.#anchor = el ? topRow(el) : null;
        }
        // A group that became a MUX room where not everyone encrypts asks once, as it opens.
        if (changed.has('chat') && this.store && this.chat) askLobbyChoice(this.store, this.acc, this.chat);
        // The count is the open chat's; a switch starts it over.
        const switched = changed.has('chat') && this.chat?.jid !== changed.get('chat')?.jid;
        if (switched) {
            this.#setUnseen([]);
            this.#returns = [];
            this.#jumpedAt = 0;
            // The @ picker reads the room's recent senders again, once.
            if (this.store && this.chat?.groupchat) mentionRooms(this.store).opened(this.acc, this.chat.jid);
            // The padlock's Megolm offer is read again for the chat opened anew.
            if (this.store && this.chat) matrixChats(this.store).opened(this.acc, roomOf(this.chat.jid));
            if (this.store && this.chat) buildProtocols(this.store).look(this.acc, this.chat.jid);
            this.#sweep.cancel();
            // The rows unread again are counted in `unread` and are no part
            // of the tail the divider stands over.
            const again = this.chat?.unread_again ?? 0;
            const unread = Math.max(0, (this.chat?.unread ?? 0) - again);
            this.#againLit = new Set();
            this.#againAsked = new Map();
            // No backend to ask (a view on its own): the count alone.
            this.#newMark = unread > 0 ? { unread, key: '', pages: 0, readTs: this.store ? 0 : -1 } : null;
            this.#markJump = false;
            this.#toNewMark = this.#newMark !== null;
            if (this.#newMark && this.chat && this.store) this.#askReadPoint(this.#newMark, this.acc, this.chat.jid);
            // Opened again after the lock's reload: where the reader was,
            // not the divider nor the newest row (state/chat-viewport.ts).
            this.#hold = null;
            this.#openedAt = Date.now();
            this.#gateSince = 0;
            clearTimeout(this.#gateLook);
            this.#movedSinceOpen = false;
            const kept = this.chat ? takeViewport(this.acc, this.chat.jid) : null;
            this.#restore = kept ? { ...kept, asked: false, since: Date.now() } : null;
            if (kept) this.#toNewMark = false;
            else if (again > 0 && this.chat && this.store) this.#openAtAgain(this.acc, this.chat.jid);
        }
        const answered = changed.has('messages') && !switched ? newlyAnswered(changed.get('messages') ?? [], this.messages) : 0;
        if (this.#newMark && !this.#newMark.key && answered) this.#newMark.answered = answered;
        if (this.#newMark && !this.#newMark.key && (changed.has('messages') || (changed as Map<PropertyKey, unknown>).has('hist'))) {
            this.#findNewMark();
        } else if (this.#newMark?.key && changed.has('messages') && !switched) {
            this.#answeredAbove(answered);
            this.#moveNewMark();
        }
        // The header follows the open contact's presence; a room and the
        // self chat have none to follow.
        if (this.store && (changed.has('chat') || changed.has('store'))) {
            const c = this.chat;
            const peer = c && !c.groupchat && !isSelfChat(c, this.acc) ? c.jid : '';
            peerPresence(this.store).track(peer ? this.acc : '', peer);
            this.#leaveLook(peer ? `${this.acc}\n${peer}` : '');
        }
        // Not an `else` of the above: a live message updates the chat's own
        // entry too (its last message, its unread count), in the same
        // update, and still counts. A switch is not an arrival.
        if (changed.has('messages') && !switched && !this.#wasFollowing) this.#countArrivals(changed.get('messages') ?? []);
        if (answered) this.#seenUpTo(answered);
        if (changed.has('messages')) this.#editTargetGone();
        this.#wasAtTail = this.hist?.atTail ?? true;
    }

    /**
     * The message the composer's edit is of was retracted: the edit ends,
     * its changed words staying as a plain draft (`Drafts.editGone`). A
     * message not in the window is left alone: it may be further back.
     */
    #editTargetGone() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || !store.hasFeature('drafts')) return;
        const key = drafts(store).get(this.acc, chat.jid).editing;
        if (!key) return;
        if (this.messages.some((m) => m.retracted && keyOf(m) === key)) drafts(store).editGone(this.acc, chat.jid);
    }

    /**
     * Where the "New messages" divider goes: above the unread-th newest
     * message that libtacky counts as unread (someone else's, not a call's
     * line, an unreadable placeholder or run, a notice or a tombstone),
     * counted back from the newest once the chat's first page is in. A
     * window holding fewer such rows than were unread pages back for more,
     * up to 20 pages; past that, or once the archive runs dry, the oldest
     * such row in the window is the first unread.
     */
    #findNewMark() {
        const mark = this.#newMark;
        const h = this.hist;
        const chat = this.chat;
        if (!mark || !chat || !this.messages.length || mark.readTs === 0) return;
        // The open chat's own rows, its first page landed.
        if (h && (h.chat !== chat.jid || h.loadingOlder)) return;
        if (mark.readTs > 0) {
            mark.readTs = Math.max(mark.readTs, mark.answered ?? 0);
            // The first counted message past the read point; the window
            // reaches back to it once its oldest row is no newer than it.
            const first = this.messages.find((m) => countsUnread(m) && m.timestamp > mark.readTs);
            const reached = this.messages[0]!.timestamp <= mark.readTs;
            if (first && (reached || !h || h.olderExhausted || h.loadError || h.offlineWait || mark.pages >= 20)) {
                mark.key = keyOf(first);
                return;
            }
            if (!reached && h && this.store && !h.olderExhausted && !h.loadError && !h.offlineWait && mark.pages < 20) {
                const history = this.store.history;
                // Far back (more unread than JUMP_TO_MARK_UNREAD): one jump to
                // the read point, a page around it, rather than every page
                // between it and the newest -- a big room's backlog, read
                // back twenty pages of long lines into the feed at once,
                // froze the page for seconds (2026-12-17, Android). The rows
                // below it come in as the reader scrolls down, as after any jump.
                if (!mark.jumped && mark.unread > JUMP_TO_MARK_UNREAD) {
                    mark.jumped = true;
                    this.#markJump = true;
                    queueMicrotask(() => history.gotoTimestamp(mark.readTs, 'local', false));
                    return;
                }
                // Otherwise the store's rows from the read point down, under
                // the window at once, whatever hole lies between them and the
                // newest page (history `reachBack`); a page back would ask the
                // archive across it, the read rows above the new ones waiting
                // on "Loading" (the owner's 0.10.1, 2026-12-17).
                if (!mark.back) {
                    mark.back = true;
                    queueMicrotask(() => history.reachBack(mark.readTs));
                    return;
                }
                if (history.inflight('below')) return;
                mark.pages++;
                queueMicrotask(() => history.loadOlder());
                return;
            }
            // The jump landed on the read point with nothing past it: the
            // store's rows past it are across a hole above it, and come with
            // the page forward, which the divider waits for.
            const history = this.store?.history;
            if (mark.jumped && history && h && !h.atTail && h.chat === chat.jid) {
                if (!mark.newer) {
                    mark.newer = true;
                    queueMicrotask(() => history.loadNewer());
                    return;
                }
                if (history.inflight('new')) return;
            }
            // Nothing counted past the read point in the window.
            this.#newMark = null;
            return;
        }
        let seen = 0;
        let oldest: MsgKey = '';
        for (let i = this.messages.length - 1; i >= 0; i--) {
            const m = this.messages[i]!;
            if (!countsUnread(m)) continue;
            oldest = keyOf(m);
            if (++seen === mark.unread) {
                mark.key = oldest;
                return;
            }
        }
        // With no read point to jump to, a far backlog reads two pages back
        // at most and the divider stands over the oldest row held: twenty
        // pages of a big room's lines froze the page (2026-12-17).
        if (h && this.store && !h.olderExhausted && !h.loadError && !h.offlineWait && mark.pages < (mark.unread > JUMP_TO_MARK_UNREAD ? 2 : 20)) {
            mark.pages++;
            const history = this.store.history;
            queueMicrotask(() => history.loadOlder());
            return;
        }
        mark.key = oldest;
        if (!oldest) this.#newMark = null;
    }

    /**
     * A line of ours came past the divider, written on another device (one
     * from here takes the divider away itself, `#sentFromHere`): what
     * stands above it was read there, so the divider goes over the first
     * message after it, or away.
     */
    #answeredAbove(ts: number) {
        const mark = this.#newMark;
        const h = this.hist;
        if (!mark?.key || !ts || (h && h.chat !== this.chat?.jid)) return;
        const at = this.messages.find((m) => keyOf(m) === mark.key);
        if (!at || at.timestamp > ts) return;
        const first = this.messages.find((m) => countsUnread(m) && m.timestamp > ts);
        if (first) {
            mark.key = keyOf(first);
            if (mark.readTs > 0) mark.readTs = Math.max(mark.readTs, ts);
            return;
        }
        this.#newMark = null;
        this.#toNewMark = false;
    }

    /**
     * The divider placed above the first unread message the window held
     * then, moved up to an earlier one that has come in since: a chat
     * opened while a catch-up is still filling it is drawn across the
     * stretch not yet fetched, the divider over the first row past it, and
     * the rows filled in above at `<CatchupDone>` (the chat read again,
     * history.ts `#refresh`) are unread too. Only by libtacky's read point, and only
     * up: reading moves the count, not the divider. A reader who has not
     * moved the feed since the opening is taken to it again.
     */
    #moveNewMark() {
        const mark = this.#newMark;
        const h = this.hist;
        const chat = this.chat;
        if (!mark?.key || mark.readTs <= 0 || !chat || (h && h.chat !== chat.jid)) return;
        const at = this.messages.find((m) => keyOf(m) === mark.key);
        const first = this.messages.find((m) => countsUnread(m) && m.timestamp > mark.readTs);
        if (!at || !first || first.timestamp >= at.timestamp) return;
        mark.key = keyOf(first);
        if (!this.#movedSinceOpen) this.#toNewMark = true;
    }

    /**
     * Ask libtacky where this chat was read up to (`message own_read`), for
     * the divider of this visit; a failure, or a backend without the method,
     * leaves the divider to the unread count. The answer counts only while
     * the same visit's mark is still the one in force.
     */
    #askReadPoint(mark: { readTs: number }, acc: string, chat: string) {
        // The one the chat's first page was asked with, when it was.
        (this.store!.history.readPoint(acc, chat) ?? this.store!.api.messageOwnRead(acc, chat))
            .then(
                (r) => {
                    const ts = Number(r?.timestamp ?? 0);
                    mark.readTs = Number.isFinite(ts) && ts > 0 ? ts : -1;
                },
                () => {
                    mark.readTs = -1;
                },
            )
            .then(() => {
                if (this.#newMark === mark) {
                    this.#findNewMark();
                    this.requestUpdate();
                }
            });
    }

    /**
     * The chat has a message unread again: it opens there, as on the first
     * unread (`message own_read` names the oldest such row), before the
     * divider of what came since. A reader who moved the feed meanwhile, or
     * a chat left, stays where they are.
     */
    #openAtAgain(acc: string, chat: string) {
        const store = this.store!;
        store.api.messageOwnRead(acc, chat).then(
            (r) => {
                const key = r?.unread_again_id ?? '';
                if (!key || this.acc !== acc || this.chat?.jid !== chat || this.#movedSinceOpen || this.#restore) return;
                this.#toNewMark = false;
                if (this.#find(key)) {
                    this.#jumpTo = key;
                    this.requestUpdate();
                } else store.history.gotoTimestamp(Number(r.unread_again_ts ?? 0), 'local', false);
            },
            () => {},
        );
    }

    /**
     * The rows unread again that the viewport shows, read (`#reading`'s
     * gates passed): each by `mark_own_read` naming it, once a correction,
     * and lit for the rest of the visit.
     */
    #readAgain(el: HTMLElement, acc: string, chat: string) {
        const top = el.scrollTop;
        const bottom = top + el.clientHeight;
        for (const m of this.messages) {
            if (!m.unread_again) continue;
            const key = keyOf(m);
            const row = el.querySelector<HTMLElement>(`[data-key="${key}"]`);
            if (!row || row.offsetTop >= bottom || row.offsetTop + row.offsetHeight <= top) continue;
            this.#againLit.add(key);
            if (this.#againAsked.get(key) === m.edited_ts) continue;
            this.#againAsked.set(key, m.edited_ts);
            this.store!.api.messageReadAgain(acc, chat, key);
        }
    }

    /** The composer holds words being typed: an answer is on its way, so the reader follows. */
    #typing(): boolean {
        return this.composer?.typing ?? false;
    }

    /**
     * Rows appended past the old tail, incoming only, while the window held
     * the tail before and after -- a live row, not a page landing (a newer
     * page while off the tail, a jump, a reset: those are not news): onto
     * the badge. Asked only when the reader was not following.
     */
    #countArrivals(before: Message[]) {
        if (!this.#wasAtTail || !(this.hist?.atTail ?? true)) return;
        const arrived = arrivalStamps(before, this.messages);
        if (arrived.length) this.#setUnseen([...this.#unseenTs, ...arrived]);
    }

    /** The arrow's count: the rows not yet seen (`#unseenTs`), none for []. */
    #setUnseen(stamps: number[]) {
        this.#unseenTs = stamps;
        this.unseen = stamps.length;
    }

    /**
     * Read up to `ts` (the newest row on screen, `#reading`): the rows it
     * reached come off the arrow's badge. Only where the read point moves,
     * so never while the window is in the background.
     */
    #seenUpTo(ts: number) {
        if (!this.#unseenTs.length || this.#unseenTs[0]! > ts) return;
        this.#setUnseen(this.#unseenTs.filter((t) => t > ts));
    }

    override firstUpdated() {
        // The host's styles are in force from here, the ink's twin with them.
        this.#paintStyle();
        this.#refreshTile();
    }

    override updated() {
        this.#updates++;
        this.#paintStyle();
        this.#drawLatest();
        const el = this.scroller;
        const switched = this.chat?.jid !== this.#drawnJid;
        this.#drawnJid = this.chat?.jid ?? '';
        if (!el) return;
        if (this.#resize && el !== this.#observedEl) {
            // The scroller for its own height (the composer growing, the
            // window), the rows for the content's; whatever was watched
            // before is a detached node once lit has redrawn the pane.
            this.#resize.disconnect();
            this.#observedEl = el;
            this.#lastTop = el.scrollTop;
            this.#box = { w: el.clientWidth, h: el.clientHeight };
            this.#resize.observe(el);
            const rows = el.querySelector('.rows');
            if (rows) this.#resize.observe(rows);
        }
        // A chat opens empty and fills a moment later; the first rows to
        // arrive are a jump to the bottom, not a glide past all of them.
        const firstFill = this.#drawnRows === 0 && this.messages.length > 0;
        // By key: our own send confirmed under the server's stamp is no newer row.
        const newest = keyOf(this.messages[this.messages.length - 1]);
        const newer = newest !== this.#drawnNewest;
        const appended = newer && this.messages.length - this.#drawnRows <= 2;
        this.#drawnRows = this.messages.length;
        this.#drawnNewest = newest;
        const p = this.#place ?? { jump: false, glide: true, newer: false };
        p.jump ||= switched || firstFill;
        p.glide &&= appended;
        p.newer ||= newer;
        if (this.#place) return;
        this.#place = p;
        if (switched && this.chat) this.#focusOnOpen();
        else this.#focusForDraft();
        void this.#settle(el, p);
    }

    /**
     * Opening a chat puts the caret in the field at once (`ChatPage.qml`'s
     * `forceActiveFocus` on load), from the list, the picker, a key or a
     * link alike -- except at phone width or on a touch screen
     * (soft-keyboard.ts), where focusing pops the keyboard over the
     * conversation just opened; there the field waits to be
     * tapped, as the Qt client's phone rule has it. The composer's own
     * textarea renders a microtask after this element, so the focus waits
     * for it; the draft's caret rule (`#focusForDraft`) is folded in, so a
     * chat opened with a reply pending is not focused twice.
     */
    #focusOnOpen() {
        // A reply or an edit left pending in the chat asks for no keyboard on a touch screen.
        this.#focusForDraft(keyboardPops());
        this.focusComposer();
    }

    /**
     * A click in the feed on a desktop gives the caret back to the field: not
     * while messages are selected or text is, and not when the click was on
     * something that takes the focus or the press itself.
     */
    #refocus = (e: MouseEvent) => {
        if (!this.store || selection(this.store).count || hasTextSelection()) return;
        const takes = 'a, button, input, textarea, select, [contenteditable], video, audio, [role="button"], [tabindex]';
        if (e.composedPath().some((n) => n instanceof Element && n.matches(takes))) return;
        this.focusComposer();
    };

    /**
     * Backspace or Space -- or Enter while the field is empty -- pressed with
     * the focus on nothing that takes keys puts the caret back in the field,
     * at the end of what is there, and does nothing else. Not over a sheet, a menu or a
     * dialog (the shell's add-account sheet among them, `Ui.shellModal`),
     * not while messages are being selected, not on a phone.
     *
     * Any other character typed so starts the message: the caret goes into
     * the field and the key is let through, so the engine puts what it
     * types there, even with words picked out in a bubble. The
     * picked words go as the focus moves. A shortcut (Ctrl, Alt, Meta) is
     * left alone, so Ctrl+C still copies them; a dead key or an input
     * method's first key names no character and is left alone too. Only
     * Ctrl+V (Cmd+V) in a code block, which keeps the focus a click in the
     * feed gives the field elsewhere, moves the caret into the field and is
     * let through, so the paste lands there as the composer's own.
     */
    #onStrayKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.isComposing) return;
        const paste = (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'v' || e.key === 'V' || e.code === 'KeyV');
        if (!paste && (e.ctrlKey || e.metaKey || e.altKey)) return;
        const char = !paste && e.key !== ' ' && [...e.key].length === 1;
        if (!paste && e.key !== 'Backspace' && e.key !== ' ' && e.key !== 'Enter' && !char) return;
        const store = this.store;
        const composer = this.composer;
        if (!store || !this.chat || !composer || phoneLayout()) return;
        const ui = store.ui.state;
        // The shell's add-account sheet is not among the sheets, but covers the chat all the same.
        if (ui.sheets.length || ui.menu || ui.dialog || store.ui.shellModal || selection(store).count) return;
        let active: Element | null = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        const takes = 'a, button, input, textarea, select, [contenteditable], video, audio, [role="button"], [tabindex]';
        // A code block holds the focus for its Ctrl+A alone (styled.ts): typing still starts the message.
        if (active && active !== document.body && active.matches(takes) && !active.matches('pre.pre')) return;
        if (paste && !active?.matches('pre.pre')) return;
        // With a thread open beside the chat, the words are the thread's:
        // a reply picked in it, or one about to be, goes out in it.
        const pane = modules.threads && threads(store).pane && !this.#shared() ? this.renderRoot.querySelector('aim-thread-pane') : null;
        if (pane) {
            if (!char && !paste) e.preventDefault();
            pane.focusField();
            return;
        }
        if (e.key === 'Enter' && !composer.empty) return;
        if (!char && !paste) e.preventDefault();
        composer.focusAtEnd();
    };

    /** Whether text was selected when the selection was last read. */
    #hadText = false;
    /** A mouse button, a pen or a finger is down. */
    #pressing = false;
    /** The selection changed while it was down. */
    #changedInPress = false;

    /**
     * Words picked out and then let go of give the caret back to the field,
     * as a click in the feed does: a click on the picked words
     * themselves clears them only after its own click, which the feed's rule
     * (`#refocus`) saw still selected. Not mid-press, which is how a new
     * sweep starts and where the focus moving would end it: the press's
     * release decides, and only if nothing is selected by then. The rest is
     * `#takeCaret`'s: nothing over the chat, no other field holding the
     * focus, not on a phone.
     *
     * The selection is read once per press and once per change outside one,
     * never per event of a sweep: reading it walks every shadow root of the
     * page (`hasTextSelection`), and the engine fires selectionchange for
     * each movement of a drag, and for each key typed in a field. The focus
     * in a field that takes text means the change is the field's own caret,
     * and no words of the feed are selected.
     */
    #onSelectionChange = () => {
        if (this.#pressing) {
            this.#changedInPress = true;
            return;
        }
        this.#settleSelection();
    };

    #onPressStart = () => {
        this.#pressing = true;
        this.#changedInPress = false;
    };

    #onPressEnd = () => {
        this.#pressing = false;
        if (!this.#changedInPress) return;
        this.#changedInPress = false;
        this.#settleSelection();
    };

    /** Reads the selection; words of the feed gone since the last reading give the caret back. */
    #settleSelection() {
        const active = deepActiveElement();
        if (active?.matches('input, textarea, [contenteditable]:not([contenteditable="false"])')) {
            this.#hadText = false;
            return;
        }
        const now = hasTextSelection();
        const cleared = this.#hadText && !now;
        this.#hadText = now;
        if (cleared) setTimeout(() => this.#takeCaret(), 0);
    }

    /**
     * The caret back in the field, by the touch-screen rule above: for the
     * open chat's row picked again, which took the focus and switched
     * nothing, so `#focusOnOpen` never ran.
     *
     * Not while a sheet, a menu or a dialog is up: the click on a picture
     * that opens the media viewer bubbles on to the feed's `#refocus`, and
     * the caret taken back into the field would leave the viewer's arrow
     * keys dead until the reader clicked in it.
     */
    focusComposer() {
        const layerUp = () => {
            const ui = this.store?.ui.state;
            return !!ui && (ui.sheets.length > 0 || !!ui.menu || !!ui.dialog);
        };
        if (keyboardPops() || layerUp()) return;
        const composer = this.composer;
        if (!composer) return;
        void composer.updateComplete.then(() => {
            // Still the chat this was for, still on the page, and still nothing over it.
            if (this.composer === composer && composer.isConnected && !layerUp()) composer.focus();
        });
    }

    /**
     * Put the viewport where it belongs once the rows have drawn themselves.
     *
     * Each row is an element of its own and renders after this one's
     * `updated`, so the heights read here straight away would be those of
     * empty rows: a first page scrolled "to the bottom" of nothing, and a
     * page of older rows measured before it had pushed anything down. Their
     * updates are microtasks, so waiting on them costs no painted frame.
     */
    async #settle(el: HTMLElement, p: { jump: boolean; glide: boolean; newer: boolean }) {
        // Until a pass of waiting sees no newer update of this element: rows
        // it added meanwhile are still empty too.
        let seen: number;
        do {
            if (this.isUpdatePending) await this.updateComplete;
            seen = this.#updates;
            const rows = [
                ...el.querySelectorAll<LitElement>('aim-message-row, aim-call-log-row, aim-unreadable-row, aim-omemo-session-row, aim-service-row, aim-call-invite-row, aim-room-invite-row'),
            ];
            await Promise.all(rows.map((r) => r.updateComplete));
        } while (seen !== this.#updates || this.isUpdatePending);
        this.#place = null;
        if (this.#restore && this.#putBack(el, this.#restore)) return;
        const atTail = this.hist?.atTail ?? true;
        // A jump to a message is the reader's own instruction, and newer than
        // the chat's opening: a jump made straight after a switch lands with
        // the first rows, and is not taken to the bottom on the way.
        const target = this.#jumpTo ? el.querySelector<HTMLElement>(`[data-key="${this.#jumpTo}"]`) : null;
        const near = this.#jumpNear;
        this.#jumpTo = '';
        this.#jumpNear = false;
        const mark = this.#toNewMark && this.#newMark?.key ? el.querySelector<HTMLElement>('.newmark') : null;
        if (mark) this.#toNewMark = false;
        if (target) this.#hold = null;
        if (target && near) {
            // A row already in view leaves the feed where it is, held to
            // the bottom or not; one off screen is brought just inside.
            const before = el.scrollTop;
            revealIn(el, target, 'nearest');
            if (el.scrollTop !== before) {
                this.#pinned = false;
                this.#glideUntil = 0;
            }
        } else if (target) {
            this.#pinned = false;
            this.#glideUntil = 0;
            revealIn(el, target, 'center');
        } else if (mark && el.scrollHeight - mark.offsetTop > el.clientHeight) {
            // More unread than the viewport holds: the divider near the
            // top, the first unread under it, rather than the newest row.
            // With all of them in view the chat opens at the bottom as ever.
            this.#pinned = false;
            this.#glideUntil = 0;
            this.#hold = { key: '', mark: true, offset: 8, until: performance.now() + HOLD_MS };
            this.#placeHeld(el, true);
        } else if (p.jump) {
            // Opening a chat: the newest row, always, and held there while
            // the rows settle.
            this.#pin(el);
        } else if (this.#toBottom && this.messages.length && atTail) {
            // Held while our own message is still on its way back.
            if ((this.messages[this.messages.length - 1]?.timestamp ?? 0) > this.#sentAfter) {
                this.#toBottom = false;
                this.#sentAfter = 0;
            }
            this.#pin(el);
        } else if (this.#wasFollowing && atTail && p.newer) {
            // A new message glides in (rule 1: at the bottom, or typing an
            // answer up in the history); anything bigger is put in place,
            // since a glide still running when the next page lands aims at
            // a place that has moved. Either way the feed is then held to
            // the bottom, so a glide that aimed short is corrected as the
            // row settles. Only for a newer row: a redraw for anything else
            // -- a receipt, a reaction, the other side typing, a presence --
            // leaves the viewport where it is, and a reader typing an
            // answer up in the history stays up there until an answer comes.
            if (p.glide) {
                this.#glideUntil = performance.now() + 1500;
                ownScroll(el, 1500);
                el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
            } else this.#toEnd(el);
            this.#pinned = true;
        } else if (this.#pinned && atTail) {
            // Held: a page landing above, a redraw for a receipt -- back to
            // the bottom, not to the row that was at the top.
            this.#toEnd(el);
        } else if (this.#placeHeld(el)) {
            // The divider, or the row put back, where it was placed.
        } else if (this.#anchor) {
            // The row at the top went (a window read again, a retraction
            // from the store): the nearest row by time takes its place, so
            // the reader is not left wherever the shrunk content clamps
            // `scrollTop`.
            const row = el.querySelector<HTMLElement>(`[data-key="${this.#anchor.key}"]`) ?? nearestRow(el, this.#anchor.ts);
            if (row) el.scrollTop = row.offsetTop - this.#anchor.offset;
        }
        this.#onScroll();
    }

    /**
     * What this chat draws (state/chat-style.ts): its look -- the contact's
     * published one, Default (workspace, account, device) or its own.
     */
    #style(): ResolvedStyle {
        const store = this.store;
        if (store && this.chat) return chatStyles(store).styleFor(this.acc, this.chat);
        return deviceStyle();
    }

    /** The contact ("acc\njid") whose published look this chat may draw; '' for none. */
    #lookPeer = '';

    /** The open contact moved: the last one's published picture is no longer drawn here (libtacky stops fetching it). */
    #leaveLook(next: string) {
        if (this.#lookPeer && this.#lookPeer !== next && this.store) {
            const at = this.#lookPeer.indexOf('\n');
            profileStyles(this.store).hide(this.#lookPeer.slice(0, at), this.#lookPeer.slice(at + 1));
        }
        this.#lookPeer = next;
    }

    /** What is behind the conversation; a picture, or the pattern's tile, is its background image. */
    #wallpaper() {
        const st = this.#style();
        const kind = st.wallpaper;
        const image = kind === 'image' ? st.image : kind === 'pattern' ? this.tile : null;
        return html`<div
            class="wallpaper"
            data-kind=${kind}
            data-source=${st.source}
            style=${image ? `background-image: url("${image}")${st.blur && kind === 'image' ? `; filter: blur(${Math.round(st.blur * 24)}px); inset: -${Math.round(st.blur * 48)}px` : ''}` : nothing}
        ></div>${st.dim ? html`<div class="wallpaper-dim" style="opacity: ${st.dim}"></div>` : nothing}`;
    }

    /** The accent tokens this view wrote on itself for the chat's own accent, to take back. */
    #styleTokens: string[] = [];
    #styleKey = '';

    /**
     * A chat's own accent, on this column only: the chat side's twins
     * (`--chat-*`, views/chat-side.ts) as `accentTokens` gives them for the
     * theme in force, written on this element, so the conversation, its
     * header and composer take it and the rest of the window keeps the
     * app's. None written for the app's own. The pattern's tile follows.
     */
    #paintStyle = () => {
        const hex = this.chat ? this.#style().accent : null;
        const theme = currentTheme();
        const key = hex ? `${hex} ${theme}` : '';
        if (key === this.#styleKey) return;
        this.#styleKey = key;
        for (const k of this.#styleTokens) this.style.removeProperty(k);
        this.#styleTokens = [];
        if (hex) {
            for (const [k, v] of Object.entries(accentTokens(theme, hex))) {
                if (!k.startsWith('--chat-')) continue;
                this.style.setProperty(k, v);
                this.#styleTokens.push(k);
            }
        }
        this.toggleAttribute('own-accent', !!hex);
        this.#refreshTile();
    };

    /** The pattern's tile in force, an object URL (state/wallpaper-tile.ts); null until it is drawn. */
    @state() private tile: string | null = null;
    #tileKey = '';
    #palette: MutationObserver | null = null;
    #dpr: MediaQueryList | null = null;

    /**
     * Draw the tile again where the ink, the fill or the screen's scale changed. The
     * palette is CSS: a theme lands as <html data-theme>, an accent as
     * custom properties in <html style> (state/theme.ts, state/accent.ts),
     * which `#watchPalette` watches; the colours are read back as the
     * view resolves them, the chat side's twins included.
     */
    #refreshTile = () => {
        if (!this.isConnected || this.#style().wallpaper !== 'pattern') return;
        const cs = getComputedStyle(this);
        const ink = cs.getPropertyValue('--wallpaper-ink').trim();
        const fill = cs.getPropertyValue('--wallpaper-fill').trim();
        if (!ink || !fill) return;
        const scale = tileScale();
        const key = `${ink} ${fill}@${scale}`;
        if (key === this.#tileKey) return;
        this.#tileKey = key;
        const now = tileNow(ink, fill, scale);
        if (now) {
            this.tile = now;
            return;
        }
        void patternTile(ink, fill, scale).then((url) => {
            if (this.#tileKey === key) this.tile = url;
        });
    };

    #watchPalette() {
        this.#palette = new MutationObserver(() => {
            // A theme's change moves the chat's own accent's tokens too.
            this.#styleKey = '';
            this.#paintStyle();
            this.#refreshTile();
        });
        this.#palette.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
        this.#watchScale();
        // Back on the page: the palette may have changed while it was off.
        if (this.hasUpdated) this.#refreshTile();
    }

    /** A move to a screen of another scale: one media query for the scale in force, set again once it stops matching. */
    #watchScale = () => {
        this.#dpr?.removeEventListener?.('change', this.#onScale);
        this.#dpr = typeof matchMedia === 'function' ? matchMedia(`(resolution: ${globalThis.devicePixelRatio || 1}dppx)`) : null;
        this.#dpr?.addEventListener?.('change', this.#onScale);
    };
    #onScale = () => {
        this.#watchScale();
        this.#refreshTile();
    };

    #unwatchPalette() {
        this.#palette?.disconnect();
        this.#palette = null;
        this.#dpr?.removeEventListener?.('change', this.#onScale);
        this.#dpr = null;
        this.#tileKey = '';
    }

    override render() {
        if (!this.chat) {
            return html`${this.#wallpaper()}
                <div class="chat-col">
                    <header class="bare-bar" data-window-drag><aim-window-controls side="end"></aim-window-controls></header>
                    <div class="below">
                        <div class="blank"><p>${t('Pick a conversation to start reading.')}</p></div>
                    </div>
                </div>
                <slot name="column"></slot>`;
        }
        const self = isSelfChat(this.chat, this.acc);
        const secret = isSecret(this.chat);
        const name = self
            ? selfTitle(this.store, this.acc)
            : isPm(this.chat)
              ? pmNick(this.chat)
              : secret
                ? personName(this.store, this.acc, this.chat) || secretName(this.chat, this.store?.state.chats ?? [])
                : (this.#muxTitle(this.chat) ?? (personName(this.store, this.acc, this.chat) || shortJid(this.chat.jid)));
        const pane = modules.threads && this.store ? threads(this.store).pane : null;
        const threadsView = this.#threadsView();
        return html`
            ${this.#wallpaper()}
            <div class="chat-col">
            <header part="header" data-window-drag>
                <aim-window-controls side="start"></aim-window-controls>${this.#header(name, self)}<aim-window-controls side="end"></aim-window-controls>
            </header>
            <div class="below">
                ${threadsView && (!this.narrow || this.#threadsListOnly())
                    ? html`<aim-room-threads class="room-threads" .store=${this.store} .acc=${this.acc} .jid=${this.chat.jid}></aim-room-threads>`
                    : nothing}
                <div class="main">
                    ${threadsView && this.narrow ? this.#threadBar() : nothing}
                    ${this.#searchRow()}
                    ${this.store && !self && !this.chat.groupchat && !isMtproto(this.chat) && !secret
                        ? html`<aim-request-bar .store=${this.store} .acc=${this.acc} .jid=${this.chat.jid} .name=${name}></aim-request-bar>`
                        : nothing}
                    ${this.store && this.chat.groupchat && !isPm(this.chat)
                        ? html`<aim-voice-request-bar .store=${this.store} .acc=${this.acc} .jid=${this.chat.jid}></aim-voice-request-bar>`
                        : nothing}
                    ${this.store && this.chat.groupchat && !isPm(this.chat) && !this.chat.mux_room
                        ? html`<aim-room-call-bar .store=${this.store} .acc=${this.acc} .jid=${this.chat.jid}></aim-room-call-bar>`
                        : nothing}
                    ${this.store && isMtproto(this.chat)
                        ? html`<aim-e2e-bar .store=${this.store} .acc=${this.acc} .chat=${this.chat} .name=${name}></aim-e2e-bar>`
                        : nothing}
                    ${this.store && secret
                        ? buildProtocols(this.store).shut('otr') ? nothing : html`<aim-secret-bar .store=${this.store} .acc=${this.acc} .chat=${this.chat} .name=${name}></aim-secret-bar>`
                        : nothing}
                    ${this.#plainNotice()}
                    ${this.store && hasPins(this.store, this.acc, this.chat.jid)
                        ? html`<aim-pinned-bar .store=${this.store} .acc=${this.acc} .jid=${this.chat.jid} .chat=${this.chat} .messages=${this.messages}></aim-pinned-bar>`
                        : nothing}
                    <aim-call-notice .text=${this.callNotice} .acc=${this.acc} .jid=${this.chat.jid}></aim-call-notice>
                    <slot name="top"></slot>
                    <div
                        class="feed"
                        @pointerdown=${this.#sweep.down}
                        @mousedown=${this.#sweep.mousedown}
                        @message-press=${this.#sweep.press}
                        @click=${this.#sweep.click}
                        @selectstart=${this.#sweep.selectstart}
                    >
                        <div class="tops">
                            ${this.#plainCard()} ${this.#megolmOfferCard()}
                            ${this.store && !self && !isPm(this.chat) && !isMtproto(this.chat) && !secret
                                ? html`<aim-key-review-bar
                                      .store=${this.store}
                                      .acc=${this.acc}
                                      .jid=${this.chat.jid}
                                      .name=${name}
                                      ?room=${!!this.chat.groupchat}
                                  ></aim-key-review-bar>`
                                : nothing}
                            ${this.#olderPill()}
                        </div>
                        <div
                            class="scroll"
                            data-quiet-taps
                            @click=${this.#refocus}
                            @scroll=${this.#scrollListener}
                            @contextmenu=${this.#onFeedContextMenu}
                            @message-menu=${this.#onMessageMenu}
                            @toggle-select=${this.#onToggleSelect}
                            @toggle-select-file=${this.#onToggleSelectFile}
                            @goto-reply=${(e: CustomEvent<{ key: MsgKey }>) => {
                                const store = this.store;
                                if (!store) return;
                                // A pin's line: to the pinned message, as the pinned strip goes.
                                if (e.detail.key.startsWith(PIN_LINE)) {
                                    const ts = this.chat ? pinLineTarget(store, this.acc, this.chat.jid, e.detail.key) : 0;
                                    if (ts) store.history.gotoTimestamp(ts);
                                    return;
                                }
                                store.history.gotoReply(e.detail.key);
                            }}
                            @card-action=${this.#onCardAction}
                            @goto-forwarded=${this.#onRowAction}
                            @open-thread=${(e: CustomEvent<{ key: MsgKey }>) => {
                                const m = this.#find(e.detail.key);
                                if (this.store && m) void threads(this.store).open(m);
                            }}
                            @open-occupant=${this.#onOpenOccupant}
                            @open-encryption=${() => this.#openEncryption()}
                            @show-history=${(e: CustomEvent<{ key: MsgKey; disappeared: boolean }>) => {
                                if (this.store && this.chat) openMessageHistory(this.store, this.acc, this.chat.jid, e.detail.key, e.detail.disappeared);
                            }}
                            @shield-menu=${this.#onShieldMenu}
                            @swipe-reply=${this.#onSwipeReply}
                            @react=${this.#onReact}
                            @seen-readers=${this.#onSeenReaders}
                            @quick-action=${(e: CustomEvent<{ key: MsgKey; id: string }>) => {
                                if (this.store && this.chat)
                                    void pressAction(this.store, this.acc, this.chat.jid, e.detail.key, this.#find(e.detail.key), e.detail.id);
                            }}
                            @quick-response=${(e: CustomEvent<{ key: MsgKey; value: string; index: number }>) => {
                                if (this.store) void this.#quickResponse(this.store, e.detail.key, e.detail.value, e.detail.index);
                            }}
                            @retry-upload=${this.#onRowAction}
                            @restart-upload=${this.#onRowAction}
                            @restart-transfer=${this.#onRowAction}
                            @long-resend=${this.#onRowAction}
                            @unblock-sender=${() => {
                                if (this.store && this.chat) blocking(this.store).unblock(this.acc, this.chat.jid);
                            }}
                            @retry-message=${(e: CustomEvent<{ key: MsgKey }>) => {
                                const m = this.#find(e.detail.key);
                                if (this.store && this.chat && m) retry(this.store, this.acc, this.chat.jid, m);
                            }}
                            @edit-again=${(e: CustomEvent<{ key: MsgKey }>) => {
                                const m = this.#find(e.detail.key);
                                if (this.store && this.chat && m) drafts(this.store).edit(this.acc, this.chat.jid, m);
                            }}
                            @choose-file=${() => this.composer?.pickFiles()}
                            @cancel-download=${this.#onRowAction}
                            @save-attachment=${(e: CustomEvent<{ url: string; name: string }>) => {
                                if (this.store) void saveAttachment(this.store, e.detail);
                            }}
                            @choose-attachment=${(e: CustomEvent<{ url: string; name: string; mime: string }>) => {
                                if (this.store) void openOrSave(this.store, e.detail, this.acc);
                            }}
                            @accept-transfer=${this.#onRowAction}
                            @decline-transfer=${this.#onRowAction}
                            @cancel-transfer=${this.#onRowAction}
                            @wheel=${this.#unpinListener}
                            @touchmove=${this.#unpinListener}
                            @keydown=${this.#unpinListener}
                            @pointerdown=${this.#barDown}
                        >
                            <div class="rows">${this.#body()}</div>
                        </div>
                        <div class="floatday" aria-hidden="true"></div>
                        <div class="latest-slot"></div>
                    </div>
                    ${this.#pickBar()}
                    ${this.store && !self && !this.chat.groupchat && !isPm(this.chat) && !isMtproto(this.chat) && !secret
                        ? html`<aim-local-time-hint .store=${this.store} .acc=${this.acc} .jid=${this.chat.jid} .name=${name}></aim-local-time-hint>`
                        : nothing}
                    ${pane && this.wide ? nothing : this.#composer(name)}
                </div>
            ${pane ? this.#threadEdge() : nothing}
            ${pane
                ? html`<aim-thread-pane
                      .store=${this.store}
                      .uploads=${this.uploads}
                      .staged=${this.staged}
                      .transfers=${this.transfers}
                      .direct=${this.direct}
                      @retry-upload=${this.#onRowAction}
                      @restart-upload=${this.#onRowAction}
                      @cancel-download=${this.#onRowAction}
                      @cancel-transfer=${this.#onRowAction}
                      @restart-transfer=${this.#onRowAction}
                      @accept-transfer=${this.#onRowAction}
                      @decline-transfer=${this.#onRowAction}
                      @long-resend=${this.#onRowAction}
                      @goto-forwarded=${this.#onRowAction}
                      @shield-menu=${this.#onShieldMenu}
                      @save-attachment=${(e: CustomEvent<{ url: string; name: string }>) => {
                          if (this.store) void saveAttachment(this.store, e.detail);
                      }}
                      @choose-attachment=${(e: CustomEvent<{ url: string; name: string; mime: string }>) => {
                          if (this.store) void openOrSave(this.store, e.detail, this.acc);
                      }}
                      @pointerdown=${this.#toThread}
                      @focusin=${this.#toThread}
                      @thread-field=${this.#focusThreadField}
                  ></aim-thread-pane>`
                : nothing}
            </div>
            ${pane && this.wide ? this.#sharedComposer(name) : nothing}
            </div>
            <slot name="column"></slot>
        `;
    }

    /** The open chat is a room read as its threads (state/room-threads.ts): its list beside the feed. */
    #threadsView(): boolean {
        return !!(modules.threads && this.store && this.chat && roomThreads(this.store).active(this.acc, this.chat.jid));
    }

    /** On a phone, the room's threads list in the feed's place: no thread opened yet, or back from one. */
    #threadsListOnly(): boolean {
        return this.narrow && this.#threadsView() && roomThreads(this.store!).listShown(this.acc, this.chat!.jid);
    }

    /** On a phone, over a room's thread: back to the room's threads, and the thread's name. */
    #threadBar() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return nothing;
        const rt = roomThreads(store);
        const row = rt.currentRow(this.acc, chat.jid);
        const title = !rt.current(this.acc, chat.jid) ? t('General') : row ? threadTitle(row, t('Thread'), label) : t('Thread');
        return html`<div class="thread-bar">
            <button class="icon-btn" aria-label=${t('Threads')} title=${t('Threads')} @click=${() => rt.showList(this.acc, chat.jid)}>${icon('arrowBack', 20)}</button>
            <span class="thread-name">${title}</span>
        </div>`;
    }

    /** A press or the focus in the thread beside the chat: the one composer writes into it. */
    #toThread = () => {
        if (this.store && this.#shared()) threads(this.store).setTarget('thread');
    };

    /** A reply picked in the thread (thread-pane.ts `focusField`): the caret into the one composer, the thread's now. */
    #focusThreadField = () => {
        const store = this.store;
        if (!store || !this.#shared()) return;
        threads(store).setTarget('thread');
        void this.updateComplete.then(() => this.composer?.focusAtEnd());
    };

    /**
     * The one composer under the timeline and the thread on a wide window
     * (the owner, 2026-12-03): the thread's (state/threads.ts: its words,
     * reply and files) under the target chip "In thread: AUTHOR: WORDS"
     * while the thread is the target, else the chat's own. The chip's cross
     * and Escape on an empty field give it to the chat; a press in the
     * thread or a reply picked there, back to the thread. Each keeps what
     * was typed into it: switching swaps the field, it never mixes them.
     */
    #sharedComposer(name: string) {
        const store = this.store;
        if (!store) return nothing;
        const th = threads(store);
        const pane = th.pane;
        // Opened by itself while words were being typed here: offered, dimmed, the field still the chat's.
        if (pane && th.offered) {
            const take = () => {
                th.setTarget('thread');
                void this.updateComplete.then(() => this.composer?.focusAtEnd());
            };
            return html`<div class="shared-composer">
                <button class="thread-target offered" data-thread=${pane.thread} @click=${take}>
                    <span class="mark">${icon('reply', 16)}</span>
                    <span class="what">${t('Thread opened · write there')}</span>
                </button>
                ${this.#composer(name)}
            </div>`;
        }
        if (!pane || th.target === 'chat') return html`<div class="shared-composer">${this.#composer(name)}</div>`;
        const root = pane.root;
        const names = authors(store).names(pane.acc, pane.jid);
        const who = root ? (root.is_outgoing ? t('You') : authorOf(names, root.from_jid ?? '', root.nick)) : '';
        const words = root ? label(root).split('\n')[0] : '';
        const toChat = () => {
            th.setTarget('chat');
            void this.updateComplete.then(() => this.composer?.focusAtEnd());
        };
        return html`<div
            class="shared-composer"
            @keydown=${(e: KeyboardEvent) => {
                // Escape on an empty field (a reply or files take it first, in the composer): the chat's.
                if (e.key !== 'Escape' || e.defaultPrevented || !this.composer?.empty || th.text.trim() || th.tray.length) return;
                e.preventDefault();
                e.stopPropagation();
                toChat();
            }}
        >
            <div class="thread-target" data-thread=${pane.thread}>
                <span class="mark">${icon('reply', 16)}</span>
                <span class="what"
                    ><span class="label">${t('In thread:')}</span> ${who ? html`<b>${who}</b>` : nothing}${who && words ? ': ' : ''}${words}</span
                >
                <button class="drop" title=${t('Write in the chat')} aria-label=${t('Write in the chat')} @click=${toChat} @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        toChat();
                    }
                }}>
                    ${icon('close', 16)}
                </button>
            </div>
            ${threadComposer(store, this.staged)}
        </div>`;
    }

    // -- header ----------------------------------------------------------

    // The chat with oneself (STORAGE.md §6.3) is headed as a contact's is,
    // the contact being us: our name, our picture, and our address under it.
    /**
     * A MUX chat's title, as a room's header has it otherwise (the owner,
     * 2026-12-01: a channel's header is a room's): a text channel "# name",
     * its topic the line under it; a voice channel's chat its name; the
     * lobby the room's name. Null for any other chat.
     */
    #muxTitle(chat: ChatEntry): string | null {
        const store = this.store;
        if (!store || !chat.mux_room || !chat.groupchat) return null;
        const m = mux(store);
        const room = roomOf(chat.mux_room).toLowerCase();
        const roomName = m.roomName(this.acc, room);
        if (isLobby(chat)) return roomName;
        const jid = channelOfRow(chat);
        const ch = m.channel(this.acc, room, jid);
        const name = channelName(chat, roomName, ch);
        return isVoiceChat(chat, m.channels(this.acc, room)) ? name : `# ${name}`;
    }

    #header(name: string, self = false) {
        const store = this.store;
        const sel = store ? selection(store) : null;
        // Search and picked messages together, as Telegram has them: on a
        // wide window the picked messages' bar takes the header and the
        // search sits under it (`#searchRow`); on a phone the search keeps
        // the header and the bar is at the bottom (`#pickBar`).
        const searching = !!store && chatSearch(store).state.open;
        if (store && sel?.count && !this.narrow) return this.#selectionHeader(store);
        if (store && searching) return html`<aim-chat-search-bar .store=${store}></aim-chat-search-bar>`;
        const chat = this.chat!;
        if (store && isSecret(chat)) return this.#secretHeader(store, chat, name);
        // A room's private message is with an occupant, not a contact: no
        // presence line or devices, the room it is in under the nick instead.
        const pm = isPm(chat);
        const info = chat.groupchat ? t('Room info') : pm ? t('Room member') : t('Contact info');
        // A Telegram secret chat is the contact's: their picture, and the
        // chat's kind under the name (the bar under the header says the rest).
        const secret = isMtproto(chat);
        const plain = self || chat.groupchat || pm || secret;
        // A name its person chose and nobody vouched for: their address
        // leads the line under it, or a gateway network's mark stands
        // before it (state/stranger-name.ts).
        const hint = plain ? NO_HINT : strangerHint(store, this.acc, chat);
        // A Telegram secret chat's lock: its blue once set up, dim before.
        const tgReady = !secret || !store || !buildProtocols(store).shut('mtproto') && mtproto(store).info(this.acc, chat.jid).state === 'ready';
        const address = hint.address;
        // A guest's channel (views/guest.ts): no way back to a list it has
        // not got, no details, people, calls or encryption from an anonymous
        // session; the search stays.
        const guest = isGuestAccount(this.acc);
        return html`${guest
                ? nothing
                : html`<button class="tool back" title=${t('Back')} @click=${() => store?.closeChat()}>
                      ${icon('arrowBack', 20)}<span class="sr-only">${t('Back')}</span>
                  </button>`}
            <button class="who-button" data-window-drag-through title=${plain && !guest ? info : nothing} ?disabled=${guest} @click=${this.#openInfo}>
                <aim-avatar
                    .acc=${this.acc}
                    .jid=${secret ? mtprotoPeer(chat) : chat.jid}
                    .nick=${pm ? name : ''}
                    .name=${chat.mux_room ? name.replace(/^# /, '') : name}
                    ?room=${chat.groupchat}
                    .mark=${self ? selfMark(store) : ''}
                ></aim-avatar>
                <span class="who">
                    <span class="title">
                        ${strangerGlyph(hint)}<span class="name">${name}</span>
                        ${self ? presenceDot(this.#ownLine()) : plain ? nothing : presenceDot(this.#peerLine(chat))}
                    </span>
                    <span class="under"
                        >${self || secret
                            ? nothing
                            : this.#timerUnder(ephemeralMark(store, this.acc, chat), plain || !!this.#typingLine(chat) || !!this.#peerLine(chat).text)}${self
                            ? this.#selfLine()
                            : this.#strangerLine(
                                  address,
                                  this.#typingLine(chat) ??
                                      (chat.groupchat
                                          ? this.#roomLine(chat)
                                          : pm
                                            ? this.#pmLine(chat)
                                            : secret
                                              ? html`<span class="subject secret-line"
                                                    >${kindLock('telegram', 13, '', tgReady)} ${secretChatLabel(store ? mtproto(store).info(this.acc, chat.jid) : null)}</span
                                                >`
                                              : this.#presenceLine(chat)),
                              )}</span
                    >
                </span>
                <span class="sr-only">${info}</span>
                ${plain ? nothing : this.#presencePop(chat)}
            </button>
            ${store && sel?.count
                ? html`<span class="tools" data-window-drag>
                      <button class="pick-done" title=${t('Clear selection')} @click=${() => sel.clear()}>${t('Done')}</button>
                  </span>`
                : this.#chatTools(store, chat, guest)}`;
    }

    /** The header's tools: the lock, the calls, the people, the search, the details. */
    #chatTools(store: Store | null | undefined, chat: ChatEntry, guest: boolean) {
        return html`<span class="tools" data-window-drag>
                ${guest ? nothing : this.#lockButton()} ${guest ? nothing : this.#voiceButton(chat)}
                ${chat.groupchat && !guest ? (chat.mux_room ? this.#lobbyButton(chat) : this.#peopleButton(chat)) : nothing} ${guest ? nothing : this.#callButtons()}
                ${store
                    ? html`<button class="tool search" title=${t('Search this chat')} @click=${() => chatSearch(store).open()}>
                          ${icon('search', 18)}<span class="sr-only">${t('Search this chat')}</span>
                      </button>`
                    : nothing}
                ${guest
                    ? nothing
                    : html`<button class="tool" title=${t('Conversation details')} @click=${this.#details}>
                          ${icon('moreHoriz', 18)}<span class="sr-only">${t('Details')}</span>
                      </button>`}
            </span>`;
    }

    /**
     * A secret chat's header (Telegram's): the contact's picture, a padlock
     * before the name in its green, and under it where the OTR session
     * stands -- encrypted and how far verified, being set up, ended -- with
     * the device it is on. The padlock tool opens the verification (SMP and
     * the fingerprints); search and the menu (End, End and wipe) as any
     * chat's. No typing line, no presence popover, no calls: none of that
     * goes to a secret chat.
     */
    #secretHeader(store: Store, chat: ChatEntry, name: string) {
        const s = secretChats(store).session(this.acc, chat.jid);
        // Not in this build, or switched off: what the lock and the line said of a session holds no more, and there is none to verify.
        const none = buildProtocols(store).shut('otr');
        const line = none ? shutWords(store, 'otr') : secretStatusLine(s, name);
        const device = secretDevice(chat);
        // Green only once verified: an unverified session reads in the lock's yellow.
        const tone = none ? 'finished' : s.state === 'encrypted' ? (isVerified(s.trust) ? 'encrypted' : 'unverified') : s.state === 'finished' ? 'finished' : 'pending';
        return html`<button class="tool back" title=${t('Back')} @click=${() => store.closeChat()}>
                ${icon('arrowBack', 20)}<span class="sr-only">${t('Back')}</span>
            </button>
            <button class="who-button secret" data-window-drag-through title=${t('Contact info')} @click=${this.#openInfo}>
                <aim-avatar .acc=${this.acc} .jid=${personOf(chat)} .name=${name}></aim-avatar>
                <span class="who">
                    <span class="title"> ${kindLock('otr', 16, none ? t('Secret chat') : lockLabel(s.trust), !none)}<span class="name">${name}</span> </span>
                    <span class="subject secret-line secret-line--${tone}" data-state=${s.state} data-trust=${s.trust} title=${line}
                        >${line}${device ? html` <span class="device">· ${device}</span>` : nothing}</span
                    >
                </span>
                <span class="sr-only">${t('Contact info')}</span>
            </button>
            <span class="tools" data-window-drag>
                ${none ? nothing : html`<button
                    class="tool secret-verify"
                    title=${isVerified(s.trust) ? (touchWords() ? t('Verified; tap to see how') : t('Verified; click to see how')) : t('Verify this secret chat')}
                    @click=${() => store.ui.open('secret-verify', { acc: this.acc, jid: chat.jid })}
                >
                    ${icon(isVerified(s.trust) ? 'shieldCheck' : 'shieldQuestion', 18)}<span class="sr-only">${t('Verify')}</span>
                </button>`}
                <button class="tool" title=${t('Conversation details')} @click=${this.#details}>
                    ${icon('moreHoriz', 18)}<span class="sr-only">${t('Details')}</span>
                </button>
            </span>`;
    }

    /**
     * Who is typing (XEP-0085, `state/typing.ts`), in place of the line under
     * the name while anyone is: the dots and "typing…" in a 1:1 or a PM, the nicks
     * in a room, in the accent colour. The same one-line `.subject` box as
     * the presence, PM or room line it stands for, so the two take turns in
     * one place rather than one running into the other. Typing.ts ends it on
     * paused, active, inactive, gone, the typer's message or a minute's
     * silence.
     */
    #typingLine(chat: ChatEntry) {
        const text = this.store ? typingText(typing(this.store).who(this.acc, chat.jid), chat.groupchat) : '';
        return text ? html`<span class="subject typing-line" role="status">${typingDots()}${text}</span>` : null;
    }

    /**
     * Under a stranger's self-chosen name: their address first, then the
     * presence (or typing) line after a dot, the address giving way first,
     * down to its tail; the line alone for anyone else.
     */
    #strangerLine(address: string, line: unknown) {
        if (!address) return line;
        // The dot goes with the presence, so a narrow header that has room
        // for the address alone leaves no dot hanging after it.
        return html`<span class="subject stranger-line">${addressTag(address, 'addr--lead')}<span class="rest"
                ><span class="sep" aria-hidden="true">·</span>${line}</span
            ></span>`;
    }

    /**
     * Under a room's name: its subject, else "No topic set"
     * (`roomSubtitle`), never a member count (the owner, 2026-12-14). One
     * line, cut short with an ellipsis.
     */
    #roomLine(chat: ChatEntry) {
        // A destroyed room says so in place of what it was about.
        if (this.store && destroyedRooms(this.store).get(this.acc, chat.jid) && chat.room_state !== 'joined') {
            return html`<span class="subject room-line room-line--destroyed">${t('This room was deleted')}</span>`;
        }
        const about = this.store ? roomHeadcount(this.store).about(this.acc, chat.jid) : null;
        return html`<span class="subject room-line ${about?.subject.trim() ? '' : 'room-line--none'}">${roomSubtitle(about)}</span>`;
    }

    /**
     * Under a private message's nick: "Private message in {room}", the room
     * a link to its chat. Inside the header's button, so not a button of its
     * own: a click on it goes to the room and not to the occupant's page.
     */
    #pmLine(chat: ChatEntry) {
        const [before, after] = t('Private message in {room}').split('{room}');
        const go = (e: Event) => {
            e.stopPropagation();
            e.preventDefault();
            void this.store?.openChat(pmRoom(chat), this.acc);
        };
        return html`<span class="subject pm-line"
            >${before}<span
                class="room-link"
                role="link"
                tabindex="0"
                @click=${go}
                @keydown=${(e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && go(e)}
                >${pmRoomName(chat)}</span
            >${after}</span
        >`;
    }

    /**
     * Under a contact's name: their status text, or their show in words
     * (Online, Away, ... Offline), as ChatHeader.qml draws it -- not the
     * JID, which the popover carries. Until the
     * presence module has answered, the chat list row's show stands in.
     * No title: a native tooltip would rise over the devices popover and
     * hide its rows, and the popover says it all; the header
     * button keeps its title only where there is no popover (rooms, self).
     */
    /**
     * Under our own name in the chat with ourselves: our status as a
     * contact's is drawn (state/idle.ts personLine), our status (its dot on the name line), else our
     * availability alone (Online, Busy, Not available) -- never a last
     * seen, this device being in the chat. Offline while the account is
     * not connected. Live: ownPresence's changes redraw the view.
     */
    #selfLine() {
        const line = this.#ownLine();
        return html`<span class="subject presence self-line presence--${line.tone || 'off'}" data-line=${line.kind} title=${this.chat?.jid ?? nothing}
            >${line.text}</span
        >`;
    }

    /** Our own line's reading, for its words and for the dot on the name line. */
    #ownLine(): PersonLine {
        const store = this.store;
        const me = store ? ownPresence(store).of(this.acc) : null;
        const up = !!store && store.state.connState[this.acc] === 'connected';
        // The dot always: our own online indicator, grey while offline. The
        // show is the one we chose: being in the chat makes a peer online,
        // and passed for an away or extended away of ours it drew them green.
        const show = me && up ? me.show : 'offline';
        const engaged = up && (show === 'available' || show === 'chat');
        return { ...personLine(show, me?.status ?? '', 0, Date.now(), engaged), dot: true };
    }

    /** What the presence line last said, so the minute's check redraws only when it moved. */
    #seen: { chat: ChatEntry; show: string; status: string; text: string } | undefined;
    #minute: ReturnType<typeof setInterval> | undefined;

    #presenceLine(chat: ChatEntry) {
        const line = this.#peerLine(chat);
        return html`<span class="subject presence presence--${line.tone || 'off'} ${line.stale ? 'presence--stale' : ''}" data-line=${line.kind}>${line.text}</span>`;
    }

    /**
     * The contact's line's reading (state/idle.ts personLine): its words for
     * the presence line, its dot for the name line.
     * Read for the dot while someone types too, when the presence line
     * gives way to the typing one.
     */
    #peerLine(chat: ChatEntry): PersonLine {
        if (isOwnServer(this.acc, chat.jid)) return ownServerLine();
        const p = this.peer && this.peer.jid === chat.jid.toLowerCase() ? this.peer : null;
        // The header's own reading says offline while the session is not
        // sure yet; the row keeps the last known one then (state/last-presence.ts).
        const stale = !!chat.presence_stale && (!p || p.show === 'offline');
        const show = p && !stale ? p.show : (chat.presence ?? 'offline');
        // The idle time over the show, for the colour and, without a
        // status text, the words (XEP-0319, state/idle.ts).
        // The device used last leads (peer-presence.ts byLastInteraction), so
        // its idle time does, where the devices are known; typing or being in
        // the chat counts as online (XEP-0085).
        // A message of theirs newer than that brings it forward (heardIdle).
        const idle = heardIdle((p?.resources.length ? p.idleSince : 0) || (chat.idle_since ?? 0), chat.last_message);
        const engaged = !!this.store && typing(this.store).engaged(this.acc, chat.jid);
        // A gateway's contact not online: last seen as Telegram says it, in
        // our words and zone, in the colour of the show it comes with
        // (last-activity.ts).
        const gone = this.store && !engaged ? gatewaySeen(this.store, this.acc, chat.jid, show, p?.status ?? '', idle) : null;
        // Their status after the presence dot, else their last seen, else
        // the state alone (state/idle.ts personLine).
        const line = personLine(show, p?.status ?? '', idle, Date.now(), engaged, gone);
        this.#seen = { chat, show, status: p?.status ?? '', text: line.text + line.tone };
        // On the name line the dot is the online indicator, for every roster
        // contact and whatever the line says, offline grey; a gateway's
        // last-seen line keeps none. Settings' "Status dots" turns it
        // off here as in the chat list.
        return { ...line, stale, dot: showStatusDots(this.store) && (line.dot || (chat.source === 'roster' && !gone)) };
    }

    /**
     * The contact's devices, on hover or focus of the header, after a
     * tooltip's delay: the JID, then one line per resource as the contact
     * page's "Devices" has them too (views/device-rows.ts): the glyph, the
     * client's name with the resource tinted after it, when it was last
     * used. No dot and no state or status line per resource: the header's own
     * line says the contact's.
     * Nothing here is a control.
     */
    #presencePop(chat: ChatEntry) {
        const p = this.peer && this.peer.jid === chat.jid.toLowerCase() ? this.peer : null;
        const rows = p?.resources ?? [];
        return html`<span class="presence-pop" role="tooltip">
            <span class="pop-jid">${shownJid(chat.jid)}</span>
            ${rows.length
                ? rows.map((r) => html`<span class="res">${deviceRow(this.store, this.acc, chat.jid, r, chat.name)}</span>`)
                : isOwnServer(this.acc, chat.jid)
                  ? nothing
                  : html`<span class="res res--none">${showText('offline')}</span>`}
        </span>`;
    }

    /**
     * "%n selected", and what can be done to them, in words with how many
     * each takes: Forward, Copy, Delete (the owner, 2026-12-07); Cancel at
     * the end. The one message's own actions (Reply, Edit, View XML…) are
     * on its menu, not here. Copy stays when nothing picked has words to
     * copy, off, saying so. Where the header is tight the words give way
     * to the glyphs, the counts kept.
     * Every action ends the selection that offered it.
     */
    #selectionHeader(store: Store) {
        const sel = selection(store);
        const actions = this.#selectionActions(store);
        const find = (...ids: string[]) => actions.find((a) => ids.includes(a.id));
        const pill = (id: string, a: SelectionAction | undefined, word: string, glyph: Parameters<typeof icon>[0], n: number, off = '') =>
            html`<button class="tool pick-main ${id === 'forward' ? 'primary' : ''}" data-act=${a?.id ?? id} title=${a?.label ?? off} aria-label="${word} ${n}" ?disabled=${!a} @click=${() => a?.run()}>
                <span class="pick-glyph" aria-hidden="true">${icon(glyph, 18)}</span><span class="pick-word">${word}</span> <span class="pick-n">${n}</span>
            </button>`;
        const fwd = find('forward');
        const del = find('delete', 'delete-locally');
        return html`<span class="count sr-only" role="status">${tn('{n} selected', '{n} selected', sel.count)}</span>
            ${fwd ? pill('forward', fwd, t('Forward'), 'forwardTo', this.#forwardable(sel.rows).length) : nothing}
            ${pill('copy', find('copy'), t('Copy'), 'contentCopy', sel.copyable.length, t('No text to copy'))}
            ${del ? pill(del.id, del, del.id === 'delete' ? t('Delete') : t('Delete locally'), 'trash', sel.count) : nothing}
            <span class="pick-gap"></span>
            <button class="tool pick-cancel" title=${t('Clear selection')} @click=${() => sel.clear()}>${t('Cancel')}</button>`;
    }

    /** Whether the search is open over picked messages, which then share the screen. */
    #searchAndPicks(): boolean {
        const store = this.store;
        return !!store && chatSearch(store).state.open && selection(store).count > 0;
    }

    /** The search under the picked messages' header, on a wide window. */
    #searchRow() {
        if (this.narrow || !this.#searchAndPicks()) return nothing;
        return html`<div class="search-row"><aim-chat-search-bar .store=${this.store!}></aim-chat-search-bar></div>`;
    }

    /**
     * The picked messages' bar at the bottom, on a phone with the search
     * open in the header; the input bar and what goes with it step aside
     * (`.pick-bar ~ *`) until the selection is cleared.
     */
    #pickBar() {
        const store = this.store;
        if (!this.narrow || !store || !selection(store).count) return nothing;
        return this.#actionsPanel(store);
    }

    /**
     * On a phone, the picked messages' panel floating at the bottom in the
     * input bar's place: Delete, round, at the start; how many are picked in a
     * pill in the middle; Forward, round, at the end -- each faint where it
     * cannot act on these; Copy, round, halfway between the count and Forward.
     * The chat's header keeps its place, Done at its end; the rest is on a
     * long press.
     */
    #actionsPanel(store: Store) {
        const sel = selection(store);
        const actions = this.#selectionActions(store);
        const del = actions.find((a) => a.id === 'delete' || a.id === 'delete-locally');
        const fwd = actions.find((a) => a.id === 'forward');
        const copy = actions.find((a) => a.id === 'copy');
        const round = (cls: string, a: SelectionAction | undefined, glyph: Parameters<typeof icon>[0], label: string) =>
            html`<button class="tool pick-round ${cls}" title=${a?.label ?? label} ?disabled=${!a} @click=${() => a?.run()}>
                ${icon(glyph, 22)}<span class="sr-only">${a?.label ?? label}</span>
            </button>`;
        return html`<div class="pick-bar pick-panel">
            <div class="pick-float">
                ${round('pick-delete', del, 'trash', t('Delete…'))}
                <span class="pick-spacer"></span>
                <span class="pick-pill count" role="status">${tn('{n} selected', '{n} selected', sel.count)}</span>
                ${round('pick-copy', copy, 'contentCopy', t('No text to copy'))}
                ${round('pick-forward', fwd, 'forward', t('Forward…'))}
            </div>
        </div>`;
    }

    /**
     * What the picked messages offer, in the bar's order (`#selectionHeader`)
     * and on a right click on the feed's empty space while messages are
     * picked (`#onFeedContextMenu`).
     */
    #selectionActions(store: Store): SelectionAction[] {
        const sel = selection(store);
        const lone = sel.lone;
        const chat = this.chat!;
        const act = (fn: (m: Message) => void) => () => {
            const m = sel.lone;
            sel.clear();
            if (m) fn(m);
        };
        const out: SelectionAction[] = [];
        if (lone && !lone.retracted) out.push({ id: 'reply', label: t('Reply'), icon: 'reply', run: act((m) => drafts(store).replyTo(this.acc, chat.jid, m)) });
        if (lone && canEdit(lone)) out.push({ id: 'edit', label: t('Edit'), icon: 'edit', run: act((m) => drafts(store).edit(this.acc, chat.jid, m)) });
        if (lone && offersRetry(store, this.acc, chat, lone)) out.push({ id: 'retry', label: t('Retry'), icon: 'refresh', run: act((m) => retry(store, this.acc, chat.jid, m)) });
        if (lone && canResendPlain(store, this.acc, chat, lone)) {
            out.push({
                id: 'plain',
                label: t('Send without encryption…'),
                icon: 'lockOpen',
                run: act((m) => void confirmResendPlain(store, this.acc, chat.jid, m)),
            });
        }
        if (lone) out.push({ id: 'xml', label: t('View XML'), icon: 'code', run: act((m) => viewXml(store, this.acc, chat.jid, m)) });
        if (this.#forwardable(sel.rows).length) {
            out.push({
                id: 'forward',
                label: t('Forward…'),
                icon: 'forwardTo',
                run: () => {
                    const rows = this.#forwardable(sel.rows);
                    // A message picked file by file forwards those files
                    // alone, and is shown so in the preview.
                    const files = pickedFiles(sel, rows);
                    const shown = rows.map((m) => sel.narrowed(m));
                    sel.clear();
                    store.ui.open('forward', {
                        acc: this.acc,
                        chat: chat.jid,
                        messageKey: keyOf(rows[0]),
                        keys: rows.map((m) => keyOf(m)),
                        files,
                        encryptedFiles: shown.filter(carriesEncryptedFile).length,
                        preview: forwardPreview(store, this.acc, chat.jid, shown),
                    });
                },
            });
        }
        // The words of the picked: none among files and stickers alone.
        const copyable = sel.copyable;
        if (copyable.length) out.push({ id: 'copy', label: t('Copy'), icon: 'contentCopy', run: () => void sel.copy(copyable) });
        // Last, one Delete… for all the picked as on the bubble's menu: for
        // everyone retracts ours among them, on this device deletes them all;
        // none of ours, the plain Delete locally. One button, since two bins
        // side by side are taken for each other.
        // A message picked file by file loses those files on
        // this device only, so it never offers Delete for everyone.
        const rows = sel.rows;
        const ours = rows.some((m) => !sel.filesOf(keyOf(m)) && canDelete(m));
        if (ours || rows.some(deletableLocally)) {
            out.push({
                id: ours ? 'delete' : 'delete-locally',
                label: ours ? t('Delete…') : t('Delete locally'),
                icon: 'trash',
                run: () => {
                    const files = pickedFiles(sel, rows);
                    sel.clear();
                    void chooseDelete(store, this.acc, chat, rows, files);
                },
            });
        }
        return out;
    }

    /**
     * A right click on the feed's empty space while messages are picked: the bar's
     * actions as a menu, Copy and Forward first, then Clear selection. A
     * right click on a bubble is the message's own menu (message-row.ts).
     * Not `defaultPrevented`: the desktop shell cancels every contextmenu
     * in the capture phase, before this hears it (empty-space.ts).
     */
    #onFeedContextMenu = (e: MouseEvent) => {
        const store = this.store;
        if (!store || !this.chat || !selection(store).count) return;
        if (e.composedPath().some((n) => n instanceof Element && n.getAttribute('data-testid') === 'message-bubble')) return;
        e.preventDefault();
        const actions = this.#selectionActions(store);
        const first = ['copy', 'forward'];
        const items: MenuItem[] = [...first.flatMap((id) => actions.filter((a) => a.id === id)), ...actions.filter((a) => !first.includes(a.id))].map(
            (a) => ({ label: a.label, icon: a.icon, run: a.run, ...(a.id === 'delete-locally' || a.id === 'delete' ? { separator: true, danger: true } : {}) }),
        );
        items.push({ label: t('Clear selection'), icon: 'close', separator: true, run: () => selection(store).clear() });
        store.ui.menu({ x: e.clientX, y: e.clientY, items });
    };

    /** Back to a forward's original: its chat opened (when another) and the row landed on. */
    async #gotoForwarded(chat: string, ts: number) {
        const store = this.store;
        if (!store) return;
        if (chat !== this.chat?.jid) await store.openChat(chat);
        store.history.gotoTimestamp(ts, 'local');
    }

    /** The picked messages a forward can carry, oldest first: not the retracted, not a call, nor one too large to read. */
    #forwardable(rows: readonly Message[]): Message[] {
        // Nothing leaves a Telegram secret chat.
        if (isMtproto(this.chat) || isSecret(this.chat)) return [];
        return rows.filter((m) => !m.retracted && !isTooLarge(m) && selectable(m)).sort((a, b) => a.timestamp - b.timestamp);
    }

    // -- the feed --------------------------------------------------------

    #body() {
        // A file going into a thread is drawn in its pane (thread-pane.ts).
        const uploading = this.uploads.filter((u) => u.chat === this.chat?.jid && (u.acc ?? this.acc) === this.acc && !u.thread);
        if (!this.messages.length && !uploading.length) {
            if (this.hist?.loadingOlder) return nothing;
            return html`<div class="blank"><p>${t('No messages here yet.')}</p></div>`;
        }
        const store = this.store;
        const chat = this.chat!;
        const names = store ? authors(store).names(this.acc, chat.jid) : NO_AUTHORS;
        const feed = feedContext(store, this.acc, chat.jid, chat.groupchat, names, this.hist, this.#againLit);
        const { ownName } = feed;
        const sel = store ? selection(store) : null;
        const selecting = !!sel?.count;
        // The gutter's faces are always drawn: with "Show profile styles" off they are initials (Avatars.setDecor).
        const avatars = !!store;
        // The stickers in view, for a reply to one to say so.
        const stickerRows = new Set(this.messages.filter((m) => m.sticker).map((m) => keyOf(m)));
        // What a reply answers, where this page holds it: its quote reads a file from the row.
        const byKey = rowsByKey(this.messages);
        const th = store ? threads(store) : null;
        const newMark = this.#newMark?.key ?? '';
        // The chat's encryption is on: a row in the clear in it is drawn red
        // (message-row.ts `exposed`).
        const secret = this.#lockOn() === true;
        // The row whose XEP-0439 responses are pressable; older rows' are dimmed.
        const editing = store ? drafts(store).get(this.acc, chat.jid).editing : '';
        const responding = respondingRow(this.messages, chat.groupchat, this.hist?.atTail ?? true);
        // Each piece of the feed with its key (`#keyed`).
        const out: [string, unknown][] = [];
        const keys = new Set<string>();
        const put = (key: string, tpl: unknown) => {
            // A key twice (never, from one store) must still be two keys.
            let k = key;
            for (let n = 2; keys.has(k); n++) k = `${key}#${n}`;
            keys.add(k);
            out.push([k, tpl]);
        };
        let lastDay = '';
        // The backend's row for a file the page uploaded, while the page's
        // own row still stands for it (`Store.#uploadLanded`): one bubble
        // for the one file, not two.
        const shown = uploading.some((u) => u.url) ? this.messages.filter((m) => !standsFor(uploading, m)) : this.messages;
        // A message pinned for both or for everyone: a line where it was pinned (issue #176).
        const list = this.store && chat ? withPinLines(this.store, this.acc, chat, shown) : shown;
        // Who our own rows are from, for the pending rows' gutter: as the
        // last of them has it, so the gutter is the one the sent row will have.
        let lastOwn: Message | undefined;
        // A logged call is no such row: its from_jid says nothing of ours.
        for (let i = list.length - 1; i >= 0 && !lastOwn; i--) if (list[i]!.is_outgoing && list[i]!.content?.type !== 'call') lastOwn = list[i];
        const ownFrom = lastOwn ? (lastOwn.from_jid ?? '') : this.acc;
        let lastTheirs: Message | undefined;
        for (let i = list.length - 1; i >= 0 && !lastTheirs; i--) {
            const r = list[i]!;
            if (!r.is_outgoing && r.content?.type !== 'call' && r.content?.type !== 'unreadable' && !isNotice(r)) lastTheirs = r;
        }
        const theirFrom = lastTheirs ? (lastTheirs.from_jid ?? '') : chat.jid;
        // Matrix end-to-end encryption switched on (experimental): its key pill and its shields.
        const matrixOn = !!store && matrixChats(store).enabled;
        for (let i = 0; i < list.length; i++) {
            const m = list[i]!;
            const day = asDate(m.timestamp).toDateString();
            if (day !== lastDay) {
                lastDay = day;
                put(`day:${day}`, html`<div class="daybreak"><span>${dayLabel(m.timestamp)}</span></div>`);
            }
            const mk = keyOf(m);
            if (newMark && mk === newMark) {
                put('new', html`<div class="newmark" role="separator"><span>${t('New messages')}</span></div>`);
            }
            // A call that ended is a bubble on the side of whoever placed it,
            // with its own glyph to ring back; none of a
            // message's trimmings. A room keeps the centred line, with no
            // jid: there is nobody to ring back.
            if (m.content?.type === 'call') {
                // The pictures' column where a message on the call's side
                // has one -- message-row.ts draws it for a row that says who
                // sent it -- so the bubble lines up with its neighbours: ours
                // as our rows have it, theirs as their rows do.
                const gutter = avatars && !!(messageCall(m)?.direction === 'out' ? ownFrom : theirFrom);
                put(
                    `m:${keyOf(m)}`,
                    html`<aim-call-log-row
                        data-key=${keyOf(m)}
                        data-ts=${m.timestamp}
                        .message=${m}
                        .jid=${chat.groupchat || (this.store ? this.store.reachOf(chat, this.acc) : callReach(chat, this.acc)) === 'no' ? '' : chat.jid}
                        ?busy=${this.#busy()}
                        ?gutter=${gutter}
                        ?room=${chat.groupchat}
                    ></aim-call-log-row>`,
                );
                continue;
            }
            // A Matrix message whose room key has not come yet: a pill that
            // waits for it, and turns into the message itself when the key
            // arrives (libtacky decrypts the row in place, an <Edited>).
            if (m.unreadable === 'matrix_key') {
                put(
                    `m:${m.timestamp}`,
                    html`<aim-matrix-utd-row
                        data-ts=${m.timestamp}
                        .message=${m}
                        .store=${store ?? null}
                        .acc=${this.acc}
                        .chat=${chat.jid}
                        ?room=${chat.groupchat}
                    ></aim-matrix-utd-row>`,
                );
                continue;
            }
            // An invitation to a room: a card with Join and Decline
            // (rows/room-invite-row.ts), in the inviter's chat for a direct
            // one, in room?join for a relayed one.
            if (m.content?.type === 'invite' && m.content.room && !m.retracted) {
                const by = (m.content.inviter ?? '').split('/')[0] ?? '';
                const room = m.content.room.toLowerCase();
                const named = store?.state.chats.find((c) => c.groupchat && roomOf(c.jid).toLowerCase() === room)?.name ?? '';
                put(
                    `m:${keyOf(m)}`,
                    html`<aim-room-invite-row data-key=${keyOf(m)} data-ts=${m.timestamp} .message=${m} .store=${store ?? null} .acc=${this.acc} .chat=${chat.jid} .roomName=${named} .inviter=${by ? (by === chat.jid && chat.name ? chat.name : this.#memberName(by)) : ''}></aim-room-invite-row>`,
                );
                continue;
            }
            // A group call's invitation: a card with Join (rows/call-invite-row.ts).
            if (m.content?.type === 'call_invite' && !m.retracted) {
                const by = (m.content.inviter ?? '').split('/')[0] ?? '';
                put(
                    `m:${keyOf(m)}`,
                    html`<aim-call-invite-row data-key=${keyOf(m)} data-ts=${m.timestamp} .message=${m} .store=${store ?? null} .acc=${this.acc} .chat=${chat.jid} .inviter=${by ? (by === chat.jid && chat.name ? chat.name : this.#memberName(by)) : ''}></aim-call-invite-row>`,
                );
                continue;
            }
            // A day's run of messages this device could not read: one muted
            // pill, like the day heading, that says why when tapped.
            if (m.unreadable === 'run' || m.content?.type === 'unreadable') {
                put(
                    `m:${keyOf(m)}`,
                    html`<aim-unreadable-row
                        data-key=${keyOf(m)}
                        data-ts=${m.timestamp}
                        .message=${m}
                        .store=${store ?? null}
                        .acc=${this.acc}
                        .chat=${chat.jid}
                        ?room=${chat.groupchat}
                    ></aim-unreadable-row>`,
                );
                continue;
            }
            // A members-only room's change in who belongs:
            // a centred line, the same change of several people close
            // together on one ("Anna, Bob and 3 others joined").
            if (m.content?.type === 'muc_membership') {
                const kind = m.content.kind ?? '';
                const names = [this.#membershipName(m)];
                // Only the kinds worded together are grouped: an unknown one stands alone with its own body.
                while (kind === 'joined' || kind === 'left' || kind === 'removed' || kind === 'banned') {
                    const n = list[i + 1];
                    if (
                        !n ||
                        n.content?.type !== 'muc_membership' ||
                        n.content.kind !== kind ||
                        n.timestamp - m.timestamp > MEMBERSHIP_GROUP_US ||
                        asDate(n.timestamp).toDateString() !== day
                    )
                        break;
                    names.push(this.#membershipName(n));
                    i++;
                }
                put(
                    `m:${keyOf(m)}`,
                    html`<aim-service-row
                        data-key=${keyOf(m)}
                        data-ts=${m.timestamp}
                        .message=${m}
                        .actor=${names[0] ?? ''}
                        .names=${names}
                    ></aim-service-row>`,
                );
                continue;
            }
            // A network's word about the chat (a gateway's pin, timer,
            // screenshot ...; a Telegram secret chat's own): a centred line.
            if (isService(m)) {
                const app = m.content?.type === 'webxdc_info';
                // Sent by somebody the reader hid in this room: no line.
                if (app && chat.groupchat && store && fromHidden(store, this.acc, chat.jid, { is_outgoing: m.content?.own === true, nick: m.content?.nick ?? '', occupant_id: m.content?.occupant_id ?? '' })) continue;
                // A disappearing-messages notice names who set the timer in `by`.
                const by = m.content?.type === 'ephemeral_timer' && m.content.by !== 'me' ? (m.content.by ?? '') : '';
                const actor = m.content?.actor || by || (chat.groupchat ? '' : m.from_jid ?? '');
                const bare = actor.split('/')[0] ?? '';
                const via = this.#gateway();
                put(
                    `m:${keyOf(m)}`,
                    html`<aim-service-row
                        data-key=${keyOf(m)}
                        data-ts=${m.timestamp}
                        .message=${m}
                        .actor=${app
                            ? infoActor(m, chat, (jid) => this.#memberName(jid), (nick) => authorOf(names, `${roomOf(chat.jid)}/${nick}`, nick))
                            : serviceActor(m, chat, (jid) => this.#memberName(jid))}
                        ?own=${!!bare && bare === this.acc}
                        .network=${via ? gatewayName(via) : ''}
                    ></aim-service-row>`,
                );
                continue;
            }
            // libtacky's notice that an OMEMO 0.3 session began with a
            // device: a line about the chat, drawn as the unreadable pill is.
            if (isNotice(m)) {
                const who = omemoSession(m)?.jid ?? '';
                put(
                    `m:${keyOf(m)}`,
                    html`<aim-omemo-session-row
                        data-key=${keyOf(m)}
                        data-ts=${m.timestamp}
                        .message=${m}
                        .store=${store ?? null}
                        .acc=${this.acc}
                        .chat=${chat.jid}
                        ?room=${chat.groupchat}
                        .name=${who === chat.jid && chat.name ? chat.name : this.#memberName(who)}
                    ></aim-omemo-session-row>`,
                );
                continue;
            }
            const from = m.from_jid ?? '';
            const next = list[i + 1];
            // The foot of a run of one sender's messages carries the picture.
            // A pending upload of ours comes after the last row and continues its run.
            const runEnd = next
                ? next.content?.type === 'call' ||
                  next.content?.type === 'call_invite' ||
                  next.content?.type === 'invite' ||
                  next.content?.type === 'unreadable' ||
                  isNotice(next) ||
                  (next.from_jid ?? '') !== from
                : !(uploading.length && m.is_outgoing && from === ownFrom);
            // Our own face in a room is the account's picture, not one the
            // room's presence may lack a hash for; the colour stays the
            // nick's.
            const ownInRoom = chat.groupchat && m.is_outgoing;
            put(
                `m:${mk}`,
                messageRow(feed, m, {
                    transfers: this.#transfersOf(m),
                    direct: transferOf(this.direct, m) ?? null,
                    fileGone: uploadGone(this.goneFiles, m),
                    contactKnown: m.content?.type === 'contact' && !!store?.state.roster.some((r) => r.jid === m.content?.jid),
                    local: localShotsOf(this.localShots, m),
                    // Nobody we have a name for in a 1:1 chat: the chat's own, as the header has it.
                    author: rowAuthor(names, !chat.groupchat && !m.is_outgoing && !m.nick && chat.name ? { ...m, nick: chat.name } : m, chat.groupchat, ownName),
                    forwardAuthor: this.#forwardAuthor(m, names),
                    avatarJid: avatars ? (ownInRoom ? this.acc : from) : '',
                    avatarNick: ownInRoom ? nickOf(from) || m.nick || '' : '',
                    showAvatar: runEnd,
                    threadFooter: th ? this.#threadFooter(th.summaryFor(m), names) : null,
                    selected: sel?.has(mk) ?? false,
                    selecting,
                    pickedFiles: sel?.filesOf(mk) ?? null,
                    replySticker: !!replyKey(m) && stickerRows.has(replyKey(m)),
                    replyTarget: (replyKey(m) && byKey.get(replyKey(m))) || null,
                    senderTrust: this.#senderTrust(chat, m),
                    senderDevice: this.#senderDevice(chat, m),
                    weakDevices: this.#weakDevices(chat, m),
                    exposed: secret && !sealedRow(m),
                    matrixUi: matrixOn,
                    seenBy: this.#seenBy,
                    leftOut: m.omemo_left_out?.length ? m.omemo_left_out.map((j) => this.#memberName(j)) : NO_NAMES,
                    pressed: store && m.is_outgoing && m.actions?.length ? this.#pressed(store, chat, m) : '',
                    liveResponses: m === responding,
                    canEditAgain: editing !== mk,
                }),
            );
        }
        // Last, and always: an upload has no timestamp to sort by yet, and it
        // is by definition the newest thing in the chat.
        uploading.forEach((u, i) => {
            put(
                `up:${u.id}`,
                html`<aim-message-row
                    .upload=${u}
                    .author=${chat.groupchat ? authorOf(names, ownFrom) : ownName}
                    .avatarAcc=${this.acc}
                    .avatarJid=${avatars ? (chat.groupchat ? this.acc : ownFrom) : ''}
                    .avatarNick=${chat.groupchat ? nickOf(ownFrom) : ''}
                    ?showAvatar=${i === uploading.length - 1}
                ></aim-message-row>`,
            );
        });
        return this.#keyed(out);
    }

    /**
     * The feed's pieces by their keys, so a row stays the element it was
     * wherever the rows around it move. Drawn by place, a catch-up's page
     * swapped in (history.ts `#swapIn`: rows the sync stored come in between
     * the ones shown, older ones go from the top) would hand every row after
     * the first change another message, and the feed would blink during a sync.
     */
    #keyed(out: [string, unknown][]) {
        return repeat(
            out,
            (e) => e[0],
            (e) => e[1],
        );
    }

    /** Who a forward's header names (`forwardedFrom`): the person's name, "You", a room's nick, else the JID. */
    #forwardAuthor(m: Message, names: Record<string, string>): string {
        if (!m.forward_from) return '';
        return forwardedFrom(this.store, this.acc, m, names);
    }

    /** What each row was last handed of `transfers`, by message (`rowTransfers`). */
    #rowTransfers = new WeakMap<object, Record<string, Transfer>>();

    /**
     * A row's own files' transfers, the same record while they do not move:
     * a tick of one download redraws its row, not the feed. The url is the row's `#urlOf`: its own, or the one a
     * finished direct transfer named.
     */
    #transfersOf(m: Message): Record<string, Transfer> {
        const files = messageAttachments(m);
        const direct = files.length ? transferOf(this.direct, m)?.url ?? '' : '';
        return rowTransfers(this.#rowTransfers, m, files.map((a) => a.url || direct), this.transfers);
    }

    /** "You" for our own words, else the name tacky resolved, else the JID. */
    /** The footers last handed to the rows, by thread, so an unchanged one is the same object. */
    #footers = new Map<string, ThreadFooter>();

    /**
     * A root's thread footer (`threads(store).summaryFor`), its repliers
     * named for their faces' initials: a contact's or an occupant's name as
     * `author get` has it, else the nick or the JID's node.
     */
    #threadFooter(f: ThreadSummary | null, names: Record<string, string>): ThreadFooter | null {
        if (!f) return null;
        const footer: ThreadFooter = {
            count: f.count,
            lastTs: f.lastTs,
            repliers: f.repliers.map((jid) => ({ jid, name: knownName(names, jid) || nickOf(jid) || shortJid(jid) })),
        };
        const was = this.#footers.get(f.thread);
        if (was && JSON.stringify(was) === JSON.stringify(footer)) return was;
        this.#footers.set(f.thread, footer);
        return footer;
    }

    /**
     * "Loading", "Offline" -- a page asked with the session down is buffered,
     * not travelling, so a spinner would claim progress it is not making --
     * or the error with Retry. Gone once the archive has run dry.
     */
    #olderPill() {
        const h = this.hist;
        if (!h || !this.store) return nothing;
        // A channel out of our sight: its archive is not ours to ask any more, which is no failure.
        const failed = !!h.loadError && !this.chat?.mux_ended;
        // A page that waits for the network says Offline, never an error.
        if (h.olderExhausted || (!h.loadingOlder && !failed && !(h.offlineWait && !h.online))) {
            // No network: said here on a phone, where the list's account
            // line is not beside the chat (`.older.net`, hidden wider).
            if (this.store.state.connState[this.acc] !== 'offline') return nothing;
            return html`<div class="older net" role="status"><span class="why">${t('Waiting for network')}</span></div>`;
        }
        const text = failed ? historyErrorText(h.loadError) : h.online ? t('Loading') : t('Offline');
        const retry = () => this.store?.history.retry();
        return html`<div class="older" role="status">
            ${h.loadingOlder && h.online && !failed ? html`<span class="spinner"></span>` : nothing}
            <span class="why">${text}</span>
            ${failed ? html`<button class="retry" @click=${retry}>${t('Retry')}</button>` : nothing}
        </div>`;
    }

    /**
     * Scrolling up and a jump both leave the newest message a long way back
     * by hand. What arrived meanwhile sits on the button as a badge, and in
     * its accessible name; shortened past 999 (countText), as the chat list has it.
     */
    #latestButton() {
        const h = this.hist;
        if (!h || !this.store || !this.messages.length) return nothing;
        if (h.atTail && this.atBottom) return nothing;
        // What arrived while up in the history; a muted chat's in grey, as
        // its row's badge in the list and Telegram's arrow have it.
        return latestArrow({ n: this.unseen, muted: isMuted(this.chat ?? undefined), back: this.#returns.length > 0, onClick: this.#onArrow });
    }

    /** The keys of the unread mentions the "@" went to in this chat (state/mention-jump.ts). */
    #mentionsSeen = new Set<string>();
    #mentionsOf = '';

    /**
     * Telegram's "@" over the feed while a room has unread mentions (the
     * user, 2026-11-30): how many on it, a press the next one, a right-click
     * or a long press "Mark all mentions as read". Above the arrow when the
     * arrow is there.
     */
    #mentionsButton() {
        const chat = this.chat;
        const n = Number(chat?.unread_mentions) || 0;
        if (!chat || !this.store || !n) return nothing;
        if (this.#mentionsOf !== `${this.acc}\n${chat.jid}`) {
            this.#mentionsOf = `${this.acc}\n${chat.jid}`;
            this.#mentionsSeen.clear();
        }
        const label = tn('{n} unread mention, go to the next', '{n} unread mentions, go to the next', n);
        const raised = !(this.hist?.atTail && this.atBottom);
        return html`<button
            class="latest mentions ${raised ? 'raised' : ''}"
            title=${label}
            aria-label=${label}
            @click=${this.#onMentions}
            @contextmenu=${this.#onMentionsMenu}
        >
            ${icon('atSign', 22)}<span class="badge ${isMuted(chat) ? 'badge--muted' : ''}" aria-hidden="true">${countText(n)}</span>
        </button>`;
    }

    #onMentions = async () => {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        // A message a correction named us in, unread again, is counted
        // with the mentions (libtacky 1.5.0, `mention`; a late or rewritten
        // one is not, #287): the oldest such row drawn first, where it is
        // read by being seen.
        const again = chat.unread_again ? this.messages.find((m) => m.unread_again === 'mention') : undefined;
        if (again) {
            store.history.gotoTimestamp(again.timestamp);
            return;
        }
        const m = nextMention(await unreadMentions(store, this.acc, chat), this.#mentionsSeen);
        if (m) {
            store.history.gotoTimestamp(m.timestamp);
            return;
        }
        // Its row is not loaded, or a libtacky before 1.5.0 counts a late or
        // rewritten one too: the oldest row unread again.
        if (!chat.unread_again) return;
        const r = await store.api.messageOwnRead(this.acc, chat.jid).catch(() => null);
        if (r?.unread_again_ts) store.history.gotoTimestamp(Number(r.unread_again_ts));
    };

    #onMentionsMenu = (e: MouseEvent) => {
        e.preventDefault();
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        store.ui.menu({
            x: e.clientX,
            y: e.clientY,
            items: [{ label: t('Mark all mentions as read'), icon: 'doneAll', run: () => void markMentionsRead(store, this.acc, chat) }],
        });
    };

    /** The arrow into its place in the feed (`atBottom`), and the "@" over it. */
    #drawLatest() {
        const slot = this.renderRoot.querySelector<HTMLElement>('.latest-slot');
        if (!slot) return;
        render(html`${this.#mentionsButton()}${this.#latestButton()}`, slot, { host: this });
        if (slot.firstElementChild) this.#measureBar();
    }

    /**
     * The feed's scrollbar on the arrow's side (`--feed-bar`), for the arrow
     * to stand clear of it: a classic bar takes its width out of the
     * box, an overlay one (Android, GTK's, macOS's) takes none. `clientLeft`
     * is a bar drawn on the left, as an RTL feed has it in Chromium.
     */
    #measureBar() {
        const el = this.scroller;
        const feed = el?.parentElement;
        if (!el || !feed) return;
        const all = Math.max(0, el.offsetWidth - el.clientWidth);
        const left = Math.min(all, el.clientLeft);
        const bar = getComputedStyle(el).direction === 'rtl' ? left : all - left;
        const value = `${bar}px`;
        if (feed.style.getPropertyValue('--feed-bar') !== value) feed.style.setProperty('--feed-bar', value);
    }

    /**
     * Where the reader was when a jump took them away, newest last: the
     * arrow goes back to the last of them before it goes to the bottom, as
     * Telegram's does. Every jump in this chat keeps one (`onJump`: a
     * reply's quote, a search hit, a pin, the media browser), but only a
     * place the reader came to themselves: stepping through search hits,
     * or quote to quote, keeps the place the first left, not each hit.
     * A place is spent once the reader has read back down to it by hand,
     * and all of them at the bottom or in another chat.
     */
    #returns: Viewport[] = [];

    /** When the last jump set off (`performance.now()`): the reader's hand since (`#handAt`) is theirs, not the jump's. */
    #jumpedAt = 0;

    #keepReturn() {
        // No jump yet this visit: wherever the chat opened is the reader's.
        const own = !this.#jumpedAt || this.#handAt > this.#jumpedAt;
        this.#jumpedAt = performance.now();
        const view = own ? this.#viewport()?.view : null;
        // At the bottom, nothing: the arrow goes there anyway.
        if (!view || view.key === this.#returns.at(-1)?.key) return;
        this.#returns.push(view);
        if (this.#returns.length > RETURNS_MAX) this.#returns.shift();
        this.#drawLatest();
    }

    /** The places the reader has scrolled back down to by hand; all of them at the bottom. */
    #spendReturns(el: HTMLElement, atBottom: boolean) {
        const n = this.#returns.length;
        if (!n) return;
        if (atBottom && (this.hist?.atTail ?? true)) this.#returns = [];
        else if (this.#handAt > this.#jumpedAt) {
            const seen = Number(bottomRowEl(el)?.dataset.ts) || 0;
            while (this.#returns.length && seen >= this.#returns.at(-1)!.ts) this.#returns.pop();
        }
        if (this.#returns.length !== n) this.#drawLatest();
    }

    /** The arrow: back to where the last jump left from, if anywhere is kept; else the newest message. */
    #onArrow = () => {
        const el = this.scroller;
        const back = this.#returns.pop();
        if (!this.store || !el || !back) {
            this.#toLatest();
            return;
        }
        this.#handAt = performance.now();
        this.#restore = { ...back, asked: false, since: Date.now() };
        this.#putBack(el, this.#restore);
        this.#drawLatest();
    };

    #toLatest = () => {
        const el = this.scroller;
        if (!this.store || !el) return;
        this.#handAt = performance.now();
        this.#returns = [];
        this.#setUnseen([]);
        if (this.hist?.atTail) {
            this.#pin(el);
            this.#onScroll();
            return;
        }
        this.#toBottom = true;
        this.store.history.resetToBottom();
    };

    /**
     * The feed's scroll listener: passive, since nothing here cancels a
     * scroll and the engine need not wait to find that out, and coalesced
     * to one `#onScroll` per frame -- a wheel notch fires several scroll
     * events, and each read of `scrollHeight` below is a layout read.
     */
    #scrollFrame = 0;
    #scrollListener = {
        handleEvent: () => {
            if (this.#scrollFrame) return;
            this.#scrollFrame = requestAnimationFrame(() => {
                this.#scrollFrame = 0;
                this.#onScroll();
                this.#floatDayOnScroll();
            });
        },
        passive: true,
    };

    /** How long the day pill stays once the scrolling stops, in ms. */
    static dayPillLinger = 1500;

    #dayIdle: ReturnType<typeof setTimeout> | undefined;

    /**
     * The floating day pill on a scroll: the day whose heading has gone
     * above the top, shown until the scrolling stops for a moment. None
     * while held at the newest row (our own moves, a message arriving),
     * nor while a heading is on screen near the top -- the day is in view.
     */
    #floatDayOnScroll() {
        const el = this.scroller;
        const pill = this.floatDay;
        if (!el || !pill) return;
        const hide = () => {
            clearTimeout(this.#dayIdle);
            pill.classList.remove('on');
        };
        if (this.#pinned) return hide();
        const top = el.getBoundingClientRect().top;
        // The pill's own band at the top: a heading in it is the date shown already.
        const band = top + 40;
        let day: HTMLElement | null = null;
        for (const b of el.querySelectorAll<HTMLElement>('.daybreak')) {
            const r = b.getBoundingClientRect();
            if (r.bottom <= top) day = b;
            else {
                if (r.top < band) return hide();
                break;
            }
        }
        if (!day) return hide();
        // Below what else floats there: the cards, the history's pill.
        const tops = this.renderRoot.querySelector<HTMLElement>('.tops')?.offsetHeight ?? 0;
        pill.style.top = `${el.offsetTop + 8 + (tops ? tops + 8 : 0)}px`;
        const label = day.textContent?.trim() ?? '';
        if (pill.textContent !== label) pill.textContent = label;
        pill.classList.add('on');
        clearTimeout(this.#dayIdle);
        this.#dayIdle = setTimeout(() => pill.classList.remove('on'), AimChatView.dayPillLinger);
    }

    #onScroll = () => {
        const el = this.scroller;
        if (!el) return;
        // Moved off a held placement by nothing of ours -- a scrollbar
        // dragged, which sends the page no input event -- is the reader.
        // A row growing above it moves no scrollTop (or, where the engine
        // anchors the scroll, moves it with the row), so it stays held.
        if (this.#hold) {
            const top = this.#heldTop(el);
            if (top !== null && Math.abs(el.scrollTop - top) > 1) {
                this.#hold = null;
                this.#movedSinceOpen = true;
            }
        }
        const rose = el.scrollTop < this.#lastTop - 1;
        let atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 10;
        // At the newest row, by hand or by us: held there from now on.
        if (atBottom) {
            this.#glideUntil = 0;
            if (this.hist?.atTail ?? true) this.#pinned = true;
        } else if (this.#pinned && performance.now() >= this.#glideUntil) {
            // Off the bottom while held, and not in a glide's own passage:
            // moved up is the reader leaving (the scrollbar); otherwise the
            // content grew under the viewport, which goes back down.
            if (rose) this.#pinned = false;
            else {
                this.#toEnd(el);
                atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 10;
            }
        }
        this.#lastTop = el.scrollTop;
        if (atBottom !== this.atBottom) {
            this.atBottom = atBottom;
            this.#drawLatest();
        }
        // Scrolled away by hand while our own message was on its way: let go.
        if (!atBottom && this.#sentAfter && !this.#place) {
            this.#toBottom = false;
            this.#sentAfter = 0;
        }
        this.#spendReturns(el, atBottom);
        // The newest row reached again: nothing is unseen any more.
        if (atBottom && this.unseen && (this.hist?.atTail ?? true)) this.#setUnseen([]);
        this.#edges();
        this.#followPins(el);
    };

    /** When the reader last moved the feed by hand (`#unpinListener`, the scrollbar, the arrow to the newest), for the pinned strip. */
    #handAt = 0;

    /** A press on the feed's own box, not a row in it: its scrollbar. */
    #barDown = (e: PointerEvent) => {
        if (e.target === e.currentTarget) this.#handAt = performance.now();
    };

    /**
     * The pinned strip told where the reader is: the stamp of the
     * newest row on screen, Infinity at the newest row of all, so it shows
     * the newest pin at or above that. Asked on the scroll frame, its rows
     * found by halving (`bottomRow`), and drawn again only when the pin
     * shown changes.
     */
    #followPins(el: HTMLElement) {
        const bar = this.renderRoot.querySelector('aim-pinned-bar');
        if (!bar) return;
        const end = (this.hist?.atTail ?? true) && el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        bar.follow(end ? Infinity : Number(bottomRowEl(el)?.dataset.ts) || Infinity, this.#handAt);
    }

    /**
     * Rule 3: our own message, sent from this device to this chat, takes the
     * feed to the bottom whatever the reader was doing, and the badge with
     * it. Off the tail the window is reset to the newest page, as the arrow
     * does; on it the row lands a round trip later, so the viewport goes
     * down now and `#toBottom` is held (`#sentAfter`) until `#settle` has
     * drawn a newer row -- put in place, not glided: a glide aims at where
     * the bottom was when it began.
     */
    #sentFromHere(acc: string, jid: string) {
        const store = this.store;
        if (!store || acc !== this.acc || jid !== this.chat?.jid) return;
        this.#setUnseen([]);
        this.#toBottom = true;
        // Answered: what was new is read, and the divider goes.
        if (this.#newMark) {
            this.#newMark = null;
            this.#toNewMark = false;
            this.requestUpdate();
        }
        if (!this.hist?.atTail) {
            store.history.resetToBottom();
            return;
        }
        this.#sentAfter = this.messages[this.messages.length - 1]?.timestamp ?? 0;
        const el = this.scroller;
        if (el) this.#pin(el);
        this.#onScroll();
    }

    /**
     * The reader's place kept over the lock's reload, put back (`#restore`):
     * true while it holds the viewport, so `#settle` places nothing else.
     * The row in the newest page is placed at once; else, once that page is
     * in, the archive is asked for the rows around it by its stamp, without
     * the jump's tint, and the viewport waits where it is -- not on the
     * bottom, whose rows would be read.
     */
    #putBack(el: HTMLElement, r: Viewport & { asked: boolean }): boolean {
        const h = this.hist;
        if (!this.messages.length || !h || h.loadingOlder || h.chat !== this.chat?.jid) return true;
        const row = el.querySelector<HTMLElement>(`[data-key="${r.key}"]`);
        if (row) {
            this.#restore = null;
            this.#jumpTo = '';
            this.#pinned = false;
            this.#glideUntil = 0;
            this.#hold = { key: r.key, mark: false, offset: r.offset, until: performance.now() + HOLD_MS };
            this.#placeHeld(el, true);
            this.#onScroll();
            return true;
        }
        if (!r.asked && this.store) {
            r.asked = true;
            this.#pinned = false;
            this.store.history.gotoTimestamp(r.ts, 'local', false);
            return true;
        }
        return r.asked;
    }

    /**
     * Where the reader is, for the lock's reload (state/chat-viewport.ts):
     * the row at the top of the viewport and its offset; null at the
     * bottom, held there or within reach of the newest row, where the chat
     * opens again at its newest messages as ever.
     */
    #viewport(): { acc: string; jid: string; view: Viewport | null } | null {
        const el = this.scroller;
        const chat = this.chat;
        if (!el || !chat) return null;
        // Not placed yet after the last reload: still the place it kept.
        const r = this.#restore;
        if (r) return { acc: this.acc, jid: chat.jid, view: { key: r.key, ts: r.ts, offset: r.offset } };
        const atTail = this.hist?.atTail ?? true;
        if (this.#pinned || (atTail && el.scrollHeight - el.scrollTop - el.clientHeight < 40)) return { acc: this.acc, jid: chat.jid, view: null };
        const top = topRow(el);
        return { acc: this.acc, jid: chat.jid, view: top && top.key ? top : null };
    }

    /**
     * The chat opens at its divider, and where that is is not settled yet:
     * libtacky's read point still being asked, older pages being read back
     * to it, or the divider found and not yet scrolled to. Until then the
     * feed shows the newest rows only as a stand-in (`#reading`).
     */
    #markPending(): boolean {
        const m = this.#newMark;
        if (!m || !this.#toNewMark) return false;
        if (m.key || m.readTs === 0 || m.pages > 0) return true;
        // The read point is above the rows held: the first unread is too.
        const oldest = this.messages[0]?.timestamp;
        return m.readTs > 0 && (oldest === undefined || oldest > m.readTs);
    }

    /**
     * The held placement (`#hold`) put back where it was: true while one
     * holds, so nothing else places the viewport; false once it ran out,
     * or its divider or row is no longer drawn.
     */
    #placeHeld(el: HTMLElement, first = false): boolean {
        // Moved since we last placed it, and not by a row growing above
        // (which moves no scrollTop): the reader's scrollbar, its frame's
        // scroll event not yet run. Where the engine anchors the scroll it
        // keeps the place itself, and the hold is not needed.
        if (!first && this.#hold && Math.abs(el.scrollTop - this.#lastTop) > 1) {
            this.#hold = null;
            this.#movedSinceOpen = true;
        }
        const top = this.#heldTop(el);
        if (top === null) return false;
        if (Math.abs(el.scrollTop - top) >= 1) el.scrollTop = top;
        this.#lastTop = el.scrollTop;
        return true;
    }

    /** Where the held placement puts the viewport's top; null, and the hold let go, once it ran out or its divider or row is gone. */
    #heldTop(el: HTMLElement): number | null {
        const h = this.#hold;
        if (!h) return null;
        const node =
            performance.now() <= h.until
                ? h.mark
                    ? el.querySelector<HTMLElement>('.newmark')
                    : el.querySelector<HTMLElement>(`[data-key="${h.key}"]`)
                : null;
        if (!node) {
            this.#hold = null;
            return null;
        }
        return Math.max(0, node.offsetTop - h.offset);
    }

    /** All the way down, and held there until the reader moves the feed. */
    #pin(el: HTMLElement) {
        this.#hold = null;
        this.#toEnd(el);
        this.#pinned = true;
    }

    /**
     * The feed to its bottom, by the app: its scroll is not a finger's, so a
     * long press under way on a row is still one (touch-press.ts, RVL-3).
     */
    #toEnd(el: HTMLElement) {
        ownScroll(el);
        el.scrollTop = el.scrollHeight;
    }

    /**
     * The reader's own hand moving the feed up lets go of the bottom: a
     * wheel turned up, a finger dragging, a key that scrolls up. Not a
     * click, a tap or a copy, and not a wheel turned down at the bottom,
     * which move nothing: a chat opened and clicked into while its pictures
     * load still ends at the newest row. A scrollbar sends none of these;
     * `#onScroll` sees it move the feed up.
     */
    #unpinListener = {
        handleEvent: (e: Event) => {
            // Any move of the reader's own ends a held placement, down as up.
            this.#hold = null;
            this.#handAt = performance.now();
            this.#movedSinceOpen = true;
            if (e instanceof WheelEvent && e.deltaY >= 0) return;
            if (e.type === 'keydown' && !UP_KEYS.has((e as KeyboardEvent).key)) return;
            if (e.type === 'keydown' && (e as KeyboardEvent).key === ' ' && !(e as KeyboardEvent).shiftKey) return;
            this.#pinned = false;
            this.#glideUntil = 0;
        },
        passive: true,
    };

    /** A name or a picture tapped: a room-mate's card, a quoted contact's profile, ours (`openPerson`). */
    #onOpenOccupant = (e: CustomEvent<OpenWho>) => {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        openPerson(store, this.acc, chat, e.detail);
    };

    /**
     * The contact's page for a 1:1 (the vCard, the keys, the media), the
     * room's for a room: `ContactDetailsPage`
     * from the header, as the Qt client opens it from the name.
     */
    /**
     * The timer mark under the name, a dot after it when status words
     * follow (`words`), so a contact whose line has none shows "⏱ 1d" and
     * not "⏱ 1d ·"; nothing when the chat has no timer.
     */
    #timerUnder(mark: unknown, words: boolean) {
        if (mark === nothing) return nothing;
        return words ? html`${mark}<span class="timer-sep" aria-hidden="true">·</span>` : mark;
    }

    #openInfo = () => {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        // A second click puts the page away (details.ts `toggle`). A
        // Telegram secret chat's page is its peer's, an OTR secret chat's
        // its contact's.
        if (isMtproto(chat)) return details(store).toggle(this.acc, mtprotoPeer(chat), false);
        // A MUX room's channel: its title is the room's way in (channels, voice, settings); the details stay under the menu.
        if (chat.mux_room) return store.ui.open('mux-room', { acc: this.acc, jid: roomOf(chat.mux_room).toLowerCase() });
        details(store).toggle(this.acc, personOf(chat), chat.groupchat);
    };

    /** The chat and oldest row whose dry archive was last tried again at the top (`#edges`); '' once the feed leaves the top. */
    #edgeTried = '';

    /**
     * Page when an edge is near: older while there is less than a screenful
     * of slack above -- which also tops up a first page too short to fill
     * the view -- and newer below while the window is off the tail. The
     * controller refuses a second request in a direction, so this can be
     * asked on every scroll. An empty older page latched the archive as dry;
     * reaching the very edge is worth one more try, since a `before` cursor
     * is what reaches past the local rows into the archive -- one try each
     * time the edge is reached, not one per redraw while the feed sits
     * there: a chat too short to scroll sits at its top for good, and every
     * try's answer redraws the pane, which would ask again hundreds of times
     * a second. A try that brought rows moves the oldest row, which allows the next.
     */
    #edges() {
        const el = this.scroller;
        const store = this.store;
        const h = this.hist;
        // Not while rows are still drawing: the viewport is not where it will be.
        if (!el || !store || !h || !this.messages.length || this.#place) return;
        const threshold = Math.max(400, el.clientHeight);
        // Tried again from this oldest row: a try that brought older rows
        // earns the next one, an empty one waits for the reader to come back.
        const here = `${this.acc}\n${this.chat?.jid ?? ''}\n${keyOf(this.messages[0])}`;
        if (el.scrollTop > 0 || !h.olderExhausted) this.#edgeTried = '';
        // While the "New messages" divider is still being found, its search
        // pages back (`#findNewMark`): the store's rows from the read point
        // first, where a page back from a short first page -- ended at a
        // hole in the store -- would ask the archive and hold the divider
        // and the read rows above it on "Loading".
        const marking = !!this.#newMark && !this.#newMark.key && Date.now() - this.#openedAt < RESTORE_WAIT_MS;
        if (marking) {
            // The divider's search pages back on its own.
        } else if (el.scrollTop < threshold && !h.olderExhausted) store.history.loadOlder();
        else if (el.scrollTop <= 0 && h.olderExhausted && this.#edgeTried !== here) {
            this.#edgeTried = here;
            store.history.loadOlder();
        }
        if (!h.atTail && el.scrollHeight - el.scrollTop - el.clientHeight < threshold) store.history.loadNewer();
        // The window bounded to what is on screen and a page each way
        // (history `trim`): the rows it lets go above are anchored like any
        // that went (`#settle`, `#anchor`). Only once the window is long.
        if (this.messages.length > TRIM_AT) {
            const top = topRow(el);
            const bottom = bottomRow(el);
            if (top && bottom) store.history.trim(top.key, bottom);
        }
        this.#reading();
    }

    /**
     * Back in the app: a feed held to the bottom is put back there first --
     * what landed or grew while the page was hidden was laid out with no
     * frame to correct it in -- then the read point follows.
     */
    #resume = () => {
        const el = this.scroller;
        if (el && this.#pinned && document.visibilityState !== 'hidden') this.#toEnd(el);
        this.#reading();
    };

    /**
     * How far down the reader is, for libtacky to read the chat up to
     * (`chats view`, state/chat-screen.ts): the newest message on screen,
     * while the chat is shown -- on screen with the page in front (the
     * window focused, or pressed in since it last lost the focus) and not
     * locked. Anything looser would read a backgrounded tab's chat and
     * swallow its notification. The controller drops an unchanged point,
     * so this is asked freely: on every scroll, arrival and return.
     */
    #reading = () => {
        const store = this.store;
        const el = this.scroller;
        const chat = this.chat;
        if (!store || !el || !chat) return;
        const screen = chatScreen(store);
        if (!screen.showing(this.acc, chat.jid)) return;
        // The reader's place still being put back: what shows meanwhile is
        // not what they read. Not for ever, should the archive not answer.
        if (this.#restore) {
            if (Date.now() - this.#restore.since < RESTORE_WAIT_MS) return;
            this.#restore = null;
        }
        // Nor while the chat waits to open at its "New messages" divider:
        // the newest rows it shows meanwhile, held to the bottom until the
        // read point is in or the pages above it land, would mark every
        // unread message read (`mark_displayed`) before the reader saw the
        // first of them.
        if (this.#markPending() && Date.now() - this.#openedAt < RESTORE_WAIT_MS) return;
        // Nor while a catch-up covers the chat: the window may span a
        // stretch it has yet to fill, and a read point past it would read
        // the rows that land there unseen (HANDBOOK, `history`). The chat
        // is read again at its `<CatchupDone>`, and read once that page is in.
        // Not for ever either: a long first walk (or one a drop leaves open)
        // keeps going while the reader reads, and what they see is read
        // after CATCHUP_WAIT_MS of it.
        if ((this.hist?.catchupBusy || this.hist?.settling) && this.hist.chat === chat.jid) {
            const now = Date.now();
            if (!this.#gateSince) {
                this.#gateSince = now;
                clearTimeout(this.#gateLook);
                this.#gateLook = setTimeout(this.#reading, CATCHUP_WAIT_MS);
            }
            if (now - this.#gateSince < CATCHUP_WAIT_MS) return;
        } else {
            this.#gateSince = 0;
            clearTimeout(this.#gateLook);
        }
        const newest = this.#newestOnScreen(el);
        // Rows still the last chat's, a switch not drawn yet, are not this one's to read.
        const h = this.hist;
        if (!newest || (h && (h.chat !== chat.jid || rowsByKey(h.messages).get(keyOf(newest)) !== newest))) return;
        this.#readAgain(el, this.acc, chat.jid);
        this.#seenUpTo(newest.timestamp);
        screen.view(this.acc, chat.jid, newest);
    };

    /**
     * The newest message the viewport shows: the newest of all at the tail
     * within 40px of the bottom, else the newest row whose top is above the
     * viewport's bottom edge. Rows below the fold stay unread until the
     * reader scrolls to them.
     */
    #newestOnScreen(el: HTMLElement): Message | undefined {
        if (!this.messages.length) return undefined;
        if ((this.hist?.atTail ?? true) && el.scrollHeight - el.scrollTop - el.clientHeight < 40) {
            return this.messages[this.messages.length - 1]!;
        }
        const bottom = el.scrollTop + el.clientHeight;
        // The rows above the viewport's bottom edge are a run from the
        // oldest (one column, tops only growing down it), found by halving:
        // this is asked on every scroll frame, a glide's own among them,
        // and reading every row's offset up to the fold each time was the
        // feed's longest walk while a catch-up glided its rows in.
        const rows = el.querySelectorAll<HTMLElement>('[data-key]');
        let lo = 0;
        let hi = rows.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (rows[mid]!.offsetTop >= bottom) hi = mid;
            else lo = mid + 1;
        }
        const byKey = rowsByKey(this.messages);
        let newest: Message | undefined;
        for (let i = 0; i < lo; i++) {
            const m = byKey.get(rows[i]!.dataset.key ?? '');
            if (m && (!newest || m.timestamp > newest.timestamp)) newest = m;
        }
        return newest;
    }

    // -- the rows' requests ------------------------------------------------

    #find(key: MsgKey): Message | undefined {
        return rowsByKey(this.messages).get(key) ?? this.#inThread(key);
    }

    /** The row in the thread open beside the chat: its events come here too (`#onRowAction`). */
    #inThread(key: MsgKey): Message | undefined {
        const th = modules.threads && this.store ? threads(this.store) : null;
        return th?.pane ? th.history.state.messages.find((m) => keyOf(m) === key) : undefined;
    }

    /** What a row asks of its files and its send, on the timeline and in the thread pane alike. */
    #onRowAction = (e: Event) => {
        const { store, chat, acc } = this;
        if (!store || !chat) return;
        const d = (e as CustomEvent<{ id: string; key: MsgKey; ts?: number; url: string; way: LongWay; chat: string }>).detail;
        switch (e.type) {
            case 'retry-upload':
                return store.retryUpload(d.id);
            case 'restart-upload':
                return store.restartUpload(d.id);
            case 'cancel-download':
                return store.cancelDownload(d.url);
            case 'cancel-transfer':
                return store.cancelTransfer(d.key, d.ts);
            case 'restart-transfer':
                return store.restartTransfer(acc, chat.jid, d.key, d.ts);
            case 'accept-transfer':
                return store.acceptTransfer(d.key);
            case 'decline-transfer':
                return store.declineTransfer(d.key);
            case 'long-resend':
                return void this.#resendLong(store, d.key, d.way);
            case 'goto-forwarded':
                return void this.#gotoForwarded(d.chat, d.ts ?? 0);
        }
    };

    /**
     * A right-click or long press: the menu the features contributed, with
     * the reaction bar on top. Neither picks the message: the menu's Select
     * does, and a selection already made stays as it is.
     */
    #onMessageMenu(e: CustomEvent<{ key: MsgKey; x: number; y: number; link?: string } & MenuScope>) {
        const { file, text } = e.detail;
        this.#openMenu(e.detail.key, e.detail.x, e.detail.y, e.detail.link, { file, text });
    }

    /** `scope`: where in the bubble, a file or the words, whose menu it is then. */
    #openMenu(key: MsgKey, x: number, y: number, link?: string, scope: MenuScope = {}) {
        const store = this.store;
        const chat = this.chat;
        const m = this.#find(key);
        if (!store || !chat || !m) return;
        // A call's bubble takes no reaction.
        const call = m.content?.type === 'call';
        // Ours that did not go out: its own short menu, no reactions.
        const failed = canRetry(m);
        // A hidden sender's folded row: Show and Stop hiding alone (hide-sender.ts).
        if (!failed && veiled(store, this.acc, chat, m)) {
            store.ui.menu({ x, y, items: menuItems('hidden-message', { acc: this.acc, chat, message: m }, store) });
            followMenu(store.ui, this.renderRoot, key);
            return;
        }
        const items = failed
            ? menuItems('failed-message', { acc: this.acc, chat, message: m }, store)
            : menuItems(
                  'message',
                  {
                      acc: this.acc,
                      chat,
                      message: m,
                      ...(link ? { link } : {}),
                      ...(scope.file === undefined ? {} : { file: scope.file }),
                      ...(scope.text ? { text: true } : {}),
                  },
                  store,
              );
        // Our room message: how many read it, a tap who (room-views.ts).
        const head = failed ? null : viewsHead(store, this.acc, chat, m);
        store.ui.menu({
            x,
            y,
            items,
            ...(head ? { head } : {}),
            // A Telegram secret chat has no reactions (mtproto refuses them).
            quick: failed || m.retracted || call || isMailNotice(m) || isMtproto(chat) || isSecret(chat)
                ? undefined
                : reactionBar(store, this.acc, chat.jid, m),
        });
        followMenu(store.ui, this.renderRoot, key);
        if (!failed) viewsLater(store, this.acc, chat, m);
    }

    /**
     * Send as's account that the room refused for good (banned, members only, gone): Remove -- leave
     * and drop its bookmark, so it is out of the list -- or Try again (switched to it, joining).
     */
    async #refusedSendAs(acc: string, row: ChatEntry | undefined): Promise<void> {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const jid = chat.jid;
        const answer = await store.ui.choose({
            title: t('{account} cannot get into this room', { account: accountLabel(store, acc) }),
            text: (row && joinFailure(row, roomRefusals(store).get(acc, jid))) || t('The room did not let you in.'),
            confirm: t('Remove'),
            alternate: t('Try again'),
            danger: true,
        });
        if (answer === 'confirm') chatActions(store).removeBookmarkAndClose(acc, roomOf(jid), false);
        else if (answer === 'alternate') {
            void store.openChat(jid, acc);
            chatActions(store).joinRoom(acc, jid, row?.nick ?? '');
        }
    }

    /**
     * A finger dragged the bubble far enough, or the mouse double-clicked
     * its row: the same as Reply on its menu. The double click's (`caret`)
     * puts the caret in the field, which may have kept the focus
     * (#mayTakeCaret's `own`); easily made by accident, it leaves an edit
     * or a waiting forward be, and does nothing with no field to answer in.
     */
    #onSwipeReply(e: CustomEvent<{ key: MsgKey; caret?: boolean }>) {
        const m = this.#find(e.detail.key);
        if (!this.store || !this.chat || !m || m.retracted || isMailNotice(m)) return;
        if (e.detail.caret) {
            const d = drafts(this.store).get(this.acc, this.chat.jid);
            if (d.editing || d.forward || !this.composer) return;
        }
        drafts(this.store).replyTo(this.acc, this.chat.jid, m);
        if (e.detail.caret) setTimeout(() => this.#takeCaret(true), 0);
    }

    #onToggleSelect(e: CustomEvent<{ key: MsgKey }>) {
        const m = this.#find(e.detail.key);
        if (this.store && m) selection(this.store).toggle(m);
    }

    /** One file's own tick in selection mode. */
    #onToggleSelectFile(e: CustomEvent<{ key: MsgKey; file: number }>) {
        const m = this.#find(e.detail.key);
        if (this.store && m) selection(this.store).toggleFile(m, e.detail.file);
    }

    /** A card in a row asked for something (views/rows/*): state/content.ts carries it out. */
    #onCardAction = (e: CustomEvent<CardAction & { key: MsgKey }>) => {
        const m = this.#find(e.detail.key);
        if (!this.store || !this.chat || !m) return;
        void cardAction(this.store, this.acc, this.chat.jid, m, e.detail);
    };

    #onReact(e: CustomEvent<{ key: MsgKey; emoji: string }>) {
        if (!this.store || !this.chat) return;
        if (isMtproto(this.chat)) return mtproto(this.store).refuse('react');
        if (isSecret(this.chat)) return this.store.ui.toast(t('A secret chat has no reactions'), 3500);
        react(this.store, this.acc, this.chat.jid, e.detail.key, e.detail.emoji);
    }

    // -- the composer ------------------------------------------------------

    #composer(name: string) {
        const store = this.store;
        const chat = this.chat!;
        if (!store) return nothing;
        // Something may stand in its place (`composer-gates.ts`): the
        // blocked contact's Unblock bar.
        const gate = composerGate({ store, acc: this.acc, chat, messages: this.messages });
        if (gate) return gate;
        const d = drafts(store).get(this.acc, chat.jid);
        this.#drawnDraft = { acc: this.acc, jid: chat.jid, draft: d };
        // A room we cannot write to: why, and the way in, over a composer
        // that keeps the draft but sends nothing (`roomGate`).
        const out = roomGate(
            chat,
            store.state.connState[this.acc] === 'connected',
            !!chat.groupchat && captchas(store).waiting(this.acc, roomOf(chat.jid)),
            chat.groupchat ? destroyedRooms(store).get(this.acc, chat.jid) : undefined,
            chat.groupchat ? roomRemovals(store).get(this.acc, chat.jid) : undefined,
            !!chat.groupchat && captchas(store).asked(this.acc, chat.jid),
            chat.groupchat ? roomRefusals(store).get(this.acc, chat.jid) : undefined,
        );
        // A secret chat carries text alone (libtacky refuses files,
        // stickers and notes there rather than send them in the clear), and
        // tells nobody that someone is typing.
        const secret = isSecret(chat);
        // A MUX channel may keep files from us, voice messages and stickers among them.
        const noFiles = withheld(store, this.acc, chat.jid, 'attach');
        // The account not connected: the sends look inactive and ask first (state/offline-send.ts).
        const { acc } = this;
        const hold = sendHold(store, acc);
        // Against what the field holds now, not what was last drawn: typing
        // no longer redraws this pane, so the two part ways as one types.
        // A room followed without joining (MUC/Sub): its gate stands in for
        // the composer, one action ("Join to write"), no field under it; so
        // does a room we are not in at all (left, or unfollowed: Join).
        if (out?.followed || out?.left) {
            return html`<aim-room-gate .store=${store} .acc=${this.acc} .jid=${chat.jid} .gate=${out} .nick=${chat.nick ?? ''}></aim-room-gate>`;
        }
        const mode = out ? null : roomModeGate(chat);
        if (mode) return mode;
        return html`${this.#matrixOffLine()}${out
                ? html`<aim-room-gate .store=${store} .acc=${this.acc} .jid=${chat.jid} .gate=${out} .nick=${chat.nick ?? ''}></aim-room-gate>`
                : nothing}<aim-composer
            .placeholder=${t('Write a message…')}
            .note=${noFiles && !out && (d.tray.length || d.forward?.withFiles) ? withheldText('attach') : isClearRoom(store, this.acc, chat) && !out ? t('Not end-to-end encrypted') : ''}
            .label=${t('Message {name}', { name })}
            .sender=${this.#sender(store)}
            @sender-pick=${this.#onSenderPick}
            ?disabled=${!!out}
            .hold=${hold}
            .chatRef=${{ acc, jid: chat.jid }}
            .sendGate=${() => askOfflineSend(store, acc)}
            .fileGate=${async (n: number, note = false) => !(await heldBackNow(store, acc, chat.jid, 'attach')) && (note ? askPlainRoomFiles(store, acc, chat.jid, n) : this.#fileGate(store, acc, chat.jid))}
            .value=${live(d.text)}
            .banner=${this.#banner(name)}
            ?editing=${!!d.editing}
            ?emptySends=${d.editing ? !!d.caption : !!d.forward}
            ?doubleEnter=${doubleEnter(store)}
            ?newlineEnter=${newlineEnter(store)}
            ?media=${!secret}
            ?sendMenu=${true}
            ?textOnly=${secret || isGuestAccount(this.acc)}
            @send-menu=${(e: CustomEvent<SendMenuDetail>) => this.#onSendMenu(e.detail)}
            @media=${(e: CustomEvent<{ tab?: MediaTab }>) => this.#openMedia(e.detail?.tab)}
            ?attachMenu=${!secret}
            ?noFiles=${noFiles}
            .commands=${chat.groupchat || secret ? [] : botCommands(store).slash(this.acc, chat.jid)}
            @attach-menu=${(e: CustomEvent<{ x: number; y: number }>) =>
                openAttachMenu(store, this.acc, chat, { x: e.detail.x, y: e.detail.y }, () => this.composer?.pickFiles())}
            .tray=${d.tray}
            .staged=${this.staged}
            .pictures=${pictureEdit(store)}
            @edit-tray=${(e: CustomEvent<{ id: string }>) => void pictureEdit(store)?.edit(this.acc, chat.jid, drafts(store).get(this.acc, chat.jid).tray, e.detail.id)}
            ?voice=${!secret && !noFiles && !isMtproto(chat) && canRecord()}
            ?video=${!secret && !noFiles && !isMtproto(chat) && canRecordVideo()}
            .devices=${() => callDevices(store).inputs()}
            @voice-note=${(e: CustomEvent<NoteDetail>) => {
                const to = e.detail.to ?? { acc, jid: chat.jid };
                store.sendVoice(e.detail.blob, e.detail.durationMs, to, takeReply(store, to));
            }}
            @video-note=${(e: CustomEvent<NoteDetail>) => {
                const to = e.detail.to ?? { acc, jid: chat.jid };
                store.sendVideoNote(e.detail.blob, e.detail.durationMs, e.detail.width ?? 0, to, takeReply(store, to));
            }}
            @draft-input=${(e: CustomEvent<{ text: string }>) => {
                drafts(store).setText(this.acc, chat.jid, e.detail.text);
                if (!e.detail.text.trim() && modules.threads) threads(store).chatFieldEmpty();
                if (!secret) typing(store).typed(this.acc, chat.jid, e.detail.text);
                // Under Send and show, the address a preview may go with (an
                // edit carries none, a secret chat never one): offered, not fetched.
                const noPreview = drafts(store).get(this.acc, chat.jid).editing || secretChat(chat);
                linkPreviews(store).typed(this.acc, chat.jid, noPreview ? '' : e.detail.text);
            }}
            .linkPreview=${d.editing ? null : linkPreviews(store).chip(this.acc, chat.jid)}
            .linkOffer=${d.editing ? null : linkPreviews(store).offer(this.acc, chat.jid)}
            @link-preview-show=${() => linkPreviews(store).show(this.acc, chat.jid)}
            @link-preview-dismiss=${() => linkPreviews(store).dismiss(this.acc, chat.jid)}
            .mentionSource=${mentionSource(store, this.acc, chat)}
            .longAt=${secret || isGuestAccount(this.acc) ? 0 : longThreshold(learnedLimit(this.acc))}
            @compose=${(e: CustomEvent<MentionsDetail>) => this.#compose(store, chat.jid, e.detail)}
            @long-compose=${(e: CustomEvent<MentionsDetail>) => {
                const asked = this.#composeLong(store, chat.jid, e.detail);
                e.detail.until?.(asked);
            }}
            @edit-newest=${this.#onEditNewest}
            @reply-step=${this.#onReplyStep}
            @attach=${(e: CustomEvent<{ files: File[]; dropped?: boolean }>) => {
                drafts(store).attach(this.acc, chat.jid, e.detail.files);
                if (e.detail.dropped) this.#afterDrop();
            }}
            .clipboardImage=${store.clipboardImage()}
            @paste-unreadable=${() => store.ui.toast(t('The pasted file could not be read. Copy it again.'), 5000)}
            @unattach=${(e: CustomEvent<{ id: string }>) => drafts(store).unattach(this.acc, chat.jid, e.detail.id)}
            @restage=${(e: CustomEvent<{ id: string }>) => drafts(store).restage(this.acc, chat.jid, e.detail.id)}
            @view-tray=${(e: CustomEvent<{ id: string }>) => tapTray(store, drafts(store).get(this.acc, chat.jid).tray, e.detail.id, this.acc)}
            @banner-goto=${() => this.#gotoEdited()}
            @cancel-banner=${() => {
                // A changed edit is asked about first, never dropped unasked.
                if (d.editing) void dropEdit(store, this.acc, chat.jid);
                else if (d.forward) drafts(store).cancelForward(this.acc, chat.jid);
                else drafts(store).cancelReply(this.acc, chat.jid);
            }}
        >${WebAppsHost.offersApps(chat)
                ? html`<aim-webapp-button slot="lead" .store=${store} .acc=${this.acc} .chat=${chat}></aim-webapp-button>`
                : nothing}${this.mediaSheet === `${this.acc}\n${chat.jid}`
                ? html`<aim-media-sheet
                      slot="popover"
                      floating
                      .store=${store}
                      .acc=${this.acc}
                      .jid=${chat.jid}
                      @dismiss=${() => this.#closeMedia()}
                      @emoji=${(e: CustomEvent<{ emoji: string }>) => this.composer?.insertText(e.detail.emoji)}
                  ></aim-media-sheet>`
                : nothing}</aim-composer>`;
    }

    /** Send with files in the tray: what of them is not here is fetched, or said first, then whether the rest may go into the chat. */
    async #fileGate(store: Store, acc: string, jid: string): Promise<boolean> {
        const d = drafts(store);
        const was = d.get(acc, jid).tray;
        await d.files?.ready(acc, jid);
        if (tookOut(store, d, acc, jid, was)) return false;
        const goes = d.get(acc, jid).tray.filter((q) => !q.cloud || d.files?.sendable(q.id));
        if (!(await askWithoutCloud(store, d, acc, jid)) || !(await askPlainRoomFiles(store, acc, jid, goes.length))) return false;
        return !tookOut(store, d, acc, jid, goes);
    }

    /** The composer's words sent (`compose`), the long ones as the reader chose (`long`). */
    #compose(store: Store, jid: string, detail: MentionsDetail | undefined, long?: LongWay) {
        // A secret chat tells nobody that someone is typing.
        if (!isSecret(this.chat)) typing(store).sent(this.acc, jid);
        // A preview removed from the chip goes as `-link_preview 0`.
        const words = drafts(store).get(this.acc, jid).text.trim();
        const opts = {
            ...(detail?.silent ? { silent: true } : {}),
            ...(detail?.original ? { original: true } : {}),
            ...(detail?.spoiler ? { spoiler: true, ...(detail.spoilerHint ? { spoilerHint: detail.spoilerHint } : {}) } : {}),
            ...(long ? {} : linkPreviews(store).take(this.acc, jid, words)),
        };
        drafts(store).send(this.acc, jid, detail?.mentions, opts, long, detail?.body);
        if (modules.threads) threads(store).chatFieldEmpty();
    }

    /**
     * Long words at Send (state/long-message.ts): asked how they go, a text
     * file, one message or split; Cancel leaves them in the field, as typed.
     */
    async #composeLong(store: Store, jid: string, detail: MentionsDetail) {
        const acc = this.acc;
        const { text: words, tray } = drafts(store).get(acc, jid);
        // The chat may have changed under the question, or its words or files (another device's draft): what was asked about is not there to send.
        const still = () => this.acc === acc && this.chat?.jid === jid && drafts(store).get(acc, jid).text === words && !tookOut(store, drafts(store), acc, jid, tray);
        const way = await askLongWay(store, acc, detail.body, 0, withheld(store, acc, jid, 'attach'));
        if (!way || !still()) return;
        // As a text file, with no file in the tray (the composer asked for
        // those): asked as a file into a chat in the clear is.
        if (way === 'file' && (await heldBackNow(store, acc, jid, 'attach'))) return;
        if (way === 'file' && !drafts(store).get(acc, jid).tray.some((q) => !q.cloud || drafts(store).files?.sendable(q.id)) && !(await askPlainRoomFiles(store, acc, jid, 1))) return;
        if (!still()) return;
        this.#compose(store, jid, detail, way === 'message' ? undefined : way);
    }

    /**
     * A message the server's limit refused (fail_reason `too-large`), sent
     * again the way its row offered: as a text file, or split, under the
     * limit the refusal named. The failed row stays, as every row does.
     */
    async #resendLong(store: Store, key: MsgKey, way: LongWay) {
        const m = this.#find(key);
        if (!m) return;
        learnLimit(this.acc, m.error);
        const body = messageBody(m).trim();
        if (!body) return;
        const reply = replyKey(m);
        // Failed in the thread open beside the chat: into that thread again.
        const pane = this.#inThread(key) ? threads(store).pane : null;
        const thread = pane ? { thread: pane.thread, ...(pane.parent ? { threadParent: pane.parent } : {}) } : {};
        if (way === 'file') {
            const at = { acc: this.acc, jid: this.chat?.jid ?? '' };
            if ((await heldBackNow(store, at.acc, at.jid, 'attach')) || !(await askPlainRoomFiles(store, at.acc, at.jid, 1)) || !this.#still(at)) return;
            store.sendFile([textFile(body)], { caption: textFileCaption(body), replyTo: reply, ...thread });
            return;
        }
        splitMessage(body, partLimit(longThreshold(limitFromError(m.error) || learnedLimit(this.acc)))).forEach((p, i) =>
            store.send(p.text, i === 0 ? reply : '', [], thread),
        );
    }

    /** Whether the chat a question was asked over is still the open one: what waited for the answer is that chat's. */
    #still(at: ChatRef): boolean {
        return this.acc === at.acc && this.chat?.jid === at.jid;
    }

    /** Under our own row with buttons, who pressed which (state/quick-replies.ts). */
    #pressed(store: Store, chat: ChatEntry, m: Message): string {
        return pressedLine(quickReplies(store).presses(this.acc, chat.jid, keyOf(m)), m, !!chat.groupchat, chat.name || chatNameOf(store, this.acc, chat.jid), {
            one: (name, label) => t('{name} pressed {label}', { name, label }),
            many: (list) => t('Pressed: {list}', { list }),
        });
    }

    /**
     * A response pressed in a row's bubble (the `index`th of the row's
     * `key`): one its message marks as a web app opens the app; any other
     * has its value sent, once asked where the account is not connected.
     */
    async #quickResponse(store: Store, key: MsgKey, value: string, index: number) {
        const m = this.#find(key);
        const r = m?.responses?.[index];
        const at = { acc: this.acc, jid: this.chat?.jid ?? '' };
        if (this.chat && r && r.value === value && (await opensApp(store, this.acc, this.chat.jid, r, !!m?.encryption))) return;
        if ((await askOfflineSend(store, at.acc)) && this.#still(at)) store.send(value);
    }

    /**
     * Send held, or right-clicked: "Send without sound" anywhere (silent
     * passes through a room and a secret chat alike), "Send as a file" with
     * a picture in the tray, and "Send as spoiler…" where a spoiler can go.
     * The send itself is the composer's, so what goes is what Send would
     * have sent, its mentions included.
     */
    #onSendMenu(d: SendMenuDetail) {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const acc = this.acc;
        const jid = chat.jid;
        // An encrypted Matrix chat has no spoiler.
        const matrix = !!matrixChats(store).entry(acc, jid)?.encrypted;
        // The words that name this menu do not lie over it.
        if (holdsJpeg(drafts(store).get(acc, jid).tray)) store.ui.toast('');
        store.ui.menu({
            x: d.x,
            y: d.y,
            items: [
                { label: t('Send without sound'), icon: 'notificationsOff', run: () => d.send({ silent: true }) },
                // A picture goes without its place, time and camera (state/photo-out.ts), unless sent so.
                ...(holdsPicture(drafts(store).get(acc, jid).tray) ? [{ label: t('Send as a file'), icon: 'attachFile' as const, run: () => d.send({ original: true }) }] : []),
                ...(holdsJpeg(drafts(store).get(acc, jid).tray)
                    ? [
                          {
                              label: t('Send as JPEG'),
                              icon: 'image' as const,
                              run: () => {
                                  takeJpegs(drafts(store), drafts(store).get(acc, jid).tray);
                                  d.send({});
                              },
                          },
                      ]
                    : []),
                // XEP-0382: the whole message veiled until tapped, with an
                // optional hint; a secret chat or an encrypted Matrix one
                // has no such thing, and no such item.
                ...(isSecret(chat) || matrix
                    ? []
                    : [{ label: t('Send as spoiler…'), icon: 'eyeOff' as const, run: () => void this.#sendSpoiler(d, acc, jid) }]),
            ],
        });
    }

    /** "Send as spoiler…": its hint asked (none is fine), then sent as Send would, into the chat it was asked for. */
    async #sendSpoiler(d: SendMenuDetail, acc: string, jid: string) {
        const store = this.store;
        if (!store) return;
        const hint = await store.ui.prompt({ title: t('Send as spoiler'), label: t('Hint (optional)'), confirm: t('Send') });
        if (hint === null || this.acc !== acc || this.chat?.jid !== jid) return;
        d.send({ spoiler: true, ...(hint.trim() ? { spoilerHint: hint.trim() } : {}) });
    }

    /**
     * The composer's Media button (emoji, stickers, GIFs): the sheet over the
     * field on a wide window, again to put it away; the `media` sheet on a
     * phone. A press anywhere but on the sheet (or a menu or dialog it
     * opened) closes it. An emoji picked goes into the field where the caret
     * was. With `tab` (the field menu's Insert Emoji) the sheet opens on it,
     * or turns to it if open, rather than closing.
     */
    #openMedia(tab?: MediaTab) {
        const store = this.store;
        const jid = this.chat?.jid ?? '';
        if (!store || !jid) return;
        const k = `${this.acc}\n${jid}`;
        if (tab && this.mediaSheet === k) {
            this.renderRoot.querySelector<AimMediaSheet>('aim-media-sheet')?.show(tab);
            return;
        }
        // The sheet starts on the tab last used: this one, as if picked there.
        if (tab) localSet(MEDIA_TAB_KEY, tab);
        if (!dialogLayout()) {
            store.ui.open('media', { acc: this.acc, jid, insert: (emoji: string) => this.composer?.insertText(emoji) });
            return;
        }
        if (this.mediaSheet === k) return this.#closeMedia();
        this.mediaSheet = k;
        // After this press has gone by, or it would close what it opened.
        setTimeout(() => document.addEventListener('pointerdown', this.#outsideMedia, true));
    }

    #closeMedia() {
        this.mediaSheet = '';
        document.removeEventListener('pointerdown', this.#outsideMedia, true);
    }

    #outsideMedia = (e: Event) => {
        const ui = this.store?.ui.state;
        if (ui?.menu || ui?.dialog) return;
        const path = e.composedPath();
        if (path.some((n) => n instanceof Element && (n.localName === 'aim-media-sheet' || (n.localName === 'button' && n.classList.contains('media'))))) return;
        this.#closeMedia();
    };

    /**
     * Up in an empty field: our newest message that can still be corrected
     * goes into the field as an edit. `preventDefault` tells the composer
     * the key was taken; with nothing to edit it moves the caret as ever.
     */
    #onEditNewest(e: Event) {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const own = newestOwnEditable(this.messages, this.hist?.atTail ?? true);
        if (!own) return;
        e.preventDefault();
        // No edits in a Telegram secret chat: said, never sent.
        if (isMtproto(chat)) return mtproto(store).refuse('edit');
        drafts(store).edit(this.acc, chat.jid, own);
    }

    /**
     * Ctrl+Up / Ctrl+Down in the field (`replyStep`): the reply moves to
     * the message picked, which is scrolled to and lit up a moment, or is
     * dropped past the newest. At the oldest row held, the next page of
     * history is asked for, so the press after it goes on.
     */
    #onReplyStep(e: CustomEvent<{ older: boolean }>) {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const d = drafts(store).get(this.acc, chat.jid);
        const current = d.reply?.key ?? '';
        const next = replyStep(this.messages, current, e.detail.older);
        if (next === undefined) return;
        e.preventDefault();
        if (next === null) {
            drafts(store).cancelReply(this.acc, chat.jid);
            return;
        }
        if (keyOf(next) === current) {
            if (!(this.hist?.olderExhausted ?? true)) store.history.loadOlder();
            return;
        }
        drafts(store).replyTo(this.acc, chat.jid, next);
        store.history.flash(keyOf(next));
        this.#jumpTo = keyOf(next);
        this.#jumpNear = true;
        this.requestUpdate();
    }

    /**
     * "Editing message", or "Reply to …" with one line of the target. In a
     * room the reply names the person rather than the room, which Qt's
     * banner does not; a room's name says nothing about whom one answers.
     */
    /**
     * The "sending as" account: with more than one account, its picture ringed in its colour
     * (state/account-color.ts); a button when another account has this same chat (`#otherAccounts`).
     */
    #sender(store: Store): { label: string; title: string; color: string; acc: string; switchable: boolean } | null {
        // Only accounts switched on count: with the others off there is no one else to send as.
        if (!this.acc || store.state.accounts.filter((a) => a === this.acc || !accountOff(store, a)).length < 2) return null;
        const label = accountLabel(store, this.acc);
        return {
            label,
            title: t('Sending as {account}', { account: `${label} (${this.acc})` }),
            color: accountColor(store, this.acc),
            acc: this.acc,
            switchable: this.#otherAccounts(store).length > 0,
        };
    }

    /**
     * The other accounts with this same chat in their list (the same address) that are switched on and
     * connected now, in the accounts' order: only those are offered (the user, 2026-11-30).
     */
    #otherAccounts(store: Store): string[] {
        const chat = this.chat;
        if (!chat) return [];
        return store.state.accounts.filter(
            (a) => a !== this.acc && store.state.connState[a] === 'connected' && store.state.chats.some((c) => c.acc === a && c.jid === chat.jid && !c.closed),
        );
    }

    /**
     * The sending account's picture tapped (composer.ts `sender-pick`): the accounts with this chat,
     * this one ticked; another opens the same chat on it. Only accounts switched on and connected are listed.
     */
    #onSenderPick = (e: CustomEvent<{ x: number; y: number }>) => {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const jid = chat.jid;
        const item = (a: string): MenuItem => {
            const label = accountLabel(store, a);
            const row = store.state.chats.find((c) => c.acc === a && c.jid === jid);
            const where = a === this.acc ? 'in' : sendAsPlace(row, !!destroyedRooms(store).get(a, jid));
            // On top the name it is seen by (the user, 2026-11-30): a room's own nick for it in a room, else the nick
            // it publishes to everyone (XEP-0172, or its vCard name: own-presence.ts), else the account's name here.
            const seen = (row?.groupchat && row.nick) || ownPresence(store).name(a) || label;
            return {
                label: seen,
                // As Telegram's list: a large row, the picture in the account's colour's ring (two alike told apart), the
                // name over the account's whole address, both cut with "…"; the whole address on a hover too.
                avatar: { acc: a, jid: a, name: label },
                ring: accountColor(store, a),
                large: true,
                subtitle: a,
                tip: a,
                ...(a === this.acc ? { checked: true } : {}),
                ...(where === 'join' ? { dim: 1 as const } : where === 'refused' ? { dim: 2 as const } : {}),
                run: () => {
                    if (a === this.acc) return;
                    if (where === 'refused') return void this.#refusedSendAs(a, row);
                    void store.openChat(jid, a);
                    // Not in the room on that account: it joins, and the room's bar says how it goes (room-gate.ts).
                    if (where === 'join') chatActions(store).joinRoom(a, jid, row?.nick ?? '');
                },
            };
        };
        // None left to switch to since the picture was drawn (one went offline): no menu of one.
        const others = this.#otherAccounts(store);
        if (!others.length) return;
        // Upwards from the picture, its foot just above it: the picture stays in sight (the user, 2026-11-30).
        // The one in use first, ticked; a magnifier at the title opens a field to find one by name or address (the user, 2026-11-30).
        const accounts = [this.acc, ...others];
        store.ui.menu({
            x: e.detail.x,
            y: e.detail.y - 6,
            up: true,
            keepAbove: true,
            search: t('Find an account'),
            title: t('Send as'),
            caps: true,
            items: accounts.map(item),
        });
    };

    /** The "Editing message" bar clicked: the message being edited scrolled to and lit up a moment. */
    #gotoEdited() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const key = drafts(store).get(this.acc, chat.jid).editing;
        if (!key || !this.#find(key)) return;
        store.history.flash(key);
        this.#jumpTo = key;
        // As the Ctrl+Up reply pick: a row already in view leaves the feed
        // where it is, held to the bottom or not; one off screen is brought in.
        this.#jumpNear = true;
        this.requestUpdate();
    }

    #banner(name: string): ComposerBanner | null {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return null;
        const d = drafts(store).get(this.acc, chat.jid);
        if (d.editing && d.caption) {
            const row = this.#find(d.editing);
            const had = !!row && !!row.content?.caption?.trim();
            return { title: had ? t('Editing caption') : t('Adding a caption'), body: '', cancel: t('Cancel edit') };
        }
        if (d.editing) {
            // One line of the message as it stands, as a reply's bar has its target's; a click goes to it.
            // A message no longer held (the feed moved on) leaves the bar as it was, the title alone.
            const row = this.#find(d.editing);
            if (!row) return { title: t('Editing message'), body: '', cancel: t('Cancel edit') };
            const q = quoteParts(messageBody(row), row, '', t('You'));
            return { title: t('Editing message'), kind: q.kind, body: q.words, cancel: t('Cancel edit'), goto: t('Go to the message') };
        }
        if (d.forward) {
            const f = d.forward;
            return {
                title: f.author || t('Forwarded'),
                kind: f.kind,
                body: f.body,
                cancel: t('Cancel forward'),
                forward: true,
                ...(f.thumb ? { thumb: f.thumb } : {}),
                note: forwardRooms(store).line(this.acc, chat.jid, f.as),
            };
        }
        if (!d.reply) return null;
        let who = name;
        if (d.reply.outgoing) who = t('You');
        else if (chat.groupchat && d.reply.author) {
            // A name the room knows stands as it is ("AC/DC" keeps its
            // slash); only a bare occupant JID is cut to its nick.
            const author = d.reply.author;
            who = authors(store).names(this.acc, chat.jid)[author] || author.split('/').pop() || name;
        }
        // A file is its glyph and caption, or "Photo", as the bubble's quote has it.
        const q = quoteParts(d.reply.body, this.#find(d.reply.key), '', who);
        return { title: t('Reply to {who}', { who }), kind: q.kind, body: q.words, cancel: t('Cancel reply') };
    }

    /** The Encryption information window on this chat: a contact's, or a room's. */
    #openEncryption() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        openEncryptionInfo(store, this.acc, chat.jid, chat.groupchat);
    }

    /**
     * The line under the header of a chat that is not encrypted -- turned
     * off, a contact without OMEMO, or a room that cannot use it (open to
     * anyone, or anonymous) -- with the way to the Encryption information
     * window. Quiet on purpose: it says how the next message goes out, it
     * does not ask for anything. None until the state is known, or in
     * the self chat. In a room whose last send failed closed, the line
     * names the members it could not be encrypted to instead, so the
     * failure is not left to the row alone; a send that went to the others
     * without them (`unreachableSent`) has none, its row's "Not delivered
     * to ..." line saying it. A room that was encrypted and can no longer
     * be (`held`) says so, with the way to turn encryption off; one that what
     * is written waits for, why (room-away.ts `roomWaitLine`).
     */
    #plainNotice() {
        const store = this.store;
        const chat = this.chat;
        // A private message goes in the clear, OMEMO being off for them in tacky.
        if (!store || !chat || isSelfChat(chat, this.acc) || isPm(chat) || isSecret(chat)) return nothing;
        const link = html`<button type="button" class="link" @click=${() => this.#openEncryption()}>
            ${t('Encryption information')}
        </button>`;
        if (chat.groupchat) {
            const r = omemoRooms(store).get(this.acc, chat.jid);
            // Not in a room we have left or not joined: its Join says enough; nor where the composer's place says it (room-mode.ts).
            const wait = roomModeGate(chat) ? '' : roomWaitLine(store, this.acc, chat);
            const waits = wait ? html`<div class="plain-notice waiting" role="status"><span>${wait}</span></div>` : nothing;
            if (!r.known) return waits;
            if (r.enabled && r.unreachable.length && !r.unreachableSent) {
                const who = r.unreachable
                    .map((m) => `${this.#memberName(m.jid)} (${unreachableReason(m.reason)})`)
                    .join(', ');
                return html`<div class="plain-notice unreachable" role="alert">
                    ${icon('lock', 16)}
                    <span>${t('Not sent: it could not be encrypted for {members}', { members: who })}</span>
                    ${link}
                </div>`;
            }
            // One that became a MUX room waits for the user's word in the same way (state/lobby-choice.ts).
            const choice = chat.mux_lobby_choice === 'required';
            if (r.held || choice) {
                return html`<div class="plain-notice unreachable held" role="alert">
                    ${icon('lock', 16)}
                    <span>${roomHeldLine()}</span>
                    <button
                        type="button"
                        class="link"
                        @click=${() =>
                            void this.#disableEncryption(chat, () => {
                                if (choice) void lobbyChoice(store, this.acc, chat.jid, 'clear');
                                else omemoRooms(store).setEnabled(this.acc, chat.jid, false);
                            })}
                    >
                        ${t('Disable encryption')}
                    </button>
                </div>`;
            }
            // A room in the clear says nothing of it: most rooms are, and the
            // banner would only be noise there.
            return waits;
        }
        return nothing;
    }

    /** A Matrix gateway's chat while Megolm is switched off here, not known to be encrypted: what is sent goes in the clear. */
    #matrixOff(): boolean {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || isPm(chat) || !buildProtocols(store).off('olm')) return false;
        return gatewayChats(store).want(this.acc, roomOf(chat.jid))?.kind === 'matrix';
    }

    /** ...said over the composer, with the way to the switch; a chat known to be sealed has no composer (requires-gate.ts). */
    #matrixOffLine() {
        if (!this.#matrixOff()) return nothing;
        return html`<div class="plain-notice matrix-off" role="status">
            ${icon('lockOpen', 16)}<span>${t('Matrix encryption is off. Messages here are not encrypted.')}</span>
            <button type="button" class="link" @click=${() => this.store?.ui.open('preferences', { section: 'expert' })}>${tc('settings', 'Advanced settings')}</button>
        </div>`;
    }

    /**
     * What the "not end-to-end encrypted" card says, or '' when it is not
     * up: a 1:1 known to be in the clear, its card not closed here. A
     * gateway's chat has it too, in the gateway's words.
     */
    #plainCardText(): string {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || chat.groupchat || isSelfChat(chat, this.acc) || isPm(chat) || isMtproto(chat) || isSecret(chat)) return '';
        // The line over the composer says it (#matrixOffLine).
        if (plainCardClosed(this.acc, chat.jid) || this.#matrixOff()) return '';
        const mx = this.#matrix();
        if (mx) return mx.encrypted ? '' : t('This Matrix chat is not end-to-end encrypted');
        const via = encryptionGateway(store, this.acc, chat.jid);
        if (via) return gatewayCardText(via);
        const s = omemoChats(store).get(this.acc, chat.jid);
        // Being asked once more, for some seconds: the card stays in its place and claims nothing.
        if (s.again) return t('Encryption not known yet');
        return s.known && !s.enabled ? t('Messages in this chat are not end-to-end encrypted') : '';
    }

    /**
     * "Messages in this chat are not end-to-end encrypted", as a card over the top of
     * the feed in the keys-to-review card's style, without the way to
     * Encryption information and with a close this device remembers for the
     * chat. The padlock still says it, and still opens
     * the choice.
     */
    #plainCard() {
        const chat = this.chat;
        const text = this.#plainCardText();
        if (!chat || !text) return nothing;
        return html`<div class="plain-card">
            <div class="bar" role="status">
                ${icon(this.#looking() ? 'key' : 'lockOpen', 16)}
                <span class="text">${text}</span>
                <button
                    type="button"
                    class="close"
                    title=${t('Close')}
                    @click=${() => {
                        closePlainCard(this.acc, chat.jid);
                        this.requestUpdate();
                    }}
                >
                    ${icon('close', 16)}<span class="sr-only">${t('Close')}</span>
                </button>
            </div>
        </div>`;
    }

    /**
     * What we make of the key an OMEMO message was sealed with, for its
     * shield (shield.ts): an incoming row's key found by `sender_fp` in the
     * list that holds it (`#keysOf`: the chat's, or for a room's private
     * message the occupant's real contact's); our own row by the weakest of
     * every device it went to, theirs and our own other ones (`#ownSend`):
     * `verified`, `trusted` or `undecided`. "" where it is not known. The
     * lists are followed, so a trust change redraws.
     */
    #senderTrust(chat: ChatEntry, m: Message): string {
        const store = this.store;
        if (store && m.encryption === 'matrix') return this.#matrixSenderTrust(chat, m);
        // A row another device handed over was read there, not here: no trust of ours.
        if (!store || !keyed(m) || m.transferred_from) return '';
        if (m.is_outgoing) {
            const send = this.#ownSend(chat, m);
            if (!send) return '';
            return send.trust === 'verified' || send.trust === 'trusted' ? send.trust : 'undecided';
        }
        if (!m.sender_fp) return '';
        const row = this.#keysOf(chat, m.sender_fp, m)?.byFingerprint(m.sender_fp);
        if (!row) return '';
        return row.trust === 'trusted' && row.verified ? 'verified' : row.trust;
    }

    /**
     * The devices our own OMEMO row went to and how far they are trusted
     * (shield.ts `outgoingTrust`): the chat's list (a room's: every member's
     * but ours) and our account's own, this device left out, each as
     * libtacky picks whom to encrypt to. Null for a row of no OMEMO, or
     * where the chat has no list (a room's private message). Both lists are
     * followed.
     */
    #ownSend(chat: ChatEntry, m: Message): { trust: string; weak: { device: OmemoDevice; mine: boolean }[] } | null {
        const store = this.store;
        if (!store || !m.is_outgoing || !keyed(m) || m.transferred_from) return null;
        const keys = this.#keys(chat, m);
        if (!keys) return null;
        const own: KeyList = m.encryption === 'openpgp' ? sealedKeys(store, this.acc, this.acc) : omemoDevices(store, this.acc, this.acc);
        this.#follow(`own\n${this.acc}\n${m.encryption}`, own);
        const { trust, weak } = outgoingTrust(keys.rows, own.rows, keys.blindTrust, this.acc, m.sender_fp ?? '');
        const mine = new Set(own.rows);
        return { trust, weak: weak.map((device) => ({ device, mine: mine.has(device) })) };
    }

    /**
     * The devices that leave our own row unchecked, for its shield's line:
     * by name while there are NAMED_WEAK or fewer, else how many ("15
     * devices"); "" when none does.
     */
    #weakDevices(chat: ChatEntry, m: Message): string {
        const weak = this.#ownSend(chat, m)?.weak ?? [];
        if (weak.length > NAMED_WEAK) return tn('{n} device', '{n} devices', weak.length);
        return weak.map((w) => this.#deviceName(w.device, w.mine)).join(', ');
    }

    /**
     * What the shield menu of our own row says when it went to more devices
     * nobody decided about than it names: "Sent to 3 devices of Pavel and
     * 12 of yours that nobody has decided about"; in a room, the members'
     * devices by how many members hold them.
     */
    #weakSummary(chat: ChatEntry, theirs: readonly OmemoDevice[], mine: readonly OmemoDevice[]): string {
        let peer = '';
        if (theirs.length && chat.groupchat) {
            const members = new Set(theirs.map((d) => d.jid ?? '')).size;
            peer = tn('{n} device of {members}', '{n} devices of {members}', theirs.length, {
                members: tn('{n} room member', '{n} room members', members),
            });
        } else if (theirs.length) {
            peer = tn('{n} device of {contact}', '{n} devices of {contact}', theirs.length, { contact: chat.name || this.#memberName(chat.jid) });
        }
        if (!mine.length) return t('Sent to {devices} that nobody has decided about', { devices: peer });
        if (!peer) return tn('Sent to {n} of your devices that nobody has decided about', 'Sent to {n} of your devices that nobody has decided about', mine.length);
        return t('Sent to {devices} that nobody has decided about', {
            devices: t('{theirs} and {mine}', { theirs: peer, mine: tn('{n} of yours', '{n} of yours', mine.length) }),
        });
    }

    /** A device by name: its published one, else "Device <id>"; ours marked "(you)", a room member's with the member before it. */
    #deviceName(d: OmemoDevice, mine: boolean): string {
        const name = keyName(this.store, this.acc, mine ? this.acc : d.jid || this.chat?.jid || '', d);
        if (mine) return `${name} ${t('(you)')}`;
        if (this.chat?.groupchat && d.jid) return `${this.#memberName(d.jid)}: ${name}`;
        return name;
    }

    /** The device a row came from, for its shield's second line: the list that holds its key, or ours for our own row. */
    #senderDevice(chat: ChatEntry, m: Message): string {
        const store = this.store;
        if (store && m.encryption === 'matrix') {
            if (m.is_outgoing && !m.sender_fp) return t('This device');
            const d = matrixChats(store).deviceByKey(this.acc, chat.jid, m.sender_fp ?? '');
            return d ? d.name || d.device_id : '';
        }
        if (!store || m.encryption !== 'omemo' || m.transferred_from) return '';
        const theirs = !m.is_outgoing && m.sender_fp ? this.#keysOf(chat, m.sender_fp) : this.#keys(chat);
        return senderDevice(m, theirs, m.is_outgoing && m.sender_fp ? omemoDevices(store, this.acc, this.acc) : null, (d) =>
            keyName(store, this.acc, m.is_outgoing ? this.acc : d.jid || chat.jid, d),
        );
    }

    /**
     * The trust list that holds an incoming key: the chat's (a contact's,
     * or a room's of every member's devices) when it does; else, in a room
     * or a room's private message, the list of the JID libtacky names as the
     * key's (`keyOwners`, `omemo find_key`). A private message is read with
     * the occupant's real JID's sessions, so its key is in that contact's
     * list, never the room/nick chat's, which has none; a room message from
     * someone the room no longer counts as a member is the same. That list
     * is followed as the chat's is, so a Refuse or a Trust made anywhere
     * redraws the row, and its menu acts on it. Where no one is named (asked
     * yet, or a key no device holds) it is the chat's, or nothing, and the
     * row reads libtacky's flag as undecided, never as refused.
     */
    #keysOf(chat: ChatEntry, fingerprint: string, m?: Message): KeyList | null {
        const store = this.store;
        const own = this.#keys(chat, m);
        if (!store || !fingerprint || m?.encryption === 'openpgp' || own?.byFingerprint(fingerprint)) return own;
        if (!chat.groupchat && !isPm(chat)) return own;
        // Another chat's: the lists its rows' keys led to are not this one's.
        const here = `${this.acc}\n${chat.jid}`;
        if (this.#ownersChat !== here) {
            for (const off of this.#ownersOff.values()) off();
            this.#ownersOff.clear();
            this.#ownersChat = here;
        }
        const owners = keyOwners(store, this.acc);
        this.#follow(`owners\n${this.acc}`, owners);
        const jid = owners.owner(fingerprint);
        if (!jid) return own;
        const keys = omemoDevices(store, this.acc, jid);
        this.#follow(`${this.acc}\n${jid}`, keys);
        return keys.byFingerprint(fingerprint) ? keys : own;
    }

    /** Redraw when `what` changes, once per key until the chat changes. */
    #follow(key: string, what: { subscribe(fn: () => void): () => void }): void {
        if (this.#ownersOff.has(key)) return;
        this.#ownersOff.set(key, what.subscribe(() => this.rev++));
    }

    /** The lists `#keysOf` follows beside the chat's, and the owners' answers. */
    #ownersOff = new Map<string, () => void>();
    #ownersChat = '';

    /**
     * A message's shield, right-clicked or held (message-row.ts): the trust
     * menu of the key that sealed it. A key trusted without
     * checking, or undecided, is offered Trust this key and Refuse this
     * key (`omemo trust`, on the member that holds it in a room) -- a key of
     * a device of our own Verify (the verify window, the one way our own
     * devices become trusted) in place of Trust; any other
     * -- verified, refused, compromised, or a key the list does not hold --
     * only says how it stands. Encryption information under them either way.
     */
    #onShieldMenu = (e: CustomEvent<{ key: MsgKey; outgoing?: boolean; fingerprint: string; title: string; subtitle?: string; trustable: boolean; x: number; y: number }>) => {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const { fingerprint, title, x, y } = e.detail;
        if (e.detail.outgoing) {
            this.#ownShieldMenu(e.detail.key, title, e.detail.subtitle, x, y);
            return;
        }
        const keys = this.#keysOf(chat, fingerprint, this.#find(e.detail.key) ?? undefined);
        const row = keys?.byFingerprint(fingerprint);
        const open = row && settable(row) && (row.trust === 'undecided' || (row.trust === 'trusted' && !row.verified));
        const items: MenuItem[] = [];
        if (keys && open && e.detail.trustable) {
            items.push(
                row && keys.ownRow(row)
                    ? { label: t('Verify'), icon: 'shieldCheck', run: () => void ownVerify(store).start(this.acc, row.device) }
                    : { label: t('Trust this key'), icon: 'shieldCheck', run: () => keys.trustKey(fingerprint, 'trusted') },
                { label: t('Refuse this key'), icon: 'shieldCross', danger: true, run: () => keys.trustKey(fingerprint, 'untrusted') },
            );
        }
        items.push({ label: t('Encryption information'), icon: 'info', separator: items.length > 0, run: () => this.#openEncryption() });
        store.ui.menu({ x, y, title, subtitle: e.detail.subtitle || fingerprintGroups(fingerprint).join(' ') || undefined, items });
    };

    /**
     * Our own row's shield menu: its line, and when devices it went to are
     * ones nobody decided about, the way to settle them here. Up to
     * NAMED_WEAK of them get a Trust item each by name (on the list that
     * holds it: the chat's), a device of our own a Verify item (the verify
     * window: our own devices are trusted through it alone). More -- an
     * account that kept every reinstall's device -- get one line that counts
     * them, theirs and ours apart, and Review devices… (the Encryption
     * information window at the first undecided one: the chat's, or ours
     * when only ours are) and Trust {contact}'s new devices when they have
     * any, trusting without verifying; ours are left to Review devices….
     * Encryption information under them for the rest.
     */
    #ownShieldMenu(key: MsgKey, title: string, subtitle: string | undefined, x: number, y: number) {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const m = this.messages.find((r) => keyOf(r) === key && r.is_outgoing);
        const send = m ? this.#ownSend(chat, m) : null;
        const keys = this.#keys(chat, m);
        const weak = send?.weak ?? [];
        const items: MenuItem[] = [];
        if (weak.length > NAMED_WEAK) {
            const theirs = weak.filter((w) => !w.mine).map((w) => w.device);
            const mine = weak.filter((w) => w.mine).map((w) => w.device);
            items.push({ label: t('Review devices…'), icon: 'shieldQuestion', run: () => this.#reviewDevices(theirs.length === 0) });
            if (theirs.length && keys) {
                items.push({
                    label: chat.groupchat ? t("Trust the members' new devices") : t("Trust {contact}'s new devices", { contact: chat.name || this.#memberName(chat.jid) }),
                    icon: 'shieldCheck',
                    run: () => keys.trustUnchecked(theirs.map((d) => d.fingerprint)),
                });
            }
            items.push({ label: t('Encryption information'), icon: 'info', separator: true, run: () => this.#openEncryption() });
            store.ui.menu({ x, y, title, subtitle: this.#weakSummary(chat, theirs, mine), items });
            return;
        }
        for (const w of weak) {
            if (w.mine) {
                items.push({ label: t('Verify {device}', { device: this.#deviceName(w.device, true) }), icon: 'shieldCheck', run: () => void ownVerify(store).start(this.acc, w.device.device) });
                continue;
            }
            if (!keys || !settable(w.device)) continue;
            items.push({ label: t('Trust {device}', { device: this.#deviceName(w.device, false) }), icon: 'shieldCheck', run: () => keys.trustKey(w.device.fingerprint, 'trusted') });
        }
        items.push({ label: t('Encryption information'), icon: 'info', separator: items.length > 0, run: () => this.#openEncryption() });
        store.ui.menu({ x, y, title, subtitle: subtitle || undefined, items });
    }

    /** The Encryption information window at the first device nobody decided about: the chat's, or our own account's (`ours`). */
    #reviewDevices(ours: boolean) {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        if (ours) openEncryptionInfo(store, this.acc, this.acc, false, true);
        else openEncryptionInfo(store, this.acc, chat.jid, chat.groupchat, true);
    }

    /**
     * The chat's trust list (a room's: every member's devices), watched so a
     * change redraws: of what the chat goes by now, or of what sealed `m`,
     * which may be from before the chat's encryption was changed.
     */
    #keys(chat: ChatEntry, m?: Message): KeyList | null {
        const store = this.store;
        if (!store || isPm(chat)) return null;
        const subject = chat.groupchat ? roomOf(chat.jid) : chat.jid;
        const now = keyList(store, this.acc, subject);
        if (m && (m.encryption === 'openpgp') !== !!now.sealed) {
            const then = m.encryption === 'openpgp' ? sealedKeys(store, this.acc, subject) : omemoDevices(store, this.acc, subject);
            this.#follow(`then\n${subject}\n${m.encryption}`, then);
            return then;
        }
        const keys = now;
        const watch = `${this.acc}\n${subject}\n${keys.sealed ?? ''}`;
        if (this.#keysWatched !== watch) {
            this.#keysOff?.();
            this.#keysWatched = watch;
            this.#keysOff = keys.subscribe(() => this.rev++);
        }
        return keys;
    }

    #keysWatched = '';
    #keysOff: (() => void) | undefined;

    /** Who read a row, as faces: the eye's hover card (message-row.ts `#seenCard`). */
    #seenBy = (m: Message): SeenFace[] => {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return [];
        return seenFaces(this.acc, chat.jid, readersOfRow(store, this.acc, chat, m));
    };

    /** A tap on an eye: "Read by N", every reader, as the menu's "N views" opens it, at the eye. */
    #onSeenReaders = (e: CustomEvent<{ key: MsgKey; x: number; y: number }>) => {
        const store = this.store;
        const chat = this.chat;
        const m = this.#find(e.detail.key);
        if (!store || !chat || !m) return;
        const list = readersOfRow(store, this.acc, chat, m);
        if (list.length) openReaders(store, this.acc, chat.jid, list, { x: e.detail.x, y: e.detail.y });
    };

    /** A room member by the roster's name, else the bare JID. */
    #memberName(jid: string): string {
        return rosterName(this.store, this.acc, jid) || chatNameOf(this.store, this.acc, jid);
    }

    /**
     * A membership row's person, as the members' list names them
     * (state/member-name.ts): the roster's name first, else the nick the
     * room named, else the name libtacky found, else the JID's local part.
     */
    #membershipName(m: Message): string {
        const c = m.content;
        // A nick change is told by the nicks ("carol is now Caz").
        if (c?.kind === 'renamed' && c.nick) return c.nick;
        return memberName(this.store, this.acc, { nick: c?.nick ?? '', jid: c?.jid ?? '', name: c?.name ?? '' }) || membershipName(m);
    }

    /**
     * The padlock, drawn only once the chat's state is known: a 1:1's from
     * `chat_state`, a room's from `room_status` -- closed while its
     * messages are encrypted, open when switched off or when the room
     * cannot use OMEMO. In the header before the call button, with no
     * version beside it. Where the chat can be
     * encrypted, a tap (a left click) opens the OMEMO keys window and a
     * right click, a long press or the context-menu key the selector, OMEMO
     * or No encryption.
     * Where it cannot -- through a gateway, a room open to anyone, a
     * contact without OMEMO -- a tap opens the menu that says why and
     * the other gestures the window.
     */
    #lockButton() {
        const gone = this.store && this.chat && !isPm(this.chat) && !isMtproto(this.chat) ? buildProtocols(this.store).gone(this.acc, this.chat.jid) : '';
        // Encrypted with what this build has not: nothing to open or to choose, and never "not encrypted".
        if (gone) return html`<button class="tool lock gone" title=${goneLine(this.store!, gone)} aria-disabled="true">${icon('lock', 18)}<span class="sr-only">${goneLine(this.store!, gone)}</span></button>`;
        const on = this.#lockOn();
        if (on === null) return this.#lookingButton();
        const chat = this.chat;
        const mx = this.#matrix();
        const mark = on && !mx ? this.#chatShield() : null;
        const via = this.#gateway();
        // A MUX channel (not its lobby) is an OMEMO room that is always
        // encrypted: no selector, a tap or a hold opens its keys.
        // So is a Delta Chat chat, a contact's or a group's.
        const forced = this.#sealed() === 'chatmail';
        if (!mx && !via && (forced || this.#channelForced())) {
            // The label follows the icon: open while libtacky does not take the channel as encrypted.
            const what = !on ? t('Not end-to-end encrypted') : forced ? (chat?.groupchat ? t('Encrypted with OpenPGP') : (mark?.label ?? t('Encrypted with OpenPGP'))) : mark ? (touchWords() ? t('{what}; tap for the OMEMO keys', { what: mark.label }) : t('{what}; click for the OMEMO keys', { what: mark.label })) : t('Encrypted with OMEMO');
            const keys = () => this.#openEncryption();
            return html`<button
                class="tool lock channel-lock ${on ? '' : 'lock--off'}"
                title=${what}
                aria-pressed=${on ? 'true' : 'false'}
                aria-haspopup="dialog"
                @click=${keys}
                @contextmenu=${(e: MouseEvent) => (e.preventDefault(), keys())}
            >
                ${icon(on ? 'lock' : 'lockOpen', 18)}<span class="sr-only">${spoken(what)}</span>
            </button>`;
        }
        // A Matrix chat is never switched here (it is #gateway()'s, so not #lockSwitchable()): a tap opens
        // its menu (#matrixMenu), a right click or a long press its Matrix keys window.
        const swaps = this.#lockSwitchable();
        // Whether the selector (or, without OMEMO, the tap's menu) will offer Megolm, asked ahead so it is known by the time it opens.
        this.#megolmOffer();
        if (chat) this.#pgpItem(chat);
        const touch = touchWords();
        const title = mx
            ? on
                ? this.store && matrixChats(this.store).atGateway(this.acc, this.chat!.jid)
                    ? touch
                        ? t('{what}; tap for the encryption, hold for the Matrix keys', { what: `${this.#matrixLine(true)} · ${matrixShieldLabel(mx.trust)}` })
                        : t('{what}; click for the encryption, right-click for the Matrix keys', { what: `${this.#matrixLine(true)} · ${matrixShieldLabel(mx.trust)}` })
                    : touch
                      ? t('{what}; tap for the encryption, hold for the keys', { what: matrixShieldLabel(mx.trust) })
                      : t('{what}; click for the encryption, right-click for the keys', { what: matrixShieldLabel(mx.trust) })
                : this.#matrixLine(false)
            : via
            ? t('Not end-to-end encrypted')
            : swaps
              ? mark && this.#sealed()
                  ? touch
                      ? t('{what}; tap for the keys, hold to choose the encryption', { what: mark.label })
                      : t('{what}; click for the keys, right-click to choose the encryption', { what: mark.label })
                  : mark
                  ? touch
                      ? t('{what}; tap for the OMEMO keys, hold to choose the encryption', { what: mark.label })
                      : t('{what}; click for the OMEMO keys, right-click to choose the encryption', { what: mark.label })
                  : touch
                    ? t('Not end-to-end encrypted; tap for the OMEMO keys, hold to choose the encryption')
                    : t('Not end-to-end encrypted; click for the OMEMO keys, right-click to choose the encryption')
              : mark
                ? touch
                    ? t('{what}; tap to choose the encryption, hold for encryption information', { what: mark.label })
                    : t('{what}; click to choose the encryption, right-click for encryption information', { what: mark.label })
                : this.#roomNever() || t('Not end-to-end encrypted');
        // What a tap opens, and what a right click or a long press opens.
        const tap = (at: { x: number; y: number }) => (swaps ? this.#openEncryption() : this.#lockMenu(at));
        const hold = (at: { x: number; y: number }) => (swaps ? this.#lockSelector(at) : this.#openEncryption());
        return html`<button
            class="tool lock ${on ? '' : 'lock--off'}"
            title=${title}
            aria-pressed=${on ? 'true' : 'false'}
            aria-haspopup=${swaps ? 'dialog' : 'menu'}
            @click=${(e: MouseEvent) => {
                // The click that ends a long press opens nothing more.
                if (this.#lockSwallow) {
                    this.#lockSwallow = false;
                    return;
                }
                tap(below(e.currentTarget as Element));
            }}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                // A finger's long press may bring this too: it is answered
                // once, by whichever comes first.
                const pressing = this.#lockPress !== undefined;
                this.#cancelLockPress();
                if (this.#lockSwallow && !pressing) return;
                if (pressing) this.#lockSwallow = true;
                hold(below(e.currentTarget as Element));
            }}
            @pointerdown=${(e: PointerEvent) => {
                this.#cancelLockPress();
                this.#lockSwallow = false;
                if (e.pointerType !== 'touch') return;
                const el = e.currentTarget as Element;
                this.#lockPress = setTimeout(() => {
                    this.#lockPress = undefined;
                    this.#lockSwallow = true;
                    hold(below(el));
                }, 500);
            }}
            @pointerup=${() => this.#cancelLockPress()}
            @pointercancel=${() => this.#cancelLockPress()}
        >
            ${mx && on
                ? html`<span class="matrix-shield" data-matrix-trust=${mx.trust}
                      >${this.chat?.mux_room && megolmMode(this.chat)
                          ? megolmMarked(shield(matrixShieldTrust(mx.trust), matrixShieldFill(mx.trust), 18))
                          : shield(matrixShieldTrust(mx.trust), matrixShieldFill(mx.trust), 18)}</span
                  >`
                : icon(on ? 'lock' : 'lockOpen', 18)}<span class="sr-only">${spoken(title)}</span>
        </button>`;
    }

    /** Whether a contact's devices are still being looked for (state/omemo-chat.ts), so nothing can be said of the chat's encryption. */
    #looking(): boolean {
        const chat = this.chat;
        return !!this.store && !!chat && !chat.groupchat && this.#lockOn() === null && !isPm(chat) && !isMtproto(chat) && !isSecret(chat) && omemoChats(this.store).get(this.acc, chat.jid).reason === 'looking';
    }

    /** In the padlock's place then: a key, neither open nor closed, whose menu is the padlock's selector, so either way can still be chosen. */
    #lookingButton() {
        if (!this.#looking()) return nothing;
        const what = t('Encryption not known yet');
        const choose = (e: Event) => (e.preventDefault(), this.#lockSelector(below(e.currentTarget as Element)));
        return html`<button class="tool looking" title=${what} aria-haspopup="menu" @click=${choose} @contextmenu=${choose}>${icon('key', 18)}<span class="sr-only">${what}</span></button>`;
    }

    /** What seals the chat instead of OMEMO, Megolm and the secret chats (state/key-list.ts): OpenPGP the user chose, or a Delta Chat contact's or group's. */
    #sealed(): 'openpgp' | 'chatmail' | '' {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || isPm(chat) || isMtproto(chat) || isSecret(chat)) return '';
        if (chat.groupchat) return mailChats(store).carries(this.acc, chat.jid) ? 'chatmail' : '';
        return sealedBy(store, this.acc, chat.jid);
    }

    /** The selector's OpenPGP item, where the contact has a key (state/openpgp.ts `offered`) or the chat is set to it. */
    #pgpItem(chat: ChatEntry): MenuItem[] {
        const store = this.store;
        if (!store || chat.groupchat || isSelfChat(chat, this.acc) || this.#sealed() === 'chatmail') return [];
        const pgp = openPgp(store);
        const on = pgp.chat(this.acc, chat.jid).enabled;
        if (!on && !pgp.offered(this.acc, chat.jid)) return [];
        return [{ label: t('OpenPGP'), icon: 'lock', checked: on, run: () => void (on ? undefined : this.#setPgp(chat, true)) }];
    }

    async #setPgp(chat: ChatEntry, on: boolean): Promise<boolean> {
        const store = this.store;
        if (!store) return false;
        try {
            await openPgp(store).setChat(this.acc, chat.jid, on);
            return true;
        } catch (err) {
            store.ui.toast(t('Could not encrypt the chat: {reason}', { reason: reason(err) }), 5000);
            return false;
        }
    }

    /**
     * The Megolm chat's line: "Encrypted with Megolm" between XMPP accounts;
     * at a Matrix gateway a 1:1's "Via Matrix, end-to-end encrypted", a
     * room's "This room is encrypted on Matrix".
     */
    #matrixLine(encrypted: boolean): string {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return '';
        if (!matrixChats(store).atGateway(this.acc, chat.jid)) return t('Encrypted with Megolm');
        return chat.groupchat ? matrixRoomLine(encrypted) : matrixLine(gatewayFor(store, this.acc, chat.jid), encrypted);
    }

    /**
     * A Megolm chat's padlock menu: what the chat is, "Encrypt this chat
     * (Matrix)" while a gateway's chat is not (once on, a Megolm chat
     * stays encrypted, so there is no switch back), "Verify with emoji" in
     * a 1:1 whose devices are not all verified, and the Encryption
     * information window. Between XMPP accounts the line alone, no
     * gateway's why under it.
     */
    #matrixMenu(at: { x: number; y: number }, encrypted: boolean, trust: string) {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const room = chat.groupchat;
        const gateway = matrixChats(store).atGateway(this.acc, chat.jid);
        const via = room || !gateway ? null : gatewayFor(store, this.acc, chat.jid);
        const items: MenuItem[] = [];
        if (!encrypted) {
            items.push({
                label: t('Encrypt this chat (Matrix)'),
                icon: 'lock',
                run: () => {
                    matrixChats(store)
                        .setEncrypted(this.acc, chat.jid)
                        .catch((err: unknown) => store.ui.toast(t('Could not encrypt the chat: {reason}', { reason: reason(err) }), 5000));
                },
            });
        }
        const peer = room ? '' : matrixChats(store).peerMxid(this.acc, chat.jid);
        if (encrypted && peer && trust !== 'verified') {
            items.push({
                label: t('Verify with emoji'),
                icon: 'shieldCheck',
                run: () => {
                    matrixChats(store)
                        .verify(this.acc, peer)
                        .catch((err: unknown) => store.ui.toast(t('Could not start the verification: {reason}', { reason: reason(err) }), 5000));
                },
            });
        }
        items.push({ label: gateway ? t('Matrix keys') : t('Encryption information'), icon: 'info', separator: items.length > 0, run: () => this.#openEncryption() });
        const subtitle = gateway ? matrixExplanation(via, encrypted, room) : undefined;
        store.ui.menu({ x: at.x, y: at.y, title: this.#matrixLine(encrypted), ...(subtitle ? { subtitle } : {}), items });
    }

    /**
     * The header's shield (shield.ts), for an encrypted chat: the weakest
     * trust among its active devices (a room's: every member's) and the
     * OMEMO version it sends with now -- a 1:1's `chat_state` profiles, a
     * room's last send.
     */
    #chatShield() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return null;
        const keys = this.#keys(chat);
        const trust = chatTrust(keys?.rows ?? []);
        const profiles = chat.groupchat
            ? [omemoRooms(store).get(this.acc, roomOf(chat.jid)).profile].filter(Boolean)
            : omemoChats(store).get(this.acc, chat.jid).profiles;
        return { trust, fill: shieldFill(profiles), label: shieldLabel(trust, profiles, changedOnly(keys?.rows ?? [])) };
    }

    /**
     * A Matrix row's trust for its shield (shield.ts `matrixShieldTrust`):
     * an incoming row's device found by its Ed25519 key (`sender_fp`)
     * among the chat's members, read with libtacky's `untrusted_sender`
     * (state/matrix.ts `matrixRowTrust`: `blocked` only for a device the
     * user blocked, `untrusted` for a flagged one otherwise, else the
     * device's word, "" while unknown); our own row the chat's, `verified`
     * when every device it went to is.
     */
    #matrixSenderTrust(chat: ChatEntry, m: Message): string {
        const store = this.store;
        if (!store) return '';
        const chats = matrixChats(store);
        if (m.is_outgoing) return chats.entry(this.acc, chat.jid)?.trust === 'verified' ? 'verified' : 'unverified';
        const flagged = m.untrusted_sender === true;
        return matrixRowTrust(chats.deviceByKey(this.acc, chat.jid, m.sender_fp ?? ''), flagged, flagged && chats.userVerified(this.acc, chat.jid, chat.groupchat ? m : undefined));
    }

    /** The chat's Matrix facts (`ChatEntry.matrix`), null for a chat that is no Matrix chat, and for a room's private message. */
    #matrix() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || isPm(chat)) return null;
        const mx = matrixChats(store);
        const entry = mx.entry(this.acc, chat.jid);
        // Its members and their devices, asked once, for the rows' shields.
        if (entry) mx.view(this.acc, chat.jid);
        return entry;
    }

    /**
     * The gateway a 1:1 chat goes through (state/gateway-chat.ts), or a
     * room's (omemo-room.ts `gatewayOf`: libtacky's reason `gateway`, or a
     * Telegram group at the Telegram gateway's domain), where OMEMO is no
     * more possible than in a 1:1 through it. Null for any other.
     */
    #gateway() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || isPm(chat)) return null;
        return chat.groupchat ? omemoRooms(store).gatewayOf(this.acc, chat.jid) : encryptionGateway(store, this.acc, chat.jid);
    }

    #lockPress: ReturnType<typeof setTimeout> | undefined;
    /** Set when a long press opened the window, so the click (or context menu) that ends it opens nothing more. */
    #lockSwallow = false;

    #cancelLockPress() {
        clearTimeout(this.#lockPress);
        this.#lockPress = undefined;
    }

    /** Whether the chat is encrypted, or null while that is not known (and for a private message, which has no padlock). */
    #lockOn(): boolean | null {
        const store = this.store;
        const chat = this.chat;
        // A Telegram secret chat is Telegram's encryption, its bar says so; an
        // OTR one's padlock is its own (#secretHeader): no OMEMO padlock.
        if (!store || !chat || isPm(chat) || isMtproto(chat) || isSecret(chat)) return null;
        // A Matrix chat is Matrix's encryption, never OMEMO's.
        const mx = this.#matrix();
        if (mx) return mx.encrypted;
        // Encrypted there, and Megolm off here: OMEMO has no word in it, and no row of it is "Not encrypted".
        if (buildProtocols(store).gone(this.acc, chat.jid) === 'olm') return null;
        // A Megolm channel on a device with Megolm off: no OMEMO padlock (its composer says "Needs Megolm.").
        if (chat.mux_room && megolmMode(chat)) return null;
        // Not said yet, or a way we do not know: the composer's line says it (views/room-mode.ts).
        if (chat.mux_encryption === 'unknown' || chat.mux_encryption === 'unsupported') return null;
        if (chat.groupchat) {
            // A gateway's room: open (omemo-room.ts keeps it off).
            if (this.#gateway()) return false;
            // A channel made without encryption is known as that before the room says anything.
            if (isClearChannel(chat)) return false;
            const r = omemoRooms(store).get(this.acc, chat.jid);
            return r.known ? r.enabled : null;
        }
        const s = omemoChats(store).get(this.acc, chat.jid);
        return s.known ? s.enabled : null;
    }

    /**
     * Whether the chat on screen is a MUX channel other than its lobby, an
     * OMEMO room that cannot be switched to plain text (2026-11-28).
     */
    #channelForced(): boolean {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || this.#matrix()) return false;
        return isForcedChannel(store, this.acc, chat);
    }

    /**
     * The one line of a room no end-to-end encryption can work in (open to
     * anyone, or anonymous: omemo-room.ts roomOmemoImpossible), '' for any
     * other chat. Such a room offers no switch, OMEMO's or Megolm's.
     */
    #roomNever(): string {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || !chat.groupchat || isPm(chat) || (chat.mux_room && megolmMode(chat)) || this.#gateway() || this.#matrix()) return '';
        return roomOmemoImpossible(omemoRooms(store).get(this.acc, chat.jid));
    }

    /**
     * Whether the chat can be switched between OMEMO and no encryption from
     * the padlock: known, not through a gateway, and encrypted now or able
     * to be (a members-only non-anonymous room, a contact announcing OMEMO).
     */
    #lockSwitchable(): boolean {
        const store = this.store;
        const chat = this.chat;
        // A Megolm chat is never switched back: its padlock is #matrixMenu's.
        if (!store || !chat || isPm(chat) || isMtproto(chat) || this.#gateway() || this.#channelForced() || this.#matrix()) return false;
        if (chat.groupchat) return roomSwitchable(omemoRooms(store).get(this.acc, chat.jid));
        const s = omemoChats(store).get(this.acc, chat.jid);
        if (notOmemo(s)) return s.reason === 'openpgp';
        return s.reason === 'looking' || (s.known && (s.enabled || canEnable(s)));
    }

    /**
     * The padlock's selector, on a right click, a long press or the
     * context-menu key: OMEMO (`set_enabled 1`; the
     * mode stays auto) and No encryption (`set_enabled 0`, asked first as
     * the switch-off always was); the one in force checked. Nothing else:
     * the OMEMO keys window is the tap.
     */
    #lockSelector(at: { x: number; y: number }) {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || !this.#lockSwitchable()) return;
        const room = roomOf(chat.jid);
        const pgp = this.#sealed() === 'openpgp';
        const looking = this.#looking();
        const on = chat.groupchat ? omemoRooms(store).get(this.acc, chat.jid).enabled : this.#lockOn() === true;
        const set = chat.groupchat
            ? (v: boolean) => omemoRooms(store).setEnabled(this.acc, room, v)
            : async (v: boolean) => {
                  // OpenPGP put away first: it goes before OMEMO in libtacky, and a refusal leaves it on.
                  if (pgp && !(await this.#setPgp(chat, false))) return;
                  omemoChats(store).setEnabled(this.acc, chat.jid, v);
              };
        // In an OpenPGP chat OMEMO is offered where the contact has it.
        const omemo = !pgp || omemoChats(store).own(this.acc, chat.jid).peerSupports !== 'no';
        // The secret chats the contact can take, under the choices.
        const starters = chat.groupchat ? [] : padlockStarters(store, this.acc, chat);
        store.ui.menu({
            x: at.x,
            y: at.y,
            items: [
                ...(omemo
                    ? [
                          {
                              label: t('OMEMO'),
                              icon: 'lock' as const,
                              checked: on && !pgp,
                              run: () => {
                                  if (!on || pgp) void set(true);
                              },
                          },
                      ]
                    : []),
                ...this.#megolmItem(chat),
                ...this.#pgpItem(chat),
                {
                    label: t('No encryption'),
                    icon: 'lockOpen',
                    checked: !on && !looking,
                    run: () => {
                        // Also where it is drawn so only by what was last written there: it would be the person's word then.
                        const guess = !chat.groupchat && omemoChats(store).get(this.acc, chat.jid).reason === 'last_clear';
                        if (on || looking || guess) void this.#disableEncryption(chat, () => set(false));
                    },
                },
                ...starters.map((item, i) => (i === 0 ? { ...item, separator: true } : item)),
                ...(looking ? [{ label: t('Encryption information'), icon: 'info' as const, separator: true, run: () => this.#openEncryption() }] : []),
            ],
        });
    }

    /**
     * What the padlock's selector says of Megolm (megolm-0 §5.1), as
     * `matrix state` has it (asked once, behind the padlock): `on` when
     * `can_encrypt`, `no_devices` in a room where some members have a
     * Megolm device and some not (the item is there, greyed, saying so),
     * null for nothing to offer -- a contact without Megolm, a
     * chat that cannot have Megolm (a gateway's, a secret chat, ourselves,
     * a MUX channel, whose mode is fixed when it is made, an anonymous or
     * open room) or Megolm off on this device.
     */
    #megolmOffer(): 'on' | 'no_devices' | null {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || isPm(chat) || isSecret(chat) || isMtproto(chat) || isSelfChat(chat, this.acc) || chat.mux_room) return null;
        if (this.#gateway() || this.#matrix() || this.#roomNever() || this.#sealed()) return null;
        const mx = matrixChats(store);
        if (!mx.enabled || !mx.ownKeys(this.acc)?.device_id) return null;
        const v = mx.peek(this.acc, roomOf(chat.jid));
        if (!v.known) return null;
        if (v.canEncrypt) return 'on';
        // Most contacts have no Megolm: only a room where some members do says why it is not offered.
        const some = chat.groupchat && mx.others(this.acc, roomOf(chat.jid)).some((m) => m.devices.some((d) => !d.gone));
        return v.reason === 'no_devices' && some ? 'no_devices' : null;
    }

    /**
     * A Megolm event came into this chat while its OMEMO is on (matrix
     * <MegolmOffer>): the message is shown and the chat stays OMEMO; the
     * switch is the user's (megolm-0 §5.1). The sender, or null with none.
     */
    #megolmOffered(): { sender: string } | null {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || isPm(chat) || isSecret(chat) || isMtproto(chat) || isSelfChat(chat, this.acc) || chat.mux_room) return null;
        if (this.#gateway() || this.#matrix() || this.#roomNever() || this.#sealed()) return null;
        return matrixChats(store).offer(this.acc, roomOf(chat.jid));
    }

    /** The offer as a card over the feed, in the "not encrypted" card's style: one line, Switch, and a close this device remembers. */
    #megolmOfferCard() {
        const store = this.store;
        const chat = this.chat;
        const o = this.#megolmOffered();
        if (!store || !chat || !o) return nothing;
        const name = chat.groupchat ? (o.sender ? this.#memberName(o.sender) : '') : chat.name || shortJid(chat.jid);
        const text = name ? t('{name} uses Megolm', { name }) : t('A member uses Megolm');
        const busy = matrixChats(store).switching(this.acc, chat.jid);
        return html`<div class="plain-card offer">
            <div class="bar" role="status">
                ${icon('lock', 16)}
                <span class="text" title=${text}>${text}</span>
                <button type="button" class="go" ?disabled=${busy} @click=${() => this.#askMegolm(chat)}>${busy ? t('Turning on…') : t('Switch')}</button>
                <button type="button" class="close" title=${t('Close')} @click=${() => matrixChats(store).closeOffer(this.acc, chat.jid)}>
                    ${icon('close', 16)}<span class="sr-only">${t('Close')}</span>
                </button>
            </div>
        </div>`;
    }

    /** Megolm asked for, once the user says so: a chat once Megolm stays Megolm. */
    #askMegolm(chat: ChatEntry): void {
        const store = this.store;
        if (!store) return;
        void store.ui
            .confirm({
                title: t('Switch to Megolm?'),
                text: t("This can't be undone. Apps without Megolm can't read what you send."),
                confirm: t('Switch'),
            })
            .then((ok) =>
                ok
                    ? matrixChats(store)
                          .setEncrypted(this.acc, chat.jid)
                          .catch((err: unknown) => store.ui.toast(t('Could not encrypt the chat: {reason}', { reason: reason(err) }), 5000))
                    : undefined,
            );
    }

    /** The selector's Megolm item, where it is offered: asked first, since a chat once Megolm stays Megolm. */
    #megolmItem(chat: ChatEntry): MenuItem[] {
        const store = this.store;
        const offer = this.#megolmOffer();
        if (!store || !offer) return [];
        const mx = matrixChats(store);
        if (offer === 'no_devices' || mx.switching(this.acc, chat.jid)) {
            const sub = offer === 'no_devices' ? t('Not every member has Megolm') : t('Turning on…');
            return [{ label: t('Megolm'), icon: 'lock', subtitle: sub, disabled: true, run: () => undefined }];
        }
        return [
            {
                label: t('Megolm'),
                icon: 'lock',
                checked: false,
                run: () => this.#askMegolm(chat),
            },
        ];
    }

    /**
     * The padlock's menu, on a tap where the chat cannot be encrypted (a
     * gateway's chat, a room open to anyone, a contact without OMEMO): one
     * short line, "Not end-to-end encrypted", as plain as the chat's other
     * state words, and the secret chats the contact can take under it
     * (secret-chats.ts `padlockStarters`). The
     * why is the Encryption information window's, which a right click or a
     * long press still opens; the menu offers it only in a room that is no
     * gateway's, where the window says what the room would need. With nothing
     * to start the line stands alone. A chat that can have OMEMO never comes
     * here: its tap is the keys window and its hold the selector. Megolm,
     * where the members have it (#megolmItem), heads the menu.
     */
    #lockMenu(at: { x: number; y: number }) {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || isPm(chat)) return;
        const mx = this.#matrix();
        if (mx) {
            this.#matrixMenu(at, mx.encrypted, mx.trust);
            return;
        }
        // A room OMEMO can never work in (open to anyone, or anonymous): its one line, nothing to choose.
        const never = this.#roomNever();
        if (never) {
            store.ui.menu({ x: at.x, y: at.y, title: never, titleOnly: true, items: [] });
            return;
        }
        const items: MenuItem[] = chat.groupchat ? [] : padlockStarters(store, this.acc, chat);
        // No OMEMO here, but Megolm may be (a contact or a room whose members have it and not OMEMO): offered first.
        const megolm = this.#megolmItem(chat);
        if (megolm.length && items.length) items[0] = { ...items[0]!, separator: true };
        const pgp = this.#pgpItem(chat);
        if (pgp.length && items.length && !megolm.length) items[0] = { ...items[0]!, separator: true };
        items.unshift(...megolm, ...pgp);
        if (chat.groupchat && !this.#gateway()) {
            items.push({ label: t('Encryption information'), icon: 'info', run: () => this.#openEncryption() });
        }
        store.ui.menu({ x: at.x, y: at.y, title: t('Not end-to-end encrypted'), titleOnly: true, items });
    }

    /** Off only once the user has said so, in the app's own confirm. */
    async #disableEncryption(chat: ChatEntry, off: () => void) {
        const store = this.store;
        if (!store) return;
        const name = chat.name || shortJid(chat.jid);
        const ok = await store.ui.confirm({
            title: t('Disable encryption?'),
            text: chat.groupchat
                ? t(
                      'Messages in {name} will be readable by the servers they pass through.',
                      { name },
                  )
                : isSelfChat(chat, this.acc)
                  ? t('Messages to yourself will be readable by the servers they pass through.')
                  : t(
                        'Messages to {name} will be readable by the servers they pass through.',
                        { name },
                    ),
            confirm: t('Disable encryption'),
            danger: true,
            safeFocus: true,
        });
        if (ok) off();
    }

    /** The caret goes to the field when a reply or an edit begins; `quiet` only notes it (a chat opened with one pending). */
    #focusForDraft(quiet = false) {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat) return;
        const d = drafts(store).get(this.acc, chat.jid);
        const now = d.editing ? `e${d.editing}` : d.reply ? `r${d.reply.key}` : '';
        if (now !== this.#composing) {
            this.#composing = now;
            // A reply or an edit begun on the chat's side: the one composer is the chat's again.
            if (now && !quiet && this.#shared()) {
                const th = threads(store);
                if (th.target !== 'chat') {
                    th.setTarget('chat');
                    void this.updateComplete.then(() => this.composer?.focus());
                    return;
                }
            }
            if (now && !quiet) this.composer?.focus();
        }
    }

    #onDragOver = (e: DragEvent) => {
        if (!this.store || !this.chat || !e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        this.toggleAttribute('dragging', true);
    };

    #onDragLeave = (e: DragEvent) => {
        // Only leaving the page counts, not moving between its children.
        if (e.relatedTarget && this.contains(e.relatedTarget as Node)) return;
        this.toggleAttribute('dragging', false);
    };

    /**
     * A drag has the pointer, so no pointer moves over the page while one
     * is on: a move with the outline still up means the drag ended with no
     * leave and no drop here (let go over another window, or cancelled,
     * which the shell on Linux reports no leave for), so the outline goes.
     */
    #onPointerMove = () => {
        if (this.hasAttribute('dragging')) this.toggleAttribute('dragging', false);
    };

    /** A file dropped on a secret chat: said, not sent. */
    #noFilesHere(): void {
        this.store?.ui.toast(t('A secret chat carries text only.'), 4000);
    }

    /** Folders dropped with the files (or alone): said at once, never queued. */
    #noFolders(): void {
        this.store?.ui.toast(t("Folders can't be sent"), 4000);
    }

    #onDrop = (e: DragEvent) => {
        this.toggleAttribute('dragging', false);
        // The composer takes a drop on itself and says so.
        if (e.defaultPrevented || !this.store || !this.chat) return;
        if (!e.dataTransfer?.files?.length) return;
        e.preventDefault();
        // A secret chat takes words alone.
        if (isSecret(this.chat)) return this.#noFilesHere();
        const { files, folders } = droppedFiles(e.dataTransfer);
        if (folders) this.#noFolders();
        if (!files.length) return;
        // Into the thread while the one composer is the thread's.
        if (this.#shared() && threads(this.store).target === 'thread') threads(this.store).attach(files);
        else drafts(this.store).attach(this.acc, this.chat.jid, files);
        this.#afterDrop();
    };

    /** Whether the focus is in the open thread's pane. */
    #threadFocused(): boolean {
        const pane = this.renderRoot.querySelector('aim-thread-pane');
        let n: Node | null = pane ? deepActiveElement() : null;
        while (n) {
            if (n === pane) return true;
            n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null);
        }
        return false;
    }

    /**
     * Files a drop put in the draft: the window brought forward and the
     * caret in the message field, ready for a caption. The shell
     * decides whether the window may come forward (`state/file-drop.ts`).
     */
    #afterDrop(): void {
        raiseForDrop();
        this.focusComposer();
    }

    /**
     * A drop the desktop shell took (Linux, where WebKitGTK gives the page
     * no dropped file's contents; `state/file-drop.ts`): the same outline
     * while files are over the window, and the files read through the
     * shell into the open chat's draft, as `#onDrop` puts a browser's. With
     * no chat open, nothing, as there.
     */
    #onShellDrop = (d: ShellDrop) => {
        const store = this.store;
        const chat = this.chat;
        if (d.stage !== 'drop') {
            this.toggleAttribute('dragging', d.stage === 'enter' && !!store && !!chat);
            return;
        }
        this.toggleAttribute('dragging', false);
        const shell = shellDrops();
        if (!store || !chat || !shell || (!d.paths.length && !d.folders)) return;
        if (isSecret(chat)) return this.#noFilesHere();
        // The shell reads no folder; it counts those it left out (files.rs).
        if (d.folders) this.#noFolders();
        if (!d.paths.length) return;
        // Forward at once, while the drop is fresh, not after a large file's
        // copy; the caret goes in once the files are in.
        raiseForDrop();
        const acc = this.acc;
        const jid = chat.jid;
        // The shell says nothing of where the files fell: into an open
        // thread's tray while the caret is in the thread, else the chat's.
        const intoThread = this.#shared() ? threads(store).target === 'thread' : this.#threadFocused();
        void readDropped(shell, d.paths, d.sizes).then(({ files, failed }) => {
            if (files.length && intoThread && modules.threads && threads(store).pane?.jid === jid) {
                threads(store).attach(files);
            } else if (files.length) {
                drafts(store).attach(acc, jid, files);
                // Still this chat: the field is the one the files went to.
                if (this.store === store && this.chat?.jid === jid) this.focusComposer();
            }
            // A large one the shell holds is let go once it leaves the page unsent.
            const release = shell.release?.bind(shell);
            if (files.length && release) dropHolds(store, release).add(files);
            if (failed.length) store.ui.toast(t('Could not read {name}', { name: failed.join(', ') }), 5000);
        });
    };

    /**
     * A room's people, beside the chat (`state/details.ts` togglePeople):
     * between the padlock and search, the second tap putting them away.
     * Pressed while they are up.
     */
    #peopleButton(chat: ChatEntry) {
        const store = this.store;
        if (!store) return nothing;
        const d = details(store);
        const up = d.visible && d.panel === 'people';
        // Who is here now, beside the icon in its colour, with the members
        // pane up as well as away; up, the button and its count are the
        // accent (the owner, 2026-12-14): the occupants, each person once,
        // the ignored not counted (state/room-headcount.ts `here`), the same
        // number as Room details' pill. In the tooltip too, and a long
        // press's toast on a touch screen.
        const n = roomHeadcount(store).here(this.acc, chat.jid);
        const label = hereTip(n) || t('People');
        return html`<button
            class="tool people ${n ? 'people--count' : ''}"
            title=${label}
            aria-pressed=${up ? 'true' : 'false'}
            @click=${() => d.togglePeople(this.acc, chat.jid)}
            @contextmenu=${(e: MouseEvent) => this.#peopleTip(e, n ? label : '')}
        >
            ${icon('group', 18)}${n ? html`<span class="people-count" aria-hidden="true">${n}</span>` : nothing}<span
                class="sr-only"
                >${label}</span
            >
        </button>`;
    }

    /**
     * The People button's right-click, and the long press a touch WebView
     * sends as one: its tooltip as a toast (a touch screen shows no title),
     * never the webview's own menu.
     */
    #peopleTip(e: MouseEvent, tip: string) {
        e.preventDefault();
        e.stopPropagation();
        if (tip) this.store?.ui.toast(tip, 3000);
    }

    /**
     * A voice channel's chat (mux-voice-0 §12): the channel's call from its
     * chat -- Join voice, or Open call while we are in it. The chat and the
     * call are independent: one is read and written without the other.
     */
    #voiceButton(chat: ChatEntry) {
        const store = this.store;
        if (!store || !chat.groupchat || !chat.mux_room || chat.mux_kind !== 'voice') return nothing;
        const grid = groupCallGrid(store);
        const k = gridKey(this.acc, chat.jid);
        const here = !!grid.call(k);
        const none = !here && muxVoice(store).none;
        const label = here ? t('Open call') : none ? notHere() : t('Join voice');
        return html`<button
            class="tool voice-join ${here ? 'voice-join--here' : ''}"
            title=${label}
            ?disabled=${none}
            @click=${() => (here ? grid.open(k) : void muxVoice(store).join(this.acc, chat.jid, chat.mux_room ?? ''))}
        >
            ${icon('volumeUp', 18)}<span class="sr-only">${label}</span>
        </button>`;
    }

    /**
     * A MUX room's lobby or channel: its room's Members (state/details.ts
     * toggleLobby), in the People button's place, pressed while they are up
     * beside the chat or (a phone) as the sheet. Its channels are the room's
     * page in the chat list (the user, 2026-12-01), no button here.
     */
    #lobbyButton(chat: ChatEntry) {
        const store = this.store;
        if (!store) return nothing;
        const d = details(store);
        const on = d.lobbyShown() || d.lobbySheet();
        // How many of the MUX room's members can be reached now: MUX has no
        // MUC/Sub, so those with a session in it (the owner, 2026-12-06:
        // "if MUX has no subscriptions, active = present"); every member in
        // the tooltip, the line under the name and the Members panel.
        const { total, active } = this.#muxHeadcount(chat);
        const n = active ?? total;
        const members = membersTip(total, active) || t('Members');
        return html`<button
            class="tool people lobby-members ${n ? 'people--count' : ''}"
            title=${members}
            aria-pressed=${on ? 'true' : 'false'}
            @click=${() => d.toggleLobby(this.acc, chat.jid)}
            @contextmenu=${(e: MouseEvent) => this.#peopleTip(e, n ? members : '')}
        >
            ${icon('group', 18)}${n ? html`<span class="people-count" aria-hidden="true">${n}</span>` : nothing}<span class="sr-only">${members}</span>
        </button>`;
    }

    /**
     * A MUX room's headcount for a channel's header: every member where its
     * member list says how many (`mux participants`), else the chat's own
     * (state/room-headcount.ts); those of them online where the whole list
     * is read, else those here in this channel. Active never above total.
     */
    #muxHeadcount(chat: ChatEntry): { total: number | null; active: number | null } {
        const store = this.store!;
        // A gateway's room: its members are not here as sessions of theirs, so none is called active.
        const hosted = chat.mux_room ? mux(store).hostedMembers(this.acc, chat.mux_room) : null;
        if (hosted !== null) return { total: hosted, active: null };
        const about = roomHeadcount(store).about(this.acc, chat.jid);
        const listed = chat.mux_room ? mux(store).members(this.acc, chat.mux_room) : null;
        const whole = !!listed && !listed.after && listed.list.length > 0;
        const total = listed && (listed.count > 0 || whole) ? (listed.count > 0 ? listed.count : listed.list.length) : (about?.count ?? null);
        // A service that marks nobody online or offline says nothing of who is here.
        const told = whole && listed!.list.some((p) => typeof p.online === 'boolean');
        let active = told ? listed!.list.filter((p) => p.online).length : (about?.online ?? null);
        if (active !== null && total !== null && active > total) active = null;
        return { total, active };
    }

    #details(e: Event) {
        const r = (e.currentTarget as Element).getBoundingClientRect();
        this.dispatchEvent(
            new CustomEvent('show-details', {
                detail: { x: r.right - 200, y: r.bottom + 4 },
                bubbles: true,
                composed: true,
            }),
        );
    }

    /**
     * The call button, for a contact only: a room has no one to ring, nor
     * has a private message with one of its occupants, and nor has a
     * contact whose online resources advertise no call features
     * (`callable`) -- a call to them would ring out for a minute and end
     * unanswered, so none is offered. Disabled while a call with this
     * contact is up, since the backend would refuse a second one anyway.
     *
     * One button and a menu, on the desktop as on a phone: Audio call and Video call, the second greyed
     * where the engine cannot do video (`callMenu`).
     *
     * While our own account is not connected the presence table is empty
     * and every contact reads as not callable, so the button would vanish
     * whenever we drop: for a roster
     * contact it is drawn greyed then, its title saying why, whatever
     * `callable` last said, since that cannot be known offline.
     */
    #callButtons() {
        // A build without the calls module has no call to start (MODULES=, build-config.ts).
        if (!modules.calls) return nothing;
        if (!this.chat || this.chat.groupchat || isPm(this.chat) || isMtproto(this.chat) || isSecret(this.chat)) return nothing;
        const offline = notConnectedTitle(this.store?.state.connState[this.acc]);
        const roster = this.chat.source === 'roster' && this.chat.bot !== true && !rowAtGateway(this.chat);
        const reach = offline ? 'no' : this.store ? this.store.reachOf(this.chat, this.acc) : callReach(this.chat, this.acc);
        if (offline ? this.chat.source !== 'roster' : reach === 'no' && !roster) return nothing;
        const busy = this.#busy();
        // They appear offline: drawn dimmer, still pressed -- the call is
        // placed after a confirm that says why (store.startCall).
        const away = reach === 'offline';
        // Nothing can ring them (or our own account is down): inactive, yet
        // focusable (aria-disabled, not disabled) so the reason is read as
        // its description and comes up in a toast on a press.
        const dead = !!offline || reach === 'no';
        const why = offline || (away ? offlineCallTitle(this.chat.name || shortJid(this.chat.jid)) : reach === 'no' ? t('This contact cannot take a call right now.') : '');
        return html`<button
                class="tool call ${away ? 'call--away' : ''}"
                title=${why || t('Call')}
                aria-haspopup=${dead ? nothing : 'menu'}
                aria-disabled=${dead ? 'true' : nothing}
                aria-describedby=${why ? 'call-why' : nothing}
                ?disabled=${busy}
                @click=${(e: MouseEvent) => (dead ? this.store?.ui.toast(why) : this.#callMenu(e.currentTarget as Element))}
            >
                ${icon('call', 18)}<span class="sr-only">${t('Call')}</span></button
            >${why ? html`<span id="call-why" class="sr-only">${why}</span>` : nothing}`;
    }

    #callMenu(button: Element) {
        if (!this.chat || !this.store) return;
        this.store.ui.menu({ ...below(button), ...callMenu(this.videoCalls, (video) => this.#startCall(video)) });
    }

    /** Whether a call with this contact is up, so that offering another would be refused. */
    #busy(): boolean {
        return this.call !== null && !callOver(this.call);
    }

    #startCall(video: boolean) {
        if (!this.chat) return;
        this.dispatchEvent(
            new CustomEvent('start-call', { detail: { jid: this.chat.jid, video }, bubbles: true, composed: true }),
        );
    }
}

/** The presence dot for a person's line, where the line has one (personLine's `dot`). */
function presenceDot(line: PersonLine) {
    return line.dot ? html`<span class="dot dot--${dotTone(line.tone) || 'off'} ${line.stale ? 'dot--stale' : ''}" aria-hidden="true"></span>` : nothing;
}

/**
 * The chat header's call menu: an audio call, and a video call -- with the
 * camera on from the start -- where the engine can do video (the page holds
 * the media). Where it cannot, Video call is there but greyed, and the
 * menu's title says why, so the choice is not a mystery.
 */
export function callMenu(videoCalls: boolean, start: (video: boolean) => void): Pick<MenuSpec, 'items' | 'title' | 'subtitle'> {
    const items: MenuItem[] = [
        { label: t('Audio call'), icon: 'call', run: () => start(false) },
        { label: t('Video call'), icon: 'videoCam', disabled: !videoCalls, run: () => start(true) },
    ];
    return videoCalls ? { items } : { items, title: t('Video call'), subtitle: t('Not available with this app\'s call engine yet.') };
}

/**
 * Whether the page is laid out for a phone (`app-shell.ts` folds to one
 * pane at 720px; the keyboard is the concern here, and 600px is the widest
 * a phone gets): focusing a field there pops the keyboard, so nothing does
 * it uninvited.
 */
export function phoneLayout(): boolean {
    return typeof window !== 'undefined' && window.innerWidth < 600;
}

const NO_NAMES: readonly string[] = [];
const NO_AUTHORS: Record<string, string> = {};

/** The keys that scroll a feed up (Space only with Shift); `#unpinListener`. */
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home', ' ']);

/** How long the reader's place kept over the lock's reload, or the divider still to be placed, may hold back the read point (`#reading`). */
const RESTORE_WAIT_MS = 10_000;

/**
 * More unread than this (two pages) and the chat opens by one jump to its
 * read point instead of reading every page back to it (`#findNewMark`).
 */
const JUMP_TO_MARK_UNREAD = 100;

/** How many places the arrow keeps to go back to (`#returns`). */
const RETURNS_MAX = 20;


/**
 * How long a catch-up covering the open chat may hold back its read point
 * (`#reading`): its rows usually land in a second or two; a walk through a
 * big archive, or a bracket a lost stream left open, does not stop the
 * reader's reading for longer than this.
 */
const CATCHUP_WAIT_MS = 15_000;

/** How long a placement up in the feed is held against the layout settling under it (`#hold`). */
const HOLD_MS = 3_000;


/** The key of the last row whose top is above the viewport's bottom edge; '' for none. */
function bottomRow(el: HTMLElement): string {
    return bottomRowEl(el)?.dataset.key ?? '';
}

/** The last row whose top is above the viewport's bottom edge, found by halving. */
function bottomRowEl(el: HTMLElement): HTMLElement | undefined {
    const bottom = el.scrollTop + el.clientHeight;
    const rows = el.querySelectorAll<HTMLElement>('[data-key]');
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rows[mid]!.offsetTop >= bottom) hi = mid;
        else lo = mid + 1;
    }
    return rows[lo - 1];
}

/** The first row drawn at or after `ts`, else the newest; null for a stamp no row carries. */
function nearestRow(el: HTMLElement, ts: number): HTMLElement | null {
    if (!ts) return null;
    const rows = el.querySelectorAll<HTMLElement>('[data-key][data-ts]');
    for (const row of rows) if (Number(row.dataset.ts) >= ts) return row;
    return rows[rows.length - 1] ?? null;
}

/**
 * The rows by key, kept per rows array: the history's rows are a new array
 * on every change, and a scroll frame or a row's request asks this again
 * and again of the same one.
 */
function rowsByKey(list: readonly Message[]): Map<MsgKey, Message> {
    let m = byKeyMemo.get(list);
    if (!m) {
        m = new Map(list.map((r) => [keyOf(r), r]));
        byKeyMemo.set(list, m);
    }
    return m;
}

const byKeyMemo = new WeakMap<readonly Message[], Map<MsgKey, Message>>();

/** Room refusals no new try changes by itself: banned, members only, no such room, gone. */
const SEND_AS_REFUSED = new Set(['forbidden', 'registration-required', 'item-not-found', 'gone']);

/**
 * Where another account stands in Send as: `in` -- a person's chat, or a room it is in; `join` -- a
 * room it is not in now (it would have to join); `refused` -- a room that turned it away for good.
 */
export function sendAsPlace(row: ChatEntry | undefined, destroyed = false): 'in' | 'join' | 'refused' {
    if (!row?.groupchat) return 'in';
    if (destroyed || (row.room_state === 'error' && SEND_AS_REFUSED.has(row.room_error ?? ''))) return 'refused';
    return row.room_state === 'joined' ? 'in' : 'join';
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-chat-view': AimChatView;
    }
}

/**
 * Our own row's pictures as the page drew them, by the path each file was
 * sent from: every file of the row, not only its first, since an album's
 * row holds them all. Null when the page holds none of them.
 */
function localShotsOf(shots: Record<string, LocalShot>, m: Message): Record<string, LocalShot> | null {
    if (!m.is_outgoing) return null;
    let mine: Record<string, LocalShot> | null = null;
    for (const a of messageAttachments(m)) {
        const shot = a.path ? shots[a.path] : undefined;
        if (shot) (mine ??= {})[a.path] = shot;
    }
    return mine;
}


