import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import type { SenderRef } from '../protocol/api.js';
import { isAnimation, messageAttachments, type Message, type Occupant } from '../protocol/model.js';
import { isGatewayFileUrl } from '../state/attachments.js';
import { trustedSenders } from '../state/trusted-senders.js';
import { errorText } from '../state/observable.js';
import { t } from '../i18n/index.js';
import { bareJid } from './jid.js';

/**
 * "Always download from": a person's files come by themselves as a mutual
 * contact's do (`state/trusted-senders.ts`), whatever "Auto-download from
 * contacts" says. Offered in a person's menu (contact info's More for a
 * one-to-one chat, a room member's menu) and on a picture that waited for a
 * tap (`trustOffer`). Not for a mutual contact or ourselves, nor for a
 * room's occupant the room shows neither a JID nor an occupant id for, nor
 * for a room speaking itself but a channel (`TrustedSenders.kept`).
 */
export function autoDownloadItem(store: Store, acc: string, who: SenderRef, nick = ''): MenuItem | false {
    const trust = trustedSenders(store);
    if (!acc || !trust.kept(acc, who) || isMutual(store, acc, who.jid ?? '')) return false;
    const on = trust.trusts(acc, who);
    return {
        label: t('Always download files'),
        icon: 'download',
        toggle: true,
        checked: on,
        run: () => void trust.setTrusted(acc, who, !on, nick).catch((err: unknown) => store.ui.toast(errorText(err))),
    };
}

/** Ourselves, or a contact at subscription both: their files come already. */
function isMutual(store: Store, acc: string, jid: string): boolean {
    const j = jid ? bareJid(jid).toLowerCase() : '';
    return !!j && (j === bareJid(acc).toLowerCase() || store.state.roster.some((r) => r.jid.toLowerCase() === j && r.subscription === 'both'));
}

/** A picture's "Always download from NAME": who it names and what a tap does. */
export interface TrustOffer {
    name: string;
    run: () => void;
}

/** One offer per store and person, so an unchanged row is handed the same value and not drawn again. */
const offers = new WeakMap<Store, Map<string, TrustOffer>>();

/**
 * The offer for an incoming message's pictures that may wait for a tap,
 * or null: the sender a stranger (or a contact not mutual), named by the
 * real JID (a one-to-one chat, a room that shows it) or by the room's
 * occupant id, and not trusted yet. A gateway's file never comes by
 * itself, so it offers nothing. The row shows it only while a picture
 * waits (`aim-trust-pill`).
 */
export function trustOffer(
    store: Store | null,
    acc: string,
    chat: string,
    groupchat: boolean,
    m: Message,
    author: string,
    here: readonly Occupant[] | undefined,
): TrustOffer | null {
    if (!store || !acc || m.is_outgoing || m.sticker) return null;
    const waits = messageAttachments(m).some(
        (a) => !!a.url && !isGatewayFileUrl(a.url) && (a.type === 'image' || a.kind === 'video_note' || isAnimation(a)),
    );
    if (!waits) return null;
    const from = m.from_jid || chat;
    let who: SenderRef;
    let nick = '';
    if (groupchat) {
        const slash = from.indexOf('/');
        nick = slash < 0 ? m.nick || '' : from.slice(slash + 1);
        const occ = m.occupant_id ?? '';
        const o = occ ? here?.find((x) => x.occupant_id === occ) : here?.find((x) => x.nick === nick);
        const real = o?.jid ? bareJid(o.jid) : '';
        who = { ...(real ? { jid: real } : {}), room: bareJid(chat), ...(occ ? { occupantId: occ } : {}) };
    } else {
        // A room's private chat (`room/nick`): the room's JID names nobody.
        if (chat.includes('/')) return null;
        who = { jid: bareJid(from) };
    }
    const trust = trustedSenders(store);
    if (!trust.kept(acc, who) || isMutual(store, acc, who.jid ?? '') || trust.trusts(acc, who)) return null;
    const name = author || nick || who.jid || '';
    const key = `${acc}\n${who.jid ?? ''}\n${who.room ?? ''}\n${who.occupantId ?? ''}\n${name}`;
    let mine = offers.get(store);
    if (!mine) offers.set(store, (mine = new Map()));
    let offer = mine.get(key);
    if (!offer) {
        if (mine.size > 500) mine.clear();
        offer = {
            name,
            run: () => void trust.setTrusted(acc, who, true, nick).catch((err: unknown) => store.ui.toast(errorText(err))),
        };
        mine.set(key, offer);
    }
    return offer;
}

/**
 * "Always download from NAME" on a picture that waited for a tap: under
 * the download over its blurred thumbnail, or (`inline`) under the card
 * drawn when there is no thumbnail.
 */
@customElement('aim-trust-pill')
export class AimTrustPill extends LitElement {
    @property({ attribute: false }) offer: TrustOffer | null = null;
    @property({ type: Boolean, reflect: true }) inline = false;
    /** The offer taken: gone at once, before the row is drawn again without it. */
    @state() private taken: TrustOffer | null = null;

    static override styles = css`
        :host {
            position: absolute;
            left: 50%;
            bottom: 8px;
            transform: translateX(-50%);
            max-width: calc(100% - 16px);
            z-index: 1;
        }
        :host([inline]) {
            position: static;
            display: block;
            transform: none;
            max-width: 100%;
            margin-top: 4px;
        }
        button {
            display: block;
            max-width: 100%;
            overflow: hidden;
            padding: 2px 8px;
            border: 0;
            border-radius: 999px;
            background: rgb(0 0 0 / 45%);
            color: #fff;
            font: inherit;
            font-size: 0.8em;
            white-space: nowrap;
            text-overflow: ellipsis;
            cursor: pointer;
        }
        :host([inline]) button {
            padding: 0;
            background: none;
            color: var(--accent, inherit);
        }
        button:hover {
            text-decoration: underline;
        }
    `;

    override render() {
        const o = this.offer;
        if (!o || this.taken === o) return html``;
        const words = t('Always download from {name}', { name: o.name });
        return html`<button
            type="button"
            class="trust-pill"
            title=${words}
            @click=${(e: Event) => {
                e.stopPropagation();
                this.taken = o;
                o.run();
            }}
        >
            ${words}
        </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-trust-pill': AimTrustPill;
    }
}
