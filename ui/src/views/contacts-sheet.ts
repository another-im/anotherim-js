import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { chatAcc, type ChatEntry, type RosterItem } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { presenceTone } from '../state/chat-actions.js';
import { seenShow } from '../state/idle.js';
import { typing } from '../state/typing.js';
import { showStatusDots } from '../state/preferences.js';
import { bookmarks, openRoom, type RoomBookmark } from '../state/bookmarks.js';
import { directories, directoryNote } from '../state/people.js';
import { gateways, gatewayIcon } from '../state/gateways.js';
import { gatewayTabs, gatewayTitle } from '../state/gateway-tab.js';
import { details } from '../state/details.js';
import { modules } from '../edition.js';
import { registerSheet } from './sheets/registry.js';
import { AimChatPicker } from './chat-picker.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icon.js';
import { shortJid } from './format.js';
import { BookmarkEditor, BookmarksPage, bookmarkLine, bookmarkPageStyles, removeBookmark } from './bookmark-pages.js';
import { RosterPage, rosterPageStyles } from './roster-page.js';
import type { ContactsNav, ContactsPage, ContactsPageSpec } from './contacts-nav.js';
import { rename, remove } from './contact-edits.js';
import './sheet.js';
import './avatar.js';
import './add-contact-sheet.js';
import './find-people-sheet.js';
import './gateway-find-sheet.js';

/** The rows a search leaves: a caseless substring of the address or the name. */
function matches(q: string, jid: string, name: string): boolean {
    return !q || jid.toLowerCase().includes(q) || name.toLowerCase().includes(q);
}

/** One of the ways in along the top: what it opens, and why not when it cannot. */
interface Action {
    id: string;
    label: string;
    icon: IconName;
    run: () => void;
    disabled?: boolean;
    /** The dim line under it: why it is greyed out. */
    note?: string;
}

/**
 * Contacts & Bookmarks, the account menu's Contacts (the user, 2026-10-22:
 * "contacts should be separate thing and should be called from main menu --
 * that way it will have "Add contact", move "Find people" here (if server
 * supports), add "Manage roster" - and XMPP bookmarks go here", and "the
 * Contacts entry - opens Contacts & Bookmarks with roster management, find
 * people or add contact, or find contact in external network -- it is all
 * goes under Contacts"). For the account in front:
 *
 *   a search field, filtering the lists below as it is typed;
 *   the ways in: Add contact… (add-contact-sheet.ts), Find people… (greyed,
 *   with the reason under it, where the server has no people directory --
 *   state/people.ts `directories`; greyed while that is not known yet, as
 *   "Checking for a people directory…", #45),
 *   one Find on <network>… per gateway the account is linked to
 *   (gateway-find-sheet.ts), each a sheet of its own over this one; Show
 *   roster… (roster-page.ts) and Manage bookmarks… (bookmark-pages.ts),
 *   pages inside this sheet (contacts-nav.ts);
 *   the contacts, the roster under its groups, each with its presence dot:
 *   a tap opens the chat, "…" (or a right-click) the contact's verbs;
 *   the rooms, the account's bookmarks (XEP-0402) with where each join
 *   stands: a tap opens the room, joining it first when we are not in it,
 *   "…" Edit bookmark… (the editor, a page here) and Remove bookmark….
 *
 * The search hides the ways in, so what it found is at the top.
 *
 * A page opened here takes the sheet's heading, with a back arrow before
 * it; Esc and the Android back gesture go back a page first (`Ui.onBack`
 * under `sheetId`), and the ✕ closes the sheet from any page. `start` opens
 * the element on a page, the Contacts page under it.
 */
