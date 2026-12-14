/**
 * The accent colour drawn over the theme: the
 * theme's own (the default), one of a few presets, or Auto, taken from the
 * chat wallpaper's picture (`state/wallpaper.ts`). Auto with no picture --
 * the pattern or the plain wallpaper, which are themselves drawn in the
 * accent -- is the theme's own.
 *
 * Kept in this browser's localStorage beside the theme (`state/theme.ts`),
 * for the same reasons. The colour Auto took is kept too, keyed by a
 * fingerprint of the picture, so the first paint after a reload already
 * has it rather than flashing the theme's own while the picture is read.
 *
 * A chosen colour is put in force as inline custom properties on <html>:
 * the accent family and the tokens the themes draw from it, on both sides
 * of Day's split (`styles/theme.css`'s `--chat-*` twins). The theme's own
 * accent writes nothing and removes what was written. Before any of it the
 * colour is made readable (`readableAccent`), so a pale wallpaper does not
 * give white words on a pale button.
 */

import { currentTheme, onThemeChange, type Theme } from './theme.js';
import { onWallpaperChange, wallpaperImage, wallpaperKind } from './wallpaper.js';

/**
 * The presets, in the order the picker draws them: deep, saturated fills
 * that carry white words 4.5:1 and more in both themes, as the theme's
 * own Signal blue does (the owner, 2026-12-14: white words on every
 * scheme, never black). The keys are the ones kept since the pastels, so
 * a stored pick maps onto its new shade. `readableAccent` deepens any
 * colour that falls short (Auto's, the reader's own); the accent as words
 * and icons (`--accent`) is lifted apart from the fill in Night to stand
 * off the dark grounds. accent-contrast.test.ts holds every one to that.
 */
export const ACCENT_PRESETS = {
    blue: '#2c6bed',
    teal: '#0f766e',
    green: '#15803d',
    amber: '#b45309',
    orange: '#c2410c',
    pink: '#be185d',
    purple: '#6d28d9',
    graphite: '#3f3f46',
} as const;

export type AccentPreset = keyof typeof ACCENT_PRESETS;

/** The pastels the presets were until 2026-12-14, each to its preset's shade now, for a colour kept as a hex (an account's). */
const RENEWED: Readonly<Record<string, string>> = {
    '#8ab4f8': ACCENT_PRESETS.blue,
    '#80cbc4': ACCENT_PRESETS.teal,
    '#a5d6a7': ACCENT_PRESETS.green,
    '#f6d58e': ACCENT_PRESETS.amber,
    '#f9b88a': ACCENT_PRESETS.orange,
    '#f5a9d0': ACCENT_PRESETS.pink,
    '#c5aef5': ACCENT_PRESETS.purple,
    '#b7bfca': ACCENT_PRESETS.graphite,
};

/** A kept colour that was an old pastel preset, as its preset is now; any other as it is. */
export function renewedPreset(hex: string): string {
    return RENEWED[hex.toLowerCase()] ?? hex;
}

/** What can be picked: the theme's own, Auto, a preset, or a colour of the reader's own. */
export type AccentPick = 'theme' | 'auto' | 'custom' | AccentPreset;

export const ACCENT_KEY = 'anotherim.accent';
export const ACCENT_AUTO_KEY = 'anotherim.accent.auto';
/**
 * The reader's own colour, `#rrggbb`, kept beside the pick, so the custom swatch keeps
 * its colour while another accent is in force. Made readable per theme as
 * every accent is (`readableAccent`: the words on it white or near-black,
 * whichever stands off it).
 */
export const ACCENT_CUSTOM_KEY = 'anotherim.accent.custom';

// --- colour arithmetic ---------------------------------------------------

type Rgb = [number, number, number];

