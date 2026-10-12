import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { MediaCounts, Message } from '../protocol/model.js';
import { isVoiceNote, sameChat } from '../protocol/model.js';
import { inlineThumb } from '../protocol/thumbs.js';
import type { AppState, Store } from '../state/store.js';
import {
    MEDIA_TABS,
    MediaList,
    groupByMonth,
    mediaCounts,
    totalMedia,
    type MediaItem,
    type MediaListState,
    type MediaSection,
    type MediaTab,
} from '../state/media.js';
import { duration, longDate, shortJid } from './format.js';
import { icon } from './icon.js';
import { link, linkRanges } from './linkify.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { sizeText } from './format.js';
import { saveAttachment } from './file-actions.js';
import './sheet.js';
import './voice-note.js';
import { openMediaViewer, viewerItem } from './media-viewer.js';

/*
 * The media browser (MEDIA.md §5.1): a chat's pictures and videos, files,
 * voice notes and links, newest first, in month sections, paged from the
 * last row. The sheets `ContactDetails` and `MucDetails`
 * open through `<aim-media-entry>`.
 *
 * What a cell shows is decided as a bubble decides it (`message-row.ts`):
 * the bytes the page fetched when it has them, else the thumbnail the
 * message itself carried, else a placeholder -- and a picture is fetched
 * under the autofetch policy (`Store.fetchPreview`), so a cell the policy
 * declines shows a download glyph and waits for a tap. Nothing here binds a
 * remote URL into the DOM, for the reason given in `message-row.ts`.
 */

const TAB_LABEL: Readonly<Record<MediaTab, () => string>> = {
    media: () => t('Media'),
    file: () => t('Files'),
    audio: () => t('Voice'),
    link: () => t('Links'),
};

/** The count a tab shows beside its name, from `message media_counts`. */
function tabCount(counts: MediaCounts | undefined, tab: MediaTab): number | undefined {
    if (!counts) return undefined;
    return counts[tab];
}

/** Who a row is from, in the words a bubble uses. */
export function itemAuthor(m: Message, chat: string): string {
    if (m.is_outgoing) return t('You');
    return m.nick || (m.from_jid ?? '').split('/')[1] || shortJid(m.from_jid || chat);
}

