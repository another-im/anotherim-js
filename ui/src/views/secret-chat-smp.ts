import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { errorText } from '../state/observable.js';
import { resourceOf, secretChats, smpResultText, type SmpPhase } from '../state/secret-chats.js';
import type { Store } from '../state/store.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { t } from '../i18n/index.js';
import './sheet.js';

/**
 * Verify the other side: the Socialist Millionaires' Protocol dialog
 * (GROUPCALLS.md §4.5). Two ways in:
 *
 * - `mode: 'start'` -- we ask. Either a question the peer must answer
 *   (`smp_start -secret A -question Q`) or a secret both already know
 *   (`smp_start -secret S`).
 * - `mode: 'answer'` -- they asked (`<SmpRequest>`); the question is shown
 *   when there is one, and the answer goes as `smp_answer`.
 *
 * Once running, the sheet waits on `<SmpResult>` and says what came of it;
 * Abort is `smp_abort`. Success is what verifies the fingerprint, so the
 * sheet says so rather than asking for a switch to be flipped too.
 */
@customElement('aim-secret-chat-smp')
export class AimSecretChatSmp extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .choice {
                display: flex;
                gap: 14px;
                margin-bottom: 12px;
            }

            .choice label {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .question {
                margin: 0 0 12px;
                padding: 10px 12px;
                border-left: 3px solid var(--accent);
                background: var(--field);
                border-radius: var(--radius-control);
            }

            .running {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 12px 0;
                color: var(--text-dim);
            }

            .spin {
                width: 16px;
                height: 16px;
                border: 2px solid var(--hairline);
                border-top-color: var(--accent);
                border-radius: 50%;
                animation: spin 0.9s linear infinite;
            }

            @keyframes spin {
                to {
                    transform: rotate(360deg);
                }
            }

            .result {
                margin: 0;
                padding: 12px;
                border-radius: var(--radius-control);
                font-weight: 600;
            }

            .result--succeeded {
                border: 1px solid var(--positive);
                color: var(--positive);
            }

            .result--failed {
                border: 1px solid var(--negative);
                color: var(--negative);
            }

            .result--aborted {
                border: 1px solid var(--hairline);
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The peer's full JID. */
    @property({ type: String }) jid = '';

    @property({ type: String }) mode: 'start' | 'answer' = 'start';

    @state() private way: 'question' | 'secret' = 'question';
    @state() private question = '';
    @state() private answer = '';
    @state() private error = '';
    @state() private tick = 0;

    #off: (() => void) | undefined;

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store')) {
            this.#off?.();
            this.#off = this.store ? secretChats(this.store).subscribe(() => this.tick++) : undefined;
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    /** The exchange as the controller has it. */
    get phase(): SmpPhase {
        return this.store ? secretChats(this.store).smpOf(this.acc, this.jid) : { kind: 'idle' };
    }

    override render() {
        const who = resourceOf(this.jid) || this.jid;
        const phase = this.phase;
        return html`<aim-sheet heading=${t('Verify {who}', { who })}>
            ${phase.kind === 'running'
                ? this.#running(who)
                : phase.kind === 'result'
                  ? this.#result(phase.result, who)
                  : this.mode === 'answer'
                    ? this.#answerForm(phase.kind === 'asked' ? phase.question : '')
                    : this.#startForm()}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            ${this.#actions(phase)}
        </aim-sheet>`;
    }

    #startForm() {
        const q = this.way === 'question';
        return html`<p class="caption">
                ${t('Verifying proves the other side holds the key you see, without either of you reading a fingerprint aloud. Ask something only they can answer, or agree on a secret over another channel.')}
            </p>
            <form id="smp" @submit=${this.#submit}>
                <div class="choice" role="radiogroup">
                    <label
                        ><input type="radio" name="way" value="question" .checked=${q} @change=${() => (this.way = 'question')} />
                        ${t('Question and answer')}</label
                    >
                    <label
                        ><input type="radio" name="way" value="secret" .checked=${!q} @change=${() => (this.way = 'secret')} />
                        ${t('Shared secret')}</label
                    >
                </div>
                ${q
                    ? html`<label class="field">
                          <span>${t('Question')}</span>
                          <input
                              id="smp-question"
                              type="text"
                              autofocus
                              autocomplete="off"
                              placeholder=${t('Where did we first meet?')}
                              .value=${this.question}
                              @input=${(e: Event) => (this.question = (e.target as HTMLInputElement).value)}
                          />
                      </label>`
                    : nothing}
                <label class="field">
                    <span>${q ? t('Answer') : t('Shared secret')}</span>
                    <input
                        id="smp-secret"
                        type="text"
                        autocomplete="off"
                        ?autofocus=${!q}
                        .value=${this.answer}
                        @input=${(e: Event) => (this.answer = (e.target as HTMLInputElement).value)}
                    />
                </label>
            </form>`;
    }

    #answerForm(question: string) {
        return html`${question
                ? html`<p class="caption">${t('They ask:')}</p>
                      <p class="question">${question}</p>`
                : html`<p class="caption">${t('They want to compare a secret you both know. Type it exactly as agreed.')}</p>`}
            <form id="smp" @submit=${this.#submit}>
                <label class="field">
                    <span>${question ? t('Your answer') : t('Shared secret')}</span>
                    <input
                        id="smp-secret"
                        type="text"
                        autofocus
                        autocomplete="off"
                        .value=${this.answer}
                        @input=${(e: Event) => (this.answer = (e.target as HTMLInputElement).value)}
                    />
                </label>
            </form>`;
    }

    #running(who: string) {
        return html`<div class="running" role="status"><span class="spin"></span><span>${t('Verifying with {who}…', { who })}</span></div>`;
    }

    #result(result: 'succeeded' | 'failed' | 'aborted', who: string) {
        return html`<p class="result result--${result}" role="status">${smpResultText(result, who)}</p>`;
    }

    #actions(phase: SmpPhase) {
        if (phase.kind === 'running') {
            return html`<button slot="actions" class="btn btn--quiet abort" @click=${this.#abort}>${t('Abort')}</button>`;
        }
        if (phase.kind === 'result') {
            return html`<button slot="actions" class="btn done" @click=${this.#done}>${t('Close')}</button>`;
        }
        const ok = !!this.answer.trim() && (this.mode === 'answer' || this.way === 'secret' || !!this.question.trim());
        return html`<button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" class="btn go" form="smp" type="submit" ?disabled=${!ok}>
                ${this.mode === 'answer' ? t('Answer') : t('Verify')}
            </button>`;
    }

    #submit = (e: Event) => {
        e.preventDefault();
        const secret = this.answer.trim();
        if (!secret) return;
        const sc = secretChats(this.store);
        this.error = '';
        const p =
            this.mode === 'answer'
                ? sc.smpAnswer(this.acc, this.jid, secret)
                : sc.smpStart(this.acc, this.jid, secret, this.way === 'question' ? this.question.trim() : '');
        p.catch((err: unknown) => (this.error = errorText(err)));
    };

    #abort = () => {
        void secretChats(this.store).smpAbort(this.acc, this.jid);
    };

    /** Close and leave the result behind, so the next Verify starts fresh. */
    #done = () => {
        secretChats(this.store).clearSmp(this.acc, this.jid);
        this.#close();
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('secret-chat-smp', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const jid = String(props.jid ?? '');
    const mode = props.mode === 'answer' ? 'answer' : 'start';
    return html`<aim-secret-chat-smp .store=${store} .acc=${acc} .jid=${jid} .mode=${mode}></aim-secret-chat-smp>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-secret-chat-smp': AimSecretChatSmp;
    }
}
