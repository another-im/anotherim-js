import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Occupant } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { chatActions } from '../state/chat-actions.js';
import { omemoRooms } from '../state/omemo-room.js';
import {
    MucRoom,
    canModerate,
    groupOf,
    occupantMatches,
    type OccupantGroup,
    type RoomState,
} from '../state/muc-room.js';
import { registerSheet } from './sheets/registry.js';
import { showStatusDots } from '../state/preferences.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { below } from './menus.js';
import { bareJid } from './jid.js';
import { openPm } from '../state/muc-pm.js';
import './avatar.js';
import './media-browser.js';
import './sheet.js';
import { openRoomEncryptionInfo } from './encryption-info.js';

/*
 * The words for tacky's vocabulary, kept with the page as the Qt one keeps
 * them: the model speaks XMPP's terms, and this is where they are read aloud.
 */
const GROUP_LABEL: Record<OccupantGroup, string> = {
    moderator: t('Moderators'),
    participant: t('Participants'),
    visitor: t('Visitors'),
    other: t('Others'),
};

export function roleLabel(role = ''): string {
    switch (role) {
        case 'moderator':
            return t('Moderator');
        case 'participant':
            return t('Participant');
        case 'visitor':
            return t('Visitor');
        default:
            return t('No role');
    }
}

export function affiliationLabel(affiliation = ''): string {
    switch (affiliation) {
        case 'owner':
            return t('Owner');
        case 'admin':
            return t('Admin');
        case 'member':
            return t('Member');
        case 'outcast':
            return t('Banned');
        default:
            return '';
    }
}

export function showLabel(show = ''): string {
    switch (show) {
        case 'away':
            return t('Away');
        case 'xa':
            return t('Away for a while');
        case 'dnd':
            return t('Do not disturb');
        default:
            return t('Available');
    }
}

/** The presence dot's colour for a show: amber away, red busy, green otherwise. */
export function showTone(show = ''): string {
    return show === 'away' || show === 'xa' ? 'var(--warning)' : show === 'dnd' ? 'var(--negative)' : 'var(--positive)';
}

/**
 * One room, in two pages: `MucDetailsPage.qml` split as Telegram splits it
 * (the user, 2026-10-13: "separate MUC members list from 'contact info' --
 * it should be separate button in a headerbar ... people button that opens
 * sidebar with MUC participants").
 *
 * The details (the header's name, or More): what the room is about, its
 * media, where you stand, its encryption, and the room's verbs, gated by
 * your own role and affiliation.
 *
 * The people (`people`, the header's People button): who is in it, grouped
 * by role, with a field to find someone at the top, each occupant's verbs
 * gated by the caps tacky stamped on their row, and the legend of the
 * roles and the dots.
 *
 * Everything OMEMO about the room is one row, "Encryption information" with
 * the padlock and the room's state, as contact info has it; it opens that
 * window (`encryption-info.ts`), where the switch and the members' keys are.
 */
