/**
 * What is drawn over the panes: sheets, one popup menu, one dialog, one toast.
 *
 * The Qt client opens a window or a `SheetDialog` for each of these; a page
 * has one window, so they stack here instead and `<aim-overlays>` draws them.
 * Kept apart from `AppState` because none of it is backend state, and so that
 * a view can open a sheet without the store having heard of that sheet.
 *
 * A sheet is named by `kind`, and what a kind draws is registered by the view
 * that owns it (`views/sheets/registry.ts`), so adding one touches no file
 * here.
 */
import { androidShell } from './android-shell.js';
import { t } from '../i18n/index.js';
import { copyText } from './clipboard.js';
import type { IconName } from '../views/icon.js';
import {
    ATTACHED_SLOTS,
    boundToChat,
    dialogMeta,
    dialogMode,
    readEnv,
    slotVisible,
    slotsTaken,
    type AttachedSlot,
    type DialogEnv,
    type DialogMode,
    type DialogSubjectContext,
} from './dialogs.js';

export interface SheetSpec {
    kind: string;
    /** Whatever that kind's renderer takes; the registry types it per kind. */
    props: Record<string, unknown>;
    /** Stable across re-renders, so a sheet keeps its own element and state. */
    id: number;
}

/**
 * A dialog drawn as a column beside the chat rather than over the window
 * (state/dialogs.ts): the details column, the docked XML console. At most
 * one per slot.
 */
export interface AttachedSpec {
    kind: string;
    props: Record<string, unknown>;
    /** Stable while the slot keeps the same kind and props, so the column keeps its element. */
    id: number;
    slot: AttachedSlot;
    /** The column's width now, when it is not the meta's: the console's, as dragged (`setColumnWidth`). */
    columnWidth?: number;
}

/** What `Ui.show` asks: the mode for a kind opened with these props. The test seam (`usePolicy`). */
export type DialogPolicy = (kind: string, props: Record<string, unknown>) => DialogMode;

/** What the policy is told of the page now: the environment and the open conversation (`useEnv`). */
export type UiEnv = DialogEnv & DialogSubjectContext;

export interface MenuItem {
    label: string;
    /** An icon name from views/icon.ts (icons.ts, icons-extra.ts); every item has one. */
    icon?: IconName;
    danger?: boolean;
    disabled?: boolean;
    /** A line above this item. */
    separator?: boolean;
    /**
     * One of a set of choices, as the padlock's encryption modes: true marks
     * the one in force (a check at the end), false one that is not; absent
     * for a plain command.
     */
    checked?: boolean;
    /** `checked` is a switch of its own (a menuitemcheckbox), not one of a set of choices. */
    toggle?: boolean;
    /** The menu stays up when it is picked: `run` draws it again as it now is (the padlock's switches). */
    stay?: boolean;
    /** Under the item above it, set in and slid out as it appears (the padlock's OMEMO versions). */
    sub?: boolean;
    /**
     * Drawn in the icon's place, larger: an account's picture, as the
     * account menu lists the accounts Telegram's way.
     */
    avatar?: { acc: string; jid: string; name: string };
    /** A count at the end, as the unread messages of an account not in front. */
    badge?: number;
    /** A second, dim line under the label: an account's presence or connection, in the account menu. */
    subtitle?: string;
    /** The second line wraps to be read whole, where it says something of its own rather than a status. */
    whole?: boolean;
    /** A hover's tip on the item: what its lines leave out (Send as's whole address). */
    tip?: string;
    /** A ring round the item's picture, this colour (an account's, Send as). */
    ring?: string;
    /** A bigger picture (40 px) and a taller row, its two lines cut with "…" (Send as, as Telegram's list). */
    large?: boolean;
    /** Greyed but still picked: 1 a little (a tap does more than it says, a room to join), 2 quite (refused). */
    dim?: 1 | 2;
    /** Dim words at the end: when a room's reader read the message (room-views.ts). */
    trail?: string;
    /**
     * A dot on the picture's corner in the tone of a presence or a
     * connection (chat-list.ts's state--good/busy/bad/idle): each account's
     * in the account menu.
     */
    dot?: '' | 'good' | 'free' | 'recent' | 'busy' | 'xa' | 'bad' | 'idle';
    /** The item opens another menu (the account menu's More): a chevron at the end. */
    more?: boolean;
    /**
     * The items `more` opens, where a view draws them itself rather than
     * `run` drawing them in a menu's place (the drawer's Account ›).
     */
    submenu?: MenuItem[];
    /**
     * The item goes back to the menu this one was drawn in place of (Change
     * account's Back): a chevron at the start, and the Left arrow key (Right
     * in a right-to-left page) picks it from anywhere in the menu.
     */
    back?: boolean;
    /**
     * A menu of its own, in this menu's place, on a right-click, a long
     * press or the context-menu key: an account's "Open in this window" and
     * "Open in new window" in the account menu, every kind of secret chat
     * under "Start secret chat" (secret-chats.ts).
     */
    context?: MenuItem[];
    /**
     * Drawn as `disabled` is, and a click runs nothing, yet still a button:
     * its `context` menu opens on a right click, a long press or the
     * context-menu key ("Start secret chat" with a contact who can take no
     * kind of it: the kinds' menu says why). Without a `context` a click
     * puts the menu away, as a picked item does; its `subtitle` (why)
     * wraps inside the menu.
     */
    inactive?: boolean;
    run: () => void;
}

