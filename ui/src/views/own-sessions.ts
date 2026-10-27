import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { accountsState } from '../state/accounts.js';
import { deviceSeen } from '../state/idle.js';
import { NO_DEVICE, readThisDevice, type ThisDevice } from '../state/this-device.js';
import { readSessions, type Session, type Sessions } from '../state/sessions.js';
import { sharedStyles } from './shared-styles.js';
import { card, noteRow, settingsStyles } from './settings-rows.js';
import { icon } from './icon.js';
import { presenceTones } from './chat-row-styles.js';
import { seenAgo, sinceDate } from './format.js';
import { formIcon } from '../state/peer-presence.js';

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
 */
@customElement('aim-own-sessions')
export class AimOwnSessions extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        presenceTones,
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
            // One of our devices coming or going: read again.
            this.store.backend.on('presence', 'Changed', (args) => {
                if (String(args.acc ?? '') === this.acc && String(args.jid ?? '') === this.acc) void this.refresh();
            }),
        ];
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
            if (s.online.length) rows.push(this.#group(t('Online now'), s.online, now, 'online'));
            if (s.signedIn.length) rows.push(this.#group(t('Signed in, not connected'), s.signedIn, now, 'signed-in'));
            if (!s.managed) rows.push(noteRow(t("Your server doesn't list sessions: these are your devices online now."), { cls: 'unmanaged' }));
        }
        return card({ title: t('Sessions'), cls: 'sessions' }, rows);
    }

    #group(caption: string, list: Session[], now: number, cls: string) {
        return html`<div class="block ${cls}">
            <div class="group" role="heading" aria-level="4">${caption}</div>
            <ul class="sessions">
                ${list.map((x) => this.#line(x, now))}
            </ul>
        </div>`;
    }

    #line(x: Session, now: number) {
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
