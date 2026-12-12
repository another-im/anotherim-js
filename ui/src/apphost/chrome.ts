import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { FRAME_SANDBOX, frameInstance } from '../protocol/webxdc.js';
import {
    base64ToBytes,
    bytesToBase64,
    readFrameMessage,
    readToChrome,
    type ChromeLabels,
    type ToMain,
} from './protocol.js';

/**
 * The app host's chrome (docs/webxdc.md): our header -- the app's icon and
 * name, who sent it, a menu with its source code and Close -- over ONE
 * iframe holding the untrusted app.
 *
 * The same element runs in the desktop shell's app window and the Android
 * shell's app activity (ui/apphost.html, `apphost/main.ts`), and inside a
 * dialog of the page in a browser tab (`state/apphost-link.ts`'s direct
 * link). It talks to the main page, which owns libtacky, only through
 * `link.post` (JSON strings) and `receive`; to the frame only by
 * postMessage, and it hears the frame's window alone. It must never import
 * the app's store: in a window of its own it is all there is.
 */
export interface ChromeLink {
    post(message: string): void;
}

@customElement('aim-apphost-chrome')
export class AimApphostChrome extends LitElement {
    static override styles = css`
        :host {
            display: flex;
            flex-direction: column;
            width: 100%;
            height: 100%;
            min-height: 0;
            background: var(--bg, #1e1f22);
            color: var(--fg, #e6e6e6);
            font: 14px/1.35 var(--font, system-ui, sans-serif);
        }
        header {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 6px 8px 6px 12px;
            min-height: 44px;
            box-sizing: border-box;
            border-bottom: 1px solid var(--line, rgba(127, 127, 127, 0.25));
            position: relative;
        }
        .icon {
            width: 28px;
            height: 28px;
            border-radius: 7px;
            object-fit: cover;
            flex: none;
            background: var(--line, rgba(127, 127, 127, 0.25));
        }
        .who {
            display: flex;
            flex-direction: column;
            min-width: 0;
            flex: 1;
        }
        .name {
            font-weight: 600;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .from {
            font-size: 12px;
            color: var(--dim, #9a9a9a);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        button {
            font: inherit;
            color: inherit;
            background: none;
            border: 0;
            border-radius: 6px;
            width: 32px;
            height: 32px;
            display: grid;
            place-items: center;
            cursor: pointer;
            flex: none;
        }
        button:hover,
        button:focus-visible {
            background: var(--hover, rgba(127, 127, 127, 0.18));
            outline: none;
        }
        .menu {
            position: absolute;
            right: 8px;
            top: 42px;
            z-index: 2;
            min-width: 180px;
            padding: 4px;
            border-radius: 8px;
            background: var(--card, var(--bg, #2b2d31));
            border: 1px solid var(--line, rgba(127, 127, 127, 0.25));
            box-shadow: 0 6px 24px rgba(0, 0, 0, 0.3);
        }
        .menu button {
            width: 100%;
            height: auto;
            display: block;
            text-align: left;
            padding: 8px 10px;
        }
        iframe {
            flex: 1;
            min-height: 0;
            width: 100%;
            border: 0;
            background: #fff;
            display: block;
        }
        .failed {
            flex: 1;
            display: grid;
            place-items: center;
            padding: 24px;
            color: var(--dim, #9a9a9a);
            text-align: center;
        }
    `;

    /** The way to the main page. */
    @property({ attribute: false }) link: ChromeLink | null = null;
    /** Where the app's document loads; the address the chrome was opened with, or the init's. */
    @property({ type: String }) frame = '';
    /**
     * A browser tab's app as one document (protocol/webxdc.ts bundleXdc),
     * written into the loader page (`frame`, ui/public/xdc-frame.html) when
     * it says it is ready; '' in the shells, whose frames load the files.
     */
    @property({ attribute: false }) bundle = '';
    /** The pane around it draws the header (state/apphost-pane.ts); `header=0` in the chrome page's address says the same. */
    @property({ type: Boolean, attribute: 'no-header' }) noHeader = false;
    /** A window of its own that can go back into the pane: an Attach button (the init's `attachable`). */
    @state() private attachable = false;

    @state() private name = '';
    @state() private icon = '';
    @state() private source = '';
    @state() private labels: ChromeLabels = { close: 'Close', menu: 'Menu', source: 'Source code', from: '', failed: '', attach: 'Attach' };
    @state() private menuOpen = false;
    @state() private error = '';

    @query('iframe') private iframe!: HTMLIFrameElement | null;

    /** What the frame has done, for a test or a smoke to read: '', `listening`. */
    @property({ type: String, reflect: true, attribute: 'data-frame' }) frameState = '';

