import { css, html, type TemplateResult } from 'lit';
import { icon } from './icon.js';
import { lockLabel, lockTone } from '../state/secret-chat.js';

/**
 * An OTR secret chat's lock, where a room shows its group glyph: after the
 * name on its chat-list row and in the chat's header (the user, 2026-10-01:
 * "yellow or blue (SMP verified) or green (manually verified) lock instead
 * of 'group chat' indicator"). The colour is the trust in the peer's key --
 * `--lock-unverified`, `--lock-smp` or `--lock-manual` (styles/theme.css)
 * -- and the words say the same for a tooltip and a screen reader, since a
 * colour alone tells nothing to someone who cannot see it. A
 * Telegram-style secret chat wears it too, in its own words (`label`).
 */
export function secretLock(trust: string | undefined, size = 14, label = lockLabel(trust)): TemplateResult {
    return html`<span class="secret-lock secret-lock--${lockTone(trust)}" role="img" aria-label=${label} title=${label}
        >${icon('lock', size)}</span
    >`;
}

export const secretLockStyles = css`
    .secret-lock {
        flex: 0 0 auto;
        display: inline-flex;
    }

    .secret-lock--unverified {
        color: var(--lock-unverified);
    }

    .secret-lock--smp {
        color: var(--lock-smp);
    }

    .secret-lock--manual {
        color: var(--lock-manual);
    }
`;
