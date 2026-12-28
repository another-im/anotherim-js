import { isAescbcUrl, isAesgcmUrl } from '../protocol/media.js';
import { rowHeldBack } from '../state/mux-rights.js';
import { keyOf, type MsgKey } from '../protocol/message-key.js';
import type { Attachment, ChatEntry, Message } from '../protocol/model.js';
import { isCard, isMailNotice, isNotice, isReply, isTooLarge, messageAttachments, messageBody, messageCall } from '../protocol/model.js';
import { telegramLinks } from '../state/telegram-open.js';
import { bodyLinks, overlay, spanRanges } from './linkify.js';
import { chatSearch } from '../state/chat-search.js';
import { isSelfChat } from '../state/self-chat.js';
import { copyText, drafts, dropEdit } from '../state/drafts.js';
import { forwardProps } from '../state/forward.js';
import { mtprotoFileName } from '../state/attachments.js';
import { preservesHistory } from '../state/preferences.js';
import { errorCode, reactionReason, reason } from '../state/reason.js';
import { askOfflineSend, sendHold } from '../state/offline-send.js';
import { ownChanges } from '../state/own-changes.js';
import { REACTION_EXTRAS, reactionExtras, rememberReaction, sameEmoji } from '../state/emoji-recents.js';
import { pickedFiles, selectable, selection } from '../state/selection.js';
import { threads } from '../state/threads.js';
import { modules } from '../build-config.js';
import type { Store } from '../state/store.js';
import type { MenuItem, MenuSpec } from '../state/ui.js';
import { failure, saveAll, saveAttachment, shareAttachment } from './file-actions.js';
import { callText } from './call-log-row.js';
import { contribute, type MenuScope } from './menus.js';
import { isMtproto } from '../state/mtproto.js';
import { shortcut } from './shortcuts.js';
import { listSearchOf } from './list-search.js';
import { NARROW, deepActiveElement, isField } from './sheet.js';
import { t, tn } from '../i18n/index.js';
import './chat-picker.js';
import { omemoVersionLabel } from './omemo-version.js';
import './gif-actions.js';
import './sheets/message-text.js';
import './sheets/message-xml.js';
import './sheets/message-history.js';
import './sheets/reaction-picker.js';
import './poll-menu.js';
import { isSecret } from '../state/secret-chat.js';
import { dismissRootLayer } from '../state/shell.js';
import { deletableLocally, deleteLocally } from './local-delete.js';
import { isEncryptedChannel } from '../protocol/mux.js';
import { omemoRooms, unheardRow } from '../state/omemo-room.js';
import { omemoChats } from '../state/omemo-chat.js';
import { encryptionGateway } from '../state/gateway-chat.js';
import { isPm } from '../state/muc-pm.js';
import { mailChats } from '../state/chatmail.js';
import { selectedText } from './text-selection.js';
import { touchWords } from './pointer-words.js';
import { isXdcFile } from '../protocol/webxdc.js';
import { apps } from '../state/apps.js';
import { clearFiles, wentUpClear } from '../state/clear-files.js';
import { askPlainRoomFiles } from '../state/plain-room-files.js';
import { wireBool } from '../protocol/coerce.js';
import { buildProtocols } from '../state/build-protocols.js';

/*
 * What can be done to a message, and the chat page's keys: the bubble menu of
 * `ChatBubble.qml` and the rules `ChatPage.qml` gates it with, contributed
 * here so the chat view only has to open the menu. The selection header in
 * the chat view reuses the same functions.
 */

/** The quick reaction bar that opens with the menu (`reactionChoices`). */
export const QUICK_REACTIONS = ['\u{1f44d}', '❤️', '\u{1f602}', '\u{1f62e}', '\u{1f622}', '\u{1f64f}'];

/** Only our own, and only the ones that did not get out. */
export function canRetry(m: Message): boolean {
    return m.is_outgoing && m.server_status === 'failed';
}

/**
 * The escape hatch for a message the encryption itself refused: no amount of
 * waiting will change it, so the choice is to send it in the clear or not at
 * all. A delivery failure takes the plain retry instead. A MUX channel is
 * always encrypted (2026-11-28): there it has no clear way out, only Retry.
 */
export function canResendPlain(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'mux_room' | 'groupchat' | 'pm'>, m: Message): boolean {
    return canRetry(m) && m.encryption === 'omemo' && m.fail_reason === 'encrypt' && !sealedWords(m) && (!sealedFiles(m) || omemoChats(store).isOff(acc, chat.jid)) && !isForcedChannel(store, acc, chat);
}

/**
 * Whether going out in the clear is the only way for a message that was to
 * be encrypted: its contact is behind a gateway and the chat is off. Its
 * plain retry keeps it encrypted, on purpose, and fails for ever.
 */
export function onlyPlain(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'mux_room' | 'groupchat' | 'pm'>, m: Message): boolean {
    return !chat.groupchat && canResendPlain(store, acc, chat, m) && !!encryptionGateway(store, acc, chat.jid) && omemoChats(store).isOff(acc, chat.jid);
}

/** Whether Retry can do anything for a failed message of ours. */
export function offersRetry(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'mux_room' | 'groupchat' | 'pm'>, m: Message): boolean {
    return canRetry(m) && !buildProtocols(store).gone(acc, chat.jid) && !uploadGone(store.state.goneFiles, m) && ['', 'here'].includes(clearFiles(store).of(acc, chat.jid, m)) && !onlyPlain(store, acc, chat, m);
}

/**
 * Whether a room is a MUX channel other than its lobby: libtacky's word
 * (OmemoRoomStatus.channel), else the row's. A PM is never one.
 */
export function isForcedChannel(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'mux_room' | 'groupchat' | 'pm'>): boolean {
    if (!chat.groupchat || isPm(chat)) return false;
    return isEncryptedChannel(chat) || omemoRooms(store).get(acc, chat.jid).channel;
}

/**
 * A row whose files went up sealed, one or an album: a link of theirs
 * carries its key, so the row itself is never sent in the clear. The files
 * are, up anew (`filesInClear`), where the chat is off; into one that is on
 * they would only go sealed again, and Retry is the way.
 */
