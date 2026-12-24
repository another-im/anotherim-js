import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { deliveryOf } from '../../state/delivery.js';
import { logFiles } from '../../state/log-days.js';
import { knownNames } from '../../state/report-names.js';
import { SUGGESTED } from '../room-sheet.js';
import { listEmpty, searchField, listStyles } from '../list-row.js';
import { formStyles } from '../form-styles.js';
import { ui } from '../primitives.js';
import { sharedStyles } from '../shared-styles.js';
import { registerDialog } from './registry.js';
import { t, tn } from '../../i18n/index.js';
import '../sheet.js';

/**
 * "Anonymous report" (Settings, Logs and debug): the log of a chosen span
 * with nobody in it (state/report.ts), looked at before it goes. What is
 * listed here is what the file holds, byte for byte: each line can be found
 * by a search and taken out. Send opens the chat picker, the developers'
 * room first, and puts the file in the picked chat's tray; the user sends it
 * there, or not. Nothing is read before the sheet is opened, nothing kept
 * after it is closed.
 */

type Span = 'hour' | 'day' | 'all';
const SPAN_MS: Record<Span, number> = { hour: 3_600_000, day: 86_400_000, all: 0 };
const SPAN_WORDS: Record<Span, string> = { hour: 'last hour', day: 'last day', all: 'all kept days' };

/** Lines drawn at once; more as the end of them is scrolled to. */
export const LINES_STEP = 400;
/** A report past this goes out gzipped. */
export const GZIP_PAST = 512 * 1024;
export const REPORT_NAME = 'another-im-report.txt';

/** The file that goes out: the lines as shown, gzipped when long and the webview can. */
export async function reportFile(lines: readonly string[]): Promise<File> {
    const text = new Blob([`${lines.join('\n')}\n`]);
    if (text.size > GZIP_PAST && typeof CompressionStream !== 'undefined') {
        const packed = await new Response(text.stream().pipeThrough(new CompressionStream('gzip'))).blob();
        return new File([packed], `${REPORT_NAME}.gz`, { type: 'application/gzip' });
    }
    return new File([text], REPORT_NAME, { type: 'text/plain' });
}

