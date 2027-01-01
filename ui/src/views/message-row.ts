import { LitElement, css, html, nothing, svg, type TemplateResult } from 'lit';
import { keyOf, type MsgKey } from '../protocol/message-key.js';
import { backEdgeTakes, closeEdgeTakes, innerSidewaysGesture } from './swipe-close.js';
import { releaseField } from './empty-space.js';
import { customElement, property, state } from 'lit/decorators.js';
import type { Attachment, Message, QuickAction, QuickResponse, TextRange, Transfer } from '../protocol/model.js';
import { attachmentMediaKind, hiddenAuthor, isAnimation, isAudio, isCard, isReply, isSpoiler, isTooLarge, isVideo, isVoiceNote, meRest, messageAttachments, messageBody, quoteLeft, quoteParts, retractedWords, spoilerWord, unlistedSender, withoutQuoteBlocks } from '../protocol/model.js';
import { fitWithin, inlineThumb, THUMB_MAX, WIRE_MAX } from '../protocol/thumbs.js';
import './voice-note.js';
import type { AimVoiceNote } from './voice-note.js';
import './video-note.js';
import type { AimVideoNote } from './video-note.js';
import './transfer-ring.js';
import { gifStyles } from './gif-player.js';
import type { LocalShot, PendingUpload } from '../state/uploads.js';
import type { ClearFile } from '../state/clear-files.js';
import { transferFileOf, type DirectTransfer } from '../state/direct-transfers.js';
import { markMedia } from '../state/media-timing.js';
import { unwatchMediaInView, watchMediaInView } from '../state/media-in-view.js';
import { clock, duration, editedWhen, lastReply, lastReplyShort, longStamp, readAt, shortSize, sizeText } from './format.js';
import { nickOf, nickStyle, tintOfNick, unwatchTints, watchTints } from './tint.js';
import { roomSilentLine, sealedOffWords } from '../state/reason.js';
import { t, tn } from '../i18n/index.js';
import { markup, markupStyles, type MentionSpan } from './markup.js';
import { marksIn, styled, styledSpans, styledStyles, type StyledMention } from './styled.js';
import './rows/location-card.js';
import './rows/contact-card.js';
import './rows/poll-card.js';
import './rows/webxdc-card.js';
import { cardEvent } from './rows/card-styles.js';
import { isWebxdc } from '../protocol/webxdc.js';
import { shownPreviews, type ShownPreview } from './rows/link-card.js';
import { mentionGroup, mentionTarget } from '../state/mentions.js';
import { limitFromError, longThreshold, partLimit, splitMessage } from '../state/long-message.js';
import { chosenAction, marksApp, ownOffer, rowActions, rowResponses, shownValue } from '../state/quick-responses.js';
import { linkStyles, type SpanLike } from './linkify.js';
import { touchWords } from './pointer-words.js';
import { cssPerWindowPx } from '../state/scale.js';
import { dropFloats, noteFloat } from './modal-layer.js';
import { sharedStyles } from './shared-styles.js';
import { bubbleStyles } from './bubble-styles.js';
import { clearMark } from './clear-mark.js';
import { icon, KIND_ICON } from './icon.js';
import { dangerWords, handedShield, incomingTrust, keyDanger, META_EYE, META_SHIELD, readEye, sealProfiles, shield, shieldFill, shieldStyles, shieldTitle, shieldTrustWord, unlistedWhy, unlistedWords, type ShieldTrust } from './shield.js';
import { matrixShieldFill, matrixShieldTitle, matrixShieldTrust } from './shield.js';
import { matrixTrustWord } from '../state/matrix.js';
import { sheetRenderer } from './sheets/registry.js';
import type { Store } from '../state/store.js';
import { fingerprintGroups } from './fingerprint.js';
import { omemoVersionLabel } from './omemo-version.js';
import { ephemeralLabel } from '../state/ephemeral.js';
import { ttlLabel, ttlLeft } from '../state/mtproto.js';
import { localUrl, mtprotoFileName, ownLocalUrl } from '../state/attachments.js';
import { type TrustOffer } from './trust-sender.js';
import './avatar.js';
import { modules } from '../build-config.js';
import { holdUntilLift } from './hold-until-lift.js';
import type { PlayFrom } from './media-viewer.js';
import { soundStarted, soundStopped } from '../state/voice-playback.js';
import { readTickLabel, type SeenFace } from './room-views.js';
import { hatPills, hatStyles } from './hats.js';
import type { OccupantHat } from '../protocol/model.js';
import type { MenuScope } from './menus.js';
import { TOUCH_SLOP_PX, heedScrolls, pastSlop, scrolledLately, watchScrolls } from './touch-press.js';

/** The faces a room eye's hover card shows at most, then "+N more". */
export const SEEN_FACES = 5;

/**
 * How long a touch has to rest on a bubble to count as a long press: Android's
 * own long-press timeout is 400-500 ms (ViewConfiguration), and the engine's
 * text selection keeps that of the system.
 */
const LONG_PRESS_MS = 500;
/** How long a failed file's Retry reads "Retrying…" at least, and at most while its fetch has not answered. */
const RETRY_HOLD_MS = 1200;
const RETRY_WAIT_MS = 15_000;

/** How far a finger drags the bubble, either way, before letting go answers it (`replyCommit`). */
export const REPLY_COMMIT_PX = 48;

/** The pull is capped a little past the commit, so the bubble does not follow the finger off the page. */
export const REPLY_PULL_MAX_PX = REPLY_COMMIT_PX + 28;

/**
 * Which way a touch that clearly moved by (dx, dy) swipes the bubble to
 * reply: -1 leftward, 1 rightward, 0 not at all (as much vertical as
 * sideways: the list scrolling).
 */
export function replyWay(dx: number, dy: number): -1 | 0 | 1 {
    if (Math.abs(dx) <= Math.abs(dy)) return 0;
    return dx < 0 ? -1 : 1;
}

/**
 * The row's pull for a reply swipe going `way` with the finger at `dx`,
 * as `--pull` takes it (positive draws the row left, negative right):
 * with the finger, held on the side first chosen (never back through
 * zero to the other), capped at `REPLY_PULL_MAX_PX`.
 */
export function replyPull(dx: number, way: -1 | 1): number {
    const reach = Math.max(0, Math.min(way * dx, REPLY_PULL_MAX_PX));
    return reach === 0 ? 0 : -way * reach;
}

/** Whether letting go at `pull` answers the message, whichever way it went. */
export function replyCommits(pull: number): boolean {
    return Math.abs(pull) >= REPLY_COMMIT_PX;
}

/** Movement beyond this is a gesture, not a press that wobbled (touch-press.ts). */
const SLOP_PX = TOUCH_SLOP_PX;

/**
 * A tap on a picture or a clip whose bytes are not here yet: the fetch is
 * started, and what the tap asked for -- the viewer on the picture, the clip
 * playing -- happens once it is `done`, so one tap is all it takes. One at a
 * time, page-wide (rows are reused as the list changes, so a row's own field
 * would follow the wrong message). Given up when the fetch fails or stops
 * (the row's own error state says why), when another chat is drawn, when
 * the row that holds it leaves the page, and on any tap elsewhere.
 */
interface OpenIntent {
    url: string;
    kind: 'image' | 'video';
    /** The chat the tap was in (the message's `jid`, '' when the row has none). */
    chat: string;
    /** The row tapped: when it leaves the page, so does the intent. */
    owner: AimMessageRow;
    /** The fetch was seen running; its state vanishing after that is a `release`. */
    started: boolean;
}

let intent: OpenIntent | null = null;

/** What a tap is waiting for, if anything, for a test. */
export function pendingOpen(): { url: string; kind: 'image' | 'video' } | null {
    return intent && { url: intent.url, kind: intent.kind };
}

function intend(i: OpenIntent): void {
    intent = i;
    document.addEventListener('pointerdown', tapElsewhere, true);
}

/** An image/gif picture: drawn by gif-player.ts, played as Settings say. */
function isGifPicture(a: Pick<Attachment, 'mime'>): boolean {
    return (a.mime ?? '').toLowerCase().split(';')[0]!.trim() === 'image/gif';
}

function giveUp(): void {
    intent = null;
    document.removeEventListener('pointerdown', tapElsewhere, true);
}

/**
 * The bubble's own clip or sound, as the full screen button over it opens the
 * viewer: stopped, and where it stood handed to the viewer to go on from,
 * the viewer's last moment handed back to it as the viewer closes, so only
 * one of them plays. A clip never started (or played to its end) hands
 * nothing over: the viewer plays it from the start.
 */
function handOver(player: HTMLElement | null): PlayFrom | undefined {
    // A sound's own player (a voice note, a song) is the note's element.
    const note = player?.querySelector<AimVoiceNote>(':scope > aim-voice-note');
    if (note) return note.handOff();
    const circle = player?.querySelector<AimVideoNote>(':scope > aim-video-note');
    if (circle) return circle.handOff();
    const video = player?.querySelector<HTMLVideoElement>(':scope > video.clip');
    if (!video || video.ended || (video.paused && !(video.currentTime > 0))) return undefined;
    const playing = !video.paused;
    video.pause();
    return {
        at: video.currentTime,
        playing,
        back: (at) => {
            if (!video.isConnected || !Number.isFinite(at)) return;
            video.pause();
            video.currentTime = at;
        },
    };
}

/** A tap anywhere but on the same attachment drops the intent. */
function tapElsewhere(e: Event): void {
    const i = intent;
    if (!i) return;
    const here = e.composedPath().some((n) => n instanceof AimMessageRow && n.quotes(i.url));
    if (!here) giveUp();
}

/** What `<aim-message-row>`'s thread footer draws: the count, the newest reply's stamp, who replied. */
export interface ThreadFooter {
    count: number;
    lastTs: number;
    repliers: Array<{ jid: string; name: string }>;
}

/**
 * One message. Bubble layout follows the Qt client's `ChatBubble.qml`: own
 * messages right and in `--bubble-out`, others left and in `--bubble-in`, the
 * stamp and the delivery tick inside the bubble's bottom corner.
 *
 * Every state the backend can report is drawn: an edit, a retraction, a
 * reply, a forward, a failed send, reactions, an attachment, and the OMEMO marker.
 *
 * The row decides nothing. A right-click or a long press asks for the message
 * menu (`message-menu`), a tap on the quote asks for its target
 * (`goto-reply`), a chip asks to toggle that reaction (`react`); the chat view
 * owns what those mean.
 */
/**
 * A direct file's name that nothing authenticates (libtacky's
 * `name_unauthenticated`: it crossed the server in clear in the Jingle
 * offer, while the row is shown as encrypted): marked as the sender's
 * unconfirmed word.
 */
function unconfirmedName(a: Attachment) {
    if (!isUnconfirmed(a)) return nothing;
    return html` <span class="dim small unconfirmed" title=${t("Nothing confirms this name: it is the sender's word.")}>${t('(name unconfirmed)')}</span>`;
}

const isUnconfirmed = (a: Attachment) => a.name_unauthenticated === true || Number(a.name_unauthenticated) === 1;

/**
 * A file's name in its card's one line, cut in the middle where it is too
 * long (issue #322): the end with the extension stays, the stem before it
 * ellipsises (`.stem`, `.ext`). The end is plain ASCII only, so a name in
 * Arabic or Hebrew is never cut in two inside a word. A button of it needs
 * the whole name as its label: read from the two parts it has a space at the cut.
 */
export function fileName(name: string): TemplateResult {
    const m = /^(.*?\S)([\w-]{0,4}\.\w{1,8})$/s.exec(name);
    return html`<span class="stem">${m ? m[1] : name}</span>${m ? html`<span class="ext">${m[2]}</span>` : nothing}`;
}

/**
 * The timer pie (Signal's mark for a disappearing message): a 12px ring
 * with the part of the message's life still left filled, `fraction` 1 for
 * whole (the count not started) down to 0.
 */
export function ttlPie(fraction: number) {
    const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 1));
    const cx = 6;
    const cy = 6;
    const r = 3.6;
    let fill;
    if (f >= 0.999) fill = svg`<circle cx=${cx} cy=${cy} r=${r} fill="currentColor" />`;
    else if (f <= 0.001) fill = nothing;
    else {
        const a = f * 2 * Math.PI;
        const x = (cx + r * Math.sin(a)).toFixed(2);
        const y = (cy - r * Math.cos(a)).toFixed(2);
        fill = svg`<path d="M${cx} ${cy} L${cx} ${cy - r} A${r} ${r} 0 ${f > 0.5 ? 1 : 0} 1 ${x} ${y} Z" fill="currentColor" />`;
    }
    return svg`<svg class="ttl-pie" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" data-left=${f.toFixed(2)}>
        <circle cx=${cx} cy=${cy} r="5.25" fill="none" stroke="currentColor" stroke-width="1.5" />
        ${fill}
    </svg>`;
}

/** Ranges over a body moved `cut` code points back, those before it gone: an action's past its `/me `. */
function past<T extends { begin: number; end: number }>(list: T[], cut: number): T[] {
    if (!cut) return list;
    return list.filter((x) => x.begin >= cut).map((x) => ({ ...x, begin: x.begin - cut, end: x.end - cut }));
}

/**
 * The XEP-0382 spoilers shown this session, by row key: a row drawn again
 * (scrolled away and back, a status or a reaction) stays shown.
 */
const shownSpoilers = new Set<string>();

/** Whether the spoiler row `m` is still veiled here. */
export function spoilerVeiled(m: Message): boolean {
    return isSpoiler(m) && !shownSpoilers.has(keyOf(m));
}

/** How long a file announced before its bytes is said to be on its way. */
const WAITING_MS = 2 * 24 * 60 * 60_000;

/** How far right a row's cards may reach, in CSS pixels, `k` of them a window pixel: the window's edge, or an app's column, whose webview would lie over them (apphost-pane.ts). */
function rightBound(k: number): number {
    return window.innerWidth * k - (parseFloat(document.documentElement.style.getPropertyValue('--app-column')) || 0);
}

/**
 * Whom an `open-occupant` names: a room's occupant by nick and occupant-id,
 * else a JID (a 1:1 peer, a quote's author), or ourselves (`own`).
 */
export interface OpenWho {
    nick: string;
    occupantId: string;
    jid?: string;
    own?: boolean;
}

