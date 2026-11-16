import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { Tag } from '../protocol/generated/api.js';
import type { ChatEntry } from '../protocol/model.js';
import { t, tn } from '../i18n/index.js';
import { errorText } from '../state/observable.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { tagLabel, tags, tagUnread } from '../state/tags.js';
import { LONG_PRESS_MS } from './composer.js';
import { holdUntilLift } from './hold-until-lift.js';
import { sharedStyles } from './shared-styles.js';

/**
 * The chat list's tag bar, Telegram's folder tabs (the user, 2026-10-26:
 * "tags/folders ... should be something like" Telegram's "All chats |
 * Contacts | Work | Games"): a row of tabs under the list's header, the
 * three built-ins first -- All chats, Unread, Groups, in every account
 * (the user, 2026-11-16) -- and then the user's own tags, the one in front underlined,
 * each with the count of its chats that wait unread (the muted ones dim when
 * nothing else waits). Too many for the width scroll sideways.
 *
 * A tab's menu -- a long press, the right button, the menu key or
 * Shift+F10 -- edits, moves or deletes the tag and makes a new one; a
 * built-in cannot be edited, moved or deleted. The arrows, Home and End walk
 * the tabs and put the one reached in front, as a tab list does.
 *
 * Drawn by the chat list while Settings' "Use tags" is on (state/tags.ts,
 * `barShown`); `rows` are the rows the list would show under All chats, so
 * the counts are the account in front's.
 */
