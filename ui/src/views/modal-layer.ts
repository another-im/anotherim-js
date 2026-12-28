/**
 * The modal layers on the page, top last: every modal `<aim-sheet>` (the
 * overlays' sheets, the shell's add-account sheet, the certificate and
 * new-device prompts), and the overlays' confirm/prompt dialog and popup
 * menu. While one is up, what lies behind it is `inert` -- no Tab, no
 * focus, out of the accessibility tree -- so the keyboard stays in the
 * layer in front; when it goes, the layer under it
 * comes back to life and the focus goes back where it was before the layer
 * came.
 *
 * Kept alive behind a layer: the desktop's window controls and the
 * frame's layer with the resize edges (aim-window-controls and
 * aim-window-frame, drawn above every layer: an inert edge takes no
 * pointer, so the window could not be resized while Settings, a sheet or
 * a menu was up) and the floating notices (the backend's and a stranger's
 * CAPTCHA, also above the sheets: an inert one let a click through to the
 * sheet under it) and the connection notice.
 * Their ancestors are not made inert themselves; their other children
 * are, down to them.
 *
 * Attached panes (an inline `<aim-sheet>` beside the chat, state/dialogs.ts
 * `attached`) are not layers and never hold one.
 *
 * Inert where the engine has it (WebKitGTK, Safari, Chromium 102+); the
 * Tab trap (`trapTab`) keeps the keyboard in the layer everywhere.
 *
 * The inert set follows the page while a layer is up: an element added
 * beside the top layer's way up (the call dock, a notice) is made inert as
 * it comes, not left live until the next layer. And
 * a layer that goes as another comes in its place (a sheet swapping its
 * template) hands its focus-back to the new one instead of giving the
 * focus to the opener for a moment.
 *
 * The layer that takes the keys and the pointer is the one drawn in front
 * (`stacked`, `restack`; issue #241). Layers are drawn by their z-index
 * (a sheet's under the menu, the menu under the confirm dialog), and of
 * the same z-index the one that came last is in front, wherever it sits
 * on the page: the shell draws its questions (the certificate, the
 * new-device prompt, the verify window) in a fixed order after the
 * overlays' sheets, so a question that came first was drawn over one that
 * came after it, inert, and every click went through it to the one under
 * it. One that came later is raised over the ones before it while they
 * are up; the one in front is the one awake.
 */

import { webKitGtk } from './no-zoom.js';
import { keyboardPops } from './soft-keyboard.js';

/**
 * `el` lies behind a layer, or no more: no scroll bar in it meanwhile. On
 * WebKitGTK alone, where the bar takes no room of the view: a classic bar
 * gone would lay the chat out anew. Set where `inert` is, which styles the
 * same elements again anyway.
 */
export function hideBars(el: HTMLElement, hidden: boolean): void {
    if (!hidden) el.style.removeProperty('--scrollbars');
    else if (webKitGtk(navigator.userAgent)) el.style.setProperty('--scrollbars', 'none');
}

/** Never made inert behind a layer: they are drawn above every layer. */
const KEEP = 'aim-window-controls, aim-window-frame, aim-backend-notice:not([inrow]), aim-captcha-notice:not([inrow]), aim-connection-notice';

interface Layer {
    el: HTMLElement;
    /** What had the focus when the layer came. */
    returnTo: Element | null;
    /** The layer that held `returnTo` then, for when that is gone too (a menu item that opened a sheet). */
    under: Layer | null;
    /** Closed, still on the page until its host draws again (`letGo`). */
    leaving?: boolean;
    /** Its place among the layers of its z-index: the later, the nearer the front. */
    seq: number;
    /** Opened by an event, not by the user's own act (`holdLayer`'s `unasked`). */
    unasked: boolean;
    /** An unasked layer that came while another was in front: drawn no higher than this z-index, under all that was up. */
    cap?: number;
    /** Came under another one and has not been in front to stay yet: the focus goes into it when it comes to the front. */
    waited?: boolean;
    /** Until when (Date.now) its buttons take no click and no key (`GUARD_MS`). */
    guardUntil: number;
}

