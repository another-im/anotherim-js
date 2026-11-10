import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { language, t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { applyTone, loadEmoji, searchEmoji, type EmojiData } from '../state/emoji.js';
import { EMOJI_RECENTS, EMOJI_TONE, emojiRecents, emojiTone } from '../state/emoji-recents.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { groupKeys } from './settings-rows.js';

/** The clock tab's key among the groups'. */
const RECENT = 'recent';

/** Each group's tab: its picture and its name. */
const GROUPS: Record<string, { glyph: string; name: () => string }> = {
    smileys: { glyph: '\u{1F600}', name: () => t('Smileys & emotion') },
    people: { glyph: '\u{1F44B}', name: () => t('People & body') },
    nature: { glyph: '\u{1F43B}', name: () => t('Animals & nature') },
    food: { glyph: '\u{1F354}', name: () => t('Food & drink') },
    travel: { glyph: '\u{2708}\u{FE0F}', name: () => t('Travel & places') },
    activities: { glyph: '\u{26BD}', name: () => t('Activities') },
    objects: { glyph: '\u{1F4A1}', name: () => t('Objects') },
    symbols: { glyph: '\u{2764}\u{FE0F}', name: () => t('Symbols') },
    flags: { glyph: '\u{1F3F3}\u{FE0F}', name: () => t('Flags') },
};

/** The tone choices' sample, none then light to dark. */
const TONE_SAMPLE = '\u{270B}';

/**
 * Any emoji as a reaction (XEP-0444), beside the menu's quick six: the
 * `reaction-picker` sheet (sheets/reaction-picker.ts) draws it, loaded with
 * its data only when it first opens. A search field over the emoji's CLDR
 * names and keywords in the reader's language and English; a skin tone,
 * remembered (`emoji_tone`); a row of tabs, the clock first (the ones picked
 * here last, `emoji_recents`), then Unicode's groups; under them a grid of
 * the group's emoji. The ones we already reacted with (`mine`) are marked,
 * and picking one again takes it back, as the quick ones do. `allowed`,
 * when a room names the reactions it takes, keeps the rest out.
 *
 * Keys: the arrows move about the grid (up and down by a row), Home/End to
 * its ends, Enter or Space picks; Down from the search field enters the
 * grid and Enter there picks the first match; Esc is the sheet's close.
 * Fires `pick` with the emoji (toned) and leaves remembering and reacting to
 * its owner.
 */
@customElement('aim-emoji-picker')
export class AimEmojiPicker extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                flex-direction: column;
                min-height: 0;
                height: 100%;
            }

            .top {
                flex: 0 0 auto;
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 8px 8px 4px;
            }

            .top input {
                flex: 1 1 auto;
                min-width: 0;
                padding: 7px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            .top input:focus-visible {
                outline: none;
                border-color: var(--accent);
            }

            .tone-toggle {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 36px;
                height: 36px;
                border-radius: var(--radius-control);
                font-size: 20px;
                line-height: 1;
            }

            .tone-toggle:hover,
            .tone-toggle[aria-expanded='true'] {
                background: var(--menu-hover);
            }

            .tones {
                flex: 0 0 auto;
                display: flex;
                justify-content: space-between;
                gap: 2px;
                padding: 0 8px 4px;
            }

            .tones button {
                flex: 1 1 0;
                height: 36px;
                border-radius: var(--radius-control);
                font-size: 20px;
                line-height: 1;
            }

            .tones button:hover {
                background: var(--menu-hover);
            }

            .tones button[aria-checked='true'] {
                background: var(--selection);
                box-shadow: inset 0 -2px 0 var(--accent);
            }

            .tabs {
                display: flex;
                gap: 2px;
                padding: 2px 6px 4px;
                overflow-x: auto;
                border-bottom: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
                scrollbar-width: thin;
            }

            .tabs button {
                flex: 1 0 auto;
                display: grid;
                place-items: center;
                min-width: 36px;
                height: 36px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
                font-size: 18px;
                line-height: 1;
            }

            .tabs button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .tabs button[aria-selected='true'] {
                background: var(--menu-hover);
                color: var(--text-primary);
                box-shadow: inset 0 -2px 0 var(--accent);
            }

            /* The pictures muted while not picked, as the sticker tabs' icons are. */
            .tabs button[aria-selected='false'] .glyph {
                filter: grayscale(1);
                opacity: 0.7;
            }

            .panel {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                padding: 0 8px 8px;
                overscroll-behavior: contain;
            }

            h3 {
                margin: 10px 4px 6px;
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--text-dim);
            }

            .grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(42px, 1fr));
                grid-auto-rows: 42px;
                gap: 2px;
            }

            .grid button {
                display: grid;
                place-items: center;
                min-width: 0;
                border-radius: var(--radius-control);
                font-size: 26px;
                line-height: 1;
                font-family: var(--font-emoji, inherit);
            }

            .grid button:hover {
                background: var(--menu-hover);
            }

            .grid button:focus-visible {
                background: var(--menu-hover);
                outline: 2px solid var(--accent);
                outline-offset: -2px;
            }

            .grid button.mine {
                background: var(--selection);
            }

            .empty {
                margin: 0;
                padding: 16px 4px;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** The emoji we already reacted with to the message. */
    @property({ attribute: false }) mine: readonly string[] = [];
    /** A room's own list of the reactions it takes, else every emoji. */
    @property({ attribute: false }) allowed: readonly string[] | undefined = undefined;

    @state() private data: EmojiData | null = null;
    @state() private failed = false;
    @state() private tab = '';
    @state() private query = '';
    @state() private toneOpen = false;

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        // Drawn before its module loaded (sheets/reaction-picker.ts), the
        // element is upgraded with its store still kept aside by Lit until
        // the first update: then it starts in firstUpdated instead.
        if (this.store) this.#attach();
    }

    #attach() {
        if (this.#off.length) return;
        this.#off = [this.store.settings.subscribe((key) => (key === EMOJI_RECENTS || key === EMOJI_TONE) && this.requestUpdate())];
        void this.store.settings.load([EMOJI_RECENTS, EMOJI_TONE]).then(
            () => this.requestUpdate(),
            () => undefined,
        );
        if (!this.data) void this.#load();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    async #load() {
        this.failed = false;
        try {
            this.data = await loadEmoji(language());
        } catch (err) {
            console.warn('anotherim: the emoji did not load', err);
            this.failed = true;
        }
    }

    override firstUpdated() {
        this.#attach();
        // A pointer reader goes straight to typing; a phone's keyboard is not
        // raised over the grid it came to tap.
        if (!matchMedia('(pointer: coarse)').matches) this.renderRoot.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    }

    protected override updated(changed: PropertyValues) {
        if (changed.has('tab')) this.renderRoot.querySelector('.panel')?.scrollTo?.({ top: 0 });
    }

    #tone(): number {
        return emojiTone(this.store.settings);
    }

    /** Recent emoji the room (if it restricts) takes. */
    #recents(): string[] {
        const all = emojiRecents(this.store.settings);
        return this.allowed ? all.filter((e) => this.#isAllowed(e)) : all;
    }

    #isAllowed(e: string): boolean {
        if (!this.allowed) return true;
        const bare = (s: string) => s.replace(/\uFE0F/g, '');
        return this.allowed.some((a) => bare(a) === bare(e));
    }

    /** The tab shown: the one picked while it is there, else the clock when it has any, else the first group. */
    #shown(data: EmojiData, recents: readonly string[]): string {
        if (this.tab === RECENT && recents.length) return RECENT;
        if (this.tab && data.groups.some((g) => g.key === this.tab)) return this.tab;
        return recents.length ? RECENT : (data.groups[0]?.key ?? '');
    }

    /** What the grid holds: the search's matches, the clock's, or a group's, toned. */
    #items(data: EmojiData, recents: readonly string[], tab: string): { title: string; emoji: string[] } {
        const tone = this.#tone();
        const toned = (list: readonly string[]) => list.map((e) => applyTone(data, e, tone));
        if (this.allowed) {
            // A room that names its reactions: those, searched or not; no groups.
            const list = this.allowed.filter((e) => e);
            const q = this.query.trim();
            const hits = q ? searchEmoji(data, q).filter((e) => this.#isAllowed(e)) : list;
            return { title: q ? t('Search results') : t('Reactions this room takes'), emoji: [...hits] };
        }
        if (this.query.trim()) return { title: t('Search results'), emoji: toned(searchEmoji(data, this.query)) };
        if (tab === RECENT) return { title: t('Recently used'), emoji: [...recents] };
        const g = data.groups.find((x) => x.key === tab);
        return { title: g ? (GROUPS[g.key]?.name() ?? g.key) : '', emoji: g ? toned(g.emoji) : [] };
    }

    override render() {
        const data = this.data;
        const recents = this.#recents();
        const tone = this.#tone();
        return html`<div class="top">
                <input
                    type="search"
                    enterkeyhint="done"
                    placeholder=${t('Search emoji')}
                    aria-label=${t('Search emoji')}
                    .value=${this.query}
                    @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
                    @keydown=${this.#onSearchKey}
                />
                ${this.allowed
                    ? nothing
                    : html`<button
                          class="tone-toggle"
                          type="button"
                          title=${t('Skin tone')}
                          aria-label=${t('Skin tone')}
                          aria-expanded=${this.toneOpen ? 'true' : 'false'}
                          @click=${() => (this.toneOpen = !this.toneOpen)}
                      >
                          ${this.#sample(tone)}
                      </button>`}
            </div>
            ${this.toneOpen && !this.allowed ? this.#tones(tone) : nothing}
            ${data && !this.allowed ? this.#tabs(data, recents) : nothing}
            <div class="panel" role=${data && !this.allowed && !this.query.trim() ? 'tabpanel' : nothing}>${this.#panel(data, recents)}</div>`;
    }

    #sample(tone: number) {
        return tone && this.data ? applyTone(this.data, TONE_SAMPLE, tone) : TONE_SAMPLE;
    }

    #tones(tone: number) {
        const names = [t('No skin tone'), t('Light skin tone'), t('Medium-light skin tone'), t('Medium skin tone'), t('Medium-dark skin tone'), t('Dark skin tone')];
        return html`<div class="tones" role="radiogroup" aria-label=${t('Skin tone')} @keydown=${groupKeys}>
            ${names.map(
                (name, n) => html`<button
                    type="button"
                    role="radio"
                    aria-checked=${n === tone ? 'true' : 'false'}
                    tabindex=${n === tone ? '0' : '-1'}
                    title=${name}
                    aria-label=${name}
                    @click=${() => this.#setTone(n)}
                >
                    ${this.#sample(n)}
                </button>`,
            )}
        </div>`;
    }

    #setTone(n: number) {
        this.store.settings.set(EMOJI_TONE, String(n));
        this.toneOpen = false;
        this.requestUpdate();
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('.tone-toggle')?.focus());
    }

    #tabs(data: EmojiData, recents: readonly string[]) {
        const tab = this.#shown(data, recents);
        const searching = !!this.query.trim();
        const sel = (key: string) => (!searching && key === tab ? 'true' : 'false');
        return html`<div class="tabs" role="tablist" aria-label=${t('Emoji groups')} @keydown=${groupKeys}>
            ${recents.length
                ? html`<button role="tab" type="button" aria-selected=${sel(RECENT)} title=${t('Recently used')} @click=${() => this.#pick(RECENT)}>
                      ${icon('schedule', 20)}<span class="sr-only">${t('Recently used')}</span>
                  </button>`
                : nothing}
            ${data.groups.map((g) => {
                const meta = GROUPS[g.key];
                const name = meta?.name() ?? g.key;
                return html`<button role="tab" type="button" data-group=${g.key} aria-selected=${sel(g.key)} title=${name} @click=${() => this.#pick(g.key)}>
                    <span class="glyph" aria-hidden="true">${meta?.glyph ?? ''}</span><span class="sr-only">${name}</span>
                </button>`;
            })}
        </div>`;
    }

    #panel(data: EmojiData | null, recents: readonly string[]) {
        if (this.failed) {
            return html`<p class="empty">${t('The emoji did not load.')}</p>
                <button class="btn" type="button" @click=${() => void this.#load()}>${t('Try again')}</button>`;
        }
        if (!data) return html`<p class="empty" aria-busy="true">${t('Loading…')}</p>`;
        const { title, emoji } = this.#items(data, recents, this.#shown(data, recents));
        if (!emoji.length) return html`<p class="empty">${t('No emoji matches that.')}</p>`;
        const mine = new Set(this.mine);
        return html`<h3 id="grid-title">${title}</h3>
            <div class="grid" role="group" aria-labelledby="grid-title" @keydown=${this.#onGridKey}>
                ${emoji.map((e, n) => {
                    const name = this.#name(data, e);
                    return html`<button
                        type="button"
                        class=${mine.has(e) ? 'mine' : ''}
                        data-emoji=${e}
                        tabindex=${n === 0 ? '0' : '-1'}
                        title=${name || e}
                        aria-label=${name || e}
                        aria-pressed=${mine.has(e) ? 'true' : 'false'}
                        @click=${() => this.#emit(e)}
                    >
                        ${e}
                    </button>`;
                })}
            </div>`;
    }

    /** The emoji's name in the reader's language (the first of its words), for a tooltip and a screen reader. */
    #name(data: EmojiData, e: string): string {
        let w = data.words.get(e);
        if (!w) {
            // A toned one goes by its base's name.
            const base = [...e].filter((c) => !/[\u{1F3FB}-\u{1F3FF}]/u.test(c)).join('');
            w = data.words.get(base) ?? data.words.get(`${base}\uFE0F`);
        }
        return w ? (w.slice(1).split('|')[0] ?? '') : '';
    }

    #pick(tab: string) {
        this.query = '';
        this.tab = tab;
    }

    #emit(e: string) {
        this.dispatchEvent(new CustomEvent('pick', { detail: { emoji: e }, bubbles: true, composed: true }));
    }

    #cells(): HTMLButtonElement[] {
        return [...this.renderRoot.querySelectorAll<HTMLButtonElement>('.grid button')];
    }

    #onSearchKey = (e: KeyboardEvent) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            this.#focusCell(0);
        } else if (e.key === 'Enter' && this.query.trim()) {
            e.preventDefault();
            const first = this.#cells()[0];
            if (first?.dataset.emoji) this.#emit(first.dataset.emoji);
        }
    };

    /** One cell in the tab order (a roving tabindex), the arrows moving it. */
    #onGridKey = (e: KeyboardEvent) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const cells = this.#cells();
        const at = cells.findIndex((c) => c === e.target);
        if (at < 0) return;
        const cols = this.#columns(cells);
        let next: number;
        switch (e.key) {
            case 'ArrowRight':
                next = at + 1;
                break;
            case 'ArrowLeft':
                next = at - 1;
                break;
            case 'ArrowDown':
                next = at + cols;
                break;
            case 'ArrowUp':
                if (at < cols) {
                    // Off the top row: back to the search field.
                    e.preventDefault();
                    this.renderRoot.querySelector<HTMLInputElement>('input')?.focus();
                    return;
                }
                next = at - cols;
                break;
            case 'Home':
                next = 0;
                break;
            case 'End':
                next = cells.length - 1;
                break;
            default:
                return;
        }
        e.preventDefault();
        this.#focusCell(Math.max(0, Math.min(cells.length - 1, next)));
    };

    /** How many cells a row of the grid holds, as it is laid out. */
    #columns(cells: HTMLElement[]): number {
        const top = cells[0]?.offsetTop ?? 0;
        let n = 0;
        while (n < cells.length && cells[n]!.offsetTop === top) n++;
        return Math.max(1, n);
    }

    #focusCell(n: number) {
        const cells = this.#cells();
        const cell = cells[n];
        if (!cell) return;
        for (const c of cells) c.tabIndex = c === cell ? 0 : -1;
        cell.focus();
        cell.scrollIntoView?.({ block: 'nearest' });
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-emoji-picker': AimEmojiPicker;
    }
}
