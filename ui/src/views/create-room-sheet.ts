import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { accountsState } from '../state/accounts.js';
import { openRoom } from '../state/bookmarks.js';
import { RoomCreator, localFromName, mucService, validLocal, type CreateState, type RoomKind } from '../state/create-room.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { deltaChat } from '../state/deltachat.js';
import { reason } from '../state/reason.js';
import './sheet.js';
import './account-select.js';
import './avatar.js';
import { shownJid } from '../protocol/jid.js';

/**
 * "New private group…" and "New public channel…", the pencil's menu
 * (chat-list.ts): one sheet with the kind chosen by the item, as
 * Conversations has "Create private group chat" and "Create public
 * channel". The making is state/create-room.ts's; this asks for what it
 * needs and says how it went.
 *
 * A private group: a name if wanted, and its members picked from the
 * contacts with the app's picker (chat-picker.ts's Invite, handing them
 * back here). A public channel: a name, the address it suggests (editable),
 * a description if wanted, and one line that it cannot be end-to-end
 * encrypted. The account selector in the header with more than one.
 *
 * Done, the sheet goes and the new room opens; an address someone has, or
 * a refusal, stays in the sheet under the fields.
 */
@customElement('aim-create-room-sheet')
export class AimCreateRoomSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .address {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .address input {
                flex: 1;
                min-width: 0;
            }

            .service {
                flex: 0 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                color: var(--text-dim);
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

            .member button:hover {
                background: var(--hairline);
            }

            .add-members {
                justify-self: start;
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }

            .note {
                display: flex;
                gap: 8px;
                align-items: flex-start;
                margin: 4px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .delta-choice {
                display: flex;
                align-items: center;
                gap: 8px;
                margin: 4px 0 0;
            }

            .note .icon {
                flex: none;
                margin-top: 1px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) kind: RoomKind = 'private';
    /** A name to start from: Join room's "Create room" row hands over what was typed. */
    @property({ type: String }) prefill = '';

    @state() private account = '';
    @state() private name = '';
    @state() private local = '';
    @state() private description = '';
    @state() private members: string[] = [];
    @state() private service = '';
    @state() private created: CreateState | null = null;
    /** A Delta Chat group (`chatmail create_group`), where the account's server has the gateway. */
    @state() private delta = false;
    @state() private deltaError = '';
    @state() private deltaBusy = false;

    /** The address typed by hand: the name no longer writes it. */
    #localTouched = false;
    /** The creation under way, stopped when the sheet goes. */
    #creator: RoomCreator | undefined;
    #gen = 0;

    override connectedCallback() {
        super.connectedCallback();
        this.account = this.acc || this.store.state.activeAccount;
        if (this.prefill && !this.name) {
            this.name = this.prefill;
            if (this.kind === 'channel') this.local = localFromName(this.name);
        }
        this.#findService();
        // Whether the server has a Delta Chat gateway comes a moment later.
        this.#offDelta = deltaChat(this.store).subscribe(() => this.requestUpdate());
    }

    #offDelta: (() => void) | undefined;

    #findService() {
        const gen = ++this.#gen;
        const acc = this.account;
        const at = acc.indexOf('@');
        this.service = at < 0 ? '' : `conference.${acc.slice(at + 1)}`;
        void mucService(this.store.backend, acc).then((s) => {
            if (gen === this.#gen) this.service = s;
        });
    }

    #accounts(): string[] {
        const all = accountsState(this.store).listed(this.store.state.accounts);
        return all.includes(this.account) || !this.account ? all : [...all, this.account];
    }

    #nameOf(jid: string): string {
        if (this.account !== this.store.state.activeAccount) return jid;
        return this.store.state.roster.find((r) => r.jid === jid)?.name || shownJid(jid);
    }