/**
 * A line under a menu's items, the last, that opens more (the views of our room
 * message, views/room-views.ts): the read pair, its words, a few faces.
 */
export interface MenuHead {
    label: string;
    /** What a screen reader hears for it ("Read by 3 people"). */
    aria: string;
    faces: Array<{ acc: string; jid: string; name: string }>;
    /**
     * A tap on it: the menu turns into what it opens, in its own place (no
     * second menu), `at` the menu's top-left corner,
     * and `back` draws the menu as it was.
     */
    run: (at: { x: number; y: number }, back: () => void) => void;
}

export interface MenuSpec {
    /** Page coordinates the menu opens at (a click's clientX/Y). */
    x: number;
    y: number;
    /** Opens upwards: `y` is where its foot goes (a menu from a button at the bottom, the list's floating pencil). */
    up?: boolean;
    /** With `up`: never taller than the room above `y`, scrolling past it, so it never covers what it opened from. */
    keepAbove?: boolean;
    /**
     * A search over the items, this its placeholder: a magnifier at the title's end opens the field, and
     * what is typed keeps the items whose label or subtitle hold it.
     */
    search?: string;
    /**
     * A menu under a button (`y` its bottom): the button's top, where the
     * menu's foot goes when it does not fit below and there is more room
     * above (state/scale.ts `placeInside`), so it never covers the button.
     */
    above?: number;
    items: MenuItem[];
    /** A title line over the items, as ChatRowMenu.qml has. */
    title?: string;
    /** The title in small dim capitals, as Telegram's "SEND MESSAGE AS..." (Send as). */
    caps?: boolean;
    /** An address under the title, copied on a click (the chat row's). */
    address?: string;
    subtitle?: string;
    /**
     * Open with the title alone when no item is left: what the padlock of a
     * chat with no encryption and nothing to start says ("Not end-to-end
     * encrypted"). Without it an empty list opens nothing.
     */
    titleOnly?: boolean;
    /**
     * Emoji shown as a quick bar above the items (the reaction bar), five
     * at a time, the rest a sideways scroll away; `more`, when given, ends
     * it with a "+" outside the scroll for any other emoji (the reaction picker).
     */
    quick?: { emoji: string[]; mine: string[]; pick: (emoji: string) => void; more?: () => void };
    /** A line under the items, the menu's last (a separator over it): a message's views. */
    head?: MenuHead;
    /**
     * The cascading submenu open beside item `index` (a desktop's, `openSubmenu`):
     * the items that item's `more` opens. A phone draws them in the menu's place instead.
     */
    child?: { index: number; items: MenuItem[] };
}