/**
 * How long a question that comes to the front by itself (`unasked`) ignores
 * a click or a key on its buttons: one aimed at what was there a moment
 * ago must not trust or decline a device (issue #241).
 */
export const GUARD_MS = 500;

/**
 * The element holding the words picked when a menu opened (overlays.ts,
 * text-selection.ts `keepSelection`): kept awake behind the layers as
 * `KEEP` is, its way up not made inert, for WebKit draws no selection in
 * inert content and the words are to stay highlighted under the menu
 * (#265). Tab stays in the layer (`trapTab`) and the scrim takes the
 * pointer, so the words alone are left live, not the window.
 */
let awake: Element | null = null;

/** Keep `el` (null: none) awake behind the layers from now on; see `awake`. */
export function keepAwake(el: Element | null): void {
    if (awake === el) return;
    awake = el;
    if (layers.length) refresh();
}

const layers: Layer[] = [];
/** The elements this module made inert, to give back exactly those. */
const made = new Set<HTMLElement>();
/** A focus-back waiting for the end of the task, which a layer coming in its place takes over. */
let pendingBack: { layer: Layer; el: HTMLElement } | null = null;
/** The z-index `restack` set on an element, with the inline one it had before, to give back. */
const raised = new Map<HTMLElement, string>();
/** The order the layers came in (`Layer.seq`). */
let seqs = 0;
/** The layer in front at the last `refresh`, to tell when another comes to the front. */
let lastTop: Layer | undefined;
/** The place of an unasked layer that just went, for one that comes in its place in the same task (a question turning into the next page of itself). */
let goneUnasked: { seq: number; cap?: number } | null = null;
/** Watches the top layer's way up for elements added beside it. */
let watcher: MutationObserver | null = null;
let refreshQueued = false;

/**
 * `el` is a layer from now on, over every other; the returned function
 * puts it away, giving back the focus to what had it before when the focus
 * was in the layer (or fell to the body as it went) and the layer was the
 * top one. `focusBack` false leaves the focus alone (the caller gives it).
 *
 * `unasked`: opened by an event, not by the user's own act (a contact's new
 * device, the verify window a device of ours opened, a certificate, a Matrix
 * request). One that comes while another layer is up waits under all of
 * them, inert, and comes to the front when they have gone, the first come
 * the first; whenever it comes to the front its buttons ignore clicks and
 * keys for `GUARD_MS`, Esc and its ✕ excepted. With `inFront`, one about
 * the very thing the user has open: no wait, the guard alone.
 */