export function parseHex(hex: string): Rgb {
    const h = hex.replace('#', '');
    const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
    const n = Number.parseInt(full.slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex([r, g, b]: Rgb): string {
    const c = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
    return `#${c(r)}${c(g)}${c(b)}`;
}

/** WCAG 2's relative luminance. */
export function luminance(hex: string): number {
    const [r, g, b] = parseHex(hex).map((v) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2's contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** HSL, h in degrees, s and l 0-1. */
export function toHsl(hex: string): [number, number, number] {
    const [r, g, b] = parseHex(hex).map((v) => v / 255) as Rgb;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    return [h, s, l];
}

export function fromHsl(h: number, s: number, l: number): string {
    const k = (n: number) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return toHex([f(0) * 255, f(8) * 255, f(4) * 255]);
}

/** The colour with its HSL lightness moved by `dl` (clamped). */
export function shade(hex: string, dl: number): string {
    const [h, s, l] = toHsl(hex);
    return fromHsl(h, s, Math.min(0.95, Math.max(0.05, l + dl)));
}

/** `a` laid over `b` at `share` (0-1), as `color-mix(in srgb, a share, b)`. */
export function mix(a: string, b: string, share: number): string {
    const x = parseHex(a);
    const y = parseHex(b);
    return toHex([0, 1, 2].map((i) => (x[i] as number) * share + (y[i] as number) * (1 - share)) as Rgb);
}

// --- readability -----------------------------------------------------------

/** The words on the accent: white, always (the owner, 2026-12-14). */
export const ON_LIGHT = '#ffffff';

/** WCAG AA for normal text: the words on a button. */
export const TEXT_CONTRAST = 4.5;
/** WCAG AA for a control's own edge against what it sits on (1.4.11). */
export const UI_CONTRAST = 3;

/** What each theme puts an accent on: both of Day's sides, and Night's two greys. */
export const GROUNDS: Record<Theme, string[]> = {
    night: ['#121212', '#1b1b1b'],
    day: ['#ffffff', '#f6f6f6'],
};

/** The most of the accent a wash under its own words holds (the preferences' picked segment, 18%). */
export const WASH = 0.18;

/**
 * The accent as a fill in a theme, and the words on it: white, which
 * stands 4.5:1 off the fill -- WCAG AA for normal text -- the colour
 * deepened (HSL lightness down, hue and saturation kept) as far as that
 * takes and no further. In Day the fill also stands 3:1 off the grounds,
 * which a fill that dark always does; in Night the accent as words and
 * icons is lifted apart from it (`accentTokens`).
 */
export function readableAccent(hex: string, _theme: Theme): { accent: string; onAccent: string } {
    const [h, s, l] = toHsl(hex);
    let accent = hex;
    for (let step = 1; step <= 200 && contrast(accent, ON_LIGHT) < TEXT_CONTRAST; step++) accent = fromHsl(h, s, Math.max(0, l - step / 200));
    return { accent, onAccent: ON_LIGHT };
}

/** Where the accent is words (links, inline actions, the accent text): each theme's surface, field and incoming bubbles. */
export const TEXT_GROUNDS: Record<Theme, string[]> = {
    night: ['#121212', '#1b1b1b', '#272727', '#2c2c2c'],
    day: ['#ffffff', '#f6f6f6', '#f0f0f0', '#e9e9e9', '#f4f7fb'],
};

/**
 * The accent as words in Day: the fill, deepened a shade at a time until
 * it reads 4.5:1 on every ground words in the accent sit on there.
 */
function dayInk(fill: string): string {
    let x = fill;
    for (let i = 0; i < 100 && TEXT_GROUNDS.day.some((g) => contrast(x, g) < TEXT_CONTRAST); i++) x = shade(x, -0.01);
    return x;
}

/**
 * The accent as words and icons on Night's grounds: the fill, lifted a
 * shade at a time until it stands 4.5:1 off the incoming bubble (a link
 * there) and 3:1 off the grounds and a wash of itself on them.
 */
function nightInk(fill: string): string {
    const ok = (c: string) =>
        TEXT_GROUNDS.night.every((g) => contrast(c, g) >= TEXT_CONTRAST) && GROUNDS.night.every((g) => contrast(c, mix(c, g, WASH)) >= UI_CONTRAST);
    let x = fill;
    for (let i = 0; i < 100 && !ok(x); i++) x = shade(x, 0.01);
    return x;
}

/** The darker of `c` and its shades that stands `ratio` off `ground`. */
function deepEnough(c: string, ground: string, ratio: number): string {
    let x = c;
    for (let i = 0; i < 20 && contrast(x, ground) < ratio; i++) x = shade(x, -0.04);
    return x;
}

/** Our bubble's meta line: mostly its words' white, whiter until it stands 3:1 off the fill. */
function outDim(on: string, fill: string): string {
    let share = 0.75;
    while (share < 1 && contrast(mix(on, fill, share), fill) < UI_CONTRAST) share += 0.05;
    return mix(on, fill, Math.min(share, 1));
}

/** Night's incoming bubble, where the accent is a link or a card's action. */
export const NIGHT_BUBBLE_IN = '#2c2c2c';

/** Day's incoming bubbles: the window's grey and the chat side's white. */
export const DAY_BUBBLES_IN = ['#e9e9e9', '#ffffff'];

/** How much of the accent the mentions-me bubble's tint holds (message-row.ts `.bubble--mention`). */
export const MENTION_TINT = 0.12;

/** How much of the dim words the mentions-me bubble's dim words keep, the rest its words' colour, to stand 4.5:1 off the tint. */
export const MENTION_DIM = 0.8;

/** How much of the accent a mention chip's wash holds (linkify.ts `.mention`). */
export const CHIP_WASH = 0.14;

/**
 * Where `--accent-strong` is the words, for an incoming bubble: the bubble,
 * the mentions-me tint of it and a chip's wash on the bubble.
 */
export function strongGrounds(accent: string, bubble: string): string[] {
    return [bubble, mix(accent, bubble, MENTION_TINT), mix(accent, bubble, CHIP_WASH)];
}

/**
 * The accent as words on its own washes (theme.css `--accent-strong`): from
 * `start`, a shade at a time lighter in Night, deeper in Day, until it stands
 * 4.5:1 off every ground `strongGrounds` gives for each bubble.
 */
export function strongAccent(theme: Theme, accent: string, start: string, bubbles: string[]): string {
    const grounds = bubbles.flatMap((b) => strongGrounds(accent, b));
    const step = theme === 'night' ? 0.01 : -0.01;
    let x = start;
    for (let i = 0; i < 100 && grounds.some((g) => contrast(x, g) < TEXT_CONTRAST); i++) x = shade(x, step);
    return x;
}

/**
 * Every custom property a chosen accent writes on <html>, for a theme: the
 * accent family and what each theme draws from its accent, the chat-side
 * twins included (`styles/theme.css`). Night fills our own bubble with the
 * accent and writes on it in the accent's words colour; Day's window does
 * the same (day), and its chat side tints the bubble lightly and keeps its
 * dark words (ocean), the pattern wallpaper filled with the accent.
 */
export function accentTokens(theme: Theme, hex: string): Record<string, string> {
    const { accent, onAccent } = readableAccent(hex, theme);
    const deep = shade(accent, -0.12);
    // The accent as words and icons: lifted off Night's dark grounds
    // (nightInk), deepened for Day's grey ones (dayInk), 4.5:1 wherever words
    // in it sit; the fill under the white words kept as it is. Text in the
    // accent is --accent, never the fill or its deep shade (the owner, 2026-12-14).
    const ink = theme === 'night' ? nightInk(accent) : dayInk(accent);
    // The lighter shade (the quote bar in Night, a hover): from the words' colour in Night, off its dark grounds.
    const accent2 = shade(theme === 'night' ? ink : accent, 0.12);
    const family = {
        '--accent': ink,
        '--accent2': accent2,
        '--accent-deep': deep,
        '--accent-fill': accent,
        '--accent-strong': theme === 'night' ? strongAccent(theme, ink, accent2, [NIGHT_BUBBLE_IN]) : strongAccent(theme, accent, deep, DAY_BUBBLES_IN),
        '--text-on-accent': onAccent,
    };
    const filled = {
        '--bubble-out': accent,
        '--bubble-out-text': onAccent,
        '--bubble-out-dim': outDim(onAccent, accent),
        '--receipt': onAccent,
        '--receipt-edge': deep,
    };
    const twins = (o: Record<string, string>) =>
        Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/^--/, '--chat-'), v]));
    if (theme === 'night') {
        const side = { ...family, ...filled, '--quote': accent2 };
        return { ...side, ...twins(side) };
    }
    // Day's window: day's way, the words on the filled bubble the accent's.
    const wallpaper = { '--wallpaper-fill': mix(accent, '#ffffff', 0.12), '--wallpaper-ink': accent };
    const window = { ...family, ...filled, '--quote': deep, ...wallpaper };
    // Day's chat side: ocean's way, a tint with dark words and the ticks in the accent, on Day's wallpaper.
    const tint = mix(accent, '#ffffff', 0.2);
    const chat = {
        ...family,
        '--bubble-out': tint,
        '--receipt': deepEnough(deep, tint, UI_CONTRAST),
        '--receipt-edge': 'transparent',
        '--selection': mix(accent, '#ffffff', 0.4),
        '--menu-hover': mix(accent, '#ffffff', 0.1),
        ...wallpaper,
    };
    return { ...window, ...twins(chat) };
}

