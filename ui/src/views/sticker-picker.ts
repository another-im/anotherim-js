import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { StickerPack } from '../protocol/generated/api.js';
import { stickers } from '../state/stickers.js';
import { errorText } from '../state/observable.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { below } from './menus.js';
import './sheet.js';

/**
 * The composer's sticker picker (XEP-0449): the account's packs as tabs,
 * each a grid of its stickers, a tap sending one to the open chat. Over the
 * field on a wide window (`floating`, slotted into the composer by the chat
 * view), in the `stickers` sheet on a phone. The "+" tab adds a picture from
 * a link, imports a pack, or removes the pack shown; a pack's tab offers the
 * removal on its own menu too. The pictures come the attachment way
 * (`Store.loadAttachment`, the reader's own ask: the packs are the reader's).
 * `dismiss` (a sticker sent, or Esc over the field) tells the owner to close it.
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
                width: min(440px, calc(100% - 2 * var(--gutter)));
                height: min(360px, 50vh);
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-card);
                box-shadow: var(--shadow-raised);
                overflow: hidden;
            }

            .tabs {
                display: flex;
                gap: 2px;
                padding: 4px;
                overflow-x: auto;
                border-bottom: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            .tabs button {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                min-width: 36px;
                padding: 6px 10px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
                white-space: nowrap;
            }

            .tabs button[aria-selected='true'] {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .grid {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
                grid-auto-rows: 96px;
                gap: 4px;
                padding: 6px;
            }

            .grid button {
                display: grid;
                place-items: center;
                padding: 4px;
                border-radius: var(--radius-control);
                overflow: hidden;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .grid button:hover,
            .grid button:focus-visible {
                background: var(--menu-hover);
            }

            .grid img {
                max-width: 100%;
                max-height: 100%;
                object-fit: contain;
            }

            .empty {
                margin: 0;
                padding: 16px;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    /** Over the composer's field rather than in a sheet. */
    @property({ type: Boolean, reflect: true }) floating = false;

    /** The pack shown, by id; the first when it is gone. */
    @state() private tab = '';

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

    #shown(packs: readonly StickerPack[]): StickerPack | undefined {
        return packs.find((p) => p.id === this.tab) ?? packs[0];
    }

    override render() {
        const s = stickers(this.store);
        const packs = s.packs(this.acc);
        const pack = this.#shown(packs);
        return html`<div class="tabs" role="tablist" aria-label=${t('Sticker packs')}>
                ${packs.map(
                    (p) => html`<button
                        role="tab"
                        aria-selected=${p === pack ? 'true' : 'false'}
                        title=${p.summary || p.name}
                        @click=${() => (this.tab = p.id)}
                        @contextmenu=${(e: MouseEvent) => {
                            e.preventDefault();
                            this.store.ui.menu({ x: e.clientX, y: e.clientY, items: [this.#removeItem(p)] });
                        }}
                    >
                        ${p.name || p.id}
                    </button>`,
                )}
                <button class="more" title=${t('Add stickers')} @click=${(e: Event) => this.#more(e.currentTarget as Element, pack)}>
                    ${icon('add', 18)}<span class="sr-only">${t('Add stickers')}</span>
                </button>
            </div>
            ${pack
                ? html`<div class="grid" role="tabpanel">${pack.stickers.map((st) => this.#cell(pack, st))}</div>`
                : html`<p class="empty">${t('No stickers yet: add one from a link, or import a pack, with +.')}</p>
                      ${s.error(this.acc) ? html`<p class="empty error">${s.error(this.acc)}</p>` : nothing}`}`;
    }

    #cell(pack: StickerPack, st: StickerPack['stickers'][number]) {
        const tr = st.url ? this.store.state.transfers[st.url] : undefined;
        const name = st.name || '';
        return html`<button class="sticker" title=${name} @click=${() => this.#send(pack, st.id)}>
            ${tr?.state === 'done' ? html`<img src=${tr.src} alt=${name} />` : html`<span>${name || t('Sticker')}</span>`}
        </button>`;
    }

    override updated() {
        // The shown pack's pictures, each asked for once: a failed one
        // waits for the picker to be opened again rather than looping.
        const pack = this.#shown(stickers(this.store).packs(this.acc));
        for (const st of pack?.stickers ?? []) {
            if (st.url && !this.store.state.transfers[st.url]) this.store.loadAttachment(st.url, st.mime);
        }
    }

    async #send(pack: StickerPack, stickerId: string) {
        this.dispatchEvent(new CustomEvent('dismiss', { bubbles: true, composed: true }));
        try {
            await stickers(this.store).send(this.acc, this.jid, pack.id, stickerId);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    #removeItem(p: StickerPack) {
        return { label: t('Remove pack…'), icon: 'trash' as const, danger: true, run: () => void this.#remove(p) };
    }

    #more(el: Element, pack: StickerPack | undefined) {
        this.store.ui.menu({
            ...below(el),
            items: [
                { label: t('Add sticker from link…'), icon: 'link', run: () => void this.#add() },
                { label: t('Import pack…'), icon: 'download', run: () => void this.#import() },
                pack && { ...this.#removeItem(pack), separator: true },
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

    async #import() {
        const uri = (await this.store.ui.prompt({
            title: t('Import pack'),
            label: t('Pack address'),
            placeholder: 'xmpp:… https://…',
            confirm: t('Import'),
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
        this.dispatchEvent(new CustomEvent('dismiss', { bubbles: true, composed: true }));
    };
}

registerSheet('stickers', (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-sheet heading=${t('Stickers')} style="--sheet-height: 70%">
        <aim-sticker-picker .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} @dismiss=${close}></aim-sticker-picker>
    </aim-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-sticker-picker': AimStickerPicker;
    }
}
