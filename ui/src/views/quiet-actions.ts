import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tc } from '../i18n/index.js';
import { isNotice, sameChat, type ChatEntry } from '../protocol/model.js';
import { REPORT_IDS, blocking } from '../state/blocking.js';
import { reason } from '../state/reason.js';
import { isPm } from '../state/muc-pm.js';
import { MUTE_CHOICES, chatLevel, isMutedByUser, isQuiet, muteEnd, mutes, roomNotifyMode, type ChatLevel, type RoomNotifyMode } from '../state/mute.js';
import { closedMentionsLine } from '../state/closed-mentions.js';
import { stamp } from './format.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { gateStyles, registerComposerGate } from './composer-gates.js';
import { icon } from './icon.js';
import { contribute } from './menus.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { choiceRow, settingsStyles } from './settings-rows.js';
import './sheet.js';
import { isMtproto } from '../state/mtproto.js';
import { isSecret } from '../state/secret-chat.js';
import { isSelfChat } from '../state/self-chat.js';
import { shownJid } from '../protocol/jid.js';
import { chatNameOf } from '../state/person-name.js';

/*
 * Muting and blocking, from the menus (NOTIFY.md §2, §4): "Mute…" opens a
 * small sheet with the four durations, "Unmute" flips it back; "Block…"
 * asks first (a stranger with Conversations' "Report this XMPP address for
 * spamming" box, XEP-0377), "Unblock" does not; a blocked contact's composer gives way to
 * an Unblock button, and the Privacy card's "Blocked contacts…" lists them.
 */

/** The label of a mute choice, in words the menu can show. */
export function muteChoiceLabel(id: string): string {
    switch (id) {
        case '1h':
            return t('For 1 hour');
        case '8h':
            return t('For 8 hours');
        case '1d':
            return t('For 1 day');
        default:
            return t('Until I turn it back on');
    }
}

/**
 * Unmute for a chat the user muted (`isMutedByUser`: a room silenced, for a
 * time or not), Mute… for the rest -- a room at its default (muted with
 * mentions through) or on mentions only for a time included, whose sheet
 * then silences it. A room's sheet is told its mode, which decides whether
 * it offers mentions only.
 */
export function muteEntry(acc: string, chat: ChatEntry, store: Store): MenuItem {
    if (isMutedByUser(chat)) {
        return { label: tc('chat notifications', 'Unmute'), icon: 'volumeUp', run: () => mutes(store).unmute(acc, chat.jid) };
    }
    const mode = roomNotifyMode(chat);
    return {
        label: t('Mute…'),
        icon: 'notificationsOff',
        run: () =>
            store.ui.open('mute-chat', { acc, jid: chat.jid, name: chat.name || chatNameOf(store, acc, chat.jid), ...(chat.groupchat ? { room: mode ?? 'every' } : {}) }),
    };
}

/** The icon a chat's level draws: the crossed bell off, the crossed speaker quiet, the bell else. */
export function levelIcon(level: ChatLevel) {
    return level === 'off' ? 'notificationsOff' : level === 'quiet' ? 'volumeOff' : 'notifications';
}

/**
 * The chat's Notifications levels, the workspaces' words (workspace-rail.ts):
 * All messages; for a room Mentions only (its default); Quiet, every message
 * with no sound, a mention still ringing (libtacky 1.3); Off…, the mute
 * sheet's durations, silencing everything. The one in force is checked, a
 * level with an end says until when.
 */
export function levelItems(acc: string, chat: ChatEntry, store: Store, now = Date.now()): MenuItem[] {
    const level = chatLevel(chat, now);
    const m = mutes(store);
    const until = endWords(chat, now);
    const room = !!chat.groupchat;
    // In force, by choice or as a room's default, in an encrypted room: what it does not do; All messages stands above it.
    const deaf = closedMentionsLine(store, acc, chat, level);
    const items: Array<MenuItem | false> = [
        { label: t('All messages'), icon: 'notifications', checked: level === 'all', run: () => m.all(acc, chat.jid, room) },
        room && {
            label: t('Mentions only'),
            icon: 'notifications',
            checked: level === 'mentions',
            ...(level === 'mentions' && until ? { trail: until } : {}),
            ...(deaf ? { subtitle: deaf, whole: true } : {}),
            run: () => m.mentionsOnly(acc, chat.jid),
        },
        { label: t('Quiet'), icon: 'volumeOff', checked: level === 'quiet', run: () => m.quiet(acc, chat.jid) },
        {
            label: t('Off…'),
            icon: 'notificationsOff',
            checked: level === 'off',
            ...(level === 'off' && until ? { trail: until } : {}),
            run: () => store.ui.open('mute-chat', { acc, jid: chat.jid, name: chat.name || chatNameOf(store, acc, chat.jid), ...(room ? { room: 'off' } : {}) }),
        },
    ];
    return items.filter((i): i is MenuItem => !!i);
}

