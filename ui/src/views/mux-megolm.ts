import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { roomOf } from '../protocol/model.js';
import { channelOfRow, chatIsMegolm, mxidInput, validMxid, type MegolmMember } from '../protocol/mux-megolm.js';
import { megolmChannels } from '../state/megolm-channels.js';
import { mux } from '../state/mux.js';
import type { MenuItem } from '../state/ui.js';
import { contribute } from './menus.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './sheet.js';

/*
 * A Megolm channel's Matrix guests (https://ns.another.im/mux-megolm/0,
 * the MG design §3.4): Matrix users invited into that one channel, not
 * members of the MUX room. "Invite Matrix user" takes an MXID (MUX
 * permission invite), each guest has Remove (permission kick). The
 * channel's chat, its devices and their verification are the Matrix
 * room's own (the encryption sheet).
 */

const low = (j: string) => roomOf(j).toLowerCase();

/** The channel's menu items for its Matrix guests: Invite Matrix user… (by permission) and Matrix guests…. */
export function megolmMenuItems(store: Store, acc: string, room: string, channel: string, name: string): MenuItem[] {
    const m = mux(store);
    const open = () => store.ui.open('mux-megolm-guests', { acc, room: low(room), channel: low(channel), name });
    return [
        // Unknown permissions offer it (the service refuses what it must), as the room page's buttons do.
        ...(m.can(acc, low(room), 'invite') !== false ? [{ label: t('Invite Matrix user…'), icon: 'personAdd' as const, run: open }] : []),
        { label: t('Matrix guests…'), icon: 'globe' as const, run: open },
    ];
}

/** The chat header's menu of a Megolm channel's chat: the same two. */
contribute('chat-header', 157, ({ acc, chat }, store) => {
    if (!chatIsMegolm(chat) || !chat.mux_room) return [];
    const listed = megolmChannels(store).channelOf(acc, chat);
    return megolmMenuItems(store, acc, chat.mux_room, channelOfRow(chat), listed?.name ?? '');
});

/** Who is listed: the guests, the ones still invited after the joined. */
export function guestOrder(list: readonly MegolmMember[]): MegolmMember[] {
    return list.filter((x) => !x.local).sort((a, b) => Number(a.membership !== 'join') - Number(b.membership !== 'join') || a.user.localeCompare(b.user));
}

/** Remove a guest after the user's yes: '' when done (or not asked), else the words. */
export async function removeGuest(store: Store, acc: string, channel: string, user: string): Promise<string> {
    const ok = await store.ui.confirm({
        title: t('Remove Matrix guest'),
        text: t('Remove {user} from this channel?', { user }),
        confirm: t('Remove'),
        danger: true,
    });
    if (!ok) return '';
    const why = await megolmChannels(store).remove(acc, channel, user);
    if (why) store.ui.toast(why, 5000);
    return why;
}

/** The guests as rows (the sheet's and the lobby's Members panel's), Remove where the user may. */
export function guestRows(store: Store, acc: string, room: string, channel: string, list: readonly MegolmMember[]): TemplateResult {
    const kick = mux(store).can(acc, low(room), 'kick') === true;
    return html`<ul class="megolm-guests" style="list-style:none;margin:0;padding:0">
        ${guestOrder(list).map(
            (g) => html`<li class="guest" data-user=${g.user} style="display:flex;align-items:center;gap:8px;padding:6px 0">
                ${icon('globe', 16)}
                <span class="two" style="flex:1;min-width:0;display:flex;flex-direction:column"
                    ><span class="l1" style="overflow:hidden;text-overflow:ellipsis">${g.user}</span>${g.membership === 'invite'
                        ? html`<span class="l2 caption invited">${t('Invited')}</span>`
                        : nothing}</span
                >
                ${kick
                    ? html`<button type="button" class="btn btn--quiet remove" aria-label=${`${t('Remove')}: ${g.user}`} @click=${() => void removeGuest(store, acc, channel, g.user)}>
                          ${t('Remove')}
                      </button>`
                    : nothing}
            </li>`,
        )}
    </ul>`;
}

@customElement('aim-mux-megolm-guests')
export class AimMuxMegolmGuests extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }
            .invite-row {
                display: flex;
                gap: 8px;
                align-items: flex-end;
            }
            .invite-row .field {
                flex: 1;
            }
            h3 {
                margin: 12px 0 4px;
                font-size: 0.85em;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The MUX room. */
    @property({ type: String }) room = '';
    /** The Megolm channel. */
    @property({ type: String }) channel = '';
    @property({ type: String }) name = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private user = '';
    @state() private error = '';
    @state() private busy = false;
    @state() private sent = '';
    #off: () => void = () => undefined;

    override connectedCallback() {
        super.connectedCallback();
        const a = megolmChannels(this.store).subscribe(() => this.requestUpdate());
        const b = mux(this.store).subscribe(() => this.requestUpdate());
        this.#off = () => (a(), b());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off();
    }

    override render() {
        const mg = megolmChannels(this.store);
        const list = mg.members(this.acc, this.channel);
        const invite = mux(this.store).can(this.acc, low(this.room), 'invite') === true;
        const guests = list ? guestOrder(list) : null;
        return html`<aim-sheet data-sheet="mux-megolm-guests" heading=${t('Matrix guests')}>
            ${invite
                ? html`<form id="megolm-invite" class="invite-row" @submit=${this.#invite}>
                      <label class="field"
                          ><span>${t('Invite Matrix user')}</span>
                          <input
                              type="text"
                              class="mxid"
                              autocomplete="off"
                              spellcheck="false"
                              placeholder="@user:matrix.org"
                              aria-invalid=${this.error ? 'true' : 'false'}
                              .value=${this.user}
                              @input=${(e: Event) => {
                                  this.user = (e.target as HTMLInputElement).value;
                                  this.error = '';
                                  this.sent = '';
                              }}
                      /></label>
                      <button type="submit" class="btn invite" ?disabled=${this.busy || !this.user.trim()}>${t('Invite')}</button>
                  </form>
                  ${this.error ? html`<span class="field-error" role="alert">${this.error}</span>` : this.sent ? html`<span class="hint sent" role="status">${t('Invited {user}.', { user: this.sent })}</span>` : nothing}`
                : nothing}
            ${guests === null
                ? html`<p class="caption">${t('Loading…')}</p>`
                : guests.length
                  ? html`<h3>${t('Matrix guests')}</h3>
                        ${guestRows(this.store, this.acc, this.room, this.channel, guests)}`
                  : html`<p class="caption none">${t('No Matrix guests yet.')}</p>`}
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.close()}>${t('Close')}</button>
        </aim-sheet>`;
    }

    #invite = async (e: Event) => {
        e.preventDefault();
        if (this.busy) return;
        const u = mxidInput(this.user);
        if (!validMxid(u)) {
            this.error = t('Not a Matrix ID.');
            return;
        }
        this.busy = true;
        const why = await megolmChannels(this.store).invite(this.acc, this.channel, u);
        this.busy = false;
        if (why) this.error = why;
        else {
            this.sent = u;
            this.user = '';
        }
    };
}

registerDialog('mux-megolm-guests', { surfaces: ['modal'], width: '400px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-megolm-guests
        .store=${store}
        .acc=${acc}
        .room=${String(props.room ?? '')}
        .channel=${String(props.channel ?? '')}
        .name=${String(props.name ?? '')}
        .close=${close}
    ></aim-mux-megolm-guests>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-mux-megolm-guests': AimMuxMegolmGuests;
    }
}
