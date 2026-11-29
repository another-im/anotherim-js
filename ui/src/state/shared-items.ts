import type { SharedItem } from '../protocol/generated/api.js';
import { roomOf } from '../protocol/model.js';
import { onAccountRemoved } from './per-account.js';
import type { Store } from './store.js';

/**
 * libtacky's shared items (module `shared`, sync-0.md §5): small values a
 * JID publishes for an audience, with up to four blobs of bytes, read for
 * our own JID and every contact's. This app keeps two keys there, each read
 * by its own module: `profile-style` (state/profile-styles.ts) and `cover`
 * (state/covers.ts).
 *
 * A contact's bytes are fetched only while the host shows the contact
 * (`shared visible` / `invisible`, per JID, not per key): both modules mark
 * the same JIDs, so the marks are counted here, one per module, and
 * libtacky is told only of the first and the last.
 */

function key(acc: string, jid: string): string {
    return `${acc.toLowerCase()}\n${roomOf(jid).toLowerCase()}`;
}

export class SharedMarks {
    #store: Store;
    /** "acc\njid" -> the modules marking it. */
    #marks = new Map<string, Set<string>>();

    constructor(store: Store) {
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => this.forget(acc));
    }

    /** `who` shows `jid`: its bytes are fetched. Whether it was marked now (false when `who` had already). */
    show(acc: string, jid: string, who: string): boolean {
        const k = key(acc, jid);
        let m = this.#marks.get(k);
        if (m?.has(who)) return false;
        const first = !m?.size;
        if (!m) {
            m = new Set();
            this.#marks.set(k, m);
        }
        m.add(who);
        if (first) {
            try {
                this.#store.api.wire.shared.visible({ acc, jid: roomOf(jid) });
            } catch {
                // No backend to tell (a page going away): asked again at the next show.
                m.delete(who);
                return false;
            }
        }
        return true;
    }

    /** `who` no longer shows `jid`; the last to stop tells libtacky. */
    hide(acc: string, jid: string, who: string): boolean {
        const k = key(acc, jid);
        const m = this.#marks.get(k);
        if (!m?.delete(who)) return false;
        if (m.size) return true;
        this.#marks.delete(k);
        try {
            this.#store.api.wire.shared.invisible({ acc, jid: roomOf(jid) });
        } catch {
            // No module: nothing was marked.
        }
        return true;
    }

    /** Every mark of `acc` gone (the account removed). */
    forget(acc: string): void {
        const prefix = `${acc.toLowerCase()}\n`;
        for (const k of [...this.#marks.keys()]) if (k.startsWith(prefix)) this.#marks.delete(k);
    }
}

export function sharedMarks(store: Store): SharedMarks {
    return store.feature('shared-marks', (s) => new SharedMarks(s));
}

/** An item's value as a JSON object; null for none, a deleted item, or one that is not. */
export function itemJson(item: SharedItem | null | undefined): Record<string, unknown> | null {
    if (!item || item.exists === false || !item.value) return null;
    try {
        const v = JSON.parse(item.value) as unknown;
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

/** A SHA-256 as shared items name bytes: 64 lower-case hex digits. */
export function isBlobHash(v: unknown): v is string {
    return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
}
