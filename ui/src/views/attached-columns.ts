import { css, html, nothing, type CSSResult, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { sameChat, type ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { AttachedSpec } from '../state/ui.js';
import { DETAILS_COLUMN_WIDTH, columnTaken, dialogMeta, type DialogMode } from '../state/dialogs.js';
import { DETAILS_KINDS, MIN_CHAT_BESIDE_COLUMN, details, storeEnv } from '../state/details.js';
import { CONSOLE_DEFAULT_WIDTH, CONSOLE_MIN_WIDTH, xmlConsoleDock } from '../state/xml-console-dock.js';
import { onDismissLayer } from '../state/shell.js';
import { DIALOG_MODE } from '../state/preferences.js';
import { onCustomCss } from '../state/custom-css.js';
import { isMtproto, mtprotoPeer } from '../state/mtproto.js';
import { isSecret, personOf } from '../state/secret-chat.js';
import { dialogRenderer } from './sheets/registry.js';
import { slotSize } from './overlays.js';
import { keepColumnWidth, keptColumnWidth } from '../state/sizes.js';
import { t } from '../i18n/index.js';
import { modules } from '../build-config.js';
import { roomThreads } from '../state/room-threads.js';
import './column-divider.js';
import './mux-lobby.js';

/** The narrowest a dragged right column goes: a page's, a room's people. */
const COLUMN_MIN = 260;
const MEMBERS_MIN = 200;
/** The members' column until dragged (--members-width's fallback). */
const MEMBERS_WIDTH = 320;

/** A MUX room's members' width beside the chat. */
const LOBBY_WIDTH = 280;

/*
 * The dialogs drawn beside the chat (each dialog is modal or attached):
 * the columns of `Ui.state.attached`
 * (state/ui.ts), in slot order -- the right column (the open chat's page,
 * a room's people, or another companion: contacts, service discovery and
 * the like), then the XML console at the window's edge
 * with its edge to drag -- each drawn by its kind's renderer with
 * `mode: 'attached'` (views/sheets/registry.ts), the details column's
 * page for the open chat on the account in front (`follow: 'open-chat'`).
 *
 * It measures the room a column has (the panes less the list, its divider
 * and the narrowest chat, MIN_CHAT_BESIDE_COLUMN) and tells the dialogs
 * (`Ui.setRoom`), which say what is on screen (`Ui.visible`,
 * state/dialogs.ts `slotVisible`, which also asks Preferences'
 * `dialog_mode`): the console takes its share first; the details column
 * steps aside before it and waits out of sight; the console, and any other
 * companion in the right column, with no room (or Popups chosen, or a
 * phone) is drawn over the whole window instead, the
 * same kind as a sheet, and back beside the chat when there is room again.
 *
 * A controller of the shell's rather than an element of its own: the
 * columns stay in the shell's tree, so its styles reach them. The right
 * column is the chat view's child in its slot "column", under the chat's
 * header, so the header and the window's buttons keep the whole width;
 * the docked console is the panes' own child
 * (`.panes > aside.console`) at the window's edge, header and all; the
 * console over the window sits in the shell's tree where it always did,
 * under the sheets. The shell places `beside()` in the chat view,
 * `edge()` in its panes after it and `over()` after them, raises the chat
 * view while `companionOver()`, and takes `attachedColumnsStyles` (the
 * hairline, the widths, the phone rule).
 *
 * Esc and the Android back gesture put them away as a lower layer
 * (state/shell.ts `onDismissLayer`), after the shell's add-account sheet
 * and before anything below: the console first (put away, recording on),
 * then the right column (a companion's own page back first, `Ui.back`),
 * as the shell did.
 */

/**
 * The columns' CSS, for the shell's styles: the panes' children are styled
 * from the shell's shadow root. The details column's chat-side colours stay
 * the shell's own rule (`chatSide('.details')`), before this.
 */
export const attachedColumnsStyles: CSSResult = css`
    /* The conversation's details beside the chat (details_pane
       sidebar): a fixed column with a hairline between, the sheet
       inside drawn inline rather than over a scrim. */
    aside.details {
        position: relative;
        display: flex;
        flex-direction: column;
        flex: 0 0 auto;
        width: var(--details-width, 340px);
        min-height: 0;
        min-width: 0;
        border-left: var(--hairline-width) solid var(--hairline);
        background: var(--surface);
    }

    /* A companion over the window for want of a column: the sheet inside
       is the card, the box is only where the kind's size is said. */
    .attached-over {
        display: contents;
    }

    /* A room's members: a list as wide as the chat list on the left (the
       owner, 2026-12-03: the same weight as the roster's column, its own
       header at the window's top with the window's buttons in it; it was
       264px after Fluux's 256px pane). The room measured for it is the
       wider page's (MUC_PEOPLE_META). */
    aside.details.members {
        width: var(--members-width, 320px);
    }

    /* The XML console docked at the right edge (state/xml-console-dock.ts),
       its width the reader's (--console-width, within the room). */
    aside.console {
        display: flex;
        flex-direction: column;
        flex: 0 0 auto;
        width: var(--console-width, 380px);
        min-height: 0;
        min-width: 0;
        border-left: var(--hairline-width) solid var(--hairline);
        background: var(--surface);
    }

    /* The right column's edge to drag lies over its hairline, inside it. */
    aside.details > aim-column-divider {
        position: absolute;
        inset-block: 0;
        inset-inline-start: 0;
        margin: 0;
        margin-inline-start: -3px;
    }

    /* One pane at phone width: no column beside it; the details are a
       sheet there and the console is over the window. */
    @media (max-width: 720px) {
        aim-column-divider,
        aside.console,
        aside.details {
            display: none;
        }
    }
`;

/** What the controller needs of its host: the shell, whose render root holds the panes and the list. */
type Host = ReactiveControllerHost & HTMLElement & { readonly renderRoot: HTMLElement | DocumentFragment };

export class AttachedColumns implements ReactiveController {
    #host: Host;
    #store: () => Store;
    #offs: (() => void)[] = [];
    /** What the shell last drew from: the columns, their widths, what is on screen, the room. */
    #drawn = '';
    /** Watches the panes and the list (its divider) for the room a column has. */
    #roomWatch: ResizeObserver | undefined;
    /** The panes element the watch is on. */
    #roomWatched: HTMLElement | undefined;
    /** The chat and the account in front when last looked, for `Ui.chatChanged`. */
    #chat = '';
    /** The chat the room was last measured for: another one may bring a threads list or take one away. */
    #measuredChat = '';
    /** The threads list's width the room was last measured with. */
    #threadsList = 0;

    constructor(host: Host, store: () => Store) {
        this.#host = host;
        this.#store = store;
        host.addController(this);
    }

    hostConnected(): void {
        const store = this.#store();
        const ui = store.ui;
        // The policy is told this window's open chat and preferences.
        ui.useEnv(() => storeEnv(store));
        this.#drawn = this.#key();
        this.#chat = this.#chatKey();
        this.#offs = [
            ui.subscribe(() => {
                const now = this.#key();
                if (now === this.#drawn) return;
                this.#drawn = now;
                this.#host.requestUpdate();
            }),
            // Another chat or account in front: the chat-bound companions
            // that are not its go.
            store.subscribe(() => {
                const now = this.#chatKey();
                if (now === this.#chat) return;
                this.#chat = now;
                ui.chatChanged(store.state.activeAccount, store.state.openChat);
            }),
            // The column's controller made now, so a room opened brings its people up.
            details(store).subscribe(() => this.#host.requestUpdate()),
            // The console's capture made, or stopped.
            xmlConsoleDock(store).subscribe(() => this.#host.requestUpdate()),
            // A room's threads list beside the feed came or went (room-threads.ts):
            // measured once the chat view has drawn it.
            ...(modules.threads ? [roomThreads(store).subscribe(() => setTimeout(() => this.#threadsListMoved(), 0))] : []),
            store.subscribe(() => {
                const now = this.#chatKey();
                if (now === this.#measuredChat) return;
                this.#measuredChat = now;
                setTimeout(() => this.#threadsListMoved(), 0);
            }),
            onDismissLayer(
                () => this.#dismiss(),
                () => {
                    const store = this.#store();
                    return xmlConsoleDock(store).shown || (details(store).visible && this.#detailsDrawn());
                },
            ),
            // Popups, Auto or Beside the chat picked: the columns move now.
            store.settings.subscribe((key) => {
                if (key === DIALOG_MODE) ui.envChanged();
            }),
            // Custom CSS may say where the side panel goes (--side-panel).
            onCustomCss(() => ui.envChanged()),
        ];
    }

    hostDisconnected(): void {
        for (const off of this.#offs) off();
        this.#offs = [];
        this.#store().ui.useEnv(null);
        this.#roomWatch?.disconnect();
        this.#roomWatch = undefined;
        this.#roomWatched = undefined;
    }

    hostUpdated(): void {
        this.#watchRoom();
    }

    #chatKey(): string {
        const s = this.#store().state;
        return `${s.activeAccount}\n${s.openChat}`;
    }

    #key(): string {
        const ui = this.#store().ui;
        const cols = ui.state.attached.map((a) => `${a.id}:${a.columnWidth ?? ''}`).join(',');
        return `${cols} ${ui.visible('details')} ${ui.visible('console')} ${ui.room}`;
    }

    /**
     * A step back: the XML console put away, recording on -- the rightmost
     * column, or the whole window over everything -- then the details
     * column, while it draws a page.
     */
    #dismiss(): boolean {
        const store = this.#store();
        const dock = xmlConsoleDock(store);
        if (dock.shown) {
            dock.hide();
            return true;
        }
        const a = store.ui.attached('details');
        if (a && !DETAILS_KINDS.has(a.kind)) return store.ui.back(a.id);
        const d = details(store);
        if (!d.visible || !this.#detailsDrawn()) return false;
        d.close();
        return true;
    }

    /** Whether the details column draws a page: a room's people are only drawn beside a room. */
    #detailsDrawn(): boolean {
        const s = this.#store().state;
        const chat = s.chats.find((c) => sameChat(c, s.activeAccount, s.openChat));
        return details(this.#store()).panel !== 'people' || !!chat?.groupchat;
    }

    /**
     * The right column, for the chat view's slot "column" under its header
     * (the column takes the chat's room, not the header's with the window's
     * buttons): `chat` is the open chat's row as
     * the shell drew it.
     */
    beside(chat: ChatEntry | null): TemplateResult {
        return html`${this.#details(chat)}`;
    }

    /** The column at the window's edge, for the panes after the chat: the docked XML console. */
    edge(): TemplateResult {
        return html`${this.#console()}`;
    }

    /** Whether the right column's companion is drawn over the window from its place (`#companion`). */
    companionOver(): boolean {
        const ui = this.#store().ui;
        const a = ui.attached('details');
        return !!a && !DETAILS_KINDS.has(a.kind) && !ui.visible('details') && dialogMeta(a.kind).noRoom === 'modal';
    }

    /**
     * The open chat's details beside it, while the column is up and has room
     * (state/details.ts): the contact's page or the room's, or the room's
     * people. Keyed by the chat and the page, since either page reads its
     * subject once, when it connects; the column follows the open chat.
     */
    #details(chat: ChatEntry | null) {
        const store = this.#store();
        const a = store.ui.attached('details');
        if (!a) return nothing;
        // A companion without its column is drawn over the window from the same place.
        if (!DETAILS_KINDS.has(a.kind)) return this.#companion(a, store.ui.visible('details'));
        if (!store.ui.visible('details')) return nothing;
        if (!chat) return nothing;
        const acc = store.state.activeAccount;
        // A room's people: no page for a chat that is not a room.
        const people = a.kind === 'muc-people';
        if (people && !chat.groupchat) return nothing;
        // A MUX room's lobby or channel: its room's Members in the people's place.
        if (people && chat.mux_room) return this.#lobby(chat);
        // The column follows the open chat: its own page by its kind, whichever was opened.
        const kind = people ? 'muc-people' : chat.groupchat ? 'muc-details' : 'contact-info';
        // A secret chat's page is its person's: its full JID would read as a
        // room member's private message.
        const subject = isSecret(chat) ? personOf(chat) : isMtproto(chat) ? mtprotoPeer(chat) : chat.jid;
        const page = this.#render(kind, a, 'attached', { acc, jid: subject });
        if (!page) return nothing;
        const edge = people ? this.#edge('members', MEMBERS_WIDTH, MEMBERS_MIN) : this.#edge('details', dialogMeta(kind).columnWidth ?? DETAILS_COLUMN_WIDTH, COLUMN_MIN);
        return html`<aside
            slot="column"
            class="details ${people ? 'members' : ''}"
            style=${edge.width ? `${people ? '--members-width' : '--details-width'}: ${edge.width}px` : ''}
            @close=${() => details(store).close()}
        >
            ${edge.divider}${keyed(`${acc} ${subject} ${people ? 'people' : 'info'}`, page)}
        </aside>`;
    }

    /** A MUX chat's room's Members beside it (state/details.ts toggleLobby), as a plain room's members are. */
    #lobby(chat: ChatEntry) {
        const store = this.#store();
        const acc = store.state.activeAccount;
        return html`<aside slot="column" class="details members lobby" style="--members-width: ${LOBBY_WIDTH}px" @close=${() => details(store).close()}>
            ${keyed(`${acc} ${chat.mux_room}`, html`<aim-mux-lobby inline .store=${store} .acc=${acc} .jid=${chat.jid}></aim-mux-lobby>`)}
        </aside>`;
    }

    /**
     * Another companion in the right column, drawn from its own props at
     * its meta's width (`columnWidth`); its close puts the column away, and
     * Esc pressed in it (its sheet's `take-focus`, `back`) is a step back
     * first, as the shell's Esc is (`Ui.back`).
     *
     * Without room for its column (`noRoom: 'modal'`) it is drawn over the
     * window, sized as its kind's card, from this same place: the box gives
     * way (`display: contents`) and the sheet, modal now, is fixed over
     * everything. One template for both, keyed by the column's id, so a
     * companion that moves between them (a resize past the room, the
     * dialog_mode setting) keeps its element and with it its state --
     * Contacts' page stack and the bookmark editor's fields, service
     * discovery's path; and moving a node to
     * another parent would disconnect it, which lets its pages go.
     */
    #companion(a: AttachedSpec, beside: boolean) {
        const store = this.#store();
        const meta = dialogMeta(a.kind);
        if (!beside && meta.noRoom !== 'modal') return nothing;
        const page = this.#render(a.kind, a, beside ? 'attached' : 'modal');
        if (!page) return nothing;
        const edge = beside ? this.#edge(a.kind, meta.columnWidth ?? DETAILS_COLUMN_WIDTH, COLUMN_MIN) : null;
        const width = edge?.width || meta.columnWidth;
        const style = beside ? (width ? `--details-width: ${width}px` : '') : (slotSize(a.kind) ?? '');
        return html`<aside
            slot="column"
            class=${beside ? 'details companion' : 'attached-over'}
            data-kind=${a.kind}
            style=${style}
            @close=${(e: CustomEvent<{ back?: boolean } | null>) => (e.detail?.back ? store.ui.back(a.id) : store.ui.detach(a.id))}
        >
            ${edge?.divider ?? nothing}${keyed(a.id, page)}
        </aside>`;
    }

    /**
     * The right column's edge to drag (a page's, a room's people, a
     * companion's, each kept by `key`, state/sizes.ts) and the width it
     * says: as dragged, within the room the window leaves the column, else
     * 0 for the column's own. A double-click gives the own width back.
     */
    #edge(key: string, own: number, min: number): { width: number; divider: TemplateResult } {
        const room = this.#store().ui.room;
        const max = Number.isFinite(room) && room > 0 ? Math.max(min, room) : Infinity;
        const kept = keptColumnWidth(key);
        const width = kept ? Math.max(min, Math.min(kept, max)) : 0;
        const divider = html`<aim-column-divider
            .width=${width || own}
            .min=${min}
            .max=${max}
            label=${t('Resize the column')}
            @resize-column=${(e: CustomEvent<{ width: number }>) => {
                keepColumnWidth(key, e.detail.width);
                this.#host.requestUpdate();
            }}
            @reset-column=${() => {
                keepColumnWidth(key, null);
                this.#host.requestUpdate();
            }}
        ></aim-column-divider>`;
        return { width, divider };
    }

    /** The XML console as a column at the right edge, with its edge to drag. */
    #console() {
        const store = this.#store();
        const ui = store.ui;
        const dock = xmlConsoleDock(store);
        const a = ui.attached('console');
        if (!a || !dock.console || !ui.visible('console')) return nothing;
        const room = ui.room;
        // The reader's width, within the room the window leaves.
        const width = columnTaken(dialogMeta(a.kind), room, dock.width);
        return html`<aim-column-divider
                .width=${width}
                .min=${CONSOLE_MIN_WIDTH}
                .max=${Number.isFinite(room) ? room : Infinity}
                label=${t('Resize the XML console')}
                @resize-column=${(e: CustomEvent<{ width: number }>) => dock.setWidth(e.detail.width)}
                @reset-column=${() => dock.setWidth(CONSOLE_DEFAULT_WIDTH)}
            ></aim-column-divider>
            <aside class="console" style="--console-width: ${width}px">${this.#render(a.kind, a, 'attached') ?? nothing}</aside>`;
    }

    /**
     * What is up but has no column now and is drawn over the window
     * instead: the XML console, where it does not dock. (A companion of the
     * right column is drawn over the window from its column's place,
     * `#companion`.)
     */
    over() {
        const store = this.#store();
        const ui = store.ui;
        const a = ui.attached('console');
        const console = a && xmlConsoleDock(store).console && !ui.visible('console') ? this.#render(a.kind, a, 'modal') : undefined;
        return console ?? nothing;
    }

    #render(kind: string, a: AttachedSpec, mode: DialogMode, subject?: { acc: string; jid: string }): TemplateResult | undefined {
        const store = this.#store();
        const render = dialogRenderer(kind);
        if (!render) return undefined;
        return render(a.props, { store, id: a.id, mode, subject, close: () => store.ui.detach(a.id) });
    }

    /**
     * The room a column has: read as the window or the list's divider
     * moves, so the columns step out of the way and back.
     */
    #watchRoom(): void {
        if (typeof ResizeObserver !== 'function') return;
        const root = this.#host.renderRoot;
        const panes = root.querySelector<HTMLElement>('.panes');
        const list = root.querySelector<HTMLElement>('aim-chat-list');
        if (!panes || !list) return;
        // The panes drawn anew (the storage gate or the welcome in their
        // place meanwhile) are new elements: the watch moves to them.
        if (this.#roomWatched === panes) return;
        this.#roomWatch?.disconnect();
        this.#roomWatch = new ResizeObserver(() => this.#measureRoom());
        this.#roomWatch.observe(panes);
        this.#roomWatch.observe(list);
        this.#roomWatched = panes;
        this.#measureRoom();
    }

    /** The width of a room's threads list beside the feed (room-threads.ts), 0 for none: the chat's too. */
    #threadsListWidth(): number {
        return this.#host.renderRoot.querySelector('aim-chat-view')?.shadowRoot?.querySelector<HTMLElement>('aim-room-threads')?.offsetWidth ?? 0;
    }

    /** A threads list came, went or changed width: the room again. */
    #threadsListMoved(): void {
        if (this.#threadsListWidth() !== this.#threadsList) this.#measureRoom();
    }

    /** What a column at the right edge may take with the chat kept at its narrowest. */
    #measureRoom(): void {
        const root = this.#host.renderRoot;
        const panes = root.querySelector<HTMLElement>('.panes');
        const list = root.querySelector<HTMLElement>('aim-chat-list');
        if (!panes || !list) return;
        const divider = root.querySelector<HTMLElement>('aim-pane-divider')?.offsetWidth ?? 0;
        this.#threadsList = this.#threadsListWidth();
        this.#store().ui.setRoom(panes.clientWidth - list.offsetWidth - divider - this.#threadsList - MIN_CHAT_BESIDE_COLUMN);
    }
}
