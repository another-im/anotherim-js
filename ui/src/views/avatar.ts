import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { initials } from './format.js';
import { icon, type IconName } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import type { NetworkBadge } from '../state/network-badge.js';
import { cornerMark } from './corner-mark.js';
import { networkColors, networkMark } from './network-marks.js';
import { discHue, nickOf, tintOfJid, tintOfNick, unwatchTints, watchTints } from './tint.js';

/** What an <aim-avatar> asks for its picture; `Avatars` in the app. */
export interface AvatarSource {
    /** `near` false: what is known of it already, with nothing asked (the row is out of view). */
    src(acc: string, jid: string, near?: boolean): string;
    /** `changed(acc, jid)`: whether that JID's picture may be another now; none, every picture's may. */
    subscribe(fn: (changed?: (acc: string, jid: string) => boolean) => void): () => void;
}

let source: AvatarSource | null = null;
let unsubscribe: (() => void) | undefined;

/**
 * Point every avatar at the store's pictures. Module-level rather than passed
 * down, because an avatar is drawn in a dozen places and each would otherwise
 * thread the same object through three components to reach it.
 */
export function useAvatars(s: AvatarSource | null): void {
    unsubscribe?.();
    source = s;
    // One subscription for all of them: a change repaints the live avatars
    // of the JIDs it names (every one, when it names none). Each repaint is
    // cheap -- a lookup in a map and at most an attribute -- but a list of
    // thousands of rows hears thousands of changes as its pictures come in.
    unsubscribe = s?.subscribe((changed) => {
        for (const el of live) if (!changed || changed(el.acc, el.jid)) el.requestUpdate();
    });
    for (const el of live) el.requestUpdate();
}

const live = new Set<AimAvatar>();

/**
 * How far past the view's edge a face counts as near, in px: some ten rows,
 * so a scroll finds its pictures there. Engines without `scrollMargin`
 * (before Chromium 120) say a row is near as its first pixel shows.
 */
const NEAR_PX = 600;

/**
 * The faces near the view. A list shorter than the window's threshold
 * (row-window.ts) is drawn whole, and a face drawn used to ask for its
 * picture: 126 rows after an unlock, each a `visible` mark and, for a
 * contact with no picture, two questions to its server. Made on first use;
 * without an IntersectionObserver every face is near.
 */
let nearby: IntersectionObserver | null = null;

function watchNear(el: AimAvatar): boolean {
    if (typeof IntersectionObserver === 'undefined') return false;
    nearby ??= new IntersectionObserver(
        (entries) => {
            for (const e of entries) (e.target as AimAvatar).cameNear(e.isIntersecting);
        },
        { rootMargin: `${NEAR_PX}px`, scrollMargin: `${NEAR_PX}px` } as IntersectionObserverInit,
    );
    nearby.observe(el);
    return true;
}

/** Tests: forget the observer, so the next face makes one of the IntersectionObserver there is then. */
export function resetNearby(): void {
    nearby?.disconnect();
    nearby = null;
}

/** What an <aim-avatar> asks for its network badge; `networkBadges` in the app. */
export interface NetworkBadgeSource {
    badge(acc: string, jid: string, room: boolean): NetworkBadge | null;
    subscribe(fn: () => void): () => void;
}

let badges: NetworkBadgeSource | null = null;
let unsubscribeBadges: (() => void) | undefined;

/**
 * Point every avatar at the store's gateways for the network badge
 * (state/network-badge.ts), as `useAvatars` does for the pictures. Without
 * one no avatar wears a badge, nor asks anything.
 */
export function useNetworkBadges(s: NetworkBadgeSource | null): void {
    unsubscribeBadges?.();
    badges = s;
    unsubscribeBadges = s?.subscribe(() => {
        for (const el of live) el.requestUpdate();
    });
    for (const el of live) el.requestUpdate();
}

/**
 * A contact's picture, or a coloured initial when there is none. The real
 * image arrives later as a data URL from `avatar.data`, so the fallback is
 * what is drawn first and the swap must not move anything.
 *
 * With `acc` set it finds its own picture through `useAvatars`.
 *
 * The initial sits on an opaque disc in the XEP-0392 colour of the JID (or
 * of the nick, in a room), the colour tacky computed (`state/colors.ts`), so
 * the same contact is the same colour in every client. Until the colour has
 * arrived the disc is the dim text colour, and it is repainted when it does.
 *
 * The picture is drawn over a neutral surface with a hairline ring once it
 * has loaded, as `Avatar.qml` does: many avatars are transparent PNGs meant
 * to sit on white, and the coloured initial showing through would be wrong.
 */
