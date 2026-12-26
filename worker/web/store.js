/*
 * Where the backend's store lives in a browser, and getting it there.
 *
 * `openStore(Module)` mounts the store at /store and says which kind it got:
 *
 *   'opfs'    the Origin Private File System, files used in place through
 *             sync access handles (worker/js/opfsfs.js). Every browser with
 *             FileSystemSyncAccessHandle: Chromium 108+, Firefox 111+,
 *             Safari 16.4+.
 *   'idbfs'   IndexedDB, the whole tree copied into memory at boot and back
 *             out on the persistence pass. Only where OPFS's sync handles
 *             are missing (an older Safari), or for the one session in which
 *             a migration (below) failed.
 *   'memory'  neither: a private window or blocked site data, and node.
 *             The backend then runs `-transient 1`.
 *
 * The migration. A store kept by an earlier build is in IndexedDB (database
 * "/store", IDBFS's format). The first time this build finds OPFS usable and
 * its own directory without a marker, it reads the old tree through IDBFS
 * exactly as the old build would have, copies every file into the OPFS
 * pool, reads each one back and compares it, flushes, and only then writes
 * the marker (store.json) -- after which the OPFS store is the store and the
 * old database is deleted. Any failure before the marker leaves the old
 * database untouched and this session on it (IDBFS, as before); the next
 * start tries again. While the old database is there, a pool without a
 * marker is never a store a session has used, which is what makes it safe
 * to clear one (what a copy interrupted part-way left) before copying again;
 * without an old database, files with no marker are kept.
 *
 * One tab at a time. Sync access handles are exclusive, so a second tab could
 * not open the pool anyway; the store is also held under a Web Lock for the
 * worker's life, and a tab that cannot get it within LOCK_WAIT_MS (a reload
 * waits for the page it replaces to let go) is refused with a StoreBusyError
 * before anything is opened. With the lock ours, files still held are a gone
 * worker's (the browser lets its lock go first, its handles a moment after): they are tried
 * again for HANDLES_WAIT_MS. The IDBFS fallback takes the same lock: two
 * tabs on one IndexedDB copy would each write back their own snapshot over
 * the other's.
 *
 * `env` replaces the browser's globals, for worker/test/store.mjs:
 * navigator (storage, locks), FileSystemSyncAccessHandle, and `legacy`, the
 * old store's three operations (exists, mount, drop), IDBFS's by default.
 */
export const STORE = '/store';
export const OPFS_DIR = 'anotherim-store';
export const MARKER = 'store.json';
export const LOCK = 'anotherim-store';
export const LOCK_WAIT_MS = 5000;
export const HANDLES_WAIT_MS = 2000;
const HANDLES_PAUSE_MS = 50;
const IDB_NAME = STORE; // IDBFS names its database after the mount point
const SUBDIRS = ['config', 'data', 'cache'];

export class StoreBusyError extends Error {
    constructor() {
        super('another.im is already open in another tab of this browser');
        this.name = 'StoreBusyError';
        this.code = 'store-busy';
    }
}

/** What the old store is to a migration; IDBFS over IndexedDB by default. */
export function idbfsLegacy(Module, idb = globalThis.indexedDB) {
    return {
        available: () => Boolean(idb && Module.IDBFS),
        async exists() {
            if (!idb) return false;
            if (typeof idb.databases === 'function') {
                const all = await idb.databases();
                return all.some((d) => d.name === IDB_NAME);
            }
            // No databases(): open without a version, and abort the upgrade
            // that a database which did not exist would need.
            return new Promise((resolve) => {
                const req = idb.open(IDB_NAME);
                req.onupgradeneeded = () => req.transaction.abort();
                req.onsuccess = () => {
                    req.result.close();
                    resolve(true);
                };
                req.onerror = () => resolve(false);
            });
        },
        /* Mount the old store at `at` (it must be STORE: the name is the database's). */
        async mount(at) {
            Module.FS.mount(Module.IDBFS, {}, at);
            // `true` is the direction that *reads*: IndexedDB into the filesystem.
            await new Promise((resolve, reject) => {
                Module.FS.syncfs(true, (err) => (err ? reject(err) : resolve()));
            });
        },
        async drop() {
            Module.IDBFS.quit(); // its open connection would block the delete
            await new Promise((resolve, reject) => {
                const req = idb.deleteDatabase(IDB_NAME);
                req.onsuccess = () => resolve();
                req.onerror = () => reject(req.error);
                req.onblocked = () => reject(new Error('the old IndexedDB store is still open'));
            });
        },
    };
}

