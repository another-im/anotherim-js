import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import { chatAcc, type ChatEntry, type GatewayResolution, type RosterItem } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { AddressResolver, gateways, resolutionText, startResolved, type ResolveState } from '../state/gateways.js';
import { GatewayLookup, gatewayRules, gatewayTabs, gatewayTitle, onGateway, type GatewayLookupState } from '../state/gateway-tab.js';
import { isActive, presenceTone } from '../state/chat-actions.js';
import { seenShow } from '../state/idle.js';
import { typing } from '../state/typing.js';
import { isSelfChat, selfEntry } from '../state/self-chat.js';
import { registerSheet } from './sheets/registry.js';
import { showStatusDots } from '../state/preferences.js';
import { shareIn } from '../state/share-in.js';
import { sharedStyles } from './shared-styles.js';
import { chatRowStyles } from './chat-row-styles.js';
import { icon } from './icon.js';
import { shortJid } from './format.js';
import './sheet.js';
import './avatar.js';
import './add-contact-sheet.js';

/** Which strip a row sits under: an existing chat, or a roster contact with no chat yet. */
type Section = 'chats' | 'contacts';

/** The new-chat picker's segmented control: everything, or one kind of row. */
/** The fixed tabs, then one per linked gateway: `gateway:<its JID>` (state/gateway-tab.ts). */
export type PickerTab = 'all' | 'chats' | 'contacts' | 'rooms' | `gateway:${string}`;

/** The gateway a tab is for, '' for the fixed ones. */
function tabGateway(tab: PickerTab): string {
    return tab.startsWith('gateway:') ? tab.slice('gateway:'.length) : '';
}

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
    /** A person's show (CHATLIST.md §4), the dot on their avatar; "" for a room or offline. */
    presence: string;
}

/** What the new-chat picker has chosen: a row, or the typed address. */
type Choice = { kind: 'row'; acc: string; jid: string } | { kind: 'address' } | { kind: 'gateway'; jid: string } | null;

/**
 * Text that could be an address rather than a name to search for: a JID, an
 * `@name` or `#name` some gateway might know, a phone number -- whatever
 * `gateway resolve` might make something of. The verdict
 * is the resolver's; this only decides whether to ask.
 */
