import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Sticker, StickerPack } from '../protocol/generated/api.js';
import type { Store } from '../state/store.js';
import { PACK_MAX_FILES, StickerAddError, stickers } from '../state/stickers.js';
import { errorText } from '../state/observable.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { below } from './menus.js';
import { holdUntilLift } from './hold-until-lift.js';
import { touchWords } from './pointer-words.js';
import { viewAttachment } from './media-viewer.js';
import './sheet.js';

/** How long a finger rests on a sticker before its menu opens. */
const LONG_PRESS_MS = 500;

/**
 * A sticker's picture, the attachment way, else a dim square the size of
 * the cell; one stickers' auto-download choice declined (`idle`) is a square to tap,
 * which loads it as the reader's own ask.
 */
export function stickerPicture(store: Store, s: Pick<Sticker, 'url' | 'name'> & { mime?: string }) {
    const tr = s.url ? store.state.transfers[s.url] : undefined;
    if (tr?.state === 'done') return html`<img src=${tr.src} alt=${s.name ?? ''} draggable="false" />`;
    if (s.url && (tr?.state === 'idle' || tr?.state === 'failed')) {
        const url = s.url;
        return html`<button
            class="blank load"
            title=${tr.state === 'failed' ? t('Try again') : touchWords() ? t('Tap to load') : t('Click to load')}
            aria-label=${tr.state === 'failed' ? t('Try again') : touchWords() ? t('Tap to load') : t('Click to load')}
            @click=${(e: Event) => {
                e.stopPropagation();
                store.loadAttachment(url, s.mime ?? '');
            }}
        >
            ${icon('download', 18)}
        </button>`;
    }
    return html`<span class="blank"></span>`;
}

/** How many pictures of others' packs are fetched at once. */
export const STICKER_FETCHES = 4;

/** Per store: the previews waiting for a slot, and the ones fetching. */
const queues = new WeakMap<Store, { waiting: Map<string, { from: string; mime: string; size?: number; hash?: string }>; running: Set<string> }>();

function pump(store: Store): void {
    const q = queues.get(store);
    if (!q) return;
    // Read afresh each time: a want changes the state under us.
    const stateOf = (url: string): string | undefined => store.state.transfers[url]?.state;
    for (const url of q.running) if (stateOf(url) !== 'active') q.running.delete(url);
    for (const [url, s] of q.waiting) {
        if (q.running.size >= STICKER_FETCHES) break;
        q.waiting.delete(url);
        if (stateOf(url)) continue;
        store.autoloadSticker(url, s.from, s.mime, s.size, s.hash);
        if (stateOf(url) === 'active') q.running.add(url);
    }
}

/**
 * Ask for the pictures not asked for yet. `from` empty: the reader's own
 * stickers (the picker, a held pack), loaded as the reader's ask. Else the
 * JID whose files they are (a pack's publisher, the catalogue's service):
 * fetched as the client's own decision, under stickers' own auto-download
 * choice (from contacts, or off), https only, 512 KiB each, checked
 * against the hash the pack names, a few at a time: a pack must not fetch
 * every URL it names, uncapped, from anybody's host.
 */
export function loadStickers(store: Store, list: ReadonlyArray<Pick<Sticker, 'url' | 'mime' | 'size'> & { hash?: string }>, from = ''): void {
    if (!from) {
        for (const s of list) if (s.url && !store.state.transfers[s.url]) store.loadAttachment(s.url, s.mime);
        return;
    }
    let q = queues.get(store);
    if (!q) {
        q = { waiting: new Map(), running: new Set() };
        queues.set(store, q);
        store.subscribe(() => pump(store));
    }
    for (const s of list) {
        if (s.url && !store.state.transfers[s.url] && !q.waiting.has(s.url)) {
            q.waiting.set(s.url, { from, mime: s.mime, size: s.size || undefined, hash: s.hash || undefined });
        }
    }
    pump(store);
}

