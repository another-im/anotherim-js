/*
 * IndexedDB, in memory, for node: as much of it as Emscripten's IDBFS and
 * worker/web/store.js use, with the behaviour they depend on.
 *
 *   indexedDB.open(name[, version])  upgradeneeded (with a transaction that
 *       can abort it: the database then is not made, and the open fails
 *       with AbortError), then success
 *   indexedDB.databases()            the names there are; `noDatabases`
 *       takes it away, as Safari before 14 had none
 *   indexedDB.deleteDatabase(name)   blocked while a connection is open
 *   db.transaction(stores, mode)     objectStore(): get, put(value, key),
 *       delete, index(name).openKeyCursor(); every request answers
 *       asynchronously and the transaction completes once none is left
 *
 * Values are kept as structuredClone makes them, as the real one does. The
 * knob: `failDelete` (deleteDatabase answers with an error).
 */
class Req {
    constructor(tx = null) {
        this.result = undefined;
        this.error = null;
        this.transaction = tx;
        this.onsuccess = null;
        this.onerror = null;
        this.onupgradeneeded = null;
        this.onblocked = null;
    }
    fire(kind, extra = {}) {
        const handler = this[`on${kind}`];
        if (handler) handler({ target: this, type: kind, preventDefault() {}, ...extra });
    }
}

class DOMErrorLike extends Error {
    constructor(name, message = name) {
        super(message);
        this.name = name;
    }
}

const later = (f) => setTimeout(f, 0);

class Store {
    constructor(name) {
        this.name = name;
        this.rows = new Map(); // key -> value
        this.indexes = new Map(); // name -> keyPath
    }
}

class Database {
    constructor(name, version) {
        this.name = name;
        this.version = version;
        this.stores = new Map();
    }
}

class Connection {
    constructor(factory, data) {
        this.factory = factory;
        this.data = data;
        this.closed = false;
        this.upgrade = null;
    }
    get name() { return this.data.name; }
    get version() { return this.data.version; }
    get objectStoreNames() {
        const names = [...this.data.stores.keys()];
        return { contains: (n) => names.includes(n), length: names.length };
    }
    createObjectStore(name) {
        if (!this.upgrade) throw new DOMErrorLike('InvalidStateError', 'not in an upgrade');
        const store = new Store(name);
        this.data.stores.set(name, store);
        return new StoreHandle(this.upgrade, store);
    }
    transaction(names, mode = 'readonly') {
        if (this.closed) throw new DOMErrorLike('InvalidStateError', 'the connection is closed');
        const list = Array.isArray(names) ? names : [names];
        for (const n of list) if (!this.data.stores.has(n)) throw new DOMErrorLike('NotFoundError', `no store ${n}`);
        return new Transaction(this, mode);
    }
    close() {
        this.closed = true;
        this.factory.connections.delete(this);
    }
}

class Transaction {
    constructor(conn, mode) {
        this.conn = conn;
        this.mode = mode;
        this.pending = 0;
        this.done = false;
        this.aborted = false;
        this.oncomplete = null;
        this.onerror = null;
        this.onabort = null;
        // A transaction nobody uses completes too.
        later(() => this.settle());
    }
    objectStore(name) {
        const store = this.conn.data.stores.get(name);
        if (!store) throw new DOMErrorLike('NotFoundError', `no store ${name}`);
        return new StoreHandle(this, store);
    }
    abort() {
        if (this.done) return;
        this.aborted = true;
        this.done = true;
        if (this.onabort) this.onabort({ target: { error: new DOMErrorLike('AbortError') }, preventDefault() {} });
    }
    /* A request of this transaction, answered on a later turn. */
    request(work) {
        if (this.done) throw new DOMErrorLike('TransactionInactiveError', 'the transaction has finished');
        const req = new Req(this);
        this.pending++;
        later(() => {
            if (this.aborted) return;
            try {
                req.result = work();
                req.fire('success');
            } catch (err) {
                req.error = err;
                req.fire('error');
                if (this.onerror) this.onerror({ target: req, preventDefault() {} });
            }
            this.pending--;
            later(() => this.settle());
        });
        return req;
    }
    settle() {
        if (this.done || this.pending) return;
        this.done = true;
        if (this.oncomplete) this.oncomplete({ target: this });
    }
}

