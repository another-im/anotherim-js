import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { bookmarkJoined, bookmarks, openRoom, type RoomBookmark, type RoomNotification } from '../state/bookmarks.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { AimChatPicker } from './chat-picker.js';
import { icon } from './icon.js';
import { bareJid, plausibleJid } from './jid.js';
import './sheet.js';
import './avatar.js';

/** A room's line under its name: its address and where its join stands. */
export function bookmarkLine(b: RoomBookmark): string {
    const where = bookmarkJoined(b) ? t('Joined') : b.state === 'joining' ? t('Joining…') : b.state === 'error' ? t("Couldn't join") : t('Not joined');
    return b.autojoin ? `${where} · ${t('Joins automatically')}` : where;
}

/** Ask, then remove the bookmark (and leave the room). Resolves whether it went. */
export async function removeBookmark(store: Store, acc: string, b: Pick<RoomBookmark, 'jid'>): Promise<boolean> {
    const ok = await store.ui.confirm({
        title: t('Remove bookmark'),
        text: t('Remove the bookmark for {jid}?', { jid: b.jid }),
        confirm: t('Remove'),
        danger: true,
    });
    if (ok) bookmarks(store).remove(acc, b.jid);
    return !!ok;
}

/**
 * One bookmark, added or edited (XEP-0402 through the `bookmarks` module):
 * the room's address (fixed once it is a bookmark), its name, our nick there,
 * its password if it has one, "Join automatically" (autojoin), and its
 * notifications as XEP-0492 keeps them for every client of the account.
 * Save is `bookmarks item` (with `nick` first for a room we are in, `leave`
 * when automatic joining is turned off) and `set_notification` when that
 * moved; Remove asks first, then `bookmarks remove`.
 */
