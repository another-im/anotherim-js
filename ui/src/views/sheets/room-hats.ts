import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { newHatUri, roomHats } from '../../state/room-hats.js';
import { t } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { formStyles } from '../form-styles.js';
import { HAT_HUES, angleHue, hatAngle, hatPills, hatStyles } from '../hats.js';
import { icon } from '../icon.js';
import { nickHue, tintOfNick, unwatchTints, watchTints } from '../tint.js';
import type { OccupantHat } from '../../protocol/model.js';
import { registerDialog } from './registry.js';
import { bareJid } from '../jid.js';
import { validJid } from '../../state/signin-methods.js';
import '../sheet.js';
// "Manage members", the room menu's sibling of "Hats…": registered with it, as muc-details imports this.
import './room-members.js';
import { shownJid } from '../../protocol/jid.js';
import { memberName } from '../../state/member-name.js';

/**
 * A room's hats, for its owners and admins (Fluux's RoomHatsModal, the
 * room menu's "Hats…"): the hats the room has, each with its wearers and a
 * way to destroy it, to put it on someone by address ("Put on…", absent
 * members too), to take it off a wearer and to rename or recolour it (a
 * pencil), and "New hat…", both in the hat editor below. A member's menu
 * in the members pane puts hats on and takes them off as well, by their
 * real JID.
 */
