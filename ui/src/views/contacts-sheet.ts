import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import { chatAcc, type ChatEntry, type RosterItem } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { chatActions } from '../state/chat-actions.js';
import { onStatusDots, presenceDot } from '../state/presence-dot.js';
import { presenceDotMark } from './presence-dot.js';
import { networkBadges } from '../state/network-badge.js';
import { bookmarks, openRoom, type RoomBookmark } from '../state/bookmarks.js';
import { directories, directoryNote } from '../state/people.js';
import { details } from '../state/details.js';
import { statusText } from '../state/one-status.js';
import { registerDialog } from './sheets/registry.js';
import { AimChatPicker } from './chat-picker.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icon.js';
import { shortJid } from './format.js';
import { BookmarkEditor, bookmarkLine, bookmarkPageStyles, removeBookmark } from './bookmark-pages.js';
import type { ContactsNav, ContactsPage, ContactsPageSpec } from './contacts-nav.js';
import { rename, remove } from './contact-edits.js';
import './sheet.js';
import './avatar.js';
import './account-select.js';
import './add-contact-sheet.js';
import './find-people-sheet.js';
import { shownJid } from '../protocol/jid.js';

/** The rows a search leaves: a caseless substring of the address or the name ("tg.another.im" leaves the Telegram contacts). */
function matches(q: string, jid: string, name: string): boolean {
    return !q || jid.toLowerCase().includes(q) || name.toLowerCase().includes(q);
}

/**
 * How long a group change waits for the server's roster push before it is
 * taken as refused. `roster item` is a notify: libtacky sends the roster set
 * and reports nothing back, a refusal (not-allowed, forbidden: a group the
 * server keeps, a shared roster) included, so a change the roster never
 * shows is the only sign of one.
 */
export const ROSTER_CONFIRM_MS = 8000;

/** The Rooms section's key among the folded ones: no group name starts with a NUL. */
const ROOMS = '\u0000rooms';

const byName = (a: string, b: string) => a.localeCompare(b);

function sameGroups(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    const x = [...a].sort();
    const y = [...b].sort();
    return x.every((g, i) => g === y[i]);
}

/** Where a contact's subscription stands, for the verbs that apply to it. */
function standing(r: RosterItem) {
    const sub = r.subscription ?? 'none';
    return { seesUs: sub === 'from' || sub === 'both', weSee: sub === 'to' || sub === 'both', asked: r.ask === 'subscribe' };
}

type Verb = 'subscribe' | 'approve' | 'deny' | 'unsubscribe';

/**
 * The subscription's verbs, each where it applies: a contact's menu offers
 * the ones that apply to them, the selection's the ones that apply to any
 * of it, run for those it applies to.
 */
function presenceVerbs(): Array<{ verb: Verb; label: string; icon: 'eye' | 'check' | 'eyeOff'; applies: (r: RosterItem) => boolean }> {
    return [
        { verb: 'subscribe', label: t('Ask for presence'), icon: 'eye', applies: (r) => !standing(r).weSee && !standing(r).asked },
        { verb: 'approve', label: t('Approve'), icon: 'check', applies: (r) => !standing(r).seesUs },
        { verb: 'deny', label: t('Stop sharing presence'), icon: 'eyeOff', applies: (r) => standing(r).seesUs },
        { verb: 'unsubscribe', label: t('Stop receiving presence'), icon: 'eyeOff', applies: (r) => standing(r).weSee || standing(r).asked },
    ];
}

/**
 * One verb for one contact. "Approve" is the menu's one-way grant: it asks
 * nothing back (`reciprocate: false`, libtacky 1.2.23), "Ask for presence"
 * beside it does that; accepting a request (state/requests.ts) does both.
 */
function presenceVerb(store: Store, wire: Store['api']['wire']['roster'], verb: Verb, acc: string, jid: string): void {
    if (verb === 'approve') store.backend.notify('roster', 'approve', { acc, jid, reciprocate: false });
    else wire[verb]({ acc, jid });
}

/** Their subscription in words, where it is not both ways: '' when it is. */
function subscriptionHint(r: RosterItem): string {
    if (r.subscription === 'both') return '';
    const word = r.subscription === 'to' ? t('You see them') : r.subscription === 'from' ? t('Sees you') : t('Not subscribed');
    return r.ask === 'subscribe' ? t('{subscription}, asked', { subscription: word }) : word;
}

/** One of the ways in, on the left of the bar: what it opens, and why not when it cannot. */
interface Action {
    id: string;
    label: string;
    icon: IconName;
    run: () => void;
    disabled?: boolean;
    /** Why it is greyed out: its hover text, and a toast on a tap. */
    note?: string;
}

/** A section's rows for its check: the set their ticks are in and the JIDs the search shows. */
interface Pick {
    set: Set<string>;
    jids: string[];
}

