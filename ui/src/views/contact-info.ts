import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { gatewaySeen, lastActivity } from '../state/last-activity.js';
import { STATUS_DOTS, showStatusDots } from '../state/preferences.js';
import { botCommands } from '../state/bot-commands.js';
import './sheets/share-contact.js';
import { formatLocale, t, tc } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import { sameChat, type ChatEntry, type Occupant } from '../protocol/model.js';
import type { AppState, Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { presenceTone } from '../state/chat-actions.js';
import { omemoChats } from '../state/omemo-chat.js';
import { deltaChat, pgpWhy, pgpWord } from '../state/deltachat.js';
import { encryptionGateway, gatewayCardText, gatewayChats, gatewayLine, matrixExplanation, matrixLine } from '../state/gateway-chat.js';
import { matrixChats } from '../state/matrix.js';
import { strangerHint } from '../state/stranger-name.js';
import { addContactNamed } from '../state/contact-name.js';
import { gateways, networkName } from '../state/gateways.js';
import { offersCommands, peerPresence } from '../state/peer-presence.js';
import { personLine } from '../state/idle.js';
import { occupantShow } from '../state/presence-dot.js';
import { bareJid } from './jid.js';
import { autoDownloadItem } from './trust-sender.js';
import { byDeviceUse, deviceRow, deviceRowStyles, type DeviceRow } from './device-rows.js';
import { subscriptionRequests } from '../state/requests.js';
import { blocking } from '../state/blocking.js';
import { ownPresence } from '../state/own-presence.js';
import { accountsState, stateText } from '../state/accounts.js';
import { accountSettings, encodeAvatar } from '../state/account-settings.js';
import { profileStyles } from '../state/profile-styles.js';
import { accentTokens } from '../state/accent.js';
import { currentTheme } from '../state/theme.js';
import { covers } from '../state/covers.js';
import { directoryListing } from '../state/directory-listing.js';
import { profileVisibility, visibilityNote, visibilityOptions, type Visibility } from '../state/profile-visibility.js';
import { hasProfile, jobLine, localTime, mailHref, minutesAhead, orgLine, placeLine, telHref, vcardProfiles, webHref, zoneName, type Profile } from '../state/vcard-profiles.js';
import { directories } from '../state/people.js';
import { MucRoom, type RoomState } from '../state/muc-room.js';
import { isMutedByUser } from '../state/mute.js';
import { isPmJid, openPm, pmJid, pmNick, pmRoom } from '../state/muc-pm.js';
import { offlineCallTitle } from '../state/call-reach.js';
import { modules } from '../build-config.js';
import { below, contribute, menuItems } from './menus.js';
import { registerDialog } from './sheets/registry.js';
import { CONTACT_INFO_META } from '../state/details.js';
import { sharedStyles } from './shared-styles.js';
import { settingsStyles, actionRow, card, choiceRow, noteRow, toggleRow } from './settings-rows.js';
import { readEyes } from '../state/read-eyes.js';
import { NARROW, dialogLayout } from './sheet.js';
import { icon, type IconName } from './icon.js';
import { presenceTones } from './chat-row-styles.js';
import { birthday, shortJid } from './format.js';
import { link, linkify, linkStyles } from './linkify.js';
import { affiliationLabel, roleLabel, showLabel, showTone } from './muc-details.js';
import { confirmBlock, muteEntry } from './quiet-actions.js';
import { isGuestAccount } from '../state/guest-link.js';
import { modernOnlyRow } from './modern-only.js';
import './avatar.js';
import './qr-code.js';
import './media-browser.js';
import './sheet.js';
import './encryption-info.js';
import './account-menu.js';
import './profile-editor.js';
import './own-sessions.js';
import { mtproto } from '../state/mtproto.js';
import { statusText } from '../state/one-status.js';
import { shownJid } from '../protocol/jid.js';

/** One resource of theirs, as the "Devices" list draws it (views/device-rows.ts). */
export type OnlineDevice = DeviceRow;

/** The presence dot's colour for a tone (presenceTone's), as the chat list's dots have them. */
const TONE_COLOUR: Record<string, string> = {
    good: 'var(--positive)',
    free: 'var(--presence-chat)',
    xa: 'var(--presence-xa)',
    recent: 'var(--presence-recent, var(--positive))',
    busy: 'var(--warning)',
    bad: 'var(--negative)',
    '': 'var(--text-dim)',
};

/** What the two of you share, as the roster has it (`ContactDetailsPage.qml` `sharingNote`). */
export function sharingNote(subscription = '', ask = ''): string {
    if (subscription === 'both') return t("You can each see the other's status.");
    if (subscription === 'to') return t('You see their status. They cannot see yours.');
    if (subscription === 'from') return t('They see your status. You cannot see theirs.');
    if (ask === 'subscribe') return t('Waiting for them to approve your request.');
    return t("Neither of you can see the other's status.");
}

/**
 * Whom a page is about. One page draws them all; each part shows where it
 * applies:
 *   self      one's own account (the self chat's page too)
 *   contact   someone in the roster
 *   stranger  someone with a chat but never added, or asking to be
 *   occupant  someone in a room, or the other side of a private message there
 * A peer behind a gateway (Telegram, Matrix, telephone) is a contact or a
 * stranger whose page also names the network.
 */
export type ContactKind = 'self' | 'contact' | 'stranger' | 'occupant';

/** The room and nick a page is about, for an occupant; null for anyone else. */
export function occupantOf(jid: string, room: string, nick: string, chats: readonly ChatEntry[]): { room: string; nick: string } | null {
    if (room && nick) return { room, nick };
    if (!isPmJid(jid)) return null;
    const row = chats.find((c) => c.jid === jid) ?? { jid };
    return { room: pmRoom(row), nick: pmNick(row) };
}

/**
 * Contact info: one page for every person (the user, 2026-10-12: "we
 * should have single unified codebase for self account info, for foreign
 * account info, et cetera, we just want to remove that boilerplate we have
 * for different accounts"), laid out after Telegram's profile and drawn in
 * our cards and rows. Top to bottom, each part only where it applies:
 *
 *   - the picture, the name, and the presence or last seen line (as the
 *     chat header words it, state/idle.ts); for oneself the picture takes
 *     a new one, and the line is our own presence. A contact's name is
 *     ours for them, the roster's, and renames in place: a click (or Enter
 *     or F2 on it) turns it into a field, Enter or leaving the field saves,
 *     Escape puts it back, and an empty one drops our name for theirs (the
 *     user, 2026-10-22: "Contact name - we can edit it");
 *   - the tiles: Open chat (the chat with them; with oneself, for oneself;
 *     the private one, for an occupant -- the user, 2026-10-27: "in other
 *     contacts profile the Open chat button should also present"), Call, Encryption -- the Encryption information
 *     window, on our own account for oneself, which is where "My OMEMO
 *     keys" went -- and Mute or Unmute, the chat menus' own entry, where
 *     there is a chat to mute ("More button becomes Mute and Unmute");
 *     and More, the menu of `contribute('contact-info', …)`: for oneself
 *     set status, an invitation, the connection info; for a contact or a
 *     stranger with a chat, Pin chat or Unpin chat, the chat menus' own
 *     entry (the user, 2026-10-23: "no pin in contact menu.. there is a
 *     'more' menu, why its not that");
 *   - the facts, each a value over a dim caption, all read only -- what the
 *     server and they themselves published: the address, copied on a tap,
 *     with its QR code; what their vCard says, where they are online (for
 *     oneself, a Sessions card of its own: own-sessions.ts), the
 *     network a gateway reaches; our own name with a pencil; a room member's
 *     status, role and occupant id;
 *   - what each of you sees of the other's status, as switches (RFC 6121);
 *   - the chat's media, a row per kind (media-browser.ts);
 *   - Commands… where they offer some (XEP-0050), then Remove contact and
 *     Block, last. About oneself this is My profile,
 *     what "Account details" was; the account's settings are its page
 *     from the account menu, Account settings (account-page.ts).
 *
 * On a desktop window it is a dialog in the preferences' bare card (the
 * close button floating in the corner); beside the chat, the details column
 * (`state/details.ts`, `inline`); at phone width and on Android, the
 * full-window sheet.
 */
@customElement('aim-contact-info')
export class AimContactInfo extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        deviceRowStyles,
        presenceTones,
        linkStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }

            /* A person's profile wallpaper behind their page, washed with
               the page's ground so the words read on any picture. */
            .page.styled {
                background-image:
                    linear-gradient(color-mix(in srgb, var(--background) 45%, transparent), color-mix(in srgb, var(--background) 45%, transparent)),
                    var(--page-wall, none);
                background-size: cover;
                background-position: center;
                background-attachment: local;
            }

            /* Beside the chat, this element is the column the sheet fills. */
            :host([inline]) {
                display: flex;
                flex-direction: column;
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
            }

            aim-sheet {
                --sheet-width: 460px;
                --sheet-body: var(--background);
            }

            /* The bare card does not scroll its body; this does. */
            .scroll {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                overflow-wrap: break-word;
            }

            .page {
                display: grid;
                gap: 16px;
                padding: var(--gutter);
            }

            aim-sheet[bare] .page {
                padding-top: 28px;
            }

            /* The head: picture, name, line, centred as Telegram has them. */
            .head {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 4px;
                text-align: center;
                min-width: 0;
            }

            /* The profile cover, three by one at most, the picture over its foot. */
            .cover {
                align-self: stretch;
                height: 0;
                padding-bottom: min(33.3%, 140px);
                margin-bottom: -52px;
                border-radius: var(--radius-card);
                background-color: var(--tint, var(--accent-fill));
                background-image: var(--cover, none);
                background-size: cover;
                background-position: center;
            }

            .head.with-cover .picture aim-avatar {
                border-radius: 50%;
                box-shadow: 0 0 0 4px var(--surface);
            }

            .picture {
                position: relative;
                width: 104px;
                height: 104px;
                margin-bottom: 8px;
                --size: 104px;
            }

            .picture aim-avatar {
                font-size: 38px;
                transition: opacity 140ms;
            }

            .picture.busy aim-avatar {
                opacity: 0.5;
            }

            .picture .tap {
                display: block;
                width: 104px;
                height: 104px;
                border-radius: 50%;
            }

            .picture .tap:disabled {
                cursor: default;
            }

            /* Our own picture's chip hangs half of itself past its lower edge. */
            .chip-bar {
                position: absolute;
                left: 50%;
                top: 84px;
                transform: translateX(-50%);
                display: flex;
                gap: 2px;
                padding: 2px;
                border-radius: var(--radius-card);
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                box-shadow: var(--shadow-raised);
            }

            .chip-bar button {
                display: grid;
                place-items: center;
                width: 30px;
                height: 30px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .chip-bar button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .picture.own {
                margin-bottom: 20px;
            }

            .avatar-status {
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .avatar-status.error {
                color: var(--negative);
            }

            /* A stranger's address under the name they chose, whole. */
            .stranger-address {
                display: block;
                max-width: 100%;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
                unicode-bidi: isolate;
            }

            .name {
                margin: 0;
                max-width: 100%;
                font-size: 19px;
                font-weight: 600;
                line-height: 1.3;
                overflow-wrap: anywhere;
            }

            /* A contact's name renames in place: the pencil shows on hover and focus. */
            .name .rename {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                max-width: 100%;
                padding: 0 4px 0 30px;
                border-radius: var(--radius-control);
                font: inherit;
                color: inherit;
                cursor: text;
            }

            .name .rename:hover,
            .name .rename:focus-visible {
                background: var(--menu-hover);
            }

            .name .name-text {
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .name .pencil-mark {
                flex: none;
                display: grid;
                width: 20px;
                color: var(--text-dim);
                opacity: 0;
                transition: opacity 120ms;
            }

            .name .rename:hover .pencil-mark,
            .name .rename:focus-visible .pencil-mark {
                opacity: 1;
            }

            /* Touch has no hover: the pencil stays faintly there. */
            @media (hover: none) {
                .name .pencil-mark {
                    opacity: 0.6;
                }
            }

            .name-input {
                width: min(100%, 320px);
                padding: 2px 10px;
                border: var(--hairline-width) solid var(--accent);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
                font-size: 19px;
                font-weight: 600;
                line-height: 1.3;
                text-align: center;
            }

            .line {
                max-width: 100%;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }

            .line.tone-good {
                color: var(--positive);
            }

            /* The words in the dot's colour, as the status sheet's (#91). */
            .line.tone-free {
                color: var(--presence-chat);
            }

            .line.tone-recent {
                color: var(--presence-recent, var(--positive));
            }

            .line.tone-busy {
                color: var(--warning);
            }

            .line.tone-xa {
                color: var(--presence-xa);
            }

            .line.tone-bad {
                color: var(--negative);
            }

            /* "(2 hr ahead)" after their time, as quiet as a caption. */
            .local-time .diff {
                color: var(--text-dim);
            }

            .about {
                white-space: pre-wrap;
                overflow-wrap: anywhere;
            }

            .chip.bot {
                color: var(--text-on-accent);
                background: var(--accent-fill);
            }

            .chips {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 6px;
                margin-top: 4px;
            }

            .chip {
                display: inline-block;
                padding: 2px 8px;
                border-radius: var(--radius-control);
                font-size: var(--font-size-tiny);
                font-weight: 700;
                white-space: nowrap;
                color: var(--text-dim);
                background: var(--menu-hover);
            }

            /* The tiles: equal squares of the card's colour, glyph over word. */
            .tiles {
                display: grid;
                grid-auto-flow: column;
                grid-auto-columns: minmax(0, 1fr);
                gap: 8px;
            }

            .tile {
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 6px;
                min-width: 0;
                min-height: 64px;
                padding: 10px 2px 8px;
                border-radius: var(--radius-card);
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
                color: var(--text-primary);
                /* "Encryption" whole in a quarter of a phone's width. */
                font-size: 12px;
                cursor: pointer;
            }

            .tile > svg {
                color: var(--accent);
            }

            .tile.off > svg {
                color: var(--warning);
            }

            .tile:hover:not(:disabled) {
                background: var(--menu-hover);
            }

            .tile:disabled {
                opacity: 0.5;
                cursor: default;
            }

            /* Call to a contact who appears offline: the glyph and word in
               the dim colour rather than faded, so both keep their contrast
               (RV18 M4), yet pressed (the confirm follows). */
            .tile.away,
            .tile.away > svg {
                color: var(--text-dim);
            }

            .tile.away:hover > svg {
                color: var(--accent);
            }

            /* Nothing can ring them: drawn as a disabled tile, still focusable for its reason. */
            .tile[aria-disabled='true'] {
                opacity: 0.5;
                cursor: default;
            }

            .tile .word {
                max-width: 100%;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            /* Five tiles (More beside Mute) in a phone's width: the words a
               size down, and smaller still where they need it (#fitWords). */
            .tiles {
                container-type: inline-size;
            }

            @container (max-width: 400px) {
                .tile {
                    padding-inline: 0;
                    font-size: 11px;
                }
            }

            /* The tiles a little closer where five share a phone's width. */
            @media (max-width: 440px) {
                .tiles {
                    gap: 5px;
                }
            }

            /* A word that does not fit even small (contact-info.ts
               #fitWords): on two lines rather than cut. */
            .tile .word.wrap {
                white-space: normal;
                overflow-wrap: anywhere;
                hyphens: auto;
                text-align: center;
                line-height: 1.15;
            }

            /* The gateway's "Not encrypted": on one line where the tile has
               room, else on its lines at its space, and never shrinking the
               other tiles' words. */
            .tile .word.long {
                overflow-wrap: break-word;
                hyphens: manual;
            }

            /* A fact: its dim caption over the value, a tool at the right. */
            .fact {
                display: flex;
                align-items: center;
                gap: 12px;
                min-height: 52px;
                padding: 10px 16px;
            }

            .fact .text {
                flex: 1 1 auto;
                min-width: 0;
                display: grid;
                gap: 2px;
            }

            .fact .value {
                overflow-wrap: anywhere;
                line-height: 1.35;
            }

            .fact .value.unset {
                color: var(--text-dim);
            }

            .fact .value.link {
                color: var(--accent-deep, var(--accent));
            }

            .fact .caption {
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .fact .tool {
                flex: 0 0 auto;
                color: var(--accent);
            }

            .fact .tool[aria-pressed='true'] {
                background: var(--menu-hover);
            }

            .fact .edit-row {
                display: flex;
                align-items: center;
                gap: 12px;
            }

            .fact input {
                width: 100%;
                min-width: 0;
                padding: 6px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            .copyable {
                display: block;
                padding: 0;
                text-align: left;
                font: inherit;
                color: inherit;
                cursor: copy;
            }

            .qr {
                justify-self: center;
                width: 220px;
                height: 220px;
                margin: 4px auto 12px;
                padding: 8px;
                border-radius: var(--radius-control);
                background: #ffffff;
                display: grid;
                place-items: center;
            }

            aim-qr-code {
                width: 204px;
                height: 204px;
            }

            /* "Devices": a line per device, as the chat header's devices
               popover draws them (views/device-rows.ts). */
            ul.devices {
                list-style: none;
                margin: 2px 0 0;
                padding: 0;
                display: grid;
                gap: 6px;
            }

            .presence-dot {
                display: inline-block;
                width: 8px;
                height: 8px;
                margin-right: 6px;
                border-radius: 50%;
                background: var(--positive);
                vertical-align: middle;
            }

            .presence-dot {
                background: var(--tone);
            }

            /* On the name line, after the name (the chat header's rule),
               taking no width of its own so the name stays centred. */
            .name > .presence-dot {
                margin: 0 -16px 0 8px;
                position: relative;
                top: -2px;
            }

            .name .rename > .presence-dot {
                flex: none;
                margin: 0;
            }

            /* The pencil's 30px on the left balances the pencil; with the dot
               after the name, its 8px and the gap too, so the name stays
               centred under the picture. */
            .name .rename--dot {
                padding-left: 44px;
            }

            /* The media rows are a card of their own, hidden with none. */
            aim-media-rows.card {
                display: block;
            }

            aim-media-rows.card[hidden] {
                display: none;
            }

            .row .glyph {
                flex: 0 0 auto;
                display: grid;
                place-items: center;
                color: var(--text-dim);
            }

            .row.danger .glyph {
                color: var(--negative);
            }

            .row .text.one {
                align-self: center;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** Drawn as the column beside the chat, not a dialog (`state/details.ts`). */
    @property({ type: Boolean, reflect: true }) inline = false;

    @property({ type: String }) acc = '';

    /** Whom the page is about: a bare JID, our own account's, or a private message's room/nick. */
    @property({ type: String }) jid = '';

    /** An occupant's room (its chat JID or bare JID), with `nick`. */
    @property({ type: String }) room = '';

    @property({ type: String }) nick = '';

    /** XEP-0421, from the message, when it carried one. */
    @property({ type: String }) occupantId = '';

    @state() private snapshot!: AppState;

    @state() private rev = 0;

    /** Their online resources, most available first (libtacky's `presence resources`). */
    @state() private devices: OnlineDevice[] = [];

    /** Their profile card (state/vcard-profiles.ts); null until answered. */
    private get vcard(): Profile | null {
        return this.acc && this.jid ? vcardProfiles(this.store).get(this.acc, this.jid) : null;
    }

    /** The nick they publish over PEP (XEP-0172), as libtacky has it; '' while unknown or unset. */
    @state() private pepNick = '';

    /** The address's QR code is out. */
    @state() private qr = false;

    /** Our own name is being edited: the text so far, else null. */
    @state() private editing: string | null = null;

    /** A contact's name is being edited in the head: the text so far, else null. */
    @state() private renaming: string | null = null;

    /** The occupant's room, followed while the page is up. */
    @state() private roomState: RoomState | null = null;

    @state() private wide = dialogLayout();

    #muc: MucRoom | null = null;
    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.snapshot = this.store.state;
        const bump = () => this.rev++;
        this.#off = [
            this.store.subscribe((s) => (this.snapshot = s)),
            this.store.settings.subscribe((key) => key === STATUS_DOTS && bump()),
            gateways(this.store).subscribe(bump),
            omemoChats(this.store).subscribe(bump),
            gatewayChats(this.store).subscribe(bump),
            matrixChats(this.store).subscribe(bump),
            deltaChat(this.store).subscribe(bump),
            lastActivity(this.store).subscribe(bump),
            botCommands(this.store).subscribe(bump),
            subscriptionRequests(this.store).subscribe(bump),
            blocking(this.store).subscribe(bump),
            // The chat's eyes switched here or in another window.
            readEyes(this.store).subscribe(bump),
            ownPresence(this.store).subscribe(bump),
            accountsState(this.store).subscribe(bump),
            covers(this.store).subscribe(bump),
            profileStyles(this.store).subscribe(bump),
            this.store.colors.subscribe(bump),
            peerPresence(this.store).subscribe(bump),
            mtproto(this.store).subscribe(bump),
            vcardProfiles(this.store).subscribe(() => {
                bump();
                // A gateway contact's @username (tackygram's NICKNAME): the chat list's search finds them by it (#61).
                const nick = this.vcard?.nickname ?? '';
                if (nick.startsWith('@') && this.kind !== 'self') chatActions(this.store).rememberUsername(this.jid, nick);
            }),
            this.store.onConnected((acc) => {
                if (acc !== this.acc) return;
                void this.#readDevices();
                this.#readVCard(true);
                void this.#readNick();
                if (this.kind === 'self') void profileVisibility(this.store, acc).read();
            }),
            // Their PEP nick moved (we advertise +notify, so contacts' come in): read the cache again.
            this.store.backend.on('nick', 'Changed', (args) => {
                if (String(args.acc ?? '') === this.acc && String(args.jid ?? '') === this.jid) void this.#readNick(false);
            }),
            // A device coming, going or changing its show redraws its line;
            // every presence wiped (a disconnect, and since libtacky 1.2.26 a
            // fresh session that could not resume) takes the devices with it,
            // each back as its presence comes.
            this.store.backend.on('presence', 'Changed', (args) => {
                if (String(args.acc ?? '') !== this.acc) return;
                if (String(args.action ?? '') === 'clear' || String(args.jid ?? '') === this.jid) void this.#readDevices();
            }),
        ];
        const narrow = typeof matchMedia === 'function' ? matchMedia(NARROW) : null;
        if (narrow?.addEventListener) {
            const follow = () => (this.wide = dialogLayout());
            narrow.addEventListener('change', follow);
            this.#off.push(() => narrow.removeEventListener('change', follow));
        }
        const kind = this.kind;
        if (kind === 'occupant') {
            const o = this.#occupantKey()!;
            this.#muc = new MucRoom(this.store, this.acc, o.room);
            this.roomState = this.#muc.state;
            this.#muc.subscribe((s) => (this.roomState = s));
            this.#muc.refresh();
            return;
        }
        if (kind === 'self') {
            const s = accountSettings(this.store, this.acc);
            this.#off.push(
                s.subscribe(bump),
                s.onSaved(() => (this.editing = null)),
                directoryListing(this.store, this.acc).subscribe(bump),
                // Whether there is a directory to be listed in (#44).
                directories(this.store).subscribe(bump),
                profileVisibility(this.store, this.acc).subscribe(bump),
            );
            directories(this.store).ensure(this.acc);
            void profileVisibility(this.store, this.acc).read();
            s.refresh();
            // Where we are signed in is aim-own-sessions' (own-sessions.ts), which reads it itself.
            this.#readVCard();
            return;
        }
        gateways(this.store).ensure(this.acc);
        blocking(this.store).ensure(this.acc);
        void this.#readDevices();
        this.#readVCard();
        void this.#readNick();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const fn of this.#off) fn();
        this.#off = [];
        this.#muc?.dispose();
        this.#muc = null;
        this.#tilesSeen?.disconnect();
        this.#tilesSeen = null;
        this.#tilesEl = null;
    }

    #tilesSeen: ResizeObserver | null = null;
    #tilesEl: Element | null = null;
    #tilesWidth = -1;

    override updated() {
        const tiles = this.renderRoot.querySelector('.tiles');
        if (tiles !== this.#tilesEl) {
            this.#tilesSeen?.disconnect();
            this.#tilesEl = tiles;
            this.#tilesSeen = tiles && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(([e]) => {
                      // Only a new width: a word put on two lines changes the height.
                      const w = Math.round(e?.contentRect.width ?? 0);
                      if (w === this.#tilesWidth) return;
                      this.#tilesWidth = w;
                      this.#fitWords();
                  }) : null;
            if (tiles) this.#tilesSeen?.observe(tiles);
        }
        this.#fitWords();
    }

    /**
     * The tiles' words whole in their tiles (five in a phone's width, and
     * "Шифрование" or "Krüpteerimine" longer than "Encryption"): all a
     * half pixel smaller at a time, down to 9px, while one does not fit;
     * and a word that still does not breaks onto a second line rather
     * than losing its end.
     */
    #fitWords() {
        // "Not encrypted" (a gateway's chat) wraps at its space where it does not fit, and shrinks no other.
        const words = [...this.renderRoot.querySelectorAll<HTMLElement>('.tiles .tile .word:not(.long)')];
        if (!words.length) return;
        for (const w of words) {
            w.style.fontSize = '';
            w.classList.remove('wrap');
        }
        const over = () => words.filter((w) => w.scrollWidth > w.clientWidth + 0.5);
        let size = parseFloat(getComputedStyle(words[0]!).fontSize) || 12;
        while (over().length && size > 9) {
            size -= 0.5;
            for (const w of words) w.style.fontSize = `${size}px`;
        }
        for (const w of over()) w.classList.add('wrap');
    }

    #occupantKey() {
        return occupantOf(this.jid, this.room, this.nick, this.snapshot?.chats ?? this.store.state.chats);
    }

    /** Which kind of person the page is about (see ContactKind). */
    get kind(): ContactKind {
        if (this.#occupantKey()) return 'occupant';
        if (this.acc && this.jid === this.acc) return 'self';
        const s = this.snapshot ?? this.store.state;
        const entry = s.chats.find((c) => sameChat(c, this.acc, this.jid));
        const item = s.roster.find((r) => r.jid === this.jid);
        return (entry ? entry.source === 'roster' : !!item) ? 'contact' : 'stranger';
    }

    /**
     * What they published about themselves (state/vcard-profiles.ts): their
     * vCard4 PEP item, else their vcard-temp; one that is not there is an
     * empty one, not an error. Read once per page; again on a new connection.
     */
    #readVCard(force = false) {
        if (!this.acc || !this.jid || this.kind === 'occupant') return;
        vcardProfiles(this.store).ensure(this.acc, this.jid, force);
    }

    /**
     * The nick they publish (XEP-0172): libtacky's cache (`nick get`, kept
     * from their PEP notifications), else asked of their PEP node once
     * (`nick fetch`) when `fetch` is set and nothing is cached. Not for an
     * occupant or ourselves, whose pages are drawn elsewhere.
     */
    async #readNick(fetch = true) {
        const kind = this.kind;
        if (!this.acc || !this.jid.includes('@') || kind === 'occupant' || kind === 'self') return;
        const args = { acc: this.acc, jid: this.jid };
        try {
            let nick = String((await this.store.backend.request<string>('nick', 'get', args)) ?? '');
            if (!nick && fetch) nick = String((await this.store.backend.request<string>('nick', 'fetch', args)) ?? '');
            this.pepNick = nick.trim();
        } catch {
            // Offline, or no PEP nick on their side: nothing to show.
        }
    }

    /** Their online resources and each one's device form (`presence resources`); a service has none. */
    async #readDevices() {
        if (!this.acc || !this.jid || !this.jid.includes('@')) return;
        try {
            const v = await this.store.backend.request<Record<string, JsonValue>>('presence', 'resources', {
                acc: this.acc,
                jid: this.jid,
            });
            this.devices = Object.entries(v ?? {})
                .map(([resource, p]) => {
                    const r = (p ?? {}) as {
                        client_form?: JsonValue;
                        client?: JsonValue;
                        show?: JsonValue;
                        status?: JsonValue;
                        idle_since?: JsonValue;
                    };
                    const client = r.client && typeof r.client === 'object' && !Array.isArray(r.client) ? r.client : {};
                    return {
                        resource,
                        form: String(r.client_form ?? ''),
                        client: typeof client.name === 'string' ? client.name : '',
                        show: String(r.show ?? ''),
                        status: String(r.status ?? ''),
                        idleSince: Number(r.idle_since ?? 0) || 0,
                    };
                })
                .sort(byDeviceUse);
        } catch {
            // Nothing answered: no "Devices" line.
        }
    }

    override render() {
        void this.rev;
        const kind = this.kind;
        const heading = kind === 'self' ? t('My profile') : kind === 'occupant' ? t('Room member') : t('Contact info');
        // A guest (state/guest.ts) sees who someone is and nothing to do with
        // them: no chat, call, contact request or block from an anonymous session.
        const body = isGuestAccount(this.acc)
            ? this.#guestView()
            : kind === 'occupant'
              ? this.#occupantPage()
              : kind === 'self'
                ? this.#selfPage()
                : this.#personPage(kind);
        const bare = this.wide || this.inline;
        // A person's profile style (state/profile-styles.ts): the page over
        // their wallpaper, in their accent.
        const look = kind === 'self' || kind === 'contact' ? this.#lookStyle(kind === 'self' ? this.acc : this.jid) : '';
        return html`<aim-sheet
            data-sheet="contact-info"
            heading=${heading}
            class=${this.wide && !this.inline ? 'dialog' : ''}
            ?bare=${bare}
            ?inline=${this.inline}
        >
            ${bare ? html`<div class="scroll"><div class="page ${look ? 'styled' : ''}" style=${look || nothing}>${body}</div></div>` : html`<div class="page ${look ? 'styled' : ''}" style=${look || nothing}>${body}</div>`}
        </aim-sheet>`;
    }

    // -- the kinds ----------------------------------------------------------

    /** A guest's view of anyone: the picture and the name, no actions. */
    #guestView() {
        const key = this.kind === 'occupant' ? this.#occupantKey() : null;
        const name = key?.nick || this.snapshot.chats.find((c) => c.jid === this.jid)?.name || this.jid;
        return this.#head(name, { text: '' }, key ? { jid: this.#muc?.occupantJid(key.nick) ?? '', nick: key.nick } : {});
    }

    /** A contact or a stranger, behind a gateway or not. */
    #personPage(kind: 'contact' | 'stranger') {
        const s = this.snapshot;
        const entry = s.chats.find((c) => sameChat(c, this.acc, this.jid)) ?? null;
        const item = s.roster.find((r) => r.jid === this.jid);
        const rosterName = entry?.name || item?.name || '';
        const v = this.vcard;
        const name = rosterName || v?.fn || v?.nickname || shortJid(this.jid);
        const via = gateways(this.store).ofPeer(this.acc, this.jid);
        const st = omemoChats(this.store).get(this.acc, this.jid);
        const off = st.known && !st.enabled;
        // Through a gateway: "Not encrypted", the hover naming the network, and the window says why there are no keys.
        const through = encryptionGateway(this.store, this.acc, this.jid);
        // A Matrix chat with Matrix's own encryption on: the closed padlock, "Via Matrix, end-to-end encrypted".
        const mxOn = matrixChats(this.store).entry(this.acc, this.jid)?.encrypted === true;
        // A Delta Chat contact: OpenPGP on this device, said by its state, not as the gateway's plain text.
        const pgp = deltaChat(this.store).pgpState(this.acc, this.jid);
        const tiles = [
            this.#tile('message', 'chatBubble', t('Open chat'), () => this.#message()),
            modules.calls &&
                this.#callTile(name),
            pgp
                ? this.#tile(`encryption openpgp ${pgp}`, pgp === 'none' ? 'lockOpen' : 'lock', pgpWord(pgp), () => this.#encryption(this.jid), {
                      off: pgp === 'none',
                      title: pgpWhy(pgp),
                      long: true,
                  })
                : through
                ? this.#tile('encryption gateway', mxOn ? 'lock' : 'lockOpen', mxOn ? matrixLine(through, true) : gatewayLine(), () => this.#encryption(this.jid), {
                      off: !mxOn,
                      title: mxOn ? matrixExplanation(through, true) : gatewayCardText(through),
                      long: true,
                  })
                : this.#tile('encryption', off ? 'lockOpen' : 'lock', t('Encryption'), () => this.#encryption(this.jid), { off }),
            // Mute is on More (the user, 2026-10-25: "move 'mute' to 'more'. so the 4 buttons remains").
            this.#moreTile(kind, entry, this.jid),
        ];
        const rename = kind === 'contact' ? { current: rosterName, fallback: v?.fn || v?.nickname || shortJid(this.jid) } : undefined;
        // A name its person chose and nobody vouched for: the address, whole, under it (state/stranger-name.ts).
        // A gateway stranger's hint is the network, which the picture's badge and the Network fact already say.
        const address = entry?.name && entry.name === name ? strangerHint(this.store, this.acc, entry).address : '';
        // A gateway's bot (a disco identity client/bot, state/bot-commands.ts): said under its name.
        const chips = botCommands(this.store).isBot(this.acc, this.jid) ? html`<div class="chips"><span class="chip bot">${t('Bot')}</span></div>` : undefined;
        return html`${this.#head(name, this.#peerLine(entry), { rename, address, chips })}
            ${this.#tiles(tiles)} ${!through && st.known && st.enabled ? this.#modernOnlyCard() : nothing}
            <section class="card info" aria-label=${t('Info')}>
                <div class="rows">
                    ${this.#addressFact(this.jid)} ${this.#nickFact(name, rosterName)} ${this.#vcardFacts(rosterName)} ${this.#devicesFact()}
                    ${via
                        ? this.#fact(t('{network} via {gateway}', { network: networkName(via.kind), gateway: via.jid }), t('Network'), 'network')
                        : nothing}
                    ${via
                        ? mtproto(this.store)
                              .elsewhere(this.acc, this.jid)
                              .map((c) => this.#fact(t('Telegram secret chat on {device}', { device: c.owner }), t('On another device of yours'), 'secret-elsewhere'))
                        : nothing}
                </div>
            </section>
            ${this.#sharingCard(kind, entry, via?.kind === 'matrix' ? networkName(via.kind) : '', rosterName)} ${this.#eyesCard()}
            ${this.#mediaCard(this.jid, name)} ${this.#lastCard(kind, name, entry)}`;
    }

    /** Oneself: the same head, tiles and facts, then the account's own cards. */
    #selfPage() {
        const acc = this.acc;
        const own = ownPresence(this.store);
        const name = own.name(acc) || shortJid(acc);
        const a = accountsState(this.store);
        const online = a.connState(acc) === 'connected';
        const line = online ? own.line(acc) : stateText(a.connState(acc), a.enabled(acc), a.known(acc), a.routeKind(acc));
        const tone = online ? presenceTone(own.of(acc).show) : '';
        const tiles = [
            this.#tile('message', 'chatBubble', t('Open chat'), () => this.#message()),
            this.#tile('encryption', 'lock', t('Encryption'), () => this.#encryption(acc)),
            this.#moreTile('self', null, acc),
        ];
        return html`${this.#head(name, { text: line, tone })}
            ${this.#tiles(tiles)}
            <section class="card info" aria-label=${t('Info')}>
                <div class="rows">${this.#addressFact(acc)} ${this.#ownNameFact()} ${this.#listingRows()}</div>
            </section>
            <aim-own-sessions .store=${this.store} acc=${acc}></aim-own-sessions>
            ${this.#ownProfileCard(name)}
            ${this.#mediaCard(acc, name)}`;
    }

    /**
     * Our own vCard (state/vcard-profiles.ts) as others see it, who may see
     * it, and Edit profile, which opens the editor (profile-editor.ts).
     */
    #ownProfileCard(shownName: string) {
        const v = this.vcard;
        const loading = !v && vcardProfiles(this.store).loading(this.acc, this.acc);
        const facts = v && hasProfile(v) ? this.#profileFacts(v, shownName) : nothing;
        const empty = !loading && !(v && hasProfile(v));
        return html`<section class="card info profile" aria-label=${t('Profile')}>
            <div class="rows">
                ${loading
                    ? html`<div class="fact vcard vcard-loading" role="status"><span class="text"><span class="caption">${t('Loading profile…')}</span></span></div>`
                    : facts}
                ${empty ? noteRow(t('Add an email, a phone, your work, where you are and more.'), { cls: 'profile-empty' }) : nothing}
                ${this.#visibilityRows()}
                ${actionRow({
                    title: t('Edit profile'),
                    cls: 'edit-profile',
                    disabled: loading,
                    onClick: () => this.store.ui.open('profile-edit', { acc: this.acc }),
                })}
            </div>
        </section>`;
    }

    /**
     * Who sees our profile (state/profile-visibility.ts): Contacts only,
     * Picture and nickname public, or Everyone, sent at once; greyed while
     * the account is offline or a choice is on its way, a refusal under it.
     * The one choice: the editor's vCard access follows it.
     */
    #visibilityRows() {
        const vis = profileVisibility(this.store, this.acc);
        const online = accountsState(this.store).connState(this.acc) === 'connected';
        const note = online ? visibilityNote(vis.level) : t('Connect the account to change who sees your profile.');
        return html`${choiceRow<Visibility | ''>({
            title: t('Who sees my profile'),
            name: 'profile-visibility',
            cls: 'profile-visibility',
            options: visibilityOptions(),
            value: vis.level,
            disabled: !online || vis.busy,
            onPick: (level) => {
                if (level) void vis.set(level);
            },
        })}
        ${note ? noteRow(note, { cls: 'profile-access' }) : nothing}
        ${vis.error ? noteRow(vis.error, { cls: 'visibility-error', error: true }) : nothing}`;
    }

    /**
     * Under our name: a phone number and a personal code, both optional, and
     * "Listed in the people directory", off by default, which publishes the
     * three to the server's directory (state/directory-listing.ts). The
     * switch moves when the directory has answered. Where the server has no
     * directory there are no fields and the switch is off and greyed with
     * the reason; while that is not known yet, greyed alone (#44, the user:
     * "do not allow the action when there is no directory").
     */
    #listingRows() {
        const d = directoryListing(this.store, this.acc);
        const l = d.listing;
        const domain = this.acc.slice(this.acc.indexOf('@') + 1);
        const has = directories(this.store).has(this.acc);
        if (has === false) {
            return toggleRow({
                title: t('Listed in the people directory'),
                subtitle: t('{domain} has no people directory.', { domain }),
                checked: false,
                disabled: true,
                cls: 'listed',
                onChange: () => undefined,
            });
        }
        const field = (id: 'phone' | 'code', caption: string, inputmode: string) =>
            this.#fact(
                html`<input
                    id=${`listing-${id}`}
                    type="text"
                    inputmode=${inputmode}
                    autocomplete="off"
                    spellcheck="false"
                    aria-label=${caption}
                    placeholder=${t('Optional')}
                    ?disabled=${d.busy}
                    .value=${l[id]}
                    @change=${(e: Event) => void d.setField(id, (e.target as HTMLInputElement).value)}
                />`,
                caption,
                `listing-field listing-${id}`,
            );
        return html`${field('phone', t('Phone number'), 'tel')} ${field('code', t('Personal code'), 'numeric')}
        ${toggleRow({
            title: t('Listed in the people directory'),
            subtitle: t('People on {domain} can find you by name, phone number or personal code.', { domain }),
            checked: l.listed,
            disabled: d.busy || has !== true,
            cls: 'listed',
            onChange: (on) => void d.setListed(on),
        })}
        ${d.error ? noteRow(d.error, { cls: 'listing-error', error: true }) : nothing}`;
    }

    /** Someone in a room: what the occupant list knows, and a private message. */
    #occupantPage() {
        const key = this.#occupantKey()!;
        const muc = this.#muc;
        const r = this.roomState;
        const all = r?.occupants ?? [];
        const o: Occupant | undefined =
            (this.occupantId && all.find((x) => x.occupant_id === this.occupantId)) || all.find((x) => x.nick === key.nick);
        const nick = o?.nick || key.nick;
        const self = !!r?.myNick && nick === r.myNick;
        const affiliation = affiliationLabel(o?.affiliation);
        const occupantId = o?.occupant_id || this.occupantId;
        const real = o?.jid ?? '';
        // A contact's show as their dot in the members reads it (#137, state/presence-dot.ts).
        const show = o ? occupantShow(this.store, this.acc, self ? '' : bareJid(real), o.show) : '';
        const line = o
            ? { text: o.status ? `${showLabel(show)} · ${statusText(o.status)}` : showLabel(show), dot: showTone(show) }
            : { text: t('Not in the room now.') };
        const chips = o
            ? html`<div class="chips">
                  <span class="chip role">${roleLabel(o.role)}</span>
                  ${affiliation ? html`<span class="chip affiliation">${affiliation}</span>` : nothing}
                  ${self ? html`<span class="chip">${t('You')}</span>` : nothing}
              </div>`
            : nothing;
        const pm = pmJid(muc?.room ?? key.room, nick);
        const pmChat = this.snapshot.chats.find((c) => c.jid === pm) ?? null;
        const hasPm = !!pmChat;
        const tiles = [
            !self && nick && this.#tile('message', 'chatBubble', t('Open chat'), () => this.#pm(nick)),
            this.#muteTile(pmChat),
        ];
        return html`${this.#head(nick, line, { jid: muc?.occupantJid(nick) ?? '', nick, chips })}
            ${this.#tiles(tiles)}
            ${real || occupantId
                ? html`<section class="card info" aria-label=${t('Info')}>
                      <div class="rows">
                          ${real ? this.#addressFact(real, 'real-jid') : nothing}
                          ${occupantId ? this.#fact(occupantId, t('Occupant id'), 'occupant-id') : nothing}
                      </div>
                  </section>`
                : nothing}
            ${hasPm ? this.#mediaCard(pm, nick) : nothing}`;
    }

    // -- the parts ----------------------------------------------------------

    /**
     * The picture, the name and the line under it. Ours takes a new
     * picture: a tap on it, or the chip's buttons (the account page's, as
     * it was).
     */
    #head(
        name: string,
        line: { text: string; tone?: string; dot?: string },
        who: { jid?: string; nick?: string; chips?: unknown; rename?: { current: string; fallback: string }; address?: string } = {},
    ) {
        const self = this.kind === 'self';
        // The presence dot on the name line, after the name, as the chat
        // header has it (the user, 2026-10-31: "the status circle ... should
        // be moved upstairs, to the nick line"); the line under it is words.
        const dot = line.dot ? html`<span class="presence-dot" style="--tone:${line.dot}" aria-hidden="true"></span>` : nothing;
        // A person's profile cover behind the picture, ours and a contact's
        // (state/covers.ts); their XEP-0392 colour while they have none.
        const banner = self || this.kind === 'contact' ? this.#cover(self ? this.acc : this.jid) : nothing;
        return html`<div class="head ${banner === nothing ? '' : 'with-cover'}">
            ${banner}
            ${self
                ? this.#ownPicture(name)
                : html`<div class="picture">
                      <aim-avatar .acc=${this.acc} .jid=${who.jid ?? this.jid} .nick=${who.nick ?? ''} .name=${name}></aim-avatar>
                  </div>`}
            ${who.rename ? this.#nameEditor(name, who.rename, dot) : html`<h2 class="name">${name}${dot}</h2>`}
            ${who.address
                ? html`<bdi class="line stranger-address" dir=${who.address.includes('@') ? 'ltr' : 'auto'} title=${t('The name is their own choice; the address is who they are')}
                      >${who.address}</bdi
                  >`
                : nothing}
            ${line.text
                ? html`<span class="line status-line ${line.tone ? `tone-${line.tone}` : ''}"
                      >${line.text}</span
                  >`
                : nothing}
            ${who.chips ?? nothing}
        </div>`;
    }

    /**
     * Their presence or last seen, as the chat header words it (state/idle.ts):
     * the header's own reading when it follows this peer (the open chat's,
     * state/peer-presence.ts), else the device used last, else the chat
     * row's show.
     */
    #peerLine(entry: ChatEntry | null): { text: string; tone: string; dot?: string } {
        const p = peerPresence(this.store).state;
        const tracked = p.acc === this.acc && p.jid === this.jid.toLowerCase();
        const best = this.devices[0];
        const show = tracked ? p.show : best ? best.show || 'available' : (entry?.presence ?? 'offline');
        const idle = tracked ? (p.resources.length ? p.idleSince : 0) || (entry?.idle_since ?? 0) : best ? (best.idleSince ?? 0) : (entry?.idle_since ?? 0);
        // The one status (libtacky's status module): the header's reading,
        // else the chat row's, else the device used last's own text.
        const status = tracked ? p.status : entry?.status || (best?.status ?? '');
        const now = Date.now();
        const gone = gatewaySeen(this.store, this.acc, this.jid, show, status, idle, now);
        // Their status after the presence dot, else their last seen, else
        // the state alone (state/idle.ts personLine).
        const line = personLine(show, status, idle, now, false, gone);
        // The dot on the name line is the online indicator, for every roster
        // contact (the chat header's rule, 2026-10-31); none on a gateway's last
        // seen, and none with Settings' "Show status dots" off.
        const dot = showStatusDots(this.store) && (line.dot || (entry?.source === 'roster' && !gone));
        return { text: line.text, tone: line.tone, ...(dot ? { dot: TONE_COLOUR[line.tone] ?? 'var(--text-dim)' } : {}) };
    }

    /** The page's style from a person's profile style: '' for none. */
    #lookStyle(jid: string): string {
        const ps = profileStyles(this.store);
        const look = ps.look(this.acc, jid);
        if (!look) return '';
        const wall = ps.wallpaper(this.acc, jid);
        const parts: string[] = [];
        if (wall) parts.push(`--page-wall:url("${wall}")`);
        if (/^#[0-9a-f]{6}$/.test(look.accent)) {
            for (const [k, v] of Object.entries(accentTokens(currentTheme(), look.accent))) if (!k.startsWith('--chat-')) parts.push(`${k}:${v}`);
        }
        return parts.join(';');
    }

    /** The cover band: the picture, else the colour. */
    #cover(jid: string) {
        const url = covers(this.store).url(this.acc, jid);
        const tint = this.store.colors.jid(jid);
        const style = [tint ? `--tint:${tint}` : '', url ? `--cover:url("${url}")` : ''].filter(Boolean).join(';');
        return html`<div class="cover ${url ? 'has-cover' : ''}" style=${style || nothing} aria-hidden="true"></div>`;
    }

    #ownPicture(name: string) {
        const s = accountSettings(this.store, this.acc);
        const busy = s.avatarBusy;
        const hasAvatar = this.store.avatars.hashFor(this.acc, this.acc) !== '';
        return html`<div class="picture own ${busy ? 'busy' : ''}">
                <button class="tap" type="button" title=${t('Choose a picture')} aria-label=${t('Choose a picture')} ?disabled=${busy} @click=${this.#choose}>
                    <aim-avatar .acc=${this.acc} .jid=${this.acc} .name=${name}></aim-avatar>
                </button>
                ${busy
                    ? nothing
                    : html`<div class="chip-bar">
                          <button type="button" class="set-avatar" title=${t('Choose a picture')} @click=${this.#choose}>
                              ${icon('image', 18)}<span class="sr-only">${t('Choose a picture')}</span>
                          </button>
                          ${hasAvatar
                              ? html`<button type="button" class="remove-avatar" title=${t('Remove the picture')} @click=${() => s.clearAvatar()}>
                                    ${icon('close', 18)}<span class="sr-only">${t('Remove the picture')}</span>
                                </button>`
                              : nothing}
                      </div>`}
                <input
                    class="sr-only"
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    tabindex="-1"
                    aria-hidden="true"
                    @change=${this.#picked}
                />
            </div>
            ${s.avatarStatus
                ? html`<p class="avatar-status ${s.avatarError ? 'error' : ''}" role="status">${s.avatarStatus}</p>`
                : nothing}`;
    }

    #choose() {
        this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')?.click();
    }

    async #picked(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        const s = accountSettings(this.store, this.acc);
        try {
            s.publishAvatar(await encodeAvatar(file));
        } catch (err) {
            s.avatarUnreadable(err instanceof Error ? err.message : '');
        }
    }

    #tiles(tiles: unknown[]) {
        const shown = tiles.filter(Boolean);
        return shown.length ? html`<div class="tiles">${shown}</div>` : nothing;
    }

    /**
     * Call: pressed where they can take one; drawn inactive but still pressed
     * where they appear offline (the call is placed after a confirm,
     * store.startCall -- the user, 2026-11-20: "I can't call that appears
     * offline, however I should be able to call with confirmation"); greyed
     * and dead where nothing can ring them (state/call-reach.ts).
     */
    #callTile(name: string) {
        const reach = this.store.peerReach(this.acc, this.jid);
        if (reach === 'offline') return this.#tile('call away', 'call', t('Call'), () => this.#call(), { title: offlineCallTitle(name), described: true });
        if (reach === 'no') {
            // Inactive, yet focusable: the reason is its description and a press says it (RV18 M4).
            const why = t('This contact cannot take a call right now.');
            return this.#tile('call', 'call', t('Call'), () => this.store.ui.toast(why), { inactive: true, title: why, described: true });
        }
        return this.#tile('call', 'call', t('Call'), () => this.#call());
    }

    #tile(
        cls: string,
        glyph: IconName,
        word: string,
        run: (e: Event) => void,
        o: { disabled?: boolean; inactive?: boolean; off?: boolean; title?: string; long?: boolean; described?: boolean } = {},
    ) {
        const id = o.described && o.title ? `tile-why-${cls.split(' ')[0]}` : '';
        return html`<button
                type="button"
                class="tile ${cls} ${o.off ? 'off' : ''}"
                title=${o.title ?? nothing}
                aria-disabled=${o.inactive ? 'true' : nothing}
                aria-describedby=${id || nothing}
                ?disabled=${o.disabled}
                @click=${run}
            >
                ${icon(glyph, 22)}<span class="word ${o.long ? 'long wrap' : ''}">${word}</span></button
            >${id ? html`<span id=${id} class="sr-only">${o.title}</span>` : nothing}`;
    }

    /**
     * Mute or Unmute, the chat menus' entry (quiet-actions.ts `muteEntry`):
     * Mute opens the sheet of durations as Mute… does, Unmute is at once;
     * no tile without a chat to mute.
     */
    #muteTile(chat: ChatEntry | null) {
        if (!chat) return false;
        const muted = isMutedByUser(chat);
        const entry = muteEntry(this.acc, chat, this.store);
        return this.#tile(muted ? 'unmute' : 'mute', muted ? 'notifications' : 'notificationsOff', muted ? tc('chat notifications', 'Unmute') : tc('chat notifications', 'Mute'), () => entry.run());
    }

    /**
     * The name in the head as a button that renames them in place (a
     * contact's, the roster's name), and the field while it does. The pencil
     * shows on hover and focus. Saving sends `roster item` with the name, as
     * Rename… on the chat list does; an empty one sends it blank, which drops
     * our name for them and the page falls back to theirs (`fallback`, the
     * field's placeholder).
     */
    #nameEditor(name: string, r: { current: string; fallback: string }, dot: unknown = nothing) {
        if (this.renaming === null) {
            return html`<h2 class="name">
                <button
                    type="button"
                    class="rename ${dot === nothing ? '' : 'rename--dot'}"
                    title=${t('Rename')}
                    @click=${() => this.#startRename(r.current)}
                    @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'F2') {
                            e.preventDefault();
                            this.#startRename(r.current);
                        }
                    }}
                >
                    <span class="name-text">${name}</span>${dot}<span class="pencil-mark" aria-hidden="true">${icon('edit', 16)}</span>
                </button>
            </h2>`;
        }
        return html`<input
            class="name-input"
            type="text"
            autocomplete="off"
            spellcheck="false"
            aria-label=${t('Name')}
            placeholder=${r.fallback}
            .value=${this.renaming}
            @input=${(e: Event) => (this.renaming = (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.#saveRename(r.current);
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.#endRename();
                }
            }}
            @blur=${() => this.#saveRename(r.current)}
        />`;
    }

    #startRename(current: string) {
        this.renaming = current;
        void this.updateComplete.then(() => {
            const input = this.renderRoot.querySelector<HTMLInputElement>('.name-input');
            input?.focus();
            input?.select();
        });
    }

    /** The name back as a button, focus on it again. */
    #endRename() {
        this.renaming = null;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>('.head .rename')?.focus());
    }

    /** Write the name when it changed; a blur after Enter or Escape finds nothing to do. */
    #saveRename(current: string) {
        if (this.renaming === null) return;
        const text = this.renaming.trim();
        if (text !== current) chatActions(this.store).renameContact(this.acc, this.jid, text);
        this.#endRename();
    }

    /** More: the menu of what else there is to do; no tile when there is nothing. */
    #moreTile(kind: ContactKind, chat: ChatEntry | null, address: string) {
        const ctx = { acc: this.acc, jid: this.jid, chat, kind, address };
        if (!menuItems('contact-info', ctx, this.store).length) return false;
        return this.#tile('more', 'moreHoriz', t('More'), (e) => {
            const at = below(e.currentTarget as Element);
            this.store.ui.menu({ ...at, items: menuItems('contact-info', ctx, this.store) });
        });
    }

    /** A caption over its value. */
    #fact(value: unknown, caption: string, cls: string, tool: unknown = nothing) {
        return html`<div class="fact ${cls}">
            <span class="text">
                <span class="caption">${caption}</span>
                <span class="value">${value}</span>
            </span>
            ${tool}
        </div>`;
    }

    /** The address, copied on a tap or by the copy tool beside it, with its QR code (`xmpp:` URI) behind the tool at the right. */
    #addressFact(address: string, cls = 'address') {
        const copy = () => void this.store.ui.copy(address, t('Address copied'));
        const value = html`<button type="button" class="copyable jid" title=${t('Copy address')} @click=${copy}>${shownJid(address)}</button>`;
        const tool = html`<button type="button" class="tool copy-address" title=${t('Copy address')} @click=${copy}>
                ${icon('contentCopy', 20)}<span class="sr-only">${t('Copy address')}</span>
            </button>
            <button
            type="button"
            class="tool qr-toggle"
            title=${t('QR code')}
            aria-pressed=${this.qr ? 'true' : 'false'}
            @click=${() => (this.qr = !this.qr)}
        >
            ${icon('qrCode', 20)}<span class="sr-only">${t('QR code')}</span>
        </button>`;
        return html`${this.#fact(value, t('XMPP address'), cls, tool)}
        ${this.qr ? html`<div class="qr"><aim-qr-code .value=${`xmpp:${address}`}></aim-qr-code></div>` : nothing}`;
    }

    /** Our own name, as others see it, with the pencil that edits it (saved as the account page saved it). */
    #ownNameFact() {
        const s = accountSettings(this.store, this.acc);
        const editing = this.editing !== null;
        const value = editing
            ? html`<input
                  id="nick"
                  aria-label=${t('Your name')}
                  placeholder=${t('Your name')}
                  .value=${this.editing ?? ''}
                  @input=${(e: Event) => (this.editing = (e.target as HTMLInputElement).value)}
                  @keydown=${(e: KeyboardEvent) => {
                      if (e.key === 'Enter') this.#saveNick();
                      else if (e.key === 'Escape') {
                          e.stopPropagation();
                          this.editing = null;
                      }
                  }}
              />`
            : html`<span class="nick-text ${s.nick ? '' : 'unset'}">${s.nick || t('Not set')}</span>`;
        const tool = html`<button
            type="button"
            class="tool pencil"
            title=${t('Edit your name')}
            aria-pressed=${editing ? 'true' : 'false'}
            @click=${() => (editing ? this.#saveNick() : this.#editNick())}
        >
            ${icon(editing ? 'check' : 'edit', 20)}<span class="sr-only">${t('Edit your name')}</span>
        </button>`;
        // Editing, the check stands in the field's row, level with it, not centred on caption and field together (#165).
        if (editing) return this.#fact(html`<span class="edit-row">${value}${tool}</span>`, s.status || t('Your name, as others see it.'), 'own-name editing');
        return this.#fact(value, t('Your name, as others see it.'), 'own-name', tool);
    }

    #editNick() {
        this.editing = accountSettings(this.store, this.acc).nick;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('#nick')?.focus());
    }

    #saveNick() {
        const s = accountSettings(this.store, this.acc);
        const nick = (this.editing ?? '').trim();
        if (nick === s.nick) {
            this.editing = null;
            return;
        }
        s.save(s.password, nick, s.websocketUrl, s.host, s.port, s.directTls);
    }

    /**
     * The nick they publish over PEP (XEP-0172), read only, when it is not
     * a name the page already shows: the one under the picture, the
     * roster's, or one of the vCard's.
     */
    #nickFact(shown: string, rosterName: string) {
        const nick = this.pepNick;
        const v = this.vcard;
        if (!nick || [shown, rosterName, v?.fn, v?.given, v?.family, v?.nickname].includes(nick)) return nothing;
        return this.#fact(nick, t('Nickname'), 'pep-nick');
    }

    /**
     * What they say of themselves (their vCard, state/vcard-profiles.ts),
     * each fact only where the card has it: the full, given and family
     * names and the nickname when not the name shown already, pronouns,
     * About, every phone (a tel: link, and copied by the tool beside it),
     * email and website (links that ask first, as a message's do), other
     * chat addresses, the organisation and the job, the place, the
     * birthday in the reader's words, and the time it is where they are.
     * While the card is read for the first time, one quiet line says so.
     */
    #vcardFacts(rosterName: string) {
        const v = this.vcard;
        if (!v) {
            return vcardProfiles(this.store).loading(this.acc, this.jid)
                ? html`<div class="fact vcard vcard-loading" role="status"><span class="text"><span class="caption">${t('Loading profile…')}</span></span></div>`
                : nothing;
        }
        return this.#profileFacts(v, rosterName);
    }

    /** A profile's facts, for #vcardFacts and our own page. */
    #profileFacts(v: Profile, shownName: string) {
        // A nickname that is an @username (a gateway's contact) is said to be one.
        const username = v.nickname.startsWith('@');
        const facts: Array<[string, string, string]> = [
            [t('Full name'), v.fn, 'fn'],
            [t('Given name'), v.given, 'given'],
            [t('Family name'), v.family, 'family'],
            [username ? t('Username') : t('Nickname'), v.nickname, username ? 'username' : 'nickname'],
        ].filter((f): f is [string, string, string] => f[1] !== '' && f[1] !== shownName);
        const org = orgLine(v);
        const job = jobLine(v);
        const place = placeLine(v);
        const time = localTime(v.tz, Date.now(), formatLocale());
        return html`${facts.map(([label, value, cls]) => this.#fact(value, label, `vcard vcard-${cls}`))}
        ${v.pronouns ? this.#fact(v.pronouns, t('Pronouns'), 'vcard vcard-pronouns') : nothing}
        ${v.note ? this.#fact(html`<span class="about">${linkify(v.note)}</span>`, t('About'), 'vcard vcard-desc') : nothing}
        ${v.tel.map((n) => {
            const href = telHref(n);
            const copy = html`<button type="button" class="tool copy-tel" title=${t('Copy')} @click=${() => void this.store.ui.copy(n)}>
                ${icon('contentCopy', 20)}<span class="sr-only">${t('Copy')}</span>
            </button>`;
            return this.#fact(
                href
                    ? html`<a class="link tel" href=${href} title=${t('Call {number}', { number: n })} data-ask="">${n}</a>`
                    : html`<button type="button" class="copyable tel" title=${t('Copy')} @click=${() => void this.store.ui.copy(n)}>${n}</button>`,
                t('Phone'),
                'vcard vcard-tel',
                copy,
            );
        })}
        ${v.email.map((a) => {
            const href = mailHref(a);
            return this.#fact(href ? link(a, { href, kind: 'mailto' }) : a, t('Email'), 'vcard vcard-email');
        })}
        ${v.url.map((u) => {
            const href = webHref(u);
            return this.#fact(href ? link(u, { href, kind: 'web' }) : u, t('Website'), 'vcard vcard-url');
        })}
        ${v.impp.map((u) => this.#fact(linkify(u), t('Chat address'), 'vcard vcard-impp'))}
        ${org ? this.#fact(org, t('Organisation'), 'vcard vcard-org') : nothing}
        ${job ? this.#fact(job, t('Job title'), 'vcard vcard-title') : nothing}
        ${place ? this.#fact(place, t('Location'), 'vcard vcard-place') : nothing}
        ${v.bday ? this.#fact(birthday(v.bday), t('Birthday'), 'vcard vcard-bday') : nothing}
        ${time ? this.#localTimeFact(v.tz, time) : nothing}`;
    }

    /**
     * Their local time, one plain row as Mattermost's profile popover has
     * it (the user, 2026-11-19): "Local time (EEST)" over "10:51 PM (2 hr
     * ahead)", the difference left out when the clocks agree; no row at all
     * while their time is unknown.
     */
    #localTimeFact(tz: string, time: string) {
        const now = Date.now();
        const zone = zoneName(tz, now);
        const ahead = minutesAhead(tz, now);
        let diff = '';
        if (ahead) {
            const hours = new Intl.NumberFormat(formatLocale(), { style: 'unit', unit: 'hour', unitDisplay: 'short', maximumFractionDigits: 2 }).format(Math.abs(ahead) / 60);
            diff = ahead > 0 ? t('({hours} ahead)', { hours }) : t('({hours} behind)', { hours });
        }
        return this.#fact(
            html`<span class="local-time">${time}${diff ? html` <span class="diff">${diff}</span>` : nothing}</span>`,
            zone ? t('Local time ({zone})', { zone }) : t('Local time'),
            'vcard vcard-tz',
        );
    }

    #devicesFact() {
        if (!this.devices.length) return nothing;
        return this.#fact(
            html`<ul class="devices">
                ${this.devices.map((d) => html`<li class="res" title=${d.resource || nothing}>${deviceRow(this.store, this.acc, this.jid, d)}</li>`)}
            </ul>`,
            t('Devices'),
            'devices',
        );
    }

    /**
     * What each of you sees of the other's status (RFC 6121), as two
     * switches for a contact: "See their status" (`roster subscribe`; off,
     * `unsubscribe`: a request withdrawn at once, a granted one after a
     * confirm) and "Allow them to see my status" (`approve` their waiting
     * request, or `preapprove` ahead of one where the server allows it;
     * off, `deny`, after a confirm). Someone never added is offered the
     * contact request (`roster add`) and, when they ask, sharing ours. A
     * Matrix peer is told why there is nothing: the gateway grants no
     * presence either way (matrix.tcl).
     */
    /**
     * The chat's OMEMO mode as one switch, "Only devices with modern
     * encryption" (views/modern-only.ts), under the tiles, the Encryption
     * tile's, while the chat goes out encrypted with OMEMO; not through a gateway, which
     * reads what it passes on, nor for a secret chat, whose page is its peer's.
     */
    #modernOnlyCard() {
        return card({ title: t('Encryption'), cls: 'modern-only-card', bare: true }, [modernOnlyRow(this.store, this.acc, this.jid, false)]);
    }

    /**
     * "Show who read" (state/read-eyes.ts): the eye under each of our
     * messages they read, on unless turned off here, for this chat alone
     * (the user, 2026-11-18); a room's is in its details.
     */
    #eyesCard() {
        const eyes = readEyes(this.store);
        return card({ title: t('Show who read'), cls: 'eyes-card', bare: true }, [
            toggleRow({
                title: t('Show who read'),
                checked: eyes.shown(this.acc, this.jid),
                cls: 'eyes-switch',
                onChange: (on) => eyes.set(this.acc, this.jid, on),
            }),
        ]);
    }

    #sharingCard(kind: 'contact' | 'stranger', entry: ChatEntry | null, matrix: string, rosterName: string) {
        if (!this.jid.includes('@')) return nothing;
        const title = kind === 'contact' ? t('In your contacts') : t('Not in your contacts');
        if (matrix) {
            return card({ title, cls: 'sharing' }, [
                noteRow(t('Messages travel through the {network} gateway, which shares no status either way.', { network: matrix }), { cls: 'matrix' }),
            ]);
        }
        const item = this.snapshot.roster.find((r) => r.jid === this.jid);
        const subscription = entry?.subscription ?? item?.subscription ?? '';
        const ask = entry?.ask ?? item?.ask ?? '';
        const approved = asFlag(entry?.approved ?? item?.approved);
        const requests = subscriptionRequests(this.store);
        const theyAsk = requests.pending(this.acc, this.jid);
        const seeTheirs = subscription === 'to' || subscription === 'both';
        const shareMine = subscription === 'from' || subscription === 'both';
        const asking = ask === 'subscribe' && !seeTheirs;
        const who = rosterName || shownJid(this.jid);
        const shareSub =
            theyAsk && !shareMine
                ? t('They ask to see your status.')
                : approved && !shareMine
                  ? t('They will see your status as soon as they ask.')
                  : undefined;
        if (kind === 'stranger') {
            return card({ title, cls: 'sharing', desc: t('You have a conversation with them but have never added them.') }, [
                asking
                    ? noteRow(t('Request sent'), { cls: 'sent' })
                    : actionRow({
                          title: t('Send contact request'),
                          cls: 'ask',
                          // Their own name is offered, never copied unasked (state/contact-name.ts).
                          onClick: () => void addContactNamed(this.store, { acc: this.acc, jid: this.jid, name: rosterName }),
                      }),
                theyAsk && !shareMine
                    ? toggleRow({
                          title: t('Allow them to see my status'),
                          subtitle: shareSub,
                          checked: false,
                          cls: 'share',
                          onChange: () => requests.share(this.acc, this.jid),
                      })
                    : nothing,
            ]);
        }
        return card({ title, cls: 'sharing', desc: sharingNote(subscription, ask) }, [
            toggleRow({
                title: t('See their status'),
                subtitle: asking ? t('Request sent') : undefined,
                checked: seeTheirs || asking,
                cls: 'see-theirs',
                onChange: (on) => {
                    if (on) this.#roster('subscribe');
                    else if (asking) this.#roster('unsubscribe');
                    else void this.#stopSeeing(who);
                },
            }),
            toggleRow({
                title: t('Allow them to see my status'),
                subtitle: shareSub,
                checked: shareMine || approved,
                cls: 'share',
                onChange: (on) => {
                    if (!on) void this.#stopSharing(who);
                    else if (theyAsk) requests.share(this.acc, this.jid);
                    else void this.#preapprove();
                },
            }),
        ]);
    }

    /** `roster subscribe` asks to see theirs (RFC 6121 3.1); `unsubscribe` withdraws it or stops seeing it (3.3); `deny` stops sharing ours (3.2, 3.4). */
    #roster(verb: 'subscribe' | 'unsubscribe' | 'deny') {
        this.store.backend.notify('roster', verb, { acc: this.acc, jid: this.jid });
    }

    /** Approve ahead of their asking (RFC 6121 3.4); a server without pre-approval says so in a toast. */
    async #preapprove() {
        try {
            await this.store.backend.request('roster', 'preapprove', { acc: this.acc, jid: this.jid });
        } catch {
            this.store.ui.toast(t('Your server shares your status only once they ask. Ask to see theirs first.'));
        }
    }

    async #stopSeeing(who: string) {
        const ok = await this.store.ui.confirm({
            title: t('Stop seeing their status?'),
            text: t('You will no longer see when {name} is online. You can ask again later.', { name: who }),
            confirm: t('Stop seeing'),
            danger: true,
            safeFocus: true,
        });
        if (ok) this.#roster('unsubscribe');
        else this.rev++;
    }

    async #stopSharing(who: string) {
        const ok = await this.store.ui.confirm({
            title: t('Stop sharing your status?'),
            text: t('{name} will no longer see when you are online. They can ask again later.', { name: who }),
            confirm: t('Stop sharing'),
            danger: true,
            safeFocus: true,
        });
        if (ok) this.#roster('deny');
        else this.rev++;
    }

    /** The chat's media as a card of rows, which hides itself while there is none (media-browser.ts). */
    #mediaCard(chat: string, name: string) {
        return html`<aim-media-rows class="card media" .store=${this.store} .acc=${this.acc} .jid=${chat} .name=${name}></aim-media-rows>`;
    }

    /**
     * Commands… (XEP-0050, where one of their resources offers some), Remove
     * contact (a contact's only) and Block or Unblock (where the server
     * blocks), last, as Telegram ends its page.
     */
    #lastCard(kind: 'contact' | 'stranger', name: string, entry: ChatEntry | null) {
        const b = blocking(this.store);
        const rows = [];
        if (offersCommands(this.store, this.acc, this.jid)) {
            rows.push(
                this.#glyphRow('terminal', t('Commands'), 'commands', () => this.store.ui.open('adhoc', { acc: this.acc, jid: this.jid, name: entry?.name || shownJid(this.jid) }), false),
            );
        }
        if (kind === 'contact') {
            rows.push(this.#glyphRow('personRemove', t('Remove contact…'), 'remove-contact', () => void this.#removeContact(), false));
        }
        if (b.supported(this.acc)) {
            rows.push(
                b.isBlocked(this.acc, this.jid)
                    ? this.#glyphRow('block', t('Unblock'), 'unblock', () => b.unblock(this.acc, this.jid), false)
                    : this.#glyphRow('block', t('Block…'), 'block-contact', () => void confirmBlock(this.store, this.acc, this.jid, name), true),
            );
        }
        if (!rows.length) return nothing;
        return html`<section class="card last"><div class="rows">${rows}</div></section>`;
    }

    #glyphRow(glyph: IconName, title: string, cls: string, onClick: () => void, danger: boolean) {
        return html`<button type="button" class="row action ${cls} ${danger ? 'danger' : ''}" @click=${onClick}>
            <span class="glyph">${icon(glyph, 20)}</span>
            <span class="text one"><span class="title">${title}</span></span>
        </button>`;
    }

    async #removeContact() {
        const ok = await this.store.ui.confirm({
            title: t('Remove contact'),
            text: t('Remove {jid} from your contacts?', { jid: this.jid }),
            confirm: t('Remove'),
            danger: true,
        });
        if (ok) chatActions(this.store).removeContact(this.acc, this.jid);
    }

    // -- what the tiles do --------------------------------------------------

    /** The chat with them, or with ourselves for oneself; the sheet goes. */
    #message() {
        this.#close();
        void this.store.openChat(this.jid, this.acc);
    }

    #call() {
        this.#close();
        this.store.startCall(this.jid);
    }

    /** The sheet goes when a tile takes the reader elsewhere; beside the chat there is none to close. */
    #close() {
        this.store.ui.closeKind('contact-info');
    }

    #encryption(jid: string) {
        this.store.ui.open('encryption-info', { acc: this.acc, jid });
    }

    /** Off to the private chat with them; the sheet goes, as the occupant list does. */
    #pm(nick: string) {
        this.#close();
        const key = this.#occupantKey()!;
        void openPm(this.store, this.acc, this.#muc?.room ?? key.room, nick);
    }
}

