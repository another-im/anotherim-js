import type { Backend } from '../protocol/backend.js';

/** The key of an account's chat (or room) in a store's own maps. */
export function accChatKey(acc: string, jid: string): string {
    return `${acc}\n${jid}`;
}

/** Calls `fn` with each account removed from the profile. */
export function onAccountRemoved(backend: Backend, fn: (acc: string) => void): void {
    backend.on('account', 'Removed', (a) => {
        const acc = String(a.acc ?? '');
        if (acc) fn(acc);
    });
}

/**
 * Drops what `held` keeps of `acc`: keys that are the account, or start with
 * it and a newline (`accChatKey`) or a space. Whether anything went.
 */
export function dropAccount(acc: string, ...held: Array<Map<string, unknown> | Set<string>>): boolean {
    let any = false;
    for (const h of held) {
        for (const k of [...h.keys()]) {
            if (k === acc || k.startsWith(`${acc}\n`) || k.startsWith(`${acc} `)) any = h.delete(k) || any;
        }
    }
    return any;
}