function sealedFiles(m: Message): boolean {
    const files = messageAttachments(m);
    return (m.encryption === 'omemo' && files.length > 1) || files.some((a) => isAesgcmUrl(a.url) || isAescbcUrl(a.url));
}

/** The files of a sealed row as a message of their own, as the chat is now, the row gone once that one is there; said where they cannot be had. */
async function filesInClear(store: Store, acc: string, chat: string, m: Message): Promise<{ gone: Promise<void> } | void> {
    let done!: () => void;
    const gone = new Promise<void>((r) => (done = r));
    const landed = () => {
        done();
        void deleteLocally(store, acc, [{ chat, message: m }], { asked: true });
    };
    if (await clearFiles(store).inClear(acc, chat, m, landed, done)) return { gone };
    store.ui.toast(t('{name} can no longer be read. Attach it again.', { name: messageAttachments(m)[0]?.name || 'file' }), 5000);
}

/** Words of a row, a caption's too, that name a sealed file's link (forwarded, pasted): by a Retry they go encrypted or not at all. */
function sealedWords(m: Message): boolean {
    return [messageBody(m), m.content?.body, m.content?.caption].some((w) => /\baes(?:gcm|cbc):\/\//i.test(w ?? ''));
}

function saySealedWords(store: Store): void {
    store.ui.toast(t('This text has the key of an encrypted file. Copy it to send it anyway.'), 5000);
}

/** Rows whose files go anew, from the press until the new row stands or was taken away: a second press does nothing. */
const again = new WeakMap<Store, Set<string>>();
async function once(store: Store, m: Message, run: () => Promise<{ gone: Promise<void> } | void>): Promise<void> {
    const rows = again.get(store) ?? new Set();
    again.set(store, rows);
    const key = keyOf(m);
    if (rows.has(key)) return;
    rows.add(key);
    const free = () => void rows.delete(key);
    try {
        const out = await run();
        if (out) void out.gone.then(free);
        else free();
    } catch (err) {
        free();
        throw err;
    }
}

/**
 * Retry of a sealed row: one that was to go encrypted goes again as it was
 * written, or, the chat switched off since, its files in the clear, asked
 * about as any file there is. One marked to go without encryption never goes
 * as it is: its files go anew, as the chat is now.
 */
async function retrySealed(store: Store, acc: string, chat: string, m: Message): Promise<{ gone: Promise<void> } | void> {
    // OpenPGP's own word is not asked here: the row keeps it.
    const as = m.encryption === 'openpgp' || (!!m.encryption && !(await store.api.omemoChatState(acc, chat).then((s) => !wireBool(s?.enabled), () => false)));
    if (as) return void store.api.messageResend(acc, chat, keyOf(m), false);
    if (sealedWords(m)) return saySealedWords(store);
    if (await askPlainRoomFiles(store, acc, chat, messageAttachments(m).length)) return filesInClear(store, acc, chat, m);
}

/** Our own and not withdrawn: a retraction is sticky, and tacky refuses an edit past one. */
export function canEdit(m: Message): boolean {
    // A card (a place, a contact, a die, a poll) is no words to correct, nor
    // a sticker, nor what stands for a message too large to read; a file's
    // words are its caption (`isCaptioned`).
    return m.is_outgoing && !m.retracted && !isTooLarge(m) && !isCard(m) && !isNotice(m) && !m.sticker;
}

/**
 * A row of ours whose words are a caption under its media:
 * Edit is "Edit caption" (or "Add caption" with none), sent as `message
 * set_caption` rather than a correction of the file's own message.
 */
export function isCaptioned(m: Message): boolean {
    return canEdit(m) && m.content?.type === 'media';
}

/**
 * "Edit history": offered only on a row that has one -- an edited or
 * retracted message whose earlier forms tacky kept (`Message.has_history`)
 * while `preserve_history` was on, its default. Off, nothing is kept and
 * turning it off erases what was, so the row says none.
 */
export function hasHistory(m: Message): boolean {
    return m.has_history === true;
}

/**
 * "Delete for everyone" (a XEP-0424 retraction) on our own message, in a
 * room or gateway channel as in a 1:1: libtacky's
 * `message retract` names a room message by the stanza-id the room gave it
 * (its origin-id until the echo brings one), and answers with an error when
 * it has nothing to name it by, which `retractAll` shows. Another's message
 * in a room is moderation's, not this.
 */
export function canDelete(m: Message): boolean {
    return m.is_outgoing && !m.retracted && !isNotice(m);
}

/**
 * The newest message of ours that can still be corrected -- not withdrawn,
 * not a call row -- for the composer's Up key (`ChatModel::newestOwnEditable`).
 * Null when there is none, and also while the window is off the tail: the
 * rows held then are old history, and the newest own message is not among
 * them.
 */
export function newestOwnEditable(messages: readonly Message[], atTail: boolean): Message | null {
    if (!atTail) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!;
        if (canEdit(m) && m.content?.type !== 'call') return m;
    }
    return null;
}

/**
 * Ctrl+Up and Ctrl+Down in the composer (Cmd too, for a Mac, where Mission
 * Control has Ctrl+Up), as Telegram Desktop has them: Up starts a reply to
 * the newest message held, any sender's, and each press again moves it one
 * message older; Down moves it back toward the newest, and past the newest
 * drops the reply. Only a row Reply is on the menu for counts: not a
 * retracted one, a call, an unreadable run or a notice.
 *
 * The answer: the message to reply to now; null to drop the reply; undefined
 * when the key is not this one's (Down with no reply up, or nothing to
 * answer), so the caret moves as ever.
 */
export function replyStep(messages: readonly Message[], current: MsgKey, older: boolean): Message | null | undefined {
    const rows = messages.filter((m) => !m.retracted && selectable(m));
    const at = current ? rows.findIndex((m) => keyOf(m) === current) : -1;
    if (older) {
        if (!rows.length) return undefined;
        // At the oldest row held it stays there; the caller asks for more.
        return at < 0 ? rows[rows.length - 1] : rows[Math.max(0, at - 1)];
    }
    if (!current) return undefined;
    return at < 0 || at === rows.length - 1 ? null : rows[at + 1];
}

