import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t, tc, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import type { MuxChannel } from '../protocol/mux.js';
import { mux } from '../state/mux.js';
import { isMuted } from '../state/mute.js';
import { muxVoice, type VoiceOccupant } from '../state/mux-voice.js';
import { gridKey, groupCallGrid } from '../state/group-call-grid.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { below } from './menus.js';
import { badge, badgeStyles, orMore } from './badge.js';
import './avatar.js';
import { notHere } from '../state/reason.js';

/*
 * A MUX room's voice channel on its page (the MUX design §7): the
 * channel's row, which joins its call (or brings the call's grid back
 * while we are in it), and under it who is in the call now, from the
 * channel's occupancy that the row follows while it is on the page
 * (state/mux-voice.ts `watch`): each one's nick and marks -- muted
 * (by themselves or a moderator), deafened, camera, a live screen, a raised
 * hand -- and, for a member who may, the participant's menu with the
 * moderator's actions (`voiceMenu`, which the call's grid opens too).
 */

/** A voice channel's chat row (mux-voice-0 §12), once joined: the room row of its own JID. */
export function voiceChatRow(store: Store, acc: string, channel: string): ChatEntry | undefined {
    const k = roomOf(channel).toLowerCase();
    const { chats, activeAccount } = store.state;
    return chats.find((c) => c.groupchat && roomOf(c.jid).toLowerCase() === k && chatAcc(c, activeAccount) === acc);
}

/** Whether the open chat is the voice channel's (its chat button then reads as current). */
export function voiceChatOpen(store: Store, acc: string, channel: string): boolean {
    const s = store.state;
    return !!s.openChat && roomOf(s.openChat).toLowerCase() === roomOf(channel).toLowerCase() && s.activeAccount === acc;
}

/**
 * A voice channel's chat's unread, as a text channel's: the count (quiet
 * while the chat is on mentions, a room's default) and an @ for mentions.
 */
export function voiceChatBadges(row: ChatEntry | undefined) {
    const unread = row?.unread ?? 0;
    const mentions = row?.unread_mentions ?? 0;
    return html`${mentions ? badge(mentions, { cls: 'badge--mention', title: t('Mentions'), text: '@' }) : nothing}${unread
        ? badge(unread, { cls: isMuted(row) ? 'badge--muted' : '', more: !!row?.unread_more, label: t('{n} unread', { n: orMore(String(unread), !!row?.unread_more) }) })
        : nothing}`;
}

/**
 * The voice channel's chat on/off (`voice-chat`, mux-voice-0 §12), a
 * channel menu's toggle for those who manage channels; null for others.
 */
export function voiceChatToggle(store: Store, acc: string, room: string, channel: string): MenuItem | null {
    const m = mux(store);
    if (m.can(acc, room, 'manage-channels') !== true) return null;
    const on = muxVoice(store).hasChat(acc, channel);
    return { label: t('Channel chat'), icon: 'chatBubble', toggle: true, checked: on, run: () => void m.setVoiceChat(acc, room, channel, !on) };
}

/** A touch held this long opens a participant's menu (the chat rows' long press). */
const LONG_PRESS_MS = 500;

/** A level loud enough to light a participant's ring (the call tile's, group-call-view.ts). */
const SPEAKING_LEVEL = 0.05;

/** Whether we may act on others in a voice channel: a moderator's mutes, or moving them. */
export function mayModerate(store: Store, acc: string, channel: string): { mute: boolean; move: boolean } {
    const m = mux(store);
    return { mute: m.can(acc, channel, 'mute-members') === true, move: m.can(acc, channel, 'move-members') === true };
}

