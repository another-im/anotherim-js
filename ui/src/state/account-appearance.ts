import { t } from '../i18n/index.js';
import type { SharedBlob, SharedItem, SyncStatus } from '../protocol/generated/api.js';
import type { ChatStyle } from '../protocol/model.js';
import { forgetAccentPick, pickedAccentColour, setAccountAccent } from './accent.js';
import { DEFAULT_ACCOUNT_COLOR, accountDefaults, chosenAccountColor, defaultAccountColor, hexColour } from './account-color.js';
import { encodeProfileWallpaper } from './account-settings.js';
import { accountsState } from './accounts.js';
import { chatStyles, refusal } from './chat-style.js';
import { errorText, Observable } from './observable.js';
import { PROFILE_STYLE_KEY } from './profile-styles.js';
import { isBlobHash, itemJson } from './shared-items.js';
import type { Store } from './store.js';
import { PictureError } from './style-picture.js';
import { MovingError, syncStore } from './sync.js';
import { tags } from './tags.js';
import { STYLE_FOLDED, appearanceOf } from './workspace-appearance.js';
import { workspaces } from './workspaces.js';

/**
 * An account's appearance: its accent (one thing
 * with the account's colour, state/account-color.ts) and its background,
 * both kept on the account's default chat style (the sync store's
 * `chatstyle`: `color`, `wallpaper`, `image`; state/chat-style.ts), so
 * always synced sealed to the account's own devices and nowhere else.
 *
 * "Publish appearance" (off by default) is a key of its own in the sync
 * store (`style-publish`: {"on": bool}), with its own stamp, so the newest
 * explicit flip wins and no style edit of another device moves it. On, it
 * makes a public copy for contacts: the shared item `profile-style`
 * (audience `open`; state/profile-styles.ts reads it) with the accent, the
 * background's kind and, for a picture, the picture as a JPEG blob of at
 * most 72 KiB (`shared put_blob`, then `publish -blobs`). This module is
 * the only place that publishes one. While the switch is on, every change
 * of the accent or the background made on this device publishes again; off
 * withdraws the copy (`shared retract`). Another device's flip arrives as a
 * synced flag and publishes nothing here: the device that flipped it did.
 *
 * What is public must match the switch. A publish or withdraw that did not
 * go through is owed (`OWED` + the account, a local setting, so a restart
 * keeps it): marked before the change is written, cleared when the server
 * took it, sent again at every connect while the card says "Not saved".
 * Any device that finds the flag off while our public copy is still there
 * (read some seconds after a connect, or told by its <Update>) withdraws
 * it, so no device left offline keeps it up. The changes of one account
 * run one after another, each from what the one before left.
 *
 * The UI's tint is the accent of the account in focus -- the open chat's
 * account, else the one in front (the drawer's pick), the one account the
 * shown list holds, the first enabled -- through `setAccountAccent`, under
 * a workspace's own accent (state/workspace-appearance.ts) and never kept
 * as the device's pick.
 *
 * Once per installation (`MOVED`) the older pieces move here: the
 * device's accent pick into every account without a colour, and a default
 * entry's old `accent` into its `color`. Run only once libtacky's own move
 * into the sync store is done for the account (`sync status` `migrated`),
 * so a colour it moved is never written over. Nothing is published.
 */

export type Background = 'pattern' | 'plain' | 'image' | 'none';

export const BACKGROUNDS: readonly Background[] = ['pattern', 'plain', 'image', 'none'];

/** The installation's setting saying the old accent pick and profile styles were moved (`migrate`). */
export const MOVED = 'account_appearance_moved';

/** The local setting (+ the account) naming what the public copy is owed: `publish`, `withdraw`, or '' for nothing. */
export const OWED = 'account_appearance_owed:';

type Owed = '' | 'publish' | 'withdraw';

/** How long after a connect (or an <Update> of ours) the flag is read before a copy it does not allow is withdrawn: the synced list's read is in by then. */
const SETTLE_MS = 10_000;
/** The installation's setting saying a look the 0.9 betas folded into the Default workspace was given back to the accounts (`#unfold`). */
export const UNFOLDED = 'account_appearance_unfolded';

