import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { StickerPack } from '../protocol/generated/api.js';
import type { Store } from '../state/store.js';
import { PACK_MAX_FILES, stickers } from '../state/stickers.js';
import { errorText } from '../state/observable.js';
import { rawReason } from '../state/reason.js';
import { BackendError } from '../protocol/backend.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { below } from './menus.js';
import { loadPackStickers, loadStickers, packOwner, packShareItems, removePackAsked, stickerPicture } from './sticker-pack-sheet.js';
import './sheet.js';
import { groupKeys } from './settings-rows.js';

export type PacksTab = 'all' | 'mine';

/**
 * What a failed "Create pack…" says: translated, with libtacky's reason
 * when it gave one (a picture it refused, an upload the server turned
 * down), never the page's own words for a request that went unanswered or
 * a backend that went away.
 */
export function createFailure(err: unknown): string {
    const why = err instanceof BackendError ? errorText(err).trim() : '';
    if (!why || /^(no reply in |the backend stopped|backend not started)/.test(rawReason(err))) return t('Could not create the pack');
    return t('Could not create the pack: {reason}', { reason: why });
}

/**
 * The Stickers page (the `sticker-packs` sheet), from the picker's "+" tab
 * and Preferences, Chats: WhatsApp's layout. Two tabs: "All stickers", the server's public packs
 * (`stickers catalogue`, its node urn:xmpp:stickers:0 on pubsub.<domain>,
 * where an admin's `tackyd stickers publish` and the Telegram gateway put
 * them), and "My stickers", the account's own (`stickers packs`). A pack
 * is a row: its name and summary on one line, its first five stickers
 * under them, and at the right, on All stickers, a round button: the
 * download arrow importing it or the tick saying it is held; a tap on the
 * row or the tick opens the pack sheet (`sticker-pack`). On My stickers,
 * where every pack is held, the right holds a "⋯" with what the pack takes:
 * Share… and Copy pack link (a published pack) and Remove pack… (any; no
 * Rename, which libtacky's `stickers` has no command for). My stickers
 * makes a pack from pictures ("Create pack…", `stickers create_pack`) and
 * keeps today's link and address entries on the header's "…" menu.
 */