/** Our own failed upload whose file is no longer where the backend was handed it. */
export function uploadGone(gone: Record<string, true>, m: Message): boolean {
    const a = messageAttachments(m)[0];
    return !!a?.path && !a.url && gone[a.path] === true;
}

/**
 * Which of the two retries a row wants. An upload that never landed has no
 * message for `resend` to send: Qt reads that off the failed transfer's
 * direction, which here is an attachment still holding its local `path` and no
 * url -- the backend's own upload, since the page's never reaches a row.
 */
export function retry(store: Store, acc: string, chat: string, m: Message): void {
    if (sealedWords(m) && !m.encryption) return saySealedWords(store);
    if (rowHeldBack(store, acc, chat, m)) return;
    if (wentUpClear(m)) {
        // Its link never goes: the file goes up anew, and this row, which said it had not, goes once that one is there.
        void clearFiles(store).again(acc, chat, m, () => void deleteLocally(store, acc, [{ chat, message: m }], { asked: true }));
        return;
    }
    if (onlyPlain(store, acc, { jid: chat, groupchat: /\?join$/.test(chat) }, m)) return void confirmResendPlain(store, acc, chat, m);
    const first = messageAttachments(m)[0];
    if (uploadGone(store.state.goneFiles, m)) {
        store.ui.toast(t('Not sent: the file is no longer on this device'), 5000);
        return;
    }
    // A file forwarded into an encrypted Matrix chat, or a sticker there, has no path of its own (libtacky 1.5): it has where its bytes came from.
    const matrixUpload = m.encryption === 'matrix' && m.fail_reason === 'upload';
    // Nor has one forwarded out of an encrypted chat into one that is not, by a page: libtacky asks for it again (`<UploadNeeded>`).
    const forwarded = !store.backend.hostUploads && !!first && !first.url && !!(m.forward_author || m.forward_from);
    if (first && ((first.path && !first.url) || matrixUpload || forwarded)) store.api.messageRetryUpload(acc, chat, keyOf(m));
    else if (sealedFiles(m) && (m.fail_reason === 'encrypt' || !m.encryption)) void once(store, m, () => retrySealed(store, acc, chat, m));
    else store.api.messageResend(acc, chat, keyOf(m), false);
}

/**
 * Toggle a reaction, and say so when tacky refuses it: a chip for a peer's
 * reaction that is not one emoji (text, two emoji) cannot be echoed.
 */
export function react(store: Store, acc: string, chat: string, key: MsgKey, emoji: string): void {
    // A reaction is a send too: asked first while the account is not connected (state/offline-send.ts).
    if (sendHold(store, acc)) {
        void askOfflineSend(store, acc).then((ok) => {
            if (ok) sendReaction(store, acc, chat, key, emoji);
        });
        return;
    }
    sendReaction(store, acc, chat, key, emoji);
}

function sendReaction(store: Store, acc: string, chat: string, key: MsgKey, emoji: string): void {
    store.api.messageReact(acc, chat, key, emoji).then(
        () => ownChanges(store).made(acc, chat, key, 'reaction'),
        (err: unknown) => store.ui.toast(t('Reaction not sent: {reason}', { reason: reactionReason(err) }), 5000),
    );
}

/**
 * The message menu's reaction bar: the quick six, then the last five other
 * emoji picked from the picker (`reaction_extras`, oldest first), ours
 * marked, and a "+" that opens the picker (`reaction-picker`) for any other
 * emoji. Either way the pick toggles that emoji in our set (`message
 * react`); a picker's pick that adds one also joins it to the extras.
 * `allowed`, when the room names the only reactions it takes, keeps the
 * extras it does not take off the bar and out of the picker.
 */
export function reactionBar(store: Store, acc: string, chat: string, m: Message, allowed?: readonly string[]): NonNullable<MenuSpec['quick']> {
    const mine = Object.entries(m.reactions ?? {})
        .filter(([, r]) => r.mine)
        .map(([emoji]) => emoji);
    const pick = (emoji: string) => react(store, acc, chat, keyOf(m), emoji);
    const extras = reactionExtras(store.settings).filter(
        (e) => !QUICK_REACTIONS.some((q) => sameEmoji(q, e)) && (!allowed || allowed.some((a) => sameEmoji(a, e))),
    );
    return {
        emoji: [...QUICK_REACTIONS, ...extras],
        mine,
        pick,
        more: () =>
            store.ui.open('reaction-picker', {
                mine,
                ...(allowed ? { allowed: [...allowed] } : {}),
                pick: (emoji: string) => {
                    // Taking ours back is no use of it.
                    if (!mine.includes(emoji)) keepExtra(store, emoji);
                    pick(emoji);
                },
            }),
    };
}

/** Join `emoji` to the bar's extras, reading them first if nothing has. */
function keepExtra(store: Store, emoji: string): void {
    const keep = () => rememberReaction(store.settings, emoji, QUICK_REACTIONS);
    if (store.settings.has(REACTION_EXTRAS)) keep();
    else void store.settings.load([REACTION_EXTRAS]).then(keep, keep);
}

export function viewXml(store: Store, acc: string, chat: string, m: Message): void {
    // The OMEMO version(s) the row is in go with it: the sheet reads the
    // stanza from the store, which keeps the readable form, not the wire's.
    store.ui.open('message-xml', { acc, chat, messageKey: keyOf(m), version: m.encryption === 'omemo' && !unheardRow(store, acc, chat, m) ? omemoVersionLabel(m.omemo_profiles) : '' });
}

/**
 * "Copy image" on the message menu: the full picture, read the way the
 * viewer reads it (our own from its path, a direct one included), onto the
 * clipboard, and let go again.
 */
export async function copyImageOf(store: Store, url: string, mime = ''): Promise<void> {
    let src = '';
    try {
        src = await store.openAttachment(url, mime);
        await store.copyImage(src, mime);
    } catch (err) {
        store.ui.toast(failure(err, t('Could not copy')), 5000);
    } finally {
        if (src) store.closeAttachment(src);
    }
}

/**
 * The addresses a message's words link, in order, each as the bubble draws
 * it (linkify.ts: http(s), www., a plain site, mailto:, xmpp:, and the
 * hidden links of https://ns.another.im/spans/0): `href` where the link goes, `text`
 * what "Copy link" puts on the clipboard -- the address as written, or a
 * hidden link's address (its words are not one). A link preview's address
 * is one of the body's (link-card.ts `shownPreviews`), so it is here too.
 * None on a card, a sticker, a withdrawn or unreadable row (`messageBody`
 * is empty for those) or a file without words.
 */