@customElement('aim-message-row')
export class AimMessageRow extends LitElement {
    static override styles = [
        sharedStyles,
        hatStyles,
        gifStyles,
        markupStyles,
        styledStyles,
        linkStyles,
        shieldStyles,
        css`
            /* A finger's long press on a picture is the message's menu: no
               picture of a bubble is a drag source on a touch screen
               (Android's WebView starts a touch drag of an <img> at the long
               press and cancels the pointer, which stood the press down: the
               owner, 2026-12-21). The bubble's dragstart stops any other. */
            @media (pointer: coarse) {
                .bubble img {
                    -webkit-user-drag: none;
                }
            }

            /* A XEP-0382 spoiler: the bubble's content blurred on a wash, as
               a spans-0 spoiler's words (linkify.ts), the hint over it. */
            .whole-spoiler {
                position: relative;
                min-width: 9em;
                min-height: 2.25em;
            }

            .whole-spoiler:not(.revealed) .spoiler-inner {
                filter: blur(8px);
                -webkit-user-select: none;
                user-select: none;
                pointer-events: none;
            }

            .spoiler-veil {
                position: absolute;
                inset: 0;
                z-index: 1;
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                padding: 4px 10px;
                border: 0;
                border-radius: 8px;
                background: color-mix(in srgb, currentColor 22%, transparent);
                color: inherit;
                font: inherit;
                cursor: pointer;
                text-align: center;
            }

            .spoiler-veil span {
                overflow: hidden;
                text-overflow: ellipsis;
                display: -webkit-box;
                -webkit-line-clamp: 2;
                -webkit-box-orient: vertical;
            }

            .spoiler-veil:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 1px;
            }
        `,
        // The bubble's geometry, colours and time line, shared with a
        // logged call's row (call-log-row.ts).
        bubbleStyles,
        css`
            /* The reply swipe: 1:1 with the finger, animated only on the snap back.
               --pull is signed: positive draws the row left, negative right. */
            :host([swiping]) .row,
            :host([settling]) .row {
                transform: translateX(calc(-1px * var(--pull, 0)));
            }

            :host([settling]) .row {
                transition: transform 160ms cubic-bezier(0.33, 1, 0.68, 1);
            }

            :host([selected]) {
                background: var(--selection);
            }

            /* A jump landed here -- a quote tapped, a pin's or a search hit's
               row, Ctrl+Up's reply target (state/history.ts, highlight): the
               whole row banded in a wash of the accent, the window's width,
               for HIGHLIGHT_MS, then faded out. A band, not the ring the
               bubble wore before (#152): our own bubble is the accent itself,
               so a ring in it was invisible on a run of our own pictures. The
               wash is translucent, so it reads over the window's ground, a
               wallpaper and an album, in Day and Night and with a chat's own
               accent; it comes on at once and leaves on the transition below. */
            :host {
                transition: background-color 400ms ease-out;
            }

            :host([highlighted]) {
                background-color: color-mix(in srgb, var(--accent) 25%, transparent);
                transition: none;
            }

            /* Less motion asked for: the band stands for its moment and goes, no fade. */
            @media (prefers-reduced-motion: reduce) {
                :host {
                    transition: none;
                }
            }

            :host([selecting]) .row {
                cursor: pointer;
            }

            /* While selecting, nothing inside the bubble takes the pointer: a
               player's own controls, a voice note's scrub, a link's hover are
               all the tap that picks the row (#onPick). */
            :host([selecting]) .bubble * {
                pointer-events: none;
            }

            /* While selecting, a circle at the row's end, ticked when the
               message is in (the user, 2026-10-12: "display the checkboxes
               near selected messages like tg"). */
            .pick {
                flex: none;
                align-self: flex-end;
                display: grid;
                place-items: center;
                width: 22px;
                height: 22px;
                margin: 0 0 4px auto;
                border-radius: 50%;
                border: 2px solid color-mix(in srgb, var(--text-dim) 70%, transparent);
                box-sizing: border-box;
                background: color-mix(in srgb, var(--background) 40%, transparent);
            }

            .row--own .pick {
                margin-left: 0;
            }

            .pick.on {
                border-color: var(--accent-fill);
                background: var(--accent-fill);
                color: var(--text-on-accent);
            }

            /* Some of its files picked, not all. */
            .pick.part {
                background: color-mix(in srgb, var(--accent-fill) 55%, var(--background));
            }

            /* While selecting, a message of several files has a tick on
               each (#144 item 3): its box holds the file and the tick, and
               a file left out of a picked message is dimmed. */
            /* The row's own colours for the ticks, which the bubble's
               sender colours would otherwise tint. */
            :host {
                --pick-fill: var(--accent-fill);
                --pick-ink: var(--text-on-accent);
            }
            .file.file--pick {
                display: block;
                position: relative;
                min-width: 0;
            }
            .album[data-n='3'] > .file--pick:first-child {
                grid-column: 1 / -1;
            }
            .file--pick > * {
                transition: opacity 120ms;
            }
            :host([selected]) .file--off > :not(.fpick) {
                opacity: 0.45;
            }
            .fpick {
                position: absolute;
                top: 6px;
                right: 6px;
                z-index: 1;
                display: grid;
                place-items: center;
                width: 22px;
                height: 22px;
                padding: 0;
                border-radius: 50%;
                border: 2px solid #fff;
                box-sizing: border-box;
                background: rgb(0 0 0 / 30%);
                color: var(--pick-ink);
                cursor: pointer;
            }
            :host([selecting]) .bubble .fpick {
                pointer-events: auto;
            }
            .fpick.on {
                border-color: var(--pick-fill);
                background: var(--pick-fill);
            }
            .fpick:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            /* A room-mate's picture is a button, to their card. */
            .gutter .face {
                display: block;
                padding: 0;
                border-radius: 50%;
                cursor: pointer;
            }

            /* The nick in its XEP-0392 colour's hue, tacky's, at the theme's
               own lightness and chroma (theme.css --nick-l, --nick-c), so a
               violet reads on Night's bubble as a yellow does on Day's; the
               colour as given where the engine has no oklch(), the accent
               until it lands. */
            .nick {
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--tint, var(--accent-strong));
                margin-bottom: 2px;
            }

            @supports (color: oklch(50% 0.1 0)) {
                .nick.hued {
                    color: oklch(var(--nick-l) var(--nick-c) var(--tint-h));
                }
            }

            /* The name and the hats after it on one line; the name gives way first. */
            .nick--hats {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
            }

            /* The name as a button: the nick's own look, a pointer, underlined on a hover. */
            .who--open {
                all: unset;
                display: block;
                width: fit-content;
                cursor: pointer;
                max-width: 100%;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .who--open:hover {
                text-decoration: underline;
            }

            .who--open:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 1px;
                border-radius: 2px;
            }

            .nick--hats .who {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .body {
                white-space: pre-wrap;
            }

            /* An action (XEP-0245), "* Ann waves", in italics as Gajim and
               Dino draw it; the name in the sender's weight, and a styled
               body's first line on the name's. */
            .body--me {
                font-style: italic;
            }
            .me-lead {
                font-weight: 600;
            }
            .me-lead + .line {
                display: inline;
            }

            /* The edit time of a row unread again: a link to its history, in the meta line's own size. */
            .meta .edited.link {
                padding: 0;
                font: inherit;
                color: var(--accent-deep);
                background: none;
                border: 0;
                cursor: pointer;
                text-decoration: underline;
            }

            .show-history {
                display: block;
                margin: 2px 0 0;
                padding: 0;
                font: inherit;
                font-size: var(--font-size-small);
                color: var(--accent);
                background: none;
                border: 0;
                cursor: pointer;
                text-decoration: underline;
            }

            .retracted,
            .too-large {
                font-style: italic;
                color: var(--text-dim);
            }

            /*
             * The quoted target, and a forward's origin, above the words: a bar
             * and a line. Block boxes, so the one-line body can ellipsise.
             */
            .quote,
            .forwarded {
                display: block;
                width: 100%;
                min-width: 0;
                border-left: 3px solid var(--accent);
                padding: 0 0 0 8px;
                margin-bottom: 4px;
                text-align: left;
                font-size: var(--font-size-small);
            }

            /* Telegram's header: the accent, no bar, upright. */
            .forwarded {
                border-left: 0;
                padding-left: 0;
                margin-bottom: 2px;
                font-weight: 600;
            }

            .quote .glyph {
                display: inline-flex;
                vertical-align: -2px;
                margin-right: 3px;
            }

            /* A wash of the bubble's own words, which reads on every bubble:
               the menus' hover grey sat as a dark slab on our blue one (the
               user, 2026-10-12). */
            .quote:hover {
                background: color-mix(in srgb, currentColor 12%, transparent);
                border-radius: 0 4px 4px 0;
            }

            .forwarded.linked:hover {
                text-decoration: underline;
                background: none;
            }

            .forwarded.linked {
                cursor: pointer;
                border-top: 0;
                border-right: 0;
                border-bottom: 0;
                background: none;
                font: inherit;
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            /* The quoted sender's name and a forward's header in the accent
               as words (theme.css --accent-strong), not a colour of their
               own: Night's --accent-deep stood 3.3:1 off its bubble and 2.8:1
               off a mention's tint (the user, 2026-11-04: "mentions and
               responses are out of palette"). Our own bubble re-points it to
               its words (bubble-styles.ts). */
            .quote .who {
                display: block;
                width: fit-content;
                max-width: 100%;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                text-align: left;
                color: var(--accent-strong);
                font-weight: 600;
            }

            /* The quote is a box of two buttons: the whole of it jumps, the name opens its author. */
            .quote {
                cursor: pointer;
            }

            .quote .who:hover {
                text-decoration: underline;
            }

            .quote .who:focus-visible,
            .quote .what:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 1px;
                border-radius: 2px;
            }

            .quote .what {
                width: 100%;
                text-align: left;
            }

            .forwarded {
                color: var(--accent-strong);
            }

            .quote .what {
                color: var(--text-dim);
            }

            .quote .what,
            .forwarded {
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* The original author's picture before their name, the line's own height. The initial
               sized to the circle and set on a line of its own height, so it sits in its middle:
               the header's words and line height around it would push it off centre. */
            .forwarded .fwd-face {
                --size: 16px;
                display: inline-flex;
                vertical-align: middle;
                margin: -2px 4px 0 3px;
                /* 9 px with a pixel's lift: measured, the size and the lift that put a capital in the
                   middle of the 16 px circle across and down; at 10 px it sat half a pixel off. */
                font-size: 9px;
                line-height: 1;
                --initial-lift: 1px;
            }

            /* The marks in the meta line: the pin monochrome, in the meta
               line's own colour (the user, 2026-10-05: "We need it to be
               monochrome"); the encryption mark a 14px outline shield, the
               owner's redrawn one (shield.ts; round-notes/omemo-1215), in
               the line's colour or its trust's (below), a button that spells
               itself out, and for a refused key opens the chat's Encryption
               information. */
            .meta .omemo,
            .meta .pinned,
            .meta .silent {
                display: inline-flex;
            }

            /* Pinned for everyone: the same pin, filled, so it reads apart from the own one. */
            .meta .pinned.shared svg {
                fill: currentColor;
            }

            /* A disappearing message's timer: a pie after the time, emptying once it counts (ttlPie). */
            .meta .ttl {
                display: inline-flex;
                align-items: center;
            }
            .meta .ttl svg {
                display: block;
            }

            /* A GIF before it is fetched: the word over its thumbnail. */
            .gif-badge {
                position: absolute;
                left: 8px;
                top: 8px;
                padding: 1px 6px;
                border-radius: 6px;
                background: rgb(0 0 0 / 55%);
                color: #fff;
                font-size: var(--font-size-tiny);
                font-weight: 600;
            }

            /* A moving sticker with no thumbnail: its emoji, large. */
            .emoji-sticker {
                /* Words in place of an emoji (a stranger may send any) stay two lines at most. */
                display: -webkit-box;
                -webkit-box-orient: vertical;
                -webkit-line-clamp: 2;
                overflow: hidden;
                overflow-wrap: anywhere;
                font-size: 96px;
                line-height: 1.1;
                cursor: pointer;
            }

            .meta .omemo {
                background: none;
                border: 0;
                padding: 0;
                font: inherit;
                color: inherit;
                cursor: pointer;
            }

            /* The time, the shield, the eye and its count on one middle,
               the time's figures' (the owner, 2026-12-16): every word in
               the line is trimmed to its figures, cap height to baseline
               (text-box), so the line's centring (align-items: center)
               centres the figures' ink; the marks are drawn with their ink
               centred in their boxes (shield.ts), so centring the box
               centres the ink. No nudge: the line is the figures'. An
               engine without text-box centres the line box, within a pixel. */
            .meta > span,
            .meta > .edited,
            .meta .read-count {
                text-box: trim-both cap alphabetic;
            }

            .meta .omemo svg,
            .meta .read-eye svg {
                display: block;
            }

            /* A bubble not to be trusted at a glance: a key the user
               refused, or words in the clear in an encrypted chat. Red,
               ours or theirs, with the words, the meta line and the marks
               re-pointed to the danger palette's (theme.css; 4.5:1 at the
               least), and the line that says why. */
            /* Someone else's words that name us: a quiet wash of the accent
               (state/accent.ts MENTION_TINT), and on it the accent as words
               re-pointed to its strong shade and the dim words a fifth of the
               way to the words' colour (MENTION_DIM), so a link, the quote, a
               chip and the time read on the wash at 4.5:1 (theme.css), a chip
               without a second wash of its own. */
            .row .bubble.bubble--mention {
                background: color-mix(in srgb, var(--accent) 12%, var(--bubble-in));
                --mention-dim: color-mix(in srgb, var(--text-dim) 80%, var(--text-primary));
            }

            .row .bubble.bubble--mention > * {
                --accent: var(--accent-strong);
                --text-dim: var(--mention-dim);
            }

            .bubble--mention .mention {
                background: none;
            }

            /* A sticker (XEP-0449): its picture on the chat's own ground, no
               bubble round it, the time under it on a veil of that ground. */
            .row .bubble.bubble--sticker {
                background: transparent;
                box-shadow: none;
                padding: 0;
                color: inherit;
                --text-primary: inherit;
                --text-dim: inherit;
                --accent: inherit;
                --accent-deep: inherit;
                --accent-strong: inherit;
                --accent-fill: inherit;
                --text-on-accent: inherit;
            }

            /* Its headers (a reply's quote, a forward's origin, a room
               nick) and the picture stacked on the row's own side, ours
               against our avatar at the right: the bubble is as wide as its
               widest header, and the picture keeps to its edge (the user,
               2026-11-28: a sticker reply stood in the middle of the
               timeline, its quote floating on the wallpaper). */
            .row .bubble.bubble--sticker {
                display: flex;
                flex-direction: column;
                align-items: flex-start;
            }

            .row--own .bubble.bubble--sticker {
                align-items: flex-end;
            }

            /* The picture and its time pill: the pill's corner is the
               picture's, not the bubble's. */
            .sticker-pic {
                position: relative;
                max-width: 100%;
            }

            /* The headers on a chip of the bubble the sticker does not
               have, as Telegram and Conversations head a sticker reply, so
               they read on any wallpaper: theirs the incoming bubble's
               colours, ours the outgoing one's. */
            .bubble--sticker > .quote,
            .bubble--sticker > .forwarded,
            .bubble--sticker > .nick {
                width: auto;
                max-width: 100%;
                box-sizing: border-box;
                padding: 4px 10px 4px 8px;
                border-radius: 4px 10px 10px 4px;
                background: var(--bubble-in);
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
            }

            .bubble--sticker > .forwarded,
            .bubble--sticker > .nick {
                border-radius: 10px;
                margin-bottom: 4px;
            }

            .row--own .bubble--sticker > .quote,
            .row--own .bubble--sticker > .forwarded {
                background: var(--bubble-out);
                color: var(--bubble-out-text);
                --text-primary: var(--bubble-out-text);
                --text-dim: var(--bubble-out-dim);
                --accent: var(--bubble-out-text);
                --accent-strong: var(--bubble-out-text);
            }

            .bubble--sticker > .quote:hover {
                background: color-mix(in srgb, currentColor 12%, var(--bubble-in));
            }

            .row--own .bubble--sticker > .quote:hover {
                background: color-mix(in srgb, currentColor 12%, var(--bubble-out));
            }

            /* Its time and marks on a pill of the accent over the picture's
               bottom right, shown while the pointer is on it (the user,
               2026-10-25, of Telegram's sticker: "its time and status by
               hover - we can use our accent color (blue default) with 90%
               opacity"); a screen with no hover keeps the pill shown. */
            .row .bubble.bubble--sticker {
                position: relative;
            }

            .bubble--sticker .meta {
                position: absolute;
                inset-inline-end: 6px;
                bottom: 6px;
                margin: 0;
                /* The line trimmed to the figures (text-box, above): the same
                   room over and under them, so the pill's middle is theirs
                   (the owner, 2026-12-15: the time stood high in the pill). */
                padding: 1px 7px;
                border-radius: 10px;
                background: color-mix(in srgb, var(--accent-fill) 90%, transparent);
                width: max-content;
                color: var(--text-on-accent);
                --text-dim: var(--text-on-accent);
                --receipt: var(--text-on-accent);
                --shield-cut: var(--accent);
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.12s ease;
            }

            /* Someone else's: at the picture's start, the avatar's side, as
               their time line sits at their bubble's start. */
            .row:not(.row--own) .bubble--sticker .meta {
                inset-inline-end: auto;
                inset-inline-start: 6px;
            }

            .bubble--sticker:hover .meta,
            .bubble--sticker:focus-within .meta {
                opacity: 1;
                pointer-events: auto;
            }

            @media (hover: none) {
                .bubble--sticker .meta {
                    opacity: 1;
                    pointer-events: auto;
                }
            }

            .shot.shot--sticker {
                max-width: 192px;
                max-height: 192px;
                /* A sticker is never cropped. */
                object-fit: contain;
                cursor: pointer;
                border-radius: 0;
                background: transparent;
            }

            /* A sticker not here yet (waiting for a tap, or failed): its
               words keep above the time pill at the tile's foot, which
               covered Try again and the reason (UI audit K219). */
            .sticker-pic > .shot--waiting {
                padding-bottom: 32px;
            }

            .row .bubble.bubble--danger {
                background: var(--bubble-danger);
                color: var(--bubble-danger-text);
                --text-primary: var(--bubble-danger-text);
                --text-dim: color-mix(in srgb, var(--bubble-danger-text) 75%, var(--bubble-danger));
                --accent: var(--bubble-danger-text);
                --accent-deep: var(--bubble-danger-text);
                --accent-strong: var(--bubble-danger-text);
                /* A solid fill (a voice note's play disc) too, as for our own bubble. */
                --accent-fill: var(--bubble-danger-text);
                --text-on-accent: var(--bubble-danger);
                --field: rgb(0 0 0 / 12%);
                --receipt: var(--bubble-danger-text);
                --shield-cut: var(--bubble-danger);
            }

            .row .bubble--danger .meta .shield--refused {
                color: var(--bubble-danger-text);
            }

            .danger-line {
                display: flex;
                align-items: center;
                gap: 5px;
                margin-top: 4px;
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--bubble-danger-text);
            }

            .danger-line svg {
                flex: none;
            }

            /* A red bubble's last line: the warning at its start and the
               time line at its end, the bottom corner on the inline end
               (right, or left in a right-to-left page), not a line of its
               own under the warning on the left (issue #69, comment 601,
               bmt: "also formatting issue"). Too narrow for both, the
               time line wraps and still keeps the end. */
            .foot {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                column-gap: 10px;
                row-gap: 2px;
                margin-top: 4px;
            }

            .foot .danger-line {
                margin-top: 0;
                min-width: 0;
            }

            .foot .meta {
                margin-top: 0;
                margin-inline-start: auto;
            }

            /* What a mark on the shield's fill is cut out in: the bubble. */
            .bubble {
                --shield-cut: var(--bubble-in);
            }

            .row--own .bubble {
                --shield-cut: var(--bubble-out);
            }

            /* Our own bubble re-points the accent to its words; a verified
               shield takes the read ticks' accent-ish colour, made to read
               on it in every palette (theme.css --receipt). 0.9's colours
               (the owner, 2026-12-16): verified the accent (shieldStyles),
               unchecked the meta line's dim, refused red. */
            .row--own .meta .shield--verified {
                color: var(--receipt);
            }

            /* On a sticker's pill, theirs as ours: the pill's words colour,
               its check cut in the accent. In the accent, someone else's
               verified shield was the pill's own colour and its check, cut
               in that colour too, was gone. */
            .bubble--sticker .meta .shield--verified {
                color: var(--text-on-accent);
            }

            /* The ticks: sent one check, delivered and read the pair, all in
               the meta line's dim colour, as the time. One glyph per state,
               so the pair is narrow rather than two checks side by side,
               and the row's height is the same in every state. How far
               the other side has read is the eye's to say (\`.read-eye\`). */
            .tick {
                display: inline-block;
                width: 16px;
                height: 12px;
                vertical-align: -2px;
                fill: currentColor;
                overflow: visible;
            }

            /* Who read it: the eye and its count, in the meta line's group --
               on ours its start, before the shield; on someone else's its
               end, after the shield. 0.9's: the shield's size, fill, edge
               and cut (shield.ts \`readEye\`; the owner, 2026-12-16), in the
               meta line's colour or \`--receipt\` beside a verified shield,
               at half its strength, the count with it.
               In the line's flow: the row's height never changes for it, and
               the bubble widens only where the meta line is already its
               widest part. */
            /* Its colour: Day's dark shade (theme.css --read-eye-share);
               Night, with no share, the meta line's own colour. */
            .meta .read-eye {
                display: inline-flex;
                align-items: center;
                opacity: var(--read-eye-opacity, 0.5);
                --read-eye-shade: color-mix(in srgb, var(--text-dim) var(--read-eye-share), #000);
                color: var(--read-eye-shade, var(--text-dim));
            }

            /* A sticker's pill keeps its own colour on the accent. */
            .bubble--sticker .meta .read-eye {
                color: inherit;
            }

            /* How many read it, right after the eye: the meta line's own small figures, the eye's
               colour and strength. */
            .meta .read-count {
                margin-inline-start: 2px;
                font-variant-numeric: tabular-nums;
            }

            .row--own .bubble:not(.bubble--sticker) .meta .read-eye--verified {
                --read-eye-shade: color-mix(in srgb, var(--receipt) var(--read-eye-share), #000);
                color: var(--read-eye-shade, var(--receipt));
            }

            /* The eye: a control with nothing of a button's
               own look, its hover card and a tap the readers. */
            .meta button.read-eye--seen {
                padding: 0;
                margin: 0;
                border: 0;
                background: none;
                font: inherit;
                cursor: pointer;
                border-radius: 4px;
            }
            .meta button.read-eye--seen:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 1px;
            }

            .seen-pop {
                position: fixed;
                inset: auto;
                margin: 0;
                z-index: 20;
                min-width: 140px;
                padding: 6px 0;
                border-radius: 8px;
                background: var(--surface);
                color: var(--text-primary);
                /* A hairline, not a shadow: a page's rows carry no blur
                   (the paint budget, chat-view.ts). */
                border: 1px solid var(--hairline);
                font-size: var(--font-size-small);
                line-height: 1.4;
                text-align: start;
                white-space: normal;
                pointer-events: none;
            }
            .seen-pop .seen-head,
            .seen-pop .seen-more {
                padding: 2px 12px 4px;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
            }
            .seen-pop .seen-more {
                padding: 4px 12px 2px;
            }
            .seen-pop ul {
                list-style: none;
                margin: 0;
                padding: 0;
            }
            .seen-pop li {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 3px 12px;
                --size: 22px;
            }
            .seen-pop .seen-emoji {
                margin-inline-start: auto;
                padding-inline-start: 8px;
                font-size: 15px;
                line-height: 1;
                white-space: nowrap;
            }
            .seen-pop .seen-name {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .failed {
                color: var(--negative);
            }
            /* Queued for the network: a clock where the tick will be. */
            .queued {
                display: inline-flex;
                vertical-align: -2px;
            }

            /* A send that did not get out: why, and the way to go again,
               under the bubble where the tick alone said nothing. */
            .failed-line {
                display: flex;
                align-items: center;
                justify-content: flex-end;
                gap: 8px;
                margin-top: 4px;
                font-size: var(--font-size-tiny);
                color: var(--negative);
            }
            /* A room send that left out members no key reached (issue 12). */
            .unlisted-line {
                display: flex;
                align-items: flex-start;
                gap: 5px;
                margin-top: 4px;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }
            .unlisted-line svg {
                flex: none;
                margin-top: 2px;
                color: var(--warning);
            }
            .unlisted-line b {
                font-weight: 600;
                color: var(--text-primary);
            }
            .left-out-line {
                margin-top: 4px;
                font-size: var(--font-size-tiny);
                color: var(--warning);
                text-align: end;
                overflow-wrap: anywhere;
            }
            .failed-line.too-long,
            .failed-line.identity {
                flex-wrap: wrap;
            }
            .failed-line.waits,
            .failed-line.waits .why {
                color: var(--text-dim);
            }
            .danger-line .show-keys {
                padding: 0;
                border: 0;
                background: none;
                color: inherit;
                font: inherit;
                text-decoration: underline;
                cursor: pointer;
            }
            /* The bubble's own words: the red of the line is not read on a filled bubble (Night, an accent). */
            .failed-line .why {
                min-width: 0;
                color: var(--text-primary);
                overflow-wrap: anywhere;
            }
            .failed-line .retry-send {
                flex: none;
                padding: 1px 8px;
                border: 0;
                border-radius: var(--radius-control);
                background: var(--negative);
                color: var(--text-on-negative);
                font: inherit;
                font-size: var(--font-size-tiny);
                font-weight: 700;
                white-space: nowrap;
                cursor: pointer;
            }

            /* XEP-0439 actions (a bot's inline keyboard): small buttons
               under the words, wrapping, each as wide as its share of the
               line, as Telegram lays a keyboard out. */
            .quick-actions {
                display: flex;
                flex-wrap: wrap;
                gap: 4px;
                margin-top: 6px;
            }

            .opens-app .app-mark {
                display: inline-flex;
                vertical-align: -2px;
                margin-inline-end: 4px;
                opacity: 0.8;
            }
            .quick-action {
                flex: 1 1 auto;
                min-width: 0;
                max-width: 100%;
                padding: 4px 10px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: color-mix(in srgb, currentColor 8%, transparent);
                color: inherit;
                font: inherit;
                font-size: var(--font-size-small);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                cursor: pointer;
            }

            .quick-action:hover {
                background: color-mix(in srgb, currentColor 16%, transparent);
            }

            /* Our own offer: shown as sent, not pressed by us. */
            .quick-action:disabled {
                cursor: default;
            }

            .own .quick-action:disabled {
                opacity: 0.6;
            }

            .quick-action:disabled:hover {
                background: color-mix(in srgb, currentColor 8%, transparent);
            }

            /* A press waiting for its answer: a small spinner before the label. */
            .quick-action.busy {
                cursor: progress;
            }

            .quick-spin {
                display: inline-block;
                width: 0.8em;
                height: 0.8em;
                margin-inline-end: 6px;
                vertical-align: -0.1em;
                border: 2px solid currentColor;
                border-inline-end-color: transparent;
                border-radius: 50%;
                animation: quick-spin 0.8s linear infinite;
            }

            @keyframes quick-spin {
                to {
                    transform: rotate(360deg);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .quick-spin {
                    animation-duration: 2.4s;
                }
            }

            /* An older message's responses: its keyboard is gone, a later
               message took it away. */
            .quick-action.stale {
                opacity: 0.45;
            }

            /* What a response sends, where its label says something else. */
            .quick-value {
                font-weight: 400;
                opacity: 0.75;
            }

            /* The button we pressed, in place of the buttons: a small chip. */
            .quick-chosen {
                max-width: 100%;
                padding: 2px 10px;
                border-radius: 999px;
                background: color-mix(in srgb, currentColor 8%, transparent);
                font-size: var(--font-size-small);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* Who pressed one of our buttons: one quiet line. */
            .quick-pressed {
                margin-top: 4px;
                font-size: var(--font-size-small);
                opacity: 0.75;
                overflow-wrap: anywhere;
            }

            /* Reactions on the time line, centred with the shield, the time
               and the ticks, all on one line: a small pill at the line's
               far end from the time -- ours at the start (left) with the
               time at the end, someone else's mirrored, the time at the
               start and the pill at the end -- one line that never wraps.
               Two kinds or more fold into one pill, the most given and
               "+N" for the rest, a tap on it the whole list
               (\`.reactions-pop\`). A red bubble keeps its warning beside
               the time, its pill on a line of its own. */
            .bubble {
                position: relative;
            }

            .reaction-foot {
                display: flex;
                flex-wrap: nowrap;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                margin-top: 2px;
                min-width: 0;
            }

            /* The group is a name for a screen reader; its pill is the
               line's own item. */
            .reactions {
                display: flex;
                flex: none;
                align-items: center;
            }

            .reaction-foot .meta {
                margin-top: 0;
                flex: none;
            }

            .reaction-foot--theirs .reactions {
                margin-inline-start: auto;
            }

            .reaction-foot--own .meta {
                margin-inline-start: auto;
            }

            .reaction {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                height: 18px;
                padding: 0 6px;
                border: 0;
                /* The bubble's own corners, not a pill. */
                border-radius: var(--radius-bubble);
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent-strong);
                font: inherit;
                font-size: var(--font-size-tiny);
                line-height: 1;
                white-space: nowrap;
                cursor: pointer;
            }

            .reaction .emoji {
                font-size: 13px;
            }

            /* A number and "+N" read left to right in a right-to-left page too. */
            .reaction .count {
                font-weight: 600;
                font-variant-numeric: tabular-nums;
                direction: ltr;
                unicode-bidi: isolate;
            }

            .state.clear {
                display: inline-flex;
                vertical-align: -2px;
                opacity: 0.7;
            }

            .reaction .faces + .state.clear {
                margin-inline-start: 5px;
            }

            /* A 1:1 chip's givers: small faces in the chip's height, each
               over the one before it, ringed in the bubble's colour. */
            .reaction .faces {
                display: inline-flex;
                align-items: center;
                --size: 16px;
                margin-inline-end: -5px;
            }

            .reactions-pop .reaction .faces {
                --size: 20px;
                margin-inline-end: -6px;
            }

            .reaction .faces aim-avatar {
                border-radius: 50%;
                box-shadow: 0 0 0 1px var(--reaction-ring, var(--bubble-in));
            }

            .row--own .reaction .faces aim-avatar {
                --reaction-ring: var(--bubble-out);
            }

            .reactions-pop .reaction .faces aim-avatar {
                --reaction-ring: var(--surface);
            }

            .reaction .faces aim-avatar + aim-avatar {
                margin-inline-start: -5px;
            }

            .reaction .faces + .count {
                margin-inline-start: 5px;
            }

            .reaction:hover {
                background: color-mix(in srgb, var(--accent) 24%, transparent);
            }

            .reaction:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 1px;
            }

            /* Our own reaction: the accent filled, the count on it. */
            .reaction.reaction--mine {
                background: var(--accent-fill);
                color: var(--text-on-accent);
            }

            .reaction.reaction--mine:hover {
                background: color-mix(in srgb, var(--accent-fill) 88%, var(--text-on-accent));
            }

            .reaction.reaction--mine:focus-visible {
                outline-color: var(--accent-strong);
            }

            /* Our own bubble and a red one re-point the accent to their
               words and what sits on the accent to their ground: the filled
               pill is their words' colour, the count in the bubble's. */
            .row--own .bubble:not(.bubble--sticker) .reaction.reaction--mine,
            .bubble--danger .reaction.reaction--mine {
                background: var(--accent);
            }

            .row--own .bubble:not(.bubble--sticker) .reaction.reaction--mine:hover,
            .bubble--danger .reaction.reaction--mine:hover {
                background: color-mix(in srgb, var(--accent) 88%, var(--text-on-accent));
            }

            /* A sticker has no bubble: its pills stand on the chat's ground
               on a bubble's colour, and the time pill under the picture
               beside them, shown, not over the picture on a hover. */
            .bubble--sticker .reaction:not(.reaction--mine) {
                background: color-mix(in srgb, var(--accent) 14%, var(--bubble-in));
            }

            .bubble--sticker .reaction-foot .meta {
                position: static;
                opacity: 1;
                pointer-events: auto;
            }

            /* The folded pill's whole list: every kind as a pill with its
               count, a tap toggles ours of it, in the top layer. */
            .reactions-pop {
                position: fixed;
                inset: auto;
                margin: 0;
                z-index: 20;
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                padding: 8px;
                border-radius: 8px;
                background: var(--surface);
                color: var(--text-primary);
                border: 1px solid var(--hairline);
                opacity: 1;
            }

            .reactions-pop .reaction {
                height: 26px;
                padding: 0 9px 0 7px;
                gap: 4px;
                font-size: var(--font-size-small);
            }

            .reactions-pop .reaction .emoji {
                font-size: 16px;
            }

            .attachment {
                display: flex;
                gap: 8px;
                align-items: center;
                margin-top: 4px;
                padding: 6px 8px;
                border-radius: var(--radius-control);
                background: var(--field);
                font-size: var(--font-size-small);
                /* The name first: with no room beside it the size and the button go under it. */
                flex-wrap: wrap;
                row-gap: 4px;
            }

            .attachment--unreadable .why {
                flex-basis: 100%;
            }

            .direct-line {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: right;
            }

            .attachment a {
                color: var(--accent);
            }

            .attachment .grow {
                display: flex;
                flex: 1 1 16ch;
                min-width: 0;
                overflow: hidden;
                white-space: nowrap;
            }

            /* The name's start gives way, its end with the extension stays (fileName). */
            .stem {
                flex: 0 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .ext {
                flex: none;
            }

            .attachment .grow .unconfirmed {
                flex: 0 1 auto;
                min-width: 0;
                margin-inline-start: 4px;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* A file here to open: its name is the button that asks Open or Save…. */
            .attachment button.name {
                border: 0;
                padding: 0;
                background: none;
                color: inherit;
                font: inherit;
                text-align: start;
                cursor: pointer;
            }

            .attachment button.name:hover {
                text-decoration: underline;
            }

            /*
             * Sized so the bubble does not jump when the picture arrives: a
             * placeholder of the same width is drawn while it is on its way.
             */
            /* A video clip in a picture's box: the poster under a play glyph
               and the length, then the player in the same box. The width is
               the row's own (clipBox), in pixels: a percentage counts for
               nothing in a bubble that sizes itself to its content, and the
               box shrank to its play glyph, the glyph hanging out of it. */
            .clip {
                position: relative;
                display: grid;
                place-items: center;
                margin-top: 4px;
                width: 320px;
                max-width: 100%;
                min-width: 160px;
                aspect-ratio: 16 / 9;
                border-radius: var(--radius-control);
                overflow: hidden;
                background: #000;
                color: #fff;
                padding: 0;
                border: 0;
                cursor: pointer;
            }
            /* A fetched video or sound, with the viewer's button over its corner. */
            .player {
                position: relative;
                width: fit-content;
                max-width: 100%;
            }
            .player--round {
                width: fit-content;
            }
            .player .expand {
                position: absolute;
                top: 10px;
                right: 6px;
                display: grid;
                place-items: center;
                width: 30px;
                height: 30px;
                border-radius: 50%;
                color: #fff;
                background: rgb(0 0 0 / 55%);
            }
            .player--round .expand {
                top: 4px;
                right: 4px;
            }
            .sound {
                display: flex;
                align-items: center;
                gap: 4px;
            }
            /* 200px where the bubble has them, less where it has not: at a
               phone's width under a large interface scale the bubble is
               narrower than that, and the note's own 200px floor (voice-note.ts)
               pushed the bar and the time out of it, past the window's edge
               at 150 % (the UI audit of 2026-10-27, C2). It gives way down
               to its button and its time; the bar is what shortens. */
            .sound aim-voice-note {
                flex: 0 1 auto;
                width: 200px;
                min-width: auto;
            }
            .sound .expand {
                display: grid;
                place-items: center;
                width: 30px;
                height: 30px;
                border-radius: 50%;
                color: var(--text-dim);
                flex: 0 0 auto;
            }
            .sound .expand:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }
            video.clip {
                display: block;
                object-fit: contain;
                cursor: default;
            }
            .clip .under {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: cover;
                opacity: 0.85;
            }
            .clip .play {
                position: relative;
                display: grid;
                place-items: center;
                width: 52px;
                height: 52px;
                border-radius: 50%;
                background: rgb(0 0 0 / 55%);
                box-shadow: 0 0 0 1.5px rgb(255 255 255 / 70%);
            }
            .clip-name,
            .clip-meta {
                position: absolute;
                left: 8px;
                display: flex;
                gap: 6px;
                max-width: calc(100% - 16px);
                padding: 2px 6px;
                border-radius: var(--radius-control);
                background: rgb(0 0 0 / 55%);
                font-size: var(--font-size-tiny);
                line-height: 1.4;
                white-space: nowrap;
            }
            .clip-name {
                top: 8px;
                display: block;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .clip-meta {
                bottom: 8px;
            }
            .clip progress {
                position: absolute;
                left: 8px;
                right: 8px;
                bottom: 30px;
                width: auto;
            }
            /*
             * A picture's box is the row's own (shotBox), in pixels, from the
             * one size every form of the picture shares: a percentage width
             * counts for nothing when the bubble sizes itself to its content,
             * so with an aspect-ratio alone each form drew at its own natural
             * width -- the 160-pixel wire thumbnail at half the box of the
             * 320-pixel copy that replaced it, and the feed jumped by the
             * difference. The width and max-width here are only the fallback
             * for a picture whose size nobody knows.
             */
            img.shot:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: -2px;
            }

            .shot {
                display: block;
                margin-top: 4px;
                border-radius: var(--radius-control);
                width: min(320px, 100%);
                max-width: min(320px, 100%);
                max-height: 320px;
                /* The box is the picture's own shape (shotBox), so nothing is
                   cut but a strip narrower than SHOT_MIN, a panorama flatter
                   than SHOT_MIN_HEIGHT or one held under the cap: cropped to
                   fill, never letterboxed in a dark frame. The viewer shows
                   it whole. */
                object-fit: cover;
                object-position: center;
                background: var(--field);
                cursor: zoom-in;
            }

            /* A picture drawn in place, in its frame in every state (so the
               <img> is never made again): while it is fetched the progress
               lies over it, so the bar adds nothing to the bubble's height. */
            .shot-frame.shot-frame--fetch > .shot {
                cursor: zoom-in;
            }
            .shot-frame > progress {
                position: absolute;
                left: 8px;
                right: 8px;
                bottom: 8px;
                width: auto;
                margin: 0;
            }

            /* A picture not here yet: its thumbnail blurred at the bubble's
               size, and the download over it. The <img> keeps its box (no
               transform: the bubble's size is measured on it); a second copy
               behind it, scaled past the frame, fills the blur's soft edge
               with the picture's own colours rather than the bubble's. */
            .shot-frame--veiled {
                overflow: hidden;
                isolation: isolate;
                border-radius: var(--radius-control);
            }
            .shot-frame--veiled > .shot {
                object-fit: cover;
                filter: blur(var(--shot-blur, 10px));
            }
            .shot-frame > .halo {
                display: none;
            }
            .shot-frame--veiled > .halo {
                display: block;
                position: absolute;
                inset: 0;
                z-index: -1;
                background-size: cover;
                background-position: center;
                filter: blur(var(--shot-blur, 10px));
                transform: scale(1.2);
                pointer-events: none;
            }
            .fetch-badge {
                position: absolute;
                top: 50%;
                left: 50%;
                transform: translate(-50%, -50%);
                display: inline-flex;
                align-items: center;
                gap: 4px;
                max-width: calc(100% - 16px);
                padding: 4px 10px;
                border: 0;
                border-radius: 999px;
                background: rgb(0 0 0 / 55%);
                color: #fff;
                font: inherit;
                font-size: var(--font-size-small);
                line-height: 1.3;
                white-space: nowrap;
                cursor: pointer;
            }
            span.fetch-badge {
                cursor: default;
                pointer-events: none;
            }

            /*
             * An album (several pictures or clips in one message, as
             * anotherim-desktop sends them): a grid of square cells, two
             * across, an odd first one across the whole row, the caption
             * under it. Each cell crops its picture to fill it, as the
             * messengers draw an album; a tap opens the whole picture.
             */
            .album {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 2px;
                /* In pixels: a percentage counts for nothing in a bubble that
                   sizes itself to its content, which then took the cells'
                   pictures' own widths and stood far wider than the grid. */
                width: 320px;
                max-width: 100%;
                margin-top: 4px;
                border-radius: var(--radius-control);
                overflow: hidden;
            }
            /* A file sent with a picture or a clip (issue #322) stands clear
               of it, in a card of its own, so its Save is not the picture's. */
            .file--mixed > .attachment {
                border: var(--hairline-width) solid color-mix(in srgb, currentColor 28%, transparent);
            }
            .album ~ .file--mixed > :not(.fpick),
            .file--mixed ~ .file--mixed > :not(.fpick) {
                margin-top: 10px;
            }
            /* Each cell in its file's box (#file), which draws nothing. */
            .file {
                display: contents;
            }
            .album[data-n='3'] > :first-child > :not(.fpick) {
                grid-column: 1 / -1;
                aspect-ratio: 2 / 1 !important;
            }
            /* The cell is the square, whatever the picture's own shape (a
               bare <img> carries its shape inline, from shotBox). */
            .album > .file > :not(.fpick) {
                min-width: 0;
                aspect-ratio: 1 / 1 !important;
                margin: 0 !important;
                width: 100% !important;
                height: auto !important;
                max-width: none !important;
                max-height: none !important;
                border-radius: 0 !important;
                overflow: hidden;
                object-fit: cover;
                object-position: center;
            }
            /* A picture or clip inside a frame (one being fetched, a clip's
               player) fills the cell the frame is. */
            .album > .file > * img,
            .album > .file > * video,
            .album > .file > * aim-gif,
            .album > .file > * aim-gif-frame {
                display: block;
                margin: 0 !important;
                width: 100% !important;
                height: 100% !important;
                max-width: none !important;
                max-height: none !important;
                aspect-ratio: auto !important;
                object-fit: cover;
                object-position: center;
                border-radius: 0 !important;
            }

            .shot--waiting {
                width: 220px;
                height: 140px;
                max-width: 100%;
                min-height: 0;
                overflow: hidden;
                background: var(--field);
                border-radius: var(--radius-control);
                margin-top: 4px;
                display: grid;
                place-items: center;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                gap: 4px;
                text-align: center;
                padding: 8px;
            }

            /* A picture announced before its source (#waiting): its
               thumbnail veiled under the words, which sit on a dark pill. */
            .shot--pending {
                position: relative;
                align-content: center;
            }
            .shot--pending .under {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: cover;
                filter: blur(var(--shot-blur, 10px));
                transform: scale(1.08);
                opacity: 0.8;
            }
            .shot--pending .pending-words,
            .shot--pending .dim {
                position: relative;
            }
            .shot--pending:has(.under) .pending-words,
            .shot--pending:has(.under) .dim {
                padding: 1px 6px;
                border-radius: var(--radius-control);
                background: rgb(0 0 0 / 55%);
                color: #fff;
            }

            /* The caption under the media (XEP-0367 captions, libtacky
               1.1.5), as the desktop and Telegram draw it; a mixed album's
               files under its grid. */
            .body--caption {
                margin-top: 4px;
            }
            /* A caption wraps at the media's width rather than widening the
               bubble past it (#77): it adds nothing to the bubble's width and
               fills what the picture (or a header, a quote) made, as Telegram
               draws it; 200px at least, so a tall narrow picture's words stay
               readable. */
            .body--caption {
                width: 0;
                min-width: 100%;
            }
            /* ...and the bubble is wide enough for it, whatever is above
               the caption: a tall picture keeps its own width, at the
               bubble's start, the bubble wider for the words (as the
               Android app has always drawn it). A floor on the caption
               alone counted for nothing in the bubble's width on a desktop
               WebKit, and the words ran out of the bubble. */
            .bubble:has(.body--caption) {
                min-width: min(220px, 100%);
            }

            /*
             * A bubble of one picture or clip, or an album (\`mediaLed\`), is
             * the media's width, as the messengers draw it (the owner, rc4: a
             * phone screenshot stood thin at the start of a bubble a long
             * reply quote had made wide). The sender's name, a forward's
             * header and a reply's quote are cut at that width, as the
             * caption wraps at it; with any of them the bubble is 220px at
             * least, so they stay readable over a tall narrow picture.
             */
            .bubble--media > .nick,
            .bubble--media > .forwarded,
            .bubble--media > .quote {
                width: 0;
                min-width: 100%;
            }
            .bubble--media:has(> .nick, > .forwarded, > .quote) {
                min-width: min(220px, 100%);
            }
            /* Where the bubble is still wider than the picture (that floor,
               a row of reactions), the picture fills its width: centred, its
               height kept, on a blurred and dimmed copy of itself, as
               Telegram fills the sides -- never a thin picture at the start
               of an empty bubble. A clip or a placeholder is centred. */
            .bubble--media .shot-frame {
                width: auto;
                overflow: hidden;
                isolation: isolate;
                border-radius: var(--radius-control);
            }
            .bubble--media .shot-frame > .shot,
            .bubble--media .clip,
            .bubble--media .shot--waiting {
                margin-inline: auto;
            }
            .bubble--media .shot-frame > .halo {
                display: block;
                position: absolute;
                inset: 0;
                z-index: -1;
                background-size: cover;
                background-position: center;
                filter: blur(var(--shot-blur, 10px));
                transform: scale(1.2);
                pointer-events: none;
            }
            .bubble--media .shot-frame:not(.shot-frame--veiled) > .halo {
                filter: blur(16px) brightness(0.7);
            }

            /*
             * Our own picture on its way up: the same box the sent picture
             * is drawn in (the frame adds nothing to it), and the progress
             * over it -- a ring with the cancel in its middle, as the
             * messengers draw it -- rather than a bar and a footer under it.
             */
            .shot-frame {
                position: relative;
                width: fit-content;
                max-width: 100%;
                margin-top: 4px;
            }
            .shot-frame > .shot {
                margin-top: 0;
                cursor: default;
            }
            .shot-frame .veil {
                position: absolute;
                inset: 0;
                display: grid;
                place-items: center;
                border-radius: var(--radius-control);
                background: rgb(0 0 0 / 22%);
                /* Only the ring takes a tap: one beside it opens the picture under. */
                pointer-events: none;
            }
            .shot-frame .veil > * {
                pointer-events: auto;
            }
            .clip--open,
            .attachment--open {
                cursor: pointer;
            }
            /* The ring (transfer-ring.ts) in the middle of a clip's box, over its poster. */
            .clip--moving {
                cursor: default;
            }
            .moving {
                position: relative;
                display: grid;
                place-items: center;
                max-width: calc(100% - 16px);
            }
            .clip.animation .moving {
                position: absolute;
                inset: 0;
                margin: auto;
                width: fit-content;
                height: fit-content;
            }
            /* A picture coming down: the ring over its blurred thumbnail, as over one going up. */
            .veil--fetch {
                position: absolute;
                inset: 0;
                display: grid;
                place-items: center;
                border-radius: var(--radius-control);
                background: rgb(0 0 0 / 22%);
            }
            .shot--moving {
                background: rgb(0 0 0 / 45%);
            }
            /* A file card on its way: the ring at its head, the name over the numbers. */
            .attachment--moving {
                padding: 6px 10px 6px 6px;
                min-width: 200px;
            }
            .attachment--moving aim-transfer-ring {
                flex: 1;
                min-width: 0;
            }
            .moving-name {
                display: flex;
                overflow: hidden;
                white-space: nowrap;
                color: var(--text-primary);
            }
            .upload-failed {
                flex-wrap: wrap;
            }
            .upload-failed .link {
                color: inherit;
            }

            progress {
                width: 100%;
                height: 4px;
                margin-top: 4px;
                display: block;
            }

            /* The row's own actions (Save, Download, Tap to load), small; a
               link in the words keeps the words' size (linkify.ts). */
            button.link,
            span.link {
                color: var(--accent);
                text-decoration: underline;
                font-size: var(--font-size-small);
            }

            /* The footer into the thread this message roots: faces, count, last reply. */
            .thread {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 4px 8px;
                margin-top: 4px;
                padding: 2px 0;
                font-size: var(--font-size-small);
                text-align: left;
            }

            .thread .faces {
                display: inline-flex;
                --size: 20px;
            }

            /* Stacked, each over the one before it, ringed in the bubble's colour. */
            .thread .faces aim-avatar {
                border-radius: 50%;
                box-shadow: 0 0 0 1.5px var(--bubble-in);
            }

            .row--own .thread .faces aim-avatar {
                box-shadow: 0 0 0 1.5px var(--bubble-out);
            }

            .thread .faces aim-avatar + aim-avatar {
                margin-left: -6px;
            }

            /* The count, the dot and the last reply as one run of text: a
               narrow bubble wraps the words, never the dot alone. */
            .thread .info {
                flex: 1 1 auto;
                min-width: 0;
            }

            .thread .replies {
                display: inline-flex;
                vertical-align: bottom;
                align-items: center;
                gap: 4px;
                color: var(--accent);
                font-weight: 600;
            }

            /* The dot between the count and the last reply: the last reply's
               own colour, whatever the bubble (a hairline was a black bar on
               our own blue one). */
            .thread .sep,
            .thread .last {
                color: var(--text-dim);
            }

            .thread .sep {
                font-weight: 700;
                margin-inline: 2px;
            }

            .thread:hover .replies,
            .thread:focus-visible .replies {
                text-decoration: underline;
            }

            /* The footer and the time line on one row: on ours the footer at
               the start, the eye, shield, time and ticks at the end (someone
               else's mirrored, below). The footer
               takes the room the statuses leave it and wraps inside itself
               when that is too little, the statuses staying at the end of
               its last line (their baselines together); only when even the
               footer's narrowest is too wide do they go to a line of their
               own, still at the end. */
            .thread-foot {
                align-items: flex-end;
                align-items: last baseline;
                margin-top: 4px;
            }

            .thread-foot .thread {
                flex: 1 1 8rem;
                margin-top: 0;
            }

            .thread-foot .meta {
                flex: none;
            }

            /* Someone else's root, mirrored: the statuses at the start, the
               avatar's side, and the footer at the end, as their reactions
               sit (the owner, 2026-12-16). */
            .thread-foot--theirs > .meta {
                margin-inline-start: 0;
            }

            .thread-foot--theirs > .thread {
                justify-content: flex-end;
            }

            .thread .replies,
            .thread .faces {
                white-space: nowrap;
            }

            /* The last reply's stamp in few words ("just now", "5 min",
               "22:41"), for a row too narrow for "Last reply just now". */
            .thread .last .short {
                display: none;
            }

            /* Footer and statuses on one row, giving up words before
               anything else (the owner, 2026-12-03, from a phone): the row
               does not wrap, and when it overflows #fitThread steps
               data-fit up -- 1 the short stamp (and the bubble the row's
               width), 2 one face of the repliers, 3 (a bubble under some
               300 px) the row wraps as above. */
            .thread-foot:not([data-fit='3']),
            .thread-foot:not([data-fit='3']) .thread {
                flex-wrap: nowrap;
            }

            .thread-foot:not([data-fit='3']) .thread .info {
                flex: none;
                white-space: nowrap;
            }

            /* Once the row has to give anything up, the bubble may take
               the row's whole width (a phone's 78 % left no room for the
               statuses beside even "↩ 5 replies · just now"). */
            .bubble:has(> .thread-foot[data-fit]) {
                max-width: min(72ch, 100%);
            }

            /* And the spaces a little tighter: a room's bubble beside its
               sender's picture on a 360 px phone, a 12-hour clock. */
            .thread-foot[data-fit] {
                column-gap: 5px;
            }

            .thread-foot[data-fit] .thread,
            .thread-foot[data-fit] > .meta {
                column-gap: 4px;
            }

            .thread-foot[data-fit] .thread .sep {
                margin-inline: 0;
            }

            .thread-foot[data-fit] .last .long {
                display: none;
            }

            .thread-foot[data-fit] .last .short {
                display: inline;
            }

            .thread-foot:is([data-fit='2'], [data-fit='3']) .faces aim-avatar + aim-avatar {
                display: none;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;


    /** True in a groupchat, where the sender's name is worth a line. */
    @property({ type: Boolean }) showNick = false;

    /**
     * A room message whose sender the reader hid (state/hidden-senders.ts):
     * folded as a retracted one is, "Hidden message" under the nick, with
     * nothing of what it says, carries or mentions.
     */
    @property({ type: Boolean }) veiled = false;

    /** The sender's name, as `author get` resolves it; the nick stands in until then. */
    @property({ type: String }) author = '';

    /** The XEP-0317 hats the sender wears in the room, after the name as Fluux has them. */
    @property({ attribute: false }) hats: readonly OccupantHat[] = [];

    /** A reaction of ours waits to go: for what, in words, as `queued`; '' for none. */
    @property({ type: String }) reactionWaits = '';

    /** Our last correction of the message, deletion of it or reaction to it was not sent, and why, in words (state/own-changes.ts); '' for none. */
    @property({ type: String }) refused = '';

    /** The correction's words can be brought back in the composer: not while they are up there, nor in a thread. */
    @property({ type: Boolean }) canEditAgain = false;

    /** Who wrote the quoted target: "You", or their name. */
    @property({ type: String }) replyAuthor = '';

    /**
     * Who wrote a forwarded message, when the page has a better name than
     * the row's `forward_author`; empty to use the row's own.
     */
    @property({ type: String }) forwardAuthor = '';

    /** A reply swipe is under way: the row follows the finger without easing. */
    @property({ type: Boolean, reflect: true }) swiping = false;

    /** The finger let go: the row eases back, and the transform goes once it is home. */
    @property({ type: Boolean, reflect: true }) settling = false;

    /** Ours, not yet with the server, or a correction or retraction of it: what it waits for, in words (the network, its room: state/room-away.ts); '' while it is on its way. */
    @property() queued = '';

    #settle: ReturnType<typeof setTimeout> | undefined;

    /** The account and JID the gutter's picture is looked up by; empty for no gutter. */
    @property({ type: String }) avatarAcc = '';
    @property({ type: String }) avatarJid = '';
    /**
     * In a room, the nick the picture's colour and initial are of when
     * `avatarJid` is not the occupant JID: our own rows, whose picture is
     * the account's. Empty: the nick is `avatarJid`'s resource.
     */
    @property({ type: String }) avatarNick = '';

    /** The chat the row is in (the account is `avatarAcc`): a voice note's played mark goes with it. */
    @property({ type: String }) chatJid = '';

    /** The foot of a run of one sender's messages, which is where the picture goes. */
    @property({ type: Boolean }) showAvatar = false;

    /**
     * Outside a room, the names a reaction chip's faces take their initials
     * from, by reactor JID, ours included (`namesWithSelf`); a JID missing
     * here draws its own.
     */
    @property({ attribute: false }) reactorNames: Readonly<Record<string, string>> = NO_REACTOR_NAMES;

    /** A jump landed here. */
    @property({ type: Boolean, reflect: true }) highlighted = false;

    /** Picked out in selection mode. */
    @property({ type: Boolean, reflect: true }) selected = false;

    /** Selection mode is on: a tap picks rather than acts. */
    @property({ type: Boolean, reflect: true }) selecting = false;

    /**
     * The files ticked of a message picked file by file, by
     * their places in `content.attachments`; null when picked whole or
     * not at all. Each file of a message of several has a tick of its own
     * while selecting.
     */
    @property({ attribute: false }) pickedFiles: readonly number[] | null = null;

    /** The search hit's matched characters, when this row is the hit. */
    @property({ attribute: false }) marks: TextRange[] = [];

    /**
     * Draw the plain body even when the row carries `styled`: the reader's
     * "Render message styling" preference, off. False by default, so a row
     * nobody told anything renders what tacky parsed.
     */
    @property({ type: Boolean }) plain = false;

    /** "Show stickers as pictures", off: a sticker is drawn as the file share it also is. */
    @property({ type: Boolean }) noStickers = false;

    /** "Avatars in forwarded messages", off: the forwarded header names the author without the picture. */
    @property({ type: Boolean }) noForwardFaces = false;

    /** "GIF autoplay" (state/preferences.ts GIF_AUTOPLAY, off by default): off, a GIF waits for a tap. */
    @property({ type: Boolean }) autoplayGifs = false;

    /** Link previews `never` (state/preferences.ts LINK_PREVIEWS): the previews a row carries are not drawn. */
    @property({ type: Boolean }) noLinkPreviews = false;

    /** The message this one answers is a sticker in view: the quote says so rather than its name. */
    @property({ type: Boolean }) replySticker = false;
    /** The row the reply answers, where the page has it: the quote reads a file from it rather than from its URL. */
    @property({ attribute: false }) replyTarget: Message | null = null;

    /**
     * For an incoming OMEMO message, what we make of the key it was sealed
     * with (the chat view looks its `sender_fp` up in the trust list):
     * `verified` (the user trusted this key), `trusted` (blindly),
     * `undecided`, `untrusted` or `compromised`; for our own, the weakest
     * of every device it went to, theirs and our own other ones, in the same
     * words (`verified`, `trusted`, `undecided`; shield.ts `outgoingTrust`);
     * "" when not known, which draws the shield trusted without checking,
     * or undecided when libtacky flags the row `untrusted_sender` (the list
     * not in yet).
     */
    @property({ type: String }) senderTrust = '';
    /** Our own row's devices nobody decided about, by name ("" for none): its shield's line starts with them. */
    @property({ type: String }) weakDevices = '';
    /** The device the row came from, by name (shield.ts `senderDevice`): the start of the shield's title. */
    @property({ type: String }) senderDevice = '';

    /** Pinned by this account (state/pins.ts): a pin in the meta line. */
    @property({ type: Boolean }) pinned = false;
    /**
     * Pinned for both sides of a 1:1 chat ('both') or for everyone in a room
     * ('everyone'; state/shared-pins.ts): a filled pin in the meta line, in
     * place of the own pin's outline; '' for none.
     */
    @property({ type: String }) sharedPinned: '' | 'both' | 'everyone' = '';
    /**
     * Unread again: a correction came long after the message was read, or
     * rewrote it (`Message.unread_again`), or it was so when this visit
     * read it. Lit as a mention is, and its edit time opens its history.
     */
    @property({ type: Boolean }) again = false;

    /**
     * Our room row's readers (room-views.ts), for its read pair's words:
     * "Read by 3 people", "Read" while none is known.
     */
    @property({ type: Number }) readBy = 0;

    /**
     * The eye under any message someone read: how
     * many in a room, author and we left out (state/read-eyes.ts), 1 on a
     * 1:1 row of ours the peer read; 0 draws none. Only the count is a property, so a reader moving redraws the
     * rows whose count changed and no other.
     */
    @property({ type: Number }) seenCount = 0;

    /**
     * Who read it, asked only while the eye's hover card is up (a stable
     * function of the chat view's, never a list per row).
     */
    @property({ attribute: false }) seenBy: ((m: Message) => readonly SeenFace[]) | null = null;

    /** The eye's hover card is up, and where: the eye's box when it opened. */
    @state() private seenAt: DOMRect | null = null;
    /** The reaction pill's hover card is up, and where: the pill's box when it opened. */
    @state() private reactorsAt: DOMRect | null = null;
    /** Unblock pressed on a send the block refused: Retry now can go (`#failedLine`). */
    @state() private unblocked = false;

    /** Where the folded reaction pill stands while its list is open. */
    @state() private reactionsAt: DOMRect | null = null;

    /**
     * The row went in the clear in a chat whose encryption is on (the chat
     * view knows the chat's state): its bubble is red, with "Not encrypted".
     */
    @property({ type: Boolean }) exposed = false;
    /** Our own message, waiting in a room that has not said yet what it is (state/omemo-room.ts `unheardRow`): no shield. */
    @property({ type: Boolean }) unheard = false;
    /** Whether Matrix end-to-end encryption is switched on (`olm_enabled`): a Matrix row's shield is drawn only then. */
    @property({ type: Boolean }) matrixUi = false;

    /** What has happened to each attachment, keyed by the url the row quotes. */
    @property({ attribute: false }) transfers: Record<string, Transfer> = {};

    /**
     * XEP-0201 (THREADS.md §4), with "Threads" on: the thread opened
     * under this message, null when it roots none. Drawn as a footer under
     * the reactions -- the repliers' faces, "3 replies", "Last reply 2 hours
     * ago" -- that opens the thread; the timeline hands it in, a thread
     * pane's rows never carry one.
     */
    @property({ attribute: false }) threadFooter: ThreadFooter | null = null;

    /**
     * A file on its way up, drawn instead of a message.
     *
     * The page does its own uploading, so between the reader choosing a file
     * and the backend storing a row there is nothing in the history to draw --
     * and that gap is the whole upload. This is what fills it, in the same
     * bubble so that the message replacing it does not move anything.
     */
    @property({ attribute: false }) upload: PendingUpload | null = null;

    /**
     * Our own picture as the page drew it while it went up, for a row whose
     * file was sent by path and whose url has not landed (`localShots`):
     * drawn in place of the small thumbnail the message carries, so the
     * picture is the one the page's own row showed, at the same size. By
     * the path each file was sent from: an album's row holds several, and
     * each tile draws its own (one copy for the row drew the first file's
     * picture in every tile).
     */
    @property({ attribute: false }) local: Readonly<Record<string, LocalShot>> | null = null;

    /**
     * This row's direct transfer (JINGLE-FT.md): a file on its way straight
     * to or from the contact's device, as the backend reports it. Null for a
     * row that has none, which is every HTTP share.
     */
    @property({ attribute: false }) direct: DirectTransfer | null = null;

    /** The other device of `direct` by name (state/device-names.ts); its resource when nothing better is known. */
    @property({ type: String }) directDevice = '';

    /**
     * Our own file whose upload failed is no longer where the backend was
     * handed it: no Retry could send it, so the row says so instead.
     */
    @property({ type: Boolean }) fileGone = false;
    /** Our message whose file went up unencrypted into a room encrypted now: whether the file is here to go up again (state/clear-files.ts). */
    @property({ attribute: false }) clearFile: ClearFile = '';
    /** Our message that can only go in the clear (chat-actions.ts `onlyPlain`): its button says that, and asks. */
    @property({ type: Boolean }) onlyPlain = false;

    /** A member's Matrix identity changed and waits for the user (state/matrix.ts): a message that failed for it leads there. */
    @property({ type: Boolean }) identityChanged = false;

    /** This message failed as no device of the Matrix contact is trusted (`noDeviceTrusted`), and none is yet: it leads to their keys. */
    @property({ type: Boolean }) noneVerified = false;

    /** A shared contact's card names someone already in the roster: it offers no Add contact. */
    @property({ type: Boolean }) contactKnown = false;

    /** "Always download from NAME" on a picture that waits for a tap (views/trust-sender.ts); null, none. */
    @property({ attribute: false }) trustOffer: TrustOffer | null = null;

    /** `omemo_left_out`'s members as the chat names them, in its order; its bare JIDs when not given. */
    @property({ attribute: false }) leftOut: readonly string[] = [];
    /** Under our own row with buttons: who pressed which (state/quick-replies.ts `pressedLine`); '' for none. */
    @property({ type: String }) pressed = '';
    /** Under a received row with buttons: the action id we pressed (state/quick-responses.ts `QuickPressed`); '' for none. */
    @property({ type: String }) chosen = '';
    /** The action of ours pressed under this row and not answered yet (state/quick-responses.ts QuickPending): its button's spinner. */
    @property({ type: String }) pendingAction = '';
    /** Its responses are the chat's live ones (state/quick-responses.ts `respondingRow`): pressable; otherwise dimmed and disabled. */
    @property({ type: Boolean }) liveResponses = false;

    #press: ReturnType<typeof setTimeout> | undefined;

    /** A finger is down on the bubble: the engine's contextmenu is not the menu. */
    #touching = false;

    /** Where the finger went down, for the slop. */
    #pressAt = { x: 0, y: 0 };

    /** The scroll watch of the press under way (touch-press.ts). */
    #unwatch: (() => void) | undefined;

    /**
     * When the last touch was found to be scrolling, not pressing (it
     * travelled, the list moved under it, it landed on a moving list, the
     * engine took it): `performance.now()`, 0 for never. The engine's own
     * contextmenu of that touch, however late, is no menu either.
     */
    #scrolledAt = 0;

    /** When a finger last went down on the bubble or left it, `performance.now()`; -Infinity for never. */
    #touchedAt = -Infinity;

    /** The touch that may become a reply swipe: where it started, which way it goes, and how far it has pulled (signed as `--pull`). */
    #swipe: { id: number; x: number; y: number; pull: number; way: -1 | 1; decided: boolean } | null = null;

    constructor() {
        super();
        // On the host and in the capture phase, ahead of everything the row
        // draws: a picture, a file card, a link or a quote has its own click,
        // and in selection mode none of them may act before the pick does.
        this.addEventListener('click', this.#onPick, true);
        this.addEventListener('keydown', this.#onPickKey, true);
    }

    override connectedCallback() {
        super.connectedCallback();
        watchTints(this); // the nick's colour lands after the first paint
        // The list's scrolls are heard before a touch lands on it, so a touch on a coasting list is known as one.
        heedScrolls(this);
        // Moved in the list (taken out and put back): its pictures are watched again.
        if (this.hasUpdated) this.#watchPictures();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const el of this.#watching) unwatchMediaInView(el);
        this.#watching.clear();
        this.seenAt = null;
        this.reactorsAt = null;
        this.#closeReactions();
        this.#cardGone();
        clearTimeout(this.#tick);
        this.#tick = undefined;
        clearTimeout(this.#retryTimer);
        this.#retryTimer = undefined;
        this.#fitWatch?.disconnect();
        this.#fitWatch = null;
        unwatchTints(this);
        if (intent?.owner === this) giveUp();
    }

    /** This row's cards that are up: what they lie over is told as they go. */
    #cards: HTMLElement[] = [];

    #cardGone(): void {
        if (this.#cards.length) dropFloats(this.#cards.splice(0));
    }

    override willUpdate(changed: Map<PropertyKey, unknown>) {
        // Another row drawn here, or this one's send refused again (a second `blocked`
        // after the Unblock): Unblock is offered again.
        const was = changed.get('message') as Message | undefined;
        if (changed.has('message') && (keyOf(was) !== keyOf(this.message) || (was && was.fail_reason !== this.message?.fail_reason))) this.unblocked = false;
    }

    override updated() {
        this.#followIntent();
        this.#fitThread();
        this.#watchPictures();
        // The list goes when the folded pill does -- every kind but one
        // withdrawn, or all of them -- and its listeners with it.
        if (this.#reactionsPill && reactionKinds(this.message?.reactions).length < 2) this.#closeReactions();
        // The reactions' list in the top layer (the Popover API): a row is
        // contained (bubble-styles.ts), which would make it the list's
        // frame and paint the rows after it over the list.
        // The room eye's card in the top layer too, for the same reason.
        const cards = [...this.renderRoot.querySelectorAll<HTMLElement>('.reactions-pop, .seen-pop')];
        for (const pop of cards) {
            if (typeof pop.showPopover !== 'function' || pop.matches(':popover-open')) continue;
            try {
                pop.showPopover();
            } catch {
                /* Not connected any more: nothing to show. */
            }
        }
        // Shown, and so with a size: an app beside the chat hides where one reaches over it, until it goes.
        if (this.#cards.some((c) => !cards.includes(c))) this.#cardGone();
        for (const pop of cards) noteFloat(pop);
        this.#cards = cards;
        // The keyboard into the opened list, once it is shown.
        if (this.#reactionsFocus) {
            const first = this.renderRoot.querySelector<HTMLElement>('.reactions-pop button.reaction');
            if (first) {
                this.#reactionsFocus = false;
                first.focus();
            }
        }
    }

    /** Refits the thread footer's row when the row's width changes (a turned phone, a resized window). */
    #fitWatch: ResizeObserver | null = null;
    #fitWidth = 0;

    /**
     * The thread footer and the statuses on one row: from the whole footer
     * down, the first form whose row does not overflow (`data-fit` in the
     * styles above). Set on the element, not rendered, so finding it costs
     * layouts and no update.
     */
    #fitThread() {
        const foot = this.renderRoot.querySelector<HTMLElement>('.bubble > .thread-foot');
        if (!foot) {
            this.#fitWatch?.disconnect();
            this.#fitWatch = null;
            return;
        }
        if (!this.#fitWatch && typeof ResizeObserver === 'function') {
            this.#fitWatch = new ResizeObserver(([e]) => {
                const w = Math.round(e?.contentRect.width ?? 0);
                if (w === this.#fitWidth) return;
                this.#fitWidth = w;
                requestAnimationFrame(() => this.#fitThread());
            });
            this.#fitWatch.observe(this);
        }
        foot.removeAttribute('data-fit');
        for (let fit = 1; fit <= 3 && foot.scrollWidth > foot.clientWidth + 1; fit++) foot.dataset.fit = String(fit);
    }

    /** The picture boxes this row has watched for coming into view. */
    #watching = new Set<Element>();

    /**
     * Each picture still waiting for its bytes is watched while it waits
     * (`state/media-in-view.ts`), so one on screen is fetched before the
     * ones the reader cannot see; one drawn, or gone, is let go.
     */
    #watchPictures(): void {
        const now = new Set(this.renderRoot.querySelectorAll('[data-media-url]'));
        for (const el of this.#watching) {
            if (!now.has(el) || !el.isConnected) {
                unwatchMediaInView(el);
                this.#watching.delete(el);
            }
        }
        for (const el of now) {
            const url = (el as HTMLElement).dataset.mediaUrl ?? '';
            if (!url) continue;
            this.#watching.add(el);
            watchMediaInView(el, url);
        }
    }

    /** Whether this row carries the attachment at `url` (a direct one's url included). */
    quotes(url: string): boolean {
        return !!this.message && !this.upload && messageAttachments(this.message).some((a) => this.#urlOf(a) === url);
    }

    /**
     * The url an attachment is fetched under: its own, or the one a
     * finished direct transfer named -- a one-file row's alone: an album's
     * transfer is one of its files' at a time, and each file's url lands
     * on its own attachment.
     */
    #urlOf(a: Attachment): string {
        if (a.url || !this.direct?.url || !this.message) return a.url || '';
        return messageAttachments(this.message).length < 2 ? this.direct.url : '';
    }

    /**
     * Carry out a tap that was waiting for its bytes (`OpenIntent`), or give
     * it up. Every row looks at each update: the one quoting the attachment
     * acts on its transfer, and any row of another chat means the reader has
     * gone elsewhere.
     */
    #followIntent() {
        const i = intent;
        const m = this.message;
        if (!i || !m || this.upload) return;
        const chat = m.jid ?? '';
        if (chat && i.chat && chat !== i.chat) {
            giveUp();
            return;
        }
        const a = messageAttachments(m).find((x) => this.#urlOf(x) === i.url);
        if (!a) return;
        const tr = this.transfers[i.url];
        if (tr?.state === 'active') {
            i.started = true;
            return;
        }
        if (tr?.state === 'done') {
            giveUp();
            // A sticker fetched by a tap is drawn, and that is all: its own tap opens its pack.
            if (m.sticker && !this.noStickers && !m.retracted) return;
            if (i.kind === 'image') this.#view({ ...a, url: i.url }, 'image');
            else this.#play(i.url);
            return;
        }
        // Failed, refused or cancelled -- the row says so, and nothing opens --
        // or the state is gone after it ran: the chat was left (`release`).
        if (tr?.state === 'failed' || tr?.state === 'idle' || i.started) giveUp();
    }

    /** A clip that was tapped before it was here, now in its player: it plays. */
    #play(url: string) {
        const at = messageAttachments(this.message!).findIndex((a) => this.#urlOf(a) === url);
        const video = this.shadowRoot?.querySelector<HTMLVideoElement>(`video[data-at="${at}"]`);
        void video?.play?.()?.catch((err: unknown) => {
            // The tap is seconds behind by now, and an engine that wants a
            // gesture for sound (WebKit's default, a phone's WebView, Safari)
            // refuses: the clip plays silent then, its sound one tap away in
            // its controls, rather than standing still.
            if (!(err instanceof DOMException && err.name === 'NotAllowedError') || !video.isConnected) return;
            video.muted = true;
            void video.play()?.catch(() => {});
        });
    }

    /**
     * Fetch an attachment the reader tapped, and remember what the tap was
     * for, so it happens once the bytes are here.
     */
    #fetchFor(a: Attachment, kind: 'image' | 'video', tr: Transfer | undefined) {
        intend({ url: a.url, kind, chat: this.message?.jid ?? '', owner: this, started: tr?.state === 'active' });
        if (tr?.state !== 'active') this.#load(a);
    }

    /**
     * A room-mate's picture or name, tapped: `open-occupant` with whom, for the
     * chat to open their card (`openPerson`) -- by the nick and occupant-id the
     * row has, with or without a real JID or a picture; ours, our own profile.
     */
    #openOccupant = (e: Event) => {
        e.stopPropagation();
        const m = this.message;
        if (!m) return;
        const nick = nickOf(this.avatarJid) || nickOf(m.from_jid ?? '') || m.nick || '';
        this.#fire('open-occupant', { nick, occupantId: m.occupant_id ?? '', jid: m.from_jid ?? '', own: m.is_outgoing } satisfies OpenWho);
    };

    /**
     * A quote's author, tapped: their card as their own row's name opens it,
     * not the jump to the quoted message. The quoted row when the chat holds
     * it says who (its occupant-id, nick and JID); else the JID tacky
     * resolved, a room's `room/nick`; no JID, or ours, is ourselves.
     */
    #openQuoted = (e: Event) => {
        const m = this.message;
        if (this.selecting || !m) return;
        e.stopPropagation();
        const q = this.replyTarget;
        const said = m.reply_author_jid ?? '';
        const jid = q?.from_jid || said;
        const own = q ? q.is_outgoing : !said || said.split('/')[0]!.toLowerCase() === this.avatarAcc.toLowerCase();
        const nick = (q ? nickOf(q.from_jid ?? '') || q.nick : nickOf(said)) || '';
        this.#fire('open-occupant', { nick, occupantId: q?.occupant_id ?? '', jid, own } satisfies OpenWho);
    };

    /**
     * The sender's nick over a room message, in its XEP-0392 colour: the
     * nick's (the resource of `room/nick`), so it matches the avatar beside
     * it and the same nick in any other client. Absent, the accent.
     */
    #nickLine(m: Message, author: string) {
        const style = nickStyle(tintOfNick(nickOf(m.from_jid ?? '') || m.nick || author));
        // The name opens the room-mate's card as their picture does (the user, 2026-12-08: as a quote's author does),
        // a picture or a real JID or not: a semi-anonymous room's sender is found by occupant-id and nick.
        const who = html`<button class="who who--open" title=${author} aria-label=${`${t('Profile')}: ${author}`} @click=${this.#openOccupant}>${author}</button>`;
        if (!this.hats.length) return html`<div class="nick ${style.includes('--tint-h') ? 'hued' : ''}" style=${style || nothing}>${who}</div>`;
        return html`<div class="nick nick--hats ${style.includes('--tint-h') ? 'hued' : ''}" style=${style || nothing}>
            ${who}${hatPills(this.hats)}
        </div>`;
    }

    override render() {
        if (this.upload) return this.#uploading(this.upload);
        const m = this.message;
        // An element in the DOM before its row has been handed over draws
        // nothing rather than throwing: lit renders once on connection, and a
        // row that crashes there takes the whole list's update with it.
        if (!m) return nothing;
        const own = m.is_outgoing;
        const author = this.author || m.nick || '';
        const face = html`<aim-avatar
            nobadge
            .acc=${this.avatarAcc}
            .jid=${this.avatarJid}
            .nick=${this.showNick ? this.avatarNick || nickOf(this.avatarJid) : ''}
            .name=${author}
        ></aim-avatar>`;
        // In a room, someone else's picture opens their card (contact-info.ts).
        const gutter = this.avatarJid
            ? html`<span class="gutter"
                  >${this.showAvatar
                      ? this.showNick && !own
                          ? html`<button class="face" title=${author} aria-label=${author} @click=${this.#openOccupant}>${face}</button>`
                          : face
                      : nothing}</span
              >`
            : nothing;
        if (this.veiled && !m.retracted) return this.#veiledRow(m, author, gutter);
        const danger = this.#danger(m);
        // A sticker's caption is its name: the picture's words, not a body.
        const sticker = !!m.sticker && !this.noStickers && !m.retracted ? messageBody(m) || t('Sticker') : '';
        const reactions = this.#reactions();
        const thread = modules.threads && this.threadFooter && this.threadFooter.count > 0 && !m.retracted ? this.threadFooter : null;
        // A thread's footer and the time line share one row (the owner,
        // 2026-12-03); a red bubble keeps its warning beside the time and a
        // sticker its pill on the picture, the footer on a line above them.
        const threadLine = !!thread && !danger && !sticker;
        // The pill shares the time line, unless the thread's footer has it:
        // then the pill gets a line of its own above that row. A red bubble
        // keeps its warning beside the time and the pill above them.
        const shared = !!reactions && !danger && !threadLine;
        // A sticker's lone time pill sits on its picture, not on the bubble
        // a quote above it can make wider than the picture.
        const pinned = !!sticker && !shared && !danger;
        const media = !sticker && !m.retracted && mediaLed(m);
        return html`<div
            class="row ${own ? 'row--own' : ''}"
            data-testid="message"
            data-direction=${own ? 'out' : 'in'}
            data-status=${own ? deliveryStatus(m) : nothing}
            @dblclick=${this.#onDoubleClick}
        >
            ${own ? nothing : gutter}
            <div
                data-testid="message-bubble"
                part=${own ? 'bubble bubble-out' : 'bubble bubble-in'}
                class="bubble ${danger ? 'bubble--danger' : ''} ${(m.mentions_me && !m.is_outgoing) || this.again ? 'bubble--mention' : ''} ${this.again ? 'bubble--again' : ''} ${sticker ? 'bubble--sticker' : ''} ${media ? 'bubble--media' : ''} ${reactions ? 'has-reactions' : ''}"
                @contextmenu=${this.#onContextMenu}
                @dragstart=${this.#onDragStart}
                @keydown=${this.#onMenuKey}
                @pointerdown=${this.#onPointerDown}
                @pointerup=${this.#onPointerUp}
                @pointercancel=${this.#onPointerCancel}
                @pointermove=${this.#onPointerMove}
            >
                ${this.showNick && !own && author ? this.#nickLine(m, author) : nothing}
                ${(m.forward_author || m.forward_from) && !m.retracted ? this.#forwarded(m) : nothing}
                ${(m.reply_body || m.reply_kind) && !m.retracted ? this.#quote(m) : nothing}
                ${m.retracted
                    ? html`<div class="body retracted">${retractedWords(m)}</div>`
                    : isSpoiler(m)
                      ? this.#spoiler(m, html`${this.#content(m, sticker, pinned)}${sticker ? nothing : this.#linkCards(m)}`)
                      : this.#content(m, sticker, pinned)}
                ${m.retracted && m.has_history === true && sheetRenderer('message-history') ? this.#historyLink(m) : nothing}
                ${m.retracted || sticker || isSpoiler(m) ? nothing : this.#linkCards(m)}
                ${this.#quickActions(m)}
                ${this.#unlistedLine(m)}
                ${reactions && !shared ? html`<div class="reaction-foot reaction-foot--${own ? 'own' : 'theirs'}">${reactions}</div>` : nothing}
                ${thread && !threadLine ? this.#threadFooter(thread) : nothing}
                ${threadLine
                    ? html`<div class="foot thread-foot thread-foot--${own ? 'own' : 'theirs'}">
                          ${own ? this.#threadFooter(thread!) : this.#meta(m, own)}${own ? this.#meta(m, own) : this.#threadFooter(thread!)}
                      </div>`
                    : shared
                    ? html`<div class="reaction-foot reaction-foot--${own ? 'own' : 'theirs'}">
                          ${own ? reactions : this.#meta(m, own)}${own ? this.#meta(m, own) : reactions}
                      </div>`
                    : danger
                      ? html`<div class="foot">
                            <div class="danger-line" role="note">${icon(danger === 'plain' ? 'lockOpen' : 'shieldCross', 14)}${m.unreadable === 'key_changed' ? html`<button type="button" class="show-keys" @click=${this.#showKeys}>${t('Show keys')}</button>` : html`<span>${dangerWords(danger)}</span>`}</div>
                            ${this.#meta(m, own)}
                        </div>`
                      : pinned
                        ? nothing
                        : this.#meta(m, own)}
                ${own ? this.#failedLine(m) : nothing}
                ${this.#refusedLine()}
                ${own ? this.#leftOutLine(m) : nothing}
                ${own && this.direct?.state === 'done' && this.direct.transport !== 'http'
                    ? html`<div class="direct-line" title=${resourceOf(this.direct.peer)}>
                          ${t('Sent directly to {device}', { device: this.directDevice || resourceOf(this.direct.peer) })}
                      </div>`
                    : nothing}
            </div>
            ${own ? gutter : nothing}
            ${this.reactionsAt && reactions ? this.#reactionsList(this.reactionsAt) : nothing}
            ${this.seenAt && this.seenCount > 0 ? this.#seenCard(m, this.seenAt) : nothing}
            ${this.reactorsAt && reactions && !this.reactionsAt ? this.#reactorsCard(this.reactorsAt) : nothing}
            ${this.#pick()}
        </div>`;
    }

    /**
     * A XEP-0382 spoiler: the whole of what the bubble holds (words, files,
     * previews) blurred under its hint until tapped, as a spans-0 spoiler's
     * words are (linkify.ts `.spoiler`); nothing under the veil takes a
     * press or the focus until then.
     */
    #spoiler(m: Message, inner: unknown) {
        const veiled = spoilerVeiled(m);
        return html`<div class="whole-spoiler ${veiled ? '' : 'revealed'}" data-testid="spoiler">
            ${veiled
                ? html`<button type="button" class="spoiler-veil" data-testid="spoiler-veil" title=${touchWords() ? t('Spoiler: tap to show') : t('Spoiler: click to show')} @click=${(e: Event) => this.#showSpoiler(e, m)}>
                      ${icon('eyeOff', 16)}<span>${spoilerWord(m)}</span>
                  </button>`
                : nothing}
            <div class="spoiler-inner" ?inert=${veiled} aria-hidden=${veiled ? 'true' : 'false'}>${inner}</div>
        </div>`;
    }

    #showSpoiler(e: Event, m: Message) {
        e.stopPropagation();
        shownSpoilers.add(keyOf(m));
        this.requestUpdate();
    }

    /**
     * What the bubble holds under its headers: a card (a place, a contact,
     * a poll); the media, a grid for an album and a list for the
     * rest, with the caption under them, as the desktop and Telegram draw a
     * caption (XEP-0367); a sticker's picture alone, in a box that holds
     * its time pill too when `meta` (so the pill sits on the picture,
     * whatever a reply's quote above it does to the bubble); else
     * the words.
     */
    #content(m: Message, sticker: string, meta = false) {
        const card = this.#card(m);
        if (card) return card;
        if (m.content?.type !== 'media') return this.#body(m);
        if (sticker) {
            return html`<div class="sticker-pic">
                ${messageAttachments(m).map((a, i) => this.#attachment(a, i, sticker))}${meta ? this.#meta(m, !!m.is_outgoing) : nothing}
            </div>`;
        }
        const { grid, list } = mediaLayout(m);
        const mixed = list.some(([a]) => !inGrid(a)) && (grid.length > 0 || list.some(([a]) => inGrid(a)));
        return html`${grid.length
                ? html`<div class="album" data-n=${Math.min(grid.length, 4)}>${grid.map(([a, i]) => this.#file(a, i))}</div>`
                : nothing}${list.map(([a, i]) => this.#file(a, i, mixed))}${this.#body(m, true)}`;
    }

    /**
     * One attachment in a box that names it (`data-att`, its index in the
     * row), which draws nothing of its own (display: contents): a
     * right-click, a long press or the menu key on it opens that file's
     * menu, not the message's (`scopeAt`). `mixed`: pictures or clips and
     * other files in one message, each then apart from the next.
     */
    #file(a: Attachment, i: number, mixed = false) {
        const m = this.message;
        if (!this.selecting || !m || messageAttachments(m).length < 2) {
            return html`<div class="file ${mixed ? 'file--mixed' : ''}" data-att=${i}>${this.#attachment(a, i)}</div>`;
        }
        // While selecting, each file of several has its own tick: a tap on
        // it picks that file, a tap elsewhere the message.
        const on = this.selected && (!this.pickedFiles || this.pickedFiles.includes(i));
        const label = a.name ? t('Select {name}', { name: a.name }) : t('Select file');
        return html`<div class="file file--pick ${on ? '' : 'file--off'} ${mixed ? 'file--mixed' : ''}" data-att=${i}>
            ${this.#attachment(a, i)}
            <button
                class="fpick ${on ? 'on' : ''}"
                data-pick=${i}
                role="checkbox"
                aria-checked=${on ? 'true' : 'false'}
                aria-label=${label}
                title=${label}
            >
                ${on ? icon('check', 12) : nothing}
            </button>
        </div>`;
    }

    /**
     * The previews of the links in the words (XEP-0511, views/rows/link-card.ts),
     * as the sender attached them: none on a card row, or while the reader
     * keeps previews off (`noLinkPreviews`).
     */
    #linkCards(m: Message) {
        if (this.noLinkPreviews || !m.link_metadata?.length || isCard(m)) return nothing;
        const body = messageBody(m);
        const list = m.link_metadata;
        // Kept while the words and the sender's list stay the same, so each
        // card keeps the very preview object it was given and a parent's
        // render (a transfer's tick, a receipt) does not redraw it.
        const kept = this.#previews;
        const shown = kept && kept.body === body && kept.list === list ? kept.shown : shownPreviews(body, list);
        this.#previews = { body, list, shown };
        return shown.map((p) => html`<aim-link-card .preview=${p}></aim-link-card>`);
    }

    #previews: { body: string; list: Message['link_metadata']; shown: ShownPreview[] } | null = null;

    /** A card row's card, or null for a row drawn otherwise (its words). */
    #card(m: Message) {
        if (!isCard(m)) return null;
        switch (m.content?.type) {
            case 'location':
                return html`<aim-location-card .message=${m}></aim-location-card>`;
            case 'contact':
                return html`<aim-contact-card .message=${m} .acc=${this.avatarAcc} ?known=${this.contactKnown}></aim-contact-card>`;
            case 'poll':
                return m.content.poll ? html`<aim-poll-card .message=${m} .names=${this.reactorNames}></aim-poll-card>` : null;
            default:
                return null;
        }
    }

    /**
     * The words. A row with `styled` (XEP-0393, parsed by tacky) draws the
     * tree, directives dimmed; without it, or with the reader's preference
     * off, the plain body as sent. A search hit's marks index that body, and
     * are washed over either (issue #261).
     */
    #body(m: Message, caption = false) {
        const whole = messageBody(m);
        if (!whole) return nothing;
        if (isTooLarge(m)) return html`<div class="body too-large" role="note">${whole}</div>`;
        // XEP-0245: an action draws the sender's name where `/me` stood (the
        // nick in a room), then its words, as Gajim and Dino draw it; tacky
        // parsed `styled` from those words, and every range moves past `/me `.
        const rest = meRest(m, whole);
        const text = rest ?? whole;
        const cut = rest === null ? 0 : 4;
        const mentions = past(this.#mentionSpans(m, whole), cut);
        const spans = past(this.#spans(m, whole), cut);
        const lead = rest === null ? nothing : html`<span class="me-lead">* ${this.#meName(m)}</span> `;
        const cls = `${caption ? 'body body--caption' : 'body'}${rest === null ? '' : ' body--me'}`;
        const shifted = this.#shifted(m, whole);
        const marks = cut ? shifted.filter((r) => r.offset >= cut).map((r) => ({ ...r, offset: r.offset - cut })) : shifted;
        if (!this.plain && m.styled?.length) {
            // A reply's quote is its banner's, not its body's (messageBody).
            const blocks = quoteLeft(m) ? withoutQuoteBlocks(m.styled) : m.styled;
            // On one line: the body keeps its white space, so none may lie
            // around what is drawn in it.
            // A code block's Copy goes as a card's does (`card-action`), to the chat's or the thread's copy (issue #256).
            const drawn = styled(blocks, [...this.#styledMentions(text, mentions), ...styledSpans(text, spans)], this.#copyBlock, marks.length ? marksIn(blocks, text, marks) : undefined);
            return html`<div class="${cls} body--styled" @click=${this.#onMention} @keydown=${this.#onMentionKey}>${lead}${drawn}</div>`;
        }
        const drawn = markup(text, marks, mentions, spans);
        return html`<div class=${cls} @click=${this.#onMention} @keydown=${this.#onMentionKey}>${lead}${drawn}</div>`;
    }

    /** Who an action names: the nick in a room, else the sender's name. */
    #meName(m: Message): string {
        if (this.showNick) return nickOf(m.from_jid ?? '') || m.nick || this.author;
        return this.author || m.nick || '';
    }

    /**
     * The row's hidden links and spoilers (https://ns.another.im/spans/0) over the body
     * shown: moved past a reply quote the row no longer shows, as the
     * mentions are; one inside the quote goes.
     */
    #spans(m: Message, shown: string): SpanLike[] {
        const list = m.spans ?? [];
        if (!list.length || m.retracted) return [];
        let cut = 0;
        if (isReply(m)) {
            const c = m.content;
            const stored = (c?.type === 'media' ? c.caption : c?.body) ?? '';
            cut = [...stored].length - [...shown].length;
        }
        return list
            .map((x) => ({ ...x, begin: Number(x.begin) - cut, end: Number(x.end) - cut }))
            .filter((x) => x.begin >= 0 && (x.kind === 'spoiler' || x.kind === 'link'));
    }

    /**
     * The row's mentions as the body shown draws them: moved past a reply
     * quote the row no longer shows, as the search marks are (`#shifted`),
     * with whom each opens. Which chip names us is not said: libtacky's
     * `mentions_me` is the row's, not a mention's, and the row's tint says it.
     */
    #mentionSpans(m: Message, shown: string): MentionSpan[] {
        const list = m.mentions;
        if (!list?.length || m.retracted) return [];
        let cut = 0;
        if (isReply(m)) {
            const c = m.content;
            const stored = (c?.type === 'media' ? c.caption : c?.body) ?? '';
            cut = [...stored].length - [...shown].length;
        }
        return list
            .map((x) => {
                const to = mentionTarget(x);
                const group = mentionGroup(x);
                return {
                    begin: Number(x.begin) - cut,
                    end: Number(x.end) - cut,
                    uri: x.uri,
                    ...(to ? { nick: to.nick, occupantId: to.occupantId } : {}),
                    ...(x.kind === 'everyone' ? { everyone: true } : {}),
                    ...(group ? { group } : {}),
                };
            })
            .filter((x) => x.begin >= 0);
    }

    /** The same mentions for a styled body, found again by their words (`styled.ts`). */
    #styledMentions(shown: string, spans: MentionSpan[]): StyledMention[] {
        if (!spans.length) return [];
        const cps = [...shown];
        return spans.map(({ begin, end, uri, ...rest }) => ({ ...rest, href: uri, text: cps.slice(begin, end).join('') }));
    }

    /** A code block's Copy button: its text to the clipboard, "Copied" said, as a card's Copy is. */
    #copyBlock = (text: string) => {
        if (this.message) cardEvent(this, keyOf(this.message), { action: 'copy', text });
    };

    /** A mention chip tapped: the occupant it names, opened as tapping their picture does; a spoiler tapped shows its words. */
    #onMention = (e: Event) => {
        const veil = e.composedPath().find((n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('spoiler'));
        if (veil && !veil.classList.contains('revealed') && !this.selecting) {
            e.stopPropagation();
            e.preventDefault();
            // Every piece of the one spoiler (a run a style cuts is several).
            for (const el of veil.parentElement?.querySelectorAll('.spoiler') ?? [veil]) el.classList.add('revealed');
            veil.classList.add('revealed');
            return;
        }
        const chip = e.composedPath().find((n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('mention'));
        const nick = chip?.dataset.nick;
        if (!chip || !nick) return;
        e.stopPropagation();
        e.preventDefault();
        this.#fire('open-occupant', { nick, occupantId: chip.dataset.occupant ?? '' });
    };

    #onMentionKey = (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') this.#onMention(e);
    };

    /**
     * The search marks, which count code points into the body as stored, moved
     * past a reply quote the row no longer shows (messageBody); a mark inside
     * the quote goes.
     */
    #shifted(m: Message, shown: string): TextRange[] {
        if (!this.marks.length || !isReply(m)) return this.marks;
        const c = m.content;
        const stored = (c?.type === 'media' ? c.caption : c?.body) ?? '';
        const cut = [...stored].length - [...shown].length;
        if (!cut) return this.marks;
        return this.marks.filter((r) => r.offset >= cut).map((r) => ({ ...r, offset: r.offset - cut }));
    }

    /**
     * The reply's target above the words: who, then what -- a file as the
     * chat list shows it, its glyph and caption or "Photo", never the URL
     * the target was sent as (`quoteParts`).
     */
    #quote(m: Message) {
        // A sticker's quote is its emoji and "Sticker" (quoteParts), the target known to be one or not.
        const q = quoteParts(m.reply_body ?? '', this.replyTarget, this.replySticker ? 'sticker' : m.reply_kind, this.replyAuthor || m.reply_author_jid || '');
        const name = this.replyAuthor || m.reply_author_jid || '';
        // Two buttons in a box, not one in another: the name opens its author's card (`#openQuoted`), the
        // words jump to the message, and so does a tap anywhere else on the quote.
        return html`<div class="quote" title=${t('Go to the message')} @click=${this.#gotoReply}>
            ${name
                ? html`<button class="who" title=${name} aria-label=${`${t('Profile')}: ${name}`} @click=${this.#openQuoted}>${name}</button>`
                : nothing}
            <button class="what" title=${t('Go to the message')} @click=${this.#gotoReply}>${q.kind ? html`<span class="glyph">${icon(KIND_ICON[q.kind], 14)}</span>` : nothing}${q.words}</button>
        </div>`;
    }

    /**
     * "Forwarded from NAME, DATE", one line in the accent, no bar, as the
     * iOS client heads a forward. The date is the original's (`forward_date`,
     * in seconds), said as a room's readers' list says a time: the time
     * today, "Yesterday" and the time, else the day and month (with the
     * year when not this one) and the time. The name is the page's
     * (`forwardedFrom`: the person's name, "You", a room's nick), else
     * tacky's, else the bare JID.
     */
    #forwarded(m: Message) {
        const when = m.forward_date ? readAt(m.forward_date * 1_000_000) : '';
        // An author who is not told: a sentence of its own, no name in it to decline, and no face.
        const hidden = hiddenAuthor(m);
        const who = this.forwardAuthor || m.forward_author || m.forward_from || '';
        const named = () => (when ? t('Forwarded from {who}, {when}', { who, when }) : t('Forwarded from {who}', { who }));
        const line = !hidden ? named() : when ? t('Forwarded from a hidden author, {when}', { when }) : t('Forwarded from a hidden author');
        // The author's picture just before their name: the sentence is cut where the name goes, so each
        // language keeps its own words and order around it. Their picture, else the initial in a circle.
        const mark = '\u0000';
        const [before = '', after = ''] = (when ? t('Forwarded from {who}, {when}', { who: mark, when }) : t('Forwarded from {who}', { who: mark })).split(mark);
        // Hidden from a screen reader, which reads the name next to it; a room occupant (`room/nick`)
        // in the colour of their nick, as the room draws them.
        const from = m.forward_from ?? '';
        const face = this.noForwardFaces
            ? nothing
            : html`<aim-avatar class="fwd-face" nobadge aria-hidden="true" .acc=${this.avatarAcc} .jid=${from} .nick=${nickOf(from)} .name=${who}></aim-avatar>`;
        const words = hidden ? line : html`${before}${face}${who}${after}`;
        // Our own forward can go back to its original, as Dino's header does.
        if (m.forward_chat && m.forward_timestamp) {
            return html`<button class="forwarded linked" title=${`${line}\n${t('Go to the original message')}`} @click=${this.#gotoForwarded}>
                ${words}
            </button>`;
        }
        return html`<div class="forwarded" title=${line}>${words}</div>`;
    }

    // -- the gestures ----------------------------------------------------

    /**
     * A finger resting on a picture (or a clip's poster) in the bubble: the
     * engine starts a touch drag of it at its long press (Chromium's
     * TouchDragAndContextMenu, Android's WebView) and cancels the pointer
     * when the drag begins, which stood the long press down and swallowed
     * the engine's contextmenu after it: a bubble of one picture opened no
     * menu (the owner, 2026-12-21). A finger drags nothing out of a bubble;
     * the long press is the menu. A mouse still drags a picture out.
     */
    #onDragStart = (e: DragEvent) => {
        if (this.#touching) e.preventDefault();
    };

    #onContextMenu(e: MouseEvent) {
        e.preventDefault();
        // The engine's own long-press menu event (Android's WebView sends
        // one): the long press below is the finger's, and it decides. Right
        // after it the engine raises the keyboard if the field with the
        // caret holds text, so the field lets go of it now: the menu coming
        // would take it anyway, and the keyboard would rise under it.
        // The engine sends it only for a finger that rested (it drops its
        // long press when it starts a pan), so the scroll watch stops here:
        // the keyboard going moves the feed under that finger (RVL-1). The
        // slop still stands it down.
        if (this.#touching) {
            if (!this.#scrolledAt) {
                releaseField(document);
                this.#unwatch?.();
                this.#unwatch = undefined;
            }
            return;
        }
        // That of a touch that scrolled (the engine's long press can come
        // after the lift, or after its own pointercancel), or one on a list
        // still moving: swallowed. A mouse's right button (or an engine's
        // event that does not say which, WebKitGTK, with no touch lately) is
        // a right click as ever.
        const kind = (e as PointerEvent).pointerType;
        const now = performance.now();
        const touch = kind === 'touch' || (kind !== 'mouse' && now - this.#touchedAt < 1000);
        if (touch && ((this.#scrolledAt && now - this.#scrolledAt < 1000) || scrolledLately(this))) return;
        // The menu key (or Shift+F10) on a focused file says no point:
        // the menu goes by the element focused.
        const keyed = e.clientX === 0 && e.clientY === 0 && e.target instanceof Element;
        const r = keyed ? (e.composedPath()[0] as Element).getBoundingClientRect() : null;
        this.#menu(r ? r.left : e.clientX, r ? r.bottom : e.clientY, false, linkAt(e), scopeAt(e));
    }

    /**
     * The menu key and Shift+F10 on something focused in the bubble (a
     * file's picture or name, a link): its menu under it, the file's when
     * it is in one, whether or not the engine follows the key
     * with a contextmenu of its own (that one is then taken as the same).
     */
    #onMenuKey = (e: KeyboardEvent) => {
        if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
        const el = e.composedPath()[0];
        if (!(el instanceof Element) || this.selecting) return;
        e.preventDefault();
        e.stopPropagation();
        const r = el.getBoundingClientRect();
        this.#menu(r.left, r.bottom, false, linkAt(e), scopeAt(e));
    };

    /**
     * A touch that rests is a long press. It is offered first as
     * `message-press`, cancelable: the chat view's sweep (drag-select.ts)
     * takes it and opens the message's menu there. Nobody taking it (the
     * thread pane, a lone row, where there is no selection), the row asks
     * for the menu itself (`message-menu`). A touch that
     * travels sideways, left or right, is the reply swipe (`ChatBubble.qml`'s
     * DragHandler; the user, 2026-11-28: "allow the right swipe too").
     * Not from a slider, a player's controls or a sideways scroller inside
     * the bubble, nor from the screen's edge bands at phone width (the
     * right one is the close swipe's, the left one the system's back).
     * Touch only for both: a mouse has the right button for the menu, and
     * its drag belongs to the body's text selection or the chat view's sweep.
     */
    #onPointerDown(e: PointerEvent) {
        if (e.pointerType !== 'touch') return;
        const { clientX: x, clientY: y, pointerId } = e;
        const link = linkAt(e);
        const scope = scopeAt(e);
        this.#touching = true;
        this.#cancelPress();
        this.#pressAt = { x, y };
        this.#scrolledAt = 0;
        this.#touchedAt = performance.now();
        // Landing on a list still coasting from a flick stops it: that touch is
        // the next flick's, not a press, however long it then rests (the
        // tester's video: about 0.65 s).
        if (scrolledLately(this)) this.#scrolledAt = performance.now();
        else this.#armPress(x, y, pointerId, link, scope, e.currentTarget instanceof Element ? e.currentTarget : null);
        // At phone width the right edge's band is the close swipe's (swipe-close.ts) and
        // the left one the system's back gesture: no reply starts in either.
        if (
            this.message &&
            !this.message.retracted &&
            !this.selecting &&
            !closeEdgeTakes(x) &&
            !backEdgeTakes(x) &&
            !innerSidewaysGesture(e.composedPath(), e.currentTarget ?? this)
        ) {
            this.#swipe = { id: e.pointerId, x, y, pull: 0, way: -1, decided: false };
        }
    }

    /**
     * The long press's timer, and its watch: the list scrolling under the
     * finger stands it down (touch-press.ts).
     *
     * The menu opens at the point of the bubble the finger went down on,
     * where the bubble is now: with the keyboard up, the engine's own long
     * press lets go of the field (`#onContextMenu`), the keyboard goes, the
     * WebView grows and the feed, kept at its newest, carries the bubble
     * down before the timer runs out (the owner, 2026-12-21). The chat view
     * then keeps the menu with the bubble while the page settles.
     */
    #armPress(x: number, y: number, pointerId: number, link: string | undefined, scope: MenuScope, bubble: Element | null) {
        this.#unwatch = watchScrolls(this, () => this.#scrolled());
        const from = bubble?.getBoundingClientRect();
        this.#press = setTimeout(() => {
            this.#press = undefined;
            this.#unwatch?.();
            this.#unwatch = undefined;
            // A long press is not the start of a swipe.
            this.#swipe = null;
            if (!this.message) return;
            if (from && bubble?.isConnected) {
                const now = bubble.getBoundingClientRect();
                x += now.left - from.left;
                y += now.top - from.top;
            }
            const press = new CustomEvent('message-press', {
                detail: { key: keyOf(this.message), x, y, pointerId, ...(link ? { link } : {}), ...scope },
                bubbles: true,
                composed: true,
                cancelable: true,
            });
            if (this.dispatchEvent(press)) this.#menu(x, y, true, link, scope);
            holdUntilLift();
        }, LONG_PRESS_MS);
    }

    #onPointerMove(e: PointerEvent) {
        const sw = this.#swipe;
        if (sw && e.pointerId === sw.id) {
            const dx = e.clientX - sw.x;
            const dy = e.clientY - sw.y;
            if (!sw.decided && Math.hypot(dx, dy) > SLOP_PX) {
                // Settled once, on the first clear movement: sideways, either
                // way, is the swipe and keeps that way; anything else is the
                // list scrolling and this stands down.
                sw.decided = true;
                const way = replyWay(dx, dy);
                if (way === 0) {
                    this.#swipe = null;
                    // Scrolling, even where the list cannot move (RVL-10).
                    this.#scrolled();
                } else {
                    sw.way = way;
                    this.swiping = true;
                    (e.currentTarget as Element | null)?.setPointerCapture?.(sw.id);
                    this.#cancelPress();
                }
            }
            if (this.#swipe?.decided) {
                sw.pull = replyPull(dx, sw.way);
                // Only the offset moves with the finger: written straight to
                // the row, not a render of the whole bubble per pointermove.
                this.#pullTo(sw.pull);
                return;
            }
        }
        // A finger that travels is scrolling, not pressing.
        if (this.#press && pastSlop(this.#pressAt.x, this.#pressAt.y, e.clientX, e.clientY)) this.#scrolled();
    }

    /**
     * The fast reply on a desktop: a double click on the row answers the
     * message, on the bubble's edges or the empty width beside it, as
     * Telegram Desktop has it (the user, 2026-12-18), and the caret goes to
     * the field (`caret`). Not on the words themselves, where a double
     * click picks a word as ever (the blank beside a short line is not
     * words, onWords), nor on anything with a click of its own
     * (fastReplyRefused). The mouse's only: a finger has the reply swipe.
     * The word the engine picked off the nick or the time goes.
     */
    #onDoubleClick = (e: MouseEvent) => {
        const m = this.message;
        if (!m || m.retracted || this.selecting || e.button !== 0) return;
        const caps = (e as MouseEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities;
        if (caps?.firesTouchEvents || performance.now() - this.#touchedAt < 1000) return;
        if (fastReplyRefused(e.composedPath(), this, (body) => onWords(wordBoxes(body), e.clientX, e.clientY))) return;
        // Chromium keeps a shadow tree's picked words on its root, WebKit on the document.
        const root = this.renderRoot as ShadowRoot & { getSelection?(): Selection | null };
        (root.getSelection?.() ?? document.getSelection())?.removeAllRanges();
        this.#fire('swipe-reply', { key: keyOf(m), caret: true });
    };

    /** Letting go past the commit answers the message; short of it, the row snaps back. */
    #onPointerUp = (e: PointerEvent) => {
        this.#cancelPress();
        if (this.#touching) this.#touchedAt = performance.now();
        this.#touching = false;
        const sw = this.#swipe;
        if (!sw || e.pointerId !== sw.id) return;
        const commit = sw.decided && replyCommits(sw.pull);
        this.#endSwipe();
        if (commit && this.message) this.#fire('swipe-reply', { key: keyOf(this.message) });
    };

    #onPointerCancel = () => {
        // The engine took the touch (a pan, mostly): whatever it was, it was no press.
        this.#cancelPress();
        if (this.#touching) this.#scrolledAt = this.#touchedAt = performance.now();
        this.#touching = false;
        this.#endSwipe();
    };

    /** The row's swipe offset, as `--pull` on it; the CSS turns it into the transform. */
    #pullTo(px: number) {
        this.renderRoot?.querySelector<HTMLElement>('.row')?.style.setProperty('--pull', String(px));
    }

    #endSwipe() {
        const pulled = (this.#swipe?.pull ?? 0) !== 0;
        this.#swipe = null;
        this.#pullTo(0);
        this.swiping = false;
        if (pulled) {
            this.settling = true;
            clearTimeout(this.#settle);
            this.#settle = setTimeout(() => (this.settling = false), 200);
        }
        this.requestUpdate();
    }

    #cancelPress = () => {
        clearTimeout(this.#press);
        this.#press = undefined;
        this.#unwatch?.();
        this.#unwatch = undefined;
    };

    /** The touch is scrolling, not pressing: no long press of it, nor the engine's contextmenu. */
    #scrolled() {
        this.#cancelPress();
        this.#scrolledAt = performance.now();
    }

    /**
     * In selection mode a tap anywhere on the row picks it, and does nothing
     * else. Caught on the way
     * down, so the picture's viewer, the file's download, the link, the
     * player or the quote's jump never hear it.
     */
    #onPick = (e: Event) => {
        if (!this.selecting || !this.message) return;
        e.preventDefault();
        e.stopPropagation();
        const file = filePickAt(e);
        if (file !== undefined) this.#fire('toggle-select-file', { key: keyOf(this.message), file });
        else this.#fire('toggle-select', { key: keyOf(this.message) });
    };

    /**
     * The keyboard's tap: Enter or Space on whatever has the focus in the row
     * picks it too, rather than opening or playing what is focused. Held
     * down, it picks once.
     */
    #onPickKey = (e: KeyboardEvent) => {
        if (!this.selecting || !this.message) return;
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        const file = filePickAt(e);
        if (file !== undefined) this.#fire('toggle-select-file', { key: keyOf(this.message), file });
        else this.#fire('toggle-select', { key: keyOf(this.message) });
    };

    #menu(x: number, y: number, long: boolean, link?: string, scope: MenuScope = {}) {
        if (!this.message) return;
        this.#fire('message-menu', { key: keyOf(this.message), x, y, long, ...(link ? { link } : {}), ...scope });
    }

    #gotoReply(e: Event) {
        if (this.selecting || !this.message) return;
        e.stopPropagation();
        this.#fire('goto-reply', { key: keyOf(this.message) });
    }

    #gotoForwarded(e: Event) {
        const m = this.message;
        if (this.selecting || !m?.forward_chat || !m.forward_timestamp) return;
        e.stopPropagation();
        this.#fire('goto-forwarded', { chat: m.forward_chat, ts: m.forward_timestamp });
    }

    /**
     * The footer of a thread's root, as Mattermost draws one: the faces of up to three who replied, the reply
     * glyph and the count in the accent, a dot, and when the last reply
     * came, dim. One button: all of it opens the thread.
     */
    #threadFooter(f: ThreadFooter) {
        return html`<button class="thread" @click=${this.#openThread}>
            ${f.repliers.length
                ? html`<span class="faces">
                      ${f.repliers.map(
                          (r) => html`<aim-avatar
                              nobadge
                              .acc=${this.avatarAcc}
                              .jid=${r.jid}
                              .nick=${this.showNick ? nickOf(r.jid) : ''}
                              .name=${r.name}
                          ></aim-avatar>`,
                      )}
                  </span>`
                : nothing}
            <span class="info"
                ><span class="replies">${icon('reply', 14)}${tn('{n} reply', '{n} replies', f.count)}</span
                >${f.lastTs ? html` <span class="sep" aria-hidden="true">·</span> <span class="last"><span class="long">${lastReply(f.lastTs)}</span><span class="short">${lastReplyShort(f.lastTs)}</span></span>` : nothing}</span
            >
        </button>`;
    }

    #openThread(e: Event) {
        if (this.selecting || !this.message) return;
        e.stopPropagation();
        this.#fire('open-thread', { key: keyOf(this.message) });
    }

    #resendLong(e: Event, way: 'file' | 'split') {
        e.stopPropagation();
        if (this.message) this.#fire('long-resend', { key: keyOf(this.message), way });
    }

    #unblockSend = (e: Event) => {
        e.stopPropagation();
        if (!this.message) return;
        this.unblocked = true;
        this.#fire('unblock-sender', { key: keyOf(this.message) });
    };

    #showKeys = (e: Event) => {
        e.stopPropagation();
        this.#fire('open-encryption', {});
    };

    /** The composer's file picker: what is chosen waits in its tray, sent as any file is. */
    #chooseFile = (e: Event) => {
        e.stopPropagation();
        this.#fire('choose-file', {});
    };

    #retrySend = (e: Event) => {
        e.stopPropagation();
        if (this.message) this.#fire('retry-message', { key: keyOf(this.message) });
    };

    /**
     * A failed send says why and offers to go again, right on the row: the
     * menu's Retry is two taps away and the mark alone does not say what went
     * wrong. A message the encryption refused gets an error and a retry
     * button, never a silent fallback to the clear. The
     * words are tacky's (`error`) when it gave any, else drawn from the code.
     */
    #failedLine(m: Message) {
        // Written while an invite is being exchanged with a Delta Chat contact: it goes by itself once their key is in.
        if (m.server_status === 'pending' && m.fail_reason === 'key' && !m.retracted) {
            return html`<div class="failed-line waits" role="note"><span class="why">${t('Waiting for their key')}</span></div>`;
        }
        if (m.server_status !== 'failed' || m.retracted) return nothing;
        if (this.fileGone) {
            return html`<div class="failed-line">
                <span class="why">${t('Not sent: the file is no longer on this device')}</span>
            </div>`;
        }
        if (this.clearFile) {
            return html`<div class="failed-line">
                <span class="why">${t('Not sent: the file was uploaded unencrypted')}</span>
                ${this.clearFile === 'here'
                    ? html`<button class="retry-send" @click=${this.#retrySend}>${t('Retry')}</button>`
                    : this.clearFile === 'gone'
                      ? html`<button class="retry-send choose-file" @click=${this.#chooseFile}>${t('Choose the file again')}</button>`
                      : nothing}
            </div>`;
        }
        // An upload of our own that failed (the file still only on its
        // path): the transfer's own words while they are known, which a
        // restart forgets; the row keeps no reason of its own.
        const upload = isLocalUpload(m);
        // Over the server's limit: no retry sends it, so the long words'
        // two ways are offered instead (state/long-message.ts).
        const words = m.fail_reason === 'too-large' && !upload ? messageBody(m).trim() : '';
        if (words) {
            const n = splitMessage(words, partLimit(longThreshold(limitFromError(m.error)))).length;
            return html`<div class="failed-line too-long">
                <span class="why">${t('Too long for your server')}</span>
                <button class="retry-send long-file" @click=${(e: Event) => this.#resendLong(e, 'file')}>${t('Send as a text file')}</button>
                ${n >= 2
                    ? html`<button class="retry-send long-split" @click=${(e: Event) => this.#resendLong(e, 'split')}>
                          ${tn('Split into {n} message', 'Split into {n} messages', n)}
                      </button>`
                    : nothing}
            </div>`;
        }
        // XEP-0191 §3.5: refused because we block the contact. Retry cannot
        // go until they are unblocked, so Unblock is offered first, then Retry.
        if (m.fail_reason === 'blocked' && !this.unblocked) {
            return html`<div class="failed-line">
                <span class="why">${t('Not sent: you blocked this contact')}</span>
                <button class="retry-send unblock-send" @click=${this.#unblockSend}>${t('Unblock')}</button>
            </div>`;
        }
        const why =
            (m.fail_reason === 'blocked' ? t('Not sent') : '') ||
            // The user stopped it: no failure, and libtacky's `error` is the bare word.
            (m.fail_reason === 'cancelled' ? failReasonText(m.fail_reason) : '') ||
            // A room's private message from outside the room: our words, not
            // the room's refusal.
            (m.fail_reason === 'not-in-room' ? failReasonText(m.fail_reason) : '') ||
            // Nor libtacky's of a room that never said how it is encrypted.
            (m.fail_reason === 'room_unknown' ? failReasonText(m.fail_reason) : '') ||
            (m.fail_reason === 'identity_changed' ? failReasonText(m.fail_reason) : '') ||
            (m.fail_reason === 'not_encrypted' ? failReasonText(m.fail_reason) : '') ||
            // libtacky's words for these name addresses and modules: ours.
            (m.encryption === 'openpgp' && (m.fail_reason === 'encrypt' || m.fail_reason === 'openpgp' || m.fail_reason === 'key') ? failReasonText(m.fail_reason === 'encrypt' ? 'openpgp' : m.fail_reason) : '') ||
            (m.error ? sendErrorText(m.error) : '') ||
            (upload && this.direct?.state === 'failed' && this.direct.error ? sendErrorText(this.direct.error) : '') ||
            (m.fail_reason ? failReasonText(m.fail_reason) : '') ||
            (upload ? t('Upload failed') : t('Not sent'));
        // Nothing goes before the keys are settled: Retry alone would fail the same way.
        const keys = m.fail_reason === 'encrypt' && NO_TRUSTED_KEY.test(m.error ?? '');
        // Two buttons beside long words: under them where a phone has no room.
        const identity = m.fail_reason === 'identity_changed' || noDeviceTrusted(m);
        return html`<div class="failed-line ${identity ? 'identity' : ''}">
            <span class="why">${why}</span>
            ${keys ? html`<button class="retry-send keys" @click=${this.#showKeys}>${t('Show keys')}</button>` : nothing}
            ${this.identityChanged || this.noneVerified ? html`<button class="retry-send keys" @click=${this.#showKeys}>${t('Review')}</button>` : nothing}
            <button class="retry-send" @click=${this.#retrySend}>${this.onlyPlain ? t('Send without encryption…') : t('Retry')}</button>
        </div>`;
    }

    /** A change of ours that did not go: the row is as it was before, this says why, and Edit brings a correction's new words back. */
    #refusedLine() {
        if (!this.refused) return nothing;
        return html`<div class="failed-line refused">
            <span class="why">${this.refused}</span>
            ${this.canEditAgain
                ? html`<button
                      class="retry-send"
                      @click=${(e: Event) => {
                          e.stopPropagation();
                          if (this.message) this.#fire('edit-again', { key: keyOf(this.message) });
                      }}
                  >
                      ${t('Edit')}
                  </button>`
                : nothing}
        </div>`;
    }

    /**
     * A room message that went out encrypted to every member but those none
     * of whose devices it could be encrypted to (libtacky's
     * `omemo_left_out`, issue 12): who did not get it, under the bubble.
     * Trusting one of their keys (the room's encryption sheet) lets the next
     * message reach them.
     */
    #leftOutLine(m: Message) {
        const who = m.omemo_left_out ?? [];
        if (!who.length || m.retracted || m.server_status === 'failed') return nothing;
        const names = this.leftOut.length === who.length ? this.leftOut : who;
        return html`<div class="left-out-line" role="note">${t('Not delivered to {members}', { members: names.join(', ') })}</div>`;
    }

    #fire(name: string, detail: unknown) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }

    /**
     * One attachment, drawn from what the page has of it rather than from the
     * url it was given.
     *
     * The url is deliberately *not* put in an `<img src>` or an `<a href>`. An
     * encrypted share is an `aesgcm://` address no browser can follow, and a
     * plain one fetched by the markup would bypass the autofetch policy
     * entirely -- the policy exists because a fetch is an outbound request to
     * a host the sender chose, and putting the address in the DOM is the same
     * request with nobody deciding to make it. So every byte here comes
     * through `state/attachments.ts`, and what is bound is an object URL.
     */
    /** `sticker`: the row is one, and this is its name, the picture's alt. */
    #attachment(a: Attachment, at = 0, sticker = '', lent = false): TemplateResult | typeof nothing {
        // A file of ours read where it was sent from (`#localFile`): drawn
        // and tapped as any other, its upload's card behind it.
        let d = lent ? undefined : this.direct;
        // An album's files go up one after the other under its one row
        // (libtacky's AlbumNext), and its transfer is the file going up
        // now: the others are not drawn from it (the owner's album of
        // 2026-12-21 had every tile at the one file's "3.5 MB / 3.5 MB ·
        // 100%" with its cross). One still to go waits its turn, its own
        // size under a ring that spins; one up already is drawn as a sent
        // file of ours is.
        if (d && this.message) {
            const files = messageAttachments(this.message);
            if (files.length > 1 && transferFileOf(d, files) !== at) {
                const queued = d.direction === 'upload' && d.transport === 'http' && (d.state === 'active' || d.state === 'done')
                    && !a.url && this.message.server_status === 'uploading';
                if (queued) return this.#ownUpload(a, { loaded: 0, total: a.size || 0 }, true);
                d = undefined;
            }
        }
        // The backend's own upload of our file, as it goes: the card with
        // its progress. Failed or not begun, the file as we have it, and
        // the failed line under the bubble says why.
        if (d && d.direction === 'upload' && d.transport === 'http') {
            if (d.state === 'active') return this.#ownUpload(a, { loaded: d.loaded, total: d.total || a.size || 0 });
            if (d.state !== 'done') return this.#localFile(a, at, sticker);
        }
        // A direct transfer in progress, or one that ended without a file:
        // the card says where it stands (JINGLE-FT.md §5).
        if (d && d.state !== 'done') return this.#directCard(a, d);
        // The url a finished transfer named, until the row itself carries it.
        if (!a.url && d?.url) a = { ...a, url: d.url };
        // A direct file with no bytes here and no transfer running: either
        // it is on another device of ours, or an offer that ended without
        // it (a stale one from a previous run is `expired`).
        if (!a.url && (a.p2p === true || a.p2p === 1)) {
            const ended = a.p2p_state || this.message?.fail_reason || '';
            return html`<div class="attachment attachment--elsewhere">
                ${icon('attachFile', 18)}
                <span class="grow" title=${a.name || nothing}>${fileName(a.name)}</span>
                <span class="dim">${size(a.size)}</span>
                <span class="dim">${endedText(ended, !!this.message && receivedElsewhere(this.message))}</span>
            </div>`;
        }
        // A XEP-0448 share whose encrypted source this device cannot open
        // (libtacky's Attachment.unreadable: a cipher it does not read,
        // or a source of no usable shape): the file as announced, saying so,
        // never a Download -- the url is '' and the ciphertext's is not offered.
        if (!a.url && a.unreadable) return this.#unreadable(a);
        // Our own file not uploaded (yet): nothing to fetch, it is here. A
        // url still empty with no path is a share the page uploaded itself,
        // between the backend storing its row and the url landing on it.
        if (!a.url && this.message?.is_outgoing) return this.#localFile(a, at, sticker);
        // Announced before its source (XEP-0447 with no <sources/>:
        // anotherim-desktop's album, a Telegram album through the gateway):
        // a tile from what the announcement said, until the source arrives
        // as `message <Edited>` and autofetch takes it as any other.
        if (!a.url) return this.#waiting(a);
        const tr = this.transfers[a.url];
        // A XEP-0491 app (a .xdc in its thread): its card, never run by itself.
        if (!sticker && isWebxdc(this.message, a)) {
            return html`<aim-webxdc-card
                .message=${this.message}
                .attachment=${a}
                .acc=${this.avatarAcc}
                .chat=${this.chatJid}
                .transfer=${tr?.state ?? ''}
                .loaded=${tr?.loaded ?? 0}
                .total=${tr?.total || a.size || 0}
                @want-load=${() => this.#load(a)}
            ></aim-webxdc-card>`;
        }
        if (a.type === 'image') return sticker ? this.#sticker(a, tr, sticker) : this.#picture(a, tr);
        if (isAudio(a)) {
            return html`<div class="sound">
                <aim-voice-note
                    .src=${tr?.state === 'done' ? tr.src : ''}
                    .state=${tr?.state ?? ''}
                    .loaded=${tr?.loaded ?? 0}
                    .total=${tr?.total || a.size || 0}
                    .duration=${a.duration ?? 0}
                    .playKey=${a.url}
                    .playAcc=${this.avatarAcc}
                    .playChat=${this.chatJid}
                    ?chained=${isVoiceNote(a)}
                    ?own=${!!this.message?.is_outgoing}
                    @want-load=${() => this.#load(a)}
                    @want-cancel=${() => this.#fire('cancel-download', { url: a.url })}
                ></aim-voice-note>
                ${tr?.state === 'done' ? this.#expand(a, 'audio') : nothing}
            </div>`;
        }
        if (a.kind === 'video_note') return this.#videoNote(a, tr);
        // Any other sticker (a video or Telegram's Lottie one) is still: never fetched nor played.
        if (sticker) return this.#stillSticker(a, sticker);
        if (isAnimation(a)) return this.#animation(a, tr);
        if (isVideo(a)) return this.#video(a, tr, at);
        // Coming down: its card with the ring at its head.
        if (tr?.state === 'active') return this.#movingFile({ name: a.name || mtprotoFileName(a.url) || a.url, size: a.size, mime: '' }, tr, 'active', ...this.#fetchActions(a));
        // A file here to open: a click on its name asks Open or Save…
        // (chat-actions.ts openOrSave).
        const here = tr?.state === 'done';
        // A download that failed says so in place of the size, why in its
        // tooltip; its Retry reads "Retrying…" for a moment (`#retrying`),
        // so a press is seen even when the fetch fails again at once.
        const failed = tr?.state === 'failed';
        const retrying = failed && this.#retrying(a.url, tr);
        const name = a.name || mtprotoFileName(a.url) || a.url;
        return html`<div class="attachment ${failed ? 'attachment--failed' : ''}">
            ${icon('attachFile', 18)}
            ${here
                ? html`<button
                      class="grow name"
                      aria-label=${isUnconfirmed(a) ? `${name} ${t('(name unconfirmed)')}` : name}
                      title=${t('Open or save')}
                      @click=${() => this.#fire('choose-attachment', { url: a.url, name: a.name, mime: a.mime })}
                  >
                      ${fileName(name)}${unconfirmedName(a)}
                  </button>`
                : html`<span class="grow" title=${a.name || nothing}>${fileName(name)}${unconfirmedName(a)}</span>`}
            ${failed && !retrying
                ? html`<span class="dim why" role="status" title=${tr.error || t('Could not fetch it')}>${t('Download failed')}</span>`
                : html`<span class="dim">${size(a.size)}</span>`}
            ${here
                ? html`<button
                      class="link"
                      title=${t('Save…')}
                      @click=${() => this.#fire('save-attachment', { url: a.url, name: a.name })}
                  >
                      ${t('Save')}
                  </button>`
                : html`<button class="link" ?disabled=${retrying} @click=${() => this.#retry(a, tr)}>
                        ${retrying ? t('Retrying…') : failed ? t('Retry') : t('Download')}
                    </button>`}
        </div>`;
    }

    /** A file's Retry pressed: the failed transfer it was pressed on, and when, by url. */
    #retries = new Map<string, { from: Transfer | undefined; at: number }>();
    #retryTimer: ReturnType<typeof setTimeout> | undefined;
    #retryDue = 0;

    /** Download a file, or try a failed one again (`#retrying` then shows the press). */
    #retry(a: Attachment, tr: Transfer | undefined) {
        if (tr?.state === 'failed') {
            this.#retries.set(a.url, { from: tr, at: Date.now() });
            this.requestUpdate();
        }
        this.#load(a);
    }

    /**
     * Whether a failed file's Retry still reads "Retrying…": while its
     * fetch has not answered (the same failed state as at the press, up to
     * RETRY_WAIT_MS), and for RETRY_HOLD_MS from the press even when it
     * failed again at once. A redraw is asked for when that ends.
     */
    #retrying(url: string, tr: Transfer): boolean {
        const r = this.#retries.get(url);
        if (!r) return false;
        const until = r.at + (tr === r.from ? RETRY_WAIT_MS : RETRY_HOLD_MS);
        const left = until - Date.now();
        if (left <= 0) {
            this.#retries.delete(url);
            return false;
        }
        // One timer for the row, at the soonest of its files' ends.
        if (!this.#retryTimer || until < this.#retryDue) {
            clearTimeout(this.#retryTimer);
            this.#retryDue = until;
            this.#retryTimer = setTimeout(() => ((this.#retryTimer = undefined), this.requestUpdate()), left);
        }
        return true;
    }

    /**
     * A file of ours the backend is putting up (or is about to, in an
     * album): a picture as a picture with its progress over it, a clip as
     * its poster's box, anything else as its card. Its cross stops the
     * row's upload, a stalled one's middle starts it over.
     */
    #ownUpload(a: Attachment, progress: { loaded: number; total: number }, queued = false): TemplateResult {
        const key = keyOf(this.message);
        const ts = this.message?.timestamp ?? 0;
        const cancel = () => this.#fire('cancel-transfer', { key, ts });
        // Stalled: stopped and sent again from its path (`restart-transfer`).
        const restart = () => this.#fire('restart-transfer', { key, ts });
        const shot = a.type === 'image' ? this.#ownShot(a) : null;
        // A tap opens it as it will open once sent (`#tapOwn`).
        const open = this.#ownOpener(a);
        if (!shot) {
            const poster = inlineThumb(a.thumb);
            return this.#movingFile(
                {
                    name: a.name || '',
                    size: a.size || progress.total,
                    mime: isVideo(a) && a.kind !== 'video_note' ? a.mime || 'video/' : a.mime || '',
                    ...(poster ? { poster } : {}),
                    width: a.thumb_width ?? 0,
                    height: a.thumb_height ?? 0,
                },
                progress,
                'active',
                cancel,
                restart,
                open,
                queued,
            );
        }
        return this.#sendingShot({ ...shot, ...sizeOf(ownSize(a, shot)) }, a.name || t('Attached image'), progress, cancel, undefined, restart, open, queued);
    }

    /**
     * A file of ours that is not on the server: going up, or failed to. Its
     * picture is the thumbnail made when it was sent, else a card; the
     * status under the bubble says the rest.
     */
    #localFile(a: Attachment, at = 0, sticker = ''): TemplateResult | typeof nothing {
        const thumb = inlineThumb(a.thumb);
        const url = ownLocalUrl(this.message, a);
        const shot = a.type === 'image' ? this.#ownShot(a) : null;
        if (shot) {
            const open = url ? () => this.#tapOwn({ ...a, url }) : null;
            return html`<img
                class="shot"
                src=${shot.src}
                alt=${a.name || t('Attached image')}
                style=${shotBox(...ownSize(a, shot))}
                decoding="async"
                title=${open ? t('Open') : nothing}
                tabindex=${open ? '0' : nothing}
                @click=${() => open?.()}
                @keydown=${(e: KeyboardEvent) => {
                    if (!open || (e.key !== 'Enter' && e.key !== ' ')) return;
                    e.preventDefault();
                    open();
                }}
            />`;
        }
        // Read where it was sent from (`localUrl`): drawn and tapped as the
        // same file received is, a sound played, a clip fetched and played.
        if (url) return this.#attachment({ ...a, url }, at, sticker, true);
        if (a.kind === 'video_note') {
            return html`<div class="player player--round">
                <aim-video-note .poster=${thumb || ''} .duration=${a.duration ?? 0} state="local"></aim-video-note>
            </div>`;
        }
        return html`<div class="attachment attachment--local">
            ${icon('attachFile', 18)}
            <span class="grow" title=${a.name || nothing}>${fileName(a.name || t('File'))}</span>
            <span class="dim">${size(a.size)}</span>
        </div>`;
    }

    /**
     * A file of ours tapped while it goes up (`url`: where it is read,
     * `localUrl`): what a tap on the same file sent and here does -- a
     * picture, a clip or a sound in the viewer, an app of a thread opened,
     * any other file Open or Save….
     */
    #tapOwn(a: Attachment) {
        const kind = attachmentMediaKind(a);
        if (kind !== 'file') {
            giveUp();
            this.#view(a, kind);
            return;
        }
        if (this.message && isWebxdc(this.message, a)) {
            cardEvent(this, keyOf(this.message), { action: 'app-open' });
            return;
        }
        this.#fire('choose-attachment', { url: a.url, name: a.name, mime: a.mime });
    }

    /** The tap of a file of ours going up by path, or null where it has none yet. */
    #ownOpener(a: Attachment): ((e: Event) => void) | null {
        const url = ownLocalUrl(this.message, a);
        if (!url) return null;
        return (e: Event) => {
            if (ringButton(e)) return;
            this.#tapOwn({ ...a, url });
        };
    }

    /** A share this device cannot open (`Attachment.unreadable`): its name and size, and why, nothing to tap. */
    #unreadable(a: Attachment) {
        return html`<div class="attachment attachment--unreadable" data-unreadable=${a.unreadable ?? ''}>
            ${icon('attachFile', 18)}
            <span class="grow" title=${a.name || nothing}>${fileName(a.name || t('File'))}</span>
            ${a.size ? html`<span class="dim">${size(a.size)}</span>` : nothing}
            <span class="dim why">${t('Encrypted in a way this app cannot open')}</span>
        </div>`;
    }

    /**
     * A file announced whose source has not come yet (libtacky: an
     * attachment with url ''): a picture or a clip as its thumbnail, veiled,
     * or its frame of the announced size; anything else as the file card;
     * each saying it is on its way. Nothing to tap: there is nothing to
     * fetch until the source arrives.
     */
    #waiting(a: Attachment) {
        const thumb = inlineThumb(a.thumb);
        const visual = a.type === 'image' || isVideo(a);
        // Nothing says that it never comes: past WAITING_MS it is said to have not, and one that comes later still takes the tile's place.
        const words = Date.now() - (this.message?.timestamp ?? 0) / 1000 > WAITING_MS ? t('The file did not come') : t('Waiting for the file…');
        if (visual) {
            const box = shotBox(...pictureSize(a, undefined));
            return html`<div class="shot--waiting shot--pending" style=${box} title=${a.name || words} data-pending="">
                ${thumb ? html`<img class="under" src=${thumb} alt="" decoding="async" />` : icon(a.type === 'image' ? 'image' : 'videoCam', 18)}
                <span class="pending-words">${words}</span>
                ${a.size ? html`<span class="dim">${size(a.size)}</span>` : nothing}
            </div>`;
        }
        return html`<div class="attachment attachment--pending" data-pending="">
            ${icon('attachFile', 18)}
            <span class="grow" title=${a.name || nothing}>${fileName(a.name || t('File'))}</span>
            ${a.size ? html`<span class="dim">${size(a.size)}</span>` : nothing}
            <span class="dim">${words}</span>
        </div>`;
    }

    /**
     * A direct transfer that is not done (JINGLE-FT.md §5): the offer with
     * its two buttons, the progress with the transport named, the failure
     * with its reason, or the neutral end after a decline or a cancel.
     */
    #directCard(a: Attachment, d: DirectTransfer) {
        const key = keyOf(this.message);
        const incoming = d.direction === 'download';
        const name = html`${icon('attachFile', 18)}
            <span class="grow" title=${a.name || nothing}>${fileName(a.name || t('File'))}${unconfirmedName(a)}</span>
            <span class="dim">${size(a.size || d.total)}</span>`;
        switch (d.state) {
            case 'offered':
                return html`<div class="attachment attachment--offer">
                    ${name}
                    ${incoming
                        ? html`<span class="dim" title=${resourceOf(d.peer)}
                                  >${this.directDevice ? t('{device} wants to send you a file', { device: this.directDevice }) : t('wants to send you a file')}</span
                              >
                              <button class="link accept" @click=${() => this.#fire('accept-transfer', { key })}>${t('Accept')}</button>
                              <button class="link decline" @click=${() => this.#fire('decline-transfer', { key })}>${t('Decline')}</button>`
                        : html`<span class="dim">${t('Waiting for the contact to accept')}</span>
                              <button class="link cancel" @click=${() => this.#fire('cancel-transfer', { key })}>${t('Cancel')}</button>`}
                </div>`;
            case 'active':
                return html`<div class="attachment attachment--direct">
                    ${name}
                    <span class="dim transport">${transportText(d.transport)}</span>
                    <span class="dim">${percent(d)}</span>
                    <button class="link cancel" @click=${() => this.#fire('cancel-transfer', { key })}>${t('Cancel')}</button>
                    <progress .value=${d.loaded} .max=${d.total || 1}></progress>
                </div>`;
            case 'failed':
                return html`<div class="attachment attachment--failed">
                    ${name}
                    <span class="dim">${d.error === 'declined' ? t('Declined') : d.error === 'expired' ? t('Offer expired') : d.error || t('Transfer failed')}</span>
                </div>`;
            default:
                return html`<div class="attachment attachment--idle">
                    ${name}
                    <span class="dim">${incoming ? t('Declined') : t('Cancelled')}</span>
                </div>`;
        }
    }

    /**
     * A video note, a circle (`<aim-video-note>`): silent and looping while
     * it is in view once fetched, with its sound from a tap; the sender's
     * thumbnail and its length before, how far the fetch is during, and a
     * retry after a failed one. The viewer's button over its corner opens
     * it in the media player like any clip.
     */
    #videoNote(a: Attachment, tr: Transfer | undefined) {
        const done = tr?.state === 'done';
        return html`<div class="player player--round">
            <aim-video-note
                .src=${done ? tr!.src : ''}
                .poster=${tr?.poster || inlineThumb(a.thumb) || ''}
                .duration=${a.duration ?? 0}
                .state=${tr?.state ?? ''}
                .progress=${tr?.state === 'active' && tr.total ? tr.loaded / tr.total : 0}
                title=${tr?.state === 'failed' ? tr.error || t('Could not fetch it') : nothing}
                @want-load=${() => this.#load(a)}
            ></aim-video-note>
            ${done ? this.#expand(a, 'video') : nothing}
        </div>`;
    }

    /**
     * A video clip, drawn like a picture: the poster (the sender's XEP-0264
     * thumbnail, or a frame taken here once the bytes are in) in a box of
     * the clip's shape, with a play glyph and the length over it; a tap
     * fetches it, and then it is a player in the same box, so nothing
     * jumps. A clip nobody thumbnailed is a dark box with the glyph alone.
     */
    #video(a: Attachment, tr: Transfer | undefined, at: number) {
        const ratio = clipBox(a.thumb_width || tr?.width || 0, a.thumb_height || tr?.height || 0);
        const length = a.duration ? duration(a.duration) : '';
        if (tr?.state === 'done') {
            return html`<div class="player">
                <video
                    data-at=${at}
                    class="clip"
                    src=${tr.src}
                    poster=${tr.poster || inlineThumb(a.thumb) || nothing}
                    style=${ratio}
                    controls
                    playsinline
                    preload="metadata"
                    title=${a.name || t('Video')}
                    @play=${soundStarted}
                    @pause=${soundStopped}
                ></video>
                ${this.#expand(a, 'video')}
            </div>`;
        }
        if (tr?.state === 'active') {
            const poster = inlineThumb(a.thumb);
            return this.#movingFile(
                { name: a.name || '', size: a.size, mime: 'video/', ...(poster ? { poster } : {}), width: a.thumb_width || tr.width || 0, height: a.thumb_height || tr.height || 0 },
                tr,
                'active',
                ...this.#fetchActions(a),
            );
        }
        return html`<button
            class="clip clip--idle"
            style=${ratio}
            @click=${() => this.#fetchFor(a, 'video', tr)}
            title=${tr?.state === 'failed' ? tr.error || t('Could not fetch it') : a.name || t('Video')}
        >
            ${inlineThumb(a.thumb) ? html`<img class="under" src=${inlineThumb(a.thumb)} alt="" decoding="async" />` : nothing}
            <span class="play">${icon('playArrow', 32)}</span>
            ${a.name ? html`<span class="clip-name">${a.name}</span>` : nothing}
            <span class="clip-meta">
                ${length ? html`<span>${length}</span>` : nothing}
                <span>${size(a.size)}</span>
            </span>
        </button>`;
    }

    /**
     * A picture, in whichever of the three forms we have of it.
     *
     * The order matters. The fetched copy wins when there is one; otherwise
     * the XEP-0264 thumbnail the *message itself* carried is drawn, which is
     * the whole reason that envelope is worth having -- there is a picture
     * before any request exists, so an image from someone outside the roster
     * is not a grey box, and nothing has told the sender's host we are here.
     * Only with neither is there a placeholder.
     *
     * The box is reserved from whichever size we know, so the bubble does not
     * jump when a later, larger copy lands in it.
     */
    /**
     * A sticker: its picture at most 192 pixels a side, named by its alt.
     * A tap opens its pack (`open-sticker`, the sticker pack sheet), not the
     * media viewer: the pack is what a reader can do something with. Until
     * it is here -- fetched under the same rules, so a host they refuse
     * waits for a tap -- the picture's own placeholder.
     */
    #sticker(a: Attachment, tr: Transfer | undefined, name: string) {
        if (tr?.state !== 'done') return this.#picture({ ...a, name }, tr);
        const [w, h] = a.width && a.height ? [a.width, a.height] : pictureSize(a, tr);
        const k = w && h ? Math.min(1, 192 / Math.max(w, h)) : 0;
        return html`<img
            class="shot shot--sticker"
            src=${tr.src}
            alt=${name}
            title=${name}
            style=${k ? `width: ${Math.round(w * k)}px; aspect-ratio: ${w} / ${h}` : nothing}
            decoding="async"
            @click=${() => this.#openSticker(a, name)}
        />`;
    }

    /**
     * A sticker that moves (a video one, Telegram's Lottie `.tgs`): only
     * ever still, its thumbnail
     * (XEP-0264) when it carried one, else its emoji, large. Nothing is
     * fetched, decoded or played; a tap opens its pack as any sticker's.
     */
    #stillSticker(a: Attachment, name: string) {
        const thumb = inlineThumb(a.thumb);
        if (!thumb) {
            return html`<span class="emoji-sticker" title=${name} @click=${() => this.#openSticker(a, name)}>${name}</span>`;
        }
        const [w, h] = [a.thumb_width || a.width || 0, a.thumb_height || a.height || 0];
        const k = w && h ? Math.min(1, 192 / Math.max(w, h)) : 0;
        return html`<img
            class="shot shot--sticker"
            src=${thumb}
            alt=${name}
            title=${name}
            style=${k ? `width: ${Math.round(w * k)}px; aspect-ratio: ${w} / ${h}` : nothing}
            decoding="async"
            @click=${() => this.#openSticker(a, name)}
        />`;
    }

    /** A tap on a sticker: its pack (`open-sticker`, the sticker pack sheet). */
    #openSticker(a: Attachment, name: string) {
        this.#fire('open-sticker', {
            uri: this.message?.sticker_pack_uri ?? '',
            url: a.url,
            mime: a.mime ?? '',
            name,
            from: this.message?.from_jid || this.message?.jid || '',
        });
    }

    /**
     * A GIF (Telegram's animation, an MP4 with no sound; a secret chat's,
     * or a share marked https://ns.another.im/animation/0 through the gateway):
     * once fetched (under the auto-download policy, as a picture) drawn
     * without controls, name, running time or size, muted and looping while
     * on screen (a few at a time, clips.ts) -- by itself with "Play GIFs
     * automatically" on, a tap then opening it in the viewer; off (the
     * default), its first frame under a play mark, a tap playing or
     * stopping it and the corner button opening the viewer
     * (gif-player.ts). Before it is fetched, its thumbnail with "GIF" on
     * it, a tap fetching it.
     */
    #animation(a: Attachment, tr: Transfer | undefined) {
        const ratio = clipBox(a.thumb_width || a.width || tr?.width || 0, a.thumb_height || a.height || tr?.height || 0);
        if (tr?.state === 'done') {
            // gif-player.ts: muted (`.muted` too: the attribute alone does
            // not mute a cloned template's element everywhere, and only a
            // muted clip may play by itself), looped by hand, under
            // clips.ts; by itself only with "GIF autoplay" on,
            // else a tap plays and stops it and the corner button opens it.
            return html`<div class="player">
                <aim-gif
                    kind="video"
                    cls="clip animation"
                    .box=${ratio}
                    .src=${tr.src}
                    .poster=${inlineThumb(a.thumb) || ''}
                    ?auto=${this.autoplayGifs}
                    @gif-open=${() => (giveUp(), this.#view(a, 'video'))}
                ></aim-gif>
                ${this.autoplayGifs ? nothing : this.#gifExpand(a, 'video')}
            </div>`;
        }
        return html`<button
            class="clip clip--idle animation"
            style=${ratio}
            @click=${() => this.#load(a)}
            ?disabled=${tr?.state === 'active'}
            title=${tr?.state === 'failed' ? tr.error || t('Could not fetch it') : t('GIF')}
        >
            ${inlineThumb(a.thumb) ? html`<img class="under" src=${inlineThumb(a.thumb)} alt="" decoding="async" />` : nothing}
            <span class="gif-badge">${t('GIF')}</span>
            ${tr?.state === 'active' ? html`<span class="moving">${this.#ring(tr, 'active', ...this.#fetchActions(a))}</span>` : nothing}
        </button>`;
    }

    /**
     * A Telegram secret chat's self-destruct timer: the glyph and its time,
     * then once it runs (the message was read) what is left, counted down;
     * a disappearing message's (XEP-0466) time left from the start.
     */
    #ttlMark(m: Message) {
        const at = m.expires_at ? m.expires_at / 1000 : 0;
        const left = at ? at - Date.now() : 0;
        const whole = (m.ttl ?? 0) * 1000;
        // The pie empties in about fifty steps over the message's life, a
        // second apart at the least, a minute at the most.
        const step = Math.max(1000, Math.min(60_000, Math.round((whole || left) / 48)));
        if (at && left > 0 && !this.#tick) this.#tick = setTimeout(() => ((this.#tick = undefined), this.requestUpdate()), Math.min(step, left));
        // A disappearing message (XEP-0466) carries the
        // chat's timer (`ttl`) and its end once it runs; a Telegram secret
        // chat's row its self-destruct timer.
        const title =
            m.encryption === 'mtproto'
                ? t('Self-destruct timer: {time}', { time: ttlLabel(m.ttl ?? 0) })
                : m.ttl
                  ? t('Disappearing messages: {time}', { time: ephemeralLabel(m.ttl) })
                  : t('Disappearing message');
        // Signal's mark: a small pie beside the time, whole until the
        // count starts, then emptying as the time runs out; the words stay
        // in the title.
        const words = at ? `${title} · ${ttlLeft(left)}` : title;
        return html`<span class="ttl" role="img" title=${words} aria-label=${words}>${ttlPie(at && whole ? left / whole : 1)}</span>`;
    }

    #tick: ReturnType<typeof setTimeout> | undefined;

    #picture(a: Attachment, tr: Transfer | undefined) {
        const ratio = shotBox(...pictureSize(a, tr));
        const shown = tr?.state === 'done' ? tr.src : inlineThumb(a.thumb);
        // An image/gif here: gif-player.ts, its first frame until it may
        // play (an <img> would animate it whatever the setting says).
        if (tr?.state === 'done' && shown && isGifPicture(a)) {
            return html`<div class="shot-frame shot-frame--fetch player">
                <aim-gif
                    kind="image"
                    cls="shot"
                    .box=${ratio}
                    .src=${shown}
                    .poster=${inlineThumb(a.thumb) || ''}
                    .label=${a.name || t('Attached image')}
                    ?auto=${this.autoplayGifs}
                    @gif-open=${() => this.#open(a, tr)}
                ></aim-gif>
                ${this.autoplayGifs ? nothing : this.#gifExpand(a, 'image')}
            </div>`;
        }
        if (shown) {
            // Not here yet (over the auto-download cap, not fetched by
            // itself, queued, failed, or on its way): the thumbnail the
            // message brought, blurred at the bubble's size as Telegram
            // draws its preview -- a 32-pixel one of a never_plain share as
            // well as our 160-pixel one -- with the size and the download
            // over it, or the progress while it comes.
            const veiled = tr?.state !== 'done';
            const img = html`<img
                class=${veiled ? 'shot shot--blur' : 'shot'}
                src=${shown}
                alt=${a.name || t('Attached image')}
                style=${ratio}
                decoding="async"
                loading="lazy"
                title=${tr?.state === 'done' ? t('Open') : a.name || t('Attached image')}
                tabindex="0"
                @load=${() => markMedia(a.url, tr?.state === 'done' ? 'paint' : 'preview')}
                @click=${() => this.#open(a, tr)}
                @keydown=${(e: KeyboardEvent) => {
                    // Focusable, so the menu key reaches the picture's own menu; Enter opens it as a click does.
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    this.#open(a, tr);
                }}
            />`;
            // While it is fetched the bar lies over the thumbnail, so the
            // bubble is the same height before, during and after. The frame
            // is there in every state and only the bar comes and goes, so lit
            // never tears the <img> down and a picture already on screen
            // does not blink to the bubble's fill while a new element decodes.
            return html`<div class=${veiled ? 'shot-frame shot-frame--fetch shot-frame--veiled' : 'shot-frame shot-frame--fetch'} data-media-url=${tr?.state === 'done' ? nothing : a.url}>
                ${img}<span class="halo" aria-hidden="true" style=${`background-image: url("${shown}")`}></span>${tr?.state === 'active' ? html`<div class="veil veil--fetch">${this.#ring(tr, 'active', ...this.#fetchActions(a))}</div>` : veiled ? this.#fetchBadge(a, tr, ratio) : nothing}${this.#trustPill(tr, false)}
            </div>`;
        }
        if (tr?.state === 'active') {
            return html`<div class="shot--waiting shot--moving" style=${ratio} data-media-url=${a.url}>
                ${this.#ring(tr, 'active', ...this.#fetchActions(a))}
            </div>`;
        }
        // `idle` and `failed` read the same to a reader: nothing is here yet
        // and a tap will get it. Only the words differ.
        // A picture drawn smaller than the words: the icon alone, as the badge below (issue #261).
        if (narrowBox(ratio)) {
            const failed = tr?.state === 'failed';
            return html`<button
                    class="shot--waiting"
                    style=${ratio}
                    title=${failed ? tr?.error || t('Could not fetch it') : [a.name || t('Image'), size(a.size)].filter(Boolean).join(' · ')}
                    aria-label=${failed ? t('Try again') : t('Download')}
                    @click=${() => this.#open(a, tr)}
                >
                    ${icon(failed ? 'refresh' : 'image', 18)}
                </button>${this.#trustPill(tr, true)}`;
        }
        return html`<button class="shot--waiting" style=${ratio} @click=${() => this.#open(a, tr)}>
            ${icon('image', 18)}
            <span>${tr?.state === 'failed' ? (tr.error || t('Could not fetch it')) : a.name || t('Image')}</span>
            <span class="dim">${size(a.size)}</span>
            <span class="link">${tr?.state === 'failed' ? t('Try again') : touchWords() ? t('Tap to load') : t('Click to load')}</span>
        </button>${this.#trustPill(tr, true)}`;
    }

    /** A fetch's cancel, and a stalled one's start over: stopped and asked for again. */
    #fetchActions(a: Attachment): [() => void, () => void] {
        const cancel = () => this.#fire('cancel-download', { url: a.url });
        return [
            cancel,
            () => {
                cancel();
                this.#load(a);
            },
        ];
    }

    /** The "Always download from" offer while a picture waits for a tap (not while it comes, nor after a failure). */
    #trustPill(tr: Transfer | undefined, inline: boolean) {
        if (!this.trustOffer || (tr && tr.state !== 'idle')) return nothing;
        return html`<aim-trust-pill .offer=${this.trustOffer} ?inline=${inline}></aim-trust-pill>`;
    }

    /**
     * What lies over a picture's blurred thumbnail until it is here: the
     * download and the size, the share of it come while it comes, or the
     * try again after a failure (the reason in its title).
     */
    #fetchBadge(a: Attachment, tr: Transfer | undefined, box = '') {
        // A narrow picture (a phone screenshot) has room for the icon alone:
        // the words would run out of it and be cut.
        const narrow = narrowBox(box);
        if (tr?.state === 'active') {
            const words = percent(tr) || size(a.size);
            return words ? html`<span class="fetch-badge">${words}</span>` : nothing;
        }
        const failed = tr?.state === 'failed';
        return html`<button
            class="fetch-badge"
            title=${failed ? tr?.error || t('Could not fetch it') : t('Download')}
            aria-label=${failed ? t('Try again') : t('Download')}
            @click=${(e: Event) => {
                e.stopPropagation();
                this.#open(a, tr);
            }}
        >
            ${icon(failed ? 'refresh' : 'download', 16)}${narrow ? nothing : html`<span>${failed ? t('Try again') : size(a.size) || t('Download')}</span>`}
        </button>`;
    }

    /**
     * A tap on a picture.
     *
     * Not `window.open(t.src)`: that url is the *scaled* copy a row holds, and
     * opening it would quietly show a 320-pixel version of the photograph
     * someone asked to see. The shell re-derives the original instead, from
     * bytes already in the cache.
     *
     * A picture not fetched yet is fetched, and the viewer opens on it when
     * it is here: one tap, whatever was in hand when it came.
     */
    #open(a: Attachment, tr: Transfer | undefined) {
        if (tr?.state !== 'done') {
            this.#fetchFor(a, 'image', tr);
            return;
        }
        giveUp();
        this.#view(a, 'image');
    }

    /** Open an attachment in the media viewer (`app-shell.ts` hears it); `from`: where a video goes on from. */
    #view(a: Attachment, kind: 'image' | 'video' | 'audio', from?: PlayFrom) {
        this.dispatchEvent(
            new CustomEvent('open-attachment', {
                detail: from ? { url: a.url, mime: a.mime, kind, from } : { url: a.url, mime: a.mime, kind },
                bubbles: true,
                composed: true,
            }),
        );
    }

    /** A GIF that waits for a tap: the viewer behind the corner button, as a video's. */
    #gifExpand(a: Attachment, kind: 'image' | 'video') {
        return html`<button class="expand" title=${t('Full screen')} @click=${() => (giveUp(), this.#view(a, kind))}>
            ${icon('fullscreen', 18)}<span class="sr-only">${t('Full screen')}</span>
        </button>`;
    }

    /**
     * The button that opens a fetched video or sound in the media viewer,
     * over its corner: a tap on the player itself is the player's own.
     */
    #expand(a: Attachment, kind: 'video' | 'audio') {
        return html`<button
            class="expand"
            title=${t('Full screen')}
            @click=${(e: Event) => (giveUp(), this.#view(a, kind, handOver((e.currentTarget as HTMLElement).parentElement)))}
        >
            ${icon('fullscreen', 18)}<span class="sr-only">${t('Full screen')}</span>
        </button>`;
    }

    /**
     * The picture our own row draws before its url is in: the page's own
     * copy of this file (`local`, by its path), else the thumbnail the
     * message carries, else none.
     */
    #ownShot(a: Attachment): LocalShot | null {
        const mine = a.path ? this.local?.[a.path] : undefined;
        if (mine?.src) return mine;
        const thumb = inlineThumb(a.thumb);
        return thumb ? { src: thumb, width: a.thumb_width ?? 0, height: a.thumb_height ?? 0 } : null;
    }

    /**
     * Our own picture going up, in the box the sent picture will have: the
     * image itself, a veil, and the progress as a ring over it whose middle
     * is the cancel -- or, failed, a retry in its place.
     */
    #sendingShot(
        shot: LocalShot,
        name: string,
        progress: { loaded: number; total: number },
        cancel: () => void,
        retry?: () => void,
        restart?: () => void,
        open: ((e: Event) => void) | null = null,
        queued = false,
    ) {
        return html`<div class="shot-frame">
            <img
                class="shot shot--sending"
                src=${shot.src}
                alt=${name}
                style=${shotBox(shot.width, shot.height)}
                decoding="async"
                title=${open ? t('Open') : nothing}
                @click=${(e: Event) => open?.(e)}
            />
            <div class="veil">${this.#ring(progress, retry ? 'failed' : 'active', cancel, retry ?? restart, false, '', nothing, queued)}</div>
        </div>`;
    }

    /**
     * The one progress mark of a file going up or coming down
     * (`<aim-transfer-ring>`): over a picture's or a clip's box, or
     * `compact` at the head of a file card. `retry` is what a failed or a
     * stalled one's middle does.
     */
    #ring(
        progress: { loaded: number; total: number },
        state: 'active' | 'failed' | 'idle',
        cancel: (() => void) | undefined,
        retry: (() => void) | undefined,
        compact = false,
        note = '',
        name: unknown = nothing,
        queued = false,
    ) {
        return html`<aim-transfer-ring
            .loaded=${progress.loaded}
            .total=${progress.total}
            .state=${state}
            .note=${note}
            .queued=${queued}
            ?compact=${compact}
            .cancellable=${!!cancel}
            @ring-cancel=${() => cancel?.()}
            @ring-retry=${() => retry?.()}
        >${name}</aim-transfer-ring>`;
    }

    /**
     * A file on its way that is not a picture: a clip's box (its poster,
     * when there is one, under the ring), or the file card with the ring at
     * its head and the numbers beside it -- a voice note's too.
     */
    #movingFile(
        f: { name: string; size: number; mime: string; poster?: string; width?: number; height?: number },
        progress: { loaded: number; total: number },
        state: 'active' | 'failed',
        cancel: (() => void) | undefined,
        retry: (() => void) | undefined,
        open: ((e: Event) => void) | null = null,
        queued = false,
    ) {
        if (f.mime.startsWith('video/')) {
            return html`<div
                class=${open ? 'clip clip--idle clip--moving clip--open' : 'clip clip--idle clip--moving'}
                style=${clipBox(f.width ?? 0, f.height ?? 0)}
                data-testid="moving-clip"
                @click=${(e: Event) => open?.(e)}
            >
                ${f.poster ? html`<img class="under" src=${f.poster} alt="" decoding="async" />` : nothing}
                <span class="moving">${this.#ring(progress, state, cancel, retry, false, '', nothing, queued)}</span>
                ${f.name ? html`<span class="clip-name">${f.name}</span>` : nothing}
            </div>`;
        }
        return html`<div class=${open ? 'attachment attachment--moving attachment--open' : 'attachment attachment--moving'} data-testid="moving-file" @click=${(e: Event) => open?.(e)}>
            ${this.#ring(progress, state, cancel, retry, true, '', html`<span class="moving-name">${fileName(f.name || t('File'))}</span>`, queued)}
        </div>`;
    }

