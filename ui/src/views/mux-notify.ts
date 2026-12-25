import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Push } from '../state/push.js';
import type { Store } from '../state/store.js';
import type { ChatEntry } from '../protocol/model.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import { HAT_ADMIN, HAT_EVERYONE, HAT_MEMBER, HAT_MODERATOR, HAT_OWNER, MUX_HAT, withRule, type MuxDefaultRule, type MuxLevel } from '../protocol/mux.js';
import { closedMentionsLine } from '../state/closed-mentions.js';
import { mux } from '../state/mux.js';
import { requiresOf } from '../protocol/requires.js';
import { CLEAR_NS } from '../state/requires.js';
import { roomHats } from '../state/room-hats.js';
import type { MenuItem } from '../state/ui.js';
import { contribute } from './menus.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, choiceRow, settingsStyles } from './settings-rows.js';
import { icon } from './icon.js';
import './sheet.js';

/*
 * What of a MUX channel reaches us while we are away, and the room's
 * defaults for it (mux-0 §8.2): a channel's menu opens "Channel
 * notifications" (its level, whether it is the room's default and from
 * which hat, and Reset to default), and the room's settings hold "Default
 * notifications", the rules that subscribe a hat (or everyone) to every
 * channel or to one category. Levels are the service's delivery, not the
 * app's mute.
 */

/** A level in words. */
export function levelLabel(level: MuxLevel): string {
    switch (level) {
        case 'all':
            return t('All messages');
        case 'mentions':
            return t('Mentions');
        default:
            return t('Nothing');
    }
}

const LEVELS: MuxLevel[] = ['all', 'mentions', 'none'];

