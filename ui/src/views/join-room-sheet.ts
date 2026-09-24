import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { RoomDiscovery, type DiscoveryState, type ListedRoom } from '../state/room-discovery.js';
import { probeChannel } from '../state/muc3-channel.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { bareJid, plausibleJid } from './jid.js';
import './sheet.js';

/** Where a server's rooms live by convention: a guess, and editable. */
export function defaultService(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? '' : `conference.${acc.slice(at + 1)}`;
}

/**
 * "Join room": `JoinRoomSheet.qml`, the Tk GUI's joinroomdialog. Type a room's
 * address, or ask a service what it hosts and pick one.
 *
 * Joining is a bookmark with autojoin set -- the row menu's Join tick -- and
 * the sheet does not wait for it: the room's row appears in the list at once
 * and carries the outcome (joining, then joined or an error with its reason),
 * so there is nothing here left to report.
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
                --sheet-width: 440px;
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

            .kind-hint--channel {
                color: var(--accent);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private room = '';
    @state() private nick = '';
    @state() private password = '';
    @state() private service = '';
    @state() private found!: DiscoveryState;

    /** What `muc3 probe` said of the typed address: a channel, a room, or nothing yet. */
    @state() private probed: { jid: string; channel: boolean } | null = null;

    #discovery: RoomDiscovery | undefined;
    #probeTimer: ReturnType<typeof setTimeout> | undefined;
    /** Typed into the nick box, so the default arriving late must not overwrite it. */
    #nickTouched = false;

    override connectedCallback() {
        super.connectedCallback();
        this.service = defaultService(this.acc);
        this.#discovery = new RoomDiscovery(this.store.backend, this.acc);
        this.found = this.#discovery.state;
        this.#discovery.subscribe((s) => {
            // The nick is a round trip, so it lands after the sheet is up --
            // filled in only if nobody has typed one of their own by then.
            if (s.defaultNick && !this.#nickTouched && !this.nick) this.nick = s.defaultNick;
            this.found = s;
        });
        this.#discovery.requestDefaultNick();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this.#probeTimer);
    }

    /**
     * Once an address is plausible, ask whether it speaks MUC3 (MUC3.md §3:
     * "Channel (persistent)" vs "Room"), a moment after the last keystroke.
     * Tacky decides the join either way; this only says what will happen.
     */
    #probe(target: string) {
        clearTimeout(this.#probeTimer);
        if (!plausibleJid(target)) {
            this.probed = null;
            return;
        }
        if (this.probed?.jid === target) return;
        this.#probeTimer = setTimeout(() => {
            void probeChannel(this.store.backend, this.acc, target).then((channel) => {
                if (bareJid(this.room) === target) this.probed = { jid: target, channel };
            });
        }, 300);
    }

    /** The hint's words, for tests. */
    static kindLabel(channel: boolean): string {
        return channel ? t('Channel (persistent)') : t('Room');
    }

    override render() {
        // The bookmark verbs are keyed by the bare room, so a pasted `?join`
        // or resource goes in without it.
        const target = bareJid(this.room);
        const probed = this.probed?.jid === target ? this.probed : null;
        const ok = plausibleJid(target) && this.nick.trim() !== '';
        const f = this.found;
        return html`<aim-sheet heading=${t('Join room')}>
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
                ${probed
                    ? html`<span class="kind-hint ${probed.channel ? 'kind-hint--channel' : ''}"
                          >${AimJoinRoomSheet.kindLabel(probed.channel)}</span
                      >`
                    : nothing}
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
                        .value=${this.service}
                        @input=${(e: Event) => (this.service = (e.target as HTMLInputElement).value)}
                    />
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
            <button slot="actions" class="btn join" form="join-room" type="submit" ?disabled=${!ok}>${t('Join')}</button>
        </aim-sheet>`;
    }

    /** Standing in for the list: nothing asked yet, a service with none, or one that would not say. */
    #hint(f: DiscoveryState): string {
        if (f.loading) return t('Asking {service} …', { service: this.service.trim() });
        if (f.error) return `${t("Couldn't list rooms.")}\n${f.error}`;
        if (f.loaded) return t('That service lists no rooms.');
        return t('Type a room address, or Discover what a service hosts.');
    }

    /** Picking a room fills the box rather than joining: the nick and password above still apply. */
    #listed(r: ListedRoom) {
        return html`<li>
            <button class="pick listed" @click=${() => (this.room = r.jid)}>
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
    };

    #join = (e: Event) => {
        e.preventDefault();
        const jid = bareJid(this.room);
        const nick = this.nick.trim();
        if (!plausibleJid(jid) || !nick) return;
        chatActions(this.store).joinRoom(this.acc, jid, nick, this.password);
        this.#close();
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('join-room', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-join-room-sheet .store=${store} .acc=${acc}></aim-join-room-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-join-room-sheet': AimJoinRoomSheet;
    }
}
