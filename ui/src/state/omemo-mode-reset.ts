import { roomOf } from '../protocol/model.js';
import { omemoChats } from './omemo-chat.js';
import type { Store } from './store.js';

/**
 * The setting that says an account's chats were put back to OMEMO mode
 * `auto`; one per account, in the profile's settings, so it holds across
 * restarts and every window of the profile.
 */
export function modeResetKey(acc: string): string {
    return `omemo_modes_reset:${acc}`;
}

/**
 * Put every chat of `acc` whose OMEMO mode (`omemo mode`) is `legacy` or
 * `modern` back to `auto` (`omemo set_mode`), once per account. The
 * per-chat versions selector is gone from the OMEMO keys window (the user,
 * 2026-11-01: the profile becomes the account's, in My profile, later;
 * "assume both"), so a chat left on one version would have no way back.
 * Done once and remembered (`modeResetKey`), so it never fights a later
 * per-account choice; a failure part way (the session went) leaves the
 * mark unset and the next connect tries again. Resolves how many chats
 * were changed.
 */
export async function resetModes(store: Store, acc: string): Promise<number> {
    const key = modeResetKey(acc);
    if (store.settings.get(key) === '1') return 0;
    let done: string;
    try {
        done = await store.settings.read(key);
    } catch {
        return 0;
    }
    if (done === '1') return 0;
    const jids = new Set<string>();
    for (const c of store.state.chats) {
        if (c.acc !== acc || c.kind === 'mtproto') continue;
        jids.add(c.groupchat ? roomOf(c.jid) : c.jid);
    }
    const chats = omemoChats(store);
    let changed = 0;
    try {
        for (const jid of jids) {
            // A choice made with the details' switch meanwhile is the user's, not the old selector's.
            if (chats.chosen(acc, jid)) continue;
            const mode = await store.api.omemoMode(acc, jid);
            if (mode !== 'legacy' && mode !== 'modern') continue;
            if (chats.chosen(acc, jid)) continue;
            await chats.setMode(acc, jid, 'auto');
            changed++;
        }
    } catch {
        return changed;
    }
    store.settings.set(key, '1');
    return changed;
}

/**
 * Run `resetModes` for each account as its session comes up, once its chat
 * list has been read (the modes are the session's store's, open only once
 * connected; the chats are what it walks). The main window's alone.
 */
export function installOmemoModeReset(store: Store): () => void {
    const running = new Set<string>();
    const waiting = new Map<string, () => void>();
    const run = (acc: string) => {
        if (running.has(acc)) return;
        running.add(acc);
        void resetModes(store, acc).finally(() => running.delete(acc));
    };
    const off = store.onConnected((acc) => {
        if (store.state.chatsListed.includes(acc)) {
            run(acc);
            return;
        }
        if (waiting.has(acc)) return;
        const unsub = store.subscribe(() => {
            if (!store.state.chatsListed.includes(acc)) return;
            waiting.get(acc)?.();
            waiting.delete(acc);
            run(acc);
        });
        waiting.set(acc, unsub);
    });
    return () => {
        off();
        for (const unsub of waiting.values()) unsub();
        waiting.clear();
    };
}
