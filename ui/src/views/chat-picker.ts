import { buildProtocols } from '../state/build-protocols.js';
import { chatNameOf } from '../state/person-name.js';
import { withheldNow, withheldText } from '../state/mux-rights.js';
import { matrixE2eEnabled } from '../state/preferences.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import { chatAcc, roomOf, type ChatEntry, type GatewayResolution, type RosterItem } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { AddressResolver, gateways, resolutionText, startResolved, type ResolveState } from '../state/gateways.js';
import { byPin, inRoom, isActive } from '../state/chat-actions.js';
import { bookmarks, openRoom, roomRow } from '../state/bookmarks.js';
import { isPm } from '../state/muc-pm.js';
import { isSelfChat, selfEntry, selfMark, selfTitle } from '../state/self-chat.js';
import { registerDialog } from './sheets/registry.js';
import type { DialogMeta } from '../state/dialogs.js';
import { onStatusDots, presenceDot, type DotSource } from '../state/presence-dot.js';
import { networkBadges } from '../state/network-badge.js';
import { shareIn, shareInto } from '../state/share-in.js';
import { confirmPlainForward, forwardWithComment, plainForwardAsked, plainTargets, type ForwardPreview } from '../state/forward.js';
import { drafts } from '../state/drafts.js';
import { isMtproto } from '../state/mtproto.js';
import { sharedStyles } from './shared-styles.js';
import { check, ui } from './primitives.js';
import { listEmpty, listRow, listStyles, searchField } from './list-row.js';
import { icon } from './icon.js';
import { shortJid } from './format.js';
import { bareJid, plausibleDomain, plausiblePeer } from './jid.js';
import { sameJid, shownJid } from '../protocol/jid.js';
import { MucRoom } from '../state/muc-room.js';
import type { Mux } from '../state/mux.js';
import { gatewayContacts, type GatewayContact, type GatewayHits } from '../state/gateway-contacts.js';
import { networkName } from '../state/gateways.js';
import { accountsState } from '../state/accounts.js';
import './sheet.js';
import './account-select.js';
import { isSecret } from '../state/secret-chat.js';
import { byShownName, matchesQuery } from '../state/order.js';

/**
 * Which strip a row sits under. Forward and Share: an existing chat, or a
 * roster contact with no chat yet. New chat: a contact, a bookmarked room,
 * or another chat with someone in neither the roster nor the bookmarks.
 */
type Section = 'chats' | 'contacts' | 'rooms' | 'others' | 'addresses' | 'gateway';

/** One row of the list: a chat, or a contact who has no chat yet. */
interface Row {
    acc: string;
    jid: string;
    name: string;
    sub: string;
    groupchat: boolean;
    self: boolean;
    section: Section;
    /** Not a target: a forward reaches only the message's own account. */
    disabled: boolean;
    /** A person's presence as their chat row holds it, for the dot on their avatar (state/presence-dot.ts); null for a room or no row. */
    presence: DotSource | null;
    /** A chat a gateway lists (section `gateway`): its network's kind, `telegram`. */
    network?: string;
}

/** What the picker has chosen: a row, or the typed address (New chat), `via` a gateway's JID for it. */
type Choice = { kind: 'row'; acc: string; jid: string } | { kind: 'address'; via?: string } | null;

/** A resolution's words, with its network's glyph where we draw one. */
function verdictWords(r: GatewayResolution) {
    const glyph = r.kind === 'telegram' || r.kind === 'sip' || r.kind === 'matrix' ? icon(r.kind, 14) : nothing;
    return html`${glyph}<span>${resolutionText(r)}</span>`;
}

/**
 * Text that could be an address rather than a name to search for: a JID, an
 * `@name` or `#name` some gateway might know, a phone number -- whatever
 * `gateway resolve` might make something of, or a bare domain (a bot, a
 * component, a gateway: `bot.example.org`). The verdict
 * is the resolver's; this only decides whether to ask.
 */
