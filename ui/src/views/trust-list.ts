import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { omemoDevices, settable, trustLevel, type OmemoDevice, type TrustLevel } from '../state/omemo.js';
import type { KeyList } from '../state/key-list.js';
import { deviceActivity, lastSeen, unusedFor } from './format.js';
import { icon, type IconName } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { below } from './menus.js';
import { refusedAs } from '../state/reason.js';
import { deviceId, deviceName as readableName, deviceNames } from '../state/device-names.js';
import { ownVerify } from '../state/own-verify.js';
import './fingerprint.js';
import { settingsStyles, toggleRow } from './settings-rows.js';

/**
 * The shield a device wears for its trust: the ticked one for a key the user
 * verified, the plain one for a key trusted blindly, yellow and red for the rest.
 */
export function shieldFor(trust: string, verified = true): IconName {
    switch (trust) {
        case 'trusted':
            return verified ? 'shieldCheck' : 'shield';
        case 'undecided':
            return 'shieldQuestion';
        case 'untrusted':
        case 'compromised':
            return 'shieldCross';
        default:
            return 'shield';
    }
}

/** The trust word at a key's row's end: Verified, Accepted (trusted, not checked), Undecided, Not trusted, Compromised. */
export function trustWord(trust: string, verified = true): string {
    switch (trust) {
        case 'trusted':
            return verified ? t('Verified') : t('Accepted');
        case 'undecided':
            return t('Undecided');
        case 'untrusted':
            return t('Not trusted');
        case 'compromised':
            return t('Key changed');
        default:
            return '';
    }
}

/**
 * The versions a key speaks, as the row's third word: "Both" for OMEMO 2
 * and 0.3, "OMEMO 0.9" for OMEMO 2 alone (XEP-0384 0.9), "OMEMO 0.3
 * (axolotl)" for the old one alone, "" when not known.
 */
export function modeWord(profiles: readonly string[]): string {
    const v2 = profiles.includes('v2');
    const legacy = profiles.includes('legacy');
    if (v2 && legacy) return t('Both');
    if (v2) return t('OMEMO 0.9');
    if (legacy) return t('OMEMO 0.3 (axolotl)');
    return '';
}

/**
 * The trust menu's three entries (no "Undecided": the menu is the
 * decision): Verified, Accepted, Not trusted, the one
 * `current` ticked. `pick` gets the level chosen. `only`: Not trusted
 * alone (our own devices, which nothing here trusts but the verify window).
 * `sealed`: an OpenPGP key's, which has no Accepted.
 */
export function trustMenuItems(current: TrustLevel | '', pick: (level: TrustLevel) => void, only = false, sealed = false): MenuItem[] {
    const items: MenuItem[] = [
        { label: t('Verified'), subtitle: t('checked by you'), icon: 'shieldCheck', checked: current === 'verified', run: () => pick('verified') },
        { label: t('Accepted'), subtitle: t('trusted, not checked'), icon: 'shield', checked: current === 'accepted', run: () => pick('accepted') },
        { label: t('Not trusted'), icon: 'shieldCross', checked: current === 'untrusted', run: () => pick('untrusted') },
    ];
    if (sealed) items.splice(1, 1);
    return only ? items.slice(-1) : items;
}

/**
 * The menu of a device of our own (the owner's ruling of 2026-12-12: our
 * own devices are trusted through the verify window alone, libtacky
 * refusing `omemo trust -state trusted` and `accept_identity` for them):
 * Verify -- the window, device-verify.ts; for a key changed too, which
 * libtacky pins anew at `verify start` -- unless it is verified and kept
 * its key, and Decline (`untrusted`) unless refused already or
 * compromised (which only a new verification leaves).
 */
export function ownTrustMenuItems(store: Store, d: KeyList, row: OmemoDevice): MenuItem[] {
    const items: MenuItem[] = [];
    if (trustLevel(row) !== 'verified' || row.trust === 'compromised' || row.newFingerprint !== '') {
        items.push({ label: t('Verify'), icon: 'shieldCheck', run: () => void ownVerify(store).start(d.acc, row.device) });
    }
    if (row.trust !== 'untrusted' && row.trust !== 'compromised') {
        items.push({ label: t('Decline'), icon: 'shieldCross', danger: true, run: () => d.trustKey(row.fingerprint, 'untrusted') });
    }
    return items;
}

/**
 * A key's trust as the OMEMO keys window's rows end in it, shared with My
 * profile's sessions (own-sessions.ts): the word and its shield, in the
 * trust's colour.
 */