export async function openStore(Module, env = {}) {
    const nav = 'navigator' in env ? env.navigator : globalThis.navigator;
    const SyncHandle = 'FileSystemSyncAccessHandle' in env ? env.FileSystemSyncAccessHandle : globalThis.FileSystemSyncAccessHandle;
    const legacy = env.legacy ?? idbfsLegacy(Module);
    const log = env.log ?? console;

    const locked = await takeLock(nav?.locks, env.lockWaitMs ?? LOCK_WAIT_MS);
    // Without the lock, held files may be an open tab's: no second try.
    const handlesWaitMs = locked ? (env.handlesWaitMs ?? HANDLES_WAIT_MS) : 0;
    Module.FS.mkdir(STORE);

    if (SyncHandle && Module.OPFSFS && typeof nav?.storage?.getDirectory === 'function') {
        let root = null;
        try {
            root = await nav.storage.getDirectory();
        } catch (err) {
            // Storage refused outright (a private window, site data blocked):
            // whatever IndexedDB says next decides between it and memory.
            log.warn('anotherim: no OPFS here:', err);
        }
        if (root) {
            const opened = await openOpfs(Module, root, legacy, log, handlesWaitMs);
            if (opened) return opened;
        }
    }
    return mountLegacy(Module, legacy, log);
}

/*
 * The OPFS store, migrated into first when there is an old one. Null when
 * this browser's handles are of no use to us (the session then goes on as
 * the old build did); throws StoreBusyError for a store another tab holds,
 * and anything else that goes wrong opening a store that is in use -- with
 * a marker there is no falling back, since the old store is gone and an
 * empty one in its place would look like every account had been lost.
 */
async function openOpfs(Module, root, legacy, log, handlesWaitMs) {
    const OPFSFS = Module.OPFSFS;
    const dir = await root.getDirectoryHandle(OPFS_DIR, { create: true });
    let pool;
    try {
        pool = await whenLetGo(() => OPFSFS.openPool(dir), handlesWaitMs);
    } catch (err) {
        if (isHeld(err)) throw new StoreBusyError();
        if (err?.code === 'unsupported') {
            log.warn('anotherim: OPFS sync access handles are asynchronous here; staying on IndexedDB');
            return null;
        }
        throw err;
    }
    const marker = await whenLetGo(() => readMarker(dir), handlesWaitMs);
    if (marker) {
        mountPool(Module, pool);
        // The old database outlived its copy once (a delete that failed or
        // was cut short): try again.
        if (marker.from === 'idbfs') await dropLegacy(legacy, log);
        return { kind: 'opfs', marker };
    }

    let old;
    try {
        old = legacy.available() && (await legacy.exists());
    } catch (err) {
        // Not knowing is not "no": a marker written now would strand
        // whatever IndexedDB holds. This session stays where the old build was.
        log.warn('anotherim: could not look for an IndexedDB store:', err);
        OPFSFS.closePool(pool);
        return mountLegacy(Module, legacy, log);
    }
    if (!old) {
        // A pool with files and no marker, and no old store it could have
        // been copied from: only damage to the marker leads here (the old
        // database is deleted only after the marker is written). The files
        // are kept and mounted, and the marker is written again.
        const from = OPFSFS.poolIsEmpty(pool) ? 'none' : 'recovered';
        if (from === 'recovered') log.warn('anotherim: the OPFS store had lost its marker; keeping its files');
        const fresh = { version: 1, from, at: Date.now() };
        await writeMarker(dir, fresh);
        mountPool(Module, pool);
        return { kind: 'opfs', marker: fresh };
    }

    // An old store and no marker: nothing has run on this pool, and what is
    // in it is a copy that did not finish. It goes, and the copy starts over.
    if (!OPFSFS.poolIsEmpty(pool)) OPFSFS.resetPool(pool);
    const t0 = Date.now();
    let copied;
    try {
        copied = await migrate(Module, pool, legacy);
    } catch (err) {
        log.error('anotherim: moving the store to OPFS failed; it stays in IndexedDB for now:', err);
        try {
            OPFSFS.resetPool(pool);
        } catch {
            // The next start clears it anyway: there is no marker.
        }
        OPFSFS.closePool(pool);
        const kept = await mountLegacy(Module, legacy, log);
        return { ...kept, migrationError: err?.message || (err?.errno ? `errno ${err.errno}` : String(err)) };
    }
    // Written once, after the copy is flushed and before the old database
    // goes, and never rewritten: a marker that a crash cut short is then
    // only ever one whose old database is still there to copy from again.
    const done = { version: 1, from: 'idbfs', at: Date.now(), files: copied.files, bytes: copied.bytes, ms: Date.now() - t0 };
    await writeMarker(dir, done);
    mountPool(Module, pool);
    await dropLegacy(legacy, log);
    return { kind: 'opfs', marker: done, migrated: copied };
}

