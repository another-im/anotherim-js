import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { settingsStyles, toggleRow } from './settings-rows.js';
import { laterLabel } from './format.js';
import { fromLocalInput, localInput, pickedTimeProblem, presetTimes } from '../state/schedule.js';
import { icon } from './icon.js';
import './sheet.js';

/**
 * "Schedule message" (the user, 2026-10-26: "set to send after 8 hours"):
 * opened from the Send button's menu, and from a scheduled message's
 * "Change time". Three presets -- in an hour, in eight hours, tomorrow at
 * nine -- each with the time it means under it, then a date and a time of
 * one's own (the platform's own pickers), none past what the chat's
 * scheduler takes (`maxAt`). A "Without sound" switch goes with a new one,
 * as in Telegram, since the two combine; a change of time keeps the
 * message as it was sent.
 *
 * It sends nothing itself: `pick` (from the opener) gets the time in
 * microseconds and the switch, and the sheet closes.
 */
@customElement('aim-schedule-sheet')
export class AimScheduleSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 400px;
            }

            .presets {
                display: grid;
                gap: 6px;
                margin: 0 0 12px;
            }

            .preset {
                display: flex;
                align-items: center;
                gap: 12px;
                width: 100%;
                padding: 10px 12px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-primary);
                font: inherit;
                text-align: start;
                cursor: pointer;
            }

            .preset:hover:not(:disabled) {
                background: var(--menu-hover);
            }

            .preset:disabled {
                opacity: 0.5;
                cursor: default;
            }

            .preset .text {
                display: grid;
                gap: 2px;
                min-width: 0;
            }

            .preset .when {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .custom {
                display: grid;
                gap: 6px;
                margin: 0 0 12px;
            }

            .custom .pair {
                display: flex;
                gap: 8px;
                align-items: center;
            }

            .custom input {
                flex: 1;
                min-width: 0;
            }

            .problem {
                color: var(--negative);
                font-size: var(--font-size-small);
                margin: 0;
            }

            .silent-row {
                border-top: var(--hairline-width) solid var(--hairline);
                margin: 0 -4px;
            }
        `,
    ];

    /** The latest time the scheduler takes (microseconds); 0 for none known. */
    @property({ type: Number }) maxAt = 0;

    /** `send` for a new one (with the switch), `change` for a new time of one scheduled. */
    @property({ type: String }) mode: 'send' | 'change' = 'send';

    /** The time a change starts from (microseconds), 0 for a new one. */
    @property({ type: Number }) at = 0;

    @property({ attribute: false }) pick: ((at: number, silent: boolean) => void) | null = null;

    @property({ type: Boolean }) silent = false;

    @state() private custom = '';

    @state() private problem = '';

    /** Now, as the sheet was opened: what the presets count from. */
    #now = Date.now();

    override connectedCallback() {
        super.connectedCallback();
        this.#now = Date.now();
        // The picker starts on the time being changed, else an hour from now.
        this.custom = localInput(this.at || presetTimes(this.#now).hour);
    }

    override render() {
        const p = presetTimes(this.#now);
        const presets: Array<{ cls: string; label: string; at: number }> = [
            { cls: 'in-hour', label: t('In 1 hour'), at: p.hour },
            { cls: 'in-eight', label: t('In 8 hours'), at: p.eight },
            { cls: 'tomorrow', label: t('Tomorrow at 9:00'), at: p.tomorrow },
        ];
        const min = localInput(this.#now * 1000);
        const max = this.maxAt ? localInput(this.maxAt) : '';
        return html`<aim-sheet heading=${this.mode === 'change' ? t('Change time') : t('Schedule message')}>
            <div class="presets" role="group" aria-label=${t('When to send')}>
                ${presets.map(
                    (x) => html`<button
                        type="button"
                        class="preset ${x.cls}"
                        ?disabled=${!!this.maxAt && x.at > this.maxAt}
                        @click=${() => this.#done(x.at)}
                    >
                        ${icon('schedule', 20)}
                        <span class="text">
                            <span>${x.label}</span>
                            <span class="when">${laterLabel(x.at, this.#now)}</span>
                        </span>
                    </button>`,
                )}
            </div>
            <form class="custom" @submit=${this.#onCustom}>
                <label for="schedule-at">${t('Pick date and time')}</label>
                <span class="pair">
                    <input
                        id="schedule-at"
                        type="datetime-local"
                        min=${min}
                        max=${max || nothing}
                        .value=${this.custom}
                        @input=${(e: Event) => {
                            this.custom = (e.target as HTMLInputElement).value;
                            this.problem = '';
                        }}
                    />
                    <button class="btn schedule-at" type="submit">${this.mode === 'change' ? t('Save') : t('Schedule')}</button>
                </span>
                ${this.problem ? html`<p class="problem" role="alert">${this.problem}</p>` : nothing}
            </form>
            ${this.mode === 'send'
                ? html`<div class="silent-row">
                      ${toggleRow({
                          title: t('Without sound'),
                          subtitle: t('They get it without a sound or a vibration.'),
                          checked: this.silent,
                          cls: 'schedule-silent',
                          onChange: (on) => (this.silent = on),
                      })}
                  </div>`
                : nothing}
        </aim-sheet>`;
    }

    #onCustom = (e: Event) => {
        e.preventDefault();
        const at = fromLocalInput(this.custom);
        const problem = pickedTimeProblem(at, Date.now(), this.maxAt);
        if (problem) {
            this.problem = problem;
            return;
        }
        this.#done(at);
    };

    #done(at: number) {
        this.pick?.(at, this.silent);
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

registerDialog(
    'schedule-message',
    { surfaces: ['modal'], width: '400px' },
    (props) =>
        html`<aim-schedule-sheet
            .maxAt=${Number(props.maxAt) || 0}
            .mode=${props.mode === 'change' ? 'change' : 'send'}
            .at=${Number(props.at) || 0}
            ?silent=${props.silent === true}
            .pick=${(props.pick as ((at: number, silent: boolean) => void) | undefined) ?? null}
        ></aim-schedule-sheet>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-schedule-sheet': AimScheduleSheet;
    }
}