@customElement('aim-tag-bar')
export class AimTagBar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                margin: 4px calc(-1 * var(--list-gutter)) -6px;
            }

            [role='tablist'] {
                display: flex;
                gap: 2px;
                overflow-x: auto;
                overflow-y: hidden;
                scrollbar-width: none;
                padding: 0 calc(var(--list-gutter) - 8px);
                overscroll-behavior-x: contain;
            }

            [role='tablist']::-webkit-scrollbar {
                display: none;
            }

            .tab {
                position: relative;
                flex: 0 0 auto;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                max-width: 14em;
                padding: 8px 8px 10px;
                border: 0;
                background: none;
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-small);
                font-weight: 500;
                white-space: nowrap;
                cursor: pointer;
                border-radius: var(--radius-control) var(--radius-control) 0 0;
                -webkit-touch-callout: none;
                user-select: none;
            }

            .tab .name {
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .tab:hover {
                color: var(--text-primary);
            }

            .tab[aria-selected='true'] {
                color: var(--accent);
            }

            /* The underline under the tab in front, rounded at the top as
               Telegram draws it. */
            .tab[aria-selected='true']::after {
                content: '';
                position: absolute;
                left: 8px;
                right: 8px;
                bottom: 0;
                height: 3px;
                border-radius: 3px 3px 0 0;
                background: var(--accent);
            }

            .pill {
                min-width: 18px;
                height: 18px;
                padding: 0 5px;
                box-sizing: border-box;
                border-radius: 9px;
                background: var(--accent);
                color: var(--text-on-accent);
                font-size: var(--font-size-tiny);
                font-weight: 700;
                line-height: 1;
                display: grid;
                place-items: center;
            }

            .pill--muted {
                background: var(--text-dim);
                opacity: 0.7;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** The rows the list shows under All chats: what the counts are of. */
    @property({ attribute: false }) rows: readonly ChatEntry[] = [];

    /** The account in front, for a row that names none. */
    @property({ type: String }) acc = '';

    #off: (() => void) | undefined;
    #press: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | undefined;
    #swallowClick = false;
    #shownActive = '';

    override connectedCallback() {
        super.connectedCallback();
        this.#off = tags(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
        this.#cancelPress();
    }

    override updated() {
        // The tab in front in view, once whenever it moves (a long list).
        const active = tags(this.store).active;
        if (active === this.#shownActive) return;
        this.#shownActive = active;
        const tab = this.renderRoot.querySelector<HTMLElement>(`.tab[data-tag="${CSS.escape(active)}"]`);
        tab?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }

    override render() {
        const ctl = tags(this.store);
        const active = ctl.active;
        return html`<div role="tablist" aria-label=${t('Tags')} @keydown=${this.#key}>
            ${repeat(
                ctl.tabs,
                (tag) => tag.id,
                (tag) => {
                    const on = tag.id === active;
                    const { count, muted } = tagUnread(tag, this.rows, this.acc);
                    const n = count || muted;
                    return html`<button
                        class="tab"
                        role="tab"
                        data-tag=${tag.id}
                        aria-selected=${on ? 'true' : 'false'}
                        tabindex=${on ? '0' : '-1'}
                        title=${tagLabel(tag)}
                        @click=${() => this.#click(tag)}
                        @contextmenu=${(e: MouseEvent) => {
                            e.preventDefault();
                            this.#cancelPress();
                            this.#menu(tag, e.clientX, e.clientY);
                        }}
                        @pointerdown=${(e: PointerEvent) => this.#pressStart(tag, e)}
                        @pointermove=${(e: PointerEvent) => this.#pressMove(e)}
                        @pointerup=${() => this.#cancelPress()}
                        @pointercancel=${() => this.#cancelPress()}
                    >
                        <span class="name">${tagLabel(tag)}</span>
                        ${n
                            ? html`<span
                                  class="pill ${count ? '' : 'pill--muted'}"
                                  aria-label=${tn('{n} unread chat', '{n} unread chats', n)}
                                  >${n > 99 ? '99+' : n}</span
                              >`
                            : nothing}
                    </button>`;
                },
            )}
        </div>`;
    }

    #click(tag: Tag) {
        if (this.#swallowClick) {
            this.#swallowClick = false;
            return;
        }
        tags(this.store).select(tag.id);
    }

    /** The tab list's keys: the arrows, Home and End move the tab in front; the menu key and Shift+F10 open the tab's menu. */
    #key = (e: KeyboardEvent) => {
        const tabs = tags(this.store).tabs;
        const at = tabs.findIndex((tag) => tag.id === tags(this.store).active);
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
            e.preventDefault();
            const tab = tabs[at];
            const el = tab && this.renderRoot.querySelector<HTMLElement>(`.tab[data-tag="${CSS.escape(tab.id)}"]`);
            if (!tab || !el) return;
            const r = el.getBoundingClientRect();
            this.#menu(tab, r.left, r.bottom + 4);
            return;
        }
        const rtl = getComputedStyle(this).direction === 'rtl';
        const next = rtl ? 'ArrowLeft' : 'ArrowRight';
        const prev = rtl ? 'ArrowRight' : 'ArrowLeft';
        let to = -1;
        if (e.key === next) to = Math.min(tabs.length - 1, at + 1);
        else if (e.key === prev) to = Math.max(0, at - 1);
        else if (e.key === 'Home') to = 0;
        else if (e.key === 'End') to = tabs.length - 1;
        if (to < 0) return;
        e.preventDefault();
        const tag = tabs[to];
        if (!tag) return;
        tags(this.store).select(tag.id);
        void this.updateComplete.then(() =>
            this.renderRoot.querySelector<HTMLElement>(`.tab[data-tag="${CSS.escape(tag.id)}"]`)?.focus(),
        );
    };

    /** A tab's menu: Edit, the moves and Delete for a tag of the user's, New tag for any. */
    #menu(tag: Tag, x: number, y: number) {
        const ctl = tags(this.store);
        // The moves are among the tabs drawn: a tag of another account has none.
        const custom = ctl.tabs.filter((c) => !c.builtin);
        const at = custom.findIndex((c) => c.id === tag.id);
        const items: MenuItem[] = [];
        if (!tag.builtin) {
            items.push({ label: t('Edit tag…'), icon: 'edit', run: () => this.store.ui.open('tag-editor', { id: tag.id }) });
            if (at > 0) items.push({ label: t('Move left'), icon: 'chevronLeft', run: () => void this.#move(tag, -1) });
            if (at >= 0 && at < custom.length - 1) items.push({ label: t('Move right'), icon: 'chevronRight', run: () => void this.#move(tag, 1) });
            items.push({ label: t('Delete tag…'), icon: 'trash', danger: true, run: () => void this.#remove(tag) });
        }
        items.push({ label: t('New tag…'), icon: 'add', separator: !tag.builtin, run: () => this.store.ui.open('tag-editor', {}) });
        this.store.ui.menu({ x, y, title: tagLabel(tag), items });
    }

    async #move(tag: Tag, by: number) {
        try {
            await tags(this.store).move(tag.id, by);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    async #remove(tag: Tag) {
        const ok = await this.store.ui.confirm({
            title: t('Delete tag'),
            text: t('Delete the tag "{name}"? The chats under it are not touched.', { name: tag.name }),
            confirm: t('Delete'),
            danger: true,
        });
        if (!ok) return;
        try {
            await tags(this.store).remove(tag.id);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    /*
     * A long press, for touch: a finger has no right button. Only a touch
     * starts one; moving far enough to be a scroll of the bar calls it off.
     */
    #pressStart(tag: Tag, e: PointerEvent) {
        this.#cancelPress();
        this.#swallowClick = false;
        if (e.pointerType !== 'touch') return;
        const { clientX: x, clientY: y } = e;
        const held = e.currentTarget as HTMLElement;
        const timer = setTimeout(() => {
            this.#press = undefined;
            this.#swallowClick = true;
            this.#menu(tag, x, y);
            // The finger is still down on the menu now: what the engine makes
            // of the same touch must not close it or pick from it (audit
            // 2026-11-02 U4-3, as message-row and overlays do).
            holdUntilLift(held);
        }, LONG_PRESS_MS);
        this.#press = { timer, x, y };
    }

    #pressMove(e: PointerEvent) {
        const p = this.#press;
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) this.#cancelPress();
    }

    #cancelPress() {
        if (this.#press) clearTimeout(this.#press.timer);
        this.#press = undefined;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-tag-bar': AimTagBar;
    }
}
