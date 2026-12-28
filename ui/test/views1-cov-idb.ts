/*
 * A small in-memory IndexedDB, enough of it for push/keystore.ts: open with
 * an upgrade, object stores with a keyPath and indexes, get/getAll/put/delete,
 * an index's get and openKeyCursor over IDBKeyRange.only, and transactions
 * that complete once their requests are done. `faults` makes the next open,
 * request or watched transaction (one with handlers) fail the way a
 * browser's would.
 */

type Row = Record<string, unknown>;

interface StoreData {
    keyPath: string;
    rows: Map<unknown, Row>;
    indexes: Map<string, { keyPath: string; unique: boolean }>;
}

export interface FakeIdb {
    indexedDB: { open(name: string, version: number): unknown };
    IDBKeyRange: { only(v: unknown): { only: unknown } };
    /** The databases, by name: store name to rows. */
    dump(name: string): Record<string, Row[]>;
    faults: { open?: boolean; request?: boolean; abort?: boolean; txError?: boolean };
    /** How many connections are open now (each close counts down). */
    openConnections(): number;
}

class Req<T> {
    result!: T;
    error: Error | null = null;
    onsuccess: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onupgradeneeded: (() => void) | null = null;
}

export function fakeIdb(): FakeIdb {
    const dbs = new Map<string, { version: number; stores: Map<string, StoreData> }>();
    const faults: FakeIdb['faults'] = {};
    let connections = 0;

    function makeDb(data: { version: number; stores: Map<string, StoreData> }) {
        const db = {
            objectStoreNames: { contains: (n: string) => data.stores.has(n) },
            createObjectStore(name: string, opts?: { keyPath: string }) {
                const s: StoreData = { keyPath: opts?.keyPath ?? '', rows: new Map(), indexes: new Map() };
                data.stores.set(name, s);
                return {
                    createIndex(iname: string, keyPath: string, o?: { unique?: boolean }) {
                        s.indexes.set(iname, { keyPath, unique: !!o?.unique });
                    },
                };
            },
            close() {
                connections--;
            },
            transaction(name: string, _mode: string) {
                const s = data.stores.get(name);
                if (!s) throw new Error(`NotFoundError: ${name}`);
                let pending = 0;
                let done = false;
                const tx = {
                    error: null as Error | null,
                    oncomplete: null as (() => void) | null,
                    onerror: null as (() => void) | null,
                    onabort: null as (() => void) | null,
                    objectStore: () => store,
                };
                const finish = () => {
                    if (done || pending > 0) return;
                    done = true;
                    setTimeout(() => {
                        if (faults.abort && tx.onabort) {
                            faults.abort = false;
                            tx.error = new Error('AbortError');
                            tx.onabort?.();
                        } else if (faults.txError && tx.onerror) {
                            faults.txError = false;
                            tx.error = new Error('TransactionError');
                            tx.onerror?.();
                        } else tx.oncomplete?.();
                    }, 0);
                };
                const request = <T>(fn: () => T): Req<T> => {
                    const r = new Req<T>();
                    pending++;
                    setTimeout(() => {
                        if (faults.request) {
                            faults.request = false;
                            r.error = new Error('DataError');
                            r.onerror?.();
                        } else {
                            r.result = structuredClone(fn());
                            r.onsuccess?.();
                        }
                        pending--;
                        finish();
                    }, 0);
                    return r;
                };
                const byIndex = (iname: string, v: unknown) => {
                    const ix = s.indexes.get(iname)!;
                    return [...s.rows.values()].filter((row) => row[ix.keyPath] === v);
                };
                const store = {
                    get: (k: unknown) => request(() => s.rows.get(k)),
                    getAll: () => request(() => [...s.rows.values()]),
                    // `key` for a store made without a keyPath.
                    put: (row: Row, key?: unknown) =>
                        request(() => {
                            const k = key ?? row[s.keyPath];
                            s.rows.set(k, structuredClone(row));
                            return k;
                        }),
                    delete: (k: unknown) =>
                        request(() => {
                            s.rows.delete(k);
                            return undefined;
                        }),
                    clear: () =>
                        request(() => {
                            s.rows.clear();
                            return undefined;
                        }),
                    index: (iname: string) => ({
                        get: (v: unknown) => request(() => byIndex(iname, v)[0]),
                        openKeyCursor(range: { only: unknown }) {
                            const keys = byIndex(iname, range.only).map((row) => row[s.keyPath]);
                            const r = new Req<{ primaryKey: unknown; continue(): void } | null>();
                            let i = 0;
                            pending++;
                            const step = () =>
                                setTimeout(() => {
                                    if (i < keys.length) {
                                        r.result = { primaryKey: keys[i++], continue: step };
                                        r.onsuccess?.();
                                    } else {
                                        r.result = null;
                                        r.onsuccess?.();
                                        pending--;
                                        finish();
                                    }
                                }, 0);
                            step();
                            return r;
                        },
                    }),
                };
                return tx;
            },
        };
        return db;
    }

    const indexedDB = {
        open(name: string, version: number) {
            const r = new Req<unknown>();
            setTimeout(() => {
                if (faults.open) {
                    faults.open = false;
                    r.error = new Error('VersionError');
                    r.onerror?.();
                    return;
                }
                let data = dbs.get(name);
                const upgrade = !data || data.version < version;
                if (!data) {
                    data = { version, stores: new Map() };
                    dbs.set(name, data);
                }
                const db = makeDb(data);
                r.result = db;
                connections++;
                if (upgrade) {
                    data.version = version;
                    r.onupgradeneeded?.();
                }
                r.onsuccess?.();
            }, 0);
            return r;
        },
    };

    return {
        indexedDB,
        IDBKeyRange: { only: (v: unknown) => ({ only: v }) },
        faults,
        dump(name) {
            const out: Record<string, Row[]> = {};
            for (const [n, s] of dbs.get(name)?.stores ?? []) out[n] = [...s.rows.values()];
            return out;
        },
        openConnections: () => connections,
    };
}
