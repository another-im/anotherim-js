import { appearanceKeys, appearanceOf, NO_APPEARANCE, workspaceAppearance, type WsAppearance } from '../state/workspace-appearance.js';
import './workspace-appearance-card.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { touchWords } from './pointer-words.js';
import type { TagCategoryRule, TagFilter } from '../state/tag-filter.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { mux } from '../state/mux.js';
import { isListed } from '../state/chat-actions.js';
import { isPm } from '../state/muc-pm.js';
import { errorText } from '../state/observable.js';
import { isSelfChat, plainSelves, selfTitle } from '../state/self-chat.js';
import type { Store } from '../state/store.js';
import { CHAT_TYPES, categoryRules, chatKeyOf, normJid, type ChatType } from '../state/tag-filter.js';
import { tags } from '../state/tags.js';
import { WS_COLORS, WS_HUES, WS_SYMBOLS, workspaces, type WsColor, type WsNotify } from '../state/workspaces.js';
import { recentPicks, rememberPick } from '../state/emoji-recents.js';
import { shortJid } from './format.js';
import { icon } from './icon.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, blockRow, card, choiceRow, fieldRow, noteRow, settingsStyles } from './settings-rows.js';
import { accountNames } from './workspace-accounts.js';
import './avatar.js';
import './sheet.js';
import { matchesQuery } from '../state/order.js';

/** A rule's three states: shown, left out, or no rule. */
type Tri = 'in' | 'out' | '';

const next = (s: Tri): Tri => (s === '' ? 'in' : s === 'in' ? 'out' : '');

/** The keys of tags before workspaces, kept as they are and shown as one line (WSP-DESIGN §1). */
const OLDER_KEYS = ['groups', 'jid', 'kind', 'bot', 'channel', 'muted', 'unread', 'online'] as const;

/** The keys the editor writes whole; everything else of the record stays as it came. */
const OWN_KEYS = ['description', 'symbol', 'color', 'notify', 'theme', 'accent', 'shape', 'wallpaper', 'accounts', 'skip_accounts', 'types', 'skip_types', 'domains', 'skip_domains', 'chats', 'exclude', 'chat_accounts', 'exclude_accounts', 'picked_on', 'room_categories'];

function typeLabel(ty: ChatType): string {
    switch (ty) {
        case 'people':
            return t('People');
        case 'groups':
            return t('Groups');
        case 'rooms':
            return t('Rooms');
        case 'channels':
            return t('Channels');
        case 'bots':
            return t('Bots');
        default:
            return t('Secret chats');
    }
}

/**
 * A workspace made or changed (WSP-DESIGN §1, §3): its name, its symbol
 * from the curated set (an account's or a room's may keep its picture) and
 * its colour; which accounts, kinds of chat and domains it shows or leaves
 * out, a chip going round no rule › shown › left out; chats added and left
 * out by hand; its own notifications; and the rule's order in one line.
 * With no rule at all it shows every chat of every account (the
 * "everything" workspace). Filters a tag had before workspaces are kept
 * and said in one line, with a button that drops them.
 */
