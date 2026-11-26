import { t } from '../i18n/index.js';
import { fromBase64 } from '../protocol/bytes.js';
import { chatAcc, type ChatEntry, type ChatStyle } from '../protocol/model.js';
import type { ChatStyleArgs, ChatStyleEntry } from '../protocol/api.js';
import { ACCENT_PRESETS, accentPick, customAccent, customColour, pictureAccent, type AccentPreset } from './accent.js';
import { errorText, Observable } from './observable.js';
import type { Store } from './store.js';
import { encodeWallpaper, wallpaperImage, wallpaperKind, type Wallpaper } from './wallpaper.js';

/**
 * A chat's own wallpaper and accent ("Set wallpaper", libtacky 1.3.0's
 * `chats set_style`, https://ns.another.im/chatstyle/0): a layer over the device's
 * wallpaper (state/wallpaper.ts) and accent (state/accent.ts), synced to
 * the account's devices, sealed to them.
 *
 * What a chat draws, in this order: the chat's own style (its row's
 * `style`); else the workspace in front's wallpaper (its appearance,
 * state/workspace-appearance.ts); else the account's default (the entry
 * with no JID, "Use for all chats"); else this device's pick. A layer is taken
 * whole: its wallpaper, its dim and blur, and its accent -- which, absent,
 * is the app's own (the device's pick), never a colour of its own. The
 * accent of a chat's layer is drawn on the chat column only (the `--chat-*`
 * twins, views/chat-view.ts), the rest of the window keeps the app's.
 *
 * A picture is drawn from the file libtacky fetched and decrypted
 * (`image.path`); until it has, the pattern stands in and the row's update
 * brings the picture. Everything here is off while the pinned libtacky has
 * no chat styles (`TackyApi.chatStyle`, `CHAT_STYLE`): every chat then
 * draws the device's pick.
 */

export type StyleSource = 'chat' | 'workspace' | 'account' | 'device';

/** What the sheet picks for the accent: the app's own, Auto (from the picture), or a colour. */
export type StyleAccent = 'theme' | 'auto' | string;

export interface ResolvedStyle {
    /** Which layer won. */
    source: StyleSource;
    /** What to draw now; `image` only with a picture to draw (else the pattern stands in). */
    wallpaper: Wallpaper | 'none';
    /** The layer's own wallpaper, `image` too while its picture is on its way. */
    asked: Wallpaper | 'none';
    /** The picture to draw (an object URL, or the device's data URL), null without one. */
    image: string | null;
    /** The colour to draw the chat column's accent in, null for the app's own. */
    accent: string | null;
    /** What the layer picked for the accent (`auto` and the rest), for the sheet. */
    accentPick: StyleAccent;
    dim: number;
    blur: number;
}

/** The style's key for a chat: a room's JID with `?join` (a room's private chat is `room/nick`, as its row has it). */
export function styleJid(chat: Pick<ChatEntry, 'jid' | 'groupchat'> & { kind?: ChatEntry['kind'] }): string {
    const room = chat.kind === 'muc' || (chat.kind === undefined && chat.groupchat);
    return room && !chat.jid.endsWith('?join') ? `${chat.jid}?join` : chat.jid;
}

const WALLPAPER_KINDS = ['pattern', 'plain', 'image', 'none'] as const;

function kindOf(v: unknown): Wallpaper | 'none' {
    return (WALLPAPER_KINDS as readonly string[]).includes(String(v)) ? (v as Wallpaper | 'none') : 'pattern';
}

