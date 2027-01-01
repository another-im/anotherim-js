import { unheardRow } from '../state/omemo-room.js';
import { html, type TemplateResult } from 'lit';
import type { MessageReader } from '../protocol/generated/api.js';
import { keyOf, type MsgKey } from '../protocol/message-key.js';
import type { Message, OccupantHat, TextRange } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { clearFiles } from '../state/clear-files.js';
import { onlyPlain } from './chat-actions.js';
import { matrixChats } from '../state/matrix.js';
import { ownChanges } from '../state/own-changes.js';
import { waitingWords } from '../state/room-away.js';
import { authorOf, namesWithSelf } from '../state/authors.js';
import { mentionSource, type MentionSource } from '../state/mentions.js';
import { pins } from '../state/pins.js';
import { quickPending, quickPressed } from '../state/quick-responses.js';
import { sharedPins } from '../state/shared-pins.js';
import { gifAutoplay, linkPreviewMode } from '../state/preferences.js';
import { directReadCount, readEyes, roomReadCount } from '../state/read-eyes.js';
import { readers } from '../state/readers.js';
import { selfName } from '../state/self-chat.js';
import type { Store } from '../state/store.js';
import { noDeviceTrusted, type AimMessageRow, type OpenWho } from './message-row.js';
import { roomReadersOf } from './room-views.js';
import { nickOf } from './tint.js';
import { veiled } from './hide-sender.js';
import { hiddenSenders } from '../state/hidden-senders.js';
import { roomOf } from '../protocol/model.js';
import { trustOffer } from './trust-sender.js';
import { deviceNames } from '../state/device-names.js';

/**
 * What every row of a chat's feed is drawn with, worked out once per render
 * (the chat's and a thread's alike): the reader's display settings, read
 * receipts on (`counting`) and the chat's eyes with the readers list they
 * count from, our own name and a 1:1 chat's reactor names (none in a room);
 * a room's people for its authors' hats, the search marks and the row
 * flashed.
 */
export interface FeedContext {
    store: Store | null;
    acc: string;
    jid: string;
    groupchat: boolean;
    names: Record<string, string>;
    people: MentionSource | null;
    marks: { key: MsgKey; ranges: TextRange[] };
    highlight: string;
    /** The rows this visit read while a correction had made them unread again: lit until the chat is left. */
    again: ReadonlySet<MsgKey>;
    plain: boolean;
    noStickers: boolean;
    noForwardFaces: boolean;
    autoplayGifs: boolean;
    noLinkPreviews: boolean;
    counting: boolean;
    eyes: boolean;
    readerList: readonly MessageReader[];
    seenOf: (m: Message) => number;
    ownName: string;
    reactorNames: Readonly<Record<string, string>>;
    /** Whether a row is folded, its sender hidden (hide-sender.ts). */
    veiled: (m: Message) => boolean;
}

const NO_KEYS: ReadonlySet<MsgKey> = new Set();

export function feedContext(
    store: Store | null,
    acc: string,
    jid: string,
    groupchat: boolean,
    names: Record<string, string>,
    hist: { marks: { key: MsgKey; ranges: TextRange[] }; highlight: string } | null,
    again: ReadonlySet<MsgKey> = NO_KEYS,
): FeedContext {
    const counting = !store || readers(store).counting(acc);
    const eyes = counting && (!store || readEyes(store).shown(acc, jid));
    const readerList = eyes && store ? readers(store).list(acc, jid) : NO_READER_ROWS;
    const ownName = selfName(store, acc);
    // Read once per render: a room nobody is hidden in folds nothing.
    const hiding = !!store && groupchat && hiddenSenders(store).keys(acc, roomOf(jid)).size > 0;
    const people = store && groupchat ? mentionSource(store, acc, { jid, groupchat }) : null;
    // Not within the draw: what it writes redraws the feed.
    if (hiding) queueMicrotask(() => hiddenSenders(store).learn(acc, roomOf(jid), people?.here?.() ?? []));
    return {
        store,
        acc,
        jid,
        groupchat,
        names,
        people,
        marks: hist?.marks ?? NO_MARK_SET,
        highlight: hist?.highlight ?? '',
        again,
        plain: store ? store.settings.get('message_styling', '1') === '0' : false,
        // Stickers are always pictures (the owner, 2026-12-14: no switch).
        noStickers: false,
        // Always drawn (the owner, 2026-12-14); custom CSS hides them (docs/customization.md).
        noForwardFaces: false,
        autoplayGifs: gifAutoplay(store?.settings),
        noLinkPreviews: linkPreviewMode(store?.settings) === 'never',
        counting,
        eyes,
        readerList,
        seenOf: (m) => (!eyes ? 0 : groupchat ? roomReadCount(readerList, m) : directReadCount(m)),
        ownName,
        reactorNames: groupchat ? NO_NAME_MAP : namesWithSelf(names, acc, ownName),
        veiled: (m) => hiding && veiled(store!, acc, { jid, groupchat }, m),
    };
}