// --- Auto: the colour of the wallpaper's picture ---------------------------

/**
 * Below this HSL saturation the picture has no colour to speak of (a grey
 * sky, a black-and-white photo), and Auto keeps the theme's own accent
 * rather than a grey button.
 */
export const GREY_SATURATION = 0.12;

/**
 * The accent a picture's pixels give (RGBA, four bytes a pixel), through
 * fast-average-color's `dominant` algorithm: the most common colour once
 * near ones are bucketed together, which is the picture's own colour where
 * an average of a photo is mud. Null for a picture too grey to say.
 */
export async function accentFromPixels(pixels: Uint8ClampedArray | Uint8Array | number[]): Promise<string | null> {
    const { FastAverageColor } = await import('fast-average-color');
    const fac = new FastAverageColor();
    const [r, g, b] = fac.getColorFromArray4(pixels, { algorithm: 'dominant' });
    const hex = toHex([r, g, b]);
    return toHsl(hex)[1] < GREY_SATURATION ? null : hex;
}

/** The edge a picture is scaled down to before its pixels are read: plenty for one colour. */
const SAMPLE_EDGE = 64;

/** A data URL's pixels, read through a small canvas. */
export async function samplePixels(url: string): Promise<Uint8ClampedArray> {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, SAMPLE_EDGE / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No canvas');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

let sampler: (url: string) => Promise<Uint8ClampedArray | Uint8Array | number[]> = samplePixels;

/** The tests' way in: a picture's pixels without a canvas (jsdom has none). */
export function setPixelSampler(fn: typeof sampler | null): void {
    sampler = fn ?? samplePixels;
}

/**
 * The accent a picture gives (Auto), read through the same sampler as the
 * device's wallpaper; null for a picture too grey, or unreadable. A chat's
 * own picture takes its Auto colour here (state/chat-style.ts).
 */
export async function pictureAccent(url: string): Promise<string | null> {
    try {
        return await accentFromPixels(await sampler(url));
    } catch {
        return null;
    }
}

/** A short fingerprint of a picture (FNV-1a over the data URL), to key the kept Auto colour. */
export function fingerprint(s: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return `${s.length.toString(36)}.${(h >>> 0).toString(36)}`;
}

// --- the pick, kept and put in force ---------------------------------------

const listeners = new Set<() => void>();

function read(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function write(key: string, value: string | null): void {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    } catch {
        // Not kept, but still in force for this page's life.
    }
}

function isPick(v: string | null): v is AccentPick {
    return v === 'theme' || v === 'auto' || v === 'custom' || (v !== null && Object.prototype.hasOwnProperty.call(ACCENT_PRESETS, v));
}

/** A colour as `<input type=color>` gives it: `#rrggbb`, lower case; null for anything else. */
export function customColour(v: string | null | undefined): string | null {
    const c = (v ?? '').trim().toLowerCase();
    return /^#[0-9a-f]{6}$/.test(c) ? c : null;
}

let chosen: AccentPick | null = null;
/** The reader's own colour, `#rrggbb`, or null for none chosen yet. */
let custom: string | null = null;
let loaded = false;
/** The colour Auto took, and from which picture. */
let auto: { print: string; hex: string | null } | null = null;
/** The picture being read now, so a second change does not start a second read. */
let reading: string | null = null;

function load(): void {
    if (loaded) return;
    loaded = true;
    const v = read(ACCENT_KEY);
    custom = customColour(read(ACCENT_CUSTOM_KEY));
    chosen = isPick(v) && (v !== 'custom' || custom) ? v : null;
    const kept = read(ACCENT_AUTO_KEY);
    const [print, hex] = (kept ?? '').split(' ');
    auto = print ? { print, hex: hex && /^#[0-9a-f]{6}$/.test(hex) ? hex : null } : null;
}

/** The accent picked: the theme's own until something else is. */
export function accentPick(): AccentPick {
    load();
    return chosen ?? 'theme';
}

/**
 * The colour Auto gives now: the one taken from the picture in force, or
 * null -- no picture (the pattern and the plain wallpaper), a picture too
 * grey, or one not read yet (`applyAccent` starts the read).
 */
export function autoAccent(): string | null {
    load();
    const image = wallpaperKind() === 'image' ? wallpaperImage() : null;
    if (!image || !auto || auto.print !== fingerprint(image)) return null;
    return auto.hex;
}

/** True while Auto has a picture to take a colour from. */
export function autoHasPicture(): boolean {
    return wallpaperKind() === 'image' && !!wallpaperImage();
}

/** The reader's own colour, `#rrggbb`, kept whether or not it is in force; null before one was chosen. */
export function customAccent(): string | null {
    load();
    return custom;
}

/** A workspace's own accent (state/workspace-appearance.ts) while it is in front; null for the pick. */
let accentOverride: string | null = null;

/** Put a workspace's accent in force, or with null the pick again. */
export function setAccentOverride(hex: string | null): void {
    if (hex === accentOverride) return;
    accentOverride = hex;
    applyAccent();
}

/**
 * The accent of the account in focus (state/account-appearance.ts: the open
 * chat's account, else the current one), null for the theme's own blue.
 * Below a workspace's own accent, above the device's old pick; never stored
 * as the device's pick.
 */
let accountAccent: string | null = null;

/** Put the focused account's accent in force, or with null the theme's own again. */
export function setAccountAccent(hex: string | null): void {
    if (hex === accountAccent) return;
    accountAccent = hex;
    applyAccent();
}

/** The colour asked for, before it is made readable; null is the theme's own. */
export function accentColour(): string | null {
    if (accentOverride) return accentOverride;
    if (accountAccent) return accountAccent;
    return pickedAccentColour();
}

/** The colour the device's own pick gives (Auto's once read); null for the theme's own. */
export function pickedAccentColour(): string | null {
    const p = accentPick();
    if (p === 'theme') return null;
    if (p === 'auto') return autoAccent();
    if (p === 'custom') return custom;
    return ACCENT_PRESETS[p];
}

let written: string[] = [];

/** Put the accent in force on <html> for the theme in force, reading the picture first if Auto needs it. */
export function applyAccent(): void {
    const root = document.documentElement;
    for (const k of written) root.style.removeProperty(k);
    written = [];
    const hex = accentColour();
    if (hex) {
        for (const [k, v] of Object.entries(accentTokens(currentTheme(), hex))) {
            root.style.setProperty(k, v);
            written.push(k);
        }
    }
    if (accentPick() === 'auto') void readPicture();
    for (const fn of [...listeners]) fn();
}

/** Read the wallpaper's picture for Auto, unless its colour is already known; the accent follows. */
export async function readPicture(): Promise<void> {
    const image = wallpaperKind() === 'image' ? wallpaperImage() : null;
    if (!image) return;
    const print = fingerprint(image);
    if ((auto && auto.print === print) || reading === print) return;
    reading = print;
    let hex: string | null = null;
    try {
        hex = await accentFromPixels(await sampler(image));
    } catch {
        // An unreadable picture: the theme's own accent, as with none.
        hex = null;
    } finally {
        reading = null;
    }
    auto = { print, hex };
    write(ACCENT_AUTO_KEY, hex ? `${print} ${hex}` : print);
    if (accentPick() === 'auto') applyAccent();
}

/** Pick an accent; the theme's own forgets the pick. Custom only once a colour of the reader's is kept. */
export function chooseAccent(p: AccentPick): void {
    load();
    if (!isPick(p) || (p === 'custom' && !custom)) return;
    chosen = p === 'theme' ? null : p;
    write(ACCENT_KEY, chosen);
    applyAccent();
}

/** Take `hex` as the reader's own colour and put it in force; anything that is no `#rrggbb` is ignored. */
export function chooseCustomAccent(hex: string): void {
    load();
    const c = customColour(hex);
    if (!c) return;
    custom = c;
    write(ACCENT_CUSTOM_KEY, c);
    chosen = 'custom';
    write(ACCENT_KEY, chosen);
    applyAccent();
}

/** The device's old pick forgotten (state/account-appearance.ts moved it to the accounts). */
export function forgetAccentPick(): void {
    load();
    if (chosen === null) return;
    chosen = null;
    write(ACCENT_KEY, null);
    applyAccent();
}

/** The pick read again from storage: another window of this page changed it. */
export function reloadAccent(): void {
    loaded = false;
    applyAccent();
}

export function onAccentChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

let watching = false;

/** Put the accent in force and keep it there across theme and wallpaper changes. */
export function startAccent(): void {
    applyAccent();
    if (watching) return;
    watching = true;
    onThemeChange(applyAccent);
    onWallpaperChange(applyAccent);
}