export function holdLayer(el: HTMLElement, opts: { unasked?: boolean; inFront?: boolean } = {}): (focusBack?: boolean) => void {
    let returnTo = deepActive();
    let under = layers.find((l) => returnTo && composedContains(l.el, returnTo)) ?? null;
    // In the place of a layer that just went (a sheet swapping its
    // template): that one's focus-back is this one's, given when this goes.
    if (pendingBack && (!returnTo || returnTo === document.body || composedContains(pendingBack.el, returnTo))) {
        returnTo = pendingBack.layer.returnTo;
        under = pendingBack.layer.under;
        pendingBack = null;
    }
    const unasked = !!opts.unasked;
    const waits = unasked && !opts.inFront;
    const layer: Layer = { el, returnTo, under, seq: ++seqs, unasked, guardUntil: 0 };
    if (waits && goneUnasked) {
        // In the place of a question that just went: its place, not a wait.
        layer.seq = goneUnasked.seq;
        layer.cap = goneUnasked.cap;
    } else if (waits) {
        const { order, rank } = stacked();
        if (order.length) {
            layer.cap = Math.min(...order.map((l) => rank.get(l)!));
            layer.seq = Math.min(...order.map((l) => l.seq)) - 1;
            layer.waited = true;
        }
    }
    layers.push(layer);
    // Something of a higher place (a dialog) stands over it: the focus comes to it after that.
    if (unasked && !waits && topLayer() !== layer) layer.waited = true;
    const offGuard = unasked ? guard(layer) : null;
    refresh();
    let done = false;
    return (focusBack = true) => {
        if (done) return;
        done = true;
        offGuard?.();
        const at = layers.indexOf(layer);
        // In front, or gone from the page or closed (`letGo`) while it was the last of those still up.
        const top = topLayer() === layer || ((!!layer.leaving || !el.isConnected) && !layers.slice(at + 1).some((l) => l.el.isConnected && !l.leaving));
        if (at >= 0) layers.splice(at, 1);
        if (waits) {
            const gone = { seq: layer.seq, cap: layer.cap };
            goneUnasked = gone;
            queueMicrotask(() => {
                if (goneUnasked === gone) goneUnasked = null;
            });
        }
        refresh();
        if (!focusBack || !top) return;
        const now = deepActive();
        if (now && now !== document.body && !composedContains(el, now)) return;
        // Given at the end of the task, unless a layer comes in this one's place meanwhile.
        const pending = { layer, el };
        pendingBack = pending;
        queueMicrotask(() => {
            if (pendingBack !== pending) return;
            pendingBack = null;
            giveBack(layer, el);
        });
    };
}

function giveBack(layer: Layer, el: HTMLElement): void {
    const now = deepActive();
    if (now && now !== document.body && !composedContains(el, now)) return;
    const back = returnTarget(layer);
    if (!back) return;
    // Not into a field on a phone or a touch screen, where focusing one
    // pops the keyboard uninvited (soft-keyboard.ts).
    if (back.matches('input, textarea, [contenteditable]') && keyboardPops()) return;
    back.focus({ preventScroll: true });
}

/*
 * While `guardUntil` runs, a click on one of the layer's controls, and
 * Enter or Space on one, are taken before they reach it: capture listeners
 * on the layer's element, which every event inside it passes first. A
 * click on the layer itself (the scrim beside the card) is taken too, so
 * a stray click cannot close or postpone it unseen. Its ✕ (`.x`, `.shut`)
 * still closes it, and Esc is untouched.
 */
