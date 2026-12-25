import { androidShell } from './android-shell.js';
import { DIALOG_MODE } from './preferences.js';

/*
 * Every dialog of the app, and where it is drawn: a modal popup or attached
 * beside the chat, by platform, window width and setting.
 *
 * A dialog is a kind (`contacts`, `disco`, `xml-console`...) with what its
 * content can be drawn as: a modal sheet over the window, always; a column
 * attached beside the chat for the few that can be; a window of its own for
 * the console's Pop out. What each kind can be is its meta, registered with
 * its renderer (views/sheets/registry.ts `registerDialog`); which of those
 * it is now is `dialogMode`, asked by `Ui.show`.
 *
 * The switch is Preferences' `dialog_mode` (design §3b) -- Auto, Popups,
 * Beside the chat -- read by this one function (ui/test/dialogs-policy.test.ts
 * holds the table).
 * Pure: no lit and no DOM beyond `matchMedia`/`innerWidth`, read guarded so
 * the node tests run it.
 */

/** How a dialog's content is drawn: over the window, beside the chat, or in a window of its own. */
export type DialogMode = 'modal' | 'attached' | 'window';

/** What the page runs in: the Android app, the desktop app (Tauri), or a browser tab. */
export type Platform = 'android' | 'desktop' | 'browser';

/** Where attached columns go, right to left as drawn: the details column, then the console at the edge. */
export type AttachedSlot = 'details' | 'console';

/** The slots in the order they are drawn, left to right. */
export const ATTACHED_SLOTS: readonly AttachedSlot[] = ['details', 'console'];

export interface DialogMeta {
    /** Surfaces the content can take; 'modal' is always one. */
    surfaces: readonly DialogMode[];
    /** The modal card's size (a kind's `--sheet-width`/`--sheet-height`); the modal host sets them on the slot. */
    width?: string;
    height?: string;
    /** Attached: the column it takes. */
    slot?: AttachedSlot;
    /** Attached: the column's width in CSS pixels (the details column's 340, the console's until it is dragged). */
    columnWidth?: number;
    /** Attached: the narrowest the column goes (the console's 320). */
    columnMin?: number;
    /** Up but without room: kept out of sight (the details column) or drawn over the window instead (the console). */
    noRoom?: 'hide' | 'modal';
    /** The attached pane shows the open chat on the active account, not fixed props (the details column). */
    follow?: 'open-chat';
    /**
     * Under Auto, beside the chat at any width past a phone's: the details
     * pages, a room's people and the console. The other attachable kinds
     * leave it unset and need AUTO_ATTACH_MIN_WIDTH.
     */
    autoAnyWidth?: boolean;
    /**
     * The companion belongs to one chat, named by its props (`acc` and
     * `jid`, or `chat`): its threads, its media, its OMEMO keys. Beside the chat only for the open chat on the account in
     * front, and put away when another chat or account comes to the front
     * (`Ui.chatChanged`), so what it lists and what its buttons do are
     * always the chat's on screen. Over the
     * window it is a dialog of its own, whatever is behind it.
     */
    chatBound?: boolean;
}

/**
 * Whether a chat-bound companion's props name this chat on this account:
 * `acc` (the account in front when absent) and `jid`, or `chat` (the
 * threads list's). Props that name no chat (the media of every chat) are
 * bound to none, so any chat is theirs.
 */
export function boundToChat(props: Record<string, unknown>, acc: string, jid: string): boolean {
    const chat = String(props.jid ?? props.chat ?? '');
    if (!chat) return true;
    return String(props.acc ?? acc) === acc && chat === jid;
}

