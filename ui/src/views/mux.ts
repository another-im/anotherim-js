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
    TEMPLATES,
    addressRefusal,
    isLobby,
    isSlug,
    slugOf,
    presetOf,
    tokenOfLink,
    type MuxChannel,
    type MuxInvite,
    type MuxJoinModel,
    type MuxListing,
    type MuxOverwrites,
    type MuxPreset,
    type MuxPreview,
    type MuxTemplate,
} from '../protocol/mux.js';
import { mux } from '../state/mux.js';
import { mlsChannels, needsAppText } from '../state/mls-channels.js';
import { requiresMls } from '../protocol/mls-channel.js';
import { channelGlyph, enableMls, mlsLine, mlsOnTheWay } from './mls-channel.js';
import { roomHats } from '../state/room-hats.js';
import { errorText } from '../state/observable.js';
import { registerDialog } from './sheets/registry.js';
import { registerComposerGate } from './composer-gates.js';
import { contribute } from './menus.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './sheet.js';
import './mux-voice.js';
import './avatar.js';
import './qr-code.js';
// Hats… opens the room's hats sheet (XEP-0317 at the room JID).
import './sheets/room-hats.js';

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

function templateLabel(x: MuxTemplate): string {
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

const styles = css`
    :host {
        display: contents;
    }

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

    .listing {
        list-style: none;
        margin: 0;
        padding: 0;
    }

    .listing li {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 0;
    }

    .sent {
        display: flex;
        align-items: center;
        gap: 6px;
        color: var(--text-dim);
    }
`;

/** Rows grouped by category, the room's order kept. */
function byCategory(list: MuxChannel[]): Array<[string, MuxChannel[]]> {
    const out: Array<[string, MuxChannel[]]> = [];
    for (const c of list) {
        const k = c.category ?? '';
        const last = out.at(-1);
        if (last && last[0] === k) last[1].push(c);
        else out.push([k, [c]]);
    }
    return out;
}

/**
 * A room's page: who it is, how one gets in, its channels (text ones open
 * their chat, voice ones join their call and list who is in it,
 * views/mux-voice.ts; feed ones are shown, for later), what we may do
 * there, and the verbs our permissions allow. Not a member: Join, or
 * "Request sent" once a knock is filed.
 */
@customElement('aim-mux-room')
export class AimMuxRoom extends LitElement {
    static override styles = [sharedStyles, formStyles, styles];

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
                      ${can('manage-room')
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
                            </li>`;
                        // An MLS channel on its way in says so on its own line: the room's channels join one after another.
                        const mls = text && requiresMls(c) ? mlsChannels(this.store).channelView(this.acc, c.jid) : null;
                        const way = mls && mlsOnTheWay(mls) ? mlsLine(mls) : '';
                        return html`<li class="${text ? 'text' : 'later'} ${lacks.length ? 'needs' : ''}" data-jid=${c.jid} data-mls=${mls ?? nothing}>
                            <button type="button" class="pick" ?disabled=${!text} @click=${() => this.#open(c)}>
                                ${text || lacks.length ? channelGlyph(this.store, this.acc, requiresMls(c), 16, c.jid) : icon('forum', 16)}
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
                        </li>`;
                    })}`,
                )}
            </ul>
        </section>`;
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
    static override styles = [sharedStyles, formStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private name = '';
    @state() private description = '';
    @state() private listed = false;
    @state() private model: MuxJoinModel = 'invite';
    @state() private saving = false;

    override connectedCallback() {
        super.connectedCallback();
        const r = mux(this.store).room(this.acc, this.jid);
        this.name = r?.name ?? '';
        this.description = r?.description ?? '';
        this.listed = !!r?.public;
        this.model = (JOIN_MODELS as readonly string[]).includes(r?.join_model ?? '') ? (r!.join_model as MuxJoinModel) : 'invite';
    }

    override render() {
        return html`<aim-sheet data-sheet="mux-settings" heading=${t('Room settings')}>
            <form id="mux-settings" @submit=${this.#save}>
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
            </form>
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.close()}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="mux-settings" class="btn save" ?disabled=${this.saving || !this.name.trim()}>${t('Save')}</button>
        </aim-sheet>`;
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
        const why = Object.keys(fields).length ? await mux(this.store).update(this.acc, this.jid, fields) : '';
        this.saving = false;
        if (!why) this.close();
    };
}

/** The longest slug the service takes: its policy's `slug-max-length`, else 32. */
function slugMax(policy: { slug_max_length?: number } | undefined): number {
    const n = Number(policy?.slug_max_length);
    return Number.isInteger(n) && n > 0 ? n : SLUG_MAX;
}

/** What is wrong with a typed address: '' for a slug, or empty (the service picks one). */
function slugProblem(slug: string, max: number): string {
    if (!slug || isSlug(slug, max)) return '';
    return slug.length > max ? t('At most {n} characters', { n: max }) : t('Letters, digits, - and _ only');
}

function refusalText(kind: 'taken' | 'malformed'): string {
    return kind === 'taken' ? t('This address is taken') : t('Letters, digits, - and _ only');
}

/**
 * The address field of a new room or channel: the slug between what the
 * service puts around it (`<room>.` for a channel, `@<service>`), its
 * problem under it, else a hint.
 */
function addressField(o: { slug: string; prefix?: string; domain: string; max: number; error: string; hint: string; onInput: (value: string) => void }): TemplateResult {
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
    static override styles = [sharedStyles, formStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private name = '';
    @state() private category = '';
    /** End-to-end encrypted with MLS (https://ns.another.im/mls/1), offered where this build carries it. */
    @state() private mls = false;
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
        // The MLS tick comes once the build is known to carry MLS.
        this.#offMls = mlsChannels(this.store).subscribe(() => this.requestUpdate());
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
                ${mlsChannels(this.store).available(this.acc) === true
                    ? html`<label class="tick mls"
                              ><input type="checkbox" class="mls" .checked=${this.mls} @change=${(e: Event) => (this.mls = (e.target as HTMLInputElement).checked)} />${t(
                                  'End-to-end encrypted (MLS)',
                              )}</label
                          >
                          ${this.mls ? html`<span class="hint mls-hint">${t('Only apps with MLS can join. History since joining.')}</span>` : nothing}`
                    : nothing}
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
            await mux(this.store).createChannel(this.acc, this.jid, {
                name: this.name.trim(),
                ...(this.slug ? { slug: this.slug } : {}),
                ...(this.category.trim() ? { category: this.category.trim() } : {}),
                ...(this.mls ? { mls: true } : {}),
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
    static override styles = [sharedStyles, formStyles, styles];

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

/** A new room: where (the services that let this account create), its name, listed or not, how one joins, what channels it starts with. */
@customElement('aim-mux-create')
export class AimMuxCreate extends LitElement {
    static override styles = [sharedStyles, formStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private service = '';
    @state() private name = '';
    @state() private description = '';
    @state() private listed = false;
    @state() private model: MuxJoinModel = 'invite';
    @state() private template: MuxTemplate = 'private-group';
    /** The address asked for, `<slug>@<service>`; made from the name until edited. */
    @state() private slug = '';
    @state() private slugEdited = false;
    /** The address's own refusal (taken, not a slug), under its field. */
    @state() private slugError = '';
    @state() private error = '';
    @state() private saving = false;
    #off: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = mux(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
    }

    override render() {
        const services = mux(this.store).creatable(this.acc);
        const service = this.service || services?.[0]?.jid || '';
        return html`<aim-sheet data-sheet="mux-create" heading=${t('New room with channels')}>
            ${services === null
                ? html`<p class="caption">${t('Loading…')}</p>`
                : !services.length
                  ? html`<p class="caption none">${t('Your server has no service for rooms with channels.')}</p>`
                  : html`<form id="mux-create" @submit=${this.#save}>
                        ${services.length > 1
                            ? html`<label class="field"
                                  ><span>${t('Server')}</span>
                                  <select class="service" @change=${(e: Event) => (this.service = (e.target as HTMLSelectElement).value)}>
                                      ${services.map((s) => html`<option value=${s.jid} ?selected=${s.jid === service}>${s.name || s.jid}</option>`)}
                                  </select></label
                              >`
                            : nothing}
                        <label class="field"
                            ><span>${t('Name')}</span>
                            <input type="text" class="name" maxlength="100" autocomplete="off" .value=${this.name} @input=${this.#name}
                        /></label>
                        ${addressField({
                            slug: this.slug,
                            domain: service,
                            max: slugMax(services.find((s) => s.jid === service)?.policy),
                            error: this.slugError,
                            hint: this.template === 'private-group' ? t('Leave empty for a random address') : '',
                            onInput: this.#slug,
                        })}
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
                            ><span>${t('Channels')}</span>
                            <select class="template" @change=${(e: Event) => (this.template = (e.target as HTMLSelectElement).value as MuxTemplate)}>
                                ${TEMPLATES.map((x) => html`<option value=${x} ?selected=${x === this.template}>${templateLabel(x)}</option>`)}
                            </select></label
                        >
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
                    </form>`}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.close()}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="mux-create" class="btn create" ?disabled=${this.saving || !service || !this.name.trim() || !!this.slugError}>
                ${this.saving ? t('Creating…') : t('Create')}
            </button>
        </aim-sheet>`;
    }

    #max(): number {
        const services = mux(this.store).creatable(this.acc) ?? [];
        const service = this.service || services[0]?.jid || '';
        return slugMax(services.find((s) => s.jid === service)?.policy);
    }

    #name = (e: Event) => {
        this.name = (e.target as HTMLInputElement).value;
        if (this.slugEdited) return;
        this.slug = slugOf(this.name, this.#max());
        this.slugError = '';
    };

    #slug = (value: string) => {
        this.slug = value;
        // Emptied, it follows the name again.
        this.slugEdited = value !== '';
        this.slugError = slugProblem(value, this.#max());
    };

    #save = async (e: Event) => {
        e.preventDefault();
        const service = this.service || mux(this.store).creatable(this.acc)?.[0]?.jid || '';
        if (this.saving || !service || !this.name.trim() || this.slugError) return;
        this.saving = true;
        this.error = '';
        try {
            const room = await mux(this.store).create(this.acc, {
                service,
                name: this.name.trim(),
                ...(this.slug ? { slug: this.slug } : {}),
                ...(this.description.trim() ? { description: this.description.trim() } : {}),
                public: this.listed,
                join_model: this.model,
                template: this.template,
            });
            this.close();
            this.store.ui.open('mux-room', { acc: this.acc, jid: room });
        } catch (err) {
            const why = errorText(err);
            const kind = this.slug ? addressRefusal(why) : '';
            if (kind) this.slugError = refusalText(kind);
            else this.error = why;
        } finally {
            this.saving = false;
        }
    };
}

const EXPIRY: Array<[number, () => string]> = [
    [86_400, () => t('1 day')],
    [604_800, () => t('7 days')],
    [2_592_000, () => t('30 days')],
];
const USES = [0, 1, 5, 25];

/**
 * An invite link (XEP-0488 with the room's extension): how long, how many
 * uses, into the whole room or one channel, as a member or (an owner's)
 * as an admin, and a label to know it by; then the link to share -- the
 * https landing page and the xmpp: URI -- with its code.
 */
@customElement('aim-mux-invite')
export class AimMuxInvite extends LitElement {
    static override styles = [sharedStyles, formStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private expire = 604_800;
    @state() private uses = 0;
    @state() private scope = '';
    @state() private admin = false;
    @state() private label = '';
    @state() private made: MuxInvite | null = null;
    @state() private error = '';
    @state() private saving = false;

    override render() {
        if (this.made) return this.#share(this.made);
        const m = mux(this.store);
        const owner = !!m.room(this.acc, this.jid)?.owner;
        // What the service's policy allows (mux-policy-0), so it is not refused after the asking.
        const policy = m.policyOf(this.acc, this.jid);
        const maxLife = policy?.invite_max_lifetime ?? 0;
        const maxUses = policy?.invite_max_uses ?? 0;
        const expiries = EXPIRY.filter(([sec]) => !maxLife || sec <= maxLife);
        if (!expiries.length) expiries.push(EXPIRY[0]!);
        const uses = USES.filter((n) => !maxUses || (n > 0 && n <= maxUses));
        if (!uses.length) uses.push(1);
        if (!expiries.some(([sec]) => sec === this.expire)) this.expire = expiries.at(-1)![0];
        if (!uses.includes(this.uses)) this.uses = uses[0]!;
        const text = (m.channels(this.acc, this.jid) ?? []).filter((c) => (c.kind ?? 'text') === 'text' && roomOf(c.jid).toLowerCase() !== roomOf(this.jid).toLowerCase());
        return html`<aim-sheet data-sheet="mux-invite" heading=${t('Invite link')}>
            <form id="mux-invite" @submit=${this.#make}>
                <label class="field"
                    ><span>${t('Expires after')}</span>
                    <select class="expire" @change=${(e: Event) => (this.expire = Number((e.target as HTMLSelectElement).value))}>
                        ${expiries.map(([s, l]) => html`<option value=${s} ?selected=${s === this.expire}>${l()}</option>`)}
                    </select></label
                >
                <label class="field"
                    ><span>${t('Uses')}</span>
                    <select class="uses" @change=${(e: Event) => (this.uses = Number((e.target as HTMLSelectElement).value))}>
                        ${uses.map((n) => html`<option value=${n} ?selected=${n === this.uses}>${n ? String(n) : t('No limit')}</option>`)}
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
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.close()}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="mux-invite" class="btn make" ?disabled=${this.saving}>${t('Make link')}</button>
        </aim-sheet>`;
    }

    #share(inv: MuxInvite) {
        const link = inv.landing_url || inv.uri || '';
        const share = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
        return html`<aim-sheet data-sheet="mux-invite-share" heading=${t('Invite link')}>
            <div class="qr">${link ? html`<aim-qr-code .value=${link}></aim-qr-code>` : nothing}</div>
            <label class="field"
                ><span>${t('Link')}</span>
                <input type="text" class="link landing" readonly .value=${link}
            /></label>
            ${inv.uri && inv.uri !== link
                ? html`<label class="field"
                      ><span>${t('Address for XMPP apps')}</span>
                      <input type="text" class="link uri" readonly .value=${inv.uri}
                  /></label>`
                : nothing}
            ${inv.expire ? html`<p class="caption expires">${t('Expires {when}', { when: new Date(inv.expire / 1000).toLocaleString() })}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet copy-uri" ?hidden=${!inv.uri} @click=${() => this.store.ui.copy(inv.uri ?? '', t('Link copied'))}>
                ${t('Copy XMPP address')}
            </button>
            ${share
                ? html`<button slot="actions" type="button" class="btn btn--quiet share" @click=${() => void navigator.share({ url: link }).catch(() => undefined)}>${t('Share…')}</button>`
                : nothing}
            <button slot="actions" type="button" class="btn copy" @click=${() => this.store.ui.copy(link, t('Link copied'))}>${t('Copy link')}</button>
        </aim-sheet>`;
    }

    #make = async (e: Event) => {
        e.preventDefault();
        if (this.saving) return;
        this.saving = true;
        this.error = '';
        try {
            this.made = await mux(this.store).invite(this.acc, this.jid, {
                expire: this.expire,
                uses: this.uses,
                ...(this.scope ? { channel: this.scope } : {}),
                ...(this.admin ? { grant: 'admin' as const } : {}),
                ...(this.label.trim() ? { label: this.label.trim() } : {}),
            });
        } catch (err) {
            this.error = errorText(err);
        } finally {
            this.saving = false;
        }
    };
}