/**
 * A pack's pictures, each judged by its URL: one the account's own packs
 * name is the reader's (loaded as the reader's ask), any other `from`'s
 * files under stickers' own auto-download choice. A pack that looks held (`held`: by its
 * id, the publisher's word) waits until the account's own list is read, so
 * that no URL of a copy declaring a held pack's id passes for the reader's.
 */
export function loadPackStickers(
    store: Store,
    acc: string,
    list: ReadonlyArray<Pick<Sticker, 'url' | 'mime' | 'size'> & { hash?: string }>,
    from: string,
    held: boolean,
): void {
    const s = stickers(store);
    const mine: Array<Pick<Sticker, 'url' | 'mime' | 'size'>> = [];
    const theirs: Array<Pick<Sticker, 'url' | 'mime' | 'size'> & { hash?: string }> = [];
    for (const x of list) {
        if (!x.url) continue;
        const own = s.ownsUrl(acc, x.url);
        if (own === null && held) return;
        (own ? mine : theirs).push(x);
    }
    if (mine.length) loadStickers(store, mine);
    if (theirs.length) loadStickers(store, theirs, from || '?');
}

/** The JID a pack's import URI names (`xmpp:JID?pubsub;...`): whose files its stickers are; '' when it names none. */
export function packOwner(uri: string | undefined): string {
    const m = /^xmpp:([^?#]+)/i.exec(uri ?? '');
    if (!m) return '';
    try {
        return decodeURIComponent(m[1]!);
    } catch {
        return m[1]!;
    }
}

/**
 * A held pack's removal, asked first: `stickers remove_pack` takes it off the
 * account on every device, whoever made it. Answers whether it went.
 */
export async function removePackAsked(store: Store, acc: string, p: StickerPack): Promise<boolean> {
    const ok = await store.ui.confirm({
        title: t('Remove pack {name}?', { name: p.name || p.id }),
        text: t('It goes from your other devices too.'),
        confirm: t('Remove'),
        danger: true,
    });
    if (!ok) return false;
    try {
        await stickers(store).removePack(acc, p.id);
        return true;
    } catch (err) {
        store.ui.toast(errorText(err));
        return false;
    }
}

/**
 * The menu items that hand a pack's address on, for someone else's Import
 * pack from address…: the platform's share sheet where there is one, and a
 * copy of the link. None for a restricted pack (never published) or one
 * with no address.
 */
export function packShareItems(store: Store, p: StickerPack) {
    const uri = p.uri;
    if (!uri || p.restricted) return [];
    const share = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
    return [
        share && { label: t('Share…'), icon: 'share' as const, run: () => void navigator.share({ text: uri }).catch(() => undefined) },
        { label: t('Copy pack link'), icon: 'link' as const, run: () => store.ui.copy(uri, t('Link copied')) },
    ].filter((x) => !!x);
}

/**
 * The sticker pack sheet: what a tap on a sticker in a chat opens, and a
 * row of the Stickers page. Given the pack's URI (`Message.
 * sticker_pack_uri`) it asks `stickers fetch_pack` -- the tapped sticker
 * large and a line saying so meanwhile -- and draws the pack's name,
 * summary and count and its stickers in a grid, with one button: "Add to
 * my stickers" (`import_pack`), or "In your stickers" when the account
 * holds it, whose removal is on the sheet's menu. A restricted pack says it
 * cannot be added. A sticker with no pack, or one that could not be
 * fetched, is offered on its own: "Save sticker" puts it in the account's
 * own pack (`stickers add`). The picture as a file is on the menu ("Open
 * picture", the media viewer). A held pack that is not restricted grows
 * and shrinks here: "Add stickers…" on the menu adds picked pictures
 * in one republish (`stickers add -paths -pack_id`), and a long press or a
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

            /* A picture the auto-download choice declined: a tap loads it. */
            button.blank.load {
                display: grid;
                place-items: center;
                width: 100%;
                height: 100%;
                min-height: 32px;
                padding: 0;
                border: 0;
                color: var(--text-dim);
                cursor: pointer;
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
    /** Who sent the tapped sticker: whose files a pack naming no publisher's JID is judged as. */
    @property({ type: String }) from = '';
    /** A pack already in hand (the Stickers page's row): drawn as it is, nothing fetched. */
    @property({ attribute: false }) pack: StickerPack | null = null;

    @state() private phase: 'loading' | 'ready' | 'failed' = 'loading';
    @state() private shown: StickerPack | null = null;
    @state() private error = '';
    @state() private busy = false;
    /** Added from here: the button says "Added" rather than "In your stickers". */
    @state() private added = false;
    @state() private saved = false;
    /** "Add stickers…" under way. */
    @state() private adding = false;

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
        // The pictures drawn: a held pack's as the account's own copy has
        // them, never the fetched copy's.
        // Each URL the account's own packs name is the reader's own; any
        // other is the publisher's files, under stickers' own auto-download choice.
        // The tapped sticker's own URL is its sender's choice, judged as
        // the sender's; the pack's URI names
        // the JID whose node holds the pack's own pictures.
        const from = packOwner(this.shown?.uri || this.uri) || this.from || '?';
        if (this.url && this.phase !== 'ready') loadPackStickers(this.store, this.acc, [{ url: this.url, mime: this.mime }], this.from || '?', false);
        const p = this.#current();
        if (p) loadPackStickers(this.store, this.acc, p.stickers, from, this.#held());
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
        return html`<aim-sheet data-sheet="sticker-pack" heading=${p?.name || t('Sticker')}>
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
                      <span class="spinner"></span>${t('Adding the stickers…')}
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
                // A mouse's right click after a long press must not be taken
                // for that press's own late contextmenu.
                this.#pressed = false;
                if (e.pointerType === 'mouse') return;
                this.#unpress();
                const x = e.clientX;
                const y = e.clientY;
                const held = e.currentTarget as HTMLElement;
                this.#press = {
                    x,
                    y,
                    timer: setTimeout(() => {
                        this.#press = null;
                        this.#pressed = true;
                        this.#cellMenu(x, y, p, s);
                        // The finger is still down on the menu now: what the
                        // engine makes of the same touch must not close it or
                        // pick from it.
                        holdUntilLift(held);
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
            // The pack's address, for someone else's Import pack from address… (none for a restricted pack, never published).
            ...(p ? packShareItems(this.store, p) : []),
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
        if (await removePackAsked(this.store, this.acc, p)) this.added = false;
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
        // What one `stickers add -paths` takes at most.
        if (files.length > PACK_MAX_FILES) {
            this.store.ui.toast(t('A pack holds at most {n} stickers.', { n: PACK_MAX_FILES }));
            return;
        }
        this.adding = true;
        try {
            const now = await stickers(this.store).addFiles(this.acc, p.id, files);
            if (now) this.shown = now;
        } catch (err) {
            // Nothing was added: libtacky leaves the pack as it was.
            this.store.ui.toast(
                t('Could not add the stickers: {reason}', { reason: err instanceof StickerAddError ? err.message : errorText(err) }),
                6000,
            );
        } finally {
            this.adding = false;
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

registerDialog('sticker-pack', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    return html`<aim-sticker-pack-sheet
        .store=${store}
        .acc=${String(props.acc ?? store.state.activeAccount)}
        .uri=${String(props.uri ?? '')}
        .url=${String(props.url ?? '')}
        .mime=${String(props.mime ?? '')}
        .name=${String(props.name ?? '')}
        .from=${String(props.from ?? '')}
        .pack=${(props.pack as StickerPack | undefined) ?? null}
    ></aim-sticker-pack-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-sticker-pack-sheet': AimStickerPackSheet;
    }
}
