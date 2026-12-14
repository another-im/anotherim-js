import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { canOpenWindows } from '../state/windows.js';
import { undock } from '../state/undocked.js';
import { t } from '../i18n/index.js';
import { errorText } from '../state/observable.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { workspaces, wsHue, type Workspace, type WsNotify } from '../state/workspaces.js';
import { mux } from '../state/mux.js';
import { LONG_PRESS_MS } from './composer.js';
import { holdUntilLift } from './hold-until-lift.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { badge, mutedBadge, unreadBadge } from './badge.js';
import { shortcut } from './shortcuts.js';
import './avatar.js';

/**
 * The workspaces' rail, Slack's (WSP-DESIGN §5; post-beta6/slack-tabs-ref.jpg):
 * on a desk a column at the window's left edge, a tile per workspace with
 * its short name under it -- an account's and a room's their picture, one
 * of the user's its glyph in its colour -- the one in front filled, with a
 * pill at the edge; on the tile's corner the chats that wait unread (dim
 * when all are muted, "@" for a mention of us); "+" for a new one.
 * Default is one of them (state/workspaces.ts). The accounts are the
 * drawer's (views/drawer.ts), not the rail's foot.
 * On a phone (`layout="bar"`) the tiles are a bottom bar under the list,
 * out when pulled up past the list's end; on a desk the rail is there while
 * Workspaces is on, Default alone with its "+" too.
 *
 * A tile's menu (a right-click, a long press, the menu key or Shift+F10):
 * Edit workspace…, Notifications ›, Mark all read, Delete workspace… (not
 * for the last one).
 * Dragged with the mouse a tile moves in the rail. The arrows, Home and
 * End walk the tiles, Enter or Space puts one in front; Ctrl+1…9 and
 * Ctrl+Alt+↑/↓ anywhere.
 */
/** How far past the dock's edge a dragged tile has to go to come off as a window of its own. */
const TEAR_OUT_PX = 96;