export interface DialogEnv {
    platform: Platform;
    /** The window's width in CSS pixels (`innerWidth`). */
    width: number;
    /** `matchMedia('(max-width: 720px)')`: the shell's one breakpoint, one pane at a time. */
    phone: boolean;
    /**
     * Free px at the right edge with the chat kept at its narrowest
     * (details.ts MIN_CHAT_BESIDE_COLUMN), as the shell last measured it;
     * Infinity before the first measure.
     */
    room: number;
    /**
     * Of `room`, what the attached columns right of the details column take
     * now: the docked console's width, 0 or absent when it is not docked.
     * The console takes its share first and the details column steps aside
     * before it, as the shell has always measured.
     */
    taken?: number;
    /** The details column holds an app that cannot leave it (a browser tab's, `props.held`): it is the app's until that is closed. */
    held?: boolean;
    settings: {
        /**
         * Preferences' `dialog_mode` (0.8): 'auto' puts the companion kinds
         * beside the chat on a wide window, 'modal' ("Popups") never,
         * 'attached' ("Beside the chat") wherever there is room.
         */
        dialogMode: DialogModeSetting;
    };
}

/** Preferences' `dialog_mode`: Auto, Popups, Beside the chat. */
export type DialogModeSetting = 'auto' | 'modal' | 'attached';

/** The stored value read as a setting, Auto for anything else. */
export function dialogModeSetting(v: string | undefined | null): DialogModeSetting {
    return v === 'modal' || v === 'attached' ? v : 'auto';
}

/** What the policy is told of the app beside the environment: the open conversation. */
export interface DialogSubjectContext {
    openChat: string;
    activeAccount: string;
}

/** The details column's width (`var(--details-width)` in app-shell.ts) for a kind that does not say. */
export const DETAILS_COLUMN_WIDTH = 340;
/** The console's narrowest (xml-console-dock.ts CONSOLE_MIN_WIDTH) for a kind that does not say. */
export const CONSOLE_COLUMN_MIN = 320;

/** Auto's threshold for the kinds without `autoAnyWidth`: a window narrower than this keeps them popups. */
export const AUTO_ATTACH_MIN_WIDTH = 1100;

/**
 * Whether a kind with an attached surface may be a column now, room aside
 * (design §3b):
 *
 * - Never at phone width (one pane).
 * - The Android app has no setting row, so it is always Auto there, and it
 *   follows the same width rules as a desktop: a tablet keeps the
 *   any-width columns, and its XML console docks beside the chat too.
 * - Popups: never. Beside the chat: always.
 * - Auto: the any-width columns (`meta.autoAnyWidth`: the details pages, a
 *   room's people, the console) at any width past a phone's; the other
 *   kinds on a window at least AUTO_ATTACH_MIN_WIDTH wide.
 *
 * Without `meta`, a kind without `autoAnyWidth` is meant. An env without a width or
 * settings (a test's, a caller asking only the platform) is read as wide
 * and Auto.
 */
export function columnAllowed(env: Partial<Pick<DialogEnv, 'platform' | 'phone' | 'width' | 'settings'>>, meta?: DialogMeta): boolean {
    if (env.phone) return false;
    const android = env.platform === 'android';
    const setting = android ? 'auto' : (env.settings?.dialogMode ?? 'auto');
    if (setting === 'modal') return false;
    if (setting === 'attached') return true;
    return !!meta?.autoAnyWidth || (env.width ?? Infinity) >= AUTO_ATTACH_MIN_WIDTH;
}

/** Whether the room the shell measured holds a kind's column, beside what the console takes. */
export function columnFits(meta: DialogMeta, env: Pick<DialogEnv, 'room' | 'taken'>): boolean {
    if (meta.slot === 'console') return env.room >= (meta.columnMin ?? CONSOLE_COLUMN_MIN);
    return env.room - (env.taken ?? 0) >= (meta.columnWidth ?? DETAILS_COLUMN_WIDTH);
}

