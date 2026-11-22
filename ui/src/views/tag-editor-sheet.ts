import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { TagFilter } from '../protocol/generated/api.js';
import { chatAcc, type ChatEntry } from '../protocol/model.js';
import { isListed } from '../state/chat-actions.js';
import { isPm } from '../state/muc-pm.js';
import { isMtproto } from '../state/mtproto.js';
import { isSecret } from '../state/secret-chat.js';
import { errorText } from '../state/observable.js';
import { isSelfChat, selfTitle } from '../state/self-chat.js';
import type { Store } from '../state/store.js';
import { normJid, type KindTagFilter, type OnlineTagFilter, type PickedOn } from '../state/tag-filter.js';
import { chatKeyOf, tags } from '../state/tags.js';
import { shortJid } from './format.js';
import { icon } from './icon.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, blockRow, card, choiceRow, fieldRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import './avatar.js';
import './sheet.js';

/**
 * A tag made or changed, Telegram's folder editor in our sheet's manner (the
 * user, 2026-10-26: "Tags edit UI should match our app style, be
 * minimalistic but functional"): the name; which chats it shows -- all of
 * them, one kind (people, groups, channels or bots, in the order of
 * Telegram's chat types; anotherim-js #84), or only the ones chosen -- with
 * chats added by hand beside a kind; which it leaves out -- the muted ones,
 * the read ones, contacts who are offline, chats chosen by hand; with
 * several accounts, which of them it shows in; and, folded away, the rarer
 * filters: roster groups and an address pattern.
 *
 * A tag belongs to the accounts it shows in (anotherim-js #108): a new one
 * to the account in front, ticked under Accounts, and saved as `accounts`;
 * every account of this device ticked (and none of another's) is no
 * `accounts`, every account. A chat ticked by hand is ticked on the account
 * in front, the host's `picked_on` (state/tag-filter.ts).
 *
 * The form is libtacky's TagFilter (docs/protocol/tags-0.md): `kind` with
 * `bot` or `channel` for a kind (see {@link KIND_FILTERS}; libtacky
 * 1.2.0-beta5), `chats` for the chats added, `exclude`,
 * `muted` 0, `unread` 1 and the host's `online` 1 (state/tag-filter.ts) for
 * what is left out, `groups`, `jid` and
 * `accounts` as they are. "All chats" with chats added and no group or
 * pattern sends no `chats` -- every chat is in already, and a tag of chats
 * alone would be those chats only. A key another device's newer client
 * wrote is not drawn and stays as it was (`tags set` keeps it).
 */

type Kind = 'people' | 'groups' | 'channels' | 'bots';
type Show = 'all' | Kind | 'chosen';

/** Each kind's selectors (CONTRACT-kinds: People {kind chat, bot 0}, ...). */
const KIND_FILTERS: Record<Kind, KindTagFilter> = {
    people: { kind: 'chat', bot: false },
    groups: { kind: 'muc', channel: false },
    channels: { kind: 'muc', channel: true },
    bots: { kind: 'chat', bot: true },
};

/**
 * The kind a filter shows, or '' for none: `kind` chat is People unless
 * `bot` is true -- the "Private" of before #84, `bot` absent, opens as People
 * and saves with `bot` 0, which leaves the bots out as #84 asks; `kind` muc
 * is Groups unless `channel` is true. A tag of `bot` 1 or `channel` 1 alone
 * (another client's) reads as Bots or Channels.
 */
export function kindOf(filter: TagFilter): Kind | '' {
    const f = filter as KindTagFilter;
    const on = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
    if (f.kind === 'chat') return on(f.bot) ? 'bots' : 'people';
    if (f.kind === 'muc') return on(f.channel) ? 'channels' : 'groups';
    if (!f.kind && on(f.bot)) return 'bots';
    if (!f.kind && on(f.channel)) return 'channels';
    return '';
}

function isKind(show: Show): show is Kind {
    return show in KIND_FILTERS;
}

/** Which list a chat is being added to, while the chooser is open. */
type Picking = '' | 'include' | 'exclude';

/** The picked_on list of `which`. */
function pickedList(which: Exclude<Picking, ''>): 'chats' | 'exclude' {
    return which === 'include' ? 'chats' : 'exclude';
}