/**
 * The chat menus' one entry for notifications: Notifications, opening its
 * levels in the menu's place (`levelItems`).
 */
export function notificationsEntry(acc: string, chat: ChatEntry, store: Store): MenuItem {
    // Asks a room's encryption now, so the levels have it when they open.
    closedMentionsLine(store, acc, chat);
    return {
        label: t('Notifications'),
        icon: levelIcon(chatLevel(chat)),
        more: true,
        stay: true,
        run: () => {
            const at = store.ui.state.menu;
            const title = chat.name || chatNameOf(store, acc, chat.jid);
            if (at) store.ui.menu({ x: at.x, y: at.y, ...(at.above === undefined ? {} : { above: at.above }), ...(at.up ? { up: true } : {}), title, items: levelItems(acc, chat, store) });
            else store.ui.closeMenu();
        },
    };
}

// Not the chat with ourselves: nobody there to be quiet about.
contribute('chat-row', 120, ({ acc, chat }, store) => (isSelfChat(chat, acc) ? [] : [notificationsEntry(acc, chat, store)]), 'act');
contribute('chat-header', 155, ({ acc, chat }, store) => (isSelfChat(chat, acc) ? [] : [notificationsEntry(acc, chat, store)]));

function blockEntry(acc: string, jid: string, store: Store, name: string): MenuItem | false {
    const b = blocking(store);
    if (!b.supported(acc)) return false;
    if (b.isBlocked(acc, jid)) {
        return { label: t('Unblock'), icon: 'block', separator: true, run: () => b.unblock(acc, jid) };
    }
    return {
        label: t('Block…'),
        icon: 'block',
        danger: true,
        separator: true,
        run: () => void confirmBlock(store, acc, jid, name),
    };
}

/**
 * Someone not in the roster: a stranger whose chat this is, or who asks to
 * be a contact. Decline's spam box is theirs; a contact or a room never
 * gets it.
 */
export function isStranger(store: Store, acc: string, jid: string): boolean {
    const bare = jid.split('/')[0]!;
    if (!bare.includes('@') || bare === acc) return false;
    const s = store.state;
    const entry = s.chats.find((c) => sameChat(c, acc, bare));
    if (entry && (entry.groupchat || isPm(entry) || isMtproto(entry))) return false;
    if (entry) return entry.source !== 'roster';
    // The roster held is the active account's; another's is not known here.
    return s.activeAccount === acc && !s.roster.some((r) => r.jid === bare);
}

/**
 * A person Block…'s spam box may report, as Conversations offers it on any
 * block (BlockContactDialog.java): a contact or a stranger alike, a gateway
 * user. Never ourselves, a server or a room: a room has no Block… today (its
 * menus leave it out; it is left or muted), and blocking a room's address
 * would only drop its stanzas, not report a person. Nor a room occupant's
 * private chat: Blocking keeps bare JIDs, so blocking and reporting one would
 * block and report the whole room. Nor a
 * Telegram secret chat, whose messages have no stanza ids to report.
 */
export function isReportable(store: Store, acc: string, jid: string): boolean {
    const bare = jid.split('/')[0]!;
    if (!bare.includes('@') || bare === acc) return false;
    // The chat itself first: a private chat's full JID, before its room's.
    const chats = store.state.chats;
    const entry = chats.find((c) => sameChat(c, acc, jid)) ?? chats.find((c) => sameChat(c, acc, bare));
    if (!entry) return true;
    return !entry.groupchat && !isPm(entry) && !isMtproto(entry);
}

