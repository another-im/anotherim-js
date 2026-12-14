import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { canOpenWindows } from '../state/windows.js';
import { newWindow, undock } from '../state/undocked.js';
import { isAccountTab, tabs } from '../state/tabs.js';
import { windowsOffered } from '../state/tags.js';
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
import { badge, badgeStyles } from './badge.js';
import { shortcut } from './shortcuts.js';
import './avatar.js';

/**
 * The tab bar (state/tabs.ts): one tab per docked workspace, its glyph in
 * its colour or the account's or room's picture, its name and the chats
 * that wait unread ("@" for a mention of us); with accounts side by side
 * one tab per account; "+" for a new workspace. Over the window on a desk,
 * over the list on a phone, and only with two tabs or more.
 *
 * A tab's menu (a right-click, a long press, the menu key or Shift+F10):
 * Edit workspace…, Notifications ›, Mark all read, Open as a window, Close
 * tab, Delete workspace… (an account's: Mark all read, Close tab). A
 * middle-click closes a tab; closing an account's signs nothing out.
 * Dragged with the mouse a tab moves in the bar, or comes off as a window
 * of its own when pulled well clear of it. The arrows, Home and End walk
 * the tabs; Ctrl+Tab, Ctrl+Shift+Tab and Ctrl+1…9 anywhere.
 */
/** How far past the bar's edge a dragged tab has to go to come off as a window of its own. */
const TEAR_OUT_PX = 96;