const sheetCss = css`
    :host {
        display: contents;
    }

    aim-sheet {
        --sheet-width: 520px;
        --sheet-body: var(--background);
    }

    .chat {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
    }

    .chat aim-avatar {
        --size: 32px;
        flex: 0 0 auto;
    }

    .chat .who {
        flex: 1 1 auto;
        min-width: 0;
        display: grid;
    }

    .chat .who > span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .chat .jid {
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    /* What a list is, and how many, over its chips. */
    .caption {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    /*
     * A list's chats: chips across the card's width, in at most three rows of
     * 28 px, then scrolling, so a picker opened under them moves down a row
     * at a time as chats are ticked and never past three.
     */
    .chips {
        display: flex;
        flex-wrap: wrap;
        align-content: flex-start;
        gap: 6px;
        min-height: 28px;
        max-height: calc(3 * 28px + 2 * 6px);
        overflow-y: auto;
        margin-top: 6px;
    }

    .chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        box-sizing: border-box;
        height: 28px;
        max-width: 100%;
        padding: 0 2px 0 3px;
        border-radius: 14px;
        background: var(--field);
    }

    .chip aim-avatar {
        --size: 22px;
        flex: 0 0 auto;
    }

    .chip .name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .chip .drop {
        flex: 0 0 auto;
        padding: 4px;
        color: var(--text-dim);
    }

    .chips .none {
        align-self: center;
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .picker input[type='search'] {
        width: 100%;
        box-sizing: border-box;
    }

    .picker .list {
        display: grid;
        gap: 2px;
        max-height: 320px;
        overflow-y: auto;
        margin-top: 8px;
    }

    .picker label.chat {
        padding: 6px 4px;
        border-radius: var(--radius-control);
        cursor: pointer;
    }

    .picker label.chat:hover {
        background: var(--hover, var(--field));
    }

    .picker input[type='checkbox'],
    .ticks input {
        flex: 0 0 auto;
        accent-color: var(--accent);
    }

    .picker .done {
        margin-top: 8px;
        display: flex;
        justify-content: flex-end;
    }

    .ticks {
        display: flex;
        flex-wrap: wrap;
        gap: 8px 16px;
    }

    .ticks label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        overflow-wrap: anywhere;
    }
`;

@customElement('aim-tag-editor-sheet')
export class AimTagEditorSheet extends LitElement {
    static override styles = [sharedStyles, settingsStyles, sheetCss];

    @property({ attribute: false }) store!: Store;

    /** The tag to change; "" to make one. */
    @property({ type: String }) tagId = '';

    @state() private name = '';
    @state() private show: Show = 'all';
    @state() private include: string[] = [];
    @state() private exclude: string[] = [];
    @state() private skipMuted = false;
    @state() private skipRead = false;
    @state() private skipOffline = false;
    @state() private groups: string[] = [];
    @state() private pattern = '';
    /** The accounts ticked, bare and lowercased, with any of another device's the tag already named. */
    @state() private accounts: string[] = [];
    /** Per list, the accounts each chat was ticked on; a chat without an entry counts on every account. */
    @state() private pickedOn: Required<PickedOn> = { chats: {}, exclude: {} };
    @state() private more = false;
    @state() private picking: Picking = '';
    @state() private query = '';
    @state() private busy = false;
    @state() private error = '';
    /** The tag being changed had no `accounts`: it showed in every account. */
    #everyBefore = false;

    override connectedCallback() {
        super.connectedCallback();
        const tag = this.tagId ? tags(this.store).list.find((x) => x.id === this.tagId) : undefined;
        if (!tag) {
            // A new tag belongs to the account it is made in.
            this.accounts = this.#acc ? [normJid(this.#acc)] : [];
            return;
        }
        const f = tag.filter;
        this.name = tag.name;
        this.include = [...(f.chats ?? [])];
        this.exclude = [...(f.exclude ?? [])];
        this.skipMuted = f.muted === false;
        this.skipRead = f.unread === true;
        this.skipOffline = (f as OnlineTagFilter).online === true;
        this.groups = [...(f.groups ?? [])];
        this.pattern = f.jid ?? '';
        this.#everyBefore = !f.accounts?.length;
        this.accounts = this.#everyBefore ? this.#local : [...(f.accounts ?? [])].map(normJid);
        const picked = (f as OnlineTagFilter).picked_on;
        this.pickedOn = { chats: { ...picked?.chats }, exclude: { ...picked?.exclude } };
        const selectors = !!(this.groups.length || this.pattern);
        this.show = kindOf(f) || (this.include.length && !selectors ? 'chosen' : 'all');
        // The rarer filters open when the tag has any, so nothing it holds is hidden.
        this.more = selectors;
    }

