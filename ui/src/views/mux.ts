import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import type { MuxPermission } from '../protocol/generated/api.js';
import { errorCondition, rawReason, reason } from '../state/reason.js';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { ChatEntry } from '../protocol/model.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import {
    JOIN_MODELS,
    PRESETS,
    SLUG_MAX,
    addressRefusal,
    channelsByCategory,
    clearRefusal,
    isLobby,
    isSlug,
    slugOf,
    presetOf,
    type MuxChannel,
    type MuxInvite,
    type MuxJoinModel,
    type MuxOverwrites,
    type MuxPreset,
    type MuxTemplate,
} from '../protocol/mux.js';
import { ChannelMadeOtherwise, mux } from '../state/mux.js';
import { missingFeatures, needsAppText } from '../state/requires.js';
import { MEGOLM_NS, megolmMode } from '../protocol/megolm.js';
import { megolmGlyph } from './megolm-glyph.js';
import { clearMark } from './clear-mark.js';
import { megolmChannels, megolmRotationText } from '../state/megolm-channels.js';
import { roomHats } from '../state/room-hats.js';
import { errorText } from '../state/observable.js';
import { registerDialog } from './sheets/registry.js';
import { registerComposerGate } from './composer-gates.js';
import { below, contribute } from './menus.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { switchStyles } from './primitives.js';
import { infoHead, infoHeadStyles } from './info-head.js';
import { icon } from './icon.js';
import { isClearRoom, omemoRooms } from '../state/omemo-room.js';
import { readAt } from './format.js';
import { withVoice } from '../state/guest-link.js';
import './sheet.js';
import { pickRow } from './list-row.js';
import { voiceChatToggle } from './mux-voice.js';
import './avatar.js';
import './qr-code.js';
// Hats… opens the room's hats sheet (XEP-0317 at the room JID).
import './sheets/room-hats.js';
// Channel notifications and the room's default ones (mux-0 §8.2).
import './mux-notify.js';
import { buildProtocols } from '../state/build-protocols.js';

/*
 * MUX rooms (the MUX design §2-§5): a room with channels, drawn as an
 * XMPP room of rooms -- the room's page (its channels, its members, how one
 * joins it, what we may do there and the verbs that follow), its settings,
 * a new channel, who may see and write in a channel as one of four
 * presets, a new room, an invite link and the card a link opens. The
 * channels themselves are ordinary rooms of the chat list, grouped under
 * their room there (chat-list.ts).
 */

export function joinModelLabel(m: string | undefined): string {
    switch (m) {
        case 'open':
            return t('Anyone can join');
        case 'knock':
            return t('Ask to join');
        case 'closed':
            return t('Closed');
        default:
            return t('Invite only');
    }
}

export function templateLabel(x: MuxTemplate): string {
    switch (x) {
        case 'team':
            return t('Team: general, random, voice');
        case 'community':
            return t('Community: general, announcements, random, voice');
        default:
            return t('Group: one channel');
    }
}

function presetLabel(p: MuxPreset | 'custom'): string {
    switch (p) {
        case 'open':
            return t('Open: every member reads and writes');
        case 'announcements':
            return t('Announcements: moderators write');
        case 'hats':
            return t('One hat: only its wearers');
        case 'private':
            return t('Private: admins only');
        default:
            return t('Custom');
    }
}

/** A right in the reader's words; one this app has no words for is its service's label. */
function permissionLabel(p: MuxPermission): string {
    switch (p.id) {
        case 'administrator':
            return t('Administrator');
        case 'manage-room':
            return t('Room settings');
        case 'manage-channels':
            return t('Manage channels');
        case 'manage-hats':
            return t('Manage hats');
        case 'kick':
            return t('Remove people');
        case 'ban':
            return t('Ban people');
        case 'invite':
            return t('Invite');
        case 'view-audit-log':
            return t("See the moderators' channel");
        case 'change-nick':
            return t('Change own nick');
        case 'view-jids':
            return t('See addresses');
        case 'view':
            return t('See channels');
        case 'read-history':
            return t('Read history');
        case 'send':
            return t('Send messages');
        case 'react':
            return t('React');
        case 'attach':
            return t('Send files');
        case 'send-polls':
            return t('Send polls');
        case 'pin':
            return t('Pin messages');
        case 'mention-everyone':
            return t('Mention everyone');
        case 'mention-groups':
            return t('Mention groups');
        case 'manage-messages':
            return t('Moderate messages');
        case 'change-topic':
            return t('Change the topic');
        case 'send-pm':
            return t('Private messages');
        case 'connect':
            return t('Join calls');
        case 'speak':
            return t('Speak');
        case 'video':
            return t('Camera');
        case 'share-screen':
            return t('Share screen');
        case 'mute-members':
            return t('Mute people');
        case 'move-members':
            return t('Move people');
        case 'request-to-speak':
            return t('Raise hand');
        default:
            return p.label || p.id;
    }
}

/** What we hold of the rights the room's service knows, in its order; `known` null while they are not read, and then as ours are told. */
function permissionLabels(allow: string[], known: readonly MuxPermission[] | null): string[] {
    const all = allow.includes('administrator');
    const has = (p: string) => all || allow.includes(p);
    const held = (known ?? allow.map((id): MuxPermission => ({ id }))).filter((p) => has(p.id)).map(permissionLabel);
    return has('send') ? held : [t('Read only'), ...held];
}

/** A new room's or channel's address field (`addressField`), shared with the room sheet. */
export const addressStyles = css`
    /* A new room's or channel's address: the slug between its room and service. */
    .field > .address-row {
        display: flex;
        align-items: center;
        gap: 4px;
        min-width: 0;
        font-size: inherit;
    }

    .address-row .affix {
        flex: 0 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--text-dim);
    }

    .address-row input.slug {
        flex: 1 1 6em;
        min-width: 4em;
    }

    .address-row input.slug[aria-invalid='true'] {
        border-color: var(--negative);
    }

    .field > .field-error {
        color: var(--negative);
    }
`;

const styles = css`
    /* Invite to voice: the channel the link lands in, over the form. */
    .voice-note {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0 0 8px;
    }

    :host {
        display: contents;
    }

    .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
    }

    .channels {
        list-style: none;
        margin: 0;
        padding: 0;
    }

    .channels li {
        display: flex;
        align-items: center;
        gap: 4px;
    }

    .channels button.pick {
        display: flex;
        flex: 1;
        min-width: 0;
        align-items: center;
        gap: 8px;
        padding: 8px 6px;
        border-radius: var(--radius-control);
        text-align: start;
    }

    .channels button.pick:hover:not(:disabled) {
        background: var(--menu-hover);
    }

    .channels li.voice {
        align-items: stretch;
    }

    .channels li.voice .channel-more {
        align-self: flex-start;
        margin-top: 6px;
    }

    .channels li.later button.pick {
        color: var(--text-dim);
    }

    .channels .cat {
        margin: 10px 0 2px;
        color: var(--text-dim);
        font-size: var(--font-size-tiny);
        font-weight: 700;
        text-transform: uppercase;
    }

    /* Columns of one width, so a second row's buttons stand under the first's (issue #261). */
    .actions {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 8px;
    }

    .actions .btn {
        display: inline-flex;
        align-items: center;
        justify-content: flex-start;
        gap: 6px;
        min-width: 0;
        padding-inline: 8px;
        text-align: start;
    }

    .presets {
        display: grid;
        gap: 6px;
        margin-bottom: 12px;
    }

    .presets label {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .presets .hint {
        display: block;
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    /* A new channel's encryption, and what turning it off means. */
    label.encryption {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 6px;
        cursor: pointer;
    }

    .fixed {
        display: flex;
        gap: 6px;
        margin: 0;
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .fixed svg {
        flex: none;
    }

    .presets.kind {
        grid-auto-flow: column;
        justify-content: start;
        gap: 16px;
    }

    .link {
        font-size: var(--font-size-small);
    }

    .qr {
        width: 196px;
        height: 196px;
        margin: 0 auto 10px;
        padding: 8px;
        border-radius: var(--radius-control);
        background: #ffffff;
        display: grid;
        place-items: center;
    }

    aim-qr-code {
        width: 180px;
        height: 180px;
    }

    .sent {
        display: flex;
        align-items: center;
        gap: 6px;
        color: var(--text-dim);
    }

    .segmented.which {
        margin-bottom: 12px;
    }

    .links .cat {
        margin: 14px 0 4px;
        color: var(--text-dim);
        font-size: var(--font-size-tiny);
        font-weight: 700;
        text-transform: uppercase;
    }

    .invite-row {
        justify-content: space-between;
        padding: 4px 0;
    }

    .invite-row .two {
        display: grid;
        min-width: 0;
    }

    .invite-row .l2 {
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }
`;

