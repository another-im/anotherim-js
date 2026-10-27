import type { LinkMetadata } from '../protocol/model.js';
import type { Store } from './store.js';
import { Observable } from './observable.js';
import { linkPreviewMode } from './preferences.js';
import { bodyLinks } from '../views/linkify.js';

/**
 * The composer's link preview under Send and show (`link_previews` `always`,
 * XEP-0511, #41): while the words have an https address, libtacky's
 * `linkmeta preview` is asked for it once the typing settles, and the
 * composer shows what will be attached as a chip with a cross. Removed, the
 * message goes with `-link_preview 0`: nothing attached, nothing fetched.
 * libtacky keeps an answer ten minutes, so the send reuses the page it read
 * for the chip. Any other setting, or a failed preview (a private address,
 * offline, a page with nothing to show), is no chip; a send left alone is
 * libtacky's to preview as the setting says.
 */

/** How long the typing must rest before the page is asked for. */
export const PREVIEW_DELAY_MS = 700;

interface Entry {
    url: string;
    meta: LinkMetadata | null;
    dismissed: boolean;
}

/** The first https address the words have, as typed; '' for none. */
export function firstHttpsLink(text: string): string {
    for (const r of bodyLinks(text)) {
        if (r.kind !== 'web') continue;
        const typed = text.slice(r.start, r.end);
        if (/^https:\/\//i.test(typed)) return typed;
    }
    return '';
}

export class LinkPreviews extends Observable {
    #store: Store;
    #entries = new Map<string, Entry>();
    #timers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** Whether the composer previews at all: Send and show. */
    get active(): boolean {
        return linkPreviewMode(this.#store.settings) === 'always';
    }

    /** The words of a chat's composer changed. */
    typed(acc: string, jid: string, text: string): void {
        const k = `${acc}\n${jid}`;
        const url = this.active ? firstHttpsLink(text) : '';
        const had = this.#entries.get(k);
        if ((had?.url ?? '') === url) return;
        clearTimeout(this.#timers.get(k));
        this.#timers.delete(k);
        if (!url) {
            this.#entries.delete(k);
            if (had?.meta) this.changed();
            return;
        }
        const entry: Entry = { url, meta: null, dismissed: false };
        this.#entries.set(k, entry);
        if (had?.meta) this.changed();
        this.#timers.set(
            k,
            setTimeout(() => {
                this.#timers.delete(k);
                this.#store.api.wire.linkmeta.preview({ acc, url }).then(
                    (meta) => {
                        // Still the address in the field, and something to show.
                        if (this.#entries.get(k) !== entry || !meta || (!meta.title && !meta.description && !meta.image)) return;
                        entry.meta = meta;
                        this.changed();
                    },
                    () => undefined,
                );
            }, PREVIEW_DELAY_MS),
        );
    }

    /** What the chip shows for a chat: the preview, unless removed or none. */
    chip(acc: string, jid: string): LinkMetadata | null {
        if (!this.active) return null;
        const e = this.#entries.get(`${acc}\n${jid}`);
        return e && !e.dismissed ? e.meta : null;
    }

    /** The chip's cross: this address goes without a preview. */
    dismiss(acc: string, jid: string): void {
        const e = this.#entries.get(`${acc}\n${jid}`);
        if (!e || e.dismissed) return;
        e.dismissed = true;
        this.changed();
    }

    /**
     * The words go: whether they go without a preview (the chip was removed
     * from the address they still have), and the chip goes with them.
     */
    take(acc: string, jid: string, body: string): { linkPreview?: false } {
        const k = `${acc}\n${jid}`;
        const e = this.#entries.get(k);
        clearTimeout(this.#timers.get(k));
        this.#timers.delete(k);
        this.#entries.delete(k);
        if (e?.meta) this.changed();
        return this.active && e?.dismissed && body.includes(e.url) ? { linkPreview: false } : {};
    }
}

export function linkPreviews(store: Store): LinkPreviews {
    return store.feature('linkPreviews', (s) => new LinkPreviews(s));
}