@customElement('aim-room-hats')
export class AimRoomHats extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        hatStyles,
        css`
            :host {
                display: contents;
            }

            .hat-row {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 40px;
                padding: 4px 0;
            }

            .hat-row .two {
                flex: 1;
            }

            .wearers {
                margin: 0 0 8px;
                padding: 0;
                list-style: none;
            }

            .wearers li {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 32px;
                padding-inline-start: 12px;
                color: var(--text-dim);
            }

            .wearers li span {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            /* The icon and the words on one line, as the members pane's Invite... */
            .new-hat {
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The room's bare JID. */
    @property({ type: String }) jid = '';

    #off: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const hats = roomHats(this.store);
        this.#off = hats.subscribe(() => this.requestUpdate());
        watchTints(this);
        void hats.refresh(this.acc, this.jid);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
        unwatchTints(this);
    }

    override render() {
        const hats = roomHats(this.store);
        const defined = hats.defined(this.acc, this.jid);
        const worn = hats.worn(this.acc, this.jid) ?? [];
        return html`<aim-sheet data-sheet="room-hats" heading=${t('Hats')}>
            ${defined === null
                ? html`<p class="caption">${t('Loading…')}</p>`
                : defined.length
                  ? html`<ul class="rows hats-list">
                        ${defined.map((h) => {
                            const wearers = worn.filter((w) => w.uri === h.uri);
                            return html`<li data-uri=${h.uri}>
                                <div class="hat-row">
                                    ${hatPills([h], 1)}
                                    <span class="two"></span>
                                    <button
                                        type="button"
                                        class="head-button edit"
                                        title=${t('Edit hat')}
                                        aria-label=${`${t('Edit hat')}: ${h.title}`}
                                        @click=${() => this.#edit(h)}
                                    >
                                        ${icon('edit', 18)}
                                    </button>
                                    <button
                                        type="button"
                                        class="head-button put-on"
                                        title=${t('Put on…')}
                                        aria-label=${`${t('Put on…')}: ${h.title}`}
                                        @click=${() => void this.#putOn(h.uri, h.title)}
                                    >
                                        ${icon('personAdd', 18)}
                                    </button>
                                    <button
                                        type="button"
                                        class="head-button destroy"
                                        title=${t('Destroy hat')}
                                        aria-label=${`${t('Destroy hat')}: ${h.title}`}
                                        @click=${() => void this.#destroy(h.uri, h.title)}
                                    >
                                        ${icon('trash', 18)}
                                    </button>
                                </div>
                                ${wearers.length
                                    ? html`<ul class="wearers">
                                          ${wearers.map((w) => {
                                              // The name the user knows them by, else the address.
                                              const who = memberName(this.store, this.acc, { jid: w.jid, nick: '', name: '' });
                                              return html`<li data-jid=${w.jid}>
                                                  <span>${who || shownJid(w.jid)}</span>
                                                  <button
                                                      type="button"
                                                      class="head-button unassign"
                                                      title=${t('Take off')}
                                                      aria-label=${`${t('Take off')}: ${h.title}, ${who || w.jid}`}
                                                      @click=${() => void hats.toggle(this.acc, this.jid, w.jid, h.uri, false)}
                                                  >
                                                      ${icon('close', 16)}
                                                  </button>
                                              </li>`;
                                          })}
                                      </ul>`
                                    : nothing}
                            </li>`;
                        })}
                    </ul>`
                  : html`<p class="caption">${t('No hats yet.')}</p>`}
            <button slot="actions" type="button" class="btn new-hat" @click=${() => this.#create()}>${icon('add', 18)}${t('New hat…')}</button>
        </aim-sheet>`;
    }

    /** New hat…: its name and colour in the hat editor. */
    #create() {
        this.store.ui.open('room-hat-edit', { acc: this.acc, jid: this.jid });
    }

    /** A hat's name and colour changed (XEP-0317 3.2: created again under its URI). */
    #edit(h: OccupantHat) {
        this.store.ui.open('room-hat-edit', { acc: this.acc, jid: this.jid, uri: h.uri, title: h.title, hue: hatAngle(h.hue) });
    }

    /** Put a hat on someone by address: present or not, the room's commands go by bare JID. */
    async #putOn(uri: string, title: string) {
        const v = await this.store.ui.prompt({
            title: t('Put on {hat}', { hat: title }),
            label: t('Address'),
            value: '',
            placeholder: 'someone@example.org',
            confirm: t('Put on'),
        });
        if (v === null || !v.trim()) return;
        const jid = bareJid(v);
        if (!validJid(jid)) {
            this.store.ui.toast(t('That is not an address.'), 4000);
            return;
        }
        await roomHats(this.store).toggle(this.acc, this.jid, jid, uri, true);
    }

    async #destroy(uri: string, title: string) {
        const ok = await this.store.ui.confirm({
            title: t('Destroy hat'),
            text: t('Take {hat} off everyone and destroy it?', { hat: title }),
            confirm: t('Destroy'),
            danger: true,
        });
        if (ok) await roomHats(this.store).destroy(this.acc, this.jid, uri);
    }
}

/**
 * A hat's name and colour (the Hats sheet's New hat… and its pencil): the
 * name, then the colour as a row of round swatches -- Auto, the XEP-0392
 * colour of the hat's URI that every client gives a hat with no hue, and
 * HAT_HUES, each a XEP-0392 hue angle sent as hats#hue (XEP-0317 3.2) --
 * and the pill as it will look. Save makes the hat, or changes the one it
 * was opened on under the same URI.
 */
@customElement('aim-room-hat-edit')
export class AimRoomHatEdit extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        hatStyles,
        css`
            :host {
                display: contents;
            }

            form {
                display: grid;
                gap: 14px;
            }

            label.name {
                display: grid;
                gap: 6px;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .heading {
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            /* One row of nine on a phone: the gaps narrow, never a second row. */
            .hues {
                display: grid;
                grid-template-columns: repeat(9, minmax(0, 32px));
                gap: min(10px, 1.6vw);
            }

            .hue {
                display: grid;
                place-items: center;
                width: 100%;
                aspect-ratio: 1;
                padding: 0;
                border-radius: 50%;
                background: var(--selection);
                color: var(--text-dim);
            }

            @supports (color: oklch(50% 0.1 0)) {
                .hue.hued {
                    background: oklch(var(--nick-l) var(--nick-c) var(--hat-h));
                    color: oklch(clamp(15%, calc((60% - var(--nick-l)) * 100), 100%) 0 0);
                }
            }

            /* Auto: a dashed ring round its colour. */
            .hue.auto {
                border: 2px dashed var(--text-dim);
            }

            .hue .letter {
                font-size: var(--font-size-tiny);
                font-weight: 700;
            }

            .hue svg.icon {
                display: none;
            }

            .hue[aria-checked='true'] svg.icon {
                display: block;
            }

            .hue[aria-checked='true'] .letter {
                display: none;
            }

            .hue[aria-checked='true'],
            .hue:focus-visible {
                outline: 2px solid var(--text-primary);
                outline-offset: 2px;
            }

            .preview {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 24px;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The room's bare JID. */
    @property({ type: String }) jid = '';
    /** The hat changed; '' for a new one. */
    @property({ type: String }) uri = '';
    /** Its name as it was ('' for a new one). */
    @property({ type: String }) hatTitle = '';
    /** Its hue angle, null for Auto. */
    @property({ attribute: false }) hue: number | null = null;
    @property({ attribute: false }) close: () => void = () => undefined;

    @state() private name = '';
    @state() private picked: number | null = null;
    @state() private saving = false;
    /** The URI a new hat is made under, chosen once so Auto's colour is the one it gets. */
    #uri = '';

    override connectedCallback() {
        super.connectedCallback();
        watchTints(this);
        this.name = this.hatTitle;
        this.picked = hatAngle(this.hue);
        this.#uri = this.uri || newHatUri();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        unwatchTints(this);
    }

    override render() {
        const autoHue = nickHue(tintOfNick(this.#uri));
        const swatch = (angle: number | null) => {
            const h = angle === null ? autoHue : angleHue(angle);
            const label = angle === null ? t('Auto') : t('Colour {n}', { n: HAT_HUES.indexOf(angle) + 1 });
            return html`<button
                type="button"
                role="radio"
                class="hue ${angle === null ? 'auto' : ''} ${h ? 'hued' : ''}"
                data-hue=${angle === null ? 'auto' : String(angle)}
                style=${h ? `--hat-h:${h}` : nothing}
                aria-label=${label}
                title=${label}
                aria-checked=${this.picked === angle ? 'true' : 'false'}
                @click=${() => (this.picked = angle)}
            >
                ${angle === null ? html`<span class="letter" aria-hidden="true">A</span>` : nothing}${icon('check', 16)}
            </button>`;
        };
        const preview: OccupantHat = { uri: this.#uri, title: this.name.trim() || t('Hat'), ...(this.picked === null ? {} : { hue: this.picked }) };
        return html`<aim-sheet data-sheet="room-hat-edit" heading=${this.uri ? t('Edit hat') : t('New hat')}>
            <form id="hat-edit" @submit=${this.#save}>
                <label class="name"
                    >${t('Name')}
                    <input
                        type="text"
                        autocomplete="off"
                        maxlength="64"
                        .value=${this.name}
                        @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)}
                /></label>
                <p class="heading" id="hat-hue-heading">${t('Colour')}</p>
                <div class="hues" role="radiogroup" aria-labelledby="hat-hue-heading">${swatch(null)}${HAT_HUES.map((a) => swatch(a))}</div>
                <div class="preview">${hatPills([preview], 1)}</div>
            </form>
            <button slot="actions" type="button" class="btn btn--quiet dismiss" @click=${() => this.close()}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="hat-edit" class="btn save" ?disabled=${this.saving || !this.name.trim()}>
                ${this.uri ? t('Save') : t('Create')}
            </button>
        </aim-sheet>`;
    }

    #save = async (e: Event) => {
        e.preventDefault();
        const name = this.name.trim();
        if (!name || this.saving) return;
        this.saving = true;
        const why = await roomHats(this.store).create(this.acc, this.jid, name, this.picked, this.#uri);
        this.saving = false;
        if (!why) this.close();
    };
}

registerDialog('room-hat-edit', { surfaces: ['modal'], width: '400px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const hue = typeof props.hue === 'number' ? props.hue : null;
    return html`<aim-room-hat-edit
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .uri=${String(props.uri ?? '')}
        .hatTitle=${String(props.title ?? '')}
        .hue=${hue}
        .close=${close}
    ></aim-room-hat-edit>`;
});

registerDialog('room-hats', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-room-hats .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-room-hats>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-hats': AimRoomHats;
        'aim-room-hat-edit': AimRoomHatEdit;
    }
}
