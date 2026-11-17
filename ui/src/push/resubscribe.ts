import type { PushRecord } from './keystore.js';

/**
 * `pushsubscriptionchange`: the browser replaced (or dropped) the
 * subscription under our registrations. The worker subscribes again with
 * the same application server key, marks every account's record stale so
 * the page re-registers its XEP-0357 target on its next session
 * (`state/push.ts`), and tells any open page to do it now. It cannot speak
 * XMPP itself.
 */
export interface ResubscribeStore {
    all(): Promise<PushRecord[]>;
    put(r: PushRecord): Promise<unknown>;
}

export async function resubscribe(
    pushManager: Pick<PushManager, 'subscribe' | 'getSubscription'>,
    oldSubscription: { options?: { applicationServerKey?: ArrayBuffer | null } } | null | undefined,
    store: ResubscribeStore,
): Promise<boolean> {
    const key = oldSubscription?.options?.applicationServerKey ?? (await pushManager.getSubscription())?.options.applicationServerKey ?? null;
    let renewed = false;
    if (key) {
        try {
            await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: new Uint8Array(key) });
            renewed = true;
        } catch {
            // The page will subscribe afresh when it registers.
        }
    }
    for (const rec of await store.all().catch(() => [] as PushRecord[])) {
        // One record the store will not take back leaves the others marked,
        // and the pages are still told (sw.ts): they register again anyway.
        if (rec.node) await store.put({ ...rec, stale: true }).catch(() => undefined);
    }
    return renewed;
}
