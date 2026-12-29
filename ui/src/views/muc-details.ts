import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tc, tn } from '../i18n/index.js';
import { buildProtocols, shutWords } from '../state/build-protocols.js';
import { isMutedByUser } from '../state/mute.js';
import { muteEntry } from './quiet-actions.js';
import { roomOf, type Occupant } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { chatActions, roomGate } from '../state/chat-actions.js';
import { joinRow } from '../state/telegram-open.js';
import { nickCharsWarning } from '../state/nick-chars.js';
import { destroyedRooms } from '../state/destroyed-rooms.js';
import { roomRefusals } from '../state/room-refusals.js';
import { roomRemovals } from '../state/room-removals.js';
import { captchas } from '../state/captcha.js';
import { roomModeLine } from './room-mode.js';
import { omemoRooms, roomOmemoImpossible } from '../state/omemo-room.js';
import { omemoChats } from '../state/omemo-chat.js';
import { accountsState } from '../state/accounts.js';
import { matrixChats } from '../state/matrix.js';
import { personNameOf } from '../state/person-name.js';
import { mailChats, mailRefusal } from '../state/chatmail.js';
import { gatewayLine, matrixRoomLine } from '../state/gateway-chat.js';
import {
    MucRoom,
    canModerate,
    groupOf,
    isOwnOccupant,
    memberSections,
    occupantIgnored,
    occupantMatches,
    type MemberSection,
    type OccupantGroup,
    type RoomState,
} from '../state/muc-room.js';
import { blocking } from '../state/blocking.js';
import { hereCount } from '../state/room-headcount.js';
import { mentionAsks } from '../state/mentions.js';
import { registerDialog } from './sheets/registry.js';
import { MUC_DETAILS_META, MUC_PEOPLE_META, details } from '../state/details.js';
import { occupantDotSource, occupantShow, onStatusDots, presenceDot } from '../state/presence-dot.js';
import { presenceDotStyles } from './chat-row-styles.js';
import { networkBadges } from '../state/network-badge.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { occupantAt, occupantRow, occupantStyles, searchField, searchFieldStyles } from './list-row.js';
import { below } from './menus.js';
import { wallpaperEntry } from './wallpaper-sheet.js';
import { bareJid } from './jid.js';
import { autoDownloadItem } from './trust-sender.js';
import { openPm } from '../state/muc-pm.js';
import { memberLine } from './member-line.js';
import { nickStyle, tintOfNick, unwatchTints, watchTints } from './tint.js';
import type { IconName } from './icon.js';
import './avatar.js';
import './media-browser.js';
import './room-gate.js';
import './sheet.js';
import './sheets/room-settings.js';
import { openRoomEncryptionInfo } from './encryption-info.js';
import { modernOnlyRow } from './modern-only.js';
import { roomPicture } from '../state/room-picture.js';
import { cleanText } from './rows/link-card.js';
import { sec, ui } from './primitives.js';
import { TileWords, tileWordStyles } from './profile-head.js';
import { followEntries } from './room-follow-actions.js';
import { readEyes } from '../state/read-eyes.js';
import { hatPills, hatStyles } from './hats.js';
import { roomHats } from '../state/room-hats.js';
import './sheets/room-hats.js';
import { muxRoomCard } from './mux.js';
import { memberName } from '../state/member-name.js';
import { voiceRequests } from '../state/voice-requests.js';
import { askToSpeakButton } from './voice-request.js';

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

/** The members pane's section headings: the roles', those not here, then the ignored. */
const SECTION_LABEL: Record<MemberSection, string> = { ...GROUP_LABEL, offline: t('Offline members'), ignored: t('Ignored') };

/** The people the members pane draws before its end scrolls into sight, and how many more each time it does. */
export const MEMBERS_FIRST = 120;

/** Up to this many absent, the Offline section starts open (Fluux's OFFLINE_MEMBERS_EXPANDED_LIMIT). */
export const OFFLINE_OPEN_UP_TO = 10;

/** The most hats a person's menu lists one by one before its Hats… (the sheet lists them all). */
export const HATS_IN_MENU = 10;

/** The glyph before a section's heading. */

/**
 * The mark after a nick, as Fluux draws it: the owner's crown, an admin's or
 * a moderator's shield, a participant's person, a visitor's eye; named by
 * the word it stands for. Nothing for an occupant with no role.
 */
export function rankMark(o: Pick<Occupant, 'role' | 'affiliation'>): { icon: IconName; label: string; tone: string } | null {
    if (o.affiliation === 'owner') return { icon: 'crown', label: affiliationLabel('owner'), tone: 'owner' };
    if (o.affiliation === 'admin') return { icon: 'shield', label: affiliationLabel('admin'), tone: 'moderator' };
    switch (groupOf(o.role)) {
        case 'moderator':
            return { icon: 'shield', label: roleLabel('moderator'), tone: 'moderator' };
        case 'participant':
            return { icon: 'person', label: roleLabel('participant'), tone: '' };
        case 'visitor':
            return { icon: 'eye', label: roleLabel('visitor'), tone: '' };
        default:
            return null;
    }
}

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

/**
 * What someone absent is to the room, in a word or two as Fluux labels its
 * offline members: their affiliation (Owner, Admin, Member), "Subscriber"
 * for one who follows the room without being in it (MUC/Sub), both
 * dot-separated for a subscribed member; else "Wrote here" for one known
 * only from the room's messages. '' when there is nothing to say.
 */
export function absentWhat(o: Pick<Occupant, 'affiliation' | 'subscribed' | 'sender'>): string {
    const words: string[] = [];
    const affiliation = o.affiliation === 'outcast' ? '' : affiliationLabel(o.affiliation);
    if (affiliation) words.push(affiliation);
    if (o.subscribed) words.push(t('Subscriber'));
    if (!words.length && o.sender) words.push(t('Wrote here'));
    return words.join(' · ');
}

/**
 * The mark after an absent person's name, apart from the roles' marks of
 * those here: the owner's crown and an admin's shield as theirs, a member's
 * card, a subscriber's bell, a speech bubble for one known only from their
 * messages; named by `absentWhat`. Null when there is nothing to say.
 */
