import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import { eventKey } from '../protocol/message-key.js';
import { sameChat } from '../protocol/model.js';
import type { Store } from './store.js';

type Args = Record<string, JsonValue | undefined>;

/**
 * A file whose upload failed, and the direct path: a
 * failed `message <Status>` (fail_reason `upload`) says with `direct`
 * whether the contact's device could take the file instead. With
 * Settings' "If the upload fails, send directly" on (libtacky's
 * `file_direct_fallback`, the default) libtacky went direct by itself
 * where it could, so a `1` comes only with it off: the page asks, and
 * Send directly is `message send_direct` on the same row. A `0` (a
 * contact with no device online that takes a file directly; nothing
 * waits for one to come online) is said once, with `direct_reason`'s why
 * (libtacky 1.5). No `direct` -- a room, a gateway's user, a stranger,
 * oneself -- leaves the row's own error, and so does an upload the user
 * stopped (fail_reason `cancelled`): nothing to ask.
 */
export function onUploadStatus(store: Store, args: Args): void {
    if (String(args.server_status ?? '') !== 'failed' || String(args.fail_reason ?? '') !== 'upload') return;
    const direct = args.direct === undefined || args.direct === null ? '' : String(args.direct);
    if (direct !== '1' && direct !== '0') return;
    const acc = String(args.acc ?? '');
    const chat = String(args.jid ?? '');
    const key = eventKey(args);
    if (!acc || !chat || !key) return;
    const reason = String(args.error ?? '') || t('unknown error');
    const name = store.state.chats.find((c) => sameChat(c, acc, chat))?.name || chat;
    if (direct === '0') {
        store.ui.toast(`${t('Upload failed: {reason}.', { reason })} ${directReasonText(String(args.direct_reason ?? '') || 'offline', name)}`, 6000);
        return;
    }
    void store.ui
        .confirm({
            title: t('Send directly?'),
            text: t("Upload failed: {reason}. Send directly to {name}'s device?", { reason, name }),
            confirm: t('Send directly'),
        })
        .then((ok) => {
            if (!ok) return;
            store.api.messageSendDirect(acc, chat, key).catch((err: unknown) => {
                const text = err instanceof Error ? err.message : String(err);
                const word = /\bsend_direct: ([a-z-]+),/.exec(text)?.[1];
                store.ui.toast(word ? directReasonText(word, name) : t('Could not send directly: {reason}', { reason: text }), 6000);
            });
        });
}

/** Why no device of the contact takes the file now: libtacky's `direct_reason`, a word not known here read as `unsupported`. */
function directReasonText(word: string, name: string): string {
    switch (word) {
        case 'offline':
            return t('{name} has no device online.', { name });
        case 'unknown':
            return t("{name}'s device has not answered yet. Try again soon.", { name });
        case 'too-large':
            return t('The file is too large to send directly.');
        default:
            return t("{name}'s device takes no direct files.", { name });
    }
}
