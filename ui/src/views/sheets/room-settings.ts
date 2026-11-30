import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../../i18n/index.js';
import type { Store } from '../../state/store.js';
import { displayFormCache } from '../../state/forms.js';
import {
    RoomConfig,
    configChanged,
    configMissing,
    optionLabel,
    restShown,
    seedAnswers,
    splitConfig,
    type CommonField,
    type ConfigState,
} from '../../state/room-config.js';
import type { AimDataForm } from '../data-form.js';
import { fieldTrue } from '../../protocol/coerce.js';
import { roomOf } from '../../protocol/model.js';
import { mux } from '../../state/mux.js';
import { registerDialog } from './registry.js';
import { sharedStyles } from '../shared-styles.js';
import { actionRow, blockRow, card, choiceRow, fieldRow, noteRow, settingsStyles, toggleRow } from '../settings-rows.js';
import '../data-form.js';
import '../sheet.js';

/**
 * Room settings… (the room's details, for its owner): the room's
 * configuration form (XEP-0045 §10.2, `state/room-config.ts`) presented as
 * Conversations presents it -- the questions everyone asks as plain rows in
 * the app's words (name and description; members only, listed, kept when
 * empty, how many; moderated, who sees real addresses, who may invite and
 * change the subject, the archive), then whatever else this server asks,
 * drawn by the app's one data-form renderer under More settings. Save sends
 * the server's form back with the answers; a refusal stays on the sheet in
 * the room's words.
 */
