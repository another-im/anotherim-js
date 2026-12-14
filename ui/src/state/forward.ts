import { t, tn } from '../i18n/index.js';
import { keyOf, type MsgKey } from '../protocol/message-key.js';
import { isAescbcUrl, isAesgcmUrl } from '../protocol/media.js';
import { inlineThumb } from '../protocol/thumbs.js';
import { messageAttachments, messageBody, quoteParts, roomOf, stickerWord, type Message, type PreviewKind } from '../protocol/model.js';
import { authorOf, authors, knownName } from './authors.js';
import { gatewayChats } from './gateway-chat.js';
import { confirmPlainSend, neverPlainFiles } from './preferences.js';
import type { Store } from './store.js';
import { shownJid } from '../protocol/jid.js';
import { bareJid } from '../views/jid.js';
import { personNameOf } from './person-name.js';
import { wireBool } from '../protocol/coerce.js';

/**
 * A forward of a file that came encrypted into a chat that is not: sent
 * plain, after a confirmation.
 *
 * An OMEMO share's url is `aesgcm://`, its key in the fragment: reused in
 * an encrypted chat it rides inside the envelope as before, but in the
 * clear libtacky uploads the file again unencrypted (`message forward`,
 * from our own file or the decrypted download) and sends that as an
 * ordinary file. The server can read it then, so the user is asked first,
 * once for everything being forwarded.
 */

/**
 * Whether a message's file went encrypted: an `aesgcm://` share, a
 * XEP-0448 aes-256-cbc one (`aescbc://`), or a Matrix one (`mxc://`), each
 * with its key in the fragment.
 */
