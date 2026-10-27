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
import { t } from '../i18n/index.js';
import { copyText } from './clipboard.js';
import type { IconName } from '../views/icon.js';

export interface SheetSpec {
    kind: string;
    /** Whatever that kind's renderer takes; the registry types it per kind. */
    props: Record<string, unknown>;
    /** Stable across re-renders, so a sheet keeps its own element and state. */
    id: number;
}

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
    /**
     * A dot on the picture's corner in the tone of a presence or a
     * connection (chat-list.ts's state--good/busy/bad/idle): each account's
     * in the account menu.
     */
    dot?: '' | 'good' | 'recent' | 'busy' | 'bad' | 'idle';
    /** The item opens another menu (the account menu's More): a chevron at the end. */
    more?: boolean;
    /**
     * A menu of its own, in this menu's place, on a right-click, a long
     * press or the context-menu key: an account's "Open in this window" and
     * "Open in new window" in the account menu.
     */
    context?: MenuItem[];
    run: () => void;
}

export interface MenuSpec {
    /** Page coordinates the menu opens at (a click's clientX/Y). */
    x: number;
    y: number;
    items: MenuItem[];
    /** A title line over the items, as ChatRowMenu.qml has. */
    title?: string;
    subtitle?: string;
    /** Emoji shown as a quick bar above the items (the reaction bar). */
    quick?: { emoji: string[]; mine: string[]; pick: (emoji: string) => void };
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
          /** A second way forward beside the confirm button (`Ui.choose`), and what it does. */
          alternate?: string;
          onAlternate?: () => void;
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
          /**
           * Whose the text is, read-only beside the field, with the field's
           * label shown (a contact's name over their address: state/contact-name.ts).
           */
          address?: string;
          resolve: (value: string | null) => void;
      };

export interface UiState {
    sheets: SheetSpec[];
    menu: MenuSpec | null;
    dialog: DialogSpec | null;
    toast: string;
}

type Listener = (s: UiState) => void;

export class Ui {
    #state: UiState = { sheets: [], menu: null, dialog: null, toast: '' };
    #listeners = new Set<Listener>();
    #seq = 0;
    #backSteps = new Map<number, () => boolean>();
    #toastTimer: ReturnType<typeof setTimeout> | undefined;

    get state(): UiState {
        return this.#state;
    }

    /**
     * A modal the shell draws itself, outside `sheets`: the add-account
     * sheet (app-shell.ts). Keys typed while it is up are its, never the
     * open chat's composer behind it (#36).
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
        if (target === undefined || !sheets.some((s) => s.id === target)) return false;
        if (this.#backSteps.get(target)?.()) return true;
        this.close(target);
        return true;
    }

    /** Close every sheet of one kind (a flow that finished, say). */
    closeKind(kind: string): void {
        this.#patch({ sheets: this.#state.sheets.filter((s) => s.kind !== kind) });
    }

    closeAll(): void {
        this.#patch({ sheets: [], menu: null });
    }

    /** Open a popup menu at a point. An empty list opens nothing. */
    menu(spec: Omit<MenuSpec, 'items'> & { items: Array<MenuItem | false | null | undefined> }): void {
        const items = spec.items.filter((i): i is MenuItem => !!i);
        if (!items.length && !spec.quick) return;
        this.#patch({ menu: { ...spec, items } });
    }

    closeMenu(): void {
        if (this.#state.menu) this.#patch({ menu: null });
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
    choose(opts: { title: string; text?: string; confirm: string; alternate: string }): Promise<'confirm' | 'alternate' | null> {
        return new Promise((resolve) => {
            this.#cancelDialog();
            this.#patch({
                menu: null,
                dialog: {
                    type: 'confirm',
                    title: opts.title,
                    text: opts.text,
                    confirm: opts.confirm,
                    alternate: opts.alternate,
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
        address?: string;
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
                    address: opts.address,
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

    /** Copy to the clipboard and say so, as `CopiedNotice.qml` does. */
    async copy(text: string, what = t('Copied')): Promise<void> {
        this.toast((await copyText(text)) ? what : t('Could not copy'));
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