@customElement('aim-media-browser')
export class AimMediaBrowser extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .tabs {
                display: flex;
                gap: 4px;
                margin-bottom: 12px;
            }

            .tab {
                flex: 1;
                padding: 8px 4px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .tab[aria-selected='true'] {
                background: var(--field);
                color: var(--text-primary);
                font-weight: 600;
            }

            .tab .n {
                font-weight: normal;
                color: var(--text-dim);
                margin-left: 4px;
            }

            .month {
                position: sticky;
                top: 0;
                z-index: 1;
                padding: 8px 2px 6px;
                background: var(--surface);
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
                text-transform: capitalize;
            }

            .grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
                gap: 3px;
            }

            @media (max-width: 480px) {
                .grid {
                    grid-template-columns: repeat(3, 1fr);
                }
            }

            .cell {
                position: relative;
                aspect-ratio: 1;
                overflow: hidden;
                border-radius: 4px;
                background: var(--field);
                display: flex;
                align-items: center;
                justify-content: center;
                color: var(--text-dim);
            }

            .cell img {
                width: 100%;
                height: 100%;
                object-fit: cover;
                display: block;
            }

            .cell.video::after {
                content: '';
            }

            .cell .badge {
                position: absolute;
                right: 4px;
                bottom: 4px;
                display: inline-flex;
                align-items: center;
                gap: 2px;
                padding: 1px 5px;
                border-radius: var(--radius-control);
                background: rgba(0, 0, 0, 0.55);
                color: #fff;
                font-size: var(--font-size-small);
            }

            .cell .fetch {
                position: absolute;
                inset: 0;
                display: flex;
                align-items: center;
                justify-content: center;
                color: var(--text-dim);
            }

            .cell progress {
                position: absolute;
                left: 6px;
                right: 6px;
                bottom: 6px;
                width: auto;
                height: 4px;
            }

            .list {
                display: flex;
                flex-direction: column;
            }

            .row {
                display: grid;
                grid-template-columns: auto 1fr auto;
                align-items: center;
                gap: 10px;
                padding: 8px 2px;
                border-bottom: var(--hairline-width) solid var(--hairline);
                min-width: 0;
            }

            .row .two {
                display: flex;
                flex-direction: column;
                min-width: 0;
            }

            .row .l1 {
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .row .l1 a {
                color: var(--accent-deep);
                text-decoration: none;
            }

            .row .l1 a:hover {
                text-decoration: underline;
            }

            .row .l2 {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .row .kind {
                color: var(--text-dim);
            }

            .row .acts {
                display: flex;
                gap: 2px;
            }

            .row.voice {
                grid-template-columns: 1fr auto;
            }

            .row.voice aim-voice-note {
                min-width: 0;
            }

            .link-button {
                padding: 4px 8px;
                border-radius: var(--radius-control);
                color: var(--accent-deep);
                font-size: var(--font-size-small);
            }

            .link-button:hover {
                background: var(--menu-hover);
            }

            .status {
                margin: 24px 0;
                text-align: center;
                color: var(--text-dim);
            }

            .more {
                display: block;
                margin: 12px auto;
            }

            .sentinel {
                height: 1px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The chat as the list names it, '' for every chat of the account. */
    @property({ type: String }) jid = '';

    /** The chat's name, for the heading. */
    @property({ type: String }) name = '';

    @state() private list: MediaListState = { tab: 'media', items: [], loading: false, loaded: false, failed: false, complete: false };

    @state() private snapshot!: AppState;

    #list: MediaList | null = null;
    #unsubscribe: Array<() => void> = [];
    /** Pictures already asked for, so a re-render asks nothing twice. */
    #asked = new Set<string>();
    #observer: IntersectionObserver | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.snapshot = this.store.state;
        this.#list = new MediaList(this.store.backend, this.acc, this.jid);
        this.#unsubscribe = [
            this.#list.subscribe((s) => (this.list = s)),
            this.store.subscribe((s) => (this.snapshot = s)),
            mediaCounts(this.store).subscribe(() => this.requestUpdate()),
        ];
        this.#list.pick('media');
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const fn of this.#unsubscribe) fn();
        this.#unsubscribe = [];
        this.#list?.dispose();
        this.#list = null;
        this.#observer?.disconnect();
        this.#observer = null;
    }

    /** The list, for a test to drive. */
    get mediaList(): MediaList | null {
        return this.#list;
    }

    override updated() {
        // Pictures not yet asked for go under the policy now, once each.
        for (const item of this.list.items) {
            const a = item.attachment;
            if (!a || item.kind !== 'image' || this.#asked.has(a.url)) continue;
            this.#asked.add(a.url);
            this.store.fetchPreview(item.message, a);
        }
        this.#watchEnd();
    }

    /** Page in the next rows as the end of the list comes into view. */
    #watchEnd() {
        const end = this.renderRoot.querySelector('.sentinel');
        if (!end || typeof IntersectionObserver === 'undefined') return;
        if (!this.#observer) {
            this.#observer = new IntersectionObserver((entries) => {
                if (entries.some((e) => e.isIntersecting)) this.#list?.loadMore();
            });
        }
        this.#observer.disconnect();
        this.#observer.observe(end);
    }

    override render() {
        const counts = mediaCounts(this.store).get(this.acc, this.jid);
        const heading = this.name ? t('Media — {name}', { name: this.name }) : t('Media, files and links');
        return html`<aim-sheet heading=${heading} style="--sheet-width: 680px">
            <div class="tabs" role="tablist">
                ${MEDIA_TABS.map((tab) => {
                    const n = tabCount(counts, tab);
                    return html`<button
                        class="tab"
                        role="tab"
                        data-tab=${tab}
                        aria-selected=${this.list.tab === tab ? 'true' : 'false'}
                        @click=${() => this.#list?.pick(tab)}
                    >
                        ${TAB_LABEL[tab]()}${n ? html`<span class="n">${n}</span>` : nothing}
                    </button>`;
                })}
            </div>
            ${this.#body()}
        </aim-sheet>`;
    }

    #body() {
        const s = this.list;
        if (s.failed) {
            return html`<p class="status">
                ${t('The media list could not be read.')}
                <button class="link-button" @click=${() => this.#list?.retry()}>${t('Try again')}</button>
            </p>`;
        }
        if (s.loaded && !s.items.length) return html`<p class="status">${this.#empty(s.tab)}</p>`;
        const sections = groupByMonth(s.items);
        return html`${sections.map((sec) => this.#section(sec, s.tab))}
            ${s.loading ? html`<p class="status">${t('Loading…')}</p>` : nothing}
            ${!s.complete && s.loaded && !s.loading
                ? html`<button class="btn btn--quiet more" @click=${() => this.#list?.loadMore()}>${t('Show more')}</button>`
                : nothing}
            <div class="sentinel"></div>`;
    }

    #empty(tab: MediaTab): string {
        switch (tab) {
            case 'media':
                return t('No photos or videos here yet.');
            case 'file':
                return t('No files here yet.');
            case 'audio':
                return t('No voice messages here yet.');
            case 'link':
                return t('No links here yet.');
        }
    }

    #section(sec: MediaSection, tab: MediaTab) {
        return html`<div class="month" data-month=${sec.key}>${sec.label}</div>
            ${tab === 'media'
                ? html`<div class="grid">${sec.items.map((i) => this.#cell(i))}</div>`
                : html`<div class="list">${sec.items.map((i) => this.#row(i, tab))}</div>`}`;
    }

    // -- the grid --------------------------------------------------------

    #cell(item: MediaItem) {
        const a = item.attachment!;
        const tr = this.snapshot.transfers[a.url];
        const shown = tr?.state === 'done' && item.kind === 'image' ? tr.src : inlineThumb(a.thumb);
        const title = a.name || (item.kind === 'video' ? t('Video') : t('Photo'));
        const waiting = !shown && item.kind === 'image' && (!tr || tr.state === 'idle' || tr.state === 'failed');
        return html`<button
            class="cell ${item.kind}"
            data-key=${item.key}
            title=${title}
            @click=${() => this.#open(item)}
            @contextmenu=${(e: MouseEvent) => this.#menu(e, item)}
        >
            ${shown ? html`<img src=${shown} alt=${title} decoding="async" loading="lazy" />` : icon(item.kind === 'video' ? 'videoCam' : 'image', 28)}
            ${waiting ? html`<span class="fetch">${icon('download', 26)}</span>` : nothing}
            ${item.kind === 'video'
                ? html`<span class="badge">${icon('playArrow', 14)}${a.duration ? duration(a.duration) : nothing}</span>`
                : nothing}
            ${tr?.state === 'active' ? html`<progress .value=${tr.loaded} .max=${tr.total || 1}></progress>` : nothing}
        </button>`;
    }

    // -- the lists -------------------------------------------------------

    /** A message's address as the message draws it: the link guard asks before it leaves the app. */
    #link(text: string) {
        const r = linkRanges(text)[0];
        return r ? link(text, r) : text;
    }

    #row(item: MediaItem, tab: MediaTab) {
        const m = item.message;
        const when = `${itemAuthor(m, item.chat)} · ${longDate(item.ts)}`;
        if (tab === 'link') {
            return html`<div class="row link" data-key=${item.key}>
                <span class="kind">${icon('link', 20)}</span>
                <div class="two">
                    <span class="l1">${this.#link(item.link)}</span>
                    <span class="l2">${when}</span>
                </div>
                <div class="acts">${this.#showButton(item)}</div>
            </div>`;
        }
        const a = item.attachment!;
        const tr = this.snapshot.transfers[a.url];
        if (tab === 'audio') {
            return html`<div class="row voice" data-key=${item.key}>
                <div class="two">
                    <aim-voice-note
                        .src=${tr?.state === 'done' ? tr.src : ''}
                        .state=${tr?.state ?? ''}
                        .duration=${isVoiceNote(a) ? (a.duration ?? 0) : 0}
                        @want-load=${() => this.store.loadAttachment(a.url, a.mime, a.size)}
                    ></aim-voice-note>
                    <span class="l2">${when}</span>
                </div>
                <div class="acts">${this.#saveButton(item)}${this.#showButton(item)}</div>
            </div>`;
        }
        return html`<div class="row file" data-key=${item.key}>
            <span class="kind">${icon('attachFile', 20)}</span>
            <div class="two">
                <span class="l1">${a.name || a.url}</span>
                <span class="l2">${a.size ? `${sizeText(a.size)} · ` : ''}${when}</span>
            </div>
            <div class="acts">${this.#saveButton(item)}${this.#showButton(item)}</div>
        </div>`;
    }

    #saveButton(item: MediaItem) {
        return html`<button class="link-button save" @click=${() => void this.#save(item)}>${t('Save')}</button>`;
    }

    #showButton(item: MediaItem) {
        return html`<button class="link-button show" @click=${() => void this.#showInChat(item)}>${t('Show in chat')}</button>`;
    }

    // -- what a tap does -------------------------------------------------

    #open(item: MediaItem) {
        if (item.kind === 'image' || item.kind === 'video') {
            this.#view(item);
            return;
        }
        void this.#showInChat(item);
    }

    #menu(e: MouseEvent, item: MediaItem) {
        e.preventDefault();
        this.store.ui.menu({
            x: e.clientX,
            y: e.clientY,
            items: [
                item.attachment ? { label: t('Save'), icon: 'save', run: () => void this.#save(item) } : null,
                { label: t('Show in chat'), icon: 'openInNew', run: () => void this.#showInChat(item) },
            ],
        });
    }

    /**
     * Save the file through the host (the desktop shell's `file_save`, its
     * save dialog) or as the page's own download (`Store.saveAttachment`, the bubble's Save
     * too). The bytes come from the page's cache, decrypted, or are fetched
     * once -- never capped, the reader asked.
     */
    async #save(item: MediaItem) {
        const a = item.attachment;
        if (!a) return;
        await saveAttachment(this.store, a);
    }

    /** Close the browser, open the chat and land on the message, as a search hit does. */
    async #showInChat(item: MediaItem) {
        const listJid = this.jid || this.#chatOf(item.chat);
        this.store.ui.closeKind('media-browser');
        await this.store.openChat(listJid, this.acc || undefined);
        this.store.history.gotoTimestamp(item.ts, 'local');
    }

    /** The list row a history chat is on this account: the same JID, or the room's `?join` form of it. */
    #chatOf(chat: string): string {
        const chats = this.snapshot.chats;
        const acc = this.acc;
        return (chats.find((c) => sameChat(c, acc, chat)) ?? chats.find((c) => sameChat(c, acc, `${chat}?join`)))?.jid ?? chat;
    }

    // -- the viewer ------------------------------------------------------

    /**
     * The media viewer (`media-viewer.ts`) on a cell, stepping through the
     * pictures and videos this list has loaded, oldest first as a chat
     * reads, so "next" is the newer one.
     */
    #view(item: MediaItem) {
        const all = this.list.items.filter((i) => i.kind === 'image' || i.kind === 'video').reverse();
        const items = all.flatMap((i) => {
            const v = viewerItem(i.message, i.attachment!, i.chat, i.key, itemAuthor(i.message, i.chat));
            return v ? [v] : [];
        });
        const at = items.findIndex((v) => v.key === item.key);
        if (at >= 0) openMediaViewer(this.store, items, at);
    }
}

/**
 * The row a details page shows: "Media, files and links", with how many
 * once `message media_counts` has answered, opening the browser on the chat.
 */
@customElement('aim-media-entry')
export class AimMediaEntry extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            .entry {
                display: flex;
                align-items: center;
                gap: 10px;
                width: 100%;
                padding: 8px 10px;
                border-radius: var(--radius-control);
                text-align: left;
            }

            .entry:hover {
                background: var(--menu-hover);
            }

            .entry .grow {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    @property({ type: String }) name = '';

    #unsubscribe: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.#unsubscribe = mediaCounts(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        this.#unsubscribe = null;
    }

    override render() {
        const n = totalMedia(mediaCounts(this.store).get(this.acc, this.jid));
        return html`<button class="entry media-entry" @click=${this.#open}>
            ${icon('image', 20)}
            <span class="grow">${t('Media, files and links')}</span>
            ${n ? html`<span class="dim count">${tn('{n} item', '{n} items', n)}</span>` : nothing}
            ${icon('chevronRight', 18)}
        </button>`;
    }

    #open() {
        this.store.ui.open('media-browser', { acc: this.acc, jid: this.jid, name: this.name });
    }
}

registerSheet('media-browser', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-media-browser
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .name=${String(props.name ?? '')}
    ></aim-media-browser>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-media-browser': AimMediaBrowser;
        'aim-media-entry': AimMediaEntry;
    }
}
