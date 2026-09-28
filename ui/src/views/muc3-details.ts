import { LitElement, css, html, nothing } from 'lit';
import { formatLocale, t, tn } from '../i18n/index.js';
import { customElement, property, state } from 'lit/decorators.js';
import type { JsonValue } from '../protocol/frames.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { displayFormCache, type WireForm } from '../state/forms.js';
import {
    EXPIRY_CHOICES,
    Muc3Channel,
    affiliationRank,
    defaultRole,
    expiresFrom,
    memberCaps,
    memberMatches,
    targetOf,
    type ChannelInfo,
    type ChannelMember,
    type ChannelState,
    type ExpiryChoice,
} from '../state/muc3-channel.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { below } from './menus.js';
import { bareJid } from './jid.js';
import type { AimDataForm } from './data-form.js';
import './avatar.js';
import './media-browser.js';
import './sheet.js';
import './data-form.js';
import './voice-channel-row.js';

/*
 * The words for the muc3 module's vocabulary, read aloud here as the room
 * page reads the muc module's.
 */
export function affiliationLabel(affiliation = ''): string {
    switch (affiliation) {
        case 'owner':
            return t('Owner');
        case 'admin':
            return t('Admin');
        case 'member':
            return t('Member');
        case 'outcast':
            return t('Banned');
        default:
            return '';
    }
}

export function roleLabel(role = ''): string {
    switch (role) {
        case 'moderator':
            return t('Moderator');
        case 'participant':
            return t('Participant');
        case 'visitor':
            return t('Muted');
        default:
            return '';
    }
}

/** The one-line notice a semi-anonymous channel carries everywhere (MUC3.md §3). */
export const SEMI_NOTICE = t('Not encrypted: this channel hides members’ addresses');

/** An ISO instant as the page says it; the raw text when it will not parse. */
export function untilText(iso: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(formatLocale());
}

/** What the header chips say about a channel's type (XEP §4.5). */
export function infoChips(info: ChannelInfo): string[] {
    const out = [info.open ? t('Open') : t('Invite only')];
    if (info.password_protected) out.push(t('Password'));
    out.push(info.anonymity === 'semi' ? t('Hides addresses') : t('Addresses visible'));
    if (info.lifetime === 'temporary') out.push(t('Temporary'));
    return out;
}

/** The expiry picker's words, keyed by the choice `EXPIRY_CHOICES` names. */
const EXPIRY_LABEL: Record<ExpiryChoice, string> = {
    '1h': t('1 hour'),
    '1d': t('1 day'),
    '1w': t('1 week'),
    forever: t('Forever'),
};

/** What a moderation dialog is asking for, and what to do with the answer. */
interface Pending {
    title: string;
    text: string;
    confirm: string;
    danger?: boolean;
    /** Whether the dialog carries the expiry picker (a mute, a ban, a timed affiliation). */
    expiry: boolean;
    run: (reason: string, expires: string) => void;
}

/**
 * Everything one channel is (MUC3.md §3, the twin of `MucDetailsPage.qml`):
 * its subject and metadata, where you stand, every member with their
 * affiliation, role and any expiry, and what this account may do about each
 * of them under the XEP's §7.4 -- an admin acts on those below them, only an
 * owner promotes, only a moderator may ask who a hidden PID is, and nobody
 * acts on themselves.
 *
 * A moderation verb that can take a reason or an expiry opens the page's own
 * dialog (reason line, expiry picker: 1 hour, 1 day, 1 week, forever) rather
 * than the one-line prompt, and sends `expires` as an ISO-8601 UTC instant.
 * The owner's Configure draws the XEP-0045 owner form over `muc3
 * configGet/configSet`, as the muc module serves it.
 */
