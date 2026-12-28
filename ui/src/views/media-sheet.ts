import { LitElement, css, html } from 'lit';
import { mux } from '../state/mux.js';
import { withheld, withheldNow } from '../state/mux-rights.js';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { rememberEmoji } from '../state/emoji-recents.js';
import { gifs, type SavedGif } from '../state/gifs.js';
import { apps, appAccept, type SavedApp } from '../state/apps.js';
import { errorText } from '../state/observable.js';
import { askOfflineSend } from '../state/offline-send.js';
import { registerDialog } from './sheets/registry.js';
import { emptyStyles, listEmpty } from './list-row.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { groupKeys } from './settings-rows.js';
import { gifStyles } from './gif-player.js';
import { GIF_AUTOPLAY, gifAutoplay } from '../state/preferences.js';
import './sticker-picker.js';
import './sheet.js';
import { localGet, localSet } from '../state/local.js';

export type MediaTab = 'emoji' | 'stickers' | 'gifs' | 'apps';

const TABS: readonly MediaTab[] = ['emoji', 'stickers', 'gifs', 'apps'];

/** This device's last tab, in local storage (one per device, not per account). */
export const MEDIA_TAB_KEY = 'anotherim.media-tab';

/** The tab last used on this device, else Emoji. */
export function lastMediaTab(): MediaTab {
    const v = localGet(MEDIA_TAB_KEY);
    return (TABS as readonly string[]).includes(v ?? '') ? (v as MediaTab) : 'emoji';
}

/** What a GIF file may be: sent as it is, never converted. */
const GIF_ACCEPT = '.gif,.webm,.mp4,image/gif,video/webm,video/mp4';

/**
 * The composer's Media button: one sheet with three tabs, Emoji, Stickers
 * and GIFs, over the field on a wide window (`floating`, slotted into the
 * composer by the chat view) and in the `media` sheet on a phone. The tab
 * bar on top; the last tab used is kept for this device.
 *
 * Emoji is the reaction picker's own element (views/emoji-picker.ts, loaded
 * the first time the tab shows): a pick fires `emoji` for the owner to put
 * in the field. Stickers is the sticker picker (views/sticker-picker.ts),
 * which sends by itself. GIFs is a grid of the GIFs saved on this device
 * (state/gifs.ts), first frames that play while pointed at or pressed (or
 * by themselves, "GIF autoplay"; gif-player.ts): a tap sends one, a right click or a long press offers
 * Send and Remove, and "Pick a file…" sends a .gif, .webm or .mp4 as a GIF.
 * Apps is the same for the webxdc apps saved here (state/apps.ts): a grid
 * of icon and name, a tap sends one into the chat as an app, the menu
 * offers Send and Remove, and "Add from file…" keeps a .xdc.
 * `dismiss` asks the owner to close it (something sent, Esc).
 */
