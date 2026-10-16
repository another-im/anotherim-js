/**
 * Whether the document holds a selection of text, in a shadow root or not.
 *
 * WebKit (the Linux shell's engine, and Safari's) reports a selection inside
 * a shadow root -- words picked out in a message bubble -- to
 * `document.getSelection()` rescoped out of the tree it is in: collapsed,
 * empty, no range. Only `getComposedRanges` sees it, and only when it is
 * given the shadow roots: asked with none, it rescopes a range in a tree it
 * was not given to one around that tree's host, so even the caret a plain
 * click leaves in a bubble reads as a range that is not collapsed
 * (WebKitGTK 2.50, a caret in a row: collapsed false from BODY with no
 * roots, collapsed true in the row's text with every open root). So the
 * roots are gathered, but only when that cheap first answer says there
 * may be something. Blink and happy-dom report the selection either way.
 * Across trees the words cannot be read, so whitespace alone counts there.
 */
export function hasTextSelection(doc: Document = document): boolean {
    const sel = doc.getSelection();
    if (!sel) return false;
    if (!sel.isCollapsed && sel.toString().trim() !== '') return true;
    if (typeof sel.getComposedRanges !== 'function') return false;
    if (!sel.getComposedRanges().some((r) => !r.collapsed)) return false;
    return composedRanges(sel, openShadowRoots(doc)).some((r) => !r.collapsed);
}

/** The ranges with these roots, as the spec now takes them or as Safari 17 first did (one argument each). */
function composedRanges(sel: Selection, shadowRoots: ShadowRoot[]): StaticRange[] {
    try {
        return sel.getComposedRanges({ shadowRoots });
    } catch {
        return (sel.getComposedRanges as unknown as (...roots: ShadowRoot[]) => StaticRange[])(...shadowRoots);
    }
}

/** Every open shadow root in the document, nested ones included. */
function openShadowRoots(root: Document | ShadowRoot, out: ShadowRoot[] = []): ShadowRoot[] {
    for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
            out.push(el.shadowRoot);
            openShadowRoots(el.shadowRoot, out);
        }
    }
    return out;
}
