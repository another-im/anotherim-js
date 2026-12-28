import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import '../views/window-controls.js';
import { setWindowWords } from '../views/window-controls.js';
import { windowFrame } from '../state/window-frame.js';
import { FRAME_SANDBOX, frameInstance } from '../protocol/webxdc.js';
import { WEB_FRAME_PAGE, WEB_SANDBOX, WEB_SANDBOX_NO_ORIGIN, webFrameOk } from '../protocol/webapp.js';
import { XDC_RELAY_PAGE, isXdcOrigin } from '../protocol/xdc-origin.js';
import { TelegramBridge, type WebButton, type WebButtons, type WebPopup } from './telegram-bridge.js';
import {
    base64ToBytes,
    bytesToBase64,
    readFrameMessage,
    readToChrome,
    type ChromeLabels,
    type LogLevel,
    type ToMain,
    type WebInit,
} from './protocol.js';

/**
 * The app host's chrome (docs/webxdc.md): our header -- the app's icon and
 * name, who sent it, a menu with its source code and Close -- over ONE
 * iframe holding the untrusted app. In a window of its own on the desktop
 * the header is the window's title bar (state/window-frame.ts): it moves
 * the window and ends in the window's buttons.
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

/** How long a web app may take to say it is ready before the log notes it did not. */
export const READY_WAIT_MS = 20_000;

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
            /* The window's title bar on the desktop: macOS's traffic lights at its start. */
            padding-left: var(--traffic-lights, 12px);
            user-select: none;
            -webkit-user-select: none;
        }
        /* macOS's traffic lights are laid out in a bar this high. */
        header.overlay {
            min-height: 52px;
        }
        aim-window-controls {
            --text-primary: var(--fg, #e6e6e6);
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
        .stage {
            flex: 1;
            min-height: 0;
            display: flex;
            flex-direction: column;
            position: relative;
        }
        .backbar {
            display: flex;
            align-items: center;
            min-height: 36px;
            padding: 2px 6px;
            border-bottom: 1px solid var(--line, rgba(127, 127, 127, 0.25));
        }
        .backbar button,
        header button.back {
            width: auto;
            padding: 0 8px;
            gap: 4px;
            display: inline-flex;
        }
        .bar {
            display: flex;
            gap: 8px;
            padding: 8px;
            border-top: 1px solid var(--line, rgba(127, 127, 127, 0.25));
        }
        .bar.column {
            flex-direction: column;
        }
        .bar button.web-button {
            flex: 1;
            width: auto;
            height: 40px;
            border-radius: 8px;
            font-weight: 600;
            background: var(--accent, #5288c1);
            color: #fff;
        }
        .bar button.web-button.secondary {
            background: transparent;
            color: var(--accent, #6ab3f3);
            border: 1px solid var(--line, rgba(127, 127, 127, 0.35));
        }
        .bar button.web-button[disabled] {
            opacity: 0.5;
            cursor: default;
        }
        .scrim {
            position: absolute;
            inset: 0;
            z-index: 3;
            display: grid;
            place-items: center;
            background: rgba(0, 0, 0, 0.45);
            padding: 16px;
        }
        /* The app's confirm in the dialog primitive's shape (docs/ui-primitives.md). */
        .popup {
            max-width: 380px;
            width: 100%;
            border-radius: 6px;
            padding: 16px;
            background: var(--card, #2b2d31);
            border: 1px solid var(--line, rgba(127, 127, 127, 0.25));
            box-shadow: 0 8px 32px rgb(0 0 0 / 28%);
        }
        .popup h3 {
            margin: 0 0 8px;
            font-size: 16px;
            font-weight: 600;
        }
        .popup p {
            margin: 0 0 12px;
            white-space: pre-wrap;
            word-break: break-word;
        }
        .popup .actions {
            display: flex;
            flex-wrap: wrap;
            justify-content: flex-end;
            gap: 8px;
        }
        .popup .actions button {
            width: auto;
            height: 36px;
            padding: 0 16px;
            border-radius: 4px;
            color: var(--accent, #6ab3f3);
            font-weight: 600;
        }
        .popup .actions button.destructive {
            color: var(--danger, #ec3942);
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
    /**
     * What the frame holds: an xdc app, or a gateway's web app (an https
     * page, `kind=web` in the chrome's address or the pane's), whose frame
     * waits for the init's bridge.
     */
    @property({ type: String }) kind: 'xdc' | 'web' = 'xdc';
    /** A web app on http at localhost: the mock build's demo app alone (the pane in the page sets it). */
    @property({ type: Boolean }) loopbackHttp = false;
    /**
     * A browser tab's web app: its page, which the relay page in `frame`
     * (public/web-frame.html, of this origin) frames and passes messages
     * for; '' where the frame is the app's page itself (the shells). An xdc
     * app's own origin, framed by public/xdc-relay.html, the same way.
     */
    @property({ type: String }) relay = '';
    @state() private web: WebInit | null = null;
    @state() private webButtons: WebButtons | null = null;
    @state() private popup: WebPopup | null = null;
    @state() private askClose = false;
    #bridge: TelegramBridge | null = null;
    /** The app's log is watched (init `log`); null until the init says. */
    #log: boolean | null = null;
    #readyTimer: ReturnType<typeof setTimeout> | null = null;
    #resize: ResizeObserver | null = null;
    #observed: HTMLIFrameElement | null = null;

    /** Where under its root the app starts (the init's `href`); null until the init says, and no frame till then. */
    @state() private start: string | null = null;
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
        if (this.kind === 'web') {
            if (this.relay) {
                // The relay page of ours: its own messages, and the app's it passes on with their origin.
                if (ev.origin !== location.origin) return;
                const r = ev.data as { webFrame?: unknown; data?: unknown; origin?: unknown } | null;
                if (!r || typeof r !== 'object') return;
                if (r.webFrame === 'ready') {
                    win.postMessage({ webFrame: 'open', url: this.relay, loopback: this.loopbackHttp }, location.origin);
                    return;
                }
                if (r.webFrame !== 'from' || !this.#bridge) return;
                if (this.web?.sameOrigin && r.origin !== this.#appOrigin()) return;
                this.#bridge.receive(r.data);
                return;
            }
            // A same-origin app's messages from its own origin alone.
            if (!this.#bridge || (this.web?.sameOrigin && ev.origin !== this.#appOrigin())) return;
            this.#bridge.receive(ev.data);
            return;
        }
        let data = ev.data as unknown;
        if (this.relay) {
            // The relay page of ours: its own message, and the app's it passes on.
            if (ev.origin !== location.origin) return;
            const r = data as { xdcRelay?: unknown; data?: unknown } | null;
            if (r?.xdcRelay === 'ready') win.postMessage({ xdcRelay: 'open', origin: this.relay, path: this.start ?? '' }, location.origin);
            if (r?.xdcRelay !== 'from') return;
            data = r.data;
        }
        const d = data as { xdcLoader?: unknown } | null;
        if (d && typeof d === 'object' && d.xdcLoader === 'ready') {
            if (this.bundle && !this.relay) win.postMessage({ xdcDocument: this.bundle }, '*');
            return;
        }
        const m = readFrameMessage(data);
        if (!m) return;
        let out: ToMain;
        switch (m.kind) {
            case 'console':
                this.#logEvent(m.level, 'console', '', m.text);
                return;
            case 'listen':
                this.frameState = 'listening';
                out = { t: 'listen', serial: m.serial };
                break;
            case 'update':
                out = { t: 'update', payload: m.payload, info: m.info, href: m.href, document: m.document, summary: m.summary, notify: m.notify };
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

    /** A web app's visible size may have moved: the window resized or rotated, the keyboard came or went. */
    #onResize = () => this.#bridge?.resized();

    #offFrame: (() => void) | null = null;

    override connectedCallback(): void {
        super.connectedCallback();
        this.#offFrame = windowFrame()?.subscribe(() => this.requestUpdate()) ?? null;
        window.addEventListener('message', this.#onMessage);
        window.addEventListener('resize', this.#onResize);
        window.visualViewport?.addEventListener('resize', this.#onResize);
        this.addEventListener('keydown', this.#onKey);
        this.#post({ t: 'ready' });
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        this.#offFrame?.();
        this.#offFrame = null;
        window.removeEventListener('message', this.#onMessage);
        window.removeEventListener('resize', this.#onResize);
        window.visualViewport?.removeEventListener('resize', this.#onResize);
        this.removeEventListener('keydown', this.#onKey);
        if (this.#readyTimer) clearTimeout(this.#readyTimer);
        this.#readyTimer = null;
        this.#resize?.disconnect();
        this.#resize = null;
        this.#observed = null;
        this.#bridge?.dispose();
    }

    override updated(): void {
        const f = this.iframe;
        if (this.kind !== 'web' || !f || f === this.#observed || typeof ResizeObserver === 'undefined') return;
        // The frame's own size: our button bar, the window, the keyboard where it resizes the window.
        this.#resize ??= new ResizeObserver(() => this.#bridge?.resized());
        this.#resize.disconnect();
        this.#resize.observe(f);
        this.#observed = f;
    }

    /**
     * The frame's visible size in CSS px: its box, less any of it the
     * keyboard covers where the keyboard does not resize the window (the
     * visual viewport shrinks instead: Android's edge-to-edge windows).
     */
    #frameViewport(): { width: number; height: number } {
        const f = this.iframe;
        if (!f) return { width: 0, height: 0 };
        const r = f.getBoundingClientRect();
        const box = f.clientHeight || r.height;
        let height = box;
        const vv = window.visualViewport;
        // Pinch zoom moves the visual viewport too; only the unzoomed one says where the keyboard is.
        if (vv && Math.abs(vv.scale - 1) < 0.01) {
            const seen = Math.min(r.bottom, vv.offsetTop + vv.height) - Math.max(r.top, vv.offsetTop);
            // A visual viewport that misses the frame altogether says nothing true (a display with no real size): the box it is.
            if (seen > 0) height = Math.min(box, seen);
        }
        return { width: f.clientWidth || r.width, height };
    }

    /** The web app's frame origin, '' when it has none. */
    #frameOrigin(): string {
        try {
            return new URL(this.frame, location.href).origin;
        } catch {
            return '';
        }
    }

    /** The web app's own origin: its page's, relayed or framed. */
    #appOrigin(): string {
        try {
            return new URL(this.relay || this.frame).origin;
        } catch {
            return '';
        }
    }

    /** A web app's bridge, once the init named one this chrome speaks. */
    #startBridge(web: WebInit): void {
        this.web = web;
        this.#bridge = new TelegramBridge(
            {
                toFrame: (text) => {
                    const win = this.iframe?.contentWindow;
                    if (!win) return;
                    // As Web A: a same-origin app by its origin, any other by '*'
                    // (the page may move within its frame; nothing sent is secret).
                    const target = web.sameOrigin ? this.#appOrigin() || '*' : '*';
                    if (this.relay) win.postMessage({ webFrame: 'to', data: text, target }, location.origin);
                    else win.postMessage(text, target);
                },
                buttons: (b) => (this.webButtons = b),
                popup: (p) => (this.popup = p),
                viewport: () => this.#frameViewport(),
                link: (url) => this.#post({ t: 'link', url }),
                data: (data) => this.#post({ t: 'web-data', data }),
                close: () => this.#post({ t: 'close' }),
                confirmClose: (confirm) => this.#post({ t: 'web-closing', confirm }),
                ready: () => (this.frameState = 'ready'),
            },
            { data: web.data, theme: web.theme },
        );
    }

    /** The bridge, for a test to drive. */
    get bridge(): TelegramBridge | null {
        return this.#bridge;
    }

    #post(m: ToMain): void {
        this.link?.post(JSON.stringify(m));
    }

    /**
     * An event for the app's log: what this parent sees of its frame (a
     * cross-origin page shows nothing else) and an xdc app's console. Its
     * address without query or fragment already here; the main page
     * redacts the rest. There is no frame before the init, which says
     * whether to tell them.
     */
    #logEvent(level: LogLevel, event: string, url: string, message: string): void {
        if (this.#log) this.#post({ t: 'log', level, event, url: url.split(/[?#]/)[0] ?? '', status: 0, message });
    }

    /** Where the frame's page is: the app's own address (relayed or framed). */
    #pageAddress(): string {
        return this.relay || this.frame;
    }

    #onFrameLoad = () => this.#logEvent('info', 'frame-load', this.#pageAddress(), 'loaded (a refused page loads too: the parent cannot tell)');
    #onFrameError = () => this.#logEvent('error', 'frame-error', this.#pageAddress(), 'the frame did not load');

    /** The init said whether the log is watched: a web app that never says it is ready is noted. */
    #startLog(on: boolean): void {
        if (this.#log !== null) return;
        this.#log = on;
        if (!on) return;
        if (this.kind === 'web' && !this.#readyTimer) {
            this.#readyTimer = setTimeout(() => {
                this.#readyTimer = null;
                if (this.frameState !== 'ready') this.#logEvent('warning', 'timeout', this.#pageAddress(), `no ready from the app in ${READY_WAIT_MS / 1000} s`);
            }, READY_WAIT_MS);
        }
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
                if (windowFrame()) {
                    const { close, minimize = 'Minimize', maximize = 'Maximize', restore = 'Restore' } = m.labels;
                    setWindowWords({ close, minimize, maximize, restore });
                }
                this.attachable = m.attachable === true;
                if (!this.frame && m.frame) this.frame = m.frame;
                this.start ??= m.href ?? '';
                for (const [k, v] of Object.entries(m.theme ?? {})) this.style.setProperty(k, v);
                if (this.kind === 'web' && m.web && !this.#bridge) this.#startBridge(m.web);
                this.#startLog(m.log === true);
                return;
            case 'place':
                this.noHeader = !m.windowed;
                this.attachable = m.attachable;
                // Whose title bar it is now: the shell's answer for this window changed.
                void windowFrame()?.refresh();
                return;
            case 'web-theme':
                this.#bridge?.setTheme(m.theme);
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
        if (this.kind === 'web') {
            if (!this.#bridge) return false;
            if (!this.relay) return webFrameOk(this.frame, this.loopbackHttp);
            // The relay page of this origin, and the app's page it is to frame.
            try {
                const f = new URL(this.frame, location.href);
                return f.origin === location.origin && f.pathname.endsWith(`/${WEB_FRAME_PAGE}`) && webFrameOk(this.relay, this.loopbackHttp);
            } catch {
                return false;
            }
        }
        if (this.relay) {
            // The relay page beside this one, and an origin that is an app's.
            return !!this.frame && isXdcOrigin(this.relay) && this.relay !== location.origin && this.frame === new URL(XDC_RELAY_PAGE, document.baseURI).toString();
        }
        return !!this.frame && frameInstance(this.frame, location.href) !== null;
    }

    /** The address the app's frame loads: its index.html, or the place in the app it was opened at. */
    #startAddress(): string {
        // A browser tab's loader page is no part of the app: webxdc.js sets the place there.
        return this.start && !this.#sameOrigin() ? new URL(`/${this.start}`, this.frame).toString() : this.frame;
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
        if (this.relay) {
            win.postMessage({ xdcRelay: 'to', data: msg }, location.origin);
            return;
        }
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

    /** The window's own close button (apphost/main.ts): the header's Close. */
    requestClose(): void {
        this.#close();
    }

    #close(): void {
        this.menuOpen = false;
        // A web app that asked to be asked first.
        if (this.#bridge?.needsConfirmation && !this.askClose) {
            this.askClose = true;
            return;
        }
        this.askClose = false;
        this.#post({ t: 'close' });
    }

    #button(b: WebButton, cls: string, press: () => void) {
        if (!b.visible || !b.text) return nothing;
        const style = `${b.color ? `background:${b.color};` : ''}${b.textColor ? `color:${b.textColor};` : ''}`;
        return html`<button class="web-button ${cls}" style=${style} ?disabled=${!b.active || b.progress} @click=${press}>${b.progress ? '…' : b.text}</button>`;
    }

    /** The web app's buttons under its page. */
    #bar() {
        const b = this.webButtons;
        if (!b || (!(b.main.visible && b.main.text) && !(b.secondary.visible && b.secondary.text))) return nothing;
        const main = this.#button(b.main, 'main', () => this.#bridge?.mainPressed());
        const second = this.#button(b.secondary, 'secondary', () => this.#bridge?.secondaryPressed());
        const column = b.secondary.position === 'top' || b.secondary.position === 'bottom';
        const first = b.secondary.position === 'left' || b.secondary.position === 'top';
        return html`<div class="bar ${column ? 'column' : ''}">${first ? [second, main] : [main, second]}</div>`;
    }

    #popupView() {
        const p = this.popup;
        if (!p) return nothing;
        const done = (id?: string) => {
            this.popup = null;
            this.#bridge?.popupClosed(id);
        };
        const label = (b: { type: string; text: string }) =>
            b.text || (b.type === 'ok' ? this.labels.ok : b.type === 'cancel' ? this.labels.cancel : this.labels.close);
        return html`<div class="scrim" @click=${(e: Event) => e.target === e.currentTarget && done()}>
            <div class="popup" role="dialog" aria-modal="true">
                ${p.title ? html`<h3>${p.title}</h3>` : nothing}
                <p>${p.message}</p>
                <div class="actions">
                    ${p.buttons.map((b) => html`<button class=${b.type} @click=${() => done(b.id)}>${label(b)}</button>`)}
                </div>
            </div>
        </div>`;
    }

    #askCloseView() {
        if (!this.askClose) return nothing;
        return html`<div class="scrim">
            <div class="popup ask-close" role="dialog" aria-modal="true">
                <p>${this.labels.closeAsk}</p>
                <div class="actions">
                    <button class="cancel" @click=${() => (this.askClose = false)}>${this.labels.cancel}</button>
                    <button class="destructive close-anyway" @click=${() => this.#close()}>${this.labels.closeAnyway}</button>
                </div>
            </div>
        </div>`;
    }

    #backButton(cls: string) {
        return html`<button class=${cls} title=${this.labels.back ?? 'Back'} @click=${() => this.#bridge?.backPressed()}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            <span>${this.labels.back}</span>
        </button>`;
    }

    #renderWeb(header: unknown) {
        const ok = this.#frameAllowed();
        // An app's page of the chrome's own origin never gets it; the relay
        // page of ours (a browser tab) frames the page with the sandbox itself.
        let sandbox = WEB_SANDBOX;
        if (this.#frameOrigin() === location.origin) sandbox = WEB_SANDBOX_NO_ORIGIN;
        const back = this.webButtons?.back ?? false;
        return html`${header}
            ${this.noHeader && back ? html`<div class="backbar">${this.#backButton('back')}</div>` : nothing}
            <div class="stage">
                ${this.error
                    ? html`<div class="failed">${this.error}</div>`
                    : ok
                      ? this.relay
                          ? html`<iframe class="relay" src=${this.frame} allow="" referrerpolicy="no-referrer" title=${this.name} @load=${this.#onFrameLoad} @error=${this.#onFrameError}></iframe>`
                          : html`<iframe src=${this.frame} sandbox=${sandbox} allow="" referrerpolicy="no-referrer" title=${this.name} @load=${this.#onFrameLoad} @error=${this.#onFrameError}></iframe>`
                      : nothing}
                ${this.#popupView()} ${this.#askCloseView()}
            </div>
            ${this.#bar()}`;
    }

    override render() {
        const ok = this.#frameAllowed();
        const sandbox = this.#sameOrigin() ? FRAME_SANDBOX : `${FRAME_SANDBOX} allow-same-origin`;
        const header = this.noHeader
            ? nothing
            : html`<header data-window-drag class=${windowFrame()?.overlay ? 'overlay' : ''}>
                <aim-window-controls side="start"></aim-window-controls>
                ${this.icon ? html`<img class="icon" src=${this.icon} alt="" />` : html`<span class="icon"></span>`}
                ${this.kind === 'web' && this.webButtons?.back ? this.#backButton('back') : nothing}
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
                ${windowFrame()
                    ? // The window's own: the page's buttons, or the system's title bar.
                      html`<aim-window-controls side="end"></aim-window-controls>`
                    : html`<button class="close" title=${this.labels.close} aria-label=${this.labels.close} @click=${() => this.#close()}>
                          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
                      </button>`}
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
        if (this.kind === 'web') return this.#renderWeb(header);
        return html`${header}
            ${this.error
                ? html`<div class="failed">${this.error}</div>`
                : ok && this.start !== null
                  ? this.relay
                      ? html`<iframe class="relay" src=${this.frame} allow="" referrerpolicy="no-referrer" title=${this.name} @load=${this.#onFrameLoad} @error=${this.#onFrameError}></iframe>`
                      : html`<iframe
                        src=${this.#startAddress()}
                        sandbox=${sandbox}
                        allow=""
                        referrerpolicy="no-referrer"
                        title=${this.name}
                        @load=${this.#onFrameLoad}
                        @error=${this.#onFrameError}
                    ></iframe>`
                  : nothing}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-apphost-chrome': AimApphostChrome;
    }
}
