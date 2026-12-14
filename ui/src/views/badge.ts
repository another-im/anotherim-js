import { css, html, nothing, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';

/** An unread count in words: the number, 99+ above 99. */
export const countText = (n: number): string => (n > 99 ? '99+' : String(n));

/** The unread pill: n as countText says it, or `text` in its place (an @). */
export function badge(n: number, o: { cls?: string; label?: string; title?: string; text?: string } = {}): TemplateResult {
    return html`<span class="badge${o.cls ? ` ${o.cls}` : ''}" aria-label=${o.label || nothing} title=${o.title || nothing}>${o.text ?? countText(n)}</span>`;
}

/**
 * A chat's unread count, or a set of chats' (docs/ui-primitives.md): the
 * accent's; red with a mention of us; grey when muted, the same grey with a
 * mention or without, the mention then a small "@" of the same grey before
 * the count (the owner, 2026-12-14, as Telegram has it).
 */
export function unreadBadge(n: number, o: { mentions?: boolean; muted?: boolean; label?: string; cls?: string } = {}): TemplateResult {
    if (o.muted && o.mentions) {
        return html`<span class="badges${o.cls ? ` ${o.cls}` : ''}"
            >${badge(0, { cls: 'badge--muted badge--at', text: '@', title: t('Mentions') })}${badge(n, { cls: 'badge--muted', label: o.label })}</span
        >`;
    }
    const tone = o.mentions ? 'badge--mention' : o.muted ? 'badge--muted' : '';
    return badge(n, { cls: [o.cls, tone].filter(Boolean).join(' '), label: o.label });
}

/** A muted count's grey, one definition for every badge (the chat list, the rail, the feed's arrows). */
export const mutedBadge = css`
    /* The kit's muted counter: the second hairline's grey, the words' own colour. */
    .badge.badge--muted {
        background-color: var(--hairline2);
        color: var(--text-primary);
    }
`;

/** badge's look: a disc as the avatar is, 18 px, two digits widen it into a pill; a mention's in the negative, a muted chat's quiet. */
export const badgeStyles = css`
    .badge {
        flex: none;
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 999px;
        background-color: var(--accent-fill);
        background-image: linear-gradient(rgb(255 255 255 / calc(var(--fx) * 8%)), transparent);
        color: var(--text-on-accent);
        font-size: var(--font-size-tiny);
        font-weight: 700;
        line-height: 1;
        display: grid;
        place-items: center;
    }

    .badge--mention {
        background: var(--negative);
        color: var(--text-on-negative);
    }

    ${mutedBadge}

    .badges {
        flex: none;
        display: inline-flex;
        gap: 3px;
    }
`;