/** Who a reply quotes: "You" for our own words, else the name tacky resolved (a 1:1 peer it knows no name for by the local part, never the address). */
export function replyAuthor(m: Message, names: Record<string, string>, acc: string): string {
    if (!m.reply_body && !m.reply_kind) return '';
    const jid = m.reply_author_jid ?? '';
    if (!jid || jid === acc) return t('You');
    return authorOf(names, jid);
}

/** What only the chat's own feed hands a row; a thread leaves them at the row's defaults. */
type RowExtras = Partial<
    Pick<
        AimMessageRow,
        | 'fileGone' | 'contactKnown' | 'local' | 'avatarJid' | 'avatarNick' | 'forwardAuthor' | 'threadFooter' | 'selected' | 'selecting' | 'pickedFiles'
        | 'replySticker' | 'replyTarget' | 'senderTrust' | 'senderDevice' | 'weakDevices' | 'exposed' | 'matrixUi' | 'leftOut' | 'pressed' | 'liveResponses' | 'canEditAgain'
    >
>;

/**
 * A message's row in a feed, bound the same way in the chat and in a
 * thread: `shown` is the message as drawn (a thread's replies lose the
 * quote of its root), `m` the stored one its key, pins and counts go by.
 */
export function messageRow(
    f: FeedContext,
    m: Message,
    o: RowExtras & Pick<AimMessageRow, 'author' | 'showAvatar' | 'transfers' | 'direct' | 'seenBy'> & { shown?: Message },
): TemplateResult {
    const { store, acc, jid, groupchat } = f;
    const shown = o.shown ?? m;
    const mk = keyOf(m);
    const from = m.from_jid ?? '';
    const change = store ? ownChanges(store).refused(acc, jid, mk) : null;
    // A row still drawn as deleted (its words are gone) says it where the others have the message yet.
    const refused = !m.retracted || change?.change === 'retraction' ? change : null;
    return html`<aim-message-row
        data-key=${mk}
        data-ts=${m.timestamp}
        .message=${shown}
        .transfers=${o.transfers}
        .direct=${o.direct}
        .directDevice=${store && o.direct?.peer ? deviceNames(store).name(acc, o.direct.peer) : ''}
        ?fileGone=${o.fileGone ?? false}
        ?onlyPlain=${!!store && m.server_status === 'failed' && onlyPlain(store, acc, { jid, groupchat }, m)}
        ?identityChanged=${!!store && m.server_status === 'failed' && m.fail_reason === 'identity_changed' && matrixChats(store).changedMembers(acc, jid).length > 0}
        ?noneVerified=${!!store && m.server_status === 'failed' && noDeviceTrusted(m) && matrixChats(store).noneVerified(acc, jid)}
        .clearFile=${store ? clearFiles(store).of(acc, jid, m) : ''}
        ?contactKnown=${o.contactKnown ?? false}
        .trustOffer=${trustOffer(store, acc, jid, groupchat, m, o.author, f.people?.here?.())}
        .local=${o.local ?? null}
        ?showNick=${groupchat}
        ?veiled=${f.veiled(m)}
        .hats=${f.people && !m.is_outgoing ? (f.people.hatsOf?.(nickOf(from) || m.nick || '', m.occupant_id) ?? NO_HATS) : NO_HATS}
        .author=${o.author}
        .replyAuthor=${replyAuthor(shown, f.names, acc)}
        .forwardAuthor=${o.forwardAuthor ?? ''}
        .avatarAcc=${acc}
        .chatJid=${jid}
        .avatarJid=${o.avatarJid ?? ''}
        .avatarNick=${o.avatarNick ?? ''}
        ?showAvatar=${o.showAvatar}
        .reactorNames=${f.reactorNames}
        .threadFooter=${o.threadFooter ?? null}
        ?highlighted=${!!f.highlight && f.highlight === mk}
        ?again=${!!m.unread_again || f.again.has(mk)}
        ?selected=${o.selected ?? false}
        ?selecting=${o.selecting ?? false}
        .pickedFiles=${o.pickedFiles ?? null}
        ?plain=${f.plain}
        ?noStickers=${f.noStickers}
        ?noForwardFaces=${f.noForwardFaces}
        ?autoplayGifs=${f.autoplayGifs}
        ?noLinkPreviews=${f.noLinkPreviews}
        ?replySticker=${o.replySticker ?? false}
        .replyTarget=${o.replyTarget ?? null}
        .senderTrust=${o.senderTrust ?? ''}
        .senderDevice=${o.senderDevice ?? ''}
        .weakDevices=${o.weakDevices ?? ''}
        ?exposed=${o.exposed ?? false}
        ?unheard=${unheardRow(store, acc, jid, m)}
        ?matrixUi=${o.matrixUi ?? false}
        ?pinned=${store ? pins(store).isPinned(acc, jid, mk) : false}
        sharedPinned=${store && sharedPins(store).isPinned(acc, jid, mk) ? (groupchat ? 'everyone' : 'both') : ''}
        .readBy=${groupchat && store && f.counting && m.is_outgoing && m.remote_status === 'read' ? roomReadersOf(store, acc, { jid, groupchat }, m).length : 0}
        .seenCount=${f.seenOf(m)}
        .seenBy=${o.seenBy}
        .leftOut=${o.leftOut ?? NO_NAMES}
        .marks=${!!f.marks.key && f.marks.key === mk ? f.marks.ranges : NO_MARKS}
        .pressed=${o.pressed ?? ''}
        ?liveResponses=${o.liveResponses ?? false}
        .queued=${store && m.is_outgoing && (m.server_status === 'pending' || ownChanges(store).waits(acc, jid, mk, 'edit', 'retraction')) ? waitingWords(store, acc, jid) : ''}
        .reactionWaits=${store && ownChanges(store).waits(acc, jid, mk, 'reaction') ? waitingWords(store, acc, jid) : ''}
        .refused=${refused?.words ?? ''}
        ?canEditAgain=${(o.canEditAgain ?? false) && refused?.change === 'edit'}
        .chosen=${store && !m.is_outgoing && m.encryption && m.actions?.length ? quickPressed(store).chosen(acc, jid, mk) : ''}
        .pendingAction=${store && !m.is_outgoing && m.actions?.length ? quickPending(store).pending(acc, jid, mk) : ''}
    ></aim-message-row>`;
}