    /**
     * A pending upload, in the bubble the real message will take over: a
     * picture in the box the sent one will have (`#sendingShot`), with the
     * sender's gutter beside it as the sent row has, so nothing moves when
     * the message replaces it; any other file as its card with a bar.
     */
    #uploading(u: PendingUpload) {
        const picture = u.mime.startsWith('image/');
        const shot = picture && u.preview ? { src: u.preview, width: u.width ?? 0, height: u.height ?? 0 } : null;
        const retry = () => this.#fire('retry-upload', { id: u.id });
        const gutter = this.avatarJid
            ? html`<span class="gutter"
                  >${this.showAvatar
                      ? html`<aim-avatar
                            nobadge
                            .acc=${this.avatarAcc}
                            .jid=${this.avatarJid}
                            .nick=${this.avatarNick}
                            .name=${this.author || this.avatarNick}
                        ></aim-avatar>`
                      : nothing}</span
              >`
            : nothing;
        const cancel = () => this.#cancelUpload(u);
        // A stalled one's ring starts it over (`restart-upload`); a failed one's retries.
        const again = u.error ? retry : () => this.#fire('restart-upload', { id: u.id });
        const state = u.error ? 'failed' : 'active';
        const waiting = !!u.waiting && !u.error;
        // A tap opens it as it will open once sent, read from the page's own copy (`localUrl`).
        const own = { url: localUrl('up', u.id), path: '', type: picture ? 'image' : '', name: u.name, size: u.size, mime: u.mime, thumb: '', thumb_width: 0, thumb_height: 0 };
        const open = (e: Event) => {
            if (ringButton(e)) return;
            this.#tapOwn(own);
        };
        return html`<div class="row row--own" data-testid="message" data-direction="out" data-status=${u.error ? 'failed' : 'sending'}>
            <div class="bubble" part="bubble bubble-out" data-testid="message-bubble">
                ${shot
                    ? this.#sendingShot(shot, u.name, u, cancel, u.error ? retry : undefined, again, open, waiting)
                    : this.#movingFile(u, u, state, u.error ? undefined : cancel, again, open, waiting)}
                ${u.caption ? html`<div class="body body--caption">${u.caption}</div>` : nothing}
                ${u.offline && !u.error ? html`<div class="failed-line waits" role="note"><span class="why">${t('Waiting for network')}</span></div>` : nothing}
                ${u.error
                    ? html`<div class="failed-line upload-failed" data-testid="upload-failed">
                          <span class="why">${sendErrorText(u.error)}</span>
                          <button class="link" @click=${() => this.#cancelUpload(u)}>${t('Remove')}</button>
                          <button class="retry-send" @click=${retry}>${t('Retry')}</button>
                      </div>`
                    : nothing}
            </div>
            ${gutter}
        </div>`;
    }

