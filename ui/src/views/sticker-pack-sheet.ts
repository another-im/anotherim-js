import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Sticker, StickerPack } from '../protocol/generated/api.js';
import type { Store } from '../state/store.js';
import { PACK_MAX_FILES, StickerAddError, stickers } from '../state/stickers.js';
import { errorText } from '../state/observable.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { below } from './menus.js';
import { viewAttachment } from './media-viewer.js';
import './sheet.js';

/** How long a finger rests on a sticker before its menu opens. */
const LONG_PRESS_MS = 500;

/** A sticker's picture, the attachment way, else a dim square the size of the cell. */
export function stickerPicture(store: Store, s: Pick<Sticker, 'url' | 'name'>) {
    const tr = s.url ? store.state.transfers[s.url] : undefined;
    return tr?.state === 'done' ? html`<img src=${tr.src} alt=${s.name ?? ''} draggable="false" />` : html`<span class="blank"></span>`;
}

/** Ask for the pictures not asked for yet: the reader's own ask, as the picker's are. */
export function loadStickers(store: Store, list: ReadonlyArray<Pick<Sticker, 'url' | 'mime'>>): void {
    for (const s of list) if (s.url && !store.state.transfers[s.url]) store.loadAttachment(s.url, s.mime);
}

/**
 * The sticker pack sheet: what a tap on a sticker in a chat opens (the
 * user, 2026-10-21: "when i clicking to sticker someone sent - it should
 * direct me to this pack and I may add this pack to my collection or not"),
 * and a row of the Stickers page. Given the pack's URI (`Message.
 * sticker_pack_uri`) it asks `stickers fetch_pack` -- the tapped sticker
 * large and a line saying so meanwhile -- and draws the pack's name,
 * summary and count and its stickers in a grid, with one button: "Add to
 * my stickers" (`import_pack`), or "In your stickers" when the account
 * holds it, whose removal is on the sheet's menu. A restricted pack says it
 * cannot be added. A sticker with no pack, or one that could not be
 * fetched, is offered on its own: "Save sticker" puts it in the account's
 * own pack (`stickers add`). The picture as a file is on the menu ("Open
 * picture", the media viewer). A held pack that is not restricted grows
 * and shrinks here (#38): "Add stickers…" on the menu adds picked pictures
 * one at a time (`stickers add -path -pack_id`), and a long press or a
 * right click on a sticker offers "Remove sticker" (`stickers remove`);
 * each publishes the pack under a new id, which the sheet follows.
 */
