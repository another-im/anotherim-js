import type { ChatStyle } from '../protocol/model.js';
import { setAccentOverride } from './accent.js';
import { chatStyles, drawsChat, setWorkspaceLayer } from './chat-style.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';
import { setThemeOverride } from './theme.js';
import { tags } from './tags.js';
import { workspaces, type Workspace } from './workspaces.js';

/**
 * A workspace's appearance (the user, 2026-11-26): one bundle per
 * workspace -- its wallpaper, light or dark, accent, and the shape of every
 * avatar it shows -- kept in the workspace's record (libtacky 1.3.0's
 * workspace keys `theme`, `accent`, `shape`, `wallpaper`, tags-0.md §3d)
 * and synced with it. While a workspace is in front its appearance is in
 * force over the app's: chat > workspace > app (state/chat-style.ts has the
 * wallpaper's place); an account's colour is in no part of it.
 *
 * The avatars' shape goes on <html> as two custom properties the avatars
 * read (views/avatar.ts): `--avatar-radius` for people and
 * `--avatar-radius-room` for rooms. Without a workspace's own the default
 * is people round and rooms a rounded square.
 *
 * A picture wallpaper is the picture's aesgcm:// URL on the personal
 * storage, uploaded encrypted (`file upload -encrypt 1 -personal 1`); each
 * device fetches it once (`file download`) and chat-style.ts reads it from
 * the file store as a chat style's picture.
 */

export type WsTheme = 'auto' | 'light' | 'dark';
export type WsShape = 'round' | 'rounded' | 'square';
export type WsWallpaper = 'pattern' | 'plain' | 'none' | 'image';

export interface WsAppearance {
    theme: WsTheme | '';
    accent: string;
    shape: WsShape | '';
    wallpaper: WsWallpaper | '';
    /** With `image`: the picture's aesgcm:// URL. */
    picture: string;
}

export const NO_APPEARANCE: WsAppearance = { theme: '', accent: '', shape: '', wallpaper: '', picture: '' };

/** The radius each shape draws an avatar with. */
export const SHAPE_RADIUS: Record<WsShape, string> = { round: '50%', rounded: '28%', square: '10%' };

/** A workspace record's filter as its appearance. */
export function appearanceOf(filter: Record<string, unknown> | undefined | null): WsAppearance {
    const f = filter ?? {};
    const theme = ['auto', 'light', 'dark'].includes(String(f.theme)) ? (f.theme as WsTheme) : '';
    const accent = /^#[0-9a-f]{6}$/.test(String(f.accent ?? '')) ? String(f.accent) : '';
    const shape = ['round', 'rounded', 'square'].includes(String(f.shape)) ? (f.shape as WsShape) : '';
    const w = String(f.wallpaper ?? '').trim();
    let wallpaper: WsAppearance['wallpaper'] = '';
    let picture = '';
    if (w === 'pattern' || w === 'plain' || w === 'none') wallpaper = w;
    else if (/^image aesgcm:\/\/\S+$/.test(w)) {
        wallpaper = 'image';
        picture = w.slice(6);
    }
    return { theme, accent, shape, wallpaper, picture };
}

/** An appearance as the record's keys ('' left out). */
export function appearanceKeys(a: WsAppearance): Record<string, string> {
    const out: Record<string, string> = {};
    if (a.theme) out.theme = a.theme;
    if (a.accent) out.accent = a.accent;
    if (a.shape) out.shape = a.shape;
    if (a.wallpaper === 'image' && a.picture) out.wallpaper = `image ${a.picture}`;
    else if (a.wallpaper && a.wallpaper !== 'image') out.wallpaper = a.wallpaper;
    return out;
}

/**
 * An account's "all chats" look of the 0.9 betas (its default chat style)
 * as a workspace's appearance: the wallpaper (a picture by its aesgcm://
 * URL) and a colour accent. Dim, blur and an Auto accent have no place in a
 * workspace and are left behind.
 */