export function messageLinks(m: Message): Array<{ href: string; text: string }> {
    if (isCard(m) || m.sticker) return [];
    const body = messageBody(m);
    if (!body) return [];
    // A reply's spans count into the body as stored, quote and all
    // (message-row.ts #spans): moved past the quote the body leaves out.
    const c = m.content;
    const stored = (c?.type === 'media' ? c.caption : c?.body) ?? '';
    const shift = isReply(m) ? [...stored].length - [...body].length : 0;
    const spans = (m.spans ?? [])
        .filter((x) => x.kind === 'link')
        .map((x) => ({ ...x, begin: Number(x.begin) - shift, end: Number(x.end) - shift }))
        .filter((x) => x.begin >= 0);
    return overlay(bodyLinks(body), spanRanges(body, spans))
        .filter((r) => r.kind === 'web' || r.kind === 'mailto' || r.kind === 'xmpp')
        .map((r) => ({ href: r.href, text: r.hidden ? r.href : body.slice(r.start, r.end) }));
}

/** "Copy link", right after Copy: null for a message that links nothing. */
export function copyLinkItem(store: Store, m: Message, at?: string): MenuItem | null {
    const url = linkToCopy(m, at);
    return url ? { label: t('Copy link'), icon: 'link', run: () => void store.ui.copy(url, t('Link copied')) } : null;
}

/** "Open in browser", after Copy link: only for a Telegram link the app opens itself (state/telegram-open.ts). */
function browserItem(store: Store, m: Message, at?: string): MenuItem | false {
    const links = telegramLinks(store);
    const url = links.browserAddress(pressedLink(m, at)?.href ?? '');
    return !!url && { label: t('Open in browser'), icon: 'openInNew', run: () => links.openInBrowser(url) };
}

/** The link the menu was opened on (`at`), when it is one of the message's, else the first. */
function pressedLink(m: Message, at?: string): { href: string; text: string } | undefined {
    const links = messageLinks(m);
    return (at ? links.find((l) => l.href === at || l.text === at) : undefined) ?? links[0];
}

/**
 * What "Copy link" copies: the link the menu was opened on (`at`, the
 * pressed `<a>`'s href) when it is one of the message's, else the first.
 */
export function linkToCopy(m: Message, at?: string): string {
    return pressedLink(m, at)?.text ?? '';
}

/*
 * The message menu, one order of groups for every row, own or received,
 * text or image, each group shown only when it applies:
 *
 * - Reply, Reply in thread or Open thread (threads.ts, 110), Forward…,
 *   Edit, Select text (a touch screen's) and the copies, Pin… (pinned-bar.ts,
 *   160), Select (170);
 * - the file's Save…, Share, Download and Copy URL (400);
 * - Edit history, Delete from cache, View XML (900);
 * - Delete… for our own, Delete locally for the rest (local-delete.ts, 950);
 * - last, under a separator, the views line (room-views.ts `viewsHead`).
 *
 * Which file's items it has is where it was opened (`menuFiles`):
 * on a file, that file's alone; on the words, none; elsewhere on a message
 * of one file, that file's, and on a message of several, none of any one
 * but "Save all" (on its words too). Forward… is the same: on one file of
 * several that file alone, anywhere else the whole message (`forwardProps`).
 *
 * A message that did not go out has a menu of its own (`failed-message`
 * below), with no reactions over it.
 */
contribute('message', 100, ({ message: m, acc, chat, thread }, store) => {
    // A logged call (call-log-row.ts) is no stanza anyone sent: nothing to
    // answer, pass on or pick, only its words to copy.
    const call = messageCall(m);
    if (call) return [{ label: t('Copy'), icon: 'contentCopy', run: () => void store.ui.copy(callText(call, m.timestamp)) }];
    // In the thread pane, a reply in the thread, whoever wrote the row.
    const reply = thread ? () => threads(store).replyTo(m) : () => drafts(store).replyTo(acc, chat.jid, m);
    return [!m.retracted && !isMailNotice(m) && { label: t('Reply'), icon: 'reply', run: reply }];
});

/** The thread is beside the timeline (thread-pane.ts's 960px), the chat's field under both. */
function threadBeside(): boolean {
    return typeof matchMedia !== 'function' || matchMedia('(min-width: 960px)').matches;
}

/** The message menu's Edit: "Add caption" on a file of ours with none, else "Edit". */
function editItem(store: Store, acc: string, chat: ChatEntry, m: Message, thread = false): MenuItem | false {
    // A Telegram secret chat has no edits (mtproto refuses them). From the
    // thread pane, only where the chat's field is on screen beside it (a
    // wide window's one composer): over the chat the pane's field is the
    // thread's, and the edit is the chat's draft's.
    return (
        canEdit(m) &&
        (!thread || threadBeside()) &&
        !isMtproto(chat) &&
        // A caption goes with its file's mail and is not changed after (libtacky refuses it).
        !(isCaptioned(m) && mailChats(store).carries(acc, chat.jid)) && {
            label: isCaptioned(m) && !messageBody(m) ? t('Add caption') : t('Edit'),
            icon: 'edit',
            run: () => drafts(store).edit(acc, chat.jid, m),
        }
    );
}

/**
 * The files a message menu has items for, each with its index: the one it
 * was opened on; none when opened on the words; else
 * the one file of a message of one, and none of a message of several,
 * whose menu would otherwise list every file's items (36 for 9 files).
 * Only files with an address: one with none has nothing to save or copy.
 */
export function menuFiles(m: Message, scope: MenuScope = {}): Array<[Attachment, number]> {
    const all = messageAttachments(m);
    if (scope.text) return [];
    if (scope.file !== undefined) {
        const a = all[scope.file];
        return a?.url ? [[a, scope.file]] : [];
    }
    return all.length === 1 && all[0]!.url ? [[all[0]!, 0]] : [];
}

