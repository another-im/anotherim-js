import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { ChatEntry } from '../protocol/model.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import {
    channelName,
    channelOfRow,
    isCategoryHead,
    isGhost,
    isLiveOccupant,
    isLiveVoice,
    isPrivateChannel,
    isVoiceRow,
    type ListItem,
    type MuxCategoryHead,
    type MuxGhost,
    type MuxLiveVoice,
    type MuxVoiceRow,
} from '../protocol/mux.js';
import { megolmMode } from '../protocol/megolm.js';
import { DETAILS_COLUMN_WIDTH, type DialogMeta } from '../state/dialogs.js';
import { chatActions, inRoom } from '../state/chat-actions.js';
import { mux, SPACE_KIND } from '../state/mux.js';
import { muxVoice } from '../state/mux-voice.js';
import { roomDms } from '../state/mux-dms.js';
import { gridKey, groupCallGrid } from '../state/group-call-grid.js';
import { gridCallElapsed } from '../state/ongoing-calls.js';
import { isMuted } from '../state/mute.js';
import { missingFeatures, needsAppText } from '../state/requires.js';
import { personName } from '../state/person-name.js';
import { presenceDot } from '../state/presence-dot.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { ui } from './primitives.js';
import { badgeStyles, unreadBadge } from './badge.js';
import { presenceDotStyles } from './chat-row-styles.js';
import { presenceDotMark } from './presence-dot.js';
import { icon, type IconName } from './icon.js';
import { megolmGlyph } from './megolm-glyph.js';
import { below, openMenu } from './menus.js';
import { clearMark } from './clear-mark.js';
import { isClearRoom, omemoRooms } from '../state/omemo-room.js';
import { notifyMark } from './quiet-actions.js';
import { liveChannelMenu } from './mux-voice.js';
import { openDmPicker } from './mux-dms.js';
import { categoryMenuItems, channelManageItems, roomMenuItems } from './mux-channel-menus.js';
import './sheet.js';
import './avatar.js';
import './group-call-bar.js';
import { notHere } from '../state/reason.js';

/*
 * A MUX room's page (the owner, 2026-12-17): the room as a panel on the
 * right, as Room details and Members are -- the shared sheet with its
 * header (the room's name, ⋯ for the room's menu, ✕), grey upper-case
 * headings, plain rows of the primitives. The chat list stays the list;
 * a channel picked opens in the chat's column as any chat does. Where the
 * dialogs give it no column (a phone, Popups) it is the same sheet over
 * the window, and a channel picked puts it away.
 *
 * Top to bottom: Find channel; the Lobby, the channels outside every
 * category under Channels, then each category (a press on its heading
 * folds it, "+" a new channel in it, a right-click its menu); the call we
 * are in lit with who is in it; Add channels; Direct messages ("+" a member
 * to write to) and Invite members. While Find channel holds words, only the
 * channels and chats it finds.
 */

/** Where it is drawn: beside the chat at any width past a phone's, else a sheet. */
export const MUX_SPACE_META: DialogMeta = {
    surfaces: ['modal', 'attached'],
    width: '420px',
    height: '80%',
    slot: 'details',
    columnWidth: DETAILS_COLUMN_WIDTH,
    noRoom: 'modal',
    autoAnyWidth: true,
};

/** Direct messages' fold, kept as a category's (state/mux.ts foldCategory). */
const DM_FOLD = '\u0001dms';

@customElement('aim-mux-space')
export class AimMuxSpace extends LitElement {
    static override styles = [
        sharedStyles,
        ui,
        badgeStyles,
        presenceDotStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 420px;
            }

            :host([inline]) {
                display: flex;
                flex-direction: column;
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
            }

            aim-sheet {
                --pad: 0 0 12px;
            }

            ul {
                margin: 0;
                padding: 0;
                list-style: none;
            }

            .search {
                margin: 4px var(--row-inset) 8px;
            }

            /* Settings' headings: small, grey, upper case. */
            .sec {
                text-transform: uppercase;
                letter-spacing: 0.08em;
                align-items: center;
                padding-inline-end: 8px;
            }

