import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { LinkMetadata } from '../../protocol/model.js';
import { t } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { imageSizeOf } from '../../protocol/thumbs.js';
import { bodyLinks } from '../linkify.js';

/**
 * A link's preview under the words of a message (XEP-0511 Link Metadata):
 * the link's host, the page's title, two lines of its
 * description and the thumbnail, as the SENDER's client attached them. The
 * headline is always the host of the address itself, never the sender's
 * `site` text (no "PayPal" over another site). Nothing
 * here is fetched: the picture is drawn only from the `data:` URI the message
 * carried, so showing a preview tells no site that it was read (the setting
 * `link_previews`, Settings, Privacy).
 *
 * The card is the link, marked `data-ask` as a body's addresses are
 * (state/links.ts), so a tap asks before it leaves the app, showing the
 * address. Its picture is a button of its own: a tap on it shows that very
 * `data:` picture in the media viewer, alone (`open-attachment`, issue
 * #236), so the viewer fetches nothing either. A preview whose address is not exactly one of the body's links
 * (bodyLinks) is not drawn: the sender's words are what is linked, never a
 * card standing for another site.
 */

/** At most this many previews under one message. */
export const MAX_PREVIEWS = 3;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 400;
const MAX_SITE = 80;
/** The longest `data:` image drawn: a little over the 32 KiB thumbnail libtacky attaches, base64'd. */
export const MAX_IMAGE_URI = 64 * 1024;
const IMAGE_URI = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** One preview as drawn: its texts cleaned, its picture only a safe `data:` URI. */
export interface ShownPreview {
    url: string;
    host: string;
    site: string;
    title: string;
    description: string;
    image: string;
}

/** A sender's text made one tidy line or paragraph: no controls or bidi overrides, runs of space folded, cut to `max` characters. */
export function cleanText(s: unknown, max: number): string {
    if (typeof s !== 'string') return '';
    // Controls (but the newline, folded below), and the bidi embeddings and
    // overrides that would turn the card's words around.
    const flat = s
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/\s+/gu, ' ')
        .trim();
    const chars = [...flat];
    return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : flat;
}

/**
 * The most pixels a preview's picture may declare: a 48 KB GIF or WebP can declare a canvas WebKit pays for
 * in full when it decodes, three cards a message. A 4K frame passes; a
 * thumbnail never comes near it.
 */
export const MAX_PREVIEW_PIXELS = 10_000_000;

/** safeImage's answers, by URI: a row is drawn again and again. */
const checked = new Map<string, boolean>();
const CHECKED_MAX = 256;

/** Whether a `data:` URI's picture declares a size, and one within MAX_PREVIEW_PIXELS; an unread header is refused. */
function sizeAllowed(uri: string): boolean {
    const hit = checked.get(uri);
    if (hit !== undefined) return hit;
    let ok = false;
    try {
        const bin = atob(uri.slice(uri.indexOf(',') + 1));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const size = imageSizeOf(bytes);
        ok = !!size && size.width > 0 && size.height > 0 && size.width * size.height <= MAX_PREVIEW_PIXELS;
    } catch {
        ok = false;
    }
    if (checked.size >= CHECKED_MAX) checked.delete(checked.keys().next().value!);
    checked.set(uri, ok);
    return ok;
}

/**
 * The picture of a preview, or '' unless it is a `data:` PNG, JPEG, GIF or
 * WebP small enough, in bytes and in the pixels its header declares.
 */
export function safeImage(s: unknown): string {
    if (typeof s !== 'string' || s.length > MAX_IMAGE_URI) return '';
    return IMAGE_URI.test(s) && sizeAllowed(s) ? s : '';
}

/**
 * The previews of a row worth a card, in order: an http(s) address the
 * body has, once each, with something to say beyond the address; at most
 * MAX_PREVIEWS.
 */