/**
 * "Select text" on a touch screen: the words in a sheet of their own
 * (sheets/message-text.ts), picked whole for the platform's handles, since
 * a finger's long press on the bubble opens this menu and picks nothing.
 * With a mouse the bubble's words are picked in place, and a right click
 * on them has "Copy selection" (#231), so there it is not offered.
 */
function selectTextItem(store: Store, m: Message): MenuItem | false {
    const body = messageBody(m);
    return (
        !m.sticker &&
        !!body &&
        touchWords() && {
            label: t('Select text'),
            icon: 'contentCopy',
            run: () => store.ui.open('message-text', { text: body }),
        }
    );
}

/**
 * "Copy text" for the words, "Copy image" for the picture: a picture
 * with no caption has no "Copy text", whose words would be its file name.
 * Any other row without words (a file, a sticker) keeps a plain "Copy" of
 * what stands for it. Opened on a file, only its picture's Copy image; on
 * the words, only theirs.
 */
function copyItems(store: Store, m: Message, at: string | undefined, scope: MenuScope = {}): Array<MenuItem | false | null> {
    const image = menuFiles(m, scope).find(([a]) => a.type === 'image')?.[0];
    const copyImage = !!image && {
        label: t('Copy image'),
        icon: 'image' as const,
        run: () => void copyImageOf(store, image.url, image.mime),
    };
    if (scope.file !== undefined) return [copyImage];
    const picked = selectedText();
    const words = !!messageBody(m);
    const pictured = messageAttachments(m).some((a) => a.type === 'image' && !!a.url);
    return [
        // Words picked out: their one Copy; the whole message is the menu's with nothing picked.
        !!picked && { label: t('Copy selection'), icon: 'contentCopy', run: () => void store.ui.copy(picked) },
        // Part of the words, on a phone: Select text, then the whole of them.
        !picked && selectTextItem(store, m),
        !picked &&
            (words || !pictured) && {
                label: words ? t('Copy text') : t('Copy'),
                icon: 'contentCopy',
                run: () => void store.ui.copy(copyText(m)),
            },
        // Only the address, not the words around it.
        copyLinkItem(store, m, at),
        browserItem(store, m, at),
        // The picture itself, as the viewer's Copy does.
        copyImage,
    ];
}

/** Whether a message's file (the one the menu is about, else any) is only announced: a contact's, its url not come. */
function fileToCome(m: Message, file?: number): boolean {
    if (m.is_outgoing) return false;
    const all = messageAttachments(m);
    const one = file !== undefined && all.length > 1 ? all[file] : undefined;
    return (one ? [one] : all).some((a) => !a.url && !a.unreadable);
}

contribute('message', 120, ({ acc, chat, message: m, link: at, file, text, thread }, store) => {
    if (m.retracted || messageCall(m)) return [];
    return [
        // Nothing is forwarded out of a secret chat, Telegram's or OTR's (both refuse it),
        // nor a message too large to read, which is not here.
        !isMtproto(chat) &&
            !isSecret(chat) &&
            !isTooLarge(m) &&
            !isMailNotice(m) && {
                label: t('Forward…'),
                icon: 'forwardTo',
                // Announced and not here yet: there is nothing to pass on.
                ...(fileToCome(m, file) ? { disabled: true, subtitle: t('The file is not here yet') } : {}),
                // Opened on one file of several, that file alone; else the whole message (`forwardProps`).
                run: () => store.ui.open('forward', forwardProps(store, acc, chat.jid, m, file)),
            },
        editItem(store, acc, chat, m, thread),
        ...copyItems(store, m, at, { file, text }),
    ];
});

contribute('message', 170, ({ message: m, thread }, store) => {
    // Picking is the timeline's: its bar acts on the timeline's rows.
    if (m.retracted || messageCall(m) || thread || isMailNotice(m)) return [];
    // Select text is the copies' (`copyItems`), in the first menu as in this one.
    return [
        !selection(store).has(keyOf(m)) && {
            label: t('Select'),
            icon: 'check',
            run: () => selection(store).toggle(m),
        },
    ];
});

/**
 * Delete for everyone (a retraction) on our own message, Delete on this
 * device on any: "Delete…" asks which, the one question standing for both
 * confirmations, in a room as in a 1:1. A row that cannot be retracted (another's, a
 * tombstone, a notice) keeps the plain "Delete locally" of local-delete.ts.
 *
 * `rows` are the messages it stands for: one from a bubble's menu, all the
 * picked ones from the selection bar or from a picked bubble's menu.
 * For everyone retracts ours, each with its own `message retract`, and
 * deletes the others on this device; on this device deletes them all. With
 * none of ours among them it is the plain local question, with the count.
 * `files` names, by key, the rows picked file by file: those lose only the
 * ticked files and only on this device, whichever is chosen.
 */
export async function chooseDelete(
    store: Store,
    acc: string,
    chat: ChatEntry,
    rows: readonly Message[],
    files: Readonly<Record<MsgKey, readonly number[]>> = {},
): Promise<void> {
    // A message picked file by file (`files`) loses those files
    // on this device only, whichever is chosen: never retracted.
    const partOf = (m: Message) => (files[keyOf(m)]?.length ? files[keyOf(m)] : undefined);
    const own = rows.filter((m) => !partOf(m) && canDelete(m));
    const rest = rows.filter((m) => !own.includes(m) && deletableLocally(m));
    const local = (list: readonly Message[], asked: boolean) =>
        deleteLocally(
            store,
            acc,
            list.map((message) => {
                const part = partOf(message);
                return { chat: chat.jid, message, ...(part ? { files: part } : {}) };
            }),
            { asked },
        );
    if (!own.length) return local(rest, false);
    const n = own.length + rest.length;
    const keep = preservesHistory(store.settings);
    const words = rest.some((m) => !partOf(m))
        ? t('Yours will read “Message retracted” for everyone; the others are deleted on this device only.')
        : own.length === 1
          ? keep
              ? t('For everyone, it will read “Message retracted”; the text stays in its history here.')
              : t('For everyone, it will read “Message retracted”, and the text is not kept.')
          : keep
            ? t('For everyone, they will read “Message retracted”; the text stays in their history here.')
            : t('For everyone, they will read “Message retracted”, and the text is not kept.');
    const text = rest.some(partOf) ? `${words} ${t('Ticked files are deleted on this device only, either way.')}` : words;
    const choice = await store.ui.choose({
        title: n === 1 ? t('Delete message?') : tn('Delete {n} message?', 'Delete {n} messages?', n),
        text,
        // Saved messages has no one else: the retraction reaches our own other devices (issue #252).
        confirm: isSelfChat(chat, acc) ? t('Delete on all my devices') : t('Delete for everyone'),
        alternate: t('Delete on this device'),
        danger: true,
    });
    if (choice === 'confirm') {
        await retractAll(store, acc, chat.jid, own);
        if (rest.length) await local(rest, true);
    } else if (choice === 'alternate') {
        await local([...own, ...rest], true);
    }
}

