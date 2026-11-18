import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { styleMap } from 'lit/directives/style-map.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { ACCENT_PRESETS, accentTokens, pictureAccent, readableAccent, type AccentPreset } from '../state/accent.js';
import { chatStyles, styleJid, type StyleAccent } from '../state/chat-style.js';
import { isMtproto } from '../state/mtproto.js';
import { isSecret } from '../state/secret-chat.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { currentTheme, onThemeChange } from '../state/theme.js';
import { TILE, patternTile, tileScale } from '../state/wallpaper-tile.js';
import { icon } from './icon.js';
import { contribute } from './menus.js';
import { registerDialog } from './sheets/registry.js';
import { choiceRow, groupKeys, settingsStyles, toggleRow } from './settings-rows.js';
import { sharedStyles } from './shared-styles.js';
import { accentName } from './theme-picker.js';
import './sheet.js';

/*
 * "Set wallpaper…" (libtacky 1.3.0 chat styles, state/chat-style.ts): one
 * sheet from the chat's menu, contact info's More and a room's menu. The
 * wallpaper (Pattern, Plain, Picture), the chat column's accent (Auto, the
 * app's own, the presets), Dim, and "Use for all chats" (the account's
 * default); a preview of it on a few bubbles; Apply sends it, Reset drops
 * it. A refusal ("no personal storage") is one line, the rest kept.
 */

type Kind = 'pattern' | 'plain' | 'image';

/** The menus' entry: only where the backend keeps chat styles, and not for a secret chat (it lives on one device). */
export function wallpaperEntry(store: Store, acc: string, chat: ChatEntry | null | undefined): MenuItem | false {
    if (!chat || !chatStyles(store).supported || isSecret(chat) || isMtproto(chat)) return false;
    return {
        label: t('Set wallpaper…'),
        icon: 'image',
        run: () => openWallpaperSheet(store, acc, chat),
    };
}

export function openWallpaperSheet(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'kind'>): void {
    store.ui.open('chat-wallpaper', { acc, jid: chat.jid, groupchat: !!chat.groupchat, kind: chat.kind ?? '' });
}

contribute('chat-header', 158, ({ acc, chat }, store) => [wallpaperEntry(store, acc, chat)]);
contribute('contact-info', 110, ({ acc, kind, chat }, store) => [kind !== 'occupant' && wallpaperEntry(store, acc, chat)]);

