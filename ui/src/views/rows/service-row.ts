import { keyOf, replyKey } from '../../protocol/message-key.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { isSubscriptionType, isUnknownNotice, subscriptionLine, type Message } from '../../protocol/model.js';
import { formatLocale, t, tn } from '../../i18n/index.js';
import { appsOff } from '../../state/webxdc-switch.js';
import { cardEvent } from './card-styles.js';
import { ephemeralLabel } from '../../state/ephemeral.js';
import { ttlLabel } from '../../state/mtproto.js';
import { sharedStyles } from '../shared-styles.js';
import { icon, type IconName } from '../icon.js';

/**
 * What a network says happened in a chat rather than what someone wrote
 * (https://ns.another.im/service/0: a gateway's pin, timer, screenshot,
 * a contact who joined, a theme, a gift), and a Telegram secret chat's own
 * notices (`mtproto_ttl`, `mtproto_screenshot`) and a disappearing-messages
 * timer set (XEP-0466, `ephemeral_timer`): one centred, muted line,
 * as the OMEMO notice is, in the reader's language from `kind`, `actor` and
 * `attrs` -- the sender's English `body` only for a kind we do not know. A
 * pin's line is a button to the pinned message (its `reply_to_id`). A
 * members-only room's change in who belongs (libtacky's
 * `muc_membership`) is one too, several of one kind together on one line
 * (`names`). What an app of the chat says (`webxdc_info`) is a button that
 * opens the app where the line leads, led by who sent it (`infoActor`).
 */
@customElement('aim-service-row')
export class AimServiceRow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                justify-content: center;
                padding: 4px var(--gutter);
            }

            .pill {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                max-width: 100%;
                padding: 3px 12px;
                border: var(--hairline-width, 1px) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-dim);
                font: inherit;
                font-size: var(--font-size-system);
                text-align: center;
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
                overflow-wrap: anywhere;
            }

            button.pill {
                cursor: pointer;
            }

            button.pill:hover,
            button.pill:focus-visible {
                color: var(--text-primary);
            }

            .pill .icon {
                flex: none;
                opacity: 0.8;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;
    /** Who did it, as the chat names them; '' falls back to the actor's JID. */
    @property() actor = '';
    /** The actor is this account. */
    @property({ type: Boolean }) own = false;
    /** The network the chat goes through (Telegram), for "joined Telegram"; '' for none known. */
    @property() network = '';
    /** `muc_membership`: everyone the line names, the row's own first; empty for the row's alone. */
    @property({ attribute: false }) names: readonly string[] = [];

    override render() {
        const m = this.message;
        if (!m) return nothing;
        const line =
            m.content?.type === 'muc_membership'
                ? membershipText(m.content.kind ?? '', this.names.length ? this.names : [this.actor || membershipName(m)], m.content.new_nick ?? '') ||
                  (m.content.body ?? '')
                : serviceText(m, this.actor, this.own, this.network);
        const glyph = serviceIcon(m);
        if (m.content?.type === 'service' && m.content.kind === 'pin' && replyKey(m)) {
            return html`<button class="pill" type="button" title=${t('Go to the message')} @click=${this.#goto}>
                ${icon(glyph, 14)}<span class="what">${line}</span>
            </button>`;
        }
        if (m.content?.type === 'webxdc_info' && m.content.app_id) {
            return html`<button class="pill" type="button" title=${appsOff() ? t('Apps are off in the browser') : t('Open')} @click=${this.#openApp}>
                ${icon(glyph, 14)}<span class="what">${line}</span>
            </button>`;
        }
        return html`<div class="pill" role="note">${icon(glyph, 14)}<span class="what">${line}</span></div>`;
    }

    #openApp = (e: Event) => {
        e.stopPropagation();
        if (this.message) cardEvent(this, keyOf(this.message), { action: 'app-open-at' });
    };

    #goto = (e: Event) => {
        e.stopPropagation();
        const m = this.message;
        if (m) this.dispatchEvent(new CustomEvent('goto-reply', { detail: { key: keyOf(m) }, bubbles: true, composed: true }));
    };
}