/**
 * The server ids (XEP-0359) of the reported person's own messages in their
 * open chat, the most recent REPORT_IDS, for the server's admins to find: what
 * they sent us, never a call row or a notice of ours. None when the chat is
 * not open.
 */
export function reportIds(store: Store, acc: string, jid: string): string[] {
    const s = store.state;
    if (s.activeAccount !== acc || s.openChat !== jid) return [];
    return s.messages
        .filter((m) => !m.is_outgoing && !m.retracted && !!m.server_id && m.content?.type !== 'call' && !isNotice(m))
        .slice(-REPORT_IDS)
        .map((m) => m.server_id!);
}

/** The box Block… (anyone) and Decline (a stranger) offer, in Conversations' words (dialog_block_contact.xml). */
function spamOption(sub?: string) {
    return { label: t('Report this XMPP address for spamming'), ...(sub ? { sub } : {}) };
}

/**
 * Report someone as spam: libtacky's `blocking report`, reason spam,
 * with their latest messages' ids, which blocks them too. A toast says
 * what happened; false when the server refused.
 */
export async function reportSpammer(store: Store, acc: string, jid: string): Promise<boolean> {
    try {
        await blocking(store).reportSpam(acc, jid, reportIds(store, acc, jid));
    } catch (err) {
        store.ui.toast(t('Could not send the report: {reason}', { reason: reason(err) }), 5000);
        return false;
    }
    store.ui.toast(t('Reported and blocked'), 3500);
    return true;
}

/**
 * Block…'s question. On a server that takes spam reports (XEP-0377) it
 * carries Conversations' box, off, for anyone not yet blocked whom
 * `isReportable` allows, contact or not, as Conversations has it: ticked,
 * the block goes as a spam report with their
 * messages (`reportSpammer`); unticked, or without the box, a plain
 * `blocking block`.
 */
export async function confirmBlock(store: Store, acc: string, jid: string, name: string): Promise<void> {
    const b = blocking(store);
    const title = t('Block {name}?', { name });
    const text = t("They can't message or call you and are not told. You can unblock them any time.");
    if (!b.isBlocked(acc, jid) && isReportable(store, acc, jid) && (await b.canReport(acc))) {
        const answer = await store.ui.confirmOption({ title, text, option: spamOption(), confirm: t('Block'), danger: true });
        if (!answer) return;
        if (answer.checked) await reportSpammer(store, acc, jid);
        else b.block(acc, jid);
        return;
    }
    const ok = await store.ui.confirm({ title, text, confirm: t('Block'), danger: true });
    if (ok) b.block(acc, jid);
}

/**
 * Decline's question for a stranger's contact request on a server that
 * takes spam reports: the same box, off. Resolves whether to decline (false
 * on cancel); ticked, they are reported and blocked first. Anyone else's
 * request is declined at once.
 */
export async function confirmDecline(store: Store, acc: string, jid: string, name: string): Promise<boolean> {
    if (!isStranger(store, acc, jid) || !(await blocking(store).canReport(acc))) return true;
    const answer = await store.ui.confirmOption({
        title: t('Decline {name}?', { name }),
        option: spamOption(t('They are blocked too.')),
        confirm: t('Decline'),
    });
    if (!answer) return false;
    if (answer.checked) await reportSpammer(store, acc, jid);
    return true;
}

// A contact's only: not a room, nor one of its occupants in a private
// message, nor ourselves.
const blocks = (acc: string, chat: ChatEntry) => !chat.groupchat && !isPm(chat) && !isMtproto(chat) && !isSecret(chat) && !isSelfChat(chat, acc);
contribute('chat-row', 500, ({ acc, chat }, store) => [blocks(acc, chat) && blockEntry(acc, chat.jid, store, chat.name || chatNameOf(store, acc, chat.jid))], 'remove');
contribute('chat-header', 350, ({ acc, chat }, store) => [blocks(acc, chat) && blockEntry(acc, chat.jid, store, chat.name || chatNameOf(store, acc, chat.jid))]);
// Contact info mutes from its Mute / Unmute tile (contact-info.ts), with this same entry.

