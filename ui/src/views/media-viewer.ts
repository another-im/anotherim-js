import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { keyOf } from '../protocol/message-key.js';
import { report } from '../trace.js';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Attachment, Message } from '../protocol/model.js';
import { attachmentMediaKind, isAnimation, messageAttachments, sameChat } from '../protocol/model.js';
import { inlineThumb } from '../protocol/thumbs.js';
import { androidShell } from '../state/android-shell.js';
import { ownLocalUrl, safeBlobType } from '../state/attachments.js';
import { soundingOf, voicePlayback } from '../state/voice-playback.js';
import { forwardProps } from '../state/forward.js';
import { isMtproto } from '../state/mtproto.js';
import { isSecret } from '../state/secret-chat.js';
import type { Store } from '../state/store.js';
import { openAttachment } from './chat-actions.js';
import { saveAttachment } from './file-actions.js';
import { clock, duration, longDate, shortJid, sizeText } from './format.js';
import { icon } from './icon.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { deepActiveElement, isField } from './sheet.js';
import { keyName } from './shortcuts.js';
import { ControlsFade } from './controls-fade.js';

/*
 * The media viewer: one picture, video or sound of a chat at a time, over
 * the whole window, with the chat's others a key, a swipe or a button away.
 * Opened by a tap on an attachment in a bubble (`app-shell.ts`'s
 * `open-attachment`) and on a cell of the media browser.
 *
 * Every byte comes from `state/attachments.ts` as an object URL
 * (`Store.openAttachment`): decrypted in memory, typed by `safeBlobType`, so
 * nothing here names a file path, a local server or the sender's URL. A
 * picture is an `<img>`, never an `<object>` or a frame, so even an SVG a
 * sender called a photo is decoded as an image (or not at all) and never
 * runs. The item shown and its two neighbours hold an original each; the
 * rest are given back as the reader steps (`Store.closeAttachment`), and all
 * of them when the viewer closes.
 */

export type ViewerKind = 'image' | 'video' | 'audio';

/** One thing the viewer shows, with what its caption says. */
export interface ViewerItem {
    /** Unique within the list. */
    key: string;
    url: string;
    mime: string;
    name: string;
    kind: ViewerKind;
    /** Who sent it, in the words a bubble uses. */
    author: string;
    /** The message's stamp, microseconds. */
    ts: number;
    /** The thumbnail the message carried (a `data:image/` URI), or ''. */
    poster: string;
    /** A recorded note's length, milliseconds; 0 when unknown. */
    duration: number;
    size: number;
    /** A GIF (kind `animation`, https://ns.another.im/animation/0): played muted and looping, no controls. */
    animation?: boolean;
    /** The message it came in and where, for Forward; absent for a picture shown alone (a sticker pack's, a thread's reply). */
    source?: { acc: string; chat: string; message: Message };
}

/**
 * Where a video or a sound the bubble was already playing stands, for the
 * viewer to go on from, so the full screen button over a playing clip or
 * voice note does not start a second playback. `at`: seconds into it; `playing`: whether it was playing, and the
 * viewer plays it only then; `back`: given the viewer's own last moment of
 * it as the viewer closes, for the bubble's player to stand there, paused.
 */
export interface PlayFrom {
    at: number;
    playing: boolean;
    back?: (at: number) => void;
}

/** What the viewer makes of an attachment, or null for a file it does not show. */
export function viewerKind(a: Pick<Attachment, 'type' | 'mime' | 'kind'>): ViewerKind | null {
    const k = attachmentMediaKind(a);
    return k === 'file' ? null : k;
}

/** Who a message is from, as a bubble says it (the media browser's rows too). */
export function itemAuthor(m: Message, chat: string): string {
    if (m.is_outgoing) return t('You');
    return m.nick || (m.from_jid ?? '').split('/')[1] || shortJid(m.from_jid || chat);
}

/** `acc`: the account the chat is of; with one the item can be forwarded, as its bubble can. */
export function viewerItem(m: Message, a: Attachment, chat: string, key: string, acc = '', who = itemAuthor(m, chat)): ViewerItem | null {
    const kind = viewerKind(a);
    // Our own file before its url lands is read where it was sent from.
    const url = a.url || ownLocalUrl(m, a);
    if (!kind || !url) return null;
    return {
        ...(acc ? { source: { acc, chat, message: m } } : {}),
        key,
        url,
        mime: a.mime ?? '',
        name: a.name ?? '',
        kind,
        author: who,
        ts: m.timestamp,
        poster: inlineThumb(a.thumb),
        duration: a.duration ?? 0,
        size: a.size ?? 0,
        ...(isAnimation(a) ? { animation: true } : {}),
    };
}

/**
 * The pictures, videos and sounds of a run of messages, in the messages'
 * order. Not a sticker's picture: swiping through the photos of a chat
 * never lands on one.
 */
export function viewerItemsOf(messages: readonly Message[], chat: string, acc = ''): ViewerItem[] {
    const out: ViewerItem[] = [];
    for (const m of messages) {
        if (m.sticker) continue;
        messageAttachments(m).forEach((a, i) => {
            const item = viewerItem(m, a, chat, `${keyOf(m)}:${i}`, acc);
            if (item) out.push(item);
        });
    }
    return out;
}

/** Whether two items came in one message: an album's pictures do. */
function sameAlbum(a: ViewerItem, b: ViewerItem): boolean {
    return !!a.source && a.source.message === b.source?.message;
}

/**
 * The order the viewer pages in, opened on `items[at]`: the album that one is
 * of first, from the tapped picture on and round to the album's earlier
 * ones, then the chat's others in timeline order (`items` is that order).
 * The album's run is turned in place, so the pictures before it are still a
 * step back and the ones after it a step on past the album's last.
 */
export function pagingOrder<T extends ViewerItem>(items: readonly T[], at: number): { items: T[]; index: number } {
    const here = items[at];
    if (!here) return { items: [...items], index: Math.max(0, Math.min(items.length - 1, at)) };
    let start = at;
    while (start > 0 && sameAlbum(items[start - 1]!, here)) start--;
    let end = at;
    while (end < items.length - 1 && sameAlbum(items[end + 1]!, here)) end++;
    return {
        items: [...items.slice(0, start), ...items.slice(at, end + 1), ...items.slice(start, at), ...items.slice(end + 1)],
        index: start,
    };
}

/** Open the viewer on `items[index]`, in place of one already open; `from`: where that video goes on from. */
export function openMediaViewer(store: Store, items: ViewerItem[], index: number, from?: PlayFrom): void {
    store.ui.closeKind('media-viewer');
    store.ui.open('media-viewer', from ? { items, index, from } : { items, index });
}

/**
 * A tap on an attachment in a bubble: the viewer on it, among the open
 * chat's media. An attachment not among the chat's rows (a thread's reply,
 * say) is shown alone. False when it is not a kind the viewer shows.
 */
export function viewAttachment(store: Store, url: string, mime = '', kind = '', from?: PlayFrom): boolean {
    const items = viewerItemsOf(store.state.messages, store.state.openChat, store.state.activeAccount);
    let at = -1;
    for (let i = items.length - 1; i >= 0; i--) {
        if (items[i]!.url === url) {
            at = i;
            break;
        }
    }
    if (at >= 0) {
        const paged = pagingOrder(items, at);
        openMediaViewer(store, paged.items, paged.index, from);
        return true;
    }
    const k = viewerKind({ type: kind, mime, kind: '' });
    if (!k) return false;
    openMediaViewer(store, [{ key: url, url, mime, name: '', kind: k, author: '', ts: 0, poster: '', duration: 0, size: 0 }], 0, from);
    return true;
}