function serviceIcon(m: Message): IconName {
    const c = m.content;
    if (c?.type === 'mtproto_ttl' || c?.type === 'ephemeral_timer') return 'timer';
    if (c?.type === 'mtproto_screenshot') return 'image';
    if (c?.type === 'schedule_cancelled') return 'schedule';
    if (c?.type === 'webxdc_info') return 'apps';
    if (isSubscriptionType(c?.type)) return 'personAdd';
    if (c?.type === 'muc_membership') {
        switch (c.kind) {
            case 'joined':
                return 'personAdd';
            case 'left':
                return 'logout';
            case 'removed':
                return 'personRemove';
            case 'banned':
                return 'block';
            case 'renamed':
                return 'edit';
            default:
                return 'info';
        }
    }
    switch (c?.kind) {
        case 'pin':
            return 'pushPin';
        case 'ttl':
            return 'timer';
        case 'screenshot':
            return 'image';
        case 'joined':
            return 'personAdd';
        case 'gift':
            return 'star';
        case 'theme':
            return 'palette';
        case 'photo-suggested':
            return 'person';
        default:
            return 'info';
    }
}

function attr(m: Message, name: string): string {
    const v = m.content?.attrs?.[name];
    return v === undefined || v === null ? '' : String(v);
}

/**
 * Who a service row names, as the chat calls them: the row's `actor`, a
 * timer notice's `by`, else (in a 1:1 chat) its sender. In a room a timer's
 * `by` is room/nick, the occupant who set it, named by the nick, never as
 * the room; the room's own JID is the
 * room's name. `name` turns a bare JID into a contact's name.
 */
export function serviceActor(
    m: Message,
    chat: { jid: string; name?: string; groupchat?: boolean },
    name: (bare: string) => string,
): string {
    const by = m.content?.type === 'ephemeral_timer' && m.content.by !== 'me' ? (m.content.by ?? '') : '';
    const actor = m.content?.actor || by || (chat.groupchat ? '' : (m.from_jid ?? ''));
    if (chat.groupchat && by && by.includes('/') && !m.content?.actor) return by.slice(by.indexOf('/') + 1);
    const bare = actor.split('/')[0] ?? '';
    if (!bare) return '';
    const room = chat.jid.replace(/\?join$/, '');
    if ((bare === chat.jid || bare === room) && chat.name) return chat.name;
    return name(bare);
}

/**
 * Who a `webxdc_info` row names: us, a room's member by the nick, a
 * contact by the chat's name for them; '' on a row stored before libtacky
 * 1.5-rc7, which said nobody. `name` as `serviceActor` has it, `member`
 * a room's name for `nick`.
 */
export function infoActor(m: Message, chat: { jid: string; name?: string }, name: (bare: string) => string, member: (nick: string) => string): string {
    const c = m.content;
    if (c?.own === true || (c?.own as unknown) === 1) return t('You');
    if (c?.nick) return member(c.nick);
    if (!c?.jid) return '';
    return c.jid === chat.jid && chat.name ? chat.name : name(c.jid);
}

/**
 * A service row's line in the reader's language. `who` is the actor as the
 * chat names them (the row's own sender when it named nobody); `own` says
 * the actor is the reader, which reads "You ...".
 */
