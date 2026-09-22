/**
 * What the page and its service worker share about push, in IndexedDB --
 * the one store both can open, and the one that keeps a `CryptoKey` as a key
 * (structured clone) rather than as exported bytes.
 *
 * One record per account: the tag its pushes carry (so a push can be traced
 * to an account without the push saying which), the X25519 key pair
 * mod_fpush seals summaries to (the private half made non-extractable), and
 * the registration last sent, so a changed subscription can withdraw it.
 */

export interface PushRecord {
    acc: string;
    /** Opaque, per account; fpush returns it as `t` in every push. */
    tag: string;
    privateKey: CryptoKey | null;
    /** Raw X25519 public key, standard base64, as `fpushEncryptionPublicKey`. */
    publicKey: string;
    /** The XEP-0357 node registered (the encoded subscription), '' for none. */
    node: string;
    /** The push service's JID it was registered with. */
    service: string;
}

const DB = 'anotherim-push';
const STORE = 'accounts';

function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE)) {
                db.createObjectStore(STORE, { keyPath: 'acc' }).createIndex('tag', 'tag', { unique: true });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await open();
    try {
        return await new Promise<T>((resolve, reject) => {
            const req = fn(db.transaction(STORE, mode).objectStore(STORE));
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    } finally {
        db.close();
    }
}

export const keystore = {
    get: (acc: string) => tx<PushRecord | undefined>('readonly', (s) => s.get(acc)),
    byTag: (tag: string) => tx<PushRecord | undefined>('readonly', (s) => s.index('tag').get(tag)),
    all: () => tx<PushRecord[]>('readonly', (s) => s.getAll()),
    put: (r: PushRecord) => tx<IDBValidKey>('readwrite', (s) => s.put(r)),
    remove: (acc: string) => tx<undefined>('readwrite', (s) => s.delete(acc)),
};

/** A tag for an account: short, stable, and not the JID itself. */
export async function tagFor(acc: string): Promise<string> {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`anotherim-push\n${acc}`)));
    let s = '';
    for (const c of d.slice(0, 9)) s += String.fromCharCode(c);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_');
}