/**
 * Join a room with channels: a link pasted (or handed in by the shell) is
 * read into the card it opens -- the room, who invited, how many are
 * there -- and joined from it; below, the rooms the account's services
 * list, each opening its room page.
 */
@customElement('aim-mux-join')
export class AimMuxJoin extends LitElement {
    static override styles = [sharedStyles, formStyles, styles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** A link handed in (a deep link, a pasted one). */
    @property({ type: String }) link = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private pasted = '';
    @state() private card: { room: string; token: string; preview: MuxPreview } | null = null;
    @state() private error = '';
    @state() private busy = false;
    @state() private sent = false;
    @state() private listing: MuxListing[] | null = null;
    #off: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        const m = mux(this.store);
        this.#off = m.subscribe(() => {
            this.requestUpdate();
            void this.#list();
        });
        if (this.link) {
            this.pasted = this.link;
            void this.#read();
        }
        void this.#list();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
    }

    #listed = false;
    async #list() {
        const services = mux(this.store).services(this.acc);
        if (!services || this.#listed) return;
        this.#listed = true;
        const all: MuxListing[] = [];
        for (const s of services) all.push(...(await mux(this.store).listing(this.acc, s.jid).catch(() => [])));
        this.listing = all;
    }

    override render() {
        const c = this.card;
        return html`<aim-sheet data-sheet="mux-join" heading=${t('Join a room with channels')}>
            ${c
                ? html`<section class="card preview-card">
                      <div class="head">
                          <aim-avatar .acc=${this.acc} .jid=${c.room} .name=${c.preview.name || c.room} ?room=${true}></aim-avatar>
                          <div class="two">
                              <span class="l1 room-name">${c.preview.name || c.room}</span>
                              ${c.preview.inviter ? html`<span class="l2 inviter">${t('Invited by {who}', { who: c.preview.inviter })}</span>` : nothing}
                          </div>
                      </div>
                      ${c.preview.description ? html`<p class="caption">${c.preview.description}</p>` : nothing}
                      <div class="chips">
                          ${typeof c.preview.members === 'number' ? html`<span class="chip">${tn('{n} member', '{n} members', c.preview.members)}</span>` : nothing}
                          ${typeof c.preview.online === 'number' ? html`<span class="chip">${tn('{n} online', '{n} online', c.preview.online)}</span>` : nothing}
                      </div>
                      ${this.sent
                          ? html`<p class="sent knock-sent">${icon('schedule', 16)}${t('Request sent')}</p>`
                          : html`<button type="button" class="btn join" ?disabled=${this.busy} @click=${() => void this.#join(c.room, c.token)}>${t('Join')}</button>`}
                  </section>`
                : html`<form class="field" @submit=${this.#submit}>
                      <label class="top" for="mux-link">${t('Invite link')}</label>
                      <span class="row-inline">
                          <input
                              id="mux-link"
                              type="text"
                              class="paste"
                              placeholder="xmpp:…?join;password=…"
                              autocomplete="off"
                              spellcheck="false"
                              .value=${this.pasted}
                              @input=${(e: Event) => (this.pasted = (e.target as HTMLInputElement).value)}
                          />
                          <button class="btn open-link" type="submit" ?disabled=${!this.pasted.trim() || this.busy}>${t('Open')}</button>
                      </span>
                  </form>`}
            ${this.busy && !c ? html`<p class="caption reading">${t('Loading…')}</p>` : nothing}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            ${!c && this.listing?.length
                ? html`<div class="rule"></div>
                      <p class="caption">${t('Public rooms')}</p>
                      <ul class="listing">
                          ${this.listing.map(
                              (r) => html`<li data-jid=${r.jid}>
                                  <aim-avatar .acc=${this.acc} .jid=${r.jid} .name=${r.name || r.jid} ?room=${true}></aim-avatar>
                                  <span class="two"
                                      ><span class="l1">${r.name || r.jid}</span
                                      ><span class="l2"
                                          >${typeof r.members === 'number' ? tn('{n} member', '{n} members', r.members) : r.jid}${r.join_model ? ` · ${joinModelLabel(r.join_model)}` : ''}</span
                                      ></span
                                  >
                                  <button type="button" class="btn btn--quiet see" @click=${() => this.store.ui.open('mux-room', { acc: this.acc, jid: r.jid })}>${t('Open')}</button>
                              </li>`,
                          )}
                      </ul>`
                : nothing}
        </aim-sheet>`;
    }

    #submit = (e: Event) => {
        e.preventDefault();
        void this.#read();
    };

    async #read() {
        this.error = '';
        const got = tokenOfLink(this.pasted);
        if (!got) {
            this.error = t('That is not an invite link.');
            return;
        }
        this.busy = true;
        try {
            const preview = await mux(this.store).preview(this.acc, got.room, got.token);
            this.card = { room: got.room.toLowerCase(), token: got.token, preview };
        } catch (err) {
            this.error = /expired/i.test(errorText(err)) ? t('This link has expired.') : t('This link does not open a room.');
        } finally {
            this.busy = false;
        }
    }

    async #join(room: string, token: string) {
        this.busy = true;
        this.error = '';
        const r = await mux(this.store).join(this.acc, room, { token });
        this.busy = false;
        if (r.ok) {
            this.close();
            await this.store.openChat(`${room}?join`, this.acc);
        } else if (r.knocked) this.sent = true;
        else this.error = r.error;
    }
}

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

