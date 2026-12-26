import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { accountsState } from '../state/accounts.js';
import { deviceSeen } from '../state/idle.js';
import { NO_DEVICE, readThisDevice, type ThisDevice } from '../state/this-device.js';
import { omemoForSessions, readSessions, shortDeviceName, type Session, type Sessions } from '../state/sessions.js';
import { omemoDevices, type OmemoDevice, type OmemoDevices } from '../state/omemo.js';
import { fingerprintGroups, groupHue } from './fingerprint.js';
import { deviceName, trustControl, trustControlStyles } from './trust-list.js';
import { sharedStyles } from './shared-styles.js';
import { card, noteRow, settingsStyles } from './settings-rows.js';
import { icon } from './icon.js';
import { deviceLine, deviceRowStyles } from './device-rows.js';
import { seenAgo, sinceDate } from './format.js';
import './fingerprint.js';

/** How many of a key's groups a folded row shows. */
const PEEK_GROUPS = 2;

/** A day, in ms: a last seen within it says how long ago, past it the date. */
const DAY_MS = 86_400_000;

/** A device form in words: its glyph's tooltip. */
function formWord(form: string): string {
    switch (form) {
        case 'phone':
        case 'handheld':
            return t('Phone');
        case 'tablet':
            return t('Tablet');
        case 'web':
            return t('Browser');
        case 'pc':
            return t('Computer');
        default:
            return '';
    }
}

/** When it was last seen: "Last seen 3 hours ago" within a day, else "Last seen 3 Oct, 14:20"; '' when not said. */
function lastSeenText(ms: number, now: number): string {
    if (!ms) return '';
    const ago = now - ms;
    return ago < DAY_MS ? seenAgo(Math.max(0, ago)) : t('Last seen {date}', { date: sinceDate(ms) });
}

/**
 * The Sessions card (state/sessions.ts), on the account's page and in My
 * profile: every session of our account, online now and signed in but not
 * connected, in two lines at most (the user, 2026-11-29: "two, at most
 * three lines, not four"):
 *
 *   (glyph) another.im (Js)  #4242            This device
 *           [05c0ffee 00deadbe v]  Verified · Linux · 203.0.113.7
 *
 * The first line is the glyph of its form (the form in words only as its
 * tooltip), its software's name, and dim after it which of the software's
 * installs it is: the name the device gave itself (its OMEMO label, else
 * the user agent's device name) with the software's name it repeats taken
 * off ("anotherim-js: btw, arch" under anotherim-js is "btw, arch",
 * `shortDeviceName`), else the OMEMO device's #id; at the end "This
 * device" or when it was last seen. This device's name is a button that
 * renames it in place (`omemo set_device_label`; emptied, it is the #id
 * again). The second line, where there is anything for it, is the key:
 * its first groups in their colours, the whole of it on a tap, and its
 * trust with the Encryption window's own trust menu (trust-list.ts
 * `trustControl`); then its operating system, the address it connects
 * from where the server says, and push, dim. When it signed in and its
 * resource are the line's tooltip. Nothing ends a session from here. On a
 * server without XEP-0494, the devices online now, from our presence, and
 * a line saying so.
 *
 * Which OMEMO device a session is (`omemoForSessions`): its resource is
 * the one libtacky last saw the device send from, else its name is the
 * device's label, and no other session or device shares it; this device
 * shows its own key and no trust. A session no device answers to shows no
 * key.
 */