export function carriesEncryptedFile(m: Message): boolean {
    return messageAttachments(m).some((a) => !!a.url && (isAesgcmUrl(a.url) || isAescbcUrl(a.url) || /^(mxc|megolm\+https):\/\//i.test(a.url)));
}

/**
 * What the forward picker opens with for one message (the bubble's menu,
 * the media viewer): the whole message, or, given `file` (its 0-based place
 * among the message's files) on a message of several, that file alone --
 * a right-click on one picture of an album forwards that picture, a
 * right-click beside the pictures the album. libtacky's `message forward` takes `files` and sends
 * that share again by its url and key, never uploaded twice; a file with
 * no url yet has nothing to send, and the message goes whole.
 */
export function forwardProps(
    store: Store,
    acc: string,
    chat: string,
    m: Message,
    file?: number,
): { acc: string; chat: string; messageKey: MsgKey; files?: Record<MsgKey, number[]>; encryptedFiles: number; preview: ForwardPreview } {
    const key = keyOf(m);
    const all = messageAttachments(m);
    const one = file !== undefined && all.length > 1 && !!all[file]?.url;
    const shown = one && m.content ? { ...m, content: { ...m.content, attachments: [all[file]!] } } : m;
    return {
        acc,
        chat,
        messageKey: key,
        ...(one ? { files: { [key]: [file] } } : {}),
        encryptedFiles: carriesEncryptedFile(shown) ? 1 : 0,
        preview: forwardPreview(store, acc, chat, [shown]),
    };
}

/** A chat the picker may send to: its address, its name, whether a room. */
export interface ForwardTarget {
    jid: string;
    name: string;
    groupchat: boolean;
}

/**
 * The targets a message would go to in the clear, as libtacky decides it
 * (`omemo chat_state`: a room by its bare JID, a contact by theirs); a
 * chat through a gateway and a room's private message never encrypt. One
 * whose state cannot be read counts as clear: asking once too often is
 * better than a file going out readable without a word.
 */
export async function plainTargets(store: Store, acc: string, targets: ForwardTarget[]): Promise<ForwardTarget[]> {
    const plain = await Promise.all(
        targets.map(async (r) => {
            if (!r.groupchat && (r.jid.includes('/') || gatewayChats(store).gatewayFor(acc, r.jid))) return true;
            try {
                const st = await store.api.omemoChatState(acc, r.groupchat ? roomOf(r.jid) : r.jid);
                return !wireBool((st as { enabled?: unknown }).enabled);
            } catch {
                return true;
            }
        }),
    );
    return targets.filter((_, i) => plain[i]);
}

/**
 * The question, once for the whole forward: Cancel or Send unencrypted.
 * `plain` are the targets that are not encrypted, `files` how many of the
 * messages carry an encrypted file.
 */
export function confirmPlainForward(store: Store, plain: ForwardTarget[], files: number): Promise<boolean> {
    // confirm_plain_send off (raw settings editor only): sent as chosen, unasked.
    if (!confirmPlainSend(store.settings)) return Promise.resolve(true);
    const one = plain.length === 1 ? plain[0]! : null;
    // "Never send files unencrypted" (on by default): the
    // file goes up again encrypted, its key in the message.
    const sealed = neverPlainFiles(store.settings);
    const text = sealed
        ? one
            ? tn(
                  "{chat} is not end-to-end encrypted: the server can read the file's key.",
                  "{chat} is not end-to-end encrypted: the server can read the files' keys.",
                  files,
                  { chat: one.name || shownJid(one.jid) },
              )
            : tn(
                  "Some chats you picked are not end-to-end encrypted: the server can read the file's key.",
                  "Some chats you picked are not end-to-end encrypted: the server can read the files' keys.",
                  files,
              )
        : one
        ? tn(
              '{chat} is not end-to-end encrypted: the file is re-uploaded unencrypted, readable by the server.',
              '{chat} is not end-to-end encrypted: the files are re-uploaded unencrypted, readable by the server.',
              files,
              { chat: one.name || shownJid(one.jid) },
          )
        : tn(
              'Some chats you picked are not end-to-end encrypted: the file is uploaded again unencrypted there.',
              'Some chats you picked are not end-to-end encrypted: the files are uploaded again unencrypted there.',
              files,
          );
    return store.ui.confirm({
        title: tn('Send this file unencrypted?', 'Send these files unencrypted?', files),
        text,
        confirm: t('Send unencrypted'),
        safeFocus: true,
    });
}

/**
 * Forward with a comment, as Telegram has it.
 *
 * One chat picked: the picker closes, that chat opens, and a bar over its
 * composer holds the forward -- Telegram Desktop's: the forward arrow, a
 * thumbnail of the media, who wrote the original in the accent and one
 * line of it ("Photo", the words, "3 messages"), a cross to drop it. The
 * field's words are the comment; Send sends the comment first, then the
 * forwarded messages, as Telegram does. Several chats picked: the picker's
 * own comment field goes to every one of them, then the forwards.
 *
 * The comment is a message of its own, not a body beside <forwarded/>:
 * libtacky's forward already spends the outer body on its XEP-0428
 * stand-in ("↪ Forwarded from …", or a share's url for a reader of none
 * of SIMS, XEP-0447 or XEP-0297), its row has one body (the original's),
 * a selection is one forward per message, and a gateway (tackygram) maps
 * a forward onto Telegram's own, which has no comment either: Telegram
 * itself sends the comment as a message before the forwards. So does this.
 *
 * The pending forward is kept per chat beside the draft, in memory, until
 * it is sent or dropped (the cross, Esc): leaving the chat and coming back
 * finds it still up, as Telegram Desktop keeps it.
 */
export interface PendingForward {
    /** The chat the messages are in, on the same account as the target. */
    chat: string;
    /** The messages' keys (`message-key.ts`), oldest first. */
    keys: MsgKey[];
    /** Of a message picked file by file, the files that go, by its key; others go whole. */
    files?: Record<MsgKey, number[]>;
    /** Who wrote them, as the bar's title: one name, or several joined. */
    author: string;
    /** One line: the words, "Photo", a file's name; "N messages" for several. */
    body: string;
    /** The media kind whose glyph goes ahead of `body`. */
    kind: PreviewKind;
    /** A picture for the bar: the thumbnail's data: URI, or an object URL of our own; '' for none. */
    thumb: string;
}

/** What the bar shows of a forward: `PendingForward` without where it comes from. */
export type ForwardPreview = Omit<PendingForward, 'chat' | 'keys' | 'files'> & {
    /** A page's drawn copy of the picture (an object URL the chat may revoke), to copy for the bar. */
    src?: string;
};

/**
 * Who wrote a message to be forwarded, as the bar names them: a forward's
 * own original author, "You", the name tacky resolved for the sender
 * (`author get`), else the chat's name for a 1:1 contact, else the nick
 * or the address's node.
 */
export function forwardAuthor(store: Store, acc: string, chat: string, m: Message): string {
    if (m.forward_author) return m.forward_author;
    if (m.forward_from) return m.forward_from === acc ? t('You') : authorOf(authors(store).names(acc, chat), m.forward_from);
    if (m.is_outgoing) return t('You');
    const from = m.from_jid ?? '';
    const names = authors(store).names(acc, chat);
    const named = knownName(names, from);
    if (named) return named;
    const row = store.state.chats.find((c) => c.jid === chat);
    if (row && !row.groupchat && row.name) return row.name;
    return authorOf(names, from, m.nick ?? '');
}

/**
 * The bar's picture, title and line for the messages being forwarded
 * (oldest first): one message reads as a reply's quote does (`quoteParts`),
 * several as "N messages" under their authors' names. The picture is the
 * first image's or video's: the thumbnail it carried, else the copy this
 * page drew of it (`src`, copied by `Drafts.forward` before the chat that
 * holds it is left).
 */
export function forwardPreview(store: Store, acc: string, chat: string, messages: readonly Message[]): ForwardPreview {
    const names: string[] = [];
    for (const m of messages) {
        const who = forwardAuthor(store, acc, chat, m);
        if (who && !names.includes(who)) names.push(who);
    }
    const author = names.join(', ');
    let thumb = '';
    let src = '';
    for (const m of messages) {
        const a = messageAttachments(m).find((x) => x.type === 'image' || x.type === 'video' || /^(?:image|video)\//.test(x.mime ?? ''));
        if (!a) continue;
        thumb = inlineThumb(a.thumb);
        const tr = a.url ? store.state.transfers[a.url] : undefined;
        if (!thumb) src = tr?.poster || (a.type === 'image' || (a.mime ?? '').startsWith('image/') ? tr?.src || '' : '');
        break;
    }
    if (messages.length !== 1) {
        return { author, body: tn('{n} message', '{n} messages', messages.length), kind: '', thumb, ...(src ? { src } : {}) };
    }
    const m = messages[0]!;
    const words = m.sticker && !m.retracted ? stickerWord(m) : messageBody(m) || messageAttachments(m)[0]?.name || '';
    const q = quoteParts(words, m, '', author);
    return { author, body: q.words.replace(/\s+/g, ' ').trim(), kind: q.kind, thumb, ...(src ? { src } : {}) };
}

/**
 * Forward to one chat with a comment: the comment first as a message of
 * its own (when there are words), then one `message forward` per message,
 * oldest first, a message picked file by file with those files alone
 * (`files`). Requests and notifies leave in the order they
 * are made, so the comment is on the wire before the forwards.
 */
export function forwardWithComment(
    store: Store,
    acc: string,
    from: string,
    keys: readonly MsgKey[],
    to: string,
    comment: string,
    files: Readonly<Record<MsgKey, readonly number[]>> = {},
): void {
    const words = comment.trim();
    if (words) {
        store.api.messageSend(acc, to, words).catch((err: unknown) => console.warn('forward comment:', err));
    }
    for (const k of keys) {
        const some = files[k];
        if (some) store.forward(acc, from, k, to, some);
        else store.forward(acc, from, k, to);
    }
}

/**
 * Who a received or kept forward's header names ("Forwarded from …"):
 * "You" for our own words; a room's occupant (`room/nick`) by the chat's
 * name for them, else the nick; anyone else as a person is named
 * everywhere (`personNameOf`: the roster's name, else the nick or vCard
 * name they gave), else the name the chat's authors have, else the name
 * the forward carried when it is more than the address, else the JID.
 * `names` is the chat's `author get` map.
 */
export function forwardedFrom(store: Store | null | undefined, acc: string, m: Pick<Message, 'forward_from' | 'forward_author'>, names: Record<string, string>): string {
    const jid = m.forward_from ?? '';
    const given = m.forward_author ?? '';
    if (!jid) return given;
    const slash = jid.indexOf('/');
    const bare = bareJid(jid);
    if (slash >= 0) return knownName(names, jid) || jid.slice(slash + 1) || given || bare;
    if (acc && bare.toLowerCase() === bareJid(acc).toLowerCase()) return t('You');
    const person = personNameOf(store, acc, bare);
    if (person && person.toLowerCase() !== bare.toLowerCase()) return person;
    const named = knownName(names, jid);
    if (named) return named;
    return given && given.toLowerCase() !== bare.toLowerCase() ? given : jid;
}