/**
 * Contacts, the account menu's Contacts: one window for the roster and the
 * bookmarks (the user, 2026-10-25: "make single window for contacts and
 * bookmarks management. interface should be light and minimalistic but
 * useful - in single Contacts window there should be contacts and
 * bookmarks, and be technically roster - we should have groups here and can
 * multi select and move/delete for example"). For the account in front:
 *
 *   a search field, filtering the contacts and the rooms as it is typed (a
 *   group it found no one in is hidden);
 *   the roster by group, then No group (Contacts while there are no groups),
 *   each heading folding its rows away on a tap and counting them, a
 *   group's "…" renaming or deleting it; a row's tap opens the chat and its
 *   "…" (or a right-click) holds the contact's verbs, Groups… among them;
 *   Rooms, the account's bookmarks (XEP-0402) with where each join stands:
 *   a tap opens the room (joining it first when we are not in it), the
 *   row's "…" opens it, ticks Join automatically, edits it (the editor, a
 *   page here) or removes it, and the heading's "…" adds one.
 *
 * A group exists while an item carries it (RFC 6121 2.1.2.5), so every
 * change is `roster item` with the contact's whole list of groups. A change
 * the server's roster push does not show within ROSTER_CONFIRM_MS is said to
 * be refused, in one line over the list.
 *
 * The bar along the bottom has the ways in on its left in both modes, Add
 * contact… (add-contact-sheet.ts, where a Telegram @username is added too)
 * and Find people… (greyed where the server has no people directory --
 * state/people.ts `directories` -- or while that is not known yet, #45; the
 * reason is its hover text and a tap says it in a toast), and on its right
 * Select (the user, 2026-10-25: "in default (non-select) mode there are left
 * side same Add contact Find people - and the right is Select"). Select
 * starts a selection: the rows get the chat picker's round check, a tap on a
 * row ticks it, each section's heading says how many of its rows are ticked
 * and has a check of its own on its right that ticks (or, all ticked,
 * unticks) every row of it the search shows, and the bar's right holds
 * Cancel and Actions: for contacts the subscription's verbs where they apply, Move to
 * group…, Add to group…, Remove from group, Delete from roster and
 * Unsubscribe and delete; for rooms Remove bookmarks…. Esc or the back
 * gesture leave the selection before the sheet.
 *
 * The bookmark editor is a page inside the sheet (contacts-nav.ts): its
 * heading, a back arrow before it; Esc and the Android back gesture go back
 * to the list first (`Ui.onBack` under `sheetId`), and the ✕ closes the
 * sheet from either. `start` opens the element on the editor.
 *
 * Bookmarks, the account menu's own entry (the user, 2026-11-01: "status,
 * profile, saved, contacts, bookmarks, stickers, ..."), is this sheet with
 * `only` set to `rooms`: headed Bookmarks, the search and Rooms alone, and
 * on the bar Add bookmark… in place of Add contact… and Find people….
 */
