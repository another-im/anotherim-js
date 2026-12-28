import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { Store } from '../state/store.js';
import { groupCallGrid, shownNick, type GridCall } from '../state/group-call-grid.js';
import { gridCallTitle } from '../state/ongoing-calls.js';
import { voicePlace, type PlaceView } from '../state/voice-place.js';
import { sameChat } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { sharedStyles } from './shared-styles.js';
import { callStripStyles } from './call-strip-styles.js';
import { icon, type IconName } from './icon.js';
import { SPEAKING_LEVEL } from './group-call-view.js';
import './avatar.js';
import { selfName } from '../state/self-chat.js';

/** How many faces the strip draws before "+N". */
const FACES = 8;
/** And on a phone (the strip's narrow media query). */
const NARROW_FACES = 2;

/**
 * A voice channel's call in place of the chat (state/voice-place.ts), the
 * shell's child of the chat view in its `top` slot:
 *
 *  - `call`: the call's grid (group-call-view.ts, as its sheet had it)
 *    where the timeline and the composer were;
 *  - `chat`: a strip over the channel's timeline: the faces of who is in
 *    it, ringed while they speak, Mute, Deafen, Leave, and the way back to
 *    the grid.
 */
@customElement('aim-voice-place')
export class AimVoicePlace extends LitElement {
    static override styles = [
        sharedStyles,
        callStripStyles,
        css`
            :host {
                display: flex;
                flex-direction: column;
                min-height: 0;
            }

            :host([view='call']) {
                flex: 1 1 auto;
            }

            aim-group-call-view {
                flex: 1 1 auto;
                min-height: 0;
            }

            .strip {
                gap: 8px;
            }

            /* The channel's name before the faces: they give way first. */
            .restore {
                flex: 0 1 auto;
                min-width: 3em;
                max-width: 40%;
            }

            .restore .name {
                max-width: 100%;
            }

            .more.narrow {
                display: none;
            }

            /* A phone: two faces, and how many more. */
            @media (max-width: 600px) {
                .faces .face:nth-child(n + 3),
                .more.wide {
                    display: none;
                }

                .more.narrow {
                    display: inline;
                }

                /* Four of a finger's size leave the name a place. */
                .quick {
                    gap: 2px;
                }
            }

            .faces {
                display: flex;
                align-items: center;
                /* One line of them: a face with no room goes to a second, out of sight, never cut in half. */
                flex-wrap: wrap;
                height: 32px;
                line-height: 32px;
                gap: 4px;
                flex: 1 1 0;
                min-width: 0;
                overflow: hidden;
            }

            .face {
                display: grid;
                flex: 0 0 auto;
                border-radius: 50%;
                box-shadow: 0 0 0 2px transparent;
                transition: box-shadow 120ms;
            }

            .face[data-speaking] {
                box-shadow: 0 0 0 2px var(--positive);
            }

            .more {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
            }

            .quick .expand {
                color: var(--text-primary);
                background: color-mix(in srgb, var(--text-primary) 14%, transparent);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** The call's `acc\nroom` key. */
    @property() key = '';
    @property({ reflect: true }) view: PlaceView = 'call';

    @state() private call: GridCall | null = null;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const grid = groupCallGrid(this.store);
        this.call = grid.call(this.key);
        this.#off = grid.subscribe(() => (this.call = grid.call(this.key)));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('key') && this.store) this.call = groupCallGrid(this.store).call(this.key);
    }

    override render() {
        const c = this.call;
        if (!c) return nothing;
        if (this.view === 'call') return html`<aim-group-call-view placed .store=${this.store} .key=${c.key}></aim-group-call-view>`;
        return this.#strip(c);
    }

    #strip(c: GridCall) {
        const grid = groupCallGrid(this.store);
        const name = gridCallTitle(this.store, c);
        const deaf = !!c.voice?.self_deaf;
        const faces = [
            // "You" for the tooltip, our own name for the picture's initial (issue #250).
            { id: 'self', acc: c.acc, jid: c.acc, name: t('You'), face: selfName(this.store, c.acc), speaking: !c.muted && loud(c.self) },
            ...c.participants.map((p) => ({
                id: p.nick,
                acc: c.acc,
                jid: p.jid,
                name: (p.jid && this.store.state.chats.find((x) => sameChat(x, c.acc, p.jid))?.name) || shownNick(p.nick),
                speaking: !p.audioMuted && loud(c.levels[p.nick]),
            })),
        ];
        const shown = faces.slice(0, FACES);
        return html`<div class="strip" data-key=${c.key} role="group" aria-label=${name}>
            <button class="restore" title=${t('Show the call')} aria-label=${t('Show the call')} @click=${() => voicePlace(this.store).toggleChat(c.key)}>
                <span class="name">${name}</span>
            </button>
            <div class="faces" role="list">
                ${repeat(
                    shown,
                    (f) => f.id,
                    (f) => html`<span class="face" role="listitem" data-face=${f.id} ?data-speaking=${f.speaking} title=${f.name}
                        ><aim-avatar style="--size:28px" .acc=${f.acc} .jid=${f.jid} .name=${'face' in f ? f.face : f.name} nobadge></aim-avatar
                    ></span>`,
                )}
                ${faces.length > shown.length ? html`<span class="more wide">+${faces.length - shown.length}</span>` : nothing}
                ${faces.length > NARROW_FACES ? html`<span class="more narrow">+${faces.length - NARROW_FACES}</span>` : nothing}
            </div>
            <div class="quick">
                ${this.#button('mute', c.muted ? 'micOff' : 'mic', t('Mute'), c.muted ? 'warning' : '', c.muted, () => grid.toggleMute(c.key))}
                ${this.#button('deafen', deaf ? 'headphonesOff' : 'headphones', t('Deafen'), deaf ? 'warning' : '', deaf, () => void grid.toggleDeafen(c.key))}
                ${this.#button('leave', 'callEnd', t('Leave'), 'negative', undefined, () => void grid.leave(c.key))}
                ${this.#button('expand', 'fullscreen', t('Show the call'), 'expand', undefined, () => voicePlace(this.store).toggleChat(c.key))}
            </div>
        </div>`;
    }

    #button(action: string, glyph: IconName, label: string, tone: string, pressed: boolean | undefined, run: () => void) {
        return html`<button
            class=${tone}
            data-action=${action}
            title=${label}
            aria-label=${label}
            aria-pressed=${pressed === undefined ? nothing : pressed ? 'true' : 'false'}
            @click=${run}
        >
            ${icon(glyph, 18)}
        </button>`;
    }
}

function loud(level: number | undefined): boolean {
    return level !== undefined && level >= SPEAKING_LEVEL;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-voice-place': AimVoicePlace;
    }
}