    /** The filter the form describes, with only the keys that narrow anything. */
    filter(): TagFilter {
        const f: OnlineTagFilter = isKind(this.show) ? { ...KIND_FILTERS[this.show] } : {};
        const groups = this.show === 'chosen' ? [] : this.groups;
        const jid = this.show === 'chosen' ? '' : this.pattern.trim();
        if (groups.length) f.groups = [...groups];
        if (jid) f.jid = jid;
        // All chats and nothing to pick them by: every chat is in, and the
        // chats added would turn the tag into those chats alone.
        const plainAll = this.show === 'all' && !groups.length && !jid;
        if (this.include.length && !plainAll) f.chats = [...this.include];
        if (this.exclude.length) f.exclude = [...this.exclude];
        if (this.skipMuted) f.muted = false;
        if (this.skipRead) f.unread = true;
        if (this.skipOffline) f.online = true;
        if (this.accounts.length && !this.#everyAccount) f.accounts = [...this.accounts];
        const picked: PickedOn = {};
        for (const list of ['chats', 'exclude'] as const) {
            const keys = f[list] ?? [];
            const kept = Object.fromEntries(Object.entries(this.pickedOn[list]).filter(([key]) => keys.includes(key)));
            if (Object.keys(kept).length) picked[list] = kept;
        }
        if (picked.chats || picked.exclude) f.picked_on = picked;
        // A filter the form does not draw: kept as it was when the tag was opened.
        const tag = this.tagId ? tags(this.store).list.find((x) => x.id === this.tagId) : undefined;
        if (tag) {
            if (tag.filter.muted === true && !this.skipMuted) f.muted = true;
            if (tag.filter.unread === false && !this.skipRead) f.unread = false;
        }
        return f;
    }

    /** Why the form cannot be saved yet, or ''. */
    #missing(): string {
        if (!this.name.trim()) return t('Give the tag a name.');
        if (this.show === 'chosen' && !this.include.length) return t('Add the chats this tag shows.');
        if (!this.accounts.length && this.#local.length) return t('Tick an account.');
        return '';
    }

    override render() {
        const missing = this.#missing();
        return html`<aim-sheet data-sheet="tag-editor" heading=${this.tagId ? t('Edit tag') : t('New tag')}>
            <form id="tag-editor" class="settings" @submit=${this.#save}>
                ${card({ title: t('Tag'), cls: 'tag-name' }, [
                    fieldRow({
                        label: t('Name'),
                        htmlFor: 'tag-name',
                        control: html`<input
                            id="tag-name"
                            type="text"
                            autofocus
                            autocomplete="off"
                            maxlength="64"
                            placeholder=${t('Work, Family, Games…')}
                            .value=${this.name}
                            @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)}
                        />`,
                    }),
                ])}
                ${this.#accountsCard()} ${this.#included()} ${this.#excluded()} ${this.#moreCard()}
                ${this.error ? noteRow(this.error, { error: true }) : nothing}
            </form>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button
                slot="actions"
                class="btn save"
                form="tag-editor"
                type="submit"
                title=${missing || nothing}
                ?disabled=${this.busy || !!missing}
            >
                ${t('Save')}
            </button>
        </aim-sheet>`;
    }

    #included() {
        const listShown = !(this.show === 'all' && !this.groups.length && !this.pattern.trim());
        return card({ title: t('Chats in this tag'), cls: 'tag-include' }, [
            choiceRow<Show>({
                title: t('Show'),
                name: 'tag-show',
                options: [
                    { label: t('All'), value: 'all' },
                    { label: t('People'), value: 'people' },
                    { label: t('Groups'), value: 'groups' },
                    { label: t('Channels'), value: 'channels' },
                    { label: t('Bots'), value: 'bots' },
                    { label: t('Chosen'), value: 'chosen' },
                ],
                value: this.show,
                onPick: (v) => (this.show = v),
            }),
            listShown
                ? [
                      // The chosen as one item, so the picker after them keeps
                      // its place in this list: lit matches a list's items by
                      // position, and a picker spread in beside them was drawn
                      // anew, scrolled back to the top, whenever one came.
                      this.#chosen('include'),
                      this.picking === 'include'
                          ? this.#picker()
                          : actionRow({
                                title: this.show === 'chosen' ? t('Add chats…') : t('Also show other chats…'),
                                cls: 'add-include',
                                trailing: 'none',
                                onClick: () => this.#pick('include'),
                            }),
                  ]
                : noteRow(t('Every chat is shown, but for those left out below.')),
        ]);
    }

    #excluded() {
        return card({ title: t('Left out'), cls: 'tag-exclude' }, [
            toggleRow({ title: t('Muted chats'), checked: this.skipMuted, cls: 'skip-muted', onChange: (on) => (this.skipMuted = on) }),
            toggleRow({ title: t('Read chats'), subtitle: t('Only chats with unread messages are shown.'), checked: this.skipRead, cls: 'skip-read', onChange: (on) => (this.skipRead = on) }),
            toggleRow({ title: t('Offline contacts'), subtitle: t('Contacts who are not online are left out; rooms stay.'), checked: this.skipOffline, cls: 'skip-offline', onChange: (on) => (this.skipOffline = on) }),
            // One item, as in #included, so the picker keeps its scroll.
            this.#chosen('exclude'),
            this.picking === 'exclude'
                ? this.#picker()
                : actionRow({ title: t('Leave out chats…'), cls: 'add-exclude', trailing: 'none', onClick: () => this.#pick('exclude') }),
        ]);
    }

    /**
     * A list's chats as chips under what the list is and how many, open or
     * not, so the picker opens under them with nothing above it going away;
     * with none yet, nothing, or while its picker is open a line that says so.
     */
    #chosen(which: Exclude<Picking, ''>) {
        const list = this[which];
        if (!list.length && this.picking !== which) return nothing;
        const caption = this.#caption(which);
        return blockRow(
            html`<div class="caption"><span>${caption}</span><span class="count">${list.length ? tn('{n} chosen', '{n} chosen', list.length) : nothing}</span></div>
                <div class="chips" role="list" aria-label=${caption}>
                    ${list.length ? list.map((key) => this.#chip(which, key)) : html`<span class="none">${t('None yet: tick the chats below.')}</span>`}
                </div>`,
            'chosen',
        );
    }

    /** What a list is: under Left out its rows came after the three switches with nothing to say they are chats left out. */
    #caption(which: Exclude<Picking, ''>): string {
        if (which === 'exclude') return t('Chats left out');
        return this.show === 'chosen' ? t('Chosen chats') : t('Also shown');
    }

    /** One chosen chat: its picture, its name (its address on hover) and the cross that takes it out. */
    #chip(which: Exclude<Picking, ''>, key: string) {
        const row = this.#candidates().find((c) => chatKeyOf(c.jid) === key);
        const name = row ? this.#name(row) : shortJid(key);
        return html`<span class="chip" role="listitem" data-chat=${key} title=${key}>
            <aim-avatar .acc=${row ? chatAcc(row, this.#acc) : this.#acc} .jid=${row?.jid ?? key} .name=${name} ?room=${!!row?.groupchat}></aim-avatar>
            <span class="name">${name}</span>
            <button type="button" class="tool drop" title=${t('Remove')} @click=${() => this.#drop(which, key)}>
                ${icon('close', 14)}<span class="sr-only">${t('Remove')}</span>
            </button>
        </span>`;
    }

    #drop(which: Exclude<Picking, ''>, key: string) {
        this[which] = this[which].filter((x) => x !== key);
        const list = pickedList(which);
        const { [key]: _gone, ...rest } = this.pickedOn[list];
        this.pickedOn = { ...this.pickedOn, [list]: rest };
    }

    /** Which accounts the tag shows in, with more than one account here. */
    #accountsCard() {
        const local = this.#local;
        if (local.length < 2) return nothing;
        return card({ title: t('Accounts'), cls: 'tag-accounts' }, [
            blockRow(
                html`<div class="ticks accounts" role="group" aria-label=${t('Accounts')}>
                    ${local.map(
                        (acc) => html`<label>
                            <input
                                type="checkbox"
                                data-acc=${acc}
                                .checked=${this.accounts.includes(acc)}
                                @change=${(e: Event) => this.#tickAccount(acc, (e.target as HTMLInputElement).checked)}
                            />${acc}
                        </label>`,
                    )}
                </div>`,
            ),
        ]);
    }

    /** This device's accounts, bare and lowercased. */
    get #local(): string[] {
        return [...new Set(this.store.state.accounts.map(normJid).filter(Boolean))];
    }

    /**
     * Whether the ticks say every account: each of this device's, none of
     * another device's, and -- with one account here, where nothing is
     * drawn -- only for a tag that already showed in every account.
     */
    get #everyAccount(): boolean {
        const local = this.#local;
        if (!local.length || !local.every((a) => this.accounts.includes(a))) return false;
        if (this.accounts.some((a) => !local.includes(a))) return false;
        return local.length > 1 || this.#everyBefore;
    }

    #moreCard() {
        const known = [...new Set(this.store.state.roster.flatMap((r) => r.groups ?? []))].sort((a, b) => a.localeCompare(b));
        const groups = [...new Set([...known, ...this.groups])];
        const chosen = this.show === 'chosen';
        return card({ title: t('More filters'), cls: 'tag-more' }, [
            actionRow({
                title: this.more ? t('Hide') : t('Roster groups, address'),
                cls: 'more-toggle',
                expanded: this.more,
                controls: 'tag-more-rows',
                onClick: () => (this.more = !this.more),
            }),
            this.more
                ? html`<div id="tag-more-rows">
                      ${chosen
                          ? noteRow(t('Only the chosen chats are shown; groups and the pattern apply to the rest.'))
                          : [
                                groups.length
                                    ? blockRow(
                                          html`<div class="ticks groups" role="group" aria-label=${t('Roster groups')}>
                                              ${groups.map(
                                                  (g) => html`<label>
                                                      <input
                                                          type="checkbox"
                                                          data-group=${g}
                                                          .checked=${this.groups.includes(g)}
                                                          @change=${(e: Event) => this.#tickGroup(g, (e.target as HTMLInputElement).checked)}
                                                      />${g}
                                                  </label>`,
                                              )}
                                          </div>`,
                                      )
                                    : noteRow(t('No roster groups yet.')),
                                fieldRow({
                                    label: t('Address pattern'),
                                    htmlFor: 'tag-jid',
                                    hint: t('Matched against the address; * is any run of characters, ? any one.'),
                                    control: html`<input
                                        id="tag-jid"
                                        type="text"
                                        autocomplete="off"
                                        spellcheck="false"
                                        placeholder="*@example.com"
                                        .value=${this.pattern}
                                        @input=${(e: Event) => (this.pattern = (e.target as HTMLInputElement).value)}
                                    />`,
                                }),
                            ]}
                  </div>`
                : nothing,
        ]);
    }

    /** The chats to add from: the account in front's conversations and rooms, by name; the search narrows them. */
    #picker() {
        const which = this.picking === 'exclude' ? 'exclude' : 'include';
        const q = this.query.trim().toLowerCase();
        const rows = this.#candidates().filter((c) => !q || this.#name(c).toLowerCase().includes(q) || c.jid.toLowerCase().includes(q));
        return blockRow(
            html`<div class="picker">
                <input
                    type="search"
                    class="pick-search"
                    autofocus
                    placeholder=${t('Search')}
                    aria-label=${t('Search')}
                    .value=${this.query}
                    @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
                    @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'Enter') e.preventDefault();
                        if (e.key === 'Escape' && this.query) {
                            e.preventDefault();
                            e.stopPropagation();
                            this.query = '';
                        }
                    }}
                />
                <div class="list">
                    ${rows.length
                        ? rows.map((c) => {
                              const key = chatKeyOf(c.jid);
                              const name = this.#name(c);
                              return html`<label class="chat" data-chat=${key}>
                                  <aim-avatar .acc=${chatAcc(c, this.#acc)} .jid=${c.jid} .name=${name} ?room=${c.groupchat}></aim-avatar>
                                  <span class="who"><span class="name">${name}</span><span class="jid">${key}</span></span>
                                  <input type="checkbox" .checked=${this.#picked(which, key)} @change=${(e: Event) => this.#tickChat(key, (e.target as HTMLInputElement).checked)} />
                              </label>`;
                          })
                        : html`<p class="row note">${t('Nothing matches.')}</p>`}
                </div>
                <div class="done"><button type="button" class="btn btn--quiet pick-done" @click=${() => (this.picking = '')}>${t('Done')}</button></div>
            </div>`,
        );
    }

    get #acc(): string {
        return this.store.state.activeAccount;
    }

    #candidates(): ChatEntry[] {
        const acc = this.#acc;
        const seen = new Set<string>();
        const out: ChatEntry[] = [];
        for (const c of this.store.state.chats) {
            if (chatAcc(c, acc) !== acc || !isListed(c) || isPm(c) || isMtproto(c) || isSecret(c)) continue;
            const key = chatKeyOf(c.jid);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(c);
        }
        return out.sort((a, b) => this.#name(a).localeCompare(this.#name(b)));
    }

    #name(c: ChatEntry): string {
        // The chat with ourselves goes by our own name (the user, 2026-10-27), or "Saved messages" (2026-11-23).
        if (isSelfChat(c, chatAcc(c, this.#acc))) return selfTitle(this.store, chatAcc(c, this.#acc));
        return c.name || shortJid(c.jid);
    }

    #pick(which: Picking) {
        this.picking = which;
        this.query = '';
    }

    /** Whether `key` is in `which` for the account in front: listed, on every account or on this one. */
    #picked(which: Exclude<Picking, ''>, key: string): boolean {
        if (!this[which].includes(key)) return false;
        const accs = this.pickedOn[pickedList(which)][key];
        return !accs || accs.includes(normJid(this.#acc));
    }

    /**
     * Tick `key` in or out of `which` on the account in front: a chat new to
     * the list is that account's alone; one already there on other accounts
     * gains or loses this one, and goes when none is left. A chat on every
     * account (picked before 0.8.6, or on another device) goes whole.
     */
    #setPick(which: Exclude<Picking, ''>, key: string, on: boolean) {
        const list = pickedList(which);
        const map = { ...this.pickedOn[list] };
        const acc = normJid(this.#acc);
        const accs = map[key];
        if (on) {
            if (!this[which].includes(key)) {
                this[which] = [...this[which], key];
                if (acc) map[key] = [acc];
                else delete map[key];
            } else if (accs && acc && !accs.includes(acc)) map[key] = [...accs, acc];
        } else if (accs && acc && accs.length > 1) {
            map[key] = accs.filter((a) => a !== acc);
        } else if (!accs || accs.includes(acc)) {
            this[which] = this[which].filter((x) => x !== key);
            delete map[key];
        }
        this.pickedOn = { ...this.pickedOn, [list]: map };
    }

    #tickChat(key: string, on: boolean) {
        const other = this.picking === 'include' ? 'exclude' : 'include';
        const mine = this.picking === 'include' ? 'include' : 'exclude';
        this.#setPick(mine, key, on);
        // A chat is in or out, never both.
        if (on && this.#picked(other, key)) this.#setPick(other, key, false);
        // The new chip is the last; past three rows the chips scroll, so show it.
        if (on)
            void this.updateComplete.then(() => {
                const chips = this.renderRoot.querySelector<HTMLElement>(`.tag-${mine} .chips`);
                if (chips) chips.scrollTop = chips.scrollHeight;
            });
    }

    #tickGroup(g: string, on: boolean) {
        this.groups = on ? [...new Set([...this.groups, g])] : this.groups.filter((x) => x !== g);
    }

    #tickAccount(acc: string, on: boolean) {
        acc = normJid(acc);
        this.accounts = on ? [...new Set([...this.accounts, acc])] : this.accounts.filter((a) => a !== acc);
    }

    #save = async (e: Event) => {
        e.preventDefault();
        const name = this.name.trim();
        if (this.#missing() || this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            const tag = await tags(this.store).save({ ...(this.tagId ? { id: this.tagId } : {}), name, filter: this.filter() });
            // A new tag comes to the front, as Telegram opens a folder just made.
            if (!this.tagId) tags(this.store).select(tag.id);
            this.#close();
        } catch (err) {
            this.error = errorText(err);
        } finally {
            this.busy = false;
        }
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('tag-editor', (props, { store }) => {
    const id = typeof props.id === 'string' ? props.id : '';
    return html`<aim-tag-editor-sheet .store=${store} .tagId=${id}></aim-tag-editor-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-tag-editor-sheet': AimTagEditorSheet;
    }
}
