import { css, html, type TemplateResult } from 'lit';
import { icon } from './icon.js';
import { lockLabel, lockTone, type SecretKind } from '../state/secret-chat.js';

/**
 * A key's trust as a lock: yellow until verified, blue once verified by an
 * SMP question, green once the user compared the fingerprint (the user,
 * 2026-10-01) -- `--lock-unverified`, `--lock-smp` or `--lock-manual`
 * (styles/theme.css). Where a key's trust is shown: the verification sheets
 * and a Telegram-style chat's Verify. The words say the same for a tooltip
 * and a screen reader, since a colour alone tells nothing to someone who
 * cannot see it.
 */
export function secretLock(trust: string | undefined, size = 14, label = lockLabel(trust)): TemplateResult {
    return html`<span class="secret-lock secret-lock--${lockTone(trust)}" role="img" aria-label=${label} title=${label}
        >${icon('lock', size)}</span
    >`;
}

/**
 * A secret chat's mark, where a room shows its group glyph: after the name
 * on its chat-list row and in the chat's header, before the words of its
 * subtitle and bar. A plain lock in its protocol's colour (the user,
 * 2026-11-04): OTR's green, Telegram's blue (the default accent's) and
 * Matrix's Element green -- `--lock-otr`, `--lock-telegram`,
 * `--lock-matrix`; dim while the chat is not set up yet (`on` false). The
 * protocol's name, the key's trust and the state are in `label`, never on
 * the lock itself.
 */
export function kindLock(kind: SecretKind, size: number, label: string, on = true): TemplateResult {
    const cls = `kind-lock kind-lock--${kind}${on ? '' : ' kind-lock--off'}`;
    // Beside words that say it already, the lock is only drawn (`label` '').
    return label
        ? html`<span class=${cls} data-kind=${kind} role="img" aria-label=${label} title=${label}>${icon('lock', size)}</span>`
        : html`<span class=${cls} data-kind=${kind} aria-hidden="true">${icon('lock', size)}</span>`;
}

export const secretLockStyles = css`
    .secret-lock,
    .kind-lock {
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

    .kind-lock--otr {
        color: var(--lock-otr);
    }

    .kind-lock--telegram {
        color: var(--lock-telegram);
    }

    .kind-lock--matrix {
        color: var(--lock-matrix);
    }

    .kind-lock--off {
        color: var(--text-dim);
    }
`;