@customElement('aim-sticker-packs-sheet')
export class AimStickerPacksSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .tabs {
                display: flex;
                gap: 4px;
                margin-bottom: 8px;
            }

            .tab {
                flex: 1;
                padding: 8px 4px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .tab[aria-selected='true'] {
                background: var(--field);
                color: var(--text-primary);
                font-weight: 600;
            }

            .packs {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            .pack {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 10px 0;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .pack:last-child {
                border-bottom: 0;
            }

            .open {
                flex: 1;
                min-width: 0;
                display: grid;
                gap: 6px;
                padding: 4px;
                margin: -4px;
                border-radius: var(--radius-control);
                text-align: left;
            }

            .open:hover {
                background: var(--menu-hover);
            }

            .line {
                display: flex;
                align-items: baseline;
                gap: 8px;
                min-width: 0;
                white-space: nowrap;
            }

            .name {
                font-weight: 600;
                flex: 0 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .summary {
                flex: 1 1 0;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* As many whole thumbnails as fit: the ones that do not wrap
               onto a second line, out of sight, rather than one cut in half. */
            .thumbs {
                display: flex;
                flex-wrap: wrap;
                align-content: flex-start;
                gap: 8px;
                height: 56px;
                overflow: hidden;
            }

            .thumbs > * {
                flex: 0 0 56px;
                width: 56px;
                height: 56px;
                display: grid;
                place-items: center;
            }

            .thumbs img {
                max-width: 100%;
                max-height: 100%;
                object-fit: contain;
            }

            .blank {
                display: block;
                width: 100%;
                height: 100%;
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

            /* WhatsApp's round button: an outlined ring with the arrow, the
               tick on a soft disc of the same size, so no state changes its
               shape: hover and keyboard focus only deepen the disc. */
            .get {
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                flex: 0 0 auto;
                border-radius: 50%;
                border: 2px solid var(--accent);
                color: var(--accent);
            }

            .get:hover:not(:disabled),
            .get:focus-visible {
                background: var(--menu-hover);
            }

            .get:disabled {
                opacity: 0.5;
                cursor: default;
            }

            .get.held {
                border-color: transparent;
                background: var(--field);
            }

            .get.held:hover,
            .get.held:focus-visible {
                background: var(--menu-hover);
            }

            /* A My stickers row's menu: the header's "…", round. */
            .pack-more {
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                flex: 0 0 auto;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .pack-more:hover,
            .pack-more:focus-visible {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .status {
                margin: 12px 0;
                color: var(--text-dim);
            }

            .status.progress {
                display: flex;
                flex-direction: column;
                gap: 6px;
            }

            .status.progress progress {
                width: 100%;
                accent-color: var(--accent);
            }

            .create {
                display: flex;
                align-items: center;
                gap: 8px;
                width: 100%;
                padding: 10px 4px;
                border-radius: var(--radius-control);
                color: var(--accent);
                font-weight: 600;
            }

            .create:hover {
                background: var(--menu-hover);
            }

            form.new {
                padding: 8px 0 4px;
                border-bottom: var(--hairline-width) solid var(--hairline);
                margin-bottom: 4px;
            }

            form.new .row-inline {
                justify-content: flex-end;
            }

            input[type='file'] {
                display: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) tab: PacksTab = 'all';

    /** The "Create pack…" form is out. */
    @state() private creating = false;
    @state() private packName = '';
    @state() private packSummary = '';
    @state() private busy = false;
    /** The packs being imported from a row's button, by id. */
    @state() private importing: ReadonlySet<string> = new Set();

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.#off = [stickers(this.store).subscribe(() => this.requestUpdate()), this.store.subscribe(() => this.requestUpdate())];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
    }

    #list(): readonly StickerPack[] | null {
        const s = stickers(this.store);
        return this.tab === 'all' ? s.catalogue(this.acc) : s.packs(this.acc);
    }

    override updated() {
        // The account's own packs are the reader's; the catalogue's are
        // their publishers' files, under stickers' own auto-download choice,
        // but for the URLs the account's own
        // packs name: a held id alone is the publisher's word.
        for (const p of this.#list() ?? []) {
            const list = p.stickers.slice(0, 5);
            if (this.tab !== 'all') loadStickers(this.store, list);
            else loadPackStickers(this.store, this.acc, list, packOwner(p.uri), p.held === true || stickers(this.store).holds(this.acc, p));
        }
    }

    override render() {
        const s = stickers(this.store);
        return html`<aim-sheet data-sheet="sticker-packs" heading=${t('Stickers')}>
            <div slot="header" class="tools">
                ${this.tab === 'all'
                    ? html`<button class="tool refresh" title=${t('Refresh')} ?disabled=${s.catalogueLoading(this.acc)} @click=${() => s.refreshCatalogue(this.acc)}>
                          ${icon('refresh', 18)}<span class="sr-only">${t('Refresh')}</span>
                      </button>`
                    : nothing}
                <button class="tool more" title=${t('More')} @click=${(e: Event) => this.#more(e.currentTarget as Element)}>
                    ${icon('moreHoriz', 18)}<span class="sr-only">${t('More')}</span>
                </button>
            </div>
            <div class="tabs" role="tablist" @keydown=${groupKeys}>
                <button class="tab" role="tab" data-tab="all" aria-selected=${this.tab === 'all' ? 'true' : 'false'} @click=${() => (this.tab = 'all')}>
                    ${t('All stickers')}
                </button>
                <button class="tab" role="tab" data-tab="mine" aria-selected=${this.tab === 'mine' ? 'true' : 'false'} @click=${() => (this.tab = 'mine')}>
                    ${t('My stickers')}
                </button>
            </div>
            ${this.tab === 'all' ? this.#all() : this.#mine()}
        </aim-sheet>`;
    }

    #all() {
        const s = stickers(this.store);
        const list = s.catalogue(this.acc);
        if (!list) return html`<p class="status">${t('Loading…')}</p>`;
        if (s.catalogueError(this.acc)) return html`<p class="status error">${s.catalogueError(this.acc)}</p>`;
        if (!list.length) {
            return html`<p class="status empty">
                ${t('No public packs on this server yet.')}
                <br /><span class="small">${t('An admin can publish packs, or import them from Telegram.')}</span>
            </p>`;
        }
        return html`<ul class="packs">${list.map((p) => this.#row(p))}</ul>`;
    }

    #mine() {
        const s = stickers(this.store);
        const list = s.packs(this.acc);
        return html`${this.creating ? this.#form() : html`<button class="create" @click=${this.#startCreate}>${icon('add', 18)}${t('Create pack…')}</button>`}
            ${this.#progress()}
            ${s.error(this.acc) ? html`<p class="status error">${s.error(this.acc)}</p>` : nothing}
            ${list.length
                ? html`<ul class="packs">${list.map((p) => this.#row(p))}</ul>`
                : html`<p class="status empty">${t('You have no sticker packs yet: add one from All stickers, or create one.')}</p>`}`;
    }

    #row(p: StickerPack) {
        const held = stickers(this.store).holds(this.acc, p);
        const busy = this.importing.has(p.id);
        return html`<li class="pack" data-id=${p.id}>
            <button class="open" title=${p.name} @click=${() => this.#open(p)}>
                <span class="line">
                    <span class="name">${p.name || p.id}</span>
                    <span class="summary">${p.summary || tn('{n} sticker', '{n} stickers', p.stickers.length)}</span>
                </span>
                <span class="thumbs">${p.stickers.slice(0, 5).map((st) => html`<span>${stickerPicture(this.store, st)}</span>`)}</span>
            </button>
            ${this.tab === 'mine'
                ? html`<button class="pack-more" title=${t('More')} aria-label=${t('Actions for {name}', { name: p.name || p.id })} @click=${(e: Event) => this.#packMenu(p, e.currentTarget as Element)}>
                      ${icon('moreHoriz', 18)}
                  </button>`
                : held
                ? html`<button class="get held" title=${t('In your stickers')} @click=${() => this.#open(p)}>
                      ${icon('check', 22)}<span class="sr-only">${t('In your stickers')}</span>
                  </button>`
                : p.restricted
                  ? nothing
                  : html`<button class="get import" title=${t('Add to my stickers')} ?disabled=${busy} @click=${() => void this.#import(p)}>
                        ${icon('download', 18)}<span class="sr-only">${t('Add to my stickers')}</span>
                    </button>`}
        </li>`;
    }

    /**
     * A pack being made: "Uploading 3 of 40…" from libtacky's
     * `<CreateProgress>`, a plain "Creating…" until the first one.
     */
    #progress() {
        const s = stickers(this.store);
        if (!s.creating(this.acc)) return nothing;
        const p = s.createProgress(this.acc);
        const text =
            p && p.total > 0 ? t('Uploading {n} of {total}…', { n: Math.min(p.done + 1, p.total), total: p.total }) : t('Creating…');
        return html`<p class="status progress" role="status">
            ${text}
            ${p && p.total > 0
                ? html`<progress max=${p.total} .value=${Math.min(p.done, p.total)}></progress>`
                : html`<progress></progress>`}
        </p>`;
    }

    #open(p: StickerPack) {
        this.store.ui.open('sticker-pack', { acc: this.acc, uri: p.uri ?? '', pack: p });
    }

    /** A My stickers row's "⋯": what the pack supports, Remove last. */
    #packMenu(p: StickerPack, el: Element) {
        this.store.ui.menu({
            ...below(el),
            items: [
                ...packShareItems(this.store, p),
                { label: t('Remove pack…'), icon: 'trash', danger: true, run: () => void removePackAsked(this.store, this.acc, p) },
            ],
        });
    }

    async #import(p: StickerPack) {
        if (!p.uri) return;
        this.importing = new Set([...this.importing, p.id]);
        try {
            await stickers(this.store).importPack(this.acc, p.uri);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        } finally {
            const left = new Set(this.importing);
            left.delete(p.id);
            this.importing = left;
        }
    }

    #startCreate = () => {
        if (!stickers(this.store).canCreate()) {
            this.store.ui.toast(t('This version cannot make a pack from files.'));
            return;
        }
        this.creating = true;
    };

    #form() {
        return html`<form class="new" @submit=${this.#choose}>
            <label class="field"><span>${t('Pack name')}</span>
                <input type="text" class="pack-name" autofocus .value=${this.packName} @input=${(e: Event) => (this.packName = (e.target as HTMLInputElement).value)} />
            </label>
            <label class="field"><span>${t('Summary (optional)')}</span>
                <input type="text" class="pack-summary" .value=${this.packSummary} @input=${(e: Event) => (this.packSummary = (e.target as HTMLInputElement).value)} />
            </label>
            <p class="caption">${t('Then pick up to {n} pictures; they are uploaded to your server.', { n: PACK_MAX_FILES })}</p>
            <div class="row-inline">
                <button type="button" class="btn btn--quiet" ?disabled=${this.busy} @click=${() => (this.creating = false)}>${t('Cancel')}</button>
                <button type="submit" class="btn choose" ?disabled=${!this.packName.trim() || this.busy}>${this.busy ? t('Creating…') : t('Choose pictures…')}</button>
            </div>
            <input type="file" multiple accept="image/png,image/webp,image/gif,image/jpeg,image/avif" @change=${this.#picked} />
        </form>`;
    }

    #choose = (e: Event) => {
        e.preventDefault();
        if (!this.packName.trim() || this.busy) return;
        this.renderRoot.querySelector<HTMLInputElement>('input[type="file"]')?.click();
    };

    #picked = async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const files = [...(input.files ?? [])];
        input.value = '';
        if (!files.length) return;
        if (files.length > PACK_MAX_FILES) {
            this.store.ui.toast(t('A pack holds at most {n} stickers.', { n: PACK_MAX_FILES }));
            return;
        }
        this.busy = true;
        try {
            await stickers(this.store).createPack(this.acc, this.packName.trim(), this.packSummary.trim(), files);
            this.creating = false;
            this.packName = '';
            this.packSummary = '';
        } catch (err) {
            this.store.ui.toast(createFailure(err), 6000);
        } finally {
            this.busy = false;
        }
    };

    #more(el: Element) {
        this.store.ui.menu({
            ...below(el),
            items: [
                { label: t('Add sticker from link…'), icon: 'link', run: () => void this.#add() },
                { label: t('Import pack from address…'), icon: 'download', run: () => void this.#importAddress() },
            ],
        });
    }

    async #add() {
        const url = (await this.store.ui.prompt({
            title: t('Add sticker from link'),
            text: t('A picture at an https: link goes into your own pack, on all your devices.'),
            label: t('Link'),
            placeholder: 'https://…',
            confirm: t('Add'),
            required: true,
        }))?.trim();
        if (!url) return;
        if (!/^https:\/\/\S+$/i.test(url)) {
            this.store.ui.toast(t('Only an https: link can be added.'));
            return;
        }
        try {
            await stickers(this.store).add(this.acc, url);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    async #importAddress() {
        const uri = (await this.store.ui.prompt({
            title: t('Import pack'),
            label: t('Pack address'),
            placeholder: 'xmpp:… https://…',
            confirm: t('Import'),
            required: true,
        }))?.trim();
        if (!uri) return;
        if (!/^(xmpp:|https:\/\/)\S+$/i.test(uri)) {
            this.store.ui.toast(t('A pack address begins with xmpp: or https:.'));
            return;
        }
        try {
            await stickers(this.store).importPack(this.acc, uri);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }
}

registerDialog('sticker-packs', { surfaces: ['modal'], width: '520px', height: '80%' }, (props, { store }) => {
    const tab: PacksTab = props.tab === 'mine' ? 'mine' : 'all';
    return html`<aim-sticker-packs-sheet .store=${store} .acc=${String(props.acc ?? store.state.activeAccount)} .tab=${tab}></aim-sticker-packs-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-sticker-packs-sheet': AimStickerPacksSheet;
    }
}