export const trustControlStyles = css`
    .trust {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 30px;
        padding: 0 2px 0 4px;
        border-radius: var(--radius-control);
        font-weight: 600;
        color: var(--text-primary);
        white-space: nowrap;
    }

    .trust svg {
        flex: none;
        color: var(--text-dim);
    }

    button.trust:hover {
        background: var(--menu-hover);
    }

    .trust.verified {
        color: var(--positive);
    }

    .trust.undecided {
        color: var(--warning);
    }

    .trust.untrusted,
    .trust.compromised {
        color: var(--negative);
    }

    .trust.plain {
        font-weight: 400;
        color: var(--text-dim);
    }
`;

/**
 * The app's menu, under `from` and its right edge at `from`'s, or above
 * it for a row near the window's bottom edge (the overlays keep it on
 * screen, never over its own button).
 */
function openMenu(store: Store, from: HTMLElement, items: MenuItem[], title?: string) {
    store.ui.menu({ ...below(from, { end: true }), items, ...(title ? { title } : {}) });
}

/** A key as the OMEMO keys window names it: its published name (else its resource, state/device-names.ts) and its id. */
export function deviceName(row: Pick<OmemoDevice, 'label' | 'device' | 'resource' | 'keyId'>): string {
    return `${readableName({ label: row.label, resource: row.resource ?? '' }) || t('Unnamed device')} #${row.keyId ?? row.device}`;
}

/**
 * A key's trust menu, the trust picked going out unless it is the key's
 * already. `named`: titled with the key's name and id, where the row it
 * opens from does not show them (My profile's Sessions), so the reader knows
 * which entry of the OMEMO keys window it marks.
 */
export function openTrustMenu(store: Store, d: KeyList, row: OmemoDevice, from: HTMLElement, named = false) {
    const current = trustLevel(row);
    openMenu(
        store,
        from,
        d.ownRow(row)
            ? ownTrustMenuItems(store, d, row)
            : trustMenuItems(
                  current,
                  (level) => {
                      if (level !== current) d.setLevel(row.device, level);
                  },
                  false,
                  !!d.sealed,
              ),
        named ? deviceName(row) : undefined,
    );
}

/**
 * The trust at a key's row's end: on an active key that can be set, the
 * word and its shield as a button opening the trust menu; a compromised
 * key, one whose key has not arrived and an inactive one show it plainly --
 * an inactive one as "Unused" unless it was refused. A device of our own
 * whose key changed (compromised) has its menu all the same: Verify
 * (`ownTrustMenuItems`). Wants `trustControlStyles`.
 */
export function trustControl(store: Store, d: KeyList, row: OmemoDevice, named = false) {
    if (!row.active) {
        const refused = row.trust === 'untrusted' || row.trust === 'compromised';
        const word = row.state || (row.trust === 'untrusted' ? t('Not trusted') : refused ? trustWord(row.trust) : t('Unused'));
        return html`<span class="trust plain ${refused ? 'refused' : 'unused'}">${word}${icon(refused ? 'shieldCross' : 'schedule', 18)}</span>`;
    }
    const level = trustLevel(row);
    const word = trustWord(row.trust, row.verified);
    const glyph = icon(shieldFor(row.trust, row.verified), 18);
    const tone = level || row.trust;
    const menu = settable(row) || (row.fingerprint !== '' && d.ownRow(row));
    if (!menu) return html`<span class="trust ${tone} ${row.fingerprint ? '' : 'plain'}">${word}${glyph}</span>`;
    return html`<button
        type="button"
        class="trust ${tone}"
        aria-haspopup="menu"
        aria-label=${t('Trust for device {device}: {trust}', { device: deviceName(row), trust: word })}
        @click=${(e: Event) => openTrustMenu(store, d, row, e.currentTarget as HTMLElement, named)}
    >
        ${word}${glyph}
    </button>`;
}

/** Days of silence after which "Remove unused devices…" offers one of our devices. */
export const UNUSED_DAYS = 7;

/** Our own devices, the most recently heard from first and the never seen last; ties by id, so the order holds still. */
export function byActivity(rows: readonly OmemoDevice[]): OmemoDevice[] {
    return [...rows].sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0) || a.device - b.device);
}

