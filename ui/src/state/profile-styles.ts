import { t } from '../i18n/index.js';
import type { ProfilestylePublishArgs } from '../protocol/generated/api.js';
import { roomOf } from '../protocol/model.js';
import { dataUrl } from './avatars.js';
import { Observable, errorText } from './observable.js';
import type { Store } from './store.js';

/**
 * Profile styles (the user, 2026-11-26): what a person shows on their
 * profile beside the avatar and the cover -- a wallpaper and an accent --
 * published over PEP for everyone or for the account's own devices
 * (https://ns.another.im/profile-style/0, libtacky's module `profilestyle`
 * since 1.3.0). Drawn on the person's profile page (contact-info.ts); our
 * own accent is also the default of the account's colour
 * (state/account-color.ts), never the other way.
 *
 * A JID's style is asked once (`get`) the first time it is looked at, and
 * again on every `profilestyle <Update>`. The wallpaper's bytes come by hash
 * (`wallpaper`) and are kept as a data: URL; `show` marks a JID whose
 * wallpaper the host draws, which makes libtacky fetch it.
 */

export type StyleAccess = 'public' | 'private';

export interface ProfileLook {
    /** '#rrggbb', 'auto' or '' (the app's own). */
    accent: string;
    access: StyleAccess | '';
    /** The wallpaper's hash, '' for none. */
    wallpaper: string;
    wallpaperType: string;
    /** What is behind it (profile-style-0 `background`): pattern | plain | image | none, '' when not said. */
    background?: ProfileBackground | '';
}

export type ProfileBackground = 'pattern' | 'plain' | 'image' | 'none';

const BACKGROUNDS: readonly string[] = ['pattern', 'plain', 'image', 'none'];

/** What `publish` takes: only what changes. */
export interface LookChange {
    accent?: string;
    access?: StyleAccess;
    /** A new wallpaper (from `encodeProfileWallpaper`), or null to remove it. */
    wallpaper?: { data: string; type: string; width: number; height: number } | null;
}

/** A `get` answer as a look; null for none. */
export function lookOf(v: unknown): ProfileLook | null {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const w = o.wallpaper && typeof o.wallpaper === 'object' ? (o.wallpaper as Record<string, unknown>) : null;
    const look: ProfileLook = {
        accent: typeof o.accent === 'string' ? o.accent : '',
        access: o.access === 'public' || o.access === 'private' ? o.access : '',
        wallpaper: w && typeof w.hash === 'string' ? w.hash : '',
        wallpaperType: w && typeof w.type === 'string' ? w.type : '',
    };
    // Out of the set, or `image` without a picture: not said. A picture without it is `image` (older publishers).
    const bg = typeof o.background === 'string' && BACKGROUNDS.includes(o.background) ? (o.background as ProfileBackground) : '';
    if (bg && !(bg === 'image' && !look.wallpaper)) look.background = bg;
    if (!look.accent && !look.wallpaper && !look.access && !look.background) return null;
    return look;
}

export class ProfileStyles extends Observable {
    #store: Store;
    /** "acc\njid" -> look (null: none), absent: not asked yet. */
    #looks = new Map<string, ProfileLook | null>();
    #asked = new Set<string>();
    #shown = new Set<string>();
    /** hash -> data URL, '' while on its way. */
    #bytes = new Map<string, string>();
    #busy = false;
    #error = '';

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('profilestyle', 'Update', (args) => {
            const a = args as { acc?: string; jid?: string };
            if (!a.acc || !a.jid) return;
            // A wallpaper not in yet is asked again: this may be it coming in.
            for (const [h, url] of this.#bytes) if (!url) this.#bytes.delete(h);
            void this.#ask(a.acc, roomOf(a.jid)).then(() => this.changed());
        });
    }

    /** The look of `jid` as `acc` sees it; null while none is known. */
    look(acc: string, jid: string): ProfileLook | null {
        if (!acc || !jid) return null;
        const bare = roomOf(jid);
        const k = key(acc, bare);
        if (!this.#asked.has(k)) {
            this.#asked.add(k);
            void this.#ask(acc, bare);
        }
        return this.#looks.get(k) ?? null;
    }

