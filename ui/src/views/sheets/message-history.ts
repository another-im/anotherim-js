import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { MessageRevision } from '../../protocol/generated/api.js';
import type { Store } from '../../state/store.js';
import { isXdcFile } from '../../protocol/webxdc.js';
import { attachmentMediaKind, type Attachment } from '../../protocol/model.js';
import { clock, dayLabel, shortSize } from '../format.js';
import { openTapped, type TapFile } from '../file-tap.js';
import { icon, type IconName } from '../icon.js';
import { sharedStyles } from '../shared-styles.js';
import { registerDialog } from './registry.js';
import { t } from '../../i18n/index.js';
import '../sheet.js';

/*
 * "Edit history": every form of one message tacky kept (`message
 * revisions`), oldest first -- what it said at first, each edit, and its
 * retraction, which reads as one more edit to "Message retracted". A message
 * is never deleted, so every edit and retraction is here; one made by an
 * older build may have kept nothing.
 */

/** What a kept form is called in the list. */
export function revisionLabel(r: Pick<MessageRevision, 'kind'>, first: boolean, disappeared = false): string {
    if (r.kind === 'retract') return disappeared ? t('Disappeared') : t('Retracted');
    if (r.kind === 'original' || first) return t('Original');
    return t('Edited');
}

/** What a kept form's file is, for its card's glyph and word. */
export type RevisionFileKind = 'app' | 'image' | 'video' | 'audio' | 'file';

/** One file of a kept form, as its card shows it. */
export interface RevisionFile {
    url: string;
    name: string;
    mime: string;
    size: number;
    kind: RevisionFileKind;
}

/** An encrypted share's URL (XEP-0454): its key is in the fragment, never words. */
const SEALED_URL = /^aes(?:gcm|cbc):\/\/\S+$/i;

const IMAGE_NAME = /\.(?:jpe?g|png|gif|webp|avif|heic|heif|bmp)$/i;
const VIDEO_NAME = /\.(?:mp4|m4v|mov|webm|mkv|3gp)$/i;