@customElement('aim-workspace-rail')
export class AimWorkspaceRail extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                flex-direction: column;
                align-items: center;
                width: 72px;
                flex: 0 0 72px;
                padding: 10px 0 12px;
                box-sizing: border-box;
                background: var(--ws-rail, color-mix(in srgb, var(--background) 92%, var(--text-primary)));
                border-right: 1px solid var(--divider, transparent);
                gap: 4px;
                min-height: 0;
            }

            :host([layout='bar']) {
                flex-direction: row;
                width: auto;
                flex: 0 0 auto;
                height: 64px;
                padding: 0 6px calc(env(safe-area-inset-bottom, 0px));
                border-right: 0;
                border-top: 1px solid var(--divider, transparent);
                overflow-x: auto;
                scrollbar-width: none;
                justify-content: flex-start;
            }

            [role='tablist'] {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 6px;
                overflow-y: auto;
                scrollbar-width: none;
                min-height: 0;
                width: 100%;
                padding-top: 6px;
            }

            :host([layout='bar']) [role='tablist'] {
                flex-direction: row;
                gap: 2px;
                overflow: visible;
                width: auto;
                padding-top: 0;
            }

            .ws {
                position: relative;
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 3px;
                width: 64px;
                padding: 2px 0;
                border: 0;
                background: none;
                color: var(--text-dim);
                cursor: pointer;
                font: inherit;
            }

            :host([layout='bar']) .ws {
                width: 62px;
                flex: 0 0 62px;
                padding-top: 6px;
            }

            .tile {
                position: relative;
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                border-radius: 12px;
                font-size: 20px;
                line-height: 1;
                color: var(--hue);
                background: color-mix(in srgb, var(--hue) 16%, transparent);
                transition: background 120ms, color 120ms, border-radius 120ms;
                font-family: var(--font-symbols);
                font-variant-emoji: text;
            }

            :host([layout='bar']) .tile {
                width: 32px;
                height: 32px;
                font-size: 17px;
            }

            :host([layout='bar']) .tile:not(.pic) {
                border-radius: 10px;
            }

            .tile aim-avatar {
                --size: 40px;
            }

            :host([layout='bar']) .tile aim-avatar {
                --size: 32px;
            }

            .ws:hover .tile {
                background: color-mix(in srgb, var(--hue) 28%, transparent);
            }

            .ws[aria-selected='true'] {
                color: var(--text-primary);
            }

            /* The one in front: its colour filled in and the pill at the
               edge, no ring (the user, 2026-11-27: a round ring around a
               rounded-square tile "looks ugly"). */
            .ws[aria-selected='true'] .tile {
                background: var(--hue);
                color: #fff;
            }

            /* A picture tile is the picture's own shape: people round, rooms a
               rounded square, or the workspace's shape (workspace-appearance.ts). */
            .tile.pic {
                border-radius: var(--avatar-radius, 50%);
                background: none;
            }

            .tile.pic.room {
                border-radius: var(--avatar-radius-room, 50%);
            }

            .ws[aria-selected='true'] .tile.pic,
            .ws:hover .tile.pic {
                background: none;
            }

            /* The pill at the rail's edge, Slack's and Discord's: a stub on
               hover, the tile's height less 16px in front. */
            .ws::before {
                content: '';
                position: absolute;
                left: -4px;
                top: 18px;
                width: 4px;
                height: 8px;
                border-radius: 0 4px 4px 0;
                background: var(--text-primary);
                opacity: 0;
                transition: opacity 120ms, height 120ms, top 120ms, width 120ms, margin 120ms;
                pointer-events: none;
            }

            /* Discord's server rail: a dot of a pill for a window with
               something unread, taller on a hover, the tile's height less
               8px for the one in front. */
            .ws.unread::before {
                opacity: 1;
            }

            .ws[role='tab']:hover::before {
                top: 12px;
                height: 20px;
                opacity: 1;
            }

            .ws[aria-selected='true']::before {
                top: 6px;
                height: 32px;
                opacity: 1;
            }

            /* The phone's bar: the pill hangs from the bar's top edge. */
            :host([layout='bar']) .ws::before {
                left: 50%;
                top: 0;
                width: 8px;
                height: 3px;
                margin-left: -4px;
                border-radius: 0 0 3px 3px;
            }

            :host([layout='bar']) .ws[aria-selected='true']::before {
                top: 0;
                width: 24px;
                height: 3px;
                margin-left: -12px;
            }

            .label {
                max-width: 60px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-size: 11px;
                line-height: 14px;
            }

            .badge {
                position: absolute;
                top: -5px;
                right: -7px;
                min-width: 18px;
                height: 18px;
                padding: 0 5px;
                box-sizing: border-box;
                border-radius: 9px;
                background: var(--accent);
                color: var(--text-on-accent, #fff);
                font: 600 11px/18px system-ui, sans-serif;
                text-align: center;
                box-shadow: 0 0 0 2px var(--ws-rail, var(--background));
            }

            /* Two pills (a muted chat's "@" and its count): the pair in the corner, each in its place there. */
            .badges {
                position: absolute;
                top: -5px;
                right: -7px;
                display: flex;
                gap: 2px;
            }

            .badges .badge {
                position: static;
            }

            .badge.badge--mention {
                background: var(--negative, #e5484d);
            }

            ${mutedBadge}

            .add .tile {
                --hue: var(--text-dim);
                background: none;
                border: 1.5px dashed color-mix(in srgb, var(--text-dim) 60%, transparent);
            }

            /* New workspace on a desk: barely there until pointed at or
               focused (the user, 2026-11-27); the phone's bar keeps it whole. */
            :host(:not([layout='bar'])) .add {
                opacity: 0.1;
                transition: opacity 160ms;
            }

            :host(:not([layout='bar'])) .add:hover,
            :host(:not([layout='bar'])) .add:focus-visible {
                opacity: 1;
            }

            .ws:focus-visible {
                outline: none;
            }

            .ws:focus-visible .tile {
                outline: 2px solid var(--accent);
                outline-offset: 3px;
            }

            /* Where a tile dragged lands: a line over the tile it goes before. */
            .ws.drop-before::after,
            .ws.drop-after::after {
                content: '';
                position: absolute;
                left: 10px;
                right: 10px;
                height: 3px;
                border-radius: 2px;
                background: var(--accent);
            }

            .ws.drop-before::after {
                top: -5px;
            }

            .ws.drop-after::after {
                bottom: -5px;
            }

            .ws.dragging {
                opacity: 0.45;
            }

            /* Pulled clear of the dock: let go, a window of its own. */
            .ws.tearing {
                opacity: 0.8;
                transform: scale(1.08);
                filter: drop-shadow(0 4px 10px rgb(0 0 0 / 0.3));
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ reflect: true }) layout: 'rail' | 'bar' = 'rail';

    #off: Array<() => void> = [];
    /** A tile pressed with the mouse: where, and whether it is being dragged. */
    #press: { id: string; x: number; y: number; dragging: boolean; timer: number; out?: boolean } | null = null;
    #dropAt = -1;
    #swallowClick = false;

    override connectedCallback() {
        super.connectedCallback();
        const again = () => this.requestUpdate();
        this.#off = [workspaces(this.store).subscribe(again), this.store.subscribe(again)];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    override render() {
        const ws = workspaces(this.store);
        const list = ws.tabs;
        const front = ws.front;
        const bar = this.layout === 'bar';
        return html`<div
                role="tablist"
                aria-orientation=${bar ? 'horizontal' : 'vertical'}
                aria-label=${t('Dock')}
                @keydown=${this.#key}
                @pointermove=${this.#pointerMove}
                @pointerup=${this.#pointerUp}
                @pointercancel=${this.#pointerCancel}
            >
                ${repeat(list, (w) => w.id, (w, i) => this.#tile(w, w.id === front, i))}
                ${ws.enabled ? html`<button class="ws add" title=${t('New docked window')} aria-label=${t('New docked window')} @click=${() => this.store.ui.open('workspace-editor', {})}>
                    <span class="tile">${icon('add', 20)}</span>${bar ? html`<span class="label">${t('New')}</span>` : nothing}
                </button>` : nothing}
            </div>`;
    }

    #tile(w: Workspace, front: boolean, i: number) {
        const u = workspaces(this.store).unread(w);
        const n = u.count + u.muted;
        // A window holding one MUX room alone, with no glyph of its own: the room's picture (the rail is the rooms' rail, Discord's servers').
        const room = w.room ?? (w.filter.symbol ? null : workspaces(this.store).muxRoom(w));
        const pic = !w.symbol || !!room;
        const acc = this.store.state.accounts.find((a) => a.toLowerCase() === w.account) ?? w.account;
        const p = this.#press;
        const dragging = !!p?.dragging && p.id === w.id;
        const drop = p?.dragging && !p.out && this.#dropAt >= 0 && !dragging ? (this.#dropAt === i ? 'drop-before' : this.#dropAt === i + 1 && i === workspaces(this.store).tiles.length - 1 ? 'drop-after' : '') : '';
        return html`<button
            class="ws ${u.count && !front ? 'unread' : ''} ${dragging ? 'dragging' : ''} ${dragging && p?.out ? 'tearing' : ''} ${drop}"
            role="tab"
            data-ws=${w.id}
            aria-selected=${front ? 'true' : 'false'}
            tabindex=${front ? '0' : '-1'}
            title=${w.name}
            style="--hue:${wsHue(w)}"
            @click=${() => this.#pick(w)}
            @contextmenu=${(e: MouseEvent) => this.#menu(e, w)}
            @pointerdown=${(e: PointerEvent) => this.#pointerDown(e, w)}
        >
            <span class="tile ${pic ? (room ? 'pic room' : 'pic') : ''}">
                ${pic
                    ? room
                        ? html`<aim-avatar room .acc=${this.store.state.accounts.find((a) => a.toLowerCase() === room.acc) ?? room.acc} .jid=${room.jid} .name=${w.name}></aim-avatar>`
                        : html`<aim-avatar .acc=${acc} .jid=${acc} .name=${w.name}></aim-avatar>`
                    : html`${w.symbol}\uFE0E`}
                ${n
                    ? u.loudMentions
                        ? badge(n, { cls: 'badge--mention', label: t('{n} unread', { n }), text: '@' })
                        : unreadBadge(n, { cls: 'rail-badge', mentions: !u.count && u.mentions > 0, muted: !u.count, label: t('{n} unread', { n }) })
                    : nothing}
            </span>
            <span class="label">${w.name}</span>
        </button>`;
    }

    #pick(w: Workspace) {
        if (this.#swallowClick) {
            this.#swallowClick = false;
            return;
        }
        // A room's page open in the list gives way to the window picked (a room's window is its page already).
        mux(this.store).openPage('', null);
        workspaces(this.store).select(w.id);
    }

    #at(e: Event): { x: number; y: number } {
        const el = e.currentTarget as Element | null;
        // A long press's menu comes with the tile's place and no target.
        if (e instanceof MouseEvent && (e.clientX || e.clientY || !el)) return { x: e.clientX, y: e.clientY };
        const r = el!.getBoundingClientRect();
        return this.layout === 'bar' ? { x: r.left, y: r.top } : { x: r.right + 4, y: r.top };
    }

    /** A tile's menu: Edit window…, Notifications ›, Mark all read, Open as a window, Delete window…. */
    #menu(e: Event, w: Workspace) {
        e.preventDefault();
        // An account's tab has no record to edit.
        if (w.id.startsWith('acc:')) return;
        const at = this.#at(e);
        const ws = workspaces(this.store);
        const notifyItems = (): MenuItem[] =>
            (
                [
                    ['', t('Default')],
                    ['all', t('All messages')],
                    ['mentions', t('Mentions only')],
                    ['none', t('Off')],
                ] as Array<[WsNotify, string]>
            ).map(([v, label]) => ({ label, checked: (ws.list.find((x) => x.id === w.id)?.notify ?? '') === v, run: () => void ws.setNotify(w, v) }));
        const read: MenuItem = { label: t('Mark all read'), icon: 'doneAll', disabled: !ws.unread(w).count && !ws.unread(w).muted, run: () => ws.markAllRead(w) };
        const items: MenuItem[] = [
            { label: t('Edit window…'), icon: 'edit', run: () => this.store.ui.open('workspace-editor', { id: w.id }) },
            {
                label: t('Notifications'),
                icon: w.notify === 'none' ? 'notificationsOff' : 'notifications',
                more: true,
                run: () => this.store.ui.menu({ ...at, title: w.name, items: notifyItems() }),
            },
            read,
            ...(canOpenWindows() && !w.isDefault ? [{ label: t('Open as a window'), icon: 'openInNew', run: () => undock(this.store, w.id) } satisfies MenuItem] : []),
            ...(ws.canRemove(w) ? [{ label: t('Delete window…'), icon: 'trash', danger: true, separator: true, run: () => void confirmDelete(this.store, w) } satisfies MenuItem] : []),
        ];
        this.store.ui.menu({ ...at, title: w.name, items });
    }

    // -- moving a tile: the mouse drags it, a finger's long press opens its menu --

    #pointerDown(e: PointerEvent, w: Workspace) {
        if (e.button !== 0) return;
        const el = e.currentTarget as HTMLElement;
        const timer =
            e.pointerType === 'touch'
                ? window.setTimeout(() => {
                      this.#press = null;
                      this.#swallowClick = true;
                      // The finger is still down: the engine's own long press
                      // of it would land on the menu and close it.
                      holdUntilLift();
                      const r = el.getBoundingClientRect();
                      this.#menu(new MouseEvent('contextmenu', { clientX: r.left + r.width / 2, clientY: r.top }), w);
                  }, LONG_PRESS_MS)
                : 0;
        this.#press = { id: w.id, x: e.clientX, y: e.clientY, dragging: false, timer };
    }

    #pointerMove = (e: PointerEvent) => {
        const p = this.#press;
        if (!p) return;
        const along = this.layout === 'bar' ? e.clientX - p.x : e.clientY - p.y;
        if (!p.dragging) {
            if (Math.abs(along) < 6 && Math.abs(this.layout === 'bar' ? e.clientY - p.y : e.clientX - p.x) < 6) return;
            window.clearTimeout(p.timer);
            // A finger scrolls the bar; only the mouse (and a pen) drags.
            if (e.pointerType === 'touch') {
                this.#press = null;
                return;
            }
            p.dragging = true;
            (e.target as Element).setPointerCapture?.(e.pointerId);
        }
        const tiles = [...this.renderRoot.querySelectorAll<HTMLElement>('.ws[role=tab]')];
        const pos = this.layout === 'bar' ? e.clientX : e.clientY;
        let at = tiles.length;
        for (let i = 0; i < tiles.length; i++) {
            const r = tiles[i]!.getBoundingClientRect();
            const mid = this.layout === 'bar' ? r.left + r.width / 2 : r.top + r.height / 2;
            if (pos < mid) {
                at = i;
                break;
            }
        }
        this.#dropAt = at;
        // Dragged well clear of the dock (Haiku's way of pulling a window off a stack): let go there, it is a window of its own.
        const rail = this.getBoundingClientRect();
        const away = this.layout === 'bar' ? Math.max(rail.top - e.clientY, e.clientY - rail.bottom) : Math.max(rail.left - e.clientX, e.clientX - rail.right);
        p.out = canOpenWindows() && away > TEAR_OUT_PX && !workspaces(this.store).tiles.find((w) => w.id === p.id)?.isDefault;
        this.requestUpdate();
    };

    #pointerUp = () => {
        const p = this.#press;
        this.#press = null;
        if (!p) return;
        window.clearTimeout(p.timer);
        if (!p.dragging) return;
        this.#swallowClick = true;
        const tiles = workspaces(this.store).tiles;
        const from = tiles.findIndex((w) => w.id === p.id);
        const drop = Math.max(0, this.#dropAt);
        const to = drop > from ? drop - 1 : drop;
        this.#dropAt = -1;
        this.requestUpdate();
        if (p.out) undock(this.store, p.id);
        else if (from >= 0 && to >= 0 && to !== from) void workspaces(this.store).moveTile(p.id, to);
        // A click follows a drag's pointerup; the next one is a press again.
        window.setTimeout(() => (this.#swallowClick = false), 0);
    };

    #pointerCancel = () => {
        if (this.#press) window.clearTimeout(this.#press.timer);
        this.#press = null;
        this.#dropAt = -1;
        this.requestUpdate();
    };

    /** The tab list's keys: the arrows, Home and End walk the tiles; the menu key or Shift+F10 opens the focused one's menu. */
    #key = (e: KeyboardEvent) => {
        const tiles = [...this.renderRoot.querySelectorAll<HTMLElement>('.ws[role=tab]')];
        const at = tiles.indexOf((this.renderRoot as ShadowRoot).activeElement as HTMLElement);
        if (at < 0) return;
        const prev = this.layout === 'bar' ? 'ArrowLeft' : 'ArrowUp';
        const next = this.layout === 'bar' ? 'ArrowRight' : 'ArrowDown';
        let to = -1;
        if (e.key === prev) to = (at - 1 + tiles.length) % tiles.length;
        else if (e.key === next) to = (at + 1) % tiles.length;
        else if (e.key === 'Home') to = 0;
        else if (e.key === 'End') to = tiles.length - 1;
        else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
            const w = workspaces(this.store).tabs[at];
            if (w) this.#menu(e, w);
            return;
        }
        if (to < 0) return;
        e.preventDefault();
        tiles[to]!.focus();
    };
}

/** Delete a workspace after asking; an account's or a room's is not made again. */
async function confirmDelete(store: Store, w: Workspace): Promise<void> {
    const ok = await store.ui.confirm({
        title: t('Delete {name}?', { name: w.name }),
        text: w.auto ? t('It will not come back by itself.') : t('Its chats stay where they are.'),
        confirm: t('Delete'),
        danger: true,
        safeFocus: true,
    });
    if (!ok) return;
    try {
        await workspaces(store).remove(w.id);
    } catch (err) {
        store.ui.toast(errorText(err));
    }
}

// Ctrl+1…9: the workspace in that place (Slack's); Ctrl+Alt+↑/↓: the one above or below.
for (let n = 1; n <= 9; n++) shortcut(`Ctrl+${n}`, (_e, store) => workspaces(store).nth(n - 1) || false);
shortcut('Ctrl+Alt+ArrowUp', (_e, store) => workspaces(store).railShown && workspaces(store).step(-1));
shortcut('Ctrl+Alt+ArrowDown', (_e, store) => workspaces(store).railShown && workspaces(store).step(1));

declare global {
    interface HTMLElementTagNameMap {
        'aim-workspace-rail': AimWorkspaceRail;
    }
}
