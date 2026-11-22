import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { roomOf } from '../protocol/model.js';
import type { Muc2Channel } from '../protocol/muc2.js';
import { muc2 } from '../state/muc2.js';
import { muc2Voice, type VoiceOccupant } from '../state/muc2-voice.js';
import { gridKey, groupCallGrid } from '../state/group-call-grid.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import './avatar.js';

/*
 * A MUC2 room's voice channel on its page (the MUC2 design §7): the
 * channel's row, which joins its call (or brings the call's grid back
 * while we are in it), and under it who is in the call now, from the
 * channel's occupancy that the row follows while it is on the page
 * (state/muc2-voice.ts `watch`): each one's nick and marks -- muted
 * (by themselves or a moderator), deafened, camera, a live screen, a raised
 * hand -- and, for a member who may, the participant's menu with the
 * moderator's actions (`voiceMenu`, which the call's grid opens too).
 */

/** Whether we may act on others in a voice channel: a moderator's mutes, or moving them. */
export function mayModerate(store: Store, acc: string, channel: string): { mute: boolean; move: boolean } {
    const m = muc2(store);
    return { mute: m.can(acc, channel, 'mute-members') === true, move: m.can(acc, channel, 'move-members') === true };
}

/** The other voice channels of the channel's room, a move's targets. */
function otherVoiceChannels(store: Store, acc: string, channel: string): Muc2Channel[] {
    const room = muc2Voice(store).info(acc, channel)?.room;
    if (!room) return [];
    return (muc2(store).channels(acc, room) ?? []).filter((c) => c.kind === 'voice' && roomOf(c.jid).toLowerCase() !== roomOf(channel).toLowerCase());
}

/**
 * A participant's menu for a moderator: mute or unmute their microphone,
 * stop their camera or their screen, deafen or undeafen them (mute-members),
 * disconnect them or move them to another voice channel of the room
 * (move-members), and on a stage make them a speaker or send them back to
 * the audience. Empty when we may do none of it (or it is us).
 */
export function voiceMenu(store: Store, acc: string, channel: string, o: VoiceOccupant, at: { x: number; y: number; top?: number }): MenuItem[] {
    if (o.self) return [];
    const may = mayModerate(store, acc, channel);
    const v = muc2Voice(store);
    const act = (a: Parameters<typeof v.moderate>[3]) => () => void v.moderate(acc, channel, o.occupant_id, a);
    const items: MenuItem[] = [];
    if (may.mute) {
        items.push(
            o.server_mute
                ? { label: t('Unmute'), icon: 'mic', run: act({ action: 'server_mute', value: false }) }
                : { label: t('Mute'), icon: 'micOff', run: act({ action: 'server_mute', value: true }) },
        );
        if (o.camera || o.server_mute_camera)
            items.push(
                o.server_mute_camera
                    ? { label: t('Allow camera'), icon: 'videoCam', run: act({ action: 'server_mute', value: false, media: 'camera' }) }
                    : { label: t('Stop camera'), icon: 'videoCamOff', run: act({ action: 'server_mute', value: true, media: 'camera' }) },
            );
        if (o.screen || o.server_mute_screen)
            items.push(
                o.server_mute_screen
                    ? { label: t('Allow screen sharing'), icon: 'screenShare', run: act({ action: 'server_mute', value: false, media: 'screen' }) }
                    : { label: t('Stop screen sharing'), icon: 'screenShare', run: act({ action: 'server_mute', value: true, media: 'screen' }) },
            );
        items.push(
            o.server_deaf
                ? { label: t('Undeafen'), icon: 'headphones', run: act({ action: 'server_deaf', value: false }) }
                : { label: t('Deafen'), icon: 'headphonesOff', run: act({ action: 'server_deaf', value: true }) },
        );
        if (v.info(acc, channel)?.stage)
            items.push(
                o.speaker
                    ? { label: t('Move to audience'), icon: 'volumeOff', run: act({ action: 'speaker', value: false }) }
                    : { label: t('Make speaker'), icon: 'volumeUp', run: act({ action: 'speaker', value: true }) },
            );
    }
    if (may.move) {
        const targets = otherVoiceChannels(store, acc, channel);
        if (targets.length)
            items.push({
                label: t('Move to…'),
                icon: 'forwardTo',
                more: true,
                separator: may.mute,
                run: () =>
                    store.ui.menu({
                        x: at.x,
                        y: at.y,
                        ...(at.top !== undefined ? { above: at.top } : {}),
                        title: t('Move to…'),
                        items: targets.map((c) => ({ label: c.name || c.jid, icon: 'volumeUp', run: act({ action: 'move', to: c.jid }) })),
                    }),
            });
        items.push({ label: t('Disconnect'), icon: 'callEnd', danger: true, separator: may.mute && !targets.length, run: act({ action: 'disconnect' }) });
    }
    return items;
}

/** Open a participant's menu under a button (its right edge at the button's). */
export function openVoiceMenu(store: Store, acc: string, channel: string, o: VoiceOccupant, at: { x: number; y: number; top?: number }): void {
    const items = voiceMenu(store, acc, channel, o, at);
    if (items.length) store.ui.menu({ x: Math.max(0, at.x - 240), y: at.y + 4, ...(at.top !== undefined ? { above: at.top - 4 } : {}), title: o.nick, items });
}