class StoreHandle {
    constructor(tx, store) {
        this.tx = tx;
        this.store = store;
    }
    get indexNames() {
        const names = [...this.store.indexes.keys()];
        return { contains: (n) => names.includes(n) };
    }
    createIndex(name, keyPath) {
        this.store.indexes.set(name, keyPath);
    }
    get(key) {
        return this.tx.request(() => structuredClone(this.store.rows.get(key)));
    }
    put(value, key) {
        if (this.tx.mode !== 'readwrite') throw new DOMErrorLike('ReadOnlyError');
        const copy = structuredClone(value);
        return this.tx.request(() => {
            this.store.rows.set(key, copy);
            return key;
        });
    }
    delete(key) {
        if (this.tx.mode !== 'readwrite') throw new DOMErrorLike('ReadOnlyError');
        return this.tx.request(() => {
            this.store.rows.delete(key);
        });
    }
    index(name) {
        const keyPath = this.store.indexes.get(name);
        if (!keyPath) throw new DOMErrorLike('NotFoundError', `no index ${name}`);
        return {
            openKeyCursor: () => {
                const rows = [...this.store.rows].map(([pk, v]) => ({ pk, key: v[keyPath] })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
                let i = 0;
                let req;
                const step = () => {
                    if (i >= rows.length) return null;
                    const row = rows[i++];
                    return { key: row.key, primaryKey: row.pk, continue: () => advance() };
                };
                const advance = () => {
                    this.tx.pending++;
                    later(() => {
                        req.result = step();
                        req.fire('success');
                        this.tx.pending--;
                        later(() => this.tx.settle());
                    });
                };
                req = this.tx.request(() => step());
                return req;
            },
        };
    }
}

export class FakeIndexedDB {
    constructor() {
        this.dbs = new Map(); // name -> Database
        this.connections = new Set(); // open connections
        this.failDelete = false;
        this.opens = 0;
    }
    databases = async () => [...this.dbs.values()].map((d) => ({ name: d.name, version: d.version }));
    set noDatabases(on) {
        if (on) this.databases = undefined;
    }
    open(name, version) {
        const req = new Req();
        this.opens++;
        later(() => {
            const existing = this.dbs.get(name);
            const want = version ?? existing?.version ?? 1;
            if (existing && want < existing.version) {
                req.error = new DOMErrorLike('VersionError');
                req.fire('error');
                return;
            }
            const data = existing ?? new Database(name, 0);
            const conn = new Connection(this, data);
            if (want > data.version) {
                // The upgrade: on a copy, so that an abort leaves nothing.
                const before = { version: data.version, stores: new Map(data.stores) };
                const tx = new Transaction(conn, 'versionchange');
                conn.upgrade = tx;
                req.transaction = tx;
                req.result = conn;
                data.version = want;
                req.fire('upgradeneeded', { oldVersion: before.version, newVersion: want });
                conn.upgrade = null;
                if (tx.aborted) {
                    data.version = before.version;
                    data.stores = before.stores;
                    req.result = undefined;
                    req.error = new DOMErrorLike('AbortError', 'the upgrade was aborted');
                    req.fire('error');
                    return;
                }
                this.dbs.set(name, data);
            }
            this.connections.add(conn);
            req.result = conn;
            req.fire('success');
        });
        return req;
    }
    deleteDatabase(name) {
        const req = new Req();
        later(() => {
            if (this.failDelete) {
                req.error = new DOMErrorLike('UnknownError', 'the delete failed');
                req.fire('error');
                return;
            }
            if ([...this.connections].some((c) => c.data.name === name)) {
                req.fire('blocked');
                return;
            }
            this.dbs.delete(name);
            req.fire('success');
        });
        return req;
    }
    /** A database's rows, by store, for looking at. */
    rows(name, store = 'FILE_DATA') {
        return this.dbs.get(name)?.stores.get(store)?.rows;
    }
}
