import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { EMPTY_PROFILE, fieldsOf, localTime, vcardProfiles, type ProfileAccess, type ProfileFields } from '../state/vcard-profiles.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { card, choiceRow, fieldRow, noteRow, settingsStyles } from './settings-rows.js';
import { icon } from './icon.js';
import { formatLocale, t } from '../i18n/index.js';
import './sheet.js';

type TextKey = Exclude<keyof ProfileFields, 'email' | 'tel' | 'url' | 'impp'>;
type ListKey = 'email' | 'tel' | 'url';

/**
 * My profile's editor (sheet kind `profile-edit`, `{acc}`): every field of
 * our vCard a person can set -- names, pronouns, About, emails, phones,
 * websites, the work, the place, the birthday and the time zone -- and who
 * may see it, Contacts (the default) or Everyone. Save writes it with
 * `vcard set` (state/vcard-profiles.ts), which publishes the vCard4 PEP
 * item (XEP-0292) and the vcard-temp copy (XEP-0054) together, so Gajim,
 * Conversations, Dino and Monal all show it. The picture is the avatar's
 * own business (XEP-0084) and is not touched here, nor are the card's other
 * elements, other chat addresses among them, which go back as they were.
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

            aim-sheet {
                --sheet-width: 520px;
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
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ attribute: false }) done: () => void = () => undefined;

    /** What the fields hold; null until our card has been read. */
    @state() private fields: ProfileFields | null = null;

    @state() private access: ProfileAccess = 'contacts';

    @state() private rev = 0;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const p = vcardProfiles(this.store);
        this.#off = p.subscribe(() => {
            this.rev++;
            this.#fill();
        });
        p.ensure(this.acc, this.acc);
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
        this.access = c.access;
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
        if (await vcardProfiles(this.store).save(this.acc, f, this.access)) this.done();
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
            return html`<aim-sheet heading=${t('Edit profile')}>
                <p class="row note loading" role="status">${t('Loading profile…')}</p>
            </aim-sheet>`;
        }
        const bday = f.bday;
        const dateLike = bday === '' || /^\d{4}-\d{2}-\d{2}$/.test(bday);
        return html`<aim-sheet heading=${t('Edit profile')}>
            <div class="settings">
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
                    choiceRow<ProfileAccess>({
                        title: t('Who can see this'),
                        name: 'profile-access',
                        options: [
                            { label: t('Contacts'), value: 'contacts' },
                            { label: t('Everyone'), value: 'public' },
                        ],
                        value: this.access,
                        onPick: (v) => (this.access = v),
                    }),
                    noteRow(
                        this.access === 'public'
                            ? t('Anyone who knows your address can read your profile.')
                            : t('Only your contacts can read your profile. Apps that read the older vCard format see your name and nickname alone.'),
                        { cls: 'access-note' },
                    ),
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
