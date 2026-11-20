import { css, html, nothing } from 'lit';
import type { TemplateResult } from 'lit';
import type { OccupantHat } from '../protocol/model.js';
import { nickHue, tintOfNick } from './tint.js';

/*
 * XEP-0317 hats as Fluux draws them (the user, 2026-11-20: "if fluux
 * already supports hats - backport it too"): a small pill per hat after the
 * name, in the hat's colour -- the hue the room gives it, else the XEP-0392
 * colour of its URI -- at the theme's name lightness (theme.css --nick-l),
 * so it reads on Day and Night alike; three at most inline, the rest as
 * `+N` with their titles in its tooltip.
 */

/** How many hats a name line shows before `+N`. */
export const HATS_INLINE = 3;

/** `#rrggbb` of the HSL hue `h` at full saturation and half lightness. */
function hueHex(h: number): string {
    const f = (n: number) => {
        const k = (n + h / 30) % 12;
        const v = 0.5 - 0.5 * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return Math.round(v * 255)
            .toString(16)
            .padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

/** The OKLCH hue a hat is drawn in, '' while its colour is on its way. */
export function hatHue(hat: OccupantHat): string {
    if (typeof hat.hue === 'number' && Number.isFinite(hat.hue)) return nickHue(hueHex(((hat.hue % 360) + 360) % 360));
    return nickHue(tintOfNick(hat.uri));
}

/** The pills for `hats`, or nothing when there are none. */
export function hatPills(hats: readonly OccupantHat[] | undefined, max = HATS_INLINE): TemplateResult | typeof nothing {
    const list = (hats ?? []).filter((h) => h && h.title);
    if (!list.length) return nothing;
    const shown = list.slice(0, max);
    const more = list.slice(max);
    return html`<span class="hats"
        >${shown.map((h) => {
            const hue = hatHue(h);
            return html`<span class="hat ${hue ? 'hued' : ''}" style=${hue ? `--hat-h:${hue}` : nothing} title=${h.title}>${h.title}</span>`;
        })}${more.length ? html`<span class="hat more" title=${more.map((h) => h.title).join(', ')}>+${more.length}</span>` : nothing}</span
    >`;
}

/** The pills' look, for the views that draw them. */
export const hatStyles = css`
    /* The hats give way before the name does: a narrow column keeps the nick
       whole and cuts the pills. */
    .hats {
        display: inline-flex;
        flex: 0 1000 auto;
        min-width: 0;
        gap: 4px;
        overflow: hidden;
    }

    .hat {
        flex: 0 1 auto;
        min-width: 2.5em;
        max-width: 12em;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 1px 6px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 600;
        line-height: 16px;
        letter-spacing: normal;
        text-transform: none;
        background: var(--selection);
        color: var(--text-dim);
    }

    /* The hat's hue at the theme's own name lightness and chroma (theme.css
       --nick-l, --nick-c: 4.5:1 on the ground in Day and Night alike), on a
       light wash of itself. */
    @supports (color: oklch(50% 0.1 0)) {
        .hat.hued {
            color: oklch(var(--nick-l) var(--nick-c) var(--hat-h));
            background: color-mix(in oklch, oklch(var(--nick-l) var(--nick-c) var(--hat-h)) 16%, transparent);
        }
    }
`;