@customElement('aim-media-sheet')
export class AimMediaSheet extends LitElement {
    static override styles = [
        sharedStyles,
        emptyStyles,
        gifStyles,
        css`
            :host {
                --empty-pad: 16px 4px;
                --empty-align: start;
                display: flex;
                flex-direction: column;
                min-height: 0;
                height: 100%;
            }

            :host([floating]) {
                position: absolute;
                left: auto;
                right: 8px;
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

            .bar {
                flex: 0 0 auto;
                display: flex;
                gap: 2px;
                padding: 6px 6px 0;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .bar button {
                flex: 1 1 0;
                min-width: 0;
                padding: 7px 6px;
                border-radius: var(--radius-control) var(--radius-control) 0 0;
                color: var(--text-dim);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .bar button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .bar button[aria-selected='true'] {
                color: var(--text-primary);
                box-shadow: inset 0 -2px 0 var(--accent);
            }

            .bar button:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: -2px;
            }

            .body {
                flex: 1 1 auto;
                min-height: 0;
                display: flex;
                flex-direction: column;
            }

            .body > * {
                flex: 1 1 auto;
                min-height: 0;
            }

            .gifs {
                display: flex;
                flex-direction: column;
            }

            .gifs .top {
                flex: 0 0 auto;
                display: flex;
                justify-content: flex-end;
                padding: 8px 8px 4px;
            }

            .gifs .pick {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                white-space: nowrap;
            }

            .gifs .panel {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                padding: 0 8px 8px;
                overscroll-behavior: contain;
            }

            .grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
                grid-auto-rows: 96px;
                gap: 4px;
            }

            .grid button {
                display: block;
                min-width: 0;
                padding: 0;
                border-radius: var(--radius-control);
                overflow: hidden;
                background: var(--field);
            }

            .grid button:hover,
            .grid button:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: -2px;
            }

            .grid aim-gif {
                width: 100%;
                height: 100%;
            }

            .grid img,
            .grid video,
            .grid aim-gif-frame {
                display: block;
                width: 100%;
                height: 100%;
                object-fit: cover;
                pointer-events: none;
            }

            input[type='file'] {
                display: none;
            }

            /* An item whose bytes are not here: fetched (loading), or nowhere to be had now ("Not available"). */
            .grid button.missing {
                opacity: 0.45;
                cursor: default;
            }

            .grid .unavailable {
                display: grid;
                place-items: center;
                width: 100%;
                height: 100%;
                padding: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .app-grid {
                grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
                grid-auto-rows: 96px;
            }

            .app-grid button.app {
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 6px;
                padding: 6px 4px;
                background: transparent;
            }

            .app-grid .app-icon {
                width: 48px;
                height: 48px;
                border-radius: 11px;
                object-fit: cover;
                display: grid;
                place-items: center;
                flex: none;
            }

            .app-grid .glyph {
                background: color-mix(in srgb, var(--accent) 16%, transparent);
                color: var(--accent);
            }

            .app-name {
                max-width: 100%;
                font-size: var(--font-size-small);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    /** Over the composer's field rather than in a sheet. */
    @property({ type: Boolean, reflect: true }) floating = false;

    @state() private tab: MediaTab = lastMediaTab();

    #off: Array<() => void> = [];
    /** The saved items' cells being watched: one coming into view asks for its bytes (D19). */
    #seen: IntersectionObserver | null = null;
    #watched = new WeakSet<Element>();

    override connectedCallback() {
        super.connectedCallback();
        this.#off = [
            gifs(this.store).subscribe(() => this.requestUpdate()),
            apps(this.store).subscribe(() => this.requestUpdate()),
            // The right to send files here may come or go (state/mux-rights.ts).
            mux(this.store).subscribe(() => this.requestUpdate()),
            this.store.settings.subscribe((key) => key === GIF_AUTOPLAY && this.requestUpdate()),
        ];
        void this.store.settings.read(GIF_AUTOPLAY).catch(() => '');
        this.addEventListener('keydown', this.#onKey);
        // Stickers, GIFs and apps are files: with none to send, it opens on what can go.
        if (this.#noFiles()) {
            this.tab = 'emoji';
            void withheldNow(this.store, this.acc, this.jid, 'attach');
        }
        if (this.tab === 'emoji') void import('./emoji-picker.js');
    }

    #noFiles(): boolean {
        return withheld(this.store, this.acc, this.jid, 'attach');
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
        this.#seen?.disconnect?.();
        this.#seen = null;
        this.#watched = new WeakSet();
        this.removeEventListener('keydown', this.#onKey);
    }

    override updated() {
        this.#watchCells();
    }

    /**
     * A saved GIF's or app's cell shown asks for its bytes (state/synced-shelf.ts
     * `want`): the cells in view, never the whole list. Without an
     * IntersectionObserver every drawn cell counts as shown.
     */
    #watchCells() {
        const cells = [...this.renderRoot.querySelectorAll<HTMLElement>('.grid [data-want]')];
        if (!cells.length) return;
        if (typeof IntersectionObserver === 'undefined') {
            for (const c of cells) this.#want(c);
            return;
        }
        this.#seen ??= new IntersectionObserver((seen) => {
            for (const e of seen) if (e.isIntersecting) this.#want(e.target as HTMLElement);
        });
        for (const c of cells) {
            if (this.#watched.has(c)) continue;
            this.#watched.add(c);
            this.#seen.observe(c);
        }
    }

    #want(cell: HTMLElement) {
        const id = cell.dataset.id ?? '';
        if (!id || cell.dataset.want !== '1') return;
        if (cell.classList.contains('app')) apps(this.store).want(this.acc, id);
        else gifs(this.store).want(this.acc, id);
    }

    /** The tab shown, for the owner and the tests. */
    get shown(): MediaTab {
        return this.tab;
    }

    /** `tab` in front, as if its tab were picked (the field menu's Insert Emoji with the sheet open). */
    show(tab: MediaTab): void {
        this.#pick(tab);
    }

    override render() {
        const names: Record<MediaTab, string> = { emoji: t('Emoji'), stickers: t('Stickers'), gifs: t('GIFs'), apps: t('Apps') };
        return html`<div class="bar" role="tablist" aria-label=${t('Media')} @keydown=${groupKeys}>
                ${TABS.map(
                    (k) => html`<button
                        role="tab"
                        type="button"
                        id="tab-${k}"
                        data-tab=${k}
                        aria-selected=${k === this.tab ? 'true' : 'false'}
                        aria-controls="panel"
                        tabindex=${k === this.tab ? '0' : '-1'}
                        @click=${() => this.#pick(k)}
                    >
                        ${names[k]}
                    </button>`,
                )}
            </div>
            <div class="body" id="panel" role="tabpanel" aria-labelledby="tab-${this.tab}">${this.#body()}</div>`;
    }

    #body() {
        if (this.tab !== 'emoji' && this.#noFiles()) return html`<div>${listEmpty(t('Stickers, GIFs and apps are files. You may not send files here.'))}</div>`;
        switch (this.tab) {
            case 'emoji':
                return html`<aim-emoji-picker .store=${this.store} @pick=${this.#onEmoji}></aim-emoji-picker>`;
            case 'stickers':
                return html`<aim-sticker-picker .store=${this.store} .acc=${this.acc} .jid=${this.jid}></aim-sticker-picker>`;
            case 'apps':
                return this.#apps();
            default:
                return this.#gifs();
        }
    }

    #apps() {
        const list = apps(this.store).list(this.acc);
        return html`<div class="gifs apps">
            <div class="top">
                <button class="btn btn--quiet pick" type="button" @click=${this.#chooseApp}>${icon('add', 18)}${t('Add from file…')}</button>
                <input class="app-file" type="file" accept=${appAccept()} @change=${this.#pickedApp} />
            </div>
            <div class="panel">
                ${list.length
                    ? html`<div class="grid app-grid">${list.map((a) => this.#appCell(a))}</div>`
                    : listEmpty(t('No apps yet. Save one from a chat.'))}
            </div>
        </div>`;
    }

    #appCell(a: SavedApp) {
        // Not here yet (remote, loading): sent all the same, fetched first.
        const here = a.state !== 'missing';
        return html`<button
            class="app ${a.state === 'missing' ? 'missing' : ''}"
            type="button"
            data-id=${a.id}
            data-state=${a.state}
            data-want=${a.state === 'remote' ? '1' : '0'}
            title=${a.state === 'missing' ? `${a.name}: ${t('Not available')}` : a.name}
            aria-disabled=${here ? 'false' : 'true'}
            @click=${() => here && void this.#sendApp(a.id)}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                this.store.ui.menu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                        ...(here ? [{ label: t('Send'), icon: 'send' as const, run: () => void this.#sendApp(a.id) }] : []),
                        { label: t('Remove'), icon: 'trash', danger: true, separator: here, run: () => void apps(this.store).remove(this.acc, a.id) },
                    ],
                });
            }}
        >
            ${a.icon ? html`<img class="app-icon" src=${a.icon} alt="" />` : html`<span class="app-icon glyph">${icon('apps', 28)}</span>`}
            <span class="app-name">${a.state === 'missing' ? t('Not available') : a.name}</span>
        </button>`;
    }

    async #sendApp(id: string) {
        this.#dismiss();
        if (!(await askOfflineSend(this.store, this.acc))) return;
        try {
            await apps(this.store).sendSaved(this.acc, this.jid, id);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    #chooseApp = () => {
        this.renderRoot.querySelector<HTMLInputElement>('input.app-file')?.click();
    };

    #pickedApp = async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (file) await apps(this.store).addFile(this.acc, file);
    };

    #gifs() {
        const list = gifs(this.store).list(this.acc);
        return html`<div class="gifs">
            <div class="top">
                <button class="btn btn--quiet pick" type="button" @click=${this.#choose}>${icon('attachFile', 18)}${t('Pick a file…')}</button>
                <input type="file" accept=${GIF_ACCEPT} @change=${this.#picked} />
            </div>
            <div class="panel">
                ${list.length
                    ? html`<div class="grid">${list.map((g) => this.#cell(g))}</div>`
                    : listEmpty(t('No GIFs yet. Save one from a chat.'))}
            </div>
        </div>`;
    }

    #cell(g: SavedGif) {
        const name = g.name || t('GIF');
        // Not here yet (remote, loading): sent all the same, fetched first.
        const here = g.state !== 'missing';
        return html`<button
            class="gif ${g.state === 'missing' ? 'missing' : ''}"
            type="button"
            data-id=${g.id}
            data-state=${g.state}
            data-want=${g.state === 'remote' ? '1' : '0'}
            title=${g.state === 'missing' ? t('Not available') : name}
            aria-label=${g.state === 'missing' ? `${name}: ${t('Not available')}` : name}
            aria-disabled=${here ? 'false' : 'true'}
            @click=${() => here && void this.#send(g.id)}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                this.store.ui.menu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                        ...(here ? [{ label: t('Send'), icon: 'send' as const, run: () => void this.#send(g.id) }] : []),
                        { label: t('Remove'), icon: 'trash', danger: true, separator: here, run: () => void this.#remove(g.id) },
                    ],
                });
            }}
        >
            ${g.state === 'ready'
                ? html`<aim-gif
                      mode="hover"
                      kind=${g.mime.startsWith('video/') ? 'video' : 'image'}
                      .src=${g.src}
                      ?auto=${gifAutoplay(this.store.settings)}
                      aria-hidden="true"
                  ></aim-gif>`
                : html`<span class="unavailable" aria-hidden="true">${g.state === 'missing' ? t('Not available') : ''}</span>`}
        </button>`;
    }

    #pick(tab: MediaTab) {
        if (tab === 'emoji') void import('./emoji-picker.js');
        this.tab = tab;
        localSet(MEDIA_TAB_KEY, tab);
    }

    #onEmoji = (e: CustomEvent<{ emoji: string }>) => {
        e.stopPropagation();
        rememberEmoji(this.store.settings, e.detail.emoji);
        this.dispatchEvent(new CustomEvent('emoji', { detail: { emoji: e.detail.emoji }, bubbles: true, composed: true }));
    };

    async #send(id: string) {
        this.#dismiss();
        // A GIF is a send: asked first while the account is not connected, as a sticker is (state/offline-send.ts).
        if (!(await askOfflineSend(this.store, this.acc))) return;
        try {
            await gifs(this.store).sendGif(this.acc, this.jid, id);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    async #remove(id: string) {
        try {
            await gifs(this.store).remove(this.acc, id);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    }

    #choose = () => {
        this.renderRoot.querySelector<HTMLInputElement>('input[type="file"]')?.click();
    };

    #picked = async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        // Cleared, or the same file twice in a row fires no `change`.
        input.value = '';
        if (!file) return;
        this.#dismiss();
        if (!(await askOfflineSend(this.store, this.acc))) return;
        try {
            await gifs(this.store).sendFileAsGif(this.acc, this.jid, file);
        } catch (err) {
            this.store.ui.toast(errorText(err));
        }
    };

    #dismiss() {
        this.dispatchEvent(new CustomEvent('dismiss', { bubbles: true, composed: true }));
    }

    #onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || !this.floating) return;
        e.stopPropagation();
        this.#dismiss();
    };
}

/**
 * `media`, the Media button's sheet on a phone. Props: `acc`, `jid`, and
 * `insert`, which puts a picked emoji in the field (the sheet closes after,
 * the field being under it).
 */
registerDialog('media', { surfaces: ['modal'], height: '70%' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const insert = props.insert as ((emoji: string) => void) | undefined;
    return html`<aim-sheet data-sheet="media" heading=${t('Media')} style="--pad: 0">
        <aim-media-sheet
            .store=${store}
            .acc=${acc}
            .jid=${String(props.jid ?? '')}
            @dismiss=${close}
            @emoji=${(e: CustomEvent<{ emoji: string }>) => {
                insert?.(e.detail.emoji);
                close();
            }}
        ></aim-media-sheet>
    </aim-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-media-sheet': AimMediaSheet;
    }
}
