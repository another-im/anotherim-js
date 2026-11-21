import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { Sticker, StickerPack } from '../protocol/generated/api.js';
import { matchesSticker, stickers, type PackSticker } from '../state/stickers.js';
import { errorText } from '../state/observable.js';
import { drafts } from '../state/drafts.js';
import { askOfflineSend } from '../state/offline-send.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { loadStickers, stickerPicture } from './sticker-pack-sheet.js';
import './sticker-packs-sheet.js';
import './sheet.js';
import { groupKeys } from './settings-rows.js';

/** The clock tab's key among the packs' ids. */
const RECENT = '\nrecent';

/**
 * The composer's sticker picker (XEP-0449), over the field on a wide window
 * (`floating`, slotted into the composer by the chat view) and in the
 * `stickers` sheet on a phone. A search field over everything (a sticker's
 * name and its `suggest` words, as Gajim searches); a row of tabs, the
 * clock first (the account's last sent stickers, `Stickers.recents`), then
 * each pack as its first sticker's picture, and "+" for the Stickers page;
 * under them the pack's name and its stickers in square cells, a tap
 * sending one to the open chat, a right click or a long press offering Send
 * and Open pack. The pictures come the attachment way (`Store.
 * loadAttachment`, the reader's own ask: the packs are the reader's).
 * `dismiss` (a sticker sent, Esc over the field, a sheet opened from here)
 * tells the owner to close it.
 */
