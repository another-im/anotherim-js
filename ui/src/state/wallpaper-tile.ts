import pattern from '../styles/wallpaper-pattern.png';

/**
 * The pattern wallpaper's tile: the drawing (`styles/wallpaper-pattern.png`,
 * whose alpha is the drawing) filled with the palette's ink at the pattern's
 * opacity over the palette's fill, rendered once per palette and device
 * pixel scale and painted by the chat view as a plain repeated background.
 *
 * Why not a mask over an ink fill, as it was: WebKitGTK's non-accelerated
 * path (no GL in the UI process) re-renders a masked, translucent box on
 * every repaint that touches it, and the wallpaper is under the whole chat
 * column, so a key in the composer cost a mask of the column's size (at 4K
 * three quarters of the frame). A repeated picture is a blit.
 */

/** The tile's edge in CSS pixels: the drawing's own size. */
export const TILE = 600;

/** The ink's share over the fill where the theme names none (theme.css --wallpaper-share: Night 4.5%, Day 6%, design dialogs-1214 v3). */
export const TILE_OPACITY = 0.06;

/** The theme's ink share, read off the page's root. */
function share(): number {
    const v = typeof document === 'undefined' ? NaN : parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--wallpaper-share'));
    return v > 0 && v < 1 ? v : TILE_OPACITY;
}

/** How many tiles are kept; a colour dragged through the accent picker makes one per step. */
const KEEP = 4;

export type TileRenderer = (ink: string, fill: string, scale: number) => Promise<string>;

/** The device pixel scale a tile is drawn at: 1, or 2 on HiDPI, so a tile maps onto the screen's pixels one to one. */
export function tileScale(dpr: number = globalThis.devicePixelRatio || 1): number {
    return dpr >= 1.5 ? 2 : 1;
}

let drawing: Promise<HTMLImageElement> | null = null;

function loadDrawing(): Promise<HTMLImageElement> {
    drawing ??= (async () => {
        const img = new Image();
        img.src = pattern;
        await img.decode();
        return img;
    })();
    drawing.catch(() => {
        drawing = null;
    });
    return drawing;
}

/** The drawing at `scale` in the ink at `TILE_OPACITY` over the fill, an opaque PNG object URL. */
export async function renderTile(ink: string, fill: string, scale: number): Promise<string> {
    const img = await loadDrawing();
    const edge = TILE * scale;
    const canvas = document.createElement('canvas');
    canvas.width = edge;
    canvas.height = edge;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D canvas');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, edge, edge);
    // source-in keeps the drawing's alpha and takes the ink's colour times
    // the global alpha: what the mask over an ink fill at that opacity drew.
    ctx.globalCompositeOperation = 'source-in';
    ctx.globalAlpha = share();
    ctx.fillStyle = ink;
    ctx.fillRect(0, 0, edge, edge);
    // The fill under it, baked in: an opaque tile is the whole wallpaper, one blit.
    ctx.globalCompositeOperation = 'destination-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, edge, edge);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
    if (!blob) throw new Error('Could not encode the tile');
    return URL.createObjectURL(blob);
}

let renderer: TileRenderer = renderTile;

/** Tests swap the renderer (happy-dom has no canvas); null puts the real one back. */
export function setTileRenderer(fn: TileRenderer | null): void {
    renderer = fn ?? renderTile;
    forgetTiles();
}

type Entry = { url: string | null; pending: Promise<string | null> };
const tiles = new Map<string, Entry>();

function keyOf(ink: string, fill: string, scale: number): string {
    return `${ink} ${fill}@${scale}`;
}

/** The tile for these colours at `scale` if it is drawn already, else null. */
export function tileNow(ink: string, fill: string, scale: number): string | null {
    return tiles.get(keyOf(ink, fill, scale))?.url ?? null;
}

/** The tile for these colours at `scale`, drawn once and kept; null where it cannot be drawn (the fill shows alone). */
export function patternTile(ink: string, fill: string, scale: number): Promise<string | null> {
    const key = keyOf(ink, fill, scale);
    const had = tiles.get(key);
    if (had) {
        // Most recently used last, so the oldest is the one let go.
        tiles.delete(key);
        tiles.set(key, had);
        return had.pending;
    }
    const entry: Entry = { url: null, pending: Promise.resolve(null) };
    entry.pending = renderer(ink, fill, scale).then(
        (url) => {
            // Let go before it was drawn (a newer colour pushed it out): nobody shows it.
            if (tiles.get(key) !== entry) {
                URL.revokeObjectURL(url);
                return null;
            }
            entry.url = url;
            return url;
        },
        () => {
            // Not drawn (no canvas, an unreadable drawing): asked again next time.
            if (tiles.get(key) === entry) tiles.delete(key);
            return null;
        },
    );
    tiles.set(key, entry);
    while (tiles.size > KEEP) {
        const [oldest, old] = tiles.entries().next().value as [string, Entry];
        tiles.delete(oldest);
        if (old.url) URL.revokeObjectURL(old.url);
    }
    return entry.pending;
}

/** Let every tile go. */
export function forgetTiles(): void {
    for (const e of tiles.values()) if (e.url) URL.revokeObjectURL(e.url);
    tiles.clear();
}