            .sec .fold {
                flex: 1;
                min-width: 0;
                display: flex;
                align-items: center;
                gap: 4px;
                padding: 0;
                color: inherit;
                font: inherit;
                letter-spacing: inherit;
                text-transform: inherit;
                text-align: start;
            }

            .sec .fold .chev {
                display: grid;
                transition: transform 0.15s;
            }

            .sec .fold[aria-expanded='false'] .chev {
                transform: rotate(-90deg);
            }

            :host(:dir(rtl)) .sec .fold[aria-expanded='false'] .chev {
                transform: rotate(90deg);
            }

            .sec .add {
                width: 28px;
                height: 28px;
            }

            .row .end {
                flex: none;
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .row.unread .t1 {
                font-weight: 600;
            }

            .row.quiet .t1,
            .row.unjoined .t1 {
                color: var(--text-dim);
            }

            .row.needs {
                opacity: 0.6;
            }

            /* A row with buttons of its own after it: the row and they on one line. */
            .with {
                display: flex;
                align-items: center;
                padding-inline-end: 8px;
            }

            .with > .row {
                flex: 1;
                min-width: 0;
            }

            .ic .lock {
                position: absolute;
                right: -3px;
                bottom: -3px;
                display: grid;
            }

            /* One column for every row's glyph, whatever its drawing's own width. */
            .ic {
                position: relative;
                width: 20px;
                place-items: center;
            }

            .live .ic {
                color: var(--positive);
            }

            .face {
                position: relative;
                display: grid;
                --size: 28px;
                width: 28px;
                margin-inline: -4px;
            }

            .people {
                --list-gutter: var(--row-inset);
                --set-in: calc(20px + var(--row-gap));
                padding-bottom: 4px;
            }

            /* The call we are in, at the foot of the room's channels (Discord's "Voice connected"). */
            aim-group-call-bar {
                flex: none;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .empty-note {
                margin: 0;
                padding: 12px var(--row-inset);
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The room's JID, lower case. */
    @property({ type: String }) jid = '';
    @property({ type: Boolean, reflect: true }) inline = false;
    /** Puts the sheet away (the dialog's own close): a channel picked over the window. */
    @property({ attribute: false }) close: (() => void) | null = null;

    @state() private filter = '';

    #offs: Array<() => void> = [];
    /** The voice channels drawn, `acc\njid`: watched for who is in them (state/mux-voice.ts refcounts). */
    #watched = new Set<string>();
    #shown = new Set<string>();
    /** The call whose bar the page draws at its foot (beside the chat only), the dock's then none. */
    #bar = '';
    #barHeld = '';

    override connectedCallback(): void {
        super.connectedCallback();
        const s = this.store;
        const again = () => this.requestUpdate();
        this.#offs = [s.subscribe(again), mux(s).subscribe(again), muxVoice(s).subscribe(again), groupCallGrid(s).subscribe(again), omemoRooms(s).subscribe(again)];
        void mux(s).channels(this.acc, this.jid);
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const off of this.#offs) off();
        this.#offs = [];
        this.#watch(new Set());
        this.#hold('');
    }

    override updated(): void {
        this.#watch(this.#shown);
        this.#hold(this.#bar);
    }

    #hold(k: string): void {
        if (k === this.#barHeld) return;
        const grid = groupCallGrid(this.store);
        if (this.#barHeld) grid.holdBar(this.#barHeld, false);
        if (k) grid.holdBar(k, true);
        this.#barHeld = k;
    }

    /** Our call in one of the room's voice channels, while the page is beside the chat: its grid key, else ''. */
    #barKey(): string {
        if (!this.inline) return '';
        const live = muxVoice(this.store).liveCall(this.acc, this.jid);
        const k = live ? gridKey(this.acc, live.jid) : '';
        return k && groupCallGrid(this.store).call(k) ? k : '';
    }

    #watch(want: ReadonlySet<string>): void {
        const mv = muxVoice(this.store);
        for (const k of [...this.#watched]) {
            if (want.has(k)) continue;
            const [acc, jid] = k.split('\n') as [string, string];
            mv.unwatch(acc, jid);
            this.#watched.delete(k);
        }
        for (const k of want) {
            if (this.#watched.has(k)) continue;
            const [acc, jid] = k.split('\n') as [string, string];
            mv.watch(acc, jid);
            this.#watched.add(k);
        }
    }

    get #room() {
        return { acc: this.acc, jid: this.jid };
    }

    #name(): string {
        const m = mux(this.store);
        return m.room(this.acc, this.jid)?.name || m.roomName(this.acc, this.jid);
    }

    override render() {
        const store = this.store;
        const m = mux(store);
        const q = this.filter.trim().toLowerCase();
        const rows = chatActions(store).pageRows(store.state.chats, this.#room);
        const all = this.#withChannelsHead(m.roomItems(rows, this.acc, this.jid));
        const items = q ? this.#found(all, q) : this.#unfolded(all);
        const dms = this.#dms(q);
        this.#shown = new Set(items.filter((x): x is MuxGhost => isGhost(x) && x.kind === 'voice').map((g) => `${g.acc}\n${g.jid}`));
        const add = !q && m.can(this.acc, this.jid, 'manage-channels') === true;
        const invite = !q && m.can(this.acc, this.jid, 'invite') === true;
        this.#bar = this.#barKey();
        return html`<aim-sheet data-sheet="mux-space" heading=${this.#name()} ?inline=${this.inline}>
            <button slot="header" type="button" class="tool room-menu" title=${t('Room actions')} aria-haspopup="menu" @click=${this.#roomMenu} @contextmenu=${this.#roomMenu}>
                ${icon('moreHoriz', 18)}<span class="sr-only">${t('Room actions')}</span>
            </button>
            <label class="search">
                ${icon('search', 18)}
                <input
                    id="channel-filter"
                    type="search"
                    placeholder=${t('Find channel')}
                    aria-label=${t('Find channel')}
                    .value=${this.filter}
                    @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
                    @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'Escape' && this.filter) {
                            e.stopPropagation();
                            this.filter = '';
                        }
                    }}
                />
            </label>
            <ul class="channels" aria-label=${t('Channels')}>
                ${items.map((x) => this.#item(x))}
            </ul>
            ${add ? html`<ul class="adds">${this.#footRow('add-channels', 'add', t('Add channels'), () => store.ui.open('mux-channel-new', this.#room))}</ul>` : nothing}
            ${q && !items.length && !dms.length ? html`<p class="empty-note">${t('Nothing found')}</p>` : nothing} ${this.#dmSection(dms, q, invite)}
        </aim-sheet>${this.#bar ? html`<aim-group-call-bar .store=${store} .key=${this.#bar}></aim-group-call-bar>` : nothing}`;
    }

    #roomMenu = (e: MouseEvent) => {
        e.preventDefault();
        this.store.ui.menu({ ...below(e.currentTarget as Element, { end: true }), title: this.#name(), items: roomMenuItems(this.store, this.#room) });
    };

    /** The channels outside every category under a heading of their own, Channels, after the lobby. */
    #withChannelsHead(items: ListItem[]): ListItem[] {
        const room = this.jid;
        for (let i = 0; i < items.length; i++) {
            const x = items[i]!;
            if (isCategoryHead(x)) return items;
            if (isLiveOccupant(x) || roomOf(x.jid).toLowerCase() === room) continue;
            const head: MuxCategoryHead = { mux_cat: true, acc: this.acc, room, jid: room, name: '' };
            return [...items.slice(0, i), head, ...items.slice(i)];
        }
        return items;
    }

    /** Folded categories' channels left out, but for the open one, an unread one and the call we are in. */
    #unfolded(items: ListItem[]): ListItem[] {
        const m = mux(this.store);
        let folded = false;
        return items.filter((x) => {
            if (isCategoryHead(x)) {
                folded = m.categoryFolded(x.acc, x.room, x.name);
                return true;
            }
            if (!folded || isLiveVoice(x) || isLiveOccupant(x)) return true;
            if (isGhost(x) && x.unread) return true;
            if (isGhost(x) || isVoiceRow(x)) return !!x.chat && (!!x.chat.unread || this.#isOpen(x.chat));
            return !!x.unread || this.#isOpen(x);
        });
    }

    /** Find channel's hits: every channel whose name holds the words, joined or not, no headings. */
    #found(items: ListItem[], q: string): ListItem[] {
        return items.filter((x) => {
            if (isCategoryHead(x) || isLiveOccupant(x)) return false;
            if (isGhost(x) || isVoiceRow(x) || isLiveVoice(x)) return x.name.toLowerCase().includes(q);
            return this.#channelLabel(x).toLowerCase().includes(q);
        });
    }

    #dms(q: string): ChatEntry[] {
        const all = roomDms(this.store, this.acc, this.jid);
        return q ? all.filter((c) => (personName(this.store, this.acc, c) || c.jid).toLowerCase().includes(q)) : all;
    }

    #isOpen(c: ChatEntry): boolean {
        const s = this.store.state;
        return c.jid === s.openChat && chatAcc(c, this.acc) === s.activeAccount;
    }

    #lobby(c: ChatEntry): boolean {
        return roomOf(c.jid).toLowerCase() === this.jid;
    }

    #channelLabel(c: ChatEntry): string {
        if (this.#lobby(c)) return t('Lobby');
        const m = mux(this.store);
        return channelName(c, m.roomName(this.acc, this.jid), m.channel(this.acc, this.jid, channelOfRow(c)));
    }

    #item(x: ListItem): TemplateResult | typeof nothing {
        if (isCategoryHead(x)) return this.#category(x);
        if (isLiveVoice(x)) return this.#liveVoice(x);
        if (isLiveOccupant(x))
            return html`<li class="people" data-occupant=${x.occupant_id}>
                <aim-live-voice-occupant .store=${this.store} .acc=${x.acc} .channel=${x.jid} occupant=${x.occupant_id}></aim-live-voice-occupant>
            </li>`;
        if (isGhost(x)) return this.#ghost(x);
        if (isVoiceRow(x)) return this.#ghost({ ...x, mux_ghost: true, kind: 'voice' } as MuxGhost & { mux_voice?: true });
        return this.#channel(x);
    }

    /** A channel's glyph: the lobby's, a globe or a lock by who sees it, a voice channel's speaker, Megolm's mark. */
    #glyph(kind: string, priv: boolean, lobby = false, megolm = false): TemplateResult {
        if (lobby) return icon('forum', 20);
        if (kind === 'voice') return html`${icon('volumeUp', 20)}${priv ? html`<span class="lock" data-private>${icon('lock', 10)}</span>` : nothing}`;
        if (megolm) return megolmGlyph(20);
        return html`<span class="privacy" data-privacy=${priv ? 'private' : 'public'}>${icon(priv ? 'lock' : 'globe', 20)}</span>`;
    }

