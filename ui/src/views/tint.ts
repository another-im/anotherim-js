import type { LitElement } from 'lit';

/** What a view asks for a colour; `Colors` in the app. */
export interface TintSource {
    jid(jid: string): string;
    nick(nick: string): string;
    subscribe(fn: () => void): () => void;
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
    unsubscribe = s?.subscribe(() => {
        for (const el of live) el.requestUpdate();
    });
    for (const el of live) el.requestUpdate();
}

/** The elements that read a tint while rendering; repainted when one lands. */
const live = new Set<LitElement>();

export function watchTints(el: LitElement): void {
    live.add(el);
}

export function unwatchTints(el: LitElement): void {
    live.delete(el);
}

/** The XEP-0392 colour of a JID as `#rrggbb`, or '' while it is on its way. */
export function tintOfJid(jid: string): string {
    return source?.jid(jid) ?? '';
}

/** The XEP-0392 colour of a nick as `#rrggbb`, or '' while it is on its way. */
export function tintOfNick(nick: string): string {
    return source?.nick(nick) ?? '';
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