export function addressShaped(text: string): boolean {
    const s = text.trim();
    if (!s) return false;
    return /^[@#!+]/.test(s) || s.includes('@') || /^[\d\s().-]{3,}$/.test(s);
}

/**
 * The chat picker: one full-height sheet for "Forward to", "New chat" and
 * "Share to…" (`ChatPicker.qml`). A search field, the accounts as a row of avatars, and
 * the rows of the account picked under two strips: "Chats" -- Saved messages
 * first, then the conversations in the list's order, and the bookmarked
 * rooms -- and "Contacts", the address book: the roster rows the chat list
 * holds without a conversation (`source === 'roster'`, not `isActive`) and
 * the roster items with no row at all, by name, each with their presence
 * dot (CHATLIST.md §2, §6). Each row has a round check at its right;
 * the action button along the bottom says what will happen. New chat adds a
 * segmented control over the strips -- All, Chats (people), Contacts, Rooms
 * (the bookmarked and joined rooms the list holds) -- and the search
 * narrows whatever the control shows.
 *
 * Forward is multi-select: one `message forward` per chat ticked, in list
 * order, then close. A forward is a copy of one account's row, so the other
 * accounts' chats are listed but disabled. New chat is single-select: a chat
 * opens, a contact with no chat yet gets one, and text shaped like an address
 * adds a first row "Start a chat with …" carrying the resolver's verdict --
 * the old address form's whole behaviour (a roster item, for XMPP or behind a
 * gateway, with the "Add to my contacts" tick). There is no per-network mode: finding someone behind a
 * gateway is the gateway's own search (Find people, XEP-0055 on the
 * gateway), and an address typed here is whatever the server resolves it
 * to -- except a Matrix ID where the domain lists a Matrix gateway, which the
 * resolver translates itself, at once ("@alice:matrix.org on Matrix via
 * matrix.another.im"; a `#room:server` alias is joined as a room, and the
 * roster tick goes). A second tap on the chosen row confirms; Enter confirms.
 *
 * Share to… is what another app shared with the Android app
 * (`state/share-in.ts`): single-select as New chat, over every account's
 * rows with no tabs and no address, and the chat picked opens with the
 * files in its tray and the words in its field, for the user to send.
 * Closed any other way -- Cancel, Esc, Back -- the share is dropped.
 *
 * The store holds only the active account's chats and roster, so another
 * account's are read once through the API for the sheet's life; picking a
 * chat there switches the app to that account first.
 */
@customElement('aim-chat-picker')
export class AimChatPicker extends LitElement {
    static override styles = [
        sharedStyles,
        chatRowStyles,
        css`
            :host {
                display: contents;
            }

            .picker-gateway,
            .gateway-desc {
                margin: -4px 4px 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .picker-search {
                display: flex;
                align-items: center;
                gap: 10px;
                height: 44px;
                padding: 0 14px;
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-dim);
            }

            .picker-search input {
                flex: 1;
                min-width: 0;
                border: 0;
                padding: 0;
                background: transparent;
                color: var(--text-primary);
                font: inherit;
                outline: none;
            }

            .picker-accounts {
                display: flex;
                gap: 10px;
                margin-top: 12px;
                padding: 12px 8px 10px;
                border-radius: var(--radius-control);
                background: var(--surface);
                overflow-x: auto;
                scrollbar-width: thin;
            }

            .picker-account {
                display: flex;
                flex: 0 0 auto;
                flex-direction: column;
                align-items: center;
                gap: 8px;
                width: 76px;
                padding: 4px 0;
                border-radius: var(--radius-control);
                color: var(--text-primary);
            }

            .picker-account:hover,
            .picker-account:focus-visible {
                background: var(--menu-hover);
            }

            /* The ring and the check, as the palette swatches are drawn. */
            .picker-account .ring {
                position: relative;
                border-radius: 50%;
            }

            .picker-account[aria-pressed='true'] .ring {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            .picker-account .mark {
                display: none;
                position: absolute;
                right: -3px;
                bottom: -3px;
                width: 18px;
                height: 18px;
                border-radius: 50%;
                background: var(--accent);
                color: var(--text-on-accent);
                place-items: center;
                box-shadow: 0 0 0 2px var(--surface);
            }

            .picker-account[aria-pressed='true'] .mark {
                display: grid;
            }

            .picker-account .label {
                max-width: 100%;
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* All | Chats | Contacts | Rooms, one pill each in a tray. */
            .segments {
                display: flex;
                gap: 2px;
                margin-top: 12px;
                padding: 3px;
                border-radius: var(--radius-control);
                background: var(--surface);
            }

            .segment {
                flex: 1;
                min-width: 0;
                padding: 6px 8px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .segment:hover {
                color: var(--text-primary);
            }

            .segment[aria-selected='true'] {
                background: var(--field);
                color: var(--text-primary);
            }

            .picker-list {
                list-style: none;
                margin: 12px 0 0;
                padding: 4px 0;
                border-radius: var(--radius-control);
                background: var(--surface);
            }

            /* The strips are chat-row-styles.ts' section, on the picker's own inset. */
            .picker-list .section {
                padding: 10px 14px 4px;
            }

            .picker-list .section:first-child {
                padding-top: 6px;
            }

            .picker-row {
                display: flex;
                align-items: center;
                gap: 12px;
                width: 100%;
                padding: 8px 14px;
                text-align: left;
                color: var(--text-primary);
            }

            .picker-row:hover,
            .picker-row:focus-visible {
                background: var(--menu-hover);
            }

            .picker-row:disabled {
                opacity: 0.5;
                cursor: default;
            }

            .picker-row:disabled:hover {
                background: transparent;
            }

            /* The presence dot on a person's avatar, as the chat list draws it. */
            .face {
                position: relative;
                flex: 0 0 auto;
                display: block;
            }


            /* .who and .name are chat-row-styles.ts'; the line under the name is the picker's own. */
            .sub {
                display: flex;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                align-items: center;
                gap: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .sub .icon {
                flex: none;
            }

            .sub.bad {
                color: var(--negative);
            }

            .picker-check {
                display: grid;
                flex: none;
                place-items: center;
                width: 22px;
                height: 22px;
                border-radius: 50%;
                border: 2px solid var(--text-dim);
                opacity: 0.55;
                color: var(--text-on-accent);
            }

            .picker-check svg {
                display: none;
            }

            .picker-row[aria-pressed='true'] .picker-check {
                opacity: 1;
                background: var(--accent);
                border-color: var(--accent);
            }

            .picker-row[aria-pressed='true'] .picker-check svg {
                display: block;
            }

            .tick {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 0 14px 10px 66px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .empty {
                margin: 0;
                padding: 18px 14px;
                color: var(--text-dim);
                text-align: center;
            }

            .error {
                margin: 8px 4px 0;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            .picker-action {
                width: 100%;
                padding: 12px;
                border-radius: var(--radius-control);
                font-size: var(--font-size);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) mode: 'forward' | 'new-chat' | 'share' = 'new-chat';

    /** The account the picker was opened from: the message's for a forward. */
    @property({ type: String }) acc = '';

    /** Forward: the chat the message is in, and the message. */
    @property({ type: String }) chat = '';
    @property({ type: Number }) timestamp = 0;
    /**
     * Forward of a selection: every message picked, oldest first, each sent
     * as a forward of its own to each chat ticked (as Dino forwards a
     * multi-selection). Empty for the one `timestamp`.
     */
    @property({ attribute: false }) timestamps: number[] = [];

    /**
     * New chat opened for a gateway: the gateway's JID, named in one dim
     * line under the address field. Transports passed it from a gateway's
     * card; no card offers New chat any more, so nothing does today.
     */
    @property({ type: String }) gateway = '';

    /** Share: the share's id (`ShareIn`), dropped unless a chat is picked. */
    @property({ type: String }) share = '';
    #shared = false;

    /** The account whose chats are listed. */
    @state() private account = '';
    @state() private query = '';
    /** New chat: which kind of row the segmented control shows. */
    @state() private tab: PickerTab = 'all';
    @state() private picked: string[] = [];
    @state() private chosen: Choice = null;
    @state() private add = true;
    @state() private resolving: ResolveState = { address: '', resolution: null, busy: false, error: '' };
    /** On a gateway's tab: what the gateway made of the text typed. */
    @state() private looking: GatewayLookupState = { text: '', busy: false, jid: '', error: '' };
    /** Bumped when the gateways or their rules move, to redraw the tabs. */
    @state() private gatewaysRev = 0;

    /** The pause before a gateway's tab asks the gateway (tests shorten it). */
    @property({ attribute: false }) lookupMs: number | undefined;
    @state() private error = '';
    @state() private starting = false;
    /** Rosters fetched per account (bumped on arrival to redraw). */
    @state() private fetched = 0;

    /** The roster of each account but the one in front, read once. */
    #rosters = new Map<string, RosterItem[]>();
    #resolver: AddressResolver | undefined;
    #lookup: GatewayLookup | undefined;
    #unsubscribe: (() => void) | undefined;
    #offGateways: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.account = this.acc || this.store.state.activeAccount;
        this.#unsubscribe = this.store.subscribe(() => this.requestUpdate());
        if (this.mode === 'new-chat') {
            this.#useResolver(this.account);
            const bump = () => this.gatewaysRev++;
            this.#offGateways = [gateways(this.store).subscribe(bump), gatewayRules(this.store).subscribe(bump)];
        }
        this.#ensure(this.account);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        // Dropped once it is gone for good, not when a redraw moves it.
        if (this.mode === 'share' && !this.#shared) {
            queueMicrotask(() => {
                if (!this.isConnected && !this.#shared) shareIn(this.store)?.cancel(this.share);
            });
        }
        this.#unsubscribe?.();
        this.#resolver?.dispose();
        this.#resolver = undefined;
        this.#lookup?.dispose();
        this.#lookup = undefined;
        for (const off of this.#offGateways) off();
        this.#offGateways = [];
    }

    /** The resolver, for tests. */
    get resolver(): AddressResolver | undefined {
        return this.#resolver;
    }

    // -- the lists ------------------------------------------------------------

    /** Every account for the row; the picker's own when the store has none listed yet. */
    #accounts(): string[] {
        const all = this.store.state.accounts;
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
        const forward = this.mode === 'forward';
        const { chats, roster } = this.#listOf(acc);
        const foreign = forward && acc !== this.acc;
        const skip = (jid: string) => forward && acc === this.acc && jid === this.chat;
        // The conversations, and the rooms we are bookmarked in but left:
        // a room is a chat to pick whatever its join stands at.
        const rest = chats.filter((c) => !isSelfChat(c, acc) && !skip(c.jid) && (isActive(c) || c.groupchat));
        const self = chats.find((c) => isSelfChat(c, acc)) ?? selfEntry(acc);
        const out: Row[] = [];
        if (acc && !skip(self.jid)) {
            out.push({
                acc,
                jid: self.jid,
                name: t('Saved messages'),
                sub: foreign ? t('Another account') : forward ? t('Forward here to save') : t('Notes to yourself'),
                groupchat: false,
                self: true,
                section: 'chats',
                disabled: foreign,
                presence: '',
            });
        }
        for (const c of rest) {
            out.push({
                acc,
                jid: c.jid,
                name: c.name || shortJid(c.jid),
                sub: foreign ? t('Another account') : this.#subtitle(c),
                groupchat: c.groupchat,
                self: false,
                section: 'chats',
                disabled: foreign,
                presence: c.groupchat ? '' : this.#seen(acc, c),
            });
        }
        // The address book, by name: the chat list's own roster rows with no
        // conversation yet (against tacky every contact has a row, so this
        // is where the contacts are), plus any roster item the list has no
        // row for. A forward to one starts the chat as a new chat would.
        const listed = chats
            .filter((c) => !isSelfChat(c, acc) && !skip(c.jid) && !c.groupchat && !isActive(c) && c.jid !== acc)
            .map((c) => ({ jid: c.jid, name: c.name ?? '', presence: this.#seen(acc, c) }));
        const unlisted = roster
            .filter((r) => r.jid !== acc && !chats.some((c) => c.jid === r.jid))
            .map((r) => ({ jid: r.jid, name: r.name ?? '', presence: '' }));
        const contacts = [...listed, ...unlisted].sort((a, b) => (a.name || a.jid).localeCompare(b.name || b.jid));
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
     * A person's dot as the chat list draws it: the presence read through
     * the idle time and what they are doing in the chat (state/idle.ts
     * seenShow), so "online" is green only while it is confirmed and a
     * contact idle for hours is not drawn as present. The picker took the
     * bare <show> and so disagreed with the list for the same contact (the
     * user: "in open chat dialog (and also forward) the statuses are
     * totally incorrect").
     */
    #seen(acc: string, c: ChatEntry): string {
        const engaged = !!this.store && typing(this.store).engaged(acc, c.jid);
        return seenShow(c.presence, c.idle_since, Date.now(), engaged);
    }

    /** Under the name: the kind for a room, the address for a person. */
    #subtitle(c: ChatEntry): string {
        return c.groupchat ? t('Room') : c.jid;
    }

    /** The rows the segmented control lets through (every row in a forward or a share). */
    #inTab(r: Row): boolean {
        if (this.mode !== 'new-chat') return true;
        switch (this.tab) {
            case 'chats':
                return r.section === 'chats' && !r.groupchat;
            case 'contacts':
                return r.section === 'contacts';
            case 'rooms':
                return r.groupchat;
            case 'all':
                return true;
            default: {
                // A gateway's tab: the people and chats on its domain; every row once its tab is gone (unlinked meanwhile).
                const gw = this.#tabGateway();
                return gw ? !r.self && !r.groupchat && onGateway(r.jid, gw) : true;
            }
        }
    }

    #visible(): Row[] {
        const q = this.query.trim().toLowerCase();
        const rows = this.rows().filter((r) => this.#inTab(r));
        if (!q) return rows;
        return rows.filter((r) => r.name.toLowerCase().includes(q) || r.jid.toLowerCase().includes(q));
    }

    // -- selection ------------------------------------------------------------

    #isPicked(r: Row): boolean {
        if (this.mode === 'forward') return this.picked.includes(r.jid);
        return this.chosen?.kind === 'row' && this.chosen.acc === r.acc && this.chosen.jid === r.jid;
    }

    #tap(r: Row) {
        if (r.disabled) return;
        if (this.mode === 'forward') {
            this.picked = this.picked.includes(r.jid) ? this.picked.filter((j) => j !== r.jid) : [...this.picked, r.jid];
            return;
        }
        if (this.#isPicked(r)) {
            this.#confirm();
            return;
        }
        this.chosen = { kind: 'row', acc: r.acc, jid: r.jid };
    }

    #tapAddress() {
        if (this.chosen?.kind === 'address') {
            this.#confirm();
            return;
        }
        this.chosen = { kind: 'address' };
    }

    /** The action button's words, and whether it does anything. */
    #action(): { label: string; enabled: boolean } {
        if (this.mode === 'forward') {
            const n = this.picked.length;
            if (!n) return { label: t('Select chats'), enabled: false };
            if (n === 1) {
                const one = this.rows(this.acc).find((r) => r.jid === this.picked[0]);
                return { label: t('Send to {name}', { name: one?.name ?? shortJid(this.picked[0]!) }), enabled: true };
            }
            return { label: tn('Send to {n} chat', 'Send to {n} chats', n), enabled: true };
        }
        const c = this.chosen;
        if (this.mode === 'share') return { label: t('Open chat'), enabled: c?.kind === 'row' };
        const enabled = !this.starting && (c?.kind === 'row' || c?.kind === 'gateway' || (c?.kind === 'address' && !!this.resolving.resolution?.ok));
        return { label: t('Start chat'), enabled };
    }

    // -- render -----------------------------------------------------------------

    override render() {
        const forward = this.mode === 'forward';
        const sharing = this.mode === 'share';
        const heading = forward ? t('Forward to') : sharing ? t('Share to…') : t('New chat');
        const action = this.#action();
        const rows = this.#visible();
        const onTab = this.mode === 'new-chat' ? this.#tabGateway() : '';
        // On a gateway's tab the gateway reads the text: no address row of tacky's.
        const address = this.mode === 'new-chat' && !onTab && addressShaped(this.query);
        const resolved = onTab ? this.#gatewayRow(rows) : nothing;
        return html`<aim-sheet
            heading=${heading}
            close-first
            style="--sheet-width: 560px; --sheet-height: 80%; --pad: 12px; --sheet-body: var(--background)"
            @keydown=${this.#onKey}
        >
            <form class="picker-search" @submit=${this.#submit}>
                ${icon('search', 20)}
                <input
                    id="new-chat-jid"
                    type="text"
                    autofocus
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder=${this.#placeholder()}
                    .value=${this.query}
                    @input=${this.#typed}
                />
            </form>
            ${this.mode === 'new-chat' && this.gateway
                ? html`<p class="picker-gateway">${t('Addresses are resolved through {gateway}.', { gateway: this.gateway })}</p>`
                : nothing}
            <div class="picker-accounts" role="group" aria-label=${t('Account')}>
                ${this.#accounts().map(
                    (acc) => html`<button
                        type="button"
                        class="picker-account"
                        data-acc=${acc}
                        title=${acc}
                        aria-pressed=${acc === this.account ? 'true' : 'false'}
                        @click=${() => this.#selectAccount(acc)}
                    >
                        <span class="ring">
                            <aim-avatar style="--size:52px" .acc=${acc} .jid=${acc} .name=${shortJid(acc)}></aim-avatar>
                            <span class="mark">${icon('check', 12)}</span>
                        </span>
                        <span class="label">${acc.split('@')[0] || acc}</span>
                    </button>`,
                )}
            </div>
            ${this.mode === 'new-chat' ? this.#segments() : nothing} ${onTab ? this.#gatewayDesc(onTab) : nothing}
            <ul class="picker-list">
                ${address ? this.#addressRow() : nothing}
                ${this.mode === 'new-chat' && this.tab === 'contacts' ? this.#manageRow() : nothing}
                ${this.#sections(rows)} ${resolved}
                ${!rows.length && !address && resolved === nothing
                    ? html`<li>
                          <p class="empty">${this.query.trim() ? t('Nothing matches.') : forward ? t('No other chats yet.') : t('No conversations yet.')}</p>
                      </li>`
                    : nothing}
            </ul>
            ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
            <button slot="actions" type="button" class="btn picker-action start" ?disabled=${!action.enabled} @click=${this.#confirm}>
                ${action.label}
            </button>
        </aim-sheet>`;
    }

    /** All | Chats | Contacts | Rooms, as tabs over the list (new chat only). */
    #segments() {
        const tabs: Array<[PickerTab, string]> = [
            ['all', t('All')],
            ['chats', t('Chats')],
            ['contacts', t('Contacts')],
            ['rooms', t('Rooms')],
            ...gatewayTabs(this.store, this.account).map((g): [PickerTab, string] => [`gateway:${g.jid}`, gatewayTitle(g)]),
        ];
        return html`<div class="segments" role="tablist" aria-label=${t('Show')}>
            ${tabs.map(
                ([id, label]) => html`<button
                    type="button"
                    role="tab"
                    class="segment"
                    data-tab=${id}
                    aria-selected=${this.tab === id ? 'true' : 'false'}
                    @click=${() => this.#selectTab(id)}
                >
                    ${label}
                </button>`,
            )}
        </div>`;
    }

    /** The search field's placeholder: on a gateway's tab, the gateway's own name for what to type. */
    #placeholder(): string {
        if (this.mode !== 'new-chat') return t('Search');
        const gw = this.#tabGateway();
        const prompt = gw ? gatewayRules(this.store).rules(this.account, gw)?.prompt : '';
        return prompt || t('Search, or type an address');
    }

    /** The gateway of the tab shown, while it still has a tab ('' otherwise). */
    #tabGateway(): string {
        void this.gatewaysRev;
        const gw = tabGateway(this.tab);
        if (!gw) return '';
        return gatewayTabs(this.store, this.account).some((g) => g.jid.toLowerCase() === gw.toLowerCase()) ? gw : '';
    }

    /** Under the tabs on a gateway's: its own words on what to type, once it has said them. */
    #gatewayDesc(gw: string) {
        const desc = gatewayRules(this.store).rules(this.account, gw)?.desc ?? '';
        return html`<p class="gateway-desc" data-gateway=${gw}>${desc}</p>`;
    }

    /**
     * Below the rows on a gateway's tab, when the text matches none of them:
     * the address the gateway gave for it (name: the text, address: the JID),
     * or the gateway's refusal in one line.
     */
    #gatewayRow(rows: Row[]) {
        const l = this.looking;
        const text = this.query.trim();
        if (!text || rows.length || l.text !== text) return nothing;
        if (l.busy) return html`<li><p class="empty gateway-busy">${t('Looking up…')}</p></li>`;
        if (l.error) return html`<li><p class="error gateway-error" role="alert">${l.error}</p></li>`;
        if (!l.jid) return nothing;
        const on = this.chosen?.kind === 'gateway' && this.chosen.jid === l.jid;
        return html`<li>
            <button
                type="button"
                class="picker-row gateway-resolved"
                data-jid=${l.jid}
                aria-pressed=${on ? 'true' : 'false'}
                @click=${() => (on ? this.#confirm() : (this.chosen = { kind: 'gateway', jid: l.jid }))}
            >
                <aim-avatar style="--size:44px" .acc=${this.account} .jid=${l.jid} .name=${text}></aim-avatar>
                <span class="who">
                    <span class="name">${text}</span>
                    <span class="sub">${l.jid}</span>
                </span>
                <span class="picker-check">${icon('check', 14)}</span>
            </button>
        </li>`;
    }

    #selectTab(id: PickerTab) {
        if (id === this.tab) return;
        this.tab = id;
        // A choice made on another tab's terms goes; the address row comes back off a gateway's tab.
        if (this.chosen?.kind === 'gateway' || (tabGateway(id) && this.chosen?.kind === 'address')) this.chosen = null;
        if (!tabGateway(id) && !this.chosen && addressShaped(this.query)) this.chosen = { kind: 'address' };
        this.#useLookup();
    }

    /** The gateway's lookup for the tab shown, made afresh for another gateway or account; none off a gateway's tab. */
    #useLookup() {
        const gw = this.mode === 'new-chat' ? tabGateway(this.tab) : '';
        if (this.#lookup && this.#lookup.gateway === gw && this.#lookupAcc === this.account) {
            this.#lookup.set(this.query);
            return;
        }
        this.#lookup?.dispose();
        this.#lookup = undefined;
        this.looking = { text: '', busy: false, jid: '', error: '' };
        if (!gw) return;
        this.#lookupAcc = this.account;
        this.#lookup = new GatewayLookup(this.store, this.account, gw, this.lookupMs);
        this.#lookup.subscribe((s) => (this.looking = s));
        this.#lookup.set(this.query);
    }

    #lookupAcc = '';

    /**
     * The rows under their strips: "Chats" (or "Rooms", when only rooms are
     * shown) over the existing chats, "Contacts" over the roster items with
     * none. A strip is drawn only over rows, so a search that empties one
     * side leaves no orphaned heading.
     */
    #sections(rows: Row[]) {
        const chats = rows.filter((r) => r.section === 'chats');
        const contacts = rows.filter((r) => r.section === 'contacts');
        const first = this.mode === 'new-chat' && this.tab === 'rooms' ? t('Rooms') : t('Chats');
        return html`${chats.length ? html`<li class="section" data-section="chats">${first}</li>${chats.map((r) => this.#row(r))}` : nothing}
        ${contacts.length ? html`<li class="section" data-section="contacts">${t('Contacts')}</li>${contacts.map((r) => this.#row(r))}` : nothing}`;
    }

    #row(r: Row) {
        const on = this.#isPicked(r);
        return html`<li>
            <button
                type="button"
                class="picker-row"
                data-jid=${r.jid}
                data-acc=${r.acc}
                aria-pressed=${on ? 'true' : 'false'}
                ?disabled=${r.disabled}
                @click=${() => this.#tap(r)}
            >
                <span class="face">
                    <aim-avatar
                        style="--size:44px"
                        .acc=${r.acc}
                        .jid=${r.jid}
                        .name=${r.name}
                        ?room=${r.groupchat}
                        .mark=${r.self ? 'bookmark' : ''}
                    ></aim-avatar>
                    ${presenceTone(r.presence) && showStatusDots(this.store)
                        ? html`<span class="dot dot--${presenceTone(r.presence)}" data-presence=${r.presence}></span>`
                        : nothing}
                </span>
                <span class="who">
                    <span class="name">${r.name}</span>
                    <span class="sub">${r.sub}</span>
                </span>
                <span class="picker-check">${icon('check', 14)}</span>
            </button>
        </li>`;
    }

    /** "Start a chat with <address>", with the resolver's verdict under it and the roster tick. */
    #addressRow() {
        const { resolution: r, busy, error, address } = this.resolving;
        const on = this.chosen?.kind === 'address';
        let verdict;
        if (r) {
            const glyph = r.kind === 'telegram' || r.kind === 'sip' || r.kind === 'matrix' ? icon(r.kind, 14) : nothing;
            verdict = html`<span class="sub resolution ${r.ok ? '' : 'bad'}" data-kind=${r.kind}>${glyph}<span>${resolutionText(r)}</span></span>`;
        } else if (busy) {
            verdict = html`<span class="sub resolution">${t('Looking up…')}</span>`;
        } else if (error) {
            verdict = html`<span class="sub resolution bad">${error}</span>`;
        } else {
            verdict = html`<span class="sub resolution">${address}</span>`;
        }
        return html`<li>
            <button
                type="button"
                class="picker-row picker-address"
                data-jid=${address}
                aria-pressed=${on ? 'true' : 'false'}
                @click=${this.#tapAddress}
            >
                <aim-avatar style="--size:44px" .name=${address} .jid=${address} mark="personAdd"></aim-avatar>
                <span class="who">
                    <span class="name">${t('Start a chat with {address}', { address: address || this.query.trim() })}</span>
                    ${verdict}
                </span>
                <span class="picker-check">${icon('check', 14)}</span>
            </button>
            ${r?.room ? nothing : this.#tick()}
        </li>`;
    }

    /**
     * First on the Contacts tab: Add contact… (add-contact-sheet.ts: an
     * address, an @username or a phone number, through whatever network the
     * server reaches), then the way into the roster manager (roster-sheet.ts).
     */
    #manageRow() {
        return html`<li>
                <button type="button" class="picker-row add-contact" @click=${() => (this.#close(), this.store.ui.open('add-contact', { acc: this.account }))}>
                    <aim-avatar style="--size:44px" mark="personAdd" .name=${t('Add contact…')}></aim-avatar>
                    <span class="who"><span class="name">${t('Add contact…')}</span></span>
                </button>
            </li>
            <li>
            <button type="button" class="picker-row manage-roster" @click=${() => (this.#close(), this.store.ui.open('roster', { acc: this.account }))}>
                <aim-avatar style="--size:44px" mark="group" .name=${t('Manage roster…')}></aim-avatar>
                <span class="who"><span class="name">${t('Manage roster…')}</span></span>
            </button>
        </li>`;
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

    #typed = (e: Event) => {
        this.query = (e.target as HTMLInputElement).value;
        this.error = '';
        if (this.mode !== 'new-chat') return;
        this.#resolver?.set(this.query);
        this.#lookup?.set(this.query);
        if (this.chosen?.kind === 'gateway') this.chosen = null;
        // Text shaped like an address is what will be started, until a row is tapped.
        if (tabGateway(this.tab)) return;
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
            this.#useLookup();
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
        this.#confirm();
    };

    #confirm = () => {
        if (this.mode === 'forward') {
            if (!this.picked.length) return;
            // Only the message's own account's rows can be ticked: its list,
            // in order, whichever account the row of accounts shows now.
            const all = this.timestamps.length ? this.timestamps : [this.timestamp];
            for (const r of this.rows(this.acc)) {
                if (!this.picked.includes(r.jid)) continue;
                for (const ts of all) this.store.forward(this.acc, this.chat, ts, r.jid);
            }
            this.#close();
            return;
        }
        const c = this.chosen;
        if (!c || this.starting) return;
        if (c.kind === 'row' && this.mode === 'share') {
            this.#shared = true;
            void shareIn(this.store)?.pick(this.share, c.acc, c.jid);
            this.#close();
            return;
        }
        if (c.kind === 'row') {
            this.#openOn(c.acc, c.jid);
            this.#close();
            return;
        }
        if (c.kind === 'gateway') {
            // As a contact's row: the chat opens, nothing is added (Add contact adds).
            void this.#openOn(this.account, c.jid);
            this.#close();
            return;
        }
        this.#startAddress();
    };

    /** Open a chat on its account, which comes to the front with it (`Store.openChat`). */
    #openOn(acc: string, jid: string): Promise<void> {
        return this.store.openChat(jid, acc || undefined);
    }

    /** The old form's Start: with the resolution that stands, else after asking once more. */
    #startAddress() {
        if (!this.#resolver) return;
        const ready = this.#resolver.ready();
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

registerSheet(
    'forward',
    (props, { store }) => html`<aim-chat-picker
        mode="forward"
        .store=${store}
        .acc=${String(props.acc ?? '')}
        .chat=${String(props.chat ?? '')}
        .timestamp=${Number(props.timestamp ?? 0)}
        .timestamps=${Array.isArray(props.timestamps) ? (props.timestamps as unknown[]).map(Number) : []}
    ></aim-chat-picker>`,
);

registerSheet(
    'share-to',
    (props, { store }) => html`<aim-chat-picker mode="share" .store=${store} .share=${String(props.id ?? '')}></aim-chat-picker>`,
);

registerSheet('new-chat', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    // `tab` opens it on one of its tabs: Contacts, from the account menu.
    const tab = ['all', 'chats', 'contacts', 'rooms'].includes(String(props.tab)) ? (String(props.tab) as PickerTab) : 'all';
    // `gateway`: opened for that gateway, which the address field names (nothing passes it today).
    return html`<aim-chat-picker mode="new-chat" .store=${store} .acc=${acc} .tab=${tab} .gateway=${String(props.gateway ?? '')}></aim-chat-picker>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-chat-picker': AimChatPicker;
    }
}
