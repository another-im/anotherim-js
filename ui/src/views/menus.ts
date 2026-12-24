import { html, nothing, type TemplateResult } from 'lit';
import type { Store } from '../state/store.js';
import type { MenuItem, MenuSpec } from '../state/ui.js';
import type { ChatEntry, Message } from '../protocol/model.js';
import { icon } from './icon.js';
import { countText } from './badge.js';

/**
 * The popup menus, assembled from what each feature contributes.
 *
 * A menu is not one component's to write: the chat-row menu has entries from
 * the roster, bookmarks, calls and avatars, as `ChatRowMenu.qml` does. So a
 * feature adds its entries from its own module (`contribute`) and whoever
 * opens a menu names it and hands over the context (`openMenu`). Entries sort
 * by `order`, and a contributor returns nothing for a context it has no
 * business in -- a room gets no "Start call". `contact-info` is the More
 * tile's of contact info (contact-info.ts), about any person, oneself too.
 */

/** Where in a bubble a message menu was opened: a file by its index, or the words. */
export interface MenuScope {
    file?: number;
    text?: boolean;
}

/** What each menu is opened about. */
export interface MenuContexts {
    /** The list header's pencil (chat-list.ts): New chat, then the ways to find or make one. */
    compose: Record<string, never>;
    /**
     * What the app adds at the end of its own items (account-menu.ts
     * `appMenuItems`: the aux account menu's),
     * after New window: Install app (900).
     */
    settings: Record<string, never>;
    /** A row of the chat list. */
    'chat-row': { acc: string; chat: ChatEntry };
    /** The open chat's header overflow. */
    'chat-header': { acc: string; chat: ChatEntry };
    /**
     * A message bubble; `link` the href of the link in it the menu was
     * opened on (a right-click or long press on it), for "Copy link".
     * Where in the bubble it was opened: `file` the index of
     * the attachment pressed, whose menu it is then (its Copy image, Save…,
     * Copy URL and Delete from cache beside the message's actions, no other
     * file's); `text` the words, whose menu has their copies and no file's
     * items. Neither: the message's own menu, which names no one file of
     * several.
     */
    /**
     * A bubble's menu; `thread` when the bubble is in the thread pane
     * (thread-pane.ts), whose Reply answers in the thread and which has no
     * Select (picking is the timeline's) nor its own Open thread.
     */
    message: { acc: string; chat: ChatEntry; message: Message; link?: string; file?: number; text?: boolean; thread?: boolean };
    /** Our own message that did not go out: a short menu of its own, in place of `message`'s. */
    'failed-message': { acc: string; chat: ChatEntry; message: Message };
    /** A room message folded because its sender is hidden (hide-sender.ts): Show and Stop hiding, in place of `message`'s. */
    'hidden-message': { acc: string; chat: ChatEntry; message: Message };
    /**
     * The composer's paperclip (attach-menu.ts): File, and what a chat can
     * carry besides (a place, a contact); `pickFiles` opens
     * the file picker.
     */
    attach: { acc: string; chat: ChatEntry; pickFiles: () => void };
    /**
     * Contact info's More tile: `kind` says whom it is about (contact-info.ts
     * ContactKind), `chat` their chat row if there is one, `address` the
     * bare JID to copy or share ('' for a room member the room hides).
     */
    'contact-info': {
        acc: string;
        jid: string;
        chat: ChatEntry | null;
        kind: 'self' | 'contact' | 'stranger' | 'occupant';
        address: string;
    };
}

export type MenuName = keyof MenuContexts;

type Contributor<N extends MenuName> = (ctx: MenuContexts[N], store: Store) => Array<MenuItem | false | null | undefined>;

const contributors: { [N in MenuName]?: Array<{ order: number; fn: Contributor<N>; group?: string }> } = {};

/**
 * Add entries to a menu at `order`. A contributor may name the `group` its
 * entries belong to (the chat row's groups): the first entry of a
 * group gets the line over it, whoever contributes it, so a group stays one
 * whichever of its entries a chat has. Without one, the entries draw their
 * own lines (`separator`).
 */
