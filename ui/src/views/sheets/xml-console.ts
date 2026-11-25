import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import { guard } from 'lit/directives/guard.js';
import { repeat } from 'lit/directives/repeat.js';
import type { Store } from '../../state/store.js';
import { XmlConsole, consoleFileName, consoleText, type ConsoleEntry, type ConsoleSource, type DirFilter } from '../../state/xml-console.js';
import { copyText } from '../../state/clipboard.js';
import { saveToDevice } from '../../state/backup.js';
import { saveCancelled } from '../../protocol/transport.js';
import { sharedStyles } from '../shared-styles.js';
import { sizeText } from '../format.js';
import { icon } from '../icon.js';
import { formatXml } from './message-xml.js';
import { windowFrame } from '../../state/window-frame.js';
import { XML_CONSOLE_META, consoleFullScreen, xmlConsoleDock } from '../../state/xml-console-dock.js';
import { registerDialog } from './registry.js';
import { keyed } from 'lit/directives/keyed.js';
import { canPopOut, popOutXmlConsole } from '../../state/xml-console-window.js';
import '../window-controls.js';
import { t, tn } from '../../i18n/index.js';
import '../sheet.js';

/**
 * "XML console" (the account menu): the account's stream as it goes, one
 * top-level element a row -- the direction, the time, the size and the
 * element laid out one tag a line, each row folding away -- with a filter,
 * Pause, Clear, Save and an auto-scroll switch, and Copy per element. The bar on top
 * counts the traffic each way since the console was opened, summed from the
 * same events (state/xml-console.ts).
 *
 * In the main window (`capture`) it draws the docked console's capture
 * (state/xml-console-dock.ts), which records whether this element is up or
 * not: taken down and drawn again, the log is all there. `docked` draws it
 * as a column beside the chat (views/attached-columns.ts), else over the whole
 * window (a phone, a window too narrow for the column, Popups).
 * Its header's minimize button hides it, recording on; Stop ends the
 * capture; Pop out, on a desktop, moves it to a window of its own
 * (state/xml-console-window.ts).
 *
 * Save (the user, 2026-10-16: "we also need a way to save data from xml
 * console to file") writes what the list shows -- the filter and the
 * direction applied, so a reader keeps the exchange they narrowed down to,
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

            /* The window's own title bar (console-window.ts): the header
               bars' height, the traffic lights' room at its start under
               macOS's overlay. */
            .titlebar {
                display: flex;
                align-items: center;
                gap: 4px;
                flex: 0 0 auto;
                min-height: var(--header-height);
                padding: 0 var(--gutter);
                padding-left: max(var(--gutter), var(--traffic-lights, 0px));
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
                user-select: none;
                -webkit-user-select: none;
            }

            .titlebar .heading {
                flex: 1 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                text-align: center;
                font-weight: 600;
            }

            aim-sheet {
                --sheet-width: 1000px;
                --sheet-height: 90%;
                --pad: 0;
            }

            aim-sheet .head-btn {
                display: inline-flex;
                align-items: center;
                gap: 4px;
            }

            .wrap {
                display: flex;
                flex-direction: column;
                height: 100%;
                min-height: 0;
            }

            .traffic {
                display: flex;
                flex-wrap: wrap;
                gap: 4px 16px;
                padding: 8px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
                font-size: var(--font-size-small);
                color: var(--text-dim);
                font-variant-numeric: tabular-nums;
            }

            .traffic strong {
                color: var(--text-primary);
                font-weight: 600;
            }

            .controls {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 8px;
                padding: 8px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .controls input[type='search'] {
                flex: 1 1 160px;
                min-width: 0;
                padding: 6px 10px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
                color: inherit;
                font: inherit;
            }

            .controls select {
                padding: 6px 30px 6px 6px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background-color: var(--field);
                color: inherit;
                font: inherit;
            }

            .controls .btn {
                display: inline-flex;
                align-items: center;
                gap: 4px;
            }

            .controls label.auto {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                font-size: var(--font-size-small);
            }

            .log {
                flex: 1 1 auto;
                min-height: 0;
                overflow: auto;
                padding: 4px 0;
            }

            /* An element off screen is neither laid out nor painted: a
               catch-up is 250 elements of 3.5-8 KB a page, and the list
               laid out every one of them, a 1000 elements under the
               auto-scroll, as each page came in -- 280-460 ms of the
               page's thread a page in WebKitGTK and a third of a core,
               160 ms and a fifth with this (make bench-catchup; the user,
               2026-10-30: "the sync takes long time and took many CPU",
               with the console open). The height an element had when last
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
    }

    override updated() {
        const c = this.#console;
        const log = this.log;
        if (c && log && c.autoScroll && !c.paused) log.scrollTop = log.scrollHeight;
        // Drop the layouts of elements that fell off the top.
        if (c && this.#formatted.size > c.cap) {
            const first = c.entries[0]?.id ?? 0;
            for (const id of this.#formatted.keys()) if (id < first) this.#formatted.delete(id);
        }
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
        return html`<header class="titlebar" data-window-drag>
            <aim-window-controls side="start"></aim-window-controls>
            <span class="heading">${this.heading}</span>
            <aim-window-controls side="end"></aim-window-controls>
        </header>`;
    }

    override render() {
        const c = this.#console;
        if (!c) return nothing;
        const k = c.counters;
        const rows = c.visible();
        const body = html`<div class="wrap">
                ${this.#titleBar()}
                <div class="traffic" role="status">
                    <span class="in-total">${t('In')} <strong>${sizeText(k.bytesIn)}</strong> · ${tn('{n} stanza', '{n} stanzas', k.stanzasIn)}</span>
                    <span class="out-total"
                        >${t('Out')} <strong>${sizeText(k.bytesOut)}</strong> · ${tn('{n} stanza', '{n} stanzas', k.stanzasOut)}</span
                    >
                    <span class="since">${t('since {time}', { time: consoleTime(k.since) })}</span>
                    <span class="acc">${c.acc}</span>
                    ${this.#copied ? html`<span class="copied" role="status">${this.#copied}</span>` : nothing}
                </div>
                <div class="controls">
                    <input
                        type="search"
                        class="filter"
                        placeholder=${t('Filter')}
                        aria-label=${t('Filter')}
                        .value=${c.filter}
                        @input=${(e: Event) => c.setFilter((e.target as HTMLInputElement).value)}
                    />
                    <select
                        class="dir-filter"
                        aria-label=${t('Direction')}
                        @change=${(e: Event) => c.setDir((e.target as HTMLSelectElement).value as DirFilter)}
                    >
                        <option value="all" ?selected=${c.dir === 'all'}>${t('Both ways')}</option>
                        <option value="in" ?selected=${c.dir === 'in'}>${t('Received')}</option>
                        <option value="out" ?selected=${c.dir === 'out'}>${t('Sent')}</option>
                    </select>
                    <button class="btn btn--quiet pause" @click=${() => c.setPaused(!c.paused)}>
                        ${icon(c.paused ? 'playArrow' : 'pause', 16)} ${c.paused ? t('Resume') : t('Pause')}
                    </button>
                    <button class="btn btn--quiet clear" @click=${() => c.clear()}>${icon('trash', 16)} ${t('Clear')}</button>
                    <button class="btn btn--quiet save" ?disabled=${!rows.length} @click=${() => void this.#save()}>${icon('download', 16)} ${t('Save…')}</button>
                    <label class="auto">
                        <input type="checkbox" class="autoscroll" .checked=${c.autoScroll} @change=${(e: Event) => c.setAutoScroll((e.target as HTMLInputElement).checked)} />
                        ${t('Auto-scroll')}
                    </label>
                </div>
                ${c.error ? html`<p class="error">${c.error}</p>` : nothing}
                <div class="log">
                    ${rows.length
                        ? // A row never changes once drawn: only the new ones are built.
                          repeat(rows, (e) => e.id, (e) => guard([e], () => this.#entry(e)))
                        : html`<p class="empty">${c.entries.length ? t('Nothing matches the filter.') : t('Waiting for traffic…')}</p>`}
                </div>
            </div>`;
        if (this.windowed) return body;
        // The capture stays when the console is put away: the button is Minimize, not Close.
        return html`<aim-sheet data-sheet="xml-console" heading=${t('XML console')} minimize ?inline=${this.docked} @close=${() => this.#hide()}>
            ${this.#headerButtons(c)} ${body}
        </aim-sheet>`;
    }

    /** Pop out (a desktop, not at phone width) and Stop, beside the minimize button. */
    #headerButtons(c: XmlConsole) {
        if (!this.store) return nothing;
        const store = this.store;
        return html`${canPopOut() && !consoleFullScreen()
                ? html`<button slot="header" class="tool pop-out" title=${t('Open in a window')} @click=${() => void popOutXmlConsole(store, c.acc)}>
                      ${icon('openInNew', 18)}<span class="sr-only">${t('Open in a window')}</span>
                  </button>`
                : nothing}
            <button slot="header" class="btn btn--quiet head-btn stop" title=${t('Stop recording and close the console')} @click=${() => void xmlConsoleDock(store).stop()}>
                ${icon('stop', 16)} ${t('Stop')}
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
registerDialog('xml-console', XML_CONSOLE_META, (_props, { store, mode }) => {
    const c = xmlConsoleDock(store).console;
    if (!c) return html``;
    return html`${keyed(c, html`<aim-xml-console ?docked=${mode === 'attached'} .store=${store} .capture=${c}></aim-xml-console>`)}`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-xml-console': AimXmlConsole;
    }
}
