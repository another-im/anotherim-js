import type { Summary } from './envelope.js';
import type { PushRecord } from './keystore.js';

/** What fpush-webpush sends: see another-fpush's README, "What the service worker receives". */
export interface PushBody {
    v?: number;
    kind?: 'alert' | 'voip';
    t?: string;
    enc?: string;
}

/**
 * What a push's notification says. With a sealed summary it names the
 * sender and quotes the body; without one (a browser with no X25519, or a
 * server that sealed nothing) it can only say that something came, and
 * for which account.
 */
export function notice(
    body: PushBody,
    rec: Pick<PushRecord, 'acc'> | undefined,
    summary: Summary | null,
): { title: string; options: NotificationOptions & { renotify?: boolean } } {
    const acc = rec?.acc ?? '';
    const sender = summary?.sender ?? '';
    const call = body.kind === 'voip';
    const who = sender ? sender.split('@')[0] || sender : '';
    const title = call ? (who ? `Call from ${who}` : 'Incoming call') : who || 'another.im';
    const text = call ? 'Open another.im to answer.' : summary?.body || 'New message';
    return {
        title,
        options: {
            body: acc && !sender ? `${text} (${acc})` : text,
            icon: './icons/icon-192.png',
            badge: './icons/badge-96.png',
            // One notice per chat, replaced as more arrive; without a sender,
            // one per account.
            tag: `${acc}\n${sender || '*'}`,
            renotify: true,
            requireInteraction: call,
            data: { acc, jid: sender },
        },
    };
}
