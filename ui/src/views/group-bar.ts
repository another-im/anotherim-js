import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { ChatEntry } from '../protocol/model.js';
import { t, tn } from '../i18n/index.js';
import { chatlistView } from '../state/chatlist-view.js';
import type { Store } from '../state/store.js';
import { sharedStyles } from './shared-styles.js';

/**
 * The groups' tab bar over the chat list (the user, 2026-11-23: where 0.8's
 * All, Unread, Groups were): "All", "Groups" (the group chats and rooms),
 * then one tab per roster group, each with the count of its chats that
 * wait unread (the muted ones dim when nothing else waits), the one in
 * front underlined. It narrows the workspace in front's chats
 * (state/chatlist-view.ts). Too many for the width scroll sideways, with
 * the mouse wheel too, and an edge with tabs hidden past it fades out
 * (#146). The arrows, Home and End walk the tabs and put the one reached
 * in front, as a tab list does. Drawn while the list's menu has Show groups
 * on; `rows` are the workspace's chats, what the counts are of.
 */
@customElement('aim-group-bar')
export class AimGroupBar extends LitElement {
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

            /* Tabs hidden past an edge (#146): that edge fades out. */
            [role='tablist'][data-more~='left'] {
                --fade-left: 28px;
            }

            [role='tablist'][data-more~='right'] {
                --fade-right: 28px;
            }

            [role='tablist'][data-more] {
                -webkit-mask-image: linear-gradient(to right, transparent, #000 var(--fade-left, 0px), #000 calc(100% - var(--fade-right, 0px)), transparent);
                mask-image: linear-gradient(to right, transparent, #000 var(--fade-left, 0px), #000 calc(100% - var(--fade-right, 0px)), transparent);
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

    /** The workspace in front's chats, before the tab narrows them: what the tabs and counts are of. */
    @property({ attribute: false }) rows: readonly ChatEntry[] = [];

    #off: (() => void) | undefined;
    #shownActive = '';
    #resize: ResizeObserver | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = chatlistView(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
        this.#resize?.disconnect();
        this.#resize = undefined;
    }

    override firstUpdated() {
        const list = this.#list();
        if (!list) return;
        // Not passive: a wheel turned over the bar is the bar's.
        list.addEventListener('wheel', this.#wheel, { passive: false });
        list.addEventListener('scroll', this.#edges, { passive: true });
        if (typeof ResizeObserver !== 'undefined') {
            this.#resize = new ResizeObserver(this.#edges);
            this.#resize.observe(list);
        }
    }

    #list(): HTMLElement | null {
        return this.renderRoot.querySelector<HTMLElement>("[role='tablist']");
    }

    /**
     * A mouse wheel turned over the bar scrolls it sideways (#146) while the
     * tabs overflow and the bar can still move that way; at its end the
     * wheel goes on to the list under it.
     */
    #wheel = (e: WheelEvent) => {
        const list = e.currentTarget as HTMLElement;
        if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || !e.deltaY) return;
        const max = list.scrollWidth - list.clientWidth;
        if (max <= 1) return;
        const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? list.clientWidth : 1;
        const rtl = getComputedStyle(this).direction === 'rtl';
        const by = e.deltaY * unit * (rtl ? -1 : 1);
        const pos = list.scrollLeft;
        const lo = rtl ? -max : 0;
        const hi = rtl ? 0 : max;
        if ((by > 0 && pos >= hi - 1) || (by < 0 && pos <= lo + 1)) return;
        e.preventDefault();
        list.scrollLeft = Math.max(lo, Math.min(hi, pos + by));
        this.#edges();
    };

    /** Which edges hide tabs past them (`data-more`: left, right), for the fade (#146). */
    #edges = () => {
        const list = this.#list();
        if (!list) return;
        const max = list.scrollWidth - list.clientWidth;
        const rtl = getComputedStyle(this).direction === 'rtl';
        const pos = rtl ? max + list.scrollLeft : list.scrollLeft;
        const more = [max > 1 && pos > 1 ? 'left' : '', max > 1 && pos < max - 1 ? 'right' : ''].filter(Boolean).join(' ');
        if (more) list.dataset.more = more;
        else delete list.dataset.more;
    };

    override updated() {
        this.#edges();
        // The tab in front in view, once whenever it moves (a long list).
        const active = chatlistView(this.store).active(this.rows);
        if (active === this.#shownActive) return;
        this.#shownActive = active;
        const tab = this.renderRoot.querySelector<HTMLElement>(`.tab[data-tab="${CSS.escape(active)}"]`);
        tab?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }

    override render() {
        const view = chatlistView(this.store);
        const active = view.active(this.rows);
        return html`<div role="tablist" aria-label=${t('Groups')} @keydown=${this.#key}>
            ${repeat(
                view.tabs(this.rows),
                (tab) => tab.id,
                (tab) => {
                    const on = tab.id === active;
                    const { count, muted } = view.unread(tab.id, this.rows);
                    const n = count || muted;
                    return html`<button
                        class="tab"
                        role="tab"
                        data-tab=${tab.id}
                        aria-selected=${on ? 'true' : 'false'}
                        tabindex=${on ? '0' : '-1'}
                        title=${tab.label}
                        @click=${() => view.select(tab.id)}
                    >
                        <span class="name">${tab.label}</span>
                        ${n
                            ? html`<span class="pill ${count ? '' : 'pill--muted'}" aria-label=${tn('{n} unread chat', '{n} unread chats', n)}
                                  >${n > 99 ? '99+' : n}</span
                              >`
                            : nothing}
                    </button>`;
                },
            )}
        </div>`;
    }

    /** The tab list's keys: the arrows, Home and End move the tab in front. */
    #key = (e: KeyboardEvent) => {
        const view = chatlistView(this.store);
        const tabs = view.tabs(this.rows);
        const at = tabs.findIndex((x) => x.id === view.active(this.rows));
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
        const tab = tabs[to];
        if (!tab) return;
        view.select(tab.id);
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(`.tab[data-tab="${CSS.escape(tab.id)}"]`)?.focus());
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-group-bar': AimGroupBar;
    }
}
