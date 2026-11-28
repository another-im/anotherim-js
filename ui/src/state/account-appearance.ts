import { t } from '../i18n/index.js';
import { fromBase64 } from '../protocol/bytes.js';
import type { ChatStyleArgs } from '../protocol/api.js';
import type { ChatStyle } from '../protocol/model.js';
import { forgetAccentPick, pickedAccentColour, setAccountAccent } from './accent.js';
import { DEFAULT_ACCOUNT_COLOR, accountDefaults, chosenAccountColor, defaultAccountColor, hexColour } from './account-color.js';
import { encodeProfileWallpaper } from './account-settings.js';
import { accountsState } from './accounts.js';
import { chatStyles, refusal } from './chat-style.js';
import { errorText, Observable } from './observable.js';
import type { Store } from './store.js';
import { tags } from './tags.js';
import { encodeWallpaper } from './wallpaper.js';
import { STYLE_FOLDED, appearanceOf } from './workspace-appearance.js';
import { workspaces } from './workspaces.js';

/**
 * An account's appearance: its accent (one thing
 * with the account's colour, state/account-color.ts) and its background,
 * both kept on the account's default chat style (`chats set_style` with no
 * JID: `-color`, `-wallpaper`, `-image`; chatstyle-0.md), so always synced
 * sealed to the account's own devices and nowhere else.
 *
 * "Publish appearance" (`-publish 1`, off by default; shown on the same
 * entry, but synced by libtacky as an item of its own with its own stamp,
 * https://ns.another.im/style-publish/0, so the newest explicit flip wins
 * and no style edit of another device moves it) makes a public copy for
 * contacts: `profilestyle publish -access public`
 * with the accent, the background's kind and, for a picture, the picture
 * as a JPEG of at most 128 KiB (profile-style-0.md). This module is the
 * only place that publishes one (profile-style-single-call.test.ts holds
 * it to that). While the switch is on, every change of the accent or the
 * background made on this device publishes again; off withdraws the copy
 * (`profilestyle withdraw`). Another device's flip arrives as a synced flag
 * and publishes nothing here: the device that flipped it did.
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
 * Once per installation (`MOVED`) the 0.9 betas' pieces move here: the
 * device's accent pick into every account without a colour, a default
 * entry's old `accent` into its `color`, and our own profile style --
 * public: the switch on; private: withdrawn. Nothing is published that was
 * not public before.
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

/** A synced flag as libtacky may give it. */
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
    #encodeWallpaper: (file: Blob) => Promise<string> = encodeWallpaper;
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
        store.backend.on('profilestyle', 'Update', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const jid = typeof args.jid === 'string' ? args.jid.toLowerCase() : '';
            if (acc && jid === acc.toLowerCase()) void this.#ownUpdate(acc);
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

    /** Tests swap the encoders (happy-dom has no canvas). */
    setEncoders(o: { wallpaper?: ((file: Blob) => Promise<string>) | null; profile?: ((file: Blob) => Promise<ProfileWall>) | null }): void {
        if (o.wallpaper !== undefined) this.#encodeWallpaper = o.wallpaper ?? encodeWallpaper;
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
        return truthy(this.#own(acc)?.publish);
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
            await this.#store.api.chatSetStyle(acc, { color });
            await chatStyles(this.#store).refresh(acc);
            if (this.published(acc)) return this.#publish(acc, { wallpaper: false });
            return '';
        });
    }

    /** Set `acc`'s background; a picture (`file`) for `image`. Republished while the switch is on. */
    setBackground(acc: string, kind: Background, file?: Blob): Promise<string> {
        return this.#run(acc, async () => {
            const files = this.#store.backend.files;
            let path = '';
            let picture: ProfileWall | null = null;
            if (kind === 'image') {
                if (!file) {
                    if (!this.#own(acc)?.image) return t('That picture could not be read.');
                } else {
                    try {
                        const url = await this.#encodeWallpaper(file);
                        if (!url.startsWith('data:image/') || !files) throw new Error('unreadable');
                        path = await files.put('wallpaper.jpg', fromBase64(url.slice(url.indexOf(',') + 1)));
                    } catch {
                        return t('That picture could not be read.');
                    }
                    if (this.published(acc)) picture = await this.#encodeProfile(file).catch(() => null);
                }
            }
            if (this.published(acc)) this.#owe(acc, 'publish');
            try {
                await this.#store.api.chatSetStyle(acc, { wallpaper: kind, ...(path ? { image: path } : {}) });
            } finally {
                if (path) await files?.drop?.(path).catch(() => undefined);
            }
            await chatStyles(this.#store).refresh(acc);
            if (!this.published(acc)) return '';
            return this.#publish(acc, { wallpaper: true, picture });
        });
    }

    /** Turn "Publish appearance" on (publishes now) or off (withdraws the public copy). */
    setPublished(acc: string, on: boolean): Promise<string> {
        return this.#run(acc, async () => {
            // Owed before the flag is written: cut off between the two, the next connect still sends it.
            this.#owe(acc, on ? 'publish' : 'withdraw');
            await this.#store.api.chatSetStyle(acc, { publish: on });
            await chatStyles(this.#store).refresh(acc);
            this.#flags.set(acc, on);
            if (!on) return this.#withdraw(acc);
            return this.#publish(acc, { wallpaper: true });
        });
    }

    /** The public copy taken down; owed until the server took it. */
    async #withdraw(acc: string): Promise<string> {
        this.#owe(acc, 'withdraw');
        try {
            await this.#store.api.wire.profilestyle.withdraw({ acc });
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
            await chatStyles(this.#store).refresh(acc);
            if (this.published(acc)) {
                if (owed === 'publish') await this.#publish(acc, { wallpaper: true });
                // Turned on again since (another device): the copy is that device's to send.
                else if (owed === 'withdraw') this.#owe(acc, '');
                return;
            }
            if (owed) {
                await this.#withdraw(acc);
                return;
            }
            // Before the move the flag does not say yet what was public.
            if (!this.#moved) return;
            const api = this.#store.api.wire.profilestyle;
            try {
                await api.refresh({ acc, jid: acc });
                if (!this.#copyHeld(await api.get({ acc, jid: acc }))) return;
            } catch {
                return;
            }
            await this.#withdraw(acc);
        });
    }

    /** Whether `get` of our own JID says a style is there. */
    #copyHeld(st: unknown): boolean {
        return !!st && typeof st === 'object' && Object.keys(st).length > 0;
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
            if (!this.#copyHeld(await this.#store.api.wire.profilestyle.get({ acc, jid: acc }))) return;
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
     * The public copy of `acc`'s appearance. `wallpaper` false leaves the
     * picture on the server as it is (only the accent changed); true sends
     * the background, with the picture `picture` when given, else read back
     * from the default entry's.
     */
    async #publish(acc: string, o: { wallpaper: boolean; picture?: ProfileWall | null }): Promise<string> {
        const kind = this.background(acc);
        const args: Parameters<Store['api']['wire']['profilestyle']['publish']>[0] = {
            acc,
            access: 'public',
            // The colour chosen; this device's default is never published (blue for none).
            accent: chosenAccountColor(this.#store, acc) || DEFAULT_ACCOUNT_COLOR,
            background: kind,
        };
        let why = '';
        if (o.wallpaper) {
            if (kind === 'image') {
                const pic = o.picture ?? (await this.#readPicture(acc));
                if (pic) Object.assign(args, { wallpaper: pic.data, type: pic.type, width: pic.width, height: pic.height });
                else {
                    // The picture is not here to send: the rest goes, the picture said.
                    args.background = '';
                    args.wallpaper = '';
                    why = t('That picture could not be read.');
                }
            } else args.wallpaper = '';
        }
        this.#owe(acc, 'publish');
        try {
            await this.#store.api.wire.profilestyle.publish(args);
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
            const bytes = await this.#store.api.fileRead(acc, String(image.url ?? ''), String(image.path ?? ''));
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
        if (this.#moved || !chatStyles(store).supported) return;
        if ((await store.settings.read(MOVED).catch(() => '')) === '1') {
            this.#moved = true;
            return;
        }
        const api = store.api;
        let enabled: string[];
        try {
            const on = new Set(await api.accountListEnabled());
            enabled = store.state.accounts.filter((a) => on.has(a));
        } catch {
            return;
        }
        if (!enabled.length) return;
        // Everything read first: a store or a server not answering yet is asked again at the next connect.
        const read: Array<{ acc: string; own: ChatStyle | undefined; access: string; accent: string }> = [];
        for (const acc of enabled) {
            let own: ChatStyle | undefined;
            try {
                own = (await api.chatStyles(acc)).find((e) => !e.jid);
            } catch {
                return;
            }
            let access = '';
            let accent = '';
            try {
                await api.wire.profilestyle.refresh({ acc, jid: acc });
                const st = (await api.wire.profilestyle.get({ acc, jid: acc })) as { access?: unknown; accent?: unknown } | null;
                access = String(st?.access ?? '');
                accent = String(st?.accent ?? '');
            } catch (err) {
                // libtacky answers no node or a closed one as none; a server without PEP has none either. Anything
                // else (a timeout, a server busy, not connected) is no answer: asked again at the next connect.
                if (store.state.connState[acc] !== 'connected' || !/feature-not-implemented|service-unavailable/.test(errorText(err))) return;
            }
            read.push({ acc, own, access, accent });
        }
        const picked = hexColour(pickedAccentColour());
        for (const { acc, own, access, accent } of read) {
            const args: { color?: string; publish?: boolean; accent?: string } = {};
            // (b) a default entry's old accent, (c) the profile's, (a) the device's pick, the first there is.
            if (!hexColour(own?.color)) {
                const color = hexColour(own?.accent) ?? (access ? hexColour(accent) : null) ?? picked;
                if (color) args.color = color;
            }
            // The old accent goes once moved: the default's look is its background alone.
            if (own?.accent !== undefined && own.accent !== '') args.accent = '';
            // (c) public before: the switch on, nothing new published; private: withdrawn.
            if (access === 'public' && !truthy(own?.publish)) args.publish = true;
            try {
                if (Object.keys(args).length) await api.chatSetStyle(acc, args);
                if (access === 'private') await api.wire.profilestyle.withdraw({ acc });
            } catch {
                return;
            }
            await chatStyles(store).refresh(acc);
        }
        forgetAccentPick();
        this.#moved = true;
        try {
            store.settings.set(MOVED, '1');
        } catch {
            // A backend gone meanwhile: done for this page's life, asked again at the next start.
        }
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
            let enabled: string[];
            try {
                const on = new Set(await store.api.accountListEnabled());
                enabled = store.state.accounts.filter((a) => on.has(a));
            } catch {
                return;
            }
            for (const acc of enabled) {
                let own: ChatStyle | undefined;
                try {
                    own = (await store.api.chatStyles(acc)).find((e) => !e.jid);
                } catch {
                    return;
                }
                const args: ChatStyleArgs = {};
                if (look.accent && !hexColour(own?.color)) args.color = look.accent;
                let path = '';
                if (look.wallpaper && !own?.wallpaper) {
                    if (look.wallpaper !== 'image') args.wallpaper = look.wallpaper;
                    else {
                        const files = store.backend.files;
                        try {
                            await store.api.fileDownload(acc, look.picture);
                            const bytes = await store.api.fileRead(acc, look.picture);
                            if (!files || !bytes.length) throw new Error('unreadable');
                            path = await files.put('wallpaper.jpg', bytes);
                        } catch {
                            return;
                        }
                        args.wallpaper = 'image';
                        args.image = path;
                    }
                }
                try {
                    if (Object.keys(args).length) await store.api.chatSetStyle(acc, args);
                } catch {
                    return;
                } finally {
                    if (path) await store.backend.files?.drop?.(path).catch(() => undefined);
                }
                await chatStyles(store).refresh(acc);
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