@customElement('aim-own-sessions')
export class AimOwnSessions extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        trustControlStyles,
        deviceRowStyles,
        css`
            :host {
                display: block;
            }

            .group {
                padding: 8px var(--row-inset) 2px;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            ul.sessions {
                list-style: none;
                margin: 0;
                padding: 0 0 4px;
                display: grid;
                container: sessions / inline-size;
            }

            /* A session: the device line's cells in the row's own grid, so
               the line under it starts under the name. */
            .session {
                display: grid;
                grid-template-columns: 18px minmax(3em, 1fr) auto;
                align-items: center;
                column-gap: 10px;
                row-gap: 2px;
                min-width: 0;
                padding: 8px 16px;
            }

            /* 16px in, as the lines between the page's sections (primitives.ts .flat). */
            .session + .session {
                background: linear-gradient(var(--hairline), var(--hairline)) no-repeat top / calc(100% - 2 * var(--row-inset)) var(--hairline-width);
            }

            .session > .res {
                display: contents;
            }

            .session .res-glyph {
                color: var(--text-dim);
            }

            .session .res-name {
                font-size: var(--font-size);
                color: var(--text-primary);
            }

            .session .res-tag {
                margin-left: 4px;
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
            }

            .session .res-time {
                max-width: none;
                font-size: var(--font-size-small);
            }

            .session .here-chip {
                color: var(--accent);
                font-weight: 600;
            }

            .session .meta,
            .session .key-full {
                grid-column: 2 / -1;
            }

            /* A phone: when it was seen under the name rather than beside it. */
            @container sessions (max-width: 340px) {
                .session .res-name {
                    grid-column: 2 / -1;
                }

                .session .res-time {
                    grid-row: 2;
                    grid-column: 2 / -1;
                }
            }

            /* This device's name renames it in place; the pencil on hover and focus. */
            .rename-device {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                max-width: 100%;
                padding: 0 4px;
                border-radius: var(--radius-control);
                font: inherit;
                color: inherit;
                cursor: text;
            }

            .rename-device:hover,
            .rename-device:focus-visible {
                background: var(--menu-hover);
            }

            .rename-device .pencil-mark {
                display: inline-grid;
                opacity: 0;
                transition: opacity 120ms;
            }

            .rename-device:hover .pencil-mark,
            .rename-device:focus-visible .pencil-mark {
                opacity: 1;
            }

            @media (hover: none) {
                .rename-device .pencil-mark {
                    opacity: 0.6;
                }
            }

            .device-label-input {
                width: min(14em, 60%);
                margin-left: 4px;
                padding: 1px 6px;
                border: var(--hairline-width) solid var(--accent);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
                font-size: var(--font-size-small);
            }

            /* The key, its trust and the details: one quiet line. */
            .meta {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                column-gap: 10px;
                row-gap: 2px;
                min-width: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .meta .details {
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .key-peek {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                min-height: 24px;
                padding: 0 4px 0 0;
                border-radius: var(--radius-control);
                font-family: var(--font-mono);
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .key-peek:hover {
                background: var(--menu-hover);
            }

            .key-peek .groups {
                display: inline-flex;
                gap: 8px;
            }

            .key-peek .groups span {
                color: hsl(var(--h, 0) var(--fingerprint-s, 55%) var(--fingerprint-l, 68%));
            }

            .key-peek .chevron {
                display: inline-flex;
                transition: transform 0.15s;
            }

            .key-peek[aria-expanded='true'] .chevron {
                transform: rotate(180deg);
            }

            .meta .trust {
                height: 24px;
                font-size: var(--font-size-small);
            }

            .key-full {
                --fingerprint-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The list, null until the first answer. */
    @state() private sessions: Sessions | null = null;

    /** The sessions whose whole key is shown, by `#keyOf`. */
    @state() private unfolded: ReadonlySet<string> = new Set();

    /** This device's new name as typed, while it is renamed; null otherwise. */
    @state() private renaming: string | null = null;

    /** Our own OMEMO devices (state/omemo.ts), the Encryption window's. */
    #omemo: OmemoDevices | null = null;

    #me: ThisDevice = NO_DEVICE;
    #off: Array<() => void> = [];
    #seq = 0;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = [
            accountsState(this.store).subscribe(() => this.requestUpdate()),
            this.store.onConnected((acc) => acc === this.acc && void this.refresh(true)),
            // This device bound anew (a reconnect, a resume): which one is ours, and the list, again.
            this.store.backend.on('conn', 'Bound', (args) => {
                if (String(args.acc ?? '') === this.acc && String(args.jid ?? '')) void this.refresh(true);
            }),
            // One of our devices coming or going, or every presence wiped (a
            // disconnect, or a fresh session): read again.
            this.store.backend.on('presence', 'Changed', (args) => {
                if (String(args.acc ?? '') !== this.acc) return;
                if (String(args.action ?? '') === 'clear' || String(args.jid ?? '') === this.acc) void this.refresh();
            }),
        ];
        if (this.acc) {
            this.#omemo = omemoDevices(this.store, this.acc, this.acc);
            this.#off.push(this.#omemo.subscribe(() => this.requestUpdate()));
        }
        void this.refresh(true);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const fn of this.#off) fn();
        this.#off = [];
    }

    /** Read the list again; `who` also reads which one is this device (on a new connection, its resource is new). */
    async refresh(who = false): Promise<void> {
        if (!this.acc) return;
        const seq = ++this.#seq;
        if (who || this.#me === NO_DEVICE) this.#me = await readThisDevice(this.store, this.acc);
        const s = await readSessions(this.store, this.acc, this.#me);
        if (seq === this.#seq) this.sessions = s;
    }

    override render() {
        const s = this.sessions;
        const online = accountsState(this.store).connState(this.acc) === 'connected';
        const rows: unknown[] = [];
        if (!online) {
            rows.push(noteRow(t('Connect to see your sessions.'), { cls: 'offline' }));
        } else if (!s) {
            rows.push(noteRow(t('Loading sessions…'), { cls: 'loading' }));
        } else {
            const now = Date.now();
            // Over both groups at once: a device two sessions answer to is neither's.
            const keys = this.#omemo ? omemoForSessions([...s.online, ...s.signedIn], this.#omemo.rows) : new Map<Session, OmemoDevice>();
            if (s.online.length) rows.push(this.#group(t('Online now'), s.online, now, 'online', keys));
            if (s.signedIn.length) rows.push(this.#group(t('Signed in, not connected'), s.signedIn, now, 'signed-in', keys));
            if (!s.managed) rows.push(noteRow(t("Your server doesn't list sessions: these are your devices online now."), { cls: 'unmanaged' }));
        }
        // A section of My profile's flat page (primitives.ts .flat).
        return html`<div class="flat">${card({ title: t('Sessions'), cls: 'sessions' }, rows)}</div>`;
    }

    #group(caption: string, list: Session[], now: number, cls: string, keys: ReadonlyMap<Session, OmemoDevice>) {
        return html`<div class="block ${cls}">
            <div class="group" role="heading" aria-level="4">${caption}</div>
            <ul class="sessions">
                ${list.map((x) => this.#line(x, now, keys.get(x)))}
            </ul>
        </div>`;
    }

    /** What a session's fold is remembered by. */
    #keyOf(x: Session): string {
        return x.id || `res:${x.resource}`;
    }

    /**
     * Which install of its software a session is, dim after the software's
     * name: this device's own label, the label of the OMEMO device it is
     * (`row`), else the user agent's device name, each without the
     * software's name it repeats; an OMEMO device with nothing else to say
     * is its #id.
     */
    #tag(x: Session, row: OmemoDevice | undefined): string {
        const o = this.#omemo;
        if (x.here && o?.ownDevice) return shortDeviceName(o.ownLabelRaw, x.name) || `#${o.ownDevice}`;
        if (row) return shortDeviceName(row.label, x.name) || `#${row.device}`;
        return shortDeviceName(x.device, x.name);
    }

    /** This device's name as a button that renames it, or the field while it does. */
    #ownTag(tag: string) {
        const o = this.#omemo!;
        if (this.renaming === null) {
            return html`<button
                type="button"
                class="rename-device"
                title=${t('Rename this device')}
                aria-label=${`${t('Rename this device')}: ${tag}`}
                @click=${() => this.#startRename(this.#ownName())}
            >
                ${tag}<span class="pencil-mark" aria-hidden="true">${icon('edit', 12)}</span>
            </button>`;
        }
        return html`<input
            class="device-label-input"
            type="text"
            autocomplete="off"
            spellcheck="false"
            aria-label=${t('Device name')}
            placeholder=${`#${o.ownDevice}`}
            .value=${this.renaming}
            @input=${(e: Event) => (this.renaming = (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.#saveRename();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.#endRename();
                }
            }}
            @blur=${() => this.#saveRename()}
        />`;
    }

    /** This device's label as the person gave it: '' while it is the client's own name. */
    #ownName(): string {
        return shortDeviceName(this.#omemo?.ownLabelRaw ?? '', '');
    }

    #startRename(current: string) {
        this.renaming = current;
        void this.updateComplete.then(() => {
            const input = this.renderRoot.querySelector<HTMLInputElement>('.device-label-input');
            input?.focus();
            input?.select();
        });
    }

    #endRename() {
        this.renaming = null;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>('.rename-device')?.focus());
    }

    /** The new name out when it changed; emptied, the device goes back to the client's name, shown as its #id. */
    #saveRename() {
        const o = this.#omemo;
        if (this.renaming === null || !o) return;
        const next = this.renaming.replace(/\s+/g, ' ').trim();
        if (next !== this.#ownName()) o.setOwnLabel(next);
        this.#endRename();
    }

    /**
     * A session's second line: its key folded to its first groups (this
     * device's own, or the key of the device it is, `row`) and that
     * device's trust, then the details; nothing where there is none of it.
     */
    #meta(x: Session, row: OmemoDevice | undefined, details: string) {
        const o = this.#omemo;
        const fp = o ? (x.here ? o.ownFingerprint : (row?.fingerprint ?? '')) : '';
        if (!fp && !details) return nothing;
        const key = this.#keyOf(x);
        const open = this.unfolded.has(key);
        const toggle = () => {
            const next = new Set(this.unfolded);
            if (open) next.delete(key);
            else next.add(key);
            this.unfolded = next;
        };
        const peek = fp
            ? html`<button
                  type="button"
                  class="key-peek"
                  aria-expanded=${open ? 'true' : 'false'}
                  title=${open ? t('Hide the fingerprint') : t('Show the fingerprint')}
                  aria-label=${`${open ? t('Hide the fingerprint') : t('Show the fingerprint')}: ${x.name}`}
                  @click=${toggle}
              >
                  ${icon('fingerprint', 14)}
                  ${open
                      ? nothing
                      : html`<span class="groups"
                                >${fingerprintGroups(fp)
                                    .slice(0, PEEK_GROUPS)
                                    .map((g) => html`<span style="--h:${groupHue(g)}deg">${g}</span>`)}</span
                            >`}
                  <span class="chevron">${icon('keyboardArrowDown', 14)}</span>
              </button>`
            : nothing;
        return html`<span class="meta">
                ${peek}${o && row && !x.here ? trustControl(this.store, o, row, true) : nothing}
                ${details ? html`<span class="details">${details}</span>` : nothing}
            </span>
            ${open && fp ? html`<aim-fingerprint class="key-full" compact colored .value=${fp} .ui=${this.store.ui}></aim-fingerprint>` : nothing}`;
    }

    #line(x: Session, now: number, row?: OmemoDevice) {
        const when =
            x.connected && x.since
                ? t('Connected since {date}', { date: sinceDate(x.since) })
                : x.firstSeen
                  ? t('Signed in {date}', { date: sinceDate(x.firstSeen) })
                  : '';
        const push = x.push && x.name !== t('Push notifications') ? t('Push notifications') : '';
        const details = [x.platform, x.ip, push].filter(Boolean).join(' · ');
        const status = this.#status(x, now);
        const time = x.here ? html`<span class="here-chip">${t('This device')}</span>` : status ? html`<span class="status">${status}</span>` : '';
        const tag = this.#tag(x, row);
        const renamable = x.here && !!this.#omemo?.ownDevice;
        return html`<li
            class="session ${x.here ? 'here' : ''} ${x.hibernated ? 'hibernated' : ''}"
            data-id=${x.id}
            title=${[x.resource, when, row && !x.here ? deviceName(row) : ''].filter(Boolean).join('\n') || nothing}
        >
            <span class="res">${deviceLine(x.form, x.name, renamable ? this.#ownTag(tag) : tag, time, formWord(x.form))}</span>
            ${this.#meta(x, row, details)}
        </li>`;
    }

    /** When it was seen, the "Devices" way: nothing while in use, else since when idle, waiting to resume, or last seen. */
    #status(x: Session, now: number): string {
        if (x.connected) return x.show || x.idleSince ? deviceSeen(x.show || 'available', '', x.idleSince, now).seen : '';
        if (x.hibernated) return t('Waiting to reconnect');
        return lastSeenText(x.lastSeen, now) || t('Not connected');
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-own-sessions': AimOwnSessions;
    }
}