/** A roster flag as the wire may spell it: true, 1 or "1". */
function asFlag(v: unknown): boolean {
    return v === true || v === 1 || v === '1';
}

/** `{acc, jid}` for anyone (our own account's JID for ourselves), or `{acc, room, nick, occupantId}` for a room's member. */
// A sheet, or the details column's page for the open chat (state/details.ts, views/attached-columns.ts).
registerDialog('contact-info', CONTACT_INFO_META, (props, { store, mode, subject }) => {
    const acc = subject?.acc ?? String(props.acc ?? store.state.activeAccount);
    return html`<aim-contact-info
        ?inline=${mode === 'attached'}
        .store=${store}
        .acc=${acc}
        .jid=${subject?.jid ?? String(props.jid ?? '')}
        .room=${String(props.room ?? '')}
        .nick=${String(props.nick ?? '')}
        .occupantId=${String(props.occupantId ?? '')}
    ></aim-contact-info>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-contact-info': AimContactInfo;
    }
}

/*
 * Share contact… (https://ns.another.im/contact/0): their card into a chat picked in
 * the share sheet (sheets/share-contact.ts), for a contact or a stranger
 * with an address.
 */
contribute('contact-info', 105, ({ acc, jid, kind, chat, address }, store) =>
    (kind === 'contact' || kind === 'stranger') && address.includes('@')
        ? [
              {
                  label: t('Share contact…'),
                  icon: 'share' as const,
                  run: () => store.ui.open('share-contact', { acc, contact: jid, name: chat?.name || store.state.roster.find((r) => r.jid === jid)?.name || '' }),
              },
          ]
        : [],
);

/*
 * "Auto-download their files" for a stranger or a contact who is not a
 * mutual one (views/trust-sender.ts): their files come by themselves as a
 * mutual contact's do.
 */
contribute('contact-info', 102, ({ acc, jid, kind }, store) =>
    kind === 'contact' || kind === 'stranger' ? [autoDownloadItem(store, acc, { jid })] : [],
);

/*
 * A gateway's contact's own commands (tackygram 0.3.5: Block, Unblock,
 * Refresh profile; a bot's Restart, Stop and block), on its page's More,
 * each run in the ad-hoc runner (command-sheet.ts) straight into its node.
 * A bot's /commands are the composer's, not these.
 */
contribute('contact-info', 95, ({ acc, jid, kind, chat }, store) =>
    kind === 'contact' || kind === 'stranger'
        ? botCommands(store)
              .others(acc, jid)
              .map((c, i) => ({
                  label: c.name,
                  icon: 'terminal' as const,
                  separator: i === 0,
                  run: () => store.ui.open('adhoc', { acc, jid, name: chat?.name || shownJid(jid), node: c.node, target: c.jid, commandName: c.name }),
              }))
        : [],
);
