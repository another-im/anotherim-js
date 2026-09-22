import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Occupant } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import {
    MucRoom,
    canModerate,
    groupOf,
    occupantMatches,
    type OccupantGroup,
    type RoomState,
} from '../state/muc-room.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { below } from './menus.js';
import { bareJid } from './jid.js';
import './avatar.js';
import './sheet.js';

/*
 * The words for tacky's vocabulary, kept with the page as the Qt one keeps
 * them: the model speaks XMPP's terms, and this is where they are read aloud.
 */
const GROUP_LABEL: Record<OccupantGroup, string> = {
    moderator: 'Moderators',
    participant: 'Participants',
    visitor: 'Visitors',
    other: 'Others',
};

export function roleLabel(role = ''): string {
    switch (role) {
        case 'moderator':
            return 'Moderator';
        case 'participant':
            return 'Participant';
        case 'visitor':
            return 'Visitor';
        default:
            return 'No role';
    }
}

export function affiliationLabel(affiliation = ''): string {
    switch (affiliation) {
        case 'owner':
            return 'Owner';
        case 'admin':
            return 'Admin';
        case 'member':
            return 'Member';
        case 'outcast':
            return 'Banned';
        default:
            return '';
    }
}

export function showLabel(show = ''): string {
    switch (show) {
        case 'away':
            return 'Away';
        case 'xa':
            return 'Away for a while';
        case 'dnd':
            return 'Do not disturb';
        default:
            return 'Available';
    }
}

