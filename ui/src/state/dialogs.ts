import { androidShell } from './android-shell.js';
import { DETAILS_PANE } from './preferences.js';

/*
 * Every dialog of the app, and where it is drawn (the user, 2026-10-27:
 * "the unification of *ALL* modal dialogs - roster, contact info, service
 * discovery, xml console... WHATEVER. and all of these dialogs - can be in
 * two modes -- default (modal popups) or attached (like the muc members or
 * so on). and the mode depends on platform, resolution and settings we
 * have").
 *
 * A dialog is a kind (`contacts`, `disco`, `xml-console`...) with what its
 * content can be drawn as: a modal sheet over the window, always; a column
 * attached beside the chat for the few that can be; a window of its own for
 * the console's Pop out. What each kind can be is its meta, registered with
 * its renderer (views/sheets/registry.ts `registerDialog`); which of those
 * it is now is `dialogMode`, asked by `Ui.show`.
 *
 * "No switch should be in 0.7.x -- only the design of this internally"
 * (the same day): the policy here reproduces the placement the app had
 * before there was a policy, cell for cell (ui/test/dialogs-policy.test.ts
 * holds the table), so that 0.8's switch is a change to this one function.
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
    settings: {
        /** Preferences' `details_pane`. */
        detailsPane: 'modal' | 'sidebar';
        /** 0.8's switch; always 'auto' in 0.7. */
        dialogMode: 'auto' | 'modal' | 'attached';
    };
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

/**
 * The 0.7 policy: today's placement exactly. Only the three things that sat
 * beside the chat before this file existed can be attached, under the rules
 * they had:
 *
 * - The console (xml-console-dock.ts `consoleFullScreen` and app-shell's
 *   `#consoleDocks`): docked unless in the Android app or at phone width,
 *   and while the room holds its narrowest.
 * - A conversation's own page (contact info, a room's details) and a room's
 *   people (state/details.ts): only the open conversation's, never another
 *   person's or a room member's (`room`/`nick`), which were always the
 *   sheet; not at phone width -- the width alone, not the Android app, a
 *   today-ism kept on purpose -- and only with room for the column beside
 *   whatever the console takes. The people go beside the chat whatever
 *   `details_pane` says (the user, 2026-10-13: "people button that opens
 *   sidebar with MUC participants"); the pages only with it at `sidebar`.
 *
 * Every other kind is modal everywhere. The policy never picks 'window':
 * that is the console's Pop out button's alone.
 */
export function dialogMode(
    kind: string,
    meta: DialogMeta,
    props: Record<string, unknown>,
    env: DialogEnv,
    ctx: DialogSubjectContext,
): DialogMode {
    if (!meta.surfaces.includes('attached')) return 'modal';
    if (meta.slot === 'console') {
        return env.platform !== 'android' && !env.phone && env.room >= (meta.columnMin ?? CONSOLE_COLUMN_MIN) ? 'attached' : 'modal';
    }
    if (meta.slot === 'details') {
        const own = props.acc === ctx.activeAccount && props.jid === ctx.openChat && !props.room && !props.nick;
        if (!own || env.phone || env.room - (env.taken ?? 0) < (meta.columnWidth ?? DETAILS_COLUMN_WIDTH)) return 'modal';
        if (kind === 'muc-people') return 'attached';
        return env.settings.detailsPane === 'sidebar' ? 'attached' : 'modal';
    }
    return 'modal';
}

const metas = new Map<string, DialogMeta>();
const MODAL_ONLY: DialogMeta = Object.freeze({ surfaces: Object.freeze(['modal'] as DialogMode[]) });

/** Say what a kind can be drawn as. A second call for the same kind replaces the first. */
export function registerDialogMeta(kind: string, meta: DialogMeta): void {
    metas.set(kind, meta.surfaces.includes('modal') ? meta : { ...meta, surfaces: ['modal', ...meta.surfaces] });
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
    /** The column's width now, when it is not the meta's (the console's dragged width). */
    columnWidth?: number;
}

/**
 * Which attached columns are on screen: attached, and room for them. The
 * console needs its narrowest (and, with `env`, neither the Android app nor
 * phone width, where it is drawn over the window); the details column needs
 * its width out of what the console, docked, leaves -- app-shell's
 * `#measureRoom`, in one place for the host and the tests. Up but without
 * room, the details column is kept out of sight and the console goes over
 * the window (`noRoom`); that is the host's to draw.
 */
export function slotVisible(
    attached: readonly AttachedColumn[],
    room: number,
    metaOf: (kind: string) => DialogMeta = dialogMeta,
    env?: Pick<DialogEnv, 'platform' | 'phone'>,
): Record<AttachedSlot, boolean> {
    const c = attached.find((a) => a.slot === 'console');
    const docked = !!c && !(env && (env.platform === 'android' || env.phone)) && room >= (metaOf(c.kind).columnMin ?? CONSOLE_COLUMN_MIN);
    const d = attached.find((a) => a.slot === 'details');
    const taken = docked && c ? consoleTaken(c, room, metaOf) : 0;
    const details = !!d && room - taken - (metaOf(d.kind).columnWidth ?? DETAILS_COLUMN_WIDTH) >= 0;
    return { details, console: docked };
}

/** What the docked console takes of the room, 0 when it is not docked: `DialogEnv.taken`. */
export function slotsTaken(
    attached: readonly AttachedColumn[],
    room: number,
    metaOf: (kind: string) => DialogMeta = dialogMeta,
    env?: Pick<DialogEnv, 'platform' | 'phone'>,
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

/** The environment as the page is now: the platform, the window, the room the shell measured, the settings. */
export function readEnv(store?: EnvSource | null): DialogEnv {
    const platform = currentPlatform();
    const phone = phoneNow();
    const room = store?.ui?.room ?? Infinity;
    const pane = store?.settings.get(DETAILS_PANE, 'modal');
    return {
        platform,
        width: typeof innerWidth === 'number' ? innerWidth : Infinity,
        phone,
        room,
        taken: store?.ui ? slotsTaken(store.ui.state.attached, room, dialogMeta, { platform, phone }) : 0,
        settings: { detailsPane: pane === 'sidebar' ? 'sidebar' : 'modal', dialogMode: 'auto' },
    };
}