/** Rows grouped by category, the room's order kept. */
const byCategory = channelsByCategory;

/**
 * A room's page: who it is, how one gets in, its channels (text ones open
 * their chat, voice ones join their call and list who is in it,
 * views/mux-voice.ts; feed ones are shown, for later), what we may do
 * there, and the verbs our permissions allow. Not a member: Join, or
 * "Request sent" once a knock is filed.
 */
@customElement('aim-mux-room')
export class AimMuxRoom extends LitElement {
    static override styles = [sharedStyles, formStyles, addressStyles, styles, infoHeadStyles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The room's JID. */
    @property({ type: String }) jid = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private joining = false;
    @state() private error = '';

    #off: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const m = mux(this.store);
        this.#off = m.subscribe(() => this.requestUpdate());
        void m.refreshRoom(this.acc, this.jid);
        void m.refreshCatalogue(this.acc, this.jid);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
    }

    override render() {
        const m = mux(this.store);
        const room = roomOf(this.jid).toLowerCase();
        const info = m.room(this.acc, room);
        const name = m.roomName(this.acc, room);
        const member = info?.member === true;
        const perms = member ? m.permissions(this.acc, room) : null;
        const can = (p: string) => !!perms && (perms.allow.includes(p) || perms.allow.includes('administrator'));
        const channels = m.channels(this.acc, room);
        const knocked = !!info?.knocked || m.knocked(this.acc, room);
        return html`<aim-sheet data-sheet="mux-room" heading=${t('Room')}>
            ${infoHead({
                cls: 'room-card',
                acc: this.acc,
                jid: room,
                name,
                line: { text: room },
                description: info?.description,
                chips: html`${typeof info?.members === 'number' ? html`<span class="chip members">${tn('{n} member', '{n} members', info.members)}</span>` : nothing}
                ${info ? html`<span class="chip join-model">${joinModelLabel(info.join_model)}</span>` : nothing}
                ${info ? html`<span class="chip">${info.public ? t('Public') : t('Not listed')}</span>` : nothing}`,
            })}
            ${member ? this.#channels(channels, can('manage-channels')) : nothing}
            ${member && perms
                ? html`<section class="card you">
                      <h3>${t('Your permissions')}</h3>
                      <div class="chips perms">
                          ${info?.owner ? html`<span class="chip chip--owner">${t('Owner')}</span>` : nothing}
                          ${permissionLabels(perms.allow, m.catalogue(this.acc, room)).map((l) => html`<span class="chip">${l}</span>`)}
                      </div>
                  </section>`
                : nothing}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            ${member
                ? html`<div class="actions">
                      ${can('manage-channels')
                          ? html`<button type="button" class="btn btn--quiet new-channel" @click=${() => this.store.ui.open('mux-channel-new', { acc: this.acc, jid: room })}>
                                ${icon('add', 18)}${t('New channel…')}
                            </button>`
                          : nothing}
                      ${can('invite')
                          ? html`<button type="button" class="btn btn--quiet invite" @click=${() => this.store.ui.open('muc-invite', { acc: this.acc, jid: room, name })}>
                                    ${icon('personAdd', 18)}${t('Invite…')}
                                </button>
                                <button type="button" class="btn btn--quiet invite-link" @click=${() => this.store.ui.open('mux-invite', { acc: this.acc, jid: room })}>
                                    ${icon('link', 18)}${t('Invite link…')}
                                </button>`
                          : nothing}
                      ${can('manage-room') || (can('manage-channels') && m.hasDefaults(this.acc, room))
                          ? html`<button type="button" class="btn btn--quiet settings" @click=${() => this.store.ui.open('mux-settings', { acc: this.acc, jid: room })}>
                                ${icon('settings', 18)}${t('Room settings…')}
                            </button>`
                          : nothing}
                      ${can('manage-hats')
                          ? html`<button type="button" class="btn btn--quiet hats" @click=${() => this.store.ui.open('room-hats', { acc: this.acc, jid: room })}>
                                ${icon('crown', 18)}${t('Hats…')}
                            </button>`
                          : nothing}
                      ${info?.owner
                          ? html`<button type="button" class="btn btn--quiet destroy" @click=${() => void this.#destroy(name)}>${icon('deleteForever', 18)}${t('Delete room…')}</button>`
                          : html`<button type="button" class="btn btn--quiet leave" @click=${() => void this.#leave(name)}>${icon('logout', 18)}${t('Leave room')}</button>`}
                  </div>`
                : knocked
                  ? html`<p class="sent knock-sent">${icon('schedule', 16)}${t('Request sent')}</p>`
                  : info?.member === false && (info.join_model === 'invite' || info.join_model === 'closed')
                    ? html`<p class="caption no-join">${info.join_model === 'closed' ? t('This room takes no new members.') : t('This room is joined by invitation.')}</p>`
                    : info?.member === false
                    ? html`<button slot="actions" type="button" class="btn join" ?disabled=${this.joining} @click=${() => void this.#join()}>
                          ${info.join_model === 'knock' ? t('Ask to join') : t('Join')}
                      </button>`
                    : m.roomFailed(this.acc, room)
                      ? html`<p class="error unread" role="alert">${t('Could not read the room.')}</p>
                            <button slot="actions" type="button" class="btn again" @click=${() => void m.refreshRoom(this.acc, room)}>${t('Try again')}</button>`
                      : html`<p class="caption">${t('Loading…')}</p>`}
        </aim-sheet>`;
    }

    /** Whether a channel of the list is marked as not encrypted; the lobby as its row is, where we have one. */
    #clear(c: MuxChannel): boolean {
        if (c.encryption !== 'none') return false;
        const lobby = roomOf(this.jid).toLowerCase();
        if (roomOf(c.jid).toLowerCase() !== lobby) return true;
        const s = this.store.state;
        const row = s.chats.find((x) => x.groupchat && roomOf(x.jid).toLowerCase() === lobby && chatAcc(x, s.activeAccount) === this.acc);
        return !row || isClearRoom(this.store, this.acc, row);
    }