/** 0..1 from a number or a string; 0 for anything else. */
function unit(v: unknown): number {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

/** Whether a style says anything of a chat's look (the account's default may hold only the account's colour). */
export function drawsChat(style: ChatStyle): boolean {
    return ['wallpaper', 'accent', 'dim', 'blur', 'image'].some((k) => style[k as keyof ChatStyle] !== undefined && style[k as keyof ChatStyle] !== '');
}

/** A layer's accent as the sheet picks it: `auto`, a `#rrggbb`, or the app's own. */
export function accentOf(style: ChatStyle | null | undefined): StyleAccent {
    const a = String(style?.accent ?? '').trim().toLowerCase();
    if (a === 'auto') return 'auto';
    return customColour(a) ?? 'theme';
}

/** The device's own accent pick as a colour the sheet starts from. */
function deviceAccent(): StyleAccent {
    const p = accentPick();
    if (p === 'theme' || p === 'auto') return p;
    if (p === 'custom') return customAccent() ?? 'theme';
    return ACCENT_PRESETS[p as AccentPreset];
}

/** This device's own pick (state/wallpaper.ts, state/accent.ts): what every chat drew before chat styles. */
export function deviceStyle(): ResolvedStyle {
    const kind = wallpaperKind();
    return {
        source: 'device',
        wallpaper: kind,
        asked: kind,
        image: kind === 'image' ? wallpaperImage() : null,
        accent: null,
        accentPick: deviceAccent(),
        dim: 0,
        blur: 0,
    };
}

/**
 * The workspace in front's wallpaper (state/workspace-appearance.ts), as a
 * chat style for an account: the layer between a chat's own style and the
 * rest; null without one.
 */
let workspaceLayer: ((acc: string) => ChatStyle | null) | null = null;

export function setWorkspaceLayer(fn: ((acc: string) => ChatStyle | null) | null): void {
    workspaceLayer = fn;
}

/** What the sheet hands over. */
export interface StylePick {
    wallpaper: 'pattern' | 'plain' | 'image';
    accent: StyleAccent;
    dim: number;
    /** A new picture to send; absent keeps the one the style has. */
    picture?: Blob;
}

/** How many fetched pictures are kept drawn. */
const KEEP_PICTURES = 8;

export class ChatStyles extends Observable {
    #store: Store;
    /** acc -> style key ('' for the account's default) -> style. */
    #styles = new Map<string, Map<string, ChatStyle>>();
    /** A fetched picture's path -> its object URL ('' while being read). */
    #pictures = new Map<string, string>();
    /** A picture's object URL -> the colour Auto takes from it (null: none). */
    #autos = new Map<string, string | null>();
    #encode: (file: Blob) => Promise<string> = encodeWallpaper;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('chatlist', 'Item', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const item = args.item as unknown as ChatEntry | undefined;
            if (acc && item && typeof item.jid === 'string') this.#noteRow(acc, item, true);
        });
        store.api.onChatStyles((acc, list) => this.#take(acc, list));
        store.onConnected((acc) => void this.refresh(acc));
        let seen: ChatEntry[] | null = null;
        const scan = () => {
            const { chats, activeAccount } = store.state;
            if (chats === seen) return;
            seen = chats;
            let moved = false;
            for (const c of chats) {
                const acc = chatAcc(c, activeAccount);
                if (acc && this.#noteRow(acc, c, false)) moved = true;
            }
            if (moved) this.changed();
        };
        store.subscribe(scan);
        scan();
    }

    /** Draw every chat again: a layer from outside moved (the workspace in front's, state/workspace-appearance.ts). */
    repaint(): void {
        this.changed();
    }

    /** Whether the backend keeps chat styles at all. */
    get supported(): boolean {
        return this.#store.api.chatStyle;
    }

    /** Tests swap the picture encoder (happy-dom has no canvas). */
    setEncoder(fn: ((file: Blob) => Promise<string>) | null): void {
        this.#encode = fn ?? encodeWallpaper;
    }

    #map(acc: string): Map<string, ChatStyle> {
        let m = this.#styles.get(acc);
        if (!m) {
            m = new Map();
            this.#styles.set(acc, m);
        }
        return m;
    }

    /** A row's `style` into the map; whether anything moved. */
    #noteRow(acc: string, c: ChatEntry, tell: boolean): boolean {
        if (!this.supported) return false;
        const key = styleJid(c);
        const m = this.#map(acc);
        const had = m.get(key);
        const style = c.style && typeof c.style === 'object' ? c.style : undefined;
        if (!style && !had) return false;
        if (style && had && JSON.stringify(style) === JSON.stringify(had)) return false;
        if (style) m.set(key, style);
        else m.delete(key);
        if (tell) this.changed();
        return true;
    }

    /** A whole list (`chats styles`, `<ChatStyles>`) in place of what was known. */
    #take(acc: string, list: ChatStyleEntry[]): void {
        if (!this.supported) return;
        const m = new Map<string, ChatStyle>();
        for (const e of list) {
            const { jid, ...style } = e;
            m.set(typeof jid === 'string' ? jid : '', style);
        }
        this.#styles.set(acc, m);
        this.changed();
    }

    /** Ask the backend for every style of the account again. */
    async refresh(acc: string): Promise<void> {
        if (!this.supported || !acc) return;
        try {
            this.#take(acc, await this.#store.api.chatStyles(acc));
        } catch {
            // Not answered (a store not open yet): the rows still bring theirs.
        }
    }

    /** The chat's own style, or with `jid` null the account's default; undefined when there is none. */
    own(acc: string, jid: string | null): ChatStyle | undefined {
        return this.#styles.get(acc)?.get(jid ?? '');
    }

    /** What a chat draws: its own style, else the account's default, else this device's pick. */
    styleFor(acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'> & { kind?: ChatEntry['kind'] }): ResolvedStyle {
        if (this.supported) {
            const own = this.own(acc, styleJid(chat));
            if (own) return this.#resolve(acc, own, 'chat');
            // The workspace in front's (the user, 2026-11-26: chat > workspace > app).
            const ws = workspaceLayer?.(acc);
            if (ws) return this.#resolve(acc, ws, 'workspace');
            const all = this.own(acc, null);
            if (all && drawsChat(all)) return this.#resolve(acc, all, 'account');
        }
        return deviceStyle();
    }

    #resolve(acc: string, style: ChatStyle, source: StyleSource): ResolvedStyle {
        const asked = kindOf(style.wallpaper);
        const image = asked === 'image' ? this.#picture(acc, style) : null;
        const pick = accentOf(style);
        let accent: string | null = null;
        if (pick === 'auto') accent = image ? this.#auto(image) : null;
        else if (pick !== 'theme') accent = pick;
        return {
            source,
            asked,
            wallpaper: asked === 'image' && !image ? 'pattern' : asked,
            image,
            accent,
            accentPick: pick,
            dim: unit(style.dim),
            blur: unit(style.blur),
        };
    }

    /**
     * The picture's object URL once read; null until then (the read starts
     * here). libtacky says a picture is fetched by giving `image.path`, or
     * `image.encrypted` with `path` '' when the file store keeps it encrypted
     * at rest (the default): then `file read` by the url gives the bytes.
     */
    #picture(acc: string, style: ChatStyle): string | null {
        const image = style.image;
        const path = String(image?.path ?? '');
        const source = String(image?.url ?? '');
        if (!image || (!path && image.encrypted !== true) || !(path || source)) return null;
        const key = path || source;
        const url = this.#pictures.get(key);
        if (url !== undefined) return url || null;
        this.#pictures.set(key, '');
        void this.#store.api.fileRead(acc, source, path).then(
            (bytes) => {
                if (this.#pictures.get(key) !== '') return;
                const type = String(image.type ?? '') || 'image/jpeg';
                this.#pictures.set(key, URL.createObjectURL(new Blob([bytes as BlobPart], { type })));
                this.#trim();
                this.changed();
            },
            () => {
                // Not readable (gone from the store): asked again at the next change.
                this.#pictures.delete(key);
            },
        );
        return null;
    }

    #trim(): void {
        while (this.#pictures.size > KEEP_PICTURES) {
            const [oldest, url] = this.#pictures.entries().next().value as [string, string];
            this.#pictures.delete(oldest);
            if (url) {
                this.#autos.delete(url);
                URL.revokeObjectURL(url);
            }
        }
    }

    /** Auto's colour from a chat's picture; null until read, and for a picture with none. */
    #auto(url: string): string | null {
        if (this.#autos.has(url)) return this.#autos.get(url) ?? null;
        this.#autos.set(url, null);
        void pictureAccent(url).then((hex) => {
            this.#autos.set(url, hex);
            if (hex) this.changed();
        });
        return null;
    }

    /**
     * Apply what the sheet picked to a chat (`jid`) or, with `jid` null, as
     * the account's default -- which also drops the chat's own (`clearJid`),
     * so the chat the sheet was opened on shows it. A new picture is scaled
     * as the device's is (`WALLPAPER_EDGE`, JPEG) and handed over by path.
     * Resolves to '' when all of it was kept, else one short line: what was
     * refused ("no personal storage": the rest still applies).
     */
    async apply(acc: string, jid: string | null, pick: StylePick, clearJid?: string): Promise<string> {
        const args: ChatStyleArgs = {
            ...(jid ? { jid } : {}),
            wallpaper: pick.wallpaper,
            // '' drops an accent the style had: the app's own.
            accent: pick.accent === 'theme' ? '' : pick.accent,
            dim: Math.round(unit(pick.dim) * 100) / 100,
        };
        const files = this.#store.backend.files;
        let path = '';
        let refused = '';
        // A picture goes only with the Picture wallpaper (libtacky refuses `image` with another).
        if (pick.picture && pick.wallpaper === 'image') {
            try {
                const url = await this.#encode(pick.picture);
                if (!url.startsWith('data:image/') || !files) throw new Error('unreadable');
                path = await files.put('wallpaper.jpg', fromBase64(url.slice(url.indexOf(',') + 1)));
                args.image = path;
            } catch {
                refused = t('That picture could not be read.');
                if (pick.wallpaper === 'image' && !this.own(acc, jid)?.image) args.wallpaper = 'pattern';
            }
        }
        try {
            await this.#store.api.chatSetStyle(acc, args);
            if (!jid && clearJid && this.own(acc, clearJid)) await this.#store.api.chatClearStyle(acc, clearJid);
        } catch (err) {
            refused = refusal(err);
        } finally {
            if (path) await files?.drop?.(path).catch(() => undefined);
        }
        await this.refresh(acc);
        return refused;
    }

    /** Drop a chat's own style, or with `jid` null the account's default; '' or the refusal in words. */
    async reset(acc: string, jid: string | null): Promise<string> {
        let refused = '';
        // The default also keeps the account's colour, which is no part of the look: kept.
        const color = jid ? '' : String(this.own(acc, null)?.color ?? '');
        try {
            await this.#store.api.chatClearStyle(acc, jid ?? undefined);
            if (color) await this.#store.api.chatSetStyle(acc, { color });
        } catch (err) {
            refused = refusal(err);
        }
        await this.refresh(acc);
        return refused;
    }
}

/** A refusal in one short line: the storage's own, else the backend's words. */
export function refusal(err: unknown): string {
    const why = errorText(err);
    if (/no personal storage/i.test(why)) return t('No storage for pictures on your server; the rest was saved.');
    return t('Not saved: {reason}', { reason: why });
}

export function chatStyles(store: Store): ChatStyles {
    return store.feature('chat-style', (s) => new ChatStyles(s));
}