export type DialogSpec =
    | {
          type: 'confirm';
          title: string;
          text?: string;
          confirm: string;
          danger?: boolean;
          /** Cancel has the focus, so Enter does not do what cannot be undone. */
          safeFocus?: boolean;
          /** Items under the text, drawn as a list: what a destructive confirm takes away. */
          list?: string[];
          /** A paragraph after the list. */
          note?: string;
          /**
           * The confirm button stays disabled until this exact phrase (trimmed,
           * case as given) is typed in a field above the buttons: for what
           * cannot be undone and must not be a reflex.
           */
          typePhrase?: string;
          /**
           * Items to tick under the text (`Ui.confirmChecks`), each on to
           * start with; the confirm button stays disabled while none is.
           * The dialog flips `on` as the user ticks.
           */
          checks?: { label: string; sub?: string; on: boolean }[];
          /**
           * One box to tick under the text (`Ui.confirmOption`), off to
           * start with and never holding the confirm button back; the
           * dialog flips `on` as the user ticks.
           */
          option?: { label: string; sub?: string; on: boolean };
          /** The Cancel button's words where they are not Cancel ("Later"). */
          cancel?: string;
          /** A second way forward beside the confirm button (`Ui.choose`), and what it does. */
          alternate?: string;
          onAlternate?: () => void;
          /** The two ways are the whole answer: no Cancel button beside them (the X and Esc still close it). */
          noCancel?: boolean;
          resolve: (ok: boolean) => void;
      }
    | {
          type: 'prompt';
          title: string;
          text?: string;
          label: string;
          value: string;
          confirm: string;
          placeholder?: string;
          /** The confirm button is destructive (a ban): drawn red. */
          danger?: boolean;
          /** The answer is a password: the field hides it. */
          secret?: boolean;
          /**
           * Whose the text is, read-only beside the field, with the field's
           * label shown (a contact's name over their address: state/contact-name.ts).
           */
          address?: string;
          /** A warning under the field for what is typed ('' for none): it does not stop the answer. */
          hint?: (value: string) => string;
          /** The answer cannot be empty: the confirm button is disabled, and Enter does nothing, while the field is blank. */
          required?: boolean;
          resolve: (value: string | null) => void;
      };

export interface UiState {
    sheets: SheetSpec[];
    /** The dialogs drawn beside the chat, in slot order (details, then console). `closeAll` leaves them. */
    attached: AttachedSpec[];
    menu: MenuSpec | null;
    dialog: DialogSpec | null;
    toast: string;
}

type Listener = (s: UiState) => void;

export class Ui {
    #state: UiState = { sheets: [], attached: [], menu: null, dialog: null, toast: '' };
    #listeners = new Set<Listener>();
    #seq = 0;
    #backSteps = new Map<number, () => boolean>();
    #toastTimer: ReturnType<typeof setTimeout> | undefined;
    /** Free px at the right edge, as the shell last measured (`setRoom`); Infinity until it has. */
    #room = Infinity;
    #policy: DialogPolicy | null = null;
    #env: (() => UiEnv) | null = null;

    get state(): UiState {
        return this.#state;
    }

