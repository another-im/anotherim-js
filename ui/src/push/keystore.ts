/**
 * What the page and its service worker share about push, in IndexedDB --
 * the one store both can open, and the one that keeps a `CryptoKey` as a key
 * (structured clone) rather than as exported bytes.
 *
 * `accounts`: one record per account: the tag its pushes carry (so a push
 * can be traced to an account without the push saying which), the X25519
 * key pair mod_apush seals summaries to (the private half made
 * non-extractable), the registration last sent, so a changed subscription
 * can withdraw it, and `stale` once the browser rotated the subscription
 * under it (`pushsubscriptionchange`), so the page re-registers.
 *
 * `names` and `mutes` (NOTIFY.md §2, push.md "Sender names"): what the page
 * mirrors so the worker, which has no session, can name a sender and keep a
 * muted chat's push quiet. One row per account and JID.
 */

export interface PushRecord {
    acc: string;
    /** Opaque, random, per account; apushd returns it as `t` in every push. */
    tag: string;
    /**
     * The address-derived tag an older page registered with, replaced by a
     * random [tag]: the shell's map forgets it once the new tag is
     * registered (state/push.ts), so a push under it names no account.
     */
    retiredTag?: string;
    privateKey: CryptoKey | null;
    /**
     * The private half as a JWK, where this browser's IndexedDB refused the
     * key object itself (WebKit on iOS: "Failed to store record in an
     * IDBObjectStore", a DataCloneError, from a page that cannot wrap a
     * CryptoKey for storage). `privateKey` is then null; `push/handle.ts` imports it.
     */
    privateJwk?: JsonWebKey;
    /** Raw X25519 public key, standard base64, as `apushEncryptionPublicKey`. */
    publicKey: string;
    /** The XEP-0357 node registered (the encoded subscription), '' for none. */
    node: string;
    /** The push service's JID it was registered with. */
    service: string;
    /** The subscription behind `node` was replaced by the browser; register again. */
    stale?: boolean;
    /**
     * The service's push module (`pushModule`) and whether the target took
     * the mute lists, as last registered: what a session of the call tier,
     * which cannot ask the service, declares a new token with (Push
     * `#registerLocked`). Absent on records an older page wrote.
     */
    module?: string;
    muteLists?: boolean;
    /** Declared with `sealedMentions` (state/push.ts): a public target from before it is declared again. */
    sealed?: boolean;
    /** Registered with the public App Server (`push set_public_target`, state/push.ts PUBLIC_SERVICE). */
    public?: boolean;
    /** The public App Server's VAPID key, and when the target was last declared there (ms): Push reuses both while it holds. */
    vapid?: string;
    registeredAt?: number;
}

export interface NameRow {
    key: string;
    acc: string;
    jid: string;
    name: string;
}

export interface MuteRow {
    key: string;
    acc: string;
    jid: string;
    /** `never` or an RFC 3339 stamp. */
    until: string;
    /** A mention still gets through (a room on mentions only): a push flagged a mention rings. Absent on rows an older page wrote. */
    mentions?: boolean;
}

const DB = 'anotherim-push';
const STORE = 'accounts';
const NAMES = 'names';
const MUTES = 'mutes';

export function rowKey(acc: string, jid: string): string {
    return `${acc}\n${jid}`;
}

function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 2);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE)) {
                db.createObjectStore(STORE, { keyPath: 'acc' }).createIndex('tag', 'tag', { unique: true });
            }
            for (const name of [NAMES, MUTES]) {
                if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'key' }).createIndex('acc', 'acc');
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

