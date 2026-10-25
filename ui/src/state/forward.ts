import { t, tn } from '../i18n/index.js';
import { isAesgcmUrl } from '../protocol/media.js';
import { messageAttachments, roomOf, type Message } from '../protocol/model.js';
import { gatewayChats } from './gateway-chat.js';
import type { Store } from './store.js';

/**
 * A forward of a file that came encrypted into a chat that is not (the
 * user, 2026-10-25: "forward of AESGCM encrypted files to non-encrypted
 * chat does not work (however we have anything to decrypt the file) -- so
 * maybe just send plain with confirmation?").
 *
 * An OMEMO share's url is `aesgcm://`, its key in the fragment: reused in
 * an encrypted chat it rides inside the envelope as before, but in the
 * clear libtacky uploads the file again unencrypted (`message forward`,
 * from our own file or the decrypted download) and sends that as an
 * ordinary file. The server can read it then, so the user is asked first,
 * once for everything being forwarded.
 */

/** Whether a message's file went encrypted: an `aesgcm://` share. */
export function carriesEncryptedFile(m: Message): boolean {
    return messageAttachments(m).some((a) => !!a.url && isAesgcmUrl(a.url));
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
                return !truthy((st as { enabled?: unknown }).enabled);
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
    const one = plain.length === 1 ? plain[0]! : null;
    const text = one
        ? tn(
              'It was sent to you encrypted. {chat} is not end-to-end encrypted, so the file will be uploaded again without encryption and the server can read it.',
              'They were sent to you encrypted. {chat} is not end-to-end encrypted, so the files will be uploaded again without encryption and the server can read them.',
              files,
              { chat: one.name || one.jid },
          )
        : tn(
              'It was sent to you encrypted. Some of the chats you picked are not end-to-end encrypted, so the file will be uploaded again without encryption and the server can read it.',
              'They were sent to you encrypted. Some of the chats you picked are not end-to-end encrypted, so the files will be uploaded again without encryption and the server can read them.',
              files,
          );
    return store.ui.confirm({
        title: tn('Send this file unencrypted?', 'Send these files unencrypted?', files),
        text,
        confirm: t('Send unencrypted'),
        safeFocus: true,
    });
}

function truthy(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}
