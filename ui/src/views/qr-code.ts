import { LitElement, css, html, nothing, svg } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { Ecc, QrCode } from '../vendor/qrcodegen.js';

/**
 * A QR code as inline SVG: `InviteCode::qrSvg`, the same library and the same
 * drawing -- one `h1v1h-1z` square per dark module on a white field, a
 * four-module quiet zone, crisp edges so a scaled code stays sharp.
 *
 * Always black on white whatever the palette: a scanner is looking for dark
 * on light, and a themed code would be one some phones cannot read.
 */
@customElement('aim-qr-code')
export class AimQrCode extends LitElement {
    static override styles = css`
        :host {
            display: block;
        }

        svg {
            display: block;
            width: 100%;
            height: 100%;
        }
    `;

    @property({ type: String }) value = '';

    /** Quiet-zone width in modules; the standard asks for four. */
    @property({ type: Number }) border = 4;

    override render() {
        if (!this.value) return nothing;
        const d = qrPath(this.value, this.border);
        const total = d.size + this.border * 2;
        return html`<svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 ${total} ${total}"
            shape-rendering="crispEdges"
            role="img"
            aria-label=${t('QR code')}
        >
            ${svg`<rect width="100%" height="100%" fill="#ffffff"></rect><path d=${d.path} fill="#000000"></path>`}
        </svg>`;
    }
}

/** The dark modules of `text`'s code as one path, and the code's size in modules. */
export function qrPath(text: string, border = 4): { size: number; path: string } {
    const qr = QrCode.encodeText(text, Ecc.MEDIUM);
    let path = '';
    for (let y = 0; y < qr.size; y++) {
        for (let x = 0; x < qr.size; x++) {
            if (qr.getModule(x, y)) path += `M${x + border},${y + border}h1v1h-1z `;
        }
    }
    return { size: qr.size, path };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-qr-code': AimQrCode;
    }
}
