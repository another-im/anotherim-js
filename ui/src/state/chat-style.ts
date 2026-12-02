import { t } from '../i18n/index.js';
import { fromBase64, toBase64 } from '../protocol/bytes.js';
import type { ChatEntry, ChatStyle, ChatStyleImage } from '../protocol/model.js';
import { ACCENT_PRESETS, accentPick, customAccent, customColour, pictureAccent, type AccentPreset } from './accent.js';
import { errorText, Observable } from './observable.js';
import { profileStyles, type ProfileLook } from './profile-styles.js';
import type { Store } from './store.js';
import { PictureError, fetchStylePicture, tooLarge, uploadStylePicture } from './style-picture.js';
import { syncStore, type SyncValue } from './sync.js';
import { isSecretChatJid } from './secret-chat.js';
import { wallpaperImage, wallpaperKind, type Wallpaper } from './wallpaper.js';
import { PICTURE_PLAIN_MAX, PictureTooLarge, canvasPicture, dropSharedPicture, fitPicture, isSharedPicture, readSharedPicture } from './shared-picture.js';

/** A picture made to fit one shared blob (state/shared-picture.ts), as a data URL. */
export async function encodeStylePicture(file: Blob): Promise<string> {
    const made = await fitPicture(await canvasPicture(file));
    return `data:${made.type};base64,${toBase64(made.bytes)}`;
}

/**
 * A chat's look ("Chat appearance…"), kept in the account's sync store
 * (state/sync.ts, sync-0.md §7.1): `chatstyle/<chat>` for a chat (its
 * style key, `styleJid`), `chatstyle` for the account's default, each a
 * ChatStyle as JSON (chatstyle-0.md's fields), synced sealed to the
 * account's devices. libtacky never reads them: this module writes and
 * draws them. Each chat draws one of three looks:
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
 * views/chat-view.ts); null is the app's own. A picture lives on the
 * server's upload service, encrypted (state/style-picture.ts); until it
 * is read, the pattern stands in. At most MAX_STYLES chats have a style of
 * their own.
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

/** The most chats with a style of their own (chatstyle-0.md §6). */
export const MAX_STYLES = 500;

/** The sync store's key of a chat's style (`jid` its style key), or with `jid` null of the account's default. */
export function styleKey(jid: string | null): string {
    return jid ? `${STYLE_PREFIX}${jid}` : STYLE_DEFAULT;
}

/** The account's default style's key in the sync store (`shared` ns). */
export const STYLE_DEFAULT = 'chatstyle';

/** Each chat's style's key prefix in the sync store. */
export const STYLE_PREFIX = 'chatstyle/';

/** A style as kept: what is unset or empty left out, and nothing of a device (an image's path, its at-rest flag). */
export function keptStyle(style: ChatStyle): ChatStyle | null {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(style)) {
        if (v === undefined || v === null || v === '') continue;
        if (k === 'image') {
            if (!v || typeof v !== 'object') continue;
            const { path: _path, encrypted: _encrypted, ...image } = v as ChatStyleImage;
            out.image = image;
        } else out[k] = v;
    }
    return Object.keys(out).length ? (out as ChatStyle) : null;
}

export class ChatStyles extends Observable {
    #store: Store;
    /** A kept value -> its style, parsed once. */
    #parsed = new WeakMap<SyncValue, ChatStyle | null>();
    /** A picture's url -> its object URL ('' while being read). */
    #pictures = new Map<string, string>();
    /** Pictures never to be fetched: not the account's host, not the hash's bytes. */
    #refused = new Set<string>();
    /** A picture's object URL -> the colour Auto takes from it (null: none). */
    #autos = new Map<string, string | null>();
    #encode: (file: Blob) => Promise<string> = encodeStylePicture;

    constructor(store: Store) {
        super();
        this.#store = store;
        syncStore(store).on(STYLE_DEFAULT, (_acc, key) => {
            if (key === STYLE_DEFAULT || key.startsWith(STYLE_PREFIX)) this.changed();
        });
        syncStore(store).subscribe(() => this.changed());
        // Our own shared picture's bytes came (another device put it up): drawn now.
        store.backend.on('shared', 'Blob', () => this.changed());
    }

    /** Draw every chat again: a layer from outside moved (the workspace in front's, state/workspace-appearance.ts). */
    repaint(): void {
        this.changed();
    }

    /** Tests swap the picture encoder (happy-dom has no canvas). */
    setEncoder(fn: ((file: Blob) => Promise<string>) | null): void {
        this.#encode = fn ?? encodeStylePicture;
    }

