import { css, svg, type SVGTemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import type { Message } from '../protocol/model.js';
import type { OmemoDevice } from '../state/omemo.js';
import { fingerprintGroups } from './fingerprint.js';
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
 * for OMEMO 2, an outline for OMEMO 0.3 alone. A message that went in both
 * -- our own, in its double envelope -- is OMEMO 2's solid: the half-filled
 * shield it had was only ever on our own rows (the user, 2026-10-25:
 * "'dual envelope mode' icon now makes no sense because it is shown only
 * in our messages"). A mark on the filled part is cut out of it in
 * `--shield-cut`, the colour of what the shield sits on (the bubble, the
 * header), which each user sets.
 */

/** What we make of the keys: verified, trusted without checking, or refused. */
export type ShieldTrust = 'verified' | 'unchecked' | 'refused';

/** The OMEMO version as the fill: OMEMO 2 (alone or with 0.3), or OMEMO 0.3 alone. */
export type ShieldFill = 'solid' | 'outline';

const SHIELD = (icons.shield[0] as ['path', { d: string }])[1].d;

/** Lucide's marks for shield-check, shield-alert and shield-x. */
const MARKS: Record<ShieldTrust, string[]> = {
    verified: ['m9 12 2 2 4-4'],
    unchecked: ['M12 8v4', 'M12 16h.01'],
    refused: ['m14.5 9.5-5 5', 'm9.5 9.5 5 5'],
};

/** From libtacky's profiles (`v2`, `legacy`): 0.3 alone is the outline, anything with OMEMO 2 (or none known) solid. */
export function shieldFill(profiles: readonly string[] | undefined): ShieldFill {
    const v2 = profiles?.includes('v2') ?? false;
    const legacy = profiles?.includes('legacy') ?? false;
    return legacy && !v2 ? 'outline' : 'solid';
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
 * An OMEMO row's shield from how its key stands in the chat's trust list
 * (`trusted`, `verified`, `undecided`, `untrusted`, `compromised`; "" when
 * the list does not hold it): refused only for a key the user refused, or
 * one whose identity changed. An undecided key is unchecked, the shield
 * that offers Trust and Refuse, even where libtacky's `untrusted_sender`
 * holds it (blind trust off, or another device of that contact verified,
 * so nothing is sent to it): no decision is not a refusal (the user,
 * 2026-10-25: "I set one as 'Trusted' and second device automatically
 * became 'untrusted' in chat. but in encryption list - it is undecided").
 * The list is the one source the Encryption page reads too, and it is
 * followed, so the bubble turns as the trust does, either way.
 */
export function incomingTrust(detail: string): ShieldTrust {
    switch (detail) {
        case 'verified':
            return 'verified';
        case 'untrusted':
        case 'compromised':
            return 'refused';
        default:
            return 'unchecked';
    }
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

/** The shield itself: `<svg class="shield shield--{trust} shield--{fill}">`, in currentColor. */
export function shield(trust: ShieldTrust, fill: ShieldFill, size = 16): SVGTemplateResult {
    const marks = MARKS[trust];
    const sw = strokeFor(size);
    // The cut colour is a custom property, which a presentation attribute
    // does not resolve: it goes in as a style.
    const mark = (stroke: string) => svg`<g style=${`stroke: ${stroke}`}>${marks.map((d) => svg`<path d=${d}></path>`)}</g>`;
    let body: SVGTemplateResult;
    // The shield's own edge in `--shield-edge`: Day's a darker shade of the
    // trust colour, so an amber or accent shield keeps its outline on a light
    // bubble (the user, 2026-10-12); Night's is the colour itself.
    const edge = 'stroke: var(--shield-edge, currentColor)';
    if (fill === 'solid') {
        body = svg`<path d=${SHIELD} fill="currentColor" style=${edge}></path>${mark('var(--shield-cut, var(--surface))')}`;
    } else {
        body = svg`<path d=${SHIELD} style=${edge}></path>${mark('currentColor')}`;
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

const EYE = (icons.eye[0] as ['path', { d: string }])[1].d;

/**
 * The read eye, drawn as the shield is (the user, 2026-10-25: "color and
 * shape is the same as omemo shield"): Lucide's eye filled in
 * currentColor, its own edge in `--shield-edge`, the pupil cut out of the
 * fill in `--shield-cut`, at the shield's size and stroke. What colour it
 * is, its place says (message-row.ts `.read-eye`).
 */
export function readEye(size = 16): SVGTemplateResult {
    return svg`<svg
        class="eye"
        data-icon="eye"
        width=${size}
        height=${size}
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
        fill="none"
        stroke="currentColor"
        stroke-width=${strokeFor(size)}
        stroke-linecap="round"
        stroke-linejoin="round"
    ><path d=${EYE} fill="currentColor" style="stroke: var(--shield-edge, currentColor)"></path><circle cx="12" cy="12" r="3" style="stroke: var(--shield-cut, var(--surface))"></circle></svg>`;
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
 * The device a row came from, by name, for the shield's title (the user,
 * 2026-10-25: "maybe better 'another.im (Js) · Verified (OMEMO 2)' or 'key
 * fprint/id · Blind trusted (Legacy OMEMO)'"): its published name, else
 * "Device <id>"; a key no listed device holds, or any key while no list
 * has been read, by its short fingerprint (the first group of eight).
 * Our own row is "This device" when it has no `sender_fp` (sent from
 * here), else looked up in the account's own list (`mine`); an incoming
 * one in the chat's (`theirs`). "" for a row of no OMEMO, or an incoming
 * one with no key named.
 */
export function senderDevice(m: Message, theirs: DeviceList | null, mine: DeviceList | null): string {
    if (m.encryption !== 'omemo') return '';
    const fp = m.sender_fp ?? '';
    if (m.is_outgoing && !fp) return t('This device');
    if (!fp) return '';
    const d = (m.is_outgoing ? mine : theirs)?.byFingerprint(fp);
    if (!d) return fingerprintGroups(fp)[0] ?? '';
    return d.label || t('Device {id}', { id: d.device });
}

/**
 * The trust of the key behind a row, as a word for its shield's title, from
 * the shield's trust and what the chat view looked up (`senderTrust`:
 * `verified`, `trusted`, `undecided`, `untrusted`, `compromised`): Verified,
 * Trusted without checking, Undecided, Refused, Compromised.
 */
export function shieldTrustWord(trust: ShieldTrust, detail = ''): string {
    switch (trust) {
        case 'verified':
            return t('Verified');
        case 'refused':
            return detail === 'compromised' ? t('Compromised') : t('Refused');
        default:
            return detail === 'undecided' ? t('Undecided') : t('Trusted without checking');
    }
}

/** The version in the title's brackets: OMEMO 2 whenever it is one of them, legacy OMEMO alone, "" for none known. */
function titleVersion(profiles: readonly string[] | undefined): string {
    if (profiles?.includes('v2')) return t('OMEMO 2');
    if (profiles?.includes('legacy')) return t('legacy OMEMO');
    return '';
}

/**
 * A message's shield in one line: who, then how far trusted, then the
 * version -- "another.im (Js) · Verified (OMEMO 2)", "a1b2c3d4 · Trusted
 * without checking (legacy OMEMO)". `who` is the sending device for an
 * incoming row, "Their devices" for our own (whose trust is that of the
 * devices it went to); with no device known the line starts at the trust.
 */
export function shieldTitle(who: string, word: string, profiles: readonly string[] | undefined): string {
    const version = titleVersion(profiles);
    const what = version ? t('{trust} ({version})', { trust: word, version }) : word;
    return who ? t('{device} · {trust}', { device: who, trust: what }) : what;
}

/*
 * Matrix (matrix-e2ee-design.md §3.4, §5): the same shield in the same
 * colours, by a Matrix device's trust -- `verified` the check on the
 * accent, `unverified` (keys shared to it and its messages read, Element's
 * grey shield) the uncoloured "!" of a key trusted without checking,
 * `blocked` the refused "x". There is one Matrix version, so the fill
 * says the trust's strength instead: solid for verified, an outline
 * otherwise; a chat's `mixed` (some devices verified, some not) is the
 * outline "!".
 */

/** A Matrix device's or chat's trust (`MatrixTrust`, `MatrixChatTrust`) as the shield's mark. */
export function matrixShieldTrust(trust: string): ShieldTrust {
    switch (trust) {
        case 'verified':
            return 'verified';
        case 'blocked':
            return 'refused';
        default:
            return 'unchecked';
    }
}

/** Solid for verified, an outline for the rest. */
export function matrixShieldFill(trust: string): ShieldFill {
    return trust === 'verified' ? 'solid' : 'outline';
}

/** A Matrix chat's trust spelled out, for the padlock's title: "Matrix · every device verified". */
export function matrixShieldLabel(trust: string): string {
    switch (trust) {
        case 'verified':
            return t('Matrix · every device verified');
        case 'mixed':
            return t('Matrix · some devices not verified');
        case 'blocked':
            return t('Matrix · a device you blocked');
        default:
            return t('Matrix · devices not verified');
    }
}

/** A Matrix row's shield in one line: "Bob's phone · Not verified (Matrix)". */
export function matrixShieldTitle(who: string, word: string): string {
    const what = t('{trust} ({version})', { trust: word, version: 'Matrix' });
    return who ? t('{device} · {trust}', { device: who, trust: what }) : what;
}
