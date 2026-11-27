import { t } from '../i18n/index.js';
import { fromBase64 } from '../protocol/bytes.js';
import { chatAcc, type ChatEntry, type ChatStyle } from '../protocol/model.js';
import type { ChatStyleArgs, ChatStyleEntry } from '../protocol/api.js';
import { ACCENT_PRESETS, accentPick, customAccent, customColour, pictureAccent, type AccentPreset } from './accent.js';
import { errorText, Observable } from './observable.js';
import { profileStyles, type ProfileLook } from './profile-styles.js';
import type { Store } from './store.js';
import { encodeWallpaper, wallpaperImage, wallpaperKind, type Wallpaper } from './wallpaper.js';

/**
 * A chat's look ("Chat appearance…", libtacky 1.3.0's `chats set_style`,
 * https://ns.another.im/chatstyle/0), synced to the account's devices,
 * sealed to them. Each chat draws one of three looks (the user,
 * 2026-11-28):
 *
 * - `theirs`: the contact's published appearance (profile-style-0, read by
 *   state/profile-styles.ts): their accent and background; while their
 *   picture is not in, the pattern stands in. One-to-one chats only.
 * - `default`: the workspace in front's wallpaper and accent where it sets
 *   them (state/workspace-appearance.ts), else the account's background
 *   (the wallpaper on the account's default entry) and the account's accent
 *   (its `color`; none: the app's own, blue), else this device's pick.
 * - `own`: the chat's own wallpaper, accent, dim and blur.
 *
 * Which one: the entry's `look`, else `own` when the entry holds a look of
 * its own (entries from before `look`), else `theirs` when the contact
 * publishes a style, else `default`. A room has no `theirs`; nor has a
 * chat whose contact published nothing (any more): it draws `default`.
 *
 * The accent is drawn on the chat column only (the `--chat-*` twins,
 * views/chat-view.ts); null is the app's own. A chat's own picture is drawn
 * from the file libtacky fetched and decrypted (`image.path`); until it
 * has, the pattern stands in and the row's update brings it. Everything
 * here is off while the pinned libtacky has no chat styles
 * (`TackyApi.chatStyle`, `CHAT_STYLE`): every chat then draws the device's
 * pick.
 */

export type ChatLook = 'theirs' | 'default' | 'own';

export const CHAT_LOOKS: readonly ChatLook[] = ['theirs', 'default', 'own'];

/** Which layer the drawn look came from: the chat's own, the contact's, the workspace's, the account's background, this device's. */
export type StyleSource = 'chat' | 'theirs' | 'workspace' | 'account' | 'device';

/** What the sheet picks for the accent: the app's own, Auto (from the picture), or a colour. */
export type StyleAccent = 'theme' | 'auto' | string;