@customElement('aim-muc3-details')
export class AimMuc3Details extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 520px;
            }

            .head-button {
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .head-button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .filter {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-bottom: 12px;
            }

            .filter input {
                flex: 1;
                min-width: 0;
            }

            .filter .count {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .channel {
                display: flex;
                gap: 14px;
                align-items: flex-start;
                --size: 60px;
            }

            .channel .two .l1 {
                font-size: var(--font-size-large);
                font-weight: 700;
                white-space: normal;
            }

            .jidline {
                display: flex;
                align-items: center;
                gap: 4px;
                min-width: 0;
            }

            .jidline span {
                flex: 1;
                min-width: 0;
                display: block;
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
                margin-top: 4px;
            }

            .chip--count,
            .chip--owner {
                color: var(--accent-deep);
            }

            .chip--kind {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                color: var(--accent);
            }

            .chip--warn {
                color: var(--warning);
            }

            .chip--self {
                color: var(--accent);
            }

            .subjectline {
                display: flex;
                align-items: flex-start;
                gap: 6px;
            }

            .subject {
                flex: 1;
                min-width: 0;
                margin: 0;
                white-space: pre-wrap;
            }

            .semi {
                display: flex;
                align-items: center;
                gap: 8px;
                margin: 0 0 12px;
                padding: 8px 12px;
                border: 1px solid var(--warning);
                border-radius: var(--radius-control);
                color: var(--text-primary);
                font-size: var(--font-size-small);
            }

            .semi svg {
                flex: 0 0 auto;
                color: var(--warning);
            }

            .me {
                display: flex;
                align-items: center;
                gap: 10px;
                --size: 34px;
            }

            .me strong {
                flex: 1;
                min-width: 0;
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .section {
                margin: 4px 0 6px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            .member {
                display: flex;
                align-items: center;
                gap: 12px;
                padding: 8px 0;
                min-height: 56px;
            }

            .member.can {
                cursor: pointer;
            }

            .member.can:hover {
                background: var(--menu-hover);
            }

            .member aim-avatar {
                flex: 0 0 auto;
                --size: 40px;
            }

            .nickline {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
            }

            .nickline strong {
                flex: 0 1 auto;
                min-width: 0;
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .l2.expires {
                color: var(--warning);
            }

            .pending {
                border-color: var(--accent);
            }

            .pending .actions {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
                margin-top: 8px;
            }

            .pending select {
                width: 100%;
                padding: 8px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            .error {
                margin: 0 0 10px;
            }

            .config .actions {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
                margin-top: 8px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The chat JID, `?join` and all; the controller cuts it down to the channel. */
    @property({ type: String }) jid = '';

    @state() private channel!: ChannelState;

    @state() private filterMode = false;

    @state() private filter = '';

    @state() private pending: Pending | null = null;

    @state() private pendingReason = '';

    @state() private pendingExpiry: ExpiryChoice = '1h';

    /** The owner form while Configure is open; `undefined` while it is being fetched. */
    @state() private config: WireForm | null | undefined = null;

    @state() private configBusy = false;

    #muc3: Muc3Channel | undefined;
    #displayForm = displayFormCache();

    override connectedCallback() {
        super.connectedCallback();
        this.#muc3 = new Muc3Channel(this.store, this.acc, this.jid);
        this.#muc3.onActionFailed = (action, message) => this.store.ui.toast(t('{action} failed: {message}', { action, message }), 5000);
        this.channel = this.#muc3.state;
        this.#muc3.subscribe((s) => (this.channel = s));
        this.#muc3.refresh();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#muc3?.dispose();
    }

    /** The controller, for tests. */
    get muc3(): Muc3Channel | undefined {
        return this.#muc3;
    }

    override render() {
        const muc3 = this.#muc3!;
        const c = this.channel;
        const filter = this.filterMode ? this.filter.trim() : '';
        const shown = c.members.filter((m) => memberMatches(m, filter));
        return html`<aim-sheet heading=${t('Channel details')}>
            <button slot="header" class="head-button find" title=${t('Find someone')} @click=${this.#openFilter}>
                ${icon('search')}<span class="sr-only">${t('Find someone')}</span>
            </button>
            <button slot="header" class="head-button channel-menu" title=${t('Channel actions')} @click=${this.#channelMenu}>
                ${icon('moreHoriz')}<span class="sr-only">${t('Channel actions')}</span>
            </button>

            ${this.pending ? this.#pendingCard(this.pending) : nothing}
            ${this.config !== null ? this.#configCard(muc3) : nothing}
            ${c.error ? html`<p class="error" role="alert">${c.error}</p>` : nothing}
            ${this.filterMode
                ? html`<div class="filter">
                      <button class="head-button" title=${t('Clear filter')} @click=${this.#closeFilter}>${icon('close')}</button>
                      <label class="sr-only" for="member-filter">${t('Find someone in this channel')}</label>
                      <input
                          id="member-filter"
                          type="search"
                          placeholder=${t('Find someone in this channel')}
                          .value=${this.filter}
                          @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
                          @keydown=${this.#filterKey}
                      />
                      <span class="count">${t('{n} of {total}', { n: shown.length, total: c.members.length })}</span>
                  </div>`
                : html`${this.#channelCard(muc3, c)} ${this.#youCard(muc3, c)}
                      <aim-voice-channel-row .channel=${muc3} .info=${c.info}></aim-voice-channel-row>`}
            ${c.members.length
                ? html`<div class="section">${filter ? t('Members matching “{filter}”', { filter }) : `${t('Members')} · ${c.members.length}`}</div>`
                : nothing}
            ${shown.map((m) => this.#member(muc3, m))}
            ${shown.length ? nothing : html`<p class="caption empty">${this.#emptyText(c)}</p>`}
        </aim-sheet>`;
    }

    #title(muc3: Muc3Channel): string {
        const chat = this.store.state.chats.find((c) => c.jid === this.jid);
        return chat?.name || this.channel.info?.name || muc3.channel;
    }

    #channelCard(muc3: Muc3Channel, c: ChannelState) {
        const title = this.#title(muc3);
        const info = c.info;
        const n = info?.members ?? c.members.length;
        const moderator = muc3.standing?.role === 'moderator';
        return html`<section class="card channel-card">
            <div class="channel">
                <aim-avatar .acc=${this.acc} .jid=${this.jid} .name=${title} room></aim-avatar>
                <div class="two">
                    <span class="l1 channel-name">${title}</span>
                    <div class="jidline">
                        <span>${muc3.channel}</span>
                        <button class="head-button copy" title=${t('Copy channel address')} @click=${() => this.store.ui.copy(muc3.channel, t('Address copied'))}>
                            ${icon('contentCopy', 15)}
                        </button>
                    </div>
                    <div class="chips">
                        <span class="chip chip--kind">${icon('group', 12)}${t('Channel')}</span>
                        <span class="chip chip--count">${tn('{n} member', '{n} members', n)}</span>
                        ${info ? infoChips(info).map((chip) => html`<span class="chip chip--meta">${chip}</span>`) : nothing}
                        ${info ? nothing : html`<span class="chip chip--warn not-joined">${t('Not joined')}</span>`}
                    </div>
                </div>
            </div>
            <div class="rule"></div>
            ${info?.anonymity === 'semi' ? html`<p class="semi">${icon('lockOpen', 16)}<span>${SEMI_NOTICE}</span></p>` : nothing}
            <div class="subjectline">
                ${info?.subject
                    ? html`<p class="subject">${info.subject}</p>`
                    : html`<p class="caption no-subject">
                          ${info ? t('No subject set.') : t('Nothing is known about this channel until you are in it.')}
                      </p>`}
                ${info && moderator
                    ? html`<button class="head-button edit-subject" title=${t('Change subject')} @click=${this.#changeSubject}>
                          ${icon('edit', 16)}
                      </button>`
                    : nothing}
            </div>
            <aim-media-entry .store=${this.store} .acc=${this.acc} .jid=${this.jid} .name=${title}></aim-media-entry>
        </section>`;
    }

    /** Where you stand in there: nick, role, affiliation and your PID. */
    #youCard(muc3: Muc3Channel, c: ChannelState) {
        const info = c.info;
        if (!info) return nothing;
        const me = muc3.standing;
        const affiliation = affiliationLabel(me?.affiliation);
        const role = roleLabel(me?.role);
        return html`<section class="card you-card">
            <h3>${t('You in this channel')}</h3>
            <div class="me">
                <aim-avatar .acc=${this.acc} .jid=${muc3.memberJid(info.my_nick)} .nick=${info.my_nick} .name=${info.my_nick}></aim-avatar>
                <strong class="my-nick">${info.my_nick || t('(no nickname)')}</strong>
                ${role ? html`<span class="chip my-role">${role}</span>` : nothing}
                ${affiliation ? html`<span class="chip chip--owner my-affiliation">${affiliation}</span>` : nothing}
                <button class="head-button edit-nick" title=${t('Change my nickname')} @click=${this.#changeNick}>${icon('edit', 16)}</button>
            </div>
            ${info.my_id ? html`<p class="caption my-id">${t('Your id here: {id}', { id: info.my_id })}</p>` : nothing}
            ${me?.role === 'visitor' ? html`<p class="caption">${t('You are muted here and cannot speak.')}</p>` : nothing}
        </section>`;
    }

    #member(muc3: Muc3Channel, m: ChannelMember) {
        const caps = memberCaps(muc3.standing, m);
        const self = !!muc3.standing?.id && m.id === muc3.standing.id;
        // No verbs on oneself, not even Copy address: the You card is for that.
        const can = !self && (caps.role || caps.affiliation || caps.promote || caps.whois || !!m.jid);
        const affiliation = affiliationLabel(m.affiliation);
        const role = m.role && m.role !== defaultRole(m.affiliation) ? roleLabel(m.role) : '';
        // Who they are where the channel says so, else the id it knows them by.
        const second = m.jid || (m.id ? t('id {id}', { id: m.id }) : '');
        const expiry = m.role_expires
            ? t('{what} until {when}', { what: m.role === 'visitor' ? t('Muted') : roleLabel(m.role), when: untilText(m.role_expires) })
            : m.affiliation_expires
              ? t('{what} until {when}', { what: affiliation || t('Member'), when: untilText(m.affiliation_expires) })
              : '';
        return html`<div
            class="member ${can ? 'can' : ''}"
            data-id=${m.id}
            data-nick=${m.nick}
            @click=${(e: MouseEvent) => can && this.#memberMenu(m, { x: e.clientX, y: e.clientY })}
        >
            <aim-avatar .acc=${this.acc} .jid=${muc3.memberJid(m.nick)} .nick=${m.nick} .name=${m.nick || m.id}></aim-avatar>
            <span class="two">
                <span class="nickline">
                    <strong>${m.nick || m.id}</strong>
                    ${affiliation
                        ? html`<span class="chip ${m.affiliation === 'owner' ? 'chip--owner' : ''}">${affiliation}</span>`
                        : nothing}
                    ${role ? html`<span class="chip chip--role">${role}</span>` : nothing}
                    ${self ? html`<span class="chip chip--self">${t('You')}</span>` : nothing}
                </span>
                ${second ? html`<span class="l2">${second}</span>` : nothing}
                ${expiry ? html`<span class="l2 expires">${expiry}</span>` : nothing}
            </span>
            ${can
                ? html`<button
                      class="head-button member-menu"
                      title=${t('Actions for this member')}
                      @click=${(e: MouseEvent) => {
                          e.stopPropagation();
                          this.#memberMenu(m, below(e.currentTarget as Element));
                      }}
                  >
                      ${icon('moreHoriz', 18)}
                  </button>`
                : nothing}
        </div>`;
    }

    #emptyText(c: ChannelState): string {
        if (!c.info) return t('You are not in this channel, so nobody is listed.');
        if (!c.members.length) return t('Nobody is listed yet.');
        return t('Nobody in this channel matches that.');
    }

    /** The reason-and-expiry dialog, drawn in the sheet where a prompt would be. */
    #pendingCard(p: Pending) {
        return html`<section class="card pending" role="dialog" aria-labelledby="pending-title">
            <h3 id="pending-title">${p.title}</h3>
            <p class="caption">${p.text}</p>
            <label class="field">
                <span>${t('Reason (optional)')}</span>
                <input
                    id="pending-reason"
                    type="text"
                    autocomplete="off"
                    .value=${this.pendingReason}
                    @input=${(e: Event) => (this.pendingReason = (e.target as HTMLInputElement).value)}
                    @keydown=${(e: KeyboardEvent) => e.key === 'Enter' && this.#confirmPending()}
                />
            </label>
            ${p.expiry
                ? html`<label class="field">
                      <span>${t('For how long')}</span>
                      <select
                          id="pending-expiry"
                          @change=${(e: Event) => (this.pendingExpiry = (e.target as HTMLSelectElement).value as ExpiryChoice)}
                      >
                          ${EXPIRY_CHOICES.map(([v, label]) => html`<option value=${v} ?selected=${v === this.pendingExpiry}>${EXPIRY_LABEL[v] ?? label}</option>`)}
                      </select>
                  </label>`
                : nothing}
            <div class="actions">
                <button class="btn btn--quiet cancel" @click=${() => (this.pending = null)}>${t('Cancel')}</button>
                <button class="btn confirm ${p.danger ? 'btn--danger' : ''}" @click=${this.#confirmPending}>${p.confirm}</button>
            </div>
        </section>`;
    }

    #confirmPending = () => {
        const p = this.pending;
        if (!p) return;
        const expires = p.expiry ? expiresFrom(this.pendingExpiry) : '';
        this.pending = null;
        p.run(this.pendingReason.trim(), expires);
    };

    #openPending(p: Pending, expiry: ExpiryChoice = p.danger ? 'forever' : '1h') {
        this.pendingReason = '';
        this.pendingExpiry = expiry;
        this.pending = p;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('#pending-reason')?.focus());
    }

    /** The owner form, over `muc3 configGet` and back through `muc3 configSet`. */
    #configCard(muc3: Muc3Channel) {
        const wire = this.config;
        if (wire === undefined) return html`<section class="card config"><p class="caption">${t('Fetching the configuration…')}</p></section>`;
        const { form } = this.#displayForm(wire);
        return html`<section class="card config">
            <h3>${t('Configure channel')}</h3>
            ${form
                ? html`<aim-data-form .form=${form} bare submitLabel=${t('Save')} @submit-form=${() => this.#saveConfig(muc3)}></aim-data-form>`
                : html`<p class="caption">${t('The channel offers nothing to configure.')}</p>`}
            <div class="actions">
                <button class="btn btn--quiet cancel-config" @click=${() => (this.config = null)}>${t('Cancel')}</button>
                <button class="btn save-config" ?disabled=${!form || this.configBusy} @click=${() => this.#saveConfig(muc3)}>
                    ${this.configBusy ? t('Saving…') : t('Save')}
                </button>
            </div>
        </section>`;
    }

    #configure(muc3: Muc3Channel) {
        this.config = undefined;
        muc3.configGet().then(
            (form) => {
                if (this.config === undefined) this.config = (form ?? null) as unknown as WireForm | null;
            },
            (err: unknown) => {
                this.config = null;
                this.store.ui.toast(t('Configure failed: {error}', { error: err instanceof Error ? err.message : String(err) }), 5000);
            },
        );
    }

    /** The wire form back with its `value`s replaced by the answers, as `muc configSet -form` takes it. */
    #saveConfig(muc3: Muc3Channel) {
        const wire = this.config;
        if (!wire || this.configBusy) return;
        const answers = this.renderRoot.querySelector<AimDataForm>('aim-data-form')?.answers ?? {};
        const filled: WireForm = {
            ...wire,
            type: 'submit',
            fields: wire.fields.map((f) => (f.var && answers[f.var] !== undefined ? { ...f, value: [...answers[f.var]!] } : f)),
        };
        this.configBusy = true;
        muc3.configSet(filled as unknown as JsonValue).then(
            () => {
                this.configBusy = false;
                this.config = null;
                this.store.ui.toast(t('Channel configured'));
                muc3.refreshInfo();
            },
            (err: unknown) => {
                this.configBusy = false;
                this.store.ui.toast(t('Configure failed: {error}', { error: err instanceof Error ? err.message : String(err) }), 5000);
            },
        );
    }

    #openFilter = () => {
        this.filterMode = true;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('#member-filter')?.focus());
    };

    #closeFilter = () => {
        this.filterMode = false;
        this.filter = '';
    };

    #filterKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        e.preventDefault();
        this.#closeFilter();
    };

    #changeSubject = () => {
        const muc3 = this.#muc3!;
        void this.#ask({
            title: t('Channel subject'),
            text: t('What this channel is about. Moderators may set it.'),
            label: t('Subject'),
            value: this.channel.info?.subject ?? '',
            empty: true,
        }).then((v) => v !== null && muc3.setSubject(v));
    };

    #changeNick = () => {
        const muc3 = this.#muc3!;
        void this.#ask({
            title: t('Your nickname'),
            text: t('How this channel shows you. Your id stays the same, so mentions and history keep pointing at you.'),
            label: t('Nickname'),
            value: this.channel.info?.my_nick ?? '',
        }).then((v) => v && muc3.changeNick(v));
    };

    /*
     * Channel verbs, gated by our standing: anyone may change their nick or
     * leave; a member may try an invitation (the channel's policy decides,
     * and a refusal is shown); a moderator sets the subject; an owner
     * configures.
     */
    #channelMenu = (e: MouseEvent) => {
        const muc3 = this.#muc3!;
        const me = muc3.standing;
        const title = this.#title(muc3);
        const rank = affiliationRank(me?.affiliation);
        this.store.ui.menu({
            ...below(e.currentTarget as Element),
            items: [
                rank >= 1 && {
                    label: t('Invite someone…'),
                    icon: 'personAdd',
                    run: () =>
                        void this.#ask({ title: t('Invite to {title}', { title }), text: t('Their address:'), label: t('Address') }).then(
                            (v) => v && muc3.invite(bareJid(v)),
                        ),
                },
                me?.role === 'moderator' && { label: t('Change subject…'), icon: 'edit', run: this.#changeSubject },
                { label: t('Change my nickname…'), run: this.#changeNick },
                rank >= 3 && { label: t('Configure channel…'), run: () => this.#configure(muc3) },
                {
                    label: t('Leave channel…'),
                    danger: true,
                    separator: true,
                    run: () =>
                        void this.store.ui
                            .confirm({
                                title: t('Leave channel'),
                                text:
                                    rank >= 3
                                        ? t('Leave {channel}? You will stop receiving its messages; a channel keeps at least one owner.', { channel: muc3.channel })
                                        : t('Leave {channel}? You will stop receiving its messages.', { channel: muc3.channel }),
                                confirm: t('Leave'),
                                danger: true,
                            })
                            .then((ok) => ok && muc3.leave()),
                },
            ],
        });
    };

    /** What may be done to one member, off the §7.4 matrix against our own standing. */
    #memberMenu(m: ChannelMember, at: { x: number; y: number }) {
        const muc3 = this.#muc3!;
        const caps = memberCaps(muc3.standing, m);
        const target = targetOf(m);
        const who = m.nick || m.id;
        const items: Array<MenuItem | false> = [
            caps.role &&
                m.role !== 'visitor' && {
                    label: t('Mute…'),
                    run: () =>
                        this.#openPending({
                            title: t('Mute {who}', { who }),
                            text: t('They keep reading, but cannot speak until this runs out.'),
                            confirm: t('Mute'),
                            expiry: true,
                            run: (why, expires) => muc3.mute(target, expires, why),
                        }),
                },
            caps.role && m.role === 'visitor' && { label: t('Unmute'), run: () => muc3.unmute(target, m.affiliation) },
            caps.role &&
                m.role !== 'moderator' && {
                    label: t('Make moderator…'),
                    run: () =>
                        this.#openPending(
                            {
                                title: t('Make {who} a moderator', { who }),
                                text: t('A moderator may mute, ban and see hidden addresses.'),
                                confirm: t('Make moderator'),
                                expiry: true,
                                run: (why, expires) => muc3.setRole(target, 'moderator', { expires, reason: why }),
                            },
                            'forever',
                        ),
                },
            caps.role &&
                m.role === 'moderator' && {
                    label: t('Make participant'),
                    run: () => muc3.setRole(target, 'participant'),
                },
            caps.promote &&
                m.affiliation !== 'admin' &&
                m.affiliation !== 'owner' && {
                    label: t('Make admin…'),
                    separator: true,
                    run: () =>
                        this.#openPending(
                            {
                                title: t('Make {who} an admin', { who }),
                                text: t('An admin may manage members below them.'),
                                confirm: t('Make admin'),
                                expiry: true,
                                run: (why, expires) => muc3.setAffiliation(target, 'admin', { expires, reason: why }),
                            },
                            'forever',
                        ),
                },
            caps.affiliation &&
                m.affiliation !== 'member' && {
                    label: t('Make member'),
                    run: () => muc3.setAffiliation(target, 'member'),
                },
            caps.affiliation && {
                label: t('Remove…'),
                danger: true,
                run: () =>
                    this.#openPending({
                        title: t('Remove {who}', { who }),
                        text: t('They leave the channel and may be invited back.'),
                        confirm: t('Remove'),
                        danger: true,
                        expiry: false,
                        run: (why) => muc3.setAffiliation(target, 'none', { reason: why }),
                    }),
            },
            caps.affiliation && {
                label: t('Ban…'),
                danger: true,
                run: () =>
                    this.#openPending({
                        title: t('Ban {who}', { who }),
                        text: t('A ban keeps them out until it runs out, or for good.'),
                        confirm: t('Ban'),
                        danger: true,
                        expiry: true,
                        run: (why, expires) => muc3.ban(target, { expires, reason: why }),
                    }),
            },
            caps.whois && {
                label: t('Who is this?'),
                separator: true,
                run: () =>
                    void muc3.whois(m.id).then(
                        (r) =>
                            void this.store.ui
                                .confirm({ title: who, text: r.jid || t('The channel did not say.'), confirm: t('Copy address') })
                                .then((ok) => {
                                    if (ok && r.jid) void this.store.ui.copy(r.jid, t('Address copied'));
                                }),
                        (err: Error) => this.store.ui.toast(t('Who is this failed: {error}', { error: err.message }), 5000),
                    ),
            },
            !!m.jid && {
                label: t('Copy address'),
                icon: 'contentCopy',
                separator: true,
                run: () => void this.store.ui.copy(m.jid, t('Address copied')),
            },
        ];
        this.store.ui.menu({ ...at, title: who, subtitle: m.jid || (m.id ? t('id {id}', { id: m.id }) : undefined), items });
    }

    /**
     * One line of text, trimmed. `null` is cancelled. A blank answer means
     * "none given" where `empty` allows it and "cancelled" everywhere else.
     */
    async #ask(opts: {
        title: string;
        text: string;
        label: string;
        value?: string;
        confirm?: string;
        empty?: boolean;
    }): Promise<string | null> {
        const answer = await this.store.ui.prompt({
            title: opts.title,
            text: opts.text,
            label: opts.label,
            value: opts.value ?? '',
            confirm: opts.confirm ?? t('OK'),
        });
        if (answer === null) return null;
        const v = answer.trim();
        return v || opts.empty ? v : null;
    }
}

registerSheet('muc3-details', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-muc3-details .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-muc3-details>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-muc3-details': AimMuc3Details;
    }
}
