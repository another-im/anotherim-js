import type { Store } from './store.js';
import { Observable } from './observable.js';
import { sameChat } from '../protocol/model.js';
import { isMtproto, mtprotoPeer } from './mtproto.js';
import { isSecret, personOf } from './secret-chat.js';
import { DIALOG_MODE, ROOM_MEMBERS } from './preferences.js';
import { DETAILS_COLUMN_WIDTH, columnAllowed, currentPlatform, dialogMeta, dialogMode, readEnv, registerDialogMeta, type DialogMeta, type DialogMode } from './dialogs.js';
import type { AttachedSpec, UiEnv } from './ui.js';

/*
 * The page about the open conversation -- the contact's for a 1:1 chat, the
 * room's for a group chat -- and where it is drawn. As a column beside the
 * chat that stays up while the chat is read and written in, as Telegram for
 * macOS keeps its info panel, where Preferences' `dialog_mode` and the
 * window let it (state/dialogs.ts: Auto and Beside the chat wherever it
 * fits on a window wider than a phone, the Android app's tablets too, as
 * in 0.7; Popups never); else as
 * a sheet over the panes, the way `ContactDetailsPage.qml` is pushed in the
 * Qt client. (0.7 had a switch of its own for this column, `details_pane`,
 * folded into `dialog_mode` in 0.8.)
 *
 * The column has no conversation of its own: it always shows the open chat
 * on the active account, so opening another chat with it up shows that
 * one's page, and with no chat open the shell draws nothing. Whether it is
 * up is the dialogs' `details` slot (state/ui.ts). At phone width there is no room beside the
 * chat, and the sheet is opened whatever the preference says.
 *
 * The header's name and the chat-header menu's "Details…" both come here
 * rather than to `store.ui.open`, so the preference is asked in one place.
 *
 * A room's people are the column's other page (the user, 2026-10-13: "people
 * button that opens sidebar with MUC participants"): the header's People
 * button puts them beside the chat where the dialogs may be (they had their
 * own rule in 0.7, beside the chat whatever `details_pane` said; 0.8's one
 * `dialog_mode` covers them too), else a sheet. The column shows one page
 * at a time, and is the right column other companions (contacts, service
 * discovery...) take too: one of them up there is not the details column.
 *
 * And a room opens with them up (the user, 2026-10-20: "we have too much
 * empty space nowadays"): where the dialogs may sit beside the chat, a room
 * opened while the right column is empty brings the people up, unless the person put them
 * away last time -- the pane's close and the People button write
 * `room_members` (Preferences) `0` when they take it down and `1` when they
 * bring it up. The column's details page, if up, is left as it is; a 1:1
 * chat changes nothing.
 */
/** Which page the column shows: the open chat's details, or a room's people. */
export type DetailsPanel = 'info' | 'people';

/*
 * A MUX room's lobby, and any channel of it, puts its room beside the chat
 * in the people's place (the user, 2026-11-27: "In a MUX lobby there must be
 * both the rooms (channels) and the members ... switchable by a button in
 * the title bar"): its Channels, its Members, or both, each toggled by its
 * own button in the chat's header. The people's column is the one they are
 * drawn in (kind `muc-people`, drawn as the lobby for a MUX chat, views/
 * attached-columns.ts), so a plain room's members pane is unchanged and the
 * column follows the open chat between the two. Which of the two is up is
 * this device's (`aim.mux.panels`), Channels to begin with; whether the
 * column comes up by itself on a MUX chat is `aim.mux.lobby` ('0' once put
 * away), as `room_members` is a plain room's. Without room beside the chat
 * (a phone) each button opens its panel as a sheet of its own (`mux-lobby`),
 * one at a time.
 */
/** One of the lobby's two panels. */
export type LobbyPanel = 'channels' | 'members';

/** Which of the lobby's panels are up: never neither (that is the column put away). */
export interface LobbyPanels {
    channels: boolean;
    members: boolean;
}

const PANELS_KEY = 'aim.mux.panels';
const LOBBY_KEY = 'aim.mux.lobby';

function readKey(key: string): string {
    try {
        return localStorage.getItem(key) ?? '';
    } catch {
        return '';
    }
}

function writeKey(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Not kept: this device forgets the choice, nothing else.
    }
}

/** This device's lobby panels: Channels unless it chose otherwise. */
export function lobbyPanels(): LobbyPanels {
    const v = readKey(PANELS_KEY);
    if (v === 'members') return { channels: false, members: true };
    if (v === 'both') return { channels: true, members: true };
    return { channels: true, members: false };
}