@customElement('aim-log-report')
export class AimLogReport extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        listStyles,
        ui,
        css`
            :host {
                display: contents;
            }

            .note {
                margin: 0 0 10px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .segmented {
                grid-template-columns: repeat(3, 1fr);
                margin-bottom: 10px;
            }

            .lines {
                height: 52vh;
                min-height: 160px;
                margin: 10px 0 0;
                padding: 4px 0;
                overflow: auto;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .line {
                display: block;
                width: 100%;
                padding: 3px 10px;
                border: 0;
                background: none;
                color: inherit;
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                line-height: 1.4;
                text-align: start;
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                cursor: pointer;
                user-select: text;
            }

            .line[aria-pressed='true'] {
                background: color-mix(in srgb, var(--negative) 16%, transparent);
                text-decoration: line-through;
            }

            .count {
                margin: 6px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** The build's own lines for the head (Settings' version foot). */
    @property({ attribute: false }) build: readonly string[] = [];
    /** Today's log file. */
    @property({ type: String }) path = '';

    @state() private span: Span = 'hour';
    /** The report's lines; null while it is made. */
    @state() private lines: string[] | null = null;
    @state() private failed = false;
    @state() private query = '';
    @state() private marked: ReadonlySet<number> = new Set();
    @state() private shown = LINES_STEP;
    @state() private sending = false;
    #run = 0;

    override connectedCallback() {
        super.connectedCallback();
        void this.#make();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#run++;
    }

    async #make(): Promise<void> {
        const run = ++this.#run;
        const alive = () => run === this.#run;
        this.lines = null;
        this.failed = false;
        this.marked = new Set();
        this.shown = LINES_STEP;
        try {
            // Its word lists are large: read only for a report.
            const [{ anonymousLines, logStamp }, known] = await Promise.all([import('../../state/report.js'), knownNames(this.store)]);
            if (!alive()) return;
            const ms = SPAN_MS[this.span];
            const made = await anonymousLines(logFiles(this.path), known, ms ? logStamp(new Date(Date.now() - ms)) : '', undefined, alive);
            if (alive()) this.lines = [...this.#head(known.accounts.length, made.cut, made.span), ...made.lines];
        } catch {
            if (alive()) this.failed = true;
        }
    }

    /** No date and no hour in it: the times below count from the first line. */
    #head(accounts: number, cut: boolean, span: string): string[] {
        return [
            'another.im anonymous report',
            ...this.build,
            `push: ${this.#push()}`,
            `accounts: ${accounts}`,
            `log: ${SPAN_WORDS[this.span]}, ${span} from its first line to its last${cut ? '; the newest 2 MB of it, older lines are left out' : ''}`,
            `+0:00:00.000: time since the first line; sizes: two digits`,
            `…: cut from the line`,
        ];
    }

    /** How messages reach this device, without the push app's own name. */
    #push(): string {
        const a = deliveryOf(this.store).assessment;
        const via = a.google?.chosen ? 'Google' : a.platform === 'browser' ? 'Web Push' : 'UnifiedPush';
        return `${a.path === 'push' ? `on, ${via}` : a.path}${a.pushProblem ? ` (${a.pushProblem})` : ''}`;
    }

    #pick(span: Span) {
        if (span === this.span) return;
        this.span = span;
        void this.#make();
    }

    /** The lines the search finds, by their place in the report. */
    #found(): number[] {
        const q = this.query.trim().toLowerCase();
        const all = this.lines ?? [];
        const out: number[] = [];
        for (let i = 0; i < all.length; i++) if (!q || all[i]!.toLowerCase().includes(q)) out.push(i);
        return out;
    }

    #mark(i: number) {
        // Text being selected is not a tap.
        if (String((this.renderRoot as ShadowRoot & { getSelection?(): Selection | null }).getSelection?.() ?? document.getSelection() ?? '')) return;
        const next = new Set(this.marked);
        if (!next.delete(i)) next.add(i);
        this.marked = next;
    }

    #delete(which: ReadonlySet<number>) {
        this.lines = (this.lines ?? []).filter((_, i) => !which.has(i));
        this.marked = new Set();
    }

    async #send() {
        // A line struck out is not sent, its Delete pressed or not.
        if (this.marked.size) this.#delete(this.marked);
        // All of it goes, so all of it is listed: a search would show a part.
        this.query = '';
        const lines = this.lines;
        if (!lines?.length || this.sending) return;
        this.sending = true;
        try {
            const file = await reportFile(lines);
            this.store.ui.open('share-to', { files: [file], first: SUGGESTED['another.im']![0] });
        } catch {
            this.store.ui.toast(t('Could not read the log.'));
        } finally {
            this.sending = false;
        }
    }

    #onScroll = (e: Event) => {
        const el = e.currentTarget as HTMLElement;
        if (el.scrollTop + el.clientHeight * 2 > el.scrollHeight && this.shown < (this.lines?.length ?? 0)) this.shown += LINES_STEP;
    };

    #body(found: number[]) {
        if (this.failed) return listEmpty(t('Could not read the log.'), 'failed');
        if (!this.lines) return listEmpty(t('Reading…'), 'reading', true);
        if (!found.length) return listEmpty(t('Nothing matches.'));
        return html`<div class="lines" @scroll=${this.#onScroll}>
            ${found.slice(0, this.shown).map(
                (i) => html`<button type="button" class="line" aria-pressed=${this.marked.has(i) ? 'true' : 'false'} @click=${() => this.#mark(i)}>${this.lines![i]}</button>`,
            )}
        </div>`;
    }

    override render() {
        const found = this.#found();
        const spans: Array<[Span, string]> = [
            ['hour', t('Last hour')],
            ['day', t('Last day')],
            ['all', t('All days')],
        ];
        const some = this.lines?.length ?? 0;
        // The lines tapped, or all a search found.
        const gone = this.marked.size ? this.marked : this.query.trim() ? new Set(found) : this.marked;
        return html`<aim-sheet data-sheet="log-report" heading=${t('Anonymous report')}>
            <p class="note">${t('Names are cut, but the chat sees who sent it.')}</p>
            <div class="segmented" role="radiogroup" aria-label=${t('Log')}>
                ${spans.map(
                    ([id, label]) =>
                        html`<button type="button" role="radio" class="span-${id} ${id === this.span ? 'on' : ''}" aria-checked=${id === this.span ? 'true' : 'false'} @click=${() => this.#pick(id)}>${label}</button>`,
                )}
            </div>
            ${searchField({
                id: 'report-search',
                cls: 'search',
                type: 'text',
                iconSize: 18,
                value: this.query,
                placeholder: t('Search'),
                escClears: true,
                onInput: (q) => {
                    this.query = q;
                    this.shown = LINES_STEP;
                    this.marked = new Set();
                },
            })}
            ${this.#body(found)}
            ${this.lines ? html`<p class="count">${tn('{n} line', '{n} lines', found.length)}</p>` : nothing}
            ${gone.size
                ? html`<button slot="actions" type="button" class="btn btn--quiet delete" @click=${() => this.#delete(gone)}>${tn('Delete {n} line', 'Delete {n} lines', gone.size)}</button>`
                : nothing}
            <button slot="actions" type="button" class="btn send" ?disabled=${!some || this.sending} @click=${() => void this.#send()}>${t('Send…')}</button>
        </aim-sheet>`;
    }
}

registerDialog(
    'log-report',
    { surfaces: ['modal'], width: '720px' },
    (props, { store }) => html`<aim-log-report
        .store=${store}
        .path=${String(props.path ?? '')}
        .build=${Array.isArray(props.build) ? (props.build as unknown[]).map(String) : []}
    ></aim-log-report>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-log-report': AimLogReport;
    }
}