/** A hat's name: the built-in ones in words, a room's own by its title. */
export function hatTitle(store: Store, acc: string, room: string, uri: string): string {
    switch (uri) {
        case HAT_EVERYONE:
            return t('Everyone');
        case HAT_MEMBER:
            return t('Members');
        case HAT_MODERATOR:
            return t('Moderators');
        case HAT_ADMIN:
            return t('Admins');
        case HAT_OWNER:
            return t('Owners');
    }
    const h = (roomHats(store).defined(acc, room) ?? []).find((x) => x.uri === uri);
    return h?.title || uri.split(/[/#:]/).pop() || uri;
}

/** The hats a rule may name: everyone and the built-in ones first, then the room's own. */
function ruleHats(store: Store, acc: string, room: string): string[] {
    const own = (roomHats(store).defined(acc, room) ?? []).map((h) => h.uri).filter((u) => !u.startsWith(MUX_HAT));
    return [HAT_EVERYONE, HAT_MEMBER, HAT_MODERATOR, HAT_ADMIN, ...own];
}

/** "Channel notifications…" for a MUX text channel we are a member of, or a voice channel's chat (mux-voice-0 §12, `mentions` unless chosen). */
export function muxNotifyEntry(acc: string, chat: ChatEntry, store: Store): MenuItem | false {
    if (!chat.groupchat || !chat.mux_room || !['text', 'voice'].includes(chat.mux_kind ?? 'text')) return false;
    const room = roomOf(chat.mux_room).toLowerCase();
    const m = mux(store);
    if (!m.member(acc, room)) return false;
    // A channel with requirements is subscribed at all or none by its client, and the room's rules skip it;
    // the mark of one made without encryption is no such requirement (mux-0 §6.3).
    if ([...requiresOf(m.channel(acc, room, roomOf(chat.jid))), ...requiresOf(chat)].some((ns) => ns !== CLEAR_NS)) return false;
    return {
        label: t('Channel notifications…'),
        icon: 'notifications',
        run: () => store.ui.open('mux-notify', { acc, room, jid: roomOf(chat.jid).toLowerCase() }),
    };
}

contribute('chat-header', 156, ({ acc, chat }, store) => [muxNotifyEntry(acc, chat, store)]);

/** A channel's level: its own choice or the room's default, and Reset to default. */
@customElement('aim-mux-notify')
export class AimMuxNotify extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }
            .source {
                margin: 0;
                color: var(--text-dim);
            }
            .deaf {
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .deaf span {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) room = '';
    @property({ type: String }) jid = '';
    @state() private busy = false;
    /** The level just picked, shown until the chat's row says it too (an encrypted channel's is the device's). */
    #picked: MuxLevel | '' = '';
    #offs: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const draw = () => this.requestUpdate();
        this.#offs = [mux(this.store).subscribe(draw), this.store.subscribe(draw)];
        // Whether a mention here rings with the app closed (closed-mentions.ts).
        const push = this.store.peekFeature<Push>('push');
        if (push) this.#offs.push(push.subscribe(draw));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#offs) off();
    }

    override render() {
        const m = mux(this.store);
        const row = m.subscriptionOf(this.acc, this.room, this.jid);
        const subs = m.subscriptions(this.acc, this.room);
        const now = m.levelOf(this.acc, this.room, this.jid);
        if (now === this.#picked) this.#picked = '';
        const level = this.#picked || now;
        const s = this.store.state;
        const chat = s.chats.find((c) => c.groupchat && roomOf(c.jid).toLowerCase() === this.jid.toLowerCase() && chatAcc(c, s.activeAccount) === this.acc);
        const deaf = closedMentionsLine(this.store, this.acc, chat, level);
        const fromRoom = row ? row.origin !== 'explicit' : true;
        const source = !subs
            ? t('Loading…')
            : fromRoom
              ? row?.hat
                  ? t('Default for {hat}', { hat: hatTitle(this.store, this.acc, this.room, row.hat) })
                  : t('Default')
              : t('Your choice');
        return html`<aim-sheet data-sheet="mux-notify" heading=${t('Channel notifications')}>
            <div class="settings">
                <section class="card">
                    <header><p class="source desc">${source}</p></header>
                    <div class="rows">
                        ${choiceRow<MuxLevel>({
                            title: t('Notify me about'),
                            name: 'mux-level',
                            options: LEVELS.map((l) => ({ label: levelLabel(l), value: l })),
                            value: level,
                            disabled: this.busy || !subs,
                            onPick: (v) => void this.#set(v),
                        })}
                        ${deaf
                            ? html`<div class="row deaf">
                                  <span class="desc">${deaf}</span>
                                  <button type="button" class="btn btn--quiet" ?disabled=${this.busy} @click=${() => void this.#set('all')}>${levelLabel('all')}</button>
                              </div>`
                            : nothing}
                        ${!fromRoom && m.hasDefaults(this.acc, this.room)
                            ? actionRow({ title: t('Reset to default'), cls: 'reset', disabled: this.busy, trailing: 'none', onClick: () => void this.#set('default') })
                            : nothing}
                    </div>
                </section>
            </div>
        </aim-sheet>`;
    }

    async #set(level: MuxLevel | 'default') {
        this.busy = true;
        const why = await mux(this.store).setSubscription(this.acc, this.room, this.jid, level);
        this.#picked = why || level === 'default' ? '' : level;
        this.busy = false;
    }
}

registerDialog('mux-notify', { surfaces: ['modal'], width: '400px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mux-notify .store=${store} .acc=${acc} .room=${String(props.room ?? '')} .jid=${String(props.jid ?? '')}></aim-mux-notify>`;
});

/**
 * The room's "Default notifications" (in its settings): a rule a row --
 * who, where, how much -- and a row to add one. Each change goes to the
 * room at once.
 */
@customElement('aim-mux-defaults')
export class AimMuxDefaults extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: block;
            }
            .rule {
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .rule .who {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .add {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                align-items: center;
            }
            .add select {
                min-width: 0;
                flex: 1 1 8em;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) room = '';
    @state() private hat = HAT_EVERYONE;
    @state() private category = '';
    @state() private level: MuxLevel = 'all';
    @state() private busy = false;
    #offs: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.#offs = [mux(this.store).subscribe(() => this.requestUpdate()), roomHats(this.store).subscribe(() => this.requestUpdate())];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#offs) off();
    }

    #categories(): string[] {
        const list = mux(this.store).channels(this.acc, this.room) ?? [];
        return [...new Set(list.filter((c) => (c.kind ?? 'text') === 'text' && c.category).map((c) => c.category!))].sort();
    }

    override render() {
        const m = mux(this.store);
        const d = m.defaultRules(this.acc, this.room);
        const rules = d?.rules ?? [];
        const where = (r: MuxDefaultRule) => (r.category ? r.category : t('All channels'));
        return html`<section class="card defaults" aria-label=${t('Default notifications')}>
            <header><h3>${t('Default notifications')}</h3></header>
            <div class="rows">
                ${rules.map(
                    (r, i) => html`<div class="row rule" data-rule=${i}>
                        <span class="who">${hatTitle(this.store, this.acc, this.room, r.hat)} · ${where(r)}</span>
                        <select
                            class="level"
                            aria-label=${t('Level')}
                            ?disabled=${this.busy}
                            .value=${r.level}
                            @change=${(e: Event) => void this.#save(withRule(rules, { ...r, level: (e.target as HTMLSelectElement).value as MuxLevel }))}
                        >
                            ${LEVELS.map((l) => html`<option value=${l} ?selected=${l === r.level}>${levelLabel(l)}</option>`)}
                        </select>
                        <button
                            type="button"
                            class="icon-btn remove"
                            title=${t('Remove')}
                            aria-label=${t('Remove')}
                            ?disabled=${this.busy}
                            @click=${() => void this.#save(rules.filter((_, j) => j !== i))}
                        >
                            ${icon('close', 18)}
                        </button>
                    </div>`,
                )}
                <div class="row add">
                    <select class="hat" aria-label=${t('Who')} @change=${(e: Event) => (this.hat = (e.target as HTMLSelectElement).value)}>
                        ${ruleHats(this.store, this.acc, this.room).map(
                            (u) => html`<option value=${u} ?selected=${u === this.hat}>${hatTitle(this.store, this.acc, this.room, u)}</option>`,
                        )}
                    </select>
                    <select class="category" aria-label=${t('Category')} @change=${(e: Event) => (this.category = (e.target as HTMLSelectElement).value)}>
                        <option value="" ?selected=${this.category === ''}>${t('All channels')}</option>
                        ${this.#categories().map((c) => html`<option value=${c} ?selected=${c === this.category}>${c}</option>`)}
                    </select>
                    <select class="new-level" aria-label=${t('Level')} @change=${(e: Event) => (this.level = (e.target as HTMLSelectElement).value as MuxLevel)}>
                        ${LEVELS.map((l) => html`<option value=${l} ?selected=${l === this.level}>${levelLabel(l)}</option>`)}
                    </select>
                    <button
                        type="button"
                        class="btn btn--quiet add-rule"
                        ?disabled=${this.busy || !d}
                        @click=${() => void this.#save(withRule(rules, { hat: this.hat, level: this.level, ...(this.category ? { category: this.category } : {}) }))}
                    >
                        ${icon('add', 18)}${t('Add')}
                    </button>
                </div>
            </div>
        </section>`;
    }

    async #save(rules: MuxDefaultRule[]) {
        this.busy = true;
        await mux(this.store).setDefaultRules(this.acc, this.room, rules);
        this.busy = false;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-mux-notify': AimMuxNotify;
        'aim-mux-defaults': AimMuxDefaults;
    }
}
