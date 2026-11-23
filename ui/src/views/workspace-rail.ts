import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { workspaces, wsHue, type Workspace, type WsNotify } from '../state/workspaces.js';
import { accountsState } from '../state/accounts.js';
import { accountLine } from './account-menu.js';
import { LONG_PRESS_MS } from './composer.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { shortcut } from './shortcuts.js';
import { accountContextItems, accountName, accountPopoverItems } from './workspace-accounts.js';
import './avatar.js';

/**
 * The workspaces' rail, Slack's (WSP-DESIGN §5; post-beta6/slack-tabs-ref.jpg):
 * on a desk a column at the window's left edge, a tile per workspace with
 * its short name under it -- an account's and a room's their picture, one
 * of the user's its glyph in its colour -- the one in front filled, with a
 * pill at the edge; on the tile's corner the chats that wait unread (dim
 * when all are muted, "@" for a mention of us); "+" for a new one; at the
 * foot one picture per account the workspace in front takes (the user,
 * 2026-11-23), each with its dot: a click its own menu (status, Saved
 * messages, Profile), a right-click its actions (Edit profile, Disconnect,
 * Disable…). On a phone (`layout="bar"`) the tiles are a bottom bar under
 * the list and the accounts a stack in the list's header (chat-list.ts).
 *
 * A tile's menu (a right-click, a long press, the menu key or Shift+F10):
 * Edit workspace…, Notifications ›, Mark all read, Delete workspace….
 * Dragged with the mouse a tile moves in the rail. The arrows, Home and
 * End walk the tiles, Enter or Space puts one in front; Ctrl+1…9 and
 * Ctrl+Alt+↑/↓ anywhere.
 */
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
                border-radius: 10px;
                font-size: 17px;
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

            .ws[aria-selected='true'] .tile {
                background: var(--hue);
                color: #fff;
                box-shadow: 0 0 0 2px var(--background), 0 0 0 4px var(--hue);
            }

            .tile.pic {
                border-radius: 50%;
                background: none;
            }

            .ws[aria-selected='true'] .tile.pic {
                background: none;
            }

            /* The pill at the rail's edge, Slack's and Discord's. */
            .ws[aria-selected='true']::before {
                content: '';
                position: absolute;
                left: -4px;
                top: 10px;
                width: 4px;
                height: 24px;
                border-radius: 0 4px 4px 0;
                background: var(--text-primary);
            }

            :host([layout='bar']) .ws[aria-selected='true']::before {
                display: none;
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

            .badge.dim {
                background: var(--text-dim);
            }

            .badge.at {
                background: var(--negative, #e5484d);
            }

            .add .tile {
                --hue: var(--text-dim);
                background: none;
                border: 1.5px dashed color-mix(in srgb, var(--text-dim) 60%, transparent);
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

            /* The accounts the workspace in front takes, each with its dot. */
            .foot {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 8px;
                margin-top: auto;
                padding-top: 10px;
            }

            .me {
                position: relative;
                border: 0;
                padding: 0;
                background: none;
                cursor: pointer;
                border-radius: 50%;
            }

            .me:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            .me aim-avatar {
                --size: 34px;
            }

            .me.off aim-avatar {
                filter: grayscale(1);
                opacity: 0.6;
            }

            .me .dot {
                position: absolute;
                right: -2px;
                bottom: -2px;
                width: 11px;
                height: 11px;
                border-radius: 50%;
                box-shadow: 0 0 0 2px var(--ws-rail, var(--background));
                background: var(--text-dim);
            }

            .me .dot.dot--good {
                background: var(--positive);
            }

            .me .dot.dot--free {
                background: var(--presence-chat);
            }

            .me .dot.dot--recent {
                background: var(--presence-recent, var(--positive));
            }

            .me .dot.dot--busy {
                background: var(--warning);
            }

            .me .dot.dot--bad {
                background: var(--negative);
            }

            .me .dot.dot--xa {
                background: var(--ws-rail, var(--background));
                box-shadow: 0 0 0 2px var(--ws-rail, var(--background)), inset 0 0 0 2px var(--presence-xa);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ reflect: true }) layout: 'rail' | 'bar' = 'rail';

    #off: Array<() => void> = [];
    /** A tile pressed with the mouse: where, and whether it is being dragged. */
    #press: { id: string; x: number; y: number; dragging: boolean; timer: number } | null = null;
    #dropAt = -1;
    #swallowClick = false;

    override connectedCallback() {
        super.connectedCallback();
        const again = () => this.requestUpdate();
        this.#off = [workspaces(this.store).subscribe(again), this.store.subscribe(again), accountsState(this.store).subscribe(again)];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    override render() {
        const ws = workspaces(this.store);
        const list = ws.list;
        const front = ws.current?.id ?? '';
        const bar = this.layout === 'bar';
        return html`<div
                role="tablist"
                aria-orientation=${bar ? 'horizontal' : 'vertical'}
                aria-label=${t('Workspaces')}
                @keydown=${this.#key}
                @pointermove=${this.#pointerMove}
                @pointerup=${this.#pointerUp}
                @pointercancel=${this.#pointerCancel}
            >
                ${repeat(list, (w) => w.id, (w, i) => this.#tile(w, w.id === front, i))}
                <button class="ws add" title=${t('New workspace')} aria-label=${t('New workspace')} @click=${() => this.store.ui.open('workspace-editor', {})}>
                    <span class="tile">${icon('add', 20)}</span>${bar ? html`<span class="label">${t('New')}</span>` : nothing}
                </button>
            </div>
            ${bar ? nothing : this.#foot(ws.footerAccounts(ws.current))}`;
    }

    #tile(w: Workspace, front: boolean, i: number) {
        const u = workspaces(this.store).unread(w);
        const badge = u.count + u.muted;
        const pic = !w.symbol;
        const acc = this.store.state.accounts.find((a) => a.toLowerCase() === w.account) ?? w.account;
        const p = this.#press;
        const dragging = !!p?.dragging && p.id === w.id;
        const drop = p?.dragging && this.#dropAt >= 0 && !dragging ? (this.#dropAt === i ? 'drop-before' : this.#dropAt === i + 1 && i === workspaces(this.store).list.length - 1 ? 'drop-after' : '') : '';
        return html`<button
            class="ws ${dragging ? 'dragging' : ''} ${drop}"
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
            <span class="tile ${pic ? 'pic' : ''}">
                ${pic
                    ? w.room
                        ? html`<aim-avatar room .acc=${w.room.acc} .jid=${w.room.jid} .name=${w.name}></aim-avatar>`
                        : html`<aim-avatar .acc=${acc} .jid=${acc} .name=${w.name}></aim-avatar>`
                    : html`${w.symbol}\uFE0E`}
                ${badge
                    ? html`<span class="badge ${u.mentions ? 'at' : u.count ? '' : 'dim'}" aria-label=${t('{n} unread', { n: badge })}
                          >${u.mentions ? '@' : badge > 99 ? '99+' : badge}</span
                      >`
                    : nothing}
            </span>
            <span class="label">${w.name}</span>
        </button>`;
    }

    #foot(accs: readonly string[]) {
        if (!accs.length) return nothing;
        return html`<div class="foot" role="group" aria-label=${t('Accounts')}>
            ${accs.map((acc) => {
                const line = accountLine(this.store, acc);
                const name = accountName(this.store, acc);
                const off = accountsState(this.store).disconnected(acc);
                return html`<button
                    class="me ${off ? 'off' : ''}"
                    data-acc=${acc}
                    title=${`${name}\n${acc}\n${line.text}`}
                    aria-label=${`${name}, ${line.text}`}
                    aria-haspopup="menu"
                    @click=${(e: MouseEvent) => this.#accountMenu(e, acc)}
                    @contextmenu=${(e: MouseEvent) => this.#accountActions(e, acc)}
                    @pointerdown=${(e: PointerEvent) => this.#accountPress(e, acc)}
                    @pointerup=${this.#cancelHold}
                    @pointercancel=${this.#cancelHold}
                    @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) this.#accountActions(e, acc);
                    }}
                >
                    <aim-avatar .acc=${acc} .jid=${acc} .name=${name}></aim-avatar>
                    <span class="dot dot--${line.tone || 'idle'}"></span>
                </button>`;
            })}
        </div>`;
    }

    #pick(w: Workspace) {
        if (this.#swallowClick) {
            this.#swallowClick = false;
            return;
        }
        workspaces(this.store).select(w.id);
    }

    #at(e: Event): { x: number; y: number } {
        const el = e.currentTarget as Element;
        if (e instanceof MouseEvent && (e.clientX || e.clientY)) return { x: e.clientX, y: e.clientY };
        const r = el.getBoundingClientRect();
        return this.layout === 'bar' ? { x: r.left, y: r.top } : { x: r.right + 4, y: r.top };
    }

    /** A tile's menu: Edit workspace…, Notifications ›, Mark all read, Delete workspace…. */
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
        const items: MenuItem[] = [
            { label: t('Edit workspace…'), icon: 'edit', run: () => this.store.ui.open('workspace-editor', { id: w.id }) },
            {
                label: t('Notifications'),
                icon: w.notify === 'none' ? 'notificationsOff' : 'notifications',
                more: true,
                run: () => this.store.ui.menu({ ...at, title: w.name, items: notifyItems() }),
            },
            { label: t('Mark all read'), icon: 'doneAll', disabled: !ws.unread(w).count && !ws.unread(w).muted, run: () => ws.markAllRead(w) },
            { label: t('Delete workspace…'), icon: 'trash', danger: true, separator: true, run: () => void confirmDelete(this.store, w) },
        ];
        this.store.ui.menu({ ...at, title: w.name, items });
    }

    #accountMenu(e: MouseEvent, acc: string) {
        if (this.#swallowClick) {
            this.#swallowClick = false;
            return;
        }
        this.store.ui.menu({ ...this.#at(e), title: accountName(this.store, acc), subtitle: acc, items: accountPopoverItems(this.store, acc) });
    }

    #accountActions(e: Event, acc: string) {
        e.preventDefault();
        this.store.ui.menu({ ...this.#at(e), title: accountName(this.store, acc), items: accountContextItems(this.store, acc) });
    }

    #hold = 0;

    /** A long press on an account's picture (a finger): its actions. */
    #accountPress(e: PointerEvent, acc: string) {
        if (e.pointerType !== 'touch') return;
        const el = e.currentTarget as Element;
        this.#cancelHold();
        this.#hold = window.setTimeout(() => {
            this.#swallowClick = true;
            const r = el.getBoundingClientRect();
            this.store.ui.menu({ x: r.right + 4, y: r.top, title: accountName(this.store, acc), items: accountContextItems(this.store, acc) });
        }, LONG_PRESS_MS);
    }

    #cancelHold = () => {
        if (this.#hold) window.clearTimeout(this.#hold);
        this.#hold = 0;
    };

    // -- moving a tile: the mouse drags it, a finger's long press opens its menu --

    #pointerDown(e: PointerEvent, w: Workspace) {
        if (e.button !== 0) return;
        const el = e.currentTarget as HTMLElement;
        const timer =
            e.pointerType === 'touch'
                ? window.setTimeout(() => {
                      this.#press = null;
                      this.#swallowClick = true;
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
        this.requestUpdate();
    };

    #pointerUp = () => {
        const p = this.#press;
        this.#press = null;
        if (!p) return;
        window.clearTimeout(p.timer);
        if (!p.dragging) return;
        this.#swallowClick = true;
        const from = workspaces(this.store).list.findIndex((w) => w.id === p.id);
        const to = this.#dropAt > from ? this.#dropAt - 1 : this.#dropAt;
        this.#dropAt = -1;
        this.requestUpdate();
        if (from >= 0 && to >= 0 && to !== from) void workspaces(this.store).move(p.id, to);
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
            const w = workspaces(this.store).list[at];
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
    if (ok) await workspaces(store).remove(w.id);
}

// Ctrl+1…9: the workspace in that place (Slack's); Ctrl+Alt+↑/↓: the one above or below.
for (let n = 1; n <= 9; n++) shortcut(`Ctrl+${n}`, (_e, store) => workspaces(store).nth(n - 1) || false);
shortcut('Ctrl+Alt+ArrowUp', (_e, store) => {
    if (!workspaces(store).railShown) return false;
    workspaces(store).step(-1);
});
shortcut('Ctrl+Alt+ArrowDown', (_e, store) => {
    if (!workspaces(store).railShown) return false;
    workspaces(store).step(1);
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-workspace-rail': AimWorkspaceRail;
    }
}