@customElement('aim-workspace-editor-sheet')
export class AimWorkspaceEditorSheet extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 540px;
                --sheet-body: var(--background);
            }

            .caption {
                margin-bottom: 6px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .symbols {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(36px, 1fr));
                gap: 6px;
            }

            .symbols button {
                display: grid;
                place-items: center;
                height: 36px;
                border: 0;
                border-radius: 10px;
                background: color-mix(in srgb, var(--hue) 14%, transparent);
                color: var(--hue);
                font: 18px/1 var(--font-symbols);
                cursor: pointer;
                font-variant-emoji: text;
            }

            .symbols button.picture,
            .symbols button.more {
                /* Wrapped words grow the button, not over the next row (issue #249). */
                height: auto;
                min-height: 36px;
                font: inherit;
                font-size: var(--font-size-small);
                grid-column: span 2;
            }

            .symbols button[aria-pressed='true'] {
                background: var(--hue);
                color: #fff;
            }

            .colors {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }

            .colors button {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                border: 0;
                background: var(--c);
                cursor: pointer;
            }

            .colors button[aria-pressed='true'] {
                box-shadow: 0 0 0 2px var(--background), 0 0 0 4px var(--c);
            }

            .chips {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
            }

            .chip {
                display: inline-flex;
                align-items: center;
                gap: 5px;
                min-width: 0;
                max-width: 100%;
                padding: 5px 10px;
                border-radius: 999px;
                border: 1px solid color-mix(in srgb, var(--text-dim) 45%, transparent);
                background: none;
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
            }

            .chip .text {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .chip[data-state='in'] {
                border-color: var(--accent);
                background: color-mix(in srgb, var(--accent) 16%, transparent);
                color: var(--text-primary);
            }

            .chip[data-state='out'] {
                border-color: var(--negative);
                color: var(--negative);
            }

            .chip[data-state='out'] .text {
                text-decoration: line-through;
            }

            .chip aim-avatar {
                --size: 18px;
            }

            .domain-row {
                display: flex;
                gap: 6px;
                margin-top: 8px;
            }

            .domain-row input {
                flex: 1;
                min-width: 0;
            }

            .picker input[type='search'] {
                width: 100%;
                box-sizing: border-box;
            }

            .picker .list {
                display: grid;
                gap: 2px;
                max-height: 300px;
                overflow-y: auto;
                margin-top: 8px;
            }

            .picker .chat {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 6px 4px;
                border-radius: var(--radius-control);
                cursor: pointer;
                min-width: 0;
            }

            .picker .chat.pick-room {
                width: 100%;
                border: 0;
                background: none;
                color: inherit;
                font: inherit;
                text-align: start;
            }

            .picker .chat:hover {
                background: var(--hover, var(--field));
            }

            .rule-head {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .rule-head .drop-rule {
                margin-inline-start: auto;
            }

            .picker .who {
                display: grid;
                flex: 1;
                min-width: 0;
            }

            .picker .who span {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .picker .jid {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .picker input[type='checkbox'] {
                flex: 0 0 auto;
                accent-color: var(--accent);
            }

            .picker .done {
                margin-top: 8px;
                display: flex;
                justify-content: flex-end;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** The workspace to change; '' to make one. */
    @property({ type: String }) wsId = '';
    /** A new workspace's chats to start with (Move to workspace › Create new…, chat-batch.ts). */
    @property({ attribute: false }) picks: ReadonlyArray<{ acc: string; jid: string }> = [];

    @state() private name = '';
    @state() private symbol = '◆';
    @state() private description = '';
    /** The whole set of symbols out (More); the short set first. */
    @state() private allSymbols = false;
    @state() private color: WsColor = 'teal';
    @state() private accounts: Record<string, Tri> = {};
    @state() private types: Record<string, Tri> = {};
    @state() private domains: Record<string, Tri> = {};
    @state() private domain = '';
    /** Chats added and left out by hand: chat key -> the accounts it was picked on ([] every account). */
    @state() private added: Record<string, string[]> = {};
    @state() private leftOut: Record<string, string[]> = {};
    @state() private notify: WsNotify = '';
    /** Its appearance (state/workspace-appearance.ts), saved with the record. */
    @state() private appearance: WsAppearance = NO_APPEARANCE;
    @state() private keepOlder = true;
    /** The category rules: a MUX room and the categories of it whose channels show here. */
    @state() private rules: TagCategoryRule[] = [];
    @state() private picking: '' | 'add' | 'out' | 'room' = '';
    @state() private query = '';
    @state() private error = '';
    @state() private busy = false;

    #off: (() => void) | null = null;
    /** Pictures put up while the editor is open (state/shared-picture.ts): those not saved go when it closes. */
    #putUp = new Set<string>();
    #saved = false;

    #appearanceChanged(a: WsAppearance): void {
        if (a.picture && a.picture !== this.appearance.picture) this.#putUp.add(a.picture);
        this.appearance = a;
    }

    override connectedCallback() {
        super.connectedCallback();
        // A rule's categories come with its room's channel list.
        this.#off = mux(this.store).subscribe(() => this.requestUpdate());
        const w = this.#old;
        if (!w) {
            for (const p of this.picks) this.#tick('add', chatKeyOf(p.jid), normJid(p.acc), true);
            return;
        }
        const f = w.filter;
        this.name = w.name;
        this.symbol = w.symbol;
        this.description = w.description;
        this.color = w.color || (w.room || w.isDefault ? 'purple' : w.account ? 'blue' : 'teal');
        this.notify = w.notify;
        this.appearance = appearanceOf(f as Record<string, unknown>);
        const tri = (inn: readonly string[] | undefined, out: readonly string[] | undefined) => {
            const m: Record<string, Tri> = {};
            for (const x of inn ?? []) m[x.toLowerCase()] = 'in';
            for (const x of out ?? []) m[x.toLowerCase()] = 'out';
            return m;
        };
        this.accounts = tri(f.accounts, f.skip_accounts);
        this.types = tri(f.types, f.skip_types);
        this.domains = tri(f.domains, f.skip_domains);
        const picks = (list: readonly string[] | undefined, accs: Record<string, string[]> | undefined) =>
            Object.fromEntries((list ?? []).map((k) => [k, [...(accs?.[k] ?? [])]]));
        this.added = picks(f.chats, f.chat_accounts);
        this.leftOut = picks(f.exclude, f.exclude_accounts);
        this.rules = categoryRules(f.room_categories).map((r) => ({ ...r, categories: [...r.categories] }));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
        // The pictures picked here that no saved record has: the record's own stays, the rest go.
        const kept = this.#saved ? this.appearance.picture : appearanceOf(this.#old?.filter as Record<string, unknown> | undefined).picture;
        for (const p of this.#putUp) if (p !== kept) workspaceAppearance(this.store).forget(p);
        this.#putUp.clear();
    }

    get #old() {
        return this.wsId ? workspaces(this.store).list.find((x) => x.id === this.wsId) : undefined;
    }

    /** The older filters the record carries, in words; '' for none. */
    #olderWords(): string {
        const f = (this.#old?.filter ?? {}) as Record<string, unknown>;
        return OLDER_KEYS.filter((k) => f[k] !== undefined && f[k] !== '' && !(Array.isArray(f[k]) && !(f[k] as unknown[]).length))
            .map((k) => (Array.isArray(f[k]) ? `${k}: ${(f[k] as unknown[]).join(', ')}` : `${k}: ${String(f[k])}`))
            .join(' · ');
    }

    override render() {
        const local = [...new Set(this.store.state.accounts.map(normJid).filter(Boolean))];
        const names = accountNames(this.store, local);
        const hue = WS_HUES[this.color];
        const old = this.#old;
        const older = this.keepOlder ? this.#olderWords() : '';
        const ruleless = !Object.values(this.accounts).some(Boolean) && !Object.values(this.types).some(Boolean) && !Object.values(this.domains).some(Boolean) && !Object.keys(this.added).length && !this.rules.some((r) => r.categories.length);
        return html`<aim-sheet data-sheet="workspace-editor" heading=${this.wsId ? t('Edit window') : t('New docked window')}>
            <form id="ws-editor" class="settings" @submit=${this.#save}>
                ${card({ title: t('Window'), cls: 'ws-look' }, [
                    fieldRow({
                        label: t('Name'),
                        htmlFor: 'ws-name',
                        control: html`<input
                            id="ws-name"
                            type="text"
                            autocomplete="off"
                            maxlength="32"
                            placeholder=${t('Work, Family, Games…')}
                            .value=${this.name}
                            @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)}
                        />`,
                    }),
                    fieldRow({
                        label: t('Description'),
                        htmlFor: 'ws-description',
                        control: html`<input
                            id="ws-description"
                            type="text"
                            autocomplete="off"
                            maxlength="200"
                            placeholder=${t('Optional')}
                            .value=${this.description}
                            @input=${(e: Event) => (this.description = (e.target as HTMLInputElement).value)}
                        />`,
                    }),
                    blockRow(
                        html`<div class="symbols" role="group" aria-label=${t('Symbol')} style="--hue:${hue}">
                            ${old && (old.account || old.room)
                                ? html`<button type="button" class="picture" aria-pressed=${this.symbol === '' ? 'true' : 'false'} @click=${() => (this.symbol = '')}>
                                      ${t('Picture')}
                                  </button>`
                                : nothing}
                            ${(this.allSymbols ? WS_SYMBOLS : shortSymbols(this.store, this.symbol)).map(
                                (sym) =>
                                    html`<button type="button" class="symbol" aria-label=${sym} aria-pressed=${this.symbol === sym ? 'true' : 'false'} @click=${() => (this.symbol = sym)}>
                                        ${sym}︎
                                    </button>`,
                            )}
                            ${this.allSymbols
                                ? nothing
                                : html`<button type="button" class="more" aria-label=${t('More')} @click=${() => (this.allSymbols = true)}>${t('More')}</button>`}
                        </div>`,
                    ),
                    blockRow(
                        html`<div class="colors" role="group" aria-label=${t('Colour')}>
                            ${WS_COLORS.map(
                                (c) =>
                                    html`<button type="button" data-color=${c} aria-label=${c} style="--c:${WS_HUES[c]}" aria-pressed=${this.color === c ? 'true' : 'false'} @click=${() => (this.color = c)}></button>`,
                            )}
                        </div>`,
                    ),
                ])}
                <aim-ws-appearance
                    .store=${this.store}
                    .acc=${this.store.state.activeAccount ?? ''}
                    .value=${this.appearance}
                    @change=${(e: CustomEvent<WsAppearance>) => this.#appearanceChanged(e.detail)}
                ></aim-ws-appearance>
                ${card({ title: t('Shows'), cls: 'ws-rules' }, [
                    noteRow(ruleless ? t('No rule: every chat of every account.') : touchWords()
                          ? t('Tap: show, again: leave out, again: no rule.')
                          : t('Click: show, again: leave out, again: no rule.')),
                    local.length > 1
                        ? blockRow(
                              html`<div class="caption">${t('Accounts')}</div>
                                  <div class="chips accounts">${local.map((a) => this.#chip(a, names.get(a) ?? a, this.accounts, (m) => (this.accounts = m), false, a))}</div>`,
                          )
                        : nothing,
                    blockRow(
                        html`<div class="caption">${t('Kinds of chat')}</div>
                            <div class="chips types">${CHAT_TYPES.map((ty) => this.#chip(ty, typeLabel(ty), this.types, (m) => (this.types = m)))}</div>`,
                    ),
                    blockRow(
                        html`<div class="caption">${t('Domains')}</div>
                            ${Object.keys(this.domains).length
                                ? html`<div class="chips domains">${Object.keys(this.domains).map((d) => this.#chip(d, d, this.domains, (m) => (this.domains = m), true))}</div>`
                                : nothing}
                            <div class="domain-row">
                                <input
                                    type="text"
                                    class="domain"
                                    placeholder="company.org, *.company.org"
                                    aria-label=${t('Domain')}
                                    .value=${this.domain}
                                    @input=${(e: Event) => (this.domain = (e.target as HTMLInputElement).value)}
                                    @keydown=${(e: KeyboardEvent) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            this.#addDomain();
                                        }
                                    }}
                                />
                                <button type="button" class="btn btn--quiet add-domain" ?disabled=${!this.domain.trim()} @click=${this.#addDomain}>${t('Add')}</button>
                            </div>`,
                    ),
                    older
                        ? blockRow(
                              html`<div class="caption">${t('Older filters')}</div>
                                  <div class="chips older"><span class="chip"><span class="text">${older}</span></span>
                                  <button type="button" class="btn btn--quiet drop-older" @click=${() => (this.keepOlder = false)}>${t('Remove')}</button></div>`,
                          )
                        : nothing,
                ])}
                ${card({ title: t('Chats'), cls: 'ws-chats' }, [
                    this.#picked('add'),
                    this.picking === 'add' ? this.#picker() : actionRow({ title: t('Add chats…'), cls: 'add-chats', trailing: 'none', onClick: () => this.#pick('add') }),
                    this.#picked('out'),
                    this.picking === 'out' ? this.#picker() : actionRow({ title: t('Leave out chats…'), cls: 'leave-out', trailing: 'none', onClick: () => this.#pick('out') }),
                    noteRow(t('Left out wins, then added, then the rules above.'), { cls: 'precedence' }),
                ])}
                ${card({ title: t('Room categories'), cls: 'ws-categories' }, [
                    ...this.rules.map((r) => this.#rule(r)),
                    this.picking === 'room' ? this.#roomPicker() : actionRow({ title: t('Add a room…'), cls: 'add-room', trailing: 'none', onClick: () => this.#pick('room') }),
                ])}
                ${card({ title: t('Notifications'), cls: 'ws-notify' }, [
                    choiceRow<WsNotify>({
                        title: t('Notify'),
                        name: 'ws-notify',
                        options: [
                            { label: t('Default'), value: '' },
                            { label: t('All'), value: 'all' },
                            { label: t('Mentions'), value: 'mentions' },
                            { label: t('Off'), value: 'none' },
                        ],
                        value: this.notify,
                        onPick: (v) => (this.notify = v),
                    }),
                ])}
                ${this.wsId && this.#old && workspaces(this.store).canRemove(this.#old)
                    ? card({ title: t('Delete window'), cls: 'ws-delete', bare: true }, [
                          actionRow({ title: t('Delete window…'), cls: 'delete', danger: true, trailing: 'none', onClick: () => void this.#delete() }),
                      ])
                    : nothing}
                ${this.error ? noteRow(this.error, { error: true }) : nothing}
            </form>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" class="btn save" form="ws-editor" type="submit" ?disabled=${this.busy || !this.name.trim()}>${t('Save')}</button>
        </aim-sheet>`;
    }

    #chip(key: string, label: string, map: Record<string, Tri>, set: (m: Record<string, Tri>) => void, removable = false, hint?: string) {
        const s = map[key] ?? '';
        const state = s === 'in' ? t('Shown') : s === 'out' ? t('Left out') : t('No rule');
        return html`<button
            type="button"
            class="chip"
            data-key=${key}
            data-state=${s}
            title=${hint ?? nothing}
            aria-label=${`${label}: ${state}`}
            @click=${() => {
                const n = next(s);
                if (removable && n === '') {
                    const { [key]: _gone, ...rest } = map;
                    set(rest);
                } else set({ ...map, [key]: n });
            }}
        >
            ${s === 'in' ? icon('check', 14) : s === 'out' ? icon('close', 14) : nothing}<span class="text">${label}</span>
        </button>`;
    }

    #addDomain = () => {
        const d = this.domain.trim().toLowerCase().replace(/^@/, '');
        if (!d || !/^(\*\.)?[^\s@/*]+$/.test(d)) return;
        this.domains = { ...this.domains, [d]: 'in' };
        this.domain = '';
    };

    /** The chats added (or left out) by hand, as chips with a cross. */
    #picked(which: 'add' | 'out') {
        const map = which === 'add' ? this.added : this.leftOut;
        const keys = Object.keys(map);
        if (!keys.length) return nothing;
        return blockRow(
            html`<div class="caption">${which === 'add' ? t('Added') : t('Left out')}</div>
                <div class="chips ${which === 'add' ? 'added' : 'left-out'}" role="list">
                    ${keys.map((key) => {
                        const row = this.#candidates().find((c) => chatKeyOf(c.jid) === key);
                        const name = row ? this.#name(row) : shortJid(key);
                        return html`<span class="chip" role="listitem" data-chat=${key} data-state=${which === 'add' ? 'in' : 'out'} title=${key}>
                            <aim-avatar .acc=${row ? chatAcc(row, this.#acc) : this.#acc} .jid=${row?.jid ?? key} .name=${name} ?room=${!!row?.groupchat}></aim-avatar>
                            <span class="text">${name}</span>
                            <button type="button" class="tool drop" title=${t('Remove')} @click=${() => this.#drop(which, key)}>
                                ${icon('close', 14)}<span class="sr-only">${t('Remove')}</span>
                            </button>
                        </span>`;
                    })}
                </div>`,
        );
    }

    /** One rule: the room's name, its categories as chips (on or off), and a cross to drop the rule. */
    #rule(r: TagCategoryRule) {
        const acc = this.#accOf(r.acc);
        const m = mux(this.store);
        const listed = m.channels(acc, r.room) ?? [];
        const cats = [...new Set([...listed.map((c) => (c.category ?? '').trim()).filter(Boolean), ...r.categories])];
        return blockRow(
            html`<div class="caption rule-head">
                    ${m.roomName(acc, r.room)}${this.#many ? ` · ${r.acc}` : ''}
                    <button type="button" class="tool drop-rule" title=${t('Remove')} @click=${() => (this.rules = this.rules.filter((x) => x !== r))}>
                        ${icon('close', 14)}<span class="sr-only">${t('Remove')}</span>
                    </button>
                </div>
                ${cats.length
                    ? html`<div class="chips categories" data-room=${r.room}>
                          ${cats.map((c) => {
                              const on = r.categories.includes(c);
                              return html`<button
                                  type="button"
                                  class="chip"
                                  data-key=${c}
                                  data-state=${on ? 'in' : ''}
                                  aria-pressed=${on ? 'true' : 'false'}
                                  @click=${() => this.#toggleCategory(r, c)}
                              >
                                  ${on ? icon('check', 14) : nothing}<span class="text">${c}</span>
                              </button>`;
                          })}
                      </div>`
                    : html`<p class="row note no-categories">${t('This room has no categories.')}</p>`}`,
        );
    }

    #toggleCategory(r: TagCategoryRule, c: string) {
        const categories = r.categories.includes(c) ? r.categories.filter((x) => x !== c) : [...r.categories, c];
        this.rules = this.rules.map((x) => (x === r ? { ...x, categories } : x));
    }

    /** The store's spelling of an account the rule names (bare, lower case). */
    #accOf(acc: string): string {
        return this.store.state.accounts.find((a) => normJid(a) === acc) ?? acc;
    }

    /** The MUX rooms we are in (their lobby rows), every account's, by name. */
    #rooms(): Array<{ acc: string; room: string; name: string }> {
        const seen = new Set<string>();
        const out: Array<{ acc: string; room: string; name: string }> = [];
        const m = mux(this.store);
        for (const c of this.store.state.chats) {
            if (!c.mux_room || !isListed(c)) continue;
            const room = roomOf(c.mux_room).toLowerCase();
            const acc = chatAcc(c, this.#acc);
            const key = `${normJid(acc)} ${room}`;
            if (seen.has(key) || this.rules.some((r) => r.acc === normJid(acc) && r.room === room)) continue;
            seen.add(key);
            out.push({ acc, room, name: m.roomName(acc, room) });
        }
        return out.sort((a, b) => a.name.localeCompare(b.name));
    }

    #roomPicker() {
        const rooms = this.#rooms();
        return blockRow(
            html`<div class="picker rooms">
                <div class="list">
                    ${rooms.length
                        ? rooms.map(
                              (x) => html`<button
                                  type="button"
                                  class="chat pick-room"
                                  data-room=${x.room}
                                  @click=${() => {
                                      this.rules = [...this.rules, { acc: normJid(x.acc), room: x.room, categories: [] }];
                                      this.picking = '';
                                  }}
                              >
                                  ${this.#chatFace(x.acc, x.room, x.name, true, `${x.room}${this.#many ? ` · ${normJid(x.acc)}` : ''}`)}
                              </button>`,
                          )
                        : html`<p class="row note">${t('Nothing matches.')}</p>`}
                </div>
                <div class="done"><button type="button" class="btn btn--quiet pick-done" @click=${() => (this.picking = '')}>${t('Done')}</button></div>
            </div>`,
        );
    }

    /** A picker row's picture, name and address line. */
    #chatFace(acc: string, jid: string, name: string, room: boolean, line: string) {
        return html`<aim-avatar .acc=${acc} .jid=${jid} .name=${name} ?room=${room}></aim-avatar>
            <span class="who"><span class="name">${name}</span><span class="jid">${line}</span></span>`;
    }

    #drop(which: 'add' | 'out', key: string) {
        const { [key]: _gone, ...rest } = which === 'add' ? this.added : this.leftOut;
        if (which === 'add') this.added = rest;
        else this.leftOut = rest;
    }

    #pick(which: 'add' | 'out' | 'room') {
        this.picking = which;
        this.query = '';
    }

    /** The chats to pick from, every account's, by name; the search narrows them. */
    #picker() {
        const which = this.picking as 'add' | 'out';
        const q = this.query.trim().toLowerCase();
        const rows = this.#candidates().filter((c) => matchesQuery(q, this.#name(c), c.jid));
        const map = which === 'add' ? this.added : this.leftOut;
        return blockRow(
            html`<div class="picker">
                <input
                    type="search"
                    class="pick-search"
                    placeholder=${t('Search')}
                    aria-label=${t('Search')}
                    .value=${this.query}
                    @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
                    @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'Enter') e.preventDefault();
                    }}
                />
                <div class="list">
                    ${rows.length
                        ? rows.map((c) => {
                              const key = chatKeyOf(c.jid);
                              const acc = normJid(chatAcc(c, this.#acc));
                              const accs = map[key];
                              const on = !!accs && (!accs.length || accs.includes(acc));
                              const name = this.#name(c);
                              return html`<label class="chat" data-chat=${key}>
                                  ${this.#chatFace(chatAcc(c, this.#acc), c.jid, name, c.groupchat, `${key}${this.#many ? ` · ${acc}` : ''}`)}
                                  <input type="checkbox" .checked=${on} @change=${(e: Event) => this.#tick(which, key, acc, (e.target as HTMLInputElement).checked)} />
                              </label>`;
                          })
                        : html`<p class="row note">${t('Nothing matches.')}</p>`}
                </div>
                <div class="done"><button type="button" class="btn btn--quiet pick-done" @click=${() => (this.picking = '')}>${t('Done')}</button></div>
            </div>`,
        );
    }

    /** Tick a chat in or out of a list, on the account its row is: a chat is added or left out, never both. */
    #tick(which: 'add' | 'out', key: string, acc: string, on: boolean) {
        const edit = (m: Record<string, string[]>, add: boolean): Record<string, string[]> => {
            const accs = m[key];
            if (add) {
                if (accs && !accs.length) return m;
                return { ...m, [key]: [...new Set([...(accs ?? []), acc])] };
            }
            if (!accs) return m;
            const left = accs.length ? accs.filter((a) => a !== acc) : [];
            const { [key]: _gone, ...rest } = m;
            return left.length ? { ...rest, [key]: left } : rest;
        };
        if (which === 'add') {
            this.added = edit(this.added, on);
            if (on) this.leftOut = edit(this.leftOut, false);
        } else {
            this.leftOut = edit(this.leftOut, on);
            if (on) this.added = edit(this.added, false);
        }
    }

    get #acc(): string {
        return this.store.state.activeAccount;
    }

    get #many(): boolean {
        return this.store.state.accounts.length > 1;
    }

    #candidates(): ChatEntry[] {
        const seen = new Set<string>();
        const out: ChatEntry[] = [];
        for (const c of this.store.state.chats) {
            if (!isListed(c) || isPm(c)) continue;
            const key = `${normJid(chatAcc(c, this.#acc))} ${chatKeyOf(c.jid)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(c);
        }
        // Every account's chats: two self chats are each its account's own contact (`plainSelves`).
        this.#plainSelf = plainSelves(out, this.#acc);
        return out.sort((a, b) => this.#name(a).localeCompare(this.#name(b)));
    }

    /** `#candidates` holds two accounts' self chats or more, set by it before `#name` is asked. */
    #plainSelf = false;

    #name(c: ChatEntry): string {
        if (isSelfChat(c, chatAcc(c, this.#acc))) return selfTitle(this.store, chatAcc(c, this.#acc), this.#plainSelf);
        return c.name || shortJid(c.jid);
    }

    /** The filter the form says, over what the record had: its other keys kept, the older filters too unless dropped. */
    filter(): TagFilter {
        const base = { ...((this.#old?.filter ?? {}) as Record<string, unknown>) };
        for (const k of OWN_KEYS) delete base[k];
        delete base.auto;
        if (!this.keepOlder) for (const k of OLDER_KEYS) delete base[k];
        const pick = (m: Record<string, Tri>, s: Tri) =>
            Object.entries(m)
                .filter(([, v]) => v === s)
                .map(([k]) => k);
        const f: Record<string, unknown> = { ...base };
        if (this.symbol) f.symbol = this.symbol;
        const description = this.description.replace(/\s+/g, ' ').trim();
        if (description) f.description = description;
        f.color = this.color;
        if (this.notify) f.notify = this.notify;
        Object.assign(f, appearanceKeys(this.appearance));
        const lists: Array<[string, string[]]> = [
            ['accounts', pick(this.accounts, 'in')],
            ['skip_accounts', pick(this.accounts, 'out')],
            ['types', pick(this.types, 'in')],
            ['skip_types', pick(this.types, 'out')],
            ['domains', pick(this.domains, 'in')],
            ['skip_domains', pick(this.domains, 'out')],
            ['chats', Object.keys(this.added)],
            ['exclude', Object.keys(this.leftOut)],
        ];
        for (const [k, v] of lists) if (v.length) f[k] = v;
        const accs = (m: Record<string, string[]>) => Object.fromEntries(Object.entries(m).filter(([, a]) => a.length));
        if (Object.keys(accs(this.added)).length) f.chat_accounts = accs(this.added);
        if (Object.keys(accs(this.leftOut)).length) f.exclude_accounts = accs(this.leftOut);
        const rules = this.rules.filter((r) => r.categories.length);
        if (rules.length) f.room_categories = rules;
        return f as TagFilter;
    }

    #save = async (e: Event) => {
        e.preventDefault();
        const typed = this.name.trim();
        if (this.busy || !typed) return;
        // Default's name drawn in the user's language and left as it was stays the record's own.
        const old = this.#old;
        const name = old?.isDefault && typed === old.name ? old.tagName : typed;
        this.busy = true;
        this.error = '';
        try {
            const tag = await tags(this.store).save({ ...(this.wsId ? { id: this.wsId } : {}), name, filter: this.filter() });
            this.#saved = true;
            // The picture the record had, replaced: its shared item goes.
            const was = appearanceOf(old?.filter as Record<string, unknown> | undefined).picture;
            if (was && was !== this.appearance.picture) workspaceAppearance(this.store).forget(was);
            if (this.symbol) rememberPick(this.store.settings, WS_SYMBOL_RECENTS, this.symbol, 8);
            // A new workspace comes to the front, as Slack opens one just made.
            if (!this.wsId) workspaces(this.store).select(tag.id);
            this.#close();
        } catch (err) {
            this.error = errorText(err);
        } finally {
            this.busy = false;
        }
    };

    async #delete() {
        const w = this.#old;
        if (!w) return;
        const ok = await this.store.ui.confirm({
            title: t('Delete {name}?', { name: w.name }),
            text: w.auto ? t('It will not come back by itself.') : t('Its chats stay where they are.'),
            confirm: t('Delete'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        this.error = '';
        try {
            await workspaces(this.store).remove(w.id);
        } catch (err) {
            this.error = errorText(err);
            return;
        }
        this.#close();
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('workspace-editor', (props, { store }) => {
    const id = typeof props.id === 'string' ? props.id : '';
    const picks = Array.isArray(props.chats)
        ? (props.chats as unknown[]).filter((x): x is { acc: string; jid: string } => !!x && typeof (x as { jid?: unknown }).jid === 'string' && typeof (x as { acc?: unknown }).acc === 'string')
        : [];
    return html`<aim-workspace-editor-sheet .store=${store} .wsId=${id} .picks=${picks}></aim-workspace-editor-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-workspace-editor-sheet': AimWorkspaceEditorSheet;
    }
}

/** The setting that keeps the symbols picked for workspaces last, newest first (a JSON list; this device's). */
export const WS_SYMBOL_RECENTS = 'ws_symbol_recents';

/** The symbols most workspaces take, the short set's ground. */
export const WS_COMMON_SYMBOLS: readonly string[] = ['★', '◆', '●', '♥', '⚙', '✉', '☕', '♫', '✈', '⌂', '⚡', '#'];

/**
 * The editor's short set of symbols, as the emoji picker leads with its
 * recents: the one the workspace has, the ones picked here last, then
 * the common ones, twelve in all; the whole set behind More.
 */
export function shortSymbols(store: Store, current: string): string[] {
    const recent = recentPicks(store.settings, WS_SYMBOL_RECENTS).filter((x) => WS_SYMBOLS.includes(x));
    return [...new Set([...(current && WS_SYMBOLS.includes(current) ? [current] : []), ...recent, ...WS_COMMON_SYMBOLS])].slice(0, 12);
}