export function shownPreviews(body: string, list: readonly LinkMetadata[] | undefined | null): ShownPreview[] {
    if (!Array.isArray(list) || !list.length) return [];
    const out: ShownPreview[] = [];
    const seen = new Set<string>();
    // The body's own web links, as typed and as linked: a preview's address
    // must be one of them exactly, not a piece of one (L14: a body linking
    // https://a.com.evil.net/ admits no card for https://a.com).
    const links = new Set<string>();
    for (const r of bodyLinks(body)) {
        if (r.kind !== 'web') continue;
        links.add(body.slice(r.start, r.end));
        links.add(r.href);
    }
    for (const p of list) {
        if (out.length >= MAX_PREVIEWS) break;
        const url = typeof p?.url === 'string' ? p.url.trim() : '';
        if (!url || seen.has(url) || !links.has(url)) continue;
        let host = '';
        try {
            const u = new URL(url);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
            host = u.hostname.replace(/^www\./, '');
        } catch {
            continue;
        }
        const title = cleanText(p.title, MAX_TITLE);
        const description = cleanText(p.description, MAX_DESCRIPTION);
        const image = safeImage(p.image);
        if (!title && !description && !image) continue;
        seen.add(url);
        out.push({ url, host, site: cleanText(p.site, MAX_SITE), title, description, image });
    }
    return out;
}

@customElement('aim-link-card')
export class AimLinkCard extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                max-width: 100%;
                margin-top: 6px;
                color: inherit;
            }

            /*
             * The link's own box covers the whole card (its ::after), so a
             * tap anywhere but on the picture is the link, as when the card
             * was one <a>; the picture's button sits above it.
             */
            .card {
                position: relative;
                display: flex;
                gap: 10px;
                align-items: flex-start;
                padding-block: 4px;
                padding-inline: 8px 4px;
                border-inline-start: 3px solid var(--accent);
                border-radius: 2px;
                background: color-mix(in srgb, var(--accent) 8%, transparent);
                color: inherit;
                text-decoration: none;
                cursor: pointer;
                min-width: 0;
            }

            .card:hover,
            .card:has(> a.what:focus-visible) {
                background: color-mix(in srgb, var(--accent) 14%, transparent);
            }

            /* The ring the card had as one <a>, around the card. */
            .card:has(> a.what:focus-visible) {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            a.what:focus-visible {
                outline: none;
            }

            a.what {
                flex: 1 1 auto;
                min-width: 0;
                display: flex;
                flex-direction: column;
                gap: 1px;
                color: inherit;
                text-decoration: none;
            }

            a.what::after {
                content: '';
                position: absolute;
                inset: 0;
            }

            button.pic {
                position: relative;
                z-index: 1;
                flex: none;
                display: block;
                padding: 0;
                border: 0;
                background: none;
                color: inherit;
                font: inherit;
                cursor: pointer;
                border-radius: 6px;
            }

            .site {
                color: var(--accent);
                font-size: var(--font-size-small);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .title {
                font-weight: 600;
                overflow-wrap: anywhere;
                display: -webkit-box;
                -webkit-box-orient: vertical;
                -webkit-line-clamp: 2;
                overflow: hidden;
            }

            .desc {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
                display: -webkit-box;
                -webkit-box-orient: vertical;
                -webkit-line-clamp: 2;
                overflow: hidden;
            }

            img {
                display: block;
                flex: none;
                width: 56px;
                height: 56px;
                border-radius: 6px;
                object-fit: cover;
                margin-block: 2px;
            }

            @media (max-width: 400px) {
                img {
                    width: 44px;
                    height: 44px;
                }
            }
        `,
    ];

    @property({ attribute: false }) preview: ShownPreview | null = null;

    override render() {
        const p = this.preview;
        if (!p) return nothing;
        return html`<div class="card">
            <a
                class="what"
                href=${p.url}
                title=${p.url}
                target="_blank"
                rel="noopener noreferrer"
                data-ask=""
                aria-label=${t('Link preview: {title}', { title: p.title || p.host })}
            >
                <span class="site" dir="auto">${p.host}</span>
                ${p.title ? html`<span class="title" dir="auto">${p.title}</span>` : nothing}
                ${p.description ? html`<span class="desc" dir="auto">${p.description}</span>` : nothing}
            </a>
            ${p.image
                ? html`<button type="button" class="pic" aria-label=${t('Open picture')} title=${t('Open picture')} @click=${this.#view}>
                      <img src=${p.image} alt="" loading="lazy" decoding="async" />
                  </button>`
                : nothing}
        </div>`;
    }

    /**
     * The picture in the media viewer (app-shell.ts hears `open-attachment`):
     * the `data:` URI drawn here, shown alone, no album and no fetch.
     */
    #view = () => {
        const src = this.preview?.image;
        if (!src) return;
        const mime = src.slice(5, src.indexOf(';'));
        this.dispatchEvent(new CustomEvent('open-attachment', { detail: { url: src, mime, kind: 'image' }, bubbles: true, composed: true }));
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-link-card': AimLinkCard;
    }
}