function savePanels(p: LobbyPanels): void {
    writeKey(PANELS_KEY, p.channels && p.members ? 'both' : p.members ? 'members' : 'channels');
}

/**
 * The narrowest the chat is let get beside the column. Narrower, the column
 * steps out of the way until the window is wide again, rather than leaving a
 * sliver of chat between the list and the column (the user, 2026-10-16:
 * "Then I open people in group chat and resize window it is overlaying the
 * chat. At some point only contacts and people stays").
 */
export const MIN_CHAT_BESIDE_COLUMN = 380;

/** The open conversation's own page beside it: a contact's (a room member's in a private message too). */
export const CONTACT_INFO_META: DialogMeta = {
    surfaces: ['modal', 'attached'],
    width: '460px',
    slot: 'details',
    columnWidth: DETAILS_COLUMN_WIDTH,
    noRoom: 'hide',
    follow: 'open-chat',
    autoAnyWidth: true,
};
/** A room's own page beside it. */
export const MUC_DETAILS_META: DialogMeta = { ...CONTACT_INFO_META, width: '520px' };
/** A room's people beside it, in the details column's place (its room measured as the wider page's). */
export const MUC_PEOPLE_META: DialogMeta = {
    surfaces: ['modal', 'attached'],
    slot: 'details',
    columnWidth: DETAILS_COLUMN_WIDTH,
    noRoom: 'hide',
    follow: 'open-chat',
    autoAnyWidth: true,
};

/*
 * Said here, where the column's rules live, as well as by the views that
 * draw the three (contact-info.ts, muc-details.ts register their renderers
 * with the same metas): the placement below asks for them whether or not a
 * view was imported.
 */
registerDialogMeta('contact-info', CONTACT_INFO_META);
registerDialogMeta('muc-details', MUC_DETAILS_META);
registerDialogMeta('muc-people', MUC_PEOPLE_META);

/** The kinds that are the details column's pages; anything else in the right column is another companion. */
export const DETAILS_KINDS: ReadonlySet<string> = new Set(['contact-info', 'muc-details', 'muc-people']);

/** The kind the column's page is drawn as: the people, or the open chat's own page by its kind. */
function kindOf(panel: DetailsPanel, groupchat: boolean): string {
    if (panel === 'people') return 'muc-people';
    return groupchat ? 'muc-details' : 'contact-info';
}

/**
 * What the dialog policy is told of this store's page: the window, the room
 * the shell measured, the preferences, and the open chat on the account in
 * front. The shell hands it to `Ui.useEnv` (views/attached-columns.ts).
 */
export function storeEnv(store: Store): UiEnv {
    return { ...readEnv(store), openChat: store.state.openChat, activeAccount: store.state.activeAccount };
}

/*
 * Where the column is is the dialogs' state (state/ui.ts `attached`, the
 * `details` slot; the unified dialogs, the user, 2026-10-27): this class is
 * what the column means -- which page, the people coming up by themselves,
 * `room_members` -- and asks the dialog policy (state/dialogs.ts) where a
 * page goes. It is the column's controller, not its owner: `shown`,
 * `panel` and `visible` read the slot.
 */
export class Details extends Observable {
    #store: Store;
    /** The page last up, kept as before once the column is put away. */
    #panel: DetailsPanel = 'info';
    /** The room the shell measured before a test's `setRoom(false)` took it away. */
    #roomBefore = Infinity;
    /** The open chat last looked at, `acc jid`: a room's people come up once per opening. */
    #seen = '';
    /** What was last told: the slot's occupant and whether it is on screen. */
    #told = '';

    constructor(store: Store) {
        super();
        this.#store = store;
        // Switched to Popups while the column is up: it goes, rather than
        // waiting out of sight for a setting that no longer allows it. Not
        // the people's `room_members`: the person did not put them away.
        // Not in the Android app, which reads no setting and is Auto.
        store.settings.subscribe((key, value) => {
            if (key === DIALOG_MODE && value === 'modal' && this.shown && currentPlatform() !== 'android') store.ui.detach('details');
        });
        store.subscribe(() => this.#opened());
        // The column's watchers are told when the slot moves or the room
        // for it comes or goes, not on every sheet and toast.
        this.#told = this.#state();
        store.ui.subscribe(() => {
            const now = this.#state();
            if (now === this.#told) return;
            this.#told = now;
            this.changed();
        });
    }

    #state(): string {
        const a = this.#spec();
        // A MUX room's panel as a sheet too: its header button is pressed while it is up.
        return `${a ? `${a.id} ${this.visible}` : ''} ${this.lobbySheet() ?? ''}`;
    }

    /** The right column while it is this one's: the people or the open chat's page, not another companion. */
    #spec(): AttachedSpec | undefined {
        const a = this.#store.ui.attached('details');
        return a && DETAILS_KINDS.has(a.kind) ? a : undefined;
    }