/** Delete every row of `acc` from a store indexed by account (`names`, `mutes`). */
async function dropAccount(store: string, acc: string): Promise<void> {
    const db = await open();
    try {
        await new Promise<void>((resolve, reject) => {
            const t = db.transaction(store, 'readwrite');
            const rows = t.objectStore(store);
            const req = rows.index('acc').openKeyCursor(IDBKeyRange.only(acc));
            req.onsuccess = () => {
                const cursor = req.result;
                if (!cursor) return;
                rows.delete(cursor.primaryKey);
                cursor.continue();
            };
            t.oncomplete = () => resolve();
            t.onerror = () => reject(t.error);
            t.onabort = () => reject(t.error);
        });
    } finally {
        db.close();
    }
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await open();
    try {
        return await new Promise<T>((resolve, reject) => {
            const req = fn(db.transaction(store, mode).objectStore(store));
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    } finally {
        db.close();
    }
}

export const keystore = {
    get: (acc: string) => tx<PushRecord | undefined>(STORE, 'readonly', (s) => s.get(acc)),
    byTag: (tag: string) => tx<PushRecord | undefined>(STORE, 'readonly', (s) => s.index('tag').get(tag)),
    all: () => tx<PushRecord[]>(STORE, 'readonly', (s) => s.getAll()),
    put: (r: PushRecord) => tx<IDBValidKey>(STORE, 'readwrite', (s) => s.put(r)),
    remove: (acc: string) => tx<undefined>(STORE, 'readwrite', (s) => s.delete(acc)),
};

/** The sender names the worker shows (the page writes, the worker reads). */
export const names = {
    get: (acc: string, jid: string) => tx<NameRow | undefined>(NAMES, 'readonly', (s) => s.get(rowKey(acc, jid))),
    put: (acc: string, jid: string, name: string) =>
        tx<IDBValidKey>(NAMES, 'readwrite', (s) => s.put({ key: rowKey(acc, jid), acc, jid, name } satisfies NameRow)),
    remove: (acc: string, jid: string) => tx<undefined>(NAMES, 'readwrite', (s) => s.delete(rowKey(acc, jid))),
    /** Every name of an account that was removed. */
    forget: (acc: string) => dropAccount(NAMES, acc),
};

/** The mute list the worker honours (NOTIFY.md §2). */
export const mutes = {
    get: (acc: string, jid: string) => tx<MuteRow | undefined>(MUTES, 'readonly', (s) => s.get(rowKey(acc, jid))),
    put: (acc: string, jid: string, until: string, mentions: boolean) =>
        tx<IDBValidKey>(MUTES, 'readwrite', (s) => s.put({ key: rowKey(acc, jid), acc, jid, until, mentions } satisfies MuteRow)),
    remove: (acc: string, jid: string) => tx<undefined>(MUTES, 'readwrite', (s) => s.delete(rowKey(acc, jid))),
    /** Every mute of an account that was removed. */
    forget: (acc: string) => dropAccount(MUTES, acc),
};

/**
 * A tag for an account's registration: short, random and kept in its
 * record. It is what says whose a push is (the shells' tag map): every
 * server of the user's is given the install's one endpoint and envelope
 * key, so a tag another server could work out would let it push in the
 * name of an account that is not on it (the native audit, B5-M1).
 */
export function tagFor(): string {
    return tagOf(crypto.getRandomValues(new Uint8Array(9)));
}

/**
 * The tag an older page made for `acc`, from its address alone and so
 * known to any server: a record that still has it is given a random one
 * ([tagFor]) and registers again (state/push.ts `#record`).
 */
export async function derivedTagFor(acc: string): Promise<string> {
    return tagOf(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`anotherim-push\n${acc}`))));
}

function tagOf(bytes: Uint8Array): string {
    let s = '';
    for (const c of bytes.slice(0, 9)) s += String.fromCharCode(c);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_');
}

/** Everything here gone (Start over): every account's record and key, the names and the mutes. */
export function wipe(): Promise<void> {
    if (typeof indexedDB === 'undefined') return Promise.resolve();
    return new Promise((resolve, reject) => {
        const req = indexedDB.deleteDatabase(DB);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
        // Another page has it open for a moment: it goes as that one lets go.
        req.onblocked = () => resolve();
    });
}