@customElement('aim-workspace-rail')
export class AimWorkspaceRail extends LitElement {
    static override styles = [
        sharedStyles,
        badgeStyles,
        css`
            :host {
                display: flex;
                align-items: flex-end;
                flex: 0 0 auto;
                height: 38px;
                padding: 0 6px;
                box-sizing: border-box;
                background: var(--ws-rail, color-mix(in srgb, var(--background) 92%, var(--text-primary)));
                border-bottom: 1px solid var(--divider, transparent);
                overflow-x: auto;
                scrollbar-width: none;
            }

            [role='tablist'] {
                display: flex;
                align-items: flex-end;
                gap: 2px;
                min-width: 0;
            }

            .ws {
                position: relative;
                display: flex;
                align-items: center;
                gap: 6px;
                flex: 0 0 auto;
                max-width: 200px;
                height: 32px;
                padding: 0 10px;
                border: 0;
                border-radius: 8px 8px 0 0;
                background: none;
                color: var(--text-dim);
                cursor: pointer;
                font: inherit;
                font-size: 13px;
            }

            .ws:hover {
                background: color-mix(in srgb, var(--text-primary) 6%, transparent);
            }

            .ws[aria-selected='true'] {
                background: var(--background);
                color: var(--text-primary);
                font-weight: 600;
            }

            .tile {
                display: grid;
                place-items: center;
                flex: none;
                width: 20px;
                height: 20px;
                border-radius: 6px;
                font-size: 13px;
                line-height: 1;
                color: var(--hue);
                background: color-mix(in srgb, var(--hue) 16%, transparent);
                font-family: var(--font-symbols);
                font-variant-emoji: text;
            }

            .tile.pic {
                background: none;
            }

            .tile aim-avatar {
                --size: 20px;
            }

            .label {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .add {
                padding: 0 8px;
                opacity: 0.5;
            }

            .add:hover,
            .add:focus-visible {
                opacity: 1;
            }

            .ws:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: -2px;
            }

            /* A phone's switcher: the tab in front named, the others by their picture alone. */
            @media (max-width: 720px) {
                .ws:not([aria-selected='true']) .label {
                    display: none;
                }
            }

            /* Where a tab dragged lands: a line before the tab it goes before. */
            .ws.drop-before::after,
            .ws.drop-after::after {
                content: '';
                position: absolute;
                top: 6px;
                bottom: 6px;
                width: 3px;
                border-radius: 2px;
                background: var(--accent);
            }

            .ws.drop-before::after {
                left: -3px;
            }

            .ws.drop-after::after {
                right: -3px;
            }

            .ws.dragging {
                opacity: 0.45;
            }

            /* Pulled clear of the bar: let go, a window of its own. */
            .ws.tearing {
                opacity: 0.8;
                filter: drop-shadow(0 4px 10px rgb(0 0 0 / 0.3));
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    #off: Array<() => void> = [];
    /** A tile pressed with the mouse: where, and whether it is being dragged. */
    #press: { id: string; x: number; y: number; dragging: boolean; timer: number; out?: boolean } | null = null;
    #dropAt = -1;
    #swallowClick = false;

    override connectedCallback() {
        super.connectedCallback();
        const again = () => this.requestUpdate();
        this.#off = [workspaces(this.store).subscribe(again), tabs(this.store).subscribe(again), this.store.subscribe(again)];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    /** The tab in front kept in sight where the bar scrolls (a phone's). */
    override updated() {
        const tab = this.renderRoot.querySelector<HTMLElement>('.ws[aria-selected="true"]');
        if (!tab) return;
        const bar = this.getBoundingClientRect();
        const r = tab.getBoundingClientRect();
        if (r.right > bar.right) this.scrollLeft += r.right - bar.right;
        else if (r.left < bar.left) this.scrollLeft -= bar.left - r.left;
    }

    override render() {
        const list = tabs(this.store).list;
        const front = tabs(this.store).front;
        return html`<div
            role="tablist"
            aria-orientation="horizontal"
            aria-label=${t('Tabs')}
            @keydown=${this.#key}
            @pointermove=${this.#pointerMove}
            @pointerup=${this.#pointerUp}
            @pointercancel=${this.#pointerCancel}
        >
            ${repeat(list, (w) => w.id, (w, i) => this.#tile(w, w.id === front, i, list.length))}
            ${windowsOffered()
                ? html`<button class="ws add" title=${t('New workspace')} aria-label=${t('New workspace')} @click=${() => void newWindow(this.store)}>
                      ${icon('add', 18)}
                  </button>`
                : nothing}
        </div>`;
    }

    #tile(w: Workspace, front: boolean, i: number, n: number) {
        const u = workspaces(this.store).unread(w);
        const count = u.count + u.muted;
        // A workspace of one MUX room alone, with no glyph of its own: the room's picture.
        const room = w.room ?? (w.filter.symbol ? null : workspaces(this.store).muxRoom(w));
        const pic = !w.symbol || !!room;
        const acc = this.store.state.accounts.find((a) => a.toLowerCase() === w.account) ?? w.account;
        const p = this.#press;
        const dragging = !!p?.dragging && p.id === w.id;
        const drop = p?.dragging && !p.out && this.#dropAt >= 0 && !dragging ? (this.#dropAt === i ? 'drop-before' : this.#dropAt === i + 1 && i === n - 1 ? 'drop-after' : '') : '';
        return html`<button
            class="ws ${dragging ? 'dragging' : ''} ${dragging && p?.out ? 'tearing' : ''} ${drop}"
            role="tab"
            data-ws=${w.id}
            aria-selected=${front ? 'true' : 'false'}
            tabindex=${front ? '0' : '-1'}
            title=${w.name}
            style="--hue:${wsHue(w)}"
            @click=${() => this.#pick(w)}
            @auxclick=${(e: MouseEvent) => {
                if (e.button !== 1) return;
                e.preventDefault();
                tabs(this.store).close(w.id);
            }}
            @contextmenu=${(e: MouseEvent) => this.#menu(e, w)}
            @pointerdown=${(e: PointerEvent) => this.#pointerDown(e, w)}
        >
            <span class="tile ${pic ? (room ? 'pic room' : 'pic') : ''}">
                ${pic
                    ? room
                        ? html`<aim-avatar room .acc=${this.store.state.accounts.find((a) => a.toLowerCase() === room.acc) ?? room.acc} .jid=${room.jid} .name=${w.name}></aim-avatar>`
                        : html`<aim-avatar .acc=${acc} .jid=${acc} .name=${w.name}></aim-avatar>`
                    : html`${w.symbol}\uFE0E`}
            </span>
            <span class="label">${w.name}</span>
            ${count
                ? badge(count, { cls: u.mentions ? 'badge--mention' : u.count ? '' : 'badge--muted', label: t('{n} unread', { n: count }), ...(u.mentions ? { text: '@' } : {}) })
                : nothing}
        </button>`;
    }

    #pick(w: Workspace) {
        if (this.#swallowClick) {
            this.#swallowClick = false;
            return;
        }
        // A room's page open in the list gives way to the tab picked.
        mux(this.store).openPage('', null);
        tabs(this.store).select(w.id);
    }

    #at(e: Event): { x: number; y: number } {
        const el = e.currentTarget as Element | null;
        // A long press's menu comes with the tile's place and no target.
        if (e instanceof MouseEvent && (e.clientX || e.clientY || !el)) return { x: e.clientX, y: e.clientY };
        const r = el!.getBoundingClientRect();
        return { x: r.left, y: r.bottom + 2 };
    }

    /** A tile's menu: Edit window…, Notifications ›, Mark all read, Open as a window, Delete window…. */
    #menu(e: Event, w: Workspace) {
        e.preventDefault();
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
        const close: MenuItem[] = tabs(this.store).list.length > 1 ? [{ label: t('Close tab'), icon: 'close', run: () => tabs(this.store).close(w.id) }] : [];
        const items: MenuItem[] = isAccountTab(w)
            ? [read, ...close]
            : [
                  { label: t('Edit window…'), icon: 'edit', run: () => this.store.ui.open('workspace-editor', { id: w.id }) },
                  {
                      label: t('Notifications'),
                      icon: w.notify === 'none' ? 'notificationsOff' : 'notifications',
                      more: true,
                      run: () => this.store.ui.menu({ ...at, title: w.name, items: notifyItems() }),
                  },
                  read,
                  ...(canOpenWindows() && !w.isDefault ? [{ label: t('Open as a window'), icon: 'openInNew', run: () => undock(this.store, w.id) } satisfies MenuItem] : []),
                  ...close,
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
        if (!p.dragging) {
            if (Math.abs(e.clientX - p.x) < 6 && Math.abs(e.clientY - p.y) < 6) return;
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
        const pos = e.clientX;
        let at = tiles.length;
        for (let i = 0; i < tiles.length; i++) {
            const r = tiles[i]!.getBoundingClientRect();
            const mid = r.left + r.width / 2;
            if (pos < mid) {
                at = i;
                break;
            }
        }
        this.#dropAt = at;
        // Dragged well clear of the dock (Haiku's way of pulling a window off a stack): let go there, it is a window of its own.
        const rail = this.getBoundingClientRect();
        const away = Math.max(rail.top - e.clientY, e.clientY - rail.bottom);
        const w = tabs(this.store).list.find((x) => x.id === p.id);
        p.out = canOpenWindows() && away > TEAR_OUT_PX && !!w && !w.isDefault && !isAccountTab(w);
        this.requestUpdate();
    };

    #pointerUp = () => {
        const p = this.#press;
        this.#press = null;
        if (!p) return;
        window.clearTimeout(p.timer);
        if (!p.dragging) return;
        this.#swallowClick = true;
        const from = tabs(this.store).list.findIndex((w) => w.id === p.id);
        const drop = Math.max(0, this.#dropAt);
        const to = drop > from ? drop - 1 : drop;
        this.#dropAt = -1;
        this.requestUpdate();
        if (p.out) undock(this.store, p.id);
        else if (from >= 0 && to >= 0 && to !== from) tabs(this.store).move(p.id, to);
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
        const prev = 'ArrowLeft';
        const next = 'ArrowRight';
        let to = -1;
        if (e.key === prev) to = (at - 1 + tiles.length) % tiles.length;
        else if (e.key === next) to = (at + 1) % tiles.length;
        else if (e.key === 'Home') to = 0;
        else if (e.key === 'End') to = tiles.length - 1;
        else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
            const w = tabs(this.store).list[at];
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

// Ctrl+1…9: the tab in that place; Ctrl+Alt+↑/↓ (and Ctrl+Tab, views/chat-keys.ts): the one before or after.
for (let n = 1; n <= 9; n++) shortcut(`Ctrl+${n}`, (_e, store) => tabs(store).nth(n - 1));
shortcut('Ctrl+Alt+ArrowUp', (_e, store) => tabs(store).step(-1));
shortcut('Ctrl+Alt+ArrowDown', (_e, store) => tabs(store).step(1));

declare global {
    interface HTMLElementTagNameMap {
        'aim-workspace-rail': AimWorkspaceRail;
    }
}
