import { LitElement, css, html, svg } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { MtprotoKey } from '../protocol/generated/api.js';
import type { Store } from '../state/store.js';
import { IDENTICON_COLORS, fromB64, identiconCells, mtproto } from '../state/mtproto.js';
import { reason } from '../state/reason.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import './sheet.js';

/**
 * The key of a Telegram secret chat, to compare with the peer's Telegram
 * (design §1.8 and §5): Telegram Android's "Encryption key" screen -- the
 * identicon, 12 x 12 cells in its four blues drawn from the key's hash, the
 * first 32 bytes of the hash as hex, and the five emoji -- with its words.
 * Nothing to toggle: Telegram keeps no trust state, the comparison is the
 * whole of it. Everything is libtacky's (`mtproto fingerprint`) but the
 * drawing.
 */
@customElement('aim-e2e-key-sheet')
export class AimE2eKeySheet extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .key {
                display: grid;
                justify-items: center;
                gap: 14px;
                padding: 4px 0 8px;
            }

            svg.identicon {
                width: min(216px, 60vw);
                height: auto;
                aspect-ratio: 1;
                border-radius: 4px;
                box-shadow: 0 0 0 1px var(--hairline);
                shape-rendering: crispEdges;
            }

            .emoji {
                font-size: 28px;
                letter-spacing: 4px;
                line-height: 1.2;
            }

            .hex {
                margin: 0;
                font-family: var(--font-mono);
                font-size: var(--font-size-small);
                white-space: pre;
                text-align: left;
                color: var(--text-primary);
            }

            .words {
                margin: 0;
                text-align: center;
                color: var(--text-dim);
            }

            .error {
                color: var(--negative);
            }

            .spacer {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The secret chat's JID. */
    @property({ type: String }) chat = '';

    /** The contact's name. */
    @property({ type: String }) name = '';

    @state() private key: MtprotoKey | null = null;

    @state() private error = '';

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = mtproto(this.store).subscribe(() => this.requestUpdate());
        mtproto(this.store)
            .fingerprint(this.acc, this.chat)
            .then(
                (k) => (this.key = k),
                (err: unknown) => (this.error = reason(err)),
            );
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const k = this.key;
        return html`<aim-sheet data-sheet="mtproto-key" heading=${t('Encryption key')}>
            ${k
                ? html`<div class="key">
                      ${identicon(fromB64(k.identicon || k.key_hash))}
                      <div class="emoji" aria-label=${t('The key as emoji')}>${(k.emoji ?? []).join(' ')}</div>
                      <pre class="hex">${k.hex}</pre>
                      <p class="words">
                          ${t("If this image and text match on {name}'s device, end-to-end encryption is guaranteed.", { name: this.name })}
                      </p>
                  </div>`
                : this.error
                  ? html`<p class="error">${this.error}</p>`
                  : html`<p class="words">${t('Working…')}</p>`}
            <span slot="actions" class="spacer"></span>
            <button slot="actions" class="btn dismiss" @click=${this.#close}>${t('Close')}</button>
        </aim-sheet>`;
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

/** The identicon: 144 squares on a 12 x 12 grid, each in the colour its two bits of the hash name. */
export function identicon(hash: Uint8Array) {
    const cells = identiconCells(hash);
    return html`<svg class="identicon" viewBox="0 0 12 12" role="img" aria-label=${t('The key as a picture')}>
        ${cells.map((v, i) => svg`<rect x=${i % 12} y=${Math.floor(i / 12)} width="1" height="1" fill=${IDENTICON_COLORS[v]!} data-v=${v}></rect>`)}
    </svg>`;
}

registerDialog('mtproto-key', { surfaces: ['modal'], width: '380px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const chat = String(props.chat ?? '');
    const row = store.state.chats.find((c) => c.jid === chat);
    return html`<aim-e2e-key-sheet
        .store=${store}
        .acc=${acc}
        .chat=${chat}
        .name=${String(props.name ?? '') || row?.name || chat.split('@')[0] || chat}
    ></aim-e2e-key-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-e2e-key-sheet': AimE2eKeySheet;
    }
}

