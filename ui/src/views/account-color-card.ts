import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { styleMap } from 'lit/directives/style-map.js';
import { t } from '../i18n/index.js';
import { ACCENT_PRESETS, readableAccent, type AccentPreset } from '../state/accent.js';
import { accountAppearance, type Background } from '../state/account-appearance.js';
import { LABEL_MAX, accountDefaults, accountLabel, chosenAccountColor, chosenAccountLabel, defaultAccountColor, setAccountLabel } from '../state/account-color.js';
import { chatStyles } from '../state/chat-style.js';
import type { Store } from '../state/store.js';
import { currentTheme, onThemeChange } from '../state/theme.js';
import { icon } from './icon.js';
import { blockRow, card, choiceRow, fieldRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { sharedStyles } from './shared-styles.js';
import { accentName } from './theme-picker.js';

/**
 * An account's name and appearance, on the account's page
 * (state/account-color.ts, state/account-appearance.ts): the name the user
 * calls it among their accounts (empty: its JID's local part), then its
 * Appearance -- the accent (the presets, the account's default here
 * pressed while none is chosen: blue for the first account, another
 * preset for each further one; one colour for the UI's tint and for
 * telling the accounts apart), the
 * background (Pattern, Plain, Picture, None) and "Publish appearance", off
 * by default. All of it is synced sealed to the account's devices; only the
 * switch makes a public copy for contacts.
 */
@customElement('aim-account-color')
export class AimAccountColor extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: grid;
                gap: var(--gap, 12px);
            }
            .colors {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }
            .colors button {
                display: grid;
                place-items: center;
                width: 28px;
                height: 28px;
                padding: 0;
                border-radius: 50%;
                border: 0;
                background: var(--c);
                color: var(--on-c, #fff);
                cursor: pointer;
            }
            .colors button[aria-pressed='true'] {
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
    @property({ type: String }) acc = '';
    /** The pane's section look (`.settings.paned`), for a host that draws it so: Settings' own page of an account. */
    @property({ type: Boolean }) paned = false;
    @state() private error = '';
    @state() private rev = 0;

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const ap = accountAppearance(this.store);
        const bump = () => this.rev++;
        let owed = false;
        const moved = () => {
            // A copy that was owed and went through: its old refusal is over.
            if (owed && !ap.owed(this.acc) && !ap.busy) this.error = '';
            owed = ap.owed(this.acc);
            bump();
        };
        this.#off.push(chatStyles(this.store).subscribe(bump), ap.subscribe(moved), accountDefaults(this.store).subscribe(bump), onThemeChange(bump));
        void chatStyles(this.store).refresh(this.acc);
        void ap.readOwed(this.acc).then(moved);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    /** The name, saved when the field is left or Enter pressed; unchanged, nothing is sent. */
    async #name(e: Event) {
        const field = e.target as HTMLInputElement;
        const v = field.value.replace(/\s+/g, ' ').trim();
        if (v === chosenAccountLabel(this.store, this.acc)) return;
        this.error = await setAccountLabel(this.store, this.acc, v);
    }

    async #accent(hex: string) {
        this.error = await accountAppearance(this.store).setAccent(this.acc, hex);
    }

    async #background(kind: Background, file?: Blob) {
        this.error = await accountAppearance(this.store).setBackground(this.acc, kind, file);
    }

    async #publish(on: boolean) {
        this.error = await accountAppearance(this.store).setPublished(this.acc, on);
    }

    #choose() {
        this.renderRoot.querySelector<HTMLInputElement>('input.file')?.click();
    }

    #picked = (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (file) void this.takePicture(file);
    };

    /** A picture picked as the background. Public for the tests, which have no chooser. */
    takePicture(file: Blob): Promise<void> {
        return this.#background('image', file);
    }

    #accents() {
        const theme = currentTheme();
        const chosen = chosenAccountColor(this.store, this.acc);
        const dflt = defaultAccountColor(this.store, this.acc);
        const presets = Object.entries(ACCENT_PRESETS) as [AccentPreset, string][];
        // A colour chosen elsewhere that is no preset still shows, picked.
        const odd = chosen && !presets.some(([, hex]) => hex === chosen) ? chosen : '';
        const swatch = (name: string, label: string, hex: string, value: string, on: boolean) => {
            const r = readableAccent(hex, theme);
            return html`<button
                type="button"
                data-color=${name}
                title=${label}
                aria-label=${label}
                style=${styleMap({ '--c': r.accent, '--on-c': r.onAccent })}
                aria-pressed=${on ? 'true' : 'false'}
                @click=${() => void this.#accent(value)}
            >
                ${on ? icon('check', 16) : nothing}
            </button>`;
        };
        return html`<div class="colors" role="group" aria-label=${t('Accent colour')}>
            ${presets.map(([p, hex]) =>
                // The account's default here: picking it chooses none.
                hex === dflt ? swatch(p, accentName(p), hex, '', !chosen || chosen === hex) : swatch(p, accentName(p), hex, hex, chosen === hex),
            )}${odd ? swatch('custom', odd, odd, odd, true) : nothing}
        </div>`;
    }

    override render() {
        void this.rev;
        const ap = accountAppearance(this.store);
        const bg = ap.background(this.acc);
        const hasPicture = !!chatStyles(this.store).own(this.acc, null)?.image;
        const kinds: Array<{ label: string; value: Background }> = [
            { label: t('Pattern'), value: 'pattern' },
            { label: t('Plain'), value: 'plain' },
            { label: t('Picture'), value: 'image' },
            { label: t('None'), value: 'none' },
        ];
        const drawn = html`${card({ title: t('Name'), cls: 'account-name' }, [
                fieldRow({
                    label: t('Name'),
                    htmlFor: 'account-label',
                    cls: 'account-label',
                    control: html`<input
                        id="account-label"
                        type="text"
                        autocomplete="off"
                        maxlength=${LABEL_MAX}
                        placeholder=${accountLabel(null, this.acc)}
                        .value=${chosenAccountLabel(this.store, this.acc)}
                        @change=${(e: Event) => void this.#name(e)}
                        @keydown=${(e: KeyboardEvent) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        }}
                    />`,
                }),
            ])}
            ${card({ title: t('Appearance'), cls: 'account-appearance' }, [
                blockRow(this.#accents(), 'account-accent'),
                choiceRow<Background>({
                    title: t('Background'),
                    name: 'account-background',
                    cls: 'account-background',
                    options: kinds,
                    value: bg,
                    disabled: ap.busy,
                    onPick: (v) => (v === 'image' && !hasPicture ? this.#choose() : void this.#background(v)),
                }),
                bg === 'image'
                    ? html`<button type="button" class="row action change-picture" ?disabled=${ap.busy} @click=${() => this.#choose()}>
                          <span class="text"><span class="title">${t('Change the picture…')}</span></span>
                      </button>`
                    : nothing,
                toggleRow({
                    title: t('Publish appearance'),
                    subtitle: t('Contacts see your accent and background.'),
                    cls: 'publish-appearance',
                    checked: ap.published(this.acc),
                    disabled: ap.busy,
                    onChange: (on) => void this.#publish(on),
                }),
                this.error || ap.owed(this.acc)
                    ? noteRow(this.error || t('Not saved'), { cls: 'color-error', error: true })
                    : nothing,
            ])}
            <input class="file" type="file" accept="image/png,image/jpeg,image/webp" tabindex="-1" aria-hidden="true" @change=${this.#picked} />`;
        return this.paned ? html`<div class="settings paned">${drawn}</div>` : drawn;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-account-color': AimAccountColor;
    }
}
