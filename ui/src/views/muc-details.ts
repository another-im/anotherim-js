import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import { roomOf, type Occupant } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { chatActions, roomGate } from '../state/chat-actions.js';
import { destroyedRooms } from '../state/destroyed-rooms.js';
import { omemoRooms } from '../state/omemo-room.js';
import { omemoChats } from '../state/omemo-chat.js';
import { accountsState } from '../state/accounts.js';
import { matrixChats } from '../state/matrix.js';
import { gatewayLine, matrixRoomLine } from '../state/gateway-chat.js';
import {
    MucRoom,
    canModerate,
    groupOf,
    isOwnOccupant,
    memberSections,
    memberCount,
    occupantIgnored,
    occupantMatches,
    type MemberSection,
    type OccupantGroup,
    type RoomState,
} from '../state/muc-room.js';
import { blocking } from '../state/blocking.js';
import { mentionAsks } from '../state/mentions.js';
import { registerDialog } from './sheets/registry.js';
import { MUC_DETAILS_META, MUC_PEOPLE_META } from '../state/details.js';
import { occupantDotSource, onStatusDots, presenceDot } from '../state/presence-dot.js';
import { presenceDotMark } from './presence-dot.js';
import { presenceDotStyles } from './chat-row-styles.js';
import { networkBadges } from '../state/network-badge.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { below } from './menus.js';
import { wallpaperEntry } from './wallpaper-sheet.js';
import { bareJid } from './jid.js';
import { autoDownloadItem } from './trust-sender.js';
import { openPm } from '../state/muc-pm.js';
import { statusText } from '../state/one-status.js';
import { lastSeen } from './format.js';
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
import { switchStyles } from './settings-rows.js';
import { followEntries } from './room-follow-actions.js';
import { readEyes } from '../state/read-eyes.js';
import { hatPills, hatStyles } from './hats.js';
import { roomHats } from '../state/room-hats.js';
import './sheets/room-hats.js';
import { mlsDetailsRow } from './mls-channel.js';
import { mlsRooms } from '../state/mls-rooms.js';
import { muxRoomCard } from './mux.js';
import { memberName } from '../state/member-name.js';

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

/** Up to this many absent, the Offline section starts open (Fluux's OFFLINE_MEMBERS_EXPANDED_LIMIT). */
export const OFFLINE_OPEN_UP_TO = 10;

/** The most hats a person's menu lists one by one before its Hats… (the sheet lists them all). */
export const HATS_IN_MENU = 10;

/** The glyph before a section's heading. */
const SECTION_ICON: Record<MemberSection, IconName> = {
    moderator: 'shield',
    participant: 'person',
    visitor: 'eye',
    other: 'person',
    offline: 'cloudOff',
    ignored: 'eyeOff',
};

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

