import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Attachment, Transfer } from '../protocol/model.js';
import type { XdcInfo } from '../state/webxdc.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * A WebXDC app in a bubble (XEP-0491, `MessageAttachment.qml`'s app card):
 * the icon and name from the manifest once the file has been read, the
 * file's own name until then, the last update's document and summary, and
 * Start. Start fires `start-webxdc` with the attachment; the controller
 * fetches whatever is not here yet, so the card never has to.
 *
 * What the manifest said is looked up here rather than passed down: the
 * rows are drawn by views that know nothing of the store, so the controller
 * is pointed at once (`useWebxdcInfos`) the way the call card is pointed at
 * the speaker settings.
 */

export interface InfoSource {
    info(url: string): XdcInfo | undefined;
    subscribe(fn: () => void): () => void;
}

let infos: InfoSource | null = null;
let unsubscribe: (() => void) | undefined;
const liveCards = new Set<AimWebxdcCard>();

export function useWebxdcInfos(s: InfoSource | null): void {
    unsubscribe?.();
    infos = s;
    unsubscribe = s?.subscribe(() => {
        for (const el of liveCards) el.requestUpdate();
    });
    for (const el of liveCards) el.requestUpdate();
}

@customElement('aim-webxdc-card')
export class AimWebxdcCard extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                margin-top: 4px;
            }

            .card {
                display: flex;
                gap: 10px;
                align-items: flex-start;
                max-width: 300px;
                padding: 10px;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .icon {
                flex: 0 0 44px;
                width: 44px;
                height: 44px;
                border-radius: var(--radius-control);
                background: var(--surface);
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

            .text {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
                gap: 2px;
            }

            .name {
                font-weight: 600;
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .line {
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .hint {
                font-size: var(--font-size-tiny, 11px);
                color: var(--text-dim);
            }

            .hint--failed {
                color: var(--negative);
            }

            .start {
                align-self: flex-start;
                margin-top: 4px;
                padding: 5px 12px;
                border-radius: var(--radius-card);
                font-size: var(--font-size-small);
                font-weight: 600;
            }
        `,
    ];

    @property({ attribute: false }) attachment: Attachment | null = null;
    @property({ attribute: false }) transfer: Transfer | undefined = undefined;

    override connectedCallback() {
        super.connectedCallback();
        liveCards.add(this);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        liveCards.delete(this);
    }

    override render() {
        const a = this.attachment;
        if (!a) return nothing;
        const info = infos?.info(a.url);
        const name = info?.name || a.name || t('App');
        const line = [a.document ?? '', a.summary ?? ''].filter(Boolean).join(' · ');
        const tr = this.transfer;
        const busy = tr?.state === 'active';
        const failed = tr?.state === 'failed';
        return html`<div class="card" role="group" aria-label=${name}>
            <div class="icon">${info?.icon ? html`<img src=${info.icon} alt="" />` : icon('extension', 24)}</div>
            <div class="text">
                <span class="name">${name}</span>
                ${line ? html`<span class="line">${line}</span>` : nothing}
                ${busy
                    ? html`<span class="hint">${t('Downloading…')}</span>`
                    : failed
                      ? html`<span class="hint hint--failed">${tr?.error || t('Download failed')}</span>`
                      : nothing}
                <button class="btn start" @click=${this.#start}>${failed ? t('Retry') : t('Start')}</button>
            </div>
        </div>`;
    }

    #start() {
        this.dispatchEvent(
            new CustomEvent('start-webxdc', { detail: { attachment: this.attachment }, bubbles: true, composed: true }),
        );
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-webxdc-card': AimWebxdcCard;
    }
}
