import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { webxdcApps, type WebxdcRun } from '../state/webxdc.js';
import { FRAME_SANDBOX } from '../protocol/webxdc.js';
import { onStoreOpen } from '../state/store.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import { useWebxdcInfos } from './webxdc-card.js';
import { registerSheet } from './sheets/registry.js';
import './sheet.js';
import './webxdc-card.js';

/*
 * XEP-0491 WebXDC, the feature module (WEBXDC.md §4): the sheet an app runs
 * in -- `WebxdcSheet.qml` -- over the frame the controller put its document
 * behind. The card in the bubble is `<aim-webxdc-card>`, drawn by
 * message-row.ts; Start reaches the controller through the chat view.
 *
 * The frame is a sandboxed document of another origin (protocol/webxdc.ts
 * says how), so this side talks to it only by postMessage, and only once
 * the controller has been told which window is the app's. The sandbox is
 * stated twice on purpose: in the served document's policy (the browser's
 * bundle, the shell's scheme handler) and as the frame's own attribute here,
 * so an app is sandboxed even if a host's response were to lose the
 * directive. Neither grants `allow-same-origin`: the app's origin is opaque,
 * its storage the API's shim kept by the host per instance.
 */

onStoreOpen((store) => {
    useWebxdcInfos(webxdcApps(store));
});

registerSheet('webxdc', (_props, { store, close }) => {
    return html`<aim-webxdc-sheet .store=${store} .close=${close}></aim-webxdc-sheet>`;
});

@customElement('aim-webxdc-sheet')
export class AimWebxdcSheet extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .head {
                display: flex;
                align-items: center;
                gap: 10px;
                min-width: 0;
            }

            .icon {
                flex: 0 0 36px;
                width: 36px;
                height: 36px;
                border-radius: var(--radius-control);
                background: var(--field);
                display: grid;
                place-items: center;
                overflow: hidden;
                color: var(--text-dim);
            }

            .icon img {
                width: 100%;
                height: 100%;
                object-fit: cover;
            }

            .titles {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
            }

            .title,
            .line {
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .title {
                font-weight: 600;
            }

            .line {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .stage {
                position: relative;
                width: min(92vw, 720px);
                height: min(80vh, 640px);
                border-radius: var(--radius-control);
                overflow: hidden;
                background: var(--surface);
            }

            iframe {
                display: block;
                width: 100%;
                height: 100%;
                border: 0;
                background: #fff;
            }

            .note {
                position: absolute;
                inset: 0;
                display: grid;
                place-items: center;
                padding: 24px;
                text-align: center;
            }

            .note--error {
                color: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;
    @property({ attribute: false }) close: () => void = () => {};
    @state() private run: WebxdcRun | null = null;
    @query('iframe') private frame?: HTMLIFrameElement;
    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#follow();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        this.#unsubscribe = undefined;
        if (this.store) void webxdcApps(this.store).stop();
    }

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store')) this.#follow();
    }

    #follow() {
        this.#unsubscribe?.();
        this.#unsubscribe = undefined;
        if (!this.store) return;
        const apps = webxdcApps(this.store);
        this.run = apps.run;
        this.#unsubscribe = apps.subscribe(() => {
            this.run = apps.run;
            // The run ended elsewhere (sendToChat): the sheet goes with it.
            if (!this.run) this.close();
        });
    }

    override render() {
        const run = this.run;
        const title = run?.name || t('App');
        const line = run ? [run.document, run.summary].filter(Boolean).join(' · ') : '';
        return html`<aim-sheet heading=${title} style="--sheet-width: auto">
            <div class="head" slot="header">
                <div class="icon">${run?.icon ? html`<img src=${run.icon} alt="" />` : icon('extension', 20)}</div>
                <div class="titles">
                    ${line ? html`<span class="line">${line}</span>` : nothing}
                    ${run?.sourceCodeUrl
                        ? html`<a class="line" href=${run.sourceCodeUrl} target="_blank" rel="noopener noreferrer">${t('Source code')}</a>`
                        : nothing}
                </div>
            </div>
            <div class="stage">
                ${run?.src
                    ? html`<iframe
                          src=${run.src}
                          title=${title}
                          sandbox=${FRAME_SANDBOX}
                          referrerpolicy="no-referrer"
                          allow="camera; microphone"
                          @load=${this.#loaded}
                      ></iframe>`
                    : nothing}
                ${run?.error
                    ? html`<div class="note note--error">${run.error}</div>`
                    : !run?.src
                      ? html`<div class="note dim">${t('Starting…')}</div>`
                      : nothing}
            </div>
            <button slot="actions" class="btn btn--quiet" @click=${() => this.close()}>${t('Close')}</button>
        </aim-sheet>`;
    }

    #loaded() {
        if (this.store && this.frame) webxdcApps(this.store).attachFrame(this.frame.contentWindow);
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-webxdc-sheet': AimWebxdcSheet;
    }
}