/** Our messages retracted one after another; a delete that did not go says so, never nothing. */
async function retractAll(store: Store, acc: string, chat: string, rows: readonly Message[]): Promise<void> {
    let failed = 0;
    let why = '';
    for (const m of rows) {
        try {
            await store.api.messageRetract(acc, chat, keyOf(m));
            ownChanges(store).made(acc, chat, keyOf(m), 'retraction');
        } catch (err) {
            failed++;
            // libtacky 1.5: a retraction that could not be sealed is not sent, and the message stays.
            why ||= errorCode(err) === 'TACKY_MESSAGE RETRACT ENCRYPTION' ? t('Could not encrypt') : reason(err);
        }
    }
    if (!failed) return;
    store.ui.toast(
        rows.length === 1
            ? t('Message not deleted: {reason}', { reason: why })
            : tn('{n} message not deleted: {reason}', '{n} messages not deleted: {reason}', failed, { reason: why }),
    );
}

/**
 * What a message's Delete… or Delete locally stands for: the whole
 * selection when the message is one of two or more picked, with the files
 * ticked of those picked file by file, else the message alone.
 */
function deleteRows(store: Store, m: Message): { rows: Message[]; files: Record<MsgKey, number[]> } {
    const sel = selection(store);
    return sel.count > 1 && sel.has(keyOf(m)) ? { rows: sel.rows, files: pickedFiles(sel, sel.rows) } : { rows: [m], files: {} };
}

/**
 * "Send without encryption…": the words go out in the clear, asked first.
 */
export async function confirmResendPlain(store: Store, acc: string, chat: string, m: Message): Promise<void> {
    if (rowHeldBack(store, acc, chat, m)) return;
    const ok = await store.ui.confirm({
        title: t('Send without encryption?'),
        text: t('The server and anyone between can read it.'),
        confirm: t('Send'),
        danger: true,
    });
    if (!ok) return;
    if (sealedFiles(m)) await once(store, m, () => filesInClear(store, acc, chat, m));
    else store.api.messageResend(acc, chat, keyOf(m), true);
}

/*
 * The menu of our own message that did not go out, with no
 * reactions over it: Retry (and Send without encryption… where the
 * encryption refused it); Edit, Select text (a touch screen's), Copy text; View XML; Delete, at once and on
 * this device alone, since the message never left it.
 */
contribute('failed-message', 100, ({ acc, chat, message: m }, store) => [
    offersRetry(store, acc, chat, m) && { label: t('Retry'), icon: 'refresh', run: () => retry(store, acc, chat.jid, m) },
    canResendPlain(store, acc, chat, m) && {
        label: t('Send without encryption…'),
        icon: 'lockOpen',
        run: () => void confirmResendPlain(store, acc, chat.jid, m),
    },
]);

contribute('failed-message', 200, ({ acc, chat, message: m }, store) => {
    const edit = editItem(store, acc, chat, m);
    const words = !!messageBody(m);
    const select = selectTextItem(store, m);
    return [
        edit && { ...edit, separator: true },
        select && { ...select, separator: !edit },
        words && { label: t('Copy text'), icon: 'contentCopy', separator: !edit && !select, run: () => void store.ui.copy(copyText(m)) },
    ];
});

contribute('failed-message', 900, ({ acc, chat, message: m }, store) => [
    { label: t('View XML'), icon: 'code', separator: true, run: () => viewXml(store, acc, chat.jid, m) },
    deletableLocally(m) && {
        label: t('Delete'),
        icon: 'trash',
        danger: true,
        separator: true,
        run: () => void deleteLocally(store, acc, [{ chat: chat.jid, message: m }], { asked: true }),
    },
]);

/** The prefix of the shell's refusal of a kind it does not open (`open.rs` `NOT_OPENED`). */
const NOT_OPENED = 'not opened';

/**
 * "Open": the full-size bytes behind an attachment, in a tab of their own.
 *
 * Not the row's `src`: that is the *scaled* copy a bubble holds, so opening
 * it would quietly show a 320-pixel version of the photograph someone asked
 * to see. The store re-derives the original from the cache, and the tab is
 * opened first, in the click, so a popup blocker lets it through; it gets
 * the url once the blob exists. A blob typed as a document never reaches a
 * tab (`safeBlobType`), so a file that is not a picture downloads instead.
 *
 * In the desktop shell there is no tab to be had: WebKitGTK answers
 * `window.open` with null unless the embedder handles its `create` signal,
 * and `app.rs` does not (Tauri 2's default). There
 * the file is put in the downloads folder without a dialog (`quiet`: Open
 * needs a copy, not a place) and handed to the platform's opener through
 * the host's `files.open`, which takes nothing but a file there or one
 * the shell saved through its dialog; a browser with a blocker set the
 * same way is told so.
 * The shell opens any kind of file but one that runs (`open.rs`'s
 * `NEVER_OPENED`): a program a sender named is left
 * in the downloads folder, and the toast says it was saved rather than
 * that it failed.
 *
 * In the Android app the plain bytes go to whatever views their type, by a
 * content:// URI of the shell's own (state/android-files.ts), or to the
 * share sheet where nothing does; a package is never handed to the
 * installer.
 */
