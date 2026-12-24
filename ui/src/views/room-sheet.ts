import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { errorCondition, rawReason, reason } from '../state/reason.js';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { accountsState } from '../state/accounts.js';
import { openRoom } from '../state/bookmarks.js';
import { chatActions, joinErrorText } from '../state/chat-actions.js';
import { RoomCreator, expectTypedJoin, localFromName, validLocal, type CreateState } from '../state/create-room.js';
import { RoomMadeOtherwise, mux } from '../state/mux.js';
import { RoomDiscovery, domainRoomService, ownRoomServices, probeRoom, rememberService, rememberedServices, type DiscoveryState, type ListedRoom } from '../state/room-discovery.js';
import { roomFollow } from '../state/room-follow.js';
import { errorText } from '../state/observable.js';
import { classify } from '../state/deep-link.js';
import { JOIN_MODELS, TEMPLATES, addressRefusal, encryptedRefusal, lobbyEncryptable, slugOf, type MuxJoinModel, type MuxPreview, type MuxTemplate } from '../protocol/mux.js';
import { chatAcc } from '../protocol/model.js';
import { shownJid } from '../protocol/jid.js';
import { registerDialog } from './sheets/registry.js';
import { switchStyles } from './primitives.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { infoHead, infoHeadStyles } from './info-head.js';
import { icon } from './icon.js';
import { bareJid, plausibleJid } from './jid.js';
import { addressField, addressStyles, joinModelLabel, refusalText, slugMax, slugProblem, templateLabel } from './mux.js';
import './sheet.js';
import './account-select.js';
import './avatar.js';
import { matchesQuery } from '../state/order.js';
import { rosterName } from '../state/member-name.js';
import { isNickCharsRefusal, nickCharsRefusal, nickCharsWarning } from '../state/nick-chars.js';

/** What the one field holds: nothing, a name (no @), an address, an `xmpp:` link, or words only to filter by. */
export type Typed =
    | { kind: 'empty' }
    | { kind: 'name'; text: string }
    | { kind: 'address'; jid: string; local: string; domain: string }
    | { kind: 'link'; jid: string; password: string; uri: string }
    | { kind: 'words'; text: string };

