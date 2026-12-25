import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { registerDialog } from './sheets/registry.js';
import { directSession } from '../state/apphost-link.js';
import { onPaneModel, paneModel, setPanePlace, type PaneModel } from '../state/apphost-pane.js';
import { cssPerWindowPx } from '../state/scale.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import '../apphost/chrome.js';
import type { AimApphostChrome } from '../apphost/chrome.js';
import './sheet.js';

/**
 * An app in the side pane (state/apphost-pane.ts, docs/webxdc.md): beside
 * the chat as the profile and the members list are, the whole window at
 * 720 px and narrower. The header is the pane's: the app's icon and name,
 * who sent it, its source code, "Open in a window" where the app can have
 * one (the desktop), close. The body is the chrome with the app's frame (a
 * browser tab), or an empty place the desktop shell lays the app's own
 * webview over, its rectangle told on every change of layout.
 */
@customElement('aim-apphost-pane')
export class AimApphostPane extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }
            .body {
                height: 100%;
                min-height: 0;
                display: flex;
                flex-direction: column;
            }
            aim-apphost-chrome,
            .place {
                flex: 1 1 auto;
                min-height: 0;
            }
            /* A floating window's rounded corners (styles/app.css) are not the webview's: it keeps clear of them. */
            .place {
                margin: 0 var(--app-corner, 0) var(--app-corner, 0);
            }
            :host([inline]) .place {
                margin-left: 0;
            }
            .app-icon {
                width: 24px;
                height: 24px;
                border-radius: 6px;
                object-fit: cover;
                flex: none;
                align-self: center;
                margin-inline-start: 4px;
            }
        `,
    ];

    @property({ type: String }) instance = '';
    @property({ type: Boolean, reflect: true }) inline = false;

    #off: Array<() => void> = [];
    #observer: ResizeObserver | null = null;
    #frame = 0;
    #measure = () => {
        if (this.#frame) return;
        this.#frame = requestAnimationFrame(() => {
            this.#frame = 0;
            this.#report();
        });
    };

    #model(): PaneModel | undefined {
        return paneModel(this.instance);
    }

    override connectedCallback(): void {
        super.connectedCallback();
        this.#off.push(
            onPaneModel((i) => {
                if (i === this.instance) this.requestUpdate();
            }),
        );
        window.addEventListener('resize', this.#measure);
        // A scroll of anything around it, and the end of the column's or the sheet's way in.
        window.addEventListener('scroll', this.#measure, true);
        window.addEventListener('transitionend', this.#measure, true);
        window.addEventListener('animationend', this.#measure, true);
        this.#off.push(() => {
            window.removeEventListener('resize', this.#measure);
            window.removeEventListener('scroll', this.#measure, true);
            window.removeEventListener('transitionend', this.#measure, true);
            window.removeEventListener('animationend', this.#measure, true);
        });
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
        this.#observer?.disconnect();
        this.#observer = null;
        if (this.#frame) cancelAnimationFrame(this.#frame);
        this.#frame = 0;
        setPanePlace(this.instance, null);
        document.documentElement.style.removeProperty('--app-column');
        this.#model()?.rect(null);
        const d = this.#direct();
        if (d) d.toChrome = null;
    }

    #direct() {
        const m = this.#model();
        return m?.holds === 'direct' && m.label ? directSession(m.label) : undefined;
    }

    /** The place's rectangle, in window pixels, to the controller: an engine measures inside the interface scale's zoom (state/scale.ts). */
    #report(): void {
        const place = this.renderRoot.querySelector('.place');
        const m = this.#model();
        if (!m || !place || !place.isConnected) return;
        const r = place.getBoundingClientRect();
        const root = document.documentElement.getBoundingClientRect().width;
        // The toast keeps clear of an app beside the chat (views/overlays.ts).
        if (this.inline) document.documentElement.style.setProperty('--app-column', `${Math.max(0, root - r.left) * cssPerWindowPx(place as HTMLElement)}px`);
        else document.documentElement.style.removeProperty('--app-column');
        setPanePlace(this.instance, place);
        const k = root > 0 ? window.innerWidth / root : 1;
        const [x, y] = [Math.round(r.left * k), Math.round(r.top * k)];
        m.rect({ x, y, width: Math.round(r.right * k) - x, height: Math.round(r.bottom * k) - y });
    }

    override updated(): void {
        const place = this.renderRoot.querySelector('.place');
        if (place && !this.#observer && typeof ResizeObserver !== 'undefined') {
            this.#observer = new ResizeObserver(this.#measure);
            this.#observer.observe(place);
        }
        if (place) this.#measure();
        const chrome = this.renderRoot.querySelector('aim-apphost-chrome') as AimApphostChrome | null;
        const d = this.#direct();
        if (chrome && d && !d.toChrome) d.attach((msg) => chrome.receive(msg));
    }

    override render() {
        const m = this.#model();
        if (!m) return nothing;
        const d = this.#direct();
        return html`<aim-sheet data-sheet="apphost" style="--pad: 0" ?inline=${this.inline} ?take-focus=${this.inline} heading=${m.title} .subheading=${m.from || null}>
            ${m.icon ? html`<img slot="lead" class="app-icon" src=${m.icon} alt="" />` : nothing}
            ${m.source
                ? html`<button slot="header" type="button" class="tool source" title=${t('Source code')} @click=${() => m.openSource()}>
                      ${icon('code', 18)}<span class="sr-only">${t('Source code')}</span>
                  </button>`
                : nothing}
            ${m.detachable
                ? html`<button slot="header" type="button" class="tool detach" title=${t('Open in a window')} @click=${() => m.detach()}>
                      ${icon('openInNew', 18)}<span class="sr-only">${t('Open in a window')}</span>
                  </button>`
                : nothing}
            <div class="body">
                ${m.holds === 'direct'
                    ? d
                        ? html`<aim-apphost-chrome
                              no-header
                              .kind=${d.kind}
                              .loopbackHttp=${d.loopbackHttp}
                              .relay=${d.relay}
                              .link=${{ post: (msg: string) => d.fromChrome(msg) }}
                              .frame=${d.frame}
                              .bundle=${d.bundle}
                          ></aim-apphost-chrome>`
                        : nothing
                    : html`<div class="place"></div>`}
            </div>
        </aim-sheet>`;
    }
}

registerDialog(
    'apphost',
    // A small phone's width, which the app's window has beside the chat as it first opens, its frame's shadow taken off; the edge widens it.
    { surfaces: ['modal', 'attached'], width: '480px', height: '720px', columnWidth: 320, autoAnyWidth: true },
    (props, { mode }) => html`<aim-apphost-pane .instance=${String(props.instance ?? '')} ?inline=${mode === 'attached'}></aim-apphost-pane>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-apphost-pane': AimApphostPane;
    }
}