/** The other voice channels of the channel's room, a move's targets. */
function otherVoiceChannels(store: Store, acc: string, channel: string): MuxChannel[] {
    const room = muxVoice(store).info(acc, channel)?.room;
    if (!room) return [];
    return (mux(store).channels(acc, room) ?? []).filter((c) => c.kind === 'voice' && roomOf(c.jid).toLowerCase() !== roomOf(channel).toLowerCase());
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
    const v = muxVoice(store);
    const act = (a: Parameters<typeof v.moderate>[3]) => () => void v.moderate(acc, channel, o.occupant_id, a);
    const items: MenuItem[] = [];
    // In the call: theirs for us alone -- not hearing them (Discord's "Mute"), watching their screen.
    const k = gridKey(acc, channel);
    const grid = groupCallGrid(store);
    const call = grid.call(k);
    if (call && v.inCall(acc, channel)) {
        const off = v.mutedForMe(acc, channel, o.occupant_id);
        items.push(
            off
                ? { label: t('Unmute for me'), icon: 'volumeUp', run: () => void v.setMutedForMe(acc, channel, o.occupant_id, false) }
                : { label: t('Mute for me'), icon: 'volumeOff', run: () => void v.setMutedForMe(acc, channel, o.occupant_id, true) },
        );
        const p = call.participants.find((x) => x.occupantId === o.occupant_id);
        if (p?.sharing || o.screen)
            items.push(
                p?.watching
                    ? { label: t('Stop watching'), icon: 'screenShare', run: () => void grid.watchStream(k, o.occupant_id, false) }
                    : {
                          label: t('Watch screen'),
                          icon: 'screenShare',
                          run: () => {
                              void grid.watchStream(k, o.occupant_id, true);
                              grid.open(k);
                          },
                      },
            );
    }
    const local = items.length;
    if (may.mute) {
        items.push(
            o.server_mute
                ? { label: t('Unmute for everyone'), icon: 'mic', separator: !!local, run: act({ action: 'server_mute', value: false }) }
                : { label: t('Mute for everyone'), icon: 'micOff', separator: !!local, run: act({ action: 'server_mute', value: true }) },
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
                separator: may.mute || !!local,
                run: () =>
                    store.ui.menu({
                        x: at.x,
                        y: at.y,
                        ...(at.top !== undefined ? { above: at.top } : {}),
                        title: t('Move to…'),
                        items: targets.map((c) => ({ label: c.name || c.jid, icon: 'volumeUp', run: act({ action: 'move', to: c.jid }) })),
                    }),
            });
        items.push({ label: tc('someone in a call', 'Disconnect'), icon: 'callEnd', danger: true, separator: (may.mute || !!local) && !targets.length, run: act({ action: 'disconnect' }) });
    }
    return items;
}

/** Open a participant's menu under a button (its right edge at the button's). */
export function openVoiceMenu(store: Store, acc: string, channel: string, o: VoiceOccupant, at: { x: number; y: number; top?: number }): void {
    const items = voiceMenu(store, acc, channel, o, at);
    if (items.length) store.ui.menu({ x: Math.max(0, at.x - 240), y: at.y + 4, ...(at.top !== undefined ? { above: at.top - 4 } : {}), title: o.nick, items });
}

/** A participant's marks, in the order the row draws them: muted for us, microphone, deafened, camera, screen, hand. */
export function occupantMarks(o: VoiceOccupant, size = 14, mutedForMe = false) {
    const mark = (name: string, glyph: Parameters<typeof icon>[0], word: string) =>
        html`<span class="mark" data-mark=${name} role="img" aria-label=${word} title=${word}>${icon(glyph, size)}</span>`;
    return html`${mutedForMe ? mark('muted-for-me', 'volumeOff', t('Muted for you')) : nothing}${o.server_mute ? mark('server-mute', 'micOff', t('Muted by a moderator')) : o.self_mute ? mark('muted', 'micOff', t('Muted')) : nothing}${o.server_deaf
        ? mark('server-deaf', 'headphonesOff', t('Deafened by a moderator'))
        : o.self_deaf
          ? mark('deaf', 'headphonesOff', t('Deafened'))
          : nothing}${o.camera ? mark('camera', 'videoCam', t('Camera on')) : nothing}${o.screen
        ? html`<span class="live" data-mark="screen" title=${t('Sharing screen')}>${t('Live')}</span>`
        : nothing}${o.hand ? mark('hand', 'hand', t('Hand raised')) : nothing}`;
}