function guard(layer: Layer): () => void {
    const el = layer.el;
    const control = (e: Event) =>
        e.composedPath().some((n) => n instanceof HTMLElement && n !== el && composedContains(el, n) && n.matches(GUARDED) && !n.matches('.x, .shut'));
    const onClick = (e: Event) => {
        if (Date.now() >= layer.guardUntil || (e.composedPath()[0] !== el && !control(e))) return;
        e.preventDefault();
        e.stopImmediatePropagation();
    };
    const onKey = (e: KeyboardEvent) => {
        if (Date.now() >= layer.guardUntil || (e.key !== 'Enter' && e.key !== ' ') || !control(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
    };
    el.addEventListener('click', onClick, true);
    el.addEventListener('keydown', onKey, true);
    el.addEventListener('keyup', onKey, true);
    return () => {
        el.removeEventListener('click', onClick, true);
        el.removeEventListener('keydown', onKey, true);
        el.removeEventListener('keyup', onKey, true);
    };
}

/** What `guard` holds back: the controls a click or a key acts on. */
const GUARDED = 'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="menuitem"], [role="option"]';

/**
 * The unasked layer `el` asks something new in the same window (the next
 * device in the new-device prompt): if it is in front, its buttons wait
 * `GUARD_MS` again.
 */
export function rearmLayer(el: HTMLElement): void {
    const l = layers.find((x) => x.el === el);
    if (l?.unasked && topLayer() === l) l.guardUntil = Date.now() + GUARD_MS;
}

/** Every guard run out at once, as if `GUARD_MS` had passed (for tests that press a question's buttons). */
export function expireLayerGuards(): void {
    for (const l of layers) l.guardUntil = 0;
}

/** Whether `el` is the layer in front (a sheet takes the focus only then). */
export function isFrontLayer(el: HTMLElement): boolean {
    return topLayer()?.el === el;
}

/**
 * The layers in `el` (or `el` itself) are closed though still drawn: the
 * window behind wakes at once, not when the host next draws, so a focus
 * given meanwhile -- the composer of a chat a picker just opened -- is
 * not lost on a still-inert field. Their release follows as they go.
 */
export function letGo(el: Element): void {
    let any = false;
    for (const l of layers) {
        if (!l.leaving && composedContains(el, l.el)) {
            l.leaving = true;
            any = true;
        }
    }
    if (any) refresh();
}

/** The layer in front: the one drawn in front of those still on the page and not closed. */
function topLayer(): Layer | undefined {
    return stacked().order.at(-1);
}

/** The layer in front, for Esc and the back gesture (state/shell.ts `dismissTopLayer`): what they close. */
export function topLayerElement(): HTMLElement | null {
    return topLayer()?.el ?? null;
}

let layerWatch: ((up: boolean) => void) | null = null;
let layersUp = false;

/** Tell `fn` now and at each change whether a layer is up (state/window-close.ts). Returns the stop. */
export function watchLayers(fn: (up: boolean) => void): () => void {
    layerWatch = fn;
    layersUp = !!topLayer();
    fn(layersUp);
    return () => {
        if (layerWatch === fn) layerWatch = null;
    };
}

/** Told at every change of the layers and of the floating things (`noteFloat`). */
const overWatch = new Set<() => void>();

export function onLayers(fn: () => void): () => void {
    overWatch.add(fn);
    return () => overWatch.delete(fn);
}

function tellOver(): void {
    for (const fn of [...overWatch]) fn();
}

/** What floats over the page without being a layer: the notices, the toast, the console's chip. */
const floats = new Set<Element>();

/** `el` floats over the page, or was drawn anew: said at each of its updates; one that is empty or gone takes no room (null: it went). */
export function noteFloat(el: Element | null): void {
    // Those that left the page let go of, docked app or none: a row's card takes its row with it.
    for (const f of floats) if (!f.isConnected) floats.delete(f);
    if (el) floats.add(el);
    tellOver();
}

/** These float no more: closed, or going with what they belong to. */
export function dropFloats(els: Iterable<Element>): void {
    for (const el of els) floats.delete(el);
    noteFloat(null);
}

/** How many floating things are kept (for tests). */
export function floatCount(): number {
    return floats.size;
}

/**
 * Whether anything of ours is drawn over `el`, for a native view laid there
 * (state/apphost-dock.ts), which covers the page whatever its z-index: the
 * layer in front unless `el` is in it, or a floating thing where the two
 * meet. The one place that knows: whatever is a layer counts by itself.
 */
export function layerOver(el: Element): boolean {
    const top = topLayer();
    if (top && !flatContains(top.el, el)) return true;
    const r = el.getBoundingClientRect();
    for (const f of floats) {
        const o = f.getBoundingClientRect();
        if (o.width > 0 && o.height > 0 && o.left < r.right && r.left < o.right && o.top < r.bottom && r.top < o.bottom) return true;
    }
    return false;
}

/** Whether a layer is up (for tests and the shell). */
export function layerCount(): number {
    return layers.length;
}

/** The focus to give back: the layer's, else (gone with a layer that went first) that layer's own, and so on. */
function returnTarget(layer: Layer | null): HTMLElement | null {
    for (let l = layer; l; l = l.under) {
        const r = l.returnTo;
        if (r instanceof HTMLElement && r.isConnected && r !== document.body && !isInert(r)) return r;
    }
    return null;
}

/*
 * Make inert everything beside the top layer's way up to the document, in
 * the flat tree (slots and shadow roots as drawn); `made` holds what this
 * module set, so an element inert for its own reasons is never woken.
 */
function refresh() {
    for (const [el, was] of raised) el.style.zIndex = was;
    raised.clear();
    const { order, targetOf } = stacked();
    const want = new Set<HTMLElement>();
    const top = order.at(-1);
    if (layerWatch && !!top !== layersUp) {
        layersUp = !!top;
        layerWatch(layersUp);
    }
    if (top !== lastTop) {
        lastTop = top;
        if (top?.unasked) top.guardUntil = Date.now() + GUARD_MS;
        if (top?.waited) {
            // Came to the front after waiting under the others: the focus goes
            // into it, once it is still in front at the end of the task (not
            // only for the task a sheet swaps its template in); else it waits on.
            const l = top;
            queueMicrotask(() => {
                if (topLayer() !== l || !l.waited) return;
                l.waited = false;
                const now = deepActive();
                if (now && composedContains(l.el, now)) return;
                const take = (l.el as HTMLElement & { layerFocus?: () => void }).layerFocus;
                if (take) take.call(l.el);
                else l.el.focus({ preventScroll: true });
            });
        }
    }
    if (top) {
        const keep = new Set(deepAll(document.documentElement, KEEP));
        if (awake?.isConnected && !flatContains(awake, top.el) && !flatContains(top.el, awake)) keep.add(awake);
        const keepUp = new Set<Element>();
        for (const k of keep) for (let p = flatParent(k); p; p = flatParent(p)) keepUp.add(p);
        const mark = (n: Element) => {
            if (keep.has(n)) return;
            if (n instanceof HTMLSlotElement || keepUp.has(n)) {
                for (const c of flatChildren(n)) mark(c);
                return;
            }
            if (n instanceof HTMLElement && !(n instanceof HTMLStyleElement)) want.add(n);
        };
        let cur: Element = top.el;
        for (let p = flatParent(cur); p; cur = p, p = flatParent(p)) {
            for (const s of flatChildren(p)) if (s !== cur) mark(s);
        }
    }
    for (const el of made) {
        if (want.has(el)) continue;
        el.inert = false;
        hideBars(el, false);
        made.delete(el);
    }
    for (const el of want) {
        if (made.has(el) || el.inert) continue;
        el.inert = true;
        hideBars(el, true);
        made.add(el);
    }
    restack(order, targetOf);
    watch(top);
    tellOver();
}

/*
 * The layers on the page and not closed, in the order they are drawn, the
 * one in front last: by the z-index of the element each is stacked by
 * (`stackTarget`; an unasked one that waits no higher than its `cap`),
 * then by `seq`: the order they came, a waiting one under those that were
 * up when it came. A layer drawn inside
 * another one (a sheet a sheet draws) is stacked with it, after it.
 */
function stacked(): { order: Layer[]; targetOf: Map<Layer, HTMLElement>; rank: Map<Layer, number> } {
    const live = layers.filter((l) => l.el.isConnected && !l.leaving);
    const targetOf = new Map<Layer, HTMLElement>();
    const rank = new Map<Layer, number>();
    if (live.length < 2) {
        for (const l of live) {
            targetOf.set(l, l.el);
            rank.set(l, Math.min(baseZ(l.el) ?? 0, l.cap ?? Infinity));
        }
        return { order: live, targetOf, rank };
    }
    const outerOf = new Map<Layer, Layer>();
    for (const l of live) {
        let outer = l;
        for (let up = live.find((o) => o !== outer && flatContains(o.el, outer.el)); up; up = live.find((o) => o !== outer && flatContains(o.el, outer.el))) outer = up;
        const target = targetOf.get(outer) ?? stackTarget(outer, live);
        targetOf.set(outer, target);
        targetOf.set(l, target);
        outerOf.set(l, outer);
        rank.set(l, Math.min(baseZ(target) ?? 0, outer.cap ?? Infinity));
    }
    // A layer inside another comes right after it: its container's place, then its own.
    const key = (l: Layer) => [rank.get(l)!, outerOf.get(l)!.seq, outerOf.get(l) === l ? 0 : 1, l.seq];
    const order = [...live].sort((a, b) => {
        const ka = key(a);
        const kb = key(b);
        for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i]! - kb[i]!;
        return 0;
    });
    return { order, targetOf, rank };
}

/*
 * Draw the layers as `stacked` orders them: an element whose own z-index
 * would not put it over the ones before it is given one above theirs, and
 * gets its own back as the layers change (`refresh` gives every one back
 * first).
 */
function restack(order: Layer[], targetOf: Map<Layer, HTMLElement>): void {
    if (order.length < 2) return;
    // Each element at the place of the last layer it holds.
    const targets: HTMLElement[] = [];
    for (const l of order) {
        const t = targetOf.get(l)!;
        const at = targets.indexOf(t);
        if (at >= 0) targets.splice(at, 1);
        targets.push(t);
    }
    let floor = -Infinity;
    for (const t of targets) {
        const base = zIndexOf(t) ?? 0;
        if (base > floor) {
            floor = base;
            continue;
        }
        floor += 1;
        raised.set(t, t.style.zIndex);
        t.style.zIndex = String(floor);
    }
}

/*
 * The element a layer is stacked by: the outermost on its way up with a
 * z-index of its own (a chat view raised for the companion drawn from its
 * column) below where its way meets another layer's, else the layer itself.
 */
function stackTarget(l: Layer, live: Layer[]): HTMLElement {
    let target = l.el;
    const others = live.filter((o) => o !== l && !flatContains(l.el, o.el));
    for (let p = flatParent(l.el); p && p !== document.body && p !== document.documentElement; p = flatParent(p)) {
        if (others.some((o) => flatContains(p, o.el))) break;
        if (p instanceof HTMLElement && zIndexOf(p) !== null) target = p;
    }
    return target;
}

/** An element's own z-index, not the one `restack` gave it. */
function baseZ(el: HTMLElement): number | null {
    if (!raised.has(el)) return zIndexOf(el);
    const now = el.style.zIndex;
    el.style.zIndex = raised.get(el)!;
    const z = zIndexOf(el);
    el.style.zIndex = now;
    return z;
}

function zIndexOf(el: Element): number | null {
    const n = parseInt(getComputedStyle(el).zIndex, 10);
    return Number.isFinite(n) ? n : null;
}

/** Whether `node` is `root` or drawn inside it, in the flat tree (through slots and shadow roots). */
function flatContains(root: Element, node: Element): boolean {
    for (let n: Element | null = node; n; n = flatParent(n)) if (n === root) return true;
    return false;
}

/*
 * While a layer is up, the children of every node on its way up (in the
 * flat tree: the light children and the shadow root of each) are watched,
 * so whatever is added beside the way is made inert as it comes.
 */
function watch(top: Layer | undefined): void {
    watcher?.disconnect();
    if (!top || typeof MutationObserver === 'undefined') return;
    watcher ??= new MutationObserver(() => {
        if (refreshQueued) return;
        refreshQueued = true;
        queueMicrotask(() => {
            refreshQueued = false;
            refresh();
        });
    });
    for (let p = flatParent(top.el); p; p = flatParent(p)) {
        watcher.observe(p, { childList: true });
        if (p.shadowRoot) watcher.observe(p.shadowRoot, { childList: true });
    }
}

/**
 * Tab and Shift+Tab inside a layer `root` go round it rather than out of
 * it: past the last control to the first, before the first to the last. A
 * key with the focus outside the layer brings it in.
 */
export function trapTab(e: KeyboardEvent, root: HTMLElement, card?: HTMLElement | null): void {
    if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const list = tabbables(root);
    const now = deepActive();
    const go = (el: HTMLElement | null | undefined) => {
        e.preventDefault();
        (el ?? card ?? root).focus();
    };
    if (!list.length) return go(null);
    const at = now ? list.indexOf(now as HTMLElement) : -1;
    if (!now || !composedContains(root, now)) return go(e.shiftKey ? list[list.length - 1] : list[0]);
    if (e.shiftKey && (at === 0 || now === card || now === root)) return go(list[list.length - 1]);
    if (!e.shiftKey && at === list.length - 1) return go(list[0]);
}

const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex], [contenteditable]:not([contenteditable="false"]), audio[controls], video[controls], summary, iframe';

