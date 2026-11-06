import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { sharedStyles } from '../shared-styles.js';
import { registerDialog } from './registry.js';
import { t } from '../../i18n/index.js';
import '../sheet.js';

/**
 * "View XML": tacky's stored stanza for one message, one element a line, with
 * a Copy button -- `MessageXmlPage.qml`. The store is read rather than the row,
 * because a row carries only the stanza it arrived with, and an upload or a
 * send parked for OMEMO has its stanza filled in later without the row being
 * re-emitted.
 */

/**
 * Lay a one-line stanza out one element per line, two spaces a level.
 *
 * `MessageXml.cpp` does it with a stream reader; a page has none that keeps
 * prefixes and namespace declarations as they were written (DOMParser
 * resolves them, and a debug view that renames what it was handed is no use),
 * so this walks the tags as text. An element holding only text stays on one
 * line, as `QXmlStreamWriter`'s auto-formatting leaves it. Anything that is not
 * well-formed comes back as it was.
 */
export function formatXml(stanza: string): string {
    if (!stanza) return stanza;
    const tokens = stanza.match(/<!--[\s\S]*?-->|<[^>]+>|[^<]+/g);
    if (!tokens) return stanza;
    const out: string[] = [];
    let depth = 0;
    const pad = () => '  '.repeat(depth);
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i]!;
        if (t.startsWith('<!--') || t.startsWith('<?')) {
            out.push(pad() + t);
        } else if (t.startsWith('</')) {
            depth--;
            if (depth < 0) return stanza;
            out.push(pad() + t);
        } else if (t.startsWith('<')) {
            if (t.endsWith('/>')) {
                out.push(pad() + t);
                continue;
            }
            // <a>text</a> on one line.
            const text = tokens[i + 1];
            const close = tokens[i + 2];
            if (text !== undefined && !text.startsWith('<') && close?.startsWith('</')) {
                out.push(pad() + t + text + close);
                i += 2;
                continue;
            }
            out.push(pad() + t);
            depth++;
        } else if (t.trim()) {
            out.push(pad() + t.trim());
        }
    }
    return depth === 0 ? out.join('\n') : stanza;
}

@customElement('aim-message-xml')
export class AimMessageXml extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .version {
                margin: 0 0 4px;
            }

            .note {
                margin: 0 0 8px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            pre {
                margin: 0;
                padding: 10px;
                border-radius: var(--radius-control);
                background: var(--field);
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                user-select: text;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) chat = '';
    /** The message's key (`message-key.ts`). */
    @property({ type: String }) messageKey = '';
    /** The OMEMO version(s) the message is in (`omemoVersionLabel`), "" when none is known. */
    @property({ type: String }) version = '';

    /** null while the read is out. */
    @state() private xml: string | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.store.api.messageRawXml(this.acc, this.chat, this.messageKey).then(
            (xml) => (this.xml = formatXml(typeof xml === 'string' ? xml : '')),
            // The tap has to end in a viewer either way, and an empty one says
            // the only thing still true: nothing was read.
            () => (this.xml = ''),
        );
    }

    override render() {
        return html`<aim-sheet data-sheet="message-xml" heading=${t('Message XML')}>
            ${this.version ? html`<p class="version">${t('Encrypted with {version}', { version: this.version })}</p>` : nothing}
            <p class="note">${t("tacky's stored record, not the wire")}</p>
            ${this.xml === null
                ? html`<p class="dim">${t('Reading…')}</p>`
                : this.xml
                  ? html`<pre>${this.xml}</pre>`
                  : html`<p class="dim">${t('No stanza recorded for this message.')}</p>`}
            ${this.xml
                ? html`<button slot="actions" class="btn" @click=${() => void this.store.ui.copy(this.xml ?? '')}>
                      ${t('Copy')}
                  </button>`
                : nothing}
        </aim-sheet>`;
    }
}

registerDialog(
    'message-xml',
    { surfaces: ['modal'] },
    (props, { store }) => html`<aim-message-xml
        .store=${store}
        .acc=${String(props.acc ?? '')}
        .chat=${String(props.chat ?? '')}
        .messageKey=${String(props.messageKey ?? '')}
        .version=${String(props.version ?? '')}
    ></aim-message-xml>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-message-xml': AimMessageXml;
    }
}
