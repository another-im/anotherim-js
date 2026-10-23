import type { Message, PreviewKind } from '../protocol/model.js';
import { messageAttachments } from '../protocol/model.js';
import { inlineThumb } from '../protocol/thumbs.js';
import type { Store } from '../state/store.js';

/*
 * The picture in a chat list row's preview (#34, bmt: a thumbnail of the
 * last picture in place of the generic icon): what the newest message's
 * picture or video already has here, never anything fetched for the list.
 * In order: the XEP-0264 thumbnail the message carried (a `data:` URI),
 * the row's own scaled copy while its chat holds it, and a thumbnail kept
 * in the account's store from an earlier visit (`Store.keptThumb`, asked
 * once per account and url). '' leaves the row its glyph.
 */

/** Kept thumbnails made into object URLs, by account and url; '' for none kept. */
const kept = new Map<string, string>();
const asking = new Set<string>();
/** How many rows' kept thumbnails stay as object URLs, the oldest let go first. */
const KEPT_MAX = 200;

function hold(key: string, src: string): void {
    kept.delete(key);
    kept.set(key, src);
    for (const [k, v] of kept) {
        if (kept.size <= KEPT_MAX) break;
        kept.delete(k);
        if (v) URL.revokeObjectURL(v);
    }
}

/**
 * The thumbnail to draw for `m` in `acc`'s row, or ''. `redraw` is called
 * once a kept one has been read, so the row can draw it.
 */
export function previewThumb(store: Store | null | undefined, acc: string, m: Message | undefined, kind: PreviewKind, redraw: () => void): string {
    if (!m || m.unreadable || m.retracted || m.sticker || (kind !== 'image' && kind !== 'video')) return '';
    const a = messageAttachments(m)[0];
    if (!a) return '';
    const inline = inlineThumb(a.thumb);
    if (inline) return inline;
    if (!store || !a.url) return '';
    const tr = store.state.transfers[a.url];
    if (tr?.state === 'done') {
        const own = kind === 'image' ? tr.src : tr.poster || '';
        if (own) return own;
    }
    const key = `${acc}\n${a.url}`;
    const got = kept.get(key);
    if (got !== undefined) return got;
    if (!asking.has(key)) {
        asking.add(key);
        void store
            .keptThumb(acc, a.url)
            .catch(() => null)
            .then((blob) => {
                asking.delete(key);
                hold(key, blob ? URL.createObjectURL(blob) : '');
                if (blob) redraw();
            });
    }
    return '';
}

/** Forget every kept thumbnail (tests, and a store torn down). */
export function clearPreviewThumbs(): void {
    for (const v of kept.values()) if (v) URL.revokeObjectURL(v);
    kept.clear();
    asking.clear();
}
