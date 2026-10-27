import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { omemoDevices, profileNames, settable, type OmemoDevice, type OmemoDevices, type TrustChoice } from '../state/omemo.js';
import { deviceActivity, lastSeen, unusedFor } from './format.js';
import { icon, type IconName } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import './fingerprint.js';

const OPTIONS: ReadonlyArray<{ value: TrustChoice; label: string; glyph: IconName }> = [
    { value: 'trusted', label: t('Trust'), glyph: 'check' },
    { value: 'undecided', label: t('Undecided'), glyph: 'questionMark' },
    { value: 'untrusted', label: t("Don't trust"), glyph: 'close' },
];

/**
 * The shield a device wears for its trust: the ticked one for a key the user
 * verified, the plain one for a key trusted blindly (the user, 2026-10-05:
 * "we need to differentiate blind-trusted and manually-verified OMEMO
 * keys"), yellow and red for the rest.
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

/** The word under a device's name; a trusted key the user did not verify says so. */
export function trustWord(trust: string, verified = true): string {
    switch (trust) {
        case 'trusted':
            return verified ? t('Verified') : t('Trusted, not verified');
        case 'undecided':
            return t('Undecided');
        case 'untrusted':
            return t('Not trusted');
        case 'compromised':
            return t('Compromised - key changed');
        default:
            return '';
    }
}

/**
 * OMEMO trust as one segmented control: `TrustPicker.qml`. Trust is
 * three-way, so a switch would have to lie about "undecided"; an empty
 * `trust` picks no segment, which is what "Set all" shows when the devices
 * disagree. The segments are one width, so pickers in a column line up.
 *
 * `pick` carries the new value; the control does not move on its own, since
 * the trust that comes back (`<TrustList>`) is what says where it is.
 */
