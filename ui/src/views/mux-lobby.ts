import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { chatAcc, roomOf, type ChatEntry, type Occupant } from '../protocol/model.js';
import { channelsByCategory, memberSections, ownHats, shownLevel, type MemberRank, type MuxChannel, type MuxLevel, type MuxParticipant } from '../protocol/mux.js';
import { requiresMls } from '../protocol/mls-channel.js';
import { channelOfRow, chatIsMegolm, requiresMegolm } from '../protocol/mux-megolm.js';
import { megolmChannels } from '../state/megolm-channels.js';
import { guestRows } from './mux-megolm.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { mux } from '../state/mux.js';
import { mlsChannels, needsAppText } from '../state/mls-channels.js';
import { details, type LobbyPanel, type LobbyPanels } from '../state/details.js';
import { isMuted } from '../state/mute.js';
import { MucRoom } from '../state/muc-room.js';
import { openPm } from '../state/muc-pm.js';
import { mentionAsks } from '../state/mentions.js';
import { occupantDotSource, onStatusDots, presenceDot } from '../state/presence-dot.js';
import { presenceDotMark } from './presence-dot.js';
import { presenceDotStyles } from './chat-row-styles.js';
import { channelGlyph, megolmGlyph } from './mls-channel.js';
import { hatPills, hatStyles } from './hats.js';
import { nickStyle, tintOfNick, unwatchTints, watchTints } from './tint.js';
import { sharedStyles } from './shared-styles.js';
import { registerDialog } from './sheets/registry.js';
import { icon, type IconName } from './icon.js';
import { below } from './menus.js';
import { levelLabel } from './mux-notify.js';
import './avatar.js';
import './sheet.js';
import './mux-voice.js';

/*
 * A MUX room beside its chat (the user, 2026-11-27: "In a MUX lobby there
 * must be both the rooms (channels) and the members of the MUX with their
 * roles, switchable by a button in the title bar"): its Channels -- by
 * category, a text channel's # (an MLS one's padlock), a voice channel with
 * who is in it, the unread on each, the ones not joined dimmed, a press
 * opening (joining) one -- and its Members, `mux participants` by rank
 * (Owners, Admins, Moderators, Members, Guests) with their hats and whether
 * they are online, a press their menu. Drawn in the people's column beside
 * a lobby or a channel of it (views/attached-columns.ts), either panel or
 * both, side by side where the column has room for two (`wide`), else one
 * over the other; without a column (a phone) one panel as a sheet that
 * slides in from the right and a swipe to the right takes away
 * (`registerDialog('mux-lobby')`). Which is up is state/details.ts's.
 */

/** A section heading's words and mark. */
const RANK: Record<MemberRank, { label: () => string; icon: IconName }> = {
    owners: { label: () => t('Owners'), icon: 'crown' },
    admins: { label: () => t('Admins'), icon: 'shield' },
    moderators: { label: () => t('Moderators'), icon: 'shield' },
    members: { label: () => t('Members'), icon: 'person' },
    guests: { label: () => t('Guests'), icon: 'globe' },
};

/** How far (a share of the sheet's width) a swipe to the right must go to close it. */
const SWIPE_CLOSE = 0.3;

const low = (j: string) => roomOf(j).toLowerCase();

