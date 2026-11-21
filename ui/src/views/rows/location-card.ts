import { LitElement, css, html, nothing } from 'lit';
import { keyOf } from '../../protocol/message-key.js';
import { customElement, property } from 'lit/decorators.js';
import type { Message } from '../../protocol/model.js';
import { t } from '../../i18n/index.js';
import { coordinates, mapsUrl } from '../../state/content.js';
import { sharedStyles } from '../shared-styles.js';
import { icon } from '../icon.js';
import { clock } from '../format.js';
import { cardEvent, cardStyles } from './card-styles.js';

/**
 * A shared place (XEP-0080, libtacky's content `location`): its name and
 * address when the sender gave them (a Telegram venue), the coordinates and
 * how near, and "Open in maps" -- the geo: URI on Android, OpenStreetMap's
 * page elsewhere (state/content.ts `mapsUrl`). No map is drawn: a tile
 * fetched for the card would tell its server which place was shared (the
 * user's answer to the content spec's Q3).
 *
 * A live location (https://ns.another.im/live-location/0) says until when it runs and
 * when it last moved -- its moves arrive as `message <Edited>`, so the row's
 * `edited_ts` is that -- and "Live location ended" once it stopped or ran
 * out.
 */
@customElement('aim-location-card')
export class AimLocationCard extends LitElement {
    static override styles = [
        sharedStyles,
        cardStyles,
        css`
            .heading {
                display: inline-block;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;

    override render() {
        const m = this.message;
        const c = m?.content;
        if (!m || c?.type !== 'location') return nothing;
        const lat = Number(c.lat);
        const lon = Number(c.lon);
        const where = Number.isFinite(lat) && Number.isFinite(lon);
        const name = (c.name ?? '').trim();
        const address = (c.address || c.text || '').trim();
        const accuracy = Number(c.accuracy) || 0;
        const live = liveLine(m);
        const until = Number(c.live_until) || 0;
        if (!c.live_stopped && until > Date.now() * 1000) this.#arm(until);
        return html`<div class="card">
                <span class="glyph">${icon('mapPin', 22)}</span>
                <div class="what">
                    <span class="title">${name || (live ? t('Live location') : t('Location'))}</span>
                    ${address && address !== name ? html`<span class="line address">${address}</span>` : nothing}
                    ${where
                        ? html`<span class="line coords"
                              >${coordinates(lat, lon)}${accuracy ? html` · ${t('within {n} m', { n: Math.round(accuracy) })}` : nothing}</span
                          >`
                        : nothing}
                    ${live ? html`<span class="line live">${live}</span>` : nothing}
                </div>
            </div>
            ${where
                ? html`<div class="actions">
                      <a class="act open-maps" href=${mapsUrl(lat, lon)} target="_blank" rel="noopener noreferrer">${icon('openInNew', 14)}${t('Open in maps')}</a>
                      <button class="act copy" type="button" @click=${() => cardEvent(this, keyOf(m), { action: 'copy', text: coordinates(lat, lon) })}>
                          ${icon('contentCopy', 14)}${t('Copy coordinates')}
                      </button>
                      ${c.uri && /^https?:\/\//i.test(c.uri)
                          ? html`<a class="act venue" href=${c.uri} title=${c.uri} target="_blank" rel="noopener noreferrer" data-ask="">${icon('link', 14)}${t('About the place')}</a>`
                          : nothing}
                  </div>`
                : nothing}`;
    }

    /**
     * One timer per card, at the live location's end, so "Live until …"
     * turns to "Live location ended" when that time passes although no stop
     * came (the sender's phone died), as the poll card does for its deadline
     * (audit 2026-11-02 U4-6). A timer runs at most ~24 days (setTimeout's
     * limit); one further off is re-armed when it fires, and an end moved
     * later by an update re-arms on the draw the early firing makes.
     */
    #timer: ReturnType<typeof setTimeout> | undefined;

    #arm(untilUs: number) {
        if (this.#timer !== undefined || !this.isConnected) return;
        const left = Math.max(0, untilUs / 1000 - Date.now());
        this.#timer = setTimeout(() => {
            this.#timer = undefined;
            this.requestUpdate();
        }, Math.min(left + 50, 2 ** 31 - 1));
    }

    override connectedCallback() {
        super.connectedCallback();
        // Back in the page (a list re-attaching its rows): draw again, which
        // arms the timer anew if the end is still ahead.
        if (this.hasUpdated) this.requestUpdate();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this.#timer);
        this.#timer = undefined;
    }
}

/**
 * A live location's line: "Live until 18:00 · updated 14:02", "Live
 * location ended" once stopped or past its end, '' for a still place.
 * `now` is microseconds, for the tests.
 */
export function liveLine(m: Message, now = Date.now() * 1000): string {
    const c = m.content;
    const until = Number(c?.live_until) || 0;
    if (!until) return '';
    if (c?.live_stopped || until <= now) return t('Live location ended');
    const updated = m.edited_ts || m.timestamp;
    const heading = c?.heading === undefined || c?.heading === null ? '' : ` · ${t('heading {n}°', { n: Math.round(Number(c.heading)) })}`;
    return `${t('Live until {time}', { time: clock(until) })} · ${t('updated {time}', { time: clock(updated) })}${heading}`;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-location-card': AimLocationCard;
    }
}