contribute('compose', 115, (_ctx, store) => {
    const acc = store.state.activeAccount;
    if (!acc) return [];
    // Offered once the account's server is known to have a MUX service (read when first asked).
    const services = mux(store).services(acc);
    if (!services?.length) return [];
    return [
        services.some((s) => s.may_create !== false)
            ? { label: t('New room with channels…'), icon: 'forum', run: () => store.ui.open('mux-create', { acc }) }
            : null,
        { label: t('Join a room with channels…'), icon: 'link', run: () => store.ui.open('mux-join', { acc }) },
    ];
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
registerDialog('mux-create', { surfaces: ['modal'], width: '420px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-create .store=${store} .acc=${acc} .close=${close}></aim-mux-create>`;
});
registerDialog('mux-invite', { surfaces: ['modal'], width: '400px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-invite .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .close=${close}></aim-mux-invite>`;
});
registerDialog('mux-join', { surfaces: ['modal'], width: '420px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-join .store=${store} .acc=${acc} .link=${String(props.link ?? '')} .close=${close}></aim-mux-join>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-mux-room': AimMuxRoom;
        'aim-mux-settings': AimMuxSettings;
        'aim-mux-channel-new': AimMuxChannelNew;
        'aim-mux-access': AimMuxAccess;
        'aim-mux-create': AimMuxCreate;
        'aim-mux-invite': AimMuxInvite;
        'aim-mux-join': AimMuxJoin;
    }
}