@customElement('aim-mux-lobby')
export class AimMuxLobby extends LitElement {
    static override styles = [
        sharedStyles,
        presenceDotStyles,
        hatStyles,
        css`
            :host {
                display: contents;
            }

            /* Beside the chat: the column the panels fill, side by side or one over the other. */
            :host([inline]) {
                display: flex;
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
            }

            .panels {
                display: flex;
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
                flex-direction: column;
            }

            .panels.wide {
                flex-direction: row;
            }

            .panels > aim-sheet {
                flex: 1 1 0;
                min-height: 0;
                min-width: 0;
                --pad: 0;
            }

            .panels:not(.wide) > aim-sheet + aim-sheet {
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .panels.wide > aim-sheet + aim-sheet {
                border-left: var(--hairline-width) solid var(--hairline);
            }

            aim-sheet.sheet {
                --pad: 0;
                /* The list scrolls; a sideways drag is the swipe that closes it. */
                touch-action: pan-y;
            }

            /* A phone: the panel comes in from the right, as a page over the chat. */
            @media (max-width: 720px) {
                aim-sheet.sheet {
                    animation: lobby-in 180ms ease-out;
                }
            }

            @media (prefers-reduced-motion: reduce) {
                aim-sheet.sheet {
                    animation: none;
                }
            }

            @keyframes lobby-in {
                from {
                    transform: translateX(100%);
                }
                to {
                    transform: none;
                }
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 4px 0 8px;
            }

            /* A category's heading, and a members' section's: small capitals, the count in the accent. */
            .cat,
            .group {
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 12px 16px 4px;
                color: var(--text-dim);
                font-size: 11px;
                font-weight: 700;
                letter-spacing: 0.06em;
                text-transform: uppercase;
            }

            .group .n {
                color: var(--accent);
            }

            /* A heading with a menu (lane CG): pressable, its caret faint until hovered. */
            .cat.menu {
                cursor: pointer;
                user-select: none;
            }

            /* Its caret, drawn by the style so the heading's text stays the category's name. */
            .cat.menu::after {
                content: '▾';
                opacity: 0.5;
                font-size: 12px;
            }

            .cat.menu:hover,
            .cat.menu:focus-visible {
                color: var(--text-primary);
            }

            .cat.menu:hover::after,
            .cat.menu:focus-visible::after {
                opacity: 1;
            }

            .section + .section {
                border-top: var(--hairline-width) solid var(--hairline);
                margin-top: 4px;
            }

            li.channel {
                display: flex;
                align-items: center;
                padding: 0 8px;
            }

            li.channel > button.pick {
                display: flex;
                flex: 1;
                min-width: 0;
                align-items: center;
                gap: 8px;
                min-height: 36px;
                padding: 6px 8px;
                border-radius: var(--radius-control);
                text-align: start;
                color: var(--text-primary);
            }

            li.channel > button.pick:hover:not(:disabled) {
                background: var(--menu-hover);
            }

            li.channel.current > button.pick {
                background: var(--selection);
            }

            li.channel .glyph {
                display: inline-flex;
                flex: none;
                color: var(--text-dim);
            }

            /* A channel not joined yet, or one this app cannot open: there, quieter. */
            li.channel.unjoined > button.pick,
            li.channel.needs > button.pick,
            li.channel.later > button.pick {
                color: var(--text-dim);
            }

            li.channel.unread .l1 {
                font-weight: 600;
            }

            li.channel.muted .badge:not(.mention) {
                background: var(--text-dim);
                opacity: 0.7;
            }

            .two {
                display: grid;
                flex: 1;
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

            /* The chat list's count (chat-row-styles.ts .badge): the accent's fill, a mention's in the negative. */
            .badge {
                flex: none;
                display: grid;
                place-items: center;
                min-width: 18px;
                height: 18px;
                padding: 0 5px;
                box-sizing: border-box;
                border-radius: 999px;
                background: var(--accent-fill);
                color: var(--text-on-accent);
                font-size: var(--font-size-tiny);
                font-weight: 700;
                line-height: 1;
                font-variant-numeric: tabular-nums;
            }

            .badge.mention {
                padding: 0;
                background: var(--negative);
                color: var(--text-on-negative);
            }

            li.voice {
                padding: 0 8px;
            }

            .members {
                padding-bottom: 8px;
            }

            .occupant {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 4px 8px 4px 16px;
                min-height: 48px;
                box-sizing: border-box;
                cursor: pointer;
            }

            .occupant:hover {
                background: var(--menu-hover);
            }

            .occupant.offline .pic {
                opacity: 0.5;
            }

            .occupant.offline .two,
            .occupant.offline .nickline strong {
                color: var(--text-dim);
            }

            .occupant .two {
                gap: 1px;
            }

            .pic {
                position: relative;
                flex: 0 0 auto;
                --size: 32px;
            }

            .nickline {
                display: flex;
                align-items: center;
                gap: 4px;
                min-width: 0;
            }

            .nickline strong {
                flex: 0 1 auto;
                min-width: 0;
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                font-weight: 600;
                color: var(--tint, var(--text-primary));
            }

            @supports (color: oklch(50% 0.1 0)) {
                .nickline strong.hued {
                    color: oklch(var(--nick-l) var(--nick-c) var(--tint-h));
                }
            }

            .nickline .you {
                flex: none;
                color: var(--text-dim);
            }

            .occupant .l2 {
                font-size: 12px;
            }

            .caption {
                margin: 0;
                padding: 12px 16px;
                color: var(--text-dim);
            }

            .more {
                display: block;
                margin: 4px 16px 8px;
            }

            .action {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                margin-right: auto;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The open chat: the lobby or a channel of the room. */
    @property({ type: String }) jid = '';
    /** Beside the chat, in the people's column. */
    @property({ type: Boolean, reflect: true }) inline = false;
    /** Beside the chat: which panels are up. */
    @property({ attribute: false }) panels: LobbyPanels = { channels: true, members: false };
    /** Beside the chat with both up: room for them side by side. */
    @property({ type: Boolean }) wide = false;
    /** As a sheet (a phone): the one panel it shows. */
    @property({ type: String }) panel: LobbyPanel = 'channels';
    /** As a sheet: what takes it away. */
    @property({ attribute: false }) close: () => void = () => undefined;

    #off: Array<() => void> = [];
    #muc: MucRoom | undefined;
    #mucFor = '';
    #swipe: { x: number; y: number; dx: number; on: boolean } | null = null;

    /** The room the open chat is of: its lobby's JID. */
    get room(): string {
        const row = this.#row(this.jid);
        return low(row?.mux_room || this.jid);
    }

    override connectedCallback(): void {
        super.connectedCallback();
        const update = () => this.requestUpdate();
        const m = mux(this.store);
        this.#off = [
            m.subscribe(update),
            this.store.subscribe(update),
            mlsChannels(this.store).subscribe(update),
            megolmChannels(this.store).subscribe(update),
            details(this.store).subscribe(update),
            onStatusDots(this.store, update),
        ];
        watchTints(this);
        // Read again whenever the panel comes: who joined since is there.
        void m.refreshMembers(this.acc, this.room);
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
        unwatchTints(this);
        this.#muc?.dispose();
        this.#muc = undefined;
        this.#mucFor = '';
    }

    /** The open chat's room controller (its occupants and their caps, for the members' menus); made once per chat. */
    #mucRoom(): MucRoom {
        const key = `${this.acc} ${low(this.jid)}`;
        if (!this.#muc || this.#mucFor !== key) {
            this.#muc?.dispose();
            this.#muc = new MucRoom(this.store, this.acc, this.jid);
            this.#muc.onActionFailed = (action, message) => this.store.ui.toast(t('{action} failed: {message}', { action, message }), 5000);
            this.#muc.subscribe(() => this.requestUpdate());
            this.#muc.refresh();
            this.#mucFor = key;
        }
        return this.#muc;
    }

    #row(jid: string): ChatEntry | undefined {
        const k = low(jid);
        const { chats, activeAccount } = this.store.state;
        return chats.find((c) => c.groupchat && low(c.jid) === k && chatAcc(c, activeAccount) === this.acc);
    }

    #can(perm: string): boolean {
        const p = mux(this.store).permissions(this.acc, this.room);
        return !!p && (p.allow.includes(perm) || p.allow.includes('administrator'));
    }

    override render() {
        if (!this.inline) {
            const which = this.panel;
            return html`<aim-sheet
                class="sheet"
                data-sheet="mux-lobby"
                data-panel=${which}
                heading=${which === 'members' ? t('Members') : t('Channels')}
                .count=${which === 'members' ? this.#memberCount() : null}
                @close=${() => this.close()}
                @pointerdown=${this.#swipeDown}
                @pointermove=${this.#swipeMove}
                @pointerup=${this.#swipeUp}
                @pointercancel=${this.#swipeUp}
            >
                ${which === 'members' ? this.#members() : this.#channels()} ${which === 'members' ? this.#membersAction() : this.#channelsAction()}
            </aim-sheet>`;
        }
        const p = this.panels;
        const both = p.channels && p.members;
        return html`<div class="panels ${both && this.wide ? 'wide' : ''}">
            ${p.channels
                ? html`<aim-sheet inline data-sheet="mux-channels" data-panel="channels" heading=${t('Channels')} @close=${(e: Event) => this.#closePanel(e, 'channels')}>
                      ${this.#channels()} ${this.#channelsAction()}
                  </aim-sheet>`
                : nothing}
            ${p.members
                ? html`<aim-sheet inline data-sheet="mux-members" data-panel="members" heading=${t('Members')} .count=${this.#memberCount()} @close=${(e: Event) => this.#closePanel(e, 'members')}>
                      ${this.#members()} ${this.#membersAction()}
                  </aim-sheet>`
                : nothing}
        </div>`;
    }

    /** A panel's ✕ beside the chat: that panel off, the other kept (the last one puts the column away). */
    #closePanel(e: Event, which: LobbyPanel) {
        e.stopPropagation();
        details(this.store).toggleLobby(this.acc, this.jid, which);
    }

    // ---- Channels ----

    #channels(): TemplateResult {
        const list = mux(this.store).channels(this.acc, this.room);
        if (list === null) return html`<p class="caption">${t('Loading…')}</p>`;
        if (!list.length) return html`<p class="caption">${t('No channels')}</p>`;
        return html`<ul class="channels" aria-label=${t('Channels')}>
            ${channelsByCategory(list).map(([cat, chans]) => html`${cat ? this.#heading(cat) : nothing}${chans.map((c) => this.#channel(c))}`)}
        </ul>`;
    }

    /**
     * A category's heading: a press (or right-click) opens its menu when
     * there is something to do there (lane CG, round-notes/nb/CG-DESIGN.md):
     * our level for all its text channels at once -- following a category
     * -- and, for those who manage channels, Rename….
     */
    #heading(cat: string): TemplateResult {
        const m = mux(this.store);
        const levels = m.categoryChannels(this.acc, this.room, cat).length > 0 && !!m.member(this.acc, this.room);
        if (!levels && !this.#can('manage-channels')) return html`<li class="cat">${cat}</li>`;
        const open = (at: { x: number; y: number; above?: number }) => this.#headingMenu(cat, at);
        return html`<li
            class="cat menu"
            data-category=${cat}
            role="button"
            tabindex="0"
            aria-haspopup="menu"
            @click=${(e: MouseEvent) => open(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : below(e.currentTarget as Element))}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                open(below(e.currentTarget as Element));
            }}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                open({ x: e.clientX, y: e.clientY });
            }}
>${cat}</li>`;
    }

    #headingMenu(cat: string, at: { x: number; y: number; above?: number }) {
        const m = mux(this.store);
        const chans = m.member(this.acc, this.room) ? m.categoryChannels(this.acc, this.room, cat) : [];
        const subs = m.subscriptions(this.acc, this.room);
        // The level all of them share, ticked; none ticked while they differ.
        const have = new Set(chans.map((c) => shownLevel(subs?.find((x) => x.channel === low(c.jid))?.level)));
        const same = have.size === 1 ? [...have][0] : '';
        const levels: MuxLevel[] = ['all', 'mentions', 'none'];
        const items: MenuItem[] = [];
        if (chans.length) {
            for (const l of levels)
                items.push({
                    label: levelLabel(l),
                    icon: l === 'none' ? 'notificationsOff' : l === 'mentions' ? 'atSign' : 'notifications',
                    checked: same === l,
                    run: () => void m.setCategoryLevel(this.acc, this.room, cat, l),
                });
            if (m.hasDefaults(this.acc, this.room))
                items.push({ label: t('Reset to default'), icon: 'refresh', run: () => void m.setCategoryLevel(this.acc, this.room, cat, 'default') });
        }
        if (this.#can('manage-channels'))
            items.push({ label: t('Rename…'), icon: 'edit', separator: items.length > 0, run: () => void this.#renameCategory(cat) });
        if (!items.length) return;
        this.store.ui.menu({ ...at, title: cat, items });
    }

    /** A category renamed: every channel under it moves to the new name (manage-channels). */
    async #renameCategory(cat: string) {
        const v = (await this.store.ui.prompt({ title: t('Category'), label: t('Name'), value: cat, confirm: t('Save') }))?.trim();
        if (!v || v === cat) return;
        const chans = (mux(this.store).channels(this.acc, this.room) ?? []).filter((c) => (c.category ?? '').trim() === cat);
        await mux(this.store).setCategory(this.acc, this.room, chans.map((c) => c.jid), v);
    }

    /** A channel's menu in the panel, for those who manage channels: Category…, to move it under another (or a new) heading. */
    #channelMenu(c: MuxChannel, e: MouseEvent) {
        if (!this.#can('manage-channels')) return;
        e.preventDefault();
        e.stopPropagation();
        this.store.ui.menu({
            x: e.clientX,
            y: e.clientY,
            title: c.name || c.jid.split('@')[0]!,
            items: [{ label: t('Category…'), icon: 'folder', run: () => void this.#moveChannel(c) }],
        });
    }

    async #moveChannel(c: MuxChannel) {
        const was = (c.category ?? '').trim();
        const v = await this.store.ui.prompt({ title: t('Category'), label: t('Name'), value: was, confirm: t('Save') });
        if (v === null || v === undefined || v.trim() === was) return;
        await mux(this.store).setCategory(this.acc, this.room, [c.jid], v);
    }

    #channel(c: MuxChannel): TemplateResult {
        const lacks = mlsChannels(this.store).missing(this.acc, c);
        const kind = c.kind ?? 'text';
        if (kind === 'voice' && !lacks.length)
            return html`<li class="voice" data-jid=${c.jid} @contextmenu=${(e: MouseEvent) => this.#channelMenu(c, e)}>
                <aim-mux-voice-channel .store=${this.store} .acc=${this.acc} .room=${this.room} .channel=${c}></aim-mux-voice-channel>
            </li>`;
        const text = kind === 'text' && !lacks.length;
        // A Megolm channel's chat is its Matrix room's row (mux_channel names the channel).
        const row = requiresMegolm(c) ? megolmChannels(this.store).rowOf(this.acc, c.jid) : this.#row(c.jid);
        const open = this.#row(this.jid);
        const current = (open ? channelOfRow(open) : low(this.jid)) === low(c.jid);
        const unread = row?.unread ?? 0;
        const mentions = row?.unread_mentions ?? 0;
        const name = c.name || c.jid.split('@')[0]!;
        const line = lacks.length ? needsAppText(lacks) : !text ? t('Later') : !row ? t('Not joined') : '';
        const cls = [
            'channel',
            text ? 'text' : lacks.length ? 'needs' : 'later',
            current ? 'current' : '',
            text && !row ? 'unjoined' : '',
            unread ? 'unread' : '',
            isMuted(row) ? 'muted' : '',
        ]
            .filter(Boolean)
            .join(' ');
        return html`<li class=${cls} data-jid=${c.jid} @contextmenu=${(e: MouseEvent) => this.#channelMenu(c, e)}>
            <button type="button" class="pick" ?disabled=${!text} aria-current=${current ? 'page' : nothing} @click=${() => this.#open(c)}>
                <span class="glyph">${requiresMegolm(c) ? megolmGlyph(16) : text || lacks.length ? channelGlyph(this.store, this.acc, requiresMls(c), 16, c.jid) : icon('forum', 16)}</span>
                <span class="two"><span class="l1">${name}</span>${line ? html`<span class="l2">${line}</span>` : nothing}</span>
                ${mentions ? html`<span class="badge mention" title=${t('Mentions')}>@</span>` : nothing}
                ${unread ? html`<span class="badge" aria-label=${t('{n} unread', { n: unread })}>${unread > 99 ? '99+' : unread}</span>` : nothing}
            </button>
        </li>`;
    }

    /** A channel picked: its chat opens, joined first when it is not; the phone's sheet goes. */
    #open(c: MuxChannel) {
        if (!this.inline) this.close();
        void mux(this.store).openChannel(this.acc, c.jid);
    }

    #channelsAction() {
        if (!this.#can('manage-channels')) return nothing;
        return html`<button
            slot="actions"
            type="button"
            class="btn btn--quiet action new-channel"
            @click=${() => this.store.ui.open('mux-channel-new', { acc: this.acc, jid: this.room })}
        >
            ${icon('add', 20)}<span class="label">${t('New channel…')}</span>
        </button>`;
    }

    // ---- Members ----

    #memberCount(): number | null {
        const m = mux(this.store).members(this.acc, this.room);
        if (!m) return null;
        return m.count >= 0 ? m.count : m.list.length;
    }

    #members(): TemplateResult {
        const m = mux(this.store);
        const list = m.members(this.acc, this.room);
        if (list === null) return html`<p class="caption">${t('Loading…')}</p>`;
        if (!list.list.length) return html`<p class="caption">${t('Nobody is here yet.')}</p>`;
        // The occupants of the open chat: who is in it to write to and to moderate.
        this.#mucRoom();
        const sections = memberSections(list.list, m.guestPattern(this.acc, this.room));
        return html`<div class="members">
            ${sections.map(
                ({ rank, members }) => html`<section class="section" data-section=${rank} aria-label=${RANK[rank].label()}>
                    <div class="group">${icon(RANK[rank].icon, 13)}<span class="label">${RANK[rank].label()}</span><span class="n">${members.length}</span></div>
                    ${members.map((p) => this.#member(p))}
                </section>`,
            )}
            ${list.after
                ? html`<button type="button" class="btn btn--quiet more" @click=${() => void m.moreMembers(this.acc, this.room)}>${t('Show more')}</button>`
                : nothing}
            ${this.#matrixGuests()}
        </div>`;
    }

    /** The open chat's Megolm channel, '' for any other chat. */
    #megolmChannel(): string {
        const row = this.#row(this.jid);
        return row && chatIsMegolm(row) ? channelOfRow(row) : '';
    }

    /** A Megolm channel's chat: its Matrix guests after the room's members, Remove by permission (MG design §3.4). */
    #matrixGuests(): TemplateResult | typeof nothing {
        const ch = this.#megolmChannel();
        if (!ch) return nothing;
        const guests = megolmChannels(this.store).guests(this.acc, ch);
        if (!guests?.length) return nothing;
        return html`<section class="section" data-section="matrix-guests" aria-label=${t('Matrix guests')}>
            <div class="group">${icon('globe', 13)}<span class="label">${t('Matrix guests')}</span><span class="n">${guests.length}</span></div>
            ${guestRows(this.store, this.acc, this.room, ch, guests)}
        </section>`;
    }

    /** The open chat's occupant this member is, by occupant id, else by nick. */
    #occupant(p: MuxParticipant): Occupant | undefined {
        const occ = this.#muc?.state.occupants ?? [];
        return (p.occupant_id ? occ.find((o) => o.occupant_id === p.occupant_id) : undefined) ?? (p.nick ? occ.find((o) => o.nick === p.nick) : undefined);
    }

    #self(p: MuxParticipant, o: Occupant | undefined): boolean {
        const me = this.#muc?.me;
        if (me && o) return me === o;
        return !!me && !!p.occupant_id && me.occupant_id === p.occupant_id;
    }

    #member(p: MuxParticipant): TemplateResult {
        const nick = p.nick || p.jid?.split('@')[0] || p.occupant_id;
        const o = this.#occupant(p);
        const self = this.#self(p, o);
        const online = !!p.online || !!o;
        const real = p.jid ?? '';
        const muc = this.#muc;
        const dot = online ? presenceDot(this.store, this.acc, real || muc?.occupantJid(nick) || '', occupantDotSource(this.store, this.acc, self ? '' : real, o?.show)) : null;
        const tint = nickStyle(tintOfNick(nick));
        const open = (at: { x: number; y: number }) => this.#memberMenu(p, nick, o, self, at);
        return html`<div
            class="occupant ${online ? 'online' : 'offline'} ${self ? 'self' : ''}"
            data-occupant=${p.occupant_id}
            data-nick=${nick}
            role="button"
            tabindex="0"
            @click=${(e: MouseEvent) => open(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : below(e.currentTarget as Element))}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                open(below(e.currentTarget as Element));
            }}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                open({ x: e.clientX, y: e.clientY });
            }}
        >
            <span class="pic face">
                <aim-avatar .acc=${this.acc} .jid=${real || muc?.occupantJid(nick) || ''} .via=${real} .nick=${nick} .name=${nick}></aim-avatar>
                ${presenceDotMark(dot)}
            </span>
            <span class="two">
                <span class="nickline">
                    <strong class=${tint.includes('--tint-h') ? 'hued' : ''} style=${tint || nothing}>${nick}</strong>
                    ${self ? html`<span class="you">${t('(you)')}</span>` : nothing} ${hatPills(ownHats(p))}
                </span>
                ${real ? html`<span class="l2">${real}</span>` : nothing}
            </span>
        </div>`;
    }

    /**
     * A member's menu: write to them privately and mention them while they
     * are in the open chat, then the moderation the room gives us over them
     * there (the caps libtacky stamps on the occupant, as the members pane
     * of a plain room offers them), and their address.
     */
    #memberMenu(p: MuxParticipant, nick: string, o: Occupant | undefined, self: boolean, at: { x: number; y: number; above?: number }) {
        const muc = this.#muc;
        const can = (k: keyof Occupant['caps']) => o?.caps?.[k] === true;
        const real = p.jid ?? '';
        const room = muc?.room ?? roomOf(this.jid);
        const leave = () => {
            if (!this.inline) this.close();
        };
        const items: Array<MenuItem | false> = [
            !self &&
                !!o && {
                    label: t('Private message'),
                    icon: 'chatBubble',
                    run: () => {
                        leave();
                        void openPm(this.store, this.acc, room, o.nick);
                    },
                },
            !self && {
                label: t('Mention'),
                icon: 'atSign',
                run: () => {
                    leave();
                    mentionAsks(this.store).ask({
                        acc: this.acc,
                        room,
                        nick: o?.nick ?? nick,
                        ...(p.occupant_id ? { occupant_id: p.occupant_id } : {}),
                        ...(real ? { jid: real } : {}),
                    });
                },
            },
            !!muc &&
                !!o &&
                can('kick') && {
                    separator: true,
                    label: t('Kick…'),
                    icon: 'personRemove',
                    run: () => void this.#reason(t('Kick {nick}', { nick: o.nick }), t('Kick')).then((v) => v !== null && muc.kick(o.nick, v)),
                },
            !!muc && !!o && can('revoke_voice') && { label: t('Revoke voice'), icon: 'micOff', run: () => muc.setRole(o.nick, 'visitor') },
            !!muc && !!o && can('grant_voice') && { label: t('Grant voice'), icon: 'mic', run: () => muc.setRole(o.nick, 'participant') },
            !!real && {
                label: t('Copy address'),
                icon: 'contentCopy',
                separator: true,
                run: () => void this.store.ui.copy(real, t('Address copied')),
            },
        ];
        const list = items.filter((i): i is MenuItem => !!i);
        if (!list.length) return;
        if (list[0]!.separator) list[0] = { ...list[0]!, separator: false };
        this.store.ui.menu({ ...at, title: nick, ...(real ? { subtitle: real } : {}), items: list });
    }

    async #reason(title: string, confirm: string): Promise<string | null> {
        const v = await this.store.ui.prompt({
            title,
            text: t('Reason (optional). A kick only lasts until they walk back in.'),
            label: t('Reason'),
            value: '',
            confirm,
        });
        return v === null ? null : v.trim();
    }

    #membersAction() {
        if (!this.#can('invite')) return nothing;
        const ch = this.#megolmChannel();
        if (ch)
            return html`<button
                slot="actions"
                type="button"
                class="btn btn--quiet action invite-matrix"
                @click=${() => this.store.ui.open('mux-megolm-guests', { acc: this.acc, room: this.room, channel: ch, name: '' })}
            >
                ${icon('personAdd', 20)}<span class="label">${t('Invite Matrix user…')}</span>
            </button>`;
        return html`<button
            slot="actions"
            type="button"
            class="btn btn--quiet action invite"
            @click=${() => this.store.ui.open('mux-invite', { acc: this.acc, jid: this.room })}
        >
            ${icon('personAdd', 20)}<span class="label">${t('Invite link…')}</span>
        </button>`;
    }

    // ---- The phone's swipe to the right ----

    #sheetEl(): HTMLElement | null {
        return this.renderRoot.querySelector<HTMLElement>('aim-sheet.sheet');
    }

    #swipeDown = (e: PointerEvent) => {
        if (e.pointerType !== 'touch' || !e.isPrimary || innerWidth > 720) return;
        this.#swipe = { x: e.clientX, y: e.clientY, dx: 0, on: false };
    };

    #swipeMove = (e: PointerEvent) => {
        const s = this.#swipe;
        if (!s || e.pointerType !== 'touch' || !e.isPrimary) return;
        const dx = e.clientX - s.x;
        const dy = e.clientY - s.y;
        if (!s.on) {
            if (Math.hypot(dx, dy) < 12) return;
            // Clearly sideways and to the right, else the list's scroll.
            if (dx <= 0 || dx < 2 * Math.abs(dy)) {
                this.#swipe = null;
                return;
            }
            s.on = true;
        }
        s.dx = Math.max(0, dx);
        const el = this.#sheetEl();
        if (el) el.style.transform = `translateX(${s.dx}px)`;
    };

    #swipeUp = () => {
        const s = this.#swipe;
        this.#swipe = null;
        const el = this.#sheetEl();
        if (!s?.on || !el) return;
        if (s.dx >= SWIPE_CLOSE * el.getBoundingClientRect().width) {
            this.close();
            return;
        }
        el.style.transform = '';
    };
}

/** A MUX room's panel as a sheet of its own, where there is no column beside the chat (a phone). */
registerDialog('mux-lobby', { surfaces: ['modal'], width: '420px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const panel: LobbyPanel = props.panel === 'members' ? 'members' : 'channels';
    return html`<aim-mux-lobby .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .panel=${panel} .close=${close}></aim-mux-lobby>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-mux-lobby': AimMuxLobby;
    }
}