/** The composer of a blocked contact: nothing goes out until they are unblocked. */
registerComposerGate(({ store, acc, chat }) => {
    if (chat.groupchat || !blocking(store).isBlocked(acc, chat.jid)) return null;
    return html`<aim-blocked-gate .store=${store} .acc=${acc} .jid=${chat.jid}></aim-blocked-gate>`;
});

@customElement('aim-blocked-gate')
export class AimBlockedGate extends LitElement {
    // sharedStyles carries .btn: the shadow root sees no other.
    static override styles = [
        sharedStyles,
        gateStyles,
        css`
            :host {
                justify-content: space-between;
                gap: 12px;
            }
        `,
    ];
    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    @property() jid = '';

    override render() {
        return html`<span class="why">${t('You blocked this contact. They cannot message you.')}</span>
            <button class="btn btn--quiet unblock" @click=${() => this.store && blocking(this.store).unblock(this.acc, this.jid)}>
                ${t('Unblock')}
            </button>`;
    }
}

/*
 * The two small sheets are drawn as the Preferences are (settings-rows.ts):
 * a card of rows, each row a whole-width button, so a duration to pick or a
 * contact to unblock reads like any other setting.
 */
@customElement('aim-mute-sheet')
export class AimMuteSheet extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-body: var(--background);
            }
        `,
    ];
    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    @property() jid = '';
    @property() name = '';
    /**
     * A room's mode when the sheet opened (`roomNotifyMode`); '' for a 1:1
     * chat; `off` from the Notifications levels' Off…, which silences
     * everything (Mentions only is a level of its own there).
     */
    @property() room: RoomNotifyMode | 'off' | '' = '';
    /** For a room on every message: what the mute silences, mentions only being the default. */
    @state() private keep: 'mentions' | 'none' | '' = '';

    /**
     * What a room's mute keeps: on every message the person picks, mentions
     * only first; already on mentions only there is nothing between, so the
     * mute silences everything and the sheet says so. Null for a 1:1 chat.
     */
    get silences(): 'mentions' | 'none' | null {
        if (!this.room) return null;
        if (this.room === 'off' || !roomOffersMentions(this.room)) return 'none';
        return this.keep || 'mentions';
    }

    override render() {
        const what = this.silences;
        const desc =
            what === 'mentions'
                ? t('Only mentions notify until the time is up.')
                : what === 'none' && this.room
                  ? t('No notifications from this room, mentions included.')
                  : t('No notifications from this chat.');
        return html`<aim-sheet data-sheet="mute-chat" heading=${t('Mute {name}', { name: this.name || shownJid(this.jid) })}>
            <div class="settings">
                ${this.room && this.room !== 'off' ? this.#roomCard(what!) : nothing}
                <section class="card" aria-label=${t('For how long')}>
                    <header>
                        <h3>${t('For how long')}</h3>
                        <p class="desc">${desc}</p>
                    </header>
                    <div class="rows">
                        ${MUTE_CHOICES.map(
                            (c) => html`<button type="button" class="row action choice" data-choice=${c.id} @click=${() => this.#pick(c.until)}>
                                <span class="text"><span class="title">${muteChoiceLabel(c.id)}</span></span>
                            </button>`,
                        )}
                    </div>
                </section>
            </div>
        </aim-sheet>`;
    }

    /** A room's card over the durations: what to silence, or why it is everything. */
    #roomCard(what: 'mentions' | 'none') {
        return html`<section class="card" aria-label=${t('What to silence')}>
            <header>
                <h3>${t('What to silence')}</h3>
                ${roomOffersMentions(this.room as RoomNotifyMode)
                    ? nothing
                    : html`<p class="desc">${t('This room notifies only on mentions, so muting silences those too.')}</p>`}
            </header>
            ${roomOffersMentions(this.room as RoomNotifyMode)
                ? html`<div class="rows">
                      ${choiceRow<'mentions' | 'none'>({
                          title: t('While muted'),
                          name: 'mute-keep',
                          options: [
                              { label: t('Mentions only'), value: 'mentions' },
                              { label: t('Silence everything'), value: 'none' },
                          ],
                          value: what,
                          onPick: (v) => (this.keep = v),
                      })}
                  </div>`
                : nothing}
        </section>`;
    }

    #pick(until: number | 'never') {
        if (this.store) {
            const what = this.silences;
            if (what === null) mutes(this.store).mute(this.acc, this.jid, until);
            else mutes(this.store).mute(this.acc, this.jid, until, what === 'mentions');
            this.store.ui.closeKind('mute-chat');
        }
    }
}

/**
 * Whether a room's mute sheet offers "Mentions only": only from every
 * message. A room already on mentions only (its default, or for a time)
 * has nothing between that and silence, so its mute silences everything.
 */
export function roomOffersMentions(mode: RoomNotifyMode | 'off' | ''): boolean {
    return mode === 'every';
}

registerDialog('mute-chat', { surfaces: ['modal'], width: '420px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mute-sheet
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .name=${String(props.name ?? '')}
        .room=${(String(props.room ?? '') as RoomNotifyMode | 'off' | '')}
    ></aim-mute-sheet>`;
});