export function serviceText(m: Message, who: string, own: boolean, network = ''): string {
    const c = m.content;
    if (!c) return '';
    // A notice of a kind this app does not know: libtacky's English line.
    if (isUnknownNotice(m)) return c.body ?? '';
    // An app's words are those of whoever sent the update: anybody in the chat can.
    if (c.type === 'webxdc_info') return who ? `${who}: ${c.body ?? ''}` : (c.body ?? '');
    const name = who || c.actor || m.nick || (m.from_jid ?? '').split('/')[0] || '';
    if (c.type === 'mtproto_ttl') {
        const seconds = Number(c.seconds ?? 0) || 0;
        const me = c.by === 'me';
        if (!seconds) return me ? t('You turned off the self-destruct timer') : t('{name} turned off the self-destruct timer', { name });
        const time = ttlLabel(seconds);
        return me ? t('You set the self-destruct timer to {time}', { time }) : t('{name} set the self-destruct timer to {time}', { name, time });
    }
    if (c.type === 'ephemeral_timer') {
        // XEP-0466: a chat's disappearing-messages timer, set by us or by them.
        const seconds = Number(c.seconds ?? 0) || 0;
        const me = own || c.own === true || c.by === 'me' || (!c.by && m.is_outgoing);
        if (!seconds) return me ? t('You turned off disappearing messages') : t('{name} turned off disappearing messages', { name });
        const time = ephemeralLabel(seconds);
        return me
            ? t('You set messages to disappear after {time}', { time })
            : t('{name} set messages to disappear after {time}', { name, time });
    }
    if (isSubscriptionType(c.type)) return subscriptionLine(c);
    if (c.type === 'schedule_cancelled') {
        // libtacky cancelled what was scheduled here: it would have gone unencrypted.
        const n = Math.max(1, Number(c.count) || 1);
        return tn('Scheduled message cancelled: it would have gone unencrypted', '{n} scheduled messages cancelled: they would have gone unencrypted', n, { n });
    }
    if (c.type === 'mtproto_screenshot') {
        return c.by === 'me' ? t('You took a screenshot') : t('{name} took a screenshot', { name });
    }
    switch (c.kind) {
        case 'pin': {
            const what = (m.reply_body ?? '').split('\n')[0]?.trim() ?? '';
            if (what) return own ? t('You pinned “{what}”', { what }) : t('{name} pinned “{what}”', { name, what });
            return own ? t('You pinned a message') : t('{name} pinned a message', { name });
        }
        case 'ttl': {
            const seconds = Number(attr(m, 'period')) || 0;
            if (!seconds) return own ? t('You turned off auto-delete') : t('{name} turned off auto-delete', { name });
            const time = ttlLabel(seconds);
            return own ? t('You set messages to auto-delete after {time}', { time }) : t('{name} set messages to auto-delete after {time}', { name, time });
        }
        case 'screenshot':
            return own ? t('You took a screenshot') : t('{name} took a screenshot', { name });
        case 'joined':
            return network ? t('{name} joined {network}', { name, network }) : t('{name} joined', { name });
        case 'theme': {
            const emoji = attr(m, 'emoji');
            if (emoji) return own ? t('You changed the chat theme to {emoji}', { emoji }) : t('{name} changed the chat theme to {emoji}', { name, emoji });
            return own ? t('You changed the chat theme') : t('{name} changed the chat theme', { name });
        }
        case 'gift': {
            const text = attr(m, 'text');
            const line = own ? t('You sent a gift') : t('{name} sent you a gift', { name });
            return text ? `${line}: ${text}` : line;
        }
        case 'photo-suggested':
            return own ? t('You suggested a profile photo') : t('{name} suggested a profile photo', { name });
        case 'custom':
            return attr(m, 'text') || c.body || '';
        default:
            return c.body ?? '';
    }
}

/** A membership row's person as libtacky names them (its `name`), else the room's nick, else the JID's local part; a nick change's old nick. */
export function membershipName(m: Message): string {
    const c = m.content;
    if (c?.kind === 'renamed' && c.nick) return c.nick;
    return c?.name || c?.nick || (c?.jid ?? '').split('@')[0] || c?.jid || '';
}

function nameList(names: readonly string[]): string {
    try {
        return new Intl.ListFormat(formatLocale(), { style: 'long', type: 'conjunction' }).format(names);
    } catch {
        return names.join(', ');
    }
}

/**
 * A members-only room's change in who belongs (libtacky's
 * `muc_membership`), for one person or several of one kind together: two or
 * three by name, more as the first two and how many others. '' for a kind
 * it does not know, whose row's body says it instead.
 */
export function membershipText(kind: string, names: readonly string[], newNick = ''): string {
    const name = names[0] ?? '';
    if (kind === 'renamed') return t('{name} is now {nick}', { name, nick: newNick });
    if (names.length <= 1) {
        switch (kind) {
            case 'joined':
                return t('{name} joined', { name });
            case 'left':
                return t('{name} left', { name });
            case 'removed':
                return t('{name} was removed', { name });
            case 'banned':
                return t('{name} was banned', { name });
            default:
                // A kind a later libtacky adds: the row's own English body (the caller's), never a bare name.
                return '';
        }
    }
    const shown = names.length > 3 ? [...names.slice(0, 2), tn('{n} other', '{n} others', names.length - 2)] : [...names];
    const list = nameList(shown);
    switch (kind) {
        case 'joined':
            return t('{names} joined', { names: list });
        case 'left':
            return t('{names} left', { names: list });
        case 'removed':
            return t('{names} were removed', { names: list });
        case 'banned':
            return t('{names} were banned', { names: list });
        default:
            return '';
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-service-row': AimServiceRow;
    }
}
