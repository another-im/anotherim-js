import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import { guard } from 'lit/directives/guard.js';
import { repeat } from 'lit/directives/repeat.js';
import type { Store } from '../../state/store.js';
import { errorText } from '../../state/observable.js';
import { XmlConsole, consoleFileName, consoleText, type ConsoleEntry, type ConsoleSource } from '../../state/xml-console.js';
import { copyText } from '../../state/clipboard.js';
import { saveToDevice } from '../../state/backup.js';
import { saveCancelled } from '../../protocol/transport.js';
import { sharedStyles } from '../shared-styles.js';
import { sizeText } from '../format.js';
import { icon } from '../icon.js';
import { latestArrow, latestArrowStyles } from '../feed-follow.js';
import { formatXml } from './message-xml.js';
import { windowFrame } from '../../state/window-frame.js';
import { titleBarStyles, windowTitleBar } from '../window-controls.js';
import { XML_CONSOLE_META, consoleFullScreen, xmlConsoleDock } from '../../state/xml-console-dock.js';
import { behindGate } from '../settings-lock.js';
import { registerDialog } from './registry.js';
import { keyed } from 'lit/directives/keyed.js';
import { canPopOut, popOutXmlConsole } from '../../state/xml-console-window.js';
import '../window-controls.js';
import { t, tn } from '../../i18n/index.js';
import '../sheet.js';

/**
 * "XML console" (the account menu): the account's stream as it goes, one
 * top-level element a row -- the direction, the time, the size and the
 * element laid out one tag a line, each row folding away -- with a filter
 * with the Received / Sent / Error toggles at its end, one row of Pause,
 * Clear, Save and Send raw XML, and Copy per element. At the foot of the
 * list it follows what comes in; scrolled up, it stays put and the chat's
 * arrow to the newest row shows, which (or scrolling back down) follows
 * again. The header names the account under the title and counts the
 * elements each way since the console was opened (← received, → sent; the
 * bytes in the tooltip), summed from the same events (state/xml-console.ts).
 *
 * In the main window (`capture`) it draws the docked console's capture
 * (state/xml-console-dock.ts), which records whether this element is up or
 * not: taken down and drawn again, the log is all there. `docked` draws it
 * as a column beside the chat (views/attached-columns.ts), else over the whole
 * window (a phone, a window too narrow for the column, Popups).
 * Its header has Stop, Pop out, Minimize and Close: Minimize hides it, recording
 * on; Close, and Stop, end the capture; Pop out, on a desktop, moves it to a window of its own
 * (state/xml-console-window.ts).
 *
 * Save writes what the list shows -- the filter and the
 * toggles applied, so a reader keeps the exchange they narrowed down to,
 * or everything with neither set -- as a text file (`consoleText`): through
 * the store where the console has one (the desktop's save dialog, the Android
 * app's Downloads, a browser's download), through the window's source where
 * the console is a window of its own (the shell's `file_save`, granted to
 * the console windows alone besides their attach), and as the page's own
 * download in a browser popup, which has neither.
 *
 * The same element is the whole page of the console's own window
 * (`windowed`, `console-window.ts`): no sheet around it, and its traffic
 * from the `source` that window was given rather than from a store, which
 * that page has none of; there the element makes its own capture, on while
 * it is up. Where that window has no system title bar (state/window-frame.ts: Linux,
 * and macOS's overlay) the element draws one on top, as the main window's
 * header bars are: the window's title, the window buttons, and its empty
 * space to drag by and double-click, so the bar follows the app's theme.
 */

/** Narrower than this, the filter's toggles give it their words' room. */
const FILTER_MIN = 120;

/** Within this many pixels of its end, the list is at its foot. */
const AT_FOOT = 10;