export function openAttachment(store: Store, url: string, mime = '', name = ''): void {
    if (store.canShareFiles) {
        // The Android app: to whatever views the type (FileHandout.kt), the
        // share sheet where nothing does. Its `files.open` would hand a path
        // to a desktop opener the phone does not have.
        store.openAttachmentOnDevice(url, name || t('file'), mime).catch((err: unknown) => {
            store.ui.toast(failure(err, t('Could not open the file.')), 5000);
            console.error('anotherim: could not open the attachment', err);
        });
        return;
    }
    const files = store.backend.files;
    if (files?.open && files.save) {
        const open = files.open;
        store
            .saveAttachment(url, name || t('file'), '', { quiet: true })
            .then((path) => open(path))
            .catch((err: unknown) => {
                if ((err instanceof Error ? err.message : String(err)).startsWith(NOT_OPENED)) {
                    store.ui.toast(t('Saved to your downloads. Files of this kind are not opened from the app.'), 5000);
                    return;
                }
                store.ui.toast(failure(err, t('Could not open the file.')), 5000);
                console.error('anotherim: could not open the attachment', err);
            });
        return;
    }
    const tab = window.open('', '_blank');
    if (!tab) {
        store.ui.toast(t('Could not open the file.'), 5000);
        return;
    }
    // Otherwise the page we navigate to keeps a handle on this one.
    tab.opener = null;
    store
        .openAttachment(url, mime)
        .then((src) => {
            tab.location.href = src;
        })
        .catch((err: unknown) => {
            tab.close();
            console.error('anotherim: could not open the attachment', err);
        });
}

/**
 * A file the app cannot show itself, clicked: the reader is asked whether
 * to open it, with the app the system uses for that kind of file
 * (`openAttachment`), or to save it. A program the sender named is still never run: the
 * shell keeps it saved and the toast says so (`open.rs`).
 */
export async function openOrSave(store: Store, a: { url: string; name?: string; mime?: string }, acc = ''): Promise<void> {
    const name = a.name || mtprotoFileName(a.url) || t('file');
    // A .xdc shared as a plain file (no thread: nothing to run it against):
    // never to another app (a zip opener would take it), but to the saved
    // apps, whose Apps tab sends it into a chat as an app. libtacky's
    // reader refuses there what is not one.
    if (isXdcFile(a)) {
        const choice = await store.ui.choose({ title: name, confirm: t('Add to apps'), alternate: t('Save…') });
        if (choice === 'confirm') await apps(store).saveFromMessage(acc || store.state.activeAccount || '', { url: a.url, name });
        else if (choice === 'alternate') await saveAttachment(store, { url: a.url, name, mime: a.mime });
        return;
    }
    const choice = await store.ui.choose({
        title: name,
        text: t('Open it with the app your system uses for this kind of file, or save it?'),
        confirm: t('Open'),
        alternate: t('Save…'),
    });
    if (choice === 'confirm') openAttachment(store, a.url, a.mime ?? '', name);
    else if (choice === 'alternate') await saveAttachment(store, { url: a.url, name, mime: a.mime });
}

/** Only a plain web address is worth putting on the clipboard (`ChatBubble.qml`'s Copy URL rule). */
export function copyableUrl(url: string): boolean {
    return /^https?:\/\//i.test(url);
}

/*
 * The attachment menu of `ChatBubble.qml`, where it applies in a page:
 * Save…, Share, Copy URL; one not fetched yet is offered a "Download"
 * instead, one on its way "Cancel download". No "Open": a click on the
 * file opens it. Copy URL is there only for a plain web address,
 * not for an `aesgcm://` share (the fragment is the key) nor a direct
 * transfer, which has no address at all (hidden, not greyed).
 * "Delete from cache" empties the page's copy, with the other rare ones
 * below (900). "Show in folder" has no folder here. The file is the one
 * the menu is about (`menuFiles`); a message of several, opened beside
 * its files, has "Save all" instead.
 */
contribute('message', 400, ({ message: m, file, text }, store) => {
    // On the bubble and on its caption alike; on one file, that file's.
    const several = file === undefined ? messageAttachments(m).filter((a) => a.url) : [];
    if (several.length > 1) {
        return separated([{ label: t('Save all'), icon: 'save', run: () => void saveAll(store, several) }]);
    }
    const items = menuFiles(m, { file, text }).flatMap(([a]): Array<MenuItem | false> => {
        const tr = store.state.transfers[a.url];
        const here = tr?.state === 'done';
        const fetching = tr?.state === 'active';
        return [
            here && { label: t('Save…'), icon: 'save' as const, run: () => void saveAttachment(store, a) },
            here && store.canShareFiles && { label: t('Share'), icon: 'share' as const, run: () => void shareAttachment(store, a) },
            !here &&
                !fetching && {
                    label: t('Download'),
                    icon: 'download' as const,
                    run: () => store.loadAttachment(a.url, a.mime, a.size),
                },
            fetching && { label: t('Cancel download'), icon: 'close' as const, run: () => store.cancelDownload(a.url) },
            copyableUrl(a.url) && { label: t('Copy URL'), icon: 'link' as const, run: () => void store.ui.copy(a.url) },
        ];
    });
    return separated(items);
});

/** The items with a line over the first one left: a group of the menu. */
function separated(items: Array<MenuItem | false | null | undefined>): MenuItem[] {
    const out = items.filter((i): i is MenuItem => !!i);
    if (out[0]) out[0] = { ...out[0], separator: true };
    return out;
}

// Ungated: a message with nothing recorded is itself an answer the viewer gives.
contribute('message', 900, ({ acc, chat, message: m, file, text }, store) => {
    return separated([
        hasHistory(m) && {
            label: t('Edit history'),
            icon: 'history',
            run: () => store.ui.open('message-history', { acc, chat: chat.jid, messageKey: keyOf(m), disappeared: !!(m.ttl || m.expires_at) }),
        },
        ...menuFiles(m, { file, text }).map(
            ([a]) =>
                store.state.transfers[a.url]?.state === 'done' && {
                    label: t('Delete from cache'),
                    icon: 'cacheClear' as const,
                    run: () => void store.uncacheAttachment(a.url),
                },
        ),
        // A logged call was never on the wire: there is no XML to show.
        m.content?.type !== 'call' && {
            label: t('View XML'),
            icon: 'code',
            run: () => viewXml(store, acc, chat.jid, m),
        },
    ]);
});

/*
 * Last, on its own past a divider: "Delete…" on our own message, which asks
 * for everyone or on this device, and "Delete locally" on any other
 * row (local-delete.ts).
 */
