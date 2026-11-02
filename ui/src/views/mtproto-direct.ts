import { css, html, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import { mtproto } from '../state/mtproto.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { contribute } from './menus.js';

/*
 * Telegram-style secret chats with an XMPP contact (libtacky's `mtproto`
 * module in its direct mode, urn:tacky:mtproto-direct:0, experimental; the
 * user, 2026-10-26: "Among OTR we can try to add mtproto pfs for test
 * purposes and for lulz - yes, telegram secret chats between two XMPP
 * contacts - why not?"). The chat itself is a Telegram secret chat's row,
 * bar and key sheet (e2e-bar.ts, e2e-key-sheet.ts); what is its own is here:
 * the start entry beside "Start secret chat" (OTR), never automatic, which
 * asks which device through OTR's picker (aim-secret-start, `protocol`
 * mtproto) when there are several; and the "Experimental" badge it wears
 * wherever it is named.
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

/** "Start Telegram-style secret chat (experimental)" on a contact whose device speaks it. */
function startEntry(store: Store, acc: string, jid: string): MenuItem | null {
    if (!mtproto(store).directCapable(acc, jid)) return null;
    return {
        label: t('Start Telegram-style secret chat (experimental)'),
        icon: 'secretChat',
        run: () => void mtproto(store).startDirect(acc, jid),
    };
}

contribute('chat-header', 111, ({ acc, chat }, store) => [startEntry(store, acc, chat.jid)]);
contribute('chat-row', 156, ({ acc, chat }, store) => [startEntry(store, acc, chat.jid)]);
contribute('contact-info', 91, ({ acc, jid, kind }, store) => [kind === 'contact' && startEntry(store, acc, jid)]);
