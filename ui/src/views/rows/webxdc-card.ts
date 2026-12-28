import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { keyOf } from '../../protocol/message-key.js';
import type { Attachment, Message } from '../../protocol/model.js';
import { t } from '../../i18n/index.js';
import { appsOff, xdcSwitch } from '../../state/webxdc-switch.js';
import { appCards, cardKey, type AppCardInfo } from '../../state/webxdc-cards.js';
import { sharedStyles } from '../shared-styles.js';
import { icon } from '../icon.js';
import { shortSize } from '../format.js';
import { cardEvent, cardStyles } from './card-styles.js';
import '../apphost-pane.js';

/**
 * A XEP-0491 app in a message (docs/webxdc.md): its icon and name, what its
 * document and summary say, the last update's line, and Open. An app not
 * here yet offers Download first -- the attachment's own fetch, never
 * started by the card itself -- unless this device has it from elsewhere
 * (state/app-cache.ts, asked once: `app-look`), and nothing runs until the
 * reader taps Open. What the card knows comes from `webxdc describe` through
 * state/webxdc-cards.ts, asked for once the file is here, for this message
 * alone: a message libtacky says is no app of its instance (a later .xdc
 * of the thread, a clear one in an encrypted chat) shows the file's name,
 * one short line, and nothing to open. In a browser tab where apps are
 * switched off (state/webxdc-switch.ts) a button in Open's place says so and
 * leads to the switch.
 */
@customElement('aim-webxdc-card')
export class AimWebxdcCard extends LitElement {
    static override styles = [
        sharedStyles,
        cardStyles,
        css`
            .app-icon {
                width: 40px;
                height: 40px;
                border-radius: 9px;
                object-fit: cover;
                flex: none;
            }
            .glyph {
                border-radius: 9px;
            }
            /* A sentence rather than a word: it may take two lines on a phone. */
            .act.off {
                white-space: normal;
                text-align: start;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;
    @property({ attribute: false }) attachment: Attachment | null = null;
    @property({ type: String }) acc = '';
    @property({ type: String }) chat = '';
    /** The attachment's fetch: '' none, `active`, `done`, `failed`. */
    @property({ type: String }) transfer = '';
    @property({ type: Number }) loaded = 0;
    @property({ type: Number }) total = 0;

    #off: Array<() => void> = [];

    override connectedCallback(): void {
        super.connectedCallback();
        this.#off = [
            appCards.subscribe((key) => {
                if (key === this.#key()) this.requestUpdate();
            }),
            xdcSwitch.subscribe(() => this.requestUpdate()),
        ];
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    #key(): string {
        return cardKey(this.acc, this.chat, this.message?.thread ?? '', keyOf(this.message));
    }

    /** Whether the app's bytes are on this device. */
    #here(): boolean {
        const a = this.attachment;
        if (this.transfer === 'done') return true;
        // Described: from this file, or from another copy of the same app.
        const state = appCards.get(this.#key())?.state;
        if (state && state !== 'away') return true;
        if (a && (a.downloaded === true || a.downloaded === 1)) return true;
        // Our own app before its url: the file is ours, here.
        return !!this.message?.is_outgoing && !a?.url;
    }

    override updated(): void {
        // Once here, the card asks what the app is (once; the cache keeps it).
        if (!this.message) return;
        const state = appCards.get(this.#key())?.state;
        if (this.#here()) {
            if (!state || state === 'away') cardEvent(this, keyOf(this.message), { action: 'app-describe' });
        } else if (!state && this.transfer !== 'active') {
            cardEvent(this, keyOf(this.message), { action: 'app-look' });
        }
    }

    override render() {
        const m = this.message;
        const a = this.attachment;
        if (!m || !a) return nothing;
        const info: AppCardInfo | undefined = appCards.get(this.#key());
        const here = this.#here();
        const none = info?.state === 'none';
        const name = info?.name || a.name.replace(/\.xdc$/i, '') || t('App');
        const lines = [info?.document, info?.summary].filter((x): x is string => !!x);
        const key = keyOf(m);
        return html`<div class="card">
                ${info?.icon ? html`<img class="app-icon" src=${info.icon} alt="" />` : html`<span class="glyph">${icon('apps', 22)}</span>`}
                <div class="what">
                    <span class="title">${name}</span>
                    ${lines.length ? html`<span class="line doc">${lines.join(' · ')}</span>` : nothing}
                    ${info?.info ? html`<span class="line info">${info.info}</span>` : nothing}
                    ${!here ? html`<span class="line">${t('App')} · ${shortSize(a.size)}</span>` : nothing}
                    ${none ? html`<span class="line none">${t('This app cannot be opened here.')}</span>` : nothing}
                    ${info?.error ? html`<span class="line error">${info.error}</span>` : nothing}
                </div>
            </div>
            <div class="actions">
                ${none
                    ? nothing
                    : here
                    ? html`${appsOff() ? html`<button class="act off" type="button" @click=${() => cardEvent(this, key, { action: 'app-open' })}>${icon('settings', 14)}${t('Apps are off in the browser')}</button>` : html`<button
                              class="act open"
                              type="button"
                              ?disabled=${!!info?.opening || info?.state === 'reading'}
                              @click=${() => cardEvent(this, key, { action: 'app-open' })}
                          >
                              ${icon('playArrow', 14)}${info?.opening ? t('Opening…') : t('Open')}
                          </button>`}
                          <button class="act save" type="button" @click=${() => cardEvent(this, key, { action: 'app-save' })}>
                              ${icon('bookmark', 14)}${t('Save app')}
                          </button>`
                    : this.transfer === 'active'
                      ? html`<button class="act" type="button" disabled>
                            ${icon('download', 14)}${this.total ? `${Math.floor((100 * this.loaded) / this.total)} %` : t('Downloading…')}
                        </button>`
                      : html`<button
                            class="act download"
                            type="button"
                            @click=${() => this.dispatchEvent(new CustomEvent('want-load', { bubbles: true, composed: true }))}
                        >
                            ${icon('download', 14)}${this.transfer === 'failed' ? t('Retry') : t('Download')}
                        </button>`}
            </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-webxdc-card': AimWebxdcCard;
    }
}