    /**
     * A modal the shell draws itself, outside `sheets`: the add-account
     * sheet (app-shell.ts). Keys typed while it is up are its, never the
     * open chat's composer behind it.
     */
    shellModal = false;

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /**
     * Open a sheet on top of whatever is open. A kind that is already open
     * with the same props is brought to the top instead of opened twice, which
     * is `AppWindows.qml`'s single-instance rule for settings and details.
     */
    open(kind: string, props: Record<string, unknown> = {}): void {
        const same = this.#state.sheets.find((s) => s.kind === kind && shallowEqual(s.props, props));
        const rest = this.#state.sheets.filter((s) => s !== same);
        const sheet = same ?? { kind, props, id: ++this.#seq };
        this.#patch({ sheets: [...rest, sheet], menu: null });
    }

    /** Close the top sheet, or the one with this id. */
    close(id?: number): void {
        const sheets = this.#state.sheets;
        if (!sheets.length) return;
        const drop = id ?? sheets[sheets.length - 1]!.id;
        this.#patch({ sheets: sheets.filter((s) => s.id !== drop) });
    }

    /**
     * A sheet with pages of its own (the preferences' categories) answers a
     * step back with its page before it is closed: `step` goes back one page
     * and says so, or returns false on its first page. Registered by the
     * sheet's element under its id; returns the unregistration.
     */
    onBack(id: number, step: () => boolean): () => void {
        this.#backSteps.set(id, step);
        return () => {
            if (this.#backSteps.get(id) === step) this.#backSteps.delete(id);
        };
    }

    /**
     * One step back in the top sheet, or the one with this id -- what Esc and
     * the Android back gesture do: a page of its own back if it has one,
     * else the sheet closes. False when there was no such sheet.
     */
    back(id?: number): boolean {
        const sheets = this.#state.sheets;
        const target = id ?? sheets[sheets.length - 1]?.id;
        // A column beside the chat (or that column drawn over the window
        // without room) steps back the same way: its own page, else away.
        if (id !== undefined && this.#state.attached.some((a) => a.id === id)) {
            if (this.#backSteps.get(id)?.()) return true;
            this.detach(id);
            return true;
        }
        if (target === undefined || !sheets.some((s) => s.id === target)) return false;
        if (this.#backSteps.get(target)?.()) return true;
        this.close(target);
        return true;
    }

    /**
     * Open a dialog where it belongs now: beside the chat when its kind can
     * be and the policy says so (state/dialogs.ts `dialogMode`), else as a
     * sheet, as `open`. Says which it did. Every opener of a kind that can
     * be beside the chat comes here (0.8); one that calls `open` gets a
     * sheet always. Shown again while it is up -- beside the chat or as
     * the sheet -- it is not opened twice.
     */
    show(kind: string, props: Record<string, unknown> = {}): DialogMode {
        const up = this.#state.attached.find((a) => a.kind === kind && shallowEqual(a.props, props));
        if (up) return 'attached';
        const mode = this.#policy ? this.#policy(kind, props) : this.#defaultPolicy(kind, props);
        if (mode === 'attached' && dialogMeta(kind).slot) {
            this.attach(kind, props);
            return 'attached';
        }
        // 'window' is never the policy's: a kind's own Pop out opens one.
        this.open(kind, props);
        return 'modal';
    }

    /** Ask `fn` instead of `dialogMode` which mode `show` takes (tests, 0.8's switch); null puts the default back. */
    usePolicy(fn: DialogPolicy | null): void {
        this.#policy = fn;
    }

    /**
     * What the default policy is told of the page: the shell gives the
     * store's view (its settings, the open chat); without it, the window as
     * it is now, the preferences at their defaults and no chat open.
     */
    useEnv(fn: (() => UiEnv) | null): void {
        this.#env = fn;
    }

    /** The environment `show` asks the default policy with (`useEnv`, else the window and this Ui's room). */
    env(): UiEnv {
        if (this.#env) return this.#env();
        return { ...readEnv({ settings: { get: (_k: string, d = '') => d }, ui: this }), openChat: '', activeAccount: '' };
    }

    #defaultPolicy(kind: string, props: Record<string, unknown>): DialogMode {
        const env = this.env();
        return dialogMode(kind, dialogMeta(kind), props, env, env);
    }

    /**
     * Put a dialog beside the chat in its kind's slot (or `slot`), replacing
     * whatever was there: one column per slot. The same kind with the same
     * props keeps its id, and so its element.
     */
    attach(kind: string, props: Record<string, unknown> = {}, slot?: AttachedSlot): AttachedSpec {
        const where = slot ?? dialogMeta(kind).slot;
        if (!where) throw new Error(`anotherim: "${kind}" has no attached slot`);
        const was = this.#state.attached.find((a) => a.slot === where);
        if (was && was.kind === kind && shallowEqual(was.props, props)) return was;
        const spec: AttachedSpec = { kind, props, id: ++this.#seq, slot: where };
        const attached = [...this.#state.attached.filter((a) => a.slot !== where), spec];
        attached.sort((a, b) => ATTACHED_SLOTS.indexOf(a.slot) - ATTACHED_SLOTS.indexOf(b.slot));
        this.#patch({ attached });
        return spec;
    }

    /**
     * Another chat, or another account, came to the front: the chat-bound
     * companions beside the chat (state/dialogs.ts `chatBound`: threads,
     * media, OMEMO keys) that are not that chat's go
     * away, the one rule for all of them, so none goes on listing, or
     * acting on, a chat that is no longer on screen. The details column
     * follows the open chat on its own.
     */
    chatChanged(acc: string, jid: string): void {
        const attached = this.#state.attached.filter((a) => !dialogMeta(a.kind).chatBound || boundToChat(a.props, acc, jid));
        if (attached.length !== this.#state.attached.length) this.#patch({ attached });
    }

    /** Put a column away: the one in this slot, or the one with this id. */
    detach(slotOrId: AttachedSlot | number): void {
        const attached = this.#state.attached.filter((a) => (typeof slotOrId === 'number' ? a.id !== slotOrId : a.slot !== slotOrId));
        if (attached.length !== this.#state.attached.length) this.#patch({ attached });
    }

    /** The column in a slot, if one is attached there (shown or waiting for room). */
    attached(slot: AttachedSlot): AttachedSpec | undefined {
        return this.#state.attached.find((a) => a.slot === slot);
    }

    /** A column's width now (the console's, as dragged), which the room arithmetic counts. */
    setColumnWidth(slot: AttachedSlot, px: number): void {
        const was = this.attached(slot);
        if (!was || was.columnWidth === px) return;
        this.#patch({ attached: this.#state.attached.map((a) => (a === was ? { ...a, columnWidth: px } : a)) });
    }

    /** The free px at the right edge with the chat kept at its narrowest, as the shell last measured it. */
    get room(): number {
        return this.#room;
    }

    /** The shell's measure (`room`); every column's visibility is asked again. */
    setRoom(px: number): void {
        if (px === this.#room) return;
        this.#room = px;
        this.#patch({});
    }

    /**
     * Something the policy reads besides the room changed (Preferences'
     * `dialog_mode`): every column's visibility is asked again, so a column
     * goes over the window or comes back beside the chat at once.
     */
    envChanged(): void {
        this.#patch({});
    }

    /**
     * Whether the column in a slot is on screen: attached, and room for it
     * (state/dialogs.ts `slotVisible`). Up without room the details column
     * waits out of sight and the console is drawn over the window.
     */
    visible(slot: AttachedSlot): boolean {
        const env = this.env();
        return slotVisible(this.#state.attached, this.#room, dialogMeta, env)[slot];
    }

    /** What the docked console takes of the room now, 0 when it is not docked (`DialogEnv.taken`). */
    taken(): number {
        return slotsTaken(this.#state.attached, this.#room, dialogMeta, this.env());
    }

    /** Whether a sheet of this kind is open (with these props, when given). */
    isModal(kind: string, props?: Record<string, unknown>): boolean {
        return this.#state.sheets.some((s) => s.kind === kind && (!props || shallowEqual(s.props, props)));
    }

    /** Close every sheet of one kind (a flow that finished, say). */
    closeKind(kind: string): void {
        this.#patch({ sheets: this.#state.sheets.filter((s) => s.kind !== kind) });
    }

    closeAll(): void {
        this.#patch({ sheets: [], menu: null });
    }

    /** Open a popup menu at a point. An empty list opens nothing, unless `titleOnly` asks for the title alone. */
    menu(spec: Omit<MenuSpec, 'items'> & { items: Array<MenuItem | false | null | undefined> }): void {
        const items = spec.items.filter((i): i is MenuItem => !!i);
        if (this.#into) {
            this.#into(items);
            return;
        }
        if (!items.length && !spec.quick && !(spec.titleOnly && spec.title)) return;
        this.#patch({ menu: { ...spec, items } });
    }

    closeMenu(): void {
        if (this.#state.menu) this.#patch({ menu: null });
    }

    /**
     * The open menu's point or head changed in place, its items the same
     * array: the focus stays, and whoever knows the menu by its items (its
     * following its message, menu-follow.ts; its readers' row coming late,
     * room-views.ts) still does.
     */
    amendMenu(patch: Partial<Pick<MenuSpec, 'x' | 'y' | 'head'>>): void {
        const m = this.#state.menu;
        if (m) this.#patch({ menu: { ...m, ...patch } });
    }

    /** While a `more` item runs for a cascading submenu: where the menu it draws goes, in place of the menu's. */
    #into: ((items: MenuItem[]) => void) | null = null;

    /** The items `run` draws as a menu (its Back rows left out: the submenu has its parent beside it), or null when it draws none. */
    #captured(run: () => void): MenuItem[] | null {
        let got: MenuItem[] | null = null;
        const was = this.#into;
        this.#into = (items) => {
            got = items.filter((i) => !i.back);
        };
        try {
            run();
        } finally {
            this.#into = was;
        }
        return got;
    }

    /**
     * Open the cascading submenu of the menu's item `index` (an item with
     * `more`) beside it: what its `run` would draw in the menu's place, run
     * now with that drawing taken for the submenu. False when it is no
     * such item or drew no items (the menu is left as it was).
     */
    openSubmenu(index: number): boolean {
        const m = this.#state.menu;
        const item = m?.items[index];
        if (!m || !item?.more || item.disabled || item.inactive) return false;
        if (m.child?.index === index) return true;
        const items = this.#captured(() => item.run());
        // The run may have put the menu away or opened another (a sheet, a dialog).
        const now = this.#state.menu;
        if (!now || !items?.length) return false;
        this.#patch({ menu: { ...now, child: { index, items } } });
        return true;
    }

    closeSubmenu(): void {
        const m = this.#state.menu;
        if (!m?.child) return;
        const { child: _, ...rest } = m;
        this.#patch({ menu: rest });
    }

    /**
     * An item of the open submenu picked: the menu goes, as any pick
     * puts it away, unless the item `stay`s, when what its run draws again
     * (a tick set) is the submenu's new items.
     */
    pickInSubmenu(item: MenuItem): void {
        if (item.disabled || item.inactive) {
            if (item.inactive && !item.context) this.closeMenu();
            return;
        }
        if (!item.stay) {
            this.closeMenu();
            item.run();
            return;
        }
        const items = this.#captured(() => item.run());
        const m = this.#state.menu;
        if (!m?.child) return;
        if (items?.length) this.#patch({ menu: { ...m, child: { index: m.child.index, items } } });
    }

    /**
     * Ask a yes/no question; resolves false on cancel or Esc. With
     * `typePhrase` the yes waits for that phrase to be typed.
     */
    confirm(opts: {
        title: string;
        text?: string;
        list?: string[];
        note?: string;
        typePhrase?: string;
        confirm?: string;
        cancel?: string;
        danger?: boolean;
        safeFocus?: boolean;
    }): Promise<boolean> {
        return new Promise((resolve) => {
            this.#cancelDialog();
            this.#patch({
                menu: null,
                dialog: {
                    type: 'confirm',
                    title: opts.title,
                    text: opts.text,
                    list: opts.list,
                    note: opts.note,
                    typePhrase: opts.typePhrase,
                    confirm: opts.confirm ?? 'OK',
                    ...(opts.cancel ? { cancel: opts.cancel } : {}),
                    danger: opts.danger,
                    safeFocus: opts.safeFocus,
                    resolve: (ok) => {
                        this.#patch({ dialog: null });
                        resolve(ok);
                    },
                },
            });
        });
    }

    /**
     * Ask a yes/no question over a list of items to tick, every one ticked
     * to start with: resolves with the indexes still ticked on yes, null on
     * cancel or Esc (what "Remove unused devices…" asks).
     */
    confirmChecks(opts: {
        title: string;
        text?: string;
        items: { label: string; sub?: string }[];
        confirm: string;
        danger?: boolean;
    }): Promise<number[] | null> {
        return new Promise((resolve) => {
            this.#cancelDialog();
            const checks = opts.items.map((i) => ({ ...i, on: true }));
            this.#patch({
                menu: null,
                dialog: {
                    type: 'confirm',
                    title: opts.title,
                    text: opts.text,
                    checks,
                    confirm: opts.confirm,
                    danger: opts.danger,
                    safeFocus: true,
                    resolve: (ok) => {
                        this.#patch({ dialog: null });
                        resolve(ok ? checks.flatMap((c, i) => (c.on ? [i] : [])) : null);
                    },
                },
            });
        });
    }

    /**
     * Ask a yes/no question with one box to tick beside it, off to start
     * with (Block…'s "Report this XMPP address for spamming", as
     * Conversations asks it): resolves with whether the box was ticked on
     * yes, null on cancel or Esc.
     */
    confirmOption(opts: {
        title: string;
        text?: string;
        option: { label: string; sub?: string };
        confirm: string;
        danger?: boolean;
    }): Promise<{ checked: boolean } | null> {
        return new Promise((resolve) => {
            this.#cancelDialog();
            const option = { ...opts.option, on: false };
            this.#patch({
                menu: null,
                dialog: {
                    type: 'confirm',
                    title: opts.title,
                    text: opts.text,
                    option,
                    confirm: opts.confirm,
                    danger: opts.danger,
                    resolve: (ok) => {
                        this.#patch({ dialog: null });
                        resolve(ok ? { checked: option.on } : null);
                    },
                },
            });
        });
    }

    /**
     * Ask which of two ways to go: `'confirm'` for the default button,
     * `'alternate'` for the one beside it, null on cancel or Esc.
     */
    choose(opts: { title: string; text?: string; confirm: string; alternate: string; danger?: boolean; noCancel?: boolean }): Promise<'confirm' | 'alternate' | null> {
        return new Promise((resolve) => {
            this.#cancelDialog();
            this.#patch({
                menu: null,
                dialog: {
                    type: 'confirm',
                    title: opts.title,
                    text: opts.text,
                    confirm: opts.confirm,
                    danger: opts.danger,
                    alternate: opts.alternate,
                    noCancel: opts.noCancel,
                    onAlternate: () => {
                        this.#patch({ dialog: null });
                        resolve('alternate');
                    },
                    resolve: (ok) => {
                        this.#patch({ dialog: null });
                        resolve(ok ? 'confirm' : null);
                    },
                },
            });
        });
    }

    /** Ask for one line of text; resolves null on cancel. */
    prompt(opts: {
        title: string;
        text?: string;
        label: string;
        value?: string;
        confirm?: string;
        placeholder?: string;
        danger?: boolean;
        secret?: boolean;
        address?: string;
        hint?: (value: string) => string;
        required?: boolean;
    }): Promise<string | null> {
        return new Promise((resolve) => {
            this.#cancelDialog();
            this.#patch({
                menu: null,
                dialog: {
                    type: 'prompt',
                    title: opts.title,
                    text: opts.text,
                    label: opts.label,
                    value: opts.value ?? '',
                    confirm: opts.confirm ?? 'OK',
                    placeholder: opts.placeholder,
                    danger: opts.danger,
                    secret: opts.secret,
                    address: opts.address,
                    hint: opts.hint,
                    required: opts.required,
                    resolve: (value) => {
                        this.#patch({ dialog: null });
                        resolve(value);
                    },
                },
            });
        });
    }

