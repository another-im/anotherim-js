import { css, html, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';

/*
 * Telegram-style secret chats with an XMPP contact (libtacky's `mtproto`
 * module in its direct mode, https://ns.another.im/mtproto-direct/0, experimental; the
 * user, 2026-10-26: "Among OTR we can try to add mtproto pfs for test
 * purposes and for lulz - yes, telegram secret chats between two XMPP
 * contacts - why not?"). The chat itself is a Telegram secret chat's row,
 * bar and key sheet (e2e-bar.ts, e2e-key-sheet.ts); it is started from the
 * one "Start secret chat" (secret-chats.ts: a tap when the contact
 * announces it and not OTR, or its own menu), never automatically, and asks
 * which device through OTR's picker (aim-secret-start, `protocol` mtproto)
 * when there are several. What is its own here is the "Experimental" badge
 * it wears wherever it is named.
 */

/** The "Experimental" pill: on the row, in the header's line, the bar and the sheets. */
export function experimentalBadge(): TemplateResult {
    return html`<span class="exp-badge" title=${t('Experimental: for testing, not for anything that matters yet')}>${t('Experimental')}</span>`;
}

export const experimentalBadgeStyles = css`
    .exp-badge {
        flex: 0 0 auto;
        display: inline-flex;
        align-items: center;
        padding: 0 5px;
        border-radius: 999px;
        border: 1px solid var(--warning);
        color: var(--warning);
        font-size: 10px;
        font-weight: 600;
        line-height: 14px;
        letter-spacing: 0.02em;
        text-transform: uppercase;
        white-space: nowrap;
    }
`;

