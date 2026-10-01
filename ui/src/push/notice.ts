import type { Summary } from './envelope.js';
import type { PushRecord } from './keystore.js';

/** What fpush-webpush sends: see another-push-server's README, "What the service worker receives". */
export interface PushBody {
    v?: number;
    kind?: 'alert' | 'voip';
    t?: string;
    enc?: string;
}

/** What the page mirrored for the worker (`keystore.ts` names and mutes). */
export interface NoticeContext {
    /** The sender's roster name, when the page knew one. */
    name?: string;
    /** The chat is muted (NOTIFY.md §2): shown silent, since a push must show something. */
    muted?: boolean;
}

/**
 * What a push's notification says. With a sealed summary it names the
 * sender -- by the roster name the page mirrored, else the address's local
 * part -- and quotes the body; without one (a browser with no X25519, or a
 * server that sealed nothing) it can only say that something came, and for
 * which account. A muted chat's push is shown silent: the browser promised
 * a notice for every push (`userVisibleOnly`), so none at all would become
 * its own generic one.
 */
export function notice(
    body: PushBody,
    rec: Pick<PushRecord, 'acc'> | undefined,
    summary: Summary | null,
    ctx: NoticeContext = {},
): { title: string; options: NotificationOptions & { renotify?: boolean; silent?: boolean } } {
    const acc = rec?.acc ?? '';
    const sender = summary?.sender ?? '';
    const call = body.kind === 'voip';
    const who = sender ? ctx.name || sender.split('@')[0] || sender : '';
    const title = call ? (who ? `Call from ${who}` : 'Incoming call') : who || 'another.im';
    const text = call ? 'Open another.im to answer.' : summary?.body || 'New message';
    return {
        title,
        options: {
            body: acc && !sender ? `${text} (${acc})` : text,
            icon: './icons/icon-192.png',
            badge: './icons/badge-96.png',
            // One notice per chat, replaced as more arrive -- and replaced by the
            // page's own notice for the same chat once the session has opened the
            // message (state/notifications.ts keyFor, the same acc\u001fjid tag);
            // without a sender, one per account.
            tag: `${acc}\u001f${sender || '*'}`,
            renotify: !ctx.muted,
            silent: !!ctx.muted,
            requireInteraction: call && !ctx.muted,
            data: { acc, jid: sender },
        },
    };
}

/** Whether a mirrored mute row still holds (an expired one reads unmuted). */
export function mutedNow(until: string | undefined, now = Date.now()): boolean {
    if (until === undefined) return false;
    if (!until || until === 'never') return true;
    const at = Date.parse(until);
    return Number.isNaN(at) || at > now;
}
