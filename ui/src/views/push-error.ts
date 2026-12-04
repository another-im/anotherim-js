/**
 * A failed push registration as the reader sees it (push-errors.ts): the
 * short sentence with what to do, and under Details the raw words, which
 * can be selected and copied for a report.
 */
import { css, html, nothing, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import { copyText } from '../state/clipboard.js';
import type { PushError } from '../state/push-errors.js';

export function pushErrorView(e: PushError | null): TemplateResult | typeof nothing {
    if (!e) return nothing;
    return html`<span class="push-error-text" data-kind=${e.kind} role="alert">${e.text}</span>
        ${e.raw
            ? html`<details class="push-error-raw">
                  <summary>${t('Details')}</summary>
                  <span class="raw">${e.raw}</span>
                  <button type="button" class="btn btn--quiet copy" @click=${() => void copyText(e.raw)}>${t('Copy')}</button>
              </details>`
            : nothing}`;
}

export const pushErrorStyles = css`
    .push-error-text {
        display: block;
        margin-top: 4px;
        color: var(--negative);
        font-size: var(--font-size-small);
        line-height: 1.35;
        overflow-wrap: break-word;
    }

    .push-error-raw {
        display: block;
        margin-top: 4px;
        font-size: var(--font-size-small);
        color: var(--text-dim);
    }

    .push-error-raw summary {
        cursor: pointer;
        width: max-content;
        max-width: 100%;
    }

    .push-error-raw .raw {
        display: block;
        margin-top: 4px;
        font-family: var(--font-mono);
        overflow-wrap: anywhere;
        user-select: text;
        -webkit-user-select: text;
    }

    .push-error-raw .copy {
        margin-top: 4px;
    }
`;
