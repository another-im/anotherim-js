import { css, html, nothing, type TemplateResult } from 'lit';

/** An unread count in words: the number, 99+ above 99. */
export const countText = (n: number): string => (n > 99 ? '99+' : String(n));

/** The unread pill: n as countText says it, or `text` in its place (an @). */
export function badge(n: number, o: { cls?: string; label?: string; title?: string; text?: string } = {}): TemplateResult {
    return html`<span class="badge${o.cls ? ` ${o.cls}` : ''}" aria-label=${o.label || nothing} title=${o.title || nothing}>${o.text ?? countText(n)}</span>`;
}

/** badge's look: a disc as the avatar is, 18 px, two digits widen it into a pill; a mention's in the negative, a muted chat's quiet. */
export const badgeStyles = css`
    .badge {
        flex: none;
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 999px;
        background: var(--accent-fill);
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

    .badge--muted {
        background: var(--text-dim);
        opacity: 0.7;
    }
`;