export function contribute<N extends MenuName>(menu: N, order: number, fn: Contributor<N>, group?: string): void {
    const list = (contributors[menu] ??= []) as Array<{ order: number; fn: Contributor<N>; group?: string }>;
    list.push({ order, fn, ...(group ? { group } : {}) });
    list.sort((a, b) => a.order - b.order);
}

/** The items a menu would show, for tests and for callers that draw their own. */
export function menuItems<N extends MenuName>(menu: N, ctx: MenuContexts[N], store: Store): MenuItem[] {
    const list = (contributors[menu] ?? []) as Array<{ order: number; fn: Contributor<N>; group?: string }>;
    const out: MenuItem[] = [];
    let last: string | undefined;
    for (const { fn, group } of list) {
        try {
            for (const i of fn(ctx, store)) {
                if (!i) continue;
                out.push(group && out.length > 0 && last !== group ? { ...i, separator: true } : i);
                last = group;
            }
        } catch (err) {
            console.error(`anotherim: a ${menu} menu contributor threw`, err);
        }
    }
    return out;
}

/** Open a menu at a point (a click's clientX/clientY). */
export function openMenu<N extends MenuName>(
    store: Store,
    menu: N,
    ctx: MenuContexts[N],
    at: { x: number; y: number; above?: number },
    extra: Partial<Pick<MenuSpec, 'title' | 'address' | 'subtitle' | 'quick'>> = {},
): void {
    store.ui.menu({ x: at.x, y: at.y, ...(at.above === undefined ? {} : { above: at.above }), items: menuItems(menu, ctx, store), ...extra });
}

/**
 * Where a menu opened from a button (not a pointer) should appear: under it,
 * or above it near the bottom edge; `end`: its right edge at the button's.
 */
export function below(el: Element, o: { end?: boolean } = {}): { x: number; y: number; above: number } {
    const r = el.getBoundingClientRect();
    return { x: o.end ? Math.max(0, r.right - 240) : r.left, y: r.bottom + 4, above: r.top - 4 };
}

/**
 * What a menu item's button holds, in the popup menu (overlays.ts) and the
 * drawer (drawer.ts) alike: the glyph or account picture, the label (over a
 * dim second line), then the trail, the count, the tick and the chevron.
 */
export function menuItemBody(i: MenuItem, size = 18): TemplateResult {
    return html`${i.avatar
            ? html`<span class="icon-slot avatar"
                  ><aim-avatar style="--size:28px" .acc=${i.avatar.acc} .jid=${i.avatar.jid} .name=${i.avatar.name}></aim-avatar
                  >${i.dot !== undefined ? html`<span class="dot dot--${i.dot || 'idle'}"></span>` : nothing}</span
              >`
            : html`<span class="icon-slot">${i.back ? icon('chevronLeft', size) : i.icon ? icon(i.icon, size) : nothing}</span>`}
        ${i.subtitle
            ? html`<span class="label two"><span class="line1">${i.label}</span><span class="line2${i.whole ? ' whole' : ''}">${i.subtitle}</span></span>`
            : html`<span class="label">${i.label}</span>`}
        ${i.trail ? html`<span class="trail">${i.trail}</span>` : nothing}
        ${i.badge ? html`<span class="badge" title=${i.badge >= 1000 ? String(i.badge) : nothing}>${countText(i.badge)}</span>` : nothing}
        ${i.checked ? html`<span class="checked">${icon('check', size)}</span>` : nothing}
        ${i.more ? html`<span class="more-mark">${icon('chevronRight', size)}</span>` : nothing}`;
}

/** Up and Down walk `items` round the ends, Home and End go to the first and the last; true when the key was one of them. */
export function stepFocus(e: KeyboardEvent, items: HTMLElement[], active: Element | null): boolean {
    if (!items.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return false;
    e.preventDefault();
    const at = items.indexOf(active as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (at + 1) % items.length : at <= 0 ? items.length - 1 : at - 1;
    items[next]!.focus();
    return true;
}
