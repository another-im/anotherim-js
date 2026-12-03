import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { t, tn } from '../i18n/index.js';
import { PQ, PQ_NAME, isPq } from '../protocol/omemo-pq.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { omemoDevices, settable, trustLevel, type OmemoDevice, type OmemoDevices, type TrustLevel } from '../state/omemo.js';
import { deviceActivity, lastSeen, unusedFor } from './format.js';
import { icon, type IconName } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { below } from './menus.js';
import './fingerprint.js';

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
            return t('Compromised - key changed');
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
    // PQ-OMEMO2 is a stack of its own beside the others (§1.2): named first, with them.
    if (isPq(profiles)) {
        const rest = modeWord(profiles.filter((p) => p !== PQ));
        return rest ? `${PQ_NAME} + ${rest}` : PQ_NAME;
    }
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
 * `current` ticked. `pick` gets the level chosen.
 */
export function trustMenuItems(current: TrustLevel | '', pick: (level: TrustLevel) => void): MenuItem[] {
    return [
        { label: t('Verified'), subtitle: t('checked by you'), icon: 'shieldCheck', checked: current === 'verified', run: () => pick('verified') },
        { label: t('Accepted'), subtitle: t('trusted, not checked'), icon: 'shield', checked: current === 'accepted', run: () => pick('accepted') },
        { label: t('Not trusted'), icon: 'shieldCross', checked: current === 'untrusted', run: () => pick('untrusted') },
    ];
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

/** A key as the OMEMO keys window names it: its published name and its id. */
export function deviceName(row: Pick<OmemoDevice, 'label' | 'device'>): string {
    return `${row.label || t('Unnamed device')} #${row.device}`;
}

/**
 * A key's trust menu, the trust picked going out unless it is the key's
 * already. `named`: titled with the key's name and id, where the row it
 * opens from does not show them (My profile's Sessions), so the reader knows
 * which entry of the OMEMO keys window it marks.
 */
export function openTrustMenu(store: Store, d: OmemoDevices, row: OmemoDevice, from: HTMLElement, named = false) {
    const current = trustLevel(row);
    openMenu(
        store,
        from,
        trustMenuItems(current, (level) => {
            if (level !== current) d.setLevel(row.device, level);
        }),
        named ? deviceName(row) : undefined,
    );
}

/**
 * The trust at a key's row's end: on an active key that can be set, the
 * word and its shield as a button opening the trust menu; a compromised
 * key, one whose key has not arrived and an inactive one show it plainly --
 * an inactive one as "Unused" unless it was refused. Wants
 * `trustControlStyles`.
 */
export function trustControl(store: Store, d: OmemoDevices, row: OmemoDevice, named = false) {
    if (!row.active) {
        const refused = row.trust === 'untrusted' || row.trust === 'compromised';
        const word = row.trust === 'untrusted' ? t('Not trusted') : refused ? trustWord(row.trust) : t('Unused');
        return html`<span class="trust plain ${refused ? 'refused' : 'unused'}">${word}${icon(refused ? 'shieldCross' : 'schedule', 18)}</span>`;
    }
    const level = trustLevel(row);
    const word = trustWord(row.trust, row.verified);
    const glyph = icon(shieldFor(row.trust, row.verified), 18);
    const tone = level || row.trust;
    if (!settable(row)) return html`<span class="trust ${tone} ${row.fingerprint ? '' : 'plain'}">${word}${glyph}</span>`;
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
 * account's "Trust new devices automatically" switch, as the account page
 * has them.
 */
@customElement('aim-trust-list')
export class AimTrustList extends LitElement {
    static override styles = [
        sharedStyles,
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

            /* A key: its shield; its name, id and versions, when it was last
               seen and its fingerprint, one under the other; the trust word
               at the end, over all three. */
            .device {
                display: grid;
                grid-template-columns: 24px minmax(0, 1fr) auto;
                grid-template-areas:
                    'shield name controls'
                    'shield seen controls'
                    'shield key controls'
                    'shield extra extra';
                column-gap: 8px;
                row-gap: 3px;
                align-items: center;
                padding: 9px 2px;
            }

            .device > * {
                min-width: 0;
            }

            .device + .device {
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .shield {
                grid-area: shield;
                display: grid;
                place-items: center;
                align-self: center;
                color: var(--text-dim);
            }

            /* An inactive key, under the fold: dimmed, its trust a plain word. */
            .device.inactive > * {
                opacity: 0.55;
            }

            .name {
                grid-area: name;
                display: flex;
                flex-wrap: wrap;
                column-gap: 4px;
                align-items: baseline;
                min-width: 0;
            }

            .name .label {
                min-width: 0;
                max-width: 100%;
                font-weight: 600;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .name .id,
            .name .mode {
                flex: 0 0 auto;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                white-space: nowrap;
            }

            .device > .seen {
                grid-area: seen;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .device aim-fingerprint {
                grid-area: key;
                min-width: 0;
                --fingerprint-size: var(--font-size-small);
            }

            /* In the fingerprint's place while the key has not arrived. */
            .device .no-key {
                grid-area: key;
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            /* The trust word and, for one of our other devices, the bin. */
            .controls {
                grid-area: controls;
                display: flex;
                align-items: center;
                gap: 2px;
                justify-self: end;
            }

            .device .remove {
                color: var(--negative);
            }

            /* Under the key: its post-quantum side, a new key waiting. */
            .extras {
                grid-area: extra;
                display: flex;
                flex-direction: column;
                gap: 6px;
                min-width: 0;
            }

            .pq-key {
                display: grid;
                gap: 2px;
                min-width: 0;
            }

            .pq-caption {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .pq-key .pq-verified {
                color: var(--accent-deep);
                font-weight: 600;
            }

            .pq-outdated {
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .pq-changed {
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 6px;
                padding: 8px 10px;
                border-radius: var(--radius-small, 8px);
                background: color-mix(in srgb, var(--negative) 14%, var(--surface));
            }

            .pq-changed .scan-pq {
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }

            .new-key {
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

            /* A changed key: its long red word under the key, where the
               phone has every row's, and the key keeps its width. */
            .device.trust--compromised {
                grid-template-columns: 24px minmax(0, 1fr);
                grid-template-areas:
                    'shield name'
                    'shield seen'
                    'shield key'
                    'shield controls'
                    'shield extra';
            }

            .device.trust--compromised .controls {
                justify-self: start;
            }

            /* A narrow list (a phone, the keys column beside the chat): the
               trust word at the end of the name's line and the key under
               both at the full width, so a row whose name is on screen has
               its trust on screen too and a row is three lines, not four
               (interop: in an 800 px window the word sat under the key,
               below the edge, for every row low in the column). */
            @container keys (max-width: 360px) {
                .device {
                    grid-template-areas:
                        'shield name controls'
                        'shield seen seen'
                        'shield key key'
                        'shield extra extra';
                }

                .device:not(.trust--compromised) .controls {
                    align-self: start;
                }

                /* Beside the word the name has less room: it wraps between
                   words rather than losing its end. */
                .name .label {
                    white-space: normal;
                }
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

    @state() private rev = 0;

    /** The keys no list names any more, shown on the user's word. */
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
        // Our own: the live ones first, the longest silent last (a list
        // grows with every reinstall).
        const active = this.own ? byActivity(d.rows.filter((r) => r.active)) : d.rows.filter((r) => r.active);
        const inactive = d.rows.filter((r) => !r.active);
        const unused = this.own && this.removable ? active.filter((r) => unusedFor(r, UNUSED_DAYS)) : [];
        const setAll = d.activeSettableCount >= 2;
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
            ${d.rows.length === 0 || (!active.length && this.own)
                ? html`<p class="note">${this.own ? t('No other devices yet.') : t('No keys seen for this contact yet.')}</p>`
                : nothing}
            ${inactive.length ? this.#inactive(d, inactive) : nothing}
            ${setAll || inactive.length
                ? html`<div class="foot">
                      ${inactive.length
                          ? html`<button type="button" class="btn btn--quiet clear-inactive" @click=${() => void this.#clear(d, inactive.length)}>
                                ${t('Remove unused keys…')}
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
    #inactive(d: OmemoDevices, rows: readonly OmemoDevice[]) {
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
    async #clear(d: OmemoDevices, n: number) {
        const ok = await this.store.ui.confirm({
            title: t('Remove unused keys?'),
            text: this.own
                ? tn(
                      'The keys of {n} device your account no longer lists are deleted. One still in use adds itself back.',
                      'The keys of {n} devices your account no longer lists are deleted. Those in use add themselves back.',
                      n,
                  )
                : tn(
                      'The keys of {n} device no device list names any more are deleted. One still in use adds itself back.',
                      'The keys of {n} devices no device list names any more are deleted. Those in use add themselves back.',
                      n,
                  ),
            confirm: t('Remove'),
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

    /** "Set all keys…": the trust menu, for every active key that can be set. */
    #setAllMenu(d: OmemoDevices, from: HTMLElement) {
        const levels = new Set(d.rows.filter((r) => r.active && settable(r)).map((r) => trustLevel(r)));
        const [only] = levels;
        const current = levels.size === 1 && only ? only : '';
        openMenu(this.store, from, trustMenuItems(current, (level) => void this.#setAll(d, level)));
    }

    /**
     * The level picked for all keys, asked first:
     * one tap must not mark keys verified that nobody compared, nor trust a
     * key the user refused. The refused ones stay so unless their box is
     * ticked.
     */
    async #setAll(d: OmemoDevices, level: TrustLevel) {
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
        d.setAllLevel(level, withRefused);
    }

    #row(d: OmemoDevices, row: OmemoDevice) {
        const blind = row.trust === 'trusted' && !row.verified;
        const mode = modeWord(row.profiles);
        const glyph: IconName = row.active ? shieldFor(row.trust, row.verified) : row.trust === 'untrusted' || row.trust === 'compromised' ? 'shieldCross' : 'schedule';
        return html`<div class="device trust--${row.trust} ${blind ? 'blind' : ''} ${row.active ? '' : 'inactive'}" data-device=${row.device}>
            <span class="shield">${icon(glyph, 22)}</span>
            <div class="name">
                <span class="label ${row.label ? '' : 'unnamed'}">${row.label || t('Unnamed device')}</span>
                <span class="id">#${row.device}</span>
                ${mode ? html`<span class="mode">· ${mode}</span>` : nothing}
                ${row.megolmDevice ? html`<span class="mode megolm" data-megolm=${row.megolmDevice}>· ${t('Megolm {device}', { device: row.megolmDevice })}</span>` : nothing}
            </div>
            <div class="seen">${this.own ? deviceActivity(row.lastActive) : lastSeen(row.lastActive)}</div>
            ${row.fingerprint
                ? html`<aim-fingerprint compact colored .value=${row.fingerprint} .ui=${this.store.ui}></aim-fingerprint>`
                : html`<p class="no-key">${t('Its key has not arrived yet, so there is nothing to decide.')}</p>`}
            <div class="controls">
                ${trustControl(this.store, d, row)}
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
            ${row.newFingerprint || isPq(row.profiles) || row.pqFingerprint || row.pqOutdated || row.pqRefused
                ? html`<div class="extras">${this.#pq(row)} ${row.newFingerprint ? this.#newKey(d, row) : nothing}</div>`
                : nothing}
        </div>`;
    }

    /**
     * A device's PQ-OMEMO2 side (§4.9): its hybrid fingerprint, the one a
     * scanned code checks, marked verified once one did; or why there is
     * none to trust -- its post-quantum identity changed (refused until a
     * scanned code verifies the new one, §4.9.2: the one way, so the row
     * offers the scanner), its app speaks an older PQ-OMEMO2 this one
     * refuses, or its PQ-OMEMO2 keys did not verify (`pq_refused` `invalid`).
     */
    #pq(row: OmemoDevice) {
        const jid = row.jid || this.jid;
        const scan = () => this.store.ui.open('verify-keys', { acc: this.acc, jid });
        if (row.pqPin === 'changed') {
            return html`<div class="pq-changed" role="status">
                <span class="new-key-text">${t('Post-quantum identity changed. Verify again.')}</span>
                ${row.pqNewFingerprint ? html`<aim-fingerprint compact .value=${row.pqNewFingerprint} .ui=${this.store.ui}></aim-fingerprint>` : nothing}
                ${this.own ? nothing : html`<button type="button" class="btn scan-pq" @click=${scan}>${icon('qrScan', 18)}${t('Scan their code')}</button>`}
            </div>`;
        }
        if (row.pqOutdated || row.pqRefused === 'outdated') {
            return html`<p class="pq-outdated">${t('Their app must be updated for {protocol}.', { protocol: PQ_NAME })}</p>`;
        }
        if (row.pqRefused === 'invalid') {
            // Its PQ-OMEMO2 bundle's signatures did not verify: no session under it.
            return html`<p class="pq-outdated pq-invalid">${t("Its post-quantum keys don't verify.")}</p>`;
        }
        if (!row.pqFingerprint) return nothing;
        return html`<div class="pq-key ${row.pqVerified ? 'verified' : ''}">
            <span class="pq-caption"
                >${t('Post-quantum fingerprint')}${row.pqVerified ? html` · <span class="pq-verified">${t('verified')}</span>` : nothing}</span
            >
            <aim-fingerprint compact colored .value=${row.pqFingerprint} .ui=${this.store.ui}></aim-fingerprint>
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
                '{device} loses its keys and gets no new encrypted messages. If still in use, it adds itself back.',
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
                if (!(await d.removeOwnDevice(row.device))) failed++;
            } catch {
                failed++;
            }
        }
        if (failed) this.store.ui.toast(tn('{n} device could not be removed.', '{n} devices could not be removed.', failed));
    }

    /**
     * Our own list. `others` are the account's other active devices: while
     * there are some and none of them is Verified, a line says that
     * settings and key trust come over only from a device marked Verified
     * here (libtacky reads the sealed omemo-chats and omemo-trust lists of
     * our own devices only from one the user verified; Accepted, and so
     * "Trust new devices automatically", is not enough), so the sync does
     * not silently do nothing.
     */
    #own(d: OmemoDevices, others: readonly OmemoDevice[]) {
        const unsynced = others.length > 0 && !others.some((r) => trustLevel(r) === 'verified');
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
                      ></aim-fingerprint>
                      ${d.ownHybrid
                          ? html`<aim-fingerprint
                                class="this-device-pq"
                                .value=${d.ownHybrid}
                                heading=${t('Post-quantum fingerprint')}
                                note=${t('this device')}
                                .ui=${this.store.ui}
                            ></aim-fingerprint>`
                          : nothing}`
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
            ${unsynced
                ? html`<p class="note sync-hint">${t('Verify your other devices to sync encryption settings with them; Accepted is not enough.')}</p>`
                : nothing}
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-trust-list': AimTrustList;
    }
}
