import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { expectTypedJoin, guessedService, mucServices } from '../state/create-room.js';
import { RoomDiscovery, probeRoom, type DiscoveryState, type ListedRoom } from '../state/room-discovery.js';
import { roomFollow } from '../state/room-follow.js';
import { errorText } from '../state/observable.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { bareJid, plausibleJid } from './jid.js';
import './sheet.js';

/** Where a server's rooms live by convention: the guess when it announces none. */
export function defaultService(acc: string): string {
    return guessedService(acc);
}

/**
 * "Join room": `JoinRoomSheet.qml`, the Tk GUI's joinroomdialog. Type a room's
 * address, or ask a service what it hosts and pick one.
 *
 * The Service box holds the room service the server announces (disco#items
 * of its domain, tacky's `search services`), the others it names offered
 * as suggestions; conference.<domain> only when it names none (#119: yax.im
 * has none there). Empty while that is being found out, never a guess.
 *
 * Joining is a bookmark with autojoin set -- the row menu's Join tick -- and
 * the sheet does not wait for it: the room's row appears in the list at once
 * and carries the outcome (joining, then joined or an error with its reason),
 * so there is nothing here left to report.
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

            .found {
                min-height: 120px;
                max-height: 260px;
                overflow-y: auto;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                padding: 2px;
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

            /* What the typed address turned out to be, under the Room box. */
            .kind-hint {
                display: block;
                margin: -8px 0 10px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private room = '';
    @state() private nick = '';
    @state() private password = '';
    @state() private service = '';
    /** The room services the server announces, the first in the box; the rest are suggestions. */
    @state() private services: string[] = [];
    /** The server's room services are still being found out. */
    @state() private finding = true;
    @state() private found!: DiscoveryState;

    /** What `disco info` said of the typed address: a room or not, or nothing yet. */
    @state() private probed: { jid: string; room: boolean } | null = null;

    #discovery: RoomDiscovery | undefined;
    #offFollow: (() => void) | undefined;
    #probeTimer: ReturnType<typeof setTimeout> | undefined;
    /** Typed into the nick box, so the default arriving late must not overwrite it. */
    #nickTouched = false;
    /** Typed into the service box, so the announced service arriving late must not overwrite it. */
    #serviceTouched = false;

    override connectedCallback() {
        super.connectedCallback();
        this.#findServices();
        this.#discovery = new RoomDiscovery(this.store.backend, this.acc);
        this.found = this.#discovery.state;
        this.#discovery.subscribe((s) => {
            // The nick is a round trip, so it lands after the sheet is up --
            // filled in only if nobody has typed one of their own by then.
            if (s.defaultNick && !this.#nickTouched && !this.nick) this.nick = s.defaultNick;
            this.found = s;
        });
        this.#discovery.requestDefaultNick();
        // Whether a service speaks MUC/Sub comes in its own time: Follow shows then.
        this.#offFollow = roomFollow(this.store).subscribe(() => this.requestUpdate());
    }

    #findServices() {
        const acc = this.acc;
        void mucServices(this.store.backend, acc).then((found) => {
            if (acc !== this.acc) return;
            this.finding = false;
            this.services = found;
            if (!this.#serviceTouched) this.service = found[0] ?? defaultService(acc);
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this.#probeTimer);
        this.#offFollow?.();
        this.#offFollow = undefined;
    }

    /**
     * Once an address is plausible, ask whether it is a room (its disco#info
     * names a `conference` identity), a moment after the last keystroke.
     * Tacky decides the join either way; this only says what is there.
     */
    #probe(target: string) {
        clearTimeout(this.#probeTimer);
        if (!plausibleJid(target)) {
            this.probed = null;
            return;
        }
        if (this.probed?.jid === target) return;
        this.#probeTimer = setTimeout(() => {
            void probeRoom(this.store.backend, this.acc, target).then((room) => {
                if (bareJid(this.room) === target) this.probed = { jid: target, room };
            });
            // Whether its service speaks MUC/Sub, for Follow (the answer redraws the sheet).
            if (target.includes('@')) void roomFollow(this.store).supports(this.acc, target);
        }, 300);
    }

    override render() {
        // The bookmark verbs are keyed by the bare room, so a pasted `?join`
        // or resource goes in without it.
        const target = bareJid(this.room);
        const probed = this.probed?.jid === target ? this.probed : null;
        const ok = plausibleJid(target) && this.nick.trim() !== '';
        // Asked once per service; nothing is offered until it says yes.
        const followable = plausibleJid(target) && target.includes('@') && roomFollow(this.store).supported(this.acc, target) === true;
        const f = this.found;
        return html`<aim-sheet data-sheet="join-room" heading=${t('Join room')}>
            <form id="join-room" @submit=${this.#join}>
                <label class="field">
                    <span>${t('Room')}</span>
                    <input
                        id="join-room-jid"
                        type="text"
                        autofocus
                        autocomplete="off"
                        placeholder="room@conference.example.com"
                        .value=${this.room}
                        @input=${(e: Event) => {
                            this.room = (e.target as HTMLInputElement).value;
                            this.#probe(bareJid(this.room));
                        }}
                    />
                </label>
                ${probed?.room ? html`<span class="kind-hint">${t('Room')}</span>` : nothing}
                <label class="field">
                    <span>${t('Nickname')}</span>
                    <input
                        id="join-room-nick"
                        type="text"
                        placeholder=${t('how the room sees you')}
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
                        @input=${(e: Event) => (this.password = (e.target as HTMLInputElement).value)}
                    />
                </label>
            </form>
            <form class="field" @submit=${this.#discover}>
                <label class="top" for="join-room-service">${t('Service')}</label>
                <span class="row-inline">
                    <input
                        id="join-room-service"
                        type="text"
                        autocomplete="off"
                        list=${this.services.length > 1 ? 'join-room-services' : nothing}
                        placeholder=${this.finding ? t('Looking up…') : nothing}
                        .value=${this.service}
                        @input=${(e: Event) => {
                            this.#serviceTouched = true;
                            this.service = (e.target as HTMLInputElement).value;
                        }}
                    />
                    ${this.services.length > 1
                        ? html`<datalist id="join-room-services">${this.services.map((s) => html`<option value=${s}></option>`)}</datalist>`
                        : nothing}
                    <button class="btn btn--quiet discover" type="submit" ?disabled=${f.loading || !this.service.trim()}>
                        ${f.loading ? '…' : t('Discover')}
                    </button>
                </span>
            </form>
            <div class="found">
                ${f.rooms.length
                    ? html`<ul class="rows">
                          ${f.rooms.map((r) => this.#listed(r))}
                      </ul>`
                    : html`<p class="hint">${this.#hint(f)}</p>`}
            </div>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            ${followable
                ? html`<button slot="actions" class="btn btn--quiet follow" title=${t('Get its messages without joining')} ?disabled=${!ok} @click=${this.#follow}>
                      ${t('Follow')}
                  </button>`
                : nothing}
            <button slot="actions" class="btn join" form="join-room" type="submit" ?disabled=${!ok}>${t('Join')}</button>
        </aim-sheet>`;
    }

    /** Standing in for the list: nothing asked yet, a service with none, or one that would not say. */
    #hint(f: DiscoveryState): string {
        if (f.loading) return t('Asking {service} …', { service: this.service.trim() });
        // A refusal is the service's, not a list with no rooms in it (#119).
        if (f.error) return `${t('{service} does not answer.', { service: f.service || this.service.trim() })}\n${f.error}`;
        if (f.loaded) return t('That service lists no rooms.');
        return t('Type a room address, or Discover what a service hosts.');
    }

    /** Picking a room fills the box rather than joining: the nick and password above still apply. */
    #listed(r: ListedRoom) {
        return html`<li>
            <button
                class="pick listed"
                @click=${() => {
                    this.room = r.jid;
                    this.#probe(r.jid);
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

    #discover = (e: Event) => {
        e.preventDefault();
        this.#discovery?.discover(this.service.trim());
        if (this.service.trim()) void roomFollow(this.store).supports(this.acc, this.service.trim());
    };

    #join = (e: Event) => {
        e.preventDefault();
        const jid = bareJid(this.room);
        const nick = this.nick.trim();
        if (!plausibleJid(jid) || !nick) return;
        // A fresh address makes the room: the C35 watcher unlocks it then.
        expectTypedJoin(this.acc, jid);
        chatActions(this.store).joinRoom(this.acc, jid, nick, this.password);
        this.#close();
    };

    /** Follow without joining: the chat opens once the room took it, or the refusal is told. */
    #follow = () => {
        const jid = bareJid(this.room);
        const nick = this.nick.trim();
        if (!plausibleJid(jid) || !nick) return;
        const { store, acc, password } = this;
        roomFollow(store)
            .follow(acc, jid, nick, password)
            .then(
                () => void store.openChat(`${jid}?join`, acc),
                (err: unknown) => store.ui.toast(t("Couldn't follow {room}: {reason}", { room: jid, reason: errorText(err) }), 5000),
            );
        this.#close();
    };

    #close = () => {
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