    /** A short notice at the foot of the window ("Copied"), gone by itself. */
    toast(text: string, ms = 2200): void {
        clearTimeout(this.#toastTimer);
        this.#patch({ toast: text });
        this.#toastTimer = setTimeout(() => this.#patch({ toast: '' }), ms);
    }

    /**
     * `text` in the toast while `p` is out, from `after` ms on (a quick
     * answer shows nothing), gone once it settles unless another toast
     * took its place; `p` itself handed back.
     */
    toastWhile<T>(text: string, p: Promise<T>, after = 300): Promise<T> {
        let shown = false;
        const timer = setTimeout(() => {
            shown = true;
            clearTimeout(this.#toastTimer);
            this.#patch({ toast: text });
        }, after);
        const done = () => {
            clearTimeout(timer);
            if (shown && this.#state.toast === text) {
                clearTimeout(this.#toastTimer);
                this.#patch({ toast: '' });
            }
        };
        p.then(done, done);
        return p;
    }

    /** Copy to the clipboard and say so, as `CopiedNotice.qml` does. */
    async copy(text: string, what = t('Copied')): Promise<void> {
        this.toast((await copyText(text)) ? what : t('Could not copy'));
    }

    /** A secret copied: marked as one where the system has a mark for it (Android: not shown in its clipboard overlay). */
    async copySecret(text: string): Promise<void> {
        const shell = androidShell();
        if (shell?.copySensitive) {
            shell.copySensitive(text);
            this.toast(t('Copied'));
        } else await this.copy(text);
    }

    /** The dialog answered as cancelled and taken down, as its Cancel button would; false when there is none. */
    cancelDialog(): boolean {
        if (!this.#state.dialog) return false;
        this.#cancelDialog();
        this.#patch({ dialog: null });
        return true;
    }

    /** A dialog replaced by another is answered as cancelled, never left hanging. */
    #cancelDialog(): void {
        const d = this.#state.dialog;
        if (d?.type === 'confirm') d.resolve(false);
        else if (d?.type === 'prompt') d.resolve(null);
    }

    #patch(part: Partial<UiState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

function shallowEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => a[k] === b[k]);
}