/** Characters a name the field turns into an address may not carry (RFC 7622 §3.3.1), and white space. */
const NOT_LOCAL = /[\s"&'/:<>@\\]/;

/** Read the field: what it names, before any lookup. A web page's invite link is read as the `xmpp:` link it carries. */
export function readTyped(text: string): Typed {
    const q = text.trim().replace(/^https?:\/\/[^#\s]*#(?=xmpp:)/i, '');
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

/** The rooms a server's own people are pointed to first, by the account's domain: a new user's first room a tap away. */
export const SUGGESTED: Record<string, string[]> = { 'another.im': ['discuss@conference.another.im'] };

/** The room the app's developers are in (Settings, About). */
export const DEVELOPERS_ROOM = SUGGESTED['another.im']![0]!;

/** How long the sheet waits on a join's first answer before it leaves the outcome to the room's chat. */
export const JOIN_WAIT_MS = 4000;

export type RoomMode = 'join' | 'create';

/** One row under the field: a listed (or suggested) room, or the offer to create one by the typed name. */
type Option = { kind: 'room'; room: ListedRoom; suggested?: boolean } | { kind: 'create'; name: string };

/** Who may join a classic room: invited (a private group, encrypted) or anyone (a public channel). */
const MUC_MODELS: MuxJoinModel[] = ['invite', 'open'];

/**
 * Join room and New room, one dialog with a Join | Create switch at its top
 * (`join-room` and `create-room` open it in either mode). Both work on one
 * room service: the account server's MUX services first (`mux services`),
 * then its classic XEP-0045 service (found by disco, never guessed), then,
 * for Join, the other servers used before. The first is the default, so a
 * server with MUX makes MUX rooms; the others are chips under Advanced.
 *
 * Join, as Conversations' "Join public channel": one field, the service's
 * public rooms listed under it at once (`mux rooms` or `muc
 * discover_rooms`) and filtered as one types, the rooms `SUGGESTED` for the
 * account's server on top. A name is that room on the service; a full
 * address or an `xmpp:` link (a XEP-0488 token as its `password`) joins as
 * typed, an address at a server's own domain through that server's room
 * service. A MUX invite link shows its room's card. A room on a MUX service
 * is joined by `mux join` (a knock room files the request); any other by its
 * bookmark with autojoin, or a link with a token by `muc join_by_link`, and
 * Follow (MUC/Sub, state/room-follow.ts) stands beside Join where the
 * service speaks it. A room that answers `not-authorized` brings the
 * password field out, focused, for Join to try again with.
 *
 * Create: a name, and for a classic private group its members (the
 * contacts picker). Advanced holds the service, the address (MUX slug rules,
 * or a classic local part; a private room's is random), a description, who
 * can join (MUX's join models; classic: invited = a private group with
 * OMEMO, anyone = a public channel), a MUX room's channels and listing.
 */
@customElement('aim-room-sheet')
export class AimRoomSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        addressStyles,
        infoHeadStyles,
        switchStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }

            .segmented {
                margin-bottom: 12px;
            }

            form.field {
                margin-bottom: 6px;
            }

            label.encryption {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                margin: 10px 0 6px;
                cursor: pointer;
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

            .chips .chip {
                padding: 2px 8px;
                border-radius: 999px;
                background: var(--menu-hover);
                font-size: var(--font-size-small);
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

            .create .l1,
            .suggested .count {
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

            .advanced-box {
                margin-top: 8px;
            }

            .nick-warn {
                margin: 4px 0 8px;
                color: var(--warning);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            .advanced-box .field:last-child {
                margin-bottom: 0;
            }

            .members {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                margin: 0 0 8px;
                padding: 0;
                list-style: none;
            }

            .member {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                max-width: 100%;
                padding: 2px 4px 2px 2px;
                border-radius: 999px;
                background: var(--menu-hover);
                font-size: var(--font-size-small);
            }

            .member .who {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .member button {
                display: grid;
                place-items: center;
                width: 22px;
                height: 22px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .add-members {
                justify-self: start;
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }

            .note,
            .sent {
                display: flex;
                gap: 8px;
                align-items: flex-start;
                margin: 4px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) mode: RoomMode = 'join';
    /** What to start from: a link handed in (Join), a name (Create). */
    @property({ type: String }) prefill = '';
    /** Join: called with the room joined and its chat's address in place of opening the chat (a file waits for it). */
    @property({ attribute: false }) onJoined: ((acc: string, jid: string) => void) | null = null;

    @state() private account = '';
    @state() private advanced = false;
    /** The service chosen by hand; '' for the default (the first of `#services`). */
    @state() private picked = '';
    /** The account's own classic room service, once disco said ('' none); null while asking. */
    @state() private own: string | null = null;
    /** Every room service of the account's server, `own` first and gateways after (ownRoomServices). */
    @state() private owned: string[] = [];
    @state() private remembered: string[] = [];
    @state() private found!: DiscoveryState;
    @state() private error = '';
    // Join
    @state() private query = '';
    @state() private nick = '';
    @state() private password = '';
    /** The room answered `not-authorized`: the password field stands out of Advanced. */
    @state() private asked = false;
    @state() private passwordError = false;
    /** The row the keys move over and Enter takes; -1 for the typed text itself. */
    @state() private highlight = -1;
    @state() private otherDomain = '';
    @state() private otherState: '' | 'finding' | 'none' = '';
    /** A server's room service by domain, as disco said ('' none), for an address typed at a server's domain. */
    @state() private lookups: Record<string, string | null> = {};
    /** What `disco info` said of the typed address: a room or not, or nothing yet. */
    @state() private probed: { jid: string; room: boolean } | null = null;
    /** The card a MUX invite link opens. */
    @state() private card: { room: string; token: string; preview: MuxPreview } | null = null;
    /** The room a join was sent for, while the sheet waits on its first answer. */
    @state() private joining = '';
    /** A knock room took the request. */
    @state() private sent = false;
    // Create
    @state() private name = '';
    @state() private local = '';
    /** The service's refusal of the address (taken, not one), under its field. */
    @state() private taken = '';
    @state() private description = '';
    @state() private model: MuxJoinModel = 'invite';
    @state() private template: MuxTemplate = 'private-group';
    @state() private listed = false;
    /** The room's own chat end-to-end encrypted, where that is asked (`#encryptable`): on unless turned off. */
    @state() private encrypted = true;
    /** A room made with another encryption than asked for: what it is, and its address to open. */
    @state() private otherwise: { room: string; text: string } | null = null;
    @state() private members: string[] = [];
    @state() private created: CreateState | null = null;
    @state() private busy = false;

    #discovery: RoomDiscovery | undefined;
    #discoveryOff: (() => void) | undefined;
    #offs: Array<() => void> = [];
    #probeTimer: ReturnType<typeof setTimeout> | undefined;
    #joinTimer: ReturnType<typeof setTimeout> | undefined;
    #nickTouched = false;
    #localTouched = false;
    #derivedOn = '';
    #followAsked = '';
    #asked = new Map<string, Promise<string>>();
    #creator: RoomCreator | undefined;
    #gen = 0;

    override connectedCallback() {
        super.connectedCallback();
        this.account ||= this.acc || this.store.state.activeAccount;
        if (this.prefill && this.mode === 'join') this.#setQuery(this.prefill);
        else if (this.prefill) this.#setName(this.prefill);
        // Whether a service speaks MUC/Sub, MUX's services: each comes in its own time.
        this.#offs.push(
            roomFollow(this.store).subscribe(() => this.requestUpdate()),
            mux(this.store).subscribe(() => this.requestUpdate()),
            this.store.backend.on('bookmarks', 'RoomState', (args) => this.#joinAnswered(args)),
        );
        this.#start();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this.#probeTimer);
        clearTimeout(this.#joinTimer);
        for (const off of this.#offs) off();
        this.#offs = [];
        this.#discoveryOff?.();
        this.#discoveryOff = undefined;
        // Closed while the room was being made (Esc, Back, the sheet's x): it stops.
        this.#creator?.cancel();
    }

    /** The account's services and nick, asked again when the account changes. */
    #start() {
        const gen = ++this.#gen;
        const acc = this.account;
        // The previous account's discovery: its late answers are not this one's.
        this.#discoveryOff?.();
        this.#discovery = new RoomDiscovery(this.store.backend, acc);
        this.found = this.#discovery.state;
        this.#discoveryOff = this.#discovery.subscribe((s) => {
            // The nick is a round trip: filled in only if nobody has typed one of their own by then.
            if (s.defaultNick && !this.#nickTouched && !this.nick) this.nick = s.defaultNick;
            const arrived = s.loaded && !this.found.loaded;
            this.found = s;
            if (arrived) this.highlight = this.#defaultHighlight();
        });
        // The nick is Join's: Create asks nothing of it.
        if (this.mode === 'join') this.#discovery.requestDefaultNick();
        this.remembered = rememberedServices(acc);
        this.own = null;
        this.owned = [];
        void ownRoomServices(this.store.backend, acc).then((list) => {
            if (gen !== this.#gen || !this.isConnected) return;
            this.owned = list;
            this.own = list[0] ?? '';
        });
    }

    #mux(): Array<{ jid: string; may_create?: boolean | undefined }> {
        return mux(this.store).services(this.account) ?? [];
    }

    #isMux(service: string): boolean {
        return this.#mux().some((s) => s.jid.toLowerCase() === service);
    }

    /** The services offered: MUX first, then the classic one, then (Join) the server's other room services and gateways, then the others used, latest first. */
    get #services(): string[] {
        const join = this.mode === 'join';
        const m = this.#mux().filter((s) => join || s.may_create !== false);
        return [...new Set([...m.map((s) => s.jid.toLowerCase()), this.own ?? '', ...(join ? [...this.owned, ...this.remembered] : [])].filter(Boolean))];
    }

    get #service(): string {
        const all = this.#services;
        return all.includes(this.picked) ? this.picked : (all[0] ?? '');
    }

    /** A domain known to be a room service: one offered, or one disco named. */
    #isService(domain: string): boolean {
        return this.#services.includes(domain) || Object.values(this.lookups).includes(domain);
    }

    #pick(service: string) {
        this.picked = service;
        this.error = '';
        this.highlight = this.#defaultHighlight();
    }

    /** Where Join goes for the typed text: null when it names no room (yet), with why in `pending` when a lookup is out. */
    #typedTarget(typed: Typed): { jid: string; pending: string; password: string } | null {
        switch (typed.kind) {
            case 'name':
                return this.#service ? { jid: `${typed.text.toLowerCase()}@${this.#service}`, pending: '', password: '' } : null;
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

    /** The rooms suggested for the account's server, under the names the listing gives them. */
    #suggested(): ListedRoom[] {
        const domain = this.account.slice(this.account.indexOf('@') + 1).toLowerCase();
        return (SUGGESTED[domain] ?? []).map((jid) => this.found?.rooms.find((r) => r.jid.toLowerCase() === jid) ?? { jid, name: jid.split('@')[0]!, occupants: 0 });
    }

    /** The rows under the field: the suggested and listed rooms the text matches, then "Create room" for a name none has. */
    #options(typed: Typed): Option[] {
        const suggested = this.#suggested();
        const listed = (this.found?.rooms ?? []).filter((r) => !suggested.some((s) => s.jid === r.jid.toLowerCase()));
        const rooms: Array<Option & { kind: 'room' }> = [...suggested.map((room) => ({ kind: 'room' as const, room, suggested: true })), ...listed.map((room) => ({ kind: 'room' as const, room }))];
        let shown: Option[];
        if (typed.kind === 'empty') shown = rooms;
        else if (typed.kind === 'address' || typed.kind === 'link') {
            const target = this.#typedTarget(typed)?.jid || typed.jid;
            shown = rooms.filter((o) => o.room.jid.toLowerCase() === target);
        } else {
            const q = typed.text.toLowerCase();
            shown = rooms.filter((o) => matchesQuery(q, o.room.name, o.room.jid));
        }
        const service = this.#service;
        // A name nobody has, on a service of the account's own server, can be made there.
        if ((typed.kind === 'name' || typed.kind === 'words') && service && (service === this.own || this.#isMux(service)) && this.found?.loaded) {
            const q = typed.text.toLowerCase();
            const had = this.found.rooms.some((r) => r.name.toLowerCase() === q || r.jid.toLowerCase().split('@')[0] === q);
            if (!had) shown.push({ kind: 'create', name: typed.text });
        }
        return shown;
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
        this.error = '';
        this.card = null;
        this.sent = false;
        this.highlight = this.#defaultHighlight();
        this.#lookup(readTyped(text), probe);
    }

    /**
     * A moment after the last keystroke: an address at a domain not known to
     * be a room service is looked up there, an address that came whole is
     * asked whether it is a room (for the hint), and a MUX invite link is
     * read into its card -- never each prefix of a name typed by hand.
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
            if (typed.kind === 'link' && typed.password) void this.#readCard(typed.jid, typed.password);
            else if (probe) this.#probe(typed);
        }, 300);
    }

    /** A MUX invite link's card: the room, who invited, how many are there. Any other link is joined as one. */
    async #readCard(room: string, token: string) {
        if (!this.#isMux(room.slice(room.indexOf('@') + 1))) return;
        try {
            const preview = await mux(this.store).preview(this.account, room, token);
            if (readTyped(this.query).kind === 'link') this.card = { room, token, preview };
        } catch (err) {
            this.error = /expired/i.test(rawReason(err)) ? t('This link has expired.') : t('This link does not open a room.');
        }
    }

    /** Ask whether the address is a room, once per address, for the hint. */
    #probe(typed: Typed) {
        if ((typed.kind !== 'address' && typed.kind !== 'link') || this.probed?.jid === typed.jid) return;
        void probeRoom(this.store.backend, this.account, typed.jid).then((room) => {
            const now = readTyped(this.query);
            if ((now.kind === 'address' || now.kind === 'link') && now.jid === typed.jid) this.probed = { jid: typed.jid, room };
        });
    }

    /** A domain's room service, asked once per sheet: '' when it has none. */
    #resolve(domain: string): Promise<string> {
        let ask = this.#asked.get(domain);
        if (!ask) {
            this.lookups = { ...this.lookups, [domain]: null };
            ask = domainRoomService(this.store.backend, this.account, domain).then((s) => {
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
        // The chosen service's rooms, asked again when the choice (or the default) changes.
        const service = this.#service;
        if (this.mode === 'join' && service && service !== this.found.service) this.#discovery?.discover(service, this.#isMux(service));
        // Whether the room's service speaks MUC/Sub, for Follow (the answer redraws the sheet).
        const a = this.mode === 'join' ? this.#action() : null;
        const jid = a && 'join' in a && !a.pending ? a.join : '';
        if (jid && jid !== this.#followAsked && !this.#isMux(jid.slice(jid.indexOf('@') + 1))) {
            this.#followAsked = jid;
            void roomFollow(this.store).supports(this.account, jid);
        }
    }

    #accounts(): string[] {
        const all = accountsState(this.store).listed(this.store.state.accounts);
        return all.includes(this.account) || !this.account ? all : [...all, this.account];
    }

    #selectAccount(acc: string) {
        if (!acc || acc === this.account) return;
        this.account = acc;
        // Their contacts and services are another account's.
        this.members = [];
        this.picked = '';
        this.lookups = {};
        this.#asked.clear();
        this.created = null;
        // A nick nobody typed was the other account's default.
        if (!this.#nickTouched) this.nick = '';
        this.#start();
    }

    #switch(mode: RoomMode) {
        if (mode === this.mode) return;
        // What was typed goes along: Join's name is Create's, and back.
        if (mode === 'create') {
            const typed = readTyped(this.query);
            if (typed.kind === 'name' || typed.kind === 'words') this.#setName(typed.text);
        } else {
            if (!this.found.defaultNick) this.#discovery?.requestDefaultNick();
            if (this.name.trim()) this.#setQuery(this.name.trim(), false);
        }
        this.mode = mode;
        this.error = '';
    }

    override render() {
        const join = this.mode === 'join';
        if (this.otherwise) {
            const { room, text } = this.otherwise;
            return html`<aim-sheet data-sheet="create-room" heading=${t('New room')}>
                <p class="made" role="alert">${text}</p>
                <button slot="actions" class="btn btn--quiet cancel" @click=${this.#close}>${t('Close')}</button>
                <button
                    slot="actions"
                    class="btn open-made"
                    @click=${() => {
                        this.#close();
                        this.store.ui.open('mux-room', { acc: this.account, jid: room });
                    }}
                >
                    ${t('Open')}
                </button>
            </aim-sheet>`;
        }
        return html`<aim-sheet data-sheet=${join ? 'join-room' : 'create-room'} heading=${join ? t('Join room') : t('New room')}>
            ${this.#accounts().length > 1
                ? html`<aim-account-select
                      slot="header"
                      .store=${this.store}
                      .accounts=${this.#accounts()}
                      .value=${this.account}
                      @change=${(e: CustomEvent<string>) => this.#selectAccount(e.detail)}
                  ></aim-account-select>`
                : nothing}
            <div class="segmented" role="radiogroup" aria-label=${t('Join room')}>
                ${(['join', 'create'] as const).map(
                    (m) => html`<button type="button" role="radio" class="mode-${m} ${m === this.mode ? 'on' : ''}" aria-checked=${m === this.mode ? 'true' : 'false'} @click=${() => this.#switch(m)}>
                        ${m === 'join' ? t('Join') : t('Create')}
                    </button>`,
                )}
            </div>
            ${join ? this.#joinBody() : this.#createBody()}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <div class="advanced-box">
                <button class="quiet-link advanced" aria-expanded=${this.advanced ? 'true' : 'false'} aria-controls="room-advanced" @click=${() => (this.advanced = !this.advanced)}>
                    ${t('Advanced')}
                </button>
                ${this.advanced ? html`<div id="room-advanced">${this.#serviceChips()}${join ? this.#joinAdvanced() : this.#createAdvanced()}</div>` : nothing}
            </div>
            ${join && !this.advanced ? this.#nickWarning(true) : nothing}
            <button slot="actions" class="btn btn--quiet cancel" @click=${this.#cancel}>${t('Cancel')}</button>
            ${join ? this.#joinActions() : this.#createActions()}
        </aim-sheet>`;
    }

    /** The services as chips, the chosen one pressed; for Join, a box for another server's beside them. */
    #serviceChips() {
        const chips = this.#services;
        return html`<div class="field">
            <span>${t('Server')}</span>
            ${chips.length
                ? html`<div class="chips" role="group" aria-label=${t('Server')}>
                      ${chips.map(
                          (s) => html`<button class="chip-service" aria-pressed=${s === this.#service ? 'true' : 'false'} @click=${() => this.#pick(s)}>
                              ${s}
                          </button>`,
                      )}
                  </div>`
                : nothing}
            ${this.mode === 'join' ? this.#otherForm() : nothing}
        </div>`;
    }

    // ---- Join

    #joinBody() {
        const typed = readTyped(this.query);
        const options = this.#options(typed);
        // The suggested rooms do not stand in for the service's own: its state is said under them.
        const listHint = options.some((o) => o.kind === 'create' || !o.suggested) ? '' : this.#listHint(typed);
        return html`<form id="join-room" class="field" @submit=${this.#submit}>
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
            <span class="kind-hint">${this.#fieldHint(typed, this.#typedTarget(typed))}</span>
            ${this.asked ? this.#passwordField() : nothing}
            ${this.card
                ? this.#card(this.card)
                : options.length || listHint
                  ? html`<div class="found">
                        ${options.length ? html`<ul class="rows" id="join-room-list" role="listbox">${options.map((o, i) => this.#option(o, i))}</ul>` : nothing}
                        ${listHint ? html`<p class="hint">${listHint}</p>` : nothing}
                    </div>`
                  : nothing}
            ${this.sent ? html`<p class="sent knock-sent">${icon('schedule', 16)}${t('Request sent')}</p>` : nothing}`;
    }

    #card(c: { room: string; preview: MuxPreview }) {
        return infoHead({
            cls: 'preview-card',
            acc: this.account,
            jid: c.room,
            name: c.preview.name || c.room,
            line: c.preview.inviter ? { text: t('Invited by {who}', { who: c.preview.inviter }), cls: 'inviter' } : null,
            description: c.preview.description,
            chips: html`${typeof c.preview.members === 'number' ? html`<span class="chip">${tn('{n} member', '{n} members', c.preview.members)}</span>` : nothing}
            ${typeof c.preview.online === 'number' ? html`<span class="chip">${tn('{n} online', '{n} online', c.preview.online)}</span>` : nothing}`,
        });
    }

    #joinAdvanced() {
        return html`<label class="field">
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
                    aria-describedby=${nickCharsWarning(this.nick) ? 'join-room-nick-warn' : nothing}
                />
            </label>
            ${this.#nickWarning(false)}
            ${this.asked ? nothing : this.#passwordField()}`;
    }

    /**
     * The nick holds characters some servers refuse (state/nick-chars.ts):
     * said under its field, or with the field's name while Advanced is shut.
     * The join is not held back: Prosody takes them.
     */
    #nickWarning(named: boolean) {
        const warn = nickCharsWarning(this.nick);
        if (!warn) return nothing;
        return html`<p class="nick-warn" id=${named ? nothing : 'join-room-nick-warn'} role="status">${named ? `${t('Nickname')}: ${warn}` : warn}</p>`;
    }

    #passwordField() {
        return html`<label class="field">
                <span>${t('Password')}</span>
                <input
                    id="join-room-password"
                    type="password"
                    autocomplete="off"
                    placeholder=${this.asked ? '' : t('only if the room asks')}
                    .value=${this.password}
                    @input=${(e: Event) => {
                        this.password = (e.target as HTMLInputElement).value;
                        this.passwordError = false;
                    }}
                    @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            void this.#go();
                        }
                    }}
                />
            </label>
            ${this.passwordError ? html`<p class="error password-error">${t('This room needs a password, or the one saved is wrong.')}</p>` : nothing}`;
    }

    #joinActions() {
        const action = this.#action();
        const joinJid = action && 'join' in action && !action.pending ? action.join : '';
        const followable = !!joinJid && roomFollow(this.store).supported(this.account, joinJid) === true;
        return html`${followable
                ? html`<button slot="actions" class="btn btn--quiet follow" title=${t('Get its messages without joining')} ?disabled=${!!this.joining} @click=${this.#follow}>
                      ${t('Follow')}
                  </button>`
                : nothing}
            <button slot="actions" class="btn join" form="join-room" type="submit" ?disabled=${!action || !!this.joining || this.sent}>
                ${this.joining ? t('Joining…') : action && 'create' in action ? t('Create') : t('Join')}
            </button>`;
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
        if (!this.#service) return this.own === null ? t('Looking for rooms…') : t('Your server lists no room service.');
        if (f.loading) return t('Asking {service}…', { service: this.#service });
        if (f.error) return `${t('Could not list the rooms.')}\n${f.error}`;
        if (f.loaded && !f.rooms.length) return t('That service lists no rooms.');
        // An address names its own room, listed here or not: no "none" for it.
        if (typed.kind === 'name' || typed.kind === 'words') return t('No room by that name.');
        return '';
    }

    #option(o: Option, i: number) {
        const on = i === this.highlight;
        if (o.kind === 'create') {
            return html`<li>
                <button class="pick create ${on ? 'on' : ''}" id="join-room-opt-${i}" role="option" aria-selected=${on ? 'true' : 'false'} @click=${() => this.#switch('create')}>
                    ${icon('add', 18)}
                    <span class="two"><span class="l1">${t('Create room “{name}”', { name: o.name })}</span></span>
                </button>
            </li>`;
        }
        const r = o.room;
        // Picking a room fills the field rather than joining: the nick and password under Advanced still apply, and Follow.
        return html`<li>
            <button
                class="pick listed ${o.suggested ? 'suggested' : ''} ${on ? 'on' : ''}"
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
                ${o.suggested
                    ? html`<span class="count">${t('Suggested')}</span>`
                    : r.occupants > 0
                      ? html`<span class="count">${r.occupants}${icon('group', 14)}</span>`
                      : nothing}
            </button>
        </li>`;
    }

    #otherForm() {
        return html`<form class="other" @submit=${this.#findOther}>
            <span class="row-inline">
                <input
                    id="join-room-server"
                    type="text"
                    aria-label=${t('Server')}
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

    #findOther = (e: Event) => {
        e.preventDefault();
        const domain = this.#domain();
        if (!domain || this.otherState === 'finding') return;
        this.otherState = 'finding';
        void domainRoomService(this.store.backend, this.account, domain).then((s) => {
            if (!s) {
                this.otherState = 'none';
                return;
            }
            this.otherState = '';
            this.otherDomain = '';
            if (!this.#services.includes(s)) {
                rememberService(this.account, s);
                this.remembered = rememberedServices(this.account);
            }
            this.#pick(s);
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
        if ('create' in a) return this.#switch('create');
        let jid = a.join;
        if (a.pending) {
            // Join pressed before the server's room service was found: found first.
            const query = this.query;
            const service = await this.#resolve(a.pending);
            if (this.query !== query || this.joining) return;
            if (service) jid = `${jid.split('@')[0]}@${service}`;
        }
        if (this.#isMux(jid.slice(jid.indexOf('@') + 1))) {
            const typed = readTyped(this.query);
            return this.#joinMux(jid, this.card?.token ?? (typed.kind === 'link' ? typed.password : ''));
        }
        this.#join(jid, this.password || a.password, this.password ? '' : (a.link ?? ''));
    }

    /** A MUX room: `mux join` (with a link's token), its chat opened; a knock room says the request went. */
    async #joinMux(room: string, token = '') {
        this.joining = room;
        this.error = '';
        const nick = this.#nickTouched ? this.nick.trim() : '';
        const r = await mux(this.store).join(this.account, room, { ...(token ? { token } : {}), ...(nick ? { nick } : {}) });
        this.joining = '';
        if (r.ok) {
            this.#close();
            await mux(this.store).openChannel(this.account, room);
            this.onJoined?.(this.account, `${room}?join`);
        } else if (r.knocked) this.sent = true;
        // A nick whose characters the server refuses is told in those words (state/nick-chars.ts).
        else this.error = r.nickRefused ? nickCharsRefusal(this.nick.trim() || this.found.defaultNick) : r.error;
    }

    /**
     * A classic room: its bookmark with autojoin, or for an invite link with a
     * token (XEP-0488) `muc join_by_link` once and then the bookmark without
     * the token. Its chat opens under the sheet, which stays a moment for the
     * first answer only: a room that wants a password asks for it here.
     */
    #join(jid: string, password: string, link = '') {
        const { store, account: acc } = this;
        const nick = this.nick.trim();
        // A fresh address makes the room: the C35 watcher unlocks it then.
        expectTypedJoin(acc, jid);
        const service = jid.slice(jid.indexOf('@') + 1);
        // Only a service known to be one becomes a chip: a user domain joined at as typed is no room service.
        const confirmed = this.#isService(service) || (this.probed?.jid === jid && this.probed.room);
        if (this.own !== null && !this.owned.includes(service) && confirmed) rememberService(acc, service);
        const row = store.state.chats.find((c) => c.jid === `${jid}?join` && chatAcc(c, acc) === acc);
        if (link) {
            chatActions(store)
                .joinByLink(acc, jid, link, nick)
                .catch((err: unknown) => {
                    if (this.joining === jid) this.joining = '';
                    clearTimeout(this.#joinTimer);
                    const why = rawReason(err);
                    if (isNickCharsRefusal(errorCondition(err), why, nick || this.found.defaultNick)) store.ui.toast(nickCharsRefusal(nick || this.found.defaultNick), 6000);
                    else store.ui.toast(t('Could not join {room}: {why}', { room: jid, why: joinErrorText(err) }), 5000);
                });
        } else chatActions(store).joinRoom(acc, jid, nick, password);
        if (row?.room_state === 'joined') {
            this.#close();
            this.onJoined?.(acc, row.jid);
            return;
        }
        // The first answer decides: in, or anything but a password, and the room's chat tells the rest.
        this.joining = jid;
        this.passwordError = false;
        clearTimeout(this.#joinTimer);
        this.#joinTimer = setTimeout(() => this.#joined(jid), JOIN_WAIT_MS);
    }

    /** The join is the room's chat's now: the sheet goes, the chat opens. */
    #joined(jid: string) {
        this.#close();
        if (this.onJoined) this.onJoined(this.account, `${jid}?join`);
        else void this.store.openChat(`${jid}?join`, this.account);
    }

    #joinAnswered(args: Record<string, unknown>) {
        const jid = String(args.jid ?? '').toLowerCase();
        if (!this.joining || String(args.acc ?? '') !== this.account || jid !== this.joining) return;
        const s = String(args.state ?? '');
        if (s === 'joining') return;
        clearTimeout(this.#joinTimer);
        if (s === 'error' && String(args.error ?? '') === 'not-authorized') {
            // The room wants a password: asked for here, Join tries again with it.
            this.joining = '';
            this.asked = true;
            this.passwordError = true;
            this.query = jid;
            this.highlight = -1;
            void this.updateComplete.then(() => {
                const p = this.renderRoot.querySelector<HTMLInputElement>('#join-room-password');
                p?.focus();
                p?.select();
            });
            return;
        }
        this.#joined(jid);
    }

    /** Follow without joining: the chat opens once the room took it, or the refusal is told. */
    #follow = () => {
        const a = this.#action();
        if (!a || !('join' in a) || a.pending) return;
        const jid = a.join;
        const nick = this.nick.trim() || this.found.defaultNick || this.account.split('@')[0]!;
        const { store, account: acc } = this;
        const typed = readTyped(this.query);
        // A link's token is the subscription's password here, as a join by the link presents it.
        const password = this.password || a.password || (a.link && typed.kind === 'link' ? typed.password : '');
        roomFollow(store)
            .follow(acc, jid, nick, password)
            .then(
                () => void store.openChat(`${jid}?join`, acc),
                (err: unknown) => store.ui.toast(t('Could not follow {room}: {reason}', { room: jid, reason: errorText(err) }), 5000),
            );
        this.#close();
    };

    // ---- Create

    /** The address rules of the chosen service: a MUX slug, or a classic local part. */
    #slugMax(): number {
        return slugMax(mux(this.store).services(this.account)?.find((s) => s.jid.toLowerCase() === this.#service)?.policy);
    }

    #setName(name: string) {
        this.name = name;
        this.taken = '';
        if (!this.#localTouched) this.#derive();
    }

    /** The address the name suggests, by the chosen service's rules. */
    #derive() {
        this.#derivedOn = this.#service;
        this.local = this.#isMux(this.#service) ? slugOf(this.name, this.#slugMax()) : localFromName(this.name);
    }

    #localError(): string {
        if (this.#isMux(this.#service)) return slugProblem(this.local, this.#slugMax());
        return this.local && !validLocal(this.local) ? t('That address is not valid') : '';
    }

    /** A classic room invite-only is a private group (members, OMEMO); open, a public channel. */
    get #privateGroup(): boolean {
        return !this.#isMux(this.#service) && this.model !== 'open';
    }

    /** Whether the new room's encryption is asked: a private group or a team, where the service can (protocol/mux.ts). */
    get #encryptable(): boolean {
        const service = mux(this.store).services(this.account)?.find((s) => s.jid.toLowerCase() === this.#service);
        return lobbyEncryptable(service, { template: this.template, join_model: this.model, public: this.listed });
    }

    get #working(): boolean {
        return this.created?.phase === 'working' || this.busy;
    }

    #ready(): boolean {
        if (this.#working || !this.account) return false;
        if (!this.#service) return false;
        if (this.#privateGroup) return true;
        if (this.#isMux(this.#service)) return this.name.trim() !== '' && !this.#localError() && !this.taken;
        return this.name.trim() !== '' && validLocal(this.local);
    }

    #nameOf(jid: string): string {
        if (this.account !== this.store.state.activeAccount) return jid;
        return rosterName(this.store, this.account, jid) || shownJid(jid);
    }

    #createBody() {
        const classic = !this.#isMux(this.#service);
        const err = this.created?.phase === 'taken' || this.created?.phase === 'failed' ? this.created.error : '';
        return html`<form id="create-room" @submit=${this.#create}>
                <label class="field">
                    <span>${t('Name')}</span>
                    <input
                        id="create-room-name"
                        type="text"
                        autofocus
                        autocomplete="off"
                        maxlength="100"
                        placeholder=${this.#privateGroup ? t('optional') : ''}
                        .value=${this.name}
                        ?disabled=${this.#working}
                        @input=${(e: Event) => this.#setName((e.target as HTMLInputElement).value)}
                    />
                </label>
                ${this.#privateGroup ? this.#memberFields() : nothing}
            </form>
            ${err ? html`<p class="error" role="alert">${err}</p>` : nothing}
            ${this.#encryptable
                ? html`<label class="encryption"
                          ><span>${t('Encryption')}</span
                          ><input
                              type="checkbox"
                              role="switch"
                              class="switch"
                              .checked=${this.encrypted}
                              ?disabled=${this.#working}
                              @change=${(e: Event) => (this.encrypted = (e.target as HTMLInputElement).checked)}
                      /></label>
                      <p class="note encryption-note" role="status">
                          ${icon(this.encrypted ? 'lock' : 'lockOpen', 16)}<span
                              >${this.encrypted ? t("Every member sees every member's address.") : t("The server and everyone let in can read it. Can't be changed later.")}</span
                          >
                      </p>`
                : nothing}
            ${classic && this.#service
                ? html`<p class="note">
                      ${this.#privateGroup
                          ? html`${icon('lock', 16)}<span>${t('Only the people you add can join, and messages are end-to-end encrypted.')}</span>`
                          : html`${icon('globe', 16)}<span>${t('Anyone can find and join a channel. It cannot be end-to-end encrypted.')}</span>`}
                  </p>`
                : nothing}`;
    }

    #memberFields() {
        return html`<div class="field">
            <span>${t('Members')}</span>
            ${this.members.length
                ? html`<ul class="members">
                      ${this.members.map(
                          (jid) =>
                              html`<li class="member" data-jid=${jid}>
                                  <aim-avatar style="--size:22px" .name=${this.#nameOf(jid)} .jid=${jid}></aim-avatar>
                                  <span class="who">${this.#nameOf(jid)}</span>
                                  <button type="button" title=${t('Remove')} ?disabled=${this.#working} @click=${() => (this.members = this.members.filter((j) => j !== jid))}>
                                      ${icon('close', 14)}<span class="sr-only">${t('Remove')}</span>
                                  </button>
                              </li>`,
                      )}
                  </ul>`
                : nothing}
            <button type="button" class="btn btn--quiet add-members" ?disabled=${this.#working} @click=${this.#pickMembers}>${icon('personAdd', 18)}${t('Add members…')}</button>
        </div>`;
    }

    #createAdvanced() {
        const isMux = this.#isMux(this.#service);
        const models = isMux ? JOIN_MODELS : MUC_MODELS;
        return html`${isMux || !this.#privateGroup
                ? addressField({
                      slug: this.local,
                      domain: this.#service,
                      max: isMux ? this.#slugMax() : 64,
                      error: this.taken || this.#localError(),
                      hint: isMux && this.template === 'private-group' ? t('Leave empty for a random address') : '',
                      onInput: (v) => {
                          this.local = v;
                          this.taken = '';
                          // Emptied, it follows the name again.
                          this.#localTouched = v !== '';
                      },
                  })
                : nothing}
            <label class="field"
                ><span>${t('Description')}</span>
                <input
                    type="text"
                    class="description"
                    maxlength="1000"
                    placeholder=${t('optional')}
                    .value=${this.description}
                    @input=${(e: Event) => (this.description = (e.target as HTMLInputElement).value)}
            /></label>
            <label class="field"
                ><span>${t('Who can join')}</span>
                <select class="join-model" @change=${(e: Event) => (this.model = (e.target as HTMLSelectElement).value as MuxJoinModel)}>
                    ${models.map((m) => html`<option value=${m} ?selected=${m === this.model}>${joinModelLabel(m)}</option>`)}
                </select></label
            >
            ${isMux
                ? html`<label class="field"
                          ><span>${t('Channels')}</span>
                          <select class="template" @change=${(e: Event) => (this.template = (e.target as HTMLSelectElement).value as MuxTemplate)}>
                              ${TEMPLATES.map((x) => html`<option value=${x} ?selected=${x === this.template}>${templateLabel(x)}</option>`)}
                          </select></label
                      >
                      <label class="tick"
                          ><input type="checkbox" class="listed" .checked=${this.listed} @change=${(e: Event) => (this.listed = (e.target as HTMLInputElement).checked)} />${t(
                              'Listed on the server',
                          )}</label
                      >`
                : nothing}`;
    }

    #createActions() {
        return html`<button slot="actions" class="btn create" form="create-room" type="submit" ?disabled=${!this.#ready()}>${this.#working ? t('Creating…') : t('Create')}</button>`;
    }

    protected override willUpdate(changed: PropertyValues) {
        // A classic service has two of the join models: the others fall back to invited.
        if (this.mode === 'create' && !this.#isMux(this.#service) && !MUC_MODELS.includes(this.model)) this.model = 'invite';
        // Another service, other rules: the address the name suggests made again, unless typed.
        if (this.mode === 'create' && !this.#localTouched && this.name && this.#derivedOn !== this.#service) this.#derive();
        super.willUpdate(changed);
    }

    /** The contacts picker, multi-select, handing the people ticked back. */
    #pickMembers = () => {
        this.store.ui.open('muc-invite', { acc: this.account, preset: [...this.members], onPicked: (jids: string[]) => (this.members = jids) });
    };

    #create = async (e: Event) => {
        e.preventDefault();
        if (!this.#ready()) return;
        const { store, account: acc } = this;
        const service = this.#service;
        const name = this.name.trim();
        this.error = '';
        if (this.#isMux(service)) {
            this.busy = true;
            try {
                const room = await mux(store).create(acc, {
                    service,
                    name,
                    ...(this.local ? { slug: this.local } : {}),
                    ...(this.description.trim() ? { description: this.description.trim() } : {}),
                    public: this.listed,
                    join_model: this.model,
                    template: this.template,
                    ...(this.#encryptable ? { encryption: this.encrypted ? ('omemo' as const) : ('none' as const) } : {}),
                });
                this.#close();
                store.ui.open('mux-room', { acc, jid: room });
            } catch (err) {
                if (err instanceof RoomMadeOtherwise) {
                    this.otherwise = {
                        room: err.room,
                        text:
                            err.encryption === 'omemo'
                                ? t('The room was made, but it is encrypted.')
                                : err.encryption === 'none'
                                  ? t('The room was made, but it is not encrypted.')
                                  : t("The room was made, but the server didn't say whether it is encrypted."),
                    };
                    return;
                }
                const why = rawReason(err);
                const kind = this.local ? addressRefusal(why, errorCondition(err)) : '';
                // A taken address is said under its field, opened for it.
                if (kind) {
                    this.advanced = true;
                    this.taken = refusalText(kind);
                } else this.error = encryptedRefusal(why) ? t('This server has no encrypted rooms') : reason(err);
            } finally {
                this.busy = false;
            }
            return;
        }
        const creator = (this.#creator = new RoomCreator(store.backend));
        creator.subscribe((s) => (this.created = s));
        const s = await creator.create({
            acc,
            service,
            kind: this.#privateGroup ? 'private' : 'channel',
            name,
            local: this.local.trim(),
            description: this.description,
            members: this.members,
        });
        // Cancelled, or the sheet gone meanwhile: nothing opens.
        if (s.phase !== 'done' || !this.isConnected) return;
        for (const f of s.refused) store.ui.toast(t('{who} could not be made a member of {room}: {why}', { who: f.jid, room: name || s.room, why: f.message }), 6000);
        if (s.unencrypted) store.ui.toast(s.unencrypted, 8000);
        else if (s.nickNote) store.ui.toast(s.nickNote, 6000);
        this.#close();
        void openRoom(store, acc, s.room);
    };

    #cancel = () => {
        this.#creator?.cancel();
        this.#close();
    };

    #close = () => {
        clearTimeout(this.#joinTimer);
        this.joining = '';
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

const open = (mode: RoomMode) => (props: Record<string, unknown>, { store }: { store: Store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const prefill = String(props.link ?? props.name ?? '');
    return html`<aim-room-sheet .store=${store} .acc=${acc} .mode=${mode} .prefill=${prefill} .onJoined=${typeof props.onJoined === 'function' ? (props.onJoined as (acc: string, jid: string) => void) : null}></aim-room-sheet>`;
};
registerDialog('join-room', { surfaces: ['modal'], width: '440px' }, open('join'));
registerDialog('create-room', { surfaces: ['modal'], width: '440px' }, open('create'));

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-sheet': AimRoomSheet;
    }
}