    /** Whether the side column is up. It shows `store.state.openChat` on `store.state.activeAccount`. */
    get shown(): boolean {
        return !!this.#spec();
    }

    /**
     * Whether the column is on screen: up, and room for it beside the chat.
     * Up but without room it is kept, out of sight, and comes back with the
     * room; meanwhile what opens a page opens it as the sheet.
     */
    get visible(): boolean {
        return this.shown && this.#store.ui.visible('details');
    }

    /**
     * Whether the column fits beside the chat, said as a yes or no: the
     * shell measures pixels now (`Ui.setRoom`, views/attached-columns.ts);
     * this stays for what said it this way. No room is the room the
     * column needs less one pixel; room again is what was there before.
     */
    setRoom(room: boolean): void {
        const ui = this.#store.ui;
        const fits = ui.room - ui.taken() - DETAILS_COLUMN_WIDTH >= 0;
        if (room === fits) return;
        if (room) {
            ui.setRoom(this.#roomBefore);
            return;
        }
        this.#roomBefore = ui.room;
        ui.setRoom(ui.taken() + DETAILS_COLUMN_WIDTH - 1);
    }

    /** The column's page while it is up. */
    get panel(): DetailsPanel {
        const a = this.#spec();
        return a ? (a.kind === 'muc-people' ? 'people' : 'info') : this.#panel;
    }

    /** The page about `jid`: the column when the preference and the window allow it, else the sheet. */
    open(acc: string, jid: string, groupchat: boolean): void {
        // One page for every person, a room's member in a private message
        // too (contact-info.ts); a room has its own.
        const kind = kindOf('info', groupchat);
        if (this.#mode(kind, acc, jid) === 'attached') {
            this.#show('info', acc, jid, groupchat);
            return;
        }
        this.#store.ui.open(kind, { acc, jid });
    }

    /** Put the column away; the people put away stay away for the next room (`room_members`). */
    close(): void {
        if (!this.shown) return;
        if (this.panel === 'people') {
            if (this.#openMux()) writeKey(LOBBY_KEY, '0');
            else this.#store.settings.set(ROOM_MEMBERS, '0');
        }
        this.#store.ui.detach('details');
    }

    /** Whether the open chat is a MUX room's lobby or channel. */
    #openMux(): boolean {
        const { activeAccount: acc, openChat: jid, chats } = this.#store.state;
        return !!jid && !!chats.find((c) => sameChat(c, acc, jid))?.mux_room;
    }

    /** The lobby's panels up beside the chat now; null while the column does not show them. */
    lobbyShown(): LobbyPanels | null {
        return this.visible && this.panel === 'people' && this.#openMux() ? lobbyPanels() : null;
    }

    /** The lobby's panel open as a sheet (a phone), if one is. */
    lobbySheet(): LobbyPanel | null {
        const s = this.#store.ui.state.sheets.find((x) => x.kind === 'mux-lobby');
        return s ? (s.props.panel === 'members' ? 'members' : 'channels') : null;
    }

    /**
     * A MUX chat header's Channels or Members button (`jid` the open chat,
     * a lobby or a channel): beside the chat it turns its panel on or off,
     * the other one kept (both may be up); the last one turned off puts the
     * column away, and with the column away the button brings it up with
     * its own panel alone. Without room beside the chat its panel is a
     * sheet, one at a time, a second tap taking it away.
     */
    toggleLobby(acc: string, jid: string, which: LobbyPanel): void {
        const sheet = this.#store.ui.state.sheets.find((x) => x.kind === 'mux-lobby');
        if (sheet) {
            this.#store.ui.close(sheet.id);
            if ((sheet.props.panel === 'members' ? 'members' : 'channels') === which) return;
        }
        const up = this.lobbyShown();
        if (up) {
            const next = { ...up, [which]: !up[which] };
            if (!next.channels && !next.members) {
                this.close();
                return;
            }
            savePanels(next);
            this.changed();
            return;
        }
        if (this.#mode('muc-people', acc, jid) === 'attached') {
            savePanels({ channels: which === 'channels', members: which === 'members' });
            writeKey(LOBBY_KEY, '1');
            if (this.shown && this.panel === 'people') this.changed();
            else this.#show('people', acc, jid, true);
            return;
        }
        this.#store.ui.open('mux-lobby', { acc, jid, panel: which });
    }

    /**
     * The header's tap with the details on screen puts them away; otherwise
     * as `open` (the user, 2026-11-03: "this contact info opens when we
     * click to header. but it does not close when we click again"). The
     * column follows the open chat, so up with the info it is this chat's;
     * as a sheet, the one about this `jid` goes.
     */
    toggle(acc: string, jid: string, groupchat: boolean): void {
        const kind = kindOf('info', groupchat);
        const sheet = this.#store.ui.state.sheets.find((s) => s.kind === kind && s.props.acc === acc && s.props.jid === jid);
        if (sheet) this.#store.ui.close(sheet.id);
        else if (this.visible && this.panel === 'info') this.close();
        else this.open(acc, jid, groupchat);
    }

    /** The People button: the room's people in the column, put away by a second tap; a sheet on a phone. */
    togglePeople(acc: string, jid: string): void {
        if (this.visible && this.panel === 'people') {
            this.close();
            return;
        }
        if (this.#mode('muc-people', acc, jid) === 'attached') {
            this.#store.settings.set(ROOM_MEMBERS, '1');
            this.#show('people', acc, jid, true);
        } else this.#store.ui.open('muc-people', { acc, jid });
    }

    /**
     * Where the page goes (state/dialogs.ts `dialogMode`), told the chat
     * really open: the header, the chat header's menu and the encryption
     * bar ask for the open conversation's own page, which may be beside
     * it; the Contacts window's Details… for anyone else gets the sheet
     * (0.7 brought up the column, which showed the open chat instead --
     * wrong once Contacts can itself be that column, 0.8).
     */
    #mode(kind: string, acc: string, jid: string): DialogMode {
        const { openChat, activeAccount, chats } = this.#store.state;
        // A secret chat's header asks for its person (personOf, mtprotoPeer),
        // whose page the column beside it draws: that is the open chat's own
        // page too, so it may attach like any chat's (audit 2026-11-02 U1-4).
        const row = openChat && acc === activeAccount ? chats.find((c) => sameChat(c, acc, openChat)) : undefined;
        const person = row ? (isSecret(row) ? personOf(row) : isMtproto(row) ? mtprotoPeer(row) : '') : '';
        const subject = person && person === jid ? openChat : jid;
        return dialogMode(kind, dialogMeta(kind), { acc, jid: subject }, readEnv(this.#store), { openChat, activeAccount });
    }

    /**
     * A chat opened: a room, where the dialogs may sit beside the chat, with
     * the right column empty and the people not put away last time, gets
     * them up. Up but
     * without room (`setRoom`) they wait out of sight as any column does.
     * Once per opening, so a pane put away stays away while the room is open.
     */
    #opened(): void {
        const { activeAccount: acc, openChat: jid, chats } = this.#store.state;
        const key = jid ? `${acc} ${jid}` : '';
        if (key === this.#seen) return;
        const chat = jid ? chats.find((c) => sameChat(c, acc, jid)) : undefined;
        // A room's row may land after it is opened (a join): asked again then.
        if (jid && !chat) return;
        this.#seen = key;
        if (!chat?.groupchat || this.#store.ui.attached('details') || !columnAllowed(readEnv(this.#store), MUC_PEOPLE_META)) return;
        if (chat.mux_room ? readKey(LOBBY_KEY) === '0' : this.#store.settings.get(ROOM_MEMBERS, '1') === '0') return;
        this.#show('people', acc, jid, true);
    }

    /**
     * Up with this page. The column follows the open chat (the meta's
     * `follow`), so its props only say what it was opened for; the page
     * already up is left as it is, as the column always did.
     */
    #show(panel: DetailsPanel, acc: string, jid: string, groupchat: boolean): void {
        if (this.shown && this.panel === panel) return;
        this.#panel = panel;
        this.#store.ui.attach(kindOf(panel, groupchat), { acc, jid });
    }
}

export function details(store: Store): Details {
    return store.feature('details', (s) => new Details(s));
}