@customElement('aim-sticker-pack-sheet')
export class AimStickerPackSheet extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .hero {
                display: grid;
                place-items: center;
                height: 200px;
                margin: 8px 0 12px;
            }

            .hero img,
            .hero .blank {
                max-width: 192px;
                max-height: 192px;
                object-fit: contain;
            }

            .hero .blank {
                width: 160px;
                height: 160px;
            }

            .blank {
                display: block;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .status {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                margin: 0;
                color: var(--text-dim);
                text-align: center;
            }

            .spinner {
                width: 14px;
                height: 14px;
                flex: 0 0 auto;
                border-radius: 50%;
                border: 2px solid var(--hairline);
                border-top-color: var(--accent);
                animation: spin 0.9s linear infinite;
            }

            @keyframes spin {
                to {
                    transform: rotate(360deg);
                }
            }

            .summary,
            .count,
            .note {
                margin: 0 0 4px;
            }

            .note {
                color: var(--warning);
            }

            .grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
                grid-auto-rows: 72px;
                gap: 6px;
                margin-top: 12px;
            }

            .cell {
                display: grid;
                place-items: center;
                min-width: 0;
                padding: 4px;
                border-radius: var(--radius-control);
            }

            .cell img {
                width: 100%;
                height: 100%;
                min-height: 0;
                object-fit: contain;
            }

            .cell .blank {
                width: 100%;
                height: 100%;
            }

            .cell.editable {
                cursor: context-menu;
                -webkit-touch-callout: none;
                user-select: none;
            }

            .adding {
                margin-top: 8px;
            }

            input[type='file'] {
                display: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The pack's import URI ('' when the sticker named none). */
    @property({ type: String }) uri = '';
    /** The tapped sticker's picture, its type and its name. */
    @property({ type: String }) url = '';
    @property({ type: String }) mime = '';
    @property({ type: String }) name = '';
    /** A pack already in hand (the Stickers page's row): drawn as it is, nothing fetched. */
    @property({ attribute: false }) pack: StickerPack | null = null;

    @state() private phase: 'loading' | 'ready' | 'failed' = 'loading';
    @state() private shown: StickerPack | null = null;
    @state() private error = '';
    @state() private busy = false;
    /** Added from here: the button says "Added" rather than "In your stickers". */
    @state() private added = false;
    @state() private saved = false;
    /** "Add stickers…" under way: how many of how many are in. */
    @state() private adding: { done: number; total: number } | null = null;

    #off: Array<() => void> = [];
    /** A finger held on a sticker: the long press that opens its menu. */
    #press: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | null = null;
    /** The long press opened the menu: the contextmenu that follows it opens nothing more. */
    #pressed = false;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = [stickers(this.store).subscribe(() => this.requestUpdate()), this.store.subscribe(() => this.requestUpdate())];
        if (this.pack) {
            this.shown = this.pack;
            this.phase = 'ready';
        } else void this.#fetch();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
        this.#unpress();
    }

    async #fetch() {
        if (!this.uri) {
            this.phase = 'failed';
            this.error = t('This sticker names no pack.');
            return;
        }
        try {
            const p = await stickers(this.store).fetchPack(this.acc, this.uri);
            this.shown = { ...p, uri: p.uri || this.uri };
            this.phase = 'ready';
        } catch (err) {
            this.error = errorText(err);
            this.phase = 'failed';
        }
    }

    override updated() {
        if (this.url && this.phase !== 'ready') loadStickers(this.store, [{ url: this.url, mime: this.mime }]);
        if (this.shown) loadStickers(this.store, this.shown.stickers);
    }

    #held(): boolean {
        return !!this.shown && stickers(this.store).holds(this.acc, this.shown);
    }

    /**
     * The pack drawn: a held one as the account's own list has it now (a
     * sticker added from another device shows), else as fetched.
     */
    #current(): StickerPack | null {
        const p = this.phase === 'ready' ? this.shown : null;
        if (!p) return null;
        return stickers(this.store).packs(this.acc).find((x) => x.id === p.id) ?? p;
    }

    /** Whether the reader may add to and remove from the pack shown: held, not restricted, and files can be handed over. */
    #editable(p: StickerPack | null): p is StickerPack {
        return !!p && !p.restricted && this.#held() && stickers(this.store).canCreate();
    }

    override render() {
        const p = this.#current();
        return html`<aim-sheet heading=${p?.name || t('Sticker')} style="--sheet-width: 440px">
            ${this.#menuItems().length
                ? html`<button slot="header" class="tool more" title=${t('More')} @click=${(e: Event) => this.#menu(e.currentTarget as Element)}>
                      ${icon('moreHoriz', 18)}<span class="sr-only">${t('More')}</span>
                  </button>`
                : nothing}
            ${p ? this.#pack(p) : this.#alone()}
            ${this.#action(p)}
            <input type="file" class="pick" multiple accept="image/png,image/webp,image/gif,image/jpeg,image/avif" @change=${this.#picked} />
        </aim-sheet>`;
    }

    #hero() {
        return html`<div class="hero">${stickerPicture(this.store, { url: this.url, name: this.name })}</div>`;
    }

    /** The tapped sticker alone: while its pack is fetched, or when it cannot be. */
    #alone() {
        if (this.phase === 'loading') {
            return html`${this.#hero()}
                <p class="status"><span class="spinner"></span>${t('Loading the sticker pack…')}</p>`;
        }
        return html`${this.#hero()}
            <p class="status error">${this.error}</p>`;
    }

    #pack(p: StickerPack) {
        return html`${p.summary ? html`<p class="summary dim">${p.summary}</p>` : nothing}
            <p class="count dim small">${tn('{n} sticker', '{n} stickers', p.stickers.length)}</p>
            ${p.restricted ? html`<p class="note small">${t('This pack cannot be added.')}</p>` : nothing}
            ${this.adding
                ? html`<p class="status adding" role="status">
                      <span class="spinner"></span>${t('Adding {n} of {total}…', {
                          n: Math.min(this.adding.done + 1, this.adding.total),
                          total: this.adding.total,
                      })}
                  </p>`
                : nothing}
            <div class="grid">${p.stickers.map((s) => this.#cell(p, s))}</div>`;
    }

    #cell(p: StickerPack, s: Sticker) {
        if (!this.#editable(p) || p.stickers.length < 2) {
            return html`<div class="cell" title=${s.name ?? ''}>${stickerPicture(this.store, s)}</div>`;
        }
        return html`<div
            class="cell editable"
            data-id=${s.id}
            title=${s.name ?? ''}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                if (this.#pressed) {
                    this.#pressed = false;
                    return;
                }
                this.#cellMenu(e.clientX, e.clientY, p, s);
            }}
            @pointerdown=${(e: PointerEvent) => {
                if (e.pointerType === 'mouse') return;
                this.#unpress();
                this.#pressed = false;
                const x = e.clientX;
                const y = e.clientY;
                this.#press = {
                    x,
                    y,
                    timer: setTimeout(() => {
                        this.#press = null;
                        this.#pressed = true;
                        this.#cellMenu(x, y, p, s);
                    }, LONG_PRESS_MS),
                };
            }}
            @pointermove=${(e: PointerEvent) => {
                if (this.#press && Math.hypot(e.clientX - this.#press.x, e.clientY - this.#press.y) > 10) this.#unpress();
            }}
            @pointerup=${() => this.#lift()}
            @pointercancel=${() => this.#lift()}
        >
            ${stickerPicture(this.store, s)}
        </div>`;
    }

    /** The finger lifted: a contextmenu after this is a new ask. */
    #lift() {
        this.#unpress();
        if (this.#pressed) setTimeout(() => (this.#pressed = false), 0);
    }

    #unpress() {
        if (this.#press) clearTimeout(this.#press.timer);
        this.#press = null;
    }

    #cellMenu(x: number, y: number, p: StickerPack, s: Sticker) {
        if (this.busy || this.adding) return;
        this.store.ui.menu({
            x,
            y,
            items: [{ label: t('Remove sticker'), icon: 'trash', danger: true, run: () => void this.#removeSticker(p, s) }],
        });
    }

    #action(p: StickerPack | null) {
        if (this.phase === 'loading') return nothing;
        if (!p) {
            if (!/^https:\/\//i.test(this.url)) return nothing;
            return html`<button slot="actions" class="btn save" ?disabled=${this.busy || this.saved} @click=${() => void this.#save()}>
                ${this.saved ? t('Saved') : t('Save sticker')}
            </button>`;
        }
        if (p.restricted) return nothing;
        if (this.#held()) return html`<button slot="actions" class="btn held" disabled>${this.added ? t('Added') : t('In your stickers')}</button>`;
        return html`<button slot="actions" class="btn add" ?disabled=${this.busy} @click=${() => void this.#add(p)}>${t('Add to my stickers')}</button>`;
    }

    #menuItems() {
        const p = this.#current();
        return [
            this.url && { label: t('Open picture'), icon: 'image' as const, run: () => this.#openPicture() },
            this.#editable(p) && !this.adding && { label: t('Add stickers…'), icon: 'add' as const, run: () => this.#choose() },
            p && this.#held() && { label: t('Remove pack…'), icon: 'trash' as const, danger: true, run: () => void this.#remove(p) },
        ].filter((x) => !!x);
    }

    #menu(el: Element) {
        this.store.ui.menu({ ...below(el), items: this.#menuItems() });
    }

    #openPicture() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        viewAttachment(this.store, this.url, this.mime, 'image');
    }

    async #add(p: StickerPack) {
        this.busy = true;
        try {
            await stickers(this.store).importPack(this.acc, p.uri || this.uri);
            this.added = true;
        } catch (err) {
            this.store.ui.toast(errorText(err));
        } finally {
            this.busy = false;
        }
    }

    async #remove(p: StickerPack) {
        const ok = await this.store.ui.confirm({
            title: t('Remove pack {name}?', { name: p.name || p.id }),
            text: t('It goes from your other devices too.'),
            confirm: t('Remove'),
            danger: true,
        });
        if (!ok) return;
        try {
            await stickers(this.store).removePack(this.acc, p.id);
            this.added = false;
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    #choose() {
        this.renderRoot.querySelector<HTMLInputElement>('input.pick')?.click();
    }

    #picked = async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const files = [...(input.files ?? [])];
        input.value = '';
        const p = this.#current();
        if (!files.length || !p || this.adding) return;
        if (p.stickers.length + files.length > PACK_MAX_FILES) {
            this.store.ui.toast(t('A pack holds at most {n} stickers.', { n: PACK_MAX_FILES }));
            return;
        }
        this.adding = { done: 0, total: files.length };
        try {
            const now = await stickers(this.store).addFiles(this.acc, p.id, files, (done, total) => (this.adding = { done, total }));
            if (now) this.shown = now;
        } catch (err) {
            if (err instanceof StickerAddError) {
                this.#follow(err.packId);
                this.store.ui.toast(t('Could not add {name}: {reason}', { name: err.file, reason: err.message }), 6000);
            } else this.store.ui.toast(errorText(err));
        } finally {
            this.adding = null;
        }
    };

    async #removeSticker(p: StickerPack, s: Sticker) {
        this.busy = true;
        try {
            const now = await stickers(this.store).removeSticker(this.acc, p.id, s.id);
            if (now) this.shown = now;
        } catch (err) {
            this.store.ui.toast(t('Could not remove the sticker: {reason}', { reason: errorText(err) }), 6000);
        } finally {
            this.busy = false;
        }
    }

    /** Show the pack under the id it has now, once the own list has it. */
    #follow(id: string) {
        const now = stickers(this.store).packs(this.acc).find((x) => x.id === id);
        if (now) this.shown = now;
    }

    async #save() {
        this.busy = true;
        try {
            await stickers(this.store).add(this.acc, this.url);
            this.saved = true;
        } catch (err) {
            this.store.ui.toast(errorText(err));
        } finally {
            this.busy = false;
        }
    }
}

registerSheet('sticker-pack', (props, { store }) => {
    return html`<aim-sticker-pack-sheet
        .store=${store}
        .acc=${String(props.acc ?? store.state.activeAccount)}
        .uri=${String(props.uri ?? '')}
        .url=${String(props.url ?? '')}
        .mime=${String(props.mime ?? '')}
        .name=${String(props.name ?? '')}
        .pack=${(props.pack as StickerPack | undefined) ?? null}
    ></aim-sticker-pack-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-sticker-pack-sheet': AimStickerPackSheet;
    }
}