@customElement('aim-contacts-sheet')
export class AimContactsSheet extends LitElement {
    static override styles = [
        // The form's rules first, so the picker's search field keeps its own look.
        formStyles,
        AimChatPicker.styles,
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

            .entry[data-selected] {
                background: color-mix(in srgb, var(--accent) 10%, transparent);
            }

            .entry .state {
                flex: none;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
            }

            /* The ways in, on the left of the bar; the rest of it to the right. */
            .action {
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }

            .action[data-action='find-people'] {
                margin-right: auto;
            }

            .action[aria-disabled='true'] {
                opacity: 0.5;
                cursor: default;
            }

            .action[aria-disabled='true']:hover {
                background: transparent;
            }

            .action .glyph {
                display: none;
            }

            /* At phone width the ways in are their glyphs, so the bar stays one row. */
            @media (max-width: 520px) {
                .action .glyph {
                    display: grid;
                }

                .action .label {
                    position: absolute;
                    width: 1px;
                    height: 1px;
                    overflow: hidden;
                    clip-path: inset(50%);
                    white-space: nowrap;
                }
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

            /* The round check of a row, the chat picker's (chat-picker.ts .picker-check). */
            .row-check {
                display: grid;
                flex: none;
                place-items: center;
                width: 34px;
                height: 34px;
                margin-right: 4px;
                border-radius: 50%;
            }

            .row-check:hover,
            .row-check:focus-visible {
                background: var(--menu-hover);
            }

            .row-check[aria-pressed='true'] .picker-check {
                opacity: 1;
                background: var(--accent-fill);
                border-color: var(--accent-fill);
            }

            .row-check[aria-pressed='true'] .picker-check svg {
                display: block;
            }

            .group-head {
                display: flex;
                align-items: center;
            }

            .group-toggle {
                display: flex;
                flex: 1;
                align-items: center;
                gap: 6px;
                min-width: 0;
                padding: 10px 14px 6px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
                text-align: left;
            }

            .group-toggle:hover,
            .group-toggle:focus-visible {
                color: var(--text-primary);
            }

            .group-toggle .chev {
                display: grid;
                flex: none;
                transition: transform 0.15s;
            }

            .group-toggle[aria-expanded='false'] .chev {
                transform: rotate(-90deg);
            }

            .group-toggle .group-name {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .group-count {
                flex: none;
                min-width: 20px;
                padding: 0 6px;
                border-radius: 10px;
                background: var(--field);
                font-weight: 500;
                text-align: center;
            }

            .group-empty {
                margin: 0;
                padding: 2px 14px 8px 36px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .roster-error {
                margin: 10px 4px 0;
            }

            /* A section's own count in a selection, before its check. */
            .selection-count {
                flex: none;
                padding: 4px 6px 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
            }

            .back {
                margin-right: 4px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** `rooms`: the bookmarks alone (the account menu's Bookmarks); '' the whole sheet. */
    @property({ type: String }) only: '' | 'rooms' = '';
    /** The sheet's id in the stack, under which a step back comes here first (`Ui.onBack`). */
    @property({ type: Number }) sheetId = 0;
    /** Beside the chat rather than over it (`ctx.mode` 'attached'): its sheet is drawn inline. */
    @property({ type: Boolean, reflect: true }) inline = false;
    /** The pages to open on, over the list, the last in front. */
    @property({ attribute: false }) start: ContactsPageSpec[] = [];
    @state() private query = '';
    @state() private roster: RosterItem[] = [];
    @state() private rev = 0;
    /** The pages over the list, the last in front; none on the list. */
    @state() private pages: ContactsPage[] = [];
    /** Ticking rows rather than opening them. */
    @state() selecting = false;
    /** The last refusal, in words; '' when none. */
    @state() error = '';
    /** The contacts and the rooms ticked, by JID. */
    #picked = new Set<string>();
    #pickedRooms = new Set<string>();
    /** Sections folded away: group names, '' for No group, ROOMS. */
    #folded = new Set<string>();
    /** Groups made here that no item carries yet, of the account listed. */
    #fresh: string[] = [];
    /** The other accounts' groups made here, kept for when they are listed again. */
    #freshOf = new Map<string, string[]>();
    /** Changes sent and not seen in the roster yet: JID to the groups asked for (none: removed), and the batch it went in. */
    #pending = new Map<string, { groups?: string[]; batch: number }>();
    #batch = 0;
    #timers = new Set<ReturnType<typeof setTimeout>>();
    #off: Array<() => void> = [];
    #reading = false;
    #again = false;
    /** The page in front moved: where the focus goes once it is drawn. */
    #focus: string | null = null;
    /** The app's account in front when last seen: a change of it lists the new one. */
    #front = '';

    /** What the pages ask of the sheet. */
    readonly #nav: ContactsNav = navOf(this);

    override connectedCallback() {
        super.connectedCallback();
        this.roster = this.acc === this.store.state.activeAccount ? this.store.state.roster : [];
        this.#front = this.store.state.activeAccount;
        const bump = () => this.rev++;
        const marks = bookmarks(this.store);
        const dirs = directories(this.store);
        this.#off = [
            this.store.subscribe(() => {
                bump();
                this.#follow();
            }),
            marks.subscribe(bump),
            dirs.subscribe(bump),
            // The badges or the dots switched: what the rows' pictures wear.
            networkBadges(this.store).subscribe(bump),
            onStatusDots(this.store, bump),
            this.store.backend.on('roster', 'Changed', (a) => String(a.acc ?? '') === this.acc && void this.#read()),
        ];
        if (this.sheetId) this.#off.push(this.store.ui.onBack(this.sheetId, () => this.back()));
        void marks.refresh(this.acc);
        dirs.ensure(this.acc);
        void this.#read();
        if (!this.pages.length && this.start.length) this.pages = this.start.map((p) => this.#page(p));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off) off();
        this.#off = [];
        for (const p of this.pages) p.dispose();
        this.pages = [];
        for (const timer of this.#timers) clearTimeout(timer);
        this.#timers.clear();
        this.#pending.clear();
    }

    /** The page in front: its kind, or 'contacts' on the list. */
    get page(): ContactsPageSpec['kind'] | 'contacts' {
        return this.pages.at(-1)?.kind ?? 'contacts';
    }

    /** Open a page over the one in front. */
    push(spec: ContactsPageSpec): void {
        this.pages = [...this.pages, this.#page(spec)];
        this.#focus = this.pages.at(-1)!.focus?.() ?? '.back';
    }

    /** A step back: a page first, then the selection; false on the list itself, where a step back closes the sheet. */
    back(): boolean {
        const top = this.pages.at(-1);
        if (top) {
            top.dispose();
            this.pages = this.pages.slice(0, -1);
            this.#focus = this.pages.length ? '.back' : '#contacts-search';
            this.#follow();
            return true;
        }
        if (this.selecting) {
            this.#leave();
            return true;
        }
        return false;
    }

    /**
     * Another account listed (the account selector in the header, the user,
     * 2026-10-31: "the 'Contacts' window ... is looking just great (but still
     * missing account)"): its roster, bookmarks and people directory, the
     * selection and the changes in flight left behind with the old one, the
     * empty groups made here kept with it for when it is listed again.
     */
    switchAccount(acc: string): void {
        if (!acc || acc === this.acc) return;
        // A pick of the window's own, or the follow: the front as it is now is seen.
        this.#front = this.store.state.activeAccount;
        this.#freshOf.set(this.acc, this.#fresh);
        this.#fresh = this.#freshOf.get(acc) ?? [];
        this.#freshOf.delete(acc);
        this.acc = acc;
        this.#leave();
        this.#pending.clear();
        this.error = '';
        this.roster = acc === this.store.state.activeAccount ? this.store.state.roster : [];
        void bookmarks(this.store).refresh(acc);
        directories(this.store).ensure(acc);
        void this.#read();
    }

    /**
     * Another account brought to the front while the window is up lists that
     * one (the user, 2026-11-18: with the Contacts window open, switching the
     * account in use left the old account's list). The window's own selector
     * moves only it. A page open or a selection in hand finishes on the
     * account it was started for first: the follow comes once the last page
     * is closed or the selection ends.
     */
    #follow(): void {
        if (this.pages.length || this.selecting) return;
        const front = this.store.state.activeAccount;
        if (front === this.#front) return;
        this.#front = front;
        if (front) this.switchAccount(front);
    }

    #page(spec: ContactsPageSpec): ContactsPage {
        return new BookmarkEditor(this.#nav, spec.jid);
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

    /** Read the roster again, once more if it changed meanwhile; what it shows of the changes sent is done. */
    async #read(): Promise<void> {
        if (this.#reading) {
            this.#again = true;
            return;
        }
        this.#reading = true;
        do {
            this.#again = false;
            const acc = this.acc;
            const roster = await this.store.api.rosterGet(acc).catch(() => null);
            // The account switched meanwhile: its roster is read instead.
            if (acc !== this.acc) {
                this.#again = true;
                continue;
            }
            if (roster) this.roster = roster;
        } while (this.#again);
        this.#reading = false;
        for (const [jid, p] of this.#pending) {
            const r = this.roster.find((x) => x.jid === jid);
            if (!r || (p.groups && sameGroups(r.groups ?? [], p.groups))) this.#pending.delete(jid);
        }
        // A tick on someone no longer in the roster goes with them.
        for (const jid of this.#picked) if (!this.roster.some((x) => x.jid === jid)) this.#picked.delete(jid);
    }

    // -- what is listed -------------------------------------------------------

    #q(): string {
        return this.query.trim().toLowerCase();
    }

    #items(): RosterItem[] {
        return this.roster.filter((r) => r.jid !== this.acc);
    }

    /** Every group: the roster's and the empty ones made here, by name. */
    groups(): string[] {
        return [...new Set([...this.#items().flatMap((r) => r.groups ?? []), ...this.#fresh])].sort(byName);
    }

    /** The contacts the search shows, by name. */
    #shown(): RosterItem[] {
        const q = this.#q();
        return this.#items()
            .filter((r) => matches(q, r.jid, r.name ?? ''))
            .sort((a, b) => byName(a.name || a.jid, b.name || b.jid));
    }

    /** The rooms the search shows. */
    #shownRooms(): RoomBookmark[] {
        const q = this.#q();
        return (bookmarks(this.store).list(this.acc) ?? []).filter((b) => matches(q, b.jid, b.name));
    }

    /** The ticked contacts the search shows: a tick the search hides is kept but not acted on. */
    selected(): RosterItem[] {
        return this.#shown().filter((r) => this.#picked.has(r.jid));
    }

    /** The ticked rooms the search shows. */
    selectedRooms(): RoomBookmark[] {
        return this.#shownRooms().filter((b) => this.#pickedRooms.has(b.jid));
    }

    /** A contact's groups as last asked for, else as the roster has them. */
    #groupsOf(r: RosterItem): string[] {
        return this.#pending.get(r.jid)?.groups ?? r.groups ?? [];
    }

    /** The account's chat-list rows, by JID, for the presence dots and the calls. */
    #chats(): Map<string, ChatEntry> {
        const s = this.store.state;
        const out = new Map<string, ChatEntry>();
        for (const c of s.chats) if (chatAcc(c, s.activeAccount) === this.acc) out.set(c.jid, c);
        return out;
    }

    // -- selection ------------------------------------------------------------

    #toggle(set: Set<string>, jid: string) {
        if (set.has(jid)) set.delete(jid);
        else set.add(jid);
        this.selecting = true;
        this.requestUpdate();
    }

    /** A section's check: every row of it ticked, or, all of them ticked already, none. */
    #pickSection(p: Pick) {
        const all = p.jids.every((j) => p.set.has(j));
        for (const j of p.jids) {
            if (all) p.set.delete(j);
            else p.set.add(j);
        }
        this.requestUpdate();
    }

    /** Out of selection mode, the ticks let go. */
    #leave() {
        this.selecting = false;
        this.#picked.clear();
        this.#pickedRooms.clear();
        this.requestUpdate();
        this.#follow();
    }

    // -- drawing --------------------------------------------------------------

    /** The ways in, on the left of the bar. */
    actions(): Action[] {
        const acc = this.acc;
        const open = (kind: string) => () => {
            this.#done();
            this.store.ui.open(kind, { acc });
        };
        if (this.only === 'rooms') {
            return [{ id: 'add-bookmark', label: t('Add bookmark…'), icon: 'add', run: () => this.push({ kind: 'bookmark', jid: '' }) }];
        }
        const directory = directories(this.store).has(acc);
        return [
            { id: 'add-contact', label: t('Add contact…'), icon: 'personAdd', run: open('add-contact') },
            {
                id: 'find-people',
                label: t('Find people'),
                icon: 'search',
                run: open('find-people'),
                // Greyed while it is not known yet either (#45).
                disabled: directory !== true,
                note: directoryNote(directory),
            },
        ];
    }

    /*
     * One <aim-sheet> for the list and the editor, so a page change is a new
     * heading and body in the same card: the focus it was opened with, its
     * scrim and its typed-text guard stay the sheet's.
     */
    override render() {
        void this.rev;
        const top = this.pages.at(-1);
        return html`<aim-sheet
            data-sheet="contacts"
            ?inline=${this.inline} ?take-focus=${this.inline}
            heading=${top ? top.heading() : this.only === 'rooms' ? t('Bookmarks') : t('Contacts')}
            data-page=${top ? top.kind : 'contacts'}
            ?close-first=${!top}
            style="--pad: 12px; --sheet-body: var(--background)"
        >
            ${top
                ? nothing
                : html`<aim-account-select
                      slot="header"
                      .store=${this.store}
                      .value=${this.acc}
                      @change=${(e: CustomEvent<string>) => this.switchAccount(e.detail)}
                  ></aim-account-select>`}
            ${top
                ? html`<button slot="lead" type="button" class="tool back" title=${t('Back')} @click=${() => this.back()}>
                      ${icon('arrowBack', 18)}<span class="sr-only">${t('Back')}</span>
                  </button>`
                : nothing}
            ${top ? top.body() : this.#list()} ${top ? top.actions() : this.#bar()}
        </aim-sheet>`;
    }

    /** The list: the search, the groups, No group and Rooms. */
    #list() {
        const q = this.#q();
        const chats = this.#chats();
        const all = this.#items();
        const rows = this.#shown();
        const groups = this.groups();
        const ungrouped = rows.filter((r) => !r.groups?.length);
        const marks = bookmarks(this.store).list(this.acc);
        const rooms = this.#shownRooms();
        return html`<div class="picker-search">
                ${icon('search', 20)}
                <input
                    id="contacts-search"
                    type="text"
                    autofocus
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder=${this.only === 'rooms' ? t('Search rooms') : t('Search contacts and rooms')}
                    .value=${this.query}
                    @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
                />
            </div>
            ${this.error ? html`<p class="error roster-error" role="alert">${this.error}</p>` : nothing}
            <ul class="picker-list contact-list">
                ${this.only === 'rooms'
                    ? nothing
                    : html`${this.#people(q, rows, all, groups, ungrouped, chats)}`}
                ${rooms.length || !q
                    ? this.#section(
                          ROOMS,
                          t('Rooms'),
                          'rooms',
                          rooms.length,
                          rooms.length ? '' : marks === undefined ? t('Loading…') : t('No bookmarks yet.'),
                          () => rooms.map((b) => this.#room(b)),
                          { set: this.#pickedRooms, jids: rooms.map((b) => b.jid) },
                      )
                    : nothing}
                ${q && (this.only === 'rooms' || !rows.length) && !rooms.length ? html`<li><p class="empty">${t('Nothing matches.')}</p></li>` : nothing}
            </ul>`;
    }

    /** The roster's sections: the groups, then No group (Contacts while there are none). */
    #people(q: string, rows: RosterItem[], all: readonly unknown[], groups: string[], ungrouped: RosterItem[], chats: Map<string, ChatEntry>) {
        return html`${groups.map((g) => {
                    const members = rows.filter((r) => r.groups?.includes(g));
                    // A search shows only the groups it found someone in.
                    if (q && !members.length) return nothing;
                    return this.#section(
                        g,
                        g,
                        'group',
                        members.length,
                        members.length ? '' : t('No one in this group yet: add contacts from their menu.'),
                        () => members.map((r) => this.#contact(r, g, chats.get(r.jid))),
                        { set: this.#picked, jids: members.map((r) => r.jid) },
                    );
                })}
                ${ungrouped.length
                    ? this.#section(
                          '',
                          groups.length ? t('No group') : t('Contacts'),
                          'contacts',
                          ungrouped.length,
                          '',
                          () => ungrouped.map((r) => this.#contact(r, '', chats.get(r.jid))),
                          { set: this.#picked, jids: ungrouped.map((r) => r.jid) },
                      )
                    : nothing}
            ${!q && !all.length && !groups.length ? html`<li><p class="empty">${t('No contacts yet.')}</p></li>` : nothing}`;
    }

    /*
     * A way in, a quiet button on the left of the bar. A greyed one stays
     * focusable (aria-disabled, not disabled) so that its reason shows on a
     * hover, is read as its description, and comes up in a toast on a tap.
     */
    #action(a: Action) {
        const run = a.disabled ? () => a.note && this.store.ui.toast(a.note) : a.run;
        return html`<button
            slot="actions"
            type="button"
            class="btn btn--quiet action"
            data-action=${a.id}
            aria-disabled=${a.disabled ? 'true' : nothing}
            title=${a.note ?? a.label}
            @click=${run}
        >
            <span class="glyph">${icon(a.icon, 20)}</span><span class="label">${a.label}</span>
        </button>`;
    }

    /**
     * A section's heading -- folding it on a tap, its count, its "…" (a
     * group's Rename group… and Delete group…, Rooms' Add bookmark…; No group
     * has none), in a selection on its right instead how many of its rows
     * are ticked and its own check -- and, unfolded, its rows or the line
     * saying there are none.
     */
    #section(key: string, title: string, kind: 'group' | 'contacts' | 'rooms', count: number, empty: string, rows: () => unknown, pick: Pick) {
        const searching = !!this.#q();
        const open = searching || !this.#folded.has(key);
        const toggle = () => {
            if (this.#folded.has(key)) this.#folded.delete(key);
            else this.#folded.add(key);
            this.requestUpdate();
        };
        const more =
            kind === 'group'
                ? (e: MouseEvent) => this.#groupMenu(e, key)
                : kind === 'rooms'
                  ? (e: MouseEvent) => this.#roomsMenu(e)
                  : null;
        return html`<li class="group" data-group=${kind === 'rooms' ? nothing : key} data-section=${kind}>
                <div class="group-head">
                    <button type="button" class="group-toggle" aria-expanded=${open ? 'true' : 'false'} ?disabled=${searching} @click=${toggle}>
                        <span class="chev">${icon('keyboardArrowDown', 16)}</span>
                        <span class="group-name">${title}</span>
                        <span class="group-count">${count}</span>
                    </button>
                    ${this.selecting ? this.#sectionPick(title, pick) : more
                        ? html`<button type="button" class="row-more group-more" aria-label=${t('More')} title=${t('More')} @click=${more}>${icon('moreHoriz', 18)}</button>`
                        : nothing}
                </div>
                ${open && empty ? html`<p class="group-empty">${empty}</p>` : nothing}
            </li>
            ${open ? rows() : nothing}`;
    }

    /** A section heading's right in a selection: "{n} selected" of its rows, and the check that ticks them all. */
    #sectionPick(title: string, p: Pick) {
        if (!p.jids.length) return nothing;
        const n = p.jids.filter((j) => p.set.has(j)).length;
        const all = n === p.jids.length;
        return html`<span class="selection-count">${tn('{n} selected', '{n} selected', n)}</span>
            <button
                type="button"
                class="row-check section-check"
                aria-pressed=${all ? 'true' : 'false'}
                aria-label=${t('Select all in {section}', { section: title })}
                title=${t('Select all in {section}', { section: title })}
                @click=${() => this.#pickSection(p)}
            >
                <span class="picker-check">${icon('check', 14)}</span>
            </button>`;
    }

    /** The round check of a row in a selection: a tap ticks it or lets it go. */
    #check(on: boolean, name: string, tick: () => void) {
        return html`<button type="button" class="row-check" aria-pressed=${on ? 'true' : 'false'} aria-label=${t('Select {name}', { name })} title=${t('Select')} @click=${tick}>
            <span class="picker-check">${icon('check', 14)}</span>
        </button>`;
    }

    #contact(r: RosterItem, group: string, chat: ChatEntry | undefined) {
        const name = r.name || shortJid(r.jid);
        // The chat list's dot for the same row (state/presence-dot.ts).
        const dot = chat ? presenceDot(this.store, this.acc, r.jid, chat) : null;
        const menu = (e: MouseEvent) => this.#contactMenu(e, r, chat);
        const on = this.#picked.has(r.jid);
        const tick = () => this.#toggle(this.#picked, r.jid);
        const hint = subscriptionHint(r);
        return html`<li class="entry contact" data-jid=${r.jid} data-in=${group} ?data-selected=${on}>
            <button
                type="button"
                class="picker-row open"
                data-jid=${r.jid}
                aria-pressed=${this.selecting ? (on ? 'true' : 'false') : nothing}
                @click=${this.selecting ? tick : () => this.#openContact(r.jid)}
                @contextmenu=${menu}
            >
                <span class="face" style="--size:40px">
                    <aim-avatar .acc=${this.acc} .jid=${r.jid} .name=${name}></aim-avatar>
                    ${presenceDotMark(dot)}
                </span>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="sub" title=${r.jid}>${statusText(chat?.status ?? '') || r.jid}</span>
                </span>
                ${hint ? html`<span class="state">${hint}</span>` : nothing}
            </button>
            ${this.selecting
                ? this.#check(on, name, tick)
                : html`<button type="button" class="row-more" aria-label=${t('More')} title=${t('More')} @click=${menu}>${icon('moreHoriz', 18)}</button>`}
        </li>`;
    }

    #room(b: RoomBookmark) {
        const name = b.name || b.jid.split('@')[0] || b.jid;
        const menu = (e: MouseEvent) => this.#roomMenu(e, b);
        const on = this.#pickedRooms.has(b.jid);
        const tick = () => this.#toggle(this.#pickedRooms, b.jid);
        return html`<li class="entry room" data-jid=${b.jid} ?data-selected=${on}>
            <button
                type="button"
                class="picker-row open"
                data-jid=${b.jid}
                aria-pressed=${this.selecting ? (on ? 'true' : 'false') : nothing}
                @click=${this.selecting ? tick : () => this.#openRoom(b)}
                @contextmenu=${menu}
            >
                <aim-avatar style="--size:40px" .acc=${this.acc} .jid=${b.jid} .name=${name} room></aim-avatar>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="sub">${b.jid} · ${bookmarkLine(b)}</span>
                </span>
            </button>
            ${this.selecting
                ? this.#check(on, name, tick)
                : html`<button type="button" class="row-more" aria-label=${t('More')} title=${t('More')} @click=${menu}>${icon('moreHoriz', 18)}</button>`}
        </li>`;
    }

    /**
     * The bar (the user, 2026-10-25: "in selection mode in the bottom of
     * window we have a row of buttons, left side - Add contact and Find
     * people [...] and the Cancel and Actions"): the ways in on the left,
     * then Select, or in a selection Cancel and Actions.
     */
    #bar() {
        const ways = this.actions().map((a) => this.#action(a));
        if (!this.selecting) {
            return html`${ways}<button slot="actions" type="button" class="btn btn--quiet select" @click=${() => (this.selecting = true)}>${t('Select')}</button>`;
        }
        const n = this.selected().length + this.selectedRooms().length;
        return html`${ways}<button slot="actions" type="button" class="btn btn--quiet cancel" @click=${() => this.#leave()}>${t('Cancel')}</button>
            <button slot="actions" type="button" class="btn batch" ?disabled=${!n} @click=${(e: MouseEvent) => this.#batchMenu(e)}>${t('Actions')}</button>`;
    }

    // -- menus ----------------------------------------------------------------

    #groupMenu(e: MouseEvent, g: string) {
        e.preventDefault();
        this.store.ui.menu({
            x: e.clientX,
            y: e.clientY,
            title: g,
            items: [
                { label: t('Rename group…'), icon: 'edit', run: () => void this.renameGroup(g) },
                { label: t('Delete group…'), icon: 'trash', danger: true, run: () => void this.deleteGroup(g) },
            ],
        });
    }

    #roomsMenu(e: MouseEvent) {
        e.preventDefault();
        this.store.ui.menu({
            x: e.clientX,
            y: e.clientY,
            title: t('Rooms'),
            items: [{ label: t('Add bookmark…'), icon: 'add', run: () => this.push({ kind: 'bookmark', jid: '' }) }],
        });
    }

    /** A contact's verbs: the chat, a call where they can take one, their page, their groups, Rename…, the subscription's verbs where they apply, Remove…. */
    contactItems(r: RosterItem, chat: ChatEntry | undefined, at: { x: number; y: number }): MenuItem[] {
        const store = this.store;
        const acc = this.acc;
        const wire = store.api.wire.roster;
        const row = chat ?? ({ jid: r.jid, name: r.name ?? '', groupchat: false, source: 'roster', unread: 0, unread_mentions: 0, autojoin: false } as ChatEntry);
        const presence: MenuItem[] = presenceVerbs()
            .filter((v) => v.applies(r))
            .map((v) => ({ label: v.label, icon: v.icon, run: () => presenceVerb(store, wire, v.verb, acc, r.jid) }));
        if (presence[0]) presence[0].separator = true;
        const items: Array<MenuItem | false> = [
            { label: t('Open chat'), icon: 'openInNew', run: () => this.#openContact(r.jid) },
            store.reachOf(row, acc) !== 'no' && { label: t('Start call'), icon: 'call', run: () => (this.#done(), store.startCall(r.jid)) },
            { label: t('Details'), icon: 'info', run: () => (this.#close(), details(store).open(acc, r.jid, false)) },
            { label: t('Groups'), icon: 'group', more: true, separator: true, run: () => this.groupsMenu(r, at) },
            { label: t('Rename…'), icon: 'edit', run: () => void rename(store, acc, row, r.name || '') },
            ...presence,
            { label: t('Remove…'), icon: 'trash', danger: true, separator: true, run: () => void remove(store, acc, row) },
        ];
        return items.filter((i): i is MenuItem => !!i);
    }

    /** A bookmark's verbs: open it, its Join automatically tick, edit it, remove it. */
    roomItems(b: RoomBookmark): MenuItem[] {
        return [
            { label: t('Open chat'), icon: 'openInNew', run: () => this.#openRoom(b) },
            {
                label: t('Join automatically'),
                icon: 'login',
                toggle: true,
                checked: b.autojoin,
                run: () => bookmarks(this.store).save(this.acc, { ...b, autojoin: !b.autojoin }, b),
            },
            { label: t('Edit bookmark…'), icon: 'edit', separator: true, run: () => this.push({ kind: 'bookmark', jid: b.jid }) },
            { label: t('Remove bookmark…'), icon: 'trash', danger: true, run: () => void removeBookmark(this.store, this.acc, b) },
        ];
    }

    #contactMenu(e: MouseEvent, r: RosterItem, chat: ChatEntry | undefined) {
        e.preventDefault();
        const at = { x: e.clientX, y: e.clientY };
        this.store.ui.menu({ ...at, title: r.name || shownJid(r.jid), subtitle: r.name ? shownJid(r.jid) : undefined, items: this.contactItems(r, chat, at) });
    }

    #roomMenu(e: MouseEvent, b: RoomBookmark) {
        e.preventDefault();
        this.store.ui.menu({ x: e.clientX, y: e.clientY, title: b.name || b.jid, items: this.roomItems(b) });
    }

    /** The groups, ticked where the contact is in one: a tick puts them in or takes them out, the menu staying up; New group… last. */
    groupsMenu(r: RosterItem, at: { x: number; y: number }): void {
        const mine = this.#groupsOf(r);
        const items: MenuItem[] = this.groups().map((g) => {
            const has = mine.includes(g);
            return {
                label: g,
                icon: 'group',
                toggle: true,
                checked: has,
                stay: true,
                run: () => {
                    this.setGroups([r], (now) => (has ? now.filter((x) => x !== g) : [...now, g]));
                    this.groupsMenu(r, at);
                },
            };
        });
        items.push({ label: t('New group…'), icon: 'add', separator: items.length > 0, run: () => void this.#newGroup(r) });
        this.store.ui.menu({ ...at, title: t('Groups'), subtitle: r.name || shownJid(r.jid), items });
    }

    /** The selection's actions: the contacts' and the rooms', each acting on its own kind. */
    batchItems(at: { x: number; y: number }): MenuItem[] {
        const sel = this.selected();
        const rooms = this.selectedRooms();
        const acc = this.acc;
        const wire = this.store.api.wire.roster;
        const items: MenuItem[] = [];
        if (sel.length) {
            for (const v of presenceVerbs()) {
                const to = sel.filter(v.applies);
                if (to.length) items.push({ label: v.label, icon: v.icon, run: () => (to.forEach((r) => presenceVerb(this.store, wire, v.verb, acc, r.jid)), this.#leave()) });
            }
            items.push(
                { label: t('Move to group…'), icon: 'group', more: true, separator: items.length > 0, run: () => this.#targetsMenu(sel, 'move', at) },
                { label: t('Add to group…'), icon: 'add', more: true, run: () => this.#targetsMenu(sel, 'add', at) },
            );
            if (sel.some((r) => this.#groupsOf(r).length)) {
                items.push({ label: t('Remove from group'), icon: 'close', run: () => (this.setGroups(sel, () => []), this.#leave()) });
            }
            items.push(
                { label: t('Delete from roster'), icon: 'personRemove', separator: true, run: () => void this.deleteSelected(sel, false) },
                { label: t('Unsubscribe and delete'), icon: 'trash', danger: true, run: () => void this.deleteSelected(sel, true) },
            );
        }
        if (rooms.length) {
            items.push({ label: t('Remove bookmarks…'), icon: 'trash', danger: true, separator: items.length > 0, run: () => void this.removeRooms(rooms) });
        }
        return items;
    }

    #batchMenu(e: MouseEvent) {
        const b = (e.currentTarget as Element).getBoundingClientRect();
        const at = { x: b.right, y: b.top };
        const n = this.selected().length + this.selectedRooms().length;
        if (!n) return;
        this.store.ui.menu({ ...at, title: tn('{n} selected', '{n} selected', n), items: this.batchItems(at) });
    }

    /**
     * Move to group… or Add to group…: the groups, then New group…. A move
     * leaves each contact in that group alone; an add puts it beside theirs.
     */
    #targetsMenu(sel: RosterItem[], how: 'move' | 'add', at: { x: number; y: number }) {
        const into = (g: string) => (how === 'move' ? () => [g] : (now: string[]) => [...now, g]);
        const items: MenuItem[] = this.groups().map((g) => ({ label: g, icon: 'group', run: () => (this.setGroups(sel, into(g)), this.#leave()) }));
        items.push({ label: t('New group…'), icon: 'add', separator: items.length > 0, run: () => void this.#newGroupFor(sel, how) });
        this.store.ui.menu({ ...at, title: how === 'move' ? t('Move to group…') : t('Add to group…'), subtitle: tn('{n} contact selected', '{n} contacts selected', sel.length), items });
    }

    /** New group… for the selection: a name, the group in the list, and the selected moved into it (or added to it). */
    async #newGroupFor(sel: RosterItem[], how: 'move' | 'add') {
        const name = (
            await this.store.ui.prompt({
                title: t('New group'),
                text: how === 'move' ? t('The selected contacts move into it.') : t('The selected contacts are added to it.'),
                label: t('Name'),
                value: '',
                confirm: t('Create'),
            })
        )?.trim();
        if (!name) return;
        if (!this.groups().includes(name)) this.#fresh = [...this.#fresh, name];
        this.#folded.delete(name);
        this.setGroups(sel, how === 'move' ? () => [name] : (now) => [...now, name]);
        this.#leave();
    }

    /** Delete from roster, or Unsubscribe and delete: asked once with the count, then each of them removed. */
    async deleteSelected(sel: RosterItem[], unsubscribe: boolean): Promise<void> {
        const n = sel.length;
        if (!n) return;
        const { store, acc } = this;
        const ok = await store.ui.confirm({
            title: unsubscribe ? t('Unsubscribe and delete') : t('Delete from roster'),
            text: unsubscribe
                ? tn('Stop sharing status both ways with {n} contact and remove them from your contacts?', 'Stop sharing status both ways with {n} contacts and remove them from your contacts?', n)
                : tn('Remove {n} contact from your contacts?', 'Remove {n} contacts from your contacts?', n),
            confirm: t('Remove'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        const wire = store.api.wire.roster;
        const batch = ++this.#batch;
        for (const r of sel) {
            const who = { acc, jid: r.jid };
            if (unsubscribe) {
                wire.unsubscribe(who);
                wire.deny(who);
            }
            chatActions(store).removeContact(acc, r.jid);
            this.#pending.set(r.jid, { batch });
        }
        this.#watch(batch);
        this.#leave();
    }

    /** Remove bookmarks…: asked once with the count, then each bookmark removed (and its room left). */
    async removeRooms(rooms: RoomBookmark[]): Promise<void> {
        const n = rooms.length;
        if (!n) return;
        const ok = await this.store.ui.confirm({
            title: t('Remove bookmarks'),
            text: tn('Remove the bookmark for {n} room?', 'Remove the bookmarks for {n} rooms?', n),
            confirm: t('Remove'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        const list = bookmarks(this.store);
        for (const b of rooms) list.remove(this.acc, b.jid);
        this.#leave();
    }

    // -- the changes ----------------------------------------------------------

    /**
     * `roster item` for each contact whose groups `next` changes, with the
     * whole list (the name left out, so libtacky keeps the stored one), and
     * a watch for the roster push that shows it.
     */
    setGroups(items: RosterItem[], next: (now: string[]) => string[]): void {
        const batch = ++this.#batch;
        let sent = 0;
        for (const r of items) {
            const now = this.#groupsOf(r);
            const groups = [...new Set(next(now).map((g) => g.trim()).filter(Boolean))].sort(byName);
            if (sameGroups(groups, now)) continue;
            this.store.api.wire.roster.item({ acc: this.acc, jid: r.jid, groups });
            this.#pending.set(r.jid, { groups, batch });
            sent++;
        }
        if (sent) this.#watch(batch);
    }

    /** A batch sent: the refusal line cleared, and the batch's changes looked for in the roster for ROSTER_CONFIRM_MS. */
    #watch(batch: number) {
        this.error = '';
        const timer = setTimeout(() => {
            this.#timers.delete(timer);
            this.#refused(batch);
        }, ROSTER_CONFIRM_MS);
        this.#timers.add(timer);
    }

    /** A batch's changes still not in the roster: said in one line, and the list back to the roster as it stands. */
    #refused(batch: number) {
        const left = [...this.#pending].filter(([, p]) => p.batch === batch).map(([jid]) => jid);
        if (!left.length) return;
        for (const jid of left) this.#pending.delete(jid);
        const r = this.roster.find((x) => x.jid === left[0]);
        this.error =
            left.length === 1
                ? t('Your server did not accept the change for {name}.', { name: r?.name || left[0]! })
                : tn('Your server did not accept the change for {n} contact.', 'Your server did not accept the change for {n} contacts.', left.length);
    }

    /** Groups…'s New group…: a name, and the contact put in it. */
    async #newGroup(r: RosterItem) {
        const name = (await this.store.ui.prompt({ title: t('New group'), label: t('Name'), value: '', confirm: t('Create') }))?.trim();
        if (!name) return;
        if (!this.groups().includes(name)) this.#fresh = [...this.#fresh, name];
        this.#folded.delete(name);
        this.setGroups([r], (now) => [...now, name]);
        this.requestUpdate();
    }

    /** Rename group…: each of its contacts moved from the old name to the new one. */
    async renameGroup(g: string): Promise<void> {
        const name = (await this.store.ui.prompt({ title: t('Rename group'), label: t('Name'), value: g, confirm: t('Save') }))?.trim();
        if (!name || name === g) return;
        if (this.#fresh.includes(g)) this.#fresh = this.#fresh.map((x) => (x === g ? name : x));
        if (this.#folded.delete(g)) this.#folded.add(name);
        this.setGroups(this.#members(g), (now) => now.map((x) => (x === g ? name : x)));
        this.requestUpdate();
    }

    /** Delete group…: asked, then each of its contacts without it; they stay in the roster. */
    async deleteGroup(g: string): Promise<void> {
        const ok = await this.store.ui.confirm({
            title: t('Delete group'),
            text: t('Delete the group {group}? Its contacts stay in your roster.', { group: g }),
            confirm: t('Delete'),
            danger: true,
        });
        if (!ok) return;
        this.#fresh = this.#fresh.filter((x) => x !== g);
        this.#folded.delete(g);
        this.setGroups(this.#members(g), (now) => now.filter((x) => x !== g));
        this.requestUpdate();
    }

    /** Who is in a group as last asked for. */
    #members(g: string): RosterItem[] {
        return this.#items().filter((r) => this.#groupsOf(r).includes(g));
    }

    #openContact(jid: string) {
        this.#done();
        void this.store.openChat(jid, this.acc);
    }

    #openRoom(b: RoomBookmark) {
        this.#done();
        void openRoom(this.store, this.acc, b.jid);
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }

    /*
     * A pick made: over the window the sheet goes, its work done; beside the
     * chat it stays, the roster at hand as the members column is (the user,
     * 2026-10-27: "attached (like the muc members or so on)").
     */
    #done() {
        if (!this.inline) this.#close();
    }
}

/** The nav the editor page is given: the sheet's store and account as they are now, and its moves. */
function navOf(sheet: AimContactsSheet): ContactsNav {
    return {
        get store() {
            return sheet.store;
        },
        get acc() {
            return sheet.acc;
        },
        push: (page) => sheet.push(page),
        back: () => void sheet.back(),
        closeSheet: () => sheet.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true })),
        update: () => sheet.requestUpdate(),
    };
}

// The roster manager, Manage bookmarks and the bookmark editor were sheet
// kinds of their own (roster, bookmarks, bookmark), then pages of this sheet;
// the roster and the bookmarks are its list now, and the editor its one page.
registerDialog('contacts', { surfaces: ['modal', 'attached'], width: '560px', height: '80%', columnWidth: 380 }, (props, { store, id, mode }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const only = props.only === 'rooms' ? 'rooms' : '';
    return html`<aim-contacts-sheet .store=${store} .acc=${acc} .only=${only} .sheetId=${id} ?inline=${mode === 'attached'}></aim-contacts-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-contacts-sheet': AimContactsSheet;
    }
}