@customElement('aim-mux-voice-channel')
export class AimMuxVoiceChannel extends LitElement {
    static override styles = [
        sharedStyles,
        badgeStyles,
        css`
            :host {
                display: block;
                flex: 1;
                min-width: 0;
            }

            /* The channel's line: its name (the call), then its chat's unread and its chat button. */
            .head {
                display: flex;
                align-items: center;
                gap: 4px;
                min-width: 0;
            }

            :host([current]) .head {
                border-radius: var(--radius-control);
                background: var(--selection);
            }

            :host([unread]) .l1 {
                font-weight: 600;
            }

            button.pick {
                display: flex;
                flex: 1;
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
    @property({ attribute: false }) channel!: MuxChannel;
    /** The room the channel is of (the page's). */
    @property({ type: String }) room = '';
    /** Its chat is the open chat (reflected, for the line's highlight). */
    @property({ type: Boolean, reflect: true }) current = false;
    /** Its chat has unread (reflected, the name bold as a text channel's). */
    @property({ type: Boolean, reflect: true }) unread = false;

    #off: Array<() => void> = [];
    #watched = '';
    #watchedAcc = '';

    override connectedCallback(): void {
        super.connectedCallback();
        const v = muxVoice(this.store);
        this.#off = [
            v.subscribe(() => this.requestUpdate()),
            mux(this.store).subscribe(() => this.requestUpdate()),
            groupCallGrid(this.store).subscribe(() => this.requestUpdate()),
            this.store.subscribe(() => this.requestUpdate()),
        ];
        this.#watch();
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const u of this.#off) u();
        this.#off = [];
        this.#unwatch();
    }

    override willUpdate(): void {
        if (this.isConnected && this.channel && (this.#watched !== this.channel.jid || this.#watchedAcc !== this.acc)) this.#watch();
        const chat = this.channel && this.store && muxVoice(this.store).hasChat(this.acc, this.channel.jid);
        this.current = !!chat && voiceChatOpen(this.store, this.acc, this.channel.jid);
        this.unread = !!chat && (voiceChatRow(this.store, this.acc, this.channel.jid)?.unread ?? 0) > 0;
    }

    #watch(): void {
        if (!this.channel || !this.acc) return;
        this.#unwatch();
        this.#watched = this.channel.jid;
        this.#watchedAcc = this.acc;
        muxVoice(this.store).watch(this.acc, this.channel.jid);
    }

    /** The channel watched, under the account it was watched with (a reused element may have another by now). */
    #unwatch(): void {
        if (this.#watched) muxVoice(this.store).unwatch(this.#watchedAcc, this.#watched);
        this.#watched = '';
        this.#watchedAcc = '';
    }

    override render() {
        const c = this.channel;
        if (!c) return nothing;
        const v = muxVoice(this.store);
        const info = v.info(this.acc, c.jid);
        const occupants = v.occupants(this.acc, c.jid);
        const none = v.none;
        const off = none || info?.transport === 'none';
        const here = !!groupCallGrid(this.store).call(gridKey(this.acc, c.jid));
        const n = occupants?.length ?? info?.participants ?? 0;
        const line = none ? notHere() : off ? t('Unavailable') : here ? t('You are in this call') : n ? tn('{n} in voice', '{n} in voice', n) : '';
        const may = mayModerate(this.store, this.acc, c.jid);
        const moderator = may.mute || may.move;
        // Its chat (mux-voice-0 §12): read and written in the call or not, opened beside it.
        const chat = v.hasChat(this.acc, c.jid);
        const name = c.name || c.jid;
        return html`<div class="head">
                <button type="button" class="pick" data-action="voice" ?disabled=${off} @click=${this.#pick}>
                    ${icon('volumeUp', 16)}
                    <span class="two"><span class="l1">${name}</span>${line ? html`<span class="l2 ${here ? 'here' : ''}">${line}</span>` : nothing}</span>
                </button>
                ${chat
                    ? html`${voiceChatBadges(voiceChatRow(this.store, this.acc, c.jid))}<button
                              type="button"
                              class="head-button"
                              data-action="voice-chat"
                              aria-label=${`${t('Open chat')}: ${name}`}
                              aria-pressed=${this.current ? 'true' : 'false'}
                              title=${t('Open chat')}
                              @click=${this.#chat}
                          >
                              ${icon('chatBubble', 16)}
                          </button>`
                    : nothing}
            </div>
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

    /** Its chat opened, joined first when it is not; `chat-open` first, so a sheet around it can go. */
    #chat = () => {
        this.dispatchEvent(new CustomEvent('chat-open'));
        void mux(this.store).openChannel(this.acc, this.channel.jid);
    };

    #pick = () => {
        const grid = groupCallGrid(this.store);
        const k = gridKey(this.acc, this.channel.jid);
        if (grid.call(k)) grid.open(k);
        else void muxVoice(this.store).join(this.acc, this.channel.jid, this.room);
    };