    #channels(list: MuxChannel[] | null, manage: boolean) {
        if (list === null) return html`<p class="caption">${t('Loading…')}</p>`;
        return html`<section class="card">
            <h3>${t('Channels')}</h3>
            <ul class="channels">
                ${byCategory(list).map(
                    ([cat, chans]) => html`${cat ? html`<li class="cat">${cat}</li>` : nothing}
                    ${chans.map((c) => {
                        // A channel that requires what this app lacks: dimmed, its line saying what, never opened.
                        const lacks = missingFeatures(this.store, this.acc, c);
                        const text = (c.kind ?? 'text') === 'text' && !lacks.length;
                        if (c.kind === 'voice' && !lacks.length)
                            return html`<li class="voice" data-jid=${c.jid}>
                                <aim-mux-voice-channel
                                    .store=${this.store}
                                    .acc=${this.acc}
                                    .room=${roomOf(this.jid)}
                                    .channel=${c}
                                    @chat-open=${() => this.close()}
                                ></aim-mux-voice-channel>
                                ${this.#more(c)}
                            </li>`;
                        return pickRow({
                            cls: `${text ? 'text' : 'later'} ${lacks.length ? 'needs' : ''}`,
                            data: { jid: c.jid },
                            lead: megolmMode(c) ? megolmGlyph(16) : text || lacks.length ? icon('tag', 16) : icon('forum', 16),
                            title: shownChannel(c, this.jid),
                            ...(text ? {} : { sub: lacks.length ? needsAppText(lacks) : t('Later') }),
                            disabled: !text,
                            onOpen: () => this.#open(c),
                            end: html`${clearMark(text && this.#clear(c))}${manage && text
                                ? html`<button
                                      type="button"
                                      class="head-button access"
                                      title=${t('Who can see and write')}
                                      aria-label=${`${t('Who can see and write')}: ${shownChannel(c, this.jid)}`}
                                      @click=${() => this.store.ui.open('mux-access', { acc: this.acc, jid: roomOf(this.jid), channel: c.jid, name: shownChannel(c, this.jid) })}
                                  >
                                      ${icon('lock', 16)}
                                  </button>`
                                : nothing}${text ? this.#more(c) : nothing}`,
                        });
                    })}`,
                )}
            </ul>
        </section>`;
    }

    /**
     * A channel's menu: "Show in chat list", a row of its own there (kept in
     * the room's bookmark, every device the same); a voice channel's chat on
     * or off for those who manage channels (mux-voice-0 §12). The lobby is
     * the room's row already and has none.
     */
    #more(c: MuxChannel) {
        if (roomOf(c.jid).toLowerCase() === roomOf(this.jid).toLowerCase()) return nothing;
        const name = c.name || c.jid;
        return html`<button
            type="button"
            class="head-button channel-more"
            title=${t('More')}
            aria-label=${`${t('More')}: ${name}`}
            aria-haspopup="menu"
            @click=${(e: MouseEvent) => {
                const m = mux(this.store);
                const on = m.listed(this.acc, this.jid).includes(roomOf(c.jid).toLowerCase());
                const chat = c.kind === 'voice' ? voiceChatToggle(this.store, this.acc, roomOf(this.jid).toLowerCase(), c.jid) : null;
                this.store.ui.menu({
                    ...below(e.currentTarget as Element, { end: true }),
                    title: name,
                    items: [
                        {
                            label: t('Show in chat list'),
                            icon: 'list',
                            checked: on,
                            toggle: true,
                            run: () => void m.setListed(this.acc, this.jid, c.jid, !on),
                        },
                        ...(chat ? [chat] : []),
                    ],
                });
            }}
        >
            ${icon('moreHoriz', 16)}
        </button>`;
    }

    /** A channel picked: the page goes at once and the channel opens, joined first when it is not. */
    #open(c: MuxChannel) {
        this.close();
        void mux(this.store).openChannel(this.acc, c.jid);
    }

    async #join() {
        this.joining = true;
        this.error = '';
        const r = await mux(this.store).join(this.acc, this.jid);
        this.joining = false;
        if (!r.ok && !r.knocked) this.error = r.error;
    }

    /** An owner's way out: the room and its channels gone for everyone (mux destroy). */
    async #destroy(name: string) {
        const ok = await this.store.ui.confirm({
            title: t('Delete room'),
            text: t('Delete {room} and all its channels for everyone?', { room: name }),
            confirm: t('Delete'),
            danger: true,
        });
        if (ok && !(await mux(this.store).destroy(this.acc, this.jid))) this.close();
    }

    async #leave(name: string) {
        const ok = await this.store.ui.confirm({
            title: t('Leave room'),
            text: t('Leave {room} and all its channels?', { room: name }),
            confirm: t('Leave'),
            danger: true,
        });
        if (ok && !(await mux(this.store).leave(this.acc, this.jid))) this.close();
    }
}