/** The presence dot's colour for a show, as presenceTone's dots (#73): amber away, orange extended away, red busy, lighter green free to chat, green otherwise. */
export function showTone(show = ''): string {
    switch (show) {
        case 'away':
            return 'var(--warning)';
        case 'xa':
            return 'var(--presence-xa)';
        case 'dnd':
            return 'var(--negative)';
        case 'chat':
            return 'var(--presence-chat)';
        default:
            return 'var(--positive)';
    }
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
 * The people (`people`, the header's People button): the room's members as
 * Fluux lists them (the user, 2026-10-20: "i do like this members list
 * design, we have too much empty space nowadays") -- a "Members" title, a
 * slim field to find someone under it, then Moderators, Participants and
 * Visitors with their counts and the people this account blocks under
 * Ignored, dimmed; compact rows of picture and presence dot, the nick in its
 * XEP-0392 colour with "(you)" on our own and the rank's mark, the real JID
 * under it where the room gives it. A tap on a row is its menu, the verbs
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
        presenceDotStyles,
        switchStyles,
        hatStyles,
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

            /* The members' search button while its field is out. */
            .head-button.find-toggle.on {
                color: var(--accent);
            }

            /* The members' find field: slim, under the title, a search
               glass inside it rather than a row of its own. */
            .filter {
                position: relative;
                display: flex;
                align-items: center;
                margin: 8px 12px 4px;
            }

            .filter > .icon {
                position: absolute;
                left: 9px;
                color: var(--text-dim);
                pointer-events: none;
            }

            .filter input {
                flex: 1;
                min-width: 0;
                height: 30px;
                padding: 0 8px 0 30px;
                font-size: var(--font-size-small);
                border-radius: var(--radius-control);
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

            /* The members page's bar: Invite… on its left, a quiet text
               button as the Contacts window's ways in are. */
            .action.invite {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                margin-right: auto;
            }

            .room {
                display: flex;
                gap: 14px;
                align-items: flex-start;
                --size: 60px;
            }

            /* The owner's picture: tap it, or the chip half past its lower edge. */
            .picture {
                position: relative;
                flex: none;
                width: 60px;
                height: 72px;
            }

            .picture .tap {
                display: block;
                width: 60px;
                height: 60px;
                padding: 0;
                border: 0;
                background: none;
                border-radius: 50%;
            }

            .picture .tap:disabled {
                cursor: default;
            }

            .picture aim-avatar {
                transition: opacity 140ms;
            }

            .picture.busy aim-avatar {
                opacity: 0.5;
            }

            .picture .chip-bar {
                position: absolute;
                left: 50%;
                top: 46px;
                transform: translateX(-50%);
                display: flex;
                gap: 2px;
                padding: 2px;
                border-radius: var(--radius-card);
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                box-shadow: var(--shadow-raised);
            }

            .picture .chip-bar button {
                display: grid;
                place-items: center;
                width: 24px;
                height: 24px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .picture .chip-bar button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .picture-status {
                margin: 8px 0 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .picture-status.error {
                color: var(--negative);
            }

            /* The card's one column no wider than the card: else it takes
               the room line's min-content (the whole address) at phone width. */
            .room-card {
                grid-template-columns: minmax(0, 1fr);
            }

            /* The words beside the picture take what is left and no more:
               a long address ellipsises, its copy button stays in the card. */
            .room .two {
                flex: 1 1 auto;
                min-width: 0;
            }

            .jidline .head-button {
                flex: 0 0 auto;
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

            /* The card's one column no wider than the card, as the room
               card's: else it takes the row's min-content -- the whole nick
               and both chips -- and the row runs out of the pane (the user,
               2026-11-07, a long nick with the Moderator chip cut off). */
            .you-card {
                grid-template-columns: minmax(0, 1fr);
            }

            .me {
                display: flex;
                align-items: center;
                gap: 10px;
                min-width: 0;
                --size: 34px;
            }

            .me aim-avatar {
                flex: 0 0 auto;
            }

            /* The nick and the chips: on one line while they fit; a nick too
               long for the line ellipsises, and the chips, never squeezed,
               go to the line under it. */
            .me .who {
                flex: 1 1 auto;
                min-width: 0;
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 4px 8px;
            }

            .me .my-nick {
                flex: 0 1 auto;
                min-width: 0;
                max-width: 100%;
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .me .chip {
                flex: 0 0 auto;
            }

            /* A section's heading: its mark, the words in small capitals,
               the count in the accent; a hairline between sections. */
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

            .section + .section {
                border-top: var(--hairline-width) solid var(--hairline);
                margin-top: 4px;
            }

            .group .n {
                color: var(--accent);
            }

            .occupant {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 4px 8px 4px 16px;
                min-height: 48px;
                box-sizing: border-box;
            }

            .occupant.can {
                cursor: pointer;
            }

            .occupant.can:hover {
                background: var(--menu-hover);
            }

            /* Someone this account blocks: there, and out of the way; someone
               who belongs to the room and is not in it: dimmed, as Fluux has
               them. The face fades; the words take the dim colour instead,
               which keeps 4.5:1 on the pane in Day and Night (RV18 M5). */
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

            /* The Offline heading opens and closes its section. */
            button.group {
                width: 100%;
                border: 0;
                background: none;
                font: inherit;
                font-size: 11px;
                font-weight: 700;
                cursor: pointer;
                text-align: start;
                min-height: 32px;
            }

            button.group:hover {
                background: var(--menu-hover);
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

            /* The nick's XEP-0392 hue at the theme's lightness (message-row.ts .nick). */
            @supports (color: oklch(50% 0.1 0)) {
                .nickline strong.hued {
                    color: oklch(var(--nick-l) var(--nick-c) var(--tint-h));
                }
            }

            .nickline .you {
                flex: none;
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

            .occupant .l2 {
                font-size: 12px;
            }

            /* An absent row's three short lines stay close together. */
            .occupant.absent .l2 {
                line-height: 1.2;
            }

            .occupant .occupant-menu {
                flex: none;
                width: 28px;
                height: 28px;
            }

            /* With a pointer the row's own menu button waits for the hover;
               a touch screen keeps it, and the row's tap opens it anyway. */
            @media (hover: hover) {
                .occupant .occupant-menu {
                    opacity: 0;
                }

                .occupant:hover .occupant-menu,
                .occupant:focus-within .occupant-menu {
                    opacity: 1;
                }
            }

            /* The list runs to the pane's edges; the sheet's own padding is
               the room pages', not this one's. */
            aim-sheet.members-sheet {
                --pad: 0;
            }

            .empty {
                padding: 12px 16px;
            }

            /* The bookmark's autojoin flag, as a switch row under the subject. */
            /* A refused join's line sits in the card, not on a rule of its own. */
            aim-room-gate.join-failed {
                border-top: none;
                padding: 4px 0 8px;
                color: var(--warning, var(--text-dim));
            }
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

            .row-button .glyph {
                display: grid;
                place-items: center;
                color: var(--text-dim);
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

            /* "Only devices with modern encryption" under the Encryption information row: its words, then the switch. */
            .encryption .row.toggle {
                display: flex;
                align-items: center;
                gap: 12px;
                padding: 10px 0 4px;
                margin-top: 6px;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .encryption .row.toggle .text {
                flex: 1 1 auto;
                min-width: 0;
                display: grid;
                gap: 2px;
            }

            .encryption .row.toggle .sub {
                font-size: var(--font-size-small);
                line-height: 1.35;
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

    /** Whether the find field is out: hidden until the header's search button (the user, 2026-11-21: "search string should be hidable"). */
    @state() private searching = false;

    /** Whether the Offline section is open; null until the user chose (`OFFLINE_OPEN_UP_TO`). */
    @state() private offlineOpen: boolean | null = null;


    #muc: MucRoom | undefined;

    /** The chat list's row for the room follows the bookmark (`autojoin`, the name). */
    #offStore: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const update = () => this.requestUpdate();
        const offStore = this.store.subscribe(update);
        const offRooms = omemoRooms(this.store).subscribe(update);
        // MLS beside the room (mls/0) seals in OMEMO's place while it is on.
        const offMls = mlsRooms(this.store).subscribe(update);
        // The modern-only switch: the room's mode, and whether the account is online to change it.
        const offModes = omemoChats(this.store).subscribe(update);
        const offAccounts = accountsState(this.store).subscribe(update);
        const offMatrix = matrixChats(this.store).subscribe(update);
        // Who is ignored follows the account's block list.
        const offBlocking = blocking(this.store).subscribe(update);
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
            offMls();
            offModes();
            offAccounts();
            offMatrix();
            offBlocking();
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
            <button slot="header" class="head-button room-menu" title=${t('Room actions')} @click=${this.#roomMenu}>
                ${icon('moreHoriz')}<span class="sr-only">${t('Room actions')}</span>
            </button>
            ${this.#roomCard(muc, r)} ${muxRoomCard(this.store, this.acc, this.#row())} ${this.#youCard(muc, r)}
            <section class="card encryption">${this.#encryptionRow()} ${this.#modernOnly()}</section>
            ${this.#settingsRow(muc)}
        </aim-sheet>`;
    }

    /** Who is in the room: the slim field to find someone, the sections by role, the ignored last. */
    #peoplePage(muc: MucRoom, r: RoomState) {
        const filter = this.filter.trim();
        const shown = r.occupants.filter((o) => occupantMatches(o, filter));
        // The absent are found by the name they are shown under too (the roster's, `memberName`).
        const away = r.absent.filter((o) => occupantMatches(o, filter) || (!!filter && this.#absentName(o).toLowerCase().includes(filter.toLowerCase())));
        // How many are in, beside the heading (the header's People button
        // has no count: the user, 2026-10-25); the ignored are not counted.
        const blocked = blocking(this.store).list(this.acc);
        const count = r.occupants.length ? memberCount(r.occupants, (o) => occupantIgnored(o, muc.room, blocked)) : null;
        return html`<aim-sheet data-sheet="room-members" data-testid="room-members" class="members-sheet" heading=${t('Members')} .count=${count} ?inline=${this.inline}>
            <button
                slot="header"
                type="button"
                class="head-button find-toggle ${this.searching ? 'on' : ''}"
                title=${t('Find someone')}
                aria-label=${t('Find someone')}
                aria-expanded=${this.searching ? 'true' : 'false'}
                aria-controls="occupant-filter"
                @click=${() => void this.#toggleSearch()}
            >
                ${icon('search', 18)}
            </button>
            ${this.searching
                ? html`<div class="filter">
                      ${icon('search', 15)}
                      <label class="sr-only" for="occupant-filter">${t('Find someone in this room')}</label>
                      <input
                          id="occupant-filter"
                          type="search"
                          placeholder=${t('Find someone')}
                          .value=${this.filter}
                          @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
                          @keydown=${this.#filterKey}
                      />
                      ${filter
                          ? html`<span class="count">${t('{n} of {total}', { n: shown.length + away.length, total: r.occupants.length + r.absent.length })}</span>`
                          : nothing}
                  </div>`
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
        this.store.ui.open('muc-invite', { acc: this.acc, jid: this.#muc!.room, name: this.#title(this.#muc!) });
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
                ${this.#picture(muc, title)}
                <div class="two">
                    <span class="l1 room-name">${title}</span>
                    <div class="jidline">
                        <span>${muc.room}</span>
                        <button class="head-button copy" title=${t('Copy room address')} aria-label=${t('Copy room address')} @click=${() => this.store.ui.copy(muc.room, t('Address copied'))}>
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
            ${this.#pictureStatus(muc)} ${this.#joinFailed()} ${this.#autojoinRow()} ${this.#eyesRow()}
        </section>
        <aim-media-rows class="media-card" .store=${this.store} .acc=${this.acc} .jid=${this.jid} .name=${title}></aim-media-rows>`;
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
        const gate = row ? roomGate(row, true, false, this.store ? destroyedRooms(this.store).get(this.acc, this.jid) : undefined) : null;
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
                        ? t('Joined whenever this account connects. Off leaves the room.')
                        : t('Not joined on connect. On bookmarks the room and joins it now.')}
                </p>
            </span>
        </label>`;
    }

    /**
     * The room's eyes (state/read-eyes.ts): an eye and a count under each
     * message someone read, on unless turned off here, for this room alone.
     */
    #eyesRow() {
        const eyes = readEyes(this.store);
        const room = roomOf(this.jid);
        return html`<label class="autojoin eyes">
            <input
                type="checkbox"
                class="eyes-switch"
                data-testid="eyes-switch"
                .checked=${eyes.shown(this.acc, room)}
                @change=${(e: Event) => eyes.set(this.acc, room, (e.target as HTMLInputElement).checked)}
            />
            <span class="two"><span class="l1">${t('Show who read')}</span></span>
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
                <span class="who">
                    <strong class="my-nick">${r.myNick}</strong>
                    <span class="chip my-role">${roleLabel(me?.role)}</span>
                    ${affiliation ? html`<span class="chip chip--owner my-affiliation">${affiliation}</span>` : nothing}
                </span>
            </div>
            ${me?.role === 'visitor'
                ? html`<p class="caption">${t('Visitors cannot speak here. Ask for voice from the room menu.')}</p>`
                : nothing}
        </section>`;
    }

    /**
     * The pane's sections, only the non-empty ones, each with its count
     * (`memberSections`). Offline opens and closes from its heading, open to
     * begin with while it holds `OFFLINE_OPEN_UP_TO` or fewer, as Fluux's.
     */
    #sections(muc: MucRoom, shown: Occupant[], away: Occupant[] = []) {
        const blocked = blocking(this.store).list(this.acc);
        const ignored = (o: Occupant) => occupantIgnored(o, muc.room, blocked);
        return memberSections(shown, ignored, away).map(({ section, occupants }) => {
            if (section === 'offline') {
                const open = this.offlineOpen ?? (occupants.length <= OFFLINE_OPEN_UP_TO || !!this.filter.trim());
                return html`<section class="section" data-section=${section} aria-label=${SECTION_LABEL[section]}>
                    <button type="button" class="group" aria-expanded=${open ? 'true' : 'false'} @click=${() => (this.offlineOpen = !open)}>
                        ${icon(open ? 'keyboardArrowDown' : 'chevronRight', 13)}<span class="label">${SECTION_LABEL[section]}</span
                        ><span class="n">${occupants.length}</span>
                    </button>
                    ${open ? occupants.map((o) => this.#occupant(muc, o)) : nothing}
                </section>`;
            }
            return html`<section class="section" data-section=${section} aria-label=${SECTION_LABEL[section]}>
                <div class="group">
                    ${icon(SECTION_ICON[section], 13)}<span class="label">${SECTION_LABEL[section]}</span><span class="n">${occupants.length}</span>
                </div>
                ${occupants.map((o) => this.#occupant(muc, o, section === 'ignored'))}
            </section>`;
        });
    }

    #occupant(muc: MucRoom, o: Occupant, ignored = false) {
        if (o.present === false) return this.#absentRow(muc, o, ignored);
        const can = canModerate(o.caps);
        const self = isOwnOccupant(o, this.acc, this.room.myNick, muc.me);
        // Who they really are where the room says so, else what they said
        // about themselves, quoted because it is theirs and not ours.
        const second = (o.jid ? bareJid(o.jid) : '') || statusText(o.status ?? '');
        // Their dot as the chat list draws a contact's (state/presence-dot.ts),
        // asked by the real JID where the room gives one: a contact whose
        // presence we have wears their chat row's dot, the room's presence
        // (one device's, no idle time) only for the rest (#137).
        const real = o.jid ? bareJid(o.jid) : '';
        const dot = presenceDot(this.store, this.acc, real || muc.occupantJid(o.nick), occupantDotSource(this.store, this.acc, self ? '' : real, o.show));
        const mark = rankMark(o);
        const tint = nickStyle(tintOfNick(o.nick));
        // Anyone but oneself can be written to privately, so everyone else
        // has a menu; what moderation it offers is still the caps'.
        const menu = can || !self;
        return html`<div
            class="occupant ${menu ? 'can' : ''} ${ignored ? 'ignored' : ''} ${self ? 'self' : ''}"
            data-nick=${o.nick}
            @click=${(e: MouseEvent) => menu && this.#occupantMenu(o, { x: e.clientX, y: e.clientY }, self)}
            @contextmenu=${(e: MouseEvent) => {
                // The row's menu at the pointer, never the webview's (its
                // picture would have had Copy Image): a right-click, and a
                // long press, which a touch WebView sends as this too.
                e.preventDefault();
                e.stopPropagation();
                if (menu) this.#occupantMenu(o, { x: e.clientX, y: e.clientY }, self);
            }}
        >
            <span class="pic face">
                <aim-avatar .acc=${this.acc} .jid=${muc.occupantJid(o.nick)} .via=${o.jid ? bareJid(o.jid) : ''} .nick=${o.nick} .name=${o.nick}></aim-avatar>
                ${presenceDotMark(dot)}
            </span>
            <span class="two">
                <span class="nickline">
                    <strong class=${tint.includes('--tint-h') ? 'hued' : ''} style=${tint || nothing}>${o.nick}</strong>
                    ${self ? html`<span class="you">${t('(you)')}</span>` : nothing}
                    ${mark
                        ? html`<span class="rank ${mark.tone ? `rank--${mark.tone}` : ''}" role="img" aria-label=${mark.label} title=${mark.label}
                              >${icon(mark.icon, 13)}</span
                          >`
                        : nothing}
                    ${o.also?.length ? html`<span class="you" title=${o.also.join(', ')}>×${o.also.length + 1}</span>` : nothing}
                    ${hatPills(o.hats)}
                </span>
                ${second ? html`<span class="l2">${second}</span>` : nothing}
            </span>
            ${menu
                ? html`<button
                      class="head-button occupant-menu"
                      title=${t('Actions for this person')}
                      aria-label=${t('Actions for this person')}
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
     * Someone who belongs to the room and is not in it (`muc people`'s
     * absent: a member, a subscriber, a recent sender): dimmed, their name
     * (the roster's name for their address, else the nick, else their own
     * XEP-0172 or vCard name, else the address: `memberName`), their
     * affiliation's mark and hats; under it what they are to the room ("Member · Subscriber", `absentWhat`) and when this device
     * last saw them here, then the address where the room gave one and the
     * name is not it. Their menu is `#absentMenu`.
     */
    #absentRow(muc: MucRoom, o: Occupant, ignored: boolean) {
        const real = o.jid ? bareJid(o.jid) : '';
        const name = this.#absentName(o);
        const mark = o.affiliation === 'owner' || o.affiliation === 'admin' ? rankMark({ affiliation: o.affiliation }) : null;
        const tint = nickStyle(tintOfNick(o.nick || name));
        const what = [absentWhat(o), o.left && o.left > 0 ? lastSeen(o.left) : ''].filter(Boolean).join(' · ');
        const at = (e: MouseEvent) => ({ x: e.clientX, y: e.clientY });
        return html`<div
            class="occupant absent can ${ignored ? 'ignored' : ''}"
            data-nick=${o.nick}
            data-key=${o.key ?? ''}
            @click=${(e: MouseEvent) => this.#absentMenu(muc, o, at(e))}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                this.#absentMenu(muc, o, at(e));
            }}
        >
            <span class="pic face">
                <aim-avatar .acc=${this.acc} .jid=${real} .nick=${o.nick} .name=${name}></aim-avatar>
            </span>
            <span class="two">
                <span class="nickline">
                    <strong class=${tint.includes('--tint-h') ? 'hued' : ''} style=${tint || nothing}>${name}</strong>
                    ${mark
                        ? html`<span class="rank ${mark.tone ? `rank--${mark.tone}` : ''}" role="img" aria-label=${mark.label} title=${mark.label}
                              >${icon(mark.icon, 13)}</span
                          >`
                        : nothing}
                    ${hatPills(o.hats)}
                </span>
                ${what ? html`<span class="l2 what">${what}</span>` : nothing}
                ${real && name !== real ? html`<span class="l2 address">${real}</span>` : nothing}
            </span>
            <button
                class="head-button occupant-menu"
                title=${t('Actions for this person')}
                aria-label=${t('Actions for this person')}
                @click=${(e: MouseEvent) => {
                    e.stopPropagation();
                    this.#absentMenu(muc, o, below(e.currentTarget as Element));
                }}
            >
                ${icon('moreHoriz', 18)}
            </button>
        </div>`;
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
                    this.store.ui.closeKind('muc-people');
                    mentionAsks(this.store).ask({
                        acc: this.acc,
                        room: muc.room,
                        nick,
                        ...(o.occupant_id ? { occupant_id: o.occupant_id } : {}),
                        ...(real ? { jid: real } : {}),
                        // No nick of the room: named by address (RV18 M2).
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
     * disco#info has no urn:xmpp:hats:0. The user, 2026-11-21: the
     * per-hat lines took Hats…'s place once a hat existed.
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
        // An MLS channel's row is its group's (views/mls-channel.ts).
        const mls = mlsDetailsRow(this.store, this.acc, this.jid);
        if (mls) return mls;
        // A room through a Matrix gateway that carries Matrix's own
        // encryption (state/matrix.ts) says so in Matrix's words: "This
        // room is encrypted on Matrix", or that it is not.
        const mx = matrixChats(this.store).entry(this.acc, this.jid);
        if (mx) {
            return html`<button
                type="button"
                class="row-button encryption-info matrix ${mx.encrypted ? '' : 'off'}"
                @click=${() => openRoomEncryptionInfo(this.store, this.acc, this.jid)}
            >
                <span class="lock">${icon(mx.encrypted ? 'lock' : 'lockOpen', 20)}</span>
                <span class="text">
                    <strong>${t('Encryption information')}</strong>
                    <span class="encryption-state">${matrixRoomLine(mx.encrypted)}</span>
                </span>
                ${icon('chevronRight', 18)}
            </button>`;
        }
        const st = omemoRooms(this.store).get(this.acc, this.jid);
        const sealed = this.#mlsSeals();
        // A gateway's room (omemo-room.ts reads it as off) says so in the padlock's words.
        const word = st.reasons.includes('gateway')
            ? gatewayLine()
            : sealed
              ? t('Encrypted with MLS')
              : !st.known
                ? t('Checking…')
                : st.enabled
                  ? t('Encrypted with OMEMO')
                  : st.eligible
                    ? t('Not encrypted')
                    : t('Not end-to-end encrypted: this room cannot use OMEMO');
        const off = !sealed && st.known && !st.enabled;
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

    /**
     * Whether libtacky seals what goes to this room with MLS beside it
     * (mls/0, state/mls-rooms.ts): turned on here, or joined by a welcome
     * when another member turned it on. Not a gateway's room, nor a MUX
     * channel's (mlsDetailsRow's).
     */
    #mlsSeals(): boolean {
        const rooms = mlsRooms(this.store);
        if (omemoRooms(this.store).get(this.acc, this.jid).reasons.includes('gateway')) return false;
        if (rooms.available(this.acc) !== true) return false;
        return rooms.status(this.acc, this.#muc?.room ?? roomOf(this.jid))?.on === true;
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
        if (!st.known || !st.enabled || st.reasons.includes('gateway') || this.#mlsSeals()) return nothing;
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
        return html`<section class="card settings-card">
            <button type="button" class="row-button room-settings" @click=${() => this.#openSettings()}>
                <span class="glyph">${icon('settings', 20)}</span>
                <span class="text">
                    <strong>${t('Room settings')}</strong>
                    <span class="encryption-state">${t('Name, who can join, moderation')}</span>
                </span>
                ${icon('chevronRight', 18)}
            </button>
        </section>`;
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

    /** Esc clears the filter first, then puts the field away, before it closes anything. */
    #filterKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        e.preventDefault();
        if (this.filter) this.filter = '';
        else void this.#toggleSearch(false);
    };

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
                wallpaperEntry(this.store, this.acc, this.#row()),
                me?.role === 'visitor' && { label: t('Request voice'), icon: 'mic', run: () => muc.requestVoice() },
                me?.affiliation === 'owner' && { label: t('Room settings…'), icon: 'settings', run: () => this.#openSettings() },
                ...(me?.affiliation === 'owner' || me?.affiliation === 'admin' ? this.#managerItems(muc) : []),
                // The bookmark's verbs, as on the chat list's row (contacts.ts):
                // leaving keeps the bookmark, removing forgets the room too.
                this.room.joined
                    ? { label: t('Leave room'), icon: 'logout', separator: true, run: () => chatActions(this.store).leaveRoom(this.acc, this.jid) }
                    : { label: t('Join room'), icon: 'login', separator: true, run: () => chatActions(this.store).joinRoom(this.acc, this.jid) },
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
     * What may be done to one occupant: a private message to anyone but
     * oneself, then the moderation straight off the caps tacky stamped the
     * row with. The occupant menu's one builder, for the members pane and
     * the phone's sheet alike; a verb for anyone in the room (a mention)
     * goes beside Private message, before the moderation.
     */
    #occupantMenu(o: Occupant, at: { x: number; y: number }, self: boolean) {
        const muc = this.#muc!;
        const can = (k: keyof Occupant['caps']) => o.caps?.[k] === true;
        const real = o.jid ?? '';
        // An affiliation names the bare JID (XEP-0045 9.1, 9.3): presence gives the full one, which Prosody refuses.
        const account = real ? bareJid(real) : '';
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
            !self && {
                label: t('Mention'),
                icon: 'atSign',
                run: () => {
                    // The sheet goes so the room's field is there to take it.
                    this.store.ui.closeKind('muc-people');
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
                    can('revoke_membership') && { label: t('Revoke membership'), icon: 'personRemove' as IconName, run: () => muc.setAffiliation(account, 'none') },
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