@customElement('aim-blocked-sheet')
export class AimBlockedSheet extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element (as every other sheet's). */
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-body: var(--background);
            }

            ul.rows {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            li.row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
            }

            .jid {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }
        `,
    ];
    @property({ attribute: false }) store?: Store;
    @property() acc = '';
    @state() private tick = 0;
    #off: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        if (this.store) {
            const b = blocking(this.store);
            this.#off = b.subscribe(() => (this.tick += 1));
            void b.refresh(this.acc, 30_000);
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = null;
    }

    override render() {
        const b = this.store ? blocking(this.store) : null;
        const list = b?.list(this.acc) ?? [];
        const note = !b || !b.supported(this.acc) ? t('This server does not offer blocking.') : list.length ? '' : t('Nobody is blocked.');
        return html`<aim-sheet data-sheet="blocked-contacts" heading=${t('Blocked contacts')}>
            <div class="settings">
                <section class="card" aria-label=${t('Blocked contacts')}>
                    <header>
                        <h3>${t('Blocked contacts')}</h3>
                        <p class="desc">${t('They cannot message or call you, and are not told.')}</p>
                    </header>
                    ${note
                        ? html`<div class="rows"><p class="row note caption">${note}</p></div>`
                        : html`<ul class="rows">
                              ${list.map(
                                  (jid) => html`<li class="row">
                                      <span class="jid">${shownJid(jid)}</span>
                                      <button class="btn btn--quiet unblock" @click=${() => b!.unblock(this.acc, jid)}>${t('Unblock')}</button>
                                  </li>`,
                              )}
                          </ul>`}
                </section>
            </div>
        </aim-sheet>`;
    }
}

registerDialog('blocked-contacts', { surfaces: ['modal'], width: '480px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-blocked-sheet .store=${store} .acc=${acc}></aim-blocked-sheet>`;
});

/** The end of a mute in words for a mark's title: a time today, a weekday this week, a date after. */
function endWords(c: ChatEntry, now: number): string {
    const end = muteEnd(c);
    return end === null ? '' : stamp(end * 1000, now);
}

/**
 * What a row's marks say of its notifications: the crossed bell on a chat
 * the user silenced (`isMutedByUser`; "Muted until …" when it ends), the
 * bell on a room on every message, an @ on a room on mentions only for a
 * time ("Mentions only until …"); a room at its default, mentions only for
 * good, shows nothing.
 */
export function notifyMark(c: ChatEntry, now = Date.now()) {
    const until = endWords(c, now);
    if (isMutedByUser(c, now)) {
        return html`<span class="muted" title=${until ? t('Muted until {time}', { time: until }) : t('Muted')}>${icon('notificationsOff', 14)}</span>`;
    }
    if (isQuiet(c, now)) {
        return html`<span class="state quiet" title=${t('Quiet')}>${icon('volumeOff', 14)}</span>`;
    }
    switch (roomNotifyMode(c, now)) {
        case 'every':
            return html`<span class="state bell" title=${t('Notifies on every message')}>${icon('notifications', 14)}</span>`;
        case 'mentions-until':
            return html`<span class="state at" title=${t('Mentions only until {time}', { time: until })}>@</span>`;
        default:
            return nothing;
    }
}


declare global {
    interface HTMLElementTagNameMap {
        'aim-blocked-gate': AimBlockedGate;
        'aim-mute-sheet': AimMuteSheet;
        'aim-blocked-sheet': AimBlockedSheet;
    }
}