/** The sync store's key of "Publish appearance". */
export const PUBLISH_KEY = 'style-publish';

/** A synced flag as an older writer may give it. */
function truthy(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}

/** The background a default entry holds: pattern when it says none of its own. */
export function backgroundOf(style: ChatStyle | null | undefined): Background {
    const w = String(style?.wallpaper ?? '');
    return (BACKGROUNDS as readonly string[]).includes(w) ? (w as Background) : 'pattern';
}

type ProfileWall = { data: string; type: string; width: number; height: number };

export class AccountAppearance extends Observable {
    #store: Store;
    /** The one account the chat list shows, '' when it shows several or none (views/chat-list.ts). */
    #listSole = '';
    #error = '';
    /** Changes running or waiting, over all accounts. */
    #running = 0;
    /** Per account, the end of the last change queued: the next starts after it. */
    #queues = new Map<string, Promise<unknown>>();
    /** Per account, the check of the public copy against the flag waiting to run. */
    #checks = new Map<string, ReturnType<typeof setTimeout>>();
    /** Per account, the flag as last seen, to tell a flip to off. */
    #flags = new Map<string, boolean>();
    #settleMs = SETTLE_MS;
    #encodeProfile: (file: Blob) => Promise<ProfileWall> = encodeProfileWallpaper;

