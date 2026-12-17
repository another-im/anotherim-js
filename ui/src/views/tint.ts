import type { LitElement, ReactiveController } from 'lit';

/** What a view asks for a colour; `Colors` in the app. */
export interface TintSource {
    jid(jid: string): string;
    nick(nick: string): string;
    subscribe(fn: () => void): () => void;
    /** The colour held for `j<jid>` or `n<nick>` without asking for it: null while on its way, '' for none. */
    peek?(key: string): string | null;
}

let source: TintSource | null = null;
let unsubscribe: (() => void) | undefined;

/**
 * Point every tinted view at the store's colours, the way `useAvatars` points
 * the avatars at its pictures: module-level, because a colour is read in a
 * dozen places and each would otherwise thread the same object through three
 * components to reach it.
 */
export function useTints(s: TintSource | null): void {
    unsubscribe?.();
    source = s;
    unsubscribe = s?.subscribe(repaintWaiting);
    waitingAll = false;
    waiting.clear();
    for (const el of live) el.requestUpdate();
}

/**
 * A batch of colours landed: the elements that drew a fallback for want of
 * one draw again, not every tinted element on the page. A big room's feed
 * asks for a few hundred nicks' colours in several batches as its pages
 * come in, and each repaint of every row was the open's longest work
 * (2026-12-17's freeze on Android). A tint read outside an element's
 * render cannot say whose it is: every element draws again then, as all
 * did before.
 */
function repaintWaiting(): void {
    const all = waitingAll;
    waitingAll = false;
    if (all) {
        waiting.clear();
        for (const el of live) el.requestUpdate();
        return;
    }
    for (const [el, keys] of waiting) {
        if (!live.has(el)) {
            waiting.delete(el);
            continue;
        }
        // Every colour it lacked still on its way (another batch landed): no redraw yet.
        if (source?.peek && [...keys].every((k) => source!.peek!(k) === null)) continue;
        waiting.delete(el);
        el.requestUpdate();
    }
}

/** The elements that read a tint while rendering; repainted when one lands. */
const live = new Set<LitElement>();
/** Of those, the ones whose last render met a colour still on its way, with the colours (`j<jid>`, `n<nick>`). */
const waiting = new Map<LitElement, Set<string>>();
/** A colour on its way was read outside any watched element's render. */
let waitingAll = false;
/** The watched element whose render runs now (its controller's hostUpdate .. hostUpdated). */
let drawing: LitElement | null = null;
const controllers = new WeakMap<LitElement, ReactiveController>();

export function watchTints(el: LitElement): void {
    live.add(el);
    if (!controllers.has(el)) {
        let before: LitElement | null = null;
        const c: ReactiveController = {
            hostUpdate: () => {
                before = drawing;
                drawing = el;
            },
            hostUpdated: () => {
                drawing = before;
                before = null;
            },
        };
        controllers.set(el, c);
        el.addController(c);
    }
}

export function unwatchTints(el: LitElement): void {
    live.delete(el);
    waiting.delete(el);
}

/** A colour read came back empty: whoever is drawing waits for it. */
function missing(v: string, k: string): string {
    if (!v && source) {
        if (drawing && live.has(drawing)) {
            let keys = waiting.get(drawing);
            if (!keys) waiting.set(drawing, (keys = new Set()));
            keys.add(k);
        } else waitingAll = true;
    }
    return v;
}

/** The XEP-0392 colour of a JID as `#rrggbb`, or '' while it is on its way. */
export function tintOfJid(jid: string): string {
    // Nothing to colour is nothing to wait for.
    return jid ? missing(source?.jid(jid) ?? '', `j${jid}`) : '';
}

/** The XEP-0392 colour of a nick as `#rrggbb`, or '' while it is on its way. */
export function tintOfNick(nick: string): string {
    return nick ? missing(source?.nick(nick) ?? '', `n${nick}`) : '';
}

/** The nick in a `room@host/nick` sender, '' for a bare JID. */
export function nickOf(from: string): string {
    const i = from.indexOf('/');
    return i < 0 ? '' : from.slice(i + 1);
}

/**
 * The OKLCH hue of a `#rrggbb` colour, in degrees, or '' for anything else.
 * A room-mate's name is drawn in this hue at the theme's own lightness and
 * chroma (`--nick-l`, `--nick-c` in theme.css), so the XEP-0392 colour keeps
 * its hue -- the picture beside it is filled with the colour itself -- and
 * every hue reads on the theme's bubble: OKLCH's lightness is perceptual,
 * so one lightness gives a violet and a yellow the same contrast, where
 * HSL's would not.
 */
export function nickHue(hex: string): string {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return '';
    const n = parseInt(m[1] as string, 16);
    const lin = (v: number) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const r = lin((n >> 16) & 255);
    const g = lin((n >> 8) & 255);
    const b = lin(n & 255);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const mm = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const a = 1.9779984951 * l - 2.428592205 * mm + 0.4505937099 * s;
    const bb = 0.0259040371 * l + 0.7827717662 * mm - 0.808675766 * s;
    if (Math.abs(a) < 1e-4 && Math.abs(bb) < 1e-4) return '';
    const h = (Math.atan2(bb, a) * 180) / Math.PI;
    return ((h + 360) % 360).toFixed(1);
}

/**
 * The HSL hue of a `#rrggbb` colour, in whole degrees, or '' for a grey or
 * anything else: an initial's disc is drawn in it at one muted saturation
 * and lightness (avatar.ts), the design's, whatever the XEP-0392 colour's own.
 */
export function discHue(hex: string): string {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return '';
    const n = parseInt(m[1] as string, 16);
    const r = ((n >> 16) & 255) / 255;
    const g = ((n >> 8) & 255) / 255;
    const b = (n & 255) / 255;
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    if (d < 1e-6) return '';
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return String(Math.round((h * 60 + 360) % 360));
}

/**
 * The inline style that tints a room-mate's name: the colour itself (what
 * an engine without `oklch()` draws) and its hue for the theme's own
 * lightness. Nothing while the colour is on its way.
 */
export function nickStyle(hex: string): string {
    if (!hex) return '';
    const h = nickHue(hex);
    return h ? `--tint:${hex};--tint-h:${h}` : `--tint:${hex}`;
}
