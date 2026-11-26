import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { EMPTY_PROFILE, fieldsOf, localTime, vcardProfiles, type ProfileFields } from '../state/vcard-profiles.js';
import { profileVisibility, visibilityNote } from '../state/profile-visibility.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { blockRow, card, choiceRow, fieldRow, noteRow, settingsStyles } from './settings-rows.js';
import { icon } from './icon.js';
import { formatLocale, t } from '../i18n/index.js';
import { covers } from '../state/covers.js';
import { encodeCover, encodeProfileWallpaper } from '../state/account-settings.js';
import { ACCENT_PRESETS, type AccentPreset } from '../state/accent.js';
import { profileStyles, type StyleAccess } from '../state/profile-styles.js';
import './sheet.js';

type TextKey = Exclude<keyof ProfileFields, 'email' | 'tel' | 'url' | 'impp'>;
type ListKey = 'email' | 'tel' | 'url';

/**
 * My profile's editor (sheet kind `profile-edit`, `{acc}`): every field of
 * our vCard a person can set -- names, pronouns, About, emails, phones,
 * websites, the work, the place, the birthday and the time zone -- with a
 * line saying who sees it: the profile visibility, chosen on the profile
 * page (state/profile-visibility.ts), is the one choice, and Save leaves the
 * vCard's access to it. Save writes it with
 * `vcard set` (state/vcard-profiles.ts), which publishes the vCard4 PEP
 * item (XEP-0292) and the vcard-temp copy (XEP-0054) together, so Gajim,
 * Conversations, Dino and Monal all show it. The picture is the avatar's
 * own business (XEP-0084) and is not touched here, nor are the card's other
 * elements, other chat addresses among them, which go back as they were.
 *
 * The cover (the user, 2026-11-23; state/covers.ts) heads it: the wide
 * picture behind the avatar and name, shown on the drawer and the profile;
 * a new one or none is published at once, as the picture is, not by Save.
 */
