import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { formatLocale, t } from '../i18n/index.js';
import { CONTACT_TIME_IN_CHAT, showContactTimeInChat } from '../state/preferences.js';
import type { Store } from '../state/store.js';
import { isNightThere, localTime, msUntilNightThere, vcardProfiles } from '../state/vcard-profiles.js';
import { sharedStyles } from './shared-styles.js';

/** The longest one wait for nightfall is let run: a new look then, should the clock have moved. */
const LONGEST_WAIT = 6 * 3_600_000;

/**
 * "The time for asemeniv is 5:17 AM": one quiet line above a 1:1 chat's
 * composer while it is night where the contact is (21:00-06:59 in the TZ of
 * their vCard, state/vcard-profiles.ts `isNightThere`), worded as
 * Mattermost's. Off unless Appearance's "Show contact's time in chat" is on
 * (CONTACT_TIME_IN_CHAT; the user, 2026-11-19: "keep it in contact info
 * only" by default): plain dim text, no icon, nothing to close. Nothing by
 * day, nothing without a TZ. The card is the one Contact info reads, asked
 * once when the chat opens with the switch on and then from the cache.
 * While shown it follows the minute; by day one timer waits for their
 * nightfall.
 */
@customElement('aim-local-time-hint')
export class AimLocalTimeHint extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            /* Takes no room while there is nothing to say. */
            :host(:not([shown])) {
                display: none;
            }

            .hint {
                padding: 2px 4px 2px var(--gutter);
                font-size: var(--font-size-small);
                color: var(--text-dim);
                background: var(--surface);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property() acc = '';
    @property() jid = '';
    /** The name the chat shows. */
    @property() name = '';

    #off: (() => void) | null = null;
    #offSetting: (() => void) | null = null;
    #timer: ReturnType<typeof setTimeout> | null = null;
    /** The chat whose card was asked for, `acc jid`. */
    #asked = '';

    override connectedCallback(): void {
        super.connectedCallback();
        if (this.store && !this.#off) this.#off = vcardProfiles(this.store).subscribe(() => this.requestUpdate());
        this.#watchSetting();
    }

    #watchSetting(): void {
        this.#offSetting?.();
        this.#offSetting = null;
        if (!this.store || !this.isConnected) return;
        this.#offSetting = this.store.settings.subscribe((key) => {
            if (key === CONTACT_TIME_IN_CHAT) this.requestUpdate();
        });
        void this.store.settings.read(CONTACT_TIME_IN_CHAT).catch(() => '');
    }

    #on(): boolean {
        return showContactTimeInChat(this.store);
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
        this.#offSetting?.();
        this.#offSetting = null;
        this.#stop();
    }

    protected override willUpdate(changed: PropertyValues<this>): void {
        if (!this.store) return;
        if (changed.has('store')) {
            this.#off?.();
            this.#off = this.isConnected ? vcardProfiles(this.store).subscribe(() => this.requestUpdate()) : null;
            this.#watchSetting();
        }
        // Asked once per chat while the switch is on: the cache answers the rest (no network on a known card).
        const key = `${this.acc} ${this.jid}`;
        if (this.#on() && this.acc && this.jid && (this.#asked !== key || changed.has('store'))) {
            this.#asked = key;
            vcardProfiles(this.store).ensure(this.acc, this.jid);
        }
    }

    #tz(): string {
        return (this.store && this.acc && this.jid ? vcardProfiles(this.store).get(this.acc, this.jid)?.tz : '') ?? '';
    }

    override render() {
        const tz = this.#tz();
        const now = Date.now();
        if (!this.#on() || !tz || !isNightThere(tz, now)) return nothing;
        const time = localTime(tz, now, formatLocale());
        if (!time) return nothing;
        return html`<div class="hint" role="note">${t('The time for {name} is {time}', { time, name: this.name })}</div>`;
    }

    protected override updated(): void {
        this.toggleAttribute('shown', !!this.shadowRoot?.querySelector('.hint'));
        this.#stop();
        const tz = this.#tz();
        if (!this.#on() || !tz) return;
        const now = Date.now();
        // Shown: the next minute; by day: their nightfall. Neither for a TZ that is no zone.
        const wait = isNightThere(tz, now) ? 60_000 - (now % 60_000) + 50 : msUntilNightThere(tz, now);
        if (wait === null) return;
        this.#timer = setTimeout(() => {
            this.#timer = null;
            this.requestUpdate();
        }, Math.min(Math.max(wait, 1_000), LONGEST_WAIT));
    }

    #stop(): void {
        if (this.#timer !== null) clearTimeout(this.#timer);
        this.#timer = null;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-local-time-hint': AimLocalTimeHint;
    }
}