@customElement('aim-sticker-picker')
export class AimStickerPicker extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                flex-direction: column;
                min-height: 0;
                height: 100%;
            }

            :host([floating]) {
                position: absolute;
                left: var(--gutter);
                bottom: calc(100% - 4px);
                z-index: 3;
                width: min(400px, calc(100% - 2 * var(--gutter)));
                height: min(420px, 60vh);
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-card);
                box-shadow: var(--shadow-raised);
                overflow: hidden;
            }

            .search {
                flex: 0 0 auto;
                padding: 8px 8px 4px;
            }

            .search input {
                width: 100%;
                padding: 7px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            .search input:focus-visible {
                outline: none;
                border-color: var(--accent);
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
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 40px;
                height: 40px;
                padding: 6px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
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

            .tabs img {
                width: 28px;
                height: 28px;
                object-fit: contain;
            }

            .tabs .blank {
                width: 28px;
                height: 28px;
            }

            .blank {
                display: block;
                width: 100%;
                height: 100%;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .panel {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                padding: 0 8px 8px;
            }

            h3 {
                margin: 10px 4px 6px;
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--text-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
                grid-auto-rows: 72px;
                gap: 4px;
            }

            .grid button {
                display: grid;
                place-items: center;
                min-width: 0;
                padding: 4px;
                border-radius: var(--radius-control);
                overflow: hidden;
            }

            .grid button:hover,
            .grid button:focus-visible {
                background: var(--menu-hover);
                outline: 2px solid var(--accent);
                outline-offset: -2px;
            }

            .grid img {
                width: 100%;
                height: 100%;
                min-height: 0;
                object-fit: contain;
                pointer-events: none;
            }

            .empty {
                margin: 0;
                padding: 16px 4px;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    /** Over the composer's field rather than in a sheet. */
    @property({ type: Boolean, reflect: true }) floating = false;

    /** The tab shown: a pack's id, RECENT, or '' for the first there is. */
    @state() private tab = '';
    @state() private query = '';

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.#off = [stickers(this.store).subscribe(() => this.requestUpdate()), this.store.subscribe(() => this.requestUpdate())];
        this.addEventListener('keydown', this.#onKey);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
        this.removeEventListener('keydown', this.#onKey);
    }

    /** The tab shown: the one picked while it is there, else the clock when it has any, else the first pack. */
    #shown(packs: readonly StickerPack[], recents: readonly PackSticker[]): string {
        if (this.tab === RECENT && recents.length) return RECENT;
        if (packs.some((p) => p.id === this.tab)) return this.tab;
        return recents.length ? RECENT : (packs[0]?.id ?? '');
    }

    /** What the panel draws: one section per pack (or the clock), each with its stickers. */
    #sections(packs: readonly StickerPack[], recents: readonly PackSticker[], tab: string) {
        const q = this.query.trim();
        if (q) {
            return packs
                .map((p) => ({ key: p.id, title: p.name || p.id, items: p.stickers.filter((s) => matchesSticker(s, q)).map((sticker) => ({ pack: p, sticker })) }))
                .filter((s) => s.items.length);
        }
        if (tab === RECENT) return [{ key: RECENT, title: t('Recently sent'), items: recents }];
        const p = packs.find((x) => x.id === tab);
        return p ? [{ key: p.id, title: p.name || p.id, items: p.stickers.map((sticker) => ({ pack: p, sticker })) }] : [];
    }

    override render() {
        const s = stickers(this.store);
        const packs = s.packs(this.acc);
        const recents = s.recents(this.acc);
        const tab = this.#shown(packs, recents);
        const sections = this.#sections(packs, recents, tab);
        return html`<div class="search">
                <input
                    type="search"
                    placeholder=${t('Search stickers')}
                    aria-label=${t('Search stickers')}
                    .value=${this.query}
                    @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
                />
            </div>
            <div class="tabs" role="tablist" aria-label=${t('Sticker packs')} @keydown=${groupKeys}>
                ${recents.length
                    ? html`<button role="tab" class="recent" aria-selected=${!this.query && tab === RECENT ? 'true' : 'false'} title=${t('Recently sent')} @click=${() => this.#pick(RECENT)}>
                          ${icon('schedule', 20)}<span class="sr-only">${t('Recently sent')}</span>
                      </button>`
                    : nothing}
                ${packs.map(
                    (p) => html`<button
                        role="tab"
                        class="pack"
                        aria-selected=${!this.query && p.id === tab ? 'true' : 'false'}
                        title=${p.name || p.id}
                        @click=${() => this.#pick(p.id)}
                        @contextmenu=${(e: MouseEvent) => {
                            e.preventDefault();
                            this.store.ui.menu({ x: e.clientX, y: e.clientY, items: [this.#openItem(p), this.#removeItem(p)] });
                        }}
                    >
                        ${p.stickers[0] ? stickerPicture(this.store, p.stickers[0]) : html`<span class="blank"></span>`}
                        <span class="sr-only">${p.name || p.id}</span>
                    </button>`,
                )}
                <button class="more" title=${t('Add stickers')} @click=${this.#openPage}>
                    ${icon('add', 20)}<span class="sr-only">${t('Add stickers')}</span>
                </button>
            </div>
            <div class="panel" role="tabpanel">
                ${sections.map(
                    (sec) => html`<h3>${sec.title}</h3>
                        <div class="grid">${sec.items.map((it) => this.#cell(it.pack, it.sticker))}</div>`,
                )}
                ${!sections.length ? this.#empty(packs.length > 0) : nothing}
            </div>`;
    }

    #empty(any: boolean) {
        const err = stickers(this.store).error(this.acc);
        if (any) return html`<p class="empty">${t('No sticker matches that.')}</p>`;
        return html`<p class="empty">${t('No stickers yet: find packs with +.')}</p>
            ${err ? html`<p class="empty error">${err}</p>` : nothing}`;
    }

    #cell(pack: StickerPack, st: Sticker) {
        const name = st.name || '';
        return html`<button
            class="sticker"
            title=${name}
            aria-label=${name || t('Sticker')}
            @click=${() => this.#send(pack, st.id)}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                this.store.ui.menu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [{ label: t('Send'), icon: 'send', run: () => void this.#send(pack, st.id) }, this.#openItem(pack)],
                });
            }}
        >
            ${stickerPicture(this.store, st)}
        </button>`;
    }

    override updated() {
        // The pictures drawn, each asked for once: a failed one waits for
        // the picker to be opened again rather than looping.
        const s = stickers(this.store);
        const packs = s.packs(this.acc);
        const recents = s.recents(this.acc);
        const tab = this.#shown(packs, recents);
        loadStickers(this.store, packs.map((p) => p.stickers[0]).filter((x): x is Sticker => !!x));
        for (const sec of this.#sections(packs, recents, tab)) loadStickers(this.store, sec.items.map((it) => it.sticker));
    }

    #pick(tab: string) {
        this.query = '';
        this.tab = tab;
    }

    async #send(pack: StickerPack, stickerId: string) {
        this.#dismiss();
        // A sticker is a send: asked first while the account is not connected (state/offline-send.ts).
        if (!(await askOfflineSend(this.store, this.acc))) return;
        // The reply waiting over the composer goes with the sticker, and its
        // banner goes once it is sent, as Send takes it with words (the
        // user, 2026-11-18: "replies with stickers do not work").
        const d = drafts(this.store);
        const replyTo = d.get(this.acc, this.jid).reply?.key ?? '';
        try {
            await stickers(this.store).send(this.acc, this.jid, pack.id, stickerId, replyTo);
            if (replyTo && d.get(this.acc, this.jid).reply?.key === replyTo) d.cancelReply(this.acc, this.jid);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    #dismiss() {
        this.dispatchEvent(new CustomEvent('dismiss', { bubbles: true, composed: true }));
    }

    #openPage = () => {
        this.#dismiss();
        this.store.ui.open('sticker-packs', { acc: this.acc, tab: 'all' });
    };

    #openItem(p: StickerPack) {
        return {
            label: t('Open pack'),
            icon: 'sticker' as const,
            run: () => {
                this.#dismiss();
                this.store.ui.open('sticker-pack', { acc: this.acc, uri: p.uri ?? '', pack: p });
            },
        };
    }

    #removeItem(p: StickerPack) {
        return { label: t('Remove pack…'), icon: 'trash' as const, danger: true, separator: true, run: () => void this.#remove(p) };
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
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    #onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || !this.floating) return;
        e.stopPropagation();
        this.#dismiss();
    };
}

registerDialog('stickers', { surfaces: ['modal'], height: '70%' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-sheet data-sheet="stickers" heading=${t('Stickers')} style="--pad: 0">
        <aim-sticker-picker .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} @dismiss=${close}></aim-sticker-picker>
    </aim-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-sticker-picker': AimStickerPicker;
    }
}