    /** Read the account's styles again (the whole sync store's `shared` ns: state/sync.ts). */
    async refresh(acc: string): Promise<void> {
        if (acc) await syncStore(this.#store).load(acc);
    }

    /**
     * The chat's own style, or with `jid` null the account's default;
     * undefined when there is none. A secret chat has none (it has no
     * "Chat appearance…"): an entry of one in the store (libtacky
     * 1.3.0-rc7's move put the old ones there) is not drawn, and deleted.
     */
    own(acc: string, jid: string | null): ChatStyle | undefined {
        if (jid && isSecretChatJid(this.#store.state.chats, acc, jid)) {
            this.#dropSecret(acc, jid);
            return undefined;
        }
        const v = syncStore(this.#store).get(acc, styleKey(jid));
        if (!v) return undefined;
        let style = this.#parsed.get(v);
        if (style === undefined) {
            style = null;
            try {
                const o = JSON.parse(v.value) as unknown;
                if (o && typeof o === 'object' && !Array.isArray(o)) style = o as ChatStyle;
            } catch {
                // Not this app's JSON: no style.
            }
            this.#parsed.set(v, style);
        }
        return style ?? undefined;
    }

    /** Secret chats' entries asked to go this session. */
    #dropping = new Set<string>();

    #dropSecret(acc: string, jid: string): void {
        const sync = syncStore(this.#store);
        const k = `${acc}\n${jid}`;
        if (this.#dropping.has(k) || sync.get(acc, styleKey(jid)) === undefined) return;
        this.#dropping.add(k);
        // Not while a view draws (own is asked then); a refusal: asked again at the next start.
        queueMicrotask(() => sync.put(acc, styleKey(jid), null));
    }

    /** How many chats of `acc` have a style of their own. */
    count(acc: string): number {
        return syncStore(this.#store).entries(acc, STYLE_PREFIX).length;
    }

    /** What a chat draws (the module's comment): its look as the entry, the contact and the workspace say. */
    styleFor(acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'> & { kind?: ChatEntry['kind'] }): ResolvedStyle {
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
     * here). A kept style's picture is fetched and checked as
     * state/style-picture.ts says; the workspace layer's (no `hash`) is a
     * shared picture read and opened (state/shared-picture.ts), or one of the
     * 0.9.0 release candidates' (an `aesgcm://` url, marked `encrypted` once
     * its module fetched it) read from the file store by its url.
     */
    #picture(acc: string, style: ChatStyle): string | null {
        const image = style.image;
        const url = String(image?.url ?? '');
        if (!image || !url || this.#refused.has(url)) return null;
        const layer = !image.hash;
        const shared = layer && isSharedPicture(url);
        if (layer && !shared && image.encrypted !== true) return null;
        const have = this.#pictures.get(url);
        if (have !== undefined) return have || null;
        this.#pictures.set(url, '');
        const read = shared ? readSharedPicture(this.#store.api, url) : layer ? this.#store.api.fileRead(acc, url) : fetchStylePicture(this.#store, acc, image);
        void read.then(
            (bytes) => {
                if (this.#pictures.get(url) !== '') return;
                this.#keep(url, bytes, String(image.type ?? ''));
                this.changed();
            },
            (err: unknown) => {
                // Never from there (another host, other bytes); anything else is asked again at the next change.
                this.#pictures.delete(url);
                if (err instanceof PictureError) this.#refused.add(url);
            },
        );
        return null;
    }

    /** A picture's bytes drawn under its url. */
    #keep(url: string, bytes: Uint8Array, type: string): void {
        const old = this.#pictures.get(url);
        if (old) URL.revokeObjectURL(old);
        this.#pictures.set(url, URL.createObjectURL(new Blob([bytes as BlobPart], { type: type || 'image/jpeg' })));
        this.#trim();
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

    /** The plain bytes of `acc`'s default picture (the account's background), for the public copy. */
    async pictureBytes(acc: string, image: ChatStyleImage): Promise<Uint8Array> {
        return fetchStylePicture(this.#store, acc, image);
    }

    /**
     * A picture `file` (from the sheet, or the account's background) made to
     * fit one shared blob (`encodeStylePicture`) and put in PEP, sealed: the
     * image reference, drawn at once from the bytes here. Throws
     * PictureError for a picture that could not be read, PictureTooLarge for
     * one that does not fit, else the backend's refusal.
     */
    async upload(acc: string, file: Blob): Promise<ChatStyleImage> {
        let bytes: Uint8Array;
        try {
            const url = await this.#encode(file);
            if (!url.startsWith('data:image/')) throw new Error('unreadable');
            bytes = fromBase64(url.slice(url.indexOf(',') + 1));
        } catch (err) {
            if (err instanceof PictureTooLarge) throw err;
            throw new PictureError('unreadable');
        }
        return this.uploadBytes(acc, bytes);
    }

    /** Bytes already made (a picture of a workspace's) put in PEP as `upload` does; made smaller first when they do not fit. */
    async uploadBytes(acc: string, bytes: Uint8Array): Promise<ChatStyleImage> {
        if (bytes.length > PICTURE_PLAIN_MAX) {
            const url = await this.#encode(new Blob([bytes as BlobPart]));
            bytes = fromBase64(url.slice(url.indexOf(',') + 1));
        }
        const image = await uploadStylePicture(this.#store, acc, bytes);
        this.#refused.delete(image.url!);
        this.#keep(image.url!, bytes, String(image.type ?? ''));
        return image;
    }

    /** Write a chat's style (`jid`), or with `jid` null the account's default; null or an empty one drops it. Rejects with the store's refusal. */
    async write(acc: string, jid: string | null, style: ChatStyle | null): Promise<void> {
        const kept = style ? keptStyle(style) : null;
        if (jid && kept && !this.own(acc, jid) && this.count(acc) >= MAX_STYLES) {
            throw new Error(`at most ${MAX_STYLES} chats have a style of their own: clear one first`);
        }
        const was = String(this.own(acc, jid)?.image?.url ?? '');
        await syncStore(this.#store).set(acc, styleKey(jid), kept);
        // The picture replaced or gone: its shared item too, unless another of the account's styles names it.
        if (isSharedPicture(was) && was !== String(kept?.image?.url ?? '') && !this.#names(acc, was)) {
            void dropSharedPicture(this.#store.api, was).catch(() => undefined);
        }
    }

    /** Whether one of `acc`'s styles (a chat's or the default) has the picture `url`. */
    #names(acc: string, url: string): boolean {
        return syncStore(this.#store)
            .entries(acc, STYLE_DEFAULT)
            .some(([k, v]) => (k === STYLE_DEFAULT || k.startsWith(STYLE_PREFIX)) && v.value.includes(url));
    }

    /** Change some fields of the account's default ('' drops one), the rest kept. Rejects with the store's refusal. */
    async setDefault(acc: string, patch: ChatStyle): Promise<void> {
        await this.write(acc, null, { ...(this.own(acc, null) ?? {}), ...patch });
    }

    /**
     * Apply what the sheet picked to a chat (`jid`). A new picture goes to
     * the storage first (`upload`). Resolves to '' when all of it was kept,
     * else one short line: what was refused (a picture over the server's
     * limit: the rest still applies).
     */
    async apply(acc: string, jid: string, pick: StylePick): Promise<string> {
        const had = this.own(acc, jid) ?? {};
        const next: ChatStyle = {
            ...had,
            look: 'own',
            wallpaper: pick.wallpaper,
            // None: the app's own.
            accent: pick.accent === 'theme' ? undefined : pick.accent,
            dim: Math.round(unit(pick.dim) * 100) / 100,
        };
        let refused = '';
        // A picture goes only with the Picture wallpaper.
        if (pick.picture && pick.wallpaper === 'image') {
            try {
                next.image = await this.upload(acc, pick.picture);
            } catch (err) {
                refused = err instanceof PictureError ? t('That picture could not be read.') : refusal(err);
            }
        }
        if (next.wallpaper === 'image' && !next.image) next.wallpaper = 'pattern';
        try {
            await this.write(acc, jid, next);
        } catch (err) {
            refused = refusal(err);
        }
        return refused;
    }

    /**
     * Draw `look` in a chat (`jid`, its style key): Theirs or Default. The
     * chat's own wallpaper, accent, dim and blur go; the entry keeps the
     * look alone (synced as any other). '' or the refusal in words.
     */
    async setLook(acc: string, jid: string, look: Exclude<ChatLook, 'own'>): Promise<string> {
        if (look === 'theirs' && (jid.endsWith('?join') || jid.includes('/'))) return refusal(new Error('a room has no published look'));
        try {
            await this.write(acc, jid, { look });
            return '';
        } catch (err) {
            return refusal(err);
        }
    }

    /** Drop a chat's own style, or with `jid` null the account's default; '' or the refusal in words. */
    async reset(acc: string, jid: string | null): Promise<string> {
        // The default also keeps the account's colour and name, which are no part of the look: kept. "Publish
        // appearance" is a key of its own (`style-publish`), left as it is.
        const own = jid ? undefined : this.own(acc, null);
        try {
            await this.write(acc, jid, own ? { color: own.color, label: own.label } : null);
            return '';
        } catch (err) {
            return refusal(err);
        }
    }
}

/** A refusal in one short line: a picture over the server's limit, else the backend's words. */
export function refusal(err: unknown): string {
    if (tooLarge(err)) return t('The picture is too large for your server; the rest was saved.');
    return t('Not saved: {reason}', { reason: errorText(err) });
}

export function chatStyles(store: Store): ChatStyles {
    return store.feature('chat-style', (s) => new ChatStyles(s));
}