@customElement('aim-room-settings')
export class AimRoomSettings extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 520px;
                --sheet-body: var(--background);
            }

            .row.field input,
            .row.field textarea {
                width: 100%;
                box-sizing: border-box;
            }

            .row.field textarea {
                min-height: 4em;
                resize: vertical;
            }

            .busy {
                color: var(--text-dim);
                text-align: center;
            }

            .rest[hidden] {
                display: none;
            }

            .spacer {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The room's JID. */
    @property({ type: String }) jid = '';

    @state() private cfg!: ConfigState;

    /** The first-class rows' answers, keyed by var, over the server's own. */
    @state() private answers: Record<string, string[]> = {};

    /** The rest of the form's answers, as `<aim-data-form>` last reported them. */
    @state() private restAnswers: Record<string, string[]> = {};

    @state() private more = false;

    @state() private missing: string[] = [];

    #ctl: RoomConfig | undefined;
    #display = displayFormCache();
    #split = splitCache();
    #offMux: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        // A MUX channel: whether its guests see the members' addresses (its #channel form's guest-jids).
        if (this.#isMux()) {
            this.#offMux = mux(this.store).subscribe(() => this.requestUpdate());
            void mux(this.store).refreshGuestJids(this.acc, this.jid);
        }
        this.#ctl = new RoomConfig(this.store.backend, this.acc, this.jid);
        this.cfg = this.#ctl.state;
        this.#ctl.subscribe((s) => {
            if (s.form !== this.cfg.form) {
                this.answers = seedAnswers(s.form);
                this.restAnswers = {};
            }
            this.cfg = s;
        });
        this.#ctl.load();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#ctl?.dispose();
        this.#offMux?.();
        this.#offMux = null;
    }

    /** The room is a MUX channel (its row says which MUX room it belongs to). */
    #isMux(): boolean {
        const jid = roomOf(this.jid).toLowerCase();
        return this.store.state.chats.some((c) => !!c.mux_room && (!c.acc || c.acc === this.acc) && roomOf(c.jid).toLowerCase() === jid);
    }

    /** The controller, for tests. */
    get config(): RoomConfig | undefined {
        return this.#ctl;
    }

    /** Every answer as it stands: the server's, the rows', the rest's. */
    get allAnswers(): Record<string, string[]> {
        return { ...this.answers, ...this.restAnswers };
    }

    override render() {
        const c = this.cfg;
        const editing = c.phase === 'form' || c.phase === 'saving';
        const changed = editing && configChanged(c.form, this.allAnswers);
        return html`<aim-sheet data-sheet="room-settings" heading=${t('Room settings')}>
            ${c.phase === 'loading' ? html`<p class="busy asking">${t('Asking the room…')}</p>` : nothing}
            ${c.phase === 'failed' ? html`<div class="settings">${noteRow(c.error, { error: true, cls: 'refused' })}</div>` : nothing}
            ${editing ? this.#form(c) : nothing}
            <button slot="actions" type="button" class="btn btn--quiet dismiss" @click=${this.#close}>
                ${c.phase === 'failed' ? t('Close') : t('Cancel')}
            </button>
            <span slot="actions" class="spacer"></span>
            ${c.phase === 'failed'
                ? html`<button slot="actions" type="button" class="btn btn--quiet again" @click=${() => this.#ctl?.load()}>${t('Try again')}</button>`
                : nothing}
            ${editing
                ? html`<button slot="actions" type="submit" form="room-settings" class="btn save" ?disabled=${c.phase === 'saving' || !changed}>
                      ${c.phase === 'saving' ? t('Saving…') : t('Save')}
                  </button>`
                : nothing}
        </aim-sheet>`;
    }

    #form(c: ConfigState) {
        const { common, rest } = this.#split(c.form);
        const { form: restForm } = this.#display(rest);
        const group = (g: CommonField['spec']['group']) => common.filter((x) => x.spec.group === g).map((x) => this.#row(x));
        const about = group('about');
        const access = group('access');
        // For the channel's manager: its guests with an account see the members' addresses here (mux-0 §6 guest-jids).
        if (this.#offMux && mux(this.store).guestJids(this.acc, this.jid)) access.push(noteRow(t("Guests can see members' addresses here"), { cls: 'guest-jids' }));
        const inside = group('inside');
        const hasRest = restShown(rest);
        return html`<form id="room-settings" class="settings" @submit=${this.#save}>
            ${c.form?.instructions && !common.length ? html`<p class="caption">${c.form.instructions}</p>` : nothing}
            ${about.length ? card({ title: t('Room'), cls: 'cfg-about' }, about) : nothing}
            ${access.length ? card({ title: t('Who can join'), cls: 'cfg-access' }, access) : nothing}
            ${inside.length ? card({ title: t('In the room'), cls: 'cfg-inside' }, inside) : nothing}
            ${hasRest
                ? card({ title: t('More settings'), cls: 'cfg-more', bare: common.length > 0 }, [
                      common.length
                          ? actionRow({
                                title: this.more ? t('Hide') : t('More settings'),
                                subtitle: this.more ? undefined : t('Everything else this server lets you set'),
                                cls: 'more-toggle',
                                expanded: this.more,
                                controls: 'cfg-rest',
                                onClick: () => (this.more = !this.more),
                            })
                          : nothing,
                      // Drawn while folded too, so its answers live on.
                      html`<div class="rest" id="cfg-rest" ?hidden=${common.length > 0 && !this.more}>
                          ${blockRow(
                              html`<aim-data-form
                                  bare
                                  ?readonly=${c.phase === 'saving'}
                                  .form=${restForm}
                                  @answers-change=${this.#restChanged}
                                  @submit-form=${(e: Event) => {
                                      e.stopPropagation();
                                      this.#submit();
                                  }}
                              ></aim-data-form>`,
                          )}
                      </div>`,
                  ])
                : nothing}
            ${this.missing.length
                ? noteRow(t('Fill in the required fields first: {fields}', { fields: this.missing.join(', ') }), { error: true, cls: 'missing' })
                : nothing}
            ${c.error ? noteRow(c.error, { error: true, cls: 'refused' }) : nothing}
        </form>`;
    }

    /** One first-class field as the row its kind calls for. */
    #row(x: CommonField) {
        const v = x.var;
        const cls = `cfg-${short(v)}`;
        const value = this.answers[v] ?? [];
        const set = (next: string[]) => (this.answers = { ...this.answers, [v]: next });
        const options = x.field.options ?? [];
        if (x.spec.kind === 'switch') {
            return toggleRow({
                title: x.spec.title,
                subtitle: x.spec.subtitle,
                checked: fieldTrue(value),
                cls,
                disabled: this.cfg.phase === 'saving',
                onChange: (on) => set([on ? '1' : '0']),
            });
        }
        if (x.spec.kind === 'choice' && options.length) {
            const opts = options.map((o) => ({ value: o.value, label: optionLabel(v, o.value, o.label) }));
            const cur = value[0] ?? '';
            // A value the server holds but does not offer is still the room's.
            if (cur && !opts.some((o) => o.value === cur)) opts.unshift({ value: cur, label: cur });
            return choiceRow<string>({
                title: x.spec.title,
                name: cls,
                options: opts,
                value: cur,
                onPick: (p) => set([p]),
            });
        }
        const multi = x.field.type === 'text-multi';
        const id = `cfg-${short(v)}`;
        return fieldRow({
            label: x.spec.title,
            htmlFor: id,
            cls,
            control: multi
                ? html`<textarea
                      id=${id}
                      ?disabled=${this.cfg.phase === 'saving'}
                      .value=${value.join('\n')}
                      @input=${(e: Event) => set((e.target as HTMLTextAreaElement).value.split('\n'))}
                  ></textarea>`
                : html`<input
                      id=${id}
                      type="text"
                      autocomplete="off"
                      ?disabled=${this.cfg.phase === 'saving'}
                      .value=${value[0] ?? ''}
                      @input=${(e: Event) => set([(e.target as HTMLInputElement).value])}
                  />`,
        });
    }

    #restChanged = () => {
        const f = this.renderRoot.querySelector<AimDataForm>('aim-data-form');
        if (f) this.restAnswers = f.answers;
    };

    #save = (e: Event) => {
        e.preventDefault();
        this.#submit();
    };

    async #submit() {
        const c = this.cfg;
        if (c.phase !== 'form' || !c.form) return;
        const answers = this.allAnswers;
        if (!configChanged(c.form, answers)) return;
        this.missing = configMissing(c.form, answers);
        if (this.missing.length) {
            this.more = true;
            return;
        }
        if (await this.#ctl!.save(answers)) {
            this.store.ui.toast(t('Room settings saved'));
            this.#close();
        }
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

/** A var without the registry's prefix, for a class name. */
function short(v: string): string {
    return v.replace(/^muc#roomconfig_/, '').replace(/[^A-Za-z0-9_-]+/g, '-');
}

/** `splitConfig`, remembered for as long as the form is the same object (the rest's renderer reseeds on a new one). */
function splitCache(): typeof splitConfig {
    let wire: Parameters<typeof splitConfig>[0];
    let out: ReturnType<typeof splitConfig> = { common: [], rest: null };
    return (w) => {
        if (w !== wire) {
            wire = w;
            out = splitConfig(w);
        }
        return out;
    };
}

registerDialog('room-settings', { surfaces: ['modal'], width: '520px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const jid = String(props.jid ?? '');
    return html`<aim-room-settings .store=${store} .acc=${acc} .jid=${jid}></aim-room-settings>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-settings': AimRoomSettings;
    }
}