/**
 * The policy (design §3b). A kind is "transactional" (a picker, add/join/invite,
 * verify keys, profile edit, preferences, a prompt) by having no attached
 * surface: modal always. A kind with one is a "companion" (the details,
 * the members, the console, contacts, the call log, media, service
 * discovery, threads, OMEMO keys) and goes beside the
 * chat when `columnAllowed` says the platform, the setting and the window
 * let it and the room holds its column; else it is a popup.
 *
 * The details column's kinds (`follow: 'open-chat'`) keep their one rule:
 * only the open conversation's own page sits beside it, never
 * another person's or a room member's (`room`/`nick`), which is a dialog.
 *
 * The policy never picks 'window': that is the console's Pop out button's
 * alone.
 */
export function dialogMode(
    _kind: string,
    meta: DialogMeta,
    props: Record<string, unknown>,
    env: DialogEnv,
    ctx: DialogSubjectContext,
): DialogMode {
    if (!meta.surfaces.includes('attached')) return 'modal';
    if (env.held && meta.slot === 'details') return 'modal';
    if (meta.follow === 'open-chat') {
        const own = props.acc === ctx.activeAccount && props.jid === ctx.openChat && !props.room && !props.nick;
        if (!own) return 'modal';
    }
    // Another chat's list beside this one would read as this chat's.
    if (meta.chatBound && !boundToChat(props, ctx.activeAccount, ctx.openChat)) return 'modal';
    return columnAllowed(env, meta) && columnFits(meta, env) ? 'attached' : 'modal';
}

const metas = new Map<string, DialogMeta>();
const MODAL_ONLY: DialogMeta = Object.freeze({ surfaces: Object.freeze(['modal'] as DialogMode[]) });

/** Say what a kind can be drawn as. A second call for the same kind replaces the first. */
export function registerDialogMeta(kind: string, meta: DialogMeta): void {
    let m: DialogMeta = meta.surfaces.includes('modal') ? meta : { ...meta, surfaces: ['modal', ...meta.surfaces] };
    // A companion that names no column takes the right one, the details
    // column's (the user's layout choice of a column left of the list is
    // for later), its width, and over the window when there is no room.
    if (m.surfaces.includes('attached') && !m.slot) {
        m = { ...m, slot: 'details', columnWidth: m.columnWidth ?? DETAILS_COLUMN_WIDTH, noRoom: m.noRoom ?? 'modal' };
    }
    metas.set(kind, m);
}

/** A kind's meta; a modal-only one for a kind that registered none (every `registerSheet` kind). */
export function dialogMeta(kind: string): DialogMeta {
    return metas.get(kind) ?? MODAL_ONLY;
}

/** The kinds that registered a meta of their own. */
export function registeredDialogMetas(): string[] {
    return [...metas.keys()];
}

/**
 * The width an attached column takes of the room: its own (the console's as
 * dragged), within the room the window leaves, never under its narrowest --
 * app-shell's `#consoleWidth`.
 */
export function columnTaken(meta: DialogMeta, room: number, width = meta.columnWidth): number {
    const min = meta.columnMin ?? 0;
    return Math.max(min, Math.min(width ?? min, room));
}

/** One attached column as `slotVisible` needs it: its kind and, when dragged, its width. */
export interface AttachedColumn {
    kind: string;
    slot: AttachedSlot;
    props?: Record<string, unknown>;
    /** The column's width now, when it is not the meta's (the console's dragged width). */
    columnWidth?: number;
}

/** What `slotVisible` asks of the environment beside the room: the platform, the window, the setting (per column's meta). */
export type SlotEnv = Partial<Pick<DialogEnv, 'platform' | 'phone' | 'width' | 'settings'>>;

/**
 * Which attached columns are on screen: attached, allowed (`columnAllowed`
 * with each column's meta: with `env`, not phone width or Popups, Auto as
 * the kind's meta says) and room for them. The console needs its narrowest; the
 * right column needs its width out of what the console, docked, leaves --
 * app-shell's `#measureRoom`, in one place for the host and the tests.
 * Otherwise a column in the right slot is kept out of sight (`noRoom:
 * 'hide'`, the details' kinds) or drawn over the window (`'modal'`, every
 * other companion), and the console goes over the window; that is the
 * host's to draw. So a resize, or the setting changed, moves a dialog
 * between the column and the popup, and back (design §2f).
 */