@customElement('aim-profile-editor')
export class AimProfileEditor extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            .settings {
                max-width: none;
            }

            textarea {
                width: 100%;
                min-width: 0;
                min-height: 84px;
                padding: 8px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font: inherit;
                resize: vertical;
                box-sizing: border-box;
            }

            textarea:focus-visible {
                border-color: var(--accent);
                outline: none;
            }

            .entry {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
            }

            .entry + .entry {
                margin-top: 6px;
            }

            .entry input {
                flex: 1 1 auto;
            }

            .tool {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                width: 36px;
                height: 36px;
                padding: 0;
                border: 0;
                border-radius: var(--radius-control);
                background: none;
                color: var(--text-dim);
                cursor: pointer;
            }

            .tool:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .add {
                justify-self: start;
                margin-top: 4px;
            }

            .tz-line {
                display: flex;
                gap: 6px;
                align-items: center;
                min-width: 0;
            }

            .tz-line input {
                flex: 1 1 auto;
            }

            .tz-line .btn {
                flex: 0 0 auto;
                white-space: nowrap;
            }

            .spacer {
                flex: 1;
            }

            .error {
                color: var(--negative);
            }

            .cover-preview {
                width: 100%;
                aspect-ratio: 3 / 1;
                border-radius: var(--radius-card);
                background-color: var(--tint, var(--accent-fill));
                background-image: var(--cover, none);
                background-size: cover;
                background-position: center;
            }

            .cover-preview.busy {
                opacity: 0.5;
            }

            /* The wallpaper as a strip, washed with the accent while there is none. */
            .look-preview {
                width: 100%;
                aspect-ratio: 3 / 1;
                border-radius: var(--radius-card);
                background-color: color-mix(in srgb, var(--look-accent, var(--field)) 35%, var(--field));
                background-image: var(--wall, none);
                background-size: cover;
                background-position: center;
            }
            .look-preview.busy {
                opacity: 0.5;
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

            .cover-actions {
                display: flex;
                gap: 8px;
                flex-wrap: wrap;
                margin-top: 8px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ attribute: false }) done: () => void = () => undefined;

    /** What the fields hold; null until our card has been read. */
    @state() private fields: ProfileFields | null = null;

    @state() private rev = 0;

    #off: (() => void) | undefined;

    get #visibility() {
        return profileVisibility(this.store, this.acc);
    }

    override connectedCallback() {
        super.connectedCallback();
        const p = vcardProfiles(this.store);
        const offCard = p.subscribe(() => {
            this.rev++;
            this.#fill();
        });
        // Who sees it, in the line at the bottom.
        const offVis = this.#visibility.subscribe(() => this.rev++);
        const offCover = covers(this.store).subscribe(() => this.rev++);
        const offColor = this.store.colors.subscribe(() => this.rev++);
        const offLook = profileStyles(this.store).subscribe(() => this.rev++);
        this.#off = () => {
            offCard();
            offVis();
            offCover();
            offColor();
            offLook();
        };
        p.ensure(this.acc, this.acc);
        void this.#visibility.read();
        this.#fill();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    /** The fields from our card, once: an edit under way is never overwritten by a late answer. */
    #fill() {
        if (this.fields) return;
        const p = vcardProfiles(this.store);
        const card = p.get(this.acc, this.acc);
        if (!card && p.loading(this.acc, this.acc)) return;
        const c = card ?? { ...EMPTY_PROFILE, email: [], tel: [], url: [], impp: [] };
        this.fields = fieldsOf(c);
    }

    #set(k: TextKey, value: string) {
        if (!this.fields) return;
        this.fields = { ...this.fields, [k]: value };
    }

    #setAt(k: ListKey, i: number, value: string) {
        if (!this.fields) return;
        const xs = [...this.fields[k]];
        xs[i] = value;
        this.fields = { ...this.fields, [k]: xs };
    }

    #add(k: ListKey) {
        if (!this.fields) return;
        this.fields = { ...this.fields, [k]: [...this.fields[k], ''] };
        void this.updateComplete.then(() => {
            const inputs = this.renderRoot.querySelectorAll<HTMLInputElement>(`.list-${k} input`);
            inputs[inputs.length - 1]?.focus();
        });
    }

    #drop(k: ListKey, i: number) {
        if (!this.fields) return;
        this.fields = { ...this.fields, [k]: this.fields[k].filter((_, j) => j !== i) };
    }

    async #save() {
        const f = this.fields;
        if (!f) return;
        // No access: libtacky keeps the profile visibility's (the one choice, on the profile page).
        if (await vcardProfiles(this.store).save(this.acc, f)) this.done();
    }

    #text(k: TextKey, label: string, o: { autocomplete?: string; placeholder?: string; type?: string; hint?: string } = {}) {
        const id = `pf-${k}`;
        return fieldRow({
            label,
            htmlFor: id,
            cls: `pf pf-${k}`,
            hint: o.hint,
            control: html`<input
                id=${id}
                type=${o.type ?? 'text'}
                autocomplete=${o.autocomplete ?? 'off'}
                placeholder=${o.placeholder ?? ''}
                .value=${this.fields?.[k] ?? ''}
                @input=${(e: Event) => this.#set(k, (e.target as HTMLInputElement).value)}
            />`,
        });
    }

    #list(k: ListKey, label: string, addLabel: string, type: string, autocomplete: string) {
        const xs = this.fields?.[k] ?? [];
        const entries = xs.length ? xs : [''];
        return fieldRow({
            label,
            htmlFor: `pf-${k}-0`,
            cls: `pf pf-${k} list-${k}`,
            control: html`<div class="entries">
                    ${entries.map(
                        (v, i) => html`<div class="entry">
                            <input
                                id=${`pf-${k}-${i}`}
                                type=${type}
                                autocomplete=${autocomplete}
                                aria-label=${label}
                                .value=${v}
                                @input=${(e: Event) => this.#setAt(k, i, (e.target as HTMLInputElement).value)}
                            />
                            ${xs.length > 0
                                ? html`<button type="button" class="tool remove" title=${t('Remove')} @click=${() => this.#drop(k, i)}>
                                      ${icon('close', 18)}<span class="sr-only">${t('Remove')}</span>
                                  </button>`
                                : nothing}
                        </div>`,
                    )}
                </div>
                <button type="button" class="btn btn--quiet add add-${k}" @click=${() => this.#add(k)}>${addLabel}</button>`,
        });
    }

    /**
     * The profile's look (state/profile-styles.ts): a wallpaper and an
     * accent, for everyone or only our devices. Each change goes out at once.
     */
    #lookCard() {
        const ps = profileStyles(this.store);
        const look = ps.look(this.acc, this.acc);
        const wall = ps.wallpaper(this.acc, this.acc);
        const accent = look?.accent ?? '';
        const access: StyleAccess = look?.access === 'private' ? 'private' : 'public';
        const presets = Object.entries(ACCENT_PRESETS) as [AccentPreset, string][];
        const style = [wall ? `--wall:url("${wall}")` : '', /^#/.test(accent) ? `--look-accent:${accent}` : ''].filter(Boolean).join(';');
        return card({ title: t('Profile style'), cls: 'pf-look' }, [
            blockRow(
                html`<div class="look-preview ${ps.busy ? 'busy' : ''}" style=${style || nothing}></div>
                    <div class="cover-actions">
                        <button type="button" class="btn btn--quiet set-wallpaper" ?disabled=${ps.busy} @click=${this.#chooseWallpaper}>${t('Choose a wallpaper…')}</button>
                        ${look?.wallpaper
                            ? html`<button type="button" class="btn btn--quiet remove-wallpaper" ?disabled=${ps.busy} @click=${() => void ps.publish(this.acc, { wallpaper: null })}>${t('Remove wallpaper')}</button>`
                            : nothing}
                    </div>
                    <input class="sr-only wallpaper-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" tabindex="-1" aria-hidden="true" @change=${this.#wallpaperPicked} />`,
            ),
            blockRow(
                html`<div class="accents" role="group" aria-label=${t('Accent colour')}>
                    <button type="button" class="none" data-accent="" title=${t('None')} aria-label=${t('None')} aria-pressed=${accent ? 'false' : 'true'} @click=${() => void ps.publish(this.acc, { accent: '' })}>
                        ${accent ? nothing : icon('check', 16)}
                    </button>
                    ${presets.map(
                        ([p, hex]) => html`<button
                            type="button"
                            data-accent=${p}
                            aria-label=${p}
                            style="--c:${hex}"
                            aria-pressed=${accent === hex ? 'true' : 'false'}
                            @click=${() => void ps.publish(this.acc, { accent: hex })}
                        >
                            ${accent === hex ? icon('check', 16) : nothing}
                        </button>`,
                    )}
                </div>`,
            ),
            choiceRow<StyleAccess>({
                title: t('Who sees it'),
                name: 'look-access',
                cls: 'look-access',
                options: [
                    { label: t('Everyone'), value: 'public' },
                    { label: t('My devices'), value: 'private' },
                ],
                value: access,
                onPick: (v) => void ps.publish(this.acc, { access: v }),
            }),
            ps.error ? noteRow(ps.error, { cls: 'look-error', error: true }) : nothing,
        ]);
    }

    #chooseWallpaper = () => this.renderRoot.querySelector<HTMLInputElement>('.wallpaper-file')?.click();

    #wallpaperPicked = async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        const ps = profileStyles(this.store);
        try {
            await ps.publish(this.acc, { wallpaper: await encodeProfileWallpaper(file) });
        } catch (err) {
            ps.unreadable(err instanceof Error ? err.message : '');
        }
    };

    /** The cover: its preview (the colour while there is none), a new one, none. */
    #coverCard() {
        const c = covers(this.store);
        const url = c.url(this.acc, this.acc);
        const has = c.has(this.acc, this.acc);
        const tint = this.store.colors.jid(this.acc);
        const style = [tint ? `--tint:${tint}` : '', url ? `--cover:url("${url}")` : ''].filter(Boolean).join(';');
        return card({ title: t('Cover'), cls: 'pf-cover' }, [
            blockRow(
                html`<div class="cover-preview ${c.busy ? 'busy' : ''}" style=${style || nothing}></div>
                    <div class="cover-actions">
                        <button type="button" class="btn btn--quiet set-cover" ?disabled=${!!c.busy} @click=${this.#chooseCover}>${t('Choose a cover…')}</button>
                        ${has
                            ? html`<button type="button" class="btn btn--quiet remove-cover" ?disabled=${!!c.busy} @click=${() => void c.remove(this.acc)}>${t('Remove cover')}</button>`
                            : nothing}
                    </div>
                    <input class="sr-only cover-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" tabindex="-1" aria-hidden="true" @change=${this.#coverPicked} />`,
            ),
            c.error ? noteRow(c.error, { cls: 'cover-error', error: true }) : nothing,
        ]);
    }

    #chooseCover = () => this.renderRoot.querySelector<HTMLInputElement>('.cover-file')?.click();

    #coverPicked = async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        const c = covers(this.store);
        try {
            await c.publish(this.acc, await encodeCover(file));
        } catch (err) {
            c.unreadable(err instanceof Error ? err.message : '');
        }
    };

    #tzRow() {
        const here = (() => {
            try {
                return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
            } catch {
                return '';
            }
        })();
        const tz = this.fields?.tz ?? '';
        const time = localTime(tz, Date.now(), formatLocale());
        return fieldRow({
            label: t('Time zone'),
            htmlFor: 'pf-tz',
            cls: 'pf pf-tz',
            hint: tz && !time ? t('Not a time zone: write a name like Europe/Tallinn or an offset like +02:00.') : t('So others see what time it is for you.'),
            control: html`<div class="tz-line">
                <input
                    id="pf-tz"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="Europe/Tallinn"
                    .value=${tz}
                    @input=${(e: Event) => this.#set('tz', (e.target as HTMLInputElement).value)}
                />
                ${here && here !== tz
                    ? html`<button type="button" class="btn btn--quiet use-here" @click=${() => this.#set('tz', here)}>${t('Use this device’s')}</button>`
                    : nothing}
            </div>`,
        });
    }

    override render() {
        void this.rev;
        const f = this.fields;
        const p = vcardProfiles(this.store);
        if (!f) {
            return html`<aim-sheet data-sheet="profile-edit" heading=${t('Edit profile')}>
                <p class="row note loading" role="status">${t('Loading profile…')}</p>
            </aim-sheet>`;
        }
        const bday = f.bday;
        const dateLike = bday === '' || /^\d{4}-\d{2}-\d{2}$/.test(bday);
        return html`<aim-sheet data-sheet="profile-edit" heading=${t('Edit profile')}>
            <div class="settings">
                ${this.#coverCard()} ${this.#lookCard()}
                ${card({ title: t('Name'), cls: 'pf-names' }, [
                    this.#text('fn', t('Full name'), { autocomplete: 'name' }),
                    this.#text('given', t('Given name'), { autocomplete: 'given-name' }),
                    this.#text('family', t('Family name'), { autocomplete: 'family-name' }),
                    this.#text('nickname', t('Nickname'), { autocomplete: 'nickname' }),
                    this.#text('pronouns', t('Pronouns'), { placeholder: t('e.g. she/her') }),
                ])}
                ${card({ title: t('About you'), cls: 'pf-about' }, [
                    fieldRow({
                        label: t('About'),
                        htmlFor: 'pf-note',
                        cls: 'pf pf-note',
                        control: html`<textarea
                            id="pf-note"
                            .value=${f.note}
                            @input=${(e: Event) => this.#set('note', (e.target as HTMLTextAreaElement).value)}
                        ></textarea>`,
                    }),
                    this.#text('bday', t('Birthday'), {
                        type: dateLike ? 'date' : 'text',
                        autocomplete: 'bday',
                    }),
                ])}
                ${card({ title: t('Contact'), cls: 'pf-contact' }, [
                    this.#list('email', t('Email'), t('Add email'), 'email', 'email'),
                    this.#list('tel', t('Phone'), t('Add phone'), 'tel', 'tel'),
                    this.#list('url', t('Website'), t('Add website'), 'url', 'url'),
                ])}
                ${card({ title: t('Work'), cls: 'pf-work' }, [
                    this.#text('org', t('Organisation'), { autocomplete: 'organization' }),
                    this.#text('orgunit', t('Department')),
                    this.#text('title', t('Job title'), { autocomplete: 'organization-title' }),
                    this.#text('role', t('Role')),
                ])}
                ${card({ title: t('Place and time'), cls: 'pf-place' }, [
                    this.#text('street', t('Street'), { autocomplete: 'street-address' }),
                    this.#text('postcode', t('Postcode'), { autocomplete: 'postal-code' }),
                    this.#text('locality', t('City'), { autocomplete: 'address-level2' }),
                    this.#text('region', t('Region'), { autocomplete: 'address-level1' }),
                    this.#text('country', t('Country'), { autocomplete: 'country-name' }),
                    this.#tzRow(),
                ])}
                ${card({ title: t('Who can see this'), cls: 'pf-access', bare: true }, [
                    noteRow(visibilityNote(this.#visibility.level) || t('Choose who sees your profile on your profile page.'), { cls: 'access-note' }),
                ])}
                ${p.error ? noteRow(p.error, { cls: 'save-error', error: true }) : nothing}
            </div>
            <span slot="actions" class="spacer"></span>
            <button slot="actions" type="button" class="btn btn--quiet cancel" ?disabled=${p.saving} @click=${() => this.done()}>${t('Cancel')}</button>
            <button slot="actions" type="button" class="btn save" ?disabled=${p.saving} @click=${() => void this.#save()}>
                ${p.saving ? t('Saving…') : t('Save')}
            </button>
        </aim-sheet>`;
    }
}

registerDialog('profile-edit', { surfaces: ['modal'], width: '520px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-profile-editor .store=${store} .acc=${acc} .done=${close}></aim-profile-editor>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-profile-editor': AimProfileEditor;
    }
}