/* Whether `err` is a file's sync access handle being another's. */
const isHeld = (err) => err?.name === 'NoModificationAllowedError';

/* `open`, tried again for `waitMs` while the files are held. */
async function whenLetGo(open, waitMs) {
    const until = Date.now() + waitMs;
    for (;;) {
        try {
            return await open();
        } catch (err) {
            if (!isHeld(err) || Date.now() >= until) throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, HANDLES_PAUSE_MS));
    }
}

/*
 * The copy. The old store is mounted where its database says (STORE), the
 * pool beside it; every directory and file goes across with its mode and
 * mtime, and each file is read back from the pool and compared byte for
 * byte before anything counts as moved. Both are unmounted after, and the
 * pool is mounted at STORE by the caller.
 */
async function migrate(Module, pool, legacy) {
    const { FS, OPFSFS } = Module;
    const NEW = '/store-opfs';
    await legacy.mount(STORE);
    FS.mkdir(NEW);
    FS.mount(OPFSFS, { pool }, NEW);
    let files = 0;
    let bytes = 0;
    try {
        const walk = (rel) => {
            for (const name of FS.readdir(`${STORE}${rel}`)) {
                if (name === '.' || name === '..') continue;
                const from = `${STORE}${rel}/${name}`;
                const to = `${NEW}${rel}/${name}`;
                const st = FS.stat(from);
                if (FS.isDir(st.mode)) {
                    FS.mkdir(to, st.mode & 0o7777);
                    walk(`${rel}/${name}`);
                } else if (FS.isFile(st.mode)) {
                    copyFile(FS, from, to, st.size);
                    if (!sameFile(FS, from, to, st.size)) throw new Error(`${rel}/${name} did not read back as written`);
                    FS.chmod(to, st.mode & 0o7777);
                    files++;
                    bytes += st.size;
                }
                const t = st.mtime.getTime();
                FS.utime(to, t, t);
            }
        };
        walk('');
        OPFSFS.flushAll(pool);
    } finally {
        try { FS.unmount(NEW); } catch { /* not mounted after all */ }
        try { FS.rmdir(NEW); } catch { /* likewise */ }
        try { FS.unmount(STORE); } catch { /* likewise */ }
    }
    return { files, bytes };
}

/*
 * A file across in COPY_CHUNK pieces, and its comparison likewise: the old
 * build's `readFile`/`writeFile`/`readFile` held three whole copies of the
 * largest database at once beside the IDBFS tree already in memory, on top
 * of which an iPhone's tab, sharing one memory budget with this worker, was
 * killed -- and a migration that never finishes is tried again at every
 * start.
 */
export const COPY_CHUNK = 1 << 20;

