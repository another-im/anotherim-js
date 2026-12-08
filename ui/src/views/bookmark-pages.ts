import { css, html, nothing } from 'lit';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { bookmarkJoined, bookmarks, type RoomBookmark } from '../state/bookmarks.js';
import { chatActions } from '../state/chat-actions.js';
import { nickCharsWarning } from '../state/nick-chars.js';
import type { ContactsNav, ContactsPage } from './contacts-nav.js';
import { bareJid, plausibleJid } from './jid.js';

/** A room's line under its name: its address and where its join stands. */
export function bookmarkLine(b: RoomBookmark): string {
    const where = bookmarkJoined(b) ? t('Joined') : b.state === 'joining' ? t('Joining…') : b.state === 'error' ? t("Couldn't join") : t('Not joined');
    return b.autojoin ? `${where} · ${t('Joins automatically')}` : where;
}

/** Ask, then remove the bookmark (and leave the room) and close its chat. Resolves whether it went. */
export async function removeBookmark(store: Store, acc: string, b: Pick<RoomBookmark, 'jid'>): Promise<boolean> {
    const ok = await store.ui.confirm({
        title: t('Remove bookmark'),
        text: t('Remove the bookmark for {jid}?', { jid: b.jid }),
        confirm: t('Remove'),
        danger: true,
    });
    if (ok) chatActions(store).removeBookmarkAndClose(acc, b.jid);
    return !!ok;
}

/** The bookmark editor's rules, in the Contacts sheet's shadow root (after the picker's and the form's). */
export const bookmarkPageStyles = css`
    /* The editor: the form's fields on a card of the list's colour. */
    .bookmark-form {
        padding: 14px;
        border-radius: var(--radius-control);
        background: var(--surface);
    }

    .bookmark-form .tick {
        margin-bottom: 0;
        padding: 0;
        color: var(--text-primary);
        font-size: inherit;
    }

    .bookmark-remove {
        margin-right: auto;
    }

    /* A nick with characters some servers refuse (state/nick-chars.ts): said, not stopped. */
    .bookmark-form .nick-warn {
        margin: -4px 0 10px;
        color: var(--warning);
        font-size: var(--font-size-small);
        overflow-wrap: anywhere;
    }
`;

/**
 * One bookmark, added or edited (XEP-0402 through the `bookmarks` module), the
 * one page of the Contacts window: the room's address (fixed once it is a
 * bookmark), its name, our nick there, its password if it has one, and
 * "Join automatically" (autojoin). Save is `bookmarks item` (with `nick`
 * first for a room we are in, `leave` when automatic joining is turned off)
 * and goes back a page, as Cancel does; Remove asks first, then `bookmarks
 * remove`. No notification setting: a room's notifications are the app's
 * own (Mute…, Mentions only), and a XEP-0492 value another client stored is
 * left as it is.
 */
export class BookmarkEditor implements ContactsPage {
    readonly kind = 'bookmark';
    #nav: ContactsNav;
    /** The account the page was opened for: saved and removed there, whatever the window lists later. */
    readonly #acc: string;
    /** The room's JID when editing; '' adds one. */
    #jid: string;
    room = '';
    name = '';
    nick = '';
    password = '';
    autojoin = true;
    #was: RoomBookmark | undefined;
    #touched = new Set<string>();
    #gone = false;
    #off: (() => void) | undefined;

    constructor(nav: ContactsNav, jid: string) {
        this.#nav = nav;
        this.#jid = jid;
        const { store, acc } = nav;
        this.#acc = acc;
        const list = bookmarks(store);
        this.#fill(jid ? list.find(acc, jid) : undefined);
        // Opened before the bookmarks were read (a link, a fresh start): filled once they are.
        if (jid && !this.#was) {
            this.#off = list.subscribe(() => {
                const b = list.find(acc, jid);
                if (this.#gone || this.#was || !b) return;
                this.#fill(b);
                nav.update();
            });
            void list.refresh(acc);
        }
        if (!this.nick) {
            void store.api.wire.bookmarks
                .default_nick<string>({ acc })
                .then((n) => {
                    if (this.#gone || !n || this.#touched.has('nick') || this.nick) return;
                    this.nick = String(n);
                    nav.update();
                })
                .catch(() => {
                    // No default: the field stays empty for the user to fill.
                });
        }
    }

