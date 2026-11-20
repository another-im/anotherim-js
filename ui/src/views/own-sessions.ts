import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { accountsState } from '../state/accounts.js';
import { deviceSeen } from '../state/idle.js';
import { NO_DEVICE, readThisDevice, type ThisDevice } from '../state/this-device.js';
import { omemoForSessions, readSessions, type Session, type Sessions } from '../state/sessions.js';
import { omemoDevices, type OmemoDevice, type OmemoDevices } from '../state/omemo.js';
import { fingerprintGroups, groupHue } from './fingerprint.js';
import { deviceName, trustControl, trustControlStyles } from './trust-list.js';
import { sharedStyles } from './shared-styles.js';
import { card, noteRow, settingsStyles } from './settings-rows.js';
import { icon } from './icon.js';
import { presenceTones } from './chat-row-styles.js';
import { seenAgo, sinceDate } from './format.js';
import { formIcon } from '../state/peer-presence.js';
import './fingerprint.js';

/** How many of a key's groups a folded row shows. */
const PEEK_GROUPS = 2;

/** A day, in ms: a last seen within it says how long ago, past it the date. */
const DAY_MS = 86_400_000;

/** A device form in words, for a session whose operating system is not known. */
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
 * My profile's sessions card (state/sessions.ts): every session of our
 * account, online now and signed in but not connected, each with its
 * software and device, its operating system (or device form), the address
 * it connects from where the server says, and when it signed in and was
 * last seen; this device first and marked "this device". Read only:
 * ending a session waits for 0.8 (the user, 2026-10-27: "For now just show
 * active sessions in My profile"). On a server without XEP-0494, the
 * devices online now, from our presence, and a line saying so.
 *
 * Each session that is one of our OMEMO devices (`omemoForSessions`: its
 * resource is the one libtacky last saw the device send from, else its
 * name is the device's label, and no other session or device shares it)
 * shows that device's key, its first groups in their colours and the rest
 * on a tap, and its trust with the Encryption window's own trust menu
 * (trust-list.ts `trustControl`); this device shows its own key and no
 * trust (the user, 2026-11-20: "the devices should have its omemo fprint
 * (elegant way) and trust lock itself, without needing to go to
 * 'Encryption' menu"). A session no device answers to shows nothing more.
 */
@customElement('aim-own-sessions')
export class AimOwnSessions extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        presenceTones,
        trustControlStyles,
        css`
            :host {
                display: block;
            }

            .group {
                padding: 10px 16px 4px;
                font-size: var(--font-size-small);
                font-weight: 600;
                color: var(--text-dim);
            }

            ul.sessions {
                list-style: none;
                margin: 0;
                padding: 0;
                display: grid;
            }

            ul.sessions > li + li {
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .session {
                display: flex;
                align-items: center;
                gap: 12px;
                min-height: 52px;
                padding: 8px 8px 8px 16px;
                min-width: 0;
            }

            .session > .glyph {
                flex: none;
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border-radius: 50%;
                background: var(--surface-2, var(--hairline));
                color: var(--text-dim);
            }

            .session.here > .glyph {
                color: var(--accent);
            }

            .session > .text {
                flex: 1 1 auto;
                min-width: 0;
                display: grid;
                gap: 1px;
            }

            /* Said whole, on more lines where the width is short: a name cut off says nothing. */
            .session .name,
            .session .sub {
                overflow-wrap: anywhere;
            }

            .session .device {
                color: var(--text-dim);
            }

            .session .sub {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .session .dot {
                display: inline-block;
                width: 8px;
                height: 8px;
                margin-right: 6px;
                border-radius: 50%;
                background: var(--text-dim);
                vertical-align: middle;
            }

            /* The key and its trust: one quiet line under the details. */
            .omemo {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                column-gap: 10px;
                row-gap: 2px;
                margin-top: 2px;
                min-width: 0;
            }

            .key-peek {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                min-height: 26px;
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

            /* Which key of the OMEMO keys window the trust is for (RV18 L1). */
            .omemo .key-of {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .omemo .trust {
                height: 26px;
                font-size: var(--font-size-small);
            }

            .key-full {
                --fingerprint-size: var(--font-size-small);
            }

            .here-chip {
                flex: none;
                font-size: var(--font-size-small);
                color: var(--accent);
                padding-right: 8px;
            }

        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The list, null until the first answer. */
    @state() private sessions: Sessions | null = null;

    /** The sessions whose whole key is shown, by `#keyOf`. */
    @state() private unfolded: ReadonlySet<string> = new Set();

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
            // disconnect; since libtacky 1.2.26 a fresh session too): read again.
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
        return card({ title: t('Sessions'), cls: 'sessions' }, rows);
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
     * A session's OMEMO line: this device's own key, or the key of the
     * device it is (`row`) and that device's trust; nothing for neither.
     */
    #omemoLine(x: Session, row: OmemoDevice | undefined) {
        const o = this.#omemo;
        const fp = x.here ? (o?.ownFingerprint ?? '') : (row?.fingerprint ?? '');
        if (!o || !fp) return nothing;
        const key = this.#keyOf(x);
        const open = this.unfolded.has(key);
        const groups = fingerprintGroups(fp);
        const toggle = () => {
            const next = new Set(this.unfolded);
            if (open) next.delete(key);
            else next.add(key);
            this.unfolded = next;
        };
        return html`<span class="omemo">
                <button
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
                                  >${groups.slice(0, PEEK_GROUPS).map((g) => html`<span style="--h:${groupHue(g)}deg">${g}</span>`)}</span
                              >`}
                    <span class="chevron">${icon('keyboardArrowDown', 14)}</span>
                </button>
                ${row && !x.here
                    ? html`<span class="key-of">${deviceName(row)}</span>${trustControl(this.store, o, row, true)}`
                    : nothing}
            </span>
            ${open ? html`<aim-fingerprint class="key-full" compact colored .value=${fp} .ui=${this.store.ui}></aim-fingerprint>` : nothing}`;
    }

    #line(x: Session, now: number, row?: OmemoDevice) {
        const what = [x.platform || formWord(x.form), x.ip].filter(Boolean).join(' · ');
        const status = this.#status(x, now);
        const when =
            x.connected && x.since
                ? t('Connected since {date}', { date: sinceDate(x.since) })
                : x.firstSeen
                  ? t('Signed in {date}', { date: sinceDate(x.firstSeen) })
                  : '';
        const push = x.push && x.name !== t('Push notifications') ? t('Push notifications') : '';
        const tail = [what, when, push].filter(Boolean).join(' · ');
        return html`<li class="session ${x.here ? 'here' : ''} ${x.hibernated ? 'hibernated' : ''}" data-id=${x.id} title=${x.resource || nothing}>
            <span class="glyph">${icon(formIcon(x.form), 18)}</span>
            <span class="text">
                <span class="name">${x.name}${x.device ? html` <span class="device">· ${x.device}</span>` : nothing}</span>
                <span class="sub status"><span class="dot dot--${status.tone}"></span>${status.text}</span>
                ${tail ? html`<span class="sub details">${tail}</span>` : nothing}
                ${this.#omemoLine(x, row)}
            </span>
            ${x.here ? html`<span class="here-chip">${t('this device')}</span>` : nothing}
        </li>`;
    }

    /** The status line: online (with its presence where we have it), waiting to resume, or last seen. */
    #status(x: Session, now: number): { tone: string; text: string } {
        if (x.connected) {
            if (x.show || x.idleSince) return deviceSeen(x.show || 'available', '', x.idleSince, now);
            return { tone: 'good', text: t('Online') };
        }
        if (x.hibernated) return { tone: 'busy', text: t('Waiting to reconnect') };
        return { tone: 'off', text: lastSeenText(x.lastSeen, now) || t('Not connected') };
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-own-sessions': AimOwnSessions;
    }
}
