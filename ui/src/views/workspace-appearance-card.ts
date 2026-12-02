import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { fromBase64 } from '../protocol/bytes.js';
import { ACCENT_PRESETS, type AccentPreset } from '../state/accent.js';
import type { Store } from '../state/store.js';
import { encodeWallpaper } from '../state/wallpaper.js';
import { tooLarge } from '../state/style-picture.js';
import { workspaceAppearance, type WsAppearance, type WsShape, type WsTheme, type WsWallpaper } from '../state/workspace-appearance.js';
import { icon } from './icon.js';
import { blockRow, card, choiceRow, noteRow, settingsStyles } from './settings-rows.js';
import { sharedStyles } from './shared-styles.js';

/**
 * A workspace's Appearance (state/workspace-appearance.ts), in its editor:
 * Theme, Accent, Avatars and Wallpaper, each "Default" (the app's) first.
 * The editor keeps the value and saves it with the record; a picture goes
 * up at once (encrypted, to the server's upload service) and its URL waits for
 * Save with the rest.
 */
@customElement('aim-ws-appearance')
export class AimWsAppearance extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: block;
            }
            .accents {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }
            .accents button {
                display: grid;
                place-items: center;
                width: 28px;
                height: 28px;
                padding: 0;
                border: 0;
                border-radius: 50%;
                background: var(--c);
                color: #fff;
                cursor: pointer;
            }
            .accents button.none {
                background: transparent;
                border: 2px dashed var(--text-dim);
                color: var(--text-dim);
            }
            .accents button[aria-pressed='true'] {
                box-shadow:
                    0 0 0 2px var(--background),
                    0 0 0 4px var(--c, var(--text-dim));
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

    @property({ attribute: false }) store!: Store;
    /** The account whose server takes a picture. */
    @property({ type: String }) acc = '';
    @property({ attribute: false }) value!: WsAppearance;
    @state() private busy = false;
    @state() private error = '';

    #set(patch: Partial<WsAppearance>) {
        this.value = { ...this.value, ...patch };
        this.dispatchEvent(new CustomEvent<WsAppearance>('change', { detail: this.value }));
    }

    #picked = async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        const files = this.store.backend.files;
        this.busy = true;
        this.error = '';
        let path = '';
        try {
            const url = await encodeWallpaper(file);
            if (!url.startsWith('data:image/') || !files) throw new Error(t('That picture could not be read.'));
            path = await files.put('wallpaper.jpg', fromBase64(url.slice(url.indexOf(',') + 1)));
            const picture = await workspaceAppearance(this.store).upload(this.acc, path);
            this.#set({ wallpaper: 'image', picture });
        } catch (err) {
            this.error = tooLarge(err) ? t('The picture is too large for your server; the rest was saved.') : err instanceof Error ? err.message : String(err);
        } finally {
            if (path) await files?.drop?.(path).catch(() => undefined);
            this.busy = false;
        }
    };

    override render() {
        const v = this.value;
        const presets = Object.entries(ACCENT_PRESETS) as [AccentPreset, string][];
        return card({ title: t('Appearance'), cls: 'ws-appearance' }, [
            choiceRow<WsTheme | ''>({
                title: t('Theme'),
                name: 'ws-theme',
                cls: 'ws-theme',
                options: [
                    { label: t('Default'), value: '' },
                    { label: t('Auto'), value: 'auto' },
                    { label: t('Day'), value: 'light' },
                    { label: t('Night'), value: 'dark' },
                ],
                value: v.theme,
                onPick: (theme) => this.#set({ theme }),
            }),
            blockRow(
                html`<div class="accents" role="group" aria-label=${t('Accent colour')}>
                    <button type="button" class="none" data-accent="" title=${t('Default')} aria-label=${t('Default')} aria-pressed=${v.accent ? 'false' : 'true'} @click=${() => this.#set({ accent: '' })}>
                        ${v.accent ? nothing : icon('check', 16)}
                    </button>
                    ${presets.map(
                        ([p, hex]) => html`<button type="button" data-accent=${p} aria-label=${p} style="--c:${hex}" aria-pressed=${v.accent === hex ? 'true' : 'false'} @click=${() => this.#set({ accent: hex })}>
                            ${v.accent === hex ? icon('check', 16) : nothing}
                        </button>`,
                    )}
                </div>`,
            ),
            choiceRow<WsShape | ''>({
                title: t('Avatars'),
                name: 'ws-shape',
                cls: 'ws-shape',
                options: [
                    { label: t('Default'), value: '' },
                    { label: t('Round'), value: 'round' },
                    { label: t('Rounded'), value: 'rounded' },
                    { label: t('Square'), value: 'square' },
                ],
                value: v.shape,
                onPick: (shape) => this.#set({ shape }),
            }),
            choiceRow<WsWallpaper | ''>({
                title: t('Chat wallpaper'),
                name: 'ws-wallpaper',
                cls: 'ws-wallpaper',
                control: 'select',
                options: [
                    { label: t('Default'), value: '' },
                    { label: t('Pattern'), value: 'pattern' },
                    { label: t('Plain'), value: 'plain' },
                    { label: t('Picture'), value: 'image' },
                    { label: t('None'), value: 'none' },
                ],
                value: v.wallpaper,
                onPick: (wallpaper) =>
                    wallpaper === 'image' && !v.picture ? this.renderRoot.querySelector<HTMLInputElement>('input.file')?.click() : this.#set({ wallpaper }),
            }),
            v.wallpaper === 'image'
                ? html`<button type="button" class="row action change-picture" ?disabled=${this.busy} @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input.file')?.click()}>
                      <span class="text"><span class="title">${this.busy ? t('Uploading…') : t('Change the picture…')}</span></span>
                  </button>`
                : nothing,
            html`<input class="file" type="file" accept="image/png,image/jpeg,image/webp" tabindex="-1" aria-hidden="true" @change=${this.#picked} />`,
            this.error ? noteRow(this.error, { cls: 'ws-appearance-error', error: true }) : nothing,
        ]);
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-ws-appearance': AimWsAppearance;
    }
}
