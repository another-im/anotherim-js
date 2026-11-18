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
 * `poll`), drawn as Fluux Messenger draws it: the question, its description,
 * and its options as bars, each with the emoji a vote reacts with, its share
 * and its count -- libtacky's tally of the reactions, or the creator's
 * (`results`). The protocol has no anonymous polls and no quizzes: a vote is
 * a reaction everyone in the chat sees.
 *
 * A tap on an option votes (`polls vote` with our whole choice): on a
 * one-answer poll it switches our vote to that option, or takes it back when
 * it is ours already; on a several-answer poll it adds or drops that option.
 * Ours are ticked. A poll whose creator asked to hide the results
 * (`hide_results`, Fluux's "hide results until voted", §7.4) shows no shares
 * or counts until we voted, our tick only; the protocol leaves that to the
 * host. The count under the options is a button that lists who chose each
 * option (the names the tally gives: nicks in a room, the contact in a 1:1
 * chat, through `names`); hovering an option says them too. The author has
 * "Close poll". A poll a room has not confirmed yet has no id to vote by, and
 * says so. A <poll-closed/> message (`closes`) is a row of its own, the
 * creator's final tally, marked when libtacky could not yet check it against
 * its poll (`verified` false). An open poll with a deadline says when it ends
 * ("Ends 18:00"), and turns to its final results at that moment by a timer of
 * its own (the user, 2026-11-02). Every tap is a `card-action` for the chat
 * view (state/content.ts), which sends `polls vote` or `polls close`; the row
 * comes back as `message <Edited>` and `polls <Updated>`.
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

            .head {
                display: flex;
                align-items: flex-start;
                gap: 6px;
            }

            .head .icon {
                flex: none;
                margin-top: 2px;
                color: var(--accent);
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
                position: relative;
                display: grid;
                grid-template-columns: auto auto 1fr auto;
                align-items: center;
                column-gap: 8px;
                width: 100%;
                padding: 6px 8px;
                border-radius: var(--radius-control);
                border: var(--hairline-width, 1px) solid color-mix(in srgb, var(--accent) 35%, transparent);
                text-align: start;
                overflow: hidden;
                color: inherit;
                font: inherit;
                background: transparent;
            }

            .option.on {
                border-color: var(--accent);
            }

            button.option {
                cursor: pointer;
            }

            button.option:hover:not(:disabled),
            button.option:focus-visible {
                background: color-mix(in srgb, var(--accent) 8%, transparent);
            }

            button.option:disabled {
                cursor: default;
            }

            button.option.waiting {
                opacity: 0.6;
            }

            /* The share as a fill behind the words, as Fluux draws it. */
            .fill {
                position: absolute;
                inset: 0 auto 0 0;
                background: color-mix(in srgb, var(--accent) 16%, transparent);
                pointer-events: none;
            }

            .option.on .fill {
                background: color-mix(in srgb, var(--accent) 26%, transparent);
            }

            .option > :not(.fill) {
                position: relative;
            }

            .mark {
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
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .nums {
                display: inline-flex;
                align-items: baseline;
                gap: 6px;
                font-variant-numeric: tabular-nums;
            }

            .share {
                font-weight: 700;
                font-size: var(--font-size-small);
            }

            .n {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .voters {
                margin: 2px 0 0 34px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            .description {
                overflow-wrap: anywhere;
                white-space: pre-line;
                margin-bottom: 4px;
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

            button.count {
                padding: 2px 0;
                border: none;
                background: transparent;
                font: inherit;
                font-size: var(--font-size-small);
                text-decoration: underline dotted;
                text-underline-offset: 3px;
                cursor: pointer;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;

    /** Outside a room, a voter's name by bare JID (the row's `reactorNames`); a voter missing here is drawn as given. */
    @property({ attribute: false }) names: Readonly<Record<string, string>> = {};

    /** Who chose each option, shown under it (the count's tap). */
    @state() private showVoters = false;

    override render() {
        const m = this.message;
        const p = m?.content?.type === 'poll' ? m.content.poll : undefined;
        if (!m || !p) return nothing;
        const mine = (p.my_choices ?? []).map(Number);
        // A close's row is the creator's final tally and nothing to vote in.
        const close = !!p.closes;
        // libtacky refuses a vote past the deadline, so the poll reads as over.
        const over = !!p.closed || close || pollPastDeadline(p);
        const hidden = resultsHidden(p);
        const ready = !!p.id;
        const multiple = !!p.allow_multiple;
        const total = Number(p.total) || 0;
        const anyVoters = !hidden && p.options.some((o) => (o.voters ?? []).length > 0);
        return html`<div class="poll ${multiple ? 'multiple' : ''}">
            <div class="head">${icon('poll', 16)}<div class="question">${p.question}</div></div>
            ${p.description ? html`<div class="description">${p.description}</div>` : nothing}
            ${over ? nothing : this.#ends(p)}
            <div class="kind">${pollKind(p)}</div>
            <ul class="options" role=${over ? 'list' : multiple ? 'group' : 'radiogroup'} aria-label=${p.question}>
                ${p.options.map((_, i) => this.#option(m, p, i, mine, { over, hidden, ready }))}
            </ul>
            ${close && p.verified === false
                ? html`<div class="unverified">${icon('info', 14)}<span>${t('Not checked against its poll')}</span></div>`
                : nothing}
            <div class="foot">
                ${hidden
                    ? html`<span class="count hidden">${t('Vote to see results')}</span>`
                    : anyVoters
                      ? html`<button class="count" type="button" aria-expanded=${this.showVoters ? 'true' : 'false'} @click=${() => (this.showVoters = !this.showVoters)}>
                            ${tn('{n} vote', '{n} votes', total)}
                        </button>`
                      : html`<span class="count">${total ? tn('{n} vote', '{n} votes', total) : t('No votes yet')}</span>`}
                ${m.is_outgoing && !over && ready
                    ? html`<button class="act close" type="button" @click=${() => cardEvent(this, keyOf(m), { action: 'close-poll' })}>${t('Close poll')}</button>`
                    : nothing}
            </div>
        </div>`;
    }

    /** One option: a button to vote with while the poll is open, its share and count behind and beside it unless hidden. */
    #option(m: Message, p: Poll, i: number, mine: number[], s: { over: boolean; hidden: boolean; ready: boolean }) {
        const o = p.options[i]!;
        const on = mine.includes(i);
        const n = Number(o.count) || 0;
        const total = Number(p.total) || 0;
        const share = total ? Math.round((n / total) * 100) : 0;
        const who = this.#voterNames(o.voters ?? []);
        const inner = html`${s.hidden ? nothing : html`<span class="fill" style="width:${share}%"></span>`}
            <span class="mark">${on ? icon('check', 12) : nothing}</span>
            ${o.emoji ? html`<span class="emoji">${o.emoji}</span>` : html`<span></span>`}
            <span class="label">${o.label}</span>
            ${s.hidden
                ? html`<span></span>`
                : html`<span class="nums"><span class="share">${share}%</span><span class="n">${n}</span></span>`}`;
        const title = s.hidden || !who ? undefined : who;
        return html`<li>
            ${s.over
                ? html`<div class="option result ${on ? 'on chosen' : ''}" title=${title ?? nothing}>${inner}</div>`
                : html`<button
                      class="option ${on ? 'on' : ''} ${s.ready ? '' : 'waiting'}"
                      type="button"
                      role=${p.allow_multiple ? 'checkbox' : 'radio'}
                      aria-checked=${on ? 'true' : 'false'}
                      ?disabled=${!s.ready}
                      title=${s.ready ? (title ?? nothing) : t('Waiting for the room to take the poll')}
                      @click=${() => this.#vote(m, nextChoices(p, mine, i))}
                  >
                      ${inner}
                  </button>`}
            ${this.showVoters && !s.hidden && who ? html`<div class="voters">${who}</div>` : nothing}
        </li>`;
    }

    /** The voters as the chat names them: a nick in a room as given, a bare JID by its contact's name. */
    #voterNames(voters: readonly string[]): string {
        return voters.map((v) => this.names[v] || v).join(', ');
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

    #vote(m: Message, choices: number[]) {
        cardEvent(this, keyOf(m), { action: 'vote', choices });
    }
}

/**
 * Our whole choice after a tap on option `i` (what `polls vote` takes): on a
 * one-answer poll that option alone, or none when it was ours; on a
 * several-answer poll ours with it added or dropped, in option order.
 */
export function nextChoices(p: Pick<Poll, 'allow_multiple'>, mine: readonly number[], i: number): number[] {
    const had = mine.includes(i);
    if (!p.allow_multiple) return had ? [] : [i];
    return had ? mine.filter((x) => x !== i) : [...mine, i].sort((a, b) => a - b);
}

/** Whether the counts stay hidden: its creator asked (`hide_results`), we have not voted, and it is still open. */
export function resultsHidden(p: Poll): boolean {
    const over = !!p.closed || !!p.closes || pollPastDeadline(p);
    return !!p.hide_results && !(p.my_choices ?? []).length && !over;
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
    if (p.closes) return t('Final results');
    if (p.closed) return t('Closed · final results');
    if (pollPastDeadline(p)) return t('Ended · final results');
    const kind = t('Public poll');
    return p.allow_multiple ? t('{kind} · several answers', { kind }) : kind;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-poll-card': AimPollCard;
    }
}
