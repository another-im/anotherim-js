import { LitElement, css, html, nothing } from 'lit';
import { withheld, withheldNow, withheldText } from '../../state/mux-rights.js';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import type { ChatEntry } from '../../protocol/model.js';
import type { PollsSendArgs } from '../../protocol/generated/api.js';
import { isMtproto } from '../../state/mtproto.js';
import { isSecret } from '../../state/secret-chat.js';
import { isPm } from '../../state/muc-pm.js';
import { mailChats } from '../../state/chatmail.js';
import { gatewayFor } from '../../state/gateway-chat.js';
import { fromLocalInput, localInput } from '../../state/local-input.js';
import { errorText } from '../../state/observable.js';
import { t } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { formStyles } from '../form-styles.js';
import { settingsStyles, toggleRow } from '../settings-rows.js';
import { icon } from '../icon.js';
import { registerDialog } from './registry.js';
import '../sheet.js';
import { rowIsMegolm } from '../../protocol/megolm.js';

/** What urn:fluux:poll:0 takes (poll-fluux-0.md §3.1): its limits, as libtacky checks them. */
export const POLL_LIMITS = { question: 300, option: 100, description: 1024, minOptions: 2, maxOptions: 20 } as const;

/**
 * The emojis an option votes with. libtacky numbers the first nine itself
 * (1️⃣ to 9️⃣, Fluux Messenger's set); past nine every option needs its own,
 * so a longer poll sends these: the nine, 🔟, then ten coloured shapes,
 * each one emoji as XEP-0444 asks of a reaction.
 */
export const POLL_EMOJIS: readonly string[] = [
    ...Array.from({ length: 9 }, (_, i) => `${i + 1}️⃣`),
    '\u{1F51F}',
    '\u{1F534}',
    '\u{1F7E0}',
    '\u{1F7E1}',
    '\u{1F7E2}',
    '\u{1F535}',
    '\u{1F7E3}',
    '\u{1F7E4}',
    '⚫',
    '⚪',
    '\u{1F7E5}',
];

/** The sheet's fields as typed. */
export interface PollDraft {
    question: string;
    description: string;
    /** Every option field, empty ones included (they are left out). */
    options: string[];
    multiple: boolean;
    hide: boolean;
    /** The `datetime-local` value of the end, '' for none. */
    deadline: string;
}

/** The options a draft sends: its fields' words, trimmed, the empty ones left out. */
export function draftOptions(d: Pick<PollDraft, 'options'>): string[] {
    return d.options.map((o) => o.trim()).filter((o) => o !== '');
}

/** What is wrong with a draft, in words; '' when it can go. `nowUs` is for the tests. */
export function pollProblem(d: PollDraft, nowUs = Date.now() * 1000): string {
    const q = d.question.trim();
    if (!q) return t('Write a question.');
    if (q.length > POLL_LIMITS.question) return t('The question is too long: {n} characters at most.', { n: POLL_LIMITS.question });
    const options = draftOptions(d);
    if (options.length < POLL_LIMITS.minOptions) return t('Give at least two options.');
    if (options.length > POLL_LIMITS.maxOptions) return t('{n} options at most.', { n: POLL_LIMITS.maxOptions });
    if (options.some((o) => o.length > POLL_LIMITS.option)) return t('An option is too long: {n} characters at most.', { n: POLL_LIMITS.option });
    if (d.description.trim().length > POLL_LIMITS.description) {
        return t('The description is too long: {n} characters at most.', { n: POLL_LIMITS.description });
    }
    if (d.deadline) {
        const at = fromLocalInput(d.deadline);
        if (!at) return t('Pick a valid end time.');
        if (at <= nowUs) return t('The end time has passed.');
    }
    return '';
}

/** The `polls send` a valid draft makes: only what was set, the emojis only past nine options. */
export function pollSendArgs(acc: string, jid: string, d: PollDraft): PollsSendArgs {
    const options = draftOptions(d);
    const description = d.description.trim();
    const deadline = d.deadline ? fromLocalInput(d.deadline) : 0;
    return {
        acc,
        jid,
        question: d.question.trim(),
        options,
        ...(options.length > 9 ? { emojis: POLL_EMOJIS.slice(0, options.length) } : {}),
        ...(description ? { description } : {}),
        ...(d.multiple ? { allow_multiple: true } : {}),
        ...(d.hide ? { hide_results: true } : {}),
        ...(deadline ? { deadline } : {}),
    };
}