@customElement('aim-wallpaper-sheet')
export class AimWallpaperSheet extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-body: var(--background);
            }

            /* The preview: the wallpaper, its dim, and three bubbles in the chat side's colours. */
            .preview {
                position: relative;
                overflow: hidden;
                height: 168px;
                border-radius: 12px;
                border: var(--hairline-width, 1px) solid var(--hairline);
                isolation: isolate;
                display: flex;
                flex-direction: column;
                justify-content: flex-end;
                gap: 6px;
                padding: 12px;
            }
            .preview .paper {
                position: absolute;
                inset: 0;
                z-index: -2;
                background-color: var(--chat-wallpaper-fill);
                background-size: ${TILE / 2}px ${TILE / 2}px;
                background-repeat: repeat;
            }
            .preview .paper[data-kind='plain'] {
                background: linear-gradient(var(--chat-background), var(--chat-background2));
            }
            .preview .paper[data-kind='image'] {
                background-position: center;
                background-size: cover;
                background-repeat: no-repeat;
            }
            .preview .dim {
                position: absolute;
                inset: 0;
                z-index: -1;
                background: #000000;
            }
            .bubble {
                max-width: 60%;
                height: 26px;
                border-radius: 14px;
                background: var(--chat-bubble-in);
            }
            .bubble.own {
                align-self: flex-end;
                background: var(--chat-bubble-out);
            }
            .bubble.short {
                max-width: 36%;
                width: 36%;
            }
            .bubble.long {
                width: 60%;
            }

            .accents {
                display: grid;
                grid-template-columns: repeat(9, minmax(0, 32px));
                gap: min(10px, 1.6vw);
                padding: 4px 0;
            }
            .accent {
                display: grid;
                place-items: center;
                width: 100%;
                aspect-ratio: 1;
                padding: 0;
                border-radius: 50%;
                background: var(--swatch, var(--accent));
                color: var(--on-swatch, var(--text-on-accent));
            }
            .accent.auto:not(.has-colour) {
                background: transparent;
                border: 2px dashed var(--text-dim);
                color: var(--text-dim);
            }
            .accent .letter {
                font-size: var(--font-size-tiny);
                font-weight: 700;
            }
            .accent svg.icon {
                display: none;
            }
            .accent[aria-checked='true'] svg.icon {
                display: block;
            }
            .accent[aria-checked='true'] .letter {
                display: none;
            }
            .accent[aria-checked='true'],
            .accent:focus-visible {
                outline: 2px solid var(--swatch, var(--accent));
                outline-offset: 2px;
            }

            .dim-row input[type='range'] {
                width: 100%;
                accent-color: var(--accent);
            }

            .error {
                margin: 0;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            .file {
                position: absolute;
                width: 1px;
                height: 1px;
                opacity: 0;
                pointer-events: none;
            }
        `,
    ];

    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    @property() jid = '';
    @property({ type: Boolean }) groupchat = false;
    @property() kind = '';

    @state() wallpaper: Kind = 'pattern';
    @state() accent: StyleAccent = 'theme';
    @state() dim = 0;
    @state() all = false;
    @state() error = '';
    @state() busy = false;
    /** A picture picked here, not sent yet. */
    @state() picture: Blob | null = null;
    @state() private pictureUrl: string | null = null;
    @state() private pictureAuto: string | null = null;
    @state() private tile: string | null = null;
    @state() private rev = 0;
    #started = false;
    #off: Array<() => void> = [];

    get #chat() {
        return { jid: this.jid, groupchat: this.groupchat, kind: (this.kind || undefined) as ChatEntry['kind'] };
    }

    /** The style key this sheet sets: the chat's, or none for all chats. */
    get #key(): string | null {
        return this.all ? null : styleJid(this.#chat);
    }

    override connectedCallback() {
        super.connectedCallback();
        this.#off = [onThemeChange(() => this.rev++)];
        if (this.store) this.#off.push(chatStyles(this.store).subscribe(() => this.rev++));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
        if (this.picture && this.pictureUrl) URL.revokeObjectURL(this.pictureUrl);
    }

    override willUpdate() {
        if (this.#started || !this.store || !this.jid) return;
        this.#started = true;
        // What the chat draws now, as the sheet's start.
        const st = chatStyles(this.store).styleFor(this.acc, this.#chat);
        this.wallpaper = st.asked === 'none' ? 'plain' : st.asked;
        this.accent = st.accentPick;
        this.dim = st.dim;
        this.pictureUrl = st.image;
    }

    override updated() {
        void this.#drawTile();
    }

    /** The picture to show: one picked here, else the style's. */
    get #shownPicture(): string | null {
        return this.pictureUrl;
    }

    /** The accent the preview draws: a colour, Auto's from the picture, or null for the app's own. */
    get #accentHex(): string | null {
        if (this.accent === 'theme') return null;
        if (this.accent === 'auto') return this.wallpaper === 'image' ? this.pictureAuto : null;
        return this.accent;
    }

    /** The chat side's tokens for the accent picked, for the preview. */
    #tokens(): Record<string, string> {
        const hex = this.#accentHex;
        if (!hex) return {};
        return Object.fromEntries(Object.entries(accentTokens(currentTheme(), hex)).filter(([k]) => k.startsWith('--chat-')));
    }

    #tileKey = '';
    async #drawTile() {
        if (this.wallpaper !== 'pattern') return;
        const box = this.renderRoot.querySelector<HTMLElement>('.preview');
        if (!box) return;
        const cs = getComputedStyle(box);
        const ink = cs.getPropertyValue('--chat-wallpaper-ink').trim();
        const fill = cs.getPropertyValue('--chat-wallpaper-fill').trim();
        if (!ink || !fill) return;
        const key = `${ink} ${fill}`;
        if (key === this.#tileKey) return;
        this.#tileKey = key;
        const url = await patternTile(ink, fill, tileScale());
        if (this.#tileKey === key) this.tile = url;
    }

    override render() {
        void this.rev;
        const store = this.store;
        const ownStyle = store ? chatStyles(store).own(this.acc, this.#key) : undefined;
        const kinds = [
            { label: t('Pattern'), value: 'pattern' as const },
            { label: t('Plain'), value: 'plain' as const },
            { label: t('Picture'), value: 'image' as const },
        ];
        return html`<aim-sheet data-sheet="chat-wallpaper" heading=${t('Chat wallpaper')}>
            <div class="settings">
                ${this.#preview()}
                <section class="card" aria-label=${t('Chat wallpaper')}>
                    <div class="rows">
                        ${choiceRow<Kind>({
                            title: t('Chat wallpaper'),
                            name: 'chat-wallpaper',
                            options: kinds,
                            value: this.wallpaper,
                            onPick: (v) => (v === 'image' && !this.#shownPicture ? this.#choose() : (this.wallpaper = v)),
                        })}
                        ${this.wallpaper === 'image'
                            ? html`<button type="button" class="row action change-picture" @click=${() => this.#choose()}>
                                  <span class="text"><span class="title">${t('Change the picture…')}</span></span>
                              </button>`
                            : nothing}
                        <div class="row choice stack">
                            <span class="text"><span class="title" id="wp-accent">${t('Accent colour')}</span></span>
                            ${this.#accents()}
                        </div>
                        <label class="row stack dim-row">
                            <span class="text"><span class="title">${t('Dim')}</span></span>
                            <input
                                class="dim"
                                type="range"
                                min="0"
                                max="0.8"
                                step="0.05"
                                .value=${String(this.dim)}
                                @input=${(e: Event) => (this.dim = Number((e.target as HTMLInputElement).value) || 0)}
                            />
                        </label>
                        ${toggleRow({ title: t('Use for all chats'), checked: this.all, cls: 'for-all', onChange: (on) => (this.all = on) })}
                    </div>
                </section>
                ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            </div>
            <input class="file" type="file" accept="image/png,image/jpeg,image/webp" tabindex="-1" aria-hidden="true" @change=${this.#picked} />
            <button slot="actions" type="button" class="btn btn--quiet reset" ?disabled=${this.busy || !ownStyle} @click=${this.#reset}>${t('Reset')}</button>
            <button slot="actions" type="button" class="btn apply" ?disabled=${this.busy} @click=${this.#apply}>${t('Apply')}</button>
        </aim-sheet>`;
    }

    #preview() {
        const kind = this.wallpaper === 'image' && !this.#shownPicture ? 'pattern' : this.wallpaper;
        const bg = kind === 'image' ? this.#shownPicture : kind === 'pattern' ? this.tile : null;
        return html`<div class="preview" aria-hidden="true" style=${styleMap(this.#tokens())}>
            <div class="paper" data-kind=${kind} style=${bg ? `background-image: url("${bg}")` : nothing}></div>
            ${this.dim ? html`<div class="dim" style="opacity: ${this.dim}"></div>` : nothing}
            <div class="bubble long"></div>
            <div class="bubble own short"></div>
            <div class="bubble own long"></div>
        </div>`;
    }

    #accents() {
        const theme = currentTheme();
        const swatch = (p: 'auto' | 'theme' | AccentPreset, value: StyleAccent, colour: string | null) => {
            const readable = colour ? readableAccent(colour, theme) : null;
            const style = readable ? styleMap({ '--swatch': readable.accent, '--on-swatch': readable.onAccent }) : nothing;
            const on = value === this.accent;
            return html`<button
                type="button"
                role="radio"
                class="accent ${p === 'auto' ? 'auto' : ''} ${colour || p === 'theme' ? 'has-colour' : ''}"
                data-accent=${p}
                style=${style}
                aria-label=${accentName(p)}
                title=${accentName(p)}
                aria-checked=${on ? 'true' : 'false'}
                tabindex=${on ? '0' : '-1'}
                @click=${() => (this.accent = value)}
            >
                ${p === 'auto' ? html`<span class="letter" aria-hidden="true">A</span>` : nothing}${icon('check', 16)}
            </button>`;
        };
        const presets = Object.entries(ACCENT_PRESETS) as [AccentPreset, string][];
        // A colour the style has that is no preset (another device's custom one) stays picked without a swatch.
        return html`<div class="accents" role="radiogroup" aria-labelledby="wp-accent" @keydown=${groupKeys}>
            ${swatch('auto', 'auto', this.wallpaper === 'image' ? this.pictureAuto : null)}${swatch('theme', 'theme', null)}${presets.map(([p, hex]) =>
                swatch(p, hex, hex),
            )}
        </div>`;
    }

    #choose() {
        this.renderRoot.querySelector<HTMLInputElement>('input.file')?.click();
    }

    #picked = (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (file) this.takePicture(file);
    };

    /** A picture picked: previewed now, sent on Apply. Public for the tests, which have no chooser. */
    takePicture(file: Blob) {
        if (this.picture && this.pictureUrl) URL.revokeObjectURL(this.pictureUrl);
        this.picture = file;
        this.pictureUrl = URL.createObjectURL(file);
        this.pictureAuto = null;
        this.wallpaper = 'image';
        this.error = '';
        const url = this.pictureUrl;
        void pictureAccent(url).then((hex) => {
            if (this.pictureUrl === url) this.pictureAuto = hex;
        });
    }

    #apply = async () => {
        const store = this.store;
        if (!store || this.busy) return;
        this.busy = true;
        this.error = '';
        const pick = {
            wallpaper: this.wallpaper,
            accent: this.accent,
            dim: this.dim,
            ...(this.picture ? { picture: this.picture } : {}),
        };
        const refused = await chatStyles(store).apply(this.acc, this.#key, pick, this.all ? styleJid(this.#chat) : undefined);
        this.busy = false;
        if (refused) this.error = refused;
        else store.ui.closeKind('chat-wallpaper');
    };

    #reset = async () => {
        const store = this.store;
        if (!store || this.busy) return;
        this.busy = true;
        this.error = await chatStyles(store).reset(this.acc, this.#key);
        this.busy = false;
        if (!this.error) store.ui.closeKind('chat-wallpaper');
    };
}

registerDialog('chat-wallpaper', { surfaces: ['modal'], width: '460px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-wallpaper-sheet
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .groupchat=${!!props.groupchat}
        .kind=${String(props.kind ?? '')}
    ></aim-wallpaper-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-wallpaper-sheet': AimWallpaperSheet;
    }
}
