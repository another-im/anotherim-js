import { css, svg, type SVGTemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import type { Message } from '../protocol/model.js';
import type { OmemoDevice } from '../state/omemo.js';
import { keyName } from '../state/device-names.js';
import { fingerprintGroups } from './fingerprint.js';
import { icons } from './icons.js';
import { strokeFor } from './icon.js';

/*
 * The encryption mark: a shield (the reference drawing, shields.svg):
 * Lucide's `shield` with its own marks inside, drawn at 16px in a
 * message's meta line and at the tools' size as the chat header's button.
 *
 * The mark is the trust: a check for a key the user verified (the accent),
 * the same check uncoloured for one the user trusted without verifying it
 * (the new-device prompt's Trust blind), "!" for one nobody decided about,
 * blind trust's or no one's (uncoloured, the colour of what it sits in: the
 * meta line's dim, the header's tools), "x" for a key the user refused
 * (--negative). The fill is the OMEMO version: solid for OMEMO 2, an
 * outline for OMEMO 0.3 alone. A message that went in both -- our own, in
 * its double envelope -- is OMEMO 2's solid. A mark on the filled part is
 * cut out of it in `--shield-cut`, the colour of what the shield sits on
 * (the bubble, the header), which each user sets.
 */

/**
 * What we make of the keys, strongest first: verified (the user trusted this
 * very key), trusted (the user trusted it without verifying it), unchecked
 * (no one decided: undecided, sent to under blind trust or not), refused.
 */
export type ShieldTrust = 'verified' | 'trusted' | 'unchecked' | 'refused';

/** The OMEMO version as the fill: OMEMO 2 (alone or with 0.3), or OMEMO 0.3 alone. */
export type ShieldFill = 'solid' | 'outline';

const SHIELD = (icons.shield[0] as ['path', { d: string }])[1].d;

/** Lucide's marks for shield-check, shield-alert and shield-x. */
const MARKS: Record<ShieldTrust, string[]> = {
    verified: ['m9 12 2 2 4-4'],
    trusted: ['m9 12 2 2 4-4'],
    unchecked: ['M12 8v4', 'M12 16h.01'],
    refused: ['m14.5 9.5-5 5', 'm9.5 9.5 5 5'],
};

/** From libtacky's profiles (`v2`, `legacy`): 0.3 alone is the outline, anything with OMEMO 2 (or none known) solid. */
export function shieldFill(profiles: readonly string[] | undefined): ShieldFill {
    const v2 = profiles?.includes('v2') ?? false;
    const legacy = profiles?.includes('legacy') ?? false;
    return legacy && !v2 ? 'outline' : 'solid';
}

/** What a row's shield names in its brackets: OMEMO's versions, or OpenPGP. */
export function sealProfiles(m: Pick<Message, 'encryption' | 'omemo_profiles'>): readonly string[] | undefined {
    return m.encryption === 'openpgp' ? ['openpgp'] : m.omemo_profiles;
}

/** The version in words for the label; "OMEMO" when none is known. */
function versionWords(profiles: readonly string[] | undefined): string {
    if (profiles?.includes('openpgp')) return t('OpenPGP');
    const v2 = profiles?.includes('v2') ?? false;
    const legacy = profiles?.includes('legacy') ?? false;
    if (v2 && legacy) return t('OMEMO 2 and 0.3');
    if (v2) return t('OMEMO 2');
    if (legacy) return t('OMEMO 0.3');
    return 'OMEMO';
}

function trustWords(trust: ShieldTrust, changed: boolean): string {
    switch (trust) {
        case 'verified':
            return t('keys verified');
        case 'refused':
            return changed ? t('a key that changed') : t('a key you refused');
        case 'trusted':
            return t('keys you trusted');
        default:
            return t('keys trusted without checking');
    }
}

/**
 * The shield spelled out: "OMEMO 2 and 0.3 · keys trusted without checking".
 * `changed`: what makes it refused is a key that changed (`compromised`,
 * `changedOnly`), not one the user refused, and the words say so.
 */
export function shieldLabel(trust: ShieldTrust, profiles: readonly string[] | undefined, changed = false): string {
    return t('{version} · {trust}', { version: versionWords(profiles), trust: trustWords(trust, changed) });
}

/**
 * Whether the active devices of a list that make it refused (`chatTrust`)
 * are all ones whose key changed (`compromised`, which libtacky alone
 * sets) and none one the user refused (`untrusted`): then the header says
 * a key changed, as the key list does, not that the user refused one.
 */
export function changedOnly(rows: readonly OmemoDevice[]): boolean {
    const active = rows.filter((d) => d.active);
    return active.some((d) => d.trust === 'compromised') && !active.some((d) => d.trust === 'untrusted');
}

/**
 * Why an incoming OMEMO row is red, from how its key stands in the trust
 * list (`senderTrust`'s words): `changed` for a device whose key changed
 * (`compromised`: libtacky's, after another key than the pin was claimed
 * for it, by its bundle or a message -- a contact who reset OMEMO or
 * reinstalled; nobody refused it), `refused` for one the user refused
 * (`untrusted`), "" for any other.
 */
export function keyDanger(detail: string): 'refused' | 'changed' | '' {
    if (detail === 'compromised') return 'changed';
    return incomingTrust(detail) === 'refused' ? 'refused' : '';
}

/**
 * A row from a device its sender's list of devices does not name
 * (`unlistedSender`). Only that is known: not that the device was signed out,
 * nor that it was not.
 */
export function unlistedWords(): string {
    return t('Device not confirmed');
}

/** The second line: whose list it is not on, ours for our own row. */
export function unlistedWhy(own: boolean): string {
    return own ? t('It is not on your list of devices.') : t("It is not on the sender's list of devices.");
}

/** A red row's line, by why it is red (`keyDanger`, or `plain` for one in the clear in an encrypted chat). */
export function dangerWords(danger: 'refused' | 'changed' | 'plain'): string {
    switch (danger) {
        case 'refused':
            return t('Sent from a key you refused');
        case 'changed':
            return t('Sent from a device whose key changed');
        default:
            return t('Not encrypted');
    }
}

/**
 * How far one device is trusted, the one rule every shield reads (the
 * chat's trust list, as the Encryption page shows it): verified for a key
 * the user trusted after checking it (`trusted` and `verified`), trusted for
 * one the user trusted without (`trusted` alone: Trust blind), refused for
 * `untrusted` or `compromised`, and unchecked for anything no one decided
 * about -- `undecided`, which is all blind trust ever makes of a device
 * (libtacky encrypts to it without writing a trust), or a row not known.
 */
export function deviceTrust(d: Pick<OmemoDevice, 'trust' | 'verified'>): ShieldTrust {
    switch (d.trust) {
        case 'trusted':
            return d.verified ? 'verified' : 'trusted';
        case 'untrusted':
        case 'compromised':
            return 'refused';
        default:
            return 'unchecked';
    }
}

const RANK: Record<ShieldTrust, number> = { refused: 0, unchecked: 1, trusted: 2, verified: 3 };

/** The weakest of some trusts; `fallback` for none. */
export function weakestTrust(trusts: readonly ShieldTrust[], fallback: ShieldTrust = 'unchecked'): ShieldTrust {
    if (trusts.length === 0) return fallback;
    return trusts.reduce((a, b) => (RANK[b] < RANK[a] ? b : a));
}

/**
 * An OMEMO row's shield from how its key stands in the chat's trust list
 * (`trusted`, `verified`, `undecided`, `untrusted`, `compromised`; "" when
 * the list does not hold it), by `deviceTrust`'s rule: refused only for a
 * key the user refused, or one whose identity changed; a key the user
 * trusted is trusted, verified or not. An undecided key is unchecked, the
 * shield that offers Trust and Refuse, even where libtacky's
 * `untrusted_sender` holds it (blind trust off, or another device of that
 * contact verified, so nothing is sent to it): no decision is not a
 * refusal. The list is the one source the Encryption page reads too,
 * and it is followed, so the bubble turns as the trust does, either way.
 * Our own row hands the weakest of the devices it went to
 * (`outgoingTrust`) in the same words.
 */
export function incomingTrust(detail: string): ShieldTrust {
    if (detail === 'verified') return 'verified';
    return deviceTrust({ trust: detail, verified: false });
}

/**
 * The devices of one trust list a send goes to, as libtacky's `Plan` picks
 * them (`Usable`): active ones with a key, trusted, or undecided while
 * blind trust decides for their JID -- on, and no device of that JID
 * verified. Refused ones get nothing. `skip` names a JID whose rows are
 * not this list's to judge (our own, in a room's list of every member).
 */
export function sentTo(rows: readonly OmemoDevice[], blind: boolean, skip = ''): OmemoDevice[] {
    const verified = new Set(rows.filter((d) => d.trust === 'trusted' && d.verified).map((d) => d.jid ?? ''));
    return rows.filter(
        (d) =>
            d.active &&
            d.fingerprint !== '' &&
            (!skip || d.jid !== skip) &&
            (d.trust === 'trusted' || (d.trust === 'undecided' && blind && !verified.has(d.jid ?? ''))),
    );
}

/**
 * Our own message's trust: the
 * weakest of every device it went to -- the chat's (`theirs`) and our own
 * other devices (`mine`), each by `sentTo` and judged by `deviceTrust` --
 * and, when that is unchecked, the devices that make it so (`weak`), for
 * the shield to name and the menu to offer trusting. Verified when every
 * one is; unchecked when none is known. Never refused: a refused key gets
 * nothing. `from` is the key of the device of ours that sent it, which is
 * not one it went to.
 */
export function outgoingTrust(theirs: readonly OmemoDevice[], mine: readonly OmemoDevice[], blind: boolean, skip = '', from = ''): { trust: ShieldTrust; weak: OmemoDevice[] } {
    const to = [...sentTo(theirs, blind, skip), ...sentTo(mine, blind)].filter((d) => !from || d.fingerprint !== from);
    const trust = weakestTrust(to.map(deviceTrust));
    return { trust, weak: trust === 'unchecked' ? to.filter((d) => deviceTrust(d) === 'unchecked') : [] };
}

/**
 * A chat's trust, for the header's shield, by the same rule: the weakest
 * of its active devices -- refused if any is untrusted or compromised,
 * unchecked if any is undecided, trusted if any the user trusted without
 * verifying, verified only if every one is verified.
 */
export function chatTrust(rows: readonly OmemoDevice[]): ShieldTrust {
    return weakestTrust(rows.filter((d) => d.active).map(deviceTrust));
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
    // bubble; Night's is the colour itself.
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

/**
 * The mark of a row another device of the account handed over
 * (libtacky's `history`, state/history-sync.ts): the shield's outline with no trust mark in
 * it, in the meta line's own colour -- this device decrypted nothing and
 * judged no key, so it shows no trust of its own.
 */
export function handedShield(size = 16): SVGTemplateResult {
    return svg`<svg
        class="shield shield--handed"
        data-trust="handed"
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
    ><path d=${SHIELD}></path></svg>`;
}

const EYE = (icons.eye[0] as ['path', { d: string }])[1].d;

/**
 * The meta line's marks at 0.9's size (the owner, 2026-12-16: "take the 0.9
 * shield and eye as they were"): both 16px, on the time's figures' middle.
 */
export const META_SHIELD = 16;
export const META_EYE = 16;

/**
 * The read eye, 0.9's drawing (the owner, 2026-12-16: "the eye as it was in
 * v0.9.11"): Lucide's eye filled in currentColor, its own edge in
 * `--shield-edge`, the pupil cut out of the fill in `--shield-cut`, at the
 * shield's size and stroke. What colour it is, its place says
 * (message-row.ts `.read-eye`).
 */
export function readEye(size = META_EYE): SVGTemplateResult {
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
 * The device a row came from, by name, for the shield's title: `named`
 * (state/device-names.ts keyName: its published name, else its client or
 * resource, else "Device <id>"); a key no listed device holds, or any key while no list
 * has been read, by its short fingerprint (the first group of eight).
 * Our own row is "This device" when it has no `sender_fp` (sent from
 * here), else looked up in the account's own list (`mine`); an incoming
 * one in the chat's (`theirs`). "" for a row of no OMEMO, or an incoming
 * one with no key named, or one another device handed over (`transferred_from`).
 */
export function senderDevice(
    m: Message,
    theirs: DeviceList | null,
    mine: DeviceList | null,
    named: (d: OmemoDevice) => string = (d) => keyName(null, '', '', d),
): string {
    if (m.encryption !== 'omemo' || m.transferred_from) return '';
    const fp = m.sender_fp ?? '';
    if (m.is_outgoing && !fp) return t('This device');
    if (!fp) return '';
    const d = (m.is_outgoing ? mine : theirs)?.byFingerprint(fp);
    if (!d) return fingerprintGroups(fp)[0] ?? '';
    return named(d);
}

/**
 * The trust of the key behind a row, as a word for its shield's title, from
 * the shield's trust and what the chat view looked up (`senderTrust`:
 * `verified`, `trusted`, `undecided`, `untrusted`, `compromised`): Verified,
 * Trusted, not verified (as the Encryption page says it), Undecided,
 * Refused, Compromised; an unchecked one with nothing looked up is Trusted
 * without checking.
 */
export function shieldTrustWord(trust: ShieldTrust, detail = ''): string {
    switch (trust) {
        case 'verified':
            return t('Verified');
        case 'trusted':
            return t('Trusted, not verified');
        case 'refused':
            return detail === 'compromised' ? t('Compromised') : t('Refused');
        default:
            if (detail === 'unlisted') return unlistedWords();
            return detail === 'undecided' ? t('Undecided') : t('Trusted without checking');
    }
}

/** The version in the title's brackets: OMEMO 2 whenever it is one of them, legacy OMEMO alone, "" for none known. */
function titleVersion(profiles: readonly string[] | undefined): string {
    if (profiles?.includes('openpgp')) return t('OpenPGP');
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
        case 'untrusted':
            return 'refused';
        default:
            return 'unchecked';
    }
}

/** Solid for verified, an outline for the rest. */
export function matrixShieldFill(trust: string): ShieldFill {
    return trust === 'verified' ? 'solid' : 'outline';
}

/** A Megolm chat's trust spelled out, for the padlock's title: "Megolm · every device verified". */
export function matrixShieldLabel(trust: string): string {
    switch (trust) {
        case 'verified':
            return t('Megolm · every device verified');
        case 'mixed':
            return t('Megolm · some devices not verified');
        case 'blocked':
            return t('Megolm · a device you blocked');
        default:
            return t('Megolm · devices not verified');
    }
}

/** A Megolm row's shield in one line: "Bob's phone · Not verified (Megolm)". */
export function matrixShieldTitle(who: string, word: string): string {
    const what = t('{trust} ({version})', { trust: word, version: 'Megolm' });
    return who ? t('{device} · {trust}', { device: who, trust: what }) : what;
}
