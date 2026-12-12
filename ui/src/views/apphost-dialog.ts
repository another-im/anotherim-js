import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { registerDialog } from './sheets/registry.js';
import { directSession, type DirectSession } from '../state/apphost-link.js';
import '../apphost/chrome.js';
import type { AimApphostChrome } from '../apphost/chrome.js';
import './sheet.js';

/**
 * An app's chrome in a browser tab (state/apphost-link.ts `directLink`): the
 * same `<aim-apphost-chrome>` the shells open in a window of their own, in
 * a dialog of this page -- a card on a desktop, the whole window at 720 px
 * and narrower. The chrome draws its own header and close; Esc and the
 * scrim close it as any dialog.
 */
@customElement('aim-apphost-dialog')
export class AimApphostDialog extends LitElement {
    static override styles = css`
        :host {
            display: contents;
        }
        aim-apphost-chrome {
            flex: 1 1 auto;
            min-height: 0;
            height: auto;
            --bg: var(--surface);
            --card: var(--surface);
            --fg: var(--text-primary);
            --dim: var(--text-dim);
            --line: var(--hairline);
            --hover: var(--menu-hover);
        }
    `;

    @property({ type: String }) label = '';
    @property({ attribute: false }) close: (() => void) | null = null;

    #session: DirectSession | undefined;

    override connectedCallback(): void {
        super.connectedCallback();
        this.#session = directSession(this.label);
        if (this.#session) this.#session.closeDialog = () => this.close?.();
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        // Gone by Esc, the scrim or a close: the session with it.
        const s = this.#session;
        this.#session = undefined;
        if (s) {
            s.closeDialog = null;
            s.toChrome = null;
            s.gone();
        }
    }

    override firstUpdated(): void {
        const chrome = this.renderRoot.querySelector('aim-apphost-chrome') as AimApphostChrome | null;
        if (chrome && this.#session) this.#session.attach((m) => chrome.receive(m));
    }

    override render() {
        const s = this.#session;
        if (!s) return html``;
        // The link first: the chrome says `ready` as it connects.
        return html`<aim-sheet data-sheet="apphost" bare own-close heading=${s.title}>
            <aim-apphost-chrome
                .link=${{ post: (m: string) => s.fromChrome(m) }}
                .frame=${s.frame}
                .bundle=${s.bundle}
            ></aim-apphost-chrome>
        </aim-sheet>`;
    }
}

registerDialog('apphost', { surfaces: ['modal'], width: '480px', height: '720px' }, (props, { close }) => {
    return html`<aim-apphost-dialog .label=${String(props.label ?? '')} .close=${close}></aim-apphost-dialog>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-apphost-dialog': AimApphostDialog;
    }
}