    #load(a: Attachment) {
        this.dispatchEvent(
            new CustomEvent('load-attachment', {
                detail: { url: a.url, mime: a.mime, size: a.size },
                bubbles: true,
                composed: true,
            }),
        );
    }

    #cancelUpload(u: PendingUpload) {
        this.dispatchEvent(
            new CustomEvent('cancel-upload', { detail: { id: u.id }, bubbles: true, composed: true }),
        );
    }

    /**
     * XEP-0439 actions and responses, one button each, in the bubble. An
     * action's press asks the chat view to send it (`quick-action`); once
     * an encrypted row's is pressed (`chosen`, while the row still offers
     * it) the actions give way to one chip with the choice; a plain row's
     * stay pressable. A response's press asks the chat view to send its
     * value (`quick-response`), on the chat's live row only
     * (`liveResponses`); an older row's are dimmed and disabled. A button
     * or response marked as a web app of the sender's (`marksApp`) carries
     * a small mark, and its press opens the app (state/quick-responses.ts
     * `opensApp`) instead of sending; such a response is pressable on any
     * row, since opening an app answers nothing.
     */
    #quickActions(m: Message) {
        if (m.is_outgoing) return this.#ownOffer(m);
        const actions = rowActions(m, this.showNick);
        const responses = rowResponses(m, this.showNick);
        if (!actions.length && !responses.length) return nothing;
        const chosen = actions.length ? chosenAction(m, actions, this.chosen) : null;
        const live = this.liveResponses;
        const actionButton = (a: QuickAction) => {
            // A button that opens a web app of the sender's (state/webapps.ts) carries a small mark.
            // (none in a room: libtacky opens a room bot's page for nobody)
            const app = marksApp(a, !!m.encryption || this.showNick);
            const busy = !!this.pendingAction && this.pendingAction === a.id;
            return html`<button
                type="button"
                class="quick-action ${app ? 'opens-app' : ''} ${busy ? 'busy' : ''}"
                title=${app ? `${a.label} — ${t('Opens an app')}` : a.label}
                aria-busy=${busy ? 'true' : 'false'}
                @click=${(e: Event) => this.#quickAction(e, a.id)}
            >
                ${busy ? html`<span class="quick-spin" aria-hidden="true"></span>` : nothing}${app ? html`<span class="app-mark" aria-hidden="true">${icon('apps', 14)}</span>` : nothing}${a.label}
            </button>`;
        };
        return html`<div class="quick-actions">
            ${chosen
                ? html`<span class="quick-chosen" title=${chosen.label}>✓ ${chosen.label || chosen.id}</span>`
                : actions.map(actionButton)}
            ${this.#responseButtons(m, responses, live)}
        </div>`;
    }

    /** A row's response buttons (`#quickActions`), live or dimmed. */
    #responseButtons(m: Message, responses: QuickResponse[], live: boolean) {
        return html`${responses.map((r, i) => {
                // One that opens a web app carries the mark and opens it on any row, as an action does: it answers nothing.
                const app = marksApp(r, !!m.encryption);
                const pressable = live || app;
                const value = app ? '' : shownValue(r);
                return html`<button
                    type="button"
                    class="quick-action quick-response ${pressable ? '' : 'stale'} ${app ? 'opens-app' : ''}"
                    title=${app ? `${r.label || r.value} — ${t('Opens an app')}` : r.value}
                    ?disabled=${!pressable}
                    @click=${(e: Event) => this.#quickResponse(e, r.value, i, app)}
                >
                    ${app ? html`<span class="app-mark" aria-hidden="true">${icon('apps', 14)}</span>` : nothing}${r.label || r.value}${value ? html` <span class="quick-value">${value}</span>` : nothing}
                </button>`;
            })}`;
    }

    /**
     * Our own row's buttons and reply chips (state/quick-replies.ts), drawn
     * as a received row's but disabled, and under them who pressed which
     * (`pressed`, the chat view's line from `message <ActionSelected>`).
     */
    #ownOffer(m: Message) {
        const { actions, responses } = ownOffer(m);
        if (!actions.length && !responses.length) return nothing;
        return html`<div class="quick-actions own">
                ${actions.map((a) => html`<button type="button" class="quick-action" disabled title=${a.label}>${a.label}</button>`)}
                ${responses.map(
                    (r) => html`<button type="button" class="quick-action quick-response" disabled title=${r.value}>${r.label || r.value}</button>`,
                )}
            </div>
            ${this.pressed ? html`<div class="quick-pressed">${this.pressed}</div>` : nothing}`;
    }

    #quickAction(e: Event, id: string) {
        if (this.selecting || !this.message) return;
        e.stopPropagation();
        this.#fire('quick-action', { key: keyOf(this.message), id });
    }

    /** `index` is the response's place in the row's `responses`; `app` its web-app mark, pressable on any row. */
    #quickResponse(e: Event, value: string, index: number, app: boolean) {
        if (this.selecting || !this.message || !(this.liveResponses || app)) return;
        e.stopPropagation();
        this.#fire('quick-response', { key: keyOf(this.message), value, index });
    }

    /**
     * The reactions as one small pill on the time line: one kind is its emoji and who gave it (`#givers`), a
     * button that toggles ours of that kind; two kinds or more fold into
     * the most given (the first given on a tie), in a 1:1 its faces, and
     * "+N" for the other kinds, a button that opens the whole list
     * (`#reactionsList`). Filled when one of them is ours; named by who
     * gave each. Null for a row with none.
     */
    #reactions() {
        const entries = reactionKinds(this.message?.reactions);
        if (!entries.length) return null;
        const [[emoji, top], ...rest] = entries as [[string, Reaction], ...Array<[string, Reaction]>];
        const mine = entries.some(([, r]) => r.mine);
        // Named person by person, as the hover card lists them: no "; " between kinds.
        const people = this.#reactors(entries);
        const who = rest.length
            ? people.map((p) => `${reactorWords(p)} ${p.emojis.join(' ')}`).join(', ')
            : `${emoji} ${people.map(reactorWords).join(', ')}`;
        const label = this.reactionWaits ? `${who}, ${this.reactionWaits}` : who;
        const clear = html`${clearMark(people.some((p) => p.clear), 11)}${this.reactionWaits
            ? html`<span class="queued" role="img" aria-label=${this.reactionWaits} title=${this.reactionWaits}>${icon('schedule', 11)}</span>`
            : nothing}`;
        const pill = rest.length
            ? html`<button
                  class="reaction reaction--folded ${mine ? 'reaction--mine' : ''}"
                  aria-label=${label}
                  aria-haspopup="true"
                  aria-expanded=${this.reactionsAt ? 'true' : 'false'}
                  @pointerenter=${this.#reactorsHover}
                  @pointerleave=${this.#reactorsLeave}
                  @click=${(e: Event) => {
                      this.reactorsAt = null;
                      this.#reactionsToggle(e);
                  }}
                  @keydown=${(e: KeyboardEvent) => {
                      if (e.key === 'Escape' && this.reactionsAt) {
                          e.stopPropagation();
                          this.#closeReactions(true);
                      }
                  }}
              ><span class="emoji">${emoji}</span>${this.showNick ? nothing : this.#givers(top)}<span class="count">+${rest.length}</span>${clear}</button>`
            : html`<button
                  class="reaction ${top.mine ? 'reaction--mine' : ''}"
                  aria-label=${label}
                  aria-pressed=${top.mine ? 'true' : 'false'}
                  @pointerenter=${this.#reactorsHover}
                  @pointerleave=${this.#reactorsLeave}
                  @click=${(e: Event) => {
                      this.reactorsAt = null;
                      this.#react(e, emoji);
                  }}
              ><span class="emoji">${emoji}</span>${this.#givers(top)}${clear}</button>`;
        return html`<div class="reactions" role="group" aria-label=${t('Reactions')}>${pill}</div>`;
    }

    /**
     * Who gave one kind, after its emoji: in a room
     * how many, a lone "1" too; in a 1:1 (a room's private chat with
     * someone included) no number but their faces, small and overlapping
     * -- the other's, ours, or both on the same emoji. The button's label
     * names them for a screen reader.
     */
    #givers(r: Reaction) {
        if (this.showNick) return html`<span class="count">${r.reactors.length}</span>`;
        return html`<span class="faces" aria-hidden="true"
            >${r.reactors.slice(0, MAX_FACES).map(
                (jid) => html`<aim-avatar nobadge .acc=${this.avatarAcc} .jid=${jid} .name=${this.reactorNames[jid] ?? ''}></aim-avatar>`,
            )}</span
        >`;
    }

    /**
     * The folded pill's list: every kind with its count, ours filled, a tap
     * toggling ours of it, over the pill (under it near the window's top)
     * in the top layer.
     */
    #reactionsList(at: DOMRect) {
        // Measured in window pixels, placed in CSS ones (state/scale.ts).
        const k = cssPerWindowPx(this);
        const above = at.top > window.innerHeight / 2;
        const right = rightBound(k);
        const width = Math.min(260, right - 16);
        const left = Math.max(8, Math.min(at.left * k, right - width - 8));
        // Kept in the window when the pill has scrolled half out of it.
        const place = above
            ? `bottom:${Math.round(Math.max(8, (window.innerHeight - at.top) * k + 6))}px`
            : `top:${Math.round(Math.max(8, at.bottom * k + 6))}px`;
        return html`<div
            class="reactions-pop"
            popover="manual"
            role="group"
            aria-label=${t('Reactions')}
            style="${place};left:${Math.round(left)}px;max-width:${width}px"
            @pointerdown=${(e: Event) => e.stopPropagation()}
            @keydown=${this.#reactionsListKey}
        >
            ${reactionKinds(this.message?.reactions).map(
                ([emoji, r]) => html`<button
                    class="reaction ${r.mine ? 'reaction--mine' : ''}"
                    title=${this.#reactors([[emoji, r]]).map(reactorWords).join(', ')}
                    aria-label=${`${emoji} ${this.#reactors([[emoji, r]]).map(reactorWords).join(', ')}`}
                    aria-pressed=${r.mine ? 'true' : 'false'}
                    @click=${(e: Event) => {
                        this.#closeReactions(true);
                        this.#react(e, emoji);
                    }}
                ><span class="emoji">${emoji}</span>${this.#givers(r)}${clearMark(!!r.unsealed?.length, 11)}</button>`,
            )}
        </div>`;
    }

    #reactionsToggle = (e: Event) => {
        e.stopPropagation();
        if (this.selecting) return;
        if (this.reactionsAt) {
            this.#closeReactions();
            return;
        }
        const pill = e.currentTarget as HTMLElement;
        this.#reactionsPill = pill;
        this.reactionsAt = pill.getBoundingClientRect();
        this.#reactionsWidth = innerWidth;
        // The keyboard goes into the list with it.
        this.#reactionsFocus = true;
        const away = (ev: Event) => {
            const path = ev.composedPath();
            if (path.includes(pill)) return;
            if (path.some((n) => n instanceof HTMLElement && n.classList.contains('reactions-pop'))) return;
            this.#closeReactions();
        };
        this.#reactionsAway = away;
        // The next turn: the tap that opened it is not the one that closes it.
        setTimeout(() => {
            if (this.#reactionsAway !== away) return;
            document.addEventListener('pointerdown', away, true);
            document.addEventListener('wheel', away, true);
            document.addEventListener('keydown', this.#reactionsKey, true);
            // Placed at the pill: a window that changes size closes it, as a desktop's menus do
            // (`#reactionsResize`), and a scroll the app makes while it is up moves it with the pill.
            window.addEventListener('resize', this.#reactionsResize);
            for (let n: Node = pill.getRootNode(); ; n = (n as ShadowRoot).host.getRootNode()) {
                n.addEventListener('scroll', this.#reactionsFollow, true);
                this.#reactionsRoots.push(n);
                if (!(n instanceof ShadowRoot)) break;
            }
        });
    };

    /** Escape closes the list and gives the keyboard back to the pill. */
    #reactionsKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        this.#closeReactions(true);
    };

    /*
     * A resize closes the list, its place being the pill's (audit R-3). On a
     * touch screen the keyboard's going resizes the page's height alone, and
     * the tap on the pill is what put it down (the field lost the focus, the
     * tester's rc5 report): there only a change of width (a turn of the
     * phone) closes it, as the message menu does (overlays.ts `#onResize`);
     * otherwise it follows the pill, which the pinned feed moves.
     */
    #reactionsResize = () => {
        const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
        if (!coarse || innerWidth !== this.#reactionsWidth) {
            this.#closeReactions();
            return;
        }
        this.#reactionsFollow();
    };

    /**
     * Put the list at the pill again, once a frame: after the keyboard went, the feed
     * kept at its newest, a picture loading above. A finger's scroll never gets here
     * with the list up: its touch closed it first (`away`), as a wheel does.
     */
    #reactionsFollow = () => {
        if (this.#reactionsFrame) return;
        this.#reactionsFrame = requestAnimationFrame(() => {
            this.#reactionsFrame = 0;
            const pill = this.#reactionsPill;
            if (pill?.isConnected && this.reactionsAt) this.reactionsAt = pill.getBoundingClientRect();
        });
    };

    /** Arrows, Home and End walk the list's kinds; Tab does too, in their order. */
    #reactionsListKey = (e: KeyboardEvent) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (step === undefined && e.key !== 'Home' && e.key !== 'End') return;
        const kinds = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button.reaction')];
        if (!kinds.length) return;
        e.preventDefault();
        const at = kinds.indexOf((this.renderRoot as ShadowRoot).activeElement as HTMLButtonElement);
        const rtl = getComputedStyle(e.currentTarget as HTMLElement).direction === 'rtl' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight');
        const next =
            e.key === 'Home' ? 0 : e.key === 'End' ? kinds.length - 1 : (Math.max(at, 0) + (rtl ? -step! : step!) + kinds.length) % kinds.length;
        kinds[next]!.focus();
    };

    #reactionsAway: ((ev: Event) => void) | null = null;
    #reactionsPill: HTMLElement | null = null;
    #reactionsFocus = false;
    /** The window's width at the open: a change of it closes the list on a touch screen too. */
    #reactionsWidth = 0;
    #reactionsFrame = 0;
    /** The document and the shadow roots round the pill, heard for scrolls while the list is up. */
    #reactionsRoots: Node[] = [];

    #closeReactions(refocus = false) {
        const pill = this.#reactionsPill;
        this.#reactionsPill = null;
        this.#reactionsFocus = false;
        if (this.#reactionsAway) {
            document.removeEventListener('pointerdown', this.#reactionsAway, true);
            document.removeEventListener('wheel', this.#reactionsAway, true);
            this.#reactionsAway = null;
        }
        document.removeEventListener('keydown', this.#reactionsKey, true);
        window.removeEventListener('resize', this.#reactionsResize);
        for (const n of this.#reactionsRoots) n.removeEventListener('scroll', this.#reactionsFollow, true);
        this.#reactionsRoots = [];
        if (this.#reactionsFrame) cancelAnimationFrame(this.#reactionsFrame);
        this.#reactionsFrame = 0;
        if (this.reactionsAt) this.reactionsAt = null;
        if (refocus && pill?.isConnected) pill.focus();
    }

    /** A chip toggles our own reaction of that kind (`react` is a toggle). */
    #react(e: Event, emoji: string) {
        if (this.selecting || !this.message) return;
        e.stopPropagation();
        this.#fire('react', { key: keyOf(this.message), emoji });
    }

    /**
     * The time line, one order mirrored between the sides (the owner,
     * 2026-12-16): on ours, at the bubble's end, the eye and its count, the
     * shield, the time, then the delivery ticks at the outer edge, as
     * messengers draw them; on someone else's, at its start, the time, the
     * shield, then the eye and its count. The marks between (the pin,
     * "edited", silent, the timer) sit between the shield and the time,
     * mirrored too. Logical order: a right-to-left page mirrors it again.
     */
    #meta(m: Message, own: boolean) {
        const seen = this.seenCount > 0 ? this.#seenEye(m) : nothing;
        const shieldMark = html`${(m.encryption === 'omemo' || m.encryption === 'openpgp') && !this.unheard ? (m.transferred_from ? this.#handedMark() : this.#omemoMark(m)) : nothing}${m.encryption === 'matrix' && this.matrixUi ? this.#matrixMark(m) : nothing}`;
        const pin = this.sharedPinned
            ? html`<span class="pinned shared" title=${this.sharedPinned === 'everyone' ? t('Pinned for everyone') : t('Pinned for both')}>${icon('pushPin', 12)}</span>`
            : this.pinned
              ? html`<span class="pinned" title=${t('Pinned for me')}>${icon('pushPin', 12)}</span>`
              : nothing;
        const edited = m.edited && !m.edited_ts ? html`<span title=${t('Edited')}>${t('edited')}</span>` : nothing;
        const silent = m.silent ? silentMark() : nothing;
        const time = html`<span class="time">${clock(m.newtimestamp || m.timestamp)}</span>`;
        const editedAt = m.edited && m.edited_ts ? this.#editedAt(m) : nothing;
        const ttl = !m.retracted && (m.ttl || m.expires_at) ? this.#ttlMark(m) : nothing;
        if (own) return html`<div class="meta meta--own">${seen}${shieldMark}${pin}${silent}${edited}${editedAt}${ttl}${time}${this.#status()}</div>`;
        return html`<div class="meta meta--theirs">${time}${ttl}${editedAt}${edited}${silent}${pin}${shieldMark}${seen}</div>`;
    }

    /**
     * When the message was corrected, after its own time: "(edited 01:26)"
     * on the same day, "(edited 13 Dec)" on another, with the year in
     * another year (format.ts `editedWhen`); the whole moment is its
     * title. The time is libtacky's (`edited_ts`: the server's stamp of the
     * correction, else its arrival, never the sender's). On a row unread
     * again it opens the message's history, where libtacky kept one.
     */
    #editedAt(m: Message) {
        const text = t('(edited {when})', { when: editedWhen(m.edited_ts, m.newtimestamp || m.timestamp) });
        const title = longStamp(m.edited_ts);
        if (!this.again || !m.has_history) return html`<span class="edited" title=${title}>${text}</span>`;
        return html`<button
            type="button"
            class="edited link"
            title=${title}
            aria-label=${`${t('Edit history')}: ${text}`}
            @click=${(e: Event) => {
                e.stopPropagation();
                this.#fire('show-history', { key: keyOf(m), disappeared: false });
            }}
        >
            ${text}
        </button>`;
    }

    /**
     * One rule for every message, text, picture, file, sound or clip alike:
     * a mark when it is encrypted, nothing when it is not -- the chat's
     * padlock and its notice say how a chat goes.
     *
     * The OMEMO mark in the meta line: a 14px shield (shield.ts). Its mark is the trust --
     * a check for a key the user verified, "!" for one trusted without
     * checking, "x" for one refused -- and its `data-fill` the OMEMO
     * version of this very row (`omemo_profiles`), OMEMO 2 or 0.3 alone,
     * drawn alike as an outline. An incoming row is judged by its sender's key
     * (`senderTrust`, which the chat view looks up by `sender_fp`), and
     * by libtacky's `untrusted_sender` only while the list does not hold
     * the key (shield.ts `incomingTrust`); our own by the weakest of every
     * device it went to, theirs and ours, by the same rule (the chat view
     * hands `verified`, `trusted` or `undecided`): a key the user trusted
     * is never the "!".
     *
     * The title is one line, device first ("another.im (Js) · Verified
     * (OMEMO 2)"). A click or a tap, a
     * right click and a long press all ask the chat view for the same
     * menu (`shield-menu`, the app's own, which closes as menus do), headed
     * by the shield's line with the key and the version under it; its
     * trust items come only for an incoming row's key still to be decided
     * about. No native tooltip on the button: it would stay up over the menu.
     */
    #omemoMark(m: Message) {
        const trust = this.#shieldTrust(m);
        const label = this.#shieldLine(m, trust);
        return html`<button
            type="button"
            class="omemo ${trust === 'refused' ? 'untrusted-sender' : ''}"
            aria-label=${label}
            @click=${this.#onShieldClick}
            @contextmenu=${this.#onShieldContext}
            @pointerdown=${this.#onShieldDown}
            @pointerup=${this.#onShieldUp}
            @pointercancel=${this.#onShieldCancel}
            @pointermove=${this.#onShieldMove}
        >
            ${shield(trust, shieldFill(sealProfiles(m)), META_SHIELD)}
        </button>`;
    }

    /**
     * A row another device of the account handed over (`transferred_from`):
     * the handed-over mark, with no trust colour and nothing to open -- this
     * device read no key of it, so the trust of a row read here would be a
     * claim it cannot make.
     */
    #handedMark() {
        const label = t('Handed over by your other device');
        return html`<span class="omemo handed" role="img" aria-label=${label} title=${label}>${handedShield(META_SHIELD)}</span>`;
    }

    /**
     * A Matrix row's shield (matrix-e2ee-design.md §5): the same 14px
     * shield, its mark the sending device's trust (`senderTrust`, which the
     * chat view finds by the device's Ed25519 key, `sender_fp`) -- the
     * check verified, "!" not verified, "x" blocked; our own row's the chat's. A tap asks the chat view for the
     * shield's menu as an OMEMO row's does, with the key under the line
     * and no trust items (those are the Encryption information window's).
     */
    #matrixMark(m: Message) {
        const word = this.senderTrust || (m.is_outgoing ? 'unverified' : '');
        const label = matrixShieldTitle(m.is_outgoing ? t('Their devices') : this.senderDevice, matrixTrustWord(word));
        return html`<button
            type="button"
            class="omemo matrix ${word === 'blocked' || word === 'untrusted' ? 'untrusted-sender' : ''}"
            aria-label=${label}
            data-matrix-trust=${word || 'unverified'}
            @click=${(e: MouseEvent) => {
                e.stopPropagation();
                if (this.selecting) return;
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const fp = m.sender_fp ?? '';
                this.#fire('shield-menu', {
                    ts: m.timestamp,
                    fingerprint: fp,
                    title: label,
                    subtitle: m.is_outgoing ? (this.senderDevice ? t('Sent from: {device}', { device: this.senderDevice }) : '') : fp,
                    trustable: false,
                    x: e.clientX || r.left,
                    y: e.clientY || r.bottom,
                });
            }}
        >
            ${shield(matrixShieldTrust(word), matrixShieldFill(word), META_SHIELD)}
        </button>`;
    }

    /** While selecting, the row's tick. */
    #pick() {
        if (!this.selecting) return nothing;
        return html`<span class="pick ${this.selected ? 'on' : ''} ${this.selected && this.pickedFiles ? 'part' : ''}" role="checkbox" aria-checked=${this.selected ? (this.pickedFiles ? 'mixed' : 'true') : 'false'} aria-label=${t('Select')}>
            ${this.selected ? icon('check', 14) : nothing}
        </span>`;
    }

    /** A hidden sender's message, folded: the nick, "Hidden message" and the time; its menu has Show. */
    #veiledRow(m: Message, author: string, gutter: unknown) {
        return html`<div class="row" data-testid="message" data-direction="in">
            ${gutter}
            <div
                data-testid="message-bubble"
                part="bubble bubble-in"
                class="bubble bubble--veiled"
                @contextmenu=${this.#onContextMenu}
                @dragstart=${this.#onDragStart}
                @keydown=${this.#onMenuKey}
                @pointerdown=${this.#onPointerDown}
                @pointerup=${this.#onPointerUp}
                @pointercancel=${this.#onPointerCancel}
                @pointermove=${this.#onPointerMove}
            >
                ${this.showNick && author ? this.#nickLine(m, author) : nothing}
                <div class="body retracted" data-testid="hidden-body">${t('Hidden message')}</div>
                <div class="meta"><span>${clock(m.newtimestamp || m.timestamp)}</span></div>
            </div>
            ${this.#pick()}
        </div>`;
    }

    /**
     * A retracted row whose earlier forms libtacky kept (`has_history`: a
     * message is never deleted, a retraction -- a Matrix redaction too --
     * keeps what it said as a revision): "Show history" under the
     * tombstone, opening the message's history where this build has that
     * window (`message-history`). The row goes by its key, as the menu's
     * "Edit history" names it: `message revisions` takes `-id`, and a stamp
     * named no row there, so the window read nothing ("No earlier versions
     * of this message were kept") for every retracted message.
     */
    #historyLink(m: Message) {
        return html`<button type="button" class="show-history link" @click=${(e: Event) => {
            e.stopPropagation();
            this.#fire('show-history', { key: keyOf(m), disappeared: !!(m.ttl || m.expires_at) });
        }}>${t('Show history')}</button>`;
    }

    /**
     * Why the bubble is red, if it is: an
     * incoming OMEMO row from a key the user refused, or any row, ours too,
     * that went in the clear while the chat's encryption is on (`exposed`).
     * A key whose identity changed (`compromised`) is red too, but says the
     * key changed, not that the user refused it (shield.ts `keyDanger`).
     * A withdrawn row says nothing either way.
     */
    #danger(m: Message): 'refused' | 'changed' | 'plain' | '' {
        if (m.retracted) return '';
        if (m.unreadable === 'key_changed') return 'changed';
        if (m.encryption === 'omemo' || m.encryption === 'openpgp') return m.is_outgoing || m.transferred_from ? '' : keyDanger(this.#senderDetail(m));
        if (m.encryption === 'matrix' && this.matrixUi) return !m.is_outgoing && this.senderTrust === 'blocked' ? 'refused' : '';
        return this.exposed ? 'plain' : '';
    }

    /** The shield's trust (shield.ts `incomingTrust`): the chat's trust list first, libtacky's flag only for a key it does not hold yet. */
    #shieldTrust(m: Message): ShieldTrust {
        return incomingTrust(this.#senderDetail(m));
    }

    /** From a device the sender's list does not name, whatever the key's trust; one the user refused, or whose key changed, says that instead. */
    #unlisted(m: Message): boolean {
        return unlistedSender(m) && !m.retracted && !m.transferred_from && (m.is_outgoing || !keyDanger(this.senderTrust));
    }

    #unlistedLine(m: Message) {
        if (!this.#unlisted(m)) return nothing;
        return html`<div class="unlisted-line" role="note">${icon('shieldQuestion', 14)}<span><b>${unlistedWords()}</b><br />${unlistedWhy(m.is_outgoing)}</span></div>`;
    }

    /** How the key stands in words for the title: `senderTrust`, else `undecided` for a row libtacky flags. */
    #senderDetail(m: Message): string {
        if (this.#unlisted(m)) return 'unlisted';
        return this.senderTrust || (m.untrusted_sender === true ? 'undecided' : '');
    }

    /** A click or a tap on the shield: the shield's menu, at the pointer (or under the button, from the keyboard). */
    #onShieldClick = (e: MouseEvent) => {
        e.stopPropagation();
        // The click that ends a long press has opened the menu already.
        if (this.#shieldSwallow) {
            this.#shieldSwallow = false;
            return;
        }
        if (this.selecting) return;
        let { clientX: x, clientY: y } = e;
        if (!x && !y) {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            x = r.left;
            y = r.bottom;
        }
        this.#shieldMenu(x, y, true);
    };

    /**
     * The shield's one line: "another.im (Js) · Verified (OMEMO 2)"; for our
     * own row, "Their devices · …", or the devices that leave it unchecked
     * by name: "Pixel, Device 1234 · Undecided (OMEMO 2)".
     */
    #shieldLine(m: Message, trust: ShieldTrust): string {
        // An OpenPGP key is a person's, not a device's: nobody to name before it.
        const who = m.encryption === 'openpgp' ? '' : m.is_outgoing && !this.#unlisted(m) ? (trust === 'unchecked' && this.weakDevices) || t('Their devices') : this.senderDevice;
        return shieldTitle(who, shieldTrustWord(trust, this.#senderDetail(m)), sealProfiles(m));
    }

    /** Whether the trust menu can change this row's key: an incoming one not verified nor refused. */
    #trustable(m: Message, trust: ShieldTrust): boolean {
        return !m.is_outgoing && !!m.sender_fp && !this.#unlisted(m) && (trust === 'unchecked' || trust === 'trusted');
    }

    // -- the shield's own gestures: a right click or a long press is its trust menu

    #shieldPress: ReturnType<typeof setTimeout> | undefined;
    #shieldUnwatch: (() => void) | undefined;
    /** Set when a long press opened the menu, so the click (or context menu) that ends it opens nothing more. */
    #shieldSwallow = false;
    #shieldAt = { x: 0, y: 0 };
    /** A finger is down on the shield: the engine's contextmenu is not the menu by itself. */
    #shieldTouching = false;
    /** When the last touch on the shield was found scrolling, as the bubble's `#scrolledAt`; 0 for never. */
    #shieldScrolledAt = 0;
    /** When a finger last went down on the shield or left it; -Infinity for never. */
    #shieldTouchedAt = -Infinity;

    #onShieldContext = (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.selecting) return;
        // A finger's long press may bring this too: the menu opens once,
        // by whichever comes first.
        const pressing = this.#shieldPress !== undefined;
        // The engine's contextmenu of a touch that scrolled, or that landed
        // on a list still moving: swallowed, as the bubble's (RVL-4). A
        // mouse's right click (or an untyped event with no touch lately) is
        // the menu as ever.
        const kind = (e as PointerEvent).pointerType;
        const now = performance.now();
        const touch = kind === 'touch' || (kind !== 'mouse' && (this.#shieldTouching || now - this.#shieldTouchedAt < 1000));
        if (!pressing && touch && ((this.#shieldScrolledAt && now - this.#shieldScrolledAt < 1000) || scrolledLately(this))) return;
        this.#cancelShieldPress();
        if (this.#shieldSwallow && !pressing) return;
        if (pressing) this.#shieldSwallow = true;
        this.#shieldMenu(e.clientX, e.clientY);
    };

    /** A finger on the shield is the shield's: not the bubble's long press, nor the start of a reply swipe. */
    #onShieldDown = (e: PointerEvent) => {
        this.#cancelShieldPress();
        this.#shieldSwallow = false;
        if (e.pointerType !== 'touch' || this.selecting) return;
        e.stopPropagation();
        this.#shieldTouching = true;
        this.#shieldTouchedAt = performance.now();
        this.#shieldScrolledAt = 0;
        // As the bubble's: no press on a list still coasting, none once it scrolls.
        if (scrolledLately(this)) {
            this.#shieldScrolledAt = performance.now();
            return;
        }
        const { clientX: x, clientY: y } = e;
        this.#shieldAt = { x, y };
        this.#shieldUnwatch = watchScrolls(e.currentTarget as Element, this.#shieldScrolled);
        this.#shieldPress = setTimeout(() => {
            this.#shieldPress = undefined;
            this.#shieldUnwatch?.();
            this.#shieldUnwatch = undefined;
            this.#shieldSwallow = true;
            this.#shieldMenu(x, y);
            holdUntilLift();
        }, LONG_PRESS_MS);
    };

    #onShieldMove = (e: PointerEvent) => {
        if (!this.#shieldPress) return;
        if (Math.hypot(e.clientX - this.#shieldAt.x, e.clientY - this.#shieldAt.y) > SLOP_PX) this.#shieldScrolled();
    };

    #onShieldUp = () => {
        this.#cancelShieldPress();
        if (this.#shieldTouching) this.#shieldTouchedAt = performance.now();
        this.#shieldTouching = false;
    };

    /** The engine took the touch (a pan): it was no press, and its contextmenu is none either. */
    #onShieldCancel = () => {
        this.#cancelShieldPress();
        if (this.#shieldTouching) this.#shieldScrolledAt = this.#shieldTouchedAt = performance.now();
        this.#shieldTouching = false;
    };

    /** The touch on the shield is scrolling, not pressing. */
    #shieldScrolled = () => {
        this.#cancelShieldPress();
        this.#shieldScrolledAt = performance.now();
    };

    #cancelShieldPress = () => {
        clearTimeout(this.#shieldPress);
        this.#shieldPress = undefined;
        this.#shieldUnwatch?.();
        this.#shieldUnwatch = undefined;
    };

    /**
     * The shield's menu, asked of the chat view: the row's key, its line,
     * what goes under it (the key in groups and the version for an incoming
     * row; the device it was sent from and the version for our own) and
     * whether the key can be decided about here (`trustable`). A right
     * click or a long press asks it for an incoming row alone (our own
     * row's trust is that of every device it went to); a click (`any`)
     * for every row, since it only tells.
     */
    #shieldMenu(x: number, y: number, any = false) {
        const m = this.message;
        if (!m || m.transferred_from || (m.is_outgoing && !any)) return;
        const trust = this.#shieldTrust(m);
        const fp = m.sender_fp ?? '';
        const version = omemoVersionLabel(m.omemo_profiles);
        const first = m.is_outgoing ? (this.senderDevice ? t('Sent from: {device}', { device: this.senderDevice }) : '') : fingerprintGroups(fp).join(' ');
        this.#fire('shield-menu', {
            key: keyOf(m),
            outgoing: m.is_outgoing && !this.#unlisted(m),
            fingerprint: fp,
            title: this.#shieldLine(m, trust),
            subtitle: [this.#unlisted(m) ? unlistedWhy(m.is_outgoing) : '', first, version].filter(Boolean).join(' · '),
            trustable: this.#trustable(m, trust),
            x,
            y,
        });
    }

    /**
     * The delivery tick, by the same rule as the Qt client's `fmtStatus`.
     *
     * `server_status` answers one question -- does the server have this exact
     * message? -- and the vocabulary is the four values `message.tcl` lists:
     *
     * | `""`        | the server has it: incoming, MAM, carbon, or a confirmed send |
     * | `pending`   | ours, sent, not yet confirmed |
     * | `uploading` | ours, attachment PUT in flight |
     * | `failed`    | ours, did not reach the server |
     *
     * So the **empty** string is the success case, and anything else that is
     * not `failed` is still in flight. Reading it the other way round -- as a
     * list of good values with everything else meaning "sending" -- put a
     * "Sending" ellipsis under every confirmed message and every carbon, for
     * ever, because none of them ever carries a value at all.
     *
     * `remote_status` is the peer's own receipt (`delivered`) or display
     * marker (`read`) and outranks the server's, being the later fact. Those
     * two are its only values; there is no `received`.
     */
    #status() {
        const m = this.message;
        if (!m) return nothing;
        const server = m.server_status ?? '';
        const remote = m.remote_status ?? '';
        if (server === 'failed') {
            // The same words as the failed line under the bubble, never a bare code.
            return html`<span class="failed" role="img" aria-label=${t('Not sent')} title=${(m.fail_reason === 'matrix' && m.error && sendErrorText(m.error)) || (m.fail_reason !== 'cancelled' && m.fail_reason !== 'room_unknown' && m.fail_reason !== 'identity_changed' && m.fail_reason !== 'not_encrypted' && m.error) || failReasonText(m.fail_reason)}>!</span>`;
        }
        if ((server === 'pending' || server === '') && this.queued) {
            const words = this.queued;
            return html`<span class="queued" role="img" aria-label=${words} title=${words}>${icon('schedule', 12)}</span>`;
        }
        if (server !== '') {
            // A file on its way straight to a device is put up nowhere.
            const direct = this.direct ? this.direct.transport !== 'http' : messageAttachments(m).some((a) => a.p2p === true || a.p2p === 1);
            const words = server === 'uploading' && !direct ? t('Uploading') : t('Sending');
            return html`<span role="img" aria-label=${words} title=${words}>···</span>`;
        }
        // Read: the pair, as delivered; the eye says who (`seenCount`).
        if (remote === 'read') {
            // A room's pair: at least one occupant read it, and how many.
            const words = readTickLabel(this.readBy);
            return html`<span class="tick--read" role="img" aria-label=${words} title=${words}>${tick(2)}</span>`;
        }
        if (remote === 'delivered') return html`<span class="tick--delivered" role="img" aria-label=${t('Delivered')} title=${t('Delivered')}>${tick(2)}</span>`;
        return html`<span class="tick--sent" role="img" aria-label=${t('Sent')} title=${t('Sent')}>${tick(1)}</span>`;
    }

    /**
     * The eye: under any message someone read, the
     * eye and how many -- a room's readers, a 1:1 peer's "1". Filled, in the
     * meta line's colour as the shield, at half strength,
     * right before it. A hover with a mouse shows a few of them
     * (`#seenCard`), a click or a tap lists them all (the chat view's
     * "Read by N" list, as the menu's "N views" opens).
     */
    #seenEye(m: Message) {
        const n = this.seenCount;
        const label = tn('Read by {n} person', 'Read by {n} people', n, { n });
        const verified = m.is_outgoing && (m.encryption === 'omemo' || m.encryption === 'openpgp') && this.#shieldTrust(m) === 'verified';
        return html`<button
            class="read-eye read-eye--seen ${verified ? 'read-eye--verified' : ''}"
            data-testid="seen-eye"
            aria-label=${label}
            aria-haspopup="menu"
            @pointerenter=${this.#seenHover}
            @pointerleave=${this.#seenLeave}
            @pointerdown=${(e: Event) => e.stopPropagation()}
            @contextmenu=${(e: Event) => e.stopPropagation()}
            @click=${(e: MouseEvent) => {
                e.stopPropagation();
                if (this.selecting) return;
                this.seenAt = null;
                const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
                this.#fire('seen-readers', { key: keyOf(m), x: Math.round(box.left), y: Math.round(box.bottom) });
            }}
        >
            ${readEye(META_EYE)}<span class="read-count">${n}</span>
        </button>`;
    }

    #seenHover = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse' || this.selecting || !this.seenBy) return;
        this.seenAt = (e.currentTarget as HTMLElement).getBoundingClientRect();
    };

    #seenLeave = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse') return;
        this.seenAt = null;
    };

    /**
     * The eye's hover card, Slack's "Seen by": up to `SEEN_FACES` readers'
     * faces and names, newest read first, then "+N more"; over the eye
     * (under it near the window's top), in the top layer.
     */
    #seenCard(m: Message, at: DOMRect) {
        const all = this.seenBy?.(m) ?? [];
        if (!all.length) return nothing;
        return this.#facesCard(at, 'seen-card', tn('Read by {n} person', 'Read by {n} people', all.length, { n: all.length }), all);
    }

    /**
     * A hover card of people, the eye's and the reaction pill's: a head,
     * up to `SEEN_FACES` of them as face, name and (a reaction's) emoji at
     * the line's end, then "+N more"; over `at` (under it near the
     * window's top), in the top layer.
     */
    #facesCard(at: DOMRect, id: string, head: string, all: ReadonlyArray<SeenFace & { emojis?: readonly string[]; clear?: boolean }>) {
        const shown = all.slice(0, SEEN_FACES);
        const more = all.length - shown.length;
        const above = at.top > window.innerHeight / 2;
        const width = 220;
        const k = cssPerWindowPx(this);
        const left = Math.max(8, Math.min(at.left * k, rightBound(k) - width - 8));
        const place = above ? `bottom:${Math.round((window.innerHeight - at.top) * k + 6)}px` : `top:${Math.round(at.bottom * k + 6)}px`;
        return html`<div class="seen-pop" data-testid=${id} popover="manual" role="tooltip" style="${place};left:${Math.round(left)}px;max-width:${width}px">
            <div class="seen-head">${head}</div>
            <ul>
                ${shown.map(
                    (f) =>
                        html`<li>
                            <aim-avatar nobadge .acc=${f.acc} .jid=${f.jid} .name=${f.name}></aim-avatar><span class="seen-name">${f.name}</span
                            >${clearMark(!!f.clear, 12)}${f.emojis ? html`<span class="seen-emoji">${f.emojis.join('')}</span>` : nothing}
                        </li>`,
                )}
            </ul>
            ${more > 0 ? html`<div class="seen-more">${tn('+{n} more', '+{n} more', more, { n: more })}</div>` : nothing}
            ${all.some((f) => f.clear) ? html`<div class="seen-more seen-clear">${clearMark(true, 12)} ${t('Not end-to-end encrypted')}</div>` : nothing}
        </div>`;
    }

    /**
     * Who reacted, person by person in the order the kinds are shown (most
     * given first), each with every emoji they gave: a room names them by
     * nick (a full occupant JID from some sources), its face the
     * occupant's; a 1:1 by bare JID, named as the rows are. `clear`: theirs
     * is among the `unsealed`.
     */
    #reactors(entries: ReadonlyArray<readonly [string, Reaction]>): Reactor[] {
        const room = this.showNick ? (this.message?.from_jid ?? '').split('/')[0] || '' : '';
        const out = new Map<string, Reactor>();
        for (const [emoji, r] of entries) {
            for (const who of r.reactors) {
                let p = out.get(who);
                if (!p) {
                    const full = this.showNick && /^[^/@\s]+@[^/\s]+\//.test(who);
                    // Ours by our own address (a room's own reaction, from some sources): "You", our face (issue #250, K184).
                    const self = this.showNick && !full && !!this.avatarAcc && who.toLowerCase() === this.avatarAcc.toLowerCase();
                    const name = self ? t('You') : this.showNick ? (full ? who.slice(who.indexOf('/') + 1) : who) : this.reactorNames[who] || who;
                    const jid = self ? who : this.showNick && !full ? (room ? `${room}/${who}` : '') : who;
                    p = { acc: this.avatarAcc, jid, name, emojis: [] };
                    out.set(who, p);
                }
                if (!p.emojis.includes(emoji)) p.emojis.push(emoji);
                if (r.unsealed?.includes(who)) p.clear = true;
            }
        }
        return [...out.values()];
    }

    /** A mouse over a reaction pill: who gave what (`#reactorsCard`); a tap keeps what it did. */
    #reactorsHover = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse' || this.selecting || this.reactionsAt) return;
        this.reactorsAt = (e.currentTarget as HTMLElement).getBoundingClientRect();
    };

    #reactorsLeave = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse') return;
        this.reactorsAt = null;
    };

    /** The reaction pill's hover card, as the eye's: one person a line, their face, name and emoji. */
    #reactorsCard(at: DOMRect) {
        const people = this.#reactors(reactionKinds(this.message?.reactions));
        if (!people.length) return nothing;
        return this.#facesCard(at, 'reactors-card', t('Reactions'), people);
    }
}

