import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Message, Poll } from '../../protocol/model.js';
import { t, tn } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { icon } from '../icon.js';
import { cardEvent, cardStyles } from './card-styles.js';

/**
 * A poll (urn:tacky:poll:0, libtacky's content `poll`): the question, its
 * options, and the votes folded in as libtacky keeps them -- or the
 * author's tally when a gateway sends Telegram's (`results`).
 *
 * Before we voted (and while it is open): a one-answer poll votes with a
 * tap on an option, as Telegram's does; a several-answer one ticks options
 * and votes with Vote. After, or once closed: each option's bar and share,
 * ours ticked, a quiz's right answer marked and its explanation under it.
 * "Retract vote" takes ours back (not a quiz's, which Telegram refuses);
 * the author has "Close poll". A poll a room has not confirmed yet has no
 * id to vote by, and says so. Every tap is a `card-action` for the chat view
 * (state/content.ts), which sends `polls vote` or `polls close`; the row
 * comes back as `message <Edited>`.
 */
@customElement('aim-poll-card')
export class AimPollCard extends LitElement {
    static override styles = [
        sharedStyles,
        cardStyles,
        css`
            :host {
                min-width: min(260px, 100%);
            }

            .question {
                font-weight: 600;
                overflow-wrap: anywhere;
            }

            .kind {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                margin-bottom: 6px;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 0;
                display: flex;
                flex-direction: column;
                gap: 6px;
            }

            .option {
                display: flex;
                align-items: center;
                gap: 8px;
                width: 100%;
                padding: 6px 8px;
                border-radius: var(--radius-control);
                border: var(--hairline-width, 1px) solid color-mix(in srgb, var(--accent) 35%, transparent);
                text-align: left;
            }

            button.option:hover:not(:disabled),
            button.option:focus-visible {
                background: color-mix(in srgb, var(--accent) 10%, transparent);
            }

            button.option:disabled {
                cursor: default;
                opacity: 0.6;
            }

            .mark {
                flex: none;
                display: grid;
                place-items: center;
                width: 18px;
                height: 18px;
                border: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
                border-radius: 50%;
                color: var(--text-on-accent);
            }

            .multiple .mark {
                border-radius: 4px;
            }

            .option.on .mark {
                background: var(--accent-fill);
                border-color: var(--accent-fill);
            }

            .label {
                flex: 1 1 auto;
                min-width: 0;
                overflow-wrap: anywhere;
            }

            /* The results: the share, the words, the bar under them. */
            .result {
                display: grid;
                grid-template-columns: 3.2em 1fr auto;
                align-items: center;
                column-gap: 6px;
                row-gap: 3px;
            }

            .share {
                font-weight: 700;
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
                text-align: right;
            }

            .result .label {
                display: flex;
                align-items: center;
                gap: 4px;
            }

            .result .ticks {
                display: inline-flex;
                gap: 2px;
                color: var(--accent);
            }

            .result .ticks .correct {
                color: var(--positive, var(--accent));
            }

            .bar {
                grid-column: 2 / 4;
                height: 4px;
                border-radius: 2px;
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                overflow: hidden;
            }

            .bar > span {
                display: block;
                height: 100%;
                border-radius: 2px;
                background: var(--accent);
            }

            .solution {
                display: flex;
                gap: 6px;
                align-items: flex-start;
                margin-top: 6px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            .foot {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 6px;
                margin-top: 8px;
            }

            .count {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                margin-right: auto;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;

    /** The options ticked before Vote, in a several-answer poll. */
    @state() private picked: number[] = [];

    override render() {
        const m = this.message;
        const p = m?.content?.type === 'poll' ? m.content.poll : undefined;
        if (!m || !p) return nothing;
        const mine = (p.my_choices ?? []).map(Number);
        const voted = mine.length > 0;
        const results = voted || !!p.closed;
        const ready = !!p.id;
        return html`<div class="poll ${p.multiple ? 'multiple' : ''}">
            <div class="question">${p.question}</div>
            <div class="kind">${pollKind(p)}</div>
            ${results ? this.#results(p, mine) : this.#ballot(m, p, ready)}
            ${p.solution && results ? html`<div class="solution">${icon('info', 14)}<span>${p.solution}</span></div>` : nothing}
            <div class="foot">
                <span class="count">${tn('{n} vote', '{n} votes', Number(p.total) || 0)}</span>
                ${!results && p.multiple
                    ? html`<button class="act vote" type="button" ?disabled=${!ready || !this.picked.length} @click=${() => this.#vote(m, this.picked)}>${t('Vote')}</button>`
                    : nothing}
                ${voted && !p.closed && !p.quiz
                    ? html`<button class="act retract" type="button" @click=${() => this.#vote(m, [])}>${t('Retract vote')}</button>`
                    : nothing}
                ${m.is_outgoing && !p.closed && ready
                    ? html`<button class="act close" type="button" @click=${() => cardEvent(this, m.timestamp, { action: 'close-poll' })}>${t('Close poll')}</button>`
                    : nothing}
            </div>
        </div>`;
    }

    /** The options to vote on: a tap votes for one answer; for several, a tick, then Vote. */
    #ballot(m: Message, p: Poll, ready: boolean) {
        return html`<ul class="ballot" role=${p.multiple ? 'group' : 'radiogroup'} aria-label=${p.question}>
            ${p.options.map((o, i) => {
                const on = this.picked.includes(i);
                return html`<li>
                    <button
                        class="option ${on ? 'on' : ''}"
                        type="button"
                        role=${p.multiple ? 'checkbox' : 'radio'}
                        aria-checked=${on ? 'true' : 'false'}
                        ?disabled=${!ready}
                        title=${ready ? nothing : t('Waiting for the room to take the poll')}
                        @click=${() => (p.multiple ? this.#tick(i) : this.#vote(m, [i]))}
                    >
                        <span class="mark">${on ? icon('check', 12) : nothing}</span>
                        <span class="label">${o}</span>
                    </button>
                </li>`;
            })}
        </ul>`;
    }

    #results(p: Poll, mine: number[]) {
        const counts = (p.counts ?? []).map((n) => Number(n) || 0);
        const total = Number(p.total) || counts.reduce((a, b) => a + b, 0);
        const correct = new Set((p.correct ?? []).map(Number));
        return html`<ul class="results">
            ${p.options.map((o, i) => {
                const n = counts[i] ?? 0;
                const share = total ? Math.round((n / total) * 100) : 0;
                const chosen = mine.includes(i);
                return html`<li class="result ${chosen ? 'chosen' : ''}" title=${tn('{n} vote', '{n} votes', n)}>
                    <span class="share">${share}%</span>
                    <span class="label"
                        >${o}<span class="ticks"
                            >${chosen ? html`<span class="chosen-mark" title=${t('Your vote')}>${icon('check', 14)}</span>` : nothing}${correct.has(i)
                                ? html`<span class="correct" title=${t('The right answer')}>${icon('star', 14)}</span>`
                                : nothing}</span
                        ></span
                    >
                    <span class="n dim small">${n}</span>
                    <span class="bar"><span style="width:${share}%"></span></span>
                </li>`;
            })}
        </ul>`;
    }

    #tick(i: number) {
        this.picked = this.picked.includes(i) ? this.picked.filter((x) => x !== i) : [...this.picked, i].sort((a, b) => a - b);
    }

    #vote(m: Message, choices: number[]) {
        this.picked = [];
        cardEvent(this, m.timestamp, { action: 'vote', choices });
    }
}

/** What kind of poll it is, in a line under the question. */
export function pollKind(p: Poll): string {
    if (p.closed) return t('Final results');
    const kind = p.quiz ? (p.anonymous ? t('Anonymous quiz') : t('Quiz')) : p.anonymous ? t('Anonymous poll') : t('Public poll');
    return p.multiple ? t('{kind} · several answers', { kind }) : kind;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-poll-card': AimPollCard;
    }
}
