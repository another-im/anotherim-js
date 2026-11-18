import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { formatLocale, t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { isNightThere, localTime, msUntilNightThere, vcardProfiles } from '../state/vcard-profiles.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';

/*
 * The chats whose hint was closed, as `acc jid` -> the reader's day it was
 * closed on (`Date.toDateString`): it stays closed for that chat for the
 * rest of the day. Kept in memory only, so a restart shows it again.
 */
const closed = new Map<string, string>();

function today(now: number): string {
    return new Date(now).toDateString();
}

/** Whether the hint was closed for this chat today. */
export function localTimeHintClosed(acc: string, jid: string, now = Date.now()): boolean {
    return closed.get(`${acc} ${jid}`) === today(now);
}

/** Close the hint for this chat until the reader's day ends. */
export function closeLocalTimeHint(acc: string, jid: string, now = Date.now()): void {
    closed.set(`${acc} ${jid}`, today(now));
}

/** Forget every closed hint (tests). */
export function resetLocalTimeHints(): void {
    closed.clear();
}

/** The longest one wait for nightfall is let run: a new look then, should the clock have moved. */
const LONGEST_WAIT = 6 * 3_600_000;

/**
 * "It's 5:17 AM for asemeniv": one quiet line above a 1:1 chat's composer
 * while it is night where the contact is (21:00-06:59 in the TZ of their
 * vCard, state/vcard-profiles.ts `isNightThere`; the user, 2026-11-18,
 * after Slack's "The time for ... is 5:17 AM"). Nothing by day, nothing
 * without a TZ. The card is the one Contact info reads, asked once when the
 * chat opens and then from the cache. While shown it follows the minute;
 * by day one timer waits for their nightfall. Its close keeps it away
 * from this chat for the rest of the day.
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
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 2px 4px 2px var(--gutter);
                font-size: var(--font-size-small);
                color: var(--text-dim);
                background: var(--surface);
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .hint > svg {
                flex: none;
            }

            .text {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .tool {
                --tool-button: 28px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property() acc = '';
    @property() jid = '';
    /** The name the chat shows. */
    @property() name = '';

    #off: (() => void) | null = null;
    #timer: ReturnType<typeof setTimeout> | null = null;

    override connectedCallback(): void {
        super.connectedCallback();
        if (this.store && !this.#off) this.#off = vcardProfiles(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
        this.#stop();
    }

    protected override willUpdate(changed: PropertyValues<this>): void {
        if (!this.store) return;
        if (changed.has('store')) {
            this.#off?.();
            this.#off = this.isConnected ? vcardProfiles(this.store).subscribe(() => this.requestUpdate()) : null;
        }
        // Asked once per chat: the cache answers the rest (no network on a known card).
        if (changed.has('acc') || changed.has('jid') || changed.has('store')) vcardProfiles(this.store).ensure(this.acc, this.jid);
    }

    #tz(): string {
        return (this.store && this.acc && this.jid ? vcardProfiles(this.store).get(this.acc, this.jid)?.tz : '') ?? '';
    }

    override render() {
        const tz = this.#tz();
        const now = Date.now();
        if (!tz || localTimeHintClosed(this.acc, this.jid, now) || !isNightThere(tz, now)) return nothing;
        const time = localTime(tz, now, formatLocale());
        if (!time) return nothing;
        return html`<div class="hint" role="note">
            ${icon('moon', 16)}<span class="text" title=${tz}>${t("It's {time} for {name}", { time, name: this.name })}</span>
            <button type="button" class="tool close" title=${t('Dismiss')} aria-label=${t('Dismiss')} @click=${this.#close}>${icon('close', 16)}</button>
        </div>`;
    }

    protected override updated(): void {
        this.toggleAttribute('shown', !!this.shadowRoot?.querySelector('.hint'));
        this.#stop();
        const tz = this.#tz();
        if (!tz || localTimeHintClosed(this.acc, this.jid)) return;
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

    #close = (): void => {
        closeLocalTimeHint(this.acc, this.jid);
        this.requestUpdate();
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-local-time-hint': AimLocalTimeHint;
    }
}