    #menu(e: MouseEvent, o: VoiceOccupant) {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openVoiceMenu(this.store, this.acc, this.channel.jid, o, { x: r.right, y: r.bottom, top: r.top });
    }
}

/**
 * The live voice channel's menu (its row at the top of the chat list): the
 * call's screen, its chat where it has one, our screen shared or not where this device can, a link
 * into the channel ("Invite to voice", a guest's browser link where the
 * room takes guests), and Leave.
 */
export function liveChannelMenu(store: Store, acc: string, channel: string, room: string): MenuItem[] {
    const grid = groupCallGrid(store);
    const k = gridKey(acc, channel);
    const call = grid.call(k);
    const items: MenuItem[] = [{ label: t('Open call'), icon: 'call', run: () => grid.open(k) }];
    // Its chat (mux-voice-0 §12), beside the call.
    if (muxVoice(store).hasChat(acc, channel)) items.push({ label: t('Open chat'), icon: 'chatBubble', run: () => void mux(store).openChannel(acc, channel) });
    const info = muxVoice(store).info(acc, channel);
    if (call?.canScreen && info?.screen !== false)
        items.push(
            call.screen
                ? { label: t('Stop sharing'), icon: 'screenShare', run: () => void grid.toggleScreen(k) }
                : { label: t('Share screen'), icon: 'screenShare', run: () => void grid.toggleScreen(k) },
        );
    if (mux(store).can(acc, room, 'invite') !== false)
        items.push({ label: t('Invite to voice…'), icon: 'personAdd', run: () => store.ui.open('mux-invite', { acc, jid: room, voice: channel }) });
    if (call) items.push({ label: t('Leave'), icon: 'callEnd', danger: true, separator: true, run: () => void grid.leave(k) });
    return items;
}

/**
 * One participant of the call we are in, under the live voice channel at
 * the top of the chat list (Discord's voice list): their picture with a
 * ring while they speak (`groupcall <AudioLevels>`), their name, and their
 * marks -- muted for us, muted, deafened, camera, Live for a shared screen.
 * A press, a right-click or a long press opens their menu (`voiceMenu`:
 * Mute for me, Watch screen, a moderator's actions); ours brings the call up.
 */