/** A participant's marks, in the order the row draws them: microphone, deafened, camera, screen, hand. */
export function occupantMarks(o: VoiceOccupant, size = 14) {
    const mark = (name: string, glyph: Parameters<typeof icon>[0], word: string) =>
        html`<span class="mark" data-mark=${name} role="img" aria-label=${word} title=${word}>${icon(glyph, size)}</span>`;
    return html`${o.server_mute ? mark('server-mute', 'micOff', t('Muted by a moderator')) : o.self_mute ? mark('muted', 'micOff', t('Muted')) : nothing}${o.server_deaf
        ? mark('server-deaf', 'headphonesOff', t('Deafened by a moderator'))
        : o.self_deaf
          ? mark('deaf', 'headphonesOff', t('Deafened'))
          : nothing}${o.camera ? mark('camera', 'videoCam', t('Camera on')) : nothing}${o.screen
        ? html`<span class="live" data-mark="screen" title=${t('Sharing screen')}>${t('Live')}</span>`
        : nothing}${o.hand ? mark('hand', 'hand', t('Hand raised')) : nothing}`;
}

@customElement('aim-muc2-voice-channel')
export class AimMuc2VoiceChannel extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                flex: 1;
                min-width: 0;
            }

            button.pick {
                display: flex;
                width: 100%;
                min-width: 0;
                align-items: center;
                gap: 8px;
                padding: 8px 6px;
                border-radius: var(--radius-control);
                text-align: start;
            }

            button.pick:hover:not(:disabled) {
                background: var(--menu-hover);
            }

            button.pick:disabled {
                color: var(--text-dim);
            }

            .two {
                display: grid;
                min-width: 0;
            }

            .l1,
            .l2 {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .l2 {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .here {
                color: var(--positive);
            }

            ul {
                list-style: none;
                margin: 0 0 4px;
                padding: 0 0 0 30px;
            }

            li {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 32px;
            }

            li aim-avatar {
                --size: 24px;
                flex: none;
            }

            .nick {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .marks {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                color: var(--text-dim);
            }

            .mark {
                display: inline-flex;
            }

            .live {
                padding: 0 6px;
                border-radius: 999px;
                background: var(--negative);
                color: var(--text-on-negative);
                font-size: var(--font-size-tiny);
                font-weight: 700;
                line-height: 1.6;
                text-transform: uppercase;
            }

            .head-button {
                flex: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ attribute: false }) channel!: Muc2Channel;
    /** The room the channel is of (the page's). */
    @property({ type: String }) room = '';

    #off: Array<() => void> = [];
    #watched = '';

    override connectedCallback(): void {
        super.connectedCallback();
        const v = muc2Voice(this.store);
        this.#off = [v.subscribe(() => this.requestUpdate()), muc2(this.store).subscribe(() => this.requestUpdate()), groupCallGrid(this.store).subscribe(() => this.requestUpdate())];
        this.#watch();
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const u of this.#off) u();
        this.#off = [];
        this.#unwatch();
    }

    override willUpdate(): void {
        if (this.isConnected && this.channel && this.#watched !== this.channel.jid) this.#watch();
    }

    #watch(): void {
        if (!this.channel || !this.acc) return;
        this.#unwatch();
        this.#watched = this.channel.jid;
        muc2Voice(this.store).watch(this.acc, this.channel.jid);
    }

    #unwatch(): void {
        if (this.#watched) muc2Voice(this.store).unwatch(this.acc, this.#watched);
        this.#watched = '';
    }

    override render() {
        const c = this.channel;
        if (!c) return nothing;
        const v = muc2Voice(this.store);
        const info = v.info(this.acc, c.jid);
        const occupants = v.occupants(this.acc, c.jid);
        const off = info?.transport === 'none';
        const here = !!groupCallGrid(this.store).call(gridKey(this.acc, c.jid));
        const n = occupants?.length ?? info?.participants ?? 0;
        const line = off ? t('Unavailable') : here ? t('You are in this call') : n ? tn('{n} in voice', '{n} in voice', n) : '';
        const may = mayModerate(this.store, this.acc, c.jid);
        const moderator = may.mute || may.move;
        return html`<button type="button" class="pick" data-action="voice" ?disabled=${off} @click=${this.#pick}>
                ${icon('volumeUp', 16)}
                <span class="two"><span class="l1">${c.name || c.jid}</span>${line ? html`<span class="l2 ${here ? 'here' : ''}">${line}</span>` : nothing}</span>
            </button>
            ${occupants?.length
                ? html`<ul class="occupants" aria-label=${tn('{n} in voice', '{n} in voice', occupants.length)}>
                      ${occupants.map(
                          (o) => html`<li data-occupant=${o.occupant_id}>
                              <aim-avatar .acc=${this.acc} .name=${o.nick} nobadge></aim-avatar>
                              <span class="nick">${o.self ? t('{name} (you)', { name: o.nick }) : o.nick}</span>
                              <span class="marks">${occupantMarks(o)}</span>
                              ${moderator && !o.self
                                  ? html`<button
                                        type="button"
                                        class="head-button"
                                        data-action="occupant-menu"
                                        aria-label=${t('Actions for {name}', { name: o.nick })}
                                        title=${t('Actions')}
                                        @click=${(e: MouseEvent) => this.#menu(e, o)}
                                    >
                                        ${icon('moreHoriz', 16)}
                                    </button>`
                                  : nothing}
                          </li>`,
                      )}
                  </ul>`
                : nothing}`;
    }

    #pick = () => {
        const grid = groupCallGrid(this.store);
        const k = gridKey(this.acc, this.channel.jid);
        if (grid.call(k)) grid.open(k);
        else void muc2Voice(this.store).join(this.acc, this.channel.jid, this.room);
    };

    #menu(e: MouseEvent, o: VoiceOccupant) {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openVoiceMenu(this.store, this.acc, this.channel.jid, o, { x: r.right, y: r.bottom, top: r.top });
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-muc2-voice-channel': AimMuc2VoiceChannel;
    }
}