    constructor(store: Store) {
        super();
        this.#store = store;
        const tint = () => this.#tint();
        store.subscribe(tint);
        chatStyles(store).subscribe(() => {
            this.#tint();
            this.#flagsMoved();
            this.changed();
        });
        accountsState(store).subscribe(tint);
        accountDefaults(store).subscribe(tint);
        store.settings.subscribe((key) => {
            if (key.startsWith(OWED)) this.changed();
        });
        store.backend.on('shared', 'Update', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const jid = typeof args.jid === 'string' ? args.jid.toLowerCase() : '';
            if (acc && args.key === PROFILE_STYLE_KEY && jid === acc.toLowerCase() && !args.deleted) void this.#ownUpdate(acc);
        });
        store.onConnected((acc) => {
            void this.migrate().then(() => this.#reconcile(acc, false));
            this.#check(acc);
        });
        workspaces(store).subscribe(() => {
            if (!this.#unfolded && this.#moved) void this.migrate();
        });
        this.#tint();
    }

    /** Tests swap the encoders (happy-dom has no canvas); the background's own is chat-style's (`setEncoder`). */
    setEncoders(o: { wallpaper?: ((file: Blob) => Promise<string>) | null; profile?: ((file: Blob) => Promise<ProfileWall>) | null }): void {
        if (o.wallpaper !== undefined) chatStyles(this.#store).setEncoder(o.wallpaper);
        if (o.profile !== undefined) this.#encodeProfile = o.profile ?? encodeProfileWallpaper;
    }

    /** Tests shorten the wait before the public copy is checked against the flag. */
    setSettle(ms: number | null): void {
        this.#settleMs = ms ?? SETTLE_MS;
    }

    get error(): string {
        return this.#error;
    }

    get busy(): boolean {
        return this.#running > 0;
    }

    // --- focus and tint -----------------------------------------------------

    /** The chat list's one account (or '' for several): with no chat open, the tint is its. */
    setListAccount(acc: string): void {
        if (acc === this.#listSole) return;
        this.#listSole = acc;
        this.#tint();
    }

    /** The account in focus: the open chat's, else the one the list shows alone, the one in front, the first enabled. */
    focus(): string {
        const { openChat, activeAccount, accounts } = this.#store.state;
        if (openChat && activeAccount) return activeAccount;
        const listed = accountsState(this.#store).listed(accounts);
        if (this.#listSole && listed.includes(this.#listSole)) return this.#listSole;
        if (activeAccount) return activeAccount;
        return listed.find((a) => accountsState(this.#store).enabled(a)) ?? listed[0] ?? '';
    }

    #tint(): void {
        const acc = this.focus();
        // No colour chosen: the account's default here (blue: the theme's own), nothing written.
        const fallback = acc ? defaultAccountColor(this.#store, acc) : DEFAULT_ACCOUNT_COLOR;
        setAccountAccent(acc ? chosenAccountColor(this.#store, acc) || (fallback === DEFAULT_ACCOUNT_COLOR ? null : fallback) : null);
    }

    // --- what an account has ------------------------------------------------

    #own(acc: string): ChatStyle | undefined {
        return chatStyles(this.#store).own(acc, null);
    }

    background(acc: string): Background {
        return backgroundOf(this.#own(acc));
    }

    /** Whether "Publish appearance" is on for `acc` (synced; off when unset). */
    published(acc: string): boolean {
        return truthy(syncStore(this.#store).json<{ on?: unknown }>(acc, PUBLISH_KEY)?.on);
    }

    /** Whether a publish or withdraw of `acc`'s public copy did not go through and is owed (read with `readOwed`). */
    owed(acc: string): boolean {
        return this.#store.settings.get(OWED + acc) !== '';
    }

    /** Read what `acc`'s public copy is owed (a view asks before it draws `owed`). */
    async readOwed(acc: string): Promise<boolean> {
        return (await this.#owedOf(acc)) !== '';
    }

    async #owedOf(acc: string): Promise<Owed> {
        const v = await this.#store.settings.read(OWED + acc).catch(() => '');
        return v === 'publish' || v === 'withdraw' ? v : '';
    }

    #owe(acc: string, what: Owed): void {
        if (this.#store.settings.get(OWED + acc) === what && this.#store.settings.has(OWED + acc)) return;
        try {
            this.#store.settings.set(OWED + acc, what);
        } catch {
            // A backend gone: nothing to send it with either.
        }
    }

    // --- changes made here --------------------------------------------------

    /** `fn` after every change of `acc` queued before it. */
    #serial<T>(acc: string, fn: () => Promise<T>): Promise<T> {
        this.#running++;
        const run = (this.#queues.get(acc) ?? Promise.resolve()).then(fn).finally(() => {
            this.#running--;
            this.changed();
        });
        const end = run.catch(() => undefined);
        this.#queues.set(acc, end);
        void end.then(() => {
            if (this.#queues.get(acc) === end) this.#queues.delete(acc);
        });
        return run;
    }

    #run(acc: string, fn: () => Promise<string>): Promise<string> {
        this.#error = '';
        const out = this.#serial(acc, async () => {
            let why = '';
            try {
                // Each of these writes the account's default style or its switch, moved keys: none before the move is done.
                const sync = syncStore(this.#store);
                if (!sync.migrated(acc)) await sync.load(acc).catch(() => undefined);
                if (!sync.migrated(acc)) throw new MovingError();
                why = await fn();
            } catch (err) {
                why = refusal(err);
            }
            this.#error = why;
            return why;
        });
        this.changed();
        return out;
    }

    /** Choose `acc`'s accent, '' for blue (the default); republished while the switch is on. '' or the refusal in words. */
    setAccent(acc: string, hex: string): Promise<string> {
        return this.#run(acc, async () => {
            if (this.published(acc)) this.#owe(acc, 'publish');
            const color = hex ? (hexColour(hex) ?? '') : '';
            await chatStyles(this.#store).setDefault(acc, { color });
            if (this.published(acc)) return this.#publish(acc, { wallpaper: false });
            return '';
        });
    }

    /** Set `acc`'s background; a picture (`file`) for `image`. Republished while the switch is on. */
    setBackground(acc: string, kind: Background, file?: Blob): Promise<string> {
        return this.#run(acc, async () => {
            const styles = chatStyles(this.#store);
            const patch: ChatStyle = { wallpaper: kind };
            let picture: ProfileWall | null = null;
            if (kind === 'image') {
                if (!file) {
                    if (!this.#own(acc)?.image) return t('That picture could not be read.');
                } else {
                    try {
                        patch.image = await styles.upload(acc, file);
                    } catch (err) {
                        return err instanceof PictureError ? t('That picture could not be read.') : refusal(err);
                    }
                    if (this.published(acc)) picture = await this.#encodeProfile(file).catch(() => null);
                }
            }
            if (this.published(acc)) this.#owe(acc, 'publish');
            const own = { ...(this.#own(acc) ?? {}), ...patch };
            // None has no picture behind it: the one kept goes.
            if (kind === 'none') delete own.image;
            await styles.write(acc, null, own);
            if (!this.published(acc)) return '';
            return this.#publish(acc, { wallpaper: true, picture });
        });
    }

    /** Turn "Publish appearance" on (publishes now) or off (withdraws the public copy). */
    setPublished(acc: string, on: boolean): Promise<string> {
        return this.#run(acc, async () => {
            // Owed before the flag is written: cut off between the two, the next connect still sends it.
            this.#owe(acc, on ? 'publish' : 'withdraw');
            await syncStore(this.#store).set(acc, PUBLISH_KEY, { on });
            this.#flags.set(acc, on);
            if (!on) return this.#withdraw(acc);
            return this.#publish(acc, { wallpaper: true });
        });
    }

    /** The public copy taken down; owed until the server took it. */
    async #withdraw(acc: string): Promise<string> {
        this.#owe(acc, 'withdraw');
        try {
            await this.#store.api.wire.shared.retract({ acc, key: PROFILE_STYLE_KEY });
        } catch (err) {
            return t('Not saved: {reason}', { reason: errorText(err) });
        }
        this.#owe(acc, '');
        return '';
    }

    /**
     * What is owed sent again (at a connect), and with `look` also our own
     * public copy read: there with the flag off, it is withdrawn. Nothing
     * is published that this device was not asked to publish.
     */
    #reconcile(acc: string, look: boolean): Promise<void> {
        return this.#serial(acc, async () => {
            if (this.#store.state.connState[acc] !== 'connected') return;
            const owed = await this.#owedOf(acc);
            if (!owed && !look) return;
            await syncStore(this.#store).load(acc);
            if (this.published(acc)) {
                if (owed === 'publish') await this.#publish(acc, { wallpaper: true });
                // Turned on again since (another device): the copy is that device's to send.
                else if (owed === 'withdraw') this.#owe(acc, '');
                else if (look && this.#moved) await this.#repair(acc);
                return;
            }
            if (owed) {
                await this.#withdraw(acc);
                return;
            }
            // Before the move the flag does not say yet what was public.
            if (!this.#moved) return;
            const api = this.#store.api.wire.shared;
            try {
                await api.refresh({ acc, jid: acc });
                if (!this.#copyHeld(await api.get<SharedItem>({ acc, jid: acc, key: PROFILE_STYLE_KEY }))) return;
            } catch {
                return;
            }
            await this.#withdraw(acc);
        });
    }

    /**
     * Our copy up but without the picture our background is (libtacky's
     * move into the shared items drops a picture past the blob cap, 72 KiB,
     * where 128 were taken before): published again with the default
     * entry's picture, made to fit.
     */
    async #repair(acc: string): Promise<void> {
        if (this.background(acc) !== 'image' || !this.#own(acc)?.image) return;
        let item: SharedItem | null = null;
        try {
            item = await this.#store.api.wire.shared.get<SharedItem>({ acc, jid: acc, key: PROFILE_STYLE_KEY });
        } catch {
            return;
        }
        const o = this.#copyHeld(item) ? itemJson(item) : null;
        if (!o || (isBlobHash(o.wallpaper) && (item?.blobs ?? []).some((b) => b.hash === o.wallpaper))) return;
        await this.#publish(acc, { wallpaper: true });
    }

    /** Whether our own `profile-style` item is there. */
    #copyHeld(item: SharedItem | null | undefined): boolean {
        return !!item && item.exists !== false;
    }

    /** The copy checked against the flag once the synced list is in; a later ask waits with it. */
    #check(acc: string): void {
        clearTimeout(this.#checks.get(acc));
        this.#checks.set(
            acc,
            setTimeout(() => {
                this.#checks.delete(acc);
                void this.#reconcile(acc, true);
            }, this.#settleMs),
        );
    }

    /** Our own copy changed: one there while the flag is off is checked. */
    async #ownUpdate(acc: string): Promise<void> {
        if (!this.#moved || this.published(acc) || this.#checks.has(acc)) return;
        if (this.#store.state.connState[acc] !== 'connected') return;
        try {
            if (!this.#copyHeld(await this.#store.api.wire.shared.get<SharedItem>({ acc, jid: acc, key: PROFILE_STYLE_KEY }))) return;
        } catch {
            return;
        }
        this.#check(acc);
    }

    /** A flag that went off here (another device's flip): the copy is checked too. */
    #flagsMoved(): void {
        for (const acc of this.#store.state.accounts) {
            const on = this.published(acc);
            const was = this.#flags.get(acc);
            this.#flags.set(acc, on);
            if (was === true && !on && this.#store.state.connState[acc] === 'connected') this.#check(acc);
        }
    }

    /**
     * The public copy of `acc`'s appearance. `wallpaper` false keeps the
     * picture the copy has (only the accent changed); true sends the
     * background, with the picture `picture` when given, else read back from
     * the default entry's.
     */
    async #publish(acc: string, o: { wallpaper: boolean; picture?: ProfileWall | null }): Promise<string> {
        const shared = this.#store.api.wire.shared;
        const kind = this.background(acc);
        const value: { accent: string; background?: Background; wallpaper?: string } = {
            // The colour chosen; this device's default is never published (blue for none).
            accent: chosenAccountColor(this.#store, acc) || DEFAULT_ACCOUNT_COLOR,
            background: kind,
        };
        let why = '';
        this.#owe(acc, 'publish');
        try {
            // The picture already out, by its hash; a copy without one (libtacky's move drops a picture past
            // the blob cap) gets the default entry's, made to fit.
            const had = kind === 'image' && !o.wallpaper ? itemJson(await shared.get<SharedItem>({ acc, jid: acc, key: PROFILE_STYLE_KEY }).catch(() => null)) : null;
            if (had && isBlobHash(had.wallpaper)) value.wallpaper = had.wallpaper;
            else if (kind === 'image') {
                const pic = o.picture ?? (await this.#readPicture(acc));
                if (pic) {
                    const blob = await shared.put_blob<SharedBlob>({ acc, audience: 'open', data: pic.data, type: pic.type });
                    if (isBlobHash(blob?.hash)) value.wallpaper = blob.hash;
                }
                if (!value.wallpaper) {
                    // The picture is not here to send: the rest goes, the picture said (when it was the change).
                    delete value.background;
                    if (o.wallpaper) why = t('That picture could not be read.');
                }
            }
            await shared.publish({ acc, key: PROFILE_STYLE_KEY, audience: 'open', value: JSON.stringify(value), ...(value.wallpaper ? { blobs: [value.wallpaper] } : {}) });
        } catch (err) {
            return t('Not saved: {reason}', { reason: errorText(err) });
        }
        this.#owe(acc, '');
        return why;
    }

    /** The default entry's picture, as the public copy's JPEG; null when it cannot be read. */
    async #readPicture(acc: string): Promise<ProfileWall | null> {
        const image = this.#own(acc)?.image;
        if (!image) return null;
        try {
            const bytes = await chatStyles(this.#store).pictureBytes(acc, image);
            return await this.#encodeProfile(new Blob([bytes as BlobPart], { type: String(image.type ?? '') || 'image/jpeg' }));
        } catch {
            return null;
        }
    }

    // --- the move, once per installation ------------------------------------

    #moving: Promise<void> | null = null;
    #moved = false;

    /** Run the move unless it ran; waits until every enabled account's styles and own profile style answered. */
    migrate(): Promise<void> {
        this.#moving ??= this.#migrate()
            .then(() => this.#unfold())
            .finally(() => (this.#moving = null));
        return this.#moving;
    }

    async #migrate(): Promise<void> {
        const store = this.#store;
        if (this.#moved) return;
        if ((await store.settings.read(MOVED).catch(() => '')) === '1') {
            this.#moved = true;
            return;
        }
        const enabled = await this.#settled();
        if (!enabled?.length) return;
        const picked = hexColour(pickedAccentColour());
        const styles = chatStyles(store);
        for (const acc of enabled) {
            const own = styles.own(acc, null);
            const patch: ChatStyle = {};
            // A default entry's old accent, else the device's pick, the first there is.
            if (!hexColour(own?.color)) {
                const color = hexColour(own?.accent) ?? picked;
                if (color) patch.color = color;
            }
            // The old accent goes once moved: the default's look is its background alone.
            if (own?.accent !== undefined && own.accent !== '') patch.accent = '';
            try {
                if (Object.keys(patch).length) await styles.setDefault(acc, patch);
            } catch {
                return;
            }
        }
        forgetAccentPick();
        this.#moved = true;
        try {
            store.settings.set(MOVED, '1');
        } catch {
            // A backend gone meanwhile: done for this page's life, asked again at the next start.
        }
    }

    /**
     * The enabled accounts, once each one's sync store was read and
     * libtacky's move into it is done (`sync status` `migrated`); null while
     * any is not (asked again at the next connect).
     */
    async #settled(): Promise<string[] | null> {
        const store = this.#store;
        let enabled: string[];
        try {
            const on = new Set(await store.api.accountListEnabled());
            enabled = store.state.accounts.filter((a) => on.has(a));
        } catch {
            return null;
        }
        const sync = syncStore(store);
        for (const acc of enabled) {
            try {
                const st = await store.api.wire.sync.status<SyncStatus>({ acc });
                if (!st?.migrated) return null;
            } catch {
                return null;
            }
            await sync.load(acc);
            if (!sync.loaded(acc)) return null;
        }
        return enabled;
    }

    #unfolded = false;

    /**
     * Once per installation: the 0.9 betas' fold (STYLE_FOLDED) moved the
     * accounts' background into the Default workspace and cleared it from
     * the accounts. With Use workspaces off that look is drawn nowhere, so
     * Default's wallpaper (and its accent, for an account with no colour)
     * goes back onto each enabled account's default entry that has none.
     * Only empty fields are filled; whatever is not answered yet is asked
     * again at the next connect.
     */
    async #unfold(): Promise<void> {
        const store = this.#store;
        if (this.#unfolded || !this.#moved) return;
        const ws = workspaces(store);
        if (!ws.loaded || !tags(store).enabledCurrent) return;
        const [done, folded] = await Promise.all([store.settings.read(UNFOLDED).catch(() => null), store.settings.read(STYLE_FOLDED).catch(() => null)]);
        if (done === null || folded === null) return;
        if (done === '1') {
            this.#unfolded = true;
            return;
        }
        const target = ws.list.find((w) => w.isDefault) ?? ws.list[0];
        const look = target ? appearanceOf(target.filter as Record<string, unknown>) : null;
        if (folded === '1' && !ws.enabled && look && (look.wallpaper || look.accent)) {
            const enabled = await this.#settled();
            if (!enabled) return;
            const styles = chatStyles(store);
            for (const acc of enabled) {
                const own = styles.own(acc, null);
                const patch: ChatStyle = {};
                if (look.accent && !hexColour(own?.color)) patch.color = look.accent;
                if (look.wallpaper && !own?.wallpaper) {
                    if (look.wallpaper !== 'image') patch.wallpaper = look.wallpaper;
                    else {
                        try {
                            await store.api.fileDownload(acc, look.picture);
                            const bytes = await store.api.fileRead(acc, look.picture);
                            if (!bytes.length) throw new Error('unreadable');
                            patch.image = await styles.uploadBytes(acc, bytes);
                        } catch {
                            return;
                        }
                        patch.wallpaper = 'image';
                    }
                }
                try {
                    if (Object.keys(patch).length) await styles.setDefault(acc, patch);
                } catch {
                    return;
                }
            }
        }
        this.#unfolded = true;
        try {
            store.settings.set(UNFOLDED, '1');
        } catch {
            // Asked again at the next start.
        }
    }
}

export function accountAppearance(store: Store): AccountAppearance {
    return store.feature('account-appearance', (s) => new AccountAppearance(s));
}
