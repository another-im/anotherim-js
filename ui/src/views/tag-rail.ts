import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Tag } from '../protocol/generated/api.js';
import type { ChatEntry } from '../protocol/model.js';
import { isListed } from '../state/chat-actions.js';
import { isMuted } from '../state/mute.js';
import type { Store } from '../state/store.js';
import { tagLabel, tagMatches, tags } from '../state/tags.js';
import { icon, type IconName } from './icon.js';
import { sharedStyles } from './shared-styles.js';

/** A tab's glyph: the built-in tags' own, a custom tag's `#`. */
const GLYPHS: Record<string, IconName> = {
    all: 'chatBubble',
    unread: 'markChatUnread',
    groupchats: 'group',
};

/**
 * How many of the rows a tag shows have unread messages, and whether every
 * one of them is muted (the badge is then drawn quiet, as a muted row's is).
 * `chats` is every account's rows; only those the list of conversations
 * shows at all (`isListed`) count.
 */
export function tagUnread(tag: Tag, chats: readonly ChatEntry[]): { count: number; muted: boolean } {
    let count = 0;
    let loud = 0;
    for (const c of chats) {
        if (!isListed(c) || !(Number(c.unread) > 0) || !tagMatches(tag.filter, c)) continue;
        count++;
        if (!isMuted(c)) loud++;
    }
    return { count, muted: count > 0 && loud === 0 };
}

/**
 * The tags as a rail at the window's left edge, as Telegram for macOS draws
 * its folders: one tab per tag, a glyph over a short name, the active one in
 * the accent colour, and the count of chats with unread messages it holds.
 * A click puts the tag in front (`tags select`); the tool at the foot opens
 * the list of tags to edit.
 *
 * At phone width the rail turns into a strip across the top of the list, the
 * glyphs beside their names, scrolling sideways within itself when the tags
 * outrun the width. Where it sits is the shell's; this element only draws.
 */
@customElement('aim-tag-rail')
export class AimTagRail extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                --tag-rail-width: 72px;
                display: flex;
                flex-direction: column;
                width: var(--tag-rail-width);
                min-width: 0;
                height: 100%;
                background: var(--background);
                border-right: var(--hairline-width) solid var(--hairline);
                overflow: hidden;
            }

            .tabs {
                flex: 1 1 auto;
                display: flex;
                flex-direction: column;
                gap: 2px;
                padding: 6px 4px;
                min-height: 0;
                overflow-y: auto;
                overflow-x: hidden;
            }

            .tab {
                position: relative;
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 2px;
                width: 100%;
                min-width: 0;
                padding: 8px 2px 6px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
                flex: 0 0 auto;
            }

            .tab:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .tab[aria-current='true'] {
                color: var(--accent);
            }

            .glyph {
                display: grid;
                place-items: center;
            }

            /* A block of its own, so the ellipsis applies at all. */
            .label {
                display: block;
                max-width: 100%;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-size: var(--font-size-tiny);
                line-height: 1.3;
            }

            .tab[aria-current='true'] .label {
                font-weight: 600;
            }

            /* On the glyph's top right corner: the glyph is centred in the tab. */
            .badge {
                position: absolute;
                top: 2px;
                left: calc(50% + 5px);
                min-width: 16px;
                height: 16px;
                padding: 0 4px;
                border-radius: 999px;
                background: var(--accent);
                color: var(--text-on-accent);
                font-size: 10px;
                font-weight: 700;
                line-height: 1;
                display: grid;
                place-items: center;
            }

            /* Every chat it counts is muted: the count is quiet too. */
            .badge--muted {
                background: var(--text-dim);
                opacity: 0.7;
            }

            .foot {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                padding: 6px 0 10px;
            }

            @media (max-width: 720px) {
                :host {
                    flex-direction: row;
                    align-items: stretch;
                    width: 100%;
                    height: 44px;
                    border-right: 0;
                    border-bottom: var(--hairline-width) solid var(--hairline);
                }

                .tabs {
                    flex-direction: row;
                    align-items: center;
                    gap: 4px;
                    padding: 0 8px;
                    overflow-x: auto;
                    overflow-y: hidden;
                    scrollbar-width: none;
                }

                .tab {
                    flex-direction: row;
                    gap: 6px;
                    width: auto;
                    max-width: 160px;
                    padding: 6px 10px;
                }

                .badge {
                    position: static;
                }

                .foot {
                    padding: 0 6px;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** Every account's chat rows, as the list holds them. */
    @property({ attribute: false }) chats: ChatEntry[] = [];

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = tags(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const ctl = tags(this.store);
        return html`<nav class="tabs" aria-label=${t('Tags')}>
                ${ctl.list.map((tag) => this.#tab(tag, tag.id === ctl.active))}
            </nav>
            <div class="foot">
                <button class="tool edit-tags" title=${t('Edit tags')} aria-label=${t('Edit tags')} @click=${this.#edit}>
                    ${icon('tune', 18)}
                </button>
            </div>`;
    }

    #tab(tag: Tag, active: boolean) {
        const label = tagLabel(tag);
        const { count, muted } = tagUnread(tag, this.chats);
        return html`<button
            class="tab"
            data-tag=${tag.id}
            title=${label}
            aria-current=${active ? 'true' : 'false'}
            @click=${() => tags(this.store).select(tag.id)}
        >
            <span class="glyph">${icon((tag.builtin && GLYPHS[tag.id]) || 'tag', 22)}</span>
            <span class="label">${label}</span>
            ${count > 0
                ? html`<span class="badge ${muted ? 'badge--muted' : ''}">${count > 999 ? '999+' : count}</span>`
                : nothing}
        </button>`;
    }

    #edit = () => {
        this.store.ui.open('tags');
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-tag-rail': AimTagRail;
    }
}