/**
 * Everything one room is: `MucDetailsPage.qml`. Who is in it, grouped by
 * role, what it is about, where you stand, and what this account may do
 * about any of it -- each occupant's verbs gated by the caps tacky stamped
 * on their row, the room's by your own role and affiliation.
 *
 * The filter takes over the top of the page, and the cards about the room
 * stand down while it is up: what is being looked for is a person.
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
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The chat JID, `?join` and all; the controller cuts it down to the room. */
    @property({ type: String }) jid = '';

    @state() private room!: RoomState;

    @state() private filterMode = false;

    @state() private filter = '';

    @state() private legendOpen = false;

    #muc: MucRoom | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#muc = new MucRoom(this.store, this.acc, this.jid);
        // Every moderation action can be refused, and saying so is the
        // difference between the room turning it down and a button that did
        // nothing.
        this.#muc.onActionFailed = (action, message) => this.store.ui.toast(`${action} failed: ${message}`, 5000);
        this.room = this.#muc.state;
        this.#muc.subscribe((s) => (this.room = s));
        this.#muc.refresh();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#muc?.dispose();
    }

    /** The controller, for tests. */
    get muc(): MucRoom | undefined {
        return this.#muc;
    }

    override render() {
        const muc = this.#muc!;
        const r = this.room;
        const filter = this.filterMode ? this.filter.trim() : '';
        const shown = r.occupants.filter((o) => occupantMatches(o, filter));
        return html`<aim-sheet heading="Room details">
            <button slot="header" class="head-button find" title="Find someone" @click=${this.#openFilter}>
                ${icon('search')}<span class="sr-only">Find someone</span>
            </button>
            <button slot="header" class="head-button room-menu" title="Room actions" @click=${this.#roomMenu}>
                ${icon('moreHoriz')}<span class="sr-only">Room actions</span>
            </button>

            ${this.filterMode
                ? html`<div class="filter">
                      <button class="head-button" title="Clear filter" @click=${this.#closeFilter}>${icon('close')}</button>
                      <label class="sr-only" for="occupant-filter">Find someone in this room</label>
                      <input
                          id="occupant-filter"
                          type="search"
                          placeholder="Find someone in this room"
                          .value=${this.filter}
                          @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
                          @keydown=${this.#filterKey}
                      />
                      <span class="count">${shown.length} of ${r.occupants.length}</span>
                  </div>`
                : html`${this.#roomCard(muc, r)} ${this.#youCard(muc, r)}`}
            ${r.occupants.length
                ? html`<div class="section">${filter ? `People matching “${filter}”` : 'People'}</div>`
                : nothing}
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
                        <button class="head-button copy" title="Copy room address" @click=${() => this.store.ui.copy(muc.room, 'Address copied')}>
                            ${icon('contentCopy', 15)}
                        </button>
                    </div>
                    <div class="chips">
                        <span class="chip chip--count">${n === 1 ? '1 person' : `${n} people`}</span>
                        ${r.joined ? nothing : html`<span class="chip chip--warn not-joined">Not joined</span>`}
                    </div>
                </div>
            </div>
            <div class="rule"></div>
            ${r.subject
                ? html`<p class="subject">${r.subject}</p>`
                : html`<p class="caption no-subject">
                      ${r.joined ? 'No subject set.' : 'Nothing is known about this room until you are in it.'}
                  </p>`}
        </section>`;
    }

    /** Where you stand in there, which decides half of what the room menu offers. */
    #youCard(muc: MucRoom, r: RoomState) {
        if (!r.myNick) return nothing;
        const me = muc.me;
        const affiliation = affiliationLabel(me?.affiliation);
        return html`<section class="card you-card">
            <h3>You in this room</h3>
            <div class="me">
                <aim-avatar .acc=${this.acc} .jid=${muc.occupantJid(r.myNick)} .name=${r.myNick}></aim-avatar>
                <strong class="my-nick">${r.myNick}</strong>
                <span class="chip my-role">${roleLabel(me?.role)}</span>
                ${affiliation ? html`<span class="chip chip--owner my-affiliation">${affiliation}</span>` : nothing}
            </div>
            ${me?.role === 'visitor'
                ? html`<p class="caption">Visitors cannot speak here. Ask for voice from the room menu.</p>`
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
        const tone =
            o.show === 'away' || o.show === 'xa'
                ? 'var(--warning)'
                : o.show === 'dnd'
                  ? 'var(--negative)'
                  : 'var(--positive)';
        return html`<div
            class="occupant ${can ? 'can' : ''}"
            data-nick=${o.nick}
            @click=${(e: MouseEvent) => can && this.#occupantMenu(o, { x: e.clientX, y: e.clientY })}
        >
            <span class="pic">
                <aim-avatar .acc=${this.acc} .jid=${muc.occupantJid(o.nick)} .name=${o.nick}></aim-avatar>
                <span
                    class="dot ${o.show === 'xa' ? 'dot--hollow' : ''}"
                    style="--tone:${tone}"
                    role="img"
                    aria-label=${showLabel(o.show)}
                    title=${showLabel(o.show)}
                ></span>
            </span>
            <span class="two">
                <span class="nickline">
                    <strong>${o.nick}</strong>
                    ${affiliation
                        ? html`<span class="chip ${o.affiliation === 'owner' ? 'chip--owner' : ''}">${affiliation}</span>`
                        : nothing}
                    ${self ? html`<span class="chip chip--self">You</span>` : nothing}
                </span>
                ${second ? html`<span class="l2">${second}</span>` : nothing}
            </span>
            ${can
                ? html`<button
                      class="head-button occupant-menu"
                      title="Actions for this person"
                      @click=${(e: MouseEvent) => {
                          e.stopPropagation();
                          this.#occupantMenu(o, below(e.currentTarget as Element));
                      }}
                  >
                      ${icon('moreHoriz', 18)}
                  </button>`
                : nothing}
        </div>`;
    }

    /** An empty list has three different reasons, and says which. */
    #emptyText(r: RoomState): string {
        if (!r.joined) return 'You are not in this room, so nobody is listed. Join it from the chat list to see who is here.';
        if (!r.occupants.length) return 'Nobody is here yet.';
        return 'Nobody in this room matches that.';
    }

    /** Read once and then never again, so it is folded away. */
    #legend() {
        const rows = (pairs: Array<[string, string]>) =>
            html`<dl>${pairs.map(([t, m]) => html`<dt>${t}</dt><dd>${m}</dd>`)}</dl>`;
        return html`<section class="card legend">
            <button class="legend-toggle" aria-expanded=${this.legendOpen ? 'true' : 'false'} @click=${() => (this.legendOpen = !this.legendOpen)}>
                <span>What do these mean?</span>
                ${icon(this.legendOpen ? 'keyboardArrowUp' : 'keyboardArrowDown')}
            </button>
            ${this.legendOpen
                ? html`<div class="legend-body">
                      <h4>Roles, granted for this visit</h4>
                      ${rows([
                          ['Moderator', 'Can kick, mute and manage the room'],
                          ['Participant', 'Can speak'],
                          ['Visitor', 'Can read, but not speak in a moderated room'],
                      ])}
                      <h4>Affiliations, kept between visits</h4>
                      ${rows([
                          ['Owner', 'Full control, down to destroying the room'],
                          ['Admin', 'Can ban people and grant membership'],
                          ['Member', 'Recognised by the room, and let into a members-only one'],
                      ])}
                      <h4>The dot on a picture</h4>
                      ${rows([
                          ['Filled green', 'Available'],
                          ['Filled amber', 'Away'],
                          ['Hollow amber', 'Away for a while'],
                          ['Filled red', 'Does not want to be disturbed'],
                      ])}
                  </div>`
                : nothing}
        </section>`;
    }

    #openFilter = () => {
        this.filterMode = true;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('#occupant-filter')?.focus());
    };

    #closeFilter = () => {
        this.filterMode = false;
        this.filter = '';
    };

    /** Esc clears the filter before it closes anything. */
    #filterKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        e.preventDefault();
        this.#closeFilter();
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
                    label: 'Invite someone…',
                    icon: 'personAdd',
                    run: () =>
                        void this.#ask({ title: `Invite to ${title}`, text: 'Their address:', label: 'Address' }).then(
                            (t) => t && muc.invite(bareJid(t)),
                        ),
                },
                {
                    label: 'Change subject…',
                    icon: 'edit',
                    run: () =>
                        void this.#ask({
                            title: 'Room subject',
                            text: 'What this room is about. Most rooms only let their moderators set it.',
                            label: 'Subject',
                            value: this.room.subject,
                            empty: true,
                        }).then((t) => t !== null && muc.setSubject(t)),
                },
                {
                    label: 'Change my nickname…',
                    run: () =>
                        void this.#ask({
                            title: 'Your nickname',
                            text: 'How this room sees you. Kept in the bookmark, so the next join uses it too.',
                            label: 'Nickname',
                            value: this.room.myNick,
                        }).then((t) => t && muc.changeNick(t)),
                },
                me?.role === 'visitor' && { label: 'Request voice', run: () => muc.requestVoice() },
                me?.affiliation === 'owner' && {
                    label: 'Destroy room…',
                    danger: true,
                    separator: true,
                    run: () =>
                        void this.store.ui
                            .confirm({
                                title: 'Destroy room',
                                text: `Destroy ${muc.room} for everyone, permanently?`,
                                confirm: 'Destroy',
                                danger: true,
                            })
                            .then((ok) => ok && muc.destroyRoom()),
                },
            ],
        });
    };

    /** What may be done to one occupant, straight off the caps tacky stamped the row with. */
    #occupantMenu(o: Occupant, at: { x: number; y: number }) {
        const muc = this.#muc!;
        const can = (k: keyof Occupant['caps']) => o.caps?.[k] === true;
        const real = o.jid ?? '';
        const items: Array<MenuItem | false> = [
            can('kick') && {
                label: 'Kick…',
                run: () =>
                    void this.#ask({
                        title: `Kick ${o.nick}`,
                        text: 'Reason (optional). A kick only lasts until they walk back in.',
                        label: 'Reason',
                        confirm: 'Kick',
                        empty: true,
                    }).then((t) => t !== null && muc.kick(o.nick, t)),
            },
            can('ban') && {
                label: 'Ban…',
                danger: true,
                run: () =>
                    void this.#ask({
                        title: `Ban ${o.nick}`,
                        text: 'Reason (optional). A ban keeps them out until it is lifted.',
                        label: 'Reason',
                        confirm: 'Ban',
                        empty: true,
                    }).then((t) => t !== null && muc.setAffiliation(real, 'outcast', t)),
            },
            can('make_moderator') && { label: 'Make moderator', run: () => muc.setRole(o.nick, 'moderator') },
            can('grant_voice') && { label: 'Grant voice', run: () => muc.setRole(o.nick, 'participant') },
            can('revoke_voice') && { label: 'Revoke voice', run: () => muc.setRole(o.nick, 'visitor') },
            can('grant_membership') && { label: 'Grant membership', run: () => muc.setAffiliation(real, 'member') },
            can('revoke_membership') && { label: 'Revoke membership', run: () => muc.setAffiliation(real, 'none') },
            !!real && {
                label: 'Copy address',
                icon: 'contentCopy',
                separator: true,
                run: () => void this.store.ui.copy(real, 'Address copied'),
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
    }): Promise<string | null> {
        const answer = await this.store.ui.prompt({
            title: opts.title,
            text: opts.text,
            label: opts.label,
            value: opts.value ?? '',
            confirm: opts.confirm ?? 'OK',
        });
        if (answer === null) return null;
        const t = answer.trim();
        return t || opts.empty ? t : null;
    }
}

registerSheet('muc-details', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-muc-details .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-muc-details>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-muc-details': AimMucDetails;
    }
}