    #onMessage = (ev: MessageEvent) => {
        const win = this.iframe?.contentWindow;
        if (!win || ev.source !== win) return;
        const d = ev.data as { xdcLoader?: unknown } | null;
        if (d && typeof d === 'object' && d.xdcLoader === 'ready') {
            if (this.bundle) win.postMessage({ xdcDocument: this.bundle }, '*');
            return;
        }
        const m = readFrameMessage(ev.data);
        if (!m) return;
        let out: ToMain;
        switch (m.kind) {
            case 'listen':
                this.frameState = 'listening';
                out = { t: 'listen', serial: m.serial };
                break;
            case 'update':
                out = { t: 'update', payload: m.payload, info: m.info, document: m.document, summary: m.summary };
                break;
            case 'realtime':
                out = { t: 'realtime', data: bytesToBase64(m.data) };
                break;
            case 'realtime-join':
            case 'realtime-leave':
                out = { t: m.kind };
                break;
            case 'send-to-chat':
                out = { t: 'send-to-chat', id: m.id, text: m.text, name: m.name, base64: m.base64 };
                break;
            case 'link':
                out = { t: 'link', url: m.url };
                break;
            case 'storage':
                out = { t: 'storage', data: m.data };
                break;
        }
        this.#post(out);
    };

    #onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && this.menuOpen) {
            this.menuOpen = false;
            e.stopPropagation();
        }
    };

    override connectedCallback(): void {
        super.connectedCallback();
        window.addEventListener('message', this.#onMessage);
        this.addEventListener('keydown', this.#onKey);
        this.#post({ t: 'ready' });
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        window.removeEventListener('message', this.#onMessage);
        this.removeEventListener('keydown', this.#onKey);
    }

    #post(m: ToMain): void {
        this.link?.post(JSON.stringify(m));
    }

    /** A message from the main page. */
    receive(text: string): void {
        const m = readToChrome(text);
        if (!m) return;
        switch (m.t) {
            case 'init':
                this.name = m.name;
                this.icon = m.icon;
                this.source = m.source;
                this.labels = m.labels;
                this.attachable = m.attachable === true;
                if (!this.frame && m.frame) this.frame = m.frame;
                for (const [k, v] of Object.entries(m.theme ?? {})) this.style.setProperty(k, v);
                return;
            case 'updates':
                this.#toFrame({ webxdc: 'updates', list: m.list, backlog: m.backlog });
                return;
            case 'realtime':
                try {
                    this.#toFrame({ webxdc: 'realtime', data: base64ToBytes(m.data) });
                } catch {
                    // Not base64: nothing to hand on.
                }
                return;
            case 'sent':
                this.#toFrame({ webxdc: 'sent', id: m.id, ok: m.ok, error: m.error ?? '' });
                return;
            case 'error':
                this.error = m.text;
                return;
        }
    }

    /**
     * Whether the frame's address may be loaded here: an instance's own
     * address and nothing else, so the chrome never frames a page of ours
     * or a stranger's.
     */
    #frameAllowed(): boolean {
        return !!this.frame && frameInstance(this.frame, location.href) !== null;
    }

    /** The frame's origin is the page's own (a browser tab's xdc/ route): then never `allow-same-origin`. */
    #sameOrigin(): boolean {
        try {
            return new URL(this.frame, location.href).origin === location.origin;
        } catch {
            return true;
        }
    }

    #toFrame(msg: Record<string, unknown>): void {
        const win = this.iframe?.contentWindow;
        if (!win) return;
        // An opaque origin (the tab's sandbox) can be reached only by '*';
        // a real one by its own name.
        let target = '*';
        if (!this.#sameOrigin()) {
            try {
                const o = new URL(this.frame, location.href).origin;
                if (o && o !== 'null') target = o;
            } catch {
                // '*' it is.
            }
        }
        win.postMessage(msg, target);
    }

    #close(): void {
        this.menuOpen = false;
        this.#post({ t: 'close' });
    }

    override render() {
        const ok = this.#frameAllowed();
        const sandbox = this.#sameOrigin() ? FRAME_SANDBOX : `${FRAME_SANDBOX} allow-same-origin`;
        const header = this.noHeader
            ? nothing
            : html`<header>
                ${this.icon ? html`<img class="icon" src=${this.icon} alt="" />` : html`<span class="icon"></span>`}
                <div class="who">
                    <span class="name">${this.name}</span>
                    ${this.labels.from ? html`<span class="from">${this.labels.from}</span>` : nothing}
                </div>
                ${this.attachable
                    ? html`<button class="attach" title=${this.labels.attach} aria-label=${this.labels.attach} @click=${() => this.#post({ t: 'attach' })}>
                          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM14 4v16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" /></svg>
                      </button>`
                    : nothing}
                <button class="more" title=${this.labels.menu} aria-label=${this.labels.menu} aria-haspopup="menu" @click=${() => (this.menuOpen = !this.menuOpen)}>
                    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2" fill="currentColor" /><circle cx="12" cy="12" r="2" fill="currentColor" /><circle cx="12" cy="19" r="2" fill="currentColor" /></svg>
                </button>
                <button class="close" title=${this.labels.close} aria-label=${this.labels.close} @click=${() => this.#close()}>
                    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
                </button>
                ${this.menuOpen
                    ? html`<div class="menu" role="menu">
                          ${this.source
                              ? html`<button
                                    role="menuitem"
                                    class="source"
                                    @click=${() => {
                                        this.menuOpen = false;
                                        this.#post({ t: 'link', url: this.source });
                                    }}
                                >
                                    ${this.labels.source}
                                </button>`
                              : nothing}
                          <button role="menuitem" class="menu-close" @click=${() => this.#close()}>${this.labels.close}</button>
                      </div>`
                    : nothing}
            </header>`;
        return html`${header}
            ${this.error
                ? html`<div class="failed">${this.error}</div>`
                : ok
                  ? html`<iframe
                        src=${this.frame}
                        sandbox=${sandbox}
                        allow=""
                        referrerpolicy="no-referrer"
                        title=${this.name}
                    ></iframe>`
                  : nothing}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-apphost-chrome': AimApphostChrome;
    }
}
