import { css, html, nothing, type TemplateResult } from 'lit';
import { formatLocale, t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';

/** The locale's decimal mark, one lookup per locale. */
const decimalMarks = new Map<string, string>();
function decimalMark(locale: string): string {
    let mark = decimalMarks.get(locale);
    if (mark === undefined) {
        try {
            mark = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.';
        } catch {
            mark = '.';
        }
        decimalMarks.set(locale, mark);
    }
    return mark;
}

/** `n / unit` cut (never rounded up) to one decimal below ten, whole from ten on, ".0" dropped. */
function scaled(n: number, unit: number, suffix: string, mark: string): string {
    const tenths = Math.floor((n * 10) / unit);
    if (tenths >= 100 || tenths % 10 === 0) return `${Math.floor(tenths / 10)}${suffix}`;
    return `${Math.floor(tenths / 10)}${mark}${tenths % 10}${suffix}`;
}

/**
 * A count as every badge says it (issue #237, the owner's call of
 * 2026-12-14, as Telegram has it): exact to 999, then 1K, 1.2K .. 9.9K,
 * 10K .. 999K, 1M, 1.2M .. -- cut, never rounded up past the true count,
 * with the locale's decimal mark and a K/M in every language (ru's
 * "1,2 тыс." is too wide for a pill). The exact number goes in the
 * badge's title or accessible name.
 */
export function countText(n: number, locale: string = formatLocale()): string {
    const v = Math.max(0, Math.floor(Number(n) || 0));
    if (v < 1000) return String(v);
    if (v < 1_000_000) return scaled(v, 1000, 'K', decimalMark(locale));
    return scaled(v, 1_000_000, 'M', decimalMark(locale));
}

/** Whether countText shortens n, so the exact number belongs in a title. */
export const countShortened = (n: number): boolean => n >= 1000;

/** `text` for a count of a part (`ChatEntry.unread_more`): "11+". */
export const orMore = (text: string, more = false): string => (more ? `${text}+` : text);

/** The unread pill: n as countText says it (`more`: "11+"), or `text` in its place (an @); a shortened count keeps its exact number in the title. */
export function badge(n: number, o: { cls?: string; label?: string; title?: string; text?: string; more?: boolean } = {}): TemplateResult {
    const exact = o.text === undefined && countShortened(n) ? orMore(String(n), o.more) : undefined;
    return html`<span class="badge${o.cls ? ` ${o.cls}` : ''}" aria-label=${o.label || exact || nothing} title=${o.title || exact || nothing}
        >${o.text ?? orMore(countText(n), o.more)}</span
    >`;
}

/**
 * A chat's unread count, or a set of chats' (docs/ui-primitives.md): the
 * accent's; red with a mention of us; grey when muted, the same grey with a
 * mention or without, the mention then a small "@" of the same grey before
 * the count (the owner, 2026-12-14, as Telegram has it).
 */
export function unreadBadge(n: number, o: { mentions?: boolean; muted?: boolean; label?: string; cls?: string; more?: boolean } = {}): TemplateResult {
    if (o.muted && o.mentions) {
        return html`<span class="badges${o.cls ? ` ${o.cls}` : ''}"
            >${badge(0, { cls: 'badge--muted badge--at', text: '@', title: t('Mentions') })}${badge(n, { cls: 'badge--muted', label: o.label, more: o.more })}</span
        >`;
    }
    const tone = o.mentions ? 'badge--mention' : o.muted ? 'badge--muted' : '';
    return badge(n, { cls: [o.cls, tone].filter(Boolean).join(' '), label: o.label, more: o.more });
}

/** The unread badge without a count: a chat marked unread with nothing new in it; grey when muted. */
export function unreadDot(o: { muted?: boolean; cls?: string } = {}): TemplateResult {
    const said = t('Marked unread');
    return html`<span class=${['badge badge--dot', o.cls, o.muted ? 'badge--muted' : ''].filter(Boolean).join(' ')} role="img" aria-label=${said} title=${said}></span>`;
}

/** What a chat's row shows of its unread: the count, a dot for one marked unread with none (ChatEntry.marked_unread), or nothing. */
export function chatBadge(c: Pick<ChatEntry, 'unread' | 'unread_mentions' | 'unread_more' | 'marked_unread'>, muted: boolean): TemplateResult | typeof nothing {
    if (c.unread) return unreadBadge(c.unread, { mentions: !!c.unread_mentions, muted, more: !!c.unread_more });
    return c.marked_unread ? unreadDot({ muted }) : nothing;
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

    /* No count: in the middle of the place a one-digit count takes. */
    .badge--dot {
        min-width: 10px;
        height: 10px;
        margin: 0 4px;
        padding: 0;
    }

    .badges {
        flex: none;
        display: inline-flex;
        gap: 3px;
    }
`;