/**
 * A set of OMEMO keys and what we make of each, the OMEMO keys window's
 * list (after Gajim's): `TrustList.qml`, with
 * the controller `OmemoDevicesModel` behind it (`state/omemo.ts`). One row
 * per key: its published name (OMEMO 2's label, "Unnamed device" when it
 * has none), its id and the versions it speaks; when it was last seen; its
 * fingerprint, each group in its own colour, copied on a tap; and at the
 * end its trust word, a button opening the trust menu (Verified, Accepted,
 * Not trusted). The inactive keys sit under a fold; "Set all keys…" and
 * "Remove unused keys…" at the foot. The account's own row is a name
 * field with Rename: `omemo set_device_label`. A compromised device -- its
 * key changed under us -- says so and has no menu: the backend pins it.
 *
 * The interface other pages use: `.store`, `.acc` and `.jid` name the
 * subject; `own` says the subject is the account itself, and then this
 * device is left out of the list and shown on its own above it, with the
 * account's "Blind trust new devices automatically" switch, as the account page
 * has them.
 */
@customElement('aim-trust-list')
export class AimTrustList extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        trustControlStyles,
        css`
            :host {
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                min-width: 0;
                gap: 10px;
                /* The rows follow the list's own width, not the window's:
                   at a phone's, the key goes under the name and the trust word. */
                container-type: inline-size;
                container-name: keys;
            }

            /* The keys as one list (the OMEMO keys window, after Gajim's):
               hairlines between the rows,
               on the card's own surface. */
            .devices {
                display: grid;
                grid-template-columns: minmax(0, 1fr);
            }

            /* A key (design dialogs-1214): its glyph, its name and when it
               was last seen, the trust word and the chevron; open, its
               fingerprint and what can be done with it under them. Every
               key starts closed (the owner, 2026-12-14). */
            .device {
                display: grid;
                grid-template-columns: 24px minmax(0, 1fr) auto auto;
                grid-template-areas:
                    'shield toggle controls chev'
                    '. key key key'
                    '. tools tools tools'
                    '. extra extra extra';
                column-gap: 12px;
                align-items: center;
                padding: 6px 8px;
                border-radius: var(--radius-card);
            }

            .device > * {
                min-width: 0;
            }

            /* A phone: the trust under the key's name, which it left no room. */
            @media (max-width: 480px) {
                .device {
                    grid-template-columns: 24px minmax(0, 1fr) auto;
                    grid-template-areas:
                        'shield toggle chev'
                        '. controls controls'
                        '. key key'
                        '. tools tools'
                        '. extra extra';
                }

                .device .controls {
                    justify-self: start;
                }

                .device .trust {
                    height: auto;
                    min-height: 30px;
                    padding-inline-start: 0;
                    white-space: normal;
                    text-align: start;
                }
            }

            .device.open {
                row-gap: 8px;
                padding-bottom: 12px;
                background: var(--menu-hover);
            }

            .shield {
                grid-area: shield;
                display: grid;
                place-items: center;
                color: var(--text-dim);
            }

            /* An inactive key, under the fold: dimmed, its trust a plain word. */
            .device.inactive > * {
                opacity: 0.55;
            }

            .key-toggle {
                grid-area: toggle;
                display: grid;
                gap: 1px;
                min-width: 0;
                padding: 2px 0;
                text-align: start;
            }

            .name {
                display: flex;
                flex-wrap: wrap;
                column-gap: 6px;
                align-items: baseline;
                min-width: 0;
            }

            .name .label {
                min-width: 0;
                max-width: 100%;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            /* Not a device's name but what the row is: read whole. */
            .name .label.whole {
                white-space: normal;
            }

            .name .id,
            .name .mode,
            .seen {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            /* The trust word and the chevron on the name's line. */
            .chev {
                grid-area: chev;
                align-self: start;
            }

            .device aim-fingerprint {
                grid-area: key;
            }

            /* In the fingerprint's place while the key has not arrived. */
            .device .no-key {
                grid-area: key;
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .controls {
                grid-area: controls;
                align-self: start;
                display: flex;
                align-items: center;
                justify-self: end;
            }

            .key-tools {
                grid-area: tools;
                display: flex;
                gap: 8px;
            }

            .key-tools .remove {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                min-height: 32px;
                padding: 0 8px;
                color: var(--negative);
            }

            [hidden] {
                display: none !important;
            }

            .new-key {
                grid-area: extra;
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 6px;
                margin-top: 6px;
                padding: 8px 10px;
                border-radius: var(--radius-card);
                background: color-mix(in srgb, var(--warning) 18%, var(--surface));
            }

            /* An offer, no warning. */
            .new-key.not-compared {
                padding: 0;
                background: none;
            }

            .new-key-text {
                font-size: var(--font-size-small);
            }

            /* A changed key: its long red word on a line of its own. */
            .device.trust--compromised {
                grid-template-areas:
                    'shield toggle toggle chev'
                    '. key key key'
                    '. controls controls controls'
                    '. tools tools tools'
                    '. extra extra extra';
            }

            .device.trust--compromised .controls {
                justify-self: start;
            }

            .this-device-name {
                display: flex;
                gap: 8px;
                align-items: baseline;
                flex-wrap: wrap;
            }

            .this-device-name .mark {
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--accent);
            }

            .this-device-name .id,
            form.own-name .id {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            /* The rename field takes what Rename and the id leave of a
               phone's width; the three wrap rather than run off its edge. */
            form.own-name {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                align-items: center;
                min-width: 0;
            }

            form.own-name .rename {
                flex: 0 0 auto;
            }

            form.own-name input {
                flex: 1 1 8em;
                min-width: 0;
                padding: 7px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            form.own-name input:focus-visible {
                border-color: var(--accent);
                outline: none;
            }

            /* The inactive keys' fold: a quiet line with a triangle. */
            .fold {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                justify-self: start;
                padding: 6px 2px 2px;
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--text-dim);
            }

            .fold .chevron {
                display: inline-flex;
                transition: transform 0.15s;
                transform: rotate(-90deg);
            }

            .fold[aria-expanded='true'] .chevron {
                transform: none;
            }

            .note {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .own {
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                gap: 8px;
            }

            /* The primitives' section heading, at the list's own inset. */
            .sec {
                align-items: center;
                justify-content: space-between;
                padding: 8px 0 0;
            }

            .sec .btn {
                min-height: 28px;
                padding: 0 10px;
                color: var(--accent);
                font-size: var(--font-size-small);
            }

            /* The toggle row (settings-rows.ts toggleRow) at the list's own inset. */
            .row.toggle {
                padding-inline: 0;
            }

            /* Under the keys: "Remove unused keys…" quiet, "Set all keys…". */
            .foot {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                justify-content: flex-end;
            }

            /* Plain, not the accent's: the trust words are the row's colour. */
            .foot .btn {
                display: inline-flex;
                align-items: center;
                min-height: 32px;
                padding: 0 12px;
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
                color: var(--text-primary);
                font-size: var(--font-size-small);
                font-weight: 400;
            }

            .foot .btn:hover {
                background: var(--menu-hover);
            }

            .foot .btn--quiet {
                border-color: transparent;
                background: transparent;
                color: var(--text-dim);
            }

            .remove-unused {
                justify-self: start;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                color: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    /** The keys to draw where they are not OMEMO's (state/key-list.ts); OMEMO's of `jid` otherwise. */
    @property({ attribute: false }) list: KeyList | null = null;

    /** The subject is the account itself: this device apart, and the blind-trust switch. */
    @property({ type: Boolean }) own = false;

    /**
     * With `own`: this device's rename field and the account's blind-trust
     * switch (the account page's). Off, this device is shown by name, id and
     * key alone, marked as this one -- the OMEMO keys window's
     * "Your devices", where the account's settings do not belong.
     */
    @property({ type: Boolean, attribute: 'own-controls' }) ownControls = true;

    /** With `own`: each other device of ours gets Remove (`omemo wipe_own_device`, after a confirm). */
    @property({ type: Boolean }) removable = false;

    /**
     * With `own`: the host already heads the list with "My keys" and its
     * count (a contact's OMEMO keys window), so the list draws no second
     * one; its Clean up goes to the foot (issue #251, K147).
     */
    @property({ type: Boolean }) headed = false;

    @state() private rev = 0;

    /** The keys no list names any more, shown on the user's word. */
    @state() private showInactive = false;

    /** The keys opened, by device id: none to begin with (the owner, 2026-12-14). */
    @state() private open: ReadonlySet<number> = new Set();

    #devices: KeyList | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        // Back in the page after a move: listen again.
        if (!this.#off && this.#devices) this.#bind();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override willUpdate(changed: PropertyValues<this>) {
        if (!this.#devices || changed.has('store') || changed.has('acc') || changed.has('jid') || changed.has('list')) this.#bind();
    }

    #bind() {
        this.#off?.();
        this.#off = undefined;
        this.#devices = null;
        if (!this.store || !this.acc || !this.jid) return;
        this.#devices = this.list ?? omemoDevices(this.store, this.acc, this.jid);
        const offs = [this.#devices.subscribe(() => this.rev++), deviceNames(this.store).subscribe(() => this.rev++)];
        this.#off = () => offs.forEach((off) => off());
    }

    /**
     * A key's name for people (state/device-names.ts): its published label,
     * else the client of the resource it last wrote from, else that
     * resource; '' when none is known. Its raw ids go in the title.
     */
    #name(row: OmemoDevice): { name: string; raw: string } {
        const res = row.resource ?? '';
        const owner = row.jid || this.jid;
        const parts = {
            label: row.label,
            client: res ? deviceNames(this.store).client(this.acc, `${owner}/${res}`) : null,
            resource: res,
            device: row.device,
        };
        return { name: row.label || res ? readableName(parts) : '', raw: deviceId(parts) };
    }

    override render() {
        const d = this.#devices;
        if (!d) return nothing;
        // Our own: the live ones first, the longest silent last (a list
        // grows with every reinstall).
        const active = this.own ? byActivity(d.rows.filter((r) => r.active)) : d.rows.filter((r) => r.active);
        const inactive = d.rows.filter((r) => !r.active);
        const unused = this.own && this.removable ? active.filter((r) => unusedFor(r, UNUSED_DAYS)) : [];
        const setAll = d.activeSettableCount >= 2;
        const clears = !!d.forgetInactive && inactive.length > 0 && (!this.own || this.headed);
        return html`
            ${this.own ? this.#own(d, active) : nothing}
            ${unused.length
                ? html`<button type="button" class="btn btn--quiet remove-unused" @click=${() => void this.#removeUnused(d, unused)}>
                      ${icon('trash', 18)}${t('Remove unused devices…')}
                  </button>`
                : nothing}
            ${active.length
                ? html`<div class="devices">
                      ${repeat(
                          active,
                          (row) => row.device,
                          (row) => this.#row(d, row),
                      )}
                  </div>`
                : nothing}
            ${!(d.sealed && this.own) && (d.rows.length === 0 || (!active.length && this.own))
                ? html`<p class="note">${this.own ? t('No other devices yet.') : t('No keys seen for this contact yet.')}</p>`
                : nothing}
            ${inactive.length ? this.#inactive(d, inactive) : nothing}
            ${setAll || clears
                ? html`<div class="foot">
                      ${clears
                          ? html`<button type="button" class="btn btn--quiet clear-inactive" @click=${() => void this.#clear(d, inactive.length)}>
                                ${this.own ? t('Clean up') : t('Remove unused keys…')}
                            </button>`
                          : nothing}
                      ${setAll
                          ? html`<button type="button" class="btn set-all" aria-haspopup="menu" @click=${(e: Event) => this.#setAllMenu(d, e.currentTarget as HTMLElement)}>
                                ${t('Set all keys…')}
                            </button>`
                          : nothing}
                  </div>`
                : nothing}
        `;
    }

    /**
     * The keys no device list names any more, under a fold, collapsed each
     * time the window opens:
     * dimmed, their trust a plain word, nothing to choose.
     */
    #inactive(d: KeyList, rows: readonly OmemoDevice[]) {
        return html`<button
                type="button"
                class="fold show-inactive"
                aria-expanded=${this.showInactive ? 'true' : 'false'}
                @click=${() => (this.showInactive = !this.showInactive)}
            >
                <span class="chevron">${icon('keyboardArrowDown', 16)}</span>${t('Inactive keys')}
            </button>
            ${this.showInactive
                ? html`<div class="devices inactive-devices">
                      ${repeat(
                          rows,
                          (row) => row.device,
                          (row) => this.#row(d, row),
                      )}
                  </div>`
                : nothing}`;
    }

    /**
     * "Remove unused keys…": the keys of every device no list names any
     * more deleted from this device after a confirm (`omemo forget_inactive`).
     */
    async #clear(d: KeyList, n: number) {
        const ok = await this.store.ui.confirm({
            title: t('Remove unused keys?'),
            text: this.own
                ? tn(
                      'The keys of {n} device your account no longer lists are deleted. One still in use adds itself back.',
                      'The keys of {n} devices your account no longer lists are deleted. Those in use add themselves back.',
                      n,
                  )
                : tn(
                      'The keys of {n} device no longer listed are deleted. One still in use adds itself back.',
                      'The keys of {n} devices no longer listed are deleted. Those in use add themselves back.',
                      n,
                  ),
            confirm: t('Remove'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        try {
            await d.forgetInactive?.();
        } catch {
            this.store.ui.toast(t('The inactive devices could not be cleared.'));
        }
    }

    /** "Set all keys…": the trust menu, for every active key that can be set. */
    #setAllMenu(d: KeyList, from: HTMLElement) {
        const levels = new Set(d.rows.filter((r) => r.active && settable(r)).map((r) => trustLevel(r)));
        const [only] = levels;
        const current = levels.size === 1 && only ? only : '';
        // Our own: Not trusted alone; nothing here trusts them but the verify window.
        openMenu(this.store, from, trustMenuItems(current, (level) => void this.#setAll(d, level), d.isOwn, !!d.sealed));
    }

    /**
     * The level picked for all keys, asked first:
     * one tap must not mark keys verified that nobody compared, nor trust a
     * key the user refused. The refused ones stay so unless their box is
     * ticked.
     */
    async #setAll(d: KeyList, level: TrustLevel) {
        const rows = d.rows.filter((r) => r.active && settable(r) && trustLevel(r) !== level);
        if (!rows.length) return;
        const refused = level === 'untrusted' ? 0 : rows.filter((r) => trustLevel(r) === 'untrusted').length;
        const word = level === 'verified' ? t('Verified') : level === 'accepted' ? t('Accepted') : t('Not trusted');
        const title = t('Set all keys to “{level}”?', { level: word });
        const text = level === 'verified' ? t('Verified says you compared each key with the other person.') : undefined;
        let withRefused = false;
        if (refused) {
            const answer = await this.store.ui.confirmOption({
                title,
                text,
                option: { label: tn('Also the key you marked Not trusted', 'Also the {n} keys you marked Not trusted', refused) },
                confirm: t('Set'),
            });
            if (!answer) return;
            withRefused = answer.checked;
        } else if (!(await this.store.ui.confirm({ title, text, confirm: t('Set') }))) {
            return;
        }
        d.setAllLevel(level, rows, withRefused);
    }

    #row(d: KeyList, row: OmemoDevice) {
        const named = this.#name(row);
        const blind = row.trust === 'trusted' && !row.verified;
        const mode = modeWord(row.profiles);
        const glyph: IconName = row.active ? shieldFor(row.trust, row.verified) : row.trust === 'untrusted' || row.trust === 'compromised' ? 'shieldCross' : 'schedule';
        const open = this.open.has(row.device);
        const flip = () => {
            const next = new Set(this.open);
            if (open) next.delete(row.device);
            else next.add(row.device);
            this.open = next;
        };
        return html`<div class="device trust--${row.trust} ${blind ? 'blind' : ''} ${row.active ? '' : 'inactive'} ${open ? 'open' : ''}" data-device=${row.device}>
            <span class="shield">${icon(row.label && /phone|android|ios|mobile/i.test(row.label) ? 'smartphone' : glyph, 20)}</span>
            <button type="button" class="key-toggle" aria-expanded=${open ? 'true' : 'false'} @click=${flip}>
                <span class="name">
                    <span class="label ${named.name ? '' : 'unnamed'} ${d.sealed ? 'whole' : ''}" title=${named.raw || nothing}>${named.name || t('Unnamed device')}</span>
                    <span class="id">#${row.keyId ?? row.device}</span>
                    ${mode ? html`<span class="mode">${mode}</span>` : nothing}
                    ${row.megolmDevice ? html`<span class="mode megolm" data-megolm=${row.megolmDevice}>${t('Megolm {device}', { device: row.megolmDevice })}</span>` : nothing}
                </span>
                ${d.sealed ? nothing : html`<span class="seen">${this.own ? deviceActivity(row.lastActive) : lastSeen(row.lastActive)}</span>`}
            </button>
            <div class="controls">${trustControl(this.store, d, row)}</div>
            <button type="button" class="tool chev" aria-expanded=${open ? 'true' : 'false'} title=${open ? t('Hide the fingerprint') : t('Show the fingerprint')} @click=${flip}>
                ${icon(open ? 'keyboardArrowUp' : 'keyboardArrowDown', 18)}<span class="sr-only">${open ? t('Hide the fingerprint') : t('Show the fingerprint')}</span>
            </button>
            ${row.fingerprint
                ? html`<aim-fingerprint compact colored ?hidden=${!open} .value=${row.fingerprint} .ui=${this.store.ui}></aim-fingerprint>`
                : html`<p class="no-key" ?hidden=${!open}>${t('Its key has not arrived yet, so there is nothing to decide.')}</p>`}
            ${this.own && this.removable
                ? html`<div class="key-tools" ?hidden=${!open}>
                      <button type="button" class="btn btn--quiet remove" @click=${() => void this.#remove(d, row.device, row.label)}>
                          ${icon('trash', 18)} ${t('Remove device')}
                      </button>
                  </div>`
                : nothing}
            ${row.newFingerprint ? this.#newKey(d, row) : this.#compare(d, row)}
        </div>`;
    }

    /**
     * A device that now claims another key than the one on record (libtacky
     * keeps the old one pinned and the new one beside it, `new_fingerprint`):
     * the new fingerprint under the old, and the one way out, Accept new key,
     * behind a confirm. Without it a compromised device, or a trusted one
     * with a change waiting, stayed so for good, and the chat's "Review
     * encryption keys" bar with it. Under blind trust libtacky takes such a
     * change by itself, so this is what is left once the user has verified a
     * device of the contact, or had decided about this one.
     */
    #newKey(d: KeyList, row: OmemoDevice) {
        // Our own: Verify, which looks at the new key (libtacky pins it at `verify start`).
        if (d.ownRow(row)) {
            return html`<div class="new-key">
                <span class="new-key-text">${t('This device now uses a new key. Verify it again.')}</span>
                <aim-fingerprint compact .value=${row.newFingerprint} .ui=${this.store.ui}></aim-fingerprint>
                <button type="button" class="btn verify-key" @click=${() => void ownVerify(this.store).start(d.acc, row.device)}>${t('Verify')}</button>
            </div>`;
        }
        return html`<div class="new-key">
            <span class="new-key-text">${t('This device now uses a new key. Check it with the contact before you accept it.')}</span>
            <aim-fingerprint compact .value=${row.newFingerprint} .ui=${this.store.ui}></aim-fingerprint>
            <button type="button" class="btn accept-key" @click=${() => void this.#acceptKey(d, row)}>${t('Accept new key')}</button>
        </div>`;
    }

    /** Our own device, trusted before without its codes compared (libtacky 1.5): the comparison, as the Matrix keys window offers it. */
    #compare(d: KeyList, row: OmemoDevice) {
        if (!row.active || row.compared !== false || trustLevel(row) !== 'verified' || !d.ownRow(row)) return nothing;
        return html`<div class="new-key not-compared">
            <span class="new-key-text caption">${t('For older messages, compare codes.')}</span>
            <button type="button" class="btn btn--quiet compare" @click=${() => void ownVerify(this.store).start(d.acc, row.device)}>${t('Verify with emoji')}</button>
        </div>`;
    }

    async #acceptKey(d: KeyList, row: OmemoDevice) {
        const ok = await this.store.ui.confirm({
            title: t('Accept the new key?'),
            text: t('Accept only after checking the fingerprint with the contact.', {
                device: row.label || `#${row.device}`,
            }),
            confirm: t('Accept new key'),
            safeFocus: true,
        });
        if (!ok) return;
        try {
            await d.acceptKey(row.device, row.newFingerprint);
        } catch (err) {
            const mismatch = refusedAs(err, { code: /^OMEMO FINGERPRINT_MISMATCH$/, text: /claims another key/ });
            this.store.ui.toast(
                mismatch ? t('The device changed its key again. Check the new one.') : t('The new key could not be accepted.'),
            );
        }
    }

    /** Remove one of our other devices, once the user has said so. */
    async #remove(d: KeyList, device: number, label: string) {
        const ok = await this.store.ui.confirm({
            title: t('Remove this device?'),
            text: t(
                '{device} loses its keys and gets no new encrypted messages. If still in use, it adds itself back.',
                { device: label || `#${device}` },
            ),
            confirm: t('Remove device'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        try {
            const done = await d.removeOwnDevice?.(device);
            if (!done) this.store.ui.toast(t('The device could not be removed.'));
        } catch {
            this.store.ui.toast(t('The device could not be removed.'));
        }
    }

    /**
     * "Remove unused devices…": every other device of ours silent for
     * UNUSED_DAYS or more, or not seen yet though listed that long
     * (`unusedFor`), listed with a tick each, all ticked; this device is
     * never among them (the rows leave it out). The
     * ticked ones go one by one through Remove's own call
     * (`omemo wipe_own_device`). A device still in use adds itself back
     * when it next connects, as Remove says.
     */
    async #removeUnused(d: KeyList, rows: readonly OmemoDevice[]) {
        const picked = await this.store.ui.confirmChecks({
            title: t('Remove unused devices?'),
            text: t(
                'Silent for a week or more. Ticked ones are removed with their keys; one in use adds itself back.',
            ),
            items: rows.map((r) => ({ label: `${r.label || t('Unnamed device')} #${r.device}`, sub: deviceActivity(r.lastActive) })),
            confirm: t('Remove'),
            danger: true,
        });
        if (!picked?.length) return;
        let failed = 0;
        for (const i of picked) {
            const row = rows[i];
            if (!row) continue;
            try {
                if (!(await d.removeOwnDevice?.(row.device))) failed++;
            } catch {
                failed++;
            }
        }
        if (failed) this.store.ui.toast(tn('{n} device could not be removed.', '{n} devices could not be removed.', failed));
    }

    /**
     * Our own list. `others` are the account's other active devices: while
     * one of them is neither trusted nor declined (undecided, or its key
     * changed), a line says to verify it: history and the synced settings
     * go only between devices that trust each other (libtacky's rule since
     * 1.3.11: a trusted own device counts, Verified or the Accepted of an
     * earlier version alike).
     */
    #own(d: KeyList, others: readonly OmemoDevice[]) {
        const unsynced = !d.sealed && others.some((r) => r.trust !== 'trusted' && r.trust !== 'untrusted');
        // The name row: plain, or a field to rename this device in where the
        // list holds the account's own controls.
        const name = this.ownControls
            ? html`<form
                  class="own-name"
                  @submit=${(e: Event) => {
                      e.preventDefault();
                      const input = (e.currentTarget as HTMLFormElement).querySelector('input');
                      if (input && input.value.trim()) d.setOwnLabel?.(input.value);
                  }}
              >
                  <input
                      class="own-label"
                      type="text"
                      aria-label=${t('Device name')}
                      placeholder=${t('Device name')}
                      .value=${d.ownLabel}
                  />
                  <span class="id">#${d.ownDevice}</span>
                  <button type="submit" class="btn btn--quiet rename">${t('Rename')}</button>
              </form>`
            : html`<div class="this-device-name">
                  <span class="label">${d.ownLabel}</span>
                  <span class="id">#${d.sealed ? d.ownFingerprint.slice(-8) : d.ownDevice}</span>
                  <span class="mark">${t('This device')}</span>
              </div>`;
        const inactive = d.rows.filter((r) => !r.active).length;
        return html`<div class="own">
            ${d.sealed ? nothing : html`<h3 class="sec">${t('This device')}</h3>`}
            ${d.ownFingerprint
                ? html`${name}
                      <aim-fingerprint
                          class="this-device"
                          .value=${d.ownFingerprint}
                          note=${d.sealed ? '' : t('this device')}
                          ?compact=${!!d.sealed}
                          .ui=${this.store.ui}
                      ></aim-fingerprint>`
                : html`<p class="note">${t('This device gets its key once the account has connected.')}</p>`}
            ${this.headed
                ? nothing
                : html`<h3 class="sec mine">
                      <span>${t('My keys')} <span class="n">${ownKeyCount(d)}</span>${inactive
                              ? html` <span class="aside inactive-n">${tn('({n} inactive)', '({n} inactive)', inactive)}</span>`
                              : nothing}</span
                      >
                      ${inactive
                          ? html`<button type="button" class="btn btn--quiet clear-inactive" @click=${() => void this.#clear(d, inactive)}>${t('Clean up')}</button>`
                          : nothing}
                  </h3>`}
            ${this.ownControls
                ? toggleRow({
                      title: t('Blind trust new devices automatically'),
                      subtitle: d.blindTrust ? undefined : t('Off: new devices may miss messages'),
                      checked: d.blindTrust,
                      cls: 'blind-trust',
                      onChange: (on) => d.setBlindTrust?.(on),
                  })
                : nothing}
            ${unsynced
                ? html`<p class="note sync-hint">${t('Verify your devices to share history and settings between them.')}</p>`
                : nothing}
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-trust-list': AimTrustList;
    }
}

/**
 * "My keys · n": the keys the list under it draws -- this device and every
 * other key of the account in use, whatever its trust (issue #254, K162);
 * the inactive ones are said apart, "(n inactive)".
 */
export function ownKeyCount(d: KeyList): number {
    return (d.ownFingerprint ? 1 : 0) + d.rows.filter((r) => r.active).length;
}
