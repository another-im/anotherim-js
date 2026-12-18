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

/**
 * The words selected in the document, those inside a bubble's shadow root
 * too (WebKit's are read through `getComposedRanges`); "" for none, for a
 * selection across trees and for one the engine will not give.
 */
export function selectedText(doc: Document = document): string {
    try {
        const sel = doc.getSelection();
        if (!sel) return '';
        const plain = sel.toString();
        if (plain.trim() || typeof sel.getComposedRanges !== 'function' || !hasTextSelection(doc)) return plain;
        const r = composedRanges(sel, openShadowRoots(doc))[0];
        if (!r || r.collapsed) return '';
        const range = doc.createRange();
        range.setStart(r.startContainer, r.startOffset);
        range.setEnd(r.endContainer, r.endOffset);
        return range.toString();
    } catch {
        return '';
    }
}

/**
 * The selection of text now, to put back with the function returned: the
 * focus a menu takes, the press on the scrim it closes by and the window
 * behind it going inert may each drop it, and the words picked are to
 * stay picked while the menu is up and after it went. Null when no words
 * are selected. The putting back is skipped when it would undo something
 * newer: words selected since, or the focus in a field (an item's Reply
 * gives the caret to the composer). `at` is the element the words are in,
 * the smallest that holds both ends: a menu keeps it awake behind itself
 * (modal-layer.ts `keepAwake`), since WebKit draws no selection in what is
 * inert (#265).
 */
export interface KeptSelection {
    back: () => void;
    at: Element | null;
}

export function keepSelection(doc: Document = document): KeptSelection | null {
    try {
        const sel = doc.getSelection();
        if (!sel || inField() || !hasTextSelection(doc)) return null;
        const r =
            typeof sel.getComposedRanges === 'function'
                ? composedRanges(sel, openShadowRoots(doc)).find((x) => !x.collapsed)
                : sel.rangeCount
                  ? sel.getRangeAt(0)
                  : undefined;
        if (!r) return null;
        const { startContainer: a, startOffset: ao, endContainer: b, endOffset: bo } = r;
        const back = () => {
            try {
                if (!a.isConnected || !b.isConnected || inField() || hasTextSelection(doc)) return;
                doc.getSelection()?.setBaseAndExtent(a, ao, b, bo);
            } catch {
                // The words are gone (the row redrawn): nothing to put back.
            }
        };
        return { back, at: holder(a, b) };
    } catch {
        return null;
    }
}

/** The smallest element holding both `a` and `b`, through shadow roots. */
function holder(a: Node, b: Node): Element | null {
    const up = (n: Node): Node | null => {
        const p = n.parentNode;
        return p instanceof ShadowRoot ? p.host : p;
    };
    const elementOf = (n: Node | null): Element | null => {
        for (; n; n = up(n)) if (n instanceof Element) return n;
        return null;
    };
    const ups = new Set<Node>();
    for (let n: Node | null = b; n; n = up(n)) ups.add(n);
    for (let n: Node | null = a; n; n = up(n)) if (ups.has(n)) return elementOf(n);
    return null;
}

/**
 * Drop the selection of text, the first step of Esc (`dismissTopLayer`):
 * true when there were words selected. Not a field's own: Esc there is the
 * field's. No document (the shell's back gesture under test): none.
 */
export function clearTextSelection(doc: Document | undefined = globalThis.document): boolean {
    try {
        if (!doc || inField() || !hasTextSelection(doc)) return false;
        doc.getSelection()?.removeAllRanges();
        return true;
    } catch {
        return false;
    }
}

/** The focus is in a field that takes text, whose selection is its own. */
function inField(): boolean {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return !!el?.matches('input, textarea, [contenteditable]:not([contenteditable="false"])');
}
