import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { ChatEntry } from '../protocol/model.js';
import { roomOf } from '../protocol/model.js';
import {
    JOIN_MODELS,
    PRESETS,
    SLUG_MAX,
    addressRefusal,
    channelsByCategory,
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
import { mux } from '../state/mux.js';
import { mlsChannels, needsAppText } from '../state/mls-channels.js';
import { requiresMls } from '../protocol/mls-channel.js';
import { channelGlyph, enableMls, megolmGlyph, mlsLine, mlsOnTheWay } from './mls-channel.js';
import { requiresMegolm } from '../protocol/mux-megolm.js';
import { megolmChannels } from '../state/megolm-channels.js';
import { roomHats } from '../state/room-hats.js';
import { errorText } from '../state/observable.js';
import { registerDialog } from './sheets/registry.js';
import { registerComposerGate } from './composer-gates.js';
import { contribute } from './menus.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { readAt } from './format.js';
import { withVoice } from '../state/guest-link.js';
import './sheet.js';
import './mux-voice.js';
import './avatar.js';
import './qr-code.js';
// Hats… opens the room's hats sheet (XEP-0317 at the room JID).
import './sheets/room-hats.js';
// Channel notifications and the room's default ones (mux-0 §8.2).
import './mux-notify.js';
import { megolmMenuItems } from './mux-megolm.js';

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

/** The permissions the room page names, in the reader's words, in this order. */
function permissionLabels(allow: string[]): string[] {
    const all = allow.includes('administrator');
    const has = (p: string) => all || allow.includes(p);
    const out: string[] = [];
    if (!has('send')) out.push(t('Read only'));
    if (has('invite')) out.push(t('Invite'));
    if (has('manage-messages')) out.push(t('Moderate messages'));
    if (has('kick') || has('ban')) out.push(t('Remove people'));
    if (has('manage-channels')) out.push(t('Manage channels'));
    if (has('manage-hats')) out.push(t('Manage hats'));
    if (has('manage-room')) out.push(t('Room settings'));
    return out;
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

    .head {
        display: flex;
        align-items: center;
        gap: 12px;
    }

    .head aim-avatar {
        --size: 48px;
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

    .channels .mls-glyph[data-mls='joining'],
    .channels .mls-glyph[data-mls='verifying'] {
        opacity: 0.5;
    }

    .channels .cat {
        margin: 10px 0 2px;
        color: var(--text-dim);
        font-size: var(--font-size-tiny);
        font-weight: 700;
        text-transform: uppercase;
    }

    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }

    .actions .btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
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
    static override styles = [sharedStyles, formStyles, addressStyles, styles];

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
        const offMux = m.subscribe(() => this.requestUpdate());
        // Each MLS channel's own state on its row (joining, its devices checked).
        const offMls = mlsChannels(this.store).subscribe(() => this.requestUpdate());
        this.#off = () => (offMux(), offMls());
        void m.refreshRoom(this.acc, this.jid);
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
            <section class="card room-card">
                <div class="head">
                    <aim-avatar .acc=${this.acc} .jid=${room} .name=${name} ?room=${true}></aim-avatar>
                    <div class="two">
                        <span class="l1 room-name">${name}</span>
                        <span class="l2">${room}</span>
                    </div>
                </div>
                ${info?.description ? html`<p class="caption description">${info.description}</p>` : nothing}
                <div class="chips">
                    ${typeof info?.members === 'number'
                        ? html`<span class="chip members">${tn('{n} member', '{n} members', info.members)}</span>`
                        : nothing}
                    ${info ? html`<span class="chip join-model">${joinModelLabel(info.join_model)}</span>` : nothing}
                    ${info ? html`<span class="chip">${info.public ? t('Public') : t('Not listed')}</span>` : nothing}
                </div>
            </section>
            ${member ? this.#channels(channels, can('manage-channels')) : nothing}
            ${member && perms
                ? html`<section class="card you">
                      <h3>${t('Your permissions')}</h3>
                      <div class="chips perms">
                          ${info?.owner ? html`<span class="chip chip--owner">${t('Owner')}</span>` : nothing}
                          ${permissionLabels(perms.allow).map((l) => html`<span class="chip">${l}</span>`)}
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
                          ? html`<button type="button" class="btn btn--quiet invite-link" @click=${() => this.store.ui.open('mux-invite', { acc: this.acc, jid: room })}>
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
                    : html`<p class="caption">${t('Loading…')}</p>`}
        </aim-sheet>`;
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
                        const lacks = mlsChannels(this.store).missing(this.acc, c);
                        const text = (c.kind ?? 'text') === 'text' && !lacks.length;
                        if (c.kind === 'voice' && !lacks.length)
                            return html`<li class="voice" data-jid=${c.jid}>
                                <aim-mux-voice-channel .store=${this.store} .acc=${this.acc} .room=${roomOf(this.jid)} .channel=${c}></aim-mux-voice-channel>
                                ${this.#more(c)}
                            </li>`;
                        // An MLS channel on its way in says so on its own line: the room's channels join one after another.
                        const mls = text && requiresMls(c) ? mlsChannels(this.store).channelView(this.acc, c.jid) : null;
                        const way = mls && mlsOnTheWay(mls) ? mlsLine(mls) : '';
                        return html`<li class="${text ? 'text' : 'later'} ${lacks.length ? 'needs' : ''}" data-jid=${c.jid} data-mls=${mls ?? nothing}>
                            <button type="button" class="pick" ?disabled=${!text} @click=${() => this.#open(c)}>
                                ${requiresMegolm(c) ? megolmGlyph(16) : text || lacks.length ? channelGlyph(this.store, this.acc, requiresMls(c), 16, c.jid) : icon('forum', 16)}
                                <span class="two"
                                    ><span class="l1">${c.name || c.jid}</span>${text
                                        ? way
                                            ? html`<span class="l2 mls-way">${way}</span>`
                                            : nothing
                                        : html`<span class="l2">${lacks.length ? needsAppText(lacks) : t('Later')}</span>`}</span
                                >
                            </button>
                            ${manage && text
                                ? html`<button
                                      type="button"
                                      class="head-button access"
                                      title=${t('Who can see and write')}
                                      aria-label=${`${t('Who can see and write')}: ${c.name || c.jid}`}
                                      @click=${() => this.store.ui.open('mux-access', { acc: this.acc, jid: roomOf(this.jid), channel: c.jid, name: c.name ?? '' })}
                                  >
                                      ${icon('lock', 16)}
                                  </button>`
                                : nothing}
                            ${text ? this.#more(c) : nothing}
                        </li>`;
                    })}`,
                )}
            </ul>
        </section>`;
    }

    /**
     * A channel's menu: "Show in chat list", a row of its own there (kept in
     * the room's bookmark, every device the same). The lobby is the room's
     * row already and has none.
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
                const r = (e.currentTarget as Element).getBoundingClientRect();
                const m = mux(this.store);
                const on = m.listed(this.acc, this.jid).includes(roomOf(c.jid).toLowerCase());
                this.store.ui.menu({
                    x: Math.max(0, r.right - 240),
                    y: r.bottom + 4,
                    above: r.top - 4,
                    title: name,
                    items: [
                        {
                            label: t('Show in chat list'),
                            icon: 'list',
                            checked: on,
                            toggle: true,
                            run: () => void m.setListed(this.acc, this.jid, c.jid, !on),
                        },
                        // A Megolm channel's Matrix guests (MG design §3.4).
                        ...(requiresMegolm(c) && !megolmChannels(this.store).missing(this.acc, c).length ? megolmMenuItems(this.store, this.acc, this.jid, c.jid, name) : []),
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

    override connectedCallback() {
        super.connectedCallback();
        this.#off = mux(this.store).subscribe(() => this.requestUpdate());
        const r = mux(this.store).room(this.acc, this.jid);
        this.guests = r?.guests === true;
        this.name = r?.name ?? '';
        this.description = r?.description ?? '';
        this.listed = !!r?.public;
        this.model = (JOIN_MODELS as readonly string[]).includes(r?.join_model ?? '') ? (r!.join_model as MuxJoinModel) : 'invite';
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
                    <input type="text" class="name" maxlength="100" .value=${this.name} @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)}
                /></label>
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
                        ${JOIN_MODELS.map((m) => html`<option value=${m} ?selected=${m === this.model}>${joinModelLabel(m)}</option>`)}
                    </select></label
                >
                <label class="tick"
                    ><input type="checkbox" class="listed" .checked=${this.listed} @change=${(e: Event) => (this.listed = (e.target as HTMLInputElement).checked)} />${t(
                        'Listed on the server',
                    )}</label
                >
                ${mux(this.store).policyOf(this.acc, this.jid)?.anonymous_users
                    ? html`<label class="tick"
                          ><input type="checkbox" class="guests" .checked=${this.guests} @change=${(e: Event) => (this.guests = (e.target as HTMLInputElement).checked)} />${t(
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

/** A new text channel in the room: its name, its address, and a category if wanted. */
@customElement('aim-mux-channel-new')
export class AimMuxChannelNew extends LitElement {
    static override styles = [sharedStyles, formStyles, addressStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private name = '';
    @state() private category = '';
    /**
     * The channel's end-to-end encryption: none, MLS (https://ns.another.im/mls/1,
     * where this build carries it) or Matrix's Megolm (https://ns.another.im/mux-megolm/0,
     * where the service has a gateway and this device a Matrix device).
     */
    @state() private enc: 'none' | 'mls' | 'megolm' = 'none';
    /** The channel's address, `<room>.<slug>@<service>`; made from the name until edited. */
    @state() private slug = '';
    @state() private slugEdited = false;
    @state() private slugError = '';
    @state() private error = '';
    @state() private saving = false;

    #max(): number {
        return slugMax(mux(this.store).policyOf(this.acc, this.jid));
    }

    #offMls: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        // The MLS and Matrix choices come once the build (and the service) are known to carry them.
        const offMls = mlsChannels(this.store).subscribe(() => this.requestUpdate());
        const offMm = megolmChannels(this.store).subscribe(() => this.requestUpdate());
        this.#offMls = () => (offMls(), offMm());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offMls?.();
        this.#offMls = null;
    }

    override render() {
        const [local = '', domain = ''] = this.jid.toLowerCase().split('@');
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
                ${this.#encryption()}
            </form>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.close()}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="mux-channel-new" class="btn create" ?disabled=${this.saving || !this.name.trim() || !!this.slugError}>
                ${t('Create')}
            </button>
        </aim-sheet>`;
    }

    /** The encryption picker: None, MLS, Matrix -- each offered where it works; nothing when neither is. */
    #encryption() {
        const mls = mlsChannels(this.store).available(this.acc) === true;
        const megolm = megolmChannels(this.store).offered(this.acc, this.jid);
        if (!mls && !megolm) return nothing;
        const pick = (v: 'none' | 'mls' | 'megolm') => (e: Event) => {
            if ((e.target as HTMLInputElement).checked) this.enc = v;
        };
        const choice = (v: 'none' | 'mls' | 'megolm', cls: string, label: string) =>
            html`<label class="tick ${cls}"><input type="radio" name="enc" class=${cls} .checked=${this.enc === v} @change=${pick(v)} />${label}</label>`;
        return html`<fieldset class="encryption" style="border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:4px">
                <legend class="caption" style="padding:0">${t('Encryption')}</legend>
                ${choice('none', 'enc-none', t('None'))} ${mls ? choice('mls', 'mls', t('End-to-end encrypted (MLS)')) : nothing}
                ${megolm ? choice('megolm', 'megolm', t('End-to-end encrypted (Matrix)')) : nothing}
            </fieldset>
            ${this.enc === 'mls' ? html`<span class="hint mls-hint">${t('Only apps with MLS can join. History since joining.')}</span>` : nothing}
            ${this.enc === 'megolm' ? html`<span class="hint megolm-hint">${t('Matrix users can join too. History since joining.')}</span>` : nothing}`;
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
            await mux(this.store).createChannel(this.acc, this.jid, {
                name: this.name.trim(),
                ...(this.slug ? { slug: this.slug } : {}),
                ...(this.category.trim() ? { category: this.category.trim() } : {}),
                ...(this.enc === 'mls' ? { mls: true } : this.enc === 'megolm' ? { megolm: true } : {}),
            });
            this.close();
        } catch (err) {
            const why = errorText(err);
            const kind = addressRefusal(why);
            if (kind) this.slugError = refusalText(kind);
            else this.error = why;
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
        const offHats = roomHats(this.store).subscribe(() => this.requestUpdate());
        const offMls = mlsChannels(this.store).subscribe(() => this.requestUpdate());
        this.#off = () => (offHats(), offMls());
        void this.#read();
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

    /** The channel's encryption: MLS on, or the way to turn it on (this sheet is a manager's). */
    #encryption() {
        const room = mux(this.store).channel(this.acc, this.jid, this.channel);
        if (requiresMls(room))
            return html`<p class="mls-on" style="display:flex;align-items:center;gap:6px;color:var(--text-dim)">${icon('lock', 16)}${t('End-to-end encrypted (MLS)')}</p>`;
        if (mlsChannels(this.store).available(this.acc) !== true) return nothing;
        return html`<div class="actions">
            <button type="button" class="btn btn--quiet mls-enable" @click=${() => void enableMls(this.store, this.acc, this.channel, this.channelName || this.channel)}>
                ${icon('lock', 18)}${t('Turn on encryption…')}
            </button>
        </div>`;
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
 * guest page (lanes GL2, GLX, 2026-11-23). The links made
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
            <span class="two"><span class="l1">${name}</span><span class="l2">${isLobby(chat) ? t('The room itself') : t('A channel of this room')}</span></span>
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
    return html`<aim-mux-channel-new .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .close=${close}></aim-mux-channel-new>`;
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