/* `fn(chunk, at, to)` over `from` in COPY_CHUNK pieces, `to` open in `mode`; false from `fn` stops it and is returned. */
function eachChunk(FS, from, to, mode, size, fn) {
    const src = FS.open(from, 'r');
    let dst;
    try {
        dst = FS.open(to, mode);
        const buf = new Uint8Array(Math.max(1, Math.min(COPY_CHUNK, size)));
        for (let at = 0; at < size; ) {
            const n = FS.read(src, buf, 0, Math.min(buf.length, size - at), at);
            if (n <= 0) throw new Error(`${from} ended at ${at} of ${size} bytes`);
            if (fn(buf.subarray(0, n), at, dst) === false) return false;
            at += n;
        }
        return true;
    } finally {
        FS.close(src);
        if (dst) FS.close(dst);
    }
}

function copyFile(FS, from, to, size) {
    eachChunk(FS, from, to, 'w', size, (chunk, at, dst) => {
        FS.write(dst, chunk, 0, chunk.length, at);
    });
}

function sameFile(FS, from, to, size) {
    if (FS.stat(to).size !== size) return false;
    let back = null;
    return eachChunk(FS, from, to, 'r', size, (chunk, at, dst) => {
        back ??= new Uint8Array(chunk.length);
        const got = back.subarray(0, chunk.length);
        if (FS.read(dst, got, 0, chunk.length, at) !== chunk.length) return false;
        for (let i = 0; i < chunk.length; i++) if (got[i] !== chunk[i]) return false;
        return true;
    });
}

/* The old database, once the marker says the store is here. Tried again at the next start if it fails. */
async function dropLegacy(legacy, log) {
    try {
        if (legacy.available() && (await legacy.exists())) await legacy.drop();
    } catch (err) {
        log.warn('anotherim: the IndexedDB copy of the store is left for the next start to remove:', err);
    }
}

function mountPool(Module, pool) {
    Module.FS.mount(Module.OPFSFS, { pool }, STORE);
    makeSubdirs(Module.FS);
}

function makeSubdirs(FS) {
    for (const dir of SUBDIRS) {
        try {
            FS.mkdir(`${STORE}/${dir}`);
        } catch {
            // Already there, from a previous visit. That is the point.
        }
    }
}

/* The store as the build before OPFS kept it, or memory. */
async function mountLegacy(Module, legacy, log) {
    if (!legacy.available()) return { kind: 'memory' };
    try {
        await legacy.mount(STORE);
        makeSubdirs(Module.FS);
        return { kind: 'idbfs' };
    } catch (err) {
        log.warn('anotherim: no durable store, this session is memory only:', err);
        try { Module.FS.unmount(STORE); } catch { /* it never mounted */ }
        return { kind: 'memory' };
    }
}

/*
 * The store's Web Lock, held until the worker goes: true once it is ours. Waits up to `waitMs` for
 * a holder to let go (a reload's old page), then refuses. A browser with no
 * lock manager goes on unguarded, as before; the OPFS handles still refuse a
 * second tab on their own.
 */
async function takeLock(locks, waitMs) {
    if (typeof locks?.request !== 'function') return false;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), waitMs);
    return new Promise((resolve, reject) => {
        locks
            .request(LOCK, { signal: abort.signal }, () => {
                clearTimeout(timer);
                resolve(true);
                return new Promise(() => {}); // held for the worker's life
            })
            .catch((err) => {
                clearTimeout(timer);
                if (err?.name === 'AbortError') reject(new StoreBusyError());
                else resolve(false); // a lock manager that fails is no guard; go on without
            });
    });
}

async function readMarker(dir) {
    let fh;
    try {
        fh = await dir.getFileHandle(MARKER);
    } catch {
        return null;
    }
    const h = await fh.createSyncAccessHandle();
    try {
        const buf = new Uint8Array(h.getSize());
        h.read(buf, { at: 0 });
        const marker = JSON.parse(new TextDecoder().decode(buf));
        return marker && typeof marker === 'object' ? marker : null;
    } catch {
        return null; // a marker cut short by a crash is no marker
    } finally {
        h.close();
    }
}

async function writeMarker(dir, marker) {
    const fh = await dir.getFileHandle(MARKER, { create: true });
    const h = await fh.createSyncAccessHandle();
    try {
        const bytes = new TextEncoder().encode(JSON.stringify(marker));
        h.truncate(0);
        h.write(bytes, { at: 0 });
        h.flush();
    } finally {
        h.close();
    }
}