/** A file's name from its URL's last segment, query and fragment (an encrypted share's key) dropped. */
function urlName(url: string): string {
    const last = url.replace(/[?#].*$/, '').split('/').pop() ?? '';
    try {
        return decodeURIComponent(last);
    } catch {
        return last;
    }
}

/** The form's files ({url name mime size} as the row named them), each with a name and a kind. */
export function revisionFiles(r: Pick<MessageRevision, 'kind' | 'attachments'>): RevisionFile[] {
    if (r.kind === 'retract') return [];
    return (r.attachments ?? []).map((raw) => {
        const a = raw as { url?: unknown; name?: unknown; mime?: unknown; size?: unknown };
        const url = typeof a.url === 'string' ? a.url : '';
        const name = (typeof a.name === 'string' && a.name) || urlName(url);
        const mime = typeof a.mime === 'string' ? a.mime : '';
        const size = typeof a.size === 'number' ? a.size : Number(a.size) || 0;
        // A form named no type: a picture or a clip without one is still known by its name.
        const type = IMAGE_NAME.test(name) ? 'image' : VIDEO_NAME.test(name) ? 'video' : '';
        const media = attachmentMediaKind({ mime, type, kind: '' } as Pick<Attachment, 'type' | 'mime' | 'kind'>);
        const kind: RevisionFileKind = isXdcFile({ mime, name }) ? 'app' : media;
        return { url, name, mime, size, kind };
    });
}

/**
 * The form's own words: its body without the lines that are only its
 * files' URLs (the OOB fallback a file message's body is) or an encrypted
 * share's URL, whose fragment is the key -- never something to show.
 */
export function revisionWords(r: Pick<MessageRevision, 'kind' | 'body' | 'attachments'>): string {
    if (r.kind === 'retract' || !r.body) return '';
    const urls = new Set(revisionFiles(r).map((f) => f.url).filter(Boolean));
    const fallback = (word: string) => urls.has(word) || SEALED_URL.test(word);
    return r.body
        .split('\n')
        .filter((line) => {
            const words = line.trim().split(/\s+/).filter(Boolean);
            return !(words.length && words.every(fallback));
        })
        .join('\n')
        .trim();
}

/** The form's words: its text, else the names of its files; a retraction's line. Never a file's URL. */
export function revisionText(r: Pick<MessageRevision, 'kind' | 'body' | 'attachments'>, disappeared = false): string {
    if (r.kind === 'retract') return disappeared ? t('Message disappeared') : t('Message retracted');
    return revisionWords(r) || revisionFiles(r).map((f) => f.name).filter(Boolean).join(', ');
}

const FILE_ICON: Record<RevisionFileKind, IconName> = {
    app: 'apps',
    image: 'image',
    video: 'videoCam',
    audio: 'mic',
    file: 'insertDriveFile',
};

function fileWord(kind: RevisionFileKind): string {
    switch (kind) {
        case 'app':
            return t('App');
        case 'image':
            return t('Picture');
        case 'video':
            return t('Video');
        case 'audio':
            return t('Audio');
        default:
            return t('File');
    }
}

@customElement('aim-message-history')
export class AimMessageHistory extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            ol {
                margin: 0;
                padding: 0;
                list-style: none;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }

            .head {
                display: flex;
                justify-content: space-between;
                gap: 12px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                margin-bottom: 4px;
            }

            .text {
                padding: 8px 10px;
                border-radius: var(--radius-control);
                background: var(--field);
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                user-select: text;
            }

            .file {
                display: flex;
                gap: 8px;
                align-items: center;
                width: 100%;
                margin-top: 4px;
                padding: 6px 10px;
                border: 0;
                border-radius: var(--radius-control);
                background: var(--field);
                color: inherit;
                font: inherit;
                text-align: start;
                cursor: pointer;
            }

            .file:hover {
                background: var(--hover, var(--field));
            }

            .file .name {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .file .dim {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
            }

            .retract .text {
                color: var(--text-dim);
                font-style: italic;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) chat = '';
    /** The message's key (`message-key.ts`). */
    @property({ type: String }) messageKey = '';
    /** The row ended by its timer (XEP-0466, a secret chat's): its end reads as disappeared. */
    @property({ type: Boolean }) disappeared = false;

    /** null while the read is out. */
    @state() private revisions: MessageRevision[] | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.store.api.messageRevisions(this.acc, this.chat, this.messageKey).then(
            (list) => (this.revisions = Array.isArray(list) ? list : []),
            () => (this.revisions = []),
        );
    }

    /** A form's words, then its files as cards; a retraction's line. */
    #form(r: MessageRevision) {
        if (r.kind === 'retract') return html`<div class="text">${revisionText(r, this.disappeared)}</div>`;
        const files = revisionFiles(r).filter((f) => f.url);
        const words = files.length ? revisionWords(r) : revisionText(r);
        return html`${words ? html`<div class="text">${words}</div>` : nothing}
        ${files.map(
            (f, i) =>
                html`<button class="file" title=${t('Open or save')} @click=${() => this.#open(files, i)}>
                    ${icon(FILE_ICON[f.kind], 18)}
                    <span class="name">${f.name || fileWord(f.kind)}</span>
                    <span class="dim">${fileWord(f.kind)}${f.size ? ` · ${shortSize(f.size)}` : ''}</span>
                </button>`,
        )}`;
    }

    /** A file's card tapped: as in the chat, a picture or a clip in the viewer, else Open or Save…. */
    #open(files: readonly RevisionFile[], at: number) {
        const tap: TapFile[] = files.map((f, i) => ({
            key: `${i}:${f.url}`,
            url: f.url,
            name: f.name,
            mime: f.mime,
            size: f.size,
            type: f.kind === 'image' || f.kind === 'video' || f.kind === 'audio' ? f.kind : '',
        }));
        openTapped(this.store, tap, at, this.acc);
    }

    override render() {
        const list = this.revisions;
        return html`<aim-sheet data-sheet="message-history" heading=${t('Edit history')}>
            ${list === null
                ? html`<p class="dim">${t('Reading…')}</p>`
                : list.length
                  ? html`<ol>
                        ${list.map(
                            (r, i) =>
                                html`<li class=${r.kind}>
                                    <div class="head">
                                        <span>${revisionLabel(r, i === 0, this.disappeared)}</span>
                                        <span>${dayLabel(r.timestamp)}, ${clock(r.timestamp)}</span>
                                    </div>
                                    ${this.#form(r)}
                                </li>`,
                        )}
                    </ol>`
                  : html`<p class="dim">${t('No earlier versions of this message were kept.')}</p>`}
        </aim-sheet>`;
    }
}

registerDialog(
    'message-history',
    { surfaces: ['modal'] },
    (props, { store }) => html`<aim-message-history
        .store=${store}
        .acc=${String(props.acc ?? '')}
        .chat=${String(props.chat ?? '')}
        .messageKey=${String(props.messageKey ?? '')}
        .disappeared=${props.disappeared === true}
    ></aim-message-history>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-message-history': AimMessageHistory;
    }
}