// One empty value each, so a redraw hands an unchanged row what it has and the row is not drawn again.
const NO_HATS: OccupantHat[] = [];
const NO_MARKS: TextRange[] = [];
const NO_NAMES: readonly string[] = [];
const NO_MARK_SET: { key: MsgKey; ranges: TextRange[] } = { key: '', ranges: [] };
const NO_READER_ROWS: readonly MessageReader[] = [];
const NO_NAME_MAP: Readonly<Record<string, string>> = {};

/**
 * A name or a picture tapped in a feed (`open-occupant`): ourselves, our
 * own profile; in a room, the occupant's card by nick and occupant-id, which
 * opens for one who has left too with what the room knows; in a private chat
 * with a room's occupant, theirs; else the JID's profile (a 1:1 peer, a
 * quote's author known by JID only). False when there is no one to open.
 */
export function openPerson(store: Store, acc: string, chat: { jid: string; groupchat: boolean }, who: OpenWho): boolean {
    if (who.own) {
        store.ui.open('contact-info', { acc, jid: acc });
        return true;
    }
    if (chat.groupchat && who.nick) {
        store.ui.open('contact-info', { acc, room: chat.jid, nick: who.nick, occupantId: who.occupantId });
        return true;
    }
    const pm = !chat.groupchat ? nickOf(chat.jid) : '';
    if (pm && who.jid) {
        store.ui.open('contact-info', { acc, room: chat.jid.slice(0, chat.jid.indexOf('/')), nick: pm, occupantId: who.occupantId });
        return true;
    }
    const jid = (who.jid ?? '').split('/')[0]!.toLowerCase();
    if (!jid) return false;
    store.ui.open('contact-info', { acc, jid });
    return true;
}