/** HH:MM:SS.mmm, local. */
export function consoleTime(ms: number): string {
    const d = new Date(ms);
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

@customElement('aim-xml-console')
export class AimXmlConsole extends LitElement {
    static override styles = [
        sharedStyles,
        titleBarStyles,
        latestArrowStyles,
        css`
            :host {
                display: contents;
            }

            :host([windowed]) {
                display: block;
                height: 100%;
                background: var(--surface);
                color: var(--text-primary);
            }

            .copied {
                color: var(--positive);
            }

            /* Under macOS's overlay the traffic lights' room at its start. */
            .titlebar {
                padding-left: max(var(--gutter), var(--traffic-lights, 0px));
            }

            aim-sheet {
                --sheet-width: 1000px;
                --sheet-height: 90%;
                --pad: 0;
            }

            .wrap {
                display: flex;
                flex-direction: column;
                height: 100%;
                min-height: 0;
            }

            /* The account and the counts each way, under the title: the
               sheet's subheading, or on top in a window of its own. */
            .info {
                padding: 6px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .controls {
                display: flex;
                flex-direction: column;
                gap: 6px;
                padding: 8px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .controls .row {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 6px 8px;
                min-width: 0;
            }

            /* The filter, the Received / Sent / Error toggles at its end:
               one field, the toggles small chips inside it. Where their
               words would leave the filter too little room (#fit), the
               chips keep their arrows alone. */
            .filter-row {
                display: flex;
                align-items: center;
                gap: 4px;
                min-width: 0;
                padding: 3px 4px 3px 0;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
            }

            .filter-row:focus-within {
                border-color: var(--accent);
            }

            .controls input[type='search'] {
                flex: 1 1 auto;
                width: 0;
                min-width: 0;
                box-sizing: border-box;
                padding: 3px 10px;
                border: 0;
                outline: none;
                background: transparent;
                color: inherit;
                font: inherit;
            }

            .controls .btn {
                display: inline-flex;
                align-items: center;
                gap: 4px;
            }

            /* Pause, Clear, Save and Send raw XML: one row of four, tighter
               than a dialog's buttons, each with its glyph always. Where
               the four words do not fit the width (#fit) the glyphs stand
               alone, the words in the tooltips. */
            .controls .actions-row {
                gap: 6px 2px;
            }

            .actions-row .btn {
                flex: none;
                padding: 6px 8px;
                white-space: nowrap;
            }

            .actions-row[data-fit='icons'] .btn .label,
            .filter-row[data-fit='icons'] .kinds .label {
                display: none;
            }

            .controls .said {
                margin-left: auto;
                font-size: var(--font-size-small);
            }

            .kinds {
                flex: none;
                display: inline-flex;
                gap: 2px;
            }

            .kinds button {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 2px 8px;
                border: 0;
                border-radius: var(--radius-control);
                background: transparent;
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
            }

            .kinds button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .kinds button[aria-pressed='true'] {
                background: color-mix(in srgb, var(--accent) 16%, transparent);
                color: var(--text-primary);
            }

            .kinds .arrow {
                font-weight: 700;
            }

            .kinds .in .arrow {
                color: var(--positive);
            }

            .kinds .out .arrow {
                color: var(--accent);
            }

            .kinds .err svg,
            .tool.stop svg {
                color: var(--negative);
            }

            /* The element being written, as the last row of the list: the
               row's arrow and words, then the text where the XML would be. */
            .draft {
                border-bottom: var(--hairline-width) solid var(--hairline);
                padding-bottom: 6px;
            }

            .draft .head {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 4px var(--gutter);
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .draft .head .dir {
                font-weight: 700;
                width: 1.2em;
                text-align: center;
                color: var(--accent);
            }

            .draft .head .btn {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 4px 12px;
                font-size: var(--font-size-small);
            }

            .draft .head .what {
                flex: 1 1 auto;
                min-width: 0;
            }

            .draft textarea {
                display: block;
                box-sizing: border-box;
                width: calc(100% - 2 * var(--gutter));
                min-height: 96px;
                margin: 0 var(--gutter);
                padding: 8px 10px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
                color: var(--text-primary);
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                resize: vertical;
            }

            .draft textarea:focus {
                outline: none;
                border-color: var(--accent);
            }

            .draft .why {
                margin: 6px var(--gutter) 0;
                color: var(--negative);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            /* The list, and the arrow to its foot over it (feed-follow.ts). */
            .log-box {
                position: relative;
                flex: 1 1 auto;
                min-height: 0;
                display: flex;
                flex-direction: column;
            }

            .log {
                flex: 1 1 auto;
                min-height: 0;
                overflow: auto;
                padding: 4px 0;
            }

            /* An element off screen is neither laid out nor painted: a
               catch-up is 250 elements of 3.5-8 KB a page, and the list
               laid out every one of them, a 1000 elements kept at the
               foot, as each page came in -- 280-460 ms of the
               page's thread a page in WebKitGTK and a third of a core,
               160 ms and a fifth with this (make bench-catchup). The height an element had when last
               drawn stands in for it, a guess until then. */
            .entry {
                border-bottom: var(--hairline-width) solid var(--hairline);
                content-visibility: auto;
                contain-intrinsic-size: auto 320px;
            }

            .entry summary {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 4px var(--gutter);
                cursor: pointer;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                font-variant-numeric: tabular-nums;
                list-style: none;
            }

            .entry summary::-webkit-details-marker {
                display: none;
            }

            .entry .dir {
                font-weight: 700;
                width: 1.2em;
                text-align: center;
            }

            .entry.in .dir {
                color: var(--positive);
            }

            .entry.out .dir {
                color: var(--accent);
            }

            .entry .tag {
                flex: 1 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-family: var(--font-mono, monospace);
                color: var(--text-primary);
            }

            .entry .tool {
                width: 28px;
                height: 28px;
            }

            /* The XML is for reading and copying: selectable on every pointer. */
            pre {
                margin: 0 var(--gutter) 6px;
                padding: 8px 10px;
                border-radius: var(--radius-control);
                background: var(--field);
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                user-select: text;
                -webkit-user-select: text;
                -webkit-touch-callout: default;
                cursor: text;
            }

            .empty,
            .error {
                padding: 16px var(--gutter);
                color: var(--text-dim);
            }

            .error {
                color: var(--negative);
            }
        `,
    ];

    /** The main window's store: Copy goes to its clipboard, Save through it. */
    @property({ attribute: false }) store?: Store;
    /** The main window's capture, which outlives this element (state/xml-console-dock.ts). */
    @property({ attribute: false }) capture?: XmlConsole;
    /** A column beside the chat rather than over the window. */
    @property({ type: Boolean, reflect: true }) docked = false;
    /** The console window's traffic, which has no store (`console-window.ts`). */
    @property({ attribute: false }) source?: ConsoleSource;
    /** Drawn as a window's whole page rather than as a sheet. */
    @property({ type: Boolean, reflect: true }) windowed = false;
    @property({ type: String }) acc = '';
    /** The window's title, in the window's own title bar (`windowed`). */
    @property({ type: String }) heading = '';

    /** "Copied", "Saved" or why not, in the traffic bar, in a window with no toast to say it. */
    #copied = '';
    #copiedTimer: ReturnType<typeof setTimeout> | undefined;

    @query('.log') private log?: HTMLElement;

    /** The element being written (Send raw XML), null while none is. */
    #draft: string | null = null;
    /** Why the last send was refused, under the text. */
    #draftError = '';
    #sending = false;
    /** The draft row was just opened: bring it into view and give it the keys. */
    #draftOpened = false;
    /** How much of the four buttons fits the width: glyph and word, or the glyph alone. */
    #fitActions: 'full' | 'icons' = 'full';
    /** Whether the toggles in the filter keep their words. */
    #fitKinds: 'full' | 'icons' = 'full';
    /** What the fit was last measured for: the width, and the words that change (Pause / Resume, Send raw XML or not). */
    #fitFor = '';
    #resize: ResizeObserver | undefined;
    /** The list is at its foot and kept there as elements come in; scrolled up, it is not. */
    #following = true;
    /** The list's scrollTop at its last scroll event: up from it is the reader's own scroll. */
    #lastTop = 0;

    #console: XmlConsole | null = null;
    /** The capture is this element's own (the console's window): on while it is up. */
    #own = false;
    #off: (() => void) | null = null;
    #frameOff: (() => void) | undefined;
    /** The laid-out XML, by entry id: formatting once per element, not per render. */
    #formatted = new Map<number, string>();

    /** The console behind the element, for tests. */
    get live(): XmlConsole | null {
        return this.#console;
    }

    override connectedCallback() {
        super.connectedCallback();
        if (this.windowed) this.#frameOff = windowFrame()?.subscribe(() => this.requestUpdate());
        let c = this.capture ?? null;
        if (!c) {
            const source = this.source ?? this.store?.api;
            if (!source) return;
            c = new XmlConsole(source, this.acc);
            this.#own = true;
        }
        this.#console = c;
        this.#off = c.subscribe(() => this.requestUpdate());
        if (this.#own) void c.open();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#resize?.disconnect();
        this.#resize = undefined;
        this.#fitFor = '';
        this.#frameOff?.();
        this.#frameOff = undefined;
        this.#off?.();
        this.#off = null;
        if (this.#own) void this.#console?.close();
        this.#own = false;
        this.#console = null;
        this.#formatted.clear();
        clearTimeout(this.#copiedTimer);
    }

    /** The bar's word for a moment: Copied, Saved, or why not. */
    #say(word: string): void {
        this.#copied = word;
        this.requestUpdate();
        clearTimeout(this.#copiedTimer);
        this.#copiedTimer = setTimeout(() => {
            this.#copied = '';
            this.requestUpdate();
        }, 2200);
    }

    /** Save what the list shows as a text file; see the class comment for where it goes. */
    async #save(): Promise<void> {
        const c = this.#console;
        if (!c) return;
        const rows = c.visible();
        if (!rows.length) return;
        const name = consoleFileName(c.acc);
        const bytes = new TextEncoder().encode(consoleText(rows));
        try {
            let where: string;
            if (this.store) {
                where = await this.store.saveBytes(name, bytes, 'text/plain');
                if (where) this.store.ui.toast(t('Saved to {path}.', { path: where }), 5000);
                return;
            }
            where = this.source?.save ? await this.source.save(name, bytes) : saveToDevice(name, bytes);
            this.#say(where ? t('Saved to {path}.', { path: where }) : t('Saved'));
        } catch (err) {
            // The reader closed the dialog: nothing to say.
            if (saveCancelled(err)) return;
            if (this.store) this.store.ui.toast(t('Could not save the file.'), 5000);
            else this.#say(t('Could not save the file.'));
        }
    }

    async #copy(text: string): Promise<void> {
        if (this.store) {
            await this.store.ui.copy(text);
            return;
        }
        this.#say((await copyText(text)) ? t('Copied') : t('Could not copy'));
    }

    /** Opened from the account menu, the console takes the focus: its filter, so keys land here and not in the menu left behind. */
    override firstUpdated() {
        this.renderRoot.querySelector<HTMLInputElement>('.filter')?.focus({ preventScroll: true });
        const controls = this.renderRoot.querySelector('.controls');
        if (controls && typeof ResizeObserver === 'function') {
            this.#resize = new ResizeObserver(() => this.#fit());
            this.#resize.observe(controls);
        }
        // The words' widths change once the app's font is in.
        void document.fonts?.ready.then(() => {
            this.#fitFor = '';
            this.#fit();
        });
    }

    /**
     * The four buttons on one line and the filter wide enough to type in,
     * at any width and in any language: glyphs always, the words where
     * they fit, else in the tooltips (the styles' data-fit). Layout widths, not boxes: a
     * sheet still scaling in would read narrower. Measured when the width
     * or the words change, not per element that comes in.
     */
    #fit(): void {
        const actions = this.renderRoot.querySelector<HTMLElement>('.actions-row');
        const kinds = this.renderRoot.querySelector<HTMLElement>('.filter-row');
        const c = this.#console;
        // Not laid out (put away, or a page with no layout): nothing to measure.
        if (!actions || !kinds || !c || !actions.clientWidth) return;
        const key = `${actions.clientWidth}|${c.paused}|${c.canSend}`;
        if (key === this.#fitFor) return;
        this.#fitFor = key;
        const buttons = [...actions.querySelectorAll<HTMLElement>(':scope > button')];
        const gap = parseFloat(getComputedStyle(actions).columnGap) || 0;
        const fits = () => buttons.reduce((w, b) => w + b.offsetWidth, 0) + gap * (buttons.length - 1) <= actions.clientWidth + 0.5;
        // The glyph always shows; the word only where all four words fit.
        actions.dataset.fit = 'full';
        const fit = fits() ? 'full' : 'icons';
        actions.dataset.fit = fit;
        kinds.dataset.fit = 'full';
        const filter = kinds.querySelector<HTMLElement>('.filter');
        const kindsFit = !filter || filter.offsetWidth >= FILTER_MIN ? 'full' : 'icons';
        kinds.dataset.fit = kindsFit;
        if (fit !== this.#fitActions || kindsFit !== this.#fitKinds) {
            this.#fitActions = fit;
            this.#fitKinds = kindsFit;
            this.requestUpdate();
        }
    }

    override updated() {
        const c = this.#console;
        // Pause became Resume, or Send raw XML came or went: the words to fit changed.
        if (c && this.#fitFor && !this.#fitFor.endsWith(`|${c.paused}|${c.canSend}`)) this.#fit();
        const log = this.log;
        if (c && log && ((this.#following && !c.paused) || this.#draftOpened)) {
            log.scrollTop = log.scrollHeight;
            this.#lastTop = log.scrollTop;
        }
        if (this.#draftOpened) {
            this.#draftOpened = false;
            this.renderRoot.querySelector<HTMLTextAreaElement>('.draft textarea')?.focus({ preventScroll: true });
        }
        // Drop the layouts of elements that fell off the top.
        if (c && this.#formatted.size > c.cap) {
            const first = c.entries[0]?.id ?? 0;
            for (const id of this.#formatted.keys()) if (id < first) this.#formatted.delete(id);
        }
    }

    /**
     * The list scrolled: at its foot it follows again; moved up, by the
     * reader, it stops following. Grown or redrawn without moving up, it
     * keeps what it was doing.
     */
    #scrolled(): void {
        const log = this.log;
        if (!log) return;
        const top = log.scrollTop;
        const following = log.scrollHeight - top - log.clientHeight <= AT_FOOT ? true : top < this.#lastTop ? false : this.#following;
        this.#lastTop = top;
        if (following !== this.#following) {
            this.#following = following;
            this.requestUpdate();
        }
    }

    /** The arrow pressed: to the newest row, following again. */
    #toBottom(): void {
        this.#following = true;
        const log = this.log;
        if (log) {
            log.scrollTop = log.scrollHeight;
            this.#lastTop = log.scrollTop;
        }
        this.requestUpdate();
    }

    /** Measure the fit again, as a resize does; for tests. */
    refit(): void {
        this.#fitFor = '';
        this.#fit();
    }

    /** Whether the list follows what comes in, for tests. */
    get following(): boolean {
        return this.#following;
    }

    /** Send raw XML: a row to write an element in at the foot of the list, or that row put away. */
    #toggleDraft(): void {
        if (this.#draft === null) {
            this.#draft = '';
            this.#draftOpened = true;
        } else this.#draft = null;
        this.#draftError = '';
        this.requestUpdate();
    }

    /** The draft sent: the row goes, and the element shows in the list as sent; refused, the reason stays under the text. */
    async #sendDraft(): Promise<void> {
        const c = this.#console;
        if (!c || this.#draft === null || this.#sending) return;
        this.#sending = true;
        this.#draftError = '';
        this.requestUpdate();
        try {
            await c.send(this.#draft);
            this.#draft = null;
        } catch (err) {
            this.#draftError = errorText(err);
        } finally {
            this.#sending = false;
            this.requestUpdate();
        }
    }

    #draftKey(e: KeyboardEvent): void {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void this.#sendDraft();
        } else if (e.key === 'Escape') {
            // Esc puts the draft away, not the console.
            e.preventDefault();
            e.stopPropagation();
            this.#toggleDraft();
        }
    }

    #draftRow() {
        if (this.#draft === null) return nothing;
        return html`<div class="draft">
            <div class="head">
                <span class="dir" aria-hidden="true">→</span>
                <span class="what">${t('Send raw XML')}</span>
                <button class="btn btn--quiet cancel" @click=${() => this.#toggleDraft()}>${t('Cancel')}</button>
                <button class="btn send" ?disabled=${this.#sending} @click=${() => void this.#sendDraft()}>
                    ${icon('send', 16)} ${t('Send')}
                </button>
            </div>
            <textarea
                aria-label=${t('Send raw XML')}
                spellcheck="false"
                placeholder="<iq type='get' to='${this.#console?.acc.split('@')[1] ?? ''}' id='ping1'><ping xmlns='urn:xmpp:ping'/></iq>"
                .value=${this.#draft}
                @input=${(e: Event) => (this.#draft = (e.target as HTMLTextAreaElement).value)}
                @keydown=${(e: KeyboardEvent) => this.#draftKey(e)}
            ></textarea>
            ${this.#draftError ? html`<p class="why" role="alert">${this.#draftError}</p>` : nothing}
        </div>`;
    }

    #pretty(e: ConsoleEntry): string {
        let s = this.#formatted.get(e.id);
        if (s === undefined) {
            s = formatXml(e.xml);
            this.#formatted.set(e.id, s);
        }
        return s;
    }

    #entry(e: ConsoleEntry) {
        const head = /^<\s*([^\s>/]+)/.exec(e.xml)?.[0]?.slice(1) ?? '';
        const dirLabel = e.dir === 'in' ? t('Received') : t('Sent');
        return html`<details class="entry ${e.dir}" open>
            <summary>
                <span class="dir" title=${dirLabel} aria-label=${dirLabel}>${e.dir === 'in' ? '←' : '→'}</span>
                <span class="time">${consoleTime(e.ts)}</span>
                <span class="size">${sizeText(e.bytes)}</span>
                <span class="tag">&lt;${head}&gt;</span>
                <button
                    class="tool copy-one"
                    title=${t('Copy')}
                    @click=${(ev: Event) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        void this.#copy(e.xml);
                    }}
                >
                    ${icon('contentCopy', 16)}<span class="sr-only">${t('Copy')}</span>
                </button>
            </summary>
            <pre>${this.#pretty(e)}</pre>
        </details>`;
    }

    /** The window's title bar, where the page draws it (see the class comment). */
    #titleBar() {
        if (!this.windowed || !windowFrame()?.titleBar) return nothing;
        return windowTitleBar(this.heading);
    }

    override render() {
        const c = this.#console;
        if (!c) return nothing;
        const rows = c.visible();
        const pause = c.paused ? t('Resume') : t('Pause');
        const body = html`<div class="wrap">
                ${this.#titleBar()}
                ${this.windowed ? html`<div class="info" role="status">${this.#subheading(c)}</div>` : nothing}
                <div class="controls">
                    <div class="filter-row" data-fit=${this.#fitKinds}>
                        <input
                            type="search"
                            class="filter"
                            placeholder=${t('Filter')}
                            aria-label=${t('Filter')}
                            .value=${c.filter}
                            @input=${(e: Event) => c.setFilter((e.target as HTMLInputElement).value)}
                        />
                        <div class="kinds" role="group" aria-label=${t('Direction')}>
                            <button class="in" title=${t('Received')} aria-pressed=${c.showIn ? 'true' : 'false'} @click=${() => c.setShown('in', !c.showIn)}>
                                <span class="arrow" aria-hidden="true">←</span><span class="label">${t('Received')}</span>
                            </button>
                            <button class="out" title=${t('Sent')} aria-pressed=${c.showOut ? 'true' : 'false'} @click=${() => c.setShown('out', !c.showOut)}>
                                <span class="arrow" aria-hidden="true">→</span><span class="label">${t('Sent')}</span>
                            </button>
                            <button class="err" title=${t('Error')} aria-pressed=${c.errorsOnly ? 'true' : 'false'} @click=${() => c.setErrorsOnly(!c.errorsOnly)}>
                                ${icon('triangleAlert', 14)}<span class="label">${t('Error')}</span>
                            </button>
                        </div>
                    </div>
                    <div class="row actions-row" data-fit=${this.#fitActions}>
                        <button class="btn btn--quiet pause" title=${pause} aria-label=${pause} @click=${() => c.setPaused(!c.paused)}>
                            ${icon(c.paused ? 'playArrow' : 'pause', 16)}<span class="label">${pause}</span>
                        </button>
                        <button class="btn btn--quiet clear" title=${t('Clear')} aria-label=${t('Clear')} @click=${() => c.clear()}>
                            ${icon('trash', 16)}<span class="label">${t('Clear')}</span>
                        </button>
                        <button class="btn btn--quiet save" title=${t('Save…')} aria-label=${t('Save…')} ?disabled=${!rows.length} @click=${() => void this.#save()}>
                            ${icon('download', 16)}<span class="label">${t('Save…')}</span>
                        </button>
                        ${c.canSend
                            ? html`<button
                                  class="btn btn--quiet compose"
                                  title=${t('Send raw XML')}
                                  aria-label=${t('Send raw XML')}
                                  aria-expanded=${this.#draft !== null ? 'true' : 'false'}
                                  @click=${() => this.#toggleDraft()}
                              >
                                  ${icon('code', 16)}<span class="label">${t('Send raw XML')}</span>
                              </button>`
                            : nothing}
                        ${this.#copied ? html`<span class="said copied" role="status">${this.#copied}</span>` : nothing}
                    </div>
                </div>
                ${c.error ? html`<p class="error">${c.error}</p>` : nothing}
                <div class="log-box">
                    <div class="log" @scroll=${() => this.#scrolled()}>
                        ${rows.length
                            ? // A row never changes once drawn: only the new ones are built.
                              repeat(rows, (e) => e.id, (e) => guard([e], () => this.#entry(e)))
                            : this.#draft === null
                              ? html`<p class="empty">${c.entries.length ? (c.dir === 'none' ? t('Sent and Received are both off.') : t('Nothing matches the filter.')) : t('Waiting for traffic…')}</p>`
                              : nothing}
                        ${this.#draftRow()}
                    </div>
                    ${this.#following || !rows.length ? nothing : latestArrow({ n: 0, muted: false, onClick: () => this.#toBottom() })}
                </div>
            </div>`;
        if (this.windowed) return body;
        // The capture stays when the console is put away: the button is Minimize, not Close.
        return html`<aim-sheet data-sheet="xml-console" heading=${t('XML console')} .subheading=${this.#subheading(c)} minimize ?inline=${this.docked} @close=${() => this.#hide()}>
            ${this.#headerButtons(c)} ${body}
        </aim-sheet>`;
    }

    /**
     * The header's line under the title: the account, then the elements
     * received (←) and sent (→) since the console was opened; their bytes
     * and the start in the tooltip.
     */
    #subheading(c: XmlConsole) {
        const k = c.counters;
        const tip = [
            `${t('Received')}: ${tn('{n} stanza', '{n} stanzas', k.stanzasIn)}, ${sizeText(k.bytesIn)}`,
            `${t('Sent')}: ${tn('{n} stanza', '{n} stanzas', k.stanzasOut)}, ${sizeText(k.bytesOut)}`,
            t('since {time}', { time: consoleTime(k.since) }),
        ].join('\n');
        return html`<span class="traffic" title=${tip}
            ><span class="acc">${c.acc}</span> · <span class="rx" aria-label=${t('Received')}>← ${k.stanzasIn}</span>
            <span class="tx" aria-label=${t('Sent')}>→ ${k.stanzasOut}</span></span
        >`;
    }

    /**
     * The header's tools: Stop, which ends the capture, and Pop out (a
     * desktop, not at phone width) before Minimize, which hides the console
     * recording on, and Close after it, which ends the capture as Stop does.
     */
    #headerButtons(c: XmlConsole) {
        if (!this.store) return nothing;
        const store = this.store;
        return html`<button slot="header" class="tool stop" title=${t('Stop recording and close the console')} @click=${() => void xmlConsoleDock(store).stop()}>
                ${icon('stop', 18)}<span class="sr-only">${t('Stop')}</span>
            </button>
            ${canPopOut() && !consoleFullScreen()
                ? html`<button slot="header" class="tool pop-out" title=${t('Open in a window')} @click=${() => void popOutXmlConsole(store, c.acc)}>
                      ${icon('openInNew', 18)}<span class="sr-only">${t('Open in a window')}</span>
                  </button>`
                : nothing}
            <button slot="header-end" class="tool close" title=${t('Stop recording and close the console')} @click=${() => void xmlConsoleDock(store).stop()}>
                ${icon('close', 18)}<span class="sr-only">${t('Close')}</span>
            </button>`;
    }

    #hide(): void {
        if (this.store) xmlConsoleDock(this.store).hide();
    }
}

/*
 * The kind (state/dialogs.ts): the main window's capture, as the column at
 * the edge (`attached`: `docked`) or over the whole window (`modal`). Keyed
 * by the capture, so a console of another account is a new element and the
 * same one keeps its scroll and its folds. Nothing is drawn without a
 * capture: the dock's `open` makes one. Its own window is Pop out's
 * (state/xml-console-window.ts), never this renderer's.
 */
registerDialog('xml-console', XML_CONSOLE_META, behindGate((_props, { store, mode }) => {
    const c = xmlConsoleDock(store).console;
    if (!c) return html``;
    return html`${keyed(c, html`<aim-xml-console ?docked=${mode === 'attached'} .store=${store} .capture=${c}></aim-xml-console>`)}`;
}, () => t('XML console')));

declare global {
    interface HTMLElementTagNameMap {
        'aim-xml-console': AimXmlConsole;
    }
}