@customElement('aim-contacts-sheet')
export class AimContactsSheet extends LitElement {
    static override styles = [
        // The form's rules first, so the picker's search field keeps its own look.
        formStyles,
        AimChatPicker.styles,
        rosterPageStyles,
        bookmarkPageStyles,
        css`
            .entry {
                display: flex;
                align-items: center;
            }

            .entry .picker-row {
                flex: 1;
                min-width: 0;
            }

            .action-icon {
                display: grid;
                flex: none;
                place-items: center;
                width: 44px;
                height: 44px;
                border-radius: 50%;
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent);
            }

            .picker-row:disabled .action-icon {
                background: var(--field);
                color: var(--text-dim);
            }

            .row-more {
                display: grid;
                flex: none;
                place-items: center;
                width: 34px;
                height: 34px;
                margin-right: 8px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .row-more:hover,
            .row-more:focus-visible {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .back {
                margin-right: 4px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The sheet's id in the stack, under which a step back comes here first (`Ui.onBack`). */
    @property({ type: Number }) sheetId = 0;
    /** The pages to open on, over the Contacts page, the last in front. */
    @property({ attribute: false }) start: ContactsPageSpec[] = [];
    @state() private query = '';
    @state() private roster: RosterItem[] = [];
    @state() private rev = 0;
    /** The pages over the Contacts page, the last in front; none on the Contacts page. */
    @state() private pages: ContactsPage[] = [];
    #off: Array<() => void> = [];
    #reading = false;
    #again = false;
    /** The page in front moved: where the focus goes once it is drawn. */
    #focus: string | null = null;

    /** What the pages ask of the sheet. */
    readonly #nav: ContactsNav = navOf(this);

    /** The account's roster as last read, for the pages. */
    get rosterItems(): RosterItem[] {
        return this.roster;
    }

    override connectedCallback() {
        super.connectedCallback();
        this.roster = this.acc === this.store.state.activeAccount ? this.store.state.roster : [];
        const bump = () => this.rev++;
        const marks = bookmarks(this.store);
        const dirs = directories(this.store);
        this.#off = [
            this.store.subscribe(bump),
            marks.subscribe(bump),
            dirs.subscribe(bump),
            gateways(this.store).subscribe(bump),
            this.store.backend.on('roster', 'Changed', (a) => String(a.acc ?? '') === this.acc && void this.#read()),
        ];
        if (this.sheetId) this.#off.push(this.store.ui.onBack(this.sheetId, () => this.back()));
        void marks.refresh(this.acc);
        dirs.ensure(this.acc);
        gateways(this.store).ensure(this.acc);
        void this.#read();
        if (!this.pages.length && this.start.length) this.pages = this.start.map((p) => this.#page(p));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
        for (const p of this.pages) p.dispose();
        this.pages = [];
    }

    /** The page in front: its kind, or 'contacts' on the first page. */
    get page(): ContactsPageSpec['kind'] | 'contacts' {
        return this.pages.at(-1)?.kind ?? 'contacts';
    }

    /** Open a page over the one in front. */
    push(spec: ContactsPageSpec): void {
        this.pages = [...this.pages, this.#page(spec)];
        this.#focus = this.pages.at(-1)!.focus?.() ?? '.back';
    }

    /** Back one page; false on the Contacts page, where a step back closes the sheet. */
    back(): boolean {
        const top = this.pages.at(-1);
        if (!top) return false;
        // The page's own step first (the roster's selection).
        if (top.back?.()) {
            this.requestUpdate();
            return true;
        }
        top.dispose();
        this.pages = this.pages.slice(0, -1);
        // Back on the Contacts page, onto the way in that opened it.
        this.#focus = this.pages.length ? '.back' : top.kind === 'bookmark' ? '#contacts-search' : `.action[data-action="${top.kind}"]`;
        return true;
    }

    #page(spec: ContactsPageSpec): ContactsPage {
        switch (spec.kind) {
            case 'roster':
                return new RosterPage(this.#nav);
            case 'bookmarks':
                return new BookmarksPage(this.#nav);
            case 'bookmark':
                return new BookmarkEditor(this.#nav, spec.jid);
        }
    }

    override updated() {
        const sel = this.#focus;
        if (sel === null) return;
        this.#focus = null;
        // A new page starts at its top.
        const body = this.renderRoot.querySelector('aim-sheet')?.shadowRoot?.querySelector<HTMLElement>('.body');
        if (body) body.scrollTop = 0;
        const el = this.renderRoot.querySelector<HTMLElement>(sel);
        // Not into a field on a phone, where focusing one pops the keyboard (sheet.ts).
        if (el?.matches('input') && innerWidth < 600) this.renderRoot.querySelector<HTMLElement>('.back')?.focus();
        else el?.focus();
    }

    /** Read the roster again, once more if it changed meanwhile; the page in front is told. */
    async #read(): Promise<void> {
        if (this.#reading) {
            this.#again = true;
            return;
        }
        this.#reading = true;
        do {
            this.#again = false;
            this.roster = await this.store.api.rosterGet(this.acc).catch(() => this.roster);
        } while (this.#again);
        this.#reading = false;
        for (const p of this.pages) p.rosterChanged?.();
    }

    /** The ways in along the top. */
    actions(): Action[] {
        const acc = this.acc;
        const open = (kind: string, props: Record<string, unknown> = {}) => () => {
            this.#close();
            this.store.ui.open(kind, { acc, ...props });
        };
        const directory = directories(this.store).has(acc);
        const out: Action[] = [
            { id: 'add-contact', label: t('Add contact…'), icon: 'personAdd', run: open('add-contact') },
            {
                id: 'find-people',
                label: t('Find people…'),
                icon: 'search',
                run: open('find-people'),
                // Greyed while it is not known yet either (#45).
                disabled: directory !== true,
                note: directoryNote(directory),
            },
        ];
        if (modules.transports) {
            for (const g of gatewayTabs(this.store, acc)) {
                out.push({
                    id: `gateway:${g.jid}`,
                    label: t('Find on {network}…', { network: gatewayTitle(g) }),
                    icon: gatewayIcon(g.kind),
                    run: open('gateway-find', { gateway: g.jid }),
                });
            }
        }
        out.push(
            { id: 'roster', label: t('Show roster…'), icon: 'group', run: () => this.push({ kind: 'roster' }) },
            { id: 'bookmarks', label: t('Manage bookmarks…'), icon: 'bookmark', run: () => this.push({ kind: 'bookmarks' }) },
        );
        return out;
    }

    /** The account's chat-list rows, by JID, for the presence dots. */
    #chats(): Map<string, ChatEntry> {
        const s = this.store.state;
        const out = new Map<string, ChatEntry>();
        for (const c of s.chats) if (chatAcc(c, s.activeAccount) === this.acc) out.set(c.jid, c);
        return out;
    }

    /*
     * One <aim-sheet> for every page, so a page change is a new heading and
     * body in the same card: the focus it was opened with, its scrim and its
     * typed-text guard stay the sheet's.
     */
    override render() {
        void this.rev;
        const top = this.pages.at(-1);
        return html`<aim-sheet
            heading=${top ? top.heading() : t('Contacts & Bookmarks')}
            data-page=${top ? top.kind : 'contacts'}
            ?close-first=${!top}
            style="--sheet-width: 560px; --sheet-height: 80%; --pad: 12px; --sheet-body: var(--background)"
        >
            ${top
                ? html`<button slot="lead" type="button" class="tool back" title=${t('Back')} @click=${() => this.back()}>
                      ${icon('arrowBack', 18)}<span class="sr-only">${t('Back')}</span>
                  </button>`
                : nothing}
            ${top ? top.body() : this.#contactsPage()} ${top ? top.actions() : nothing}
        </aim-sheet>`;
    }

    /** The first page: the search, the ways in, the contacts and the rooms. */
    #contactsPage() {
        const q = this.query.trim().toLowerCase();
        const chats = this.#chats();
        const people = this.roster
            .filter((r) => r.jid !== this.acc && matches(q, r.jid, r.name ?? ''))
            .sort((a, b) => (a.name || a.jid).localeCompare(b.name || b.jid));
        const groups = [...new Set(people.flatMap((r) => r.groups ?? []))].sort((a, b) => a.localeCompare(b));
        const sections = [...groups.map((g) => [g, people.filter((r) => r.groups?.includes(g))] as const), [groups.length ? t('No group') : t('Contacts'), people.filter((r) => !r.groups?.length)] as const];
        const all = bookmarks(this.store).list(this.acc);
        const rooms = (all ?? []).filter((b) => matches(q, b.jid, b.name));
        const nothingFound = q && !people.length && !rooms.length;
        return html`<div class="picker-search">
                ${icon('search', 20)}
                <input
                    id="contacts-search"
                    type="text"
                    autofocus
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder=${t('Search contacts and rooms')}
                    .value=${this.query}
                    @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
                />
            </div>
            ${q ? nothing : html`<ul class="picker-list contact-actions">${this.actions().map((a) => this.#action(a))}</ul>`}
            <ul class="picker-list contact-list">
                ${sections.map(([title, rows], i) =>
                    rows.length
                        ? html`<li class="section" data-section=${i < groups.length ? 'group' : 'contacts'}>${title}</li>
                              ${rows.map((r) => this.#contact(r, chats.get(r.jid)))}`
                        : nothing,
                )}
                ${rooms.length ? html`<li class="section" data-section="rooms">${t('Rooms')}</li>${rooms.map((b) => this.#room(b))}` : nothing}
                ${nothingFound ? html`<li><p class="empty">${t('Nothing matches.')}</p></li>` : nothing}
                ${!q && !people.length && !rooms.length ? html`<li><p class="empty">${t('No contacts yet.')}</p></li>` : nothing}
            </ul>`;
    }

    #action(a: Action) {
        return html`<li>
            <button type="button" class="picker-row action" data-action=${a.id} ?disabled=${!!a.disabled} @click=${a.run}>
                <span class="action-icon">${icon(a.icon, 22)}</span>
                <span class="who">
                    <span class="name">${a.label}</span>
                    ${a.note ? html`<span class="sub note">${a.note}</span>` : nothing}
                </span>
            </button>
        </li>`;
    }

    #contact(r: RosterItem, chat: ChatEntry | undefined) {
        const name = r.name || shortJid(r.jid);
        const engaged = typing(this.store).engaged(this.acc, r.jid);
        const show = chat ? seenShow(chat.presence, chat.idle_since, Date.now(), engaged) : '';
        const tone = presenceTone(show);
        const menu = (e: MouseEvent) => this.#contactMenu(e, r, chat);
        return html`<li class="entry contact" data-jid=${r.jid}>
            <button type="button" class="picker-row open" data-jid=${r.jid} @click=${() => this.#openContact(r.jid)} @contextmenu=${menu}>
                <span class="face">
                    <aim-avatar style="--size:40px" .acc=${this.acc} .jid=${r.jid} .name=${name}></aim-avatar>
                    ${tone && showStatusDots(this.store) ? html`<span class="dot dot--${tone}" data-presence=${show}></span>` : nothing}
                </span>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="sub">${r.jid}</span>
                </span>
            </button>
            <button type="button" class="row-more" aria-label=${t('More')} title=${t('More')} @click=${menu}>${icon('moreHoriz', 18)}</button>
        </li>`;
    }

    #room(b: RoomBookmark) {
        const name = b.name || b.jid.split('@')[0] || b.jid;
        const menu = (e: MouseEvent) => this.#roomMenu(e, b);
        return html`<li class="entry room" data-jid=${b.jid}>
            <button type="button" class="picker-row open" data-jid=${b.jid} @click=${() => this.#openRoom(b)} @contextmenu=${menu}>
                <aim-avatar style="--size:40px" .acc=${this.acc} .jid=${b.jid} .name=${name} room></aim-avatar>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="sub">${b.jid} · ${bookmarkLine(b)}</span>
                </span>
            </button>
            <button type="button" class="row-more" aria-label=${t('More')} title=${t('More')} @click=${menu}>${icon('moreHoriz', 18)}</button>
        </li>`;
    }

    /** A contact's verbs: the chat, a call where they can take one, their page, Rename… and Remove…. */
    contactItems(r: RosterItem, chat: ChatEntry | undefined): MenuItem[] {
        const store = this.store;
        const acc = this.acc;
        const row = chat ?? ({ jid: r.jid, name: r.name ?? '', groupchat: false, source: 'roster', unread: 0, unread_mentions: 0, autojoin: false } as ChatEntry);
        const items: Array<MenuItem | false> = [
            { label: t('Open chat'), icon: 'openInNew', run: () => this.#openContact(r.jid) },
            row.callable === true && { label: t('Start call'), icon: 'call', run: () => (this.#close(), store.startCall(r.jid)) },
            { label: t('Details…'), icon: 'info', run: () => (this.#close(), details(store).open(acc, r.jid, false)) },
            { label: t('Rename…'), icon: 'edit', separator: true, run: () => void rename(store, acc, row, r.name || '') },
            { label: t('Remove…'), icon: 'trash', danger: true, run: () => void remove(store, acc, row) },
        ];
        return items.filter((i): i is MenuItem => !!i);
    }

    /** A bookmark's verbs: open it, edit it, remove it. */
    roomItems(b: RoomBookmark): MenuItem[] {
        return [
            { label: t('Open chat'), icon: 'openInNew', run: () => this.#openRoom(b) },
            { label: t('Edit bookmark…'), icon: 'edit', separator: true, run: () => this.push({ kind: 'bookmark', jid: b.jid }) },
            { label: t('Remove bookmark…'), icon: 'trash', danger: true, run: () => void removeBookmark(this.store, this.acc, b) },
        ];
    }

    #contactMenu(e: MouseEvent, r: RosterItem, chat: ChatEntry | undefined) {
        e.preventDefault();
        this.store.ui.menu({ x: e.clientX, y: e.clientY, title: r.name || r.jid, items: this.contactItems(r, chat) });
    }

    #roomMenu(e: MouseEvent, b: RoomBookmark) {
        e.preventDefault();
        this.store.ui.menu({ x: e.clientX, y: e.clientY, title: b.name || b.jid, items: this.roomItems(b) });
    }

    #openContact(jid: string) {
        this.#close();
        void this.store.openChat(jid, this.acc);
    }

    #openRoom(b: RoomBookmark) {
        this.#close();
        void openRoom(this.store, this.acc, b.jid);
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

/** The nav a page is given: the sheet's store and account as they are now, and its moves. */
function navOf(sheet: AimContactsSheet): ContactsNav {
    return {
        get store() {
            return sheet.store;
        },
        get acc() {
            return sheet.acc;
        },
        roster: () => sheet.rosterItems,
        push: (page) => sheet.push(page),
        back: () => void sheet.back(),
        closeSheet: () => sheet.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true })),
        update: () => sheet.requestUpdate(),
    };
}

// The roster manager, Manage bookmarks and the bookmark editor were sheet
// kinds of their own (roster, bookmarks, bookmark); nothing opened them but
// this sheet and no link names them, so they are its pages now and gone.
registerSheet('contacts', (props, { store, id }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-contacts-sheet .store=${store} .acc=${acc} .sheetId=${id}></aim-contacts-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-contacts-sheet': AimContactsSheet;
    }
}
