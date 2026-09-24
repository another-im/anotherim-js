import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { chatSearch, type SearchState } from '../state/chat-search.js';
import type { Store } from '../state/store.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * The bar that replaces the chat header while searching: the box, the
 * "Server" leg where the archive can search, the counter and the two steps --
 * `ChatPage.qml`'s search row. Enter steps to the older hit, Shift+Enter the
 * newer one, Esc closes. All of it drives `state/chat-search.ts`.
 */
@customElement('aim-chat-search-bar')
export class AimChatSearchBar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                align-items: center;
                gap: 4px;
                flex: 1;
                min-width: 0;
            }

            .field {
                flex: 1;
                min-width: 0;
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 0 10px;
                height: 34px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: 17px;
                background: var(--field);
                color: var(--text-dim);
            }

            input {
                flex: 1;
                min-width: 0;
                border: 0;
                background: transparent;
                color: var(--text-primary);
                font: inherit;
                outline: none;
            }

            .icon {
                width: 32px;
                height: 32px;
                display: grid;
                place-items: center;
                border-radius: var(--radius-control);
                flex: 0 0 auto;
            }

            .icon:hover:not(:disabled) {
                background: var(--menu-hover);
            }

            .icon:disabled {
                opacity: 0.35;
                cursor: default;
            }

            .server {
                height: 28px;
                padding: 0 10px;
                border-radius: 14px;
                border: var(--hairline-width) solid var(--hairline);
                color: var(--text-dim);
                font-size: var(--font-size-small);
                flex: 0 0 auto;
            }

            .server[aria-pressed='true'] {
                background: var(--accent-deep);
                border-color: var(--accent-deep);
                color: var(--text-on-accent);
            }

            .count {
                min-width: 44px;
                text-align: center;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                flex: 0 0 auto;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private s!: SearchState;

    @query('input') private input?: HTMLInputElement;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const search = chatSearch(this.store);
        this.s = search.state;
        this.#off = search.subscribe((s) => (this.s = s));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    #focused = -1;

    override updated() {
        if (this.s.focus !== this.#focused) {
            this.#focused = this.s.focus;
            this.focus();
        }
    }

    /** The caret in the box, the query selected so typing replaces it. */
    override focus(): void {
        this.input?.focus();
        this.input?.select();
    }

    override render() {
        const search = chatSearch(this.store);
        const s = this.s;
        return html`<button class="icon" title=${t('Close search')} @click=${() => search.close()}>
                ${icon('close')}<span class="sr-only">${t('Close search')}</span>
            </button>
            <label class="field">
                ${icon('search', 16)}
                <span class="sr-only">${t('Search this chat')}</span>
                <input
                    type="text"
                    placeholder=${t('Search this chat')}
                    autocomplete="off"
                    .value=${s.query}
                    @input=${(e: Event) => search.setQuery((e.target as HTMLInputElement).value)}
                    @keydown=${this.#onKey}
                />
            </label>
            ${s.remoteAvailable
                ? html`<button
                      class="server"
                      title=${t("Also search the server's archive")}
                      aria-pressed=${s.server ? 'true' : 'false'}
                      @click=${() => search.toggleServer()}
                  >
                      ${t('Server')}
                  </button>`
                : nothing}
            <span class="count" role="status">${counter(s)}</span>
            <button
                class="icon"
                title=${t('Previous match')}
                ?disabled=${!s.searched || !search.hasOlder}
                @click=${() => search.older()}
            >
                ${icon('keyboardArrowUp', 18)}<span class="sr-only">${t('Previous match')}</span>
            </button>
            <button class="icon" title=${t('Next match')} ?disabled=${!search.hasNewer} @click=${() => search.newer()}>
                ${icon('keyboardArrowDown', 18)}<span class="sr-only">${t('Next match')}</span>
            </button>`;
    }

    #onKey(e: KeyboardEvent) {
        const search = chatSearch(this.store);
        if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            search.step(e.shiftKey);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            search.close();
        }
    }
}

/**
 * "…" while a first answer is out, "!" when it failed, "none", or which hit
 * of how many -- with a "+" while pages are left, since the total is only
 * what has been fetched so far.
 */
export function counter(s: SearchState): string {
    if (s.searching && s.hitIndex < 0) return '…';
    if (s.failed) return '!';
    if (!s.searched) return '';
    if (!s.hits.length) return t('none');
    const total = s.complete ? `${s.hits.length}` : `${s.hits.length}+`;
    return `${s.hitIndex + 1}/${total}`;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-chat-search-bar': AimChatSearchBar;
    }
}
