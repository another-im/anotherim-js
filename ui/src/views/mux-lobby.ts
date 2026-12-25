import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { chatAcc, roomOf, type ChatEntry, type Occupant } from '../protocol/model.js';
import { memberSections, ownHats, type MemberRank, type MuxParticipant } from '../protocol/mux.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { throughGateway } from '../state/through-gateway.js';
import { mux } from '../state/mux.js';
import { MucRoom } from '../state/muc-room.js';
import { openPm } from '../state/muc-pm.js';
import { mentionAsks } from '../state/mentions.js';
import { occupantDotSource, occupantShow, onStatusDots, presenceDot } from '../state/presence-dot.js';
import { memberLine } from './member-line.js';
import { presenceDotStyles } from './chat-row-styles.js';
import { hatPills, hatStyles } from './hats.js';
import { nickStyle, tintOfNick, unwatchTints, watchTints } from './tint.js';
import { sharedStyles } from './shared-styles.js';
import { emptyStyles, listEmpty, occupantRow, occupantStyles } from './list-row.js';
import { registerDialog } from './sheets/registry.js';
import { icon, type IconName } from './icon.js';
import { below } from './menus.js';
import './avatar.js';
import './sheet.js';

/*
 * A MUX room's Members beside its chat, as a plain room's members are (the
 * user, 2026-12-01: the room's channels are its page in the chat list, only
 * the members on the right): `mux participants` by rank (Owners, Admins,
 * Moderators, Members, Guests) with their hats and whether they are
 * online, a press their menu. Drawn in the people's column beside a lobby
 * or a channel of it (views/attached-columns.ts); without a column (a
 * phone) as a sheet that slides in from the right and a swipe to the right
 * takes away (`registerDialog('mux-lobby')`).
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
        occupantStyles,
        emptyStyles,
        css`
            :host {
                display: contents;
            }

            /* Beside the chat: the column the members fill. */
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

            .panels > aim-sheet {
                flex: 1 1 0;
                min-height: 0;
                min-width: 0;
                --pad: 0;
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

            /* A members' section's heading: small capitals, the count in the accent. */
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

            .section + .section {
                border-top: var(--hairline-width) solid var(--hairline);
                margin-top: 4px;
            }

            .two {
                display: grid;
                flex: 1;
                min-width: 0;
            }

            .members {
                padding-bottom: 8px;
            }

            .occupant.offline .pic {
                opacity: 0.5;
            }

            .occupant.offline .two,
            .occupant.offline .nickline strong {
                color: var(--text-dim);
            }

            .empty {
                --empty-pad: 12px 16px;
                --empty-align: start;
            }

            .more {
                display: block;
                margin: 4px 16px 8px;
            }

            .action {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                /* A row each, the icon under the members' faces, the words with the whole width. */
                flex: 1 1 100%;
                justify-content: flex-start;
                margin-inline: -8px;
                padding-inline: 8px 0;
                text-align: start;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The open chat: the lobby or a channel of the room. */
    @property({ type: String }) jid = '';
    /** Beside the chat, in the people's column. */
    @property({ type: Boolean, reflect: true }) inline = false;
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
        this.#off = [m.subscribe(update), this.store.subscribe(update), onStatusDots(this.store, update)];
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
            return html`<aim-sheet
                class="sheet"
                data-sheet="mux-lobby"
                data-panel="members"
                heading=${t('Members')}
                .count=${this.#memberCount()}
                @close=${() => this.close()}
                @pointerdown=${this.#swipeDown}
                @pointermove=${this.#swipeMove}
                @pointerup=${this.#swipeUp}
                @pointercancel=${this.#swipeUp}
            >
                ${this.#members()} ${this.#membersAction()}
            </aim-sheet>`;
        }
        return html`<div class="panels">
            <aim-sheet inline data-sheet="mux-members" data-panel="members" heading=${t('Members')} .count=${this.#memberCount()}>
                ${this.#members()} ${this.#membersAction()}
            </aim-sheet>
        </div>`;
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
        if (list === null) return listEmpty(t('Loading…'));
        if (!list.list.length) return listEmpty(t('Nobody is here yet.'));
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
        </div>`;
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
        // A gateway's room marks nobody away, only whom it does not know to be here: then what we hear of a contact, else nothing.
        const unsaid = !online && throughGateway(this.store, this.acc, this.room);
        const heard = unsaid && real ? occupantShow(this.store, this.acc, real, '') : '';
        const seen = online || (!!heard && heard !== 'offline');
        const dot = seen ? presenceDot(this.store, this.acc, real || muc?.occupantJid(nick) || '', occupantDotSource(this.store, this.acc, self ? '' : real, o?.show)) : null;
        const tint = nickStyle(tintOfNick(nick));
        const open = (at: { x: number; y: number }) => this.#memberMenu(p, nick, o, self, at);
        return occupantRow({
            cls: `${seen ? 'online' : unsaid ? 'unsaid' : 'offline'} ${self ? 'self' : ''}`,
            data: { occupant: p.occupant_id, nick },
            avatar: { acc: this.acc, jid: real || muc?.occupantJid(nick) || '', via: real, nick, name: nick, dot },
            name: nick,
            tint,
            after: html`${self ? html`<span class="you">${t('(you)')}</span>` : nothing} ${hatPills(ownHats(p))}`,
            // The status line's order (`memberLine`), the address the tooltip.
            lines: unsaid && !seen ? [] : [{ cls: 'state', text: memberLine({ present: seen, status: o?.status ?? '' }, seen ? occupantShow(this.store, this.acc, self ? '' : real, o?.show) : '') }],
            ...(real ? { title: real } : {}),
            menu: true,
            onClick: (e) => open(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : below(e.currentTarget as Element)),
            onMenu: (e) => {
                e.preventDefault();
                e.stopPropagation();
                open({ x: e.clientX, y: e.clientY });
            },
        });
    }

    /**
     * A member's menu: their card while they are in the open chat, Message
     * (their one-to-one chat, where their address is known), write to them
     * privately and mention them while they are in the open chat, then the moderation the room gives us over them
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
            // Their card while they are in the open chat, as their picture over a
            // message there opens it (chat-view.ts `#onOpenOccupant`); one away
            // has no occupant there for the card to show. The members stay under it.
            !self &&
                !!o && {
                    label: t('Profile'),
                    icon: 'person',
                    run: () => this.store.ui.open('contact-info', { acc: this.acc, room, nick: o.nick, occupantId: o.occupant_id ?? '' }),
                },
            // The one-to-one chat with them, the chat list's own (the room page's Direct messages), where their address is known.
            !self &&
                !!real && {
                    label: t('Message'),
                    icon: 'chatBubble',
                    run: () => {
                        leave();
                        void this.store.openChat(real, this.acc);
                    },
                },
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
            // By their address, in the chat or away: out of the whole room, until the ban is lifted (Manage members…).
            !!muc &&
                !self &&
                !!real &&
                this.#mayBan(p, o) && {
                    label: t('Ban…'),
                    icon: 'block',
                    danger: true,
                    run: () => void this.#reason(t('Ban {nick}', { nick }), t('Ban'), true).then((v) => v !== null && muc.setAffiliation(real, 'outcast', v)),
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

    /** Whether we may ban them: libtacky's word for one in the chat, else the room's `ban` permission, never over an owner nor, but for an owner, over an admin (issue #314). */
    #mayBan(p: MuxParticipant, o: Occupant | undefined): boolean {
        if (o?.caps?.ban) return true;
        const mine = mux(this.store).room(this.acc, this.room)?.affiliation;
        return this.#can('ban') && p.affiliation !== 'owner' && (p.affiliation !== 'admin' || mine === 'owner');
    }

    async #reason(title: string, confirm: string, ban = false): Promise<string | null> {
        const v = await this.store.ui.prompt({
            title,
            text: ban ? t('Reason (optional). A ban keeps them out until it is lifted.') : t('Reason (optional). A kick only lasts until they walk back in.'),
            label: t('Reason'),
            value: '',
            confirm,
            ...(ban ? { danger: true } : {}),
        });
        return v === null ? null : v.trim();
    }

    /**
     * Invite… as a plain room's (muc-details.ts): the contacts picker in
     * invite mode (chat-picker.ts, `muc-invite`), several people at once,
     * each sent a direct invitation with a single-use token of the room
     * (MucRoom.inviteAll's MUX branch). The link stays in the room's menu.
     */
    #membersAction() {
        const manages = ['owner', 'admin'].includes(mux(this.store).room(this.acc, this.room)?.affiliation ?? '');
        // The lists by standing, the banned among them, as a plain room's (issue #314).
        const manage = manages
            ? html`<button slot="actions" type="button" class="btn btn--quiet action manage" @click=${() => this.store.ui.open('room-members', { acc: this.acc, jid: this.jid })}>
                  ${icon('group', 20)}<span class="label">${t('Manage members…')}</span>
              </button>`
            : nothing;
        if (!this.#can('invite')) return manage;
        return html`${manage}<button
            slot="actions"
            type="button"
            class="btn btn--quiet action invite"
            title=${t('Invite people to this room')}
            @click=${() => this.store.ui.open('muc-invite', { acc: this.acc, jid: this.room, name: mux(this.store).roomName(this.acc, this.room) })}
        >
            ${icon('personAdd', 20)}<span class="label">${t('Invite…')}</span>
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

/** A MUX room's members as a sheet of its own, where there is no column beside the chat (a phone). */
registerDialog('mux-lobby', { surfaces: ['modal'], width: '420px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-lobby .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .close=${close}></aim-mux-lobby>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-mux-lobby': AimMuxLobby;
    }
}