    /** The fields from the bookmark (a new one's defaults when there is none), what was typed kept. */
    #fill(b: RoomBookmark | undefined) {
        this.#was = b;
        const keep = (key: string, v: string, now: string) => (this.#touched.has(key) && now ? now : v);
        this.room = keep('room', b?.jid ?? bareJid(this.#jid), this.room);
        this.name = keep('name', b?.name ?? '', this.name);
        this.nick = keep('nick', b?.nick || this.nick, this.nick);
        this.password = keep('password', b?.password ?? '', this.password);
        this.autojoin = b ? b.autojoin : true;
    }

    get editing(): boolean {
        return !!this.#was;
    }

    heading(): string {
        return this.editing ? t('Edit bookmark') : t('Add bookmark');
    }

    focus(): string {
        return this.editing ? '#bookmark-name' : '#bookmark-jid';
    }

    body() {
        const field = (key: string, set: (v: string) => void) => (e: Event) => {
            this.#touched.add(key);
            set((e.target as HTMLInputElement).value);
            this.#nav.update();
        };
        // A nick with characters some servers refuse (state/nick-chars.ts).
        const warn = nickCharsWarning(this.nick);
        return html`<form id="bookmark-form" class="bookmark-form" @submit=${this.#save}>
            <label class="field">
                <span>${t('Room')}</span>
                <input
                    id="bookmark-jid"
                    type="text"
                    autocomplete="off"
                    placeholder="room@conference.example.com"
                    ?disabled=${this.editing}
                    .value=${this.room}
                    @input=${field('room', (v) => (this.room = v))}
                />
            </label>
            <label class="field">
                <span>${t('Name')}</span>
                <input id="bookmark-name" type="text" autocomplete="off" .value=${this.name} @input=${field('name', (v) => (this.name = v))} />
            </label>
            <label class="field">
                <span>${t('Nickname')}</span>
                <input
                    id="bookmark-nick"
                    type="text"
                    autocomplete="off"
                    placeholder=${t('how the room sees you')}
                    .value=${this.nick}
                    @input=${field('nick', (v) => (this.nick = v))}
                    aria-describedby=${warn ? 'bookmark-nick-warn' : nothing}
                />
            </label>
            ${warn ? html`<p class="nick-warn" id="bookmark-nick-warn" role="status">${warn}</p>` : nothing}
            <label class="field">
                <span>${t('Password')}</span>
                <input
                    id="bookmark-password"
                    type="password"
                    autocomplete="off"
                    placeholder=${t('only if the room asks')}
                    .value=${this.password}
                    @input=${field('password', (v) => (this.password = v))}
                />
            </label>
            <label class="tick">
                <input
                    id="bookmark-autojoin"
                    type="checkbox"
                    .checked=${this.autojoin}
                    @change=${(e: Event) => {
                        this.autojoin = (e.target as HTMLInputElement).checked;
                        this.#nav.update();
                    }}
                />
                ${t('Join automatically')}
            </label>
        </form>`;
    }

    actions() {
        const ok = plausibleJid(bareJid(this.room)) && this.nick.trim() !== '';
        return html`${this.editing
                ? html`<button slot="actions" type="button" class="btn btn--quiet btn--danger bookmark-remove" @click=${this.#remove}>${t('Remove…')}</button>`
                : nothing}
            <button slot="actions" type="button" class="btn btn--quiet bookmark-cancel" @click=${() => this.#nav.back()}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="bookmark-form" class="btn bookmark-save" ?disabled=${!ok}>${t('Save')}</button>`;
    }

    dispose(): void {
        this.#gone = true;
        this.#off?.();
    }

    #save = (e: Event) => {
        e.preventDefault();
        const jid = bareJid(this.room);
        const nick = this.nick.trim();
        if (!plausibleJid(jid) || !nick) return;
        bookmarks(this.#nav.store).save(this.#acc, { jid, name: this.name.trim(), nick, password: this.password, autojoin: this.autojoin }, this.#was);
        this.#nav.back();
    };

    #remove = async () => {
        if (this.#was && (await removeBookmark(this.#nav.store, this.#acc, this.#was)) && !this.#gone) this.#nav.back();
    };
}