export interface ResolvedStyle {
    /** Which look the chat draws. */
    look: ChatLook;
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

/** The look an entry asked for; undefined for none, or one this app does not know. */
export function askedLook(style: ChatStyle | null | undefined): ChatLook | undefined {
    const v = String(style?.look ?? '');
    return (CHAT_LOOKS as readonly string[]).includes(v) ? (v as ChatLook) : undefined;
}

/** Whether a chat is a room's (or a room's private chat): no contact of its own to publish a look. */
export function isRoomChat(chat: Pick<ChatEntry, 'jid' | 'groupchat'> & { kind?: ChatEntry['kind'] }): boolean {
    return chat.kind === 'muc' || (chat.kind === undefined && !!chat.groupchat) || chat.jid.endsWith('?join') || chat.jid.includes('/');
}

/**
 * The look a chat draws: the entry's `look`; else `own` for an entry with
 * a look of its own; else `theirs` when the contact publishes one; else
 * `default`. `theirs` is never a room's, nor a chat's whose contact
 * publishes nothing.
 */
export function chatLook(entry: ChatStyle | null | undefined, room: boolean, publishes: boolean): ChatLook {
    const theirs = !room && publishes;
    const asked = askedLook(entry);
    if (asked === 'theirs') return theirs ? 'theirs' : 'default';
    if (asked) return asked;
    if (entry && drawsChat(entry)) return 'own';
    return theirs ? 'theirs' : 'default';
}

/** Whether a published look draws anything (an empty style is a withdrawn one). */
export function publishesLook(look: ProfileLook | null | undefined): boolean {
    return !!look && (!!look.accent || !!look.wallpaper || !!look.background);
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
        look: 'default',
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
 * The workspace in front's wallpaper and accent (state/workspace-appearance.ts),
 * as a chat style for an account: Default's first layer; null when it sets
 * neither. Each is taken on its own (a workspace may set only one).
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

    /** What a chat draws (the module's comment): its look as the entry, the contact and the workspace say. */
    styleFor(acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'> & { kind?: ChatEntry['kind'] }): ResolvedStyle {
        if (!this.supported) return deviceStyle();
        return this.styleIn(acc, chat, this.lookOf(acc, chat));
    }

    /** The look a chat draws now (the module's comment). */
    lookOf(acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'> & { kind?: ChatEntry['kind'] }): ChatLook {
        const room = isRoomChat(chat);
        return chatLook(this.own(acc, styleJid(chat)), room, !room && this.publishes(acc, chat.jid));
    }

    /** Whether the contact `jid` publishes a look `acc` can draw (asks for it the first time). */
    publishes(acc: string, jid: string): boolean {
        return publishesLook(profileStyles(this.#store).look(acc, jid));
    }

    /** What a chat would draw with `look` (the sheet previews each); `theirs` of a room, or of nothing published, is Default's. */
    styleIn(acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'> & { kind?: ChatEntry['kind'] }, look: ChatLook): ResolvedStyle {
        if (!this.supported) return deviceStyle();
        if (look === 'own') return this.#resolve(acc, this.own(acc, styleJid(chat)) ?? {}, 'chat', 'own');
        if (look === 'theirs' && !isRoomChat(chat)) {
            const theirs = profileStyles(this.#store).look(acc, chat.jid);
            if (publishesLook(theirs)) return this.#theirs(acc, chat.jid, theirs!);
        }
        return this.#default(acc);
    }

    /** The contact's published look: their background and accent; what they leave unsaid is Default's. */
    #theirs(acc: string, jid: string, look: ProfileLook): ResolvedStyle {
        const base = this.#default(acc);
        const ps = profileStyles(this.#store);
        // A picture without `background` is one (older publishers); nothing said of it keeps Default's.
        const asked: Wallpaper | 'none' | '' = look.background || (look.wallpaper ? 'image' : '');
        const pick = accentOf({ accent: look.accent });
        let wallpaper: Wallpaper | 'none' = base.wallpaper;
        let image: string | null = base.image;
        if (asked) {
            // Marks the JID shown, so libtacky fetches the picture (state/profile-styles.ts).
            image = asked === 'image' ? ps.wallpaper(acc, jid) || null : null;
            wallpaper = asked === 'image' && !image ? 'pattern' : asked;
        }
        let accent: string | null = null;
        if (pick === 'auto') accent = image && asked === 'image' ? this.#auto(image) : null;
        else if (pick !== 'theme') accent = pick;
        return {
            look: 'theirs',
            source: 'theirs',
            asked: asked || base.asked,
            wallpaper,
            image,
            accent: accent ?? base.accent,
            accentPick: accent ? pick : base.accentPick,
            dim: asked ? 0 : base.dim,
            blur: asked ? 0 : base.blur,
        };
    }

    /**
     * Default: the workspace in front's wallpaper, else the account's
     * background, else this device's pick; the workspace's accent, else the
     * account's (its colour), else the app's own.
     */
    #default(acc: string): ResolvedStyle {
        const ws = workspaceLayer?.(acc) ?? null;
        const account = this.own(acc, null);
        let out: ResolvedStyle;
        if (ws?.wallpaper) out = this.#resolve(acc, { ...ws, accent: undefined }, 'workspace', 'default');
        else if (account?.wallpaper) out = this.#resolve(acc, { wallpaper: account.wallpaper, image: account.image, dim: account.dim, blur: account.blur }, 'account', 'default');
        else out = deviceStyle();
        const accent = customColour(String(ws?.accent ?? '').toLowerCase()) ?? customColour(String(account?.color ?? '').toLowerCase());
        return { ...out, accent, accentPick: accent ?? 'theme' };
    }

    #resolve(acc: string, style: ChatStyle, source: StyleSource, look: ChatLook): ResolvedStyle {
        const asked = kindOf(style.wallpaper);
        const image = asked === 'image' ? this.#picture(acc, style) : null;
        const pick = accentOf(style);
        let accent: string | null = null;
        if (pick === 'auto') accent = image ? this.#auto(image) : null;
        else if (pick !== 'theme') accent = pick;
        return {
            look,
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
     * Apply what the sheet picked to a chat (`jid`). A new picture is scaled
     * as the device's is (`WALLPAPER_EDGE`, JPEG) and handed over by path.
     * Resolves to '' when all of it was kept, else one short line: what was
     * refused ("no personal storage": the rest still applies).
     */
    async apply(acc: string, jid: string, pick: StylePick): Promise<string> {
        const args: ChatStyleArgs = {
            jid,
            look: 'own',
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
                if (!this.own(acc, jid)?.image) args.wallpaper = 'pattern';
            }
        }
        try {
            await this.#store.api.chatSetStyle(acc, args);
        } catch (err) {
            refused = refusal(err);
        } finally {
            if (path) await files?.drop?.(path).catch(() => undefined);
        }
        await this.refresh(acc);
        return refused;
    }

    /**
     * Draw `look` in a chat (`jid`, its style key): Theirs or Default. The
     * chat's own wallpaper, accent, dim and blur go; the entry keeps the
     * look alone (synced as any other). '' or the refusal in words.
     */
    async setLook(acc: string, jid: string, look: Exclude<ChatLook, 'own'>): Promise<string> {
        let refused = '';
        try {
            const had = this.own(acc, jid);
            if (had && drawsChat(had)) await this.#store.api.chatClearStyle(acc, jid);
            await this.#store.api.chatSetStyle(acc, { jid, look });
        } catch (err) {
            refused = refusal(err);
        }
        await this.refresh(acc);
        return refused;
    }

    /** Drop a chat's own style, or with `jid` null the account's default; '' or the refusal in words. */
    async reset(acc: string, jid: string | null): Promise<string> {
        let refused = '';
        // The default also keeps the account's colour, name and "Publish appearance", which are no part of the look: kept.
        const own = jid ? undefined : this.own(acc, null);
        const color = String(own?.color ?? '');
        const label = String(own?.label ?? '');
        const publish = own?.publish === true || own?.publish === 1 || own?.publish === '1' || own?.publish === 'true';
        try {
            await this.#store.api.chatClearStyle(acc, jid ?? undefined);
            if (color || label || publish)
                await this.#store.api.chatSetStyle(acc, { ...(color ? { color } : {}), ...(label ? { label } : {}), ...(publish ? { publish: true } : {}) });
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
