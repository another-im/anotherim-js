import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { trayTappable, type QueuedFile } from '../state/drafts.js';
import { cloudText } from '../state/draft-files.js';
import type { PictureEdit } from '../state/picture-edit.js';
import type { StageView } from '../state/staging.js';
import type { SendHold } from '../state/offline-send.js';
import type { ChatRef } from '../state/store.js';
import { matchCommands, type SlashCommand } from '../state/bot-commands.js';
import type { LinkMetadata, PreviewKind } from '../protocol/model.js';
import type { Mention } from '../protocol/generated/api.js';
import { safeImage } from './rows/link-card.js';
import { sharedStyles } from './shared-styles.js';
import { icon, KIND_ICON } from './icon.js';
import { onPhoneLock } from '../state/phone-lock.js';
import { VIDEO_NOTE_MAX_MS, VoiceRecorder, type NoteDevices, type NoteKind, type Recording } from '../state/voice-recorder.js';
import { t } from '../i18n/index.js';
import { onDismissLayer } from '../state/shell.js';
import { cssPerWindowPx } from '../state/scale.js';
import { isLong, utf8Length } from '../state/long-message.js';
import { droppedFiles } from '../state/file-drop.js';
import {
    applyPick,
    chipRuns,
    chipsAfterEdit,
    everyoneMatches,
    filterCandidates,
    mentionQuery,
    mentionsIn,
    plainNickBody,
    type MentionChip,
    EVERYONE_TOKEN,
    type MentionCandidate,
    type MentionQuery,
    type MentionSource,
    type TypedPeople,
} from '../state/mentions.js';
import './avatar.js';
import { duration, sizeText } from './format.js';

/** One line of the @-picker: someone in the room, or the whole room. */
/** How many of the room's absent the @ picker lists for one query. */
export const PICKER_ABSENT_MAX = 20;
/** How many of those in the room the @ picker lists for one query: typing narrows a big room's. */
export const PICKER_HERE_MAX = 50;

interface PickerEntry {
    nick: string;
    who?: MentionCandidate;
    everyone?: boolean;
}

/** A member's rank by their affiliation, '' for no more than a member. */
function rankHint(affiliation = ''): string {
    if (affiliation === 'owner') return t('Owner');
    if (affiliation === 'admin') return t('Admin');
    return '';
}

/** The role a picker line names beside the nick; a participant, the usual, names none. */
function roleHint(role = ''): string {
    if (role === 'moderator') return t('Moderator');
    if (role === 'visitor') return t('Visitor');
    return '';
}

/** The strip over the field: what is being answered, or that an edit is up. */
export interface ComposerBanner {
    title: string;
    /** One line of the target: the message answered, or the one being edited as it stands. */
    body: string;
    /** The target's media kind, whose glyph goes ahead of `body`; '' or absent for words. */
    kind?: PreviewKind;
    /** What the cancel button says to a screen reader. */
    cancel: string;
    /**
     * A forward waiting for its comment (state/forward.ts): Telegram's
     * forward arrow in place of the accent bar, and `thumb`, the picture
     * of the media forwarded, ahead of the words.
     */
    forward?: boolean;
    thumb?: string;
    /** A second line, of a forward into a room: under which name its author goes there (state/forward-names.ts). */
    note?: string;
    /** Set: the words are a button, titled so, that goes to the target (`banner-goto`). */
    goto?: string;
}

/**
 * The message input. Enter sends, Shift+Enter breaks a line, and the box grows
 * with the text up to a cap -- the same bargain every chat client makes and the
 * one Converse's `message-form` makes too, and a desktop's way. With
 * `newlineEnter` (a phone or a tablet, state/preferences.ts `mobileEnter`)
 * it is the other way round: Enter only ever breaks the line, and
 * Shift+Enter, Ctrl+Enter (Cmd+Enter) or the Send button sends. With
 * `doubleEnter` (`ENTER_MODE` 1, "Send with a double Enter") Enter breaks
 * the line instead and arms the send, and a second Enter straight after
 * sends, as anotherim-tui's compose mode does.
 *
 * It sends a `compose` event and clears; it never talks to the backend, so a
 * send that fails is reported on the message row where the failure is, not
 * here where the text is already gone.
 *
 * The draft itself lives with the chat (`state/drafts.ts`), so `value` seeds
 * the field and `draft-input` reports every change back -- seeded rather than
 * bound, as `ChatPage.qml` does it, so typing never fights a binding. Over the
 * field sit the reply-or-edit banner and the tray of queued files. The OMEMO
 * padlock is the chat header's (chat-view.ts), before the call button.
 *
 * Files arrive three ways, and all three end in the same `attach` event:
 *
 * - the paperclip, which is the one a reader looks for;
 * - **paste**, which is how a screenshot gets into a chat and is the reason
 *   the clipboard is read for files before it is read for text;
 * - drop, anywhere on the composer.
 *
 * Nothing is read here: a `File` is passed along as it is, and the upload
 * happens in `state/uploads.ts` where it can report progress.
 */
/** A tap shorter than this switches the record button's mode; held longer, it records. */
const HOLD_MS = 250;
/** Send held this long opens its menu (Send without sound, Send as spoiler…), as a message row's long press does. */
export const LONG_PRESS_MS = 500;

/**
 * What the Send button's menu was opened with (`send-menu`): where, and the
 * send itself with its options, which the host calls with what was picked.
 * `send` sends what the field and the tray hold then, its mentions
 * included, exactly as Send would.
 */
/** What the Send button's menu adds to a send: no sound, a spoiler (XEP-0382) with its hint, the pictures as files with all their data. */
export interface SendExtras {
    silent?: boolean;
    spoiler?: boolean;
    spoilerHint?: string;
    original?: boolean;
}

/** The extras a `compose` event carries, each only when set. */
function sendExtras(o: SendExtras): SendExtras {
    return {
        ...(o.silent ? { silent: true } : {}),
        ...(o.original ? { original: true } : {}),
        ...(o.spoiler ? { spoiler: true, ...(o.spoilerHint?.trim() ? { spoilerHint: o.spoilerHint.trim() } : {}) } : {}),
    };
}

/** `voice-note`, `video-note`: what was recorded, and the chat it was begun in. */
export interface NoteDetail extends Recording {
    to: ChatRef | null;
}

const sameRef = (a: ChatRef | null, b: ChatRef | null) => a?.acc === b?.acc && a?.jid === b?.jid;

export interface SendMenuDetail {
    x: number;
    y: number;
    send: (opts: SendExtras) => void;
}
/** How far up a held press slides to lock the recording, and how far left to throw it away. */
const LOCK_PX = 56;
const CANCEL_PX = 96;

/** A recording under way: since when, how loud, whether it is locked, how far towards the lock. */
interface Rec {
    since: number;
    level: number;
    locked: boolean;
    /** 0..1 of the way up to the lock, for the hint over the button. */
    lift: number;
    kind: NoteKind;
    /** When the engine ended it by itself; the note so far waits for Send or Cancel. */
    ended?: number;
}

const MODE_KEY = 'anotherim.composer.recordMode';

function storedMode(): NoteKind {
    try {
        return globalThis.localStorage?.getItem(MODE_KEY) === 'video' ? 'video' : 'voice';
    } catch {
        return 'voice';
    }
}

function storeMode(mode: NoteKind): void {
    try {
        globalThis.localStorage?.setItem(MODE_KEY, mode);
    } catch {
        // Not remembered; the button still switches.
    }
}

/** What the composer's round button does now. */
export interface ComposerButtonInput {
    draft: string;
    /** Files queued to go with the next send. */
    tray: number;
    editing: boolean;
    /** A recorder exists here (`canRecord`). */
    recorder: boolean;
    disabled: boolean;
}

/**
 * Send, or record a note: the record button while there is nothing to send
 * -- an empty field (spaces count as empty) and no file queued -- and Send as
 * soon as a character is typed or a file is attached; back to the record
 * button when the field is emptied again. An edit always has Send (there is
 * no note to record into a correction), as has a composer that cannot
 * record or is disabled.
 */
export function composerAction(i: ComposerButtonInput): 'send' | 'record' {
    const canSend = !!i.draft.trim() || (i.tray > 0 && !i.editing);
    return i.recorder && !i.editing && !canSend && !i.disabled ? 'record' : 'send';
}

/** The most lines the field grows to before it scrolls within itself (`composerCap`). */
export const COMPOSER_MAX_LINES = 8;

/** The share of the visible page, the keyboard's room left out, the field grows to at the most (`composerCap`). */
export const COMPOSER_MAX_SHARE = 0.4;

/**
 * How tall the words' place in the strip may grow, in CSS pixels: eight
 * lines, or 40 % of what is visible of the page, whichever is less, and
 * never less than one line. Past it the field scrolls within itself, as
 * Telegram's and Signal's do. Eight lines are a paragraph on a desktop or a
 * phone held without the keyboard; with the keyboard up a phone has some
 * 300-400px to show, and 40 % of it keeps the feed above the field at least
 * as tall as the field. `line` is the field's line height, `chrome` its
 * padding and border, `visible` the visual viewport's height (the page
 * itself where the on-screen keyboard resizes it).
 */
export function composerCap(line: number, chrome: number, visible: number): number {
    const lines = COMPOSER_MAX_LINES * line + chrome;
    const share = visible > 0 ? Math.floor(visible * COMPOSER_MAX_SHARE) : lines;
    return Math.max(line + chrome, Math.min(lines, share));
}