@customElement('aim-avatar')
export class AimAvatar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: relative;
                display: inline-flex;
                width: var(--size, var(--avatar));
                height: var(--size, var(--avatar));
                flex: 0 0 auto;
                /* For the small face's query below. (Not for cqw letters:
                   WebKitGTK scales those by the page zoom twice.) */
                container-type: inline-size;
            }

            /* People round and rooms a rounded square, unless the workspace
               in front draws every face one shape (state/workspace-appearance.ts). */
            .shape {
                width: 100%;
                height: 100%;
                border-radius: var(--avatar-radius, 50%);
                display: grid;
                place-items: center;
                overflow: hidden;
                background: var(--tint, var(--text-dim));
                color: #fff;
                /* The letters (the owner, 2026-12-14, the latest mockup): the
                   interface's face at 600, 0.4 of the face, two letters
                   ("A.K.", "B C") 0.34 so they fit the circle (0.3 in the system's face). */
                font-family: var(--font);
                font-weight: 600;
                font-size: calc(var(--size, var(--avatar)) * 0.4);
                line-height: 1;
                white-space: nowrap;
                /* WebKit reads only the prefixed name. */
                -webkit-user-select: none;
                user-select: none;
                /* Room under the initial, to lift it where a small face's capital sits low; none by default. */
                padding-bottom: var(--initial-lift, 0);
            }

            /* The XEP-0392 colour's hue, muted to the design's 42 % and 40 %
               (the 2026-12-14 mockup), so no disc shouts and the white
               initial reads on every hue, Night and Day. */
            .shape--hued {
                background: hsl(var(--tint-hue) 42% 40%);
            }

            /* 0.34 in Fira Sans; the system's faces run wider (DejaVu Sans
               Bold's "M.K." 0.85 of the circle at 0.34), so Use system fonts
               sets --letters-two to 0.3 (theme.css). */
            .shape--two {
                font-size: calc(var(--size, var(--avatar)) * var(--letters-two, 0.34));
                letter-spacing: -0.02em;
            }

            /* A small face (24 px and under: a member's, a menu's) has room
               for one letter only. */
            .ini--one {
                display: none;
            }

            @container (max-width: 24px) {
                .shape--two {
                    font-size: calc(var(--size, var(--avatar)) * 0.4);
                    letter-spacing: 0;
                }

                .ini--full {
                    display: none;
                }

                .ini--one {
                    display: inline;
                }
            }

            /* The letter face's depth, the mockup's (.av .face): a light
               edge at the top, a shade rising from the bottom, both gone
               with Visual effects off (--fx 0). */
            .shape--letters {
                box-shadow:
                    inset 0 1px 0 rgb(255 255 255 / calc(var(--fx, 1) * 18%)),
                    inset 0 calc(var(--size, var(--avatar)) * -0.12) calc(var(--size, var(--avatar)) * 0.24) rgb(0 0 0 / calc(var(--fx, 1) * 15%));
            }

            /* A mark in place of a face: the picker's "by address" person. */
            .shape--mark {
                background: var(--accent-fill);
            }
            .shape--mark svg {
                width: 55%;
                height: 55%;
                fill: currentColor;
            }
            .shape--picture {
                background: var(--surface);
                box-shadow: inset 0 0 0 var(--hairline-width) var(--hairline);
            }

            /* The network a contact lives on, through a gateway: its mark on
               a disc of its colour at the top left, opposite the presence
               dot at the bottom right, which every contact keeps beside it
               (the user, 2026-11-07: "the old style: the presence dot back
               in its usual corner for every contact, Telegram ones included,
               and the network badge in the top-left corner"; this supersedes
               2026-11-04's "move the network badge to the same place where
               the online indicator is", which hid the dot). The dot's box
               mirrored (corner-mark.ts; the user, 2026-11-12: one size, one
               distance from the picture's edge): 12px on the chat list's
               40px faces, bigger faces scaling it up to 24px, centred on the
               round picture's edge at 45 degrees. */
            .net {
                ${cornerMark}
                left: var(--corner-mark-offset);
                top: var(--corner-mark-offset);
                background: var(--net);
                display: grid;
                place-items: center;
            }
            /* The mark fills the disc inside the ring; the drawings keep 2
               of their 16 units clear at each side, the paper plane less. */
            .net svg {
                width: 100%;
                height: 100%;
                fill: none;
                stroke: #fff;
                stroke-width: 2.2;
                stroke-linecap: round;
                stroke-linejoin: round;
            }
            .net svg .fill {
                fill: #fff;
                stroke: none;
            }

            :host([room]) .shape {
                border-radius: var(--avatar-radius-room, 50%);
            }


            /* Block and absolutely sized: WebKit gives an inline <img> in a
               grid cell a baseline gap, and object-fit needs a box to fill.
               Never dragged: WebKit picks an <img> up as soon as a press on
               it slips a few pixels, so a quick click on a face that opens
               something (the list's title, the drawer's My profile) became
               a drag of the picture, its ghost on the pointer and the click
               lost (2026-12-12). */
            img {
                display: block;
                width: 100%;
                height: 100%;
                object-fit: cover;
                border-radius: inherit;
                -webkit-user-drag: none;
            }
        `,
    ];

    /** The JID the colour is derived from. */
    @property({ type: String }) jid = '';

    /** The display name the initial comes from. */
    @property({ type: String }) name = '';

    /**
     * In a room, the occupant's nick: the colour is then the nick's (XEP-0392
     * §5.2), not the room JID's, so two occupants of one room differ.
     */
    @property({ type: String }) nick = '';

    /** The account the JID is a contact of; enables the lookup. */
    @property({ type: String }) acc = '';

    @property({ type: Boolean, reflect: true }) room = false;

    /** An icon drawn instead of a picture or an initial (`views/icons.ts`). */
    @property({ type: String }) mark: IconName | '' = '';

    /**
     * The JID whose network the badge names, when it is not `jid`: a room
     * occupant's real JID, where the room tells it. '' for `jid` itself.
     */
    @property({ type: String }) via = '';

    /** No network badge, where the picture is one of a run (a chat's messages). */
    @property({ type: Boolean }) nobadge = false;

    /** Whether the face is in view or near it (`watchNear`): only then is its picture asked for. */
    #near = false;

    override connectedCallback() {
        super.connectedCallback();
        live.add(this);
        this.#near = !watchNear(this);
        watchTints(this);
    }

    /** The observer's word, once as it is watched and at each crossing. */
    cameNear(near: boolean): void {
        if (near === this.#near) return;
        this.#near = near;
        if (near) this.requestUpdate();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        live.delete(this);
        nearby?.unobserve(this);
        unwatchTints(this);
    }

    /** The XEP-0392 colour this avatar's disc takes, '' while unknown. */
    tint(): string {
        if (this.nick) return tintOfNick(this.nick);
        return tintOfJid(this.jid || this.name);
    }

    override render() {
        // With no name, an occupant's initial is their nick's, the resource
        // of `room/nick` -- never the room's local part.
        const label = this.name || this.nick || nickOf(this.jid) || this.jid;
        if (this.mark) {
            return html`<div class="shape shape--mark" role="img" aria-label=${label}>${icon(this.mark, 24)}</div>`;
        }
        const src = this.acc && source ? source.src(this.acc, this.jid, this.#near) : '';
        const tint = src ? '' : this.tint();
        const badge = this.acc && badges && !this.nobadge ? badges.badge(this.acc, this.via || this.jid, this.room) : null;
        const hue = discHue(tint);
        const ini = src ? null : initials(label, { room: this.room });
        const two = !!ini && ini.full !== ini.one;
        return html`<div
            class="shape ${src ? 'shape--picture' : 'shape--letters'} ${hue ? 'shape--hued' : ''} ${two ? 'shape--two' : ''}"
            style=${tint ? (hue ? `--tint:${tint};--tint-hue:${hue}` : `--tint:${tint}`) : nothing}
            role="img"
            aria-label=${label}
        >
            ${src
                ? html`<img src=${src} alt="" decoding="async" draggable="false" />`
                : two
                  ? html`<span class="ini ini--full">${ini!.full}</span><span class="ini ini--one">${ini!.one}</span>`
                  : ini!.one}
        </div>
        ${badge
            ? html`<span
                  class="net net--${badge.network}"
                  style="--net:${networkColors[badge.network]}"
                  role="img"
                  aria-label=${badge.label}
                  title=${badge.label}
                  >${networkMark(badge.network)}</span
              >`
            : nothing}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-avatar': AimAvatar;
    }
}