@customElement('aim-bookmark-sheet')
export class AimBookmarkSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 440px;
            }

            .remove {
                margin-right: auto;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The room's JID when editing; '' adds one. */
    @property({ type: String }) jid = '';

    @state() private room = '';
    @state() private name = '';
    @state() private nick = '';
    @state() private password = '';
    @state() private autojoin = false;
    @state() private notify: RoomNotification = 'unspecified';
    #was: RoomBookmark | undefined;
    #notifyWas: RoomNotification = 'unspecified';
    #touched = new Set<string>();

    override connectedCallback() {
        super.connectedCallback();
        const list = bookmarks(this.store);
        this.#fill(this.jid ? list.find(this.acc, this.jid) : undefined);
        // Opened before the bookmarks were read (a link, a fresh start): filled once they are.
        if (this.jid && !this.#was) void list.refresh(this.acc).then(() => !this.#was && this.#fill(list.find(this.acc, this.jid)));
        if (this.jid) {
            void list.notification(this.acc, this.room).then((v) => {
                this.#notifyWas = v;
                if (!this.#touched.has('notify')) this.notify = v;
            });
        }
        if (!this.nick) {
            void this.store.api.wire.bookmarks
                .default_nick<string>({ acc: this.acc })
                .then((n) => {
                    if (n && !this.#touched.has('nick') && !this.nick) this.nick = String(n);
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
        this.room = keep('room', b?.jid ?? bareJid(this.jid), this.room);
        this.name = keep('name', b?.name ?? '', this.name);
        this.nick = keep('nick', b?.nick || this.nick, this.nick);
        this.password = keep('password', b?.password ?? '', this.password);
        this.autojoin = b ? b.autojoin : true;
    }

    get #editing(): boolean {
        return !!this.#was;
    }

    override render() {
        const target = bareJid(this.room);
        const ok = plausibleJid(target) && this.nick.trim() !== '';
        const field = (key: string, set: (v: string) => void) => (e: Event) => {
            this.#touched.add(key);
            set((e.target as HTMLInputElement).value);
        };
        return html`<aim-sheet heading=${this.#editing ? t('Edit bookmark') : t('Add bookmark')}>
            <form id="bookmark-form" @submit=${this.#save}>
                <label class="field">
                    <span>${t('Room')}</span>
                    <input
                        id="bookmark-jid"
                        type="text"
                        autocomplete="off"
                        placeholder="room@conference.example.com"
                        ?autofocus=${!this.#editing}
                        ?disabled=${this.#editing}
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
                    />
                </label>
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
                <label class="field">
                    <span>${t('Notifications')}</span>
                    <select
                        id="bookmark-notify"
                        @change=${(e: Event) => {
                            this.#touched.add('notify');
                            this.notify = (e.target as HTMLSelectElement).value as RoomNotification;
                        }}
                    >
                        ${(
                            [
                                ['unspecified', t('As the app decides')],
                                ['always', t('Every message')],
                                ['on-mention', t('Mentions only')],
                                ['never', t('Never')],
                            ] as const
                        ).map(([v, label]) => html`<option value=${v} ?selected=${this.notify === v}>${label}</option>`)}
                    </select>
                </label>
                <label class="tick">
                    <input id="bookmark-autojoin" type="checkbox" .checked=${this.autojoin} @change=${(e: Event) => (this.autojoin = (e.target as HTMLInputElement).checked)} />
                    ${t('Join automatically')}
                </label>
            </form>
            ${this.#editing
                ? html`<button slot="actions" type="button" class="btn btn--quiet btn--danger remove" @click=${this.#remove}>${t('Remove…')}</button>`
                : nothing}
            <button slot="actions" type="button" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="bookmark-form" class="btn save" ?disabled=${!ok}>${t('Save')}</button>
        </aim-sheet>`;
    }

    #save = (e: Event) => {
        e.preventDefault();
        const jid = bareJid(this.room);
        const nick = this.nick.trim();
        if (!plausibleJid(jid) || !nick) return;
        const list = bookmarks(this.store);
        list.save(this.acc, { jid, name: this.name.trim(), nick, password: this.password, autojoin: this.autojoin }, this.#was);
        if (this.notify !== this.#notifyWas) list.setNotification(this.acc, jid, this.notify);
        this.#close();
    };

    #remove = async () => {
        if (this.#was && (await removeBookmark(this.store, this.acc, this.#was))) this.#close();
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

/**
 * Manage bookmarks: every room the account keeps (XEP-0402), filtered by
 * address or name, each with where its join stands, a "Join automatically"
 * switch, and Edit… and Remove…; Add bookmark… along the bottom. A tap on a
 * room opens it (joining it first when we are not in it).
 */
@customElement('aim-bookmarks-sheet')
export class AimBookmarksSheet extends LitElement {
    static override styles = [
        AimChatPicker.styles,
        css`
            .tools {
                display: flex;
                flex: none;
                align-items: center;
                gap: 2px;
                padding-right: 10px;
            }

            .tools .icon-btn {
                display: grid;
                place-items: center;
                width: 34px;
                height: 34px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .tools .icon-btn:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .bookmark {
                display: flex;
                align-items: center;
            }

            .bookmark .picker-row {
                flex: 1;
                min-width: 0;
            }

            .auto {
                display: flex;
                align-items: center;
                gap: 6px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @state() private query = '';
    @state() private rev = 0;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const list = bookmarks(this.store);
        this.#off = list.subscribe(() => this.rev++);
        void list.refresh(this.acc);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        void this.rev;
        const all = bookmarks(this.store).list(this.acc);
        const q = this.query.trim().toLowerCase();
        const rows = (all ?? []).filter((b) => !q || b.jid.toLowerCase().includes(q) || b.name.toLowerCase().includes(q));
        return html`<aim-sheet heading=${t('Bookmarks')} close-first style="--sheet-width: 560px; --sheet-height: 80%; --pad: 12px; --sheet-body: var(--background)">
            <div class="picker-search">
                ${icon('search', 20)}
                <input
                    id="bookmarks-search"
                    type="text"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder=${t('Filter by address or name')}
                    .value=${this.query}
                    @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
                />
            </div>
            <ul class="picker-list">
                ${rows.map((b) => this.#row(b))}
                ${rows.length
                    ? nothing
                    : html`<li><p class="empty">${all === undefined ? t('Loading…') : q ? t('Nothing matches.') : t('No bookmarks yet.')}</p></li>`}
            </ul>
            <button slot="actions" type="button" class="btn add-bookmark" @click=${() => this.store.ui.open('bookmark', { acc: this.acc })}>
                ${t('Add bookmark…')}
            </button>
        </aim-sheet>`;
    }

    #row(b: RoomBookmark) {
        const name = b.name || b.jid.split('@')[0] || b.jid;
        return html`<li class="bookmark" data-jid=${b.jid}>
            <button type="button" class="picker-row open" @click=${() => (this.#close(), void openRoom(this.store, this.acc, b.jid))}>
                <aim-avatar style="--size:40px" .acc=${this.acc} .jid=${b.jid} .name=${name} room></aim-avatar>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="sub">${b.jid} · ${bookmarkLine(b)}</span>
                </span>
            </button>
            <span class="tools">
                <label class="auto" title=${t('Join automatically')}>
                    <input
                        type="checkbox"
                        class="autojoin"
                        aria-label=${t('Join automatically')}
                        .checked=${b.autojoin}
                        @change=${(e: Event) =>
                            bookmarks(this.store).save(this.acc, { ...b, autojoin: (e.target as HTMLInputElement).checked }, b)}
                    />
                </label>
                <button type="button" class="icon-btn edit" title=${t('Edit bookmark')} aria-label=${t('Edit bookmark')} @click=${() => this.store.ui.open('bookmark', { acc: this.acc, jid: b.jid })}>
                    ${icon('edit', 18)}
                </button>
                <button type="button" class="icon-btn remove" title=${t('Remove bookmark')} aria-label=${t('Remove bookmark')} @click=${() => void removeBookmark(this.store, this.acc, b)}>
                    ${icon('trash', 18)}
                </button>
            </span>
        </li>`;
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

registerSheet('bookmark', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-bookmark-sheet .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-bookmark-sheet>`;
});

registerSheet('bookmarks', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-bookmarks-sheet .store=${store} .acc=${acc}></aim-bookmarks-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-bookmark-sheet': AimBookmarkSheet;
        'aim-bookmarks-sheet': AimBookmarksSheet;
    }
}