/** The controls Tab stops at inside `root`, in the order drawn (through shadow roots and slots). */
export function tabbables(root: Element): HTMLElement[] {
    const out: HTMLElement[] = [];
    const walk = (n: Element) => {
        if (n instanceof HTMLElement) {
            if (n.inert || n.hidden) return;
            if (n.matches(FOCUSABLE) && n.tabIndex >= 0 && !(n as HTMLButtonElement).disabled && shown(n)) out.push(n);
        }
        for (const c of flatChildren(n)) walk(c);
    };
    for (const c of flatChildren(root)) walk(c);
    return out;
}

function shown(el: HTMLElement): boolean {
    const check = (el as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    if (typeof check === 'function') return check.call(el, { visibilityProperty: true });
    return el.getClientRects().length > 0;
}

function isInert(el: Element): boolean {
    for (let p: Element | null = el; p; p = flatParent(p)) if ((p as HTMLElement).inert) return true;
    return false;
}

/** The parent as drawn: the slot an element is assigned to, a shadow root's host. */
function flatParent(n: Element): Element | null {
    if (n.assignedSlot) return n.assignedSlot;
    const p = n.parentNode;
    if (p instanceof ShadowRoot) return p.host;
    return p instanceof Element ? p : null;
}

/** The children as drawn: a shadow root's, a slot's assigned elements (else its fallback). */
function flatChildren(n: Element): Element[] {
    if (n instanceof HTMLSlotElement) {
        const a = n.assignedElements({ flatten: true });
        return a.length ? a : [...n.children];
    }
    return [...(n.shadowRoot ? n.shadowRoot.children : n.children)];
}

/** Whether `node` is `root` or drawn inside it, through shadow roots. */
export function composedContains(root: Element, node: Node): boolean {
    for (let n: Node | null = node; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if (n === root) return true;
    return false;
}

/** Every element matching `sel` under `root`, through shadow roots. */
function deepAll(root: Element, sel: string): Element[] {
    const out: Element[] = [];
    const walk = (r: Element | ShadowRoot) => {
        for (const el of r.querySelectorAll('*')) {
            if (el.matches(sel)) out.push(el);
            if (el.shadowRoot) walk(el.shadowRoot);
        }
    };
    if (root.matches(sel)) out.push(root);
    if (root.shadowRoot) walk(root.shadowRoot);
    walk(root);
    return out;
}

/** The focused element, through the shadow roots on the way to it. */
function deepActive(): Element | null {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
}

/**
 * Whether a click on a scrim was a tap on it: the click lands on the scrim
 * whenever press and release are on different parts of it and the card,
 * the scrim being what holds both -- a text selection dragged out of the
 * card and let go over the scrim must not close the card. `down` is
 * the scrim's pointerdown, `tapped` asked in its click: true only when
 * the click is the scrim's own and the press that led to it started there
 * too. A click with no press before it (a synthetic one) is taken as the
 * scrim's.
 */
export function scrimPress(): { down: (e: Event) => void; tapped: (e: Event) => boolean } {
    let fromScrim: boolean | null = null;
    return {
        down: (e) => {
            fromScrim = e.composedPath()[0] === e.currentTarget;
        },
        tapped: (e) => {
            const ok = e.composedPath()[0] === e.currentTarget && fromScrim !== false;
            fromScrim = null;
            return ok;
        },
    };
}