export function slotVisible(
    attached: readonly AttachedColumn[],
    room: number,
    metaOf: (kind: string) => DialogMeta = dialogMeta,
    env?: SlotEnv,
): Record<AttachedSlot, boolean> {
    const c = attached.find((a) => a.slot === 'console');
    const docked = !!c && columnAllowed(env ?? {}, metaOf(c.kind)) && room >= (metaOf(c.kind).columnMin ?? CONSOLE_COLUMN_MIN);
    const d = attached.find((a) => a.slot === 'details');
    const taken = docked && c ? consoleTaken(c, room, metaOf) : 0;
    const details = !!d && columnAllowed(env ?? {}, metaOf(d.kind)) && room - taken - (metaOf(d.kind).columnWidth ?? DETAILS_COLUMN_WIDTH) >= 0;
    return { details, console: docked };
}

/** What the docked console takes of the room, 0 when it is not docked: `DialogEnv.taken`. */
export function slotsTaken(
    attached: readonly AttachedColumn[],
    room: number,
    metaOf: (kind: string) => DialogMeta = dialogMeta,
    env?: SlotEnv,
): number {
    const c = attached.find((a) => a.slot === 'console');
    return c && slotVisible(attached, room, metaOf, env).console ? consoleTaken(c, room, metaOf) : 0;
}

function consoleTaken(c: AttachedColumn, room: number, metaOf: (kind: string) => DialogMeta): number {
    const meta = metaOf(c.kind);
    return columnTaken({ ...meta, columnMin: meta.columnMin ?? CONSOLE_COLUMN_MIN }, room, c.columnWidth ?? meta.columnWidth);
}

/** What `readEnv` reads; a `Store` is one. */
export interface EnvSource {
    settings: { get(key: string, dflt?: string): string };
    ui?: { room: number; state: { attached: readonly AttachedColumn[] } };
}

/** The platform the page runs in. */
export function currentPlatform(): Platform {
    if (androidShell()) return 'android';
    if ('__TAURI_INTERNALS__' in globalThis) return 'desktop';
    return 'browser';
}

/** The shell's phone breakpoint (views/sheet.ts NARROW, app-shell's own 720px). */
export const PHONE_QUERY = '(max-width: 720px)';

function phoneNow(): boolean {
    const mm = typeof window === 'undefined' ? undefined : window.matchMedia;
    return typeof mm === 'function' && mm.call(window, PHONE_QUERY).matches;
}

/**
 * Where the side panel opens, as custom CSS says it (docs/customization.md;
 * the setting is gone since 2026-12-14): `:root { --side-panel: overlay }`
 * over the window, `beside` always beside the chat; unset, Auto.
 */
export function cssSidePanel(): DialogModeSetting | null {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return null;
    const v = getComputedStyle(document.documentElement).getPropertyValue('--side-panel').trim();
    return v === 'overlay' ? 'modal' : v === 'beside' ? 'attached' : null;
}

/** The environment as the page is now: the platform, the window, the room the shell measured, `dialog_mode`. */
export function readEnv(store?: EnvSource | null): DialogEnv {
    const platform = currentPlatform();
    const phone = phoneNow();
    const room = store?.ui?.room ?? Infinity;
    const width = typeof innerWidth === 'number' ? innerWidth : Infinity;
    const settings = { dialogMode: cssSidePanel() ?? dialogModeSetting(store?.settings.get(DIALOG_MODE, 'auto')) };
    return {
        platform,
        width,
        phone,
        room,
        taken: store?.ui ? slotsTaken(store.ui.state.attached, room, dialogMeta, { platform, phone, width, settings }) : 0,
        held: !!store?.ui?.state.attached.some((a) => a.slot === 'details' && a.props?.held === true),
        settings,
    };
}
