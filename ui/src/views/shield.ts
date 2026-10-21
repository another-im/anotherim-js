import { css, svg, type SVGTemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import type { Message } from '../protocol/model.js';
import type { OmemoDevice } from '../state/omemo.js';
import { fingerprintGroups } from './fingerprint.js';
import { trustWord } from './trust-list.js';
import { icons } from './icons.js';
import { strokeFor } from './icon.js';

/*
 * The encryption mark: a shield, as agreed with the user on 2026-10-12
 * (the reference drawing, shields.svg): Lucide's `shield` with its own
 * marks inside, drawn at 16px in a message's meta line (the user: "16px
 * will be better") and at the tools' size as the chat header's button.
 *
 * The mark is the trust: a check for a key the user verified (the accent),
 * "!" for one trusted without checking (uncoloured, the colour of what it
 * sits in: the meta line's dim, the header's tools; the user, 2026-10-12:
 * "plain, uncolored" in place of the warning's amber), "x" for a
 * key the user refused (--negative). The fill is the OMEMO version: solid
 * for OMEMO 2, an outline for OMEMO 0.3 alone, and for both -- our own
 * message in its double envelope -- filled to a level line across the
 * shield, 14 units down the 24 (`LEVEL`), outlined below it. Split level
 * rather than down the middle so the "!" keeps both its parts at 16px: its
 * bar is in the filled part, its dot under the line, where a vertical
 * split would have cut the dot in two (the coordinator's ask). A mark on
 * the filled part is cut out of it in `--shield-cut`, the colour of what
 * the shield sits on (the bubble, the header), which each user sets.
 */

/** What we make of the keys: verified, trusted without checking, or refused. */
export type ShieldTrust = 'verified' | 'unchecked' | 'refused';

/** The OMEMO version as the fill: OMEMO 2, OMEMO 0.3 alone, or both. */
export type ShieldFill = 'solid' | 'outline' | 'half';

/** Where the half-filled shield's fill ends, in the 24-unit grid. */
const LEVEL = 14;

const SHIELD = (icons.shield[0] as ['path', { d: string }])[1].d;

/** Lucide's marks for shield-check, shield-alert and shield-x. */
const MARKS: Record<ShieldTrust, string[]> = {
    verified: ['m9 12 2 2 4-4'],
    unchecked: ['M12 8v4', 'M12 16h.01'],
    refused: ['m14.5 9.5-5 5', 'm9.5 9.5 5 5'],
};

/** From libtacky's profiles (`v2`, `legacy`): both is half, 0.3 alone the outline, else solid. */
export function shieldFill(profiles: readonly string[] | undefined): ShieldFill {
    const v2 = profiles?.includes('v2') ?? false;
    const legacy = profiles?.includes('legacy') ?? false;
    if (v2 && legacy) return 'half';
    if (legacy) return 'outline';
    return 'solid';
}

/** The version in words for the label; "OMEMO" when none is known. */
function versionWords(profiles: readonly string[] | undefined): string {
    const v2 = profiles?.includes('v2') ?? false;
    const legacy = profiles?.includes('legacy') ?? false;
    if (v2 && legacy) return t('OMEMO 2 and 0.3');
    if (v2) return t('OMEMO 2');
    if (legacy) return t('OMEMO 0.3');
    return 'OMEMO';
}

function trustWords(trust: ShieldTrust): string {
    switch (trust) {
        case 'verified':
            return t('keys verified');
        case 'refused':
            return t('a key you refused');
        default:
            return t('keys trusted without checking');
    }
}

/** The shield spelled out: "OMEMO 2 and 0.3 · keys trusted without checking". */
export function shieldLabel(trust: ShieldTrust, profiles: readonly string[] | undefined): string {
    return t('{version} · {trust}', { version: versionWords(profiles), trust: trustWords(trust) });
}

/**
 * Our own message's trust: verified when every device it was encrypted to
 * -- the subject's active devices we trust, and with blind trust on the
 * undecided ones too -- has a key the user verified, else trusted without
 * checking. Never refused: a refused key gets nothing.
 */
export function outgoingTrust(rows: readonly OmemoDevice[], blind = false): ShieldTrust {
    const to = rows.filter((d) => d.active && (d.trust === 'trusted' || (blind && d.trust === 'undecided')));
    return to.length > 0 && to.every((d) => d.verified) ? 'verified' : 'unchecked';
}

/**
 * A chat's trust, for the header's shield: the weakest of its active
 * devices -- refused if any is untrusted or compromised, verified only if
 * every one is verified, else trusted without checking.
 */
export function chatTrust(rows: readonly OmemoDevice[]): ShieldTrust {
    const active = rows.filter((d) => d.active);
    if (active.some((d) => d.trust === 'untrusted' || d.trust === 'compromised')) return 'refused';
    if (active.length > 0 && active.every((d) => d.trust === 'trusted' && d.verified)) return 'verified';
    return 'unchecked';
}

let clips = 0;

/** The shield itself: `<svg class="shield shield--{trust} shield--{fill}">`, in currentColor. */
export function shield(trust: ShieldTrust, fill: ShieldFill, size = 16): SVGTemplateResult {
    const marks = MARKS[trust];
    const sw = strokeFor(size);
    // The cut colour is a custom property, which a presentation attribute
    // does not resolve: it goes in as a style.
    const mark = (stroke: string, clip = '') =>
        svg`<g style=${`stroke: ${stroke}`} clip-path=${clip ? `url(#${clip})` : 'none'}>${marks.map((d) => svg`<path d=${d}></path>`)}</g>`;
    let body: SVGTemplateResult;
    // The shield's own edge in `--shield-edge`: Day's a darker shade of the
    // trust colour, so an amber or accent shield keeps its outline on a light
    // bubble (the user, 2026-10-12); Night's is the colour itself.
    const edge = 'stroke: var(--shield-edge, currentColor)';
    if (fill === 'solid') {
        body = svg`<path d=${SHIELD} fill="currentColor" style=${edge}></path>${mark('var(--shield-cut, var(--surface))')}`;
    } else if (fill === 'outline') {
        body = svg`<path d=${SHIELD} style=${edge}></path>${mark('currentColor')}`;
    } else {
        const id = `shield-clip-${++clips}`;
        body = svg`<clipPath id=${`${id}-a`}><rect x="0" y="0" width="24" height=${LEVEL}></rect></clipPath>
            <clipPath id=${`${id}-b`}><rect x="0" y=${LEVEL} width="24" height=${24 - LEVEL}></rect></clipPath>
            <path d=${SHIELD} fill="currentColor" clip-path=${`url(#${id}-a)`}></path>
            <path d=${SHIELD} style=${edge}></path>
            ${mark('var(--shield-cut, var(--surface))', `${id}-a`)}${mark('currentColor', `${id}-b`)}`;
    }
    return svg`<svg
        class="shield shield--${trust} shield--${fill}"
        data-trust=${trust}
        data-fill=${fill}
        width=${size}
        height=${size}
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
        fill="none"
        stroke="currentColor"
        stroke-width=${sw}
        stroke-linecap="round"
        stroke-linejoin="round"
    >${body}</svg>`;
}

/** The trust colours, for any view that draws a shield; an unchecked one has none of its own. */
export const shieldStyles = css`
    .shield--verified {
        color: var(--accent);
    }

    .shield--refused {
        color: var(--negative);
    }
`;

/** What `senderDevice` needs of a trust list (`OmemoDevices`): its rows and the lookup by key. */
export interface DeviceList {
    readonly rows: readonly OmemoDevice[];
    byFingerprint(fingerprint: string): OmemoDevice | undefined;
}

/**
 * The shield's second line: the device a row came from, by its published
 * name, else "Device <id>", with its trust as the keys views word it.
 * Our own row is "This device" when it has no `sender_fp` (sent from
 * here), else looked up in the account's own list (`mine`); an incoming
 * one in the chat's (`theirs`). A key no listed device holds is "Unknown
 * device" with its fingerprint; with no list read yet, the fingerprint
 * alone. "" for a row of no OMEMO, or an incoming one with no key named.
 */
export function senderDevice(m: Message, theirs: DeviceList | null, mine: DeviceList | null): string {
    if (m.encryption !== 'omemo') return '';
    const fp = m.sender_fp ?? '';
    if (m.is_outgoing && !fp) return t('This device');
    if (!fp) return '';
    const list = m.is_outgoing ? mine : theirs;
    const d = list?.byFingerprint(fp);
    const groups = fingerprintGroups(fp).slice(0, 8).join(' ');
    if (!d) return list?.rows.length ? t('Unknown device · {fingerprint}', { fingerprint: groups }) : groups;
    const name = d.label || t('Device {id}', { id: d.device });
    const word = trustWord(d.trust, d.verified);
    return word ? t('{device} · {trust}', { device: name, trust: word }) : name;
}
