import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { initial } from './format.js';
import { icon, type IconName } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { nickOf, tintOfJid, tintOfNick, unwatchTints, watchTints } from './tint.js';

/** What an <aim-avatar> asks for its picture; `Avatars` in the app. */
export interface AvatarSource {
    src(acc: string, jid: string): string;
    subscribe(fn: () => void): () => void;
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
    // One subscription for all of them: a change repaints every live avatar,
    // which is cheap -- each is a lookup in a map and at most an attribute.
    unsubscribe = s?.subscribe(() => {
        for (const el of live) el.requestUpdate();
    });
    for (const el of live) el.requestUpdate();
}

const live = new Set<AimAvatar>();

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
                display: inline-flex;
                width: var(--size, var(--avatar));
                height: var(--size, var(--avatar));
                flex: 0 0 auto;
            }

            .shape {
                width: 100%;
                height: 100%;
                border-radius: 50%;
                display: grid;
                place-items: center;
                overflow: hidden;
                background: var(--tint, var(--text-dim));
                color: #fff;
                font-weight: 600;
                user-select: none;
            }

            /* A room is square-ish, so a list of chats can be read at a glance. */
            .shape--room {
                border-radius: 25%;
            }

            /* A mark in place of a face: Saved messages' bookmark. */
            .shape--mark {
                background: var(--accent);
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

            /* Block and absolutely sized: WebKit gives an inline <img> in a
               grid cell a baseline gap, and object-fit needs a box to fill. */
            img {
                display: block;
                width: 100%;
                height: 100%;
                object-fit: cover;
                border-radius: inherit;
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

    @property({ type: Boolean }) room = false;

    /** An icon drawn instead of a picture or an initial (`views/icons.ts`). */
    @property({ type: String }) mark: IconName | '' = '';

    override connectedCallback() {
        super.connectedCallback();
        live.add(this);
        watchTints(this);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        live.delete(this);
        unwatchTints(this);
    }

    /** The XEP-0392 colour this avatar's disc takes, '' while unknown. */
    tint(): string {
        if (this.nick) return tintOfNick(this.nick);
        return tintOfJid(this.jid || this.name);
    }

    override render() {
        // With no name, an occupant's initial is their nick's, the resource
        // of `room/nick` -- never the room's local part (#43, tlasol: "your
        // messages show “T” (from “Team”) instead of your avatar").
        const label = this.name || this.nick || nickOf(this.jid) || this.jid;
        if (this.mark) {
            return html`<div class="shape shape--mark" role="img" aria-label=${label}>${icon(this.mark, 24)}</div>`;
        }
        const src = this.acc && source ? source.src(this.acc, this.jid) : '';
        const tint = src ? '' : this.tint();
        return html`<div
            class="shape ${this.room ? 'shape--room' : ''} ${src ? 'shape--picture' : ''}"
            style=${tint ? `--tint:${tint}` : nothing}
            role="img"
            aria-label=${label}
        >
            ${src ? html`<img src=${src} alt="" decoding="async" />` : initial(label)}
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-avatar': AimAvatar;
    }
}