/**
 * An outgoing message's delivery state, by `#status`'s rule, as the row's
 * `data-status` (a stable hook for end-to-end tests): `failed`,
 * `sending` while the server has not confirmed it (an upload too), then
 * the peer's `read` or `delivered`, else `sent`.
 */
export function deliveryStatus(m: Message): 'sending' | 'sent' | 'delivered' | 'read' | 'failed' {
    const server = m.server_status ?? '';
    if (server === 'failed') return 'failed';
    if (server !== '') return 'sending';
    if (m.remote_status === 'read') return 'read';
    if (m.remote_status === 'delivered') return 'delivered';
    return 'sent';
}

/**
 * The tick glyph: one check for sent, two overlapping ones for delivered
 * and read. One 16×12 drawing, so the double is narrow
 * -- the second check sits four units right of the first and shares its
 * stroke -- and both states take the same room in the corner.
 */
function tick(count: 1 | 2) {
    const one = 'M1.5 6.5l3.2 3.2L11 3.4l-1.3-1.3-5 5-1.9-1.9z';
    const two = 'M5.5 6.5l3.2 3.2L15 3.4l-1.3-1.3-5 5-1.9-1.9z';
    return svg`<svg class="tick" viewBox="0 0 16 12" aria-hidden="true">
        <path d=${count === 2 ? one.replace('M1.5', 'M0.5') : one} />
        ${count === 2 ? svg`<path d=${two} />` : nothing}
    </svg>`;
}

