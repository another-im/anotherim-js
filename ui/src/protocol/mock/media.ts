import type { JsonValue } from '../frames.js';
import type { MediaCounts, MediaKind, MediaQueryKind, Message } from '../model.js';
import { attachmentMediaKind, extractLinks, messageAttachments, messageBody } from '../model.js';
import { mockHandler } from './handlers.js';

/*
 * The media browser's two queries (MEDIA.md §4), answered over the mock's
 * history the way the store answers them: rows with media, newest first,
 * `kind` narrowing them (`media` is image or video), `before` paging back
 * from a stamp, `limit` rows at a time; and one count per kind. A row
 * carries `chat_jid` as a search hit does, since an empty `chat` spans
 * every conversation.
 */

function rows(history: Record<string, Message[]>, chat: string): Array<Message & { chat_jid: string }> {
    const out: Array<Message & { chat_jid: string }> = [];
    for (const [jid, list] of Object.entries(history)) {
        if (chat && jid !== chat) continue;
        for (const m of list) if (messageMediaKinds(m).size) out.push({ ...m, chat_jid: jid });
    }
    return out.sort((a, b) => b.timestamp - a.timestamp);
}

mockHandler('message.media', (args, ctx) => {
    const kind = String(args.kind ?? '') as MediaQueryKind | '';
    const limit = Number(args.limit ?? 60) || 60;
    const before = Number(args.before ?? 0);
    const all = rows(ctx.history, String(args.chat ?? ''));
    const page = all
        .filter((m) => matchesMediaKind(messageMediaKinds(m), kind))
        .filter((m) => !before || m.timestamp < before)
        .slice(0, limit);
    return page as unknown as JsonValue;
});

mockHandler('message.media_counts', (args, ctx) => {
    const counts: MediaCounts = { media: 0, image: 0, video: 0, audio: 0, file: 0, link: 0 };
    for (const m of rows(ctx.history, String(args.chat ?? ''))) {
        const kinds = messageMediaKinds(m);
        for (const k of kinds) counts[k] = (counts[k] ?? 0) + 1;
        if (kinds.has('image') || kinds.has('video')) counts.media = (counts.media ?? 0) + 1;
    }
    return counts as JsonValue;
});

/** The media kinds one message carries, as its `media` column would list them. */
export function messageMediaKinds(m: Message): Set<MediaKind> {
    const kinds = new Set<MediaKind>();
    if (m.retracted) return kinds;
    const attachments = messageAttachments(m);
    for (const a of attachments) kinds.add(attachmentMediaKind(a));
    if (extractLinks(messageBody(m), attachments).length) kinds.add('link');
    return kinds;
}

/** Whether a message's kinds answer one `message media -kind`. */
export function matchesMediaKind(kinds: ReadonlySet<MediaKind>, kind: MediaQueryKind | ''): boolean {
    if (!kind) return kinds.size > 0;
    if (kind === 'media') return kinds.has('image') || kinds.has('video');
    return kinds.has(kind);
}
