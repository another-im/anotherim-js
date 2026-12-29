import type { Backend } from '../protocol/backend.js';
import type { TackyApi } from '../protocol/api.js';
import { chatAcc, isClosedChat, type ChatEntry } from '../protocol/model.js';
import { APP_NAME } from '../build-config.js';
import { isMuted } from './mute.js';
import { Observable } from './observable.js';
import { Coalesced, steadySchedule } from './batch.js';
import type { AppState, Store } from './store.js';

/**
 * The unread messages across every enabled account, for the window's title
 * (`(N) another.im`) and the desktop shell's launcher badge.
 *
 * **The rule for N**: the sum of the chat rows' `unread` over every enabled
 * account, leaving out a chat while it is muted (`isMuted`, the expiry
 * applied) -- mentions in it included, since a muted chat is quiet whatever
 * it holds: `Notifications` raises no notice for it, mention or not, and the
 * chat list draws its count grey even over the mention colour
 * (`.badge--muted` after `.badge--mention`). A disabled account's chats do
 * not count; neither does a removed one's. Nor does a chat the user closed
 * (`chatlist close`) while it stays closed: the list leaves it out
 * (`isListed`; only a search by its name on its own account still finds
 * it), so a count it holds is one nobody sees -- the 99+ of issue #212,
 * Telegram groups closed unread and their gateway unlinked, so no new
 * message ever reopened them. A new message reopens it, and its count is
 * back.
 *
 * With a store (`state`), the rows are the store's own: `store.state.chats`
 * holds every account's list, kept current by `chatlist <Item>`, `<Remove>`
 * and `<Changed>`, so nothing is read again here -- each change of the
 * store's rows is counted afresh, the enabled set (`account list enabled`,
 * `<Enabled>`, `<Disabled>`) deciding which accounts count. A source with no
 * store (the tray's page) keeps its own: every enabled account's list read
 * once (`chatlist get`), then followed by those three events, which the
 * backend emits for whichever account they concern. A chat read here or on
 * another device comes back as an `<Item>` with `unread` 0. An `<Item>` or
 * `<Remove>` only notes its row; the sum, which reads every row, runs once
 * per burst (`batch.ts`).
 */
export interface UnreadSource {
    readonly backend: Pick<Backend, 'on'>;
    readonly api: Pick<TackyApi, 'chatList' | 'accountListEnabled'>;
    subscribe?(fn: (state: AppState) => void): () => void;
    readonly state?: Pick<AppState, 'accounts' | 'activeAccount' | 'chats'>;
}

type Row = Pick<ChatEntry, 'jid' | 'unread' | 'unread_more' | 'muted' | 'muted_until' | 'closed'>;

export class UnreadTotal extends Observable {
    #src: UnreadSource;
    #enabled = new Set<string>();
    /** acc -> jid -> the row's count and mute. */
    #rows = new Map<string, Map<string, Row>>();
    #total = 0;
    /** acc -> its share of the total. */
    #byAccount = new Map<string, number>();
    /** acc -> its unread as its rows show them, muted chats too, for the drawer's and the header's counts (`shown`). */
    #shownByAccount = new Map<string, number>();
    /** Whether the total, and which accounts' `shown`, are of a part (ChatEntry.unread_more). */
    #more = false;
    #shownMore = new Set<string>();
    #accounts: readonly string[] | null = null;
    #chats: readonly ChatEntry[] | null = null;
    #expiry: ReturnType<typeof setTimeout> | null = null;
    /**
     * A row noted or gone: the recount (every row's) runs once per burst,
     * and a steady stream's at most every `STEADY_MS` (`batch.ts`).
     */
    #recountSoon = new Coalesced(() => this.#recount(), steadySchedule());

    /** The rows are the store's (`state`): no list of our own is read or followed. */
    #derived: boolean;

