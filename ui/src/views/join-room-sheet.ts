import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { expectTypedJoin } from '../state/create-room.js';
import {
    RoomDiscovery,
    domainRoomService,
    ownRoomService,
    probeRoom,
    rememberService,
    rememberedServices,
    type DiscoveryState,
    type ListedRoom,
} from '../state/room-discovery.js';
import { roomFollow } from '../state/room-follow.js';
import { errorText } from '../state/observable.js';
import { classify } from '../state/deep-link.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { bareJid, plausibleJid } from './jid.js';
import { chatAcc } from '../protocol/model.js';
import './sheet.js';

/** What the one field holds: nothing, a name (no @), an address, an `xmpp:` link, or words only to filter by. */
export type Typed =
    | { kind: 'empty' }
    | { kind: 'name'; text: string }
    | { kind: 'address'; jid: string; local: string; domain: string }
    | { kind: 'link'; jid: string; password: string; uri: string }
    | { kind: 'words'; text: string };

/** Characters a name the field turns into an address may not carry (RFC 7622 §3.3.1), and white space. */
const NOT_LOCAL = /[\s"&'/:<>@\\]/;

/** Read the field: what it names, before any lookup. */
export function readTyped(text: string): Typed {
    const q = text.trim();
    if (!q) return { kind: 'empty' };
    if (/^xmpp:/i.test(q)) {
        const link = classify(q);
        if ((link.kind === 'join' || link.kind === 'chat') && plausibleJid(link.jid)) {
            return { kind: 'link', jid: link.jid.toLowerCase(), password: link.kind === 'join' ? (link.password ?? '') : '', uri: q };
        }
        return { kind: 'words', text: q };
    }
    if (q.includes('@')) {
        const jid = bareJid(q);
        if (!plausibleJid(jid)) return { kind: 'words', text: q };
        const at = jid.indexOf('@');
        return { kind: 'address', jid, local: jid.slice(0, at), domain: jid.slice(at + 1) };
    }
    if (q.length <= 64 && !NOT_LOCAL.test(q)) return { kind: 'name', text: q };
    return { kind: 'words', text: q };
}

/** A service's chip label: its server's domain where the service is one label under it (conference.example.org), else the service. */
export function serviceLabel(service: string): string {
    const dot = service.indexOf('.');
    const rest = dot < 0 ? '' : service.slice(dot + 1);
    return rest.includes('.') ? rest : service;
}

/** How long the sheet waits on a join's first answer before it leaves the outcome to the room's row. */
export const JOIN_WAIT_MS = 4000;

/** One row under the field: a listed room, or the offer to create one by the typed name. */
type Option = { kind: 'room'; room: ListedRoom } | { kind: 'create'; name: string };

/**
 * "Join room", the way Conversations' "Join public channel" is: one field,
 * the rooms of the account's own room service listed under it at once and
 * filtered as one types. The service is found by disco -- the domain walk's
 * conference service (create-room.ts does the same), else the domain's
 * disco#items -- never guessed.
 *
 * - A name (`tacky`) is that room on the service listed: the address is the
 *   quiet line under the field, and Join joins it. A name no listed room
 *   has offers "Create room" too, which hands it to New public channel.
 * - A full address or an `xmpp:` link (`?join`, with a XEP-0488 token as
 *   its `password`) joins as typed. An address at a server's own domain
 *   (`tacky@example.org`) is looked up there: that server's room service
 *   is asked, and the room on it is what Join joins.
 * - "Rooms on another server" takes a domain and lists its room service's
 *   rooms; the services used are kept (per account, this browser) as chips.
 *
 * The nickname (the account's default) and a password sit under "More".
 * Joining is a bookmark with autojoin set -- the row menu's Join tick --
 * and the room's row in the list carries the outcome. The sheet stays a
 * moment for the first answer only: a room that wants a password reopens
 * the password field here, focused; anything else closes the sheet.
 *
 * Where the room's service speaks MUC/Sub (urn:xmpp:mucsub:0, ejabberd),
 * "Follow" stands beside Join: the room's messages come without a join
 * (state/room-follow.ts), its chat opens once the room has taken the
 * subscription, and writing there takes a join. Elsewhere there is no
 * Follow at all.
 */
@customElement('aim-join-room-sheet')
export class AimJoinRoomSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }

            form.field {
                margin-bottom: 6px;
            }

            /* What the field turned out to name, one quiet line under it. */
            .kind-hint {
                display: block;
                min-height: 1.4em;
                margin: 0 0 8px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .chips {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                margin-bottom: 8px;
            }

            .chips button {
                padding: 4px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: 999px;
                background: none;
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
                max-width: 100%;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .chips button[aria-pressed='true'] {
                border-color: var(--accent);
                color: var(--accent);
            }

            .found {
                min-height: 120px;
                max-height: 260px;
                overflow-y: auto;
                overscroll-behavior: contain;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                padding: 2px;
            }

            .rows button.pick.on {
                background: var(--menu-hover);
            }

            .hint {
                margin: 0;
                padding: 30px 12px;
                text-align: center;
                white-space: pre-line;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .count {
                display: flex;
                align-items: center;
                gap: 3px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                flex: 0 0 auto;
            }

            .create .l1 {
                color: var(--accent);
            }

            .quiet-link {
                margin: 8px 0 0;
                padding: 4px 0;
                border: 0;
                background: none;
                color: var(--accent);
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
                text-align: left;
            }

            .other {
                margin: 8px 0 0;
            }

            .other .error {
                margin: 4px 0 0;
            }

            .more-box {
                margin-top: 8px;
            }

            .more-box .field:last-child {
                margin-bottom: 0;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private query = '';
    @state() private nick = '';
    @state() private password = '';
    @state() private more = false;
    /** The service whose rooms are listed; '' while the own one is looked for, or when there is none. */
    @state() private service = '';
    /** The account's own room service, once disco said; null while asking. */
    @state() private own: string | null = null;
    @state() private remembered: string[] = [];
    @state() private found!: DiscoveryState;
    /** The row the keys move over and Enter takes; -1 for the typed text itself. */
    @state() private highlight = -1;
    /** "Rooms on another server": the domain box out, what was typed, what came of it. */
    @state() private other = false;
    @state() private otherDomain = '';
    @state() private otherState: '' | 'finding' | 'none' = '';
    /** A server's room service by domain, as disco said ('' none), for an address typed at a server's domain. */
    @state() private lookups: Record<string, string | null> = {};
    /** What `disco info` said of the typed address: a room or not, or nothing yet. */
    @state() private probed: { jid: string; room: boolean } | null = null;
    /** The room a join was sent for, while the sheet waits on its first answer. */
    @state() private joining = '';
    @state() private passwordError = '';

    #discovery: RoomDiscovery | undefined;
    #offFollow: (() => void) | undefined;
    #offJoin: (() => void) | undefined;
    #probeTimer: ReturnType<typeof setTimeout> | undefined;
    #joinTimer: ReturnType<typeof setTimeout> | undefined;
    /** Typed into the nick box, so the default arriving late must not overwrite it. */
    #nickTouched = false;
    #followAsked = '';
    #asked = new Map<string, Promise<string>>();

    override connectedCallback() {
        super.connectedCallback();
        this.#discovery = new RoomDiscovery(this.store.backend, this.acc);
        this.found = this.#discovery.state;
        this.#discovery.subscribe((s) => {
            // The nick is a round trip, so it lands after the sheet is up --
            // filled in only if nobody has typed one of their own by then.
            if (s.defaultNick && !this.#nickTouched && !this.nick) this.nick = s.defaultNick;
            const arrived = s.loaded && !this.found.loaded;
            this.found = s;
            // Rooms arriving under typed words: Enter takes the first match.
            if (arrived) this.highlight = this.#defaultHighlight();
        });
        this.#discovery.requestDefaultNick();
        this.remembered = rememberedServices(this.acc);
        // The own server's rooms, at once: its room service as disco names it.
        void ownRoomService(this.store.backend, this.acc).then((s) => {
            if (!this.isConnected) return;
            this.own = s;
            if (s && !this.service) this.#list(s);
        });
        // Whether a service speaks MUC/Sub comes in its own time: Follow shows then.
        this.#offFollow = roomFollow(this.store).subscribe(() => this.requestUpdate());
        this.#offJoin = this.store.backend.on('bookmarks', 'RoomState', (args) => this.#joinAnswered(args));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this.#probeTimer);
        clearTimeout(this.#joinTimer);
        this.#offFollow?.();
        this.#offFollow = undefined;
        this.#offJoin?.();
        this.#offJoin = undefined;
    }

    /** The services offered as chips: the own one, then the others used, latest first. */
    get #services(): string[] {
        return [...new Set([this.own ?? '', ...this.remembered].filter(Boolean))];
    }

    /** A domain known to be a room service: the own, a chip's, the one listed, or one disco named. */
    #isService(domain: string): boolean {
        return domain === this.service || this.#services.includes(domain) || Object.values(this.lookups).includes(domain);
    }

    #list(service: string) {
        this.service = service;
        this.highlight = this.#defaultHighlight();
        this.#discovery?.discover(service);
    }

    /**
     * Where Join goes for the typed text, or what it waits on: null when the
     * text names no room (yet), with why in `pending` when a lookup is out.
     */
    #typedTarget(typed: Typed): { jid: string; pending: string; password: string } | null {
        switch (typed.kind) {
            case 'name':
                return this.service ? { jid: `${typed.text.toLowerCase()}@${this.service}`, pending: '', password: '' } : null;
            case 'link':
                return { jid: typed.jid, pending: '', password: typed.password };
            case 'address': {
                if (this.#isService(typed.domain)) return { jid: typed.jid, pending: '', password: '' };
                const looked = this.lookups[typed.domain];
                if (looked === undefined || looked === null) return { jid: '', pending: typed.domain, password: '' };
                // No room service there: the address as typed, for tacky to try.
                return { jid: looked ? `${typed.local}@${looked}` : typed.jid, pending: '', password: '' };
            }
            default:
                return null;
        }
    }

    /** The rows under the field: the listed rooms the text matches, then "Create room" for a name none has. */
    #options(typed: Typed): Option[] {
        const rooms = this.found?.rooms ?? [];
        let shown: ListedRoom[];
        if (typed.kind === 'empty') shown = rooms;
        else if (typed.kind === 'address' || typed.kind === 'link') {
            const target = this.#typedTarget(typed)?.jid || typed.jid;
            shown = rooms.filter((r) => r.jid.toLowerCase() === target);
        } else {
            const q = typed.text.toLowerCase();
            shown = rooms.filter((r) => r.name.toLowerCase().includes(q) || r.jid.toLowerCase().includes(q));
        }
        const out: Option[] = shown.map((room) => ({ kind: 'room', room }));
        if ((typed.kind === 'name' || typed.kind === 'words') && this.own && this.service === this.own && this.found?.loaded) {
            const q = typed.text.toLowerCase();
            const had = rooms.some((r) => r.name.toLowerCase() === q || r.jid.toLowerCase().split('@')[0] === q);
            if (!had) out.push({ kind: 'create', name: typed.text });
        }
        return out;
    }

    /** The first matching room for a text that filters, none for empty text: Enter takes it. */
    #defaultHighlight(): number {
        const typed = readTyped(this.query);
        if (typed.kind === 'empty') return -1;
        return this.#options(typed)[0]?.kind === 'room' ? 0 : -1;
    }

    /** What Join (and Enter) does now: a highlighted row's room or offer, else the typed text's room. */
    #action(): { join: string; password: string; pending?: string; link?: string } | { create: string } | null {
        const typed = readTyped(this.query);
        const opt = this.highlight >= 0 ? this.#options(typed)[this.highlight] : undefined;
        if (opt?.kind === 'room') return { join: opt.room.jid.toLowerCase(), password: '' };
        if (opt?.kind === 'create') return { create: opt.name };
        const target = this.#typedTarget(typed);
        if (target?.pending && typed.kind === 'address') return { join: typed.jid, password: '', pending: target.pending };
        // A link with a token (XEP-0488) joins by the link itself, its token never kept as the bookmark's password.
        if (target?.jid && typed.kind === 'link' && typed.password) return { join: target.jid, password: '', link: typed.uri };
        return target?.jid ? { join: target.jid, password: target.password } : null;
    }

    /** `probe`: the text came whole (a paste, a pick), so the address it names may be asked about; a keystroke's may not. */
    #setQuery(text: string, probe = true) {
        this.query = text;
        this.passwordError = '';
        this.highlight = this.#defaultHighlight();
        this.#lookup(readTyped(text), probe);
    }

    /**
     * A moment after the last keystroke: an address at a domain not known
     * to be a room service is looked up there (its own room service), and an
     * address that came whole (`probe`: pasted or picked; a typed one on
     * leaving the field, `#probe`) is asked whether it is a room (its
     * disco#info), for the hint -- never each prefix of a name typed by
     * hand, which would ask a foreign service about rooms nobody chose.
     */
    #lookup(typed: Typed, probe = true) {
        clearTimeout(this.#probeTimer);
        if (typed.kind !== 'address' && typed.kind !== 'link') {
            this.probed = null;
            return;
        }
        const domain = typed.kind === 'address' ? typed.domain : '';
        this.#probeTimer = setTimeout(() => {
            if (domain && !this.#isService(domain)) void this.#resolve(domain);
            if (probe) this.#probe(typed);
        }, 300);
    }

    /** Ask whether the address is a room, once per address, for the hint. */
    #probe(typed: Typed) {
        if ((typed.kind !== 'address' && typed.kind !== 'link') || this.probed?.jid === typed.jid) return;
        void probeRoom(this.store.backend, this.acc, typed.jid).then((room) => {
            const now = readTyped(this.query);
            if ((now.kind === 'address' || now.kind === 'link') && now.jid === typed.jid) this.probed = { jid: typed.jid, room };
        });
    }

    /** A domain's room service, asked once per sheet: '' when it has none. */
    #resolve(domain: string): Promise<string> {
        let ask = this.#asked.get(domain);
        if (!ask) {
            this.lookups = { ...this.lookups, [domain]: null };
            ask = domainRoomService(this.store.backend, this.acc, domain).then((s) => {
                this.lookups = { ...this.lookups, [domain]: s };
                this.highlight = this.#defaultHighlight();
                return s;
            });
            this.#asked.set(domain, ask);
        }
        return ask;
    }

    protected override updated(changed: PropertyValues) {
        super.updated(changed);
        // Whether the room's service speaks MUC/Sub, for Follow (the answer redraws the sheet).
        const a = this.#action();
        const jid = a && 'join' in a && !a.pending ? a.join : '';
        if (jid && jid !== this.#followAsked) {
            this.#followAsked = jid;
            void roomFollow(this.store).supports(this.acc, jid);
        }
    }

    override render() {
        const typed = readTyped(this.query);
        const options = this.#options(typed);
        const action = this.#action();
        const target = this.#typedTarget(typed);
        const joinJid = action && 'join' in action && !action.pending ? action.join : '';
        const followable = !!joinJid && roomFollow(this.store).supported(this.acc, joinJid) === true;
        const chips = this.#services;
        const listHint = options.length ? '' : this.#listHint(typed);
        return html`<aim-sheet data-sheet="join-room" heading=${t('Join room')}>
            <form id="join-room" class="field" @submit=${this.#submit}>
                <label class="top" for="join-room-jid">${t('Room name or address')}</label>
                <input
                    id="join-room-jid"
                    type="text"
                    autofocus
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    enterkeyhint="go"
                    role="combobox"
                    aria-controls="join-room-list"
                    aria-expanded="true"
                    aria-activedescendant=${this.highlight >= 0 ? `join-room-opt-${this.highlight}` : nothing}
                    .value=${this.query}
                    @input=${(e: Event) => {
                        const text = (e.target as HTMLInputElement).value;
                        // More than one character at once is a paste, not a keystroke.
                        this.#setQuery(text, text.length - this.query.length > 1);
                    }}
                    @blur=${() => this.#probe(readTyped(this.query))}
                    @keydown=${(e: KeyboardEvent) => this.#keys(e, options.length)}
                />
            </form>
            <span class="kind-hint">${this.#fieldHint(typed, target)}</span>
            ${chips.length > 1
                ? html`<div class="chips" role="group" aria-label=${t('Server')}>
                      ${chips.map(
                          (s) => html`<button class="chip-service" title=${s} aria-pressed=${s === this.service ? 'true' : 'false'} @click=${() => this.#list(s)}>
                              ${serviceLabel(s)}
                          </button>`,
                      )}
                  </div>`
                : nothing}
            ${options.length
                ? html`<div class="found">
                      <ul class="rows" id="join-room-list" role="listbox">
                          ${options.map((o, i) => this.#option(o, i))}
                      </ul>
                  </div>`
                : listHint
                  ? html`<div class="found"><p class="hint">${listHint}</p></div>`
                  : nothing}
            ${this.other ? this.#otherForm() : html`<button class="quiet-link other-server" @click=${this.#openOther}>${t('Rooms on another server…')}</button>`}
            <div class="more-box">
                <button class="quiet-link more" aria-expanded=${this.more ? 'true' : 'false'} aria-controls="join-room-more" @click=${() => (this.more = !this.more)}>
                    ${t('More')}
                </button>
                ${this.more
                    ? html`<div id="join-room-more">
                          <label class="field">
                              <span>${t('Nickname')}</span>
                              <input
                                  id="join-room-nick"
                                  type="text"
                                  autocomplete="off"
                                  .value=${this.nick}
                                  @input=${(e: Event) => {
                                      this.#nickTouched = true;
                                      this.nick = (e.target as HTMLInputElement).value;
                                  }}
                              />
                          </label>
                          <label class="field">
                              <span>${t('Password')}</span>
                              <input
                                  id="join-room-password"
                                  type="password"
                                  autocomplete="off"
                                  placeholder=${t('only if the room asks')}
                                  .value=${this.password}
                                  @input=${(e: Event) => {
                                      this.password = (e.target as HTMLInputElement).value;
                                      this.passwordError = '';
                                  }}
                                  @keydown=${(e: KeyboardEvent) => {
                                      if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void this.#go();
                                      }
                                  }}
                              />
                          </label>
                          ${this.passwordError ? html`<p class="error password-error">${this.passwordError}</p>` : nothing}
                      </div>`
                    : nothing}
            </div>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            ${followable
                ? html`<button slot="actions" class="btn btn--quiet follow" title=${t('Get its messages without joining')} ?disabled=${!!this.joining} @click=${this.#follow}>
                      ${t('Follow')}
                  </button>`
                : nothing}
            <button slot="actions" class="btn join" form="join-room" type="submit" ?disabled=${!action || !!this.joining}>
                ${this.joining ? t('Joining…') : action && 'create' in action ? t('Create') : t('Join')}
            </button>
        </aim-sheet>`;
    }

    /** The line under the field: the address a name or a server's address comes to, a lookup out, or that it is a room. */
    #fieldHint(typed: Typed, target: { jid: string; pending: string } | null): string {
        if (this.highlight >= 0 || !target) return '';
        if (target.pending) return t('Looking up {domain}…', { domain: target.pending });
        const asTyped = (typed.kind === 'address' || typed.kind === 'link') && target.jid === typed.jid;
        if (!asTyped) return t('Joins {room}', { room: target.jid });
        return this.probed?.jid === target.jid && this.probed.room ? t('Room') : '';
    }

    /** Standing in for the list: looking for the service, asking it, a service with none, one that would not say, or no match. */
    #listHint(typed: Typed): string {
        const f = this.found;
        if (!this.service) return this.own === null ? t('Looking for rooms…') : t('Your server lists no room service.');
        if (f.loading) return t('Asking {service} …', { service: this.service });
        if (f.error) return `${t("Couldn't list rooms.")}\n${f.error}`;
        if (f.loaded && !f.rooms.length) return t('That service lists no rooms.');
        // An address names its own room, listed here or not: no "none" for it.
        if (typed.kind === 'name' || typed.kind === 'words') return t('No room by that name.');
        return '';
    }

    #option(o: Option, i: number) {
        const on = i === this.highlight;
        if (o.kind === 'create') {
            return html`<li>
                <button class="pick create ${on ? 'on' : ''}" id="join-room-opt-${i}" role="option" aria-selected=${on ? 'true' : 'false'} @click=${() => this.#create(o.name)}>
                    ${icon('add', 18)}
                    <span class="two"><span class="l1">${t('Create room “{name}”', { name: o.name })}</span></span>
                </button>
            </li>`;
        }
        const r = o.room;
        // Picking a room fills the field rather than joining: the nick and password under More still apply, and Follow.
        return html`<li>
            <button
                class="pick listed ${on ? 'on' : ''}"
                id="join-room-opt-${i}"
                role="option"
                aria-selected=${on ? 'true' : 'false'}
                @click=${() => {
                    this.#setQuery(r.jid);
                    this.renderRoot.querySelector<HTMLInputElement>('#join-room-jid')?.focus();
                }}
            >
                <span class="two">
                    <span class="l1">${r.name || r.jid}</span>
                    ${r.name ? html`<span class="l2">${r.jid}</span>` : nothing}
                </span>
                ${r.occupants > 0 ? html`<span class="count">${r.occupants}${icon('group', 14)}</span>` : nothing}
            </button>
        </li>`;
    }

    #otherForm() {
        return html`<form class="other" @submit=${this.#findOther}>
            <label class="top" for="join-room-server">${t('Server')}</label>
            <span class="row-inline">
                <input
                    id="join-room-server"
                    type="text"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder="example.org"
                    .value=${this.otherDomain}
                    @input=${(e: Event) => {
                        this.otherDomain = (e.target as HTMLInputElement).value;
                        this.otherState = '';
                    }}
                />
                <button class="btn btn--quiet find-server" type="submit" ?disabled=${this.otherState === 'finding' || !this.#domain()}>
                    ${this.otherState === 'finding' ? '…' : t('Find')}
                </button>
            </span>
            ${this.otherState === 'none' ? html`<p class="error">${t('No rooms on {domain}.', { domain: this.#domain() })}</p>` : nothing}
        </form>`;
    }

    /** The domain typed into the server box: what follows an @ when an address was pasted. */
    #domain(): string {
        const d = this.otherDomain.trim().toLowerCase().replace(/^xmpp:/, '');
        return d.slice(d.lastIndexOf('@') + 1).split(/[/?]/)[0]!;
    }

    #openOther = async () => {
        this.other = true;
        await this.updateComplete;
        this.renderRoot.querySelector<HTMLInputElement>('#join-room-server')?.focus();
    };

    #findOther = (e: Event) => {
        e.preventDefault();
        const domain = this.#domain();
        if (!domain || this.otherState === 'finding') return;
        this.otherState = 'finding';
        void domainRoomService(this.store.backend, this.acc, domain).then((s) => {
            if (!s) {
                this.otherState = 'none';
                return;
            }
            this.otherState = '';
            this.other = false;
            this.otherDomain = '';
            if (s !== this.own) {
                rememberService(this.acc, s);
                this.remembered = rememberedServices(this.acc);
            }
            this.#list(s);
        });
    };

    /** Arrows move over the rows (and up past the first to the typed text); Enter is the form's. */
    #keys(e: KeyboardEvent, n: number) {
        if (e.key === 'ArrowDown' && n) {
            e.preventDefault();
            this.highlight = Math.min(this.highlight + 1, n - 1);
        } else if (e.key === 'ArrowUp' && n) {
            e.preventDefault();
            this.highlight = Math.max(this.highlight - 1, -1);
        } else return;
        void this.updateComplete.then(() => this.renderRoot.querySelector(`#join-room-opt-${this.highlight}`)?.scrollIntoView?.({ block: 'nearest' }));
    }

    #submit = (e: Event) => {
        e.preventDefault();
        void this.#go();
    };

    async #go() {
        const a = this.#action();
        if (!a || this.joining) return;
        if ('create' in a) return this.#create(a.create);
        let jid = a.join;
        if (a.pending) {
            // Join pressed before the server's room service was found: found first.
            const query = this.query;
            const service = await this.#resolve(a.pending);
            if (this.query !== query || this.joining) return;
            if (service) jid = `${jid.split('@')[0]}@${service}`;
        }
        this.#join(jid, this.password || a.password, this.password ? '' : (a.link ?? ''));
    }

    #create(name: string) {
        const { store, acc } = this;
        this.#close();
        store.ui.open('create-room', { acc, kind: 'channel', name });
    }

    /**
     * Join the room: its bookmark with autojoin (chatActions.joinRoom), or,
     * for an invite link with a token (`link`, XEP-0488), libtacky's `muc
     * join_by_link` once and then the bookmark without the token -- a
     * one-shot token kept as the synced bookmark's password would fail every
     * later sign-in's join once it expired.
     */
    #join(jid: string, password: string, link = '') {
        const nick = this.nick.trim();
        // A fresh address makes the room: the C35 watcher unlocks it then.
        expectTypedJoin(this.acc, jid);
        const service = jid.slice(jid.indexOf('@') + 1);
        // Only a service known to be one (listed, a chip's, one a lookup found, or the room's own answer)
        // becomes a chip: a user domain joined at as typed is no room service.
        const confirmed = this.#isService(service) || (this.probed?.jid === jid && this.probed.room);
        if (this.own !== null && service !== this.own && confirmed) {
            rememberService(this.acc, service);
        }
        const row = this.store.state.chats.find((c) => c.jid === `${jid}?join` && chatAcc(c, this.acc) === this.acc);
        if (link) this.#joinByLink(jid, link, nick);
        else chatActions(this.store).joinRoom(this.acc, jid, nick, password);
        if (row?.room_state === 'joined') {
            this.#close();
            return;
        }
        // The first answer decides: in, or anything but a password, and the room's row tells the rest.
        this.joining = jid;
        this.passwordError = '';
        clearTimeout(this.#joinTimer);
        this.#joinTimer = setTimeout(() => this.#close(), JOIN_WAIT_MS);
    }

    #joinByLink(jid: string, uri: string, nick: string) {
        const { store, acc } = this;
        store.api.wire.muc.join_by_link({ acc, uri, ...(nick ? { nick } : {}) }).then(
            (room) => chatActions(store).joinRoom(acc, String(room || jid).toLowerCase(), nick),
            (err: unknown) => {
                if (this.joining === jid) {
                    this.joining = '';
                    clearTimeout(this.#joinTimer);
                }
                store.ui.toast(t('Could not join {room}: {why}', { room: jid, why: errorText(err) }), 5000);
            },
        );
    }

    #joinAnswered(args: Record<string, unknown>) {
        const jid = String(args.jid ?? '').toLowerCase();
        if (!this.joining || String(args.acc ?? '') !== this.acc || jid !== this.joining) return;
        const s = String(args.state ?? '');
        if (s === 'joining') return;
        clearTimeout(this.#joinTimer);
        if (s === 'error' && String(args.error ?? '') === 'not-authorized') {
            this.joining = '';
            this.more = true;
            this.passwordError = t('This room needs a password, or the one saved is wrong.');
            if (this.highlight >= 0) this.query = jid;
            this.highlight = -1;
            void this.updateComplete.then(() => {
                const p = this.renderRoot.querySelector<HTMLInputElement>('#join-room-password');
                p?.focus();
                p?.select();
            });
            return;
        }
        this.#close();
    }

    /** Follow without joining: the chat opens once the room took it, or the refusal is told. */
    #follow = () => {
        const a = this.#action();
        if (!a || !('join' in a) || a.pending) return;
        const jid = a.join;
        const nick = this.nick.trim() || this.found.defaultNick || this.acc.split('@')[0]!;
        const { store, acc } = this;
        const typed = readTyped(this.query);
        // A link's token is the subscription's password here, as a join by the link presents it.
        const password = this.password || a.password || (a.link && typed.kind === 'link' ? typed.password : '');
        roomFollow(store)
            .follow(acc, jid, nick, password)
            .then(
                () => void store.openChat(`${jid}?join`, acc),
                (err: unknown) => store.ui.toast(t("Couldn't follow {room}: {reason}", { room: jid, reason: errorText(err) }), 5000),
            );
        this.#close();
    };

    #close = () => {
        clearTimeout(this.#joinTimer);
        this.joining = '';
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerDialog('join-room', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-join-room-sheet .store=${store} .acc=${acc}></aim-join-room-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-join-room-sheet': AimJoinRoomSheet;
    }
}