    /** A category's heading: a press folds it, "+" a new channel in it, a right-click its menu. */
    #category(h: MuxCategoryHead) {
        const store = this.store;
        const m = mux(store);
        const folded = m.categoryFolded(h.acc, h.room, h.name);
        const label = h.name || t('Channels');
        const add = m.can(h.acc, h.room, 'manage-channels') === true;
        return html`<li class="sec cat" data-category=${h.name}>
            <button
                type="button"
                class="fold"
                aria-expanded=${folded ? 'false' : 'true'}
                @click=${() => m.foldCategory(h.acc, h.room, h.name, !folded)}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    const items = h.name ? categoryMenuItems(store, h.acc, h.room, h.name) : [];
                    if (items.length) store.ui.menu({ x: e.clientX, y: e.clientY, title: h.name, items });
                }}
            >
                <span class="chev" aria-hidden="true">${icon('keyboardArrowDown', 16)}</span><span class="cat-name">${label}</span>
            </button>
            ${add
                ? html`<button type="button" class="tool add" title=${t('New channel…')} aria-label=${`${t('New channel…')} ${label}`} @click=${() => store.ui.open('mux-channel-new', { acc: h.acc, jid: h.room, category: h.name })}>
                      ${icon('add', 16)}
                  </button>`
                : nothing}
        </li>`;
    }

    /** A joined channel (or the lobby): its glyph, its name, its bell and badge; a press opens it, a right-click its menu. */
    #channel(c: ChatEntry) {
        const store = this.store;
        const acc = chatAcc(c, this.acc);
        const m = mux(store);
        const lobby = this.#lobby(c);
        const meta = lobby ? undefined : m.channel(acc, this.jid, channelOfRow(c));
        const lacks = missingFeatures(store, acc, c);
        const muted = isMuted(c);
        const name = this.#channelLabel(c);
        const sub = c.mux_ended ? t('You can no longer see this channel.') : lacks.length ? needsAppText(lacks) : inRoom(c) ? '' : t('Not joined');
        return html`<li data-jid=${c.jid}>
            <button
                type="button"
                class="row channel ${this.#isOpen(c) ? 'on' : ''} ${c.unread ? 'unread' : ''} ${muted ? 'quiet' : ''} ${inRoom(c) ? '' : 'unjoined'} ${lacks.length ? 'needs' : ''}"
                aria-current=${this.#isOpen(c) ? 'true' : 'false'}
                @click=${() => this.#openChat(acc, c.jid)}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    openMenu(store, 'chat-row', { acc, chat: c }, { x: e.clientX, y: e.clientY }, { title: name });
                }}
            >
                <span class="ic">${this.#glyph('text', isPrivateChannel(meta), lobby, megolmMode(c))}</span>
                <span class="tx"><span class="t1 name">${name}</span>${sub ? html`<span class="t2">${sub}</span>` : nothing}</span>
                <span class="end">${clearMark(isClearRoom(store, acc, c))}${notifyMark(c)}${c.unread ? unreadBadge(c.unread, { mentions: !!c.unread_mentions, muted }) : nothing}</span>
            </button>
        </li>`;
    }

    /**
     * A channel with no chat row (not joined, a voice one, a feed): a press
     * joins a text one and opens it, joins a voice one's call; a feed stays
     * "Later". A voice channel's chat's unread and its chat button beside
     * it, who is in its call under it. A right-click: its management.
     */
    #ghost(g: MuxGhost) {
        const store = this.store;
        const lacks = missingFeatures(store, g.acc, g);
        const text = g.kind === 'text' && !lacks.length;
        const voice = g.kind === 'voice' && !lacks.length;
        // Its call is not in this build: greyed, its chat as before.
        const none = voice && muxVoice(store).none;
        const live = text || (voice && !none);
        const line = lacks.length ? needsAppText(lacks) : text ? t('Not joined') : voice ? this.#voiceLine(g) : t('Later');
        const chat = voice ? g.chat : undefined;
        const listed = mux(store).channel(g.acc, g.room, g.jid);
        const priv = isPrivateChannel(listed);
        const people = voice ? muxVoice(store).occupants(g.acc, g.jid) : null;
        const inCall = !!groupCallGrid(store).call(gridKey(g.acc, g.jid));
        return html`<li class="ghost ${g.kind}" data-jid=${g.jid}>
            <div class="with">
                <button
                    type="button"
                    class="row ${text || !live ? 'unjoined' : ''} ${live ? '' : 'quiet'} ${lacks.length ? 'needs' : ''} ${chat?.unread || g.unread ? 'unread' : ''} ${chat && this.#isOpen(chat) ? 'on' : ''}"
                    aria-disabled=${live ? 'false' : 'true'}
                    aria-label=${`${g.name}, ${line}`}
                    @click=${() => {
                        if (text) void this.#joinText(g.acc, g.jid);
                        else if (voice && !none) this.#joinVoice(g);
                    }}
                    @contextmenu=${(e: MouseEvent) => {
                        if (!channelManageItems(store, g.acc, g.room, g.jid).length) return;
                        e.preventDefault();
                        const at = { x: e.clientX, y: e.clientY };
                        const ready = g.kind === 'voice' ? muxVoice(store).resolve(g.acc, g.jid).catch(() => null) : Promise.resolve(null);
                        void ready.then(() => store.ui.menu({ ...at, title: g.name, items: channelManageItems(store, g.acc, g.room, g.jid) }));
                    }}
                >
                    <span class="ic">${this.#glyph(g.kind, priv, false, g.kind !== 'voice' && megolmMode(g))}</span>
                    <span class="tx"><span class="t1 name">${g.name}</span><span class="t2">${line}</span></span>
                    ${g.unread ? html`<span class="end">${unreadBadge(g.unread, { mentions: !!g.unread_mentions, muted: true })}</span>` : chat?.unread ? html`<span class="end">${unreadBadge(chat.unread, { mentions: !!chat.unread_mentions, muted: isMuted(chat) })}</span>` : text && listed?.encryption === 'none' ? html`<span class="end">${clearMark(true)}</span>` : nothing}
                </button>
                ${chat ? this.#chatButton(g.acc, g.jid, g.name) : nothing}
            </div>
            ${people?.length && !inCall
                ? html`<ul class="voice-people">
                      ${people.map(
                          (o) => html`<li class="people" data-occupant=${o.occupant_id}>
                              <aim-live-voice-occupant .store=${store} .acc=${g.acc} .channel=${g.jid} occupant=${o.occupant_id}></aim-live-voice-occupant>
                          </li>`,
                      )}
                  </ul>`
                : nothing}
        </li>`;
    }

    /** The voice channel whose call we are in, lit: a press brings the call up, ⋯ (or a right-click) its menu. */
    #liveVoice(v: MuxLiveVoice) {
        const store = this.store;
        const grid = groupCallGrid(store);
        const k = gridKey(v.acc, v.jid);
        const c = grid.call(k);
        const name = mux(store).channel(v.acc, v.room, v.jid)?.name || v.name;
        const n = muxVoice(store).occupants(v.acc, v.jid)?.length ?? 0;
        const line = !c || gridCallElapsed(c) === null ? t('Connecting…') : tn('Live · {n} in voice', 'Live · {n} in voice', n);
        const menu = (at: { x: number; y: number }) => store.ui.menu({ ...at, title: name, items: liveChannelMenu(store, v.acc, v.jid, v.room) });
        const chat = v.chat;
        return html`<li class="live" data-jid=${v.jid}>
            <div class="with">
                <button
                    type="button"
                    class="row ${chat && this.#isOpen(chat) ? 'on' : ''}"
                    aria-label=${`${name}, ${line}`}
                    @click=${() => grid.open(k)}
                    @contextmenu=${(e: MouseEvent) => {
                        e.preventDefault();
                        menu({ x: e.clientX, y: e.clientY });
                    }}
                >
                    <span class="ic">${icon('volumeUp', 20)}</span>
                    <span class="tx"><span class="t1 name">${name}</span><span class="t2 live-line">${line}</span></span>
                    ${chat?.unread ? html`<span class="end">${unreadBadge(chat.unread, { mentions: !!chat.unread_mentions, muted: isMuted(chat) })}</span>` : nothing}
                </button>
                ${chat ? this.#chatButton(v.acc, v.jid, name) : nothing}
                <button type="button" class="tool live-menu" aria-haspopup="menu" aria-label=${t('Voice channel actions')} title=${t('Actions')} @click=${(e: MouseEvent) => menu(below(e.currentTarget as Element, { end: true }))}>
                    ${icon('moreHoriz', 18)}
                </button>
            </div>
        </li>`;
    }

    /** A voice channel's chat button: its chat opened, not the call. */
    #chatButton(acc: string, jid: string, name: string) {
        return html`<button type="button" class="tool voice-chat-open" aria-label=${`${t('Open chat')}: ${name}`} title=${t('Open chat')} @click=${() => void this.#joinText(acc, jid)}>
            ${icon('chatBubble', 18)}
        </button>`;
    }

    #voiceLine(v: MuxVoiceRow | MuxGhost): string {
        if (groupCallGrid(this.store).call(gridKey(v.acc, v.jid))) return t('You are in this call');
        const mv = muxVoice(this.store);
        if (mv.none) return notHere();
        const n = mv.occupants(v.acc, v.jid)?.length ?? mv.peekInfo(v.acc, v.jid)?.participants ?? 0;
        return n ? tn('{n} in voice', '{n} in voice', n) : t('Voice channel');
    }

    #joinVoice(v: MuxVoiceRow | MuxGhost): void {
        const grid = groupCallGrid(this.store);
        const k = gridKey(v.acc, v.jid);
        if (grid.call(k)) grid.open(k);
        else void muxVoice(this.store).join(v.acc, v.jid, v.room);
    }

    /** A chat opened from the panel; over the window the sheet then gives way to it. */
    #openChat(acc: string, jid: string): void {
        void this.store.openChat(jid, acc);
        if (!this.inline) this.close?.();
    }

    async #joinText(acc: string, jid: string): Promise<void> {
        if (!this.inline) this.close?.();
        await mux(this.store).openChannel(acc, jid);
    }

    /** A row at the end: a glyph, its words. */
    #footRow(action: string, glyph: IconName, label: string, run: () => void) {
        return html`<li data-action=${action}>
            <button type="button" class="row more" @click=${run}>
                <span class="ic">${icon(glyph, 20)}</span>
                <span class="tx"><span class="t1">${label}</span></span>
            </button>
        </li>`;
    }

    /** Direct messages: folding as a category does, "+" a member to write to, the chats newest first, Invite members. */
    #dmSection(dms: ChatEntry[], q: string, invite: boolean) {
        const store = this.store;
        const m = mux(store);
        if (q && !dms.length) return nothing;
        const folded = !q && m.categoryFolded(this.acc, this.jid, DM_FOLD);
        const shown = folded ? dms.filter((c) => !!c.unread || this.#isOpen(c)) : dms;
        return html`<ul class="dms" aria-label=${t('Direct messages')}>
            <li class="sec cat dm-head" data-category="dms">
                <button type="button" class="fold" aria-expanded=${folded ? 'false' : 'true'} @click=${() => m.foldCategory(this.acc, this.jid, DM_FOLD, !folded)}>
                    <span class="chev" aria-hidden="true">${icon('keyboardArrowDown', 16)}</span><span class="cat-name">${t('Direct messages')}</span>
                </button>
                <button type="button" class="tool add dm-add" title=${t('Direct message')} aria-haspopup="menu" @click=${(e: MouseEvent) => openDmPicker(store, this.acc, this.jid, below(e.currentTarget as Element, { end: true }))}>
                    ${icon('add', 16)}
                </button>
            </li>
            ${shown.map((c) => this.#dmRow(c))} ${invite ? this.#footRow('invite-members', 'personAdd', t('Invite members'), this.#invite) : nothing}
        </ul>`;
    }

    #invite = () => this.store.ui.open('muc-invite', { acc: this.acc, jid: this.jid, name: this.#name() });

    /** One of the room's Direct messages: the person's picture and dot, their name, the badge. */
    #dmRow(c: ChatEntry) {
        const store = this.store;
        const acc = this.acc;
        const name = personName(store, acc, c) || c.jid;
        const dot = presenceDot(store, acc, c.jid, { presence: c.presence, idle_since: c.idle_since, presence_stale: !!c.presence_stale, last_message: c.last_message }, false);
        const muted = isMuted(c);
        return html`<li class="dm" data-jid=${c.jid}>
            <button
                type="button"
                class="row ${this.#isOpen(c) ? 'on' : ''} ${c.unread ? 'unread' : ''} ${muted ? 'quiet' : ''}"
                aria-current=${this.#isOpen(c) ? 'true' : 'false'}
                @click=${() => this.#openChat(acc, c.jid)}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    openMenu(store, 'chat-row', { acc, chat: c }, { x: e.clientX, y: e.clientY }, { title: name });
                }}
            >
                <span class="ic face"><aim-avatar .acc=${acc} .jid=${c.jid} .name=${name} nobadge></aim-avatar>${presenceDotMark(dot)}</span>
                <span class="tx"><span class="t1 name">${name}</span></span>
                <span class="end">${notifyMark(c)}${c.unread ? unreadBadge(c.unread, { mentions: !!c.unread_mentions, muted }) : nothing}</span>
            </button>
        </li>`;
    }
}

registerDialog(SPACE_KIND, MUX_SPACE_META, (props, { store, mode, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const jid = String(props.jid ?? '').toLowerCase();
    return html`<aim-mux-space ?inline=${mode === 'attached'} .store=${store} .acc=${acc} .jid=${jid} .close=${close}></aim-mux-space>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-mux-space': AimMuxSpace;
    }
}