    get #working(): boolean {
        return this.created?.phase === 'working' || this.deltaBusy;
    }

    /** A Delta Chat group can be made here: a private group on an account whose server has the gateway. */
    get #deltaOffered(): boolean {
        return this.kind === 'private' && !!this.account && deltaChat(this.store).available(this.account);
    }

    /** Who may be in a Delta Chat group: the gateway's contacts and the people of the account's own domain. */
    #deltaMember(jid: string): boolean {
        const domain = (jid.split('@')[1] ?? '').toLowerCase();
        const own = (this.account.split('@')[1] ?? '').toLowerCase();
        return domain === own || deltaChat(this.store).isGatewayJid(this.account, jid);
    }

    #ready(): boolean {
        if (this.#working || !this.account) return false;
        if (this.delta && this.#deltaOffered) return this.name.trim() !== '' && this.members.every((j) => this.#deltaMember(j));
        if (this.kind === 'private') return true;
        return this.name.trim() !== '' && validLocal(this.local);
    }

    override render() {
        const channel = this.kind === 'channel';
        const heading = channel ? t('New public channel') : t('New private group');
        const err = this.created?.phase === 'taken' || this.created?.phase === 'failed' ? this.created.error : '';
        const badLocal = channel && this.local !== '' && !validLocal(this.local);
        return html`<aim-sheet data-sheet="create-room" heading=${heading}>
            ${this.#accounts().length > 1
                ? html`<aim-account-select
                      slot="header"
                      .store=${this.store}
                      .accounts=${this.#accounts()}
                      .value=${this.account}
                      @change=${(e: CustomEvent<string>) => this.#selectAccount(e.detail)}
                  ></aim-account-select>`
                : nothing}
            <form id="create-room" @submit=${this.#submit}>
                <label class="field">
                    <span>${t('Name')}</span>
                    <input
                        id="create-room-name"
                        type="text"
                        autofocus
                        autocomplete="off"
                        placeholder=${channel ? '' : t('optional')}
                        .value=${this.name}
                        ?disabled=${this.#working}
                        @input=${this.#nameInput}
                    />
                </label>
                ${channel ? this.#channelFields(badLocal) : this.#memberFields()}
                ${this.#deltaOffered
                    ? html`<label class="delta-choice">
                          <input
                              type="checkbox"
                              class="delta-group"
                              .checked=${this.delta}
                              ?disabled=${this.#working}
                              @change=${(e: Event) => (this.delta = (e.target as HTMLInputElement).checked)}
                          />
                          ${t('Delta Chat group')}
                      </label>`
                    : nothing}
            </form>
            ${err ? html`<p class="error" role="alert">${err}</p>` : nothing}
            ${this.deltaError ? html`<p class="error" role="alert">${this.deltaError}</p>` : nothing}
            ${this.delta && this.#deltaOffered && this.members.some((j) => !this.#deltaMember(j))
                ? html`<p class="error delta-members">${t('Only Delta Chat contacts and people on your server can be members.')}</p>`
                : nothing}
            <p class="note">
                ${channel
                    ? html`${icon('globe', 16)}<span>${t('Anyone can find and join a channel. It cannot be end-to-end encrypted.')}</span>`
                    : html`${icon('lock', 16)}<span>${t('Only the people you add can join, and messages are end-to-end encrypted.')}</span>`}
            </p>
            <button slot="actions" class="btn btn--quiet cancel" @click=${this.#cancel}>${t('Cancel')}</button>
            <button slot="actions" class="btn create" form="create-room" type="submit" ?disabled=${!this.#ready()}>
                ${this.#working ? t('Creating…') : t('Create')}
            </button>
        </aim-sheet>`;
    }

    #channelFields(badLocal: boolean) {
        return html`<label class="field">
                <span>${t('Address')}</span>
                <span class="address">
                    <input
                        id="create-room-local"
                        type="text"
                        autocomplete="off"
                        autocapitalize="off"
                        spellcheck="false"
                        .value=${this.local}
                        ?disabled=${this.#working}
                        aria-invalid=${badLocal ? 'true' : 'false'}
                        @input=${(e: Event) => {
                            this.#localTouched = true;
                            this.local = (e.target as HTMLInputElement).value;
                        }}
                    />
                    <span class="service">@${this.service}</span>
                </span>
            </label>
            ${badLocal ? html`<p class="error">${t('That address is not valid')}</p>` : nothing}
            <label class="field">
                <span>${t('Description')}</span>
                <input
                    id="create-room-description"
                    type="text"
                    autocomplete="off"
                    placeholder=${t('optional')}
                    .value=${this.description}
                    ?disabled=${this.#working}
                    @input=${(e: Event) => (this.description = (e.target as HTMLInputElement).value)}
                />
            </label>`;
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
                                  <button
                                      type="button"
                                      title=${t('Remove')}
                                      ?disabled=${this.#working}
                                      @click=${() => (this.members = this.members.filter((j) => j !== jid))}
                                  >
                                      ${icon('close', 14)}<span class="sr-only">${t('Remove')}</span>
                                  </button>
                              </li>`,
                      )}
                  </ul>`
                : nothing}
            <button type="button" class="btn btn--quiet add-members" ?disabled=${this.#working} @click=${this.#pickMembers}>
                ${icon('personAdd', 18)}${t('Add members…')}
            </button>
        </div>`;
    }

    #nameInput = (e: Event) => {
        this.name = (e.target as HTMLInputElement).value;
        if (this.kind === 'channel' && !this.#localTouched) this.local = localFromName(this.name);
    };

    #selectAccount(acc: string) {
        if (!acc || acc === this.account) return;
        this.account = acc;
        // Their contacts are another account's.
        this.members = [];
        this.created = null;
        this.#findService();
    }

    /** The contacts picker, multi-select, handing the people ticked back. */
    #pickMembers = () => {
        this.store.ui.open('muc-invite', {
            acc: this.account,
            preset: [...this.members],
            onPicked: (jids: string[]) => (this.members = jids),
        });
    };

    /** A Delta Chat group: made by the library at the gateway, then opened. */
    async #createDelta() {
        const acc = this.account;
        this.deltaBusy = true;
        this.deltaError = '';
        try {
            const room = await deltaChat(this.store).createGroup(acc, this.name, this.members);
            this.deltaBusy = false;
            if (!this.isConnected) return;
            this.#close();
            if (room) void openRoom(this.store, acc, room);
        } catch (err) {
            this.deltaBusy = false;
            this.deltaError = reason(err);
        }
    }

    #submit = (e: Event) => {
        e.preventDefault();
        if (!this.#ready()) return;
        if (this.delta && this.#deltaOffered) {
            void this.#createDelta();
            return;
        }
        const creator = (this.#creator = new RoomCreator(this.store.backend));
        creator.subscribe((s) => (this.created = s));
        const acc = this.account;
        const name = this.name.trim();
        void creator
            .create({
                acc,
                kind: this.kind,
                name,
                local: this.local.trim(),
                description: this.description,
                members: this.members,
            })
            .then((s) => {
                // Cancelled, or the sheet gone meanwhile: nothing opens.
                if (s.phase !== 'done' || !this.isConnected) return;
                for (const f of s.refused) {
                    this.store.ui.toast(t('{who} could not be made a member of {room}: {why}', { who: f.jid, room: name || s.room, why: f.message }), 6000);
                }
                if (s.unencrypted) this.store.ui.toast(s.unencrypted, 8000);
                this.#close();
                void openRoom(this.store, acc, s.room);
            });
    };

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offDelta?.();
        // Closed while the room was being made (Esc, Back, the sheet's x): it stops.
        this.#creator?.cancel();
    }

    #cancel = () => {
        this.#creator?.cancel();
        this.#close();
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerDialog('create-room', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const kind: RoomKind = props.kind === 'channel' ? 'channel' : 'private';
    const name = typeof props.name === 'string' ? props.name : '';
    return html`<aim-create-room-sheet .store=${store} .acc=${acc} .kind=${kind} .prefill=${name}></aim-create-room-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-create-room-sheet': AimCreateRoomSheet;
    }
}
