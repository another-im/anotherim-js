import { css, html, nothing } from 'lit';
import type { TemplateResult } from 'lit';
import type { OccupantHat } from '../protocol/model.js';
import { nickHue, tintOfNick } from './tint.js';

/*
 * XEP-0317 hats as Fluux draws them (the user, 2026-11-20: "if fluux
 * already supports hats - backport it too"): a small pill per hat after the
 * name, filled with the hat's colour -- the hue the room gives it, else the
 * XEP-0392 colour of its URI -- at the theme's name lightness (theme.css
 * --nick-l), its words white on Day's and near-black on Night's, so each
 * reads 4.5:1 or better; three at most inline, the rest as `+N` with their
 * titles in its tooltip.
 *
 * A hat's `hue` is a XEP-0392 hue angle (XEP-0317 3.1 "a Hue Angle
 * color"), the angle XEP-0392 draws in HSLuv: the same space as the
 * fallback colour of its URI, so a hue the room gives and the one it would
 * get by itself are told apart by their angle alone (the user, 2026-11-21:
 * "they don't have colors").
 */

/** How many hats a name line shows before `+N`. */
export const HATS_INLINE = 3;

/**
 * The hues a new hat is offered (the Hats sheet's colour row), XEP-0392
 * angles: a red, an orange, a yellow, a green, a teal, a blue, a violet and
 * a pink, apart enough to tell on a name line.
 */
export const HAT_HUES: readonly number[] = [12, 40, 75, 130, 185, 245, 280, 330];

// HSLuv (hsluv.org's reference implementation; libtacky's color.tcl), the
// space XEP-0392 draws its angle in.
const M: readonly (readonly [number, number, number])[] = [
    [3.240969941904521, -1.537383177570093, -0.498610760293],
    [-0.96924363628087, 1.87596750150772, 0.041555057407175],
    [0.055630079696993, -0.20397695888897, 1.056971514242878],
];
const KAPPA = 903.2962962;
const EPSILON = 0.0088564516;
const REF_U = 0.19783000664283;
const REF_V = 0.46831999493879;

function maxChroma(l: number, h: number): number {
    const hrad = (h / 360) * 2 * Math.PI;
    const sub1 = (l + 16) ** 3 / 1560896;
    const sub2 = sub1 > EPSILON ? sub1 : l / KAPPA;
    let best = Number.MAX_VALUE;
    for (const [m1, m2, m3] of M) {
        for (const t of [0, 1]) {
            const top1 = (284517 * m1 - 94839 * m3) * sub2;
            const top2 = (838422 * m3 + 769860 * m2 + 731718 * m1) * l * sub2 - 769860 * t * l;
            const bottom = (632260 * m3 - 126452 * m2) * sub2 + 126452 * t;
            const slope = top1 / bottom;
            const denom = Math.sin(hrad) - slope * Math.cos(hrad);
            if (denom === 0) continue;
            const len = top2 / bottom / denom;
            if (len >= 0 && len < best) best = len;
        }
    }
    return best;
}

/** `#rrggbb` of the HSLuv colour of hue angle `h` at saturation 100 and lightness 50 (XEP-0392's own). */
export function hsluvHex(h: number, s = 100, l = 50): string {
    const c = (maxChroma(l, h) / 100) * s;
    const hrad = (h / 360) * 2 * Math.PI;
    const u = Math.cos(hrad) * c;
    const v = Math.sin(hrad) * c;
    const varU = u / (13 * l) + REF_U;
    const varV = v / (13 * l) + REF_V;
    const y = l <= 8 ? l / KAPPA : ((l + 16) / 116) ** 3;
    const x = -(9 * y * varU) / ((varU - 4) * varV - varU * varV);
    const z = (9 * y - 15 * varV * y - varV * x) / (3 * varV);
    return `#${M.map(([m1, m2, m3]) => {
        const lin = m1 * x + m2 * y + m3 * z;
        const g = lin <= 0.0031308 ? 12.92 * lin : 1.055 * lin ** (1 / 2.4) - 0.055;
        return Math.round(Math.min(1, Math.max(0, g)) * 255)
            .toString(16)
            .padStart(2, '0');
    }).join('')}`;
}

/** A hue angle as the wire may carry it, folded into [0, 360); null for none. */
export function hatAngle(hue: unknown): number | null {
    if (typeof hue !== 'number' || !Number.isFinite(hue)) return null;
    return ((hue % 360) + 360) % 360;
}

/** The OKLCH hue a hue angle is drawn in. */
export function angleHue(angle: number): string {
    return nickHue(hsluvHex(angle));
}

/** The OKLCH hue a hat is drawn in, '' while its colour is on its way. */
export function hatHue(hat: OccupantHat): string {
    const a = hatAngle(hat.hue);
    if (a !== null) return angleHue(a);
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

    /* Filled with the hat's hue at the theme's own name lightness and
       chroma (theme.css --nick-l, --nick-c), its words white where that
       lightness is a Day's (below 60 %) and near-black where it is a
       Night's: 6:1 and 7.9:1 for every hue. */
    @supports (color: oklch(50% 0.1 0)) {
        .hat.hued {
            color: oklch(clamp(15%, calc((60% - var(--nick-l)) * 100), 100%) 0 0);
            background: oklch(var(--nick-l) var(--nick-c) var(--hat-h));
        }
    }
`;