    constructor(src: UnreadSource) {
        super();
        this.#src = src;
        this.#derived = !!src.state;
        const { backend } = src;
        if (!this.#derived) this.#follow(backend);
        backend.on('account', 'Enabled', (a) => {
            const acc = str(a.acc);
            if (!acc) return;
            this.#enabled.add(acc);
            if (this.#derived) this.#recount();
            else void this.#load(acc);
        });
        backend.on('account', 'Disabled', (a) => {
            this.#enabled.delete(str(a.acc));
            this.#recount();
        });
        backend.on('account', 'Removed', (a) => {
            const acc = str(a.acc);
            this.#enabled.delete(acc);
            this.#rows.delete(acc);
            this.#recount();
        });
        // The store's list of accounts changing -- the first answer, a
        // storage unlocked, an account added or a backup restored -- is when
        // the enabled set and every list are read again; the store's rows,
        // every account's, are taken in as they change.
        const seen = (state: Pick<AppState, 'accounts' | 'activeAccount' | 'chats'>) => {
            if (state.accounts !== this.#accounts) {
                this.#accounts = state.accounts;
                // None yet (before the first answer, or a store still
                // locked) is nothing to ask about.
                if (state.accounts.length) this.refresh();
            }
            const acc = state.activeAccount;
            if (state.chats === this.#chats) return;
            this.#chats = state.chats;
            if (this.#derived) {
                // The store's rows are every account's whole list: counted afresh.
                const rows = new Map<string, Map<string, Row>>();
                for (const c of state.chats) {
                    const on = chatAcc(c, acc);
                    if (!on) continue;
                    let mine = rows.get(on);
                    if (!mine) rows.set(on, (mine = new Map()));
                    mine.set(c.jid, row(c));
                }
                this.#rows = rows;
                this.#recount();
            } else if (state.chats.length) {
                for (const c of state.chats) {
                    const on = chatAcc(c, acc);
                    if (on) this.#put(on, c);
                }
                this.#recount();
            }
        };
        if (src.subscribe) src.subscribe(seen);
        if (src.state) seen(src.state);
        else this.refresh();
    }

    /** No store: `chatlist`'s three events kept on our own rows. */
    #follow(backend: UnreadSource['backend']): void {
        backend.on('chatlist', 'Item', (a) => {
            const acc = str(a.acc);
            const item = a.item as unknown as ChatEntry | undefined;
            if (!acc || !item || typeof item.jid !== 'string') return;
            this.#put(acc, item);
            this.#recountSoon.request();
        });
        backend.on('chatlist', 'Remove', (a) => {
            if (this.#rows.get(str(a.acc))?.delete(str(a.jid))) this.#recountSoon.request();
        });
        backend.on('chatlist', 'Changed', (a) => {
            const acc = str(a.acc);
            if (this.#enabled.has(acc)) void this.#load(acc);
        });
    }

    /** N: the unread messages the title and the badge show. */
    get total(): number {
        return this.#total;
    }

    /** Whether there may be more than `total`: a chat counted in it says so. The title reads "(11+)"; the icon's number stays a number. */
    get more(): boolean {
        return this.#more;
    }

    /** One account's share of the total, on the same terms (an enabled account's chats, a muted chat counting none). */
    of(acc: string): number {
        return this.#byAccount.get(acc) ?? 0;
    }

    /**
     * One account's unread as the chat list's rows show them: every listed
     * chat's count summed, a muted one's and a room's on mentions only too
     * (the owner, 2026-12-17, the folder tabs' rule): what the drawer shows
     * beside an account not in front and the header's ☰ for the accounts
     * the list does not show. The title and the launcher badge keep `total`,
     * the chats that notify: a muted chat is muted there too.
     */
    shown(acc: string): number {
        return this.#shownByAccount.get(acc) ?? 0;
    }

    /** Whether there may be more than `shown(acc)`. */
    shownMore(acc: string): boolean {
        return this.#shownMore.has(acc);
    }

    /** Ask which accounts are enabled, and read each one's list. */
    refresh(): void {
        this.#src.api.accountListEnabled().then(
            (jids) => {
                this.#enabled = new Set(jids);
                // Derived, the rows are the store's, every account's: a
                // disabled one's stay (#recount skips them), so an
                // <Enabled> counts it at once, not at its list's next change.
                if (!this.#derived) for (const acc of [...this.#rows.keys()]) if (!this.#enabled.has(acc)) this.#rows.delete(acc);
                this.#recount();
                if (!this.#derived) for (const acc of jids) void this.#load(acc);
            },
            () => undefined,
        );
    }

    async #load(acc: string): Promise<void> {
        let chats: ChatEntry[];
        try {
            chats = await this.#src.api.chatList(acc);
        } catch {
            return;
        }
        const rows = new Map<string, Row>();
        for (const c of chats ?? []) if (c && typeof c.jid === 'string') rows.set(c.jid, row(c));
        this.#rows.set(acc, rows);
        this.#recount();
    }

    #put(acc: string, c: ChatEntry): void {
        let rows = this.#rows.get(acc);
        if (!rows) this.#rows.set(acc, (rows = new Map()));
        rows.set(c.jid, row(c));
    }

    #recount(): void {
        this.#recountSoon.cancel();
        const now = Date.now();
        let total = 0;
        const byAccount = new Map<string, number>();
        const shownByAccount = new Map<string, number>();
        let more = false;
        const shownMore = new Set<string>();
        let nextExpiry = Infinity;
        for (const [acc, rows] of this.#rows) {
            if (!this.#enabled.has(acc)) continue;
            let mine = 0;
            let shown = 0;
            for (const c of rows.values()) {
                const unread = Number(c.unread) || 0;
                if (unread <= 0) continue;
                // Closed: out of the list until reopened (see the rule above).
                if (isClosedChat(c)) continue;
                shown += unread;
                if (c.unread_more) shownMore.add(acc);
                if (isMuted(c, now)) {
                    // A timed mute running out puts its count back.
                    const at = c.muted_until && c.muted_until !== 'never' ? Date.parse(c.muted_until) : NaN;
                    if (!Number.isNaN(at)) nextExpiry = Math.min(nextExpiry, at);
                    continue;
                }
                mine += unread;
                more ||= !!c.unread_more;
            }
            total += mine;
            if (mine) byAccount.set(acc, mine);
            if (shown) shownByAccount.set(acc, shown);
        }
        if (this.#expiry) clearTimeout(this.#expiry);
        this.#expiry = null;
        if (nextExpiry !== Infinity) {
            // setTimeout's own ceiling is ~24.8 days; a later mute is looked at again then.
            const wait = Math.min(Math.max(0, nextExpiry - now) + 50, 0x7fffffff);
            this.#expiry = setTimeout(() => this.#recount(), wait);
        }
        // A count moving between accounts leaves the total as it was and
        // still changes what the account menu shows.
        const same = (a: Map<string, number>, b: Map<string, number>) => a.size === b.size && [...a].every(([k, n]) => b.get(k) === n);
        const sameMore = more === this.#more && shownMore.size === this.#shownMore.size && [...shownMore].every((a) => this.#shownMore.has(a));
        if (sameMore && total === this.#total && same(byAccount, this.#byAccount) && same(shownByAccount, this.#shownByAccount)) return;
        this.#total = total;
        this.#more = more;
        this.#shownMore = shownMore;
        this.#byAccount = byAccount;
        this.#shownByAccount = shownByAccount;
        this.changed();
    }
}

function row(c: ChatEntry): Row {
    return { jid: c.jid, unread: c.unread, unread_more: c.unread_more, muted: c.muted, muted_until: c.muted_until, closed: c.closed };
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : '';
}

/** The one count per store. */
export function unreadTotal(store: Store): UnreadTotal {
    return store.feature('unread', (s) => new UnreadTotal(s));
}

/**
 * The desktop app's profile, `--profile NAME` (src-tauri/src/profile.rs),
 * which the shell gives every page as `__ANOTHERIM_PROFILE__`: '' for the
 * default one, and everywhere else.
 */
export function shellProfile(g: typeof globalThis = globalThis): string {
    const p = (g as { __ANOTHERIM_PROFILE__?: unknown }).__ANOTHERIM_PROFILE__;
    return typeof p === 'string' ? p : '';
}

/**
 * The window's title for N unread: `(N) another.im`, or the name alone at
 * 0; under a profile the name is `another.im — NAME`, so two instances are
 * told apart. `more`: `(N+)`.
 */
export function titleFor(unread: number, profile = '', more = false): string {
    const name = profile ? `${APP_NAME} \u2014 ${profile}` : APP_NAME;
    return unread > 0 ? `(${unread}${more ? '+' : ''}) ${name}` : name;
}

/**
 * Where the count is shown. `document.title` everywhere -- a browser tab's
 * title, and the page's own in a shell. The Tauri desktop shell does not
 * carry `document.title` to its window on Linux or Windows, so there the
 * window is told too (`setTitle`), and the shell puts N on the app's
 * launcher entry (`unread_badge`, src-tauri/src/badge.rs: the Unity
 * LauncherEntry signal on Linux, the Dock's label on macOS, the taskbar
 * button's overlay icon on Windows). The Android
 * app has neither a title bar nor a window title to set: nothing past the
 * document there.
 */
export interface TitleSink {
    document(title: string): void;
    window?(title: string): Promise<unknown>;
    badge?(count: number): Promise<unknown>;
}

export function defaultTitleSink(g: typeof globalThis = globalThis): TitleSink {
    const sink: TitleSink = {
        document: (title) => {
            if (typeof document !== 'undefined') document.title = title;
        },
    };
    // The Android app is a Tauri app too, and has the `AndroidShell` object.
    if (!('__TAURI_INTERNALS__' in g) || 'AndroidShell' in g) return sink;
    sink.window = async (title) => {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        await getCurrentWindow().setTitle(title);
    };
    sink.badge = async (count) => {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('unread_badge', { count });
    };
    return sink;
}

/** How long the title waits for the counts to settle (a catch-up moves many rows at once). */
export const TITLE_DEBOUNCE_MS = 250;

/**
 * Keep the title (and on the desktop the window's title and the launcher
 * badge) at the unread count, set at most once per `TITLE_DEBOUNCE_MS` and
 * only when it changed. Returns the way to stop.
 */
export function installWindowTitle(total: UnreadTotal, sink: TitleSink = defaultTitleSink(), profile = shellProfile()): () => void {
    let shown: string | null = null;
    let badge: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const apply = () => {
        timer = null;
        const n = total.total;
        const title = titleFor(n, profile, total.more);
        if (title === shown) return;
        shown = title;
        sink.document(title);
        sink.window?.(title).catch((err: unknown) => console.warn('anotherim: window title', err));
        if (n === badge) return;
        badge = n;
        sink.badge?.(n).catch((err: unknown) => console.warn('anotherim: unread badge', err));
    };
    const off = total.subscribe(() => {
        if (timer === null) timer = setTimeout(apply, TITLE_DEBOUNCE_MS);
    });
    apply();
    return () => {
        off();
        if (timer !== null) clearTimeout(timer);
    };
}