/** The room's own settings: name, description, listed or not, how one joins. */
@customElement('aim-mux-settings')
export class AimMuxSettings extends LitElement {
    static override styles = [sharedStyles, formStyles, addressStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private name = '';
    @state() private description = '';
    @state() private listed = false;
    @state() private model: MuxJoinModel = 'invite';
    @state() private guests = false;
    @state() private saving = false;

    /** The fields the person has changed: the room's info, arriving later, leaves them be. */
    #touched = new Set<'name' | 'description' | 'listed' | 'model' | 'guests'>();

    override connectedCallback() {
        super.connectedCallback();
        // Opened before the room's info is in, the fields fill in when it arrives (issue #253, K15).
        this.#off = mux(this.store).subscribe(() => {
            this.#seed();
            this.requestUpdate();
        });
        this.#seed();
    }

    /** The room's info copied into every field the person has not touched. */
    #seed() {
        const r = mux(this.store).room(this.acc, this.jid);
        const kept = this.#touched;
        if (!kept.has('guests')) this.guests = r?.guests === true;
        if (!kept.has('name')) this.name = r?.name ?? '';
        if (!kept.has('description')) this.description = r?.description ?? '';
        if (!kept.has('listed')) this.listed = !!r?.public;
        if (!kept.has('model')) this.model = (JOIN_MODELS as readonly string[]).includes(r?.join_model ?? '') ? (r!.join_model as MuxJoinModel) : 'invite';
    }

    #off: () => void = () => undefined;

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off();
    }

    override render() {
        const m = mux(this.store);
        const room = roomOf(this.jid).toLowerCase();
        // Unknown permissions are no refusal: the room page opened this for a holder.
        const can = (p: string) => m.can(this.acc, room, p) !== false;
        // Who holds manage-channels alone sees the default notifications, not the room's own fields.
        const roomFields = can('manage-room');
        const defaults = m.hasDefaults(this.acc, room) && (roomFields || can('manage-channels'));
        return html`<aim-sheet data-sheet="mux-settings" heading=${t('Room settings')}>
            ${roomFields ? this.#form() : nothing}
            ${defaults ? html`<aim-mux-defaults .store=${this.store} .acc=${this.acc} .room=${room}></aim-mux-defaults>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.close()}>${roomFields ? t('Cancel') : t('Close')}</button>
            ${roomFields
                ? html`<button slot="actions" type="submit" form="mux-settings" class="btn save" ?disabled=${this.saving || !this.name.trim()}>${t('Save')}</button>`
                : nothing}
        </aim-sheet>`;
    }

    #form() {
        return html`<form id="mux-settings" @submit=${this.#save}>
                <label class="field"
                    ><span>${t('Name')}</span>
                    <input type="text" class="name" maxlength="100" .value=${this.name} @input=${(e: Event) => {
                        this.#touched.add('name');
                        this.name = (e.target as HTMLInputElement).value;
                    }}
                /></label>
                <label class="field"
                    ><span>${t('Description')}</span>
                    <input
                        type="text"
                        class="description"
                        maxlength="1000"
                        placeholder=${t('optional')}
                        .value=${this.description}
                        @input=${(e: Event) => {
                            this.#touched.add('description');
                            this.description = (e.target as HTMLInputElement).value;
                        }}
                /></label>
                <label class="field"
                    ><span>${t('Who can join')}</span>
                    <select
                        class="join-model"
                        @change=${(e: Event) => {
                            this.#touched.add('model');
                            this.model = (e.target as HTMLSelectElement).value as MuxJoinModel;
                        }}
                    >
                        ${JOIN_MODELS.map((m) => html`<option value=${m} ?selected=${m === this.model}>${joinModelLabel(m)}</option>`)}
                    </select></label
                >
                <label class="tick"
                    ><input
                        type="checkbox"
                        class="listed"
                        .checked=${this.listed}
                        @change=${(e: Event) => {
                            this.#touched.add('listed');
                            this.listed = (e.target as HTMLInputElement).checked;
                        }}
                    />${t(
                        'Listed on the server',
                    )}</label
                >
                ${mux(this.store).policyOf(this.acc, this.jid)?.anonymous_users
                    ? html`<label class="tick"
                          ><input
                              type="checkbox"
                              class="guests"
                              .checked=${this.guests}
                              @change=${(e: Event) => {
                                  this.#touched.add('guests');
                                  this.guests = (e.target as HTMLInputElement).checked;
                              }}
                          />${t(
                              'Guests can join',
                          )}</label
                      >`
                    : nothing}
            </form>`;
    }

    #save = async (e: Event) => {
        e.preventDefault();
        if (this.saving || !this.name.trim()) return;
        this.saving = true;
        const r = mux(this.store).room(this.acc, this.jid);
        const fields: Parameters<ReturnType<typeof mux>['update']>[2] = {};
        if (this.name.trim() !== (r?.name ?? '')) fields.name = this.name.trim();
        if (this.description.trim() !== (r?.description ?? '')) fields.description = this.description.trim();
        if (this.listed !== !!r?.public) fields.public = this.listed;
        if (this.model !== (r?.join_model ?? '')) fields.join_model = this.model;
        if (this.guests !== (r?.guests === true)) fields.guests = this.guests;
        const why = Object.keys(fields).length ? await mux(this.store).update(this.acc, this.jid, fields) : '';
        this.saving = false;
        if (!why) this.close();
    };
}

/** The longest slug the service takes: its policy's `slug-max-length`, else 32. */
export function slugMax(policy: { slug_max_length?: number } | undefined): number {
    const n = Number(policy?.slug_max_length);
    return Number.isInteger(n) && n > 0 ? n : SLUG_MAX;
}

/** What is wrong with a typed address: '' for a slug, or empty (the service picks one). */
export function slugProblem(slug: string, max: number): string {
    if (!slug || isSlug(slug, max)) return '';
    return slug.length > max ? t('At most {n} characters', { n: max }) : t('Letters, digits, - and _ only');
}

export function refusalText(kind: 'taken' | 'malformed'): string {
    return kind === 'taken' ? t('This address is taken') : t('Letters, digits, - and _ only');
}

/**
 * The address field of a new room or channel: the slug between what the
 * service puts around it (`<room>.` for a channel, `@<service>`), its
 * problem under it, else a hint.
 */
export function addressField(o: { slug: string; prefix?: string; domain: string; max: number; error: string; hint: string; onInput: (value: string) => void }): TemplateResult {
    return html`<label class="field address"
        ><span>${t('Address')}</span>
        <span class="address-row" dir="ltr">
            ${o.prefix ? html`<span class="affix">${o.prefix}</span>` : nothing}
            <input
                type="text"
                class="slug"
                maxlength=${o.max}
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                inputmode="url"
                aria-invalid=${o.error ? 'true' : 'false'}
                .value=${o.slug}
                @input=${(e: Event) => o.onInput((e.target as HTMLInputElement).value)}
            />
            <span class="affix">@${o.domain}</span>
        </span>
        ${o.error ? html`<span class="field-error" role="alert">${o.error}</span>` : o.hint ? html`<span class="hint">${o.hint}</span>` : nothing}
    </label>`;
}

/**
 * A new channel in the room: its name, its address, a category if wanted,
 * text or voice, and -- where the service and this device have Megolm --
 * its encryption, OMEMO (the default, read by other XMPP apps) or Megolm
 * (megolm-0 §5.2: keys to each device, Megolm voice; the service takes
 * Megolm for text and voice channels, a stage being a voice one), fixed
 * at creation. A text channel can be made without any where the service
 * makes such channels (mux-0 §6.3): the Encryption switch, on each time.
 * A stage is not a third kind here (the owner, 2026-12-03,
 * for 0.9.2): it is a voice channel's setting, its Stage toggle in the
 * channel's menu (views/mux-channel-menus.ts).
 */
@customElement('aim-mux-channel-new')
export class AimMuxChannelNew extends LitElement {
    static override styles = [sharedStyles, formStyles, addressStyles, switchStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private name = '';
    /** The category the channel goes under: one's "+" on the room's page names it. */
    @property({ type: String }) category = '';
    /** The channel's address, `<room>.<slug>@<service>`; made from the name until edited. */
    @state() private slug = '';
    @state() private slugEdited = false;
    @state() private slugError = '';
    @state() private error = '';
    @state() private saving = false;
    @state() private kind: 'text' | 'voice' = 'text';
    @state() private mode: 'omemo' | 'megolm' = 'omemo';
    /** Turned off: a text channel without encryption, for good. Never remembered. */
    @state() private encrypted = true;
    /** The channel was made, but not as asked: what it is, in place of the form. */
    @state() private made = '';
    #off: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        // Whether Megolm is offered comes after the sheet does (the service's disco#info, own_keys).
        this.#off = megolmChannels(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
    }

    #max(): number {
        return slugMax(mux(this.store).policyOf(this.acc, this.jid));
    }

    /** Text or voice, and the encryption where Megolm is offered. */
    #choices() {
        const megolm = megolmChannels(this.store).modeOffered(this.acc, this.jid) === true;
        // Once turned off it stays in sight, so what is asked for never changes unseen.
        const clear = this.kind === 'text' && this.mode === 'omemo' && (!this.encrypted || megolmChannels(this.store).clearOffered(this.acc, this.jid) === true);
        const radio = <T extends string>(name: string, value: T, now: T, set: (v: T) => void, label: string, sub = '') =>
            html`<label class="choice"
                ><input type="radio" name=${name} value=${value} .checked=${now === value} ?disabled=${name === 'mode' && !this.encrypted} @change=${() => set(value)} /><span
                    >${label}${sub ? html`<span class="hint">${sub}</span>` : nothing}</span
                ></label
            >`;
        const voice = buildProtocols(this.store).has('livekit');
        return html`${voice
                ? html`<div class="presets kind" role="radiogroup" aria-label=${t('Channel')}>
                      ${radio('kind', 'text', this.kind, (v) => (this.kind = v), t('Text channel'))}
                      ${radio('kind', 'voice', this.kind, (v) => {
                          this.kind = v;
                          this.encrypted = true;
                      }, t('Voice channel'))}
                  </div>`
                : nothing}
            ${megolm
                ? html`<div class="presets mode" role="radiogroup" aria-label=${t('Encryption')}>
                      ${radio('mode', 'omemo', this.mode, (v) => (this.mode = v), t('OMEMO'), t('Works with other XMPP apps'))}
                      ${radio('mode', 'megolm', this.mode, (v) => (this.mode = v), t('Megolm'), t('Keys go to each member device; only apps with Megolm can write or join voice'))}
                  </div>`
                : nothing}
            ${clear
                ? html`<label class="encryption"
                      ><span>${t('Encryption')}</span
                      ><input
                          type="checkbox"
                          role="switch"
                          class="switch"
                          .checked=${this.encrypted}
                          @change=${(e: Event) => (this.encrypted = (e.target as HTMLInputElement).checked)}
                  /></label>`
                : nothing}
            ${!this.encrypted
                ? html`<p class="fixed clear" role="status">${icon('lockOpen', 16)}<span>${t("The server and everyone let in can read it. Can't be changed later.")}</span></p>`
                : megolm
                  ? html`<p class="fixed">${t("Can't be changed later.")}</p>`
                  : nothing}`;
    }

    override render() {
        const [local = '', domain = ''] = this.jid.toLowerCase().split('@');
        if (this.made) {
            return html`<aim-sheet data-sheet="mux-channel-new" heading=${t('New channel')}>
                <p class="made" role="alert">${this.made}</p>
                <button slot="actions" type="button" class="btn" @click=${() => this.close()}>${t('Close')}</button>
            </aim-sheet>`;
        }
        return html`<aim-sheet data-sheet="mux-channel-new" heading=${t('New channel')}>
            <form id="mux-channel-new" @submit=${this.#save}>
                <label class="field"
                    ><span>${t('Name')}</span>
                    <input type="text" class="name" maxlength="100" autocomplete="off" .value=${this.name} @input=${this.#name}
                /></label>
                ${addressField({
                    slug: this.slug,
                    prefix: `${local}.`,
                    domain,
                    max: this.#max(),
                    error: this.slugError,
                    hint: '',
                    onInput: this.#slug,
                })}
                <label class="field"
                    ><span>${t('Category')}</span>
                    <input
                        type="text"
                        class="category"
                        maxlength="100"
                        autocomplete="off"
                        placeholder=${t('optional')}
                        .value=${this.category}
                        @input=${(e: Event) => (this.category = (e.target as HTMLInputElement).value)}
                /></label>
                ${this.#choices()}
            </form>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.close()}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="mux-channel-new" class="btn create" ?disabled=${this.saving || !this.name.trim() || !!this.slugError}>
                ${t('Create')}
            </button>
        </aim-sheet>`;
    }

    #name = (e: Event) => {
        this.name = (e.target as HTMLInputElement).value;
        if (this.slugEdited) return;
        this.slug = slugOf(this.name, this.#max());
        this.slugError = '';
    };

    #slug = (value: string) => {
        this.slug = value;
        this.slugEdited = value !== '';
        this.slugError = slugProblem(value, this.#max());
    };

    #save = async (e: Event) => {
        e.preventDefault();
        if (this.saving || !this.name.trim() || this.slugError) return;
        this.saving = true;
        this.error = '';
        try {
            const megolm = this.mode === 'megolm' && megolmChannels(this.store).modeOffered(this.acc, this.jid) === true;
            await mux(this.store).createChannel(this.acc, this.jid, {
                name: this.name.trim(),
                ...(this.slug ? { slug: this.slug } : {}),
                ...(this.category.trim() ? { category: this.category.trim() } : {}),
                ...(this.kind === 'voice' ? { kind: 'voice' } : {}),
                ...(megolm ? { requires: [MEGOLM_NS] } : {}),
                ...(this.encrypted ? {} : { clear: true }),
            });
            this.close();
        } catch (err) {
            if (err instanceof ChannelMadeOtherwise) {
                this.made = err.encrypted ? t('The channel was made, but it is encrypted.') : t("The channel was made, but the server didn't say whether it is encrypted.");
                return;
            }
            const why = rawReason(err);
            const kind = addressRefusal(why, errorCondition(err));
            // A service without such channels refuses one as bad-request (libtacky's ClearRefused).
            if (clearRefusal(why) || (!this.encrypted && errorCondition(err) === 'bad-request')) this.error = t('This server has no unencrypted channels');
            else if (kind) this.slugError = refusalText(kind);
            else this.error = reason(err);
        } finally {
            this.saving = false;
        }
    };
}

/**
 * Who may see and write in one channel, as one of four presets over the
 * channel's overwrites (mux-perm-0 §6): open, announcements, one hat's
 * wearers, private. What another client set that is none of them reads
 * "Custom" and is replaced only when a preset is picked.
 */
@customElement('aim-mux-access')
export class AimMuxAccess extends LitElement {
    static override styles = [sharedStyles, formStyles, addressStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The room's JID. */
    @property({ type: String }) jid = '';
    @property({ type: String }) channel = '';
    @property({ type: String }) channelName = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private have: MuxOverwrites | null = null;
    @state() private picked: MuxPreset | 'custom' = 'custom';
    @state() private hat = '';
    @state() private error = '';
    @state() private saving = false;
    /** The preset read: Save waits for another. */
    #was: { preset: MuxPreset | 'custom'; hat: string } = { preset: 'custom', hat: '' };
    #off: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.requestUpdate();
        const offs = [roomHats(this.store).subscribe(bump), omemoRooms(this.store).subscribe(bump), mux(this.store).subscribe(bump)];
        this.#off = () => offs.forEach((f) => f());
        void this.#read();
        void mux(this.store).refreshGuestJids(this.acc, this.channel);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
    }

    async #read() {
        try {
            this.have = await mux(this.store).overwrites(this.acc, this.channel);
            const p = presetOf(this.have.overwrites);
            this.picked = p.preset;
            this.hat = p.hat ?? '';
            this.#was = { preset: p.preset, hat: p.hat ?? '' };
        } catch (err) {
            this.error = errorText(err);
        }
    }

    override render() {
        const hats = (roomHats(this.store).defined(this.acc, this.jid) ?? []).filter((h) => !h.uri.startsWith('https://ns.another.im/mux/hat/'));
        return html`<aim-sheet data-sheet="mux-access" heading=${this.channelName || t('Channel')}>
            <p class="caption">${t('Who can see and write')}</p>
            ${this.have === null && !this.error
                ? html`<p class="caption">${t('Loading…')}</p>`
                : html`<div class="presets" role="radiogroup" aria-label=${t('Who can see and write')}>
                      ${PRESETS.map(
                          (p) => html`<label
                              ><input
                                  type="radio"
                                  name="preset"
                                  value=${p}
                                  .checked=${this.picked === p}
                                  ?disabled=${p === 'hats' && !hats.length}
                                  @change=${() => {
                                      this.picked = p;
                                      if (p === 'hats' && !this.hat) this.hat = hats[0]?.uri ?? '';
                                  }}
                              />${presetLabel(p)}</label
                          >`,
                      )}
                      ${this.picked === 'custom' ? html`<label><input type="radio" name="preset" value="custom" checked disabled />${presetLabel('custom')}</label>` : nothing}
                  </div>
                  ${this.picked === 'hats'
                      ? html`<label class="field"
                            ><span>${t('Hat')}</span>
                            <select class="hat" @change=${(e: Event) => (this.hat = (e.target as HTMLSelectElement).value)}>
                                ${hats.map((h) => html`<option value=${h.uri} ?selected=${h.uri === this.hat}>${h.title}</option>`)}
                            </select></label
                        >`
                      : nothing}`}
            ${this.#encryption()}
            ${guestJidsLine(this.store, this.acc, this.channel)}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.close()}>${t('Cancel')}</button>
            <button
                slot="actions"
                type="button"
                class="btn save"
                ?disabled=${this.saving ||
                !this.have ||
                this.picked === 'custom' ||
                (this.picked === 'hats' && !this.hat) ||
                (this.picked === this.#was.preset && (this.picked !== 'hats' || this.hat === this.#was.hat))}
                @click=${() => void this.#save()}
            >
                ${t('Save')}
            </button>
        </aim-sheet>`;
    }

    /**
     * The channel's encryption, fixed when it was made: OMEMO (the
     * default), or Megolm (megolm-0 §5.2), with nothing to switch; a
     * Megolm channel says how often its key changes (its item's rotation
     * periods). An OMEMO channel says so only as libtacky's room status
     * has it: nothing until known, "Not end-to-end encrypted" while it
     * does not encrypt there.
     */
    #encryption() {
        if (this.channel.toLowerCase() === this.jid.toLowerCase()) return nothing;
        const ch = mux(this.store).channel(this.acc, this.jid, this.channel);
        const megolm = megolmMode(ch);
        const room = megolm ? null : omemoRooms(this.store).get(this.acc, this.channel);
        const clear = ch?.encryption === 'none';
        if (room && !room.known && !clear) return nothing;
        const on = megolm || (!clear && !!room?.enabled);
        return html`<p class="${megolm ? 'megolm-on' : on ? 'omemo-on' : 'omemo-off'}" style="display:flex;align-items:center;gap:6px;color:var(--text-dim)">
                ${megolm ? megolmGlyph(16) : icon(on ? 'lock' : 'lockOpen', 16)}${megolm ? t('Encrypted with Megolm') : on ? t('Encrypted with OMEMO') : t('Not end-to-end encrypted')}
            </p>
            ${megolm ? html`<p class="caption rotation" style="color:var(--text-dim);margin-top:0">${megolmRotationText(ch)}</p>` : nothing}`;
    }

    async #save() {
        if (!this.have || this.picked === 'custom') return;
        this.saving = true;
        const why = await mux(this.store).setPreset(this.acc, this.channel, this.have, this.picked, this.hat);
        this.saving = false;
        if (!why) this.close();
        else this.error = why;
    }
}

/**
 * For whoever manages a channel: one line when its guests with an account
 * see the members' real addresses there (the #channel form's `guest-jids`,
 * mux-0 §6, §8.1), nothing otherwise.
 */
export function guestJidsLine(store: Store, acc: string, channel: string): TemplateResult | typeof nothing {
    if (!mux(store).guestJids(acc, channel)) return nothing;
    return html`<p class="caption guest-jids" style="color:var(--text-dim)">${t("Guests can see members' addresses here")}</p>`;
}

const EXPIRY: Array<[number, () => string]> = [
    [3_600, () => t('1 hour')],
    [86_400, () => t('1 day')],
    [604_800, () => t('7 days')],
    [2_592_000, () => t('30 days')],
];
const USES = [0, 1, 5, 25];
/** The Expires choice with no term of ours: the service's longest, or ten years where it has no bound. */
export const LONGEST = -1;
const TEN_YEARS = 315_360_000;

/** The Expires choices a policy allows: the terms under its longest, then the longest itself ("Never" where it has none). */
export function expiryChoices(maxLife: number): Array<[number, () => string]> {
    const fixed = EXPIRY.filter(([sec]) => !maxLife || sec < maxLife);
    return [...fixed, [LONGEST, maxLife ? () => t('Longest allowed') : () => t('Never')]];
}

/** The lifetime in seconds a choice asks for. */
export function lifetimeOf(choice: number, maxLife: number): number {
    return choice === LONGEST ? maxLife || TEN_YEARS : choice;
}

/**
 * An invite link (XEP-0488 with the room's extension): how long, how many
 * uses, into the whole room or one channel, as a member or (an owner's)
 * as an admin, and a label to know it by; then the link to share -- the
 * room's xmpp: URI with its token -- with its code, and, where guests can
 * use it (Mux.guestLink: the room, on any server, takes guests, its
 * service has anonymous logins and names the web app taking them, its
 * policy's `web`), the same token as a browser link to that web app's
 * guest page. The links made
 * before are listed under the form, each revocable.
 *
 * With `service` and no `jid` it is Invite a guest (the New chat menu): a
 * meeting is made on that service (template `meeting`), then its link.
 */
@customElement('aim-mux-invite')
export class AimMuxInvite extends LitElement {
    static override styles = [sharedStyles, formStyles, addressStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    /** Invite a guest: the service the meeting is made on. */
    @property({ type: String }) service = '';
    /** Invite to voice: the room's voice channel the link lands in (`;voice=`), guests' browser link first. */
    @property({ type: String }) voice = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private expire = 604_800;
    @state() private uses = 0;
    @state() private scope = '';
    @state() private admin = false;
    @state() private label = '';
    @state() private name = '';
    @state() private made: MuxInvite | null = null;
    /** Which link the code, Share… and Copy link carry where both are offered: a room's XMPP one first, a guest's browser one first. */
    @state() private which: 'web' | 'xmpp' = 'xmpp';
    @state() private error = '';
    @state() private saving = false;
    @state() private links: MuxInvite[] | null = null;
    #revoking = new Set<string>();
    #offMux: (() => void) | null = null;

    get #guest(): boolean {
        return !!this.service && !this.jid;
    }

    override connectedCallback() {
        super.connectedCallback();
        if (this.#guest) {
            this.name = t('Meeting');
            this.which = 'web';
            // A guest's link: no use limit (a guest's reload is a new anonymous JID), a day's life, unless changed.
            this.uses = 0;
            this.expire = 86_400;
        } else {
            if (this.voice) {
                // Into a voice channel: the browser link first, a day, no limit (one link for a call's guests).
                this.which = 'web';
                this.uses = 0;
                this.expire = 86_400;
            }
            void this.#loadLinks();
            // The room's service, read now where it is another server's
            // (Mux.serviceOf): its policy names the guests' web app.
            mux(this.store).serviceOf(this.acc, roomOf(this.jid).split('@')[1] ?? '');
        }
        // Drawn again as the services answer (a service of another server comes later).
        this.#offMux = mux(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offMux?.();
        this.#offMux = null;
    }

    override render() {
        if (this.made) return this.#share(this.made);
        const m = mux(this.store);
        const owner = !this.#guest && !!m.room(this.acc, this.jid)?.owner;
        // What the service's policy allows (mux-policy-0), so it is not refused after the asking.
        const policy = this.#guest ? m.services(this.acc)?.find((x) => x.jid.toLowerCase() === this.service.toLowerCase())?.policy : m.policyOf(this.acc, this.jid);
        const maxLife = policy?.invite_max_lifetime ?? 0;
        const maxUses = policy?.invite_max_uses ?? 0;
        const expiries = expiryChoices(maxLife);
        const uses = USES.filter((n) => !maxUses || (n > 0 && n <= maxUses));
        if (!uses.length) uses.push(1);
        // What the policy allows of the choices (no state set while drawing): a week where offered, else the longest; the first of the uses.
        const expire = this.#expireIn(expiries);
        const use = this.#use(uses);
        const text = this.#guest || this.voice ? [] : (m.channels(this.acc, this.jid) ?? []).filter((c) => (c.kind ?? 'text') === 'text' && roomOf(c.jid).toLowerCase() !== roomOf(this.jid).toLowerCase());
        return html`<aim-sheet data-sheet=${this.#guest ? 'guest-invite' : 'mux-invite'} heading=${this.#heading()}>
            ${this.voice ? html`<p class="caption voice-note">${icon('volumeUp', 16)}${t('Lands in {channel}', { channel: this.#voiceName() })}</p>` : nothing}
            <form id="mux-invite" @submit=${this.#make}>
                ${this.#guest
                    ? html`<label class="field"
                          ><span>${t('Name')}</span>
                          <input type="text" class="name" maxlength="100" .value=${this.name} @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)}
                      /></label>`
                    : nothing}
                <label class="field"
                    ><span>${t('Expires after')}</span>
                    <select class="expire" @change=${(e: Event) => (this.expire = Number((e.target as HTMLSelectElement).value))}>
                        ${expiries.map(([s, l]) => html`<option value=${s} ?selected=${s === expire}>${l()}</option>`)}
                    </select></label
                >
                <label class="field"
                    ><span>${t('Uses')}</span>
                    <select class="uses" @change=${(e: Event) => (this.uses = Number((e.target as HTMLSelectElement).value))}>
                        ${uses.map((n) => html`<option value=${n} ?selected=${n === use}>${n ? String(n) : t('No limit')}</option>`)}
                    </select></label
                >
                ${text.length
                    ? html`<label class="field"
                          ><span>${t('Opens')}</span>
                          <select class="scope" @change=${(e: Event) => (this.scope = (e.target as HTMLSelectElement).value)}>
                              <option value="" ?selected=${!this.scope}>${t('The whole room')}</option>
                              ${text.map((c) => html`<option value=${c.jid} ?selected=${c.jid === this.scope}>${c.name || c.jid}</option>`)}
                          </select></label
                      >`
                    : nothing}
                ${owner
                    ? html`<label class="tick"
                          ><input type="checkbox" class="admin" .checked=${this.admin} @change=${(e: Event) => (this.admin = (e.target as HTMLInputElement).checked)} />${t('Joins as an admin')}</label
                      >`
                    : nothing}
                <label class="field"
                    ><span>${t('Label')}</span>
                    <input
                        type="text"
                        class="label"
                        maxlength="64"
                        autocomplete="off"
                        placeholder=${t('optional')}
                        .value=${this.label}
                        @input=${(e: Event) => (this.label = (e.target as HTMLInputElement).value)}
                /></label>
            </form>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing} ${this.#guest ? nothing : this.#linksList()}
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.close()}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="mux-invite" class="btn make" ?disabled=${this.saving || (this.#guest && !this.name.trim())}>
                ${t('Make link')}
            </button>
        </aim-sheet>`;
    }

    #heading(): string {
        return this.#guest ? t('Invite a guest') : this.voice ? t('Invite to voice') : t('Invite link');
    }

    #voiceName(): string {
        const v = this.voice.toLowerCase();
        return mux(this.store).channel(this.acc, roomOf(this.jid), v)?.name || v.split('@')[0]!.split('.').pop()!;
    }

    #expireIn(expiries: Array<[number, () => string]>): number {
        return expiries.some(([sec]) => sec === this.expire) ? this.expire : (expiries.find(([sec]) => sec === 604_800)?.[0] ?? LONGEST);
    }

    #choices(policy: { invite_max_lifetime?: number; invite_max_uses?: number } | undefined): { expire: number; uses: number } {
        const maxUses = policy?.invite_max_uses ?? 0;
        const uses = USES.filter((n) => !maxUses || (n > 0 && n <= maxUses));
        return { expire: this.#expireIn(expiryChoices(policy?.invite_max_lifetime ?? 0)), uses: this.#use(uses) };
    }

    /** The uses chosen, where the policy offers them; else the first, but a guest's (or a voice link's) "no limit" under a bound the most allowed. */
    #use(uses: number[]): number {
        if (uses.includes(this.uses)) return this.uses;
        return ((this.#guest || this.voice) && !this.uses ? uses.at(-1) : uses[0]) ?? 1;
    }

    override updated() {
        // The choices the policy left, shown chosen whatever the options were before it was read.
        if (this.made) return;
        const m = mux(this.store);
        const policy = this.#guest ? m.services(this.acc)?.find((x) => x.jid.toLowerCase() === this.service.toLowerCase())?.policy : m.policyOf(this.acc, this.jid);
        const chosen = this.#choices(policy);
        const root = this.renderRoot as ShadowRoot;
        const expire = root.querySelector<HTMLSelectElement>('select.expire');
        const uses = root.querySelector<HTMLSelectElement>('select.uses');
        if (expire && expire.value !== String(chosen.expire)) expire.value = String(chosen.expire);
        if (uses && uses.value !== String(chosen.uses)) uses.value = String(chosen.uses);
    }

    /** The links made before (ours; an admin's: all), live ones, each with Revoke. */
    #linksList() {
        const now = Date.now() * 1000;
        // A listed link's `counter` is the uses it has left, so uses_left (absent: no count) says what is spent.
        const live = (this.links ?? []).filter((x) => x.id && !x.revoked && (!x.expire || x.expire > now) && x.uses_left !== 0);
        if (!live.length) return nothing;
        return html`<section class="links">
            <div class="cat">${t('Active links')}</div>
            <ul class="channels">
                ${live.map(
                    (x) => html`<li class="invite-row" data-id=${x.id!}>
                        <span class="two"
                            ><span class="l1">${x.label || t('Link')}</span
                            ><span class="l2"
                                >${x.uses_left !== undefined
                                    ? t('{n} of {m} used', { n: x.uses ?? 0, m: (x.uses ?? 0) + x.uses_left })
                                    : tn('{n} use', '{n} uses', x.uses ?? 0, { n: x.uses ?? 0 })}${x.expire ? html` · ${t('until {when}', { when: readAt(x.expire) })}` : nothing}</span
                            ></span
                        >
                        <button type="button" class="btn btn--quiet revoke" ?disabled=${this.#revoking.has(x.id!)} @click=${() => void this.#revoke(x.id!)}>${t('Revoke')}</button>
                    </li>`,
                )}
            </ul>
        </section>`;
    }

    async #loadLinks() {
        try {
            this.links = await mux(this.store).invites(this.acc, this.jid);
        } catch {
            this.links = [];
        }
    }

    async #revoke(id: string) {
        this.#revoking.add(id);
        this.requestUpdate();
        const why = await mux(this.store).revokeInvite(this.acc, this.jid, id);
        this.#revoking.delete(id);
        if (why) this.error = why;
        else this.links = (this.links ?? []).filter((x) => x.id !== id);
    }

    #share(inv: MuxInvite) {
        const room = this.#guest ? this.#room : this.jid;
        // Into a voice channel: both links name it (`;voice=`).
        const uri = withVoice(inv.uri ?? '', this.voice);
        // The same token as the guest page's browser link, where guests can use one; '' otherwise (a classic MUC never gets here).
        const web = mux(this.store).guestLink(this.acc, roomOf(room), inv.token ?? '', this.voice);
        const which = web && this.which === 'web' ? 'web' : 'xmpp';
        const link = which === 'web' ? web : uri;
        const share = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
        const pick = (w: 'web' | 'xmpp') => () => (this.which = w);
        return html`<aim-sheet data-sheet="mux-invite-share" heading=${this.#heading()}>
            ${this.voice ? html`<p class="caption voice-note">${icon('volumeUp', 16)}${t('Lands in {channel}', { channel: this.#voiceName() })}</p>` : nothing}
            ${web
                ? html`<div class="segmented which" role="radiogroup" aria-label=${t('Link')}>
                      <button type="button" role="radio" class="web ${which === 'web' ? 'on' : ''}" aria-checked=${which === 'web'} @click=${pick('web')}>${t('Browser')}</button>
                      <button type="button" role="radio" class="xmpp ${which === 'xmpp' ? 'on' : ''}" aria-checked=${which === 'xmpp'} @click=${pick('xmpp')}>${t('XMPP app')}</button>
                  </div>`
                : nothing}
            <div class="qr">${link ? html`<aim-qr-code .value=${link}></aim-qr-code>` : nothing}</div>
            <label class="field"
                ><span>${which === 'web' ? t('Guest link') : t('Link')}</span>
                <input type="text" class="link ${which === 'web' ? 'web' : 'uri'}" readonly .value=${link}
            /></label>
            ${which === 'web' ? html`<p class="caption guest-note">${t('Opens in a browser. No account needed.')}</p>` : nothing}
            ${inv.expire ? html`<p class="caption expires">${t('Expires {when}', { when: readAt(inv.expire) })}</p>` : nothing}
            ${share && link
                ? html`<button
                      slot="actions"
                      type="button"
                      class="btn btn--quiet share"
                      @click=${() => void navigator.share(which === 'web' ? { url: link } : { text: link }).catch(() => undefined)}
                  >
                      ${t('Share…')}
                  </button>`
                : nothing}
            <button slot="actions" type="button" class="btn copy" ?disabled=${!link} @click=${() => this.store.ui.copy(link, t('Link copied'))}>${t('Copy link')}</button>
        </aim-sheet>`;
    }

    /** The meeting Invite a guest made. */
    #room = '';

    #make = async (e: Event) => {
        e.preventDefault();
        if (this.saving) return;
        this.saving = true;
        this.error = '';
        const m = mux(this.store);
        const room = this.#guest ? this.#room : this.jid;
        const policy = this.#guest ? m.services(this.acc)?.find((x) => x.jid.toLowerCase() === this.service.toLowerCase())?.policy : m.policyOf(this.acc, room);
        const chosen = this.#choices(policy);
        const opts = {
            expire: lifetimeOf(chosen.expire, policy?.invite_max_lifetime ?? 0),
            uses: chosen.uses,
            ...(this.scope ? { channel: this.scope } : {}),
            ...(this.admin ? { grant: 'admin' as const } : {}),
            ...(this.label.trim() ? { label: this.label.trim() } : {}),
        };
        try {
            if (!this.#guest) {
                this.made = await m.invite(this.acc, room, opts);
                return;
            }
            // Made once: a second Make link (after a refused invite) makes the link alone.
            let first: MuxInvite | null = null;
            if (!this.#room) {
                const made = await m.createMeeting(this.acc, this.service, this.name.trim());
                this.#room = made.room;
                first = made.invite;
            }
            // The meeting's own link (no bound on uses, the longest life) is the one asked for, or it goes for a personal one.
            const longest = chosen.expire === LONGEST && !chosen.uses && !opts.label;
            if (first && longest) this.made = first;
            else {
                this.made = await m.invite(this.acc, this.#room, opts);
                if (first?.token) void m.revokeInvite(this.acc, this.#room, { token: first.token });
            }
            // The chat with the guest: the meeting's lobby, open behind the sheet.
            void m.openChannel(this.acc, this.#room);
        } catch (err) {
            this.error = errorText(err);
        } finally {
            this.saving = false;
        }
    };
}

/**
 * Invite a guest (the New chat menu, lane GL2): where the account may make
 * a meeting whose guests can sign in from a browser (Mux.guestService); not
 * offered otherwise, the xmpp: links of New room and a room's page staying.
 */
contribute('compose', 122, (_ctx, store) => {
    const acc = store.state.activeAccount;
    const service = acc ? mux(store).guestService(acc) : '';
    if (!service) return [];
    return [{ label: t('Invite a guest…'), icon: 'link', run: () => store.ui.open('guest-invite', { acc, service }) }];
});

/**
 * The card on a channel's details page: the room it belongs to, opening
 * the room's page (muc-details.ts). Nothing for any other room.
 */
export function muxRoomCard(store: Store, acc: string, chat: ChatEntry | undefined): TemplateResult | typeof nothing {
    if (!chat?.mux_room) return nothing;
    const room = roomOf(chat.mux_room).toLowerCase();
    const m = mux(store);
    // Its facts asked for, so the name is the room's once known.
    m.room(acc, room);
    const rows = m.rowsOf(acc, room);
    const name = m.roomName(acc, room, rows.length ? rows : [chat]);
    return html`<section class="card mux-card">
        <button type="button" class="pick mux-open" style="display:flex;align-items:center;gap:10px;width:100%;text-align:start" @click=${() => store.ui.open('mux-room', { acc, jid: room })}>
            <aim-avatar style="--size:32px" .acc=${acc} .jid=${room} .name=${name} ?room=${true}></aim-avatar>
            <span class="two"><span class="l1">${name}</span><span class="l2">${isLobby(chat) ? t('The room itself') : t("This channel's room")}</span></span>
            ${icon('chevronRight', 16)}
        </button>
    </section>`;
}

/*
 * A channel where our permissions leave out `send` (an announcements
 * channel, a timeout): the room's word for it in place of the composer.
 * The service projects the same onto the MUC role (a visitor), which the
 * chat already reads; this says why, and holds while the role is unknown.
 */
registerComposerGate(({ store, acc, chat }) => {
    // Out of our sight: its lines stay to be read, and there is nothing to join.
    if (chat.mux_ended) {
        return html`<div class="composer-gate mux-ended" role="status" style="padding:12px 16px;color:var(--text-dim);text-align:center">
            ${t('You can no longer see this channel.')}
        </div>`;
    }
    if (!chat.mux_room || chat.room_state !== 'joined') return null;
    const can = mux(store).can(acc, roomOf(chat.jid), 'send');
    if (can !== false) return null;
    return html`<div class="composer-gate mux-read-only" role="status" style="padding:12px 16px;color:var(--text-dim);text-align:center">
        ${t('Only some members can write here.')}
    </div>`;
});

registerDialog('mux-room', { surfaces: ['modal'], width: '440px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-room .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .close=${close}></aim-mux-room>`;
});
registerDialog('mux-settings', { surfaces: ['modal'], width: '400px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-settings .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .close=${close}></aim-mux-settings>`;
});
registerDialog('mux-channel-new', { surfaces: ['modal'], width: '400px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-channel-new .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .category=${String(props.category ?? '')} .close=${close}></aim-mux-channel-new>`;
});
registerDialog('mux-access', { surfaces: ['modal'], width: '400px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-access
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .channel=${String(props.channel ?? '')}
        .channelName=${String(props.name ?? '')}
        .close=${close}
    ></aim-mux-access>`;
});
registerDialog('mux-invite', { surfaces: ['modal'], width: '400px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-invite .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .voice=${String(props.voice ?? '')} .close=${close}></aim-mux-invite>`;
});
registerDialog('guest-invite', { surfaces: ['modal'], width: '400px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-invite .store=${store} .acc=${acc} .service=${String(props.service ?? '')} .close=${close}></aim-mux-invite>`;
});
declare global {
    interface HTMLElementTagNameMap {
        'aim-mux-room': AimMuxRoom;
        'aim-mux-settings': AimMuxSettings;
        'aim-mux-channel-new': AimMuxChannelNew;
        'aim-mux-access': AimMuxAccess;
        'aim-mux-invite': AimMuxInvite;
    }
}

/**
 * A channel's name as the client says it: the lobby (the channel at the
 * room's own address) is "Lobby", as the chat list names it, whatever its
 * channel name (issue #251, P5-11); any other its name.
 */
function shownChannel(c: MuxChannel, room: string): string {
    return roomOf(c.jid).toLowerCase() === roomOf(room).toLowerCase() ? t('Lobby') : c.name || c.jid;
}