@customElement('aim-muc-details')
export class AimMucDetails extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
                --sheet-width: 520px;
            }

            /* The chat's media, a card of rows of its own (media-browser.ts). */
            .media-card {
                margin-bottom: 14px;
                border-radius: var(--radius-card);
                background: var(--background);
                border: var(--hairline-width) solid var(--hairline);
                overflow: hidden;
            }

            /* Beside the chat, this element is the column the sheet fills. */
            :host([inline]) {
                display: flex;
                flex-direction: column;
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
            }

            .head-button {
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .head-button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .filter {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-bottom: 12px;
            }

            .filter > .icon {
                flex: 0 0 auto;
                color: var(--text-dim);
            }

            .filter input {
                flex: 1;
                min-width: 0;
            }

            .filter .count {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .room {
                display: flex;
                gap: 14px;
                align-items: flex-start;
                --size: 60px;
            }

            .room .two .l1 {
                font-size: var(--font-size-large);
                font-weight: 700;
                white-space: normal;
            }

            .jidline {
                display: flex;
                align-items: center;
                gap: 4px;
                min-width: 0;
            }

            .jidline span {
                flex: 1;
                min-width: 0;
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .chips {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                margin-top: 4px;
            }

            .chip--count {
                color: var(--accent-deep);
            }

            .chip--warn {
                color: var(--warning);
            }

            .chip--owner {
                color: var(--accent-deep);
            }

            .chip--self {
                color: var(--accent);
            }

            .subject {
                margin: 0;
                white-space: pre-wrap;
            }

            .me {
                display: flex;
                align-items: center;
                gap: 10px;
                --size: 34px;
            }

            .me strong {
                flex: 1;
                min-width: 0;
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .section {
                margin: 4px 0 6px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            .group {
                padding: 8px 0 4px;
                border-bottom: var(--hairline-width) solid var(--hairline);
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 700;
            }

            .occupant {
                display: flex;
                align-items: center;
                gap: 12px;
                padding: 8px 0;
                min-height: 56px;
            }

            .occupant.can {
                cursor: pointer;
            }

            .occupant.can:hover {
                background: var(--menu-hover);
            }

            .pic {
                position: relative;
                flex: 0 0 auto;
                --size: 40px;
            }

            /* The presence mark, punched out of the row: a ring the colour of
               the page behind a filled -- or, for extended away, hollow --
               dot. */
            .dot {
                position: absolute;
                right: -2px;
                bottom: -2px;
                width: 14px;
                height: 14px;
                border-radius: 50%;
                background: var(--surface);
                display: grid;
                place-items: center;
            }

            .dot::after {
                content: '';
                display: block;
                width: 10px;
                height: 10px;
                border-radius: 50%;
                box-sizing: border-box;
                background: var(--tone);
            }

            .dot--hollow::after {
                background: transparent;
                border: 2px solid var(--tone);
            }

            .nickline {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
            }

            .nickline strong {
                flex: 0 1 auto;
                min-width: 0;
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .legend-toggle {
                display: flex;
                align-items: center;
                width: 100%;
                gap: 8px;
                font-weight: 600;
                text-align: left;
            }

            .legend-toggle span {
                flex: 1;
            }

            .legend h4 {
                margin: 8px 0 2px;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
            }

            .legend dl {
                display: grid;
                grid-template-columns: 110px 1fr;
                gap: 2px 10px;
                margin: 0;
                font-size: var(--font-size-small);
            }

            .legend dt {
                font-weight: 700;
            }

            .legend dd {
                margin: 0;
                color: var(--text-dim);
            }

            /* The bookmark's autojoin flag, as a switch row under the subject. */
            .autojoin {
                display: flex;
                align-items: center;
                gap: 10px;
                margin-top: 10px;
                cursor: pointer;
            }

            .autojoin .two {
                flex: 1;
                min-width: 0;
            }

            .autojoin .l1 {
                display: block;
                font-weight: 600;
            }

            .autojoin input {
                flex: none;
                width: 18px;
                height: 18px;
                margin: 0;
                accent-color: var(--accent);
                cursor: pointer;
            }

            .autojoin .caption {
                margin: 0;
            }

            /* The Encryption information row: padlock, title and state, chevron (contact info's). */
            .row-button {
                display: flex;
                align-items: center;
                gap: 12px;
                width: 100%;
                padding: 4px 0;
                text-align: left;
                border-radius: var(--radius-control);
            }

            .row-button .lock {
                display: grid;
                place-items: center;
                color: var(--positive);
            }

            .row-button.off .lock {
                color: var(--warning);
            }

            .row-button .text {
                flex: 1;
                min-width: 0;
                display: grid;
                gap: 1px;
            }

            .row-button .encryption-state {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .row-button > svg {
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** Drawn as the column beside the chat, not a sheet (`state/details.ts`). */
    @property({ type: Boolean, reflect: true }) inline = false;

    @property({ type: String }) acc = '';

    /** The chat JID, `?join` and all; the controller cuts it down to the room. */
    @property({ type: String }) jid = '';

    /** The people in the room, rather than the room's details. */
    @property({ type: Boolean, reflect: true }) people = false;

    @state() private room!: RoomState;


    @state() private filter = '';

    @state() private legendOpen = false;

    #muc: MucRoom | undefined;

    /** The chat list's row for the room follows the bookmark (`autojoin`, the name). */
    #offStore: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const update = () => this.requestUpdate();
        const offStore = this.store.subscribe(update);
        const offRooms = omemoRooms(this.store).subscribe(update);
        this.#offStore = () => {
            offStore();
            offRooms();
        };
        this.#muc = new MucRoom(this.store, this.acc, this.jid);
        // Every moderation action can be refused, and saying so is the
        // difference between the room turning it down and a button that did
        // nothing.
        this.#muc.onActionFailed = (action, message) => this.store.ui.toast(t('{action} failed: {message}', { action, message }), 5000);
        this.room = this.#muc.state;
        this.#muc.subscribe((s) => (this.room = s));
        this.#muc.refresh();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offStore?.();
        this.#offStore = null;
        this.#muc?.dispose();
    }

    /** The chat list's row, which carries the bookmark's `autojoin`. */
    #row() {
        return this.store.state.chats.find((c) => c.jid === this.jid);
    }

    /** The controller, for tests. */
    get muc(): MucRoom | undefined {
        return this.#muc;
    }

    override render() {
        const muc = this.#muc!;
        const r = this.room;
        if (this.people) return this.#peoplePage(muc, r);
        return html`<aim-sheet heading=${t('Room details')} ?inline=${this.inline}>
            <button slot="header" class="head-button room-menu" title=${t('Room actions')} @click=${this.#roomMenu}>
                ${icon('moreHoriz')}<span class="sr-only">${t('Room actions')}</span>
            </button>
            ${this.#roomCard(muc, r)} ${this.#youCard(muc, r)}
            <section class="card encryption">${this.#encryptionRow()}</section>
        </aim-sheet>`;
    }

    /** Who is in the room: the field to find someone, the groups by role, the legend. */
    #peoplePage(muc: MucRoom, r: RoomState) {
        const filter = this.filter.trim();
        const shown = r.occupants.filter((o) => occupantMatches(o, filter));
        return html`<aim-sheet heading=${t('People')} ?inline=${this.inline}>
            <div class="filter">
                ${icon('search', 18)}
                <label class="sr-only" for="occupant-filter">${t('Find someone in this room')}</label>
                <input
                    id="occupant-filter"
                    type="search"
                    placeholder=${t('Find someone in this room')}
                    .value=${this.filter}
                    @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
                    @keydown=${this.#filterKey}
                />
                <span class="count">${filter ? t('{n} of {total}', { n: shown.length, total: r.occupants.length }) : r.occupants.length}</span>
            </div>
            ${this.#groups(muc, shown)}
            ${shown.length ? nothing : html`<p class="caption empty">${this.#emptyText(r)}</p>`}
            ${this.#legend()}
        </aim-sheet>`;
    }

    #title(muc: MucRoom): string {
        const chat = this.store.state.chats.find((c) => c.jid === this.jid);
        return chat?.name || muc.room;
    }

    #roomCard(muc: MucRoom, r: RoomState) {
        const title = this.#title(muc);
        const n = r.occupants.length;
        return html`<section class="card room-card">
            <div class="room">
                <aim-avatar .acc=${this.acc} .jid=${this.jid} .name=${title} room></aim-avatar>
                <div class="two">
                    <span class="l1 room-name">${title}</span>
                    <div class="jidline">
                        <span>${muc.room}</span>
                        <button class="head-button copy" title=${t('Copy room address')} @click=${() => this.store.ui.copy(muc.room, t('Address copied'))}>
                            ${icon('contentCopy', 15)}
                        </button>
                    </div>
                    <div class="chips">
                        <span class="chip chip--count">${tn('{n} person', '{n} people', n)}</span>
                        ${r.joined ? nothing : html`<span class="chip chip--warn not-joined">${t('Not joined')}</span>`}
                    </div>
                </div>
            </div>
            <div class="rule"></div>
            ${r.subject
                ? html`<p class="subject">${r.subject}</p>`
                : html`<p class="caption no-subject">
                      ${r.joined ? t('No subject set.') : t('Nothing is known about this room until you are in it.')}
                  </p>`}
            ${this.#autojoinRow()}
        </section>
        <aim-media-rows class="media-card" .store=${this.store} .acc=${this.acc} .jid=${this.jid} .name=${title}></aim-media-rows>`;
    }

    /**
     * The bookmark's autojoin flag (XEP-0402, bookmarks.tcl): on, the room
     * is bookmarked and joined whenever the account connects -- `bookmarks
     * item -autojoin 1`, the chat list's "Join" tick; off, `bookmarks
     * leave`, which leaves the room and keeps the bookmark with the flag
     * down. The flag is the row's `autojoin`, so the switch follows the
     * `<Item>` tacky sends back.
     */
    #autojoinRow() {
        const row = this.#row();
        const on = row?.autojoin ?? false;
        const actions = chatActions(this.store);
        return html`<label class="autojoin">
            <input
                type="checkbox"
                class="autojoin-switch"
                .checked=${on}
                @change=${(e: Event) =>
                    (e.target as HTMLInputElement).checked ? actions.joinRoom(this.acc, this.jid) : actions.leaveRoom(this.acc, this.jid)}
            />
            <span class="two">
                <span class="l1">${t('Join automatically')}</span>
                <p class="caption">
                    ${on
                        ? t('Bookmarked: joined whenever this account connects. Off leaves the room and keeps the bookmark.')
                        : t('Not joined on connect. On bookmarks the room and joins it now.')}
                </p>
            </span>
        </label>`;
    }

    /** Where you stand in there, which decides half of what the room menu offers. */
    #youCard(muc: MucRoom, r: RoomState) {
        if (!r.myNick) return nothing;
        const me = muc.me;
        const affiliation = affiliationLabel(me?.affiliation);
        return html`<section class="card you-card">
            <h3>${t('You in this room')}</h3>
            <div class="me">
                <aim-avatar .acc=${this.acc} .jid=${muc.occupantJid(r.myNick)} .nick=${r.myNick} .name=${r.myNick}></aim-avatar>
                <strong class="my-nick">${r.myNick}</strong>
                <span class="chip my-role">${roleLabel(me?.role)}</span>
                ${affiliation ? html`<span class="chip chip--owner my-affiliation">${affiliation}</span>` : nothing}
            </div>
            ${me?.role === 'visitor'
                ? html`<p class="caption">${t('Visitors cannot speak here. Ask for voice from the room menu.')}</p>`
                : nothing}
        </section>`;
    }

    #groups(muc: MucRoom, shown: Occupant[]) {
        const counts = muc.groupCounts();
        const out = [];
        let last: OccupantGroup | '' = '';
        for (const o of shown) {
            const g = groupOf(o.role);
            if (g !== last) {
                out.push(html`<div class="group">${GROUP_LABEL[g]} · ${counts[g]}</div>`);
                last = g;
            }
            out.push(this.#occupant(muc, o));
        }
        return out;
    }

    #occupant(muc: MucRoom, o: Occupant) {
        const can = canModerate(o.caps);
        const self = !!this.room.myNick && o.nick === this.room.myNick;
        const affiliation = affiliationLabel(o.affiliation);
        // Who they really are where the room says so, else what they said
        // about themselves, quoted because it is theirs and not ours.
        const second = o.jid || (o.status ? `“${o.status}”` : '');
        const tone = showTone(o.show);
        // Anyone but oneself can be written to privately, so everyone else
        // has a menu; what moderation it offers is still the caps'.
        const menu = can || !self;
        return html`<div
            class="occupant ${menu ? 'can' : ''}"
            data-nick=${o.nick}
            @click=${(e: MouseEvent) => menu && this.#occupantMenu(o, { x: e.clientX, y: e.clientY }, self)}
        >
            <span class="pic">
                <aim-avatar .acc=${this.acc} .jid=${muc.occupantJid(o.nick)} .nick=${o.nick} .name=${o.nick}></aim-avatar>
                ${showStatusDots(this.store)
                    ? html`<span
                          class="dot ${o.show === 'xa' ? 'dot--hollow' : ''}"
                          style="--tone:${tone}"
                          role="img"
                          aria-label=${showLabel(o.show)}
                          title=${showLabel(o.show)}
                      ></span>`
                    : nothing}
            </span>
            <span class="two">
                <span class="nickline">
                    <strong>${o.nick}</strong>
                    ${affiliation
                        ? html`<span class="chip ${o.affiliation === 'owner' ? 'chip--owner' : ''}">${affiliation}</span>`
                        : nothing}
                    ${self ? html`<span class="chip chip--self">${t('You')}</span>` : nothing}
                </span>
                ${second ? html`<span class="l2">${second}</span>` : nothing}
            </span>
            ${menu
                ? html`<button
                      class="head-button occupant-menu"
                      title=${t('Actions for this person')}
                      @click=${(e: MouseEvent) => {
                          e.stopPropagation();
                          this.#occupantMenu(o, below(e.currentTarget as Element), self);
                      }}
                  >
                      ${icon('moreHoriz', 18)}
                  </button>`
                : nothing}
        </div>`;
    }

    /**
     * The room's one OMEMO row: the padlock and what it says, opening the
     * Encryption information window on the room.
     */
    #encryptionRow() {
        const st = omemoRooms(this.store).get(this.acc, this.jid);
        const word = !st.known
            ? t('Checking…')
            : st.enabled
              ? t('Encrypted with OMEMO')
              : st.eligible
                ? t('Not encrypted')
                : t('Not encrypted: this room cannot use OMEMO');
        const off = st.known && !st.enabled;
        return html`<button
            type="button"
            class="row-button encryption-info ${off ? 'off' : ''}"
            @click=${() => openRoomEncryptionInfo(this.store, this.acc, this.jid)}
        >
            <span class="lock">${icon(off ? 'lockOpen' : 'lock', 20)}</span>
            <span class="text">
                <strong>${t('Encryption information')}</strong>
                <span class="encryption-state">${word}</span>
            </span>
            ${icon('chevronRight', 18)}
        </button>`;
    }

    /** An empty list has three different reasons, and says which. */
    #emptyText(r: RoomState): string {
        if (!r.joined) return t('You are not in this room, so nobody is listed. Join it from the chat list to see who is here.');
        if (!r.occupants.length) return t('Nobody is here yet.');
        return t('Nobody in this room matches that.');
    }

    /** Read once and then never again, so it is folded away. */
    #legend() {
        const rows = (pairs: Array<[string, string]>) =>
            html`<dl>${pairs.map(([k, m]) => html`<dt>${k}</dt><dd>${m}</dd>`)}</dl>`;
        return html`<section class="card legend">
            <button class="legend-toggle" aria-expanded=${this.legendOpen ? 'true' : 'false'} @click=${() => (this.legendOpen = !this.legendOpen)}>
                <span>${t('What do these mean?')}</span>
                ${icon(this.legendOpen ? 'keyboardArrowUp' : 'keyboardArrowDown')}
            </button>
            ${this.legendOpen
                ? html`<div class="legend-body">
                      <h4>${t('Roles, granted for this visit')}</h4>
                      ${rows([
                          [t('Moderator'), t('Can kick, mute and manage the room')],
                          [t('Participant'), t('Can speak')],
                          [t('Visitor'), t('Can read, but not speak in a moderated room')],
                      ])}
                      <h4>${t('Affiliations, kept between visits')}</h4>
                      ${rows([
                          [t('Owner'), t('Full control, down to destroying the room')],
                          [t('Admin'), t('Can ban people and grant membership')],
                          [t('Member'), t('Recognised by the room, and let into a members-only one')],
                      ])}
                      <h4>${t('The dot on a picture')}</h4>
                      ${rows([
                          [t('Filled green'), t('Available')],
                          [t('Filled amber'), t('Away')],
                          [t('Hollow amber'), t('Away for a while')],
                          [t('Filled red'), t('Does not want to be disturbed')],
                      ])}
                  </div>`
                : nothing}
        </section>`;
    }

    /** Esc clears the filter before it closes anything. */
    #filterKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        if (!this.filter) return;
        e.stopPropagation();
        e.preventDefault();
        this.filter = '';
    };

    /*
     * Room verbs. Whether the room accepts one is between it and you: only the
     * two the Tk GUI gates -- asking for a voice you already have, and
     * destroying a room you do not own -- are hidden rather than refused.
     */
    #roomMenu = (e: MouseEvent) => {
        const muc = this.#muc!;
        const me = muc.me;
        const title = this.#title(muc);
        this.store.ui.menu({
            ...below(e.currentTarget as Element),
            items: [
                {
                    label: t('Invite someone…'),
                    icon: 'personAdd',
                    run: () =>
                        void this.#ask({ title: t('Invite to {title}', { title }), text: t('Their address:'), label: t('Address') }).then(
                            (v) => v && muc.invite(bareJid(v)),
                        ),
                },
                {
                    label: t('Change subject…'),
                    icon: 'edit',
                    run: () =>
                        void this.#ask({
                            title: t('Room subject'),
                            text: t('What this room is about. Most rooms only let their moderators set it.'),
                            label: t('Subject'),
                            value: this.room.subject,
                            empty: true,
                        }).then((v) => v !== null && muc.setSubject(v)),
                },
                {
                    label: t('Change my nickname…'),
                    icon: 'edit',
                    run: () =>
                        void this.#ask({
                            title: t('Your nickname'),
                            text: t('How this room sees you. Kept in the bookmark, so the next join uses it too.'),
                            label: t('Nickname'),
                            value: this.room.myNick,
                        }).then((v) => v && muc.changeNick(v)),
                },
                me?.role === 'visitor' && { label: t('Request voice'), icon: 'mic', run: () => muc.requestVoice() },
                // The bookmark's verbs, as on the chat list's row (contacts.ts):
                // leaving keeps the bookmark, removing forgets the room too.
                this.room.joined
                    ? { label: t('Leave room'), icon: 'logout', separator: true, run: () => chatActions(this.store).leaveRoom(this.acc, this.jid) }
                    : { label: t('Join room'), icon: 'login', separator: true, run: () => chatActions(this.store).joinRoom(this.acc, this.jid) },
                {
                    label: t('Remove bookmark…'),
                    icon: 'trash',
                    danger: true,
                    run: () =>
                        void this.store.ui
                            .confirm({
                                title: t('Remove bookmark'),
                                text: t('Leave {room} and drop it from your bookmarks?', { room: muc.room }),
                                confirm: t('Remove'),
                                danger: true,
                            })
                            .then((ok) => ok && chatActions(this.store).removeBookmark(this.acc, this.jid)),
                },
                me?.affiliation === 'owner' && {
                    label: t('Destroy room…'),
                    icon: 'deleteForever',
                    danger: true,
                    separator: true,
                    run: () =>
                        void this.store.ui
                            .confirm({
                                title: t('Destroy room'),
                                text: t('Destroy {room} for everyone, permanently?', { room: muc.room }),
                                confirm: t('Destroy'),
                                danger: true,
                            })
                            .then((ok) => ok && muc.destroyRoom()),
                },
            ],
        });
    };

    /**
     * What may be done to one occupant: a private message to anyone but
     * oneself, then the moderation straight off the caps tacky stamped the
     * row with.
     */
    #occupantMenu(o: Occupant, at: { x: number; y: number }, self: boolean) {
        const muc = this.#muc!;
        const can = (k: keyof Occupant['caps']) => o.caps?.[k] === true;
        const real = o.jid ?? '';
        const items: Array<MenuItem | false> = [
            !self && {
                label: t('Private message'),
                icon: 'chatBubble',
                run: () => {
                    // Off to the chat, as a search hit is: the page goes.
                    this.store.ui.closeKind('muc-people');
                    void openPm(this.store, this.acc, muc.room, o.nick);
                },
            },
            can('kick') && {
                separator: !self,
                label: t('Kick…'),
                icon: 'personRemove',
                run: () =>
                    void this.#ask({
                        title: t('Kick {nick}', { nick: o.nick }),
                        text: t('Reason (optional). A kick only lasts until they walk back in.'),
                        label: t('Reason'),
                        confirm: t('Kick'),
                        empty: true,
                    }).then((v) => v !== null && muc.kick(o.nick, v)),
            },
            can('ban') && {
                label: t('Ban…'),
                icon: 'block',
                danger: true,
                run: () =>
                    void this.#ask({
                        title: t('Ban {nick}', { nick: o.nick }),
                        text: t('Reason (optional). A ban keeps them out until it is lifted.'),
                        label: t('Reason'),
                        confirm: t('Ban'),
                        empty: true,
                        danger: true,
                    }).then((v) => v !== null && muc.setAffiliation(real, 'outcast', v)),
            },
            can('make_moderator') && { label: t('Make moderator'), icon: 'shield', run: () => muc.setRole(o.nick, 'moderator') },
            can('grant_voice') && { label: t('Grant voice'), icon: 'mic', run: () => muc.setRole(o.nick, 'participant') },
            can('revoke_voice') && { label: t('Revoke voice'), icon: 'micOff', run: () => muc.setRole(o.nick, 'visitor') },
            can('grant_membership') && { label: t('Grant membership'), icon: 'personAdd', run: () => muc.setAffiliation(real, 'member') },
            can('revoke_membership') && { label: t('Revoke membership'), icon: 'personRemove', run: () => muc.setAffiliation(real, 'none') },
            !!real && {
                label: t('Copy address'),
                icon: 'contentCopy',
                separator: true,
                run: () => void this.store.ui.copy(real, t('Address copied')),
            },
        ];
        this.store.ui.menu({ ...at, title: o.nick, ...(real ? { subtitle: real } : {}), items });
    }

    /**
     * One line of text, trimmed. `null` is cancelled. A blank answer means
     * "none given" where `empty` allows it -- a reason, a cleared subject --
     * and "cancelled" everywhere else, as the Tk dialogs have it.
     */
    async #ask(opts: {
        title: string;
        text: string;
        label: string;
        value?: string;
        confirm?: string;
        empty?: boolean;
        danger?: boolean;
    }): Promise<string | null> {
        const answer = await this.store.ui.prompt({
            title: opts.title,
            text: opts.text,
            label: opts.label,
            value: opts.value ?? '',
            confirm: opts.confirm ?? t('OK'),
            danger: opts.danger,
        });
        if (answer === null) return null;
        const v = answer.trim();
        return v || opts.empty ? v : null;
    }
}

registerSheet('muc-details', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-muc-details .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-muc-details>`;
});

/** The room's people as a sheet: the People button where there is no room beside the chat (a phone). */
registerSheet('muc-people', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-muc-details people .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-muc-details>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-muc-details': AimMucDetails;
    }
}