/**
 * Whether an item may be tried at all. A picture must be of a raster type
 * `safeBlobType` keeps (or carry no type, and be sniffed by the `<img>`):
 * an SVG, a TIFF or an HTML page called a photo is "cannot be shown"
 * without a fetch. A video or a sound is always tried -- its blob is typed
 * by `safeBlobType` all the same, and a media element only ever plays --
 * and judged by the element, which says so with `error`.
 */
export function viewable(item: Pick<ViewerItem, 'kind' | 'mime'>): boolean {
    if (item.kind !== 'image') return true;
    const bare = (item.mime.split(';')[0] ?? '').trim();
    return !bare || safeBlobType(bare).startsWith('image/');
}

const MAX_ZOOM = 8;
const SWIPE = 60;
/** How far from a side of the stage a tap on the backdrop steps rather than closes; the arrow buttons step by themselves. */
const EDGE = 30;
/** How far a press may wander and still be a tap. */
const TAP = 6;
/** How long a tap on a picture waits for a second one, the double tap that zooms. */
const DOUBLE_TAP_MS = 320;

type Failure = 'fetch' | 'show';

@customElement('aim-media-viewer')
export class AimMediaViewer extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            /*
             * The frame: the stage, the close button over its top right and
             * the band at the bottom (the file's name over its sender, date
             * and size, then the counter, at the left; the tools at the
             * right). A picture
             * takes the whole frame, the band fading in over its lower edge
             * as Telegram's does; a video or a sound ends above the band, so
             * the player's own controls are not under it. The frame is what
             * goes full screen, the close and the tools with it.
             */
            .frame {
                position: relative;
                flex: 1 1 auto;
                min-height: 0;
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                grid-template-rows: minmax(0, 1fr) auto;
            }

            .frame:fullscreen {
                width: 100vw;
                height: 100vh;
                background: #000;
            }

            .stage {
                position: relative;
                grid-area: 1 / 1 / 3 / 2;
                min-height: 0;
                display: flex;
                align-items: center;
                justify-content: center;
                overflow: hidden;
                touch-action: none;
                user-select: none;
                outline: none;
            }

            .frame.video .stage,
            .frame.audio .stage {
                grid-area: 1 / 1 / 2 / 2;
            }

            .band {
                grid-area: 2 / 1 / 3 / 2;
                z-index: 2;
                display: flex;
                flex-wrap: wrap;
                align-items: flex-end;
                justify-content: space-between;
                gap: 4px 16px;
                padding: 40px 16px calc(12px + env(safe-area-inset-bottom, 0px));
                background: linear-gradient(to bottom, rgb(0 0 0 / 0%), rgb(0 0 0 / 35%) 45%, rgb(0 0 0 / 65%));
                color: #fff;
                text-shadow: 0 1px 3px rgb(0 0 0 / 60%);
                /* The gradient is the picture's: a tap on it is a tap on the backdrop. */
                pointer-events: none;
            }

            .frame.video .band,
            .frame.audio .band {
                padding-top: 12px;
                background: none;
            }

            .info,
            .tools {
                pointer-events: auto;
            }

            /* As wide as its lines: the tools go under it, rather than cut them short, where both do not fit. */
            .info {
                flex: 1 1 auto;
                min-width: 0;
                display: flex;
                align-items: flex-end;
                gap: 16px;
            }

            .file {
                display: flex;
                flex-direction: column;
                min-width: 0;
            }

            .file .name {
                font-weight: 600;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .file .meta {
                color: rgb(255 255 255 / 80%);
                font-size: var(--font-size-small);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .pos {
                flex: 0 0 auto;
                color: rgb(255 255 255 / 80%);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
                white-space: nowrap;
            }

            .tools {
                display: flex;
                align-items: center;
                margin-left: auto;
                color: rgb(255 255 255 / 90%);
            }

            .tools .tool {
                color: inherit;
            }

            .tools .tool:hover:not(:disabled),
            .tools .tool:focus-visible {
                background: rgb(255 255 255 / 14%);
                color: #fff;
            }

            .photo {
                max-width: 100%;
                max-height: 100%;
                object-fit: contain;
                transform-origin: center;
                cursor: zoom-in;
                -webkit-user-drag: none;
            }

            /* A click toggles fit and real size: the cursor says which way. */
            .photo.zoomed {
                cursor: zoom-out;
            }

            .stage.panning,
            .stage.panning .photo {
                cursor: grabbing;
            }

            .zoom {
                display: flex;
                align-items: center;
            }

            .zoom .pct {
                width: auto;
                min-width: 52px;
                padding: 0 6px;
                font-variant-numeric: tabular-nums;
                font-size: var(--font-size-small);
            }

            /*
             * The viewer's own close, alone in the very top right
             * corner: a round button faded to a
             * fifth until the pointer or the focus is on it, never moved
             * down for the window's own buttons showing through.
             */
            .shut {
                position: absolute;
                top: 8px;
                right: 8px;
                z-index: 3;
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                padding: 0;
                border: 0;
                border-radius: 50%;
                color: #fff;
                background: rgb(0 0 0 / 55%);
                opacity: 0.2;
                transition: opacity 120ms ease-out;
                cursor: pointer;
            }

            .shut:hover,
            .shut:focus-visible {
                opacity: 1;
                background: rgb(0 0 0 / 80%);
            }

            .movie {
                width: 100%;
                height: 100%;
                object-fit: contain;
                background: #000;
            }

            .sound {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 12px;
                width: min(480px, 100% - 32px);
                text-align: center;
            }

            .sound .name {
                max-width: 100%;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-weight: 600;
            }

            .sound .length {
                color: rgb(255 255 255 / 70%);
                font-variant-numeric: tabular-nums;
            }

            .sound audio {
                width: 100%;
            }

            .notice .why {
                max-width: 36em;
                font-size: var(--font-size-small);
                color: rgb(255 255 255 / 55%);
                text-align: center;
                overflow-wrap: anywhere;
            }

            .notice {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 12px;
                max-width: min(420px, 100% - 32px);
                text-align: center;
                color: rgb(255 255 255 / 75%);
            }

            .notice .btn {
                color: #fff;
                background: rgb(255 255 255 / 16%);
            }

            .under {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: contain;
                opacity: 0.35;
                pointer-events: none;
            }

            .step {
                position: absolute;
                top: 50%;
                transform: translateY(-50%);
                display: grid;
                place-items: center;
                width: 44px;
                height: 44px;
                border-radius: 50%;
                color: #fff;
                background: rgb(0 0 0 / 45%);
                z-index: 1;
            }

            .step:hover:not(:disabled) {
                background: rgb(0 0 0 / 70%);
            }

            .step:disabled {
                opacity: 0.25;
                cursor: default;
                /* A tap on a spent arrow is a tap on the backdrop: it closes. */
                pointer-events: none;
            }

            .prev {
                left: 10px;
            }

            .next {
                right: 10px;
            }

            /*
             * The controls fade (controls-fade.ts): gone, they let no tap through and the picture is
             * whole; a keyboard's focus still reaches them, and shows them.
             */
            .band,
            .info,
            .tools,
            .step {
                transition: opacity 220ms ease-out;
            }

            .frame.chrome-off .shut,
            .frame.chrome-off .band,
            .frame.chrome-off .info,
            .frame.chrome-off .tools,
            .frame.chrome-off .step {
                opacity: 0;
                pointer-events: none;
            }

            @media (prefers-reduced-motion: reduce) {
                .band,
                .info,
                .tools,
                .step,
                .shut {
                    transition: none;
                }
            }

            /*
             * The whole window at phone width (sheet.ts): the stage black
             * under the picture, and the band split: the file's lines at the
             * top in the close button's row, fading down over the picture,
             * and the tools alone at the bottom.
             */
            @media (max-width: 720px) {
                .frame {
                    background: #000;
                }

                .band {
                    display: contents;
                }

                .info {
                    grid-area: 1 / 1 / 2 / 2;
                    align-self: start;
                    z-index: 2;
                    padding: 8px 56px 28px 16px;
                    background: linear-gradient(to top, rgb(0 0 0 / 0%), rgb(0 0 0 / 35%) 45%, rgb(0 0 0 / 65%));
                    color: #fff;
                    text-shadow: 0 1px 3px rgb(0 0 0 / 60%);
                }

                .tools {
                    grid-area: 2 / 1 / 3 / 2;
                    z-index: 2;
                    justify-content: center;
                    margin-left: 0;
                    padding: 28px 16px calc(12px + env(safe-area-inset-bottom, 0px));
                    background: linear-gradient(to bottom, rgb(0 0 0 / 0%), rgb(0 0 0 / 35%) 45%, rgb(0 0 0 / 65%));
                }

                .frame.video .tools,
                .frame.audio .tools {
                    padding-top: 12px;
                    background: none;
                }

                .file .meta .time {
                    display: none;
                }
            }

            @media (max-width: 480px) {
                .step {
                    width: 38px;
                    height: 38px;
                }

                .prev {
                    left: 4px;
                }

                .next {
                    right: 4px;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ attribute: false }) items: ViewerItem[] = [];

    /** Where the viewer opens. */
    @property({ type: Number }) index = 0;

    /** Where the video it opens on goes on from, the bubble's player having stopped there. */
    @property({ attribute: false }) from: PlayFrom | null = null;

    /** The item shown. */
    @state() private at = 0;

    /** Object URLs in hand, by item key: the one shown and its neighbours at most. */
    @state() private srcs: Readonly<Record<string, string>> = {};

    @state() private failed: Readonly<Record<string, Failure>> = {};
    /** Why the engine refused an item it was given, its MediaError's words, for the notice and the log. */
    @state() private why: Readonly<Record<string, string>> = {};

    /** A sound's length read off its bytes, where the message did not say. */
    @state() private lengths: Readonly<Record<string, number>> = {};

    @state() private zoom = 1;

    @state() private tx = 0;

    @state() private ty = 0;

    @state() private fullscreen = false;

    /** A zoomed picture is being dragged: the cursor grabs. */
    @state() private panning = false;

    /** The controls show (controls-fade.ts): they go after a while with nothing done. */
    @state() private chrome = true;

    #asked = new Set<string>();
    /** Those whose decoder failed once and was started anew. */
    #restarted = new Set<string>();
    /** Pages not here yet that were put to the auto-download rules once. */
    #previewed = new Set<string>();
    /** The store's listener: a page not here yet is drawn once its bytes come. */
    #offStore: (() => void) | null = null;
    #alive = false;
    /** `from` is spent: the video it was for has been put at its moment. */
    #fromDone = false;
    /** The last moment the video `from` was for stood at here, seconds, for `from.back`. */
    #fromAt: number | null = null;
    #pointers = new Map<number, { x: number; y: number }>();
    #gesture: { x: number; y: number; t: number; zoom: number; tx: number; ty: number; dist: number } | null = null;
    #pinched = false;
    /** The press began on the empty stage around the item, with the main button. */
    #onBackdrop = false;
    /** The last press was a tap on the backdrop: the click that follows it acts. */
    #backdropTapped = false;
    /** The press began on the picture, with the main button: a click there zooms. */
    #onPhoto = false;
    #lastTap = { t: 0, x: 0, y: 0 };
    /** The press began on a video: a tap there shows or hides the controls. */
    #onMovie = false;
    /** A single tap on the picture waits this out to be sure it is not the first of a double tap (which zooms). */
    #tapWait: ReturnType<typeof setTimeout> | undefined;
    /** The mouse is over one of the controls: they stay. */
    #hovering = false;
    #fade: ControlsFade | null = null;
    /** The controls were gone as the press began: a tap on the backdrop brings them back rather than closing. */
    #hiddenAtDown = false;
    #onKey = (e: KeyboardEvent) => {
        this.#fade?.show();
        this.#key(e);
    };
    /*
     * The viewer's keys whatever has the focus. With the caret left in (or
     * given back to) the composer under the viewer, Left and Right would
     * move a caret nobody can see and Escape would go to the composer --
     * clearing a reply or a tray under the viewer -- instead of closing it.
     * A field under the viewer is not where the reader is typing, so the
     * viewer hears the key on the window, before anything else does, while it
     * is the top layer (`#onTop`), and takes the focus to its stage, so the
     * next key and a stray character land in the viewer and not in the
     * hidden field. A key whose path runs through the viewer is left to
     * `#onKey` and the sheet's own Escape.
     */
    #onWindowKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.isComposing || e.composedPath().includes(this)) return;
        if (!this.#onTop()) return;
        this.#fade?.show();
        if (e.key === 'Escape') {
            // The engine's own full screen goes first, as overlays.ts's Escape lets it.
            if (document.fullscreenElement || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
            e.preventDefault();
            e.stopPropagation();
            this.#close(true);
            return;
        }
        // Copy is the field's own while one has the caret: words picked in it are what is meant.
        if ((e.ctrlKey || e.metaKey) && isField(deepActiveElement())) return;
        this.#key(e);
        if (e.defaultPrevented) this.#takeFocus();
    };
    #onFullscreen = () => (this.fullscreen = !!document.fullscreenElement);

    override connectedCallback() {
        super.connectedCallback();
        this.#alive = true;
        this.#fade = new ControlsFade(
            (shown) => (this.chrome = shown),
            () => this.#controlHeld(),
        );
        this.chrome = true;
        this.#fade.show();
        this.addEventListener('keydown', this.#onKey);
        window.addEventListener('keydown', this.#onWindowKey, true);
        document.addEventListener('fullscreenchange', this.#onFullscreen);
        this.#offStore =
            this.store?.subscribe?.(() => {
                const waiting = this.#window().filter((i) => i.kind === 'image' && i.source && !this.srcs[i.key]);
                if (!waiting.length) return;
                this.requestUpdate();
                for (const i of waiting) if (!this.#waiting(i)) this.#load(i);
            }) ?? null;
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#alive = false;
        this.#fade?.stop();
        this.#fade = null;
        clearTimeout(this.#tapWait);
        this.removeEventListener('keydown', this.#onKey);
        window.removeEventListener('keydown', this.#onWindowKey, true);
        document.removeEventListener('fullscreenchange', this.#onFullscreen);
        this.#offStore?.();
        this.#offStore = null;
        if (this.#fromAt !== null) this.from?.back?.(this.#fromAt);
        this.#fromAt = null;
        if (document.fullscreenElement && this.renderRoot.contains(document.fullscreenElement)) void document.exitFullscreen?.().catch(() => {});
        for (const src of Object.values(this.srcs)) this.store.closeAttachment(src);
        this.srcs = {};
        this.#asked.clear();
    }

    /*
     * The stage takes the focus as the viewer opens (its `autofocus`, which
     * the sheet honours a microtask after it draws), so the arrow keys step
     * at once; and here once more, should the focus have gone elsewhere
     * meanwhile -- not when the reader is already in the viewer.
     */
    override firstUpdated() {
        void this.updateComplete.then(() =>
            setTimeout(() => {
                if (this.#alive) this.#takeFocus();
            }),
        );
    }

    /**
     * Whether the viewer is the top layer, the one keys are for: the last of
     * the sheets, with no menu or dialog over it, not behind the shell's
     * add-account sheet (`Ui.shellModal`).
     */
    #onTop(): boolean {
        const ui = this.store?.ui;
        const st = ui?.state;
        if (!st || st.menu || st.dialog || ui.shellModal || st.sheets[st.sheets.length - 1]?.kind !== 'media-viewer') return false;
        for (let n: Node | null = this; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if (n instanceof HTMLElement && n.inert) return false;
        return true;
    }

    /** The stage takes the focus, unless the reader is already in the viewer. */
    #takeFocus() {
        const active = deepActiveElement();
        if (active && active !== document.body && this.#holds(active)) return;
        this.renderRoot.querySelector<HTMLElement>('.stage')?.focus({ preventScroll: true });
    }

    /** Whether an element is in the viewer, its sheet's shadow root included. */
    #holds(el: Element): boolean {
        for (let n: Node | null = el; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if (n === this) return true;
        return false;
    }

    override willUpdate(changed: PropertyValues<this>) {
        if (changed.has('index') || changed.has('items')) {
            this.at = Math.max(0, Math.min(this.items.length - 1, this.index | 0));
            this.#settle();
        }
    }

    /** Whether the controls show, for a test. */
    get controlsShown(): boolean {
        return this.chrome;
    }

    /**
     * The controls must stay while the reader is on one: the mouse over it,
     * or the keyboard's focus in it (a tap's focus is no keyboard's: it
     * does not hold them, or a phone's tapped Save would keep them for good).
     */
    #controlHeld(): boolean {
        if (this.#hovering) return true;
        const active = deepActiveElement();
        if (!active || !this.#holds(active) || !this.#isControl(active)) return false;
        try {
            return active.matches(':focus-visible');
        } catch {
            return true;
        }
    }

    /** Whether an element is one of the controls that fade. */
    #isControl(el: Element): boolean {
        return !!el.closest?.('.shut, .band, .info, .tools, .step');
    }

    /** The controls' share of the frame's events: shown by the mouse and the keyboard's focus, kept up by any touch. */
    #framePointer = (e: PointerEvent) => {
        if (e.pointerType === 'mouse') {
            const target = e.composedPath()[0] as Element | undefined;
            this.#hovering = !!target && target instanceof Element && this.#isControl(target);
            this.#fade?.show();
        } else {
            this.#fade?.poke();
        }
    };

    #frameLeave = (e: PointerEvent) => {
        if (e.pointerType === 'mouse') this.#hovering = false;
    };

    #frameFocus = (e: FocusEvent) => {
        const target = e.composedPath()[0] as Element | undefined;
        if (target instanceof Element && this.#isControl(target)) this.#fade?.show();
    };

    /** The item shown, for a test. */
    get current(): ViewerItem | undefined {
        return this.items[this.at];
    }

    /** The object URLs held, by key, for a test. */
    get held(): Readonly<Record<string, string>> {
        return this.srcs;
    }

    // -- the bytes -------------------------------------------------------

    /** Ask for the item shown and the pictures beside it; give back the rest. */
    #settle() {
        const keep = new Set(this.#window().map((i) => i.key));
        let srcs = this.srcs;
        for (const [key, src] of Object.entries(srcs)) {
            if (keep.has(key)) continue;
            this.store.closeAttachment(src);
            srcs = { ...srcs };
            delete (srcs as Record<string, string>)[key];
        }
        this.srcs = srcs;
        const here = this.items[this.at];
        if (here) this.#load(here);
        // A neighbour is fetched ahead only when it is a picture: a video
        // or a sound may be large, and is wanted only once it is shown.
        for (const i of this.#window()) if (i !== here && i.kind === 'image') this.#load(i);
    }

    #window(): ViewerItem[] {
        return this.items.slice(Math.max(0, this.at - 1), this.at + 2);
    }

    /**
     * Whether a picture is a page not here yet: one of the chat's (it has a
     * message) whose bytes this device does not hold, and not the one the
     * viewer was opened on (that tap asked for it). Shown as its thumbnail
     * until it is here; nothing is fetched for it but what the
     * auto-download rules would fetch for its bubble (`Store.fetchPreview`),
     * or a press on its Download.
     */
    #waiting(item: ViewerItem): boolean {
        if (item.kind !== 'image' || !item.source || this.items[this.index] === item) return false;
        return this.store.state.transfers[item.url]?.state !== 'done';
    }

    /** Ask, under the auto-download rules, for a page not here yet. */
    #preview(item: ViewerItem) {
        if (!item.source || this.#previewed.has(item.key)) return;
        const a = messageAttachments(item.source.message).find((x) => x.url === item.url);
        if (!a) return;
        this.#previewed.add(item.key);
        this.store.fetchPreview(item.source.message, a);
    }

    #load(item: ViewerItem) {
        if (this.srcs[item.key] || this.#asked.has(item.key) || this.failed[item.key]) return;
        if (!viewable(item)) {
            this.failed = { ...this.failed, [item.key]: 'show' };
            return;
        }
        if (this.#waiting(item)) {
            this.#preview(item);
            return;
        }
        this.#asked.add(item.key);
        this.store
            .openAttachment(item.url, item.mime)
            .then((src) => {
                this.#asked.delete(item.key);
                if (!this.#alive || !this.#window().some((i) => i.key === item.key)) {
                    this.store.closeAttachment(src);
                    return;
                }
                this.srcs = { ...this.srcs, [item.key]: src };
            })
            .catch(() => {
                this.#asked.delete(item.key);
                if (this.#alive) this.failed = { ...this.failed, [item.key]: 'fetch' };
            });
    }

    #retry(item: ViewerItem) {
        const failed = { ...this.failed };
        delete failed[item.key];
        this.failed = failed;
        this.#load(item);
    }

    /** The element could not decode it: say so rather than draw a broken one. */
    #undecodable(item: ViewerItem, e?: Event) {
        // The engine's own reason (MediaError: the code and, where the
        // engine gives one, its message -- WebKitGTK passes GStreamer's,
        // such as a missing decoder), always written to the log, since a
        // release build has no devtools to look in.
        const el = e?.target as HTMLMediaElement | HTMLImageElement | undefined;
        const err = el && 'error' in el ? el.error : null;
        const codes = ['', 'aborted', 'network', 'decode', 'unsupported'];
        const reason = err ? [codes[err.code] ?? `code ${err.code}`, err.message].filter(Boolean).join(': ') : '';
        // A decoder that took the format and gave up on the way (Android's
        // are few and shared, and one may be taken away) is started anew, once.
        if (err?.code === 3 && el instanceof HTMLMediaElement && !this.#restarted.has(item.key)) {
            this.#restarted.add(item.key);
            report('media', 'viewer: the decoder failed, started anew', { kind: item.kind, mime: item.mime, reason });
            el.load();
            return;
        }
        report('media', 'viewer: the engine could not show it', {
            kind: item.kind,
            mime: item.mime,
            name: item.name,
            reason: reason || 'no MediaError',
        });
        if (reason) this.why = { ...this.why, [item.key]: reason };
        const src = this.srcs[item.key];
        if (src) {
            this.store.closeAttachment(src);
            const srcs = { ...this.srcs };
            delete srcs[item.key];
            this.srcs = srcs;
        }
        this.failed = { ...this.failed, [item.key]: 'show' };
    }

    // -- moving ----------------------------------------------------------

    go(to: number) {
        const n = Math.max(0, Math.min(this.items.length - 1, to));
        if (n === this.at) return;
        this.at = n;
        this.#resetZoom();
        this.#settle();
        this.#fade?.poke();
    }

    /** Whether `item` is the video or sound `from` is for: the one the viewer opened on. */
    #isFromItem(item: ViewerItem): boolean {
        return !!this.from && (item.kind === 'video' || item.kind === 'audio') && this.items[this.index] === item;
    }

    /** `from`, while the video it is for has not yet been put at its moment. */
    #fromFor(item: ViewerItem): PlayFrom | null {
        return !this.#fromDone && this.#isFromItem(item) ? this.from : null;
    }

    /**
     * The video or sound the bubble stopped, at the moment it stopped,
     * playing on only if it was playing. An engine that cannot seek there
     * yet -- WebKitGTK learns an Ogg note's length only as it plays it, and
     * drops a seek past what it knows -- plays from where it stands rather
     * than waiting; the seek is tried again should the length come sooner.
     */
    #goOn(media: HTMLMediaElement, from: PlayFrom) {
        if (this.#fromDone) return;
        this.#fromDone = true;
        const at = Number.isFinite(from.at) && from.at > 0 ? from.at : 0;
        const seek = () => {
            if (at) media.currentTime = at;
            return media.currentTime + 0.05 >= at;
        };
        if (!seek()) {
            const retry = () => {
                if (media.currentTime + 0.05 >= at || seek()) media.removeEventListener('durationchange', retry);
            };
            media.addEventListener('durationchange', retry);
        }
        this.#fromAt = media.currentTime;
        if (from.playing) void media.play?.()?.catch(() => {});
    }

    /** `back`: Escape's step back (sheet.ts), the button's and the backdrop's plain close otherwise. */
    #close(back = false) {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true, detail: back ? { back } : null }));
    }

    #key(e: KeyboardEvent) {
        const item = this.items[this.at];
        // ⌘C / Ctrl+C copies the picture, unless text is selected (the file's name and line): that is copied as text.
        // The letter is the key's place where the layout's is not Latin (shortcuts.ts keyName): a Cyrillic с is C.
        if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && keyName(e) === 'c') {
            if (!item || !this.#canCopy(item) || !(document.getSelection()?.isCollapsed ?? true)) return;
            e.preventDefault();
            e.stopPropagation();
            void this.#copy(item);
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        switch (e.key) {
            case 'ArrowLeft':
                this.go(this.at - 1);
                break;
            case 'ArrowRight':
                this.go(this.at + 1);
                break;
            case 'Home':
                this.go(0);
                break;
            case 'End':
                this.go(this.items.length - 1);
                break;
            case '+':
            case '=':
                if (item?.kind !== 'image') return;
                this.#zoomAt(0, 0, this.zoom * 1.5);
                break;
            case '-':
                if (item?.kind !== 'image') return;
                this.#zoomAt(0, 0, this.zoom / 1.5);
                break;
            case '0':
                if (item?.kind !== 'image') return;
                this.#resetZoom();
                break;
            case 'f':
            case 'F':
                if (!this.#canFullscreen) return;
                void this.#toggleFullscreen();
                break;
            default:
                return;
        }
        e.preventDefault();
        e.stopPropagation();
    }

    // -- zoom and pan ----------------------------------------------------

    #resetZoom() {
        this.zoom = 1;
        this.tx = 0;
        this.ty = 0;
    }

    /** Zoom to `to`, keeping the point (x, y) -- from the stage's centre -- where it is. */
    #zoomAt(x: number, y: number, to: number) {
        const z = Math.max(1, Math.min(MAX_ZOOM, to));
        if (z === 1) {
            this.#resetZoom();
            return;
        }
        const k = z / this.zoom;
        this.tx = x - (x - this.tx) * k;
        this.ty = y - (y - this.ty) * k;
        this.zoom = z;
    }

    /** A point of the page, from the stage's centre. */
    #fromCentre(clientX: number, clientY: number): { x: number; y: number } {
        const r = this.renderRoot.querySelector('.stage')?.getBoundingClientRect();
        if (!r) return { x: 0, y: 0 };
        return { x: clientX - (r.left + r.width / 2), y: clientY - (r.top + r.height / 2) };
    }

    /** Fit, or the picture's own pixels (twice the fit for one smaller than the window). */
    #toggleZoom(clientX: number, clientY: number) {
        if (this.zoom > 1) {
            this.#resetZoom();
            return;
        }
        const img = this.renderRoot.querySelector<HTMLImageElement>('.photo');
        const ratio = img && img.clientWidth ? img.naturalWidth / img.clientWidth : 0;
        const p = this.#fromCentre(clientX, clientY);
        this.#zoomAt(p.x, p.y, ratio > 1.05 ? ratio : 2);
    }

    /** The scale of the picture's own pixels shown, in percent: 100 is real size. */
    #percent(): number {
        const img = this.renderRoot.querySelector<HTMLImageElement>('.photo');
        const fit = img && img.naturalWidth && img.clientWidth ? img.clientWidth / img.naturalWidth : 1;
        return Math.round(this.zoom * fit * 100);
    }

    #wheel(e: WheelEvent) {
        if (this.items[this.at]?.kind !== 'image' || !this.srcs[this.items[this.at]!.key]) return;
        e.preventDefault();
        const p = this.#fromCentre(e.clientX, e.clientY);
        this.#zoomAt(p.x, p.y, this.zoom * Math.exp(-e.deltaY * 0.002));
        this.#fade?.show();
    }

    #down(e: PointerEvent) {
        const target = e.composedPath()[0] as Element | undefined;
        this.#backdropTapped = false;
        this.#hiddenAtDown = !this.chrome;
        // The controls are their own: a press on a button or a sound's player is not a gesture.
        if (target?.closest?.('button, audio')) return;
        if (!this.#pointers.size) {
            this.#onBackdrop = target === e.currentTarget && e.button === 0;
            this.#onPhoto = !!target?.closest?.('.photo') && e.button === 0;
            this.#onMovie = !!target?.closest?.('.movie') && e.button === 0;
        }
        this.#pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.items[this.at]?.kind === 'image') {
            try {
                (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
            } catch {
                // No such pointer down (a made-up event): the gesture goes on uncaptured.
            }
        }
        this.#begin(e.timeStamp);
    }

    #begin(t: number) {
        const pts = [...this.#pointers.values()];
        const c = centre(pts);
        this.#gesture = { x: c.x, y: c.y, t, zoom: this.zoom, tx: this.tx, ty: this.ty, dist: spread(pts) };
        if (pts.length > 1) this.#pinched = true;
    }

    #move(e: PointerEvent) {
        if (!this.#pointers.has(e.pointerId) || !this.#gesture) return;
        this.#pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.items[this.at]?.kind !== 'image') return;
        const g = this.#gesture;
        const pts = [...this.#pointers.values()];
        if (pts.length >= 2 && g.dist > 0) {
            const c = centre(pts);
            const p = this.#fromCentre(g.x, g.y);
            this.zoom = g.zoom;
            this.tx = g.tx;
            this.ty = g.ty;
            this.#zoomAt(p.x, p.y, (g.zoom * spread(pts)) / g.dist);
            this.tx += c.x - g.x;
            this.ty += c.y - g.y;
        } else if (this.zoom > 1) {
            this.tx = g.tx + (e.clientX - g.x);
            this.ty = g.ty + (e.clientY - g.y);
            if (Math.hypot(e.clientX - g.x, e.clientY - g.y) >= TAP) this.panning = true;
        }
    }

    #up(e: PointerEvent) {
        const g = this.#gesture;
        if (!this.#pointers.has(e.pointerId) || !g) return;
        const single = this.#pointers.size === 1;
        this.#pointers.delete(e.pointerId);
        if (this.#pointers.size) {
            // A finger of a pinch lifted: the other carries on from here.
            this.#begin(e.timeStamp);
            return;
        }
        this.#gesture = null;
        this.panning = false;
        const pinched = this.#pinched;
        this.#pinched = false;
        if (!single || pinched || e.type === 'pointercancel') return;
        const dx = e.clientX - g.x;
        const dy = e.clientY - g.y;
        const dt = e.timeStamp - g.t;
        const kind = this.items[this.at]?.kind;
        // A tap on the backdrop, not the item: pressed and let go there
        // without a drag (a pan of a zoomed picture that ends off it is not
        // one). It acts on the click that follows, as the sheet's scrim
        // does, so a touch's click does not land on the chat underneath.
        if (this.#onBackdrop && Math.hypot(dx, dy) < TAP) {
            this.#backdropTapped = true;
            return;
        }
        if (this.zoom === 1 || kind !== 'image') {
            if (Math.abs(dx) > SWIPE && Math.abs(dx) > 1.5 * Math.abs(dy) && dt < 800) {
                this.go(this.at + (dx < 0 ? 1 : -1));
                return;
            }
            if (dy > SWIPE * 1.5 && dy > 1.5 * Math.abs(dx) && dt < 800 && e.pointerType !== 'mouse') {
                this.#close();
                return;
            }
        }
        // A click on a picture toggles fit and real size, at the point
        // clicked: a press let go where it went down, not a pan.
        if (kind === 'image' && e.pointerType === 'mouse' && this.#onPhoto && Math.hypot(dx, dy) < TAP) {
            this.#toggleZoom(e.clientX, e.clientY);
            return;
        }
        // A double tap on a picture, by touch; a single one shows or hides
        // the controls, once the double tap's moment has passed.
        if (kind === 'image' && e.pointerType !== 'mouse' && Math.hypot(dx, dy) < 10 && dt < 300) {
            const last = this.#lastTap;
            clearTimeout(this.#tapWait);
            this.#tapWait = undefined;
            if (e.timeStamp - last.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
                this.#lastTap = { t: 0, x: 0, y: 0 };
                this.#toggleZoom(e.clientX, e.clientY);
                this.#fade?.poke();
            } else {
                this.#lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
                if (this.#onPhoto) {
                    this.#tapWait = setTimeout(() => {
                        this.#tapWait = undefined;
                        this.#fade?.toggle();
                    }, DOUBLE_TAP_MS);
                }
            }
            return;
        }
        // A tap on a video (its own controls answer it too).
        if (kind === 'video' && e.pointerType !== 'mouse' && this.#onMovie && Math.hypot(dx, dy) < 10 && dt < 300) this.#fade?.toggle();
    }

    /**
     * The empty stage around the item closes the viewer, as Telegram's does;
     * only a strip at each side, the arrow's, steps instead, and closes too
     * where there is nothing more that way.
     */
    #backdropClick(e: MouseEvent) {
        if (!this.#backdropTapped || e.composedPath()[0] !== e.currentTarget) return;
        this.#backdropTapped = false;
        // The controls gone, the first tap anywhere is for them: where the
        // close button was is no place for the viewer to vanish.
        if (this.#hiddenAtDown) {
            this.#fade?.show();
            return;
        }
        const clientX = e.clientX;
        const r = this.renderRoot.querySelector('.stage')?.getBoundingClientRect();
        if (r && this.items.length > 1) {
            if (clientX - r.left < EDGE && this.at > 0) {
                this.go(this.at - 1);
                return;
            }
            if (r.right - clientX < EDGE && this.at < this.items.length - 1) {
                this.go(this.at + 1);
                return;
            }
        }
        this.#close();
    }

    // -- the host's doors -----------------------------------------------

    /**
     * Save: the desktop shell's save dialog, a browser's download, the Android
     * app's public Downloads folder (state/android-files.ts). Not in an
     * Android shell without that bridge, whose `file_save` writes into the
     * app's private storage, where the reader would never find it.
     */
    get #canSave(): boolean {
        return !androidShell() || this.store.canShareFiles;
    }

    /** Open with: a video or sound this engine cannot play, to another app. Not in a browser, whose tab has the same engine. */
    #canOpen(item: ViewerItem): boolean {
        return (item.kind === 'video' || item.kind === 'audio') && (this.store.canShareFiles || (!androidShell() && !!this.store.backend?.files?.open));
    }

    /**
     * Forward: the message the item came in, as its bubble's Forward… does
     * (chat-actions.ts), on every platform. Not a retracted
     * message's, nor out of a secret chat, Telegram's or OTR's (both refuse
     * it), nor an item shown without its message.
     */
    #canForward(item: ViewerItem): boolean {
        const s = item.source;
        if (!s || s.message.retracted) return false;
        const row = this.store.state.chats?.find((c) => sameChat(c, s.acc, s.chat));
        return !isMtproto(row) && !isSecret(row);
    }

    /**
     * Full screen where the engine has the Fullscreen API. Not in the
     * Android app: wry's WebChromeClient answers `onShowCustomView` by
     * hiding the view at once, and the viewer already takes the window.
     */
    get #canFullscreen(): boolean {
        return !androidShell() && document.fullscreenEnabled === true && typeof HTMLElement.prototype.requestFullscreen === 'function';
    }

    async #toggleFullscreen() {
        try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else await this.renderRoot.querySelector<HTMLElement>('.frame')?.requestFullscreen();
        } catch {
            // Refused (no gesture the engine counts, or an embedder that says no): the viewer stays as it is.
        }
    }

    #save(item: ViewerItem) {
        return saveAttachment(this.store, item);
    }

    /**
     * Copy: a picture shown, onto the clipboard (`Store.copyImage`: on the Mac
     * as it is, PNG and TIFF; on Linux as it is and PNG; a PNG on the async
     * clipboard elsewhere). Not a
     * video or a sound: a clipboard takes no such file from a page.
     */
    #canCopy(item: ViewerItem): boolean {
        return item.kind === 'image' && !!this.srcs[item.key];
    }

    #copy(item: ViewerItem) {
        const src = this.srcs[item.key];
        return src ? this.store.copyImage(src, item.mime) : Promise.resolve();
    }

    /** The picture's own menu (Copy, Save), not the webview's: WKWebView's "Copy Image" does not reach the clipboard. */
    #menu(e: MouseEvent, item: ViewerItem) {
        e.preventDefault();
        this.store.ui.menu({
            x: e.clientX,
            y: e.clientY,
            items: [
                { label: t('Copy image'), icon: 'contentCopy', run: () => void this.#copy(item) },
                this.#canSave ? { label: t('Save'), icon: 'save', run: () => void this.#save(item) } : null,
            ],
        });
    }

    /**
     * The forward picker, the viewer closed first, as Telegram does: a single
     * pick opens the target chat with the forward over its composer, which
     * the viewer would cover. The preview is taken before the close.
     */
    #forward(item: ViewerItem) {
        const s = item.source;
        if (!s) return;
        const m = s.message;
        // The picture shown, not the whole album it is one of (`forwardProps`).
        const at = messageAttachments(m).findIndex((a) => !!a.url && a.url === item.url);
        const props = forwardProps(this.store, s.acc, s.chat, m, at < 0 ? undefined : at);
        closeMediaSheets(this.store);
        this.store.ui.open('forward', props);
    }

    /**
     * The shown item's place in timeline order (issue #254): `pagingOrder`
     * turns an album so the tapped picture comes first, but the counter
     * says where it stands in the chat, by its place in its message.
     */
    #position(): number {
        const here = this.items[this.at];
        if (!here?.source) return this.at;
        let start = this.at;
        while (start > 0 && sameAlbum(this.items[start - 1]!, here)) start--;
        let end = this.at;
        while (end < this.items.length - 1 && sameAlbum(this.items[end + 1]!, here)) end++;
        const files = messageAttachments(here.source.message);
        const place = (i: ViewerItem) => files.findIndex((a) => !!a.url && a.url === i.url);
        const mine = place(here);
        if (mine < 0) return this.at;
        return start + this.items.slice(start, end + 1).filter((i) => place(i) < mine).length;
    }

    // -- drawing ---------------------------------------------------------

    override render() {
        const item = this.items[this.at];
        const n = this.items.length;
        const title = item ? item.name || (item.animation ? t('GIF') : kindLabel(item.kind)) : '';
        const zoomable = !!item && item.kind === 'image' && !!this.srcs[item.key] && !this.failed[item.key];
        // The time is its own span: a phone drops it to keep the size in sight.
        const when = item?.ts ? html`${longDate(item.ts)}<span class="time">, ${clock(item.ts)}</span>` : null;
        const meta = item ? [item.author || null, when, item.size ? sizeText(item.size) : null].filter((x) => x !== null) : [];
        // Clear of the window buttons the page draws on Linux, which show faintly through the backdrop.
        // Top right only the close: no title
        // and no tools up there (the sheet bare, its header empty), the file
        // and the counter at the bottom left, the tools at the bottom right,
        // in a band that fades in over the picture's lower edge.
        return html`<aim-sheet data-sheet="media-viewer" stage bare own-close heading=${title}>
            <div
                class="frame ${item ? item.kind : ''} ${this.chrome ? '' : 'chrome-off'}"
                @pointerdown=${this.#framePointer}
                @pointermove=${this.#framePointer}
                @pointerleave=${this.#frameLeave}
                @focusin=${this.#frameFocus}
            >
                <div
                    class="stage ${this.panning ? 'panning' : ''}"
                    tabindex="-1"
                    autofocus
                    @pointerdown=${this.#down}
                    @pointermove=${this.#move}
                    @pointerup=${this.#up}
                    @pointercancel=${this.#up}
                    @click=${this.#backdropClick}
                    @wheel=${this.#wheel}
                >
                    ${item ? this.#content(item) : nothing}
                    ${n > 1
                        ? html`<button class="step prev" title=${t('Previous')} ?disabled=${this.at <= 0} @click=${() => this.go(this.at - 1)}>
                                  ${icon('chevronLeft', 26)}<span class="sr-only">${t('Previous')}</span>
                              </button>
                              <button class="step next" title=${t('Next')} ?disabled=${this.at >= n - 1} @click=${() => this.go(this.at + 1)}>
                                  ${icon('chevronRight', 26)}<span class="sr-only">${t('Next')}</span>
                              </button>`
                        : nothing}
                </div>
                <button class="shut" title=${t('Close')} @click=${() => this.#close()}>
                    ${icon('close', 22)}<span class="sr-only">${t('Close')}</span>
                </button>
                <div class="band">
                    ${item
                        ? html`<div class="info">
                              <div class="file">
                                  <span class="name">${title}</span>
                                  ${meta.length ? html`<span class="meta">${meta.map((x, i) => (i ? html` · ${x}` : x))}</span>` : nothing}
                              </div>
                              ${n > 1 ? html`<span class="pos" aria-live="polite">${t('{n} of {total}', { n: this.#position() + 1, total: n })}</span>` : nothing}
                          </div>`
                        : nothing}
                    <div class="tools">
                        ${zoomable
                            ? html`<span class="zoom">
                                  <button class="tool zoom-out" title=${t('Zoom out')} ?disabled=${this.zoom <= 1} @click=${() => this.#zoomAt(0, 0, this.zoom / 1.5)}>
                                      ${icon('zoomOut', 18)}<span class="sr-only">${t('Zoom out')}</span>
                                  </button>
                                  <button class="tool pct" title=${t('Fit to window')} @click=${() => this.#resetZoom()}>${this.#percent()}%</button>
                                  <button class="tool zoom-in" title=${t('Zoom in')} ?disabled=${this.zoom >= MAX_ZOOM} @click=${() => this.#zoomAt(0, 0, this.zoom * 1.5)}>
                                      ${icon('zoomIn', 18)}<span class="sr-only">${t('Zoom in')}</span>
                                  </button>
                              </span>`
                            : nothing}
                        ${item && item.kind !== 'audio' && this.#canFullscreen
                            ? html`<button
                                  class="tool fs"
                                  title=${this.fullscreen ? t('Exit full screen') : t('Full screen')}
                                  @click=${() => void this.#toggleFullscreen()}
                              >
                                  ${icon(this.fullscreen ? 'fullscreenExit' : 'fullscreen', 18)}
                                  <span class="sr-only">${this.fullscreen ? t('Exit full screen') : t('Full screen')}</span>
                              </button>`
                            : nothing}
                        ${item && this.#canForward(item)
                            ? html`<button class="tool forward" title=${t('Forward…')} @click=${() => this.#forward(item)}>
                                  ${icon('forwardTo', 18)}<span class="sr-only">${t('Forward…')}</span>
                              </button>`
                            : nothing}
                        ${item && this.#canCopy(item)
                            ? html`<button class="tool copy" title=${t('Copy image')} @click=${() => void this.#copy(item)}>
                                  ${icon('contentCopy', 18)}<span class="sr-only">${t('Copy image')}</span>
                              </button>`
                            : nothing}
                        ${item && this.#canSave
                            ? html`<button class="tool save" title=${t('Save')} @click=${() => void this.#save(item)}>
                                  ${icon('save', 18)}<span class="sr-only">${t('Save')}</span>
                              </button>`
                            : nothing}
                    </div>
                </div>
            </div>
        </aim-sheet>`;
    }

    #content(item: ViewerItem) {
        const failed = this.failed[item.key];
        if (failed === 'show') {
            // The engine's own words for it are the log's and the tooltip's.
            return html`<div class="notice unsupported" role="status" title=${this.why[item.key] || nothing}>
                ${icon('attachFile', 40)}
                <span>${t('This file cannot be shown here.')}</span>
                ${this.#canOpen(item) ? html`<button class="btn open" @click=${() => openAttachment(this.store, item.url, item.mime, item.name)}>${t('Open with')}</button>` : nothing}
                ${this.#canSave ? html`<button class="btn save" @click=${() => void this.#save(item)}>${t('Save')}</button>` : nothing}
                ${this.#canForward(item) ? html`<button class="btn forward" @click=${() => this.#forward(item)}>${t('Forward…')}</button>` : nothing}
            </div>`;
        }
        if (failed === 'fetch') {
            return html`<div class="notice failed" role="status">
                <span>${t('Could not fetch it')}</span>
                <button class="btn retry" @click=${() => this.#retry(item)}>${t('Try again')}</button>
            </div>`;
        }
        const src = this.srcs[item.key];
        if (!src && this.#waiting(item) && this.store.state.transfers[item.url]?.state !== 'active') {
            return html`${item.poster ? html`<img class="under" src=${item.poster} alt="" />` : nothing}
                <div class="notice waiting" role="status">
                    <button class="btn fetch" @click=${() => this.store.loadAttachment(item.url, item.mime, item.size || undefined)}>
                        ${icon('download', 20)}<span>${item.size ? sizeText(item.size) : t('Download')}</span>
                    </button>
                </div>`;
        }
        if (!src) {
            return html`${item.poster ? html`<img class="under" src=${item.poster} alt="" />` : nothing}
                <div class="notice loading" role="status">${t('Loading…')}</div>`;
        }
        switch (item.kind) {
            case 'image':
                return html`<img
                    class="photo ${this.zoom > 1 ? 'zoomed' : ''}"
                    src=${src}
                    alt=${item.name || t('Photo')}
                    draggable="false"
                    @contextmenu=${(e: MouseEvent) => this.#menu(e, item)}
                    style="transform: translate(${this.tx}px, ${this.ty}px) scale(${this.zoom})"
                    @load=${() => this.requestUpdate()}
                    @error=${(e: Event) => this.#undecodable(item, e)}
                />`;
            case 'video': {
                // A GIF as the bubble plays it: muted, looping by hand from
                // its end (message-row's `replay`: WebKitGTK hangs on `loop`
                // over an H.264 MP4), no controls and no length.
                if (item.animation) {
                    return html`<video
                        class="movie animation"
                        src=${src}
                        poster=${item.poster || nothing}
                        muted
                        .muted=${true}
                        autoplay
                        playsinline
                        disablepictureinpicture
                        @ended=${replay}
                        @error=${(e: Event) => this.#undecodable(item, e)}
                    ></video>`;
                }
                // The video the bubble was playing goes on from where it stood, and plays only if it was playing.
                const from = this.#fromFor(item);
                return html`<video
                    class="movie"
                    src=${src}
                    poster=${item.poster || nothing}
                    controls
                    playsinline
                    ?autoplay=${!from}
                    preload="metadata"
                    controlslist=${androidShell() ? 'nofullscreen' : nothing}
                    @loadedmetadata=${from ? (e: Event) => this.#goOn(e.target as HTMLVideoElement, from) : nothing}
                    @timeupdate=${this.#isFromItem(item) ? (e: Event) => (this.#fromAt = (e.target as HTMLVideoElement).currentTime) : nothing}
                    @play=${sounding}
                    @pause=${silent}
                    @error=${(e: Event) => this.#undecodable(item, e)}
                ></video>`;
            }
            case 'audio': {
                const length = item.duration || this.lengths[item.key] || 0;
                // The sound the bubble was playing goes on from where it stood, as a video does.
                const from = this.#fromFor(item);
                return html`<div class="sound">
                    ${icon('volumeUp', 56)}
                    <span class="name">${item.name || t('Audio')}</span>
                    ${length ? html`<span class="length">${duration(length)}</span>` : nothing}
                    <audio
                        src=${src}
                        controls
                        ?autoplay=${!from}
                        preload="metadata"
                        @loadedmetadata=${(e: Event) => {
                            const d = (e.target as HTMLAudioElement).duration;
                            if (Number.isFinite(d) && d > 0) this.lengths = { ...this.lengths, [item.key]: Math.round(d * 1000) };
                            if (from) this.#goOn(e.target as HTMLAudioElement, from);
                        }}
                        @timeupdate=${this.#isFromItem(item) ? (e: Event) => (this.#fromAt = (e.target as HTMLAudioElement).currentTime) : nothing}
                        @play=${sounding}
                        @pause=${silent}
                        @error=${(e: Event) => this.#undecodable(item, e)}
                    ></audio>
                </div>`;
            }
        }
    }
}

/**
 * The viewer's sound and video are players as the bubbles' are
 * (state/voice-playback.ts): one starting hushes whatever else sounds, a
 * voice note in a chat included, and a note started later hushes them.
 */
function sounding(e: Event): void {
    voicePlayback.started(soundingOf(e.currentTarget as HTMLMediaElement));
}

function silent(e: Event): void {
    voicePlayback.stopped(soundingOf(e.currentTarget as HTMLMediaElement));
}

/** A GIF at its end: from the start again. */
function replay(e: Event): void {
    const v = e.currentTarget as HTMLVideoElement;
    v.currentTime = 0;
    void v.play()?.catch(() => undefined);
}

function kindLabel(kind: ViewerKind): string {
    return kind === 'image' ? t('Photo') : kind === 'video' ? t('Video') : t('Audio');
}

function centre(pts: Array<{ x: number; y: number }>): { x: number; y: number } {
    const n = pts.length || 1;
    return { x: pts.reduce((s, p) => s + p.x, 0) / n, y: pts.reduce((s, p) => s + p.y, 0) / n };
}

function spread(pts: Array<{ x: number; y: number }>): number {
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
}

/**
 * Close the media sheets over the chat an action goes to (the viewer's
 * Forward, the browser's Show in chat: issue #253), and with `profiles` the
 * profile sheet the browser was opened from. Only the modal sheets: a column
 * beside the chat (`ui.state.attached`) stays.
 */
export function closeMediaSheets(store: Store, profiles = false): void {
    for (const kind of ['media-viewer', 'media-browser', ...(profiles ? ['contact-info', 'muc-details', 'muc-people'] : [])]) store.ui.closeKind(kind);
}

registerDialog('media-viewer', { surfaces: ['modal'] }, (props, { store }) => {
    const items = Array.isArray(props.items) ? (props.items as ViewerItem[]) : [];
    const from = (props.from as PlayFrom | undefined) ?? null;
    return html`<aim-media-viewer .store=${store} .items=${items} .index=${Number(props.index ?? 0)} .from=${from}></aim-media-viewer>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-media-viewer': AimMediaViewer;
    }
}