@customElement('aim-live-voice-occupant')
export class AimLiveVoiceOccupant extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            button.who {
                display: flex;
                width: 100%;
                min-width: 0;
                min-height: 36px;
                align-items: center;
                gap: 8px;
                padding: 2px var(--list-gutter, 12px) 2px calc(var(--list-gutter, 12px) + var(--set-in, 48px));
                text-align: start;
                touch-action: pan-y;
            }

            button.who:hover {
                background: var(--menu-hover);
            }

            .pic {
                position: relative;
                display: inline-flex;
                flex: none;
                border-radius: 50%;
            }

            .pic aim-avatar {
                --size: 24px;
            }

            /* Speaking: a ring around the picture, the call tile's colour. */
            .pic::after {
                position: absolute;
                inset: -3px;
                border-radius: 50%;
                box-shadow: 0 0 0 2px var(--positive);
                content: '';
                opacity: 0;
                transition: opacity 120ms;
            }

            :host([speaking]) .pic::after {
                opacity: 1;
            }

            @media (prefers-reduced-motion: reduce) {
                .pic::after {
                    transition: none;
                }
            }

            .nick {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                color: var(--text-dim);
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            :host([speaking]) .nick {
                color: var(--text-primary);
            }

            .marks {
                display: inline-flex;
                flex: none;
                align-items: center;
                gap: 4px;
                color: var(--text-dim);
            }

            .mark {
                display: inline-flex;
            }

            .mark[data-mark='server-mute'],
            .mark[data-mark='server-deaf'] {
                color: var(--negative);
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
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The voice channel's JID. */
    @property({ type: String }) channel = '';
    @property({ type: String, attribute: 'occupant' }) occupantId = '';
    /** Set from the participant's audio level at each render; reflected for the ring. */
    @property({ type: Boolean, reflect: true }) speaking = false;

    #off: Array<() => void> = [];
    #press: ReturnType<typeof setTimeout> | undefined;
    #swallow = false;

    override connectedCallback(): void {
        super.connectedCallback();
        this.#off = [muxVoice(this.store).subscribe(() => this.requestUpdate()), groupCallGrid(this.store).subscribe(() => this.requestUpdate())];
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const u of this.#off) u();
        this.#off = [];
        clearTimeout(this.#press);
    }

    override willUpdate(): void {
        this.speaking = this.#speaks();
    }

    /** Whether they speak now, by the call's last audio levels (ours by our own, unless muted). */
    #speaks(): boolean {
        const c = groupCallGrid(this.store).call(gridKey(this.acc, this.channel));
        if (!c) return false;
        const o = muxVoice(this.store).occupant(this.acc, this.channel, this.occupantId);
        if (o?.self) return !c.muted && c.self >= SPEAKING_LEVEL;
        const p = c.participants.find((x) => x.occupantId === this.occupantId);
        return !!p && !p.audioMuted && (c.levels[p.nick] ?? 0) >= SPEAKING_LEVEL;
    }

    override render() {
        const v = muxVoice(this.store);
        const o = v.occupant(this.acc, this.channel, this.occupantId);
        if (!o) return nothing;
        const name = o.self ? t('{name} (you)', { name: o.nick }) : o.nick;
        const mine = v.mutedForMe(this.acc, this.channel, o.occupant_id);
        return html`<button
            type="button"
            class="who"
            data-occupant=${o.occupant_id}
            aria-haspopup=${o.self ? nothing : 'menu'}
            aria-label=${name}
            @click=${this.#click}
            @contextmenu=${this.#contextmenu}
            @pointerdown=${this.#down}
            @pointerup=${this.#cancel}
            @pointercancel=${this.#cancel}
            @pointerleave=${this.#cancel}
        >
            <span class="pic"><aim-avatar .acc=${this.acc} .name=${o.nick} nobadge></aim-avatar></span>
            <span class="nick">${name}</span>
            <span class="marks">${occupantMarks(o, 14, mine)}</span>
        </button>`;
    }

    #click = (e: MouseEvent) => {
        if (this.#swallow) {
            this.#swallow = false;
            return;
        }
        this.#open(e.currentTarget as HTMLElement);
    };

    #contextmenu = (e: MouseEvent) => {
        e.preventDefault();
        this.#cancel();
        this.#open(e.currentTarget as HTMLElement);
    };

    #down = (e: PointerEvent) => {
        this.#cancel();
        this.#swallow = false;
        if (e.pointerType !== 'touch') return;
        const el = e.currentTarget as HTMLElement;
        this.#press = setTimeout(() => {
            this.#press = undefined;
            this.#swallow = true;
            this.#open(el);
        }, LONG_PRESS_MS);
    };

    #cancel = () => {
        clearTimeout(this.#press);
        this.#press = undefined;
    };

    /** Their menu under the row; ours (nothing to do to ourselves) brings the call up. */
    #open(el: HTMLElement): void {
        const o = muxVoice(this.store).occupant(this.acc, this.channel, this.occupantId);
        if (!o) return;
        if (o.self) {
            groupCallGrid(this.store).open(gridKey(this.acc, this.channel));
            return;
        }
        const r = el.getBoundingClientRect();
        const at = { x: r.right, y: r.bottom, top: r.top };
        const items = voiceMenu(this.store, this.acc, this.channel, o, at);
        if (items.length) this.store.ui.menu({ ...below(el, { end: true }), title: o.nick, items });
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-mux-voice-channel': AimMuxVoiceChannel;
        'aim-live-voice-occupant': AimLiveVoiceOccupant;
    }
}