export function absentMark(o: Pick<Occupant, 'affiliation' | 'subscribed' | 'sender'>): { icon: IconName; label: string; tone: string } | null {
    const label = absentWhat(o);
    if (!label) return null;
    if (o.affiliation === 'owner') return { icon: 'crown', label, tone: 'owner' };
    if (o.affiliation === 'admin') return { icon: 'shield', label, tone: 'moderator' };
    if (o.affiliation === 'member') return { icon: 'contactCard', label, tone: '' };
    if (o.subscribed) return { icon: 'notifications', label, tone: '' };
    return { icon: 'chatBubble', label, tone: '' };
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

/** The most of a room's description that is drawn: it is a stranger's text of any length. */
const DESCRIPTION_MAX = 4000;
/** A description longer than this, or of more lines, is folded (`.description--folded` shows the first four lines). */
const DESCRIPTION_FOLD = 300;
const DESCRIPTION_LINES = 4;

/**
 * A room's description as its details show it: its lines kept, controls
 * and bidi overrides out of them (`cleanText`), no more than one empty
 * line in a row, cut at DESCRIPTION_MAX; '' where it says no more than one
 * of `known` (the subject, the name) does.
 */
export function roomDescriptionText(raw: string, known: readonly string[]): string {
    const lines = raw.slice(0, DESCRIPTION_MAX * 2).split(/\r\n?|\n/);
    const text = lines.map((l) => cleanText(l, DESCRIPTION_MAX)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    const flat = (s: string) => cleanText(s, DESCRIPTION_MAX).toLowerCase();
    if (!text || known.some((k) => flat(k) === flat(text))) return '';
    const chars = [...text];
    return chars.length > DESCRIPTION_MAX ? `${chars.slice(0, DESCRIPTION_MAX - 1).join('').trimEnd()}…` : text;
}

/**
 * One room, in two pages: `MucDetailsPage.qml` split as Telegram splits it,
 * the members behind the header's People button.
 *
 * The details (the header's name, or More): what the room is about, its
 * media, where you stand, its encryption, and the room's verbs, gated by
 * your own role and affiliation.
 *
 * The people (`people`, the header's People button): the room's members as
 * Fluux lists them -- a "Members" title, a
 * slim field to find someone under it, then Moderators, Participants and
 * Visitors with their counts and the people this account blocks under
 * Ignored, dimmed; compact rows of picture and presence dot, the nick in its
 * XEP-0392 colour with "(you)" on our own and the rank's mark, their status
 * line under it (`memberLine`), the real JID the row's tooltip. A tap on a row is its menu, the verbs
 * gated by the caps tacky stamped on it. The same rows in the column beside
 * the chat and in the phone's sheet.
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
        searchFieldStyles,
        occupantStyles,
        presenceDotStyles,
        hatStyles,
        ui,
        tileWordStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
                --sheet-width: 520px;
            }

            /* Beside the chat, this element is the column the sheet fills. */
            :host([inline]) {
                display: flex;
                flex-direction: column;
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
            }

            /* The pages draw their own insets (the primitives' 16px). */
            aim-sheet {
                --pad: 0;
            }

            .tool.find-toggle.on {
                color: var(--accent);
            }

            /* The members' find field, under the title. */
            .filter {
                margin: 0 var(--row-inset) 8px;
            }

            .filter input {
                height: 32px;
                padding: 0 8px 0 30px;
                border: 0;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            /* The counter at the field's end: the text and the clear button stop before it (issue #249). */
            .filter:has(.count) input {
                padding-right: 76px;
            }

            .filter .count {
                position: absolute;
                right: 10px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                pointer-events: none;
            }

            .members {
                padding-bottom: 8px;
            }

            /* The members page's bar: Invite… in the accent, at its start. */
            .action.invite {
                display: inline-flex;
                align-items: center;
                gap: 10px;
                margin-right: auto;
                padding: 0 12px;
                color: var(--accent);
            }

            .page {
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                gap: 4px;
                padding: 16px 0 12px;
            }

            /* The room's head: its picture, name and chips, centred. */
            .room-card {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 4px;
                min-width: 0;
                padding: 0 var(--row-inset) 12px;
                text-align: center;
                --size: 88px;
            }

            .room-name {
                margin: 6px 0 0;
                max-width: 100%;
                font-size: 18px;
                font-weight: 600;
                overflow-wrap: anywhere;
            }

            .room-card .chips {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 6px;
            }

            /* The owner's picture: tap it, or the chip on its lower edge. */
            .picture {
                position: relative;
                width: 88px;
                height: 88px;
            }

            .picture .tap {
                display: block;
                width: 88px;
                height: 88px;
                border-radius: 50%;
            }

            .picture .tap:disabled {
                cursor: default;
            }

            .picture.busy aim-avatar {
                opacity: 0.5;
            }

            .picture .chip-bar {
                position: absolute;
                right: -12px;
                bottom: -4px;
                display: flex;
                gap: 2px;
                padding: 2px;
                border-radius: var(--radius-card);
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
            }

            .picture .chip-bar button {
                width: 26px;
                height: 26px;
            }

            .picture-status {
                margin: 4px 0 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .picture-status.error {
                color: var(--negative);
            }

            .jid,
            .subject,
            .description {
                overflow-wrap: anywhere;
            }

            .subject,
            .description {
                margin: 0;
                white-space: pre-wrap;
            }

            /* A long description, folded until "Show more". */
            .description--folded {
                display: -webkit-box;
                -webkit-box-orient: vertical;
                -webkit-line-clamp: 4;
                overflow: hidden;
            }

            .description-more {
                margin-top: 6px;
            }

            .no-subject {
                color: var(--text-dim);
            }

            /* You in the room: the nick, cut short, and the chips, never squeezed. */
            .me {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 4px 8px;
                min-width: 0;
            }

            .me .my-nick {
                flex: 0 1 auto;
                min-width: 0;
                max-width: 100%;
                font-weight: 400;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .voice-ask {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 6px 12px;
                margin-top: 6px;
            }

            .voice-ask .caption {
                margin: 0;
            }

            .chip--warn {
                color: var(--warning);
            }

            /* A section's heading; the Offline one opens and closes it. */
            button.group {
                width: 100%;
                justify-content: space-between;
                text-align: start;
            }

            button.group:hover {
                background: var(--menu-hover);
            }

            /* Someone this account blocks, someone who belongs and is not
               in: dimmed, the words in the dim colour (4.5:1, RV18 M5). */
            .occupant.ignored .pic,
            .occupant.absent .pic {
                opacity: 0.5;
            }

            .occupant.ignored .two,
            .occupant.absent .two,
            .occupant.ignored .nickline strong,
            .occupant.absent .nickline strong {
                color: var(--text-dim);
            }

            .rank {
                flex: none;
                display: inline-grid;
                color: var(--text-dim);
            }

            .rank--owner {
                color: var(--warning);
            }

            .rank--moderator {
                color: var(--accent);
            }

            .caption.empty {
                padding: 12px var(--row-inset);
            }

            /* A refused join's line, in the head. */
            aim-room-gate.join-failed {
                border-top: none;
                padding: 4px var(--row-inset) 8px;
                color: var(--warning, var(--text-dim));
            }

            /* The padlock of Encryption information: green on, amber off. */
            .encryption-info .ic {
                color: var(--positive);
            }

            .encryption-info.off .ic {
                color: var(--warning);
            }

            .t2.wrap {
                white-space: normal;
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

    /** Whether the find field is out: hidden until the header's search button. */
    @state() private searching = false;

    /** Whether the Offline section is open; null until the user chose (`OFFLINE_OPEN_UP_TO`). */
    @state() private offlineOpen: boolean | null = null;

    /**
     * How many people the pane draws: `MEMBERS_FIRST` at first, a
     * `MEMBERS_FIRST` more each time the end of the list scrolls into
     * sight. A big public room's 500 rows, drawn and laid out again at every
     * store change, were the join's longest work (2026-12-17's freeze).
     */
    @state() private drawn = MEMBERS_FIRST;
    #moreSeen: IntersectionObserver | null = null;


    #muc: MucRoom | undefined;

    /** The chat list's row for the room follows the bookmark (`autojoin`, the name). */
    #offStore: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const update = () => this.requestUpdate();
        const offStore = this.store.subscribe(update);
        const offRooms = omemoRooms(this.store).subscribe(update);
        // The modern-only switch: the room's mode, and whether the account is online to change it.
        const offModes = omemoChats(this.store).subscribe(update);
        const offAccounts = accountsState(this.store).subscribe(update);
        const offMatrix = matrixChats(this.store).subscribe(update);
        // Who is ignored follows the account's block list.
        const offBlocking = blocking(this.store).subscribe(update);
        // Ask to speak turns Asked, and back.
        const offVoice = voiceRequests(this.store).subscribe(update);
        // The badges or the dots switched: what the members' pictures wear.
        const offBadges = networkBadges(this.store).subscribe(update);
        // The room's eyes switched here or on another window.
        const offEyes = readEyes(this.store).subscribe(update);
        // The room's hats, for an owner's or admin's member menus.
        const offHats = roomHats(this.store).subscribe(update);
        const offDots = onStatusDots(this.store, update);
        // The owner's picture: busy while the room stores it, then its status.
        const offPicture = roomPicture(this.store, this.acc, roomOf(this.jid)).subscribe(update);
        // The room's own picture came or went: Remove follows it.
        const offAvatar = this.store.avatars.subscribe((changed) => {
            if (!changed || changed(this.acc, roomOf(this.jid))) update();
        });
        blocking(this.store).ensure(this.acc);
        watchTints(this);
        this.#offStore = () => {
            offStore();
            offRooms();
            offModes();
            offAccounts();
            offMatrix();
            offBlocking();
            offVoice();
            offBadges();
            offEyes();
            offHats();
            offDots();
            offPicture();
            offAvatar();
            unwatchTints(this);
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
        this.#moreSeen?.disconnect();
        this.#moreSeen = null;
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
        return html`<aim-sheet data-sheet="room-details" heading=${t('Room details')} ?inline=${this.inline}>
            <button slot="header" class="tool room-menu" title=${t('Room actions')} @click=${this.#roomMenu}>
                ${icon('moreHoriz', 18)}<span class="sr-only">${t('Room actions')}</span>
            </button>
            <div class="page">
                ${this.#roomCard(muc, r)} ${muxRoomCard(this.store, this.acc, this.#row())}
                <hr class="hr" />
                ${sec(t('Room'))} ${this.#autojoinRow()} ${this.#eyesRow()}
                <div class="encryption">${this.#encryptionRow()} ${this.#modernOnly()}</div>
                ${this.#settingsRow(muc)}
                <hr class="hr" />
                <aim-media-rows class="media-card" .store=${this.store} .acc=${this.acc} .jid=${this.jid} .name=${this.#title(muc)}></aim-media-rows>
            </div>
        </aim-sheet>`;
    }

    /** Who is in the room: the slim field to find someone, the sections by role, the ignored last. */
    #peoplePage(muc: MucRoom, r: RoomState) {
        const filter = this.filter.trim();
        const shown = r.occupants.filter((o) => occupantMatches(o, filter));
        // The absent are found by the name they are shown under too (the roster's, `memberName`).
        const away = r.absent.filter((o) => occupantMatches(o, filter) || (!!filter && this.#absentName(o).toLowerCase().includes(filter.toLowerCase())));
        // The title counts the rows the pane lists (issue #254: a title of 10
        // stood over 11 rows, one known only from their messages listed and
        // not counted): its sections' own counts added up, whatever the find
        // field hides; the Ignored section's apart, under its own heading.
        const blocked = blocking(this.store).list(this.acc);
        const ignored = (o: Occupant) => occupantIgnored(o, muc.room, blocked);
        const count =
            r.occupants.length || r.absent.length
                ? memberSections(r.occupants, ignored, r.absent).reduce((n, s) => n + (s.section === 'ignored' ? 0 : s.occupants.length), 0)
                : null;
        return html`<aim-sheet data-sheet="room-members" data-testid="room-members" class="members-sheet" heading=${t('Members')} .count=${count} ?inline=${this.inline}>
            <button
                slot="header"
                type="button"
                class="tool find-toggle ${this.searching ? 'on' : ''}"
                title=${t('Find someone')}
                aria-label=${t('Find someone')}
                aria-expanded=${this.searching ? 'true' : 'false'}
                aria-controls="occupant-filter"
                @click=${() => void this.#toggleSearch()}
            >
                ${icon('search', 18)}
            </button>
            ${this.searching
                ? searchField({
                      id: 'occupant-filter',
                      value: this.filter,
                      label: t('Find someone in this room'),
                      placeholder: t('Find someone'),
                      onInput: (q) => (this.filter = q),
                      escClears: true,
                      onEscape: () => void this.#toggleSearch(false),
                      after: filter
                          ? html`<span class="count">${t('{n} of {total}', { n: shown.length + away.length, total: r.occupants.length + r.absent.length })}</span>`
                          : nothing,
                  })
                : nothing}
            <div class="members" @contextmenu=${this.#quietMenu}>${this.#sections(muc, shown, away)}</div>
            ${shown.length || away.length ? nothing : html`<p class="caption empty" @contextmenu=${this.#quietMenu}>${this.#emptyText(r)}</p>`}
            <button slot="actions" type="button" class="btn btn--quiet action invite" title=${t('Invite people to this room')} @click=${() => this.#openInvite()}>
                ${icon('personAdd', 20)}<span class="label">${t('Invite…')}</span>
            </button>
        </aim-sheet>`;
    }

    /**
     * The members page's own right-click: nothing, rather than the webview's
     * Back, Forward and Reload -- a row's right-click is its menu (#occupant),
     * the find field keeps its Cut, Copy and Paste.
     */
    #quietMenu = (e: MouseEvent) => e.preventDefault();

    /**
     * Invite… (the members page's bar, the room menu and the chat's): the
     * contacts picker in invite mode (chat-picker.ts, `muc-invite`), which
     * leaves out whoever is here already. A phone's members sheet stays
     * under it.
     */
    #openInvite() {
        const room = this.#muc!.room;
        // Into a Delta Chat group goes a mail to its members, not a room's invitation.
        const add = this.#mailGroup()
            ? {
                  onPicked: (jids: string[]) =>
                      void mailChats(this.store)
                          .addMembers(this.acc, room, jids)
                          .catch((err: unknown) => this.store.ui.toast(mailRefusal(err), 5000)),
              }
            : {};
        this.store.ui.open('muc-invite', { acc: this.acc, jid: room, name: this.#title(this.#muc!), ...add });
    }

    /** A Delta Chat group (state/chatmail.ts): what the room itself could be told does nothing there. */
    #mailGroup(): boolean {
        return mailChats(this.store).carries(this.acc, this.jid);
    }

    /** The room menu's items that hold for a Delta Chat group: Invite…, the wallpaper, Leave room. */
    #mailGroupMenu(): MenuItem[] {
        const mail = mailChats(this.store);
        const wallpaper = wallpaperEntry(this.store, this.acc, this.#row());
        const own = wallpaper ? [wallpaper] : [];
        // Off: it can be read, and nothing done to it.
        if (!mail.on(this.acc)) return own;
        return [
            { label: t('Invite…'), icon: 'personAdd', run: () => this.#openInvite() },
            ...own,
            {
                label: t('Leave room'),
                icon: 'logout',
                separator: true,
                run: () => void this.#mailOut(this.acc, t('Leave room'), t('Leave {room}? Only a new invite brings you back.', { room: this.#title(this.#muc!) }), t('Leave')),
            },
        ];
    }

    /** Somebody out of a Delta Chat group, ourselves among them: a mail to every member, so it is asked first. */
    async #mailOut(jid: string, title: string, text: string, confirm: string): Promise<void> {
        const room = this.#muc!.room;
        if (!(await this.store.ui.confirm({ title, text, confirm, danger: true }))) return;
        await mailChats(this.store)
            .removeMember(this.acc, room, jid)
            .catch((err: unknown) => this.store.ui.toast(mailRefusal(err), 5000));
    }

    /** What may be done to a member of a Delta Chat group: their chat, or out of the group. */
    #mailMemberMenu(o: Occupant, at: { x: number; y: number }, self: boolean): void {
        const real = o.jid ? bareJid(o.jid) : '';
        const mail = mailChats(this.store);
        if (!real || self || !mail.on(this.acc)) return;
        this.store.ui.menu({
            x: at.x,
            y: at.y,
            items: [
                {
                    label: t('Open chat'),
                    icon: 'chatBubble',
                    run: () => {
                        this.#closeSheets();
                        void this.store.openChat(real, this.acc);
                    },
                },
                {
                    label: t('Remove membership'),
                    icon: 'personRemove',
                    danger: true,
                    separator: true,
                    run: () => void this.#mailOut(real, t('Remove membership'), t('Remove {name} from the group? Everyone in it is told.', { name: personNameOf(this.store, this.acc, real) }), t('Remove')),
                },
            ],
        });
    }

    #title(muc: MucRoom): string {
        const chat = this.store.state.chats.find((c) => c.jid === this.jid);
        return chat?.name || muc.state.name || muc.room;
    }

    /**
     * Who is in the room now, each person once and the ignored not
     * counted: the same number as the header's People button (`hereCount`,
     * the owner 2026-12-14), never every member.
     */
    #here(muc: MucRoom, r: RoomState): number | null {
        const blocked = blocking(this.store).list(this.acc);
        return hereCount(r.occupants, r.absent, (o) => occupantIgnored(o, muc.room, blocked));
    }

    #roomCard(muc: MucRoom, r: RoomState) {
        const title = this.#title(muc);
        const n = this.#here(muc, r);
        return html`<div class="room-card">
                <div class="room">${this.#picture(muc, title)}</div>
                <h3 class="room-name">${title}</h3>
                <div class="chips">
                    ${n !== null ? html`<span class="chip acc chip--count">${tn('{n} here', '{n} here', n)}</span>` : nothing}
                    ${r.joined ? nothing : html`<span class="chip chip--warn not-joined">${t('Not joined')}</span>`}
                </div>
                ${this.#pictureStatus(muc)}
            </div>
            ${this.#tiles(muc)}
            <hr class="hr" />
            <div class="field address">
                <span class="tx"
                    ><span class="lb">${t('Address')}</span><span class="jid">${muc.room}</span>${this.#row()?.mux_room
                        ? html`<span class="note room-kind">${t('MUX channel')}</span>`
                        : r.kind?.length
                          ? html`<span class="note room-kind">${r.kind.join(' · ')}</span>`
                          : nothing}</span
                >
                <button class="tool copy" title=${t('Copy room address')} aria-label=${t('Copy room address')} @click=${() => this.store.ui.copy(muc.room, t('Address copied'))}>
                    ${icon('contentCopy', 18)}
                </button>
            </div>
            <div class="field">
                <span class="tx"
                    ><span class="lb">${t('Subject')}</span>${r.subject
                        ? html`<p class="subject">${r.subject}</p>`
                        : html`<span class="no-subject">${r.joined ? t('No topic set') : t('Join the room to see its details.')}</span>`}</span
                >
            </div>
            ${this.#description(r, title)} ${this.#joinFailed()} ${this.#youCard(muc, r)}`;
    }

    /** The description unfolded by "Show more": its text, so another room's (or a new one) starts folded. */
    @state() private unfolded = '';

    /**
     * What the room says of itself (muc#roominfo_description), under its
     * subject (issue #321): nothing where it has none, or one that only
     * repeats the subject or the name. Plain words, as the subject's are.
     */
    #description(r: RoomState, title: string) {
        const text = roomDescriptionText(r.description ?? '', [r.subject, title, r.name ?? '']);
        if (!text) return nothing;
        const folded = this.unfolded !== text && (text.length > DESCRIPTION_FOLD || text.split('\n').length > DESCRIPTION_LINES);
        return html`<div class="field about-room">
            <span class="tx"
                ><span class="lb">${t('Description')}</span
                ><p class="description ${folded ? 'description--folded' : ''}" dir="auto">${text}</p>
                ${folded ? html`<button type="button" class="btn btn--quiet description-more" @click=${() => (this.unfolded = text)}>${t('Show more')}</button>` : nothing}</span
            >
        </div>`;
    }

    /** Off to a chat or its field: the people's sheet goes, and the room's under it (issue #261). */
    #closeSheets() {
        this.store.ui.closeKind('muc-people');
        this.store.ui.closeKind('muc-details');
    }

    /** The room's people: the column's other page beside the chat, else their sheet over this one. */
    #showPeople() {
        if (this.inline) details(this.store).togglePeople(this.acc, this.jid);
        else this.store.ui.open('muc-people', { acc: this.acc, jid: this.jid });
    }

    protected readonly tileWords = new TileWords(this);

    /** The head's buttons: the people, an invitation, the mute, the room menu. */
    #tiles(muc: MucRoom) {
        const tile = (cls: string, glyph: IconName, word: string, run: (e: MouseEvent) => void) =>
            html`<button type="button" class="tile ${cls}" @click=${run}>${icon(glyph, 20)}<span class="word">${word}</span></button>`;
        return html`<div class="tiles">
            ${tile('people', 'group', t('Members'), () => this.#showPeople())} ${tile('invite', 'personAdd', t('Invite'), () => this.#openInvite())}
            ${this.#muteTile(muc, tile)}
            ${tile('more', 'moreHoriz', t('More'), this.#roomMenu)}
        </div>`;
    }

    /**
     * Mute or Unmute as the chat menus have it (quiet-actions.ts `muteEntry`,
     * as Contact info's tile): Unmute at once for a room the user silenced
     * (issue #253), else the sheet of durations.
     */
    #muteTile(muc: MucRoom, tile: (cls: string, glyph: IconName, word: string, run: (e: MouseEvent) => void) => unknown) {
        const row = this.#row();
        if (!row) return tile('mute', 'notificationsOff', tc('chat row swipe', 'Mute'), () => this.store.ui.open('mute-chat', { acc: this.acc, jid: this.jid, name: this.#title(muc) }));
        const muted = isMutedByUser(row);
        const entry = muteEntry(this.acc, row, this.store);
        return tile('mute', muted ? 'notifications' : 'notificationsOff', muted ? tc('chat row swipe', 'Unmute') : tc('chat row swipe', 'Mute'), () => entry.run());
    }

    /**
     * The room's picture; for its owner a button that picks a new one, with
     * Change and Remove under it (XEP-0486, `state/room-picture.ts`), as
     * Conversations lets an owner tap the room's avatar in its details. Only
     * an owner may store the room's vCard, so nobody else is offered it.
     */
    #picture(muc: MucRoom, title: string) {
        const avatar = html`<aim-avatar .acc=${this.acc} .jid=${this.jid} .name=${title} room></aim-avatar>`;
        if (muc.me?.affiliation !== 'owner') return avatar;
        const p = roomPicture(this.store, this.acc, muc.room);
        return html`<div class="picture ${p.busy ? 'busy' : ''}">
            <button class="tap" type="button" title=${t('Change the room picture')} aria-label=${t('Change the room picture')} ?disabled=${p.busy} @click=${this.#choosePicture}>
                ${avatar}
            </button>
            ${p.busy
                ? nothing
                : html`<div class="chip-bar">
                      <button type="button" class="set-picture" title=${t('Change the room picture')} @click=${this.#choosePicture}>
                          ${icon('image', 15)}<span class="sr-only">${t('Change the room picture')}</span>
                      </button>
                      ${p.hasPicture
                          ? html`<button type="button" class="remove-picture" title=${t('Remove the room picture')} @click=${() => void p.remove()}>
                                ${icon('close', 15)}<span class="sr-only">${t('Remove the room picture')}</span>
                            </button>`
                          : nothing}
                  </div>`}
            <input class="sr-only" type="file" accept="image/png,image/jpeg,image/gif,image/webp" tabindex="-1" aria-hidden="true" @change=${this.#pickedPicture} />
        </div>`;
    }

    #pictureStatus(muc: MucRoom) {
        if (muc.me?.affiliation !== 'owner') return nothing;
        const p = roomPicture(this.store, this.acc, muc.room);
        return p.status ? html`<p class="picture-status ${p.error ? 'error' : ''}" role="status">${p.status}</p>` : nothing;
    }

    #choosePicture = () => {
        this.renderRoot.querySelector<HTMLInputElement>('.picture input[type=file]')?.click();
    };

    #pickedPicture = (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (file && this.#muc) void roomPicture(this.store, this.acc, this.#muc.room).choose(file);
    };

    /** A join the room refused: why, and Try again (`views/room-gate.ts`). */
    #joinFailed() {
        const row = this.#row();
        const gate = row && this.store ? roomGate(row, true, false, destroyedRooms(this.store).get(this.acc, this.jid), roomRemovals(this.store).get(this.acc, this.jid), captchas(this.store).asked(this.acc, this.jid), roomRefusals(this.store).get(this.acc, this.jid)) : null;
        if (!row || !(gate?.failed || gate?.destroyed)) return nothing;
        return html`<aim-room-gate
            class="join-failed"
            .store=${this.store}
            .acc=${this.acc}
            .jid=${this.jid}
            .gate=${gate}
            .nick=${row.nick ?? ''}
        ></aim-room-gate>`;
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
        return html`<label class="row autojoin can">
            <span class="tx">
                <span class="t1">${t('Join automatically')}</span>
            </span>
            <input
                type="checkbox"
                role="switch"
                class="switch autojoin-switch"
                .checked=${on}
                @change=${(e: Event) => ((e.target as HTMLInputElement).checked ? actions.joinRoom(this.acc, this.jid) : actions.leaveRoom(this.acc, this.jid))}
            />
        </label>`;
    }

    /**
     * The room's eyes (state/read-eyes.ts): an eye and a count under each
     * message someone read, on unless turned off here, for this room alone.
     */
    #eyesRow() {
        const eyes = readEyes(this.store);
        const room = roomOf(this.jid);
        return html`<label class="row autojoin eyes can">
            <span class="tx"><span class="t1">${t('Show who read')}</span></span>
            <input
                type="checkbox"
                role="switch"
                class="switch eyes-switch"
                data-testid="eyes-switch"
                .checked=${eyes.shown(this.acc, room)}
                @change=${(e: Event) => eyes.set(this.acc, room, (e.target as HTMLInputElement).checked)}
            />
        </label>`;
    }

    /** Where you stand in there, which decides half of what the room menu offers. */
    #youCard(muc: MucRoom, r: RoomState) {
        if (!r.myNick) return nothing;
        const me = muc.me;
        const affiliation = affiliationLabel(me?.affiliation);
        return html`<div class="field you-card">
                <span class="tx">
                    <span class="lb">${t('You in this room')}</span>
                    <span class="me">
                        <strong class="my-nick">${r.myNick}</strong>
                        <span class="chip my-role">${roleLabel(me?.role)}</span>
                        ${affiliation ? html`<span class="chip acc chip--owner my-affiliation">${affiliation}</span>` : nothing}
                    </span>
                    ${me?.role === 'visitor'
                        ? html`<div class="voice-ask">
                              <p class="caption">${t("Visitors can't write here.")}</p>
                              ${askToSpeakButton(this.store, this.acc, muc.room)}
                          </div>`
                        : nothing}
                </span>
            </div>`;
    }

    /**
     * The pane's sections, only the non-empty ones, each with its count
     * (`memberSections`). Offline opens and closes from its heading, open to
     * begin with while it holds `OFFLINE_OPEN_UP_TO` or fewer, as Fluux's.
     */
    #sections(muc: MucRoom, shown: Occupant[], away: Occupant[] = []) {
        const blocked = blocking(this.store).list(this.acc);
        const ignored = (o: Occupant) => occupantIgnored(o, muc.room, blocked);
        // The first `drawn` people, in the sections' order; a mark after them draws more.
        let left = this.drawn;
        let more = false;
        const cut = (list: Occupant[]) => {
            const take = list.slice(0, Math.max(0, left));
            left -= take.length;
            if (take.length < list.length) more = true;
            return take;
        };
        const sections = memberSections(shown, ignored, away).map(({ section, occupants }) => {
            if (section === 'offline') {
                const open = this.offlineOpen ?? (occupants.length <= OFFLINE_OPEN_UP_TO || !!this.filter.trim());
                return html`<section class="section" data-section=${section} aria-label=${SECTION_LABEL[section]}>
                    <button type="button" class="sec group" aria-expanded=${open ? 'true' : 'false'} @click=${() => (this.offlineOpen = !open)}>
                        <span><span class="label">${SECTION_LABEL[section]}</span> <span class="n">${occupants.length}</span></span>
                        ${icon(open ? 'keyboardArrowDown' : 'chevronRight', 16)}
                    </button>
                    ${open ? cut(occupants).map((o) => this.#occupant(muc, o)) : nothing}
                </section>`;
            }
            return html`<section class="section" data-section=${section} aria-label=${SECTION_LABEL[section]}>
                <div class="sec group"><span class="label">${SECTION_LABEL[section]}</span> <span class="n">${occupants.length}</span></div>
                ${cut(occupants).map((o) => this.#occupant(muc, o, section === 'ignored'))}
            </section>`;
        });
        return more ? [...sections, html`<div class="members-more" data-testid="members-more" aria-hidden="true"></div>`] : sections;
    }

    override updated(changed: Map<PropertyKey, unknown>) {
        super.updated?.(changed);
        const mark = this.renderRoot.querySelector('.members-more');
        if (!mark) {
            this.#moreSeen?.disconnect();
            this.#moreSeen = null;
            return;
        }
        if (typeof IntersectionObserver === 'undefined') return;
        this.#moreSeen ??= new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) this.drawn += MEMBERS_FIRST;
        });
        this.#moreSeen.disconnect();
        this.#moreSeen.observe(mark);
    }

    #occupant(muc: MucRoom, o: Occupant, ignored = false) {
        if (o.present === false) return this.#absentRow(muc, o, ignored);
        const can = canModerate(o.caps);
        const self = isOwnOccupant(o, this.acc, this.room.myNick, muc.me);
        // Their dot as the chat list draws a contact's (state/presence-dot.ts),
        // asked by the real JID where the room gives one: a contact whose
        // presence we have wears their chat row's dot, the room's presence
        // (one device's, no idle time) only for the rest.
        const real = o.jid ? bareJid(o.jid) : '';
        const dot = presenceDot(this.store, this.acc, real || muc.occupantJid(o.nick), occupantDotSource(this.store, this.acc, self ? '' : real, o.show));
        const mark = rankMark(o);
        // Under the name the status line's order (`memberLine`): their own
        // words, else their show as the dot has it; the real JID, where the
        // room gives it, is the row's tooltip and its menu's.
        const shown = occupantShow(this.store, this.acc, self ? '' : real, o.show);
        const second = memberLine(o, shown === 'offline' ? (o.show ?? '') : shown);
        const tint = nickStyle(tintOfNick(o.nick));
        // Anyone but oneself can be written to privately, so everyone else
        // has a menu; what moderation it offers is still the caps'.
        const menu = can || !self;
        return occupantRow({
            cls: `${ignored ? 'ignored' : ''} ${self ? 'self' : ''}`,
            data: { nick: o.nick },
            // Our own picture is the account's: a room need not hand ours back (issue #261).
            avatar: { acc: this.acc, jid: self ? this.acc : muc.occupantJid(o.nick), via: real, nick: self ? '' : o.nick, name: o.nick, dot },
            name: o.nick,
            tint,
            after: html`${self ? html`<span class="you">${t('(you)')}</span>` : nothing}${this.#rank(mark)}${o.also?.length
                ? html`<span class="you" title=${o.also.join(', ')}>×${o.also.length + 1}</span>`
                : nothing}${hatPills(o.hats)}`,
            lines: [{ cls: 'state', text: second }],
            ...(real ? { title: real } : {}),
            menu,
            menuLabel: t('Actions for this person'),
            onClick: (e) => menu && this.#occupantMenu(o, occupantAt(e), self),
            // The row's menu at the pointer, never the webview's (its picture
            // would have had Copy Image): a right-click, and a long press,
            // which a touch WebView sends as this too.
            onMenu: (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (menu) this.#occupantMenu(o, { x: e.clientX, y: e.clientY }, self);
            },
            onMenuButton: (e) => this.#occupantMenu(o, below(e.currentTarget as Element), self),
        });
    }

    #rank(mark: ReturnType<typeof rankMark>) {
        return mark
            ? html`<span class="rank ${mark.tone ? `rank--${mark.tone}` : ''}" role="img" aria-label=${mark.label} title=${mark.label}>${icon(mark.icon, 13)}</span>`
            : nothing;
    }

    /**
     * Someone who belongs to the room and is not in it (`muc people`'s
     * absent: a member, a subscriber, a recent sender): dimmed, their name
     * (the roster's name for their address, else the nick, else their own
     * XEP-0172 or vCard name, else the address: `memberName`), their
     * mark for what they are to the room (`absentMark`, "Member ·
     * Subscriber" its name) and hats; under it when this device last saw
     * them here, else "Offline" (`memberLine`). The address where the room
     * gave one is the row's tooltip and their menu's. Their menu is
     * `#absentMenu`.
     */
    #absentRow(muc: MucRoom, o: Occupant, ignored: boolean) {
        const real = o.jid ? bareJid(o.jid) : '';
        const name = this.#absentName(o);
        const mark = absentMark(o);
        const tint = nickStyle(tintOfNick(o.nick || name));
        return occupantRow({
            cls: `absent ${ignored ? 'ignored' : ''}`,
            data: { nick: o.nick, key: o.key ?? '' },
            avatar: { acc: this.acc, jid: real, nick: o.nick, name },
            name,
            tint,
            after: html`${this.#rank(mark)}${hatPills(o.hats)}`,
            lines: [{ cls: 'state', text: memberLine(o) }],
            ...(real ? { title: real } : {}),
            menu: true,
            menuLabel: t('Actions for this person'),
            onClick: (e) => this.#absentMenu(muc, o, occupantAt(e)),
            onMenu: (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.#absentMenu(muc, o, { x: e.clientX, y: e.clientY });
            },
            onMenuButton: (e) => this.#absentMenu(muc, o, below(e.currentTarget as Element)),
        });
    }

    /** An absent person's name (state/member-name.ts): the roster's, else their nick, else their own, else the address. */
    #absentName(o: Occupant): string {
        return memberName(this.store, this.acc, o) || (o.jid ? bareJid(o.jid) : '');
    }

    /**
     * An absent person's menu: Mention first, then what libtacky's caps let
     * us do to them by their real JID while we are in the room (XEP-0045
     * affiliations: Make owner, Make admin, Make member, Remove membership,
     * Ban…; Unsubscribe from a MUC/Sub room we moderate), their hats, and
     * Copy address last. Never a role verb: they are not here to have one.
     */
    #absentMenu(muc: MucRoom, o: Occupant, at: { x: number; y: number }) {
        if (this.#mailGroup()) return this.#mailMemberMenu(o, at, !!o.jid && bareJid(o.jid) === this.acc);
        const real = o.jid ? bareJid(o.jid) : '';
        const name = this.#absentName(o);
        const can = (k: keyof Occupant['caps']) => !!real && o.caps?.[k] === true;
        // No nick, and a room that hides real JIDs: their address is all we
        // could name them by, and it would go to everyone who reads.
        const hidden = !o.nick && !muc.state.showsJids;
        const nick = o.nick || real.split('@')[0] || '';
        const verbs: Array<MenuItem | false> = [
            can('make_owner') && { label: t('Make owner'), icon: 'crown' as IconName, run: () => muc.setAffiliation(real, 'owner') },
            can('make_admin') && { label: t('Make admin'), icon: 'shield' as IconName, run: () => muc.setAffiliation(real, 'admin') },
            (can('make_member') || can('grant_membership')) && {
                label: t('Make member'),
                icon: 'personAdd' as IconName,
                run: () => muc.setAffiliation(real, 'member'),
            },
            can('revoke_membership') && { label: t('Remove membership'), icon: 'personRemove' as IconName, run: () => muc.setAffiliation(real, 'none') },
            can('ban') && {
                label: t('Ban…'),
                icon: 'block' as IconName,
                danger: true,
                run: () =>
                    void this.#ask({
                        title: t('Ban {nick}', { nick: name }),
                        text: t('Reason (optional). A ban keeps them out until it is lifted.'),
                        label: t('Reason'),
                        confirm: t('Ban'),
                        empty: true,
                        danger: true,
                    }).then((v) => v !== null && muc.setAffiliation(real, 'outcast', v)),
            },
            can('unsubscribe') && { label: t('Unsubscribe'), icon: 'notificationsOff' as IconName, run: () => muc.unsubscribeUser(real) },
        ];
        const manage = verbs.filter((i): i is MenuItem => !!i);
        if (manage.length) manage[0] = { ...manage[0]!, separator: true };
        const items: Array<MenuItem | false> = [
            !!nick && {
                label: t('Mention'),
                icon: 'atSign',
                ...(hidden ? { inactive: true, subtitle: t('No nickname to mention them by here') } : {}),
                run: () => {
                    if (hidden) return;
                    this.#closeSheets();
                    mentionAsks(this.store).ask({
                        acc: this.acc,
                        room: muc.room,
                        nick,
                        ...(o.occupant_id ? { occupant_id: o.occupant_id } : {}),
                        ...(real ? { jid: real } : {}),
                        // No nick of the room: named by address.
                        ...(!o.nick && real ? { byJid: true } : {}),
                    });
                },
            },
            ...manage,
            ...this.#hatItems(muc, real),
            !!real && {
                label: t('Copy address'),
                icon: 'contentCopy',
                separator: true,
                run: () => void this.store.ui.copy(real, t('Address copied')),
            },
        ];
        this.store.ui.menu({ ...at, title: name, ...(real ? { subtitle: real } : {}), items });
    }

    /**
     * Put on or take off a room's hats (XEP-0317), for its owners and
     * admins: one line per hat by the person's real JID (none where the
     * room gives no JID), the hats they wear first, then the rest by name,
     * HATS_IN_MENU at most (the sheet has them all), and then always
     * "Hats…", the room's Hats sheet, where hats are made and destroyed
     * and put on by address -- inactive, saying why, once the room's
     * disco#info has no urn:xmpp:hats:0.
     */
    #hatItems(muc: MucRoom, real: string): MenuItem[] {
        const mine = muc.me?.affiliation;
        if (mine !== 'owner' && mine !== 'admin') return [];
        const rh = roomHats(this.store);
        const support = rh.support(this.acc, muc.room);
        const sheet: MenuItem = {
            label: t('Hats…'),
            icon: 'tag',
            ...(support === false ? { inactive: true, subtitle: t('This room has no hats') } : {}),
            run: () => support !== false && this.#openHats(muc),
        };
        const hats = support === false || !real ? null : rh.defined(this.acc, muc.room);
        const worn = new Set(real ? rh.wornBy(this.acc, muc.room, real).map((h) => h.uri) : []);
        const shown = [...(hats ?? [])]
            .sort((a, b) => Number(worn.has(b.uri)) - Number(worn.has(a.uri)) || a.title.localeCompare(b.title))
            .slice(0, HATS_IN_MENU);
        const items: MenuItem[] = shown.map((h) => ({
            label: worn.has(h.uri) ? t('Take off {hat}', { hat: h.title }) : t('Give hat {hat}', { hat: h.title }),
            icon: 'tag' as IconName,
            run: () => void rh.toggle(this.acc, muc.room, real, h.uri, !worn.has(h.uri)),
        }));
        items.push(sheet);
        items[0] = { ...items[0]!, separator: true };
        return items;
    }

    /**
     * The room's one OMEMO row: the padlock and what it says, opening the
     * Encryption information window on the room.
     */
    #encryptionRow() {
        // A Megolm room (state/matrix.ts) says so: "Encrypted with Megolm"; a
        // room through a Matrix gateway in Matrix's words, "This room is
        // encrypted on Matrix", or that it is not.
        const mx = matrixChats(this.store).entry(this.acc, this.jid);
        if (mx) {
            return this.#linkRow('encryption-info matrix', mx.encrypted ? 'lock' : 'lockOpen', !mx.encrypted, t('Encryption information'),
                matrixChats(this.store).atGateway(this.acc, this.jid) ? matrixRoomLine(mx.encrypted) : t('Encrypted with Megolm'),
                () => openRoomEncryptionInfo(this.store, this.acc, this.jid));
        }
        // Encrypted, and Megolm off here or not in the build.
        if (buildProtocols(this.store).goneAt(this.acc, this.jid) === 'olm') {
            return this.#linkRow('encryption-info shut', 'lock', true, t('Encryption information'), shutWords(this.store, 'olm'), () => openRoomEncryptionInfo(this.store, this.acc, this.jid));
        }
        const st = omemoRooms(this.store).get(this.acc, this.jid);
        const mode = roomModeLine(this.#row());
        // A gateway's room (omemo-room.ts reads it as off) says so in the padlock's words.
        const word = st.reasons.includes('chatmail')
            ? t('Encrypted with OpenPGP')
            : st.reasons.includes('gateway')
            ? gatewayLine()
            : !st.known
              ? t('Checking…')
              : mode
                ? mode
                : st.enabled
                ? t('Encrypted with OMEMO')
                : st.eligible || st.off
                  ? t('Not encrypted')
                  : roomOmemoImpossible(st) || t('Not end-to-end encrypted: this room cannot use OMEMO');
        const off = st.known && !st.enabled && !mode;
        // No padlock before the room's state is known.
        return this.#linkRow('encryption-info', !st.known || mode ? 'info' : off ? 'lockOpen' : 'lock', off, t('Encryption information'), word, () =>
            openRoomEncryptionInfo(this.store, this.acc, this.jid),
        );
    }

    /** A row that opens a page of its own: its glyph, title and state line, the chevron. */
    #linkRow(cls: string, glyph: IconName, off: boolean, title: string, state: unknown, run: () => void) {
        return html`<button type="button" class="row row-button ${cls} ${off ? 'off' : ''}" @click=${run}>
            <span class="ic">${icon(glyph, 20)}</span>
            <span class="tx"><span class="t1">${title}</span><span class="t2 wrap encryption-state">${state}</span></span>
            <span class="chev">${icon('chevronRight', 18)}</span>
        </button>`;
    }

    /**
     * "Only devices with modern encryption" (views/modern-only.ts) under the
     * Encryption information row, while the room goes out encrypted with
     * OMEMO: not a Matrix room, not a gateway's, not one OMEMO cannot use.
     * The mode is the room's, by its bare JID.
     */
    #modernOnly() {
        if (matrixChats(this.store).entry(this.acc, this.jid)) return nothing;
        const st = omemoRooms(this.store).get(this.acc, this.jid);
        if (!st.known || !st.enabled || st.reasons.includes('gateway') || st.reasons.includes('chatmail')) return nothing;
        return modernOnlyRow(this.store, this.acc, this.#muc?.room ?? this.jid, true);
    }

    /**
     * Room settings (XEP-0045 §10.2, the owner's configuration form): a row
     * of its own for the room's owner, as Encryption information is, and
     * the same in the room menu. Only an owner is given the form, so nobody
     * else is offered it.
     */
    #settingsRow(muc: MucRoom) {
        if (muc.me?.affiliation !== 'owner') return nothing;
        return this.#linkRow('room-settings', 'settings', false, t('Room settings'), t('Name, who can join, moderation'), () => this.#openSettings());
    }

    #openSettings() {
        this.store.ui.open('room-settings', { acc: this.acc, jid: this.#muc!.room });
    }

    /** An empty list has three different reasons, and says which. */
    #emptyText(r: RoomState): string {
        if (!r.joined) return t('Join the room to see who is here.');
        if (!r.occupants.length) return t('Nobody is here yet.');
        return t('Nobody in this room matches that.');
    }

    /**
     * The find field out (focused) or away; putting it away clears what was
     * typed, and the focus goes back to the button.
     */
    async #toggleSearch(on = !this.searching) {
        this.searching = on;
        if (!on) this.filter = '';
        await this.updateComplete;
        const target = on ? '#occupant-filter' : '.find-toggle';
        this.renderRoot.querySelector<HTMLElement>(target)?.focus();
    }

    /*
     * Room verbs. Whether the room accepts one is between it and you: only the
     * two the Tk GUI gates -- asking for a voice you already have, and
     * destroying a room you do not own -- are hidden rather than refused.
     */
    #roomMenu = (e: MouseEvent) => {
        const muc = this.#muc!;
        const me = muc.me;
        if (this.#mailGroup()) {
            this.store.ui.menu({ ...below(e.currentTarget as Element), items: this.#mailGroupMenu() });
            return;
        }
        this.store.ui.menu({
            ...below(e.currentTarget as Element),
            items: [
                { label: t('Invite…'), icon: 'personAdd', run: () => this.#openInvite() },
                {
                    label: t('Change subject…'),
                    icon: 'edit',
                    run: () =>
                        void this.#ask({
                            title: t('Room subject'),
                            text: t('What this room is about.'),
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
                            text: t('Your nickname in this room, remembered for next time.'),
                            label: t('Nickname'),
                            value: this.room.myNick,
                            hint: nickCharsWarning,
                        }).then((v) => v && muc.changeNick(v)),
                },
                wallpaperEntry(this.store, this.acc, this.#row()),
                me?.role === 'visitor' && { label: t('Request voice'), icon: 'mic', run: () => muc.requestVoice() },
                me?.affiliation === 'owner' && { label: t('Room settings…'), icon: 'settings', run: () => this.#openSettings() },
                ...(me?.affiliation === 'owner' || me?.affiliation === 'admin' ? this.#managerItems(muc) : []),
                // The bookmark's verbs, as on the chat list's row (contacts.ts):
                // leaving keeps the bookmark, removing forgets the room too.
                this.room.joined
                    ? { label: t('Leave room'), icon: 'logout', separator: true, run: () => chatActions(this.store).leaveRoom(this.acc, this.jid) }
                    : { label: t('Join room'), icon: 'login', separator: true, run: () => joinRow(this.store, this.acc, this.jid, () => chatActions(this.store).joinRoom(this.acc, this.jid)) },
                // Follow without joining, Unfollow, Leave keep following (MUC/Sub, room-follow-actions.ts).
                ...(() => {
                    const row = this.#row();
                    return row ? followEntries(this.acc, row, this.store).map((i) => ({ ...i, separator: false })) : [];
                })(),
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
                            .then((ok) => ok && chatActions(this.store).removeBookmarkAndClose(this.acc, this.jid)),
                },
                me?.affiliation === 'owner' && {
                    label: t('Delete room…'),
                    icon: 'deleteForever',
                    danger: true,
                    separator: true,
                    run: () =>
                        void this.store.ui
                            .confirm({
                                title: t('Delete room'),
                                text: t('Delete {room} for everyone, permanently?', { room: muc.room }),
                                confirm: t('Delete'),
                                danger: true,
                            })
                            .then((ok) => ok && muc.destroyRoom()),
                },
            ],
        });
    };

    /**
     * An owner's or admin's room verbs: the member lists (`room-members`),
     * then Hats… (XEP-0317's commands are theirs alone), there always so it
     * can be found -- inactive, saying why, once the room's disco#info has
     * no urn:xmpp:hats:0 (no hats on that server or in that room), and
     * active while that is still being read.
     */
    #managerItems(muc: MucRoom): MenuItem[] {
        const hats = roomHats(this.store).support(this.acc, muc.room);
        return [
            { label: t('Manage members…'), icon: 'group', run: () => this.store.ui.open('room-members', { acc: this.acc, jid: muc.room }) },
            {
                label: t('Hats…'),
                icon: 'tag',
                ...(hats === false ? { inactive: true, subtitle: t('This room has no hats') } : {}),
                run: () => hats !== false && this.#openHats(muc),
            },
        ];
    }

    #openHats(muc: MucRoom) {
        this.store.ui.open('room-hats', { acc: this.acc, jid: muc.room });
    }

    /**
     * What may be done to one occupant: their card and a private message to
     * anyone but oneself, then the moderation straight off the caps tacky
     * stamped the row with. The occupant menu's one builder, for the members pane and
     * the phone's sheet alike; a verb for anyone in the room (a mention)
     * goes beside Private message, before the moderation.
     */
    #occupantMenu(o: Occupant, at: { x: number; y: number }, self: boolean) {
        if (this.#mailGroup()) return this.#mailMemberMenu(o, at, self);
        const muc = this.#muc!;
        const can = (k: keyof Occupant['caps']) => o.caps?.[k] === true;
        const real = o.jid ?? '';
        // An affiliation names the bare JID (XEP-0045 9.1, 9.3): presence gives the full one, which Prosody refuses.
        const account = real ? bareJid(real) : '';
        const items: Array<MenuItem | false> = [
            // Their card, as their picture over a message opens it (chat-view.ts
            // `#onOpenOccupant`). Not for oneself, whose own picture opens nothing.
            // A sheet over the members, which stay under it to come back to.
            !self && {
                label: t('Profile'),
                icon: 'person',
                run: () => this.store.ui.open('contact-info', { acc: this.acc, room: muc.room, nick: o.nick, occupantId: o.occupant_id ?? '' }),
            },
            !self && {
                label: t('Private message'),
                icon: 'chatBubble',
                run: () => {
                    // Off to the chat, as a search hit is: the page goes.
                    this.#closeSheets();
                    void openPm(this.store, this.acc, muc.room, o.nick);
                },
            },
            !self && {
                label: t('Mention'),
                icon: 'atSign',
                run: () => {
                    // The sheet goes so the room's field is there to take it.
                    this.#closeSheets();
                    mentionAsks(this.store).ask({
                        acc: this.acc,
                        room: muc.room,
                        nick: o.nick,
                        ...(o.occupant_id ? { occupant_id: o.occupant_id } : {}),
                        // Mention.jid is a bare JID (libtacky's schema, XEP-0513), as the @ picker gives it.
                        ...(account ? { jid: account } : {}),
                    });
                },
            },
            // Their files by themselves as a contact's (views/trust-sender.ts):
            // by their real JID where the room shows it, else by the occupant id it vouches for.
            !self &&
                autoDownloadItem(this.store, this.acc, { jid: account, room: muc.room, occupantId: o.occupant_id ?? '' }, o.nick),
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
                    }).then((v) => v !== null && muc.setAffiliation(account, 'outcast', v)),
            },
            // The role verbs, then the affiliation verbs a line under them.
            can('make_moderator') && { label: t('Make moderator'), icon: 'shield', run: () => muc.setRole(o.nick, 'moderator') },
            can('revoke_moderator') && { label: t('Revoke moderator'), icon: 'person', run: () => muc.setRole(o.nick, 'participant') },
            can('grant_voice') && { label: t('Grant voice'), icon: 'mic', run: () => muc.setRole(o.nick, 'participant') },
            can('revoke_voice') && { label: t('Revoke voice'), icon: 'micOff', run: () => muc.setRole(o.nick, 'visitor') },
            ...(() => {
                const listed: Array<MenuItem | false> = [
                    can('make_owner') && !!account && { label: t('Make owner'), icon: 'crown' as IconName, run: () => muc.setAffiliation(account, 'owner') },
                    can('make_admin') && !!account && { label: t('Make admin'), icon: 'shield' as IconName, run: () => muc.setAffiliation(account, 'admin') },
                    can('make_member') && !!account && { label: t('Make member'), icon: 'person' as IconName, run: () => muc.setAffiliation(account, 'member') },
                    can('grant_membership') && { label: t('Grant membership'), icon: 'personAdd' as IconName, run: () => muc.setAffiliation(account, 'member') },
                    can('revoke_membership') && { label: t('Remove membership'), icon: 'personRemove' as IconName, run: () => muc.setAffiliation(account, 'none') },
                ];
                const verbs = listed.filter((i): i is MenuItem => !!i);
                if (verbs.length) verbs[0] = { ...verbs[0]!, separator: true };
                return verbs;
            })(),
            ...this.#hatItems(muc, account),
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
        hint?: (value: string) => string;
    }): Promise<string | null> {
        const answer = await this.store.ui.prompt({
            title: opts.title,
            text: opts.text,
            label: opts.label,
            value: opts.value ?? '',
            confirm: opts.confirm ?? t('OK'),
            danger: opts.danger,
            hint: opts.hint,
        });
        if (answer === null) return null;
        const v = answer.trim();
        return v || opts.empty ? v : null;
    }
}

// A sheet, or the details column's page for the open room (state/details.ts, views/attached-columns.ts).
registerDialog('muc-details', MUC_DETAILS_META, (props, { store, mode, subject }) => {
    const acc = subject?.acc ?? String(props.acc ?? store.state.activeAccount);
    const jid = subject?.jid ?? String(props.jid ?? '');
    return html`<aim-muc-details ?inline=${mode === 'attached'} .store=${store} .acc=${acc} .jid=${jid}></aim-muc-details>`;
});

/** The room's people: the members column beside the room, else (a phone, no room beside the chat) a sheet. */
registerDialog('muc-people', MUC_PEOPLE_META, (props, { store, mode, subject }) => {
    const acc = subject?.acc ?? String(props.acc ?? store.state.activeAccount);
    const jid = subject?.jid ?? String(props.jid ?? '');
    return html`<aim-muc-details ?inline=${mode === 'attached'} people .store=${store} .acc=${acc} .jid=${jid}></aim-muc-details>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-muc-details': AimMucDetails;
    }
}