/**
 * Whether a row is an album: two attachments or more, every one a picture
 * or a clip (not a note, not a sound, not a file), which a grid draws.
 */
export function isAlbum(m: Message): boolean {
    const atts = messageAttachments(m);
    return atts.length >= 2 && atts.every(inGrid);
}

/**
 * Whether a row's bubble is its media's: one picture or clip, or an album
 * of them, which then gives the bubble its width (`.bubble--media`) -- the
 * sender's name, a forward's header, a reply's quote and the caption are
 * cut or wrapped at it rather than widening the bubble past the picture.
 * Not a sticker (drawn bare), a note, a sound or a file.
 */
export function mediaLed(m: Message): boolean {
    if (m.content?.type !== 'media' || m.sticker) return false;
    const atts = messageAttachments(m);
    return atts.length > 0 && atts.every(inGrid);
}

/** A picture or a clip (not a note): what an album's grid takes. */
function inGrid(a: Attachment): boolean {
    return a.kind !== 'video_note' && (a.type === 'image' || isVideo(a));
}

/**
 * How a media row lays its attachments out, each with its index in the
 * row: two pictures or clips or more go in a grid, and the rest of a mixed
 * album (a PDF beside the photos) in a list under it; fewer, all in the
 * list as they come.
 */
export function mediaLayout(m: Message): { grid: Array<[Attachment, number]>; list: Array<[Attachment, number]> } {
    const all = messageAttachments(m).map((a, i): [Attachment, number] => [a, i]);
    const grid = all.filter(([a]) => inGrid(a));
    if (grid.length < 2) return { grid: [], list: all };
    return { grid, list: all.filter(([a]) => !inGrid(a)) };
}