    /** The wallpaper of `jid` as a URL, '' while there is none; marks the JID shown. */
    wallpaper(acc: string, jid: string): string {
        const look = this.look(acc, jid);
        const bare = roomOf(jid);
        const k = key(acc, bare);
        if (!this.#shown.has(k)) {
            this.#shown.add(k);
            try {
                this.#store.api.wire.profilestyle.visible({ acc, jid: bare });
            } catch {
                this.#shown.delete(k);
            }
        }
        if (!look?.wallpaper) return '';
        const url = this.#bytes.get(look.wallpaper);
        if (url === undefined) void this.#fetch(acc, look.wallpaper);
        return url ?? '';
    }

    /** `jid`'s wallpaper is no longer drawn (its chat closed): libtacky stops keeping it fresh. */
    hide(acc: string, jid: string): void {
        if (!acc || !jid) return;
        const bare = roomOf(jid);
        if (!this.#shown.delete(key(acc, bare))) return;
        try {
            this.#store.api.wire.profilestyle.invisible({ acc, jid: bare });
        } catch {
            // No module: nothing was marked.
        }
    }

    get busy(): boolean {
        return this.#busy;
    }

    get error(): string {
        return this.#error;
    }

    /** Changes in the order made: each waits for the one before, so none is lost. */
    #queue: Promise<unknown> = Promise.resolve();

    /** Publish a change to `acc`'s own style; false when refused (the words in `error`). */
    publish(acc: string, change: LookChange): Promise<boolean> {
        const run = this.#queue.then(() => this.#publish(acc, change));
        this.#queue = run.catch(() => undefined);
        return run;
    }

    async #publish(acc: string, change: LookChange): Promise<boolean> {
        const args: ProfilestylePublishArgs = { acc };
        if (change.accent !== undefined) args.accent = change.accent;
        if (change.access !== undefined) args.access = change.access;
        if (change.wallpaper === null) args.wallpaper = '';
        else if (change.wallpaper) {
            args.wallpaper = change.wallpaper.data;
            args.type = change.wallpaper.type;
            args.width = change.wallpaper.width;
            args.height = change.wallpaper.height;
        }
        // Drawn at once; the server's answer confirms or puts it back.
        const k = key(acc, roomOf(acc));
        const before = this.#looks.get(k) ?? null;
        const base: ProfileLook = before ?? { accent: '', access: '', wallpaper: '', wallpaperType: '' };
        this.#set(acc, roomOf(acc), {
            ...base,
            ...(change.accent !== undefined ? { accent: change.accent } : {}),
            ...(change.access !== undefined ? { access: change.access } : {}),
            ...(change.wallpaper === null ? { wallpaper: '', wallpaperType: '' } : {}),
        });
        this.#busy = true;
        this.#error = '';
        this.changed();
        try {
            await this.#store.api.wire.profilestyle.publish(args);
            return true;
        } catch (err) {
            this.#set(acc, roomOf(acc), before);
            this.#error = errorText(err) || t('Not saved');
            return false;
        } finally {
            this.#busy = false;
            await this.#ask(acc, roomOf(acc));
        }
    }

    /** A picture that could not be made into a wallpaper: said, nothing sent. */
    unreadable(why: string): void {
        this.#error = why || t('Could not read that picture');
        this.changed();
    }

    async #ask(acc: string, jid: string): Promise<void> {
        let look: ProfileLook | null = null;
        try {
            look = lookOf(await this.#store.api.wire.profilestyle.get({ acc, jid }));
        } catch {
            // No backend, or one without the module: drawn without.
        }
        this.#set(acc, jid, look);
    }

    #set(acc: string, jid: string, look: ProfileLook | null): void {
        const k = key(acc, jid);
        const had = this.#looks.get(k) ?? null;
        this.#looks.set(k, look);
        if (JSON.stringify(had) === JSON.stringify(look)) return;
        this.changed();
    }

    async #fetch(acc: string, hash: string): Promise<void> {
        if (this.#bytes.has(hash)) return;
        this.#bytes.set(hash, '');
        try {
            const b64 = await this.#store.api.wire.profilestyle.wallpaper({ acc, hash });
            const clean = typeof b64 === 'string' ? b64.replace(/\s+/g, '') : '';
            // None yet (libtacky fetches it): '' stays until the next <Update>.
            if (!clean) return;
            this.#bytes.set(hash, dataUrl(clean));
        } catch {
            return;
        }
        this.changed();
    }
}

function key(acc: string, jid: string): string {
    return `${acc.toLowerCase()}\n${jid.toLowerCase()}`;
}

export function profileStyles(store: Store): ProfileStyles {
    return store.feature('profile-styles', (s) => new ProfileStyles(s));
}