contribute('message', 950, ({ acc, chat, message: m }, store) => {
    const { rows, files } = deleteRows(store, m);
    const run = () => {
        if (rows.length > 1) selection(store).clear();
        void chooseDelete(store, acc, chat, rows, files);
    };
    return [
        rows.some((r) => !files[keyOf(r)] && canDelete(r))
            ? { label: t('Delete…'), icon: 'trash', danger: true, separator: true, run }
            : rows.some(deletableLocally) && { label: t('Delete locally'), icon: 'trash', danger: true, separator: true, run },
    ];
});

contribute('chat-header', 50, (_ctx, store) => [
    { label: t('Search this chat'), icon: 'search', run: () => chatSearch(store).open() },
]);

/**
 * Ctrl+F by where the caret is: from
 * the chat's input bar, its own search bar or anything else in the chat
 * view the search in the chat; from anywhere else the chat list's search
 * box, brought out with the caret in it. On a phone with a chat open the list is not on screen (app-shell.ts
 * shows one pane below 720px), and the key searches the chat wherever the
 * focus is rather than leave it; so it does with no list on the page.
 */
shortcut('Ctrl+F', (_e, store) => {
    const list = listSearchOf(store);
    if (store.state.openChat) {
        const offScreen = typeof matchMedia === 'function' && matchMedia(NARROW).matches;
        // Messages picked are the chat's, however they were picked (a drag
        // leaves the caret in the input bar, the menu's Select leaves it
        // nowhere): one search either way.
        if (!list || offScreen || inChatField() || selection(store).count) return void chatSearch(store).open();
    }
    if (!list) return false;
    void list.findChats();
});

/**
 * Whether the focus is in the open chat: its input bar, its search bar or
 * anything else of the chat view, through the shadow roots; anywhere else
 * Ctrl+F brings out the list's search.
 */
function inChatField(): boolean {
    let el: Element | null = deepActiveElement();
    while (el) {
        const name = el.localName;
        if (name === 'aim-chat-view' || name === 'aim-composer' || name === 'aim-chat-search-bar') return true;
        const root = el.getRootNode();
        el = el.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    return false;
}

/**
 * Ctrl+C with messages picked: their text, as the selection header's Copy
 * gives it. Words selected in the page or in the focused field keep the
 * engine's own copy, and anything over the chat -- a sheet such as the
 * media viewer, which copies its picture, a menu, a dialog -- is left the key.
 * A field with only its caret has nothing to copy: a drag beside the
 * bubbles picks rows with the caret left in the input bar (empty-space.ts
 * keeps it there), so the field must not take the key.
 * The chat's search box is no field here while messages are picked: the
 * bar selects its query whenever it takes the focus, and the key is for
 * the picks, as with the search closed.
 */
shortcut('Ctrl+C', (_e, store) => {
    const sel = selection(store);
    if (!sel.count) return false;
    const ui = store.ui.state;
    if (ui.sheets.length || ui.menu || ui.dialog || store.ui.shellModal) return false;
    const active = deepActiveElement();
    if (!inSearchBox(active)) {
        if (wordsInField(active)) return false;
        const words = typeof getSelection === 'function' ? getSelection() : null;
        if (words && words.rangeCount > 0 && !words.isCollapsed) return false;
    }
    void sel.copy();
});

/** Whether `el` is the chat search bar's box (chat-search-bar.ts). */
function inSearchBox(el: Element | null): boolean {
    const root = el?.getRootNode();
    return typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot && root.host.localName === 'aim-chat-search-bar';
}

/**
 * Whether `el` is a field with words selected in it, which Ctrl+C is the
 * engine's to copy. A text field says by its selection's ends; an input
 * that keeps them to itself (an email or a number field) and a select are
 * taken to have some, and an editable element answers by its root's
 * selection.
 */
function wordsInField(el: Element | null): boolean {
    if (!isField(el)) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        try {
            const { selectionStart: a, selectionEnd: b } = el;
            return a === null || b === null || a !== b;
        } catch {
            return true;
        }
    }
    if (!(el as HTMLElement).isContentEditable) return true;
    const root = el!.getRootNode() as Document | (ShadowRoot & { getSelection?: () => globalThis.Selection | null });
    const s = typeof root.getSelection === 'function' ? root.getSelection() : getSelection();
    return !!s && s.rangeCount > 0 && !s.isCollapsed;
}

/** Esc leaves selection mode, when there is one to leave. */
shortcut('Escape', (_e, store) => {
    const sel = selection(store);
    if (!sel.count) return false;
    sel.clear();
});

/**
 * Esc that nothing above took closes the open chat, one layer at a time: what floats over the window -- a menu, a
 * dialog, a sheet, the media viewer, the details panel, the add-account
 * sheet -- went first (`overlays.ts`, `dismissTopLayer`), and a field that
 * keeps its own Esc took it before (the composer's banner, the search bar,
 * a list filter). Then, in the chat: its search bar, its thread pane, the
 * edit or the reply waiting in the field, and only then the chat itself,
 * back to the start screen's empty pane with no row picked. The draft --
 * the words and the files on the tray -- stays: closing is the switch to
 * no chat, which publishes it as any switch does (`draft-sync.ts`). A key that is still
 * composing (an IME's candidate list) is the input method's.
 */
shortcut('Escape', (e, store) => {
    const { activeAccount: acc, openChat: jid } = store.state;
    if (!jid || e.isComposing) return false;
    const search = chatSearch(store);
    if (search.state.open) return void search.close();
    if (modules.threads && threads(store).pane) return void threads(store).close();
    const d = drafts(store);
    const draft = d.get(acc, jid);
    if (draft.editing) return void dropEdit(store, acc, jid);
    if (draft.reply) return void d.cancelReply(acc, jid);
    store.closeChat();
});

/*
 * Esc with no chat open puts the chat list's search away, words and all,
 * as the Android back gesture does (`state/shell.ts` `onRootLayer`). The field keeps its own Esc while it has the focus
 * (`chat-list.ts` `#filterKey`): this is the key pressed anywhere else.
 */
shortcut('Escape', (e) => {
    if (e.isComposing) return false;
    return dismissRootLayer() || false;
});