@customElement('aim-trust-picker')
export class AimTrustPicker extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: inline-flex;
                max-width: 100%;
            }

            /* Three glyphs in one pill -- tick, question, cross -- rather
               than three words: the row beside it says the word. */
            .track {
                display: flex;
                padding: 2px;
                border-radius: var(--radius-card);
                background: var(--field);
                border: var(--hairline-width) solid var(--hairline);
            }

            button {
                display: grid;
                place-items: center;
                width: 30px;
                height: 24px;
                border-radius: var(--radius-control);
                border: 1px solid transparent;
                color: var(--text-dim);
            }

            /* Tinted by border and text rather than filled, so the label
               stays readable in every palette. */
            button[aria-checked='true'] {
                font-weight: 600;
                background: var(--surface);
            }

            button[aria-checked='true'][data-value='trusted'] {
                color: var(--positive);
                border-color: var(--positive);
            }

            button[aria-checked='true'][data-value='undecided'] {
                color: var(--warning);
                border-color: var(--warning);
            }

            button[aria-checked='true'][data-value='untrusted'] {
                color: var(--negative);
                border-color: var(--negative);
            }

            button:hover:not([aria-checked='true']) {
                color: var(--text-primary);
            }
        `,
    ];

    @property({ type: String }) trust = '';

    @property({ type: String }) label = t('Trust');

    override render() {
        return html`<div class="track" role="radiogroup" aria-label=${this.label}>
            ${OPTIONS.map(
                (o) => html`<button
                    type="button"
                    role="radio"
                    data-value=${o.value}
                    title=${o.label}
                    aria-checked=${this.trust === o.value ? 'true' : 'false'}
                    @click=${() => this.#pick(o.value)}
                >
                    ${icon(o.glyph, 16)}<span class="sr-only">${o.label}</span>
                </button>`,
            )}
        </div>`;
    }

    #pick(value: TrustChoice) {
        if (value === this.trust) return;
        this.dispatchEvent(new CustomEvent('pick', { detail: { trust: value }, bubbles: true, composed: true }));
    }
}

/** Days of silence after which "Remove unused devices…" offers one of our devices. */
export const UNUSED_DAYS = 7;

/** Our own devices, the most recently heard from first and the never seen last; ties by id, so the order holds still. */
export function byActivity(rows: readonly OmemoDevice[]): OmemoDevice[] {
    return [...rows].sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0) || a.device - b.device);
}

/**
 * A set of OMEMO devices and what we make of each: `TrustList.qml`, with the
 * controller `OmemoDevicesModel` behind it (`state/omemo.ts`). One
 * fingerprint and picker per device, each under the device's published
 * name (OMEMO 2's label, "Unnamed device" when it has none) and its id, and
 * "Set all" above them once there is more than one to set. The account's own
 * row is a name field with Rename: `omemo set_device_label`. A compromised device -- its key changed under us --
 * says so and has no picker: the backend pins it.
 *
 * The interface other pages use: `.store`, `.acc` and `.jid` name the
 * subject; `own` says the subject is the account itself, and then this
 * device is left out of the list and shown on its own above it, with the
 * account's "Trust new devices automatically" switch, as the account page
 * has them.
 */
@customElement('aim-trust-list')
export class AimTrustList extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                min-width: 0;
                gap: 10px;
            }

            /* The devices as one grouped list, as the settings' rows are
               (the user, 2026-10-05: "make OMEMO list more elegant"): one
               surface, hairlines between the rows, no box per device. */
            .devices {
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                border-radius: var(--radius-card);
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                overflow: hidden;
            }

            /* A device: its shield, its name and id with the trust picker at
               the end, its state and when it was last heard from under the
               name, and the key under that, small and muted. */
            /* The middle column may shrink to nothing (minmax), and every
               part of the row with it (min-width), so a phone's 360 px
               neither cuts the picker or the key at the edge nor scrolls
               sideways: the key's groups wrap to the width there is. */
            .device {
                display: grid;
                grid-template-columns: auto minmax(0, 1fr) auto;
                grid-template-areas:
                    'shield name name'
                    'shield text picker'
                    'shield key key';
                column-gap: 12px;
                row-gap: 2px;
                align-items: center;
                padding: 10px 12px;
            }

            .device > * {
                min-width: 0;
            }

            .device + .device {
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .shield {
                grid-area: shield;
                align-self: start;
                display: grid;
                place-items: center;
                width: 24px;
                height: 24px;
                margin-top: 1px;
                color: var(--text-dim);
            }

            /* The shield is monochrome whatever the trust, as every icon is
               (the user, 2026-10-05: "The pin icon, the shield icon, they
               are colored. We need it to be monochrome"): its shape -- the
               tick, the question, the cross -- and the state's words say
               which. Trusted blindly, the words are dim too. */
            .trust--trusted.blind .state {
                color: var(--text-dim);
            }

            .device.inactive {
                opacity: 0.6;
            }

            .text {
                grid-area: text;
                min-width: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .state {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .trust--trusted .state {
                color: var(--positive);
            }


            .new-key {
                grid-column: 1 / -1;
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 6px;
                margin-top: 6px;
                padding: 8px 10px;
                border-radius: var(--radius-small, 8px);
                background: color-mix(in srgb, var(--warning) 18%, var(--surface));
            }

            .new-key-text {
                font-size: var(--font-size-small);
                color: var(--text-primary);
            }

            .device aim-fingerprint {
                grid-area: key;
                min-width: 0;
                --fingerprint-size: var(--font-size-tiny);
            }

            /* In the fingerprint's place while the key has not arrived. */
            .device .no-key {
                grid-area: key;
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .seen {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            /* The row's controls at its end, on one line: the trust picker
               and, for one of our other devices, the bin -- a glyph, not a
               labelled button, so the row never wraps at phone width. */
            .controls {
                grid-area: picker;
                display: flex;
                align-items: center;
                gap: 4px;
                flex-wrap: nowrap;
                justify-self: end;
            }

            .device .remove {
                color: var(--negative);
            }

            .device .remove:hover,
            .device .remove:focus-visible {
                color: var(--negative);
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
                color: var(--accent-deep);
            }

            /* One line over the list: the words, and the picker at the end
               where each row has its own. */
            .set-all {
                display: flex;
                align-items: center;
                justify-content: flex-end;
                gap: 10px;
                padding: 0 12px;
            }

            .set-all span {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            /* The name first; the id and the versions after it, on the
               next line when a phone's width has no room for all three. */
            .name {
                grid-area: name;
                display: flex;
                flex-wrap: wrap;
                column-gap: 6px;
                row-gap: 0;
                align-items: baseline;
                min-width: 0;
                max-width: 100%;
            }

            .name .label {
                min-width: 0;
                max-width: 100%;
            }

            .name .label {
                font-weight: 600;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .name .label.unnamed {
                font-weight: 400;
                color: var(--text-dim);
            }

            .name .id,
            .name .versions {
                flex: 0 0 auto;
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

            /* The inactive devices' switch: a quiet line with a chevron
               under the list, not a form's checkbox. */
            .show-inactive {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                justify-self: start;
                padding: 4px 6px;
                border-radius: var(--radius-control);
                font-size: var(--font-size-small);
                color: var(--accent-deep);
            }

            .show-inactive:hover {
                background: var(--field);
            }

            .show-inactive[aria-expanded='true'] .chevron {
                transform: rotate(180deg);
            }

            .show-inactive .chevron {
                display: inline-flex;
                transition: transform 0.15s;
            }

            .state.compromised {
                color: var(--negative);
                font-weight: 600;
            }

            .note {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .own {
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                gap: 6px;
                padding-bottom: 12px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            label.check {
                display: flex;
                gap: 8px;
                align-items: flex-start;
                cursor: pointer;
            }

            label.check input {
                margin: 3px 0 0;
                flex: 0 0 auto;
            }

            h3 {
                margin: 0;
                font-size: var(--font-size-large);
            }

            /* After the active devices: the inactive ones behind a switch, or
               for our own, the way to delete their keys. */
            .inactive-toggle {
                align-self: start;
            }

            .clear-inactive {
                justify-self: start;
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

    /** The subject is the account itself: this device apart, and the blind-trust switch. */
    @property({ type: Boolean }) own = false;

    /**
     * With `own`: this device's rename field and the account's blind-trust
     * switch (the account page's). Off, this device is shown by name, id and
     * key alone, marked as this one -- the Encryption information window's
     * "Your devices", where the account's settings do not belong.
     */
    @property({ type: Boolean, attribute: 'own-controls' }) ownControls = true;

    /** With `own`: each other device of ours gets Remove (`omemo wipe_own_device`, after a confirm). */
    @property({ type: Boolean }) removable = false;

    @state() private rev = 0;

    /** A contact's devices no list names any more, shown on the user's word. */
    @state() private showInactive = false;

    #devices: OmemoDevices | null = null;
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
        if (!this.#devices || changed.has('store') || changed.has('acc') || changed.has('jid')) this.#bind();
    }

    #bind() {
        this.#off?.();
        this.#off = undefined;
        this.#devices = null;
        if (!this.store || !this.acc || !this.jid) return;
        this.#devices = omemoDevices(this.store, this.acc, this.jid);
        this.#off = this.#devices.subscribe(() => this.rev++);
    }

    override render() {
        const d = this.#devices;
        if (!d) return nothing;
        // Our own: the live ones first, the longest silent last (the user,
        // 2026-10-27, a list grown with every reinstall).
        const active = this.own ? byActivity(d.rows.filter((r) => r.active)) : d.rows.filter((r) => r.active);
        const inactive = d.rows.filter((r) => !r.active);
        const unused = this.own && this.removable ? active.filter((r) => unusedFor(r, UNUSED_DAYS)) : [];
        return html`
            ${this.own ? this.#own(d) : nothing}
            ${unused.length
                ? html`<button type="button" class="btn btn--quiet remove-unused" @click=${() => void this.#removeUnused(d, unused)}>
                      ${icon('trash', 18)}${t('Remove unused devices…')}
                  </button>`
                : nothing}
            ${d.settableCount >= 2
                ? html`<div class="set-all">
                      <span>${t('Set all')}</span>
                      <aim-trust-picker
                          class="set-all-picker"
                          label=${t('Set all')}
                          .trust=${d.commonTrust}
                          @pick=${(e: CustomEvent<{ trust: TrustChoice }>) => d.setAllTrust(e.detail.trust)}
                      ></aim-trust-picker>
                  </div>`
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
            ${d.rows.length === 0 || (!active.length && this.own)
                ? html`<p class="note">${this.own ? t('No other devices yet.') : t('No keys seen for this contact yet.')}</p>`
                : nothing}
            ${inactive.length ? this.#inactive(d, inactive) : nothing}
        `;
    }

    /**
     * The devices no list names any more (the user, 2026-10-05: "by default
     * hide all inactive devices ... show toggle 'Show inactive devices'.
     * In my devices list, instead of Show inactive devices there should be
     * red Clear inactive devices"). A contact's are behind a switch; ours
     * are not shown at all, and Clear inactive devices deletes their keys
     * after a confirm (`omemo forget_inactive`).
     */
    #inactive(d: OmemoDevices, rows: readonly OmemoDevice[]) {
        if (this.own) {
            return html`<button type="button" class="btn btn--danger clear-inactive" @click=${() => void this.#clear(d, rows.length)}>
                ${t('Clear inactive devices')}
            </button>`;
        }
        return html`<button
                type="button"
                class="show-inactive"
                aria-expanded=${this.showInactive ? 'true' : 'false'}
                @click=${() => (this.showInactive = !this.showInactive)}
            >
                ${tn('Show {n} inactive device', 'Show {n} inactive devices', rows.length)}
                <span class="chevron">${icon('keyboardArrowDown', 18)}</span>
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

    async #clear(d: OmemoDevices, n: number) {
        const ok = await this.store.ui.confirm({
            title: t('Clear inactive devices?'),
            text: tn(
                'The keys of {n} device that your account no longer lists are deleted from this device. A device still in use adds itself back the next time it connects.',
                'The keys of {n} devices that your account no longer lists are deleted from this device. A device still in use adds itself back the next time it connects.',
                n,
            ),
            confirm: t('Clear inactive devices'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        try {
            await d.forgetInactive();
        } catch {
            this.store.ui.toast(t('The inactive devices could not be cleared.'));
        }
    }

    #row(d: OmemoDevices, row: OmemoDevice) {
        const blind = row.trust === 'trusted' && !row.verified;
        return html`<div class="device trust--${row.trust} ${blind ? 'blind' : ''} ${row.active ? '' : 'inactive'}" data-device=${row.device}>
            <span class="shield" title=${trustWord(row.trust, row.verified)}>${icon(shieldFor(row.trust, row.verified), 22)}</span>
            <div class="name">
                <span class="label ${row.label ? '' : 'unnamed'}">${row.label || t('Unnamed device')}</span>
                <span class="id">#${row.device}</span>
                ${row.profiles.length
                    ? html`<span class="versions" title=${t('Encryption versions')}>${profileNames(row.profiles).join(' · ')}</span>`
                    : nothing}
            </div>
            <div class="text">
                <span class="state ${row.trust === 'compromised' ? 'compromised' : ''}"
                    >${trustWord(row.trust, row.verified)}${row.active ? '' : ` · ${t('inactive')}`}</span
                ><span class="seen"> · ${this.own ? deviceActivity(row.lastActive) : lastSeen(row.lastActive)}</span>
            </div>
            <div class="controls">
                ${settable(row)
                    ? html`<aim-trust-picker
                          .trust=${row.trust}
                          label=${t('Trust for device {device}', { device: row.device })}
                          @pick=${(e: CustomEvent<{ trust: TrustChoice }>) => d.setTrust(row.device, e.detail.trust)}
                      ></aim-trust-picker>`
                    : nothing}
                ${this.own && this.removable
                    ? html`<button
                          type="button"
                          class="tool remove"
                          title=${t('Remove device')}
                          aria-label=${t('Remove device')}
                          @click=${() => void this.#remove(d, row.device, row.label)}
                      >
                          ${icon('trash', 18)}
                      </button>`
                    : nothing}
            </div>
            ${row.fingerprint
                ? html`<aim-fingerprint compact .value=${row.fingerprint} .note=${row.active ? '' : t('(inactive)')} .ui=${this.store.ui}></aim-fingerprint>`
                : html`<p class="no-key">${t('Its key has not arrived yet, so there is nothing to decide.')}</p>`}
            ${row.newFingerprint ? this.#newKey(d, row) : nothing}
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
    #newKey(d: OmemoDevices, row: OmemoDevice) {
        return html`<div class="new-key">
            <span class="new-key-text">${t('This device now uses a new key. Check it with the contact before you accept it.')}</span>
            <aim-fingerprint compact .value=${row.newFingerprint} .ui=${this.store.ui}></aim-fingerprint>
            <button type="button" class="btn accept-key" @click=${() => void this.#acceptKey(d, row)}>${t('Accept new key')}</button>
        </div>`;
    }

    async #acceptKey(d: OmemoDevices, row: OmemoDevice) {
        const ok = await this.store.ui.confirm({
            title: t('Accept the new key?'),
            text: t('Accept it only if you checked this fingerprint with the contact. Messages to {device} are then encrypted to the new key.', {
                device: row.label || `#${row.device}`,
            }),
            confirm: t('Accept new key'),
            safeFocus: true,
        });
        if (!ok) return;
        try {
            await d.acceptKey(row.device, row.newFingerprint);
        } catch (err) {
            // An error frame carries its message alone: libtacky's for
            // OMEMO FINGERPRINT_MISMATCH says the device "now claims another
            // key than the one shown".
            const mismatch = String((err as Error | undefined)?.message ?? err).includes('claims another key');
            this.store.ui.toast(
                mismatch ? t('The device changed its key again. Check the new one.') : t('The new key could not be accepted.'),
            );
        }
    }

    /** Remove one of our other devices, once the user has said so. */
    async #remove(d: OmemoDevices, device: number, label: string) {
        const ok = await this.store.ui.confirm({
            title: t('Remove this device?'),
            text: t(
                '{device} is taken off your device lists and its keys are deleted: it can no longer read new encrypted messages. If it is still in use, it adds itself back the next time it connects.',
                { device: label || `#${device}` },
            ),
            confirm: t('Remove device'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        try {
            const done = await d.removeOwnDevice(device);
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
    async #removeUnused(d: OmemoDevices, rows: readonly OmemoDevice[]) {
        const picked = await this.store.ui.confirmChecks({
            title: t('Remove unused devices?'),
            text: t(
                'These devices of yours have not been heard from for a week or more. Each one ticked is taken off your device lists and its keys are deleted; one still in use adds itself back the next time it connects.',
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
                if (!(await d.removeOwnDevice(row.device))) failed++;
            } catch {
                failed++;
            }
        }
        if (failed) this.store.ui.toast(tn('{n} device could not be removed.', '{n} devices could not be removed.', failed));
    }

    #own(d: OmemoDevices) {
        // The name row: plain, or a field to rename this device in where the
        // list holds the account's own controls.
        const name = this.ownControls
            ? html`<form
                  class="own-name"
                  @submit=${(e: Event) => {
                      e.preventDefault();
                      const input = (e.currentTarget as HTMLFormElement).querySelector('input');
                      if (input && input.value.trim()) d.setOwnLabel(input.value);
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
                  <span class="id">#${d.ownDevice}</span>
                  <span class="mark">${t('This device')}</span>
              </div>`;
        return html`<div class="own">
            ${d.ownFingerprint
                ? html`${name}
                      <aim-fingerprint
                          class="this-device"
                          .value=${d.ownFingerprint}
                          note=${t('this device')}
                          .ui=${this.store.ui}
                      ></aim-fingerprint>`
                : html`<p class="note">${t('This device gets its key once the account has connected.')}</p>`}
            <h3>${t('Other devices')}</h3>
            ${this.ownControls
                ? html`<label class="check">
                          <input
                              type="checkbox"
                              class="blind-trust"
                              .checked=${d.blindTrust}
                              @change=${(e: Event) => d.setBlindTrust((e.target as HTMLInputElement).checked)}
                          />
                          <span>${t('Trust new devices automatically')}</span>
                      </label>
                      <p class="note">${t('Applies to this account. New keys are trusted until you decide otherwise.')}</p>`
                : nothing}
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-trust-list': AimTrustList;
        'aim-trust-picker': AimTrustPicker;
    }
}