/**
 * A picture's box, in pixels, from any size of it the row knows: the
 * original's, the 320-pixel copy's or the XEP-0264 thumbnail's. All of them
 * are first brought to the thumbnail's own size (`fitWithin` 160, the very
 * arithmetic `wireThumbnail` makes ours with), so each gives the same two
 * whole numbers for the same picture; a picture shorter than that on its
 * long side is drawn at its own size, anything else at twice that, the
 * 320-pixel box a row's copy is made for (`THUMB_MAX`). That is the point:
 * the page's row going up, the backend's row with only the thumbnail, the
 * row reading it back and the row with the fetched copy are one box, and
 * the bubble keeps its size from first paint to the last copy. A width in
 * pixels, because a percentage counts for nothing in a bubble that sizes
 * itself to its content (each form drew at its natural width); max-width
 * still narrows it on a phone, the aspect-ratio keeping the shape. ''
 * when nothing is known.
 */
export function shotBox(width: number, height: number, min = SHOT_MIN): string {
    if (!width || !height) return '';
    const [w, h] = fitWithin(width, height, WIRE_MAX);
    const big = Math.max(w, h) >= WIRE_MAX;
    const scale = big ? THUMB_MAX / WIRE_MAX : 1;
    let [bw, bh] = [w * scale, h * scale];
    // A picture smaller than a thumbnail stays at its own size, unless the
    // caller asks for more width.
    const floor = Math.min(THUMB_MAX, big || min > SHOT_MIN ? min : 0);
    if (bw >= floor && (!big || bh >= SHOT_MIN_HEIGHT)) return `width: ${bw}px; height: auto; aspect-ratio: ${w} / ${h}`;
    // Too narrow (a 1:6 strip): as wide
    // as the floor, as tall as that makes it up to the cap, and cropped
    // (`object-fit: cover`); too flat (a 6:1 panorama): the least height.
    if (bw < floor) [bw, bh] = [floor, Math.min(THUMB_MAX, Math.round((floor * h) / w))];
    // A panorama keeps its height when a phone narrows the box, too.
    const flat = big && bh < SHOT_MIN_HEIGHT;
    if (flat) bh = SHOT_MIN_HEIGHT;
    return `width: ${bw}px; height: auto; aspect-ratio: ${bw} / ${bh}${flat ? `; min-height: ${bh}px` : ''}`;
}