export function addressShaped(text: string): boolean {
    const s = text.trim();
    if (!s) return false;
    return /^[@#!+]/.test(s) || s.includes('@') || /^[\d\s().-]{3,}$/.test(s) || plausibleDomain(bareJid(s));
}

/** The `data-sheet` hook of each mode's sheet: the dialog kind it is opened as (registerDialog below). */

const PICKER_SHEET: Record<AimChatPicker['mode'], string> = { forward: 'forward', 'new-chat': 'new-chat', share: 'share-to', invite: 'muc-invite' };

/**
 * The chat picker: one full-height sheet for "Forward to", "New chat" and
 * "Share to…" (`ChatPicker.qml`). A search field, the account selector in
 * the header (account-select.ts, with more than one account), and the rows of the account picked under two strips: "Chats" -- the chat
 * with oneself first (our name, picture and address, as a contact's row),
 * then the pinned chats in the order of their pins, then the other
 * conversations and the bookmarked rooms, the latest first -- and "Contacts", the address book: the roster rows the chat list
 * holds without a conversation (`source === 'roster'`, not `isActive`) and
 * the roster items with no row at all, by name, each with their presence
 * dot (CHATLIST.md §2, §6). Each row has a round check at its right;
 * the action button along the bottom says what will happen. New chat adds a
 * segmented control over the strips -- All, Chats (people), Contacts, Rooms
 * (the bookmarked and joined rooms the list holds) -- and the search
 * narrows whatever the control shows.
 *
 * New chat has no tabs: it is the account in front's, one search over three strips -- Contacts (the
 * roster, by name, with their presence dots), Rooms (the bookmarks, state/
 * bookmarks.ts, and any room the list holds besides) and Other chats (the
 * conversations with someone in neither) -- and the address row. Managing
 * the roster and the bookmarks, adding someone and finding people are the
 * Contacts window's (contacts-sheet.ts).
 *
 * Every kind has the one compact account selector in its header, New chat
 * and Invite included: New
 * chat starts on the account in front and lists, searches and starts on
 * the one picked; Invite lists the picked account's contacts and invites
 * them from the room's account.
 *
 * Forward is multi-select. One chat ticked: the picker closes, that chat
 * opens and the forward waits over its composer for a comment, Send sending
 * both (state/forward.ts, Telegram's way). Several: a comment field over
 * the button goes to every one of them, then one `message forward` per
 * message per chat, in list order, and close. A forward is a copy of one
 * account's row, so the other accounts' chats are listed but disabled. New
 * chat is single-select: a chat opens, a contact with no chat yet gets one, and text shaped like an address
 * adds a first row "Start a chat with …" carrying the resolver's verdict --
 * the old address form's whole behaviour (a roster item, for XMPP or behind a
 * gateway, with the "Add to my contacts" tick). There is no per-network mode: finding someone behind a
 * gateway is Add contact's, and an address typed here is whatever the server resolves it
 * to -- except a Matrix ID where the domain lists a Matrix gateway, which the
 * resolver translates itself, at once ("@alice:matrix.org on Matrix via
 * matrix.another.im"; a `#room:server` alias is joined as a room, and the
 * roster tick goes). A second tap on the chosen row confirms; Enter confirms.
 *
 * A linked gateway's own chats are found here too (state/gateway-contacts.ts:
 * a Telegram gateway lists the account's chats at disco#items node
 * `contacts`): while the search holds words, the ones that match by name or
 * @username, and are neither a contact nor a chat already, follow under
 * their network's name ("Telegram"), the first 50 and a count of the rest.
 * Picking one opens the chat with `<id>@<gateway>` and adds nobody to the
 * roster: the first message (or the gateway's subscribe) does that. With
 * the field empty a line says how many there are to search, rather than
 * listing a thousand of them.
 *
 * Share to… is what another app shared with the Android app
 * (`state/share-in.ts`): single-select as New chat, over every account's
 * rows with no tabs and no address, and the chat picked opens with the
 * files in its tray and the words in its field, for the user to send.
 * Closed any other way -- Cancel, Esc, Back -- the share is dropped.
 *
 * Invite (`muc-invite`, the room's Invite…: the members page's bar, the
 * room's chat menu and its details' menu) is multi-select as Forward, over
 * the room's account's contacts alone, less whoever is in the room already
 * by real JID where the room gives it, and someone outside the roster by
 * address: typed into the search ("Invite <address>"), or through "Invite
 * by address…". A line under the list goes with every invitation, and the
 * room is told once per person ticked (`MucRoom.inviteAll`, which in a
 * members-only room we own or administer also makes them members).
 *
 * The store holds only the active account's chats and roster, so another
 * account's are read once through the API for the sheet's life; picking a
 * chat there switches the app to that account first.
 */
@customElement('aim-chat-picker')
export class AimChatPicker extends LitElement {
    static override styles = [
        sharedStyles,
        listStyles,
        ui,
        css`
            :host {
                display: contents;
                --empty-pad: 48px 24px;
            }

            .top {
                padding: 0 var(--gutter) 10px;
            }

            .picker-gateway {
                margin: 8px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* The account selector, in the sheet's header after the heading (account-select.ts). */
            aim-account-select {
                flex: 0 1 auto;
                max-width: 55%;
            }

            /* A block, not a flex row: only a block draws its ellipsis. */
            .sub {
                display: block;
                min-width: 0;
                overflow: hidden;
                white-space: nowrap;
                text-overflow: ellipsis;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .sub.resolution {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .sub.resolution > span {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .sub.resolution > svg {
                flex: none;
            }

            .sub.ok {
                color: var(--positive);
            }

            .sub.bad {
                color: var(--negative);
            }

            .tick {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 2px 10px 8px 62px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .error {
                margin: 8px var(--gutter);
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            /* Invite's line to go with it, a forward's comment: the width over the buttons. */
            .invite-why {
                display: flex;
                width: 100%;
            }

            .invite-why input {
                flex: 1;
                min-width: 0;
                height: 38px;
                padding: 0 12px;
                border: 0;
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) mode: 'forward' | 'new-chat' | 'share' | 'invite' = 'new-chat';

    /** Invite: the room's JID (`?join` or bare) and its name for the heading. */
    @property({ type: String }) room = '';
    @property({ type: String }) roomName = '';
    /**
     * Invite for a room still to be made (room-sheet.ts's members):
     * no room to read or tell, the people ticked handed to this instead,
     * on the opener's account alone, starting with `preset` ticked.
     */
    @property({ attribute: false }) onPicked: ((jids: string[]) => void) | null = null;
    @property({ attribute: false }) preset: string[] = [];

    /** The account the picker was opened from: the message's for a forward. */
    @property({ type: String }) acc = '';

    /** Forward: the chat the message is in, and the message. */
    @property({ type: String }) chat = '';
    /** Its key (`message-key.ts`). */
    @property({ type: String }) messageKey = '';
    /**
     * Forward of a selection: every message picked (their keys), oldest
     * first, each sent as a forward of its own to each chat ticked (as Dino
     * forwards a multi-selection). Empty for the one `messageKey`.
     */
    @property({ attribute: false }) keys: string[] = [];
    /** Forward of a selection: of a message picked file by file, the files that go, by its key. */
    @property({ attribute: false }) files: Record<string, number[]> = {};
    /**
     * Forward: how many of the messages carry a file that came encrypted
     * (an `aesgcm://` share, state/forward.ts). Going into a chat that is
     * not encrypted such a file is uploaded again in the clear, so the user
     * is asked once first.
     */
    @property({ type: Number }) encryptedFiles = 0;
    /**
     * Forward: what the bar over the target's composer shows of the
     * messages (`forwardPreview`, made by the opener, which has them).
     */
    @property({ attribute: false }) preview: ForwardPreview | null = null;
    /** Forward to several chats: the comment that goes to each before the forwards. */
    @state() private comment = '';
    /** The question about those files is open: the button waits for it. */
    #asking = false;

    /**
     * New chat opened for a gateway: the gateway's JID, named in one dim
     * line under the address field. Transports passed it from a gateway's
     * card; no card offers New chat any more, so nothing does today.
     */
    @property({ type: String }) gateway = '';

    /** Share: the share's id (`ShareIn`), dropped unless a chat is picked. */
    @property({ type: String }) share = '';
    /**
     * Share: the chat the share sheet's direct-share row named (on `acc`),
     * chosen already: the reader confirms it with Open chat. Any app can
     * name a chat's shortcut, so it is never gone to without them.
     */
    @property({ type: String }) preselect = '';
    /** Share: files of the page's own (Settings' log, Send) rather than the shell's share; nothing to drop if no chat is picked. */
    @property({ attribute: false }) attach: File[] = [];
    /** Share: a room that stands first in the list, joined or not (the developers', for a report). */
    @property({ type: String }) first = '';
    #shared = false;

    /** The account whose chats are listed. */
    @state() private account = '';
    @state() private query = '';
    @state() private picked: string[] = [];
    @state() private chosen: Choice = null;
    @state() private add = true;
    @state() private resolving: ResolveState = { address: '', resolution: null, answers: [], busy: false, error: '' };
    /** Invite: addresses added by hand, ticked like rows (`picked`). */
    @state() private addresses: string[] = [];
    /** Invite: the line that goes with it. */
    @state() private why = '';
    /** Bumped when the bookmarks move (New chat's Rooms). */
    @state() private marksRev = 0;
    @state() private error = '';
    @state() private starting = false;
    /** Rosters fetched per account (bumped on arrival to redraw). */
    @state() private fetched = 0;
    /** Bumped when a gateway's chat list arrives (New chat's gateway strip). */
    @state() private gwRev = 0;
    #offGateways: (() => void) | undefined;

    /** The roster of each account but the one in front, read once. */
    #rosters = new Map<string, RosterItem[]>();
    #resolver: AddressResolver | undefined;
    #unsubscribe: (() => void) | undefined;
    #offMarks: (() => void) | undefined;
    #offBadges: (() => void) | undefined;
    /** Invite: the room, read for who is in it already and told the invitations. */
    #muc: MucRoom | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.account = this.acc || this.store.state.activeAccount;
        if (this.mode === 'share' && this.preselect && this.account) this.chosen = { kind: 'row', acc: this.account, jid: this.preselect };
        this.#unsubscribe = this.store.subscribe(() => this.requestUpdate());
        // The badges or the dots switched: what the rows wear.
        const offBadges = networkBadges(this.store).subscribe(() => this.requestUpdate());
        const offDots = onStatusDots(this.store, () => this.requestUpdate());
        this.#offBadges = () => (offBadges(), offDots());
        if (this.mode === 'invite' && this.onPicked) {
            this.picked = [...this.preset];
            this.addresses = [...this.preset];
        } else if (this.mode === 'invite') {
            this.#muc = new MucRoom(this.store, this.account, this.room);
            this.#muc.subscribe(() => this.requestUpdate());
            this.#muc.onActionFailed = (action, message) => this.store.ui.toast(t('{action} failed: {message}', { action, message }), 5000);
            this.#muc.refresh();
        }
        if (this.mode === 'new-chat') {
            this.#useResolver(this.account);
            const marks = bookmarks(this.store);
            this.#offMarks = marks.subscribe(() => this.marksRev++);
            void marks.refresh(this.account);
            const listed = gatewayContacts(this.store);
            this.#offGateways = listed.subscribe(() => this.gwRev++);
            listed.refresh(this.account);
        }
        this.#ensure(this.account);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        // Dropped once it is gone for good, not when a redraw moves it nor
        // while its sheet is still open behind something drawn over the app
        // (the storage gate as the messages close: it comes back with them).
        if (this.mode === 'share' && !this.#shared && this.share) {
            queueMicrotask(() => {
                if (this.isConnected || this.#shared) return;
                if (this.store.ui.state.sheets.some((s) => s.kind === 'share-to' && s.props.id === this.share)) return;
                shareIn(this.store)?.cancel(this.share);
            });
        }
        this.#unsubscribe?.();
        this.#offBadges?.();
        this.#offBadges = undefined;
        this.#resolver?.dispose();
        this.#resolver = undefined;
        this.#offMarks?.();
        this.#offMarks = undefined;
        this.#offGateways?.();
        this.#offGateways = undefined;
        this.#muc?.dispose();
        this.#muc = undefined;
    }

    /** The resolver, for tests. */
    get resolver(): AddressResolver | undefined {
        return this.#resolver;
    }

    // -- the lists ------------------------------------------------------------

    /** Every account for the selector; the picker's own when the store has none listed yet. */
    #accounts(): string[] {
        if (this.onPicked) return [this.account];
        const all = accountsState(this.store).listed(this.store.state.accounts);
        if (!all.length) return this.account ? [this.account] : [];
        return all.includes(this.account) ? all : [...all, this.account];
    }

    /**
     * An account's chats -- the store holds every account's, each row
     * stamped with its own -- and its roster, the store's for the account
     * in front and read here for another.
     */
    #listOf(acc: string): { chats: ChatEntry[]; roster: RosterItem[] } {
        const s = this.store.state;
        const chats = s.chats.filter((c) => chatAcc(c, s.activeAccount) === acc);
        if (acc === s.activeAccount) return { chats, roster: s.roster };
        return { chats, roster: this.#rosters.get(acc) ?? [] };
    }

    /** Read an account's roster once, when the store does not hold it. */
    #ensure(acc: string): void {
        if (!acc || acc === this.store.state.activeAccount || this.#rosters.has(acc)) return;
        this.#rosters.set(acc, []);
        void this.store.api
            .rosterGet(acc)
            .catch(() => [] as RosterItem[])
            .then((roster) => {
                if (!this.isConnected) return;
                this.#rosters.set(acc, roster);
                this.fetched++;
            });
    }

    /** The rows of the selected account (or of `acc`), unfiltered and in their order. */
    rows(acc = this.account): Row[] {
        if (this.mode === 'new-chat') return this.#newChatRows(acc);
        if (this.mode === 'invite') return this.#inviteRows(acc);
        const forward = this.mode === 'forward';
        const { chats, roster } = this.#listOf(acc);
        const foreign = forward && acc !== this.acc;
        const skip = (jid: string) => forward && acc === this.acc && jid === this.chat;
        // The conversations, and the rooms we are bookmarked in but left:
        // a room is a chat to pick whatever its join stands at. Nothing is
        // forwarded or shared into a secret chat, OTR's or Telegram's: both
        // carry text only and refuse a forward or a file.
        const textOnly = forward || this.mode === 'share';
        // An encrypted Matrix chat refuses forwards, while Matrix end-to-end encryption is switched on at all.
        const matrixOn = matrixE2eEnabled(this.store.settings);
        // Pinned first, as in the chat list; the rest keep the backend's order, by activity.
        const pinned = (c: ChatEntry) => (c.pinned ?? 0) > 0;
        const rest = chats.filter((c) => !isSelfChat(c, acc) && !skip(c.jid) && !(textOnly && (isMtproto(c) || isSecret(c) || buildProtocols(this.store).gone(acc, c.jid))) && !(forward && matrixOn && c.matrix?.encrypted === true) && (isActive(c) || c.groupchat || pinned(c))).sort(byPin);
        const self = chats.find((c) => isSelfChat(c, acc)) ?? selfEntry(acc);
        const out: Row[] = [];
        if (acc && !skip(self.jid)) {
            out.push({
                acc,
                jid: self.jid,
                name: selfTitle(this.store, acc),
                sub: foreign ? t('Another account') : self.jid,
                groupchat: false,
                self: true,
                section: 'chats',
                disabled: foreign,
                presence: null,
            });
        }
        if (this.first && this.mode === 'share') {
            const row = roomRow(this.store, acc, this.first);
            out.unshift({
                acc,
                jid: row?.jid ?? this.first,
                name: row?.name || shortJid(this.first),
                sub: t('Room'),
                groupchat: true,
                self: false,
                section: 'chats',
                disabled: false,
                presence: null,
            });
        }
        for (const c of rest) {
            if (this.first && this.mode === 'share' && roomOf(c.jid) === this.first) continue;
            out.push({
                acc,
                jid: c.jid,
                name: c.name || shortJid(c.jid),
                sub: foreign ? t('Another account') : this.#subtitle(c),
                groupchat: c.groupchat,
                self: false,
                section: 'chats',
                disabled: foreign,
                presence: c.groupchat ? null : this.#seen(c),
            });
        }
        // The address book, by name: the chat list's own roster rows with no
        // conversation yet (against tacky every contact has a row, so this
        // is where the contacts are), plus any roster item the list has no
        // row for. A forward to one starts the chat as a new chat would.
        const listed = chats
            .filter((c) => !isSelfChat(c, acc) && !skip(c.jid) && !c.groupchat && !isMtproto(c) && !isSecret(c) && !isActive(c) && !pinned(c) && c.jid !== acc)
            .map((c) => ({ jid: c.jid, name: c.name ?? '', presence: this.#seen(c) as DotSource | null }));
        const unlisted = roster
            .filter((r) => r.jid !== acc && !chats.some((c) => c.jid === r.jid))
            .map((r) => ({ jid: r.jid, name: r.name ?? '', presence: null }));
        const contacts = [...listed, ...unlisted].sort(byShownName);
        for (const r of contacts) {
            out.push({
                acc,
                jid: r.jid,
                name: r.name || shortJid(r.jid),
                sub: foreign ? t('Another account') : r.jid,
                groupchat: false,
                self: false,
                section: 'contacts',
                disabled: foreign,
                presence: r.presence,
            });
        }
        return out;
    }

    /**
     * New chat's rows, for the account in front: the contacts by name (the
     * roster, and any roster row the list holds that it has not read yet),
     * the rooms by name (the bookmarks, and any room the list holds that is
     * not one), then the other conversations, with someone in neither, in
     * the list's order. The chat with oneself is not here: My profile opens it.
     */
    #newChatRows(acc: string): Row[] {
        void this.marksRev;
        const { chats, roster } = this.#listOf(acc);
        const byJid = new Map(chats.map((c) => [c.jid, c]));
        const person = (jid: string, name: string, section: Section): Row => {
            const c = byJid.get(jid);
            return { acc, jid, name: name || shortJid(jid), sub: shownJid(jid), groupchat: false, self: false, section, disabled: false, presence: c ? this.#seen(c) : null };
        };
        const people = new Map<string, string>();
        for (const r of roster) if (r.jid !== acc) people.set(r.jid, r.name ?? '');
        for (const c of chats) if (!c.groupchat && c.source === 'roster' && c.jid !== acc && !people.has(c.jid)) people.set(c.jid, c.name ?? '');
        const contacts = [...people].map(([jid, name]) => person(jid, name || byJid.get(jid)?.name || '', 'contacts'));
        contacts.sort((a, b) => a.name.localeCompare(b.name));
        const rooms = new Map<string, Row>();
        const room = (jid: string, name: string): Row => ({
            acc,
            jid,
            name: name || shortJid(jid),
            sub: shownJid(jid),
            groupchat: true,
            self: false,
            section: 'rooms',
            disabled: false,
            presence: null,
        });
        for (const b of bookmarks(this.store).list(acc) ?? []) rooms.set(b.jid, room(b.jid, b.name));
        for (const c of chats) if (c.groupchat && !rooms.has(roomOf(c.jid))) rooms.set(roomOf(c.jid), room(roomOf(c.jid), c.name ?? ''));
        const roomRows = [...rooms.values()].sort((a, b) => a.name.localeCompare(b.name));
        const others = chats
            // Not a Telegram secret chat: it is its contact's, who is listed.
            .filter((c) => !c.groupchat && !isSelfChat(c, acc) && !people.has(c.jid) && !isPm(c) && !isMtproto(c) && !isSecret(c) && isActive(c))
            .map((c) => person(c.jid, c.name ?? '', 'others'));
        return [...contacts, ...roomRows, ...others];
    }

    /**
     * Invite's rows: the contacts by name, as New chat lists them, less our
     * own JID and whoever the room shows us in it by real JID; then the
     * addresses added by hand, under "By address".
     */
    #inviteRows(acc: string): Row[] {
        const inside = this.#inside();
        const contacts = this.#newChatRows(acc).filter((r) => r.section === 'contacts' && !inside.has(r.jid));
        const extra = this.addresses
            .filter((a) => !contacts.some((r) => r.jid === a))
            .map((a): Row => ({ acc, jid: a, name: a, sub: t('Not in your contacts'), groupchat: false, self: false, section: 'addresses', disabled: false, presence: null }));
        return [...contacts, ...extra];
    }

    /**
     * Invite: the real JIDs of whoever the room shows us in it, and in a
     * MUX room its members as far as read (`mux participants`, where we
     * may see their addresses), online or not: they are in already.
     */
    #inside(): Set<string> {
        const inside = new Set((this.#muc?.state.occupants ?? []).map((o) => bareJid(o.jid ?? '')).filter(Boolean));
        const room = roomOf(this.room).toLowerCase();
        const m = this.room ? this.store.peekFeature<Mux>('mux') : undefined;
        // Asked of a MUX room alone (its lobby is one of its channels): a plain room has no participants to read.
        const members = m?.channel(this.account, room, room) ? m.members(this.account, room) : null;
        for (const p of members?.list ?? []) if (p.jid) inside.add(bareJid(p.jid).toLowerCase());
        return inside;
    }

    /** Invite: text typed that is an address no row is, offered as "Invite <address>". */
    #typedAddress(): string {
        if (this.mode !== 'invite') return '';
        const a = bareJid(this.query);
        // Not the room's own account, whichever account's contacts are listed.
        if (!plausiblePeer(a) || sameJid(a, this.acc) || this.#inside().has(a)) return '';
        return this.rows().some((r) => r.jid === a) ? '' : a;
    }

    /**
     * What a person's dot is read from: their chat row's presence, idle time
     * and staleness, as the chat list reads them (state/presence-dot.ts).
     * The bare <show> alone would disagree with the list for the same contact.
     */
    #seen(c: ChatEntry): DotSource {
        return { presence: c.presence, idle_since: c.idle_since, presence_stale: c.presence_stale, last_message: c.last_message };
    }

    /** Under the name: the kind for a room, the address for a person. */
    #subtitle(c: ChatEntry): string {
        return c.groupchat ? t('Room') : c.jid;
    }

    #visible(): Row[] {
        const q = this.query.trim().toLowerCase();
        const rows = this.rows();
        return rows.filter((r) => matchesQuery(q, r.name, r.jid));
    }

    /**
     * New chat: the gateway-listed chats the search matches that no row
     * shows already (a roster contact, an open chat), as rows of their own.
     */
    #gatewayHits(): { rows: Row[]; more: number } {
        void this.gwRev;
        if (this.mode !== 'new-chat' || !this.query.trim()) return { rows: [], more: 0 };
        const acc = this.account;
        const known = new Set(this.rows(acc).map((r) => r.jid.toLowerCase()));
        const found: GatewayHits = gatewayContacts(this.store).search(acc, this.query, known);
        const rows = found.hits.map(
            (c: GatewayContact): Row => ({
                acc,
                jid: c.jid,
                name: c.name,
                sub: c.username ? `@${c.username}` : networkName(c.kind),
                groupchat: false,
                self: false,
                section: 'gateway',
                disabled: false,
                presence: null,
                network: c.kind,
            }),
        );
        return { rows, more: found.total - rows.length };
    }

    /** The gateway strip: one heading per network, its rows, and how many more matched. */
    #gatewaySection(found: { rows: Row[]; more: number }) {
        if (!found.rows.length) return nothing;
        const nets = [...new Set(found.rows.map((r) => r.network ?? ''))];
        return html`${nets.map((net) => {
            const rows = found.rows.filter((r) => (r.network ?? '') === net);
            return html`<li class="section sec" data-section="gateway" data-network=${net}>${networkName(net)}</li>
                ${rows.map((r) => this.#row(r))}`;
        })}
        ${found.more > 0
            ? html`<li>${listEmpty(tn('{n} more: type more of the name', '{n} more: type more of the name', found.more), 'gateway-more')}</li>`
            : nothing}`;
    }

    // -- selection ------------------------------------------------------------

    #isPicked(r: Row): boolean {
        if (this.mode === 'forward' || this.mode === 'invite') return this.picked.includes(r.jid);
        return this.chosen?.kind === 'row' && this.chosen.acc === r.acc && this.chosen.jid === r.jid;
    }

    #tap(r: Row) {
        if (r.disabled) return;
        if (this.mode === 'forward' || this.mode === 'invite') {
            this.picked = this.picked.includes(r.jid) ? this.picked.filter((j) => j !== r.jid) : [...this.picked, r.jid];
            return;
        }
        if (this.#isPicked(r)) {
            this.#confirm();
            return;
        }
        this.chosen = { kind: 'row', acc: r.acc, jid: r.jid };
    }

    #tapAddress(via?: string) {
        if (this.chosen?.kind === 'address' && this.chosen.via === via) {
            this.#confirm();
            return;
        }
        this.chosen = { kind: 'address', via };
    }

    /** What the chosen address row starts: the gateway's answer it stands for, or the text's own resolution. */
    #chosenAddress(): GatewayResolution | null {
        const via = this.chosen?.kind === 'address' ? this.chosen.via : undefined;
        return via ? (this.resolving.answers.find((a) => a.jid === via) ?? null) : this.resolving.resolution;
    }

    /** The gateways' answers no other row shows: each a row of its own. */
    #answers(): GatewayResolution[] {
        const { answers, resolution } = this.resolving;
        return answers.filter((a) => a.jid !== resolution?.jid);
    }

    /** The action button's words, and whether it does anything. */
    #action(): { label: string; enabled: boolean } {
        if (this.mode === 'forward') {
            const n = this.picked.length;
            if (!n) return { label: t('Select chats'), enabled: false };
            if (n === 1) {
                const one = this.rows(this.acc).find((r) => r.jid === this.picked[0]);
                return { label: t('Forward to {name}', { name: one?.name ?? shortJid(this.picked[0]!) }), enabled: true };
            }
            return { label: tn('Send to {n} chat', 'Send to {n} chats', n), enabled: true };
        }
        if (this.mode === 'invite') {
            const n = this.picked.length;
            if (!n) return { label: t('Select people'), enabled: false };
            if (n === 1) {
                const one = this.rows().find((r) => r.jid === this.picked[0]);
                return { label: t('Invite {name}', { name: one?.name ?? shortJid(this.picked[0]!) }), enabled: true };
            }
            return { label: tn('Invite {n} person', 'Invite {n} people', n), enabled: true };
        }
        const c = this.chosen;
        if (this.mode === 'share') return { label: t('Open chat'), enabled: c?.kind === 'row' };
        const enabled = !this.starting && (c?.kind === 'row' || (c?.kind === 'address' && !!this.#chosenAddress()?.ok));
        return { label: t('Start chat'), enabled };
    }

    // -- render -----------------------------------------------------------------

    override render() {
        const forward = this.mode === 'forward';
        const sharing = this.mode === 'share';
        const inviting = this.mode === 'invite';
        const heading = forward
            ? t('Forward to')
            : sharing
              ? t('Share to…')
              : inviting && this.onPicked
                ? t('Members')
                : inviting
                  ? t('Invite to {title}', { title: this.roomName || roomOf(this.room) })
                : t('New chat');
        const action = this.#action();
        const rows = this.#visible();
        const newChat = this.mode === 'new-chat';
        const address = newChat && addressShaped(this.query);
        const typed = this.#typedAddress();
        const gw = this.#gatewayHits();
        const single = newChat || sharing;
        return html`<aim-sheet
            data-sheet=${PICKER_SHEET[this.mode]}
            heading=${heading}
            close-first
            style="--sheet-width: 480px; --sheet-height: 600px; --pad: 0"
            @keydown=${this.#onKey}
        >
            <aim-account-select
                slot="header"
                .store=${this.store}
                .accounts=${this.#accounts()}
                .value=${this.account}
                @change=${(e: CustomEvent<string>) => this.#selectAccount(e.detail)}
            ></aim-account-select>
            <div class="top">
                ${searchField({
                    id: 'new-chat-jid',
                    cls: 'picker-search search',
                    type: 'text',
                    iconSize: 18,
                    autofocus: true,
                    value: this.query,
                    placeholder: this.#placeholder(),
                    onInput: this.#typed,
                    onSubmit: this.#submit,
                    after: this.query ? this.#clear() : nothing,
                })}
                ${newChat && this.gateway
                    ? html`<p class="picker-gateway">${t('Addresses are resolved through {gateway}.', { gateway: this.gateway })}</p>`
                    : nothing}
            </div>
            <ul class="picker-list list ${single ? 'one' : ''}">
                ${inviting && !this.query.trim() ? this.#byAddressRow() : nothing} ${typed ? this.#inviteAddressRow(typed) : nothing}
                ${address ? html`<li class="section sec" data-section="address">${t('By address')}</li>${this.#addressRow()} ${this.#answers().map((a) => this.#answerRow(a))}` : nothing}
                ${this.#sections(rows)} ${this.#gatewaySection(gw)}
                ${!rows.length && !address && !typed && !gw.rows.length
                    ? html`<li>${listEmpty(this.#emptyText())}</li>`
                    : nothing}
            </ul>
            ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
            ${inviting && !this.onPicked
                ? html`<label slot="actions" class="invite-why">
                      <span class="sr-only">${t('Message (optional)')}</span>
                      <input
                          id="invite-why"
                          type="text"
                          autocomplete="off"
                          placeholder=${t('Message (optional)')}
                          .value=${this.why}
                          @input=${(e: Event) => (this.why = (e.target as HTMLInputElement).value)}
                      />
                  </label>`
                : nothing}
            ${forward && this.picked.length > 1
                ? html`<label slot="actions" class="invite-why forward-comment">
                      <span class="sr-only">${t('Add a comment')}</span>
                      <input
                          id="forward-comment"
                          type="text"
                          autocomplete="off"
                          placeholder=${t('Add a comment')}
                          .value=${this.comment}
                          @input=${(e: Event) => (this.comment = (e.target as HTMLInputElement).value)}
                          @keydown=${(e: KeyboardEvent) => {
                              // Enter sends, as the button does.
                              if (e.key !== 'Enter' || e.isComposing) return;
                              e.preventDefault();
                              this.#confirm();
                          }}
                      />
                  </label>`
                : nothing}
            <div slot="actions" class="foot">
                <span class="hint">${single && action.enabled ? (this.chosen?.kind === 'address' ? t('Enter starts the chat') : t('Enter, or click again, to open')) : nothing}</span>
                <button type="button" class="btn btn--quiet cancel" @click=${this.#cancel}>${t('Cancel')}</button>
                <button type="button" class="btn picker-action start" ?disabled=${!action.enabled} @click=${this.#confirm}>${action.label}</button>
            </div>
        </aim-sheet>`;
    }

    /** The page's own files (`attach`) into the picked chat's tray, opened on its account; nothing sent. */
    #attachTo(acc: string, jid: string): Promise<void> {
        return shareInto(this.store, acc, jid, this.attach);
    }

    /** The cross in the search field: empties it and gives the field the caret back. */
    #clear() {
        return html`<button
            type="button"
            class="tool clear"
            title=${t('Clear')}
            @click=${(e: Event) => {
                this.#typed('');
                ((e.currentTarget as HTMLElement).parentElement?.querySelector('input') as HTMLInputElement | null)?.focus();
            }}
        >
            ${icon('close', 14)}<span class="sr-only">${t('Clear')}</span>
        </button>`;
    }

    /** Cancel: the sheet's own way out, as its cross. */
    #cancel = (e: Event) => {
        e.currentTarget?.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true, detail: { back: false } }));
    };

    #emptyText(): string {
        if (this.query.trim()) return this.mode === 'invite' ? t('Nothing matches. Type their whole address to invite them by it.') : t('Nothing matches.');
        if (this.mode === 'forward') return t('No other chats yet.');
        if (this.mode === 'invite') return t('No contacts to invite: everyone you know is here already.');
        return this.mode === 'new-chat' ? t('No contacts yet.') : t('No conversations yet.');
    }

    /** The search field's placeholder. */
    #placeholder(): string {
        return this.mode === 'new-chat' || this.mode === 'invite' ? t('Search, or type an address') : t('Search');
    }

    /**
     * The rows under their strips: Forward and Share's "Chats" over the
     * existing chats and "Contacts" over the roster items with none; New
     * chat's "Contacts", "Rooms" and "Other chats". A strip is drawn only
     * over rows, so a search that empties one side leaves no orphaned
     * heading.
     */
    #sections(rows: Row[]) {
        const strips: Array<[Section, string]> = [
            ['chats', t('Chats')],
            ['contacts', t('Contacts')],
            ['rooms', t('Rooms')],
            ['others', t('Other chats')],
            ['addresses', t('By address')],
        ];
        return strips.map(([id, title]) => {
            const in_ = rows.filter((r) => r.section === id);
            return in_.length ? html`<li class="section sec" data-section=${id}>${title}</li>${in_.map((r) => this.#row(r))}` : nothing;
        });
    }

    #row(r: Row) {
        return listRow({
            rowCls: 'row picker-row',
            rowData: { jid: r.jid, acc: r.acc },
            pressed: this.#isPicked(r),
            disabled: r.disabled,
            avatar: { acc: r.acc, jid: r.jid, name: r.name, room: r.groupchat, mark: r.self ? selfMark(this.store) : '', size: 40, dot: this.#dot(r) },
            title: r.name,
            sub: r.sub,
            subCls: 'sub',
            inside: check,
            onOpen: () => this.#tap(r),
        });
    }

    /**
     * A person's presence dot on their picture, the chat list's own: for one
     * on another network too, whose picture wears the network's badge at its
     * top left.
     */
    #dot(r: Row) {
        return r.groupchat || r.self || !r.presence ? null : presenceDot(this.store, r.acc, r.jid, r.presence);
    }

    /** Invite: someone outside the roster, by an address asked for in a dialog. */
    #byAddressRow() {
        return listRow({
            rowCls: 'row picker-row by-address',
            avatar: { name: '@', mark: 'personAdd', size: 40 },
            title: t('Invite by address…'),
            sub: t('Someone who is not in your contacts'),
            subCls: 'sub',
            onOpen: this.#askAddress,
        });
    }

    /** Invite: the typed address as a row of its own, ticked into the list on a tap. */
    #inviteAddressRow(a: string) {
        return listRow({
            rowCls: 'row picker-row picker-address',
            rowData: { jid: a },
            pressed: false,
            avatar: { name: a, jid: a, mark: 'personAdd', size: 40 },
            title: t('Invite {address}', { address: a }),
            sub: t('Not in your contacts'),
            subCls: 'sub',
            inside: check,
            onOpen: () => this.#addAddress(a),
        });
    }

    #askAddress = async () => {
        const v = await this.store.ui.prompt({
            title: t('Invite by address'),
            text: t('Their address, such as name@example.org:'),
            label: t('Address'),
            placeholder: 'name@example.org',
            confirm: t('Add'),
            required: true,
        });
        if (v === null) return;
        const a = bareJid(v);
        if (!plausiblePeer(a)) {
            this.store.ui.toast(t('“{text}” is not an address', { text: v.trim() }));
            return;
        }
        this.#addAddress(a);
    };

    /** An address into the list, ticked; the search cleared so it shows. */
    #addAddress(a: string) {
        if (a === this.acc) return;
        if (!this.rows().some((r) => r.jid === a)) this.addresses = [...this.addresses, a];
        if (!this.picked.includes(a)) this.picked = [...this.picked, a];
        this.query = '';
    }

    /** "Start a chat with <address>", with the resolver's verdict under it and the roster tick. */
    #addressRow() {
        const { resolution: r, busy, error, address } = this.resolving;
        const on = this.chosen?.kind === 'address' && !this.chosen.via;
        let verdict: { text: unknown; cls?: string; kind?: string } = { text: address };
        if (r) {
            verdict = { text: verdictWords(r), cls: r.ok ? 'ok' : 'bad', kind: r.kind };
        } else if (busy) {
            verdict = { text: t('Looking up…') };
        } else if (error) {
            verdict = { text: error, cls: 'bad' };
        }
        return listRow({
            rowCls: 'row picker-row picker-address',
            rowData: { jid: address },
            pressed: on,
            avatar: { name: address, jid: address, mark: 'personAdd', size: 40 },
            title: t('Start a chat with {address}', { address: address || this.query.trim() }),
            sub: verdict.text,
            subCls: `sub resolution ${verdict.cls ?? ''}`,
            subData: { kind: verdict.kind },
            inside: check,
            onOpen: () => this.#tapAddress(),
            trailing: r?.room ? nothing : this.#tick(),
        });
    }

    /** A gateway's address for the typed text, beside the text's own row. */
    #answerRow(a: GatewayResolution) {
        const on = this.chosen?.kind === 'address' && this.chosen.via === a.jid;
        return listRow({
            rowCls: 'row picker-row picker-address',
            rowData: { jid: a.jid },
            pressed: on,
            avatar: { name: this.query.trim(), jid: a.jid, mark: 'personAdd', size: 40 },
            title: t('Start a chat with {address}', { address: this.resolving.address }),
            sub: verdictWords(a),
            subCls: 'sub resolution ok',
            subData: { kind: a.kind },
            inside: check,
            onOpen: () => this.#tapAddress(a.jid),
            trailing: on ? this.#tick() : nothing,
        });
    }

    /** "Add to my contacts", under an address that is a person: a room is joined, not added. */
    #tick() {
        return html`<label class="tick">
                <input
                    id="new-chat-add"
                    type="checkbox"
                    .checked=${this.add}
                    @change=${(e: Event) => (this.add = (e.target as HTMLInputElement).checked)}
                />
                ${t('Add to my contacts')}
            </label>`;
    }

    // -- handlers ---------------------------------------------------------------

    #typed = (q: string) => {
        this.query = q;
        this.error = '';
        if (this.mode !== 'new-chat') return;
        this.#resolver?.set(this.query);
        // Text shaped like an address is what will be started, until a row is tapped.
        if (addressShaped(this.query)) this.chosen = { kind: 'address' };
        else if (this.chosen?.kind === 'address') this.chosen = null;
    };

    #selectAccount(acc: string) {
        if (acc === this.account) return;
        this.account = acc;
        this.#ensure(acc);
        if (this.mode === 'new-chat') {
            if (this.chosen?.kind === 'row') this.chosen = null;
            this.#useResolver(acc);
            // Its rooms and its gateways' chats, as on open.
            void bookmarks(this.store).refresh(acc);
            gatewayContacts(this.store).refresh(acc);
        }
    }

    #useResolver(acc: string) {
        this.#resolver?.dispose();
        // A Matrix ID is translated against the domain's gateways: have them listed.
        gateways(this.store).ensure(acc);
        this.#resolver = new AddressResolver(this.store, acc);
        this.resolving = this.#resolver.state;
        this.#resolver.subscribe((s) => (this.resolving = s));
        if (this.query) this.#resolver.set(this.query);
    }

    #onKey = (e: KeyboardEvent) => {
        // Enter on anything but a button (a row toggles on its own) confirms.
        if (e.key !== 'Enter' || e.defaultPrevented) return;
        const target = e.composedPath()[0];
        if (target instanceof HTMLButtonElement || target instanceof HTMLInputElement) return;
        e.preventDefault();
        this.#confirm();
    };

    #submit = (e: Event) => {
        e.preventDefault();
        // Invite: Enter on a typed address ticks it; the button sends.
        if (this.mode === 'invite') {
            const typed = this.#typedAddress();
            if (typed) this.#addAddress(typed);
            else if (!this.query.trim()) this.#confirm();
            return;
        }
        this.#confirm();
    };

    #confirm = () => {
        if (this.mode === 'invite') {
            this.#invite();
            return;
        }
        if (this.mode === 'forward') {
            if (!this.picked.length || this.#asking) return;
            // Only the message's own account's rows can be ticked: its list,
            // in order, whichever account the selector shows now.
            const targets = this.rows(this.acc).filter((r) => this.picked.includes(r.jid));
            if (!this.encryptedFiles && !this.#mayHoldFiles(targets, !!this.preview?.withFiles)) {
                this.#forwardTo(targets);
                return;
            }
            // A file that came encrypted goes into a chat that is not as a
            // fresh, unencrypted upload: asked once for all of them. Cancel
            // leaves the picker as it was.
            this.#asking = true;
            void this.#filesHeld(targets, !!this.preview?.withFiles)
                .then((held) => (held ? null : this.encryptedFiles ? plainTargets(this.store, this.acc, targets) : []))
                .then(async (plain) => {
                    if (!plain) return false;
                    if (!plain.length) return true;
                    const ok = await confirmPlainForward(this.store, plain, this.encryptedFiles);
                    if (ok) plainForwardAsked(this.store, this.acc, plain);
                    return ok;
                })
                .then((ok) => {
                    if (ok) this.#forwardTo(targets);
                })
                .finally(() => (this.#asking = false));
            return;
        }
        const c = this.chosen;
        if (!c || this.starting) return;
        if (c.kind === 'row' && this.mode === 'share') {
            const files = this.attach.length > 0 || !!shareIn(this.store)?.pending?.files.length;
            if (this.#mayHoldFiles([c], files) && !this.#sharable.has(c.jid)) {
                if (this.#asking) return;
                this.#asking = true;
                void this.#filesHeld([c], files)
                    .then((held) => {
                        if (held || !this.isConnected || this.chosen !== c) return;
                        this.#sharable.add(c.jid);
                        this.#confirm();
                    })
                    .finally(() => (this.#asking = false));
                return;
            }
            this.#shared = true;
            const room = this.first && roomOf(c.jid) === this.first ? roomRow(this.store, c.acc, this.first) : undefined;
            // Not in it yet: the join sheet, the files into its chat once it is joined there.
            if (this.first && roomOf(c.jid) === this.first && !(room && inRoom(room))) {
                const { store, attach } = this;
                this.#close();
                store.ui.open('join-room', { acc: c.acc, link: this.first, onJoined: (acc: string, jid: string) => void shareInto(store, acc, jid, attach) });
                return;
            }
            if (this.attach.length) void this.#attachTo(c.acc, c.jid);
            else void shareIn(this.store)?.pick(this.share, c.acc, c.jid);
            this.#close();
            return;
        }
        if (c.kind === 'row') {
            // A bookmarked room is joined first when we are not in it (state/bookmarks.ts).
            const room = this.mode === 'new-chat' && this.rows().some((r) => r.jid === c.jid && r.groupchat);
            void (room ? openRoom(this.store, c.acc, c.jid) : this.#openOn(c.acc, c.jid));
            this.#close();
            return;
        }
        this.#startAddress();
    };

    /** The chats a share's files were found to be allowed into. */
    #sharable = new Set<string>();

    /** Whether a channel among the chats picked could keep the files from us. */
    #mayHoldFiles(targets: readonly { jid: string }[], files: boolean): boolean {
        const muxed = (jid: string) => this.store.state.chats.some((x) => !!x.mux_room && roomOf(x.jid) === roomOf(jid));
        return files && targets.some((r) => muxed(r.jid));
    }

    /** Whether one does, said with its name; the picker stays, for another pick. */
    async #filesHeld(targets: readonly { jid: string; acc?: string }[], files: boolean): Promise<boolean> {
        if (!this.#mayHoldFiles(targets, files)) return false;
        const no = await Promise.all(targets.map((r) => withheldNow(this.store, r.acc || this.acc, r.jid, 'attach')));
        const at = no.indexOf(true);
        if (at < 0) return false;
        const { acc, jid } = targets[at]!;
        this.store.ui.toast(`${chatNameOf(this.store, acc || this.acc, jid)}: ${withheldText('attach')}`, 5000);
        return true;
    }

    /**
     * One chat: it opens with the forward waiting over its composer for a
     * comment. Several: the comment, then one `message forward` per message,
     * to each chat in list order; then close.
     */
    #forwardTo(targets: Row[]) {
        const all = this.keys.length ? this.keys : [this.messageKey];
        if (targets.length === 1) {
            this.#pend(targets[0]!, all);
            return;
        }
        for (const r of targets) forwardWithComment(this.store, this.acc, this.chat, all, r.jid, this.comment, this.files);
        this.#close();
    }

    /** The one chat picked: the forward goes over its composer, and the chat opens (a left room is joined). */
    #pend(r: Row, all: string[]) {
        const preview = this.preview ?? { author: '', body: tn('{n} message', '{n} messages', all.length), kind: '' as const, thumb: '' };
        drafts(this.store).forward(this.acc, r.jid, this.chat, all, preview, this.files);
        void (r.groupchat ? openRoom(this.store, this.acc, r.jid) : this.#openOn(this.acc, r.jid));
        this.#close();
    }

    /**
     * One invitation per person ticked, in the list's order, then close;
     * the toast says how many went, and any membership the room refused.
     */
    #invite() {
        if (this.onPicked) {
            const order = this.rows().map((r) => r.jid);
            this.onPicked([...this.picked].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
            this.#close();
            return;
        }
        const muc = this.#muc;
        if (!muc || !this.picked.length) return;
        const rows = this.rows();
        const order = rows.map((r) => r.jid);
        const targets = [...this.picked].sort((a, b) => order.indexOf(a) - order.indexOf(b));
        // Each one as their row names them (the button's "Invite Mari"), never a gateway's number address.
        const who = (jid: string) => rows.find((r) => r.jid === jid)?.name ?? shortJid(jid);
        const store = this.store;
        const room = this.roomName || roomOf(this.room);
        // The page goes now; the room is kept until the invitations are out.
        this.#muc = undefined;
        this.#close();
        void muc.inviteAll(targets, this.why.trim()).then((out) => {
            muc.dispose();
            const sent = out.sent.length;
            let text = tn('Invitation sent to {n} person', 'Invitations sent to {n} people', sent);
            if (sent === 1) text = t('Invitation sent to {who}', { who: who(out.sent[0]!) });
            for (const f of out.failed) text += ` ${t('{who} could not be made a member of {room}: {why}', { who: who(f.jid), room, why: f.message })}`;
            store.ui.toast(text, out.failed.length ? 6000 : 2600);
        });
    }

    /** Open a chat on its account, which comes to the front with it (`Store.openChat`). */
    #openOn(acc: string, jid: string): Promise<void> {
        return this.store.openChat(jid, acc || undefined);
    }

    /** The old form's Start: with the resolution that stands, else after asking once more. */
    #startAddress() {
        if (!this.#resolver) return;
        const ready = this.chosen?.kind === 'address' && this.chosen.via ? this.#chosenAddress() : this.#resolver.ready();
        if (ready) {
            this.#start(ready);
            return;
        }
        this.starting = true;
        void this.#resolver.resolve().then(
            (r) => {
                this.starting = false;
                if (r?.ok) this.#start(r);
            },
            () => (this.starting = false),
        );
    }

    /** Start with a resolution that stands: the chat opens at once. */
    #start(r: GatewayResolution) {
        if (!r.ok) return;
        // The chat opens on the picked account, which comes to the front with it.
        const acc = this.account;
        const o = { name: '', add: this.add };
        void startResolved(this.store, acc, r, o).catch(() => {
            // The chat is open; a roster refusal shows up on its row.
        });
        this.#close();
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

/**
 * The four kinds of this one element are one card: 560 by 80% on a desktop,
 * the whole window on a phone. The template keeps its own inline size too,
 * which test/chat-picker.test.ts reads off the <aim-sheet>.
 */
const PICKER_DIALOG: DialogMeta = { surfaces: ['modal'], width: '480px', height: '600px' };

registerDialog(
    'forward',
    PICKER_DIALOG,
    (props, { store }) => html`<aim-chat-picker
        mode="forward"
        .store=${store}
        .acc=${String(props.acc ?? '')}
        .chat=${String(props.chat ?? '')}
        .messageKey=${String(props.messageKey ?? '')}
        .keys=${Array.isArray(props.keys) ? (props.keys as unknown[]).map(String) : []}
        .files=${(props.files as Record<string, number[]> | undefined) ?? {}}
        .encryptedFiles=${Number(props.encryptedFiles ?? 0)}
        .preview=${(props.preview as ForwardPreview | undefined) ?? null}
    ></aim-chat-picker>`,
);

registerDialog(
    'muc-invite',
    PICKER_DIALOG,
    (props, { store }) => html`<aim-chat-picker
        mode="invite"
        .store=${store}
        .acc=${String(props.acc ?? store.state.activeAccount)}
        .room=${String(props.jid ?? '')}
        .roomName=${String(props.name ?? '')}
        .onPicked=${typeof props.onPicked === 'function' ? (props.onPicked as (jids: string[]) => void) : null}
        .preset=${Array.isArray(props.preset) ? (props.preset as unknown[]).map(String) : []}
    ></aim-chat-picker>`,
);

registerDialog(
    'share-to',
    PICKER_DIALOG,
    (props, { store }) =>
        html`<aim-chat-picker
            mode="share"
            .store=${store}
            .share=${String(props.id ?? '')}
            .attach=${Array.isArray(props.files) ? (props.files as unknown[]).filter((f): f is File => f instanceof File) : []}
            .first=${String(props.first ?? '')}
            .acc=${String(props.acc ?? '')}
            .preselect=${String(props.jid ?? '')}
        ></aim-chat-picker>`,
);

registerDialog('new-chat', PICKER_DIALOG, (props, { store }) => {
    // Starts on the account in front, whatever it was opened about; the
    // account selector in the header switches it.
    const acc = store.state.activeAccount || String(props.acc ?? '');
    // `gateway`: opened for that gateway, which the address field names (nothing passes it today).
    return html`<aim-chat-picker mode="new-chat" .store=${store} .acc=${acc} .gateway=${String(props.gateway ?? '')}></aim-chat-picker>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-chat-picker': AimChatPicker;
    }
}