export function appearanceFromStyle(style: ChatStyle | null | undefined): Partial<WsAppearance> {
    if (!style || !drawsChat(style)) return {};
    const out: Partial<WsAppearance> = {};
    const w = String(style.wallpaper ?? '');
    const url = String(style.image?.url ?? '');
    if (w === 'pattern' || w === 'plain' || w === 'none') out.wallpaper = w;
    else if (w === 'image' && url.startsWith('aesgcm://')) {
        out.wallpaper = 'image';
        out.picture = url;
    }
    const a = String(style.accent ?? '').trim().toLowerCase();
    const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(a);
    if (short) out.accent = `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
    else if (/^#[0-9a-f]{6}$/.test(a)) out.accent = a;
    return out;
}

/** The installation's setting saying the accounts' looks were moved into a workspace (`fold`). */
export const STYLE_FOLDED = 'ws_style_folded';

/** The record keys an appearance owns. */
export const APPEARANCE_KEYS = ['theme', 'accent', 'shape', 'wallpaper'] as const;

export class WorkspaceAppearance extends Observable {
    #store: Store;
    #shown = '';
    /** Picture URL -> 'fetching' | 'in' | 'failed'. */
    #pictures = new Map<string, string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        setWorkspaceLayer((acc) => this.#layer(acc));
        workspaces(store).subscribe(() => {
            this.#apply();
            void this.fold();
        });
        store.onConnected(() => void this.fold());
        this.#apply();
    }

    #folding: Promise<void> | null = null;

    /**
     * Once per installation (the user, 2026-11-26): the 0.9 betas' per-account
     * "Use for all chats" look moves into the Default workspace's appearance
     * (else the first workspace's), and the accounts keep only their colour.
     * The first enabled account with a look wins; a key the workspace
     * already has is kept. Waits until the list is read and every enabled
     * account's styles answered; then the accounts' looks are dropped, so
     * another device finds nothing left to move.
     */
    fold(): Promise<void> {
        this.#folding ??= this.#fold().finally(() => (this.#folding = null));
        return this.#folding;
    }

    #folded = false;

    async #fold(): Promise<void> {
        const store = this.#store;
        const ws = workspaces(store);
        if (this.#folded || !ws.loaded || !chatStyles(store).supported) return;
        if ((await store.settings.read(STYLE_FOLDED).catch(() => '')) === '1') {
            this.#folded = true;
            return;
        }
        const target = ws.list.find((w) => w.isDefault) ?? ws.list[0];
        if (!target) return;
        const api = store.api;
        let enabled: string[];
        try {
            const on = new Set(await api.accountListEnabled());
            enabled = store.state.accounts.filter((a) => on.has(a));
        } catch {
            return;
        }
        const looks: Array<[string, ChatStyle]> = [];
        for (const acc of enabled) {
            let list;
            try {
                list = await api.chatStyles(acc);
            } catch {
                return; // Not answered yet: asked again at the next connect.
            }
            const own = list.find((e) => !e.jid);
            if (own && drawsChat(own)) looks.push([acc, own]);
        }
        if (looks.length) {
            const from = appearanceFromStyle(looks[0]![1]);
            const has = this.of(target);
            const keys: Record<string, string> = {};
            if (!has.wallpaper && from.wallpaper) Object.assign(keys, appearanceKeys({ ...NO_APPEARANCE, wallpaper: from.wallpaper, picture: from.picture ?? '' }));
            if (!has.accent && from.accent) keys.accent = from.accent;
            if (Object.keys(keys).length) {
                try {
                    await tags(store).save({ id: target.id, name: target.tagName, filter: { ...target.filter, ...keys } });
                } catch {
                    return;
                }
            }
            // The look goes, the account's colour and name stay (as they were read here, not as cached).
            for (const [acc, own] of looks) {
                const color = String(own.color ?? '');
                const label = String(own.label ?? '');
                try {
                    await api.chatClearStyle(acc);
                    if (color || label) await api.chatSetStyle(acc, { ...(color ? { color } : {}), ...(label ? { label } : {}) });
                } catch {
                    // Kept for now: it is drawn nowhere, and another device may drop it.
                }
                await chatStyles(store).refresh(acc);
            }
        }
        this.#folded = true;
        store.settings.set(STYLE_FOLDED, '1');
    }

    /** The workspace in front's appearance; none without one. */
    get current(): WsAppearance {
        const w = workspaces(this.#store).current;
        return w ? appearanceOf(w.filter as Record<string, unknown>) : NO_APPEARANCE;
    }

    /** `w`'s appearance. */
    of(w: Workspace | null | undefined): WsAppearance {
        return w ? appearanceOf(w.filter as Record<string, unknown>) : NO_APPEARANCE;
    }

    #apply(): void {
        const a = this.current;
        const key = JSON.stringify(a);
        if (key === this.#shown) return;
        this.#shown = key;
        setThemeOverride(a.theme === 'auto' ? 'system' : a.theme === 'light' ? 'day' : a.theme === 'dark' ? 'night' : null);
        setAccentOverride(a.accent || null);
        const root = document.documentElement.style;
        if (a.shape) {
            root.setProperty('--avatar-radius', SHAPE_RADIUS[a.shape]);
            root.setProperty('--avatar-radius-room', SHAPE_RADIUS[a.shape]);
        } else {
            root.removeProperty('--avatar-radius');
            root.removeProperty('--avatar-radius-room');
        }
        chatStyles(this.#store).repaint();
        this.changed();
    }

    /** The layer for a chat of `acc` drawing Default: the workspace in front's wallpaper and accent; null when it sets neither. */
    #layer(acc: string): ChatStyle | null {
        const a = this.current;
        const accent = a.accent ? { accent: a.accent } : {};
        if (!a.wallpaper) return a.accent ? accent : null;
        if (a.wallpaper !== 'image') return { wallpaper: a.wallpaper, ...accent };
        this.#fetch(acc, a.picture);
        const done = this.#pictures.get(a.picture) === 'in';
        // Until the picture is in the file store the pattern stands in.
        return done ? { wallpaper: 'image', image: { url: a.picture, path: '', encrypted: true, type: 'image/jpeg' }, ...accent } : { wallpaper: 'pattern', ...accent };
    }

    #fetch(acc: string, url: string): void {
        if (!acc || this.#pictures.has(url)) return;
        this.#pictures.set(url, 'fetching');
        void this.#store.api.fileDownload(acc, url).then(
            () => {
                this.#pictures.set(url, 'in');
                chatStyles(this.#store).repaint();
            },
            () => this.#pictures.set(url, 'failed'),
        );
    }

    /** Upload `jpeg` (bytes a host made, from `encodeWallpaper`) as a workspace picture; its aesgcm:// URL. */
    async upload(acc: string, path: string): Promise<string> {
        const id = `ws-wallpaper-${Date.now().toString(36)}`;
        const url = await this.#store.api.wire.file.upload<string>({ acc, id, path, encrypt: true, personal: true });
        if (!url || !url.startsWith('aesgcm://')) throw new Error('no personal storage');
        return url;
    }
}

export function workspaceAppearance(store: Store): WorkspaceAppearance {
    return store.feature('workspace-appearance', (s) => new WorkspaceAppearance(s));
}