/** The narrowest a picture's box is drawn (a 1:6 strip is cropped to it); the full picture opens in the viewer. */
export const SHOT_MIN = 120;
/** A picture's box narrower than this shows its download as the icon alone. */
const NARROW_BADGE = 150;

/** Whether a picture's box (`shotBox`) is too narrow for words. */
function narrowBox(box: string): boolean {
    return (parseFloat(/width: ([\d.]+)px/.exec(box)?.[1] ?? '') || THUMB_MAX) < NARROW_BADGE;
}

/** The flattest a picture's box is drawn (a 6:1 panorama is cropped to it). */
export const SHOT_MIN_HEIGHT = 80;

/** Whether two sizes are of one shape, give or take a rounded pixel: a thumbnail cropped to a square is not. */
function sameShape(a: [number, number], b: [number, number]): boolean {
    return Math.abs(a[0] / a[1] - b[0] / b[1]) / (b[0] / b[1]) < 0.04;
}

/**
 * Which size a picture's box is reserved from. The thumbnail's, when it is
 * one at the wire size (ours always is): the size the row had from the
 * start. A thumbnail smaller than that may be the picture itself or a
 * sender's postage stamp of a large one, so once the picture is in, its own
 * size decides; before that the thumbnail is all there is.
 */
function pictureSize(a: Attachment, tr: Transfer | undefined): [number, number] {
    const thumb: [number, number] = [a.thumb_width || 0, a.thumb_height || 0];
    // A thumbnail of another shape than the picture (a sender's square crop
    // of a phone screenshot) would draw it small in a box of the wrong
    // shape: the picture's own size wins, once fetched or as stated.
    const own: [number, number] | null = tr?.width && tr.height ? [tr.width, tr.height] : a.width && a.height ? [a.width, a.height] : null;
    if (thumb[0] && thumb[1] && Math.max(...thumb) >= WIRE_MAX && (!own || sameShape(thumb, own))) return thumb;
    if (tr?.width && tr.height) return [tr.width, tr.height];
    // Before that, the original's size the sender stated (XEP-0446), else
    // a small thumbnail's shape at the full box: a 32-pixel preview (a
    // never_plain share's, Telegram-style) stands for a photograph, and is
    // drawn blurred at the size the picture will take.
    if (a.width && a.height) return [a.width, a.height];
    if (thumb[0] && thumb[1] && inlineThumb(a.thumb)) {
        const k = Math.ceil(WIRE_MAX / Math.max(...thumb));
        return [thumb[0] * k, thumb[1] * k];
    }
    return thumb;
}

/** Our own picture's size: the thumbnail the row carries, else the page's copy's. */
function ownSize(a: Attachment, shot: LocalShot): [number, number] {
    return a.thumb_width && a.thumb_height ? [a.thumb_width, a.thumb_height] : [shot.width, shot.height];
}

function sizeOf([width, height]: [number, number]): { width: number; height: number } {
    return { width, height };
}

/**
 * A video clip's box: its shape when known (the sender's thumbnail, else the
 * fetched poster), else 16:9, kept between 1:2 and 2:1 so a clip of any
 * shape is a tile its glyph and labels fit in, 320 pixels on the long side.
 * The player letterboxes whatever the shape really is.
 */
export function clipBox(width: number, height: number): string {
    const r = width && height ? Math.min(2, Math.max(0.5, width / height)) : 16 / 9;
    const w = r >= 1 ? THUMB_MAX : Math.round(THUMB_MAX * r);
    return `width: ${w}px; aspect-ratio: ${Math.round(r * 1000) / 1000}`;
}

/** How far along, for a bar that has no total yet to sit beside. */
function percent(t: { loaded: number; total: number }): string {
    if (!t.total) return '';
    return `${Math.min(100, Math.round((t.loaded / t.total) * 100))}%`;
}

function size(bytes: number): string {
    return bytes ? sizeText(bytes) : '';
}

/**
 * The link a right-click or a long press landed on, its href as drawn
 * (linkify.ts `link`, a preview card's too): the message menu's "Copy
 * link" copies that one rather than the first. Read off the event's path,
 * which crosses the card's shadow root.
 */
export function linkAt(e: Event): string | undefined {
    for (const n of e.composedPath()) {
        if (n instanceof HTMLAnchorElement) {
            const href = n.getAttribute('href') ?? '';
            return /^(?:https?|mailto|xmpp|tg):/i.test(href) ? href : undefined;
        }
        if (n instanceof HTMLElement && n.localName === 'aim-message-row') return undefined;
    }
    return undefined;
}

/**
 * Where in the bubble a right-click, a long press or the menu key landed:
 * on a file (`file`, its index, from its box's `data-att`),
 * on the words (`text`), or on neither (`{}`), which is the message's own
 * menu. Read off the event's path, as `linkAt` is.
 */
/** The file whose own tick (`.fpick`) the event landed on, by its place; undefined for none. */
export function filePickAt(e: Event): number | undefined {
    for (const n of e.composedPath()) {
        if (!(n instanceof HTMLElement)) continue;
        if (n.localName === 'aim-message-row') break;
        const at = n.dataset.pick;
        if (at !== undefined && /^\d+$/.test(at)) return Number(at);
    }
    return undefined;
}

export function scopeAt(e: Event): MenuScope {
    for (const n of e.composedPath()) {
        if (!(n instanceof HTMLElement)) continue;
        if (n.localName === 'aim-message-row') break;
        const at = n.dataset.att;
        if (at !== undefined && /^\d+$/.test(at)) return { file: Number(at) };
        if (n.classList.contains('body')) return { text: true };
    }
    return {};
}

/**
 * Whether a double click landed where the fast reply stays out: on the
 * message's words (in a `.body`, where it picks a word; `words` says
 * whether the point is on them rather than on the blank beside a line),
 * the quote (a click there goes to the quoted message), a file
 * (`data-att`, a click opens it), a sticker (a click opens its pack),
 * or anything that is a control of its own: a link, a button, a field, a
 * player, something focusable or one that keeps its own gesture. Read off
 * the event's path up to the row.
 */
export function fastReplyRefused(path: readonly EventTarget[], stop: EventTarget, words: (body: HTMLElement) => boolean): boolean {
    for (const n of path) {
        if (n === stop) return false;
        if (!(n instanceof HTMLElement)) continue;
        if (n.localName === 'aim-message-row') return false;
        if (n.classList.contains('body')) return words(n);
        if (n.classList.contains('quote') || n.classList.contains('sticker-pic')) return true;
        if (n.dataset.att !== undefined || n.hasAttribute('data-own-swipe')) return true;
        if (/^(A|BUTTON|INPUT|TEXTAREA|SELECT|AUDIO|VIDEO|LABEL)$/.test(n.tagName) || n.isContentEditable) return true;
        if (n.hasAttribute('tabindex') || n.getAttribute('role') === 'button') return true;
    }
    return false;
}

/** How far past a glyph's box a point still counts as on it, in CSS pixels: a slip of the pointer, the gap between lines. */
const WORD_SLACK_PX = 3;

/**
 * Whether a point is on the words: inside one of their boxes, give or
 * take WORD_SLACK_PX. Each box is a run of a line (wordBoxes). No box at
 * all (an engine that laid nothing out) is words: the double click is
 * left to pick a word.
 */
export function onWords(boxes: Iterable<{ left: number; right: number; top: number; bottom: number; width: number; height: number }>, x: number, y: number): boolean {
    let any = false;
    for (const b of boxes) {
        if (!b.width && !b.height) continue;
        any = true;
        if (x >= b.left - WORD_SLACK_PX && x <= b.right + WORD_SLACK_PX && y >= b.top - WORD_SLACK_PX && y <= b.bottom + WORD_SLACK_PX) return true;
    }
    return !any;
}

/**
 * The boxes the words of a message's text take on screen: one per line
 * of each text run (a Range's client rects), and those of a picture among
 * them (a custom emoji). Read only on a double click, over one message.
 */
export function* wordBoxes(body: HTMLElement): Generator<DOMRect> {
    const walk = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    const range = body.ownerDocument.createRange();
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (n instanceof Text) {
            if (!n.data.trim()) continue;
            range.selectNodeContents(n);
            yield* range.getClientRects();
        } else if (n instanceof HTMLImageElement) yield n.getBoundingClientRect();
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-message-row': AimMessageRow;
    }
}

/** A tap on a button of a file's ring (cancel, retry, start over): the ring's, not the file's. */
function ringButton(e: Event): boolean {
    return e.composedPath().some((n) => n instanceof HTMLButtonElement);
}

/** Our own file the backend was to upload, still only on its path (no url, not a direct one). */
export function isLocalUpload(m: Message): boolean {
    if (!m.is_outgoing) return false;
    const a = messageAttachments(m)[0];
    return !!a && !!a.path && !a.url && !(a.p2p === true || a.p2p === 1);
}

/** "no usable recipients for JID: ...": their keys await a decision, or (the group) none is trusted. */
const NO_TRUSTED_KEY = /\bno usable recipients for \S+: (?:.*\bawaits? a trust decision\b|(none of its devices is trusted))/;

/** Megolm's, where a device of theirs was verified and is gone: "no device of @a:b is trusted; verify or trust one, then send again" (libtacky since 1.5-rc10; the line read as sent before). */
const NO_DEVICE = /^no device of .+ is trusted;/;

/** Whether the message failed as no device that could read it is trusted: of fail_reason `matrix`, libtacky's words alone tell it. */
export function noDeviceTrusted(m: Message): boolean {
    return m.fail_reason === 'matrix' && NO_DEVICE.test(m.error ?? '');
}

/**
 * libtacky's words for a failed send (`Message.error`), in the
 * reader's language where they are a case it names, else as they are: whatever refused
 * the send said something, and that is better than nothing.
 */
export function sendErrorText(error: string): string {
    if (limitFromError(error)) return t('Too long for your server');
    const tooLarge = tooLargeText(error);
    if (tooLarge) return tooLarge;
    if (error === 'no upload service advertised by server') return t('Your server takes no file uploads');
    // OMEMO with nobody to encrypt to, for their keys' trust (libtacky 1.4.0).
    const untrusted = NO_TRUSTED_KEY.exec(error);
    if (untrusted) return untrusted[1] ? t('Not sent: you trust none of their devices') : t('Not sent: their keys wait for your decision');
    if (error === 'interrupted by a restart') return t('The upload was cut off when the app closed');
    // The file, or the copy the backend staged of it, could not be opened
    // (`file not readable`): plain words, never
    // the path. A file truly gone shows the row's
    // own "no longer on this device" line instead (`goneFiles`).
    if (/\bnot readable\b/.test(error)) return t('The file could not be read. Try sending it again');
    if (/^upload service discovery failed\b/.test(error)) return t('Your server did not answer the upload request. Try again');
    if (error === 'timeout') return t('The upload stalled. Try again');
    // `resend -plaintext` refused in a MUX channel (libtacky 1.3.0, FR13 A1): the service takes no clear text.
    if (error === 'a channel takes no message without encryption') return t('A channel takes encrypted messages only');
    // The chat was switched to encryption, or from it, while the file was on its way (libtacky 1.5).
    if (/^the (chat|room) is encrypted now, and the files? (was|were) uploaded without encryption\b/.test(error)) return t('Not sent: the file was uploaded unencrypted');
    if (/^the chat is encrypted now, and the file is not on this device\b/.test(error)) return t('Not sent: the file is no longer on this device');
    if (/^the (chat|room) is encrypted now\b/.test(error)) return t('Not sent: the chat is encrypted now. Send it again');
    // Matrix's (fail_reason `matrix`): the line was made before the chat was known as encrypted, or the gateway never said which it is.
    const off = sealedOffWords(error);
    if (off) return off;
    if (NO_DEVICE.test(error)) return t('Not sent: you trust none of their devices');
    if (/^this chat is encrypted: a message made for it in the clear\b/.test(error)) return t('Not sent: the chat is encrypted now. Send it again');
    if (/^the gateway did not say whether this chat is encrypted\b/.test(error)) return t('Not sent: the Matrix gateway did not answer');
    if (error === 'the chat is not encrypted: nothing was sent') return t('Not sent: the chat is not encrypted');
    // `resend -plaintext` of a row with a sealed file (libtacky 1.5.0).
    if (error === 'an encrypted file is not sent without encryption') return t('An encrypted file is not sent without encryption');
    return withoutPaths(error);
}

/**
 * A file over its upload service's limit, in the words the owner asked
 * for (2026-12-05): "Too large: 200 MB, the server allows 100 MB". From
 * libtacky's `file exceeds server limit (SIZE > MAX)` (its check against
 * the advertised max-file-size, before any slot; the page's own, `limitError`),
 * the gateway's `file exceeds gateway limit (SIZE > MAX)`, a slot refused
 * with XEP-0363's `file-too-large`, and a PUT the front refused with 413.
 * '' for anything else.
 */
export function tooLargeText(error: string): string {
    const limit = /\bfile exceeds (server|gateway) limit(?: \((\d+) > (\d+)\))?/.exec(error);
    if (limit) {
        const [, who, got, max] = limit;
        if (!max) return who === 'gateway' ? t('Too large for the gateway') : t('Too large for your server');
        const words = { size: shortSize(Number(got)), max: shortSize(Number(max)) };
        return who === 'gateway' ? t('Too large: {size}, the gateway allows {max}', words) : t('Too large: {size}, the server allows {max}', words);
    }
    // A Delta Chat contact's file is a part of its mail (libtacky's {CHATMAIL REFUSED too-large}).
    const mail = /\ba file in a mail is at most (\d+) MiB\b/.exec(error);
    if (mail) return t('Too large: the gateway allows {max}', { max: shortSize(Number(mail[1]) * 1024 * 1024) });
    const slot = /\bslot refused: file-too-large(?: max-file-size=(\d+))?/.exec(error);
    if (slot) return slot[1] ? t('Too large: the server allows {max}', { max: shortSize(Number(slot[1])) }) : t('Too large for your server');
    if (/^PUT status=\S+ code=413\b/.test(error) || /\banswered 413\b/.test(error) || /\b413\b.*Payload Too Large|Request Entity Too Large/i.test(error)) return t('Too large for your server');
    return '';
}

/** `error` with any absolute path on this device cut down to its file name: a raw path means nothing to the reader. */
function withoutPaths(error: string): string {
    // Not inside a url ("https://host/x"): a path starts after a space, a
    // colon and a space, or the start, never after a letter, a colon or a slash.
    return error.replace(/(?<![\w:/\\])(?:[A-Za-z]:\\|\/)(?:[^\s/\\:]+[/\\])+([^\s/\\:]+)/g, '$1');
}

/** The words for a failure code when tacky gave none of its own. */
export function failReasonText(reason: string | undefined): string {
    switch (reason) {
        case 'upload':
            return t('Upload failed');
        case 'cancelled':
            // A file whose upload or direct transfer the user stopped.
            return t('Cancelled');
        case 'encrypt':
            return t('Could not encrypt');
        case 'not_encrypted':
            // To go encrypted or not at all, and the chat is not (libtacky since 1.5-rc10; `upload` before).
            return t('Not sent: the chat is not encrypted');
        case 'openpgp':
            // An OpenPGP message with no key to encrypt it to.
            return t('Not sent: a key is missing');
        case 'key':
            // A Delta Chat contact's key, whose invite exchange never ended.
            return t('Not sent: their key did not come');
        case 'room_unknown':
            // A room this device has not heard yet said nothing in time (libtacky 1.4.5).
            return roomSilentLine();
        case 'policy-violation':
            return t('The server refused it');
        case 'too-large':
            return t('Too long for your server');
        case 'delivery':
            return t('Could not deliver');
        case 'blocked':
            // XEP-0191 §3.5: the server refused it, as we block the contact.
            return t('Not sent: you blocked this contact');
        case 'declined':
            // The contact refused the file itself, not the transport: nothing
            // falls back to an upload.
            return t('Declined by the contact');
        case 'matrix':
            // An encrypted Matrix chat's, which nothing here could encrypt.
            return t('Could not encrypt');
        case 'mtproto':
            // A Telegram secret chat's message the gateway did not take; Retry sends it again.
            return t('Not sent: the Telegram gateway did not take it');
        case 'otr':
            // An OTR secret chat's message its session could not carry (not encrypted, or secret chats off).
            return t('Not sent: the secret chat is not encrypted');
        case 'not-in-room':
            // A room's private message: the room takes one from its occupants only, and joining it failed.
            return t('Not sent: you are not in this room');
        case 'identity_changed':
            // Megolm: everybody who could read it has another identity than the one verified, and the user has not decided yet.
            return t('Not sent: their identity changed');
        case 'otr_fingerprint_changed':
            // Held: the peer's key changed and the user has not looked at the new one yet.
            return t('Not sent: their key changed');
        default:
            return t('Not sent');
    }
}

/**
 * An incoming direct file's row that is the sender's announcement (it came
 * as a message, so it has a stanza's ids), not an offer this device holds:
 * the sender announces only once a device took the file, so another device
 * of ours received it.
 */
function receivedElsewhere(m: Message): boolean {
    return !m.is_outgoing && !!(m.origin_id || m.server_id);
}

/** A direct file that is not here: why, or where it is. */
function endedText(state: string, received = false): string {
    switch (state) {
        case 'expired':
            return t('Offer expired');
        case 'declined':
            return t('Declined');
        case 'cancelled':
            return t('Cancelled');
        case 'failed':
            return t('Transfer failed');
        default:
            return received ? t('Received on another device') : t('Sent directly to another device');
    }
}

/** How a transfer is travelling, for the label beside its progress. */
export function transportText(transport: string): string {
    switch (transport) {
        case 'p2p':
            return t('direct');
        case 'socks5':
            // XEP-0065: straight to the device, or through the server's
            // proxy when neither side can reach the other; the update does
            // not say which.
            return t('direct or relayed');
        case 'ibb':
            return t('direct, in-band');
        case 'http':
            return t('via server');
        default:
            return '';
    }
}

/** The device part of a full JID, or the whole thing when it has none. */
function resourceOf(jid: string): string {
    const slash = jid.indexOf('/');
    return slash < 0 ? jid : jid.slice(slash + 1);
}

/**
 * Open a message's history (its kept revisions) where this build has that
 * window, the `message-history` sheet; nothing otherwise. The row is named
 * by its key (`message-key.ts`), the sheet's `messageKey`; an end by a timer
 * reads as disappeared.
 */
export function openMessageHistory(store: Store, acc: string, chat: string, key: MsgKey, disappeared = false): void {
    if (sheetRenderer('message-history')) store.ui.open('message-history', { acc, chat, messageKey: key, disappeared });
}

/**
 * The bell-off by a quiet message's time (https://ns.another.im/silent/0): ours sent
 * without sound, or theirs that came so. Monochrome, in the meta line's
 * colour, as the pin.
 */
export function silentMark() {
    return html`<span class="silent" title=${t('Sent without sound')} aria-label=${t('Sent without sound')}>${icon('notificationsOff', 12)}</span>`;
}

type Reaction = Message['reactions'][string];

/** One who reacted: their face and name, their emoji, and whether it went in the clear on an encrypted message. */
type Reactor = SeenFace & { emojis: string[]; clear?: boolean };

/** Their name, and that theirs is not encrypted. */
function reactorWords(p: Reactor): string {
    return p.clear ? `${p.name} (${t('Not end-to-end encrypted')})` : p.name;
}

const NO_REACTOR_NAMES: Readonly<Record<string, string>> = {};

/** The most faces a 1:1 chip shows: two people, and a third for a self chat's odd row. */
const MAX_FACES = 3;

/**
 * A message's reactions as kinds, the most given first and, on a tie, in
 * the order they came: the folded pill shows the first.
 */
export function reactionKinds(reactions: Message['reactions'] | undefined): Array<[string, Reaction]> {
    return Object.entries(reactions ?? {})
        .filter(([, r]) => r.reactors.length > 0)
        .map((e, i) => [e, i] as const)
        .sort((a, b) => b[0][1].reactors.length - a[0][1].reactors.length || a[1] - b[1])
        .map(([e]) => e);
}