@customElement('aim-composer')
export class AimComposer extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* 5px above and below the 40px strip. */
            :host {
                display: block;
                position: relative;
                min-height: var(--footer-height);
                padding: 5px var(--gutter);
                background: var(--surface);
                border-top: var(--hairline-width) solid var(--hairline);
            }

            /* Telegram Desktop's bar: one flat strip in the bar's own
               --surface, no field box, no border and no rounding. The
               paperclip at the far left, the words filling the middle,
               then the stickers and the mic or Send at the right, all dim
               glyphs but Send's accent plane. The strip reaches 8px from
               the bar's edges (the gutter is for the banners above), and
               every button is 40px on the strip's bottom line, so words
               grown to several lines keep them by the last one. No border
               lights up on focus: an accent border blinks with the caret
               in WebKitGTK; with no border there is nothing to blink. */
            form {
                display: flex;
                align-items: flex-end;
                margin: 0 calc(8px - var(--gutter));
            }

            /* The strip is a layout boundary: sized by #fit() rather than by
               its content (the buttons' 40px line at the least), with its
               layout contained. Without GL, WebKitGTK repainted the whole
               window for every key typed into the field otherwise, the
               chat's wallpaper and the chat list most of it (4K: about
               140 ms and 58 % of a core in the web process per key; 13 ms
               and 18 % now). */
            form {
                contain: size layout;
                min-height: 40px;
            }

            /* The words' place in the strip: the flex item, and the box
               #fit() sizes. The field itself is laid out of the flow, filling
               it, so a key's layout stays in the field (WebKit makes a text
               field a layout boundary only where it is no flex item): with
               the strip's containment, a key at 4K costs WebKitGTK without
               GL 13 ms instead of 34 with the containment alone. */
            /* Who sends, among several accounts: the account's picture, as
               Telegram's "send as" (the user, 2026-11-30), ringed in the
               account's colour; on the strip's bottom line as its buttons. */
            .sender-face {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                padding: 0;
                border: 0;
                border-radius: 50%;
                background: none;
                --size: 30px;
            }

            .sender-face aim-avatar {
                border-radius: 50%;
                box-shadow: 0 0 0 2px var(--acct, transparent);
            }

            button.sender-face {
                cursor: pointer;
            }

            /* On a hover only: the bar paints nothing for the focus (composer-focus.test.ts). */
            button.sender-face:hover aim-avatar {
                box-shadow: 0 0 0 2px var(--acct, var(--accent)), 0 0 0 4px color-mix(in srgb, var(--acct, var(--accent)) 35%, transparent);
            }

            .words {
                position: relative;
                flex: 1;
                min-width: 0;
                min-height: 40px;
                /* Never taller than the strip: the cap is #fit()'s
                   (composerCap), in pixels, for the strip and the place
                   alike. A max-height of 40vh here once let the place grow
                   past the strip when the keyboard went down and the
                   page's height came back (the user's phone, 2026-11-17):
                   the words were drawn over the feed. */
                max-height: 100%;
            }

            .words[hidden] {
                display: none;
            }

            /* border-box, and #fit() measures the same way whether the box
               is empty or not: the box once grew 2px on the first keystroke,
               because the empty box was its min-height while a typed line
               was scrollHeight (padding, no border) plus the border. */
            /* The field and the chips' layer under it (#marks) lay the same
               words out alike, line for line, or the caret and the words
               drawn apart: the caret dropped to a second line while the
               words stood on one (#242, rc4, Fira Sans). So every metric
               that places a glyph or a line break is set here, once, for
               both: the box, the padding, the font (the textarea's own
               defaults reset letter- and word-spacing, which a div would
               inherit), the wrapping. A chip changes only its colours. */
            textarea,
            .marks {
                position: absolute;
                inset: 0;
                box-sizing: border-box;
                margin: 0;
                border: 0;
                padding: 10px 8px;
                /* The line-height after the font: the shorthand resets it,
                   and declared before it the 20px was lost to the page's
                   1.45 (20.3px), so the field was 42.297px tall and its
                   lines fractional; then #fit()'s whole-pixel scrollHeight
                   left the empty box 0.3px short of its own line, and the
                   box, its caret and its border sat between device pixels.
                   The user (2026-10-21, 100 %) saw a light line along the
                   bottom of the empty, focused field while the caret
                   blinked. */
                font: inherit;
                line-height: 20px;
                letter-spacing: normal;
                word-spacing: normal;
                text-transform: none;
                text-indent: 0;
                text-align: start;
                text-rendering: auto;
                font-kerning: auto;
                font-variant-ligatures: normal;
                font-feature-settings: normal;
                white-space: pre-wrap;
                overflow-wrap: break-word;
                word-break: normal;
                line-break: auto;
                hyphens: manual;
                tab-size: 8;
                color: var(--text-primary);
            }

            /* The words in the strip: no border, no rounding and no fill of
               their own. 10px above and below a 20px line make the empty
               field the buttons' 40px. */
            textarea {
                width: 100%;
                height: 100%;
                border-radius: 0;
                background: transparent;
                resize: none;
                /* Not a scroller while the words fit, which #fit() sees to:
                   only past the cap (composerCap) does the field scroll (.scrolls). The
                   words wrap, so nothing is ever to be scrolled to sideways,
                   yet under the interface scale's zoom WebKitGTK lays the
                   field out a pixel wider than its box at many widths (an
                   empty one too, 385 of 384 at 125 %), and a placeholder far
                   wider (531px of scroll in a 430px field at 125 %): that
                   drew a horizontal scrollbar under the empty field
                   (overflow-x: auto, the user, 2026-10-16), and left as a
                   scroller it drew a light line along the bottom of the
                   empty, focused field while the caret blinked (overflow-y:
                   auto, the user, 2026-10-21). */
                overflow: hidden;
            }

            textarea.scrolls {
                overflow-y: auto;
            }

            /* The chips under the words (#marks), the field's own words
               transparent over them (its caret not). */
            .marks {
                overflow: hidden;
                pointer-events: none;
            }

            textarea.chipped {
                color: transparent;
                caret-color: var(--text-primary);
            }

            .marks.scrolls {
                overflow-y: scroll;
            }

            /* Colours only: a weight, a spacing or a padding here would move
               the words after the chip off the field's. */
            .marks .chip {
                color: var(--accent-strong);
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                border-radius: 4px;
                font: inherit;
                letter-spacing: inherit;
                word-spacing: inherit;
                margin: 0;
                padding: 0;
                border: 0;
            }

            textarea[hidden] {
                display: none;
            }

            /* One line, cut with an ellipsis where the field is narrower
               than the words: WebKit lays a placeholder out unwrapped, and
               it was clipped mid-letter in a narrow field. */
            textarea::placeholder {
                color: var(--text-dim);
                opacity: 1;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* A phone under a large interface scale (360px at 125 %, Android's
               default, is a 288px page): the four 40px buttons left the
               words 104px (the UI audit of 2026-10-27, C4). Measured in the
               bar's own pixels, the zoom's: narrow, the buttons are 34px
               and the field's own padding less, which gives the words
               about a third more. The strip is the container: WebKitGTK
               does not let a shadow tree query its own host. */
            form {
                container: composer / inline-size;
            }

            @container composer (max-width: 300px) {
                form > .attach,
                form > .stickers,
                form > .mic {
                    width: 34px;
                    height: 34px;
                    margin: 3px 0;
                }

                form > .send {
                    width: 28px;
                    height: 28px;
                    margin: 6px 3px;
                }

                textarea,
                .marks {
                    padding-inline: 4px;
                }
            }

            textarea:focus,
            textarea:focus-visible {
                border: 0;
                outline: none;
                box-shadow: none;
            }

            /* The strip's buttons, round on hover as the app's other icon
               buttons (.icon-btn): dim glyphs, the primary text colour and
               --menu-hover under them on hover. */
            .attach,
            .stickers,
            .send,
            .mic {
                width: 40px;
                height: 40px;
                border-radius: 50%;
                background: none;
                color: var(--text-dim);
                display: grid;
                place-items: center;
                flex: 0 0 auto;
            }

            .attach:hover,
            .stickers:hover,
            .mic:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            /* Send is the accent's disc with an arrow up (kept from 0.10,
               the owner, 2026-12-14), 4px in from its 40px place. */
            .send {
                width: 32px;
                height: 32px;
                margin: 4px;
                background: var(--accent-fill);
                color: var(--text-on-accent);
            }

            .send:hover {
                background: var(--accent-deep);
            }

            .attach:disabled,
            .stickers:disabled,
            .send:disabled {
                opacity: 0.4;
                cursor: default;
                background: none;
            }

            .send:disabled {
                color: var(--text-dim);
            }

            .attach:disabled:hover,
            .stickers:disabled:hover {
                color: var(--text-dim);
            }

            /* Held while the account is not connected (hold): looks
               inactive, still takes a press, which asks first. */
            .send.held,
            .mic.held:not(.mic--on) {
                opacity: 0.4;
                color: var(--text-dim);
            }

            .send.held {
                background: none;
            }

            .send.held:hover,
            .mic.held:not(.mic--on):hover {
                background: none;
            }

            /* The voice note: the mic in place of Send, and the bar that
               replaces the text box while it records. */
            .mic {
                position: relative;
                touch-action: none;
            }

            /* Recording, the mic is a red disc, Telegram's held button. */
            .mic--on,
            .mic--on:hover {
                background: var(--negative);
                color: var(--text-on-negative);
            }

            /* Over the held button: slide up to here to lock. The strip is
               its containing block (the strip's layout containment), and
               the strip stands 8px in from the bar's sides and 5px over its
               bottom: so the hint stands where it did against the bar. */
            .lock-hint {
                position: absolute;
                right: calc(var(--gutter) - 8px);
                bottom: calc(55px + var(--lift, 0) * 24px);
                width: 40px;
                padding: 6px 0;
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 2px;
                border-radius: 20px;
                background: var(--surface);
                box-shadow: var(--shadow-raised);
                color: var(--text-dim);
                pointer-events: none;
            }

            /* The camera while a video note records, round as it will be sent. */
            .circle {
                position: absolute;
                right: var(--gutter);
                bottom: calc(100% + 12px);
                width: min(216px, 60vw);
                aspect-ratio: 1;
                pointer-events: none;
                z-index: 2;
            }

            .circle video {
                position: absolute;
                inset: 8px;
                width: calc(100% - 16px);
                height: calc(100% - 16px);
                border-radius: 50%;
                object-fit: cover;
                background: #000;
                box-shadow: var(--shadow-raised);
            }

            /* A mirror, as every front camera shows itself; a back one and the note are not. */
            .circle video.mirrored {
                transform: scaleX(-1);
            }

            /* Switch camera, at the circle's lower left, the one thing in it to press. */
            .circle .flip-camera {
                position: absolute;
                left: 8%;
                bottom: 8%;
                width: 40px;
                height: 40px;
                display: grid;
                place-items: center;
                border: 0;
                border-radius: 50%;
                background: rgb(0 0 0 / 0.55);
                color: #fff;
                cursor: pointer;
                pointer-events: auto;
            }

            .circle-ring {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                transform: rotate(-90deg);
            }

            .circle-ring circle {
                fill: none;
                stroke: var(--negative);
                stroke-width: 4;
                stroke-linecap: round;
            }

            .record-hint {
                margin: 0 var(--gutter) 6px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .mic .ring {
                position: absolute;
                inset: -4px;
                border-radius: 50%;
                border: 3px solid var(--negative);
                opacity: 0.5;
                transform: scale(var(--level, 1));
                pointer-events: none;
            }

            .recording {
                flex: 1;
                min-width: 0;
                display: flex;
                align-items: center;
                gap: 10px;
                min-height: 40px;
                box-sizing: border-box;
                padding: 9px 8px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .recording .dot {
                width: 10px;
                height: 10px;
                border-radius: 50%;
                background: var(--negative);
                flex: 0 0 auto;
            }

            .recording .time {
                color: var(--text-primary);
                font-variant-numeric: tabular-nums;
            }

            .recording .hint {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .voice-error {
                margin: 0 var(--gutter) 6px;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            input[type='file'] {
                display: none;
            }

            .banner {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 0 0 8px;
                margin-bottom: 8px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .banner .bar {
                width: 3px;
                align-self: stretch;
                border-radius: 1.5px;
                background: var(--accent);
                flex: 0 0 auto;
            }

            .banner .text {
                flex: 1;
                min-width: 0;
                display: block;
            }

            /* The words a way to the message: a plain button, no frame of its own. */
            .banner button.text {
                padding: 0;
                border: 0;
                background: none;
                color: inherit;
                font: inherit;
                text-align: left;
                cursor: pointer;
            }

            .banner strong,
            .banner .text > span {
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .banner strong {
                color: var(--accent);
                font-size: var(--font-size-small);
            }

            .banner .text > span {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* A forward waiting for its comment: Telegram Desktop's bar, the
               arrow in the accent where a reply has its stripe, the
               media's picture, the author in the accent over one line. */
            .banner.forward .arrow {
                display: grid;
                place-items: center;
                width: 28px;
                color: var(--accent);
                flex: 0 0 auto;
            }

            .banner.forward .thumb {
                width: 36px;
                height: 36px;
                border-radius: var(--radius-control);
                object-fit: cover;
                flex: 0 0 auto;
            }

            .banner.link-chip .show {
                flex: 0 0 auto;
                align-self: center;
                padding: 4px 8px;
                border: 0;
                border-radius: var(--radius-control);
                background: none;
                color: var(--accent);
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
            }

            .banner.link-chip .show:disabled {
                color: var(--text-dim);
                cursor: default;
            }

            .banner.link-chip .thumb {
                width: 36px;
                height: 36px;
                border-radius: var(--radius-control);
                object-fit: cover;
                flex: 0 0 auto;
            }

            .banner.forward strong {
                color: var(--accent);
            }

            /* A file's kind ahead of its words, as in the chat list. */
            .banner .glyph {
                display: inline-flex;
                vertical-align: -2px;
                margin-right: 3px;
            }

            .x {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                display: grid;
                place-items: center;
                color: var(--text-dim);
                flex: 0 0 auto;
            }

            .x:hover {
                background: var(--menu-hover);
            }

            /* The files waiting for Send, a tile each. */
            .tray {
                display: flex;
                gap: 8px;
                overflow-x: auto;
                padding-bottom: 8px;
                margin-bottom: 8px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .tile {
                position: relative;
                width: 68px;
                height: 68px;
                flex: 0 0 auto;
                border-radius: var(--radius-control);
                background: var(--field);
                overflow: hidden;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 2px;
                padding: 4px;
                color: var(--text-dim);
            }

            /*
             * A tile opens its file as the same file in a message would: a
             * picture, a video or a sound in the viewer (the tray's an album),
             * any other file Open or Save… (views/file-tap.ts).
             */
            .tile .view {
                position: absolute;
                inset: 0;
                padding: 0;
                border: 0;
                background: none;
                cursor: zoom-in;
            }

            .tile .view--file {
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 2px;
                padding: 4px;
                color: inherit;
                cursor: pointer;
            }

            .tile img {
                display: block;
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: cover;
            }

            .tile .name {
                display: block;
                width: 100%;
                font-size: var(--font-size-tiny);
                text-align: center;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .tile .x {
                position: absolute;
                top: 2px;
                right: 2px;
                width: 22px;
                height: 22px;
                background: var(--surface);
                box-shadow: var(--shadow-raised);
            }

            /* Why another device's file is not here: under its name, or along the foot of its picture. */
            .tile .where {
                width: 100%;
                font-size: var(--font-size-tiny);
                line-height: 1.15;
                text-align: center;
                overflow-wrap: anywhere;
                pointer-events: none;
            }

            .tile.cloud .view--file {
                justify-content: flex-end;
                cursor: pointer;
            }

            .tile.cloud .name {
                color: var(--text-primary);
            }

            .tile img ~ .where {
                position: absolute;
                inset: auto 0 0;
                width: auto;
                padding: 2px 3px;
                background: rgb(0 0 0 / 60%);
                color: #fff;
            }

            /* The picture to the phone's editor (Android), under the cross. */
            .tile .edit {
                top: auto;
                bottom: 2px;
                width: 28px;
                height: 28px;
            }

            /* The tile's upload, over the picture: a ring while it goes, a retry when it failed. */
            .tile .up {
                position: absolute;
                inset: 0;
                display: grid;
                place-items: center;
                padding: 0;
                border: 0;
                background: rgb(0 0 0 / 35%);
                color: #fff;
            }

            /* The ring only shows: a tap through it opens the file. */
            .tile span.up {
                pointer-events: none;
            }

            .tile button.up {
                background: rgb(0 0 0 / 50%);
                cursor: pointer;
            }

            .tile .up svg {
                width: 30px;
                height: 30px;
                transform: rotate(-90deg);
                fill: none;
                stroke-width: 3;
            }

            .tile .up .track {
                stroke: rgb(255 255 255 / 30%);
            }

            .tile .up .arc {
                stroke: #fff;
                stroke-linecap: round;
                transition: stroke-dasharray 160ms linear;
            }

            /* The @-picker: a list over the field, as wide as the composer,
               in the surface's colours so it reads in either theme. */
            .picker {
                position: absolute;
                left: var(--gutter);
                right: var(--gutter);
                bottom: calc(100% - 4px);
                z-index: 3;
                max-height: min(264px, 40vh);
                overflow-y: auto;
                margin: 0;
                padding: 4px 0;
                list-style: none;
                background: var(--surface);
                color: var(--text-primary);
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-card);
                box-shadow: var(--shadow-raised);
            }

            .picker li {
                display: flex;
                align-items: center;
                gap: 10px;
                min-height: 40px;
                padding: 4px 12px;
                cursor: pointer;
                user-select: none;
            }

            .picker li[aria-selected='true'] {
                background: var(--menu-hover);
            }

            /* Someone not in the room, offered after those who are. */
            /* The face fades; the nick takes the dim colour, which keeps 4.5:1. */
            .picker li.away aim-avatar {
                opacity: 0.6;
            }

            .picker li.away .nick {
                color: var(--text-dim);
            }

            .picker aim-avatar {
                --size: 28px;
            }

            .picker .all {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                display: grid;
                place-items: center;
                background: var(--accent-fill);
                color: var(--text-on-accent);
                flex: 0 0 auto;
            }

            .picker .nick {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .picker .hint {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                flex: 0 0 auto;
            }

            /* A drop anywhere on the composer counts, so the whole of it says so. */
            :host([dragging]) {
                outline: 2px dashed var(--accent);
                outline-offset: -4px;
            }
        `,
    ];

    /**
     * Who sends, where the user has more than one account: the account's
     * name tinted with its colour (state/account-color.ts); null with one.
     */
    /**
     * Who sends, among several accounts: the account (`acc`) drawn as its picture, as Telegram's
     * "send as". `switchable`: another account has this same chat, so the picture is a button
     * (`sender-pick`, its box in the detail) that lists them.
     */
    @property({ attribute: false }) sender: { label: string; title: string; color: string; acc: string; switchable: boolean } | null = null;

    /** Telegram's words, dim, in the empty field. */
    @property({ type: String }) placeholder = t('Write a message…');

    /** The field's name for a screen reader, where it shows no placeholder (the chat's own, "Message <name>"). */
    @property({ type: String }) label = '';

    @property({ type: Boolean }) disabled = false;

    /**
     * What holds the sends back while the account is not connected
     * (state/offline-send.ts), null when nothing does: Send and the record
     * button are drawn inactive, yet stay pressable and focusable
     * (aria-disabled, not disabled), their title saying why, and a press
     * asks `sendGate` first. `hard` (the account is off) keeps a note from
     * being recorded at all. Typing, the draft and the tray are untouched.
     */
    @property({ attribute: false }) hold: SendHold | null = null;

    /**
     * Asked before a held send goes (`hold`): true lets it go, false keeps
     * the words in the field and throws a recorded note away. Without one a
     * held send goes as ever.
     */
    @property({ attribute: false }) sendGate: (() => Promise<boolean>) | null = null;

    /**
     * Asked before files go -- the tray's at Send, a recorded note -- with
     * how many (state/plain-room-files.ts: a room not end-to-end encrypted):
     * true lets them go, false keeps the words and the tray as they are and
     * throws a recorded note away. After `sendGate`, when both ask.
     */
    @property({ attribute: false }) fileGate: ((count: number, note?: boolean) => Promise<boolean>) | null = null;

    /** The chat the field stands under. One composer serves every chat: a note goes to the one it was begun in. */
    @property({ attribute: false }) chatRef: ChatRef | null = null;

    /**
     * The chat's draft, which seeds the field whenever it changes from
     * outside; typing keeps it in step, so the host can bind it with
     * `live()` and leave itself undrawn while the words come.
     */
    @property({ type: String }) value = '';

    /**
     * Past this many bytes of UTF-8, or LONG_CHARS characters, the words
     * are long (state/long-message.ts): Send leaves them in the field and
     * fires `long-compose` (a `MentionsDetail`), so the host can ask how
     * they are to go, and a Cancel there loses nothing. 0, the default,
     * never asks. An edit is never asked about: a correction cannot be
     * split or made a file; "/me" words and a bot's command, which a file
     * would not be, only by their bytes. The event's `until` shuts the field
     * for as long as the promise it is given runs: nothing typed meanwhile
     * is lost, and a second Send does nothing.
     */
    @property({ type: Number }) longAt = 0;

    @property({ attribute: false }) banner: ComposerBanner | null = null;
    /** A line that stays right over the field while writing, '' for none: a channel without encryption (chat-view.ts). A passing hint takes its place. */
    @property({ attribute: false }) note = '';

    /** An edit is up: the tray does not go with it, so only words can send. */
    @property({ type: Boolean }) editing = false;

    /** The field may be sent empty: a caption being edited, which empty is removed. */
    @property({ type: Boolean }) emptySends = false;

    /**
     * A click or a tap on the paperclip opens the file picker, as it always
     * did; a right click (the menu key too) or a press held on it asks for
     * the attach menu (File, Location, Contact; views/attach-menu.ts)
     * through `attach-menu`, where the owner opens the picker with
     * `pickFiles`. Without it the paperclip is the picker alone.
     */
    @property({ type: Boolean }) attachMenu = false;

    /**
     * A bot's commands (state/bot-commands.ts): a "/" button beside the
     * field, and "/" typed at the start of the field, offer them; a pick
     * types "/command " for the words to follow.
     */
    @property({ attribute: false }) commands: SlashCommand[] = [];

    /** The command list while it is up: the lines shown and the one under the keys. */
    @state() private cmdPicker: { entries: SlashCommand[]; active: number } | null = null;

    /** The Media button (emoji, stickers, GIFs), which fires `media` for the owner to open its sheet (the chat view's; a thread pane has none). */
    @property({ type: Boolean }) media = false;

    /** Files waiting to go with the next send. */
    @property({ attribute: false }) tray: QueuedFile[] = [];

    /**
     * Each tile's upload, by its id, where the file went up the moment it
     * was picked (state/staging.ts): a ring while it goes, a retry when it
     * failed, nothing once it is up. A tile with none waits for Send.
     */
    @property({ attribute: false }) staged: Record<string, StageView> = {};
    /** The phone's picture editor (state/picture-edit.ts): a picture it takes has an Edit button, which fires `edit-tray`. Null outside the Android app. */
    @property({ attribute: false }) pictures: PictureEdit | null = null;
    #offPictures: (() => void) | null = null;

    /**
     * The preview the message will carry (Send and show, state/link-previews.ts):
     * a chip over the field, its cross firing `link-preview-dismiss`.
     */
    @property({ attribute: false }) linkPreview: LinkMetadata | null = null;

    /**
     * A link the message may carry a preview of, before any is read (Send and
     * show): a chip with "Show preview" (`link-preview-show`, the one fetch
     * before Send) and the cross. Nothing is fetched while typing.
     */
    @property({ attribute: false }) linkOffer: { url: string; loading: boolean } | null = null;

    /**
     * Enter adds a line and arms the send; the next Enter sends (ENTER_MODE,
     * which the host reads). Off, Enter sends at once.
     */
    @property({ type: Boolean }) doubleEnter = false;

    /**
     * Enter only adds a line; Shift+Enter, Ctrl+Enter (Cmd+Enter on a Mac)
     * and the Send button send (a phone's or a tablet's way, which the host
     * reads). Wins over `doubleEnter`.
     */
    @property({ type: Boolean }) newlineEnter = false;

    /** A first Enter added a line: the next one sends, anything else disarms it. */
    @state() private armed = false;

    /** The field's own words going in (`#insert`): their `input` is not the user's. */
    #inserting = false;

    /** Shift+Enter let the field break the line: that `input` neither arms nor sends. */
    #shiftBreak = false;


    /**
     * A press held on Send, or a right click on it (the menu key too),
     * asks for its menu (`send-menu`, `SendMenuDetail`): the chat's composer
     * offers sending without sound and as a spoiler there. Never in an edit.
     */
    @property({ type: Boolean }) sendMenu = false;

    /** Offer the mic when there is nothing to send and a recorder exists. */
    @property({ type: Boolean }) voice = false;

    /**
     * Words only: no Attach button, and a file pasted or dropped is not
     * taken. A secret chat's (OTR carries text alone, and libtacky refuses
     * the rest rather than send it in the clear).
     */
    @property({ type: Boolean }) textOnly = false;

    /**
     * No files here (a MUX channel keeps them from us): a press on the
     * paperclip opens the attach menu, which says so, not the picker;
     * without a menu there is no paperclip. A file pasted or dropped still
     * goes to the owner, which says why it is not taken.
     */
    @property({ type: Boolean }) noFiles = false;

    /**
     * Where to ask for the clipboard's picture when a paste arrives with
     * neither files nor text: the desktop shell reads its clipboard itself,
     * since WebKitGTK hands a copied screenshot over as nothing at all.
     * A browser has no such source and leaves this null.
     */
    @property({ attribute: false }) clipboardImage: (() => Promise<Uint8Array | null>) | null = null;

    /** Offer a video note beside the voice note: a recorder that takes video. */
    @property({ type: Boolean }) video = false;

    /** The devices to record from, the ones picked for calls; null for the defaults. */
    @property({ attribute: false }) devices: (() => NoteDevices) | null = null;

    /**
     * A room's people, for the @-picker (`state/mentions.ts`); null outside
     * a room, where `@` is only a character.
     */
    @property({ attribute: false }) mentionSource: MentionSource | null = null;

    /** The @-picker while it is up: the `@` it completes, its lines, the one under the keys. */
    @state() private mentionPicker: { q: MentionQuery; entries: PickerEntry[]; active: number } | null = null;

    /**
     * The people picked since the last send, as chips over their nicks in
     * the field (the `@` was only the picker's trigger): drawn under the
     * words (`#marks`), moved by the edits around them, gone when an edit
     * reaches into one; the send makes each a mention.
     */
    @state() private chips: MentionChip[] = [];
    /** Where the edit the next input reports began, as the field said before it (`#onBeforeInput`). */
    #editAt: number | undefined;
    #pickerOff: (() => void) | null = null;

    /** Which note the record button makes, switched by a tap and remembered. */
    @state() private mode: NoteKind = storedMode();

    @state() private rec: Rec | null = null;

    /** A word on how the record button works, after a tap where there is nothing to switch to. */
    @state() private hint = '';

    @state() private voiceError = '';

    #recorder: VoiceRecorder | null = null;
    #tick: ReturnType<typeof setInterval> | undefined;
    #holdTimer: ReturnType<typeof setTimeout> | undefined;

    @state() private draft = '';

    @query('textarea') private area!: HTMLTextAreaElement;

    @query('input[type=file]') private picker!: HTMLInputElement;

    /** Put the caret in the box; the chat view calls this when a chat opens. */
    override focus(): void {
        this.area?.focus();
    }

    /** Nothing typed in the box. */
    get empty(): boolean {
        return (this.area?.value ?? this.draft).trim() === '';
    }

    /** The caret in the box after its last character (the chat view, back from the media viewer). */
    focusAtEnd(): void {
        const el = this.area;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
    }

    /** Where the caret stands in the box, to put it back later (the chat view, across Alt+Tab). */
    caretRange(): [number, number] | null {
        const el = this.area;
        return el ? [el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length] : null;
    }

    /** The caret back in the box at `range`, clamped to the text there now. */
    focusAt(range: [number, number]): void {
        const el = this.area;
        if (!el) return;
        el.focus();
        const n = el.value.length;
        el.setSelectionRange(Math.min(range[0], n), Math.min(range[1], n));
    }

    /**
     * The caret is in the box: on a phone, its keyboard is up. Walked down
     * from the document rather than asked of this shadow root, whose
     * `activeElement` happy-dom cannot answer while the focus is in another
     * shadow tree (a sheet's).
     */
    get hasCaret(): boolean {
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        return !!this.area && el === this.area;
    }

    /**
     * A tap on one of the buttons round the field must not take the focus
     * from it. A phone's keyboard follows the focus, so a tap on Send, a
     * plain `<button>`, would focus the button, blur the field and close the
     * keyboard with every message -- and with nothing left to send the mic
     * takes Send's place, so the focus would fall off the page altogether.
     * The focus moves in `pointerdown`'s default
     * action (`mousedown`'s in an engine that still derives one), and
     * cancelling it leaves the caret where it is; the click comes all the
     * same. The same for the paperclip, the mic and the
     * crosses on the banner and the tray, each a tap mid-sentence.
     */
    #keepCaret = (e: Event) => {
        e.preventDefault();
    };

    // -- the Send button's menu ------------------------------------------

    #sendHold: ReturnType<typeof setTimeout> | undefined;
    /**
     * When the menu opened from a held press (ms), so the click its release
     * makes is not a send; 0 when none. A release the menu's overlay took
     * never clicks here, so the mark goes stale rather than eating a later
     * Send.
     */
    #sendHeldAt = 0;

    #menuAllowed(): boolean {
        if (!this.sendMenu || this.editing || this.disabled) return false;
        return !!this.draft.trim() || this.tray.length > 0;
    }

    #onSendDown = (e: PointerEvent) => {
        this.#keepCaret(e);
        this.#sendHeldAt = 0;
        clearTimeout(this.#sendHold);
        // A mouse's right button is the context menu's, not a hold.
        if (e.button !== 0 || !this.#menuAllowed()) return;
        const x = e.clientX;
        const y = e.clientY;
        this.#sendHold = setTimeout(() => {
            this.#sendHold = undefined;
            this.#sendHeldAt = Date.now();
            this.#openSendMenu(x, y);
        }, LONG_PRESS_MS);
    };

    #onSendUp = () => {
        clearTimeout(this.#sendHold);
        this.#sendHold = undefined;
    };

    /** The release after a hold that opened the menu sends nothing. */
    #onSendClick = (e: Event) => {
        const held = this.#sendHeldAt && Date.now() - this.#sendHeldAt < 3000;
        this.#sendHeldAt = 0;
        if (held) e.preventDefault();
    };

    #onSendContext = (e: MouseEvent) => {
        e.preventDefault();
        clearTimeout(this.#sendHold);
        this.#sendHold = undefined;
        // A touch's long press brings the context menu too: once is enough.
        if ((this.#sendHeldAt && Date.now() - this.#sendHeldAt < 3000) || !this.#menuAllowed()) return;
        let { clientX: x, clientY: y } = e;
        if (!x && !y) {
            // The menu key: under the button.
            const r = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect();
            x = r ? r.left + r.width / 2 : 0;
            y = r ? r.top : 0;
        }
        this.#openSendMenu(x, y);
    };

    #openSendMenu(x: number, y: number) {
        const detail: SendMenuDetail = { x, y, send: (opts) => this.#send(opts) };
        this.#fire('send-menu', detail);
    }

    /**
     * What in the composer holds the focus -- the field, a button reached
     * by Tab, or nothing -- from `focusin` and `focusout` on the form, so a
     * submit knows where it came from without reading the shadow root's
     * `activeElement` (a walk from the document's that a test engine trips
     * on once a focused menu entry has been removed).
     */
    #focused: Element | null = null;

    #onFocusIn = (e: FocusEvent) => {
        this.#focused = e.target as Element;
    };

    #onFocusOut = () => {
        this.#focused = null;
    };

    /**
     * Words in the box and the caret in it: an answer is being written, so
     * the chat view keeps the feed on the newest row (its "following").
     */
    get typing(): boolean {
        return this.hasCaret && this.area.value !== '';
    }

    override willUpdate(changed: PropertyValues<this>) {
        // Another chat's field: the question was over the last one's.
        if (this.shut && changed.has('chatRef') && !sameRef(changed.get('chatRef') ?? null, this.chatRef)) this.shut = null;
        if (changed.has('pictures')) this.#watchPictures();
        if (changed.has('mentionSource') && changed.get('mentionSource')?.room !== this.mentionSource?.room) {
            // Another room: its picks are not this one's people.
            this.chips = [];
            this.#closePicker();
            // Who is here read now (the cheap read), for a typed `@Nick` at the send.
            this.mentionSource?.here?.();
        }
        if ((changed.has('doubleEnter') || changed.has('newlineEnter')) && (!this.doubleEnter || this.newlineEnter)) this.armed = false;
        if (changed.has('value') && this.value !== this.draft) {
            // Words from outside (another chat's draft): no Enter is pending
            // on them, and the chips were the old words'.
            this.armed = false;
            this.chips = [];
            this.draft = this.value;
            // The height follows the new text once it is in the box.
            this.updateComplete.then(() => this.#fit());
        }
    }

    /** The sending account's picture; a button when another account has this chat (`sender-pick`). */
    #senderFace(s: { label: string; title: string; color: string; acc: string; switchable: boolean }) {
        const face = html`<aim-avatar nobadge .acc=${s.acc} .jid=${s.acc} .name=${s.label}></aim-avatar>`;
        if (!s.switchable) return html`<span class="sender-face" title=${s.title} style=${s.color ? `--acct:${s.color}` : nothing}>${face}</span>`;
        return html`<button
            class="sender-face"
            type="button"
            title=${s.title}
            aria-haspopup="menu"
            style=${s.color ? `--acct:${s.color}` : nothing}
            ?disabled=${this.disabled}
            @mousedown=${this.#keepCaret}
            @click=${(e: MouseEvent) => {
                const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
                this.dispatchEvent(new CustomEvent('sender-pick', { detail: { x: box.left, y: box.top }, bubbles: true, composed: true }));
            }}
        >
            ${face}
        </button>`;
    }

    override render() {
        const canSend = !!this.draft.trim() || (this.#goes > 0 && !this.editing) || this.emptySends;
        const mic = !this.emptySends && !this.textOnly && composerAction({
            draft: this.draft,
            tray: this.#goes,
            editing: this.editing,
            recorder: this.voice,
            disabled: this.disabled,
        }) === 'record';
        return html`${this.#banner()} ${this.#linkChip()} ${this.#tray()} ${this.rec ? this.#circle(this.rec) : nothing}
            ${this.voiceError ? html`<p class="voice-error" role="alert">${this.voiceError}</p>` : nothing}
            ${this.hint && !this.voiceError ? html`<p class="record-hint" role="status">${this.hint}</p>` : nothing}
            ${this.armed ? html`<p class="record-hint enter-hint" role="status">${t('Enter again to send')}</p>` : nothing}
            ${this.note && !this.voiceError && !this.hint && !this.armed ? html`<p class="record-hint field-note" role="note">${this.note}</p>` : nothing}
            ${this.#pickerList()} ${this.#commandList()}
            <slot name="popover"></slot>
            <form
            part="composer"
            @submit=${this.#onSubmit}
            @pointerdown=${this.#disarm}
            @focusin=${this.#onFocusIn}
            @focusout=${this.#onFocusOut}
            @dragover=${this.#onDragOver}
            @dragleave=${this.#onDragLeave}
            @drop=${this.#onDrop}
            @pointermove=${this.#onPointerMove}
        >
            <label class="sr-only" for="draft">${t('Message')}</label>
            <input type="file" multiple @change=${this.#onPicked} />
            <slot name="lead"></slot>
            ${this.textOnly || (this.noFiles && !this.attachMenu)
                ? nothing
                : html`<button
                      class="attach"
                      type="button"
                      ?disabled=${this.disabled}
                      title=${t('Attach a file')}
                      aria-haspopup=${this.attachMenu ? 'menu' : nothing}
                      @pointerdown=${this.#onAttachDown}
                      @pointerup=${this.#onAttachUp}
                      @pointerleave=${this.#onAttachUp}
                      @pointercancel=${this.#onAttachUp}
                      @mousedown=${this.#keepCaret}
                      @click=${this.#onAttach}
                      @contextmenu=${this.#onAttachContext}
                  >
                      ${icon('paperclip', 22)}<span class="sr-only">${t('Attach a file')}</span>
                  </button>`}
            ${this.rec ? this.#recordingBar(this.rec) : nothing}
            ${this.sender && !this.rec ? this.#senderFace(this.sender) : nothing}
            <div class="words" ?hidden=${!!this.rec}>${this.#marks()}<textarea
                part="composer-field"
                class=${this.chips.length ? 'chipped' : nothing}
                ?hidden=${!!this.rec}
                id="draft"
                rows="1"
                placeholder=${this.placeholder || nothing}
                aria-label=${this.label || this.placeholder || nothing}
                aria-autocomplete=${this.mentionSource ? 'list' : nothing}
                aria-controls=${this.mentionPicker ? 'mention-picker' : nothing}
                aria-expanded=${this.mentionSource ? (this.mentionPicker ? 'true' : 'false') : nothing}
                aria-activedescendant=${this.mentionPicker ? `mention-${this.mentionPicker.active}` : nothing}
                ?disabled=${this.disabled}
                ?readonly=${!!this.shut}
                .value=${this.draft}
                @beforeinput=${this.#onBeforeInput}
                @input=${this.#onInput}
                @scroll=${this.#onFieldScroll}
                @click=${this.#syncPicker}
                @keyup=${this.#onKeyup}
                @blur=${this.#onBlur}
                @keydown=${this.#onKeydown}
                @paste=${this.#onPaste}
            ></textarea></div>
            ${this.commands.length && !this.rec
                ? html`<button
                      class="stickers commands"
                      type="button"
                      ?disabled=${this.disabled}
                      title=${t('Bot commands')}
                      aria-haspopup="listbox"
                      @pointerdown=${this.#keepCaret}
                      @mousedown=${this.#keepCaret}
                      @click=${this.#toggleCommands}
                  >
                      ${icon('slashCommand', 22)}<span class="sr-only">${t('Bot commands')}</span>
                  </button>`
                : nothing}
            ${this.media && !this.rec
                ? html`<button
                      class="media stickers"
                      type="button"
                      ?disabled=${this.disabled}
                      title=${t('Media')}
                      aria-haspopup="dialog"
                      @pointerdown=${this.#keepCaret}
                      @mousedown=${this.#keepCaret}
                      @click=${() => this.#fire('media', {})}
                  >
                      ${icon('sticker', 22)}<span class="sr-only">${t('Media')}</span>
                  </button>`
                : nothing}
            ${mic || this.rec
                ? this.#micButton()
                : html`<button
                      class="send ${this.hold ? 'held' : ''}"
                      type="submit"
                      ?disabled=${this.disabled || !canSend}
                      title=${this.hold?.why || t('Send')}
                      aria-disabled=${this.hold ? 'true' : nothing}
                      aria-description=${this.hold?.why || nothing}
                      @pointerdown=${this.#onSendDown}
                      @pointerup=${this.#onSendUp}
                      @pointerleave=${this.#onSendUp}
                      @pointercancel=${this.#onSendUp}
                      @mousedown=${this.#keepCaret}
                      @click=${this.#onSendClick}
                      @contextmenu=${this.#onSendContext}
                  >
                      ${icon('arrowUp', 20)}<span class="sr-only">${t('Send')}</span>
                  </button>`}
        </form>`;
    }

    /** The Android back gesture's and the document's Esc's step into the layers below (`#dismissLayer`). */
    #offLayer: (() => void) | null = null;

    /** Drawn again when what the phone can edit changes. */
    #watchPictures(): void {
        this.#offPictures?.();
        this.#offPictures = this.pictures?.subscribe(() => this.requestUpdate()) ?? null;
    }

    override connectedCallback() {
        super.connectedCallback();
        this.#offPhoneLock ??= onPhoneLock(this.#endAtLock);
        this.#watchPictures();
        this.#offLayer ??= onDismissLayer(
            this.#dismissLayer,
            () => this.isConnected && !!(this.rec || this.cmdPicker || this.mentionPicker || this.banner || this.tray.some((f) => !f.cloud)),
        );
        globalThis.addEventListener?.('resize', this.#refit);
        globalThis.visualViewport?.addEventListener('resize', this.#refit);
        if (typeof ResizeObserver !== 'undefined') {
            this.#widthWatch ??= new ResizeObserver((entries) => {
                const w = Math.round(entries[entries.length - 1]?.contentRect.width ?? 0);
                if (w === this.#width) return;
                const first = this.#width < 0;
                this.#width = w;
                if (!first) this.#refit();
            });
            this.#widthWatch.observe(this);
        }
        // Use system fonts swaps the face: the words re-flow without an
        // edit or a resize, so measure again (a face that arrives late is
        // #fit's own to wait for).
        if (typeof MutationObserver !== 'undefined') {
            this.#faceWatch ??= new MutationObserver(this.#refit);
            this.#faceWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-font'] });
        }
    }

    #faceWatch: MutationObserver | undefined;
    #fontWait = false;

    /**
     * One step back out of the composer's own layers, innermost first, the
     * way Esc in the field takes them: a recording (thrown away, as Esc on
     * the button does), the bot commands, the mention list, the reply or
     * edit banner, the attachment tray. The Android back gesture
     * (state/shell.ts) asks the sheets, the menu and the dialog first,
     * then these, and only then closes the chat at a phone's width. The shell's add-account sheet
     * over everything goes first; it registered before this did. False when
     * none was up.
     */
    #dismissLayer = (): boolean => {
        if (!this.isConnected) return false;
        const shell = document.querySelector('aim-app-shell');
        if (shell?.shadowRoot?.querySelector('aim-add-account')) return false;
        if (this.rec) {
            void this.#stopVoice(false);
            return true;
        }
        if (this.cmdPicker) {
            this.cmdPicker = null;
            return true;
        }
        if (this.mentionPicker) {
            this.#closePicker();
            return true;
        }
        if (this.banner) {
            this.#fire('cancel-banner', {});
            return true;
        }
        if (this.#clearTray()) return true;
        return false;
    };

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offPhoneLock?.();
        this.#offPhoneLock = null;
        this.#offPictures?.();
        this.#offPictures = null;
        this.#offLayer?.();
        this.#offLayer = null;
        globalThis.removeEventListener?.('resize', this.#refit);
        globalThis.visualViewport?.removeEventListener('resize', this.#refit);
        this.#widthWatch?.disconnect();
        this.#widthWatch = undefined;
        this.#faceWatch?.disconnect();
        this.#faceWatch = undefined;
        this.#width = -1;
        if (this.#refitFrame) cancelAnimationFrame(this.#refitFrame);
        this.#refitFrame = 0;
        this.#closePicker();
        this.#recorder?.cancel();
        // The recording bar goes with the recorder, should the field come back.
        this.#reset();
    }

    override updated(changed: PropertyValues<this>) {
        super.updated?.(changed);
        // The strip's height is #fit()'s: the recording bar's line, or the words' again.
        const was = changed as Map<PropertyKey, unknown>; // `rec` is private: not in PropertyValues' keys
        if (was.has('rec') && !!was.get('rec') !== !!this.rec) this.#fit();
        // The round preview shows the camera as it records.
        const v = this.shadowRoot?.querySelector<HTMLVideoElement>('.circle video');
        const stream = this.#recorder?.preview ?? null;
        if (v && v.srcObject !== stream) {
            try {
                v.srcObject = stream;
                if (stream) void v.play?.()?.catch(() => undefined);
            } catch {
                // No preview is no reason to stop recording.
            }
        }
    }

    /** The note the record button makes: a voice note, or a video note where one can be recorded. */
    get recordMode(): NoteKind {
        return this.video ? this.mode : 'voice';
    }

    #recordingBar(r: Rec) {
        const video = r.kind === 'video';
        return html`<div class="recording" role="status">
            <span class="dot"></span>
            <span class="time">${duration((r.ended ?? Date.now()) - r.since)}</span>
            <span class="hint"
                >${r.ended ? t('The microphone stopped.') : r.locked
                    ? video
                        ? t('Recording a video message')
                        : t('Recording a voice message')
                    : t('Release to send, slide up to lock, slide away to cancel')}</span
            >
            ${r.locked
                ? html`<button
                      class="btn btn--quiet cancel-rec"
                      type="button"
                      @pointerdown=${this.#keepCaret}
                      @mousedown=${this.#keepCaret}
                      @click=${() => this.#stopVoice(false)}
                  >
                      ${t('Cancel')}
                  </button>`
                : nothing}
        </div>`;
    }

    /** The camera while a video note records: a circle over the composer, with the minute running round it. */
    #circle(r: Rec) {
        if (r.kind !== 'video') return nothing;
        const max = VIDEO_NOTE_MAX_MS;
        const at = Math.min(1, (Date.now() - r.since) / max);
        const c = 2 * Math.PI * 104;
        const recorder = this.#recorder;
        return html`<div class="circle">
            <video class=${recorder?.mirrored === false ? '' : 'mirrored'} muted playsinline autoplay aria-hidden="true"></video>
            <svg viewBox="0 0 216 216" class="circle-ring" aria-hidden="true">
                <circle cx="108" cy="108" r="104" stroke-dasharray=${c} stroke-dashoffset=${c * (1 - at)}></circle>
            </svg>
            ${recorder?.canFlip
                ? html`<button
                      class="flip-camera"
                      type="button"
                      title=${t('Switch camera')}
                      aria-label=${t('Switch camera')}
                      @pointerdown=${this.#keepCaret}
                      @mousedown=${this.#keepCaret}
                      @click=${() => void recorder.flip()}
                  >
                      ${icon('switchCamera', 20)}
                  </button>`
                : nothing}
        </div>`;
    }

    /**
     * The record button, in Send's place while there is nothing to send --
     * Telegram's: a tap switches between a voice note (the mic) and a video
     * note (the camera); hold to record, release to send, slide up to lock
     * the recording and let go, slide away (or Esc) to throw it away. Once
     * locked, the same button sends. From the keyboard, Enter or Space
     * starts a locked recording in the mode shown and the next press sends
     * it; Shift with either switches the mode.
     */
    #micButton() {
        const r = this.rec;
        const on = !!r;
        const video = (r?.kind ?? this.recordMode) === 'video';
        const level = r ? 1 + r.level * 0.35 : 1;
        // Held (the account not connected): why, in place of the hint.
        const held = !on ? this.hold?.why ?? '' : '';
        const label = on
            ? r!.locked
                ? video
                    ? t('Send the video message')
                    : t('Send the voice message')
                : video
                  ? t('Recording a video message')
                  : t('Recording a voice message')
            : video
              ? t('Record a video message')
              : t('Record a voice message');
        const hint = on
            ? ''
            : this.video
              ? video
                  ? t('Hold to record a video message, tap to switch to voice')
                  : t('Hold to record a voice message, tap to switch to video')
              : t('Hold to record a voice message');
        return html`${r && !r.locked
                ? html`<span class="lock-hint" style="--lift:${Math.min(1, r.lift)}" aria-hidden="true"
                      >${icon('lock', 16)}${icon('keyboardArrowUp', 16)}</span
                  >`
                : nothing}<button
                class="mic ${on ? 'mic--on' : ''} ${video ? 'mic--video' : ''} ${held ? 'held' : ''}"
                type="button"
                title=${held || hint || label}
                aria-label=${label}
                aria-disabled=${held ? 'true' : nothing}
                aria-keyshortcuts=${on ? nothing : 'Enter Space Shift+Enter'}
                aria-description=${held || hint || nothing}
                @pointerdown=${this.#micDown}
                @pointermove=${this.#micMove}
                @pointerup=${this.#micUp}
                @pointercancel=${this.#micCancel}
                @mousedown=${this.#keepCaret}
                @contextmenu=${(e: Event) => e.preventDefault()}
                @keydown=${this.#micKey}
                @keyup=${(e: KeyboardEvent) => {
                    // Space activates on its release: the switch was the press.
                    if (e.key === ' ' && e.shiftKey) e.preventDefault();
                }}
                @click=${(e: MouseEvent) => {
                    // A keyboard press (detail 0) records, locked, and the
                    // next one sends; a pointer's click is its down and up.
                    if (e.detail !== 0) return;
                    if (this.hold?.hard && !this.rec) {
                        void this.sendGate?.();
                        return;
                    }
                    if (this.rec) void this.#stopVoice(true);
                    else void this.#startVoice(true);
                }}
            >
                ${on ? html`<span class="ring" style="--level:${level}"></span>` : nothing}
                ${icon(on && r!.locked ? 'send' : video ? 'videoCam' : 'mic', 22)}
            </button>`;
    }

    #micKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && this.rec) {
            e.stopPropagation();
            void this.#stopVoice(false);
            return;
        }
        if ((e.key === 'Enter' || e.key === ' ') && e.shiftKey && !this.rec) {
            // Shift switches the mode, the keyboard's tap.
            e.preventDefault();
            this.#toggleMode();
        }
    };

    #toggleMode() {
        if (!this.video) {
            this.voiceError = '';
            this.hint = t('Hold to record a voice message');
            return;
        }
        this.mode = this.mode === 'video' ? 'voice' : 'video';
        this.hint = '';
        storeMode(this.mode);
    }

    /** The press on the record button: where it began, and whether it slid up to the lock. */
    #press: { x: number; y: number; at: number; id: number; locked?: boolean } | null = null;

    #micDown = (e: PointerEvent) => {
        // The press records; the caret stays in the field it was in.
        this.#keepCaret(e);
        if (e.button !== 0) return;
        if (this.rec?.locked) {
            // A new press: one the phone's lock ended is over, its release heard or not.
            this.#press = null;
            return;
        }
        // The account is off: no note can go, so none is recorded.
        if (this.hold?.hard && !this.rec) {
            void this.sendGate?.();
            return;
        }
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        this.#press = { x: e.clientX, y: e.clientY, at: Date.now(), id: e.pointerId };
        this.hint = '';
        clearTimeout(this.#holdTimer);
        // Held past a tap, it records; let go sooner, it was a tap.
        this.#holdTimer = setTimeout(() => {
            if (this.#press) void this.#startVoice(false);
        }, HOLD_MS);
    };

    #micMove = (e: PointerEvent) => {
        const p = this.#press;
        const r = this.rec;
        if (!p || p.locked || !r || r.locked) return;
        const up = p.y - e.clientY;
        const left = p.x - e.clientX;
        if (up >= LOCK_PX) {
            // Slid up: locked, the hands are free, and the button now sends.
            this.#press = { ...p, locked: true };
            this.rec = { ...r, locked: true, lift: 0 };
            return;
        }
        if (left >= CANCEL_PX) {
            this.#press = null;
            void this.#stopVoice(false);
            return;
        }
        const lift = Math.max(0, up) / LOCK_PX;
        if (Math.abs(lift - r.lift) > 0.05) this.rec = { ...r, lift };
    };

    #micUp = (e: PointerEvent) => {
        const p = this.#press;
        this.#press = null;
        clearTimeout(this.#holdTimer);
        const r = this.rec;
        if (!r) {
            // Let go before the hold began: a tap, which switches the mode.
            if (p) this.#toggleMode();
            return;
        }
        if (r.locked) {
            // Locked: the press on the send arrow sends, and the release of
            // the press that locked it does nothing, nor of one the phone's lock ended.
            if (!p?.locked) void this.#stopVoice(true);
            return;
        }
        // Released away from the button: the slide that cancels. The pointer
        // is captured, so this is where it ended, not where it left.
        const b = (e.currentTarget as Element).getBoundingClientRect();
        const off = e.clientX < b.left - 24 || e.clientX > b.right + 24 || e.clientY > b.bottom + 24;
        void this.#stopVoice(!off);
    };

    #micCancel = () => {
        this.#press = null;
        clearTimeout(this.#holdTimer);
        if (this.rec && !this.rec.locked) void this.#stopVoice(false);
    };

    #offPhoneLock: (() => void) | null = null;

    /**
     * The phone locked: a recording ends and waits for Send or Cancel, a
     * finger still on the button sending nothing at its release; one whose
     * microphone is still opening never starts.
     */
    #endAtLock = () => {
        this.#press = this.rec && this.#press ? { ...this.#press, locked: true } : null;
        clearTimeout(this.#holdTimer);
        const recorder = this.#recorder;
        if (!recorder || !this.rec) return;
        if (!recorder.halt()) void this.#stopVoice(false);
        else if (this.rec) this.rec = { ...this.rec, locked: true, lift: 0 };
    };

    /** What the recording was begun with: its chat, and that chat's questions before the send. */
    #noteFrom: Pick<AimComposer, 'chatRef' | 'sendGate' | 'fileGate'> = { chatRef: null, sendGate: null, fileGate: null };

    async #startVoice(locked: boolean) {
        if (this.#recorder) return;
        this.#noteFrom = { chatRef: this.chatRef, sendGate: this.sendGate, fileGate: this.fileGate };
        this.voiceError = '';
        this.hint = '';
        const kind = this.recordMode;
        const recorder = new VoiceRecorder({ kind, devices: this.devices?.() });
        this.#recorder = recorder;
        recorder.onLevel = (level) => {
            if (this.rec) this.rec = { ...this.rec, level };
        };
        recorder.onLimit = () => void this.#stopVoice(true);
        recorder.onCamera = () => {
            if (this.#recorder === recorder) this.requestUpdate();
        };
        recorder.onEnded = () => {
            if (this.#recorder !== recorder || !this.rec) return;
            clearInterval(this.#tick);
            // A press still held sends at its release as ever; let go of already, the arrow does.
            this.rec = { ...this.rec, ended: Date.now(), level: 0 };
        };
        this.rec = { since: Date.now(), level: 0, locked, lift: 0, kind };
        this.#tick = setInterval(() => this.requestUpdate(), kind === 'video' ? 100 : 500);
        try {
            await recorder.start();
            // Let go of (or cancelled) while the microphone was being
            // opened -- a permission prompt takes the pointer away: the
            // recording that started late belongs to nobody.
            if (this.#recorder !== recorder) {
                recorder.cancel();
                return;
            }
            this.requestUpdate();
        } catch (err) {
            if (this.#recorder !== recorder) return;
            this.voiceError = err instanceof Error ? err.message : String(err);
            this.#reset();
        }
    }

    async #stopVoice(send: boolean) {
        const recorder = this.#recorder;
        if (!recorder) return;
        const kind = this.rec?.kind ?? 'voice';
        const from = this.#noteFrom;
        if (!send) {
            recorder.cancel();
            this.#reset();
            return;
        }
        this.#reset();
        const note = await recorder.stop();
        if (!note) return;
        // Held: asked first, as Send is; a Cancel throws the note away.
        // Another chat since: `hold` is that one's, and the gate itself knows whether it must ask.
        const ask = this.hold || !sameRef(from.chatRef, this.chatRef);
        if (ask && from.sendGate && !(await from.sendGate())) return;
        if (from.fileGate && !(await from.fileGate(1, true))) return;
        this.#fire(kind === 'video' ? 'video-note' : 'voice-note', { ...note, to: from.chatRef });
    }

    #reset() {
        clearInterval(this.#tick);
        clearTimeout(this.#holdTimer);
        this.#recorder = null;
        this.rec = null;
    }

    #banner() {
        const b = this.banner;
        if (!b) return nothing;
        return html`<div class="banner ${b.forward ? 'forward' : ''}" role="status">
            ${b.forward ? html`<span class="arrow">${icon('forward', 22)}</span>` : html`<span class="bar"></span>`}
            ${b.thumb ? html`<img class="thumb" src=${b.thumb} alt="" />` : nothing}
            ${b.goto
                ? html`<button class="text goto" type="button" title=${b.goto} @pointerdown=${this.#keepCaret} @mousedown=${this.#keepCaret} @click=${() => this.#fire('banner-goto', {})}>
                      ${this.#bannerWords(b)}
                  </button>`
                : html`<span class="text">${this.#bannerWords(b)}</span>`}
            <button
                class="x"
                type="button"
                title=${b.cancel}
                @pointerdown=${this.#keepCaret}
                @mousedown=${this.#keepCaret}
                @click=${() => this.#fire('cancel-banner', {})}
            >
                ${icon('close', 16)}<span class="sr-only">${b.cancel}</span>
            </button>
        </div>`;
    }

    /** The banner's title over its one line, with a file's glyph ahead of it. */
    #bannerWords(b: ComposerBanner) {
        return html`<strong>${b.title}</strong>
            ${b.body ? html`<span>${b.kind ? html`<span class="glyph">${icon(KIND_ICON[b.kind], 14)}</span>` : nothing}${b.body}</span>` : nothing}
            ${b.note ? html`<span class="note" title=${b.note}>${b.note}</span>` : nothing}`;
    }

    /** The link preview going with the words: the picture, the site and the title, and a cross. */
    #linkChip() {
        const p = this.linkPreview;
        if (!p) return this.#linkOfferChip();
        const image = safeImage(p.image);
        let site = p.site ?? '';
        if (!site) {
            try {
                site = new URL(p.url).hostname.replace(/^www\./, '');
            } catch {
                site = p.url;
            }
        }
        const label = t('Remove link preview');
        return html`<div class="banner link-chip" role="status">
            <span class="bar"></span>
            ${image ? html`<img class="thumb" src=${image} alt="" />` : nothing}
            <span class="text">
                <strong dir="auto">${site}</strong>
                <span dir="auto">${p.title || p.description || p.url}</span>
            </span>
            <button
                class="x"
                type="button"
                title=${label}
                @pointerdown=${this.#keepCaret}
                @mousedown=${this.#keepCaret}
                @click=${() => this.#fire('link-preview-dismiss', {})}
            >
                ${icon('close', 16)}<span class="sr-only">${label}</span>
            </button>
        </div>`;
    }

    /** A link not yet previewed: its host, "Show preview" and the cross. */
    #linkOfferChip() {
        const o = this.linkOffer;
        if (!o) return nothing;
        let host = o.url;
        try {
            host = new URL(o.url).hostname.replace(/^www\./, '');
        } catch {
            /* the address as typed */
        }
        const label = t('Remove link preview');
        return html`<div class="banner link-chip offer" role="status">
            <span class="bar"></span>
            <span class="text">
                <strong dir="auto">${host}</strong>
                <span>${t('A preview goes with the link when you send it')}</span>
            </span>
            <button
                class="show"
                type="button"
                ?disabled=${o.loading}
                @pointerdown=${this.#keepCaret}
                @mousedown=${this.#keepCaret}
                @click=${() => this.#fire('link-preview-show', {})}
            >
                ${o.loading ? t('Loading…') : t('Show preview')}
            </button>
            <button
                class="x"
                type="button"
                title=${label}
                @pointerdown=${this.#keepCaret}
                @mousedown=${this.#keepCaret}
                @click=${() => this.#fire('link-preview-dismiss', {})}
            >
                ${icon('close', 16)}<span class="sr-only">${label}</span>
            </button>
        </div>`;
    }

    #tray() {
        if (!this.tray.length) return nothing;
        return html`<div class="tray">
            ${this.tray.map(
                (f) => html`<div class=${f.cloud ? 'tile cloud' : 'tile'} title=${f.cloud && f.cloud !== 'up' ? cloudText(f) : f.name}>
                    ${trayTappable(f)
                        ? html`<button
                              class=${f.preview ? 'view' : 'view view--file'}
                              type="button"
                              title=${f.cloud && f.cloud !== 'up' ? cloudText(f) : t('Open')}
                              @pointerdown=${this.#keepCaret}
                              @mousedown=${this.#keepCaret}
                              @click=${() => this.#fire('view-tray', { id: f.id })}
                          >
                              ${f.preview ? html`<img src=${f.preview} alt=${f.name} />` : f.cloud && f.cloud !== 'up' ? html`<span class="name">${f.name}</span>` : html`${icon('attachFile', 20)}<span class="name">${f.name}</span>`}
                              ${cloudNote(f)}
                          </button>`
                        : html`${icon('attachFile', 20)}<span class="name">${f.name}</span>`}
                    ${this.#tileUpload(f)}
                    <button
                        class="x"
                        type="button"
                        title=${t('Remove {name}', { name: f.name })}
                        @pointerdown=${this.#keepCaret}
                        @mousedown=${this.#keepCaret}
                        @click=${() => this.#fire('unattach', { id: f.id })}
                    >
                        ${icon('close', 14)}<span class="sr-only">${t('Remove {name}', { name: f.name })}</span>
                    </button>
                    ${this.pictures?.editable(f)
                        ? html`<button
                              class="x edit"
                              type="button"
                              title=${t('Edit {name}', { name: f.name })}
                              @pointerdown=${this.#keepCaret}
                              @mousedown=${this.#keepCaret}
                              @click=${() => this.#fire('edit-tray', { id: f.id })}
                          >
                              ${icon('edit', 16)}<span class="sr-only">${t('Edit {name}', { name: f.name })}</span>
                          </button>`
                        : nothing}
                </div>`,
            )}
        </div>`;
    }

    /** The tile's upload over it (`staged`): nothing once it is up, or with none. */
    #tileUpload(f: QueuedFile) {
        // Another device's file on its way here (state/draft-files.ts).
        const up = f.loading === undefined ? this.staged[f.id] : { state: 'uploading' as const, loaded: f.loading, total: 1, error: '' };
        if (!up || up.state === 'done') return nothing;
        if (up.state === 'failed') {
            const again = t('Upload {name} again', { name: f.name });
            return html`<button
                class="up"
                type="button"
                title=${`${again}: ${up.error}`}
                @pointerdown=${this.#keepCaret}
                @mousedown=${this.#keepCaret}
                @click=${() => this.#fire('restage', { id: f.id })}
            >
                ${icon('refresh', 20)}<span class="sr-only">${again}</span>
            </button>`;
        }
        const done = up.total > 0 ? Math.max(2, Math.min(100, Math.round((up.loaded / up.total) * 100))) : 2;
        return html`<span class="up" role="progressbar" aria-label=${f.loading === undefined ? t('Uploading {name}', { name: f.name }) : t('Loading…')} aria-valuemin="0" aria-valuemax="100" aria-valuenow=${done}>
            <svg viewBox="0 0 34 34" aria-hidden="true">
                <circle class="track" cx="17" cy="17" r="14"></circle>
                <circle class="arc" cx="17" cy="17" r="14" pathLength="100" stroke-dasharray=${`${done} 100`}></circle>
            </svg>
        </span>`;
    }

    #onInput(e: Event) {
        const el = e.target as HTMLTextAreaElement;
        // A line break a soft keyboard put in without an Enter keydown
        // (Android's, mid-word or as an unidentified key): the second in a
        // row, or one straight after the line the text ends on, sends.
        const ie = e as InputEvent;
        const lineBreak =
            ie.inputType === 'insertLineBreak' || ie.inputType === 'insertParagraph' || (ie.data === '\n' && ie.inputType?.startsWith('insert'));
        const own = this.#inserting || this.#shiftBreak;
        this.#shiftBreak = false;
        if (!own && this.doubleEnter && !this.newlineEnter && lineBreak) {
            const at = el.selectionEnd ?? el.value.length;
            if (this.armed || (at === el.value.length && el.value.endsWith('\n\n'))) {
                if (el.value[at - 1] === '\n') el.value = el.value.slice(0, at - 1) + el.value.slice(at);
                this.#sendTrimmed(el);
                return;
            }
            this.armed = true;
        } else if (!this.#inserting) this.armed = false;
        if (this.chips.length) this.chips = chipsAfterEdit(this.chips, this.draft, el.value, this.#editAt);
        this.#editAt = undefined;
        this.draft = el.value;
        this.value = el.value;
        this.#fit();
        this.#fire('draft-input', { text: el.value });
        this.#syncPicker();
        this.#syncCommands();
    }

    // -- a bot's commands ----------------------------------------------------

    /** "/" and a word, alone in the field: the commands it begins. */
    #syncCommands() {
        const text = this.area?.value ?? this.draft;
        const m = /^\/(\S*)$/u.exec(text);
        if (!this.commands.length || !m) {
            this.cmdPicker = null;
            return;
        }
        const entries = matchCommands(this.commands, m[1]!);
        this.cmdPicker = entries.length ? { entries, active: Math.min(this.cmdPicker?.active ?? 0, entries.length - 1) } : null;
    }

    /** The "/" button: every command, or the list put away. */
    #toggleCommands = () => {
        this.cmdPicker = this.cmdPicker ? null : { entries: [...this.commands], active: 0 };
        this.area?.focus();
    };

    /** A command picked: "/command " in the field, in place of a "/word" begun there. */
    #pickCommand(c: SlashCommand) {
        const el = this.area;
        const now = el?.value ?? this.draft;
        const rest = now.replace(/^\/\S*\s?/u, '');
        const next = `${c.command} ${rest}`;
        this.cmdPicker = null;
        if (el) {
            if (!this.#edit(el, next)) el.value = next;
            el.setSelectionRange(next.length, next.length);
            el.focus();
        }
        this.draft = next;
        this.value = next;
        this.#fit();
        this.#fire('draft-input', { text: next });
    }

    /** The command list's own keys while it is up: true when the key was its. */
    #commandKey(e: KeyboardEvent): boolean {
        const p = this.cmdPicker;
        if (!p) return false;
        const n = p.entries.length;
        switch (e.key) {
            case 'ArrowDown':
                this.cmdPicker = { ...p, active: (p.active + 1) % n };
                break;
            case 'ArrowUp':
                this.cmdPicker = { ...p, active: (p.active - 1 + n) % n };
                break;
            case 'Enter':
            case 'Tab':
                if (e.shiftKey) return false;
                this.#pickCommand(p.entries[p.active]!);
                break;
            case 'Escape':
                e.stopPropagation();
                this.cmdPicker = null;
                break;
            default:
                return false;
        }
        e.preventDefault();
        return true;
    }

    #commandList() {
        const p = this.cmdPicker;
        if (!p || !p.entries.length) return nothing;
        return html`<ul id="command-picker" class="picker commands" role="listbox" aria-label=${t('Bot commands')}>
            ${p.entries.map(
                (c, i) => html`<li
                    id=${`command-${i}`}
                    role="option"
                    aria-selected=${i === p.active ? 'true' : 'false'}
                    @pointerdown=${this.#keepCaret}
                    @mousedown=${this.#keepCaret}
                    @click=${() => this.#pickCommand(c)}
                >
                    <span class="all">${icon('slashCommand', 18)}</span
                    ><span class="nick"><strong>${c.command}</strong>${c.description ? html` <span class="hint">${c.description}</span>` : nothing}</span>
                </li>`,
            )}
        </ul>`;
    }

    // -- the @-picker ------------------------------------------------------

    /** Open, refilter or close the picker for the `@` before the caret. */
    #syncPicker = () => {
        const src = this.mentionSource;
        const el = this.area;
        if (!src || !el || el.selectionStart !== el.selectionEnd) return this.#closePicker();
        const q = mentionQuery(el.value, el.selectionStart ?? el.value.length);
        if (!q) return this.#closePicker();
        if (!this.#pickerOff) this.#pickerOff = src.subscribe(() => this.#refill());
        src.search?.(q.query);
        this.#refill(q);
    };

    /** The picker's lines for `q` (the one up, when the people move): the matches, then Everyone. */
    #refill(q: MentionQuery | undefined = this.mentionPicker?.q) {
        const src = this.mentionSource;
        if (!src || !q) return;
        const everyone = t('Everyone in the room');
        const found = filterCandidates(src.people(), q.query);
        const here = found.filter((who) => !who.absent).slice(0, PICKER_HERE_MAX);
        // The absent after Everyone, a few at a time: a bare `@` in a big
        // room would list its whole membership and recent senders, each
        // asking for a face; typing narrows it.
        const away = found.filter((who) => who.absent).slice(0, PICKER_ABSENT_MAX);
        const entries: PickerEntry[] = here.map((who) => ({ nick: who.nick, who }));
        if (everyoneMatches(q.query, everyone)) entries.push({ nick: EVERYONE_TOKEN, everyone: true });
        for (const who of away) entries.push({ nick: who.nick, who });
        // A nick may hold spaces, so a space does not close the picker; a
        // query that has stopped matching anyone does.
        if (!entries.length && /\s/u.test(q.query)) return this.#closePicker();
        const active = this.mentionPicker && this.mentionPicker.q.start === q.start ? Math.min(this.mentionPicker.active, Math.max(0, entries.length - 1)) : 0;
        this.mentionPicker = { q, entries, active };
    }

    /** The caret moved by a key the field kept (Left, Right, Home, End): the picker follows it. */
    #onKeyup = (e: KeyboardEvent) => {
        if (this.mentionSource && /^(Arrow(Left|Right)|Home|End)$/.test(e.key)) this.#syncPicker();
    };

    /** Who a typed `@Nick` may name: the room's people here now; undefined outside a room. */
    #typedPeople(): TypedPeople | undefined {
        const src = this.mentionSource;
        const here = src?.here?.();
        return src && here?.length ? { room: src.room, here } : undefined;
    }

    /**
     * The chips under the field's words: the same text laid out the same way
     * (font, padding, wrapping), transparent but for each pick, which wears
     * the message chip's look (linkify.ts `.mention`: the accent's strong
     * shade on a wash of it) without its weight and padding, so the words
     * stand exactly where the field draws them. With chips the field's own
     * words go transparent (`.chipped`) and these show through.
     */
    #marks() {
        if (!this.chips.length) return nothing;
        const parts = chipRuns(this.draft, this.chips).map((r) =>
            r.chip ? html`<span class="chip ${r.chip.everyone ? 'chip--all' : ''}">${r.text}</span>` : r.text,
        );
        // Past the cap the field has a scrollbar, and so must these to wrap alike (#fit toggles it too).
        return html`<div class="marks ${this.area?.classList.contains('scrolls') ? 'scrolls' : ''}" aria-hidden="true">${parts}</div>`;
    }

    /** Where the coming edit starts, so the chips can tell an edit beside them from one inside them. */
    #onBeforeInput = (e: InputEvent) => {
        const el = e.target as HTMLTextAreaElement;
        const at = el.selectionStart ?? undefined;
        this.#editAt = at !== undefined && el.selectionStart === el.selectionEnd && e.inputType === 'deleteContentBackward' ? Math.max(0, at - 1) : at;
    };

    /** The field scrolled (past the cap): the chips under it follow. */
    #onFieldScroll = () => {
        const marks = this.renderRoot.querySelector<HTMLElement>('.marks');
        if (marks && this.area) marks.scrollTop = this.area.scrollTop;
    };

    /**
     * A chip goes as one: Backspace right after it, or Delete right before
     * it, selects the whole chip, and the key's own deletion takes it (the
     * field's undo brings it back as words).
     */
    #chipKey(e: KeyboardEvent) {
        if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const el = this.area;
        if (!el || el.selectionStart !== el.selectionEnd) return;
        const at = el.selectionStart ?? 0;
        const chip = this.chips.find((c) => (e.key === 'Backspace' ? c.end === at : c.start === at));
        if (chip) el.setSelectionRange(chip.start, chip.end);
    }

    #closePicker = () => {
        this.#pickerOff?.();
        this.#pickerOff = null;
        this.mentionSource?.search?.('');
        this.mentionPicker = null;
    };

    /**
     * `@Nick ` at the caret (after a space where the caret follows a word,
     * or at the end of the text), kept for the send as a pick from the
     * list is: the members pane's "Mention" on someone in the room.
     */
    mention(who: { nick: string; occupant_id?: string; jid?: string; byJid?: boolean }): void {
        const src = this.mentionSource;
        if (!src) return;
        const el = this.area;
        const text = el?.value ?? this.draft;
        const caret = el?.selectionStart ?? text.length;
        const before = text.slice(0, caret);
        const after = text.slice(caret);
        const lead = before === '' || /\s$/u.test(before) ? '' : ' ';
        // Opening the words: the conventional `Nick: `.
        const colon = before.trim() === '' && !/^[:,]/u.test(after) ? ':' : '';
        const sep = /^\s/u.test(after) ? '' : ' ';
        const start = before.length + lead.length;
        const head = `${before}${lead}${who.nick}${colon}${sep}`;
        const prior = chipsAfterEdit(this.chips, text, head + after, caret);
        this.#closePicker();
        const next = head + after;
        if (el) {
            if (!this.#edit(el, next)) el.value = next;
            el.setSelectionRange(head.length, head.length);
        }
        this.chips = [
            ...prior,
            {
                nick: who.nick,
                room: src.room,
                ...(who.occupant_id ? { occupant_id: who.occupant_id } : {}),
                ...(who.jid ? { jid: who.jid } : {}),
                ...(who.byJid && who.jid ? { byJid: true } : {}),
                start,
                end: start + who.nick.length,
            },
        ].sort((a, b) => a.start - b.start);
        this.draft = next;
        this.value = next;
        this.#fit();
        // The chat's draft too, as a typed word goes there: the page binds
        // the field to that draft (live), and its next redraw put the old
        // text back over the mention.
        this.#fire('draft-input', { text: next });
    }

    /** A line picked: `@prefix` becomes `@Nick `, and whom it names is kept for the send. */
    #pickEntry(e: PickerEntry) {
        const el = this.area;
        const p = this.mentionPicker;
        const src = this.mentionSource;
        if (!el || !p || !src) return;
        const caret = el.selectionStart ?? el.value.length;
        const before = el.value;
        const next = applyPick(before, p.q, caret, e.nick, !!e.everyone);
        const prior = chipsAfterEdit(this.chips, before, next.text, p.q.start);
        this.#closePicker();
        if (!this.#edit(el, next.text)) el.value = next.text;
        el.setSelectionRange(next.caret, next.caret);
        this.chips = [
            ...prior,
            e.everyone
                ? { nick: EVERYONE_TOKEN, room: src.room, everyone: true, start: next.start, end: next.end }
                : {
                      nick: e.nick,
                      room: src.room,
                      ...(e.who?.occupant_id ? { occupant_id: e.who.occupant_id } : {}),
                      ...(e.who?.jid ? { jid: e.who.jid } : {}),
                      ...(e.who?.byJid && e.who.jid ? { byJid: true } : {}),
                      start: next.start,
                      end: next.end,
                  },
        ].sort((a, b) => a.start - b.start);
        this.draft = next.text;
        this.value = next.text;
        this.#fit();
        this.#fire('draft-input', { text: next.text });
        el.focus();
    }

    /** The picker's own keys, while it is up: true when the key was its. */
    #pickerKey(e: KeyboardEvent): boolean {
        const p = this.mentionPicker;
        if (!p || !p.entries.length) {
            if (p && e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                this.#closePicker();
                return true;
            }
            return false;
        }
        const n = p.entries.length;
        switch (e.key) {
            case 'ArrowDown':
                this.mentionPicker = { ...p, active: (p.active + 1) % n };
                break;
            case 'ArrowUp':
                this.mentionPicker = { ...p, active: (p.active - 1 + n) % n };
                break;
            case 'Enter':
            case 'Tab':
                if (e.shiftKey) return false;
                this.#pickEntry(p.entries[p.active]!);
                break;
            case 'Escape':
                e.stopPropagation();
                this.#closePicker();
                break;
            default:
                return false;
        }
        e.preventDefault();
        return true;
    }

    #pickerList() {
        const p = this.mentionPicker;
        if (!p || !p.entries.length) return nothing;
        const acc = this.mentionSource?.acc ?? '';
        const room = this.mentionSource?.room ?? '';
        // pointerdown is cancelled so the field keeps the focus (and a
        // phone its keyboard); the click picks, a tap included.
        return html`<ul id="mention-picker" class="picker" role="listbox" aria-label=${t('Mention someone')}>
            ${p.entries.map(
                (e, i) => html`<li
                    class=${e.who?.absent && !e.who.unsaid ? 'away' : nothing}
                    id=${`mention-${i}`}
                    role="option"
                    aria-selected=${i === p.active ? 'true' : 'false'}
                    @pointerdown=${this.#keepCaret}
                    @mousedown=${this.#keepCaret}
                    @click=${() => this.#pickEntry(e)}
                >
                    ${e.everyone
                        ? html`<span class="all">${icon('group', 18)}</span><span class="nick">${t('Everyone in the room')}</span
                              ><span class="hint">@${EVERYONE_TOKEN}</span>`
                        : e.who?.absent
                          ? html`<aim-avatar .acc=${acc} .jid=${e.who.jid ?? ''} .nick=${e.nick} .name=${e.who.name || e.nick}></aim-avatar
                                ><span class="nick">${e.who.name || e.nick}</span><span class="hint">${e.who.unsaid ? rankHint(e.who.affiliation) : t('Offline')}</span>`
                          : html`<aim-avatar .acc=${acc} .jid=${`${room}/${e.nick}`} .nick=${e.nick} .name=${e.nick}></aim-avatar
                                ><span class="nick">${e.nick}</span><span class="hint">${roleHint(e.who?.role)}</span>`}
                </li>`,
            )}
        </ul>`;
    }

    /**
     * Measure from scratch: shrinking needs the height released first. The
     * height is set on the field's place in the strip (`.words`), which the
     * field fills: the content plus the field's border (scrollHeight leaves
     * the border out), and the same rule holds for an empty box, so the box
     * does not move when the first character lands in it. Released, the
     * place is its 40px min-height, so the field's scrollHeight is its
     * words' own. The strip and the place take the same height, the words'
     * or `composerCap`'s, whichever is less, so the place never stands
     * taller than the strip and over the feed; the field becomes a
     * scroller (`.scrolls`) only once the cap holds the words back.
     *
     * The composer's own box is held at its height while the field is
     * released and measured: released, a field of several lines
     * drops to one for a moment, the chat's list grows into the room, the
     * engine clamps the list's scrollTop down, and the scroll event that
     * follows, after the field's height is back, reads as the reader moving
     * up and lets go of the bottom.
     */
    #fit() {
        const el = this.area;
        const place = el?.parentElement;
        const strip = place?.parentElement;
        if (!el || !place || !strip) return;
        if (this.rec) {
            // The recording bar stands in the strip: its 40px line.
            strip.style.height = '';
            return;
        }
        const hold = { height: this.style.height, boxSizing: this.style.boxSizing };
        this.style.boxSizing = 'border-box';
        this.style.height = `${this.offsetHeight}px`;
        try {
            place.style.height = '';
            const border = el.offsetHeight - el.clientHeight;
            const content = el.scrollHeight + border;
            const height = Math.min(content, this.#cap(el, border));
            // The strip first: the place is no taller than it (max-height: 100%).
            strip.style.height = `${height}px`;
            place.style.height = `${height}px`;
            // The words were just laid out: a face they need may only now
            // have begun to load (Fira Sans comes in subsets, the Cyrillic
            // one fetched once a text needs it, drawn in the system's face
            // until then). Measured in that face the box stood a line taller
            // than its words once Fira came in (#242), so measure again then.
            const fonts = globalThis.document?.fonts;
            if (fonts?.status === 'loading' && !this.#fontWait) {
                this.#fontWait = true;
                void fonts.ready.then(() => {
                    this.#fontWait = false;
                    this.#refit();
                });
            }
            const scrolls = content > height;
            el.classList.toggle('scrolls', scrolls);
            this.renderRoot.querySelector('.marks')?.classList.toggle('scrolls', scrolls);
            // Held back, the field shows its caret's line where the caret is at the end.
            // Past the end, which the engine clamps to it: WebKitGTK under the
            // interface scale's zoom takes a scrollTop in other pixels than it
            // gives scrollHeight in (at 150 % the field stopped a third short).
            if (scrolls && el.selectionEnd === el.value.length) el.scrollTop = el.scrollHeight * 2;
        } finally {
            this.style.height = hold.height;
            this.style.boxSizing = hold.boxSizing;
        }
    }

    /** `composerCap` for this field: its line height, padding and border, and the visible page. */
    #cap(el: HTMLTextAreaElement, border: number): number {
        const cs = getComputedStyle(el);
        const px = (v: string, or: number) => {
            const n = parseFloat(v);
            return Number.isFinite(n) && n > 0 ? n : or;
        };
        const line = px(cs.lineHeight, 20);
        const pad = px(cs.paddingTop, 10) + px(cs.paddingBottom, 10);
        // The visible page in window pixels, turned into the field's own: under
        // the interface scale's zoom (125 % on Android) a style's pixel is drawn
        // larger, and Chromium scales vh by the zoom as well (state/scale.ts).
        const visible = globalThis.visualViewport?.height || globalThis.innerHeight || 0;
        return composerCap(line, pad + border, visible * cssPerWindowPx(this));
    }

    /**
     * The cap follows the visible page (the keyboard up or down, a window
     * resized) and the words' wrapping follows the strip's width (a phone
     * turned, a pane resized) and the face (a font come in, Prefer system
     * fonts), so any of them measures again; one fit per frame.
     */
    #refitFrame = 0;
    #width = -1;
    #refit = () => {
        if (this.#refitFrame) return;
        this.#refitFrame = requestAnimationFrame(() => {
            this.#refitFrame = 0;
            if (this.isConnected) this.#fit();
        });
    };
    #widthWatch: ResizeObserver | undefined;

    #fire(name: string, detail: unknown) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }

    /**
     * Enter sends. The arrow keys have a second job, the way other clients
     * give it to them (`ChatPage.qml` `typedUp`, `typedDown`, `typedEscape`):
     * Up in an empty field asks to pick up our newest message to correct it
     * -- with words in the field it moves the caret as ever; Down is the
     * field's own in an edit too, on its last line as anywhere (it once put
     * the message back there, and a tester pressing it for a new line lost
     * his correction: the owner, 2026-12-16, never lose a draft); Escape
     * drops the reply, and asks before dropping a changed edit
     * (`state/drafts.ts` `dropEdit`). The field keeps a key
     * the page had no use for: `edit-newest` is cancelable, and only a
     * listener that took it stops the caret moving.
     *
     * Ctrl+Up (or Cmd+Up: a Mac's Mission Control keeps Ctrl+Up) asks to
     * reply to the newest message, then each older one, Ctrl+Down to step
     * back toward the newest and past it out of the reply (`reply-step`,
     * cancelable as `edit-newest` is; not during an edit).
     *
     * Tab types a tab into the message instead of moving the focus on to
     * the mic or Send;
     * Shift+Tab still leaves the field, so the keyboard is never trapped in
     * it, and Ctrl+Tab still goes to the next chat.
     */
    #onKeydown(e: KeyboardEvent) {
        // WebKit tells the Enter that picks an input method's word with the composition over, by code 229 alone.
        if (e.isComposing || (e.key === 'Enter' && e.keyCode === 229)) return;
        this.#shiftBreak = false;
        // Any other key disarms a first Enter; a bare modifier, or the
        // unnamed key a soft keyboard sends before its input, does not.
        if (!/^(Enter|Shift|Control|Alt|Meta|Unidentified|Process)$/.test(e.key)) this.armed = false;
        if (this.#commandKey(e)) return;
        if (this.#pickerKey(e)) return;
        this.#chipKey(e);
        if (this.newlineEnter) {
            if (this.#newlineEnterKey(e)) return;
        } else if (this.doubleEnter && this.#doubleEnterKey(e)) return;
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            this.#send();
            return;
        }
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            if (this.editing) return;
            const asked = new CustomEvent('reply-step', {
                detail: { older: e.key === 'ArrowUp' },
                bubbles: true,
                composed: true,
                cancelable: true,
            });
            this.dispatchEvent(asked);
            if (asked.defaultPrevented) e.preventDefault();
            return;
        }
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key === 'Tab') {
            e.preventDefault();
            this.#insert('\t');
        } else if (e.key === 'ArrowUp' && !this.editing && this.draft === '') {
            const asked = new CustomEvent('edit-newest', { bubbles: true, composed: true, cancelable: true });
            this.dispatchEvent(asked);
            if (asked.defaultPrevented) e.preventDefault();
        } else if (e.key === 'Escape' && this.banner) {
            // Taken here, so the window's Escape (selection mode) stays out of it.
            e.preventDefault();
            e.stopPropagation();
            this.#fire('cancel-banner', {});
        } else if (e.key === 'Escape' && this.tray.some((f) => !f.cloud)) {
            // The next layer down: a pasted picture that was not meant goes
            // with one key, not a hunt for the cross on its tile.
            e.preventDefault();
            e.stopPropagation();
            this.#clearTray();
        }
    }

    /** The tray's files Send can send: not another device's that is not up. */
    get #goes(): number {
        return this.tray.filter((f) => !f.cloud || f.cloud === 'up').length;
    }

    /** Esc and the back gesture empty the tray of what was attached here: another device's file goes by its cross alone. */
    #clearTray(): boolean {
        const here = this.tray.filter((f) => !f.cloud);
        for (const f of here) this.#fire('unattach', { id: f.id });
        return here.length > 0;
    }

    /**
     * Enter in double mode, anotherim-tui's compose: a plain Enter adds a
     * line and arms; pressed again while armed, or where the caret ends the
     * text right after a line break, it sends without the trailing breaks.
     * Shift+Enter, Alt+Enter and Ctrl+J add a line and never arm. True when
     * the key was taken here.
     */
    #doubleEnterKey(e: KeyboardEvent): boolean {
        const el = this.area;
        const ctrlJ = e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'j';
        if (!el || (e.key !== 'Enter' && !ctrlJ)) return false;
        if (e.shiftKey && !ctrlJ) {
            this.armed = false;
            this.#shiftBreak = true;
            return true; // the field's own line break
        }
        e.preventDefault();
        if (ctrlJ || e.altKey) {
            this.#insert('\n');
            this.armed = false;
            return true;
        }
        const end = el.value.length;
        if (!this.armed && !(el.selectionStart === end && el.selectionEnd === end && el.value.endsWith('\n'))) {
            this.#insert('\n');
            this.armed = true;
            return true;
        }
        this.#sendTrimmed(el);
        return true;
    }

    /**
     * Enter in new-line mode, a desktop's the other way round: Shift+Enter,
     * Ctrl+Enter or Cmd+Enter sends, any other Enter is the field's own line
     * break and never arms. True when the key was taken here.
     */
    #newlineEnterKey(e: KeyboardEvent): boolean {
        if (e.key !== 'Enter') return false;
        if ((e.ctrlKey || e.metaKey || e.shiftKey) && !e.altKey) {
            e.preventDefault();
            this.#send();
        }
        return true;
    }

    /** The field without its trailing line breaks, then sent; an empty one sends nothing. */
    #sendTrimmed(el: HTMLTextAreaElement) {
        this.armed = false;
        const text = el.value.replace(/\n+$/u, '');
        el.value = text;
        if (text !== this.draft) {
            this.draft = text;
            this.value = text;
            this.#fire('draft-input', { text });
        }
        this.#send();
    }

    #disarm = () => {
        this.armed = false;
    };

    #onBlur = () => {
        this.armed = false;
        this.#closePicker();
    };

    /**
     * The field's words made `next` as an edit of its own (a mention or a
     * command picked): only the part that differs is selected and typed over
     * with insertText, so Ctrl+Z takes the pick back as it would a typed
     * word. A plain `value` write empties the field's undo. Only with
     * the caret in the field, where the engine edits; false when it was not
     * done, and the caller sets the words by hand.
     */
    #edit(el: HTMLTextAreaElement, next: string): boolean {
        if (this.shadowRoot?.activeElement !== el || typeof document.execCommand !== 'function') return false;
        const now = el.value;
        if (now === next) return true;
        let a = 0;
        while (a < now.length && a < next.length && now[a] === next[a]) a++;
        let b = 0;
        while (b < now.length - a && b < next.length - a && now[now.length - 1 - b] === next[next.length - 1 - b]) b++;
        const words = next.slice(a, next.length - b);
        el.setSelectionRange(a, now.length - b);
        this.#inserting = true;
        try {
            document.execCommand(words ? 'insertText' : 'delete', false, words);
        } finally {
            this.#inserting = false;
        }
        // The input it fired may have read a picker into being: the pick is made.
        this.#closePicker();
        this.cmdPicker = null;
        return el.value === next;
    }

    /**
     * `text` where the caret is, over what is selected. insertText keeps the
     * field's own undo (Ctrl+Z takes it back); where the engine has no such
     * command, the words are set by hand and the field told of it.
     */
    #insert(text: string) {
        const el = this.area;
        if (!el) return;
        this.#inserting = true;
        try {
            if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return;
            el.setRangeText(text, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end');
            el.dispatchEvent(new Event('input', { bubbles: true }));
        } finally {
            this.#inserting = false;
        }
    }

    #onSubmit(e: Event) {
        e.preventDefault();
        this.#send();
        // Submitted from the button itself -- reached by Tab, or in an
        // engine that focused it despite the cancelled press -- the caret
        // goes back to the field, the way Enter leaves it there. Only from
        // within: a focus that was never here is not pulled in, since on a
        // phone that pops the keyboard up uninvited.
        if (this.#focused && this.#focused !== this.area) this.area?.focus();
    }

    /** A held send's question is up (`sendGate`): a second press waits for it. */
    #asking = false;

    #send(opts: SendExtras = {}) {
        this.armed = false;
        // A disabled field (a room we are not in) keeps what was typed; a shut one is being asked about.
        if (this.disabled || this.shut) return;
        if (!this.#sendable()) return;
        const gate = this.hold ? this.sendGate : null;
        const files = this.editing ? 0 : this.tray.length;
        const fileGate = files ? this.fileGate : null;
        if (!gate && !fileGate) return this.#sendNow(opts);
        // Held (the account not connected), or files into a room in the
        // clear: asked first, the words and the tray left as they are until
        // the answer; a Cancel keeps them there.
        if (this.#asking) return;
        this.#asking = true;
        const from = this.chatRef;
        void (async () => (!gate || (await gate())) && (!fileGate || (await fileGate(files))))()
            .then((ok) => {
                // Another chat meanwhile: its words are not the ones asked about.
                if (ok && sameRef(from, this.chatRef) && !this.disabled && this.#sendable()) this.#sendNow(opts);
            })
            .finally(() => {
                this.#asking = false;
            });
    }

    /** Words, a file or an empty send this field takes: something for Send to send. */
    #sendable(): boolean {
        return !!this.draft.trim() || this.emptySends || (this.#goes > 0 && !this.editing);
    }

    /**
     * The words to send and their mentions: the field trimmed, each chip a
     * mention where it stands, a typed `@Nick` of someone here one too, and
     * the body as it goes (plainNickBody: a typed `@Nick` as the plain nick,
     * `Nick: ` opening it). An edit (a correction) carries none: `message
     * edit` takes no mentions. A caption being edited (emptySends) is words a
     * new caption message may carry mentions in.
     */
    #outgoing(): { body: string; mentions: Mention[] } {
        const raw = this.draft;
        const body = raw.trim();
        if (this.editing && !this.emptySends) return { body, mentions: [] };
        const lead = raw.length - raw.trimStart().length;
        const chips = this.chips.map((c) => ({ ...c, start: c.start - lead, end: c.end - lead }));
        return plainNickBody(body, mentionsIn(body, [], this.#typedPeople(), chips));
    }

    /** Words that are something only as a message: "/me …" (XEP-0245), or one of the bot's commands. */
    #command(words: string): boolean {
        if (!words.startsWith('/')) return false;
        const first = words.split(/\s/, 1)[0];
        return words.startsWith('/me ') || this.commands.some((c) => c.command === first);
    }

    /** What the field is shut for (`long-compose`'s `until`): how its words go is being asked. */
    @state() private shut: Promise<unknown> | null = null;

    #shutUntil = (p: Promise<unknown>): void => {
        this.shut = p;
        const open = () => {
            if (this.shut === p) this.shut = null;
        };
        p.then(open, open);
    };

    #sendNow(opts: SendExtras) {
        const words = this.draft.trim();
        // A command is asked about only where one message would not do.
        if (this.longAt > 0 && !this.editing && (this.#command(words) ? utf8Length(words) > this.longAt : isLong(words, this.longAt))) {
            const { body, mentions } = this.#outgoing();
            this.#closePicker();
            this.cmdPicker = null;
            this.#fire('long-compose', { body, mentions, ...sendExtras(opts), until: this.#shutUntil });
            return;
        }
        const { body, mentions } = this.#outgoing();
        this.draft = '';
        this.value = '';
        // Back to one line: the field's place and the strip released to their min-height.
        const place = this.area?.parentElement;
        if (place) place.style.height = '';
        if (place?.parentElement) place.parentElement.style.height = '';
        this.chips = [];
        this.#closePicker();
        this.cmdPicker = null;
        this.#fire('compose', { body, mentions, ...sendExtras(opts) });
    }

    // -- files ---------------------------------------------------------

    #pick() {
        this.picker?.click();
    }

    // -- the paperclip ----------------------------------------------------

    #attachHold: ReturnType<typeof setTimeout> | undefined;
    /** When a held press opened the attach menu (ms), so its release picks no file; 0 when none. */
    #attachHeldAt = 0;

    #onAttachDown = (e: PointerEvent) => {
        this.#keepCaret(e);
        this.#attachHeldAt = 0;
        clearTimeout(this.#attachHold);
        // A mouse's right button is the context menu's, not a hold.
        if (e.button !== 0 || !this.attachMenu) return;
        const button = e.currentTarget as HTMLElement;
        this.#attachHold = setTimeout(() => {
            this.#attachHold = undefined;
            this.#attachHeldAt = Date.now();
            this.#openAttachMenu(button);
        }, LONG_PRESS_MS);
    };

    #onAttachUp = () => {
        clearTimeout(this.#attachHold);
        this.#attachHold = undefined;
    };

    #attachHeld(): boolean {
        return !!this.#attachHeldAt && Date.now() - this.#attachHeldAt < 3000;
    }

    /** The paperclip clicked or tapped: the file picker, unless the press was held into the menu. */
    #onAttach = (e: MouseEvent) => {
        const held = this.#attachHeld();
        this.#attachHeldAt = 0;
        if (held) return e.preventDefault();
        if (this.noFiles) return this.#openAttachMenu(e.currentTarget as HTMLElement);
        this.#pick();
    };

    /** A right click, the menu key or the engine's own long-press event: the attach menu. */
    #onAttachContext = (e: MouseEvent) => {
        e.preventDefault();
        clearTimeout(this.#attachHold);
        this.#attachHold = undefined;
        // A touch's long press brings the context menu too: once is enough.
        if (!this.attachMenu || this.#attachHeld()) return;
        // Should the engine's menu event beat the hold, the release's click still picks nothing.
        this.#attachHeldAt = Date.now();
        this.#openAttachMenu(e.currentTarget as HTMLElement);
    };

    #openAttachMenu(button: HTMLElement) {
        const r = button.getBoundingClientRect();
        this.#fire('attach-menu', { x: r.left, y: r.top, bottom: r.bottom });
    }

    /** Open the file picker: the attach menu's File. */
    pickFiles(): void {
        this.#pick();
    }

    /**
     * The field menu's Insert Emoji (views/insert-emoji.ts): `media` with
     * the Emoji tab asked for, as the Media button opens the sheet; false
     * where the owner gives this composer none (a thread, a secret chat).
     */
    openEmoji(): boolean {
        if (!this.media || this.rec || this.disabled) return false;
        this.#fire('media', { tab: 'emoji' });
        return true;
    }

    /**
     * `text` into the field at the caret (an emoji from the Media sheet).
     * With the caret in the field, as typed (its own undo); with the focus
     * elsewhere (the sheet's search), set in place without taking the focus
     * back, so a phone's keyboard is not raised and the sheet keeps its own.
     */
    insertText(text: string): void {
        const el = this.area;
        if (!el || this.disabled || this.shut) return;
        if (this.shadowRoot?.activeElement === el) {
            this.#insert(text);
            return;
        }
        this.#inserting = true;
        try {
            el.setRangeText(text, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end');
            el.dispatchEvent(new Event('input', { bubbles: true }));
        } finally {
            this.#inserting = false;
        }
    }

    #onPicked(e: Event) {
        const input = e.target as HTMLInputElement;
        this.#attach(input.files);
        // Cleared, or picking the same file twice in a row fires no `change`.
        input.value = '';
    }

    /**
     * A paste that carries files is an attachment, and only then.
     *
     * Checked before the text, because a copied *file* puts both a file and
     * its name on the clipboard: reading the text first pastes "screenshot.png"
     * into the message and loses the picture. `preventDefault` stops the name
     * arriving as well.
     */
    #onPaste(e: ClipboardEvent) {
        const data = e.clipboardData;
        if (!data) return;
        // A paste of text goes on as one; a file is not taken here.
        if (this.textOnly) return;
        const files = pastedFiles(data);
        // A picture copied from the page itself (the media viewer's "Copy
        // Image") puts its address beside it as the text: a `blob:` URL
        // that means nothing in a message. The picture is what was copied;
        // the address is never pasted.
        const address = pageAddress(data.getData('text/plain'));
        if (!files.length) {
            // Nothing the page can see. With no text either (or only that
            // address), the default paste would do nothing useful, so
            // nothing is lost by asking the host whether a picture sits on
            // its clipboard (WebKitGTK gives a copied screenshot to the page
            // as an empty paste).
            // A paste that names a picture among its types and still has no
            // file (WebKitGTK on Wayland, an image copied in a browser or a
            // screenshot tool, with its address or alt text beside it) is the
            // picture too, not the words.
            const picture = this.clipboardImage !== null && offersImage(data);
            if (address || picture) e.preventDefault();
            if (this.clipboardImage && (address || picture || !data.types.includes('text/plain'))) void this.#pasteFromHost();
            return;
        }
        e.preventDefault();
        this.#attachPasted(files);
    }

    /** The pastes still being copied (`ownCopy`), so they reach the tray in the order they were made. */
    #pasting: Promise<void> = Promise.resolve();

    /**
     * Pasted files into the tray as copies of their bytes taken now
     * (`ownCopy`): Android's WebView hands a pasted picture over as a
     * reference to the clipboard's `content://` item, readable only while
     * that item is on the clipboard: copying the next picture to paste it
     * takes the first one's bytes away.
     */
    #attachPasted(files: File[]) {
        const copies = Promise.all(files.map(ownCopy));
        this.#pasting = this.#pasting.then(async () => {
            // A pasted picture whose bytes came out empty (issue #193: the
            // webview handed over a 0-byte "image.png") never reaches the
            // tray, where it went up as nothing and was refused at the send.
            // The host's clipboard is asked instead where it can be, else
            // the reader is told to copy it again.
            const got = await copies;
            const full = got.filter((f) => f.size > 0);
            if (full.length < got.length) {
                if (!(this.clipboardImage && !full.length && (await this.#pasteFromHost()))) this.#unreadablePaste();
            }
            this.#attach(full);
        });
    }

    /** A paste whose file had no bytes: the page says so (`paste-unreadable`). */
    #unreadablePaste() {
        this.dispatchEvent(new CustomEvent('paste-unreadable', { bubbles: true, composed: true }));
    }

    /** The host's clipboard picture into the tray; whether there was one. */
    async #pasteFromHost(): Promise<boolean> {
        let png: Uint8Array | null = null;
        try {
            png = await this.clipboardImage!();
        } catch (err) {
            console.warn('anotherim: the host clipboard could not be read', err);
        }
        if (!png?.byteLength) return false;
        this.#attach([named(new File([png as BlobPart], '', { type: 'image/png' }), 0)]);
        return true;
    }

    #onDragOver(e: DragEvent) {
        if (this.textOnly || !e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        this.toggleAttribute('dragging', true);
    }

    #onDragLeave() {
        this.toggleAttribute('dragging', false);
    }

    /** No pointer moves during a drag: one with the outline up means the drag ended elsewhere (as the chat view's). */
    #onPointerMove() {
        if (this.hasAttribute('dragging')) this.toggleAttribute('dragging', false);
    }

    #onDrop(e: DragEvent) {
        this.toggleAttribute('dragging', false);
        // A disabled field takes nothing: the drop goes on to the chat page,
        // which keeps the files in the chat's draft. So does a drop with a
        // folder in it, which the page refuses with a word.
        if (!e.dataTransfer?.files?.length || this.disabled || this.textOnly) return;
        const { files, folders } = droppedFiles(e.dataTransfer);
        if (folders) return;
        e.preventDefault();
        this.#attach(files, true);
    }

    /** `dropped`: the files came by a drop, which brings the window forward. */
    #attach(files: FileList | File[] | null, dropped = false) {
        const list = [...(files ?? [])];
        if (!list.length || this.disabled || this.textOnly) return;
        this.dispatchEvent(new CustomEvent('attach', { detail: { files: list, dropped }, bubbles: true, composed: true }));
    }
}

/**
 * The files on a paste. `clipboardData.files` is what a copied file gives;
 * a copied *picture* -- a screenshot, an image from a browser or an editor
 * -- arrives as an item of kind `file` with no entry in `files` on WebKit
 * (the desktop shell's WebKitGTK and Safari), so the items are walked
 * when `files` has nothing, and each one that is a file is taken. An unnamed image gets a name from
 * its type, so the tray and the upload have one.
 */
export function pastedFiles(data: DataTransfer): File[] {
    let out: File[] = [...(data.files ?? [])];
    // The items only when `files` has nothing with bytes in it: Chrome lists
    // a pasted picture in both, and its getAsFile() hands out a new File
    // each time, so no identity check can tell the two apart. A `files`
    // of empty entries only (issue #193) gives way to items that have bytes.
    if (!out.some((f) => f.size > 0)) {
        const items: File[] = [];
        for (const item of data.items ?? []) {
            if (item.kind !== 'file') continue;
            const f = item.getAsFile();
            if (f) items.push(f);
        }
        if (!out.length || items.some((f) => f.size > 0)) out = items;
    }
    return out.map((f, i) => (f.name ? f : named(f, i)));
}

/**
 * Up to this size a pasted file is copied into the page at the paste
 * (`ownCopy`): a picture or a short clip. A bigger one -- a file copied in a
 * file manager, which is one on disk -- is kept as the reference it is.
 */
export const PASTE_COPY_MAX = 64 * 1024 * 1024;

/**
 * `f` with its bytes read into the page now, the same name, type and
 * stamp -- empty when the read came out short; `f` itself when it is
 * bigger than `PASTE_COPY_MAX` or cannot be read (its own read at the
 * send then says why). A paste's file can be a
 * reference to something the clipboard lends only until it changes
 * (`#attachPasted`), so the bytes are taken while they are there.
 */
export async function ownCopy(f: File): Promise<File> {
    if (f.size > PASTE_COPY_MAX) return f;
    try {
        const bytes = await f.arrayBuffer();
        // A read shorter than the file says it is took only part of it: as
        // good as none, and the paste drops it (`#attachPasted`).
        return new File(bytes.byteLength === f.size ? [bytes] : [], f.name, { type: f.type, lastModified: f.lastModified });
    } catch {
        return f;
    }
}

/** Whether a paste lists an image type, file or not. */
export function offersImage(data: DataTransfer): boolean {
    return [...(data.types ?? [])].some((t) => /^image\//i.test(t));
}

/**
 * Whether a paste's text is only the address of something the page itself
 * holds -- a `blob:` URL, which is what copying a picture shown from one
 * leaves as the text -- and so not words to type.
 */
export function pageAddress(text: string): boolean {
    return /^blob:\S+$/.test(text.trim());
}

function named(f: File, i: number): File {
    const ext = f.type.split('/')[1]?.replace('jpeg', 'jpg') || 'bin';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return new File([f], `paste-${stamp}${i ? `-${i + 1}` : ''}.${ext}`, { type: f.type });
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-composer': AimComposer;
    }
}

/** Where a tile's file is while it is not here (state/draft-files.ts); of one that Send fetches, its size. */
function cloudNote(f: QueuedFile) {
    if (!f.cloud) return nothing;
    if (f.cloud === 'up') return html`<span class="where">${sizeText(f.size)}</span>`;
    return html`<span class="where">${f.cloud === 'gone' ? t('Not on the server') : f.cloud === 'lost' ? t('Attach it again') : t('Not here yet')}</span>`;
}
