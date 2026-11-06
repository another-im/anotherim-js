import { LitElement, css, html, nothing } from 'lit';
import { keyOf } from '../../protocol/message-key.js';
import { customElement, property, state } from 'lit/decorators.js';
import type { Message, Poll } from '../../protocol/model.js';
import { t, tn } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { icon } from '../icon.js';
import { cardEvent, cardStyles } from './card-styles.js';
import { asDate, clock, sinceDate } from '../format.js';

/**
 * A poll (ProcessOne's urn:fluux:poll:0 since libtacky 1.2.0, its content
 * `poll`): the question, its description, its options each with the emoji
 * a vote reacts with, and the counts as libtacky tallies the reactions --
 * or the creator's (`results`). The protocol has no anonymous polls and no
 * quizzes: a vote is a reaction everyone in the chat sees.
 *
 * Before we voted (and while it is open and its deadline has not passed):
 * a one-answer poll votes with a tap on an option, as Telegram's does; a
 * several-answer one ticks options and votes with Vote. After, or once
 * closed: each option's bar and share, ours ticked; a poll whose creator
 * asked to hide the results (`hide_results`) shows no counts before we
 * voted, which the protocol leaves to the host. "Retract vote" takes ours
 * back; the author has "Close poll". A poll a room has not confirmed yet
 * has no id to vote by, and says so. A <poll-closed/> message (`closes`) is
 * a row of its own, the creator's final tally, marked when libtacky could
 * not yet check it against its poll (`verified` false). An open poll with a
 * deadline says when it ends ("Ends 18:00"), and turns to its final results
 * at that moment by a timer of its own (the user, 2026-11-02). Every tap is a
 * `card-action` for the chat view (state/content.ts), which sends `polls
 * vote` or `polls close`; the row comes back as `message <Edited>`.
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

            .ends {
                color: var(--text-dim);
                font-size: var(--font-size-small);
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

            .emoji {
                flex: none;
            }

            .description {
                overflow-wrap: anywhere;
                white-space: pre-line;
                margin-bottom: 4px;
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

            .unverified {
                display: flex;
                gap: 6px;
                align-items: center;
                margin-top: 6px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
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
        // A close's row is the creator's final tally and nothing to vote in.
        const close = !!p.closes;
        // libtacky refuses a vote past the deadline, so the poll reads as over.
        const over = !!p.closed || close || pollPastDeadline(p);
        const results = voted || over;
        const hidden = !!p.hide_results && !voted && !over;
        const ready = !!p.id;
        const multiple = !!p.allow_multiple;
        return html`<div class="poll ${multiple ? 'multiple' : ''}">
            <div class="question">${p.question}</div>
            ${p.description ? html`<div class="description">${p.description}</div>` : nothing}
            ${over ? nothing : this.#ends(p)}
            <div class="kind">${pollKind(p)}</div>
            ${results ? this.#results(p, mine) : this.#ballot(m, p, ready)}
            ${close && p.verified === false
                ? html`<div class="unverified">${icon('info', 14)}<span>${t('Not checked against its poll')}</span></div>`
                : nothing}
            <div class="foot">
                ${hidden ? nothing : html`<span class="count">${tn('{n} vote', '{n} votes', Number(p.total) || 0)}</span>`}
                ${!results && multiple
                    ? html`<button class="act vote" type="button" ?disabled=${!ready || !this.picked.length} @click=${() => this.#vote(m, this.picked)}>${t('Vote')}</button>`
                    : nothing}
                ${voted && !over
                    ? html`<button class="act retract" type="button" @click=${() => this.#vote(m, [])}>${t('Retract vote')}</button>`
                    : nothing}
                ${m.is_outgoing && !over && ready
                    ? html`<button class="act close" type="button" @click=${() => cardEvent(this, keyOf(m), { action: 'close-poll' })}>${t('Close poll')}</button>`
                    : nothing}
            </div>
        </div>`;
    }

    /**
     * "Ends 18:00" under an open poll with a deadline, and the one timer that
     * redraws the card when it passes, so it turns to "Final results"
     * without a reload. A timer runs at most ~24 days (setTimeout's limit);
     * one further off is re-armed when it fires.
     */
    #ends(p: Poll) {
        const d = Number(p.deadline) || 0;
        if (!d) return nothing;
        this.#arm(d);
        return html`<div class="ends">${t('Ends {time}', { time: deadlineTime(d) })}</div>`;
    }

    #timer: ReturnType<typeof setTimeout> | undefined;

    #arm(deadlineUs: number) {
        if (this.#timer !== undefined || !this.isConnected) return;
        const left = Math.max(0, deadlineUs / 1000 - Date.now());
        this.#timer = setTimeout(() => {
            this.#timer = undefined;
            this.requestUpdate();
        }, Math.min(left + 50, 2 ** 31 - 1));
    }

    override connectedCallback() {
        super.connectedCallback();
        // Back in the page (a list re-attaching its rows): draw again, which
        // arms the timer anew if the deadline is still ahead.
        if (this.hasUpdated) this.requestUpdate();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this.#timer);
        this.#timer = undefined;
    }

    /** The options to vote on: a tap votes for one answer; for several, a tick, then Vote. */
    #ballot(m: Message, p: Poll, ready: boolean) {
        const multiple = !!p.allow_multiple;
        return html`<ul class="ballot" role=${multiple ? 'group' : 'radiogroup'} aria-label=${p.question}>
            ${p.options.map((o, i) => {
                const on = this.picked.includes(i);
                return html`<li>
                    <button
                        class="option ${on ? 'on' : ''}"
                        type="button"
                        role=${multiple ? 'checkbox' : 'radio'}
                        aria-checked=${on ? 'true' : 'false'}
                        ?disabled=${!ready}
                        title=${ready ? nothing : t('Waiting for the room to take the poll')}
                        @click=${() => (multiple ? this.#tick(i) : this.#vote(m, [i]))}
                    >
                        <span class="mark">${on ? icon('check', 12) : nothing}</span>
                        ${o.emoji ? html`<span class="emoji">${o.emoji}</span>` : nothing}
                        <span class="label">${o.label}</span>
                    </button>
                </li>`;
            })}
        </ul>`;
    }

    #results(p: Poll, mine: number[]) {
        const counts = p.options.map((o) => Number(o.count) || 0);
        const total = Number(p.total) || counts.reduce((a, b) => a + b, 0);
        return html`<ul class="results">
            ${p.options.map((o, i) => {
                const n = counts[i] ?? 0;
                const share = total ? Math.round((n / total) * 100) : 0;
                const chosen = mine.includes(i);
                return html`<li class="result ${chosen ? 'chosen' : ''}" title=${tn('{n} vote', '{n} votes', n)}>
                    <span class="share">${share}%</span>
                    <span class="label"
                        >${o.emoji ? html`<span class="emoji">${o.emoji}</span>` : nothing}${o.label}<span class="ticks"
                            >${chosen ? html`<span class="chosen-mark" title=${t('Your vote')}>${icon('check', 14)}</span>` : nothing}</span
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
        cardEvent(this, keyOf(m), { action: 'vote', choices });
    }
}

/** Whether the poll's deadline (microseconds) has passed. */
export function pollPastDeadline(p: Poll, nowUs = Date.now() * 1000): boolean {
    const d = Number(p.deadline) || 0;
    return d > 0 && d <= nowUs;
}

/**
 * When a poll's deadline (microseconds) falls, as the app says a moment:
 * the time alone today ("18:00"), else the short date with it ("3 Nov,
 * 18:00"), in the viewer's locale and its clock. `now` (ms) is for the tests.
 */
export function deadlineTime(deadlineUs: number, now = Date.now()): string {
    const d = asDate(deadlineUs);
    return d.toDateString() === new Date(now).toDateString() ? clock(deadlineUs) : sinceDate(d.getTime());
}

/**
 * What kind of poll it is, in a line under the question. Every urn:fluux:poll:0
 * poll is public: its votes are reactions the chat sees.
 */
export function pollKind(p: Poll): string {
    if (p.closed || p.closes || pollPastDeadline(p)) return t('Final results');
    const kind = t('Public poll');
    return p.allow_multiple ? t('{kind} · several answers', { kind }) : kind;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-poll-card': AimPollCard;
    }
}