/**
 * Whether a poll can be started in a chat: a one-to-one XMPP chat or a room
 * (poll-fluux-0.md: rooms, and 1:1 chats as libtacky's extension). Not a
 * room's private message, not a secret chat (libtacky refuses one there),
 * not a Matrix chat and not a chat through a gateway, which the protocol
 * says nothing of, nor a MUX channel that keeps polls from us.
 */
export function pollsAllowed(store: Store, acc: string, chat: ChatEntry): boolean {
    if (isMtproto(chat) || isSecret(chat) || isPm(chat) || rowIsMegolm(chat)) return false;
    if (withheld(store, acc, chat.jid, 'send-polls')) return false;
    return !gatewayFor(store, acc, chat.jid) && !mailChats(store).carries(acc, chat.jid);
}

/**
 * "Poll", from the composer's attach menu (urn:fluux:poll:0, as Fluux
 * Messenger's poll creator has it): the question, an optional description,
 * 2 to 20 options (added and removed here, empty ones left out), the two
 * switches the protocol has -- several answers, and the counts hidden from a
 * reader until it has voted (Fluux's "hide results until voted", §7.4) --
 * and an optional end. Send is `polls send`; what is wrong is said in
 * words under the fields, and the sheet stays open on a refusal.
 */
@customElement('aim-poll-sheet')
export class AimPollSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            .options {
                display: grid;
                gap: 6px;
                margin: 0 0 8px;
                padding: 0;
                list-style: none;
            }

            .options li {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .options .emoji {
                flex: none;
                width: 28px;
                text-align: center;
            }

            .options input {
                flex: 1;
                min-width: 0;
            }

            .remove {
                flex: none;
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border: none;
                border-radius: var(--radius-control);
                background: transparent;
                color: var(--text-dim);
                cursor: pointer;
            }

            .remove:hover,
            .remove:focus-visible {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .add {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                margin: 0 0 12px;
                padding: 6px 8px;
                border: none;
                border-radius: var(--radius-control);
                background: transparent;
                color: var(--accent);
                font: inherit;
                cursor: pointer;
            }

            .add:hover,
            .add:focus-visible {
                background: var(--menu-hover);
            }

            .switches {
                margin: 0 -4px 8px;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .ends .pair {
                display: flex;
                gap: 8px;
                align-items: center;
            }

            .ends input {
                flex: 1;
                min-width: 0;
                padding: 8px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font: inherit;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The chat the poll goes to (the attach menu's). */
    @property({ type: String }) jid = '';

    @state() draft: PollDraft = { question: '', description: '', options: ['', ''], multiple: false, hide: false, deadline: '' };
    @state() private problem = '';
    @state() private busy = false;

    override render() {
        const d = this.draft;
        const n = d.options.length;
        return html`<aim-sheet data-sheet="poll-sheet" heading=${t('New poll')}>
            <form id="poll-sheet" @submit=${this.#send}>
                <label class="field">
                    <span>${t('Question')}</span>
                    <input
                        type="text"
                        class="question"
                        maxlength=${POLL_LIMITS.question}
                        placeholder=${t('Ask a question')}
                        .value=${d.question}
                        @input=${(e: Event) => this.#set({ question: (e.target as HTMLInputElement).value })}
                    />
                </label>
                <label class="field">
                    <span>${t('Description (optional)')}</span>
                    <input
                        type="text"
                        class="description"
                        maxlength=${POLL_LIMITS.description}
                        .value=${d.description}
                        @input=${(e: Event) => this.#set({ description: (e.target as HTMLInputElement).value })}
                    />
                </label>
                <span class="field"><span>${t('Options')}</span></span>
                <ul class="options">
                    ${d.options.map(
                        (o, i) => html`<li>
                            <span class="emoji" aria-hidden="true">${POLL_EMOJIS[i]}</span>
                            <input
                                type="text"
                                class="option"
                                maxlength=${POLL_LIMITS.option}
                                placeholder=${t('Option {n}', { n: i + 1 })}
                                aria-label=${t('Option {n}', { n: i + 1 })}
                                .value=${o}
                                @input=${(e: Event) => this.#setOption(i, (e.target as HTMLInputElement).value)}
                                @keydown=${(e: KeyboardEvent) => this.#onOptionKey(e, i)}
                            />
                            ${n > POLL_LIMITS.minOptions
                                ? html`<button type="button" class="remove" title=${t('Remove option')} aria-label=${t('Remove option')} @click=${() => this.#remove(i)}>
                                      ${icon('close', 16)}
                                  </button>`
                                : nothing}
                        </li>`,
                    )}
                </ul>
                ${n < POLL_LIMITS.maxOptions
                    ? html`<button type="button" class="add" @click=${() => this.#add()}>${icon('add', 16)}<span>${t('Add option')}</span></button>`
                    : nothing}
                <div class="switches">
                    ${toggleRow({ title: t('Multiple answers'), checked: d.multiple, cls: 'multiple', onChange: (on) => this.#set({ multiple: on }) })}
                    ${toggleRow({ title: t('Hide results until voted'), checked: d.hide, cls: 'hide', onChange: (on) => this.#set({ hide: on }) })}
                </div>
                <label class="field ends">
                    <span>${t('Ends (optional)')}</span>
                    <span class="pair">
                        <input
                            type="datetime-local"
                            class="deadline"
                            min=${localInput(Date.now() * 1000)}
                            .value=${d.deadline}
                            @input=${(e: Event) => this.#set({ deadline: (e.target as HTMLInputElement).value })}
                        />
                        ${d.deadline
                            ? html`<button type="button" class="remove clear-deadline" title=${t('No end')} aria-label=${t('No end')} @click=${() => this.#set({ deadline: '' })}>
                                  ${icon('close', 16)}
                              </button>`
                            : nothing}
                    </span>
                </label>
                ${this.problem ? html`<p class="error" role="alert">${this.problem}</p>` : nothing}
            </form>
            <button slot="actions" type="button" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="poll-sheet" class="btn send" ?disabled=${this.busy || !!pollProblem(d)}>${t('Send')}</button>
        </aim-sheet>`;
    }

    #set(part: Partial<PollDraft>) {
        this.draft = { ...this.draft, ...part };
        this.problem = '';
    }

    #setOption(i: number, value: string) {
        this.#set({ options: this.draft.options.map((o, j) => (j === i ? value : o)) });
    }

    #add() {
        if (this.draft.options.length >= POLL_LIMITS.maxOptions) return;
        this.#set({ options: [...this.draft.options, ''] });
        void this.updateComplete.then(() => this.#focusOption(this.draft.options.length - 1));
    }

    #remove(i: number) {
        if (this.draft.options.length <= POLL_LIMITS.minOptions) return;
        this.#set({ options: this.draft.options.filter((_, j) => j !== i) });
    }

    #focusOption(i: number) {
        this.renderRoot.querySelectorAll<HTMLInputElement>('input.option')[i]?.focus();
    }

    /** Enter in an option goes to the next one, adding one after a filled last; it never sends half a poll. */
    #onOptionKey(e: KeyboardEvent, i: number) {
        if (e.key !== 'Enter' || e.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        const last = i === this.draft.options.length - 1;
        if (!last) return this.#focusOption(i + 1);
        if (this.draft.options[i]!.trim() && this.draft.options.length < POLL_LIMITS.maxOptions) this.#add();
    }

    #send = async (e: Event) => {
        e.preventDefault();
        if (this.busy) return;
        const problem = pollProblem(this.draft);
        if (problem) {
            this.problem = problem;
            return;
        }
        this.busy = true;
        try {
            // The right may have gone while the sheet stood open.
            if (await withheldNow(this.store, this.acc, this.jid, 'send-polls')) {
                this.problem = withheldText('send-polls');
                return;
            }
            await this.store.api.wire.polls.send(pollSendArgs(this.acc, this.jid, this.draft));
            this.#close();
        } catch (err) {
            this.problem = t('Could not send the poll: {why}', { why: errorText(err) });
        } finally {
            this.busy = false;
        }
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerDialog('poll', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-poll-sheet .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-poll-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-poll-sheet': AimPollSheet;
    }
}
